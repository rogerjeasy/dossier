---
name: revise
description: Make follow-up changes to an existing dossier application without starting over — swap a project, make it 1 page, switch to French, add/remove the photo, reorder sections, tweak a bullet — then rebuild and re-check. Use when the user asks to change a resume or cover letter that dossier already produced.
---

# dossier: revise

Read `../../references/platform.md` first. `dossier` = `node "$DOSSIER_ROOT/scripts/dossier.mjs"`.

1. Find the application: the folder the user names, or the most recent one in
   `WORKSPACE/applications/` (confirm if ambiguous).
2. Classify the change and route it to the smallest owner:
   | Change | Owner |
   |---|---|
   | Personal details, page target, paper | edit `answers.json` + `selection.json.header.include` yourself |
   | Section order, page break, tighten, drop an entry | layout-editor |
   | Swap/add an experience entry or rewrite its bullets | experience-writer (brief: the change + its previous `sections/experience.json`) |
   | Projects / hackathons / open source | projects-writer |
   | Headline, summary, skills | skills-summary-writer |
   | Education, awards, references | education-writer |
   | Language switch | all four writers (+ cover-letter-writer) with the new `lang`; update `answers.json` |
   | Cover letter wording | cover-letter-writer |
   | Exact sentence the user dictates | edit the JSON directly and record it in `answers.json` `user_edits["<ref>.<bullet_id>"]` (their own words are trusted; placeholders and private repo names still block); if it adds a new fact, offer to add it to the profile (profile skill) |
3. After any writer runs: layout-editor (`merge` with the current order — it keeps the
   layout settings — then the build loop). Layout-only changes (spacing, tighten, headings
   moves) need no writer: brief the layout-editor or edit `selection.json` layout settings. For letter-only changes: `dossier letter "$APP"`.
4. Re-run **reviewer** only if content changed materially (new entries, language switch).
5. Preview: if `preferences.yaml` `preview` is not `never` (or the user asks to see it), follow
   `../../references/preview-loop.md` (it runs report → finalize at the end); otherwise
   `dossier report "$APP"`, `dossier finalize "$APP"`. Tell the user what changed (one line
   per change — `dossier diff "$APP" --text` lists it) and the new PDF paths.

Keep the previous PDFs: before rebuilding copy `cv/resume.pdf` to `history/<timestamp>-resume.pdf`.
