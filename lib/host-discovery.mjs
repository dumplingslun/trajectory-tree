import { existsSync } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join, posix, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';
import { scanZstdFrames } from '../experiments/corpus/decode-session.mjs';
import { listCodexThreads } from '../analyzers/codex-reader.mjs';
import { conversationVersion, findAppDataDirs, listConversations } from '../plugin/antigravity/sidecars/context_board/context-data.mjs';
import { conversationCatalog } from '../plugin/antigravity/sidecars/context_board/usage-data.mjs';

export const SUPPORTED_HOSTS = Object.freeze(['dsh', 'claude', 'codex', 'pi', 'antigravity']);

const HEAD_BYTES = 32 * 1024;
const ZSTD_HEAD_BYTES = 256 * 1024;
const ZSTD_FALLBACK_MAX_BYTES = 2 * 1024 * 1024;
const DSH_SESSION_FILE_RE = /^session(?:\.v(\d+))?\.jsonl(?:\.zstd)?$/i;
const CODEX_UUID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const zstdDecompressSync = typeof zlib.zstdDecompressSync === 'function' ? zlib.zstdDecompressSync : null;

export function normalizeProjectPath(value) {
  if (typeof value !== 'string' || !value.trim()) return { projectKey: '', projectName: '', cwd: null };
  const raw = value.trim();
  const isWin = /^[A-Za-z]:[\\/]|^\\\\/.test(raw);
  const api = isWin ? win32 : posix;
  const full = api.normalize(raw).replace(/[\\/]+$/, '') || api.parse(raw).root;
  return {
    projectKey: isWin ? full.toLowerCase() : full,
    projectName: api.basename(full) || full,
    cwd: full,
  };
}

function compactTitle(value, maxLength = 120) {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, ' ')
    .replace(/<skill\b[^>]*>[\s\S]*?<\/skill>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength - 1) + '…' : cleaned;
}

function extractTextContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(block => block && typeof block === 'object' && typeof block.text === 'string' && (!block.type || block.type === 'text' || block.type === 'input_text'))
    .map(block => block.text)
    .join('\n');
}

async function readHeadSlice(file, maxBytes = HEAD_BYTES, signal) {
  signal?.throwIfAborted();
  const handle = await open(file, 'r');
  try {
    const info = await handle.stat();
    const length = Math.min(info.size, maxBytes);
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = length > 0 ? await handle.read(buffer, 0, length, 0) : { bytesRead: 0 };
    return {
      buffer: buffer.subarray(0, bytesRead),
      size: info.size,
      mtimeMs: info.mtimeMs,
      truncated: info.size > bytesRead,
    };
  } finally {
    await handle.close();
  }
}

function parseHeadJsonLines(text, truncated) {
  const lines = text.split(/\r?\n/);
  if (truncated && !text.endsWith('\n')) lines.pop();
  const rows = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { /* skip partial or malformed row */ }
  }
  return rows;
}

async function walkFiles(root, { maxDepth = 3, predicate, signal } = {}) {
  const results = [];
  async function visit(dir, depth) {
    signal?.throwIfAborted();
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) await visit(full, depth + 1);
      } else if (entry.isFile() && (!predicate || predicate(entry.name, full))) {
        results.push(full);
      }
    }
  }
  if (root && existsSync(root)) await visit(root, 0);
  return results;
}

async function withCache(cache, host, id, locatorKey, revision, compute, signal) {
  if (cache && revision) {
    const cached = await cache.get(host, id, locatorKey, revision, signal);
    if (cached.hit) return cached.value;
  }
  const value = await compute();
  if (cache && revision && value !== undefined) {
    await cache.put(host, id, locatorKey, revision, value, signal);
  }
  return value;
}

function resolveAntigravityDirs(env, home, explicit) {
  if (explicit !== undefined) return explicit;
  const hasStore = dir => Boolean(dir) && (existsSync(join(dir, 'brain')) || existsSync(join(dir, 'conversations')));
  const candidates = [...new Set([...findAppDataDirs(env, home), ...findAppDataDirs({}, home)])];
  return candidates.filter(hasStore);
}

