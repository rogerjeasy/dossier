// Watchlist: saved company boards (scouts) re-scanned on a local schedule, with a digest of the
// new roles that match the user's criteria since they last looked.
//   <workspace>/scouts/watch.json
//   { version: 1, seen_at, watches: { <scout folder name>: {
//       company, every: daily|weekly, added_at, last_run, last_ok, last_error,
//       errors: [{at, error}] (last 5), runs,
//       new: [{ id, title, location, country, url, score, posted_at, first_seen, found_at,
//               gate, gate_status, ghost, scam }]   ← new matching roles not yet seen
//   } } }
// Local only: runs read public job APIs from this machine; nothing goes to a cloud service.
import fs from 'node:fs';
import path from 'node:path';
import { readJsonIf } from './util.mjs';
import { writeJsonAtomic } from './preview/store.mjs';
import { ageDays } from './legit.mjs';

export const EVERY = { daily: 20 * 3600000, weekly: 6.5 * 86400000 }; // slack so a run at 08:00 counts as due at 08:00 the next day
export const MAX_NEW = 60;

export const watchPath = (ws) => path.join(ws, 'scouts', 'watch.json');
export const watchLog = (ws) => path.join(ws, 'scouts', 'watch.log');

export function readWatch(ws) {
  const w = readJsonIf(watchPath(ws));
  return { version: 1, seen_at: null, watches: {}, ...(w ?? {}) };
}

export function writeWatch(ws, w) {
  fs.mkdirSync(path.dirname(watchPath(ws)), { recursive: true });
  writeJsonAtomic(watchPath(ws), w);
  return w;
}

export function addWatch(ws, name, { company, every = null, now = new Date() } = {}) {
  const w = readWatch(ws);
  const prev = w.watches[name];
  every = every ?? prev?.every ?? 'daily'; // adding again without --every keeps the cadence
  if (!EVERY[every]) throw new Error('--every must be daily or weekly');
  w.watches[name] = { company, every, added_at: prev?.added_at ?? now.toISOString(), last_run: prev?.last_run ?? null, last_ok: prev?.last_ok ?? null,
    last_error: prev?.last_error ?? null, errors: prev?.errors ?? [], runs: prev?.runs ?? 0, new: prev?.new ?? [] };
  writeWatch(ws, w);
  return { name, ...w.watches[name], existed: Boolean(prev) };
}

export function removeWatch(ws, name) {
  const w = readWatch(ws);
  const existed = Boolean(w.watches[name]);
  delete w.watches[name];
  writeWatch(ws, w);
  return existed;
}

export function isDue(entry, now = Date.now()) {
  // The site asked dossier to wait ("too many requests"): not before the time it gave.
  if (entry.retry_at && now < Date.parse(entry.retry_at)) return false;
  if (!entry.last_run) return true;
  return now - Date.parse(entry.last_run) >= (EVERY[entry.every] ?? EVERY.daily);
}

/** One digest row from a listing + its pre-score + legit signals. */
export function digestRow(item, { score = null, legit = null, found_at = new Date().toISOString() } = {}) {
  return {
    id: item.id, title: item.title, location: item.location?.text ?? null, country: item.location?.country ?? null, url: item.url ?? null,
    score, posted_at: item.posted_at ?? null, first_seen: item.first_seen ?? null, found_at,
    gate: legit?.gates?.status && legit.gates.status !== 'ok' ? legit.gates.label : null, gate_status: legit?.gates?.status ?? null,
    ghost: legit?.ghost?.level ?? null, scam: legit?.scam?.level ?? null,
  };
}

/**
 * Record one scout's run. `rows` = new matching roles found now; `openIds` = ids still open
 * (rows from earlier runs that closed since are dropped; known ones are refreshed).
 */
