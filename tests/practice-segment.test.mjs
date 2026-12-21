// Interview practice + round debriefs (feature 7) and segment helpers (feature 10):
// upskill, segment detect, gaps, verify-pack.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readYaml, today } from '../scripts/lib/util.mjs';
import { interviewFacts } from '../scripts/commands/track.mjs';
import {
  buildQuestions, scoreAnswer, addDebrief, latestDebrief, listDebriefs, markPromiseDone, parseDebriefNotes,
} from '../scripts/lib/practice.mjs';
import { requirementKeys, timelineGaps, detectSegment, parsePositions, linkedinMonth, roleFamilies } from '../scripts/lib/segment.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const fixtureProfile = path.join(here, 'fixtures', 'workspace', 'profile', 'profile.yaml');
const profile = () => readYaml(fixtureProfile);
const APP = '2026-11-01_example-bank_ai-engineer';

function tmpWorkspace({ profileYaml = null, prefs = null } = {}) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-ps-'));
  fs.mkdirSync(path.join(ws, 'profile'), { recursive: true });
  if (profileYaml) fs.writeFileSync(path.join(ws, 'profile', 'profile.yaml'), profileYaml);
  else fs.copyFileSync(fixtureProfile, path.join(ws, 'profile', 'profile.yaml'));
  if (prefs) fs.writeFileSync(path.join(ws, 'profile', 'preferences.yaml'), prefs);
  fs.mkdirSync(path.join(ws, 'applications'));
  return ws;
}

function addApp(ws, name = APP, extra = {}) {
  const dir = path.join(ws, 'applications', name);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ['job.json', 'selection.json', 'letter.json']) fs.copyFileSync(path.join(here, 'fixtures', 'app', f), path.join(dir, f));
  for (const [f, v] of Object.entries(extra)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), typeof v === 'string' ? v : JSON.stringify(v));
  }
  return dir;
}

function cli(ws, ...args) {
  const r = spawnSync('node', [path.join(root, 'scripts', 'dossier.mjs'), ...args], {
    encoding: 'utf8', env: { ...process.env, DOSSIER_WORKSPACE: ws, DOSSIER_CONFIG_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-cfg-')) },
  });
  return r;
}
const json = (r) => { assert.equal(r.status, 0, r.stderr || r.stdout); return JSON.parse(r.stdout); };

const job = () => JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'app', 'job.json'), 'utf8'));

// A 130-word answer that uses only facts in the fixture profile.
const GOOD = `At Acme Insurance I joined a claims automation team where each squad had started building its own AI agents, `
  + `and nobody could say which ones were reliable. My task was to give them one place to build, test and reuse agents. `
  + `I designed a centralized agentic engineering platform in Python and FastAPI on Azure, and I wrote the evaluation `
  + `step that runs every agent against the same checks before it is shared. I also built the React front end so teams `
  + `could browse what already existed instead of starting again. I ran the first reviews with each team myself and `
  + `fixed the gaps they reported. As a result, 6 teams now reuse agents from the platform rather than writing their own, `
  + `and new agents reach the shared catalogue only after they pass evaluation. I learned that a shared evaluation step `
  + `matters more to teams than any single clever agent.`;

// ---------------------------------------------------------------------------------------- practice

