import { isOriginAllowed } from './lib/constants.js';
import { getAllState, ensureSeeded, recordPaperStatus, recordPaperError, appendLog, setMeta, saveSettings } from './lib/store.js';
import { getAccountSecret } from './lib/vault.js';
import { isMatchingTitle } from './lib/normalize.js';
import {
  fillOrcidLoginForm,
  fillStandardLoginForm,
  extractFullHtmlSnapshot,
  clickOrcidAuthorizeButton,
  clickSnappOrcidButton,
  clickScholarOneAuthorTab,
  clickEmFolderLink,
  triggerEmOrcidLogin,
  extractEmOrcidCallback,
  submitEmOrcidForm,
  getPageAuthState,
} from './content/autofill.js';

const ALARM_NAME = 'mr-auto-check';
let isChecking = false;
let checkingStartedAt = 0;

async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (existing.length) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['DOM_PARSER'],
    justification: 'Parse HTML snapshots silently from academic submission portals.',
  });
}

async function parseHtml(platform, html, url) {
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'parse-html',
    platform,
    html,
    url,
  });
  if (!res?.ok) throw new Error(res?.error || 'HTML parse failed');
  return res.result;
}

async function syncAlarm() {
  const { settings } = await getAllState();
  await chrome.alarms.clear(ALARM_NAME);
  if (settings.intervalMinutes > 0) {
    chrome.alarms.create(ALARM_NAME, { periodInMinutes: settings.intervalMinutes });
  }
}

async function updateBadge() {
  const { papers } = await getAllState();
  const actionCount = papers.filter((p) => ['action', 'revision', 'decision'].includes(p.stage)).length;
  const unseenCount = papers.filter((p) => p.unseen).length;
  const count = actionCount || unseenCount;
  if (count > 0) {
    await chrome.action.setBadgeText({ text: String(count) });
    await chrome.action.setBadgeBackgroundColor({ color: actionCount > 0 ? '#dc2626' : '#0284c7' });
  } else {
    await chrome.action.setBadgeText({ text: '' });
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function silentFetchHtml(url) {
  const resp = await fetch(url, {
    method: 'GET',
    credentials: 'include',
    redirect: 'follow',
  });
  const html = await resp.text();
  return { ok: resp.ok, status: resp.status, url: resp.url || url, html };
}

const EM_FOLDER_TARGET_RE = /Submissions Waiting for Author'?s Approval|Submissions Being Processed|Submissions Needing Revision|Submissions with a Decision|Revisions Being Processed|Submissions Sent Back to Author|Incomplete Submissions|New Submissions/i;
const EM_LOGIN_FRAME_RE = /(?:^|\/|[?&])(login|logon|signin|sso|oauth|authenticate)\b|login\.ashx|id\.elsevier\.com|orcid\.org\/signin/i;

function normalizeMsId(id) {
  return String(id || '').replace(/[\u200B-\u200D\uFEFF\s]+/g, '').toLowerCase();
}

function stripRevisionSuffix(id) {
  return normalizeMsId(id).replace(/r\d+$/i, '');
}

async function fetchEmFoldersSilent(folders) {
  const targets = folders.filter((f) => EM_FOLDER_TARGET_RE.test(f.label) && !/\(\s*0\s*\)\s*$/.test(f.label));
  const collected = [];
  for (const folder of targets) {
    const sub = await silentFetchHtml(folder.url);
    if (!sub.ok) continue;
    const subParsed = await parseHtml('em', sub.html, sub.url);
    if (subParsed.needLogin) return { needLogin: true, items: [] };
    collected.push(...(subParsed.items || []));
  }
  return { needLogin: false, items: collected };
}

/** Attempt 100% silent HTTP fetch (no tab/window created at all). Returns matched item or null if login/JS is needed. */
async function trySilentFetch(paper) {
  if (!paper.checkUrl || !isOriginAllowed(paper.checkUrl)) return null;
  // Wiley, ScholarOne, and Frontiers Review Forum are JS-rendered SPAs; skip straight to silent background worker tab.
  if (paper.platform === 'wiley' || paper.platform === 'frontiers' || /manuscriptcentral\.com/i.test(paper.checkUrl)) return null;

  try {
    const res = await silentFetchHtml(paper.checkUrl);
    if (!res.ok) return null;
    let parsed = await parseHtml(paper.platform, res.html, res.url);

    // EM default2.aspx is an iframe outer shell — follow same-origin iframe or probe AuthorMainMenu.aspx directly
    if (paper.platform === 'em' && (parsed.emptyShell || (!parsed.isMenu && !(parsed.items || []).length && !parsed.needLogin))) {
      const candidates = [...(parsed.frames || [])];
      try {
        const directMenu = new URL('AuthorMainMenu.aspx', paper.checkUrl).href;
        if (!candidates.includes(directMenu)) candidates.push(directMenu);
      } catch {}
      for (const frameUrl of candidates) {
        if (EM_LOGIN_FRAME_RE.test(frameUrl)) return null;
        if (!isOriginAllowed(frameUrl)) continue;
        const frRes = await silentFetchHtml(frameUrl);
        if (!frRes.ok) continue;
        const frParsed = await parseHtml('em', frRes.html, frRes.url);
        if (frParsed.needLogin) return null;
        if (frParsed.isMenu || (frParsed.items || []).length) {
          parsed = frParsed;
          break;
        }
      }
    }

    // For EM Author Main Menu, silently fetch inner folder pages
    if (paper.platform === 'em' && parsed.isMenu && parsed.folders?.length) {
      parsed = await fetchEmFoldersSilent(parsed.folders);
    }

    if (parsed.needLogin || parsed.emptyShell) return null;
    const match = findMatchingItem(paper, parsed.items || []);
    return match ? { match, parsed } : null;
  } catch {
    return null;
  }
}

function findMatchingItem(paper, items) {
  if (!items || !items.length) return null;
  const targetId = normalizeMsId(paper.manuscriptId);
  if (targetId && !targetId.startsWith('pending')) {
    const byId = items.find((it) => normalizeMsId(it.manuscriptId) === targetId);
    if (byId) return byId;
    const baseTarget = stripRevisionSuffix(targetId);
    if (baseTarget) {
      const byBase = items.find((it) => stripRevisionSuffix(it.manuscriptId) === baseTarget);
      if (byBase) return byBase;
    }
  }
  if (paper.title) {
    const byTitle = items.find((it) => isMatchingTitle(it.title, paper.title));
    if (byTitle) return byTitle;
  }
  if (items.length === 1) {
    const onlyId = normalizeMsId(items[0].manuscriptId);
    if (!targetId || targetId.startsWith('pending') || !onlyId) return items[0];
  }
  return null;
}

async function waitForTabComplete(tabId, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error('后台检查窗口已关闭');
    if (tab.status === 'complete') return tab;
    await sleep(400);
  }
  return chrome.tabs.get(tabId).catch(() => null);
}

async function extractAndParse(tabId, platform) {
  const snap = await safeExtractTab(tabId);
  const parsed = await parseHtml(platform, snap.html, snap.url);
  return { snap, parsed };
}

async function waitForEmReady(tabId, timeoutMs = 15000) {
  const start = Date.now();
  let last = await extractAndParse(tabId, 'em');
  while (last.parsed.emptyShell && Date.now() - start < timeoutMs) {
    await sleep(800);
    last = await extractAndParse(tabId, 'em');
  }
  return last;
}

async function waitForSnappReady(tabId, timeoutMs = 18000) {
  const start = Date.now();
  let last = await extractAndParse(tabId, 'snapp');
  while (last.parsed.emptyShell && Date.now() - start < timeoutMs) {
    await sleep(900);
    last = await extractAndParse(tabId, 'snapp');
  }
  return last;
}

async function waitForTableItems(tabId, platform, timeoutMs = 14000) {
  const start = Date.now();
  let last = await extractAndParse(tabId, platform);
  while (
    !last.parsed.needLogin
    && !last.parsed.notFound
    && !(last.parsed.items || []).length
    && Date.now() - start < timeoutMs
  ) {
    await sleep(900);
    last = await extractAndParse(tabId, platform);
  }
  return last;
}

async function safeExtractTab(tabId) {
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: extractFullHtmlSnapshot,
    });
    return res?.result || { url: '', html: '' };
  } catch (err) {
    const msg = err?.message || String(err);
    if (/error page/i.test(msg)) {
      const t = await chrome.tabs.get(tabId).catch(() => null);
      let where = '';
      try {
        if (t?.url) {
          const u = new URL(t.url);
          where = `${u.hostname}${u.pathname}`;
        }
      } catch {}
      const e = new Error(`目标网站返回错误页或重定向循环${where ? `（${where}）` : ''}，请稍后重试`);
      e.isErrorPage = true;
      e.errorUrl = t?.url || '';
      throw e;
    }
    throw err;
  }
}

