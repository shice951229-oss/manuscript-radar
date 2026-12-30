import { webext } from './lib/webext.js';
import { parseSnapshot } from './lib/snapshot.js';

webext.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen' || msg?.type !== 'parse-html') return false;
  try {
    const result = parseSnapshot(msg.platform, msg.html, msg.url);
    sendResponse({ ok: true, result });
  } catch (err) {
    sendResponse({ ok: false, error: err?.message || String(err) });
  }
  return true;
});
