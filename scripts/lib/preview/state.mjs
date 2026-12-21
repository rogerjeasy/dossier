// Everything the preview page shows, computed from the application folder.
// Shared by the live server (images served by URL) and `preview export` (images inlined).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readJsonIf, workspaceDir, loc } from '../util.mjs';
import { loadProfile, indexProfile } from '../profile.mjs';
import { parseBbox, groupRows, mapCvRows, mapLetterRows, keywordHits } from './layout.mjs';
import { previewDir, readFeedback, buildStamp } from './store.mjs';

export { buildStamp };

export const DPI = 110;
const DOCS = { cv: path.join('cv', 'resume.pdf'), letter: path.join('letter', 'letter.pdf') };

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new Error(`${cmd} not available: ${r.error.message}`);
  if (r.status !== 0) throw new Error(`${cmd} failed: ${(r.stderr || '').trim().slice(0, 300)}`);
  return r.stdout;
}

const mtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };

/** Render page PNGs with pdftoppm into APP/preview/pages/, cached by PDF mtime. */
export function renderPages(app, doc) {
  const pdf = path.join(app, DOCS[doc]);
  if (!fs.existsSync(pdf)) return null;
  const dir = path.join(previewDir(app), 'pages');
  fs.mkdirSync(dir, { recursive: true });
  const key = String(Math.round(mtime(pdf)));
  const keyFile = path.join(dir, `.${doc}.key`);
  const list = () => fs.readdirSync(dir).filter((f) => new RegExp(`^${doc}-\\d+\\.png$`).test(f))
    .sort((a, b) => Number(a.match(/(\d+)\.png$/)[1]) - Number(b.match(/(\d+)\.png$/)[1]));
  if (!(fs.existsSync(keyFile) && fs.readFileSync(keyFile, 'utf8') === key && list().length)) {
    for (const f of list()) fs.rmSync(path.join(dir, f), { force: true });
    run('pdftoppm', ['-r', String(DPI), '-png', pdf, path.join(dir, doc)]);
    fs.writeFileSync(keyFile, key);
  }
  return { key, files: list().map((f) => path.join(dir, f)) };
}

function docPages(app, doc) {
  const pdf = path.join(app, DOCS[doc]);
  const html = run('pdftotext', ['-bbox-layout', '-enc', 'UTF-8', pdf, '-']);
  return parseBbox(html).map((p) => ({ width: p.width, height: p.height, rows: groupRows(p.lines) }));
}

function tryProfileIndex() {
  try { return indexProfile(loadProfile(workspaceDir())); } catch { return null; }
}

const round2 = (n) => Math.round(n * 100) / 100;
const box = (o) => [round2(o.x0), round2(o.y0), round2(o.x1), round2(o.y1)];

function publicPages(pages, imgs, doc, imageFor) {
  return pages.map((p, i) => ({
    n: i + 1,
    width: p.width,
    height: p.height,
    img: imgs?.files[i] ? imageFor(doc, i + 1, imgs.files[i], imgs.key) : null,
    rows: p.rows.map((r, k) => ({ id: `${doc}-${i + 1}-${k}`, bbox: box(r), text: r.text, target: r.target ?? null })),
  }));
}

function readText(p) { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } }

/** ATS view: check.json `ats` when present, else cv/extracted.txt (+ live pdftotext raw/plain). */
export function atsView(app, check) {
  const ats = check?.ats;
  if (ats?.extractors) {
    const extractors = {};
    for (const [name, rel] of Object.entries(ats.extractors)) {
      const p = path.resolve(app, String(rel));
      if (!p.startsWith(path.resolve(app) + path.sep)) continue; // stay inside the application folder
      const t = readText(p);
      if (t != null) extractors[name] = t;
    }
    return { source: 'check', extractors, issues: Array.isArray(ats.issues) ? ats.issues : [], parse_score: ats.parse_score ?? null };
  }
  const extractors = {};
  const layout = readText(path.join(app, 'cv', 'extracted.txt'));
  if (layout != null) extractors.layout = layout;
  const pdf = path.join(app, DOCS.cv);
  if (fs.existsSync(pdf)) {
    try { extractors.raw = run('pdftotext', ['-raw', '-enc', 'UTF-8', pdf, '-']); } catch { /* optional */ }
    try { extractors.plain = run('pdftotext', ['-enc', 'UTF-8', pdf, '-']); } catch { /* optional */ }
    if (!extractors.layout) { try { extractors.layout = run('pdftotext', ['-layout', '-enc', 'UTF-8', pdf, '-']); } catch { /* optional */ } }
  }
  return { source: 'fallback', extractors, issues: [], parse_score: null };
}

