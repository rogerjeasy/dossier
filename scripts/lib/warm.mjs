// Warm paths: who the user already knows at a company, ranked by how useful they are for a
// given role, plus contact people the posting itself names. Sources are only the user's own
// LinkedIn export (Connections.csv) and the posting text — nothing is looked up or scraped.
import fs from 'node:fs';
import path from 'node:path';
import { parseConnections, connectionsAt, findConnectionsCsv } from './linkedin.mjs';
import { profilePaths } from './profile.mjs';

/** An export older than this misses recent connections: say so once. */
export const STALE_EXPORT_DAYS = 90;

const cache = new Map(); // file → {mtimeMs, list}

/**
 * The user's connections from the newest Connections*.csv under <workspace>/imports.
 * → {file, age_days, stale, connections} or null when there is no export.
 */
export function loadConnections(workspace, { now = Date.now() } = {}) {
  const file = findConnectionsCsv(workspace);
  if (!file) return null;
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  let hit = cache.get(file);
  if (!hit || hit.mtimeMs !== st.mtimeMs) {
    let list = [];
    try { list = parseConnections(fs.readFileSync(file, 'utf8')); } catch { list = []; }
    hit = { mtimeMs: st.mtimeMs, list };
    cache.set(file, hit);
  }
  const age_days = Math.max(0, Math.floor((now - st.mtimeMs) / 86_400_000));
  return { file, age_days, stale: age_days > STALE_EXPORT_DAYS, connections: hit.list };
}

// Job families: a connection in the same family as the role is likely near the hiring team.
const FAMILIES = [
  ['engineering', /\b(engineer\w*|developer|entwickler\w*|ingénieur\w*|ingegner\w*|software|devops|sre|backend|frontend|full[- ]?stack|platform|infrastructure|architect\w*|programm\w*)\b/i],
  ['data', /\b(data|machine learning|ml|ai|artificial intelligence|scientist|analytics|analyst|statistic\w*|nlp|llm|research engineer)\b/i],
  ['product', /\b(product|produkt\w*|produit|prodotto)\b/i],
  ['design', /\b(design\w*|ux|ui|user research\w*)\b/i],
  ['sales', /\b(sales|vertrieb|account executive|business development|commercial|vente\w*|vendit\w*)\b/i],
  ['marketing', /\b(marketing|growth|brand|communications?|content)\b/i],
  ['finance', /\b(finance|financial|accounting|controller|treasury|audit\w*|actuar\w*|risk|quant\w*|finanz\w*)\b/i],
  ['operations', /\b(operations|ops|logistics|supply chain|procurement)\b/i],
  ['legal', /\b(legal|counsel|lawyer|compliance|jurist\w*|avocat\w*|avvocat\w*)\b/i],
  ['consulting', /\b(consult\w*|berater\w*|advisory)\b/i],
];
const RECRUITING = /\b(recruit\w*|talent|sourc(er|ing)|people partner|hr\b|human resources|personal\w*|ressources humaines|risorse umane|staffing|hiring)\b/i;
const LEADERSHIP = /\b(head|director|direktor\w*|directeur\w*|vp|vice president|chief|c[a-z]o|chro|founder|co-founder|manager|lead|leiter\w*|responsable|team ?lead)\b/i;
const GENERIC = new Set(['senior', 'junior', 'lead', 'principal', 'staff', 'manager', 'head', 'intern', 'associate', 'specialist',
  'and', 'the', 'for', 'with', 'of', 'in', 'at', 'team', 'group', 'global', 'director', 'vice', 'president', 'working', 'student', 'm/w/d', 'f/m/d', 'w/m/d']);

