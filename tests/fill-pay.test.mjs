// Form fill that stops before Submit (fill plan / record) and pay: salary parsing, pay rights,
// the salary evidence pack, offers and negotiation facts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readYaml } from '../scripts/lib/util.mjs';
import { planFill, classifyLabel, findDocuments, recordSubmission, portalOf, assertFillable, matchOption } from '../scripts/lib/fill.mjs';
import { parseSalary, parseSalaries, payRightsCard, addEvidence, readEvidence, removeEvidence, toNumber } from '../scripts/lib/salary.mjs';
import { setOffer, annualize, compareOffers, parseRates, offerFacts, parseUserNumber } from '../scripts/lib/offers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const profile = () => readYaml(path.join(here, 'fixtures', 'workspace', 'profile', 'profile.yaml'));

function tmpWorkspace(prefsYaml = null) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-fillpay-'));
  fs.mkdirSync(path.join(ws, 'profile'), { recursive: true });
  fs.copyFileSync(path.join(here, 'fixtures', 'workspace', 'profile', 'profile.yaml'), path.join(ws, 'profile', 'profile.yaml'));
  if (prefsYaml) fs.writeFileSync(path.join(ws, 'profile', 'preferences.yaml'), prefsYaml);
  fs.mkdirSync(path.join(ws, 'applications'));
  return ws;
}

function addApp(ws, name, { job = null, files = {} } = {}) {
  const dir = path.join(ws, 'applications', name);
  fs.mkdirSync(dir, { recursive: true });
  if (job) fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify(job));
  for (const [f, v] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), typeof v === 'string' ? v : JSON.stringify(v));
  }
  return dir;
}

