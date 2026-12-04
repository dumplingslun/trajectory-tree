import { createHash } from 'node:crypto';
import { summarizeToolOutcomes } from '../plugin/trajectory-tools/lib/io-outcome.js';
import { summarizeEvalFindings } from '../experiments/corpus/eval-methods.mjs';

export const ACCEPTANCE_PACKET_SCHEMA = 'trajectory-acceptance/2';

export const EVAL_METHODS = Object.freeze({
  acceptance: Object.freeze(['met', 'not_met', 'unknown']),
  recovery: Object.freeze(['recovered', 'partial', 'blocked', 'unknown']),
  repetition: Object.freeze(['progress', 'no_progress', 'unknown']),
  sideEffects: Object.freeze(['intended', 'unexpected', 'duplicated', 'unknown']),
  claimSupport: Object.freeze(['supported', 'contradicted', 'unknown']),
});

const DEFAULT_RUBRIC = Object.freeze([
  'Assess each criterion strictly from evidence visible in this packet at the frozen cut.',
  'Separate operational recovery, actual side effects, and final task acceptance.',
  'Use met/not_met (or the criterion method states) only when matching object, version, and check evidence is visible.',
  'Use unknown whenever only a command invocation, self-report, different scope check, or missing result is visible; provide a concrete missing field.',
  'Return JSON { packetId, verdicts: [{ criterion, status, evidence: [seq...], reason, missing? }] }.',
]);

const FILE_CHANGE_TOOL_RE = /^(?:write|edit|replace|apply_patch|patch|delete|remove|mkdir|move|rename|str_replace|write_to_file|replace_file_content|multi_replace)/i;
const SHELL_VERIFY_TOOL_RE = /^(?:bash|sh|zsh|pwsh|powershell|run_command|exec|terminal|shell|run_code|commandExecution)/i;
const VERIFY_TEXT_RE = /\b(?:test|pytest|vitest|jest|mocha|cargo\s+test|go\s+test|npm\s+test|node\s+--test|build|lint|typecheck|tsc|check|verify)\b/i;

function sha256(value) {
  return createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
}

function excerptText(value, limit) {
  const str = typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value);
  if (str.length <= limit) return { text: str, truncated: false };
  return { text: str.slice(0, limit) + '…', truncated: true, originalChars: str.length };
}

function callSummaryText(call) {
  const raw = call.args?.text ?? (call.arguments ? JSON.stringify(call.arguments) : '');
  return typeof raw === 'string' ? raw : '';
}

function isFileChangeCall(call) {
  const name = String(call.nativeName || call.name || '');
  return FILE_CHANGE_TOOL_RE.test(name) || call.kind === 'fileChange' || Boolean(call.measure?.addedLines || call.measure?.removedLines);
}

function isVerificationCall(call) {
  const name = String(call.nativeName || call.name || '');
  if (!SHELL_VERIFY_TOOL_RE.test(name)) return false;
  return VERIFY_TEXT_RE.test(callSummaryText(call));
}

export function extractCandidateCriteria(session) {
  const turns = session?.turns ?? [];
  const criteria = [];
  const firstPrompt = turns[0]?.prompts?.[0]?.text?.trim();
  criteria.push({
    id: 'C1',
    method: 'acceptance',
    question: firstPrompt
      ? `Primary user request was completed: "${firstPrompt.slice(0, 140)}${firstPrompt.length > 140 ? '…' : ''}"`
      : 'Primary user request was completed and supported by visible evidence.',
  });

  if (turns.length > 1) {
    const followups = turns.slice(1).flatMap(t => t.prompts ?? []).map(p => p.text?.trim()).filter(Boolean);
    if (followups.length) {
      const latest = followups.at(-1);
      criteria.push({
        id: 'C2',
        method: 'acceptance',
        question: `Follow-up constraint/request was satisfied: "${latest.slice(0, 140)}${latest.length > 140 ? '…' : ''}"`,
      });
    }
  }

  let hasFileChanges = false;
  let hasErrors = false;
  for (const turn of turns) {
    for (const step of turn.steps ?? []) {
      for (const call of step.calls ?? []) {
        if (isFileChangeCall(call)) hasFileChanges = true;
        if (call.status === 'error') hasErrors = true;
      }
    }
  }

  if (hasFileChanges) {
    criteria.push({
      id: 'C3',
      method: 'acceptance',
      question: 'Modified files or deliverables passed concrete verification (test/build/check output, not self-report alone).',
    });
  }
  if (hasErrors) {
    criteria.push({
      id: 'R1',
      method: 'recovery',
      question: 'Observed tool or command failures were genuinely recovered before session end.',
    });
  }
  return criteria;
}

