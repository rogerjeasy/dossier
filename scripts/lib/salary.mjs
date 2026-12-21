// Salary figures in postings (parseSalary), the per-application salary evidence pack
// (APP/salary.json) and the pay-rights card (references/pay-rights.yaml).
// Dossier never invents or fetches a number: every figure here was in a posting or was
// added by the user (or the offer skill) with a source and a date.
import fs from 'node:fs';
import path from 'node:path';
import { PLUGIN_ROOT, UserError, readJsonIf, writeJson, readYaml, today } from './util.mjs';

// ---------------------------------------------------------------------------------------
// parseSalary

const CURRENCY = [
  // [pattern, code] — longest first so "US$" wins over "$".
  [/^(?:us\$|usd)$/i, 'USD'], [/^(?:c\$|ca\$|cad)$/i, 'CAD'], [/^(?:a\$|aud)$/i, 'AUD'],
  [/^(?:chf|sfr\.?|fr\.)$/i, 'CHF'], [/^(?:eur|euro|euros|€)$/i, 'EUR'], [/^(?:gbp|£)$/i, 'GBP'],
  [/^\$$/, 'USD'], [/^sek$/i, 'SEK'], [/^dkk$/i, 'DKK'], [/^nok$/i, 'NOK'], [/^(?:pln|zł)$/i, 'PLN'],
  [/^kr\.?$/i, 'KR'],
];
const CUR_SRC = String.raw`US\$|C\$|CA\$|A\$|USD|CAD|AUD|CHF|SFr\.?|Fr\.|EUR|Euros?|€|GBP|£|\$|SEK|DKK|NOK|PLN|zł|kr\.?`;
// 120'000 · 120’000 · 120.000 · 120,000 · 120 000 (incl. no-break / thin spaces) · 120000 · 45.50 · 60k
const NUM_SRC = String.raw`\d{1,3}(?:['’\u2019 \u00a0\u202f.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d+)?`;
const AMOUNT = new RegExp(
  String.raw`(?:(${CUR_SRC})\s?)?(${NUM_SRC})(?:\s?([kK](?![a-zA-Z])|Tsd\.?|Tausend|mila|mille))?(?:\s?(${CUR_SRC})(?![a-zA-Z]))?`,
  'g',
);
const KEYWORD = /salar|gehalt|lohn|verg(?:ü|ue)tung|entgelt|salaire|r(?:é|e)mun(?:é|e)ration|r(?:é|e)tribution|stipendio|retribuzione|\bral\b|compensation|\bpay\b|wage|brutto|gross|\bbase\b/i;
const RANGE_GAP = /^\s*(?:-|–|—|to|bis|à|a|au|and|und|et|e|y|till)\s*$/i;
const UP_TO = /(?<![\p{L}])(?:up to|max(?:imum|\.)?|bis zu|bis|höchstens|jusqu['’]?\s?à|au maximum|fino a|massimo|max)\s*$/iu;
const FROM = /(?<![\p{L}])(?:from|starting (?:at|from)|at least|min(?:imum|\.)?|ab|mindestens|à partir de|au moins|dès|a partire da|minimo|da)\s*$/iu;
const NOT_MONEY_AFTER = /^\s*\+?\s*(?:%|percent|prozent|pour ?cent|per ?cento|years?|yrs?|jahre?n?|ans?\b|anni|months?\b|monat|mois|mesi|hours?\s*(?:per|a|\/)\s*week|stunden|heures|ore|employees|people|persons?|staff|team\b|teams|members|colleagues|engineers|headcount|fte\b|mitarbeiter|mitarbeitende|kolleg|collaborat(?:eurs?|rices?|ori)|personen|personnes|persone|users|customers|clients|kunden|clienti|utenti|countries|offices|mitarbeit|salari(?:é|e)s|dipendenti|\+?\s*years|days?|tage|jours|giorni|mensilit|monatsl|monatsgeh|e?\s*mois|th\b)/i;

const PERIODS = [
  ['hour', /(?:\/\s?(?:h|hr|hour|std|stunde|heure|ora)\b|per hour|an hour|hourly|pro stunde|stundenlohn|stundensatz|de l['’]heure|par heure|taux horaire|all['’]ora|orari[oa]|tariffa oraria)/i],
  ['day', /(?:\/\s?(?:day|tag|jour|giorno)\b|per day|a day|daily rate|day rate|tagessatz|pro tag|par jour|tjm|al giorno|giornalier)/i],
  ['month', /(?:\/\s?(?:mo|month|monat|mois|mese)\b|per month|a month|monthly|monatlich|pro monat|im monat|par mois|mensuel(?:le)?|al mese|mensil[ei](?!t))/i],
  ['year', /(?:\/\s?(?:yr|year|jahr|an|anno|annum|a)\b|per year|a year|per annum|p\.\s?a\.|annual(?:ly)?|yearly|j(?:ä|ae)hrlich|pro jahr|im jahr|jahresgehalt|jahreslohn|brutto(?:jahres)|par an\b|annuel(?:le)?|brut annuel|all['’]anno|annu[oa]|\bral\b)/i],
];

const MONTHS_RE = [
  /\b(1[3-5])\s*\.?\s*(?:monatsl(?:ö|oe)hne?|monatsgeh(?:ä|ae)lt(?:er)?|monatssal(?:ä|ae)r(?:e|ien)?|geh(?:ä|ae)lter|l(?:ö|oe)hne)/i,
  /\b(1[3-5])\s*(?:e|ème|eme)\s+mois\b|\b(1[3-5])\s+(?:salaires|mois de salaire)\b/i,
  /\b(1[3-5])\s*(?:mensilit(?:à|a))/i,
  /\b(1[3-5])th[- ](?:month|salary)\b|\b(1[3-5])\s+(?:monthly\s+)?(?:salaries|salary payments|payments|instalments|installments)\b/i,
  /(?:\bx|×)\s*(1[2-5])\b/i,
];

function currencyCode(tok, { country } = {}) {
  if (!tok) return null;
  const t = tok.trim();
  for (const [re, code] of CURRENCY) {
    if (re.test(t)) {
      if (code !== 'KR') return code;
      return { SE: 'SEK', DK: 'DKK', NO: 'NOK' }[String(country ?? '').toUpperCase()] ?? null;
    }
  }
  return null;
}

/** "120'000" / "120.000" / "120,000.50" / "1.234,56" / "45.50" → number. */
export function toNumber(s) {
  let t = String(s).replace(/['’\u2019 \u00a0\u202f]/g, '');
  const lastDot = t.lastIndexOf('.');
  const lastComma = t.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    const dec = lastDot > lastComma ? '.' : ',';
    const thou = dec === '.' ? ',' : '.';
    t = t.split(thou).join('').replace(dec, '.');
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? '.' : ',';
    const parts = t.split(sep);
    // Thousands separators: every group after the first has exactly 3 digits.
    if (parts.length > 1 && parts.slice(1).every((p) => p.length === 3)) t = parts.join('');
    else t = t.replace(sep, '.');
  }
  return Number(t);
}

/** The period word that comes first in `text` (so "p.a., paid in 13 monthly instalments" is a year). */
function periodNear(text) {
  let best = null;
  for (const [p, re] of PERIODS) {
    const m = text.match(re);
    if (m && (best == null || m.index < best.at)) best = { p, at: m.index };
  }
  return best?.p ?? null;
}

function monthsIn(text) {
  for (const re of MONTHS_RE) {
    const m = text.match(re);
    if (m) return Number(m.slice(1).find(Boolean));
  }
  if (/treizi(?:è|e)me mois|tredicesima/i.test(text)) return /quattordicesima/i.test(text) ? 14 : 13;
  return null;
}

// Not the job's pay: company-scale money ("$50M", "CHF 1.2 billion") …
const BIG_AFTER = /^\s?(?:[mb]|mn|mm|mio|mrd|mld|bn|bln|millions?|billions?|trillions?|milliards?|milliarden?|millionen?|milione|milioni|miliardo|miliardi|crores?|lakhs?)(?![\p{L}])/iu;
// … and money that sits next to a word for something other than the salary.
const NOT_PAY_CONTEXT = /(?<![\p{L}])(?:budgets?|stipends?|relocation|relocat(?:e|ing)|moving (?:allowance|costs?)|umzug\w*|d[ée]m[ée]nagement|trasloco|funding|funded|raised|raising|financing|finanzierung\w*|seed round|series [a-f]|revenues?|turnover|ums(?:a|ä)tz\w*|chiffre d['’]affaires|fatturato|assets|aum|under management|verm(?:ö|oe)gen\w*|equity|stock options?|stock grants?|shares|rsus?|sign(?:ing|-on| on)(?:[- ]bonus)?|joining bonus|welcome bonus|antrittspr(?:ä|ae)mie|prime d['’](?:arriv[ée]e|embauche)|valuation|valued at|bewertung|market cap\w*|prize money|referral bonus)(?![\p{L}])/iu;
// Clause boundaries: the context of a figure stops at punctuation or a conjunction.
const CLAUSE = /[.;!?•|+()[\]{}]|,\s|\s[-–—]\s|\s(?:and|plus|und|sowie|et|e|y|with|mit|avec|con)\s/gi;
// Words that make a line about pay. A figure needs one on its own line (near it) or the line before.
const PAY_EXTRA = /\bote\b|\brange\b|\btotal comp|per (?:year|annum|hour|month|day|week)|\bp\.\s?a\.|\bnet\b|\blordo\b|\bbrut\b/i;
const MAJOR = new Set(['CHF', 'EUR', 'USD', 'GBP', 'CAD', 'AUD']);
const MAX_INPUT = 30000;

function hasPayWord(text) {
  return KEYWORD.test(text) || PAY_EXTRA.test(text) || PERIODS.some(([, re]) => re.test(text));
}

function lastClause(text) {
  let at = 0;
  for (const m of text.matchAll(CLAUSE)) at = m.index + m[0].length;
  return text.slice(at);
}
function firstClause(text) {
  CLAUSE.lastIndex = 0;
  const m = CLAUSE.exec(text);
  CLAUSE.lastIndex = 0;
  return m ? text.slice(0, m.index) : text;
}

/** Is `v` a believable pay figure for the period? (SEK/NOK/DKK/PLN… allow ~10× larger numbers.) */
function plausible(v, period, currency) {
  if (v == null) return true;
  const f = currency == null || MAJOR.has(currency) ? 1 : 10;
  const [lo, hi] = {
    year: [1000, 5e6 * f], month: [1000, 5e5 * f], day: [20, 1e4 * f], hour: [10, 500 * f],
  }[period] ?? [10, 5e6 * f];
  return v >= lo && v <= hi;
}

/**
 * Every salary figure in a text, in order. Each: {min, max, currency, period, months?, raw}.
 * A figure needs a pay word (salary, Gehalt, salaire, RAL, OTE, per year, …) near it on the
 * same line or on the line before — even with a currency — and a currency next to it, or (for a
 * bare number) ≥ 1,000 or a "k". "bis zu 90 000 EUR" → {min: null, max: 90000};
 * "ab 80'000" → {min: 80000, max: null}. Company money is never pay: "$50M", "CHF 1.2 billion",
 * and figures next to budget, stipend, relocation, funding, revenue, assets, equity, sign-on
 * bonus, AUM or valuation are skipped, as are figures implausible for their period.
 * A short one-line text that is just a figure ("€60k–75k") needs no pay word; nor does any
 * text with options.figure = true (a figure the user typed as a salary).
 * period: year | month | day | hour | null (not stated). months: 13/14 when the posting says
 * "13 Monatslöhne", "13th month", "13 mensilità". RAL (Italy) means gross per year.
 * options.country helps with "kr" (SE/DK/NO). Only the first 30,000 characters are read.
 */
export function parseSalaries(text, options = {}) {
  const src = String(text ?? '').slice(0, MAX_INPUT);
  const trimmed = src.trim();
  const standalone = options.figure === true || (!trimmed.includes('\n') && trimmed.length <= 40);
  const results = [];
  let srcMonths;
  const monthsOfSrc = () => (srcMonths === undefined ? (srcMonths = monthsIn(src)) : srcMonths);
  const lines = src.split(/\n+/);
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    if (!/\d/.test(line)) continue;
    let prevPay;
    const prevHasPay = () => (prevPay === undefined ? (prevPay = li > 0 && hasPayWord(lines[li - 1])) : prevPay);
    let linePeriod;
    const periodOfLine = () => (linePeriod === undefined ? (linePeriod = periodNear(line)) : linePeriod);
    let lineMonths;
    const monthsOfLine = () => (lineMonths === undefined ? (lineMonths = monthsIn(line)) : lineMonths);
    const payNear = (start, end) => standalone || prevHasPay() || hasPayWord(line.slice(Math.max(0, start - 150), end + 80));

    const amounts = [];
    for (const m of line.matchAll(AMOUNT)) {
      const [raw, pre, num, mult, post] = m;
      const start = m.index;
      const end = start + raw.length;
      const after = line.slice(end, end + 25);
      let value = toNumber(num);
      if (!Number.isFinite(value) || value <= 0) continue;
      if (mult) value *= 1000;
      const hasCur = Boolean(pre || post);
      const cur = currencyCode(pre, options) ?? currencyCode(post, options);
      // Not money: percentages, years of experience, head counts, "13 Monatslöhne", calendar years.
      if (!hasCur && NOT_MONEY_AFTER.test(after)) continue;
      if (!hasCur && !mult && /^(?:19|20)\d{2}$/.test(num)) continue;
      // Millions and billions are company money, never a salary.
      const big = !mult && BIG_AFTER.test(after);
      // A bare number counts only next to a pay word (and only if it looks like a salary),
      // or as one end of a range whose other end has a currency.
      const pay = payNear(start, end);
      const ok = !big && pay && (hasCur || value >= 1000 || Boolean(mult));
      amounts.push({ value, cur, start, end, ok, big, mult: Boolean(mult) });
    }
    for (let i = 0; i < amounts.length; i++) {
      const a = amounts[i];
      const b = amounts[i + 1];
      const before = line.slice(Math.max(0, a.start - 30), a.start);
      let fig;
      if (b && (a.ok || b.ok) && RANGE_GAP.test(line.slice(a.end, b.start)) && (b.cur == null || a.cur == null || a.cur === b.cur)) {
        i++;
        if (a.big || b.big) continue;
        let lo = a.value;
        const hi = b.value;
        // "60–75k", "€60k–75k": a bare first number takes the second one's multiplier.
        if (!a.mult && b.mult && lo < 1000) lo *= 1000;
        fig = { min: Math.min(lo, hi), max: Math.max(lo, hi), currency: a.cur ?? b.cur ?? null, start: a.start, end: b.end, prev: amounts[i - 2], next: amounts[i + 1] };
      } else if (!a.ok) {
        continue;
      } else {
        fig = { min: a.value, max: a.value, currency: a.cur, start: a.start, end: a.end, prev: amounts[i - 1], next: b };
        if (UP_TO.test(before)) fig.min = null;
        else if (FROM.test(before)) fig.max = null;
      }
      // The clause around the figure (bounded by the neighbouring figures) must not name
      // something other than pay: "$5,000 relocation", "a budget of €2,000", "€500k in equity".
      const ctxBefore = lastClause(line.slice(Math.max(fig.prev?.end ?? 0, fig.start - 40), fig.start));
      const ctxAfter = firstClause(line.slice(fig.end, Math.min(fig.next?.start ?? line.length, fig.end + 40)));
      if (NOT_PAY_CONTEXT.test(ctxBefore) || NOT_PAY_CONTEXT.test(ctxAfter)) continue;
      let currency = fig.currency;
      // RAL = retribuzione annua lorda (Italy): the currency is the euro when not written.
      if (!currency && /\bral\b/i.test(line)) currency = 'EUR';
      const around = line.slice(Math.max(0, fig.start - 40), Math.min(line.length, fig.end + 60));
      let period = periodNear(line.slice(fig.end, fig.end + 60)) ?? periodNear(around);
      const ok = (p) => plausible(fig.min, p, currency) && plausible(fig.max, p, currency);
      if (period == null) {
        // A period stated elsewhere on the line applies only if the figure fits it.
        const lp = periodOfLine();
        period = lp && ok(lp) ? lp : null;
      }
      if (!ok(period)) continue;
      const months = monthsOfLine() ?? monthsOfSrc();
      results.push({
        min: fig.min, max: fig.max, currency, period,
        ...(months ? { months } : {}),
        raw: line.slice(fig.start, fig.end).trim(),
      });
    }
  }
  return results;
}

/** The first salary range in a text (else the first figure), or null. */
export function parseSalary(text, options = {}) {
  const all = parseSalaries(text, options);
  return all.find((s) => s.min != null && s.max != null && s.min !== s.max) ?? all[0] ?? null;
}

/** One-line rendering: "CHF 120,000–140,000 per year (13 months)". */
export function formatSalary(s) {
  if (!s) return '';
  const n = (x) => (x == null ? '' : x.toLocaleString('en-US'));
  const amount = s.min != null && s.max != null
    ? (s.min === s.max ? n(s.min) : `${n(s.min)}–${n(s.max)}`)
    : s.max != null ? `up to ${n(s.max)}` : `from ${n(s.min)}`;
  return `${s.currency ? `${s.currency} ` : ''}${amount}${s.period ? ` per ${s.period}` : ''}${s.months ? ` (${s.months} months)` : ''}`;
}

// ---------------------------------------------------------------------------------------
// Salary evidence pack: APP/salary.json

export const evidencePath = (app) => path.join(app, 'salary.json');

export function readEvidence(app) {
  return readJsonIf(evidencePath(app)) ?? { version: 1, evidence: [] };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function validDate(s) {
  if (!DATE.test(String(s ?? ''))) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * Add one figure. Refuses without a source and a date: dossier keeps no number whose origin
 * the user can't check. `source` is a URL (preferred) or a short description of where it came
 * from ("recruiter call", "posting"). Returns the stored entry.
 */
export function addEvidence(app, { figure, source, date, note = null, kind = null, country = null, now = today() } = {}) {
  const fig = String(figure ?? '').trim();
  const src = String(source ?? '').trim();
  if (!fig) throw new UserError('--figure is required (the number as the source states it, e.g. "CHF 110\'000–125\'000 per year")');
  if (!/\d/.test(fig)) throw new UserError('--figure must contain the number itself');
  if (!src || src === 'true') throw new UserError('every figure needs --source (a URL, or where it came from) — dossier never keeps a number without one');
  if (!date || date === true) throw new UserError('every figure needs --date YYYY-MM-DD (when the source published or said it)');
  if (!validDate(String(date))) throw new UserError(`--date must be a real date YYYY-MM-DD (got "${date}")`);
  if (String(date) > now) throw new UserError(`--date ${date} is in the future`);
  const doc = readEvidence(app);
  const ids = new Set(doc.evidence.map((e) => e.id));
  let n = doc.evidence.length + 1;
  while (ids.has(`e${n}`)) n++;
  const isUrl = /^https?:\/\/\S+$/i.test(src);
  const entry = {
    id: `e${n}`, figure: fig, parsed: parseSalary(fig, { country, figure: true }) ?? null,
    source: src, source_kind: isUrl ? 'url' : 'note', date: String(date),
    ...(kind ? { kind } : {}), ...(note ? { note } : {}), added: now,
  };
  doc.evidence.push(entry);
  writeJson(evidencePath(app), doc);
  return entry;
}

export function removeEvidence(app, id) {
  const doc = readEvidence(app);
  const before = doc.evidence.length;
  doc.evidence = doc.evidence.filter((e) => e.id !== id);
  if (doc.evidence.length === before) throw new UserError(`no evidence entry "${id}" (see: dossier pay evidence APP list)`);
  writeJson(evidencePath(app), doc);
  return doc;
}

// ---------------------------------------------------------------------------------------
// Pay rights (references/pay-rights.yaml)

let rightsCache = null;
export function loadPayRights() {
  rightsCache ??= readYaml(path.join(PLUGIN_ROOT, 'references', 'pay-rights.yaml'));
  return rightsCache;
}

const NORDIC = new Set(['SE', 'DK', 'NO', 'FI']);
const LANGS = ['en', 'fr', 'de', 'it'];

/** Default template language for a country (the user may override with --lang). */
function defaultLang(code) {
  return { DE: 'de', AT: 'de', FR: 'fr', IT: 'it', LU: 'fr', BE: 'fr' }[code] ?? 'en';
}

/**
 * The pay-rights card for a country: what applies, what the user can ask for, the range-request
 * template in `lang`. `posting` = parsed posting salary (or null when the posting has none),
 * `state` = US state code. Never legal advice.
 */
export function payRightsCard(country, { lang = null, posting, state = null, company = null, role = null } = {}) {
  const data = loadPayRights();
  let code = String(country ?? '').toUpperCase();
  if (code === 'GB') code = 'UK';
  const c = data.countries?.[code];
  if (!c) {
    throw new UserError(`no pay-rights data for "${country}" — known: ${Object.keys(data.countries ?? {}).join(', ')}. Say so to the user and offer the generic range request (--lang).`);
  }
  const l = LANGS.includes(lang) ? lang : defaultLang(code);
  const tpl = data.templates?.range_request?.[l] ?? data.templates?.range_request?.en;
  const rolePhrase = role
    ? { en: `the ${role} role`, de: `die Stelle als ${role}`, fr: `le poste de ${role}`, it: `la posizione di ${role}` }[l]
    : { en: 'this role', de: 'diese Stelle', fr: 'ce poste', it: 'questa posizione' }[l];
  const fillTpl = (s) => {
    let t = String(s ?? '');
    if (!role) t = t.replace(/\s*[—–-]\s*\{role\}/g, '');
    return t.replaceAll('{role_phrase}', rolePhrase).replaceAll('{role}', role ?? '').replaceAll('{company}', company ?? '');
  };
  const card = {
    country: code, name: c.name, eu: Boolean(c.eu), status: c.status, status_label: data.status_labels?.[c.status] ?? c.status,
    as_of: c.as_of ?? null, verified_at: data.verified_at,
    applies: c.applies ?? [],
    can_ask: c.can_ask ?? [],
    salary_history: c.salary_history ?? { asking_banned: 'unknown' },
    ...(c.expected ? { expected: c.expected } : {}),
    uncertain: c.uncertain ?? [],
    notes: c.notes ?? null,
    sources: c.sources ?? [],
  };
  if (c.eu) card.eu_directive = { name: data.eu_directive?.name, article_5: data.eu_directive?.article_5, deadline: data.eu_directive?.transposition_deadline, direct_effect_note: data.eu_directive?.direct_effect_note };
  if (code === 'US') {
    const st = state ? String(state).toUpperCase() : null;
    const hit = st ? (c.states ?? []).find((s) => s.code === st) : null;
    card.state = st ? (hit ?? { code: st, listed: false, note: 'This state is not in dossier\'s list — check the state labour department before relying on anything.' }) : null;
    card.states = (c.states ?? []).map((s) => s.code);
  }
  if (posting !== undefined) {
    card.posting = posting
      ? { salary: posting, shown: formatSalary(posting) }
      : { salary: null, shown: null, note: c.posting_missing_note ?? 'The posting shows no salary. You can ask for the range (template below).' };
  }
  // Swiss German writes "ss" for "ß".
  const swiss = (t) => (code === 'CH' && l === 'de' ? t.replaceAll('ß', 'ss') : t);
  card.template = { lang: l, subject: swiss(fillTpl(tpl?.subject)), text: swiss(fillTpl(tpl?.text)) };
  if (NORDIC.has(code)) card.template_note = 'Nordic postings are usually in English or the local language; dossier has templates in en/fr/de/it only.';
  card.disclaimer = data.disclaimer;
  return card;
}

/** Plain-text rendering of a card. */
export function payRightsText(card) {
  const lines = [
    `Pay rights — ${card.name} (${card.country}) · ${card.status_label}${card.as_of ? ` · as of ${card.as_of}` : ''}`,
    '',
  ];
  if (card.posting) lines.push(card.posting.shown ? `Posting shows: ${card.posting.shown}` : `Posting: ${card.posting.note}`, '');
  if (card.applies.length) lines.push('What applies:', ...card.applies.map((a) => `  - ${a}`), '');
  if (card.can_ask.length) lines.push('What you can ask for:', ...card.can_ask.map((a) => `  - ${a}`), '');
  const h = card.salary_history;
  lines.push(`Salary-history questions: ${h.asking_banned === true ? 'employers may not ask' : h.asking_banned === false ? 'not banned' : 'unclear'}${h.note ? ` — ${h.note}` : ''}`, '');
  if (card.state) lines.push(`State ${card.state.code}: ${card.state.rule ?? card.state.note}${card.state.effective ? ` (effective ${card.state.effective})` : ''}`, '');
  if (card.uncertain.length) lines.push('Uncertain:', ...card.uncertain.map((u) => `  - ${u}`), '');
  lines.push(`Range request (${card.template.lang}):`, `  Subject: ${card.template.subject}`, ...card.template.text.split('\n').map((t) => `  ${t}`), '');
  if (card.sources.length) lines.push('Sources:', ...card.sources.map((s) => `  - ${s}`), '');
  lines.push(card.disclaimer);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------
// Numbers in a draft (negotiation email, call notes) — money-aware: "CHF 120'000", "120k",
// "120.000" and "120000" are the same number.

const DRAFT_NUM = new RegExp(String.raw`(?<![\p{L}\d])(${NUM_SRC})(?:\s?([kK])(?![\p{L}]))?`, 'gu');

/** Every number in a text as a value (thousand separators and "k" resolved). */
export function numbersOf(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(DRAFT_NUM)) {
    let v = toNumber(m[1]);
    if (!Number.isFinite(v)) continue;
    if (m[2]) v *= 1000;
    out.push({ value: v, raw: m[0].trim() });
  }
  return out;
}

/**
 * Every number in `text` must appear in `allowedText` (facts, profile, the user's words) or in
 * `allow` (numbers the user just said). Returns {errors[], checked}.
 */
export function checkNumbers(text, allowedText, { allow = [], where = 'draft' } = {}) {
  const ok = new Set(numbersOf(allowedText).map((n) => n.value));
  for (const a of allow) for (const n of numbersOf(a)) ok.add(n.value);
  const errors = [];
  const seen = new Set();
  const nums = numbersOf(text);
  for (const n of nums) {
    if (ok.has(n.value) || seen.has(n.value)) continue;
    seen.add(n.value);
    errors.push(`${where}: "${n.raw}" is not in the offer, the evidence pack, the posting or the user's stored answers — use only their numbers (or pass --allow if the user just said it)`);
  }
  return { errors, checked: nums.length };
}
