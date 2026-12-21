// Public-repo guarantees: the plugin ships no personal profile, a new user is routed to setup,
// and the workspace (personal data) can never be created inside the plugin folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts', 'dossier.mjs');

function run(home, ...args) {
  const env = { ...process.env, HOME: home, DOSSIER_WORKSPACE: '', DOSSIER_CONFIG_DIR: path.join(home, '.config', 'dossier') };
  const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr, json: (() => { try { return JSON.parse(r.stdout); } catch { return null; } })() };
}

function walk(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['.git', 'node_modules'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc); else acc.push(path.relative(ROOT, p));
  }
  return acc;
}

test('the plugin ships no profile outside the test fixtures', () => {
  const personal = walk(ROOT).filter((f) => !f.startsWith(`tests${path.sep}`))
    .filter((f) => /(^|\/)(profile\.ya?ml|preferences\.ya?ml|fact-review\.json|stories\.ya?ml)$/.test(f) || /\.pdf$/i.test(f));
  assert.deepEqual(personal, []);
});

test('a fresh install reports the onboarding stage and points to setup', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-home-'));
  let d = run(home, 'doctor').json;
  assert.equal(d.onboarding, 'no-workspace');
  assert.equal(d.ok, false);
  assert.ok(d.fixes.some((f) => f.includes('/dossier:setup')));

  const ws = path.join(home, 'dossier-workspace');
  assert.equal(run(home, 'init', '--workspace', ws).code, 0);
  assert.equal(run(home, 'doctor').json.onboarding, 'no-profile');

  const summary = run(home, 'profile', 'summary');
  assert.equal(summary.code, 2, 'a missing profile is a user error, not a crash');
  assert.match(summary.err, /no profile yet .*setup/);

  const yaml = (status) => `version: 1\npersonal: { first_name: Sam, last_name: Sample, email: sam@example.com }\n`
    + `experience:\n  - { id: shop, status: ${status}, use: auto, org: Corner Shop, start: 2024-01, end: present, titles: { en: [Sales Assistant] }, bullets: [ { id: s1, en: [Served 80 customers a day.] } ] }\n`;
  fs.writeFileSync(path.join(ws, 'profile', 'profile.yaml'), yaml('unreviewed'));
  assert.equal(run(home, 'doctor').json.onboarding, 'review');
  fs.writeFileSync(path.join(ws, 'profile', 'profile.yaml'), yaml('confirmed'));
  d = run(home, 'doctor').json;
  assert.equal(d.onboarding, 'ready');
  assert.equal(d.unconfirmed_entries, 0);
});

test('init refuses a workspace inside the plugin folder', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-home-'));
  for (const ws of [ROOT, path.join(ROOT, 'workspace')]) {
    const r = run(home, 'init', '--workspace', ws);
    assert.equal(r.code, 2);
    assert.match(r.err, /inside the plugin folder/);
  }
  assert.ok(!fs.existsSync(path.join(ROOT, 'workspace')));
});
