import { parseByPlatform } from './parsers.js';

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

export function parseSnapshot(platform, html, url = '') {
  const doc = new DOMParser().parseFromString(sanitizeHtmlForParsing(html), 'text/html');
  return parseByPlatform(platform, doc, url);
}
