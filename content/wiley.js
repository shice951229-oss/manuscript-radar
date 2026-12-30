// Self-contained because scripting.executeScript serializes this function.
// Inspect first. The email step never receives a password. An action rechecks
// both the document and the form immediately before using either value.
export function wileyPage(action = 'inspect', email = '', password = '', continued = false) {
  const connect = location.origin === 'https://wiley.scienceconnect.io';
  const authors = location.origin === 'https://authors.wiley.com';
  if ((!connect && !authors) || window !== window.top) return 'outside';
  const visible = el => !!el?.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const all = (s, root = document) => [...root.querySelectorAll(s)].filter(visible);
  const clean = v => String(v || '').replace(/\s+/g, ' ').trim();
  const body = clean(document.body?.innerText);
  const challenged = () => {
    const text = clean(document.body?.innerText);
    return all('input[autocomplete="one-time-code"],input[name="verificationCode" i],input[name="otp" i],iframe[src*="captcha" i],iframe[src*="challenges.cloudflare.com"]').length ||
      /(?:^|\/)(?:mfa|2fa|otp|challenge|verify-email|two-factor)(?:\/|$)/i.test(location.pathname) ||
      /verify (?:that )?you(?:'re| are) (?:a )?human|verify your identity|enter (?:a |the |your )?(?:security |verification |authentication |one.time )?code|verification code|one.time (?:passcode|password)|two.(?:factor|step) (?:authentication|verification)|check your (?:inbox|email) (?:for|to)|code (?:sent|has been sent)|complete (?:the )?captcha|just a moment|checking your browser|验证码|一次性密码|人机验证|双重验证|身份验证|两步验证|检查您的收件箱|查看您的电子邮件/i.test(text);
  };
  if (connect && (/^\/login\/(?:update|reset|create)\/password(?:\/|$)/i.test(location.pathname) ||
      all('input[autocomplete="new-password"]').length || all('h1,h2').some(el =>
        /create (?:an |your )?account|sign up|(?:create|set|update|reset) (?:a |your )?(?:new )?password|注册|(?:重置|创建|更新|设置)(?:新)?密码|创建(?:帐|账)户/i.test(el.innerText)))) return 'enrollment';
  if (challenged()) return 'challenge';
  if (authors) {
    if (/manuscript\s*(?:ID|number)\s*[:：]|(?:稿件|稿件识别|稿件编)号\s*[:：]|稿件\s*ID\s*[:：]/i.test(body)) return 'records';
    if (/no (?:articles|manuscripts|submissions) (?:found|yet)|暂无稿件/i.test(body)) return 'empty';
    return 'loading';
  }
  if (!/^\/(?:login|sign-?in|password)(?:\/|$)/i.test(location.pathname)) return 'loading';
  if (/incorrect (?:email|password|credentials)|invalid (?:email|password|credentials)|(?:password|email) (?:is )?incorrect|too many attempts|account (?:has been |is )?locked|密码(?:有误|不正确|错误)|登录失败|邮箱(?:地址)?(?:有误|错误|无效)|账户已锁定|尝试次数过多/i.test(body)) return 'rejected';
  const emails = all('input#email-input, input[name="email" i], input[type="email"], input[autocomplete="email"], input[autocomplete="username"]');
  const passwords = all('input[type="password"],input[autocomplete="current-password"]');
  if (emails.length > 1 || passwords.length > 1) return 'ambiguous';
  const user = emails[0], pass = passwords[0];
  const field = pass || user;
  if (!field) return 'loading';
  const form = field.form;
  if (!form || (user && user.form !== form)) return 'ambiguous';
  const buttons = all('button, input[type="submit"]', form).filter(el =>
    /^(?:continue|next|sign ?in|log ?in|继续|下一步|登录|登入)$/i.test(clean(el.innerText || el.value)));
  if (buttons.length !== 1) return 'unknown-form';
  const button = buttons[0];
  function safeForm() {
    if (!button.isConnected || button.form !== form || field.form !== form || !visible(field) || !visible(button)) return false;
    const method = button.getAttribute('formmethod') || form.getAttribute('method');
    if (method && !/^post$/i.test(method)) return false;
    try {
      return [form.action, button.getAttribute('formaction')].every(url =>
        !url || new URL(url, document.baseURI).origin === location.origin);
    } catch { return false; }
  }
  if (!safeForm()) return 'unsafe-form';
  const phase = pass ? 'password' : 'email';
  if (action !== phase) return phase;
  if (!email || (pass && !password)) return 'missing';
  const expected = clean(email).toLowerCase();
  if (user?.value && clean(user.value).toLowerCase() !== expected) return 'mismatch';
  if (pass && !user) {
    const ids = clean(form.innerText + ' ' + body).toLowerCase().match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/g) || [];
    if ((ids.length && !ids.includes(expected)) || (!ids.length && !continued)) return 'mismatch';
  }
  function fill(input, value) {
    if (input.value === value) return true;
    if (input.disabled || input.readOnly) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setter) return false;
    input.focus();
    setter.call(input, value);
    for (const type of ['input', 'change']) input.dispatchEvent(new Event(type, {bubbles:true}));
    return input.value === value;
  }
  if (user && !fill(user, clean(email))) return 'blocked';
  if (pass && !safeForm()) return 'unsafe-form';
  if (pass && challenged()) return 'challenge';
  if (pass && !fill(pass, password)) return 'blocked';
  if (challenged()) return 'challenge';
  if (!safeForm() || button.disabled || button.getAttribute('aria-disabled') === 'true') return 'blocked';
  button.click();
  return 'submitted';
}

