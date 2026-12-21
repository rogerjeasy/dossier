// Scout criteria: what the user said they want from this careers page ("software engineer or full
// stack developer, Switzerland or Europe, junior to associate, Python, no Java"). The skill
// turns their words into this object; the code applies the hard filters, and `notes` (wishes no
// code can check) go to the job-screener.
//
// {
//   titles:     ["software engineer", "full stack developer"],   any one must match title/department
//   countries:  ["CH", "DE"],  regions: ["europe", "dach"],  cities: ["Zurich", "London"]
//   remote:     null | "only" | "also" | "exclude"   ("also": a remote role passes the location filter)
//   levels:     ["intern", "junior", "mid", "associate", "senior", "principal", "director"]
//   employment: ["full-time", "part-time", "internship", "working-student", "contract", "temporary"]
//   keywords:   ["python", "react|vue"]   every item must appear in the posting ("a|b" = either)
//   exclude:    ["java", "sales"]          none may appear in the title
//   posted_within_days: 14
//   notes:      "visa sponsorship; teams building AI agents"
// }
import { norm, hasTerm } from '../keywords.mjs';
import { countryCode } from './text.mjs';
import { levelsOf } from './rank.mjs';

export const LEVELS = ['intern', 'junior', 'mid', 'associate', 'senior', 'principal', 'director'];
export const EMPLOYMENT = ['full-time', 'part-time', 'internship', 'working-student', 'contract', 'temporary'];
export const REMOTE = ['only', 'also', 'exclude'];

const EU = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];
const EUROPE = [...EU, 'CH', 'UK', 'NO', 'IS', 'LI', 'RS', 'UA', 'AL', 'BA', 'ME', 'MK', 'MD'];
const MIDDLE_EAST = ['AE', 'SA', 'QA', 'IL', 'BH', 'KW', 'OM', 'JO', 'LB'];
const AFRICA = ['ZA', 'NG', 'KE', 'MA', 'EG', 'GH', 'TN', 'RW', 'SN', 'CI', 'CD', 'CG', 'ET', 'UG', 'TZ'];
const APAC = ['IN', 'JP', 'CN', 'HK', 'SG', 'KR', 'TW', 'AU', 'NZ', 'PH', 'VN', 'TH', 'MY', 'ID', 'PK', 'BD', 'LK'];
const LATAM = ['MX', 'BR', 'AR', 'CL', 'CO', 'PE', 'UY', 'CR'];

export const REGIONS = {
  europe: EUROPE, eu: EU, emea: [...EUROPE, ...MIDDLE_EAST, ...AFRICA, 'TR'],
  dach: ['DE', 'AT', 'CH'], benelux: ['BE', 'NL', 'LU'], nordics: ['DK', 'SE', 'NO', 'FI', 'IS'], uki: ['UK', 'IE'],
  'western europe': ['FR', 'DE', 'CH', 'AT', 'BE', 'NL', 'LU', 'UK', 'IE', 'IT', 'ES', 'PT', 'DK', 'SE', 'NO', 'FI'],
  'eastern europe': ['PL', 'CZ', 'SK', 'HU', 'RO', 'BG', 'RS', 'UA', 'HR', 'SI', 'EE', 'LV', 'LT'],
  'north america': ['US', 'CA'], americas: ['US', 'CA', ...LATAM], latam: LATAM,
  apac: APAC, asia: APAC.filter((c) => !['AU', 'NZ'].includes(c)), 'middle east': MIDDLE_EAST, africa: AFRICA,
};
const REGION_ALIASES = { 'european union': 'eu', 'dach region': 'dach', 'd-a-ch': 'dach', scandinavia: 'nordics', 'uk and ireland': 'uki', 'uk & ireland': 'uki',
  'asia pacific': 'apac', 'asia-pacific': 'apac', 'latin america': 'latam', 'south america': 'latam', na: 'north america', mena: 'middle east' };

