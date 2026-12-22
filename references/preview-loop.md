# Preview loop (apply, revise, cover-letter)

Runs after the build passes (and after the reviewer round in `apply`), before `finalize`.
`dossier` = `node "$DOSSIER_ROOT/scripts/dossier.mjs"`. Files: `APP/preview/session.json`,
`APP/preview/feedback.json` (schemas.md).

1. **Ask at most once, ever.** Read `preview` in `WORKSPACE/profile/preferences.yaml`
   (top level, default `ask`). `never` → skip to step 7 without asking. `always` → go on.
   `ask` → one question: "Open a preview in your browser before I finalise? (recommended)".
   Store the answer as `preview: always` or `preview: never` and say it's remembered
   ("say 'preview' any time to see one anyway").
2. `dossier preview "$APP"` — refuses unless `check.json` passes; opens the user's default
   browser and prints `url`. An approval belongs to the build it was given on: if a newer
   build landed since (a revise after finalize, a rebuild), `preview` opens a new round
   (`stale_approval_reset: true`) and `preview wait` never returns an old approval. Optional: load the URL once with the Playwright tools and check
   it rendered without console errors. Tell the user in one line: it's open, they can click any
   line to comment or edit, or just tell you here; **Approve** (page) or "looks good" (here)
   finalises: one click on the page makes the final PDFs and offers them for download there.
3. Start `dossier preview wait "$APP"` in the background (Claude Code: Bash
   `run_in_background` or Monitor; Codex: run it and poll). While it runs, every change the user
   types in the terminal goes onto the page: `dossier preview add "$APP" --text "…"
   [--entry REF] [--bullet ID] [--doc cv|letter]`. "Looks good" / "approve" in the terminal
   → `dossier preview approve "$APP"`.
4. **`submitted`** → route every item, one batch per round:
   - `edit` → `answers.json` `user_edits["<entry_id>.<bullet_id>"] = text` and the same text
     as that bullet's `text` in the section file / `selection.json` (letter: entry `letter`,
     paragraph `pN` → `letter.json`). The user's own words are trusted; checks still block
     placeholders and private repo names.
   - `undo` → restore `change.before` for `change.ref` / `bullet_id` / `field`
     (`change.kind: added` → remove it).
   - `comment` → content requests to the owning writer (revise skill's routing table), layout
     requests to layout-editor.
   - Anything that can't be done truthfully (a number or technology the profile doesn't
     have, a claim the user hasn't made) → `dossier preview reply "$APP" --id ID --text "Not
     done: …"` instead of applying it; offer to add the fact to the profile if the user states it.
5. Rebuild: `merge` (if section files changed) → `build` (→ `letter` if there is one) until
   checks pass, via layout-editor for layout fixes. Then **always** `dossier preview round
   "$APP"` — also when every item only got a reply — so the page reloads and `wait` stops
   returning the old `submitted` state. Back to step 3.
6. **`approved`** (page or terminal) → step 7. Approving already made the final files: the
   page's Approve and `dossier preview approve` both write `report.md`, the PDFs under clean
   names and `dossier.html`, and record them in the wait result's `finalized`
   (`{files, notes?}` or `{error}`).
7. `finalized.files` lists the PDFs → nothing to run: name the files in one line (the page
   already offers them for download) and mention any `notes`. Leave the preview running so
   the download links keep working; it stops by itself after 2 idle hours. Only when
   `finalized` is missing or has an `error`: `dossier report "$APP"` → `dossier finalize
   "$APP"` (refuses when the preview approval is for an older build) → `dossier preview
   export "$APP"` (static shareable `APP/dossier.html`; mention it).
8. If the user made any `edit`, ask once at hand-over: "Save your edits to the profile so future
   CVs use them?" → yes: profile-curator `save-answers` with the `user_edits`.
