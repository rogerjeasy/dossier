// PDF readability / ATS read-back (design §5, §4.8 private names, §6.3 parse score).
// Unit tests run everywhere; the end-to-end ones need tectonic + poppler.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { which } from '../scripts/lib/pdf.mjs';
import { readYaml, readJson } from '../scripts/lib/util.mjs';
import {
  runTogetherTitle, splitCompoundTitle, titleWithTeam, chooseHeaderEmail, isAcademicEmail,
  validateProfile, hackathonsAs, preference,
} from '../scripts/lib/profile.mjs';
import { isStandardHeading } from '../scripts/lib/i18n.mjs';
import { applyHackathonsAs, entryParts } from '../scripts/lib/render.mjs';
import {
  locateHeading, gluedTitles, atsReadBack, headingIssues, privateRepoLeaks, loadPrivateRepos, normText, timelineCheck,
} from '../scripts/lib/checks.mjs';
import { rulesFor } from '../scripts/lib/countries.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const fx = (...p) => path.join(here, 'fixtures', ...p);
const profile = () => readYaml(fx('workspace', 'profile', 'profile.yaml'));
const selection = () => readJson(fx('app', 'selection.json'));

// ---------------------------------------------------------------------------------------
// Title + team

test('run-together titles are detected; separated, qualified and levelled titles are not', () => {
  assert.deepEqual(runTogetherTitle('Working Student Full Stack Engineer Claims Automation & AI'),
    { title: 'Working Student Full Stack Engineer', team: 'Claims Automation & AI' });
  for (const ok of ['Machine Learning Engineer Intern', 'Senior Software Engineer II', 'Software Engineer at Google',
    'Full Stack Engineer (Working Student)', 'Research Assistant', 'Full Stack Engineer – Claims Automation & AI',
    'Teaching Assistant, Deep Learning']) {
    assert.equal(runTogetherTitle(ok), null, ok);
  }
});

test('compound titles split on separators (any language) or by the English role-noun rule', () => {
  assert.deepEqual(splitCompoundTitle('Full Stack Engineer – Claims Automation & AI'),
    { title: 'Full Stack Engineer', team: 'Claims Automation & AI', method: 'separator' });
  assert.equal(splitCompoundTitle('Ingénieur Full Stack (étudiant) – Automatisation des workflows & IA').team, 'Automatisation des workflows & IA');
  assert.equal(splitCompoundTitle('Working Student Full Stack Engineer Claims Automation & AI').method, 'guess');
  assert.equal(splitCompoundTitle('Full Stack Engineer (Working Student)'), null);
  assert.equal(splitCompoundTitle('Tech: Python | FastAPI'), null);
});

test('titleWithTeam prints "Title, Team" exactly once', () => {
  const team = 'Claims Automation & AI';
  assert.equal(titleWithTeam('Working Student Full Stack Engineer', team), 'Working Student Full Stack Engineer, Claims Automation & AI');
  assert.equal(titleWithTeam('Working Student Full Stack Engineer Claims Automation & AI', team), 'Working Student Full Stack Engineer, Claims Automation & AI');
  assert.equal(titleWithTeam('Full Stack Engineer – Claims Automation & AI', team), 'Full Stack Engineer, Claims Automation & AI');
  assert.equal(titleWithTeam('Engineer', ''), 'Engineer');
});

test('experience entries render "Title, Team" with the date on the title line', () => {
  const p = profile();
  const acme = p.experience[0];
  acme.team = { en: 'Claims Automation & AI' };
  const parts = entryParts('experience', { title: 'Full Stack Engineer – Claims Automation & AI' }, acme, rulesFor('CH'), 'en');
  assert.equal(parts.title, 'Full Stack Engineer, Claims Automation & AI');
  assert.equal(parts.subtitle, 'Acme Insurance');
  assert.equal(parts.date, '11.2025 – Present'); // CH: MM.YYYY
  const hack = entryParts('hackathons', {}, p.hackathons[0], rulesFor('CH'), 'en');
  assert.equal(hack.title, 'Ember: Migration Agent');
  assert.equal(hack.date, '05.2026');
  assert.match(hack.subtitle, /^2nd Place, Observability Track — Example Cloud Agent Hackathon \| Online$/);
});

