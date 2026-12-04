import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DiscoveryCache, defaultCacheDir, defaultStateDir } from '../lib/discovery-cache.mjs';
import { SUPPORTED_HOSTS, discoverAllSessions } from '../lib/host-discovery.mjs';
import { loadRuleBundle, mergeRulePacks, replayRules, summarizeFindingsWithRules, validateRulePack } from '../lib/custom-rules.mjs';
import { getIntervention, listInterventions, recordIntervention } from '../lib/interventions.mjs';
import { compareAroundIntervention, compareCohorts, comparePairedReplay } from '../analyzers/cohort-compare.mjs';
import { prepareSessionAcceptancePacket } from '../analyzers/acceptance-packet.mjs';
import { listAllLatestVerdicts, saveVerifiedVerdict } from '../lib/verdict-store.mjs';
import { renderRedactedReportHtml } from '../lib/redact-report.mjs';
import { WorkbenchSessionCache } from './session-loader.mjs';

const UI_ROOT = fileURLToPath(new URL('./ui/', import.meta.url));
const FONTS_ROOT = fileURLToPath(new URL('../plugin/analysis-view/lib/trace/fonts/', import.meta.url));
const MAX_POST_BYTES = 1024 * 1024;
const DEFAULT_OVERVIEW_SAMPLE = 24;

const STATIC_FILES = Object.freeze({
  '/style.css': { root: UI_ROOT, file: 'style.css', type: 'text/css; charset=utf-8', cache: 'no-cache' },
  '/app.js': { root: UI_ROOT, file: 'app.js', type: 'text/javascript; charset=utf-8', cache: 'no-cache' },
  '/fonts/Geist-Variable.woff2': { root: FONTS_ROOT, file: 'Geist-Variable.woff2', type: 'font/woff2', cache: 'public, max-age=86400' },
  '/fonts/GeistMono-Variable.woff2': { root: FONTS_ROOT, file: 'GeistMono-Variable.woff2', type: 'font/woff2', cache: 'public, max-age=86400' },
});

function safeJsonScript(value) {
  return JSON.stringify(value).replaceAll('<', '\\u003c');
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > MAX_POST_BYTES) throw Object.assign(new Error('Request body too large'), { status: 413 });
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try { return JSON.parse(raw); }
  catch { throw Object.assign(new Error('Invalid JSON request body'), { status: 400 }); }
}

function parseHostsParam(raw) {
  if (!raw) return undefined;
  const list = raw.split(',').map(v => v.trim().toLowerCase()).filter(h => SUPPORTED_HOSTS.includes(h));
  return list.length ? [...new Set(list)] : undefined;
}

