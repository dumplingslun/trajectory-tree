const BOOT = (() => {
  try {
    return JSON.parse(document.getElementById('workbench-bootstrap')?.textContent || '{}');
  } catch {
    return { csrfToken: '', hosts: ['dsh', 'claude', 'codex', 'pi', 'antigravity'] };
  }
})();

const I18N = {
  'zh-CN': {
    subtitle: '跨宿主本地工作台',
    tabOverview: '总览',
    tabSessions: '会话轨迹',
    tabCompare: '优化对照',
    tabRules: '规则实验室',
    tabAcceptance: '任务验收',
    allProjects: '全部项目',
    days1: '近 1 天',
    days7: '近 7 天',
    days30: '近 30 天',
    daysAll: '全部时间',
    searchPlaceholder: '搜索会话 / ID…',
    refresh: '刷新',
    hostFilterLabel: '宿主筛选:',
    hostDistribution: '宿主分布与数据覆盖',
    topFailureSignals: '高频失败与异常线索',
    crossHostSessions: '跨宿主会话',
    listNavHint: '快捷键：j / k 切换会话，/ 搜索',
    selectSessionPrompt: '选择左侧会话查看轨迹与 Eval',
    selectSessionDesc: '点击任意会话加载执行轮次、工具反馈、缓存回落与按需正文读取。',
    errorsOnly: '只看报错',
    allCalls: '全部调用',
    collapseAll: '折叠轮次',
    expandAll: '展开轮次',
    startAcceptance: '发起验收 Eval',
    exportRedacted: '导出脱敏报告',
    recordInterventionTitle: '记录优化锚点（Intervention Checkpoint）',
    interventionPlaceholder: '变更标题（例：精简 AGENTS.md 与重复 Skill 描述）',
    exitKnowledge: '提炼知识与去重 (knowledge)',
    exitRepair: '修环境或实现 (repair)',
    exitCapability: '能力启停与调整 (capability)',
    exitRecover: '恢复观察与重跑 (recover)',
    earlierHalf: '较早一半',
    recentHalf: '较近一半',
    allHostsOption: '全部宿主',
    targetCodesPlaceholder: '目标错误码（可选）',
    recordBtn: '记录锚点',
    runCompareTitle: '运行对照分析',
    exportCompare: '导出对照报告',
    modeIntervention: '按锚点前后窗口对照',
    modeCohort: '按宿主横向对照',
    modePaired: '单案例成对复跑对照',
    runCompareBtn: '开始对照',
    compareEmpty: '选择优化锚点、双宿主或成对会话后点击「开始对照」，查看 6 组确定性指标变化与混杂变量提示。',
    rulesLabTitle: '声明式诊断规则（trajectory-rules/v1）',
    loadTemplate: '示例模板',
    copyJson: '复制',
    downloadRules: '下载 rules.json',
    dryRunReplay: '试跑回放 (Dry-Run)',
    replayResultsTitle: '回放结果与命中样本',
    rulesGuardNote: '纯声明式校验 · 不篡改原生 Observed 事实',
    rulesEmpty: '编辑左侧 JSON 规则并点击「试跑回放」，即可在不改源码的情况下检验规则在历史会话上的归因提升与误报情况。',
    acceptanceTitle: '任务验收 Eval（切点冻结 · 反幻觉引用校验）',
    preparePacket: '制备冻结证据包',
    copyPromptPacket: '复制评审包 + Prompt',
    importModelJson: '导入模型 Verdict JSON',
    pasteVerdictJson: '粘贴模型返回的 Verdict JSON',
    verifyImportBtn: '校验并保存模型判定',
    acceptanceEmpty: '选择会话并制备冻结证据包，点击左侧证据卡片上的「+ 引用 #seq」直接绑定到右侧判据，或导入模型判定 JSON 执行强制反幻觉校验。',
    copyText: '复制原文',
    close: '关闭',
    readMore: '继续读取下一段',
    shortcutsTitle: '键盘快捷键',
    scTabs: '切换 5 个工作台页签',
    scSearch: '聚焦全局搜索框',
    scNav: '在会话列表中上下切换并加载',
    scRefresh: '刷新当前数据',
    scHelp: '打开快捷键说明',
    scEsc: '关闭弹窗或退出搜索',
    kpiMatched: '匹配会话',
    kpiErrorRate: '工具报错率',
    kpiCacheHit: 'KV 缓存命中率',
    kpiAcceptance: '任务验收通过率',
    kpiInterventions: '优化锚点',
    noSignals: '当前筛选范围内没有工具报错或异常线索。',
    debugInRules: '规则调试',
    viewSession: '查看',
    unclassifiedHint: '条未识别反馈，可点「规则调试」快速编写匹配规则',
    citeSeq: '+ 引用',
    citedSeq: '✓ 已引用',
    noEvidenceSelected: '点击左侧证据卡片绑定 seq',
    submitVerdict: '校验并保存 Verdict',
    argsBtn: '参数',
    resultBtn: '返回',
    foundLabel: '已发现',
    unconfiguredLabel: '未配置',
  },
  en: {
    subtitle: 'Cross-Host Local Workbench',
    tabOverview: 'Overview',
    tabSessions: 'Sessions',
    tabCompare: 'Compare',
    tabRules: 'Rules Lab',
    tabAcceptance: 'Acceptance',
    allProjects: 'All projects',
    days1: 'Last 1d',
    days7: 'Last 7d',
    days30: 'Last 30d',
    daysAll: 'All time',
    searchPlaceholder: 'Search sessions / ID…',
    refresh: 'Refresh',
    hostFilterLabel: 'Hosts:',
    hostDistribution: 'Hosts & Coverage',
    topFailureSignals: 'Top Failure & Anomaly Signals',
    crossHostSessions: 'Cross-Host Sessions',
    listNavHint: 'Keys: j / k navigate sessions, / search',
    selectSessionPrompt: 'Select a session to inspect trajectory & Eval',
    selectSessionDesc: 'Click any session to inspect turns, tool outcomes, cache drops, and lazy-read full payloads.',
    errorsOnly: 'Errors only',
    allCalls: 'All calls',
    collapseAll: 'Collapse turns',
    expandAll: 'Expand turns',
    startAcceptance: 'Acceptance Eval',
    exportRedacted: 'Export Redacted HTML',
    recordInterventionTitle: 'Record Intervention Checkpoint',
    interventionPlaceholder: 'Change title (e.g. Trim duplicated AGENTS.md & Skill instructions)',
    exitKnowledge: 'Distill knowledge & dedupe (knowledge)',
    exitRepair: 'Fix code or environment (repair)',
    exitCapability: 'Toggle / adjust capabilities (capability)',
    exitRecover: 'Observe & rerun safely (recover)',
    earlierHalf: 'Earlier half',
    recentHalf: 'Recent half',
    allHostsOption: 'All hosts',
    targetCodesPlaceholder: 'Target codes (optional)',
    recordBtn: 'Record',
    runCompareTitle: 'Run Cohort Comparison',
    exportCompare: 'Export Compare HTML',
    modeIntervention: 'Before / After Intervention',
    modeCohort: 'Host vs Host Cohort',
    modePaired: 'Paired Replay (1 vs 1)',
    runCompareBtn: 'Compare',
    compareEmpty: 'Choose an intervention, two hosts, or paired sessions and click Compare to view 6 metric families and confounder warnings.',
    rulesLabTitle: 'Declarative Rules (trajectory-rules/v1)',
    loadTemplate: 'Template',
    copyJson: 'Copy',
    downloadRules: 'Download rules.json',
    dryRunReplay: 'Dry-Run Replay',
    replayResultsTitle: 'Replay Results & Sample Hits',
    rulesGuardNote: 'Pure declarative schema · Never mutates Observed facts',
    rulesEmpty: 'Edit JSON rules on the left and run Dry-Run Replay to test coverage and false positives across local sessions.',
    acceptanceTitle: 'Task Acceptance Eval (Frozen Cut · Anti-Hallucination)',
    preparePacket: 'Prepare Frozen Packet',
    copyPromptPacket: 'Copy Packet + Prompt',
    importModelJson: 'Import Model Verdict JSON',
    pasteVerdictJson: 'Paste model Verdict JSON',
    verifyImportBtn: 'Verify & Save Model Verdict',
    acceptanceEmpty: 'Select a session and prepare a frozen packet, click "+ Cite #seq" on evidence rows to bind citations, or import a model Verdict JSON.',
    copyText: 'Copy text',
    close: 'Close',
    readMore: 'Load next chunk',
    shortcutsTitle: 'Keyboard Shortcuts',
    scTabs: 'Switch between the 5 workbench tabs',
    scSearch: 'Focus global search box',
    scNav: 'Step through sessions list',
    scRefresh: 'Refresh current view',
    scHelp: 'Open shortcuts help',
    scEsc: 'Close dialog or blur search',
    kpiMatched: 'Matched Sessions',
    kpiErrorRate: 'Tool Error Rate',
    kpiCacheHit: 'KV Cache Hit Rate',
    kpiAcceptance: 'Acceptance Pass Rate',
    kpiInterventions: 'Interventions',
    noSignals: 'No tool errors or anomaly signals in the selected scope.',
    debugInRules: 'Draft Rule',
    viewSession: 'Open',
    unclassifiedHint: 'unclassified feedback item(s) — click Draft Rule to classify',
    citeSeq: '+ Cite',
    citedSeq: '✓ Cited',
    noEvidenceSelected: 'Click evidence rows on the left to bind seq',
    submitVerdict: 'Verify & Save Verdict',
    argsBtn: 'Args',
    resultBtn: 'Result',
    foundLabel: 'Found',
    unconfiguredLabel: 'Not found',
  },
};

