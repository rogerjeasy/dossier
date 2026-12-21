// `dossier connections | linkedin | outreach-check` — referral / outreach support from
// The user's own LinkedIn data export (design §8.3). Nothing is scraped or sent.
import fs from 'node:fs';
import path from 'node:path';
import { UserError, workspaceDir, readJsonIf, expandHome } from '../lib/util.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { parseFlags, out, appDir } from '../lib/cli.mjs';
import {
  parseConnections, connectionsAt, findConnectionsCsv, linkedinFacts, checkAgainstProfile, lengthCheck, LIMITS,
} from '../lib/linkedin.mjs';

export const help = `  connections APP|--company C [--file CSV]
                                 your LinkedIn connections at the company, from the export
                                 Connections.csv in <workspace>/imports/ (never scraped)
  linkedin [APP] [--lang en]     profile facts + limits (headline ≤ ${LIMITS.headline.chars}, About ≤ ${LIMITS.about.chars} chars)
                                 to draft LinkedIn text from; APP adds the target role
  outreach-check --kind headline|about|note|invite|answer (--file F | --text T) [--app APP] [--max-chars N]
                                 length limit + truth check (numbers/tech must be in the
                                 profile) + lint when available`;

// LinkedIn / outreach prose is linted like letter text; a headline like a summary.
const LINT_KIND = { headline: 'summary', about: 'letter', note: 'letter', invite: 'letter', answer: 'letter' };

async function tryLint(ws, items) {
  try {
    const lint = await import('../lib/lint.mjs');
    const rules = lint.loadLintRules ? lint.loadLintRules(ws) : undefined;
    return lint.lintTexts(items, { rules });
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
    out({ company, app, source: file, total_connections: all.length, matches,
      ...(matches.length ? {} : { note: `None of your ${all.length} connections lists ${company} as their company. A recruiter / hiring-manager note is the fallback.` }) });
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
    const lint = await tryLint(ws, [{ where: kind, kind: LINT_KIND[kind] ?? 'letter', text }]);
    const lintErrors = Array.isArray(lint.errors) ? lint.errors.length : Number(lint.errors ?? 0);
    const pass = !length.over && truth.errors.length === 0 && !lintErrors;
    out({ pass, length, truth, lint });
    if (!pass) process.exitCode = 1;
  },
};
