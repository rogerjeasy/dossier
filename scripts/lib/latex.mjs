// LaTeX escaping. Agents never write raw LaTeX: every string goes through here.

const MAP = {
  '\\': '\\textbackslash{}',
  '&': '\\&',
  '%': '\\%',
  '$': '\\$',
  '#': '\\#',
  '_': '\\_',
  '{': '\\{',
  '}': '\\}',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
  '<': '\\textless{}',
  '>': '\\textgreater{}',
};

function escRaw(text) {
  return String(text)
    .replace(/---/g, '—').replace(/--/g, '–') // TeX dash ligatures are off (ATS), so write Unicode
    .replace(/[\\&%$#_{}~^<>]/g, (c) => MAP[c])
    .replace(/\s+/g, ' ');
}

export function esc(text) {
  if (text == null) return '';
  return escRaw(text).trim();
}

/**
 * Escape text and apply the only inline markup agents may use: **bold**.
 * Unbalanced markers are left as literal asterisks.
 */
export function rich(text) {
  const parts = String(text ?? '').split(/(\*\*[^*]+\*\*)/g);
  return parts
    .map((p) => (/^\*\*[^*]+\*\*$/.test(p) ? `\\textbf{${esc(p.slice(2, -2))}}` : escRaw(p)))
    .join('')
    .trim();
}

/** Escape a URL for \href{...}. */
export function escUrl(url) {
  return String(url).replace(/[%#]/g, (c) => '\\' + c);
}

/** Human-readable URL for printing: drop scheme, www., trailing slash. */
export function prettyUrl(url) {
  return String(url).replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
}

/** Printed, clickable link: the visible text IS the URL (ATS parsers ignore link targets). */
export function link(url, text) {
  const shown = text ?? prettyUrl(url);
  return `\\href{${escUrl(url)}}{${esc(shown)}}`;
}
