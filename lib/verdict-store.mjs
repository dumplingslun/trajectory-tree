import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { defaultStateDir } from './discovery-cache.mjs';
import { validateAcceptanceAssessment } from '../analyzers/acceptance-packet.mjs';

export const VERDICT_RECORD_SCHEMA = 'trajectory-verdict-record/1';
const ALLOWED_REVIEWERS = new Set(['human', 'model', 'hybrid']);

export function verdictsDir(stateDir = defaultStateDir()) {
  return join(stateDir, 'verdicts');
}

export function verdictFilePath(host, sessionId, { stateDir = defaultStateDir() } = {}) {
  const safeHost = String(host || 'unknown').toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  const hash = createHash('sha256').update(`${safeHost}:${sessionId}`).digest('hex').slice(0, 20);
  return join(verdictsDir(stateDir), `${safeHost}-${hash}.jsonl`);
}

// Always runs strict deterministic validation before persisting so fabricated
// seq citations or ungrounded claims can never enter the verdict store.
export async function saveVerifiedVerdict(packet, assessment, { stateDir = defaultStateDir(), reviewer = 'human', model = null } = {}) {
  if (!ALLOWED_REVIEWERS.has(reviewer)) {
    throw new Error(`Invalid reviewer "${reviewer}". Expected one of: ${[...ALLOWED_REVIEWERS].join(', ')}`);
  }
  const verified = validateAcceptanceAssessment(packet, assessment);
  const record = {
    schema: VERDICT_RECORD_SCHEMA,
    recordedAt: Date.now(),
    reviewer,
    ...(model ? { model: String(model) } : {}),
    ...verified,
  };
  const file = verdictFilePath(verified.source.host, verified.source.session, { stateDir });
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, JSON.stringify(record) + '\n', 'utf8');
  return { record, file };
}

function parseJsonlRecords(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row?.schema === VERDICT_RECORD_SCHEMA && row.packetId) rows.push(row);
    } catch { /* ignore torn line */ }
  }
  return rows;
}

export async function listSessionVerdicts(host, sessionId, { stateDir = defaultStateDir() } = {}) {
  const file = verdictFilePath(host, sessionId, { stateDir });
  if (!existsSync(file)) return [];
  const rows = parseJsonlRecords(await readFile(file, 'utf8'));
  return rows.sort((a, b) => b.recordedAt - a.recordedAt);
}

export function verdictToCompareSummary(record) {
  if (!record) return null;
  const acceptance = record.methodSummaries?.acceptance;
  if (acceptance) return acceptance;
  return {
    total: record.overall?.total ?? 0,
    known: record.overall?.known ?? 0,
    judgedCoverage: record.overall?.judgedCoverage ?? null,
    outcomes: { met: 0, not_met: 0, unknown: record.overall?.total ?? 0 },
  };
}

export async function latestSessionVerdict(host, sessionId, options = {}) {
  const rows = await listSessionVerdicts(host, sessionId, options);
  return rows[0] ?? null;
}

export async function listAllLatestVerdicts({ stateDir = defaultStateDir(), host } = {}) {
  const dir = verdictsDir(stateDir);
  if (!existsSync(dir)) return [];
  const names = await readdir(dir);
  const results = [];
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    if (host && !name.startsWith(`${host.toLowerCase()}-`)) continue;
    const rows = parseJsonlRecords(await readFile(join(dir, name), 'utf8'));
    if (!rows.length) continue;
    rows.sort((a, b) => b.recordedAt - a.recordedAt);
    results.push(rows[0]);
  }
  return results.sort((a, b) => b.recordedAt - a.recordedAt);
}
