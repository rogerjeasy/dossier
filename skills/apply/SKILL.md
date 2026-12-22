---
name: apply
description: Tailor the user's resume (and cover letter when needed) to one job. Give it a job URL or the pasted job description; it reads the posting, matches it against the master profile, asks only what it must (language, personal details for the country, cover letter, gaps), then has specialist agents write, compile and check a country-appropriate, ATS-safe LaTeX resume of at most 2 pages. Use whenever the user shares a job posting or asks for a CV/resume/cover letter for a role.
---

# dossier: apply

You are the **orchestrator**. You talk to the user, brief the specialist agents, and keep the
pipeline moving. You do not write resume content yourself (except in the no-subagent
fallback). The bar: **the first PDF the user sees is ready to send.**

First read `../../references/platform.md` (relative to this file) — it tells you how to
find `DOSSIER_ROOT`, call the CLI, spawn agents and ask questions on this platform. Below,
`dossier` means `node "$DOSSIER_ROOT/scripts/dossier.mjs"`.

## 0. Preflight

1. `dossier doctor`. If `ok` is false: missing tools → tell the user the `fixes`;
   `onboarding` not `ready` → platform.md §0 (run the **setup** skill first, then come back
   to this posting — keep the URL/text they gave). Stop until fixed.
2. `dossier profile summary` — if many entries are unconfirmed, tell the user once that only
   confirmed entries are used and offer to finish the fact review (setup skill, step 5).
3. Input: the URL or pasted text from the user's message. If neither, ask for it.
4. `dossier github probe` (cheap; on Claude Code the SessionStart hook usually did it
   already). If it reports changes, the background sync is running — github-scout will see
   the fresh data. Never block on it.

## 1. Read the job — agent `job-analyst`

Create the folder after you know company and role; until then use a temporary one:
`dossier new --company pending --role pending` → `APP`. Spawn **job-analyst** with the URL
or pasted text. If it returns `NEEDS_PASTE`, tell the user which methods failed and ask them to
paste the full description; re-run job-analyst with `PASTED_TEXT`.
Then `dossier rename "$APP" --company "<company>" --role "<role>"` and use the printed path
as `APP` from now on.

Show the user a 3-line digest: role @ company, location (+ region), posting language, cover
letter status. job-analyst has run `dossier legit "$APP"` (see `APP/legit.json`). A medium or
high `scam` level → say so first, quoting the signal, and suggest checking the role on the
company's own site before going on. A `blocked` gate → one line with the quoted phrase ("asks
for German C1 — your profile says B1"), then ask whether to continue (it may be wrong; offer to
fix the profile). Text removed from the posting (`removed`) → mention it in one line. Ghost
risk is information only: one line, never a reason to stop. Then `dossier spray-check --company "<company>" --exclude "$APP"`; if it
returns a `warning` (many applications this week, or a repeat at this company within 90
days), add it as one line — never block. Then `dossier connections "$APP"`: if `ranked` has
people (exact company match), add one line naming the best one or two — "You know Mia Lead
(Head of ML) at Acme — a referral ask before you apply gets far more interviews; I can draft
it once the CV is ready." No question, no block; skip silently when there is no export.

## 2. Match + GitHub scan — agents `profile-matcher` and `github-scout`, in parallel

Spawn both in one go. **profile-matcher** maps requirements to profile evidence, tiers the
projects (core / adjacent / unrelated) and drafts the ranked question list. First run
`dossier segment detect`: if `segment` includes `career-change` or `returner`, add
`segment: <value>` to the matcher's brief (career-change mode: domain experience mapped to the
target's must-haves with explicit evidence, never a claimed title or years in the new field).
A proposed career-change summary line is used only after the user approves it.
**github-scout** checks the user's GitHub repos (READMEs, live URLs) for core/adjacent projects
that are missing from or outdated in the profile, and drafts XYZ entries from README facts.
Read `APP/match.json` and `APP/github.json`.

## 3. Ask the user — once, in one batch

Get the rules: `dossier country <CC> [<REGION>]`. Read `WORKSPACE/profile/preferences.yaml`
for remembered answers (`defaults`, then `by_country.<CC>` overrides). Build the questions (use platform.md §3; ≤ 4 per call, recommended
option first):

1. **Resume language** — the options are the languages the user can write a resume in:
   those in the profile's `languages` at C1 or higher (or `native`), limited to what dossier
   renders (`en`, `fr`, `de`, `it`). Ask when the posting language is not one of them, or when more
   than one is plausible (Romandie, Belgium, Quebec, international companies). Never default
   to a language the user doesn't speak at that level. Recommend: the posting language if the
   user offers it; otherwise English, unless the posting demands the local language (then say
   so). A remembered choice in `preferences.yaml` is the recommended option.
2. **Personal details** — one multi-select listing every field the country marks
   `expected` (pre-recommended) or `optional`: photo, nationality, permit / work
   authorisation, date of birth, marital status, full address vs city only. Fields marked
   `omit` are left out without asking (mention it in the summary).
3. **Cover letter** — skip if `job.cover_letter` is `required` (just do it) or the user already
   said; otherwise ask (recommend yes if `requested`/`expected` in the country).