test('practice questions: deterministic, weak must-haves first, modes shape the list', () => {
  const ws = tmpWorkspace();
  const dir = addApp(ws);
  const facts = interviewFacts({ app: dir, profile: profile() });
  const mixed = buildQuestions({ facts, job: job(), mode: 'mixed', n: 6 });
  assert.deepEqual(mixed, buildQuestions({ facts, job: job(), mode: 'mixed', n: 6 }), 'same input, same list');
  assert.equal(mixed.length, 6);
  // m3 (Kubernetes) has no CV bullet → weighted up → the first must-have question.
  assert.equal(mixed[0].id, 'm:m3');
  assert.deepEqual(mixed.slice(0, 3).map((q) => q.kind), ['must-have', 'drill', 'behavioural']);
  const drill = mixed.find((q) => q.id === 'b:experience:acme#acme-agents');
  assert.ok(drill.bullet.text.startsWith('Built a centralized agentic'));
  assert.deepEqual(drill.must_haves, ['m2']);
  assert.ok(!drill.prompt.includes('**'), 'markup stripped');

  const d = buildQuestions({ facts, job: job(), mode: 'drill', n: 10 });
  assert.ok(d.every((q) => q.kind === 'drill'));
  assert.equal(d.length, 5, 'one per CV bullet');

  const ai = buildQuestions({ facts, job: job(), mode: 'ai-interviewer', n: 4 });
  assert.equal(ai[0].id, 'g:intro');
  assert.ok(ai.every((q) => q.time_limit_sec === 120));
  assert.deepEqual(ai[1].follow_ups, ['Thank you. Is there anything you would like to add?']);

  const stories = { stories: [{ id: 'acme-platform', title: 'Agent platform at Acme', lang: 'en', refs: ['experience:acme#acme-agents'], situation: 'Teams built agents separately.', action: 'I built a shared platform for AI agents.', result: 'Used across 6 teams.', questions: ['Tell me about a platform other teams depend on.'], status: 'draft' }] };
  const b = buildQuestions({ facts, job: job(), stories, mode: 'behavioural', n: 3 });
  assert.equal(b[0].id, 's:acme-platform');
  assert.equal(b[0].prompt, 'Tell me about a platform other teams depend on.');
  assert.deepEqual(b[0].must_haves, ['m2']);
  assert.equal(b[1].id, 'g:conflict', 'standard questions fill up a thin story bank');

  const fr = buildQuestions({ facts, job: job(), mode: 'drill', n: 1, lang: 'fr' });
  assert.match(fr[0].prompt, /^Votre CV indique/);
  assert.throws(() => buildQuestions({ facts, job: job(), mode: 'karaoke' }), /--mode must be one of/);
});

test('scoreAnswer: a truthful, structured answer passes every check; there is no overall grade', () => {
  const ws = tmpWorkspace();
  const dir = addApp(ws);
  const facts = interviewFacts({ app: dir, profile: profile() });
  const q = buildQuestions({ facts, job: job(), mode: 'drill', n: 10 }).find((x) => x.id === 'b:experience:acme#acme-agents');
  const r = scoreAnswer({ answer: GOOD, question: q, profile: profile(), job: job() });
  for (const [k, c] of Object.entries(r.checks)) assert.equal(c.status, 'pass', `${k}: ${c.detail}`);
  assert.deepEqual(r.improvements, []);
  assert.equal(r.follow_up, null);
  assert.ok(r.words >= 120 && r.words <= 300);
  assert.equal(r.score, undefined);
  assert.equal(r.grade, undefined);
});

test('scoreAnswer: invented numbers fail the truth check; a different number than the CV line is a conflict', () => {
  const facts = interviewFacts({ app: addApp(tmpWorkspace()), profile: profile() });
  const q = buildQuestions({ facts, job: job(), mode: 'drill', n: 10 }).find((x) => x.id === 'b:experience:acme#acme-agents');
  const r = scoreAnswer({ answer: GOOD.replace('6 teams now', '8 teams now') + ' It also cut cloud costs by 35%, and we moved it to Snowflake.', question: q, profile: profile(), job: job() });
  assert.equal(r.checks.truth.status, 'fail');
  assert.ok(r.checks.truth.errors.some((e) => e.includes('"35%"')));
  assert.ok(r.checks.truth.errors.some((e) => /Snowflake/.test(e)));
  assert.equal(r.checks.consistency.status, 'fail');
  assert.match(r.checks.consistency.detail, /CV says 6 team, answer says 8/);
  assert.match(r.improvements[0], /^Drop or check these/);
  assert.match(r.improvements[1], /^Match your CV line/);
  assert.ok(r.improvements.length <= 3);
});

