// All post-compile checks for a CV or letter. Produces check.json consumed by the
// layout-editor (fix loop), the reviewer and the report.
import { compile, pdfInfo, pdfText, pdfTexts, pdfLines, pdfFonts, EXTRACTORS } from './pdf.mjs';
import { coverage } from './keywords.mjs';
import { checkSelection, numbersIn } from './guardrails.mjs';
import { norm, hasTerm, builtinTech } from './keywords.mjs';
import { entryCorpus, knownSkills } from './profile.mjs';
import { rulesFor } from './countries.mjs';
import { sectionTitle, SECTION_TITLES, isStandardHeading, label } from './i18n.mjs';
import {
  indexProfile, usable, ENTRY_SECTIONS, runTogetherTitle, loadPreferences, preference,
  chooseHeaderEmail, confirmedEntryNames, normName,
} from './profile.mjs';
import { monthIndex } from './dates.mjs';
import { entryParts, printedSelection } from './render.mjs';
import { workspaceDir } from './util.mjs';
import { xyzCoverage, yearsFromSelection, matchScore } from './xyz.mjs';
import fs from 'node:fs';
import path from 'node:path';

const STOP = {
  en: ['the', 'and', 'with', 'for', 'of', 'to', 'in', 'on', 'using', 'across', 'from', 'by', 'built', 'developed'],
  fr: ['le', 'la', 'les', 'et', 'des', 'du', 'pour', 'avec', 'dans', 'une', 'un', 'sur', 'au', 'aux', 'de'],
  de: ['der', 'die', 'das', 'und', 'mit', 'für', 'von', 'im', 'den', 'zur', 'zum', 'ein', 'eine', 'auf', 'bei'],
  it: ['il', 'lo', 'gli', 'della', 'delle', 'con', 'per', 'nel', 'una', 'uno', 'sono', 'del'],
};

/** Best-guess language of a sentence by stop-word hits; null when unsure. */
export function guessLang(text) {
  const words = String(text).toLowerCase().normalize('NFKC').split(/[^a-zà-ÿäöüß]+/).filter(Boolean);
  const scores = Object.fromEntries(Object.entries(STOP).map(([l, sw]) => [l, words.filter((w) => sw.includes(w)).length]));
  const sorted = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  if (sorted[0][1] < 2 || sorted[0][1] === sorted[1][1]) return null;
  return sorted[0][0];
}

/** Page-level layout checks. `pdf` is a PDF path, or already-extracted pages (tests). */
export function layoutChecks(pdf, selection, lang, errors, warnings, metrics, runningLine = null) {
  const pages = Array.isArray(pdf) ? pdf.map((p) => ({ ...p, lines: [...p.lines] })) : pdfLines(pdf);
  // The small "Name – page N" line on pages 2+ is not content: ignore it for gaps and fill.
  if (runningLine) for (const p of pages) p.lines = p.lines.filter((l) => !runningLine.test(l.text.trim()));
  const titles = new Set(Object.values(SECTION_TITLES).flatMap((t) => Object.values(t)).map((t) => t.toLowerCase()));
  for (const s of selection?.sections ?? []) if (s.title) titles.add(s.title.toLowerCase());
  metrics.page_fill = [];
  pages.forEach((p, i) => {
    const isLast = i === pages.length - 1;
    const lines = p.lines;
    if (!lines.length) { errors.push(`page ${i + 1} is empty`); return; }
    const bottom = Math.max(...lines.map((l) => l.yMax));
    const usableHeight = p.height - 51; // bottom margin 1.8 cm ≈ 51 pt
    metrics.page_fill.push(Math.round((100 * bottom) / usableHeight));
    for (let k = 1; k < lines.length; k++) {
      const gap = lines[k].yMin - lines[k - 1].yMax;
      if (gap > 0.2 * p.height) errors.push(`page ${i + 1}: blank gap of ${Math.round(gap)} pt before "${lines[k].text.slice(0, 40)}"`);
    }
    if (!isLast) {
      const last = lines[lines.length - 1];
      if (titles.has(last.text.trim().toLowerCase())) errors.push(`page ${i + 1}: section heading "${last.text.trim()}" is stranded at the bottom of the page`);
      if (bottom < 0.75 * usableHeight) errors.push(`page ${i + 1} ends at ${Math.round((100 * bottom) / usableHeight)}% of the page — large empty area before the page break`);
    } else if (pages.length > 1 && bottom < 0.2 * usableHeight) {
      warnings.push(`last page is only ${Math.round((100 * bottom) / usableHeight)}% full — trim to ${pages.length - 1} page(s) or add relevant content`);
    }
  });
}