function defaultRoots({ env = process.env, home = homedir(), ...options } = {}) {
  const claudeBase = env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const piBase = env.PI_CODING_AGENT_DIR || join(home, '.pi', 'agent');
  const codexBase = env.CODEX_HOME || join(home, '.codex');
  const dshHome = options.dshHome || env.DSH_HOME || join(home, '.dsh');
  return {
    claudeDir: options.claudeDir ?? join(claudeBase, 'projects'),
    piDir: options.piDir ?? join(piBase, 'sessions'),
    codexDir: options.codexDir ?? join(codexBase, 'sessions'),
    dshHome,
    dshSessionsDir: options.dshSessionsDir ?? env.DSH_SESSIONS_ROOT ?? join(dshHome, 'sessions'),
    antigravityDirs: resolveAntigravityDirs(env, home, options.antigravityDirs),
  };
}

export async function discoverClaudeSessions(options = {}) {
  const { claudeDir } = defaultRoots(options);
  const { cache, signal } = options;
  const files = await walkFiles(claudeDir, { maxDepth: 2, predicate: name => /\.jsonl$/i.test(name), signal });
  const sessions = [];
  for (const file of files) {
    signal?.throwIfAborted();
    const info = await stat(file).catch(() => null);
    if (!info) continue;
    const revision = `file:${info.mtimeMs}:${info.size}`;
    const entry = await withCache(cache, 'claude', basename(file, '.jsonl'), file, revision, async () => {
      const head = await readHeadSlice(file, HEAD_BYTES, signal);
      const rows = parseHeadJsonLines(head.buffer.toString('utf8'), head.truncated);
      const idRow = rows.find(r => typeof r?.sessionId === 'string' && r.sessionId);
      if (!idRow) return null;
      const cwdRow = rows.find(r => typeof r?.cwd === 'string' && r.cwd);
      let title = '';
      for (const row of rows) {
        if (row?.type !== 'user' || row.isMeta === true || !row.message) continue;
        const candidate = compactTitle(extractTextContent(row.message.content));
        if (candidate && !/^<(?:local-command-caveat|command-name)>/.test(candidate)) {
          title = candidate;
          break;
        }
      }
      const project = normalizeProjectPath(cwdRow?.cwd);
      const startedAt = Date.parse(rows.find(r => r?.timestamp)?.timestamp ?? '') || null;
      return {
        host: 'claude',
        id: idRow.sessionId,
        title: title || idRow.sessionId,
        ...project,
        updatedAt: Math.round(info.mtimeMs),
        startedAt,
        sizeBytes: info.size,
        revision,
        source: 'claude-transcript-scan',
        locator: { file },
        capabilities: ['trace', 'eval', 'code-execution', 'context-estimate', 'message-usage'],
      };
    }, signal);
    if (entry) sessions.push(entry);
  }
  return { host: 'claude', root: claudeDir, exists: existsSync(claudeDir), sessions };
}

