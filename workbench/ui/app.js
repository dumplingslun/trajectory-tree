const BOOT = window.__WORKBENCH_BOOTSTRAP__ || { csrfToken: '', hosts: ['dsh', 'claude', 'codex', 'pi', 'antigravity'] };

const state = {
  tab: 'overview',
  selectedHosts: new Set(BOOT.hosts),
  days: '7',
  query: '',
  sessions: [],
  activeSession: null,
  interventions: [],
  lastCompare: null,
  activePacket: null,
  readCursor: null,
};

const RULES_TEMPLATE = {
  schema: 'trajectory-rules/v1',
  thresholds: { longCallMs: 30000, cacheDropMinTokens: 8000, overlapMinShare: 0.15, repeatTurnMin: 2 },
  matchers: [
    {
      id: 'project.lock-conflict',
      when: { tool: ['bash', 'pwsh'], exitCode: [1, 9], textRegex: 'lock|busy|in use' },
      classify: { code: 'CUSTOM_LOCK_CONFLICT', focus: 'recovery', layer: 'host-environment', label: '工作区锁或文件占用冲突' },
    },
  ],
  signals: [
    {
      id: 'C-O1',
      when: { code: ['CUSTOM_LOCK_CONFLICT'], minTurns: 2 },
      direction: 'recover',
      label: '核对并发任务冲突',
      summary: '多轮出现锁或占用冲突，建议检查后台进程或并行子代理冲突。',
      factors: ['核对后台任务状态', '检查是否需要串行化构建/测试命令'],
    },
  ],
  suppressions: [],
};

const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const fmtPct = v => Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : '—';
const fmtNum = (v, unit = '') => {
  if (!Number.isFinite(v)) return '—';
  if (unit === 'ratio') return fmtPct(v);
  if (unit === 'ms') return v >= 1000 ? `${(v / 1000).toFixed(2)}s` : `${Math.round(v)}ms`;
  if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (Math.abs(v) >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return Number(v.toFixed(2)).toString();
};
const fmtTime = ms => {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

async function apiGet(path, params = {}) {
  const url = new URL(path, window.location.origin);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  const res = await fetch(url);
  const data = await res.json();
  if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function apiPost(path, body = {}) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-trajectory-token': BOOT.csrfToken },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || data.ok === false) {
    const msg = Array.isArray(data.errors) ? data.errors.join('\n') : (data.error || `HTTP ${res.status}`);
    throw new Error(msg);
  }
  return data;
}

function downloadHtml(filename, html) {
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function filterParams() {
  return {
    hosts: [...state.selectedHosts].join(','),
    days: state.days,
    q: state.query,
  };
}

function renderHostBar() {
  const bar = $('host-bar');
  bar.innerHTML = `<span class="muted">宿主筛选:</span>` + BOOT.hosts.map(host =>
    `<button class="chip ${state.selectedHosts.has(host) ? 'active' : ''}" data-host="${esc(host)}">${esc(host)}</button>`,
  ).join('');
  bar.querySelectorAll('.chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const h = btn.dataset.host;
      if (state.selectedHosts.has(h) && state.selectedHosts.size > 1) state.selectedHosts.delete(h);
      else state.selectedHosts.add(h);
      renderHostBar();
      refreshAll();
    });
  });
}

function switchTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.tab').forEach(el => {
    const on = el.dataset.tab === tab;
    el.classList.toggle('active', on);
    el.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.panel').forEach(el => el.classList.toggle('active', el.id === `tab-${tab}`));
}

