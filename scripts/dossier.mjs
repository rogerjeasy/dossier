#!/usr/bin/env node
// dossier CLI — the deterministic half of the plugin. Skills and agents call this;
// it never makes judgment calls. Every command prints JSON (or text with --text).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PLUGIN_ROOT, UserError, readConfig, writeConfig, configPath, workspaceDir, expandHome,
  readJson, readJsonIf, writeJson, readYaml, slugify, today,
} from './lib/util.mjs';
import { importFolder } from './lib/import-tex.mjs';
import { loadProfile, validateProfile, profilePaths, ENTRY_SECTIONS, chooseHeaderEmail, loadPreferences, preference } from './lib/profile.mjs';
import { rulesFor } from './lib/countries.mjs';
import { renderCv } from './lib/render.mjs';
import { renderLetter } from './lib/letter.mjs';
import { compile, which } from './lib/pdf.mjs';
import { checkCv, checkLetter, loadPrivateRepos, privateRepoLeaks } from './lib/checks.mjs';
import { pdfText } from './lib/pdf.mjs';
import { loadLintRules, lintSelection, lintLetter } from './lib/lint.mjs';
import { integrityReport } from './lib/integrity.mjs';
import { screenerScore } from './lib/scoring.mjs';
import { archiveSelection } from './lib/diff.mjs';
import { recordVariant, variantFromApp } from './lib/ledger.mjs';
import { checkSelection } from './lib/guardrails.mjs';
import { buildReport } from './lib/report.mjs';
import { installCodexAgents } from './lib/codex-agents.mjs';
import { parseFlags, out, appDir, appInputs } from './lib/cli.mjs';
import { feedbackPath, readFeedback, approvalIsStale } from './lib/preview/store.mjs';

const [, , cmd, ...rest] = process.argv;

// Extra commands live in scripts/commands/*.mjs, each exporting {help, commands}.
const commandsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'commands');
const modules = await Promise.all(fs.readdirSync(commandsDir).filter((f) => f.endsWith('.mjs')).sort()
  .map((f) => import(path.join(commandsDir, f))));

