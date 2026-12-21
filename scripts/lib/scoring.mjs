// Screener-style scoring (design v0.3 §6.3): must-haves separately from key-term coverage,
// a key-term target band (never "maximise coverage"), and a HiredScore-style A–D grade
// estimate. Weights and evidence labels: references/scoring.md.

export const SCORING_WEIGHTS = Object.freeze({
  grade: {
    must_haves: 'gate',          // A/B need every scored must-have evidenced; 1 missing → C; more → D
    nice_to_have_for_a: 0.5,     // A additionally needs ≥ 50% of scored nice-to-haves
    judgment: 'excluded',        // check: judgment requirements are left to the reviewer
  },
  band: { low_below: 40, sweet_spot: [40, 59], high: [60, 70], stuffing_above: 70 },
});

const BAND_NOTE = {
  low: 'below the 40–59% target band: add posting terms only where you truly have the experience',
  'sweet-spot': 'in the 40–59% target band',
  high: 'above the target band (60–70%): fine if natural, do not add more terms',
  'stuffing-risk': 'above 70%: stuffing risk — remove repeated or list-like keywords rather than adding more',
};

export function bandOf(pct) {
  const b = SCORING_WEIGHTS.band;
  if (pct == null || Number.isNaN(pct)) return 'low';
  if (pct < b.low_below) return 'low';
  if (pct < b.high[0]) return 'sweet-spot';
  if (pct <= b.stuffing_above) return 'high';
  return 'stuffing-risk';
}

function tally(list) {
  const scored = (list ?? []).filter((r) => r.covered !== null && r.covered !== undefined);
  const covered = scored.filter((r) => r.covered === true);
  return {
    covered: covered.length,
    total: scored.length,
    missing: scored.filter((r) => r.covered === false).map((r) => r.text ?? r.id),
    judgment: (list ?? []).filter((r) => r.covered === null).map((r) => r.text ?? r.id),
    items: (list ?? []).map((r) => ({
      id: r.id, text: r.text, covered: r.covered ?? null,
      evidence: r.check === 'years' ? (r.years_found != null ? [`${r.years_found} years (needs ${r.years_min})`] : [])
        : r.check === 'judgment' ? [] : (r.min ? [`${(r.found ?? []).length} of ${r.min} needed: ${(r.found ?? []).join(', ') || '—'}`] : (r.found ?? [])),
    })),
  };
}

/**
 * coverage: the object keywords.coverage() returns (check.json `coverage`).
 * Returns the screener view: must-haves, nice-to-haves, key-term band and an A–D estimate.
 */
export function screenerScore({ coverage, job } = {}) {
  const notes = [];
  const must = tally(coverage?.must_haves ?? []);
  const nice = tally(coverage?.nice_to_haves ?? []);
  const kt = coverage?.key_terms;
  const keyPct = coverage?.scores?.key_terms_pct
    ?? (kt?.total ? Math.round((100 * (kt.found?.length ?? 0)) / kt.total) : null);
  const band = bandOf(keyPct);

  const missingMust = must.total - must.covered;
  const niceShare = nice.total ? nice.covered / nice.total : 1;
  let grade;
  if (missingMust === 0) grade = niceShare >= SCORING_WEIGHTS.grade.nice_to_have_for_a ? 'A' : 'B';
  else if (missingMust === 1) grade = 'C';
  else grade = 'D';

  if (!coverage) notes.push('no coverage data — run `dossier build` first; grade defaults to an empty requirement list');
  if (!job && coverage) notes.push('job.json missing — requirement texts come from check.json only');
  if (must.judgment.length) notes.push(`${must.judgment.length} must-have(s) need judgment, not keywords (left to the reviewer, not counted): ${must.judgment.join('; ')}`);
  if (must.total === 0) notes.push('no keyword- or years-checkable must-haves in the posting: the grade rests on nice-to-haves only');
  notes.push(`key terms ${keyPct ?? '?'}% — ${BAND_NOTE[band]}`);
  // The grade and the band are independent: they can point "opposite" ways without conflict.
  if ((grade === 'C' || grade === 'D') && (band === 'high' || band === 'stuffing-risk')) {
    notes.push(`grade ${grade} comes only from missing must-haves (${must.missing.join('; ')}) — evidence them truthfully or accept the gap; adding key terms will not raise it. The ${band} band is a separate signal: trim repeated or list-like keywords, do not add more.`);
  }
  notes.push('Grade is an estimate modelled on secondary analysis of Workday HiredScore banding (basic qualifications split A/B from C/D, preferred ones split within); the real model is unpublished. Evidence: Plausible.');
  notes.push('Target band 40–59% comes from Huntr Q2 2026 self-reported, correlational vendor data (interview rate peaks at 40–59%, falls at 60–79%). Evidence: Plausible.');

  return {
    must_have: { covered: must.covered, total: must.total, missing: must.missing, judgment: must.judgment, items: must.items },
    nice_to_have: { covered: nice.covered, total: nice.total, missing: nice.missing, items: nice.items },
    key_terms_pct: keyPct,
    key_terms: kt ? { total: kt.total, found: kt.found ?? [], missing: kt.missing ?? [] } : null,
    band,
    grade,
    weights: SCORING_WEIGHTS,
    notes,
    ...(job?.role ? { role: job.role } : {}),
  };
}
