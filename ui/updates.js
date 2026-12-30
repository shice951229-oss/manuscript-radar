import { webext } from '../lib/webext.js';
import { KEY, packageLink, releasePlatform, releaseView } from '../lib/releases.js';

const byId = id => document.getElementById(id);
const manifest = webext.runtime.getManifest();
const platform = releasePlatform(manifest, navigator.userAgentData?.platform || navigator.platform);
const platformLabel = { Windows: 'Windows', Safari: 'Safari', 'ego-lite': 'Chromium' }[platform];
const banner = byId('releaseBanner');
const status = byId('releaseStatus');
const check = byId('releaseCheck');
const auto = byId('releaseAuto');

function updateText(view) {
  const time = view.checkedAt ? ' · 上次核实 ' + new Date(view.checkedAt).toLocaleString('zh-CN', { hour12: false }) : '';
  if (view.issue) {
    const reason = { rate: 'GitHub 暂时限制请求', format: '发布信息格式异常' }[view.issue] || '未能连接 GitHub';
    return reason + '，暂时无法确认最新版本。' + (view.latest ? '上次查到 v' + view.latest + time : '请稍后重试。');
  }
  if (!view.latest) return view.enabled ? '尚未检查更新' : '已关闭自动检查，可随时手动检查。';
  if (view.newer) return '可更新至 v' + view.latest + (view.paused ? '（已暂缓提醒）' : '') + time;
  return (view.latest === view.installed ? '已是最新版本' : '当前没有更新的正式版') + time;
}

function link(url, text, primary = false) {
  const a = document.createElement('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = text;
  if (primary) a.className = 'btn btn-sm btn-primary';
  return a;
}

function render(view) {
  const download = packageLink(view, platform);
  const label = '下载 ' + platformLabel + ' 版';
  if (status) {
    auto.checked = view.enabled;
    auto.disabled = false;
    status.textContent = updateText(view);
    status.toggleAttribute('data-error', !!view.issue);
    byId('releasePage').href = view.page;
    const pkg = byId('releasePackage');
    pkg.hidden = !download;
    if (download) {
      pkg.href = download;
      pkg.textContent = label;
    } else pkg.removeAttribute('href');
  }
  banner.hidden = !view.show;
  if (!view.show) {
    banner.replaceChildren();
    return;
  }
  const info = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = '科研投稿雷达 v' + view.latest + ' 可用';
  const note = document.createElement('small');
  note.textContent = '当前 v' + view.installed + (platform === 'Safari'
    ? ' · 请先备份，再按发布说明更新 Safari 扩展。'
    : ' · 请先备份，覆盖原目录后重新加载，勿卸载。');
  info.append(title, note);
  const later = document.createElement('button');
  later.type = 'button';
  later.className = 'btn btn-sm';
  later.textContent = '7 天后提醒';
  later.addEventListener('click', () => {
    later.disabled = true;
    send('snooze', view.tag).finally(() => { later.disabled = false; });
  });
  banner.replaceChildren(info, link(view.page, '更新说明', !download));
  if (download) banner.append(link(download, label, true));
  banner.append(later);
}

async function send(action, value) {
  try {
    const reply = await webext.runtime.sendMessage({ type: 'release', action, value });
    if (!reply?.ok) throw new Error('unavailable');
    render(reply.update);
  } catch {
    if (!status) return;
    if (action === 'enabled') auto.checked = !value;
    status.textContent = '未能读取更新设置，请重新打开控制台。';
    status.setAttribute('data-error', '');
  }
}

if (status) {
  byId('releaseInstalled').textContent = 'v' + manifest.version;
  check.addEventListener('click', async () => {
    check.disabled = true;
    check.textContent = '正在检查…';
    await send('manual');
    check.disabled = false;
    check.textContent = '检查更新';
  });
  auto.addEventListener('change', async () => {
    auto.disabled = true;
    await send('enabled', auto.checked);
    auto.disabled = false;
  });
}

// Render cached releases immediately even when the network is slow.
webext.storage.onChanged?.addListener((changes, area) => {
  if (area === 'local' && changes[KEY]) render(releaseView(changes[KEY].newValue || {}, manifest.version));
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') send('auto');
});
send('status').then(() => send('auto'));
