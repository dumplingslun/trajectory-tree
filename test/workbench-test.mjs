import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { redactPayload, renderRedactedReportHtml } from '../lib/redact-report.mjs';
import { startWorkbenchServer } from '../workbench/server.mjs';
import { runCli } from '../lib/cli.mjs';

const DAY = 86_400_000;

function writeJsonl(file, rows) {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

function buildWorkbenchFixtures(root) {
  const projectRoot = join(root, 'repo');
  const stateDir = join(root, 'state');
  const claudeDir = join(root, 'claude');
  const piDir = join(root, 'pi');
  const codexDir = join(root, 'codex');
  const dshSessionsDir = join(root, 'dsh');
  mkdirSync(projectRoot, { recursive: true });

  const now = Date.now();
  const longResult = 'A'.repeat(1200) + ' secret=sk-proj-abcdefghijklmnopqrstuvwxyz0123456789 user=dev@example.com';

  // 1. Claude session (before pivot) with a custom error + large result for lazy-read testing
  const claudeFile = join(claudeDir, 'repo', 'claude-01.jsonl');
  writeJsonl(claudeFile, [
    { type: 'user', sessionId: 'claude-01', cwd: projectRoot, timestamp: new Date(now - 3 * DAY).toISOString(), message: { role: 'user', content: [{ type: 'text', text: 'Run build and fix lock issue' }] } },
    {
      type: 'assistant',
      sessionId: 'claude-01',
      timestamp: new Date(now - 3 * DAY + 1000).toISOString(),
      message: {
        role: 'assistant',
        model: 'claude-sonnet',
        content: [
          { type: 'tool_use', id: 'tu-1', name: 'Bash', input: { command: 'bazel build //...' } },
        ],
      },
    },
    {
      type: 'user',
      sessionId: 'claude-01',
      timestamp: new Date(now - 3 * DAY + 2000).toISOString(),
      toolUseResult: { exitCode: 9 },
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tu-1', is_error: true, content: 'Another command (pid=42) holds the client lock\n' + longResult }],
      },
    },
    {
      type: 'assistant',
      sessionId: 'claude-01',
      timestamp: new Date(now - 3 * DAY + 3000).toISOString(),
      message: { role: 'assistant', model: 'claude-sonnet', content: [{ type: 'text', text: 'Build lock encountered.' }] },
    },
  ]);
  utimesSync(claudeFile, new Date(now - 3 * DAY), new Date(now - 3 * DAY));

  // 2. Pi session (after pivot) clean run with edit + test pass
  const piFile = join(piDir, 'repo', 'pi-01.jsonl');
  writeJsonl(piFile, [
    { type: 'session', version: 3, id: 'pi-01', cwd: projectRoot, timestamp: new Date(now - 1 * DAY).toISOString() },
    { type: 'message', id: 'm1', parentId: null, timestamp: new Date(now - 1 * DAY).toISOString(), message: { role: 'user', content: 'Update config and verify tests' } },
    {
      type: 'message',
      id: 'm2',
      parentId: 'm1',
      timestamp: new Date(now - 1 * DAY + 500).toISOString(),
      message: {
        role: 'assistant',
        model: 'pi-model',
        content: [{ type: 'toolCall', id: 'tc-1', name: 'bash', arguments: { command: 'node --test test/demo.mjs' } }],
      },
    },
    {
      type: 'message',
      id: 'm3',
      parentId: 'm2',
      timestamp: new Date(now - 1 * DAY + 1500).toISOString(),
      message: { role: 'toolResult', toolCallId: 'tc-1', isError: false, content: [{ type: 'text', text: 'pass 3 fail 0' }] },
    },
    {
      type: 'message',
      id: 'm4',
      parentId: 'm3',
      timestamp: new Date(now - 1 * DAY + 2000).toISOString(),
      message: { role: 'assistant', model: 'pi-model', content: [{ type: 'text', text: 'All tests passed.' }] },
    },
  ]);
  utimesSync(piFile, new Date(now - 1 * DAY), new Date(now - 1 * DAY));

  // 3. Codex rollout session
  const codexId = '33333333-4444-5555-6666-777777777777';
  const codexFile = join(codexDir, '2026', '12', '04', `rollout-${codexId}.jsonl`);
  writeJsonl(codexFile, [
    { type: 'session_meta', timestamp: new Date(now - 12 * 3600_000).toISOString(), payload: { id: codexId, cwd: projectRoot, model_provider: 'openai' } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'Check lint status' } },
    { type: 'response_item', payload: { type: 'function_call', call_id: 'fc-1', name: 'shell', arguments: '{"command":"npm run lint"}' } },
    { type: 'response_item', payload: { type: 'function_call_output', call_id: 'fc-1', output: 'Exit code: 0\nClean.' } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'text', text: 'Lint passed cleanly.' }] } },
  ]);

  // 4. DSH plaintext session
  const dshFile = join(dshSessionsDir, 'repo', 'dsh-01', 'session.v4.jsonl');
  writeJsonl(dshFile, [
    { type: 'session', id: 'dsh-01', cwd: projectRoot, title: 'DSH verification run', agentPreset: 'standard' },
    { type: 'turn/start', seq: 0, timestamp: new Date(now - 6 * 3600_000).toISOString(), data: { input: 'Verify DSH loader' } },
    { type: 'assistant/message', seq: 1, data: { model: 'deepseek-chat', content: 'Running check.' } },
    { type: 'tool/call', seq: 2, data: { id: 'c1', name: 'read', arguments: JSON.stringify({ path: join(projectRoot, 'README.md') }) } },
    { type: 'tool/result', seq: 3, data: { callId: 'c1', message: { content: [{ type: 'text', text: '# Readme' }] } } },
  ]);

  return {
    projectRoot,
    stateDir,
    discoveryOptions: { claudeDir, piDir, codexDir, dshSessionsDir, antigravityDirs: [] },
    pivotMs: now - 2 * DAY,
    codexId,
  };
}

