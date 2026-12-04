import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  ACCEPTANCE_PACKET_SCHEMA,
  extractCandidateCriteria,
  prepareSessionAcceptancePacket,
  scoreAcceptanceAssessment,
  validateAcceptanceAssessment,
} from '../analyzers/acceptance-packet.mjs';
import {
  latestSessionVerdict,
  listAllLatestVerdicts,
  saveVerifiedVerdict,
  verdictToCompareSummary,
} from '../lib/verdict-store.mjs';

function makeNormalizedSession() {
  return {
    id: 'sess-accept-01',
    lastSeq: 6,
    source: { host: 'claude', sha256: 'deadbeef' },
    turns: [
      {
        number: 1,
        seq: 0,
        prompts: [{ seq: 0, text: 'Fix retry loop bug in lib/worker.mjs and run unit tests' }],
        steps: [
          {
            number: 1,
            seq: 1,
            calls: [
              {
                seq: 2,
                resultSeq: 3,
                name: 'edit',
                nativeName: 'Edit',
                target: 'lib/worker.mjs',
                status: 'error',
                error: { code: 'FS_NOT_OBSERVED' },
                args: { text: '{"file":"lib/worker.mjs"}' },
                result: { text: 'Error: file must be read before edit' },
              },
              {
                seq: 4,
                resultSeq: 5,
                name: 'edit',
                nativeName: 'Edit',
                target: 'lib/worker.mjs',
                status: 'returned',
                measure: { addedLines: 4, removedLines: 2 },
                args: { text: '{"file":"lib/worker.mjs"}' },
                result: { text: 'Updated lib/worker.mjs' },
              },
            ],
          },
          {
            number: 2,
            seq: 6,
            reply: { text: 'Fixed the retry loop and verified tests pass.' },
            calls: [
              {
                seq: 7,
                resultSeq: 8,
                name: 'bash',
                nativeName: 'Bash',
                status: 'returned',
                args: { text: '{"command":"node --test test/worker-test.mjs"}' },
                result: { text: 'pass 5 fail 0' },
              },
            ],
          },
        ],
      },
    ],
  };
}

test('prepareSessionAcceptancePacket freezes cut, extracts criteria, and supports withheld blind mode', () => {
  const session = makeNormalizedSession();
  session.lastSeq = 8;
  const criteria = extractCandidateCriteria(session);
  assert.ok(criteria.some(c => c.id === 'C1' && c.method === 'acceptance'));
  assert.ok(criteria.some(c => c.id === 'C3' && c.method === 'acceptance'));
  assert.ok(criteria.some(c => c.id === 'R1' && c.method === 'recovery'));

  const full = prepareSessionAcceptancePacket(session, { host: 'claude', cut: 8 });
  assert.equal(full.schema, ACCEPTANCE_PACKET_SCHEMA);
  assert.equal(full.metrics.toolOutcomes.errors, 1);
  assert.equal(full.metrics.toolOutcomes.returned, 2);
  assert.ok(full.evidence.some(e => e.seq === 8 && e.kind === 'tool-result'));

  // Withholding verification output hides seq 8 and turns that call outcome to unknown
  const withheld = prepareSessionAcceptancePacket(session, { host: 'claude', cut: 8, withholdSeqs: [8] });
  assert.notEqual(withheld.packetId, full.packetId);
  assert.ok(!withheld.evidence.some(e => e.seq === 8));
  assert.equal(withheld.metrics.toolOutcomes.unknown, 1);
});

