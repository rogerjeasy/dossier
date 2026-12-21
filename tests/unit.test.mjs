// Unit tests for the deterministic helpers (no LaTeX needed).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { esc, rich, link } from '../scripts/lib/latex.mjs';
import { formatRange, formatYm, formatFullDate, parseYm } from '../scripts/lib/dates.mjs';
import { rulesFor } from '../scripts/lib/countries.mjs';
import { norm, hasTerm, coverage } from '../scripts/lib/keywords.mjs';
import { checkSelection, numbersIn } from '../scripts/lib/guardrails.mjs';
import { validateProfile } from '../scripts/lib/profile.mjs';
import { guessLang, timelineCheck } from '../scripts/lib/checks.mjs';
import { readYaml, readJson, loc } from '../scripts/lib/util.mjs';
import { detex, readArgs } from '../scripts/lib/import-tex.mjs';
import { parseAgentMd } from '../scripts/lib/codex-agents.mjs';
import { extractUrls, cleanReadme, scanGithub } from '../scripts/lib/github.mjs';
import { xyzCoverage, yearsFromSelection, matchScore } from '../scripts/lib/xyz.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fx = (...p) => path.join(here, 'fixtures', ...p);
const profile = () => readYaml(fx('workspace', 'profile', 'profile.yaml'));
const selection = () => readJson(fx('app', 'selection.json'));
const job = () => readJson(fx('app', 'job.json'));

test('esc escapes LaTeX specials and converts ASCII dashes', () => {
  assert.equal(esc('R&D 50% #1 a_b {x} ~ ^'), 'R\\&D 50\\% \\#1 a\\_b \\{x\\} \\textasciitilde{} \\textasciicircum{}');
  assert.equal(esc('a -- b --- c'), 'a – b — c');
});

test('rich keeps spaces around bold markup', () => {
  assert.equal(rich('Built **RAG & search** fast'), 'Built \\textbf{RAG \\& search} fast');
});

test('link prints the URL itself', () => {
  assert.equal(link('https://www.github.com/x/y/'), '\\href{https://www.github.com/x/y/}{github.com/x/y}');
});

test('dates format per country', () => {
  assert.equal(formatRange('2025-11', 'present', 'MM.YYYY', 'en'), '11.2025 – Present');
  assert.equal(formatRange('2023-01', '2023-03', 'MM/YYYY', 'fr'), '01/2023 – 03/2023');
  assert.equal(formatYm('2024-09', 'Mon YYYY', 'en'), 'Sep 2024');
  assert.equal(formatYm('present', 'MM/YYYY', 'fr'), "Aujourd'hui");
  assert.equal(formatFullDate('2026-10-28', 'long', 'de'), '28. Oktober 2026');
  assert.equal(formatFullDate('2026-10-01', 'long', 'fr'), '1er octobre 2026');
  assert.equal(formatFullDate('2026-10-28', 'long-us', 'en'), 'October 28, 2026');
  assert.throws(() => parseYm('June 2024'));
});

test('country rules resolve region > country > default', () => {
  const ch = rulesFor('CH', 'CH-FR');
  assert.equal(ch.personal.photo, 'expected');
  assert.equal(ch.letter_style, 'fr-formal');
  assert.equal(ch.date_format, 'MM/YYYY');
  assert.equal(rulesFor('GB').code, 'UK');
  assert.equal(rulesFor('US').paper, 'letter');
  assert.equal(rulesFor('DE').personal.photo, 'optional');
  const unknown = rulesFor('JP');
  assert.equal(unknown.known, false);
  assert.equal(unknown.personal.photo, 'omit');
});

test('term matching is whole-word and separator-insensitive', () => {
  const t = norm('Built with Node.js, GitHub-Actions and C++; using LLMs.');
  assert.ok(hasTerm(t, 'Node.js'));
  assert.ok(hasTerm(t, 'nodejs'));
  assert.ok(hasTerm(t, 'GitHub Actions'));
  assert.ok(hasTerm(t, 'C++'));
  assert.ok(hasTerm(t, 'LLM'));
  assert.ok(!hasTerm(t, 'Go'));
  assert.ok(!hasTerm(norm('Google Cloud'), 'Go'));
});

