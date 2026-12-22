// Preview session + feedback files (APP/preview/session.json, APP/preview/feedback.json).
// Both the preview server and the `dossier preview …` CLI read and write these, so every
// write goes through a short lock file and an atomic rename.
import fs from 'node:fs';
import path from 'node:path';

export const STATES = ['open', 'submitted', 'approved'];
export const KINDS = ['comment', 'edit', 'undo'];
export const SOURCES = ['page', 'terminal'];
export const LIMITS = { text: 4000, line_text: 1000, id: 200 };

export const previewDir = (app) => path.join(app, 'preview');
export const sessionPath = (app) => path.join(previewDir(app), 'session.json');
export const feedbackPath = (app) => path.join(previewDir(app), 'feedback.json');

export class FeedbackError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function readJsonSafe(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

export function writeJsonAtomic(p, data) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, p);
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Run fn while holding `<file>.lock` (stale locks older than 5 s are broken). */
export function withLock(file, fn) {
  const lock = `${file}.lock`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const deadline = Date.now() + 3000;
  for (;;) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.rmSync(lock, { force: true }); } catch { /* gone */ }
      if (Date.now() > deadline) throw new Error(`could not lock ${file}`);
      sleep(15);
    }
  }
  try { return fn(); } finally { fs.rmSync(lock, { force: true }); }
}

// ---------------------------------------------------------------- session

export function readSession(app) { return readJsonSafe(sessionPath(app)); }

export function writeSession(app, session) { writeJsonAtomic(sessionPath(app), session); }

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// ---------------------------------------------------------------- feedback

export function emptyFeedback(round = 1) {
  return { version: 1, round, state: 'open', seq: 0, items: [], decisions: {}, submitted_at: null, approved_at: null, approved_by: null, approved_build: null, previous: [] };
}

export function readFeedback(app) {
  const f = readJsonSafe(feedbackPath(app));
  return f ? { ...emptyFeedback(), ...f } : emptyFeedback();
}

/** Read-modify-write feedback.json under the lock; fn mutates and may return a result. */
export function updateFeedback(app, fn) {
  const p = feedbackPath(app);
  return withLock(p, () => {
    const f = readFeedback(app);
    const result = fn(f);
    writeJsonAtomic(p, f);
    return result === undefined ? f : result;
  });
}

const str = (v, max, name, { required = false } = {}) => {
  if (v == null || v === '') {
    if (required) throw new FeedbackError(`${name} is required`);
    return null;
  }
  if (typeof v !== 'string') throw new FeedbackError(`${name} must be a string`);
  if (v.length > max) throw new FeedbackError(`${name} is longer than ${max} characters`);
  return v;
};

/** Validate and normalise a target object from the page or the CLI. */
export function cleanTarget(t = {}) {
  if (t === null || typeof t !== 'object' || Array.isArray(t)) throw new FeedbackError('target must be an object');
  const doc = t.doc == null ? 'cv' : t.doc;
  if (!['cv', 'letter'].includes(doc)) throw new FeedbackError('target.doc must be cv or letter');
  const page = t.page == null ? null : Number(t.page);
  if (page !== null && (!Number.isInteger(page) || page < 1 || page > 99)) throw new FeedbackError('target.page must be a page number');
  let bbox = null;
  if (t.bbox != null) {
    if (!Array.isArray(t.bbox) || t.bbox.length !== 4 || !t.bbox.every((n) => Number.isFinite(n))) throw new FeedbackError('target.bbox must be [x0,y0,x1,y1]');
    bbox = t.bbox.map((n) => Math.round(n * 100) / 100);
  }
  return {
    doc,
    entry_id: str(t.entry_id, LIMITS.id, 'target.entry_id'),
    bullet_id: str(t.bullet_id, LIMITS.id, 'target.bullet_id'),
    line_text: str(t.line_text, LIMITS.line_text, 'target.line_text'),
    page,
    bbox,
  };
}