const RULES_TEMPLATE = {
  schema: 'trajectory-rules/v1',
  thresholds: { longCallMs: 30000, cacheDropMinTokens: 8000, overlapMinShare: 0.15, repeatTurnMin: 2 },
  matchers: [
    {
      id: 'project.lock-conflict',
      when: { tool: ['bash', 'Bash', 'pwsh'], exitCode: [1, 9], textRegex: 'lock|busy|in use' },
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

const state = {
  lang: 'zh-CN',
  tab: 'overview',
  selectedHosts: new Set(BOOT.hosts),
  hostCounts: {},
  project: '',
  days: '7',
  query: '',
  sessions: [],
  activeSession: null,
  errorsOnly: false,
  turnsExpanded: true,
  interventions: [],
  lastCompare: null,
  activePacket: null,
  activeCriterionId: null,
  criterionBindings: new Map(), // criterionId -> Set(seq)
  readCursor: null,
  aborts: { overview: null, sessions: null, detail: null },
};

const $ = id => document.getElementById(id);
const t = key => (I18N[state.lang] || I18N['zh-CN'])[key] ?? key;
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

function showToast(message, kind = 'ok') {
  const stack = $('toast-stack');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 3600);
}

async function copyToClipboard(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(okMsg || (state.lang === 'en' ? 'Copied to clipboard' : '已复制到剪贴板'), 'ok');
  } catch {
    showToast(state.lang === 'en' ? 'Clipboard unavailable' : '剪贴板不可用', 'warn');
  }
}

function nextSignal(channel) {
  state.aborts[channel]?.abort();
  const controller = new AbortController();
  state.aborts[channel] = controller;
  return controller.signal;
}

async function apiGet(path, params = {}, signal) {
  const url = new URL(path, window.location.origin);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  const res = await fetch(url, { signal });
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

function downloadFile(filename, content, mime = 'text/html;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function applyLocale() {
  document.documentElement.lang = state.lang;
  $('btn-lang').textContent = state.lang === 'zh-CN' ? 'EN' : '中文';
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.dataset.i18n;
    if (key) el.textContent = t(key);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
    const key = el.dataset.i18nPlaceholder;
    if (key) el.placeholder = t(key);
  });
  $('btn-toggle-errors').textContent = state.errorsOnly ? t('allCalls') : t('errorsOnly');
  $('btn-toggle-turns').textContent = state.turnsExpanded ? t('collapseAll') : t('expandAll');
  renderHostBar();
}

function syncHash() {
  const p = new URLSearchParams();
  p.set('tab', state.tab);
  if (state.days !== '7') p.set('days', state.days);
  if (state.project) p.set('project', state.project);
  if (state.selectedHosts.size < BOOT.hosts.length) p.set('hosts', [...state.selectedHosts].join(','));
  if (state.activeSession) {
    p.set('host', state.activeSession.host);
    p.set('id', state.activeSession.id);
  }
  const next = '#' + p.toString();
  if (window.location.hash !== next) history.replaceState(null, '', next);
}

function restoreFromHash() {
  const raw = window.location.hash.replace(/^#/, '');
  if (!raw) return null;
  const p = new URLSearchParams(raw);
  const tab = p.get('tab');
  if (tab && ['overview', 'sessions', 'compare', 'rules', 'acceptance'].includes(tab)) state.tab = tab;
  if (p.get('days')) { state.days = p.get('days'); $('filter-days').value = state.days; }
  if (p.get('project')) state.project = p.get('project');
  if (p.get('hosts')) {
    const list = p.get('hosts').split(',').filter(h => BOOT.hosts.includes(h));
    if (list.length) state.selectedHosts = new Set(list);
  }
  return p.get('host') && p.get('id') ? { host: p.get('host'), id: p.get('id') } : null;
}

function filterParams() {
  return {
    hosts: [...state.selectedHosts].join(','),
    project: state.project,
    days: state.days,
    q: state.query,
  };
}

function renderHostBar() {
  const bar = $('host-bar');
  bar.innerHTML = `<span class="muted">${esc(t('hostFilterLabel'))}</span>` + BOOT.hosts.map(host => {
    const cnt = state.hostCounts[host];
    return `<button class="chip ${state.selectedHosts.has(host) ? 'active' : ''}" data-host="${esc(host)}" aria-pressed="${state.selectedHosts.has(host)}">${esc(host)}${cnt != null ? ` <span class="count">${cnt}</span>` : ''}</button>`;
  }).join('');
  bar.querySelectorAll('.chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const h = btn.dataset.host;
      if (state.selectedHosts.has(h) && state.selectedHosts.size > 1) state.selectedHosts.delete(h);
      else state.selectedHosts.add(h);
      renderHostBar();
      syncHash();
      refreshAll();
    });
  });
}

