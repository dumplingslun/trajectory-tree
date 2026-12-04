import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  COMPARE_SCHEMA,
  compareAroundIntervention,
  compareCohorts,
  comparePairedReplay,
  summarizeEvalDatasetForCompare,
} from '../analyzers/cohort-compare.mjs';
import { getIntervention, listInterventions, recordIntervention } from '../lib/interventions.mjs';

const DAY = 86_400_000;

function makeSession(overrides = {}) {
  return {
    host: 'dsh',
    id: 's-' + Math.random().toString(16).slice(2, 8),
    title: 'Sample task',
    projectKey: '/workspace/demo',
    preset: 'standard',
    at: Date.parse('2026-12-01T12:00:00.000Z'),
    turns: 5,
    models: ['model-a'],
    toolCalls: 20,
    toolErrors: 4,
    unknownOutcomes: 0,
    pairedRetries: 2,
    findingCalls: [
      { code: 'FS_NOT_OBSERVED', turn: 1, seq: 10 },
      { code: 'COMMAND_SYNTAX', turn: 2, seq: 20 },
    ],
    inputTokens: 10_000,
    cacheReadTokens: 30_000,
    cacheWriteTokens: 2_000,
    outputTokens: 2_500,
    cacheDrops: 2,
    cacheDropLostTokens: 12_000,
    staticContextTokens: 8_000,
    overlapShare: 0.25,
    ttftP90Ms: 1800,
    callP90Ms: 900,
    turnDurationP50Ms: 4200,
    occupancyMedian: 42,
    verdict: { total: 2, known: 2, outcomes: { met: 1, not_met: 1, unknown: 0 } },
    ...overrides,
  };
}

