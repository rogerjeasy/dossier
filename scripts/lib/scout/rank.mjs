// Deterministic pre-ranking of careers-page listings against the master profile.
// Cheap and explainable: it decides which roles are worth an LLM screen, never the verdict.
import { loc, variants } from '../util.mjs';
import { knownSkills, usable, ENTRY_SECTIONS } from '../profile.mjs';
import { monthIndex } from '../dates.mjs';
import { norm, hasTerm } from '../keywords.mjs';
import { countryCode } from './text.mjs';
import { matchListing, allowedCountries } from './criteria.mjs';

// Role families: title/department phrases. A profile "has" a family when its own titles,
// tags or skills mention it; a listing scores when its title/department does.
export const FAMILIES = {
  software: ['software engineer', 'software developer', 'software engineering', 'developer', 'full stack', 'fullstack', 'backend', 'back end', 'frontend', 'front end',
    'platform engineer', 'devops', 'sre', 'site reliability', 'cloud engineer', 'infrastructure engineer', 'application developer', 'programmer', 'web engineer', 'mobile engineer', 'api engineer'],
  ai: ['machine learning', 'ml engineer', 'ai engineer', 'ai', 'artificial intelligence', 'llm', 'genai', 'generative ai', 'nlp', 'deep learning', 'data scientist', 'data science',
    'applied scientist', 'research engineer', 'computer vision', 'mlops', 'agentic', 'ai agents'],
  data: ['data engineer', 'data engineering', 'analytics engineer', 'data platform', 'big data', 'data analyst', 'data analytics'],
  quant: ['quantitative', 'quant', 'strats', 'strategist', 'quantitative developer', 'quantitative engineer'],
};
const GENERIC_TECH = ['engineer', 'engineering', 'technology', 'technologist', 'developer', 'software'];

// Titles that are almost never a software/AI role, whatever the department.
export const OFF_FIELD = ['sales', 'settlement', 'settlements', 'operations analyst', 'accountant', 'accounting', 'legal', 'counsel', 'paralegal', 'compliance officer',
  'audit', 'auditor', 'human resources', 'recruiter', 'recruiting', 'talent acquisition', 'marketing', 'relationship manager', 'wealth advisor', 'financial advisor',
  'family office advisor', 'private banker', 'banker', 'trader', 'trading assistant', 'tax', 'controller', 'payroll', 'facilities', 'executive assistant',
  'administrative assistant', 'receptionist', 'underwriter', 'credit analyst', 'investment banking', 'client service', 'procurement', 'treasury', 'fund accounting',
  'mergers', 'm&a', 'equity research', 'coverage', 'product specialist', 'nurse', 'driver', 'chef', 'cleaner', 'warehouse'];

// Seniority ladder: [level, label, typical minimum years]. The first matching row wins.
const LEVELS = [
  [/\b(managing director|md|partner|vice president|vp|svp|evp|director|head of|chief|cto|cio)\b/, 'director', 8],
  [/\b(principal|staff|distinguished|architect)\b/, 'principal', 7],
  [/\b(senior|sr|lead|manager)\b/, 'senior', 5],
  [/\b(associate)\b/, 'associate', 3],
  [/\b(mid|ii|iii|intermediate)\b/, 'mid', 2],
  [/\b(analyst|junior|jr|graduate|new grad|entry|early career|associate engineer|i)\b/, 'junior', 0],
  [/\b(intern|internship|working student|werkstudent|praktikum|stagiaire|stage|apprentice|trainee|co op|summer)\b/, 'intern', 0],
];

/** Every level a listing is open at ("Analyst / Associate / Vice President" → three). */
export function levelsOf(listing) {
  const t = norm(`${listing.seniority ?? ''} ${listing.title ?? ''}`);
  const out = [];
  for (const [re, level] of LEVELS) if (re.test(t) && !out.includes(level)) out.push(level);
  return out;
}

/** The most accessible level a posting is open at (an "Analyst / Associate / VP" role → Analyst). */
export function levelOf(listing) {
  const t = norm(`${listing.seniority ?? ''} ${listing.title ?? ''}`);
  // Intern/working-student signals beat a stray "analyst"/"associate" in the title.
  if (LEVELS[6][0].test(t)) return { level: 'intern', years: 0 };
  let best = null;
  for (const [re, level, years] of LEVELS) if (re.test(t) && (!best || years < best.years)) best = { level, years };
  return best ?? { level: null, years: null };
}

