import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { readPiSession } from '../analyzers/pi-reader.mjs';
import { adaptPiSession } from '../analyzers/pi-adapter.mjs';
import { readClaudeTranscript } from '../analyzers/claude-reader.mjs';
import { projectClaudeTranscript } from '../analyzers/claude-adapter.mjs';
import { readCodexSnapshot } from '../analyzers/codex-reader.mjs';
import { adaptCodexThread } from '../analyzers/codex-adapter.mjs';
import { readCodexRollout } from '../analyzers/codex-rollout.mjs';
import { loadSession } from '../analyzers/load-session.mjs';
import { analyzeDshCacheCompaction } from '../lib/dsh-cache-compaction.mjs';
import { projectFindingCalls } from '../plugin/analysis-view/lib/eval/findings.mjs';
import { summarizeFindingsWithRules } from '../lib/custom-rules.mjs';
import { latestSessionVerdict, verdictToCompareSummary } from '../lib/verdict-store.mjs';
import { normalizeProjectPath } from '../lib/host-discovery.mjs';

const MAX_RETAINED_SESSIONS = 16;

function parseJsonSafe(raw) {
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return raw; }
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map(part => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n');
}

function buildRecordsFromTurns(session) {
  const records = new Map();
  for (const turn of session.turns ?? []) {
    for (const p of turn.prompts ?? []) {
      if (Number.isSafeInteger(p.seq)) records.set(p.seq, { seq: p.seq, kind: 'user', turn: turn.number, text: p.text ?? '' });
    }
    for (const step of turn.steps ?? []) {
      if (Number.isSafeInteger(step.seq) && step.reply?.text) {
        records.set(step.seq, { seq: step.seq, kind: 'assistant', turn: turn.number, step: step.number, text: step.reply.text });
      }
      for (const call of step.calls ?? []) {
        const name = call.nativeName || call.name || '';
        if (Number.isSafeInteger(call.seq)) {
          records.set(call.seq, {
            seq: call.seq, kind: 'call', turn: turn.number, step: step.number, tool: name,
            text: call.args?.text ?? JSON.stringify(call.arguments ?? {}),
          });
        }
        if (Number.isSafeInteger(call.resultSeq)) {
          records.set(call.resultSeq, {
            seq: call.resultSeq, kind: 'result', turn: turn.number, step: step.number, tool: name,
            callSeq: call.seq, status: call.status,
            text: call.result?.text ?? '',
          });
        }
      }
    }
  }
  return records;
}

function summarizeSessionMetrics({ host, id, title, cwd, projectKey, preset, at, session, findingCalls, usage, cacheCompaction, verdict }) {
  const models = new Set();
  let toolCalls = 0;
  let toolErrors = 0;
  let unknownOutcomes = 0;
  let pairedRetries = 0;
  const callDurations = [];

  for (const turn of session.turns ?? []) {
    for (const step of turn.steps ?? []) {
      if (step.model) models.add(step.model);
      for (const call of step.calls ?? []) {
        toolCalls++;
        if (call.status === 'error') toolErrors++;
        else if (call.status === 'unknown') unknownOutcomes++;
        if (Number.isFinite(call.durationMs) && call.durationMs >= 0) callDurations.push(call.durationMs);
      }
    }
  }
  for (const row of findingCalls ?? []) {
    if (Number.isSafeInteger(row.returned)) pairedRetries++;
  }
  for (const row of usage ?? []) {
    if (row.model) models.add(row.model);
  }

  let inputTokens = null;
  let cacheReadTokens = null;
  let cacheWriteTokens = null;
  let outputTokens = null;
  for (const row of usage ?? []) {
    const inp = row.input ?? row.inputTokens ?? row.input_tokens;
    const cr = row.cacheRead ?? row.cacheReadTokens ?? row.cache_read_input_tokens;
    const cw = row.cacheWrite ?? row.cacheWriteTokens ?? row.cache_creation_input_tokens;
    const out = row.output ?? row.outputTokens ?? row.output_tokens;
    if (Number.isFinite(inp)) inputTokens = (inputTokens ?? 0) + inp;
    if (Number.isFinite(cr)) cacheReadTokens = (cacheReadTokens ?? 0) + cr;
    if (Number.isFinite(cw)) cacheWriteTokens = (cacheWriteTokens ?? 0) + cw;
    if (Number.isFinite(out)) outputTokens = (outputTokens ?? 0) + out;
  }

  const cacheSummary = cacheCompaction?.summary ?? null;
  const cacheDrops = Array.isArray(cacheCompaction?.drops) ? cacheCompaction.drops.length : null;
  const cacheDropLostTokens = Array.isArray(cacheCompaction?.drops)
    ? cacheCompaction.drops.reduce((sum, d) => sum + (d.lostCacheTokens ?? 0), 0)
    : null;
  const cacheHitRate = cacheSummary?.overallHitRate ?? (
    Number.isFinite(cacheReadTokens) && Number.isFinite(inputTokens) && (cacheReadTokens + inputTokens) > 0
      ? cacheReadTokens / (cacheReadTokens + inputTokens + (cacheWriteTokens ?? 0))
      : null
  );

  callDurations.sort((a, b) => a - b);
  const callP90Ms = callDurations.length ? callDurations[Math.max(0, Math.ceil(callDurations.length * 0.9) - 1)] : null;
  const normalizedProject = normalizeProjectPath(cwd ?? '');

  return {
    host,
    id,
    title: title || id,
    projectKey: projectKey || normalizedProject.projectKey,
    cwd: cwd ?? normalizedProject.cwd,
    preset: preset ?? null,
    at: at ?? Date.now(),
    turns: session.turns?.length ?? 0,
    models: [...models],
    toolCalls,
    toolErrors,
    unknownOutcomes,
    pairedRetries,
    findingCalls,
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    cacheHitRate,
    cacheDrops,
    cacheDropLostTokens,
    staticContextTokens: null,
    overlapShare: null,
    ttftP90Ms: null,
    callP90Ms,
    turnDurationP50Ms: null,
    occupancyMedian: null,
    verdict: verdictToCompareSummary(verdict),
  };
}

