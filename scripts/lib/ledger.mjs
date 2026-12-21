// Outcome ledger (design §8.1): APP/status.json per application, a git-status-style board,
// "what's working for you" insights and the don't-spray warning. Deterministic, local only.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { UserError, readJsonIf, writeJson, today } from './util.mjs';
import { normCompany, sameCompany } from './linkedin.mjs';
import { bandOf } from './scoring.mjs';

export const STAGES = ['drafted', 'applied', 'screen', 'interview', 'offer', 'rejected', 'ghosted', 'withdrawn'];
export const ROUTES = ['career-site', 'job-board', 'referral', 'recruiter', 'other'];
const CLOSED = new Set(['rejected', 'ghosted', 'withdrawn']);
const RESPONDED = new Set(['screen', 'interview', 'offer']);
const INTERVIEWED = new Set(['interview', 'offer']);
const BOARD_ORDER = ['offer', 'interview', 'screen', 'applied', 'drafted', 'rejected', 'ghosted', 'withdrawn'];

/** Days are counted on calendar dates (UTC), so "applied 12 d ago" does not drift with the clock. */
export function daysBetween(from, to) {
  const d = (x) => Date.UTC(...String(x).slice(0, 10).split('-').map((n, i) => (i === 1 ? Number(n) - 1 : Number(n))));
  return Math.round((d(to) - d(from)) / 86_400_000);
}

function isoDate(at) {
  if (at == null || at === true) return today();
  const s = String(at);
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) throw new UserError(`date must be YYYY-MM-DD (got "${s}")`);
  return s.slice(0, 10);
}

const statusPath = (appDir) => path.join(appDir, 'status.json');
const folderDate = (appDir) => (path.basename(appDir).match(/^\d{4}-\d{2}-\d{2}/) ?? [null])[0];

/**
 * Read APP/status.json. A folder without one is a draft dated by its folder name; the
 * returned object then carries `derived: true` and nothing is written.
 */
export function readStatus(appDir) {
  const s = readJsonIf(statusPath(appDir));
  if (s) return { stage: 'drafted', history: [], route: null, variant: null, ...s };
  const at = folderDate(appDir) ?? fs.statSync(appDir).mtime.toISOString().slice(0, 10);
  return { stage: 'drafted', history: [{ stage: 'drafted', at }], route: null, variant: null, derived: true };
}

function writeStatus(appDir, s) {
  const { derived, ...rest } = s;
  writeJson(statusPath(appDir), rest);
  return rest;
}

/** Move an application to a stage. Same stage + same day only updates the note (idempotent). */
export function setStage(appDir, stage, { route, note, at } = {}) {
  if (!STAGES.includes(stage)) throw new UserError(`stage must be one of ${STAGES.join('|')} (got "${stage}")`);
  if (route != null && route !== true && !ROUTES.includes(route)) throw new UserError(`route must be one of ${ROUTES.join('|')} (got "${route}")`);
  const s = readStatus(appDir);
  const day = isoDate(at);
  const last = s.history.at(-1);
  if (last && last.stage === stage && last.at === day) {
    if (note) last.note = note;
  } else {
    s.history.push({ stage, at: day, ...(note ? { note } : {}) });
  }
  // A draft cannot postdate a later stage (e.g. "applied" back-dated before the folder date).
  const firstLater = s.history.filter((h) => h.stage !== 'drafted').map((h) => h.at).sort()[0];
  for (const h of s.history) if (h.stage === 'drafted' && firstLater && h.at > firstLater) h.at = firstLater;
  // History is kept in date order so ages and "first applied" stay right after back-dated entries.
  const rank = (h) => (h.stage === 'drafted' ? 0 : 1);
  s.history.sort((a, b) => a.at.localeCompare(b.at) || rank(a) - rank(b));
  s.stage = s.history.at(-1).stage;
  if (route && route !== true) s.route = route;
  return writeStatus(appDir, s);
}

