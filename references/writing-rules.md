# Writing rules (all writers, the reviewer and the letter writer)

## 1. Truth first — non-negotiable

- Use only **confirmed** profile entries (`status: confirmed`, `use` ≠ `never`).
- Every bullet starts from one stored bullet of **the same entry** (`from: <bullet id>`) or
  from a gap answer the user gave for that entry (`from: gap:<id>`).
- You may: choose the best variant, reorder, shorten, merge two bullets of the same entry,
  translate, and mirror the posting's wording **for things the source already says**.
- You may not: add a technology, tool, number, scope, title, seniority, team size,
  employer, date or result that the entry's own text does not contain. A skill listed in the
  skills section is not evidence that it was used in a particular job.
- Never drop a metric that is in the source bullet unless the bullet is cut entirely.
- Never drop a qualifier that limits the claim ("proof-of-concept", "prototype", "supported",
  "contributed", "multiple", "estimated", "member of"): shortening must not inflate scope.
- Titles: use a stored variant from `titles` (or `degree`). New translations are allowed
  only when no stored variant exists in the resume language; they are flagged in the report.
- `dossier build` enforces this mechanically (truth: errors). If it flags you, fix the text
  — do not work around the check.

## 2. Mirror the posting, honestly

- Use the posting's exact terms when they truthfully describe the same thing
  ("LLM-based agents" vs "AI agents" → use the posting's term if the source supports it).
- Each must-have with evidence should be visible in the posting's own words at least once,
  ideally in the top third of page 1 (summary, first experience entry, or skills).
- Do not repeat a keyword more than ~3 times across the whole resume. No keyword lists in
  prose, no hidden or white text, no text in metadata. AI screeners and humans both penalise
  stuffing.
- Missing must-haves are reported as gaps; they are never papered over.

## 3. Bullet style — Google XYZ, always

Every experience, project, hackathon and open-source bullet follows Google's XYZ formula:

> **Accomplished [X] as measured by [Y], by doing [Z].**

- **X** — the result or accomplishment (what changed, what was built and shipped).
- **Y** — the measure: a number, %, time saved, scale (users, teams, policies, participants),
  placing/award, or another verifiable outcome. Lead with it when it is the strongest part.
- **Z** — how: the action and the key technologies that the posting cares about.

Natural word orders are fine as long as all three parts are present, e.g.
"Cut report review time from hours to 5 minutes (Y) for internal teams (X) by building an
end-to-end AI video platform on FastAPI and AKS (Z)."

**Y must be true.** Take it from the source bullet, the entry, or the user's answer — never
estimate, round up, or invent one. If no measurable Y exists:
1. use a concrete, verifiable outcome the source states (deployed to production at <URL>,
   adopted by <team>, won <award>, merged upstream, used by <n> students);
2. if there is none, write the best X-by-Z bullet and list its id in your output's
   `needs_metric` — the orchestrator may ask the user for the number (question budget §7).

Other rules:
- Strong past-tense verb first (present tense allowed for the current role in EN; in FR
  nominal style or passé composé consistently; in DE nominal style or Präteritum). One
  accomplishment per bullet.
- 1–2 lines each (≈ 15–35 words). 2–5 bullets for the most relevant entries, 1–2 for
  secondary ones, none for compact one-liners.
- `**bold**` at most 2 short phrases per bullet: the Y metric or a posting term.
- No first person, no "responsible for", "helped with", "worked on", no filler.
- Spell technologies exactly as the vendor does (PostgreSQL, Next.js, GitHub Actions).
- `dossier build` reports **XYZ coverage** (share of bullets with a measurable Y) as a
  metric and lists bullets without one; aim for every bullet on page 1.

## 4. Summary and headline (skills-summary-writer)

- Headline: the target role title, truthful for the user's level (e.g. "AI / Full-Stack
  Engineer"), max 6 words. Optional where the country table says `summary: avoid`.
- Summary: 2–3 lines, no "I", no clichés ("passionate", "results-driven"). Say what the user
  builds, with what, and one proof point. Only facts present in the profile.

## 5. Language

- Write everything in `answers.lang`: section titles are handled by the renderer; you write
  titles, bullets, summary, taglines and skills labels in that language.
- French: use stored `fr` variants first (skip ones listed in `weak`), otherwise translate the
  confirmed English bullet faithfully — same facts, same numbers. Typographic rules: space
  before `:` `;` `?` `!` is optional in Swiss French; be consistent.
- German (only when the user chose it): stored `de` variants first, else a faithful
  translation. Swiss German spelling uses "ss", never "ß"; Germany and Austria keep "ß".
  Bullets in nominal or past-tense style ("Entwicklung einer …", "Entwickelte …"), no "ich".
- Italian (only when the user chose it): stored `it` variants first, else a faithful
  translation. Bullets start with a past participle or a noun ("Sviluppato …",
  "Progettazione di …"), never "ho" / "io"; formal register throughout.
- Numbers in French, German and Italian: decimal comma ("1,5"); French puts a space before
  the percent sign ("40 %") — the checks treat "1,5" = "1.5" and "40 %" = "40%". Keep
  thousands as the source writes them ("1200" stays "1200"; "1,200" may become "1.200"),
  never with a space: the truth check reads "1 200" as two numbers.
- Never claim a spoken language level that is not in the profile.

## 6. Space budget

The orchestrator gives each writer a budget in **lines** (one bullet line ≈ 95 characters
at 10pt; an entry header = 2 lines; a section heading ≈ 2 lines). Two full pages ≈ 110
lines. Stay within ±10% of your budget; the layout-editor trims, it never pads.

## 7. Question budget — don't saturate the user

Questions cost the user time; ask only what changes the resume.
- **Projects are tiered** per job: `core` (directly evidences a must-have or the role's main
  work), `adjacent` (close enough: shared stack or transferable problem), `unrelated`.
  Select from core first, then adjacent. **Never ask about unrelated projects.**
- One application asks **at most 6 questions in total** (excluding the fixed language /
  personal-details / cover-letter / references choices), ranked by impact:
  1. must-have gaps that could be closed by experience the user has not written down;
  2. confirming GitHub-drafted core projects (one question per repo, merged with "solo or
     team?" when needed);
  3. a missing metric (Y) for the single most important bullet of a core entry;
  4. adjacent-project or nice-to-have questions — only if budget remains.
- Merge related questions; offer concrete options plus free text; "skip" is always fine.
- Every answer the user gives is offered for saving to the profile so it is never asked again.
