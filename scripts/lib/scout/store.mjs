// Scout folders: WORKSPACE/scouts/<company-slug>/
//   scout.json      source URL, adapter, scan history
//   listings.json   every open role seen (first_seen / last_seen / open)
//   jobs/<id>.md    full posting text (fetched for the shortlist), hidden text and
//                   instruction-like lines removed (legit.mjs cleanPosting)
//   jobs/<id>.removed.json  what was removed from it, when anything was
//   legit.json      ghost / scam / hard-gate signals for the roles on the board
//   rank.json       deterministic pre-scores
//   screen/*.json   job-screener verdicts (merged by id; newest file wins)
//   board/requests.json  generate-CV requests from the board page + their progress
//   board/session.json   the running board server
import fs from 'node:fs';
import path from 'node:path';
import { readJsonIf, slugify } from '../util.mjs';
import { withLock, writeJsonAtomic, pidAlive } from '../preview/store.mjs';
import { cleanPosting, splitJobHeader, cleanHeaderLines } from '../legit.mjs';

export const REQUEST_STATES = ['queued', 'working', 'review', 'done', 'failed', 'cancelled'];
export const ACTIVE = new Set(['queued', 'working', 'review']);
export const FITS = ['strong', 'good', 'stretch', 'no'];

export class ScoutError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export const scoutsDir = (ws) => path.join(ws, 'scouts');
export const scoutPaths = (dir) => ({
  dir,
  scout: path.join(dir, 'scout.json'),
  listings: path.join(dir, 'listings.json'),
  rank: path.join(dir, 'rank.json'),
  legit: path.join(dir, 'legit.json'),
  jobs: path.join(dir, 'jobs'),
  screen: path.join(dir, 'screen'),
  digest: path.join(dir, 'profile-digest.json'),
  board: path.join(dir, 'board'),
  requests: path.join(dir, 'board', 'requests.json'),
  listener: path.join(dir, 'board', 'listener.json'),
  session: path.join(dir, 'board', 'session.json'),
});

