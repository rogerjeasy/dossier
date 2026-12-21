---
name: outreach
description: Find warm paths and draft truthful outreach — "who do I know at Acme?", "where do I know people?", "write a referral ask", "note to the recruiter", "update my LinkedIn headline / About" — using the user's own LinkedIn export (Connections.csv, never scraped), contacts named in the posting, and only facts from their profile and the posting; ranks people by how close they are to the role, and checks every draft for length, truth and lint before the user sees it. Follow-up / thank-you / withdrawal emails belong to the track skill.
---

# dossier: outreach

Read `../../references/platform.md` first. `dossier` = `node "$DOSSIER_ROOT/scripts/dossier.mjs"`.

Nothing is ever sent, posted or scraped: the user copies the drafts themselves. No contact
lookup outside their own export, no tracked links.

## 1. Who does the user know there?

Referrals are the strongest lever a job seeker has: referred candidates reach interviews far
more often than cold applicants. So look before the user applies, not after.

`dossier connections APP` (or `--company "Name" [--role "…"]` without an application). It reads
the newest `Connections*.csv` under `WORKSPACE/imports/` (LinkedIn → Settings → Data privacy →
Get a copy of your data → Connections). If `source` is null, relay its `note` once and
continue with a recruiter / hiring-manager note instead. A `stale_note` (export > 90 days) is
relayed once, as one line.

Use `ranked` — the people at the company, best first for this role: `works in this area`
(same function as the role; leaders in it first — possibly the hiring manager), `recruiting`,
`leadership`, then anyone else; `partial` company matches ("Google Cloud" for "Google") are
"maybe". Show the top 3 as `name — position · why (connected <date>)`. Never guess anyone's
email or role beyond the CSV.

`posting_contacts` are people or addresses the posting itself names ("Your contact: Jane
Smith") — public, given by the employer: the natural addressee of a recruiter note. Save the
person the user picks: `dossier contact APP add --name … --role … --source connection|posting`.

**Across everything** — "where do I know people?", "who can refer me?": `dossier warm --text`
lists every company in the user's applications and job boards where they know someone, best
people first, with what to do (ask before applying / already asked). It also says when the
LinkedIn headline/About drafts are older than the profile.

## 2. Drafts (≤ 120 words each, resume language unless the user asks otherwise)

| Draft | When | Shape |
|---|---|---|
| Referral ask | a connection at the company | 1 line of real context (how they know each other only if the user says), the role + link, 1–2 proof points, an easy out ("no worries if not") |
| Recruiter / hiring-manager note | no connection, or in addition | role, 2 proof points matched to the top must-haves, one specific fact about the team from the posting |
| LinkedIn invitation note | The user wants to connect first | ≤ 200 characters (`--kind invite`) |
| Follow-up / thank-you / withdrawal | — | track skill § Follow-through (`dossier followup-facts`) |

Facts: **only** from the profile (`dossier linkedin APP` prints them) and the posting
(`APP/job.json`, `APP/job.md`). No invented shared history, no numbers or technologies the
profile lacks, no flattery about the company that the posting doesn't state.

## 3. LinkedIn headline and About

`dossier linkedin [APP]` prints the facts and limits (headline ≤ 220 characters,
About ≤ 2,600). With an application, lead with what that role needs; without one
(`--general`), lead with the user's current role and strongest proof. Headline: role +
2–3 strongest stacks/domains + one proof (an award or a shipped product), no buzzwords.
About: 3–5 short paragraphs — what they build, 2–3 proof points with their numbers from the
profile, what they are looking for (only if the user said so), contact line. First person is
fine on LinkedIn; AI-voice filler is not.

## 4. Check every draft before showing it

For each draft write it to `APP/outreach/<kind>.txt` (or `WORKSPACE/profile/linkedin/`
for LinkedIn text) and run:

```
dossier outreach-check --kind note|invite|headline|about --file <draft> [--app APP]
```

It checks the length limit, that every number and technology is in the profile
(posting-only terms are warnings — fine when they describe the job, never as the user's
experience) and placeholders, and runs the same writing linter as `dossier lint` (same
rules, including the user's `profile/lint-rules.yaml`). Fix every error and re-check; only a
passing draft goes to the user. Lint warnings (buzzwords, AI-voice tells) are fixed too unless
the word is the posting's own. Show them the drafts with their character/word counts.

## 5. Hand-over

Drafts in a copyable block each, the person each one is for, and one line on what to do
next ("send the referral ask first; if no reply in a week, the recruiter note"). If the user
says they sent the referral ask, record it — `dossier sent APP --kind referral-ask --to "<name>"
--file APP/outreach/note.txt` — the follow-up agenda then nudges after 5 days if nothing came
back. When they apply after a referral: `dossier outcome APP applied --route referral`.