function cli(ws, ...args) {
  return spawnSync('node', [path.join(root, 'scripts', 'dossier.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, DOSSIER_WORKSPACE: ws } });
}

const byId = (plan) => Object.fromEntries(plan.fields.map((f) => [f.id, f]));

// ---------------------------------------------------------------------------------------
// fill

test('labels map in English, German, French and Italian', () => {
  const cases = {
    first_name: ['First name', 'Vorname', 'Prénom', 'Nome'],
    last_name: ['Last name', 'Nachname', 'Nom de famille', 'Cognome'],
    full_name: ['Full name', 'Vor- und Nachname', 'Nom complet', 'Nome e cognome'],
    email: ['Email', 'E-Mail-Adresse', 'Adresse e-mail', 'Indirizzo email'],
    phone: ['Phone', 'Telefonnummer', 'Téléphone', 'Numero di telefono'],
    resume: ['Resume/CV', 'Lebenslauf', 'CV', 'Curriculum vitae'],
    cover_letter: ['Cover letter', 'Anschreiben', 'Lettre de motivation', 'Lettera di presentazione'],
    notice_period: ['Notice period', 'Kündigungsfrist', 'Délai de préavis', 'Preavviso'],
    salary: ['Salary expectations', 'Gehaltsvorstellung', 'Prétentions salariales', 'RAL desiderata'],
    salary_history: ['Current salary', 'Aktuelles Gehalt', 'Salaire actuel', 'RAL attuale'],
    earliest_start: ['Earliest start date', 'Frühester Eintrittstermin', 'Disponibilité', 'Data di disponibilità'],
    work_authorization: ['Are you legally authorized to work in Switzerland?', 'Arbeitsbewilligung', 'Permis de travail', 'Permesso di lavoro'],
    eeo: ['Gender', 'Geschlecht', 'Veteran status', 'Disability status'],
  };
  for (const [key, labels] of Object.entries(cases)) {
    for (const l of labels) assert.equal(classifyLabel(l), key, `"${l}" → ${key}`);
  }
  assert.equal(classifyLabel('Current job title'), null, 'a job title is not a salutation');
});

test('fill plan: profile facts, files, knockout answers, EEO left alone, unknown work-auth asked, never a submit button', () => {
  const ws = tmpWorkspace();
  const app = addApp(ws, '2026-12-01_acme_ai-engineer', {
    job: { company: 'Acme AG', role: 'AI Engineer', location: { country: 'CH' } },
    files: {
      'Example_Alex_CV_AcmeAG.pdf': '%PDF-1.4 cv', 'Example_Alex_CoverLetter_AcmeAG.pdf': '%PDF-1.4 letter',
      'screening.json': { questions: [
        { id: 'q1', text: 'Why do you want to work at Acme?', kind: 'motivation', answer: 'Because of the claims-automation team.' },
        { id: 'q2', text: 'Expected hourly rate in USD?', kind: 'commitment', answer: null },
      ] },
    },
  });
  const prefs = { knockout: { notice_period: '3 months', salary: { by_country: { CH: "CHF 120'000" }, default: null }, relocation: 'yes', earliest_start: '2027-03-01' } };
  const fields = [
    { id: 'fn', label: 'Prénom', type: 'text', required: true },
    { id: 'ln', label: 'Nom', type: 'text', required: true },
    { id: 'em', label: 'E-Mail', type: 'email', required: true },
    { id: 'ph', label: 'Telefono', type: 'tel' },
    { id: 'li', label: 'LinkedIn Profile', type: 'url' },
    { id: 'cv', label: 'Lebenslauf', type: 'file', required: true },
    { id: 'cl', label: 'Lettre de motivation', type: 'file' },
    { id: 'np', label: 'Kündigungsfrist', type: 'select', options: ['1 Monat', '3 months', '6 months'] },
    { id: 'sal', label: 'Gehaltsvorstellung', type: 'text' },
    { id: 'st', label: 'Earliest start date', type: 'date' },
    { id: 'rel', label: 'Are you willing to relocate?', type: 'radio', options: ['Yes', 'No'] },
    { id: 'wa', label: 'Are you legally authorized to work in Switzerland?', type: 'radio', options: ['Yes', 'No'], required: true },
    { id: 'sp', label: 'Will you now or in the future require visa sponsorship?', type: 'select', options: ['Yes', 'No'] },
    { id: 'g', label: 'Gender', type: 'select', options: ['Male', 'Female', 'Decline to self-identify'] },
    { id: 'vet', label: 'Veteran status', type: 'radio', options: ['I am a veteran', 'I am not a veteran'], required: true },
    { id: 'priv', label: 'I agree to the privacy policy', type: 'checkbox', required: true },
    { id: 'why', label: 'Why do you want to work at Acme?', type: 'textarea', required: true },
    { id: 'rate', label: 'Expected hourly rate in USD?', type: 'text', required: true },
    { id: 'cur', label: 'Current salary', type: 'text' },
    { id: 'ctry', label: 'Country', type: 'select', options: ['Germany', 'Schweiz', 'France'] },
    { id: 'go', label: 'Submit application', type: 'submit' },
  ];
  const plan = planFill({ fields, profile: profile(), prefs, app, job: readYaml(path.join(app, 'job.json')), screening: JSON.parse(fs.readFileSync(path.join(app, 'screening.json'), 'utf8')), url: 'https://jobs.lever.co/acme/123/apply' });
  const f = byId(plan);
  assert.equal(plan.portal, 'lever');
  assert.deepEqual([f.fn.action, f.fn.value], ['fill', 'Alex']);
  assert.deepEqual([f.ln.action, f.ln.value], ['fill', 'Example'], 'a bare "Nom" next to a first-name field is the last name');
  assert.equal(f.em.value, 'alex@example.com');
  assert.equal(f.ph.value, '+41 79 000 00 00');
  assert.equal(f.li.value, 'https://www.linkedin.com/in/alex-example');
  assert.equal(f.cv.action, 'upload');
  assert.equal(path.basename(f.cv.value), 'Example_Alex_CV_AcmeAG.pdf');
  assert.equal(path.basename(f.cl.value), 'Example_Alex_CoverLetter_AcmeAG.pdf');
  assert.deepEqual([f.np.action, f.np.value], ['select', '3 months']);
  assert.deepEqual([f.sal.action, f.sal.value, f.sal.source], ['fill', "CHF 120'000", 'preferences.knockout.salary']);
  assert.equal(f.st.value, '2027-03-01');
  assert.deepEqual([f.rel.action, f.rel.value], ['select', 'Yes']);
  assert.equal(f.wa.action, 'ask', 'work authorization is never guessed from the profile for a yes/no');
  assert.equal(f.wa.hint, 'Swiss work permit B');
  assert.equal(f.sp.action, 'ask');
  assert.equal(f.g.action, 'leave');
  assert.equal(f.vet.action, 'leave', 'EEO is left alone even when marked required');
  assert.equal(f.priv.action, 'ask', 'consent is the user\'s');
  assert.deepEqual([f.why.action, f.why.source], ['fill', 'screening.json#q1']);
  assert.equal(f.rate.action, 'ask', 'a screening commitment without an answer is asked');
  assert.equal(f.cur.action, 'leave', 'salary history is never volunteered');
  assert.deepEqual([f.ctry.action, f.ctry.value], ['select', 'Schweiz']);
  assert.equal(f.go.action, 'leave');
  assert.ok(!plan.fields.some((x) => x.action === 'fill' && x.value == null));
  assert.deepEqual(plan.ask.map((a) => a.id).sort(), ['priv', 'rate', 'sp', 'wa']);
});

test('fill plan: missing knockout answers are asked only when required or yes/no', () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-fill-'));
  const plan = planFill({
    fields: [
      { id: 'a', label: 'Notice period', type: 'text', required: true },
      { id: 'b', label: 'Salary expectations', type: 'text' },
      { id: 'c', label: 'Are you open to relocation?', type: 'radio', options: ['Ja', 'Nein'] },
      { id: 'd', label: 'Lebenslauf', type: 'file', required: true },
    ],
    profile: profile(), prefs: {}, app, job: { location: { country: 'DE' } },
  });
  const f = byId(plan);
  assert.equal(f.a.action, 'ask');
  assert.equal(f.b.action, 'leave');
  assert.equal(f.c.action, 'ask');
  assert.equal(f.d.action, 'ask', 'no CV PDF in the folder');
  assert.equal(f.a.commitment, true);
});

test('findDocuments prefers finalized PDFs and falls back to the build', () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-docs-'));
  fs.mkdirSync(path.join(app, 'cv'));
  fs.writeFileSync(path.join(app, 'cv', 'resume.pdf'), 'x');
  let d = findDocuments(app);
  assert.equal(d.cv, path.join(app, 'cv', 'resume.pdf'));
  assert.equal(d.cv_finalized, false);
  assert.equal(d.letter, null);
  fs.writeFileSync(path.join(app, 'Example_Alex_CV_Acme.pdf'), 'x');
  d = findDocuments(app);
  assert.equal(path.basename(d.cv), 'Example_Alex_CV_Acme.pdf');
  assert.equal(d.cv_finalized, true);
});

test('portals: Greenhouse/Lever/Ashby/Workday recognised; LinkedIn and Indeed refused', () => {
  assert.equal(portalOf('https://boards.greenhouse.io/acme/jobs/1'), 'greenhouse');
  assert.equal(portalOf('https://jobs.ashbyhq.com/acme/1'), 'ashby');
  assert.equal(portalOf('https://acme.wd3.myworkdayjobs.com/en-US/careers/job/1'), 'workday');
  assert.throws(() => assertFillable('https://www.linkedin.com/jobs/view/123'), /LinkedIn/);
  assert.throws(() => assertFillable('https://ch.indeed.com/viewjob?jk=1'), /Indeed/);
  assert.equal(matchOption(['Oui', 'Non'], 'yes'), 'Oui');
});

test('fill record writes the submission copy with uploads, screenshot and mismatches; stage unchanged', () => {
  const ws = tmpWorkspace("knockout:\n  notice_period: 3 months\n");
  const app = addApp(ws, '2026-12-01_acme_ai-engineer', { job: { company: 'Acme AG', role: 'AI Engineer', location: { country: 'CH' } }, files: { 'Example_Alex_CV_AcmeAG.pdf': '%PDF cv' } });
  const fieldsFile = path.join(ws, 'fields.json');
  fs.writeFileSync(fieldsFile, JSON.stringify([
    { id: 'fn', label: 'First name', type: 'text', required: true },
    { id: 'np', label: 'Notice period', type: 'text' },
    { id: 'cv', label: 'Resume', type: 'file' },
  ]));
  let r = cli(ws, 'fill', 'plan', app, '--fields', fieldsFile, '--url', 'https://boards.greenhouse.io/acme/jobs/1');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(app, 'submission', 'plan.json')));
  const filled = path.join(ws, 'filled.json');
  fs.writeFileSync(filled, JSON.stringify({ url: 'https://boards.greenhouse.io/acme/jobs/1', fields: [
    { id: 'fn', label: 'First name', value: 'Alex' },
    { id: 'np', label: 'Notice period', value: '1 month' },
    { id: 'cv', label: 'Resume', value: 'Example_Alex_CV_AcmeAG.pdf' },
  ] }));
  const shot = path.join(ws, 'shot.png');
  fs.writeFileSync(shot, 'PNG');
  r = cli(ws, 'fill', 'record', app, '--file', filled, '--screenshot', shot);
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  assert.equal(o.mismatches.length, 1);
  assert.equal(o.mismatches[0].id, 'np');
  const saved = JSON.parse(fs.readFileSync(path.join(app, 'submission', 'fields.json'), 'utf8'));
  assert.equal(saved.url, 'https://boards.greenhouse.io/acme/jobs/1');
  assert.equal(saved.portal, 'greenhouse');
  assert.equal(saved.fields.length, 3);
  assert.equal(saved.uploads[0].file, 'Example_Alex_CV_AcmeAG.pdf');
  assert.match(saved.uploads[0].sha256, /^[0-9a-f]{64}$/);
  assert.ok(fs.existsSync(path.join(app, 'submission', 'screenshot.png')));
  assert.ok(saved.recorded_at);
  assert.equal(fs.existsSync(path.join(app, 'status.json')), false, 'recording never changes the stage');
  // A second record keeps the first one.
  recordSubmission(app, { filled: [{ id: 'fn', value: 'Alex' }] });
  const hist = fs.readdirSync(path.join(app, 'submission', 'history'));
  assert.equal(hist.length, 1);
  assert.ok(fs.existsSync(path.join(app, 'submission', 'history', hist[0], 'fields.json')));
});