function textChecks(raw, layoutText, profile, selection, lang, errors, warnings, email = profile.personal?.email) {
  const per = profile.personal ?? {};
  const firstLine = raw.split('\n').find((l) => l.trim());
  if (!firstLine || !firstLine.includes(per.last_name)) errors.push(`extracted text does not start with the name (first line: "${firstLine}")`);
  if (email && !raw.includes(email)) errors.push('email address not found intact in extracted text');
  if (per.phone && !raw.replace(/\s/g, '').includes(String(per.phone).replace(/\s/g, ''))) warnings.push('phone number not found intact in extracted text');
  if (/[-�]/.test(raw)) errors.push('extracted text contains private-use or replacement characters (icon/glyph junk)');
  if (/[‑]/.test(raw)) errors.push('extracted text contains non-breaking hyphens (U+2011); keyword search for hyphenated terms will fail');
  if (/\w--\w|\s--\s/.test(raw)) warnings.push('literal "--" in extracted text (use – or —)');

  // Glued words heuristic: very long lowercase runs suggest missing spaces.
  const glued = raw.match(/\b[a-z]{25,}\b/g);
  if (glued) errors.push(`possible glued words in extracted text: ${glued.slice(0, 3).join(', ')}`);

  // Section order.
  let pos = -1;
  for (const s of selection?.sections ?? []) {
    const t = s.title ?? sectionTitle(s.key, lang);
    const at = raw.indexOf(t);
    if (at < 0) { errors.push(`section "${t}" not found in extracted text`); continue; }
    if (at < pos) warnings.push(`section "${t}" extracts out of order`);
    pos = at;
  }
  // Language: every bullet line should be in the chosen language.
  const foreign = [];
  for (const s of selection?.sections ?? []) for (const e of s.entries ?? []) for (const b of e.bullets ?? []) {
    const g = guessLang(b.text);
    if (g && g !== lang) foreign.push(`"${b.text.slice(0, 50)}…" looks ${g}`);
  }
  if (selection?.summary) { const g = guessLang(selection.summary); if (g && g !== lang) foreign.push(`summary looks ${g}`); }
  if (foreign.length) errors.push(`text not in the chosen language (${lang}): ${foreign.slice(0, 4).join('; ')}`);
}

/** Timeline gaps > 6 months where the country expects a complete timeline. */
export function timelineCheck(selection, profile, rules, errors, warnings, answers = null) {
  if (rules.timeline !== 'complete') return;
  // Entries the user explicitly asked to leave off this CV are never pushed back as gap fillers.
  const omitted = new Set((answers?.omit_entries ?? []).filter((r) => typeof r === 'string'));
  const idx = indexProfile(profile);
  const span = (e) => {
    const a = monthIndex(e.start ?? e.date);
    const b = monthIndex(e.end ?? e.start ?? e.date, { end: true });
    return a == null || b == null ? null : [a, b];
  };
  // The same sections count as coverage as are offered as fillers below — otherwise an award or
  // teaching entry already on the CV is suggested as a filler forever and the error never clears.
  const TIMELINE_SECTIONS = ['experience', 'education', 'teaching', 'awards'];
  const chosen = [];
  const onCv = new Set();
  for (const s of selection?.sections ?? []) {
    if (!TIMELINE_SECTIONS.includes(s.key)) continue;
    for (const sel of s.entries ?? []) {
      onCv.add(sel.ref);
      const e = idx.get(sel.ref)?.entry; const sp = e && span(e); if (sp) chosen.push(sp);
    }
  }
  if (!chosen.length) return;
  chosen.sort((a, b) => a[0] - b[0]);
  let reach = chosen[0][1];
  for (const [a, b] of chosen.slice(1)) {
    if (a - reach > 6) {
      const from = reach, to = a;
      // Is there a confirmed profile entry covering this gap that was left out?
      const fillers = [...idx.entries.entries()]
        .filter(([ref, v]) => TIMELINE_SECTIONS.includes(v.section) && usable(v.entry) && !onCv.has(ref) && !omitted.has(ref))
        .filter(([, v]) => { const sp = span(v.entry); return sp && sp[0] < to && sp[1] > from; })
        .map(([ref]) => ref);
      const label = `${Math.floor(from / 12)}-${String((from % 12) + 1).padStart(2, '0')} → ${Math.floor(to / 12)}-${String((to % 12) + 1).padStart(2, '0')}`;
      if (fillers.length) errors.push(`timeline gap ${label} (> 6 months); add as a compact one-line entry: ${fillers.join(', ')}`);
      else warnings.push(`timeline gap ${label} (> 6 months) with no profile entry covering it`);
    }
    reach = Math.max(reach, b);
  }
}

