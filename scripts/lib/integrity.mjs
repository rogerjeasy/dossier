// Integrity report (design v0.3 §6.1): one pass/fail list with evidence that the PDF holds no
// hidden text, every bullet traces to the profile, numbers and claims are sourced, titles are
// stored variants, links resolve and no private repo leaks. Written to APP/integrity.json.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { allVariants } from './util.mjs';
import { indexProfile, usable } from './profile.mjs';
import { checkSelection } from './guardrails.mjs';
import { norm } from './keywords.mjs';
import { lintSelection } from './lint.mjs';

const MIN_WORD_HEIGHT = 5.5; // pt; poppler word boxes are ≈ 1.15 × font size, so this is a font < ~5 pt
const strip = (s) => String(s ?? '').replace(/\*\*/g, '');

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return r.error || r.status !== 0 ? null : r.stdout;
}

// ---------------------------------------------------------------------------------------
// Hidden text: source markup, tiny/off-page words, PDF text absent from the source.

const HIDDEN_TEX = [
  [/\\(?:color|textcolor|colorbox|pagecolor)\s*(?:\[[^\]]*\])?\s*\{\s*white\b/g, 'white text colour'],
  [/\\(?:color|textcolor)\s*\[\s*(?:rgb|RGB|HTML|gray|Gray)\s*\]\s*\{\s*(?:1\s*,\s*1\s*,\s*1|255\s*,\s*255\s*,\s*255|FFFFFF|ffffff|1)\s*\}/g, 'white text colour'],
  [/\\(?:h|v)?phantom\s*\{/g, '\\phantom (invisible text)'],
  [/\\(?:scalebox|resizebox)\s*\{\s*0(?:\.0\d*)?\s*(?:pt|cm|mm|em)?\s*\}/g, 'text scaled to zero'],
  [/\\(?:pdfliteral|pdfrender|special)\b/g, 'raw PDF operators (render mode / invisible text)'],
  [/\\transparent\s*\{\s*0(?:\.\d+)?\s*\}|\\opacity\b/g, 'transparent text'],
  [/pdfkeywords\s*=\s*\{[^}]+\}/g, 'keywords in PDF metadata'],
];

/** Scan .tex source for hidden-text constructs. Returns [{what, match, line}]. */
export function hiddenTexHits(tex) {
  const src = String(tex ?? '').split('\n').map((l) => l.replace(/(?<!\\)%.*$/, '')).join('\n');
  const hits = [];
  const lineOf = (i) => src.slice(0, i).split('\n').length;
  for (const [re, what] of HIDDEN_TEX) for (const m of src.matchAll(re)) hits.push({ what, match: m[0], line: lineOf(m.index) });
  for (const m of src.matchAll(/\\fontsize\s*\{\s*([\d.]+)\s*pt\s*\}/g)) {
    if (Number(m[1]) < 5) hits.push({ what: `font size ${m[1]}pt (< 5pt)`, match: m[0], line: lineOf(m.index) });
  }
  // White defined under another name and then used.
  for (const m of src.matchAll(/\\definecolor\s*\{([^}]+)\}\s*\{\s*(?:HTML|rgb|RGB|gray)\s*\}\s*\{\s*(?:FFFFFF|ffffff|1\s*,\s*1\s*,\s*1|255\s*,\s*255\s*,\s*255|1)\s*\}/g)) {
    const name = m[1].trim();
    const used = new RegExp(`\\\\(?:color|textcolor)\\s*\\{\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}`).test(src);
    if (used) hits.push({ what: `colour "${name}" is white`, match: m[0], line: lineOf(m.index) });
  }
  return hits;
}

/** Visible-text tokens a .tex source can produce (commands, URLs targets and comments removed). */
export function texTokens(tex) {
  let s = String(tex ?? '').split('\n').map((l) => l.replace(/(?<!\\)%.*$/, '')).join('\n');
  s = s.replace(/\\href\s*\{[^}]*\}/g, ' ') // link target; the shown text stays
    .replace(/\\(?:definecolor|colorlet|usepackage|documentclass|fontdir|geometry)\s*(?:\[[^\]]*\])?(?:\{[^}]*\})+/g, ' ')
    .replace(/\\text(?:asciitilde|asciicircum|backslash|bar|less|greater)\b/g, ' ')
    .replace(/\\[A-Za-z@]+\*?/g, ' ')
    .replace(/\\[^A-Za-z]/g, ' ');
  return tokens(s);
}