// City spellings people (and careers sites) use for the same place.
const CITY_ALIASES = [
  ['zurich', 'zuerich', 'zurigo'], ['geneva', 'geneve', 'genf', 'ginevra'], ['lucerne', 'luzern'], ['basel', 'bale', 'basilea'], ['bern', 'berne', 'berna'],
  ['munich', 'munchen', 'muenchen'], ['cologne', 'koln', 'koeln'], ['vienna', 'wien'], ['brussels', 'bruxelles', 'brussel'], ['the hague', 'den haag'],
  ['new york', 'nyc', 'new york city'], ['bengaluru', 'bangalore'], ['mumbai', 'bombay'], ['warsaw', 'warszawa'], ['prague', 'praha'], ['lisbon', 'lisboa'],
  ['milan', 'milano'], ['rome', 'roma'], ['copenhagen', 'kobenhavn'], ['gothenburg', 'goteborg'], ['salt lake city', 'slc'], ['san francisco', 'sf', 'bay area'],
];

const LEVEL_WORDS = {
  intern: ['intern', 'internship', 'working student', 'werkstudent', 'trainee', 'apprentice', 'praktikum', 'stage', 'student'],
  junior: ['junior', 'jr', 'entry', 'entry level', 'graduate', 'new grad', 'grad', 'analyst', 'early career'],
  mid: ['mid', 'mid level', 'intermediate', 'experienced'],
  associate: ['associate'],
  senior: ['senior', 'sr'],
  principal: ['lead', 'staff', 'principal', 'tech lead', 'architect'],
  director: ['director', 'vp', 'vice president', 'head', 'manager', 'managing director', 'executive director'],
};

const EMPLOYMENT_WORDS = {
  'full-time': ['full time', 'fulltime', 'full_time', 'permanent', 'regular', 'festanstellung', 'vollzeit', 'cdi', 'temps plein'],
  'part-time': ['part time', 'parttime', 'part_time', 'teilzeit', 'temps partiel'],
  internship: ['intern', 'internship', 'praktikum', 'stage', 'stagiaire', 'trainee'],
  'working-student': ['working student', 'werkstudent', 'student job', 'job etudiant'],
  contract: ['contract', 'contractor', 'freelance', 'fixed term', 'befristet', 'cdd'],
  temporary: ['temporary', 'temp', 'seasonal', 'befristet'],
};

const list = (v) => (v == null ? [] : (Array.isArray(v) ? v : String(v).split(',')).map((x) => String(x).trim()).filter(Boolean));
const uniq = (a) => [...new Set(a)];
const lower = (s) => norm(s).trim();

function canonLevel(w) {
  const n = lower(w);
  for (const [k, words] of Object.entries(LEVEL_WORDS)) if (k === n || words.includes(n)) return k;
  return null;
}
function canonEmployment(w) {
  const n = lower(w).replace(/ /g, ' ');
  for (const [k, words] of Object.entries(EMPLOYMENT_WORDS)) if (lower(k) === n || words.includes(n)) return k;
  return null;
}
function canonRegion(w) {
  const n = String(w).toLowerCase().trim();
  const k = REGION_ALIASES[n] ?? n;
  return REGIONS[k] ? k : null;
}

