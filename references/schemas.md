# dossier data contracts

Every agent reads and writes these files. Paths are relative to the application
folder `APP` (`<workspace>/applications/<date>_<company>_<role>/`) unless stated.
The CLI (`node <DOSSIER_ROOT>/scripts/dossier.mjs`) validates and consumes them.

Localised values (`Loc`) are either a plain string or a map `{en: ..., fr: ..., de: ...}`.
Dates are `YYYY-MM` (or `YYYY`, or `present`). Never write LaTeX anywhere — plain text
only; `**bold**` is the only inline markup allowed in bullets, summary and letters.

---

## profile.yaml (`<workspace>/profile/profile.yaml`) — the master profile

```yaml
version: 1
personal:
  first_name: Alex
  last_name: Example
  address: { street: ..., postal_code: "8000", city: Zurich, country: { en: Switzerland, fr: Suisse, de: Schweiz } }
  phone: "+41 ..."
  email: ...
  github: alexexample         # handle only
  linkedin: alex-example       # handle only
  homepage: www.example.com
  nationality: { en: Canadian, fr: Canadienne, de: Kanadisch }
  permit: B                    # Swiss permit type
  work_authorization: { en: "...", fr: "..." }   # optional free text for non-CH countries
  marital_status: { en: Single, fr: Célibataire, de: ledig }
  date_of_birth: "1995-03-07"  # quoted YYYY-MM-DD
  photo: photo.jpg             # file in <workspace>/profile/
languages:
  - { name: { en: English, fr: Anglais, de: Englisch }, level: C2, level_label: { en: Fluent, fr: Courant } }
experience:                    # also: education, projects, hackathons, opensource,
  - id: acme                   #       awards, teaching, supervision, references
    status: confirmed          # confirmed | unreviewed  (only confirmed entries are used)
    use: auto                  # auto | always | never
    org: Acme Insurance
    location: { en: "Zurich, Switzerland", fr: "Zurich, Suisse" }
    start: 2025-11
    end: present
    titles: { en: [variant 1, variant 2], fr: [variante] }
    tech: [Python, FastAPI, React]          # technologies actually used in this entry
    links: [ { url: "https://...", label: Live } ]
    bullets:
      - id: acme-agents        # unique within the entry
        tags: [ai-agents, platform]
        en: [ "variant A", "variant B" ]    # every wording found across the source folders
        fr: [ "variante" ]
        weak: { fr: [0] }      # optional: indexes of variants the user marked weak
    notes: free text (never rendered)
skills:
  categories:
    - { id: languages, label: { en: Programming languages, fr: Langages }, items: [Python, Go, ...] }
```

Section-specific fields:

| section | fields used by the renderer |
|---|---|
| experience | `org`, `titles`, `location`, `start`, `end`, `tech`, `bullets` |
| education | `degree` (Loc or `{en: [..]}`), `institution`, `location`, `start`, `end`, `bullets` |
| projects | `name`, `tagline` (Loc), `tech`, `links`, `start`, `end`, `bullets` |
| hackathons | `project`, `award` (Loc), `event`, `location`, `date` or `start`/`end`, `links`, `tech`, `bullets` |
| opensource | `title`, `project`, `links`, `date`, `tech`, `bullets` |
| awards / teaching / supervision | `title`, `org`, `location`, `start`/`end`/`date`/`term`, `bullets` |
| references | `name`, `role`, `institution`, `email`, `phone` |

Refs: an entry is addressed as `"<section>:<id>"`, e.g. `experience:acme`.

## preferences.yaml (`<workspace>/profile/preferences.yaml`)

```yaml
defaults:          # applies to every country unless by_country overrides
  include: { phone: true, email: true, github: true, linkedin: false, homepage: false }
by_country:
  CH: { include: { photo: true, nationality: true, permit: true, date_of_birth: false, marital_status: false, address: full }, references: false, lang_when_posting_de: en }
```

---

## job.json — written by job-analyst