test('profile schema: team and email_personal are validated; run-together titles warn', () => {
  const p = profile();
  p.experience[0].team = { en: 'Claims Automation & AI' };
  p.personal.email_personal = 'alex.private@example.org';
  assert.deepEqual(validateProfile(p).errors, []);
  p.experience[0].team = ['not', 'a', 'loc'];
  p.personal.email_personal = 'not-an-email';
  const r = validateProfile(p);
  assert.ok(r.errors.some((e) => e.includes('.team')));
  assert.ok(r.errors.some((e) => e.includes('email_personal')));
  const q = profile();
  q.experience[1].titles = { en: ['Machine Learning Engineer Computer Vision Lab'] };
  assert.ok(validateProfile(q).warnings.some((w) => w.includes('team: "Computer Vision Lab"')));
});

// ---------------------------------------------------------------------------------------
// Extracted-text read-back

const ENTRIES = [
  { ref: 'experience:a', section: 'experience', title: 'Full Stack Engineer, Claims Automation & AI', team: 'Claims Automation & AI', date: '11/2025 – Present', subtitle: 'Acme Insurance' },
  { ref: 'projects:narration', section: 'projects', title: 'Quarterly Report Narration Video', date: '11/2025 – 01/2026', subtitle: 'AI Video Automation' },
  { ref: 'projects:lantern', section: 'projects', title: 'LANTERN', date: '10/2026', subtitle: 'Offline trail maps for hikers' },
];

const GOOD = [
  'Experience',
  'Full Stack Engineer, Claims Automation & AI 11/2025 – Present',
  'Acme Insurance Zurich, Switzerland',
  '• Built things.',
  'Projects',
  'Quarterly Report Narration Video 11/2025 – 01/2026',
  'AI Video Automation',
  'Tech: FastAPI | Azure Cosmos DB',
  '• Deployed the platform on Azure Kubernetes Service.',
  'Alex Example – page 1\fAlex Example – page 2',
  'LANTERN 10/2026',
  'Offline trail maps for hikers for the archive',
].join('\n');

test('a clean extraction scores 100 with no issues in any extractor', () => {
  const r = atsReadBack({ layout: GOOD, raw: GOOD, plain: GOOD }, ENTRIES);
  assert.deepEqual(r.issues, []);
  assert.equal(r.parse_score, 100);
});

test('the four Databricks failures are errors with extractor and line number', () => {
  const bad = [
    'Experience',
    'Full Stack Engineer Claims Automation & AI 11/2025 – Present', // title + team run together
    'Acme Insurance Zurich, Switzerland',
    'Projects',
    'Quarterly Report Narration Video',
    'AI Video Automation',
    'Tech: FastAPI | Azure Cosmos DB 11/2025 – 01/2026', // date on the tech line
    '• Deployed the platform on Azure Kubernetes Service.\fLANTERN 10/2026', // glued over the page break
    'Offline trail maps for hikers for the archive',
  ].join('\n');
  const entries = ENTRIES.map((e) => (e.ref === 'experience:a' ? { ...e, title: 'Full Stack Engineer Claims Automation & AI' } : e));
  const r = atsReadBack({ layout: GOOD, raw: bad, plain: GOOD }, entries);
  const raw = r.issues.filter((i) => i.extractor === 'raw' && i.severity === 'error');
  const date = raw.find((i) => i.message.includes('projects:narration') && i.message.includes('not on the line with the title'));
  assert.ok(date, JSON.stringify(r.issues, null, 1));
  assert.equal(date.line, 7);
  assert.match(date.line_text, /Azure Cosmos DB 11\/2025/);
  const glue = raw.find((i) => i.message.startsWith('text glued to the entry title "LANTERN"'));
  assert.equal(glue.line, 8);
  assert.ok(raw.some((i) => i.message.includes('projects:lantern') && i.message.includes('does not start a line')));
  assert.ok(raw.some((i) => i.message.includes('run together')));
  assert.equal(r.issues.filter((i) => i.extractor === 'layout' && i.severity === 'error').length, 0);
  assert.ok(r.parse_score < 50, `parse_score ${r.parse_score}`);
});