function cleanChange(c) {
  if (c == null) return null;
  if (typeof c !== 'object' || Array.isArray(c)) throw new FeedbackError('change must be an object');
  const kind = c.kind;
  if (!['changed', 'added', 'removed'].includes(kind)) throw new FeedbackError('change.kind must be changed|added|removed');
  return {
    kind,
    section: str(c.section, LIMITS.id, 'change.section'),
    ref: str(c.ref, LIMITS.id, 'change.ref'),
    bullet_id: str(c.bullet_id, LIMITS.id, 'change.bullet_id'),
    field: str(c.field, LIMITS.id, 'change.field'),
    before: str(c.before, LIMITS.text, 'change.before'),
    after: str(c.after, LIMITS.text, 'change.after'),
  };
}

/** Identifies one change of the Changes tab: entry ref # bullet id # field (summary, title, …). */
export const changeKey = (c) => `${c?.ref ?? ''}#${c?.bullet_id ?? ''}#${c?.field ?? ''}`;

/** Append an item. source: page|terminal. Returns the new item. */
export function addItem(app, { source = 'page', kind = 'comment', target, text, change } = {}, { now = new Date() } = {}) {
  if (!SOURCES.includes(source)) throw new FeedbackError('source must be page or terminal');
  if (!KINDS.includes(kind)) throw new FeedbackError('kind must be comment, edit or undo');
  const cleanText = kind === 'undo' ? (str(text, LIMITS.text, 'text') ?? '') : str(text, LIMITS.text, 'text', { required: true }).trim();
  if (kind !== 'undo' && !cleanText) throw new FeedbackError('text is required');
  const tgt = cleanTarget(target ?? {});
  if (kind === 'edit' && !tgt.entry_id) throw new FeedbackError('an edit needs target.entry_id');
  const chg = kind === 'undo' ? cleanChange(change) : null;
  if (kind === 'undo' && !chg) throw new FeedbackError('an undo needs the change it reverts');
  return updateFeedback(app, (f) => {
    if (source === 'page' && f.state !== 'open') throw new FeedbackError(f.state === 'approved' ? 'already approved' : 'changes already sent — wait for the next version', 409);
    // A terminal request after approval reopens the round; while submitted it joins the batch.
    if (source === 'terminal' && f.state === 'approved') { f.state = 'open'; f.approved_at = null; f.approved_by = null; f.approved_build = null; }
    if (chg) {
      const key = changeKey(chg);
      f.items = f.items.filter((i) => !(i.kind === 'undo' && i.change_key === key));
      f.decisions[key] = 'undo';
    }
    f.seq += 1;
    const item = {
      id: `r${f.round}-${f.seq}`, round: f.round, source, kind, target: tgt, text: cleanText, at: now.toISOString(),
      ...(chg ? { change: chg, change_key: changeKey(chg) } : {}),
    };
    f.items.push(item);
    return item;
  });
}

export function updateItem(app, id, { text }, { source = 'page', now = new Date() } = {}) {
  const t = str(text, LIMITS.text, 'text', { required: true }).trim();
  if (!t) throw new FeedbackError('text is required');
  return updateFeedback(app, (f) => {
    if (source === 'page' && f.state !== 'open') throw new FeedbackError('changes already sent', 409);
    const item = f.items.find((i) => i.id === id);
    if (!item) throw new FeedbackError(`no pending item ${id}`, 404);
    item.text = t;
    item.updated_at = now.toISOString();
    return item;
  });
}

export function deleteItem(app, id, { source = 'page' } = {}) {
  return updateFeedback(app, (f) => {
    if (source === 'page' && f.state !== 'open') throw new FeedbackError('changes already sent', 409);
    const i = f.items.findIndex((x) => x.id === id);
    if (i < 0) throw new FeedbackError(`no pending item ${id}`, 404);
    const [gone] = f.items.splice(i, 1);
    if (gone.change_key && f.decisions[gone.change_key] === 'undo') delete f.decisions[gone.change_key];
    return { deleted: id };
  });
}