```json
{
  "company": "Example AG", "role": "AI Engineer", "seniority": "junior|mid|senior|lead|intern|working-student",
  "employment": "full-time|part-time|internship|contract",
  "location": { "city": "Zurich", "country": "CH", "region": "CH-DE", "remote": "onsite|hybrid|remote" },
  "posting_language": "de",
  "summary": "two sentences: what the team does and what this role is for",
  "must_haves":   [ { "id": "m1", "text": "3+ years Python in production", "terms": ["Python"],
                      "check": "keywords" },
                    { "id": "m2", "text": "2-8 years of engineering experience", "check": "years", "years_min": 2,
                      "years_scope": "professional|any" } ],
  "nice_to_haves":[ { "id": "n1", "text": "Kubernetes", "terms": ["Kubernetes", "K8s"] } ],
  "key_terms": ["LLM", "RAG", "FastAPI"],
  "responsibilities": ["..."],
  "culture_signals": ["..."],
  "cover_letter": "required|requested|optional|not-mentioned",
  "application_notes": "e.g. 'CV only', 'include certificates', salary expectations requested",
  "contact": { "name": "Ms. Maria Muster", "title": "Talent Acquisition", "email": null },
  "address": { "street": "...", "postal_city": "8001 Zürich" },
  "reference_number": "12345",
  "deadline": "2026-11-15",
  "source": { "url": "https://...", "method": "webfetch|api|playwright|pasted", "fetched_at": "2026-10-28" }
}
```

`check` says how `dossier build` verifies a requirement: `keywords` (default — one of `terms`
must appear in the PDF text; with `"min": N`, at least N of them — use this for a list the
posting wants "a mix of", e.g. 8 "Required Skills" tags when the qualifications only ask for
"multiple languages": one requirement `{"terms": [...8 tags], "min": 3}`, not 8 must-haves), `years` (computed from the dates of the selected experience
entries: `professional` = experience section only, `any` = experience + research), or
`judgment` (not keyword-checkable, e.g. "high-growth company", "strong communication" — left
to the reviewer, never counted as covered by a keyword hit).

Matching is case- and punctuation-insensitive and accepts other word forms of the same word
("Debugged" counts for "debugging", "deployments" for "deployment"; words under 5 letters,
like "Go" or "Rust", match exactly).

`terms` are short, matchable skill names written the way they would appear in a resume
in the **resume language** (tech names are usually language-neutral; for soft skills in
another language give `{"en": "...", "fr": "..."}`).

## match.json — written by profile-matcher

```json
{
  "requirements": [
    { "id": "m1", "kind": "must", "text": "...", "strength": "strong|partial|none",
      "evidence": [ { "ref": "experience:acme", "bullet": "acme-agents", "why": "..." } ] }
  ],
  "ranking": [ { "ref": "experience:acme", "score": 0.95, "why": "..." } ],
  "gaps": [ { "requirement_id": "m3", "question": "Have you used Kubernetes in production? If yes, where and how?", "likely_refs": ["experience:acme"] } ],
  "project_tiers": [ { "ref": "projects:claims-chatbot", "tier": "core|adjacent|unrelated", "why": "..." } ],
  "questions": [ { "id": "q1", "kind": "gap|metric|github|adjacent", "priority": 1, "question": "...", "options": ["..."], "refs": ["..."] } ],
  "suggested_order": ["experience", "projects", "hackathons", "skills", "education"],
  "suggested_headline": "AI Engineer",
  "notes": "..."
}
```

## github.json — written by github-scout (`APP/github.json`)

Repo tiers (`core|adjacent|unrelated`), `proposals` (`new` entries drafted from README facts
with `status: unreviewed`, or `enrich` additions to existing entries — links, tech, XYZ
bullet variants), `evidence` (README quote per drafted bullet), `needs_metric`, and at most 3
`questions`. Raw scan data: `<workspace>/github/repos.json` (`dossier github`): top level
`includes_private` (false = public list only); per repo `id` (GraphQL node id, stable across
renames), `full_name`, `owner`, `owned` (false = org or collaborator repo), `private`.

## answers.json — written by the orchestrator after asking the user

