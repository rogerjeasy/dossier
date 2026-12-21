// Writing lint, integrity report, screener score and per-bullet diff (design v0.3 §6).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readYaml, readJson } from '../scripts/lib/util.mjs';
import { coverage } from '../scripts/lib/keywords.mjs';
import { loadLintRules, lintTexts, lintSelection, lintLetter, mergeLint } from '../scripts/lib/lint.mjs';
import { integrityReport, checkLinks, linksOf, hiddenTexHits, unexplainedTokens, privateRepoHits } from '../scripts/lib/integrity.mjs';
import { screenerScore, bandOf } from '../scripts/lib/scoring.mjs';
import { archiveSelection, diffSelections, latestHistory } from '../scripts/lib/diff.mjs';
import { buildReport } from '../scripts/lib/report.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const fx = (...p) => path.join(here, 'fixtures', ...p);
const profile = () => readYaml(fx('workspace', 'profile', 'profile.yaml'));
const selection = () => readJson(fx('app', 'selection.json'));
const job = () => readJson(fx('app', 'job.json'));
const RULES = loadLintRules(null); // plugin defaults only
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-quality-'));
const rulesOf = (r) => r.findings.map((f) => f.rule);

// ---------------------------------------------------------------- lint

test('lint flags banned words but not technical phrases', () => {
  const r = lintTexts([
    { where: 'experience:x.a', text: 'Spearheaded a cutting edge platform and leveraged a robust pipeline.' },
    { where: 'experience:x.b', text: 'Built **dynamic pricing** models with robust regression on 3 datasets.' },
  ], { rules: RULES });
  const hits = r.findings.filter((f) => f.rule === 'banned_lexicon').map((f) => f.text.toLowerCase());
  assert.deepEqual(hits.sort(), ['cutting edge', 'leveraged', 'robust', 'spearheaded']);
  assert.ok(r.findings.every((f) => f.where === 'experience:x.a'));
  assert.equal(r.errors.length, 0);
  assert.ok(r.warnings[0].startsWith('experience:x.a: '));
});

test('placeholders are errors', () => {
  for (const t of ['Cut costs by XX% for [Company].', 'TODO add metric', 'Lorem ipsum dolor', 'Served <number> users', 'Grew revenue to $X']) {
    const r = lintTexts([{ where: 'projects:p.b', text: t }], { rules: RULES });
    assert.ok(r.errors.length >= 1, `${t}: ${JSON.stringify(r.findings)}`);
    assert.ok(r.findings.some((f) => f.rule === 'placeholders' && f.severity === 'error'));
  }
  assert.equal(lintTexts([{ where: 'x.y', text: 'Cut latency from 2 s to 300 ms (p95 < 1 s).' }], { rules: RULES }).errors.length, 0);
});

test('repeated opening verb, uniform rhythm and em-dash density are aggregate warnings', () => {
  const same = Array.from({ length: 6 }, (_, i) => ({ where: `experience:x.b${i}`, text: `Built the thing number ${i} for the team with care — fast.` }));
  const r = lintTexts(same, { rules: RULES });
  assert.ok(rulesOf(r).includes('repeated_opening_verb'));
  assert.ok(rulesOf(r).includes('uniform_length'));
  assert.equal(r.findings.filter((f) => f.rule === 'repeated_opening_verb').length, 1, 'one finding per verb, not per bullet');
  const dash = lintTexts([{ where: 'x.a', text: 'One — two — three' }, { where: 'x.b', text: 'Four — five' }], { rules: RULES });
  assert.ok(rulesOf(dash).includes('em_dash_density'));
  const varied = lintTexts([
    'Cut review time from hours to 5 minutes.', 'Shipped 833 passing tests with CI on two Python versions and one command to start 12 agents.',
    'Reduced runtime by 60% with torch.fft.', 'Enforced 74 policies across 34 tables, re-verified in CI on every push against cross-tenant leaks.',
    'Led model training.', 'Placed 2nd in the Observability Track with a 4-agent system on Google ADK and Gemini that flags silent regressions.',
  ].map((text, i) => ({ where: `x.v${i}`, text })), { rules: RULES });
  assert.ok(!rulesOf(varied).includes('uniform_length'));
  assert.ok(!rulesOf(varied).includes('repeated_opening_verb'));
});

