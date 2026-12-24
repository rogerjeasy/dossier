# dossier

**A job-search assistant for Claude Code and Codex.** Give it a job posting and it writes a
tailored, ATS-safe resume and cover letter (PDF, at most 2 pages) from your own confirmed
facts, following the conventions of the job's country. Around that, it helps you find roles,
reach people, apply, follow up, prepare for interviews and handle offers.

Everything stays on your machine. Nothing is invented, and nothing is ever sent or
submitted for you.

## Quick start

1. **Install the tools** (once): Node ≥ 20, [tectonic](https://tectonic-typesetting.github.io)
   and poppler. On macOS: `brew install tectonic poppler`.
2. **Install the plugin** in Claude Code:

   ```bash
   claude plugin marketplace add rogerjeasy/dossier
   claude plugin install dossier@dossier
   ```

   Then turn on updates: in Claude Code run `/plugin`, open **Marketplaces**, choose
   **dossier**, turn on **auto-update**. Fixes then arrive by themselves. For Codex, see
   [Install](#install).
3. **Create your profile**: say "set up dossier" (or `/dossier:setup`). It builds your profile
   from a resume (PDF, Word, text), a LinkedIn PDF export, a LaTeX or JSON Resume file, or a
   10-minute interview. You confirm each fact; only confirmed facts reach a resume.
4. **Apply**:

   ```
   /dossier:apply https://jobs.example.com/ai-engineer-zurich
   ```

   Or scout a whole careers page and pick what fits:

   ```
   /dossier:scout https://boards.greenhouse.io/acme backend or ML roles, Switzerland or remote, Python
   ```

## What you can ask

Just talk to it. These are the skills behind each kind of request:

| You say | Skill | What you get |
|---|---|---|
| "set up dossier" | `setup` | your private workspace and confirmed profile |
| a job link or pasted posting | `apply` | tailored resume + cover letter, checked, previewed in your browser for approval |
| a careers page link, "anything new at Acme?" | `scout` | a job board in your browser: honest fit per role, blockers and scam/ghost-job warnings, one click to apply; optional daily watchlist |
| "make it 1 page", "French version", "swap that project" | `revise` | the same application, rebuilt and re-checked |
| "write a cover letter for…" | `cover-letter` | a letter in the country's style |
| "who do I know at Acme?" | `outreach` | people from your LinkedIn export ranked by closeness to the team, referral and recruiter notes |
| "the form asks…", "fill in the form" | `screening`, `fill` | truthful answers to form questions; the form filled in a visible browser, stopping before Submit |
| "I applied", "status", "follow-ups", "how am I doing this week?" | `track` | tracker, follow-up agenda with drafts, weekly pace, a data-access request after a rejection |
| "prepare me for the interview", "mock interview" | `interview` | defend-every-bullet pack, STAR stories, mock interviews with feedback, round debriefs |
| "I got an offer", "help me negotiate" | `offer` | pay rights for the country, cited salary evidence, offer comparison, negotiation drafts |
| "what should I learn?" | `upskill` | a learning plan from the gaps that keep coming up |
| "add my new job", "I'm changing careers" | `profile` | profile updates, career-change and career-break framing, a "can a recruiter verify this?" check |
| "what's new on my GitHub?" | `sync` | new or changed repos turned into profile entries |

## What it guarantees

- **Truthful.** Every resume line traces back to a fact you confirmed. No skill, number or
  claim your profile doesn't contain. Salary figures come only from you or cited sources.
- **Readable by machines.** Every PDF is checked in three text extractors the way applicant
  tracking systems read it: clean text, dates on the right lines, standard headings.
- **Right for the country.** Switzerland (DE/FR/IT), Germany, Austria, France, Italy, UK,
  Ireland, Benelux, Nordics, US, Canada and a default: photo, birth date, permit, paper size,
  length and letter style follow local practice. Resumes in **English, French, German and
  Italian**.
- **In your language.** dossier talks to you, and shows its preview and job board, in English,
  French, German or Italian: the language you write in, with a switcher on each page.
- **Checked before you see it.** Page fit, layout, language, keyword coverage (reported,
  never stuffed), writing lint and an integrity report. The first PDF you see already passes.
- **You stay in control.** dossier never sends an email, posts a message or submits a form.
  It drafts; you send. Every tracker update from an email waits for your yes.

## Your data

- Your profile, applications and scans live in **your own workspace** (default
  `~/dossier-workspace`), never inside the plugin, so updating or forking the plugin can't
  leak or overwrite them.
- The dossier CLI is local: no server, no telemetry. Outside calls are only the job pages and
  careers-site APIs you point it at, the GitHub API if you turn on GitHub sync, and a check
  that the links on your CV work.
- Sensitive details (birth date, nationality, photo…) are optional, and you choose per
  application whether to show them. Private GitHub repos are never named on a CV.
- Postings are cleaned before anything reads them: hidden text and instructions aimed at AI
  tools are removed and listed.

## Install

**Claude Code**

```bash
claude plugin marketplace add rogerjeasy/dossier
claude plugin install dossier@dossier
# update now (or: /plugin → Marketplaces → dossier → Update marketplace, then /reload-plugins):
claude plugin marketplace update dossier && claude plugin update dossier@dossier
```

Updates arrive by themselves once auto-update is on for the dossier marketplace (`/plugin` →
Marketplaces → dossier); Claude Code leaves it off for marketplaces outside Anthropic's own.
Without it, dossier says at session start when a newer version is out (one check a day,
nothing about you is sent; off with `updates: {check: false}` in `preferences.yaml`).

**Codex**

```bash
git clone https://github.com/rogerjeasy/dossier.git
codex plugin marketplace add ./dossier
codex plugin add dossier@dossier
# enable multi-agent support in ~/.codex/config.toml:  [features] multi_agent = true
```

Then run setup (`/dossier:setup` in Claude Code, "set up dossier" in Codex). Updates never
touch your workspace.

## More

- **How it works**: the agent pipeline, every check a PDF must pass, and the practices
  borrowed from other tools are in [references/how-it-works.md](references/how-it-works.md).
- **CLI**: everything the skills do runs through a deterministic CLI, `node
  scripts/dossier.mjs help`.
- **MCP server**: `scripts/mcp.mjs` exposes the checks to Cursor, Claude Desktop or any MCP
  client; see `mcp/dossier.json`.
- **Data formats**: [references/schemas.md](references/schemas.md).

## Project layout

```
skills/       14 skills (one per kind of request)
agents/       13 specialist agents (job analyst, matcher, writers, layout, reviewer…)
scripts/      the dossier CLI: render, compile, check, scout, track… (no LLM inside)
references/   rules: countries, ATS, writing, letter styles, pay rights, schemas
templates/    the Awesome-CV LaTeX class and fonts
hooks/        session-start reminders (GitHub changes, follow-ups, watchlist)
tests/        node --test suites
```

## Development

```bash
npm test                         # unit and end-to-end tests (needs tectonic + poppler)
node scripts/dossier.mjs help    # CLI reference
```

Awesome-CV is © Claud D. Park, CC BY-SA 4.0. js-yaml (vendored) is MIT. Roboto is Apache 2.0.
