import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { chromium, firefox, webkit } from 'playwright';
import { startWorkbenchServer } from '../../workbench/server.mjs';

const DAY = 86_400_000;
const ENGINES = [
  ['chromium', chromium],
  ['firefox', firefox],
  ['webkit', webkit],
];

function writeJsonl(file, rows) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

function buildBrowserFixtures(root) {
  const projectRoot = join(root, 'demo-repo');
  const stateDir = join(root, 'state');
  const claudeDir = join(root, 'claude');
  const piDir = join(root, 'pi');
  const dshSessionsDir = join(root, 'dsh');
  mkdirSync(projectRoot, { recursive: true });

  const now = Date.now();
  const bigOutput = 'Another command (pid=77) holds the client lock\n' + 'X'.repeat(9200) + '\nsecret=sk-proj-abcdefghijklmnopqrstuvwxyz0123456789';

  const claudeFile = join(claudeDir, 'demo-repo', 'claude-browser-01.jsonl');
  writeJsonl(claudeFile, [
    { type: 'user', sessionId: 'claude-browser-01', cwd: projectRoot, timestamp: new Date(now - 2 * DAY).toISOString(), message: { role: 'user', content: [{ type: 'text', text: 'Investigate lock error in build' }] } },
    { type: 'assistant', sessionId: 'claude-browser-01', timestamp: new Date(now - 2 * DAY + 1000).toISOString(), message: { role: 'assistant', model: 'claude-sonnet', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'bazel test //...' } }] } },
    { type: 'user', sessionId: 'claude-browser-01', timestamp: new Date(now - 2 * DAY + 2000).toISOString(), toolUseResult: { exitCode: 9 }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', is_error: true, content: bigOutput }] } },
    { type: 'assistant', sessionId: 'claude-browser-01', timestamp: new Date(now - 2 * DAY + 3000).toISOString(), message: { role: 'assistant', model: 'claude-sonnet', content: [{ type: 'text', text: 'Lock conflict observed.' }] } },
  ]);
  utimesSync(claudeFile, new Date(now - 2 * DAY), new Date(now - 2 * DAY));

  const piFile = join(piDir, 'demo-repo', 'pi-browser-01.jsonl');
  writeJsonl(piFile, [
    { type: 'session', version: 3, id: 'pi-browser-01', cwd: projectRoot, timestamp: new Date(now - 6 * 3600_000).toISOString() },
    { type: 'message', id: 'm1', parentId: null, timestamp: new Date(now - 6 * 3600_000).toISOString(), message: { role: 'user', content: 'Run unit tests after build fix' } },
    { type: 'message', id: 'm2', parentId: 'm1', timestamp: new Date(now - 6 * 3600_000 + 500).toISOString(), message: { role: 'assistant', model: 'pi-model', content: [{ type: 'toolCall', id: 'tc1', name: 'bash', arguments: { command: 'node --test' } }] } },
    { type: 'message', id: 'm3', parentId: 'm2', timestamp: new Date(now - 6 * 3600_000 + 1500).toISOString(), message: { role: 'toolResult', toolCallId: 'tc1', isError: false, content: [{ type: 'text', text: 'pass 8 fail 0' }] } },
    { type: 'message', id: 'm4', parentId: 'm3', timestamp: new Date(now - 6 * 3600_000 + 2000).toISOString(), message: { role: 'assistant', model: 'pi-model', content: [{ type: 'text', text: 'All 8 tests passed.' }] } },
  ]);
  utimesSync(piFile, new Date(now - 6 * 3600_000), new Date(now - 6 * 3600_000));

  const dshFile = join(dshSessionsDir, 'demo-repo', 'dsh-browser-01', 'session.v4.jsonl');
  writeJsonl(dshFile, [
    { type: 'session', id: 'dsh-browser-01', cwd: projectRoot, title: 'DSH smoke check', agentPreset: 'standard' },
    { type: 'turn/start', seq: 0, timestamp: new Date(now - 3 * 3600_000).toISOString(), data: { input: 'Verify clean build' } },
    { type: 'assistant/message', seq: 1, data: { model: 'deepseek-chat', content: 'Done.' } },
  ]);

  return {
    projectRoot,
    stateDir,
    discoveryOptions: { claudeDir, piDir, codexDir: join(root, 'codex-empty'), dshSessionsDir, antigravityDirs: [] },
  };
}