const SN_AUTH_COOKIE_NAMES = ['idp_session', 'idp_session_http', 'idp_marker', 'csrf-token', 'idp_remember', 'session'];
const SN_COOKIE_DOMAINS = ['springernature.com', 'nature.com', 'springer.com', 'biomedcentral.com'];

async function clearSnAuthCookies() {
  if (!chrome.cookies?.remove) return { removed: 0, remaining: -1 };
  let removed = 0;
  let remaining = -1;
  try {
    // 1) Explicitly remove known Springer Nature auth/session cookies across all matching schemes & subdomains.
    const explicitUrls = [
      'https://idp.springernature.com/',
      'http://idp.springernature.com/',
      'https://springernature.com/',
      'http://springernature.com/',
      'https://submission.springernature.com/',
      'https://idp-personal-authenticator.springernature.com/',
      'https://idp-external-authenticator.springernature.com/',
    ];
    for (const name of SN_AUTH_COOKIE_NAMES) {
      for (const url of explicitUrls) {
        const r = await chrome.cookies.remove({ url, name }).catch(() => null);
        if (r) removed++;
      }
    }
    // 2) Also remove any remaining cookies reported under SN domains (including partitioned cookies).
    if (chrome.cookies.getAll) {
      for (const domain of SN_COOKIE_DOMAINS) {
        const list = await chrome.cookies.getAll({ domain }).catch(() => []);
        for (const c of list) {
          if (!/^(idp_|csrf|session|sn_auth|sn_sess|auth)/i.test(c.name)) continue;
          const bare = String(c.domain || '').replace(/^\./, '').toLowerCase();
          const path = c.path || '/';
          for (const proto of ['https', 'http']) {
            const details = { url: `${proto}://${bare}${path}`, name: c.name, storeId: c.storeId };
            if (c.partitionKey) details.partitionKey = c.partitionKey;
            const r = await chrome.cookies.remove(details).catch(() => null);
            if (r) {
              removed++;
              break;
            }
          }
        }
      }
      const left = await chrome.cookies.getAll({ domain: 'springernature.com' }).catch(() => []);
      remaining = left.filter((c) => SN_AUTH_COOKIE_NAMES.includes(c.name)).length;
    }
  } catch (err) {
    await appendLog('Springer Nature', `Cookie 清理异常：${err?.message || String(err)}`, 'warn');
  }
  return { removed, remaining };
}

