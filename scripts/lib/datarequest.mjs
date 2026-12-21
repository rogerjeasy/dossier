// After a rejection: a data-access request (GDPR Art. 15 / UK GDPR / Swiss FADP Art. 25) that
// also asks how any automated screening reached its result (GDPR Art. 15(1)(h) + Art. 22, read
// with CJEU C-203/22; FADP Art. 21). Templates only — not legal advice; the user checks and
// sends it themselves. Deadlines are tracked so the user knows when an answer is due.

const EEA = new Set(['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT',
  'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'IS', 'LI', 'NO']);

export const LAWS = {
  gdpr: {
    name: 'GDPR (EU/EEA)',
    access: 'Art. 15 GDPR',
    automated: 'Art. 15(1)(h) and Art. 22 GDPR; CJEU C-203/22 (Dun & Bradstreet Austria, 27 Feb 2025): the explanation must describe the procedure and principles actually applied, intelligibly',
    deadline_days: 30,
    deadline: 'one month from receipt, extendable by two further months where necessary (Art. 12(3) GDPR); the first copy is free (Art. 15(3))',
    complaint: 'the data protection authority of the user\'s country or of the company\'s main establishment',
  },
  'uk-gdpr': {
    name: 'UK GDPR',
    access: 'Art. 15 UK GDPR',
    automated: 'Art. 15(1)(h) and Art. 22 UK GDPR',
    deadline_days: 30,
    deadline: 'one month from receipt, extendable by two further months for complex requests',
    complaint: 'the Information Commissioner\'s Office (ICO)',
  },
  fadp: {
    name: 'Swiss FADP (revDSG, in force since 1 Sep 2023)',
    access: 'Art. 25 FADP',
    automated: 'Art. 21 FADP: notice of an automated individual decision, and the right to state one\'s view and ask for a review by a person',
    deadline_days: 30,
    deadline: '30 days (Art. 18 Data Protection Ordinance), extendable with notice to the person; free of charge as a rule',
    complaint: 'the Federal Data Protection and Information Commissioner (FDPIC) for supervision; claims go to the civil courts',
  },
};

/** Which law covers an application in `country` (ISO-2), or null when dossier has no template. */
export function lawFor(country) {
  const c = String(country ?? '').toUpperCase();
  if (c === 'CH') return 'fadp';
  if (c === 'UK' || c === 'GB') return 'uk-gdpr';
  if (EEA.has(c)) return 'gdpr';
  return null;
}

// How each law is cited inside the letter, per language (the long English texts above are
// for the user; the letter stays short and in one language).
const REFS = {
  gdpr: {
    en: { access: 'Article 15 GDPR', automated: 'Art. 15(1)(h) and Art. 22 GDPR', deadline: 'one month' },
    de: { access: 'Art. 15 DSGVO', automated: 'Art. 15 Abs. 1 lit. h und Art. 22 DSGVO', deadline: 'ein Monat' },
    fr: { access: "l'article 15 du RGPD", automated: 'art. 15, par. 1, let. h, et art. 22 RGPD', deadline: 'un mois' },
    it: { access: "dell'art. 15 GDPR", automated: 'art. 15, par. 1, lett. h, e art. 22 GDPR', deadline: 'un mese' },
  },
  'uk-gdpr': {
    en: { access: 'Article 15 UK GDPR', automated: 'Art. 15(1)(h) and Art. 22 UK GDPR', deadline: 'one month' },
  },
  fadp: {
    en: { access: 'Article 25 of the Swiss FADP', automated: 'Art. 21 FADP', deadline: '30 days' },
    de: { access: 'Art. 25 DSG', automated: 'Art. 21 DSG', deadline: '30 Tage' },
    fr: { access: "l'art. 25 LPD", automated: 'art. 21 LPD', deadline: '30 jours' },
    it: { access: "dell'art. 25 LPD", automated: 'art. 21 LPD', deadline: '30 giorni' },
  },
};

const T = {
  en: {
    subject: (role) => `Data access request — my application for ${role}`,
    body: ({ company, role, applied, law, name }) => `Dear ${company} privacy team,

I applied for the position of ${role}${applied ? ` on ${applied}` : ''} and was not selected. Under ${law.access}, I ask you to:

1. confirm whether you process personal data about me, and give me a copy of it — including my application documents, notes, scores, rankings and assessments made about me during the selection;
2. tell me the purposes of the processing, the recipients (including recruitment software or assessment providers), how long you keep the data, and where you obtained any data you did not get from me;
3. tell me whether my application was assessed or filtered by automated means. If so, please explain, in a way I can understand, the procedure and the main criteria that were actually applied to my application and how they led to the result (${law.automated}).

Please reply within the legal deadline (${law.deadline}). To confirm my identity, I am writing from the email address I used for the application.

Kind regards,
${name}`,
  },
  de: {
    subject: (role) => `Auskunftsersuchen zu meiner Bewerbung als ${role}`,
    body: ({ company, role, applied, law, name }) => `Sehr geehrte Damen und Herren (Datenschutz, ${company})

Ich habe mich${applied ? ` am ${applied}` : ''} auf die Stelle ${role} beworben und eine Absage erhalten. Gestützt auf ${law.access} bitte ich Sie:

1. mir zu bestätigen, ob Sie Personendaten über mich bearbeiten, und mir eine Kopie davon zu geben – einschliesslich meiner Bewerbungsunterlagen sowie Notizen, Bewertungen, Rankings und Einschätzungen aus dem Auswahlverfahren;
2. mir die Bearbeitungszwecke, die Empfänger (auch Recruiting-Software oder externe Assessment-Anbieter), die Aufbewahrungsdauer und die Herkunft nicht bei mir erhobener Daten mitzuteilen;
3. mir mitzuteilen, ob meine Bewerbung automatisiert bewertet oder gefiltert wurde, und mir in diesem Fall verständlich das tatsächlich angewandte Verfahren und die wichtigsten Kriterien zu erklären, die zu diesem Ergebnis geführt haben (${law.automated}).

Bitte antworten Sie innerhalb der gesetzlichen Frist (${law.deadline}). Zur Identifikation schreibe ich von der E-Mail-Adresse, die ich für die Bewerbung verwendet habe.

Freundliche Grüsse
${name}`,
  },
  fr: {
    subject: (role) => `Demande d'accès à mes données — candidature ${role}`,
    body: ({ company, role, applied, law, name }) => `Madame, Monsieur (protection des données, ${company}),

J'ai postulé au poste de ${role}${applied ? ` le ${applied}` : ''} et ma candidature n'a pas été retenue. Sur la base de ${law.access}, je vous demande :

1. de me confirmer si vous traitez des données personnelles me concernant et de m'en fournir une copie, y compris mon dossier de candidature ainsi que les notes, évaluations, classements et appréciations établis pendant la sélection ;
2. de m'indiquer les finalités du traitement, les destinataires (y compris les logiciels de recrutement ou prestataires d'évaluation), la durée de conservation et l'origine des données qui n'ont pas été collectées auprès de moi ;
3. de m'indiquer si ma candidature a été évaluée ou filtrée de manière automatisée et, le cas échéant, de m'expliquer de façon compréhensible la procédure et les principaux critères effectivement appliqués à ma candidature et la manière dont ils ont conduit au résultat (${law.automated}).

Je vous remercie de me répondre dans le délai légal (${law.deadline}). Pour confirmer mon identité, je vous écris depuis l'adresse e-mail utilisée pour ma candidature.

Veuillez agréer, Madame, Monsieur, mes salutations distinguées.
${name}`,
  },
  it: {
    subject: (role) => `Richiesta di accesso ai dati — candidatura ${role}`,
    body: ({ company, role, applied, law, name }) => `Spett.le ${company} (ufficio protezione dati),

mi sono candidato/a per la posizione di ${role}${applied ? ` il ${applied}` : ''} e non sono stato/a selezionato/a. Ai sensi ${law.access}, vi chiedo di:

1. confermarmi se trattate dati personali che mi riguardano e fornirmene copia, compresi i documenti di candidatura e le note, i punteggi, le graduatorie e le valutazioni espresse durante la selezione;
2. indicarmi le finalità del trattamento, i destinatari (compresi software di selezione o fornitori di valutazioni), il periodo di conservazione e l'origine dei dati non raccolti presso di me;
3. indicarmi se la mia candidatura è stata valutata o filtrata con mezzi automatizzati e, in tal caso, spiegarmi in modo comprensibile la procedura e i principali criteri effettivamente applicati alla mia candidatura e come hanno portato al risultato (${law.automated}).

Vi chiedo di rispondere entro il termine di legge (${law.deadline}). Per confermare la mia identità, vi scrivo dall'indirizzo e-mail usato per la candidatura.

Cordiali saluti,
${name}`,
  },
};

/**
 * The request for one application. → {law, law_key, lang, subject, body, deadline_days, notes}
 * or {law: null, note} when the country has no covered law.
 */
export function buildRequest({ company, role, country, applied = null, name = 'Alex Example', lang = 'en' }) {
  const key = lawFor(country);
  if (!key) {
    return { law: null, country: country ?? null,
      note: `dossier has no data-request template for ${country ?? 'this country'}. In the US, some states (e.g. California under the CCPA) give applicants a right to know; outside the EU/EEA, UK and Switzerland, check the local law.` };
  }
  const law = LAWS[key];
  const l = REFS[key][lang] ? lang : 'en';
  const t = T[l];
  const refs = REFS[key][l];
  return {
    law_key: key, law: law.name, lang: l, country, access: law.access, automated: law.automated,
    subject: t.subject(role ?? 'the position'),
    body: t.body({ company: company ?? 'the company', role: role ?? 'the position', applied, law: refs, name }),
    deadline_days: law.deadline_days, deadline: law.deadline, complaint: law.complaint,
    notes: [
      'Not legal advice: a template built from the law\'s general access right. Check it, adapt it, and send it yourself.',
      'Send it to the privacy / data-protection contact in the company\'s privacy notice (often privacy@ or datenschutz@), from the email you applied with.',
      'Companies may ask you to confirm your identity; they may not ask for a fee for the first copy (GDPR) and only exceptionally under the FADP.',
      'What to expect: often a copy of your CV and the ATS record, sometimes scores or notes. An explanation of automated screening is owed only where such screening was used.',
    ],
  };
}
