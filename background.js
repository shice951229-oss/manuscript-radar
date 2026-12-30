import { connectEmOrcid, emSite, loginLinkedEmRecord, orcidNumber, sameEmSite, trackEmChildren } from './lib/em-login.js';
import { webext } from './lib/webext.js';
import { checkWiley, wileyOrigin } from './lib/wiley.js';
import { createReleaseService, LATEST, RELEASE_ALARM } from './lib/releases.js';
import { parseHtml } from './lib/parser-host.js';
import { isOriginAllowed, canCheck, isDemoPaper, isOrcidUrl, allowsPlatformLogin } from './lib/constants.js';
import { getAllState, ensureSeeded, recordPaperStatus, recordPaperError, appendLog, setMeta, saveSettings } from './lib/store.js';
import { getAccountSecret } from './lib/vault.js';
import { findMatchingItem } from './lib/normalize.js';
import {
  fillOrcidLoginForm,
  fillStandardLoginForm,
  extractFullHtmlSnapshot,
  clickOrcidAuthorizeButton,
  clickSnappOrcidButton,
  clickScholarOneAuthorTab,
  clickEmFolderLink,
  getPageAuthState,
} from './content/autofill.js';

const ALARM_NAME = 'mr-auto-check';
const releases = createReleaseService(webext);
let isChecking = false;
let activePaperIds = [];

async function syncAlarm() {
  const { settings } = await getAllState();
  if (!webext.alarms?.create) {
    if (settings.intervalMinutes > 0) throw new Error('当前浏览器仅支持手动巡检。');
    return;
  }
  await webext.alarms.clear(ALARM_NAME);
  if (settings.intervalMinutes > 0) {
    await webext.alarms.create(ALARM_NAME, { periodInMinutes: settings.intervalMinutes });
  }
}