test('coverage reports must-haves and key terms', () => {
  const c = coverage('Python and FastAPI. Agentic platform. React on Azure.', job(), 'en');
  assert.equal(c.scores.must_have_pct, 67); // Kubernetes missing
  assert.deepEqual(c.key_terms.missing, ['LLM']);
});

test('fixture profile validates', () => {
  const r = validateProfile(profile());
  assert.deepEqual(r.errors, []);
});

test('validator catches bad data', () => {
  const p = profile();
  p.experience[0].start = 'June 2024';
  p.experience.push({ ...p.experience[1] });
  p.personal.date_of_birth = '04.10.1996';
  const r = validateProfile(p);
  assert.ok(r.errors.some((e) => e.includes('Unrecognised date')));
  assert.ok(r.errors.some((e) => e.includes('duplicate id')));
  assert.ok(r.errors.some((e) => e.includes('date_of_birth')));
});

test('truth guardrails pass the honest fixture selection', () => {
  const r = checkSelection({ selection: selection(), profile: profile(), job: job(), answers: {} });
  assert.deepEqual(r.errors, []);
});

test('truth guardrails catch an injected technology, number and foreign bullet', () => {
  const s = selection();
  s.sections[0].entries[0].bullets[0].text = 'Built an agentic platform on Kubernetes serving 40 teams.';
  s.sections[0].entries[1].bullets[0].from = 'acme-agents';
  const r = checkSelection({ selection: s, profile: profile(), job: job(), answers: {} });
  assert.ok(r.errors.some((e) => e.includes('"Kubernetes"')), r.errors.join('\n'));
  assert.ok(r.errors.some((e) => e.includes('number "40"')));
  assert.ok(r.errors.some((e) => e.includes('source bullet "acme-agents" not in this entry')));
  assert.ok(r.warnings.some((w) => w.includes('dropped metric "6"')));
});

test('a gap answer legitimises a technology only inside its own entry', () => {
  const s = selection();
  s.sections[0].entries[0].bullets.push({ from: 'gap:g1', text: 'Deployed services on Kubernetes (AKS).' });
  const answers = { gap_answers: [{ id: 'g1', has: true, entry_ref: 'experience:acme', text: 'Deployed services on Kubernetes (AKS).', skill: 'Kubernetes' }] };
  assert.deepEqual(checkSelection({ selection: s, profile: profile(), job: job(), answers }).errors, []);
  s.sections[0].entries[1].bullets[0].text = 'Led training of emotion models with PyTorch on Kubernetes.';
  assert.ok(checkSelection({ selection: s, profile: profile(), job: job(), answers }).errors.some((e) => e.includes('experience:beta') && e.includes('Kubernetes')));
});

test('skills must exist in the profile', () => {
  const s = selection();
  s.sections.find((x) => x.key === 'skills').rows[0].items.push('Rust');
  const r = checkSelection({ selection: s, profile: profile(), job: job(), answers: {} });
  assert.ok(r.errors.some((e) => e.includes('"Rust"')));
});

test('unconfirmed or never-use entries are rejected', () => {
  const p = profile();
  p.experience[1].status = 'unreviewed';
  p.projects[0].use = 'never';
  const r = checkSelection({ selection: selection(), profile: p, job: job(), answers: {} });
  assert.ok(r.errors.some((e) => e.includes('experience:beta') && e.includes('not confirmed')));
  assert.ok(r.errors.some((e) => e.includes('projects:helper') && e.includes('never')));
});

test('numbersIn normalises', () => {
  assert.deepEqual(numbersIn('cut 50 % and 2,5x, three teams'), ['50%', '2.5', 'three']);
});

test('guessLang', () => {
  assert.equal(guessLang('Built a platform for the team and deployed it with Docker'), 'en');
  assert.equal(guessLang("Conception d'une plateforme pour les équipes avec des agents"), 'fr');
  assert.equal(guessLang('Entwicklung der Plattform für die Teams mit Python und Docker'), 'de');
  assert.equal(guessLang('Python'), null);
});