function switchTab(tab, updateUrl = true) {
  state.tab = tab;
  document.querySelectorAll('.tab').forEach(el => {
    const on = el.dataset.tab === tab;
    el.classList.toggle('active', on);
    el.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.panel').forEach(el => el.classList.toggle('active', el.id === `tab-${tab}`));
  if (updateUrl) syncHash();
}

function draftRuleForSignal({ tool, evidence, exitCode }) {
  const safePattern = String(evidence || '')
    .split(/\r?\n/)[0]
    .trim()
    .slice(0, 64)
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&') || 'error pattern';
  const draft = {
    schema: 'trajectory-rules/v1',
    thresholds: { longCallMs: 30000, cacheDropMinTokens: 8000, overlapMinShare: 0.15, repeatTurnMin: 2 },
    matchers: [{
      id: `custom.${String(tool || 'tool').toLowerCase().replace(/[^a-z0-9_-]/g, '_')}`,
      when: {
        ...(tool ? { tool: [tool] } : {}),
        ...(Number.isInteger(exitCode) ? { exitCode: [exitCode] } : {}),
        textRegex: safePattern,
      },
      classify: { code: 'CUSTOM_MATCHED_ERROR', focus: 'recovery', layer: 'program', label: `Custom ${tool || 'tool'} rule` },
    }],
    signals: [{
      id: 'C-R1',
      when: { code: ['CUSTOM_MATCHED_ERROR'], minTurns: 1 },
      direction: 'repair',
      label: 'Investigate custom matched pattern',
      summary: 'Matched custom project rule.',
      factors: ['Verify command arguments and runtime environment'],
    }],
    suppressions: [],
  };
  $('rules-editor').value = JSON.stringify(draft, null, 2);
  validateRulesEditorSyntax();
  switchTab('rules');
  showToast(state.lang === 'en' ? 'Loaded draft rule into Rules Lab' : '已在规则实验室生成草稿规则', 'ok');
}

async function loadOverview() {
  try {
    const data = await apiGet('/api/overview', filterParams(), nextSignal('overview'));
    const tot = data.totals;
    for (const [h, info] of Object.entries(data.byHost || {})) state.hostCounts[h] = info.discovered;
    renderHostBar();

    // Update project dropdown while preserving current selection
    const projSel = $('filter-project');
    const prevProj = state.project;
    projSel.innerHTML = `<option value="">${esc(t('allProjects'))}</option>` +
      (data.projects || []).map(p => `<option value="${esc(p.key)}">${esc(p.name)}</option>`).join('');
    if (prevProj && [...projSel.options].some(o => o.value === prevProj)) projSel.value = prevProj;

    $('overview-scope').textContent = `${tot.discovered} total · ${tot.matched} matched · ${tot.sampled} sampled`;
    $('overview-rules-meta').textContent = `rules: ${data.ruleSources?.length ? data.ruleSources.join(', ') : 'builtin'} · unclassified: ${data.unclassifiedCount}`;

    $('overview-kpis').innerHTML = [
      { label: t('kpiMatched'), value: tot.matched, hint: `total ${tot.discovered} · sampled ${tot.sampled}` },
      { label: t('kpiErrorRate'), value: fmtPct(tot.toolErrorRate), hint: `${tot.toolErrors} / ${tot.toolCalls} calls` },
      { label: t('kpiCacheHit'), value: fmtPct(tot.cacheHitRate), hint: tot.cacheHitRate == null ? '—' : 'recorded requests' },
      { label: t('kpiAcceptance'), value: fmtPct(tot.acceptancePassRate), hint: `${tot.verdictsRecorded} judged` },
      { label: t('kpiInterventions'), value: tot.interventions, hint: 'Before / After' },
    ].map(k => `<div class="kpi"><div class="label">${esc(k.label)}</div><div class="value">${esc(k.value)}</div><div class="hint">${esc(k.hint)}</div></div>`).join('');

    $('overview-hosts').innerHTML = Object.values(data.byHost).map(h => `
      <button class="host-card" data-drill-host="${esc(h.host)}">
        <div class="name"><span>${esc(h.host)}</span><span class="badge ${h.exists ? 'good' : ''}">${esc(h.exists ? t('foundLabel') : t('unconfiguredLabel'))}</span></div>
        <div class="nums">Sessions: ${h.discovered} (sampled ${h.loaded})</div>
        <div class="nums">Turns: ${h.turns} · Calls: ${h.toolCalls} · Errors: ${h.toolErrors}</div>
      </button>`).join('');
    $('overview-hosts').querySelectorAll('[data-drill-host]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.selectedHosts = new Set([btn.dataset.drillHost]);
        renderHostBar();
        switchTab('sessions');
        refreshAll();
      });
    });

    const sigBox = $('overview-signals');
    const unclHtml = data.unclassifiedSamples?.length
      ? `<div class="warn-banner" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <span>${data.unclassifiedCount} ${esc(t('unclassifiedHint'))}</span>
          <button class="btn btn-xs" id="btn-draft-unclassified">${esc(t('debugInRules'))}</button>
        </div>`
      : '';

    if (!data.topSignals.length) {
      sigBox.innerHTML = unclHtml + `<p class="empty">${esc(t('noSignals'))}</p>`;
    } else {
      sigBox.innerHTML = unclHtml + `<table><thead><tr><th>Code</th><th>Tool</th><th>Count</th><th>Action</th></tr></thead><tbody>` +
        data.topSignals.map((g, idx) => `<tr>
          <td><code>${esc(g.code)}</code>${g.customRule ? ` <span class="badge">custom:${esc(g.customRule.id)}</span>` : ''}<div class="muted">${esc(g.label)}</div></td>
          <td><code>${esc(g.tool)}</code></td>
          <td>${g.count} / ${g.turns}t</td>
          <td>
            <div class="actions">
              ${g.sampleSessions?.[0] ? `<button class="btn btn-xs" data-open-sig-host="${esc(g.sampleSessions[0].host)}" data-open-sig-id="${esc(g.sampleSessions[0].id)}">${esc(t('viewSession'))}</button>` : ''}
              <button class="btn btn-xs" data-draft-sig="${idx}">${esc(t('debugInRules'))}</button>
            </div>
          </td>
        </tr>`).join('') + '</tbody></table>';

      sigBox.querySelectorAll('[data-open-sig-host]').forEach(btn => {
        btn.addEventListener('click', () => {
          switchTab('sessions');
          openSessionDetail(btn.dataset.openSigHost, btn.dataset.openSigId);
        });
      });
      sigBox.querySelectorAll('[data-draft-sig]').forEach(btn => {
        btn.addEventListener('click', () => {
          const g = data.topSignals[Number(btn.dataset.draftSig)];
          if (g) draftRuleForSignal({ tool: g.tool, evidence: g.sampleEvidence });
        });
      });
    }
    const unclBtn = $('btn-draft-unclassified');
    if (unclBtn && data.unclassifiedSamples?.[0]) {
      unclBtn.addEventListener('click', () => draftRuleForSignal(data.unclassifiedSamples[0]));
    }
  } catch (error) {
    if (error.name !== 'AbortError') showToast(error.message, 'err');
  }
}

