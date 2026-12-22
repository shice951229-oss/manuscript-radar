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
  const u = document.querySelector('input[formcontrolname="username"], input[name="username"], input[type="email"]');
  const p = document.querySelector('input[formcontrolname="password"], input[name="password"], input[type="password"]');
  if (!u || !p) return { filled: false, reason: 'missing-inputs' };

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
  const btn = Array.from(document.querySelectorAll('button')).find((b) =>
    /sign in to orcid/i.test(b.textContent || '')
  ) || document.querySelector('#signin-button, button[type="submit"]');
  if (btn) btn.click();
  return { filled: true, clicked: !!btn, usernameValue: u.value };
}

export function clickOrcidAuthorizeButton() {
  const btn = document.querySelector('#authorize-button, button[name="authorize"]')
    || Array.from(document.querySelectorAll('button, input[type="submit"]')).find((el) =>
      /\bauthorize(?:\s+access)?\b/i.test((el.textContent || el.value || '').trim())
    );
  if (!btn) return { clicked: false };
  btn.click();
  return { clicked: true };
}

export function triggerEmOrcidLogin(clickLink = true) {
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
    // 1) EM Identity SSO ORCID button
    const ssoBtn = d.querySelector('#orcidIdentityLoginButton');
    const ssoEnabled = String(d.querySelector('#hdnUseOrcidViaIdentity')?.value || '').toLowerCase() === 'true';
    if (ssoBtn && (ssoEnabled || ssoBtn.offsetParent !== null)) {
      if (clickLink) ssoBtn.click();
      return { found: true, mode: 'sso', frameUrl: d.location?.href || '' };
    }

    // 2) Standard Aries EM ORCID popup login link (e.g. Geriatric Nursing)
    const popupLink = d.querySelector('#orcidAuthenticationLoginLinkCell a, a[title*="Login using ORCID" i], a[href*="OrcidPopUp.aspx" i]');
    if (popupLink) {
      const href = popupLink.getAttribute('href') || '';
      const relMatch = href.match(/['"]([^'"]*OrcidPopUp\.aspx[^'"]*)['"]/i);
      const rawUrl = relMatch ? relMatch[1] : (href.includes('OrcidPopUp.aspx') ? href : './DotNetPopUps/OrcidPopUp.aspx?authenticate=1');
      let popupUrl = '';
      try {
        popupUrl = new URL(rawUrl, d.location?.href || location.href).href;
      } catch {}
      // Do NOT call popupLink.click() for popup mode; background.js runs popupUrl silently inside the minimized window.
      return { found: true, mode: 'popup', popupUrl, frameUrl: d.location?.href || '' };
    }
  }
  return { found: false };
}

export function extractEmOrcidCallback() {
  const authVal = String(document.querySelector('#orcidAuthenticated')?.value || '').trim();
  const orcidId = String(document.querySelector('#orcidId')?.value || '').trim();
  const errText = String(
    document.querySelector('#LoginError')?.value
    || document.querySelector('#error_description')?.value
    || document.querySelector('#error')?.value
    || ''
  ).trim();
  const body = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
  const scripts = Array.from(document.querySelectorAll('script')).map((s) => s.textContent || '').join('\n');
  const mCall = scripts.match(/authenticateOrcid\(\s*([^,\s)]+)\s*,\s*['"]([0-9X-]{15,})['"]\s*\)/i);
  const authenticated = authVal === '1' || /^true$/i.test(authVal) || (!!mCall && !/^(0|false)$/i.test(mCall[1]));
  return {
    authenticated,
    orcidId: orcidId || (mCall ? mCall[2] : ''),
    error: errText,
    bodySnippet: body.slice(0, 260),
    url: location.href,
  };
}

export function submitEmOrcidForm(orcidId) {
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
    const form = d.querySelector('form[name="loginForm"], #loginForm');
    const orcidEl = d.querySelector('#orcid, input[name="orcid"]');
    const authEl = d.querySelector('#orcidAuthenticated, input[name="orcidAuthenticated"]');
    const loginEl = d.querySelector('#orcidLogin, input[name="orcidLogin"]');
    if (!form || !orcidEl || !authEl || !loginEl) continue;

    orcidEl.value = orcidId;
    authEl.value = 'true';
    loginEl.value = '1';

    let journalCode = '';
    const sel = d.querySelector('select[name="loginJournalCode"], #loginJournalCode');
    if (sel?.options && sel.selectedIndex >= 0) {
      journalCode = sel.options[sel.selectedIndex].value || '';
    }
    if (!journalCode) {
      const m = (d.location?.pathname || location.pathname).match(/^\/([^/]+)\//);
      journalCode = m ? m[1] : '';
    }
    if (journalCode) {
      form.action = `/${journalCode.toLowerCase()}/login.asp?`;
    }
    form.submit();
    return { submitted: true, journalCode };
  }
  return { submitted: false };
}

export function clickSnappOrcidButton() {
  const candidates = Array.from(document.querySelectorAll('a, button'));
  const btn = candidates.find((el) => {
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    const href = el.getAttribute?.('href') || '';
    return /continue with orcid|log\s*in with orcid|sign\s*in with orcid/i.test(text)
      || (/\borcid\b/i.test(href) && !/what-is|about|support|help|more about/i.test(text));
  });
  if (!btn) return { clicked: false };
  btn.click();
  return { clicked: true, text: (btn.textContent || '').trim().slice(0, 60) };
}

export function getPageAuthState() {
  const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim();
  const orcidMatch = (location.href + ' ' + text).match(/\b(000[0-9]-\d{4}-\d{4}-\d{3}[0-9X])\b/);
  return {
    url: location.href,
    hasOrcidInvalid: /invalid sign in details|wrong password|email or orcid id.*not recognized/i.test(text),
    hasChallenge: /two-factor|2fa|verification code|captcha|recaptcha|verify you are human|one-time passcode/i.test(text),
    hasAuthorizeBtn: !!document.querySelector('#authorize-button, button[name="authorize"]')
      || /\bauthorize(?:\s+access)?\b/i.test(text),
    hasOrcidForm: !!document.querySelector('input[formcontrolname="username"], input[name="username"]'),
    detectedOrcidId: orcidMatch ? orcidMatch[1] : '',
    snippet: text.slice(0, 240),
  };
}

export function fillStandardLoginForm(username, password, preferAuthorBtn = true) {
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
    const a = Array.from(d.querySelectorAll('a')).find((el) => norm(el.textContent) === want || norm(el.textContent).includes('submissions being processed'));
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