async function clearDomainCookies(domains) {
  if (!chrome.cookies?.getAll || !chrome.cookies?.remove) return { removed: 0, remaining: -1 };
  let removed = 0;
  let remaining = -1;
  try {
    for (const domain of domains) {
      const list = await chrome.cookies.getAll({ domain }).catch(() => []);
      for (const c of list) {
        const bare = String(c.domain || '').replace(/^\./, '').toLowerCase();
        const path = c.path || '/';
        for (const proto of ['https', 'http']) {
          const details = { url: `${proto}://${bare}${path}`, name: c.name, storeId: c.storeId };
          if (c.partitionKey) details.partitionKey = c.partitionKey;
          const res = await chrome.cookies.remove(details).catch(() => null);
          if (res) {
            removed++;
            break;
          }
        }
      }
    }
    remaining = 0;
    for (const domain of domains) {
      const left = await chrome.cookies.getAll({ domain }).catch(() => []);
      remaining += left.length;
    }
  } catch (err) {
    await appendLog('Cookie', `清理异常：${err?.message || String(err)}`, 'warn');
  }
  return { removed, remaining };
}

async function signOutPortalIfNeeded(tabId, platform, forceClearCookies = false) {
  if (platform === 'snapp' && forceClearCookies) {
    const res = await clearSnAuthCookies();
    await appendLog(
      'Springer Nature',
      `切换会话清理 SN 认证 Cookie：removed=${res.removed}, remaining=${res.remaining}`,
      res.remaining > 0 ? 'warn' : 'info'
    );
    await sleep(400);
  }
}

async function signOutOrcidAndWaitSigninForm(tabId) {
  // Always use ORCID's official /signout endpoint first so no half-cleared cookie causes redirect loops.
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      await clearDomainCookies(['orcid.org']);
    }
    await chrome.tabs.update(tabId, { url: 'https://orcid.org/signout' });
    await waitForTabComplete(tabId, 12000).catch(() => {});
    const soStart = Date.now();
    while (Date.now() - soStart < 6000) {
      await sleep(700);
      const t = await chrome.tabs.get(tabId).catch(() => null);
      if (!t) throw new Error('后台检查窗口已关闭');
      if (t.url && !/\/signout\b/i.test(t.url)) break;
    }
    await sleep(attempt === 0 ? 1500 : 2500);

    await chrome.tabs.update(tabId, { url: 'https://orcid.org/signin' });
    await waitForTabComplete(tabId, 15000).catch(() => {});

    // Wait for the fresh signin form; if ORCID bounced to /my-orcid, logout wasn't done yet.
    let bouncedBack = false;
    for (let i = 0; i < 8; i++) {
      await sleep(600);
      const t = await chrome.tabs.get(tabId).catch(() => null);
      if (!t) throw new Error('后台检查窗口已关闭');
      if (t.url && /\/my-orcid\b|\/000[0-9]-\d{4}/i.test(t.url)) {
        bouncedBack = true;
        break;
      }
      const [stRes] = await chrome.scripting.executeScript({
        target: { tabId },
        func: getPageAuthState,
      }).catch(() => []);
      if (stRes?.result?.hasOrcidForm) return true;
    }
    if (!bouncedBack) return false;
  }
  return false;
}

async function ensureOrcidSession(tabId, account, secret, settings) {
  if (!secret?.username || !secret?.password) {
    throw new Error(`账号「${account?.label || 'ORCID'}」尚未录入密码`);
  }

  const formReady = await signOutOrcidAndWaitSigninForm(tabId);
  if (!formReady) {
    throw new Error('未能切出上一位作者的 ORCID 会话或未加载出登录表单，请稍后重试');
  }

  const [fillOut] = await chrome.scripting.executeScript({
    target: { tabId },
    func: fillOrcidLoginForm,
    args: [secret.username, secret.password],
  });
  if (!fillOut?.result?.filled) {
    throw new Error('未能定位 ORCID 登录表单（请确认网络可访问 orcid.org）');
  }

  // Verify that ORCID actually signed in, left /signin, and (if known) matches target ORCID iD.
  const waitStart = Date.now();
  while (Date.now() - waitStart < 15000) {
    await sleep(800);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error('后台检查窗口已关闭');
    if (tab.url && tab.url.includes('orcid.org') && !/\/signin\b/i.test(tab.url)) {
      await sleep(settings.orcidSwitchDelayMs || 2000);
      if (account?.orcidId) {
        const [chkRes] = await chrome.scripting.executeScript({
          target: { tabId },
          func: getPageAuthState,
        }).catch(() => []);
        const detected = chkRes?.result?.detectedOrcidId || '';
        if (detected && detected !== account.orcidId) {
          throw new Error(`ORCID 仍停留在其他账号（${detected}），未能切换至目标账号，请重试`);
        }
      }
      return;
    }
    const [stRes] = await chrome.scripting.executeScript({
      target: { tabId },
      func: getPageAuthState,
    }).catch(() => []);
    const st = stRes?.result;
    if (st?.hasOrcidInvalid) {
      throw new Error('ORCID 提示账号或密码不正确（请核对「账号矩阵」中的 ORCID 邮箱/密码）');
    }
    if (st?.hasChallenge) {
      throw new Error('ORCID 触发了两步验证或人机验证，请先在浏览器手动登录一次 ORCID');
    }
  }
  throw new Error('ORCID 登录后未跳转（可能网络较慢或触发验证，请先在浏览器手动登录一次 ORCID）');
}