async function loadOverview() {
  const data = await apiGet('/api/overview', filterParams());
  const t = data.totals;
  $('overview-scope').textContent = `已发现 ${t.discovered} · 匹配 ${t.matched} · 抽样分析 ${t.sampled}`;
  $('overview-rules-meta').textContent = `规则来源: ${data.ruleSources?.length ? data.ruleSources.join(', ') : 'builtin'} · 未识别 ${data.unclassifiedCount}`;

  $('overview-kpis').innerHTML = [
    { label: '匹配会话', value: t.matched, hint: `总发现 ${t.discovered} · 抽样 ${t.sampled}` },
    { label: '工具报错率', value: fmtPct(t.toolErrorRate), hint: `${t.toolErrors} / ${t.toolCalls} 次调用` },
    { label: 'KV 缓存命中率', value: fmtPct(t.cacheHitRate), hint: t.cacheHitRate == null ? '当前样本未记录缓存指标' : '按已记录请求聚合' },
    { label: '任务验收通过率', value: fmtPct(t.acceptancePassRate), hint: `已评审 ${t.verdictsRecorded} 个会话` },
    { label: '优化锚点', value: t.interventions, hint: 'Before / After 对照基准' },
  ].map(k => `<div class="kpi"><div class="label">${esc(k.label)}</div><div class="value">${esc(k.value)}</div><div class="hint">${esc(k.hint)}</div></div>`).join('');

  $('overview-hosts').innerHTML = Object.values(data.byHost).map(h => `
    <div class="host-card">
      <div class="name">${esc(h.host)} <span class="badge">${h.exists ? '已发现' : '未配置'}</span></div>
      <div class="nums">会话: ${h.discovered} (抽样 ${h.loaded})</div>
      <div class="nums">轮次: ${h.turns} · 调用: ${h.toolCalls} · 报错: ${h.toolErrors}</div>
    </div>`).join('');

  if (!data.topSignals.length) {
    $('overview-signals').innerHTML = '<p class="empty">当前筛选范围内没有工具报错或异常线索。</p>';
  } else {
    $('overview-signals').innerHTML = `<table><thead><tr><th>信号码</th><th>工具</th><th>次数 / 轮次</th><th>方向线索</th></tr></thead><tbody>` +
      data.topSignals.map(g => `<tr>
        <td><code>${esc(g.code)}</code>${g.customRule ? ` <span class="badge">custom:${esc(g.customRule.id)}</span>` : ''}<div class="muted">${esc(g.label)}</div></td>
        <td><code>${esc(g.tool)}</code></td>
        <td>${g.count} / ${g.turns} 轮</td>
        <td>${g.observationOnly ? '<span class="badge">observation</span>' : esc(g.directions.join(', ') || '—')}</td>
      </tr>`).join('') + '</tbody></table>';
  }
}

async function loadSessions() {
  const data = await apiGet('/api/sessions', { ...filterParams(), limit: 100 });
  state.sessions = data.sessions || [];
  $('session-count').textContent = `${state.sessions.length} / ${data.totalMatched}`;
  const list = $('session-list');
  if (!state.sessions.length) {
    list.innerHTML = '<p class="empty">没有匹配的本地会话。</p>';
  } else {
    list.innerHTML = state.sessions.map(s => {
      const sel = state.activeSession?.host === s.host && state.activeSession?.id === s.id;
      return `<button class="session-item ${sel ? 'selected' : ''}" data-host="${esc(s.host)}" data-id="${esc(s.id)}">
        <div class="row1"><span class="badge">${esc(s.host)}</span><span>${esc(fmtTime(s.updatedAt))}</span></div>
        <div class="title">${esc(s.title || s.id)}</div>
        <div class="row1"><span>${esc(s.projectName || '—')}</span><code>${esc(s.id.slice(0, 14))}</code></div>
      </button>`;
    }).join('');
    list.querySelectorAll('.session-item').forEach(btn => {
      btn.addEventListener('click', () => openSessionDetail(btn.dataset.host, btn.dataset.id));
    });
  }

  const sel = $('accept-session-select');
  sel.innerHTML = state.sessions.length
    ? state.sessions.map(s => `<option value="${esc(s.host)}::${esc(s.id)}">[${esc(s.host)}] ${esc((s.title || s.id).slice(0, 56))}</option>`).join('')
    : '<option value="">无可用会话</option>';
}

