// `dossier scout …` — read a company's careers page, rank every open role against the
// profile, and run the job board (generate-CV requests from the browser).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { UserError, workspaceDir, expandHome, readJson, readJsonIf, writeJson, slugify, today } from '../lib/util.mjs';
import { loadProfile, loadPreferences } from '../lib/profile.mjs';
import { parseFlags, out, appDir } from '../lib/cli.mjs';
import { pidAlive, readSession as readPreviewSession, readFeedback, approvalIsStale } from '../lib/preview/store.mjs';
import { resolve as resolveAdapter, adapterByName, ADAPTERS, BlockedError } from '../lib/scout/adapters.mjs';
import { profileDigest, rankAll, worthScreening } from '../lib/scout/rank.mjs';
import { clean, countryCode } from '../lib/scout/text.mjs';
import { normalizeCriteria, mergeCriteria, criteriaFromFlags, describeCriteria } from '../lib/scout/criteria.mjs';
import {
  scoutsDir, scoutPaths, scoutDirFor, readScout, writeScout, readListings, mergeListings, jobFile, writeJobFile, jobText, safeId,
  readVerdicts, cleanVerdict, readRequests, markRequest, heartbeat, ScoutError, ACTIVE, readRemoved, ensureCleanJobFile,
} from '../lib/scout/store.mjs';
import { assessPosting, compactLegit, cleanPosting, historyIndex } from '../lib/legit.mjs';
import { finalPdfs } from '../lib/scout/state.mjs';
import { openBrowser } from './preview.mjs';

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'scout', 'server.mjs');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const DEFAULT_SHORTLIST = 80;
const DEFAULT_SCREEN = 24;

export const help = `  scout start URL [--company C] [criteria]
                                 read every open role on a careers page via its job API
                                 (${ADAPTERS.map((a) => a.name).join(', ')})
                                 or a browser import; keep the roles matching the criteria, rank
                                 them against the profile → scouts/<company>/. Running it again on
                                 the same company re-scans and marks new roles.
      criteria: --criteria '{"titles":[…],"countries":[…],…}' (or @file.json), or single flags
                --titles "software engineer,full stack developer" --countries CH,DE
                --regions europe,dach --cities Zurich,London --remote only|also|exclude
                --levels junior,associate --employment full-time,internship
                --keywords "python,react|vue" --exclude "java,sales" --posted-within 14
                --notes "wishes the screener checks" --clear-criteria --any-country
  scout import SCOUT FILE [criteria]  listings collected in a browser: [{title, url, location, department?, description?}]
  scout rank SCOUT [--max N] [criteria]
                                 change the criteria and/or re-rank; shortlist of up to N roles worth screening (default ${DEFAULT_SHORTLIST})
  scout details SCOUT [--ids a,b] fetch full postings for the shortlist → jobs/<id>.md, then re-rank
  scout retry SCOUT [--wait-max 20]
                                 the site said "too many requests" earlier: wait until the time it
                                 asked for (at most N minutes), then read it again, politely
  scout batches SCOUT [--size 6] [--top ${DEFAULT_SCREEN}] [--ids a,b]
                                 split unscreened roles into job-screener batches
  scout verdicts SCOUT           validate screen/*.json (job-screener output)
  scout board SCOUT [--port P] [--no-open]
                                 the job board in your browser: fit, evidence, gaps, Generate buttons
  scout wait SCOUT [--timeout S] block until the board sends a request (or a linked preview
                                 is submitted/approved); prints what to do
  scout mark SCOUT REQ|JOB --state queued|working|review|done|failed [--app APP] [--note "…"]
  scout seed SCOUT JOB APP       put the cached posting into APP (job.md + scout.json link)
  scout show SCOUT JOB           one role: listing, pre-score, verdict, text file
  scout status SCOUT | stop SCOUT | list`;

// ------------------------------------------------------------------ helpers

export function scoutArg(arg, ws = workspaceDir()) {
  if (!arg) throw new UserError('scout folder (or company name) required');
  const p = expandHome(arg);
  if (fs.existsSync(path.join(p, 'scout.json'))) return path.resolve(p);
  for (const cand of [path.join(scoutsDir(ws), arg), scoutDirFor(ws, arg)]) if (fs.existsSync(path.join(cand, 'scout.json'))) return cand;
  throw new UserError(`no scout "${arg}" — run \`dossier scout start URL\` first (dossier scout list)`);
}

function companyFromUrl(urlString, resolved) {
  const a = adapterByName(resolved.adapter);
  if (a?.company) return a.company;
  const p = resolved.params ?? {};
  const v = p.board ?? p.company ?? p.tenant;
  if (v) return String(v).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  try {
    const parts = new URL(urlString).hostname.replace(/^www\./, '').split('.');
    const skip = new Set(['careers', 'jobs', 'career', 'job', 'apply', 'join', 'work', 'boards', 'karriere', 'emplois']);
    const name = parts.find((x) => !skip.has(x)) ?? parts[0];
    return name.charAt(0).toUpperCase() + name.slice(1);
  } catch { return 'Company'; }
}

async function pool(items, n, fn) {
  const results = [];
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; results[k] = await fn(items[k], k); }
  }));
  return results;
}