function projectDshEventsToSession(id, events, file) {
  const turns = [];
  let currentTurn = null;
  let currentStep = null;
  const callsById = new Map();
  let lastSeq = 0;

  const ensureTurn = seq => {
    if (!currentTurn) {
      currentTurn = { number: turns.length + 1, seq, start: null, prompts: [], steps: [] };
      turns.push(currentTurn);
    }
    return currentTurn;
  };
  const ensureStep = seq => {
    const turn = ensureTurn(seq);
    if (!currentStep) {
      currentStep = { number: turn.steps.length + 1, seq, calls: [], reply: null };
      turn.steps.push(currentStep);
    }
    return currentStep;
  };

  for (const ev of events) {
    if (Number.isSafeInteger(ev.seq)) lastSeq = Math.max(lastSeq, ev.seq);
    const d = ev.data ?? {};
    if (ev.type === 'turn/start') {
      currentTurn = { number: turns.length + 1, seq: ev.seq, start: Date.parse(ev.timestamp ?? '') || null, prompts: [], steps: [] };
      turns.push(currentTurn);
      currentStep = null;
      const inputText = textOf(d.input ?? d.content);
      if (inputText) currentTurn.prompts.push({ seq: ev.seq, text: inputText });
    } else if (ev.type === 'user/message') {
      const turn = ensureTurn(ev.seq);
      const txt = textOf(d.content ?? d.message?.content);
      if (txt) turn.prompts.push({ seq: ev.seq, text: txt });
    } else if (ev.type === 'assistant/message') {
      const turn = ensureTurn(ev.seq);
      const txt = textOf(d.content ?? d.message?.content);
      currentStep = { number: turn.steps.length + 1, seq: ev.seq, model: d.model ?? null, calls: [], reply: txt ? { text: txt } : null };
      turn.steps.push(currentStep);
    } else if (ev.type === 'tool/call') {
      const step = ensureStep(ev.seq);
      const argsObj = parseJsonSafe(d.arguments);
      const target = argsObj?.file_path ?? argsObj?.path ?? argsObj?.filePath ?? argsObj?.target ?? null;
      const call = {
        id: d.id ?? d.callId ?? `call-${ev.seq}`,
        seq: ev.seq,
        resultSeq: null,
        name: d.name ?? 'tool',
        nativeName: d.name ?? 'tool',
        status: 'unknown',
        target,
        args: { text: typeof d.arguments === 'string' ? d.arguments : JSON.stringify(d.arguments ?? {}) },
        result: null,
        error: null,
      };
      step.calls.push(call);
      callsById.set(call.id, call);
    } else if (ev.type === 'tool/result') {
      const call = callsById.get(d.callId ?? d.toolCallId ?? d.id);
      if (!call) continue;
      call.resultSeq = ev.seq;
      const content = d.message?.content ?? d.content;
      const isErr = Boolean(d.error || d.isError || d.message?.isError || (Array.isArray(content) && content[0]?.isError));
      call.status = isErr ? 'error' : 'returned';
      if (d.error) call.error = { code: d.error.code ?? null, name: d.error.name ?? null, message: d.error.message ?? '' };
      call.result = { text: textOf(content) || d.error?.message || '' };
    }
  }

  return { id, lastSeq, source: { host: 'dsh', file }, turns, overview: { episodes: [] } };
}

