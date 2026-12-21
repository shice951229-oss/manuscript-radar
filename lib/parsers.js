// Clean-room DOM parsers for all supported academic submission portals.
// Each parser returns { needLogin?: boolean, items: Array<{ manuscriptId, title, journal, status, submittedAt, updatedAt, url, note? }> }.

import { parseFlexibleDate } from './normalize.js';

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

export function parseEditorialManager(doc, url = '') {
  const bodyText = clean(doc.body?.innerText || doc.body?.textContent || '');
  const hasLoginForm = !!doc.querySelector('input[name="username"], input[name="password"], input[name="authorLogin"]');
  if (hasLoginForm && !bodyText.includes('Submissions Being Processed') && !bodyText.includes('Author Main Menu')) {
    return { needLogin: true, items: [] };
  }

  // Detect Author Main Menu folder links & counts
  const folders = [];
  if (bodyText.includes('Author Main Menu')) {
    const links = Array.from(doc.querySelectorAll('a'));
    for (const a of links) {
      const t = clean(a.textContent);
      if (/Submissions Being Processed|Submissions Needing Revision|Submissions with a Decision|Revisions Being Processed/i.test(t)) {
        const href = a.getAttribute('href');
        if (href) {
          try {
            folders.push({ label: t, url: new URL(href, url).href });
          } catch {}
        }
      }
    }
    return { needLogin: false, isMenu: true, folders, items: [] };
  }

  // Parse EM submission table rows
  const items = [];
  const tables = Array.from(doc.querySelectorAll('table'));
  for (const tbl of tables) {
    const rows = Array.from(tbl.querySelectorAll('tr'));
    if (rows.length < 2) continue;
    const headerCells = Array.from(rows[0].querySelectorAll('th, td')).map((c) => clean(c.textContent).toLowerCase());
    const idxId = headerCells.findIndex((h) => h.includes('manuscript number'));
    const idxTitle = headerCells.findIndex((h) => h.includes('title'));
    const idxStatus = headerCells.findIndex((h) => h.includes('current status'));
    const idxSub = headerCells.findIndex((h) => h.includes('initial date submitted') || h.includes('date submitted'));
    const idxUpd = headerCells.findIndex((h) => h.includes('status date'));
    const idxDisp = headerCells.findIndex((h) => h.includes('final disposition'));

    if (idxId === -1 || idxStatus === -1) continue;

    for (let i = 1; i < rows.length; i++) {
      const cells = Array.from(rows[i].querySelectorAll('td')).map((c) => clean(c.textContent));
      if (cells.length <= Math.max(idxId, idxStatus)) continue;
      const manuscriptId = cells[idxId];
      if (!manuscriptId || manuscriptId.toLowerCase().includes('manuscript number')) continue;
      const status = cells[idxStatus] + (idxDisp >= 0 && cells[idxDisp] ? ` (${cells[idxDisp]})` : '');
      items.push({
        manuscriptId,
        title: idxTitle >= 0 ? cells[idxTitle] : '',
        status,
        submittedAt: idxSub >= 0 ? parseFlexibleDate(cells[idxSub]) : null,
        updatedAt: idxUpd >= 0 ? parseFlexibleDate(cells[idxUpd]) : null,
        url,
      });
    }
  }
  return { needLogin: false, items };
}

