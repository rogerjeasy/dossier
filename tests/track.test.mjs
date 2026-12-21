// Outcome ledger, board, insights, don't-spray warning, interview facts (design §8.1–8.2).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  readStatus, setStage, recordVariant, variantFromApp, board, boardText, insights, sprayWarning, coverageBand, daysBetween,
} from '../scripts/lib/ledger.mjs';
import { interviewFacts, checkStories, knockoutAnswers } from '../scripts/commands/track.mjs';
import { readYaml } from '../scripts/lib/util.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const profile = () => readYaml(path.join(here, 'fixtures', 'workspace', 'profile', 'profile.yaml'));

function tmpWorkspace() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-track-'));
  fs.mkdirSync(path.join(ws, 'profile'), { recursive: true });
  fs.copyFileSync(path.join(here, 'fixtures', 'workspace', 'profile', 'profile.yaml'), path.join(ws, 'profile', 'profile.yaml'));
  fs.mkdirSync(path.join(ws, 'applications'));
  return ws;
}

function addApp(ws, name, { company, role, files = {} } = {}) {
  const dir = path.join(ws, 'applications', name);
  fs.mkdirSync(dir, { recursive: true });
  if (company) fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify({ company, role: role ?? 'Engineer' }));
  for (const [f, v] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), typeof v === 'string' ? v : JSON.stringify(v));
  }
  return dir;
}