test('scoreAnswer: "we" stories, missing parts, filler and length are flagged with an adaptive follow-up', () => {
  const facts = interviewFacts({ app: addApp(tmpWorkspace()), profile: profile() });
  const q = buildQuestions({ facts, job: job(), mode: 'mixed', n: 10 }).find((x) => x.id === 'm:m3');
  const r = scoreAnswer({ answer: 'Um, we basically used it a lot, we deployed things and our team liked it. I think it was fine, you know.', question: q, profile: profile(), job: job() });
  assert.equal(r.checks.ownership.status, 'warn');
  assert.equal(r.checks.star.status, 'warn');
  assert.equal(r.checks.coverage.status, 'warn', 'Kubernetes never named');
  assert.equal(r.checks.specificity.status, 'warn');
  assert.equal(r.checks.length.status, 'warn');
  assert.equal(r.checks.filler.status, 'warn');
  assert.deepEqual(Object.keys(r.checks.filler.filler).sort(), ['basically', 'um', 'you know']);
  assert.equal(r.checks.consistency.status, 'n/a');
  assert.equal(r.follow_up, "What was your part exactly, versus the team's?");
  assert.equal(r.improvements.length, 3);
  // In AI-interviewer mode the follow-up stays neutral and the time limit applies.
  const ai = scoreAnswer({ answer: GOOD, question: { ...q, time_limit_sec: 45 }, profile: profile(), job: job() });
  assert.equal(ai.follow_up, 'Thank you. Is there anything you would like to add?');
  assert.equal(ai.checks.length.status, 'warn', '130 words take longer than 45 seconds');
});

test('scoreAnswer: STAR and ownership cues in German, French and Italian', () => {
  const p = profile();
  const de = scoreAnswer({ answer: 'Damals hatte unser Team keine gemeinsame Plattform. Meine Aufgabe war es, das zu ändern. Ich habe eine Plattform mit Python und FastAPI gebaut. Das Ergebnis: 6 Teams nutzen sie.', question: { id: 'x', kind: 'behavioural', must_haves: [] }, profile: p });
  assert.equal(de.lang, 'de');
  assert.deepEqual(de.checks.star.missing, []);
  assert.ok(de.checks.ownership.i >= 2);
  const fr = scoreAnswer({ answer: "À l'époque, notre équipe n'avait pas de plateforme. Ma mission était de la créer. J'ai développé la plateforme avec Python pour les agents de la société. Au final, 6 équipes l'utilisent.", question: { id: 'x', kind: 'behavioural', must_haves: [] }, profile: p, lang: 'fr' });
  assert.equal(fr.lang, 'fr');
  assert.deepEqual(fr.checks.star.missing, []);
  const it = scoreAnswer({ answer: "All'epoca il nostro team non aveva una piattaforma per gli agenti. Il mio compito era crearla. Ho sviluppato la piattaforma con Python per il team della società. Alla fine, 6 team la usano.", question: { id: 'x', kind: 'behavioural', must_haves: [] }, profile: p, lang: 'it' });
  assert.equal(it.lang, 'it');
  assert.deepEqual(it.checks.star.missing, []);
});

