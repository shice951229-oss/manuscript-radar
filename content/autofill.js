// Safe login autofill & page-state extractor functions injected ONLY by background.js
// into origin-verified tabs that the user explicitly tracks.

export function setInputValueClean(el, value) {
  el.focus();
  const proto = Object.getPrototypeOf(el);
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc?.set) desc.set.call(el, '');
  else el.value = '';
  el.dispatchEvent(new Event('input', { bubbles: true }));
  if (desc?.set) desc.set.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

export function fillOrcidLoginForm(username, password) {
  if (location.origin !== 'https://orcid.org' || !/^\/signin\/?$/i.test(location.pathname)) return { filled: false, reason: 'origin' };
  const u = document.querySelector('input[formcontrolname="username"], input[name="username"], input[type="email"]');
  const p = document.querySelector('input[formcontrolname="password"], input[name="password"], input[type="password"]');
  if (!u || !p) return { filled: false, reason: 'missing-inputs' };

  if (u.form !== p.form || (p.form && new URL(p.form.action || location.href).origin !== location.origin)) {
    return { filled: false, reason: 'invalid-form' };
  }
  const host = p.form || document;
  const btn = host.querySelector('#signin-button, button[type="submit"]') ||
    Array.from(host.querySelectorAll('button')).find(b => /sign in to orcid|登录\s*ORCID/i.test(b.textContent || ''));
  if (!btn || (btn.hasAttribute('formaction') && new URL(btn.formAction).origin !== location.origin)) {
    return { filled: false, reason: 'invalid-submit' };
  }
  const setVal = (el, val) => {
    el.focus();
    const desc = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
    // Always clear any browser-autofilled or leftover value before writing
    if (typeof el.select === 'function') el.select();
    if (desc?.set) desc.set.call(el, '');
    else el.value = '';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    if (desc?.set) desc.set.call(el, val);
    else el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  };

  setVal(u, username);
  setVal(p, password);
  if (btn.disabled) return { filled: true, clicked: false };
  btn.click();
  return { filled: true, clicked: true };
}

