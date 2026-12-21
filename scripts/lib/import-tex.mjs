// Parse existing Awesome-CV resume folders into raw, de-LaTeXed records for the
// profile-curator agent to merge. Commented-out content is kept and flagged.
import fs from 'node:fs';
import path from 'node:path';
import { splitCompoundTitle } from './profile.mjs';

/** Read a .tex file into {text, commentedAt(offset)} with comments "opened up". */
function openComments(src) {
  const lines = src.split('\n');
  const out = [];
  const flags = [];
  for (const raw of lines) {
    const m = raw.match(/^(\s*)%+\s?(.*)$/);
    let line = m ? m[2] : raw;
    const commented = Boolean(m);
    line = stripTrailingComment(line);
    out.push(line);
    flags.push(commented);
  }
  const starts = [];
  let off = 0;
  for (const l of out) { starts.push(off); off += l.length + 1; }
  const text = out.join('\n');
  return {
    text,
    commentedAt(offset) {
      let lo = 0, hi = starts.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
      return flags[lo];
    },
  };
}

function stripTrailingComment(line) {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '%' && line[i - 1] !== '\\') return line.slice(0, i);
  }
  return line;
}

/** Read n brace-balanced arguments starting at index i (skipping whitespace). */
export function readArgs(text, i, n) {
  const args = [];
  for (let k = 0; k < n; k++) {
    while (i < text.length && /\s/.test(text[i])) i++;
    if (text[i] !== '{') return null;
    let depth = 0, j = i;
    for (; j < text.length; j++) {
      if (text[j] === '\\') { j++; continue; }
      if (text[j] === '{') depth++;
      else if (text[j] === '}' && --depth === 0) break;
    }
    args.push(text.slice(i + 1, j));
    i = j + 1;
  }
  return { args, end: i };
}

