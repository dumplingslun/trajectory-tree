import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DiscoveryCache, defaultCacheDir } from './discovery-cache.mjs';
import { SUPPORTED_HOSTS, detectEnvironment, detectHostFromFile, discoverAllSessions } from './host-discovery.mjs';
import { runAccept, runCompare, runIntervention, runRules, runWorkbench } from './cli-eval.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)));

function packageVersion() {
  try {
    return JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const VALUE_FLAGS = new Set([
  '--host', '--hosts', '--project', '--days', '--query', '--limit', '--dir',
  '--file', '--thread', '--out', '--lang', '--rollout', '--leaf', '--capture',
  '--dest', '--cache-dir', '--port', '--title', '--exit', '--at', '--codes',
  '--preset', '--intervention', '--window-days', '--host-a', '--host-b',
  '--cut', '--reviewer', '--model',
]);

export function parseCliArgs(argv) {
  const positionals = [];
  const flags = new Map();
  const booleans = new Set();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith('-') || arg === '-') {
      positionals.push(arg);
      continue;
    }
    if (arg.startsWith('--') && arg.includes('=')) {
      const eq = arg.indexOf('=');
      const key = arg.slice(0, eq);
      const value = arg.slice(eq + 1);
      if (!flags.has(key)) flags.set(key, []);
      flags.get(key).push(value);
      continue;
    }
    if (VALUE_FLAGS.has(arg)) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new Error(`Missing value for ${arg}`);
      }
      if (!flags.has(arg)) flags.set(arg, []);
      flags.get(arg).push(next);
      i++;
      continue;
    }
    booleans.add(arg);
  }

  return {
    command: positionals[0] || '',
    positionals: positionals.slice(1),
    has: name => booleans.has(name) || flags.has(name),
    get: name => flags.get(name)?.[0],
    all: name => flags.get(name) ?? [],
  };
}

function parseHostsArg(parsed) {
  const raw = [...parsed.all('--host'), ...parsed.all('--hosts')]
    .flatMap(value => value.split(','))
    .map(value => value.trim().toLowerCase())
    .filter(Boolean);
  if (!raw.length) return undefined;
  const invalid = raw.filter(host => !SUPPORTED_HOSTS.includes(host));
  if (invalid.length) {
    throw new Error(`Unsupported host(s): ${invalid.join(', ')}. Supported: ${SUPPORTED_HOSTS.join(', ')}`);
  }
  return [...new Set(raw)];
}

