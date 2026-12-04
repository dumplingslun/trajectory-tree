import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defaultStateDir } from './discovery-cache.mjs';
import { summarizeFindings } from '../plugin/analysis-view/lib/eval/findings.mjs';

export const RULES_SCHEMA = 'trajectory-rules/v1';

const ALLOWED_DIRECTIONS = new Set(['repair', 'recover', 'capability', 'knowledge']);
const ALLOWED_FOCUS = new Set([
  'control', 'guard', 'arguments', 'availability', 'access', 'contract',
  'input', 'recovery', 'outcome', 'external', 'cancellation', 'lookup',
  'validation', 'implementation',
]);
const ALLOWED_REGEX_FLAGS = /^[im]*$/;
const MAX_REGEX_LENGTH = 240;
const MAX_MATCH_TEXT = 2048;

// Rejects classic catastrophic-backtracking regex constructs and backreferences.
const NESTED_QUANTIFIER_RE = /\([^)]*[+*][^)]*\)[+*?]|\([^)]*\{[^}]+\}[^)]*\)[+*?]|\([^)]*\|[^)]*\)[+*]\{?/;
const BACKREF_RE = /\\[1-9]/;

export const DEFAULT_THRESHOLDS = Object.freeze({
  longCallMs: 30_000,
  cacheDropMinTokens: 8_000,
  overlapMinShare: 0.15,
  repeatTurnMin: 2,
});

export function validateSafeRegex(pattern, flags = 'i') {
  if (typeof pattern !== 'string' || !pattern.length) {
    return { ok: false, error: 'Regex pattern must be a non-empty string' };
  }
  if (pattern.length > MAX_REGEX_LENGTH) {
    return { ok: false, error: `Regex pattern exceeds ${MAX_REGEX_LENGTH} characters` };
  }
  if (typeof flags !== 'string' || !ALLOWED_REGEX_FLAGS.test(flags)) {
    return { ok: false, error: `Only "i" and "m" regex flags are allowed (got "${flags}")` };
  }
  if (BACKREF_RE.test(pattern) || NESTED_QUANTIFIER_RE.test(pattern)) {
    return { ok: false, error: 'Regex contains unsafe nested quantifiers or backreferences' };
  }
  try {
    return { ok: true, regex: new RegExp(pattern, flags) };
  } catch (error) {
    return { ok: false, error: `Invalid regex: ${error.message}` };
  }
}

function validateWhen(when, path, errors) {
  if (!when || typeof when !== 'object' || Array.isArray(when)) {
    errors.push(`${path}.when must be an object`);
    return null;
  }
  const compiled = {};
  for (const arrayField of ['host', 'tool', 'code', 'focus', 'layer', 'program']) {
    if (when[arrayField] !== undefined) {
      if (!Array.isArray(when[arrayField]) || !when[arrayField].every(v => typeof v === 'string' && v)) {
        errors.push(`${path}.when.${arrayField} must be a string array`);
      } else {
        compiled[arrayField] = when[arrayField];
      }
    }
  }
  if (when.exitCode !== undefined) {
    if (!Array.isArray(when.exitCode) || !when.exitCode.every(v => Number.isInteger(v))) {
      errors.push(`${path}.when.exitCode must be an integer array`);
    } else {
      compiled.exitCode = when.exitCode;
    }
  }
  if (when.commandPrefix !== undefined) {
    if (typeof when.commandPrefix !== 'string' || !when.commandPrefix.trim()) {
      errors.push(`${path}.when.commandPrefix must be a non-empty string`);
    } else {
      compiled.commandPrefix = when.commandPrefix;
    }
  }
  if (when.textRegex !== undefined) {
    const res = validateSafeRegex(when.textRegex, when.textFlags ?? 'i');
    if (!res.ok) errors.push(`${path}.when.textRegex: ${res.error}`);
    else {
      compiled.textRegex = when.textRegex;
      compiled.textFlags = when.textFlags ?? 'i';
      compiled._regex = res.regex;
    }
  }
  for (const numField of ['minTurns', 'minCount', 'minSessions']) {
    if (when[numField] !== undefined) {
      if (!Number.isSafeInteger(when[numField]) || when[numField] < 1) {
        errors.push(`${path}.when.${numField} must be a positive integer`);
      } else {
        compiled[numField] = when[numField];
      }
    }
  }
  return compiled;
}

export function validateRulePack(raw, source = 'inline') {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['Rule pack must be a JSON object'], pack: null };
  }
  if (raw.schema !== RULES_SCHEMA) {
    errors.push(`schema must be "${RULES_SCHEMA}" (got "${raw.schema}")`);
  }

  const thresholds = {};
  if (raw.thresholds !== undefined) {
    if (!raw.thresholds || typeof raw.thresholds !== 'object' || Array.isArray(raw.thresholds)) {
      errors.push('thresholds must be an object');
    } else {
      for (const [key, value] of Object.entries(raw.thresholds)) {
        if (!Object.hasOwn(DEFAULT_THRESHOLDS, key)) {
          errors.push(`Unknown threshold "${key}"`);
          continue;
        }
        if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
          errors.push(`thresholds.${key} must be a positive number`);
          continue;
        }
        if (key === 'overlapMinShare' && value > 1) {
          errors.push('thresholds.overlapMinShare must be between 0 and 1');
          continue;
        }
        thresholds[key] = value;
      }
    }
  }

  const matchers = [];
  if (raw.matchers !== undefined) {
    if (!Array.isArray(raw.matchers)) errors.push('matchers must be an array');
    else {
      raw.matchers.forEach((m, idx) => {
        const p = `matchers[${idx}]`;
        if (!m || typeof m !== 'object') { errors.push(`${p} must be an object`); return; }
        if (typeof m.id !== 'string' || !m.id.trim()) errors.push(`${p}.id must be a non-empty string`);
        const when = validateWhen(m.when, p, errors);
        const c = m.classify;
        if (!c || typeof c !== 'object') errors.push(`${p}.classify must be an object`);
        else {
          if (typeof c.code !== 'string' || !/^[A-Z0-9_.-]{3,64}$/.test(c.code)) {
            errors.push(`${p}.classify.code must match /^[A-Z0-9_.-]{3,64}$/`);
          }
          if (c.focus && !ALLOWED_FOCUS.has(c.focus)) errors.push(`${p}.classify.focus is unrecognized: ${c.focus}`);
          if (typeof c.label !== 'string' || !c.label.trim()) errors.push(`${p}.classify.label must be a non-empty string`);
        }
        if (when && c) {
          matchers.push({
            id: m.id,
            source,
            augment: m.augment === true,
            when,
            classify: {
              code: c.code,
              focus: c.focus || 'implementation',
              layer: typeof c.layer === 'string' && c.layer ? c.layer : 'program',
              label: c.label,
            },
          });
        }
      });
    }
  }

  const signals = [];
  if (raw.signals !== undefined) {
    if (!Array.isArray(raw.signals)) errors.push('signals must be an array');
    else {
      raw.signals.forEach((s, idx) => {
        const p = `signals[${idx}]`;
        if (!s || typeof s !== 'object') { errors.push(`${p} must be an object`); return; }
        if (typeof s.id !== 'string' || !s.id.trim()) errors.push(`${p}.id must be a non-empty string`);
        const when = validateWhen(s.when, p, errors);
        if (!ALLOWED_DIRECTIONS.has(s.direction)) errors.push(`${p}.direction must be one of ${[...ALLOWED_DIRECTIONS].join(', ')}`);
        if (typeof s.label !== 'string' || !s.label.trim()) errors.push(`${p}.label must be a non-empty string`);
        if (typeof s.summary !== 'string' || !s.summary.trim()) errors.push(`${p}.summary must be a non-empty string`);
        const factors = Array.isArray(s.factors) && s.factors.every(f => typeof f === 'string' && f.trim()) ? s.factors : null;
        if (!factors || !factors.length) errors.push(`${p}.factors must be a non-empty string array`);
        if (when && factors) {
          signals.push({ id: s.id, source, when, direction: s.direction, label: s.label, summary: s.summary, factors });
        }
      });
    }
  }

  const suppressions = [];
  if (raw.suppressions !== undefined) {
    if (!Array.isArray(raw.suppressions)) errors.push('suppressions must be an array');
    else {
      raw.suppressions.forEach((s, idx) => {
        const p = `suppressions[${idx}]`;
        if (!s || typeof s !== 'object') { errors.push(`${p} must be an object`); return; }
        if (typeof s.id !== 'string' || !s.id.trim()) errors.push(`${p}.id must be a non-empty string`);
        const when = validateWhen(s.when, p, errors);
        if (typeof s.reason !== 'string' || !s.reason.trim()) errors.push(`${p}.reason must be a non-empty string`);
        if (when) {
          suppressions.push({ id: s.id, source, when, markAs: 'observationOnly', reason: s.reason });
        }
      });
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    pack: errors.length === 0 ? { schema: RULES_SCHEMA, source, thresholds, matchers, signals, suppressions } : null,
  };
}

