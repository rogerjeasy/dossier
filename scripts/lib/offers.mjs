// Offers: APP/offer.json, annual total-cash normalisation, side-by-side comparison, and the
// facts pack for a negotiation draft. Every number is one the user typed in (or a cited
// evidence entry); currencies are converted only with rates the user gives.
import fs from 'node:fs';
import path from 'node:path';
import { UserError, readJsonIf, writeJson, today } from './util.mjs';
import { parseSalary, readEvidence, formatSalary, toNumber } from './salary.mjs';

export const offerPath = (app) => path.join(app, 'offer.json');
export const readOffer = (app) => readJsonIf(offerPath(app));

const NUM_FIELDS = {
  base: { min: 0 }, months: { min: 1, max: 15 }, bonus: { min: 0 }, bonus_pct: { min: 0, max: 500 },
  pension_employer_pct: { min: 0, max: 100 }, vacation_days: { min: 0, max: 100 },
  notice_months: { min: 0, max: 36 }, probation_months: { min: 0, max: 24 },
};
const TEXT_FIELDS = ['remote', 'equity', 'note', 'title', 'location', 'contract'];
const DATE_FIELDS = ['start', 'deadline', 'received'];
const PERIODS = new Set(['year', 'month']);

// Fields that are percentages or small counts: "7.500" there is a typo, not seven thousand five hundred.
const SMALL_FIELDS = new Set(['months', 'bonus_pct', 'pension_employer_pct', 'vacation_days', 'notice_months', 'probation_months']);
const PLAIN = /^\d+(?:[.,]\d+)?$/;
const GROUPED = /^\d{1,3}(?:([.,'’\u2019 \u00a0\u202f])\d{3})(?:\1\d{3})*(?:([.,])\d{1,2})?$/;

/**
 * A number the user typed, read the way they wrote it: "4.500", "4'500" and "4 500" are 4500;
 * "7,5" is 7.5; "120,000" is 120000; "1.234,56" is 1234.56. Anything that could mean two
 * different numbers is refused with what to type instead.
 */
export function parseUserNumber(k, v) {
  const flag = `--${k.replaceAll('_', '-')}`;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new UserError(`${flag} must be a number (got "${v}")`);
    return v;
  }
  const t = String(v ?? '').trim().replace(/_/g, '');
  const hint = SMALL_FIELDS.has(k) ? 'e.g. 7.5 or 13' : 'digits with an optional decimal point, e.g. 4500 or 4500.50';
  if (!t || !(PLAIN.test(t) || (GROUPED.test(t) && (() => { const m = t.match(GROUPED); return !m[2] || m[2] !== m[1]; })()))) {
    throw new UserError(`${flag} must be a number (got "${v}") — type ${hint}`);
  }
  // One separator followed by exactly three digits ("7.500", "1,250") means thousands for an
  // amount but is almost certainly a decimal for a percentage or a count: ask.
  if (SMALL_FIELDS.has(k) && /^\d{1,3}[.,]\d{3}$/.test(t)) {
    throw new UserError(`${flag} "${v}" is ambiguous — type ${t.replace(',', '.').replace(/0+$/, '').replace(/\.$/, '')} for a decimal, or the whole number without a separator`);
  }
  const n = toNumber(t);
  if (!Number.isFinite(n)) throw new UserError(`${flag} must be a number (got "${v}") — type ${hint}`);
  return n;
}

function num(k, v) {
  const n = parseUserNumber(k, v);
  const r = NUM_FIELDS[k];
  if (n < r.min || (r.max != null && n > r.max)) throw new UserError(`--${k.replaceAll('_', '-')} ${n} is out of range${r.max != null ? ` (${r.min}–${r.max})` : ''}`);
  return n;
}

/**
 * Create or update APP/offer.json from the user's figures. Only the fields given change; the
 * previous version is kept in `revisions` (so "their first offer" vs "after negotiation" stays
 * visible). period year: `base` is the annual salary (months = how many instalments, already
 * included). period month: annual base = base × months (default 12).
 */
export function setOffer(app, input, { now = today() } = {}) {
  const prev = readOffer(app);
  const o = prev ? { ...prev } : { version: 1, created: now };
  delete o.revisions;
  let changed = false;
  if (input.bonus != null && input.bonus_pct != null) throw new UserError('give --bonus N or --bonus-pct P, not both');
  for (const k of Object.keys(NUM_FIELDS)) {
    if (input[k] === undefined || input[k] === null) continue;
    o[k] = num(k, input[k]);
    changed = true;
  }
  if (input.bonus !== undefined && input.bonus !== null) delete o.bonus_pct;
  if (input.bonus_pct !== undefined && input.bonus_pct !== null) delete o.bonus;
  if (input.currency) {
    const c = String(input.currency).toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) throw new UserError('--currency must be a 3-letter code (CHF, EUR, USD…)');
    o.currency = c; changed = true;
  }
  if (input.period) {
    const p = String(input.period).toLowerCase();
    if (!PERIODS.has(p)) throw new UserError('--period must be year or month');
    o.period = p; changed = true;
  }
  for (const k of DATE_FIELDS) {
    if (input[k] == null) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(input[k]))) throw new UserError(`--${k} must be YYYY-MM-DD`);
    o[k] = String(input[k]); changed = true;
  }
  for (const k of TEXT_FIELDS) {
    if (input[k] == null || input[k] === true) continue;
    o[k] = String(input[k]); changed = true;
  }
  if (!changed) throw new UserError('nothing to set — give at least --base, --currency and --period for a new offer');
  for (const k of ['base', 'currency', 'period']) {
    if (o[k] == null) throw new UserError(`offer needs --${k} (only the user's own figures from the offer letter)`);
  }
  o.months ??= 12;
  o.updated = now;
  const revisions = [...(prev?.revisions ?? [])];
  if (prev) {
    const { revisions: _r, ...snapshot } = prev;
    revisions.push(snapshot);
  }
  const doc = { ...o, ...(revisions.length ? { revisions } : {}) };
  writeJson(offerPath(app), doc);
  return doc;
}

