// Final files for an application: report.md, the PDFs under clean names, and the static
// shareable page. Deterministic (no LLM), so the preview server can run it the moment the
// user clicks Approve, and `dossier report` / `finalize` / `preview export` share it.
import fs from 'node:fs';
import path from 'node:path';
import { UserError, readJsonIf } from './util.mjs';
import { appInputs } from './cli.mjs';
import { recordVariant, variantFromApp } from './ledger.mjs';
import { buildReport } from './report.mjs';
import { feedbackPath, readFeedback, approvalIsStale, updateFeedback, approve } from './preview/store.mjs';
import { buildState } from './preview/state.mjs';
import { pageHtml } from './preview/page.mjs';

/** Copy the checked PDFs to "Last_First_CV_Company.pdf" (and the letter). */
export function finalizeApp(dir) {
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
  let warning = null;
  if (fs.existsSync(feedbackPath(dir))) {
    const fb = readFeedback(dir);
    if (approvalIsStale(dir, fb)) {
      throw new UserError('the preview approval is for an older build — run `dossier preview APP` (it opens a new round) and get approval for this build, or `dossier preview round APP` first');
    }
    if (fb.state !== 'approved') warning = `preview round ${fb.round} is "${fb.state}", not approved — finalizing without a preview approval for this build`;
  }
  if (fs.existsSync(letter)) {
    const lc = readJsonIf(path.join(dir, 'letter', 'check.json'));
    if (!lc?.pass) throw new UserError('letter checks have not passed — refusing to finalize');
  }
  if (fs.existsSync(cv)) { const t = path.join(dir, `${stem}_CV_${company}.pdf`); fs.copyFileSync(cv, t); written.push(t); }
  if (fs.existsSync(letter)) { const t = path.join(dir, `${stem}_CoverLetter_${company}.pdf`); fs.copyFileSync(letter, t); written.push(t); }
  recordVariant(dir, variantFromApp(dir));
  return { written, ...(warning ? { warning } : {}) };
}

/** The static shareable page APP/dossier.html (no server, no edit controls, no requests). */
export async function exportStatic(dir) {
  const imageFor = (doc, n, file) => `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
  const state = await buildState(dir, { imageFor, includeExtras: true });
  state.feedback = { round: state.round, state: 'open', items: [], previous: [], decisions: {} };
  state.changes = null;
  const html = pageHtml({ mode: 'static', data: state, title: `${state.title} — dossier` });
  const target = path.join(dir, 'dossier.html');
  fs.writeFileSync(target, html);
  return {
    written: target, bytes: Buffer.byteLength(html),
    pages: Object.fromEntries(Object.entries(state.docs).map(([k, v]) => [k, v.blocked ? 'blocked (checks not passing)' : v.pages.length])),
  };
}

/**
 * Approve the current build and make every final file at once: report.md, the PDFs and the
 * shareable page. The result is stored on the feedback (`finalized`) so the page can offer
 * the files and Claude knows there is nothing left to run. A failure is stored too, never
 * thrown after the approval: the approval stands and Claude finishes the job.
 */
export async function approveAndFinalize(dir, { by = 'page' } = {}) {
  approve(dir, { by });
  const msg = (e) => String(e?.message ?? e).slice(0, 400);
  const notes = [];
  let finalized;
  try {
    // The PDFs are what matters; the report and the shareable page are best-effort extras.
    try { buildReport(dir); } catch (e) { notes.push(`report.md not written: ${msg(e)}`); }
    const { written, warning } = finalizeApp(dir);
    if (warning) notes.push(warning);
    const files = written.map((f) => path.basename(f));
    try { files.push(path.basename((await exportStatic(dir)).written)); } catch (e) { notes.push(`shareable page not written: ${msg(e)}`); }
    finalized = { at: new Date().toISOString(), files, ...(notes.length ? { notes } : {}) };
  } catch (e) {
    finalized = { at: new Date().toISOString(), files: [], error: msg(e) };
  }
  return updateFeedback(dir, (f) => { f.finalized = finalized; });
}
