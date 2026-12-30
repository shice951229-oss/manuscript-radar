// Each function is serialized by scripting.executeScript. Never capture extension
// state in this file. Only public login controls are inspected in the page world.
export function inspectEmLogin(site, action, ticket, callback) {
  const belongs = (raw) => {
    try {
      const u = new URL(raw);
      return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
        u.hostname.endsWith('.editorialmanager.com') && u.origin === site.origin &&
        u.pathname.split('/')[1].toLowerCase() === site.code;
    } catch { return false; }
  };
  if (!belongs(location.href)) return { state: 'foreign' };
  const docs = [];
  const collect = (doc, depth) => {
    if (!doc || depth > 5 || !belongs(doc.location.href)) return;
    docs.push(doc);
    for (const f of doc.querySelectorAll('iframe,frame')) {
      try { collect(f.contentDocument, depth + 1); } catch { /* Cross-origin frames are excluded. */ }
    }
  };
  collect(document, 0);
  const visible = (el) => {
    if (!el || el.disabled || el.closest('[hidden],[aria-hidden="true"],[aria-disabled="true"]')) return false;
    const style = el.ownerDocument.defaultView.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && el.getClientRects().length > 0;
  };
  const isOn = (field) => /^(?:1|true)$/i.test(field?.value || '');
  const isOff = (field) => /^(?:0|false)$/i.test(field?.value || '');
  let entry, nav, disclosure, disabled = false;
  for (const d of docs) {
    const body = (d.body?.innerText || '').replace(/\s+/g, ' ');
    // Some EM journals return to a duplicate-record screen in a new
    // journal shell. "ProceedButton" can reassign an authorization. The
    // only safe choice here is the existing, already linked record, and
    // only if the visible iD unambiguously matches the tracked account.
    if (/\/OrcidAuthenticate\.aspx$/i.test(d.location.pathname)) {
      const buttons = Array.from(d.querySelectorAll('input#LoginViaOrcid[type="submit"],button#LoginViaOrcid')).filter(visible);
      const ids = [...new Set((body.match(/\b\d{4}-\d{4}-\d{4}-\d{3}[\dX]\b/ig) || []).map(id => id.toUpperCase()))];
      if (!body || d.readyState === 'loading') return { state: 'loading' };
      if (buttons.length !== 1 || ids.length !== 1) return { state: 'link-required' };
      const btn = buttons[0], form = btn.form;
      const target = btn.hasAttribute('formaction') ? btn.formAction : form?.action;
      const label = (btn.value || btn.innerText || '').trim();
      if (!form || !belongs(target) || !/\/OrcidAuthenticate\.aspx$/i.test(new URL(target).pathname)
          || !/^login to the above record$/i.test(label)
          || !/^(?:_self|content|)$/i.test(btn.formTarget || form.target)
          || !/^post$/i.test(btn.getAttribute('formmethod') || form.method)) return { state: 'link-required' };
      if (action !== 'login-existing') return { state: 'linked' };
      if (!callback?.expectedId || ids[0] !== callback.expectedId) return { state: 'mismatch' };
      btn.click();
      return { state: 'submitted' };
    }
    if (/submissions being processed|submissions needing revision|revisions being processed/i.test(body)
        && /author main menu|manuscript number/i.test(body)) return { state: 'signed-in' };
    if (visible(d.getElementById('noOrcidMatchGuidanceTextDiv')) ||
        /(?:could not|unable to) (?:find|match).{0,55}ORCID|link your ORCID iD to an existing/i.test(body)) {
      return { state: 'link-required' };
    }
    if (/verify you are human|enter (?:the |your )?verification code|人机验证|请输入验证码/i.test(body)) {
      return { state: 'challenge' };
    }
    if (d.readyState === 'loading') continue;
    const form = d.querySelector('form[name="loginForm" i], form#loginForm');
    const ssoFlag = d.querySelector('#hdnUseOrcidViaIdentity');
    const popupFlag = d.querySelector('#hdnUseOrcidLogin');
    const sso = d.querySelector('#orcidIdentityLoginButton,[onclick*="orcidIdentityLogin(" i]');
    if (action === 'return') {
      // Match only the live form from which this flow started, even when
      // another login frame for the same journal exists in the outer shell.
      if (!form || form.getAttribute('data-mr-flow') !== ticket) continue;
      if (!ticket || callback?.authenticated !== true ||
          !/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(callback.orcidId || '') ||
          !belongs(form.action || d.location.href) ||
          typeof d.defaultView.authenticateOrcid !== 'function') return { state: 'stale' };
      const journal = form.querySelector('select[name="loginJournalCode" i]');
      if (journal && journal.value.toLowerCase() !== site.code) return { state: 'foreign' };
      form.removeAttribute('data-mr-flow');
      // Use the site's own callback. Do not set auth flags, construct an
      // action URL, submit an arbitrary form, or replay on a replacement page.
      d.defaultView.authenticateOrcid(callback.authenticated, callback.orcidId);
      return { state: 'submitted' };
    }
    if (!isOff(ssoFlag) && visible(sso)) {
      entry = { mode: 'sso', button: sso };
      break;
    }
    if (isOff(popupFlag) && !isOn(ssoFlag)) disabled = true;
    if (form && !isOff(popupFlag) && !isOn(ssoFlag)) {
      const links = d.querySelectorAll('#orcidAuthenticationLoginLinkCell a, a[href*="OrcidPopUp.aspx" i], [onclick*="OrcidPopUp.aspx" i]');
      for (const link of links) {
        if (!visible(link)) {
          const details = link.closest('details:not([open])');
          if (details && visible(details.querySelector('summary'))) disclosure ||= details;
          continue;
        }
        const href = link.getAttribute('href') || '';
        const src = href + ' ' + (link.getAttribute('onclick') || '');
        const match = src.match(/['"]([^'"]*OrcidPopUp\.aspx[^'"]*)['"]/i);
        const raw = match?.[1] || href;
        let url;
        try { url = new URL(raw, d.baseURI); } catch { continue; }
        if (!belongs(url.href) || !/^\/[^/]+\/(?:DotNetPopUps\/)?OrcidPopUp\.aspx$/i.test(url.pathname) ||
            !/^(?:1|true)$/i.test(url.searchParams.get('authenticate') || '')) continue;
        if (typeof d.defaultView.authenticateOrcid !== 'function') continue;
        entry ||= { mode: 'popup', form, popupUrl: url.href };
      }
    }
    const link = d.querySelector('a#Login,a[name="Login" i],a[target="content"][href*="login." i]');
    if (!nav && visible(link) && belongs(link.href) && /\/login\.(?:ashx|asp|aspx)$/i.test(new URL(link.href).pathname)
        && !/^_blank$/i.test(link.target)) nav = link;
  }
  if (action === 'return') return { state: 'stale' };
  if (entry) {
    if (action === 'start') {
      if (entry.mode === 'sso') entry.button.click();
      else entry.form.setAttribute('data-mr-flow', ticket);
    }
    return { state: 'ready', mode: entry.mode, popupUrl: entry.popupUrl || '' };
  }
  if (action === 'reveal') {
    if (disclosure) {
      disclosure.open = true;
      return { state: 'expanded' };
    }
    if (nav) {
      nav.click();
      return { state: 'navigating' };
    }
  }
  return { state: disabled ? 'disabled' : 'loading', canReveal: !!(nav || disclosure) };
}

// The provider's return page can encode its result as hidden inputs or as
// a literal call to the EM opener. Do not return query strings, codes, page
// snippets, or error text. Never evaluate page script in the extension.
export function readEmCallback(site) {
  if (location.origin !== site.origin || location.protocol !== 'https:' ||
      !location.hostname.endsWith('.editorialmanager.com') ||
      location.pathname.split('/')[1].toLowerCase() !== site.code ||
      !/^\/[^/]+\/(?:DotNetPopUps\/)?OrcidPopUp\.aspx$/i.test(location.pathname)) return null;
  const value = (key) => (document.querySelector('#' + key + ',input[name="' + key + '" i]')?.value || '').trim();
  if (['LoginError', 'error_description', 'error'].some((k) => !/^(?:|0|false)$/i.test(value(k)))) {
    return { error: true };
  }
  const flag = value('orcidAuthenticated');
  const orcidId = value('orcidId').toUpperCase();
  if (/^(?:1|true)$/i.test(flag) && orcidId) return { authenticated: true, orcidId };
  if (/^(?:0|false)$/i.test(flag)) return null;
  for (const script of document.scripts) {
    if (script.src) continue;
    const match = script.textContent.match(/\bauthenticateOrcid\(\s*['"]?(?:true|1)['"]?\s*,\s*['"](\d{4}-\d{4}-\d{4}-\d{3}[\dX])['"]\s*\)/i);
    if (match) return { authenticated: true, orcidId: match[1].toUpperCase() };
  }
  return null;
}