test('context-free numbers: vague or missing measure warns, concrete measure or baseline passes', () => {
  const lint = (text) => rulesOf(lintTexts([{ where: 'x.a', text }], { rules: RULES })).includes('context_free_numbers');
  assert.ok(lint('Improved efficiency by 40% across the organisation.'));
  assert.ok(lint('Increased by 30%.'));
  assert.ok(lint('Achieved 3x improvement.'));
  assert.ok(!lint('Reduced runtime by 60% with frequency-domain processing.'));
  assert.ok(!lint('Filled fields 79% correctly (34 of 43 on our own labels).'));
  assert.ok(!lint('Cut p95 latency from 800 ms to 200 ms, 75% faster than the old service.'));
});

test('first person and weak phrases apply to bullets, not to the letter', () => {
  const b = lintTexts([{ where: 'experience:x.a', text: 'I worked on our billing service.' }], { rules: RULES });
  assert.ok(rulesOf(b).includes('first_person'));
  assert.ok(rulesOf(b).includes('weak_phrases'));
  const l = lintTexts([{ where: 'letter', text: 'At my last job I worked on our billing service.' }], { rules: RULES });
  assert.ok(!rulesOf(l).includes('first_person'));
  assert.ok(!rulesOf(l).includes('weak_phrases'));
});

test('lintLetter exempts wording quoted from the cited sources', () => {
  const letter = {
    paragraphs: ['Your goal of serving everyone up to world-class experts is why I apply.', 'I am passionate about agents.'],
    sources: [{ url: 'https://x', quote: 'from junior data scientists to the world class experts' }],
  };
  const r = lintLetter(letter, { rules: RULES });
  assert.deepEqual(r.findings.map((f) => f.text.toLowerCase()), ['passionate']);
  assert.equal(r.findings[0].where, 'letter');
  assert.match(r.findings[0].message, /paragraph 2/);
});

test('lintSelection walks bullets, summary and headline with <ref>.<bullet_id> locations', () => {
  const sel = selection();
  assert.equal(lintSelection(sel, { rules: RULES }).findings.length, 0, 'fixture is clean');
  sel.summary = 'Results-driven engineer.';
  sel.sections[0].entries[0].bullets[0].text = 'Spearheaded [X] agents.';
  const r = lintSelection(sel, { rules: RULES });
  assert.ok(r.findings.some((f) => f.where === 'summary' && f.rule === 'banned_lexicon'));
  assert.ok(r.findings.some((f) => f.where === 'experience:acme.acme-agents' && f.rule === 'placeholders'));
  assert.deepEqual(mergeLint(r, null).errors, r.errors);
});

test('user lint-rules.yaml adds/removes words, changes thresholds and disables rules', () => {
  const ws = tmp();
  fs.mkdirSync(path.join(ws, 'profile'));
  fs.writeFileSync(path.join(ws, 'profile', 'lint-rules.yaml'), [
    'disable: [em_dash_density]',
    'rules:',
    '  banned_lexicon:',
    '    add: [synergise, { term: crushed, except_before: [ice] }]',
    '    remove: [robust]',
    '  uniform_length: { min_cv: 0.9, min_bullets: 2 }',
    '  my_words: { severity: error, terms: [ninja], message: "house style" }',
  ].join('\n'));
  const rules = loadLintRules(ws);
  assert.equal(rules.em_dash_density.enabled, false);
  assert.equal(rules.sources.length, 2);
  const r = lintTexts([
    { where: 'x.a', text: 'A robust plan to synergise — crushed — the ninja way.' },
    { where: 'x.b', text: 'Crushed ice twice — as one does.' },
  ], { rules });
  const words = r.findings.filter((f) => ['banned_lexicon', 'my_words'].includes(f.rule)).map((f) => f.text.toLowerCase());
  assert.deepEqual(words.sort(), ['crushed', 'ninja', 'synergise']);
  assert.ok(r.errors.some((e) => e.includes('ninja')));
  assert.ok(rulesOf(r).includes('uniform_length'));
  assert.ok(!rulesOf(r).includes('em_dash_density'));
});

// ---------------------------------------------------------------- scoring

