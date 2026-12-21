// `dossier connections | linkedin | outreach-check` — referral / outreach support from
// The user's own LinkedIn data export (design §8.3). Nothing is scraped or sent.
import fs from 'node:fs';
import path from 'node:path';
import { UserError, workspaceDir, readJsonIf, expandHome, today } from '../lib/util.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { loadConnections, warmPaths, postingContacts, linkedinDraftsStale, STALE_EXPORT_DAYS } from '../lib/warm.mjs';
import { listApps, appInfo } from '../lib/ledger.mjs';
import { scoutsDir } from '../lib/scout/store.mjs';
import { buildBoardState } from '../lib/scout/state.mjs';
import { parseFlags, out, appDir } from '../lib/cli.mjs';
import {
  parseConnections, connectionsAt, findConnectionsCsv, linkedinFacts, checkAgainstProfile, lengthCheck, LIMITS, normCompany,
} from '../lib/linkedin.mjs';

export const help = `  connections APP|--company C [--role R] [--file CSV]
                                 your LinkedIn connections at the company, from the export
                                 Connections.csv in <workspace>/imports/ (never scraped);
                                 ranked for the role, plus contacts the posting names
  warm [--text]                  warm paths across your applications and scouted roles:
                                 every company where you know someone, best people first
  linkedin [APP] [--lang en]     profile facts + limits (headline ≤ ${LIMITS.headline.chars}, About ≤ ${LIMITS.about.chars} chars)
                                 to draft LinkedIn text from; APP adds the target role
  outreach-check --kind headline|about|note|invite|answer|followup|thanks|withdrawal
                 (--file F | --text T) [--app APP] [--max-chars N]
                                 length limit + truth check (numbers/tech must be in the
                                 profile) + lint when available`;

// LinkedIn / outreach prose is linted like letter text; a headline like a summary.
const LINT_KIND = { headline: 'summary', about: 'letter', note: 'letter', invite: 'letter', answer: 'letter', followup: 'letter', thanks: 'letter', withdrawal: 'letter' };

async function tryLint(ws, items, lang = null) {
  try {
    const lint = await import('../lib/lint.mjs');
    const rules = lint.loadLintRules ? lint.loadLintRules(ws) : undefined;
    return lint.lintTexts(items, { rules, lang });
  } catch (e) {
    return { skipped: `lint not available (${e.code ?? e.message})` };
  }
}