export function recordRun(ws, name, { ok, error = null, rows = [], openIds = null, refresh = new Map(), now = new Date(), known: seenIds = null, retryAt = null } = {}) {
  const w = readWatch(ws);
  const e = w.watches[name];
  if (!e) return null;
  e.last_run = now.toISOString();
  e.runs = (e.runs ?? 0) + 1;
  if (retryAt) e.retry_at = retryAt; else delete e.retry_at;
  if (!ok) {
    e.last_error = String(error ?? 'failed').slice(0, 300);
    e.errors = [...(e.errors ?? []), { at: e.last_run, error: e.last_error }].slice(-5);
  } else {
    e.last_ok = e.last_run;
    e.last_error = null;
    // Every role id the watch has seen (open or closed): a role is new for the watch only when
    // its id is not here, so a failed run or a manual re-scan in between loses nothing.
    if (Array.isArray(seenIds)) e.known = [...new Set([...(e.known ?? []), ...seenIds])].slice(-5000);
    const kept = (e.new ?? []).filter((r) => !openIds || openIds.has(r.id)).map((r) => ({ ...r, ...(refresh.get(r.id) ?? {}), found_at: r.found_at }));
    const known = new Set(kept.map((r) => r.id));
    e.new = [...kept, ...rows.filter((r) => !known.has(r.id))].slice(-MAX_NEW);
  }
  writeWatch(ws, w);
  return e;
}

/** New matching roles since the user last looked, grouped by company (best pre-score first). */
export function digest(ws, { now = Date.now() } = {}) {
  const w = readWatch(ws);
  const groups = [];
  const errors = [];
  for (const [name, e] of Object.entries(w.watches)) {
    const roles = [...(e.new ?? [])].sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
      .map((r) => { const a = ageDays(r, now); return { ...r, age_days: a.days, age_from: a.from }; });
    if (roles.length) groups.push({ scout: name, company: e.company ?? name, count: roles.length, roles });
    if (e.last_error) errors.push({ scout: name, company: e.company ?? name, error: e.last_error, since: e.errors?.at(-1)?.at ?? null, last_ok: e.last_ok ?? null });
  }
  groups.sort((a, b) => b.count - a.count || a.company.localeCompare(b.company));
  return { seen_at: w.seen_at, total: groups.reduce((n, g) => n + g.count, 0), groups, errors, watching: Object.keys(w.watches).length };
}

export function markSeen(ws, { now = new Date() } = {}) {
  const w = readWatch(ws);
  let n = 0;
  for (const e of Object.values(w.watches)) { n += (e.new ?? []).length; e.new = []; }
  w.seen_at = now.toISOString();
  writeWatch(ws, w);
  return n;
}

const ageWords = (r) => {
  if (r.age_days == null) return null;
  const when = r.age_days === 0 ? 'today' : r.age_days === 1 ? 'yesterday' : `${r.age_days} days ago`;
  return `${r.age_from === 'posted' ? 'posted' : 'seen'} ${when}${r.age_days > 30 ? ' (older posting)' : ''}`;
};

/** Plain-text digest for the terminal / the schedule log. */
export function digestText(d) {
  const lines = [];
  if (!d.watching) return 'dossier watchlist: nothing watched yet — `dossier watch add <company>` after a scout.';
  lines.push(d.total ? `dossier watchlist — ${d.total} new matching role${d.total === 1 ? '' : 's'}${d.seen_at ? ` since ${d.seen_at.slice(0, 10)}` : ''}` : 'dossier watchlist — nothing new since you last looked.');
  for (const g of d.groups) {
    lines.push('', `${g.company} (${g.count})`);
    for (const r of g.roles) {
      lines.push(`  • ${r.title}${r.location ? ` · ${r.location}` : ''}${r.score != null ? ` · pre-score ${r.score}` : ''}${ageWords(r) ? ` · ${ageWords(r)}` : ''}`);
      const risk = [r.gate_status === 'blocked' ? `Blocked: ${r.gate}` : r.gate_status === 'unclear' && r.gate ? `Check: ${r.gate}` : null,
        ['medium', 'high'].includes(r.ghost) ? `ghost risk ${r.ghost}` : null, ['medium', 'high'].includes(r.scam) ? 'scam signals' : null].filter(Boolean);
      if (risk.length) lines.push(`    ${risk.join(' · ')}`);
    }
  }
  if (d.errors.length) {
    lines.push('', 'Could not re-scan:');
    for (const e of d.errors) lines.push(`  • ${e.company}: ${e.error}${e.last_ok ? ` (last good run ${e.last_ok.slice(0, 10)})` : ''}`);
  }
  return lines.join('\n');
}
