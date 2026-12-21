# Scoring — published weights and evidence labels

dossier computes three scores in code (no LLM). None of them is an "ATS pass probability".
Every number in `report.md` and the preview comes from the rules below.

Evidence labels: **Evidence-backed** (controlled or large primary study), **Plausible**
(vendor or secondary data, correlational), **Design judgment** (our call, no outside data).

## 1. Screener view (`scripts/lib/scoring.mjs`, `dossier score APP`)

Input: the keyword coverage `dossier build` measures on the **extracted PDF text**
(`check.json` → `coverage`) and `job.json`.

### Must-haves and nice-to-haves, counted separately

A requirement is *evidenced* when one of its `terms` appears in the PDF text (`check:
keywords`) or the selected experience dates reach `years_min` (`check: years`).
`check: judgment` requirements ("high-growth company", "strong communicator") are **not
scored**: the reviewer and the interview prep handle them. They are listed as `judgment`.

### Grade estimate A–D

| Grade | Rule |
|---|---|
| **A** | every scored must-have evidenced **and** ≥ 50% of scored nice-to-haves |
| **B** | every scored must-have evidenced |
| **C** | exactly one must-have missing |
| **D** | two or more must-haves missing |

Weights (`SCORING_WEIGHTS.grade`): must-haves are a **gate**, nice-to-haves split A from B at
**0.5**, judgment requirements are **excluded**. A posting with no checkable must-have is
graded on nice-to-haves alone (noted in the output).

Why: Workday HiredScore reportedly bands candidates A/B vs C/D by basic qualifications and
splits within a band by preferred ones; grades are assistive and do not auto-reject.
Source: secondary analysis of Workday documentation
([SureShortlist](https://sureshortlist.com/blog/how-workday-match-score-ranks-candidates)).
The real model is unpublished, so this is an **estimate** — **Plausible**.

### Key-term band

`key_terms_pct` = share of `job.key_terms` found in the PDF text.

| Band | Key terms | Meaning |
|---|---|---|
| `low` | < 40% | add posting terms only where the experience is real |
| `sweet-spot` | 40–59% | target |
| `high` | 60–70% | fine if natural; do not add more |
| `stuffing-risk` | > 70% | remove repeated or list-like keywords |

Coverage is **never maximised**: no writer is asked to raise it, and the band only warns.

Why: Huntr Q2 2026 tracker data (n = 12,120 resumes) shows interview rates of 5.38% below
20% coverage, 6.22% at 20–39%, **6.30% at 40–59% (peak)**, 4.40% at 60–79% and 4.95% at ≥ 80%
(small sample) ([Huntr](https://huntr.co/research/job-search-trends-q2-2026)).
Self-reported, unadjusted, single vendor, correlational — **Plausible**. The 70% stuffing
line is **Design judgment** inside the 60–79% decline.

### Output (`screenerScore`)

```json
{ "must_have": { "covered": 2, "total": 2, "missing": [], "judgment": ["..."], "items": [{ "id", "text", "covered", "evidence": [] }] },
  "nice_to_have": { "covered": 4, "total": 4, "missing": [], "items": [] },
  "key_terms_pct": 41, "key_terms": { "total": 17, "found": [], "missing": [] },
  "band": "low|sweet-spot|high|stuffing-risk", "grade": "A|B|C|D",
  "weights": { "grade": {...}, "band": {...} }, "notes": ["..."] }
```

## 2. Match score (`scripts/lib/xyz.mjs`, unchanged)

Tailoring signal 0–100 with Resume Matcher's published weights: key terms **40**, must-haves
**20**, title match **15**, section completeness **15**, date consistency **10**
([Resume Matcher](https://github.com/srbhr/Resume-Matcher)) — **Design judgment** borrowed
from an open-source tool; it measures tailoring, not hiring odds.

## 3. Writing lint (`scripts/lib/lint.mjs`, rules in `lint-rules.yaml`)

Not a score — a list of findings. Placeholders are errors; banned lexicon, weak phrases,
first person, ≥ 3 identical opening verbs, bullet-length coefficient of variation < 0.15
over ≥ 6 bullets, context-free percentages/multipliers, em-dash density > 1 per bullet and
bullets over 40 words are warnings.

Why: non-generative writing assistance raised the probability of being hired by **8%** in a
randomised trial with ~500,000 jobseekers ([NBER w30886](https://www.nber.org/papers/w30886)) —
**Evidence-backed** for writing quality. The AI-voice tells (buzzwords, identical bullet
structure, context-free numbers, placeholders) come from recruiter surveys
([Jobscan](https://www.jobscan.co/blog/can-ats-detect-ai-resume/)) — **Plausible**. A clean
lint does not prove honesty; the truth guardrails and the reviewer do.

## 4. Integrity report (`scripts/lib/integrity.mjs`, `APP/integrity.json`)

Pass/fail items, each with evidence: no hidden-text markup in the `.tex` (white colour, font
< 5 pt, `\phantom`, zero scaling, raw PDF operators, metadata keywords); no word in the PDF
under ~5 pt (word box < 5.5 pt) or off the page; every extracted word printed by the source;
every bullet traced to a profile bullet, a gap answer for that entry or a user edit; numbers
and technologies sourced; titles are stored variants (reframed ones **warn**); links resolve
(4 s timeout; offline or bot walls are "not checked" and never block; broken links warn);
no private repo name or URL; lint summary. `pass` = no item failed.

Why: 22% of hiring managers report catching hidden prompt injections in resumes
([Greenhouse](https://www.greenhouse.com/newsroom/an-ai-trust-crisis-70-of-hiring-managers-trust-ai-to-make-faster-and-better-hiring-decisions-only-8-of-job-seekers-call-it-fair))
— vendor survey, **Plausible**; making the guardrails visible is **Design judgment**.
