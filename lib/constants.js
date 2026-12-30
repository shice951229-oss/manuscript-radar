export const STAGES = {
  action:    { id: 'action',    label: '需处理',   color: '#dc2626', bg: '#fef2f2', order: 0 },
  decision:  { id: 'decision',  label: '待决定',   color: '#b45309', bg: '#fffbeb', order: 1 },
  revision:  { id: 'revision',  label: '待返修',   color: '#c2410c', bg: '#fff7ed', order: 2 },
  review:    { id: 'review',    label: '外审中',   color: '#0284c7', bg: '#f0f9ff', order: 3 },
  editor:    { id: 'editor',    label: '编辑处理', color: '#4f46e5', bg: '#eef2ff', order: 4 },
  submitted: { id: 'submitted', label: '已提交',   color: '#475569', bg: '#f1f5f9', order: 5 },
  accepted:  { id: 'accepted',  label: '已接收',   color: '#059669', bg: '#ecfdf5', order: 6 },
  rejected:  { id: 'rejected',  label: '已拒稿',   color: '#6b7280', bg: '#f3f4f6', order: 7 },
  paused:    { id: 'paused',    label: '已搁置',   color: '#78716c', bg: '#f5f5f4', order: 8 },
};

export const PLATFORMS = {
  snapp:     { id: 'snapp',     label: 'Springer Nature (Snapp)', short: 'SN',      supportsAutoLogin: true  },
  em:        { id: 'em',        label: 'Editorial Manager',       short: 'EM',      supportsAutoLogin: true  },
  wiley:     { id: 'wiley',     label: 'Wiley Authors',           short: 'Wiley',   supportsAutoLogin: true  },
  frontiers: { id: 'frontiers', label: 'Frontiers',               short: 'Front.',  supportsAutoLogin: true  },
  karger:    { id: 'karger',    label: 'Karger',                  short: 'Karger',  supportsAutoLogin: false },
  generic:   { id: 'generic',   label: '通用表格站点',             short: 'Web',     supportsAutoLogin: false },
};

export const ACCOUNT_TYPES = {
  orcid:   { id: 'orcid',   label: 'ORCID 账号' },
  em:      { id: 'em',      label: 'EM 独立账号' },
  wiley:   { id: 'wiley',   label: 'Wiley 账号' },
  frontiers: { id: 'frontiers', label: 'Frontiers 账号' },
  karger:  { id: 'karger',  label: 'Karger 账号' },
  generic: { id: 'generic', label: '其他平台账号' },
};

export const ROLE_LABELS = {
  first:         { id: 'first',         label: '一作',   color: '#0f766e', bg: '#f0fdfa' },
  corresponding: { id: 'corresponding', label: '通讯',   color: '#6d28d9', bg: '#f5f3ff' },
  cofirst:       { id: 'cofirst',       label: '共一',   color: '#0369a1', bg: '#f0f9ff' },
  coauthor:      { id: 'coauthor',      label: '参与',   color: '#64748b', bg: '#f8fafc' },
};

export const DEFAULT_SETTINGS = {
  intervalMinutes: 0,          // Opt in to automatic checks in settings.
  notifyOnChange: true,
  notifyOnStall: true,
  silentMode: true,            // pure silent fetch + offscreen parsing; never pop tabs in front of user
  autoCloseTab: true,
  stallEditorDays: 30,         // warn when stuck > 30 days in submitted / editor / invited
  stallReviewDays: 120,        // warn when stuck > 120 days in peer review
  orcidSwitchDelayMs: 2000,    // gentle pacing when switching between multiple ORCID accounts
  useExactEmStatus: true,      // never overwrite EM exact status with coarse SN dashboard label
};

export const CAS_TIERS = ['1区', '2区', '3区', '4区'];
export const JCR_TIERS = ['Q1', 'Q2', 'Q3', 'Q4'];

export const ALLOWED_CREDENTIAL_ORIGINS = [
  'https://orcid.org',
  'https://www.editorialmanager.com',
  'https://idp.springernature.com',
  'https://idp-personal-authenticator.springernature.com',
  'https://idp-external-authenticator.springernature.com',
  'https://idp-google-authenticator.nature.com',
  'https://authors.wiley.com',
  'https://wiley.scienceconnect.io',
  'https://review.frontiersin.org',
  'https://www.frontiersin.org',
  'https://karger.com',
  'https://mc.manuscriptcentral.com',
  'https://susy.mdpi.com',
  'https://peerj.com',
  'https://submit.aha-journals.org',
  'https://submit.neurology.org',
  'https://cts.sciencemag.org',
  'https://www.pnascentral.org',
  'https://submit.nejm.org',
  'https://manuscripts.jama.com',
  'https://manuscripts.jamapsych.com',
  'https://www.acpjournals.org',
  'https://www.jci.org',
  'https://www.cureus.com',
  'https://www.dovepress.com',
];

export function isOriginAllowed(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:' || u.port || u.username || u.password) return false;
    if (ALLOWED_CREDENTIAL_ORIGINS.includes(u.origin)) return true;
    if (u.hostname.endsWith('.editorialmanager.com')) return true;
    if (u.hostname.endsWith('.springernature.com')) return true;
    if (u.hostname.endsWith('.nature.com')) return true;
    if (u.hostname.endsWith('.karger.com')) return true;
    if (u.hostname.endsWith('.manuscriptcentral.com')) return true;
    if (u.hostname.endsWith('.researchexchange.com')) return true;
    return false;
  } catch {
    return false;
  }
}

export function isDemoPaper(paper) {
  return /^demo-p[0-9]+$/.test(paper.id || '');
}

export function canCheck(paper) {
  return !isDemoPaper(paper) && paper.stage !== 'paused' && isOriginAllowed(paper.checkUrl);
}

// Publishing platforms share a browser session. A login form on another
// whitelisted site is not a valid destination for this account's password.
export function isOrcidUrl(url) {
  try { return new URL(url).origin === 'https://orcid.org' && isOriginAllowed(url); }
  catch { return false; }
}

export function allowsPlatformLogin(type, siteUrl, loginUrl) {
  if (!isOriginAllowed(siteUrl) || !isOriginAllowed(loginUrl) || isOrcidUrl(loginUrl)) return false;
  const site = new URL(siteUrl);
  const login = new URL(loginUrl);
  const bothIn = (hosts) => hosts.includes(site.hostname) && hosts.includes(login.hostname);
  switch (type) {
    case 'em':
      return site.origin === login.origin && site.hostname.endsWith('.editorialmanager.com');
    case 'wiley':
      return bothIn(['authors.wiley.com', 'wiley.scienceconnect.io']);
    case 'frontiers':
      return bothIn(['review.frontiersin.org', 'www.frontiersin.org']);
    case 'karger':
      return site.origin === login.origin && (site.hostname === 'karger.com' ||
        site.hostname.endsWith('.karger.com') || site.hostname === 'mc.manuscriptcentral.com');
    case 'generic':
      return site.origin === login.origin;
    default:
      return false;
  }
}
