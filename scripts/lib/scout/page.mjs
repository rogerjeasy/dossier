// The job board page: one self-contained HTML document (inline CSS + JS, no external requests).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scriptJson, escapeHtml } from '../preview/page.mjs';
import { i18nBoot, i18nScript, uiLanguage, tServer, normLang } from '../ui/i18n.mjs';
import { STRINGS } from './strings.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const asset = (f) => fs.readFileSync(path.join(here, 'assets', f), 'utf8');
const tokens = () => fs.readFileSync(path.join(here, '..', 'ui', 'tokens.css'), 'utf8');

/** `lang`: the interface language (en/fr/de/it); default = ui_language from preferences. */
export function boardHtml({ token, lang = uiLanguage() } = {}) {
  const l = normLang(lang);
  const T = (k) => escapeHtml(tServer(STRINGS, l, k));
  return `<!doctype html>
<html lang="${l ?? 'en'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<link rel="icon" href="data:,">
<title>${T('shell.title')}</title>
<style>${tokens()}
${asset('board.css')}</style>
</head>
<body>
<a class="skip" href="#list">${T('shell.skip')}</a>
<header class="appbar" id="appbar"><div class="brand">dossier</div></header>
<main class="shell">
  <div class="notice" id="notice" role="status" hidden></div>
  <section class="hero" id="hero" aria-label="${T('shell.overview')}"></section>
  <section class="criteria" id="criteria" aria-label="${T('shell.criteria')}"></section>
  <div class="bar">
    <div class="tabs" id="tabs" role="tablist" aria-label="${T('shell.tabs')}"></div>
    <div class="tools" id="tools"></div>
  </div>
  <div class="split">
    <div class="list" id="list" role="listbox" aria-label="${T('shell.roles')}" tabindex="-1"></div>
    <aside class="detail" id="detail" aria-label="${T('shell.selected')}" aria-live="polite"></aside>
  </div>
  <p class="keys" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd> ${T('shell.keys.move')}</span><span><kbd>o</kbd> ${T('shell.keys.open')}</span><span><kbd>/</kbd> ${T('shell.keys.search')}</span></p>
</main>
<div class="bulk" id="bulk" hidden></div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<noscript><p class="noscript">${T('shell.noscript')}</p></noscript>
<script type="application/json" id="boot">${scriptJson({ token, i18n: i18nBoot(STRINGS, l) })}</script>
<script>${i18nScript()}</script>
<script>${asset('board.js')}</script>
</body>
</html>
`;
}
