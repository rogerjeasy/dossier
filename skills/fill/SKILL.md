---
name: fill
description: Fill in an online application form for the user and stop before Submit — "fill the application form", "fill it in for me", "can you do the form?", "apply on their site". Opens the employer's apply page in a browser (Playwright), maps every field to confirmed profile data, stored answers, screening answers and the finalized PDFs, asks only what it can't know in one batch, fills, reads everything back, saves a copy of exactly what was entered, then hands over for the user to review and press Submit themselves. Greenhouse, Lever and Ashby first; Workday with care; never LinkedIn Easy Apply or Indeed.
---

# dossier: fill

Read `../../references/platform.md` first. `dossier` = `node "$DOSSIER_ROOT/scripts/dossier.mjs"`.

**The one rule: never submit.** Never click Submit / Apply / Send / Bewerben / Absenden /
Envoyer / Postuler / Invia / Candidati, or a "Review and submit" step's final button. Never
create an account, type a password, solve a captcha or confirm an email — those are the
user's. Never tick a consent, a legal attestation or a yes/no the user hasn't answered.
Voluntary diversity / EEO questions stay untouched. Saves time; it does not change odds.

## 0. Preconditions

1. The application exists and its documents are ready: the finalized PDFs
   (`<Last>_<First>_CV_<Company>.pdf`, `…_CoverLetter_…pdf`). If not finalized, say so: the
   apply skill finishes first (or the user accepts uploading the last build).
2. The **apply URL** — the employer's own form, not the posting page. Ask if you don't have
   it (job.json `apply_url` / `source.url` is a start).
3. `dossier fill portal <URL>`. LinkedIn (Easy Apply) or Indeed → **stop**: dossier doesn't
   automate them (their terms forbid it). Offer the employer's own career site if the posting
   links one, or paste-ready answers from `screening.md`.
4. If the form has custom questions (motivation, "tell us about…", rates), run the
   **screening** skill first so `APP/screening.json` holds drafted answers — `fill plan`
   uses them.

## 1. Open the form

The user must be able to **see** the filled page, because they review it and press Submit.
Pick the browser in this order:

1. **Claude in Chrome** (`mcp__claude-in-chrome__*`), if connected — the user's own Chrome,
   with their logins; open the form in a new tab (`navigate`, `read_page`/`find`,
   `form_input`, `file_upload`).
2. **A visible Playwright**: the plugin's `playwright-visible` server
   (`mcp__plugin_dossier_playwright-visible__browser_*`; Codex: `playwright-visible`), which
   opens a browser window on the user's screen, or another Playwright server of the user's
   started without `--headless`. The window stays open after the hand-over, so the user can
   check the page and press Submit there.
3. Only the plugin's **headless** Playwright (`mcp__plugin_dossier_playwright__browser_*`;
   Codex: the `playwright` server) — the user can't see or submit that page. Say so, do
   steps 2–4 as a dry run (capture, plan, ask), and hand over the planned values as a
   paste-ready list (code blocks, like the screening skill) plus the file paths to upload.

The steps below name the Playwright tools; the Chrome tools do the same things. If a login
wall, account creation or captcha appears: stop, tell the user what's needed, and wait —
they do it, then tell you to continue. Accept only the cookie banner's "necessary only"
option if one blocks the form.

Portal patterns (`fill portal` prints them too):

- **Greenhouse** — one page: First/Last name, Email, Phone, Location (autocomplete: type the
  city, then pick the suggestion), Resume/CV and Cover Letter ("Attach" file inputs, or
  "Enter manually"), LinkedIn/Website, custom questions (often selects), then an optional
  "Voluntary Self-Identification" block (leave).
- **Lever** — one page: "Full name" (one field), Email, Phone, Current company, Resume upload
  (it may pre-fill fields — read them back), Links (LinkedIn, GitHub, Portfolio, Other),
  "Additional information", custom cards, optional EEO survey (leave).
- **Ashby** — one page: Name, Email, Phone, Resume (may autofill), LinkedIn, custom
  questions (yes/no often as buttons), optional EEO (leave).