export const commands = {
  connections(args) {
    const { flags, pos } = parseFlags(args);
    const ws = workspaceDir();
    let company = typeof flags.company === 'string' ? flags.company : null;
    let app = null;
    if (!company) {
      if (!pos[0]) throw new UserError('give an application folder or --company "Name"');
      app = appDir(pos[0]);
      company = readJsonIf(path.join(app, 'job.json'))?.company;
      if (!company) throw new UserError(`no company in ${path.join(app, 'job.json')} — pass --company`);
    }
    const file = typeof flags.file === 'string' ? path.resolve(expandHome(flags.file)) : findConnectionsCsv(ws);
    if (!file || !fs.existsSync(file)) {
      return out({ company, app, source: null, matches: [],
        note: `No Connections.csv found. On LinkedIn: Settings → Data privacy → Get a copy of your data → Connections. Put the file in ${path.join(ws, 'imports')}/ and run this again.` });
    }
    const all = parseConnections(fs.readFileSync(file, 'utf8'));
    const matches = connectionsAt(all, company).map(({ first_name, last_name, ...c }) => c);
    const job = app ? readJsonIf(path.join(app, 'job.json')) : null;
    const role = typeof flags.role === 'string' ? flags.role : job?.role ?? '';
    const ranked = warmPaths(all, company, { role, department: job?.department ?? '' });
    const jobMd = app ? path.join(app, 'job.md') : null;
    const posting = jobMd && fs.existsSync(jobMd) ? postingContacts(fs.readFileSync(jobMd, 'utf8')) : [];
    const age = Math.floor((Date.now() - fs.statSync(file).mtimeMs) / 86_400_000);
    out({ company, app, role: role || null, source: file, total_connections: all.length, export_age_days: age, matches,
      ranked: ranked.people.map(({ first_name, last_name, ...p }) => p), relevant: ranked.relevant, posting_contacts: posting,
      saved_contacts: app ? readJsonIf(path.join(app, 'status.json'))?.contacts ?? [] : [],
      ...(age > STALE_EXPORT_DAYS ? { stale_note: `Your Connections.csv is ${age} days old — people you connected with since are missing. Download a fresh one (LinkedIn → Settings → Data privacy → Get a copy of your data → Connections).` } : {}),
      ...(matches.length ? {} : { note: `None of your ${all.length} connections lists ${company} as their company.${posting.length ? ' The posting names a contact — address them.' : ' A recruiter / hiring-manager note is the fallback.'}` }) });
  },

  warm(args) {
    const { flags } = parseFlags(args);
    const ws = workspaceDir();
    const conns = loadConnections(ws);
    const drafts = linkedinDraftsStale(ws);
    if (!conns) {
      const r = { source: null, companies: [], linkedin_drafts: drafts,
        note: `No Connections.csv yet. On LinkedIn: Settings → Data privacy → Get a copy of your data → Connections, then put the file in ${path.join(ws, 'imports')}/. Referred candidates reach interviews far more often than cold applicants, so this is worth the two minutes.` };
      return out(flags.text === true ? `dossier warm — ${r.note}` : r);
    }
    const now = today();
    const byCo = new Map();
    const slot = (company) => {
      const key = normCompany(company) || String(company ?? '').toLowerCase(); // "Acme AG" = "Acme"
      if (!byCo.has(key)) byCo.set(key, { company, applications: [], scout_roles: [] });
      return byCo.get(key);
    };
    for (const d of listApps(ws)) {
      const a = appInfo(d, now);
      if (!['drafted', 'applied', 'screen', 'interview'].includes(a.stage)) continue;
      slot(a.company).applications.push({ app: a.app, role: a.role, stage: a.stage, route: a.route,
        referral_asked: a.sent.some((x) => x.kind === 'referral-ask') });
    }
    const sd = scoutsDir(ws);
    if (fs.existsSync(sd)) {
      for (const name of fs.readdirSync(sd)) {
        const dir = path.join(sd, name);
        try { if (!fs.statSync(dir).isDirectory()) continue; } catch { continue; }
        let st;
        try { st = buildBoardState(ws, dir); } catch { continue; }
        const roles = st.jobs.filter((j) => j.open && !j.hidden && !j.application && (!j.verdict || ['strong', 'good'].includes(j.verdict.fit)));
        if (roles.length) slot(st.company).scout_roles.push(...roles.slice(0, 3).map((j) => ({ scout: name, id: j.id, title: j.title, fit: j.verdict?.fit ?? 'unscreened' })));
      }
    }
    const companies = [];
    for (const c of byCo.values()) {
      const role = c.applications[0]?.role ?? c.scout_roles[0]?.title ?? '';
      const w = warmPaths(conns.connections, c.company, { role, limit: 5 });
      if (!w.count && !w.maybe) continue;
      const asked = c.applications.some((a) => a.referral_asked || a.route === 'referral');
      companies.push({ ...c, connections: w.count, maybe: w.maybe, relevant: w.relevant, people: w.people.map(({ first_name, last_name, ...p }) => p),
        suggestion: asked ? 'referral already asked — see dossier followups' : c.applications.some((a) => a.stage === 'drafted') || c.scout_roles.length
          ? 'ask for a referral before you apply' : 'a short note can still help: they can flag your application to the hiring team' });
    }
    companies.sort((x, y) => y.relevant - x.relevant || y.connections - x.connections);
    const r = { source: conns.file, export_age_days: conns.age_days, total_connections: conns.connections.length, companies, linkedin_drafts: drafts,
      ...(conns.stale ? { stale_note: `Your Connections.csv is ${conns.age_days} days old — download a fresh one to include newer connections.` } : {}) };
    if (flags.text !== true) return out(r);
    const lines = [`dossier warm — ${companies.length} compan${companies.length === 1 ? 'y' : 'ies'} where you know someone (${conns.connections.length} connections, export ${conns.age_days} d old)`];
    for (const c of companies) {
      lines.push('', `${c.company} — ${c.connections} connection${c.connections === 1 ? '' : 's'}${c.maybe ? ` (+${c.maybe} maybe)` : ''}; ${c.suggestion}`);
      for (const p of c.people.slice(0, 3)) lines.push(`    ${p.name}${p.position ? ` — ${p.position}` : ''}  [${p.label}${p.match === 'partial' ? ', maybe' : ''}]`);
      for (const a of c.applications) lines.push(`    · your application: ${a.role} (${a.stage})`);
      for (const j of c.scout_roles) lines.push(`    · on your job board: ${j.title} (${j.fit})`);
    }
    if (r.stale_note) lines.push('', r.stale_note);
    if (drafts?.stale) lines.push('', drafts.note);
    if (!companies.length) lines.push('', 'No connections at the companies you are applying to or scouting yet.');
    out(lines.join('\n'));
  },

  linkedin(args) {
    const { flags, pos } = parseFlags(args);
    const ws = workspaceDir();
    const profile = loadProfile(ws);
    const app = pos[0] && pos[0] !== '--general' && !flags.general ? appDir(pos[0]) : null;
    const job = app ? readJsonIf(path.join(app, 'job.json')) : null;
    const lang = typeof flags.lang === 'string' ? flags.lang : 'en';
    out({ app, lang, ...linkedinFacts(profile, { lang, job }),
      rules: 'Headline and About use only these facts. No number, tech, title or claim that is not listed here. Check every draft with dossier outreach-check before showing it.' });
  },

  async 'outreach-check'(args) {
    const { flags } = parseFlags(args);
    const kind = String(flags.kind ?? 'note');
    if (!LIMITS[kind]) throw new UserError(`--kind must be one of ${Object.keys(LIMITS).join('|')}`);
    let text = typeof flags.text === 'string' ? flags.text : null;
    if (typeof flags.file === 'string') text = fs.readFileSync(path.resolve(expandHome(flags.file)), 'utf8');
    if (text == null) throw new UserError('give --text "…" or --file F');
    const ws = workspaceDir();
    const profile = loadProfile(ws);
    const app = typeof flags.app === 'string' ? appDir(flags.app) : null;
    const job = app ? readJsonIf(path.join(app, 'job.json')) : null;
    const jobMd = app ? path.join(app, 'job.md') : null;
    const truth = checkAgainstProfile(text, profile, { job, jobText: jobMd && fs.existsSync(jobMd) ? fs.readFileSync(jobMd, 'utf8') : '', where: kind });
    const length = lengthCheck(text, kind, { maxChars: Number(flags['max-chars']) > 0 ? Number(flags['max-chars']) : null });
    const lang = typeof flags.lang === 'string' ? flags.lang : app ? readJsonIf(path.join(app, 'selection.json'))?.lang ?? null : null;
    const lint = await tryLint(ws, [{ where: kind, kind: LINT_KIND[kind] ?? 'letter', text }], lang);
    const lintErrors = Array.isArray(lint.errors) ? lint.errors.length : Number(lint.errors ?? 0);
    const pass = !length.over && truth.errors.length === 0 && !lintErrors;
    out({ pass, length, truth, lint });
    if (!pass) process.exitCode = 1;
  },
};
