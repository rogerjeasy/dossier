// `dossier watch …` — a watchlist of company boards re-scanned on a local schedule, with a
// digest of new roles that match the user's criteria. Re-scans use the scout's own job-API
// adapter and remembered criteria (the same as `scout start` on a known company). Only API
// boards can be watched: a browser-only careers page can't be read unattended.
import fs from 'node:fs';
import path from 'node:path';
import { UserError, workspaceDir, readJsonIf } from '../lib/util.mjs';
import { parseFlags, out } from '../lib/cli.mjs';
import { scoutsDir, scoutPaths, readScout, readListings } from '../lib/scout/store.mjs';
import { scoutArg, startScout, rescan, rankScout, canRescan, fetchDetails, blockedAdvice } from './scout.mjs';
import { readWatch, addWatch, removeWatch, recordRun, isDue, digest, digestText, digestRow, markSeen, EVERY } from '../lib/watch.mjs';

const DETAILS_PER_RUN = 15;

export const help = `  watch add SCOUT|URL [--every daily|weekly] [criteria]
                                 re-scan this company's board on a schedule (job-API boards only;
                                 a URL not scouted yet is read first, with the criteria flags)
  watch list | remove SCOUT
  watch run [--due] [--only SCOUT] [--quiet]
                                 re-scan watched boards (--due: only those whose turn it is),
                                 record new matching roles in scouts/watch.json
  watch digest [--text] [--mark-seen]
                                 new matching roles since you last looked, by company`;

const BROWSER_ONLY = (company) => `${company}'s careers page has no public job API dossier can read, so it can't be re-scanned unattended. `
  + 'Re-scan it in a session instead ("anything new at …?" — the scout skill reads it with a browser).';

function findByUrl(ws, url) {
  const base = scoutsDir(ws);
  if (!fs.existsSync(base)) return null;
  const n = (u) => String(u ?? '').replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();
  for (const name of fs.readdirSync(base)) {
    const s = readScout(path.join(base, name));
    if (s && (n(s.url) === n(url) || (s.board_url && n(s.board_url) === n(url)))) return path.join(base, name);
  }
  return null;
}

/**
 * Re-scan the watched boards. Returns a summary per scout; errors are recorded on the watch
 * (and shown in the digest), never thrown, so one broken board doesn't stop the others.
 */
export async function runWatches(ws, { due = false, only = null, fetchImpl = fetch, now = new Date() } = {}) {
  const w = readWatch(ws);
  const ran = [];
  const skipped = [];
  for (const [name, entry] of Object.entries(w.watches)) {
    if (only && name !== only) continue;
    if (due && !isDue(entry, now.getTime())) { skipped.push(name); continue; }
    const dir = path.join(scoutsDir(ws), name);
    const scout = readScout(dir);
    if (!scout) { recordRun(ws, name, { ok: false, error: 'scout folder missing — run `dossier scout start URL` again', now }); ran.push({ scout: name, ok: false, error: 'scout folder missing' }); continue; }
    if (!canRescan(scout)) { const error = BROWSER_ONLY(scout.company ?? name); recordRun(ws, name, { ok: false, error, now }); ran.push({ scout: name, company: scout.company, ok: false, error }); continue; }
    try {
      let { data, merged, blocked } = await rescan(ws, dir, { fetchImpl });
      if (blocked) {
        // The site said stop: what it gave so far is saved; come back when it allows.
        const error = blockedAdvice(blocked, { company: scout.company ?? name, dir, url: scout.url }).message;
        recordRun(ws, name, { ok: false, error, now, retryAt: blocked.retry_at });
        ran.push({ scout: name, company: scout.company, ok: false, blocked: blocked.kind, retry_at: blocked.retry_at, error });
        continue;
      }
      // New for this watch = first seen after its last successful run (not the scout's own
      // `new_ids`, which only covers the latest merge: a failed run or a manual re-scan in
      // between would otherwise lose those roles for good). First run = baseline.
      const L = readListings(dir);
      const openNow = new Set(L.items.filter((i) => i.open !== false).map((i) => i.id));
      const already = new Set((entry.new ?? []).map((r) => r.id));
      let matching;
      if (Array.isArray(entry.known)) {
        const known = new Set(entry.known);
        matching = data.shortlist.filter((id) => openNow.has(id) && !known.has(id) && !already.has(id));
      } else if (entry.last_ok) {
        const added = new Set(L.new_ids ?? []); // watches saved before `known` existed
        matching = data.shortlist.filter((id) => added.has(id) && !already.has(id));
      } else matching = []; // first run = baseline
      const knownIds = L.items.map((i) => i.id);
      if (matching.length) {
        // Full text for the new matches, so the gates and the screeners have something to read.
        await fetchDetails(dir, matching.slice(0, DETAILS_PER_RUN), { ctx: { fetch: fetchImpl } });
        ({ data } = rankScout(ws, dir));
      }
      const items = new Map(readListings(dir).items.map((i) => [i.id, i]));
      const score = new Map(data.results.map((r) => [r.id, r.score]));
      const legit = readJsonIf(scoutPaths(dir).legit)?.legit ?? {};
      const found = now.toISOString();
      const rows = matching.filter((id) => items.has(id)).map((id) => digestRow(items.get(id), { score: score.get(id) ?? null, legit: legit[id] ?? null, found_at: found }));
      const openIds = new Set([...items.values()].filter((i) => i.open !== false && data.shortlist.includes(i.id)).map((i) => i.id));
      const refresh = new Map([...openIds].map((id) => [id, (({ found_at, ...r }) => r)(digestRow(items.get(id), { score: score.get(id) ?? null, legit: legit[id] ?? null }))]));
      recordRun(ws, name, { ok: true, rows, openIds, refresh, now, known: knownIds });
      ran.push({ scout: name, company: scout.company, ok: true, total: merged.total, new: merged.new, closed: merged.closed, new_matching: rows.length });
    } catch (e) {
      const error = e instanceof UserError ? e.message : `${e.message}`;
      recordRun(ws, name, { ok: false, error, now });
      ran.push({ scout: name, company: scout.company, ok: false, error });
    }
  }
  return { ran, skipped_not_due: skipped, digest: digest(ws, { now: now.getTime() }) };
}