async function completeOrcidOauthInTab(oauthTabId, secret, timeoutMs = 22000) {
  const start = Date.now();
  let authorizedOnce = false;
  let signedInOnce = false;

  while (Date.now() - start < timeoutMs) {
    await sleep(900);
    const tab = await chrome.tabs.get(oauthTabId).catch(() => null);
    if (!tab) return { closed: true };
    const u = tab.url || '';

    if (u.includes('orcid.org')) {
      const [stRes] = await chrome.scripting.executeScript({
        target: { tabId: oauthTabId },
        func: getPageAuthState,
      }).catch(() => []);
      const st = stRes?.result;
      if (st?.hasOrcidInvalid) {
        throw new Error('ORCID OAuth 提示账号或密码不正确');
      }
      if (st?.hasChallenge) {
        throw new Error('ORCID 授权触发了两步验证或人机验证，请手动登录一次');
      }
      if (/\/signin\b/i.test(u) && st?.hasOrcidForm && !signedInOnce && secret?.username && secret?.password) {
        await chrome.scripting.executeScript({
          target: { tabId: oauthTabId },
          func: fillOrcidLoginForm,
          args: [secret.username, secret.password],
        }).catch(() => {});
        signedInOnce = true;
        await sleep(1500);
      } else if (/\/oauth\/authorize/i.test(u) && !authorizedOnce) {
        const [aRes] = await chrome.scripting.executeScript({
          target: { tabId: oauthTabId },
          func: clickOrcidAuthorizeButton,
        }).catch(() => []);
        if (aRes?.result?.clicked) authorizedOnce = true;
      }
      continue;
    }

    if (u.includes('submission.springernature.com')) {
      return { closed: false, redirectedToSn: true };
    }

    if (u.includes('OrcidPopUp.aspx')) {
      const [cbRes] = await chrome.scripting.executeScript({
        target: { tabId: oauthTabId },
        func: extractEmOrcidCallback,
      }).catch(() => []);
      const cb = cbRes?.result;
      if (cb?.authenticated && cb?.orcidId) {
        return { closed: false, callback: cb };
      }
      if (cb?.error) {
        throw new Error(`EM ORCID 授权失败：${cb.error}`);
      }
    }
  }
  return { closed: false, timeout: true };
}

async function loginEmWithOrcid(tabId, paperUrl, secret) {
  let [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: triggerEmOrcidLogin,
    args: [true],
  });
  let trig = res?.result || null;

  // Wolters Kluwer / LWW EM portals (e.g. PAIN, Medicine) load mainpage.html inside default2.aspx instead of login.ashx.
  // If no ORCID button is present yet, jump straight to /{journal}/login.ashx and retry.
  if (!trig?.found) {
    try {
      const loginAshxUrl = new URL('login.ashx', paperUrl).href;
      if (isOriginAllowed(loginAshxUrl)) {
        await chrome.tabs.update(tabId, { url: loginAshxUrl });
        await waitForTabComplete(tabId, 20000).catch(() => {});
        await sleep(1500);
        [res] = await chrome.scripting.executeScript({
          target: { tabId },
          func: triggerEmOrcidLogin,
          args: [true],
        });
        trig = res?.result || null;
      }
    } catch {}
  }

  if (!trig?.found) {
    return { attempted: false, reason: 'no-orcid-button' };
  }

  if (trig.mode === 'sso') {
    await sleep(2500);
    await waitForTabComplete(tabId, 20000).catch(() => {});
    await completeOrcidOauthInTab(tabId, secret, 20000).catch(() => {});
    await sleep(1500);
    return { attempted: true, mode: 'sso' };
  }

  // Popup mode (standard Aries EM, e.g. Geriatric Nursing):
  // Run OrcidPopUp.aspx silently inside the SAME minimized background window (no foreground popup).
  if (!trig.popupUrl || !isOriginAllowed(trig.popupUrl)) {
    return { attempted: false, reason: 'invalid-popup-url' };
  }
  const mainTab = await chrome.tabs.get(tabId).catch(() => null);
  const createOpts = { url: trig.popupUrl, active: false, pinned: true };
  if (mainTab?.windowId) createOpts.windowId = mainTab.windowId;
  const helperTab = await chrome.tabs.create(createOpts);

  let cb = null;
  try {
    const oauthRes = await completeOrcidOauthInTab(helperTab.id, secret, 24000);
    cb = oauthRes?.callback || null;
  } finally {
    await chrome.tabs.remove(helperTab.id).catch(() => {});
  }

  if (!cb?.authenticated || !cb?.orcidId) {
    throw new Error('ORCID 授权未完成（可能该期刊首次需要手动点击一次 ORCID 登录授权）');
  }

  const loginUrl = (trig.frameUrl && isOriginAllowed(trig.frameUrl)) ? trig.frameUrl : paperUrl;
  await chrome.tabs.update(tabId, { url: loginUrl });
  await waitForTabComplete(tabId, 20000).catch(() => {});
  await sleep(1800);
  await waitForEmReady(tabId, 4000);
  const [subRes] = await chrome.scripting.executeScript({
    target: { tabId },
    func: submitEmOrcidForm,
    args: [cb.orcidId],
  });
  if (!subRes?.result?.submitted) {
    throw new Error('ORCID 已验证，但未能提交 Editorial Manager 登录表单');
  }
  await sleep(4000);
  await waitForTabComplete(tabId, 22000).catch(() => {});
  await waitForEmReady(tabId, 12000).catch(() => {});
  return { attempted: true, mode: 'popup-silent' };
}

