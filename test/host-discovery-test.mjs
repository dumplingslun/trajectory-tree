import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as zlib from 'node:zlib';
import { DiscoveryCache } from '../lib/discovery-cache.mjs';
import {
  SUPPORTED_HOSTS,
  detectEnvironment,
  detectHostFromFile,
  discoverAllSessions,
  discoverAntigravitySessions,
  discoverClaudeSessions,
  discoverCodexSessions,
  discoverDshSessions,
  discoverPiSessions,
  normalizeProjectPath,
} from '../lib/host-discovery.mjs';

function makeTempWorkspace() {
  return mkdtempSync(join(tmpdir(), 'tt-discovery-'));
}

function writeJsonl(file, rows) {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

function buildMultiHostFixtures(root) {
  const claudeDir = join(root, 'claude-projects');
  const piDir = join(root, 'pi-sessions');
  const codexDir = join(root, 'codex-sessions');
  const dshSessionsDir = join(root, 'dsh-sessions');
  const agDir = join(root, 'antigravity-app');

  // 1. Claude Code transcript
  const claudeFile = join(claudeDir, 'repo-alpha', 'claude-sess-01.jsonl');
  writeJsonl(claudeFile, [
    {
      type: 'user',
      sessionId: 'claude-sess-01',
      cwd: '/workspace/repo-alpha',
      timestamp: '2026-12-01T10:00:00.000Z',
      message: {
        role: 'user',
        content: [{ type: 'text', text: '<system-reminder>ignore me</system-reminder>\nFix retry timeout in worker pool' }],
      },
    },
    { type: 'assistant', sessionId: 'claude-sess-01', message: { role: 'assistant', content: [{ type: 'text', text: 'Checking...' }] } },
  ]);
  // Non-Claude JSONL should be ignored safely
  writeJsonl(join(claudeDir, 'repo-alpha', 'not-claude.jsonl'), [{ foo: 'bar' }]);

  // 2. Pi Session v3
  const piFile = join(piDir, 'repo-alpha', 'pi-sess-01.jsonl');
  writeJsonl(piFile, [
    { type: 'session', version: 3, id: 'pi-sess-01', cwd: '/workspace/repo-alpha', timestamp: '2026-12-02T12:00:00.000Z' },
    { type: 'message', id: 'm1', parentId: null, timestamp: '2026-12-02T12:00:01.000Z', message: { role: 'user', content: '<skill name="t" location="/s">\nbody\n</skill>\n\nRefactor cache invalidation' } },
  ]);
  // Invalid version Pi file should be skipped
  writeJsonl(join(piDir, 'repo-alpha', 'pi-v2.jsonl'), [{ type: 'session', version: 2, id: 'old-pi' }]);

  // 3. Codex local rollout
  const codexId = '11111111-2222-3333-4444-555555555555';
  const codexFile = join(codexDir, '2026', '12', '03', `rollout-${codexId}.jsonl`);
  writeJsonl(codexFile, [
    { type: 'session_meta', timestamp: '2026-12-03T08:00:00.000Z', payload: { id: codexId, cwd: '/workspace/repo-beta', model_provider: 'openai' } },
    { type: 'event_msg', timestamp: '2026-12-03T08:00:05.000Z', payload: { type: 'user_message', message: 'Add streaming progress bar to Eval overview' } },
  ]);

  // 4. DSH sessions: higher version (.v4.jsonl.zstd if zstd available, else .v4.jsonl) beats lower version
  const dshSessionDir = join(dshSessionsDir, 'repo-alpha-slug', 'dsh-sess-01');
  mkdirSync(dshSessionDir, { recursive: true });
  writeJsonl(join(dshSessionDir, 'session.v2.jsonl'), [
    { type: 'session', id: 'dsh-sess-01-old', cwd: '/workspace/repo-alpha', title: 'Old v2 title' },
  ]);
  const dshV4Rows = [
    { type: 'session', id: 'dsh-sess-01', cwd: '/workspace/repo-alpha', agentPreset: 'standard', createdAt: '2026-12-04T01:00:00.000Z' },
    { type: 'user/message', seq: 0, data: { content: 'Inspect KV cache drop after compaction' } },
  ];
  const dshV4Text = Buffer.from(dshV4Rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  let dshV4File;
  if (typeof zlib.zstdCompressSync === 'function') {
    dshV4File = join(dshSessionDir, 'session.v4.jsonl.zstd');
    const frame1 = zlib.zstdCompressSync(dshV4Text);
    const frame2 = zlib.zstdCompressSync(Buffer.from(JSON.stringify({ type: 'turn/end', seq: 1 }) + '\n', 'utf8'));
    writeFileSync(dshV4File, Buffer.concat([frame1, frame2]));
  } else {
    dshV4File = join(dshSessionDir, 'session.v4.jsonl');
    writeFileSync(dshV4File, dshV4Text);
  }

  // 5. Antigravity: flat desktop conversation + nested remote conversation
  const agFlatId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const agNestedId = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
  writeJsonl(join(agDir, 'brain', agFlatId, '.system_generated', 'logs', 'transcript.jsonl'), [
    { step_index: 0, type: 'USER_INPUT', created_at: '2026-12-03T15:00:00.000Z' },
  ]);
  writeJsonl(join(agDir, 'brain', 'v1', 'default', 'remote_box', agNestedId, '.system_generated', 'logs', 'transcript_full.jsonl'), [
    { step_index: 0, type: 'USER_INPUT', created_at: '2026-12-04T02:00:00.000Z' },
  ]);

  return {
    claudeDir, piDir, codexDir, dshSessionsDir, antigravityDirs: [agDir],
    files: { claudeFile, piFile, codexFile, dshV4File },
    ids: { codexId, agFlatId, agNestedId },
  };
}

test('normalizeProjectPath normalizes POSIX and Windows paths consistently', () => {
  assert.deepEqual(normalizeProjectPath('/workspace/demo///'), {
    projectKey: '/workspace/demo',
    projectName: 'demo',
    cwd: '/workspace/demo',
  });
  assert.deepEqual(normalizeProjectPath('C:\\Users\\example\\work\\demo\\'), {
    projectKey: 'c:\\users\\example\\work\\demo',
    projectName: 'demo',
    cwd: 'C:\\Users\\example\\work\\demo',
  });
  assert.deepEqual(normalizeProjectPath(''), { projectKey: '', projectName: '', cwd: null });
});

test('discoverAllSessions discovers all 5 hosts read-only, selects highest DSH version, and supports filters', async () => {
  const root = makeTempWorkspace();
  try {
    const fx = buildMultiHostFixtures(root);
    const result = await discoverAllSessions({
      claudeDir: fx.claudeDir,
      piDir: fx.piDir,
      codexDir: fx.codexDir,
      dshSessionsDir: fx.dshSessionsDir,
      antigravityDirs: fx.antigravityDirs,
    });

    assert.deepEqual(result.errors, []);
    assert.equal(result.totalDiscovered, 6);
    assert.equal(result.byHost.claude.total, 1);
    assert.equal(result.byHost.pi.total, 1);
    assert.equal(result.byHost.codex.total, 1);
    assert.equal(result.byHost.dsh.total, 1);
    assert.equal(result.byHost.antigravity.total, 2);

    const byKey = new Map(result.sessions.map(s => [`${s.host}:${s.id}`, s]));
    assert.equal(byKey.get('claude:claude-sess-01').title, 'Fix retry timeout in worker pool');
    assert.equal(byKey.get('pi:pi-sess-01').title, 'Refactor cache invalidation');
    assert.equal(byKey.get(`codex:${fx.ids.codexId}`).title, 'Add streaming progress bar to Eval overview');
    assert.equal(byKey.get('dsh:dsh-sess-01').title, 'Inspect KV cache drop after compaction');
    assert.equal(byKey.get('dsh:dsh-sess-01').preset, 'standard');
    assert.ok(byKey.has(`antigravity:${fx.ids.agFlatId}`));
    assert.ok(byKey.has(`antigravity:${fx.ids.agNestedId}`));

    // Project filter
    const alphaOnly = await discoverAllSessions({
      claudeDir: fx.claudeDir,
      piDir: fx.piDir,
      codexDir: fx.codexDir,
      dshSessionsDir: fx.dshSessionsDir,
      antigravityDirs: fx.antigravityDirs,
      project: '/workspace/repo-alpha',
    });
    assert.equal(alphaOnly.sessions.length, 3);
    assert.deepEqual(alphaOnly.sessions.map(s => s.host).sort(), ['claude', 'dsh', 'pi']);

    // Query + host filter
    const queried = await discoverAllSessions({
      claudeDir: fx.claudeDir,
      piDir: fx.piDir,
      codexDir: fx.codexDir,
      dshSessionsDir: fx.dshSessionsDir,
      antigravityDirs: fx.antigravityDirs,
      hosts: ['codex', 'pi'],
      query: 'streaming',
    });
    assert.equal(queried.sessions.length, 1);
    assert.equal(queried.sessions[0].host, 'codex');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('DiscoveryCache caches unchanged sessions and invalidates only modified revisions', async () => {
  const root = makeTempWorkspace();
  try {
    const fx = buildMultiHostFixtures(root);
    const cache = new DiscoveryCache(join(root, 'cache'));
    const opts = {
      claudeDir: fx.claudeDir,
      piDir: fx.piDir,
      codexDir: fx.codexDir,
      dshSessionsDir: fx.dshSessionsDir,
      antigravityDirs: [],
      cache,
    };

    const first = await discoverAllSessions(opts);
    assert.equal(first.cache.hits, 0);
    assert.equal(first.cache.misses, 6); // 4 valid sessions + 2 non-session JSONL files

    const second = await discoverAllSessions(opts);
    assert.equal(second.cache.hits, 6);
    assert.equal(second.cache.misses, 0);

    // Mutate one file so its revision changes; other 5 remain cache hits.
    writeJsonl(fx.files.piFile, [
      { type: 'session', version: 3, id: 'pi-sess-01', cwd: '/workspace/repo-alpha', timestamp: '2026-12-02T12:00:00.000Z' },
      { type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: 'Updated Pi prompt title' } },
    ]);
    const future = new Date(Date.now() + 5000);
    utimesSync(fx.files.piFile, future, future);

    const third = await discoverAllSessions(opts);
    assert.equal(third.cache.hits, 5);
    assert.equal(third.cache.misses, 1);
    assert.equal(third.sessions.find(s => s.host === 'pi').title, 'Updated Pi prompt title');

    const disk = await cache.inspectDisk();
    assert.equal(disk.exists, true);
    assert.ok(disk.entries >= 4);
    assert.ok(disk.bytes > 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('discoverCodexSessions merges app-server threads and degrades gracefully on RPC failure', async () => {
  const root = makeTempWorkspace();
  try {
    const fx = buildMultiHostFixtures(root);
    const merged = await discoverCodexSessions({
      codexDir: fx.codexDir,
      useCodexAppServer: true,
      codexLister: async () => ({
        sessions: [
          { session: fx.ids.codexId, title: 'RPC Title Override', cwd: '/workspace/repo-beta', updatedAt: '2026-12-04T05:00:00.000Z' },
          { session: '22222222-3333-4444-5555-666666666666', title: 'RPC Only Thread', cwd: '/workspace/repo-gamma', updatedAt: '2026-12-04T06:00:00.000Z' },
        ],
      }),
    });
    assert.equal(merged.sessions.length, 2);
    const updated = merged.sessions.find(s => s.id === fx.ids.codexId);
    assert.equal(updated.source, 'codex-app-server');
    assert.equal(updated.title, 'RPC Title Override');
    assert.equal(updated.locator.rolloutFile, fx.files.codexFile);

    const fallback = await discoverCodexSessions({
      codexDir: fx.codexDir,
      useCodexAppServer: true,
      codexLister: async () => { throw new Error('codex binary unavailable'); },
    });
    assert.equal(fallback.sessions.length, 1);
    assert.match(fallback.warning, /codex binary unavailable/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('detectHostFromFile identifies Claude, Pi, Codex rollout, Codex snapshot, and DSH files', async () => {
  const root = makeTempWorkspace();
  try {
    const fx = buildMultiHostFixtures(root);
    assert.equal(await detectHostFromFile(fx.files.claudeFile), 'claude');
    assert.equal(await detectHostFromFile(fx.files.piFile), 'pi');
    assert.equal(await detectHostFromFile(fx.files.codexFile), 'codex');
    assert.equal(await detectHostFromFile(fx.files.dshV4File), 'dsh');

    const snapshotFile = join(root, 'codex-snap.json');
    writeFileSync(snapshotFile, JSON.stringify({ thread: { id: 'thr-1', turns: [] } }), 'utf8');
    assert.equal(await detectHostFromFile(snapshotFile), 'codex');

    const unknownFile = join(root, 'plain.txt');
    writeFileSync(unknownFile, 'hello world\n', 'utf8');
    assert.equal(await detectHostFromFile(unknownFile), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('detectEnvironment reports runtime, host discovery summary, binaries, and cache state', async () => {
  const root = makeTempWorkspace();
  try {
    const fx = buildMultiHostFixtures(root);
    const cache = new DiscoveryCache(join(root, 'cache'));
    const envReport = await detectEnvironment({
      claudeDir: fx.claudeDir,
      piDir: fx.piDir,
      codexDir: fx.codexDir,
      dshSessionsDir: fx.dshSessionsDir,
      antigravityDirs: fx.antigravityDirs,
      cache,
      home: root,
    });
    assert.equal(envReport.node.portableReady, true);
    assert.equal(envReport.totalSessions, 6);
    for (const host of SUPPORTED_HOSTS) assert.ok(envReport.hosts[host]);
    assert.equal(envReport.cache.exists, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('individual host discoverers handle missing directories without throwing', async () => {
  const missing = join(tmpdir(), 'tt-nonexistent-' + Date.now());
  for (const fn of [
    () => discoverClaudeSessions({ claudeDir: missing }),
    () => discoverPiSessions({ piDir: missing }),
    () => discoverCodexSessions({ codexDir: missing }),
    () => discoverDshSessions({ dshSessionsDir: missing }),
    () => discoverAntigravitySessions({ antigravityDirs: [missing] }),
  ]) {
    const res = await fn();
    assert.equal(res.exists, false);
    assert.deepEqual(res.sessions, []);
  }
});
