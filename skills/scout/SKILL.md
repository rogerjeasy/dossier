---
name: scout
description: Give it a company's careers page (e.g. https://higher.gs.com/results, a Greenhouse/Lever/Ashby/Workday board, any jobs page) and it reads every open role, ranks them against the user's profile, has job-screener agents check which ones they really meet the requirements for, and opens a job board in their browser with a "Generate CV + cover letter" button on each role. Clicks come back here and run the full apply pipeline. Use when the user shares a careers/jobs listing page rather than a single posting, or asks "which jobs at X fit me?", "anything new at X?", "open the job board".
---

# dossier: scout

You are the **orchestrator**. Read `../../references/platform.md` first (plugin root, CLI,
spawning agents, asking questions). `dossier` = `node "$DOSSIER_ROOT/scripts/dossier.mjs"`.
The bar: **within a couple of minutes the user sees an honest shortlist in their browser, and one
click on a role gets them a finished, checked CV for it.** Ask them nothing a file or a sensible
default answers.

## 0. Preflight

1. `dossier doctor` — `onboarding` must be `ready` (otherwise platform.md §0: **setup**
   first, then come back to this careers page). Missing tectonic/poppler only matter once
   they click Generate; mention the fix then, don't block.
2. Input: the careers URL, plus whatever the user wrote around it. A single posting URL (one
   job) belongs to the **apply** skill. Everything else they say is **criteria** — turn it into
   one JSON object (§ Criteria below) and pass it as `--criteria '<json>'`. Don't ask them to
   clarify; pick the reading that keeps more relevant roles, and repeat back in one line what
   you understood so they can correct it ("Looking for: Software Engineer / Full Stack
   Developer · Switzerland, Germany or remote · junior–associate · full-time · mentions Python
   · not Java"). If they gave no criteria at all and `preferences.yaml` has `goals` (saved
   during setup: roles, countries, cities, levels), use those as the criteria and say so.
3. Same company seen before (`dossier scout list`)? Then this is a re-scan: new roles are
   flagged, earlier verdicts and requests are kept, and you screen only what's new. Its
   criteria are kept too, unless the user gives new ones (then pass them; they replace the old).

## Criteria

Only roles that pass the criteria are fetched, screened and shown. Fill only what the user said:

| Key | From words like | Notes |
|---|---|---|
| `titles` | "software engineer or full stack developer", "ML roles" | any one must match the title or team. Synonyms are built in (developer = engineer, full-stack = fullstack, ML = machine learning, SWE). Add the obvious variants yourself ("backend engineer", "platform engineer" for "backend roles") and local-language forms when the site posts in German/French ("Softwareentwickler", "Ingénieur logiciel"). Keep each title short. |
| `countries` | "Switzerland", "UK", "the US" | ISO codes or names |
| `regions` | "Europe", "EU", "DACH", "Nordics", "Benelux", "UK & Ireland", "EMEA", "APAC", "North America", "LATAM", "Middle East" | expanded to countries in code |
| `cities` | "Zurich", "London or Geneva" | spellings like Zürich/Genf/München are handled |
| `remote` | "remote only" → `only`; "or remote" → `also`; "on-site only" → `exclude` | |
| `levels` | intern / working student → `intern`; graduate, entry, junior, analyst → `junior`; `mid`; `associate`; `senior`; lead/staff/principal → `principal`; manager/director/VP → `director` | a range "junior to associate" lists every level in it |
| `employment` | `full-time`, `part-time`, `internship`, `working-student`, `contract`, `temporary` | |
| `keywords` | "must use Python", "React or Vue" → `["python", "react\|vue"]` | every item must appear in the posting; `a\|b` = either |
| `exclude` | "no Java", "not sales", "no VP roles" → `["java", "sales", "vice president"]` | none may appear in the title |
| `posted_within_days` | "posted this week / last 2 weeks / this month" → 7 / 14 / 30 | |
| `notes` | anything else: "visa sponsorship", "teams building AI agents", "hybrid", "no on-call", "good salary" | the screener checks each wish per role (shown as **Your wishes** on the card) |