export function mergeRulePacks(packs = []) {
  const thresholds = { ...DEFAULT_THRESHOLDS };
  const matchers = [];
  const signals = [];
  const suppressions = [];
  const sources = [];
  for (const pack of packs) {
    if (!pack) continue;
    sources.push(pack.source || 'inline');
    Object.assign(thresholds, pack.thresholds);
    matchers.push(...(pack.matchers ?? []));
    signals.push(...(pack.signals ?? []));
    suppressions.push(...(pack.suppressions ?? []));
  }
  return { schema: RULES_SCHEMA, sources, thresholds, matchers, signals, suppressions };
}

export async function loadRuleBundle({ projectRoot, stateDir = defaultStateDir(), inlineRules, strict = false } = {}) {
  const candidates = [];
  if (stateDir) candidates.push({ source: 'user', file: join(stateDir, 'rules.json') });
  if (projectRoot) candidates.push({ source: 'project', file: join(projectRoot, '.trajectory-tree', 'rules.json') });

  const packs = [];
  const loadedFiles = [];
  const errors = [];

  for (const { source, file } of candidates) {
    if (!existsSync(file)) continue;
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8'));
      const validated = validateRulePack(parsed, source);
      if (!validated.ok) {
        errors.push(...validated.errors.map(e => `${file}: ${e}`));
      } else {
        packs.push(validated.pack);
        loadedFiles.push({ source, file });
      }
    } catch (error) {
      errors.push(`${file}: ${error.message}`);
    }
  }

  if (inlineRules !== undefined) {
    const validated = validateRulePack(inlineRules, 'inline');
    if (!validated.ok) errors.push(...validated.errors.map(e => `inline: ${e}`));
    else packs.push(validated.pack);
  }

  if (strict && errors.length) {
    throw new Error(`Invalid rule pack(s):\n  ${errors.join('\n  ')}`);
  }

  return {
    bundle: mergeRulePacks(packs),
    files: loadedFiles,
    errors,
    ok: errors.length === 0,
  };
}

