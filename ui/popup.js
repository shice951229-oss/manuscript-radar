import { STAGES } from '../lib/constants.js';
import { classifyStage, detectStall, formatShortDate } from '../lib/normalize.js';

const statsEl = document.getElementById('stats');
const listEl = document.getElementById('list');
const lastEl = document.getElementById('lastChecked');
const btnCheck = document.getElementById('btnCheck');
const btnOpen = document.getElementById('btnOpen');

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function render() {
  const resp = await chrome.runtime.sendMessage({ type: 'get-state' });
  if (!resp?.ok) return;
  const { papers, settings, meta } = resp.state;
  const active = papers.filter((p) => p.stage !== 'paused');
  const reviewCount = active.filter((p) => (p.stage || classifyStage(p.status)) === 'review').length;
  const editorCount = active.filter((p) => ['editor', 'submitted'].includes(p.stage || classifyStage(p.status))).length;
  const attentionCount = active.filter((p) => ['action', 'revision', 'decision'].includes(p.stage || classifyStage(p.status)) || detectStall(p, settings)).length;

  lastEl.textContent = meta?.lastFullCheckAt ? `上次：${formatShortDate(meta.lastFullCheckAt)}` : '待首次巡检';
  btnCheck.disabled = !!resp.isChecking;
  btnCheck.textContent = resp.isChecking ? '巡检中...' : '立即巡检';

  statsEl.innerHTML = `
    <div class="pop-stat"><b>${active.length}</b><span>活跃在投</span></div>
    <div class="pop-stat"><b style="color:#0284c7;">${reviewCount}</b><span>外审中</span></div>
    <div class="pop-stat"><b style="color:#4f46e5;">${editorCount}</b><span>编辑/提交</span></div>
    <div class="pop-stat"><b style="color:${attentionCount ? '#dc2626' : '#059669'};">${attentionCount}</b><span>待关注</span></div>
  `;

  const sorted = [...active].sort((a, b) => {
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
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });

  listEl.innerHTML = sorted.map((p) => {
    const st = STAGES[p.stage || classifyStage(p.status)] || STAGES.submitted;
    const stall = detectStall(p, settings);
    return `
      <div class="pop-item ${p.unseen ? 'pinned' : ''}" data-url="${esc(p.checkUrl || '')}">
        <div class="pop-item-top">
          <span class="pop-journal">${p.unseen ? '<span class="badge badge-new" style="margin-right:4px;padding:1px 6px;font-size:10px;">新</span>' : ''}${esc(p.journal)}</span>
          <span class="badge" style="color:${st.color};background:${st.bg};">${esc(stall ? '停滞预警' : st.label)}</span>
        </div>
        <div class="pop-title">${esc(p.title)}</div>
        <div class="faint" style="font-size:10.5px;">${esc(p.ownerLabel || '')} · ${esc(p.status)} · ${formatShortDate(p.updatedAt || p.submittedAt)}</div>
      </div>
    `;
  }).join('');

  listEl.querySelectorAll('.pop-item').forEach((el) => {
    el.addEventListener('click', () => {
      const url = el.getAttribute('data-url');
      if (url && /^https:\/\//.test(url)) chrome.tabs.create({ url });
      else chrome.runtime.openOptionsPage();
    });
  });
}

btnOpen.addEventListener('click', () => chrome.runtime.openOptionsPage());
btnCheck.addEventListener('click', async () => {
  btnCheck.disabled = true;
  btnCheck.textContent = '巡检中...';
  await chrome.runtime.sendMessage({ type: 'run-check' });
  await render();
});

render();
