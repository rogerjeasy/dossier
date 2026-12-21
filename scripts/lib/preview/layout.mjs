// Pure helpers: pdftotext -bbox-layout → visual rows → which entry / bullet each row belongs to,
// and where each keyword sits on the page. No I/O here, so it is unit-tested directly.
import { norm } from '../keywords.mjs';
import { sectionTitle } from '../i18n.mjs';
import { loc } from '../util.mjs';

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    return ENT[e.toLowerCase()] ?? m;
  });
}

/** Parse pdftotext -bbox-layout XHTML into pages of lines with word boxes (PDF points). */
export function parseBbox(html) {
  const pages = [];
  const num = (s) => Number(s);
  for (const pm of String(html).matchAll(/<page width="([\d.]+)" height="([\d.]+)">([\s\S]*?)<\/page>/g)) {
    const lines = [];
    for (const lm of pm[3].matchAll(/<line xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([\s\S]*?)<\/line>/g)) {
      const words = [...lm[5].matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([\s\S]*?)<\/word>/g)]
        .map((w) => ({ x0: num(w[1]), y0: num(w[2]), x1: num(w[3]), y1: num(w[4]), text: decodeEntities(w[5]) }));
      if (words.length) lines.push({ x0: num(lm[1]), y0: num(lm[2]), x1: num(lm[3]), y1: num(lm[4]), words });
    }
    pages.push({ width: num(pm[1]), height: num(pm[2]), lines });
  }
  return pages;
}

/** Merge lines that share a baseline (left/right columns of one visual row). */
export function groupRows(lines) {
  const sorted = [...lines].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const rows = [];
  for (const l of sorted) {
    const cy = (l.y0 + l.y1) / 2;
    const h = l.y1 - l.y0;
    const row = rows.find((r) => Math.abs((r.y0 + r.y1) / 2 - cy) < 0.4 * Math.min(h, r.y1 - r.y0));
    if (row) {
      row.x0 = Math.min(row.x0, l.x0); row.x1 = Math.max(row.x1, l.x1);
      row.y0 = Math.min(row.y0, l.y0); row.y1 = Math.max(row.y1, l.y1);
      row.words.push(...l.words);
    } else rows.push({ x0: l.x0, y0: l.y0, x1: l.x1, y1: l.y1, words: [...l.words] });
  }
  for (const r of rows) {
    r.words.sort((a, b) => a.x0 - b.x0);
    r.text = r.words.map((w) => w.text).join(' ');
  }
  return rows.sort((a, b) => a.y0 - b.y0);
}

// ---------------------------------------------------------------- text similarity

