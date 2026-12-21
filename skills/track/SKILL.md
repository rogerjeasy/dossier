---
name: track
description: Track what happened to each dossier application after the PDF and keep it moving — "I applied to X", "I got an interview at X on Tuesday", "they rejected me", "status", "follow-ups", "what should I chase?", "draft the thank-you for X", "I sent it", "the recruiter is Jane Smith", "check my email for replies", "what's working?", "how am I doing this week?", "pause my search", "why was I rejected?" — records stages, contacts and what was sent in status.json, shows a board with ages and follow-up hints, an agenda of due follow-ups / thank-you notes / decisions, drafts them in the application's language, reads employer emails into proposed updates the user confirms, and gives interview-rate insights from their own data.
---

# dossier: track

Read `../../references/platform.md` first. `dossier` = `node "$DOSSIER_ROOT/scripts/dossier.mjs"`.
Ask nothing that a file already answers; the only question this skill may ask is which
application the user means, and only when it is ambiguous.

## Stages and routes

Stages: `drafted` → `applied` → `screen` → `interview` → `offer`, or closed: `rejected`,
`ghosted`, `withdrawn`. Routes: `career-site`, `job-board`, `referral`, `recruiter`, `other`.
Every change is appended to `APP/status.json` `history` with the date (schemas.md).

## What the user says → what you do

