// Writing linter (design v0.3 §6.2): deterministic AI-voice and writing-quality checks on
// CV bullets, the summary and the letter body. Rules: references/lint-rules.yaml, merged with
// <workspace>/profile/lint-rules.yaml. Placeholders are errors; everything else warns.
import fs from 'node:fs';
import path from 'node:path';
import { PLUGIN_ROOT, readYaml, workspaceDir } from './util.mjs';

const DEFAULTS_PATH = path.join(PLUGIN_ROOT, 'references', 'lint-rules.yaml');
const LIST_KEYS = ['terms', 'patterns', 'baseline_markers', 'vague_nouns'];

const clone = (x) => JSON.parse(JSON.stringify(x));
const termOf = (t) => (typeof t === 'string' ? t : t?.term);
const sameItem = (a, b) => String(termOf(a)).toLowerCase() === String(termOf(b)).toLowerCase();

/** The list a rule's `add` / `remove` act on. */
function listKey(rule) {
  return LIST_KEYS.find((k) => Array.isArray(rule[k])) ?? (rule.pattern ? 'patterns' : 'terms');
}

function mergeRule(base, over) {
  const rule = base ? clone(base) : {};
  for (const [k, v] of Object.entries(over ?? {})) {
    if (k === 'add' || k === 'remove') continue;
    rule[k] = clone(v);
  }
  const key = listKey(rule);
  if (over?.add) {
    if (key === 'patterns' && rule.pattern && !rule.patterns) { rule.patterns = [rule.pattern]; delete rule.pattern; }
    rule[key] = [...(rule[key] ?? []), ...[].concat(over.add)];
  }
  if (over?.remove) {
    const rm = [].concat(over.remove);
    rule[key] = (rule[key] ?? []).filter((t) => !rm.some((r) => sameItem(t, r)));
  }
  return rule;
}

/**
 * Lint rules: plugin defaults merged with the user's `<workspace>/profile/lint-rules.yaml`
 * (`disable: [ids]`, `rules: {id: {add, remove, <threshold>: value, enabled, severity}}`,
 * new ids = custom rules with `terms` or `patterns`).
 */
export function loadLintRules(workspace) {
  const defaults = readYaml(DEFAULTS_PATH)?.rules ?? {};
  const rules = {};
  for (const [id, r] of Object.entries(defaults)) rules[id] = { enabled: true, ...clone(r) };
  const sources = [DEFAULTS_PATH];
  const ws = workspace === undefined ? safeWorkspace() : workspace;
  const userPath = ws ? path.join(ws, 'profile', 'lint-rules.yaml') : null;
  if (userPath && fs.existsSync(userPath)) {
    const user = readYaml(userPath) ?? {};
    sources.push(userPath);
    for (const [id, over] of Object.entries(user.rules ?? {})) {
      if (over === false) { if (rules[id]) rules[id].enabled = false; continue; }
      rules[id] = { enabled: true, ...mergeRule(rules[id], over) };
    }
    for (const id of [].concat(user.disable ?? [])) if (rules[id]) rules[id].enabled = false;
  }
  Object.defineProperty(rules, 'sources', { value: sources, enumerable: false });
  return rules;
}

function safeWorkspace() {
  try { return workspaceDir({ required: false }); } catch { return null; }
}

// ---------------------------------------------------------------------------------------