const commands = {
  help() {
    out(`dossier <command>
  doctor                         check tectonic, poppler, node, workspace
  init [--workspace DIR]         create workspace + config (${configPath()})
  import DIR... [--out FILE]     parse existing Awesome-CV folders into raw records (JSON)
  profile validate               schema-check workspace/profile/profile.yaml
  profile summary                counts per section, unconfirmed entries
  country CODE [REGION]          print resolved country rules
  new --company C --role R       create an application folder, print its path
  rename APP --company C --role R  rename an application folder once the job is known
  merge APP --order a,b,c [--fresh]
                                 merge sections/*.json (+answers.json) into selection.json;
                                 keeps layout settings of an existing selection unless --fresh
  build APP                      render + compile + check the CV → check.json
  letter APP                     render + compile + check the letter → letter/check.json
  report APP                     write report.md
  finalize APP                   copy PDFs to clean file names
  install-codex-agents [--dir D] write Codex custom-agent TOML files from agents/*.md
  paths                          print plugin root, workspace, config
${modules.map((m) => m.help).filter(Boolean).join('\n')}`);
  },

  paths() {
    out({ plugin_root: PLUGIN_ROOT, config: configPath(), workspace: workspaceDir({ required: false }) });
  },

  doctor() {
    const tools = Object.fromEntries(['tectonic', 'pdftotext', 'pdfinfo', 'pdffonts', 'node', 'npx'].map((t) => [t, which(t)]));
    const ws = workspaceDir({ required: false });
    const profileOk = ws && fs.existsSync(profilePaths(ws).profile);
    const missing = Object.entries(tools).filter(([, v]) => !v).map(([k]) => k);
    const fixes = [];
    if (missing.includes('tectonic')) fixes.push('brew install tectonic');
    if (missing.some((m) => m.startsWith('pdf'))) fixes.push('brew install poppler');
    // Onboarding stage, so every skill can send a first-time user to setup with one clear step.
    let onboarding = 'ready';
    let unconfirmed = 0;
    if (!ws) onboarding = 'no-workspace';
    else if (!profileOk) onboarding = 'no-profile';
    else {
      try {
        const p = loadProfile(ws);
        const entries = ENTRY_SECTIONS.flatMap((s) => p[s] ?? []);
        unconfirmed = entries.filter((e) => e.status !== 'confirmed').length;
        if (!entries.some((e) => e.status === 'confirmed')) onboarding = 'review';
      } catch { onboarding = 'no-profile'; }
    }
    const next = {
      'no-workspace': 'First run: no dossier workspace yet. Run the setup skill (/dossier:setup) to create your profile.',
      'no-profile': 'The workspace exists but has no profile yet. Run the setup skill (/dossier:setup) to create it.',
      review: 'Your profile has no confirmed entries yet. Finish the fact review in the setup skill (/dossier:setup).',
      ready: null,
    }[onboarding];
    if (next) fixes.push(next);
    out({ ok: missing.length === 0 && onboarding === 'ready', onboarding, tools, node_version: process.version, workspace: ws, profile: profileOk ? profilePaths(ws).profile : null, unconfirmed_entries: unconfirmed, fixes });
  },

  init(args) {
    const { flags } = parseFlags(args);
    const ws = path.resolve(expandHome(flags.workspace ?? path.join(os.homedir(), 'dossier-workspace')));
    // The workspace holds personal data: never inside the plugin (a git repo others may see, and a
    // folder plugin updates replace).
    const inside = (dir, root) => { const r = path.relative(root, dir); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
    if (inside(ws, PLUGIN_ROOT)) throw new UserError(`refusing to put the workspace inside the plugin folder (${PLUGIN_ROOT}) — your profile is personal data; choose a folder outside it, e.g. ~/dossier-workspace`);
    for (const d of ['profile', 'applications', 'imports']) fs.mkdirSync(path.join(ws, d), { recursive: true });
    const pp = profilePaths(ws);
    if (!fs.existsSync(pp.changelog)) fs.writeFileSync(pp.changelog, '# Profile changelog\n\n');
    if (!fs.existsSync(pp.preferences)) fs.writeFileSync(pp.preferences, '# Remembered answers (dossier updates this after each application).\nby_country: {}\n');
    writeConfig({ ...readConfig(), workspace: ws });
    out({ workspace: ws, config: configPath() });
  },

  import(args) {
    const { flags, pos } = parseFlags(args);
    if (!pos.length) throw new UserError('give one or more resume folders');
    const data = { imported_at: today(), folders: pos.map((d) => importFolder(path.resolve(expandHome(d)))) };
    if (flags.out) { writeJson(path.resolve(flags.out), data); out({ written: path.resolve(flags.out), folders: data.folders.map((f) => ({ folder: f.folder, records: f.records.length })) }); }
    else out(data);
  },

  profile(args) {
    const [sub] = args;
    const ws = workspaceDir();
    const p = loadProfile(ws);
    if (sub === 'validate') {
      const r = validateProfile(p);
      out({ ok: r.errors.length === 0, ...r });
      if (r.errors.length) process.exitCode = 1;
    } else if (sub === 'summary') {
      const s = {};
      for (const sec of ENTRY_SECTIONS) {
        const list = p[sec] ?? [];
        s[sec] = { total: list.length, unconfirmed: list.filter((e) => e.status !== 'confirmed').map((e) => e.id), never: list.filter((e) => e.use === 'never').map((e) => e.id) };
      }
      s.skills = (p.skills?.categories ?? []).length;
      out(s);
    } else throw new UserError('profile validate | summary');
  },

  country(args) {
    const [code, region] = args;
    out(rulesFor(code, region));
  },

  new(args) {
    const { flags } = parseFlags(args);
    if (!flags.company || !flags.role) throw new UserError('--company and --role are required');
    const base = path.join(workspaceDir(), 'applications');
    let name = `${flags.date ?? today()}_${slugify(flags.company)}_${slugify(flags.role)}`;
    let dir = path.join(base, name);
    for (let n = 2; fs.existsSync(dir); n++) dir = path.join(base, `${name}-${n}`);
    fs.mkdirSync(path.join(dir, 'sections'), { recursive: true });
    out({ app: dir });
  },

  rename(args) {
    const { flags, pos } = parseFlags(args);
    const dir = appDir(pos[0]);
    if (!flags.company || !flags.role) throw new UserError('--company and --role are required');
    const date = path.basename(dir).slice(0, 10);
    const base = path.dirname(dir);
    let target = path.join(base, `${date}_${slugify(flags.company)}_${slugify(flags.role)}`);
    if (target === dir) return out({ app: dir });
    for (let n = 2; fs.existsSync(target); n++) target = path.join(base, `${date}_${slugify(flags.company)}_${slugify(flags.role)}-${n}`);
    fs.renameSync(dir, target);
    out({ app: target });
  },

  merge(args) {
    const { flags, pos } = parseFlags(args);
    const dir = appDir(pos[0]);
    const answers = readJsonIf(path.join(dir, 'answers.json')) ?? {};
    const order = String(flags.order ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const secDir = path.join(dir, 'sections');
    const parts = fs.existsSync(secDir) ? fs.readdirSync(secDir).filter((f) => f.endsWith('.json')).map((f) => readJson(path.join(secDir, f))) : [];
    const sections = parts.flatMap((p) => p.sections ?? []);
    const byKey = new Map(sections.map((s) => [s.key, s]));
    const ordered = order.length ? order.map((k) => byKey.get(k)).filter(Boolean) : sections;
    const unknown = order.filter((k) => !byKey.has(k));
    const extra = parts.find((p) => p.headline || p.summary) ?? {};
    // Layout decisions live in selection.json and survive a re-merge (correction rounds,
    // revise): tighten, hackathons_as/opensource_as, per-section break_before. Content cuts
    // are made in sections/*.json, so merging again never brings back a cut bullet.
    const prev = flags.fresh ? null : readJsonIf(path.join(dir, 'selection.json'));
    const keepSec = new Map((prev?.sections ?? []).map((s) => [s.key, s]));
    for (const s of ordered) if (keepSec.get(s.key)?.break_before && s.break_before === undefined) s.break_before = true;
    const kept = {};
    for (const k of ['layout', 'hackathons_as', 'opensource_as']) if (prev?.[k] !== undefined) kept[k] = prev[k];
    const selection = {
      lang: answers.lang ?? 'en',
      country: answers.country,
      region: answers.region ?? null,
      ...(answers.paper ? { paper: answers.paper } : {}),
      header: { headline: extra.headline ?? null, include: answers.include ?? {}, ...(answers.icons ?? prev?.header?.icons ? { icons: true } : {}) },
      summary: extra.summary ?? null,
      sections: ordered,
      dropped: parts.flatMap((p) => p.dropped ?? []),
      ...kept,
    };
    writeJson(path.join(dir, 'selection.json'), selection);
    out({ selection: path.join(dir, 'selection.json'), sections: ordered.map((s) => s.key), missing_from_order: unknown,
      ...(Object.keys(kept).length ? { kept_layout: Object.keys(kept) } : {}) });
  },

  build(args) {
    const dir = appDir(args[0]);
    const { ws, profile, selection, job, answers } = appInputs(dir);
    if (!selection) throw new UserError('selection.json missing — run merge first');
    const { texPath } = renderCv({ appDir: dir, workspace: ws, profile, selection, job });
    const result = checkCv({ texPath, selection, profile, job, answers, workspace: ws });
    if (result.pdf) {
      // v0.3: writing lint, screener score, integrity report and a history snapshot for every build.
      const rules = loadLintRules(ws);
      const lint = lintSelection(selection, { rules });
      result.errors.push(...lint.errors.map((e) => `lint: ${e}`));
      result.warnings.push(...lint.warnings.map((w) => `lint: ${w}`));
      result.lint = lint;
      if (result.coverage && job) result.score = screenerScore({ coverage: result.coverage, job });
      const rawText = pdfText(result.pdf);
      result.integrity = integrityReport({
        texPath, rawText, selection, profile, job, answers, lint,
        guard: checkSelection({ selection, profile, job, answers }),
        privateHits: privateRepoLeaks(rawText, loadPrivateRepos(ws), profile),
      });
      result.pass = result.errors.length === 0;
      result.version = archiveSelection(dir).version;
    }
    writeJson(path.join(dir, 'check.json'), result);
    out({ pass: result.pass, pdf: result.pdf, metrics: result.metrics, errors: result.errors, warnings: result.warnings });
  },

  letter(args) {
    const dir = appDir(args[0]);
    const ws = workspaceDir();
    const profile = loadProfile(ws);
    const letter = readJsonIf(path.join(dir, 'letter.json'));
    if (!letter) throw new UserError('letter.json missing');
    const answers = readJsonIf(path.join(dir, 'answers.json')) ?? {};
    const job = readJsonIf(path.join(dir, 'job.json'));
    const prefs = loadPreferences(ws);
    const { email } = chooseHeaderEmail(profile, { job, prefs: { email_choice: preference(prefs, 'email_choice', letter.country ?? answers.country) } });
    const { texPath } = renderLetter({ appDir: dir, profile, letter, include: answers.include ?? {}, email });
    const jobMd = path.join(dir, 'job.md');
    const jobText = fs.existsSync(jobMd) ? fs.readFileSync(jobMd, 'utf8') : '';
    const result = checkLetter({ texPath, letter, profile, jobText, workspace: ws, answers });
    const lint = lintLetter(letter, { rules: loadLintRules(ws) });
    result.errors.push(...lint.errors.map((e) => `lint: ${e}`));
    result.warnings.push(...lint.warnings.map((w) => `lint: ${w}`));
    result.lint = lint;
    result.pass = result.errors.length === 0;
    writeJson(path.join(dir, 'letter', 'check.json'), result);
    out(result);
  },

  report(args) {
    const dir = appDir(args[0]);
    buildReport(dir);
    out({ report: path.join(dir, 'report.md') });
  },

  finalize(args) {
    const dir = appDir(args[0]);
    const { profile, job } = appInputs(dir);
    const per = profile.personal;
    const clean = (x) => String(x ?? '').replace(/[^\p{L}\p{N}]+/gu, '');
    const stem = `${clean(per.last_name)}_${clean(String(per.first_name).split(/\s+/)[0])}`;
    const company = clean(job?.company ?? 'Company');
    const written = [];
    const cv = path.join(dir, 'cv', 'resume.pdf');
    const letter = path.join(dir, 'letter', 'letter.pdf');
    const check = readJsonIf(path.join(dir, 'check.json'));
    if (!check?.pass) throw new UserError('CV checks have not passed — refusing to finalize');
    // A preview approval covers one build. If a preview ran for this application, the build
    // being finalized must be the one the user approved (or they must not have been asked at all).
    let previewNote = null;
    if (fs.existsSync(feedbackPath(dir))) {
      const fb = readFeedback(dir);
      if (approvalIsStale(dir, fb)) {
        throw new UserError('the preview approval is for an older build — run `dossier preview APP` (it opens a new round) and get approval for this build, or `dossier preview round APP` first');
      }
      if (fb.state !== 'approved') previewNote = `preview round ${fb.round} is "${fb.state}", not approved — finalizing without a preview approval for this build`;
    }
    if (fs.existsSync(cv)) { const t = path.join(dir, `${stem}_CV_${company}.pdf`); fs.copyFileSync(cv, t); written.push(t); }
    if (fs.existsSync(letter)) {
      const lc = readJsonIf(path.join(dir, 'letter', 'check.json'));
      if (!lc?.pass) throw new UserError('letter checks have not passed — refusing to finalize');
      const t = path.join(dir, `${stem}_CoverLetter_${company}.pdf`); fs.copyFileSync(letter, t); written.push(t);
    }
    recordVariant(dir, variantFromApp(dir));
    out({ written, ...(previewNote ? { warning: previewNote } : {}) });
  },

  'install-codex-agents'(args) {
    const { flags } = parseFlags(args);
    out(installCodexAgents({ dir: flags.dir ? expandHome(flags.dir) : undefined }));
  },
};

for (const m of modules) Object.assign(commands, m.commands);

try {
  const fn = commands[cmd ?? 'help'];
  if (!fn) throw new UserError(`unknown command "${cmd}" (try: dossier help)`);
  await fn(rest);
} catch (e) {
  if (e instanceof UserError) { process.stderr.write(`dossier: ${e.message}\n`); process.exitCode = 2; }
  else throw e;
}