test('timeline gap is an error when a confirmed entry could fill it', () => {
  const p = profile();
  p.experience.push({ id: 'filler', status: 'confirmed', org: 'Uni', titles: { en: ['RA'] }, start: '2023-04', end: '2024-08' });
  const errors = [];
  const warnings = [];
  timelineCheck(selection(), p, rulesFor('CH'), errors, warnings);
  assert.ok(errors.some((e) => e.includes('experience:filler')), errors.join());
  const e2 = [];
  const w2 = [];
  timelineCheck(selection(), profile(), rulesFor('CH'), e2, w2);
  assert.equal(e2.length, 0);
  assert.equal(w2.length, 1);
  const e3 = [];
  timelineCheck(selection(), p, rulesFor('US'), e3, []);
  assert.equal(e3.length, 0);
});

test('detex and readArgs handle Awesome-CV markup', () => {
  const links = [];
  assert.equal(detex('{\\href{https://a.b/c\\#x}{\\textcolor{linkblue}{\\textbf{Ember}}}} --- 2nd Place \\& more \\textasciitilde50\\%', links), 'Ember — 2nd Place & more 50%');
  assert.equal(links[0].url, 'https://a.b/c#x');
  const r = readArgs('{a}{b {c}} {d}', 0, 3);
  assert.deepEqual(r.args, ['a', 'b {c}', 'd']);
});

test('loc falls back to English', () => {
  assert.equal(loc({ en: 'Single', fr: 'Célibataire' }, 'de'), 'Single');
  assert.equal(loc('plain', 'fr'), 'plain');
});

test('agent files parse and name matches file', async () => {
  const fs = await import('node:fs');
  const dir = path.join(here, '..', 'agents');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));
  assert.equal(files.length, 13);
  for (const f of files) {
    const { fm, body } = parseAgentMd(fs.readFileSync(path.join(dir, f), 'utf8'));
    assert.equal(`${fm.name}.md`, f);
    assert.ok(fm.description.length > 40, f);
    assert.ok(body.length > 400, f);
  }
});

test('skills have name + description frontmatter', async () => {
  const fs = await import('node:fs');
  const dir = path.join(here, '..', 'skills');
  for (const s of fs.readdirSync(dir)) {
    const src = fs.readFileSync(path.join(dir, s, 'SKILL.md'), 'utf8');
    assert.match(src, new RegExp(`^---\\nname: ${s}\\ndescription: .{60,}\\n---\\n`), s);
  }
});

