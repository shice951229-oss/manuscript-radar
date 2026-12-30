// Status normalization, date parsing, stall detection, and polite inquiry email generator.

export function classifyStage(rawStatus = '') {
  const s = String(rawStatus).toLowerCase().trim();
  if (!s) return 'submitted';

  // Use the primary status label before any em-dash detail note (e.g. Snapp "Peer review — 2 reviewer(s) accepted..."),
  // so words like "accepted", "decision", or "revision" inside reviewer-progress notes never misclassify the stage.
  const primary = s.split(/\s+[—–]\s+/)[0].trim();

  if (/\b(pause|paused|hold|on hold)\b|暂搁置|搁置/.test(primary)) return 'paused';
  if (/\b(under review|peer review|in peer review|reviewers? invited|independent review|interactive review|under consideration|accepted to review)\b|reviewer(?:\(s\)|s)?\s+(?:that\s+)?(?:have\s+)?accepted|同行评审|外审中/.test(primary)) return 'review';
  if (/\b(required reviews completed|reviews completed|decision in process|awaiting decision|pending decision|ready for decision|final decision|review finalized)\b/.test(primary)) return 'decision';
  if (/\b(awaiting revision|revision|revise|needs revision|major revision|minor revision|resubmit)\b/.test(primary)) return 'revision';
  if (/\b(transfer pending|recommended for transfer|needs action|choose another journal|send back|sent back|returned by administrator|returned by editor|returned by editorial office|returned to author|unsubmitted|draft)\b|退回|需修改重投|未提交/.test(primary)) return 'action';
  if (/\b(reject|rejected|declined|completed - reject|withdrawn)\b|已拒稿|拒稿/.test(primary)) return 'rejected';
  if (/\b(accept|accepted|in production|proof|published|completed - accept)\b|已接收|已录用/.test(primary)
      && !/reviewer(?:\(s\)|s)?\s+(?:that\s+)?have\s+accepted|accepted\s+(?:to\s+review|the\s+invitation|invitation)/i.test(primary)) {
    return 'accepted';
  }
  if (/\b(with editor|editor invited|editor assignment|editorial assignment|technical check|technical checks|initial validation|handling editor|checking|being assessed|editor assessing)\b/.test(primary)) return 'editor';
  if (/\b(submitted|new submission|manuscript submitted|live manuscript|received|being processed|transferred)\b|已转投/.test(primary)) return 'submitted';
  return 'editor';
}

export function parseFlexibleDate(input) {
  if (!input) return null;
  if (typeof input === 'number' && Number.isFinite(input)) return input;
  const s = String(input).trim();
  if (!s) return null;

  // Handle "Updated today", "Updated yesterday", "Updated 3 days ago", "Updated 2 weeks ago"
  const low = s.toLowerCase();
  const now = Date.now();
  if (low.includes('today')) return now;
  if (low.includes('yesterday')) return now - 86400_000;
  const rel = low.match(/(\d+)\s+(day|week|month)s?\s+ago/);
  if (rel) {
    const n = Number(rel[1]);
    const mult = rel[2] === 'day' ? 1 : rel[2] === 'week' ? 7 : 30;
    return now - n * mult * 86400_000;
  }

  // Chinese date yyyy年mm月dd日
  const zh = s.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
  if (zh) {
    const d = new Date(Number(zh[1]), Number(zh[2]) - 1, Number(zh[3]));
    if (!Number.isNaN(d.getTime())) return d.getTime();
  }

  // ISO yyyy-mm-dd
  const iso = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) {
    const d = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    if (!Number.isNaN(d.getTime())) return d.getTime();
  }

  // Standard English date parsing (e.g., "Dec 09, 2026", "07 April 2026", "18 Dec 2026")
  const cleaned = s.replace(/\b(updated|submitted|on|at)\b/gi, '').replace(/\d{1,2}:\d{2}\s*(AM|PM)?/gi, '').trim();
  const parsed = Date.parse(cleaned);
  if (!Number.isNaN(parsed)) return parsed;
  return null;
}

