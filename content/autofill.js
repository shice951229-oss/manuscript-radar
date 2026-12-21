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
    if (desc?.set) desc.set.call(el, val);
    else el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };

  setVal(u, username);
  setVal(p, password);
  const btn = Array.from(document.querySelectorAll('button')).find((b) => /sign in to orcid/i.test(b.textContent || ''));
  if (btn) btn.click();
  return { filled: true, clicked: !!btn };
}

export function fillStandardLoginForm(username, password, preferAuthorBtn = true) {
  // Check top document first, then same-origin iframe (Editorial Manager)
  const docs = [document];
  for (const fr of Array.from(document.querySelectorAll('iframe'))) {
    try {
      if (fr.contentDocument) docs.push(fr.contentDocument);
    } catch {}
  }

  for (const d of docs) {
    // Expand EM Elsevier accordion if collapsed
    const expandBtn = Array.from(d.querySelectorAll('button, a, summary')).find((el) =>
      /Alternatively,\s*use your username and password/i.test(el.textContent || '')
    );
    const u = d.querySelector('input[name="username"], input[name="email"], input[type="email"], input[name="login"]');
    const p = d.querySelector('input[name="password"], input[type="password"]');
    if (expandBtn && (!u || u.offsetParent === null)) {
      expandBtn.click();
    }
    const u2 = d.querySelector('input[name="username"], input[name="email"], input[type="email"], input[name="login"]');
    const p2 = d.querySelector('input[name="password"], input[type="password"]');
    if (u2 && p2) {
      const setVal = (el, val) => {
        el.focus();
        const desc = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
        if (desc?.set) desc.set.call(el, val);
        else el.value = val;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setVal(u2, username);
      setVal(p2, password);
      const authorBtn = preferAuthorBtn ? d.querySelector('input[name="authorLogin"]') : null;
      const submitBtn = authorBtn || d.querySelector('button[type="submit"], input[type="submit"]');
      if (submitBtn) submitBtn.click();
      return { filled: true, clicked: !!submitBtn };
    }
  }
  return { filled: false, reason: 'missing-inputs' };
}

export function extractFullHtmlSnapshot() {
  const parts = [document.documentElement?.outerHTML || ''];
  for (const fr of Array.from(document.querySelectorAll('iframe'))) {
    try {
      if (fr.contentDocument?.body) {
        parts.push('\n<!-- FRAME:' + (fr.src || '') + ' -->\n' + fr.contentDocument.documentElement.outerHTML);
      }
    } catch {}
  }
  return {
    url: location.href,
    title: document.title,
    html: parts.join('\n'),
  };
}