export async function discoverPiSessions(options = {}) {
  const { piDir } = defaultRoots(options);
  const { cache, signal } = options;
  const files = await walkFiles(piDir, { maxDepth: 3, predicate: name => /\.jsonl$/i.test(name), signal });
  const sessions = [];
  for (const file of files) {
    signal?.throwIfAborted();
    const info = await stat(file).catch(() => null);
    if (!info) continue;
    const revision = `file:${info.mtimeMs}:${info.size}`;
    const entry = await withCache(cache, 'pi', basename(file, '.jsonl'), file, revision, async () => {
      const head = await readHeadSlice(file, HEAD_BYTES, signal);
      const rows = parseHeadJsonLines(head.buffer.toString('utf8'), head.truncated);
      const header = rows[0];
      if (header?.type !== 'session' || header.version !== 3 || !header.id) return null;
      let title = '';
      for (const row of rows.slice(1)) {
        if (row?.type !== 'message' || row.message?.role !== 'user') continue;
        const candidate = compactTitle(extractTextContent(row.message.content));
        if (candidate) { title = candidate; break; }
      }
      const project = normalizeProjectPath(header.cwd);
      const startedAt = Date.parse(header.timestamp ?? '') || null;
      return {
        host: 'pi',
        id: String(header.id),
        title: title || String(header.id),
        ...project,
        updatedAt: Math.round(info.mtimeMs),
        startedAt,
        sizeBytes: info.size,
        revision,
        source: 'pi-session-scan',
        locator: { file },
        capabilities: ['trace', 'eval', 'code-execution', 'context-estimate', 'tool-intervals'],
      };
    }, signal);
    if (entry) sessions.push(entry);
  }
  return { host: 'pi', root: piDir, exists: existsSync(piDir), sessions };
}

function parseCodexRolloutRows(rows) {
  const meta = rows.find(r => r?.type === 'session_meta' && r.payload?.id);
  if (!meta) return null;
  let title = '';
  for (const row of rows) {
    if (row?.type === 'event_msg' && row.payload?.type === 'user_message' && typeof row.payload.message === 'string') {
      const candidate = compactTitle(row.payload.message);
      if (candidate) { title = candidate; break; }
    }
    if (row?.type === 'response_item' && row.payload?.role === 'user') {
      const candidate = compactTitle(extractTextContent(row.payload.content));
      if (candidate) { title = candidate; break; }
    }
  }
  return {
    id: String(meta.payload.id),
    cwd: meta.payload.cwd || null,
    provider: meta.payload.model_provider || null,
    startedAt: Date.parse(meta.payload.timestamp ?? meta.timestamp ?? '') || null,
    title,
  };
}

async function readCodexRolloutMeta(file, info, signal) {
  if (/\.zst$/i.test(file)) {
    if (zstdDecompressSync && info.size <= ZSTD_FALLBACK_MAX_BYTES) {
      try {
        const compressed = await readFile(file, { signal });
        const raw = zstdDecompressSync(compressed, { maxOutputLength: 16 * 1024 * 1024 });
        const rows = parseHeadJsonLines(raw.subarray(0, HEAD_BYTES).toString('utf8'), raw.length > HEAD_BYTES);
        const parsed = parseCodexRolloutRows(rows);
        if (parsed) return parsed;
      } catch { /* fall back to filename UUID below */ }
    }
    const idMatch = CODEX_UUID_RE.exec(basename(file));
    return idMatch ? { id: idMatch[1], cwd: null, provider: null, startedAt: null, title: '' } : null;
  }
  const head = await readHeadSlice(file, HEAD_BYTES, signal);
  const rows = parseHeadJsonLines(head.buffer.toString('utf8'), head.truncated);
  return parseCodexRolloutRows(rows);
}

