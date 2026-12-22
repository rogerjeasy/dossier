---
name: setup
description: First-run onboarding for dossier — checks the LaTeX/PDF toolchain, creates the user's private workspace, then builds their master profile from whatever they have (a resume PDF or Word file, a LinkedIn "Save to PDF" export, Awesome-CV LaTeX folders, a JSON Resume, or nothing at all — a short guided interview), and walks them through a fact review before anything is used. Run it once when dossier is new, whenever another skill reports that no profile exists, or again to import more material. Use when the user says "set up dossier", "create my profile", "get started", or "import my CV".
---

# dossier: setup (onboarding)

Read `../../references/platform.md` first (plugin root, CLI, agents, questions).
`dossier` = `node "$DOSSIER_ROOT/scripts/dossier.mjs"`.

The user may be brand new: they have never seen dossier and the plugin contains **no
profile at all**. Your job is to get them from zero to a confirmed master profile with as
few questions as possible, and to make them feel the profile is theirs and private.

Open with two lines, no more: what dossier does ("tailored, checked resumes and cover
letters for each job, from one master profile") and where their data lives ("everything
stays in a private folder on your computer — nothing is uploaded or shared").

If `dossier doctor` already says `onboarding: ready`, this is a re-run: skip to step 3 and
only add material (never overwrite `profile.yaml` without asking).

## 1. Toolchain

`dossier doctor`. Needed: `tectonic` (LaTeX engine) and poppler (`pdftotext`, `pdfinfo`,
`pdffonts`), Node ≥ 20. If something is missing, show the `fixes` and ask before running
`brew install tectonic` / `brew install poppler` (macOS). On Linux suggest the package
manager (`apt install poppler-utils`; tectonic from tectonic-typesetting.github.io). The
profile can be built before the toolchain is installed — only PDFs need it.

## 2. Workspace

Recommend `~/dossier-workspace` (the default). Ask only if the user wants it elsewhere
(e.g. a synced Documents folder). It must be **outside the plugin folder** — `dossier init`
refuses otherwise, because the plugin may be a git repo and is replaced on updates.

```bash
dossier init --workspace ~/dossier-workspace
```

Then, without asking, set the interface language to the language the user writes in (`en`,
`fr`, `de` or `it`; anything else → `en`): `ui_language: fr` at the top of
`profile/preferences.yaml`. From here on, talk to them in that language
(`../../references/platform.md` §3). The preview and the job board open in it too, and the
user can switch on the page or say "switch to English".

## 3. Where should your profile come from?

One question, multi-select (platform.md §3), recommended option first:

| Option | What to do |
|---|---|
| **A resume file** — PDF, Word (.docx), text or Markdown (Recommended) | Ask for the path (or a drag-and-drop into the terminal). Copy it to `WORKSPACE/imports/`. Extract text: PDF → `pdftotext -layout FILE OUT.txt`; .docx → `textutil -convert txt -output OUT.txt FILE` on macOS, else `unzip -p FILE word/document.xml` and strip the tags; .txt/.md as is. Several files (e.g. an English and a French CV) are welcome — every wording is kept. |
| **My LinkedIn profile** | Never scrape LinkedIn. Tell them: on their LinkedIn profile, *Resources → Save to PDF*, then give you the file. Treat it like a resume PDF. |
| **Awesome-CV / LaTeX resume folders** | `dossier import <folder>... --out "$WORKSPACE/imports/import.json"` (includes commented-out entries). Copy the `\photo{…}` file to `WORKSPACE/profile/photo.<ext>` if they want a photo. |
| **A JSON Resume file** | `dossier import-jsonresume FILE --out "$WORKSPACE/imports/jsonresume.json"`. |
| **Nothing yet — interview me** | Step 4 builds the profile from their answers. |

Any combination is fine; sources are merged. If a file can't be read (scanned image PDF,
empty text), say so and fall back to the interview for that part.

## 4. Interview (from scratch, or to fill what the files lack)

Keep it conversational and short. Ask in batches of ≤ 4 (platform.md §3); free text is
always welcome ("paste it, dictate it, bullet points are fine"). Ask only what the sources
don't already answer:

1. **Basics** — full name, email, phone (optional), city + country, links (GitHub,
   LinkedIn, personal site — all optional).
2. **Goals** — roles they want (e.g. "data analyst, BI developer"), countries/cities, level
   (intern … senior), languages they want to apply in. Save to `preferences.yaml` as
   `goals: { roles: [...], countries: [...], cities: [...], levels: [...] }`.
3. **Experience** — for each job, newest first: organisation, title, start/end month,
   location, and 2–4 things they did — nudge for one number each ("how many / how much /
   how fast?"), never invent one. Internships, part-time and volunteer work count.
4. **Education** — degree, school, dates, location; thesis or notable courses if relevant.
5. **Projects, hackathons, open source** — name, link, what it does, their part, tech.
6. **Skills and languages** — technical skills by category; spoken languages with a level
   (offer CEFR A1–C2 or "native"; explain in one line if they don't know CEFR).

Write their answers verbatim to `WORKSPACE/imports/interview.md` (headed sections, their
words, dates as given). Facts the user states themselves become `status: confirmed`.

## 5. Build the profile — agent `profile-curator` (mode `import`)

Brief: DOSSIER_ROOT, WORKSPACE, mode `import`, the list of source files in
`WORKSPACE/imports/` (record JSON from `dossier import` / `import-jsonresume`, extracted
`.txt` documents, `interview.md`), and the photo file name if any. It writes
`profile.yaml` (document-derived entries `unreviewed`, interview facts `confirmed`) and
`fact-review.json`, and validates.

## 6. Fact review with the user

This is what makes every later resume trustworthy. Go through `fact-review.json` in
batches of ≤ 4 questions (platform.md §3): conflicts and suspect items first, then one
"all correct?" confirmation per section listing its remaining entries. Also ask, only if
missing and only once:
- CEFR levels for each spoken language;
- **personal details some countries expect** (Switzerland, Germany, Austria, France…):
  nationality, work permit / authorisation, date of birth, marital status, a photo. All
  optional — say "skip any you'd rather not store; dossier asks per application whether to
  show them". Never push for them;
- any entry they never want used.

Apply the answers (directly, or via profile-curator mode `update`): fix facts, set
`status: confirmed` on everything they confirmed, `use: never` on what they reject. Append a
dated summary to `profile/CHANGELOG.md`. Finish with `dossier profile validate` and
`dossier profile summary`; `dossier doctor` should now say `onboarding: ready`.

## 7. GitHub projects (optional)

Ask once: "Do you keep projects on GitHub that dossier may use as evidence?" — "Yes" /
"No / skip". On no, skip this step entirely (and the daily-sync question).

On yes: `dossier github sync`. It reads every repo they can see — public, private, org and
collaborator (the `gh` login, else `GH_TOKEN`/`GITHUB_TOKEN`; **never ask for a token in
chat**) — plus their merged PRs in other people's repos, into `WORKSPACE/github/`. Tell
them in one line how many repos it saw (private / org), and pass on each `warnings` line
(no token → "run `gh auth login`"; an org with no repos → SSO authorisation needed). Do
**not** import them all: dossier pulls the relevant ones in per application (github-scout)
and via the **sync** skill. If they want, list repos that have live URLs but no profile
entry and add the ones they pick via profile-curator (mode `update`).

Then ask: "Keep your GitHub projects in sync every day, even when no session is open?" —
"Only when I start a session (Recommended)" / "Yes, daily at 08:30" / "Never". Store
`github_sync: session|daily|off` in `profile/preferences.yaml`; on daily run
`dossier schedule install` (macOS LaunchAgent; on Linux it prints a crontab line — show it).

## 8. Codex roles (only if running in Codex)

`dossier install-codex-agents` writes `~/.codex/agents/dossier_*.toml`. Tell the user to
enable `[features] multi_agent = true` in `~/.codex/config.toml` if it isn't.

## 9. Done

Summarise in ≤ 6 lines: workspace path, entries per section (confirmed / never), what is
still unreviewed, and what to try next:
- "Send me a job URL or paste a job description" → tailored CV (+ letter) (apply skill)
- "Here's a careers page: <url> — which jobs fit me?" (scout skill)
- "Add my new job at X" / "show my profile" (profile skill)
