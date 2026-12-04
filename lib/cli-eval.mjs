import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { defaultStateDir } from './discovery-cache.mjs';
import { discoverAllSessions } from './host-discovery.mjs';
import { loadRuleBundle, mergeRulePacks, replayRules, validateRulePack } from './custom-rules.mjs';
import { getIntervention, listInterventions, recordIntervention } from './interventions.mjs';
import { compareAroundIntervention, compareCohorts } from '../analyzers/cohort-compare.mjs';
import { prepareSessionAcceptancePacket, validateAcceptanceAssessment } from '../analyzers/acceptance-packet.mjs';
import { saveVerifiedVerdict } from './verdict-store.mjs';
import { renderRedactedReportHtml } from './redact-report.mjs';
import { loadWorkbenchSession } from '../workbench/session-loader.mjs';
import { startWorkbenchServer } from '../workbench/server.mjs';
import { openViewBrowser } from '../view/serve.mjs';

export async function runWorkbench(parsed, io, options, helpers) {
  const port = parsed.get('--port') !== undefined ? Number(parsed.get('--port')) : 3090;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port must be an integer between 0 and 65535');
  const projectRoot = resolve(parsed.get('--project') || options.projectRoot || process.cwd());
  const stateDir = options.stateDir || defaultStateDir({ env: options.env, home: options.home });
  const server = await startWorkbenchServer({
    port,
    projectRoot,
    stateDir,
    env: options.env,
    home: options.home,
    discoveryOptions: options.discoveryOptions,
    cache: helpers.createCache(parsed, options),
  });

  if (parsed.has('--open') && !parsed.has('--no-open')) {
    await openViewBrowser(server.url);
  }
  const payload = { ok: true, url: server.url, port: server.port, projectRoot, stateDir };
  io.stdout(parsed.has('--json') ? JSON.stringify(payload, null, 2) : `Trajectory Tree Workbench listening at ${server.url} (Ctrl+C to stop)`);

  if (options.returnServer) return { code: 0, server };
  await new Promise(resolveStop => {
    const shutdown = () => { server.close().finally(resolveStop); };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });
  return 0;
}

export async function runRules(parsed, io, options, helpers) {
  const action = (parsed.positionals[0] || 'check').toLowerCase();
  const file = parsed.positionals[1] || parsed.get('--file');
  const projectRoot = resolve(parsed.get('--project') || options.projectRoot || process.cwd());
  const stateDir = options.stateDir || defaultStateDir({ env: options.env, home: options.home });

  if (action === 'check') {
    if (file) {
      const raw = JSON.parse(await readFile(resolve(file), 'utf8'));
      const res = validateRulePack(raw, 'file');
      const payload = { ok: res.ok, file: resolve(file), errors: res.errors, counts: res.pack ? { matchers: res.pack.matchers.length, signals: res.pack.signals.length, suppressions: res.pack.suppressions.length } : null };
      io.stdout(parsed.has('--json') ? JSON.stringify(payload, null, 2) : (res.ok ? `Valid rule pack: ${resolve(file)} (${payload.counts.matchers} matchers, ${payload.counts.signals} signals, ${payload.counts.suppressions} suppressions)` : `Invalid rule pack:\n  ${res.errors.join('\n  ')}`));
      return res.ok ? 0 : 1;
    }
    const loaded = await loadRuleBundle({ projectRoot, stateDir });
    const payload = { ok: loaded.ok, files: loaded.files, errors: loaded.errors, thresholds: loaded.bundle.thresholds, counts: { matchers: loaded.bundle.matchers.length, signals: loaded.bundle.signals.length, suppressions: loaded.bundle.suppressions.length } };
    io.stdout(parsed.has('--json') ? JSON.stringify(payload, null, 2) : `Loaded ${loaded.files.length} rule file(s): ${payload.counts.matchers} matchers, ${payload.counts.signals} signals, ${payload.counts.suppressions} suppressions${loaded.errors.length ? '\nErrors:\n  ' + loaded.errors.join('\n  ') : ''}`);
    return loaded.ok ? 0 : 1;
  }

  if (action === 'replay') {
    let candidateBundle;
    if (file) {
      const raw = JSON.parse(await readFile(resolve(file), 'utf8'));
      const checked = validateRulePack(raw, 'file');
      if (!checked.ok) throw new Error(`Invalid rule pack:\n  ${checked.errors.join('\n  ')}`);
      candidateBundle = mergeRulePacks([checked.pack]);
    } else {
      const loaded = await loadRuleBundle({ projectRoot, stateDir, strict: true });
      candidateBundle = loaded.bundle;
    }
    const limit = Number(parsed.get('--limit') ?? 20);
    const discovered = await discoverAllSessions({
      ...options.discoveryOptions,
      env: options.env,
      home: options.home,
      hosts: helpers.parseHostsArg(parsed),
      project: parsed.get('--project'),
      limit,
      cache: helpers.createCache(parsed, options),
    });
    const entries = [];
    let sampled = 0;
    for (const s of discovered.sessions) {
      try {
        const loaded = await loadWorkbenchSession(s, { stateDir });
        entries.push(...loaded.findingCalls);
        sampled++;
      } catch { /* skip unreadable session in replay */ }
    }
    const result = replayRules(entries, candidateBundle);
    const payload = { ok: true, sampledSessions: sampled, ...result };
    io.stdout(parsed.has('--json') ? JSON.stringify(payload, null, 2) : `Replayed across ${sampled} sessions (${result.entries} findings): unclassified ${result.before.unclassified} -> ${result.after.unclassified}, matched=${result.newlyMatchedCount}, suppressed=${result.suppressedCount}, newSignals=${result.newSignals.length}`);
    return 0;
  }

  throw new Error('Usage: trajectory-tree rules <check|replay> [rules.json] [--project cwd] [--hosts ...] [--limit N] [--json]');
}