test('intervention ledger persists, lists, and fetches checkpoints append-only', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tt-intv-'));
  try {
    const first = await recordIntervention(root, {
      title: 'Trim duplicated Skill descriptions',
      exitType: 'knowledge',
      at: '2026-12-01T00:00:00.000Z',
      scope: { project: '/workspace/demo/', host: 'DSH', preset: 'standard' },
      linkedDiagnosis: { codes: ['FS_NOT_OBSERVED'] },
    });
    const second = await recordIntervention(root, {
      title: 'Fix wrapper path quoting',
      exitType: 'repair',
      at: '2026-12-03T00:00:00.000Z',
      scope: { project: '/workspace/demo', host: 'claude' },
    });

    const all = await listInterventions(root);
    assert.equal(all.length, 2);
    assert.equal(all[0].id, second.entry.id);
    assert.equal(all[1].scope.project, '/workspace/demo');
    assert.equal(all[1].scope.host, 'dsh');

    const dshOnly = await listInterventions(root, { host: 'dsh' });
    assert.equal(dshOnly.length, 1);
    assert.equal(dshOnly[0].id, first.entry.id);

    const found = await getIntervention(root, first.entry.id);
    assert.equal(found.title, 'Trim duplicated Skill descriptions');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('compareAroundIntervention splits Before/After windows, computes deltas, and tracks resolved vs newly introduced signals', () => {
  const pivot = Date.parse('2026-12-01T00:00:00.000Z');
  const before = Array.from({ length: 5 }, (_, i) => makeSession({
    id: `before-${i}`,
    at: pivot - (i + 1) * DAY,
    toolCalls: 20,
    toolErrors: 4,
    cacheReadTokens: 20_000,
    inputTokens: 20_000,
    staticContextTokens: 9_000,
    overlapShare: 0.28,
    findingCalls: [{ code: 'FS_NOT_OBSERVED' }, { code: 'FS_NOT_OBSERVED' }],
    verdict: { total: 2, known: 2, outcomes: { met: 1, not_met: 1, unknown: 0 } },
  }));
  const after = Array.from({ length: 5 }, (_, i) => makeSession({
    id: `after-${i}`,
    at: pivot + (i + 1) * DAY,
    toolCalls: 20,
    toolErrors: 1,
    cacheReadTokens: 35_000,
    inputTokens: 5_000,
    staticContextTokens: 6_000,
    overlapShare: 0.08,
    findingCalls: [{ code: 'COMMAND_TIMEOUT' }],
    verdict: { total: 2, known: 2, outcomes: { met: 2, not_met: 0, unknown: 0 } },
  }));
  // Out-of-scope session should be excluded by intervention.scope
  const otherProject = makeSession({ id: 'other', at: pivot + DAY, projectKey: '/workspace/other', toolErrors: 19 });

  const result = compareAroundIntervention(
    [...before, ...after, otherProject],
    {
      id: 'intv_1',
      title: 'Deduplicate context and add read-before-edit guidance',
      at: pivot,
      exitType: 'knowledge',
      scope: { project: '/workspace/demo', host: 'dsh', preset: 'standard' },
      linkedDiagnosis: { codes: ['FS_NOT_OBSERVED'] },
    },
    { windowDays: 7 },
  );

  assert.equal(result.schema, COMPARE_SCHEMA);
  assert.equal(result.cohortA.sessions, 5);
  assert.equal(result.cohortB.sessions, 5);
  assert.equal(result.metrics.execution.toolErrorRate.status, 'improved');
  assert.equal(result.metrics.context.staticContextTokens.status, 'improved');
  assert.equal(result.metrics.cache.cacheHitRate.status, 'improved');
  assert.equal(result.metrics.acceptance.acceptancePassRate.status, 'improved');
  assert.deepEqual(result.comparabilityWarnings, []);

  const fsRow = result.signalDiff.find(r => r.code === 'FS_NOT_OBSERVED');
  assert.equal(fsRow.focused, true);
  assert.equal(fsRow.status, 'resolved');

  const timeoutRow = result.signalDiff.find(r => r.code === 'COMMAND_TIMEOUT');
  assert.equal(timeoutRow.status, 'newly-introduced');
});

test('compareCohorts flags small sample, model shift, occupancy shift, and host mismatch confounders', () => {
  const a = [makeSession({ host: 'claude', models: ['model-old'], occupancyMedian: 25 })];
  const b = [makeSession({ host: 'codex', models: ['model-new'], occupancyMedian: 68 })];
  const cmp = compareCohorts(a, b);
  const codes = cmp.comparabilityWarnings.map(w => w.code);
  assert.ok(codes.includes('SMALL_SAMPLE'));
  assert.ok(codes.includes('MODEL_SHIFT'));
  assert.ok(codes.includes('OCCUPANCY_SHIFT'));
  assert.ok(codes.includes('HOST_MISMATCH'));
});

test('comparePairedReplay omits SMALL_SAMPLE warning and summarizes buildEvalData without inventing missing telemetry', () => {
  const s1 = summarizeEvalDatasetForCompare({
    host: 'claude',
    title: 'Original failing run',
    totalTurns: 3,
    whole: { outcomes: { calls: 10, errors: 3, unknown: 0 }, usage: { output: 900 }, timing: {} },
    turns: [{ metrics: { timing: { turns: { ms: 3000 } } } }],
    findingCalls: [{ code: 'COMMAND_SYNTAX', returned: null }],
  }, { id: 'run-1', cwd: '/workspace/demo' });
  const s2 = summarizeEvalDatasetForCompare({
    host: 'claude',
    title: 'Fixed replay',
    totalTurns: 2,
    whole: { outcomes: { calls: 8, errors: 0, unknown: 0 }, usage: { output: 600 }, timing: {} },
    turns: [{ metrics: { timing: { turns: { ms: 1800 } } } }],
    findingCalls: [],
  }, { id: 'run-2', cwd: '/workspace/demo' });

  // Unavailable cache metrics stay null, not zero
  assert.equal(s1.cacheHitRate, null);
  assert.equal(s1.staticContextTokens, null);

  const replay = comparePairedReplay(s1, s2, { targetCodes: ['COMMAND_SYNTAX'] });
  assert.equal(replay.mode, 'paired-replay');
  assert.ok(!replay.comparabilityWarnings.some(w => w.code === 'SMALL_SAMPLE'));
  assert.equal(replay.metrics.execution.toolErrorRate.status, 'improved');
  assert.equal(replay.metrics.cache.cacheHitRate.status, 'insufficient');
  assert.equal(replay.signalDiff[0].status, 'resolved');
});