async function updateBadge() {
  if (!webext.action?.setBadgeText) return;
  const { papers } = await getAllState();
  const actionCount = papers.filter((p) => ['action', 'revision', 'decision'].includes(p.stage)).length;
  const unseenCount = papers.filter((p) => p.unseen).length;
  const count = actionCount || unseenCount;
  if (count > 0) {
    await webext.action.setBadgeText({ text: String(count) });
    await webext.action.setBadgeBackgroundColor?.({ color: actionCount > 0 ? '#dc2626' : '#0284c7' });
  } else {
    await webext.action.setBadgeText({ text: '' });
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function silentFetchHtml(url) {
  if (!isOriginAllowed(url)) throw new Error('该网址不在允许的投稿平台范围内');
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

async function fetchEmFoldersSilent(folders, site) {
  const targets = folders.filter((f) => sameEmSite(f.url, site) && EM_FOLDER_TARGET_RE.test(f.label) && !/\(\s*0\s*\)\s*$/.test(f.label));
  const collected = [];
  for (const folder of targets) {
    const sub = await silentFetchHtml(folder.url);
    if (!sub.ok || !sameEmSite(sub.url, site)) continue;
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
    const site = paper.platform === 'em' ? emSite(paper.checkUrl) : null;
    if (paper.platform === 'em' && !sameEmSite(res.url, site)) return null;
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
        if (!sameEmSite(frameUrl, site)) continue;
        const frRes = await silentFetchHtml(frameUrl);
        if (!frRes.ok || !sameEmSite(frRes.url, site)) continue;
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
      parsed = await fetchEmFoldersSilent(parsed.folders, site);
    }

    if (parsed.needLogin || parsed.emptyShell) return null;
    const match = findMatchingItem(paper, parsed.items || []);
    return match ? { match, parsed } : null;
  } catch {
    return null;
  }
}

async function waitForTabComplete(tabId, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await webext.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error('后台检查窗口已关闭');
    if (tab.status === 'complete') return tab;
    await sleep(400);
  }
  return webext.tabs.get(tabId).catch(() => null);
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
    const [res] = await webext.scripting.executeScript({
      target: { tabId },
      func: extractFullHtmlSnapshot,
    });
    return res?.result || { url: '', html: '' };
  } catch (err) {
    const msg = err?.message || String(err);
    if (/error page/i.test(msg)) {
      const t = await webext.tabs.get(tabId).catch(() => null);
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
  if (!webext.cookies?.remove) return { removed: 0, remaining: -1 };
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
        const r = await webext.cookies.remove({ url, name }).catch(() => null);
        if (r) removed++;
      }
    }
    // 2) Also remove any remaining cookies reported under SN domains (including partitioned cookies).
    if (webext.cookies.getAll) {
      for (const domain of SN_COOKIE_DOMAINS) {
        const list = await webext.cookies.getAll({ domain }).catch(() => []);
        for (const c of list) {
          if (!/^(idp_|csrf|session|sn_auth|sn_sess|auth)/i.test(c.name)) continue;
          const bare = String(c.domain || '').replace(/^\./, '').toLowerCase();
          const path = c.path || '/';
          for (const proto of ['https', 'http']) {
            const details = { url: `${proto}://${bare}${path}`, name: c.name, storeId: c.storeId };
            if (c.partitionKey) details.partitionKey = c.partitionKey;
            const r = await webext.cookies.remove(details).catch(() => null);
            if (r) {
              removed++;
              break;
            }
          }
        }
      }
      const left = await webext.cookies.getAll({ domain: 'springernature.com' }).catch(() => []);
      remaining = left.filter((c) => SN_AUTH_COOKIE_NAMES.includes(c.name)).length;
    }
  } catch (err) {
    await appendLog('Springer Nature', `Cookie 清理异常：${err?.message || String(err)}`, 'warn');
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

async function waitForOrcidPage(tabId, { afterSubmit = false } = {}) {
  const start = Date.now();
  let formSeenAt = 0;
  while (Date.now() - start < 26000) {
    await sleep(550);
    const tab = await webext.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error('ORCID 验证标签页已关闭。');
    if (!isOrcidUrl(tab.url)) continue;
    const [probe] = await webext.scripting.executeScript({
      target: { tabId }, func: getPageAuthState,
    }).catch(() => []);
    const info = probe?.result;
    if (!info) continue;
    if (info.hasOrcidInvalid) throw new Error('ORCID 提示登录信息不正确，请核对保存的账号。已停止自动尝试。');
    if (info.hasChallenge) throw new Error('ORCID 需要本人完成二次验证，请在官网完成后重试。');
    if (info.isSignedIn) {
      if (info.detectedOrcidId || Date.now() - start > 9000) return info;
      continue;
    }
    if (!afterSubmit && info.hasOrcidForm && /^\/signin\/?$/i.test(new URL(tab.url).pathname)) {
      // The ORCID app may show a transient sign-in view before redirecting
      // an existing session. Give it a chance to finish before filling.
      formSeenAt ||= Date.now();
      if (Date.now() - formSeenAt > 900) return info;
    } else formSeenAt = 0;
  }
  throw new Error(afterSubmit ? 'ORCID 尚未确认登录，未重复尝试。请稍后重试。' : 'ORCID 登录页未能加载，请检查网络后重试。');
}

async function ensureOrcidSession(tabId, account, secret, settings) {
  if (!secret?.username || !secret?.password) throw new Error('绑定账号尚未保存 ORCID 登录信息。');
  const expected = orcidNumber(account?.orcidId) || orcidNumber(secret.username);
  await webext.tabs.update(tabId, { url: 'https://orcid.org/signin' });
  let state = await waitForOrcidPage(tabId);
  if (state.isSignedIn) {
    if (expected && expected === state.detectedOrcidId) return;
    // Use the normal sign-out path for an actual account switch. Never
    // clear the browser's ORCID cookie store or unrelated sessions.
    await webext.tabs.update(tabId, { url: 'https://orcid.org/signout' });
    await sleep(900);
    await waitForTabComplete(tabId, 15000);
    await sleep(1600);
    await webext.tabs.update(tabId, { url: 'https://orcid.org/signin' });
    state = await waitForOrcidPage(tabId);
  }
  if (state.isSignedIn || !state.hasOrcidForm) throw new Error('未能切换 ORCID 账号，已保留原稿件状态。');
  const tab = await webext.tabs.get(tabId);
  if (!isOrcidUrl(tab.url) || !/^\/signin\/?$/i.test(new URL(tab.url).pathname)) {
    throw new Error('ORCID 登录页已经跳转，未填写密码。');
  }
  const [fill] = await webext.scripting.executeScript({
    target: { tabId }, func: fillOrcidLoginForm, args: [secret.username, secret.password],
  });
  if (!fill?.result?.clicked) throw new Error('ORCID 登录表单未就绪，未重复尝试。');
  const active = await waitForOrcidPage(tabId, { afterSubmit: true });
  if (expected && active.detectedOrcidId && expected !== active.detectedOrcidId) {
    throw new Error('当前 ORCID 身份与绑定账号不符，未更新稿件。');
  }
  await sleep(Math.max(400, Math.min(Number(settings.orcidSwitchDelayMs) || 2000, 10000)));
}

async function waitForEmResult(tabId, paperUrl, expectedId, linked = false) {
  const site = emSite(paperUrl);
  let start = Date.now();
  let triedMenu = false;
  while (Date.now() - start < 30000) {
    await sleep(700);
    const tab = await webext.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error('期刊登录标签页已关闭。');
    if (tab.status === 'loading' && Date.now() - start < 2000) continue;
    if (!sameEmSite(tab.url, site)) throw new Error('登录后未返回目标期刊，已保留原稿件状态。');
    const result = await extractAndParse(tabId, 'em').catch(() => null);
    if (!result || !sameEmSite(result.snap.url, site)) continue;
    const { parsed } = result;
    if (parsed.foundTable || (parsed.isMenu && parsed.folders?.length)) return result;
    if (parsed.linkedRecord && !linked) {
      await loginLinkedEmRecord(webext, tabId, site, expectedId);
      linked = true;
      start = Date.now();
      continue;
    }
    if (parsed.linkRequired) throw new Error('该期刊需要先在官网关联 ORCID，原稿件状态已保留。');
    if (parsed.challenge) throw new Error('期刊要求本人完成验证，请在官网完成后重试。');
    if (!triedMenu && Date.now() - start > 13500) {
      // Some shells continue displaying their old login iframe after the
      // session is established. Read the same journal's Author menu once.
      triedMenu = true;
      await webext.tabs.update(tabId, { url: new URL('/' + site.code + '/AuthorMainMenu.aspx', site.origin).href });
    }
  }
  throw new Error('已完成 ORCID 流程，但期刊未返回作者目录。请稍后重试查询。');
}


async function completeOrcidOauthInTab(oauthTabId, secret, timeoutMs = 22000) {
  const start = Date.now();
  let authorizedOnce = false;
  let signedInOnce = false;

  while (Date.now() - start < timeoutMs) {
    await sleep(900);
    const tab = await webext.tabs.get(oauthTabId).catch(() => null);
    if (!tab) return { closed: true };
    const u = tab.url || '';

    if (isOrcidUrl(u)) {
      const [stRes] = await webext.scripting.executeScript({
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
        await webext.scripting.executeScript({
          target: { tabId: oauthTabId },
          func: fillOrcidLoginForm,
          args: [secret.username, secret.password],
        }).catch(() => {});
        signedInOnce = true;
        await sleep(1500);
      } else if (/\/oauth\/authorize/i.test(u) && !authorizedOnce) {
        const [aRes] = await webext.scripting.executeScript({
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

  }
  return { closed: false, timeout: true };
}

async function checkInHiddenWindow(tabId, paper, account, secret, settings, currentOrcidIdRef, isRetry = false) {
  const url = paper.checkUrl;
  if (!url || !isOriginAllowed(url)) {
    throw new Error(`未授权或不支持的网址：${url || '空'}`);
  }

  const hasSavedSecret = !!(secret?.username && secret?.password);
  const switchingOrcid = account?.type === 'orcid' && hasSavedSecret && currentOrcidIdRef.id !== account.id;
  if (switchingOrcid && !['em', 'snapp'].includes(paper.platform)) {
    throw new Error('该平台请使用浏览器手动登录，未切换 ORCID 会话。');
  }

  const emOrcid = paper.platform === 'em' && account?.type === 'orcid' && hasSavedSecret;
  if (paper.platform === 'em' && !emSite(url)) throw new Error('无法识别目标期刊的 Editorial Manager 网址。');
  if (switchingOrcid && !emOrcid) {
    // For Springer Nature, clear paired SSO cookies cleanly so stale sessions never trigger Not Found or /logout 404.
    await signOutPortalIfNeeded(tabId, paper.platform, paper.platform === 'snapp');
    await ensureOrcidSession(tabId, account, secret, settings);
    currentOrcidIdRef.id = account.id;
  }

  await webext.tabs.update(tabId, { url });
  await waitForTabComplete(tabId, 20000);
  await sleep(1800);

  let snap;
  let parsed;
  try {
    ({ snap, parsed } = paper.platform === 'em'
      ? await waitForEmReady(tabId)
      : paper.platform === 'snapp'
        ? await waitForSnappReady(tabId)
        : paper.platform === 'frontiers'
          ? await waitForTableItems(tabId, paper.platform, 12000)
          : await extractAndParse(tabId, paper.platform));
  } catch (err) {
    // Self-heal once if Springer Nature hit ERR_TOO_MANY_REDIRECTS due to leftover/corrupt cookies.
    if (err?.isErrorPage && !isRetry && hasSavedSecret && account?.type === 'orcid' && paper.platform === 'snapp') {
      await clearSnAuthCookies();
      await sleep(700);
      currentOrcidIdRef.id = null;
      return checkInHiddenWindow(tabId, paper, account, secret, settings, currentOrcidIdRef, true);
    }
    throw err;
  }

  if (paper.platform === 'em' && !sameEmSite(snap.url, emSite(url))) {
    throw new Error('已跳转到其他期刊或站点，未填写账号或更新稿件。');
  }

  if (emOrcid && (parsed.needLogin || parsed.emptyShell)) {
    const expectedId = account.orcidId || orcidNumber(secret.username);
    ({ snap, parsed } = await connectEmOrcid({
      api: webext, tabId, paperUrl: url, expectedId,
      ensureSession: async (helperId) => {
        if (currentOrcidIdRef.id === account.id && expectedId) return;
        currentOrcidIdRef.id = null;
        await ensureOrcidSession(helperId, account, secret, settings);
        currentOrcidIdRef.id = account.id;
      },
      readResult: (id, linked) => waitForEmResult(id, url, expectedId, linked),
    }));
  } else if (parsed.needLogin && hasSavedSecret) {
    if (account?.type === 'orcid' && paper.platform === 'snapp' && isOriginAllowed(snap.url) && new URL(snap.url).hostname.endsWith('.springernature.com')) {
      const [snBtn] = await webext.scripting.executeScript({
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
          const t = await webext.tabs.get(tabId).catch(() => null);
          if (t?.url && t.url.includes('submission.springernature.com')) break;
          await sleep(700);
        }
      } else {
        throw new Error('页面未提供 ORCID 登录入口。请在投稿页手动登录，密码未填入第三方表单。');
      }
    } else if (account?.type === 'orcid' && isOrcidUrl(snap.url)) {
      await webext.scripting.executeScript({
        target: { tabId },
        func: fillOrcidLoginForm,
        args: [secret.username, secret.password],
      });
      await sleep(4500);
    } else if (allowsPlatformLogin(account?.type, url, snap.url)) {
      let [stdRes] = await webext.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: fillStandardLoginForm,
        args: [secret.username, secret.password, true, new URL(snap.url).origin],
      });
      // For EM portals that land on mainpage.html instead of login.ashx, jump directly to login.ashx and retry.
      if (!stdRes?.result?.filled && paper.platform === 'em') {
        try {
          const loginAshxUrl = new URL('login.ashx', url).href;
          if (isOriginAllowed(loginAshxUrl)) {
            await webext.tabs.update(tabId, { url: loginAshxUrl });
            await waitForTabComplete(tabId, 20000).catch(() => {});
            await sleep(1500);
            [stdRes] = await webext.scripting.executeScript({
              target: { tabId },
              world: 'MAIN',
              func: fillStandardLoginForm,
              args: [secret.username, secret.password, true, new URL(loginAshxUrl).origin],
            });
          }
        } catch {}
      }
      await appendLog(
        paper.journal,
        stdRes?.result?.filled ? '已填写登录表单' : '未能定位匹配的登录表单',
        stdRes?.result?.filled ? 'info' : 'warn'
      );
      await sleep(4500);
    } else {
      throw new Error('登录页面与绑定账号不匹配，已停止自动填写。请在投稿页手动登录。');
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
        await webext.tabs.update(tabId, { url: menuUrl });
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
    const site = emSite(url);
    const targets = parsed.folders.filter((f) => sameEmSite(f.url, site) && EM_FOLDER_TARGET_RE.test(f.label) && !/\(\s*0\s*\)\s*$/.test(f.label));
    const folderSummary = parsed.folders.map((f) => f.label).join(' | ');
    const collected = [];
    const folderLogs = [];
    for (const folder of targets) {
      await webext.tabs.update(tabId, { url: folder.url });
      await waitForTabComplete(tabId, 18000).catch(() => {});
      await sleep(1600);
      let { snap: subSnap, parsed: subParsed } = await waitForEmReady(tabId, 10000);
      if (!sameEmSite(subSnap.url, site)) throw new Error('作者目录未返回目标期刊，已停止本次查询。');
      if (subParsed.needLogin) {
        parsed = { needLogin: true, items: [] };
        break;
      }
      // Fallback: some EM portals require clicking the folder link directly inside AuthorMainMenu (referrer/target check).
      if (!(subParsed.items || []).length && !subParsed.needLogin) {
        const menuUrl = new URL('AuthorMainMenu.aspx', url).href;
        await webext.tabs.update(tabId, { url: menuUrl });
        await waitForTabComplete(tabId, 15000).catch(() => {});
        await sleep(1200);
        const [clRes] = await webext.scripting.executeScript({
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
      if (!sameEmSite(subSnap.url, site) || subParsed.needLogin) throw new Error('作者目录会话已失效，请重试查询。');
      folderLogs.push(folder.label + ' · ' + (subParsed.items || []).length + ' 条');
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
      const [r] = await webext.scripting.executeScript({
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
      const [s2] = await webext.scripting.executeScript({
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

  if (paper.platform === 'em' && !sameEmSite(snap.url, emSite(url))) {
    throw new Error('期刊网址不一致，未更新稿件。');
  }
  const match = findMatchingItem(paper, parsed.items || []);
  if (!match) {
    if (parsed.notFound) {
      throw new Error('详情页返回 Not Found（可能账号不匹配）');
    }
    const itemsLen = (parsed.items || []).length;
    if (itemsLen > 0) {
      await appendLog(paper.journal, '作者列表未能唯一匹配当前稿件，已保留原状态。', 'warn');
      throw new Error('未能唯一匹配目标稿件，请核对稿件号或完整标题。');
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
  if (res.changed && settings.notifyOnChange && webext.notifications?.create) {
    await webext.notifications.create(`mr-${paper.id}-${Date.now()}`, {
      type: 'basic',
      iconUrl: 'icons/128.png',
      title: `稿件状态更新 · ${paper.journal}`,
      message: `${res.prevStatus} → ${match.status}`,
    }).catch(() => {});
  }
  return res;
}

/** Create a non-intrusive background worker tab (never pops a visible popup window over the user's screen). */
async function createSilentWorker() {
  // Prefer an inactive pinned background tab in an existing normal browser window:
  // zero popup window flash, zero focus steal, auto-closed immediately in finally.
  try {
    const wins = await webext.windows.getAll({ windowTypes: ['normal'] });
    const hostWin = wins.find((w) => w.focused) || wins[0];
    if (hostWin?.id) {
      const tab = await webext.tabs.create({
        url: 'about:blank',
        windowId: hostWin.id,
        active: false,
        pinned: true,
      });
      if (tab?.id) return { tabId: tab.id, ownedWinId: null };
    }
  } catch {}

  // Some WebKit hosts do not support pinned tabs or minimized windows.
  try {
    const tab = await webext.tabs.create({ url: 'about:blank', active: false });
    if (tab?.id != null) return { tabId: tab.id, ownedWinId: null };
  } catch {}
  if (!webext.windows?.create) throw new Error('浏览器无法创建后台标签页');

  // Fallback only when no normal browser window exists (e.g. headless background alarm)
  let win = null;
  try {
    win = await webext.windows.create({ url: 'about:blank', type: 'popup', state: 'minimized' });
  } catch {
    win = await webext.windows.create({ url: 'about:blank', type: 'popup', width: 1000, height: 720, focused: false });
  }
  if (win?.id) {
    await webext.windows.update(win.id, { state: 'minimized', focused: false }).catch(() => {});
  }
  return { tabId: win?.tabs?.[0]?.id || null, ownedWinId: win?.id || null };
}

async function runCheckQueue(paperIds = null, scheduled = false) {
  if (isChecking) {
    return { skipped: true, reason: 'already-running' };
  }
  isChecking = true;
  activePaperIds = [];
  const results = { ok: 0, silentOk: 0, changed: 0, failed: 0, errors: [] };
  let ownedWinId = null;
  let hiddenTabId = null;

  try {
    const state = await getAllState();
    const { papers, accounts, settings } = state;
    const accMap = new Map(accounts.map((a) => [a.id, a]));
    let targets = papers.filter(canCheck);
    // A malformed or empty selection never means 'check everything'.
    if (paperIds !== null && (!Array.isArray(paperIds) || !paperIds.length)) return results;
    if (Array.isArray(paperIds)) {
      const set = new Set(paperIds);
      targets = targets.filter((p) => set.has(p.id));
      if (!targets.length) {
        const requested = papers.find((p) => set.has(p.id));
        const reason = !requested
          ? '未找到对应稿件'
          : isDemoPaper(requested)
            ? '示例稿件不参与联网巡检'
            : requested.stage === 'paused'
              ? '该稿件已标记为搁置/暂停'
              : !requested.checkUrl
                ? '该稿件未配置投稿查询网址'
                : '该查询网址不在允许的投稿平台范围内';
        results.failed = 1;
        results.errors.push({ paperId: requested?.id || paperIds[0], journal: requested?.journal || '', error: reason });
        if (requested) {
          await recordPaperError(requested.id, reason);
          await appendLog(requested.journal, `跳过：${reason}`, 'warn');
        }
        return results;
      }
    }

    if (!targets.length) return results;
    activePaperIds = targets.map((p) => p.id);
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
      const wileyAttempts = new Set();

      if (hiddenTabId) {
        for (const paper of needWindow) {
          // Recover automatically if the background tab was closed mid-queue.
          const alive = await webext.tabs.get(hiddenTabId).catch(() => null);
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
          const children = trackEmChildren(webext, hiddenTabId, paper.platform === 'em' ? emSite(paper.checkUrl) : null);
          try {
            let match;
            if (paper.platform === 'wiley') {
              if (wileyOrigin(paper.checkUrl) !== 'https://authors.wiley.com') {
                throw new Error('请将 Wiley 稿件的查询网址设为 Wiley Authors 控制台。');
              }
              await webext.tabs.update(hiddenTabId, {url:paper.checkUrl});
              match = await checkWiley({
                api:webext, tabId:hiddenTabId, paper, account, getSecret:getAccountSecret,
                allowLogin:!scheduled, attempts:wileyAttempts,
              });
            } else {
              const secret = account ? await getAccountSecret(account.id) : null;
              match = await checkInHiddenWindow(hiddenTabId, paper, account, secret, settings, currentOrcidIdRef);
            }
            const res = await applyMatchResult(paper, match, settings, 'bg-tab');
            results.ok++;
            if (res.changed) results.changed++;
            await appendLog(paper.journal, `后台静默登录成功：${match.status}${res.changed ? '（有变化！）' : ''}`, res.changed ? 'ok' : 'info');
          } catch (err) {
            currentOrcidIdRef.id = null;
            results.failed++;
            const msg = err?.message || String(err);
            results.errors.push({ paperId: paper.id, journal: paper.journal, error: msg });
            await recordPaperError(paper.id, msg);
            await appendLog(paper.journal, `跳过：${msg}`, 'warn');
          } finally {
            await children.dispose();
          }
          await sleep(600);
        }
      }
    }

    if (paperIds === null) await setMeta({ lastFullCheckAt: Date.now() });
    await updateBadge();
  } finally {
    if (ownedWinId) {
      await webext.windows.remove(ownedWinId).catch(() => {});
    } else if (hiddenTabId) {
      await webext.tabs.remove(hiddenTabId).catch(() => {});
    }
    isChecking = false;
    activePaperIds = [];
  }
  return results;
}

webext.runtime.onInstalled.addListener(async () => {
  await ensureSeeded();
  await syncAlarm();
  await updateBadge();
});

webext.runtime.onStartup?.addListener(async () => {
  await ensureSeeded();
  await syncAlarm();
  await updateBadge();
  await releases.perform('startup').catch(() => {});
});

webext.notifications?.onClicked?.addListener((id) => {
  if (id === 'mr-version') webext.tabs.create({ url: LATEST }).catch(() => {});
});

webext.alarms?.onAlarm?.addListener(async (alarm) => {
  if (alarm.name === RELEASE_ALARM) {
    await releases.perform('auto').catch(() => {});
    return;
  }
  if (alarm.name === ALARM_NAME && (await getAllState()).settings.intervalMinutes > 0) {
    await runCheckQueue(null, true);
  }
});

webext.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target === 'offscreen') return false;
  (async () => {
    switch (msg.type) {
      case 'release':
        sendResponse({ ok: true, update: await releases.perform(msg.action, msg.value) });
        break;
      case 'check-parser': {
        // Only synthetic data is used, both here and in the settings self-test.
        const parsed = await parseHtml('generic',
          '<table><tr><td>TEST-MR-001</td><td>Local sample manuscript</td><td>Under Review</td></tr></table>', '');
        const item = parsed?.items?.[0];
        if (item?.manuscriptId !== 'TEST-MR-001' || item?.status !== 'Under Review') throw new Error('状态解析结果与本机样本不符');
        sendResponse({ ok: true, mode: typeof DOMParser === 'function' ? 'document' : 'offscreen' });
        break;
      }
      case 'check-progress':
        sendResponse({ ok: true, isChecking, activePaperIds });
        break;
      case 'get-state':
        sendResponse({ ok: true, isChecking, activePaperIds, state: await getAllState() });
        break;
      case 'run-check':
        sendResponse({ ok: true, result: await runCheckQueue(Object.hasOwn(msg, 'paperIds') ? msg.paperIds ?? [] : null) });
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