test('run-together English title without a team field is an error', () => {
  const t = 'Working Student Full Stack Engineer Claims Automation & AI   11/2025 – Present\nAcme Insurance Group';
  const e = [{ ref: 'experience:zi', section: 'experience', title: 'Working Student Full Stack Engineer Claims Automation & AI', date: '11/2025 – Present', subtitle: 'Acme Insurance Group' }];
  const r = atsReadBack({ layout: t, raw: t, plain: t }, e, { lang: 'en' });
  const err = r.issues.find((i) => i.message.includes('team: "Claims Automation & AI"'));
  assert.equal(err.severity, 'error');
  assert.equal(err.line, 1);
  assert.equal(atsReadBack({ layout: t, raw: t, plain: t }, e, { lang: 'fr' }).issues.length, 0);
});

test('glued words (lost spaces) are caught in every extractor, URLs are not', () => {
  const t = 'Profile\nEngineerbuildingagenticsystemsandmodelmonitoringinPython. Built Prism\ngithub.com/alexexample/ember-the-migration-agent-for-deprecated-services';
  const r = atsReadBack({ layout: t, raw: t, plain: t }, []);
  assert.equal(r.issues.filter((i) => i.message.startsWith('glued words')).length, 3);
  assert.ok(r.issues.every((i) => i.line === 2));
});

test('locateHeading follows wrapped titles and requires a line start', () => {
  const lines = ['• bullet', 'Ember: The Migration Agent for', 'Deprecated Services 05/2026 – 06/2026', 'x'];
  assert.deepEqual(locateHeading(lines, 'Ember: The Migration Agent for Deprecated Services'), { start: 1, end: 2 });
  assert.equal(locateHeading(['see Ember: The Migration Agent'], 'Ember: The Migration Agent'), null);
  assert.equal(locateHeading(['LANTERNS 10/2026'], 'LANTERN'), null, 'whole-word only');
  assert.equal(normText('A–B  \fC'), 'a-b c');
});

test('gluedTitles treats a form feed as no whitespace', () => {
  assert.equal(gluedTitles('Service.\fLANTERN 10/2026', ['LANTERN']).length, 1);
  assert.equal(gluedTitles('Service.\n\fLANTERN 10/2026', ['LANTERN']).length, 0);
  assert.equal(gluedTitles('Built Prism with Python', ['Prism']).length, 0);
});

// ---------------------------------------------------------------------------------------
// Headings, hackathons_as, email

test('standard headings per language; Hackathons warns with the trade-off', () => {
  assert.ok(isStandardHeading('Experience', 'en'));
  assert.ok(isStandardHeading('expérience professionnelle', 'fr'));
  assert.ok(isStandardHeading('Berufserfahrung', 'de'));
  assert.ok(!isStandardHeading('Hackathons', 'en'));
  const w = headingIssues(selection(), 'en', 'Profile\nExperience\nHackathons\n');
  const hack = w.find((i) => i.message.includes('"Hackathons"'));
  assert.equal(hack.severity, 'warning');
  assert.equal(hack.line, 3);
  assert.match(hack.message, /years of experience/);
  assert.match(hack.message, /hackathons_as: projects/);
});

test('hackathons_as moves hackathon entries under a standard heading', () => {
  const s = selection();
  assert.equal(applyHackathonsAs(s, 'section'), s);
  const p = applyHackathonsAs(s, 'projects');
  assert.ok(!p.sections.some((x) => x.key === 'hackathons'));
  assert.deepEqual(p.sections.find((x) => x.key === 'projects').entries.map((e) => e.ref), ['projects:helper', 'hackathons:ember']);
  assert.equal(s.sections.find((x) => x.key === 'projects').entries.length, 1, 'input untouched');
  const e = applyHackathonsAs({ ...s, sections: s.sections.filter((x) => x.key !== 'experience') }, 'experience');
  assert.equal(e.sections.find((x) => x.key === 'experience').entries[0].ref, 'hackathons:ember');
  assert.equal(hackathonsAs({ by_country: { CH: { hackathons_as: 'projects' } }, hackathons_as: 'experience' }, 'CH'), 'projects');
  assert.equal(hackathonsAs({ hackathons_as: 'experience' }, 'US'), 'experience');
  assert.equal(hackathonsAs({ hackathons_as: 'bogus' }), 'section');
  assert.equal(hackathonsAs({}, 'CH', 'projects'), 'projects');
  assert.equal(preference({ defaults: { email_choice: 'primary' } }, 'email_choice', 'CH'), 'primary');
});