/** Clean, canonical criteria (or null when nothing is set). Unknown words are reported, not dropped silently. */
export function normalizeCriteria(raw = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const warnings = [];
  const countries = [];
  const regions = [];
  for (const c of list(raw.countries)) {
    const r = canonRegion(c);
    if (r) { regions.push(r); continue; }
    const cc = countryCode(c);
    if (cc) countries.push(cc); else warnings.push(`unknown country "${c}"`);
  }
  for (const r of list(raw.regions)) { const k = canonRegion(r); if (k) regions.push(k); else warnings.push(`unknown region "${r}"`); }
  const levels = [];
  for (const l of list(raw.levels)) { const k = canonLevel(l); if (k) levels.push(k); else warnings.push(`unknown level "${l}"`); }
  const employment = [];
  for (const e of list(raw.employment)) { const k = canonEmployment(e); if (k) employment.push(k); else warnings.push(`unknown employment type "${e}"`); }
  const remote = raw.remote == null || raw.remote === '' ? null : String(raw.remote).toLowerCase();
  if (remote && !REMOTE.includes(remote)) warnings.push(`remote must be ${REMOTE.join('|')}`);
  const days = raw.posted_within_days == null || raw.posted_within_days === '' ? null : Number(raw.posted_within_days);
  if (days != null && !(days > 0 && days < 3650)) warnings.push('posted_within_days must be a number of days');
  const c = {
    titles: uniq(list(raw.titles ?? raw.roles)),
    countries: uniq(countries),
    regions: uniq(regions),
    cities: uniq(list(raw.cities)),
    remote: REMOTE.includes(remote) ? remote : null,
    levels: uniq(levels),
    employment: uniq(employment),
    keywords: uniq(list(raw.keywords)),
    exclude: uniq(list(raw.exclude)),
    posted_within_days: days > 0 && days < 3650 ? Math.round(days) : null,
    notes: raw.notes ? String(raw.notes).replace(/\s+/g, ' ').trim().slice(0, 1500) : null,
  };
  return { criteria: isEmpty(c) ? null : c, warnings };
}

export function isEmpty(c) {
  return !c || (['titles', 'countries', 'regions', 'cities', 'levels', 'employment', 'keywords', 'exclude'].every((k) => !c[k]?.length) && !c.remote && !c.posted_within_days && !c.notes);
}

/** Override `base` key by key (a key present in `over` replaces the base one). */
export function mergeCriteria(base, over) {
  if (!over) return base ?? null;
  if (!base) return over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) if (Array.isArray(v) ? v.length : v != null) out[k] = v;
  return out;
}

/** Every country code the location criteria allow (countries ∪ expanded regions). */
export function allowedCountries(c) {
  return uniq([...(c?.countries ?? []), ...(c?.regions ?? []).flatMap((r) => REGIONS[r] ?? [])]);
}

// ------------------------------------------------------------------ titles

// Multi-word phrases first, then single-word synonyms → one canonical token.
const PHRASES = [
  [/\bfull ?stack\b/g, 'fullstack'], [/\bfront ?end\b/g, 'frontend'], [/\bback ?end\b/g, 'backend'], [/\bmachine learning\b/g, 'ml'],
  [/\bartificial intelligence\b/g, 'ai'], [/\bsite reliability\b/g, 'sre'], [/\bdata science\b/g, 'datascience'], [/\bdata scientists?\b/g, 'datascience'],
  [/\bdev ?ops\b/g, 'devops'], [/\bml ?ops\b/g, 'mlops'], [/\bgen ?ai\b/g, 'genai'], [/\bgenerative ai\b/g, 'genai'], [/\bquantitative\b/g, 'quant'],
  [/\bsoftwareentwickler(in)?\b/g, 'software engineer'], [/\bsoftware ?ingenieur(in)?\b/g, 'software engineer'], [/\bingenieur logiciel\b/g, 'software engineer'],
  [/\bdeveloppeur\b/g, 'engineer'], [/\bentwickler(in)?\b/g, 'engineer'], [/\bswe\b/g, 'software engineer'], [/\bsde\b/g, 'software engineer'],
];
const SYN = {
  developer: 'engineer', developers: 'engineer', engineering: 'engineer', engineers: 'engineer', programmer: 'engineer', programmers: 'engineer', dev: 'engineer', devs: 'engineer',
  scientist: 'scientist', scientists: 'scientist', analysts: 'analyst', architects: 'architect', strats: 'quant', strat: 'quant', strategist: 'quant',
  web: 'web', apps: 'app', application: 'app', applications: 'app', mobile: 'mobile',
};
const STOP = new Set(['and', 'or', 'of', 'the', 'a', 'an', 'for', 'in', 'at', 'with', 'role', 'roles', 'position', 'positions', 'job', 'jobs', 'm', 'f', 'd', 'w', 'x', 'h']);