function rowTextForMatch(row) {
  const parts = [row.evidence, row.reportedMessage, row.command?.script, row.command?.text].filter(v => typeof v === 'string' && v);
  return parts.join('\n').slice(0, MAX_MATCH_TEXT);
}

function rowMatchesWhen(row, when, host) {
  if (when.host && !when.host.includes(host ?? row.host ?? row.source?.host ?? '')) return false;
  if (when.tool && !when.tool.includes(row.tool ?? '')) return false;
  if (when.code && !when.code.includes(row.code ?? '')) return false;
  if (when.program && !when.program.includes(row.program ?? '')) return false;
  if (when.layer && !when.layer.includes(row.layer ?? '')) return false;
  if (when.exitCode && !when.exitCode.includes(row.exitCode)) return false;
  if (when.commandPrefix) {
    const cmd = String(row.command?.script ?? row.command?.text ?? '').trimStart();
    if (!cmd.startsWith(when.commandPrefix)) return false;
  }
  if (when._regex && !when._regex.test(rowTextForMatch(row))) return false;
  return true;
}

// Never mutates native Observed status/reportedCode/exitCode; only classifies
// unclassified rows (or explicitly marked augment matchers) into custom leads.
export function applyCustomMatchers(entries, bundle, { host } = {}) {
  const matchers = bundle?.matchers ?? [];
  const suppressions = bundle?.suppressions ?? [];
  if (!matchers.length && !suppressions.length) return entries;

  return entries.map(row => {
    let next = row;
    const isUnclassified = row.certainty === 'unknown'
      || row.code === 'UNCLASSIFIED_OUTPUT'
      || row.code === 'COMMAND_EXIT_UNEXPLAINED';

    for (const matcher of matchers) {
      if (!isUnclassified && !matcher.augment) continue;
      if (!rowMatchesWhen(next, matcher.when, host)) continue;
      next = {
        ...next,
        code: matcher.classify.code,
        label: matcher.classify.label,
        layer: matcher.classify.layer,
        certainty: 'custom-rule',
        customRule: {
          id: matcher.id,
          source: matcher.source,
          focus: matcher.classify.focus,
          originalCode: row.code ?? 'UNCLASSIFIED_OUTPUT',
          originalCertainty: row.certainty ?? 'unknown',
        },
      };
      break;
    }

    for (const suppression of suppressions) {
      if (!rowMatchesWhen(next, suppression.when, host)) continue;
      next = {
        ...next,
        suppressedBy: {
          id: suppression.id,
          source: suppression.source,
          markAs: suppression.markAs,
          reason: suppression.reason,
        },
      };
      break;
    }

    return next;
  });
}