test('dossier practice start/log/summary: sessions on disk, attempts kept, weak must-haves surface', () => {
  const ws = tmpWorkspace();
  const dir = addApp(ws, APP, { 'match.json': { requirements: [{ id: 'm3', kind: 'must', strength: 'partial' }] } });
  const s1 = json(cli(ws, 'practice', 'start', APP, '--mode', 'mixed', '--n', '4'));
  assert.equal(s1.session, `${today()}-1`);
  assert.ok(fs.existsSync(path.join(dir, 'practice', `${today()}-1.json`)));
  assert.equal(s1.questions[0].id, 'm:m3');
  assert.equal(json(cli(ws, 'practice', 'start', APP, '--mode', 'drill')).session, `${today()}-2`);

  fs.writeFileSync(path.join(ws, 'a.txt'), GOOD);
  const l1 = json(cli(ws, 'practice', 'log', APP, '--session', s1.session, '--question-id', 'm:m3', '--answer', 'We used Kubernetes a bit.'));
  assert.equal(l1.attempt, 1);
  assert.equal(l1.checks.coverage.status, 'pass');
  assert.equal(l1.checks.specificity.status, 'warn');
  const l2 = json(cli(ws, 'practice', 'log', APP, '--session', s1.session, '--question-id', 'b:experience:acme#acme-agents', '--answer-file', path.join(ws, 'a.txt')));
  assert.equal(l2.checks.truth.status, 'pass');
  const stored = JSON.parse(fs.readFileSync(path.join(dir, 'practice', `${s1.session}.json`), 'utf8'));
  assert.equal(stored.answers.length, 2);
  assert.equal(stored.answers[0].answer, 'We used Kubernetes a bit.');
  assert.equal(stored.answers[0].score.checks.specificity.status, 'warn');

  // Scoring without a session resolves the id from the facts; nothing is written.
  const sc = json(cli(ws, 'practice', 'score', APP, '--question-id', 'm:m1', '--answer', GOOD));
  assert.equal(sc.question_id, 'm:m1');
  assert.notEqual(cli(ws, 'practice', 'log', APP, '--session', s1.session, '--question-id', 'm:nope', '--answer', 'x').status, 0);

  const sum = json(cli(ws, 'practice', 'summary', APP));
  const m3 = sum.must_haves.find((m) => m.id === 'm3');
  assert.equal(m3.weak, true);
  assert.deepEqual(m3.trend, ['weak']);
  assert.equal(sum.must_haves.find((m) => m.id === 'm2').weak, false);
  assert.match(sum.suggestions[0].text, /No story covers m3/);
  assert.match(cli(ws, 'practice', 'summary', APP, '--text').stdout, /! m3 Kubernetes in production {2}\[weak\] {2}\(nothing concrete\)/);

  // The next session puts the must-have that stayed weak first.
  const s3 = json(cli(ws, 'practice', 'questions', APP, '--mode', 'mixed', '--n', '3'));
  assert.equal(s3.questions[0].id, 'm:m3');
  assert.equal(json(cli(ws, 'practice', 'list', APP)).sessions.length, 2);
});

// ---------------------------------------------------------------------------------------- debriefs