export async function discoverCodexSessions(options = {}) {
  const { codexDir } = defaultRoots(options);
  const { cache, signal, useCodexAppServer = false, codexLister = listCodexThreads } = options;
  const files = await walkFiles(codexDir, { maxDepth: 4, predicate: name => /\.jsonl(?:\.zst)?$/i.test(name), signal });
  const byId = new Map();

  for (const file of files) {
    signal?.throwIfAborted();
    const info = await stat(file).catch(() => null);
    if (!info) continue;
    const revision = `file:${info.mtimeMs}:${info.size}`;
    const entry = await withCache(cache, 'codex', basename(file), file, revision, async () => {
      const meta = await readCodexRolloutMeta(file, info, signal);
      if (!meta) return null;
      const project = normalizeProjectPath(meta.cwd);
      return {
        host: 'codex',
        id: meta.id,
        title: meta.title || meta.id,
        ...project,
        updatedAt: Math.round(info.mtimeMs),
        startedAt: meta.startedAt,
        sizeBytes: info.size,
        revision,
        source: 'codex-rollout-scan',
        locator: { threadId: meta.id, rolloutFile: file },
        capabilities: ['trace', 'eval', 'code-execution', 'context-estimate', 'file-diffs'],
      };
    }, signal);
    if (entry && (!byId.has(entry.id) || entry.updatedAt > byId.get(entry.id).updatedAt)) {
      byId.set(entry.id, entry);
    }
  }

  let appServerWarning = null;
  if (useCodexAppServer) {
    try {
      const listed = await codexLister({ cwd: options.project, limit: Math.min(20, options.limit || 20), signal });
      for (const row of listed?.sessions ?? []) {
        const existing = byId.get(row.session);
        const project = normalizeProjectPath(row.cwd ?? existing?.cwd);
        const updatedAt = Number.isFinite(Date.parse(row.updatedAt)) ? Date.parse(row.updatedAt) : (existing?.updatedAt ?? 0);
        byId.set(row.session, {
          host: 'codex',
          id: row.session,
          title: compactTitle(row.title) || existing?.title || row.session,
          ...project,
          updatedAt,
          startedAt: existing?.startedAt ?? null,
          sizeBytes: existing?.sizeBytes ?? null,
          revision: existing?.revision ?? `rpc:${updatedAt}`,
          source: 'codex-app-server',
          locator: { threadId: row.session, ...(existing?.locator?.rolloutFile ? { rolloutFile: existing.locator.rolloutFile } : {}) },
          capabilities: ['trace', 'eval', 'code-execution', 'context-estimate', 'file-diffs'],
        });
      }
    } catch (error) {
      appServerWarning = error.message;
    }
  }

  return {
    host: 'codex',
    root: codexDir,
    exists: existsSync(codexDir),
    ...(appServerWarning ? { warning: appServerWarning } : {}),
    sessions: [...byId.values()],
  };
}

async function readDshHeaderRows(file, info, signal) {
  if (!/\.zstd$/i.test(file)) {
    const head = await readHeadSlice(file, HEAD_BYTES, signal);
    return parseHeadJsonLines(head.buffer.toString('utf8'), head.truncated);
  }
  if (!zstdDecompressSync) return [];
  const head = await readHeadSlice(file, ZSTD_HEAD_BYTES, signal);
  let scan = scanZstdFrames(head.buffer, 1);
  let sourceBuf = head.buffer;
  if (!scan.frames.length && head.truncated && info.size <= ZSTD_FALLBACK_MAX_BYTES) {
    sourceBuf = await readFile(file, { signal });
    scan = scanZstdFrames(sourceBuf, 1);
  }
  if (!scan.frames.length) return [];
  const first = scan.frames[0];
  const decompressed = zstdDecompressSync(sourceBuf.subarray(first.start, first.end), { maxOutputLength: 8 * 1024 * 1024 });
  const text = decompressed.subarray(0, HEAD_BYTES).toString('utf8');
  return parseHeadJsonLines(text, decompressed.length > HEAD_BYTES);
}