function formatDate(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const d = new Date(ms);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function shortId(id) {
  return id.length > 14 ? id.slice(0, 12) + '…' : id;
}

function createCache(parsed, options) {
  if (parsed.has('--no-cache') || options.noCache) return null;
  if (options.cache !== undefined) return options.cache;
  const dir = parsed.get('--cache-dir') || defaultCacheDir({ env: options.env, home: options.home });
  return new DiscoveryCache(dir);
}

export function helpText() {
  return [
    `trajectory-tree v${packageVersion()} — Cross-host AI agent trajectory, Eval and diagnostics CLI`,
    '',
    'Usage:',
    '  trajectory-tree workbench [--port 3090] [--project cwd] [--open] [--json]',
    '  trajectory-tree doctor [--hosts h1,h2] [--json]',
    '  trajectory-tree list [--host dsh|claude|codex|pi|antigravity] [--project cwd] [--days N] [--query text] [--limit N] [--app-server] [--no-cache] [--json]',
    '  trajectory-tree open <session-id|file> [--host h] [--eval | --code] [--lang en|zh-CN|auto] [--out file.html] [--serve] [--open] [--keep-alive] [--json]',
    '  trajectory-tree overview --host pi|codex|claude [--dir path] [--file path] [--thread id] [--project cwd] [--limit N] [--lang ...] [--serve] [--open] [--json]',
    '  trajectory-tree rules <check|replay> [rules.json] [--project cwd] [--hosts ...] [--limit N] [--json]',
    '  trajectory-tree intervention <add|list> [--title "..."] [--exit repair|knowledge|capability|recover] [--host h] [--codes c1,c2] [--json]',
    '  trajectory-tree compare [--intervention id] [--window-days 7] [--host-a h1 --host-b h2] [--out report.html] [--json]',
    '  trajectory-tree accept <prepare|verify> ... [--save] [--reviewer human|model] [--json]',
    '  trajectory-tree install <dsh|pi|codex|claude|antigravity|all> [--dry-run] [--dest path] [--json]',
    '  trajectory-tree --version | --help',
    '',
    'Notes:',
    '  - All discovery commands are strictly read-only and never modify host logs.',
    '  - Use TRAJECTORY_TREE_HOME or --cache-dir to override the local cache directory (~/.trajectory-tree).',
  ].join('\n');
}

async function runDoctor(parsed, io, options) {
  const hosts = parseHostsArg(parsed);
  const cache = createCache(parsed, options);
  const report = await detectEnvironment({
    ...options.discoveryOptions,
    env: options.env,
    home: options.home,
    repoRoot: options.repoRoot || REPO_ROOT,
    hosts,
    cache,
    useCodexAppServer: parsed.has('--app-server'),
  });

  if (parsed.has('--json')) {
    io.stdout(JSON.stringify({ ok: true, ...report }, null, 2));
    return 0;
  }

  const lines = [
    `Trajectory Tree Doctor (v${packageVersion()})`,
    '',
    'Runtime:',
    `  Node.js: ${report.node.version} (${report.node.nativeReady ? 'full support' : report.node.portableReady ? 'portable ready; Node 24+ recommended for DSH/Antigravity' : 'upgrade to Node 20+'})`,
    `  zstd: ${report.node.zstdAvailable ? 'available' : 'unavailable'}   node:sqlite: ${report.node.sqliteAvailable ? 'available' : 'unavailable'}`,
    '',
    'Hosts (read-only discovery):',
  ];
  for (const host of hosts ?? SUPPORTED_HOSTS) {
    const info = report.hosts[host];
    if (!info) continue;
    const status = info.error ? `error (${info.error})` : info.exists ? `${info.total} sessions` : 'not found';
    lines.push(`  ${host.padEnd(12)} ${status.padEnd(20)} ${info.root ?? '—'}`);
  }
  lines.push('', 'CLI binaries on PATH:');
  for (const [name, found] of Object.entries(report.binaries)) {
    lines.push(`  ${name.padEnd(12)} ${found ?? 'not found'}`);
  }
  lines.push(
    '',
    'Repository & plugins:',
    `  portable-tools deps: ${report.repo.portableDepsInstalled ? 'installed' : 'missing (run: trajectory-tree install pi)'}`,
    `  built dist packages: codex=${report.repo.packagesBuilt.codex ? 'yes' : 'no'} claude=${report.repo.packagesBuilt.claude ? 'yes' : 'no'} pi=${report.repo.packagesBuilt.pi ? 'yes' : 'no'}`,
    `  Antigravity plugin:  ${report.repo.antigravityInstalled ? 'installed' : 'not installed'}`,
  );
  if (report.cache) {
    lines.push(
      '',
      'Discovery cache:',
      `  ${report.cache.root} (${report.cache.entries} entries, ${formatBytes(report.cache.bytes)})`,
    );
  }
  io.stdout(lines.join('\n'));
  return 0;
}

async function runList(parsed, io, options) {
  const hosts = parseHostsArg(parsed);
  const days = parsed.get('--days') ? Number(parsed.get('--days')) : undefined;
  if (days !== undefined && (!Number.isFinite(days) || days <= 0)) {
    throw new Error('--days must be a positive number');
  }
  const limit = parsed.get('--limit') ? Number(parsed.get('--limit')) : 25;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    throw new Error('--limit must be an integer between 1 and 1000');
  }
  const cache = createCache(parsed, options);
  const result = await discoverAllSessions({
    ...options.discoveryOptions,
    env: options.env,
    home: options.home,
    hosts,
    project: parsed.get('--project'),
    days,
    query: parsed.get('--query'),
    limit,
    cache,
    useCodexAppServer: parsed.has('--app-server'),
  });

  if (parsed.has('--json')) {
    io.stdout(JSON.stringify({ ok: true, ...result }, null, 2));
    return 0;
  }

  if (!result.sessions.length) {
    io.stdout(`No sessions matched (discovered ${result.totalDiscovered} across ${Object.keys(result.byHost).join(', ')}).`);
    return 0;
  }

  const lines = [
    `${'HOST'.padEnd(11)} ${'UPDATED'.padEnd(16)} ${'PROJECT'.padEnd(20)} ${'SESSION'.padEnd(14)} TITLE`,
    '-'.repeat(92),
  ];
  for (const s of result.sessions) {
    const project = (s.projectName || '—').slice(0, 19);
    const title = (s.title || s.id).slice(0, 64);
    lines.push(`${s.host.padEnd(11)} ${formatDate(s.updatedAt).padEnd(16)} ${project.padEnd(20)} ${shortId(s.id).padEnd(14)} ${title}`);
  }
  const cacheSummary = result.cache ? ` · cache ${result.cache.hits} hits / ${result.cache.misses} misses` : '';
  lines.push('', `Showing ${result.sessions.length} of ${result.totalMatched} matched (${result.totalDiscovered} total${cacheSummary}).`);
  io.stdout(lines.join('\n'));
  return 0;
}

