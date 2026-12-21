import { parseByPlatform } from './lib/parsers.js';

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen' || msg?.type !== 'parse-html') return false;
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(msg.html || '', 'text/html');
    const result = parseByPlatform(msg.platform, doc, msg.url || '', msg.meta || {});
    sendResponse({ ok: true, result });
  } catch (err) {
    sendResponse({ ok: false, error: err?.message || String(err) });
  }
  return true;
});