test('screener bands and A–D grades', () => {
  assert.deepEqual([39, 40, 59, 60, 70, 71].map(bandOf), ['low', 'sweet-spot', 'sweet-spot', 'high', 'high', 'stuffing-risk']);
  const cov = coverage('Python FastAPI agentic React Azure', job(), 'en');
  let s = screenerScore({ coverage: cov, job: job() });
  assert.equal(s.must_have.total, 3);
  assert.equal(s.must_have.covered, 2);
  assert.deepEqual(s.must_have.missing, ['Kubernetes in production']);
  assert.equal(s.grade, 'C');
  assert.equal(s.key_terms_pct, 80);
  assert.equal(s.band, 'stuffing-risk');
  assert.ok(s.notes.some((n) => /estimate/i.test(n)));
  assert.equal(s.weights.grade.nice_to_have_for_a, 0.5);

  s = screenerScore({ coverage: coverage('Python FastAPI agentic Kubernetes', job(), 'en'), job: job() });
  assert.equal(s.grade, 'B'); // all must-haves, Go (nice) missing
  s = screenerScore({ coverage: coverage('Python FastAPI agentic Kubernetes Go', job(), 'en'), job: job() });
  assert.equal(s.grade, 'A');
  s = screenerScore({ coverage: coverage('nothing relevant', job(), 'en'), job: job() });
  assert.equal(s.grade, 'D');
  assert.equal(s.band, 'low');
});

test('judgment must-haves are excluded from the grade', () => {
  const j = { must_haves: [{ id: 'm1', text: 'Python', terms: ['Python'] }, { id: 'm2', text: 'Great communicator', check: 'judgment' }], key_terms: ['Python', 'Go'] };
  const s = screenerScore({ coverage: coverage('Python', j, 'en'), job: j });
  assert.equal(s.must_have.total, 1);
  assert.deepEqual(s.must_have.judgment, ['Great communicator']);
  assert.equal(s.grade, 'A');
  assert.equal(s.band, 'sweet-spot');
});

// ---------------------------------------------------------------- diff

test('diffSelections aligns by bullet id, then by entry wording', () => {
  const prev = selection();
  const cur = selection();
  const acme = cur.sections[0].entries[0];
  acme.bullets[0].text = 'Built a centralized **agentic platform** for reliability and reuse of AI agents across 6 teams.';
  acme.bullets[1] = { from: 'acme-fullstack-2', text: 'Developed full-stack features in React and FastAPI following best practices.' };
  acme.title = 'Full Stack Engineer';
  cur.sections[0].entries[1].bullets = [];
  cur.sections[0].entries.push({ ref: 'experience:gamma', bullets: [{ from: 'g-1', text: 'New thing.' }] });
  cur.summary = 'Changed summary.';
  cur.sections.find((s) => s.key === 'skills').rows[0].items.push('Rust');
  const d = diffSelections(prev, cur);
  const at = (ref, id) => d.changes.find((c) => c.ref === ref && c.bullet_id === id);
  assert.equal(at('experience:acme', 'acme-agents').kind, 'changed');
  assert.equal(at('experience:acme', 'acme-agents').source, 'acme-agents');
  const paired = at('experience:acme', 'acme-fullstack-2');
  assert.equal(paired.kind, 'changed', 'reworded bullet with a new source id pairs by wording');
  assert.equal(paired.previous_source, 'acme-fullstack');
  assert.equal(at('experience:beta', 'beta-train').kind, 'removed');
  assert.equal(at('experience:gamma', 'g-1').kind, 'added');
  assert.ok(d.changes.some((c) => c.field === 'title' && c.before === 'Full Stack Engineer – Claims Automation & AI'));
  assert.ok(d.changes.some((c) => c.field === 'summary' && c.kind === 'changed'));
  assert.ok(d.changes.some((c) => c.section === 'skills' && c.after.endsWith('Rust')));
  assert.equal(d.unchanged, 2); // helper-1, ember-1
  assert.deepEqual(diffSelections(prev, prev).changes, []);
});