export function formatShortDate(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function daysSince(ts) {
  if (!ts) return null;
  return Math.max(0, Math.floor((Date.now() - ts) / 86400_000));
}

export function detectStall(paper, settings) {
  const stage = paper.stage || classifyStage(paper.status);
  if (['accepted', 'rejected', 'paused', 'action', 'revision'].includes(stage)) return null;

  const refTs = paper.updatedAt || paper.submittedAt;
  const elapsed = daysSince(refTs);
  const subElapsed = daysSince(paper.submittedAt || refTs);
  if (elapsed == null) return null;

  const editorLimit = settings?.stallEditorDays ?? 30;
  const reviewLimit = settings?.stallReviewDays ?? 120;

  if (stage === 'editor' || stage === 'submitted') {
    if (elapsed >= editorLimit) {
      return { level: 'warn', days: elapsed, reason: `在「${paper.status}」已停留 ${elapsed} 天（超过 ${editorLimit} 天阈值）` };
    }
  }
  if (stage === 'review') {
    if (elapsed >= reviewLimit || (subElapsed != null && subElapsed >= 180)) {
      const d = Math.max(elapsed, subElapsed || 0);
      return { level: 'urgent', days: d, reason: `外审/总计已耗时 ${d} 天（建议发邮件问询编辑部）` };
    }
  }
  return null;
}

export function generateInquiryEmail(paper) {
  const journal = paper.journal || 'Journal';
  const idPart = paper.manuscriptId ? ` (Manuscript ID: ${paper.manuscriptId})` : '';
  const subDate = paper.submittedAt ? formatShortDate(paper.submittedAt) : '[Submission Date]';
  const updDate = paper.updatedAt ? formatShortDate(paper.updatedAt) : null;
  const status = paper.status || 'under consideration';
  const author = paper.ownerLabel || 'The Authors';

  const subject = `Status Inquiry: ${paper.title ? paper.title.slice(0, 72) : 'Submitted Manuscript'}${idPart}`;
  const body = `Dear Editor-in-Chief and Editorial Office of ${journal},

I hope this message finds you well. I am writing to politely inquire about the current status of our manuscript entitled:

"${paper.title || '[Manuscript Title]'}"${idPart}

The manuscript was originally submitted on ${subDate}${updDate ? ` and the last status update on the portal was "${status}" on ${updDate}` : ` (current status: "${status}")`}. We fully understand that the editorial and peer-review process requires time, especially when securing qualified reviewers, and we truly appreciate the time and effort your team dedicates to evaluating our submission.

Could you kindly share a brief update on the review progress and an estimated timeline for the next step, if available?

Thank you very much for your assistance and consideration.

Sincerely,
${author}
${paper.correspondentNote ? `(${paper.correspondentNote})\n` : ''}`;

  return { subject, body, fullText: `Subject: ${subject}\n\n${body}` };
}

export function isMatchingTitle(a = '', b = '') {
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ').trim();
  const na = norm(a), nb = norm(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const wa = new Set(na.split(' ').filter((w) => w.length > 2));
  const wb = new Set(nb.split(' ').filter((w) => w.length > 2));
  if (!wa.size || !wb.size) return false;
  let hit = 0;
  for (const w of wa) if (wb.has(w)) hit++;
  return hit / Math.min(wa.size, wb.size) >= 0.6;
}

function normalizeMsId(id) {
  return String(id || '').replace(/[\u200B-\u200D\uFEFF\s]+/g, '').toLowerCase();
}

function stripRevisionSuffix(id) {
  return normalizeMsId(id).replace(/r\d+$/i, '');
}

// A browser session can belong to a different author. Never assume its only
// visible row is the tracked manuscript. Conflicting IDs outrank fuzzy titles.
export function findMatchingItem(paper, items) {
  const targetId = normalizeMsId(paper.manuscriptId);
  const hasId = targetId && !targetId.startsWith('pending');
  if (hasId) {
    const exact = items.filter((it) => normalizeMsId(it.manuscriptId) === targetId);
    if (exact.length) return exact.length === 1 ? exact[0] : null;
    const base = stripRevisionSuffix(targetId);
    const revisions = base && items.filter((it) => stripRevisionSuffix(it.manuscriptId) === base);
    if (revisions?.length) return revisions.length === 1 ? revisions[0] : null;
  }
  if (!paper.title || paper.title === paper.journal) return null;
  const matches = items.filter((it) => {
    const candidate = normalizeMsId(it.manuscriptId);
    // Snapp detail URLs may contain an internal UUID instead of a journal number.
    const internalId = paper.platform === 'snapp' && /^[0-9a-f-]{36}$/.test(candidate)
      && !/^[0-9a-f-]{36}$/.test(targetId);
    if (hasId && candidate && !internalId && !candidate.startsWith('pending')) return false;
    // An EM row may be missing its number. Accept only one full title,
    // allowing typography and white-space changes, never partial overlap.
    if (paper.platform === 'em') {
      const key = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
      const target = key(paper.title);
      return !!target && target === key(it.title);
    }
    return isMatchingTitle(it.title, paper.title);
  });
  return matches.length === 1 ? matches[0] : null;
}