/** Job ids come from third-party sites: keep them filesystem- and URL-safe. */
export function safeId(id) {
  const s = String(id ?? '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(0, 120);
  if (!s) throw new ScoutError(`bad job id "${id}"`);
  return s;
}

export const jobFile = (dir, id) => path.join(scoutPaths(dir).jobs, `${safeId(id)}.md`);

export function scoutDirFor(ws, company) {
  return path.join(scoutsDir(ws), slugify(company));
}

export function readScout(dir) { return readJsonIf(scoutPaths(dir).scout); }
export function writeScout(dir, s) { writeJsonAtomic(scoutPaths(dir).scout, s); }

export function readListings(dir) {
  return readJsonIf(scoutPaths(dir).listings) ?? { fetched_at: null, items: [] };
}

/**
 * Merge a fresh scan into listings.json: keeps first_seen, marks roles that disappeared as
 * closed, and reports which ids are new since the previous scan.
 */
export function mergeListings(dir, fresh, { now = new Date().toISOString(), partial = false } = {}) {
  const prev = readListings(dir);
  const byId = new Map(prev.items.map((i) => [i.id, i]));
  const freshIds = new Set();
  const items = [];
  const added = [];
  for (const raw of fresh) {
    const id = safeId(raw.id);
    if (freshIds.has(id)) continue;
    freshIds.add(id);
    const old = byId.get(id);
    if (!old) added.push(id);
    // A description fetched earlier stays unless the list call brought a new one.
    items.push({ ...old, ...raw, id, description: raw.description ?? old?.description ?? null, first_seen: old?.first_seen ?? now, last_seen: now, open: true });
  }
  const closed = [];
  // A partial scan (searched by title) says nothing about roles it didn't ask for.
  for (const old of prev.items) {
    if (freshIds.has(old.id)) continue;
    if (partial) { items.push(old); continue; }
    if (old.open !== false) closed.push(old.id);
    items.push({ ...old, open: false });
  }
  const first = !prev.fetched_at;
  const data = { fetched_at: now, previous_fetch: prev.fetched_at, total_open: partial ? items.filter((i) => i.open !== false).length : freshIds.size, new_ids: first ? [] : added, items };
  writeJsonAtomic(scoutPaths(dir).listings, data);
  return { total: freshIds.size, new: first ? 0 : added.length, closed: closed.length, first_scan: first };
}

/** Description text of one job: jobs/<id>.md (without its header) or the list call's text. */
export function jobText(dir, item) {
  const f = jobFile(dir, item.id);
  if (fs.existsSync(f)) {
    const t = fs.readFileSync(f, 'utf8');
    const i = t.indexOf('\n\n');
    return i >= 0 ? t.slice(i + 2) : t;
  }
  return item.description ?? null;
}

export const removedFile = (dir, id) => path.join(scoutPaths(dir).jobs, `${safeId(id)}.removed.json`);

/** What cleanPosting took out of a job's text ([] when nothing). */
export function readRemoved(dir, id) {
  return readJsonIf(removedFile(dir, id))?.removed ?? [];
}

/**
 * Write jobs/<id>.md. The text every agent reads is cleaned first: hidden text, invisible
 * characters and instruction-like lines aimed at AI tools are removed, and listed in
 * jobs/<id>.removed.json (the header says so), never dropped silently.
 */
export function writeJobFile(dir, item, text, { method = 'api', now = new Date().toISOString().slice(0, 10) } = {}) {
  const f = jobFile(dir, item.id);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const body = cleanPosting(text);
  // Title, location and department come from the careers site too: cleaned like the body.
  const h = cleanHeaderLines([`Source: ${item.url}`, `Method: ${method}`, `Fetched: ${now}`,
    `Title: ${item.title}`, `Location: ${item.location?.text ?? ''}`, ...(item.department ? [`Department: ${item.department}`] : []),
    ...(item.seniority ? [`Level: ${item.seniority}`] : []), ...(item.apply_url ? [`Apply: ${item.apply_url}`] : [])]);
  const clean = body.text;
  const removed = [...h.removed, ...body.removed];
  const head = [...h.lines, ...removedHeader(dir, item.id, removed), CHECKED].join('\n');
  fs.writeFileSync(f, `${head}\n\n${clean.trim()}\n`);
  saveRemoved(dir, item.id, removed);
  return f;
}

const CHECKED = 'Legit: checked';
function removedHeader(dir, id, removed) {
  if (!removed.length) return [];
  const big = removed.filter((r) => r.kind === 'large-hidden').length;
  const cut = removed.length - big;
  const parts = [
    cut ? `${cut} hidden or instruction-like passage${cut === 1 ? '' : 's'}` : null,
    big ? `${big} large hidden block${big === 1 ? '' : 's'} (check the posting is complete)` : null,
  ].filter(Boolean);
  return [`Removed: ${parts.join('; ')} (see ${path.basename(removedFile(dir, id))})`];
}
function saveRemoved(dir, id, removed) {
  if (removed.length) fs.writeFileSync(removedFile(dir, id), `${JSON.stringify({ id, removed }, null, 2)}\n`);
  else fs.rmSync(removedFile(dir, id), { force: true });
}

/**
 * A job file saved by hand (a posting read in a browser) hasn't been cleaned yet: clean it in
 * place, keeping its header. Returns true when the file changed.
 */
export function ensureCleanJobFile(dir, id) {
  const f = jobFile(dir, id);
  if (!fs.existsSync(f)) return false;
  const t = fs.readFileSync(f, 'utf8');
  // Only dossier's own header keys count as a header, and the "Legit: checked" mark is never
  // taken on trust: the text is cleaned again (cheap and idempotent) and rewritten only when
  // something new comes out, so a saved posting can't skip cleaning by claiming it.
  const { head, body } = splitJobHeader(t);
  const h = cleanHeaderLines(head.filter((l) => !/^(Removed|Legit): /.test(l)));
  const res = cleanPosting(body);
  const fresh = [...h.removed, ...res.removed];
  if (head.includes(CHECKED) && !fresh.length) return false;
  const removed = [...(head.includes(CHECKED) ? readRemoved(dir, id) : []), ...fresh];
  fs.writeFileSync(f, `${[...h.lines, ...removedHeader(dir, id, removed), CHECKED].join('\n')}\n\n${res.text.trim()}\n`);
  saveRemoved(dir, id, removed);
  return true;
}

// ------------------------------------------------------------------ verdicts

const str = (v, max = 600) => {
  if (v == null) return null;
  const t = String(v).replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t || null;
  const cut = t.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max * 0.7)).replace(/[\s,;:.–-]+$/, '')}…`;
};

/** Validate + normalise one job-screener verdict. Throws ScoutError on a hard problem. */
export function cleanVerdict(v) {
  if (!v || typeof v !== 'object') throw new ScoutError('verdict must be an object');
  const id = safeId(v.id);
  const fit = String(v.fit ?? '').toLowerCase();
  if (!FITS.includes(fit)) throw new ScoutError(`${id}: fit must be one of ${FITS.join('|')}`);
  const score = Number(v.score);
  if (!Number.isFinite(score) || score < 0 || score > 100) throw new ScoutError(`${id}: score must be 0–100`);
  const list = (x) => (Array.isArray(x) ? x : []);
  return {
    id,
    fit,
    score: Math.round(score),
    meets_requirements: Boolean(v.meets_requirements),
    headline: str(v.headline, 420),
    why: list(v.why).slice(0, 5).map((w) => ({ text: str(w?.text ?? w, 400), evidence: list(w?.evidence).map((e) => str(e, 120)).filter(Boolean).slice(0, 4) })).filter((w) => w.text),
    gaps: list(v.gaps).slice(0, 6).map((g) => ({ text: str(g?.text ?? g, 300), severity: ['blocker', 'major', 'minor'].includes(g?.severity) ? g.severity : 'minor', closable: Boolean(g?.closable) })).filter((g) => g.text),
    must_haves: list(v.must_haves).slice(0, 14).map((m) => ({ text: str(m?.text, 300), status: ['met', 'partial', 'missing', 'judgment'].includes(m?.status) ? m.status : 'judgment', evidence: str(m?.evidence, 200) })).filter((m) => m.text),
    seniority: v.seniority ? { level: str(v.seniority.level, 40), verdict: ['ok', 'stretch', 'too-senior', 'too-junior'].includes(v.seniority.verdict) ? v.seniority.verdict : 'ok', note: str(v.seniority.note, 200) } : null,
    location_note: str(v.location_note, 240),
    // The user's own wishes for this scan (criteria notes, keywords the code can't judge).
    criteria_check: list(v.criteria_check).slice(0, 8).map((c) => ({ text: str(c?.text, 200), status: ['met', 'unclear', 'not-met'].includes(c?.status) ? c.status : 'unclear', note: str(c?.note, 240) })).filter((c) => c.text),
    language: str(v.language, 8),
    cover_letter: ['required', 'requested', 'optional', 'not-mentioned'].includes(v.cover_letter) ? v.cover_letter : null,
    screened_at: str(v.screened_at, 30) ?? new Date().toISOString().slice(0, 10),
  };
}

/** All verdicts by job id (screen/*.json, later files override earlier ones). */
export function readVerdicts(dir) {
  const d = scoutPaths(dir).screen;
  const out = new Map();
  if (!fs.existsSync(d)) return out;
  const files = fs.readdirSync(d).filter((f) => f.endsWith('.json'))
    .map((f) => ({ f, t: fs.statSync(path.join(d, f)).mtimeMs })).sort((a, b) => a.t - b.t || a.f.localeCompare(b.f));
  for (const { f } of files) {
    const data = readJsonIf(path.join(d, f)) ?? {};
    for (const v of data.jobs ?? []) {
      try { const c = cleanVerdict(v); out.set(c.id, c); } catch { /* reported by `scout verdicts` */ }
    }
  }
  return out;
}

// ------------------------------------------------------------------ board requests

export function emptyRequests() {
  return { version: 1, seq: 0, items: [], hidden: [] };
}

export function readRequests(dir) {
  const r = readJsonIf(scoutPaths(dir).requests);
  return r ? { ...emptyRequests(), ...r } : emptyRequests();
}

export function updateRequests(dir, fn) {
  const p = scoutPaths(dir).requests;
  return withLock(p, () => {
    const r = readRequests(dir);
    const result = fn(r);
    writeJsonAtomic(p, r);
    return result === undefined ? r : result;
  });
}

const knownJob = (dir, jobId) => {
  const id = safeId(jobId);
  const item = readListings(dir).items.find((i) => i.id === id);
  if (!item) throw new ScoutError(`unknown job ${id}`, 404);
  return item;
};

/**
 * Queue a request from the board.
 *   kind "generate": CV (+ letter) for one job — one active request per job.
 *   kind "screen":   screen more roles (job_ids, max 30) — one active screen request.
 *   kind "referral": draft a referral ask for one job (note = the person) — one active per job.
 */
export function addRequest(dir, { kind = 'generate', job_id, job_ids, letter = true, note = null, text = null } = {}, { source = 'page', now = new Date() } = {}) {
  const n = note == null ? null : String(note).trim().slice(0, 1000) || null;
  if (kind === 'criteria') {
    // "Change what you look for": the user's words, turned into criteria by Claude.
    const t = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 1500);
    if (!t) throw new ScoutError('text is required');
    return updateRequests(dir, (r) => {
      const live = r.items.find((x) => x.kind === 'criteria' && x.state === 'queued');
      if (live) { live.text = t; live.at = now.toISOString(); return live; } // a newer wish replaces an unread one
      r.seq += 1;
      const req = { id: `q${r.seq}`, kind: 'criteria', text: t, source, state: 'queued', at: now.toISOString(), history: [{ state: 'queued', at: now.toISOString() }] };
      r.items.push(req);
      return req;
    });
  }
  if (kind === 'screen') {
    const ids = [...new Set((Array.isArray(job_ids) ? job_ids : []).map((j) => knownJob(dir, j).id))].slice(0, 30);
    if (!ids.length) throw new ScoutError('job_ids is required');
    return updateRequests(dir, (r) => {
      if (r.items.some((x) => x.kind === 'screen' && ACTIVE.has(x.state))) throw new ScoutError('a screening round is already queued', 409);
      r.seq += 1;
      const req = { id: `q${r.seq}`, kind: 'screen', job_ids: ids, source, state: 'queued', at: now.toISOString(), history: [{ state: 'queued', at: now.toISOString() }] };
      r.items.push(req);
      return req;
    });
  }
  if (kind === 'referral') {
    // "Ask <name> for a referral": Claude drafts the ask in the terminal (outreach skill).
    const item = knownJob(dir, job_id);
    return updateRequests(dir, (r) => {
      const live = r.items.find((x) => x.kind === 'referral' && x.job_id === item.id && ACTIVE.has(x.state));
      if (live) { if (n) live.note = n; return live; }
      r.seq += 1;
      const req = { id: `q${r.seq}`, kind: 'referral', job_id: item.id, title: item.title, note: n, source, state: 'queued', at: now.toISOString(), history: [{ state: 'queued', at: now.toISOString() }] };
      r.items.push(req);
      return req;
    });
  }
  if (kind !== 'generate') throw new ScoutError('kind must be generate, screen, criteria or referral');
  const item = knownJob(dir, job_id);
  return updateRequests(dir, (r) => {
    const live = r.items.find((x) => (!x.kind || x.kind === 'generate') && x.job_id === item.id && ACTIVE.has(x.state));
    if (live) throw new ScoutError(`already ${live.state} for this role`, 409);
    r.seq += 1;
    const req = { id: `q${r.seq}`, kind: 'generate', job_id: item.id, title: item.title, letter: Boolean(letter), note: n, source, state: 'queued', at: now.toISOString(), app: null, history: [{ state: 'queued', at: now.toISOString() }] };
    r.items.push(req);
    r.hidden = r.hidden.filter((h) => h !== item.id);
    return req;
  });
}

/** Page: cancel a request that Claude has not started yet. */
export function cancelRequest(dir, id, { now = new Date() } = {}) {
  return updateRequests(dir, (r) => {
    const req = r.items.find((x) => x.id === id);
    if (!req) throw new ScoutError(`no request ${id}`, 404);
    if (req.state !== 'queued') throw new ScoutError(`can't cancel — already ${req.state}`, 409);
    req.state = 'cancelled';
    req.history.push({ state: 'cancelled', at: now.toISOString() });
    return req;
  });
}

