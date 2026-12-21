// Form fill that stops before Submit: map the fields of an application form (captured from a
// Playwright snapshot) to confirmed data — profile, stored knockout answers, screening answers,
// the finalized PDFs — and record a copy of what was entered. Deterministic: every value has a
// source; anything not confirmed is `ask` (the user decides) or `leave` (left blank).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { UserError, readJsonIf, writeJson, loc } from './util.mjs';
import { chooseHeaderEmail, preference } from './profile.mjs';
import { parseSalary } from './salary.mjs';

export const FIELD_TYPES = new Set(['text', 'email', 'tel', 'url', 'textarea', 'select', 'radio', 'checkbox', 'file', 'date', 'number']);

/** Lowercase, accents stripped, punctuation → spaces, padded so ` word ` matches whole words. */
export function normLabel(s) {
  const t = String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, ' ').trim();
  return ` ${t} `;
}

const W = (...words) => new RegExp(words.map((w) => ` ${w} `).join('|'));
const P = (...parts) => new RegExp(parts.join('|'));

// Ordered: the first matching key wins. Patterns run on normLabel() output (EN / DE / FR / IT).
const KEYS = [
  ['eeo', P(' gender', ' sex ', ' race ', 'ethnic', 'veteran', 'disab', 'hispanic', 'latin', 'sexual orientation', 'pronoun', 'transgender',
    ' geschlecht', 'behinderung', ' genre ', 'handicap', ' sesso ', ' eeo', 'equal employment', 'equal opportunit', 'diversity', 'self identif',
    'origine ethnique', 'ethnische', 'appartenenza', 'categorie protette', 'religio', 'konfession')],
  ['salutation', /^ (?:title|titre|titolo|mr mrs|herr frau) $| salutation | anrede | civilite | appellativo /],
  ['salary_history', P('current salary', 'current base', 'current compensation', 'current ctc', 'current pay', 'salary history', 'previous salary',
    'last salary', 'present salary', 'aktuelles gehalt', 'aktueller lohn', 'derzeitiges gehalt', 'jetziges gehalt', 'bisheriges gehalt',
    'aktuelles jahresgehalt', 'salaire actuel', 'remuneration actuelle', 'dernier salaire', 'ral attuale', 'retribuzione attuale',
    'stipendio attuale', 'ral corrente')],
  ['attestation', P(' i agree', 'i consent', ' consent', 'privacy', 'data protection', 'datenschutz', 'einwilligung', 'einverstanden', 'zustimm',
    'j accepte', 'consentement', 'protection des donnees', 'donnees personnelles', 'acconsento', ' consenso', 'informativa', ' terms ',
    'terms and conditions', 'conditions generales', ' gdpr', ' dsgvo', 'i certify', 'i confirm', 'i declare', 'i acknowledge', 'i understand',
    'ich bestatige', 'ich versichere', 'je certifie', 'je confirme', 'je declare', 'dichiaro', 'confermo', 'truthful', 'accurate and complete',
    'background check', 'talent pool', 'talent community', 'future opportunit')],
  ['cover_letter', P('cover letter', 'covering letter', 'motivation letter', 'letter of motivation', 'motivational letter', 'anschreiben',
    'motivationsschreiben', 'bewerbungsschreiben', 'lettre de motivation', 'lettera di presentazione', 'lettera motivazionale',
    'lettera di motivazione')],
  ['resume', P(' resume', ' cv ', 'curriculum', 'lebenslauf')],
  ['full_name', P('full name', 'legal name', 'your name', 'nom complet', 'prenom et nom', 'nom et prenom', 'vollstandiger name', 'vor und nachname',
    'vorname und nachname', 'name und vorname', 'nome completo', 'nome e cognome', 'cognome e nome')],
  ['first_name', P('first name', 'given name', 'forename', 'preferred name', ' vorname', ' prenom', W('nome').source, W('first').source)],
  ['last_name', P('last name', 'surname', 'family name', 'nachname', 'familienname', 'nom de famille', 'cognome', W('last').source)],
  ['email', P(' e mail', ' email', 'courriel', ' mail ', 'adresse electronique', 'indirizzo di posta')],
  ['phone_country', P('country code', 'dial code', 'dialing code', 'calling code', 'vorwahl', 'landesvorwahl', 'indicatif', 'prefisso')],
  ['phone', P('phone', 'telephone', ' mobile', ' telefon', ' handy', ' natel', ' cell', ' portable', ' telefono', 'cellulare', 'numero di tel')],
  ['linkedin', /linkedin/],
  ['github', /github/],
  ['website', P('website', 'portfolio', 'personal site', 'homepage', 'webseite', 'site web', 'site internet', 'sito web', ' blog', ' url ', 'web site')],
  ['date_of_birth', P('date of birth', 'birth date', 'birthday', 'geburtsdatum', 'date de naissance', 'data di nascita')],
  ['nationality', P('nationalit', 'citizenship', 'staatsangehorigkeit', 'staatsburgerschaft', 'cittadinanza', 'heimatort')],
  ['sponsorship', P('sponsor', ' visa', ' visum', 'parrainage', 'sponsorizz')],
  ['work_authorization', P('authorized to work', 'authorised to work', 'authorization to work', 'work authori', 'right to work', 'eligible to work',
    'legally', 'work permit', 'arbeitserlaubnis', 'arbeitsbewilligung', 'aufenthaltsbewilligung', 'aufenthaltstitel', 'aufenthaltsstatus',
    'permis de travail', 'autorisation de travail', 'permis de sejour', 'permis b', 'permesso di lavoro', 'permesso di soggiorno')],
  ['postal_code', P(' zip', 'postal code', 'postcode', ' plz ', 'postleitzahl', 'code postal', ' npa ', ' cap ')],
  ['country', P(' country', W('land').source, ' pays', ' paese', ' nazione', 'wohnsitzland', 'pays de residence')],
  ['city', P(' city', ' town', W('ort').source, ' stadt', 'wohnort', ' ville', 'localite', ' citta', ' comune')],
  ['street', P(' street', 'strasse', 'address line', ' rue ', W('via').source, 'hausnummer')],
  ['address', P(' address', ' adresse', ' indirizzo', ' anschrift')],
  ['location', P('location', 'where are you based', 'based in', 'standort', 'lieu de residence', ' luogo', 'residenza')],
  ['hourly_rate', P('hourly rate', 'rate per hour', 'hourly', 'stundensatz', 'stundenlohn', 'taux horaire', 'tariffa oraria')],
  ['notice_period', P('notice', 'kundigungsfrist', 'preavis', 'preavviso')],
  ['earliest_start', P('start date', 'earliest start', 'available from', 'availability', 'when can you start', 'when could you start', 'start working',
    'eintrittstermin', 'eintrittsdatum', 'fruhester eintritt', 'fruhestmoglich', 'verfugbar ab', 'verfugbarkeit', 'stellenantritt',
    'date de debut', 'date d entree', 'disponibilite', 'entree en fonction', 'data di inizio', 'disponibilita', 'data di disponibilita')],
  ['salary', P('salary', 'compensation', 'desired pay', 'expected pay', 'pay expectation', 'gehalt', 'lohnvorstellung', 'lohnerwartung',
    'lohnwunsch', 'verguetung', 'vergutung', 'pretentions', 'salaire', 'remuneration', W('ral').source, 'retribuzione', 'aspettative economiche',
    'pretese economiche', 'stipendio', 'richiesta economica')],
  ['relocation', P('relocat', 'umzug', 'umziehen', 'demenag', 'trasferir', 'trasferimento')],
  ['remote', P('remote', 'home office', 'homeoffice', 'teletravail', 'telelavoro', 'smart working', 'hybrid', 'work from home', 'onsite', 'on site')],
  ['how_heard', P('how did you hear', 'how did you find', 'where did you hear', 'where did you find', W('source').source, 'aufmerksam geworden',
    'wie sind sie auf', 'comment avez vous', 'ou avez vous', 'come ci hai', 'come hai saputo', 'come sei venuto')],
  ['referral', P('referral', 'referred', 'empfehlung', 'empfohlen', 'recommande', 'cooptation', 'segnalat')],
];