for (const [engineName, launcher] of ENGINES) {
  test(`${engineName}: cross-host workbench handles keyboard nav, hash persistence, lazy read, rules replay, compare, and click-to-bind acceptance`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'trajectory-wb-browser-'));
    t.after(() => {
      if (dirname(root) === resolve(tmpdir()) && basename(root).startsWith('trajectory-wb-browser-')) {
        rmSync(root, { recursive: true, force: true });
      }
    });
    const fx = buildBrowserFixtures(root);
    const server = await startWorkbenchServer({
      port: 0,
      projectRoot: fx.projectRoot,
      stateDir: fx.stateDir,
      home: root,
      discoveryOptions: fx.discoveryOptions,
    });
    t.after(() => server.close());

    const browser = await launcher.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });

    await page.goto(server.url);
    await page.waitForFunction(() => document.querySelectorAll('#overview-kpis .kpi').length === 5);

    // Theme + bilingual toggle + reload persistence
    await page.click('#btn-theme');
    const themeAfterClick = await page.evaluate(() => document.documentElement.dataset.theme);
    assert.ok(['dark', 'light'].includes(themeAfterClick));
    await page.click('#btn-lang');
    const langAfterClick = await page.evaluate(() => document.documentElement.lang);
    assert.ok(['en', 'zh-CN'].includes(langAfterClick));

    // Keyboard shortcut '2' switches to Sessions tab; 'j' selects & loads first session
    await page.keyboard.press('2');
    await page.waitForSelector('#tab-sessions.active');
    await page.waitForSelector('.session-item');
    await page.keyboard.press('j');
    await page.waitForSelector('#detail-strip:not([hidden])');

    // Open Claude session explicitly, verify error preview & lazy-read chunk pagination
    await page.click('.session-item[data-host="claude"]');
    await page.waitForSelector('.call-error-preview');
    await page.click('#btn-toggle-errors');
    assert.ok(await page.locator('#btn-toggle-errors.active-toggle').isVisible());
    await page.click('[data-read-seq]');
    await page.waitForSelector('#read-dialog[open]');
    const moreBtn = page.locator('#read-dialog-more');
    if (await moreBtn.isVisible()) {
      await moreBtn.click();
    }
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('read-dialog').open);

    // Reload restores tab + active session from URL hash & localStorage theme/lang
    const hashBeforeReload = await page.evaluate(() => window.location.hash);
    assert.match(hashBeforeReload, /tab=sessions/);
    assert.match(hashBeforeReload, /id=claude-browser-01/);
    await page.reload();
    await page.waitForSelector('#tab-sessions.active');
    await page.waitForFunction(() => document.getElementById('detail-title').textContent.includes('Investigate lock error'));
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), themeAfterClick);
    assert.equal(await page.evaluate(() => document.documentElement.lang), langAfterClick);

    // Keyboard '4' -> Rules Lab dry-run replay
    await page.keyboard.press('4');
    await page.waitForSelector('#tab-rules.active');
    await page.click('#btn-rules-template');
    await page.click('#btn-rules-replay');
    await page.waitForSelector('#rules-replay-output .ok-banner');
    assert.match(await page.locator('#rules-replay-output').innerText(), /CUSTOM_LOCK_CONFLICT/);

    // Keyboard '3' -> Compare: record intervention + switch modes + run comparison
    await page.keyboard.press('3');
    await page.waitForSelector('#tab-compare.active');
    await page.fill('#intervention-form input[name="title"]', 'Serialize build lock');
    await page.click('#intervention-form button[type="submit"]');
    await page.waitForFunction(() => document.querySelectorAll('#intervention-list .mini-item').length === 1);
    await page.selectOption('#compare-mode', 'cohort');
    await page.selectOption('#compare-host-a', 'claude');
    await page.selectOption('#compare-host-b', 'pi');
    await page.click('#btn-run-compare');
    await page.waitForSelector('#compare-output table');
    assert.match(await page.locator('#compare-output').innerText(), /toolErrorRate/);

    // Keyboard '5' -> Acceptance Eval: prepare packet, click-to-bind seq pill, verify anti-hallucination & save
    await page.keyboard.press('5');
    await page.waitForSelector('#tab-acceptance.active');
    await page.selectOption('#accept-session-select', 'pi::pi-browser-01');
    await page.click('#btn-prepare-packet');
    await page.waitForSelector('.criterion-card');
    await page.click('.evidence-row [data-cite-seq]');
    assert.equal(await page.locator('.criterion-card.active-criterion .seq-pill').count(), 1);
    await page.fill('.criterion-card.active-criterion input[data-field="reason"]', 'Verified pass 8 fail 0 in packet output');
    await page.click('#btn-submit-verdict');
    await page.waitForSelector('#accept-result .ok-banner');

    // Keyboard '1' -> Overview reflects verified acceptance verdict
    await page.keyboard.press('1');
    await page.waitForSelector('#tab-overview.active');
    await page.waitForFunction(() => document.getElementById('overview-kpis').innerText.includes('100.0%'));

    assert.deepEqual(errors, []);
  });
}