async function resolveOpenTarget(target, parsed, options) {
  const explicitHost = parsed.get('--host')?.toLowerCase();
  if (explicitHost && !SUPPORTED_HOSTS.includes(explicitHost)) {
    throw new Error(`Unsupported host: ${explicitHost}`);
  }
  if (existsSync(target)) {
    const full = resolve(target);
    const detected = explicitHost || await detectHostFromFile(full);
    if (!detected) throw new Error(`Could not detect host for file: ${full}. Pass --host explicitly.`);
    return { host: detected, file: full, session: null };
  }
  const cache = createCache(parsed, options);
  const discovered = await discoverAllSessions({
    ...options.discoveryOptions,
    env: options.env,
    home: options.home,
    hosts: explicitHost ? [explicitHost] : undefined,
    cache,
    useCodexAppServer: parsed.has('--app-server'),
  });
  const exact = discovered.sessions.filter(s => s.id === target);
  const matches = exact.length ? exact : discovered.sessions.filter(s => s.id.startsWith(target));
  if (!matches.length) throw new Error(`No local session or file found matching "${target}"`);
  if (matches.length > 1) {
    const summary = matches.slice(0, 5).map(m => `${m.host}:${m.id}`).join(', ');
    throw new Error(`Ambiguous session prefix "${target}" matched ${matches.length} sessions (${summary}). Specify full ID or --host.`);
  }
  const session = matches[0];
  return { host: session.host, file: session.locator.file ?? null, session };
}

async function runOpen(parsed, io, options) {
  const target = parsed.positionals[0] || parsed.get('--file') || parsed.get('--thread');
  if (!target) throw new Error('Usage: trajectory-tree open <session-id|file> [--host h] [--eval|--code] [--serve] [--open]');
  const resolved = await resolveOpenTarget(target, parsed, options);

  if (resolved.host === 'dsh' || resolved.host === 'antigravity') {
    const hint = resolved.host === 'dsh'
      ? 'Open this session inside DSH Web (Trajectory Tree plugin) or wait for the unified local workbench in Milestone 2.'
      : 'Open this conversation inside Antigravity (+ menu -> Trajectory Tree sidebar) or wait for the unified local workbench in Milestone 2.';
    const payload = {
      ok: false,
      host: resolved.host,
      session: resolved.session?.id ?? null,
      locator: resolved.session?.locator ?? { file: resolved.file },
      error: `Standalone static HTML export is currently supported for pi, codex and claude; ${resolved.host} uses its native plugin view.`,
      hint,
    };
    io.stdout(parsed.has('--json') ? JSON.stringify(payload, null, 2) : `${payload.error}\nHint: ${payload.hint}`);
    return 1;
  }

  const keepAlive = parsed.has('--keep-alive');
  const shouldServe = parsed.has('--serve') || parsed.has('--open');
  if (keepAlive && !shouldServe) throw new Error('--keep-alive requires --serve or --open');
  const initialView = parsed.has('--code') ? 'code' : parsed.has('--eval') ? 'eval' : 'trace';

  const [{ generateTraceView }, { serveViewFile, startViewServer, openViewBrowser }] = await Promise.all([
    import('../view/generate.mjs'),
    import('../view/serve.mjs'),
  ]);

  const spec = {
    host: resolved.host,
    file: resolved.file ?? undefined,
    thread: resolved.host === 'codex' && !resolved.file ? (resolved.session?.locator?.threadId || target) : undefined,
    rollout: parsed.get('--rollout') ?? (resolved.host === 'codex' && !resolved.file ? resolved.session?.locator?.rolloutFile : undefined),
    apiOnly: parsed.has('--api-only'),
    output: parsed.get('--out'),
    locale: parsed.get('--lang'),
    leafId: parsed.get('--leaf'),
    captureFile: parsed.get('--capture'),
    initialView,
  };

  let previewServer;
  try {
    const view = await generateTraceView(spec);
    if (shouldServe) {
      if (keepAlive) {
        previewServer = await startViewServer(view.output);
        for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => previewServer.close());
        Object.assign(view, { url: previewServer.url, serving: 'foreground' });
      } else {
        Object.assign(view, await serveViewFile(view.output));
      }
    }
    if (parsed.has('--open')) await openViewBrowser(view.url);
    io.stdout(JSON.stringify({ ok: true, ...view }, null, 2));
    return 0;
  } catch (error) {
    previewServer?.close();
    throw error;
  }
}

