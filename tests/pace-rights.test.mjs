// Effort-based pacing, pause, score calibration and data-access requests after a rejection.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pace, paceText, weekStart, setPause, readPause, calibrate } from '../scripts/lib/pace.mjs';
import { buildRequest, lawFor } from '../scripts/lib/datarequest.mjs';
import { setStage, recordSent, agenda, board } from '../scripts/lib/ledger.mjs';
import { nextStep } from '../scripts/lib/followup.mjs';
import { digest } from '../scripts/lib/followup-hook.mjs';
import { today } from '../scripts/lib/util.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

function tmpWorkspace() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-pace-'));
  fs.mkdirSync(path.join(ws, 'profile'), { recursive: true });
  fs.copyFileSync(path.join(here, 'fixtures', 'workspace', 'profile', 'profile.yaml'), path.join(ws, 'profile', 'profile.yaml'));
  fs.mkdirSync(path.join(ws, 'applications'));
  return ws;
}
function addApp(ws, name, job = {}, files = {}) {
  const dir = path.join(ws, 'applications', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify({ company: 'Acme', role: 'ML Engineer', ...job }));
  for (const [f, v] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), typeof v === 'string' ? v : JSON.stringify(v));
  }
  return dir;
}
const cli = (ws, ...args) => {
  const r = spawnSync('node', [path.join(root, 'scripts', 'dossier.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, DOSSIER_WORKSPACE: ws } });
  return { ...r, json: (() => { try { return JSON.parse(r.stdout); } catch { return null; } })() };
};

test('pace counts this week\'s effort against the user\'s own goals, no streaks', () => {
  const ws = tmpWorkspace();
  assert.equal(weekStart('2026-12-21'), '2026-12-21', 'a Monday');
  assert.equal(weekStart('2026-12-27'), '2026-12-21');
  const a = addApp(ws, '2026-12-15_acme_ml', {}, { 'practice/2026-12-22-1.json': '{}', 'practice/2026-12-10-1.json': '{}' });
  setStage(a, 'applied', { at: '2026-12-22' });
  recordSent(a, { kind: 'referral-ask', at: '2026-12-21' });
  recordSent(a, { kind: 'follow-up', at: '2026-12-23' });
  const b = addApp(ws, '2026-12-01_beta_ds', { company: 'Beta AI' });
  setStage(b, 'applied', { at: '2026-12-14' }); // last week
  const prefs = { pacing: { weekly: { applications: 2, referral_asks: 1 } } };
  const r = pace(ws, { now: '2026-12-24', prefs });
  assert.deepEqual(r.week, { from: '2026-12-21', to: '2026-12-27' });
  assert.equal(r.counts.applications, 1);
  assert.equal(r.counts.referral_asks, 1);
  assert.equal(r.counts.follow_ups, 1);
  assert.equal(r.counts.practice, 1);
  assert.deepEqual(r.progress.map((p) => [p.key, p.done, p.goal, p.met]), [['applications', 1, 2, false], ['referral_asks', 1, 1, true]]);
  const t = paceText(r);
  assert.match(t, /applications sent: 1 of 2/);
  assert.doesNotMatch(t, /streak|apply more/i);
  const done = paceText(pace(ws, { now: '2026-12-24', prefs: { pacing: { weekly: { referral_asks: 1 } } } }));
  assert.match(done, /That is enough/);
});

test('pause quiets the session reminder until it ends', () => {
  const ws = tmpWorkspace();
  const a = addApp(ws, '2026-12-01_acme_ml');
  setStage(a, 'applied', { at: '2026-12-01' });
  assert.ok(digest(ws, { now: '2026-12-21' }));
  setPause(ws, { weeks: 2, reason: 'holidays', now: '2026-12-21' });
  assert.equal(readPause(ws, '2026-12-22').until, '2027-01-04');
  assert.equal(digest(ws, { now: '2026-12-22' }), null);
  assert.equal(readPause(ws, '2027-01-05'), null, 'ends by itself');
  assert.throws(() => setPause(ws, { until: '2020-01-01', now: '2026-12-21' }), /after today/);
  setPause(ws, { off: true });
  assert.equal(readPause(ws, '2026-12-22'), null);
});

test('calibrate: interview rates by scout fit, score band and channel; needs enough outcomes', () => {
  const ws = tmpWorkspace();
  const scout = path.join(ws, 'scouts', 'acme');
  fs.mkdirSync(path.join(scout, 'screen'), { recursive: true });
  const jobs = [];
  const mk = (i, fit, score, stages, route) => {
    jobs.push({ id: `j${i}`, fit, score });
    const d = addApp(ws, `2026-10-0${i % 9 + 1}_c${i}_r`, { company: `C${i}` }, { 'scout.json': { scout, job_id: `j${i}` } });
    setStage(d, 'applied', { at: '2026-10-01', route });
    for (const st of stages) setStage(d, st, { at: '2026-10-15' });
  };
  for (let i = 0; i < 4; i++) mk(i, 'strong', 90, i < 3 ? ['interview'] : ['rejected'], 'referral');
  for (let i = 4; i < 8; i++) mk(i, 'good', 78, i < 5 ? ['interview'] : ['rejected'], 'career-site');
  for (let i = 8; i < 11; i++) mk(i, 'stretch', 55, ['rejected'], 'job-board');
  fs.writeFileSync(path.join(scout, 'screen', 'b1.json'), JSON.stringify({ jobs }));
  const r = calibrate(ws, { now: '2026-12-21' });
  assert.equal(r.enough, true);
  assert.deepEqual(r.by_fit.rows.map((x) => [x.value, x.n, x.interview_rate]), [['strong', 4, 75], ['good', 4, 25], ['stretch', 3, 0]]);
  assert.match(r.by_fit.verdict, /^holds/);
  assert.equal(r.funnel.find((f) => f.value === 'referral').interviews, 3);
  const few = calibrate(tmpWorkspace());
  assert.equal(few.enough, false);
  assert.match(cli(ws, 'calibrate', '--text').stdout, /Scout fit — holds/);
});

test('data requests: the law per country, localized letters, deadlines on the agenda', () => {
  assert.equal(lawFor('DE'), 'gdpr');
  assert.equal(lawFor('CH'), 'fadp');
  assert.equal(lawFor('UK'), 'uk-gdpr');
  assert.equal(lawFor('US'), null);
  const de = buildRequest({ company: 'Acme AG', role: 'ML Engineer', country: 'DE', applied: '2026-12-01', name: 'Alex Example', lang: 'de' });
  assert.match(de.body, /Gestützt auf Art\. 15 DSGVO/);
  assert.match(de.body, /Art\. 15 Abs\. 1 lit\. h und Art\. 22 DSGVO/);
  assert.doesNotMatch(de.body, /GDPR|one month/);
  const ch = buildRequest({ company: 'Acme AG', role: 'ML Engineer', country: 'CH', name: 'Alex Example', lang: 'fr' });
  assert.match(ch.body, /l'art\. 25 LPD/);
  assert.match(ch.body, /30 jours/);
  assert.match(buildRequest({ company: 'Acme', role: 'R', country: 'IT', lang: 'it' }).body, /Ai sensi dell'art\. 15 GDPR/);
  assert.equal(buildRequest({ company: 'Acme', role: 'R', country: 'UK', lang: 'de' }).lang, 'en', 'no German UK template');
  assert.equal(buildRequest({ country: 'US' }).law, null);
  assert.ok(de.notes.some((n) => /Not legal advice/.test(n)));

  const s = { history: [{ stage: 'applied', at: '2026-12-01' }, { stage: 'rejected', at: '2026-12-02' }], sent: [{ kind: 'data-request', at: '2026-12-05' }] };
  const a = { stage: 'rejected' };
  assert.deepEqual(nextStep(a, s, '2026-12-10'), { kind: 'data-request', due: '2027-01-04', label: 'data request sent 5 d ago — answer due by 2027-01-04' });
  assert.match(nextStep(a, s, '2027-01-06').label, /deadline passed/);
  assert.equal(nextStep(a, { ...s, data_request: { answered_at: '2026-12-20' } }, '2027-01-06'), null);
  assert.equal(nextStep(a, { ...s, sent: [] }, '2026-12-10'), null);
});

test('CLI: data-request for a fast rejection, recorded, answered', () => {
  const ws = tmpWorkspace();
  const t = today();
  const app = '2026-12-01_acme_ml';
  const dir = addApp(ws, app, { company: 'Acme AG', location: { country: 'CH' } }, { 'selection.json': { lang: 'de', country: 'CH' } });
  setStage(dir, 'applied', { at: '2026-12-01' });
  setStage(dir, 'rejected', { at: '2026-12-02' });
  let r = cli(ws, 'data-request', app);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.law_key, 'fadp');
  assert.equal(r.json.lang, 'de');
  assert.match(r.json.body, /Alex/);
  assert.match(r.json.fast_rejection, /automated screening/);
  const f = path.join(ws, 'req.txt');
  fs.writeFileSync(f, r.json.body);
  assert.equal(cli(ws, 'sent', app, '--kind', 'data-request', '--file', f).status, 0);
  const due = agenda(ws, { now: t, horizon: 40 });
  assert.equal(due.upcoming.concat(due.due).find((x) => x.app === app).kind, 'data-request');
  assert.match(board(ws, { now: t }).groups.find((g) => g.stage === 'rejected').apps[0].hint, /data request sent/);
  r = cli(ws, 'data-request', app, '--answered');
  assert.equal(r.json.data_request.answered_at, t);
  assert.equal(agenda(ws, { now: t, horizon: 40 }).upcoming.length, 0);
});

test('CLI: pace, pause', () => {
  const ws = tmpWorkspace();
  let r = cli(ws, 'pace', '--text');
  assert.match(r.stdout, /No weekly goals set/);
  r = cli(ws, 'pause', '--weeks', '1', '--reason', 'rest');
  assert.match(r.json.note, /Paused until/);
  assert.equal(cli(ws, 'pause').json.paused.reason, 'rest');
  assert.match(cli(ws, 'pace', '--text').stdout, /paused until/);
  assert.equal(cli(ws, 'pause', '--off').json.paused, null);
});

test('integration: an offer deadline drives the agenda; the latest debrief feeds thank-you facts', () => {
  const ws = tmpWorkspace();
  const t = today();
  const plus = (n) => { const d = new Date(`${t}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const app = '2026-12-01_acme_ml';
  const dir = addApp(ws, app);
  setStage(dir, 'applied', { at: '2026-12-01' });
  setStage(dir, 'offer', { at: t });
  fs.writeFileSync(path.join(dir, 'offer.json'), JSON.stringify({ version: 1, base: 120000, currency: 'CHF', period: 'year', deadline: plus(10) }));
  let r = agenda(ws, { now: t, horizon: 14 });
  const item = r.upcoming.find((x) => x.app === app);
  assert.equal(item.kind, 'decide');
  assert.equal(item.due, plus(7));
  assert.match(item.label, /decide on the offer by/);
  const b = addApp(ws, '2026-12-02_beta_ml', { company: 'Beta AI' });
  setStage(b, 'interview', { at: t, on: t });
  assert.equal(cli(ws, 'debrief', '2026-12-02_beta_ml', '--round', '1', '--on', t, '--interviewers', 'Mia Lead (Head of ML)', '--questions', 'How do you evaluate RAG?').status, 0);
  r = cli(ws, 'followup-facts', '2026-12-02_beta_ml', '--kind', 'thank-you');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.debrief.round, 1);
  assert.deepEqual(r.json.debrief.questions, ['How do you evaluate RAG?']);
});

test('practice: a session id cannot point outside the application', () => {
  const ws = tmpWorkspace();
  const dir = addApp(ws, '2026-12-01_acme_ml');
  return import('../scripts/lib/practice.mjs').then(({ readSession, logAnswer }) => {
    assert.throws(() => readSession(dir, '../../status'), /session ids look like/);
    assert.throws(() => logAnswer(dir, '../x', { question_id: 'm:x', answer: 'a', score: {} }), /session ids look like/);
  });
});