/** Claude: move a request along (by request id or job id). */
export function markRequest(dir, ref, { state, app = undefined, note = undefined, preview_url = undefined, pdfs = undefined } = {}, { now = new Date() } = {}) {
  if (!REQUEST_STATES.includes(state)) throw new ScoutError(`state must be one of ${REQUEST_STATES.join('|')}`);
  return updateRequests(dir, (r) => {
    let req = r.items.find((x) => x.id === ref) ?? [...r.items].reverse().find((x) => (!x.kind || x.kind === 'generate') && x.job_id === ref && (ACTIVE.has(x.state) || x.state === 'done'));
    if (!req) {
      // Claude started one from the terminal ("make the CV for the Zurich role").
      const item = knownJob(dir, ref);
      r.seq += 1;
      req = { id: `q${r.seq}`, kind: 'generate', job_id: item.id, title: item.title, letter: true, note: null, source: 'terminal', state, at: now.toISOString(), app: null, history: [] };
      r.items.push(req);
    }
    req.state = state;
    if (app !== undefined) req.app = app;
    if (note !== undefined) req.note_claude = note ? String(note).slice(0, 1000) : null;
    if (preview_url !== undefined) req.preview_url = preview_url;
    if (pdfs !== undefined) req.pdfs = pdfs;
    req.history.push({ state, at: now.toISOString() });
    return req;
  });
}

export function setHidden(dir, jobId, hidden) {
  const id = safeId(jobId);
  return updateRequests(dir, (r) => {
    r.hidden = r.hidden.filter((h) => h !== id);
    if (hidden) r.hidden.push(id);
    return { job_id: id, hidden: Boolean(hidden) };
  });
}

/** `scout wait` writes a heartbeat (its own file, so the board does not refresh on it). */
export function heartbeat(dir, { pid = process.pid, now = new Date() } = {}) {
  const l = { pid, at: now.toISOString() };
  writeJsonAtomic(scoutPaths(dir).listener, l);
  return l;
}

export function listenerAlive(dir, { now = Date.now(), maxAgeMs = 15000 } = {}) {
  const l = readJsonIf(scoutPaths(dir).listener);
  return Boolean(l && pidAlive(l.pid) && now - Date.parse(l.at) < maxAgeMs);
}
