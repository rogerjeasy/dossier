// `dossier lint | integrity | score | diff` — writing quality, integrity report, screener-style
// score and per-bullet version diff (design v0.3 §6). Command module: {help, commands}.
import fs from 'node:fs';
import path from 'node:path';
import { UserError, readJson, readJsonIf, writeJson, today } from '../lib/util.mjs';
import { parseFlags, out, appDir, appInputs } from '../lib/cli.mjs';
import { loadLintRules, lintSelection, lintLetter, mergeLint } from '../lib/lint.mjs';
import { integrityReport, checkLinks, linksOf, privateRepoHits } from '../lib/integrity.mjs';
import { screenerScore } from '../lib/scoring.mjs';
import { diffSelections, listHistory, canonical } from '../lib/diff.mjs';
import { checkSelection } from '../lib/guardrails.mjs';
import { coverage as keywordCoverage } from '../lib/keywords.mjs';
import { yearsFromSelection } from '../lib/xyz.mjs';
import { pdfText } from '../lib/pdf.mjs';

export const help = `  lint APP [--text]              writing lint (AI-voice tells, placeholders) on CV + letter
  integrity APP [--links]        integrity report (hidden text, traced bullets, sourced numbers,
                                 titles, links, private names, lint) → APP/integrity.json
  score APP                      screener-style score: must-haves, key-term band, A–D estimate
  diff APP [--from N] [--text]   per-bullet changes since history/vN-selection.json`;

function cvText(dir) {
  const p = path.join(dir, 'cv', 'resume.pdf');
  if (!fs.existsSync(p)) return null;
  try { return pdfText(p); } catch { return null; } // poppler missing → checks report not_checked
}

function lintApp(dir, ws, selection) {
  const rules = loadLintRules(ws);
  const letter = readJsonIf(path.join(dir, 'letter.json'));
  const sel = selection ? lintSelection(selection, { rules }) : null;
  const let_ = letter ? lintLetter(letter, { rules }) : null;
  return { rules, sel, letter: let_, all: mergeLint(sel, let_) };
}

function privateHitsFor(ws, profile, texts) {
  const inv = readJsonIf(path.join(ws, 'github', 'repos.json'));
  if (!inv?.repos) return null;
  return privateRepoHits(texts.filter(Boolean).join('\n'), inv.repos, profile);
}

function textLines(findings) {
  return findings.length ? findings.map((f) => `${f.severity === 'error' ? '✗' : '!'} ${f.where} — ${f.message}`).join('\n') : 'no findings';
}

export const commands = {
  lint(args) {
    const { flags, pos } = parseFlags(args);
    const dir = appDir(pos[0]);
    const { ws, selection } = appInputs(dir);
    if (!selection && !fs.existsSync(path.join(dir, 'letter.json'))) throw new UserError('nothing to lint: no selection.json or letter.json');
    const r = lintApp(dir, ws, selection);
    if (flags.text) return out(textLines(r.all.findings));
    out({ pass: r.all.errors.length === 0, rules: r.rules.sources, counts: { errors: r.all.errors.length, warnings: r.all.warnings.length },
      selection: r.sel, letter: r.letter });
  },

  async integrity(args) {
    const { flags, pos } = parseFlags(args);
    const dir = appDir(pos[0]);
    const { ws, profile, selection, job, answers } = appInputs(dir);
    if (!selection) throw new UserError('selection.json missing — run merge first');
    const texPath = path.join(dir, 'cv', 'resume.tex');
    const rawText = cvText(dir);
    const letter = readJsonIf(path.join(dir, 'letter.json'));
    const guard = checkSelection({ selection, profile, job, answers });
    const lint = lintApp(dir, ws, selection).all;
    const privateHits = privateHitsFor(ws, profile, [rawText ?? JSON.stringify(selection), ...(letter?.paragraphs ?? [])]);
    const links = flags.links ? await checkLinks(linksOf(selection, profile, { tex: fs.existsSync(texPath) ? fs.readFileSync(texPath, 'utf8') : '' }), { timeoutMs: Number(flags.timeout ?? 4000) }) : undefined;
    const report = integrityReport({ texPath, rawText, selection, profile, job, answers, guard, lint, privateHits, links });
    const outPath = path.join(dir, 'integrity.json');
    writeJson(outPath, { generated_at: today(), ...report });
    out({ written: outPath, pass: report.pass, summary: report.summary,
      items: report.items.map(({ id, status, detail }) => ({ id, status, detail })) });
  },

  score(args) {
    const { pos } = parseFlags(args);
    const dir = appDir(pos[0]);
    const job = readJsonIf(path.join(dir, 'job.json'));
    const check = readJsonIf(path.join(dir, 'check.json'));
    let cov = check?.coverage ?? null;
    let source = 'check.json';
    if (!cov && job) {
      const text = cvText(dir);
      if (text) {
        const { profile, selection } = appInputs(dir);
        cov = keywordCoverage(text, job, selection?.lang ?? 'en', { yearsOf: (scope) => yearsFromSelection(selection, profile, scope) });
        source = 'cv/resume.pdf';
      }
    }
    if (!cov) throw new UserError('no coverage: run `dossier build` first (check.json) or provide job.json + cv/resume.pdf');
    out({ source, ...screenerScore({ coverage: cov, job }) });
  },

  diff(args) {
    const { flags, pos } = parseFlags(args);
    const dir = appDir(pos[0]);
    const curPath = path.join(dir, 'selection.json');
    if (!fs.existsSync(curPath)) throw new UserError('selection.json missing');
    const cur = readJson(curPath);
    const hist = listHistory(dir);
    let from;
    if (flags.from != null && flags.from !== true) {
      const n = Number(String(flags.from).replace(/^v/i, ''));
      from = hist.find((h) => h.version === n);
      if (!from) throw new UserError(`no history/v${n}-selection*.json (have: ${hist.map((h) => path.basename(h.path)).join(', ') || 'none'})`);
    } else {
      // Newest snapshot that differs from the current selection (the latest build archives itself).
      from = hist.find((h) => canonical(readJson(h.path)) !== canonical(cur));
    }
    if (!from) return out(flags.text ? 'no earlier version to compare with' : { from: null, changes: [], unchanged: null, note: 'no earlier version in history/' });
    const d = diffSelections(readJson(from.path), cur);
    const counts = d.changes.reduce((a, c) => ({ ...a, [c.kind]: (a[c.kind] ?? 0) + 1 }), {});
    if (flags.text) {
      const lines = [`changes since v${from.version} (${path.basename(from.path)}): ${d.changes.length} change(s), ${d.unchanged} bullet(s) unchanged`];
      for (const c of d.changes) {
        const at = `${c.ref ?? c.section}${c.bullet_id ? `.${c.bullet_id}` : c.field ? ` [${c.field}]` : ''}`;
        lines.push(`${c.kind === 'added' ? '+' : c.kind === 'removed' ? '-' : '~'} ${at}`);
        if (c.before != null) lines.push(`    before: ${c.before}`);
        if (c.after != null) lines.push(`    after:  ${c.after}`);
      }
      return out(lines.join('\n'));
    }
    out({ from: { version: from.version, path: from.path }, to: curPath, counts, ...d });
  },
};