export function titleTokens(text) {
  let s = lower(text);
  for (const [re, rep] of PHRASES) s = s.replace(re, rep);
  return new Set(s.split(' ').filter((w) => w && !STOP.has(w)).map((w) => SYN[w] ?? w));
}

/** Does a wanted title ("full stack developer") match a listing's title + department? */
export function titleMatches(wanted, title, department = '') {
  const want = titleTokens(wanted);
  if (!want.size) return false;
  const have = titleTokens(`${title} ${department}`);
  return [...want].every((w) => have.has(w));
}

// ------------------------------------------------------------------ listing checks

function cityForms(city) {
  const n = lower(city);
  const group = CITY_ALIASES.find((g) => g.includes(n));
  return group ?? [n];
}

const isRemote = (l) => Boolean(l.remote === 'remote' || l.remote === true || /\bremote\b|home ?office|work from home|wfh/i.test(`${l.location?.text ?? ''} ${(l.location?.others ?? []).join(' ')} ${l.title ?? ''}`));

function employmentOf(l) {
  const t = lower(`${l.employment ?? ''} ${l.title ?? ''}`);
  const out = [];
  for (const [k, words] of Object.entries(EMPLOYMENT_WORDS)) if (words.some((w) => hasTerm(` ${t} `, w))) out.push(k);
  return out;
}

/**
 * Check one listing. stage "meta" (title/location/metadata only) or "full" (posting text
 * known: keywords too). Returns {ok, met: [...], missed: [...], pending: [...]} — `pending`
 * criteria can't be checked yet and don't fail the listing.
 */
export function matchListing(l, c, { now = new Date() } = {}) {
  const res = { ok: true, met: [], missed: [], pending: [] };
  if (!c) return res;
  const miss = (m) => { res.ok = false; res.missed.push(m); };
  const title = l.title ?? '';
  const dept = l.department ?? '';

  if (c.titles.length) {
    const hit = c.titles.find((t) => titleMatches(t, title, dept));
    if (hit) res.met.push(`title: ${hit}`); else miss('title');
  }
  if (c.exclude.length) {
    const titleN = norm(`${title} ${dept}`);
    const bad = c.exclude.filter((x) => hasTerm(titleN, x));
    if (bad.length) miss(`excluded: ${bad.join(', ')}`);
  }

  const remote = isRemote(l);
  if (c.remote === 'only' && !remote) miss('not remote');
  if (c.remote === 'exclude' && remote) miss('remote');
  const allowed = allowedCountries(c);
  if (allowed.length || c.cities.length) {
    const cc = l.location?.country ?? countryCode(l.location?.text);
    const locText = ` ${lower([l.location?.text, ...(l.location?.others ?? [])].join(' '))} `;
    // Multi-location postings: any of its locations may satisfy the criteria; name the one that did.
    const places = [{ text: l.location?.text ?? '', cc }, ...(l.location?.others ?? []).map((o) => ({ text: o, cc: countryCode(o) }))];
    const cityHit = c.cities.find((city) => cityForms(city).some((f) => locText.includes(` ${f} `)));
    const countryHit = allowed.length ? places.find((p) => p.cc && allowed.includes(p.cc)) : null;
    if (cityHit) res.met.push(`city: ${cityHit}`);
    else if (countryHit) res.met.push(`country: ${countryHit.cc}${countryHit !== places[0] ? ` (${countryHit.text})` : ''}`);
    else if (remote && c.remote === 'also') res.met.push('remote');
    else if (!cc && !l.location?.text) res.pending.push('location');
    else miss('location');
  } else if (c.remote === 'only' && remote) res.met.push('remote');

  if (c.levels.length) {
    // A posting open at several levels passes when any of them is wanted.
    const levels = levelsOf(l);
    const hit = levels.find((x) => c.levels.includes(x));
    if (!levels.length) res.pending.push('level');
    else if (hit) res.met.push(`level: ${hit}`);
    else miss(`level: ${levels.join('/')}`);
  }
  if (c.employment.length) {
    const kinds = employmentOf(l);
    if (!kinds.length) res.pending.push('employment');
    else if (kinds.some((k) => c.employment.includes(k) || (k === 'working-student' && c.employment.includes('part-time')))) res.met.push(`employment: ${kinds.join('/')}`);
    else miss(`employment: ${kinds.join('/')}`);
  }
  if (c.posted_within_days) {
    const at = Date.parse(l.posted_at ?? '');
    if (!Number.isFinite(at)) res.pending.push('posted date');
    else if ((now.getTime() - at) / 86400000 <= c.posted_within_days) res.met.push('recent');
    else miss('posted too long ago');
  }
  if (c.keywords.length) {
    const text = l.description;
    if (!text) res.pending.push('keywords');
    else {
      const body = norm(`${title} ${dept} ${(l.skills ?? []).join(' ')} ${text}`);
      const lacking = c.keywords.filter((k) => !k.split('|').some((alt) => hasTerm(body, alt.trim(), { stem: true })));
      if (lacking.length) miss(`lacks: ${lacking.join(', ')}`); else res.met.push(`keywords: ${c.keywords.join(', ')}`);
    }
  }
  return res;
}