/** Letters and digits only, lowercase, accents stripped — survives LaTeX escapes, hyphens, bold. */
export function alnum(s) {
  return String(s ?? '').replace(/\*\*/g, '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function trigrams(s) {
  const m = new Map();
  for (let i = 0; i + 3 <= s.length; i++) { const g = s.slice(i, i + 3); m.set(g, (m.get(g) ?? 0) + 1); }
  return m;
}

/** Dice coefficient on character trigrams of the alnum forms (0..1). */
export function similarity(a, b) {
  const x = alnum(a), y = alnum(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const A = trigrams(x), B = trigrams(y);
  let inter = 0, na = 0, nb = 0;
  for (const v of A.values()) na += v;
  for (const v of B.values()) nb += v;
  for (const [g, v] of A) inter += Math.min(v, B.get(g) ?? 0);
  return na + nb ? (2 * inter) / (na + nb) : 0;
}

const BULLET_GLYPHS = new Set(['•', '◦', '▪', '‣', '∙', '●', '·']);
const isBulletRow = (r) => r.words.length > 1 && BULLET_GLYPHS.has(r.words[0].text);

/** Names an entry may print on its header lines (from the profile when available). */
export function entryNames(sel, entry, lang) {
  const names = [];
  const add = (v) => {
    if (v == null) return;
    if (Array.isArray(v)) return v.forEach(add);
    if (typeof v === 'object') return Object.values(v).forEach(add);
    const s = String(v);
    if (alnum(s).length >= 3) names.push(s);
  };
  add(sel?.title);
  if (entry) {
    for (const k of ['org', 'name', 'project', 'event', 'institution', 'title', 'degree', 'titles']) add(entry[k]);
    add(loc(entry.award, lang));
  }
  return [...new Set(names)];
}

/**
 * Map CV rows (per page) to targets. pages: [{rows}] from groupRows.
 * Returns the same structure with row.target = {section, entry_id, bullet_id, kind, editable, edit_text}.
 * profileIndex (optional): Map ref → profile entry, for header-line names.
 */
export function mapCvRows(pages, selection, { profileIndex = null } = {}) {
  const lang = selection?.lang ?? 'en';
  const headings = [];
  if (selection?.summary) headings.push({ key: 'summary', title: sectionTitle('summary', lang), sec: null });
  for (const sec of selection?.sections ?? []) headings.push({ key: sec.key, title: sec.title ?? sectionTitle(sec.key, lang), sec });
  const allBullets = [];
  for (const sec of selection?.sections ?? []) for (const e of sec.entries ?? []) for (const b of e.bullets ?? []) allBullets.push({ section: sec.key, ref: e.ref, id: b.from, text: b.text });

  // Flatten rows across pages so entries that cross a page break keep their identity.
  const flat = pages.flatMap((p, pi) => p.rows.map((r) => ({ r, pi })));
  let hp = 0;
  let current = { key: 'header', sec: null };
  const bySection = [];
  for (const item of flat) {
    const a = alnum(item.r.text);
    const hit = headings.slice(hp).findIndex((h) => alnum(h.title) === a);
    if (a && hit >= 0) {
      current = headings[hp + hit];
      hp += hit + 1;
      item.r.target = { section: current.key, entry_id: null, bullet_id: null, kind: 'heading', editable: false };
      bySection.push({ heading: current, rows: [] });
      continue;
    }
    if (!bySection.length || bySection[bySection.length - 1].heading !== current) bySection.push({ heading: current, rows: [] });
    bySection[bySection.length - 1].rows.push(item.r);
  }

  for (const { heading, rows } of bySection) {
    if (heading.key === 'header') { for (const r of rows) r.target = { section: 'header', entry_id: 'header', bullet_id: null, kind: 'header', editable: false }; continue; }
    if (heading.key === 'summary') {
      for (const r of rows) r.target = { section: 'summary', entry_id: 'summary', bullet_id: null, kind: 'summary', editable: true, edit_text: selection.summary };
      continue;
    }
    if (heading.key === 'skills' || !heading.sec?.entries) {
      for (const r of rows) r.target = { section: heading.key, entry_id: heading.key, bullet_id: null, kind: heading.key === 'skills' ? 'skills' : 'entry', editable: false };
      continue;
    }
    mapEntrySection(rows, heading.sec, allBullets, profileIndex, lang);
  }
  return pages;
}

function mapEntrySection(rows, sec, allBullets, profileIndex, lang) {
  const entries = sec.entries ?? [];
  const secBullets = allBullets.filter((b) => b.section === sec.key);
  // 1. Bullet groups: a glyph row plus its indented continuation rows.
  const groups = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!isBulletRow(r)) continue;
    const textX = r.words[1].x0;
    const g = { rows: [r] };
    while (i + 1 < rows.length && !isBulletRow(rows[i + 1]) && Math.abs(rows[i + 1].x0 - textX) < 2.5) g.rows.push(rows[++i]);
    const text = g.rows.map((x, k) => (k === 0 ? x.words.slice(1) : x.words).map((w) => w.text).join(' ')).join(' ');
    let best = null;
    for (const pool of [secBullets, allBullets]) {
      for (const b of pool) { const s = similarity(text, b.text); if (!best || s > best.s) best = { s, b }; }
      if (best && best.s >= 0.6) break;
    }
    g.bullet = best && best.s >= 0.45 ? best.b : null;
    g.entryIndex = g.bullet ? entries.findIndex((e) => e.ref === g.bullet.ref) : -1;
    for (const x of g.rows) x.group = g;
    groups.push(g);
  }
  // 2. Header rows: profile names first, else the entry of the next bullet group.
  const names = entries.map((e) => { const h = profileIndex?.get(e.ref); return entryNames(e, h?.entry ?? h, lang).map(alnum); });
  let cur = -1;
  let afterBullets = true;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.group) {
      const g = r.group;
      if (g.entryIndex >= 0) cur = g.entryIndex;
      const e = entries[cur];
      r.target = g.bullet
        ? { section: sec.key, entry_id: g.bullet.ref, bullet_id: g.bullet.id, kind: 'bullet', editable: true, edit_text: g.bullet.text }
        : { section: sec.key, entry_id: e?.ref ?? null, bullet_id: null, kind: 'bullet', editable: false };
      afterBullets = true;
      continue;
    }
    const a = alnum(r.text);
    const from = afterBullets ? cur + 1 : Math.max(cur, 0);
    let idx = -1;
    for (let k = from; k < entries.length && idx < 0; k++) if (names[k].some((n) => n && a.includes(n))) idx = k;
    if (idx < 0 && afterBullets) {
      const next = groups.find((g) => rows.indexOf(g.rows[0]) > i && g.entryIndex >= 0);
      idx = next ? next.entryIndex : Math.min(cur + 1, entries.length - 1);
    }
    if (idx >= 0) cur = idx;
    afterBullets = false;
    r.target = { section: sec.key, entry_id: entries[cur]?.ref ?? null, bullet_id: null, kind: 'entry', editable: false };
  }
  for (const r of rows) delete r.group;
}