export function parseSnappDetail(doc, url = '') {
  const body = clean(doc.body?.innerText || doc.body?.textContent || '');
  if (url.includes('idp') || /Log in,\s*or register/i.test(body)) {
    return { needLogin: true, items: [] };
  }
  if (/Not Found/i.test(body) && !/CURRENT STATUS/i.test(body)) {
    return { needLogin: false, notFound: true, items: [] };
  }

  let status = '';
  const mStatus = body.match(/CURRENT STATUS\s+(?:Last update:\s*([^\n]+?)\s+)?(Your submission is in peer review|You have an editor assessing your submission|We've received your submission and are now running technical checks|Editorial assignment|[^.]{3,80})/i);
  const mUpdate = body.match(/Last update:\s*([0-9]{1,2}\s+[A-Za-z]+\s+[0-9]{4})/i);
  const mId = url.match(/submission-details\/([0-9a-f-]{36})/i);
  const h1 = clean(doc.querySelector('h1')?.textContent || '');

  // Map friendly Snapp phrases
  if (/in peer review/i.test(body)) {
    const revNote = body.match(/The editor has invited[^.]+|There are \d+ reviewer\(s\) that have accepted[^.]+/gi);
    status = 'Peer review' + (revNote ? ` — ${revNote.slice(0, 2).join('; ')}` : '');
  } else if (/editor assessing your submission|With editor\s*-\s*in progress/i.test(body)) {
    status = 'With editor';
  } else if (/running technical checks|Technical check\s*-\s*in progress/i.test(body)) {
    status = 'Technical checks';
  } else if (/Editorial assignment\s*-\s*in progress/i.test(body)) {
    status = 'Editorial assignment';
  } else if (/recommended for transfer/i.test(body)) {
    status = 'Recommended for transfer';
  } else if (/rejected/i.test(body)) {
    status = 'Submission rejected';
  } else if (mStatus?.[2]) {
    status = clean(mStatus[2]);
  }

  if (!status) return { needLogin: false, items: [] };
  return {
    needLogin: false,
    items: [{
      manuscriptId: mId ? mId[1] : '',
      title: h1,
      status,
      updatedAt: mUpdate ? parseFlexibleDate(mUpdate[1]) : null,
      url,
    }],
  };
}

export function parseSnDashboard(doc, url = '') {
  const body = clean(doc.body?.innerText || doc.body?.textContent || '');
  if (url.includes('idp') || /Log in,\s*or register/i.test(body)) {
    return { needLogin: true, items: [] };
  }
  const items = [];
  // Each card in SN unified dashboard usually has list item / article / card structure
  const cards = Array.from(doc.querySelectorAll('li, article, [class*="submission"]'));
  const seen = new Set();
  for (const el of cards) {
    const text = clean(el.innerText || el.textContent);
    if (!text || text.length < 30 || text.length > 900) continue;
    const updMatch = text.match(/Updated\s+(today|yesterday|\d+\s+(?:day|week|month)s?\s+ago|\d{1,2}\s+[A-Za-z]+\s+\d{4})/i);
    if (!updMatch) continue;
    const titleEl = el.querySelector('h2, h3, h4, a');
    const title = clean(titleEl?.textContent || '');
    if (!title || title.length < 15 || seen.has(title)) continue;
    const statusMatch = text.match(/(Peer review|With editor|Technical checks|Editorial assignment|Submission rejected|Recommended for transfer[^.]*\.?|Transfer completed|Accepted|Decision in progress)/i);
    if (!statusMatch) continue;
    seen.add(title);
    items.push({
      title,
      status: clean(statusMatch[1]),
      updatedAt: parseFlexibleDate(updMatch[1]),
      url,
    });
  }
  return { needLogin: false, items };
}

export function parseWileyDashboard(doc, url = '') {
  const body = clean(doc.body?.innerText || doc.body?.textContent || '');
  if (/Sign in|Log in/i.test(doc.title || '') || (!body.includes('My dashboard') && !body.includes('Manuscript ID:'))) {
    return { needLogin: true, items: [] };
  }
  const items = [];
  const blocks = body.split(/Manuscript ID:\s*/i);
  for (let i = 1; i < blocks.length; i++) {
    const prev = blocks[i - 1];
    const curr = blocks[i];
    const idMatch = curr.match(/^([A-Z0-9-]+)/i);
    if (!idMatch) continue;
    const manuscriptId = idMatch[1];
    const pubMatch = curr.match(/Publication:\s*([A-Za-z &]+?)(?:\s+This submission|\s+Issue:|\s+Learn about|\s+Submitted|\s+Submission owner)/i);
    const subMatch = curr.match(/Submitted\s+(\d{1,2}\s+[A-Za-z]+\s+\d{4})/i);
    const statusMatch = prev.match(/(Under Review|Editor Assignment in Progress|Reviewers Invited|Awaiting Revision|Major Revision|Minor Revision|Accepted|Published|Rejected)\s*$/i);
    const titleSlice = prev.slice(Math.max(0, prev.length - 260)).replace(/(Under Review|Editor Assignment in Progress|Reviewers Invited|Awaiting Revision|Major Revision|Minor Revision|Accepted|Published|Rejected)\s*$/i, '');
    const title = clean(titleSlice.replace(/^.*?(Submission Overview|Manage Article|Filter by journal|\d+ articles)\s*/i, ''));
    if (!statusMatch) continue;
    items.push({
      manuscriptId,
      journal: pubMatch ? clean(pubMatch[1]) : '',
      title,
      status: clean(statusMatch[1]),
      submittedAt: subMatch ? parseFlexibleDate(subMatch[1]) : null,
      updatedAt: null,
      url,
    });
  }
  return { needLogin: false, items };
}

export function parseFrontiers(doc, url = '') {
  const body = clean(doc.body?.innerText || doc.body?.textContent || '');
  if (!!doc.querySelector('input[type="password"]') || /Sign in to Frontiers/i.test(body)) {
    return { needLogin: true, items: [] };
  }
  const mId = body.match(/Manuscript ID:\s*(\d+)/i) || url.match(/\/review\/(\d+)/);
  const mReceived = body.match(/Received on:\s*(\d{1,2}\s+[A-Za-z]+\s+\d{4})/i);

  let status = '';
  if (/in the editorial assignment stage/i.test(body)) status = 'Editorial Assignment';
  else if (/independent review stage/i.test(body)) status = 'Independent Review';
  else if (/interactive review stage/i.test(body)) status = 'Interactive Review';
  else if (/review finalized/i.test(body)) status = 'Review Finalized';
  else if (/final validation/i.test(body)) status = 'Final Validation';
  else if (/has been accepted/i.test(body)) status = 'Accepted';
  else if (/rejected/i.test(body)) status = 'Rejected';
  else if (/initial validation/i.test(body)) status = 'Initial Validation';

  if (!status) return { needLogin: false, items: [] };
  return {
    needLogin: false,
    items: [{
      manuscriptId: mId ? mId[1] : '',
      status,
      submittedAt: mReceived ? parseFlexibleDate(mReceived[1]) : null,
      updatedAt: null,
      url,
    }],
  };
}

export function parseGenericTable(doc, url = '') {
  const items = [];
  if (doc.querySelector('input[type="password"]')) return { needLogin: true, items: [] };
  const rows = Array.from(doc.querySelectorAll('table tr'));
  for (const tr of rows) {
    const cells = Array.from(tr.querySelectorAll('td')).map((td) => clean(td.textContent));
    if (cells.length < 3) continue;
    const joined = cells.join(' | ');
    const st = joined.match(/\b(Under Review|Peer review|With Editor|Submitted|Accepted|Rejected|Revision|Checking|Awaiting Revision|In Progress|Decision|Editor Invited)\b/i);
    if (!st) continue;
    const id = cells.find((c) => /[A-Z]{2,}[-/:]\d{2,}|\d{5,}/i.test(c)) || '';
    const title = cells.reduce((best, c) => (c.length > best.length && c.length < 260 ? c : best), '');
    items.push({
      manuscriptId: id,
      title,
      status: st[1],
      updatedAt: parseFlexibleDate(joined),
      url,
    });
  }
  return { needLogin: false, items };
}

export function parseByPlatform(platform, doc, url = '') {
  switch (platform) {
    case 'em': return parseEditorialManager(doc, url);
    case 'snapp':
      return url.includes('/submission-details/') ? parseSnappDetail(doc, url) : parseSnDashboard(doc, url);
    case 'wiley': return parseWileyDashboard(doc, url);
    case 'frontiers': return parseFrontiers(doc, url);
    case 'karger':
    case 'generic':
    default: return parseGenericTable(doc, url);
  }
}