// ---------------------------------------------------------------------------------------
// Multi-extractor ATS read-back (design §5). Every entry is looked up in three extractions —
// pdftotext -layout (physical columns), -raw (content-stream order, what naive parsers such as
// pypdf see) and plain pdftotext — and must read as: title at the start of a line, date on the
// title's line (layout + raw), organisation/subtitle on the next line, nothing glued to it.

const ATS_FILES = { layout: 'extracted.txt', raw: 'extracted.raw.txt', plain: 'extracted.plain.txt' };
const DATE_EXTRACTORS = new Set(['layout', 'raw']);

/** Comparison form of extracted text: no form feeds, unified dashes/quotes/spaces, lower case. */
export function normText(s) {
  return String(s ?? '').normalize('NFKC').replace(/\f/g, '')
    .replace(/[‐-―−]/g, '-').replace(/[‘’‛]/g, "'").replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}

const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Find a heading that starts a line and may wrap over following lines. The last heading line may
 * carry more text after the heading (the date, in layout mode). Returns {start, end} (0-based,
 * inclusive) or null.
 */
export function locateHeading(lines, heading, from = 0) {
  const H = normText(heading);
  if (!H) return null;
  for (let i = from; i < lines.length; i++) {
    let rest = H;
    let j = i;
    while (j < lines.length) {
      const L = normText(lines[j]);
      if (!L) break;
      if (L.startsWith(rest)) {
        const next = L.charAt(rest.length);
        if (next === '' || next === ' ' || /[^\p{L}\p{N}]/u.test(next)) return { start: i, end: j };
        break;
      }
      if (rest.startsWith(L) && L.length >= Math.min(12, rest.length)) { rest = rest.slice(L.length).trim(); j++; continue; }
      break;
    }
  }
  return null;
}

/** Line index (0-based) of the first line whose normalised text contains needle, from `from`. */
function findLine(lines, needle, from = 0) {
  const n = normText(needle);
  if (!n) return -1;
  for (let i = Math.max(0, from); i < lines.length; i++) if (normText(lines[i]).includes(n)) return i;
  return -1;
}