const COMMITMENTS = new Set(['notice_period', 'earliest_start', 'salary', 'hourly_rate', 'relocation', 'remote', 'work_authorization', 'sponsorship']);
const SUBMIT = /\b(submit|apply|send|bewerben|absenden|senden|abschicken|envoyer|postuler|soumettre|invia|inviare|candidati|candidarsi)\b/i;

/** Which known field a label is (or null). */
export function classifyLabel(label) {
  const n = normLabel(label);
  for (const [key, re] of KEYS) if (re.test(n)) return key;
  return null;
}

const YES = /^(?:yes|y|ja|oui|si|true|1)\b/;
const NO = /^(?:no|n|nein|non|false|0)\b/;
/** "yes" | "no" | null for a stored answer or an option label. */
export function yesNo(v) {
  if (v === true) return 'yes';
  if (v === false) return 'no';
  const n = normLabel(v).trim();
  if (YES.test(n)) return 'yes';
  if (NO.test(n)) return 'no';
  return null;
}

const optLabel = (o) => (o && typeof o === 'object' ? String(o.label ?? o.value ?? '') : String(o ?? ''));

/** Is this a yes/no question (choice field with yes/no options, or a lone checkbox)? */
export function isYesNo(field) {
  if (field.type === 'checkbox' && !(field.options?.length > 1)) return true;
  const opts = (field.options ?? []).map(optLabel);
  return ['select', 'radio'].includes(field.type) && opts.length >= 2 && opts.filter((o) => yesNo(o)).length >= 2;
}