test('student email near graduation: personal address when stored, else a warning', () => {
  assert.ok(isAcademicEmail('sam.sample@stud.example-uni.ch'));
  assert.ok(isAcademicEmail('a@mit.edu') && isAcademicEmail('a@ox.ac.uk') && isAcademicEmail('a@student.ethz.ch'));
  assert.ok(!isAcademicEmail('a@gmail.com') && !isAcademicEmail('a@study.com'));
  const today = new Date('2026-11-10');
  const p = profile();
  p.personal.email = 'alex@stud.example-uni.ch';
  const warn = chooseHeaderEmail(p, { today });
  assert.equal(warn.email, 'alex@stud.example-uni.ch');
  assert.match(warn.warning, /education:msc-ds ends 2027-02/);
  p.personal.email_personal = 'alex@example.com';
  const sw = chooseHeaderEmail(p, { today });
  assert.equal(sw.email, 'alex@example.com');
  assert.equal(sw.switched, true);
  assert.equal(chooseHeaderEmail(p, { today, prefs: { email_choice: 'primary' } }).email, 'alex@stud.example-uni.ch');
  // Far from graduation and the posting starts before it: keep the student address.
  const early = chooseHeaderEmail(p, { today: new Date('2025-01-10'), job: { start_date: '2025-03' } });
  assert.equal(early.email, 'alex@stud.example-uni.ch');
  assert.equal(early.warning, null);
  // The posting starts after graduation: switch even though graduation is > 9 months away.
  assert.equal(chooseHeaderEmail(p, { today: new Date('2025-01-10'), job: { start_date: '2027-06' } }).email, 'alex@example.com');
  // An older, finished degree does not count as "ending soon" — only the latest degree does.
  p.education = [...(p.education ?? []), { id: 'old-msc', status: 'confirmed', start: '2019-08', end: '2020-06' }];
  assert.equal(chooseHeaderEmail(p, { today: new Date('2025-01-10') }).email, 'alex@stud.example-uni.ch');
});

test('timeline: an award or teaching entry already on the CV covers its months', () => {
  const prof = {
    experience: [{ id: 'job-a', status: 'confirmed', start: '2018-01', end: '2020-06' },
                 { id: 'job-b', status: 'confirmed', start: '2021-09', end: '2024-08' }],
    awards: [{ id: 'grant', status: 'confirmed', start: '2020-07', end: '2021-08' }],
  };
  const sel = (withAward) => ({ sections: [
    { key: 'experience', entries: [{ ref: 'experience:job-b' }, { ref: 'experience:job-a' }] },
    ...(withAward ? [{ key: 'awards', entries: [{ ref: 'awards:grant' }] }] : []),
  ] });
  const run = (s) => { const errors = [], warnings = []; timelineCheck(s, prof, { timeline: 'complete' }, errors, warnings); return { errors, warnings }; };
  assert.match(run(sel(false)).errors.join(' '), /awards:grant/);
  assert.deepEqual(run(sel(true)), { errors: [], warnings: [] });
  // The user explicitly removed the award: the gap is a warning, not a demand to put it back.
  const errors = [], warnings = [];
  timelineCheck(sel(false), prof, { timeline: 'complete' }, errors, warnings, { omit_entries: ['awards:grant'] });
  assert.deepEqual(errors, []);
  assert.match(warnings.join(' '), /no profile entry covering it/);
});

// ---------------------------------------------------------------------------------------
// Private repositories

const REPOS = [
  { name: 'helper-plugin', full_name: 'alexexample/helper-plugin', private: true, url: 'https://github.com/alexexample/helper-plugin' },
  { name: 'moonbeam', full_name: 'alexexample/moonbeam', private: true },
  { name: 'server', full_name: 'team/server', private: true },
  { name: 'acme-voice-agent', full_name: 'alexexample/acme-voice-agent', private: true },
  { name: 'Ember', full_name: 'alexexample/ember', private: true },
];

