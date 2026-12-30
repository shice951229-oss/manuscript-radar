import { webext } from './webext.js';
import { DEFAULT_SETTINGS, STAGES } from './constants.js';
import { PRESET_ACCOUNTS, PRESET_PAPERS } from '../data/presets.js';
import { classifyStage, formatShortDate } from './normalize.js';
import { exportSecretsEncrypted, importSecretsEncrypted } from './vault.js';

const KEY_PAPERS = 'mr_papers';
const KEY_ACCOUNTS = 'mr_accounts';
const KEY_SETTINGS = 'mr_settings';
const KEY_LOGS = 'mr_logs';
const KEY_META = 'mr_meta';

let writeQueue = Promise.resolve();
function serial(fn) {
  const next = writeQueue.then(fn, fn);
  writeQueue = next.catch(() => {});
  return next;
}

// Verified fixes for Editorial Manager journal codes that collided with unrelated journals or redirected to ariessys.com.
const EM_URL_MIGRATIONS = [
  { journal: /^behavioural brain research$/i, wrong: /editorialmanager\.com\/bbr\//i, fixed: 'https://www.editorialmanager.com/bbres/default2.aspx' },
  { journal: /^neurotherapeutics$/i, wrong: /editorialmanager\.com\/neur\//i, fixed: 'https://www.editorialmanager.com/neurot/default2.aspx' },
  { journal: /^neurobiology of disease$/i, wrong: /editorialmanager\.com\/nbd\//i, fixed: 'https://www.editorialmanager.com/ynbdi/default2.aspx' },
  { journal: /^journal of affective disorders$/i, wrong: /editorialmanager\.com\/jad\//i, fixed: 'https://www.editorialmanager.com/jafd/default2.aspx' },
  { journal: /^international journal of nursing studies$/i, wrong: /editorialmanager\.com\/ijns\//i, fixed: 'https://www.editorialmanager.com/ns/default2.aspx' },
  { journal: /^the spine journal$/i, wrong: /editorialmanager\.com\/spinj\//i, fixed: 'https://www.editorialmanager.com/spinee/default2.aspx' },
  { journal: /^archives of physical medicine and rehabilitation$/i, wrong: /editorialmanager\.com\/apmr\//i, fixed: 'https://www.editorialmanager.com/archives-pmr/default2.aspx' },
  { journal: /^computers in biology and medicine$/i, wrong: /editorialmanager\.com\/cbm\//i, fixed: 'https://www.editorialmanager.com/cibm/default2.aspx' },
  { journal: /^artificial intelligence in medicine$/i, wrong: /editorialmanager\.com\/artmed\//i, fixed: 'https://www.editorialmanager.com/aiim/default2.aspx' },
];

export async function ensureSeeded() {
  return serial(async () => {
    const data = await webext.storage.local.get([KEY_META, KEY_PAPERS, KEY_ACCOUNTS, KEY_SETTINGS, KEY_LOGS]);
    if (!data[KEY_META]?.seeded) {
      await webext.storage.local.set({
        [KEY_ACCOUNTS]: data[KEY_ACCOUNTS] ?? [],
        [KEY_PAPERS]: data[KEY_PAPERS] ?? [],
        [KEY_SETTINGS]: { ...DEFAULT_SETTINGS, ...data[KEY_SETTINGS] },
        [KEY_LOGS]: data[KEY_LOGS] ?? [],
        [KEY_META]: { lastFullCheckAt: null, ...data[KEY_META], seeded: true, version: webext.runtime.getManifest().version },
      });
      return;
    }
    // Automatically repair collided EM URLs and reclassify any misclassified stages (e.g. "accepted to review" -> review).
    const papers = data[KEY_PAPERS] || [];
    let mutated = false;
    for (const p of papers) {
      const rule = EM_URL_MIGRATIONS.find((r) => r.journal.test(String(p.journal || '').trim()) && r.wrong.test(String(p.checkUrl || '')));
      if (rule) {
        p.checkUrl = rule.fixed;
        mutated = true;
      }
      if (p.stage !== 'paused' && p.status) {
        const expectedStage = classifyStage(p.status);
        if (p.stage !== expectedStage) {
          p.stage = expectedStage;
          mutated = true;
        }
      }
    }
    if (mutated) {
      await webext.storage.local.set({ [KEY_PAPERS]: papers });
    }
  });
}

export async function getAllState() {
  await ensureSeeded();
  const data = await webext.storage.local.get([KEY_PAPERS, KEY_ACCOUNTS, KEY_SETTINGS, KEY_LOGS, KEY_META]);
  return {
    papers: data[KEY_PAPERS] || [],
    accounts: data[KEY_ACCOUNTS] || [],
    settings: { ...DEFAULT_SETTINGS, ...(data[KEY_SETTINGS] || {}) },
    logs: data[KEY_LOGS] || [],
    meta: data[KEY_META] || { seeded: true },
  };
}

export async function savePapers(papers) {
  return serial(() => webext.storage.local.set({ [KEY_PAPERS]: papers }));
}

export async function updatePaper(paperId, patchFn) {
  return serial(async () => {
    const data = await webext.storage.local.get(KEY_PAPERS);
    const papers = data[KEY_PAPERS] || [];
    const idx = papers.findIndex((p) => p.id === paperId);
    if (idx === -1) return null;
    const updated = patchFn(structuredClone(papers[idx]));
    updated.stage = classifyStage(updated.status);
    papers[idx] = updated;
    await webext.storage.local.set({ [KEY_PAPERS]: papers });
    return updated;
  });
}

/** Add a new status observation to a paper; returns { changed, paper, prevStatus } */
export async function recordPaperStatus(paperId, { status, updatedAt, manuscriptId, url, note, source }) {
  return serial(async () => {
    const data = await webext.storage.local.get(KEY_PAPERS);
    const papers = data[KEY_PAPERS] || [];
    const idx = papers.findIndex((p) => p.id === paperId);
    if (idx === -1) return { changed: false, paper: null };

    const p = structuredClone(papers[idx]);
    const prevStatus = p.status;
    const prevStage = p.stage || classifyStage(prevStatus);
    const now = Date.now();
    let changed = false;

    const cleanStatus = String(status || '').trim();
    if (cleanStatus && cleanStatus.toLowerCase() !== String(prevStatus || '').toLowerCase()) {
      p.status = cleanStatus;
      p.stage = classifyStage(cleanStatus);
      p.lastChangedAt = now;
      p.unseen = true;
      p.history ||= [];
      p.history.push({
        at: now,
        status: cleanStatus,
        from: prevStatus,
        source: source || 'auto',
        note: note || '',
      });
      if (p.history.length > 80) p.history = p.history.slice(-80);
      changed = true;
    } else if (prevStage !== classifyStage(p.status)) {
      p.stage = classifyStage(p.status);
    }

    if (manuscriptId && (!p.manuscriptId || p.manuscriptId.startsWith('PENDING'))) {
      p.manuscriptId = manuscriptId;
    }
    if (updatedAt && (!p.updatedAt || updatedAt > p.updatedAt)) {
      p.updatedAt = updatedAt;
    }
    if (url && /^https:\/\//.test(url)) {
      p.checkUrl = url;
    }
    p.lastCheckedAt = now;
    p.lastCheckError = null;

    papers[idx] = p;
    await webext.storage.local.set({ [KEY_PAPERS]: papers });
    return { changed, paper: p, prevStatus };
  });
}

export async function recordPaperError(paperId, errorMessage) {
  return serial(async () => {
    const data = await webext.storage.local.get(KEY_PAPERS);
    const papers = data[KEY_PAPERS] || [];
    const idx = papers.findIndex((p) => p.id === paperId);
    if (idx === -1) return;
    papers[idx].lastCheckedAt = Date.now();
    papers[idx].lastCheckError = String(errorMessage || 'Unknown error').slice(0, 240);
    await webext.storage.local.set({ [KEY_PAPERS]: papers });
  });
}

export async function addPaper(newPaper) {
  return serial(async () => {
    const data = await webext.storage.local.get(KEY_PAPERS);
    const papers = data[KEY_PAPERS] || [];
    const id = newPaper.id || `paper-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const now = Date.now();
    const entry = {
      ...newPaper,
      id,
      stage: classifyStage(newPaper.status || 'Submitted to Journal'),
      transferChain: Array.isArray(newPaper.transferChain) ? newPaper.transferChain : [],
      history: [{ at: now, status: newPaper.status || 'Submitted to Journal', note: '手动添加' }],
      lastCheckedAt: null,
      lastCheckError: null,
      unseen: false,
    };
    papers.unshift(entry);
    await webext.storage.local.set({ [KEY_PAPERS]: papers });
    return entry;
  });
}

export async function deletePaper(paperId) {
  return serial(async () => {
    const data = await webext.storage.local.get(KEY_PAPERS);
    const papers = (data[KEY_PAPERS] || []).filter((p) => p.id !== paperId);
    await webext.storage.local.set({ [KEY_PAPERS]: papers });
  });
}

export async function transferPaper(paperId, { newJournal, newPlatform, newUrl, newAccountId, newManuscriptId, reason }) {
  return serial(async () => {
    const data = await webext.storage.local.get(KEY_PAPERS);
    const papers = data[KEY_PAPERS] || [];
    const idx = papers.findIndex((p) => p.id === paperId);
    if (idx === -1) return null;
    const p = structuredClone(papers[idx]);
    const now = Date.now();
    p.transferChain ||= [];
    p.transferChain.push({
      journal: p.journal,
      manuscriptId: p.manuscriptId || '',
      outcome: reason || p.status || '转投',
      at: now,
    });
    const oldJournal = p.journal;
    p.journal = newJournal;
    p.platform = newPlatform || p.platform;
    p.checkUrl = newUrl ?? p.checkUrl;
    p.accountId = newAccountId ?? p.accountId;
    p.manuscriptId = newManuscriptId || '';
    p.status = 'Submitted to Journal';
    p.stage = 'submitted';
    p.submittedAt = now;
    p.updatedAt = now;
    p.lastChangedAt = now;
    p.unseen = false;
    p.lastCheckError = null;
    p.history ||= [];
    p.history.push({ at: now, status: `已转投至 ${newJournal}`, from: `${oldJournal}: ${reason || p.status}` });
    papers[idx] = p;
    await webext.storage.local.set({ [KEY_PAPERS]: papers });
    return p;
  });
}

export async function markPaperSeen(paperId) {
  return serial(async () => {
    const data = await webext.storage.local.get(KEY_PAPERS);
    const papers = (data[KEY_PAPERS] || []).map((p) => (p.id === paperId ? { ...p, unseen: false } : p));
    await webext.storage.local.set({ [KEY_PAPERS]: papers });
  });
}

export async function markAllSeen() {
  return serial(async () => {
    const data = await webext.storage.local.get(KEY_PAPERS);
    const papers = (data[KEY_PAPERS] || []).map((p) => ({ ...p, unseen: false }));
    await webext.storage.local.set({ [KEY_PAPERS]: papers });
  });
}

export async function upsertAccount(account) {
  return serial(async () => {
    const data = await webext.storage.local.get(KEY_ACCOUNTS);
    const accounts = data[KEY_ACCOUNTS] || [];
    const idx = accounts.findIndex((a) => a.id === account.id);
    if (idx >= 0) accounts[idx] = { ...accounts[idx], ...account };
    else accounts.push(account);
    await webext.storage.local.set({ [KEY_ACCOUNTS]: accounts });
    return accounts;
  });
}

export async function deleteAccount(accountId) {
  return serial(async () => {
    const data = await webext.storage.local.get(KEY_ACCOUNTS);
    const accounts = (data[KEY_ACCOUNTS] || []).filter((a) => a.id !== accountId);
    await webext.storage.local.set({ [KEY_ACCOUNTS]: accounts });
  });
}

export async function saveSettings(partial) {
  return serial(async () => {
    const data = await webext.storage.local.get(KEY_SETTINGS);
    const next = { ...DEFAULT_SETTINGS, ...(data[KEY_SETTINGS] || {}), ...partial };
    await webext.storage.local.set({ [KEY_SETTINGS]: next });
    return next;
  });
}

export async function setMeta(partial) {
  return serial(async () => {
    const data = await webext.storage.local.get(KEY_META);
    const next = { ...(data[KEY_META] || { seeded: true }), ...partial };
    await webext.storage.local.set({ [KEY_META]: next });
    return next;
  });
}

export async function appendLog(scope, message, level = 'info') {
  return serial(async () => {
    const data = await webext.storage.local.get(KEY_LOGS);
    const logs = data[KEY_LOGS] || [];
    logs.unshift({ at: Date.now(), scope, message: String(message), level });
    await webext.storage.local.set({ [KEY_LOGS]: logs.slice(0, 120) });
  });
}

export async function clearLogs() {
  return serial(() => webext.storage.local.set({ [KEY_LOGS]: [] }));
}

export async function exportFullBackup(passphrase) {
  const state = await getAllState();
  const secrets = await exportSecretsEncrypted(passphrase);
  return JSON.stringify({
    app: 'manuscript-radar',
    exportedAt: Date.now(),
    version: '1.0.0',
    papers: state.papers,
    accounts: state.accounts,
    settings: state.settings,
    secrets,
  }, null, 2);
}

export async function importFullBackup(jsonText, passphrase) {
  const data = JSON.parse(jsonText);
  if (data?.app !== 'manuscript-radar') throw new Error('不是 Manuscript Radar 的备份文件。');
  let secretCount = 0;
  if (!Array.isArray(data.papers) || !Array.isArray(data.accounts) ||
      data.papers.some((p) => !p?.id || typeof p.journal !== 'string') ||
      data.accounts.some((a) => !a?.id || typeof a.type !== 'string')) {
    throw new Error('备份中的稿件或账号列表格式不正确。');
  }
  if (data.secrets && !passphrase) throw new Error('请输入此备份的密码后再导入。');
  if (data.secrets) {
    secretCount = await importSecretsEncrypted(data.secrets, passphrase);
  }
  await serial(async () => {
    const patch = {};
    if (Array.isArray(data.papers)) patch[KEY_PAPERS] = data.papers;
    if (Array.isArray(data.accounts)) patch[KEY_ACCOUNTS] = data.accounts;
    if (data.settings && typeof data.settings === 'object') patch[KEY_SETTINGS] = { ...DEFAULT_SETTINGS, ...data.settings };
    patch[KEY_META] = { seeded: true, version: '1.0.0', importedAt: Date.now() };
    await webext.storage.local.set(patch);
  });
  return { papers: data.papers?.length || 0, accounts: data.accounts?.length || 0, secrets: secretCount };
}

export async function loadExamples() {
  await serial(async () => {
    const existing = await webext.storage.local.get([KEY_PAPERS, KEY_ACCOUNTS, 'mr_vault_enc']);
    if (existing[KEY_PAPERS]?.length || existing[KEY_ACCOUNTS]?.length || existing.mr_vault_enc) {
      throw new Error('仅可在空白列表中加载示例，以免覆盖现有数据。');
    }
    await webext.storage.local.set({
      [KEY_ACCOUNTS]: structuredClone(PRESET_ACCOUNTS),
      [KEY_PAPERS]: structuredClone(PRESET_PAPERS),
    });
  });
}

export function papersToMarkdown(papers) {
  const lines = [
    `# 在投稿件汇总（导出日期：${formatShortDate(Date.now())}）`,
    '',
    '| 归属 | 角色 | 期刊 | 稿件号 | 分区 (中科院 / JCR / IF) | 当前状态 | 阶段 | 最新更新 | 转投轨迹 |',
    '| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |',
  ];
  for (const p of papers) {
    const st = STAGES[p.stage || classifyStage(p.status)]?.label || p.status;
    const rank = [p.casRank, p.jcrQuartile, p.ifScore ? `IF ${p.ifScore}` : ''].filter(Boolean).join(' / ');
    const chain = (p.transferChain || []).map((c) => c.journal).concat(p.journal).join(' → ');
    const roleMap = { first: '一作', corresponding: '通讯', cofirst: '共一', coauthor: '参与' };
    lines.push(
      `| ${p.ownerLabel || ''} | ${roleMap[p.role] || ''} | *${p.journal}* | ${p.manuscriptId || '—'} | ${rank || '—'} | ${p.status} | ${st} | ${formatShortDate(p.updatedAt || p.submittedAt)} | ${chain} |`
    );
  }
  return lines.join('\n');
}

export function papersToCsv(papers) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = ['ID', '归属', '角色', '期刊', '稿件号', '标题', '中科院分区', 'JCR', 'IF', '当前状态', '阶段', '提交日期', '更新日期', '转投轨迹'].map(esc).join(',');
  const rows = papers.map((p) => [
    p.id,
    p.ownerLabel || '',
    p.role || '',
    p.journal || '',
    p.manuscriptId || '',
    p.title || '',
    p.casRank || '',
    p.jcrQuartile || '',
    p.ifScore || '',
    p.status || '',
    STAGES[p.stage || classifyStage(p.status)]?.label || '',
    formatShortDate(p.submittedAt),
    formatShortDate(p.updatedAt),
    (p.transferChain || []).map((c) => c.journal).join(' -> '),
  ].map(esc).join(','));
  return '\uFEFF' + [header, ...rows].join('\n');
}