async function openSessionDetail(host, id) {
  $('detail-title').textContent = '加载中…';
  $('detail-meta').textContent = `${host} · ${id}`;
  $('detail-body').innerHTML = '<p class="muted">正在只读解析会话轨迹…</p>';
  try {
    const data = await apiGet('/api/session', { host, id });
    state.activeSession = data;
    $('btn-export-session').disabled = false;
    $('btn-to-acceptance').disabled = false;
    $('detail-title').textContent = data.summary.title || data.id;
    $('detail-meta').textContent = `${data.host} · ${data.id} · ${data.summary.turns} 轮 · ${data.summary.toolCalls} 调用 (${data.summary.toolErrors} 报错) · 缓存命中 ${fmtPct(data.summary.cacheHitRate)}`;

    const verdictBanner = data.verdict
      ? `<div class="ok-banner">已记录验收 Verdict (${esc(data.verdict.reviewer)}) · 覆盖率 ${fmtPct(data.verdict.overall?.judgedCoverage)} · met=${data.verdict.methodSummaries?.acceptance?.outcomes?.met ?? 0}</div>`
      : '';
    const cacheBanner = data.cacheCompaction?.drops?.length
      ? `<div class="warn-banner">检测到 ${data.cacheCompaction.drops.length} 次 KV 缓存回落</div>`
      : '';

    const turnsHtml = (data.session.turns || []).map(t => {
      const prompt = t.prompts?.[0]?.text || '';
      const calls = (t.steps || []).flatMap(st => st.calls || []);
      const callsHtml = calls.map(c => `<div class="call-row">
        <div>
          <code>${esc(c.nativeName || c.name)}</code>
          <span class="badge st-${esc(c.status)}">${esc(c.status)}</span>
          ${c.error?.code ? `<code>${esc(c.error.code)}</code>` : ''}
          ${c.target ? `<span class="muted">${esc(c.target)}</span>` : ''}
        </div>
        <div class="actions">
          ${Number.isInteger(c.seq) ? `<button class="btn" data-read-seq="${c.seq}">参数</button>` : ''}
          ${Number.isInteger(c.resultSeq) ? `<button class="btn" data-read-seq="${c.resultSeq}">返回</button>` : ''}
        </div>
      </div>`).join('');
      return `<div class="turn-card">
        <div class="turn-head"><strong>第 ${t.number} 轮</strong><span class="muted">${calls.length} 次工具调用</span></div>
        ${prompt ? `<div class="prompt-box">${esc(prompt.slice(0, 360))}${prompt.length > 360 ? '…' : ''}</div>` : ''}
        ${callsHtml}
      </div>`;
    }).join('');

    $('detail-body').innerHTML = verdictBanner + cacheBanner + (turnsHtml || '<p class="empty">该会话没有已记录的执行轮次。</p>');
    $('detail-body').querySelectorAll('[data-read-seq]').forEach(btn => {
      btn.addEventListener('click', () => openLazyRead(host, id, Number(btn.dataset.readSeq), 0));
    });
    document.querySelectorAll('.session-item').forEach(el => {
      el.classList.toggle('selected', el.dataset.host === host && el.dataset.id === id);
    });
  } catch (error) {
    $('detail-body').innerHTML = `<div class="err-banner">${esc(error.message)}</div>`;
  }
}

async function openLazyRead(host, id, seq, offset = 0) {
  const dlg = $('read-dialog');
  const data = await apiGet('/api/session/read', { host, id, seq, offset, limit: 8192 });
  state.readCursor = { host, id, seq, nextOffset: offset + data.text.length };
  $('read-dialog-title').textContent = `seq #${data.seq} · ${data.kind}${data.tool ? ' · ' + data.tool : ''}`;
  $('read-dialog-body').textContent = offset === 0 ? data.text : $('read-dialog-body').textContent + data.text;
  $('read-dialog-meta').textContent = `已读 ${Math.min(data.totalChars, offset + data.text.length)} / ${data.totalChars} 字符`;
  $('read-dialog-more').hidden = !data.hasMore;
  if (!dlg.open) dlg.showModal();
}

