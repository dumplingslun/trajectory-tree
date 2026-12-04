import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  RULES_SCHEMA,
  applyCustomMatchers,
  loadRuleBundle,
  mergeRulePacks,
  replayRules,
  summarizeFindingsWithRules,
  validateRulePack,
  validateSafeRegex,
} from '../lib/custom-rules.mjs';

test('validateSafeRegex accepts safe patterns and blocks nested quantifiers, backrefs, and stateful flags', () => {
  assert.equal(validateSafeRegex('Another command \\(pid=\\d+\\)', 'i').ok, true);
  assert.equal(validateSafeRegex('([a-z]+)+', 'i').ok, false);
  assert.equal(validateSafeRegex('(a|a)+', 'i').ok, false);
  assert.equal(validateSafeRegex('(foo)\\1', 'i').ok, false);
  assert.equal(validateSafeRegex('foo', 'g').ok, false);
  assert.equal(validateSafeRegex('a'.repeat(300), 'i').ok, false);
});

test('validateRulePack enforces schema, directions, focus, and thresholds', () => {
  const valid = validateRulePack({
    schema: RULES_SCHEMA,
    thresholds: { longCallMs: 15000, cacheDropMinTokens: 5000, overlapMinShare: 0.2 },
    matchers: [{
      id: 'proj.bazel-lock',
      when: { tool: ['bash'], exitCode: [9], textRegex: 'holds the client lock' },
      classify: { code: 'CUSTOM_BAZEL_LOCK', focus: 'recovery', layer: 'host-environment', label: 'Bazel 锁冲突' },
    }],
    signals: [{
      id: 'C-O1',
      when: { code: ['CUSTOM_BAZEL_LOCK'], minTurns: 2 },
      direction: 'recover',
      label: '核对并发 Bazel 进程',
      summary: '存在并发锁冲突',
      factors: ['检查并行子代理构建'],
    }],
    suppressions: [{
      id: 'proj.rg-miss',
      when: { code: ['COMMAND_EXIT_UNEXPLAINED'], commandPrefix: 'rg ', exitCode: [1] },
      reason: '预期探测未命中',
    }],
  }, 'project');
  assert.equal(valid.ok, true);
  assert.equal(valid.pack.matchers.length, 1);
  assert.equal(valid.pack.signals.length, 1);
  assert.equal(valid.pack.suppressions.length, 1);

  const invalid = validateRulePack({
    schema: 'wrong/1',
    thresholds: { overlapMinShare: 1.5, bogus: 1 },
    matchers: [{ id: '', when: { textRegex: '(a+)+' }, classify: { code: 'bad code', label: '' } }],
    signals: [{ id: 'X', when: {}, direction: 'auto-fix', label: 'x', summary: 'y', factors: [] }],
  });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.length >= 6);
});

