// Term normalisation and matching, shared by keyword coverage and truth guardrails.
import fs from 'node:fs';
import path from 'node:path';
import { PLUGIN_ROOT, loc } from './util.mjs';

/** Lowercase, strip accents, unify separators; keeps + and # (C++, C#). */
export function norm(s) {
  return ` ${String(s ?? '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[‐-―]/g, '-')
    .replace(/(\w)\.(?=\w)/g, '$1 ') // node.js → node js
    .replace(/[^a-z0-9+#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;
}

function forms(term) {
  const n = norm(term).trim();
  if (!n) return [];
  const out = new Set([n, n.replace(/ /g, '')]);
  if (n.endsWith('s') && n.length > 3) out.add(n.slice(0, -1));
  else out.add(`${n}s`);
  return [...out].filter(Boolean);
}

// Light English stemming so "Debugged" counts for "debugging", "deployments" for "deployment".
// Only words of ≥ 5 letters are stemmed, and the stem must keep ≥ 4 letters, so names and
// short tech terms ("Go", "Rust", "Spring", "String") are always matched exactly.
const SUFFIXES = ['ations', 'ation', 'ings', 'ing', 'ed', 'es', 's'];
export function stemWord(w) {
  if (!/^[a-z]{5,}$/.test(w)) return w;
  for (const suf of SUFFIXES) {
    if (!w.endsWith(suf)) continue;
    let st = w.slice(0, -suf.length);
    if (st.length < 4) continue;
    if (/([b-df-hj-np-tv-z])\1$/.test(st) && !/(ll|ss|zz)$/.test(st)) st = st.slice(0, -1); // debugg → debug
    return st;
  }
  return w;
}

function stemmedHas(normText, term) {
  const tw = norm(term).trim().split(' ').filter(Boolean);
  if (!tw.length || !tw.some((w) => /^[a-z]{5,}$/.test(w))) return false; // nothing to stem
  const want = tw.map(stemWord);
  const toks = normText.trim().split(' ').map(stemWord);
  for (let i = 0; i + want.length <= toks.length; i++) {
    if (want.every((w, k) => toks[i + k] === w)) return true;
  }
  return false;
}

/**
 * Does normalised text contain the term (as whole words, in any simple form)?
 * { stem: true } also accepts other word forms of the same word (debugged ↔ debugging).
 * Keyword coverage stems; the truth guardrails stem only the evidence side, so a resume
 * may say "debugging" when the profile says "Debugged", never the other way round.
 */
export function hasTerm(normText, term, { stem = false } = {}) {
  if (!term) return false;
  const fs = forms(term);
  if (fs.some((f) => normText.includes(` ${f} `))) return true;
  if (stem && stemmedHas(normText, term)) return true;
  // "nodejs" vs text "node js": compare single-word forms against adjacent-token joins.
  const single = fs.filter((f) => !f.includes(' '));
  if (!single.length) return false;
  const toks = normText.trim().split(' ');
  for (let i = 0; i < toks.length - 1; i++) if (single.includes(toks[i] + toks[i + 1])) return true;
  return false;
}

let techCache = null;
/** Built-in technology vocabulary (references/tech-terms.txt), one term per line. */
export function builtinTech() {
  if (techCache) return techCache;
  const p = path.join(PLUGIN_ROOT, 'references', 'tech-terms.txt');
  techCache = fs.existsSync(p)
    ? fs.readFileSync(p, 'utf8').split('\n').map((l) => l.replace(/#.*$/, '').trim()).filter(Boolean)
    : [];
  return techCache;
}

/** Terms of a requirement: strings or {en,fr,de} objects, resolved for lang. */
export function termsOf(req, lang) {
  return (req.terms ?? []).map((t) => loc(t, lang)).filter(Boolean);
}

/**
 * Keyword coverage of extracted resume text against job.json.
 * A requirement counts as covered when at least one of its terms appears (or `min` of them).
 */
export function coverage(text, job, lang, { yearsOf = null } = {}) {
  const t = norm(text);
  const req = (list) => (list ?? []).map((r) => {
    const check = r.check ?? 'keywords';
    if (check === 'years') {
      const have = yearsOf ? yearsOf(r.years_scope ?? 'professional') : null;
      return { id: r.id, text: r.text, check, years_min: r.years_min, years_found: have,
        found: have == null ? [] : [`${have} years`], covered: have != null && r.years_min != null && have >= r.years_min };
    }
    if (check === 'judgment') return { id: r.id, text: r.text, check, found: [], covered: null };
    const terms = termsOf(r, lang);
    const found = terms.filter((x) => hasTerm(t, x, { stem: true }));
    // `min`: a list the posting wants "a mix of" (skill tags, "several of: …") is ONE
    // requirement, covered when at least `min` of its terms appear.
    const min = Number.isInteger(r.min) && r.min > 0 ? Math.min(r.min, terms.length || 1) : 1;
    return { id: r.id, text: r.text, check, terms, found, ...(min > 1 ? { min } : {}),
      covered: terms.length === 0 || found.length >= min };
  });
  const must = req(job?.must_haves);
  const nice = req(job?.nice_to_haves);
  const keys = (job?.key_terms ?? []).map((k) => loc(k, lang)).filter(Boolean);
  const keyFound = keys.filter((k) => hasTerm(t, k, { stem: true }));
  const pct = (a, b) => (b ? Math.round((100 * a) / b) : 100);
  // Judgment requirements (covered === null) are left to the reviewer, not scored here.
  const scored = (list) => list.filter((r) => r.covered !== null);
  return {
    must_haves: must,
    nice_to_haves: nice,
    key_terms: { total: keys.length, found: keyFound, missing: keys.filter((k) => !keyFound.includes(k)) },
    scores: {
      must_have_pct: pct(scored(must).filter((r) => r.covered).length, scored(must).length),
      nice_to_have_pct: pct(scored(nice).filter((r) => r.covered).length, scored(nice).length),
      key_terms_pct: pct(keyFound.length, keys.length),
      judgment_requirements: [...must, ...nice].filter((r) => r.covered === null).length,
    },
  };
}