export async function discoverDshSessions(options = {}) {
  const { dshHome, dshSessionsDir } = defaultRoots(options);
  const { cache, signal } = options;
  const allFiles = await walkFiles(dshSessionsDir, {
    maxDepth: 3,
    predicate: name => DSH_SESSION_FILE_RE.test(name),
    signal,
  });

  // Pick only the highest-version session artifact per directory (matching shape-law.mjs).
  const byDir = new Map();
  for (const file of allFiles) {
    const match = DSH_SESSION_FILE_RE.exec(basename(file));
    const version = match?.[1] ? Number(match[1]) : -1;
    const dir = dirname(file);
    const prev = byDir.get(dir);
    if (!prev || version > prev.version) byDir.set(dir, { file, version, dir });
  }

  const sessions = [];
  for (const { file, dir } of byDir.values()) {
    signal?.throwIfAborted();
    const info = await stat(file).catch(() => null);
    if (!info) continue;
    const folderId = basename(dir);
    const revision = `file:${info.mtimeMs}:${info.size}`;
    const entry = await withCache(cache, 'dsh', folderId, file, revision, async () => {
      let rows = [];
      try { rows = await readDshHeaderRows(file, info, signal); } catch { /* graceful metadata fallback */ }
      const header = rows.find(r => r?.type === 'session');
      const id = String(header?.id || folderId);
      let title = compactTitle(header?.title);
      if (!title) {
        const promptRow = rows.find(r => r?.type === 'user/message' || (r?.type === 'turn/start' && r.data?.input));
        title = compactTitle(extractTextContent(promptRow?.data?.content ?? promptRow?.data?.message?.content ?? promptRow?.data?.input));
      }
      const project = normalizeProjectPath(header?.cwd);
      const startedAt = Date.parse(header?.createdAt ?? header?.timestamp ?? '') || null;
      return {
        host: 'dsh',
        id,
        title: title || id,
        ...project,
        ...(header?.agentPreset ? { preset: header.agentPreset } : {}),
        updatedAt: Math.round(info.mtimeMs),
        startedAt,
        sizeBytes: info.size,
        revision,
        source: 'dsh-session-scan',
        locator: { file, dshHome },
        capabilities: ['trace', 'eval', 'code-execution', 'context-composition', 'cache-compaction', 'subagents'],
      };
    }, signal);
    if (entry) sessions.push(entry);
  }
  return { host: 'dsh', root: dshSessionsDir, exists: existsSync(dshSessionsDir), sessions };
}

async function listNestedAntigravityLogs(dirs, existingIds, signal) {
  const extra = [];
  for (const appData of dirs) {
    const brainDir = join(appData, 'brain');
    const files = await walkFiles(brainDir, {
      maxDepth: 6,
      predicate: name => name === 'transcript_full.jsonl' || name === 'transcript.jsonl',
      signal,
    });
    const byId = new Map();
    for (const file of files) {
      const logsDir = dirname(file);
      if (basename(logsDir) !== 'logs' || basename(dirname(logsDir)) !== '.system_generated') continue;
      const id = basename(dirname(dirname(logsDir)));
      if (!CODEX_UUID_RE.test(id) || existingIds.has(id)) continue;
      const isFull = basename(file) === 'transcript_full.jsonl';
      const prev = byId.get(id);
      if (!prev || (isFull && !prev.isFull)) {
        const info = await stat(file).catch(() => null);
        if (info) byId.set(id, { id, path: file, dbPath: join(appData, 'conversations', id + '.db'), mtime: info.mtimeMs, appData, isFull });
      }
    }
    for (const { isFull: _, ...entry } of byId.values()) extra.push(entry);
  }
  return extra;
}

export async function discoverAntigravitySessions(options = {}) {
  const { antigravityDirs } = defaultRoots(options);
  const { signal } = options;
  signal?.throwIfAborted();
  const dirs = Array.isArray(antigravityDirs) ? antigravityDirs.filter(d => d && existsSync(d)) : [];
  if (!dirs.length) {
    return { host: 'antigravity', root: antigravityDirs?.[0] ?? null, exists: false, sessions: [] };
  }
  const flat = listConversations(dirs);
  const nested = await listNestedAntigravityLogs(dirs, new Set(flat.map(e => e.id)), signal);
  const conversations = [...flat, ...nested].sort((a, b) => b.mtime - a.mtime);
  let catalog = new Map();
  if (dirs.some(dir => existsSync(join(dir, 'conversation_summaries.db')))) {
    try { catalog = await conversationCatalog(dirs); } catch { /* optional sqlite title index */ }
  }

  const sessions = conversations.map(entry => {
    const meta = catalog.get(join(entry.appData, entry.id));
    const project = meta?.project && /^[a-zA-Z]:|^\/|^file:\/\//.test(meta.project)
      ? normalizeProjectPath(meta.project.startsWith('file://') ? decodeURIComponent(new URL(meta.project).pathname) : meta.project)
      : { projectKey: meta?.project || '', projectName: meta?.projectName || '', cwd: null };
    return {
      host: 'antigravity',
      id: entry.id,
      title: compactTitle(meta?.title) || entry.id,
      ...project,
      ...(meta?.parent ? { parentId: meta.parent } : {}),
      updatedAt: Math.round(entry.mtime),
      startedAt: null,
      sizeBytes: null,
      revision: conversationVersion(entry),
      source: 'antigravity-local-store',
      locator: { id: entry.id, dbPath: entry.dbPath, transcriptPath: entry.path, appData: entry.appData },
      capabilities: ['trace', 'eval', 'context-matrix', 'request-usage', 'cache-compaction'],
    };
  });
  return { host: 'antigravity', root: dirs[0], roots: dirs, exists: true, sessions };
}