function projectCodexRolloutText(id, text, file) {
  const lines = String(text || '').split(/\r?\n/).filter(Boolean);
  const turns = [];
  let currentTurn = null;
  let currentStep = null;
  const callsById = new Map();
  const usage = [];
  let seq = 0;

  const ensureTurn = () => {
    if (!currentTurn) {
      currentTurn = { number: turns.length + 1, seq, prompts: [], steps: [] };
      turns.push(currentTurn);
    }
    return currentTurn;
  };
  const ensureStep = () => {
    const t = ensureTurn();
    if (!currentStep) {
      currentStep = { number: t.steps.length + 1, seq, calls: [], reply: null };
      t.steps.push(currentStep);
    }
    return currentStep;
  };

  for (const line of lines) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const p = row.payload ?? {};
    if (row.type === 'event_msg' && p.type === 'user_message' && p.message) {
      currentTurn = { number: turns.length + 1, seq, prompts: [{ seq, text: String(p.message) }], steps: [] };
      turns.push(currentTurn);
      currentStep = null;
      seq++;
    } else if (row.type === 'event_msg' && p.type === 'token_count' && p.info?.last_token_usage) {
      const u = p.info.last_token_usage;
      usage.push({ inputTokens: u.input_tokens, cacheReadTokens: u.cached_input_tokens, outputTokens: u.output_tokens });
    } else if (row.type === 'response_item' && p.type === 'message' && p.role === 'user') {
      const txt = textOf(p.content);
      if (txt) {
        currentTurn = { number: turns.length + 1, seq, prompts: [{ seq, text: txt }], steps: [] };
        turns.push(currentTurn);
        currentStep = null;
        seq++;
      }
    } else if (row.type === 'response_item' && p.type === 'message' && p.role === 'assistant') {
      const t = ensureTurn();
      currentStep = { number: t.steps.length + 1, seq, calls: [], reply: { text: textOf(p.content) } };
      t.steps.push(currentStep);
      seq++;
    } else if (row.type === 'response_item' && p.type === 'function_call') {
      const s = ensureStep();
      const call = {
        id: p.call_id || `fc-${seq}`,
        seq,
        resultSeq: null,
        name: p.name || 'tool',
        nativeName: p.name || 'tool',
        status: 'unknown',
        args: { text: typeof p.arguments === 'string' ? p.arguments : JSON.stringify(p.arguments ?? {}) },
        result: null,
      };
      s.calls.push(call);
      callsById.set(call.id, call);
      seq++;
    } else if (row.type === 'response_item' && p.type === 'function_call_output') {
      const call = callsById.get(p.call_id);
      if (call) {
        call.resultSeq = seq;
        const out = typeof p.output === 'string' ? p.output : JSON.stringify(p.output ?? '');
        const exitMatch = /Exit code:\s*(\d+)/i.exec(out);
        const exitCode = exitMatch ? Number(exitMatch[1]) : null;
        call.status = exitCode && exitCode !== 0 ? 'error' : 'returned';
        if (exitCode != null) call.attribution = { exitCode, code: exitCode ? 'COMMAND_EXIT_UNEXPLAINED' : null };
        call.result = { text: out };
        seq++;
      }
    }
  }

  return { session: { id, lastSeq: Math.max(0, seq - 1), source: { host: 'codex', file }, turns, overview: { episodes: [] } }, usage };
}

async function projectAntigravityTranscript(discovered, signal) {
  const path = discovered.locator.transcriptPath;
  const turns = [];
  const usage = [];
  let currentTurn = null;
  let lastSeq = 0;

  if (path && existsSync(path)) {
    const text = await readFile(path, { encoding: 'utf8', signal });
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      const seq = Number.isInteger(row.step_index) ? row.step_index : lastSeq + 1;
      lastSeq = Math.max(lastSeq, seq);
      if (row.type === 'USER_INPUT') {
        const promptText = row.user_input?.items?.map(i => i.text).filter(Boolean).join('\n') || row.text || '';
        currentTurn = { number: turns.length + 1, seq, prompts: [{ seq, text: promptText }], steps: [] };
        turns.push(currentTurn);
      } else if (row.type === 'PLANNER_RESPONSE') {
        if (!currentTurn) {
          currentTurn = { number: 1, seq, prompts: [], steps: [] };
          turns.push(currentTurn);
        }
        const calls = (row.tool_calls ?? []).map((tc, idx) => ({
          id: tc.id || `ag-${seq}-${idx}`,
          seq: seq * 10 + idx + 1,
          resultSeq: null,
          name: tc.name || 'tool',
          nativeName: tc.name || 'tool',
          status: 'returned',
          args: { text: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments ?? {}) },
          result: null,
        }));
        currentTurn.steps.push({ number: currentTurn.steps.length + 1, seq, model: row.model ?? null, calls, reply: row.response ? { text: String(row.response) } : null });
        if (row.usage) usage.push({ ...row.usage, model: row.model });
      }
    }
  }
  return { session: { id: discovered.id, lastSeq, source: { host: 'antigravity', file: path }, turns, overview: { episodes: [] } }, usage };
}