/** Short human labels for the board and the terminal ("Software engineer · CH, Europe · junior–associate"). */
export function describeCriteria(c) {
  if (!c) return [];
  const out = [];
  if (c.titles.length) out.push({ key: 'titles', label: c.titles.join(' / ') });
  const loc = [...c.cities, ...c.countries, ...c.regions.map((r) => r.replace(/\b\w/g, (x) => x.toUpperCase()))];
  if (loc.length) out.push({ key: 'location', label: loc.join(', ') + (c.remote === 'also' ? ' or remote' : '') });
  if (c.remote === 'only') out.push({ key: 'remote', label: 'Remote only' });
  if (c.remote === 'exclude') out.push({ key: 'remote', label: 'No remote' });
  if (c.levels.length) out.push({ key: 'levels', label: c.levels.join(', ') });
  if (c.employment.length) out.push({ key: 'employment', label: c.employment.join(', ') });
  if (c.keywords.length) out.push({ key: 'keywords', label: `mentions ${c.keywords.map((k) => k.replace(/\|/g, ' or ')).join(', ')}` });
  if (c.exclude.length) out.push({ key: 'exclude', label: `not ${c.exclude.join(', ')}` });
  if (c.posted_within_days) out.push({ key: 'posted', label: `last ${c.posted_within_days} days` });
  if (c.notes) out.push({ key: 'notes', label: c.notes });
  return out;
}

/**
 * CLI flags → raw criteria. --criteria takes JSON (or @file); single flags override its keys:
 * --titles --countries --regions --cities --remote --levels --employment --keywords --exclude
 * --posted-within --notes. Returns null when no criteria flag was given.
 */
export function criteriaFromFlags(flags, readFile) {
  let raw = null;
  if (typeof flags.criteria === 'string') {
    const src = flags.criteria.startsWith('@') ? readFile(flags.criteria.slice(1)) : flags.criteria;
    try { raw = JSON.parse(src); } catch (e) { throw new Error(`--criteria is not valid JSON (${e.message})`); }
  }
  const map = { titles: 'titles', roles: 'titles', countries: 'countries', regions: 'regions', cities: 'cities', remote: 'remote', levels: 'levels',
    employment: 'employment', keywords: 'keywords', exclude: 'exclude', 'posted-within': 'posted_within_days', notes: 'notes' };
  for (const [flag, key] of Object.entries(map)) {
    if (typeof flags[flag] === 'string') { raw = raw ?? {}; raw[key] = flags[flag]; }
  }
  return raw;
}