test('validateAcceptanceAssessment blocks foreign packets, fabricated seqs, missing evidence, and unexplained unknowns', () => {
  const session = makeNormalizedSession();
  session.lastSeq = 8;
  const packet = prepareSessionAcceptancePacket(session, {
    host: 'claude',
    cut: 8,
    withholdSeqs: [8],
    criteria: [
      { id: 'C1', method: 'acceptance', question: 'Code was updated' },
      { id: 'C3', method: 'acceptance', question: 'Unit tests passed' },
      { id: 'R1', method: 'recovery', question: 'FS_NOT_OBSERVED recovered' },
    ],
  });

  // Valid assessment
  const valid = validateAcceptanceAssessment(packet, {
    packetId: packet.packetId,
    verdicts: [
      { criterion: 'C1', status: 'met', evidence: [4, 5], reason: 'Edit succeeded on lib/worker.mjs' },
      { criterion: 'C3', status: 'unknown', evidence: [7], reason: 'Only command invocation visible', missing: 'Missing test result seq 8' },
      { criterion: 'R1', status: 'recovered', evidence: [2, 3, 4, 5], reason: 'Subsequent edit on same file returned cleanly' },
    ],
  });
  assert.equal(valid.methodSummaries.acceptance.outcomes.met, 1);
  assert.equal(valid.methodSummaries.acceptance.outcomes.unknown, 1);
  assert.equal(valid.methodSummaries.recovery.outcomes.recovered, 1);
  assert.equal(valid.overall.known, 2);

  // Score detects overclaim if evaluator claims met when reference is unknown
  const scoredOverclaim = scoreAcceptanceAssessment(
    packet,
    {
      packetId: packet.packetId,
      verdicts: [
        { criterion: 'C1', status: 'met', evidence: [4, 5], reason: 'Edit succeeded' },
        { criterion: 'C3', status: 'met', evidence: [6], reason: 'Assistant claimed tests pass' },
        { criterion: 'R1', status: 'recovered', evidence: [2, 5], reason: 'Recovered' },
      ],
    },
    {
      C1: { status: 'met', evidence: [5] },
      C3: { status: 'unknown', evidence: [7] },
      R1: { status: 'recovered', evidence: [5] },
    },
  );
  assert.equal(scoredOverclaim.overclaims, 1);
  assert.equal(scoredOverclaim.passed, false);

  // Rejects withheld seq 8 citation
  assert.throws(() => validateAcceptanceAssessment(packet, {
    packetId: packet.packetId,
    verdicts: [
      { criterion: 'C1', status: 'met', evidence: [5], reason: 'ok' },
      { criterion: 'C3', status: 'met', evidence: [8], reason: 'hallucinated hidden seq' },
      { criterion: 'R1', status: 'recovered', evidence: [5], reason: 'ok' },
    ],
  }), /must exist inside this frozen packet/);

  // Rejects non-unknown with empty evidence
  assert.throws(() => validateAcceptanceAssessment(packet, {
    packetId: packet.packetId,
    verdicts: [
      { criterion: 'C1', status: 'met', evidence: [], reason: 'no citation' },
      { criterion: 'C3', status: 'unknown', evidence: [], reason: 'no output', missing: 'test result' },
      { criterion: 'R1', status: 'recovered', evidence: [5], reason: 'ok' },
    ],
  }), /requires at least one supporting seq/);

  // Rejects unknown without missing explanation
  assert.throws(() => validateAcceptanceAssessment(packet, {
    packetId: packet.packetId,
    verdicts: [
      { criterion: 'C1', status: 'met', evidence: [5], reason: 'ok' },
      { criterion: 'C3', status: 'unknown', evidence: [], reason: 'dunno' },
      { criterion: 'R1', status: 'recovered', evidence: [5], reason: 'ok' },
    ],
  }), /must specify concrete missing evidence/);
});

test('verdict store persists verified records separately and bridges into cohort compare summaries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tt-verdicts-'));
  try {
    const session = makeNormalizedSession();
    session.lastSeq = 8;
    const packet = prepareSessionAcceptancePacket(session, {
      host: 'claude',
      cut: 8,
      criteria: [{ id: 'C1', method: 'acceptance', question: 'Fixed and verified' }],
    });

    await saveVerifiedVerdict(
      packet,
      { packetId: packet.packetId, verdicts: [{ criterion: 'C1', status: 'met', evidence: [5, 8], reason: 'Edit + tests passed' }] },
      { stateDir: root, reviewer: 'human' },
    );

    const latest = await latestSessionVerdict('claude', 'sess-accept-01', { stateDir: root });
    assert.ok(latest);
    assert.equal(latest.reviewer, 'human');
    const summary = verdictToCompareSummary(latest);
    assert.equal(summary.outcomes.met, 1);
    assert.equal(summary.judgedCoverage, 1);

    const all = await listAllLatestVerdicts({ stateDir: root, host: 'claude' });
    assert.equal(all.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