/**
 * This scan's criteria. --criteria JSON replaces what the scout had; single flags (--titles,
 * --countries, …) change only their key; --clear-criteria drops them. Old `targets`
 * (countries/roles/exclude from v0.4.0) are read as criteria.
 */
function scanCriteria(flags, scout) {
  const prev = scout?.criteria ?? (scout?.targets ? normalizeCriteria({ ...scout.targets, titles: scout.targets.roles }).criteria : null);
  if (flags['clear-criteria']) return { criteria: null, warnings: [], changed: Boolean(prev) };
  let raw;
  try { raw = criteriaFromFlags(flags, (f) => fs.readFileSync(path.resolve(expandHome(f)), 'utf8')); } catch (e) { throw new UserError(e.message); }
  if (flags['any-country']) raw = { ...(raw ?? {}), countries: [], regions: [], cities: [] };
  if (!raw) return { criteria: prev, warnings: [], changed: false };
  const { criteria, warnings } = normalizeCriteria(typeof flags.criteria === 'string' ? raw : { ...(prev ?? {}), ...raw });
  return { criteria, warnings, changed: JSON.stringify(criteria) !== JSON.stringify(prev) };
}

/** Criteria in force: remembered defaults (preferences.yaml scout:) overridden by this scan's. */
function effectiveCriteria(prefs, scout) {
  const remembered = prefs?.scout ? normalizeCriteria(prefs.scout).criteria : null;
  return mergeCriteria(remembered, scout?.criteria ?? null);
}

export function rankScout(ws, dir, { max = DEFAULT_SHORTLIST } = {}) {
  const profile = loadProfile(ws);
  const prefs = loadPreferences(ws);
  const scout = readScout(dir) ?? {};
  const criteria = effectiveCriteria(prefs, scout);
  const digest = { ...profileDigest(profile, prefs), criteria, criteria_summary: describeCriteria(criteria).map((c) => c.label) };
  writeJson(scoutPaths(dir).digest, digest);
  const all = readListings(dir).items;
  const listings = all.filter((i) => i.open !== false)
    .map((i) => ({ ...i, description: i.description ?? jobText(dir, i) }));
  const results = rankAll(listings, digest, prefs, criteria);
  const verdicts = readVerdicts(dir);
  const byId = new Map(results.map((r) => [r.id, r]));
  // Shortlist: worth screening, best first. Roles screened earlier stay on the board while
  // they still pass the criteria.
  const shortlist = results.filter(worthScreening).slice(0, max).map((r) => r.id);
  for (const id of verdicts.keys()) if (!shortlist.includes(id) && byId.has(id) && (!criteria || byId.get(id).criteria?.ok)) shortlist.push(id);
  const matching = criteria ? results.filter((r) => r.criteria?.ok).length : null;
  // Roles that miss exactly one criterion: what to suggest relaxing when few or none match.
  const near = criteria ? results.filter((r) => r.criteria && !r.criteria.ok && r.criteria.missed.length === 1 && r.parts.role > 5).slice(0, 6) : [];
  const L0 = new Map(listings.map((l) => [l.id, l]));
  const near_misses = near.map((r) => ({ id: r.id, title: L0.get(r.id)?.title, location: L0.get(r.id)?.location?.text, missed: r.criteria.missed[0] }));
  const data = { ranked_at: new Date().toISOString(), experience_years: digest.experience_years, studying: digest.studying, home_country: digest.home_country,
    criteria, matching, near_misses, shortlist, results };
  writeJson(scoutPaths(dir).rank, data);
  // Ghost / scam / hard-gate signals for every role the board shows (cheap: the text we have).
  const onBoard = new Set([...shortlist, ...verdicts.keys(), ...readRequests(dir).items.map((r) => r.job_id).filter(Boolean)]);
  const legit = {};
  const history = { items: all, scans: scout.scans ?? [], ...historyIndex(all) };
  for (const l of listings) {
    if (!onBoard.has(l.id)) continue;
    let text = l.description ?? '';
    let removed = [];
    if (fs.existsSync(jobFile(dir, l.id))) { ensureCleanJobFile(dir, l.id); text = jobText(dir, l) ?? ''; removed = readRemoved(dir, l.id); } else if (text) ({ text, removed } = cleanPosting(text));
    legit[l.id] = compactLegit(assessPosting({ text, listing: l, history, profile, prefs, company: scout.company, removed }));
  }
  writeJson(scoutPaths(dir).legit, { checked_at: new Date().toISOString(), note: 'risk signals, not verdicts', legit });
  return { data, digest, legit };
}

/** The careers page has a public job API dossier can read without a browser. */
export const canRescan = (scout) => Boolean(scout?.adapter && scout.adapter !== 'browser' && adapterByName(scout.adapter));

/**
 * Re-read a scout's careers page through its job API with the criteria it remembers, merge
 * (new / closed roles), record the scan and re-rank. What `scout start` does on a known company
 * and what `watch run` does on a schedule.
 */