test('archiveSelection numbers versions and skips identical snapshots', () => {
  const app = tmp();
  const sel = selection();
  fs.writeFileSync(path.join(app, 'selection.json'), JSON.stringify(sel));
  assert.equal(latestHistory(app), null);
  let a = archiveSelection(app);
  assert.equal(a.version, 1);
  assert.ok(fs.existsSync(path.join(app, 'history', 'v1-selection.json')));
  // Same content with keys in another order is still identical.
  const { lang, ...rest } = sel;
  fs.writeFileSync(path.join(app, 'selection.json'), JSON.stringify({ ...rest, lang }));
  a = archiveSelection(app);
  assert.equal(a.skipped, true);
  assert.equal(a.version, 1);
  fs.writeFileSync(path.join(app, 'history', 'v4-selection.pre-review.json'), JSON.stringify(sel));
  sel.summary = 'Edited.';
  fs.writeFileSync(path.join(app, 'selection.json'), JSON.stringify(sel));
  a = archiveSelection(app);
  assert.equal(a.version, 5);
  assert.equal(latestHistory(app).selection.summary, 'Edited.');
});

// ---------------------------------------------------------------- integrity

test('hidden-text constructs in .tex are found', () => {
  const tex = [
    '\\definecolor{paper}{HTML}{FFFFFF}',
    '\\textcolor{white}{python kubernetes}',
    '{\\color{paper} hidden}',
    '{\\fontsize{2pt}{2pt}\\selectfont tiny}',
    '\\phantom{ghost}',
    '% \\color{white} in a comment is fine',
    '{\\fontsize{9pt}{1em}\\selectfont fine}',
  ].join('\n');
  const hits = hiddenTexHits(tex);
  assert.ok(hits.some((h) => h.what === 'white text colour' && h.line === 2));
  assert.ok(hits.some((h) => /paper/.test(h.what)));
  assert.ok(hits.some((h) => /2pt/.test(h.what)));
  assert.ok(hits.some((h) => /phantom/.test(h.what)));
  assert.equal(hits.filter((h) => h.line === 6 || h.line === 7).length, 0);
  assert.deepEqual(hiddenTexHits('\\cvsection{Experience} \\textbf{Built} it'), []);
});

test('extracted words absent from the source are reported; glued pairs are not', () => {
  const tex = '\\cventry{Engineer}{Acme \\& Co}{Zurich}{2024}{\\item Built \\textbf{agents} at \\href{https://x.io/a}{x.io/a}}';
  assert.deepEqual(unexplainedTokens('Engineer Acme & Co Zurich 2024 Built agents at x.io/a', tex), []);
  assert.deepEqual(unexplainedTokens('Engineer AcmeCo Zurich', tex), []);
  assert.deepEqual(unexplainedTokens('Engineer Kubernetes Zurich', tex), ['kubernetes']);
});

test('integrityReport: pass on the fixture, per-bullet trace, failures and warnings', () => {
  const p = profile();
  let r = integrityReport({ selection: selection(), profile: p, job: job(), answers: {} });
  const byId = (id) => r.items.find((i) => i.id === id);
  assert.equal(r.pass, true);
  assert.equal(byId('bullets_traced').status, 'pass');
  assert.equal(byId('bullets_traced').evidence.length, 5);
  assert.deepEqual(Object.keys(byId('bullets_traced').evidence[0]).slice(0, 5), ['where', 'ref', 'bullet_id', 'source', 'ok']);
  assert.equal(byId('hidden_text_source').status, 'not_checked');
  assert.equal(byId('links_resolve').status, 'not_checked');

  const bad = selection();
  bad.sections[0].entries[0].title = 'Head of AI';
  bad.sections[0].entries[0].bullets[0] = { from: 'nope', text: 'Built an agent platform across 40 teams.' };
  bad.sections[0].entries[0].bullets[1].text = 'Developed full-stack features in React and FastAPI for 99 users.';
  bad.sections[0].entries[1].bullets[0] = { from: 'beta-train', text: 'Led training of emotion models with PyTorch.' };
  const answers = { user_edits: { 'experience:beta.beta-train': 'Led training of emotion models with PyTorch.' } };
  r = integrityReport({ selection: bad, profile: p, job: job(), answers, privateHits: [{ repo: 'alexexample/secret', match: 'secret' }],
    links: [{ url: 'https://a', ok: true, status: 200 }, { url: 'https://b', ok: false, status: 404 }] });
  assert.equal(r.pass, false);
  const trace = byId('bullets_traced');
  assert.equal(trace.status, 'fail');
  assert.equal(trace.evidence.find((t) => t.bullet_id === 'nope').ok, false);
  assert.equal(trace.evidence.find((t) => t.bullet_id === 'beta-train').source, 'user_edit');
  assert.equal(byId('numbers_sourced').status, 'fail');
  assert.ok(['warn', 'fail'].includes(byId('titles').status));
  assert.equal(byId('titles').evidence[0].stored, false);
  assert.equal(byId('private_names').status, 'fail');
  assert.equal(byId('links_resolve').status, 'warn');
  assert.equal(r.summary.fail >= 3, true);

  r = integrityReport({ selection: selection(), profile: p, privateHits: null });
  assert.equal(byId('private_names').status, 'not_checked');
});

