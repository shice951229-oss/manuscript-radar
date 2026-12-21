import { STAGES, PLATFORMS, ROLE_LABELS, CAS_TIERS, JCR_TIERS } from '../lib/constants.js';
import { MAINSTREAM_JOURNALS, JOURNAL_CATEGORIES } from '../data/journals.js';
import {
  classifyStage,
  formatShortDate,
  daysSince,
  detectStall,
  generateInquiryEmail,
} from '../lib/normalize.js';
import {
  getAllState,
  addPaper,
  updatePaper,
  deletePaper,
  transferPaper,
  upsertAccount,
  deleteAccount,
  clearLogs,
  exportFullBackup,
  importFullBackup,
  resetToPresets,
  papersToMarkdown,
  papersToCsv,
  markPaperSeen,
  markAllSeen,
} from '../lib/store.js';
import { setAccountSecret, deleteAccountSecret, getSavedSecretFlags } from '../lib/vault.js';

let appState = null;
let secretFlags = {};
let activeFilter = 'all';
let casFilterVal = 'all';
let jcrFilterVal = 'all';
let ownerFilterVal = 'all';
let searchText = '';

let journalCatVal = '全部';
let journalCasVal = 'all';
let journalJcrVal = 'all';
let journalSearchText = '';

const expandedTimelines = new Set();

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2600);
}

function openModal(title, html) {
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalBody').innerHTML = html;
  document.getElementById('modalBackdrop').classList.add('open');
}

function closeModal() {
  document.getElementById('modalBackdrop').classList.remove('open');
}

function extractCasTier(casRank = '') {
  const m = String(casRank).match(/([1-4])\s*区/);
  return m ? `${m[1]}区` : '';
}

function extractJcrTiers(jcr = '') {
  return JCR_TIERS.filter((q) => String(jcr).toUpperCase().includes(q));
}

document.getElementById('modalClose').addEventListener('click', closeModal);
document.getElementById('modalBackdrop').addEventListener('click', (e) => {
  if (e.target.id === 'modalBackdrop') closeModal();
});

// Populate journal autocomplete datalist once
document.getElementById('journalDatalist').innerHTML = MAINSTREAM_JOURNALS
  .map((j) => `<option value="${esc(j.name)}">${esc(`${j.cas} · JCR ${j.jcr} · IF ~${j.if}`)}</option>`)
  .join('');

