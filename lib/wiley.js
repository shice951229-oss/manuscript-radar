import {wileyPage, wileyRecords} from '../content/wiley.js';

const AUTHORS = 'https://authors.wiley.com';
const CONNECT = 'https://wiley.scienceconnect.io';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export function wileyOrigin(value) {
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    return [AUTHORS, CONNECT].includes(url.origin) ? url.origin : null;
  } catch { return null; }
}

const messages = {
  outside: 'Wiley 已转到其他站点，未在该页填写登录信息。',
  challenge: 'Wiley 要求本人完成安全验证。请在「打开投稿页」完成验证后重试。',
  rejected: 'Wiley 未接受登录信息。请核对绑定的账号，已停止自动尝试。',
  enrollment: 'Wiley 要求注册、创建或更新密码。请在官网自行完成，插件不会更改账号。',
  mismatch: 'Wiley 当前登录邮箱与绑定账号不一致或无法核对，未提交密码。',
  'unsafe-form': 'Wiley 登录表单的提交地址或方式不符合预期，已停止填写。',
  ambiguous: 'Wiley 页面有多个登录选项，无法确认目标表单，已停止填写。',
  'unknown-form': '未识别 Wiley 登录按钮，请打开投稿页确认登录方式。',
  blocked: 'Wiley 登录表单尚不能提交，未重复尝试。',
  missing: 'Wiley 需要登录。请绑定 Wiley 账号并保存登录信息，或在浏览器登录后重试。',
  empty: 'Wiley 作者列表中没有匹配稿件，请确认当前会话和稿件号。',
};

function checkPhase(phase) {
  if (Object.hasOwn(messages, phase)) throw new Error(messages[phase]);
}

export async function wileyStep(api, tabId, action = 'inspect', secret = null, continued = false) {
  const tab = await api.tabs.get(tabId).catch(() => null);
  if (!tab) throw new Error('Wiley 查询标签页已关闭。');
  if (tab.status === 'loading' || tab.pendingUrl || tab.url === 'about:blank') return 'loading';
  const origin = wileyOrigin(tab.url);
  if (!origin || (action !== 'inspect' && origin !== CONNECT)) return 'outside';
  const args = [action];
  if (action === 'email' || action === 'password') {
    if (!secret?.username || !secret?.password) return 'missing';
    args.push(secret.username);
    if (action === 'password') args.push(secret.password, continued);
  }
  // During a redirect the document can be replaced between get() and
  // executeScript(). Only an inspection may be repeated after losing a reply.
  try {
    const [res] = await api.scripting.executeScript({target:{tabId},func:wileyPage,args});
    return res?.result || (action === 'inspect' ? 'loading' : 'blocked');
  } catch {
    return action === 'inspect' ? 'loading' : 'blocked';
  }
}

export async function checkWiley({api, tabId, paper, account, getSecret, allowLogin = true, attempts = new Set(), clock = Date.now, sleep = pause}) {
  if (wileyOrigin(paper.checkUrl) !== AUTHORS) throw new Error(messages.outside);
  const deadline = clock() + 45000;
  let emailSent = false, passwordSent = false, listSeen = false, secret = null;
  const id = String(paper.manuscriptId || '').trim();
  const title = paper.title === paper.journal ? '' : (paper.title || '');
  while (clock() < deadline) {
    const phase = await wileyStep(api, tabId);
    checkPhase(phase);
    if (phase === 'records') {
      listSeen = true;
      const [res] = await api.scripting.executeScript({
        target:{tabId}, func:wileyRecords, args:[id, id && !/^pending/i.test(id) ? '' : title],
      }).catch(() => []);
      const rows = res?.result;
      if (rows?.length === 1 && rows[0].status && (!id || /^pending/i.test(id) ||
          rows[0].manuscriptId?.toLowerCase() === id.toLowerCase())) return rows[0];
    } else if ((phase === 'email' && !emailSent && !passwordSent) || (phase === 'password' && !passwordSent)) {
      if (!allowLogin) throw new Error('Wiley 会话已过期。定时巡检未发起登录，请单独重试该篇或在官网完成登录。');
      if (account?.type !== 'wiley' || !account.id || account.id !== paper.accountId) throw new Error(messages.missing);
      if (!secret) {
        if (attempts.has(account.id)) throw new Error('本轮已尝试登录该 Wiley 账号，未重复提交。请在官网确认后重试。');
        attempts.add(account.id);
        secret = await getSecret(account.id);
      }
      const result = await wileyStep(api, tabId, phase, secret, emailSent);
      checkPhase(result);
      if (result === 'submitted') {
        if (phase === 'email') emailSent = true;
        else passwordSent = true;
      }
    }
    await sleep(600);
  }
  if (listSeen) throw new Error('Wiley 已加载稿件列表，但未能唯一核对稿件和状态，已保留原状态。');
  if (passwordSent) throw new Error('Wiley 已提交登录表单，但未能在时限内加载作者列表。请稍后重试。');
  if (emailSent) throw new Error('Wiley 邮箱步骤未进入密码页或作者列表。请在投稿页确认登录方式。');
  throw new Error('Wiley 仍在加载或跳转，未读到稿件列表。请稍后重试。');
}