const strip = (s) => String(s ?? '').replace(/\*\*/g, '');
const words = (s) => strip(s).split(/\s+/).filter(Boolean);
const short = (s, n = 90) => { const t = strip(s).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const B0 = '(?<![\\p{L}\\p{N}])';
const B1 = '(?![\\p{L}\\p{N}])';

/** "cutting-edge" also matches "cutting edge"; "today's" matches "today’s". */
function termRegex(term) {
  const body = escRe(String(term).trim())
    .replace(/-|\s+/g, '[-\\s]?')
    .replace(/'/g, "['’]");
  return new RegExp(`${B0}${body}${B1}`, 'giu');
}

function kindOf(item) {
  if (item.kind) return item.kind;
  const w = String(item.where ?? '');
  if (w === 'summary' || w === 'headline') return 'summary';
  if (w.startsWith('letter')) return 'letter';
  return 'bullet';
}

const applies = (rule, kind) => rule?.enabled !== false && (!rule.applies_to || [].concat(rule.applies_to).includes(kind));

function compile(p) {
  try { return new RegExp(p, 'gu'); } catch { return null; }
}

const STOP = new Set(('a an the and or of to in on for with from at by over under than up down more less about around nearly '
  + 'approximately roughly per its their this that which while as into across within each every all some our my his her '
  + 'was were is are be been being has have had it they them').split(' '));
const VERBISH = new Set(('increase increased increasing improve improved improving boost boosted boosting reduce reduced reducing cut cuts '
  + 'achieve achieved achieving drive drove driven deliver delivered raise raised grew grow lower lowered decrease decreased '
  + 'enhance enhanced enhancing optimize optimized optimise optimised accelerate accelerated generate generated').split(' '));

function contextFreeNumbers(text, rule) {
  const hits = [];
  const vague = new Set((rule.vague_nouns ?? []).map((w) => String(w).toLowerCase()));
  const markers = (rule.baseline_markers ?? []).map((m) => { try { return new RegExp(m, 'iu'); } catch { return null; } }).filter(Boolean);
  const before = rule.window_before ?? 5;
  const after = rule.window_after ?? 3;
  for (const sentence of strip(text).split(/(?<=[.;!?])\s+/)) {
    if (markers.some((m) => m.test(sentence))) continue;
    for (const m of sentence.matchAll(/(?<![\p{L}\p{N}.])(\d+(?:[.,]\d+)?)\s?(%|percent\b|x(?![\p{L}])|×)/giu)) {
      const left = sentence.slice(0, m.index).match(/[\p{L}][\p{L}'’-]*/gu) ?? [];
      const right = sentence.slice(m.index + m[0].length).match(/[\p{L}][\p{L}'’-]*/gu) ?? [];
      const win = [...left.slice(-before), ...right.slice(0, after)].map((w) => w.toLowerCase());
      const vagueHit = win.find((w) => vague.has(w));
      const content = win.filter((w) => w.length >= 3 && !STOP.has(w) && !vague.has(w) && !VERBISH.has(w) && !/(?:ed|ing)$/.test(w));
      if (vagueHit || !content.length) {
        hits.push({ match: m[0].trim(), why: vagueHit ? `measures only "${vagueHit}"` : 'no measured quantity next to it' });
      }
    }
  }
  return hits;
}

/**
 * Lint a list of texts. items: [{where, text, kind?}] — kind is inferred from where
 * ('summary' | 'headline' → summary, 'letter…' → letter, else a bullet '<ref>.<bullet_id>').
 * opts.exempt: text whose wording is not the candidate's (e.g. quotes the letter cites) —
 * a banned term that appears in it is not flagged.
 * opts.lang: the text's language (en | fr | de | it …). A rule's `languages` limits its base
 * `terms` / `pattern(s)` to those languages; `terms_by_lang` / `patterns_by_lang` add lists
 * for one language. Without a lang every base list applies (and no per-language one).
 */
export function lintTexts(items, { rules, exempt = '', lang = null } = {}) {
  rules = rules ?? loadLintRules();
  const findings = [];
  const add = (rule, ruleId, where, text, message, extra = {}) =>
    findings.push({ rule: ruleId, severity: rule.severity === 'error' ? 'error' : 'warning', where, text, message, ...extra });
  const list = (items ?? []).filter((i) => i && i.text && String(i.text).trim());
  const exemptText = strip(exempt);

  for (const item of list) {
    const kind = kindOf(item);
    const text = strip(item.text);
    const label = item.label ? `${item.label}: ` : '';
    for (const [id, rule] of Object.entries(rules)) {
      if (!applies(rule, kind)) continue;
      const baseOk = !rule.languages || !lang || [].concat(rule.languages).includes(lang);
      // Term lists (banned_lexicon, weak_phrases, custom lexicons).
      const terms = [...(baseOk && Array.isArray(rule.terms) ? rule.terms : []), ...(lang ? rule.terms_by_lang?.[lang] ?? [] : [])];
      if (terms.length) {
        const seen = new Set();
        for (const t of terms) {
          const term = termOf(t);
          if (!term) continue;
          const re = termRegex(term);
          if (exemptText && termRegex(term).test(exemptText)) continue;
          for (const m of text.matchAll(re)) {
            const next = text.slice(m.index + m[0].length).match(/^[\s-]*([\p{L}]+)/u)?.[1]?.toLowerCase();
            if (typeof t === 'object' && next && (t.except_before ?? []).map((x) => String(x).toLowerCase()).includes(next)) continue;
            const key = m[0].toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            add(rule, id, item.where, m[0], `${label}${rule.message ?? id}: "${m[0]}"${typeof t === 'object' && t.note ? ` — ${t.note}` : ''}`);
          }
        }
      }
      // Pattern lists (placeholders, first_person, custom).
      const patterns = [
        ...(baseOk ? [...(rule.patterns ?? []), ...(rule.pattern ? [rule.pattern] : [])] : []),
        ...(lang ? rule.patterns_by_lang?.[lang] ?? [] : []),
      ];
      if (patterns.length && !['context_free_numbers'].includes(id)) {
        const hit = new Set();
        for (const p of patterns) {
          const re = compile(p);
          if (!re) continue;
          for (const m of text.matchAll(re)) {
            if (hit.has(m[0])) continue;
            hit.add(m[0]);
            add(rule, id, item.where, m[0], `${label}${rule.message ?? id}: "${m[0]}"`);
          }
        }
      }
      if (id === 'context_free_numbers') {
        for (const h of contextFreeNumbers(text, rule)) add(rule, id, item.where, h.match, `${label}${rule.message}: "${h.match}" ${h.why}`);
      }
      if (id === 'bullet_length' && kind === 'bullet') {
        const n = words(text).length;
        if (n > (rule.max_words ?? 40)) add(rule, id, item.where, short(text), `${rule.message}: ${n} words`);
      }
    }
  }

  // Aggregate rules over all bullets.
  const bullets = list.filter((i) => kindOf(i) === 'bullet');
  const r = rules;
  if (applies(r.repeated_opening_verb, 'bullet')) {
    const by = new Map();
    for (const b of bullets) {
      const first = strip(b.text).trim().match(/^[\p{L}][\p{L}'’-]*/u)?.[0]?.toLowerCase();
      if (first) by.set(first, [...(by.get(first) ?? []), b]);
    }
    for (const [verb, bs] of by) {
      if (bs.length >= (r.repeated_opening_verb.min_count ?? 3)) {
        add(r.repeated_opening_verb, 'repeated_opening_verb', bs[0].where, verb,
          `${r.repeated_opening_verb.message}: ${bs.length} bullets start with "${verb}" (${bs.map((b) => b.where).join(', ')})`,
          { also: bs.slice(1).map((b) => b.where) });
      }
    }
  }
  if (applies(r.uniform_length, 'bullet') && bullets.length >= (r.uniform_length.min_bullets ?? 6)) {
    const n = bullets.map((b) => words(b.text).length);
    const mean = n.reduce((a, b) => a + b, 0) / n.length;
    const sd = Math.sqrt(n.reduce((a, b) => a + (b - mean) ** 2, 0) / n.length);
    const cv = mean ? sd / mean : 0;
    if (cv < (r.uniform_length.min_cv ?? 0.15)) {
      add(r.uniform_length, 'uniform_length', 'bullets', `${bullets.length} bullets, mean ${mean.toFixed(1)} words`,
        `${r.uniform_length.message}: length variation ${cv.toFixed(2)} < ${r.uniform_length.min_cv ?? 0.15} over ${bullets.length} bullets — vary length and structure`,
        { cv: Math.round(cv * 1000) / 1000 });
    }
  }
  const dashes = (s) => (strip(s).match(/—|\s–\s/g) ?? []).length;
  if (applies(r.em_dash_density, 'bullet') && bullets.length) {
    const total = bullets.reduce((a, b) => a + dashes(b.text), 0);
    const avg = total / bullets.length;
    if (avg > (r.em_dash_density.max_per_bullet ?? 1)) {
      const worst = bullets.filter((b) => dashes(b.text) > 0).map((b) => b.where);
      add(r.em_dash_density, 'em_dash_density', 'bullets', `${total} dashes / ${bullets.length} bullets`,
        `${r.em_dash_density.message}: ${avg.toFixed(1)} per bullet on average (max ${r.em_dash_density.max_per_bullet ?? 1})`, { also: worst });
    }
  }
  const letterItems = list.filter((i) => kindOf(i) === 'letter');
  if (applies(r.em_dash_density, 'letter') && letterItems.length) {
    const total = letterItems.reduce((a, b) => a + dashes(b.text), 0);
    const nWords = letterItems.reduce((a, b) => a + words(b.text).length, 0);
    const per100 = nWords ? (100 * total) / nWords : 0;
    if (per100 > (r.em_dash_density.max_per_100_words ?? 1.5)) {
      add(r.em_dash_density, 'em_dash_density', letterItems[0].where, `${total} dashes / ${nWords} words`,
        `${r.em_dash_density.message}: ${per100.toFixed(1)} per 100 words in the letter (max ${r.em_dash_density.max_per_100_words ?? 1.5})`);
    }
  }

  const fmt = (f) => `${f.where}: ${f.message}`;
  return {
    findings,
    errors: findings.filter((f) => f.severity === 'error').map(fmt),
    warnings: findings.filter((f) => f.severity === 'warning').map(fmt),
  };
}

/** Lint items of a selection.json: every bullet ('<ref>.<bullet_id>'), the summary and headline. */
export function selectionItems(selection) {
  const items = [];
  if (selection?.header?.headline) items.push({ where: 'headline', text: selection.header.headline });
  if (selection?.summary) items.push({ where: 'summary', text: selection.summary });
  for (const s of selection?.sections ?? []) {
    if (s.key === 'skills') continue;
    for (const e of s.entries ?? []) for (const b of e.bullets ?? []) {
      items.push({ where: `${e.ref}.${b.from ?? b.id ?? '?'}`, text: b.text });
    }
  }
  return items;
}

export function lintSelection(selection, { rules } = {}) {
  return lintTexts(selectionItems(selection), { rules, lang: selection?.lang ?? null });
}

/**
 * Lint a letter.json body. Phrases quoted from the sources the letter cites (the company's own
 * words) are exempt from the lexicon.
 */
export function lintLetter(letter, { rules } = {}) {
  const items = (letter?.paragraphs ?? []).map((p, i) => ({ where: 'letter', kind: 'letter', label: `paragraph ${i + 1}`, text: p }));
  const exempt = (letter?.sources ?? []).map((s) => s.quote ?? '').join('\n');
  return lintTexts(items, { rules, exempt, lang: letter?.lang ?? null });
}

/** Combine several lint results (e.g. selection + letter) into one. */
export function mergeLint(...results) {
  const rs = results.filter(Boolean);
  return {
    findings: rs.flatMap((r) => r.findings ?? []),
    errors: rs.flatMap((r) => r.errors ?? []),
    warnings: rs.flatMap((r) => r.warnings ?? []),
  };
}
