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
  lastEl.title = lastEl.textContent;
  btnCheck.disabled = !!resp.isChecking || !papers.some(canCheck);
  btnCheck.textContent = resp.isChecking ? '巡检中...' : '立即巡检';

  statsEl.innerHTML = `
    <div class="pop-stat"><b>${active.length}</b><span>活跃在投</span></div>
    <div class="pop-stat"><b class="review">${reviewCount}</b><span>外审中</span></div>
    <div class="pop-stat"><b class="editor">${editorCount}</b><span>编辑/提交</span></div>
    <div class="pop-stat"><b class="${attentionCount ? 'attention' : 'clear'}">${attentionCount}</b><span>待关注</span></div>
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
    const tone = stall ? STAGES.decision : st;
    const status = esc(p.status || st.label);
    const owner = esc(String(p.ownerLabel ?? '').trim());
    return `
      <button type="button" class="pop-item ${p.unseen ? 'pinned' : ''}" data-url="${esc(p.checkUrl || '')}">
        <span class="pop-item-top">
          ${p.unseen ? '<span class="badge badge-new">新</span>' : ''}
          <span class="pop-journal pop-clip" title="${esc(p.journal)}">${esc(p.journal)}</span>
          <span class="badge pop-stage" style="--stage-fg:${tone.color};--stage-bg:${tone.bg}" title="${esc(stall?.reason || st.label)}">${esc(stall ? '停滞预警' : st.label)}</span>
        </span>
        <span class="pop-title pop-clip" title="${esc(p.title)}">${esc(p.title || '—')}</span>
        <span class="pop-meta">
          ${owner ? `<span class="pop-owner pop-clip" title="${owner}">${owner}</span><span aria-hidden="true">·</span>` : ''}
          <span class="pop-status pop-clip" title="${status}">${status}</span>
          <span class="pop-date">${formatShortDate(p.updatedAt || p.submittedAt)}</span>
        </span>
      </button>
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
    lastEl.title = err.message;
    btnCheck.textContent = '重试';
    btnCheck.disabled = false;
  }
});

render().catch(() => {
  lastEl.textContent = '后台未响应';
  listEl.textContent = '请打开控制台，在「设置与备份」中运行本机自检。';
  btnCheck.disabled = true;
});
