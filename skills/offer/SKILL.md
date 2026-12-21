---
name: offer
description: Pay and offers — "I got an offer", "compare my offers", "help me negotiate", "is this a good offer?", "what can I ask about salary?", "what are my pay rights?", "they didn't give a salary range", "what should I say about salary?". Shows the country's pay-transparency rights with a polite range request, keeps a salary evidence pack where every figure has a source and a date, records and compares offers (13th month, bonus, pension, currencies with the user's own rates), drafts negotiation emails and call notes from facts only, and walks through the contract checklist. Never invents a number, never gives legal advice.
---

# dossier: offer

Read `../../references/platform.md` first. `dossier` = `node "$DOSSIER_ROOT/scripts/dossier.mjs"`.

Rules for everything below:

- **No invented numbers.** Every figure is the user's, the posting's, the offer letter's, or
  an evidence entry with a source and a date. No "market rate is about…" from memory.
- **Not legal advice.** Say so once whenever rights or clauses come up, and point to the
  sources. Uncertain items stay marked uncertain.
- **Never rank or judge a job by whether it disclosed pay** (postings that show pay are not
  better bets — Huntr even saw lower interview rates on them; disclosure informs, it doesn't rank).
- The user sends every email and makes every call. Drafts only.

Find the application as the track skill does (the folder the user names, or the one whose
company matches). The country comes from `job.json`.

## 1. Pay rights — "what can I ask?", "no salary in the ad"

`dossier pay rights "$APP"` (or `dossier pay rights CH`; `--lang de|fr|it|en`; US: `--state NY`;
`--text` for a readable card). Tell the user in 3–5 lines: the status (in force / pending /
none), what they can ask for, whether pay-history questions are banned, what the posting
shows, and anything `uncertain`. Offer the range-request template (`template`, in the
application's language — fill `[name]` from `status.json` contacts if there is one; the user
adds their name). In a country where the Directive isn't national law yet (DE, FR, NL…), frame it
as "expected practice, soon law", not as a right they can enforce. End with the disclaimer.

## 2. Evidence pack — "what should I ask for?"

Benchmarks the user can cite, stored in `APP/salary.json`:

1. Start with what is already there: `dossier offer facts "$APP"` → `posting_salary`,
   `evidence`, `other_offers`, `stored_expectation`.
2. If the user wants more, web-search for published sources: official national salary
   statistics or calculators (e.g. a federal statistics office's wage calculator), union or
   collective-agreement pay tables, published pay reports, other postings for the same role
   and city that state a range. Prefer official and recent; skip anonymous one-off posts.
3. Each figure the user agrees to keep: `dossier pay evidence "$APP" add --figure "<as the
   source states it>" --source <URL> --date <YYYY-MM-DD the source is from> [--kind
   posting|benchmark|recruiter|other] [--note "role/level/city it applies to"]`. The CLI
   refuses a figure without a source or a date. Things the user heard (a recruiter call)
   take `--source "recruiter call"` and the date of the call.
4. Show the pack as a short table: figure · what it covers · source · date. Point out
   mismatches (another city, seniority, currency, year) rather than averaging them away.
   Don't compute a "fair salary" — the user picks their number.

## 3. Record an offer — "I got an offer"

If the stage isn't `offer` yet: `dossier outcome "$APP" offer --note "…"` (track skill).
Then record the figures **from the offer letter or the user's words**, asking only for what's
missing and matters (base, currency, per year or month, number of salaries):

```
dossier offer set "$APP" --base 9000 --currency CHF --period month --months 13 \
  [--bonus 10000 | --bonus-pct 10] [--pension-employer-pct 8] [--vacation-days 25] \
  [--notice-months 3] [--probation-months 3] [--remote "2 days/week"] \
  [--start 2027-03-01] [--deadline 2027-01-10] [--equity "…"] [--note "…"]
```

`--period year`: `--base` is the yearly salary and `--months` says how many instalments it
is paid in (already included). If a 13th month comes **on top** of a yearly figure, record
the monthly salary with `--period month --months 13`. A revised offer: run `offer set` again
with only what changed — the earlier version stays in `revisions`. Say when the deadline is
(`offer facts` → `days_to_deadline`).

## 4. Compare — "compare my offers", "which is better?"

`dossier offer compare --text`. With different currencies, ask the user for the exchange
rate they want to use (their bank's, today's — their choice; dossier fetches none):
`dossier offer compare --currency CHF --rate EUR=0.95 --rate USD=0.80 --text`
(`EUR=0.95` = 1 EUR is 0.95 CHF). Show annual base, bonus (target unless guaranteed),
employer pension, total cash, then the non-cash terms side by side: salaries per year,
vacation, notice, probation, remote, start, equity. Mention what the numbers leave out (tax,
cost of living, commute, growth) and let the user weigh them — no verdict on their behalf.

## 5. Negotiate — "help me negotiate", "counter-offer"

1. `dossier offer facts "$APP"`. Ask the user, in one batch: what matters most (base, start
   date, remote, title, vacation, signing bonus…), their target figure and their walk-away
   point (never suggest one), and whether they're willing to mention another offer.
2. Draft, in the application's language:
   - **Email**: thanks and enthusiasm in one line; the ask (one or two items, the user's
     figure); the reason, from facts only (cited evidence entry, the posted range, the
     scope of the role, a competing offer only if `other_offers` has one and the user
     agreed); an easy close ("Is there flexibility here?"). ≤ 150 words.
   - **Call talking points**: 4–6 bullets — open, the ask, the evidence (with source), the
     pause, the fallbacks in the user's order (e.g. signing bonus, review in 6 months, an
     extra remote day), how to close ("Could you send the updated offer in writing?").
3. `dossier offer check "$APP" --file <draft> [--allow "<figures the user just said>"]` and
   fix every error: each number in the draft must come from the facts, the profile or the
   user's own words. Fill the `[name]` placeholders it warns about.
4. Hand over as fenced code blocks. When the user reports the outcome, `offer set` the new
   figures.

## 6. Contract checklist — "anything I should check in the contract?"

Walk through `../../references/offer-checklist.md` against what the user has (offer letter
or contract text they paste): list each clause that is present, missing, or unclear, as
**questions to ask** the employer, never as legal conclusions. Flag non-compete, IP
assignment (offer a carve-out list of the user's existing projects from the profile), bonus
conditions, clawbacks, overtime "included", and remote written vs. policy. Close with: not
legal advice — for anything binding, a lawyer, union or works council.

## Salary questions in forms

Screening and form answers about salary follow the screening skill: the user's stored figure
only (`preferences.yaml` → `knockout.salary`), informed by the evidence pack; salary history
is never volunteered (point to the pay-rights card where asking is banned).