test('GitHub URL extraction keeps own live demos, drops other projects\' docs and images', () => {
  const md = 'Live: https://prism-pi.vercel.app. Docs https://langchain-ai.github.io/langgraph/ and '
    + 'https://alexexample.github.io/lumen/ ![x](https://x.vercel.app/shot.png) https://devpost.com/software/ember';
  const u = extractUrls(md, 'alexexample');
  assert.deepEqual(u.live, ['https://prism-pi.vercel.app', 'https://alexexample.github.io/lumen/']);
  assert.deepEqual(u.showcase, ['https://devpost.com/software/ember']);
  const clean = cleanReadme('# T\n<img src="a"> ![b](c) <!-- x -->\n\n\n\nBody <b>bold</b>');
  assert.match(clean, /^# T\s+Body bold$/);
  assert.doesNotMatch(clean, /<|!\[|\n{3}/);
});

// Fake GitHub API: records requested paths, serves a repo list and per-repo README/languages.
function fakeGithub(list) {
  const calls = [];
  const api = async (p) => {
    calls.push(p);
    if (/^(users\/[^/]+|user)\/repos\?/.test(p)) return /page=1(&|$)/.test(p) ? list : [];
    if (p.endsWith('/languages')) return { TypeScript: 1 };
    if (p.endsWith('/readme')) return { content: Buffer.from('# Readme').toString('base64'), encoding: 'base64' };
    throw new Error(`unexpected ${p}`);
  };
  return { api, calls };
}
const repo = (owner, name, priv, pushed) => ({
  id: name.length, node_id: `R_${name}`, name, full_name: `${owner}/${name}`, owner: { login: owner },
  private: priv, fork: false, archived: false, html_url: `https://github.com/${owner}/${name}`,
  pushed_at: pushed, created_at: '2026-01-01T00:00:00Z', topics: [], language: 'TypeScript',
});
const repoList = () => [
  repo('alexexample', 'open', false, '2026-11-01T00:00:00Z'),
  repo('alexexample', 'secret', true, '2026-11-09T00:00:00Z'),
  repo('acme', 'team-app', true, '2026-11-05T00:00:00Z'),
];

test('GitHub scan sees private, org and collaborator repos when signed in as the user', async () => {
  const { api, calls } = fakeGithub(repoList());
  const data = await scanGithub({ user: 'alexexample', api, login: 'alexexample' });
  assert.match(calls[0], /^user\/repos\?affiliation=owner,collaborator,organization_member&visibility=all&/);
  assert.deepEqual(data.repos.map((r) => r.name), ['secret', 'team-app', 'open']);
  const team = data.repos.find((r) => r.name === 'team-app');
  assert.equal(team.full_name, 'acme/team-app');
  assert.equal(team.owner, 'acme');
  assert.equal(team.owned, false);
  assert.equal(team.private, true);
  assert.equal(team.id, 'R_team-app');
  assert.ok(calls.includes('repos/acme/team-app/readme'), 'per-repo calls use the real owner');
  assert.equal(data.includes_private, true);
});

test('GitHub scan --public-only drops private repos; another account falls back to the public list', async () => {
  const pub = await scanGithub({ user: 'alexexample', api: fakeGithub(repoList()).api, login: 'alexexample', includePrivate: false });
  assert.deepEqual(pub.repos.map((r) => r.name), ['open']);
  assert.equal(pub.includes_private, false);
  const { api, calls } = fakeGithub(repoList().filter((r) => !r.private));
  const other = await scanGithub({ user: 'alexexample', api, login: 'someone-else' });
  assert.match(calls[0], /^users\/alexexample\/repos\?/);
  assert.equal(other.includes_private, false);
});

test('years requirements are computed from dates, judgment ones are never keyword-covered', () => {
  const job = { must_haves: [
    { id: 'm1', text: '2+ years engineering', check: 'years', years_min: 2 },
    { id: 'm2', text: 'high-growth company experience', check: 'judgment' },
    { id: 'm3', text: 'Python', terms: ['Python'] },
  ] };
  const sel = selection();
  const years = yearsFromSelection(sel, profile(), 'professional');
  assert.ok(years > 0.5 && years < 2, `years=${years}`); // acme 2025-11..now + beta 3 months
  const c = coverage('Python and infrastructure for high-growth companies', job, 'en', { yearsOf: () => years });
  assert.equal(c.must_haves[0].covered, false);
  assert.equal(c.must_haves[1].covered, null);
  assert.equal(c.must_haves[2].covered, true);
  assert.equal(c.scores.must_have_pct, 50); // judgment excluded from the denominator
  assert.equal(c.scores.judgment_requirements, 1);
});

test('XYZ coverage flags bullets without a measurable Y', () => {
  const x = xyzCoverage(selection());
  assert.equal(x.bullets, 5);
  assert.deepEqual(x.missing, ['experience:acme#acme-fullstack', 'experience:beta#beta-train']);
  assert.equal(x.pct, 60);
});

test('match score is explainable and bounded', () => {
  const sel = selection();
  const c = coverage('Python FastAPI agentic React Azure', job(), 'en');
  const m = matchScore({ coverage: c, selection: sel, profile: profile(), job: job(), text: 'alex@example.com' });
  assert.ok(m.total >= 0 && m.total <= 100);
  assert.deepEqual(Object.values(m.parts).reduce((a, p) => a + p.weight, 0), 100);
  assert.equal(m.parts.section_completeness.value, 100);
  assert.equal(m.parts.title_match.value, 100); // "AI Engineer" headline
});