const familiesOf = (s) => new Set(FAMILIES.filter(([, re]) => re.test(String(s ?? ''))).map(([k]) => k));
const tokensOf = (s) => new Set(String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .split(/[^a-z0-9+#]+/).filter((t) => t.length >= 3 && !GENERIC.has(t)));

/**
 * How useful one connection is for a role: 'team' (same function, maybe the hiring team),
 * 'recruiting' (can route the application), 'leadership' (a manager elsewhere in the company),
 * 'other'. Leaders in the same function count as team, ranked first.
 */
export function relevance(position, { role = '', department = '' } = {}) {
  const pos = String(position ?? '');
  const target = `${role} ${department}`;
  if (RECRUITING.test(pos)) return { why: 'recruiting', rank: 2 };
  const fam = familiesOf(target);
  const shared = [...familiesOf(pos)].some((f) => fam.has(f));
  const toks = tokensOf(target);
  const overlap = [...tokensOf(pos)].some((t) => toks.has(t));
  const lead = LEADERSHIP.test(pos);
  if (shared || overlap) return { why: 'team', rank: lead ? 0 : 1 };
  if (lead) return { why: 'leadership', rank: 3 };
  return { why: 'other', rank: 4 };
}

export const WHY_LABEL = { team: 'works in this area', recruiting: 'recruiting', leadership: 'leadership', other: 'works there' };

/**
 * People the user knows at `company`, best first for this role. Exact company matches before
 * partial ones ("Google Cloud" for "Google"), then by relevance, then most recently connected.
 */
export function warmPaths(connections, company, { role = '', department = '', limit = 50 } = {}) {
  const people = connectionsAt(connections ?? [], company)
    .map((c) => ({ name: c.name, position: c.position || null, company: c.company || null, connected_on: c.connected_on ?? null,
      url: c.url ?? null, match: c.match, ...relevance(c.position, { role, department }) }))
    .sort((a, b) => (a.match === b.match ? 0 : a.match === 'exact' ? -1 : 1) || a.rank - b.rank
      || String(b.connected_on ?? '').localeCompare(String(a.connected_on ?? '')));
  const relevant = people.filter((p) => p.match === 'exact' && (p.why === 'team' || p.why === 'recruiting')).length;
  return {
    company,
    count: people.filter((p) => p.match === 'exact').length,
    maybe: people.filter((p) => p.match === 'partial').length,
    relevant,
    people: people.slice(0, limit).map(({ rank, ...p }) => ({ ...p, label: WHY_LABEL[p.why] })),
  };
}

// "Contact: Jane Doe", "Ihre Ansprechpartnerin: Frau Anna Muster", "Votre contact : …", "Referente: …".
const CONTACT_LABEL = String.raw`(?:contact(?: person)?|your contact|recruiter|hiring manager|talent (?:acquisition )?partner|questions\?? (?:contact|reach out to)|ihre? ansprechpartner(?:in)?|ansprechpartner(?:in)?|kontaktperson|kontakt|votre contact|interlocut(?:eur|rice)|personne de contact|contatto|persona di contatto|referente)`;
// Names stay on one line: [ \t] instead of \s, so "Anna Muster\nVotre contact" is not one name.
const NAME = String.raw`((?:(?:Frau|Herr|Mme|M\.|Mr\.?|Ms\.?|Mrs\.?|Dr\.?|Sig\.(?:ra)?)[ \t]+)?\p{Lu}[\p{L}'’-]+(?:[ \t]+(?:(?:von|van|de|di|da|del|der|le|la)[ \t]+)?\p{Lu}[\p{L}'’-]+){1,2})`;
const CONTACT_RE = new RegExp(`${CONTACT_LABEL}[ \\t]*[:\\-–][ \\t]*${NAME}`, 'giu');
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const NOREPLY = /^(no-?reply|do-?not-?reply|noreply|privacy|datenschutz|dpo|gdpr)@/i;

/**
 * Contact people and addresses the posting itself names (public, given by the employer).
 * → [{name?, email?, source: 'posting', hint}]
 */
export function postingContacts(text) {
  const t = String(text ?? '');
  const out = [];
  const seen = new Set();
  for (const m of t.matchAll(CONTACT_RE)) {
    const name = m[1].replace(/\s+/g, ' ').trim();
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    // An address on the same line, right after the name, belongs to that person.
    const after = t.slice(m.index + m[0].length, m.index + m[0].length + 120).split('\n')[0].match(EMAIL_RE)?.[0] ?? null;
    if (after) seen.add(after.toLowerCase());
    out.push({ name, email: after && !NOREPLY.test(after) ? after : null, source: 'posting', hint: m[0].split(/[:\-–]/)[0].trim() });
  }
  for (const e of t.match(EMAIL_RE) ?? []) {
    if (seen.has(e.toLowerCase()) || NOREPLY.test(e)) continue;
    seen.add(e.toLowerCase());
    out.push({ name: null, email: e, source: 'posting', hint: /^(jobs?|careers?|recruit\w*|hr|talent|bewerbung\w*|karriere|candidature\w*|lavora)/i.test(e) ? 'general inbox' : 'address in the posting' });
  }
  return out.slice(0, 6);
}

/** LinkedIn headline/About drafts older than the profile → they may undersell recent changes. */
export function linkedinDraftsStale(workspace) {
  const dir = path.join(workspace, 'profile', 'linkedin');
  const prof = profilePaths(workspace).profile;
  let pm;
  try { pm = fs.statSync(prof).mtimeMs; } catch { return null; }
  if (!fs.existsSync(dir)) return null;
  const drafts = fs.readdirSync(dir).filter((f) => /^(headline|about)/i.test(f)).map((f) => path.join(dir, f));
  if (!drafts.length) return null;
  const newest = Math.max(...drafts.map((f) => fs.statSync(f).mtimeMs));
  return newest < pm ? { stale: true, drafts, note: 'Your profile changed after your LinkedIn headline/About drafts — worth refreshing them (outreach skill).' } : { stale: false, drafts };
}