Unknown words come back in `criteria_warnings` — fix the JSON and re-run `scout rank` with
it. If nothing or very little passes, say so and show the `near_misses`
(roles that fail exactly one criterion, and which one) and suggest which criterion to relax;
never drop a criterion silently. Only when the user says these should
**always** apply, also save them in `preferences.yaml` → `scout:` (same keys); per-company
criteria then override the remembered ones key by key.

## 1. Read every open role

`dossier scout start "<URL>" [flags]` → `SCOUT`, adapter, totals, shortlist size.

- It reads the site's own public job API when it recognises one (Goldman Sachs
  higher.gs.com, Greenhouse, Lever, Ashby, SmartRecruiters, Workday, Recruitee, Personio —
  also when the company page only embeds one of these).
- `needs_browser: true` → use the Playwright tools (platform.md §4): open the URL, close the
  cookie banner, page through every result ("Load more", next page, scroll), and collect
  `[{title, url, location, department}]` with `browser_evaluate`. Write it to
  `SCOUT/import.json` and run `dossier scout import "$SCOUT" "$SCOUT/import.json"`. Never log
  in, never fill a form, never apply.

Tell the user one line, e.g. "Goldman Sachs: 761 open roles, 10 match what you asked for
(Software Engineer / Full Stack Developer · Europe · junior–associate) — reading them
properly now; the board is opening." Without criteria: "65 look relevant to your profile —
reading the top 24".

## 2. Fetch the shortlisted postings and open the board

1. `dossier scout details "$SCOUT"` — full text for every shortlisted role → `SCOUT/jobs/`.
   For any `needs_browser` entry, fetch the page (WebFetch, else Playwright) and save it to
   the `file` given, same header format as the others; failures just stay unscreened.
2. `dossier scout board "$SCOUT"` — opens the board now, so the user watches the verdicts land
   (it shows the ranked shortlist as "Not screened yet" until then). Start
   `dossier scout wait "$SCOUT"` in the background right away (§4), so a click made while
   the screeners run is picked up and the board says **Claude is listening**.

## 3. Screen — agent `job-screener`, in parallel

`dossier scout batches "$SCOUT"` (defaults: top 24 unscreened, 6 per batch). Spawn one
**job-screener** per batch, **all in one message**. Brief (platform.md §2):

```
DOSSIER_ROOT / WORKSPACE / SCOUT: <abs paths>
Task: screen these roles against the user's profile for the job board.
Inputs: <batch.inputs>, SCOUT/profile-digest.json, WORKSPACE/profile/profile.yaml
Output: <batch.output>
Context: <anything the user said about what they want, quoted>
```

Then `dossier scout verdicts "$SCOUT"` (fix or re-run a batch that fails validation).

Tell the user in the terminal, briefly: counts by fit, the top 3 (title · location · score · the
headline), and "Click **Generate CV + cover letter** on any role — or tell me here."
If `dossier connections --company "<company>"` has `matches` (the user's LinkedIn export has
people at this company), add one line: "You know N people at <company> — roles near them are marked
on the board; asking for a referral before applying works far better than applying cold."
Without an export, say nothing here.

## 4. Listen

Start `dossier scout wait "$SCOUT"` in the background (Claude Code: Bash
`run_in_background`; Codex: run it and poll). While it runs the board shows **Claude is
listening**. It returns one event; handle it, then start it again. Requests from the board
are handled **one at a time, oldest first**; don't start `wait` again until the current
request is waiting on the user (its preview is open) or done.