async function loadAndRender() {
  const resp = await chrome.runtime.sendMessage({ type: 'get-state' });
  appState = resp?.ok ? resp.state : await getAllState();
  secretFlags = await getSavedSecretFlags();

  const btnAll = document.getElementById('btnCheckAll');
  btnAll.disabled = !!resp?.isChecking;
  btnAll.textContent = resp?.isChecking ? '静默巡检中...' : '静默巡检全部';
  const lastEl = document.getElementById('lastCheckText');
  if (appState.meta?.lastFullCheckAt) {
    const d = new Date(appState.meta.lastFullCheckAt);
    const pad = (n) => String(n).padStart(2, '0');
    lastEl.textContent = `上次：${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    lastEl.title = `上次巡检：${d.toLocaleString('zh-CN')}`;
  } else {
    lastEl.textContent = '待首次巡检';
    lastEl.title = '';
  }

  renderKpis();
  renderTierSummary();
  renderOwnerDropdown();
  renderPapers();
  renderJournalsTab();
  renderAccounts();
  renderChains();
  renderSettings();
}

function renderKpis() {
  const { papers, settings } = appState;
  const active = papers.filter((p) => p.stage !== 'paused');
  const reviewCount = active.filter((p) => (p.stage || classifyStage(p.status)) === 'review').length;
  const editorCount = active.filter((p) => ['editor', 'submitted'].includes(p.stage || classifyStage(p.status))).length;
  const decisionCount = active.filter((p) => ['action', 'revision', 'decision'].includes(p.stage || classifyStage(p.status))).length;
  const stallCount = active.filter((p) => !!detectStall(p, settings)).length;
  const totalIf = active.reduce((sum, p) => sum + (Number(p.ifScore) || 0), 0);

  document.getElementById('kpiGrid').innerHTML = `
    <div class="kpi"><div class="label">活跃在投</div><div class="val">${active.length}</div><div class="sub">追踪中的稿件总数</div></div>
    <div class="kpi"><div class="label">外审中</div><div class="val" style="color:#0284c7;">${reviewCount}</div><div class="sub">Under / Peer review</div></div>
    <div class="kpi"><div class="label">编辑处理 / 已提交</div><div class="val" style="color:#4f46e5;">${editorCount}</div><div class="sub">With editor / Submitted</div></div>
    <div class="kpi"><div class="label">待决定 / 需处理</div><div class="val" style="color:${decisionCount ? '#dc2626' : '#059669'};">${decisionCount}</div><div class="sub">含返修与转投提醒</div></div>
    <div class="kpi"><div class="label">停滞预警</div><div class="val" style="color:${stallCount ? '#d97706' : '#059669'};">${stallCount}</div><div class="sub">可一键生成问询信</div></div>
    <div class="kpi"><div class="label">估算总 IF</div><div class="val">${totalIf.toFixed(1)}</div><div class="sub">按近期参考值汇总</div></div>
  `;
}

function renderTierSummary() {
  const active = appState.papers.filter((p) => p.stage !== 'paused');
  const casCounts = { '1区': 0, '2区': 0, '3区': 0, '4区': 0 };
  const jcrCounts = { Q1: 0, Q2: 0, Q3: 0, Q4: 0 };

  for (const p of active) {
    const ct = extractCasTier(p.casRank);
    if (ct && casCounts[ct] !== undefined) casCounts[ct]++;
    const jts = extractJcrTiers(p.jcrQuartile);
    if (jts.length) jcrCounts[jts[0]]++;
  }

  document.getElementById('tierSummary').innerHTML = `
    <div class="tier-card">
      <div class="tier-card-title">中科院分区分布（点击快速筛选）</div>
      <div class="tier-pills">
        ${CAS_TIERS.map((t) => `
          <div class="tier-pill ${casFilterVal === t ? 'active' : ''}" data-pick-cas="${t}">
            <b>${casCounts[t]}</b><span>${t}</span>
          </div>
        `).join('')}
      </div>
    </div>
    <div class="tier-card">
      <div class="tier-card-title">JCR 分区分布（点击快速筛选）</div>
      <div class="tier-pills">
        ${JCR_TIERS.map((q) => `
          <div class="tier-pill ${jcrFilterVal === q ? 'active' : ''}" data-pick-jcr="${q}">
            <b>${jcrCounts[q]}</b><span>${q}</span>
          </div>
        `).join('')}
      </div>
    </div>
  `;

  document.querySelectorAll('[data-pick-cas]').forEach((el) => {
    el.addEventListener('click', () => {
      const val = el.dataset.pickCas;
      casFilterVal = casFilterVal === val ? 'all' : val;
      document.getElementById('casFilter').value = casFilterVal;
      renderTierSummary();
      renderPapers();
    });
  });

  document.querySelectorAll('[data-pick-jcr]').forEach((el) => {
    el.addEventListener('click', () => {
      const val = el.dataset.pickJcr;
      jcrFilterVal = jcrFilterVal === val ? 'all' : val;
      document.getElementById('jcrFilter').value = jcrFilterVal;
      renderTierSummary();
      renderPapers();
    });
  });
}

function renderOwnerDropdown() {
  const sel = document.getElementById('ownerFilter');
  const owners = [...new Set(appState.papers.map((p) => p.ownerLabel || '未指定'))];
  const prev = ownerFilterVal;
  sel.innerHTML = `<option value="all">全部人员</option>` + owners.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join('');
  sel.value = owners.includes(prev) ? prev : 'all';
}

function filteredPapers() {
  const { papers, settings } = appState;
  const q = searchText.toLowerCase().trim();
  return papers.filter((p) => {
    const st = p.stage || classifyStage(p.status);
    if (activeFilter === 'review' && st !== 'review') return false;
    if (activeFilter === 'editor' && !['editor', 'submitted'].includes(st)) return false;
    if (activeFilter === 'attention' && !['action', 'revision', 'decision'].includes(st) && !detectStall(p, settings)) return false;
    if (casFilterVal !== 'all' && extractCasTier(p.casRank) !== casFilterVal) return false;
    if (jcrFilterVal !== 'all' && !extractJcrTiers(p.jcrQuartile).includes(jcrFilterVal)) return false;
    if (ownerFilterVal !== 'all' && (p.ownerLabel || '未指定') !== ownerFilterVal) return false;
    if (q) {
      const hay = `${p.journal} ${p.title} ${p.manuscriptId} ${p.ownerLabel} ${p.status}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }).sort((a, b) => {
    const ua = a.unseen ? 1 : 0;
    const ub = b.unseen ? 1 : 0;
    if (ua !== ub) return ub - ua;
    if (ua && ub) {
      const ca = a.lastChangedAt || a.updatedAt || 0;
      const cb = b.lastChangedAt || b.updatedAt || 0;
      if (ca !== cb) return cb - ca;
    }
    const oa = STAGES[a.stage || classifyStage(a.status)]?.order ?? 9;
    const ob = STAGES[b.stage || classifyStage(b.status)]?.order ?? 9;
    if (oa !== ob) return oa - ob;
    return (b.updatedAt || b.submittedAt || 0) - (a.updatedAt || a.submittedAt || 0);
  });
}