async function checkInHiddenWindow(tabId, paper, account, secret, settings, currentOrcidIdRef, isRetry = false) {
  const url = paper.checkUrl;
  if (!url || !isOriginAllowed(url)) {
    throw new Error(`未授权或不支持的网址：${url || '空'}`);
  }

  const hasSavedSecret = !!(secret?.username && secret?.password);
  const switchingOrcid = account?.type === 'orcid' && hasSavedSecret && currentOrcidIdRef.id !== account.id;

  if (switchingOrcid) {
    // For Springer Nature, clear paired SSO cookies cleanly so stale sessions never trigger Not Found or /logout 404.
    await signOutPortalIfNeeded(tabId, paper.platform, paper.platform === 'snapp');
    await ensureOrcidSession(tabId, account, secret, settings);
    currentOrcidIdRef.id = account.id;
  }

  await chrome.tabs.update(tabId, { url });
  await waitForTabComplete(tabId, 20000);
  await sleep(1800);

  let snap;
  let parsed;
  try {
    ({ snap, parsed } = paper.platform === 'em'
      ? await waitForEmReady(tabId)
      : paper.platform === 'snapp'
        ? await waitForSnappReady(tabId)
        : (paper.platform === 'frontiers' || paper.platform === 'wiley')
          ? await waitForTableItems(tabId, paper.platform, 12000)
          : await extractAndParse(tabId, paper.platform));
  } catch (err) {
    // Self-heal once if Springer Nature hit ERR_TOO_MANY_REDIRECTS due to leftover/corrupt cookies.
    if (err?.isErrorPage && !isRetry && paper.platform === 'snapp') {
      await clearSnAuthCookies();
      await sleep(700);
      currentOrcidIdRef.id = null;
      return checkInHiddenWindow(tabId, paper, account, secret, settings, currentOrcidIdRef, true);
    }
    throw err;
  }

  if (parsed.needLogin && hasSavedSecret) {
    if (account?.type === 'orcid' && paper.platform === 'em') {
      // Editorial Manager requires clicking its ORCID button / completing OrcidPopUp OAuth.
      // NEVER type an ORCID password into EM's local username/password form.
      const emOrcid = await loginEmWithOrcid(tabId, url, secret);
      if (!emOrcid.attempted) {
        throw new Error('未在 Editorial Manager 登录页找到 ORCID 登录入口，请先点击「打开投稿页」手动用 ORCID 登录一次');
      }
    } else if (account?.type === 'orcid' && paper.platform === 'snapp' && snap.url.includes('springernature.com')) {
      const [snBtn] = await chrome.scripting.executeScript({
        target: { tabId },
        func: clickSnappOrcidButton,
      }).catch(() => []);
      if (snBtn?.result?.clicked) {
        await sleep(2500);
        await waitForTabComplete(tabId, 20000).catch(() => {});
        await completeOrcidOauthInTab(tabId, secret, 20000).catch(() => {});
        await sleep(2000);
        // Wait for redirect back to submission.springernature.com
        const backStart = Date.now();
        while (Date.now() - backStart < 15000) {
          const t = await chrome.tabs.get(tabId).catch(() => null);
          if (t?.url && t.url.includes('submission.springernature.com')) break;
          await sleep(700);
        }
      } else {
        await chrome.scripting.executeScript({
          target: { tabId },
          func: fillStandardLoginForm,
          args: [secret.username, secret.password, true],
        });
        await sleep(4500);
      }
    } else if (snap.url.includes('orcid.org')) {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: fillOrcidLoginForm,
        args: [secret.username, secret.password],
      });
      await sleep(4500);
    } else if (isOriginAllowed(snap.url)) {
      let [stdRes] = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: fillStandardLoginForm,
        args: [secret.username, secret.password, true],
      });
      // For EM portals that land on mainpage.html instead of login.ashx, jump directly to login.ashx and retry.
      if (!stdRes?.result?.filled && paper.platform === 'em') {
        try {
          const loginAshxUrl = new URL('login.ashx', url).href;
          if (isOriginAllowed(loginAshxUrl)) {
            await chrome.tabs.update(tabId, { url: loginAshxUrl });
            await waitForTabComplete(tabId, 20000).catch(() => {});
            await sleep(1500);
            [stdRes] = await chrome.scripting.executeScript({
              target: { tabId },
              world: 'MAIN',
              func: fillStandardLoginForm,
              args: [secret.username, secret.password, true],
            });
          }
        } catch {}
      }
      await appendLog(
        paper.journal,
        stdRes?.result?.filled ? `已自动填充并提交登录表单（clicked=${!!stdRes.result.clicked}）` : `未能定位登录表单（${snap.url}）`,
        stdRes?.result?.filled ? 'info' : 'warn'
      );
      await sleep(4500);
    }
    await waitForTabComplete(tabId, 20000).catch(() => {});
    await sleep(2000);
    ({ snap, parsed } = paper.platform === 'em'
      ? await waitForEmReady(tabId, 15000)
      : paper.platform === 'snapp'
        ? await waitForSnappReady(tabId, 18000)
        : await waitForTableItems(tabId, paper.platform, 12000));
  }

  // Self-heal once if Springer Nature returned Not Found because an earlier author's session was still cached.
  if (parsed.notFound && !isRetry && account?.type === 'orcid' && hasSavedSecret) {
    currentOrcidIdRef.id = null;
    await signOutPortalIfNeeded(tabId, paper.platform, true);
    return checkInHiddenWindow(tabId, paper, account, secret, settings, currentOrcidIdRef, true);
  }

  // If an EM submission table loaded with 0 rows, also try AuthorMainMenu.aspx once to scan all non-empty folders.
  if (paper.platform === 'em' && !parsed.needLogin && !parsed.isMenu && !(parsed.items || []).length && parsed.foundTable) {
    try {
      const menuUrl = new URL('AuthorMainMenu.aspx', url).href;
      if (isOriginAllowed(menuUrl)) {
        await chrome.tabs.update(tabId, { url: menuUrl });
        await waitForTabComplete(tabId, 18000).catch(() => {});
        await sleep(1400);
        const menuRes = await waitForEmReady(tabId, 10000);
        if (menuRes.parsed?.isMenu && menuRes.parsed.folders?.length) {
          ({ snap, parsed } = menuRes);
        }
      }
    } catch {}
  }

  if (paper.platform === 'em' && parsed.isMenu && parsed.folders?.length) {
    const targets = parsed.folders.filter((f) => EM_FOLDER_TARGET_RE.test(f.label) && !/\(\s*0\s*\)\s*$/.test(f.label));
    const folderSummary = parsed.folders.map((f) => f.label).join(' | ');
    const collected = [];
    const folderLogs = [];
    for (const folder of targets) {
      await chrome.tabs.update(tabId, { url: folder.url });
      await waitForTabComplete(tabId, 18000).catch(() => {});
      await sleep(1600);
      let { snap: subSnap, parsed: subParsed } = await waitForEmReady(tabId, 10000);
      if (subParsed.needLogin) {
        parsed = { needLogin: true, items: [] };
        break;
      }
      // Fallback: some EM portals require clicking the folder link directly inside AuthorMainMenu (referrer/target check).
      if (!(subParsed.items || []).length && !subParsed.needLogin) {
        const menuUrl = new URL('AuthorMainMenu.aspx', url).href;
        await chrome.tabs.update(tabId, { url: menuUrl });
        await waitForTabComplete(tabId, 15000).catch(() => {});
        await sleep(1200);
        const [clRes] = await chrome.scripting.executeScript({
          target: { tabId },
          world: 'MAIN',
          func: clickEmFolderLink,
          args: [folder.label],
        }).catch(() => []);
        if (clRes?.result?.clicked) {
          await sleep(2200);
          await waitForTabComplete(tabId, 18000).catch(() => {});
          await sleep(1200);
          ({ snap: subSnap, parsed: subParsed } = await waitForEmReady(tabId, 12000));
        }
      }
      folderLogs.push(`${folder.label} -> ${subSnap?.url || folder.url} [${subParsed.debug || `items=${(subParsed.items || []).length}`}]`);
      collected.push(...(subParsed.items || []));
    }
    await appendLog(
      paper.journal,
      `EM 目录扫描：[${folderSummary}] → 抓到 ${collected.length} 条；${folderLogs.join(' ; ')}`,
      collected.length ? 'info' : 'warn'
    );
    if (!parsed.needLogin) {
      parsed = {
        needLogin: false,
        foundTable: true,
        items: collected,
        folderCount: targets.length,
        debug: folderLogs[0] || '',
      };
    }
  }

  // On ScholarOne Manuscripts, click top "Author" tab in MAIN world (so jQuery/javascript: handlers run natively),
  // then "Submitted Manuscripts" queue if needed.
  if (/manuscriptcentral\.com/i.test(snap.url || url) && !parsed.needLogin && !(parsed.items || []).length) {
    let s1 = null;
    for (let i = 0; i < 3; i++) {
      const [r] = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: clickScholarOneAuthorTab,
        args: ['author'],
      }).catch(() => []);
      s1 = r?.result || null;
      if (s1?.clicked) break;
      await sleep(1000);
    }
    await appendLog(
      paper.journal,
      s1?.clicked
        ? `ScholarOne(MAIN) 已点击 Author：<${s1.tag}> ${s1.label} (${s1.href || 'no-href'})`
        : `ScholarOne 未找到 Author（url=${snap.url}，导航=${(s1?.navSample || []).join(' | ')}）`,
      s1?.clicked ? 'info' : 'warn'
    );
    if (s1?.clicked) {
      await sleep(2800);
      await waitForTabComplete(tabId, 20000).catch(() => {});
      // Poll patiently for AJAX-rendered ScholarOne Author Dashboard tables
      ({ snap, parsed } = await waitForTableItems(tabId, paper.platform, 12000));
    }
    if (!(parsed.items || []).length) {
      const [s2] = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: clickScholarOneAuthorTab,
        args: ['queue'],
      }).catch(() => []);
      if (s2?.result?.clicked) {
        await appendLog(paper.journal, `ScholarOne(MAIN) 已点击队列：${s2.result.label}`, 'info');
        await sleep(2800);
        await waitForTabComplete(tabId, 20000).catch(() => {});
        ({ snap, parsed } = await waitForTableItems(tabId, paper.platform, 12000));
      }
    }
  } else if (/manuscriptcentral\.com/i.test(snap.url || url)) {
    await appendLog(
      paper.journal,
      `ScholarOne 跳过点击 Author（needLogin=${!!parsed.needLogin}, items=${(parsed.items || []).length}, url=${snap.url}）`,
      'warn'
    );
  }

  if (parsed.needLogin) {
    throw new Error(
      hasSavedSecret
        ? (account?.type === 'orcid' && paper.platform === 'em'
          ? 'ORCID 已登录，但期刊未放行会话（可能该期刊首次需在浏览器手动点一次 ORCID 登录授权）'
          : '登录未完成或触发人机验证（如需要请先点击「打开投稿页」手动登录一次）')
        : '当前账号尚未在「账号矩阵」录入密码，请先补录或在浏览器手动登录一次'
    );
  }

  if (parsed.emptyShell) {
    const shortUrl = (() => {
      try {
        const u = new URL(snap?.url || url);
        return `${u.hostname}${u.pathname}`;
      } catch {
        return '';
      }
    })();
    throw new Error(
      hasSavedSecret
        ? `页面仍在加载或结构暂未识别${shortUrl ? `（${shortUrl}）` : ''}，可稍后重试或点击「打开投稿页」确认`
        : '未能加载稿件列表页（该账号未存密码且可能未登录，请先在浏览器登录一次）'
    );
  }

  const match = findMatchingItem(paper, parsed.items || []);
  if (!match) {
    if (parsed.notFound) {
      throw new Error('详情页返回 Not Found（可能账号不匹配）');
    }
    const itemsLen = (parsed.items || []).length;
    if (itemsLen > 0) {
      const ids = parsed.items.map((x) => x.manuscriptId || x.title?.slice(0, 20) || '无编号').slice(0, 3).join('、');
      await appendLog(paper.journal, `抓到 ${itemsLen} 条稿件但未匹配目标（${ids}）`, 'warn');
      throw new Error(`列表共 ${itemsLen} 条（${ids}），未匹配到当前稿件，请核对稿件号或标题`);
    }
    const extra = [
      parsed.folderCount != null ? `目录${parsed.folderCount}个` : '',
      parsed.debug || '',
      (() => { try { return new URL(snap?.url || url).pathname; } catch { return ''; } })(),
    ].filter(Boolean).join(' · ');
    throw new Error(`已加载列表页，但抓到 0 条稿件（${extra || '请查看巡检日志'}）`);
  }
  return match;
}

