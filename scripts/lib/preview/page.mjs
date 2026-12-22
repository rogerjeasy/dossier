// The preview page: one self-contained HTML document (inline CSS + JS, no external requests).
// Live mode talks to the server; static mode (`preview export`) embeds the whole state.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { i18nBoot, i18nScript, normLang, tServer, uiLanguage } from '../ui/i18n.mjs';
import { STRINGS } from './strings.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const asset = (f) => fs.readFileSync(path.join(here, 'assets', f), 'utf8');
const tokens = () => fs.readFileSync(path.join(here, '..', 'ui', 'tokens.css'), 'utf8');

/** JSON safe to place inside <script type="application/json">. */
export function scriptJson(v) {
  return JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * `lang`: the interface language (en|fr|de|it). Default: `ui_language` from preferences.yaml;
 * without one the page follows the browser. A switcher on the page overrides both.
 */
export function pageHtml({ mode = 'live', token = null, data = null, title = 'dossier preview', lang = uiLanguage() } = {}) {
  const pref = normLang(lang);
  const boot = { mode, token, data, i18n: i18nBoot(STRINGS, pref) };
  const tr = (k) => escapeHtml(tServer(STRINGS, pref, k));
  return `<!doctype html>
<html lang="${pref ?? 'en'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<link rel="icon" href="data:,">
<title>${escapeHtml(title)}</title>
<style>${tokens()}
${asset('page.css')}</style>
</head>
<body class="mode-${mode === 'static' ? 'static' : 'live'}">
<a class="skip" id="skip" href="#doc-area">${tr('shell.skip')}</a>
<header class="top" id="top"></header>
<div class="banner-slot" id="banner" role="status" aria-live="polite"></div>
<main class="layout">
  <section class="doc-col" id="doc-col" aria-label="${tr('shell.docPreview')}">
    <div class="doc-tabs" id="doc-tabs"></div>
    <div class="doc-area" id="doc-area" tabindex="-1"></div>
  </section>
  <aside class="panel" id="panel" aria-label="${tr('shell.panel')}">
    <div class="panel-tabs" role="tablist" id="panel-tabs" aria-label="${tr('shell.panels')}"></div>
    <div class="panel-body" id="panel-body"></div>
  </aside>
</main>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<noscript><p class="noscript">${tr('shell.noscript')}</p></noscript>
<script type="application/json" id="boot">${scriptJson(boot)}</script>
<script>${i18nScript()}</script>
<script>${asset('page.js')}</script>
</body>
</html>
`;
}
