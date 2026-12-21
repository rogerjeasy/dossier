// XYZ coverage and the explainable match score (Resume Matcher-style weighting, computed in code).
import { monthIndex } from './dates.mjs';
import { indexProfile } from './profile.mjs';
import { norm, hasTerm } from './keywords.mjs';

const BULLET_SECTIONS = new Set(['experience', 'projects', 'hackathons', 'opensource']);
// A measurable or verifiable Y: a number, or an outcome word that is checkable.
const Y_RE = /\d|\b(won|winner|award|place|placed|finalist|merged|adopted|deployed to production|in production|live at|published|patent)\b/i;

export function xyzCoverage(selection) {
  const missing = [];
  let total = 0;
  for (const s of selection?.sections ?? []) {
    if (!BULLET_SECTIONS.has(s.key)) continue;
    for (const e of s.entries ?? []) for (const b of e.bullets ?? []) {
      total += 1;
      if (!Y_RE.test(b.text)) missing.push(`${e.ref}#${b.from}`);
    }
  }
  return { bullets: total, with_y: total - missing.length, pct: total ? Math.round((100 * (total - missing.length)) / total) : 100, missing };
}

/** Distinct professional years across selected entries (overlaps counted once). */
export function yearsFromSelection(selection, profile, scope = 'professional') {
  const idx = indexProfile(profile);
  const spans = [];
  for (const s of selection?.sections ?? []) {
    if (s.key !== 'experience' && !(scope === 'any' && ['teaching'].includes(s.key))) continue;
    for (const sel of s.entries ?? []) {
      const e = idx.get(sel.ref)?.entry;
      if (!e?.start) continue;
      spans.push([monthIndex(e.start), monthIndex(e.end ?? e.start, { end: true })]);
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  let months = 0;
  let cur = null;
  for (const [a, b] of spans) {
    if (!cur || a > cur[1]) { if (cur) months += cur[1] - cur[0] + 1; cur = [a, b]; } else cur[1] = Math.max(cur[1], b);
  }
  if (cur) months += cur[1] - cur[0] + 1;
  return Math.round((months / 12) * 10) / 10;
}

/**
 * Explainable match score 0–100 with its parts. It is a tailoring signal, NOT an ATS
 * pass probability. Weights follow Resume Matcher's published scheme.
 */
export function matchScore({ coverage, selection, profile, job, text }) {
  const parts = {};
  parts.key_terms = { weight: 40, value: coverage?.scores.key_terms_pct ?? 0 };
  parts.must_haves = { weight: 20, value: coverage?.scores.must_have_pct ?? 0 };
  const roleWords = String(job?.role ?? '').split(/[^A-Za-z]+/).filter((w) => w.length > 2);
  const head = norm([selection?.header?.headline, ...(selection?.sections ?? []).flatMap((s) => (s.entries ?? []).map((e) => e.title))].filter(Boolean).join(' '));
  parts.title_match = { weight: 15, value: roleWords.length ? Math.round((100 * roleWords.filter((w) => hasTerm(head, w)).length) / roleWords.length) : 100 };
  const keys = new Set((selection?.sections ?? []).map((s) => s.key));
  const want = ['experience', 'education', 'skills'];
  const complete = want.filter((k) => keys.has(k)).length + (selection?.summary ? 1 : 0) + (/@/.test(text ?? '') ? 1 : 0);
  parts.section_completeness = { weight: 15, value: Math.round((100 * complete) / (want.length + 2)) };
  const idx = indexProfile(profile);
  let dated = 0, n = 0;
  for (const s of selection?.sections ?? []) for (const sel of s.entries ?? []) {
    if (!['experience', 'education', 'projects', 'hackathons'].includes(s.key)) continue;
    n += 1;
    const e = idx.get(sel.ref)?.entry;
    const a = monthIndex(e?.start ?? e?.date); const b = monthIndex(e?.end ?? e?.start ?? e?.date, { end: true });
    if (a != null && b != null && a <= b) dated += 1;
  }
  parts.date_consistency = { weight: 10, value: n ? Math.round((100 * dated) / n) : 100 };
  const total = Math.round(Object.values(parts).reduce((sum, p) => sum + (p.weight * p.value) / 100, 0));
  return { total, parts, note: 'Tailoring signal computed in code (Resume Matcher weights); not an ATS pass probability.' };
}