test('private repo URLs, full names and unconfirmed names are leaks; ordinary words are not', () => {
  const kinds = (t) => privateRepoLeaks(t, REPOS, profile()).map((h) => `${h.kind}:${h.term}`);
  assert.deepEqual(kinds('Link: github.com/alexexample/helper-plugin'), ['url:github.com/alexexample/helper-plugin']);
  assert.deepEqual(kinds('Repo alexexample/moonbeam'), ['full_name:alexexample/moonbeam']);
  assert.deepEqual(kinds('Built Moonbeam, a tool.'), ['name:moonbeam']);
  assert.deepEqual(kinds('Built MOONBEAM.'), ['name:moonbeam']);
  assert.deepEqual(kinds('the moonbeam of launch'), [], 'lower-case word inside a sentence');
  assert.deepEqual(kinds('DataHub (OSS, MCP Server, Actions Framework)'), [], 'part of a multi-word term');
  assert.deepEqual(kinds('Shipped the acme-voice-agent demo'), ['name:acme-voice-agent']);
  assert.deepEqual(kinds('Ember: Migration Agent'), [], 'name of a confirmed profile entry');
  assert.deepEqual(kinds('github.com/alexexample/\nhelper-plugin'), ['url:github.com/alexexample/helper-plugin'], 'wrapped URL');
});

test('repos.json: missing file or fields are skipped silently', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-ws-'));
  assert.deepEqual(loadPrivateRepos(ws), []);
  fs.mkdirSync(path.join(ws, 'github'));
  fs.writeFileSync(path.join(ws, 'github', 'repos.json'), JSON.stringify({ repos: [{ name: 'a' }, { name: 'b', private: false }] }));
  assert.deepEqual(loadPrivateRepos(ws), []);
  fs.writeFileSync(path.join(ws, 'github', 'repos.json'), JSON.stringify({ repos: [{ name: 'c', full_name: 'u/c', private: true }] }));
  assert.deepEqual(loadPrivateRepos(ws), [{ name: 'c', full_name: 'u/c', url: null }]);
  fs.writeFileSync(path.join(ws, 'github', 'repos.json'), '{not json');
  assert.deepEqual(loadPrivateRepos(ws), []);
});

// ---------------------------------------------------------------------------------------
// End to end: render → tectonic → three extractors → check.json

const haveTools = ['tectonic', 'pdftotext', 'pdfinfo', 'pdffonts'].every((t) => which(t));
const e2e = { skip: haveTools ? false : 'tectonic/poppler not installed', timeout: 600_000 };

function workspaceCopy(mutateProfile, extra = {}) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-ws-'));
  fs.cpSync(fx('workspace'), ws, { recursive: true });
  if (mutateProfile) {
    const p = path.join(ws, 'profile', 'profile.yaml');
    let src = fs.readFileSync(p, 'utf8');
    src = mutateProfile(src);
    fs.writeFileSync(p, src);
  }
  if (extra.preferences) fs.writeFileSync(path.join(ws, 'profile', 'preferences.yaml'), extra.preferences);
  if (extra.repos) {
    fs.mkdirSync(path.join(ws, 'github'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'github', 'repos.json'), JSON.stringify({ version: 2, repos: extra.repos }));
  }
  return ws;
}

function appCopy(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-app-'));
  for (const f of fs.readdirSync(fx('app'))) fs.copyFileSync(fx('app', f), path.join(dir, f));
  const p = path.join(dir, 'selection.json');
  const s = JSON.parse(fs.readFileSync(p, 'utf8'));
  s.sections.find((x) => x.key === 'references').break_before = true; // two pages, clean
  if (mutate) mutate(s);
  fs.writeFileSync(p, JSON.stringify(s));
  return dir;
}

function build(app, ws) {
  const r = spawnSync('node', [path.join(root, 'scripts', 'dossier.mjs'), 'build', app], {
    encoding: 'utf8', env: { ...process.env, DOSSIER_WORKSPACE: ws },
  });
  if (r.status !== 0) throw new Error(r.stderr);
  return readJson(path.join(app, 'check.json'));
}