function renderPapers() {
  const list = document.getElementById('paperList');
  const markBtn = document.getElementById('btnMarkAllSeen');
  const unseenTotal = appState.papers.filter((p) => p.unseen).length;
  if (markBtn) {
    markBtn.style.display = unseenTotal > 0 ? '' : 'none';
    markBtn.textContent = `全部标为已读 (${unseenTotal})`;
  }
  const accMap = new Map(appState.accounts.map((a) => [a.id, a]));
  const rows = filteredPapers();

  if (!rows.length) {
    list.innerHTML = `<div class="section-card muted" style="text-align:center;">没有符合当前筛选条件的稿件。</div>`;
    return;
  }

  list.innerHTML = rows.map((p) => {
    const st = STAGES[p.stage || classifyStage(p.status)] || STAGES.submitted;
    const role = ROLE_LABELS[p.role] || ROLE_LABELS.coauthor;
    const plat = PLATFORMS[p.platform] || PLATFORMS.generic;
    const acc = accMap.get(p.accountId);
    const hasPwd = p.accountId && secretFlags[p.accountId];
    const stall = detectStall(p, appState.settings);
    const elapsedDays = daysSince(p.updatedAt || p.submittedAt);
    const expanded = expandedTimelines.has(p.id);

    const chainHtml = (p.transferChain || []).length
      ? `<div class="chain-row">
          <span>轨迹：</span>
          ${p.transferChain.map((c) => `<span class="chain-node" title="${esc(c.outcome)}">${esc(c.journal)}</span><span>→</span>`).join('')}
          <span class="chain-node current">${esc(p.journal)}</span>
        </div>`
      : '';

    const latestHist = (p.history || []).slice().reverse().find((h) => h.from);

    return `
      <article class="paper-card ${p.unseen ? 'pinned' : (stall ? (stall.level === 'urgent' ? 'urgent' : 'stalled') : '')}">
        <div class="paper-head">
          ${p.unseen ? `<span class="badge badge-new">新变动 · 已置顶</span>` : ''}
          <span class="badge" style="color:${st.color};background:${st.bg};">${esc(st.label)}</span>
          <span class="badge" style="color:${role.color};background:${role.bg};">${esc(role.label)}</span>
          <span class="paper-journal">${esc(p.journal)}</span>
          ${p.manuscriptId ? `<span class="badge badge-outline mono">${esc(p.manuscriptId)}</span>` : ''}
          <span class="grow"></span>
          ${p.casRank ? `<span class="badge badge-outline">中科院 ${esc(p.casRank)}</span>` : ''}
          ${p.jcrQuartile ? `<span class="badge badge-outline">JCR ${esc(p.jcrQuartile)}</span>` : ''}
          ${p.ifScore ? `<span class="badge badge-outline">IF ~${esc(p.ifScore)}</span>` : ''}
        </div>
        <div class="paper-title">${esc(p.title)}</div>
        <div class="paper-meta">
          <span>归属：<strong>${esc(p.ownerLabel || '—')}</strong></span>
          <span>平台：${esc(plat.short)}</span>
          <span>状态：<strong>${esc(p.status)}</strong></span>
          <span>提交：${formatShortDate(p.submittedAt)}</span>
          <span>更新：${formatShortDate(p.updatedAt)}${elapsedDays != null ? `（${elapsedDays}天）` : ''}</span>
          <span>账号：${esc(acc ? acc.label : '未绑定')} ${hasPwd ? '<b style="color:#059669;">✓已存密</b>' : '<span class="faint">未存密</span>'}</span>
        </div>
        ${chainHtml}
        ${p.unseen ? `
          <div class="alert-strip changed">
            <span>状态已更新${latestHist ? `：${esc(latestHist.from)} → ${esc(latestHist.status)}` : `：${esc(p.status)}`}${p.lastChangedAt ? `（${formatShortDate(p.lastChangedAt)}）` : ''}</span>
            <button class="btn btn-sm" data-act="seen" data-id="${esc(p.id)}">已阅并取消置顶</button>
          </div>
        ` : ''}
        ${stall ? `
          <div class="alert-strip">
            <span>⚠️ ${esc(stall.reason)}</span>
            <button class="btn btn-sm" data-act="email" data-id="${esc(p.id)}">生成催稿信</button>
          </div>
        ` : ''}
        ${p.lastCheckError ? `
          <div class="alert-strip error">
            <span>上次静默查询提示：${esc(p.lastCheckError)}</span>
          </div>
        ` : ''}
        <div class="paper-actions">
          ${p.checkUrl ? `<a class="btn btn-sm" href="${esc(p.checkUrl)}" target="_blank">打开投稿页</a>` : ''}
          <button class="btn btn-sm" data-act="check" data-id="${esc(p.id)}">静默查询</button>
          <button class="btn btn-sm" data-act="edit" data-id="${esc(p.id)}">更新状态/编辑</button>
          <button class="btn btn-sm" data-act="transfer" data-id="${esc(p.id)}">记录转投</button>
          <button class="btn btn-sm" data-act="email" data-id="${esc(p.id)}">催稿信</button>
          <button class="btn btn-sm" data-act="timeline" data-id="${esc(p.id)}">${expanded ? '收起历史' : `历史 (${(p.history || []).length})`}</button>
          <span class="grow"></span>
          <button class="btn btn-sm btn-danger" data-act="delete" data-id="${esc(p.id)}">删除</button>
        </div>
        ${expanded ? `
          <div class="timeline">
            ${(p.history || []).slice().reverse().map((h) => `
              <div class="timeline-item">
                <span class="mono">${formatShortDate(h.at)}</span>
                <span><strong>${esc(h.status)}</strong>${h.from ? ` ← ${esc(h.from)}` : ''}${h.note ? ` · ${esc(h.note)}` : ''}</span>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </article>
    `;
  }).join('');

  list.querySelectorAll('button[data-act]').forEach((btn) => {
    btn.addEventListener('click', () => handlePaperAction(btn.dataset.act, btn.dataset.id));
  });
}

function renderJournalsTab() {
  const catWrap = document.getElementById('journalCatChips');
  const cats = ['全部', ...JOURNAL_CATEGORIES];
  catWrap.innerHTML = cats.map((c) => `
    <button class="chip ${journalCatVal === c ? 'active' : ''}" data-jcat="${esc(c)}">${esc(c)}</button>
  `).join('');
  catWrap.querySelectorAll('[data-jcat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      journalCatVal = btn.dataset.jcat;
      renderJournalsTab();
    });
  });

  const q = journalSearchText.toLowerCase().trim();
  const list = MAINSTREAM_JOURNALS.filter((j) => {
    if (journalCatVal !== '全部' && j.category !== journalCatVal) return false;
    if (journalCasVal !== 'all' && j.cas !== journalCasVal) return false;
    if (journalJcrVal !== 'all' && j.jcr !== journalJcrVal) return false;
    if (q && !`${j.name} ${j.publisher} ${j.category}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const grid = document.getElementById('journalGrid');
  if (!list.length) {
    grid.innerHTML = `<div class="section-card muted" style="grid-column:1/-1;text-align:center;">没有匹配的期刊。</div>`;
    return;
  }

  grid.innerHTML = list.map((j) => `
    <div class="journal-item">
      <div class="journal-item-name">${esc(j.name)}</div>
      <div class="faint" style="font-size:12px;">${esc(j.category)} · ${esc(j.publisher)}</div>
      <div class="journal-item-badges">
        <span class="badge badge-outline">中科院 ${esc(j.cas)}${j.top ? ' Top' : ''}</span>
        <span class="badge badge-outline">JCR ${esc(j.jcr)}</span>
        <span class="badge badge-outline">IF ~${esc(j.if)}</span>
      </div>
      <div style="display:flex;gap:6px;margin-top:2px;">
        <button class="btn btn-primary btn-sm" data-quick-add="${esc(j.name)}">+ 添加追踪</button>
        <a class="btn btn-sm" href="${esc(j.url)}" target="_blank">投稿入口</a>
      </div>
    </div>
  `).join('');

  grid.querySelectorAll('[data-quick-add]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const j = MAINSTREAM_JOURNALS.find((x) => x.name === btn.dataset.quickAdd);
      openAddPaperModal(j || null);
    });
  });
}

function openAddPaperModal(presetJournal = null) {
  const accOpts = appState.accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.label)}</option>`).join('');
  const j = presetJournal;
  openModal('新增在投稿件', `
    <div class="form-row"><label>期刊名称（可搜索）</label><input class="input" id="npJournal" list="journalDatalist" value="${esc(j?.name || '')}" placeholder="输入期刊名自动带出分区与网址"></div>
    <div class="form-row"><label>论文标题</label><textarea class="textarea" id="npTitle" style="min-height:60px;"></textarea></div>
    <div class="form-row"><label>归属人</label><input class="input" id="npOwner" value="自己"></div>
    <div class="form-row"><label>作者角色</label>
      <select class="select" id="npRole">
        <option value="first">一作</option>
        <option value="corresponding">通讯作者</option>
        <option value="cofirst">共一</option>
        <option value="coauthor">参与作者</option>
      </select>
    </div>
    <div class="form-row"><label>中科院 / JCR / IF</label>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;">
        <select class="select" id="npCas">
          <option value="1区" ${j?.cas === '1区' ? 'selected' : ''}>中科院 1区</option>
          <option value="2区" ${j?.cas === '2区' ? 'selected' : ''}>中科院 2区</option>
          <option value="3区" ${!j || j?.cas === '3区' ? 'selected' : ''}>中科院 3区</option>
          <option value="4区" ${j?.cas === '4区' ? 'selected' : ''}>中科院 4区</option>
          <option value="">未分级</option>
        </select>
        <select class="select" id="npJcr">
          <option value="Q1" ${j?.jcr === 'Q1' ? 'selected' : ''}>JCR Q1</option>
          <option value="Q2" ${!j || j?.jcr === 'Q2' ? 'selected' : ''}>JCR Q2</option>
          <option value="Q3" ${j?.jcr === 'Q3' ? 'selected' : ''}>JCR Q3</option>
          <option value="Q4" ${j?.jcr === 'Q4' ? 'selected' : ''}>JCR Q4</option>
          <option value="">未分级</option>
        </select>
        <input class="input" id="npIf" type="number" step="0.1" value="${esc(j?.if || '')}" placeholder="IF">
      </div>
    </div>
    <div class="form-row"><label>平台</label>
      <select class="select" id="npPlatform">
        <option value="em" ${j?.platform === 'em' ? 'selected' : ''}>Editorial Manager</option>
        <option value="snapp" ${j?.platform === 'snapp' ? 'selected' : ''}>Springer Nature (Snapp)</option>
        <option value="wiley" ${j?.platform === 'wiley' ? 'selected' : ''}>Wiley Authors</option>
        <option value="frontiers" ${j?.platform === 'frontiers' ? 'selected' : ''}>Frontiers</option>
        <option value="karger" ${j?.platform === 'karger' ? 'selected' : ''}>Karger</option>
        <option value="generic" ${j?.platform === 'generic' ? 'selected' : ''}>通用表格站点</option>
      </select>
    </div>
    <div class="form-row"><label>投稿查询网址</label><input class="input" id="npUrl" value="${esc(j?.url || '')}" placeholder="https://..."></div>
    <div class="form-row"><label>绑定账号</label><select class="select" id="npAcc">${accOpts}</select></div>
    <div class="form-row"><label>稿件号</label><input class="input" id="npMsId"></div>
    <div class="form-row"><label>当前状态</label><input class="input" id="npStatus" value="Submitted to Journal"></div>
    <div style="display:flex;gap:8px;justify-content:flex-end;">
      <button class="btn btn-primary" id="btnConfirmAddPaper">添加</button>
    </div>
  `);

  // Auto-fill when user selects a mainstream journal
  document.getElementById('npJournal').addEventListener('change', (e) => {
    const found = MAINSTREAM_JOURNALS.find((x) => x.name.toLowerCase() === e.target.value.trim().toLowerCase());
    if (!found) return;
    document.getElementById('npCas').value = found.cas;
    document.getElementById('npJcr').value = found.jcr;
    document.getElementById('npIf').value = found.if;
    document.getElementById('npPlatform').value = found.platform;
    document.getElementById('npUrl').value = found.url;
  });

  document.getElementById('btnConfirmAddPaper').addEventListener('click', async () => {
    const journal = document.getElementById('npJournal').value.trim();
    if (!journal) return showToast('请填写期刊名称');
    const cas = document.getElementById('npCas').value;
    await addPaper({
      journal,
      title: document.getElementById('npTitle').value.trim() || journal,
      ownerLabel: document.getElementById('npOwner').value.trim() || '自己',
      role: document.getElementById('npRole').value,
      casRank: cas,
      jcrQuartile: document.getElementById('npJcr').value,
      ifScore: Number(document.getElementById('npIf').value) || 0,
      platform: document.getElementById('npPlatform').value,
      checkUrl: document.getElementById('npUrl').value.trim(),
      accountId: document.getElementById('npAcc').value,
      manuscriptId: document.getElementById('npMsId').value.trim(),
      status: document.getElementById('npStatus').value.trim() || 'Submitted to Journal',
      submittedAt: Date.now(),
      updatedAt: Date.now(),
    });
    closeModal();
    showToast('已添加稿件');
    await loadAndRender();
  });
}

async function handlePaperAction(act, id) {
  const paper = appState.papers.find((p) => p.id === id);
  if (!paper) return;

  if (act === 'seen') {
    await markPaperSeen(id);
    await chrome.runtime.sendMessage({ type: 'update-badge' }).catch(() => {});
    await loadAndRender();
  } else if (act === 'timeline') {
    if (expandedTimelines.has(id)) expandedTimelines.delete(id);
    else expandedTimelines.add(id);
    renderPapers();
  } else if (act === 'check') {
    showToast(`正在静默查询 ${paper.journal}...`);
    try {
      const resp = await chrome.runtime.sendMessage({ type: 'run-check', paperIds: [id] });
      if (!resp) {
        showToast('后台服务未响应（请按 F5 刷新当前页面后重试）');
      } else if (!resp.ok) {
        showToast(`查询出错：${resp.error || '未知错误'}`);
      } else if (resp.result?.skipped) {
        showToast('已有巡检任务正在后台运行，请稍候再试');
      } else if (resp.result?.ok) {
        showToast(`${paper.journal} 查询完成${resp.result.changed ? '（有新变动，已置顶）' : ''}`);
      } else {
        showToast(`查询跳过：${resp.result?.errors?.[0]?.error || '未获取到状态，请查看「设置与备份」日志'}`);
      }
    } catch (e) {
      showToast(/invalidated/i.test(e?.message || '') ? '扩展已更新，请按 F5 刷新当前页面' : `通信失败：${e?.message || e}`);
    }
    await loadAndRender();
  } else if (act === 'email') {
    const mail = generateInquiryEmail(paper);
    openModal(`英文催稿/问询信 · ${paper.journal}`, `
      <div class="muted" style="font-size:12px;">已根据稿件号、提交日期和当前状态自动生成，可直接复制发给编辑部：</div>
      <textarea class="textarea" id="mailPreview" style="min-height:260px;font-family:var(--mono);font-size:12px;">${esc(mail.fullText)}</textarea>
      <div style="display:flex;gap:8px;justify-content:flex-end;">
        <button class="btn btn-primary" id="btnCopyMail">一键复制全文</button>
      </div>
    `);
    document.getElementById('btnCopyMail').addEventListener('click', async () => {
      await navigator.clipboard.writeText(document.getElementById('mailPreview').value);
      showToast('催稿信已复制到剪贴板！');
    });
  } else if (act === 'edit') {
    const accOpts = appState.accounts.map((a) => `<option value="${esc(a.id)}" ${a.id === paper.accountId ? 'selected' : ''}>${esc(a.label)}</option>`).join('');
    const curCas = extractCasTier(paper.casRank);
    const curJcr = extractJcrTiers(paper.jcrQuartile)[0] || '';
    openModal(`编辑稿件 · ${paper.journal}`, `
      <div class="form-row"><label>当前状态</label><input class="input" id="edStatus" value="${esc(paper.status)}"></div>
      <div class="form-row"><label>稿件编号</label><input class="input" id="edMsId" value="${esc(paper.manuscriptId || '')}"></div>
      <div class="form-row"><label>期刊名称</label><input class="input" id="edJournal" list="journalDatalist" value="${esc(paper.journal)}"></div>
      <div class="form-row"><label>中科院 / JCR / IF</label>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;">
          <select class="select" id="edCas">
            <option value="1区" ${curCas === '1区' ? 'selected' : ''}>中科院 1区</option>
            <option value="2区" ${curCas === '2区' ? 'selected' : ''}>中科院 2区</option>
            <option value="3区" ${curCas === '3区' ? 'selected' : ''}>中科院 3区</option>
            <option value="4区" ${curCas === '4区' ? 'selected' : ''}>中科院 4区</option>
            <option value="" ${!curCas ? 'selected' : ''}>未分级</option>
          </select>
          <select class="select" id="edJcr">
            <option value="Q1" ${curJcr === 'Q1' ? 'selected' : ''}>JCR Q1</option>
            <option value="Q2" ${curJcr === 'Q2' ? 'selected' : ''}>JCR Q2</option>
            <option value="Q3" ${curJcr === 'Q3' ? 'selected' : ''}>JCR Q3</option>
            <option value="Q4" ${curJcr === 'Q4' ? 'selected' : ''}>JCR Q4</option>
            <option value="" ${!curJcr ? 'selected' : ''}>未分级</option>
          </select>
          <input class="input" id="edIf" type="number" step="0.1" value="${esc(paper.ifScore || '')}" placeholder="IF">
        </div>
      </div>
      <div class="form-row"><label>文章标题</label><textarea class="textarea" id="edTitle" style="min-height:60px;">${esc(paper.title)}</textarea></div>
      <div class="form-row"><label>查询网址</label><input class="input" id="edUrl" value="${esc(paper.checkUrl || '')}"></div>
      <div class="form-row"><label>绑定账号</label><select class="select" id="edAcc">${accOpts}</select></div>
      <div class="form-row"><label>作者角色</label>
        <select class="select" id="edRole">
          <option value="first" ${paper.role === 'first' ? 'selected' : ''}>一作</option>
          <option value="corresponding" ${paper.role === 'corresponding' ? 'selected' : ''}>通讯作者</option>
          <option value="cofirst" ${paper.role === 'cofirst' ? 'selected' : ''}>共一</option>
          <option value="coauthor" ${paper.role === 'coauthor' ? 'selected' : ''}>参与作者</option>
        </select>
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end;">
        <button class="btn btn-primary" id="btnSaveEdit">保存修改</button>
      </div>
    `);
    document.getElementById('btnSaveEdit').addEventListener('click', async () => {
      await updatePaper(id, (p) => {
        const nextStatus = document.getElementById('edStatus').value.trim();
        if (nextStatus && nextStatus !== p.status) {
          p.history ||= [];
          p.history.push({ at: Date.now(), status: nextStatus, from: p.status, note: '手动更新' });
          p.updatedAt = Date.now();
        }
        p.status = nextStatus || p.status;
        p.manuscriptId = document.getElementById('edMsId').value.trim();
        p.journal = document.getElementById('edJournal').value.trim() || p.journal;
        p.casRank = document.getElementById('edCas').value;
        p.jcrQuartile = document.getElementById('edJcr').value;
        p.ifScore = Number(document.getElementById('edIf').value) || 0;
        p.title = document.getElementById('edTitle').value.trim() || p.title;
        p.checkUrl = document.getElementById('edUrl').value.trim();
        p.accountId = document.getElementById('edAcc').value;
        p.role = document.getElementById('edRole').value;
        return p;
      });
      closeModal();
      showToast('已更新稿件信息');
      await loadAndRender();
    });
  } else if (act === 'transfer') {
    const accOpts = appState.accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.label)}</option>`).join('');
    openModal(`记录转投 · 原刊 ${paper.journal}`, `
      <div class="muted" style="font-size:12px;">当前期刊将自动归档进该篇论文的「转投轨迹」中，不会丢失历史记录。</div>
      <div class="form-row"><label>原刊结果说明</label><input class="input" id="trReason" value="Rejected / 转投"></div>
      <div class="form-row"><label>新目标期刊</label><input class="input" id="trJournal" list="journalDatalist" placeholder="输入期刊名自动带出网址与分区"></div>
      <div class="form-row"><label>投稿平台</label>
        <select class="select" id="trPlatform">
          <option value="em">Editorial Manager</option>
          <option value="snapp">Springer Nature (Snapp)</option>
          <option value="wiley">Wiley Authors</option>
          <option value="frontiers">Frontiers</option>
          <option value="karger">Karger</option>
          <option value="generic">通用站点</option>
        </select>
      </div>
      <div class="form-row"><label>新投稿网址</label><input class="input" id="trUrl" placeholder="https://..."></div>
      <div class="form-row"><label>使用账号</label><select class="select" id="trAcc">${accOpts}</select></div>
      <div style="display:flex;gap:8px;justify-content:flex-end;">
        <button class="btn btn-primary" id="btnConfirmTransfer">确认记录转投</button>
      </div>
    `);
    document.getElementById('trJournal').addEventListener('change', (e) => {
      const found = MAINSTREAM_JOURNALS.find((x) => x.name.toLowerCase() === e.target.value.trim().toLowerCase());
      if (!found) return;
      document.getElementById('trPlatform').value = found.platform;
      document.getElementById('trUrl').value = found.url;
    });
    document.getElementById('btnConfirmTransfer').addEventListener('click', async () => {
      const newJournal = document.getElementById('trJournal').value.trim();
      if (!newJournal) return showToast('请填写新期刊名称');
      const found = MAINSTREAM_JOURNALS.find((x) => x.name.toLowerCase() === newJournal.toLowerCase());
      await transferPaper(id, {
        reason: document.getElementById('trReason').value.trim(),
        newJournal,
        newPlatform: document.getElementById('trPlatform').value,
        newUrl: document.getElementById('trUrl').value.trim(),
        newAccountId: document.getElementById('trAcc').value,
      });
      if (found) {
        await updatePaper(id, (p) => {
          p.casRank = found.cas;
          p.jcrQuartile = found.jcr;
          p.ifScore = found.if;
          return p;
        });
      }
      closeModal();
      showToast(`已记录转投至 ${newJournal}`);
      await loadAndRender();
    });
  } else if (act === 'delete') {
    if (!confirm(`确认从追踪列表移除「${paper.journal}」这篇稿件？`)) return;
    await deletePaper(id);
    showToast('已删除');
    await loadAndRender();
  }
}

function renderAccounts() {
  const grid = document.getElementById('accountGrid');
  grid.innerHTML = appState.accounts.map((a) => {
    const saved = !!secretFlags[a.id];
    const usedBy = appState.papers.filter((p) => p.accountId === a.id).map((p) => p.journal);
    return `
      <div class="acc-card">
        <div class="acc-head">
          <div>
            <strong>${esc(a.label)}</strong>
            <div class="faint" style="font-size:12px;">类型：${esc(a.type.toUpperCase())} · 提示：${esc(a.usernameHint || '—')}</div>
          </div>
          <span class="badge" style="background:${saved ? 'var(--ok-soft)' : 'var(--surface-alt)'};color:${saved ? 'var(--ok)' : 'var(--muted)'};">
            ${saved ? '已加密保存' : '未存密码'}
          </span>
        </div>
        <div class="muted" style="font-size:12px;">关联期刊（${usedBy.length}）：${esc(usedBy.join('、') || '无')}</div>
        <div class="acc-form">
          <input class="input" data-u="${esc(a.id)}" placeholder="登录邮箱 / 用户名" value="${esc(a.orcidId || (a.usernameHint && !a.usernameHint.includes('/') && !a.usernameHint.includes(' ') ? a.usernameHint : ''))}">
          <input class="input" type="password" data-p="${esc(a.id)}" placeholder="${saved ? '输入新密码以更新' : '输入密码（仅本机加密）'}">
          <button class="btn btn-primary btn-sm" data-save-acc="${esc(a.id)}">保存</button>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          ${saved ? `<button class="btn btn-sm" data-clear-sec="${esc(a.id)}">清除密码</button>` : ''}
          <button class="btn btn-sm btn-danger" data-del-acc="${esc(a.id)}">删除账号</button>
        </div>
      </div>
    `;
  }).join('');

  grid.querySelectorAll('[data-save-acc]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.saveAcc;
      const username = grid.querySelector(`[data-u="${id}"]`).value.trim();
      const password = grid.querySelector(`[data-p="${id}"]`).value;
      if (!username || !password) return showToast('请填写完整的用户名和密码');
      await setAccountSecret(id, { username, password });
      showToast('已 AES-GCM 加密保存到本机');
      await loadAndRender();
    });
  });

  grid.querySelectorAll('[data-clear-sec]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await deleteAccountSecret(btn.dataset.clearSec);
      showToast('已清除该账号密码');
      await loadAndRender();
    });
  });

  grid.querySelectorAll('[data-del-acc]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('确认删除该账号配置？')) return;
      await deleteAccountSecret(btn.dataset.delAcc);
      await deleteAccount(btn.dataset.delAcc);
      await loadAndRender();
    });
  });
}

function renderChains() {
  const withChains = appState.papers.filter((p) => (p.transferChain || []).length > 0);
  const el = document.getElementById('chainList');
  if (!withChains.length) {
    el.innerHTML = `<div class="section-card muted">暂无转投记录。</div>`;
    return;
  }
  el.innerHTML = withChains.map((p) => `
    <div class="paper-card">
      <div class="paper-head">
        <span class="paper-journal">${esc(p.journal)}</span>
        <span class="badge badge-outline">共转投 ${p.transferChain.length} 次</span>
        <span class="badge badge-outline">${esc(p.ownerLabel || '')}</span>
      </div>
      <div class="paper-title">${esc(p.title)}</div>
      <div class="chain-row" style="margin-top:4px;">
        ${p.transferChain.map((c) => `
          <span class="chain-node" title="${formatShortDate(c.at)} · ${esc(c.outcome)}">
            ${esc(c.journal)} <span class="faint">(${esc(c.outcome)})</span>
          </span>
          <span>→</span>
        `).join('')}
        <span class="chain-node current">${esc(p.journal)} (${esc(p.status)})</span>
      </div>
    </div>
  `).join('');
}

function renderSettings() {
  const s = appState.settings;
  document.getElementById('setInterval').value = String(s.intervalMinutes ?? 240);
  document.getElementById('setStallEditor').value = String(s.stallEditorDays ?? 30);
  document.getElementById('setStallReview').value = String(s.stallReviewDays ?? 120);
  document.getElementById('setNotify').checked = !!s.notifyOnChange;

  const logBox = document.getElementById('logBox');
  if (!appState.logs.length) {
    logBox.innerHTML = `<span class="faint">暂无巡检日志。</span>`;
  } else {
    logBox.innerHTML = appState.logs.map((l) => `
      <div style="color:${l.level === 'ok' ? 'var(--ok)' : l.level === 'warn' ? 'var(--warn)' : 'var(--muted)'};">
        [${new Date(l.at).toLocaleString('zh-CN')}] [${esc(l.scope)}] ${esc(l.message)}
      </div>
    `).join('');
  }
}

function downloadText(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Event bindings
document.getElementById('navTabs').querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById(`panel-${tab.dataset.tab}`).classList.add('active');
  });
});

document.getElementById('filterChips').querySelectorAll('.chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    document.querySelectorAll('#filterChips .chip').forEach((c) => c.classList.remove('active'));
    chip.classList.add('active');
    activeFilter = chip.dataset.filter;
    renderPapers();
  });
});

document.getElementById('casFilter').addEventListener('change', (e) => {
  casFilterVal = e.target.value;
  renderTierSummary();
  renderPapers();
});

document.getElementById('jcrFilter').addEventListener('change', (e) => {
  jcrFilterVal = e.target.value;
  renderTierSummary();
  renderPapers();
});

document.getElementById('ownerFilter').addEventListener('change', (e) => {
  ownerFilterVal = e.target.value;
  renderPapers();
});

document.getElementById('searchInput').addEventListener('input', (e) => {
  searchText = e.target.value;
  renderPapers();
});

document.getElementById('journalCasFilter').addEventListener('change', (e) => {
  journalCasVal = e.target.value;
  renderJournalsTab();
});

document.getElementById('journalJcrFilter').addEventListener('change', (e) => {
  journalJcrVal = e.target.value;
  renderJournalsTab();
});

document.getElementById('journalSearch').addEventListener('input', (e) => {
  journalSearchText = e.target.value;
  renderJournalsTab();
});

document.getElementById('btnCheckAll').addEventListener('click', async () => {
  const btn = document.getElementById('btnCheckAll');
  btn.disabled = true;
  btn.textContent = '静默巡检中...';
  showToast('正在后台静默巡检全部稿件（不会打断当前页面）...');
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'run-check' });
    if (!resp) {
      showToast('后台服务未响应（请按 F5 刷新页面后重试）');
    } else if (!resp.ok) {
      showToast(`巡检出错：${resp.error || '未知错误'}`);
    } else if (resp.result?.skipped) {
      showToast('已有巡检任务正在后台运行，请稍候再试');
    } else {
      const r = resp.result || {};
      const changedTip = r.changed > 0 ? `，变化 ${r.changed}（已置顶）` : `，变化 ${r.changed || 0}`;
      showToast(`巡检完成：成功 ${r.ok || 0}（纯静默 ${r.silentOk || 0}）${changedTip}，跳过 ${r.failed || 0}`);
    }
  } catch (e) {
    showToast(/invalidated/i.test(e?.message || '') ? '扩展已更新，请按 F5 刷新当前页面' : `通信失败：${e?.message || e}`);
  }
  await loadAndRender();
});

document.getElementById('btnAddPaper').addEventListener('click', () => openAddPaperModal(null));

document.getElementById('btnAddAccount').addEventListener('click', async () => {
  const label = document.getElementById('newAccLabel').value.trim();
  const type = document.getElementById('newAccType').value;
  const usernameHint = document.getElementById('newAccHint').value.trim();
  if (!label) return showToast('请填写账号备注名');
  await upsertAccount({ id: `acc-${Date.now()}`, label, type, usernameHint });
  document.getElementById('newAccLabel').value = '';
  document.getElementById('newAccHint').value = '';
  showToast('已添加账号配置');
  await loadAndRender();
});

document.getElementById('btnSaveSettings').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({
    type: 'save-settings',
    settings: {
      intervalMinutes: Number(document.getElementById('setInterval').value),
      stallEditorDays: Number(document.getElementById('setStallEditor').value) || 30,
      stallReviewDays: Number(document.getElementById('setStallReview').value) || 120,
      notifyOnChange: document.getElementById('setNotify').checked,
    },
  });
  showToast('设置已保存并生效');
  await loadAndRender();
});

document.getElementById('btnExportMd').addEventListener('click', () => {
  downloadText(`在投稿件汇总-${formatShortDate(Date.now())}.md`, papersToMarkdown(appState.papers), 'text/markdown;charset=utf-8');
});

document.getElementById('btnExportCsv').addEventListener('click', () => {
  downloadText(`在投稿件汇总-${formatShortDate(Date.now())}.csv`, papersToCsv(appState.papers), 'text/csv;charset=utf-8');
});

document.getElementById('btnExportBackup').addEventListener('click', async () => {
  const pass = document.getElementById('backupPass').value;
  try {
    const json = await exportFullBackup(pass);
    downloadText(`manuscript-radar-backup-${formatShortDate(Date.now())}.json`, json, 'application/json');
    showToast('加密备份已导出！');
  } catch (e) {
    showToast(e.message);
  }
});

document.getElementById('btnImportBackup').addEventListener('click', () => {
  document.getElementById('backupFileInput').click();
});

document.getElementById('backupFileInput').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const pass = document.getElementById('backupPass').value;
  try {
    const text = await file.text();
    const res = await importFullBackup(text, pass);
    showToast(`恢复完成：${res.papers} 篇稿件，${res.accounts} 个账号，${res.secrets} 个加密密码`);
    await loadAndRender();
  } catch (err) {
    showToast(err.message);
  }
  e.target.value = '';
});

document.getElementById('btnResetPresets').addEventListener('click', async () => {
  if (!confirm('确认重置示例数据？（会清除本机已录入的密码）')) return;
  await resetToPresets();
  showToast('已重置');
  await loadAndRender();
});

document.getElementById('btnClearLogs').addEventListener('click', async () => {
  await clearLogs();
  await loadAndRender();
});

document.getElementById('btnMarkAllSeen').addEventListener('click', async () => {
  await markAllSeen();
  await chrome.runtime.sendMessage({ type: 'update-badge' }).catch(() => {});
  showToast('已全部标为已读');
  await loadAndRender();
});

loadAndRender();
