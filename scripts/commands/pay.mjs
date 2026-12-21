// `dossier pay rights | pay evidence | salary parse | offer set|show|compare|facts|check` —
// pay rights, the salary evidence pack, posting salary parsing and offer comparison.
// Nothing here fetches or invents a number.
import fs from 'node:fs';
import path from 'node:path';
import { UserError, workspaceDir, readJsonIf, expandHome } from '../lib/util.mjs';
import { loadPreferences, loadProfile } from '../lib/profile.mjs';
import { parseFlags, out, appDir } from '../lib/cli.mjs';
import { parseSalary, parseSalaries, formatSalary, payRightsCard, payRightsText, addEvidence, readEvidence, removeEvidence, loadPayRights, checkNumbers } from '../lib/salary.mjs';
import { profileCorpus } from '../lib/linkedin.mjs';
import { setOffer, readOffer, annualize, compareOffers, compareText, parseRates, offersIn, offerFacts, postingSalary } from '../lib/offers.mjs';
import { knockoutAnswers } from './track.mjs';

export const help = `  pay rights <COUNTRY|APP> [--lang en|fr|de|it] [--state XX] [--text]
                                 pay-transparency card: what applies, what you can ask for,
                                 a polite range request (not legal advice)
  pay evidence APP add --figure "…" --source URL --date YYYY-MM-DD [--kind posting|benchmark|recruiter|other] [--note "…"]
  pay evidence APP list | pay evidence APP remove <id>
                                 the salary evidence pack (APP/salary.json); every figure needs
                                 a source and a date
  salary parse (--file F | --text T) [--country CC]
                                 salary ranges in a posting → {min, max, currency, period, months}
  offer set APP --base N --currency C --period year|month [--months 12|13|14] [--bonus N | --bonus-pct P]
            [--pension-employer-pct P] [--vacation-days N] [--notice-months N] [--probation-months N]
            [--remote "…"] [--start D] [--deadline D] [--equity "…"] [--note "…"]
                                 record an offer (APP/offer.json; earlier versions kept)
  offer show APP                 the offer + its annual figures
  offer compare [--currency X --rate EUR=0.95 [--rate USD=0.8]] [--text]
                                 annual total cash + non-cash terms side by side; converts only
                                 with rates you give
  offer facts APP                everything a negotiation draft may use
  offer check APP (--file F | --text T) [--allow "N,…"]
                                 every number in a negotiation draft must come from the facts,
                                 the profile or the user (--allow: figures they just said,
                                 separated by commas or semicolons — write 99000, not 99,000)`;

// --text takes no value here, but parseFlags would swallow a following positional.
function flagsAndPos(args, valueless = ['text']) {
  const { flags, pos } = parseFlags(args);
  for (const k of valueless) if (typeof flags[k] === 'string') { pos.push(flags[k]); flags[k] = true; }
  return { flags, pos };
}

/** Every value of a repeatable flag (--rate A=1 --rate B=2). */
function repeated(args, name) {
  const vals = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === `--${name}` && args[i + 1] && !args[i + 1].startsWith('--')) vals.push(args[++i]);
    else if (a.startsWith(`--${name}=`)) vals.push(a.slice(name.length + 3));
  }
  return vals;
}

const str = (v) => (typeof v === 'string' ? v : null);

function countryOfApp(app) {
  const job = readJsonIf(path.join(app, 'job.json')) ?? {};
  const sel = readJsonIf(path.join(app, 'selection.json')) ?? {};
  const answers = readJsonIf(path.join(app, 'answers.json')) ?? {};
  return { job, country: job.location?.country ?? sel.country ?? answers.country ?? null, lang: sel.lang ?? answers.lang ?? job.posting_language ?? null };
}

/** A country code, or an application folder. */
function rightsTarget(arg) {
  if (!arg) throw new UserError('pay rights <COUNTRY|APP>');
  const known = Object.keys(loadPayRights().countries ?? {});
  if (/^[A-Za-z]{2}$/.test(arg) && (known.includes(arg.toUpperCase()) || arg.toUpperCase() === 'GB')) return { country: arg.toUpperCase(), app: null };
  let app;
  try { app = appDir(arg); } catch {
    throw new UserError(`"${arg}" is neither a known country code (${known.join(', ')}) nor an application folder`);
  }
  const { job, country, lang } = countryOfApp(app);
  if (!country) throw new UserError(`no country in ${path.join(app, 'job.json')} — give the country code instead`);
  return { country, app, job, lang };
}

