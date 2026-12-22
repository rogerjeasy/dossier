---
name: cover-letter
description: Write (or rewrite) the cover letter for an existing dossier application, or for a job URL/description on its own, in the region's letter format and the chosen language, using only facts from the user's profile and cited company facts. Use when the user asks for a cover letter, motivation letter, Motivationsschreiben or lettre de motivation.
---

# dossier: cover-letter

Read `../../references/platform.md` first. `dossier` = `node "$DOSSIER_ROOT/scripts/dossier.mjs"`.

1. **Which job?** If the user points at an existing application folder (or the latest one fits),
   use it — `job.json`, `match.json`, `answers.json` are already there. If they give a new URL
   or text, run steps 0–3 of the **apply** skill (job-analyst, profile-matcher, questions)
   but ask only the letter-relevant questions: language, letter style if the country is
   ambiguous, salary/start date if the posting asks, gaps that matter for the letter.
2. Set `answers.cover_letter = true` and `answers.letter_style` (default from
   `dossier country`).
3. Spawn **cover-letter-writer**. Then `dossier letter "$APP"`; on errors, re-brief the writer
   once with the errors (or fix length yourself by trimming sentences — never add facts).
4. Optional fresh-context check: spawn **reviewer** limited to the letter.
5. Preview: as in `../../references/preview-loop.md` (the Letter tab shows it; clicks map to
   paragraphs `p1…pN`) unless `preview: never`. Approving makes the final files; without a preview, `dossier finalize "$APP"` (requires the CV checks too when a CV exists; for a letter-only
   job, copy `letter/letter.pdf` to `<Lastname>_<Firstname>_CoverLetter_<Company>.pdf`
   yourself). Tell the user the path, word count, proof points used and the cited company
   facts.
