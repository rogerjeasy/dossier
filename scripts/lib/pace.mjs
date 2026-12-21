// Effort-based pacing and score calibration. A search is measured in effort the user
// controls (tailored applications, referral asks, follow-ups, practice) — never in streaks,
// and never with "apply more" nudges. Calibration checks whether dossier's own fit scores
// actually predicted this user's interviews. Deterministic; reads the workspace only.
import fs from 'node:fs';
import path from 'node:path';
import { readJsonIf, writeJson, today, UserError } from './util.mjs';
import { listApps, appInfo, daysBetween } from './ledger.mjs';
import { addDays } from './followup.mjs';

export const GOAL_KEYS = ['applications', 'referral_asks', 'follow_ups', 'practice', 'tailored'];
const GOAL_LABEL = { applications: 'applications sent', referral_asks: 'referral asks', follow_ups: 'follow-ups / thank-yous', practice: 'practice sessions', tailored: 'tailored CVs finished' };

const pausePath = (ws) => path.join(ws, 'applications', '.pace.json');

/** Monday of the ISO week containing `day`. */
export function weekStart(day) {
  const [y, m, d] = day.split('-').map(Number);
  const dow = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; // Mon = 0
  return addDays(day, -dow);
}

export function readPause(ws, now = today()) {
  const p = readJsonIf(pausePath(ws));
  if (!p?.until || p.until < now) return null;
  return p;
}

/** Pause the search (reminders go quiet; the agenda stays available on request). */
export function setPause(ws, { until = null, weeks = null, reason = null, off = false, now = today() } = {}) {
  fs.mkdirSync(path.join(ws, 'applications'), { recursive: true });
  if (off) { try { fs.unlinkSync(pausePath(ws)); } catch { /* not paused */ } return null; }
  let u = until;
  if (!u && weeks) u = addDays(now, Math.round(Number(weeks) * 7));
  if (!u || !/^\d{4}-\d{2}-\d{2}$/.test(u)) throw new UserError('pause needs --until YYYY-MM-DD or --weeks N (or --off)');
  if (u <= now) throw new UserError('the pause must end after today');
  const p = { since: now, until: u, ...(reason ? { reason } : {}) };
  writeJson(pausePath(ws), p);
  return p;
}

function goalsFrom(prefs) {
  const g = prefs?.pacing?.weekly ?? {};
  const out = {};
  for (const k of GOAL_KEYS) {
    const n = Number(g[k] ?? g[k.replace('_', '-')]);
    if (Number.isFinite(n) && n > 0) out[k] = Math.round(n);
  }
  return out;
}

/** Practice sessions logged under APP/practice/<YYYY-MM-DD>-*.json (interview skill). */
function practiceDates(dir) {
  const p = path.join(dir, 'practice');
  if (!fs.existsSync(p)) return [];
  return fs.readdirSync(p).map((f) => f.match(/^(\d{4}-\d{2}-\d{2})/)?.[1]).filter(Boolean);
}

/**
 * Effort in one week (Mon–Sun) against the user's own weekly goals (preferences.yaml
 * `pacing: {weekly: {applications, referral_asks, follow_ups, practice, tailored}}`).
 */
export function pace(ws, { now = today(), prefs = {}, week = null } = {}) {
  const from = weekStart(week ?? now);
  const to = addDays(from, 6);
  const inWeek = (d) => d && d >= from && d <= to;
  const counts = { applications: 0, referral_asks: 0, follow_ups: 0, practice: 0, tailored: 0, interviews: 0 };
  let active = 0;
  for (const d of listApps(ws)) {
    const a = appInfo(d, now);
    if (!['rejected', 'ghosted', 'withdrawn'].includes(a.stage)) active += 1;
    if (a.history.some((h) => h.stage === 'applied' && inWeek(h.at))) counts.applications += 1;
    if (inWeek(a.ready_at)) counts.tailored += 1;
    if (a.history.some((h) => (h.stage === 'interview' || h.stage === 'screen') && inWeek(h.on ?? h.at))) counts.interviews += 1;
    for (const s of a.sent) {
      if (!inWeek(s.at)) continue;
      if (s.kind === 'referral-ask') counts.referral_asks += 1;
      if (s.kind === 'follow-up' || s.kind === 'thank-you') counts.follow_ups += 1;
    }
    counts.practice += practiceDates(d).filter(inWeek).length;
  }
  const goals = goalsFrom(prefs);
  const progress = Object.entries(goals).map(([k, goal]) => ({ key: k, label: GOAL_LABEL[k], done: counts[k], goal, met: counts[k] >= goal }));
  const pause = readPause(ws, now);
  return {
    week: { from, to }, today: now, counts, active_applications: active, goals, progress, paused: pause,
    // Context, not pressure: searches take months; this is about a sustainable pace.
    context: 'A search commonly takes months — in one large tracker dataset the median time to a first offer was 83 days (Huntr, Q4 2025). A steady, selective pace beats bursts.',
    rules: 'Effort, not outcomes: count what the user controls. No streaks, no "apply more" nudges; when goals are met, say so and stop. A paused search gets no reminders.',
  };
}

