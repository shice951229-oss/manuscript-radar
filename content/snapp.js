// This runs in the actual page, also rechecking the origin when acting.
// Never return OAuth parameters, an IDP document or unrelated dashboard rows.
export function snappPage(action = 'inspect') {
  const host = location.hostname;
  const identity = ['idp.springernature.com', 'idp-personal-authenticator.springernature.com',
    'idp-external-authenticator.springernature.com', 'idp-google-authenticator.nature.com'];
  const portal = ['submission.springernature.com', 'link.springernature.com', 'my-profile.springernature.com'];
  if (location.protocol !== 'https:' || location.port || location.username || location.password ||
      ![...portal, ...identity].includes(host)) return 'foreign';
  const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
  if (!text) return 'loading';
  const visible = el => !!el?.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  if (/application (?:is (?:currently )?)?unavailable|service (?:temporarily )?unavailable|系统暂不可用|应用程序不可用/i.test(text) ||
      /application unavailable/i.test(document.title)) return 'unavailable';
  if (/verify (?:that )?you are (?:a )?human|enter (?:the |your )?(?:authentication|verification|security|one.time) code|complete (?:the )?(?:re)?captcha|请输入验证码|人机验证/i.test(text) ||
      visible(document.querySelector('input[autocomplete="one-time-code"],input[name="verificationCode"]'))) return 'challenge';
  if (/link (?:a |your )?(?:springer nature )?account to|confirm (?:your )?account link|accept (?:the )?terms to continue|关联您的账号/i.test(text)) return 'consent';
  if (/\b(?:page not found|404 not found|not found)\b|未找到该稿件/i.test(text) && !/current status|当前状态/i.test(text)) return 'not-found';
  const choices = [...document.querySelectorAll('a[href]')].filter(el => visible(el) &&
    /^(?:(?:continue|sign\s*in|log\s*in) with (?:an? )?orcid(?: iD)?|使用\s*ORCID\s*(?:继续|登录)|通过\s*ORCID\s*登录)$/i.test(el.innerText.trim().replace(/\s+/g,' ')));
  if (choices.length > 1) return 'ambiguous';
  if (choices.length === 1) {
    const link = choices[0], url = new URL(link.href);
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
        !/^(?:_self|_top|)$/i.test(link.target) || !identity.includes(url.hostname) ||
        !/^\/(?:oauth\/)?orcid\/(?:pre-auth|login|authorize)\/?$/i.test(url.pathname)) return 'foreign';
    if (action !== 'login') return 'login';
    link.click();
    return 'clicked';
  }
  if (identity.includes(host) || /log in,?\s*or register|登录[，,\s]*或注册/i.test(text)) return 'identity';
  return 'portal';
}
