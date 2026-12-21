# ATS / AI-screener rules

Most of these are enforced by the renderer and `dossier build`; this file explains why, so
agents don't undo them.

## Enforced by the template / renderer

| Rule | Why |
|---|---|
| Single column, no sidebars, no text in images | Parsers read columns one at a time and detach dates from roles. |
| Body font Roboto (TTF), not Source Sans Pro | Source Sans Pro (CFF) extracts with glued words and U+2011 hyphens in pypdf and `pdftotext -raw` (verified 2026-10-28). |
| No *extractable* icons in the header; the text must read plain `phone \| email \| linkedin.com/in/… \| github.com/…`. Icons are opt-in (`answers.json` `icons: true`) and rendered inside an empty `ActualText` span (accsupp), so extraction skips them; the junk-glyph check still guards it. | Bare FontAwesome glyphs extract as junk and break contact detection. |
| Links print the URL itself | Parsers read visible text, not link targets. |
| Ligatures off (`Ligatures={TeX,NoCommon}`), Unicode dashes written directly | `fi`/`fl` ligatures and `--` break keyword search. |
| No small caps | Fake small caps extract as mixed case ("ENGiNEER"). |
| Standard section names in the resume language (list below) | Parsers map sections by name. |
| Every entry: **title and date on the first line** (`\dossierentry`), organisation/tagline/award on the second, then tech and link lines | Parsers attach a date to the line it shares. Awesome-CV's `\cventry` put the date on the 2nd row — for projects/hackathons the tech/event line ("…Azure Cosmos DB 11/2025 – 01/2026"). Title and date are one paragraph (`\hfill`), so a wrapped title keeps the date on its last line in `-raw` too. |
| Experience title line is `Title, Team` (profile field `team`) | "Working Student Full Stack Engineer Claims Automation & AI" reads as one title. |
| Multi-page CVs carry a small footer "Name – page N", drawn last on page 1 and first on pages 2+ | `pdftotext -raw` (and naive pypdf joins) put no newline at a page break: without it the last bullet ran into the next title ("…Kubernetes Service.NEXT PROJECT"). Now only footer meets footer. |
| Summary paragraph ragged-right | A justified line shrank its spaces until `-raw` dropped them ("EngineerbuildingagenticsystemsandmodelmonitoringinPython."). |
| Header email: `personal.email_personal` replaces a student address near graduation | A `stud.`/`student.`/`.edu`/`.ac.` address of a degree ending within 9 months (or before the posting's start) may bounce when recruiters reply. Preference `email_choice: auto` (default) \| `personal` \| `primary`. |
| PDF metadata: title, author, subject, language | Some ATS show/use them; never stuffed with keywords. |
| A4 vs Letter per country | US/CA use Letter. |

## Checked by `dossier build`

1. Compiles, ≤ 2 pages (and ≤ the target page count), right paper size.
2. Overfull lines (> 3 pt is an error), stranded section headings, blank gaps (> 20% of a
   page), page 1 ending before 75% (wasted space), last page < 20% full (warning).
3. Fonts embedded with Unicode maps, no Type 3.
4. Extracted text: name first, email/phone intact, no junk / private-use / U+2011
   characters, no glued words, sections in order, dates present.
4a. **Multi-extractor read-back** (`check.json` → `ats`): `pdftotext -layout`, `-raw` and plain
   `pdftotext`, written to `cv/extracted.txt`, `cv/extracted.raw.txt`, `cv/extracted.plain.txt`.
   Errors: an entry title that does not start a line (any extractor); text glued to an entry
   title (`[a-z.)]` then the title, with no whitespace or only a form feed — any extractor); an
   entry's date not on its title's line (layout and raw); a job title and its `team` without a
   separator, or an English title that runs a team into the role noun ("…Engineer Workflow
   Automation & AI"); a 28+ letter run (lost spaces). Warnings: the organisation/subtitle not on
   the line after the title; non-standard section headings; a student email near graduation.
   `parse_score` = % of entries whose title, organisation and date extract on the right lines.
4b. **Private repositories** (CV and letter, error): no private repo `owner/name`, no
   `github.com/owner/name` URL of one, and no private repo name unless it is also the name of a
   confirmed profile entry. Read from `<workspace>/github/repos.json` (`private: true`). A plain
   one-word name ("server", "thesis") counts only as a stand-alone proper noun — Capitalised or
   UPPER CASE, not inside a multi-word term like "MCP Server" — and not when the confirmed
   profile already uses it as an ordinary lower-case word.
5. Language of every bullet matches the chosen language.
6. Timeline completeness where the country expects it.
7. Truth guardrails (see writing-rules.md §1).
8. Keyword coverage on the **extracted PDF text** (not the source): must-haves, nice-to-haves,
   key terms. Reported, never maximised; target is every evidenced must-have visible.

## AI screeners (2025–2026)

- Workday HiredScore (Aug 2026) evaluates **each qualification separately** with an LLM and
  shows a Fit & Gap view. LinkedIn Hiring Assistant scores against recruiter-set
  qualifications. ⇒ For every must-have the user meets, one bullet should state the evidence in
  the posting's own words.
- LLM screeners favour clear, factual, specific text. Generic filler hurts.
- Hidden prompt-injection text is detected (rendered vs extracted text comparison) and
  disqualifies. Never add any.

## Standard section headings

Non-standard headings get a warning (`dossier build`). Matching ignores case and accents.

| lang | standard headings |
|---|---|
| en | Profile, Summary, Professional Summary, Experience, Work Experience, Professional Experience, Employment History, Education, Skills, Technical Skills, Projects, Certifications, Awards, Honors and Awards, Publications, Languages, Volunteer Experience, References |
| fr | Profil, Résumé, Expérience professionnelle, Expériences professionnelles, Expérience, Formation, Compétences, Compétences techniques, Projets, Certifications, Distinctions, Prix, Publications, Langues, Bénévolat, Références |
| de | Profil, Zusammenfassung, Berufserfahrung, Berufliche Erfahrung, Ausbildung, Bildung, Kenntnisse, Fähigkeiten, Projekte, Zertifikate, Zertifizierungen, Auszeichnungen, Publikationen, Sprachen, Ehrenamt, Referenzen |
| it | Profilo, Sommario, Esperienza professionale, Esperienze professionali, Formazione, Istruzione, Competenze, Progetti, Certificazioni, Riconoscimenti, Pubblicazioni, Lingue, Volontariato, Referenze |

(The same lists live in `scripts/lib/i18n.mjs` → `STANDARD_HEADINGS`; keep them in sync.)

**Hackathons** is deliberately not standard. Default `hackathons_as: section` keeps the heading:
it is a distinctive signal for AI/engineering roles, and the warning only reminds that many
parsers file such entries under "Other", so hackathon months don't add to years of experience.
`hackathons_as: projects` (or `experience`) in `preferences.yaml` (top level, `defaults:` or
`by_country.<CC>:`) moves the entries under that standard heading at render time; years
requirements are still computed without them. Recommend `projects` when a must-have is a
years requirement and the hackathon months would matter.

**Open Source** is not standard either. `opensource_as: projects` (or `experience`) moves
the open-source entries under that heading the same way (selection or preferences.yaml).