// Read visible labels in the rendered dashboard. In live use only a matching
// record may leave the tab. No page HTML, redirect URL or account details.
export function wileyRecords(targetId, targetTitle, fixture) {
  const live = typeof fixture !== 'string';
  if (live && (location.origin !== 'https://authors.wiley.com' || window !== window.top)) return [];
  const text = live ? document.body?.innerText || '' : fixture;
  const trim = s => String(s || '').replace(/[\u200b-\u200d\ufeff]/g,'').replace(/\s+/g,' ').trim();
  const canonical = s => trim(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const wanted = /^pending/i.test(trim(targetId)) ? '' : trim(targetId).toLowerCase();
  if (live && !wanted && !canonical(targetTitle)) return [];
  const marks = [...text.matchAll(/(?:Manuscript\s*(?:ID|Number)|稿件\s*(?:ID|编号|号)|稿号)\s*[:：]\s*([A-Z0-9-]+)/gi)];
  const status = /(?:^|\s|[:：])(Under Review|Editor Assignment in Progress|Reviewers Invited|Awaiting Revision|Major Revision|Minor Revision|With Editor|Submission Received|Decision in Process|Accepted|Published|Rejected|Withdrawn|外审中|同行评审中|已接收|已拒稿)\s*$/i;
  const results = [];
  if (wanted && marks.filter(m=>m[1].toLowerCase()===wanted).length !== 1) return [];
  for (let i=0; i<marks.length; i++) {
    const current=marks[i], previous=marks[i-1], manuscriptId=current[1];
    if (wanted && manuscriptId.toLowerCase()!==wanted) continue;
    const before=text.slice(previous ? previous.index+previous[0].length : 0,current.index).trim();
    const after=text.slice(current.index+current[0].length,marks[i+1]?.index).trim();
    const label=before.match(status);
    if (!label) continue;
    const preceding=before.slice(0,label.index).replace(/(?:status|状态)\s*[:：]?\s*$/i,'').trim();
    const title=trim(preceding.split(/\r?\n/).pop().replace(/^.*(?:Submission Overview|Manage Article|Filter by journal|My dashboard|\d+ articles)\s+/i,''));
    if (live && !wanted && canonical(title)!==canonical(targetTitle)) continue;
    const row={manuscriptId,status:trim(label[1])};
    if (!live || !wanted) row.title=title;
    if (!live) {
      row.journal=trim(after.match(/Publication:\s*(.+?)(?:\s+This submission|\s+Issue:|\s+Learn about|\s+Submitted|\s+Submission owner|$)/i)?.[1]);
      row.submitted=after.match(/Submitted\s+(\d{1,2}\s+[A-Za-z]+\s+\d{4})/i)?.[1] || '';
    }
    results.push(row);
  }
  return results;
}