export function paceText(r) {
  const lines = [`dossier pace — week of ${r.week.from}${r.paused ? ` (paused until ${r.paused.until}${r.paused.reason ? `: ${r.paused.reason}` : ''})` : ''}`];
  const c = r.counts;
  lines.push('', `    applications sent   ${c.applications}`, `    tailored CVs        ${c.tailored}`, `    referral asks       ${c.referral_asks}`,
    `    follow-ups/thanks   ${c.follow_ups}`, `    practice sessions   ${c.practice}`, `    interviews/calls    ${c.interviews}`);
  if (r.progress.length) {
    lines.push('', 'Your weekly goals:');
    for (const p of r.progress) lines.push(`    ${p.met ? '✓' : '·'} ${p.label}: ${p.done} of ${p.goal}`);
    if (r.progress.every((p) => p.met)) lines.push('', 'All goals for this week are done. That is enough — rest is part of the plan.');
  } else {
    lines.push('', 'No weekly goals set. Optional: preferences.yaml → pacing: {weekly: {applications: 5, referral_asks: 2}}.');
  }
  lines.push('', r.context);
  return lines.join('\n');
}

// ------------------------------------------------------------------ calibration

const RESPONDED = new Set(['screen', 'interview', 'offer']);
const INTERVIEWED = new Set(['interview', 'offer']);
const CLOSED = new Set(['rejected', 'ghosted', 'withdrawn']);
const FIT_RANK = { strong: 0, good: 1, stretch: 2, no: 3 };

/** The scout verdict an application was made from (APP/scout.json → scout screen files). */
function scoutVerdict(dir) {
  const link = readJsonIf(path.join(dir, 'scout.json'));
  if (!link?.scout || !link.job_id) return null;
  const screen = path.join(link.scout, 'screen');
  if (!fs.existsSync(screen)) return null;
  for (const f of fs.readdirSync(screen).filter((x) => x.endsWith('.json')).sort().reverse()) {
    const v = (readJsonIf(path.join(screen, f))?.jobs ?? []).find((j) => j.id === link.job_id);
    if (v) return { fit: FIT_RANK[v.fit] !== undefined ? v.fit : null, score: Number.isFinite(Number(v.score)) ? Number(v.score) : null };
  }
  return null;
}

function screenerScore(dir) {
  const check = readJsonIf(path.join(dir, 'check.json')) ?? {};
  const s = check.metrics?.screener ?? check.screener ?? null;
  const n = Number(s?.score);
  return Number.isFinite(n) ? n : null;
}

const bucket = (n) => (n == null ? 'unknown' : n >= 90 ? '90+' : n >= 75 ? '75-89' : n >= 60 ? '60-74' : '<60');
const BUCKETS = ['90+', '75-89', '60-74', '<60'];

/**
 * Did dossier's scores predict this user's interviews? Groups applications that were sent
 * and have an outcome (a response, a closure, or ≥ 21 days of silence) by scout fit, scout
 * score band and screener score band, plus a per-channel funnel. ≥ `min` outcomes needed.
 */