/** LaTeX fragment → plain text; collects \href targets into links. */
export function detex(s, links = []) {
  let t = String(s);
  // \href{url}{text}
  t = t.replace(/\\href\{([^}]*)\}\{((?:[^{}]|\{[^{}]*\}|\{(?:[^{}]|\{[^{}]*\})*\})*)\}/g, (_, url, txt) => {
    links.push({ url: url.replace(/\\#/g, '#'), text: detex(txt) });
    return txt;
  });
  for (let pass = 0; pass < 3; pass++) {
    t = t.replace(/\\textcolor\{[^}]*\}\{((?:[^{}]|\{[^{}]*\})*)\}/g, '$1');
    t = t.replace(/\\(?:textbf|textit|emph|underline|textsc|mbox|text)\{((?:[^{}]|\{[^{}]*\})*)\}/g, '$1');
  }
  t = t
    .replace(/\\textbar\{\}|\\textbar\b/g, '|')
    .replace(/\\&/g, '&').replace(/\\%/g, '%').replace(/\\#/g, '#').replace(/\\_/g, '_').replace(/\\\$/g, '$')
    .replace(/---/g, '—').replace(/--/g, '–')
    .replace(/~/g, ' ')
    .replace(/\\(?:vspace|hspace)\{[^}]*\}/g, '')
    .replace(/\\\\/g, ' ')
    .replace(/\\[a-zA-Z]+\*?/g, '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return t;
}

function parseItems(body, commentedAt, baseOffset) {
  const items = [];
  const re = /\\item\b/g;
  let m;
  const positions = [];
  while ((m = re.exec(body))) positions.push(m.index);
  positions.forEach((p, k) => {
    let chunk = body.slice(p + 5, positions[k + 1] ?? body.length);
    chunk = chunk.replace(/\\end\{cvitems\}[\s\S]*$/, '');
    const links = [];
    const text = detex(chunk, links);
    if (text) items.push({ text, commented: commentedAt(baseOffset + p), ...(links.length ? { links } : {}) });
  });
  return items;
}

export function parseTexFile(file) {
  const src = fs.readFileSync(file, 'utf8');
  const { text, commentedAt } = openComments(src);
  const records = [];
  const sectionMatch = text.match(/\\cvsection\{([^}]*)\}/);
  const section = sectionMatch ? detex(sectionMatch[1]) : null;

  const re = /\\cventry\b/g;
  let m;
  while ((m = re.exec(text))) {
    const r = readArgs(text, m.index + m[0].length, 5);
    if (!r) continue;
    const links = [];
    const [position, title, location, date] = r.args.slice(0, 4).map((a) => detex(a, links));
    const bodyStart = text.indexOf(r.args[4], m.index);
    const items = parseItems(r.args[4], commentedAt, bodyStart);
    if (!position && !title && !location && !date && !items.length) continue; // empty placeholder entry
    // Awesome-CV experience entries put the job title in <position>; a compound one
    // ("Engineer – Claims Automation & AI", or run together) is offered as title + team.
    const split = /experience|exp[ée]rience|erfahrung|esperienz|employment|work/i.test(section ?? '') ? splitCompoundTitle(position) : null;
    records.push({
      kind: 'entry', section, commented: commentedAt(m.index),
      position, title, location, date, items, ...(links.length ? { links } : {}),
      ...(split ? { position_split: split } : {}),
    });
    re.lastIndex = r.end;
  }

  const sk = /\\cvskill\b/g;
  while ((m = sk.exec(text))) {
    const r = readArgs(text, m.index + m[0].length, 2);
    if (!r || /#1/.test(r.args[0])) continue; // skip the macro redefinition itself
    records.push({
      kind: 'skill', section, commented: commentedAt(m.index),
      label: detex(r.args[0]).replace(/:$/, ''),
      items: detex(r.args[1]).split(/,(?![^()]*\))/).map((s) => s.trim()).filter(Boolean),
    });
    sk.lastIndex = r.end;
  }

  const para = /\\begin\{cvparagraph\}([\s\S]*?)\\end\{cvparagraph\}/g;
  while ((m = para.exec(text))) {
    const t = detex(m[1]);
    if (t) records.push({ kind: 'paragraph', section, commented: commentedAt(m.index), text: t });
  }
  return records;
}

const HEADER_CMDS = ['name', 'position', 'address', 'mobile', 'email', 'homepage', 'github', 'linkedin', 'gitlab', 'extrainfo', 'quote'];

export function parseHeader(mainTex) {
  const src = fs.readFileSync(mainTex, 'utf8');
  const { text, commentedAt } = openComments(src);
  const header = {};
  for (const cmd of HEADER_CMDS) {
    const re = new RegExp(`\\\\${cmd}\\b`, 'g');
    let m;
    while ((m = re.exec(text))) {
      const r = readArgs(text, m.index + m[0].length, cmd === 'name' ? 2 : 1);
      if (!r) continue;
      const value = r.args.map((a) => detex(a)).join(' ');
      (header[cmd] ??= []).push({ value, commented: commentedAt(m.index) });
    }
  }
  const photo = [...text.matchAll(/\\photo(?:\[[^\]]*\])?\{([^}]*)\}/g)].map((m) => ({ value: m[1], commented: commentedAt(m.index) }));
  if (photo.length) header.photo = photo;
  const inputs = [...text.matchAll(/\\input\{([^}]*)\}/g)].map((m) => ({ file: m[1], active: !commentedAt(m.index) }));
  const paper = /letterpaper/.test(text.match(/\\documentclass\[[^\]]*\]/)?.[0] ?? '') ? 'letter' : 'a4';
  return { header, inputs, paper };
}

/** Import one resume folder: {folder, header, inputs, records[]} with file of origin. */
export function importFolder(dir) {
  const main = path.join(dir, 'resume.tex');
  const out = { folder: path.basename(dir), path: dir, records: [] };
  if (fs.existsSync(main)) Object.assign(out, parseHeader(main));
  const secDir = path.join(dir, 'resume');
  if (fs.existsSync(secDir)) {
    for (const f of fs.readdirSync(secDir).filter((f) => f.endsWith('.tex')).sort()) {
      const used = (out.inputs ?? []).find((i) => i.file.replace(/\.tex$/, '').endsWith(f.replace(/\.tex$/, '')));
      for (const r of parseTexFile(path.join(secDir, f))) {
        out.records.push({ file: `resume/${f}`, file_in_main: used ? (used.active ? 'active' : 'commented') : 'not-included', ...r });
      }
    }
  }
  const photos = fs.readdirSync(dir).filter((f) => /\.(jpe?g|png)$/i.test(f));
  if (photos.length) out.photos = photos.map((f) => path.join(dir, f));
  return out;
}
