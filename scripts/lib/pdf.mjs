// tectonic compile + poppler inspection (pdfinfo, pdftotext, pdffonts).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  if (r.error) throw new Error(`${cmd} not available: ${r.error.message}`);
  return r;
}

export function which(cmd) {
  const r = spawnSync('/usr/bin/env', ['which', cmd], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** Compile texFile with tectonic in its own directory. */
export function compile(texFile) {
  const dir = path.dirname(texFile);
  const r = run('tectonic', ['--keep-logs', '--chatter', 'minimal', path.basename(texFile)], { cwd: dir });
  const out = `${r.stdout}\n${r.stderr}`;
  const logPath = texFile.replace(/\.tex$/, '.log');
  const log = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
  const overfull = [...(log || out).matchAll(/Overfull \\hbox \(([\d.]+)pt too wide\)[^\n]*?lines? (\d+)(?:--(\d+))?/g)]
    .map((m) => ({ pt: Number(m[1]), line: Number(m[2]) }));
  const errors = [...log.matchAll(/^! (.+)$/gm)].map((m) => m[1]);
  const pdf = texFile.replace(/\.tex$/, '.pdf');
  return {
    ok: r.status === 0 && fs.existsSync(pdf),
    status: r.status,
    pdf,
    errors: errors.length ? errors : r.status === 0 ? [] : [out.trim().split('\n').slice(-6).join('\n')],
    overfull: dedupe(overfull),
  };
}

function dedupe(list) {
  const seen = new Set();
  return list.filter((o) => { const k = `${o.pt}:${o.line}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

export function pdfInfo(pdf) {
  const r = run('pdfinfo', [pdf]);
  const pages = Number(r.stdout.match(/^Pages:\s+(\d+)/m)?.[1] ?? 0);
  const size = r.stdout.match(/^Page size:\s+([\d.]+) x ([\d.]+) pts(?: \((\w+)\))?/m);
  const meta = {};
  for (const k of ['Title', 'Author', 'Subject']) meta[k.toLowerCase()] = r.stdout.match(new RegExp(`^${k}:\\s+(.*)$`, 'm'))?.[1] ?? '';
  return {
    pages,
    width: size ? Number(size[1]) : null,
    height: size ? Number(size[2]) : null,
    paper: size?.[3]?.toLowerCase() ?? guessPaper(size),
    meta,
  };
}

function guessPaper(size) {
  if (!size) return null;
  const w = Number(size[1]), h = Number(size[2]);
  if (Math.abs(w - 595.3) < 2 && Math.abs(h - 841.9) < 2) return 'a4';
  if (Math.abs(w - 612) < 2 && Math.abs(h - 792) < 2) return 'letter';
  return 'other';
}

/**
 * Extracted text. mode: 'plain' (pdftotext default reading order), 'layout' (-layout, physical
 * columns kept) or 'raw' (-raw, content-stream order — what naive parsers such as pypdf see).
 * The legacy {layout: true} flag still selects 'layout'.
 */
export function pdfText(pdf, { layout = false, mode } = {}) {
  const m = mode ?? (layout ? 'layout' : 'plain');
  const flag = { layout: ['-layout'], raw: ['-raw'], plain: [] }[m];
  if (!flag) throw new Error(`unknown pdftotext mode "${m}"`);
  return run('pdftotext', [...flag, '-enc', 'UTF-8', pdf, '-']).stdout;
}

export const EXTRACTORS = ['layout', 'raw', 'plain'];

/** All three extractions at once: {layout, raw, plain}. */
export function pdfTexts(pdf) {
  return Object.fromEntries(EXTRACTORS.map((m) => [m, pdfText(pdf, { mode: m })]));
}

/** Lines with coordinates per page, from pdftotext -bbox-layout. */
export function pdfLines(pdf) {
  const html = run('pdftotext', ['-bbox-layout', '-enc', 'UTF-8', pdf, '-']).stdout;
  const pages = [];
  for (const pm of html.matchAll(/<page width="([\d.]+)" height="([\d.]+)">([\s\S]*?)<\/page>/g)) {
    const lines = [];
    for (const lm of pm[3].matchAll(/<line xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([\s\S]*?)<\/line>/g)) {
      const words = [...lm[5].matchAll(/<word[^>]*>([\s\S]*?)<\/word>/g)].map((w) => decode(w[1]));
      lines.push({ xMin: +lm[1], yMin: +lm[2], xMax: +lm[3], yMax: +lm[4], text: words.join(' ') });
    }
    lines.sort((a, b) => a.yMin - b.yMin || a.xMin - b.xMin);
    pages.push({ width: +pm[1], height: +pm[2], lines });
  }
  return pages;
}

function decode(s) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

export function pdfFonts(pdf) {
  const out = run('pdffonts', [pdf]).stdout.split('\n').slice(2).filter(Boolean);
  return out.map((line) => {
    const cols = line.trim().split(/\s+/);
    // name type... emb sub uni object ID — read the yes/no flags from the end.
    const n = cols.length;
    return { name: cols[0], type: cols.slice(1, n - 5).join(' '), emb: cols[n - 5] === 'yes', sub: cols[n - 4] === 'yes', uni: cols[n - 3] === 'yes' };
  });
}
