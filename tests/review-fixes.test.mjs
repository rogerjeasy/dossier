// Fixes from an end-to-end test run (2026-11-19): stale preview approvals, per-application
// allow_entries, word-form keyword matching, min-of-N requirements, grade/band note,
// opensource_as, merge keeping layout settings, subtitle widows, entry gap, answer checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const store = await import('../scripts/lib/preview/store.mjs');
const { hasTerm, norm, coverage, stemWord } = await import('../scripts/lib/keywords.mjs');
const { usable } = await import('../scripts/lib/profile.mjs');
const { checkSelection } = await import('../scripts/lib/guardrails.mjs');
const { screenerScore } = await import('../scripts/lib/scoring.mjs');
const { applyOpensourceAs, printedSelection, noWidow } = await import('../scripts/lib/render.mjs');

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, '..', 'scripts', 'dossier.mjs');
const cli = (...args) => spawnSync('node', [CLI, ...args], { encoding: 'utf8', env: { ...process.env, DOSSIER_WORKSPACE: path.join(here, 'fixtures', 'workspace') } });

function tmpApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-fix-'));
  fs.writeFileSync(path.join(dir, 'check.json'), JSON.stringify({ pass: true, errors: [], warnings: [] }));
  fs.writeFileSync(path.join(dir, 'selection.json'), JSON.stringify({ lang: 'en', sections: [] }));
  return dir;
}
const touchLater = (file, ms) => { const t = new Date(Date.now() + ms); fs.utimesSync(file, t, t); };

// ------------------------------------------------------------------ preview approvals

test('an approval belongs to its build: a rebuild makes it stale', () => {
  const app = tmpApp();
  store.approve(app, { by: 'page' });
  assert.equal(store.approvalIsStale(app), false);
  touchLater(path.join(app, 'check.json'), 5000); // a new build landed
  assert.equal(store.approvalIsStale(app), true);
  assert.equal(store.resetStaleApproval(app), true);
  const f = store.readFeedback(app);
  assert.equal(f.state, 'open');
  assert.equal(f.round, 2);
  assert.equal(f.previous[0].state, 'approved');
  assert.equal(store.resetStaleApproval(app), false);
});

test('a legacy approval (no approved_build) is judged by time', () => {
  const app = tmpApp();
  fs.mkdirSync(path.join(app, 'preview'));
  fs.writeFileSync(store.feedbackPath(app), JSON.stringify({ ...store.emptyFeedback(), state: 'approved', approved_at: '2020-01-01T00:00:00.000Z', approved_by: 'page' }));
  assert.equal(store.approvalIsStale(app), true);
});

test('preview wait never returns an old approval', () => {
  const app = tmpApp();
  store.approve(app, { by: 'page' });
  touchLater(path.join(app, 'check.json'), 5000);
  const r = spawnSync('node', [CLI, 'preview', 'wait', app, '--timeout', '1'], { encoding: 'utf8' });
  const out = JSON.parse(r.stdout);
  assert.notEqual(out.state, 'approved');
  assert.equal(out.round, 2);
});

test('finalize refuses a stale preview approval', () => {
  const app = tmpApp();
  fs.writeFileSync(path.join(app, 'job.json'), JSON.stringify({ company: 'Acme', role: 'Engineer' }));
  store.approve(app, { by: 'page' });
  touchLater(path.join(app, 'check.json'), 5000);
  const r = cli('finalize', app);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /older build/);
});

// ------------------------------------------------------------------ allow_entries

const profile = {
  skills: { categories: [{ name: 'Languages', items: ['Java', 'Python'] }] },
  projects: [
    { id: 'old-game', status: 'confirmed', use: 'never', name: 'Old Game', tech: ['Java'],
      bullets: [{ id: 'og-1', en: ['Built a Java Spring Boot backend with 80% test coverage.'] }] },
  ],
  opensource: [
    { id: 'bug', status: 'confirmed', use: 'auto', title: 'Bug report',
      bullets: [{ id: 'b1', en: ['Debugged a defect to its root cause.'] }] },
  ],
};
const selWith = (ref, bullet, text, summary = null) => ({
  lang: 'en', summary, sections: [{ key: ref.split(':')[0], entries: [{ ref, bullets: [{ from: bullet, text }] }] }],
});

test('use: never blocks, unless allowed for this application', () => {
  const sel = selWith('projects:old-game', 'og-1', 'Built a Java Spring Boot backend with 80% test coverage.');
  const blocked = checkSelection({ selection: sel, profile, job: null, answers: {} });
  assert.ok(blocked.errors.some((e) => e.includes('use: never')), JSON.stringify(blocked.errors));
  const allowed = checkSelection({ selection: sel, profile, job: null, answers: { allow_entries: ['projects:old-game'] } });
  assert.deepEqual(allowed.errors, []);
  assert.equal(usable(profile.projects[0]), false);
  assert.equal(usable(profile.projects[0], { ref: 'projects:old-game', answers: { allow_entries: ['projects:old-game'] } }), true);
  assert.equal(usable(profile.projects[0], { ref: 'projects:other', answers: { allow_entries: ['projects:old-game'] } }), false);
});

