import { quantile } from './eval-insights.mjs';
import { normalizeProjectPath } from '../lib/host-discovery.mjs';

export const COMPARE_SCHEMA = 'trajectory-compare/1';

const DAY_MS = 86_400_000;
const MIN_COHORT_SESSIONS = 5;
const MIN_COHORT_TURNS = 15;
const OCCUPANCY_SHIFT_PP = 15;

function ratio(num, den) {
  return Number.isFinite(num) && Number.isFinite(den) && den > 0 ? num / den : null;
}

function sumFinite(values) {
  let total = 0;
  let count = 0;
  for (const v of values) {
    if (Number.isFinite(v)) { total += v; count++; }
  }
  return { total: count ? total : null, count };
}

function meanFinite(values) {
  const { total, count } = sumFinite(values);
  return count ? { value: total / count, count } : { value: null, count: 0 };
}

function dominantKey(counts) {
  let best = null;
  let bestCount = 0;
  for (const [key, count] of counts) {
    if (count > bestCount || (count === bestCount && key < (best ?? ''))) {
      best = key;
      bestCount = count;
    }
  }
  return best;
}

// Convert a single-session Eval object (buildEvalData output) into a uniform
// CohortSession record without fabricating unavailable metrics as zero.
export function summarizeEvalDatasetForCompare(evalData, meta = {}) {
  const whole = evalData?.whole ?? {};
  const outcomes = whole.outcomes ?? {};
  const findings = evalData?.findingCalls ?? [];
  const pairedRetries = findings.filter(row => Number.isSafeInteger(row.returned)).length;
  const cache = evalData?.cacheCompaction ?? null;
  const cacheSummary = cache?.summary ?? null;
  const cacheDrops = Array.isArray(cache?.drops) ? cache.drops.length : (cacheSummary?.dropCount ?? null);
  const cacheDropLostTokens = Array.isArray(cache?.drops)
    ? cache.drops.reduce((sum, d) => sum + (d.lostCacheTokens ?? 0), 0)
    : (cacheSummary?.totalLostCacheTokens ?? null);

  const turnDurations = (evalData?.turns ?? []).map(t => t.metrics?.timing?.turns?.ms).filter(v => Number.isFinite(v) && v >= 0);
  const project = normalizeProjectPath(meta.cwd ?? meta.project ?? '');

  return {
    host: evalData?.host ?? meta.host ?? 'unknown',
    id: meta.id ?? evalData?.session ?? evalData?.title ?? 'unknown',
    title: meta.title ?? evalData?.title ?? '',
    projectKey: meta.projectKey ?? project.projectKey,
    preset: meta.preset ?? null,
    at: meta.at ?? Date.now(),
    turns: evalData?.totalTurns ?? (evalData?.turns?.length ?? 0),
    models: Array.isArray(meta.models) ? meta.models : (meta.model ? [meta.model] : []),
    toolCalls: Number.isFinite(outcomes.calls) ? outcomes.calls : null,
    toolErrors: Number.isFinite(outcomes.errors) ? outcomes.errors : null,
    unknownOutcomes: Number.isFinite(outcomes.unknown) ? outcomes.unknown : null,
    pairedRetries,
    findingCalls: findings,
    inputTokens: Number.isFinite(meta.inputTokens) ? meta.inputTokens : null,
    cacheReadTokens: Number.isFinite(meta.cacheReadTokens) ? meta.cacheReadTokens : (cacheSummary?.totalCacheRead ?? null),
    cacheWriteTokens: Number.isFinite(meta.cacheWriteTokens) ? meta.cacheWriteTokens : null,
    outputTokens: Number.isFinite(whole.usage?.output) ? whole.usage.output : null,
    cacheHitRate: Number.isFinite(meta.cacheHitRate) ? meta.cacheHitRate : (cacheSummary?.overallHitRate ?? null),
    cacheDrops,
    cacheDropLostTokens,
    staticContextTokens: Number.isFinite(meta.staticContextTokens) ? meta.staticContextTokens : null,
    overlapShare: Number.isFinite(meta.overlapShare) ? meta.overlapShare : null,
    ttftP90Ms: Number.isFinite(whole.timing?.model?.firstToken?.p90) ? whole.timing.model.firstToken.p90 : (meta.ttftP90Ms ?? null),
    callP90Ms: Number.isFinite(meta.callP90Ms) ? meta.callP90Ms : null,
    turnDurationP50Ms: quantile(turnDurations, 0.5),
    occupancyMedian: Number.isFinite(meta.occupancyMedian) ? meta.occupancyMedian : null,
    verdict: meta.verdict ?? null,
  };
}