/** The option that matches a value, or null. */
export function matchOption(options, value) {
  const opts = (options ?? []).map(optLabel).filter((o) => o.trim() !== '');
  if (!opts.length || value == null) return null;
  const v = normLabel(value).trim();
  if (!v) return null;
  const exact = opts.find((o) => normLabel(o).trim() === v);
  if (exact) return exact;
  const yn = yesNo(value);
  if (yn) {
    const hit = opts.find((o) => yesNo(o) === yn);
    if (hit) return hit;
  }
  const contains = opts.filter((o) => { const n = normLabel(o).trim(); return n && (n.includes(v) || v.includes(n)); });
  return contains.length === 1 ? contains[0] : null;
}

/** The finalized PDFs in APP (from `dossier finalize`), else the build output. */
export function findDocuments(app) {
  const files = fs.existsSync(app) ? fs.readdirSync(app) : [];
  const pick = (re) => files.filter((f) => re.test(f)).sort().map((f) => path.join(app, f))[0] ?? null;
  const cvFinal = pick(/_CV_.*\.pdf$/i);
  const letterFinal = pick(/_CoverLetter_.*\.pdf$/i);
  const cvBuild = path.join(app, 'cv', 'resume.pdf');
  const letterBuild = path.join(app, 'letter', 'letter.pdf');
  return {
    cv: cvFinal ?? (fs.existsSync(cvBuild) ? cvBuild : null),
    cv_finalized: Boolean(cvFinal),
    letter: letterFinal ?? (fs.existsSync(letterBuild) ? letterBuild : null),
    letter_finalized: Boolean(letterFinal),
  };
}

/** Portal from the apply URL, with the field patterns the fill skill should expect. */
export function portalOf(url) {
  const u = String(url ?? '').toLowerCase();
  if (/linkedin\.com/.test(u)) return 'linkedin';
  if (/(^|\.|\/\/)indeed\./.test(u)) return 'indeed';
  if (/greenhouse\.io/.test(u)) return 'greenhouse';
  if (/lever\.co/.test(u)) return 'lever';
  if (/ashbyhq\.com/.test(u)) return 'ashby';
  if (/myworkdayjobs\.com|myworkdaysite\.com|\.workday\.com/.test(u)) return 'workday';
  if (/smartrecruiters\.com/.test(u)) return 'smartrecruiters';
  if (/workable\.com/.test(u)) return 'workable';
  if (/personio\.(de|com)/.test(u)) return 'personio';
  if (/successfactors|sapsf/.test(u)) return 'successfactors';
  return u ? 'other' : null;
}

