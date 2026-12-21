// LinkedIn data export (Connections.csv, never scraped), company-name matching, LinkedIn
// text limits, and a truth check for free text (outreach notes, headline, About) against
// the whole profile. Design §8.3.
import fs from 'node:fs';
import path from 'node:path';
import { loc, allVariants } from './util.mjs';
import { ENTRY_SECTIONS, entryCorpus, knownSkills, usable } from './profile.mjs';
import { norm, hasTerm, builtinTech, termsOf } from './keywords.mjs';
import { numbersIn } from './guardrails.mjs';

/** Character / word limits for text the user pastes into LinkedIn or sends as a note. */
export const LIMITS = {
  headline: { chars: 220 },
  about: { chars: 2600 },
  note: { words: 120 },                // referral ask / recruiter note (design §8.3)
  invite: { chars: 200, note: 'LinkedIn invitation notes: ~200 characters on free accounts, 300 on Premium — check the counter in the UI' },
  answer: { chars: 3000, note: 'application-form answer (screening skill); a form field with its own limit wins — pass --max-chars' },
  followup: { words: 110, note: 'follow-up email: the role, the date you applied, one line of value, one easy ask' },
  thanks: { words: 150, note: 'thank-you note after a call / interview: one specific thing from the conversation, one line of fit' },
  withdrawal: { words: 100, note: 'withdrawal: thank them, close the door kindly; a reason only if the user gave one' },
};