// ---------------------------------------------------------------------------------------
// salary parsing

test('parseSalary: formats and languages', () => {
  const p = (t, o) => { const s = parseSalary(t, o); return s && { min: s.min, max: s.max, currency: s.currency, period: s.period, months: s.months }; };
  assert.deepEqual(p("Salary: CHF 120'000–140'000 per year, 13 Monatslöhne"), { min: 120000, max: 140000, currency: 'CHF', period: 'year', months: 13 });
  assert.deepEqual(p('120.000 € - 140.000 € brutto/Jahr'), { min: 120000, max: 140000, currency: 'EUR', period: 'year', months: undefined });
  assert.deepEqual(p('€60k–75k'), { min: 60000, max: 75000, currency: 'EUR', period: null, months: undefined });
  assert.deepEqual(p('$150,000 - $180,000 per year'), { min: 150000, max: 180000, currency: 'USD', period: 'year', months: undefined });
  assert.deepEqual(p('Gehalt: bis zu 90 000 EUR jährlich'), { min: null, max: 90000, currency: 'EUR', period: 'year', months: undefined });
  assert.deepEqual(p("Lohn ab CHF 80'000"), { min: 80000, max: null, currency: 'CHF', period: null, months: undefined });
  assert.deepEqual(p('RAL: da 30.000 a 35.000, 14 mensilità'), { min: 30000, max: 35000, currency: 'EUR', period: 'year', months: 14 });
  assert.deepEqual(p('Rémunération : 55 000 € à 65 000 € brut annuel, 13e mois'), { min: 55000, max: 65000, currency: 'EUR', period: 'year', months: 13 });
  assert.deepEqual(p("CHF 8'500 per month, 13th month salary"), { min: 8500, max: 8500, currency: 'CHF', period: 'month', months: 13 });
  assert.deepEqual(p('$45.50/hour'), { min: 45.5, max: 45.5, currency: 'USD', period: 'hour', months: undefined });
  assert.deepEqual(p('Stipendio 2.500 € al mese'), { min: 2500, max: 2500, currency: 'EUR', period: 'month', months: undefined });
  assert.deepEqual(p("CHF 120'000 p.a., paid in 13 monthly instalments"), { min: 120000, max: 120000, currency: 'CHF', period: 'year', months: 13 });
  assert.equal(parseSalary('kr 45 000 per month', { country: 'SE' }).currency, 'SEK');
  assert.equal(parseSalary('5+ years of experience, 40 hours per week, salary competitive, founded 2019'), null);
  assert.equal(parseSalaries('Team of 1,200 people. Salary CHF 100k–120k. Bonus up to CHF 10k.').length, 2);
  assert.equal(toNumber('1.234,56'), 1234.56);
});