// ------------------------------------------------------------------ word forms

test('word forms: Debugged counts for debugging; short names stay exact', () => {
  assert.equal(stemWord('debugging'), 'debug');
  assert.equal(stemWord('debugged'), 'debug');
  assert.equal(stemWord('spring'), 'spring');
  const t = norm('Debugged a defect; 330 deployments; Go and Rust');
  assert.equal(hasTerm(t, 'debugging'), false);
  assert.equal(hasTerm(t, 'debugging', { stem: true }), true);
  assert.equal(hasTerm(t, 'deployment', { stem: true }), true);
  assert.equal(hasTerm(norm('going places'), 'Go', { stem: true }), false);
});

test('guardrails: the resume may say "debugging" when the profile says "Debugged"', () => {
  const job = { must_haves: [{ id: 'm1', text: 'debugging', terms: ['debugging'] }] };
  const r = checkSelection({ selection: { lang: 'en', summary: 'Strong debugging across open-source code.', sections: [] }, profile, job, answers: {} });
  assert.deepEqual(r.errors, []);
  const none = checkSelection({ selection: { lang: 'en', summary: 'Strong debugging.', sections: [] }, profile: { ...profile, opensource: [] }, job, answers: {} });
  assert.ok(none.errors.some((e) => e.includes('debugging')), JSON.stringify(none.errors));
});

// ------------------------------------------------------------------ min-of-N and grade notes

test('a tag list with min is one requirement, covered by enough tags', () => {
  const job = { must_haves: [{ id: 'm1', text: 'Required Skills tags', terms: ['Python', 'Java', 'Go', 'Rust'], min: 2 }] };
  const two = coverage('Python and Java', job, 'en');
  assert.equal(two.must_haves[0].covered, true);
  assert.equal(two.must_haves[0].min, 2);
  assert.equal(coverage('Python only', job, 'en').must_haves[0].covered, false);
});

test('the screener note explains a low grade next to a high band', () => {
  const cov = { must_haves: [{ id: 'm1', text: 'Rust', covered: false, found: [] }, { id: 'm2', text: 'Go', covered: false, found: [] }], nice_to_haves: [],
    key_terms: { total: 10, found: Array(8).fill('x'), missing: [] }, scores: { key_terms_pct: 80 } };
  const s = screenerScore({ coverage: cov });
  assert.equal(s.grade, 'D');
  assert.equal(s.band, 'stuffing-risk');
  assert.ok(s.notes.some((n) => n.includes('adding key terms will not raise it')), s.notes.join('\n'));
});

// ------------------------------------------------------------------ rendering

test('opensource_as moves open-source entries under Projects', () => {
  const sel = { sections: [{ key: 'projects', entries: [{ ref: 'projects:a' }] }, { key: 'opensource', entries: [{ ref: 'opensource:b' }] }] };
  const moved = applyOpensourceAs(sel, 'projects');
  assert.deepEqual(moved.sections.map((s) => s.key), ['projects']);
  assert.deepEqual(moved.sections[0].entries.map((e) => e.ref), ['projects:a', 'opensource:b']);
  assert.equal(printedSelection({ ...sel, opensource_as: 'projects' }, {}).sections.length, 1);
  assert.equal(printedSelection(sel, {}).sections.length, 2);
});

test('subtitles keep their last two words together', () => {
  assert.equal(noWidow('Winner | Online | 9,733 participants'), 'Winner | Online | 9,733~participants');
  assert.equal(noWidow('Solo'), 'Solo');
});

test('merge keeps layout settings and break_before', () => {
  const app = tmpApp();
  fs.mkdirSync(path.join(app, 'sections'));
  fs.writeFileSync(path.join(app, 'sections', 'a.json'), JSON.stringify({ sections: [{ key: 'experience', entries: [] }, { key: 'education', entries: [] }] }));
  fs.writeFileSync(path.join(app, 'selection.json'), JSON.stringify({ sections: [{ key: 'education', break_before: true }], layout: { tighten: 2, entry_gap: 3 }, opensource_as: 'projects' }));
  assert.equal(cli('merge', app, '--order', 'experience,education').status, 0);
  const s = JSON.parse(fs.readFileSync(path.join(app, 'selection.json'), 'utf8'));
  assert.deepEqual(s.layout, { tighten: 2, entry_gap: 3 });
  assert.equal(s.opensource_as, 'projects');
  assert.equal(s.sections.find((x) => x.key === 'education').break_before, true);
  assert.equal(cli('merge', app, '--order', 'experience,education', '--fresh').status, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(app, 'selection.json'), 'utf8')).layout, undefined);
});

// ------------------------------------------------------------------ screening answers

test('outreach-check --kind answer applies the form limit', () => {
  const r = cli('outreach-check', '--kind', 'answer', '--text', 'Yes, I taught tutorials.', '--max-chars', '10');
  const out = JSON.parse(r.stdout);
  assert.equal(out.length.over, true);
  assert.equal(out.length.limit.chars, 10);
});