async function runOverview(parsed, io, options) {
  const host = parsed.get('--host')?.toLowerCase();
  if (!['pi', 'codex', 'claude'].includes(host)) {
    throw new Error('overview requires --host pi|codex|claude');
  }
  const [{ generateOverviewView }, { serveViewFile, startViewServer, openViewBrowser }] = await Promise.all([
    import('../view/overview.mjs'),
    import('../view/serve.mjs'),
  ]);

  const files = parsed.all('--file');
  const threads = parsed.all('--thread');
  let directory = parsed.get('--dir');
  let selectedFiles = files;

  // Auto-discover recent files when user omits --dir and --file for pi/claude.
  if (host !== 'codex' && !directory && !files.length) {
    const discovered = await discoverAllSessions({
      ...options.discoveryOptions,
      env: options.env,
      home: options.home,
      hosts: [host],
      project: parsed.get('--project'),
      limit: Number(parsed.get('--limit') ?? 20),
    });
    selectedFiles = discovered.sessions.map(s => s.locator.file).filter(Boolean);
    if (!selectedFiles.length) {
      throw new Error(`No ${host} sessions discovered automatically. Pass --dir or --file explicitly.`);
    }
  }

  const view = await generateOverviewView({
    host,
    files: selectedFiles,
    threads,
    directory,
    project: parsed.get('--project'),
    limit: Number(parsed.get('--limit') ?? 20),
    rollout: parsed.get('--rollout'),
    apiOnly: parsed.has('--api-only'),
    output: parsed.get('--out'),
    locale: parsed.get('--lang'),
  });

  const shouldServe = parsed.has('--serve') || parsed.has('--open');
  if (shouldServe) {
    if (parsed.has('--keep-alive')) {
      const server = await startViewServer(view.output);
      for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
      Object.assign(view, { url: server.url, serving: 'foreground' });
    } else {
      Object.assign(view, await serveViewFile(view.output));
    }
  }
  if (parsed.has('--open')) await openViewBrowser(view.url);
  io.stdout(JSON.stringify({ ok: true, ...view }, null, 2));
  return 0;
}

export function buildInstallPlan(target, { repoRoot = REPO_ROOT, dest } = {}) {
  const validTargets = [...SUPPORTED_HOSTS, 'all'];
  if (!validTargets.includes(target)) {
    throw new Error(`Unsupported install target "${target}". Choose one of: ${validTargets.join(', ')}`);
  }
  const hosts = target === 'all' ? SUPPORTED_HOSTS : [target];
  const steps = [];
  const notes = [];
  let portableInstalled = false;
  let skillsSynced = false;

  const ensurePortableDeps = () => {
    if (portableInstalled) return;
    portableInstalled = true;
    steps.push({
      host: 'portable',
      label: 'Install portable-tools dependencies',
      command: 'npm',
      args: ['ci', '--prefix', 'plugin/portable-tools', '--ignore-scripts'],
      cwd: repoRoot,
    });
  };

  const ensureSkillsSynced = () => {
    if (skillsSynced) return;
    skillsSynced = true;
    steps.push({
      host: 'portable',
      label: 'Sync host skills',
      command: process.execPath,
      args: ['scripts/sync-host-skills.mjs'],
      cwd: repoRoot,
    });
  };

  for (const host of hosts) {
    if (host === 'pi') {
      ensurePortableDeps();
      notes.push('Pi: launch with `pi -e ./plugin/portable-tools`');
    } else if (host === 'codex') {
      ensurePortableDeps();
      ensureSkillsSynced();
      steps.push({ host, label: 'Package Codex plugin', command: process.execPath, args: ['scripts/package-trajectory.mjs', '--host', 'codex'], cwd: repoRoot });
      notes.push('Codex: install local plugin from `./dist/trajectory-tree-codex`');
    } else if (host === 'claude') {
      ensurePortableDeps();
      ensureSkillsSynced();
      steps.push({ host, label: 'Package Claude plugin', command: process.execPath, args: ['scripts/package-trajectory.mjs', '--host', 'claude'], cwd: repoRoot });
      notes.push('Claude Code: launch with `claude --plugin-dir ./dist/trajectory-tree-claude`');
    } else if (host === 'antigravity') {
      const args = ['scripts/install-antigravity.mjs', ...(dest ? ['--dest', dest] : [])];
      steps.push({ host, label: 'Install Antigravity sidebar plugin', command: process.execPath, args, cwd: repoRoot });
      notes.push('Antigravity: refresh plugins and open Trajectory Tree from the `+` menu');
    } else if (host === 'dsh') {
      notes.push('DSH: run `dsh plugin --profile web add "https://github.com/goatliamia/trajectory-tree#path:/plugin/trajectory-tools" "https://github.com/goatliamia/trajectory-tree#path:/plugin/analysis-view"` (or `npm pack` both local plugin directories)');
    }
  }

  return { target, hosts, steps, notes };
}

