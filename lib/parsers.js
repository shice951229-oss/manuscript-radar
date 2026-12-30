// Clean-room DOM parsers for all supported academic submission portals.
// Each parser returns { needLogin?: boolean, items: Array<{ manuscriptId, title, journal, status, submittedAt, updatedAt, url, note? }> }.

import { parseFlexibleDate } from './normalize.js';

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

const EM_FOLDER_RE = /Submissions Waiting for Author'?s Approval|Submissions Being Processed|Submissions Needing Revision|Submissions with a Decision|Revisions Being Processed|Submissions Sent Back to Author|Incomplete Submissions|New Submissions/i;
const EM_LOGIN_URL_RE = /(?:^|\/|[?&])(login|logon|signin|sso|oauth|authenticate)\b|login\.ashx|id\.elsevier\.com|orcid\.org\/signin/i;

export function parseEditorialManager(doc, url = '') {
  const bodyText = clean(doc.body?.innerText || doc.body?.textContent || '');
  const hasMenu = /Author Main Menu/i.test(bodyText);

  // Collect same-origin iframe URLs (EM default2.aspx is an iframe outer shell)
  const frames = [];
  for (const fr of Array.from(doc.querySelectorAll('iframe, frame'))) {
    const src = fr.getAttribute('src');
    if (!src || /^about:blank|^javascript:/i.test(src.trim())) continue;
    try {
      frames.push(new URL(src, url || 'https://www.editorialmanager.com/').href);
    } catch {}
  }

  // Parse EM submission table rows first so an authenticated list page is never misclassified.
  // Scan up to the first 6 rows for the real header row (some EM themes prepend a toolbar/filter row).
  const items = [];
  let foundSubmissionTable = false;
  const tables = Array.from(doc.querySelectorAll('table'));
  const sampleHeaders = [];
  const expandCells = (row) => {
    const direct = Array.from(row.children || []).filter((el) => el.tagName === 'TH' || el.tagName === 'TD');
    const list = direct.length >= 2 ? direct : Array.from(row.querySelectorAll('th, td'));
    const out = [];
    for (const el of list) {
      const text = clean(el.textContent);
      const span = Math.max(1, Math.min(8, Number(el.getAttribute?.('colspan')) || 1));
      out.push(text);
      for (let k = 1; k < span; k++) out.push('');
    }
    return out;
  };

  for (const tbl of tables) {
    const rows = Array.from(tbl.querySelectorAll('tr'));
    if (rows.length < 2) continue;
    let headerIdx = -1;
    let idxId = -1;
    let idxTitle = -1;
    let idxStatus = -1;
    let idxSub = -1;
    let idxUpd = -1;
    let idxDisp = -1;
    for (let hr = 0; hr < Math.min(rows.length, 6); hr++) {
      const headerCells = expandCells(rows[hr]).map((t) => t.toLowerCase());
      if (headerCells.length >= 3 && headerCells.length <= 15 && sampleHeaders.length < 2 && headerCells.join('').length < 260) {
        sampleHeaders.push(headerCells.filter(Boolean).slice(0, 6).join('/'));
      }
      if (headerCells.some((h) => h.length > 160)) continue;
      const idCol = headerCells.findIndex((h) => h.includes('manuscript number') || h.includes('ms. no') || h.includes('ms no') || h.includes('submission id'));
      const stCol = headerCells.findIndex((h) => h.includes('current status') || h === 'status');
      if (idCol !== -1 && stCol !== -1) {
        headerIdx = hr;
        idxId = idCol;
        idxTitle = headerCells.findIndex((h) => h.includes('title'));
        idxStatus = stCol;
        idxSub = headerCells.findIndex((h) => h.includes('initial date submitted') || h.includes('date submitted'));
        idxUpd = headerCells.findIndex((h) => h.includes('status date'));
        idxDisp = headerCells.findIndex((h) => h.includes('final disposition'));
        break;
      }
    }
    if (headerIdx === -1) continue;
    foundSubmissionTable = true;

    for (let i = headerIdx + 1; i < rows.length; i++) {
      const cells = expandCells(rows[i]);
      if (cells.length <= Math.max(idxId, idxStatus)) continue;
      const manuscriptId = cells[idxId] || '';
      const title = idxTitle >= 0 ? (cells[idxTitle] || '') : '';
      // Newly submitted EM manuscripts often have a blank "Manuscript Number" cell until assigned by the editorial office!
      if (!manuscriptId && !title) continue;
      if (/manuscript number|ms\.?\s*no|no\s+data/i.test(manuscriptId) || manuscriptId.length > 64) continue;
      if (/^title$/i.test(title)) continue;
      const status = cells[idxStatus] + (idxDisp >= 0 && cells[idxDisp] ? ` (${cells[idxDisp]})` : '');
      if (!status || /^current status$/i.test(status)) continue;
      items.push({
        manuscriptId,
        title,
        status,
        submittedAt: idxSub >= 0 ? parseFlexibleDate(cells[idxSub]) : null,
        updatedAt: idxUpd >= 0 ? parseFlexibleDate(cells[idxUpd]) : null,
        url,
      });
    }
  }

  // Only short-circuit as a submission list when we actually extracted rows.
  // If 0 rows were found AND Author Main Menu is present, fall through to scan all folders!
  if (foundSubmissionTable && items.length > 0) {
    return { needLogin: false, foundTable: true, frames, items, debug: `tables=${tables.length} items=${items.length}` };
  }

  // Detect Author Main Menu folder links & counts
  const folders = [];
  if (hasMenu || Array.from(doc.querySelectorAll('a')).some(a => EM_FOLDER_RE.test(clean(a.textContent)))) {
    const links = Array.from(doc.querySelectorAll('a'));
    for (const a of links) {
      const t = clean(a.textContent);
      if (EM_FOLDER_RE.test(t)) {
        const rawHref = (a.getAttribute('href') || '').trim();
        const jsHref = /^javascript:/i.test(rawHref)
          ? (rawHref.match(/['"]([^'"]+\.(?:asp|aspx|ashx)[^'"]*)['"]/i)?.[1] || '')
          : rawHref;
        if (!jsHref) continue;
        try {
          const resolved = new URL(jsHref, url).href;
          if (/^https?:/i.test(resolved)) {
            folders.push({ label: t, url: resolved });
          }
        } catch {}
      }
    }
    if (folders.length) return {
      needLogin: false,
      isMenu: true,
      folders,
      frames,
      items: [],
      debug: `menu folders=${folders.length} tables=${tables.length}`,
    };
  }

  if (foundSubmissionTable) {
    return {
      needLogin: false,
      foundTable: true,
      frames,
      items: [],
      debug: `tables=${tables.length} items=0 hdr=[${sampleHeaders.join('; ')}]`,
    };
  }

  // Detect explicit login walls, login iframes, expired sessions, or logged-out outer shell
  const hasLoginForm = !!doc.querySelector(
    'input[name="username"], input[name="password"], input[name="authorLogin"], input[type="password"], button[data-testid*="login" i]'
  );
  const hasLoginIframe = frames.some((f) => EM_LOGIN_URL_RE.test(f));
  const hasLogout = /\b(log\s*out|sign\s*out)\b/i.test(bodyText);
  const navLinks = Array.from(doc.querySelectorAll('a, button')).map((el) => clean(el.textContent));
  const hasLoginLink = navLinks.some((t) => /^(login|log in|sign in)$/i.test(t));
  const hasSessionExpired = /session (?:has )?expired|timed out|please log ?in again|enter your username and password|sign in with your elsevier/i.test(bodyText);
  const isLoginUrl = EM_LOGIN_URL_RE.test(url);

  if (doc.querySelector('#LoginViaOrcid')) return { needLogin: true, linkedRecord: true, frames, items: [] };
  const orcidEntry = !!doc.querySelector('#orcidIdentityLoginButton, #orcidAuthenticationLoginLinkCell a, a[href*="OrcidPopUp.aspx" i]');
  const linkRequired = /(?:could not|unable to) (?:find|match).{0,55}ORCID|link your ORCID iD to an existing/i.test(bodyText)
    && !doc.querySelector('#noOrcidMatchGuidanceTextDiv.hideElement');
  const challenge = /verify you are human|enter (?:the |your )?verification code|人机验证|请输入验证码/i.test(bodyText);
  if (linkRequired || challenge) return { needLogin: true, frames, linkRequired, challenge, items: [] };
  if (orcidEntry || hasLoginForm || hasLoginIframe || hasSessionExpired || isLoginUrl || (hasLoginLink && !hasLogout)) {
    return { needLogin: true, frames, items: [] };
  }

  // Neither a login page, nor Author Main Menu, nor a submissions table (e.g. unloaded iframe shell)
  return { needLogin: false, emptyShell: true, frames, items: [] };
}

export function parseSnappDetail(doc, url = '') {
  const body = clean(doc.body?.innerText || doc.body?.textContent || '');
  if (url.includes('idp') || /Log in,\s*or register|登录[，,\s]*或注册/i.test(body)) {
    return { needLogin: true, items: [] };
  }
  if ((/Not Found|未找到/i.test(body)) && !/CURRENT STATUS|当前状态/i.test(body)) {
    return { needLogin: false, notFound: true, items: [] };
  }

  let status = '';
  const mStatus = body.match(/CURRENT STATUS\s+(?:Last update:\s*([^\n]+?)\s+)?(Your submission is in peer review|You have an editor assessing your submission|We've received your submission and are now running technical checks|Editorial assignment|[^.]{3,80})/i);
  const mUpdate = body.match(/(?:Last update:|最后更新[：:])\s*([0-9]{1,2}\s+[A-Za-z]+\s+[0-9]{4}|[0-9]{4}\s*年\s*[0-9]{1,2}\s*月\s*[0-9]{1,2}\s*日?)/i);
  const mId = url.match(/submission-details\/([0-9a-f-]{36})/i);
  const h1 = clean(doc.querySelector('h1')?.textContent || '');

  // Map friendly Snapp phrases (EN + browser auto-translated ZH; concise reviewer counts only)
  if (/in peer review|正在同行评审中|同行评审中/i.test(body)) {
    const notes = [];
    const mInv = body.match(/invited\s+(more than\s+)?(\d+)\s+reviewer\(s\)|邀请了(超过\s*)?(\d+)\s*位审稿人/i);
    const mAcc = body.match(/(\d+)\s+reviewer\(s\)\s+(?:that\s+)?have\s+accepted|已有\s*(\d+)\s*位审稿人接受/i);
    const mRep = body.match(/received\s+(\d+)\s+reviewer\s+report\(s\)|已收到\s*(\d+)\s*份审稿人报告/i);
    if (mInv) {
      const more = mInv[1] || (mInv[3] ? 'more than ' : '');
      const n = mInv[2] || mInv[4];
      notes.push(`invited ${more}${n} reviewer(s)`);
    }
    if (mAcc) notes.push(`${mAcc[1] || mAcc[2]} accepted to review`);
    if (mRep) notes.push(`${mRep[1] || mRep[2]} report(s) received`);
    status = 'Peer review' + (notes.length ? ` — ${notes.join('; ')}` : '');
  } else if (/editor assessing your submission|With editor\s*-\s*in progress|编辑正在评估|编辑已分配|正在由编辑评估/i.test(body)) {
    status = 'With editor';
  } else if (/running technical checks|Technical check\s*-\s*in progress|正在进行技术检查|技术检查\s*-\s*进行中/i.test(body)) {
    status = 'Technical checks';
  } else if (/Editorial assignment\s*-\s*in progress|编辑分配\s*-\s*进行中/i.test(body)) {
    status = 'Editorial assignment';
  } else if (/recommended for transfer|建议转投/i.test(body)) {
    status = 'Recommended for transfer';
  } else if (/submission rejected|has been rejected|已被拒稿|稿件已拒/i.test(body)) {
    status = 'Submission rejected';
  } else if (/has been accepted|已被接收|已录用/i.test(body)) {
    status = 'Accepted';
  } else if (mStatus?.[2]) {
    status = clean(mStatus[2]);
  }

  if (!status) return { needLogin: false, emptyShell: true, items: [] };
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

  // Match ONLY real status sentences — never bare step labels from the static 7-step progress bar
  // ("1. Initial Validation ... 5. Review Finalized 6. Final Validation 7. Final Decision").
  let status = '';
  if (/in the initial validation stage|initial validation\s+in\s+progress/i.test(body)) {
    status = 'Initial Validation';
  } else if (/in the editorial assignment stage|appointing an editor|editorial assignment\s+in\s+progress/i.test(body)) {
    status = 'Editorial Assignment';
  } else if (/in the independent review stage|independent review\s+in\s+progress/i.test(body)) {
    status = 'Independent Review';
  } else if (/in the interactive review stage|interactive review\s+(?:is\s+open|in\s+progress)|interactive review forum\s+is\s+now\s+open/i.test(body)) {
    status = 'Interactive Review';
  } else if (/review\s+(?:has\s+been|is\s+now)\s+finalized|in the review finalized stage/i.test(body)) {
    status = 'Review Finalized';
  } else if (/in the final validation stage|undergoing final validation/i.test(body)) {
    status = 'Final Validation';
  } else if (/manuscript\s+has\s+been\s+accepted|accepted\s+for\s+publication/i.test(body)) {
    status = 'Accepted';
  } else if (/manuscript\s+has\s+been\s+rejected|has\s+been\s+declined|rejected\s+for\s+publication/i.test(body)) {
    status = 'Rejected';
  } else {
    // Fallback: inspect ONLY the explicitly active progress-bar step element (not the whole bar)
    const activeStep = doc.querySelector('[aria-current="step"], .step.active, .active-step, li.active, .current-stage');
    const stepText = clean(activeStep?.textContent || '').replace(/^\d+\.\s*/, '');
    if (/^(Initial Validation|Editorial Assignment|Independent Review|Interactive Review|Review Finalized|Final Validation|Final Decision)$/i.test(stepText)) {
      status = stepText;
    }
  }

  if (!status) return { needLogin: false, emptyShell: true, items: [] };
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
  const bodyText = clean(doc.body?.innerText || doc.body?.textContent || '');
  const hasLogout = /\b(log\s*out|sign\s*out)\b/i.test(bodyText);
  // ScholarOne logged-in pages sometimes keep hidden login/password fields in the DOM;
  // only treat as needLogin when there is no visible Log Out link.
  if (!hasLogout && doc.querySelector('input[type="password"], input[name="USERID" i], input#USERID, #logInButton')) {
    return { needLogin: true, items: [] };
  }
  const rows = Array.from(doc.querySelectorAll('table tr'));
  const specificStatusRe = /\b(Awaiting Admin Processing|Awaiting [A-Z]+ (?:Assignment|Decision|Scores|Recommendation)|Returned by (?:Administrator|Editorial Office|Editor)(?:\s+on\s+[0-9]{1,2}-[A-Za-z]{3}-[0-9]{4})?|Returned to Author|Sent Back to Author|Under Review|Peer review|With Editor|Major Revision|Minor Revision|Awaiting Revision|Accepted|Rejected|Editor Invited)\b/i;
  const fallbackStatusRe = /\b(Unsubmitted|Revision|Checking|In Progress|Decision|Submitted|Draft)\b/i;
  for (const tr of rows) {
    const cells = Array.from(tr.querySelectorAll('td')).map((td) => clean(td.textContent));
    if (cells.length < 3) continue;
    const joined = cells.join(' | ');
    const st = joined.match(specificStatusRe) || joined.match(fallbackStatusRe);
    if (!st) continue;
    const idMatch = joined.match(/\b([A-Z]{2,}-[A-Z0-9]{2,}-\d{2,}(?:-[A-Z0-9]+)?)\b/);
    const id = idMatch ? idMatch[1] : (cells.find((c) => /[A-Z]{2,}[-/:]\d{2,}|\d{5,}/i.test(c)) || '');
    const title = cells.reduce((best, c) => (c.length > best.length && c.length < 260 ? c : best), '');
    // Prefer an explicit status date (e.g. "Returned by Administrator on 22-Dec-2026") over CREATED date.
    const retDate = joined.match(/Returned\s+(?:by\s+[^|]+?\s+)?on\s+([0-9]{1,2}-[A-Za-z]{3}-[0-9]{4}|[0-9]{1,2}\s+[A-Za-z]+\s+[0-9]{4})/i);
    const rawStatus = clean(st[1]);
    const cleanStatus = /Returned by/i.test(rawStatus) && /\bDraft\b/i.test(joined)
      ? `${rawStatus.replace(/\s+on\s+.+$/i, '')} (Draft)`
      : rawStatus;
    items.push({
      manuscriptId: id,
      title,
      status: cleanStatus,
      updatedAt: parseFlexibleDate(retDate ? retDate[1] : joined),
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
