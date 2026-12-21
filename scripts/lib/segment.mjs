// Segment helpers (feature 10): an upskill plan from recurring gaps, career-change and
// returner detection, timeline gaps with truthful framings, and a verifiability pack.
// Deterministic only: the profile and preferences are never written here.
import fs from 'node:fs';
import path from 'node:path';
import { PLUGIN_ROOT, readJsonIf, readYaml, loc, allVariants, today } from './util.mjs';
import { usable, knownSkills, indexProfile } from './profile.mjs';
import { norm, hasTerm, builtinTech, stemWord } from './keywords.mjs';
import { monthIndex } from './dates.mjs';
import { normCompany, companyMatch, parseCsv } from './linkedin.mjs';
import { linksOf } from './integrity.mjs';
import { scoutsDir, readVerdicts, readListings, readScout } from './scout/store.mjs';

export const SEGMENTS = ['career-change', 'returner', 'new-grad', 'standard'];
export const GAP_MONTHS = 6;

const ym = (i) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
const nowIndex = (d = today()) => monthIndex(String(d).slice(0, 7));

// ---------------------------------------------------------------------------------------
// Upskill: recurring must-have gaps across scouted roles and applications.

let vocabCache = null;
/** Technology names: tech-terms.txt + every canonical name in tech-map.yaml. */
export function techVocabulary() {
  if (vocabCache) return vocabCache;
  const names = new Set(builtinTech());
  try {
    const map = readYaml(path.join(PLUGIN_ROOT, 'references', 'tech-map.yaml')) ?? {};
    const walk = (v) => {
      if (typeof v === 'string') names.add(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(map);
  } catch { /* the map is optional here */ }
  vocabCache = [...names].filter((n) => n && n.length > 1);
  return vocabCache;
}

// Spellings that mean the same thing in a requirement.
const SYNONYMS = [
  [/\bk8s\b/gi, 'Kubernetes'], [/\bgolang\b/gi, 'Go'], [/\bpostgres\b/gi, 'PostgreSQL'], [/\bnode\b(?!\.)/gi, 'Node.js'],
  [/\bjs\b/gi, 'JavaScript'], [/\bts\b/gi, 'TypeScript'], [/\bgcp\b/gi, 'Google Cloud'], [/\bml\b/gi, 'machine learning'],
  [/\bai\/ml\b/gi, 'machine learning'], [/\bnlp\b/gi, 'natural language processing'], [/\bci\s*\/\s*cd\b/gi, 'CI/CD'],
  [/\bamazon web services\b/gi, 'AWS'], [/\bms azure\b|\bmicrosoft azure\b/gi, 'Azure'], [/\bllms\b/gi, 'LLM'],
];

const FILLER_WORDS = new Set(('a an the of in with and or to for on at as by from strong solid good excellent deep proven '
  + 'demonstrated hands hands-on practical working knowledge understanding experience experienced familiarity familiar '
  + 'proficiency proficient ability able skills skill expertise background exposure track record least plus minimum '
  + 'preferably ideally professional relevant related similar etc e g ie years year yrs').split(' '));

const LANG_NAMES = /\b(german|french|italian|english|spanish|dutch|portuguese|deutsch|französisch|italienisch|englisch|français|francais|anglais|allemand|italien|italiano|tedesco|inglese|francese)\b/i;
const LANG_CANON = { deutsch: 'German', allemand: 'German', tedesco: 'German', französisch: 'French', français: 'French', francais: 'French', francese: 'French', italienisch: 'Italian', italien: 'Italian', italiano: 'Italian', englisch: 'English', anglais: 'English', inglese: 'English' };

/**
 * What one missing/partial requirement asks for, normalised: [{key, label, category}].
 * Category: skill (a technology or skill you can learn) | language | years | degree | eligibility.
 * Technologies are matched against the tech vocabulary (several in one requirement → one key each).
 */
export function requirementKeys(text, { vocab = techVocabulary() } = {}) {
  let t = String(text ?? '');
  for (const [re, to] of SYNONYMS) t = t.replace(re, to);
  const n = norm(t);
  if (/\b(work permit|visa|citizenship|citizen|security clearance|right to work|eu passport|arbeitsbewilligung|aufenthalts|permis de (?:travail|séjour)|nationality)\b/i.test(t)) {
    return [{ key: 'eligibility', label: 'work authorisation / eligibility', category: 'eligibility' }];
  }
  const lang = t.match(LANG_NAMES);
  if (lang && /\b(fluent|native|c1|c2|b2|b1|proficien|business|verhandlungssicher|fließend|courant|bilingu|langue|sprach|mother tongue|written and spoken|spoken and written|lingua)/i.test(t)) {
    const name = LANG_CANON[lang[1].toLowerCase()] ?? lang[1][0].toUpperCase() + lang[1].slice(1).toLowerCase();
    return [{ key: `language:${name.toLowerCase()}`, label: `${name} (language)`, category: 'language' }];
  }
  // Technologies: short names (≤ 3 letters: Go, R, AWS) only when written with that case.
  let found = vocab.filter((v) => hasTerm(n, v) && (v.replace(/[^A-Za-z]/g, '').length > 3 || new RegExp(`(?<![A-Za-z0-9])${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`).test(t)));
  // Drop names inside a longer found name ("Spark" in "Apache Spark").
  found = found.filter((v) => !found.some((w) => w !== v && w.length > v.length && hasTerm(norm(w), v)));
  const seen = new Set();
  const tech = [];
  for (const v of found) {
    // "Apache Spark" and "Spark" are one skill.
    const key = norm(v).trim().replace(/^(?:apache|eclipse) (?=\S)/, '').replace(/ /g, '');
    if (seen.has(key)) continue;
    seen.add(key);
    tech.push({ key: `tech:${key}`, label: v, category: 'skill' });
  }
  if (tech.length) return tech;
  if (/\b(\d+)\s*\+?\s*(?:-\s*\d+\s*)?(years?|yrs?|jahre|ans|anni)\b/i.test(t)) return [{ key: 'years', label: 'years of experience', category: 'years' }];
  if (/\b(degree|bachelor'?s?|master'?s?|ph\.?d|msc|bsc|diploma|studium|abschluss|diplôme|laurea|university)\b/i.test(t)) return [{ key: 'degree', label: 'degree', category: 'degree' }];
  const words = n.trim().split(' ').filter((w) => w && !FILLER_WORDS.has(w) && !/^\d/.test(w)).map((w) => stemWord(w).replace(/(?<=\w{3})s$/, ''));
  if (!words.length) return [];
  const key = `skill:${words.slice(0, 5).join(' ')}`;
  return [{ key, label: t.replace(/\s+/g, ' ').trim().slice(0, 80), category: 'skill' }];
}

const roleKeyOf = (company, title) => `${normCompany(company)}|${norm(title).trim()}`;

/** Gaps from every scout's screen/*.json and every application's match.json. */
export function collectGaps(ws) {
  const roles = new Map(); // roleKey → {company, title, fit, source, url, gaps: [{text, status}]}
  let scouts = 0;
  let verdicts = 0;
  const sd = scoutsDir(ws);
  if (fs.existsSync(sd)) {
    for (const slug of fs.readdirSync(sd).sort()) {
      const dir = path.join(sd, slug);
      if (!fs.statSync(dir).isDirectory()) continue;
      const vs = readVerdicts(dir);
      if (!vs.size) continue;
      scouts++;
      const company = readScout(dir)?.company ?? slug;
      const items = new Map(readListings(dir).items.map((i) => [i.id, i]));
      for (const v of vs.values()) {
        verdicts++;
        const item = items.get(v.id) ?? {};
        const title = item.title ?? v.id;
        roles.set(roleKeyOf(company, title), {
          company, title, fit: v.fit, source: `scout:${slug}`, url: item.url ?? null,
          gaps: (v.must_haves ?? []).filter((m) => m.status === 'missing' || m.status === 'partial').map((m) => ({ text: m.text, status: m.status })),
          all_met: (v.must_haves ?? []).every((m) => m.status === 'met' || m.status === 'judgment'),
        });
      }
    }
  }
  let apps = 0;
  const ad = path.join(ws, 'applications');
  if (fs.existsSync(ad)) {
    for (const name of fs.readdirSync(ad).sort()) {
      const dir = path.join(ad, name);
      const match = readJsonIf(path.join(dir, 'match.json'));
      if (!match?.requirements) continue;
      apps++;
      const job = readJsonIf(path.join(dir, 'job.json')) ?? {};
      const company = job.company ?? name;
      const title = job.role ?? name;
      const key = roleKeyOf(company, title);
      // The matcher read the whole posting: its view replaces a scout verdict for the same role.
      roles.set(key, {
        company, title, fit: roles.get(key)?.fit ?? null, source: `app:${name}`, url: job.source?.url ?? null,
        gaps: match.requirements.filter((r) => r.kind !== 'nice' && (r.strength === 'none' || r.strength === 'partial'))
          .map((r) => ({ text: r.text, status: r.strength === 'none' ? 'missing' : 'partial' })),
      });
    }
  }
  return { roles: [...roles.values()], scanned: { scouts, verdicts, applications: apps } };
}

/**
 * Ranked recurring gaps. A gap "unlocks" a role when it is that role's only open must-have.
 * Ranking: roles unlocked, then roles where it is missing, then all roles, then name.
 */
export function upskillReport(ws, { profile = null, min = 2 } = {}) {
  const { roles, scanned } = collectGaps(ws);
  const vocab = techVocabulary();
  const groups = new Map();
  for (const r of roles) {
    const keysOfRole = new Map();
    for (const g of r.gaps) {
      for (const k of requirementKeys(g.text, { vocab })) {
        const prev = keysOfRole.get(k.key);
        // missing beats partial for the same key within one role
        if (!prev || (prev.status === 'partial' && g.status === 'missing')) keysOfRole.set(k.key, { ...k, status: g.status, text: g.text });
      }
    }
    for (const k of keysOfRole.values()) {
      const grp = groups.get(k.key) ?? { key: k.key, label: k.label, category: k.category, roles: 0, missing: 0, partial: 0, unlocks: 0, examples: [], labels: new Map() };
      grp.roles++;
      grp[k.status]++;
      if (keysOfRole.size === 1 && r.fit !== 'no') grp.unlocks++;
      grp.labels.set(k.text, (grp.labels.get(k.text) ?? 0) + 1);
      grp.examples.push({ company: r.company, title: r.title, fit: r.fit, status: k.status, requirement: k.text, only_gap: keysOfRole.size === 1, source: r.source, url: r.url });
      groups.set(k.key, grp);
    }
  }
  const skills = profile ? knownSkills(profile) : [];
  const fitRank = { strong: 0, good: 1, stretch: 2, null: 3, undefined: 3, no: 4 };
  const all = [...groups.values()].map((g) => {
    const inProfile = g.category === 'skill' && g.key.startsWith('tech:') && skills.some((s) => norm(s).trim().replace(/ /g, '') === g.key.slice(5));
    const examples = g.examples.sort((a, b) => Number(b.only_gap) - Number(a.only_gap) || fitRank[a.fit] - fitRank[b.fit] || a.company.localeCompare(b.company)).slice(0, 5);
    const { labels, ...rest } = g;
    return {
      ...rest, examples,
      // Listed in the profile's skills but no entry shows it: an evidence gap, not a skill gap.
      in_profile: inProfile,
      advice: g.category !== 'skill' ? { years: 'Not learnable quickly: target roles whose years match, or show equivalent project depth honestly.', degree: 'Not a course gap: look for "or equivalent experience" wording; never imply a degree you lack.', language: 'A language takes months: note your real level (CEFR) and filter roles by it.', eligibility: 'Not learnable: filter these roles out or look for sponsorship.' }[g.category]
        : inProfile ? 'You list it, but no confirmed entry shows it: add evidence (a project, a bullet) before a course.'
          : 'Learnable: a small project that uses it gives you evidence an interviewer can ask about.',
    };
  });
  const rank = (a, b) => b.unlocks - a.unlocks || b.missing - a.missing || b.roles - a.roles || a.label.localeCompare(b.label);
  const gaps = all.filter((g) => g.category === 'skill' && g.roles >= min).sort(rank);
  const other = all.filter((g) => g.category !== 'skill' && g.roles >= min).sort(rank);
  return {
    scanned: { ...scanned, roles: roles.length, roles_with_gaps: roles.filter((r) => r.gaps.length).length },
    min, gaps, other,
    rules: 'Turn the top gaps into a learning plan. Never invent course links; if you search the web, cite every link. A course is not evidence: the plan ends in a project or task the user can put in their profile.',
  };
}

export function upskillText(r) {
  const s = r.scanned;
  const lines = [`upskill: ${s.roles} role(s) from ${s.scouts} scout(s) and ${s.applications} application(s); ${s.roles_with_gaps} with open must-haves`];
  if (!r.gaps.length && !r.other.length) {
    lines.push(s.roles ? `no gap appears in ${r.min}+ roles yet` : 'nothing screened yet: run a scout or an application first');
    return lines.join('\n');
  }
  const row = (g) => {
    const ex = g.examples.slice(0, 3).map((e) => `${e.company}: ${e.title}${e.fit ? ` (${e.fit})` : ''}${e.only_gap ? ' ← only gap' : ''}`).join('; ');
    return [`  ${g.label}  — ${g.roles} role(s): ${g.missing} missing, ${g.partial} partial${g.unlocks ? `, unlocks ${g.unlocks}` : ''}${g.in_profile ? '  [in your skills, no evidence]' : ''}`, `      e.g. ${ex}`];
  };
  if (r.gaps.length) lines.push('', 'learnable gaps (most roles unblocked first):', ...r.gaps.flatMap(row));
  if (r.other.length) lines.push('', 'other blockers (not a course):', ...r.other.flatMap(row));
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------
// Timeline gaps (returners) and segment detection.

const TIMELINE = ['experience', 'education', 'teaching'];
const ACTIVITY = ['projects', 'hackathons', 'opensource', 'awards', 'teaching', 'supervision'];

function span(e) {
  try {
    const a = monthIndex(e.start ?? e.date);
    const b = monthIndex(e.end ?? e.start ?? e.date, { end: true });
    return a == null || b == null ? null : [a, b];
  } catch { return null; }
}

function nameOf(e) {
  return String(allVariants(loc(e.org ?? e.institution ?? e.name ?? e.project ?? e.title ?? e.id, 'en'))[0] ?? e.id);
}

/**
 * Timeline gaps > minMonths between usable experience/education/teaching entries, plus the
 * gap from the last one to today when nothing is ongoing. Each gap lists what in the profile
 * already falls inside it (projects, courses, awards…) and the career break that explains it.
 */
export function timelineGaps(profile, { minMonths = GAP_MONTHS, now = today() } = {}) {
  const spans = [];
  for (const s of TIMELINE) for (const e of profile?.[s] ?? []) {
    if (!usable(e)) continue;
    const sp = span(e);
    if (sp) spans.push({ ref: `${s}:${e.id}`, name: nameOf(e), a: sp[0], b: sp[1] });
  }
  spans.sort((x, y) => x.a - y.a || x.b - y.b);
  const nowI = nowIndex(now);
  const gaps = [];
  let reach = null;
  let before = null;
  for (const s of spans) {
    if (reach != null && s.a - reach - 1 > minMonths) gaps.push({ from: reach + 1, to: s.a - 1, before, after: s });
    if (reach == null || s.b > reach) { reach = s.b; before = s; }
  }
  if (reach != null && nowI - reach > minMonths) gaps.push({ from: reach + 1, to: null, before, after: null });
  const breaks = (profile?.career_breaks ?? []).map((c) => ({ c, sp: span({ start: c.start, end: c.end ?? 'present' }) })).filter((x) => x.sp);
  return gaps.map((g) => {
    const to = g.to ?? nowI;
    const inside = [];
    for (const s of ACTIVITY) for (const e of profile?.[s] ?? []) {
      if (!usable(e)) continue;
      const sp = span(e);
      if (sp && sp[0] <= to && sp[1] >= g.from) inside.push({ ref: `${s}:${e.id}`, name: nameOf(e) });
    }
    const brk = breaks.find((x) => x.sp[0] <= g.from + 1 && x.sp[1] >= to - 1) ?? breaks.find((x) => x.sp[0] <= to && x.sp[1] >= g.from);
    const months = to - g.from + 1;
    return {
      from: ym(g.from), to: g.to == null ? 'present' : ym(g.to), months, ongoing: g.to == null,
      after_entry: g.before ? { ref: g.before.ref, name: g.before.name } : null,
      before_entry: g.after ? { ref: g.after.ref, name: g.after.name } : null,
      explained_by: brk ? { id: brk.c.id ?? null, reason: brk.c.reason ? loc(brk.c.reason, 'en') : null } : null,
      in_profile_during: inside,
      framings: framings({ months, ongoing: g.to == null, inside, brk: brk?.c }),
    };
  });
}

function framings({ months, ongoing, inside, brk }) {
  const out = [];
  if (!brk) out.push(`A one-line "Career break" (${months} months) with your own short reason, e.g. family care, health, relocation, travel, study. You owe no more detail than that; dossier stores it in profile.yaml career_breaks.`);
  if (inside.length) out.push(`You already have ${inside.length} profile entr${inside.length === 1 ? 'y' : 'ies'} in this period (${inside.map((i) => i.ref).join(', ')}): placing them near the top shows recent work.`);
  out.push('Recent courses, certificates or self-study you really did: add them to the profile (with dates) so they can be shown first.');
  out.push('Volunteering, freelance or caring work, if real: add it as an entry; never invent activity to fill the gap.');
  if (ongoing) out.push('For the summary line: one forward-looking sentence ("returning to … after a career break") that the user approves.');
  return out;
}

const FAMILIES = {
  software: ['software', 'developer', 'programmer', 'full stack', 'full-stack', 'backend', 'back-end', 'frontend', 'front-end', 'devops', 'sre', 'site reliability', 'mobile', 'web', 'platform engineer', 'entwickler', 'développeur', 'sviluppatore', 'informatiker'],
  data: ['data', 'analyst', 'analytics', 'scientist', 'machine learning', 'ml', 'ai', 'bi', 'business intelligence', 'statistic'],
  design: ['designer', 'ux', 'ui', 'graphic', 'gestalter'],
  product: ['product manager', 'product owner', 'product'],
  marketing: ['marketing', 'seo', 'content', 'brand', 'communications', 'social media'],
  sales: ['sales', 'account executive', 'business development', 'verkauf', 'vente', 'vendite'],
  finance: ['finance', 'financial', 'accountant', 'accounting', 'controller', 'auditor', 'audit', 'treasury', 'buchhalter', 'comptable', 'banking', 'investment'],
  teaching: ['teacher', 'lecturer', 'tutor', 'instructor', 'lehrer', 'enseignant', 'insegnante', 'professor'],
  healthcare: ['nurse', 'doctor', 'physician', 'pharmacist', 'therapist', 'pflege', 'infirmier', 'medical'],
  research: ['researcher', 'research', 'phd', 'postdoc', 'scientific'],
  operations: ['operations', 'logistics', 'supply chain', 'warehouse', 'procurement', 'project manager', 'coordinator'],
  hr: ['hr', 'human resources', 'recruiter', 'talent', 'people partner'],
  legal: ['lawyer', 'legal', 'paralegal', 'jurist', 'avocat', 'anwalt', 'compliance'],
  hospitality: ['chef', 'cook', 'waiter', 'barista', 'hotel', 'restaurant', 'hospitality', 'retail', 'cashier', 'store'],
  engineering: ['mechanical', 'electrical', 'civil', 'chemical', 'manufacturing', 'process engineer', 'hardware'],
};

/** Role families a title belongs to (a title may sit in several: "Data Engineer" → data + software?). */
export function roleFamilies(title) {
  const n = norm(title);
  const fams = Object.entries(FAMILIES).filter(([, kws]) => kws.some((k) => hasTerm(n, k))).map(([f]) => f);
  // "Engineer" alone in a tech title is software unless another engineering family says otherwise.
  if (!fams.length && /\bengineer\b|\bingenieur\b|\bingénieur\b|\bingegnere\b/i.test(title)) fams.push('software');
  return fams;
}

/** preferences.yaml `segment` (string or list), validated. */
export function explicitSegment(prefs) {
  const v = prefs?.segment ?? prefs?.defaults?.segment ?? null;
  if (v == null) return null;
  const list = (Array.isArray(v) ? v : [v]).map((x) => String(x).toLowerCase().trim()).filter((x) => SEGMENTS.includes(x));
  return list.length ? list : null;
}

/**
 * Segment: the stated one (preferences.yaml `segment:`), plus hints inferred from the profile:
 * career-change (target roles in a different family from most of the dated experience),
 * returner (no ongoing entry and > 6 months since the last one), career-break (an earlier
 * gap > 6 months in the last 5 years), new-grad (degree ending within a year, < 2 years of work).
 */
export function detectSegment(profile, prefs = {}, { now = today() } = {}) {
  const hints = [];
  const nowI = nowIndex(now);
  const goals = prefs?.goals ?? prefs?.defaults?.goals ?? {};
  const targets = (goals.roles ?? []).map(String);
  const targetFams = [...new Set(targets.flatMap(roleFamilies))];
  const famMonths = new Map();
  let total = 0;
  let overlap = 0;
  for (const e of profile?.experience ?? []) {
    if (!usable(e)) continue;
    const sp = span(e);
    if (!sp) continue;
    const months = Math.min(sp[1], nowI) - sp[0] + 1;
    if (months <= 0) continue;
    const title = allVariants(loc(e.titles ?? e.title, 'en'))[0] ?? allVariants(e.titles ?? e.title)[0] ?? '';
    const fams = roleFamilies(title);
    total += months;
    for (const f of fams.length ? fams : ['other']) famMonths.set(f, (famMonths.get(f) ?? 0) + months);
    if (fams.some((f) => targetFams.includes(f))) overlap += months;
  }
  const expFams = [...famMonths].sort((a, b) => b[1] - a[1]).map(([family, months]) => ({ family, months }));
  if (targets.length && targetFams.length && total >= 12 && overlap / total < 0.25) {
    hints.push({
      kind: 'career-change',
      detail: `target roles (${targets.join(', ')}) are ${targetFams.join('/')}; ${Math.round((100 * overlap) / total)}% of your ${total} dated months of experience are in that family`,
      evidence: { target_roles: targets, target_families: targetFams, experience_families: expFams, overlap_share: Math.round((100 * overlap) / total) / 100 },
    });
  }
  const gaps = timelineGaps(profile, { now });
  const trailing = gaps.find((g) => g.ongoing);
  if (trailing) hints.push({ kind: 'returner', detail: `nothing ongoing since ${trailing.from} (${trailing.months} months)`, evidence: trailing });
  const recent = gaps.filter((g) => !g.ongoing && monthIndex(g.to) >= nowI - 60);
  if (recent.length) hints.push({ kind: 'career-break', detail: `${recent.length} gap(s) > ${GAP_MONTHS} months in the last 5 years: ${recent.map((g) => `${g.from} → ${g.to}`).join(', ')}`, evidence: recent });
  const eduEnds = (profile?.education ?? []).filter(usable).map((e) => { try { return monthIndex(e.end ?? e.date, { end: true }); } catch { return null; } }).filter((x) => x != null);
  if (eduEnds.some((x) => x >= nowI - 12) && total < 24) hints.push({ kind: 'new-grad', detail: `a degree ends within a year of now and ${total} month(s) of dated work experience` });
  const explicit = explicitSegment(prefs);
  const inferred = [...new Set(hints.map((h) => (h.kind === 'career-break' ? null : h.kind)).filter(Boolean))];
  return {
    segment: explicit ?? null,
    source: explicit ? 'preferences' : inferred.length ? 'inferred' : null,
    inferred, hints,
    target_roles: targets,
    guidance: {
      'career-change': 'profile-matcher: career-change mode (map domain experience to must-haves with explicit evidence; never claim a title or years in the new field; propose a "career change" summary line for the user to approve)',
      returner: 'dossier gaps: truthful framings for each gap; the user decides what is shown',
      'career-break': 'dossier gaps: one-line career break with the user\'s own reason',
      'new-grad': 'projects and hackathons as skills evidence; keep the degree prominent',
    },
    set_with: explicit ? null : inferred.length ? `ask once, then preferences.yaml: segment: ${inferred[0]}` : null,
  };
}

export function segmentText(r) {
  const lines = [`segment: ${r.segment ? r.segment.join(', ') : 'not set'}${r.source === 'inferred' ? ` (inferred: ${r.inferred.join(', ')})` : ''}`];
  for (const h of r.hints) lines.push(`  · ${h.kind}: ${h.detail}`);
  if (!r.hints.length) lines.push('  no hints from the profile');
  if (r.set_with) lines.push(`  → ${r.set_with}`);
  return lines.join('\n');
}

export function gapsText(gaps) {
  if (!gaps.length) return `no timeline gap > ${GAP_MONTHS} months`;
  const lines = [];
  for (const g of gaps) {
    lines.push(`${g.from} → ${g.to}  (${g.months} months)${g.explained_by ? `  explained: career break${g.explained_by.reason ? ` — ${g.explained_by.reason}` : ''}` : ''}`);
    if (g.after_entry || g.before_entry) lines.push(`  between ${g.after_entry?.name ?? 'start'} and ${g.before_entry?.name ?? 'now'}`);
    if (g.in_profile_during.length) lines.push(`  in your profile during it: ${g.in_profile_during.map((i) => i.ref).join(', ')}`);
    for (const f of g.framings) lines.push(`  - ${f}`);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------
// Verifiability pack.

/** Newest file under <workspace>/imports (3 levels deep) whose name matches re. */
export function findImport(ws, re) {
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 3 || !fs.existsSync(dir)) return;
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) walk(p, depth + 1);
      else if (re.test(d.name)) found.push({ p, t: fs.statSync(p).mtimeMs });
    }
  };
  walk(path.join(ws, 'imports'), 0);
  return found.sort((a, b) => b.t - a.t)[0]?.p ?? null;
}

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** LinkedIn export date ("Nov 2025", "2025", "2025-11") → "YYYY-MM" | "YYYY" | null. */
export function linkedinMonth(s) {
  const t = String(s ?? '').trim();
  let m = t.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{4})$/);
  if (m && MON[m[1].toLowerCase()]) return `${m[2]}-${String(MON[m[1].toLowerCase()]).padStart(2, '0')}`;
  m = t.match(/^(\d{4})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}`;
  return /^\d{4}$/.test(t) ? t : null;
}

/** LinkedIn Positions.csv → [{company, title, start, end}] (end null = current). */
export function parsePositions(csvText) {
  const rows = parseCsv(csvText);
  const h = rows.findIndex((r) => r.some((c) => c.trim() === 'Company Name'));
  if (h < 0) return [];
  const header = rows[h].map((c) => c.trim());
  const col = (n) => header.indexOf(n);
  const get = (r, i) => (i >= 0 ? String(r[i] ?? '').trim() : '');
  return rows.slice(h + 1).filter((r) => r.some((c) => c.trim())).map((r) => ({
    company: get(r, col('Company Name')), title: get(r, col('Title')),
    start: linkedinMonth(get(r, col('Started On'))), end: linkedinMonth(get(r, col('Finished On'))),
  }));
}

const CERT_RE = /\b(certifi\w*|zertifi\w*|certificat\w*|certificazion\w*|credential|accredit\w*|licen[cs]e)\b|\b(AWS|Azure|GCP|Google Cloud|CKA|CKAD|PMP|PRINCE2|Scrum|ITIL|CFA|CPA|ACCA)\s+(Certified|Professional|Associate|Master|Practitioner)\b/i;

function textIf(...paths) {
  for (const p of paths) if (p && fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
  return null;
}

async function pdfTextSafe(p) {
  if (!fs.existsSync(p)) return null;
  try { const { pdfText } = await import('./pdf.mjs'); return pdfText(p); } catch { return null; }
}

/**
 * Checklist that a recruiter can verify what the CV says: identity consistency, links (with
 * the existing integrity link-check result), public links for projects, dates against the
 * LinkedIn export, credential links for certifications. Items: {id, label, status:
 * pass|warn|not_checked, detail, fix?, evidence?}. Never fetches anything itself.
 */
export async function verifyPack({ app, ws, profile }) {
  const items = [];
  const add = (id, label, status, detail, extra = {}) => items.push({ id, label, status, detail, ...extra });
  const selection = readJsonIf(path.join(app, 'selection.json'));
  const check = readJsonIf(path.join(app, 'check.json'));
  const letter = readJsonIf(path.join(app, 'letter.json'));
  const per = profile?.personal ?? {};
  const name = `${per.first_name ?? ''} ${per.last_name ?? ''}`.trim();

  // 1. Profile identity fields.
  const bad = [];
  if (!name) bad.push('name missing');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(per.email ?? ''))) bad.push('email missing or malformed');
  if (per.linkedin && !/^[A-Za-z0-9][A-Za-z0-9-]{2,99}$/.test(String(per.linkedin))) bad.push(`linkedin "${per.linkedin}" should be the handle only (linkedin.com/in/<handle>)`);
  if (per.github && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(String(per.github))) bad.push(`github "${per.github}" should be the username only`);
  const urls = [per.linkedin && `https://www.linkedin.com/in/${per.linkedin}`, per.github && `https://github.com/${per.github}`].filter(Boolean);
  add('identity_profile', 'Identity fields in the profile', bad.length ? 'warn' : 'pass',
    bad.length ? bad.join('; ') : `${name}, ${per.email}${urls.length ? `, ${urls.join(', ')}` : ''}`,
    bad.length ? { fix: 'Correct personal.* in profile.yaml (profile skill).' } : {});
  if (!per.linkedin || !per.github) {
    add('identity_links', 'LinkedIn and GitHub on file', 'warn', `missing: ${[!per.linkedin && 'LinkedIn', !per.github && 'GitHub'].filter(Boolean).join(', ')}`,
      { fix: 'Recruiters look you up; add the handle if you have one (and want it shown).' });
  }

  // 2. Same name / email / phone / city on the CV and the letter.
  const usedEmail = check?.metrics?.email?.used ?? per.email;
  const city = per.address?.city ?? null;
  const want = { name, email: usedEmail, phone: per.phone ?? null, city };
  const inc = selection?.header?.include ?? {};
  const look = (txt, which, include) => {
    if (txt == null) return add(`identity_${which}`, `Identity on the ${which === 'cv' ? 'CV' : 'letter'}`, 'not_checked', `no extracted text (build the ${which === 'cv' ? 'CV' : 'letter'} first, or install poppler)`);
    const flat = txt.replace(/\s+/g, ' ');
    const digits = txt.replace(/[^\d+]/g, '');
    const missing = [];
    if (want.name && !flat.toLowerCase().includes(want.name.toLowerCase())) missing.push(`name "${want.name}"`);
    if (want.email && include.email !== false && !flat.includes(want.email)) missing.push(`email ${want.email}`);
    if (want.phone && include.phone !== false && !digits.includes(String(want.phone).replace(/[^\d+]/g, ''))) missing.push(`phone ${want.phone}`);
    if (want.city && include.address !== false && include.address !== 'none' && !flat.toLowerCase().includes(String(want.city).toLowerCase())) missing.push(`city ${want.city}`);
    add(`identity_${which}`, `Identity on the ${which === 'cv' ? 'CV' : 'letter'}`, missing.length ? 'warn' : 'pass',
      missing.length ? `not found intact: ${missing.join(', ')}` : 'name, email, phone and city match the profile',
      missing.length ? { fix: 'Rebuild after correcting the profile; check the header include settings in answers.json.' } : {});
  };
  look(textIf(path.join(app, 'cv', 'extracted.txt')) ?? await pdfTextSafe(path.join(app, 'cv', 'resume.pdf')), 'cv', { email: inc.email, phone: inc.phone, address: inc.address });
  if (letter || fs.existsSync(path.join(app, 'letter', 'letter.pdf'))) {
    const ans = readJsonIf(path.join(app, 'answers.json')) ?? {};
    look(textIf(path.join(app, 'letter', 'extracted.txt')) ?? await pdfTextSafe(path.join(app, 'letter', 'letter.pdf')), 'letter', ans.include ?? {});
  }
  // LinkedIn's own name (data export Profile.csv) and GitHub inventory user.
  const prof = findImport(ws, /^profile\.csv$/i);
  if (prof) {
    const rows = parseCsv(fs.readFileSync(prof, 'utf8'));
    const h = rows.findIndex((r) => r.some((c) => c.trim() === 'First Name'));
    const r = h >= 0 ? rows[h + 1] : null;
    if (r) {
      const hd = rows[h].map((c) => c.trim());
      const li = `${r[hd.indexOf('First Name')] ?? ''} ${r[hd.indexOf('Last Name')] ?? ''}`.trim();
      const same = norm(li) === norm(name);
      add('identity_linkedin', 'Name on LinkedIn', same ? 'pass' : 'warn', same ? `LinkedIn export: ${li}` : `LinkedIn says "${li}", the CV says "${name}"`,
        same ? {} : { fix: 'Use the same name on both (a recruiter compares them).' });
    }
  }
  const inv = readJsonIf(path.join(ws, 'github', 'repos.json'));
  if (inv?.user && per.github) {
    const same = String(inv.user).toLowerCase() === String(per.github).toLowerCase();
    add('identity_github', 'GitHub account', same ? 'pass' : 'warn', same ? `github.com/${per.github} is the synced account` : `profile says ${per.github}, the synced GitHub account is ${inv.user}`,
      same ? {} : { fix: 'Fix personal.github or re-run `dossier github sync` for the right account.' });
  }

  // 3. Every link on the CV, with the existing link-check result.
  if (selection) {
    const tex = textIf(path.join(app, 'cv', 'resume.tex')) ?? '';
    const links = linksOf(selection, profile, { tex });
    const integ = readJsonIf(path.join(app, 'integrity.json'));
    const res = new Map((integ?.items?.find((i) => i.id === 'links_resolve')?.evidence ?? []).filter((l) => l && l.url).map((l) => [l.url, l]));
    const ev = links.map((url) => ({ url, ok: res.get(url)?.ok ?? null, status: res.get(url)?.status ?? 'not_checked' }));
    const broken = ev.filter((l) => l.ok === false);
    const unchecked = ev.filter((l) => l.ok == null);
    add('links', 'Links on the CV', broken.length ? 'warn' : !ev.length ? 'pass' : unchecked.length === ev.length ? 'not_checked' : 'pass',
      !ev.length ? 'no links on the CV' : broken.length ? `${broken.length} broken: ${broken.map((l) => `${l.url} (${l.status})`).join(', ')}`
        : `${ev.length - unchecked.length}/${ev.length} resolved${unchecked.length ? `, ${unchecked.length} not checked` : ''}`,
      { evidence: ev, ...(broken.length || unchecked.length ? { fix: broken.length ? 'Fix or remove the broken links, then rebuild.' : 'Run `dossier integrity APP --links` to check them.' } : {}) });

    // 4. Projects named on the CV: public link, or marked private.
    const idx = indexProfile(profile);
    const privateRepos = new Set((inv?.repos ?? []).filter((r) => r.private).flatMap((r) => [r.url, `https://github.com/${r.full_name}`].filter(Boolean).map((u) => u.toLowerCase())));
    const proj = [];
    for (const s of selection.sections ?? []) {
      if (!['projects', 'hackathons', 'opensource'].includes(s.key)) continue;
      for (const sel of s.entries ?? []) {
        const e = idx.get(sel.ref)?.entry;
        if (!e) continue;
        const ls = (sel.links ?? e.links ?? []).map((l) => (typeof l === 'string' ? l : l.url)).filter(Boolean);
        const priv = ls.filter((u) => privateRepos.has(u.toLowerCase().replace(/\/$/, '')));
        const status = priv.length ? 'warn' : ls.length || e.private === true ? 'pass' : 'warn';
        proj.push({ ref: sel.ref, name: nameOf(e), status, links: ls,
          detail: priv.length ? `links to a private repo (${priv.join(', ')}): a recruiter gets a 404` : ls.length ? ls[0] : e.private === true ? 'marked private (no public link expected)' : 'no public link' });
      }
    }
    const pw = proj.filter((p) => p.status === 'warn');
    if (proj.length) {
      add('projects_public', 'Projects can be looked at', pw.length ? 'warn' : 'pass',
        pw.length ? pw.map((p) => `${p.name}: ${p.detail}`).join('; ') : `${proj.length} project(s) with a public link or marked private`,
        { evidence: proj, ...(pw.length ? { fix: 'Add a public link (repo, demo, Devpost) to the entry, or set `private: true` on it so the interview pack is ready to explain why.' } : {}) });
    }

    // 5. Dates against the LinkedIn export.
    const pos = findImport(ws, /^positions.*\.csv$/i);
    const exp = (selection.sections ?? []).filter((s) => s.key === 'experience').flatMap((s) => s.entries ?? []).map((sel) => ({ sel, e: idx.get(sel.ref)?.entry })).filter((x) => x.e);
    if (!pos) {
      if (exp.length) add('dates_linkedin', 'Dates match LinkedIn', 'not_checked', 'no LinkedIn export in imports/', { fix: 'Optional: download your LinkedIn data (Settings → Data privacy → Get a copy) and unzip it into <workspace>/imports/.' });
    } else {
      const rows = parsePositions(fs.readFileSync(pos, 'utf8'));
      const diffs = [];
      const ok = [];
      for (const { sel, e } of exp) {
        const org = String(loc(e.org, 'en') ?? '');
        const row = rows.find((r) => companyMatch(r.company, org) === 'exact') ?? rows.find((r) => companyMatch(r.company, org));
        if (!row) { diffs.push(`${org}: not on your LinkedIn`); continue; }
        // Same month (a year-only date matches any month of that year); both open-ended counts as equal.
        const cmp = (a, b) => {
          if (!a || !b) return !a && !b;
          const n = Math.min(String(a).length, String(b).length, 7);
          return String(a).slice(0, n) === String(b).slice(0, n);
        };
        const cvEnd = String(e.end ?? '').toLowerCase() === 'present' ? null : e.end ?? null;
        const same = cmp(e.start ? String(e.start) : null, row.start) && cmp(cvEnd ? String(cvEnd) : null, row.end);
        if (same) ok.push(sel.ref);
        else diffs.push(`${org}: CV ${e.start ?? '?'} – ${e.end ?? '?'}, LinkedIn ${row.start ?? '?'} – ${row.end ?? 'present'}`);
      }
      add('dates_linkedin', 'Dates match LinkedIn', diffs.length ? 'warn' : 'pass', diffs.length ? diffs.join('; ') : `${ok.length} experience entr${ok.length === 1 ? 'y' : 'ies'} match`,
        diffs.length ? { fix: 'Make the dates agree (fix whichever is wrong); recruiters compare them.' } : {});
    }

    // 6. Certifications claimed on the CV: credential link or id.
    const certs = [];
    for (const s of selection.sections ?? []) {
      for (const sel of s.entries ?? []) {
        const e = idx.get(sel.ref)?.entry;
        if (!e) continue;
        const label = [sel.title, ...allVariants(e.title), ...allVariants(e.name), ...allVariants(e.degree)].filter(Boolean).join(' ');
        if (e.kind !== 'certification' && !CERT_RE.test(label)) continue;
        const has = Boolean(e.credential_url || e.credential_id || (e.links ?? []).length);
        certs.push({ ref: sel.ref, name: allVariants(e.title ?? e.name ?? e.degree)[0] ?? e.id, has, credential: e.credential_url ?? e.credential_id ?? (e.links ?? [])[0]?.url ?? null });
      }
      if (s.key === 'skills') {
        for (const row of s.rows ?? []) for (const it of row.items ?? []) if (CERT_RE.test(String(it))) certs.push({ ref: 'skills', name: String(it), has: false, credential: null });
      }
    }
    if (certs.length) {
      const no = certs.filter((c) => !c.has);
      add('certifications', 'Certifications can be verified', no.length ? 'warn' : 'pass',
        no.length ? `no credential link or id: ${no.map((c) => c.name).join(', ')}` : `${certs.length} with a credential link or id`,
        { evidence: certs, ...(no.length ? { fix: 'Add credential_url (or credential_id) to the entry in profile.yaml; a skills-row certification needs its own awards entry.' } : {}) });
    }
  } else {
    add('links', 'Links on the CV', 'not_checked', 'selection.json missing: build the application first');
  }

  const summary = items.reduce((a, i) => ({ ...a, [i.status]: (a[i.status] ?? 0) + 1 }), { pass: 0, warn: 0, not_checked: 0 });
  return { app, summary, items };
}

export function verifyText(r) {
  const mark = { pass: '✓', warn: '!', not_checked: '·' };
  const lines = [`verifiability: ${r.summary.pass} pass, ${r.summary.warn} warn, ${r.summary.not_checked} not checked`];
  for (const i of r.items) {
    lines.push(`${mark[i.status] ?? '?'} ${i.label}: ${i.detail}`);
    if (i.fix && i.status !== 'pass') lines.push(`    fix: ${i.fix}`);
  }
  return lines.join('\n');
}
