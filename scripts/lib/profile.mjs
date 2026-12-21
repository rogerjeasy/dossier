// Master profile: load, validate, index. Schema documented in references/profile-schema.md.
import fs from 'node:fs';
import path from 'node:path';
import { readYaml, allVariants, loc, variants, UserError } from './util.mjs';
import { parseYm, monthIndex } from './dates.mjs';

export const ENTRY_SECTIONS = [
  'experience', 'education', 'projects', 'hackathons', 'opensource',
  'awards', 'teaching', 'supervision', 'references',
];

const STATUS = new Set(['confirmed', 'unreviewed']);
const USE = new Set(['auto', 'always', 'never']);

export function profilePaths(workspace) {
  const dir = path.join(workspace, 'profile');
  return {
    dir,
    profile: path.join(dir, 'profile.yaml'),
    preferences: path.join(dir, 'preferences.yaml'),
    changelog: path.join(dir, 'CHANGELOG.md'),
  };
}

export function loadProfile(workspace) {
  const { profile } = profilePaths(workspace);
  if (!fs.existsSync(profile)) throw new UserError(`no profile yet at ${profile} — run the setup skill (/dossier:setup) to create it.`);
  return readYaml(profile);
}

/** Returns {errors: string[], warnings: string[]}. */
export function validateProfile(p) {
  const errors = [];
  const warnings = [];
  const err = (m) => errors.push(m);
  if (!p || typeof p !== 'object') return { errors: ['profile is empty or not a mapping'], warnings };

  const per = p.personal ?? {};
  for (const k of ['first_name', 'last_name', 'email']) if (!per[k]) err(`personal.${k} is required`);
  if (per.date_of_birth && !/^\d{4}-\d{2}-\d{2}$/.test(String(per.date_of_birth))) {
    err(`personal.date_of_birth must be YYYY-MM-DD (got "${per.date_of_birth}")`);
  }
  if (per.email_personal != null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(per.email_personal))) {
    err(`personal.email_personal must be an email address (got "${per.email_personal}")`);
  }

  for (const section of ENTRY_SECTIONS) {
    const list = p[section] ?? [];
    if (!Array.isArray(list)) { err(`${section} must be a list`); continue; }
    const ids = new Set();
    list.forEach((e, i) => {
      const where = `${section}[${i}]${e?.id ? ` (${e.id})` : ''}`;
      if (!e?.id) return err(`${where}: missing id`);
      if (!/^[a-z0-9][a-z0-9-]*$/.test(e.id)) err(`${where}: id must be kebab-case`);
      if (ids.has(e.id)) err(`${where}: duplicate id`);
      ids.add(e.id);
      if (e.status && !STATUS.has(e.status)) err(`${where}: status must be confirmed|unreviewed`);
      if (e.use && !USE.has(e.use)) err(`${where}: use must be auto|always|never`);
      if (e.status !== 'confirmed') warnings.push(`${where}: not confirmed yet (will not be used)`);
      for (const k of ['start', 'end', 'date']) {
        if (e[k] != null) {
          try { parseYm(e[k]); } catch (x) { err(`${where}.${k}: ${x.message}`); }
        }
      }
      if (e.team != null && !isLoc(e.team)) err(`${where}.team must be a string or a {lang: string} map`);
      if (section === 'experience' && e.team == null) {
        for (const t of variants(e.titles ?? e.title, 'en')) { // English titles end in their role noun
          const r = runTogetherTitle(t);
          if (r) warnings.push(`${where}: title "${t}" looks like a job title and a team run together — set titles to "${r.title}" and team: "${r.team}"`);
        }
      }
      const bids = new Set();
      (e.bullets ?? []).forEach((b, j) => {
        if (!b?.id) return err(`${where}.bullets[${j}]: missing id`);
        if (bids.has(b.id)) err(`${where}.bullets[${j}]: duplicate bullet id ${b.id}`);
        bids.add(b.id);
        if (!allVariants(textOf(b)).length) err(`${where}.bullets[${j}] (${b.id}): no text in any language`);
      });
    });
  }

  const cats = p.skills?.categories ?? [];
  if (!Array.isArray(cats)) err('skills.categories must be a list');
  else cats.forEach((c, i) => {
    if (!c?.id) err(`skills.categories[${i}]: missing id`);
    if (!Array.isArray(c?.items)) err(`skills.categories[${i}]: items must be a list`);
  });
  return { errors, warnings };
}

