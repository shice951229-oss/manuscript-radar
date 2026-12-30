import { webext } from './webext.js';
import { parseSnapshot } from './snapshot.js';

let opening;
async function openParser() {
  if (!webext.offscreen?.createDocument) {
    throw new Error('此浏览器缺少 HTML 解析环境，请加载与浏览器对应的扩展版本。');
  }
  if (webext.runtime.getContexts) {
    const contexts = await webext.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    if (contexts.length) return;
  } else if (await webext.offscreen.hasDocument?.()) {
    return;
  }
  await webext.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['DOM_PARSER'],
    justification: 'Parse submission status pages locally without opening a visible tab.',
  });
}

export async function parseHtml(platform, html, url) {
  // The Safari build runs a nonpersistent background document. An MV3
  // service worker in ego lite has no DOM, so it uses an offscreen document.
  if (typeof DOMParser === 'function') return parseSnapshot(platform, html, url);
  opening ??= openParser().finally(() => { opening = undefined; });
  await opening;
  const res = await webext.runtime.sendMessage({ target: 'offscreen', type: 'parse-html', platform, html, url });
  if (!res?.ok) throw new Error(res?.error || '无法解析投稿状态页面');
  return res.result;
}