export function calibrate(ws, { now = today(), min = 8 } = {}) {
  const apps = listApps(ws).map((d) => ({ ...appInfo(d, now), verdict: scoutVerdict(d), screener: screenerScore(d) }));
  const sent = apps.filter((a) => a.applied_at || a.history.some((h) => RESPONDED.has(h.stage)));
  const decided = sent.filter((a) => a.history.some((h) => RESPONDED.has(h.stage) || CLOSED.has(h.stage)) || daysBetween(a.applied_at ?? now, now) >= 21)
    .filter((a) => !(a.stage === 'withdrawn' && !a.history.some((h) => RESPONDED.has(h.stage))));
  const interviewed = (a) => a.history.some((h) => INTERVIEWED.has(h.stage));
  const responded = (a) => a.history.some((h) => RESPONDED.has(h.stage));
  const offered = (a) => a.history.some((h) => h.stage === 'offer');
  const rate = (k, n) => (n ? Math.round((100 * k) / n) : null);
  const group = (key, order) => {
    const m = new Map();
    for (const a of decided) m.set(key(a), [...(m.get(key(a)) ?? []), a]);
    return [...m.entries()].map(([value, list]) => ({ value, n: list.length, interviews: list.filter(interviewed).length,
      interview_rate: rate(list.filter(interviewed).length, list.length), ...(list.length < 3 ? { tiny: true } : {}) }))
      .sort((x, y) => (order.indexOf(x.value) === -1 ? 99 : order.indexOf(x.value)) - (order.indexOf(y.value) === -1 ? 99 : order.indexOf(y.value)));
  };
  // Monotonic check over groups with ≥ 3 applications: better band → interview rate not lower.
  const trend = (rows, order) => {
    const known = rows.filter((r) => order.includes(r.value) && !r.tiny);
    if (known.length < 2) return 'too few per group to tell';
    const rates = known.map((r) => r.interview_rate);
    if (rates.every((x, i) => i === 0 || x <= rates[i - 1]) && rates[0] > rates.at(-1)) return 'holds: better-rated roles got interviews more often';
    if (rates.every((x, i) => i === 0 || x >= rates[i - 1]) && rates[0] < rates.at(-1)) return 'inverted: lower-rated roles did better — the scores are missing something for you';
    return 'no clear pattern yet';
  };
  const base = { today: now, sent: sent.length, with_outcome: decided.length, needed: min,
    label: 'your data, small sample — whether dossier\'s scores lined up with your interviews, not a cause' };
  const funnelBy = (key) => {
    const m = new Map();
    for (const a of sent) m.set(key(a), [...(m.get(key(a)) ?? []), a]);
    return [...m.entries()].map(([value, list]) => ({ value, sent: list.length, responses: list.filter(responded).length,
      interviews: list.filter(interviewed).length, offers: list.filter(offered).length,
      interview_rate: rate(list.filter(interviewed).length, list.length) })).sort((x, y) => y.sent - x.sent);
  };
  const funnel = funnelBy((a) => a.route ?? 'unknown');
  if (decided.length < min) {
    return { ...base, enough: false, funnel, note: `${decided.length} sent application${decided.length === 1 ? '' : 's'} with an outcome; calibration starts at ${min}.` };
  }
  const fitOrder = ['strong', 'good', 'stretch', 'no'];
  const byFit = group((a) => a.verdict?.fit ?? 'unknown', fitOrder);
  const byScout = group((a) => bucket(a.verdict?.score), BUCKETS);
  const byScreener = group((a) => bucket(a.screener), BUCKETS);
  return { ...base, enough: true, funnel,
    by_fit: { rows: byFit, verdict: trend(byFit, fitOrder) },
    by_scout_score: { rows: byScout, verdict: trend(byScout, BUCKETS) },
    by_screener_score: { rows: byScreener, verdict: trend(byScreener, BUCKETS) } };
}

export function calibrateText(r) {
  const out = [`dossier calibrate (${r.label})`];
  if (!r.enough) out.push(r.note);
  else {
    for (const [k, title] of [['by_fit', 'Scout fit'], ['by_scout_score', 'Scout score'], ['by_screener_score', 'Screener score (CV vs posting)']]) {
      out.push('', `${title} — ${r[k].verdict}`);
      for (const x of r[k].rows) out.push(`    ${String(x.value).padEnd(9)} n=${String(x.n).padEnd(3)} interview ${String(x.interview_rate).padStart(3)}%${x.tiny ? '  (too few to read anything into)' : ''}`);
    }
  }
  if (r.funnel.length) {
    out.push('', 'By channel (sent → response → interview → offer):');
    for (const f of r.funnel) out.push(`    ${String(f.value).padEnd(12)} ${f.sent} → ${f.responses} → ${f.interviews} → ${f.offers}`);
  }
  return out.join('\n');
}