/** "3+ years of experience", "at least 5 years", "2-4 years" → smallest plausible minimum. */
export function yearsRequired(text) {
  const s = String(text ?? '').toLowerCase().replace(/\s+/g, ' ');
  const found = [];
  const re = /(?:at least|minimum(?: of)?|min\.?|over)?\s*(\d{1,2})\s*(?:\+|plus)?\s*(?:(?:-|–|to)\s*(\d{1,2})\s*)?(?:\+\s*)?years?(?:'|’)?\b([^.;\n]{0,70})/g;
  for (const m of s.matchAll(re)) {
    const n = Number(m[1]);
    const ctx = m[3] ?? '';
    if (n < 1 || n > 20) continue;
    if (!/experience|exp\b|working|industry|professional|hands-on|building|developing|engineering|programming|in (?:a|an|the)\b|of\b/.test(ctx)) continue;
    if (/old|age|degree|bachelor|master|phd|program|course|study|warranty|history|founded|anniversary/.test(ctx)) continue;
    found.push(n);
  }
  return found.length ? Math.min(...found) : null;
}

function mergedMonths(intervals) {
  const xs = intervals.filter(([a, b]) => a != null && b != null && b >= a).sort((x, y) => x[0] - y[0]);
  let total = 0;
  let cur = null;
  for (const [a, b] of xs) {
    if (!cur || a > cur[1] + 1) { if (cur) total += cur[1] - cur[0] + 1; cur = [a, b]; } else cur[1] = Math.max(cur[1], b);
  }
  if (cur) total += cur[1] - cur[0] + 1;
  return total;
}

const titleOf = (e, section) => {
  const v = e.titles ?? e.degree ?? e.name ?? e.project ?? e.title;
  return String(variants(v, 'en')[0] ?? loc(v, 'en') ?? '');
};

/**
 * A compact, LLM-friendly view of the profile for screening many jobs at once:
 * every usable entry with dates, tech and its strongest bullet wordings.
 */
export function profileDigest(profile, prefs = {}, { bulletsPerEntry = 3, now = new Date() } = {}) {
  const per = profile.personal ?? {};
  const entries = [];
  const jobMonths = [];
  for (const section of ENTRY_SECTIONS) {
    if (section === 'references') continue;
    for (const e of profile[section] ?? []) {
      if (!usable(e)) continue;
      const start = e.start ?? e.date ?? null;
      const end = e.end ?? e.date ?? null;
      if (section === 'experience' && start) {
        try { jobMonths.push([monthIndex(start), monthIndex(end ?? 'present', { end: true })]); } catch { /* bad date: skip */ }
      }
      entries.push({
        ref: `${section}:${e.id}`,
        title: titleOf(e, section),
        org: String(loc(e.org ?? e.institution ?? e.event ?? '', 'en') ?? ''),
        start, end,
        ...(e.team ? { team: loc(e.team, 'en') } : {}),
        tech: e.tech ?? [],
        tags: [...new Set((e.bullets ?? []).flatMap((b) => b.tags ?? []))],
        bullets: (e.bullets ?? []).slice(0, bulletsPerEntry).map((b) => variants(b.en ?? b.fr ?? Object.values(b).find((v) => typeof v === 'string' || Array.isArray(v)), 'en')[0]).filter(Boolean),
        ...(e.award ? { award: loc(e.award, 'en') } : {}),
      });
    }
  }
  const months = mergedMonths(jobMonths);
  const studying = (profile.education ?? []).some((e) => usable(e) && e.end && (e.end === 'present' || monthIndex(e.end, { end: true }) >= now.getFullYear() * 12 + now.getMonth()));
  return {
    name: [per.first_name, per.last_name].filter(Boolean).join(' '),
    position: per.position ?? null,
    home_country: countryCode(loc(per.address?.country, 'en')) ?? null,
    city: per.address?.city ?? null,
    permit: per.permit ?? null,
    nationality: loc(per.nationality, 'en') || null,
    studying,
    experience_years: Math.round((months / 12) * 10) / 10,
    languages: (profile.languages ?? []).map((l) => ({ name: loc(l.name, 'en'), level: l.native ? 'native' : l.level ?? null })),
    skills: knownSkills(profile),
    titles: [...new Set(entries.filter((e) => e.ref.startsWith('experience:')).map((e) => e.title))],
    entries,
  };
}

/** Which role families the profile evidences, with a weight each (0–1). */
export function profileFamilies(digest, criteria = null) {
  const wanted = criteria?.titles ?? [];
  const corpus = norm([digest.position, ...digest.titles, ...digest.entries.flatMap((e) => [e.title, ...e.tags]), ...digest.skills, ...wanted].join(' \n '));
  const w = {};
  for (const [fam, terms] of Object.entries(FAMILIES)) {
    const hits = terms.filter((t) => hasTerm(corpus, t)).length;
    w[fam] = hits >= 3 ? 1 : hits === 2 ? 0.85 : hits === 1 ? 0.6 : 0;
  }
  // A maths / statistics / physics degree makes quant ("Strats") roles plausible.
  if (!w.quant && digest.entries.some((e) => e.ref.startsWith('education:') && /mathemat|statistic|physics|actuar|quantitative/i.test(e.title))) w.quant = 0.6;
  // Titles the user asked for always count fully.
  for (const r of wanted) for (const [fam, terms] of Object.entries(FAMILIES)) if (terms.some((t) => hasTerm(norm(r), t))) w[fam] = 1;
  return w;
}

let skillCache = new WeakMap();
function skillTerms(digest) {
  if (skillCache.has(digest)) return skillCache.get(digest);
  const seen = new Set();
  const out = [];
  for (const s of digest.skills) {
    const n = norm(s).trim();
    if (n.length < 2 || seen.has(n) || /^(english|french|german|git|ai|ml)$/.test(n)) continue;
    seen.add(n); out.push(s);
  }
  skillCache.set(digest, out);
  return out;
}

/**
 * Pre-score one listing (0–100) with its parts. Higher = more worth screening.
 * opts.criteria: what the user asked for (criteria.mjs) — hard filters, reported in `criteria`;
 * opts.families: from profileFamilies(digest, criteria); opts.prefs: preferences.yaml.
 */
export function prescore(listing, digest, { criteria = null, families = profileFamilies(digest, criteria), prefs = {}, now = new Date() } = {}) {
  const head = norm(`${listing.title ?? ''} ${listing.department ?? ''}`);
  const titleOnly = norm(listing.title ?? '');
  const body = norm([listing.title, listing.department, (listing.skills ?? []).join(' '), listing.description ?? ''].join(' \n '));
  const flags = [];

  // Role (0–45)
  let role = 0;
  let family = null;
  for (const [fam, terms] of Object.entries(FAMILIES)) {
    if (!families[fam]) continue;
    const inTitle = terms.some((t) => hasTerm(titleOnly, t));
    const inHead = inTitle || terms.some((t) => hasTerm(head, t));
    const v = (inTitle ? 45 : inHead ? 30 : 0) * families[fam];
    if (v > role) { role = v; family = fam; }
  }
  const crit = matchListing(listing, criteria, { now });
  const titleHit = crit.met.find((m) => m.startsWith('title: '));
  if (titleHit) { role = 45; family = family ?? 'asked'; }
  if (!role && GENERIC_TECH.some((t) => hasTerm(head, t))) { role = 18; family = 'tech'; }
  const off = OFF_FIELD.filter((t) => hasTerm(titleOnly, t));
  if (off.length && role < 45) { flags.push(`off-field: ${off[0]}`); role = Math.min(role, 5); }
  for (const m of crit.missed) flags.push(`not asked: ${m}`);

  // Tech overlap (0–35): distinct profile skills the posting names.
  const matched = skillTerms(digest).filter((s) => hasTerm(body, s));
  const tech = Math.min(35, matched.length * (listing.description ? 4 : 7));

  // Seniority and years (−30…+10)
  const { level, years: levelYears } = levelOf(listing);
  const yrs = digest.experience_years;
  const yearsMin = yearsRequired(listing.description);
  let seniority = 0;
  if (level === 'intern') seniority = digest.studying ? 10 : -10;
  else if (levelYears != null) seniority = levelYears > yrs + 2 ? -30 : levelYears > yrs ? -10 : 6;
  if (yearsMin != null && yearsMin > yrs + 1) { seniority = Math.min(seniority, -20); flags.push(`asks ${yearsMin}+ years`); }
  if (level && seniority <= -30) flags.push(`too senior: ${level}`);

  // Location (0–10): what the user asked for, else their home country.
  const cc = listing.location?.country ?? null;
  let location = 0;
  if (criteria && (allowedCountries(criteria).length || criteria.cities.length)) {
    if (crit.met.some((m) => m.startsWith('city: ') || m.startsWith('country: '))) location = 10;
  } else {
    if (cc && cc === digest.home_country) location = 10;
    else if (cc && prefs?.by_country?.[cc]) location = 4;
  }
  if (listing.remote || /\bremote\b/i.test(listing.location?.text ?? '')) location = Math.max(location, 6);

  const score = Math.max(0, Math.min(100, Math.round(role + tech + seniority + location)));
  return { id: listing.id, score, parts: { role: Math.round(role), tech, seniority, location }, family, level, years_min: yearsMin, matched_skills: matched.slice(0, 12), flags,
    ...(criteria ? { criteria: { ok: crit.ok, met: crit.met, missed: crit.missed, pending: crit.pending } } : {}) };
}

/**
 * Should a listing go on to a full description fetch + LLM screen?
 * With criteria: exactly the roles that pass them (the user's words decide what's relevant;
 * a title they named counts even when their profile looks elsewhere). Without: the profile's
 * own relevance threshold.
 */
export function worthScreening(r) {
  if (r.criteria) return r.criteria.ok && (r.criteria.met.some((m) => m.startsWith('title: ')) || (r.parts.role > 5 && r.score >= 20));
  return r.parts.role > 5 && r.score >= 25;
}

/** Rank every listing; returns sorted results (best first). */
export function rankAll(listings, digest, prefs = {}, criteria = null) {
  skillCache = new WeakMap();
  const families = profileFamilies(digest, criteria);
  return listings.map((l) => prescore(l, digest, { criteria, families, prefs })).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}
