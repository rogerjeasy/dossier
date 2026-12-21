// Board state: listings + pre-scores + verdicts + requests + existing applications, in the
// shape the board page renders. Pure read; the server caches it by file mtimes.
import fs from 'node:fs';
import path from 'node:path';
import { readJsonIf } from '../util.mjs';
import { readStatus } from '../ledger.mjs';
import { readSession as readPreviewSession, readFeedback, pidAlive } from '../preview/store.mjs';
import { scoutPaths, readScout, readListings, readVerdicts, readRequests, listenerAlive, jobText, ACTIVE } from './store.mjs';
import { adapterByName } from './adapters.mjs';
import { describeCriteria } from './criteria.mjs';
import { ageDays } from '../legit.mjs';
import { loadConnections, warmPaths } from '../warm.mjs';
import { connectionsAt, findConnectionsCsv } from '../linkedin.mjs';
import { parseSalary, formatSalary } from '../salary.mjs';

const FIT_ORDER = { strong: 0, good: 1, stretch: 2, no: 3 };
const MAX_DESC = 16000;

/** Applications already made from this scout (APP/scout.json) or for the same posting URL. */
export function linkedApplications(ws, dir) {
  const base = path.join(ws, 'applications');
  const byJob = new Map();
  const byUrl = new Map();
  if (!fs.existsSync(base)) return { byJob, byUrl };
  for (const name of fs.readdirSync(base)) {
    const app = path.join(base, name);
    try { if (!fs.statSync(app).isDirectory()) continue; } catch { continue; }
    const link = readJsonIf(path.join(app, 'scout.json'));
    const job = readJsonIf(path.join(app, 'job.json'));
    const info = { app, name, stage: readStatus(app).stage, company: job?.company ?? null, role: job?.role ?? null };
    if (link?.scout && path.resolve(link.scout) === path.resolve(dir) && link.job_id) byJob.set(link.job_id, info);
    if (job?.source?.url) byUrl.set(String(job.source.url).replace(/[?#].*$/, '').replace(/\/$/, ''), info);
  }
  return { byJob, byUrl };
}

/** Final PDFs of an application (the clean file names `dossier finalize` writes). */
export function finalPdfs(app) {
  if (!app || !fs.existsSync(app)) return {};
  const files = fs.readdirSync(app).filter((f) => f.endsWith('.pdf'));
  const cv = files.find((f) => /_CV_/.test(f));
  const letter = files.find((f) => /_CoverLetter_/.test(f));
  return { ...(cv ? { cv: path.join(app, cv) } : {}), ...(letter ? { letter: path.join(app, letter) } : {}) };
}

function previewInfo(app) {
  if (!app || !fs.existsSync(app)) return null;
  const s = readPreviewSession(app);
  const live = Boolean(s && !s.stopped_at && pidAlive(s.pid));
  if (!s && !fs.existsSync(path.join(app, 'preview', 'feedback.json'))) return null;
  const f = readFeedback(app);
  return { url: live ? s.url : null, running: live, state: f.state, round: f.round };
}

export function buildBoardState(ws, dir, { now = Date.now() } = {}) {
  const P = scoutPaths(dir);
  const scout = readScout(dir) ?? {};
  const listings = readListings(dir);
  const rank = readJsonIf(P.rank) ?? { results: [] };
  const pre = new Map((rank.results ?? []).map((r) => [r.id, r]));
  const legit = readJsonIf(P.legit)?.legit ?? {};
  const verdicts = readVerdicts(dir);
  const req = readRequests(dir);
  const hidden = new Set(req.hidden);
  const { byJob, byUrl } = linkedApplications(ws, dir);
  const newIds = new Set(listings.new_ids ?? []);
  // Warm paths: the user's connections at this company (LinkedIn export), ranked per role.
  const conns = loadConnections(ws, { now });
  const company = scout.company ?? path.basename(dir);
  const atCompany = conns ? connectionsAt(conns.connections, company) : [];
  const companyWarm = conns ? warmPaths(atCompany, company, { limit: 0 }) : null;
  const latestRef = new Map();
  for (const r of req.items) if (r.kind === 'referral') latestRef.set(r.job_id, r);

  const latestReq = new Map();
  for (const r of req.items) if (!r.kind || r.kind === 'generate') latestReq.set(r.job_id, r);
  const critReq = [...req.items].reverse().find((r) => r.kind === 'criteria' && (ACTIVE.has(r.state) || (r.state === 'done' && now - Date.parse(r.history.at(-1)?.at ?? 0) < 60000))) ?? null;
  const screenReq = [...req.items].reverse().find((r) => r.kind === 'screen' && ACTIVE.has(r.state)) ?? null;

  const jobs = [];
  const shortlistIds = new Set(rank.shortlist ?? []);
  for (const item of listings.items) {
    const v = verdicts.get(item.id) ?? null;
    const p = pre.get(item.id) ?? null;
    // On the board: the shortlist (screened or waiting). Without criteria, every screened
    // role too; with criteria, a screened role that no longer passes them leaves the board —
    // unless a CV was already made for it.
    const hasReq = latestReq.has(item.id) && latestReq.get(item.id).state !== 'cancelled';
    if (!shortlistIds.has(item.id) && !hasReq && (rank.criteria || !v)) continue;
    const r = latestReq.get(item.id) ?? null;
    const appInfo = (r?.app && { app: r.app, stage: readStatus(r.app).stage }) || byJob.get(item.id)
      || byUrl.get(String(item.url ?? '').replace(/[?#].*$/, '').replace(/\/$/, '')) || null;
    const desc = v ? jobText(dir, item) : null;
    const w = atCompany.length ? warmPaths(atCompany, company, { role: item.title, department: item.department ?? '', limit: 4 }) : null;
    const ref = latestRef.get(item.id) ?? null;
    const age = ageDays(item, now);
    jobs.push({
      id: item.id,
      title: item.title,
      url: item.url,
      apply_url: item.apply_url ?? null,
      location: item.location ?? null,
      department: item.department || null,
      seniority: item.seniority ?? null,
      employment: item.employment ?? null,
      posted_at: item.posted_at ?? null,
      first_seen: item.first_seen ?? null,
      // Freshness: days since posted (or since dossier first saw it, when the site gives no date).
      age_days: age.days,
      age_from: age.from,
      legit: legit[item.id] ?? null,
      is_new: newIds.has(item.id),
      open: item.open !== false,
      hidden: hidden.has(item.id),
      pre: p ? { score: p.score, family: p.family, level: p.level, years_min: p.years_min, flags: p.flags, matched_skills: p.matched_skills,
        criteria_met: p.criteria?.met ?? null, criteria_pending: p.criteria?.pending ?? null } : null,
      verdict: v,
      description: desc ? (desc.length > MAX_DESC ? `${desc.slice(0, MAX_DESC)}…` : desc) : null,
      // Pay as the posting states it — shown, never used for ranking.
      salary: (() => { try { return formatSalary(parseSalary(desc ?? item.description ?? '', { country: item.location?.country })) || null; } catch { return null; } })(),
      request: r ? {
        id: r.id, state: r.state, letter: r.letter, at: r.at, note: r.note_claude ?? null,
        preview: r.app ? previewInfo(r.app) : null,
        pdfs: Object.keys(r.pdfs ?? finalPdfs(r.app)).filter((k) => k === 'cv' || k === 'letter'),
      } : null,
      application: appInfo ? { name: path.basename(appInfo.app), stage: appInfo.stage } : null,
      in_screen: Boolean(screenReq?.job_ids?.includes(item.id)),
      warm: w && (w.count || w.maybe) ? { count: w.count, maybe: w.maybe, relevant: w.relevant,
        people: w.people.map((p) => ({ name: p.name, position: p.position, company: p.company, why: p.why, label: p.label, match: p.match, connected_on: p.connected_on, url: p.url })) } : null,
      referral: ref && ref.state !== 'cancelled' ? { id: ref.id, state: ref.state, note: ref.note_claude ?? null, person: ref.note ?? null } : null,
    });
  }
  jobs.sort((a, b) => {
    const fa = a.verdict ? FIT_ORDER[a.verdict.fit] : 4;
    const fb = b.verdict ? FIT_ORDER[b.verdict.fit] : 4;
    // Equal fit and score: the role where the user knows someone in that area goes first.
    return fa - fb || (b.verdict?.score ?? b.pre?.score ?? 0) - (a.verdict?.score ?? a.pre?.score ?? 0)
      || (b.warm?.relevant ?? 0) - (a.warm?.relevant ?? 0) || a.title.localeCompare(b.title);
  });

  const count = (fit) => jobs.filter((j) => j.verdict?.fit === fit).length;
  const countries = {};
  for (const j of jobs) { const c = j.location?.country ?? '—'; countries[c] = (countries[c] ?? 0) + 1; }
  const queue = { queued: 0, working: 0, review: 0 };
  for (const r of req.items) if (queue[r.state] !== undefined) queue[r.state] += 1;

  return {
    company: scout.company ?? path.basename(dir),
    source_url: scout.url ?? null,
    adapter: scout.adapter ?? null,
    adapter_label: adapterByName(scout.adapter)?.label ?? (scout.adapter === 'browser' ? 'read in a browser' : scout.adapter),
    fetched_at: listings.fetched_at,
    previous_fetch: listings.previous_fetch ?? null,
    criteria: describeCriteria(rank.criteria ?? null),
    criteria_request: critReq ? { id: critReq.id, state: critReq.state, text: critReq.text } : null,
    totals: {
      open: listings.total_open ?? listings.items.filter((i) => i.open !== false).length,
      matching: rank.matching ?? null,
      shortlisted: shortlistIds.size,
      screened: jobs.filter((j) => j.verdict).length,
      strong: count('strong'), good: count('good'), stretch: count('stretch'), no: count('no'),
      unscreened: jobs.filter((j) => !j.verdict).length,
      new: newIds.size,
      blocked: jobs.filter((j) => j.legit?.gates?.status === 'blocked').length,
    },
    countries: Object.entries(countries).sort((a, b) => b[1] - a[1]).map(([cc, n]) => ({ cc, n })),
    listening: listenerAlive(dir, { now }),
    queue,
    screen_request: screenReq ? { id: screenReq.id, state: screenReq.state, n: screenReq.job_ids.length } : null,
    warm: conns ? { count: companyWarm.count, maybe: companyWarm.maybe, export_age_days: conns.age_days, stale: conns.stale } : null,
    jobs,
  };
}

/** mtimes of every file the board reads: a change means the page should refresh. */
export function boardStamp(ws, dir) {
  const P = scoutPaths(dir);
  const m = (p) => { try { return Math.round(fs.statSync(p).mtimeMs); } catch { return 0; } };
  let screen = 0;
  if (fs.existsSync(P.screen)) for (const f of fs.readdirSync(P.screen)) screen = Math.max(screen, m(path.join(P.screen, f)));
  const req = readRequests(dir);
  let apps = 0;
  for (const r of req.items) if (r.app) apps = Math.max(apps, m(path.join(r.app, 'status.json')), m(path.join(r.app, 'preview', 'session.json')), m(path.join(r.app, 'preview', 'feedback.json')), m(r.app));
  const csv = findConnectionsCsv(ws);
  return [m(P.listings), m(P.rank), m(P.legit), screen, m(P.requests), apps, csv ? m(csv) : 0].join(':');
}