async function applyMatchResult(paper, match, settings, mode) {
  const res = await recordPaperStatus(paper.id, {
    status: match.status,
    updatedAt: match.updatedAt,
    manuscriptId: match.manuscriptId,
    source: `${paper.platform}:${mode}`,
  });
  if (res.changed && settings.notifyOnChange) {
    chrome.notifications.create(`mr-${paper.id}-${Date.now()}`, {
      type: 'basic',
      iconUrl: 'icons/128.png',
      title: `稿件状态更新 · ${paper.journal}`,
      message: `${res.prevStatus} → ${match.status}`,
    });
  }
  return res;
}

/** Create a non-intrusive background worker tab (never pops a visible popup window over the user's screen). */
async function createSilentWorker() {
  // Prefer an inactive pinned background tab in an existing normal browser window:
  // zero popup window flash, zero focus steal, auto-closed immediately in finally.
  try {
    const wins = await chrome.windows.getAll({ windowTypes: ['normal'] });
    const hostWin = wins.find((w) => w.focused) || wins[0];
    if (hostWin?.id) {
      const tab = await chrome.tabs.create({
        url: 'about:blank',
        windowId: hostWin.id,
        active: false,
        pinned: true,
      });
      if (tab?.id) return { tabId: tab.id, ownedWinId: null };
    }
  } catch {}

  // Fallback only when no normal browser window exists (e.g. headless background alarm)
  let win = null;
  try {
    win = await chrome.windows.create({ url: 'about:blank', type: 'popup', state: 'minimized' });
  } catch {
    win = await chrome.windows.create({ url: 'about:blank', type: 'popup', width: 1000, height: 720, focused: false });
  }
  if (win?.id) {
    await chrome.windows.update(win.id, { state: 'minimized', focused: false }).catch(() => {});
  }
  return { tabId: win?.tabs?.[0]?.id || null, ownedWinId: win?.id || null };
}