test('parseSalary: company money, perks and head counts are never the job\'s pay', () => {
  for (const t of [
    'We raised $50M in Series B',
    'raised $50M in Series B',
    'Acme has a revenue of CHF 1.2 billion.',
    'Our teams manage over €500 billion in assets.',
    'We offer $5,000 relocation support.',
    'Salary: competitive. … 5,000 staff',
    'Salary: competitive. Join 5,000 Mitarbeitende, 800 collaborateurs and 300 dipendenti.',
    'Equity: up to $1M in stock options.',
    'up to $1M',
    'Umsatz von 2,5 Mrd. EUR, Gehalt nach Vereinbarung',
    'Annual learning budget of €2,000 and a $1,500 stipend.',
    'Series A funding of $12,000,000 led by Example Ventures.',
    'We pay well. Salary €3 per year.',
    'Hourly rate: $5,000/hour',
  ]) assert.deepEqual(parseSalaries(t), [], t);
  // A currency alone is not enough in a posting: the figure needs a pay word near it.
  assert.equal(parseSalary('Founded in Zurich. We have CHF 120,000 in grants and an office dog.\nApply now.'), null);
  // …but the salary next to those figures is still found.
  const s = parseSalary('We raised $50M. Base salary $150,000 - $180,000 per year plus a $20,000 signing bonus and equity.');
  assert.deepEqual([s.min, s.max, s.currency, s.period], [150000, 180000, 'USD', 'year']);
  assert.deepEqual(parseSalaries('Salary: $150k base + $20k sign-on bonus').map((x) => x.min), [150000]);
  assert.deepEqual(parseSalaries('Annual learning budget of €2,000. Salary range: €70,000–€85,000.').map((x) => [x.min, x.max]), [[70000, 85000]]);
  const prev = parseSalary("Compensation\nCHF 120'000 - 140'000");
  assert.deepEqual([prev.min, prev.max], [120000, 140000], 'a pay word on the line before counts');
});