```json
{
  "lang": "en", "country": "CH", "region": "CH-DE", "paper": "a4", "pages": 2,
  "include": { "photo": true, "address": "full", "nationality": true, "permit": true,
               "date_of_birth": false, "marital_status": false, "phone": true, "email": true,
               "github": true, "linkedin": true, "homepage": false, "work_authorization": false },
  "cover_letter": true, "letter_style": "ch", "references": false,
  "gap_answers": [
    { "id": "g1", "requirement": "Kubernetes in production", "has": true,
      "entry_ref": "experience:acme", "text": "Deployed the claims-chatbot service on AKS (Azure Kubernetes Service).",
      "skill": "Kubernetes", "save_to_profile": true }
  ],
  "allow_entries": ["projects:side-game"],
  "icons": false,
  "notes": "anything else the user said"
}
```

A gap answer is usable as bullet source `"from": "gap:<id>"` **only** inside the entry it
names (`entry_ref`); `skill` lets that skill appear in the skills section.

`icons: true` puts phone/mail/LinkedIn/GitHub icons in the header (hidden from text extraction; merge copies it to `selection.header.icons`); the city-only address also shows `personal.address.region` when it differs from the city.

`omit_entries` lists entry refs the user explicitly asked to leave off this CV ("remove the Awards"); the timeline check then reports a gap they would cover as a warning instead of demanding them back. Only the orchestrator writes it, and only from the user's words.

`allow_entries` lists `use: never` entries the user allowed **for this application only**
("use the side-game project here, keep it off elsewhere"). The truth checks then accept them; the profile
flag is not changed. Only the orchestrator writes it, and only from the user's answer.

## sections/<writer>.json — written by each section writer

```json
{
  "sections": [
    { "key": "experience", "title": null,
      "entries": [
        { "ref": "experience:acme", "title": "<one stored title variant>",
          "why": "one line: why it is in and placed here",
          "bullets": [ { "from": "acme-agents", "text": "final wording (XYZ)", "why": "which requirement it serves / what changed" } ] },
        { "ref": "experience:uni-research", "compact": true, "why": "keeps the timeline complete (CH)" }
      ] }
  ],
  "dropped": [ { "ref": "experience:cleaner", "why": "not relevant, timeline already covered" } ],
  "needs_metric": [ { "ref": "experience:acme", "bullet": "acme-agents", "question": "How many teams/agents use it?" } ],
  "headline": "only skills-summary-writer sets this",
  "summary": "only skills-summary-writer sets this"
}
```