function aggregateCohort(sessions, label) {
  const hosts = [...new Set(sessions.map(s => s.host).filter(Boolean))].sort();
  const modelCounts = new Map();
  for (const s of sessions) {
    for (const m of s.models ?? []) {
      if (!m) continue;
      modelCounts.set(m, (modelCounts.get(m) ?? 0) + 1);
    }
  }
  const turns = sessions.reduce((n, s) => n + (Number.isFinite(s.turns) ? s.turns : 0), 0);

  const callsSum = sumFinite(sessions.map(s => s.toolCalls));
  const errorsSum = sumFinite(sessions.map(s => s.toolErrors));
  const unknownSum = sumFinite(sessions.map(s => s.unknownOutcomes));
  const retriesSum = sumFinite(sessions.map(s => s.pairedRetries));
  const outputSum = sumFinite(sessions.map(s => s.outputTokens));

  const cacheHitStats = (() => {
    const direct = sessions.filter(s => Number.isFinite(s.cacheHitRate));
    if (direct.length) return meanFinite(direct.map(s => s.cacheHitRate));
    const pairs = sessions.filter(s => Number.isFinite(s.cacheReadTokens) && Number.isFinite(s.inputTokens) && (s.inputTokens + s.cacheReadTokens) > 0);
    if (!pairs.length) return { value: null, count: 0 };
    const read = pairs.reduce((n, s) => n + s.cacheReadTokens, 0);
    const total = pairs.reduce((n, s) => n + s.inputTokens + s.cacheReadTokens + (s.cacheWriteTokens ?? 0), 0);
    return { value: ratio(read, total), count: pairs.length };
  })();

  const cacheDropsSum = sumFinite(sessions.map(s => s.cacheDrops));
  const cacheLostSum = sumFinite(sessions.map(s => s.cacheDropLostTokens));
  const staticCtx = meanFinite(sessions.map(s => s.staticContextTokens));
  const overlap = meanFinite(sessions.map(s => s.overlapShare));

  const ttftValues = sessions.map(s => s.ttftP90Ms).filter(v => Number.isFinite(v) && v >= 0);
  const callValues = sessions.map(s => s.callP90Ms).filter(v => Number.isFinite(v) && v >= 0);
  const turnDurValues = sessions.map(s => s.turnDurationP50Ms).filter(v => Number.isFinite(v) && v >= 0);
  const occValues = sessions.map(s => s.occupancyMedian).filter(v => Number.isFinite(v) && v >= 0);

  const judged = sessions.filter(s => s.verdict && Number.isFinite(s.verdict.total) && s.verdict.total > 0);
  const metTotal = judged.reduce((n, s) => n + (s.verdict.outcomes?.met ?? 0), 0);
  const knownTotal = judged.reduce((n, s) => n + (s.verdict.known ?? 0), 0);

  const signalCounts = new Map();
  for (const s of sessions) {
    for (const row of s.findingCalls ?? []) {
      const code = row.code || 'UNCLASSIFIED_OUTPUT';
      signalCounts.set(code, (signalCounts.get(code) ?? 0) + 1);
    }
  }

  return {
    label,
    sessions: sessions.length,
    turns,
    hosts,
    models: [...modelCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, count]) => ({ name, count })),
    dominantModel: dominantKey(modelCounts),
    occupancyMedian: quantile(occValues, 0.5),
    signalCounts,
    stats: {
      toolErrorRate: { value: ratio(errorsSum.total, callsSum.total), n: callsSum.count },
      unknownOutcomeRate: { value: ratio(unknownSum.total, callsSum.total), n: callsSum.count },
      retriesPerTurn: { value: ratio(retriesSum.total, turns), n: retriesSum.count },
      cacheHitRate: { value: cacheHitStats.value, n: cacheHitStats.count },
      cacheDropsPerSession: { value: ratio(cacheDropsSum.total, cacheDropsSum.count), n: cacheDropsSum.count },
      cacheLostTokensPerSession: { value: ratio(cacheLostSum.total, cacheLostSum.count), n: cacheLostSum.count },
      staticContextTokens: { value: staticCtx.value, n: staticCtx.count },
      overlapShare: { value: overlap.value, n: overlap.count },
      ttftP90Ms: { value: quantile(ttftValues, 0.9), n: ttftValues.length },
      callP90Ms: { value: quantile(callValues, 0.9), n: callValues.length },
      turnDurationP50Ms: { value: quantile(turnDurValues, 0.5), n: turnDurValues.length },
      outputPerTurn: { value: ratio(outputSum.total, turns), n: outputSum.count },
      acceptancePassRate: { value: ratio(metTotal, knownTotal), n: judged.length },
      acceptanceCoverage: { value: ratio(judged.length, sessions.length), n: sessions.length },
    },
  };
}

