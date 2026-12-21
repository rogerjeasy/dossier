// report.md: the deterministic part of the application report (the orchestrator
// adds a short chat summary on top). Inputs are the JSON files in the application folder.
import fs from 'node:fs';
import path from 'node:path';
import { readJsonIf, workspaceDir } from './util.mjs';
import { rulesFor } from './countries.mjs';
import { loadProfile } from './profile.mjs';
import { screenerScore } from './scoring.mjs';
import { integrityReport, privateRepoHits } from './integrity.mjs';
import { loadLintRules, lintSelection, lintLetter, mergeLint } from './lint.mjs';

const tick = (b) => (b ? '✅' : '❌');
const STATUS_ICON = { pass: '✅', fail: '❌', warn: '⚠️', not_checked: '·' };

/**
 * Score, integrity and lint for the report: check.json fields `score` / `integrity` / `lint`
 * when the build stored them, else APP/integrity.json, else computed here (best effort —
 * a missing workspace or poppler leaves the part out or marks items not_checked).
 */
function qualityParts(appDir, { check, job, sel }) {
  const j = (f) => readJsonIf(path.join(appDir, f));
  let ws = null; let profile = null;
  const lazyProfile = () => {
    if (profile || ws === false) return profile;
    try { ws = workspaceDir({ required: false }) ?? false; profile = ws ? loadProfile(ws) : null; } catch { ws = false; }
    return profile;
  };
  const score = check.score ?? (check.coverage ? screenerScore({ coverage: check.coverage, job }) : null);
  let lint = check.lint ?? null;
  if (!lint && sel?.sections) {
    try {
      lazyProfile();
      const rules = loadLintRules(ws || null);
      const letter = j('letter.json');
      lint = mergeLint(lintSelection(sel, { rules }), letter ? lintLetter(letter, { rules }) : null);
    } catch { lint = null; }
  }
  let integrity = check.integrity ?? j('integrity.json');
  if (!integrity && sel?.sections && lazyProfile()) {
    try {
      const inv = ws ? readJsonIf(path.join(ws, 'github', 'repos.json')) : null;
      const answers = j('answers.json') ?? {};
      const texPath = path.join(appDir, 'cv', 'resume.tex');
      const privateHits = inv?.repos ? privateRepoHits(JSON.stringify(sel), inv.repos, profile) : null;
      integrity = integrityReport({ texPath, selection: sel, profile, job, answers, lint: lint ?? undefined, privateHits });
    } catch { integrity = null; }
  }
  return { score, integrity, lint };
}