| The user | Command |
|---|---|
| "status", "where am I", "what's pending" | `dossier status --text` — print it as is |
| "I applied to Acme (via LinkedIn / their site / a referral)" | `dossier outcome APP applied --route <route>` |
| "I applied on Monday" | add `--at YYYY-MM-DD` (resolve the date yourself) |
| "Acme called me", "HR screen next week" | `dossier outcome APP screen --note "<what they said>"` |
| "I got an interview at Acme" | `dossier outcome APP interview --note "…"` → then the interview pack (below) |
| "offer from Acme" | `dossier outcome APP offer` |
| "Acme rejected me" / "no answer from Acme" / "I pulled out" | `rejected` / `ghosted` / `withdrawn` |
| "interview at Acme on Tuesday", "HR call tomorrow at 10" | add `--on YYYY-MM-DD` (the day of the call itself; a new date for a call that hasn't happened yet moves it) |
| "what's working?", "which CVs get interviews?" | `dossier insights --text` |
| "follow-ups", "what should I chase?", "anything due?" | `dossier followups --text` — print it as is (§ Follow-through) |
| "the recruiter is Jane Smith (jane@acme.com)", "I talked to Mia from the ML team" | `dossier contact APP add --name "…" [--role …] [--email …] [--source user\|connection\|posting]` |
| "I sent it", "I followed up with Acme", "sent the thank-you" | `dossier sent APP --kind follow-up\|thank-you\|withdrawal\|referral-ask\|other [--to NAME] [--file APP/outreach/<kind>.txt]` |
| "pause Acme for two weeks", "stop reminding me about Beta" | `dossier snooze APP --days 14` / `--until DATE`; `--off` to undo; "I'm done with it" → a closing stage instead |
| a pasted employer email, "check my email for replies" | § Employer emails |
| "how am I doing this week?", "set a goal of 5 applications a week" | `dossier pace --text` (§ Pace) |
| "I need a break", "pause my search for two weeks", "I'm back" | `dossier pause --weeks 2 [--reason …]` / `--off` |
| "are dossier's scores any good for me?", "which channel works?" | `dossier calibrate --text` |
| "why was I rejected?", "can I get my data?" | `dossier data-request APP` (§ After a rejection) |

Finding `APP`: match the company (and role, if given) against `dossier status` output
(`groups[].apps[].company/role/app`). One match → use it. Several → the most recent
active one unless the user named the role; if still ambiguous, ask one question listing them.
No match → say so and offer to start one with the apply skill.

Route: take it from the user's words ("through a friend" = `referral`, "a recruiter reached
out" = `recruiter`, "on LinkedIn Jobs / jobs.ch / Indeed" = `job-board`, "on their
website" = `career-site`). Unclear → omit `--route`; never ask just for the route.

## After recording

- Confirm in one line: "Acme · AI Engineer → applied (career-site), 10 Nov."
- Stage `interview` (or `screen` with a date): generate the interview pack right away —
  run the **interview** skill for that application (Claude's call, design §8.2). If
  `APP/interview.md` already exists, say where it is and offer a refresh only if the job
  or resume changed since.
- Stage `applied` with route ≠ `referral`: if `dossier connections APP` finds people at
  the company, offer once: "You know 2 people at Acme — want a referral note?" (outreach
  skill). Say nothing when there are none.
- Hints from the board (`follow up?`, `mark ghosted?`, `deadline …`) are shown, never acted
  on without the user: a follow-up email is drafted only when they ask (§ Follow-through).
- A date in the user's words ("on Tuesday", "next Thursday at 2") → resolve it and pass `--on`;
  the agenda then offers the interview pack before it and a thank-you note right after.
- After a call or interview happened: offer a quick debrief once (interview skill § Round
  debriefs: who they met, what was asked, what they promised to send). The thank-you draft then
  uses it (`followup-facts` → `debrief`), and practice targets what went badly.
- Stage `offer`: run the **offer** skill (`dossier offer set APP …`; with several offers,
  `dossier offer compare`; pay rights and negotiation drafts there). An offer `deadline` shows
  on the agenda three days before.
- Stage `rejected` and the same must-have keeps coming up missing: offer the **upskill** skill
  once ("this is the third role that asked for Kubernetes").

## Follow-through

Silence is the most common thing job seekers face; the agenda turns it into small, timely
actions. `dossier followups --text` lists what is due today and in the next 7 days:

| Kind | When (defaults; `preferences.yaml` `followups:` changes them) |
|---|---|
| `follow-up` | 7 d after applying, again 7 d after the first, at most 2; 7 d after an interview with no news |
| `thank-you` | the day of a call / interview (`--on`), up to 2 d after |
| `prep` | 2 d before a dated call / interview — the interview pack (interview skill) |
| `decide` | an offer is open |
| `referral-nudge` | 5 d after a referral ask with no reply: apply anyway, or one friendly nudge |
| `close` | 30 d of silence, or 10 d after the last allowed follow-up: "mark ghosted?" |
| `deadline` / `apply` | a draft whose deadline is ≤ 3 d away / a finished CV not sent after 3 d |

A session-start reminder lists what is due (at most once a day; off with
`followups: {reminders: false}`). When it appears, mention it in one line at a natural moment;
don't derail what the user is doing.

**Drafting** (only when the user asks — "draft the follow-up for Acme", "write the thank-you"):

1. `dossier followup-facts APP --kind follow-up|thank-you|withdrawal|referral-ask` — dates,
   contacts, the stage notes, what was sent before (full text), proof points already on the CV,
   the word limit and the rules. Draft from these facts only, in the application's language
   (`lang`), addressed to the contact if there is one.
2. Shape: follow-up = role + the date they applied + one line of fit + one easy ask; the last
   allowed follow-up says so kindly; never "just checking in" or guilt. Thank-you = one specific
   point the user mentioned from the conversation (ask for one if the history has no note — the
   only question this section may ask), one line of fit. Withdrawal = thanks, a clear withdrawal,
   a reason only if the user gave one. Subject line included for emails.
3. Write it to `APP/outreach/<kind>.txt` and run
   `dossier outreach-check --kind followup|thanks|withdrawal --file … --app APP` (length, truth,
   lint in the application's language). Fix until it passes; show it as a copyable block.
4. The user sends it themselves. When they say they did: `dossier sent APP --kind … --to … --file
   APP/outreach/<kind>.txt` — a copy is kept and the clock restarts.

`close` items are suggestions: record `ghosted` only when the user agrees.

## Employer emails

Paste or connector, the result is always a **proposal** the user confirms.

- **Pasted email**: save it to a temp file and run `dossier inbox-match --file F --from "<sender>"
  --subject "<subject>"`. It returns the matching application, the outcome it signals
  (rejection / screen / interview / offer / acknowledgement) and a `proposal` with the command.
- **"Check my email"** with a mail connector available (e.g. Gmail): search messages since the
  oldest active application's date from the tracked companies' domains or names (read-only;
  never send, label or archive). Run `inbox-match` on each candidate; ignore `ack` ones.
- Show all proposals in one list: "Acme · ML Engineer: applied → interview ('…invite you to an
  interview…')". Record only the ones the user approves (`dossier outcome …`, with `--on` when
  the email gives a date). A rejection gets a one-line, kind acknowledgement — no pep talk.
- No connector and no paste: say the user can paste an email any time; never ask for a password.

## Pace

Job searching is hard on people: about half report harm to their mental health, and choosing
applications selectively is the most common way people cope. So dossier counts **effort the user
controls** (tailored applications, referral asks, follow-ups and thank-yous, practice sessions),
never outcomes, and it never counts streaks.

- `dossier pace --text` shows this week's counts against the user's own goals
  (`preferences.yaml` → `pacing: {weekly: {applications: 5, referral_asks: 2, follow_ups: 3, practice: 1}}`).
  Write goals only when the user names them; suggest them at most once.
- When a goal is met, say so and stop. Never suggest applying to more roles, and never turn a
  missed goal into a guilt line. Silence for 1–2 weeks after applying is normal; say so if
  the user is worried.
- `dossier pause` mutes the session reminders until the date (everything else stays). When the
  user says they're exhausted or taking a break, offer it once.
- The `context` line (a search commonly takes months) is for when the user is discouraged; use
  it once, not as filler.

## After a rejection

Record it in one line and acknowledge it kindly, without a pep talk. Don't offer anything else unless
the user asks why, or `dossier data-request APP` reports `fast_rejection` (rejected within 2 days, often
an automated screen). Then offer once: "If you want to know what they hold on you and how any
automated screening decided, I can draft a data-access request."

`dossier data-request APP [--lang …]` returns the law (GDPR for the EU/EEA, UK GDPR, the Swiss
FADP; none elsewhere), a letter in the application's language, the deadline and notes. Show the
subject and body as a copyable block with the notes, and say it is a template, not legal advice.
The user sends it themselves to the privacy contact in the company's privacy notice. Then:
`dossier sent APP --kind data-request --file <the text>` — the agenda shows when the answer
is due (30 days) and flags it if the deadline passes. When they answer:
`dossier data-request APP --answered`.

## Insights

`dossier insights` needs ≥ 5 applications with an outcome (a response, a rejection,
ghosting, or ≥ 21 days of silence). Below that, print its note and stop. Above it, show the
rates by route, coverage band, pages, letter and language with each group's `n`, and say
plainly: "your data, small sample — these are correlations in your own applications, not
causes". Groups marked `tiny` (n < 3) are listed but not interpreted. Never turn insights
into advice to send more applications.

`dossier calibrate --text` (≥ 8 outcomes) checks whether dossier's own scores lined up with this
user's interviews: by scout fit, scout score band, screener score band, plus a funnel per channel.
When the verdict is `inverted` or there is `no clear pattern`, say so plainly. The scores are
not working for this user yet, so their own judgement should weigh more. Never present it as proof.

## Don't-spray check (used by apply)

`dossier spray-check --company "<company>" [--exclude APP]` returns `{warning}`: more than
15 applications sent in 7 days, or an application to the same company within 90 days. The
apply skill shows the warning once, as one line, and continues unless the user stops it.
