// End-to-end tests: render + compile (tectonic) + check, on the fictional fixture.
// Skipped automatically when tectonic or poppler are missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { which } from '../scripts/lib/pdf.mjs';
import { importFolder } from '../scripts/lib/import-tex.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const ws = path.join(here, 'fixtures', 'workspace');
const haveTools = ['tectonic', 'pdftotext', 'pdfinfo', 'pdffonts'].every((t) => which(t));
const opts = { skip: haveTools ? false : 'tectonic/poppler not installed', timeout: 600_000 };

function cli(...args) {
  const r = spawnSync('node', [path.join(root, 'scripts', 'dossier.mjs'), ...args], {
    encoding: 'utf8', env: { ...process.env, DOSSIER_WORKSPACE: ws },
  });
  if (r.status !== 0) throw new Error(`dossier ${args.join(' ')} failed:\n${r.stderr}`);
  return JSON.parse(r.stdout);
}

function freshApp(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-test-'));
  for (const f of fs.readdirSync(path.join(here, 'fixtures', 'app'))) {
    fs.copyFileSync(path.join(here, 'fixtures', 'app', f), path.join(dir, f));
  }
  if (mutate) {
    const p = path.join(dir, 'selection.json');
    const s = JSON.parse(fs.readFileSync(p, 'utf8'));
    mutate(s);
    fs.writeFileSync(p, JSON.stringify(s));
  }
  return dir;
}

test('CV builds, extracts cleanly and passes once the stranded heading is fixed', opts, () => {
  const app = freshApp((s) => {
    s.sections.find((x) => x.key === 'references').break_before = true;
  });
  const r = cli('build', app);
  assert.deepEqual(r.errors, [], JSON.stringify(r, null, 2));
  assert.equal(r.pass, true);
  assert.equal(r.metrics.paper, 'a4');
  assert.ok(r.metrics.pages <= 2);
  const text = spawnSync('pdftotext', ['-raw', path.join(app, 'cv', 'resume.pdf'), '-'], { encoding: 'utf8' }).stdout;
  assert.match(text, /^Alex Example/);
  assert.match(text, /\+41 79 000 00 00 \| alex@example\.com \| linkedin\.com\/in\/alex-example \| github\.com\/alexexample/);
  assert.match(text, /Permit: B \| Nationality: Canadian/);
  assert.match(text, /Full-stack and AI engineer building agentic platforms/); // real spaces, ASCII hyphen
  assert.doesNotMatch(text, /[‑-]/);
});

test('the stranded heading is detected', async () => {
  // Synthetic pages: where a real build breaks depends on spacing, so the check is tested
  // on extracted lines directly.
  const { layoutChecks } = await import('../scripts/lib/checks.mjs');
  const line = (text, y) => ({ text, yMin: y, yMax: y + 12 });
  const page1 = { height: 842, lines: Array.from({ length: 50 }, (_, i) => line(`content ${i}`, 20 + i * 15)).concat([line('References', 772)]) };
  const page2 = { height: 842, lines: [line('Prof. Dr. Jane Doe', 20), line('jane@example.org', 35)] };
  const errors = []; const warnings = []; const metrics = {};
  layoutChecks([page1, page2], { sections: [{ key: 'references' }] }, 'en', errors, warnings, metrics);
  assert.ok(errors.some((e) => e.includes('stranded') && e.includes('References')), JSON.stringify(errors));
  const ok = []; layoutChecks([{ ...page1, lines: page1.lines.slice(0, -1) }, page2], { sections: [] }, 'en', ok, [], {});
  assert.ok(!ok.some((e) => e.includes('stranded')), JSON.stringify(ok));
});

test('US rules give Letter paper and the checker enforces it', opts, () => {
  const app = freshApp((s) => {
    s.country = 'US';
    s.region = null;
    s.header.include = { photo: false };
    s.sections = s.sections.filter((x) => x.key !== 'references');
  });
  const r = cli('build', app);
  assert.equal(r.metrics.paper, 'letter');
  assert.ok(!r.errors.some((e) => e.includes('paper')));
});

test('French resume renders French section titles and dates', opts, () => {
  const app = freshApp((s) => {
    s.lang = 'fr';
    s.region = 'CH-FR';
    s.summary = null;
    s.sections = s.sections.filter((x) => ['experience', 'education'].includes(x.key));
    s.sections[0].entries = [{ ref: 'experience:acme', title: 'Ingénieur Full Stack (étudiant)', bullets: [
      { from: 'acme-agents', text: "Conception d'une plateforme centralisée d'ingénierie agentique axée sur la fiabilité, l'évaluation et la réutilisation des agents IA dans 6 équipes." },
    ] }];
  });
  const r = cli('build', app);
  const text = spawnSync('pdftotext', [path.join(app, 'cv', 'resume.pdf'), '-'], { encoding: 'utf8' }).stdout;
  assert.match(text, /Expérience professionnelle/);
  assert.match(text, /11\/2025 – Aujourd'hui/);
  assert.match(text, /Nationalité : |Nationalité: /);
  assert.ok(!r.errors.some((e) => e.includes('language')), JSON.stringify(r.errors));
});

test('letter renders in every style on one page', opts, () => {
  for (const style of ['ch', 'dach-din5008', 'fr-formal', 'it-formal', 'anglo']) {
    const app = freshApp();
    const p = path.join(app, 'letter.json');
    const l = JSON.parse(fs.readFileSync(p, 'utf8'));
    l.style = style;
    fs.writeFileSync(p, JSON.stringify(l));
    const r = cli('letter', app);
    assert.equal(r.pass, true, `${style}: ${JSON.stringify(r.errors)}`);
    assert.equal(r.metrics.pages, 1);
  }
});

test('letter truth check flags an invented claim', opts, () => {
  const app = freshApp();
  const p = path.join(app, 'letter.json');
  const l = JSON.parse(fs.readFileSync(p, 'utf8'));
  l.paragraphs[1] += ' I also scaled Snowflake pipelines to 300 users.';
  fs.writeFileSync(p, JSON.stringify(l));
  const r = cli('letter', app);
  assert.ok(r.errors.some((e) => e.includes('Snowflake')));
  assert.ok(r.errors.some((e) => e.includes('"300"')));
});

// Optional: point DOSSIER_SAMPLE_CV at a real Awesome-CV folder (with commented-out entries
// and a Python skill) to exercise the importer on it.
const SOURCE = process.env.DOSSIER_SAMPLE_CV ? path.resolve(process.env.DOSSIER_SAMPLE_CV) : null;
test('importer reads a real Awesome-CV folder including commented entries', { skip: SOURCE && fs.existsSync(SOURCE) ? false : 'set DOSSIER_SAMPLE_CV to an Awesome-CV folder' }, () => {
  const r = importFolder(SOURCE);
  const entries = r.records.filter((x) => x.kind === 'entry');
  assert.ok(entries.length > 10);
  assert.ok(entries.some((e) => e.commented));
  assert.ok(r.records.some((x) => x.kind === 'skill' && x.items.includes('Python')));
  assert.ok(!entries.some((e) => !e.title && !e.position && !e.items.length), 'empty placeholder entries are skipped');
  assert.ok(String(r.header.name?.[0]?.value ?? '').trim(), 'the header name is read');
});