export function createWorkbenchHandler(options = {}) {
  const projectRoot = resolve(options.projectRoot || process.cwd());
  const stateDir = options.stateDir || defaultStateDir({ env: options.env, home: options.home });
  const cache = options.cache ?? new DiscoveryCache(defaultCacheDir({ env: options.env, home: options.home }));
  const sessionCache = new WorkbenchSessionCache(options.maxRetainedSessions ?? 24);
  const csrfToken = options.csrfToken || randomBytes(20).toString('hex');
  const packetStore = new Map(); // packetId -> packet (bounded LRU for interactive verification)

  function rememberPacket(packet) {
    packetStore.set(packet.packetId, packet);
    while (packetStore.size > 32) packetStore.delete(packetStore.keys().next().value);
  }

  async function discover(params = {}) {
    const days = params.days && params.days !== 'all' ? Number(params.days) : undefined;
    const limit = params.limit ? Math.min(500, Math.max(1, Number(params.limit))) : undefined;
    return discoverAllSessions({
      ...options.discoveryOptions,
      env: options.env,
      home: options.home,
      hosts: parseHostsParam(params.hosts),
      project: params.project || undefined,
      days: Number.isFinite(days) && days > 0 ? days : undefined,
      query: params.q || undefined,
      limit,
      cache,
    });
  }

  async function findDiscovered(host, id) {
    const res = await discover({ hosts: host });
    return res.sessions.find(s => s.host === host && s.id === id) ?? null;
  }

  async function loadSampledSessions(params, sampleLimit = DEFAULT_OVERVIEW_SAMPLE) {
    const [discovered, rules] = await Promise.all([
      discover({ ...params, limit: sampleLimit }),
      loadRuleBundle({ projectRoot, stateDir }),
    ]);
    const loaded = [];
    const loadErrors = [];
    for (const item of discovered.sessions) {
      try {
        loaded.push(await sessionCache.getOrLoad(item, { ruleBundle: rules.bundle, stateDir }));
      } catch (error) {
        loadErrors.push({ host: item.host, id: item.id, error: error.message });
      }
    }
    return { discovered, rules, loaded, loadErrors };
  }

  async function handleOverview(params) {
    const { discovered, rules, loaded, loadErrors } = await loadSampledSessions(params, Number(params.sample) || DEFAULT_OVERVIEW_SAMPLE);
    const allFindings = loaded.flatMap(s => s.findingCalls);
    const summarizedFindings = summarizeFindingsWithRules(allFindings, rules.bundle);
    const interventions = await listInterventions(projectRoot);
    const verdicts = await listAllLatestVerdicts({ stateDir });

    let toolCalls = 0;
    let toolErrors = 0;
    let outputTokens = 0;
    let outputCount = 0;
    let cacheRead = 0;
    let cacheBase = 0;
    const projects = new Map();
    for (const s of discovered.sessions) {
      if (s.projectKey && !projects.has(s.projectKey)) projects.set(s.projectKey, s.projectName || s.projectKey);
    }

    const hostStats = Object.fromEntries(SUPPORTED_HOSTS.map(h => [h, {
      host: h,
      discovered: discovered.byHost[h]?.total ?? 0,
      exists: discovered.byHost[h]?.exists ?? false,
      loaded: 0,
      turns: 0,
      toolCalls: 0,
      toolErrors: 0,
      cacheDrops: 0,
    }]));

    for (const item of loaded) {
      const sum = item.summary;
      const hs = hostStats[item.host];
      if (hs) {
        hs.loaded++;
        hs.turns += sum.turns;
        hs.toolCalls += sum.toolCalls ?? 0;
        hs.toolErrors += sum.toolErrors ?? 0;
        hs.cacheDrops += sum.cacheDrops ?? 0;
      }
      if (Number.isFinite(sum.toolCalls)) toolCalls += sum.toolCalls;
      if (Number.isFinite(sum.toolErrors)) toolErrors += sum.toolErrors;
      if (Number.isFinite(sum.outputTokens)) { outputTokens += sum.outputTokens; outputCount++; }
      if (Number.isFinite(sum.cacheReadTokens) && Number.isFinite(sum.inputTokens)) {
        cacheRead += sum.cacheReadTokens;
        cacheBase += sum.cacheReadTokens + sum.inputTokens + (sum.cacheWriteTokens ?? 0);
      }
    }

    const metVerdicts = verdicts.reduce((n, v) => n + (v.methodSummaries?.acceptance?.outcomes?.met ?? 0), 0);
    const knownVerdicts = verdicts.reduce((n, v) => n + (v.methodSummaries?.acceptance?.known ?? 0), 0);

    return {
      ok: true,
      projectRoot,
      scannedAt: discovered.scannedAt,
      totals: {
        discovered: discovered.totalDiscovered,
        matched: discovered.totalMatched,
        sampled: loaded.length,
        toolCalls,
        toolErrors,
        toolErrorRate: toolCalls > 0 ? toolErrors / toolCalls : null,
        outputTokens: outputCount ? outputTokens : null,
        cacheHitRate: cacheBase > 0 ? cacheRead / cacheBase : null,
        verdictsRecorded: verdicts.length,
        acceptancePassRate: knownVerdicts > 0 ? metVerdicts / knownVerdicts : null,
        interventions: interventions.length,
      },
      byHost: hostStats,
      projects: [...projects.entries()].map(([key, name]) => ({ key, name })).sort((a, b) => a.name.localeCompare(b.name)),
      topSignals: summarizedFindings.groups.slice(0, 15).map(g => {
        const seenRef = new Set();
        const sampleSessions = [];
        for (const r of g.entries ?? []) {
          const refKey = `${r.host}:${r.session}`;
          if (!r.session || seenRef.has(refKey)) continue;
          seenRef.add(refKey);
          sampleSessions.push({ host: r.host, id: r.session, seq: r.seq });
          if (sampleSessions.length >= 3) break;
        }
        return {
          code: g.code,
          label: g.label,
          tool: g.tool,
          focus: g.focus,
          count: g.count,
          turns: g.turns,
          sessions: g.sessions,
          directions: g.directions,
          observationOnly: g.observationOnly,
          customRule: g.customRule ?? null,
          signals: g.signals.slice(0, 3),
          sampleSessions,
          sampleEvidence: g.entries?.[0]?.evidence || g.entries?.[0]?.reportedMessage?.slice(0, 140) || '',
        };
      }),
      unclassifiedCount: summarizedFindings.unclassified.length,
      unclassifiedSamples: summarizedFindings.unclassified.slice(0, 5).map(r => ({
        host: r.host,
        id: r.session,
        seq: r.seq,
        tool: r.tool,
        exitCode: r.exitCode ?? null,
        evidence: r.evidence || r.reportedMessage?.slice(0, 160) || '',
      })),
      ruleSources: rules.bundle.sources,
      loadErrors,
    };
  }

  async function handleCompare(params) {
    const mode = params.mode || 'intervention';
    const { loaded } = await loadSampledSessions({ hosts: params.hosts, project: params.project, days: 'all' }, 60);
    const summaries = loaded.map(s => s.summary);

    if (mode === 'intervention') {
      const id = params.interventionId;
      const intervention = id ? await getIntervention(projectRoot, id) : (await listInterventions(projectRoot))[0];
      if (!intervention) throw Object.assign(new Error('No intervention checkpoint found. Record one first.'), { status: 404 });
      const windowDays = Math.max(1, Math.min(90, Number(params.windowDays) || 7));
      return { ok: true, ...compareAroundIntervention(summaries, intervention, { windowDays }) };
    }
    if (mode === 'paired') {
      const a = summaries.find(s => s.host === params.hostA && s.id === params.idA);
      const b = summaries.find(s => s.host === params.hostB && s.id === params.idB);
      if (!a || !b) throw Object.assign(new Error('Selected paired sessions could not be loaded'), { status: 404 });
      const targetCodes = params.codes ? params.codes.split(',').filter(Boolean) : [];
      return { ok: true, ...comparePairedReplay(a, b, { targetCodes }) };
    }
    const hostA = (params.hostA || '').toLowerCase();
    const hostB = (params.hostB || '').toLowerCase();
    const cohortA = hostA ? summaries.filter(s => s.host === hostA) : summaries.slice(Math.floor(summaries.length / 2));
    const cohortB = hostB ? summaries.filter(s => s.host === hostB) : summaries.slice(0, Math.floor(summaries.length / 2));
    return {
      ok: true,
      ...compareCohorts(cohortA, cohortB, {
        labelA: hostA ? `Host: ${hostA}` : 'Earlier half',
        labelB: hostB ? `Host: ${hostB}` : 'Recent half',
        mode: 'cohort',
      }),
    };
  }

  async function handler(req, res) {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const path = url.pathname;
    const params = Object.fromEntries(url.searchParams);

    try {
      if (req.method === 'GET' && (path === '/' || path === '/index.html')) {
        const html = (await readFile(join(UI_ROOT, 'index.html'), 'utf8'))
          .replace('__WORKBENCH_BOOTSTRAP__', safeJsonScript({ csrfToken, projectRoot, hosts: SUPPORTED_HOSTS }));
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && Object.hasOwn(STATIC_FILES, path)) {
        const entry = STATIC_FILES[path];
        const content = await readFile(join(entry.root, entry.file));
        res.writeHead(200, {
          'content-type': entry.type,
          'cache-control': entry.cache || 'no-cache',
          'x-content-type-options': 'nosniff',
        });
        res.end(content);
        return;
      }

      if (req.method === 'POST') {
        if (req.headers['sec-fetch-site'] === 'cross-site' || req.headers['x-trajectory-token'] !== csrfToken) {
          sendJson(res, 403, { ok: false, error: 'Forbidden: invalid or missing workbench token' });
          return;
        }
      }

      if (req.method === 'GET' && path === '/api/overview') {
        sendJson(res, 200, await handleOverview(params));
        return;
      }

      if (req.method === 'GET' && path === '/api/sessions') {
        const discovered = await discover(params);
        sendJson(res, 200, { ok: true, ...discovered });
        return;
      }

      if (req.method === 'GET' && path === '/api/session') {
        const host = String(params.host || '').toLowerCase();
        const id = String(params.id || '');
        const discovered = await findDiscovered(host, id);
        if (!discovered) { sendJson(res, 404, { ok: false, error: `Session not found: ${host}:${id}` }); return; }
        const rules = await loadRuleBundle({ projectRoot, stateDir });
        const loaded = await sessionCache.getOrLoad(discovered, { ruleBundle: rules.bundle, stateDir });
        const { records: _records, ...wire } = loaded;
        sendJson(res, 200, { ok: true, ...wire, recordCount: loaded.records.size });
        return;
      }

      if (req.method === 'GET' && path === '/api/session/read') {
        const host = String(params.host || '').toLowerCase();
        const id = String(params.id || '');
        const seq = Number(params.seq);
        const offset = Math.max(0, Number(params.offset) || 0);
        const limit = Math.min(32_768, Math.max(256, Number(params.limit) || 8192));
        const discovered = await findDiscovered(host, id);
        if (!discovered) { sendJson(res, 404, { ok: false, error: 'Session not found' }); return; }
        const rules = await loadRuleBundle({ projectRoot, stateDir });
        const loaded = await sessionCache.getOrLoad(discovered, { ruleBundle: rules.bundle, stateDir });
        const rec = loaded.records.get(seq);
        if (!rec) { sendJson(res, 404, { ok: false, error: `Record seq ${seq} not found` }); return; }
        const fullText = String(rec.text ?? '');
        const slice = fullText.slice(offset, offset + limit);
        sendJson(res, 200, {
          ok: true,
          seq: rec.seq,
          kind: rec.kind,
          tool: rec.tool ?? null,
          offset,
          limit,
          totalChars: fullText.length,
          hasMore: offset + slice.length < fullText.length,
          text: slice,
        });
        return;
      }

      if (req.method === 'GET' && path === '/api/rules') {
        const loaded = await loadRuleBundle({ projectRoot, stateDir });
        sendJson(res, 200, { ok: loaded.ok, files: loaded.files, errors: loaded.errors, bundle: loaded.bundle });
        return;
      }

      if (req.method === 'POST' && path === '/api/rules/replay') {
        const body = await readJsonBody(req);
        const validated = validateRulePack(body.rulePack, 'inline');
        if (!validated.ok) { sendJson(res, 400, { ok: false, errors: validated.errors }); return; }
        const { loaded } = await loadSampledSessions({ hosts: body.hosts, project: body.project }, Number(body.sample) || 20);
        const entries = loaded.flatMap(s => s.findingCalls);
        const result = replayRules(entries, mergeRulePacks([validated.pack]));
        sendJson(res, 200, { ok: true, sampledSessions: loaded.length, ...result });
        return;
      }

      if (req.method === 'GET' && path === '/api/interventions') {
        const rows = await listInterventions(projectRoot, { host: params.host });
        sendJson(res, 200, { ok: true, interventions: rows });
        return;
      }

      if (req.method === 'POST' && path === '/api/interventions') {
        const body = await readJsonBody(req);
        const { entry } = await recordIntervention(projectRoot, body);
        sendJson(res, 201, { ok: true, intervention: entry });
        return;
      }

      if (req.method === 'GET' && path === '/api/compare') {
        sendJson(res, 200, await handleCompare(params));
        return;
      }

      if (req.method === 'POST' && path === '/api/acceptance/prepare') {
        const body = await readJsonBody(req);
        const discovered = await findDiscovered(String(body.host || '').toLowerCase(), String(body.id || ''));
        if (!discovered) { sendJson(res, 404, { ok: false, error: 'Session not found' }); return; }
        const rules = await loadRuleBundle({ projectRoot, stateDir });
        const loaded = await sessionCache.getOrLoad(discovered, { ruleBundle: rules.bundle, stateDir });
        const packet = prepareSessionAcceptancePacket(loaded.session, {
          host: loaded.host,
          cut: body.cut != null ? Number(body.cut) : loaded.session.lastSeq,
          criteria: body.criteria,
          withholdSeqs: body.withholdSeqs,
        });
        rememberPacket(packet);
        sendJson(res, 200, { ok: true, packet });
        return;
      }

      if (req.method === 'POST' && path === '/api/acceptance/verify') {
        const body = await readJsonBody(req);
        const packet = body.packet || packetStore.get(body.assessment?.packetId);
        if (!packet) { sendJson(res, 400, { ok: false, error: 'Missing frozen packet (prepare a packet first or include packet in body)' }); return; }
        const saved = await saveVerifiedVerdict(packet, body.assessment, {
          stateDir,
          reviewer: body.reviewer || 'human',
          model: body.model || null,
        });
        sessionCache.clear();
        sendJson(res, 200, { ok: true, record: saved.record });
        return;
      }

      if (req.method === 'POST' && path === '/api/export-redacted') {
        const body = await readJsonBody(req);
        const redact = body.redact !== false;
        const redactionOptions = { home: options.home, projectRoot, maskEmails: body.maskEmails !== false };
        if (body.kind === 'compare') {
          const cmp = body.data || await handleCompare(body.params || {});
          const exported = renderRedactedReportHtml(cmp, { kind: 'compare', title: body.title || 'Before / After Comparison Report', redact, redactionOptions });
          sendJson(res, 200, { ok: true, ...exported });
          return;
        }
        const discovered = await findDiscovered(String(body.host || '').toLowerCase(), String(body.id || ''));
        if (!discovered) { sendJson(res, 404, { ok: false, error: 'Session not found' }); return; }
        const rules = await loadRuleBundle({ projectRoot, stateDir });
        const loaded = await sessionCache.getOrLoad(discovered, { ruleBundle: rules.bundle, stateDir });
        const { records: _records, ...wire } = loaded;
        const exported = renderRedactedReportHtml(wire, {
          kind: 'session',
          title: `Trajectory Report · ${loaded.summary.title || loaded.id}`,
          redact,
          redactionOptions,
        });
        sendJson(res, 200, { ok: true, ...exported });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (error) {
      sendJson(res, error.status || 400, { ok: false, error: error.message });
    }
  }

  return { handler, csrfToken, projectRoot, stateDir };
}

export async function startWorkbenchServer(options = {}) {
  const { handler, csrfToken, projectRoot, stateDir } = createWorkbenchHandler(options);
  const server = http.createServer(handler);
  const port = Number.isInteger(options.port) && options.port >= 0 ? options.port : 3090;
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', done);
  });
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}/`;
  return {
    url,
    port: address.port,
    csrfToken,
    projectRoot,
    stateDir,
    close: () => new Promise(done => {
      server.closeAllConnections?.();
      server.close(() => done());
    }),
  };
}