function groupMatchesWhen(group, when, host) {
  if (when.code && !when.code.includes(group.code)) return false;
  if (when.focus && !when.focus.includes(group.focus)) return false;
  if (when.tool && !when.tool.includes(group.tool)) return false;
  if (when.layer && !when.layer.includes(group.layer)) return false;
  if (when.host && !when.host.includes(host ?? group.entries?.[0]?.host ?? '')) return false;
  if (when.minTurns && group.turns < when.minTurns) return false;
  if (when.minCount && group.count < when.minCount) return false;
  if (when.minSessions && group.sessions < when.minSessions) return false;
  return true;
}

export function evaluateContextSignals(extras = {}, thresholds = DEFAULT_THRESHOLDS) {
  const leads = [];
  const drops = extras.cacheCompaction?.drops ?? [];
  const bigDrops = drops.filter(d => (d.lostCacheTokens ?? 0) >= thresholds.cacheDropMinTokens);
  if (bigDrops.length) {
    const totalLost = bigDrops.reduce((sum, d) => sum + (d.lostCacheTokens ?? 0), 0);
    leads.push({
      direction: 'knowledge',
      rule: 'T-CACHE-DROP',
      ruleSource: 'threshold',
      version: 'v1',
      state: 'lead',
      label: 'KV 缓存显著回落',
      summary: `${bigDrops.length} 次请求出现 ≥${thresholds.cacheDropMinTokens} tokens 的前缀缓存回落，累计损失 ${totalLost} tokens 缓存命中。`,
      factors: [
        '核对回落前是否发生压缩、历史替换、工具/Skill 变更或会话重载',
        '区分真实前缀破坏与上下文增长导致的命中率稀释',
      ],
      evidence: {
        code: 'CACHE_PREFIX_DROP',
        records: bigDrops.length,
        totalLostTokens: totalLost,
        refs: bigDrops.slice(0, 4).map(d => ({ seq: d.seq ?? d.toSeq ?? null, lostCacheTokens: d.lostCacheTokens })),
      },
    });
  }

  const overlap = extras.contextOverlap;
  if (overlap && Number.isFinite(overlap.overallShare) && overlap.overallShare >= thresholds.overlapMinShare) {
    leads.push({
      direction: 'knowledge',
      rule: 'T-CONTEXT-OVERLAP',
      ruleSource: 'threshold',
      version: 'v1',
      state: 'lead',
      label: '静态上下文重合度偏高',
      summary: `当前配置重合比例 ${(overlap.overallShare * 100).toFixed(1)}% 达到阈值 ${(thresholds.overlapMinShare * 100).toFixed(1)}%。`,
      factors: [
        '核对系统提示、AGENTS.md、工具说明与 Skill 之间的重复原句与行号对照',
        '保留跨任务常驻约束，将长流程下沉到按需读取的 SKILL.md / references/',
      ],
      evidence: {
        code: 'CONTEXT_OVERLAP_HIGH',
        overallShare: overlap.overallShare,
        pairs: overlap.pairs?.length ?? 0,
      },
    });
  }
  return leads;
}