export const PORTAL_NOTES = {
  greenhouse: 'Greenhouse: one page. First/Last name, Email, Phone, Location (autocomplete — type the city, then pick the suggestion), Resume/CV and Cover Letter (each "Attach" file input, or "Enter manually" textarea), LinkedIn/Website, then custom questions (often selects) and an optional "Voluntary Self-Identification" block (EEO — leave).',
  lever: 'Lever: one page. "Full name" (single field), Email, Phone, Current company, a "Resume/CV" upload that may pre-fill other fields (read them back after it), Links (LinkedIn, GitHub, Portfolio, Other), "Additional information" textarea, custom cards, optional EEO survey (leave).',
  ashby: 'Ashby: one page. Name (often one field), Email, Phone, Resume upload (may autofill — read back), LinkedIn, custom questions (yes/no often as buttons/radios), optional EEO section (leave).',
  workday: 'Workday: multi-step with an account. Account creation, sign-in and email verification are the user\'s job — pause there. Steps: My Information, My Experience (a resume upload tries to parse into work history — check every parsed row), Application Questions, Voluntary Disclosures (leave), Self Identify (leave), Review. Fill one step, read it back, then let the user press "Save and Continue" if they prefer; never press "Submit" on Review.',
  smartrecruiters: 'SmartRecruiters: one page with a resume upload that may parse into fields; read everything back.',
  workable: 'Workable: one page; resume upload, personal fields, custom questions.',
  personio: 'Personio: one page; salutation, names, email, phone, documents, sometimes salary expectation and start date.',
  successfactors: 'SAP SuccessFactors: usually needs an account — sign-in is the user\'s job; multi-step.',
  other: 'Unknown form: take a full snapshot, map field by field, and read every field back.',
};

/** Refuse portals dossier must not automate. */
export function assertFillable(url) {
  const p = portalOf(url);
  if (p === 'linkedin') throw new UserError('dossier does not fill LinkedIn (Easy Apply) forms — LinkedIn\'s terms forbid automation. Open the posting\'s own career-site link if there is one, or fill it yourself with the answers from screening.md.');
  if (p === 'indeed') throw new UserError('dossier does not fill Indeed forms (Indeed Apply) — use the employer\'s own career site if the posting links one, or fill it yourself with the answers from screening.md.');
  return p;
}