/** RFC 4180 CSV: quoted fields, "" escapes, commas and newlines inside quotes, CRLF. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = String(text ?? '').replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** "15 Oct 2024" (LinkedIn export) → "2024-10-15"; ISO kept; anything else → null. */
export function linkedinDate(s) {
  const t = String(s ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const m = t.match(/^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})$/);
  if (!m || !MONTHS[m[2].toLowerCase()]) return null;
  return `${m[3]}-${String(MONTHS[m[2].toLowerCase()]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

/**
 * Parse LinkedIn's Connections.csv. The export starts with a few "Notes:" preamble lines
 * before the header `First Name,Last Name,URL,Email Address,Company,Position,Connected On`.
 */
export function parseConnections(csvText) {
  const rows = parseCsv(csvText);
  const h = rows.findIndex((r) => r[0]?.trim() === 'First Name' && r.some((c) => c.trim() === 'Last Name'));
  if (h < 0) throw new Error('not a LinkedIn Connections.csv (no "First Name,Last Name,…" header)');
  const header = rows[h].map((c) => c.trim());
  const col = (name) => header.indexOf(name);
  const idx = { first: col('First Name'), last: col('Last Name'), url: col('URL'), email: col('Email Address'), company: col('Company'), position: col('Position'), on: col('Connected On') };
  const get = (r, i) => (i >= 0 ? String(r[i] ?? '').trim() : '');
  return rows.slice(h + 1)
    .filter((r) => r.some((c) => c.trim()))
    .map((r) => {
      const first_name = get(r, idx.first);
      const last_name = get(r, idx.last);
      const raw = get(r, idx.on);
      return {
        first_name, last_name, name: `${first_name} ${last_name}`.trim(),
        url: get(r, idx.url) || null, email: get(r, idx.email) || null,
        company: get(r, idx.company), position: get(r, idx.position),
        connected_on: linkedinDate(raw) ?? (raw || null),
      };
    });
}

// Legal-form and filler tokens that differ between how a company is written in a posting and
// in someone's LinkedIn profile ("Databricks" vs "Databricks, Inc.").
const SUFFIXES = new Set(['ag', 'gmbh', 'inc', 'incorporated', 'sa', 'sarl', 'sas', 'ltd', 'limited', 'llc', 'llp', 'lp', 'plc',
  'corp', 'corporation', 'co', 'company', 'nv', 'bv', 'se', 'kg', 'kgaa', 'ab', 'as', 'asa', 'oy', 'oyj', 'spa', 'srl', 'pty',
  'group', 'holding', 'holdings', 'the', 'und', 'and', 'cie']);

/** Normalised company name: no accents, case, punctuation or legal-form suffixes. */
export function normCompany(s) {
  const toks = String(s ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/&/g, ' and ')
    .replace(/\b(?:[a-z]\.){2,}/g, (m) => `${m.replace(/\./g, '')} `) // S.A. → sa, U.S. → us
    .replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const kept = toks.filter((t) => !SUFFIXES.has(t));
  return (kept.length ? kept : toks).join(' ');
}

/** 'exact' | 'partial' | null — partial = one name is a whole-word prefix of the other ("Google" / "Google Cloud"). */
export function companyMatch(a, b) {
  const x = normCompany(a);
  const y = normCompany(b);
  if (!x || !y) return null;
  if (x === y || x.replace(/ /g, '') === y.replace(/ /g, '')) return 'exact';
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length >= 4 && long.startsWith(`${short} `)) return 'partial';
  return null;
}

export const sameCompany = (a, b) => companyMatch(a, b) === 'exact';

/** Connections working at `company`, exact matches first, then most recently connected. */
export function connectionsAt(connections, company) {
  return (connections ?? [])
    .map((c) => ({ ...c, match: companyMatch(c.company, company) }))
    .filter((c) => c.match)
    .sort((a, b) => (a.match === b.match ? String(b.connected_on ?? '').localeCompare(String(a.connected_on ?? '')) : a.match === 'exact' ? -1 : 1));
}

/** Newest Connections*.csv under <workspace>/imports (searched 3 levels deep, e.g. an unzipped export). */
export function findConnectionsCsv(workspace) {
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 3 || !fs.existsSync(dir)) return;
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) walk(p, depth + 1);
      else if (/^connections.*\.csv$/i.test(d.name)) found.push({ p, t: fs.statSync(p).mtimeMs });
    }
  };
  walk(path.join(workspace, 'imports'), 0);
  return found.sort((a, b) => b.t - a.t)[0]?.p ?? null;
}

const PLACEHOLDER_RE = /\[[^\]\n]{0,40}\]|\bTODO\b|\bTBD\b|lorem ipsum|\bXX+\b|\bX+%|<[^<>\n]{1,40}>|\{\{[^}]*\}\}/gi;

/** All text the profile can vouch for: usable entries, skills, languages, personal city/country. */
export function profileCorpus(profile) {
  const parts = [];
  for (const s of ENTRY_SECTIONS) for (const e of profile?.[s] ?? []) if (usable(e)) parts.push(entryCorpus(e));
  parts.push(entryCorpus(profile?.skills ?? {}), entryCorpus(profile?.languages ?? []));
  const per = profile?.personal ?? {};
  parts.push(entryCorpus({ n: [per.first_name, per.last_name, per.position, per.homepage, per.github, per.linkedin], a: per.address?.city, c: per.address?.country }));
  return parts.join('\n');
}

/**
 * Truth check for free text (outreach notes, LinkedIn headline/About, interview notes):
 * every number and technology must come from the profile (or `sources`, e.g. The user's stored
 * answers). Terms/numbers that only the posting contains are warnings (fine when talking
 * about the job, never as a claim about the user). Placeholders are errors.
 * Returns {errors[], warnings[]}.
 */
export function checkAgainstProfile(text, profile, { job = null, jobText = '', sources = [], lang = 'en', where = 'text' } = {}) {
  const errors = [];
  const warnings = [];
  const t = String(text ?? '').replace(/\*\*/g, '');
  const raw = [profileCorpus(profile), ...sources.map(String)].join('\n');
  const pn = norm(raw);
  const jobRaw = [jobText, job ? JSON.stringify(job) : ''].join('\n');
  const jn = norm(jobRaw);
  const jobTerms = job ? [
    ...(job.must_haves ?? []).flatMap((r) => termsOf(r, lang)),
    ...(job.nice_to_haves ?? []).flatMap((r) => termsOf(r, lang)),
    ...(job.key_terms ?? []).map((k) => loc(k, lang)),
  ] : [];
  const vocab = [...new Set([...builtinTech(), ...knownSkills(profile ?? {}), ...jobTerms])].filter((x) => x && x.length > 1);
  const tn = norm(t);
  for (const term of vocab) {
    if (!hasTerm(tn, term) || hasTerm(pn, term)) continue;
    if (hasTerm(jn, term)) warnings.push(`${where}: "${term}" comes from the posting, not the profile — fine about the job, never as the user's experience`);
    else errors.push(`${where}: mentions "${term}", which is nowhere in the profile`);
  }
  const pNums = new Set(numbersIn(raw));
  const jNums = new Set(numbersIn(jobRaw));
  for (const n of new Set(numbersIn(t))) {
    if (pNums.has(n)) continue;
    if (jNums.has(n)) warnings.push(`${where}: number "${n}" comes from the posting, not the profile`);
    else errors.push(`${where}: number "${n}" is not supported by the profile`);
  }
  for (const m of t.matchAll(PLACEHOLDER_RE)) errors.push(`${where}: placeholder "${m[0]}"`);
  return { errors, warnings };
}