export async function runIntervention(parsed, io, options) {
  const action = (parsed.positionals[0] || 'list').toLowerCase();
  const projectRoot = resolve(parsed.get('--project') || options.projectRoot || process.cwd());

  if (action === 'add') {
    const title = parsed.get('--title') || parsed.positionals[1];
    if (!title) throw new Error('Usage: trajectory-tree intervention add --title "..." [--exit knowledge|repair|capability|recover] [--host h] [--codes c1,c2]');
    const codes = (parsed.get('--codes') || '').split(',').map(v => v.trim()).filter(Boolean);
    const { entry, file } = await recordIntervention(projectRoot, {
      title,
      exitType: parsed.get('--exit') || 'repair',
      at: parsed.get('--at') || Date.now(),
      scope: {
        project: projectRoot,
        ...(parsed.get('--host') ? { host: parsed.get('--host') } : {}),
        ...(parsed.get('--preset') ? { preset: parsed.get('--preset') } : {}),
      },
      ...(codes.length ? { linkedDiagnosis: { codes } } : {}),
    });
    io.stdout(parsed.has('--json') ? JSON.stringify({ ok: true, intervention: entry, file }, null, 2) : `Recorded intervention ${entry.id}: "${entry.title}" (${entry.exitType}) -> ${file}`);
    return 0;
  }

  if (action === 'list') {
    const rows = await listInterventions(projectRoot, { host: parsed.get('--host') });
    if (parsed.has('--json')) {
      io.stdout(JSON.stringify({ ok: true, interventions: rows }, null, 2));
      return 0;
    }
    if (!rows.length) { io.stdout('No intervention checkpoints recorded yet.'); return 0; }
    io.stdout(rows.map(r => `${r.id}  ${new Date(r.at).toISOString().slice(0, 16)}  [${r.exitType}]  ${r.title}`).join('\n'));
    return 0;
  }

  throw new Error('Usage: trajectory-tree intervention <add|list> [--project cwd] [--json]');
}

