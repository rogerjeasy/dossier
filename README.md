# dossier

Tailored, country-aware, ATS-safe resumes and cover letters from a job URL or description —
for **Claude Code** and **Codex**.

Give it a job posting. A team of specialist agents reads it, matches it against your master
profile, asks you only what it must (resume language, personal details for that country,
cover letter, missing experience), then writes, compiles and checks a LaTeX resume (max 2
pages) and cover letter in a clean Awesome-CV layout. The first PDF you see has already
passed every check — and you can look at it in your browser, click any line to change it,
and approve it before it's final.

## Get started

1. **Install the tools** (once): Node ≥ 20, [tectonic](https://tectonic-typesetting.github.io)
   and poppler — on macOS `brew install tectonic poppler`.
2. **Install the plugin** in Claude Code:

   ```bash
   claude plugin marketplace add rogerjeasy/dossier
   claude plugin install dossier@dossier
   ```

   (Codex: see [Install](#install).)
3. **Create your profile** — run `/dossier:setup`, or just say "set up dossier". dossier
   comes with **no profile**: setup builds yours from whatever you have —
   - a resume as **PDF, Word or text** (one or several, any language),
   - your **LinkedIn** profile (LinkedIn → *Resources → Save to PDF*; nothing is scraped),
   - **Awesome-CV / LaTeX** resume folders or a **JSON Resume** file,
   - or **nothing at all**: a short interview (basics, goals, jobs, education, projects,
     skills) — about 5–10 minutes.

   Then a quick fact review: you confirm each entry, because only confirmed facts ever
   reach a resume.
4. **Apply**: send a job link — `/dossier:apply <url>` — or a careers page —
   `/dossier:scout <url> <what you're looking for>`.

If you try `apply` or `scout` before setting up, dossier notices and runs setup first.

## Your data stays yours

- Your profile, applications and job scans live in **your own workspace folder**
  (default `~/dossier-workspace`), never inside the plugin. `dossier init` refuses to put
  the workspace inside the plugin folder, and `.gitignore` blocks the usual personal-data
  paths — so forking or updating the plugin can't leak or overwrite your profile.
- The dossier CLI is local and deterministic; it has no server and no telemetry. Your
  profile is read by the AI assistant you run dossier in (Claude Code or Codex), like any
  other file you work on there. The only outside calls are the job pages and careers-site job
  APIs you point it at (on a schedule, from your own machine, if you set up a watchlist), the
  GitHub API if you opt in to GitHub sync, and a check that the links on your CV still resolve.
  Salary figures come only from you or from sources the assistant cites.
- Sensitive details (date of birth, nationality, permit, marital status, photo) are
  optional. Store only what you want; dossier asks per application whether to show them,
  following the country's conventions.
- Private GitHub repositories are never named or linked on a CV or letter (hard check).
- dossier never sends, posts or submits anything: you send every email and note yourself.
  Your mail is read only if you've connected a mail connector to your assistant and ask it to
  check for replies, and every update from an email waits for your yes.

```
/dossier:apply https://jobs.example.com/ai-engineer-zurich
```

Or give it a whole careers page and pick from what actually fits you:

```
/dossier:scout https://higher.gs.com/results?&page=1&sort=RELEVANCE software engineer or full stack developer, Switzerland or anywhere in Europe, junior to associate, Python, no Java, visa sponsorship
```

Everything after the URL is optional and in your own words: job titles (synonyms and local-
language forms included), countries, regions (Europe, DACH, EMEA…), cities, remote, level,
contract type, must-have skills, things to avoid, posting age, and any other wish. Only the
roles that pass are fetched, screened and shown; the wishes code can't check ("visa
sponsorship", "teams building AI agents") are checked by the screener on every role. You
can change the criteria later from the board ("Change") or the terminal.

**New: job board (`scout`).** dossier reads every open role from the company's own job API
(Goldman Sachs, Greenhouse, Lever, Ashby, SmartRecruiters, Workday, Recruitee, Personio,
or a real browser for anything else), pre-ranks them against your profile in code, and has
`job-screener` agents read the best ones and judge honestly whether you meet each
requirement. A local board opens in your browser with fit scores, the evidence for "why
you", the gaps, filters by fit and country, and new-since-last-scan badges. Each role has
**Generate CV + cover letter** and **CV only** buttons; a click goes back to Claude, which
runs the full apply pipeline with the posting already fetched. The card then moves through
Queued → Writing → Your review (the live preview) → Final PDFs, and ends with **Apply on
their site** and **I applied** (recorded on the tracker).

**What's new in 0.3**
- **A profile that never goes stale.** Every repo you can see — public, private, org,
  collaborator — and your merged PRs elsewhere. A SessionStart hook asks GitHub "anything
  new?" with a free conditional request and stays silent unless something changed; new
  repos land in an inbox (`/dossier:sync`) for one-click confirmation. Optional daily sync.
- **Live preview.** The real PDF in your browser with an ATS view (three parsers), a keyword
  overlay, the integrity report and the changes since the last version. Comment or edit on
  the page or in the terminal; Approve finalises.
- **Provable honesty.** An integrity report (no hidden text, every bullet traced, every
  number sourced, links resolve, no private repo names) and a writing linter that flags
  AI-voice tells — rules you can edit in YAML.
- **Parses cleanly everywhere.** Dates on the title line, "Title, Team", no text glued across
  page breaks, standard headings — checked in `pdftotext -layout`, `-raw` and plain.
- **Warm paths first.** Referred candidates get interviews far more often than cold
  applicants, so dossier checks your own LinkedIn export (never scraped) against every role
  you scout or apply to. It shows who you know there, ranked by how close they are to the
  team, marks those roles on the job board with an **Ask for a referral** button, and drafts
  the ask before you apply.
- **Follow-through, not silence.** Contacts per application, a follow-up agenda (a nudge
  after a week, at most two, a thank-you note the day of an interview, "probably closed?"
  after 30 quiet days), drafts in the application's language, and a copy of everything you
  sent. A one-line reminder appears when a session starts and something is due. Paste an
  employer email (or let Claude read your mail if you've connected it) and it proposes the
  tracker update for you to confirm.
- **Your companies, watched.** Save the career sites you care about. dossier re-scans them
  each morning on your own machine and says when a new matching role appears. Company sites
  convert better than job boards.
- **Fake, stale and blocked roles flagged, never hidden.** Every role shows likely blockers
  (a language level, a work permit, your own deal-breakers) and ghost-job or scam warning
  signs, as risks with the posting's own words as evidence. Hidden text and instructions
  aimed at AI tools are stripped from postings before anything reads them.
- **Forms filled, Submit left to you.** On Greenhouse, Lever and Ashby (Workday with care),
  dossier fills the form from confirmed facts, uploads your PDFs, asks only what it can't
  know, reads everything back and keeps a copy. You press Submit. It never uses LinkedIn
  Easy Apply or Indeed.
- **Pay rights and offers.** A pay-transparency card per country (EU Directive 2023/970,
  Switzerland, the UK, US states, Canada) with a polite range request in EN/DE/FR/IT. A
  salary evidence pack where every figure has a source and a date. Offer comparison that
  counts a 13th month, bonus and pension, using exchange rates you give it, plus negotiation
  drafts built only from facts. Not legal advice.
- **Practice that knows your CV.** Mock interviews one question at a time, with a timed
  "AI interviewer" mode. Every answer is checked for STAR structure, specificity, invented
  numbers and must-have coverage. There's a debrief after each real round, and no face or
  emotion scoring, ever.
- **A pace you can sustain.** Weekly goals counted in effort you control, never in streaks or
  "apply more", plus a pause switch. A calibration check shows whether dossier's own scores
  actually predicted your interviews.
- **After a rejection.** A GDPR / UK GDPR / Swiss FADP data-access request in the company's
  language, asking also how any automated screening decided, with its 30-day deadline tracked.
  It's a template, not legal advice.
- **Career changers and returners.** Truthful translation of your experience into the new
  field's terms, career-break framing you approve, an upskill plan from the gaps that keep
  coming up, and a "can a recruiter verify this CV?" checklist.
- **After the PDF.** Application tracker with your own interview rates, interview pack
  ("defend every bullet", STAR story bank), LinkedIn headline/About, JSON Resume
  import/export, and an MCP server.

## What it does

| Step | Who | Output |
|---|---|---|
| Read the posting: WebFetch → real browser (Playwright) → ask you to paste | `job-analyst` | `job.md`, `job.json` |
| Map each requirement to evidence in your profile, tier projects (core/adjacent/unrelated), budget questions | `profile-matcher` | `match.json` |
| Scan your GitHub repos (README, live URLs) for relevant projects missing from your profile | `github-scout` | `github.json` |
| Ask you once — at most 6 content questions, never about unrelated projects | orchestrator | `answers.json` |
| Write sections in parallel | `experience-writer`, `projects-writer`, `skills-summary-writer`, `education-writer`, `cover-letter-writer` | `sections/*.json`, `letter.json` |
| Render, compile, check, fix until clean | `layout-editor` | `cv/`, `letter/`, `check.json` |
| Cold review as recruiter + AI screener + fact-checker | `reviewer` | `review.json` |
| Preview in your browser; change requests from the page or terminal; approve | orchestrator + `dossier preview` | `preview/feedback.json` |
| Report, final PDFs, shareable page | orchestrator | `report.md`, `Lastname_First_CV_Company.pdf`, `dossier.html` |

### Checks every PDF must pass (`dossier build`)

- compiles; ≤ 2 pages (and ≤ the country's preferred length unless you chose otherwise); A4 vs Letter
- no overfull lines, stranded headings, big blank gaps; last page not nearly empty
- fonts embedded with Unicode maps; extracted text clean in `pdftotext`, `pypdf`-style parsers
  (real spaces, ASCII hyphens, no icon junk), name first, contact details intact
- every bullet in the chosen language; no unexplained timeline gaps where the country expects none
- **truth guardrails:** every bullet traces to a stored bullet of the *same* entry (or your
  answer for that entry); no technology or number that entry doesn't contain; skills only
  from your profile; dropped metrics and inflated length flagged
- keyword coverage of must-haves computed on the extracted PDF text; screener-style grade
  (A–D) and a key-term target band of 40–59% (coverage is reported, never maximised)
- **ATS read-back** in three extractors: every date on its entry's title line, every title
  starting a line, nothing glued across a page break, "Title, Team", standard headings
- **writing lint:** placeholders block; AI-voice words, repeated lead verbs, uniform bullet
  rhythm and context-free numbers warn (`references/lint-rules.yaml`, overridable)
- **integrity report:** no hidden text (source and PDF), every bullet traced, numbers and
  claims sourced, links resolve, no private repository names

### Country formats (`references/countries.yaml`)

Switzerland (DE/FR/IT regions), Germany, Austria, France, Italy, UK, Ireland, Netherlands,
Belgium, Luxembourg, Nordics, US, Canada (+ Quebec), and a default. Each sets photo / date of
birth / nationality / permit / marital status (`expected` / `optional` / `omit`), paper, date
format, page preference, CEFR levels, timeline completeness, references, cover-letter style
(`ch`, `dach-din5008`, `fr-formal`, `it-formal`, `anglo`) and, for Italy, the customary GDPR
consent line at the end of the CV and letter.

### Languages

Resumes and cover letters in **English, French, German and Italian**: section titles,
labels, dates ("Aujourd'hui", "heute", "oggi"), letter wording ("Objet", "Betreff",
"Oggetto"; "Annexes", "Anlagen", "Allegati") and ATS-standard headings per language. Every
bullet is checked to be in the chosen language, and the writing lint flags clichés and
first-person phrasing in each of the four ("force de proposition", "teamfähig",
"appassionato"…). You're only offered languages your profile says you speak at C1 or above.

## Best practices adopted from existing tools

| Tool | Their best practice | In dossier |
|---|---|---|
| **Resume Matcher** | Score computed in code, not by an LLM; weights keywords 40 / skills 20 / title 15 / sections 15 / dates 10; "ATS check" view of extracted text | `match_score` with the same weights and a per-part breakdown in `report.md`; coverage measured on the **extracted PDF text**; `cv/extracted.txt` is the ATS view |
| **Jobscan** | Hard skills first, exact-phrase matching, aim ~75% not 100% (stuffing backfires) | Exact/normalised term matching; coverage is reported, never maximised; keyword repeats capped (writing-rules §2) |
| **Chameleon** | Immutable master CV; job analysis persisted as JSON; scoring as a separate step; agent may only reword/reorder | `profile.yaml` changes only through confirmed diffs; `job.json` / `match.json` / `github.json` persisted per application; `dossier build` scores independently of the writers |
| **resume-tailoring-skill** | User checkpoints; "experience discovery" interview instead of inventing; write answers back to the library; interview-prep report | One budgeted question batch (≤ 6, core/adjacent projects only); gap + metric questions; answers saved to the profile on consent; `interview_prep` section in `report.md` |
| **latex-resume-tailor-mcp** | Deterministic guardrails: new claims, removed metrics, unknown "before" text, word growth > 50%; before/after + rationale per bullet | Same guardrails, scoped per entry (a skill can't migrate into a job it wasn't used in); every rewrite listed before → after with its `why` |
| **Workday HiredScore / LLM screeners** | Each qualification graded separately | Every must-have needs one evidence sentence in the posting's words; years requirements computed from dates; "judgment" requirements left to the reviewer instead of faked by keywords |
| **Google XYZ (Laszlo Bock)** | "Accomplished X as measured by Y, by doing Z" | Mandatory bullet format; `dossier build` reports XYZ coverage; no invented Y — a missing metric becomes one question to the user |

## Install

Requirements: Node ≥ 20, [tectonic](https://tectonic-typesetting.github.io)
(`brew install tectonic`), poppler (`brew install poppler`).

**Claude Code**

```bash
claude plugin marketplace add rogerjeasy/dossier      # or a local clone: /path/to/dossier
claude plugin install dossier@dossier
```

Update later with `claude plugin marketplace update dossier`. Your workspace is untouched by
updates.

**Codex**

```bash
git clone https://github.com/rogerjeasy/dossier.git
codex plugin marketplace add ./dossier
codex plugin add dossier@dossier
# multi-agent support:
#   ~/.codex/config.toml →  [features] multi_agent = true
```

Then run the setup skill (`/dossier:setup` in Claude Code, `$setup` / "set up dossier" in
Codex). It creates your workspace, builds `~/dossier-workspace/profile/profile.yaml` from
your resume files, LinkedIn PDF, LaTeX folders, JSON Resume or a short interview, walks you
through a fact review, and (for Codex) installs the agent roles into `~/.codex/agents/`.

## Skills

| Skill | Use |
|---|---|
| `setup` | first run: toolchain, private workspace, profile from your CV / LinkedIn PDF / LaTeX / JSON Resume / an interview, fact review |
| `apply` | job URL or text → resume (+ letter) |
| `scout` | careers page → honest shortlist on a job board in your browser → one click per role runs `apply` |
| `profile` | "add my new job at X", "I now know Kubernetes", "show my profile"; career change / career break framing; "can a recruiter verify my CV?" |
| `revise` | "swap the RAG project for my chatbot", "make it 1 page", "French version" |
| `cover-letter` | letter for an existing application or a new posting |
| `sync` | "dossier sync", "what's new on my GitHub" — inbox of new/changed repos → profile entries |
| `track` | "I applied", "interview at X on Tuesday", "status", "follow-ups", "draft the thank-you", "check my email for replies", "how am I doing this week?", "pause my search", "why was I rejected?" — board, follow-up agenda, drafts, pace, calibration, data requests |
| `interview` | interview pack for an application: defend every bullet, STAR stories, knockout answers; mock interviews one question at a time (incl. a timed AI-interviewer mode); round debriefs |
| `fill` | "fill in the application form" — fills from confirmed facts, uploads your PDFs, asks only what it can't know, stops before Submit |
| `offer` | "I got an offer", "compare my offers", "help me negotiate", "what are my pay rights?" — pay-rights card, cited salary evidence, offer comparison, negotiation drafts, clause checklist |
| `upskill` | "what should I learn?" — recurring must-have gaps across your scouted roles and applications → a learning plan |
| `outreach` | "who do I know at X?", "where do I know people?" — warm paths ranked per role, referral / recruiter notes, LinkedIn headline and About |
| `screening` | the questions the application form asks — portfolio, teaching, "why us?" drafted from your profile; rate and yes/no commitments left to you |

### Keeping GitHub fresh

| Command | What it does |
|---|---|
| `dossier github` (`sync`) | full inventory (public, private, org, collaborator), evidence for repos whose HEAD changed, contributions, diff → inbox |
| `dossier github probe` | one conditional request (free when nothing changed); the SessionStart hook runs it and starts a background sync on change |
| `dossier github digest` / `inbox accept\|dismiss ID` | review what's new |
| `dossier github purge-private` | delete cached evidence of private repos |
| `dossier schedule install\|remove [github\|watch] \| status` | optional daily GitHub sync or watchlist run (macOS LaunchAgent; prints a crontab line on Linux) |

Private repos are never linked or named on a CV or letter (hard check). Uses your `gh`
login (`repo`, `read:org`), else `GH_TOKEN`/`GITHUB_TOKEN`, else public repos only.

### Job board (`dossier scout …`)

| Command | What it does |
|---|---|
| `scout start URL [criteria]` | read every open role, merge with earlier scans (new / closed), keep what passes the criteria, rank → `scouts/<company>/` |
| `scout rank SCOUT [criteria]` | change the criteria (`--criteria '{json}'` replaces; `--titles`, `--countries`, `--regions`, `--cities`, `--remote`, `--levels`, `--employment`, `--keywords`, `--exclude`, `--posted-within`, `--notes` change one key; `--clear-criteria`) and re-rank; reports near misses |
| `scout details` / `scout batches` / `scout verdicts` | fetch shortlisted postings, split them for `job-screener`, validate the verdicts |
| `scout board` | the board server (127.0.0.1, per-session token, like the preview) |
| `scout wait` | blocks until the board sends a request or a linked preview is submitted/approved |
| `scout seed` / `scout mark` | start an application from a role; move its card along |
| `watch add\|list\|remove\|run\|digest` | watchlist: re-scan saved company boards on a local schedule; digest of new matching roles |
| `legit APP` / `legit check --file F` | strip hidden or AI-aimed text from a posting; ghost-job, scam and hard-gate (language, work permit, deal-breaker) signals |

The ranking is deterministic (role family, profile skills named in the posting, seniority vs
your experience years, years asked, location). It only chooses what gets screened. The
verdict comes from `job-screener`, which marks every must-have met / partial / missing
against confirmed profile entries.

### Using the checks from other tools (MCP)

`scripts/mcp.mjs` is a dependency-free stdio MCP server exposing `dossier_build`,
`dossier_check_text`, `dossier_score`, `dossier_github_sync` and `dossier_status`. Add it to
Cursor, Claude Desktop or any MCP client with the snippet in `mcp/dossier.json`.

## Layout

```
.claude-plugin/   plugin.json, marketplace.json      (Claude Code)
.codex-plugin/    plugin.json                         (Codex)
.agents/plugins/  marketplace.json                    (Codex marketplace)
.mcp.json         Playwright MCP (job pages that need a real browser)
hooks/            SessionStart GitHub probe (Claude Code)
agents/           13 specialist agents (Claude Code agents; Codex roles generated from them)
skills/           14 orchestrator skills (shared by both platforms)
mcp/              MCP client config example for scripts/mcp.mjs
references/       schemas, writing / ATS rules, letter styles, country rules, platform notes
templates/        patched Awesome-CV class + fonts
scripts/          dossier CLI (render, compile, check, report, github, preview, track …) —
                  deterministic, no LLM; commands/ holds one module per command family
tests/            node --test (unit + end-to-end with tectonic)
```

## Template notes

The vendored `awesome-cv.cls` is the pre-LuaLaTeX Awesome-CV (upstream now requires LuaLaTeX,
which tectonic cannot run) with three patches: the `\FA` font clash fixed, ligatures off, and
Roboto as the body font — Source Sans Pro produced glued words and non-breaking hyphens in
common PDF text extractors, which breaks ATS parsing. v0.3 adds `\dossierentry` (title and
date on one line, organisation and location below — parsers attach a date to the line it
sits on), a ragged-right profile paragraph (justified text lost its spaces in
`pdftotext -raw`), and a small "Name – page N" footer on multi-page CVs so the last entry
of one page can't run into the first of the next.

## Development

```bash
npm test                         # unit, end-to-end (tectonic + poppler) and eval suites
node scripts/dossier.mjs help    # CLI reference
```

Awesome-CV is © Claud D. Park, CC BY-SA 4.0. js-yaml (vendored) is MIT. Roboto is Apache 2.0.