function compareMetric(statA, statB, sessionsA, sessionsB, { unit, direction }) {
  const before = statA?.value ?? null;
  const after = statB?.value ?? null;
  const delta = Number.isFinite(before) && Number.isFinite(after) ? after - before : null;
  const relativeDelta = delta != null && Math.abs(before) > 1e-9 ? delta / before : null;
  let status = 'insufficient';
  if (delta != null) {
    if (Math.abs(delta) < 1e-9 || direction === 'neutral') status = 'unchanged';
    else if (direction === 'lower-is-better') status = delta < 0 ? 'improved' : 'regressed';
    else if (direction === 'higher-is-better') status = delta > 0 ? 'improved' : 'regressed';
  }
  return {
    before,
    after,
    delta,
    relativeDelta,
    beforeN: statA?.n ?? 0,
    afterN: statB?.n ?? 0,
    coverageBefore: ratio(statA?.n ?? 0, sessionsA),
    coverageAfter: ratio(statB?.n ?? 0, sessionsB),
    unit,
    direction,
    status,
  };
}

function buildSignalDiff(aggA, aggB, focusCodes) {
  const codes = new Set([...aggA.signalCounts.keys(), ...aggB.signalCounts.keys(), ...(focusCodes ?? [])]);
  const rows = [];
  for (const code of codes) {
    const beforeCount = aggA.signalCounts.get(code) ?? 0;
    const afterCount = aggB.signalCounts.get(code) ?? 0;
    const beforeRate = ratio(beforeCount, aggA.turns);
    const afterRate = ratio(afterCount, aggB.turns);
    let status = 'unchanged';
    if (beforeCount > 0 && afterCount === 0) status = 'resolved';
    else if (beforeCount === 0 && afterCount > 0) status = 'newly-introduced';
    else if (beforeRate != null && afterRate != null) {
      if (afterRate < beforeRate - 1e-6) status = 'reduced';
      else if (afterRate > beforeRate + 1e-6) status = 'increased';
    } else if (afterCount < beforeCount) status = 'reduced';
    else if (afterCount > beforeCount) status = 'increased';

    rows.push({
      code,
      focused: Boolean(focusCodes?.includes(code)),
      beforeCount,
      afterCount,
      deltaCount: afterCount - beforeCount,
      beforePerTurn: beforeRate,
      afterPerTurn: afterRate,
      status,
    });
  }
  return rows.sort((a, b) => Number(b.focused) - Number(a.focused) || Math.abs(b.deltaCount) - Math.abs(a.deltaCount) || a.code.localeCompare(b.code));
}

function buildComparabilityWarnings(aggA, aggB, mode) {
  const warnings = [];
  if (mode !== 'paired-replay') {
    if (aggA.sessions < MIN_COHORT_SESSIONS || aggB.sessions < MIN_COHORT_SESSIONS) {
      warnings.push({
        code: 'SMALL_SAMPLE',
        severity: 'warning',
        message: `样本会话数较少（Before=${aggA.sessions}, After=${aggB.sessions}；建议每组至少 ${MIN_COHORT_SESSIONS} 个会话）。`,
      });
    } else if (aggA.turns < MIN_COHORT_TURNS || aggB.turns < MIN_COHORT_TURNS) {
      warnings.push({
        code: 'SMALL_TURN_SAMPLE',
        severity: 'info',
        message: `轮次样本偏少（Before=${aggA.turns}, After=${aggB.turns} 轮）。`,
      });
    }
  }
  if (aggA.dominantModel && aggB.dominantModel && aggA.dominantModel !== aggB.dominantModel) {
    warnings.push({
      code: 'MODEL_SHIFT',
      severity: 'warning',
      message: `主力模型发生变化（${aggA.dominantModel} → ${aggB.dominantModel}），指标差异可能混入模型因素。`,
    });
  }
  if (Number.isFinite(aggA.occupancyMedian) && Number.isFinite(aggB.occupancyMedian)) {
    const shift = Math.abs(aggB.occupancyMedian - aggA.occupancyMedian);
    if (shift >= OCCUPANCY_SHIFT_PP) {
      warnings.push({
        code: 'OCCUPANCY_SHIFT',
        severity: 'warning',
        message: `中位上下文窗口占用漂移 ${shift.toFixed(1)} 个百分点（${aggA.occupancyMedian.toFixed(1)}% → ${aggB.occupancyMedian.toFixed(1)}%）。`,
      });
    }
  }
  if (aggA.hosts.join(',') !== aggB.hosts.join(',')) {
    warnings.push({
      code: 'HOST_MISMATCH',
      severity: 'warning',
      message: `两组包含的宿主不同（[${aggA.hosts.join(', ')}] vs [${aggB.hosts.join(', ')}]），部分指标统计口径不可直接混比。`,
    });
  }
  return warnings;
}