test('parseSalaries stays fast on adversarial input', () => {
  for (const t of ['€1 '.repeat(17000), `Salary ${'€1000 '.repeat(9000)}`, 'Gehalt 13 Monatslöhne €1\n'.repeat(2000)]) {
    assert.ok(t.length >= 50000);
    const t0 = performance.now();
    parseSalaries(t);
    const ms = performance.now() - t0;
    assert.ok(ms < 300, `${Math.round(ms)} ms for ${t.length} characters`);
  }
});

// ---------------------------------------------------------------------------------------
// pay rights

test('pay rights cards: CH none, DE pending, IT in force with the history ban; templates per language; not legal advice', () => {
  const ch = payRightsCard('CH', { lang: 'de', posting: null, role: 'AI Engineer' });
  assert.equal(ch.status, 'none');
  assert.equal(ch.salary_history.asking_banned, false);
  assert.match(ch.template.text, /Gehaltsrahmen/);
  assert.match(ch.template.text, /Grüsse/, 'Swiss German spelling');
  assert.match(ch.template.text, /die Stelle als AI Engineer/);
  assert.match(ch.disclaimer, /Not legal advice/);
  assert.ok(ch.posting.note);

  const de = payRightsCard('DE', {});
  assert.equal(de.status, 'pending');
  assert.equal(de.eu, true);
  assert.equal(de.template.lang, 'de');
  assert.ok(de.uncertain.length > 0);
  assert.ok(de.eu_directive.article_5.includes('pay history'));

  const it = payRightsCard('IT', { lang: 'it' });
  assert.equal(it.status, 'in_force');
  assert.equal(it.salary_history.asking_banned, true);
  assert.match(it.applies.join(' '), /96\/2026/);
  assert.match(it.template.text, /RAL/);
  assert.ok(it.sources.length > 0);

  const fr = payRightsCard('FR', { lang: 'fr', role: 'Data Scientist' });
  assert.match(fr.template.text, /le poste de Data Scientist/);
  assert.equal(payRightsCard('GB', {}).country, 'UK');
  assert.equal(payRightsCard('US', { state: 'ca' }).state.code, 'CA');
  assert.throws(() => payRightsCard('ZZ', {}), /no pay-rights data/);
});

