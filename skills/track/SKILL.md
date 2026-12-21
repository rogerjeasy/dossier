---
name: track
description: Track what happened to each dossier application after the PDF — "I applied to X", "I got an interview at X", "they rejected me", "status", "what's working?" — records the stage in the application's status.json, shows a git-status-style board with ages and follow-up hints, and gives interview-rate insights from the user's own data once there are enough outcomes.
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
| "what's working?", "which CVs get interviews?" | `dossier insights --text` |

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
  on without the user: a follow-up email is drafted only when they ask (outreach skill).

## Insights

`dossier insights` needs ≥ 5 applications with an outcome (a response, a rejection,
ghosting, or ≥ 21 days of silence). Below that, print its note and stop. Above it, show the
rates by route, coverage band, pages, letter and language with each group's `n`, and say
plainly: "your data, small sample — these are correlations in your own applications, not
causes". Groups marked `tiny` (n < 3) are listed but not interpreted. Never turn insights
into advice to send more applications.

## Don't-spray check (used by apply)

`dossier spray-check --company "<company>" [--exclude APP]` returns `{warning}`: more than
15 applications sent in 7 days, or an application to the same company within 90 days. The
apply skill shows the warning once, as one line, and continues unless the user stops it.