function keywordsView(check, job, docsPages) {
  const cov = check?.coverage ?? {};
  const lang = check?.lang ?? 'en';
  const terms = new Set();
  for (const r of [...(cov.must_haves ?? []), ...(cov.nice_to_haves ?? [])]) for (const t of r.terms ?? []) terms.add(loc(t, lang));
  for (const t of [...(cov.key_terms?.found ?? []), ...(cov.key_terms?.missing ?? [])]) terms.add(t);
  return {
    must_haves: cov.must_haves ?? [],
    nice_to_haves: cov.nice_to_haves ?? [],
    key_terms: cov.key_terms ?? { total: 0, found: [], missing: [] },
    scores: cov.scores ?? check?.metrics?.coverage ?? {},
    match_score: check?.metrics?.match_score ?? null,
    hits: keywordHits(docsPages, [...terms]),
    job: job ? { role: job.role ?? null, company: job.company ?? null } : null,
  };
}

/** Changes since the last archived version, via scripts/lib/diff.mjs when it exists. */
export async function changesView(app, selection) {
  try {
    const mod = await import(new URL('../diff.mjs', import.meta.url).href);
    // Builds archive the current selection too, so compare with the newest snapshot that differs.
    let prev = null;
    if (typeof mod.listHistory === 'function' && typeof mod.canonical === 'function' && selection) {
      const cur = mod.canonical(selection);
      for (const h of mod.listHistory(app) ?? []) {
        const sel = readJsonIf(h.path);
        if (sel && mod.canonical(sel) !== cur) { prev = { version: h.version, label: h.label ?? null, selection: sel }; break; }
      }
    } else prev = await mod.latestHistory(app);
    if (!prev) return { available: true, version: null, changes: [], unchanged: null, note: 'No earlier version to compare with.' };
    const d = await mod.diffSelections(prev.selection, selection);
    return { available: true, version: prev.version ?? null, label: prev.label ?? null, changes: d?.changes ?? [], unchanged: d?.unchanged ?? null };
  } catch (e) {
    return { available: false, version: null, changes: [], unchanged: null, note: `Changes not available (${e.code === 'ERR_MODULE_NOT_FOUND' ? 'diff module not installed' : e.message})` };
  }
}

function matchView(match) {
  if (!match?.requirements) return null;
  return match.requirements.map((r) => ({ id: r.id, kind: r.kind, text: r.text, strength: r.strength ?? null,
    evidence: (r.evidence ?? []).map((e) => ({ ref: e.ref, bullet: e.bullet ?? null, why: e.why ?? '' })) }));
}

/**
 * Build the page state. imageFor(doc, n, file, key) → URL or data URI.
 * A document whose checks did not pass is withheld (blocked) — the preview never shows it.
 */
export async function buildState(app, { imageFor, includeExtras = false } = {}) {
  const check = readJsonIf(path.join(app, 'check.json'));
  const selection = readJsonIf(path.join(app, 'selection.json'));
  const job = readJsonIf(path.join(app, 'job.json'));
  const letterJson = readJsonIf(path.join(app, 'letter.json'));
  const letterCheck = readJsonIf(path.join(app, 'letter', 'check.json'));
  const feedback = readFeedback(app);
  const profileIndex = tryProfileIndex();

  const docs = {};
  const raw = {};
  for (const doc of ['cv', 'letter']) {
    const pdf = path.join(app, DOCS[doc]);
    if (!fs.existsSync(pdf)) continue;
    const c = doc === 'cv' ? check : letterCheck;
    if (!c?.pass) {
      docs[doc] = { blocked: true, reason: c ? 'The latest build has not passed its checks yet — the preview refreshes when it does.' : 'Not checked yet.', errors: c?.errors ?? [], pages: [] };
      continue;
    }
    const pages = docPages(app, doc);
    if (doc === 'cv') mapCvRows(pages, selection ?? {}, { profileIndex });
    else mapLetterRows(pages, letterJson ?? {});
    raw[doc] = pages;
    const imgs = renderPages(app, doc);
    docs[doc] = { blocked: false, pdf_mtime: Math.round(mtime(pdf)), pages: publicPages(pages, imgs, doc, imageFor) };
  }

  const state = {
    app: path.basename(app),
    title: job ? [job.role, job.company].filter(Boolean).join(' · ') : path.basename(app),
    generated_at: new Date().toISOString(),
    round: feedback.round,
    feedback,
    check: check ? { pass: Boolean(check.pass), errors: check.errors ?? [], warnings: check.warnings ?? [], pages: check.metrics?.pages ?? null, paper: check.metrics?.paper ?? null } : null,
    letter_check: letterCheck ? { pass: Boolean(letterCheck.pass), errors: letterCheck.errors ?? [], warnings: letterCheck.warnings ?? [] } : null,
    docs,
    ats: atsView(app, check),
    keywords: keywordsView(check, job, raw),
    integrity: check?.integrity ?? readJsonIf(path.join(app, 'integrity.json')) ?? null,
    changes: await changesView(app, selection),
  };
  if (includeExtras) {
    state.match = matchView(readJsonIf(path.join(app, 'match.json')));
    const review = readJsonIf(path.join(app, 'review.json'));
    const drill = readJsonIf(path.join(app, 'interview.json')) ?? readJsonIf(path.join(app, 'interview', 'interview.json'));
    state.interview = drill ?? (review?.interview_prep?.length ? { interview_prep: review.interview_prep } : null);
  }
  return state;
}