const TITLE_TEAM_SEP = /[,;:|/(–—-]/;

/**
 * The entries as printed (after hackathons_as), in document order, with their plain-text parts.
 */
export function printedEntries(selection, profile, rules, lang) {
  const idx = indexProfile(profile);
  const out = [];
  for (const sec of selection?.sections ?? []) {
    if (sec.key === 'skills') continue;
    for (const sel of sec.entries ?? []) {
      const hit = idx.get(sel.ref);
      if (!hit) continue;
      out.push({ ref: sel.ref, sectionKey: sec.key, ...entryParts(hit.section, sel, hit.entry, rules, lang) });
    }
  }
  return out;
}

/**
 * Glued entry boundaries: the end of one line ([a-z.)]) immediately followed — with no space,
 * newline, or only a form feed — by the start of a known entry title. Returns [{index, title}].
 */
export function gluedTitles(text, titles) {
  const hits = [];
  const t = String(text).replace(/\f/g, '\u0000'); // keep offsets; a form feed is NOT whitespace for ATS
  for (const title of titles) {
    const head = String(title).trim().slice(0, 24).trim();
    if (head.length < 3) continue;
    const re = new RegExp(`[\\p{Ll}.)\\]]\\u0000?(${escRe(head)})`, 'gu');
    for (const m of t.matchAll(re)) hits.push({ index: m.index + m[0].length - m[1].length, title });
  }
  return hits;
}

function lineOf(text, index) {
  let n = 0;
  for (let i = 0; i < index && i < text.length; i++) if (text[i] === '\n') n++;
  return n;
}

/**
 * Run the read-back over {layout, raw, plain} texts. Returns {issues[], parse_score, per_entry[]}.
 * issues: {extractor, line (1-based), line_text, message, severity}.
 */
export function atsReadBack(texts, entries, { lang = 'en' } = {}) {
  const issues = [];
  const add = (extractor, lineIdx, lines, message, severity) => issues.push({
    extractor, line: lineIdx >= 0 ? lineIdx + 1 : null, line_text: lineIdx >= 0 ? String(lines[lineIdx] ?? '').replace(/\f/g, '').trim() : '', message, severity,
  });
  const scored = entries.filter((e) => e.section !== 'references');
  const ok = new Map(scored.map((e) => [e, true]));
  const fail = (e) => { if (ok.has(e)) ok.set(e, false); };

  for (const ex of EXTRACTORS) {
    const text = texts[ex];
    if (text == null) continue;
    const lines = text.split('\n');
    let cursor = 0;
    for (const e of entries) {
      if (!e.title) continue;
      let h = locateHeading(lines, e.title, cursor) ?? locateHeading(lines, e.title, 0);
      if (!h) {
        const at = findLine(lines, e.title.slice(0, 40), cursor) >= 0 ? findLine(lines, e.title.slice(0, 40), cursor) : findLine(lines, e.title.slice(0, 40), 0);
        if (at >= 0) add(ex, at, lines, `${e.ref}: title "${e.title}" does not start a line — a parser reads it as part of the previous text, not as a new entry`, 'error');
        else add(ex, -1, lines, `${e.ref}: title "${e.title}" not found in the extracted text`, 'warning');
        fail(e);
        continue;
      }
      cursor = h.end + 1;
      const headText = lines.slice(h.start, h.end + 1).join(' ');
      if (e.date && DATE_EXTRACTORS.has(ex) && !normText(headText).includes(normText(e.date))) {
        const at = findLine(lines, e.date, h.start);
        add(ex, at >= 0 ? at : h.start, lines, `${e.ref}: date "${e.date}" is not on the line with the title "${e.title}"${at >= 0 ? ` (it extracts next to "${lines[at].replace(/\f/g, '').trim().slice(0, 50)}")` : ''} — parsers attach dates to the line they share`, 'error');
        fail(e);
      }
      if (e.subtitle && DATE_EXTRACTORS.has(ex)) {
        const want = normText(e.subtitle).slice(0, 30);
        const near = lines.slice(h.end + 1, h.end + 3).some((l) => normText(l).startsWith(want));
        if (!near) {
          add(ex, h.end + 1 < lines.length ? h.end + 1 : h.end, lines, `${e.ref}: "${e.subtitle.slice(0, 60)}" does not extract on the line after the title`, 'warning');
          fail(e);
        }
      }
      if (e.team && DATE_EXTRACTORS.has(ex)) {
        const nh = normText(headText);
        const nt = normText(e.team);
        const ti = nh.indexOf(nt);
        if (ti > 0 && !TITLE_TEAM_SEP.test(nh.slice(Math.max(0, ti - 3), ti))) {
          add(ex, h.start, lines, `${e.ref}: job title and team "${e.team}" run together — print them as "Title, ${e.team}"`, 'error');
          fail(e);
        }
      }
    }
    // Words without spaces between them (justified lines, odd kerning): any 28+ letter run outside a URL.
    lines.forEach((l, i) => {
      const run = l.split(/\s+/).filter((tok) => !/[/@]|www\.|\.(com|ch|org|io|dev|app)\b/i.test(tok)).map((tok) => tok.match(/\p{L}{28,}/u)?.[0]).find(Boolean);
      if (run) add(ex, i, lines, `glued words "${run.slice(0, 40)}…" — the extractor lost the spaces on this line`, 'error');
    });
    for (const g of gluedTitles(text, entries.map((e) => e.title).filter(Boolean))) {
      const li = lineOf(text, g.index);
      add(ex, li, lines, `text glued to the entry title "${g.title}" — the previous entry's last word runs into it (often across a page break), so the title does not start a line`, 'error');
      for (const e of entries) if (e.title === g.title) fail(e);
    }
  }
  // Run-together title without a team field (English titles end in their role noun).
  if (lang === 'en') {
    const lines = String(texts.layout ?? '').split('\n');
    for (const e of entries.filter((x) => x.section === 'experience' && !x.team)) {
      const r = runTogetherTitle(e.title);
      if (!r) continue;
      const at = findLine(lines, e.title);
      add('layout', at, lines, `${e.ref}: title "${e.title}" reads as a job title and a team run together ("${r.title}" + "${r.team}") — add team: "${r.team}" to the profile entry and keep the title "${r.title}"; dossier prints "Title, Team"`, 'error');
      fail(e);
    }
  }
  const parse_score = scored.length ? Math.round((100 * [...ok.values()].filter(Boolean).length) / scored.length) : 100;
  return { issues, parse_score };
}

/** Non-standard section headings → warnings (with the hackathons trade-off spelled out). */
export function headingIssues(selection, lang, layoutText) {
  const lines = String(layoutText ?? '').split('\n');
  const out = [];
  const titles = [];
  if (selection?.summary) titles.push({ key: 'summary', title: sectionTitle('summary', lang) });
  for (const s of selection?.sections ?? []) titles.push({ key: s.key, title: s.title ?? sectionTitle(s.key, lang) });
  for (const { key, title } of titles) {
    if (isStandardHeading(title, lang)) continue;
    const at = lines.findIndex((l) => normText(l) === normText(title));
    const message = key === 'hackathons'
      ? `section heading "${title}" is not a standard ATS heading: it keeps the distinctive signal, but many parsers file its entries under "Other", so hackathon dates don't add to years of experience. Set hackathons_as: projects (or experience) in preferences.yaml to list them under a standard heading`
      : key === 'opensource'
        ? `section heading "${title}" is not a standard ATS heading: many parsers file its entries under "Other". Set opensource_as: projects in the selection (or preferences.yaml) to list them under Projects`
        : `section heading "${title}" is not a standard ATS heading for ${lang} — parsers may file its entries under "Other"; standard headings are listed in references/ats-rules.md`;
    out.push({ extractor: 'layout', line: at >= 0 ? at + 1 : null, line_text: at >= 0 ? lines[at].trim() : '', message, severity: 'warning' });
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Private repositories (design §4.8): never on a CV or letter.

/** Private repos from <workspace>/github/repos.json; [] when the file or fields are missing. */
export function loadPrivateRepos(workspace) {
  if (!workspace) return [];
  const p = path.join(workspace, 'github', 'repos.json');
  try {
    if (!fs.existsSync(p)) return [];
    const data = JSON.parse(fs.readFileSync(p, 'utf8'));
    return (Array.isArray(data?.repos) ? data.repos : [])
      .filter((r) => r && (r.private === true || r.isPrivate === true))
      .map((r) => ({ name: r.name ?? null, full_name: r.full_name ?? r.nameWithOwner ?? null, url: r.url ?? r.html_url ?? null }))
      .filter((r) => r.name || r.full_name);
  } catch { return []; }
}

/**
 * Private repo leaks in text: full_name, github.com URL, or the bare name unless it is also the
 * name of a confirmed profile entry. Names with separators/digits/inner capitals ("acme-voice-
 * agent", "CS101-P3") match case-insensitively as whole tokens. Plain one-word names ("server",
 * "thesis", "moonbeam") are often ordinary words, so they count only as a stand-alone proper
 * noun — Capitalised or UPPER CASE, not part of a multi-word term such as "MCP Server" — and only
 * when the user's confirmed profile does not already use the word in lower case (then it is ordinary
 * vocabulary, e.g. "server", "frontend"). Returns [{term, kind, index}].
 */
export function privateRepoLeaks(text, repos, profile) {
  const t = String(text ?? '');
  const flat = t.replace(/\s+/g, '');
  const allowed = confirmedEntryNames(profile);
  const corpus = [
    ...ENTRY_SECTIONS.flatMap((sec) => (profile?.[sec] ?? []).filter(usable).map(entryCorpus)),
    JSON.stringify(profile?.skills ?? {}),
  ].join('\n');
  const hits = [];
  const seen = new Set();
  const hit = (term, kind, index) => { const k = `${kind}:${term.toLowerCase()}`; if (!seen.has(k)) { seen.add(k); hits.push({ term, kind, index }); } };
  const isCap = (w) => /^\p{Lu}/u.test(w ?? '');
  for (const r of repos) {
    const full = r.full_name ?? (r.url ? String(r.url).replace(/^https?:\/\/(www\.)?github\.com\//i, '').replace(/\/$/, '') : null);
    if (full && full.includes('/')) {
      const urlRe = new RegExp(`github\\.com/${escRe(full)}(?![\\w.-])`, 'i');
      const m = t.match(urlRe);
      if (m) hit(`github.com/${full}`, 'url', m.index);
      else if (urlRe.test(flat)) hit(`github.com/${full}`, 'url', -1);
      const fm = t.match(new RegExp(`(?<![\\w.-])${escRe(full)}(?![\\w.-])`, 'i'));
      if (fm && !m) hit(full, 'full_name', fm.index);
    }
    const name = r.name ?? (full ? full.split('/')[1] : null);
    if (!name || name.length < 3 || allowed.has(normName(name))) continue;
    if (!/^[a-z]+$/i.test(name) || /\p{Ll}\p{Lu}/u.test(name)) {
      const m = t.match(new RegExp(`(?<![\\p{L}\\p{N}_./-])${escRe(name)}(?![\\p{L}\\p{N}_-])`, 'iu'));
      if (m) hit(name, 'name', m.index);
      continue;
    }
    if (new RegExp(`(?<![\\p{L}\\p{N}])${escRe(name.toLowerCase())}(?![\\p{L}\\p{N}])`, 'u').test(corpus)) continue;
    const re = new RegExp(`(?<![\\p{L}\\p{N}_./-])(${escRe(name[0].toUpperCase() + name.slice(1).toLowerCase())}|${escRe(name.toUpperCase())})(?![\\p{L}\\p{N}_-])`, 'gu');
    for (const m of t.matchAll(re)) {
      const head = t.slice(0, m.index);
      const pre = head.match(/(\S+)[ \t]+$/u);
      // A capitalised neighbour makes it part of a multi-word term ("MCP Server") — unless that
      // neighbour is merely the sentence/bullet-initial word ("Built Moonbeam").
      const initial = pre && /(^|[\n\f•]|[.!?:;])\s*$/u.test(head.slice(0, pre.index));
      const before = pre && !initial ? pre[1] : null;
      const after = t.slice(m.index + m[0].length).match(/^[ \t]+(\S+)/)?.[1];
      if (isCap(before) || isCap(after)) continue;
      hit(name, 'name', m.index);
      break;
    }
  }
  return hits;
}

function privateRepoIssues(texts, repos, profile) {
  const out = [];
  const reported = new Set();
  for (const ex of EXTRACTORS) {
    const text = texts[ex];
    if (text == null) continue;
    const lines = text.split('\n');
    for (const h of privateRepoLeaks(text, repos, profile)) {
      const key = `${h.kind}:${h.term.toLowerCase()}`;
      if (reported.has(key)) continue;
      reported.add(key);
      const li = h.index >= 0 ? lineOf(text, h.index) : -1;
      const what = { url: 'URL of a private repository', full_name: 'private repository', name: 'name of a private repository that is not a confirmed profile entry' }[h.kind];
      out.push({ extractor: ex, line: li >= 0 ? li + 1 : null, line_text: li >= 0 ? lines[li].replace(/\f/g, '').trim() : '', message: `${what}: "${h.term}" — private repos never appear on a CV or letter`, severity: 'error' });
    }
  }
  return out;
}

/** Workspace for preferences/repos: explicit > $DOSSIER_WORKSPACE/config > none. */
function resolveWorkspace(ws) {
  if (ws) return ws;
  try { return workspaceDir({ required: false }); } catch { return null; }
}

/** Mirror ATS issues into errors/warnings, one line per distinct message. */
function mirrorIssues(issues, errors, warnings) {
  const byMsg = new Map();
  for (const i of issues) {
    const k = `${i.severity}\u0000${i.message}`;
    if (!byMsg.has(k)) byMsg.set(k, []);
    byMsg.get(k).push(`${i.extractor}${i.line ? `:${i.line}` : ''}`);
  }
  for (const [k, where] of byMsg) {
    const [sev, msg] = k.split('\u0000');
    (sev === 'error' ? errors : warnings).push(`ATS (${where.join(', ')}): ${msg}`);
  }
}

/**
 * Full CV check. inputs: {texPath, selection, profile, job, answers}.
 * Compiles (unless compileResult given), then runs every check.
 */
export function checkCv({ texPath, selection: selIn, profile, job, answers, compileResult, workspace, prefs: prefsIn }) {
  const ws = resolveWorkspace(workspace);
  const prefs = prefsIn ?? loadPreferences(ws);
  // What was printed: hackathons_as / opensource_as may have moved entries into projects/experience.
  const selection = printedSelection(selIn, prefs);
  const errors = [];
  const warnings = [];
  const metrics = {};
  const lang = selection?.lang ?? 'en';
  const rules = rulesFor(selection?.country ?? job?.location?.country, selection?.region ?? job?.location?.region);

  const c = compileResult ?? compile(texPath);
  if (!c.ok) return { pass: false, errors: [`compile failed: ${c.errors.join(' | ')}`], warnings, metrics };
  for (const o of c.overfull) (o.pt > 3 ? errors : warnings).push(`overfull line (${o.pt.toFixed(1)} pt too wide) at resume.tex:${o.line}`);

  const info = pdfInfo(c.pdf);
  metrics.pages = info.pages;
  metrics.paper = info.paper;
  const target = answers?.pages ?? rules.preferred_pages ?? 2;
  if (info.pages > 2) errors.push(`${info.pages} pages — hard limit is 2`);
  else if (info.pages > target) errors.push(`${info.pages} pages — target for this application is ${target}`);
  const wantPaper = selection?.paper ?? rules.paper;
  if (info.paper !== wantPaper) errors.push(`paper is ${info.paper}, expected ${wantPaper} for ${rules.name}`);
  if (!info.meta.title || !info.meta.author) warnings.push('PDF title/author metadata missing');

  for (const f of pdfFonts(c.pdf)) {
    if (!f.emb) errors.push(`font ${f.name} is not embedded`);
    if (!f.uni) errors.push(`font ${f.name} has no Unicode map (text may extract as junk)`);
    if (/Type 3/.test(f.type)) errors.push(`font ${f.name} is Type 3`);
  }

  const texts = pdfTexts(c.pdf);
  const raw = texts.plain;
  const layoutText = texts.layout;
  metrics.extracted_chars = raw.length;
  // ATS preview: exactly what parsers read (Resume Matcher's "ATS check" view), per extractor.
  const cvDir = path.dirname(c.pdf);
  for (const ex of EXTRACTORS) fs.writeFileSync(path.join(cvDir, ATS_FILES[ex]), texts[ex]);
  const appDir = path.dirname(cvDir);
  const email = chooseHeaderEmail(profile, { job, prefs: { email_choice: preference(prefs, 'email_choice', selection?.country) } });
  metrics.email = { used: email.email, switched: email.switched, ...(email.reason ? { reason: email.reason } : {}) };
  const per = profile.personal ?? {};
  textChecks(raw, layoutText, profile, selection, lang, errors, warnings, (selection?.header?.include?.email ?? true) ? email.email : null);
  const runningLine = new RegExp(`^${escRe(`${per.first_name} ${per.last_name}`)} – \\S+ \\d+$`);
  layoutChecks(c.pdf, selection, lang, errors, warnings, metrics, runningLine);
  timelineCheck(selection, profile, rules, errors, warnings, answers);

  const read = atsReadBack(texts, printedEntries(selection, profile, rules, lang), { lang });
  const issues = [...read.issues, ...headingIssues(selection, lang, layoutText), ...privateRepoIssues(texts, loadPrivateRepos(ws), profile)];
  if (email.warning) {
    const lines = layoutText.split('\n');
    const at = findLine(lines, email.email);
    issues.push({ extractor: 'layout', line: at >= 0 ? at + 1 : null, line_text: at >= 0 ? lines[at].trim() : '', message: email.warning, severity: 'warning' });
  }
  mirrorIssues(issues, errors, warnings);
  const ats = {
    extractors: Object.fromEntries(EXTRACTORS.map((ex) => [ex, path.relative(appDir, path.join(cvDir, ATS_FILES[ex]))])),
    issues,
    parse_score: read.parse_score,
  };
  metrics.ats_parse_score = read.parse_score;

  const g = checkSelection({ selection: selIn, profile, job, answers });
  errors.push(...g.errors.map((e) => `truth: ${e}`));
  warnings.push(...g.warnings.map((w) => `truth: ${w}`));

  // Years and XYZ from the writers' selection: hackathons_as never turns hackathon months into
  // professional experience.
  const cov = job ? coverage(raw, job, lang, { yearsOf: (scope) => yearsFromSelection(selIn, profile, scope) }) : null;
  const xyz = xyzCoverage(selIn);
  metrics.xyz = { pct: xyz.pct, with_y: xyz.with_y, bullets: xyz.bullets };
  if (xyz.missing.length) warnings.push(`XYZ: ${xyz.missing.length} bullet(s) without a measurable Y: ${xyz.missing.slice(0, 6).join(', ')}`);
  if (cov) {
    metrics.coverage = cov.scores;
    metrics.match_score = matchScore({ coverage: cov, selection: selIn, profile, job, text: raw });
    const missing = cov.must_haves.filter((r) => r.covered === false).map((r) => r.text);
    if (missing.length) warnings.push(`must-haves without visible evidence: ${missing.join('; ')}`);
  }
  return { pass: errors.length === 0, errors, warnings, metrics, coverage: cov, xyz, rewrites: g.rewrites, pdf: c.pdf, ats };
}

/** Letter check: compiles, exactly one page, no overfull lines, fonts, language, no junk. */
export function checkLetter({ texPath, letter, profile, jobText = '', workspace, answers = null }) {
  const errors = [];
  const warnings = [];
  const c = compile(texPath);
  if (!c.ok) return { pass: false, errors: [`compile failed: ${c.errors.join(' | ')}`], warnings };
  for (const o of c.overfull) (o.pt > 3 ? errors : warnings).push(`overfull line (${o.pt.toFixed(1)} pt) at letter.tex:${o.line}`);
  const info = pdfInfo(c.pdf);
  if (info.pages !== 1) errors.push(`letter is ${info.pages} pages — must be exactly 1`);
  for (const f of pdfFonts(c.pdf)) if (!f.emb || !f.uni) errors.push(`font ${f.name} not embedded with Unicode map`);
  const raw = pdfText(c.pdf);
  if (/[-�‑]/.test(raw)) errors.push('extracted text contains junk or non-breaking hyphen characters');
  const lang = letter.lang ?? 'en';
  const body = (letter.paragraphs ?? []).join(' ');
  const g = guessLang(body);
  if (g && g !== lang) errors.push(`letter body looks ${g}, expected ${lang}`);
  const words = body.split(/\s+/).filter(Boolean).length;
  if (letter.style === 'anglo' && (words < 200 || words > 420)) warnings.push(`letter body is ${words} words (aim for 250–400)`);
  if (profile?.personal?.last_name && !raw.includes(profile.personal.last_name)) errors.push('signature / sender name missing');

  // Truth: claims about the user must come from the profile; facts about the company may come
  // from the posting or from sources the cover-letter-writer cited in letter.json.
  const profileRaw = [profile.personal ? JSON.stringify(profile.personal) : '', ...ENTRY_SECTIONS.flatMap((sec) => (profile[sec] ?? []).filter((e) => usable(e, { ref: `${sec}:${e.id}`, answers })).map(entryCorpus)), JSON.stringify(profile.skills ?? {})].join('\n');
  const outsideRaw = `${jobText}\n${(letter.sources ?? []).map((x) => `${x.quote ?? ''} ${x.note ?? ''}`).join('\n')}`;
  const pn = norm(profileRaw);
  const on = norm(outsideRaw);
  const bn = norm(body);
  const vocab = [...new Set([...builtinTech(), ...knownSkills(profile)])].filter((t) => t.length > 1);
  const company = norm(letter.recipient?.company ?? '');
  for (const t of vocab) {
    if (!hasTerm(bn, t) || hasTerm(pn, t)) continue;
    if (hasTerm(company, t)) continue; // the employer's own name (e.g. "Databricks") is not a claim
    if (hasTerm(on, t)) warnings.push(`letter mentions "${t}" (from the posting/company sources, not your profile) — make sure it is not phrased as your experience`);
    else errors.push(`letter mentions "${t}", which is not in the profile, the posting or cited sources`);
  }
  for (const h of privateRepoLeaks(raw, loadPrivateRepos(resolveWorkspace(workspace)), profile)) {
    errors.push(`private repository in the letter: "${h.term}" — private repos never appear on a CV or letter`);
  }
  const allowedNums = new Set([...numbersIn(profileRaw), ...numbersIn(outsideRaw)]);
  for (const n of numbersIn(body)) if (!allowedNums.has(n)) errors.push(`letter number "${n}" is not supported by the profile, posting or sources`);
  return { pass: errors.length === 0, errors, warnings, metrics: { pages: info.pages, words }, pdf: c.pdf };
}
