import { parseByPlatform } from './lib/parsers.js';

function sanitizeHtmlForParsing(rawHtml) {
  return String(rawHtml || '')
    // Strip <script>, <style>, and <noscript> blocks so textContent only sees visible content
    // and inline JS never triggers CSP noise or false regex matches (e.g. "Author Main Menu" in EM JS).
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '')
    // Strip inline event-handler attributes (onclick, onload, onerror, etc.) inside tags only.
    .replace(/<[a-z][a-z0-9:-]*\b[^>]*>/gi, (tag) =>
      tag.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    );
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen' || msg?.type !== 'parse-html') return false;
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(sanitizeHtmlForParsing(msg.html), 'text/html');
    const result = parseByPlatform(msg.platform, doc, msg.url || '', msg.meta || {});
    sendResponse({ ok: true, result });
  } catch (err) {
    sendResponse({ ok: false, error: err?.message || String(err) });
  }
  return true;
});
