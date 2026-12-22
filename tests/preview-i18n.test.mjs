// Preview page interface languages: every string translated, every key used exists, the page
// carries the i18n boot + helper and sets <html lang> from the preference.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { STRINGS } = await import('../scripts/lib/preview/strings.mjs');
const { pageHtml } = await import('../scripts/lib/preview/page.mjs');

const here = path.dirname(fileURLToPath(import.meta.url));
const pageJs = fs.readFileSync(path.join(here, '..', 'scripts', 'lib', 'preview', 'assets', 'page.js'), 'utf8');

const base = (k) => k.replace(/_(one|other)$/, '');
const keySet = (table) => new Set(Object.keys(table).map(base));

test('every English key exists in fr, de and it (plural pairs count as one)', () => {
  const en = keySet(STRINGS.en);
  for (const lang of ['fr', 'de', 'it']) {
    const other = keySet(STRINGS[lang]);
    const missing = [...en].filter((k) => !other.has(k));
    const extra = [...other].filter((k) => !en.has(k));
    assert.deepEqual(missing, [], `${lang} is missing keys`);
    assert.deepEqual(extra, [], `${lang} has keys English does not`);
  }
});

test('plural forms come in _one/_other pairs and keep their placeholders', () => {
  for (const [lang, table] of Object.entries(STRINGS)) {
    for (const k of Object.keys(table)) {
      const m = k.match(/^(.*)_(one|other)$/);
      if (!m) continue;
      assert.ok(table[`${m[1]}_one`] != null && table[`${m[1]}_other`] != null, `${lang}: ${m[1]} needs _one and _other`);
    }
    for (const [k, v] of Object.entries(table)) {
      const want = (STRINGS.en[k] ?? '').match(/\{\w+\}/g) ?? [];
      const got = v.match(/\{\w+\}/g) ?? [];
      assert.deepEqual([...got].sort(), [...want].sort(), `${lang}.${k} placeholders`);
    }
  }
});

test('every t(…) key used in page.js exists in English', () => {
  const en = keySet(STRINGS.en);
  const used = new Set();
  for (const m of pageJs.matchAll(/\bt\(\s*'([\w.]+)'/g)) used.add(m[1]);
  for (const m of pageJs.matchAll(/\bt\(\s*([\w.]+) \? '([\w.]+)' : '([\w.]+)'/g)) { used.add(m[2]); used.add(m[3]); }
  // Keys chosen at run time (`kind.${…}`, tab.${…}): their prefixes must exist.
  for (const m of pageJs.matchAll(/(?:\bt|tOr)\(\s*`([\w.]+)\$\{/g)) {
    assert.ok([...en].some((k) => k.startsWith(m[1])), `no key starts with ${m[1]}`);
  }
  // Conditional keys like t(cvN ? (letterN ? 'kw.a' : 'kw.b') …)
  for (const m of pageJs.matchAll(/'((?:kw|doc|top|ch|req|ats|pop|toast|final|hint|int|tab|file|banner|common|section|shell|match|status|kind|source|target|ui)\.[\w.]+)'/g)) used.add(m[1]);
  assert.ok(used.size > 100, `found ${used.size} keys`);
  const missing = [...used].filter((k) => !en.has(k));
  assert.deepEqual(missing, [], 'keys used in page.js but not in strings.mjs');
});

test('page.js has no plural() helper or hard-coded English left in the obvious places', () => {
  assert.ok(!/\bplural\(/.test(pageJs));
  for (const s of ['Send changes', 'Approve without', 'Keyword overlay', 'Loading…', 'Could not', 'Add request', 'Round ${']) {
    assert.ok(!pageJs.includes(s), `page.js still contains "${s}"`);
  }
  assert.ok(pageJs.includes("dossierI18n(boot.i18n, { storageKey: 'dossier.lang' })"));
  assert.ok(pageJs.includes('I.switcher(h,'));
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(pageJs));
});

function bootOf(html) {
  const m = html.match(/<script type="application\/json" id="boot">([\s\S]*?)<\/script>/);
  return JSON.parse(m[1]);
}

test('pageHtml embeds the i18n boot and the helper, in both modes', () => {
  for (const mode of ['live', 'static']) {
    const html = pageHtml({ mode, data: mode === 'static' ? { title: 'X', docs: {} } : null, lang: 'fr' });
    const boot = bootOf(html);
    assert.equal(boot.i18n.lang, 'fr');
    assert.deepEqual(boot.i18n.langs, ['en', 'fr', 'de', 'it']);
    assert.equal(boot.i18n.strings.fr['top.approve'], 'Approuver');
    assert.ok(html.includes('function dossierI18n('), 'helper inlined');
    assert.ok(html.indexOf('function dossierI18n(') < html.lastIndexOf("dossierI18n(boot.i18n"), 'helper before page.js');
    assert.match(html, /<html lang="fr">/);
    assert.ok(html.includes('Aller au document'));
    assert.ok(html.includes('Cet aperçu nécessite JavaScript.'));
    assert.ok(!/<script[^>]+src=|<link[^>]+stylesheet|https?:\/\/(?!www\.w3\.org)/.test(html), 'no external requests');
  }
});

test('pageHtml takes <html lang> from preferences.yaml (ui_language), default en', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-i18n-'));
  fs.mkdirSync(path.join(ws, 'profile'));
  const old = process.env.DOSSIER_WORKSPACE;
  process.env.DOSSIER_WORKSPACE = ws;
  try {
    let html = pageHtml({ mode: 'live', token: 'x' });
    assert.match(html, /<html lang="en">/);
    assert.equal(bootOf(html).i18n.lang, null, 'no preference → the browser decides');
    fs.writeFileSync(path.join(ws, 'profile', 'preferences.yaml'), 'ui_language: de\n');
    html = pageHtml({ mode: 'live', token: 'x' });
    assert.match(html, /<html lang="de">/);
    assert.equal(bootOf(html).i18n.lang, 'de');
    assert.ok(html.includes('Zum Dokument springen'));
    fs.writeFileSync(path.join(ws, 'profile', 'preferences.yaml'), 'ui_language: it\n');
    assert.match(pageHtml({ mode: 'static', data: { title: 'X', docs: {} } }), /<html lang="it">/);
  } finally {
    if (old == null) delete process.env.DOSSIER_WORKSPACE; else process.env.DOSSIER_WORKSPACE = old;
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('the French table has no untranslated entries', () => {
  // Same in both languages on purpose: product names, abbreviations, loanwords French uses too.
  const allow = new Set(['CV', 'ATS', 'PDF', 'dossier', 'Claude', 'OK', 'Documents', 'Hackathons', 'Open source', 'terminal']);
  const same = Object.entries(STRINGS.fr)
    .filter(([k, v]) => STRINGS.en[k] != null && v === STRINGS.en[k] && !allow.has(v))
    .map(([k]) => k);
  assert.deepEqual(same, [], 'French values identical to English');
});

test('every inline script of the page parses (helper + page.js)', () => {
  const html = pageHtml({ mode: 'static', data: { title: 'X', docs: {} }, lang: 'en' });
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 2);
  // eslint-disable-next-line no-new-func
  for (const src of scripts) assert.doesNotThrow(() => new Function(src), 'inline script is valid JavaScript');
});
