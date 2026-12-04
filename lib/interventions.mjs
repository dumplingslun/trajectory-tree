import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { normalizeProjectPath } from './host-discovery.mjs';

export const INTERVENTION_SCHEMA = 'trajectory-intervention/1';
export const INTERVENTION_EXITS = Object.freeze(['repair', 'capability', 'knowledge', 'recover', 'no-action']);

export function interventionsFile(projectRoot) {
  return join(projectRoot, '.trajectory-tree', 'interventions.jsonl');
}

function generateInterventionId(at) {
  const d = new Date(at);
  const pad = n => String(n).padStart(2, '0');
  const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
  return `intv_${stamp}_${randomBytes(3).toString('hex')}`;
}

export function validateIntervention(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Intervention must be an object');
  }
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title) throw new Error('Intervention requires a non-empty title');

  const exitType = input.exitType ?? 'repair';
  if (!INTERVENTION_EXITS.includes(exitType)) {
    throw new Error(`Intervention exitType must be one of: ${INTERVENTION_EXITS.join(', ')}`);
  }

  const at = input.at == null ? Date.now() : (typeof input.at === 'string' ? Date.parse(input.at) : Number(input.at));
  if (!Number.isFinite(at) || at <= 0) throw new Error('Intervention timestamp "at" must be valid');

  const rawScope = input.scope && typeof input.scope === 'object' ? input.scope : {};
  const project = rawScope.project ? normalizeProjectPath(rawScope.project).projectKey : '';
  const scope = {
    ...(project ? { project } : {}),
    ...(typeof rawScope.host === 'string' && rawScope.host ? { host: rawScope.host.toLowerCase() } : {}),
    ...(typeof rawScope.preset === 'string' && rawScope.preset ? { preset: rawScope.preset } : {}),
  };

  return {
    schema: INTERVENTION_SCHEMA,
    id: typeof input.id === 'string' && input.id.trim() ? input.id.trim() : generateInterventionId(at),
    at: Math.round(at),
    title,
    exitType,
    scope,
    ...(input.linkedDiagnosis && typeof input.linkedDiagnosis === 'object' ? { linkedDiagnosis: input.linkedDiagnosis } : {}),
    ...(input.artifacts && typeof input.artifacts === 'object' ? { artifacts: input.artifacts } : {}),
    ...(typeof input.expectedOutcome === 'string' && input.expectedOutcome.trim() ? { expectedOutcome: input.expectedOutcome.trim() } : {}),
    ...(typeof input.notes === 'string' && input.notes.trim() ? { notes: input.notes.trim() } : {}),
  };
}

export async function recordIntervention(projectRoot, input, { file = interventionsFile(projectRoot) } = {}) {
  const entry = validateIntervention(input);
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, JSON.stringify(entry) + '\n', 'utf8');
  return { entry, file };
}

export async function listInterventions(projectRoot, { file = interventionsFile(projectRoot), host, exitType } = {}) {
  if (!existsSync(file)) return [];
  const text = await readFile(file, 'utf8');
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row?.schema !== INTERVENTION_SCHEMA || !row.id) continue;
      if (host && row.scope?.host && row.scope.host !== host.toLowerCase()) continue;
      if (exitType && row.exitType !== exitType) continue;
      rows.push(row);
    } catch { /* skip torn tail line */ }
  }
  return rows.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
}

export async function getIntervention(projectRoot, id, options = {}) {
  const rows = await listInterventions(projectRoot, options);
  return rows.find(row => row.id === id) ?? null;
}