/** Record the variant that was finalized (called from `dossier finalize`). Creates status.json if missing. */
export function recordVariant(appDir, { cv_sha = null, coverage_band = null, pages = null, letter = null, lang = null } = {}) {
  const s = readStatus(appDir);
  s.variant = { cv_sha, coverage_band, pages, letter: letter == null ? null : Boolean(letter), lang, at: today() };
  return writeStatus(appDir, s);
}

/** Key-term coverage band, same bands as the screener score (scoring.mjs, design §6.3). */
export function coverageBand(pct) {
  if (pct == null || pct === '' || Number.isNaN(Number(pct))) return null;
  return bandOf(Number(pct));
}

/** Derive the variant fields from an application's finished files (check.json, selection.json, PDFs). */
export function variantFromApp(appDir) {
  const check = readJsonIf(path.join(appDir, 'check.json')) ?? {};
  const selection = readJsonIf(path.join(appDir, 'selection.json')) ?? {};
  const answers = readJsonIf(path.join(appDir, 'answers.json')) ?? {};
  const cv = path.join(appDir, 'cv', 'resume.pdf');
  const cv_sha = fs.existsSync(cv) ? crypto.createHash('sha256').update(fs.readFileSync(cv)).digest('hex').slice(0, 12) : null;
  const letterPdf = path.join(appDir, 'letter', 'letter.pdf');
  const keyTerms = check.metrics?.coverage?.key_terms_pct ?? check.coverage?.scores?.key_terms_pct;
  return {
    cv_sha,
    coverage_band: check.metrics?.screener?.band ?? check.screener?.band ?? coverageBand(keyTerms),
    pages: check.metrics?.pages ?? null,
    letter: fs.existsSync(letterPdf) || answers.cover_letter === true,
    lang: selection.lang ?? answers.lang ?? null,
  };
}

function listApps(workspace) {
  const base = path.join(workspace, 'applications');
  if (!fs.existsSync(base)) return [];
  return fs.readdirSync(base, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => path.join(base, d.name)).sort();
}

function appInfo(dir, now) {
  const s = readStatus(dir);
  const job = readJsonIf(path.join(dir, 'job.json')) ?? {};
  const name = path.basename(dir);
  const slug = name.replace(/^\d{4}-\d{2}-\d{2}_/, '').split('_');
  const since = s.history.at(-1)?.at ?? folderDate(dir);
  const applied = s.history.find((h) => h.stage === 'applied')?.at
    ?? (s.stage !== 'drafted' && s.stage !== 'withdrawn' ? s.history.find((h) => h.stage !== 'drafted')?.at : null) ?? null;
  return {
    app: name, dir,
    company: job.company ?? slug[0] ?? name,
    role: job.role ?? slug.slice(1).join(' ').replace(/-/g, ' ') ?? '',
    stage: s.stage, since, age_days: since ? daysBetween(since, now) : null,
    applied_at: applied, applied_days: applied ? daysBetween(applied, now) : null,
    route: s.route ?? null, variant: s.variant ?? null, recorded: !s.derived,
    history: s.history, deadline: job.deadline ?? null,
    finalized: fs.readdirSync(dir).some((f) => /_CV_.*\.pdf$/i.test(f)),
    interview_pack: fs.existsSync(path.join(dir, 'interview.md')),
  };
}

function hintFor(a, now) {
  const d = a.age_days ?? 0;
  switch (a.stage) {
    case 'drafted': {
      if (a.deadline && /^\d{4}-\d{2}-\d{2}$/.test(a.deadline)) {
        const left = daysBetween(now, a.deadline);
        if (left < 0) return `deadline passed (${a.deadline})${a.finalized ? ' — applied? dossier outcome ' + a.app + ' applied' : ''}`;
        if (left <= 3) return `deadline in ${left} d (${a.deadline})`;
      }
      return a.finalized ? `ready ${d} d — applied? → dossier outcome ${a.app} applied` : `in progress ${d} d`;
    }
    case 'applied': {
      const ad = a.applied_days ?? d;
      if (ad >= 30) return `no reply in ${ad} d — mark ghosted?`;
      if (ad >= 7) return `applied ${ad} d ago — follow up?`;
      return `applied ${ad} d ago`;
    }
    case 'screen': return d >= 7 ? `screen ${d} d ago — next step? follow up?` : `screen ${d} d ago${a.interview_pack ? '' : ' — want the interview pack?'}`;
    case 'interview': return `${a.interview_pack ? 'interview pack ready' : 'interview pack not made yet'}${d >= 7 ? ` — ${d} d since, thank-you / follow up?` : ''}`;
    case 'offer': return `offer ${d} d ago — decide`;
    default: return `closed ${d} d ago`;
  }
}