export async function loadWorkbenchSession(discovered, { ruleBundle, stateDir, signal } = {}) {
  const { host, id, title, cwd, projectKey, preset, updatedAt, locator } = discovered;
  let session;
  let usage = [];
  let events = null;
  let cacheCompaction = null;

  if (host === 'pi') {
    const native = await readPiSession(locator.file, { signal });
    const adapted = adaptPiSession(native);
    session = adapted.sessions[0];
    usage = adapted.context?.usage ?? [];
  } else if (host === 'claude') {
    const native = await readClaudeTranscript(locator.file, { signal });
    const projected = projectClaudeTranscript(native);
    const adapted = adaptPiSession(projected);
    session = adapted.sessions[0];
    session.source = { ...session.source, host: 'claude' };
    usage = adapted.context?.usage ?? [];
  } else if (host === 'codex') {
    if (locator.file && /\.json$/i.test(locator.file)) {
      const snap = await readCodexSnapshot(locator.file, { signal });
      const adapted = adaptCodexThread(snap);
      session = adapted.sessions[0];
      usage = adapted.context?.usage ?? [];
    } else if (locator.rolloutFile) {
      const text = await readCodexRollout(locator.rolloutFile, { required: true, signal });
      ({ session, usage } = projectCodexRolloutText(id, text, locator.rolloutFile));
    } else {
      throw new Error(`Codex session ${id} has no local rollout or snapshot file`);
    }
  } else if (host === 'dsh') {
    if (/\.zstd$/i.test(locator.file)) {
      const loaded = loadSession(locator.file);
      events = loaded.events;
    } else {
      const raw = await readFile(locator.file, { encoding: 'utf8', signal });
      events = raw.split(/\r?\n/).filter(Boolean).flatMap(line => {
        try { const o = JSON.parse(line); return typeof o?.seq === 'number' ? [o] : []; } catch { return []; }
      });
    }
    session = projectDshEventsToSession(id, events, locator.file);
    try { cacheCompaction = analyzeDshCacheCompaction(events); } catch { cacheCompaction = null; }
  } else if (host === 'antigravity') {
    ({ session, usage } = await projectAntigravityTranscript(discovered, signal));
  } else {
    throw new Error(`Unsupported workbench host: ${host}`);
  }

  const findingCalls = projectFindingCalls(session, { host, events }).map(row => ({ ...row, host, session: id }));
  const findings = summarizeFindingsWithRules(findingCalls, ruleBundle, { host, extras: { cacheCompaction } });
  const verdict = await latestSessionVerdict(host, id, { stateDir });
  const summary = summarizeSessionMetrics({
    host, id, title: title || session.title || id, cwd, projectKey, preset, at: updatedAt,
    session, findingCalls, usage, cacheCompaction, verdict,
  });
  const records = buildRecordsFromTurns(session);

  return {
    host,
    id,
    revision: discovered.revision,
    summary,
    session,
    findingCalls,
    findings,
    cacheCompaction,
    verdict,
    records,
  };
}

export class WorkbenchSessionCache {
  constructor(maxEntries = MAX_RETAINED_SESSIONS) {
    this.maxEntries = maxEntries;
    this.entries = new Map();
  }

  async getOrLoad(discovered, options) {
    const key = `${discovered.host}:${discovered.id}`;
    const cached = this.entries.get(key);
    if (cached && cached.revision === discovered.revision) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      return cached.value;
    }
    const value = await loadWorkbenchSession(discovered, options);
    this.entries.set(key, { revision: discovered.revision, value });
    while (this.entries.size > this.maxEntries) {
      this.entries.delete(this.entries.keys().next().value);
    }
    return value;
  }

  clear() {
    this.entries.clear();
  }
}