async function loadInterventions() {
  const data = await apiGet('/api/interventions');
  state.interventions = data.interventions || [];
  $('compare-intervention').innerHTML = state.interventions.length
    ? state.interventions.map(i => `<option value="${esc(i.id)}">${esc(i.title)} (${esc(fmtTime(i.at))})</option>`).join('')
    : '<option value="">请先记录一条优化锚点</option>';
  $('intervention-list').innerHTML = state.interventions.length
    ? state.interventions.map(i => `<div class="mini-item">
        <strong>${esc(i.title)}</strong> <span class="badge">${esc(i.exitType)}</span>
        <div class="muted">${esc(fmtTime(i.at))} · ${esc(i.scope?.host || 'all hosts')} · <code>${esc(i.id)}</code></div>
      </div>`).join('')
    : '<p class="empty">还没有记录优化锚点。</p>';
}

async function runCompare() {
  const mode = $('compare-mode').value;
  const params = { mode, windowDays: $('compare-window').value };
  if (mode === 'intervention') params.interventionId = $('compare-intervention').value;
  try {
    const data = await apiGet('/api/compare', params);
    state.lastCompare = data;
    $('btn-export-compare').disabled = false;
    const warnings = (data.comparabilityWarnings || []).map(w =>
      `<div class="warn-banner"><strong>${esc(w.code)}</strong> — ${esc(w.message)}</div>`,
    ).join('') || '<div class="ok-banner">两组样本未检测到显著混杂变量警告。</div>';

    const rows = [];
    for (const [family, group] of Object.entries(data.metrics || {})) {
      for (const [key, m] of Object.entries(group)) {
        rows.push(`<tr>
          <td>${esc(family)}</td><td><code>${esc(key)}</code></td>
          <td>${esc(fmtNum(m.before, m.unit))} <span class="muted">(n=${m.beforeN})</span></td>
          <td>${esc(fmtNum(m.after, m.unit))} <span class="muted">(n=${m.afterN})</span></td>
          <td class="st-${esc(m.status)}">${esc(m.status)}</td>
        </tr>`);
      }
    }
    const sigRows = (data.signalDiff || []).slice(0, 15).map(s => `<tr>
      <td><code>${esc(s.code)}</code>${s.focused ? ' <span class="badge">目标</span>' : ''}</td>
      <td>${s.beforeCount}</td><td>${s.afterCount}</td><td class="st-${esc(s.status)}">${esc(s.status)}</td>
    </tr>`).join('');

    $('compare-output').innerHTML = `
      <p class="muted">${esc(data.cohortA.label)} (${data.cohortA.sessions} 会话 / ${data.cohortA.turns} 轮) → ${esc(data.cohortB.label)} (${data.cohortB.sessions} 会话 / ${data.cohortB.turns} 轮)</p>
      ${warnings}
      <table><thead><tr><th>维度</th><th>指标</th><th>Before</th><th>After</th><th>趋势</th></tr></thead><tbody>${rows.join('')}</tbody></table>
      <h3 style="margin:12px 0 6px;font-size:13px;">失败信号变化</h3>
      <table><thead><tr><th>错误/信号码</th><th>Before</th><th>After</th><th>状态</th></tr></thead><tbody>${sigRows || '<tr><td colspan="4">无记录信号</td></tr>'}</tbody></table>`;
  } catch (error) {
    $('compare-output').innerHTML = `<div class="err-banner">${esc(error.message)}</div>`;
  }
}

async function loadRules() {
  const data = await apiGet('/api/rules');
  $('rules-active-info').textContent = data.files.length
    ? `已加载规则文件: ${data.files.map(f => `${f.source}(${f.file})`).join(', ')}`
    : '当前未检测到自定义规则文件（可在项目 .trajectory-tree/rules.json 或下方编辑器试跑）。';
  if (!$('rules-editor').value.trim()) {
    $('rules-editor').value = JSON.stringify(RULES_TEMPLATE, null, 2);
  }
}