async function runInstall(parsed, io, options) {
  const target = (parsed.positionals[0] || '').toLowerCase();
  if (!target) {
    throw new Error(`Usage: trajectory-tree install <${[...SUPPORTED_HOSTS, 'all'].join('|')}> [--dry-run] [--dest path]`);
  }
  const plan = buildInstallPlan(target, {
    repoRoot: options.repoRoot || REPO_ROOT,
    dest: parsed.get('--dest'),
  });
  const dryRun = parsed.has('--dry-run');

  if (dryRun) {
    if (parsed.has('--json')) {
      io.stdout(JSON.stringify({ ok: true, dryRun: true, ...plan }, null, 2));
      return 0;
    }
    const lines = [`Install plan for "${target}" (dry run):`];
    for (const step of plan.steps) {
      lines.push(`  [run] ${step.label}: ${step.command} ${step.args.join(' ')}`);
    }
    for (const note of plan.notes) lines.push(`  [next] ${note}`);
    io.stdout(lines.join('\n'));
    return 0;
  }

  const executed = [];
  for (const step of plan.steps) {
    const res = spawnSync(step.command, step.args, { cwd: step.cwd, encoding: 'utf8', stdio: 'pipe' });
    executed.push({ ...step, status: res.status ?? 1, stdout: res.stdout, stderr: res.stderr });
    if (res.status !== 0) {
      const errMsg = (res.stderr || res.stdout || `Command failed with exit code ${res.status}`).trim();
      throw new Error(`${step.label} failed: ${errMsg}`);
    }
  }

  if (parsed.has('--json')) {
    io.stdout(JSON.stringify({ ok: true, dryRun: false, target, executed: executed.map(e => ({ host: e.host, label: e.label, status: e.status })), notes: plan.notes }, null, 2));
    return 0;
  }
  const lines = [`Completed ${executed.length} install step(s) for "${target}".`];
  for (const note of plan.notes) lines.push(`  ${note}`);
  io.stdout(lines.join('\n'));
  return 0;
}

export async function runCli(argv, options = {}) {
  const io = {
    stdout: options.stdout ?? (line => console.log(line)),
    stderr: options.stderr ?? (line => console.error(line)),
  };
  let parsed;
  try {
    parsed = parseCliArgs(argv);
    if (parsed.has('--version') || parsed.has('-v')) {
      io.stdout(packageVersion());
      return 0;
    }
    if (!parsed.command || parsed.command === 'help' || parsed.has('--help') || parsed.has('-h')) {
      io.stdout(helpText());
      return 0;
    }
    const helpers = { createCache, parseHostsArg };
    switch (parsed.command) {
      case 'workbench': return await runWorkbench(parsed, io, options, helpers);
      case 'doctor': return await runDoctor(parsed, io, options);
      case 'list': return await runList(parsed, io, options);
      case 'open': return await runOpen(parsed, io, options);
      case 'overview': return await runOverview(parsed, io, options);
      case 'rules': return await runRules(parsed, io, options, helpers);
      case 'intervention': return await runIntervention(parsed, io, options);
      case 'compare': return await runCompare(parsed, io, options, helpers);
      case 'accept': return await runAccept(parsed, io, options, helpers);
      case 'install': return await runInstall(parsed, io, options);
      default:
        throw new Error(`Unknown command "${parsed.command}". Run "trajectory-tree --help" for usage.`);
    }
  } catch (error) {
    if (parsed?.has('--json')) {
      io.stdout(JSON.stringify({ ok: false, error: error.message }));
    } else {
      io.stderr(`Error: ${error.message}`);
    }
    return 1;
  }
}