function isLoc(v) {
  if (typeof v === 'string') return v.trim() !== '';
  return v != null && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string');
}

/** Language-keyed text of a bullet: everything except id/tags/meta keys. */
export function textOf(bullet) {
  const out = {};
  for (const [k, v] of Object.entries(bullet ?? {})) {
    if (['id', 'tags', 'weak', 'source', 'note'].includes(k)) continue;
    out[k] = v;
  }
  return out;
}

/** Index: ref "section:id" → {section, entry}; bullet lookup per entry. */
export function indexProfile(p) {
  const entries = new Map();
  for (const section of ENTRY_SECTIONS) {
    for (const e of p[section] ?? []) entries.set(`${section}:${e.id}`, { section, entry: e });
  }
  return {
    entries,
    get(ref) { return entries.get(ref) ?? null; },
    bullet(ref, bulletId) {
      const hit = entries.get(ref);
      return hit?.entry.bullets?.find((b) => b.id === bulletId) ?? null;
    },
  };
}

/** All text belonging to one entry (any language): the evidence a bullet may draw on. */
export function entryCorpus(entry) {
  const parts = [];
  const walk = (v) => {
    if (v == null) return;
    if (typeof v === 'string' || typeof v === 'number') parts.push(String(v));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(entry);
  return parts.join('\n');
}

/** All skill items (strings) known to the profile: skill categories + every entry's tech list. */
export function knownSkills(p) {
  const out = new Set();
  for (const c of p.skills?.categories ?? []) for (const it of c.items ?? []) out.add(String(loc(it, 'en')));
  for (const section of ENTRY_SECTIONS) for (const e of p[section] ?? []) for (const t of e.tech ?? []) out.add(String(t));
  return [...out];
}

/**
 * A confirmed entry that may appear on a resume. `use: never` keeps it out, unless the user
 * allowed it for one application: answers.json `allow_entries: ["projects:side-game"]`
 * (pass `ref` = "<section>:<id>" and that application's answers). The profile flag stays.
 */
export function usable(entry, { ref = null, answers = null } = {}) {
  if (entry?.status !== 'confirmed') return false;
  if (entry.use !== 'never') return true;
  return Boolean(ref && allowedEntries(answers).has(ref));
}

/** Entry refs the user allowed for this application despite `use: never`. */
export function allowedEntries(answers) {
  return new Set((answers?.allow_entries ?? []).filter((r) => typeof r === 'string'));
}

// ---------------------------------------------------------------------------------------
// Job title + team (ATS: "Working Student Full Stack Engineer Claims Automation & AI" reads
// as one title; "Working Student Full Stack Engineer, Claims Automation & AI" does not).

const ROLE_WORDS = new Set([
  'engineer', 'developer', 'scientist', 'analyst', 'architect', 'manager', 'consultant', 'researcher',
  'assistant', 'intern', 'student', 'lead', 'designer', 'specialist', 'administrator', 'officer',
  'director', 'associate', 'fellow', 'tutor', 'lecturer', 'programmer', 'technician', 'trainee',
  'apprentice', 'coordinator', 'owner', 'advisor', 'adviser', 'founder', 'cofounder', 'co-founder', 'cto',
  'ceo', 'sre', 'devops', 'head', 'professor', 'postdoc', 'instructor', 'contractor', 'freelancer',
]);
// Head nouns of French/German/Italian titles: only used to recognise "Title – Team" splits.
const ROLE_WORDS_OTHER = new Set([
  'ingenieur', 'ingenieure', 'developpeur', 'developpeuse', 'stagiaire', 'chercheur', 'chercheuse', 'etudiant',
  'etudiante', 'assistante', 'chef', 'responsable', 'entwickler', 'entwicklerin', 'werkstudent', 'werkstudentin',
  'praktikant', 'praktikantin', 'berater', 'beraterin', 'wissenschaftler', 'mitarbeiter', 'leiter', 'ingegnere',
  'sviluppatore', 'stagista', 'ricercatore', 'tirocinante',
]);
const roleKey = (w) => String(w).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z-]/g, '');
// Tokens that may follow a role word without starting a team name.
const LEVEL_WORDS = /^(?:i{1,3}|iv|v|sr\.?|jr\.?|senior|junior|\d+)$/i;
const CONNECTORS = new Set(['of', 'for', 'at', 'in', 'on', 'to', 'and', 'with', '&']);
const TITLE_SEPARATORS = [' – ', ' — ', ' - ', ' | ', ' · ', ': ', ', '];