test('applyCustomMatchers augments unclassified entries without mutating Observed fields and supports suppressions', () => {
  const pack = validateRulePack({
    schema: RULES_SCHEMA,
    matchers: [{
      id: 'proj.bazel-lock',
      when: { tool: ['bash'], exitCode: [9], textRegex: 'client lock' },
      classify: { code: 'CUSTOM_BAZEL_LOCK', focus: 'recovery', layer: 'host-environment', label: 'Bazel 锁冲突' },
    }],
    signals: [{
      id: 'C-O1',
      when: { code: ['CUSTOM_BAZEL_LOCK'], minTurns: 2 },
      direction: 'recover',
      label: '核对并发 Bazel 进程',
      summary: '多轮出现 Bazel 锁冲突。',
      factors: ['检查后台构建进程'],
    }],
    suppressions: [{
      id: 'proj.rg-miss',
      when: { code: ['COMMAND_EXIT_UNEXPLAINED'], commandPrefix: 'rg ', exitCode: [1] },
      reason: '预期探测未命中',
    }],
  }, 'project').pack;
  const bundle = mergeRulePacks([pack]);

  const entries = [
    {
      session: 's1', turn: 1, seq: 10, result: 11, tool: 'bash', status: 'error',
      code: 'UNCLASSIFIED_OUTPUT', certainty: 'unknown', exitCode: 9,
      reportedCode: 'EXIT_9', reportedMessage: 'Another command holds the client lock',
    },
    {
      session: 's1', turn: 2, seq: 20, result: 21, tool: 'bash', status: 'error',
      code: 'UNCLASSIFIED_OUTPUT', certainty: 'unknown', exitCode: 9,
      reportedCode: 'EXIT_9', reportedMessage: 'Another command holds the client lock',
    },
    {
      session: 's1', turn: 3, seq: 30, result: 31, tool: 'bash', status: 'returned',
      code: 'COMMAND_EXIT_UNEXPLAINED', certainty: 'observed', exitCode: 1,
      command: { script: 'rg foo src/', feedback: { exitCode: 1 } },
    },
  ];

  const augmented = applyCustomMatchers(entries, bundle);
  // Native Observed fields remain intact
  assert.equal(augmented[0].status, 'error');
  assert.equal(augmented[0].reportedCode, 'EXIT_9');
  assert.equal(augmented[0].exitCode, 9);
  assert.equal(augmented[0].code, 'CUSTOM_BAZEL_LOCK');
  assert.equal(augmented[0].customRule.originalCode, 'UNCLASSIFIED_OUTPUT');
  assert.equal(augmented[2].suppressedBy.id, 'proj.rg-miss');

  const summarized = summarizeFindingsWithRules(entries, bundle, {
    extras: {
      cacheCompaction: { drops: [{ seq: 50, lostCacheTokens: 12000 }] },
      contextOverlap: { overallShare: 0.22, pairs: [{ id: 1 }] },
    },
  });
  assert.equal(summarized.unclassified.length, 0);
  const bazelGroup = summarized.groups.find(g => g.code === 'CUSTOM_BAZEL_LOCK');
  assert.ok(bazelGroup);
  assert.equal(bazelGroup.focus, 'recovery');
  assert.ok(bazelGroup.signals.some(s => s.rule === 'C-O1' && s.ruleSource === 'project' && s.state === 'lead'));

  const rgGroup = summarized.groups.find(g => g.code === 'COMMAND_EXIT_UNEXPLAINED');
  assert.equal(rgGroup.observationOnly, true);
  assert.equal(rgGroup.signals.length, 0);

  assert.equal(summarized.contextSignals.length, 2);
  assert.ok(summarized.contextSignals.some(s => s.rule === 'T-CACHE-DROP'));
  assert.ok(summarized.contextSignals.some(s => s.rule === 'T-CONTEXT-OVERLAP'));

  const replay = replayRules(entries, bundle);
  assert.equal(replay.before.unclassified, 2);
  assert.equal(replay.after.unclassified, 0);
  assert.equal(replay.newlyMatchedCount, 2);
  assert.equal(replay.suppressedCount, 1);
  assert.ok(replay.newSignals.some(s => s.rule === 'C-O1'));
});

test('loadRuleBundle merges user and project rule files cleanly in order', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tt-rules-'));
  try {
    const stateDir = join(root, 'user-state');
    const projectRoot = join(root, 'repo');
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(join(projectRoot, '.trajectory-tree'), { recursive: true });

    writeFileSync(join(stateDir, 'rules.json'), JSON.stringify({
      schema: RULES_SCHEMA,
      thresholds: { longCallMs: 20000, cacheDropMinTokens: 6000 },
    }), 'utf8');
    writeFileSync(join(projectRoot, '.trajectory-tree', 'rules.json'), JSON.stringify({
      schema: RULES_SCHEMA,
      thresholds: { longCallMs: 12000 },
      matchers: [{
        id: 'repo.custom',
        when: { tool: ['bash'], textRegex: 'ECONNRESET' },
        classify: { code: 'CUSTOM_CONN_RESET', focus: 'recovery', label: '连接被重置' },
      }],
    }), 'utf8');

    const loaded = await loadRuleBundle({ projectRoot, stateDir });
    assert.equal(loaded.ok, true);
    assert.equal(loaded.files.length, 2);
    // Project overrides user; user overrides default
    assert.equal(loaded.bundle.thresholds.longCallMs, 12000);
    assert.equal(loaded.bundle.thresholds.cacheDropMinTokens, 6000);
    assert.equal(loaded.bundle.matchers.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
