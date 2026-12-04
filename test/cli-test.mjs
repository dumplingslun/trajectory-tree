import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildInstallPlan, parseCliArgs, runCli } from '../lib/cli.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

function captureRun(argv, options = {}) {
  const out = [];
  const err = [];
  return runCli(argv, {
    ...options,
    stdout: line => out.push(line),
    stderr: line => err.push(line),
  }).then(code => ({ code, stdout: out.join('\n'), stderr: err.join('\n') }));
}

function makeFixtureRoot() {
  const root = mkdtempSync(join(tmpdir(), 'tt-cli-'));
  const claudeDir = join(root, 'claude');
  const dshSessionsDir = join(root, 'dsh');
  mkdirSync(join(claudeDir, 'demo'), { recursive: true });
  writeFileSync(
    join(claudeDir, 'demo', 'abc123456.jsonl'),
    JSON.stringify({ type: 'user', sessionId: 'abc123456', cwd: '/workspace/demo', message: { role: 'user', content: 'Debug build failure' } }) + '\n',
    'utf8',
  );
  writeFileSync(
    join(claudeDir, 'demo', 'abc999999.jsonl'),
    JSON.stringify({ type: 'user', sessionId: 'abc999999', cwd: '/workspace/demo', message: { role: 'user', content: 'Second session with same prefix' } }) + '\n',
    'utf8',
  );
  mkdirSync(join(dshSessionsDir, 'demo', 'dsh-unique-01'), { recursive: true });
  writeFileSync(
    join(dshSessionsDir, 'demo', 'dsh-unique-01', 'session.v4.jsonl'),
    JSON.stringify({ type: 'session', id: 'dsh-unique-01', cwd: '/workspace/demo', title: 'DSH sample session' }) + '\n',
    'utf8',
  );
  return {
    root,
    discoveryOptions: {
      claudeDir,
      piDir: join(root, 'pi-missing'),
      codexDir: join(root, 'codex-missing'),
      dshSessionsDir,
      antigravityDirs: [],
    },
  };
}

test('parseCliArgs handles positionals, value flags, = syntax, repeated flags, and errors', () => {
  const parsed = parseCliArgs(['list', '--host', 'claude', '--host=dsh', '--limit', '10', '--json']);
  assert.equal(parsed.command, 'list');
  assert.deepEqual(parsed.all('--host'), ['claude', 'dsh']);
  assert.equal(parsed.get('--limit'), '10');
  assert.equal(parsed.has('--json'), true);

  assert.throws(() => parseCliArgs(['list', '--limit']), /Missing value for --limit/);
});

test('runCli doctor and list produce valid structured JSON and readable text', async () => {
  const fx = makeFixtureRoot();
  try {
    const docJson = await captureRun(['doctor', '--json', '--no-cache'], { discoveryOptions: fx.discoveryOptions, home: fx.root });
    assert.equal(docJson.code, 0);
    const docData = JSON.parse(docJson.stdout);
    assert.equal(docData.ok, true);
    assert.equal(docData.totalSessions, 3);
    assert.equal(docData.hosts.claude.total, 2);
    assert.equal(docData.hosts.dsh.total, 1);

    const listText = await captureRun(['list', '--host', 'claude,dsh', '--no-cache'], { discoveryOptions: fx.discoveryOptions, home: fx.root });
    assert.equal(listText.code, 0);
    assert.match(listText.stdout, /Debug build failure/);
    assert.match(listText.stdout, /DSH sample session/);

    const listJson = await captureRun(['list', '--query', 'Debug', '--json', '--no-cache'], { discoveryOptions: fx.discoveryOptions, home: fx.root });
    assert.equal(listJson.code, 0);
    const listData = JSON.parse(listJson.stdout);
    assert.equal(listData.sessions.length, 1);
    assert.equal(listData.sessions[0].id, 'abc123456');
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('runCli open rejects ambiguous prefixes and gives structured guidance for DSH native sessions', async () => {
  const fx = makeFixtureRoot();
  try {
    const ambiguous = await captureRun(['open', 'abc', '--json', '--no-cache'], { discoveryOptions: fx.discoveryOptions, home: fx.root });
    assert.equal(ambiguous.code, 1);
    assert.match(JSON.parse(ambiguous.stdout).error, /Ambiguous session prefix/);

    const dshOpen = await captureRun(['open', 'dsh-unique', '--json', '--no-cache'], { discoveryOptions: fx.discoveryOptions, home: fx.root });
    assert.equal(dshOpen.code, 1);
    const payload = JSON.parse(dshOpen.stdout);
    assert.equal(payload.host, 'dsh');
    assert.equal(payload.session, 'dsh-unique-01');
    assert.match(payload.hint, /DSH Web/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('buildInstallPlan and install --dry-run deduplicate shared portable steps cleanly', async () => {
  const plan = buildInstallPlan('all', { repoRoot: REPO_ROOT, dest: '/tmp/ag-plugin' });
  const labels = plan.steps.map(s => s.label);
  assert.equal(labels.filter(l => l === 'Install portable-tools dependencies').length, 1);
  assert.equal(labels.filter(l => l === 'Sync host skills').length, 1);
  assert.ok(labels.includes('Package Codex plugin'));
  assert.ok(labels.includes('Package Claude plugin'));
  assert.ok(labels.includes('Install Antigravity sidebar plugin'));
  assert.ok(plan.notes.some(n => n.includes('dsh plugin')));

  const dry = await captureRun(['install', 'all', '--dry-run', '--json']);
  assert.equal(dry.code, 0);
  const parsed = JSON.parse(dry.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.steps.length, plan.steps.length);

  const invalid = await captureRun(['install', 'unknown-host', '--dry-run', '--json']);
  assert.equal(invalid.code, 1);
  assert.match(JSON.parse(invalid.stdout).error, /Unsupported install target/);
});

test('executable bin/trajectory-tree.mjs runs --version and --help cleanly', () => {
  const ver = spawnSync(process.execPath, [join(REPO_ROOT, 'bin', 'trajectory-tree.mjs'), '--version'], { encoding: 'utf8' });
  assert.equal(ver.status, 0);
  assert.match(ver.stdout.trim(), /^\d+\.\d+\.\d+/);

  const help = spawnSync(process.execPath, [join(REPO_ROOT, 'bin', 'trajectory-tree.mjs'), '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /trajectory-tree doctor/);
  assert.match(help.stdout, /trajectory-tree list/);
});
