import { isOriginAllowed } from './lib/constants.js';
import { getAllState, ensureSeeded, recordPaperStatus, recordPaperError, appendLog, setMeta, saveSettings } from './lib/store.js';
import { getAccountSecret } from './lib/vault.js';
import { isMatchingTitle } from './lib/normalize.js';
import { fillOrcidLoginForm, fillStandardLoginForm, extractFullHtmlSnapshot } from './content/autofill.js';

const ALARM_NAME = 'mr-auto-check';
let isChecking = false;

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

/** Attempt 100% silent HTTP fetch (no tab/window created at all). Returns matched item or null if login/JS is needed. */
async function trySilentFetch(paper) {
  if (!paper.checkUrl || !isOriginAllowed(paper.checkUrl)) return null;
  // Wiley dashboard is a React SPA; skip straight to silent background window if needed
  if (paper.platform === 'wiley') return null;

  try {
    const res = await silentFetchHtml(paper.checkUrl);
    if (!res.ok) return null;
    let parsed = await parseHtml(paper.platform, res.html, res.url);

    // For EM Author Main Menu, silently fetch inner folder pages
    if (paper.platform === 'em' && parsed.isMenu && parsed.folders?.length) {
      const targets = parsed.folders.filter((f) =>
        /Submissions Being Processed|Submissions Needing Revision|Submissions with a Decision/i.test(f.label)
      );
      const collected = [];
      for (const folder of targets) {
        const sub = await silentFetchHtml(folder.url);
        if (!sub.ok) continue;
        const subParsed = await parseHtml('em', sub.html, sub.url);
        if (subParsed.needLogin) return null;
        collected.push(...(subParsed.items || []));
      }
      parsed = { needLogin: false, items: collected };
    }

    if (parsed.needLogin) return null;
    const match = findMatchingItem(paper, parsed.items || []);
    return match ? { match, parsed } : null;
  } catch {
    return null;
  }
}

function findMatchingItem(paper, items) {
  if (!items || !items.length) return null;
  if (paper.manuscriptId) {
    const byId = items.find((it) => it.manuscriptId && it.manuscriptId.toLowerCase() === paper.manuscriptId.toLowerCase());
    if (byId) return byId;
  }
  if (paper.title) {
    const byTitle = items.find((it) => isMatchingTitle(it.title, paper.title));
    if (byTitle) return byTitle;
  }
  if (items.length === 1) return items[0];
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

async function safeExtractTab(tabId) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: extractFullHtmlSnapshot,
  });
  return res?.result || { url: '', html: '' };
}

async function ensureOrcidSession(tabId, account, secret, settings) {
  if (!secret?.username || !secret?.password) {
    throw new Error(`账号「${account?.label || 'ORCID'}」尚未录入密码`);
  }
  await chrome.tabs.update(tabId, { url: 'https://orcid.org/signout' });
  await sleep(1000);
  await waitForTabComplete(tabId, 12000).catch(() => {});
  await chrome.tabs.update(tabId, { url: 'https://orcid.org/signin' });
  await waitForTabComplete(tabId, 15000);
  await sleep(1000);
  const [fillRes] = await chrome.scripting.executeScript({
    target: { tabId },
    func: fillOrcidLoginForm,
    args: [secret.username, secret.password],
  });
  if (!fillRes?.result?.filled) throw new Error('未能定位 ORCID 登录表单');
  await sleep(4500);
  await waitForTabComplete(tabId, 15000).catch(() => {});
  await sleep(settings.orcidSwitchDelayMs || 1500);
}

async function checkInHiddenWindow(tabId, paper, account, secret, settings, currentOrcidIdRef) {
  const url = paper.checkUrl;
  if (!url || !isOriginAllowed(url)) {
    throw new Error(`未授权或不支持的网址：${url || '空'}`);
  }

  if (account?.type === 'orcid' && currentOrcidIdRef.id !== account.id) {
    if (secret?.username && secret?.password) {
      await ensureOrcidSession(tabId, account, secret, settings);
      currentOrcidIdRef.id = account.id;
    }
  }

  await chrome.tabs.update(tabId, { url });
  await waitForTabComplete(tabId, 20000);
  await sleep(1800);

  let snap = await safeExtractTab(tabId);
  let parsed = await parseHtml(paper.platform, snap.html, snap.url);

  if (parsed.needLogin && secret?.username && secret?.password) {
    if (paper.platform === 'snapp' && snap.url.includes('orcid.org')) {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: fillOrcidLoginForm,
        args: [secret.username, secret.password],
      });
    } else if (isOriginAllowed(snap.url)) {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: fillStandardLoginForm,
        args: [secret.username, secret.password, true],
      });
    }
    await sleep(5000);
    await waitForTabComplete(tabId, 20000).catch(() => {});
    await sleep(2000);
    snap = await safeExtractTab(tabId);
    parsed = await parseHtml(paper.platform, snap.html, snap.url);
  }

  if (paper.platform === 'em' && parsed.isMenu && parsed.folders?.length) {
    const targets = parsed.folders.filter((f) =>
      /Submissions Being Processed|Submissions Needing Revision|Submissions with a Decision/i.test(f.label)
    );
    const collected = [];
    for (const folder of targets) {
      await chrome.tabs.update(tabId, { url: folder.url });
      await waitForTabComplete(tabId, 15000);
      await sleep(1200);
      const subSnap = await safeExtractTab(tabId);
      const subParsed = await parseHtml('em', subSnap.html, subSnap.url);
      collected.push(...(subParsed.items || []));
    }
    parsed = { needLogin: false, items: collected };
  }

  if (parsed.needLogin) {
    throw new Error('登录已过期或需要人工验证，请在「账号矩阵」确认密码');
  }

  const match = findMatchingItem(paper, parsed.items || []);
  if (!match) {
    throw new Error(parsed.notFound ? '详情页返回 Not Found（可能账号不匹配）' : '未在页面中匹配到该稿件');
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

async function runCheckQueue(paperIds = null) {
  if (isChecking) return { skipped: true, reason: 'already-running' };
  isChecking = true;
  const results = { ok: 0, silentOk: 0, changed: 0, failed: 0, errors: [] };
  let hiddenWin = null;
  let hiddenTabId = null;

  try {
    const state = await getAllState();
    const { papers, accounts, settings } = state;
    const accMap = new Map(accounts.map((a) => [a.id, a]));
    let targets = papers.filter((p) => p.stage !== 'paused' && p.checkUrl && isOriginAllowed(p.checkUrl));
    if (Array.isArray(paperIds) && paperIds.length) {
      const set = new Set(paperIds);
      targets = targets.filter((p) => set.has(p.id));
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

    // Pass 2: Minimized background window (never steals focus, closed immediately after)
    if (needWindow.length > 0) {
      hiddenWin = await chrome.windows.create({
        url: 'about:blank',
        type: 'popup',
        width: 1100,
        height: 760,
        state: 'minimized',
        focused: false,
      });
      hiddenTabId = hiddenWin.tabs?.[0]?.id || null;
      const currentOrcidIdRef = { id: null };

      if (hiddenTabId) {
        for (const paper of needWindow) {
          const account = accMap.get(paper.accountId) || null;
          const secret = paper.accountId ? await getAccountSecret(paper.accountId) : null;
          try {
            const match = await checkInHiddenWindow(hiddenTabId, paper, account, secret, settings, currentOrcidIdRef);
            const res = await applyMatchResult(paper, match, settings, 'bg-window');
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
    if (hiddenWin?.id) {
      await chrome.windows.remove(hiddenWin.id).catch(() => {});
    }
    isChecking = false;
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
