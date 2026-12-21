// The preview page: one self-contained HTML document (inline CSS + JS, no external requests).
// Live mode talks to the server; static mode (`preview export`) embeds the whole state.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

export function pageHtml({ mode = 'live', token = null, data = null, title = 'dossier preview' } = {}) {
  const boot = { mode, token, data };
  return `<!doctype html>
<html lang="en">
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
<a class="skip" href="#doc-area">Skip to the document</a>
<header class="top" id="top"></header>
<div class="banner-slot" id="banner" role="status" aria-live="polite"></div>
<main class="layout">
  <section class="doc-col" aria-label="Document preview">
    <div class="doc-tabs" id="doc-tabs"></div>
    <div class="doc-area" id="doc-area" tabindex="-1"></div>
  </section>
  <aside class="panel" aria-label="Inspection panel">
    <div class="panel-tabs" role="tablist" id="panel-tabs" aria-label="Panels"></div>
    <div class="panel-body" id="panel-body"></div>
  </aside>
</main>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<noscript><p class="noscript">This preview needs JavaScript.</p></noscript>
<script type="application/json" id="boot">${scriptJson(boot)}</script>
<script>${asset('page.js')}</script>
</body>
</html>
`;
}
