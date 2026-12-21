// French, German and Italian support: letter labels, the Italian letter style and GDPR consent
// line, Italy's country rules, and the per-language writing lint.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { which } from '../scripts/lib/pdf.mjs';
import { label, consentText, CONSENT } from '../scripts/lib/i18n.mjs';
import { rulesFor } from '../scripts/lib/countries.mjs';
import { lintTexts, loadLintRules } from '../scripts/lib/lint.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const ws = path.join(here, 'fixtures', 'workspace');
const haveTools = ['tectonic', 'pdftotext', 'pdfinfo', 'pdffonts'].every((t) => which(t));
const opts = { skip: haveTools ? false : 'tectonic/poppler not installed', timeout: 600_000 };

test('letter labels exist in every resume language', () => {
  assert.deepEqual(['en', 'fr', 'de', 'it'].map((l) => label('subject', l)), ['Subject', 'Objet', 'Betreff', 'Oggetto']);
  assert.deepEqual(['en', 'fr', 'de', 'it'].map((l) => label('enclosures', l)), ['Enclosures', 'Annexes', 'Anlagen', 'Allegati']);
  assert.equal(label('coverLetter', 'it'), 'Lettera di presentazione');
  assert.equal(label('subject', 'es'), 'Subject', 'unknown languages fall back to English');
});

test('Italy has its own rules; the GDPR consent line follows the rule and can be overridden', () => {
  const it = rulesFor('IT');
  assert.equal(it.known, true);
  assert.equal(it.letter_style, 'it-formal');
  assert.equal(it.privacy_consent, 'expected');
  assert.equal(rulesFor('CH', 'CH-IT').privacy_consent, 'omit', 'Ticino: Swiss rules, no Italian consent line');
  assert.equal(rulesFor('FR').privacy_consent, 'omit');

  assert.equal(consentText(it, undefined, 'it'), CONSENT.it);
  assert.equal(consentText(it, undefined, 'en'), CONSENT.en);
  assert.equal(consentText(it, false, 'it'), null);
  assert.equal(consentText(rulesFor('DE'), 'Eigener Text.', 'de'), 'Eigener Text.');
  assert.equal(consentText(rulesFor('DE'), undefined, 'de'), null);
});

test('writing lint is language-aware', () => {
  const rules = loadLintRules(null);
  const hits = (text, lang, where = 'experience:acme.b1') =>
    lintTexts([{ where, text }], { rules, lang }).findings.map((f) => `${f.rule}:${f.text.toLowerCase()}`);

  // Italian "I" is an article, not a pronoun; English keeps its first-person check.
  assert.deepEqual(hits('I dati di 6 team sono stati migrati su Azure.', 'it').filter((h) => h.startsWith('first_person')), []);
  assert.ok(hits('I migrated data for 6 teams to Azure.', 'en').some((h) => h.startsWith('first_person')));
  assert.ok(hits('I migrated data for 6 teams to Azure.', null).some((h) => h.startsWith('first_person')), 'no lang: base rules as before');
  assert.ok(hits('Ho sviluppato una piattaforma per 6 team.', 'it').includes('first_person:ho'));
  assert.ok(hits('Ich entwickelte eine Plattform für 6 Teams.', 'de').includes('first_person:ich'));
  assert.ok(hits("J'ai conçu une plateforme pour 6 équipes.", 'fr').some((h) => h.startsWith('first_person')));

  // Clichés per language; technical phrases stay clean.
  assert.ok(hits('Profil force de proposition, conçu une plateforme pour 6 équipes.', 'fr').includes('banned_lexicon:force de proposition'));
  assert.ok(hits('Teamfähig und belastbar; Plattform für 6 Teams aufgebaut.', 'de').includes('banned_lexicon:teamfähig'));
  assert.ok(hits('Sviluppatore appassionato, piattaforma per 6 team.', 'it').includes('banned_lexicon:appassionato'));
  assert.deepEqual(hits('Optimisation par programmation dynamique sur 6 jeux de données.', 'fr').filter((h) => h.startsWith('banned')), []);
  assert.deepEqual(hits('Responsable de la plateforme pour 6 équipes.', 'it').filter((h) => h.startsWith('weak')), [], 'French weak phrase is not flagged in Italian');
  assert.ok(hits('Responsable de la plateforme pour 6 équipes.', 'fr').includes('weak_phrases:responsable de'));
  assert.ok(hits('Zuständig für die Plattform von 6 Teams.', 'de').includes('weak_phrases:zuständig für'));
  assert.deepEqual(hits('Responsible for the platform of 6 teams.', 'de').filter((h) => h.startsWith('weak')), [], 'English weak phrases only for en');
});

