import { emAuthorPage, inspectEmLogin, readEmCallback } from '../content/em-login.js';
import { getPageAuthState } from '../content/autofill.js';
import { isOriginAllowed, isOrcidUrl } from './constants.js';

export function emSite(raw) {
  if (!isOriginAllowed(raw)) return null;
  const u = new URL(raw);
  const code = (u.pathname.split('/')[1] || '').toLowerCase();
  return u.hostname.endsWith('.editorialmanager.com') && /^[a-z0-9_-]+$/.test(code)
    ? { origin: u.origin, code } : null;
}

export function sameEmSite(raw, site) {
  const target = emSite(raw);
  return !!target && !!site && target.origin === site.origin && target.code === site.code;
}

export function orcidNumber(value) {
  const id = String(value || '').trim().toUpperCase().replace(/^HTTPS:\/\/ORCID\.ORG\//, '');
  return /^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(id) ? id : '';
}

export function isEmReturn(raw, site) {
  return sameEmSite(raw, site) && /^\/[^/]+\/(?:DotNetPopUps\/)?OrcidPopUp\.aspx$/i.test(new URL(raw).pathname);
}

function isEmShell(raw, site) {
  return sameEmSite(raw, site) &&
    /^\/[^/]+\/(?:default2?|OrcidAuthenticate|AuthorMainMenu)\.aspx$/i.test(new URL(raw).pathname);
}

// EM may open the new account picker in a second window during login or
// folder navigation. Never enumerate unrelated tabs, close an active tab,
// or touch a tab which has left the expected journal since it was opened.
export function trackEmChildren(api, openerTabId, site) {
  const children = new Set();
  const onCreated = tab => {
    if (tab.openerTabId === openerTabId && tab.id != null) children.add(tab.id);
  };
  const belongs = tab => tab?.openerTabId === openerTabId && isEmShell(tab.url, site);
  const read = id => api.tabs.get(id).catch(() => null);
  if (site) api.tabs.onCreated?.addListener(onCreated);
  return {
    async hasJournalWindow() {
      for (const id of children) if (belongs(await read(id))) return true;
      return false;
    },
    async dispose() {
      if (site) api.tabs.onCreated?.removeListener(onCreated);
      for (const id of children) {
        const tab = await read(id);
        if (belongs(tab) && tab.active === false && !tab.pinned) {
          await api.tabs.remove(id).catch(() => {});
        }
      }
    },
  };
}

function checkState(state) {
  if (state === 'mismatch') throw new Error('期刊展示的 ORCID 与绑定账号不符，未选择其他账号。');
  if (state === 'challenge') throw new Error('官网要求本人完成验证。请在投稿页完成验证后重试。');
  if (state === 'link-required') throw new Error('期刊提示需要关联 ORCID。请在官网完成账号关联后重试。');
  if (state === 'foreign') throw new Error('登录页已切换到其他站点或期刊，已停止查询。');
  if (state === 'stale') throw new Error('期刊登录页在验证过程中已更换，未重复提交。请重试查询。');
}

export async function loginLinkedEmRecord(api, tabId, site, expectedId) {
  const expected = orcidNumber(expectedId);
  if (!expected) throw new Error('需要绑定账号的 ORCID iD 才能确认期刊已有账号，未执行关联操作。');
  const tab = await api.tabs.get(tabId);
  if (!sameEmSite(tab.url, site)) checkState('foreign');
  const [result] = await api.scripting.executeScript({
    target: { tabId }, world: 'MAIN', func: inspectEmLogin,
    args: [site, 'login-existing', null, { expectedId: expected }],
  });
  checkState(result?.result?.state);
  if (!['submitted', 'signed-in'].includes(result?.result?.state)) checkState('stale');
}

export function verifyEmCallback(reply, expected) {
  if (reply?.error) throw new Error('期刊未接受本次 ORCID 验证，请检查该期刊的账号关联。');
  if (reply?.authenticated !== true) return null;
  const id = orcidNumber(reply.orcidId);
  if (!id || (expected && id !== expected)) {
    throw new Error('ORCID 返回的身份与绑定账号不符，未提交登录或更新稿件。');
  }
  return { authenticated: true, orcidId: id };
}

// During redirects a frame can disappear between tabs.get and executeScript.
// Only read-only probes may be repeated. Never replay a login submission.
export async function connectEmOrcid({
  api, tabId, paperUrl, expectedId, ensureSession, readResult,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now,
}) {
  const site = emSite(paperUrl);
  if (!site) throw new Error('请使用对应期刊的 Editorial Manager 网址。');
  const expected = orcidNumber(expectedId);
  if (expectedId && !expected) throw new Error('绑定账号的 ORCID iD 格式不正确。');
  const ticket = crypto.randomUUID();
  const tabInfo = async (id) => {
    const tab = await api.tabs.get(id).catch(() => null);
    if (!tab) throw new Error('查询标签页已关闭。');
    return tab;
  };
  const run = async (id, func, args = [], main = false) => {
    const options = { target: { tabId: id }, func, args };
    if (main) options.world = 'MAIN';
    const [out] = await api.scripting.executeScript(options);
    return out?.result;
  };
  const control = (action, reply = null) => run(tabId, inspectEmLogin, [site, action, ticket, reply], true);
  const pollEntry = async (duration) => {
    const start = now();
    let revealed = false, last = null;
    while (now() - start < duration) {
      const tab = await tabInfo(tabId);
      if (sameEmSite(tab.url, site)) {
        const state = await control('inspect').catch(() => null);
        if (state) {
          last = state;
          checkState(state.state);
          if (['ready', 'signed-in', 'linked'].includes(state.state)) return state;
          if (!revealed && state.canReveal && now() - start >= 1500) {
            revealed = true;
            await control('reveal').catch(() => null);
          }
        }
      } else if (tab.status === 'complete' && tab.url && !tab.url.startsWith('about:')) {
        checkState('foreign');
      }
      await sleep(450);
    }
    return last;
  };

  // The EM login frame redirects when opened as a top-level page. Let the
  // journal shell load and, if needed, select its regular Login navigation.
  let entry = await pollEntry(12500);
  if (!['ready', 'signed-in', 'linked'].includes(entry?.state)) {
    const shell = new URL('/' + site.code + '/Default.aspx?pg=login.asp', site.origin).href;
    await api.tabs.update(tabId, { url: shell });
    await sleep(500);
    entry = await pollEntry(15500);
  }
  const useExisting = async () => {
    await loginLinkedEmRecord(api, tabId, site, expected);
    return readResult(tabId, true);
  };
  if (entry?.state === 'linked') return useExisting();
  if (entry?.state === 'signed-in') return readResult(tabId);
  if (entry?.state === 'disabled') throw new Error('该期刊当前未启用 ORCID 登录，请核对绑定方式。');
  if (entry?.state !== 'ready') throw new Error('期刊登录页加载超时，尚未识别到可用的 ORCID 入口。可重试查询。');

  const parent = await tabInfo(tabId);
  const helper = await api.tabs.create({
    url: 'about:blank', active: false,
    ...(parent.windowId != null ? { windowId: parent.windowId } : {}),
  });
  if (helper?.id == null) throw new Error('无法创建后台验证标签页。');
  const children = trackEmChildren(api, helper.id, site);
  const resumeInJournal = async () => {
    const current = await tabInfo(tabId);
    if (!sameEmSite(current.url, site)) checkState('foreign');
    await api.tabs.update(tabId, { url: paperUrl });
    return readResult(tabId);
  };
  try {
    // Preserve the original page and its frame tree during the whole flow.
    await ensureSession(helper.id);
    const ready = await pollEntry(6500);
    if (ready?.state === 'linked') return await useExisting();
    if (ready?.state === 'signed-in') return await readResult(tabId);
    if (ready?.state !== 'ready') checkState('stale');
    const start = await control('start');
    if (start?.state === 'signed-in') return await readResult(tabId);
    if (start?.state === 'linked') return await useExisting();
    checkState(start?.state);
    if (start?.state !== 'ready') checkState('stale');
    if (start.mode === 'popup') {
      if (!isEmReturn(start.popupUrl, site)) checkState('foreign');
      await api.tabs.update(helper.id, { url: start.popupUrl });
    } else if (start.mode !== 'sso') {
      checkState('foreign');
    }
    const popup = start.mode === 'popup';
    const authTab = popup ? helper.id : tabId;
    const since = now();
    let leftJournal = false, consentSince = 0;
    while (now() - since < 42000) {
      await sleep(600);
      const tab = await api.tabs.get(authTab).catch(() => null);
      if (!tab) {
        if (popup && await children.hasJournalWindow()) return await resumeInJournal();
        throw new Error('期刊验证标签页已关闭，未更新稿件。');
      }
      const url = tab.url || '';
      if (popup && await children.hasJournalWindow()) return await resumeInJournal();
      if (!url || url === 'about:blank' || tab.status === 'loading') continue;
      if (isOrcidUrl(url)) {
        leftJournal = true;
        const info = await run(authTab, getPageAuthState).catch(() => null);
        if (info?.hasChallenge) checkState('challenge');
        if (info?.hasOrcidInvalid) throw new Error('ORCID 登录未通过，已停止自动尝试。');
        if (info?.hasAuthorizeBtn && /\/oauth\/authorize\b/i.test(new URL(url).pathname)) {
          consentSince ||= now();
          if (now() - consentSince >= 3500) throw new Error('ORCID 需要你确认新的授权，请到官网确认后重试。');
        }
        continue;
      }
      if (!popup && new URL(url).hostname === 'id.editorialmanager.com') {
        leftJournal = true;
        continue;
      }
      if (!sameEmSite(url, site)) checkState('foreign');
      if (!popup) {
        const current = await control('inspect').catch(() => null);
        checkState(current?.state);
        if (current?.state === 'signed-in' || (leftJournal && current?.state !== 'ready')) break;
        continue;
      }
      if (!isEmReturn(url, site)) {
        if (isEmShell(url, site)) return await resumeInJournal();
        checkState('foreign');
      }
      const result = await run(authTab, readEmCallback, [site]).catch(() => null);
      const verified = verifyEmCallback(result, expected);
      if (!verified) continue;
      // No top-level navigation here: the callback belongs to the original
      // login frame. A successful navigation can destroy the script context.
      const current = await tabInfo(tabId);
      if (!sameEmSite(current.url, site)) checkState('foreign');
      let submission;
      try { submission = await control('return', verified); }
      catch { return await readResult(tabId); }
      checkState(submission?.state);
      if (!['submitted', 'signed-in'].includes(submission?.state)) checkState('stale');
      return await readResult(tabId);
    }
    if (popup && await children.hasJournalWindow()) return await resumeInJournal();
    if (popup) throw new Error('ORCID 暂未返回期刊确认结果，原稿件状态已保留。请稍后重试。');
    return await readResult(tabId);
  } finally {
    await children.dispose();
    await api.tabs.remove(helper.id).catch(() => {});
  }
}

const authorProblems = {
  challenge: 'Editorial Manager 要求本人完成安全验证。请在投稿页验证后重试。',
  rejected: 'Editorial Manager 未接受登录信息，请核对该期刊的独立账号。未重复登录。',
  reset: '期刊要求本人更新密码，已停止登录。',
  unsafe: '登录表单的提交位置或方式与目标期刊不符，未提交密码。',
  foreign: '已跳转到其他期刊或站点，未提交登录或更新稿件。',
  ambiguous: '发现多个作者登录表单，无法确认目标，已停止填写。',
  blocked: '作者登录表单未就绪，未重复提交。',
  missing: '该期刊的 EM 独立账号未保存完整登录信息。',
  stale: '作者登录页已切换，未重复提交。',
};

export async function loginEmAuthor({
  api, tabId, paper, account, getSecret, attempts, readResult,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now,
}) {
  const site = emSite(paper.checkUrl);
  if (!site || account?.type !== 'em' || !account.id || paper.accountId !== account.id) {
    throw new Error('请核对稿件绑定的 EM 独立账号及期刊网址。');
  }
  const key = JSON.stringify([site.origin, site.code, account.id]);
  const control = async (action, secret) => {
    const tab = await api.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error('期刊登录标签页已关闭。');
    if (tab.status === 'loading' || tab.pendingUrl) return 'loading';
    if (!sameEmSite(tab.url, site)) throw new Error(authorProblems.foreign);
    const args = [site, action];
    if (action === 'submit') args.push(secret.username, secret.password);
    const [out] = await api.scripting.executeScript({target:{tabId}, func:emAuthorPage, args}).catch(() => []);
    const stage = out?.result || (action === 'submit' ? 'uncertain' : 'loading');
    if (Object.hasOwn(authorProblems, stage)) throw new Error(authorProblems[stage]);
    return stage;
  };
  const since = now();
  const opened = new Set();
  let submittedAt = null, last;
  while (now() - (submittedAt ?? since) < (submittedAt === null ? 22000 : 30000)) {
    const state = await control('inspect');
    last = state;
    if (state === 'records') return readResult(tabId);
    if (submittedAt === null) {
      if ((state === 'reveal' || state === 'expand') && !opened.has(state) && now() - since >= 600) {
        opened.add(state);
        await control(state);
      } else if (state === 'ready') {
        if (attempts.has(key)) throw new Error('本轮已尝试登录该期刊的独立账号，未重复提交。');
        const secret = await getSecret(account.id);
        if (!secret?.username || !secret?.password) throw new Error(authorProblems.missing);
        attempts.add(key);
        const response = await control('submit', secret);
        if (response === 'records') return readResult(tabId);
        if (!['submitted', 'uncertain'].includes(response)) throw new Error(authorProblems.stale);
        // During a navigation the reply can be lost. Only inspect from now on.
        submittedAt = now();
      }
    }
    await sleep(500);
  }
  if (submittedAt !== null) throw new Error('已尝试作者登录，期刊尚未返回稿件目录。未重复提交，请在投稿页确认。');
  if (last === 'no-author') throw new Error('该期刊未显示独立账号的 Author Login 入口，未提交密码。');
  throw new Error('期刊的内嵌作者登录页尚未就绪，未提交密码。请稍后重试。');
}