async function runCheckQueue(paperIds = null) {
  if (isChecking && Date.now() - checkingStartedAt < 180000) {
    return { skipped: true, reason: 'already-running' };
  }
  isChecking = true;
  checkingStartedAt = Date.now();
  const results = { ok: 0, silentOk: 0, changed: 0, failed: 0, errors: [] };
  let ownedWinId = null;
  let hiddenTabId = null;

  try {
    const state = await getAllState();
    const { papers, accounts, settings } = state;
    const accMap = new Map(accounts.map((a) => [a.id, a]));
    let targets = papers.filter((p) => p.stage !== 'paused' && p.checkUrl && isOriginAllowed(p.checkUrl));
    if (Array.isArray(paperIds) && paperIds.length) {
      const set = new Set(paperIds);
      targets = targets.filter((p) => set.has(p.id));
      if (!targets.length) {
        const requested = papers.find((p) => set.has(p.id));
        const reason = !requested
          ? '未找到对应稿件'
          : requested.stage === 'paused'
            ? '该稿件已标记为搁置/暂停'
            : !requested.checkUrl
              ? '该稿件未配置投稿查询网址'
              : `域名未在白名单内：${requested.checkUrl}`;
        results.failed = 1;
        results.errors.push({ paperId: requested?.id || paperIds[0], journal: requested?.journal || '', error: reason });
        if (requested) {
          await recordPaperError(requested.id, reason);
          await appendLog(requested.journal, `跳过：${reason}`, 'warn');
        }
        return results;
      }
    }

    // Group by accountId to avoid redundant ORCID switches
    targets.sort((a, b) => (a.accountId || '').localeCompare(b.accountId || ''));

    // Pass 1: 100% invisible HTTP fetch (no tab/window at all)
    const needWindow = [];
    for (const paper of targets) {
      const silent = await trySilentFetch(paper);
      if (silent?.match) {
        const res = await applyMatchResult(paper, silent.match, settings, 'silent-fetch');
        results.ok++;
        results.silentOk++;
        if (res.changed) results.changed++;
        await appendLog(paper.journal, `静默查询成功：${silent.match.status}${res.changed ? '（有变化！）' : ''}`, res.changed ? 'ok' : 'info');
      } else {
        needWindow.push(paper);
      }
    }

    // Pass 2: Silent background pinned tab (never pops a popup window over the user's screen)
    if (needWindow.length > 0) {
      try {
        const worker = await createSilentWorker();
        ownedWinId = worker.ownedWinId;
        hiddenTabId = worker.tabId;
        if (!hiddenTabId) throw new Error('未能创建后台检查标签页');
      } catch (winErr) {
        const msg = `后台静默标签页创建失败：${winErr?.message || String(winErr)}`;
        for (const paper of needWindow) {
          results.failed++;
          results.errors.push({ paperId: paper.id, journal: paper.journal, error: msg });
          await recordPaperError(paper.id, msg);
          await appendLog(paper.journal, `失败：${msg}`, 'warn');
        }
      }

      const currentOrcidIdRef = { id: null };

      if (hiddenTabId) {
        for (const paper of needWindow) {
          // Recover automatically if the background tab was closed mid-queue.
          const alive = await chrome.tabs.get(hiddenTabId).catch(() => null);
          if (!alive) {
            try {
              const worker = await createSilentWorker();
              ownedWinId = worker.ownedWinId;
              hiddenTabId = worker.tabId;
              currentOrcidIdRef.id = null;
              if (!hiddenTabId) throw new Error('未能重建后台静默标签页');
            } catch (reErr) {
              const msg = `后台标签页已关闭且重建失败：${reErr?.message || String(reErr)}`;
              results.failed++;
              results.errors.push({ paperId: paper.id, journal: paper.journal, error: msg });
              await recordPaperError(paper.id, msg);
              await appendLog(paper.journal, `失败：${msg}`, 'warn');
              break;
            }
          }
          const account = accMap.get(paper.accountId) || null;
          const secret = paper.accountId ? await getAccountSecret(paper.accountId) : null;
          try {
            const match = await checkInHiddenWindow(hiddenTabId, paper, account, secret, settings, currentOrcidIdRef);
            const res = await applyMatchResult(paper, match, settings, 'bg-tab');
            results.ok++;
            if (res.changed) results.changed++;
            await appendLog(paper.journal, `后台静默登录成功：${match.status}${res.changed ? '（有变化！）' : ''}`, res.changed ? 'ok' : 'info');
          } catch (err) {
            results.failed++;
            const msg = err?.message || String(err);
            results.errors.push({ paperId: paper.id, journal: paper.journal, error: msg });
            await recordPaperError(paper.id, msg);
            await appendLog(paper.journal, `跳过：${msg}`, 'warn');
          }
          await sleep(600);
        }
      }
    }

    await setMeta({ lastFullCheckAt: Date.now() });
    await updateBadge();
  } finally {
    if (ownedWinId) {
      await chrome.windows.remove(ownedWinId).catch(() => {});
    } else if (hiddenTabId) {
      await chrome.tabs.remove(hiddenTabId).catch(() => {});
    }
    isChecking = false;
    checkingStartedAt = 0;
  }
  return results;
}

chrome.runtime.onInstalled.addListener(async () => {
  await ensureSeeded();
  await syncAlarm();
  await updateBadge();
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureSeeded();
  await syncAlarm();
  await updateBadge();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_NAME) {
    await runCheckQueue();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen') return false;
  (async () => {
    switch (msg.type) {
      case 'get-state':
        sendResponse({ ok: true, isChecking, state: await getAllState() });
        break;
      case 'run-check':
        sendResponse({ ok: true, result: await runCheckQueue(msg.paperIds || null) });
        break;
      case 'sync-alarm':
        await syncAlarm();
        await updateBadge();
        sendResponse({ ok: true });
        break;
      case 'update-badge':
        await updateBadge();
        sendResponse({ ok: true });
        break;
      case 'save-settings': {
        const next = await saveSettings(msg.settings || {});
        await syncAlarm();
        sendResponse({ ok: true, settings: next });
        break;
      }
      default:
        sendResponse({ ok: false, error: 'Unknown message type' });
    }
  })().catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
  return true;
});