test('redactPayload scrubs workspace paths, home paths, tokens, and emails while preserving seq/code structure', () => {
  const sample = {
    seq: 42,
    code: 'COMMAND_SYNTAX',
    path: '/workspace/secret-proj/src/app.mjs',
    homeFile: '/home/exampleuser/.ssh/config',
    msg: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature1234567890 token=sk-proj-abcdefghijklmnopqrstuvwxyz0123456789 contact=ops@example.org',
  };
  const { redacted, stats } = redactPayload(sample, { home: '/home/exampleuser', projectRoot: '/workspace/secret-proj' });
  assert.equal(redacted.seq, 42);
  assert.equal(redacted.code, 'COMMAND_SYNTAX');
  assert.equal(redacted.path, '<WORKSPACE>/src/app.mjs');
  assert.equal(redacted.homeFile, '<HOME>/.ssh/config');
  assert.ok(!redacted.msg.includes('sk-proj-'));
  assert.ok(!redacted.msg.includes('eyJhbGci'));
  assert.ok(!redacted.msg.includes('ops@example.org'));
  assert.ok(stats.workspacePaths >= 1);
  assert.ok(stats.homePaths >= 1);
  assert.ok(stats.secrets >= 2);
  assert.equal(stats.emails, 1);

  const rendered = renderRedactedReportHtml({ session: { title: 'Test', turns: [] }, summary: { host: 'claude', id: 'c1', projectKey: '/workspace/secret-proj' } }, {
    kind: 'session',
    redactionOptions: { projectRoot: '/workspace/secret-proj' },
  });
  assert.ok(rendered.html.includes('&lt;WORKSPACE&gt;'));
  assert.ok(!rendered.html.includes('/workspace/secret-proj'));
});