export async function detectHostFromFile(filePath, { signal } = {}) {
  const full = resolve(filePath);
  const info = await stat(full);
  if (/\.zstd$/i.test(full) || DSH_SESSION_FILE_RE.test(basename(full))) {
    const rows = await readDshHeaderRows(full, info, signal).catch(() => []);
    if (rows.some(r => r?.type === 'session') || /\.zstd$/i.test(full)) return 'dsh';
  }
  if (/\.zst$/i.test(full)) return 'codex';
  const head = await readHeadSlice(full, HEAD_BYTES, signal);
  const text = head.buffer.toString('utf8').trimStart();
  if (!text) return null;
  // Single JSON Codex snapshot file ({ thread: { id, turns } })
  if (!head.truncated) {
    try {
      const parsed = JSON.parse(text);
      if (parsed?.thread?.id && Array.isArray(parsed.thread.turns)) return 'codex';
    } catch { /* continue as JSONL */ }
  }
  const rows = parseHeadJsonLines(text, head.truncated);
  if (!rows.length) return null;
  const first = rows[0];
  if (first?.type === 'session' && first.version === 3) return 'pi';
  if (first?.type === 'session_meta' && first.payload?.id) return 'codex';
  if (first?.type === 'session' && first.id) return 'dsh';
  if (rows.some(r => typeof r?.sessionId === 'string' && ['user', 'assistant', 'api-request', 'system'].includes(r.type))) return 'claude';
  return null;
}

const DISCOVERERS = {
  dsh: discoverDshSessions,
  claude: discoverClaudeSessions,
  codex: discoverCodexSessions,
  pi: discoverPiSessions,
  antigravity: discoverAntigravitySessions,
};

function matchesFilters(session, { projectKey, projectQuery, sinceMs, query }) {
  if (sinceMs && session.updatedAt < sinceMs) return false;
  if (projectKey) {
    const samePath = session.projectKey && session.projectKey === projectKey;
    const sameName = projectQuery && session.projectName.toLowerCase() === projectQuery;
    const pathIncludes = projectQuery && (session.projectKey.toLowerCase().includes(projectQuery) || session.projectName.toLowerCase().includes(projectQuery));
    if (!samePath && !sameName && !pathIncludes) return false;
  }
  if (query) {
    const needle = query.toLowerCase();
    const hay = `${session.id} ${session.title} ${session.projectName} ${session.cwd ?? ''} ${session.host}`.toLowerCase();
    if (!hay.includes(needle)) return false;
  }
  return true;
}