test('integrityReport reads resume.tex and the extracted text', () => {
  const dir = tmp();
  const texPath = path.join(dir, 'resume.tex');
  fs.writeFileSync(texPath, '\\cvsection{Experience}\\cventry{Engineer}{Acme}{Zurich}{2024}{}\n{\\color{white} kubernetes}');
  const r = integrityReport({ texPath, rawText: 'Experience Engineer Acme Zurich 2024 kubernetes snowflake', selection: selection(), profile: profile() });
  assert.equal(r.items.find((i) => i.id === 'hidden_text_source').status, 'fail');
  const t = r.items.find((i) => i.id === 'text_matches_source');
  assert.equal(t.status, 'fail');
  assert.deepEqual(t.evidence, ['snowflake']);
});

test('private repo hits: owner/name, URL, bare name unless a confirmed entry', () => {
  const repos = [{ private: true, full_name: 'alexexample/secret-sauce', name: 'secret-sauce' }, { private: true, nameWithOwner: 'org/helper', name: 'helper' }, { private: false, full_name: 'alexexample/open' }];
  assert.equal(privateRepoHits('see github.com/alexexample/secret-sauce', repos, profile()).length, 1);
  assert.equal(privateRepoHits('Built Secret Sauce for fun', repos, profile()).length, 1);
  assert.equal(privateRepoHits('Built helper and open', repos, profile()).length, 0, 'helper is a confirmed profile entry id');
});

test('linksOf lists only links the CV prints', () => {
  const sel = selection();
  assert.deepEqual(linksOf(sel, profile()), ['https://github.com/alexexample', 'https://www.linkedin.com/in/alex-example',
    'https://github.com/alexexample/helper-plugin', 'https://devpost.com/software/ember']);
  sel.header.include.linkedin = false;
  sel.summary = 'See https://alex.example.com/demo.';
  const l = linksOf(sel, profile(), { tex: '\\href{mailto:a@b.c}{a} \\href{https://x.io/y\\%20z}{x}' });
  assert.ok(!l.some((u) => u.includes('linkedin')));
  assert.ok(l.includes('https://alex.example.com/demo'));
  assert.ok(l.includes('https://x.io/y%20z'));
  assert.ok(!l.some((u) => u.startsWith('mailto')));
});

test('checkLinks: ok / broken / not_checked, never throws', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/ok') { res.writeHead(200); res.end('ok'); return; }
    if (req.url === '/head-refused') { res.writeHead(req.method === 'HEAD' ? 405 : 200); res.end(); return; }
    if (req.url === '/bot') { res.writeHead(999); res.end(); return; }
    if (req.url === '/slow') { setTimeout(() => { res.writeHead(200); res.end(); }, 1500); return; }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const r = await checkLinks([`${base}/ok`, `${base}/missing`, `${base}/head-refused`, `${base}/bot`, `${base}/slow`, 'http://127.0.0.1:1/closed', 'mailto:x@y.z'], { timeoutMs: 500 });
    const by = Object.fromEntries(r.map((x) => [x.url.replace(base, ''), x]));
    assert.equal(by['/ok'].ok, true);
    assert.equal(by['/missing'].ok, false);
    assert.equal(by['/missing'].status, 404);
    assert.equal(by['/head-refused'].ok, true);
    assert.equal(by['/bot'].ok, null);
    assert.equal(by['/slow'].status, 'not_checked');
    assert.equal(by['http://127.0.0.1:1/closed'].status, 'not_checked');
    assert.equal(by['mailto:x@y.z'].status, 'not_checked');
  } finally { server.close(); }
  assert.deepEqual(await checkLinks([]), []);
});

// ---------------------------------------------------------------- report + CLI

function appWithCheck() {
  const app = tmp();
  for (const f of ['selection.json', 'job.json', 'letter.json']) fs.copyFileSync(fx('app', f), path.join(app, f));
  const text = 'Python FastAPI agentic React Azure';
  fs.writeFileSync(path.join(app, 'check.json'), JSON.stringify({ pass: true, errors: [], warnings: [], metrics: { pages: 2, paper: 'a4' }, coverage: coverage(text, job(), 'en') }));
  return app;
}