export async function rescan(ws, dir, { fetchImpl = fetch, max = DEFAULT_SHORTLIST, ctxExtra = {} } = {}) {
  const scout = readScout(dir);
  if (!scout) throw new UserError(`no scout at ${dir}`);
  if (!canRescan(scout)) throw new UserError(`${scout.company ?? path.basename(dir)}: this careers page has no public job API dossier can read, so it can only be re-scanned with a browser in a session`);
  const adapter = adapterByName(scout.adapter);
  // Sites that page slowly (Workday: 20 a page) are searched per wanted title instead of read whole.
  const searches = adapter.searchable && scout.criteria?.titles?.length ? scout.criteria.titles : null;
  let listings;
  let blocked = null;
  try { listings = await adapter.list(scout.params, { fetch: fetchImpl, searches, ...ctxExtra }); } catch (e) {
    if (!(e instanceof BlockedError)) {
      writeScout(dir, { ...scout, last_error: e.message, last_error_at: new Date().toISOString() });
      throw new UserError(`${adapter.label}: ${e.message}`);
    }
    // The site said stop. Keep what it gave before that and remember when to come back.
    blocked = { ...e.toJSON(), read_so_far: e.partial?.length ?? 0 };
    if (!e.partial?.length) {
      writeScout(dir, { ...scout, blocked, last_error: e.message, last_error_at: blocked.at });
      return { scout: { ...scout, blocked }, adapter, merged: null, data: null, searches, blocked };
    }
    listings = e.partial;
  }
  const merged = mergeListings(dir, listings, { partial: Boolean(searches) || Boolean(blocked) });
  const { last_error: _e, last_error_at: _a, blocked: _b, ...rest } = scout;
  if (blocked) Object.assign(rest, { blocked, last_error: `${blocked.host}: stopped after ${blocked.read_so_far} roles`, last_error_at: blocked.at });
  rest.scans = [...(scout.scans ?? []), { at: new Date().toISOString(), total: merged.total, new: merged.new, closed: merged.closed, ...(searches ? { searched: searches } : {}), ...(blocked ? { incomplete: true } : {}) }].slice(-30);
  writeScout(dir, rest);
  const { data } = rankScout(ws, dir, { max });
  return { scout: rest, adapter, merged, data, searches, blocked };
}

/** What the user is told, and what happens next, when a careers site refuses dossier. */
export function blockedAdvice(blocked, { company, dir, url }) {
  const when = blocked.retry_at;
  const common = { kind: blocked.kind, host: blocked.host, status: blocked.status, retry_at: when, read_so_far: blocked.read_so_far ?? 0 };
  if (blocked.kind === 'bot_check') {
    return { ...common,
      message: `${company}'s careers site (${blocked.host}) answered with an anti-robot check ("Just a moment…"). dossier does not try to get past such checks, and a browser would meet the same one.`,
      next: `Tell the user plainly, in their language. Do NOT open the site in a browser to get around it. Offer: (1) retry later — \`dossier scout retry "${dir}"\` (the check often clears after a while; the SessionStart notice reminds them after ${when}); (2) they open ${url} themselves, and paste a posting's text or its link for a single application (apply skill).` };
  }
  return { ...common,
    message: `${company}'s careers site (${blocked.host}) asked dossier to slow down (HTTP ${blocked.status}) and kept refusing after waiting. ${common.read_so_far ? `${common.read_so_far} roles were read and saved before that; the rest come on the retry.` : 'Nothing was read yet.'}`,
    next: `Tell the user plainly, in their language, that this is the site's limit, not an error on their side. Do NOT switch to a browser to get around it. dossier retries by itself: run \`dossier scout retry "${dir}"\` in the background now (it waits until ${when}, then reads politely), and the SessionStart notice reminds them if the session ends first.` };
}

async function fetchDetails(dir, ids, { ctx = { fetch } } = {}) {
  const scout = readScout(dir);
  const adapter = adapterByName(scout.adapter);
  const L = readListings(dir);
  const byId = new Map(L.items.map((i) => [i.id, i]));
  const fetched = [];
  const failed = [];
  const needsBrowser = [];
  const deferred = [];
  let blocked = null;
  let changed = false;
  await pool(ids, 4, async (id) => {
    if (blocked) return deferred.push(id); // the site said stop: don't keep knocking
    const item = byId.get(id);
    if (!item) return failed.push({ id, error: 'unknown id' });
    if (fs.existsSync(jobFile(dir, id))) return undefined;
    if (item.description && item.description.length > 80) { writeJobFile(dir, item, item.description, { method: 'api' }); fetched.push(id); return undefined; }
    if (!adapter?.detail) { needsBrowser.push({ id, url: item.url, file: jobFile(dir, id) }); return undefined; }
    try {
      const d = await adapter.detail(scout.params, item, ctx);
      if (!d?.text || d.text.length < 80) throw new Error('empty posting');
      if (d.apply_url && !item.apply_url) { item.apply_url = d.apply_url; changed = true; }
      if (d.location) { item.location = { ...item.location, ...d.location }; changed = true; }
      if (d.open === false) { item.open = false; changed = true; }
      writeJobFile(dir, item, d.text, { method: 'api' });
      fetched.push(id);
    } catch (e) {
      if (e instanceof BlockedError) { blocked ??= e.toJSON(); deferred.push(id); } else failed.push({ id, url: item.url, error: e.message });
    }
    return undefined;
  });
  if (changed) writeJson(scoutPaths(dir).listings, L);
  if (blocked) writeScout(dir, { ...readScout(dir), blocked: { ...blocked, details_left: deferred.length } });
  return { fetched, failed, needs_browser: needsBrowser, ...(blocked ? { blocked, deferred } : {}) };
}