// ORCID may render a "Continue as … / Not …?" account chooser at /signin.
// Only use the ID from the actual account link, never a name or example ID.
export function getPageAuthState(action = 'inspect', expectedId = '') {
  if (location.origin !== 'https://orcid.org') return null;
  const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
  const visible = el => !!el?.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const idPattern = /\b(\d{4}-\d{4}-\d{4}-\d{3}[0-9X])\b/i;
  const root = document.querySelector('main') || document;
  const controls = [...root.querySelectorAll('button')].filter(visible);
  const continuations = controls.filter(b => /^(?:continue as\b|以.{1,80}(?:身份|继续)|继续使用)/i.test(b.innerText.trim()));
  const chooser = /you are (?:currently |already )?signed in|you(?:'re| are) (?:currently )?logged in|您(?:当前|现在|已经|已).*登录|你(?:当前|现在|已经|已).*登录/i.test(text)
    && continuations.length > 0 && /^\/(?:signin|oauth\/authorize)\/?$/i.test(location.pathname);
  const ids = new Set();
  for (const el of document.querySelectorAll('#orcid-id, .orcid-id, [data-testid="orcid-id"], a[href]')) {
    if (!visible(el)) continue;
    const value = el.textContent?.match(idPattern)?.[1]?.toUpperCase();
    if (!value) continue;
    if (el.tagName === 'A') {
      const url = new URL(el.href, location.href);
      if (url.origin !== location.origin || url.pathname.replace(/\/$/, '').toUpperCase() !== '/' + value) continue;
      if (chooser && !root.contains(el)) continue;
    }
    ids.add(value);
  }
  const hasOrcidForm = visible(document.querySelector('input[formcontrolname="username"], input[name="username"], input[type="email"]')) &&
    visible(document.querySelector('input[type="password"],input[formcontrolname="password"]'));
  const signedIn = chooser || /^\/(?:my-orcid|account)(?:\/|$)/i.test(location.pathname)
    || (!hasOrcidForm && ids.size === 1 && /sign out|退出登录|注销登录/i.test(text));
  const state = {
    isSignedIn: signedIn, chooser, hasOrcidForm,
    hasOrcidInvalid: /invalid sign in details|wrong password|email or orcid id.{0,60}not recognized|密码错误|登录信息无效/i.test(text),
    hasChallenge: visible(document.querySelector('input[autocomplete="one-time-code"], input[name="verificationCode"]'))
      || /verify you are human|enter (?:your |the )?(?:verification|authentication|two.factor|one.time) code|complete (?:the )?(?:captcha|recaptcha)|请输入验证码|完成人机验证/i.test(text)
      || /^\/(?:two-factor|two-step|2fa|mfa)\b/i.test(location.pathname),
    hasAuthorizeBtn: visible(document.querySelector('#authorize-button, button[name="authorize"]')) ||
      controls.some(b => /^(?:authorize(?: access)?|授权|允许访问)$/i.test(b.innerText.trim())),
    detectedOrcidId: signedIn && ids.size === 1 ? [...ids][0] : '',
  };
  if (action === 'continue') {
    if (!chooser || !expectedId || state.detectedOrcidId !== expectedId || continuations.length !== 1 ||
        state.hasChallenge || state.hasAuthorizeBtn || hasOrcidForm || continuations[0].disabled) return {clicked:false};
    continuations[0].click();
    return {clicked:true};
  }
  return state;
}

export function fillStandardLoginForm(username, password, preferAuthorBtn, expectedOrigin) {
  if (location.origin !== expectedOrigin || location.origin === 'https://orcid.org') {
    return { filled: false, reason: 'origin' };
  }
  // Check top document first, then nested same-origin iframes (Editorial Manager)
  const docs = [];
  const collect = (win, depth = 0) => {
    if (!win || depth > 3) return;
    try {
      if (win.document) docs.push(win.document);
      for (const fr of Array.from(win.document?.querySelectorAll('iframe, frame') || [])) {
        try {
          if (fr.contentWindow && fr.contentDocument?.body) collect(fr.contentWindow, depth + 1);
        } catch {}
      }
    } catch {}
  };
  collect(window, 0);

  for (const d of docs) {
    // Expand EM Elsevier Identity accordion if collapsed (new EM login UI)
    const expandBtn = Array.from(d.querySelectorAll('button, a, summary, span, h3, div[role="button"]')).find((el) =>
      /alternatively,\s*use your username|traditional login|editorial manager username/i.test((el.textContent || '').replace(/\s+/g, ' ').trim())
    );
    const u = d.querySelector('input[name="username"], input#username, input[name="USERID" i], input#USERID, input[name="email"], input[type="email"], input[name="login"], input[aria-label*="user id" i]');
    const p = d.querySelector('input[name="password"], input#passwordTextbox, input[name="PASSWORD" i], input#PASSWORD, input[type="password"]');
    if (expandBtn && (!u || u.offsetParent === null)) {
      expandBtn.click();
    }
    const u2 = d.querySelector('input[name="username"], input#username, input[name="USERID" i], input#USERID, input[name="email"], input[type="email"], input[name="login"], input[aria-label*="user id" i]');
    const p2 = d.querySelector('input[name="password"], input#passwordTextbox, input[name="PASSWORD" i], input#PASSWORD, input[type="password"]');
    if (u2 && p2) {
      const setVal = (el, val) => {
        el.focus();
        const desc = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
        if (typeof el.select === 'function') el.select();
        if (desc?.set) desc.set.call(el, '');
        else el.value = '';
        el.dispatchEvent(new Event('input', { bubbles: true }));
        if (desc?.set) desc.set.call(el, val);
        else el.value = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setVal(u2, username);
      setVal(p2, password);
      const authorBtn = preferAuthorBtn ? d.querySelector('input[name="authorLogin"]') : null;
      const scholarOneBtn = d.querySelector('#logInButton, a[id*="logInButton" i], input[name="LOG_IN" i]');
      const textLoginBtn = Array.from(d.querySelectorAll('button, a, input[type="button"]')).find((el) => {
        const t = (el.textContent || el.value || '').replace(/\s+/g, ' ').trim();
        return /^(log\s*in|sign\s*in)$/i.test(t) && !/web of science|orcid|sso/i.test(t);
      });
      const submitBtn = authorBtn || scholarOneBtn || d.querySelector('button[type="submit"], input[type="submit"]') || textLoginBtn;
      if (submitBtn) submitBtn.click();
      return { filled: true, clicked: !!submitBtn };
    }
  }
  return { filled: false, reason: 'missing-inputs' };
}

export function clickScholarOneAuthorTab(step = 'auto') {
  const norm = (el) => (el?.textContent || '').replace(/[\u200B-\u200D\uFEFF\s]+/g, ' ').trim();
  const docs = [];
  const collect = (win, depth = 0) => {
    if (!win || depth > 3) return;
    try {
      if (win.document) docs.push(win.document);
      for (const fr of Array.from(win.document?.querySelectorAll('iframe, frame') || [])) {
        try {
          if (fr.contentWindow && fr.contentDocument?.body) collect(fr.contentWindow, depth + 1);
        } catch {}
      }
    } catch {}
  };
  collect(window, 0);

  const fireClick = (el) => {
    const clickable = el.tagName === 'LI' ? (el.querySelector('a, button') || el) : el;
    clickable.focus?.();
    if (typeof clickable.click === 'function') clickable.click();
    else clickable.dispatchEvent?.(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    return clickable;
  };

  for (const d of docs) {
    const els = Array.from(d.querySelectorAll('a, button, li, span, div[role="tab"], [role="menuitem"], [onclick]'));
    const findQueueLink = () => els.find((el) => {
      const t = norm(el);
      return /^(?:\d+\s+)?submitted manuscripts(?:\s*\(?\d+\)?)?$/i.test(t)
        || /^(?:\d+\s+)?manuscripts with decisions(?:\s*\(?\d+\)?)?$/i.test(t);
    });
    const findAuthorNav = () => els.find((el) => {
      const t = norm(el);
      const href = el.getAttribute?.('href') || '';
      const oc = el.getAttribute?.('onclick') || '';
      if (/information for authors|instructions|journal overview|guidelines/i.test(t)) return false;
      if (/^(?:author|author dashboard|author center)$/i.test(t)) return true;
      if (/\b(AUTHOR_DASHBOARD|AUTHOR_VIEW|xRole=AUTHOR|ROLE_TYPE=AUTHOR)\b/i.test(href + ' ' + oc)) return true;
      return false;
    });

    const target = step === 'queue'
      ? findQueueLink()
      : step === 'author'
        ? findAuthorNav()
        : (findAuthorNav() || findQueueLink());

    if (target) {
      const anchor = target.closest?.('a, button') || (target.tagName === 'LI' ? target.querySelector('a, button') : null) || target;
      anchor.focus?.();
      if (typeof anchor.click === 'function') anchor.click();
      else anchor.dispatchEvent?.(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      return {
        clicked: true,
        label: norm(anchor),
        tag: anchor.tagName || '',
        href: (anchor.getAttribute?.('href') || '').slice(0, 120),
      };
    }
  }
  const navSample = Array.from(document.querySelectorAll('a, button'))
    .map((el) => norm(el))
    .filter((t) => t && t.length <= 32)
    .slice(0, 16);
  return { clicked: false, url: location.href, navSample };
}

export function clickEmFolderLink(targetLabel) {
  const docs = [];
  const collect = (win, depth = 0) => {
    if (!win || depth > 3) return;
    try {
      if (win.document) docs.push(win.document);
      for (const fr of Array.from(win.document?.querySelectorAll('iframe, frame') || [])) {
        try {
          if (fr.contentWindow && fr.contentDocument?.body) collect(fr.contentWindow, depth + 1);
        } catch {}
      }
    } catch {}
  };
  collect(window, 0);

  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const want = norm(targetLabel);
  for (const d of docs) {
    const a = Array.from(d.querySelectorAll('a')).find((el) => norm(el.textContent) === want);
    if (a) {
      a.click();
      return { clicked: true, text: norm(a.textContent), href: a.getAttribute('href') || '' };
    }
  }
  return { clicked: false };
}

export function extractFullHtmlSnapshot() {
  const parts = [];
  const walk = (win, depth = 0) => {
    if (!win || depth > 3) return;
    try {
      const doc = win.document;
      if (doc?.documentElement) {
        parts.push((depth > 0 ? '\n<!-- FRAME:' + (win.location?.href || '') + ' -->\n' : '') + doc.documentElement.outerHTML);
      }
      for (const fr of Array.from(doc?.querySelectorAll('iframe, frame') || [])) {
        try {
          if (fr.contentWindow && fr.contentDocument?.body) {
            walk(fr.contentWindow, depth + 1);
          }
        } catch {}
      }
    } catch {}
  };
  walk(window, 0);
  return {
    url: location.href,
    title: document.title,
    html: parts.join('\n'),
  };
}