/** Keep (or clear) a change from the Changes tab; Keep removes any pending undo for it. */
export function setDecision(app, key, decision) {
  if (typeof key !== 'string' || key.length > 3 * LIMITS.id + 2) throw new FeedbackError('bad change key');
  if (![null, 'keep'].includes(decision)) throw new FeedbackError('decision must be keep or null (use an undo item to undo)');
  return updateFeedback(app, (f) => {
    if (f.state !== 'open') throw new FeedbackError('changes already sent', 409);
    f.items = f.items.filter((i) => !(i.kind === 'undo' && i.change_key === key));
    if (decision) f.decisions[key] = decision; else delete f.decisions[key];
    return { key, decision };
  });
}

/** Attach a reply (from Claude) to an item of this round or an earlier one. */
export function replyItem(app, id, text, { now = new Date() } = {}) {
  const t = str(text, LIMITS.text, 'text', { required: true }).trim();
  return updateFeedback(app, (f) => {
    const all = [...f.items, ...f.previous.flatMap((r) => r.items ?? [])];
    const item = all.find((i) => i.id === id);
    if (!item) throw new FeedbackError(`no item ${id}`, 404);
    item.reply = { text: t, at: now.toISOString() };
    return item;
  });
}

export function submit(app, { now = new Date() } = {}) {
  return updateFeedback(app, (f) => {
    if (f.state === 'approved') throw new FeedbackError('already approved', 409);
    if (f.state === 'submitted') return f;
    if (!f.items.length) throw new FeedbackError('nothing to send — add a request first', 409);
    f.state = 'submitted';
    f.submitted_at = now.toISOString();
  });
}

const mtimeOf = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };

/** check.json mtimes: `dossier build` / `dossier letter` write them last, so a change means a new build landed. */
export function buildStamp(app) {
  return ['check.json', path.join('letter', 'check.json')]
    .map((f) => Math.round(mtimeOf(path.join(app, f)))).join(':');
}

/** An approval belongs to the build it was given on (approved_build). */
export function approve(app, { by = 'page', now = new Date() } = {}) {
  return updateFeedback(app, (f) => {
    f.state = 'approved';
    f.approved_at = now.toISOString();
    f.approved_by = by;
    f.approved_build = buildStamp(app);
  });
}

/**
 * True when the feedback says "approved" but a newer build landed since: that approval was
 * for a PDF the user no longer sees. Approvals written before approved_build existed are judged
 * by time (check.json newer than the approval → stale).
 */
export function approvalIsStale(app, f = readFeedback(app)) {
  if (f.state !== 'approved') return false;
  if (f.approved_build) return f.approved_build !== buildStamp(app);
  const at = Date.parse(f.approved_at ?? '');
  return !Number.isFinite(at) || mtimeOf(path.join(app, 'check.json')) > at;
}

/** Open a new round when the current approval is stale. Returns true when it did. */
export function resetStaleApproval(app) {
  if (!approvalIsStale(app)) return false;
  nextRound(app);
  return true;
}

/** A new build landed: archive this round's items, round+1, state open. */
export function nextRound(app, { now = new Date() } = {}) {
  const f = updateFeedback(app, (fb) => {
    fb.previous.push({ round: fb.round, state: fb.state, submitted_at: fb.submitted_at, closed_at: now.toISOString(), items: fb.items, decisions: fb.decisions });
    fb.round += 1;
    fb.state = 'open';
    fb.items = [];
    fb.decisions = {};
    fb.submitted_at = null;
    fb.approved_at = null;
    fb.approved_by = null;
    fb.approved_build = null;
    delete fb.finalized;
  });
  const s = readSession(app);
  if (s) writeSession(app, { ...s, round: f.round });
  return f;
}

/** What `preview wait` prints. */
export function waitResult(f, extra = {}) {
  return { state: f.state, round: f.round, submitted_at: f.submitted_at, approved_at: f.approved_at, approved_by: f.approved_by, approved_build: f.approved_build ?? null, finalized: f.finalized ?? null, items: f.items, ...extra };
}
