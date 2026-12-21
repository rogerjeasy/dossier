// `dossier legit APP` / `dossier legit check --file F` — clean a posting (hidden text,
// instruction-like lines aimed at AI tools) and report ghost-job risk, scam warning signs and
// the hard gates (languages, work authorisation, deal-breakers) against the profile.
// Risk signals, never verdicts; nothing is hidden or decided for the user.
import fs from 'node:fs';
import path from 'node:path';
import { UserError, workspaceDir, expandHome, readJsonIf, writeJson } from '../lib/util.mjs';
import { loadProfile, loadPreferences } from '../lib/profile.mjs';
import { parseFlags, out, appDir } from '../lib/cli.mjs';
import { cleanPosting, assessPosting, compactLegit, historyIndex, splitJobHeader, cleanHeaderLines } from '../lib/legit.mjs';
import { countryCode } from '../lib/scout/text.mjs';
import { readListings, readScout, readRemoved, jobFile } from '../lib/scout/store.mjs';

export const help = `  legit APP                      clean APP/job.md (hidden text and AI-aimed instructions
                                 removed; the original kept as job.raw.md) and check ghost-job
                                 risk, scam signs and hard gates (languages, work permit,
                                 deal-breakers) against the profile → APP/legit.json
  legit check --file F [--country CC] [--company C] [--out CLEAN.md]
                                 the same for any posting file (text or HTML); writes nothing
                                 unless --out`;

function splitHeader(t) {
  // job.md: dossier's own "Source: …", "Method: …" header lines (known keys only, values
  // cleaned too), a blank line, then the posting.
  const { head, body } = splitJobHeader(t);
  const h = cleanHeaderLines(head);
  return { head: h.lines.join('\n'), body, headRemoved: h.removed };
}

const loadSafe = (ws) => { try { return loadProfile(ws); } catch { return {}; } };

function summary(a) {
  const lines = [];
  for (const g of a.gates.items.filter((x) => x.status !== 'ok')) lines.push(`${g.status === 'blocked' ? 'Likely blocked' : 'Check'}: ${g.label} — “${g.evidence}”${g.detail ? ` (${g.detail})` : ''}`);
  if (a.scam.level !== 'none') lines.push(`Scam warning signs (${a.scam.level}): ${a.scam.signals.map((s) => s.label).join('; ')}`);
  if (a.ghost.signals.length) lines.push(`Ghost-job risk ${a.ghost.level}: ${a.ghost.signals.map((s) => s.label).join('; ')}`);
  if (a.removed.length) lines.push(`Removed ${a.removed.length} hidden or instruction-like passage(s) before reading: ${a.removed.map((r) => r.reason).join('; ')}`);
  return lines;
}

/** Assess one application folder; writes APP/legit.json (and job.raw.md when text was removed). */
export function legitApp(app, { ws = workspaceDir(), now = Date.now() } = {}) {
  const jobMd = path.join(app, 'job.md');
  if (!fs.existsSync(jobMd)) throw new UserError(`no ${jobMd} yet — the job-analyst saves the posting there first`);
  const raw = fs.readFileSync(jobMd, 'utf8');
  const { head, body, headRemoved } = splitHeader(raw);
  const res = cleanPosting(body);
  res.removed = [...headRemoved, ...res.removed];
  const prev = readJsonIf(path.join(app, 'legit.json'));
  if (res.removed.length) {
    // Downstream agents read job.md: it becomes the cleaned text; the original is kept.
    fs.writeFileSync(path.join(app, 'job.raw.md'), raw);
    fs.writeFileSync(jobMd, `${head ? `${head}\n\n` : ''}${res.text.trim()}\n`);
  }
  const job = readJsonIf(path.join(app, 'job.json')) ?? {};
  const link = readJsonIf(path.join(app, 'scout.json'));
  let listing = { title: job.role ?? null, location: { text: [job.location?.city, job.location?.country].filter(Boolean).join(', '), country: countryCode(job.location?.country) ?? null },
    posted_at: job.posted_at ?? null };
  let history = null;
  let removed = res.removed;
  if (link?.scout && link.job_id && fs.existsSync(link.scout)) {
    // Seeded from a scout: its re-scan history tells age and reposts; its cleaning already ran.
    const items = readListings(link.scout).items;
    const item = items.find((i) => i.id === link.job_id);
    if (item) listing = { ...item, location: { ...item.location, country: listing.location.country ?? item.location?.country ?? null } };
    history = { items, scans: readScout(link.scout)?.scans ?? [], ...historyIndex(items) };
    if (fs.existsSync(jobFile(link.scout, link.job_id))) removed = [...readRemoved(link.scout, link.job_id), ...removed];
  }
  if (!removed.length && prev?.removed?.length) removed = prev.removed; // a re-run on already-cleaned text keeps the record
  const a = compactLegit(assessPosting({ text: res.text, listing, history, profile: loadSafe(ws), prefs: loadPreferences(ws), company: job.company ?? link?.company ?? null, removed, now }));
  const result = { checked_at: new Date(now).toISOString(), note: 'risk signals, not verdicts', ...a };
  writeJson(path.join(app, 'legit.json'), result);
  return { app, ...result, cleaned: res.removed.length > 0, ...(res.removed.length ? { raw_file: path.join(app, 'job.raw.md') } : {}), summary: summary(a) };
}

export const commands = {
  legit(args) {
    const { flags, pos } = parseFlags(args);
    if (pos[0] === 'check') {
      if (typeof flags.file !== 'string') throw new UserError('legit check --file FILE [--country CC] [--company C] [--out CLEAN.md]');
      const f = path.resolve(expandHome(flags.file));
      if (!fs.existsSync(f)) throw new UserError(`no such file: ${f}`);
      const { head, body } = splitHeader(fs.readFileSync(f, 'utf8'));
      const res = cleanPosting(body);
      let ws = null;
      try { ws = workspaceDir({ required: false }); } catch { ws = null; }
      const a = compactLegit(assessPosting({ text: res.text, listing: {}, profile: ws ? loadSafe(ws) : {}, prefs: ws ? loadPreferences(ws) : {},
        country: typeof flags.country === 'string' ? (countryCode(flags.country) ?? flags.country.toUpperCase()) : null,
        company: typeof flags.company === 'string' ? flags.company : null, removed: res.removed }));
      if (typeof flags.out === 'string') fs.writeFileSync(path.resolve(expandHome(flags.out)), `${head ? `${head}\n\n` : ''}${res.text.trim()}\n`);
      return out({ file: f, ...(typeof flags.out === 'string' ? { clean_file: path.resolve(expandHome(flags.out)) } : {}), note: 'risk signals, not verdicts', ...a, summary: summary(a) });
    }
    if (!pos[0]) throw new UserError('legit APP | legit check --file FILE');
    return out(legitApp(appDir(pos[0])));
  },
};