export function buildReport(appDir) {
  const j = (f) => readJsonIf(path.join(appDir, f));
  const job = j('job.json') ?? {};
  const sel = j('selection.json') ?? {};
  const answers = j('answers.json') ?? {};
  const check = j('check.json') ?? {};
  const letterCheck = j('letter/check.json');
  const review = j('review.json');
  const rules = rulesFor(sel.country ?? job.location?.country, sel.region ?? job.location?.region);
  const out = [];

  out.push(`# ${job.role ?? 'Application'} — ${job.company ?? ''}`.trim());
  out.push('');
  out.push(`- **Location:** ${[job.location?.city, rules.name].filter(Boolean).join(', ')}${rules.known ? '' : ' _(country not in rules table — defaults used)_'}`);
  out.push(`- **Posting language:** ${job.posting_language ?? '?'} → **resume language:** ${sel.lang ?? '?'}`);
  if (job.source?.url) out.push(`- **Source:** ${job.source.url} (read via ${job.source.method ?? '?'})`);
  out.push(`- **Status:** CV checks ${check.pass ? 'passed' : 'FAILED'}${check.metrics ? ` · ${check.metrics.pages} page(s) · ${check.metrics.paper}` : ''}${letterCheck ? ` · letter checks ${letterCheck.pass ? 'passed' : 'FAILED'}` : ''}`);
  out.push('');

  const cov = check.coverage;
  if (cov) {
    out.push('## Requirements → evidence');
    out.push('');
    out.push('| | Requirement | Found terms |');
    out.push('|---|---|---|');
    const mark = (r) => (r.covered === null ? '⚖️' : tick(r.covered));
    const found = (r) => (r.check === 'judgment' ? '_judgment — see reviewer / interview prep_'
      : r.check === 'years' ? `${r.years_found ?? '?'} yrs (needs ${r.years_min})`
        : r.min ? `${r.found.length}/${r.min} needed: ${r.found.join(', ') || '—'}` : r.found.join(', ') || '—');
    for (const r of cov.must_haves) out.push(`| ${mark(r)} must | ${r.text} | ${found(r)} |`);
    for (const r of cov.nice_to_haves) out.push(`| ${mark(r)} nice | ${r.text} | ${found(r)} |`);
    out.push('');
    out.push(`Coverage (computed on the PDF text, not the source): must-haves **${cov.scores.must_have_pct}%**, nice-to-haves ${cov.scores.nice_to_have_pct}%, key terms ${cov.scores.key_terms_pct}%.`);
    const ms = check.metrics?.match_score;
    if (ms) {
      out.push('');
      out.push(`**Match score ${ms.total}/100** — ${Object.entries(ms.parts).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v.value}% ×${v.weight}`).join(' · ')}. _${ms.note}_`);
    }
    if (check.metrics?.xyz) out.push(`**XYZ coverage:** ${check.metrics.xyz.with_y}/${check.metrics.xyz.bullets} bullets state a measurable Y (${check.metrics.xyz.pct}%).`);
    if (cov.key_terms.missing.length) out.push(`Key terms not in the resume: ${cov.key_terms.missing.join(', ')}. These are only worth adding where you truly have the experience.`);
    out.push('');
  }

  const q = qualityParts(appDir, { check, job, sel });
  if (q.score) {
    const s = q.score;
    out.push('## Screener view (estimate)');
    out.push('');
    out.push(`**Grade ${s.grade}** · must-haves **${s.must_have.covered}/${s.must_have.total}** evidenced · nice-to-haves ${s.nice_to_have.covered}/${s.nice_to_have.total} · key terms ${s.key_terms_pct ?? '?'}% → **${s.band}** (target 40–59%; never maximised)`);
    if (s.must_have.missing.length) out.push(`- Missing must-haves: ${s.must_have.missing.join('; ')}`);
    if (s.must_have.judgment?.length) out.push(`- Judgment must-haves (reviewer, not scored): ${s.must_have.judgment.join('; ')}`);
    out.push('');
    out.push('_Grade A: all must-haves + ≥ 50% nice-to-haves · B: all must-haves · C: one missing · D: more. Modelled on secondary analysis of HiredScore banding; band from Huntr\'s correlational vendor data — both estimates (see references/scoring.md)._');
    out.push('');
  }

  if (q.integrity?.items) {
    const it = q.integrity;
    const sm = it.summary ?? {};
    out.push('## Integrity report');
    out.push('');
    out.push(`${it.pass ? '✅ **Passed**' : '❌ **Failed**'} — ${sm.pass ?? '?'} pass · ${sm.fail ?? 0} fail · ${sm.warn ?? 0} warn · ${sm.not_checked ?? 0} not checked`);
    out.push('');
    out.push('| | Check | Detail |');
    out.push('|---|---|---|');
    for (const i of it.items) out.push(`| ${STATUS_ICON[i.status] ?? i.status} | ${i.label} | ${String(i.detail ?? '').replace(/\|/g, '\\|')} |`);
    out.push('');
  }

  if (q.lint) {
    out.push('## Writing lint');
    out.push('');
    const f = q.lint.findings ?? [];
    if (!f.length) out.push('No placeholders, buzzwords, repeated openers, uniform rhythm or context-free numbers found.');
    for (const x of f) out.push(`- ${x.severity === 'error' ? '❌' : '⚠️'} \`${x.where}\` — ${x.message}`);
    out.push('');
  }

  out.push('## What was included and why');
  out.push('');
  for (const s of sel.sections ?? []) {
    if (s.key === 'skills') { out.push(`- **Skills:** ${(s.rows ?? []).map((r) => r.label).join(', ')}`); continue; }
    for (const e of s.entries ?? []) out.push(`- \`${e.ref}\`${e.compact ? ' (one line)' : ''}${e.why ? ` — ${e.why}` : ''}`);
  }
  const dropped = sel.dropped ?? [];
  if (dropped.length) {
    out.push('');
    out.push('**Left out:**');
    for (const d of dropped) out.push(`- \`${d.ref ?? d}\`${d.why ? ` — ${d.why}` : ''}`);
  }
  out.push('');

  out.push('## Personal details shown');
  out.push('');
  const inc = sel.header?.include ?? {};
  for (const k of ['photo', 'nationality', 'permit', 'date_of_birth', 'marital_status', 'address']) {
    const rule = k === 'address' ? rules.personal.address : rules.personal[k];
    out.push(`- ${k.replace(/_/g, ' ')}: **${inc[k] ? (typeof inc[k] === 'string' ? inc[k] : 'yes') : 'no'}** (${rules.name}: ${rule})`);
  }
  out.push('');

  if (check.rewrites?.length) {
    out.push('## Reworded bullets (before → after)');
    out.push('');
    const whyOf = new Map();
    for (const s of sel.sections ?? []) for (const e of s.entries ?? []) for (const b of e.bullets ?? []) if (b.why) whyOf.set(`${e.ref}#${b.from}`, b.why);
    for (const r of check.rewrites) {
      out.push(`- \`${r.ref}#${r.from}\`${whyOf.get(`${r.ref}#${r.from}`) ? ` — ${whyOf.get(`${r.ref}#${r.from}`)}` : ''}`);
      out.push(`  - before: ${r.before}`);
      out.push(`  - after: ${r.after}`);
    }
    out.push('');
  }

  if (answers.gap_answers?.length) {
    out.push('## Your answers used');
    out.push('');
    for (const g of answers.gap_answers) out.push(`- ${g.requirement}: ${g.has ? g.text : 'no experience — left out'}`);
    out.push('');
  }

  if (review?.interview_prep?.length) {
    out.push('## Interview prep (for you, not in the PDF)');
    out.push('');
    for (const i of review.interview_prep) {
      out.push(`- **${i.requirement}** — ${i.story}`);
      for (const q of i.likely_questions ?? []) out.push(`  - _${q}_`);
    }
    out.push('');
  }

  if (review?.findings?.length) {
    out.push('## Reviewer notes');
    out.push('');
    for (const f of review.findings) out.push(`- [${f.status ?? 'open'}] ${f.issue}${f.fix ? ` → ${f.fix}` : ''}`);
    out.push('');
  }

  const warn = [...(check.warnings ?? []), ...(letterCheck?.warnings ?? [])];
  if (warn.length || check.errors?.length) {
    out.push('## Check details');
    out.push('');
    for (const e of check.errors ?? []) out.push(`- ❌ ${e}`);
    for (const w of warn) out.push(`- ⚠️ ${w}`);
    out.push('');
  }
  const md = out.join('\n');
  fs.writeFileSync(path.join(appDir, 'report.md'), md);
  return md;
}