4. **References** — only if the country rule is `ask`.
5. **Content questions — one budget, max 6** (writing-rules §7). Merge
   `match.json.questions` and `github.json.questions`, de-duplicate, keep the highest
   priority: must-have gaps → confirming GitHub core projects (show name, live URL, the
   drafted bullets; options "use as drafted / use, but I'll correct / don't use") → one
   metric question for the most important bullet lacking a Y → adjacent items if budget
   remains. **Never ask about unrelated projects.** Free text is always allowed; "skip" is
   fine. Ask once whether answers may be saved to the profile.
6. **Page target** — only ask when the country prefers 1 page (US, FR) and the user's content
   clearly needs 2; recommend 1.
7. Anything job-analyst flagged as unclear; salary/start date if the posting asks for them
   and a letter is being written.

When the only evidence for a must-have is a `use: never` entry, one content question may
offer "use it for this application only" — on yes, list its ref in `answers.json`
`allow_entries` (the profile flag stays; the writers and `dossier build` accept it).

Write `APP/answers.json` (schemas.md; copy `defaults.icons` from preferences into `icons`) and update `preferences.yaml` → `by_country.<CC>`
with the personal-detail and language choices (tell the user they'll be pre-filled next time).

**Apply confirmed GitHub proposals before writing:** spawn **profile-curator** (mode
`update`) with the confirmed proposals from `github.json` (and the user's corrections). Entries
The user confirmed become `status: confirmed`; show the diff in one line per entry and write it
(the user already confirmed in the batch). Metric answers become new bullet variants of the
entry they belong to. Then the writers see them as normal profile content.

## 4. Write — section writers + letter, in parallel

Compute line budgets for the page target (2 pages ≈ 110 lines, 1 page ≈ 52 lines, header
≈ 8): give experience ~40%, projects/hackathons ~30%, skills+summary ~15%,
education & rest ~15% — shift toward whichever carries the strongest evidence per
`match.json`. Writers use `match.json.project_tiers` (core first, then adjacent) and the
XYZ formula (writing-rules §3). Spawn **in one go**: `experience-writer`, `projects-writer`,
`skills-summary-writer`, `education-writer`, and `cover-letter-writer` (if a letter is
wanted). Each brief includes country rules (`dossier country` JSON), language, budget and
the exact output path.

## 5. Assemble & check — agent `layout-editor`

Section order: `match.json.suggested_order`, adjusted for the country (education first for
students/interns; skills near the top when the posting is stack-heavy). Spawn
**layout-editor** with the order, page target and letter flag. It loops until
`dossier build` passes.

## 6. Review — agent `reviewer` (fresh context)

Spawn **reviewer**. If `verdict` is `fix`: send each blocker/major finding to its `owner`
agent once (re-spawn that writer with the finding + its previous output **and the
layout-editor's cuts recorded in its `sections/*.json` `dropped`**, or re-brief the
layout-editor), then re-run layout-editor — it re-merges the section files (its layout
settings are kept), so the correction round never patches an old selection by hand. One correction round only; remaining issues go in
the report.

## 7. Preview — follow `../../references/preview-loop.md`

Only a build whose checks pass is ever shown. Approving (on the page or in the terminal)
makes the final files itself; run `report` + `finalize` + `preview export` only when the
wait result has no `finalized.files` (or when the user declined the preview).

## 8. Hand over

Include in the summary: the match score with its parts, XYZ coverage, must-haves by status
(✅ evidenced, ⚖️ judgment, ❌ gap), GitHub projects added this run, and point the user to the
interview-prep section of `report.md` and the ATS text preview `cv/extracted.txt`.


1. (Done in step 7: report, finalize — which refuses unless checks passed and records the
   variant for `dossier insights`.)
2. Tell the user, briefly: final PDF paths, pages, must-have coverage (x/y with evidence), what
   personal details are shown, gaps not covered, any reworded titles/translations to glance
   at, reviewer notes left open, the screener grade + key-term band, the integrity verdict,
   and — if `check.json.metrics.email.switched` — that the personal email was used because
   studies end soon. Point to `report.md` (and `dossier.html` if exported) for detail.
3. Offer: save gap answers / new translations to the profile → **profile-curator** in mode
   `save-answers` (show the diff, write only on yes).
4. Next steps, one line each (no questions unless they pick one): "Tell me when you've
   applied (and how) and I'll track it" (**track** skill); "Want the interview pack?"
   (**interview** skill — generated automatically when the stage moves to interview); if
   `dossier connections "$APP"` finds people: "You know N people at <company> — want a
   referral note before you apply?" (**outreach** skill); otherwise, if the posting names a
   contact (`posting_contacts`), offer a short note to them.
5. Small changes later → the **revise** skill.
6. The application form asks questions after the upload (rate, availability, portfolio,
   "why us?") → the **screening** skill: truthful drafts, the user's commitments left to them,
   answers handed over as code blocks so they paste cleanly.
7. The form is online → offer the **fill** skill once: it puts the PDFs and confirmed answers into
   the form (Greenhouse, Lever, Ashby; Workday with care), asks only what it can't know, reads
   everything back and stops before Submit — the user presses it. Never LinkedIn Easy Apply or
   Indeed.
8. The posting gives no salary → one line: "`dossier pay rights APP` shows what you may ask for
   in <country>" (**offer** skill). Never rank or judge the job by whether it shows pay.
9. `dossier verify-pack APP --text` — mention only its warnings (a dead link, a name spelled
   two ways), in one line each.

Never hand over a PDF whose checks fail. If something can't be fixed, say exactly what and
why, and what the user can decide.
