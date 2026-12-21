// The job board page: one self-contained HTML document (inline CSS + JS, no external requests).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scriptJson } from '../preview/page.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const asset = (f) => fs.readFileSync(path.join(here, 'assets', f), 'utf8');
const tokens = () => fs.readFileSync(path.join(here, '..', 'ui', 'tokens.css'), 'utf8');

export function boardHtml({ token }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<link rel="icon" href="data:,">
<title>dossier job board</title>
<style>${tokens()}
${asset('board.css')}</style>
</head>
<body>
<a class="skip" href="#list">Skip to the roles</a>
<header class="appbar" id="appbar"><div class="brand">dossier</div></header>
<main class="shell">
  <div class="notice" id="notice" role="status" hidden></div>
  <section class="hero" id="hero" aria-label="Overview"></section>
  <section class="criteria" id="criteria" aria-label="What you're looking for"></section>
  <div class="bar">
    <div class="tabs" id="tabs" role="tablist" aria-label="Roles by fit"></div>
    <div class="tools" id="tools"></div>
  </div>
  <div class="split">
    <div class="list" id="list" role="listbox" aria-label="Roles" tabindex="-1"></div>
    <aside class="detail" id="detail" aria-label="Selected role" aria-live="polite"></aside>
  </div>
  <p class="keys" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>o</kbd> open posting</span><span><kbd>/</kbd> search</span></p>
</main>
<div class="bulk" id="bulk" hidden></div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<noscript><p class="noscript">This page needs JavaScript.</p></noscript>
<script type="application/json" id="boot">${scriptJson({ token })}</script>
<script>${asset('board.js')}</script>
</body>
</html>
`;
}