async function boardSession(dir) {
  const s = readJsonIf(scoutPaths(dir).session);
  if (!s || s.stopped_at || !pidAlive(s.pid)) return null;
  try {
    const r = await fetch(`http://127.0.0.1:${s.port}/api/ping?t=${encodeURIComponent(s.token)}`, { signal: AbortSignal.timeout(1500) });
    const p = r.ok ? await r.json() : null;
    return p && path.resolve(p.scout) === path.resolve(dir) && p.pid === s.pid ? s : null;
  } catch { return null; }
}

function previewEvent(req) {
  if (!req.app || req.state !== 'review' || !fs.existsSync(req.app)) return null;
  const f = readFeedback(req.app);
  if (f.state === 'submitted') return { event: 'preview', state: 'submitted', request: req.id, job_id: req.job_id, app: req.app, round: f.round, items: f.items };
  if (f.state === 'approved' && !approvalIsStale(req.app, f)) return { event: 'preview', state: 'approved', request: req.id, job_id: req.job_id, app: req.app, round: f.round };
  return null;
}

function seedApp(ws, dir, jobId, app) {
  const id = safeId(jobId);
  const item = readListings(dir).items.find((i) => i.id === id);
  if (!item) throw new UserError(`unknown job ${id}`);
  const f = jobFile(dir, id);
  if (!fs.existsSync(f)) throw new UserError(`no posting text for ${id} yet — run \`dossier scout details SCOUT --ids ${id}\``);
  fs.copyFileSync(f, path.join(app, 'job.md'));
  const scout = readScout(dir);
  const v = readVerdicts(dir).get(id) ?? null;
  writeJson(path.join(app, 'scout.json'), { scout: dir, job_id: id, company: scout.company, url: item.url, apply_url: item.apply_url ?? null,
    title: item.title, location: item.location, seeded_at: new Date().toISOString(), verdict: v });
  return { job_md: path.join(app, 'job.md'), url: item.url, apply_url: item.apply_url ?? null, title: item.title, company: scout.company,
    location: item.location?.text ?? null, cover_letter_hint: v?.cover_letter ?? null, gaps: v?.gaps ?? [] };
}

/**
 * `scout start`: read a careers page (or re-scan a known one) and rank it. Returns what the
 * command prints; `needs_browser: true` when the site has no public job API.
 */