export function summarizeFindingsWithRules(entries, bundle, { host, extras } = {}) {
  const active = bundle ?? mergeRulePacks([]);
  const augmented = applyCustomMatchers(entries, active, { host });
  const base = summarizeFindings(augmented);
  const customSignals = active.signals ?? [];

  const groups = base.groups.map(group => {
    const customFocus = group.entries.find(r => r.customRule?.focus)?.customRule?.focus;
    const allSuppressed = group.entries.length > 0 && group.entries.every(r => Boolean(r.suppressedBy));
    const focus = customFocus ?? group.focus;
    const observationOnly = group.observationOnly || allSuppressed;
    const repeated = group.turns >= (active.thresholds?.repeatTurnMin ?? DEFAULT_THRESHOLDS.repeatTurnMin);

    const extraSignals = [];
    for (const rule of customSignals) {
      if (!groupMatchesWhen({ ...group, focus }, rule.when, host)) continue;
      extraSignals.push({
        direction: rule.direction,
        rule: rule.id,
        ruleSource: rule.source,
        version: 'v1',
        label: rule.label,
        summary: rule.summary,
        factors: rule.factors,
        state: 'lead',
        evidence: {
          code: group.code,
          pattern: group.pattern ?? null,
          records: group.count,
          turns: group.turns,
          refs: group.entries.slice(0, 4).map(r => ({ session: r.source?.session ?? r.session, seq: r.seq, result: r.result })),
        },
      });
    }

    const baseSignals = (group.signals ?? []).map(s => ({ ruleSource: 'builtin', ...s }));
    const signals = observationOnly ? [] : [...baseSignals, ...extraSignals];
    const directions = [...new Set(signals.map(s => s.direction))];
    const customRule = group.entries.find(r => r.customRule)?.customRule ?? null;
    const suppressedBy = allSuppressed ? group.entries[0].suppressedBy : null;

    return {
      ...group,
      focus,
      repeated,
      observationOnly,
      signals,
      directions,
      ...(customRule ? { customRule } : {}),
      ...(suppressedBy ? { suppressedBy } : {}),
    };
  });

  const contextSignals = evaluateContextSignals(extras, active.thresholds);
  return {
    ...base,
    groups,
    contextSignals,
    appliedThresholds: active.thresholds,
    ruleSources: active.sources,
  };
}

export function replayRules(entries, candidateBundle, { baseBundle, host, extras } = {}) {
  const before = summarizeFindingsWithRules(entries, baseBundle ?? mergeRulePacks([]), { host, extras });
  const after = summarizeFindingsWithRules(entries, candidateBundle, { host, extras });

  const matchedRows = applyCustomMatchers(entries, candidateBundle, { host });
  const newlyMatched = matchedRows.filter(r => Boolean(r.customRule));
  const suppressed = matchedRows.filter(r => Boolean(r.suppressedBy));

  const beforeSignalIds = new Set(before.groups.flatMap(g => g.signals.map(s => `${g.code}:${s.rule}`)));
  const newSignals = after.groups.flatMap(g =>
    g.signals
      .filter(s => !beforeSignalIds.has(`${g.code}:${s.rule}`))
      .map(s => ({ code: g.code, tool: g.tool, ...s })),
  );

  return {
    entries: entries.length,
    before: {
      groups: before.groups.length,
      unclassified: before.unclassified.length,
      observationOnlyGroups: before.groups.filter(g => g.observationOnly).length,
      signals: before.groups.reduce((n, g) => n + g.signals.length, 0) + before.contextSignals.length,
    },
    after: {
      groups: after.groups.length,
      unclassified: after.unclassified.length,
      observationOnlyGroups: after.groups.filter(g => g.observationOnly).length,
      signals: after.groups.reduce((n, g) => n + g.signals.length, 0) + after.contextSignals.length,
    },
    newlyMatchedCount: newlyMatched.length,
    suppressedCount: suppressed.length,
    newSignals,
    sampleHits: newlyMatched.slice(0, 12).map(r => ({
      session: r.session ?? r.source?.session ?? null,
      turn: r.turn,
      seq: r.seq,
      tool: r.tool,
      originalCode: r.customRule.originalCode,
      matchedCode: r.code,
      ruleId: r.customRule.id,
      label: r.label,
      evidence: r.evidence || r.reportedMessage?.slice(0, 160) || '',
    })),
    sampleSuppressions: suppressed.slice(0, 12).map(r => ({
      session: r.session ?? r.source?.session ?? null,
      turn: r.turn,
      seq: r.seq,
      tool: r.tool,
      code: r.code,
      ruleId: r.suppressedBy.id,
      reason: r.suppressedBy.reason,
    })),
  };
}