async function loadSessions() {
  try {
    const data = await apiGet('/api/sessions', { ...filterParams(), limit: 100 }, nextSignal('sessions'));
    state.sessions = data.sessions || [];
    $('session-count').textContent = `${state.sessions.length} / ${data.totalMatched}`;
    const list = $('session-list');
    if (!state.sessions.length) {
      list.innerHTML = '<p class="empty">No matching sessions.</p>';
    } else {
      list.innerHTML = state.sessions.map(s => {
        const sel = state.activeSession?.host === s.host && state.activeSession?.id === s.id;
        return `<button class="session-item ${sel ? 'selected' : ''}" role="option" aria-selected="${sel}" data-host="${esc(s.host)}" data-id="${esc(s.id)}">
          <div class="row1"><span class="badge">${esc(s.host)}</span><span>${esc(fmtTime(s.updatedAt))}</span></div>
          <div class="title">${esc(s.title || s.id)}</div>
          <div class="row1"><span>${esc(s.projectName || '—')}</span><code>${esc(s.id.slice(0, 14))}</code></div>
        </button>`;
      }).join('');
      list.querySelectorAll('.session-item').forEach(btn => {
        btn.addEventListener('click', () => openSessionDetail(btn.dataset.host, btn.dataset.id));
      });
    }

    const optsHtml = state.sessions.length
      ? state.sessions.map(s => `<option value="${esc(s.host)}::${esc(s.id)}">[${esc(s.host)}] ${esc((s.title || s.id).slice(0, 56))}</option>`).join('')
      : '<option value="">No sessions</option>';
    for (const selId of ['accept-session-select', 'compare-session-a', 'compare-session-b']) {
      const sel = $(selId);
      if (!sel) continue;
      const prev = sel.value;
      sel.innerHTML = optsHtml;
      if (prev && [...sel.options].some(o => o.value === prev)) sel.value = prev;
      else if (selId === 'compare-session-b' && state.sessions.length > 1) sel.selectedIndex = 1;
    }
  } catch (error) {
    if (error.name !== 'AbortError') showToast(error.message, 'err');
  }
}