export const commands = {
  pay(args) {
    const [sub, ...rest] = args;
    if (sub === 'rights') {
      const { flags, pos } = flagsAndPos(rest);
      const t = rightsTarget(pos[0]);
      const card = payRightsCard(t.country, {
        lang: str(flags.lang) ?? t.lang ?? null,
        state: str(flags.state) ?? (t.job?.location?.state ?? null),
        posting: t.app ? postingSalary(t.app) : undefined,
        company: t.job?.company ?? null, role: t.job?.role ?? null,
      });
      if (t.app) card.app = t.app;
      return out(flags.text ? payRightsText(card) : card);
    }
    if (sub === 'evidence') {
      const { flags, pos } = parseFlags(rest);
      const [appArg, action = 'list', id] = pos;
      const app = appDir(appArg);
      if (action === 'add') {
        const { country } = countryOfApp(app);
        const entry = addEvidence(app, { figure: str(flags.figure), source: str(flags.source), date: flags.date, note: str(flags.note), kind: str(flags.kind), country });
        return out({ app, added: entry, evidence: readEvidence(app).evidence.length });
      }
      if (action === 'remove') return out({ app, evidence: removeEvidence(app, id ?? str(flags.id)).evidence });
      if (action === 'list') return out({ app, ...readEvidence(app) });
      throw new UserError('pay evidence APP add|list|remove');
    }
    throw new UserError('pay rights <COUNTRY|APP> | pay evidence APP add|list|remove');
  },

  salary(args) {
    const [sub, ...rest] = args;
    if (sub !== 'parse') throw new UserError('salary parse (--file F | --text T) [--country CC]');
    const { flags } = parseFlags(rest);
    let text = str(flags.text);
    if (str(flags.file)) text = fs.readFileSync(path.resolve(expandHome(flags.file)), 'utf8');
    if (text == null) throw new UserError('give --file F or --text T');
    const opts = { country: str(flags.country) };
    const all = parseSalaries(text, opts);
    const salary = parseSalary(text, opts);
    out({ salary, shown: salary ? formatSalary(salary) : null, all });
  },

  offer(args) {
    const [sub, ...rest] = args;
    const ws = () => workspaceDir();
    if (sub === 'set') {
      const { flags, pos } = parseFlags(rest);
      const app = appDir(pos[0]);
      const pick = (k) => (flags[k] === undefined || flags[k] === true ? undefined : flags[k]);
      const doc = setOffer(app, {
        base: pick('base'), currency: pick('currency'), period: pick('period'), months: pick('months'),
        bonus: pick('bonus'), bonus_pct: pick('bonus-pct'), pension_employer_pct: pick('pension-employer-pct'),
        vacation_days: pick('vacation-days'), notice_months: pick('notice-months'), probation_months: pick('probation-months'),
        remote: pick('remote'), start: pick('start'), deadline: pick('deadline'), received: pick('received'),
        equity: pick('equity'), note: pick('note'), title: pick('title'), location: pick('location'), contract: pick('contract'),
      });
      return out({ app, offer: doc, annual: annualize(doc), next: 'If the stage is not "offer" yet: dossier outcome APP offer' });
    }
    if (sub === 'show') {
      const app = appDir(rest[0]);
      const o = readOffer(app);
      if (!o) throw new UserError('no offer.json yet — dossier offer set APP --base N --currency C --period year|month');
      return out({ app, offer: o, annual: annualize(o) });
    }
    if (sub === 'compare') {
      const { flags } = flagsAndPos(rest);
      const target = str(flags.currency);
      const rates = parseRates(repeated(rest, 'rate'), target);
      const offers = offersIn(ws());
      if (!offers.length) throw new UserError('no application has an offer.json yet — dossier offer set APP …');
      const r = compareOffers(offers, { currency: target, rates });
      return out(flags.text ? compareText(r) : r);
    }
    if (sub === 'facts' || sub === 'check') {
      const { flags, pos } = parseFlags(rest);
      const app = appDir(pos[0]);
      const w = ws();
      const { country } = countryOfApp(app);
      const prefs = loadPreferences(w);
      const ko = knockoutAnswers(prefs, country);
      let rights = null;
      try {
        const card = payRightsCard(country, { posting: postingSalary(app) });
        rights = { country: card.country, status: card.status_label, salary_history: card.salary_history, can_ask: card.can_ask, disclaimer: card.disclaimer };
      } catch { rights = null; }
      const facts = offerFacts(app, { workspace: w, knockoutSalary: ko.salary ?? null, payRights: rights });
      if (sub === 'facts') return out(facts);
      let text = str(flags.text);
      if (str(flags.file)) text = fs.readFileSync(path.resolve(expandHome(flags.file)), 'utf8');
      if (text == null) throw new UserError('offer check APP (--file F | --text T) [--allow "N,…"]');
      let corpus = '';
      try { corpus = profileCorpus(loadProfile(w)); } catch { corpus = ''; }
      const allowed = [JSON.stringify(facts), JSON.stringify(ko), corpus].join('\n');
      // --allow "95,100" is two numbers (95 and 100), never 95100: split on commas/semicolons first.
      const allow = str(flags.allow) ? flags.allow.split(/[,;]/).map((x) => x.trim()).filter(Boolean) : [];
      const r = checkNumbers(text, allowed, { allow });
      const placeholders = [...text.matchAll(/\[(?:name|your name|Name|Ihr Name|Nom|Votre nom|Nome|Il Suo nome)\]|\bTODO\b|\bXX+\b/g)].map((m) => `placeholder "${m[0]}" — fill it in before sending`);
      const res = { pass: r.errors.length === 0, errors: r.errors, warnings: placeholders, numbers_checked: r.checked };
      out(res);
      if (!res.pass) process.exitCode = 1;
      return;
    }
    throw new UserError('offer set|show|compare|facts|check');
  },
};