test('report.md gains screener, integrity and lint sections (computed when check.json lacks them)', () => {
  const prev = process.env.DOSSIER_WORKSPACE;
  process.env.DOSSIER_WORKSPACE = fx('workspace');
  try {
    const app = appWithCheck();
    const md = buildReport(app);
    assert.match(md, /## Screener view \(estimate\)/);
    assert.match(md, /\*\*Grade C\*\*/);
    assert.match(md, /must-haves \*\*2\/3\*\*/);
    assert.match(md, /stuffing-risk/);
    assert.match(md, /## Integrity report/);
    assert.match(md, /Every bullet traces to a profile entry/);
    assert.match(md, /## Writing lint/);

    // Stored fields win over recomputation.
    const check = readJson(path.join(app, 'check.json'));
    check.score = { ...screenerScore({ coverage: check.coverage, job: job() }), grade: 'B' };
    check.lint = { findings: [{ rule: 'banned_lexicon', severity: 'warning', where: 'summary', text: 'passionate', message: 'AI-voice / buzzword: "passionate"' }], errors: [], warnings: ['summary: x'] };
    check.integrity = { pass: false, summary: { pass: 0, fail: 1, warn: 0, not_checked: 0 }, items: [{ id: 'hidden_text_source', label: 'No hidden text', status: 'fail', detail: 'white text' }] };
    fs.writeFileSync(path.join(app, 'check.json'), JSON.stringify(check));
    const md2 = buildReport(app);
    assert.match(md2, /\*\*Grade B\*\*/);
    assert.match(md2, /❌ \*\*Failed\*\*/);
    assert.match(md2, /`summary` — AI-voice/);
  } finally {
    if (prev === undefined) delete process.env.DOSSIER_WORKSPACE; else process.env.DOSSIER_WORKSPACE = prev;
  }
});

function cli(...args) {
  const r = spawnSync('node', [path.join(root, 'scripts', 'dossier.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, DOSSIER_WORKSPACE: fx('workspace') } });
  if (r.status !== 0) throw new Error(`dossier ${args.join(' ')} failed:\n${r.stderr}`);
  return r.stdout.trim().startsWith('{') ? JSON.parse(r.stdout) : r.stdout;
}

test('CLI: lint, integrity, score, diff', () => {
  const app = appWithCheck();
  const lint = cli('lint', app);
  assert.equal(lint.pass, true);
  assert.equal(lint.counts.errors, 0);
  assert.ok(lint.letter);

  const integ = cli('integrity', app);
  assert.equal(integ.pass, true);
  assert.ok(fs.existsSync(path.join(app, 'integrity.json')));
  assert.ok(readJson(path.join(app, 'integrity.json')).items.length >= 10);

  const score = cli('score', app);
  assert.equal(score.grade, 'C');
  assert.equal(score.source, 'check.json');

  assert.equal(cli('diff', app).from, null);
  archiveSelection(app);
  const sel = readJson(path.join(app, 'selection.json'));
  sel.sections[0].entries[0].bullets[0].text = 'Rewritten bullet about the agentic engineering platform across 6 teams.';
  fs.writeFileSync(path.join(app, 'selection.json'), JSON.stringify(sel));
  const d = cli('diff', app);
  assert.equal(d.from.version, 1);
  assert.equal(d.counts.changed, 1);
  assert.equal(d.changes[0].bullet_id, 'acme-agents');
  assert.match(cli('diff', app, '--from', '1', '--text'), /~ experience:acme\.acme-agents/);
});

test('integrity names a title glued to its team (v0.3 §5.1)', () => {
  const p = profile();
  const acme = p.experience.find((e) => e.id === 'acme');
  acme.titles = { en: ['Full Stack Engineer'] };
  acme.team = { en: 'Claims Automation & AI' };
  const sel = selection();
  sel.sections[0].entries[0].title = 'Full Stack Engineer Claims Automation & AI';
  const t = integrityReport({ selection: sel, profile: p }).items.find((i) => i.id === 'titles');
  assert.notEqual(t.status, 'pass');
  assert.match(t.evidence[0].note, /title and team run together/);
});