function cli(...args) {
  const r = spawnSync('node', [path.join(root, 'scripts', 'dossier.mjs'), ...args], {
    encoding: 'utf8', env: { ...process.env, DOSSIER_WORKSPACE: ws },
  });
  if (r.status !== 0) throw new Error(`dossier ${args.join(' ')} failed:\n${r.stderr}`);
  return JSON.parse(r.stdout);
}

function freshApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-lang-'));
  for (const f of fs.readdirSync(path.join(here, 'fixtures', 'app'))) fs.copyFileSync(path.join(here, 'fixtures', 'app', f), path.join(dir, f));
  return dir;
}

const pdfText = (pdf) => spawnSync('pdftotext', ['-layout', pdf, '-'], { encoding: 'utf8' }).stdout;

test('an Italian letter for Italy: it-formal layout, Italian labels and the consent line', opts, () => {
  const app = freshApp();
  const letter = {
    lang: 'it', country: 'IT', date: '2026-12-21', place: 'Milano',
    recipient: { company: 'Example Bank S.p.A.', contact: 'Dott.ssa Maria Rossi', postal_city: '20121 Milano' },
    subject: 'Candidatura per la posizione di AI Engineer (rif. 12345)',
    salutation: 'Gentile Dott.ssa Rossi,',
    paragraphs: [
      'Il vostro team sta costruendo una piattaforma interna di agenti, ed è il lavoro che svolgo oggi presso Acme Insurance, dove contribuisco a una piattaforma centralizzata di ingegneria agentica per l\'affidabilità, la valutazione e il riuso degli agenti in 6 team.',
      'Nel mio ruolo attuale sviluppo funzionalità full-stack con React e FastAPI e integro servizi di intelligenza artificiale nelle applicazioni interne. In precedenza, presso Beta AI, ho guidato l\'addestramento di modelli di riconoscimento delle emozioni basati su video con PyTorch.',
      'Resto a disposizione per un colloquio e vi ringrazio per l\'attenzione.',
    ],
    closing: 'Cordiali saluti',
    enclosures: ['CV'],
  };
  fs.writeFileSync(path.join(app, 'letter.json'), JSON.stringify(letter));
  const r = cli('letter', app);
  assert.equal(r.pass, true, JSON.stringify(r.errors));
  assert.equal(r.metrics.pages, 1);
  const tex = fs.readFileSync(path.join(app, 'letter', 'letter.tex'), 'utf8');
  assert.match(tex, /pdflang=\{it\}/);
  assert.match(tex, /Lettera di presentazione/);
  const pdf = fs.readdirSync(path.join(app, 'letter')).find((f) => f.endsWith('.pdf'));
  const text = pdfText(path.join(app, 'letter', pdf)).replace(/\s+/g, ' ');
  for (const s of ['Spett.le Example Bank S.p.A.', 'Alla c.a. Dott.ssa Maria Rossi', 'Milano, 21 dicembre 2026',
    'Oggetto: Candidatura per la posizione', 'Allegati: CV', 'Autorizzo il trattamento dei miei dati personali']) {
    assert.ok(text.includes(s), `letter text lacks "${s}"`);
  }
});

test('a German letter prints "Anlagen"; no consent line outside Italy', opts, () => {
  const app = freshApp();
  const p = path.join(app, 'letter.json');
  const l = JSON.parse(fs.readFileSync(p, 'utf8'));
  Object.assign(l, { lang: 'de', country: 'DE', region: null, style: 'dach-din5008' });
  fs.writeFileSync(p, JSON.stringify(l));
  cli('letter', app);
  const tex = fs.readFileSync(path.join(app, 'letter', 'letter.tex'), 'utf8');
  assert.match(tex, /Anlagen: CV/);
  assert.match(tex, /Motivationsschreiben/);
  assert.doesNotMatch(tex, /GDPR|DSGVO/);
});

test('a CV for Italy ends with the consent line in the CV language; selection.consent=false drops it', opts, () => {
  const app = freshApp();
  const sp = path.join(app, 'selection.json');
  const s = JSON.parse(fs.readFileSync(sp, 'utf8'));
  Object.assign(s, { country: 'IT', region: null });
  fs.writeFileSync(sp, JSON.stringify(s));
  cli('build', app);
  const extracted = fs.readFileSync(path.join(app, 'cv', 'extracted.txt'), 'utf8').replace(/\s+/g, ' ');
  assert.ok(extracted.includes('I authorise the processing of my personal data'), 'English consent line on an English CV');

  s.consent = false;
  fs.writeFileSync(sp, JSON.stringify(s));
  cli('build', app);
  assert.doesNotMatch(fs.readFileSync(path.join(app, 'cv', 'resume.tex'), 'utf8'), /GDPR/);
});