- **Workday** — with care. Account creation, sign-in and email verification are the user's
  job. Multi-step: My Information → My Experience (a resume upload parses into rows — check
  every parsed row against the CV and fix wrong dates or titles) → Application Questions →
  Voluntary Disclosures (leave) → Self Identify (leave) → Review. Fill one step at a time and
  read it back; ask before pressing "Save and Continue"; never press "Submit" on Review.
- **Other** — take the full snapshot; same steps.

## 2. Capture the fields

`browser_snapshot`. Write every input the user would fill to a JSON file in the scratch or
application folder:

```json
[ { "id": "<the snapshot ref>", "label": "First Name", "type": "text", "required": true },
  { "id": "e42", "label": "Resume/CV", "type": "file", "required": true },
  { "id": "e57", "label": "Are you legally authorized to work in Switzerland?", "type": "radio", "options": ["Yes", "No"], "required": true } ]
```

`type`: text | email | tel | url | textarea | select | radio | checkbox | file | date |
number. Use the visible label (question text), not the placeholder. Include the options of
selects and radios. Skip buttons; never include Submit. Multi-page forms: one page at a time.

## 3. Plan

`dossier fill plan "$APP" --fields <file> --url <URL>` → per field an `action`:

| action | meaning |
|---|---|
| `fill` / `select` / `check` | put exactly `value` in (source and confidence given) |
| `upload` | attach the file at `value` (the finalized CV / letter PDF) |
| `ask` | dossier has no confirmed answer: the user decides |
| `leave` | don't touch: EEO / diversity, salary history, optional fields with nothing confirmed |

The plan uses only confirmed data: profile personal facts (the email the CV header uses),
`preferences.yaml` → `knockout` (notice period, earliest start, salary, relocation, remote,
work authorization / sponsorship if stored), `APP/screening.json` answers, and the PDFs.
Date of birth and nationality are filled only if this application's CV shows them.
A `medium` confidence value (e.g. an option matched loosely, GitHub as "portfolio") is
worth a glance in step 6.

## 4. Ask once

All `ask` fields in **one** batch (platform.md §3): the label, the options, and the plan's
`hint` / `note` as context (e.g. "profile: Swiss work permit B" for a work-authorization
yes/no — the user still answers). Commitments (`commitment: true`: salary, notice, start
date, relocation, sponsorship) are the user's call — show the posting's range if there is
one (`dossier pay rights APP`), never suggest a number. Salary history is never volunteered.
A required consent box: show its text and ask whether to tick it.

Offer once to save a reusable answer (notice period, start date, relocation, work
authorization, sponsorship) to `preferences.yaml` → `knockout` (by country where it varies).

## 5. Fill

`browser_fill_form` / `browser_type` for text, `browser_select_option` for selects,
`browser_click` for radios and checkboxes, `browser_file_upload` for files (the absolute
paths from the plan). Autocomplete fields (location): type, wait, pick the matching
suggestion. After a resume upload that pre-fills fields, re-snapshot before going on.

## 6. Read back and fix

`browser_snapshot` again. For every field compare what the page shows with the plan (and
the user's answers). Fix each mismatch — parsers and autocompletes often change values.
Check uploads show the right file names. Repeat until it matches, or tell the user which
field won't take the value.

## 7. Keep a copy

`browser_take_screenshot` (full page) into the application folder, then write what the page
shows to `filled.json` — `{ "url": "…", "fields": [ { "id", "label", "value" } ] }` — and run
`dossier fill record "$APP" --file filled.json --screenshot <png> --url <URL>`.
It saves `APP/submission/fields.json` (+ the screenshot, upload hashes, mismatches vs the
plan) so the user has a copy of exactly what they sent. It does not change the stage.

## 8. Stop and hand over

Tell the user, briefly:

- what was filled and uploaded, and what was left blank on purpose (EEO, salary history,
  optional fields) or still needs them (captcha, consent box, anything not taken);
- "Please review the page and press **Submit** yourself."

Leave the browser open on the page. When they say they've submitted, hand over to the
**track** skill (`dossier outcome APP applied --route career-site`).