/** Length check against LIMITS[kind]. */
export function lengthCheck(text, kind, { maxChars = null } = {}) {
  const lim = maxChars ? { ...(LIMITS[kind] ?? {}), chars: maxChars } : LIMITS[kind];
  const t = String(text ?? '').trim();
  const chars = [...t].length;
  const words = t ? t.split(/\s+/).length : 0;
  const over = lim ? (lim.chars != null && chars > lim.chars) || (lim.words != null && words > lim.words) : false;
  return { kind, chars, words, limit: lim ?? null, over };
}

/**
 * Facts for drafting a LinkedIn headline / About (or an outreach note) — everything the
 * drafter may use, nothing else. The skill drafts; this only gathers.
 */
export function linkedinFacts(profile, { lang = 'en', job = null } = {}) {
  const per = profile.personal ?? {};
  const first = (v) => allVariants(loc(v, lang))[0] ?? null;
  const bulletsOf = (e) => (e.bullets ?? []).map((b) => allVariants(loc(Object.fromEntries(Object.entries(b).filter(([k]) => !['id', 'tags', 'weak', 'source', 'note'].includes(k))), lang))[0]).filter(Boolean);
  const live = (list) => (list ?? []).filter(usable);
  const L = (v) => (v == null || v === '' ? null : String(loc(v, lang)));
  return {
    limits: LIMITS,
    name: `${per.first_name ?? ''} ${per.last_name ?? ''}`.trim(),
    position: L(per.position),
    location: [per.address?.city, loc(per.address?.country, lang)].filter(Boolean).join(', ') || null,
    linkedin: per.linkedin ? `https://www.linkedin.com/in/${per.linkedin}` : null,
    github: per.github ? `https://github.com/${per.github}` : null,
    homepage: per.homepage ?? null,
    current: live(profile.experience).filter((e) => e.end === 'present').map((e) => ({ ref: `experience:${e.id}`, org: L(e.org), title: first(e.titles), since: e.start })),
    experience: live(profile.experience).map((e) => ({ ref: `experience:${e.id}`, org: L(e.org), title: first(e.titles), start: e.start, end: e.end, tech: e.tech ?? [], bullets: bulletsOf(e) })),
    education: live(profile.education).map((e) => ({ ref: `education:${e.id}`, degree: first(e.degree), institution: L(e.institution), start: e.start, end: e.end })),
    projects: [...live(profile.projects), ...live(profile.opensource)].map((e) => ({ ref: `${profile.projects?.includes(e) ? 'projects' : 'opensource'}:${e.id}`, name: L(e.name ?? e.title), tagline: L(e.tagline), tech: e.tech ?? [], links: (e.links ?? []).map((l) => l.url), bullets: bulletsOf(e) })),
    hackathons: live(profile.hackathons).map((e) => ({ ref: `hackathons:${e.id}`, project: L(e.project), award: L(e.award), event: L(e.event), date: e.date ?? e.start, tech: e.tech ?? [] })),
    awards: live(profile.awards).map((e) => ({ ref: `awards:${e.id}`, title: L(e.title), org: L(e.org) })),
    skills: (profile.skills?.categories ?? []).map((c) => ({ label: loc(c.label, lang), items: (c.items ?? []).map((i) => loc(i, lang)) })),
    languages: (profile.languages ?? []).map((l) => ({ name: loc(l.name, lang), level: l.level ?? null, native: Boolean(l.native) })),
    ...(job ? { target: { company: job.company, role: job.role, must_haves: (job.must_haves ?? []).map((m) => m.text), key_terms: job.key_terms ?? [] } } : {}),
  };
}
