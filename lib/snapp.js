import { getPageAuthState } from '../content/autofill.js';
import { snappPage } from '../content/snapp.js';
import { isOriginAllowed, isOrcidUrl } from './constants.js';
import { findMatchingItem } from './normalize.js';

const portals = new Set(['submission.springernature.com', 'link.springernature.com', 'my-profile.springernature.com']);
const identity = new Set(['idp.springernature.com', 'idp-personal-authenticator.springernature.com',
  'idp-external-authenticator.springernature.com', 'idp-google-authenticator.nature.com']);
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const failures = {
  unavailable: 'Springer Nature 暂时无法提供服务（Application Unavailable）。已保留原状态，请稍后重试。',
  'not-found': 'Springer Nature 未找到稿件页。请核对详情链接和当前登录账号。',
  challenge: '官网要求本人完成安全验证。请在投稿页验证后重试。',
  consent: '需要本人确认新的授权或账号关联，已停止自动操作。',
  foreign: '登录入口或跳转网址与 Springer Nature 不符，已停止操作。',
  ambiguous: '页面有多个 ORCID 入口，未自动选择。',
  rejected: 'ORCID 登录未通过，未重复提交。请核对保存的账号。',
  mismatch: '当前 ORCID 身份与绑定账号不一致或无法核实，未继续登录。',
  missing: 'Springer Nature 需要登录。请核对绑定的 ORCID 或在浏览器登录后重试。',
  switched: 'Springer Nature 返回了其他稿件的详情，已保留原状态。',
  duplicate: '本轮已尝试该账号的 ORCID 登录，未重复提交。',
  blocked: 'Springer Nature 尚未完成登录跳转，未重复提交。请稍后重试。',
};

export function snappPortal(raw) {
  return isOriginAllowed(raw) && portals.has(new URL(raw).hostname);
}

function detailId(raw) {
  const id = new URL(raw).pathname.match(/\/submission-details\/([^/]+)\/?$/i)?.[1] || '';
  return uuid.test(id) ? id.toLowerCase() : '';
}

function stop(stage) { throw new Error(failures[stage]); }

export function snappMatch(paper, snap, parsed) {
  if (!snappPortal(snap.url)) stop('foreign');
  const fromLink = detailId(paper.checkUrl);
  const requested = String(paper.manuscriptId || '').toLowerCase().trim();
  const actual = detailId(snap.url);
  if (fromLink && requested && uuid.test(requested) && fromLink !== requested) stop('switched');
  if (actual && ((fromLink && actual !== fromLink) || (uuid.test(requested) && actual !== requested))) stop('switched');
  if (parsed.notFound) stop('not-found');
  if (parsed.unavailable) stop('unavailable');
  if (parsed.challenge) stop('challenge');
  if (parsed.needLogin || parsed.emptyShell) return null;
  // A redirect to a dashboard must not overwrite detailed reviewer counts.
  if (fromLink && !actual) return null;
  const match = findMatchingItem(paper, parsed.items || []);
  if (!match?.status?.trim()) return null;
  if (actual && match.manuscriptId?.toLowerCase() !== actual) stop('switched');
  if (/^peer review\s*$/i.test(match.status) && /^peer review\s+[—–].+review/i.test(paper.status || '')) {
    return null;
  }
  if (!actual || !uuid.test(requested)) {
    const norm = v => String(v || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    if (!norm(paper.title) || norm(match.title) !== norm(paper.title)) return null;
  }
  return match;
}

// Visit the tracked paper first. The user's current browser session may
// already have access. No site cookies are enumerated or removed.
export async function checkSnapp({
  api, tabId, paper, account, readPortal, ensureSession, attempts, allowLogin = true,
  now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
}) {
  if (!snappPortal(paper.checkUrl)) stop('foreign');
  const saved = String(paper.manuscriptId || '').trim().toLowerCase();
  const target = detailId(paper.checkUrl);
  if (target && uuid.test(saved) && saved !== target) stop('switched');
  const visit = () => api.tabs.update(tabId, {url:paper.checkUrl});
  const exec = async (func, ...args) => {
    const [reply] = await api.scripting.executeScript({target:{tabId},func,args}).catch(() => []);
    return reply?.result;
  };
  let prepared = false, clicked = false, continued = false, expected = '';
  let sawPortal = false, last = '', started = now();
  const prepare = async () => {
    if (!allowLogin) throw new Error('Springer Nature 会话已过期。定时巡检未发起登录，请手动重试。');
    if (!account?.id || account.type !== 'orcid' || account.id !== paper.accountId) stop('missing');
    if (attempts.has(account.id)) stop('duplicate');
    attempts.add(account.id);
    expected = await ensureSession();
    prepared = true;
    // Starting at the original URL avoids reusing a stale OAuth request.
    await visit();
    started = now();
  };
  await visit();
  while (now() - started < 38000) {
    await sleep(600);
    const tab = await api.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error('Springer Nature 查询标签页已关闭。');
    if (tab.pendingUrl || tab.status === 'loading' || !tab.url || tab.url === 'about:blank') continue;
    if (isOrcidUrl(tab.url)) {
      const info = await exec(getPageAuthState);
      if (!info) continue;
      if (info.hasChallenge) stop('challenge');
      if (info.hasAuthorizeBtn) stop('consent');
      if (info.hasOrcidInvalid) stop('rejected');
      if (!info.chooser && !info.hasOrcidForm) continue;
      if (!prepared) {
        await prepare();
      } else if (info.chooser && !continued) {
        if (!expected || info.detectedOrcidId !== expected) stop('mismatch');
        continued = true;
        const result = await exec(getPageAuthState, 'continue', expected);
        if (result && !result.clicked) stop('mismatch');
      }
      continue;
    }
    if (!isOriginAllowed(tab.url) || !(snappPortal(tab.url) || identity.has(new URL(tab.url).hostname))) stop('foreign');
    const phase = await exec(snappPage, 'inspect');
    if (Object.hasOwn(failures, phase)) stop(phase);
    last = phase || last;
    if (phase === 'login') {
      if (!prepared) await prepare();
      else if (!clicked) {
        clicked = true;
        const result = await exec(snappPage, 'login');
        if (Object.hasOwn(failures, result)) stop(result);
        if (result && result !== 'clicked') stop('blocked');
      }
    } else if (phase === 'portal' && snappPortal(tab.url)) {
      sawPortal = true;
      const page = await readPortal(tabId);
      if (!page?.snap?.url || page.snap.url !== tab.url) continue;
      const match = snappMatch(paper, page.snap, page.parsed);
      if (match) return match;
    }
  }
  if (last === 'identity' && !clicked) throw new Error('Springer Nature 登录页未显示可用的 ORCID 入口。');
  if (sawPortal && last === 'portal') throw new Error('Springer Nature 页面未能唯一确认目标稿件及状态，已保留原记录。');
  if (prepared || clicked) stop('blocked');
  throw new Error('Springer Nature 页面尚未加载完成，请稍后重试。');
}