async function replayCustomRules() {
  const out = $('rules-replay-output');
  try {
    const rulePack = JSON.parse($('rules-editor').value);
    const data = await apiPost('/api/rules/replay', { rulePack, hosts: [...state.selectedHosts].join(',') });
    const hits = (data.sampleHits || []).map(h => `<tr>
      <td><code>${esc(h.tool)}</code></td><td><code>${esc(h.originalCode)}</code> → <code>${esc(h.matchedCode)}</code></td>
      <td>${esc(h.label)}</td><td class="muted">${esc(h.evidence)}</td>
    </tr>`).join('');
    out.innerHTML = `
      <div class="ok-banner">抽样 ${data.sampledSessions} 会话 (${data.entries} 条反馈) · 未识别 ${data.before.unclassified} → ${data.after.unclassified} · 新命中 ${data.newlyMatchedCount} 条 · 抑制 ${data.suppressedCount} 条 · 新增线索 ${data.newSignals.length} 条</div>
      <table><thead><tr><th>工具</th><th>分类变化</th><th>标签</th><th>摘录</th></tr></thead><tbody>${hits || '<tr><td colspan="4">当前历史样本中没有新增命中。</td></tr>'}</tbody></table>`;
  } catch (error) {
    out.innerHTML = `<div class="err-banner">${esc(error.message)}</div>`;
  }
}

async function prepareAcceptance() {
  const val = $('accept-session-select').value;
  if (!val) return;
  const [host, id] = val.split('::');
  const box = $('acceptance-workspace');
  box.innerHTML = '<p class="muted">正在制备冻结切点证据包…</p>';
  try {
    const { packet } = await apiPost('/api/acceptance/prepare', { host, id });
    state.activePacket = packet;
    const statesFor = method => ({
      acceptance: ['met', 'not_met', 'unknown'],
      recovery: ['recovered', 'partial', 'blocked', 'unknown'],
    }[method] || ['met', 'not_met', 'unknown']);

    const evHtml = packet.evidence.map(e => `<div class="evidence-row">
      <div><strong>seq #${e.seq}</strong> <span class="badge">${esc(e.kind)}</span>${e.tool ? ` <code>${esc(e.tool)}</code>` : ''}${e.status ? ` <span class="badge st-${esc(e.status)}">${esc(e.status)}</span>` : ''}</div>
      <div class="muted" style="white-space:pre-wrap;margin-top:4px;">${esc((e.text || e.arguments || '').slice(0, 260))}</div>
    </div>`).join('');

    const critHtml = packet.criteria.map(c => `<div class="criterion-card" data-cid="${esc(c.id)}">
      <div><strong>${esc(c.id)}</strong> <span class="badge">${esc(c.method)}</span></div>
      <p style="margin:6px 0;">${esc(c.question)}</p>
      <div class="form-grid">
        <div class="form-row">
          <select data-field="status">${statesFor(c.method).map(s => `<option value="${s}">${s}</option>`).join('')}</select>
          <input data-field="evidence" placeholder="引用 seq（逗号分隔，如 0,5）" value="${packet.evidence[0]?.seq ?? ''}" />
        </div>
        <input data-field="reason" placeholder="判定依据（必填）" />
        <input data-field="missing" placeholder="若选 unknown，写明缺少哪条记录" />
      </div>
    </div>`).join('');

    box.innerHTML = `
      <div class="muted" style="margin-top:8px;">Packet ID: <code>${esc(packet.packetId.slice(0, 20))}…</code> · Cut: <code>${packet.source.cut}</code> · 可见证据: ${packet.evidence.length} 条</div>
      <div class="accept-grid">
        <div><h3 style="margin:0 0 8px;font-size:13px;">冻结证据流（可引用 seq）</h3>${evHtml || '<p class="empty">无提取证据</p>'}</div>
        <div>
          <h3 style="margin:0 0 8px;font-size:13px;">验收判定（提交将执行反幻觉引用校验）</h3>
          ${critHtml}
          <button id="btn-submit-verdict" class="btn primary">校验并保存 Verdict</button>
          <div id="accept-result" style="margin-top:10px;"></div>
        </div>
      </div>`;

    $('btn-submit-verdict').addEventListener('click', submitVerdict);
  } catch (error) {
    box.innerHTML = `<div class="err-banner">${esc(error.message)}</div>`;
  }
}