/**
 * Split an explicitly separated compound title ("Full Stack Engineer – Claims Automation & AI")
 * into {title, team, method: 'separator'}; for an English title with no separator, fall back to
 * runTogetherTitle() (method 'guess'). Null when there is nothing to split.
 */
export function splitCompoundTitle(text) {
  const s = String(text ?? '').trim();
  for (const sep of TITLE_SEPARATORS) {
    const i = s.indexOf(sep);
    if (i <= 0) continue;
    const title = s.slice(0, i).trim();
    const team = s.slice(i + sep.length).trim();
    // "Engineer (Working Student)" style qualifiers are part of the title, not a team.
    if (!team || /^\(/.test(team) || !title.split(/\s+/).some((w) => ROLE_WORDS.has(roleKey(w)) || ROLE_WORDS_OTHER.has(roleKey(w)))) continue;
    return { title, team, method: 'separator' };
  }
  const r = runTogetherTitle(s);
  return r ? { ...r, method: 'guess' } : null;
}

/**
 * English job titles end in their role noun ("… Engineer", "… Intern"). Capitalised words after
 * the last role noun with no separator in between are a team/unit run into the title:
 * "Working Student Full Stack Engineer Claims Automation & AI" →
 * {title: "Working Student Full Stack Engineer", team: "Claims Automation & AI"}. Null otherwise.
 */
export function runTogetherTitle(text) {
  const tokens = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  let last = -1;
  tokens.forEach((t, i) => { if (ROLE_WORDS.has(roleKey(t))) last = i; });
  if (last < 0 || last === tokens.length - 1) return null;
  if (/[,;:–—|(/-]$/.test(tokens[last])) return null; // "Engineer," / "Engineer –" is separated
  let k = last + 1;
  while (k < tokens.length && LEVEL_WORDS.test(tokens[k])) k++;
  if (k >= tokens.length) return null;
  const next = tokens[k];
  if (/^[–—|(:/,-]/.test(next) || CONNECTORS.has(next.toLowerCase()) || !/^\p{Lu}/u.test(next)) return null;
  return { title: tokens.slice(0, k).join(' '), team: tokens.slice(k).join(' ') };
}

/**
 * The title line of an experience entry: "Title, Team". A chosen title that already carries the
 * team (separated or run together) is reduced to the bare title first, so the team is printed once.
 */
export function titleWithTeam(title, team) {
  const t = String(title ?? '').trim();
  const tm = String(team ?? '').trim();
  if (!tm) return t;
  const lt = t.toLowerCase();
  const ltm = tm.toLowerCase();
  if (lt.endsWith(ltm)) {
    const bare = t.slice(0, t.length - tm.length).replace(/[\s,;:–—|·-]+$/, '').trim();
    return bare ? `${bare}, ${tm}` : tm;
  }
  if (lt.includes(ltm)) return t; // team is mentioned elsewhere in the title — leave it alone
  return `${t}, ${tm}`;
}

// ---------------------------------------------------------------------------------------
// preferences.yaml

const HACKATHONS_AS = new Set(['section', 'projects', 'experience']);

export function loadPreferences(workspace) {
  if (!workspace) return {};
  const p = profilePaths(workspace).preferences;
  try { return fs.existsSync(p) ? (readYaml(p) ?? {}) : {}; } catch { return {}; }
}

/** One preference: by_country[country] > defaults > top level. */
export function preference(prefs, key, country) {
  const c = country ? prefs?.by_country?.[country]?.[key] : undefined;
  return c ?? prefs?.defaults?.[key] ?? prefs?.[key];
}

/** hackathons_as: section (default) | projects | experience. */
export function hackathonsAs(prefs, country, override) {
  const v = String(override ?? preference(prefs, 'hackathons_as', country) ?? 'section').toLowerCase();
  return HACKATHONS_AS.has(v) ? v : 'section';
}

/** opensource_as: section (default, an "Open Source" heading) | projects | experience. */
export function opensourceAs(prefs, country, override) {
  const v = String(override ?? preference(prefs, 'opensource_as', country) ?? 'section').toLowerCase();
  return HACKATHONS_AS.has(v) ? v : 'section';
}

// ---------------------------------------------------------------------------------------
// Header email: a student address that expires soon is a dead contact on a CV.

/** stud.example-uni.ch, student.uni.ch, mit.edu, ox.ac.uk, uct.ac.za … */
export function isAcademicEmail(email) {
  const domain = String(email ?? '').toLowerCase().split('@')[1] ?? '';
  if (!domain) return false;
  return /(^|\.)(stud|student|students|etu|etudiant)\./.test(domain) || /\.edu$|\.edu\./.test(domain) || /(^|\.)ac\./.test(domain);
}

function addMonths(ym, n) {
  return ym + n;
}

/**
 * Which email the CV header shows. Rule (design 5.5): when personal.email looks academic and an
 * education entry ends within 9 months of today (or before the posting's start), use
 * personal.email_personal if present; otherwise keep the student address and warn.
 * prefs.email_choice: auto (default) | personal | primary.
 * Returns {email, switched, reason, warning}.
 */
export function chooseHeaderEmail(profile, { job, prefs, today = new Date() } = {}) {
  const per = profile?.personal ?? {};
  const primary = per.email ?? null;
  const alt = per.email_personal ?? null;
  const choice = String(prefs?.email_choice ?? 'auto').toLowerCase();
  if (choice === 'personal' && alt) return { email: alt, switched: true, reason: 'email_choice: personal', warning: null };
  if (choice === 'primary' || choice === 'student' || !isAcademicEmail(primary)) return { email: primary, switched: false, reason: null, warning: null };
  const nowIdx = today.getFullYear() * 12 + today.getMonth();
  const startRaw = job?.start_date ?? job?.start ?? null;
  let startIdx = null;
  try { startIdx = startRaw ? monthIndex(String(startRaw).slice(0, 7)) : null; } catch { startIdx = null; }
  // The student address belongs to the latest degree — an older, finished degree must not trigger
  // the switch (a 2020 MSc would otherwise always count as "ending soon").
  const edus = (profile?.education ?? []).filter(usable);
  if (edus.some((e) => String(e.end).toLowerCase() === 'present')) return { email: primary, switched: false, reason: null, warning: null };
  let latest = null, latestEnd = null;
  for (const e of edus) {
    let end;
    try { end = monthIndex(e.end ?? e.date, { end: true }); } catch { continue; }
    if (end != null && (latestEnd == null || end > latestEnd)) { latest = e; latestEnd = end; }
  }
  const ending = latest && (latestEnd <= addMonths(nowIdx, 9) || (startIdx != null && latestEnd <= startIdx)) ? latest : null;
  if (!ending) return { email: primary, switched: false, reason: null, warning: null };
  const endTxt = String(ending.end ?? ending.date);
  if (alt) {
    return { email: alt, switched: true, reason: `${primary} is a student address and education:${ending.id} ends ${endTxt}`, warning: null };
  }
  return {
    email: primary, switched: false, reason: null,
    warning: `header email ${primary} looks like a student address and education:${ending.id} ends ${endTxt} — it may stop working while recruiters still reply; add personal.email_personal to the profile and dossier will use it`,
  };
}

/**
 * Names of usable (confirmed, not use:never) profile entries — projects, hackathons, open source,
 * experience orgs — normalised for comparison with repo names.
 */
export function confirmedEntryNames(p) {
  const out = new Set();
  const add = (v) => {
    for (const s of allVariants(v)) {
      const t = String(s);
      out.add(normName(t));
      out.add(normName(t.split(/:| — | – | \(/)[0]));
    }
  };
  for (const section of ENTRY_SECTIONS) for (const e of p?.[section] ?? []) {
    if (!usable(e)) continue;
    out.add(normName(e.id));
    add(e.name); add(e.project); if (section === 'opensource') add(e.title);
  }
  out.delete('');
  return out;
}

export function normName(s) {
  return String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}
