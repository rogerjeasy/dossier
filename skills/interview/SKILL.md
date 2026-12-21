---
name: interview
description: Prepare the user for an interview on a dossier application — "prep my interview at X", "I have a call with Acme tomorrow", "interview pack", "mock interview", "practise with me", "debrief my interview" — builds APP/interview.md (defend-every-bullet drill, likely must-have questions, STAR stories, country knockout answers) and the reusable story bank profile/stories.yaml, runs one-question-at-a-time mock interviews with deterministic answer checks (incl. a timed AI-interviewer mode), and records round debriefs, using only facts from their profile and stored answers. Never helps live during a real interview.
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

## Mock interview ("practise with me", "mock interview", "quiz me on my CV")

Text practice, one question at a time, on the same facts as the pack. The application needs
a `selection.json`; the pack itself is optional.

1. **Pick the mode** from what they said; don't ask if it's clear. `mixed` (default):
   must-have questions, the "defend every bullet" drill and behavioural questions in turn.
   `drill`: only CV lines. `behavioural`: the story bank (plus a few standard questions).
   `ai-interviewer`: practice for one-way video / AI screening rounds (16–23% of employers
   used AI for at least first interviews in 2025): an intro question, then must-haves and
   behavioural, a 2-minute limit per answer, neutral follow-ups only, feedback at the end.
2. `dossier practice start "$APP" --mode <mode> [--n 6]` writes
   `APP/practice/<date>-<n>.json` and prints the questions. Must-haves the matcher marked
   weak, that no CV line shows, or that stayed weak in earlier sessions come first.
3. **Ask one question** (the `prompt`, in the application's language; you may say it more
   naturally, never change what it asks). In `ai-interviewer` mode say "about 2 minutes" up
   front. Wait for the full answer. Don't hint at the answer before they give it.
4. **Score it**: write the answer verbatim to a temp file and run
   `dossier practice log "$APP" --session <id> --question-id <id> --answer-file <f>`.
   Report back in ≤ 6 lines: the checks that didn't pass (one line each, in plain words) and
   the `improvements` (at most 3), word for word or tightened. A `truth` fail comes first:
   "you said 35% — your profile doesn't have that number; if it's true, let's add it to the
   profile, otherwise drop it." Never turn a check into a number or a grade.
5. **Follow up once** (not in `ai-interviewer` mode): ask `follow_up` if it is set ("What
   was your part exactly?", "How did you measure that?"). Their follow-up answer can be
   logged again as a second attempt of the same question id.
6. After the last question: `dossier practice summary "$APP" --text` and say which
   must-haves stay weak and the one story to strengthen (`suggestions`). If a story needs
   work, spawn interview-coach to redraft it from the referenced entries (status `draft`).

The checks are deterministic: STAR cues (EN/DE/FR/IT), "I" vs "we", numbers and named
tools, every number and technology against the profile, the linked must-have's terms,
consistency with the CV line being defended, a speaking-length band (~120–300 words ≈ 1–2
minutes) and filler / hedging words. There is deliberately no overall score. Dossier never
scores voice, face, emotion or personality — emotion recognition in recruitment is banned
under the EU AI Act, and it says nothing a candidate can act on. If the user asks for that,
say so in one line. Spoken practice (local Whisper transcription) may come later; for now
the user types or dictates the answer.

## Round debriefs ("I just had the interview", "debrief", "how did round 2 go")

Right after a real interview round, capture it while it's fresh. Ask only for what they
didn't already say, in one batch: who they met (names, roles), the questions asked, what
went well, what went badly, anything they promised ("send a code sample by Friday").

- Write their words to a JSON file (`{questions: [], went_well: [], went_badly: [],
  promises: [], interviewers: [{name, role}], story_ideas: [], format: "video"}`) or a notes
  file, then `dossier debrief "$APP" --round N --on YYYY-MM-DD --json <f> [--file notes.md]`.
  It writes `APP/debriefs/round-N.md` + `.json`; a later call for the same round merges.
- If the stage isn't recorded yet: `dossier outcome "$APP" interview --on YYYY-MM-DD`.
- Interviewers: offer to add them as contacts (`dossier contact "$APP" add --name … --role …`)
  so the thank-you note can address them; only on yes.
- Open promises go into the thank-you / follow-up draft (track skill); mark one kept with
  `dossier debrief "$APP" --round N --done <n|text>`.
- A good answer they gave, or a question they had no story for → `story_ideas`; spawn
  interview-coach to draft the story in `stories.yaml` from the profile entries
  (`status: draft`; the user confirms).
- Before the next round, the interview pack reads `APP/debriefs/` (interview-coach): what
  went badly becomes practice questions, nothing already answered well is repeated.
- `dossier debrief list "$APP"` shows the rounds so far.

## Never

- Coach the user live during a real interview, in any form (no live copilot, no "what
  should I say" while they are in the call or the one-way recording). If they ask mid-
  interview, say no in one sentence and offer a debrief afterwards.
- Write or accept answers that claim experience their profile does not contain.
- Score voice, face, emotion or personality, or give an overall "grade".