/**
 * Annual figures in the offer's own currency:
 * base_annual, bonus (fixed or % of base_annual), pension_employer (% of base_annual — an
 * approximation: pension plans usually apply to an insured salary), total_cash (base + bonus),
 * total_with_pension.
 */
export function annualize(o) {
  if (!o || o.base == null) return null;
  const months = o.months ?? 12;
  const base = o.period === 'month' ? o.base * months : o.base;
  const bonus = o.bonus != null ? o.bonus : o.bonus_pct != null ? (base * o.bonus_pct) / 100 : 0;
  const pension = o.pension_employer_pct != null ? (base * o.pension_employer_pct) / 100 : 0;
  const r = (x) => Math.round(x);
  return {
    currency: o.currency, months, base_annual: r(base), bonus: r(bonus), pension_employer: r(pension),
    total_cash: r(base + bonus), total_with_pension: r(base + bonus + pension),
    notes: [
      o.period === 'month' ? `base ${o.base} × ${months} months` : `annual base${months !== 12 ? ` (paid in ${months} instalments, included)` : ''}`,
      ...(o.bonus_pct != null ? [`bonus = ${o.bonus_pct}% of base (target, not guaranteed unless the contract says so)`] : o.bonus != null ? ['bonus as stated (check whether it is guaranteed)'] : []),
      ...(o.pension_employer_pct != null ? [`employer pension ≈ ${o.pension_employer_pct}% of base (plans often use an insured salary — approximate)`] : []),
    ],
  };
}

/**
 * --rate flags: "EUR=0.95" means 1 EUR = 0.95 units of the target currency. Accepts repeated
 * flags and comma lists. The target currency itself is always 1.
 */
export function parseRates(values, target) {
  const rates = {};
  for (const v of [values].flat().filter((x) => typeof x === 'string')) {
    for (const part of v.split(',')) {
      const m = part.trim().match(/^([A-Za-z]{3})\s*=\s*([0-9]*\.?[0-9]+)$/);
      if (!m) throw new UserError(`--rate must look like EUR=0.95 (got "${part}")`);
      rates[m[1].toUpperCase()] = Number(m[2]);
    }
  }
  if (target) rates[target.toUpperCase()] = 1;
  return rates;
}