/** Board: applications grouped by stage (active first), with ages and a follow-up hint each. */
export function board(workspace, { now = today() } = {}) {
  const apps = listApps(workspace).map((d) => appInfo(d, now));
  for (const a of apps) a.hint = hintFor(a, now);
  const groups = BOARD_ORDER
    .map((stage) => ({ stage, apps: apps.filter((a) => a.stage === stage).sort((x, y) => (y.age_days ?? 0) - (x.age_days ?? 0)) }))
    .filter((g) => g.apps.length)
    .map((g) => ({ stage: g.stage, count: g.apps.length, apps: g.apps.map(({ dir, history, variant, ...rest }) => ({ ...rest, dir })) }));
  const follow_up = apps.filter((a) => /follow up|ghosted\?|applied\?|decide|deadline/.test(a.hint)).map((a) => a.app);
  return { workspace, today: now, total: apps.length, active: apps.filter((a) => !CLOSED.has(a.stage)).length, follow_up, groups };
}

const STAGE_LABEL = { drafted: 'Drafted', applied: 'Applied', screen: 'Screening', interview: 'Interview', offer: 'Offer', rejected: 'Rejected', ghosted: 'Ghosted', withdrawn: 'Withdrawn' };

/** git-status-style text rendering of board(). */
export function boardText(b) {
  if (!b.total) return `dossier status — no applications yet in ${b.workspace}/applications`;
  const lines = [`dossier status — ${b.total} application${b.total === 1 ? '' : 's'}, ${b.active} active (${b.today})`];
  const all = b.groups.flatMap((g) => g.apps);
  const w1 = Math.min(28, Math.max(...all.map((a) => String(a.company).length)));
  const w2 = Math.min(34, Math.max(...all.map((a) => String(a.role).length)));
  for (const g of b.groups) {
    lines.push('', `${STAGE_LABEL[g.stage]} (${g.count}):`);
    for (const a of g.apps) {
      const age = a.age_days == null ? '' : `${a.age_days} d`;
      lines.push(`    ${String(a.company).slice(0, w1).padEnd(w1)}  ${String(a.role).slice(0, w2).padEnd(w2)}  ${age.padStart(5)}   ${a.hint}`);
    }
  }
  if (b.follow_up.length) lines.push('', `${b.follow_up.length} need${b.follow_up.length === 1 ? 's' : ''} a look. Record a change: dossier outcome <APP> <stage> [--route R] [--note "…"]`);
  return lines.join('\n');
}

const MIN_DECIDED = 5;
const SILENCE_DAYS = 21;

/**
 * Interview / response rates by route, coverage band, pages, letter and language.
 * Counts only applications that were sent and have an outcome: a response, a rejection,
 * ghosting, or ≥ 21 days of silence. Fewer than 5 → {enough: false}.
 */
