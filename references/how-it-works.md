# How dossier works

Background for the curious and for contributors. The [README](../README.md) is all you need
to use dossier.

## The apply pipeline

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

## Checks every PDF must pass (`dossier build`)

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

## Template notes

The vendored `awesome-cv.cls` is the pre-LuaLaTeX Awesome-CV (upstream now requires LuaLaTeX,
which tectonic cannot run) with three patches: the `\FA` font clash fixed, ligatures off, and
Roboto as the body font — Source Sans Pro produced glued words and non-breaking hyphens in
common PDF text extractors, which breaks ATS parsing. v0.3 adds `\dossierentry` (title and
date on one line, organisation and location below — parsers attach a date to the line it
sits on), a ragged-right profile paragraph (justified text lost its spaces in
`pdftotext -raw`), and a small "Name – page N" footer on multi-page CVs so the last entry
of one page can't run into the first of the next.