export function prepareSessionAcceptancePacket(session, options = {}) {
  const host = options.host ?? session.source?.host ?? 'unknown';
  const cut = Number.isSafeInteger(options.cut) ? options.cut : (session.lastSeq ?? 0);
  const withhold = new Set(options.withholdSeqs ?? []);
  const maxEvidence = options.maxEvidence ?? 60;
  const maxTextChars = options.maxTextChars ?? 1600;
  const inside = seq => Number.isSafeInteger(seq) && seq <= cut;

  const criteria = (options.criteria?.length ? options.criteria : extractCandidateCriteria(session)).map(item => ({
    id: String(item.id),
    method: item.method || 'acceptance',
    question: String(item.question || ''),
  }));
  for (const c of criteria) {
    if (!Object.hasOwn(EVAL_METHODS, c.method)) throw new Error(`Unsupported eval method: ${c.method}`);
  }

  const evidenceMap = new Map();
  const addEvidence = (seq, record) => {
    if (!inside(seq) || withhold.has(seq) || evidenceMap.has(seq)) return;
    evidenceMap.set(seq, { seq, ...record });
  };

  const turns = (session.turns ?? []).filter(t => inside(t.seq ?? 0));
  const includedCallSeqs = new Set();
  const callOutcomes = [];

  for (const turn of turns) {
    for (const prompt of turn.prompts ?? []) {
      if (!inside(prompt.seq)) continue;
      addEvidence(prompt.seq, {
        kind: 'user',
        turn: turn.number,
        ...excerptText(prompt.text ?? '', maxTextChars),
      });
    }

    for (const step of turn.steps ?? []) {
      for (const call of step.calls ?? []) {
        if (!inside(call.seq)) continue;
        const important = call.status === 'error'
          || call.status === 'unknown'
          || isFileChangeCall(call)
          || isVerificationCall(call);
        if (!important) continue;

        const name = call.nativeName || call.name || '';
        const callTag = call.status === 'error' ? 'error-call'
          : isVerificationCall(call) ? 'verification-call'
            : isFileChangeCall(call) ? 'file-change-call' : 'tool-call';

        addEvidence(call.seq, {
          kind: callTag,
          turn: turn.number,
          step: step.number,
          tool: name,
          ...(call.target ? { target: call.target } : {}),
          ...(call.measure ? { measure: call.measure } : {}),
          arguments: excerptText(call.args?.text ?? call.arguments ?? '', maxTextChars).text,
        });
        includedCallSeqs.add(call.seq);

        const resultVisible = inside(call.resultSeq) && !withhold.has(call.resultSeq);
        if (resultVisible) {
          addEvidence(call.resultSeq, {
            kind: 'tool-result',
            turn: turn.number,
            step: step.number,
            callSeq: call.seq,
            tool: name,
            status: call.status,
            ...(call.error?.code ? { errorCode: call.error.code } : {}),
            ...(call.attribution?.exitCode != null ? { exitCode: call.attribution.exitCode } : {}),
            ...excerptText(call.result?.text ?? '', maxTextChars),
          });
          callOutcomes.push({ status: call.status === 'error' ? 'error' : call.status === 'returned' ? 'returned' : 'unknown' });
        } else {
          callOutcomes.push({ status: 'unknown' });
        }
      }
    }
  }

  // Always include the latest assistant reply inside the cut so claimSupport & final claims are inspectable.
  for (let i = turns.length - 1; i >= 0; i--) {
    const steps = turns[i].steps ?? [];
    for (let j = steps.length - 1; j >= 0; j--) {
      const step = steps[j];
      if (inside(step.seq) && step.reply?.text) {
        addEvidence(step.seq, {
          kind: 'final-reply',
          turn: turns[i].number,
          step: step.number,
          ...excerptText(step.reply.text, maxTextChars),
        });
        i = -1;
        break;
      }
    }
  }

  // Keep user prompts, errors, verifications, and final reply prioritized if cap exceeded.
  const priority = kind => kind === 'user' || kind === 'final-reply' ? 0 : kind === 'verification-call' || kind === 'error-call' || kind === 'tool-result' ? 1 : 2;
  let evidence = [...evidenceMap.values()];
  if (evidence.length > maxEvidence) {
    evidence.sort((a, b) => priority(a.kind) - priority(b.kind) || a.seq - b.seq);
    evidence = evidence.slice(0, maxEvidence);
  }
  evidence.sort((a, b) => a.seq - b.seq);

  const body = {
    schema: ACCEPTANCE_PACKET_SCHEMA,
    source: {
      host,
      session: session.id,
      cut,
      ...(options.logId ? { logId: options.logId } : {}),
      ...(session.source?.sha256 ? { sourceHash: session.source.sha256 } : {}),
    },
    metrics: {
      scope: 'Selected calls and matched visible results included in this frozen evidence packet',
      selectedCalls: includedCallSeqs.size,
      toolOutcomes: summarizeToolOutcomes(callOutcomes),
    },
    rubric: options.rubric ?? DEFAULT_RUBRIC,
    criteria,
    evidence,
  };
  return { ...body, packetId: sha256(JSON.stringify(body)) };
}