export async function runCompare(parsed, io, options, helpers) {
  const projectRoot = resolve(parsed.get('--project') || options.projectRoot || process.cwd());
  const stateDir = options.stateDir || defaultStateDir({ env: options.env, home: options.home });
  const rules = await loadRuleBundle({ projectRoot, stateDir });
  const discovered = await discoverAllSessions({
    ...options.discoveryOptions,
    env: options.env,
    home: options.home,
    hosts: helpers.parseHostsArg(parsed),
    limit: Number(parsed.get('--limit') ?? 60),
    cache: helpers.createCache(parsed, options),
  });
  const summaries = [];
  for (const s of discovered.sessions) {
    try {
      const loaded = await loadWorkbenchSession(s, { ruleBundle: rules.bundle, stateDir });
      summaries.push(loaded.summary);
    } catch { /* skip unreadable */ }
  }

  let result;
  const hostA = parsed.get('--host-a')?.toLowerCase();
  const hostB = parsed.get('--host-b')?.toLowerCase();
  if (hostA && hostB) {
    result = compareCohorts(
      summaries.filter(s => s.host === hostA),
      summaries.filter(s => s.host === hostB),
      { labelA: hostA, labelB: hostB, mode: 'cohort' },
    );
  } else {
    const id = parsed.get('--intervention');
    const intervention = id ? await getIntervention(projectRoot, id) : (await listInterventions(projectRoot))[0];
    if (!intervention) throw new Error('No intervention checkpoint found. Record one with `trajectory-tree intervention add` or pass --host-a and --host-b.');
    const windowDays = Number(parsed.get('--window-days') ?? 7);
    result = compareAroundIntervention(summaries, intervention, { windowDays });
  }

  const outFile = parsed.get('--out');
  if (outFile) {
    const fullOut = resolve(outFile);
    const exported = renderRedactedReportHtml(result, {
      kind: 'compare',
      title: `Trajectory Tree Compare · ${result.intervention?.title || `${result.cohortA.label} vs ${result.cohortB.label}`}`,
      redact: !parsed.has('--no-redact'),
      redactionOptions: { home: options.home, projectRoot },
    });
    await mkdir(dirname(fullOut), { recursive: true });
    await writeFile(fullOut, exported.html, 'utf8');
    result = { ...result, reportOut: fullOut, redaction: exported.stats };
  }

  if (parsed.has('--json')) {
    io.stdout(JSON.stringify({ ok: true, ...result }, null, 2));
    return 0;
  }
  const lines = [
    `Compare (${result.mode}): ${result.cohortA.label} (${result.cohortA.sessions}s/${result.cohortA.turns}t) -> ${result.cohortB.label} (${result.cohortB.sessions}s/${result.cohortB.turns}t)`,
    `  Tool Error Rate: ${result.metrics.execution.toolErrorRate.status} (${result.metrics.execution.toolErrorRate.before ?? '—'} -> ${result.metrics.execution.toolErrorRate.after ?? '—'})`,
    `  Cache Hit Rate:  ${result.metrics.cache.cacheHitRate.status} (${result.metrics.cache.cacheHitRate.before ?? '—'} -> ${result.metrics.cache.cacheHitRate.after ?? '—'})`,
    `  Warnings: ${result.comparabilityWarnings.length ? result.comparabilityWarnings.map(w => w.code).join(', ') : 'none'}`,
    ...(result.reportOut ? [`  Report written: ${result.reportOut}`] : []),
  ];
  io.stdout(lines.join('\n'));
  return 0;
}

export async function runAccept(parsed, io, options, helpers) {
  const action = (parsed.positionals[0] || '').toLowerCase();
  const stateDir = options.stateDir || defaultStateDir({ env: options.env, home: options.home });

  if (action === 'prepare') {
    const target = parsed.positionals[1];
    if (!target) throw new Error('Usage: trajectory-tree accept prepare <session-id> [--host h] [--cut N] [--out packet.json]');
    const discovered = await discoverAllSessions({
      ...options.discoveryOptions,
      env: options.env,
      home: options.home,
      hosts: helpers.parseHostsArg(parsed),
      cache: helpers.createCache(parsed, options),
    });
    const exact = discovered.sessions.filter(s => s.id === target);
    const matches = exact.length ? exact : discovered.sessions.filter(s => s.id.startsWith(target));
    if (!matches.length) throw new Error(`No session found matching "${target}"`);
    if (matches.length > 1) throw new Error(`Ambiguous session prefix "${target}" (${matches.length} matches)`);
    const loaded = await loadWorkbenchSession(matches[0], { stateDir });
    const cut = parsed.get('--cut') !== undefined ? Number(parsed.get('--cut')) : loaded.session.lastSeq;
    const packet = prepareSessionAcceptancePacket(loaded.session, { host: loaded.host, cut });
    const outFile = parsed.get('--out');
    if (outFile) {
      const fullOut = resolve(outFile);
      await mkdir(dirname(fullOut), { recursive: true });
      await writeFile(fullOut, JSON.stringify(packet, null, 2) + '\n', 'utf8');
      io.stdout(parsed.has('--json') ? JSON.stringify({ ok: true, out: fullOut, packetId: packet.packetId, criteria: packet.criteria.length, evidence: packet.evidence.length }, null, 2) : `Wrote acceptance packet ${packet.packetId} -> ${fullOut}`);
      return 0;
    }
    io.stdout(JSON.stringify(packet, null, 2));
    return 0;
  }

  if (action === 'verify') {
    const [packetFile, verdictFile] = parsed.positionals.slice(1);
    if (!packetFile || !verdictFile) {
      throw new Error('Usage: trajectory-tree accept verify <packet.json> <verdict.json> [--save] [--reviewer human|model] [--model name]');
    }
    const packet = JSON.parse(await readFile(resolve(packetFile), 'utf8'));
    const assessment = JSON.parse(await readFile(resolve(verdictFile), 'utf8'));
    if (parsed.has('--save')) {
      const { record, file } = await saveVerifiedVerdict(packet, assessment, {
        stateDir,
        reviewer: parsed.get('--reviewer') || 'human',
        model: parsed.get('--model') || null,
      });
      io.stdout(JSON.stringify({ ok: true, saved: file, record }, null, 2));
      return 0;
    }
    const verified = validateAcceptanceAssessment(packet, assessment);
    io.stdout(JSON.stringify({ ok: true, ...verified }, null, 2));
    return 0;
  }

  throw new Error('Usage: trajectory-tree accept <prepare|verify> ...');
}