export function insights(workspace, { now = today(), min = MIN_DECIDED } = {}) {
  const apps = listApps(workspace).map((d) => appInfo(d, now));
  const sent = apps.filter((a) => a.applied_at || a.history.some((h) => RESPONDED.has(h.stage)));
  const decided = sent.filter((a) => a.history.some((h) => RESPONDED.has(h.stage) || CLOSED.has(h.stage)) || (a.applied_days ?? 0) >= SILENCE_DAYS)
    .filter((a) => !(a.stage === 'withdrawn' && !a.history.some((h) => RESPONDED.has(h.stage))));
  const pending = sent.length - decided.length;
  const base = { workspace, today: now, applications: apps.length, sent: sent.length, with_outcome: decided.length, pending, needed: min,
    label: 'your data, small sample — correlations in your own applications, not causes' };
  if (decided.length < min) {
    return { ...base, enough: false, note: `${decided.length} application${decided.length === 1 ? '' : 's'} with an outcome; insights start at ${min}. Record outcomes with dossier outcome APP <stage>.` };
  }
  const responded = (a) => a.history.some((h) => RESPONDED.has(h.stage));
  const interviewed = (a) => a.history.some((h) => INTERVIEWED.has(h.stage));
  const rate = (k, n) => (n ? Math.round((100 * k) / n) : null);
  const summarise = (list) => {
    const r = list.filter(responded).length;
    const i = list.filter(interviewed).length;
    return { n: list.length, responses: r, interviews: i, response_rate: rate(r, list.length), interview_rate: rate(i, list.length) };
  };
  const dims = {
    route: (a) => a.route ?? 'unknown',
    coverage_band: (a) => a.variant?.coverage_band ?? 'unknown',
    pages: (a) => (a.variant?.pages != null ? String(a.variant.pages) : 'unknown'),
    letter: (a) => (a.variant?.letter == null ? 'unknown' : a.variant.letter ? 'yes' : 'no'),
    lang: (a) => a.variant?.lang ?? 'unknown',
  };
  const by = {};
  for (const [dim, key] of Object.entries(dims)) {
    const groups = new Map();
    for (const a of decided) groups.set(key(a), [...(groups.get(key(a)) ?? []), a]);
    by[dim] = [...groups.entries()].map(([value, list]) => ({ value, ...summarise(list), ...(list.length < 3 ? { tiny: true } : {}) }))
      .sort((x, y) => y.n - x.n);
  }
  return { ...base, enough: true, overall: summarise(decided), by };
}

export function insightsText(r) {
  if (!r.enough) return `dossier insights — ${r.note}`;
  const o = r.overall;
  const lines = [`dossier insights (${r.label})`, `${o.n} applications with an outcome: ${o.response_rate}% got a response, ${o.interview_rate}% reached an interview. ${r.pending} still pending.`];
  for (const [dim, rows] of Object.entries(r.by)) {
    lines.push('', `By ${dim.replace('_', ' ')}:`);
    for (const x of rows) lines.push(`    ${String(x.value).padEnd(12)} n=${String(x.n).padEnd(3)} response ${String(x.response_rate).padStart(3)}%  interview ${String(x.interview_rate).padStart(3)}%${x.tiny ? '  (too few to read anything into)' : ''}`);
  }
  return lines.join('\n');
}

/**
 * Don't-spray warning at apply preflight: > 15 applications sent in the last 7 days, or a
 * repeat application to the same company within 90 days. Returns one string or null.
 */
export function sprayWarning(workspace, company, { now = today(), exclude = null } = {}) {
  const ex = exclude ? path.resolve(exclude) : null;
  const apps = listApps(workspace).filter((d) => path.resolve(d) !== ex).map((d) => appInfo(d, now));
  const sentRecent = apps.filter((a) => a.applied_days != null && a.applied_days < 7);
  const msgs = [];
  if (sentRecent.length >= 15) {
    msgs.push(`You have sent ${sentRecent.length} applications in the last 7 days; this would be number ${sentRecent.length + 1}. Interview rates per application drop sharply at high volume — fewer, better-targeted applications (or a referral) usually do more.`);
  }
  if (company && normCompany(company)) {
    const same = apps.filter((a) => sameCompany(a.company, company) && a.applied_days != null && a.applied_days < 90)
      .sort((x, y) => x.applied_days - y.applied_days);
    if (same.length) {
      const a = same[0];
      msgs.push(`You applied to ${a.company} ${a.applied_days} d ago (${a.role}, now ${a.stage})${same.length > 1 ? ` and ${same.length - 1} more time${same.length > 2 ? 's' : ''} in 90 days` : ''}. A repeat application within 90 days rarely helps — consider a referral or following up on the existing one.`);
    }
  }
  return msgs.length ? msgs.join(' ') : null;
}