export async function startScout(url, flags = {}, { fetchImpl = fetch } = {}) {
  if (!url || !/^https?:\/\//i.test(url)) throw new UserError('give the careers page URL (https://…)');
  const ws = workspaceDir();
  const resolved = await resolveAdapter(url, { fetch: fetchImpl });
  const company = clean(typeof flags.company === 'string' ? flags.company : companyFromUrl(url, resolved), 80);
  const dir = scoutDirFor(ws, company);
  fs.mkdirSync(dir, { recursive: true });
  const prev = readScout(dir);
  const { criteria, warnings } = scanCriteria(flags, prev);
  const scout = { company, url, adapter: resolved.adapter, params: resolved.params, via: resolved.via, ...(resolved.found ? { board_url: resolved.found } : {}),
    criteria, created_at: prev?.created_at ?? new Date().toISOString(), scans: prev?.scans ?? [] };
  writeScout(dir, resolved.blocked ? { ...scout, blocked: resolved.blocked } : scout);
  if (resolved.blocked) {
    return { scout: dir, company, adapter: 'browser', blocked: blockedAdvice(resolved.blocked, { company, dir, url }), criteria: describeCriteria(criteria).map((c) => c.label), criteria_warnings: warnings };
  }
  if (resolved.adapter === 'browser') {
    return { scout: dir, company, adapter: 'browser', needs_browser: true, criteria: describeCriteria(criteria).map((c) => c.label), criteria_warnings: warnings,
      next: `No public job API found. Collect the listings in a browser and run: dossier scout import "${dir}" listings.json` };
  }
  const adapter = adapterByName(resolved.adapter);
  let merged;
  let data;
  let blocked;
  try { ({ merged, data, blocked } = await rescan(ws, dir, { fetchImpl, max: Number(flags.max ?? DEFAULT_SHORTLIST) })); } catch (e) {
    if (e instanceof UserError) throw new UserError(`${e.message} — fall back to the browser (scout import)`);
    throw e;
  }
  const advice = blocked ? { blocked: blockedAdvice(blocked, { company, dir, url }) } : {};
  if (!merged) return { scout: dir, company, adapter: resolved.adapter, adapter_label: adapter.label, ...advice, criteria: describeCriteria(criteria).map((c) => c.label), criteria_warnings: warnings };
  const L = new Map(readListings(dir).items.map((i) => [i.id, i]));
  return { scout: dir, company, adapter: resolved.adapter, adapter_label: adapter.label, ...advice, total: merged.total, new: merged.new, closed: merged.closed,
    first_scan: merged.first_scan, criteria: describeCriteria(data.criteria).map((c) => c.label), criteria_warnings: warnings,
    ...(data.criteria ? { matching_criteria: data.matching } : {}), shortlist: data.shortlist.length, experience_years: data.experience_years,
    top: data.results.filter((r) => data.shortlist.includes(r.id)).slice(0, 8).map((r) => ({ id: r.id, score: r.score, title: L.get(r.id)?.title, location: L.get(r.id)?.location?.text })),
    ...(data.criteria && data.shortlist.length < 5 && data.near_misses.length ? { near_misses: data.near_misses } : {}),
    ...(data.criteria && !data.shortlist.length ? { hint: 'nothing passes the criteria — loosen them (scout rank SCOUT --titles … / --any-country) or check criteria_warnings' } : {}) };
}

/**
 * `scout retry`: a site said "too many requests" (or showed an anti-robot check) earlier. Wait
 * until the time it asked for — when that is at most `waitMax` minutes away — then read the
 * listing again (politely) and fetch the postings still missing from the shortlist.
 */
export async function retryScout(dir, { waitMax = 20, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  const ws = workspaceDir();
  const scout = readScout(dir);
  if (!scout) throw new UserError(`no scout at ${dir}`);
  const company = scout.company ?? path.basename(dir);
  if (!scout.blocked) return { scout: dir, company, retried: false, note: 'nothing to retry: the last read of this site went through' };
  const waitMs = Date.parse(scout.blocked.retry_at ?? 0) - now();
  if (waitMs > waitMax * 60000) {
    return { scout: dir, company, retried: false, retry_at: scout.blocked.retry_at,
      note: `the site asked dossier to wait until ${scout.blocked.retry_at}; the SessionStart notice will remind the user then (or run \`dossier scout retry\` again later)` };
  }
  if (waitMs > 0) await sleep(waitMs);
  if (!canRescan(scout)) {
    // Blocked while finding the board: try to recognise it again.
    const resolved = await resolveAdapter(scout.url, { fetch: fetchImpl });
    if (resolved.blocked) { writeScout(dir, { ...scout, blocked: resolved.blocked }); return { scout: dir, company, retried: true, blocked: blockedAdvice(resolved.blocked, { company, dir, url: scout.url }) }; }
    const { blocked: _b, ...rest } = scout;
    writeScout(dir, { ...rest, adapter: resolved.adapter, params: resolved.params, via: resolved.via, ...(resolved.found ? { board_url: resolved.found } : {}) });
    if (resolved.adapter === 'browser') return { scout: dir, company, retried: true, needs_browser: true, next: `No public job API found. Collect the listings in a browser and run: dossier scout import "${dir}" listings.json` };
  }
  const { merged, data, blocked } = await rescan(ws, dir, { fetchImpl, ctxExtra: { sleep } });
  if (blocked) return { scout: dir, company, retried: true, ...(merged ? { total: merged.total, new: merged.new } : {}), blocked: blockedAdvice(blocked, { company, dir, url: scout.url }) };
  const missing = data.shortlist.filter((id) => !fs.existsSync(jobFile(dir, id)));
  const r = missing.length ? await fetchDetails(dir, missing, { ctx: { fetch: fetchImpl, sleep } }) : { fetched: [], failed: [] };
  if (!r.blocked) { const { blocked: _b, ...rest } = readScout(dir); writeScout(dir, rest); }
  if (r.fetched.length) rankScout(ws, dir);
  return { scout: dir, company, retried: true, total: merged.total, new: merged.new, shortlist: data.shortlist.length, fetched: r.fetched.length, failed: r.failed.length,
    ...(r.blocked ? { blocked: blockedAdvice(r.blocked, { company, dir, url: scout.url }), deferred: r.deferred.length } : {}),
    next: r.blocked ? null : 'Read again. Continue the scout skill from §2 (board) / §3 (screen the new postings).' };
}

// ------------------------------------------------------------------ commands

const subs = {
  async start(args) {
    const { flags, pos } = parseFlags(args);
    out(await startScout(pos[0], flags));
  },

  async import(args) {
    const { flags, pos } = parseFlags(args);
    const ws = workspaceDir();
    const dir = scoutArg(pos[0], ws);
    if (!pos[1]) throw new UserError('give the listings JSON file');
    const raw = readJson(path.resolve(expandHome(pos[1])));
    const list = Array.isArray(raw) ? raw : raw.items ?? raw.jobs ?? [];
    // A URL slug is cut at 40 chars, so URLs sharing a long prefix (".../careers/job/<n>") collide.
    // Colliding ones fall back to the URL's tail; unique ones keep the short slug used before.
    const urlOf = (j) => String(j.url).replace(/^https?:\/\//, '');
    const shortSlug = (j) => slugify(urlOf(j));
    const slugCount = new Map();
    for (const j of list) if (j?.title && j?.url && j.id == null) slugCount.set(shortSlug(j), (slugCount.get(shortSlug(j)) ?? 0) + 1);
    const urlId = (j) => {
      const s = shortSlug(j);
      if (slugCount.get(s) === 1) return s;
      return urlOf(j).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(-80);
    };
    const items = list.filter((j) => j?.title && j?.url).map((j) => ({
      id: safeId(j.id ?? urlId(j)),
      title: clean(j.title), url: String(j.url), apply_url: j.apply_url ?? null,
      location: { text: clean(typeof j.location === 'string' ? j.location : j.location?.text ?? ''), city: j.location?.city ?? null,
        country: countryCode(j.location?.country ?? j.country ?? (typeof j.location === 'string' ? j.location : j.location?.text)) },
      department: clean(j.department ?? ''), seniority: j.seniority ?? null, employment: j.employment ?? null, posted_at: j.posted_at ?? null,
      description: j.description ? String(j.description) : null,
    }));
    if (!items.length) throw new UserError('no listings with a title and url in that file');
    const merged = mergeListings(dir, items);
    const scout = readScout(dir);
    const sc = scanCriteria(flags, scout);
    scout.criteria = sc.criteria;
    scout.scans = [...(scout.scans ?? []), { at: new Date().toISOString(), total: merged.total, new: merged.new, closed: merged.closed, method: 'browser' }].slice(-30);
    writeScout(dir, scout);
    const { data } = rankScout(ws, dir, { max: Number(flags.max ?? DEFAULT_SHORTLIST) });
    out({ scout: dir, imported: items.length, ...merged, criteria: describeCriteria(data.criteria).map((c) => c.label), criteria_warnings: sc.warnings,
      ...(data.criteria ? { matching_criteria: data.matching } : {}), shortlist: data.shortlist.length });
  },

  rank(args) {
    const { flags, pos } = parseFlags(args);
    const ws = workspaceDir();
    const dir = scoutArg(pos[0], ws);
    const sc = readScout(dir);
    const { criteria, warnings, changed } = scanCriteria(flags, sc);
    if (changed || sc.targets) { const { targets, ...rest } = sc; writeScout(dir, { ...rest, criteria }); }
    const { data } = rankScout(ws, dir, { max: Number(flags.max ?? DEFAULT_SHORTLIST) });
    const L = new Map(readListings(dir).items.map((i) => [i.id, i]));
    const unscreened = data.shortlist.filter((id) => !readVerdicts(dir).has(id)).length;
    out({ criteria: describeCriteria(data.criteria).map((c) => c.label), criteria_warnings: warnings, ...(data.criteria ? { matching_criteria: data.matching } : {}),
      shortlist: data.shortlist.length, unscreened, ...(data.criteria ? { near_misses: data.near_misses } : {}), experience_years: data.experience_years, studying: data.studying,
      top: data.results.filter((r) => data.shortlist.includes(r.id)).slice(0, 15).map((r) => ({ id: r.id, score: r.score, parts: r.parts, title: L.get(r.id)?.title, flags: r.flags })) });
  },

  async details(args) {
    const { flags, pos } = parseFlags(args);
    const ws = workspaceDir();
    const dir = scoutArg(pos[0], ws);
    const rank = readJsonIf(scoutPaths(dir).rank) ?? rankScout(ws, dir).data;
    const ids = typeof flags.ids === 'string' ? flags.ids.split(',').map((s) => safeId(s.trim())).filter(Boolean)
      : rank.shortlist.slice(0, Number(flags.top ?? rank.shortlist.length));
    const r = await fetchDetails(dir, ids);
    const { data } = rankScout(ws, dir, { max: Math.max(DEFAULT_SHORTLIST, rank.shortlist.length) });
    const sc = readScout(dir);
    out({ requested: ids.length, fetched: r.fetched.length, failed: r.failed, needs_browser: r.needs_browser, shortlist: data.shortlist.length,
      ...(r.blocked ? { blocked: blockedAdvice(r.blocked, { company: sc.company, dir, url: sc.url }), deferred: r.deferred.length } : {}),
      ...(r.needs_browser.length ? { next: 'Fetch these postings in a browser and save each as the given file (first lines: Source/Method/Fetched/Title, blank line, then the text).' } : {}) });
  },

  async retry(args) {
    const { flags, pos } = parseFlags(args);
    out(await retryScout(scoutArg(pos[0], workspaceDir()), { waitMax: Number(flags['wait-max'] ?? 20) }));
  },

  batches(args) {
    const { flags, pos } = parseFlags(args);
    const ws = workspaceDir();
    const dir = scoutArg(pos[0], ws);
    const P = scoutPaths(dir);
    const rank = readJsonIf(P.rank) ?? rankScout(ws, dir).data;
    const verdicts = readVerdicts(dir);
    const size = Math.max(1, Math.min(12, Number(flags.size ?? 6)));
    // With criteria the shortlist is already what the user asked for: screen it all (up to 40).
    const top = Number(flags.top ?? (rank.criteria ? 40 : DEFAULT_SCREEN));
    let ids = typeof flags.ids === 'string' ? flags.ids.split(',').map((s) => safeId(s.trim())) : rank.shortlist.filter((id) => !verdicts.has(id)).slice(0, top);
    const missing = ids.filter((id) => !fs.existsSync(jobFile(dir, id)));
    ids = ids.filter((id) => fs.existsSync(jobFile(dir, id)));
    // Postings saved from a browser by hand are cleaned (hidden text, AI-aimed lines) before any agent reads them.
    if (ids.some((id) => ensureCleanJobFile(dir, id))) rankScout(ws, dir, { max: Math.max(DEFAULT_SHORTLIST, rank.shortlist.length) });
    fs.mkdirSync(P.screen, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
    const batches = [];
    for (let i = 0; i < ids.length; i += size) {
      const chunk = ids.slice(i, i + size);
      batches.push({ n: batches.length + 1, ids: chunk, inputs: chunk.map((id) => jobFile(dir, id)), output: path.join(P.screen, `${stamp}-${batches.length + 1}.json`) });
    }
    out({ digest: P.digest, legit: P.legit, profile: path.join(ws, 'profile', 'profile.yaml'), criteria: describeCriteria(rank.criteria).map((c) => c.label), batches, skipped_no_text: missing,
      ...(missing.length ? { next: `run \`dossier scout details "${dir}" --ids ${missing.join(',')}\` first` } : {}) });
  },

  verdicts(args) {
    const dir = scoutArg(parseFlags(args).pos[0]);
    const d = scoutPaths(dir).screen;
    const errors = [];
    let n = 0;
    if (fs.existsSync(d)) {
      for (const f of fs.readdirSync(d).filter((x) => x.endsWith('.json'))) {
        let data;
        try { data = readJson(path.join(d, f)); } catch (e) { errors.push(`${f}: not valid JSON (${e.message})`); continue; }
        for (const v of data.jobs ?? []) { try { cleanVerdict(v); n++; } catch (e) { errors.push(`${f}: ${e.message}`); } }
      }
    }
    const all = readVerdicts(dir);
    const by = { strong: 0, good: 0, stretch: 0, no: 0 };
    for (const v of all.values()) by[v.fit] += 1;
    out({ ok: errors.length === 0, verdicts: all.size, valid_entries: n, by_fit: by, errors });
    if (errors.length) process.exitCode = 1;
  },

  async board(args) {
    const { flags, pos } = parseFlags(args);
    const ws = workspaceDir();
    const dir = scoutArg(pos[0], ws);
    const P = scoutPaths(dir);
    const noOpen = Boolean(flags['no-open']);
    const live = await boardSession(dir);
    if (live) return out({ url: live.url, reused: true, opened: noOpen ? false : openBrowser(live.url), pid: live.pid });
    fs.mkdirSync(P.board, { recursive: true });
    const log = path.join(P.board, 'server.log');
    const fd = fs.openSync(log, 'a');
    const a2 = [SERVER, ws, dir];
    if (flags.port) a2.push('--port', String(Number(flags.port)));
    const child = spawn(process.execPath, a2, { detached: true, stdio: ['ignore', fd, fd], env: process.env });
    child.unref();
    fs.closeSync(fd);
    const deadline = Date.now() + 15000;
    let s = null;
    while (Date.now() < deadline) {
      await wait(150);
      const cur = readJsonIf(P.session);
      if (cur?.pid === child.pid && !cur.stopped_at && await boardSession(dir)) { s = cur; break; }
      if (child.exitCode !== null || !pidAlive(child.pid)) break;
    }
    if (!s) {
      const tail = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').slice(-5).join('\n') : '';
      throw new UserError(`board server did not start${tail ? `:\n${tail}` : ''}`);
    }
    out({ url: s.url, reused: false, opened: noOpen ? false : openBrowser(s.url), pid: s.pid, log });
  },

  async wait(args) {
    const { flags, pos } = parseFlags(args);
    const dir = scoutArg(pos[0]);
    const timeout = Number(flags.timeout ?? 0) * 1000;
    const t0 = Date.now();
    let lastAlive = Date.now();
    let beat = 0;
    for (;;) {
      if (Date.now() - beat > 4000) { heartbeat(dir); beat = Date.now(); }
      const r = readRequests(dir);
      const queued = r.items.filter((x) => x.state === 'queued');
      if (queued.length) {
        return out({ event: 'requests', requests: queued.map((q) => ({ id: q.id, kind: q.kind ?? 'generate', job_id: q.job_id ?? null, job_ids: q.job_ids ?? null, title: q.title ?? null, letter: q.letter ?? null, note: q.note ?? null, text: q.text ?? null })),
          in_progress: r.items.filter((x) => x.state === 'working' || x.state === 'review').map((x) => ({ id: x.id, job_id: x.job_id, state: x.state, app: x.app })) });
      }
      for (const req of r.items) { const ev = previewEvent(req); if (ev) return out(ev); }
      if (timeout && Date.now() - t0 >= timeout) return out({ event: 'timeout' });
      const s = readJsonIf(scoutPaths(dir).session);
      if (s && !s.stopped_at && pidAlive(s.pid)) lastAlive = Date.now();
      else if (Date.now() - lastAlive > 3000 && !r.items.some((x) => x.state === 'review')) return out({ event: 'stopped', note: 'the board is not running (dossier scout board SCOUT to reopen it)' });
      await wait(700);
    }
  },

  mark(args) {
    const { flags, pos } = parseFlags(args);
    const dir = scoutArg(pos[0]);
    if (!pos[1] || typeof flags.state !== 'string') throw new UserError('usage: scout mark SCOUT REQ|JOB --state STATE [--app APP] [--note "…"]');
    const app = typeof flags.app === 'string' ? appDir(flags.app) : undefined;
    const extra = {};
    const target = app ?? readRequests(dir).items.find((x) => x.id === pos[1] || x.job_id === pos[1])?.app;
    if (target && flags.state === 'review') {
      const s = readPreviewSession(target);
      extra.preview_url = s && !s.stopped_at && pidAlive(s.pid) ? s.url : null;
    }
    if (target && flags.state === 'done') extra.pdfs = finalPdfs(target);
    try {
      const req = markRequest(dir, pos[1], { state: flags.state, ...(app ? { app } : {}), ...(typeof flags.note === 'string' ? { note: flags.note } : {}), ...extra });
      out({ id: req.id, job_id: req.job_id ?? null, state: req.state, app: req.app ?? null, ...(extra.preview_url !== undefined ? { preview_url: extra.preview_url } : {}) });
    } catch (e) { if (e instanceof ScoutError) throw new UserError(e.message); throw e; }
  },

  seed(args) {
    const { pos } = parseFlags(args);
    const ws = workspaceDir();
    const dir = scoutArg(pos[0], ws);
    if (!pos[1] || !pos[2]) throw new UserError('usage: scout seed SCOUT JOB APP');
    out(seedApp(ws, dir, pos[1], appDir(pos[2])));
  },

  show(args) {
    const { pos } = parseFlags(args);
    const dir = scoutArg(pos[0]);
    const id = safeId(pos[1] ?? '');
    const item = readListings(dir).items.find((i) => i.id === id);
    if (!item) throw new UserError(`unknown job ${id}`);
    const pre = (readJsonIf(scoutPaths(dir).rank)?.results ?? []).find((r) => r.id === id) ?? null;
    out({ listing: { ...item, description: item.description ? `${item.description.slice(0, 400)}…` : null }, pre, verdict: readVerdicts(dir).get(id) ?? null,
      legit: readJsonIf(scoutPaths(dir).legit)?.legit?.[id] ?? null,
      text_file: fs.existsSync(jobFile(dir, id)) ? jobFile(dir, id) : null });
  },

  async status(args) {
    const dir = scoutArg(parseFlags(args).pos[0]);
    const scout = readScout(dir);
    const L = readListings(dir);
    const v = readVerdicts(dir);
    const r = readRequests(dir);
    const live = await boardSession(dir);
    const by = { strong: 0, good: 0, stretch: 0, no: 0 };
    for (const x of v.values()) by[x.fit] += 1;
    const reqs = {};
    for (const x of r.items) reqs[x.state] = (reqs[x.state] ?? 0) + 1;
    out({ scout: dir, company: scout.company, adapter: scout.adapter, fetched_at: L.fetched_at, open: L.total_open, new: (L.new_ids ?? []).length,
      shortlist: (readJsonIf(scoutPaths(dir).rank)?.shortlist ?? []).length, screened: v.size, by_fit: by, requests: reqs,
      board: live ? { url: live.url, pid: live.pid } : null });
  },

  async stop(args) {
    const dir = scoutArg(parseFlags(args).pos[0]);
    const P = scoutPaths(dir);
    const s = readJsonIf(P.session);
    if (!s) return out({ stopped: false, note: 'no board session' });
    const live = await boardSession(dir);
    if (live) {
      try { process.kill(s.pid, 'SIGTERM'); } catch { /* gone */ }
      for (let i = 0; i < 30 && pidAlive(s.pid); i++) await wait(100);
    }
    const now = readJsonIf(P.session) ?? s;
    if (!now.stopped_at) writeJson(P.session, { ...now, stopped_at: new Date().toISOString(), stop_reason: 'stop' });
    out({ stopped: true, was_running: Boolean(live) });
  },

  list() {
    const ws = workspaceDir();
    const base = scoutsDir(ws);
    const rows = fs.existsSync(base) ? fs.readdirSync(base).map((n) => path.join(base, n)).filter((d) => fs.existsSync(path.join(d, 'scout.json'))).map((d) => {
      const s = readScout(d);
      const L = readListings(d);
      return { scout: d, company: s.company, url: s.url, adapter: s.adapter, fetched_at: L.fetched_at, open: L.total_open ?? null, screened: readVerdicts(d).size };
    }) : [];
    out({ scouts: rows });
  },
};

export const commands = {
  async scout(args) {
    const [sub, ...rest] = args;
    if (!sub || !subs[sub]) throw new UserError(`scout ${Object.keys(subs).join(' | ')} (dossier help)`);
    try { return await subs[sub](rest); } catch (e) {
      if (e instanceof ScoutError) throw new UserError(e.message);
      throw e;
    }
  },
};

// Exposed for tests.
export const _internal = { rankScout, fetchDetails, seedApp, companyFromUrl, previewEvent, today, ACTIVE };
export { fetchDetails };