test('local cross-host workbench serves UI, enforces CSRF/static allowlist, and executes full M1-M4 API loop', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tt-wb-'));
  let server;
  try {
    const fx = buildWorkbenchFixtures(root);
    server = await startWorkbenchServer({
      port: 0,
      projectRoot: fx.projectRoot,
      stateDir: fx.stateDir,
      home: root,
      discoveryOptions: fx.discoveryOptions,
    });
    const base = server.url.replace(/\/$/, '');
    const postHeaders = { 'content-type': 'application/json', 'x-trajectory-token': server.csrfToken };

    // 1. Static UI, valid bootstrap JSON, bundled Geist fonts & path traversal protection
    const htmlRes = await fetch(base + '/');
    assert.equal(htmlRes.status, 200);
    const htmlText = await htmlRes.text();
    assert.ok(!htmlText.includes('__WORKBENCH_BOOTSTRAP__'));
    const bootMatch = /<script id="workbench-bootstrap" type="application\/json">([\s\S]*?)<\/script>/.exec(htmlText);
    assert.ok(bootMatch);
    assert.equal(JSON.parse(bootMatch[1]).csrfToken, server.csrfToken);
    assert.equal((await fetch(base + '/style.css')).status, 200);
    assert.equal((await fetch(base + '/app.js')).status, 200);
    const fontRes = await fetch(base + '/fonts/Geist-Variable.woff2');
    assert.equal(fontRes.status, 200);
    assert.equal(fontRes.headers.get('content-type'), 'font/woff2');
    assert.equal((await fetch(base + '/fonts/GeistMono-Variable.woff2')).status, 200);
    assert.equal((await fetch(base + '/../package.json')).status, 404);

    // 2. CSRF protection rejects missing token & cross-site POST
    const noTok = await fetch(base + '/api/interventions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(noTok.status, 403);
    const crossSite = await fetch(base + '/api/interventions', {
      method: 'POST',
      headers: { ...postHeaders, 'sec-fetch-site': 'cross-site' },
      body: '{}',
    });
    assert.equal(crossSite.status, 403);

    // 3. Cross-host overview & session listing across all 4 active synthetic hosts
    const ov = await (await fetch(base + '/api/overview?days=all')).json();
    assert.equal(ov.ok, true);
    assert.equal(ov.totals.discovered, 4);
    assert.equal(ov.totals.sampled, 4);
    assert.equal(ov.byHost.claude.loaded, 1);
    assert.equal(ov.byHost.pi.loaded, 1);
    assert.equal(ov.byHost.codex.loaded, 1);
    assert.equal(ov.byHost.dsh.loaded, 1);

    // 4. Single session load + bounded paginated lazy read
    const sess = await (await fetch(base + '/api/session?host=claude&id=claude-01')).json();
    assert.equal(sess.ok, true);
    const resultCall = sess.session.turns[0].steps[0].calls[0];
    assert.equal(resultCall.status, 'error');
    const chunk1 = await (await fetch(`${base}/api/session/read?host=claude&id=claude-01&seq=${resultCall.resultSeq}&offset=0&limit=512`)).json();
    assert.equal(chunk1.ok, true);
    assert.equal(chunk1.hasMore, true);
    assert.equal(chunk1.text.length, 512);

    // 5. Custom Rules dry-run replay classifies the Bazel lock error cleanly
    const replay = await (await fetch(base + '/api/rules/replay', {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({
        rulePack: {
          schema: 'trajectory-rules/v1',
          matchers: [{
            id: 'test.bazel-lock',
            when: { tool: ['Bash'], textRegex: 'holds the client lock' },
            classify: { code: 'CUSTOM_BAZEL_LOCK', focus: 'recovery', label: 'Bazel lock conflict' },
          }],
        },
      }),
    })).json();
    assert.equal(replay.ok, true);
    assert.equal(replay.newlyMatchedCount, 1);
    assert.equal(replay.sampleHits[0].matchedCode, 'CUSTOM_BAZEL_LOCK');

    // 6. Record intervention checkpoint & run Before/After compare
    const createdIntv = await (await fetch(base + '/api/interventions', {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({
        title: 'Serialize build calls',
        exitType: 'repair',
        at: fx.pivotMs,
        scope: { project: fx.projectRoot },
      }),
    })).json();
    assert.equal(createdIntv.ok, true);

    const cmp = await (await fetch(`${base}/api/compare?mode=intervention&interventionId=${createdIntv.intervention.id}&windowDays=7`)).json();
    assert.equal(cmp.ok, true);
    assert.equal(cmp.cohortA.sessions, 1);
    assert.ok(cmp.cohortB.sessions >= 2);
    assert.equal(cmp.metrics.execution.toolErrorRate.status, 'improved');

    // 7. Acceptance Eval: prepare packet, block hallucinated seq, persist valid verdict
    const prep = await (await fetch(base + '/api/acceptance/prepare', {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({ host: 'pi', id: 'pi-01' }),
    })).json();
    assert.equal(prep.ok, true);
    const packet = prep.packet;
    assert.ok(packet.criteria.length >= 1);
    assert.ok(packet.evidence.length >= 2);

    const badVerdictRes = await fetch(base + '/api/acceptance/verify', {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({
        assessment: {
          packetId: packet.packetId,
          verdicts: packet.criteria.map(c => ({ criterion: c.id, status: 'met', evidence: [999999], reason: 'fabricated seq' })),
        },
      }),
    });
    assert.equal(badVerdictRes.status, 400);

    const validSeq = packet.evidence.at(-1).seq;
    const okVerdict = await (await fetch(base + '/api/acceptance/verify', {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({
        reviewer: 'human',
        assessment: {
          packetId: packet.packetId,
          verdicts: packet.criteria.map(c => ({ criterion: c.id, status: 'met', evidence: [validSeq], reason: 'Verified in packet output' })),
        },
      }),
    })).json();
    assert.equal(okVerdict.ok, true);
    assert.equal(okVerdict.record.overall.judgedCoverage, 1);

    // Overview now reflects recorded verdict
    const ovAfter = await (await fetch(base + '/api/overview?days=all')).json();
    assert.equal(ovAfter.totals.verdictsRecorded, 1);
    assert.equal(ovAfter.totals.acceptancePassRate, 1);

    // 8. Export redacted standalone session HTML report (scrubs secret token & email & workspace path)
    const exp = await (await fetch(base + '/api/export-redacted', {
      method: 'POST',
      headers: postHeaders,
      body: JSON.stringify({ kind: 'session', host: 'claude', id: 'claude-01', redact: true }),
    })).json();
    assert.equal(exp.ok, true);
    assert.ok(exp.html.includes('<!doctype html>'));
    assert.ok(!exp.html.includes('sk-proj-'));
    assert.ok(!exp.html.includes('dev@example.com'));
  } finally {
    await server?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('CLI rules, intervention, compare --out, and accept prepare/verify run cleanly end-to-end', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tt-cli-eval-'));
  try {
    const fx = buildWorkbenchFixtures(root);
    const run = async argv => {
      const out = [];
      const err = [];
      const code = await runCli(argv, {
        projectRoot: fx.projectRoot,
        stateDir: fx.stateDir,
        home: root,
        discoveryOptions: fx.discoveryOptions,
        noCache: true,
        stdout: line => out.push(line),
        stderr: line => err.push(line),
      });
      return { code, stdout: out.join('\n'), stderr: err.join('\n') };
    };

    // rules check + replay
    const rulesFile = join(fx.projectRoot, '.trajectory-tree', 'rules.json');
    mkdirSync(join(fx.projectRoot, '.trajectory-tree'), { recursive: true });
    writeFileSync(rulesFile, JSON.stringify({
      schema: 'trajectory-rules/v1',
      matchers: [{ id: 'cli.lock', when: { tool: ['Bash'], textRegex: 'client lock' }, classify: { code: 'CUSTOM_LOCK', focus: 'recovery', label: 'Lock' } }],
    }), 'utf8');
    const rCheck = await run(['rules', 'check', '--json']);
    assert.equal(rCheck.code, 0);
    assert.equal(JSON.parse(rCheck.stdout).counts.matchers, 1);

    const rReplay = await run(['rules', 'replay', '--json']);
    assert.equal(rReplay.code, 0);
    assert.equal(JSON.parse(rReplay.stdout).newlyMatchedCount, 1);

    // intervention add + compare --out
    const iAdd = await run(['intervention', 'add', '--title', 'Fix lock', '--exit', 'repair', '--at', new Date(fx.pivotMs).toISOString(), '--json']);
    assert.equal(iAdd.code, 0);
    const reportPath = join(root, 'compare.html');
    const cmp = await run(['compare', '--window-days', '7', '--out', reportPath, '--json']);
    assert.equal(cmp.code, 0);
    assert.ok(existsSync(reportPath));
    assert.ok(readFileSync(reportPath, 'utf8').includes('Metrics Comparison'));

    // accept prepare + verify --save
    const packetPath = join(root, 'packet.json');
    const prep = await run(['accept', 'prepare', 'pi-01', '--out', packetPath, '--json']);
    assert.equal(prep.code, 0);
    const packet = JSON.parse(readFileSync(packetPath, 'utf8'));
    const verdictPath = join(root, 'verdict.json');
    writeFileSync(verdictPath, JSON.stringify({
      packetId: packet.packetId,
      verdicts: packet.criteria.map(c => ({ criterion: c.id, status: 'met', evidence: [packet.evidence[0].seq], reason: 'CLI verified' })),
    }), 'utf8');
    const ver = await run(['accept', 'verify', packetPath, verdictPath, '--save', '--reviewer', 'human']);
    assert.equal(ver.code, 0);
    assert.equal(JSON.parse(ver.stdout).ok, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