test('pay rights CLI works from an application folder and reads the posting salary', () => {
  const ws = tmpWorkspace();
  const app = addApp(ws, '2026-12-01_beta_ml', { job: { company: 'Beta AI', role: 'ML Engineer', location: { country: 'IT' }, posting_language: 'it' }, files: { 'job.md': 'Offriamo RAL 40.000 - 48.000 €, 14 mensilità.' } });
  const r = cli(ws, 'pay', 'rights', app);
  assert.equal(r.status, 0, r.stderr);
  const card = JSON.parse(r.stdout);
  assert.equal(card.country, 'IT');
  assert.equal(card.template.lang, 'it');
  assert.equal(card.posting.salary.min, 40000);
  assert.equal(card.posting.salary.months, 14);
  const t = cli(ws, 'pay', 'rights', 'CH', '--text');
  assert.match(t.stdout, /Not legal advice/);
});

// ---------------------------------------------------------------------------------------
// evidence pack

test('evidence entries are refused without a source or a date, and kept with both', () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-ev-'));
  assert.throws(() => addEvidence(app, { figure: "CHF 110'000", date: '2026-11-01' }), /--source/);
  assert.throws(() => addEvidence(app, { figure: "CHF 110'000", source: 'https://example.org/salaries' }), /--date/);
  assert.throws(() => addEvidence(app, { figure: "CHF 110'000", source: 'https://example.org', date: '2026-13-01' }), /real date/);
  assert.throws(() => addEvidence(app, { figure: 'competitive', source: 'https://example.org', date: '2026-11-01' }), /number/);
  assert.throws(() => addEvidence(app, { figure: 'CHF 1', source: 'x', date: '2999-01-01', now: '2026-12-21' }), /future/);
  const e = addEvidence(app, { figure: "CHF 110'000–125'000 per year", source: 'https://example.org/salaries', date: '2026-11-01', kind: 'benchmark', now: '2026-12-21' });
  assert.equal(e.id, 'e1');
  assert.equal(e.parsed.min, 110000);
  assert.equal(e.source_kind, 'url');
  addEvidence(app, { figure: 'EUR 95k', source: 'recruiter call', date: '2026-12-02', now: '2026-12-21' });
  assert.equal(readEvidence(app).evidence.length, 2);
  removeEvidence(app, 'e1');
  assert.deepEqual(readEvidence(app).evidence.map((x) => x.id), ['e2']);
  assert.throws(() => removeEvidence(app, 'e9'), /no evidence entry/);

  const ws = tmpWorkspace();
  const a2 = addApp(ws, '2026-12-01_acme_ai', { job: { company: 'Acme AG' } });
  const r = cli(ws, 'pay', 'evidence', a2, 'add', '--figure', "CHF 120'000", '--date', '2026-12-01');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--source/);
});