/**
 * Compare offers. `offers` = [{app, company, role, offer}]. With `currency` + `rates`, totals are
 * converted (rates the user gave — dossier fetches none); an offer whose currency has no rate stays
 * unconverted and is listed under `unconverted`. Without `currency`, offers are grouped by
 * currency and never added across currencies.
 */
export function compareOffers(offers, { currency = null, rates = {} } = {}) {
  const target = currency ? currency.toUpperCase() : null;
  const rows = offers.map(({ app, company, role, offer }) => {
    const a = annualize(offer);
    const rate = target ? rates[offer.currency] : null;
    const conv = rate != null ? Object.fromEntries(['base_annual', 'bonus', 'pension_employer', 'total_cash', 'total_with_pension'].map((k) => [k, Math.round(a[k] * rate)])) : null;
    return {
      app, company, role, currency: offer.currency, annual: a,
      ...(target ? { converted: conv ? { currency: target, rate, ...conv } : null } : {}),
      terms: {
        months: offer.months ?? 12, bonus: offer.bonus ?? null, bonus_pct: offer.bonus_pct ?? null,
        pension_employer_pct: offer.pension_employer_pct ?? null, vacation_days: offer.vacation_days ?? null,
        notice_months: offer.notice_months ?? null, probation_months: offer.probation_months ?? null,
        remote: offer.remote ?? null, start: offer.start ?? null, deadline: offer.deadline ?? null,
        equity: offer.equity ?? null, note: offer.note ?? null,
      },
    };
  });
  const byTotal = (x, y) => y.total - x.total;
  let groups;
  let unconverted = [];
  if (target) {
    const conv = rows.filter((r) => r.converted);
    unconverted = rows.filter((r) => !r.converted).map((r) => ({ app: r.app, company: r.company, currency: r.currency, reason: `no --rate ${r.currency}=… given` }));
    groups = [{ currency: target, converted: true, offers: conv.map((r) => ({ ...r, total: r.converted.total_with_pension })).sort(byTotal).map(({ total, ...r }) => r) }];
  } else {
    const cur = [...new Set(rows.map((r) => r.currency))];
    groups = cur.map((c) => ({ currency: c, converted: false, offers: rows.filter((r) => r.currency === c).map((r) => ({ ...r, total: r.annual.total_with_pension })).sort(byTotal).map(({ total, ...r }) => r) }));
  }
  const notes = [];
  if (!target && groups.length > 1) notes.push(`Offers are in ${groups.length} currencies (${groups.map((g) => g.currency).join(', ')}) — not compared across currencies. Give --currency X and a --rate for each other currency (the user's own rates) to convert.`);
  if (unconverted.length) notes.push(`Not converted (no rate): ${unconverted.map((u) => `${u.company ?? path.basename(u.app)} (${u.currency})`).join(', ')}.`);
  notes.push('Totals are annual cash before tax; a bonus is a target unless the contract guarantees it; pension is approximate. Cost of living, tax and the non-cash terms matter as much — read them side by side.');
  return { target_currency: target, rates: target ? rates : null, groups, unconverted, notes };
}

export function compareText(r) {
  const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US'));
  const lines = [];
  for (const g of r.groups) {
    lines.push(`${g.currency}${g.converted ? ' (converted with your rates)' : ''}`);
    for (const o of g.offers) {
      const v = g.converted ? o.converted : o.annual;
      lines.push(`  ${o.company ?? path.basename(o.app)} — ${o.role ?? ''}`.trimEnd());
      lines.push(`    base ${fmt(v.base_annual)} · bonus ${fmt(v.bonus)} · pension ${fmt(v.pension_employer)} · total cash ${fmt(v.total_cash)} · with pension ${fmt(v.total_with_pension)}${g.converted && o.currency !== g.currency ? ` (from ${o.currency} at ${o.converted.rate})` : ''}`);
      const t = o.terms;
      lines.push(`    ${t.months} salaries · vacation ${t.vacation_days ?? '—'} d · notice ${t.notice_months ?? '—'} mo · probation ${t.probation_months ?? '—'} mo · remote ${t.remote ?? '—'} · start ${t.start ?? '—'} · decide by ${t.deadline ?? '—'}${t.equity ? ` · equity ${t.equity}` : ''}`);
    }
    lines.push('');
  }
  lines.push(...r.notes);
  return lines.join('\n');
}