function url(prefix, handle) {
  if (!handle) return null;
  const h = String(handle).trim();
  if (/^https?:\/\//i.test(h)) return h;
  if (/^(www\.)?[a-z0-9-]+\.[a-z]/i.test(h) && h.includes('/')) return `https://${h}`;
  return `${prefix}${h.replace(/^@/, '')}`;
}

const tokens = (s) => new Set(normLabel(s).trim().split(' ').filter((t) => t.length > 2));
function similar(a, b) {
  const na = normLabel(a).trim();
  const nb = normLabel(b).trim();
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (Math.min(na.length, nb.length) >= 12 && (na.includes(nb) || nb.includes(na))) return 0.9;
  const ta = tokens(a);
  const tb = tokens(b);
  const inter = [...ta].filter((t) => tb.has(t)).length;
  const union = new Set([...ta, ...tb]).size;
  return union ? inter / union : 0;
}

/** The screening.json question that best matches a form label (≥ 0.6 similar). */
export function screeningMatch(screening, label) {
  let best = null;
  for (const q of screening?.questions ?? []) {
    const s = similar(q.text, label);
    if (s >= 0.6 && (!best || s > best.score)) best = { q, score: s };
  }
  return best;
}

/** Knockout answers (preferences.yaml `knockout:`), with by_country / default resolved. */
export function knockoutFor(prefs, country) {
  const k = prefs?.knockout ?? {};
  const pick = (v) => {
    if (v == null) return null;
    if (typeof v === 'object' && !Array.isArray(v) && (v.by_country || v.default !== undefined)) return v.by_country?.[country] ?? v.default ?? null;
    return v;
  };
  return Object.fromEntries(Object.entries(k).map(([key, v]) => [key, pick(v)]));
}

function letterText(app) {
  const l = readJsonIf(path.join(app, 'letter.json'));
  if (!l?.paragraphs?.length) return null;
  return [l.salutation, ...l.paragraphs, l.closing].filter(Boolean).join('\n\n').replace(/\*\*/g, '');
}

const CUR_IN_LABEL = /\b(chf|eur|usd|gbp|cad|sek|dkk|nok)\b|[€$£]/i;

/**
 * Build the fill plan. `fields` = [{id, label, type, options?, required?}] from the snapshot.
 * Returns {fields: [{id, label, type, required, key, action, value?, source, confidence, note?}],
 * ask, counts, files}. action: fill | upload | select | check | ask | leave.
 */
export function planFill({ fields, profile, prefs = {}, app = null, job = null, answers = null, screening = null, url: applyUrl = null }) {
  if (!Array.isArray(fields)) throw new UserError('fields must be a JSON array of {id, label, type, options?, required?}');
  const per = profile?.personal ?? {};
  const country = job?.location?.country ?? answers?.country ?? null;
  const lang = answers?.lang ?? 'en';
  const include = answers?.include ?? {};
  const ko = knockoutFor(prefs, country);
  const docs = app ? findDocuments(app) : { cv: null, letter: null };
  const email = chooseHeaderEmail(profile, { job, prefs: { email_choice: preference(prefs, 'email_choice', country) } }).email ?? per.email ?? null;
  const countryName = per.address?.country ? String(loc(per.address.country, lang)) : null;
  const countryNames = per.address?.country ? (typeof per.address.country === 'object' ? Object.values(per.address.country) : [per.address.country]).map(String) : [];
  const hasFirstName = fields.some((f) => classifyLabel(f.label) === 'first_name');

  const facts = {
    first_name: per.first_name, last_name: per.last_name,
    full_name: [per.first_name, per.last_name].filter(Boolean).join(' ') || null,
    email, phone: per.phone ?? null,
    city: per.address?.city ?? null, postal_code: per.address?.postal_code ?? null, street: per.address?.street ?? null,
    country: countryName,
    location: [per.address?.city, countryName].filter(Boolean).join(', ') || null,
    linkedin: url('https://www.linkedin.com/in/', per.linkedin),
    github: url('https://github.com/', per.github),
    website: per.homepage ? url('https://', per.homepage) : null,
  };
  facts.address = [facts.street, [facts.postal_code, facts.city].filter(Boolean).join(' ')].filter(Boolean).join(', ') || null;

  const planned = [];
  const ask = [];
  for (const raw of fields) {
    const f = { id: raw.id, label: String(raw.label ?? '').trim(), type: String(raw.type ?? 'text').toLowerCase(), required: Boolean(raw.required), options: raw.options };
    let key = classifyLabel(f.label);
    // A bare "Name" / "Nom" next to a separate first-name field is the last name.
    if (!key && /^ (name|nom|nome) $/.test(normLabel(f.label))) key = hasFirstName ? 'last_name' : 'full_name';
    const r = { id: f.id, label: f.label, type: f.type, required: f.required, key: key ?? null };
    const set = (action, extra = {}) => Object.assign(r, { action, ...extra });
    const missing = (note, hint = null) => {
      // Not confirmed: the user decides. Required fields and yes/no questions are asked; optional free text is left blank.
      if (f.required || isYesNo(f) || ['attestation'].includes(key)) set('ask', { source: null, confidence: null, note, ...(hint ? { hint } : {}) });
      else set('leave', { source: null, confidence: null, note: `${note} Optional — left blank.` });
    };
    /** Put a known value into the field by type. */
    const put = (value, source, confidence = 'high', note = null) => {
      if (value == null || value === '') return missing(`No confirmed value for ${key ?? 'this field'}.`);
      const extra = note ? { note } : {};
      if (['select', 'radio'].includes(f.type)) {
        const opt = matchOption(f.options, value) ?? (key === 'country' ? countryNames.map((c) => matchOption(f.options, c)).find(Boolean) : null);
        if (opt) return set('select', { value: opt, source, confidence: opt === String(value) ? confidence : 'medium', ...extra });
        return set('ask', { source, confidence: null, note: `Stored value "${value}" matches none of the options — pick one.`, hint: String(value) });
      }
      if (f.type === 'checkbox') {
        const yn = yesNo(value);
        if (yn) return set('check', { value: yn === 'yes', source, confidence, ...extra });
        return set('ask', { source, confidence: null, note: `Stored value "${value}" is not a yes/no answer.`, hint: String(value) });
      }
      if (f.type === 'date') {
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return set('fill', { value: String(value), source, confidence, ...extra });
        return set('ask', { source, confidence: null, note: `The form wants a date; the stored answer is "${value}".`, hint: String(value) });
      }
      if (f.type === 'number') {
        const p = parseSalary(String(value)) ?? null;
        const n = p?.min ?? p?.max ?? (Number.isFinite(Number(String(value).replace(/['’ ,]/g, ''))) ? Number(String(value).replace(/['’ ,]/g, '')) : null);
        if (n != null) return set('fill', { value: n, source, confidence: 'medium', note: `number taken from "${value}"` });
        return set('ask', { source, confidence: null, note: `The form wants a number; the stored answer is "${value}".`, hint: String(value) });
      }
      return set('fill', { value: String(value), source, confidence, ...extra });
    };

    if (['submit', 'button', 'reset', 'image'].includes(f.type) || (!f.type && SUBMIT.test(f.label))) {
      set('leave', { source: null, confidence: null, note: 'A button — dossier never clicks Submit/Apply/Send; the user does.' });
    } else if (!FIELD_TYPES.has(f.type)) {
      set('ask', { source: null, confidence: null, note: `Unknown field type "${f.type}".` });
    } else if (key === 'eeo') {
      set('leave', { source: null, confidence: null, note: 'Voluntary self-identification (EEO / diversity) — the user decides; dossier leaves it alone.' });
    } else if (key === 'salary_history') {
      if (f.required) set('ask', { source: null, confidence: null, note: 'Asks for current or past pay. Never volunteered — the user decides (a pay-history question may be banned here: dossier pay rights APP). Answering with the expected salary instead is common.' });
      else set('leave', { source: null, confidence: null, note: 'Current / past pay — never volunteered; left blank.' });
    } else if (key === 'attestation') {
      set('ask', { source: null, confidence: null, note: 'Consent or legal attestation — the user reads it and ticks it themselves (or tells you to).' });
    } else {
      const sm = screening ? screeningMatch(screening, f.label) : null;
      if (sm && key !== 'resume' && key !== 'cover_letter') {
        if (sm.q.answer != null && sm.q.answer !== '') put(sm.q.answer, `screening.json#${sm.q.id}`, sm.score === 1 ? 'high' : 'medium');
        else missing(`Screening question ${sm.q.id} has no answer yet${sm.q.context ? ` (context: ${sm.q.context})` : ''}.`);
      } else if (key === 'resume' || key === 'cover_letter') {
        const isCv = key === 'resume';
        const file = isCv ? docs.cv : docs.letter;
        const finalized = isCv ? docs.cv_finalized : docs.letter_finalized;
        if (f.type === 'file') {
          if (file) set('upload', { value: file, source: path.basename(file), confidence: finalized ? 'high' : 'medium', ...(finalized ? {} : { note: 'Not finalized yet (dossier finalize APP) — this is the last build.' }) });
          else missing(isCv ? 'No CV PDF in the application folder.' : 'No cover-letter PDF in the application folder.');
        } else if (f.type === 'textarea' && !isCv) {
          const t = app ? letterText(app) : null;
          if (t) set('fill', { value: t, source: 'letter.json', confidence: 'medium', note: 'The checked cover letter as plain text.' });
          else missing('No cover letter for this application.');
        } else {
          missing(isCv ? 'A CV field that is not a file upload.' : 'A cover-letter field.');
        }
      } else if (key === 'phone_country') {
        const dial = String(per.phone ?? '').match(/^\s*(\+\d{1,3})/)?.[1] ?? null;
        const opts = (f.options ?? []).map(optLabel);
        const hit = dial ? opts.filter((o) => new RegExp(`\\${dial}(?!\\d)`).test(o)) : [];
        const byName = hit.length > 1 ? hit.find((o) => countryNames.some((c) => normLabel(o).includes(normLabel(c).trim()))) : null;
        if (['select', 'radio'].includes(f.type) && (byName || hit.length === 1)) set('select', { value: byName ?? hit[0], source: 'profile.personal.phone', confidence: 'medium' });
        else if (dial && ['text', 'tel'].includes(f.type)) set('fill', { value: dial, source: 'profile.personal.phone', confidence: 'medium' });
        else missing('Phone country code — no clear match.', dial);
      } else if (['first_name', 'last_name', 'full_name', 'email', 'phone', 'city', 'postal_code', 'street', 'address', 'country', 'location', 'linkedin', 'github'].includes(key)) {
        put(facts[key], `profile.personal.${{ full_name: 'first_name+last_name', city: 'address.city', postal_code: 'address.postal_code', street: 'address.street', address: 'address', country: 'address.country', location: 'address.city+country', linkedin: 'linkedin', github: 'github' }[key] ?? key}`);
      } else if (key === 'website') {
        if (facts.website) put(facts.website, 'profile.personal.homepage');
        else if (/portfolio/.test(normLabel(f.label)) && facts.github) put(facts.github, 'profile.personal.github', 'medium', 'No homepage in the profile; GitHub used as the portfolio link.');
        else missing('No homepage in the profile.');
      } else if (key === 'date_of_birth' || key === 'nationality') {
        const v = key === 'date_of_birth' ? per.date_of_birth : (per.nationality ? loc(per.nationality, lang) : null);
        if (v && include[key]) put(v, `profile.personal.${key}`);
        else missing(v ? `Personal detail not shown on this application's CV — the user decides whether to give it.` : `Not in the profile.`);
      } else if (key === 'work_authorization') {
        const stored = ko.work_authorization ?? null;
        const text = per.work_authorization ? loc(per.work_authorization, lang) : (per.permit && country === 'CH' ? `Swiss work permit ${per.permit}` : null);
        if (stored != null) put(stored, 'preferences.knockout.work_authorization');
        else if (text && ['text', 'textarea'].includes(f.type)) put(text, per.work_authorization ? 'profile.personal.work_authorization' : 'profile.personal.permit', 'medium');
        else missing('Work authorization: only the user can answer this yes/no.', text);
      } else if (key === 'sponsorship') {
        if (ko.sponsorship != null) put(ko.sponsorship, 'preferences.knockout.sponsorship');
        else missing('Visa sponsorship: only the user can answer this.', per.permit || per.work_authorization ? `profile: ${per.permit ? `permit ${per.permit}` : ''}${per.work_authorization ? ` ${loc(per.work_authorization, lang)}` : ''}`.trim() : null);
      } else if (key === 'salary' || key === 'hourly_rate') {
        const stored = ko[key] ?? null;
        if (stored == null) missing(`No stored ${key === 'salary' ? 'salary expectation' : 'hourly rate'} — the user's figure only (see the posting range and the evidence pack: dossier offer facts / pay rights).`);
        else {
          const cur = normLabel(f.label).match(CUR_IN_LABEL)?.[1] ?? null;
          const storedCur = parseSalary(String(stored))?.currency ?? null;
          if (cur && storedCur && cur.toUpperCase() !== storedCur) missing(`The form asks in ${cur.toUpperCase()}; the stored answer is "${stored}".`, String(stored));
          else put(stored, `preferences.knockout.${key}`);
        }
      } else if (['notice_period', 'earliest_start', 'relocation', 'remote'].includes(key)) {
        const stored = ko[key] ?? null;
        if (stored == null) missing(`No stored answer for ${key.replace('_', ' ')} — the user's commitment.`);
        else put(stored, `preferences.knockout.${key}`);
      } else if (key === 'salutation' || key === 'how_heard' || key === 'referral') {
        missing({ salutation: 'Salutation — the user picks.', how_heard: 'How the user found the role — ask.', referral: 'Referral — only if someone really referred the user.' }[key]);
      } else if (isYesNo(f)) {
        missing('A yes/no question with no stored answer.');
      } else {
        missing(f.type === 'textarea' ? 'A custom question — draft it with the screening skill, then plan again.' : 'Unknown field.');
      }
    }
    if (COMMITMENTS.has(key) && r.action === 'ask') r.commitment = true;
    if (r.action === 'ask') {
      ask.push({ id: r.id, label: r.label, type: f.type, required: f.required, ...(f.options ? { options: f.options.map(optLabel) } : {}), note: r.note, ...(r.hint ? { hint: r.hint } : {}) });
    }
    planned.push(r);
  }
  const counts = {};
  for (const p of planned) counts[p.action] = (counts[p.action] ?? 0) + 1;
  const portal = applyUrl ? portalOf(applyUrl) : null;
  return {
    url: applyUrl, portal, portal_notes: portal ? PORTAL_NOTES[portal] ?? null : null,
    counts, fields: planned, ask,
    files: { cv: docs.cv ?? null, letter: docs.letter ?? null },
    rules: [
      'Fill only fill/select/check/upload fields with exactly the planned value; ask the `ask` list in ONE batch; leave `leave` fields alone.',
      'Read every field back after filling and fix mismatches before handing over.',
      'Never click Submit / Apply / Send / Bewerben / Envoyer / Invia, never create an account, never type a password, never solve a captcha.',
      'Stop at the end: the user reviews the page and submits themselves.',
    ],
  };
}

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/**
 * Save what was entered: APP/submission/fields.json (+ screenshot copy). `filled` is an array of
 * {id, label, value} as read back from the page, or {url, fields}. Returns the record. A previous
 * record is moved to submission/history/<stamp>/ first. Never changes the stage.
 */
export function recordSubmission(app, { filled, screenshot = null, url: pageUrl = null, now = new Date() } = {}) {
  const list = Array.isArray(filled) ? filled : filled?.fields;
  if (!Array.isArray(list)) throw new UserError('the filled file must be a JSON array of {id, label, value} (or {url, fields: [...]})');
  const dir = path.join(app, 'submission');
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, 'fields.json');
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  if (fs.existsSync(target)) {
    const hist = path.join(dir, 'history', stamp);
    fs.mkdirSync(hist, { recursive: true });
    for (const f of fs.readdirSync(dir)) {
      if (f === 'fields.json' || /^screenshot\./.test(f)) fs.renameSync(path.join(dir, f), path.join(hist, f));
    }
  }
  const plan = readJsonIf(path.join(dir, 'plan.json'));
  const planById = new Map((plan?.fields ?? []).map((p) => [p.id, p]));
  const norm = (v) => normLabel(typeof v === 'boolean' ? (v ? 'yes' : 'no') : v).trim();
  const mismatches = [];
  const uploads = [];
  for (const f of list) {
    const p = planById.get(f.id);
    if (p && ['fill', 'select', 'check'].includes(p.action) && norm(p.value) !== norm(f.value)) {
      mismatches.push({ id: f.id, label: f.label ?? p.label, planned: p.value, entered: f.value });
    }
    const file = p?.action === 'upload' ? p.value : (typeof f.file === 'string' ? f.file : null);
    if (file && fs.existsSync(file)) uploads.push({ id: f.id, label: f.label ?? p?.label ?? null, file: path.basename(file), sha256: sha256(file) });
  }
  let shot = null;
  if (screenshot) {
    if (!fs.existsSync(screenshot)) throw new UserError(`screenshot not found: ${screenshot}`);
    shot = `screenshot${path.extname(screenshot) || '.png'}`;
    fs.copyFileSync(screenshot, path.join(dir, shot));
  }
  const record = {
    recorded_at: now.toISOString(),
    url: pageUrl ?? (Array.isArray(filled) ? null : filled?.url ?? null) ?? plan?.url ?? null,
    portal: portalOf(pageUrl ?? filled?.url ?? plan?.url ?? '') ?? null,
    fields: list.map((f) => ({ id: f.id, label: f.label ?? planById.get(f.id)?.label ?? null, value: f.value ?? null, ...(planById.get(f.id)?.source ? { source: planById.get(f.id).source } : {}) })),
    uploads,
    screenshot: shot,
    mismatches,
    left_for_user: (plan?.fields ?? []).filter((p) => ['ask', 'leave'].includes(p.action) && !list.some((f) => f.id === p.id && f.value != null && f.value !== '')).map((p) => ({ id: p.id, label: p.label, action: p.action })),
    submitted_by: 'user',
  };
  writeJson(target, record);
  return { record, path: target };
}