| Event | What you do |
|---|---|
| `requests`, kind `screen` | `scout mark "$SCOUT" <id> --state working` → `scout batches "$SCOUT" --ids <job_ids>` → job-screeners as in step 3 → `scout verdicts` → `scout mark … --state done` |
| `requests`, kind `generate` | §5 for the oldest one |
| `requests`, kind `criteria` | The user typed new criteria on the board (`text`). `scout mark "$SCOUT" <id> --state working` → turn `text` into criteria JSON (§ Criteria; it replaces the old criteria unless they say "also" / "and"; then merge) → `scout rank "$SCOUT" --criteria '<json>'` → `scout details "$SCOUT"` → screen the new unscreened roles (step 3) → `scout mark … --state done`. The board updates by itself; tell the user the new count in one line. |
| `requests`, kind `referral` | The user clicked **Ask for a referral** next to someone they know (`note` = that person's name). `scout mark "$SCOUT" <id> --state working` → `scout show "$SCOUT" <job_id>` for the posting → draft the referral ask exactly as the outreach skill §2–4 does (`dossier connections --company "<company>" --role "<title>"` for the person's position; `dossier linkedin` for the facts; `outreach-check --kind note`), saved to `$SCOUT/outreach/<job_id>.txt` → show it in the terminal as a copyable block → `scout mark … --state done --note "Draft for <first name> in the terminal"`. Nothing is sent. When the user later makes the CV for that role, record the ask on the application: `dossier sent APP --kind referral-ask --to "<name>" --file $SCOUT/outreach/<job_id>.txt`. |
| `preview` `submitted` | the preview change loop for that `app` (preview-loop.md steps 4–5) |
| `preview` `approved` | preview-loop.md step 7 for that `app`, then `scout mark "$SCOUT" <request> --state done` |
| `stopped` | the board was closed: say so in one line; "open the job board" brings it back (`scout board`) |
| `timeout` | start it again |

The user may also ask in the terminal ("make the CV for the second one", "screen the Paris
Strats roles", "only show me London roles now" → criteria as above): map it to the job id (`scout show`) and handle it exactly like a board click
— `scout mark "$SCOUT" <job_id> --state working` creates the request so the board shows it.

## 5. Generate one CV (+ letter) — the apply pipeline, seeded

1. `scout mark "$SCOUT" <request> --state working`.
2. `dossier new --company "<company>" --role "<short role title>"` → `APP`;
   `dossier scout seed "$SCOUT" <job_id> "$APP"` (copies the fetched posting to `APP/job.md`
   and links the application to the board); `scout mark "$SCOUT" <request> --app "$APP" --state working`.
3. Run the **apply** skill (`../apply/SKILL.md`) from its step 1 for this `APP`, with these
   differences — the board click is the instruction, so keep the terminal quiet:
   - job-analyst brief: add `SEEDED: true` — `APP/job.md` already holds the posting.
   - Cover letter: the request's `letter` flag decides (don't ask; a posting that requires
     a letter gets one anyway, and you say so).
   - Language, personal details, references: use `preferences.yaml` for the country without
     asking. Ask only when no remembered answer exists for that country.
   - Content questions: only must-have gaps the screener marked `closable` or the matcher
     can't evidence — at most 3, one batch. Before asking, `scout mark … --state working
     --note "Claude has N questions for you in the terminal"` so the board points them here.
4. When the build passes and the review is done, open the preview
   (`../../references/preview-loop.md`, steps 2–3; the preview preference applies), then
   `scout mark "$SCOUT" <request> --state review` — the board's card gets an **Open preview**
   button. Go back to §4: `scout wait` also returns that preview's submit/approve events, so
   don't run `preview wait` separately.
5. Preview declined (`preview: never`): `report` → `finalize` → `scout mark … --state done`.
6. Anything that stops the pipeline (job text unusable, checks can't pass): `scout mark …
   --state failed --note "<one plain sentence>"` and tell the user. The board offers a retry.

When a request is `done` the card shows the final PDFs, **Apply on their site**, and **I
applied** (records `applied` with route `career-site` on the tracker). Finish with the
apply skill's hand-over in two or three lines, then go back to listening.

## Rules

- The verdicts are the screener's, the CV is the apply pipeline's — never promise the user a
  role "fits" beyond what the verdict says, and never generate content the profile can't back.
- Honour `Not interested` (hidden on the board) — don't screen those again unless they ask.
- Never submit an application, log in, or contact the company. "Apply on their site" is a
  link the user clicks themselves.
- Re-scans (`scout start` on the same URL): screen only new roles; mention "N new since
  <date>" first.
