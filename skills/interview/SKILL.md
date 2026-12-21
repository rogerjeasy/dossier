---
name: interview
description: Prepare the user for an interview on a dossier application — "prep my interview at X", "I have a call with Acme tomorrow", "interview pack" — builds APP/interview.md (defend-every-bullet drill, likely must-have questions, STAR stories, country knockout answers) and the reusable story bank profile/stories.yaml, using only facts from their profile and stored answers.
---

# dossier: interview

Read `../../references/platform.md` first. `dossier` = `node "$DOSSIER_ROOT/scripts/dossier.mjs"`.

Runs on request, and automatically when an application moves to `interview` (track skill).

1. **Find the application** the same way the track skill does (`dossier status`, match
   company/role; ask only if ambiguous). It must have a `selection.json` (a finished
   resume); otherwise say the pack needs the application to be built first.
2. **Record the stage** if the user just announced the interview and `status.json` is not
   yet at `screen`/`interview`: `dossier outcome APP interview --note "<what they said>"`.
3. **Knockout answers.** Run `dossier interview facts "$APP"` and look at
   `knockout.missing` (`notice_period`, `earliest_start`, `salary`, `relocation`,
   `remote`). If any are missing **and** the interview is with a recruiter/HR or an AI
   screener (or the stage is unknown), ask the user once, in one batch (platform.md §3),
   with "skip" allowed:
   - notice period, earliest start date, relocation / on-site, remote preference;
   - salary expectation for this country — **their own figure, never suggested by you**
     ("What figure do you want to give? I won't propose one.").
   Offer to store the answers in `WORKSPACE/profile/preferences.yaml` under `knockout:`
   (schemas.md) so they are never asked again; write only on yes. Country-specific values
   go under `by_country` (e.g. `salary: {by_country: {CH: "CHF 95,000"}}`).
4. **Spawn `interview-coach`** (one agent) with the brief from platform.md §2: `APP`,
   `WORKSPACE`, the resume language (`selection.json.lang`), the interview stage/format
   The user mentioned, and their answers from step 3 quoted. Output: `APP/interview.md` and
   updates to `WORKSPACE/profile/stories.yaml`.
5. **Verify**: `dossier interview check "$APP"` must pass (`pass: true`). If it fails,
   send the errors back to interview-coach once; anything left goes to the user as an open
   point, never into the pack.
6. **Hand over** in ≤ 6 lines: path to `interview.md`, the weakest must-have and how the
   pack handles it, new/updated story ids (status `draft` — "read them and tell me which
   are right"), and the open points they must answer themselves. If `dossier.html` exists for
   the application, mention the pack is linked from it.

When the user confirms a story ("the Acme story is right"), set its `status: confirmed` in
`stories.yaml`. When they correct one, edit it (the facts must still come from the entries it
references) — never mark anything confirmed on your own.

Never coach the user live during an interview, and never write answers that claim
experience their profile does not contain.