export function compareCohorts(sessionsA, sessionsB, { labelA = 'Before', labelB = 'After', focusCodes = [], mode = 'cohort' } = {}) {
  const aggA = aggregateCohort(sessionsA, labelA);
  const aggB = aggregateCohort(sessionsB, labelB);
  const cmp = (key, spec) => compareMetric(aggA.stats[key], aggB.stats[key], aggA.sessions, aggB.sessions, spec);

  const metrics = {
    execution: {
      toolErrorRate: cmp('toolErrorRate', { unit: 'ratio', direction: 'lower-is-better' }),
      unknownOutcomeRate: cmp('unknownOutcomeRate', { unit: 'ratio', direction: 'lower-is-better' }),
      retriesPerTurn: cmp('retriesPerTurn', { unit: 'per-turn', direction: 'lower-is-better' }),
    },
    context: {
      staticContextTokens: cmp('staticContextTokens', { unit: 'tokens', direction: 'lower-is-better' }),
      overlapShare: cmp('overlapShare', { unit: 'ratio', direction: 'lower-is-better' }),
    },
    cache: {
      cacheHitRate: cmp('cacheHitRate', { unit: 'ratio', direction: 'higher-is-better' }),
      cacheDropsPerSession: cmp('cacheDropsPerSession', { unit: 'per-session', direction: 'lower-is-better' }),
      cacheLostTokensPerSession: cmp('cacheLostTokensPerSession', { unit: 'tokens', direction: 'lower-is-better' }),
    },
    latency: {
      ttftP90Ms: cmp('ttftP90Ms', { unit: 'ms', direction: 'lower-is-better' }),
      callP90Ms: cmp('callP90Ms', { unit: 'ms', direction: 'lower-is-better' }),
      turnDurationP50Ms: cmp('turnDurationP50Ms', { unit: 'ms', direction: 'lower-is-better' }),
      outputPerTurn: cmp('outputPerTurn', { unit: 'tokens', direction: 'neutral' }),
    },
    acceptance: {
      acceptancePassRate: cmp('acceptancePassRate', { unit: 'ratio', direction: 'higher-is-better' }),
      acceptanceCoverage: cmp('acceptanceCoverage', { unit: 'ratio', direction: 'higher-is-better' }),
    },
  };

  return {
    schema: COMPARE_SCHEMA,
    mode,
    cohortA: { label: aggA.label, sessions: aggA.sessions, turns: aggA.turns, hosts: aggA.hosts, models: aggA.models, occupancyMedian: aggA.occupancyMedian },
    cohortB: { label: aggB.label, sessions: aggB.sessions, turns: aggB.turns, hosts: aggB.hosts, models: aggB.models, occupancyMedian: aggB.occupancyMedian },
    metrics,
    signalDiff: buildSignalDiff(aggA, aggB, focusCodes),
    comparabilityWarnings: buildComparabilityWarnings(aggA, aggB, mode),
  };
}

export function compareAroundIntervention(sessions, intervention, { windowDays = 7, matchScope = true } = {}) {
  const windowMs = windowDays * DAY_MS;
  const scope = intervention.scope ?? {};
  const scoped = matchScope
    ? sessions.filter(s =>
        (!scope.host || s.host === scope.host)
        && (!scope.project || s.projectKey === scope.project)
        && (!scope.preset || s.preset === scope.preset))
    : sessions;

  const before = scoped.filter(s => s.at >= intervention.at - windowMs && s.at < intervention.at);
  const after = scoped.filter(s => s.at >= intervention.at && s.at <= intervention.at + windowMs);
  const focusCodes = intervention.linkedDiagnosis?.codes ?? [];

  return {
    intervention: { id: intervention.id, title: intervention.title, at: intervention.at, exitType: intervention.exitType, scope },
    windowDays,
    ...compareCohorts(before, after, {
      labelA: `Before (${windowDays}d)`,
      labelB: `After (${windowDays}d)`,
      focusCodes,
      mode: 'intervention',
    }),
  };
}

export function comparePairedReplay(beforeSession, afterSession, { targetCodes = [] } = {}) {
  return compareCohorts([beforeSession], [afterSession], {
    labelA: `Original (${beforeSession.id})`,
    labelB: `Replay (${afterSession.id})`,
    focusCodes: targetCodes,
    mode: 'paired-replay',
  });
}