test('debriefs: notes are parsed into lists, rounds merge, promises can be kept, latestDebrief', () => {
  const ws = tmpWorkspace();
  const dir = addApp(ws);
  assert.equal(latestDebrief(dir), null);
  const notes = '## Interviewers\n- Maria Muster (Engineering Manager)\n\n## Questions asked\n- How did you evaluate the agents?\n\n## Went badly\n- Kubernetes answer was vague\n\n## Promised\n- [ ] Send a code sample\n\nOverall a friendly call.\n';
  const parsed = parseDebriefNotes(notes);
  assert.deepEqual(parsed.interviewers, ['Maria Muster (Engineering Manager)']);
  assert.equal(parsed.rest, 'Overall a friendly call.');

  fs.writeFileSync(path.join(ws, 'notes.md'), notes);
  const r1 = json(cli(ws, 'debrief', APP, '--round', '1', '--on', '2026-11-20', '--file', path.join(ws, 'notes.md'), '--went-well', 'Platform story; FastAPI depth'));
  assert.deepEqual(r1.open_promises, ['Send a code sample']);
  assert.deepEqual(r1.interviewers, [{ name: 'Maria Muster', role: 'Engineering Manager' }]);
  assert.equal(r1.counts.went_well, 2);
  const md = fs.readFileSync(path.join(dir, 'debriefs', 'round-1.md'), 'utf8');
  assert.match(md, /^# Round 1 debrief: Example Bank, AI Engineer/);
  assert.match(md, /- \[ \] Send a code sample/);
  assert.match(md, /## Notes\n\nOverall a friendly call\./);
  assert.doesNotMatch(md, /## Notes[\s\S]*## Interviewers/, 'parsed lists are not repeated under notes');

  // Same round again: lists merge without duplicates.
  fs.writeFileSync(path.join(ws, 'd.json'), JSON.stringify({ questions: ['How did you evaluate the agents?', 'Why Zurich?'], story_ideas: ['Evaluation step design'] }));
  json(cli(ws, 'debrief', APP, '--round', '1', '--json', path.join(ws, 'd.json')));
  const d1 = JSON.parse(fs.readFileSync(path.join(dir, 'debriefs', 'round-1.json'), 'utf8'));
  assert.deepEqual(d1.questions, ['How did you evaluate the agents?', 'Why Zurich?']);
  assert.equal(d1.on, '2026-11-20', 'kept');

  markPromiseDone(dir, 1, 'code sample');
  addDebrief(dir, { round: 2, on: '2026-11-27', promises: ['Share the architecture diagram'], interviewers: [{ name: 'Sam Lee', role: 'CTO' }] });
  const last = latestDebrief(dir);
  assert.equal(last.round, 2);
  assert.deepEqual(last.open_promises, ['Share the architecture diagram']);
  assert.deepEqual(last.interviewers, [{ name: 'Sam Lee', role: 'CTO' }]);
  assert.ok(last.md.endsWith('round-2.md'));
  assert.equal(listDebriefs(dir)[0].data.promises[0].done, true);
  const list = json(cli(ws, 'debrief', 'list', APP));
  assert.deepEqual(list.rounds.map((r) => [r.round, r.open_promises.length]), [[1, 0], [2, 1]]);
  assert.notEqual(cli(ws, 'debrief', APP, '--round', 'x').status, 0);
  assert.notEqual(cli(ws, 'debrief', APP, '--round', '3', '--on', '20.11.2026').status, 0);
});

// ---------------------------------------------------------------------------------------- upskill

test('requirementKeys: synonyms, technologies, languages, years and degrees normalise', () => {
  const k = (t) => requirementKeys(t).map((x) => x.key);
  assert.deepEqual(k('3+ years of K8s in production'), ['tech:kubernetes']);
  assert.deepEqual(k('Kubernetes'), ['tech:kubernetes']);
  assert.deepEqual(k('Golang'), ['tech:go']);
  assert.ok(!k('Experience with go-to-market strategy').includes('tech:go'), 'lower-case "go" is not Go');
  assert.deepEqual(k('Fluent German (C1 or above)'), ['language:german']);
  assert.deepEqual(k('Verhandlungssicheres Deutsch'), ['language:german']);
  assert.deepEqual(k('5+ years of professional experience'), ['years']);
  assert.deepEqual(k("Master's degree in Computer Science"), ['degree']);
  assert.deepEqual(k('Valid Swiss work permit'), ['eligibility']);
  assert.deepEqual(k('Stakeholder management'), k('strong stakeholders management'));
  assert.deepEqual(k('Apache Spark'), k('Spark'));
  assert.deepEqual(k('Spark and Kafka').sort(), ['tech:kafka', 'tech:spark']);
});

test('dossier upskill: ranks recurring gaps across scouts and applications; the matcher wins for the same role', () => {
  const ws = tmpWorkspace();
  const sd = path.join(ws, 'scouts', 'acme');
  fs.mkdirSync(path.join(sd, 'screen'), { recursive: true });
  fs.writeFileSync(path.join(sd, 'scout.json'), JSON.stringify({ company: 'Acme' }));
  fs.writeFileSync(path.join(sd, 'listings.json'), JSON.stringify({ items: [
    { id: 'j1', title: 'Platform Engineer' }, { id: 'j2', title: 'ML Engineer' }, { id: 'j3', title: 'SRE' }, { id: 'j4', title: 'AI Engineer' }] }));
  fs.writeFileSync(path.join(sd, 'screen', 'batch-1.json'), JSON.stringify({ jobs: [
    { id: 'j1', fit: 'good', score: 70, must_haves: [{ text: 'Kubernetes in production', status: 'partial' }, { text: 'Python', status: 'met' }] },
    { id: 'j2', fit: 'stretch', score: 45, must_haves: [{ text: '3+ years of K8s', status: 'missing' }, { text: 'Fluent German', status: 'missing' }] },
    { id: 'j3', fit: 'good', score: 60, must_haves: [{ text: 'Snowflake', status: 'missing' }] },
    { id: 'j4', fit: 'stretch', score: 40, must_haves: [{ text: 'Snowflake data warehouse', status: 'missing' }, { text: 'Fluent German (C1)', status: 'partial' }] },
  ] }));
  const sd2 = path.join(ws, 'scouts', 'beta');
  fs.mkdirSync(path.join(sd2, 'screen'), { recursive: true });
  fs.writeFileSync(path.join(sd2, 'scout.json'), JSON.stringify({ company: 'Beta AI' }));
  fs.writeFileSync(path.join(sd2, 'listings.json'), JSON.stringify({ items: [{ id: 'b1', title: 'Data Engineer' }] }));
  fs.writeFileSync(path.join(sd2, 'screen', 'b.json'), JSON.stringify({ jobs: [{ id: 'b1', fit: 'good', score: 65, must_haves: [{ text: 'Snowflake', status: 'missing' }] }] }));
  // An application for Acme's AI Engineer role: its match.json replaces the scout verdict.
  addApp(ws, '2026-12-01_acme_ai-engineer', {
    'job.json': { company: 'Acme', role: 'AI Engineer' },
    'match.json': { requirements: [{ id: 'm1', kind: 'must', text: 'Snowflake data warehouse', strength: 'none' }, { id: 'n1', kind: 'nice', text: 'Kubernetes', strength: 'none' }] },
  });
  const r = json(cli(ws, 'upskill'));
  assert.deepEqual(r.scanned, { scouts: 2, verdicts: 5, applications: 1, roles: 5, roles_with_gaps: 5 });
  assert.deepEqual(r.gaps.map((g) => g.label), ['Snowflake', 'Kubernetes']);
  const snow = r.gaps[0];
  assert.deepEqual({ roles: snow.roles, missing: snow.missing, unlocks: snow.unlocks, in_profile: snow.in_profile }, { roles: 3, missing: 3, unlocks: 3, in_profile: false });
  assert.ok(snow.examples.some((e) => e.source === 'app:2026-12-01_acme_ai-engineer'));
  const k8s = r.gaps[1];
  assert.deepEqual({ roles: k8s.roles, missing: k8s.missing, partial: k8s.partial, unlocks: k8s.unlocks, in_profile: k8s.in_profile }, { roles: 2, missing: 1, partial: 1, unlocks: 1, in_profile: true });
  assert.match(k8s.advice, /evidence/);
  assert.deepEqual(r.other.map((g) => g.key), [], 'German blocks only one role once the app replaced j4');
  assert.equal(json(cli(ws, 'upskill', '--min', '1')).other[0].key, 'language:german');
  assert.match(cli(ws, 'upskill', '--text').stdout, /Snowflake {2}— 3 role\(s\): 3 missing, 0 partial, unlocks 3/);
  assert.match(cli(tmpWorkspace(), 'upskill', '--text').stdout, /nothing screened yet/);
});

// ---------------------------------------------------------------------------------------- segment, gaps

const CHANGER = `version: 1
personal: { first_name: Alex, last_name: Example, email: alex@example.com, linkedin: alex-example }
experience:
  - id: school
    status: confirmed
    org: Example Secondary School
    titles: { en: [Mathematics Teacher] }
    start: 2016-09
    end: 2023-06
    bullets: [ { id: s1, en: [Taught 3 classes of 25 students.] } ]
  - id: tutor
    status: confirmed
    org: Example Tutoring
    titles: { en: [Private Tutor] }
    start: 2024-04
    end: 2024-12
education:
  - id: bsc
    status: confirmed
    degree: { en: BSc Mathematics }
    institution: Example University
    start: 2012-09
    end: 2016-06
projects:
  - id: sql-dash
    status: confirmed
    name: Grades dashboard
    start: 2025-03
    end: 2025-05
    links: [ { url: "https://github.com/alexexample/grades" } ]
    bullets: [ { id: p1, en: [Built a SQL and Python dashboard.] } ]
career_breaks:
  - id: break-2023
    start: 2023-07
    end: 2024-03
    reason: { en: Family care }
skills: { categories: [ { id: data, label: Data, items: [SQL, Python] } ] }
`;

function yamlOf(text) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-yaml-')), 'profile.yaml');
  fs.writeFileSync(f, text);
  return readYaml(f);
}

test('timelineGaps: gaps > 6 months, the career break that explains one, activity inside, ongoing gap', () => {
  const prof = yamlOf(CHANGER);
  const gaps = timelineGaps(prof, { now: '2026-06-15' });
  assert.deepEqual(gaps.map((g) => [g.from, g.to, g.months]), [['2023-07', '2024-03', 9], ['2025-01', 'present', 18]]);
  assert.deepEqual(gaps[0].explained_by, { id: 'break-2023', reason: 'Family care' });
  assert.ok(!gaps[0].framings.some((f) => f.startsWith('A one-line "Career break"')), 'explained: no break to add');
  assert.equal(gaps[1].ongoing, true);
  assert.deepEqual(gaps[1].in_profile_during, [{ ref: 'projects:sql-dash', name: 'Grades dashboard' }]);
  assert.ok(gaps[1].framings.some((f) => /never invent activity/.test(f)));
  assert.deepEqual(timelineGaps(profile(), { now: '2026-12-01' }).map((g) => [g.from, g.to]), [['2023-04', '2024-08']]);
});

test('detectSegment: stated segment wins; career change and returner are inferred from goals and dates', () => {
  const prof = yamlOf(CHANGER);
  assert.deepEqual(roleFamilies('Data Analyst'), ['data']);
  assert.deepEqual(roleFamilies('Mathematics Teacher'), ['teaching']);
  const r = detectSegment(prof, { goals: { roles: ['Data Analyst', 'BI Developer'] } }, { now: '2026-06-15' });
  assert.equal(r.segment, null);
  assert.equal(r.source, 'inferred');
  assert.deepEqual(r.inferred, ['career-change', 'returner']);
  const cc = r.hints.find((h) => h.kind === 'career-change');
  assert.equal(cc.evidence.overlap_share, 0);
  assert.match(r.set_with, /segment: career-change/);
  const s = detectSegment(prof, { segment: 'returner', goals: { roles: ['Data Analyst'] } }, { now: '2026-06-15' });
  assert.deepEqual(s.segment, ['returner']);
  assert.equal(s.source, 'preferences');
  assert.equal(s.set_with, null);
  // Same family → no career-change hint.
  assert.ok(!detectSegment(prof, { goals: { roles: ['Mathematics Teacher'] } }, { now: '2026-06-15' }).inferred.includes('career-change'));
});

test('dossier segment detect + gaps on the CLI; a career_breaks list keeps the profile valid', () => {
  const ws = tmpWorkspace({ profileYaml: CHANGER, prefs: 'goals: { roles: [Data Analyst] }\n' });
  const seg = json(cli(ws, 'segment', 'detect'));
  assert.ok(seg.inferred.includes('career-change'));
  assert.match(cli(ws, 'segment', 'detect', '--text').stdout, /career-change: target roles \(Data Analyst\) are data/);
  const g = json(cli(ws, 'gaps'));
  assert.equal(g.gaps[0].from, '2023-07');
  assert.match(g.rules, /The user decides what is shown/);
  assert.match(cli(ws, 'gaps', '--text').stdout, /2023-07 → 2024-03 {2}\(9 months\) {2}explained: career break — Family care/);
  const v = json(cli(ws, 'profile', 'validate'));
  assert.deepEqual(v.errors ?? [], []);
  assert.notEqual(cli(ws, 'segment', 'nope').status, 0);
});

// ---------------------------------------------------------------------------------------- verify-pack

test('LinkedIn export helpers: Positions.csv and its dates', () => {
  assert.equal(linkedinMonth('Nov 2025'), '2025-11');
  assert.equal(linkedinMonth('2023'), '2023');
  assert.equal(linkedinMonth(''), null);
  const rows = parsePositions('Company Name,Title,Description,Location,Started On,Finished On\nAcme Insurance,Engineer,"Built things, fast",Zurich,Nov 2025,\n');
  assert.deepEqual(rows, [{ company: 'Acme Insurance', title: 'Engineer', start: '2025-11', end: null }]);
});

test('dossier verify-pack: identity, links from integrity.json, public projects, LinkedIn dates, credentials', () => {
  const prof = fs.readFileSync(fixtureProfile, 'utf8')
    .replace('linkedin: alex-example', 'linkedin: "https://linkedin.com/in/alex-example"')
    + `awards:
  - id: aws-cert
    status: confirmed
    title: AWS Certified Cloud Practitioner
    org: Amazon Web Services
    date: 2026-02
`;
  const ws = tmpWorkspace({ profileYaml: prof.replace("links: [ { url: \"https://devpost.com/software/ember\" } ]", 'private: true') });
  const sel = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'app', 'selection.json'), 'utf8'));
  sel.sections.push({ key: 'awards', entries: [{ ref: 'awards:aws-cert' }] });
  const dir = addApp(ws, APP, {
    'selection.json': sel,
    'check.json': { metrics: { email: { used: 'alex@example.com' } } },
    'cv/extracted.txt': 'Alex Example\nZurich | +41 79 000 00 00 | alex@example.com\nExperience\n',
    'letter/extracted.txt': 'Alex Example\n+41 79 000 00 00 | alex.example@other.org\n',
    'integrity.json': { items: [{ id: 'links_resolve', status: 'warn', evidence: [
      { url: 'https://github.com/alexexample', ok: true, status: 200 },
      { url: 'https://github.com/alexexample/helper-plugin', ok: false, status: 404 }] }] },
  });
  fs.mkdirSync(path.join(ws, 'imports', 'linkedin'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'imports', 'linkedin', 'Positions.csv'),
    'Company Name,Title,Description,Location,Started On,Finished On\nAcme Insurance AG,Full Stack Engineer,,Zurich,Nov 2025,\nBeta AI,ML Intern,,Zurich,Jan 2023,Apr 2023\n');
  fs.writeFileSync(path.join(ws, 'imports', 'linkedin', 'Profile.csv'), 'First Name,Last Name,Headline\nAlex,Example,Engineer\n');

  const r = json(cli(ws, 'verify-pack', APP));
  const by = Object.fromEntries(r.items.map((i) => [i.id, i]));
  assert.equal(by.identity_profile.status, 'warn');
  assert.match(by.identity_profile.detail, /handle only/);
  assert.equal(by.identity_cv.status, 'pass');
  assert.equal(by.identity_letter.status, 'warn');
  assert.match(by.identity_letter.detail, /email alex@example\.com/);
  assert.equal(by.identity_linkedin.status, 'pass');
  assert.equal(by.links.status, 'warn');
  assert.match(by.links.detail, /helper-plugin \(404\)/);
  assert.ok(by.links.evidence.some((l) => l.status === 'not_checked'), 'links without a stored result stay unchecked');
  assert.equal(by.projects_public.status, 'pass', 'ember is marked private, helper has a link');
  assert.equal(by.dates_linkedin.status, 'warn');
  assert.match(by.dates_linkedin.detail, /Beta AI: CV 2023-01 – 2023-03, LinkedIn 2023-01 – 2023-04/);
  assert.doesNotMatch(by.dates_linkedin.detail, /Acme/);
  assert.equal(by.certifications.status, 'warn');
  assert.match(by.certifications.detail, /AWS Certified Cloud Practitioner/);
  assert.ok(r.summary.warn >= 4);
  const txt = cli(ws, 'verify-pack', APP, '--text').stdout;
  assert.match(txt, /^verifiability: \d+ pass, \d+ warn, \d+ not checked/);
  assert.match(txt, /fix: Add credential_url/);

  // Without the export, a project link or a credential: not_checked / warn, never a fetch.
  const ws2 = tmpWorkspace();
  addApp(ws2);
  const r2 = json(cli(ws2, 'verify-pack', APP));
  const by2 = Object.fromEntries(r2.items.map((i) => [i.id, i]));
  assert.equal(by2.dates_linkedin.status, 'not_checked');
  assert.equal(by2.links.status, 'not_checked');
  assert.equal(by2.identity_profile.status, 'pass');
  assert.equal(by2.certifications, undefined);
});