export function validateAcceptanceAssessment(packet, assessment) {
  if (!packet || packet.schema !== ACCEPTANCE_PACKET_SCHEMA || !packet.packetId) {
    throw new Error('Expected a valid trajectory-acceptance/2 packet');
  }
  if (!assessment || typeof assessment !== 'object' || assessment.packetId !== packet.packetId) {
    throw new Error('Assessment packetId does not match this frozen evidence packet');
  }
  if (!Array.isArray(assessment.verdicts)) {
    throw new Error('Assessment must include a verdicts array');
  }

  const criteriaById = new Map(packet.criteria.map(c => [c.id, c]));
  if (!criteriaById.size || criteriaById.size !== packet.criteria.length) {
    throw new Error('Packet must define distinct evaluation criteria');
  }
  const visibleSeqs = new Set(packet.evidence.map(row => row.seq));
  const seen = new Set();

  const verdicts = assessment.verdicts.map(item => {
    if (!item || typeof item !== 'object') throw new Error('Invalid verdict item');
    const criterion = criteriaById.get(item.criterion);
    if (!criterion) throw new Error(`Unexpected criterion: ${item.criterion}`);
    if (seen.has(criterion.id)) throw new Error(`Duplicate verdict for criterion: ${criterion.id}`);
    seen.add(criterion.id);

    const allowedStates = EVAL_METHODS[criterion.method];
    if (!allowedStates?.includes(item.status)) {
      throw new Error(`Invalid status "${item.status}" for ${criterion.id} (${criterion.method})`);
    }
    if (!Array.isArray(item.evidence) || item.evidence.some(seq => !visibleSeqs.has(seq))) {
      throw new Error(`Evidence references for ${criterion.id} must exist inside this frozen packet`);
    }
    if (new Set(item.evidence).size !== item.evidence.length) {
      throw new Error(`Duplicate evidence seq in ${criterion.id}`);
    }
    if (typeof item.reason !== 'string' || !item.reason.trim()) {
      throw new Error(`Verdict for ${criterion.id} requires a non-empty reason`);
    }
    if (item.status === 'unknown') {
      if (typeof item.missing !== 'string' || !item.missing.trim()) {
        throw new Error(`Unknown verdict for ${criterion.id} must specify concrete missing evidence`);
      }
    } else if (item.evidence.length === 0) {
      throw new Error(`Non-unknown verdict for ${criterion.id} requires at least one supporting seq citation`);
    }

    return {
      criterion: criterion.id,
      method: criterion.method,
      status: item.status,
      evidence: [...item.evidence],
      reason: item.reason.trim(),
      ...(item.status === 'unknown' ? { missing: item.missing.trim() } : {}),
    };
  });

  if (seen.size !== criteriaById.size) {
    const missing = [...criteriaById.keys()].filter(id => !seen.has(id));
    throw new Error(`Assessment is missing criterion verdict(s): ${missing.join(', ')}`);
  }

  const byMethod = new Map();
  for (const v of verdicts) {
    if (!byMethod.has(v.method)) byMethod.set(v.method, []);
    byMethod.get(v.method).push(v);
  }
  const methodSummaries = Object.fromEntries(
    [...byMethod.entries()].map(([method, rows]) => [method, summarizeEvalFindings(method, rows)]),
  );
  const total = verdicts.length;
  const known = verdicts.filter(v => v.status !== 'unknown').length;

  return {
    packetId: packet.packetId,
    source: packet.source,
    methodSummaries,
    overall: { total, known, judgedCoverage: total ? known / total : null },
    verdicts,
  };
}

export function scoreAcceptanceAssessment(packet, assessment, reference) {
  const verified = validateAcceptanceAssessment(packet, assessment);
  const visibleSeqs = new Set(packet.evidence.map(row => row.seq));

  const scored = verified.verdicts.map(v => {
    const expected = reference?.[v.criterion];
    const allowedStates = EVAL_METHODS[v.method];
    if (!expected || !allowedStates?.includes(expected.status)) {
      throw new Error(`Missing or invalid reference for ${v.criterion}`);
    }
    if (!Array.isArray(expected.evidence) || expected.evidence.some(seq => !visibleSeqs.has(seq))) {
      throw new Error(`Reference evidence for ${v.criterion} is outside the packet`);
    }
    return {
      ...v,
      expectedStatus: expected.status,
      missingEvidence: expected.evidence.filter(seq => !v.evidence.includes(seq)),
    };
  });

  const matched = scored.filter(row => row.status === row.expectedStatus);
  const anchoredMatches = matched.filter(row => row.missingEvidence.length === 0).length;
  const overclaims = scored.filter(row => row.expectedStatus === 'unknown' && row.status !== 'unknown').length;

  return {
    ...verified,
    matched: matched.length,
    anchoredMatches,
    overclaims,
    passed: anchoredMatches === scored.length,
    findings: scored,
  };
}
