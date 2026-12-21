// Fixed labels per resume language. Section titles can be overridden per selection.

export const SECTION_TITLES = {
  en: { summary: 'Profile', experience: 'Experience', education: 'Education', skills: 'Skills', projects: 'Projects', hackathons: 'Hackathons', opensource: 'Open Source', awards: 'Awards', teaching: 'Teaching', supervision: 'Supervision', references: 'References', languages: 'Languages' },
  fr: { summary: 'Profil', experience: 'Expérience professionnelle', education: 'Formation', skills: 'Compétences', projects: 'Projets', hackathons: 'Hackathons', opensource: 'Open source', awards: 'Distinctions', teaching: 'Enseignement', supervision: 'Encadrement', references: 'Références', languages: 'Langues' },
  de: { summary: 'Profil', experience: 'Berufserfahrung', education: 'Ausbildung', skills: 'Kenntnisse', projects: 'Projekte', hackathons: 'Hackathons', opensource: 'Open Source', awards: 'Auszeichnungen', teaching: 'Lehrtätigkeit', supervision: 'Betreuung', references: 'Referenzen', languages: 'Sprachen' },
  it: { summary: 'Profilo', experience: 'Esperienza professionale', education: 'Formazione', skills: 'Competenze', projects: 'Progetti', hackathons: 'Hackathon', opensource: 'Open source', awards: 'Riconoscimenti', teaching: 'Insegnamento', supervision: 'Supervisione', references: 'Referenze', languages: 'Lingue' },
};

export const LABELS = {
  en: { permit: 'Permit', nationality: 'Nationality', born: 'Date of birth', marital: 'Marital status', tech: 'Tech', languages: 'Languages', workAuth: 'Work authorisation', page: 'page', subject: 'Subject', enclosures: 'Enclosures', coverLetter: 'Cover letter' },
  fr: { permit: 'Permis', nationality: 'Nationalité', born: 'Date de naissance', marital: 'État civil', tech: 'Technologies', languages: 'Langues', workAuth: 'Autorisation de travail', page: 'page', subject: 'Objet', enclosures: 'Annexes', coverLetter: 'Lettre de motivation' },
  de: { permit: 'Bewilligung', nationality: 'Nationalität', born: 'Geburtsdatum', marital: 'Zivilstand', tech: 'Technologien', languages: 'Sprachen', workAuth: 'Arbeitsbewilligung', page: 'Seite', subject: 'Betreff', enclosures: 'Anlagen', coverLetter: 'Motivationsschreiben' },
  it: { permit: 'Permesso', nationality: 'Nazionalità', born: 'Data di nascita', marital: 'Stato civile', tech: 'Tecnologie', languages: 'Lingue', workAuth: 'Permesso di lavoro', page: 'pagina', subject: 'Oggetto', enclosures: 'Allegati', coverLetter: 'Lettera di presentazione' },
};

/**
 * Data-protection consent line customary at the end of Italian CVs and letters (GDPR art. 13
 * and D.Lgs. 196/2003). Shown when the country rule says `privacy_consent: expected`, or when
 * the selection / letter gives its own text; `false` there turns it off.
 */
export const CONSENT = {
  it: 'Autorizzo il trattamento dei miei dati personali ai sensi del Regolamento (UE) 2016/679 (GDPR) e del D.Lgs. 196/2003.',
  en: 'I authorise the processing of my personal data pursuant to Regulation (EU) 2016/679 (GDPR) and Italian Legislative Decree 196/2003.',
  fr: 'J\'autorise le traitement de mes données personnelles conformément au Règlement (UE) 2016/679 (RGPD) et au décret législatif italien 196/2003.',
  de: 'Ich willige in die Verarbeitung meiner personenbezogenen Daten gemäss Verordnung (EU) 2016/679 (DSGVO) und dem italienischen Gesetzesdekret 196/2003 ein.',
};

export function consentText(rules, override, lang) {
  if (override === false) return null;
  if (typeof override === 'string' && override.trim()) return override.trim();
  if (rules?.privacy_consent !== 'expected') return null;
  return CONSENT[lang] ?? CONSENT.en;
}

export function sectionTitle(key, lang) {
  return (SECTION_TITLES[lang] ?? SECTION_TITLES.en)[key] ?? SECTION_TITLES.en[key] ?? key;
}

export function label(key, lang) {
  return (LABELS[lang] ?? LABELS.en)[key] ?? LABELS.en[key];
}

/**
 * Section headings ATS parsers map reliably, per resume language (references/ats-rules.md keeps
 * the same list). Anything else — "Hackathons", "Open Source", "Teaching" — still parses, but
 * many parsers file its entries under "Other"/"Additional", so their dates don't count as
 * experience. Comparison is case- and accent-insensitive.
 */
export const STANDARD_HEADINGS = {
  en: ['Profile', 'Summary', 'Professional Summary', 'Experience', 'Work Experience', 'Professional Experience',
    'Employment History', 'Education', 'Skills', 'Technical Skills', 'Projects', 'Certifications', 'Awards',
    'Honors and Awards', 'Publications', 'Languages', 'Volunteer Experience', 'References'],
  fr: ['Profil', 'Résumé', 'Expérience professionnelle', 'Expériences professionnelles', 'Expérience', 'Formation',
    'Compétences', 'Compétences techniques', 'Projets', 'Certifications', 'Distinctions', 'Prix', 'Publications',
    'Langues', 'Bénévolat', 'Références'],
  de: ['Profil', 'Zusammenfassung', 'Berufserfahrung', 'Berufliche Erfahrung', 'Ausbildung', 'Bildung', 'Kenntnisse',
    'Fähigkeiten', 'Projekte', 'Zertifikate', 'Zertifizierungen', 'Auszeichnungen', 'Publikationen', 'Sprachen',
    'Ehrenamt', 'Referenzen'],
  it: ['Profilo', 'Sommario', 'Esperienza professionale', 'Esperienze professionali', 'Formazione', 'Istruzione',
    'Competenze', 'Progetti', 'Certificazioni', 'Riconoscimenti', 'Pubblicazioni', 'Lingue', 'Volontariato', 'Referenze'],
};

const foldHeading = (s) => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, 'and').replace(/\s+/g, ' ').trim();

export function isStandardHeading(title, lang) {
  const list = STANDARD_HEADINGS[lang] ?? STANDARD_HEADINGS.en;
  const t = foldHeading(title);
  return list.some((h) => foldHeading(h) === t);
}