/** Map letter rows to paragraphs / subject / salutation / closing of letter.json. */
export function mapLetterRows(pages, letter) {
  const parts = [];
  if (letter?.subject) parts.push({ id: 'subject', text: letter.subject });
  if (letter?.salutation) parts.push({ id: 'salutation', text: letter.salutation });
  (letter?.paragraphs ?? []).forEach((p, i) => parts.push({ id: `p${i + 1}`, text: p }));
  if (letter?.closing) parts.push({ id: 'closing', text: letter.closing });
  const keyed = parts.map((p) => ({ ...p, a: alnum(p.text) }));
  let prev = null;
  for (const page of pages) {
    for (const r of page.rows) {
      const a = alnum(r.text);
      const long = a.length >= 20 || r.words.length >= 4;
      // A short last line of a paragraph ("module.") stays with the paragraph above it.
      const hit = keyed.find((p) => p.a && p.a === a) ?? (long ? keyed.find((p) => p.a.includes(a)) : null)
        ?? (a && prev?.a.includes(a) ? prev : null);
      prev = hit;
      r.target = hit
        ? { section: 'letter', entry_id: 'letter', bullet_id: hit.id, kind: hit.id.startsWith('p') ? 'paragraph' : hit.id, editable: true, edit_text: hit.text }
        : { section: 'letter', entry_id: 'letter', bullet_id: null, kind: 'letter', editable: false };
    }
  }
  return pages;
}

// ---------------------------------------------------------------- keywords

function termForms(term) {
  const n = norm(term).trim();
  if (!n) return [];
  const out = new Set([n, n.replace(/ /g, '')]);
  if (n.endsWith('s') && n.length > 3) out.add(n.slice(0, -1)); else out.add(`${n}s`);
  return [...out].map((f) => f.split(' '));
}

/**
 * Word boxes of every occurrence of each term. docs: {cv: pages, letter: pages} where each page
 * has rows with words. Returns {term: [{doc, page, boxes: [[x0,y0,x1,y1], …]}]}.
 */
export function keywordHits(docs, terms) {
  const out = {};
  const seqs = [];
  for (const [doc, pages] of Object.entries(docs)) {
    (pages ?? []).forEach((p, pi) => {
      const toks = [];
      for (const r of p.rows ?? []) for (const w of r.words) for (const t of norm(w.text).trim().split(' ').filter(Boolean)) toks.push({ t, w });
      seqs.push({ doc, page: pi + 1, toks });
    });
  }
  for (const term of [...new Set(terms.filter(Boolean))]) {
    const forms = termForms(term);
    const hits = [];
    for (const s of seqs) {
      const words = new Set();
      const { toks } = s;
      for (let i = 0; i < toks.length; i++) {
        for (const f of forms) {
          if (i + f.length <= toks.length && f.every((x, k) => toks[i + k].t === x)) for (let k = 0; k < f.length; k++) words.add(toks[i + k].w);
          if (f.length === 1 && i + 1 < toks.length && toks[i].t + toks[i + 1].t === f[0]) { words.add(toks[i].w); words.add(toks[i + 1].w); }
        }
      }
      if (words.size) hits.push({ doc: s.doc, page: s.page, boxes: [...words].map((w) => [w.x0, w.y0, w.x1, w.y1].map((n) => Math.round(n * 100) / 100)) });
    }
    out[term] = hits;
  }
  return out;
}
