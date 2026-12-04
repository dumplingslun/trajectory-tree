import { homedir } from 'node:os';

const SECRET_PATTERNS = [
  /\b(?:sk|pk|rk)-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{24,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gi,
  /-----BEGIN [A-Z ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+ PRIVATE KEY-----/g,
];

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const GENERIC_POSIX_HOME_RE = /\/(?:home|Users)\/[A-Za-z0-9._-]+(?=\/|$|\s|["'`),;:])/g;
const GENERIC_WIN_HOME_RE = /[A-Za-z]:\\Users\\[A-Za-z0-9._-]+(?=\\|$|\s|["'`),;:])/gi;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

export function createRedactor({ home = homedir(), projectRoot = '', maskEmails = true } = {}) {
  const stats = { workspacePaths: 0, homePaths: 0, secrets: 0, emails: 0 };
  const exactWorkspaceRe = projectRoot
    ? new RegExp(escapeRegex(projectRoot.replace(/[\\/]+$/, '')), process.platform === 'win32' ? 'gi' : 'g')
    : null;
  const exactHomeRe = home
    ? new RegExp(escapeRegex(home.replace(/[\\/]+$/, '')), process.platform === 'win32' ? 'gi' : 'g')
    : null;

  function redactString(input) {
    if (typeof input !== 'string' || !input) return input;
    let out = input;
    if (exactWorkspaceRe) {
      out = out.replace(exactWorkspaceRe, () => { stats.workspacePaths++; return '<WORKSPACE>'; });
    }
    if (exactHomeRe) {
      out = out.replace(exactHomeRe, () => { stats.homePaths++; return '<HOME>'; });
    }
    out = out.replace(GENERIC_POSIX_HOME_RE, () => { stats.homePaths++; return '<HOME>'; });
    out = out.replace(GENERIC_WIN_HOME_RE, () => { stats.homePaths++; return '<HOME>'; });
    for (const pattern of SECRET_PATTERNS) {
      out = out.replace(pattern, () => { stats.secrets++; return '<REDACTED:secret>'; });
    }
    if (maskEmails) {
      out = out.replace(EMAIL_RE, () => { stats.emails++; return '<REDACTED:email>'; });
    }
    return out;
  }

  function redactValue(value) {
    if (typeof value === 'string') return redactString(value);
    if (Array.isArray(value)) return value.map(redactValue);
    if (!value || typeof value !== 'object') return value;
    const result = {};
    for (const [k, v] of Object.entries(value)) result[k] = redactValue(v);
    return result;
  }

  return {
    redactString,
    redactValue,
    stats: () => ({ ...stats }),
  };
}

export function redactPayload(value, options = {}) {
  const redactor = createRedactor(options);
  return { redacted: redactor.redactValue(value), stats: redactor.stats() };
}

function fmtPct(v) {
  return Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : '—';
}

function fmtNum(v, unit = '') {
  if (!Number.isFinite(v)) return '—';
  if (unit === 'ratio') return fmtPct(v);
  if (unit === 'ms') return v >= 1000 ? `${(v / 1000).toFixed(2)}s` : `${Math.round(v)}ms`;
  if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (Math.abs(v) >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return Number(v.toFixed(2)).toString();
}

function renderCompareHtmlBody(data) {
  const warnings = (data.comparabilityWarnings ?? []).map(w =>
    `<div class="warn warn-${escapeHtml(w.severity || 'warning')}"><strong>${escapeHtml(w.code)}</strong> — ${escapeHtml(w.message)}</div>`,
  ).join('');

  const metricRows = [];
  for (const [family, group] of Object.entries(data.metrics ?? {})) {
    for (const [name, m] of Object.entries(group)) {
      metricRows.push(
        `<tr><td>${escapeHtml(family)}</td><td><code>${escapeHtml(name)}</code></td><td>${escapeHtml(fmtNum(m.before, m.unit))} <small>(n=${m.beforeN})</small></td><td>${escapeHtml(fmtNum(m.after, m.unit))} <small>(n=${m.afterN})</small></td><td class="st-${escapeHtml(m.status)}">${escapeHtml(m.status)}</td></tr>`,
      );
    }
  }
  const signalRows = (data.signalDiff ?? []).slice(0, 30).map(s =>
    `<tr><td><code>${escapeHtml(s.code)}</code>${s.focused ? ' <span class="badge">focus</span>' : ''}</td><td>${s.beforeCount}</td><td>${s.afterCount}</td><td class="st-${escapeHtml(s.status)}">${escapeHtml(s.status)}</td></tr>`,
  ).join('');

  return `
    <section class="card">
      <h2>${escapeHtml(data.intervention?.title || 'Cohort Comparison')}</h2>
      <p class="meta">Mode: <code>${escapeHtml(data.mode)}</code> · ${escapeHtml(data.cohortA.label)} (${data.cohortA.sessions} sessions, ${data.cohortA.turns} turns) → ${escapeHtml(data.cohortB.label)} (${data.cohortB.sessions} sessions, ${data.cohortB.turns} turns)</p>
      ${warnings || '<p class="meta">No comparability warnings detected.</p>'}
    </section>
    <section class="card">
      <h3>Metrics Comparison</h3>
      <table><thead><tr><th>Family</th><th>Metric</th><th>Before</th><th>After</th><th>Status</th></tr></thead><tbody>${metricRows.join('')}</tbody></table>
    </section>
    <section class="card">
      <h3>Signal Diff</h3>
      <table><thead><tr><th>Code</th><th>Before</th><th>After</th><th>Status</th></tr></thead><tbody>${signalRows || '<tr><td colspan="4">No failure signals recorded.</td></tr>'}</tbody></table>
    </section>`;
}

function renderSessionHtmlBody(data) {
  const s = data.summary ?? {};
  const turns = (data.session?.turns ?? []).map(t => {
    const prompt = t.prompts?.[0]?.text ?? '';
    const calls = (t.steps ?? []).flatMap(st => st.calls ?? []);
    const callItems = calls.map(c =>
      `<li class="call st-${escapeHtml(c.status)}"><code>${escapeHtml(c.nativeName || c.name || 'tool')}</code> <span class="badge">${escapeHtml(c.status)}</span>${c.error?.code ? ` <code>${escapeHtml(c.error.code)}</code>` : ''}${c.target ? ` <span class="meta">${escapeHtml(c.target)}</span>` : ''}</li>`,
    ).join('');
    return `<div class="turn"><div class="turn-head"><strong>Turn ${t.number}</strong> <span class="meta">${calls.length} calls</span></div>${prompt ? `<p class="prompt">${escapeHtml(prompt.slice(0, 320))}</p>` : ''}${callItems ? `<ul>${callItems}</ul>` : ''}</div>`;
  }).join('');

  const findingRows = (data.findings?.groups ?? []).map(g =>
    `<tr><td><code>${escapeHtml(g.code)}</code></td><td><code>${escapeHtml(g.tool)}</code></td><td>${g.count}</td><td>${g.turns}</td><td>${escapeHtml(g.directions?.join(', ') || 'observation')}</td></tr>`,
  ).join('');

  return `
    <section class="card">
      <h2>${escapeHtml(data.session?.title || s.title || s.id || 'Session Report')}</h2>
      <p class="meta">Host: <code>${escapeHtml(s.host)}</code> · Session: <code>${escapeHtml(s.id)}</code> · Project: <code>${escapeHtml(s.projectKey || '—')}</code> · Turns: ${s.turns ?? 0} · Tool Calls: ${s.toolCalls ?? '—'} · Errors: ${s.toolErrors ?? '—'} · Cache Hit: ${escapeHtml(fmtPct(s.cacheHitRate))}</p>
    </section>
    <section class="card">
      <h3>Diagnostic Findings</h3>
      <table><thead><tr><th>Code</th><th>Tool</th><th>Count</th><th>Turns</th><th>Directions</th></tr></thead><tbody>${findingRows || '<tr><td colspan="5">No error or command feedback signals recorded.</td></tr>'}</tbody></table>
    </section>
    <section class="card">
      <h3>Trajectory Turns</h3>
      ${turns || '<p class="meta">No turns recorded.</p>'}
    </section>`;
}

export function renderRedactedReportHtml(payload, { kind = 'session', title = 'Trajectory Tree Report', redact = true, redactionOptions = {} } = {}) {
  const { redacted, stats } = redact
    ? redactPayload(payload, redactionOptions)
    : { redacted: payload, stats: { workspacePaths: 0, homePaths: 0, secrets: 0, emails: 0 } };
  const body = kind === 'compare' ? renderCompareHtmlBody(redacted) : renderSessionHtmlBody(redacted);
  const scrubNote = redact
    ? `Redacted: ${stats.workspacePaths} workspace paths, ${stats.homePaths} home paths, ${stats.secrets} secrets, ${stats.emails} emails.`
    : 'Redaction disabled.';
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${escapeHtml(title)}</title>
<style>
  :root{--bg:#ffffff;--fg:#111111;--muted:#666666;--border:#e5e5e5;--surface:#fafafa;--good:#15803d;--bad:#b91c1c;--warn:#b45309;}
  @media (prefers-color-scheme:dark){:root{--bg:#0a0a0a;--fg:#ededed;--muted:#888888;--border:#262626;--surface:#141414;--good:#4ade80;--bad:#f87171;--warn:#fbbf24;}}
  *{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.55 ui-sans-serif,system-ui,-apple-system,sans-serif;}
  main{max-width:980px;margin:0 auto;padding:32px 24px 64px;}
  header{border-bottom:1px solid var(--border);padding-bottom:16px;margin-bottom:24px;}
  h1{margin:0 0 6px;font-size:20px;font-weight:600;letter-spacing:-0.02em;}
  h2{margin:0 0 8px;font-size:16px;font-weight:600;} h3{margin:0 0 12px;font-size:14px;font-weight:600;}
  .meta{color:var(--muted);font-size:12px;margin:4px 0;}
  .card{border:1px solid var(--border);border-radius:8px;padding:16px 18px;margin-bottom:16px;background:var(--surface);}
  table{width:100%;border-collapse:collapse;font-size:13px;}
  th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--border);font-variant-numeric:tabular-nums;}
  th{color:var(--muted);font-weight:500;font-size:12px;}
  code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;}
  .badge{display:inline-block;border:1px solid var(--border);border-radius:999px;padding:1px 7px;font-size:11px;color:var(--muted);}
  .warn{border-left:3px solid var(--warn);padding:8px 12px;margin:8px 0;background:var(--bg);font-size:12px;}
  .st-improved,.st-resolved,.st-reduced,.st-returned{color:var(--good);}
  .st-regressed,.st-newly-introduced,.st-increased,.st-error{color:var(--bad);}
  .turn{border-top:1px solid var(--border);padding:12px 0;} .turn:first-of-type{border-top:none;}
  .prompt{margin:6px 0;white-space:pre-wrap;font-size:13px;}
  ul{margin:6px 0 0;padding-left:18px;} li.call{margin:3px 0;}
</style>
</head>
<body>
<main>
  <header>
    <h1>${escapeHtml(title)}</h1>
    <p class="meta">Offline standalone snapshot generated by Trajectory Tree · ${escapeHtml(scrubNote)}</p>
  </header>
  ${body}
</main>
</body>
</html>`;
  return { html, stats };
}