export async function discoverAllSessions(options = {}) {
  const hosts = (options.hosts?.length ? options.hosts : SUPPORTED_HOSTS)
    .map(h => String(h).toLowerCase())
    .filter(h => SUPPORTED_HOSTS.includes(h));
  const uniqueHosts = [...new Set(hosts)];
  options.cache?.resetStats?.();

  const results = await Promise.all(uniqueHosts.map(async host => {
    try {
      return await DISCOVERERS[host](options);
    } catch (error) {
      return { host, root: null, exists: false, sessions: [], error: error.message };
    }
  }));

  const byHost = {};
  const errors = [];
  const rawSessions = [];
  for (const res of results) {
    byHost[res.host] = {
      root: res.root ?? null,
      exists: Boolean(res.exists),
      total: res.sessions.length,
      ...(res.warning ? { warning: res.warning } : {}),
      ...(res.error ? { error: res.error } : {}),
    };
    if (res.error) errors.push({ host: res.host, error: res.error });
    rawSessions.push(...res.sessions);
  }

  const sinceMs = Number.isFinite(options.sinceMs)
    ? options.sinceMs
    : Number.isFinite(options.days) && options.days > 0
      ? Date.now() - options.days * 86_400_000
      : null;
  const normalizedProject = options.project ? normalizeProjectPath(options.project) : null;
  const filters = {
    projectKey: normalizedProject?.projectKey || '',
    projectQuery: options.project ? String(options.project).trim().toLowerCase() : '',
    sinceMs,
    query: options.query ? String(options.query).trim() : '',
  };

  const filtered = rawSessions
    .filter(session => matchesFilters(session, filters))
    .sort((a, b) => b.updatedAt - a.updatedAt || a.host.localeCompare(b.host) || a.id.localeCompare(b.id));

  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : null;
  return {
    sessions: limit ? filtered.slice(0, limit) : filtered,
    totalMatched: filtered.length,
    totalDiscovered: rawSessions.length,
    byHost,
    errors,
    scannedAt: Date.now(),
    ...(options.cache ? { cache: options.cache.stats() } : {}),
  };
}

export function findBinaryOnPath(name, env = process.env) {
  const pathEnv = env.PATH || env.Path || '';
  if (!pathEnv) return null;
  const exts = process.platform === 'win32'
    ? (env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  for (const dir of pathEnv.split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const candidate = join(dir, ext && !name.toLowerCase().endsWith(ext.toLowerCase()) ? name + ext : name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export async function detectEnvironment(options = {}) {
  const env = options.env || process.env;
  const home = options.home || homedir();
  const repoRoot = options.repoRoot || resolve(fileURLToPath(new URL('../', import.meta.url)));
  const major = Number(process.versions.node.split('.')[0]);
  const sqliteAvailable = isBuiltin('node:sqlite');

  const binaryNames = ['dsh', 'codex', 'claude', 'pi', 'pwsh', 'powershell', 'bash'];
  const binaries = Object.fromEntries(binaryNames.map(name => [name, findBinaryOnPath(name, env)]));
  const discovery = await discoverAllSessions({ ...options, env, home, limit: null });
  const cacheInfo = options.cache ? await options.cache.inspectDisk() : null;

  const antigravityDest = join(home, '.gemini', 'config', 'plugins', 'trajectory-tree');
  const repo = {
    root: repoRoot,
    portableDepsInstalled: existsSync(join(repoRoot, 'plugin', 'portable-tools', 'node_modules')),
    packagesBuilt: {
      codex: existsSync(join(repoRoot, 'dist', 'trajectory-tree-codex')),
      claude: existsSync(join(repoRoot, 'dist', 'trajectory-tree-claude')),
      pi: existsSync(join(repoRoot, 'dist', 'trajectory-tree-pi')),
    },
    antigravityInstalled: existsSync(join(antigravityDest, 'plugin.json')),
  };

  return {
    node: {
      version: process.version,
      major,
      portableReady: major >= 20,
      nativeReady: major >= 24,
      zstdAvailable: Boolean(zstdDecompressSync),
      sqliteAvailable,
    },
    binaries,
    hosts: discovery.byHost,
    totalSessions: discovery.totalDiscovered,
    repo,
    ...(cacheInfo ? { cache: cacheInfo } : {}),
    checkedAt: Date.now(),
  };
}