function renderActiveSessionDetail() {
  const data = state.activeSession;
  if (!data) return;
  const sum = data.summary;
  $('detail-title').textContent = sum.title || data.id;
  $('detail-meta').textContent = `${data.host} · ${data.id} · ${sum.projectKey || '—'}`;

  const strip = $('detail-strip');
  strip.hidden = false;
  strip.innerHTML = [
    `<span class="badge">Turns: ${sum.turns}</span>`,
    `<span class="badge">Calls: ${sum.toolCalls ?? 0}</span>`,
    `<span class="badge ${(sum.toolErrors ?? 0) > 0 ? 'bad' : 'good'}">Errors: ${sum.toolErrors ?? 0}</span>`,
    `<span class="badge">Cache Hit: ${esc(fmtPct(sum.cacheHitRate))}</span>`,
    data.cacheCompaction?.drops?.length ? `<span class="badge warn">Cache Drops: ${data.cacheCompaction.drops.length}</span>` : '',
    data.verdict ? `<span class="badge good">Verdict: ${esc(data.verdict.reviewer)} (${esc(fmtPct(data.verdict.overall?.judgedCoverage))})</span>` : '',
  ].filter(Boolean).join('');

  $('btn-toggle-errors').classList.toggle('active-toggle', state.errorsOnly);
  $('btn-toggle-errors').textContent = state.errorsOnly ? t('allCalls') : `${t('errorsOnly')} (${sum.toolErrors ?? 0})`;
  $('btn-toggle-turns').textContent = state.turnsExpanded ? t('collapseAll') : t('expandAll');

  const turnsHtml = (data.session.turns || []).map(turn => {
    const prompt = turn.prompts?.[0]?.text || '';
    const allCalls = (turn.steps || []).flatMap(st => st.calls || []);
    const calls = state.errorsOnly ? allCalls.filter(c => c.status === 'error' || c.status === 'unknown') : allCalls;
    if (state.errorsOnly && !calls.length) return '';
    const errCount = allCalls.filter(c => c.status === 'error').length;

    const callsHtml = calls.map(c => {
      const errPreview = c.status === 'error'
        ? (c.error?.message || c.result?.text || '').split(/\r?\n/).find(l => l.trim()) || ''
        : '';
      return `<div class="call-row">
        <div class="call-main">
          <div>
            <code>${esc(c.nativeName || c.name)}</code>
            <span class="badge ${c.status === 'error' ? 'bad' : c.status === 'returned' ? 'good' : 'warn'}">${esc(c.status)}</span>
            ${c.error?.code ? `<code>${esc(c.error.code)}</code>` : ''}
            ${c.attribution?.exitCode != null ? `<span class="badge">exit=${c.attribution.exitCode}</span>` : ''}
            ${c.target ? `<span class="muted">${esc(c.target)}</span>` : ''}
          </div>
          <div class="actions">
            ${Number.isInteger(c.seq) ? `<button class="btn btn-xs" data-read-seq="${c.seq}">${esc(t('argsBtn'))} #${c.seq}</button>` : ''}
            ${Number.isInteger(c.resultSeq) ? `<button class="btn btn-xs" data-read-seq="${c.resultSeq}">${esc(t('resultBtn'))} #${c.resultSeq}</button>` : ''}
          </div>
        </div>
        ${errPreview ? `<div class="call-error-preview">${esc(errPreview.slice(0, 200))}</div>` : ''}
      </div>`;
    }).join('');

    return `<details class="turn-card" ${state.turnsExpanded ? 'open' : ''}>
      <summary>
        <span><strong>Turn ${turn.number}</strong> <span class="muted">${allCalls.length} calls${errCount ? ` · ${errCount} errors` : ''}</span></span>
        <span class="muted">${esc(prompt.slice(0, 60))}${prompt.length > 60 ? '…' : ''}</span>
      </summary>
      ${prompt ? `<div class="prompt-box">${esc(prompt.slice(0, 400))}${prompt.length > 400 ? '…' : ''}</div>` : ''}
      ${callsHtml}
    </details>`;
  }).filter(Boolean).join('');

  $('detail-body').innerHTML = turnsHtml || `<p class="empty">${state.errorsOnly ? 'No errors in this session.' : 'No turns recorded.'}</p>`;
  $('detail-body').querySelectorAll('[data-read-seq]').forEach(btn => {
    btn.addEventListener('click', () => openLazyRead(data.host, data.id, Number(btn.dataset.readSeq), 0));
  });
}

async function openSessionDetail(host, id) {
  $('detail-title').textContent = 'Loading…';
  $('detail-meta').textContent = `${host} · ${id}`;
  $('detail-body').innerHTML = '<p class="muted">Reading session trajectory…</p>';
  try {
    const data = await apiGet('/api/session', { host, id }, nextSignal('detail'));
    state.activeSession = data;
    for (const btnId of ['btn-export-session', 'btn-to-acceptance', 'btn-toggle-errors', 'btn-toggle-turns']) {
      $(btnId).disabled = false;
    }
    renderActiveSessionDetail();
    syncHash();
    document.querySelectorAll('.session-item').forEach(el => {
      const sel = el.dataset.host === host && el.dataset.id === id;
      el.classList.toggle('selected', sel);
      el.setAttribute('aria-selected', String(sel));
      if (sel) el.scrollIntoView({ block: 'nearest' });
    });
  } catch (error) {
    if (error.name !== 'AbortError') $('detail-body').innerHTML = `<div class="err-banner">${esc(error.message)}</div>`;
  }
}

async function openLazyRead(host, id, seq, offset = 0) {
  const dlg = $('read-dialog');
  const data = await apiGet('/api/session/read', { host, id, seq, offset, limit: 8192 });
  const loadedChars = Math.min(data.totalChars, offset + data.text.length);
  state.readCursor = { host, id, seq, nextOffset: offset + data.text.length };
  $('read-dialog-title').textContent = `seq #${data.seq} · ${data.kind}${data.tool ? ' · ' + data.tool : ''}`;
  $('read-dialog-body').textContent = offset === 0 ? data.text : $('read-dialog-body').textContent + data.text;
  $('read-dialog-meta').textContent = `${loadedChars} / ${data.totalChars} chars`;
  const pct = data.totalChars > 0 ? Math.min(100, Math.round((loadedChars / data.totalChars) * 100)) : 100;
  $('read-dialog-progress').style.width = `${pct}%`;
  $('read-dialog-more').hidden = !data.hasMore;
  if (!dlg.open) dlg.showModal();
}

function updateCompareModeControls() {
  const mode = $('compare-mode').value;
  $('compare-controls-intervention').hidden = mode !== 'intervention';
  $('compare-controls-cohort').hidden = mode !== 'cohort';
  $('compare-controls-paired').hidden = mode !== 'paired';
}

async function loadInterventions() {
  const data = await apiGet('/api/interventions');
  state.interventions = data.interventions || [];
  $('compare-intervention').innerHTML = state.interventions.length
    ? state.interventions.map(i => `<option value="${esc(i.id)}">${esc(i.title)} (${esc(fmtTime(i.at))})</option>`).join('')
    : '<option value="">No intervention recorded</option>';
  $('intervention-list').innerHTML = state.interventions.length
    ? state.interventions.map(i => `<div class="mini-item">
        <div>
          <strong>${esc(i.title)}</strong> <span class="badge">${esc(i.exitType)}</span>
          <div class="muted">${esc(fmtTime(i.at))} · ${esc(i.scope?.host || 'all hosts')} · <code>${esc(i.id)}</code></div>
        </div>
        <button class="btn btn-xs" data-use-intv="${esc(i.id)}">${esc(t('runCompareBtn'))}</button>
      </div>`).join('')
    : '<p class="empty">No intervention checkpoints yet.</p>';
  $('intervention-list').querySelectorAll('[data-use-intv]').forEach(btn => {
    btn.addEventListener('click', () => {
      $('compare-mode').value = 'intervention';
      updateCompareModeControls();
      $('compare-intervention').value = btn.dataset.useIntv;
      runCompare();
    });
  });
}

function renderMetricDeltaBars(m) {
  if (!Number.isFinite(m.before) || !Number.isFinite(m.after)) return '<span class="muted">—</span>';
  const maxVal = Math.max(Math.abs(m.before), Math.abs(m.after), 1e-9);
  const wA = Math.max(4, Math.round((Math.abs(m.before) / maxVal) * 100));
  const wB = Math.max(4, Math.round((Math.abs(m.after) / maxVal) * 100));
  return `<div class="delta-bars" title="Before vs After">
    <div class="delta-bar"><i style="width:${wA}%"></i></div>
    <div class="delta-bar after ${esc(m.status)}"><i style="width:${wB}%"></i></div>
  </div>`;
}

function formatWarningText(w, data) {
  if (state.lang !== 'en') return w.message;
  if (w.code === 'SMALL_SAMPLE') return `Small sample size (Before=${data.cohortA.sessions}, After=${data.cohortB.sessions}; recommend >= 5 sessions per cohort).`;
  if (w.code === 'SMALL_TURN_SAMPLE') return `Low turn count (Before=${data.cohortA.turns}, After=${data.cohortB.turns} turns).`;
  if (w.code === 'MODEL_SHIFT') return `Dominant model shifted (${data.cohortA.models?.[0]?.name || '?'} -> ${data.cohortB.models?.[0]?.name || '?'}); metric deltas may reflect model differences.`;
  if (w.code === 'OCCUPANCY_SHIFT') return 'Median context window occupancy shifted by >= 15 percentage points between cohorts.';
  if (w.code === 'HOST_MISMATCH') return `Cohorts span different hosts ([${data.cohortA.hosts.join(', ')}] vs [${data.cohortB.hosts.join(', ')}]); telemetry coverage may differ.`;
  return w.message;
}

async function runCompare() {
  const mode = $('compare-mode').value;
  const params = { mode };
  if (mode === 'intervention') {
    params.interventionId = $('compare-intervention').value;
    params.windowDays = $('compare-window').value;
  } else if (mode === 'cohort') {
    params.hostA = $('compare-host-a').value;
    params.hostB = $('compare-host-b').value;
  } else if (mode === 'paired') {
    const [hostA, idA] = ($('compare-session-a').value || '').split('::');
    const [hostB, idB] = ($('compare-session-b').value || '').split('::');
    params.hostA = hostA; params.idA = idA; params.hostB = hostB; params.idB = idB;
  }
  try {
    const data = await apiGet('/api/compare', params);
    state.lastCompare = data;
    $('btn-export-compare').disabled = false;
    const warnings = (data.comparabilityWarnings || []).map(w =>
      `<div class="warn-banner"><strong>${esc(w.code)}</strong> — ${esc(formatWarningText(w, data))}</div>`,
    ).join('') || '<div class="ok-banner">No comparability confounders detected.</div>';

    const rows = [];
    for (const [family, group] of Object.entries(data.metrics || {})) {
      for (const [key, m] of Object.entries(group)) {
        const arrow = m.delta == null ? '' : m.delta < -1e-9 ? '▼ ' : m.delta > 1e-9 ? '▲ ' : '= ';
        rows.push(`<tr>
          <td>${esc(family)}</td><td><code>${esc(key)}</code></td>
          <td>${esc(fmtNum(m.before, m.unit))} <span class="muted">(n=${m.beforeN})</span></td>
          <td>${esc(fmtNum(m.after, m.unit))} <span class="muted">(n=${m.afterN})</span></td>
          <td>${renderMetricDeltaBars(m)}</td>
          <td class="st-${esc(m.status)}">${arrow}${esc(m.status)}</td>
        </tr>`);
      }
    }
    const sigRows = (data.signalDiff || []).slice(0, 15).map(s => `<tr>
      <td><code>${esc(s.code)}</code>${s.focused ? ' <span class="badge">focus</span>' : ''}</td>
      <td>${s.beforeCount}</td><td>${s.afterCount}</td><td class="st-${esc(s.status)}">${esc(s.status)}</td>
    </tr>`).join('');

    $('compare-output').innerHTML = `
      <p class="muted">${esc(data.cohortA.label)} (${data.cohortA.sessions}s / ${data.cohortA.turns}t) → ${esc(data.cohortB.label)} (${data.cohortB.sessions}s / ${data.cohortB.turns}t)</p>
      ${warnings}
      <table><thead><tr><th>Family</th><th>Metric</th><th>Before</th><th>After</th><th>Visual</th><th>Status</th></tr></thead><tbody>${rows.join('')}</tbody></table>
      <h3 style="margin:12px 0 6px;font-size:13px;">Signal Diff</h3>
      <table><thead><tr><th>Code</th><th>Before</th><th>After</th><th>Status</th></tr></thead><tbody>${sigRows || '<tr><td colspan="4">No signals recorded.</td></tr>'}</tbody></table>`;
  } catch (error) {
    $('compare-output').innerHTML = `<div class="err-banner">${esc(error.message)}</div>`;
  }
}

function validateRulesEditorSyntax() {
  const pill = $('rules-syntax-pill');
  try {
    JSON.parse($('rules-editor').value);
    pill.textContent = 'JSON OK';
    pill.className = 'badge good';
    return true;
  } catch (error) {
    pill.textContent = `JSON Error: ${error.message.slice(0, 32)}`;
    pill.className = 'badge bad';
    return false;
  }
}

async function loadRules() {
  const data = await apiGet('/api/rules');
  $('rules-active-info').textContent = data.files.length
    ? `Loaded: ${data.files.map(f => `${f.source}(${f.file})`).join(', ')}`
    : 'No custom rule files loaded (place rules at .trajectory-tree/rules.json or test below).';
  if (!$('rules-editor').value.trim()) {
    $('rules-editor').value = JSON.stringify(RULES_TEMPLATE, null, 2);
  }
  validateRulesEditorSyntax();
}

async function replayCustomRules() {
  const out = $('rules-replay-output');
  if (!validateRulesEditorSyntax()) {
    out.innerHTML = '<div class="err-banner">Fix JSON syntax errors before replaying.</div>';
    return;
  }
  try {
    const rulePack = JSON.parse($('rules-editor').value);
    const data = await apiPost('/api/rules/replay', { rulePack, hosts: [...state.selectedHosts].join(','), project: state.project });
    const hits = (data.sampleHits || []).map(h => `<tr>
      <td><code>${esc(h.tool)}</code></td><td><code>${esc(h.originalCode)}</code> → <code>${esc(h.matchedCode)}</code></td>
      <td>${esc(h.label)}</td><td class="muted">${esc(h.evidence)}</td>
    </tr>`).join('');
    out.innerHTML = `
      <div class="ok-banner">Sampled ${data.sampledSessions} sessions (${data.entries} findings) · Unclassified ${data.before.unclassified} → ${data.after.unclassified} · Matched +${data.newlyMatchedCount} · Suppressed ${data.suppressedCount} · New leads ${data.newSignals.length}</div>
      <table><thead><tr><th>Tool</th><th>Classification</th><th>Label</th><th>Excerpt</th></tr></thead><tbody>${hits || '<tr><td colspan="4">No new matches in sampled sessions.</td></tr>'}</tbody></table>`;
    showToast(`Dry-run complete: +${data.newlyMatchedCount} matched`, 'ok');
  } catch (error) {
    out.innerHTML = `<div class="err-banner">${esc(error.message)}</div>`;
  }
}

function renderCriterionSeqPills(cid) {
  const container = document.querySelector(`.criterion-card[data-cid="${CSS.escape(cid)}"] .seq-pills`);
  if (!container) return;
  const seqs = [...(state.criterionBindings.get(cid) || [])].sort((a, b) => a - b);
  if (!seqs.length) {
    container.innerHTML = `<span class="muted">${esc(t('noEvidenceSelected'))}</span>`;
  } else {
    container.innerHTML = seqs.map(seq =>
      `<span class="seq-pill">#${seq}<button type="button" data-rm-cid="${esc(cid)}" data-rm-seq="${seq}" aria-label="Remove seq ${seq}">×</button></span>`,
    ).join('');
    container.querySelectorAll('[data-rm-seq]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        toggleSeqBinding(btn.dataset.rmCid, Number(btn.dataset.rmSeq));
      });
    });
  }
  updateEvidenceCiteButtons();
}

function updateEvidenceCiteButtons() {
  const activeSet = state.criterionBindings.get(state.activeCriterionId) || new Set();
  document.querySelectorAll('.evidence-row').forEach(row => {
    const seq = Number(row.dataset.seq);
    const cited = activeSet.has(seq);
    row.classList.toggle('cited', cited);
    const btn = row.querySelector('[data-cite-seq]');
    if (btn) {
      btn.textContent = cited ? `${t('citedSeq')} #${seq}` : `${t('citeSeq')} #${seq}`;
      btn.classList.toggle('active-toggle', cited);
    }
  });
}

function toggleSeqBinding(cid, seq) {
  if (!cid) return;
  if (!state.criterionBindings.has(cid)) state.criterionBindings.set(cid, new Set());
  const set = state.criterionBindings.get(cid);
  if (set.has(seq)) set.delete(seq);
  else set.add(seq);
  renderCriterionSeqPills(cid);
}

function setActiveCriterion(cid) {
  state.activeCriterionId = cid;
  document.querySelectorAll('.criterion-card').forEach(card => {
    card.classList.toggle('active-criterion', card.dataset.cid === cid);
  });
  updateEvidenceCiteButtons();
}

async function prepareAcceptance() {
  const val = $('accept-session-select').value;
  if (!val) return;
  const [host, id] = val.split('::');
  const box = $('acceptance-workspace');
  box.innerHTML = '<p class="muted">Preparing frozen cut packet…</p>';
  try {
    const { packet } = await apiPost('/api/acceptance/prepare', { host, id });
    state.activePacket = packet;
    state.criterionBindings = new Map(packet.criteria.map(c => [c.id, new Set()]));
    state.activeCriterionId = packet.criteria[0]?.id ?? null;
    $('btn-copy-packet-prompt').disabled = false;
    $('btn-toggle-json-import').disabled = false;

    const statesFor = method => ({
      acceptance: ['met', 'not_met', 'unknown'],
      recovery: ['recovered', 'partial', 'blocked', 'unknown'],
    }[method] || ['met', 'not_met', 'unknown']);

    const evHtml = packet.evidence.map(e => `<div class="evidence-row" data-seq="${e.seq}">
      <div class="evidence-head">
        <div><strong>seq #${e.seq}</strong> <span class="badge">${esc(e.kind)}</span>${e.tool ? ` <code>${esc(e.tool)}</code>` : ''}${e.status ? ` <span class="badge ${e.status === 'error' ? 'bad' : 'good'}">${esc(e.status)}</span>` : ''}</div>
        <button type="button" class="btn btn-xs" data-cite-seq="${e.seq}">${esc(t('citeSeq'))} #${e.seq}</button>
      </div>
      <div class="muted" style="white-space:pre-wrap;margin-top:4px;">${esc((e.text || e.arguments || '').slice(0, 260))}</div>
    </div>`).join('');

    const critHtml = packet.criteria.map((c, idx) => `<div class="criterion-card ${idx === 0 ? 'active-criterion' : ''}" data-cid="${esc(c.id)}">
      <div class="evidence-head">
        <div><strong>${esc(c.id)}</strong> <span class="badge">${esc(c.method)}</span></div>
        <select data-field="status">${statesFor(c.method).map(s => `<option value="${s}">${s}</option>`).join('')}</select>
      </div>
      <p style="margin:6px 0;">${esc(c.question)}</p>
      <div class="seq-pills"></div>
      <div class="form-grid" style="margin-bottom:0;">
        <input data-field="reason" placeholder="Reason / evidence summary (required)" />
        <input data-field="missing" placeholder="Missing evidence (required when status = unknown)" />
      </div>
    </div>`).join('');

    box.innerHTML = `
      <div class="muted" style="margin-top:8px;">Packet ID: <code>${esc(packet.packetId.slice(0, 20))}…</code> · Cut: <code>${packet.source.cut}</code> · Evidence: ${packet.evidence.length}</div>
      <div class="accept-grid">
        <div><h3 style="margin:0 0 8px;font-size:13px;">Frozen Evidence (click to bind to active criterion)</h3>${evHtml || '<p class="empty">No extracted evidence</p>'}</div>
        <div>
          <h3 style="margin:0 0 8px;font-size:13px;">Criteria Assessment</h3>
          ${critHtml}
          <button id="btn-submit-verdict" class="btn primary">${esc(t('submitVerdict'))}</button>
          <div id="accept-result" style="margin-top:10px;"></div>
        </div>
      </div>`;

    box.querySelectorAll('.criterion-card').forEach(card => {
      card.addEventListener('click', () => setActiveCriterion(card.dataset.cid));
      const statusSel = card.querySelector('[data-field="status"]');
      const missingInp = card.querySelector('[data-field="missing"]');
      statusSel.addEventListener('change', () => {
        missingInp.classList.toggle('req-highlight', statusSel.value === 'unknown');
      });
      renderCriterionSeqPills(card.dataset.cid);
    });
    box.querySelectorAll('[data-cite-seq]').forEach(btn => {
      btn.addEventListener('click', () => toggleSeqBinding(state.activeCriterionId, Number(btn.dataset.citeSeq)));
    });
    $('btn-submit-verdict').addEventListener('click', submitManualVerdict);
  } catch (error) {
    box.innerHTML = `<div class="err-banner">${esc(error.message)}</div>`;
  }
}

async function verifyAndSaveAssessment(assessment, reviewer = 'human', model = null) {
  const out = $('accept-result') || $('acceptance-workspace');
  try {
    const { record } = await apiPost('/api/acceptance/verify', {
      packet: state.activePacket,
      assessment,
      reviewer,
      model,
    });
    out.innerHTML = `<div class="ok-banner">Verified & saved (${esc(record.reviewer)}) · coverage ${fmtPct(record.overall.judgedCoverage)} · known=${record.overall.known}/${record.overall.total}</div>`;
    showToast('Verdict verified & saved', 'ok');
    loadOverview();
  } catch (error) {
    out.innerHTML = `<div class="err-banner">Validation blocked: ${esc(error.message)}</div>`;
    showToast(error.message, 'err');
  }
}

async function submitManualVerdict() {
  const verdicts = [...document.querySelectorAll('.criterion-card')].map(card => {
    const cid = card.dataset.cid;
    const evidence = [...(state.criterionBindings.get(cid) || [])].sort((a, b) => a - b);
    const status = card.querySelector('[data-field="status"]').value;
    const reason = card.querySelector('[data-field="reason"]').value.trim();
    const missing = card.querySelector('[data-field="missing"]').value.trim();
    return { criterion: cid, status, evidence, reason, ...(status === 'unknown' ? { missing } : {}) };
  });
  await verifyAndSaveAssessment({ packetId: state.activePacket.packetId, verdicts }, 'human', null);
}

function stepSessionSelection(delta) {
  if (!state.sessions.length) return;
  const idx = state.activeSession
    ? state.sessions.findIndex(s => s.host === state.activeSession.host && s.id === state.activeSession.id)
    : -1;
  const nextIdx = Math.max(0, Math.min(state.sessions.length - 1, idx + delta));
  const target = state.sessions[nextIdx];
  if (target) openSessionDetail(target.host, target.id);
}

let searchDebounce;
async function refreshAll() {
  await Promise.all([loadOverview(), loadSessions(), loadInterventions(), loadRules()]);
}

function wireEvents() {
  document.querySelectorAll('.tab').forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  $('filter-project').addEventListener('change', e => { state.project = e.target.value; syncHash(); refreshAll(); });
  $('filter-days').addEventListener('change', e => { state.days = e.target.value; syncHash(); refreshAll(); });
  $('filter-query').addEventListener('input', e => {
    state.query = e.target.value;
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => loadSessions(), 180);
  });
  $('btn-refresh').addEventListener('click', () => { refreshAll(); showToast(state.lang === 'en' ? 'Refreshed' : '已刷新', 'ok'); });

  $('btn-lang').addEventListener('click', () => {
    state.lang = state.lang === 'zh-CN' ? 'en' : 'zh-CN';
    try { localStorage.setItem('tt.workbench.lang', state.lang); } catch {}
    applyLocale();
    loadOverview();
    renderActiveSessionDetail();
  });

  $('btn-theme').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('tt.workbench.theme', next); } catch {}
  });

  $('btn-shortcuts').addEventListener('click', () => $('shortcuts-dialog').showModal());
  $('shortcuts-close').addEventListener('click', () => $('shortcuts-dialog').close());

  $('btn-toggle-errors').addEventListener('click', () => {
    state.errorsOnly = !state.errorsOnly;
    renderActiveSessionDetail();
  });
  $('btn-toggle-turns').addEventListener('click', () => {
    state.turnsExpanded = !state.turnsExpanded;
    renderActiveSessionDetail();
  });

  $('btn-to-acceptance').addEventListener('click', () => {
    if (!state.activeSession) return;
    $('accept-session-select').value = `${state.activeSession.host}::${state.activeSession.id}`;
    switchTab('acceptance');
    prepareAcceptance();
  });

  $('btn-export-session').addEventListener('click', async () => {
    if (!state.activeSession) return;
    try {
      const data = await apiPost('/api/export-redacted', { kind: 'session', host: state.activeSession.host, id: state.activeSession.id, redact: true });
      downloadFile(`trajectory-${state.activeSession.host}-${state.activeSession.id.slice(0, 12)}.html`, data.html);
      showToast(`Exported (redacted ${data.stats.workspacePaths + data.stats.homePaths} paths, ${data.stats.secrets} secrets, ${data.stats.emails} emails)`, 'ok');
    } catch (error) {
      showToast(error.message, 'err');
    }
  });

  $('btn-export-compare').addEventListener('click', async () => {
    if (!state.lastCompare) return;
    try {
      const data = await apiPost('/api/export-redacted', { kind: 'compare', data: state.lastCompare, redact: true });
      downloadFile('trajectory-compare-report.html', data.html);
      showToast('Comparison report exported', 'ok');
    } catch (error) {
      showToast(error.message, 'err');
    }
  });

  $('intervention-form').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      const fd = new FormData(e.target);
      const codes = String(fd.get('codes') || '').split(',').map(v => v.trim()).filter(Boolean);
      await apiPost('/api/interventions', {
        title: fd.get('title'),
        exitType: fd.get('exitType'),
        scope: { project: BOOT.projectRoot, ...(fd.get('host') ? { host: fd.get('host') } : {}) },
        ...(codes.length ? { linkedDiagnosis: { codes } } : {}),
      });
      e.target.reset();
      showToast(state.lang === 'en' ? 'Intervention recorded' : '已记录优化锚点', 'ok');
      await Promise.all([loadInterventions(), loadOverview()]);
    } catch (error) {
      showToast(error.message, 'err');
    }
  });

  $('compare-mode').addEventListener('change', updateCompareModeControls);
  $('btn-run-compare').addEventListener('click', runCompare);

  $('rules-editor').addEventListener('input', validateRulesEditorSyntax);
  $('btn-rules-template').addEventListener('click', () => {
    $('rules-editor').value = JSON.stringify(RULES_TEMPLATE, null, 2);
    validateRulesEditorSyntax();
  });
  $('btn-rules-copy').addEventListener('click', () => copyToClipboard($('rules-editor').value));
  $('btn-rules-download').addEventListener('click', () => {
    if (!validateRulesEditorSyntax()) { showToast('Invalid JSON', 'err'); return; }
    downloadFile('rules.json', $('rules-editor').value, 'application/json;charset=utf-8');
    showToast('Downloaded rules.json', 'ok');
  });
  $('btn-rules-replay').addEventListener('click', replayCustomRules);

  $('btn-prepare-packet').addEventListener('click', prepareAcceptance);
  $('btn-copy-packet-prompt').addEventListener('click', () => {
    if (!state.activePacket) return;
    const prompt = [
      'Evaluate this frozen Trajectory Tree evidence packet strictly following its rubric.',
      'Return ONLY valid JSON: {"packetId":"...","verdicts":[{"criterion":"...","status":"...","evidence":[...],"reason":"...","missing":"..."}]}',
      '',
      JSON.stringify(state.activePacket, null, 2),
    ].join('\n');
    copyToClipboard(prompt, state.lang === 'en' ? 'Copied packet + prompt' : '已复制冻结证据包与评审提示词');
  });
  $('btn-toggle-json-import').addEventListener('click', () => {
    const drawer = $('accept-import-drawer');
    drawer.hidden = !drawer.hidden;
    if (!drawer.hidden) $('accept-json-input').focus();
  });
  $('btn-verify-imported').addEventListener('click', async () => {
    try {
      const parsed = JSON.parse($('accept-json-input').value);
      const model = $('accept-model-name').value.trim() || null;
      await verifyAndSaveAssessment(parsed, 'model', model);
    } catch (error) {
      showToast(`Invalid JSON: ${error.message}`, 'err');
    }
  });

  $('read-dialog-close').addEventListener('click', () => $('read-dialog').close());
  $('read-dialog-copy').addEventListener('click', () => copyToClipboard($('read-dialog-body').textContent));
  $('read-dialog-more').addEventListener('click', () => {
    if (!state.readCursor) return;
    const { host, id, seq, nextOffset } = state.readCursor;
    openLazyRead(host, id, seq, nextOffset);
  });

  // Global keyboard shortcuts
  window.addEventListener('keydown', e => {
    const tag = document.activeElement?.tagName;
    const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      $('filter-query').focus();
      $('filter-query').select();
      return;
    }
    if (e.key === 'Escape') {
      if ($('read-dialog').open) $('read-dialog').close();
      else if ($('shortcuts-dialog').open) $('shortcuts-dialog').close();
      else if (document.activeElement === $('filter-query')) $('filter-query').blur();
      return;
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === '/') { e.preventDefault(); $('filter-query').focus(); return; }
    if (e.key === '?') { e.preventDefault(); $('shortcuts-dialog').showModal(); return; }
    if (e.key === 'r') { e.preventDefault(); refreshAll(); return; }
    const tabMap = { '1': 'overview', '2': 'sessions', '3': 'compare', '4': 'rules', '5': 'acceptance' };
    if (tabMap[e.key]) { e.preventDefault(); switchTab(tabMap[e.key]); return; }
    if (state.tab === 'sessions') {
      if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); stepSessionSelection(1); }
      else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); stepSessionSelection(-1); }
    }
  });

  window.addEventListener('hashchange', () => {
    const target = restoreFromHash();
    switchTab(state.tab, false);
    if (target) openSessionDetail(target.host, target.id);
  });
}

// Bootstrap preferences
try {
  const savedTheme = localStorage.getItem('tt.workbench.theme');
  if (savedTheme === 'dark' || savedTheme === 'light') document.documentElement.dataset.theme = savedTheme;
  else if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) document.documentElement.dataset.theme = 'dark';

  const savedLang = localStorage.getItem('tt.workbench.lang');
  if (savedLang === 'en' || savedLang === 'zh-CN') state.lang = savedLang;
  else state.lang = /^zh/i.test(navigator.language || '') ? 'zh-CN' : 'en';
} catch {
  state.lang = 'zh-CN';
}

const initialSession = restoreFromHash();
applyLocale();
switchTab(state.tab, false);
updateCompareModeControls();
wireEvents();
refreshAll().then(() => {
  if (initialSession) openSessionDetail(initialSession.host, initialSession.id);
});
