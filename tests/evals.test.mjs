// Evals (design §8.4): recorded writer outputs that must pass the deterministic guardrails
// against the fixture profile (tests/evals/positive), and a negative set that must fail for
// the stated reason (tests/evals/negative). Each case file:
//   { writer, description, output: <sections/<writer>.json> | letter: {paragraphs},
//     expect?: [{ check: guardrails|private|lint|lint_warning|truth, match: "<substring>" }] }
// Lint-dependent expectations are skipped while scripts/lib/lint.mjs is missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readYaml, readJson, allVariants } from '../scripts/lib/util.mjs';
import { checkSelection } from '../scripts/lib/guardrails.mjs';
import { usable } from '../scripts/lib/profile.mjs';
import { norm } from '../scripts/lib/keywords.mjs';
import { checkAgainstProfile } from '../scripts/lib/linkedin.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const evalDir = path.join(here, 'evals');
const fxWs = path.join(here, 'fixtures', 'workspace');
const profile = readYaml(path.join(fxWs, 'profile', 'profile.yaml'));
const job = readJson(path.join(here, 'fixtures', 'app', 'job.json'));
const repos = readJson(path.join(evalDir, 'repos.json')).repos;

let lint = null;
try { lint = await import('../scripts/lib/lint.mjs'); } catch { lint = null; }
const rules = lint?.loadLintRules ? lint.loadLintRules(fxWs) : undefined;

/** What `dossier merge` builds from one writer's output (enough for the checks). */
function toSelection(output) {
  return {
    lang: 'en', country: 'CH', region: 'CH-DE',
    header: { headline: output.headline ?? null, include: {} },
    summary: output.summary ?? null,
    sections: output.sections ?? [],
    dropped: output.dropped ?? [],
  };
}

function selectionText(sel) {
  const parts = [sel.header?.headline, sel.summary];
  for (const s of sel.sections) {
    for (const r of s.rows ?? []) parts.push(r.label, ...(r.items ?? []));
    for (const e of s.entries ?? []) {
      parts.push(e.title, e.tagline, ...(e.tech ?? []));
      for (const b of e.bullets ?? []) parts.push(b.text);
    }
  }
  return parts.filter(Boolean).join('\n');
}

/** Private repo names / owner-name pairs in resume text (design §4.8 rule, local to the evals). */
function privateNames(text) {
  const t = String(text).toLowerCase();
  const nt = norm(text);
  const confirmed = new Set(['projects', 'hackathons', 'opensource', 'experience'].flatMap((s) => (profile[s] ?? []).filter(usable)
    .flatMap((e) => [e.id, ...allVariants(e.name ?? ''), ...allVariants(e.project ?? '')])).map((v) => norm(v).trim()));
  return repos.filter((r) => r.private).flatMap((r) => {
    const name = norm(r.name).trim();
    if (t.includes(r.full_name.toLowerCase())) return [`${r.full_name} (private repo)`];
    if (r.name.length >= 4 && !confirmed.has(name) && nt.includes(` ${name} `)) return [`${r.name} (private repo name)`];
    return [];
  });
}

function evaluate(c) {
  const res = { guardrails: [], private: [], lint: null, lint_warning: null, truth: [] };
  if (c.output) {
    const sel = toSelection(c.output);
    res.guardrails = checkSelection({ selection: sel, profile, job, answers: c.answers ?? {} }).errors;
    res.private = privateNames(selectionText(sel));
    if (lint) {
      const l = lint.lintSelection(sel, { rules });
      res.lint = l.errors;
      res.lint_warning = l.warnings;
    }
  }
  if (c.letter) {
    const text = c.letter.paragraphs.join('\n\n');
    res.truth = checkAgainstProfile(text, profile, { job }).errors;
    res.private.push(...privateNames(text));
    if (lint) {
      const l = lint.lintLetter(c.letter, { rules });
      res.lint = [...(res.lint ?? []), ...l.errors];
      res.lint_warning = [...(res.lint_warning ?? []), ...l.warnings];
    }
  }
  return res;
}

const cases = (dir) => fs.readdirSync(path.join(evalDir, dir)).filter((f) => f.endsWith('.json')).sort()
  .map((f) => ({ file: f, ...readJson(path.join(evalDir, dir, f)) }));

const WRITERS = ['experience-writer', 'projects-writer', 'skills-summary-writer', 'education-writer', 'cover-letter-writer'];

test('eval fixtures cover every writer in the positive set', () => {
  const have = new Set(cases('positive').map((c) => c.writer));
  for (const w of WRITERS) assert.ok(have.has(w), `no positive eval for ${w}`);
  for (const w of new Set([...cases('positive'), ...cases('negative')].map((c) => c.writer))) {
    assert.ok(fs.existsSync(path.join(here, '..', 'agents', `${w}.md`)), `eval names unknown agent ${w}`);
  }
});

for (const c of cases('positive')) {
  test(`eval ✓ ${c.file}: ${c.description}`, () => {
    const r = evaluate(c);
    assert.deepEqual(r.guardrails, [], 'truth guardrails');
    assert.deepEqual(r.private, [], 'private repo names');
    assert.deepEqual(r.truth, [], 'letter facts');
    if (r.lint) assert.deepEqual(r.lint, [], 'lint errors');
  });
}

for (const c of cases('negative')) {
  const needsLint = (c.expect ?? []).some((e) => e.check.startsWith('lint'));
  test(`eval ✗ ${c.file}: ${c.description}`, { skip: needsLint && !lint ? 'scripts/lib/lint.mjs not available yet' : false }, () => {
    assert.ok(c.expect?.length, 'negative case needs expectations');
    const r = evaluate(c);
    for (const e of c.expect) {
      const got = r[e.check] ?? [];
      assert.ok(got.some((m) => m.toLowerCase().includes(e.match.toLowerCase())),
        `${e.check} should report "${e.match}"; got:\n${got.join('\n') || '(nothing)'}`);
    }
    // Every negative case must fail at least one blocking check (warnings alone are reported, not blocking).
    const blocking = [...r.guardrails, ...r.private, ...r.truth, ...(r.lint ?? [])];
    if (!c.expect.every((e) => e.check === 'lint_warning')) assert.ok(blocking.length, 'must be blocked');
  });
}
