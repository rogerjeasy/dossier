---
name: screening
description: Answer the questions an application form asks after the resume — "answer these questions", "screening questions", "the form asks…", expected salary / hourly rate, availability, "portfolio or open source?", "teaching experience?", "why this company?" — drafting truthful answers from the user's profile and the application, never filling in a number, a date or a yes/no commitment they haven't given, and handing them over ready to paste.
---

# dossier: screening

Read `../../references/platform.md` first. `dossier` = `node "$DOSSIER_ROOT/scripts/dossier.mjs"`.

Use this when the user pastes the questions of an application form (usually right after the
apply skill finished). Same truth rules as the resume: only facts in the profile, the
application folder or the user's own words.

## 1. Find the application

The folder the user names, or the most recent one in `WORKSPACE/applications/` whose company
matches the questions (confirm only if ambiguous). Read `job.json`, `answers.json`,
`selection.json`, `review.json` (`interview_prep`), and `screening.json` if it exists (an
earlier round for this application).

## 2. Sort every question into one of three kinds

| Kind | Examples | What you do |
|---|---|---|
| **the user's commitment** | expected salary / hourly rate, notice period, start date, "can you sign within 24 h?", "do you accept output-based pay?", relocation, visa sponsorship, yes/no consent | **Never answer for them.** Look for a stored answer first: `preferences.yaml` → `knockout` (`salary`, `hourly_rate`, `notice_period`, `earliest_start`, `relocation`, `remote`; `by_country` overrides — schemas.md). Use it only if it fits this form (same currency/unit); otherwise ask. If there is none, leave the field `null`, and give one line of context (the posted range, a constraint you can see — e.g. their current job, studies) |
| **Facts** | portfolio / GitHub / open source, teaching, languages, years with X, education, "have you worked with X?" | Draft from confirmed profile entries only. Respect `use: never` (and `answers.json` `allow_entries` for this application). Prefer entries that are on the resume, with their live URLs |
| **Motivation** | "why us?", "why this role?", "tell us about a project" | Draft 2–4 sentences from `job.json` (summary, responsibilities) and the strongest resume evidence — no invented enthusiasm about facts you don't have |

### Salary questions

- **Salary history** ("current salary", "salary history", "RAL attuale", "aktuelles Gehalt"):
  never volunteered, never drafted. Mark it `commitment`, leave it `null`, and say in one line
  what the user can do instead (answer with their expectation, or leave it blank if optional).
  Run `dossier pay rights "$APP"`: where `salary_history.asking_banned` is true (e.g. Italy) tell
  them the employer may not ask; elsewhere, that they don't have to share it. Not legal advice.
- **Expected salary / rate**: only the user's stored figure (`knockout.salary` /
  `hourly_rate`, matching currency and unit). As context — never as the answer — show the
  posting's range (`dossier salary parse --file APP/job.md`) and the evidence pack
  (`dossier pay evidence "$APP" list`, each figure with its source). No figure of your own,
  no "market rate".
- If the posting shows no pay and the user wants to ask for the range first, the **offer**
  skill has the pay-rights card and a polite request in the posting's language.

## 3. Check every drafted answer

`dossier outreach-check --kind answer --app "$APP" --text "<answer>" [--max-chars N]`
(pass the form's limit when it shows one). Fix every truth/lint error before showing it.

## 4. Hand over — paste-ready

Write `APP/screening.json` (schema below) **and** `APP/screening.md` (the same answers as
plain text). Then show the user each answer as a **fenced code block** (```text … ```), one per
question — never as a `>` quote: terminal quote bars are copied along with the text and
the line breaks get lost. On macOS, offer to put a long answer on the clipboard
(`pbcopy`), one answer at a time. If the form is online (Greenhouse, Lever, Ashby,
Workday…), offer the **fill** skill: it puts these answers and the PDFs into the form and stops
before Submit.

For each commitment question: one line "your call", the context, and ask for their answer
in a single AskUserQuestion batch only if the form can't be submitted without it.

## 5. Remember

When the user gives a commitment answer (rate, notice period…), ask once whether to save it to
`preferences.yaml` → `knockout` for next time (store the unit and currency, e.g.
`hourly_rate: "USD 70/h"`; a rate they call a one-off stays in `screening.json` only). When they say they submitted, hand over to the
**track** skill (`dossier outcome APP applied …`, with the rate in `--note` if they shared it).

## screening.json

Keep each `text` exactly as the form words it — `dossier fill plan` matches form labels to
it. A one-off answer the user gives here (a rate for this job only) belongs in `answer`.

```json
{
  "at": "2026-11-19",
  "questions": [
    { "id": "q1", "text": "What is your expected hourly rate in USD?", "kind": "commitment",
      "answer": null, "context": "posted range $50–100/h; paid per accepted task" },
    { "id": "q4", "text": "Portfolio or open source?", "kind": "fact",
      "answer": "GitHub: …", "sources": ["opensource:docs-a11y-fix", "projects:helper"] }
  ]
}
```
