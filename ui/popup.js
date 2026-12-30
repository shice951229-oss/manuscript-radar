import { webext } from '../lib/webext.js';
import { STAGES, canCheck } from '../lib/constants.js';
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
  const resp = await webext.runtime.sendMessage({ type: 'get-state' });
  if (!resp?.ok) throw new Error(resp?.error || '后台未响应');
  const { papers, settings, meta } = resp.state;
  const active = papers.filter((p) => p.stage !== 'paused');
  const reviewCount = active.filter((p) => (p.stage || classifyStage(p.status)) === 'review').length;
  const editorCount = active.filter((p) => ['editor', 'submitted'].includes(p.stage || classifyStage(p.status))).length;
  const attentionCount = active.filter((p) => ['action', 'revision', 'decision'].includes(p.stage || classifyStage(p.status)) || detectStall(p, settings)).length;

  lastEl.textContent = meta?.lastFullCheckAt ? `上次：${formatShortDate(meta.lastFullCheckAt)}` : settings.intervalMinutes ? '待首次巡检' : '仅手动巡检';
  btnCheck.disabled = !!resp.isChecking || !papers.some(canCheck);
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
  }).join('') || '<div class="muted pop-empty">打开控制台，从期刊库添加第一篇稿件。</div>';

  listEl.querySelectorAll('.pop-item').forEach((el) => {
    el.addEventListener('click', () => {
      const url = el.getAttribute('data-url');
      if (url && /^https:\/\//.test(url)) webext.tabs.create({ url });
      else webext.runtime.openOptionsPage();
    });
  });
}

btnOpen.addEventListener('click', async () => {
  try {
    await webext.runtime.openOptionsPage();
  } catch {
    await webext.tabs.create({ url: webext.runtime.getURL('ui/dashboard.html') });
  }
});
btnCheck.addEventListener('click', async () => {
  btnCheck.disabled = true;
  btnCheck.textContent = '巡检中...';
  try {
    const reply = await webext.runtime.sendMessage({ type: 'run-check' });
    if (!reply?.ok) throw new Error(reply?.error || '后台未响应');
    await render();
  } catch (err) {
    lastEl.textContent = err.message;
    btnCheck.textContent = '重试';
    btnCheck.disabled = false;
  }
});

render().catch(() => {
  lastEl.textContent = '后台未响应';
  listEl.textContent = '请打开控制台，在「设置与备份」中运行本机自检。';
  btnCheck.disabled = true;
});