// ---------------------------------------------------------------------------------------
// offers

test('offer compare: 13 months, employer pension, bonus, user-given rates; grouped without rates', () => {
  const ws = tmpWorkspace("knockout:\n  salary: { by_country: { CH: \"CHF 125'000\" } }\n");
  const acme = addApp(ws, '2026-11-01_acme_ai', { job: { company: 'Acme AG', role: 'AI Engineer', location: { country: 'CH' } } });
  const beta = addApp(ws, '2026-11-02_beta_ml', { job: { company: 'Beta AI', role: 'ML Engineer', location: { country: 'DE' } }, files: { 'job.md': 'Gehalt: 80.000 € – 95.000 € brutto/Jahr' } });
  const o1 = setOffer(acme, { base: 9000, currency: 'chf', period: 'month', months: 13, pension_employer_pct: 10, bonus_pct: 10, vacation_days: 25, notice_months: 3, deadline: '2027-01-10' }, { now: '2026-12-20' });
  const a1 = annualize(o1);
  assert.equal(a1.base_annual, 117000);
  assert.equal(a1.bonus, 11700);
  assert.equal(a1.pension_employer, 11700);
  assert.equal(a1.total_cash, 128700);
  assert.equal(a1.total_with_pension, 140400);
  setOffer(beta, { base: 90000, currency: 'EUR', period: 'year', bonus: 5000, vacation_days: 30 }, { now: '2026-12-20' });

  // Without rates: grouped by currency, never summed across.
  let r = cli(ws, 'offer', 'compare');
  assert.equal(r.status, 0, r.stderr);
  let c = JSON.parse(r.stdout);
  assert.equal(c.groups.length, 2);
  assert.match(c.notes[0], /not compared across currencies/);

  // With the user's rate.
  r = cli(ws, 'offer', 'compare', '--currency', 'CHF', '--rate', 'EUR=0.95');
  c = JSON.parse(r.stdout);
  assert.equal(c.groups.length, 1);
  const beta1 = c.groups[0].offers.find((x) => x.company === 'Beta AI');
  assert.equal(beta1.converted.total_cash, Math.round(95000 * 0.95));
  assert.equal(c.groups[0].offers[0].company, 'Acme AG');
  assert.equal(c.unconverted.length, 0);

  // A currency without a rate stays unconverted.
  const r2 = compareOffers([{ app: acme, company: 'Acme AG', offer: o1 }, { app: beta, company: 'Beta AI', offer: { base: 1, currency: 'USD', period: 'year' } }], { currency: 'CHF', rates: parseRates([], 'CHF') });
  assert.equal(r2.unconverted[0].currency, 'USD');
  assert.deepEqual(parseRates(['EUR=0.95,USD=0.8'], 'chf'), { EUR: 0.95, USD: 0.8, CHF: 1 });

  // Updating keeps the earlier version.
  const o2 = setOffer(acme, { base: 9500 }, { now: '2026-12-21' });
  assert.equal(o2.base, 9500);
  assert.equal(o2.revisions[0].base, 9000);
  assert.throws(() => setOffer(beta, { bonus: 1, bonus_pct: 2 }), /not both/);
  const empty = addApp(ws, '2026-11-03_gamma', {});
  assert.throws(() => setOffer(empty, { base: 1000 }), /--currency/);

  // Facts for the negotiation draft.
  const f = cli(ws, 'offer', 'facts', beta);
  assert.equal(f.status, 0, f.stderr);
  const facts = JSON.parse(f.stdout);
  assert.equal(facts.offer.base, 90000);
  assert.equal(facts.posting_salary.min, 80000);
  assert.equal(facts.other_offers.length, 1);
  assert.equal(facts.other_offers[0].company, 'Acme AG');
  assert.equal(facts.stored_expectation, null, 'the CH expectation does not apply to a DE job');
  assert.ok(facts.missing.some((m) => m.startsWith('salary evidence')));
  assert.equal(facts.pay_rights.country, 'DE');
  // Negotiation draft: every number must come from the facts or the user.
  let chk = cli(ws, 'offer', 'check', beta, '--text', 'Thank you for the offer of EUR 90.000. Given the posted range of 80k–95k, could we agree on 95,000?');
  assert.equal(chk.status, 0, chk.stdout + chk.stderr);
  chk = cli(ws, 'offer', 'check', beta, '--text', 'Could we agree on EUR 99,000 and 32 vacation days?');
  assert.equal(chk.status, 1);
  assert.equal(JSON.parse(chk.stdout).errors.length, 2);
  chk = cli(ws, 'offer', 'check', beta, '--text', 'Could we agree on EUR 99,000?', '--allow', '99000');
  assert.equal(chk.status, 0, chk.stdout);
  // --allow "95,100" is two numbers, not 95100.
  chk = cli(ws, 'offer', 'check', beta, '--text', 'Could we agree on EUR 95100?', '--allow', '95,100');
  assert.equal(chk.status, 1, chk.stdout);
  chk = cli(ws, 'offer', 'check', beta, '--text', 'Could we agree on 96 or 101?', '--allow', '96; 101');
  assert.equal(chk.status, 0, chk.stdout);
  const fa = offerFacts(acme, { workspace: ws, knockoutSalary: "CHF 125'000" });
  assert.equal(fa.deadline, '2027-01-10');
  assert.equal(fa.stored_expectation, "CHF 125'000");
  assert.ok(fa.rules.some((x) => /Never rank/.test(x)));
});