/** Applications in the workspace that have an offer.json. */
export function offersIn(workspace) {
  const dir = path.join(workspace, 'applications');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => path.join(dir, d.name))
    .filter((app) => fs.existsSync(offerPath(app)))
    .map((app) => {
      const job = readJsonIf(path.join(app, 'job.json')) ?? {};
      return { app, company: job.company ?? null, role: job.role ?? null, offer: readOffer(app) };
    });
}

/** The posting's salary: job.json `salary` if the analyst stored one, else parsed from job.md. */
export function postingSalary(app) {
  const job = readJsonIf(path.join(app, 'job.json')) ?? {};
  if (job.salary && (job.salary.min != null || job.salary.max != null)) return { ...job.salary, from: 'job.json' };
  const md = path.join(app, 'job.md');
  if (fs.existsSync(md)) {
    const s = parseSalary(fs.readFileSync(md, 'utf8'), { country: job.location?.country });
    if (s) return { ...s, from: 'job.md' };
  }
  return null;
}

/**
 * Everything a negotiation draft may use. `knockoutSalary` = the user's stored expectation
 * (preferences.yaml knockout.salary for this country), passed in by the command.
 */
export function offerFacts(app, { workspace, knockoutSalary = null, payRights = null } = {}) {
  const job = readJsonIf(path.join(app, 'job.json')) ?? {};
  const offer = readOffer(app);
  const evidence = readEvidence(app).evidence;
  const posting = postingSalary(app);
  const others = offersIn(workspace).filter((o) => path.resolve(o.app) !== path.resolve(app))
    .map((o) => ({ app: o.app, company: o.company, role: o.role, currency: o.offer.currency, annual: annualize(o.offer), deadline: o.offer.deadline ?? null }));
  const selection = readJsonIf(path.join(app, 'selection.json')) ?? {};
  return {
    app, company: job.company ?? null, role: job.role ?? null,
    lang: selection.lang ?? job.posting_language ?? 'en', country: job.location?.country ?? selection.country ?? null,
    offer, annual: annualize(offer),
    deadline: offer?.deadline ?? null,
    days_to_deadline: offer?.deadline ? Math.round((new Date(`${offer.deadline}T00:00:00Z`) - new Date(`${today()}T00:00:00Z`)) / 86400000) : null,
    posting_salary: posting ? { ...posting, shown: formatSalary(posting) } : null,
    evidence,
    other_offers: others,
    stored_expectation: knockoutSalary,
    pay_rights: payRights,
    missing: [
      ...(offer ? [] : ['offer (dossier offer set APP …)']),
      ...(evidence.length ? [] : ['salary evidence (dossier pay evidence APP add … — each with a source and a date)']),
      ...(knockoutSalary ? [] : ['the user\'s own target or walk-away figure (ask; never guess)']),
    ],
    rules: [
      'Every number in a draft comes from `offer`, `evidence` (cite its source and date), `posting_salary`, `other_offers` or `stored_expectation` — or the user says it now. Never a figure from memory, never a rounded-up guess.',
      'Never mention another offer\'s company or numbers unless the user says to; "I have another offer at a higher level" only if other_offers really has one.',
      'Ask for one or two things, in order of what the user said matters most; keep it warm, short and specific. Give a counter as a number from the user, not one dossier picked.',
      'No legal advice: clause questions are questions to the employer or to a lawyer/union, not conclusions.',
      'Never rank or judge an employer by whether it disclosed pay.',
    ],
  };
}
