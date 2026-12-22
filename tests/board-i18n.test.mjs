// Job board interface languages: complete tables, every key the page uses exists, the page
// boots with the user's language, and French really is French.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const { STRINGS } = await import('../scripts/lib/scout/strings.mjs');
const { boardHtml } = await import('../scripts/lib/scout/page.mjs');
const { i18nScript } = await import('../scripts/lib/ui/i18n.mjs');
const boardJs = fs.readFileSync(path.join(root, 'scripts', 'lib', 'scout', 'assets', 'board.js'), 'utf8');

const base = (k) => k.replace(/_(one|other)$/, '');
const baseKeys = (table) => new Set(Object.keys(table).map(base));

test('board strings: every English key exists in French, German and Italian (plural pairs count as one)', () => {
  const en = baseKeys(STRINGS.en);
  assert.ok(en.size > 250, `expected the full board vocabulary, got ${en.size} keys`);
  for (const lang of ['fr', 'de', 'it']) {
    const have = baseKeys(STRINGS[lang]);
    const missing = [...en].filter((k) => !have.has(k));
    assert.deepEqual(missing, [], `${lang} is missing keys`);
    const extra = [...have].filter((k) => !en.has(k));
    assert.deepEqual(extra, [], `${lang} has keys English doesn't`);
    assert.ok(STRINGS[lang]['ui.language'], `${lang} names the language switcher`);
  }
  // A plural pair in English is a pair everywhere it is split, and placeholders survive translation.
  for (const lang of ['fr', 'de', 'it']) {
    for (const [k, v] of Object.entries(STRINGS.en)) {
      const tr = STRINGS[lang][k] ?? STRINGS[lang][base(k)] ?? STRINGS[lang][`${base(k)}_other`];
      const vars = (s) => [...new Set([...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].filter((x) => x !== 'n').sort().join(',');
      assert.equal(vars(tr), vars(v), `${lang} ${k}: placeholders differ`);
    }
  }
});

test('board strings: every t() key board.js uses exists in English', () => {
  const used = new Set();
  for (const m of boardJs.matchAll(/\b(?:t|tk|rich)\(\s*'([a-zA-Z][\w.-]*)'/g)) used.add(m[1]);
  for (const m of boardJs.matchAll(/\bsentLive\(\s*'([\w.-]+)',\s*'([\w.-]+)'/g)) { used.add(m[1]); used.add(m[2]); }
  for (const m of boardJs.matchAll(/'((?:ghostShort|scam|removed|empty|ghost)\.[a-zA-Z]+)'/g)) used.add(m[1]);
  for (const m of boardJs.matchAll(/set\('[^']+', '([\w.]+)'\)/g)) used.add(m[1]);
  assert.ok(used.size > 150, `scan found ${used.size} keys`);
  const en = baseKeys(STRINGS.en);
  const missing = [...used].filter((k) => !en.has(k));
  assert.deepEqual(missing, [], 'keys used in board.js but not in the English table');
  // Keys built from server values: every value the server sends has a string.
  const families = {
    fit: ['strong', 'good', 'stretch', 'no'], fitShort: ['strong', 'good', 'stretch', 'no'], state: ['queued', 'working', 'review', 'done', 'failed'],
    step: ['queued', 'working', 'review', 'done'], tab: ['matches', 'stretch', 'no', 'wait', 'mine', 'all'],
    stage: ['drafted', 'applied', 'screen', 'interview', 'offer', 'rejected', 'ghosted', 'withdrawn'],
    mh: ['met', 'partial', 'missing', 'judgment'], sen: ['ok', 'stretch', 'too-senior', 'too-junior'], cl: ['required', 'requested', 'optional', 'not-mentioned'],
    level: ['low', 'medium', 'high'], 'warm.why': ['team', 'recruiting', 'leadership', 'other'], ref: ['queued', 'working', 'review', 'done', 'failed'],
    langName: ['German', 'French', 'Italian', 'English', 'Spanish', 'Dutch'],
  };
  for (const [fam, vals] of Object.entries(families)) for (const v of vals) assert.ok(en.has(`${fam}.${v}`), `${fam}.${v}`);
});

test('board page: embeds the i18n boot and helper, and sets <html lang> from the preference', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-i18n-'));
  fs.mkdirSync(path.join(ws, 'profile'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'profile', 'preferences.yaml'), 'ui_language: fr\n');
  const prev = process.env.DOSSIER_WORKSPACE;
  process.env.DOSSIER_WORKSPACE = ws;
  try {
    const html = boardHtml({ token: 'tok' });
    assert.match(html, /<html lang="fr">/);
    assert.match(html, /<title>dossier — offres d’emploi<\/title>/);
    assert.match(html, /Aller aux offres/);
    assert.match(html, /function dossierI18n\(/);
    assert.ok(html.indexOf('function dossierI18n(') < html.indexOf('const I = dossierI18n(boot.i18n'), 'the helper comes before board.js');
    const boot = JSON.parse(html.match(/<script type="application\/json" id="boot">([\s\S]*?)<\/script>/)[1]);
    assert.equal(boot.token, 'tok');
    assert.equal(boot.i18n.lang, 'fr');
    assert.deepEqual(boot.i18n.langs, ['en', 'fr', 'de', 'it']);
    assert.equal(boot.i18n.strings.fr['act.generate'], 'Générer CV + lettre de motivation');
    assert.equal(boot.i18n.strings.de['ui.language'], 'Sprache');
  } finally {
    if (prev === undefined) delete process.env.DOSSIER_WORKSPACE; else process.env.DOSSIER_WORKSPACE = prev;
  }
  // Explicit language and no preference.
  assert.match(boardHtml({ token: 't', lang: 'de' }), /<html lang="de">[\s\S]*Zu den Stellen springen/);
  const none = boardHtml({ token: 't', lang: null });
  assert.match(none, /<html lang="en">[\s\S]*Skip to the roles/);
  assert.equal(JSON.parse(none.match(/id="boot">([\s\S]*?)<\/script>/)[1]).i18n.lang, null, 'no preference: the browser decides');
  // Both scripts parse, and board.js keeps its security posture.
  assert.doesNotThrow(() => new vm.Script(`${i18nScript()}\n${boardJs}`));
  assert.doesNotMatch(boardJs, /\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write/);
  assert.doesNotMatch(boardJs, /https?:\/\/(?!www\.w3\.org\/2000\/svg)/, 'no external requests');
});

test('board strings: French is translated, not copied from English', () => {
  const ALLOW = new Set(['CV', 'A–Z', 'OK', 'PDF', 'ATS', 'dossier', 'Claude', 'LinkedIn']);
  const same = Object.entries(STRINGS.fr).filter(([k, v]) => STRINGS.en[k] === v && !ALLOW.has(v));
  assert.deepEqual(same.map(([k]) => k), [], 'French values identical to English');
  // The core actions read naturally, with "vous".
  assert.equal(STRINGS.fr['act.apply'], 'Postuler sur leur site');
  assert.equal(STRINGS.fr['act.applied'], 'J’ai postulé');
  assert.equal(STRINGS.fr['warm.ask'], 'Demander une recommandation');
  assert.match(STRINGS.fr['crit.none'], /\bvotre\b/);
  assert.match(STRINGS.de['crit.inputAria'], /\bSie\b/);
  assert.match(STRINGS.it['crit.inputAria'], /\bstai\b/);
});