async function submitVerdict() {
  const out = $('accept-result');
  try {
    const verdicts = [...document.querySelectorAll('.criterion-card')].map(card => {
      const seqRaw = card.querySelector('[data-field="evidence"]').value.trim();
      const evidence = seqRaw ? seqRaw.split(',').map(v => Number(v.trim())).filter(Number.isInteger) : [];
      const status = card.querySelector('[data-field="status"]').value;
      const reason = card.querySelector('[data-field="reason"]').value.trim();
      const missing = card.querySelector('[data-field="missing"]').value.trim();
      return { criterion: card.dataset.cid, status, evidence, reason, ...(status === 'unknown' ? { missing } : {}) };
    });
    const { record } = await apiPost('/api/acceptance/verify', {
      packet: state.activePacket,
      assessment: { packetId: state.activePacket.packetId, verdicts },
      reviewer: 'human',
    });
    out.innerHTML = `<div class="ok-banner">校验通过并已落盘！覆盖率 ${fmtPct(record.overall.judgedCoverage)} · known=${record.overall.known}/${record.overall.total}</div>`;
    loadOverview();
  } catch (error) {
    out.innerHTML = `<div class="err-banner">校验拦截：${esc(error.message)}</div>`;
  }
}

async function refreshAll() {
  await Promise.all([loadOverview(), loadSessions(), loadInterventions(), loadRules()]);
}

function wireEvents() {
  document.querySelectorAll('.tab').forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  $('filter-days').addEventListener('change', e => { state.days = e.target.value; refreshAll(); });
  $('filter-query').addEventListener('input', e => { state.query = e.target.value; loadSessions(); });
  $('btn-refresh').addEventListener('click', refreshAll);
  $('btn-theme').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
  });

  $('btn-to-acceptance').addEventListener('click', () => {
    if (!state.activeSession) return;
    $('accept-session-select').value = `${state.activeSession.host}::${state.activeSession.id}`;
    switchTab('acceptance');
    prepareAcceptance();
  });

  $('btn-export-session').addEventListener('click', async () => {
    if (!state.activeSession) return;
    const data = await apiPost('/api/export-redacted', { kind: 'session', host: state.activeSession.host, id: state.activeSession.id, redact: true });
    downloadHtml(`trajectory-${state.activeSession.host}-${state.activeSession.id.slice(0, 12)}.html`, data.html);
  });

  $('btn-export-compare').addEventListener('click', async () => {
    if (!state.lastCompare) return;
    const data = await apiPost('/api/export-redacted', { kind: 'compare', data: state.lastCompare, redact: true });
    downloadHtml('trajectory-compare-report.html', data.html);
  });

  $('intervention-form').addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const codes = String(fd.get('codes') || '').split(',').map(v => v.trim()).filter(Boolean);
    await apiPost('/api/interventions', {
      title: fd.get('title'),
      exitType: fd.get('exitType'),
      scope: { project: BOOT.projectRoot, ...(fd.get('host') ? { host: fd.get('host') } : {}) },
      ...(codes.length ? { linkedDiagnosis: { codes } } : {}),
    });
    e.target.reset();
    await loadInterventions();
    await loadOverview();
  });

  $('btn-run-compare').addEventListener('click', runCompare);
  $('btn-rules-template').addEventListener('click', () => { $('rules-editor').value = JSON.stringify(RULES_TEMPLATE, null, 2); });
  $('btn-rules-replay').addEventListener('click', replayCustomRules);
  $('btn-prepare-packet').addEventListener('click', prepareAcceptance);

  $('read-dialog-close').addEventListener('click', () => $('read-dialog').close());
  $('read-dialog-more').addEventListener('click', () => {
    if (!state.readCursor) return;
    const { host, id, seq, nextOffset } = state.readCursor;
    openLazyRead(host, id, seq, nextOffset);
  });
}

if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
  document.documentElement.dataset.theme = 'dark';
}
renderHostBar();
wireEvents();
refreshAll();