test('build writes three extractions, ats issues and a parse score; dates sit on title lines', e2e, () => {
  const ws = workspaceCopy((src) => src.replace('    titles:\n      en: [Full Stack Engineer (Working Student)', '    team: { en: Claims Automation & AI }\n    titles:\n      en: [Full Stack Engineer (Working Student)'));
  const app = appCopy();
  const c = build(app, ws);
  assert.deepEqual(c.errors, [], JSON.stringify(c.errors));
  assert.deepEqual(c.ats.extractors, { layout: 'cv/extracted.txt', raw: 'cv/extracted.raw.txt', plain: 'cv/extracted.plain.txt' });
  for (const f of Object.values(c.ats.extractors)) assert.ok(fs.statSync(path.join(app, f)).size > 500, f);
  assert.equal(c.ats.parse_score, 100);
  assert.ok(c.ats.issues.every((i) => i.severity === 'warning'));
  assert.ok(c.ats.issues.some((i) => i.message.includes('"Hackathons"') && i.line > 0 && i.line_text === 'Hackathons'));
  for (const k of ['pass', 'errors', 'warnings', 'metrics', 'coverage', 'xyz', 'rewrites', 'pdf']) assert.ok(k in c, k);
  for (const ex of ['raw', 'layout']) {
    const t = fs.readFileSync(path.join(app, c.ats.extractors[ex]), 'utf8');
    assert.match(t, /Full Stack Engineer, Claims Automation & AI\s+11[./]2025 – Present\n/, ex);
    assert.match(t, /\nhelper-plugin\s+08[./]2026 – Present\n/, ex);
    assert.match(t, /\nEmber: Migration Agent\s+05[./]2026\n/, ex);
    assert.doesNotMatch(t, /GitHub Actions\s+08[./]2026/, ex); // never on the tech line
  }
  // Page break: footers take the join, so the next title starts its own line even in -raw.
  const raw = fs.readFileSync(path.join(app, 'cv', 'extracted.raw.txt'), 'utf8');
  assert.match(raw, /Alex Example – page 1\fAlex Example – page 2\nReferences\n/);
});

test('build flags a run-together title and a private repo URL as errors', e2e, () => {
  const ws = workspaceCopy(
    (src) => src.replace('[Full Stack Engineer (Working Student), ', '[Full Stack Engineer Claims Automation & AI, Full Stack Engineer (Working Student), '),
    { repos: [{ name: 'helper-plugin', full_name: 'alexexample/helper-plugin', private: true, url: 'https://github.com/alexexample/helper-plugin' }] },
  );
  const app = appCopy((s) => { s.sections[0].entries[0].title = 'Full Stack Engineer Claims Automation & AI'; });
  const c = build(app, ws);
  assert.equal(c.pass, false);
  assert.ok(c.errors.some((e) => /^ATS \(layout:\d+\): experience:acme: title .* run together/.test(e)), c.errors.join('\n'));
  assert.ok(c.errors.some((e) => e.includes('URL of a private repository: "github.com/alexexample/helper-plugin"')), c.errors.join('\n'));
  assert.ok(c.ats.issues.some((i) => i.severity === 'error' && i.line_text.includes('github.com/alexexample/helper-plugin')));
});

test('hackathons_as: projects and email_personal are honoured by render and check', e2e, () => {
  const ws = workspaceCopy(
    (src) => src.replace('  email: alex@example.com\n', '  email: alex@stud.example-uni.ch\n  email_personal: alex@example.com\n'),
    { preferences: 'hackathons_as: projects\n' },
  );
  const app = appCopy();
  const c = build(app, ws);
  const t = fs.readFileSync(path.join(app, 'cv', 'extracted.txt'), 'utf8');
  assert.doesNotMatch(t, /^Hackathons$/m);
  assert.match(t, /Projects[\s\S]*helper-plugin[\s\S]*Ember: Migration Agent/);
  assert.ok(!c.warnings.some((w) => w.includes('Hackathons')));
  assert.equal(c.metrics.email.used, 'alex@example.com');
  assert.equal(c.metrics.email.switched, true);
  assert.match(t, /alex@example\.com/);
  assert.doesNotMatch(t, /stud\.example-uni/);
  assert.deepEqual(c.errors, []);
});