test('offer numbers are read the way the user wrote them; ambiguous ones are refused', () => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-offer-num-'));
  const o = setOffer(app, { base: '4.500', currency: 'EUR', period: 'month', months: '14', bonus_pct: '7,5' }, { now: '2026-12-20' });
  assert.equal(o.base, 4500);
  assert.equal(o.months, 14);
  assert.equal(o.bonus_pct, 7.5);
  assert.equal(annualize(o).base_annual, 63000);
  assert.equal(parseUserNumber('base', "4'500"), 4500);
  assert.equal(parseUserNumber('base', '120,000'), 120000);
  assert.equal(parseUserNumber('base', '1.234,56'), 1234.56);
  assert.equal(parseUserNumber('base', '120 000'), 120000);
  assert.equal(parseUserNumber('base', '120,000.50'), 120000.5);
  assert.equal(parseUserNumber('base', 9000), 9000);
  assert.throws(() => parseUserNumber('bonus_pct', '7.500'), /ambiguous — type 7\.5/);
  assert.throws(() => parseUserNumber('base', '1.234.56'), /must be a number.*type digits/);
  assert.throws(() => parseUserNumber('base', '1,23,456'), /must be a number/);
  assert.throws(() => parseUserNumber('base', 'lots'), /must be a number/);
  assert.throws(() => setOffer(app, { months: '1.300' }), /ambiguous/);
  assert.throws(() => setOffer(app, { bonus_pct: '750' }), /out of range/);
});