const subs = {
  async add(args) {
    const { flags, pos } = parseFlags(args);
    const ws = workspaceDir();
    const every = typeof flags.every === 'string' ? flags.every : null;
    if (every && !EVERY[every]) throw new UserError('--every must be daily or weekly');
    const arg = pos[0];
    if (!arg) throw new UserError('watch add SCOUT|URL — a scouted company (dossier scout list) or its careers page URL');
    let dir;
    let scanned = null;
    if (/^https?:\/\//i.test(arg)) {
      dir = findByUrl(ws, arg);
      if (!dir) {
        scanned = await startScout(arg, flags);
        dir = scanned.scout;
      }
    } else dir = scoutArg(arg, ws);
    const scout = readScout(dir);
    if (!canRescan(scout)) throw new UserError(`${BROWSER_ONLY(scout?.company ?? path.basename(dir))} Not added to the watchlist.`);
    const e = addWatch(ws, path.basename(dir), { company: scout.company, every });
    out({ watching: path.basename(dir), company: scout.company, every: e.every, adapter: scout.adapter, criteria_kept: Boolean(scout.criteria), already: e.existed,
      ...(scanned ? { scanned: { total: scanned.total, shortlist: scanned.shortlist, matching_criteria: scanned.matching_criteria ?? null } } : {}),
      next: 'Run it on a schedule: `dossier schedule install watch` (local; nothing runs in the cloud). `dossier watch run` re-scans now.' });
  },

  list() {
    const ws = workspaceDir();
    const w = readWatch(ws);
    const now = Date.now();
    out({ watches: Object.entries(w.watches).map(([name, e]) => {
      const s = readScout(path.join(scoutsDir(ws), name));
      return { scout: name, company: e.company, every: e.every, adapter: s?.adapter ?? null, can_run: canRescan(s), last_run: e.last_run, last_ok: e.last_ok,
        last_error: e.last_error, due: isDue(e, now), new: (e.new ?? []).length };
    }), seen_at: w.seen_at });
  },

  remove(args) {
    const ws = workspaceDir();
    const name = parseFlags(args).pos[0];
    if (!name) throw new UserError('watch remove SCOUT');
    let key = name;
    try { key = path.basename(scoutArg(name, ws)); } catch { /* the scout may be gone already */ }
    out({ removed: removeWatch(ws, key), scout: key });
  },

  async run(args) {
    const { flags } = parseFlags(args);
    const ws = workspaceDir();
    const r = await runWatches(ws, { due: Boolean(flags.due), only: typeof flags.only === 'string' ? flags.only : null });
    if (flags.quiet) {
      // One line for the schedule's log.
      const bits = r.ran.map((x) => (x.ok ? `${x.company ?? x.scout} +${x.new_matching} matching (${x.new} new, ${x.closed} closed)` : `${x.company ?? x.scout} error: ${x.error}`));
      out(`${new Date().toISOString()} watch: ${bits.length ? bits.join('; ') : 'nothing due'}${r.digest.total ? ` — ${r.digest.total} new role(s) waiting` : ''}`);
      return;
    }
    out({ ran: r.ran, skipped_not_due: r.skipped_not_due, new_waiting: r.digest.total, by_company: r.digest.groups.map((g) => ({ company: g.company, new: g.count })) });
  },

  digest(args) {
    const { flags } = parseFlags(args);
    const ws = workspaceDir();
    const d = digest(ws);
    if (flags.text) out(digestText(d)); else out(d);
    if (flags['mark-seen']) {
      const n = markSeen(ws);
      if (flags.text) out(`(${n} marked as seen)`);
    }
  },
};

export const commands = {
  async watch(args) {
    const [sub, ...rest] = args;
    if (!sub || !subs[sub]) throw new UserError(`watch ${Object.keys(subs).join(' | ')} (dossier help)`);
    return subs[sub](rest);
  },
};