- `key` ∈ experience | education | projects | hackathons | opensource | awards | teaching | supervision | references | skills.
- Skills section: `{ "key": "skills", "languages": true, "rows": [ { "label": "Cloud & DevOps", "items": ["Azure", "Docker"] } ] }` — every item must exist in the profile (skill categories or an entry's `tech`), or be a gap-answer `skill`.
- Projects may set `"tech": [...]` (subset of the entry's `tech`) and `"tagline"`.
- `compact: true` renders title / organisation / dates only.

## selection.json — produced by `dossier merge`, then owned by layout-editor

Merged sections plus header data:

```json
{ "lang": "en", "country": "CH", "region": "CH-DE", "paper": "a4",
  "header": { "headline": "AI Engineer", "include": { "...": "from answers.json" } },
  "summary": "...", "sections": [ ... ], "dropped": [ ... ],
  "layout": { "tighten": 0 } }
```

Layout-editor may additionally set `"break_before": true` on a section (page break),
`layout.tighten` 0–2, `layout.entry_gap` (mm between entries, 2.5–5, default 3.5),
`hackathons_as` / `opensource_as`. `dossier merge` keeps all of these on a re-merge. It may shorten/remove bullets or entries; it may never add text that
did not come from a writer.

## check.json — produced by `dossier build`

`{ pass, errors[], warnings[], metrics{pages, paper, page_fill[], coverage{...}}, coverage{...}, rewrites[] }`.
Errors must be zero before handing over. Warnings are reported.

## review.json — written by reviewer

```json
{ "verdict": "ship|fix",
  "interview_prep": [ { "requirement": "...", "story": "which entry/bullet to tell, in STAR form", "likely_questions": ["..."] } ],
  "findings": [
  { "severity": "blocker|major|minor", "where": "experience:acme#acme-agents",
    "issue": "...", "fix": "...", "owner": "experience-writer|projects-writer|skills-summary-writer|education-writer|cover-letter-writer|layout-editor",
    "status": "open|fixed|wontfix" } ] }
```

## letter.json — written by cover-letter-writer

```json
{ "style": "ch|dach-din5008|fr-formal|it-formal|anglo", "lang": "en", "country": "CH", "region": "CH-DE",
  "date": "2026-10-28", "place": "Zurich",
  "recipient": { "company": "...", "department": "...", "contact": "...", "street": "...", "postal_city": "...", "country": null },
  "subject": "Application: AI Engineer (Ref. 12345)",
  "salutation": "Dear Ms. Muster,",
  "paragraphs": [ "...", "...", "..." ],
  "closing": "Kind regards,",
  "enclosures": ["CV"],
  "sources": [ { "url": "https://company/about", "quote": "fact used about the company", "note": "..." } ] }
```

`consent` (optional, letter.json and selection.json): the data-protection consent line at
the end of the letter / CV. Omitted → the country rule decides (`privacy_consent: expected`
in Italy prints the standard GDPR line in the document's language); a string replaces the
text; `false` drops it. Fixed words ("Subject"/"Objet"/"Betreff"/"Oggetto", "Enclosures"…)
are printed by the renderer in `lang` — `subject` holds only the subject itself.

## v0.3 additions

**profile.yaml**
- `experience[].team` (Loc, optional) — printed as "Title, Team". Writers choose the bare
  stored title; a legacy title with the team glued on is stripped by the renderer.
- `personal.email_personal` (optional) — used in the header instead of `personal.email`
  when that one is academic (`stud.`, `student.`, `.edu`, `.ac.`) and an education entry
  ends within 9 months or before `job.start_date`.

**preferences.yaml** (top level, under `defaults:` or `by_country.<CC>:`)
- `preview: ask|always|never` (default `ask`) — references/preview-loop.md.
- `ui_language: en|fr|de|it` (top level) — the language dossier talks to the user in and the
  browser pages' language (each page has a switcher). Set by setup from the language the user
  writes in. Not the documents' language (that is per application).
- `updates: {check: false}` (top level) — no daily "a newer dossier is out" check at session
  start (state in `~/.config/dossier/update-check.json`).
- `hackathons_as: section|projects|experience` (default `section`); `selection.hackathons_as`
  overrides per application.
- `opensource_as: section|projects|experience` (default `section`, an "Open Source" heading);
  `selection.opensource_as` overrides per application.
- `email_choice: auto|personal|primary` (default `auto`).
- `github_sync: daily|session|off`.
- `knockout: {notice_period, earliest_start, relocation, remote, salary, hourly_rate}` —
  salary and hourly rate are only ever the user's own stored figures (`"…"` or
  `{by_country: {CH: "…"}, default: …}`). Read by the interview and screening skills.
- `followups: {first_after: 7, then_every: 7, max: 2, close_after: 30, thank_you_within: 2,
  referral_wait: 5, reminders: true}` — the follow-up cadence (days) and the session-start
  reminder (track skill § Follow-through). Any key may be left out.

**answers.json** — `user_edits: {"<ref>.<bullet_id>": "text"}` (letter: `"letter.pN"`):
The user's own wording from the preview or the terminal. Trusted as their statement (tech /
number / length checks skipped); placeholders and private repo names still block.

**check.json** gains
- `ats: {extractors: {layout: 'cv/extracted.txt', raw: 'cv/extracted.raw.txt', plain:
  'cv/extracted.plain.txt'}, issues: [{extractor, line|null, line_text, message, severity}],
  parse_score}`; `metrics.email {used, switched, reason?}`, `metrics.ats_parse_score`.
- `lint: {findings: [{rule, severity, where, text, message}], errors, warnings}` — `where` is
  `<ref>.<bullet_id>`, `summary`, `headline`, `letter` or `bullets`.
- `score` (scoring.mjs `screenerScore`): `{must_have: {covered, total, missing, judgment,
  items}, nice_to_have: {…}, key_terms_pct, key_terms, band: low|sweet-spot|high|stuffing-risk,
  grade: A|B|C|D, weights, notes, role}` — references/scoring.md.
- `integrity: {pass, summary: {pass, fail, warn, not_checked}, items: [{id, label, status:
  pass|fail|warn|not_checked, detail, evidence?}]}`; `dossier integrity APP --links` writes
  the same to `APP/integrity.json` with links checked.
- `version` — the `history/vN-selection.json` snapshot this build archived.

**APP/history/vN-selection.json** — one per distinct build (labelled snapshots
`vN-selection.<label>.json` share the sequence). `dossier diff APP` compares them.

**APP/preview/** — `session.json {url, port, pid, round, token, app, started_at,
stopped_at, log, opened}`; `feedback.json {version: 1, round, state: open|submitted|approved,
seq, items, decisions, submitted_at, approved_at, approved_by: page|terminal, approved_build,
finalized?: {at, files: [file names in APP], notes?} | {at, files: [], error}, previous: […]}`
(`finalized` = what approving made: report, PDFs, `dossier.html`; cleared by a new round). Item: `{id: "r<round>-<n>", round, source: page|terminal, kind: comment|edit|undo,
target: {doc: cv|letter, entry_id, bullet_id, line_text, page, bbox}, text, at, reply?:
{text, at}, change?: {kind, section, ref, bullet_id, field, before, after}}`. Special
`entry_id`s: `header`, `summary`, `skills`, `letter` (bullet ids `p1…pN`, `subject`,
`salutation`, `closing`). `dossier preview export` writes `APP/dossier.html`.

**APP/status.json** (track skill) — `{stage: drafted|applied|screen|interview|offer|rejected|
ghosted|withdrawn, route: career-site|job-board|referral|recruiter|other|null, history:
[{stage, at, on?, note?}], variant: {cv_sha, coverage_band, pages, letter, lang, at} | null,
contacts?: [{id, name?, role?, email?, url?, source: user|connection|posting, note?, added}],
sent?: [{kind: referral-ask|follow-up|thank-you|withdrawal|other, at, to?, file?, note?}],
snooze_until?: YYYY-MM-DD}`; no file = drafted. `variant` is recorded by `finalize`. `on` = the
day of the call / interview (`--on`); `at` = when it was recorded. `sent[].file` is a copy of
exactly what was sent, under `APP/outreach/sent/`. Any new stage or sent item ends a snooze.
`<workspace>/applications/.digest.json` remembers what the session-start reminder last showed.

**APP/interview.md** + **`<workspace>/profile/stories.yaml`** (interview skill) —
`{version: 1, stories: [{id, title, lang, refs: ["section:id[#bullet]"], situation, task,
action, result, themes, questions, used_in, status: draft|confirmed|retired, updated}]}`;
every number and technology must be in the referenced entries (`dossier interview check`).

**`<workspace>/profile/lint-rules.yaml`** — overrides for references/lint-rules.yaml
(format in that file's header).

**`<workspace>/imports/Connections.csv`** — the user's LinkedIn data export (outreach skill);
never scraped.

### Around the application: watchlist, legitimacy, forms, pay, practice, pace

**preferences.yaml** (top level, besides the keys above)
- `gates: {needs_sponsorship: true|false, authorized: [CH, EU, UK], languages_min: B2, deal_breakers: ["on-call"], enabled: true}`
  — hard gates for scout and `dossier legit`. Leave a key out to infer it from the profile:
  `authorized` from `personal.nationality` (an EU/EFTA nationality covers EU/EFTA),
  `personal.permit` (CH) and `personal.work_authorization`; `needs_sponsorship: false`
  passes every authorisation gate; `languages_min` = the level assumed when a posting names a
  language without one (default B2); `deal_breakers` = phrases that block a posting;
  `enabled: false` turns gates off.
- `watch: {reminders: true}` — the session-start watchlist notice.
- `pacing: {weekly: {applications, referral_asks, follow_ups, practice, tailored}}` — the user's
  own weekly effort goals (`dossier pace`); no key = no goal.
- `segment: career-change|returner|new-grad|standard` (or a list) — `dossier segment detect`;
  the apply skill passes it to profile-matcher.
- `knockout:` also accepts `work_authorization` and `sponsorship` (yes/no or text, plain or
  `{by_country, default}`), used by `dossier fill plan`; without them those questions are asked.

**profile.yaml** additions
- `career_breaks: [{id, start, end|present, reason: Loc}]` (top level) — the user's own short
  reason; never rendered, never counted as experience; marks a timeline gap as explained.
- `private: true` on a project / hackathon / open-source entry — no public link expected.
- `credential_url` / `credential_id` on a certification entry (or `kind: certification`).

**scouts/watch.json** — `{version: 1, seen_at, watches: {<scout folder>: {company, every:
daily|weekly, added_at, last_run, last_ok, last_error, errors: [{at, error}] (last 5), runs,
new: [{id, title, location, country, url, score, posted_at, first_seen, found_at, gate,
gate_status: ok|unclear|blocked, ghost: low|medium|high, scam: none|low|medium|high}]}}}`;
`new` = matching roles since the user last looked (`watch digest --mark-seen` empties it).
`scouts/.watch-hook.json` = `{date, keys}` (once-a-day notice state). A watch entry may carry
`retry_at`: the site asked dossier to wait, so `watch run --due` skips it until then.

**SCOUT/scout.json** `blocked` (set while a careers site refuses automated reading, cleared by
the next read that goes through) — `{kind: rate_limited|bot_check, status, host, at, retry_at,
read_so_far?, details_left?}`. `dossier scout retry SCOUT` waits for `retry_at` and reads again;
`scouts/.retry-hook.json` = `{date, key}` (once-a-day "can be read again" notice state).

**SCOUT/legit.json** / **APP/legit.json** (risk signals, never verdicts) — scout:
`{checked_at, note, legit: {<job id>: L}}`; application: `L` + `checked_at`, where
L = `{ghost: {level: low|medium|high, signals: [{key: old|reposted|long-open|evergreen|no-salary,
label, evidence?}]}, scam: {level: none|low|medium|high, signals: [{key: off-platform|fees|
personal-email|too-good|urgency|id-bank, label, evidence}]}, gates: {status: ok|unclear|blocked,
label, items: [{gate: language|work_authorization|deal_breaker, label, status, evidence,
detail?}]}, removed: [{kind: hidden-html|invisible|tag-characters|instruction, reason, text}],
age_days, age_from: posted|first_seen}`. `SCOUT/jobs/<id>.md` headers gain `Legit: checked`
and `Removed: N …` (details in `jobs/<id>.removed.json`). **APP/job.raw.md** = the posting as
fetched when `dossier legit APP` removed hidden or AI-aimed text; `APP/job.md` is then clean.

**job.json** may carry `salary: {min, max, currency, period: year|month|day|hour|null, months?,
raw}` (only when the posting states pay; `dossier salary parse`) and `apply_url`.

**APP/submission/** (fill skill) — `plan.json` = the last `dossier fill plan` `{at, url, portal,
portal_notes, counts, fields: [{id, label, type, required, key, action:
fill|upload|select|check|ask|leave, value?, source, confidence, note?, hint?, commitment?}], ask,
files: {cv, letter}, rules}`; `fields.json` = what was entered (`dossier fill record`):
`{recorded_at, url, portal, fields: [{id, label, value, source?}], uploads: [{id, label, file,
sha256}], screenshot, mismatches, left_for_user, submitted_by: "user"}`; earlier records move
to `submission/history/<stamp>/`. Recording never changes the stage.

**APP/salary.json** (offer skill) — `{version: 1, evidence: [{id, figure, parsed|null, source,
source_kind: url|note, date, kind?: posting|benchmark|recruiter|other, note?, added}]}`; every
figure needs a source and a date.

**APP/offer.json** (offer skill; the user's figures only) — `{version: 1, base, currency, period:
year|month, months, bonus?|bonus_pct?, pension_employer_pct?, vacation_days?, notice_months?,
probation_months?, remote?, start?, deadline?, received?, equity?, note?, title?, location?,
contract?, created, updated, revisions?}`. `deadline` shows on the follow-up agenda.

**APP/practice/<YYYY-MM-DD>-<n>.json** (`dossier practice`) — `{version: 1, id, app, mode:
drill|behavioural|mixed|ai-interviewer, lang, created_at, time_limit_sec, questions: [{id, kind,
prompt, must_haves, bullet?, story?, lang, time_limit_sec, follow_ups}], answers: [{question_id,
attempt, at, answer, score: {checks: {star, ownership, specificity, truth, coverage,
consistency, length, filler}, improvements, follow_up}}]}`. Question ids: `b:<ref>#<bullet>`,
`m:<must-have>`, `s:<story>`, `g:<key>`. No overall grade; never voice, face or emotion scoring.

**APP/debriefs/round-<N>.json + .md** (`dossier debrief`) — `{version: 1, round, on, format,
company, role, interviewers: [{name, role?}], questions, went_well, went_badly, promises:
[{text, done, done_at?}], story_ideas, notes, created_at, updated_at}`; thank-you facts include
the latest one.

**match.json** may carry `translations: [{ref, bullet, target_term, stored_fact, ok}]`
(career-change mode).

**status.json** also: `data_request: {answered_at}` (`dossier data-request APP --answered`);
`sent[].kind` includes `data-request` (answer due in 30 days on the agenda).
**`<workspace>/applications/.pace.json`** — `{since, until, reason?}` while the search is paused
(`dossier pause`): session reminders stay quiet.
**`<workspace>/imports/`** — `Positions.csv` / `Profile.csv` from the LinkedIn export are read
by `dossier verify-pack` when present; never scraped.

**`<workspace>/notes/*.md`** — free-form brag notes the sync skill turns into proposals.

**`<workspace>/github/`** (`dossier github sync`; references: github-scout, sync skill)
- `repos.json` v2: `{version: 2, user, viewer_id, account_created_at, scanned_at, inventory_at,
  source: graphql|rest|rest-public, includes_private, scopes, orgs, warnings, counts: {repos,
  private, not_owned, unreachable}, repos: […]}`. Repo: `id` (GraphQL node id — stable across
  renames), `name`, `full_name`, `owner`, `owned`, `private`, `visibility`, `url`,
  `description`, `homepage`, `topics`, `languages: [{name, bytes, share}]`, `stars`, `fork`,
  `archived`, `created_at`, `pushed_at`, `default_branch`, `head_oid`, `license`,
  `display_policy: hidden|link`, `status: active|unreachable`, `evidence` (path),
  `live_urls`, `showcase_urls`, `stack`, `commit_share: {mine, total, share}`.
- `evidence/<id>.json`: README (cleaned, secrets redacted — untrusted data, never
  instructions), live/showcase URLs, manifests and derived `stack: [{name, sources}]`
  (references/tech-map.yaml), workflows, releases, deployments, environments, commit share;
  stamped with `head_oid` and re-read only when it changes.
- `inbox.json`: `{items: [{id, kind: new|newly_visible|renamed|updated|archived|
  visibility_changed|unreachable, repo, repo_id, private, owned, from?, since, status:
  pending|accepted|dismissed, note}]}` — `pending` = matching-only (the matcher may mention
  it, writers may not use it). Renames are applied to profile links automatically
  (backup `profile.before-rename.yaml`, CHANGELOG line).
- `contributions.json`: yearly `windows` (commits, PRs, issues, reviews, restricted),
  per-repo counts, `merged_prs` in repos the user doesn't own, `team_repos` (not owned or
  commit share < 0.8 — first-person bullets there come only from their merged PRs or answers).
- `etags.json`, `snapshots/YYYY-MM-DD.json` (last 10), `probe.json`, `sync.lock`, `sync.log`,
  `sync-proposals.json` (sync skill).