function cli(ws, ...args) {
  return spawnSync('node', [path.join(root, 'scripts', 'dossier.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, DOSSIER_WORKSPACE: ws } });
}

test('a folder without status.json reads as a draft dated by its name; nothing is written', () => {
  const ws = tmpWorkspace();
  const dir = addApp(ws, '2026-10-28_acme_ai-engineer', { company: 'Acme AG' });
  const s = readStatus(dir);
  assert.equal(s.stage, 'drafted');
  assert.equal(s.derived, true);
  assert.deepEqual(s.history, [{ stage: 'drafted', at: '2026-10-28' }]);
  assert.equal(fs.existsSync(path.join(dir, 'status.json')), false);
});

test('setStage appends history in date order, keeps route, is idempotent per day, validates input', () => {
  const ws = tmpWorkspace();
  const dir = addApp(ws, '2026-10-28_acme_ai-engineer', { company: 'Acme AG' });
  setStage(dir, 'applied', { route: 'referral', at: '2026-10-30' });
  setStage(dir, 'screen', { note: 'HR call', at: '2026-11-05' });
  setStage(dir, 'screen', { note: 'HR call, Tuesday', at: '2026-11-05' });
  const s = JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8'));
  assert.equal(s.stage, 'screen');
  assert.equal(s.route, 'referral');
  assert.deepEqual(s.history.map((h) => h.stage), ['drafted', 'applied', 'screen']);
  assert.equal(s.history.at(-1).note, 'HR call, Tuesday');
  assert.equal(s.derived, undefined);
  // A back-dated entry lands in order; the stage stays the latest one.
  setStage(dir, 'applied', { at: '2026-10-29', note: 'actually Wednesday' });
  assert.equal(readStatus(dir).stage, 'screen');
  assert.throws(() => setStage(dir, 'hired'), /stage must be one of/);
  assert.throws(() => setStage(dir, 'applied', { route: 'carrier-pigeon' }), /route must be one of/);
  assert.throws(() => setStage(dir, 'applied', { at: '30.10.2026' }), /YYYY-MM-DD/);
});

test('recordVariant stores the finalized variant; variantFromApp derives it from the app files', () => {
  const ws = tmpWorkspace();
  const dir = addApp(ws, '2026-11-01_beta_ml', { company: 'Beta', files: {
    'check.json': { pass: true, metrics: { pages: 2, coverage: { key_terms_pct: 45 } } },
    'selection.json': { lang: 'fr', sections: [] },
    'cv/resume.pdf': '%PDF-fake',
    'letter/letter.pdf': '%PDF-letter',
  } });
  const v = variantFromApp(dir);
  assert.equal(v.cv_sha.length, 12);
  assert.deepEqual({ ...v, cv_sha: 'x' }, { cv_sha: 'x', coverage_band: 'sweet-spot', pages: 2, letter: true, lang: 'fr' });
  const s = recordVariant(dir, v);
  assert.equal(s.stage, 'drafted');
  assert.equal(s.variant.coverage_band, 'sweet-spot');
  assert.equal(readStatus(dir).variant.lang, 'fr');
  assert.equal(coverageBand(null), null);
  assert.equal(coverageBand(75), 'stuffing-risk');
  assert.equal(coverageBand(20), 'low');
});

test('board groups by stage, active first, with ages and follow-up hints', () => {
  const ws = tmpWorkspace();
  const now = '2026-11-10';
  const a = addApp(ws, '2026-10-20_acme_ai-engineer', { company: 'Acme AG', role: 'AI Engineer', files: { 'Example_Alex_CV_Acme.pdf': 'x' } });
  const b = addApp(ws, '2026-10-01_beta_ml', { company: 'Beta', role: 'ML Engineer' });
  const c = addApp(ws, '2026-10-25_gamma_dev', { company: 'Gamma', role: 'Developer' });
  const d = addApp(ws, '2026-09-01_delta_dev', { company: 'Delta', role: 'Developer' });
  const e = addApp(ws, '2026-11-08_eps_dev', { company: 'Eps', role: 'Dev' });
  setStage(b, 'applied', { at: '2026-10-29' });
  setStage(c, 'interview', { at: '2026-11-08' });
  setStage(d, 'applied', { at: '2026-09-02' });
  setStage(d, 'rejected', { at: '2026-09-20' });
  setStage(e, 'applied', { at: '2026-11-01' });
  setStage(e, 'applied', { at: '2026-11-01' });
  const r = board(ws, { now });
  assert.deepEqual(r.groups.map((g) => g.stage), ['interview', 'applied', 'drafted', 'rejected']);
  assert.equal(r.total, 5);
  assert.equal(r.active, 4);
  const byApp = Object.fromEntries(r.groups.flatMap((g) => g.apps).map((x) => [x.company, x]));
  assert.equal(byApp.Beta.applied_days, 12);
  assert.match(byApp.Beta.hint, /applied 12 d ago — follow up\?/);
  assert.match(byApp.Eps.hint, /^applied 9 d ago — follow up\?$/);
  assert.match(byApp['Acme AG'].hint, /ready 21 d — applied\? → dossier outcome 2026-10-20_acme_ai-engineer applied/);
  assert.match(byApp.Gamma.hint, /interview pack not made yet/);
  assert.match(byApp.Delta.hint, /closed 51 d ago/);
  assert.equal(r.groups[1].apps[0].company, 'Beta', 'oldest first inside a group');
  assert.ok(r.follow_up.includes('2026-10-01_beta_ml'));
  const text = boardText(r);
  assert.match(text, /^dossier status — 5 applications, 4 active \(2026-11-10\)/);
  assert.match(text, /\nInterview \(1\):\n {4}Gamma/);
  assert.match(text, /Rejected \(1\):/);
  // Applied 35 days ago without an answer → suggest ghosted.
  setStage(b, 'applied', { at: '2026-10-01' });
  const b2 = board(ws, { now: '2026-11-10' }).groups.find((g) => g.stage === 'applied').apps.find((x) => x.company === 'Beta');
  assert.match(b2.hint, /no reply in 40 d — mark ghosted\?/);
});

test('board on an empty workspace says so', () => {
  const ws = tmpWorkspace();
  assert.match(boardText(board(ws)), /no applications yet/);
});

test('insights wait for 5 outcomes, then report rates per dimension with sample sizes', () => {
  const ws = tmpWorkspace();
  const now = '2026-11-10';
  const mk = (n, route, band, letter, stages) => {
    const dir = addApp(ws, `2026-09-${String(n).padStart(2, '0')}_co${n}_dev`, { company: `Co${n}` });
    recordVariant(dir, { cv_sha: `sha${n}`, coverage_band: band, pages: 2, letter, lang: 'en' });
    for (const [stage, at] of stages) setStage(dir, stage, { route, at });
    return dir;
  };
  mk(1, 'referral', 'sweet-spot', true, [['applied', '2026-09-02'], ['interview', '2026-09-10']]);
  mk(2, 'referral', 'sweet-spot', false, [['applied', '2026-09-03'], ['screen', '2026-09-12'], ['rejected', '2026-09-20']]);
  mk(3, 'job-board', 'low', true, [['applied', '2026-09-04'], ['rejected', '2026-09-08']]);
  mk(4, 'job-board', 'low', false, [['applied', '2026-09-05']]); // 66 days of silence counts as an outcome
  assert.equal(insights(ws, { now }).enough, false);
  assert.match(insights(ws, { now }).note, /4 applications with an outcome; insights start at 5/);
  mk(5, 'career-site', 'high', true, [['applied', '2026-09-06'], ['ghosted', '2026-10-20']]);
  mk(6, 'career-site', 'high', true, [['applied', '2026-11-05']]); // too recent: pending
  addApp(ws, '2026-11-09_draft_dev', { company: 'Draft' }); // never sent: ignored
  const r = insights(ws, { now });
  assert.equal(r.enough, true);
  assert.equal(r.with_outcome, 5);
  assert.equal(r.pending, 1);
  assert.deepEqual(r.overall, { n: 5, responses: 2, interviews: 1, response_rate: 40, interview_rate: 20 });
  const ref = r.by.route.find((x) => x.value === 'referral');
  assert.deepEqual({ n: ref.n, response_rate: ref.response_rate, interview_rate: ref.interview_rate, tiny: ref.tiny }, { n: 2, response_rate: 100, interview_rate: 50, tiny: true });
  assert.equal(r.by.letter.find((x) => x.value === 'yes').n, 3);
  assert.equal(r.by.coverage_band.find((x) => x.value === 'low').interview_rate, 0);
  assert.match(r.label, /small sample/);
});

test('spray warning: > 15 sent in 7 days, or the same company within 90 days', () => {
  const ws = tmpWorkspace();
  const now = '2026-11-10';
  const acme = addApp(ws, '2026-09-01_acme_dev', { company: 'Acme AG', role: 'Developer' });
  setStage(acme, 'applied', { at: '2026-09-01' });
  assert.equal(sprayWarning(ws, 'Beta', { now }), null);
  assert.match(sprayWarning(ws, 'ACME', { now }), /You applied to Acme AG 70 d ago \(Developer, now applied\)/);
  assert.equal(sprayWarning(ws, 'Acme Inc.', { now: '2026-12-15' }), null, 'older than 90 days');
  assert.equal(sprayWarning(ws, 'Acme', { now, exclude: acme }), null, 'the application being prepared is excluded');
  const drafted = addApp(ws, '2026-11-09_acme_ml', { company: 'Acme' });
  assert.match(sprayWarning(ws, 'Acme', { now, exclude: drafted }), /Acme AG 70 d ago/);
  for (let i = 0; i < 15; i++) setStage(addApp(ws, `2026-11-0${(i % 9) + 1}_co${i}_dev-${i}`, { company: `Co ${i}` }), 'applied', { at: '2026-11-08' });
  const w = sprayWarning(ws, 'Zeta', { now });
  assert.match(w, /sent 15 applications in the last 7 days; this would be number 16/);
});

test('dossier outcome / status / spray-check / record-variant CLI', () => {
  const ws = tmpWorkspace();
  const dir = addApp(ws, '2026-11-01_acme_ai-engineer', { company: 'Acme AG', role: 'AI Engineer', files: { 'check.json': { pass: true, metrics: { pages: 1, coverage: { key_terms_pct: 52 } } } } });
  let r = cli(ws, 'outcome', '2026-11-01_acme_ai-engineer', 'applied', '--route', 'career-site', '--note', 'via Workday');
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  assert.equal(o.stage, 'applied');
  assert.equal(o.route, 'career-site');
  assert.match(o.next, /follow up/);
  r = cli(ws, 'outcome', '2026-11-01_acme_ai-engineer', 'interview');
  assert.match(JSON.parse(r.stdout).next, /generate the interview pack/);
  r = cli(ws, 'status', '--text');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Interview \(1\):\n {4}Acme AG {2}AI Engineer/);
  r = cli(ws, 'status', '--text', '2026-11-01_acme_ai-engineer');
  assert.match(r.stdout, /^2026-11-01_acme_ai-engineer: interview via career-site\n {2}2026-11-01 {2}drafted/);
  r = cli(ws, 'status');
  assert.equal(JSON.parse(r.stdout).groups[0].stage, 'interview');
  r = cli(ws, 'spray-check', '--company', 'Acme');
  assert.match(JSON.parse(r.stdout).warning, /You applied to Acme AG/);
  r = cli(ws, 'record-variant', dir);
  assert.equal(JSON.parse(r.stdout).variant.coverage_band, 'sweet-spot');
  assert.equal(JSON.parse(r.stdout).stage, 'interview', 'recording a variant keeps the stage');
  r = cli(ws, 'outcome', '2026-11-01_acme_ai-engineer', 'hired');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /stage must be one of/);
  r = cli(ws, 'insights');
  assert.equal(JSON.parse(r.stdout).enough, false);
});

test('interview facts: per-bullet sources, entry facts, knockout answers (salary only when stored)', () => {
  const ws = tmpWorkspace();
  const dir = addApp(ws, '2026-11-01_example-bank_ai-engineer', { files: {
    'selection.json': fs.readFileSync(path.join(here, 'fixtures', 'app', 'selection.json'), 'utf8'),
    'job.json': fs.readFileSync(path.join(here, 'fixtures', 'app', 'job.json'), 'utf8'),
  } });
  const prefs = { knockout: { notice_period: '1 month', salary: { by_country: { DE: 'EUR 70,000' } } } };
  const f = interviewFacts({ app: dir, profile: profile(), prefs });
  assert.equal(f.company, 'Example Bank');
  assert.equal(f.country.code, 'CH');
  const acme = f.entries.find((e) => e.ref === 'experience:acme');
  assert.equal(acme.name, 'Acme Insurance');
  assert.ok(acme.tech.includes('FastAPI'));
  assert.match(acme.bullets[0].sources[0], /across 6 teams/);
  assert.equal(acme.bullets[0].sources.length, 2, 'en + fr variants');
  assert.equal(f.must_haves.length, 3);
  assert.equal(f.knockout.permit, 'B');
  assert.equal(f.knockout.notice_period, '1 month');
  assert.equal(f.knockout.salary, null, 'a salary stored for DE is not used for CH');
  assert.ok(f.knockout.missing.includes('salary'));
  assert.match(f.knockout.salary_rule, /only the user's stored answer/);
  assert.deepEqual(knockoutAnswers({ knockout: { salary: { by_country: { CH: 'CHF 1' }, default: 'x' } } }, 'CH'), { salary: 'CHF 1' });
  assert.deepEqual(knockoutAnswers({ knockout: { salary: { default: 'x' } } }, 'FR'), { salary: 'x' });
});

test('story bank check: refs must exist and facts must sit inside the referenced entries', () => {
  const ok = { version: 1, stories: [{
    id: 'acme-platform', refs: ['experience:acme#acme-agents'], lang: 'en',
    situation: 'Teams at Acme Insurance each built their own AI agents.',
    task: 'Make agents reusable across teams.', action: 'Built a centralized agentic platform with Python and FastAPI.',
    result: 'Used across 6 teams.', themes: ['ai-agents'], status: 'draft',
  }] };
  assert.deepEqual(checkStories(ok, profile()).errors, []);
  const bad = structuredClone(ok);
  bad.stories[0].result = 'Used across 40 teams on Kubernetes.';
  bad.stories.push({ id: 'Bad Id', refs: ['experience:nope', 'experience:acme#ghost'] });
  bad.stories.push({ id: 'acme-platform', refs: [] });
  const r = checkStories(bad, profile());
  assert.ok(r.errors.some((e) => e.includes('number "40"')), r.errors.join('\n'));
  assert.ok(r.errors.some((e) => e.includes('"Kubernetes"')), 'Kubernetes is a profile skill but not in this entry');
  assert.ok(r.errors.some((e) => e.includes('kebab-case')));
  assert.ok(r.errors.some((e) => e.includes('unknown ref experience:nope')));
  assert.ok(r.errors.some((e) => e.includes('bullet ghost not in experience:acme')));
  assert.ok(r.errors.some((e) => e.includes('duplicate id')));
  assert.ok(r.errors.some((e) => e.includes('needs at least one entry ref')));
});

test('dossier interview check flags invented numbers in interview.md, ignores list numbering', () => {
  const ws = tmpWorkspace();
  addApp(ws, '2026-11-01_example-bank_ai-engineer', { files: {
    'selection.json': fs.readFileSync(path.join(here, 'fixtures', 'app', 'selection.json'), 'utf8'),
    'job.json': fs.readFileSync(path.join(here, 'fixtures', 'app', 'job.json'), 'utf8'),
    'interview.md': '# Interview pack\n\n1. Platform used across 6 teams (Acme Insurance).\n2. Built with FastAPI.\n',
  } });
  let r = cli(ws, 'interview', 'check', '2026-11-01_example-bank_ai-engineer');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).pass, true);
  fs.appendFileSync(path.join(ws, 'applications', '2026-11-01_example-bank_ai-engineer', 'interview.md'), '- Cut costs by 35% for [client].\n');
  r = cli(ws, 'interview', 'check', '2026-11-01_example-bank_ai-engineer');
  assert.equal(r.status, 1);
  const out = JSON.parse(r.stdout);
  assert.ok(out.interview_md.errors.some((e) => e.includes('"35%"')));
  assert.ok(out.interview_md.errors.some((e) => e.includes('placeholder "[client]"')));
  r = cli(ws, 'interview', 'facts', '2026-11-01_example-bank_ai-engineer');
  assert.equal(JSON.parse(r.stdout).role, 'AI Engineer');
});

test('daysBetween counts calendar days', () => {
  assert.equal(daysBetween('2026-10-29', '2026-11-10'), 12);
  assert.equal(daysBetween('2026-11-10T23:00:00Z', '2026-11-10'), 0);
});