function tokens(s) {
  return String(s ?? '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Words in the extracted text that the source cannot explain (glued pairs of source words are fine). */
export function unexplainedTokens(rawText, tex) {
  const known = new Set(texTokens(tex));
  const out = new Set();
  for (const t of tokens(rawText)) {
    if (known.has(t)) continue;
    let glued = false;
    for (let i = 1; i < t.length && !glued; i++) if (known.has(t.slice(0, i)) && known.has(t.slice(i))) glued = true;
    if (!glued) out.add(t);
  }
  return [...out];
}

/** Word boxes from pdftotext -bbox: tiny or off-page words. null when poppler is missing. */
export function pdfHiddenWords(pdf) {
  if (!pdf || !fs.existsSync(pdf)) return null;
  const html = run('pdftotext', ['-bbox', '-enc', 'UTF-8', pdf, '-']);
  if (html == null) return null;
  const hits = [];
  let page = 0;
  for (const pm of html.matchAll(/<page width="([\d.]+)" height="([\d.]+)">([\s\S]*?)<\/page>/g)) {
    page += 1;
    const W = +pm[1]; const H = +pm[2];
    for (const w of pm[3].matchAll(/<word xMin="([-\d.]+)" yMin="([-\d.]+)" xMax="([-\d.]+)" yMax="([-\d.]+)">([\s\S]*?)<\/word>/g)) {
      const [x0, y0, x1, y1] = [+w[1], +w[2], +w[3], +w[4]];
      const text = w[5];
      if (y1 - y0 < MIN_WORD_HEIGHT) hits.push({ page, text, why: `height ${(y1 - y0).toFixed(1)} pt` });
      else if (x1 < 0 || y1 < 0 || x0 > W || y0 > H) hits.push({ page, text, why: 'outside the page' });
    }
  }
  return hits;
}

// ---------------------------------------------------------------------------------------
// Links.

// Sections whose entries print their first link (render.mjs withLink); experience/education don't.
const LINKED_SECTIONS = new Set(['projects', 'hackathons', 'opensource']);

/**
 * URLs printed on the CV: included header links, the first link of each non-compact
 * projects/hackathons/opensource entry, URLs written in bullets/summary — plus every
 * \href target of the rendered .tex when opts.tex is given (mailto: excluded).
 */
export function linksOf(selection, profile, { tex } = {}) {
  const urls = [];
  const per = profile?.personal ?? {};
  const inc = { github: true, linkedin: true, homepage: false, ...(selection?.header?.include ?? {}) };
  if (inc.github && per.github) urls.push(`https://github.com/${per.github}`);
  if (inc.linkedin && per.linkedin) urls.push(`https://www.linkedin.com/in/${per.linkedin}`);
  if (inc.homepage && per.homepage) urls.push(per.homepage.startsWith('http') ? per.homepage : `https://${per.homepage}`);
  const idx = profile ? indexProfile(profile) : null;
  const URL_RE = /https?:\/\/[^\s)\]>"',;]+/g;
  const fromText = (t) => { for (const m of strip(t).matchAll(URL_RE)) urls.push(m[0].replace(/[.]+$/, '')); };
  fromText(selection?.summary);
  for (const s of selection?.sections ?? []) for (const sel of s.entries ?? []) {
    for (const b of sel.bullets ?? []) fromText(b.text);
    if (sel.compact || !LINKED_SECTIONS.has(s.key)) continue;
    const own = sel.links ?? idx?.get(sel.ref)?.entry?.links ?? [];
    const first = own[0];
    if (first) urls.push(typeof first === 'string' ? first : first.url);
  }
  for (const m of String(tex ?? '').matchAll(/\\href\s*\{([^}]+)\}/g)) {
    const u = m[1].replace(/\\([%#])/g, '$1');
    if (/^https?:/.test(u)) urls.push(u);
  }
  return [...new Set(urls.filter(Boolean))];
}

const BOT_BLOCKED = new Set([401, 403, 429, 999]);

async function probe(url, method, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { method, redirect: 'follow', signal: ctl.signal,
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; dossier-link-check)', accept: '*/*' } });
    try { await r.body?.cancel(); } catch { /* ignore */ }
    return { status: r.status };
  } catch (e) {
    return { error: e.name === 'AbortError' ? 'timeout' : (e.cause?.code ?? e.message) };
  } finally { clearTimeout(t); }
}

/**
 * HEAD each URL (GET when HEAD is refused), timeoutMs per URL. Never throws.
 * ok: true (2xx/3xx) | false (4xx/5xx, or DNS failure while other links answered) |
 * null (offline / timeout / bot wall → status 'not_checked' or the HTTP code).
 */
export async function checkLinks(urls, { timeoutMs = 4000 } = {}) {
  const res = await Promise.all((urls ?? []).map(async (url) => {
    try {
      if (!/^https?:\/\//.test(url)) return { url, ok: null, status: 'not_checked', error: 'not an http(s) URL' };
      const start = Date.now();
      let r = await probe(url, 'HEAD', timeoutMs);
      if (r.status && (r.status === 405 || r.status === 501 || r.status >= 400)) {
        const left = Math.max(500, timeoutMs - (Date.now() - start));
        const g = await probe(url, 'GET', left);
        if (g.status) r = g;
      }
      if (r.error) return { url, ok: null, status: 'not_checked', error: r.error };
      if (r.status < 400) return { url, ok: true, status: r.status };
      if (BOT_BLOCKED.has(r.status)) return { url, ok: null, status: r.status, error: 'site refuses automated checks' };
      return { url, ok: false, status: r.status };
    } catch (e) {
      return { url, ok: null, status: 'not_checked', error: String(e.message ?? e) };
    }
  }));
  // Online (some link answered) + DNS failure = a dead domain, not an offline machine.
  if (res.some((r) => typeof r.status === 'number')) {
    for (const r of res) if (r.status === 'not_checked' && /ENOTFOUND/.test(r.error ?? '')) {
      r.ok = false; r.status = 'unreachable';
    }
  }
  return res;
}

// ---------------------------------------------------------------------------------------
// Private repositories (design §4.8). The github workstream owns the authoritative check;
// this helper lets `dossier integrity` run it from <workspace>/github/repos.json on its own.

// Single-word repo names that are ordinary words: matching them bare would flag every CV that
// says "server" or "thesis". owner/name and URLs are still always checked.
const GENERIC_NAMES = new Set(('server client frontend backend api app apps web website site cv resume thesis notes docs '
  + 'config configs dotfiles scripts utils tools demo test tests playground homework project projects portfolio blog ui core '
  + 'lib data infra deploy mobile android ios admin dashboard bot chat assignment assignments exercises course lab labs '
  + 'template starter backup sandbox experiments research paper slides talk workshop').split(' '));

export function privateRepoHits(text, repos, profile) {
  const t = String(text ?? '').toLowerCase();
  const nt = norm(text);
  const confirmedNames = new Set();
  for (const sec of ['projects', 'hackathons', 'opensource', 'experience']) for (const e of profile?.[sec] ?? []) {
    if (!usable(e)) continue;
    for (const v of [e.id, ...allVariants(e.name ?? ''), ...allVariants(e.project ?? '')]) if (v) confirmedNames.add(norm(v).trim());
  }
  const hits = [];
  for (const r of repos ?? []) {
    if (!(r.private ?? r.isPrivate)) continue;
    const nwo = String(r.full_name ?? r.nameWithOwner ?? '').toLowerCase();
    const name = String(r.name ?? nwo.split('/')[1] ?? '').toLowerCase();
    if (nwo && t.includes(nwo)) { hits.push({ repo: nwo, match: nwo, why: 'private repo owner/name' }); continue; }
    if (nwo && t.includes(`github.com/${nwo}`)) { hits.push({ repo: nwo, match: `github.com/${nwo}`, why: 'private repo URL' }); continue; }
    const n = norm(name).trim();
    if (name.length >= 4 && !GENERIC_NAMES.has(n) && !confirmedNames.has(n) && nt.includes(` ${n} `)) hits.push({ repo: nwo || name, match: name, why: 'private repo name (not a confirmed profile entry)' });
  }
  return hits;
}

// ---------------------------------------------------------------------------------------

function classify(msg) {
  if (/unknown profile entry|not confirmed|use: never|source bullet|gap answer .* not found/.test(msg)) return 'trace';
  if (/number "|dropped metric/.test(msg)) return 'numbers';
  if (/title "/.test(msg)) return 'titles';
  return 'claims';
}

function bulletTrace(selection, profile, answers, guard) {
  const idx = indexProfile(profile ?? {});
  const edits = answers?.user_edits ?? {};
  const gapIds = new Map((answers?.gap_answers ?? []).filter((g) => g.has).map((g) => [`gap:${g.id}`, g]));
  const list = [];
  for (const s of selection?.sections ?? []) {
    if (s.key === 'skills') continue;
    for (const sel of s.entries ?? []) {
      const hit = idx.get(sel.ref);
      for (const b of sel.bullets ?? []) {
        const where = `${sel.ref}.${b.from}`;
        const tag = `${sel.ref} bullet "${strip(b.text).slice(0, 50)}`;
        const issues = [...(guard?.errors ?? []), ...(guard?.warnings ?? [])].filter((e) => e.startsWith(tag)).map((e) => e.slice(tag.length).replace(/^…?"?:\s*/, ''));
        let source = null; let ok = true; let problem = null;
        if (!hit) { ok = false; problem = 'unknown profile entry'; }
        else if (!usable(hit.entry, { ref: sel.ref, answers })) { ok = false; problem = 'entry not confirmed / use: never'; }
        else if (edits[where] != null) source = 'user_edit';
        else if (String(b.from).startsWith('gap:')) {
          const g = gapIds.get(b.from);
          if (g && (g.entry_ref ?? null) === sel.ref) source = 'gap';
          else { ok = false; problem = `gap answer ${b.from} not found for this entry`; }
        } else if (idx.bullet(sel.ref, b.from)) source = 'profile';
        else { ok = false; problem = `source bullet "${b.from}" not in this entry`; }
        list.push({ where, ref: sel.ref, bullet_id: b.from, source, ok, ...(problem ? { problem } : {}), ...(issues.length ? { issues } : {}) });
      }
    }
  }
  return list;
}

function titleCheck(selection, profile, lang) {
  const idx = indexProfile(profile ?? {});
  const out = [];
  for (const s of selection?.sections ?? []) for (const sel of s.entries ?? []) {
    if (!sel.title) continue;
    const e = idx.get(sel.ref)?.entry;
    if (!e) continue;
    const stored = allVariants(e.titles ?? e.title ?? e.degree ?? []);
    const isStored = stored.some((t) => norm(t) === norm(sel.title));
    // v0.3 §5.1: a title with the team glued on ("Engineer Claims Automation & AI").
    const teams = allVariants(e.team ?? []);
    const glued = !isStored && teams.some((tm) => stored.some((t) => norm(`${t} ${tm}`) === norm(sel.title) || norm(`${tm} ${t}`) === norm(sel.title)));
    out.push({ ref: sel.ref, title: sel.title, stored: isStored,
      ...(isStored ? {} : { stored_variants: stored.slice(0, 4) }),
      ...(glued ? { note: 'title and team run together — use the stored title; the renderer prints "Title, Team"' } : {}) });
  }
  return out;
}

const item = (id, label, status, detail, evidence) => ({ id, label, status, detail, ...(evidence !== undefined ? { evidence } : {}) });

/**
 * Integrity report. Inputs (all optional except selection/profile for the truth items):
 * texPath (resume.tex; its .pdf sits next to it), rawText (pdftotext of the PDF; computed when
 * absent), guard (guardrails.checkSelection result; computed when absent), lint (lint result;
 * computed when absent), privateHits (null = not checked), links (checkLinks results).
 */
export function integrityReport({ texPath, rawText, selection, profile, job, answers, guard, lint, privateHits = [], links } = {}) {
  const items = [];
  const lang = selection?.lang ?? 'en';
  const tex = texPath && fs.existsSync(texPath) ? fs.readFileSync(texPath, 'utf8') : null;
  const pdf = texPath ? texPath.replace(/\.tex$/, '.pdf') : null;
  if (rawText == null && pdf && fs.existsSync(pdf)) rawText = run('pdftotext', ['-enc', 'UTF-8', pdf, '-']);

  // 1. Hidden-text markup in the source.
  if (tex == null) items.push(item('hidden_text_source', 'No hidden-text markup in the source', 'not_checked', 'no resume.tex rendered yet'));
  else {
    const h = hiddenTexHits(tex);
    items.push(item('hidden_text_source', 'No hidden-text markup in the source', h.length ? 'fail' : 'pass',
      h.length ? `${h.length} hidden-text construct(s): ${[...new Set(h.map((x) => x.what))].join(', ')}` : 'no white text, sub-5 pt fonts, phantoms, zero scaling or metadata keywords', h.length ? h : undefined));
  }
  // 2. Tiny / off-page words in the PDF.
  const words = pdf ? pdfHiddenWords(pdf) : null;
  if (words == null) items.push(item('hidden_text_pdf', 'No tiny or off-page text in the PDF', 'not_checked', 'no PDF or poppler not installed'));
  else items.push(item('hidden_text_pdf', 'No tiny or off-page text in the PDF', words.length ? 'fail' : 'pass',
    words.length ? `${words.length} word(s) below ~5 pt or outside the page` : 'every word is ≥ 5 pt and on the page', words.length ? words.slice(0, 30) : undefined));
  // 3. Extracted text = source text.
  if (rawText == null || tex == null) items.push(item('text_matches_source', 'PDF text = visible source text', 'not_checked', 'needs both the PDF text and resume.tex'));
  else {
    const extra = unexplainedTokens(rawText, tex);
    items.push(item('text_matches_source', 'PDF text = visible source text', extra.length ? 'fail' : 'pass',
      extra.length ? `${extra.length} word(s) in the PDF that the source does not print: ${extra.slice(0, 8).join(', ')}` : 'every extracted word comes from the rendered source', extra.length ? extra.slice(0, 50) : undefined));
  }

  // Truth items from the guardrails.
  const g = guard ?? (selection && profile ? checkSelection({ selection, profile, job, answers }) : null);
  const byKind = { trace: [], numbers: [], titles: [], claims: [] };
  const warnKind = { trace: [], numbers: [], titles: [], claims: [] };
  for (const e of g?.errors ?? []) byKind[classify(e)].push(e);
  for (const w of g?.warnings ?? []) warnKind[classify(w)].push(w);

  if (!selection || !profile) {
    for (const [id, label] of [['bullets_traced', 'Every bullet traces to a profile entry'], ['numbers_sourced', 'Every number is in the profile'], ['claims_sourced', 'Every technology and skill is in the profile'], ['titles', 'Titles are stored variants']]) {
      items.push(item(id, label, 'not_checked', 'selection.json or profile missing'));
    }
  } else {
    const trace = bulletTrace(selection, profile, answers, g);
    const broken = trace.filter((t) => !t.ok);
    const bySource = trace.reduce((a, t) => ({ ...a, [t.source ?? 'none']: (a[t.source ?? 'none'] ?? 0) + 1 }), {});
    items.push(item('bullets_traced', 'Every bullet traces to a profile entry', broken.length || byKind.trace.length ? 'fail' : 'pass',
      broken.length ? `${broken.length} of ${trace.length} bullets have no valid source` : `${trace.length}/${trace.length} bullets traced (${Object.entries(bySource).map(([k, v]) => `${v} ${k.replace('_', ' ')}`).join(', ')})`, trace));
    items.push(item('numbers_sourced', 'Every number is in the profile', byKind.numbers.length ? 'fail' : warnKind.numbers.length ? 'warn' : 'pass',
      byKind.numbers.length ? `${byKind.numbers.length} unsourced number(s)` : warnKind.numbers.length ? `${warnKind.numbers.length} dropped metric(s)` : 'no number outside the profile',
      byKind.numbers.length || warnKind.numbers.length ? [...byKind.numbers, ...warnKind.numbers] : undefined));
    items.push(item('claims_sourced', 'Every technology and skill is in the profile', byKind.claims.length ? 'fail' : warnKind.claims.length ? 'warn' : 'pass',
      byKind.claims.length ? `${byKind.claims.length} unsourced claim(s)` : warnKind.claims.length ? `${warnKind.claims.length} note(s)` : 'no technology, skill or scope outside the entry evidence',
      byKind.claims.length || warnKind.claims.length ? [...byKind.claims, ...warnKind.claims] : undefined));
    const titles = titleCheck(selection, profile, lang);
    const reframed = titles.filter((t) => !t.stored);
    items.push(item('titles', 'Titles are stored variants', byKind.titles.length ? 'fail' : reframed.length ? 'warn' : 'pass',
      byKind.titles.length ? `${byKind.titles.length} title(s) not in the profile in this language${reframed.some((t) => t.note) ? ' (title and team glued together)' : ''}` : reframed.length
        ? `${reframed.length} reframed / translated title(s) — confirm: ${reframed.map((t) => `${t.ref} "${t.title}"`).join('; ')}`
        : `${titles.length} title(s), all stored variants`, titles.length ? titles : undefined));
  }

  // Links.
  if (!links) {
    const urls = selection ? linksOf(selection, profile) : [];
    items.push(item('links_resolve', 'Links resolve', 'not_checked', `${urls.length} link(s) — run \`dossier integrity APP --links\` to check`, urls.length ? urls.map((url) => ({ url, ok: null, status: 'not_checked' })) : undefined));
  } else {
    const bad = links.filter((l) => l.ok === false);
    const unk = links.filter((l) => l.ok == null);
    items.push(item('links_resolve', 'Links resolve', bad.length ? 'warn' : unk.length === links.length && links.length ? 'not_checked' : 'pass',
      bad.length ? `${bad.length} broken link(s): ${bad.map((l) => `${l.url} (${l.status})`).join(', ')}`
        : `${links.length - unk.length}/${links.length} resolved${unk.length ? `, ${unk.length} not checked (offline or bot wall)` : ''}`, links));
  }

  // Private names.
  if (privateHits == null) items.push(item('private_names', 'No private repo names or URLs', 'not_checked', 'no GitHub inventory'));
  else items.push(item('private_names', 'No private repo names or URLs', privateHits.length ? 'fail' : 'pass',
    privateHits.length ? `${privateHits.length} private repo reference(s) in the text` : 'no private repo name or URL in the text', privateHits.length ? privateHits : undefined));

  // Writing lint.
  const l = lint ?? (selection ? lintSelection(selection) : null);
  if (!l) items.push(item('ai_voice_lint', 'Writing lint (AI-voice tells, placeholders)', 'not_checked', 'nothing to lint'));
  else {
    const byRule = {};
    for (const f of l.findings ?? []) byRule[f.rule] = (byRule[f.rule] ?? 0) + 1;
    const summary = Object.entries(byRule).map(([k, v]) => `${v} ${k.replace(/_/g, ' ')}`).join(', ');
    items.push(item('ai_voice_lint', 'Writing lint (AI-voice tells, placeholders)', l.errors?.length ? 'fail' : l.warnings?.length ? 'warn' : 'pass',
      l.errors?.length || l.warnings?.length ? `${l.errors.length} error(s), ${l.warnings.length} warning(s): ${summary}` : 'no placeholders, buzzwords or uniform rhythm', l.findings?.length ? l.findings : undefined));
  }

  const count = (s) => items.filter((i) => i.status === s).length;
  return { pass: count('fail') === 0, summary: { pass: count('pass'), fail: count('fail'), warn: count('warn'), not_checked: count('not_checked') }, items };
}
