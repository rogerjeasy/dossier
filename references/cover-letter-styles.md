# Cover letter styles

Always one A4/Letter page, same language as the resume, signed with the user's full name.
Every claim about the user comes from the profile (same truth rules as the resume).
Facts about the company come from the posting (`job.md`) or from a source you fetched and
listed in `letter.json.sources` (url + the exact fact used). `dossier letter` checks this.

## Choosing the style

`answers.letter_style` (default from countries.yaml): `ch` (Swiss German / Ticino),
`fr-formal` (France, Romandie, Belgium, Luxembourg, Quebec), `dach-din5008` (Germany,
Austria), `it-formal` (Italy), `anglo` (UK, IE, US, CA, NL, Nordics, default). If the letter
is in English for a Swiss/German/Italian employer, keep the regional *layout* with English
text.

The renderer prints the fixed words in the letter's language — "Objet" / "Betreff" /
"Oggetto" / "Subject", "Annexes" / "Anlagen" / "Allegati" / "Enclosures". Don't put them in
`subject` yourself. For Italy (`privacy_consent: expected`) it also adds the GDPR consent
line at the end; set `letter.consent` only to replace that text, or `false` to drop it.

## Structure by style

**anglo** — 250–400 words, 3–4 paragraphs.
1. Hook: the specific role + one concrete reason the user fits (a result, not an adjective).
2–3. Two or three proof points mapped to the posting's must-haves, each with evidence.
4. Why this company (one specific fact from the posting or a cited source) + call to action.
Salutation "Dear <Name>," or "Dear Hiring Team," — closing "Kind regards," (UK/IE) /
"Sincerely," (US/CA).

**ch** — 250–350 words. Subject line names the role and reference number. Mention the
work permit (e.g. B) and availability / notice period when known. Salutations: EN "Dear
Ms./Mr. <Name>,"; DE "Sehr geehrte Frau <Name>" / "Sehr geehrte Damen und Herren"; FR
"Madame, Monsieur,"; IT (Ticino) "Gentile Signora <Cognome>," / "Egregio Signor <Cognome>,"
/ "Gentili Signore e Signori,". Closing "Kind regards," / "Freundliche Grüsse" (Swiss
spelling) / "Meilleures salutations" / "Distinti saluti".

**dach-din5008** — 250–350 words. Bold subject without the word "Betreff". Salutation
"Sehr geehrte Frau <Name>," then lower-case start of the first sentence. Closing "Mit
freundlichen Grüßen" (DE/AT). Only when the user chose German.

**fr-formal** — 250–350 words. "Objet : Candidature au poste de …". Salutation "Madame,
Monsieur," (or "Madame <Nom>,"). Classic three-part flow: *vous* (what the company does /
needs) → *moi* (proof points) → *nous* (what we'd do together). Closing formula as its own
paragraph, e.g. "Je vous prie d'agréer, Madame, Monsieur, l'expression de mes salutations
distinguées." and `closing` set to that sentence.

**it-formal** — 250–350 words, formal register (*Lei*, never *tu*). `subject` without the
word "Oggetto": "Candidatura per la posizione di <ruolo> (rif. <codice>)". Recipient: the
renderer adds "Spett.le" before the company and "Alla c.a." before a named contact. Salutation
"Gentile Dott.ssa <Cognome>," / "Gentile Dott. <Cognome>," (use a title only when the posting
gives it; otherwise "Gentile Sig.ra / Sig. <Cognome>,"), or "Gentili Responsabili della
Selezione," when no one is named. Flow: why this role and company (one specific fact) →
two or three proof points with evidence → availability for an interview ("Resto a
disposizione per un colloquio"). Closing "Cordiali saluti" (or "Distinti saluti", more
formal). Avoid stock openers ("Con la presente…", "Mi permetto di…").

## Always

- No repetition of the CV bullet list; tell the 2–3 strongest stories behind it.
- No clichés ("I am writing to apply", "passionate", "team player", "dynamic"; FR
  "dynamique et motivé", "force de proposition"; DE "teamfähig", "belastbar"; IT
  "appassionato", "proattivo"). `dossier lint` flags them per language.
- Mirror 3–5 key terms from the posting naturally; no keyword lists.
- Name the hiring manager when the posting gives one; never invent a name.
- If the posting asks for salary expectations or availability, ask the user — never guess.
