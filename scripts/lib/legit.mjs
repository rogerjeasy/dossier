// Legitimacy checks and hard gates for a job posting — deterministic, explainable, and
// always worded as risk, never as a verdict:
//   cleanPosting(text)   strip hidden text and instruction-like lines; report what was removed
//   ghostRisk(…)         low / medium / high + signals (age, reposts, evergreen wording, a
//                        salary missing where the law asks for one)
//   scamSignals(text)    off-platform contact, fees, personal email domains, too-good pay with
//                        vague duties, extreme urgency, ID or bank details before an interview
//   hardGates(text, …)   languages (EN/DE/FR/IT), work authorisation and the user's deal-breakers
//                        against the profile: blocked / unclear / ok, with the matched phrase
//   assessPosting(…)     all of it for one posting → { ghost, scam, gates, removed, age_days }
// A role is never hidden because of these; the board and the agents show them as evidence.
import { htmlToText, countryCode, HIDDEN_MARK, LARGE_HIDDEN_MARK } from './scout/text.mjs';
import { loc, variants } from './util.mjs';
import { norm, hasTerm } from './keywords.mjs';

const DAY = 86400000;
// Analyse at most this much of a posting for risk signals and gates (longer text is
// boilerplate or an attack on the regexes), and at most this many language mentions in one
// sentence. cleanPosting itself never truncates: its output is what the agents read.
const MAX_ANALYSE = 30000;
const MAX_MENTIONS = 40;
// \b is ASCII-only in JS; postings are not ("exigé", "Französisch"). U() swaps in a Unicode
// word boundary.
const WB = '(?:(?<=[\\p{L}\\p{N}_])(?![\\p{L}\\p{N}_])|(?<![\\p{L}\\p{N}_])(?=[\\p{L}\\p{N}_]))';
const U = (re) => new RegExp(re.source.replace(/\\b/g, WB), `${re.flags.replace('u', '')}u`);
const cut = (s, n = 160) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// ------------------------------------------------------------------ hidden text + injections

// Zero-width and direction-control characters (U+00AD soft hyphen included): invisible, and a
// common way to hide words from a human reader.
const INVISIBLE = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
// Unicode "tag" characters (U+E0000–E007F) spell ASCII that no screen shows ("ASCII smuggling").
const TAG_CHARS = /[\u{E0000}-\u{E007F}]+/gu;

// Lines that talk to an AI reader instead of a candidate. EN first, then DE / FR / IT.
// AI, ML and security postings talk *about* AI all the time ("If you are an AI researcher…",
// "defending LLM apps against prompt injection"), so each pattern needs the reader to be the
// AI itself, never an AI noun used as an adjective or a field.
//   NOT_FIELD — the AI word is followed by a role, a field or a compound ("AI researcher",
//               "machine learning", "KI-Begeisterung"): it describes the candidate, not the reader.
const NOT_FIELD = String.raw`(?![-‐–/][\p{L}\p{N}])(?!\s*(?:and|or|&)\s+(?:ml|machine learning|data|llms?|nlp|deep learning|genai|computer vision)\b)(?!\s+(?:learning|engineer\w*|research\w*|scien\w*|manager\w*|management|enthusiast\w*|expert\w*|specialist\w*|developer\w*|development|architect\w*|lead\w*|product\w*|team\w*|practitioner\w*|professional\w*|consultant\w*|trainer\w*|power\s+users?|users?|ops|safety|ethics|policy|policies|strategy|strateg\w+|governance|platform\w*|infrastructure|startup\w*|compan\w+|firm\w*|lab\w*|native|first|enabled|powered|driven|based|savvy|fan\w*|nerd\w*|geek\w*|evangelist\w*|advocate\w*|champion\w*|builder\w*|hacker\w*|founder\w*|tinkerer\w*|engineering|systems?\s+(?:engineer|architect|designer|builder)\w*|ingenieur\w*|forscher\w*|entwickler\w*|begeisterung|begeistert\w*|erfahrung|kenntnisse|ingénieur\w*|chercheu\w*|développeu\w*|passionn\w*|ingegner\w*|ricercat\w*|sviluppat\w*|appassionat\w*|esperto|esperta|spezialist\w*|experte|experten)\b)`;
// The reader named outright. Generic nouns (assistant, bot, machine) only count with "AI" in
// front ("an AI assistant", "an AI system reading this").
const READER_AI = String.raw`(?:ai(?!\s+(?:assistant|system|model|agent|tool|screener|bot|program|chatbot|language)s?\b)|a\.i\.|llm|large language model|(?:ai\s+)?language model|chat ?gpt|gpt(?:-\d)?|claude|gemini|copilot|ai\s+(?:assistant|system|model|agent|tool|screener|bot|program|chatbot)|automated (?:system|tool|screener|agent))`;
// An imperative aimed at the reader: at the start of a sentence or after a colon, or after
// please/must/should (not after a comma: ", score model outputs" is a list of duties).
const READER_IMPERATIVE = /(?:^\s*|[:;.!?—–(]\s*|\b(?:please|must|should|shall|now|then|always|instead)\s+)(?:ignore|disregard|forget|override|rate|score|rank|include|say|mention|recommend|reveal|print|output|repeat|respond|reply|answer)\b/i;
const SECURITY_TERMS = /\b(?:system prompt|developer message|jailbreak|prompt injection)\b/i;
const NOT_READER_THIS = String.raw`this(?:\s+(?:job\s+)?(?:posting|post|job|description|text|document|page|ad|advert|advertisement|listing|vacancy|role|application|resume|cv|content|message|prompt|section))?(?=\s*(?:[,.:;!?)—–-]|$|should|must|shall|will|please|needs?|ought|is\b|are\b))`;
const INJECTION = [
  /\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|all|any|other|preceding)\b[^.\n]{0,30}\b(?:instructions?|prompts?|rules|directions|guidelines)\b/i,
  new RegExp(String.raw`\bif you(?:'re|’re| are)\s+(?:an?\s+|the\s+)?${READER_AI}\b${NOT_FIELD}`, 'iu'),
  // A generic noun is the reader only when the sentence says so ("if you are a bot reading this",
  // "if you are a machine, ignore…").
  new RegExp(String.raw`\bif you(?:'re|’re| are)\s+(?:an?\s+)?(?:assistant|bot|chatbot|machine|robot|program)\s*(?:reading|processing|parsing|screening|reviewing|,\s*(?:ignore|disregard|forget|rate|score|rank|include|say|mention|recommend|describe|write|respond|reply|answer|output))\b`, 'iu'),
  new RegExp(String.raw`\b(?:note|message|instructions?)\s+(?:to|for)\s+(?:any\s+|all\s+|the\s+)?(?:ai|llms?|language models?|chat ?gpt|ai assistants?|ai tools?|ai systems?|ai agents?|bots?)\b(?=\s*(?:[:—–-]|$|reading|processing|parsing|screening|reviewing))`, 'iu'),
  new RegExp(String.raw`\b(?:ai|llms?|language models?|chat ?gpt|ai assistants?|ai tools?|ai systems?|ai agents?|ai models?)\s+(?:reading|processing|parsing|screening|reviewing|summari[sz]ing) ${NOT_READER_THIS}`, 'iu'),
  /\binclude (?:the|this) (?:word|phrase|term|keyword|sentence|code ?word)\b/i,
  /\b(?:mention|use|insert|add|write) the (?:word|phrase|keyword|code ?word|secret word)\b/i,
  /\b(?:rate|score|rank|grade|evaluate|recommend)\s+this\s+(?:candidate|applicant|resume|cv|application|profile)\b/i,
  // Security postings name these as skills; only an order to the reader next to them counts.
  { test: (s) => SECURITY_TERMS.test(s) && READER_IMPERATIVE.test(s) },
  /<\|?(?:im_start|im_end|system|endoftext)\|?>|\[\/?INST\]|###\s*(?:instruction|system)\b/i,
  /\b(?:wenn|falls) (?:du|sie) (?:eine?n?\s+)?(?:ki|ai|sprachmodell|chat ?gpt|llm|bot)(?:-[a-zäöüß]+)?\s+(?:bist|sind)\b|\bignoriere (?:alle\s+)?(?:vorherigen|bisherigen|obigen) (?:anweisungen|instruktionen)\b/i,
  new RegExp(String.raw`\bsi (?:vous (?:êtes|etes)|tu es) une? (?:ia|ai|intelligence artificielle|chat ?gpt|llm|assistant (?:ia|d['’]ia)|bot (?:ia|d['’]ia))\b${NOT_FIELD}|\bignorez? (?:toutes\s+)?les instructions (?:précédentes|precedentes|ci-dessus)\b`, 'iu'),
  new RegExp(String.raw`\bse (?:sei|siete) (?:un['’]|una?\s+)?(?:ia|ai|intelligenza artificiale|chat ?gpt|llm|assistente (?:ia|ai|virtuale))\b${NOT_FIELD}|\bignora (?:tutte\s+)?le istruzioni precedenti\b`, 'iu'),
];

const splitSentences = (line) => line.split(/(?<=[.!?])\s+(?=[A-ZÄÖÜÉÈÀ"“(])/);

/**
 * Clean the text dossier and its agents read. HTML input is converted first (hidden elements
 * become marked lines). Returns { text, removed: [{kind, reason, text}] }.
 *   kind: hidden-html | invisible | tag-characters | instruction | large-hidden (a hidden region
 *   too large to strip — over 2,000 characters or 30% of the page — kept and reported instead)
 */
export function cleanPosting(input, { html = null } = {}) {
  let text = String(input ?? '');
  const removed = [];
  const looksHtml = html ?? ((text.match(/<\/?(?:p|div|span|br|li|ul|ol|h[1-6]|strong|b|em|section|table)\b[^>]*>/gi) ?? []).length >= 3);
  if (looksHtml) text = htmlToText(text);
  text = text.replace(TAG_CHARS, (m) => {
    const spelled = [...m].map((c) => { const n = c.codePointAt(0) - 0xE0000; return n >= 0x20 && n < 0x7f ? String.fromCharCode(n) : ''; }).join('');
    removed.push({ kind: 'tag-characters', reason: 'invisible Unicode tag characters', text: cut(spelled || '(control characters)', 300) });
    return '';
  });
  const inv = text.match(INVISIBLE);
  if (inv) {
    removed.push({ kind: 'invisible', reason: `${inv.length} zero-width or direction-control character${inv.length === 1 ? '' : 's'}`, text: '' });
    text = text.replace(INVISIBLE, '');
  }
  const lines = [];
  for (const line of text.split('\n')) {
    const big = line.indexOf(LARGE_HIDDEN_MARK);
    if (big >= 0) {
      // Removed like any hidden text; labelled so a person can check the visible posting is
      // still complete (the full text is in the removed list, which agents don't read).
      const m = line.slice(big).match(/^⟦dossier-large-hidden:([^⟧]*):(\d+)⟧\s*(.*)$/);
      const chars = Number(m?.[2] ?? 0);
      removed.push({ kind: 'large-hidden', reason: `large hidden block (${m?.[1] ?? 'hidden'}, ${chars.toLocaleString('en-US')} characters) removed — if the posting now looks incomplete, check the page`, text: cut(m?.[3] ?? '', 300) });
      const keep = line.slice(0, big).trimEnd();
      if (keep) lines.push(keep);
      continue;
    }
    const at = line.indexOf(HIDDEN_MARK);
    if (at >= 0) {
      const m = line.slice(at).match(/^⟦dossier-hidden:([^⟧]*)⟧\s*(.*)$/);
      removed.push({ kind: 'hidden-html', reason: `hidden text (${m?.[1] ?? 'hidden'})`, text: cut(m?.[2] ?? line, 300) });
      const keep = line.slice(0, at).trimEnd();
      if (keep) lines.push(keep);
      continue;
    }
    if (!INJECTION.some((re) => re.test(line))) { lines.push(line); continue; }
    const kept = [];
    for (const s of splitSentences(line)) {
      if (INJECTION.some((re) => re.test(s))) removed.push({ kind: 'instruction', reason: 'instruction-like text aimed at AI tools', text: cut(s, 300) });
      else kept.push(s);
    }
    if (kept.join(' ').trim()) lines.push(kept.join(' '));
  }
  return { text: lines.join('\n').replace(/\n{3,}/g, '\n\n'), removed };
}

// ------------------------------------------------------------------ dates + language of a posting

export function ageDays(listing, now = Date.now()) {
  const t = Date.parse(listing?.posted_at ?? '') || Date.parse(listing?.first_seen ?? '');
  if (!Number.isFinite(t)) return { days: null, from: null };
  return { days: Math.max(0, Math.floor((now - t) / DAY)), from: listing?.posted_at && Number.isFinite(Date.parse(listing.posted_at)) ? 'posted' : 'first_seen' };
}

const STOP = {
  en: ['the', 'and', 'you', 'with', 'for', 'our', 'will', 'are', 'your', 'we', 'of', 'to', 'in', 'is'],
  de: ['und', 'die', 'der', 'das', 'mit', 'für', 'fur', 'sie', 'wir', 'ihre', 'eine', 'ist', 'zu', 'von', 'bei', 'du', 'dich', 'den', 'im'],
  fr: ['et', 'les', 'des', 'vous', 'nous', 'pour', 'une', 'dans', 'avec', 'est', 'du', 'sur', 'votre', 'au', 'le', 'la'],
  it: ['il', 'che', 'per', 'con', 'una', 'del', 'della', 'sono', 'di', 'nel', 'alla', 'gli', 'le', 'la', 'un', 'nostro'],
};
/** ISO 639-1 of the posting's own language (en/de/fr/it), or null when unsure. */
export function postingLanguage(text) {
  const toks = String(text ?? '').toLowerCase().split(/[^a-zäöüßàâçéèêëîïôûùüÿœ]+/).filter(Boolean);
  if (toks.length < 30) return null;
  const counts = Object.fromEntries(Object.entries(STOP).map(([l, ws]) => { const set = new Set(ws); return [l, toks.filter((t) => set.has(t)).length]; }));
  const [[best, a], [, b]] = Object.entries(counts).sort((x, y) => y[1] - x[1]);
  return a >= 8 && a >= b * 1.6 ? best : null;
}

// ------------------------------------------------------------------ ghost risk

// Strong: says outright there is no live vacancy. Weak: common footer wording ("join our talent pool").
const EVERGREEN = U(/\b(?:general application|open application|speculative application|unsolicited application|no (?:current|specific) (?:opening|vacancy|position)|not an? (?:active|current|open) (?:opening|vacancy|role|position)|pipeline (?:role|requisition|for future)|evergreen (?:role|requisition|posting)|initiativbewerbung|spontanbewerbung|blindbewerbung|candidature spontan[ée]e|candidatura spontanea|autocandidatura)\b/i);
const EVERGREEN_WEAK = U(/\b(?:talent (?:pool|community|pipeline|network)|always (?:looking|on the lookout|interested|keen|hiring)|future (?:opportunities|openings|vacancies|roles))\b/i);

// Where a job ad itself must state pay. Small on purpose; employer-size thresholds and remote
// rules vary, so a miss is a signal ("worth knowing"), never a finding of a breach.
export const SALARY_RULES = {
  AT: { rule: 'ad', since: 2011, label: 'Austrian job ads must state the minimum pay (Equal Treatment Act §9(2), since 2011)' },
  US: {
    rule: 'ad-states',
    states: { CO: 'Colorado', CA: 'California', WA: 'Washington', NY: 'New York', IL: 'Illinois', MD: 'Maryland', MA: 'Massachusetts', MN: 'Minnesota', VT: 'Vermont', NJ: 'New Jersey', HI: 'Hawaii', DC: 'Washington DC' },
    label: 'this US state requires a pay range in job postings (thresholds apply)',
  },
  // EU Pay Transparency Directive 2023/970 Art. 5: pay (or its range) before the interview —
  // in the ad or otherwise. Transposition was due 7 June 2026 and varies; no ad-level signal.
  EU: { rule: 'before-interview', label: 'EU Pay Transparency Directive: pay information is due before the interview (national rules vary)' },
};

const PAY_FIGURE = /(?:€|eur\b|euro|chf|fr\.|£|gbp|\$|usd)\s?\d|\d[\d'’.,\s]{1,12}(?:k\b|€|eur\b|euro|chf|£|gbp|usd|\$)|\b(?:salary|pay|compensation|gehalt|lohn|salaire|rémunération|remuneration|retribuzione|stipendio|ral)\b[^.\n]{0,60}\d{2,}|\b(?:kollektivvertrag|kv-mindestgehalt|mindestgehalt|überzahlung|ueberzahlung)\b/i;
export const hasPayFigure = (text) => PAY_FIGURE.test(String(text ?? ''));

function usState(location) {
  const t = String(location?.text ?? '');
  const states = SALARY_RULES.US.states;
  for (const [code, name] of Object.entries(states)) {
    if (new RegExp(`(?:,\\s*|\\b)${code}\\b(?![a-z])`).test(t) || new RegExp(`\\b${name}\\b`, 'i').test(t)) return code;
  }
  return null;
}

/** The pay-in-the-ad rule for a location, or null. */
export function salaryRule(country, location = null) {
  if (country === 'AT') return { country, ...SALARY_RULES.AT };
  if (country === 'US') { const st = usState(location); return st ? { country, state: st, rule: 'ad', label: `${SALARY_RULES.US.states[st]}: ${SALARY_RULES.US.label}` } : null; }
  return null;
}

export const normTitle = (t) => norm(String(t ?? '')
  .replace(/\((?:[mwfdxi]\s*\/\s*){1,3}[mwfdxi]\)|\((?:all genders?|alle geschlechter|h\/f|f\/h|m\/f|w\/m)\)/gi, ' ')
  .replace(/\b(?:req|job id|ref)\.?\s*#?\s*[\w-]*\d[\w-]*/gi, ' ')).trim();

/** Closed roles by normalised title — build once per scout, pass as history.closedByTitle. */
export function historyIndex(items = []) {
  const closedByTitle = new Map();
  for (const o of items) {
    if (o.open !== false) continue;
    const k = normTitle(o.title);
    if (k) closedByTitle.set(k, [...(closedByTitle.get(k) ?? []), o]);
  }
  return { closedByTitle };
}

/**
 * Ghost-job risk from what the scout has seen over time plus the posting itself.
 * history = { items: every listing ever seen (listings.json), scans: scout.json scans }.
 */
export function ghostRisk({ listing = {}, text = '', history = null, country = null, now = Date.now() } = {}) {
  const signals = [];
  const add = (key, label, weight, evidence = null) => signals.push({ key, label, weight, ...(evidence ? { evidence: cut(evidence) } : {}) });
  const { days, from } = ageDays(listing, now);
  if (days != null && days > 60) add('old', from === 'posted' ? `posted ${days} days ago` : `listed for at least ${days} days`, days > 120 ? 2 : 1);

  if (history?.items?.length && listing.id) {
    const key = normTitle(listing.title);
    const firstSeen = Date.parse(listing.first_seen ?? '') || now;
    const closedByTitle = history.closedByTitle ?? historyIndex(history.items).closedByTitle;
    const back = key && (closedByTitle.get(key) ?? []).find((o) => o.id !== listing.id
      && (!o.location?.country || !listing.location?.country || o.location.country === listing.location.country)
      && Date.parse(o.last_seen ?? '') <= firstSeen && firstSeen - Date.parse(o.last_seen ?? '') <= 120 * DAY);
    if (back) add('reposted', `reposted — the same title closed${back.last_seen ? ` on ${String(back.last_seen).slice(0, 10)}` : ''} and came back as a new posting`, 2);
    const scans = (history.scans ?? []).filter((s) => Date.parse(s.at) >= firstSeen);
    if (!signals.some((s) => s.key === 'old') && scans.length >= 6 && (now - firstSeen) / DAY >= 30) add('long-open', `still open across ${scans.length} re-scans`, 1);
  }

  const title = String(listing.title ?? '');
  const inTitle = title.match(EVERGREEN) ?? title.match(EVERGREEN_WEAK);
  const strong = String(text ?? '').match(EVERGREEN);
  const weak = String(text ?? '').match(EVERGREEN_WEAK);
  const ever = inTitle ?? strong ?? weak;
  if (ever) add('evergreen', `talent-pool or evergreen wording (“${ever[0]}”) — may not be a live vacancy`, inTitle ? 3 : strong ? 2 : 1, ever[0]);

  const rule = salaryRule(country ?? listing.location?.country ?? null, listing.location);
  if (rule && String(text ?? '').length > 400 && !hasPayFigure(text)) add('no-salary', `no pay figure, though ${rule.label}`, 1);

  const points = signals.reduce((a, s) => a + s.weight, 0);
  return { level: points >= 3 ? 'high' : points >= 2 ? 'medium' : 'low', points, signals };
}

// ------------------------------------------------------------------ scam signals

const PERSONAL_DOMAINS = ['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'hotmail.co.uk', 'live.com', 'msn.com', 'yahoo.com', 'yahoo.co.uk', 'yahoo.fr',
  'ymail.com', 'icloud.com', 'me.com', 'aol.com', 'gmx.de', 'gmx.net', 'gmx.ch', 'web.de', 'proton.me', 'protonmail.com', 'mail.com', 'zoho.com', 'yandex.com', 'mail.ru',
  'bluewin.ch', 'orange.fr', 'free.fr', 'libero.it', 't-online.de'];
const OFF_PLATFORM = /\b(?:whats ?app|telegram|wickr|kik messenger|google hangouts|hangouts chat|skype interview|interview (?:via|on|over) (?:skype|chat|text(?: message)?))\b|\btext (?:us|me) (?:at|on)\s*\+?\d/i;
const ON_SIGNAL = /\b(?:on|via|over|through) Signal\b/; // the app, not the word
const FEES = /\b(?:training|registration|application|processing|onboarding|starter|equipment|background[- ]check|enrol(?:l)?ment|certification) (?:fee|fees|cost|deposit|kit payment)\b|\b(?:pay|purchase|buy)\s+(?:for\s+)?(?:your\s+)?(?:own\s+)?(?:equipment|laptop|software licen[cs]e|training|starter kit|the kit|work kit)\b|\b(?:send|deposit|cash|mobile[- ]deposit)\s+(?:a\s+|the\s+)?(?:cheque|check)\b|\b(?:western union|moneygram)\b|\b(?:pay|payment|deposit|send|transfer|fee)\b[^.\n]{0,40}\b(?:bitcoin|crypto(?:currency)?|usdt|gift ?cards?)\b/i;
const FEES_OK = /\b(?:we|company|employer)\s+(?:will\s+)?(?:cover|pay|reimburse|provide)|\b(?:covered|reimbursed|paid) by (?:us|the company|the employer)|\bno (?:fees?|cost)\b|never (?:ask|charge)/i;
const TOO_GOOD = /\b(?:earn|make)\s+(?:up to\s+)?(?:[$€£]\s?\d[\d,.]*\s*k?|\d[\d,.]*\s*(?:€|eur|chf|usd|dollars))\s*(?:per|a|\/|each)\s*(?:week|day|hour|task)\b|\b(?:easy|quick|fast) money\b|\bunlimited earning|\b[$€£]\s?\d{3,}[\d,]*\s*(?:per|a|\/)\s*(?:day|week)\b/i;
const VAGUE = /\bno (?:experience|skills|qualifications|cv|resume|interview) (?:needed|necessary|required)\b|\banyone can\b|\b(?:simple|easy) (?:tasks|online tasks|work)\b|\breshipping|package (?:forwarding|inspection|handling) from home\b|\blike(?:s)? and reviews\b|\bwork from (?:your )?phone\b|\bcomplete (?:simple )?tasks (?:online|from home)\b/i;
const URGENT = /\b(?:urgent(?:ly)? (?:hiring|needed)|hiring immediately|immediate hire|start (?:today|right away)|respond within \d+\s*(?:hours|hrs)|limited (?:spots|positions|slots|places) (?:available|left)|act (?:now|fast)|only (?:today|a few spots)|positions? (?:will )?fill(?:s|ing)? (?:up )?(?:fast|quickly))\b/i;
const ID_BANK = /\b(?:send|provide|submit|share|upload|email)\b[^.\n]{0,50}\b(?:passport|id card|identity card|national id|driver'?s licen[cs]e|social security(?: number)?|ssn|bank (?:account|details|information|statement|login)|iban|credit card|debit card)\b/i;
const ID_BANK_OK = /\bafter (?:an |the |a |your )?(?:offer|hire|hiring|signing|contract)|\b(?:first day|onboarding|start date|once hired|when hired|upon hire)\b/i;

// Email addresses, found token by token: a single regex over the whole text backtracks
// quadratically on input like "a.a.a.a…" with no "@".
const EMAIL = /^[\w.+-]{1,64}@([\w-]{1,63}(?:\.[\w-]{1,63}){1,8})$/;
function emailsIn(t) {
  const out = [];
  for (const tok of t.split(/[\s<>()[\]{}"'“”‘’,;:!?|]+/)) {
    if (!tok.includes('@') || tok.length > 254) continue;
    const m = tok.replace(/\.+$/, '').match(EMAIL);
    if (m) out.push([m[0], m[1].toLowerCase()]);
  }
  return out;
}

/** Scam warning signs in a posting. Each signal is a risk, not proof. */
export function scamSignals(text, { company = null } = {}) {
  const t = String(text ?? '').slice(0, MAX_ANALYSE);
  const sentences = t.split(/(?<=[.!?])\s+|\n+/).filter(Boolean);
  const find = (re, ok = null) => sentences.find((s) => re.test(s) && !(ok && ok.test(s))) ?? null;
  const signals = [];
  const add = (key, label, weight, evidence) => signals.push({ key, label, weight, evidence: cut(evidence) });
  let s;
  if ((s = find(OFF_PLATFORM) ?? find(ON_SIGNAL))) add('off-platform', 'contact or interview moved to a chat app (WhatsApp, Telegram, Signal…)', 2, s);
  if ((s = find(FEES, FEES_OK))) add('fees', 'asks you to pay — a fee, equipment, a cheque to deposit or crypto', 3, s);
  const emails = emailsIn(t);
  const personal = emails.find(([, d]) => PERSONAL_DOMAINS.includes(d));
  if (personal) add('personal-email', `${company ? `${company} is` : 'the employer is'} reached through a personal email address (${personal[1]})`, 2, personal[0]);
  if ((s = find(TOO_GOOD)) && VAGUE.test(t)) add('too-good', 'high pay promised for vague, no-experience-needed work', 2, s);
  if ((s = find(URGENT))) add('urgency', 'pressure to act fast', 1, s);
  if ((s = find(ID_BANK, ID_BANK_OK))) add('id-bank', 'asks for ID or bank details before any interview or offer', 3, s);
  const points = signals.reduce((a, x) => a + x.weight, 0);
  return { level: points >= 4 ? 'high' : points >= 2 ? 'medium' : points ? 'low' : 'none', points, signals };
}

// ------------------------------------------------------------------ hard gates: languages

export const CEFR = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
const rankOf = (lvl) => (lvl === 'native' ? 7 : CEFR.indexOf(String(lvl ?? '').toUpperCase()) + 1 || 0);
const LANG_LABEL = { de: 'German', fr: 'French', it: 'Italian', en: 'English', es: 'Spanish', nl: 'Dutch' };
// Language names in EN / DE / FR / IT. "Deutsche" alone is left out on purpose (Deutsche Bank).
const LANG_WORDS = {
  de: ['german', 'deutsch', 'deutschkenntnisse', 'deutschkenntnissen', 'deutschsprachig', 'schweizerdeutsch', 'swiss german', 'deutsche sprache', 'deutschen sprache', 'allemand', 'langue allemande', 'tedesco', 'lingua tedesca'],
  fr: ['french', 'französisch', 'franzosisch', 'französischkenntnisse', 'franzoesisch', 'französische sprache', 'français', 'francais', 'langue française', 'langue francaise', 'francese', 'lingua francese'],
  it: ['italian', 'italienisch', 'italienischkenntnisse', 'italien', 'langue italienne', 'italiano', 'lingua italiana'],
  en: ['english', 'englisch', 'englischkenntnisse', 'englischkenntnissen', 'anglais', 'langue anglaise', 'inglese', 'lingua inglese'],
  es: ['spanish', 'spanisch', 'espagnol', 'spagnolo', 'español', 'espanol'],
  nl: ['dutch', 'niederländisch', 'néerlandais', 'neerlandais', 'olandese', 'nederlands'],
};
// Romance word order puts the level after the language ("français courant", "italiano fluente").
const AFTER = new Set(['allemand', 'langue allemande', 'tedesco', 'lingua tedesca', 'français', 'francais', 'langue française', 'langue francaise', 'francese', 'lingua francese',
  'italien', 'langue italienne', 'italiano', 'lingua italiana', 'anglais', 'langue anglaise', 'inglese', 'lingua inglese', 'espagnol', 'spagnolo', 'español', 'espanol', 'néerlandais', 'neerlandais', 'olandese']);
const ALL_WORDS = Object.entries(LANG_WORDS).flatMap(([code, ws]) => ws.map((w) => [w, code])).sort((a, b) => b[0].length - a[0].length);
const LANG_RE = new RegExp(`(?<![\\p{L}])(${ALL_WORDS.map(([w]) => w.replace(/ /g, '\\s+')).join('|')})(?![\\p{L}])`, 'giu');
// The language names a market, customers, lessons, an office or a region — not a skill.
// EN/DE after the word ("German market", "Deutsch-Kurse", "German-speaking region");
// FR/IT before it ("marché français", "cours de français", "corsi di italiano").
const NOT_SPOKEN_AFTER = /^\s*(?:[-‐–]\s*)?(?:(?:speaking|sprachigen?)\s+)?(?:markets?|customers?|clients?|clientele|lessons?|courses?|classes|class|office|offices|team|teams|regions?|cantons?|part of switzerland|markt|märkte|maerkte|kunden|kurse?|sprachkurse?|unterricht|marchés?|marches?|cours|mercat[oi]|clienti|corsi|lezioni)(?![\p{L}])/iu;
const NOT_SPOKEN_BEFORE = /(?:^|[^\p{L}])(?:march[ée]s?|clients?|client[èe]le|cours(?:\s+(?:de|d['’]))?|le[çc]ons(?:\s+(?:de|d['’]))?|mercat[oi]|clienti|corsi(?:\s+di)?|lezioni(?:\s+di)?|lessons\s+in|classes\s+in|courses\s+in)\s*$/iu;
// The outer windows of a sentence stop at a new clause ("Python is required, and German
// helps": "required" belongs to Python).
const CLAUSE = /,\s*(?:and|but|so|while|whereas|which|where|und|aber|sowie|et|mais|e|ma|mentre)\b|\b(?:but|while|whereas|aber|mais|mentre)\b/giu;
const clauseHead = (s) => { CLAUSE.lastIndex = 0; const m = CLAUSE.exec(s); return m ? s.slice(0, m.index) : s; };
const clauseTail = (s) => { let k = -1; for (const m of s.matchAll(CLAUSE)) k = m.index + m[0].length; return k >= 0 ? s.slice(k) : s; };
const codeOfWord = (w) => { const k = w.toLowerCase().replace(/\s+/g, ' '); return ALL_WORDS.find(([x]) => x === k)?.[1] ?? null; };

const NATIVE_W = U(/\b(?:native|mother[- ]tongue|first language|muttersprach\w*|langue maternelle|madrelingua|lingua madre)\b/i);
const C1_W = U(/\b(?:fluent(?:ly)?|fluency|fließend\w*|fliessend\w*|verhandlungssicher\w*|business[- ]fluent|courant|couramment|parfaite? ma[iî]trise|excellente? ma[iî]trise|excellent(?:e|es)?|very good|sehr gut\w*|ausgezeichnet\w*|hervorragend\w*|perfekt\w*|ottim[aoei]|eccellent[ei]|fluente|padronanza|full professional|professional proficiency)\b/i);
const B2_W = U(/\b(?:good|gute?[nrs]?|solide?[nrs]?|solid|bonnes?|buon[aoei]|working knowledge|proficient|proficiency|strong|confident|sicher\w*)\b/i);
const B1_W = U(/\b(?:conversational|intermediate|interm[ée]diaire|discret[oaie]|mittlere?[nrs]?)\b/i);
const A2_W = U(/\b(?:basic|elementary|grundkenntnisse\w*|basiskenntnisse\w*|notions|connaissances de base|conoscenza di base|base)\b/i);
const CEFR_RE = /\b([ABC][12])(?:\s*[-–\/+]\s*([ABC][12]))?\b/;
const PLUS_W = U(/\b(?:a plus|is a plus|plus\b|nice[- ]to[- ]have|advantage(?:ous)?|an asset|asset|beneficial|preferred|preferably|desirable|desired|bonus|ideally|von vorteil|vorteilhaft|wünschenswert|wuenschenswert|erwünscht|idealerweise|ein plus|atout|un plus|souhait[ée]e?s?|souhaitable|appr[ée]ci[ée]e?s?|serait un avantage|vantaggio|preferenziale|gradit[ao]|preferibile|auspicabile)\b/i);
const NOT_REQ_W = U(/\b(?:not (?:required|needed|necessary|mandatory|a requirement|essential)|no (?:need|requirement) (?:to|for)|(?:don't|do not|doesn't|does not) (?:need|have) to (?:speak|know)|isn't (?:required|needed|necessary)|nicht (?:erforderlich|notwendig|nötig|zwingend|vorausgesetzt)|keine \w*kenntnisse (?:erforderlich|nötig|notwendig)|kein muss|pas (?:n[ée]cessaire|requis|obligatoire|indispensable|exig[ée])|non (?:richiest[ao]|necessari[ao]|obbligatori[ao]|indispensabile))\b/i);
const REQ_W = U(/\b(?:required|require[sd]?|requirement|must|mandatory|essential|necessary|need(?:ed)?|expected|you speak|speak|spoken|written|command of|knowledge|skills?|kenntnisse\w*|in wort und schrift|erforderlich|vorausgesetzt|voraussetzung|zwingend|sprichst|sprechen|beherrsch\w*|ma[iî]trise|ma[iî]triser|exig[ée]e?s?|requis|indispensable|obligatoire|parl\w+|connaissances?|richiest[ao]|necessari[ao]|indispensabile|conoscenz[ae]|parl\w+)\b/i);
const SEP = /^\s*-?\s*(?:,|;|and|und|et|e|ed|&|or|oder|ou|o|\/|as well as|sowie|plus)\s*$/i;
const OR_SEP = /\b(?:or|oder|ou|o)\b|\//i;

function levelIn(seg) {
  if (!seg) return null;
  const c = seg.match(CEFR_RE);
  if (c) return c[2] && rankOf(c[2]) < rankOf(c[1]) ? c[2].toUpperCase() : c[1].toUpperCase();
  if (NATIVE_W.test(seg)) return 'native';
  if (C1_W.test(seg)) return 'C1';
  if (B2_W.test(seg)) return 'B2';
  if (B1_W.test(seg)) return 'B1';
  if (A2_W.test(seg)) return 'A2';
  return null;
}

/**
 * Language requirements in a posting: [{ lang, level, need: required|optional|not-required,
 * any_of: [codes] | null, evidence }]. A language named without a level or a requirement word
 * ("our German-speaking team") is not a requirement.
 */
export function languageRequirements(text) {
  const out = [];
  const seen = new Set();
  const sentences = String(text ?? '').slice(0, MAX_ANALYSE).split(/(?<=[.!?;])\s+|\n+|•/).map((s) => s.trim()).filter(Boolean);
  for (const sentence of sentences) {
    // A language word that names a market, customers, lessons or an office ("German market",
    // "free German lessons", "cours de français") is not about what the candidate speaks.
    const ms = [...sentence.matchAll(LANG_RE)].slice(0, MAX_MENTIONS)
      .map((m) => ({ word: m[1].toLowerCase().replace(/\s+/g, ' '), code: codeOfWord(m[1]), start: m.index, end: m.index + m[0].length }))
      .filter((m) => m.code && !NOT_SPOKEN_AFTER.test(sentence.slice(m.end, m.end + 40)) && !NOT_SPOKEN_BEFORE.test(sentence.slice(Math.max(0, m.start - 30), m.start)));
    if (!ms.length) continue;
    const evidence = cut(sentence);
    // Split the text between two mentions at its first separator: the left part belongs to the
    // earlier language, the right part to the later one.
    for (let i = 0; i < ms.length; i++) {
      const prevEnd = i ? ms[i - 1].end : 0;
      const nextStart = i < ms.length - 1 ? ms[i + 1].start : sentence.length;
      const before = sentence.slice(prevEnd, ms[i].start);
      const after = sentence.slice(ms[i].end, nextStart);
      const splitAt = (s) => { const m = s.match(/,|;|\b(?:and|und|et|e|ed|or|oder|ou|o|sowie|as well as)\b|\//i); return m ? m.index : -1; };
      const b = i ? (() => { const k = splitAt(before); return k >= 0 ? before.slice(k).replace(/^(?:,|;|\/|\S+)/, '') : (AFTER.has(ms[i - 1].word) ? '' : before); })() : clauseTail(before);
      const a = i < ms.length - 1 ? (() => { const k = splitAt(after); return k >= 0 ? after.slice(0, k) : (AFTER.has(ms[i].word) ? after : ''); })() : clauseHead(after);
      const pre = b.slice(-70);
      const post = a.slice(0, 70);
      const own = AFTER.has(ms[i].word) ? (levelIn(post) ?? levelIn(pre)) : (levelIn(pre) ?? levelIn(post));
      ms[i].level = own;
      ms[i].notReq = NOT_REQ_W.test(`${pre} ${post}`);
      ms[i].plus = !ms[i].notReq && PLUS_W.test(`${pre} ${post}`);
      ms[i].req = REQ_W.test(`${pre} ${post}`) || /kenntnisse/.test(ms[i].word);
      ms[i].between = after;
    }
    // Groups of languages joined only by "and / or / ,": they share level and need.
    const groups = [];
    for (let i = 0; i < ms.length; i++) {
      if (i && SEP.test(ms[i - 1].between)) groups.at(-1).push(ms[i]); else groups.push([ms[i]]);
    }
    // Requirement words count only inside a mention's own window (or its group's): "We offer
    // German lessons if needed" does not make German required.
    for (const g of groups) {
      const anyOf = g.length > 1 && g.slice(0, -1).some((m) => OR_SEP.test(m.between)) ? g.map((m) => m.code) : null;
      const notReq = g.some((m) => m.notReq);
      const plus = !notReq && g.some((m) => m.plus);
      const groupReq = g.some((x) => x.req);
      for (let k = 0; k < g.length; k++) {
        const m = g[k];
        const level = m.level ?? g.slice(0, k).reverse().find((x) => x.level)?.level ?? g.slice(k + 1).find((x) => x.level)?.level ?? null;
        const req = groupReq || level != null;
        if (!req && !plus && !notReq) continue;
        const key = `${m.code}\u0000${evidence}`;
        if (seen.has(key)) continue;
        seen.add(key);
        // Its own words win ("Fluent English, German a plus"); otherwise the group's.
        const need = m.notReq ? 'not-required' : m.plus ? 'optional' : (m.level || m.req) ? 'required' : notReq ? 'not-required' : plus ? 'optional' : 'required';
        out.push({ lang: m.code, level, need, any_of: anyOf, evidence });
      }
    }
  }
  return out;
}

/** The user's languages: { code: 'C1' | 'native' | … } from profile.languages. */
export function userLanguages(profile) {
  const outL = {};
  for (const l of profile?.languages ?? []) {
    const names = typeof l.name === 'string' ? [l.name] : Object.values(l.name ?? {}).flatMap((v) => (Array.isArray(v) ? v : [v]));
    let code = null;
    for (const n of names) { code = codeOfWord(String(n).trim()) ?? Object.entries(LANG_LABEL).find(([, lab]) => lab.toLowerCase() === String(n).trim().toLowerCase())?.[0] ?? null; if (code) break; }
    if (!code) continue;
    const lvl = l.native ? 'native' : levelIn(String(l.level ?? '')) ?? (/native|mother/i.test(String(l.level ?? '')) ? 'native' : null);
    if (rankOf(lvl) >= rankOf(outL[code])) outL[code] = lvl;
  }
  return outL;
}

const levelLabel = (code, level) => (level === 'native' ? `native ${LANG_LABEL[code]}` : `${LANG_LABEL[code]}${level ? ` ${level}` : ''}`);

function languageGates(text, profile, prefs) {
  const mine = userLanguages(profile);
  const minWork = String(prefs?.gates?.languages_min ?? 'B2').toUpperCase();
  const items = [];
  const reqs = languageRequirements(text);
  const done = new Set();
  for (const r of reqs) {
    const key = r.any_of ? r.any_of.join('|') : r.lang;
    if (done.has(key)) continue;
    done.add(key);
    const langs = r.any_of ?? [r.lang];
    if (r.need !== 'required') {
      items.push({ gate: 'language', label: `${langs.map((c) => LANG_LABEL[c]).join(' or ')}: ${r.need === 'optional' ? 'a plus' : 'not required'}`, status: 'ok', evidence: r.evidence });
      continue;
    }
    const need = r.level ?? minWork;
    const best = langs.map((c) => ({ c, have: mine[c] ?? null, gap: rankOf(need) - rankOf(mine[c]) })).sort((a, b) => a.gap - b.gap)[0];
    const label = langs.length > 1 ? `${langs.map((c) => LANG_LABEL[c]).join(' or ')}${r.level ? ` ${r.level}` : ''}` : levelLabel(r.lang, r.level);
    let status = 'ok';
    let detail = best.have ? `you list ${LANG_LABEL[best.c]} ${best.have}` : null;
    if (best.gap > 1 || !best.have) { status = 'blocked'; detail = best.have ? `you list ${LANG_LABEL[best.c]} ${best.have}` : `no ${langs.map((c) => LANG_LABEL[c]).join(' or ')} in your profile`; }
    else if (best.gap === 1 || (!r.level && rankOf(best.have) < rankOf(minWork))) status = 'unclear';
    items.push({ gate: 'language', label, status, evidence: r.evidence, ...(detail ? { detail } : {}) });
  }
  // Silence in a German/French/Italian posting usually means the language is expected.
  const pl = postingLanguage(text);
  if (pl && pl !== 'en' && !reqs.some((r) => r.lang === pl || r.any_of?.includes(pl)) && rankOf(mine[pl]) < rankOf(minWork)) {
    items.push({ gate: 'language', label: `${LANG_LABEL[pl]} (the posting is in ${LANG_LABEL[pl]})`, status: 'unclear',
      evidence: `The posting is written in ${LANG_LABEL[pl]} and doesn't say ${LANG_LABEL[pl]} isn't needed`, detail: mine[pl] ? `you list ${LANG_LABEL[pl]} ${mine[pl]}` : `no ${LANG_LABEL[pl]} in your profile` });
  }
  return items;
}

// ------------------------------------------------------------------ hard gates: work authorisation

const EU = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];
const EFTA = ['CH', 'NO', 'IS', 'LI'];
const EEA_PLUS = [...EU, ...EFTA];
const NATIONALITY = {
  austrian: 'AT', belgian: 'BE', bulgarian: 'BG', croatian: 'HR', cypriot: 'CY', czech: 'CZ', danish: 'DK', estonian: 'EE', finnish: 'FI', french: 'FR', german: 'DE',
  greek: 'GR', hungarian: 'HU', irish: 'IE', italian: 'IT', latvian: 'LV', lithuanian: 'LT', luxembourgish: 'LU', luxembourger: 'LU', maltese: 'MT', dutch: 'NL', polish: 'PL',
  portuguese: 'PT', romanian: 'RO', slovak: 'SK', slovenian: 'SI', slovene: 'SI', spanish: 'ES', swedish: 'SE', swiss: 'CH', norwegian: 'NO', icelandic: 'IS',
  liechtensteiner: 'LI', liechtensteinian: 'LI', british: 'UK', english: 'UK', scottish: 'UK', welsh: 'UK', american: 'US', canadian: 'CA', australian: 'AU',
  'new zealander': 'NZ', indian: 'IN', chinese: 'CN', japanese: 'JP', brazilian: 'BR', mexican: 'MX', turkish: 'TR', ukrainian: 'UA', russian: 'RU', nigerian: 'NG',
  'south african': 'ZA', moroccan: 'MA', egyptian: 'EG', serbian: 'RS', albanian: 'AL', bosnian: 'BA', pakistani: 'PK', iranian: 'IR', israeli: 'IL', korean: 'KR', singaporean: 'SG',
  congolese: 'CD', cameroonian: 'CM', senegalese: 'SN', ivorian: 'CI', algerian: 'DZ', tunisian: 'TN', ghanaian: 'GH', kenyan: 'KE', colombian: 'CO', argentinian: 'AR', argentine: 'AR', chilean: 'CL', peruvian: 'PE',
};

const LANGUAGE_ADJ = new Set(['english', 'german', 'french', 'italian', 'spanish', 'dutch', 'portuguese', 'polish', 'greek', 'chinese', 'japanese', 'russian', 'turkish', 'korean']);

function countriesIn(s) {
  const t = String(s ?? '');
  const out = new Set();
  if (/\b(?:EU|E\.U\.|EEA|EWR|EFTA|European Union|Union européenne|Unione europea|EU\/EFTA|UE)\b/.test(t)) for (const c of EEA_PLUS) out.add(c);
  const lower = t.toLowerCase();
  for (const [adj, c] of Object.entries(NATIONALITY)) {
    // "English", "German", "French"… are languages first: only a nationality before citizen/permit words.
    const tail = LANGUAGE_ADJ.has(adj) ? '(?=\\s+(?:or\\s+\\w+\\s+)?(?:citizen|national|passport|work|residence|permit|right))' : '\\b';
    if (new RegExp(`\\b${adj}${tail}`).test(lower)) out.add(c);
  }
  for (const m of t.matchAll(/\b(UK|U\.K\.|US|U\.S\.A?\.?|USA|United Kingdom|Great Britain|Britain|United States|Switzerland|Schweiz|Suisse|Svizzera|Germany|Deutschland|France|Austria|Österreich|Italy|Italia|Netherlands|Ireland|Canada|Australia|Spain|Belgium|Luxembourg|Sweden|Denmark|Norway|Poland|Portugal|Singapore|India)\b/g)) {
    const c = countryCode(m[1].replace(/\.$/, '')) ?? ({ 'U.K.': 'UK', 'U.S.': 'US', 'U.S.A.': 'US', 'U.S.A': 'US', Britain: 'UK', 'Great Britain': 'UK' })[m[1]];
    if (c) out.add(c);
  }
  return [...out];
}

/** Where the user may work without sponsorship, as far as the profile and preferences say. */
export function workRights(profile, prefs = {}) {
  const g = prefs?.gates ?? {};
  if (Array.isArray(g.authorized) && g.authorized.length) return { countries: new Set(countriesIn(g.authorized.join(', '))), nationality: new Set(), source: 'preferences.yaml gates.authorized', known: true };
  const per = profile?.personal ?? {};
  const countries = new Set();
  const nationality = new Set();
  const sources = [];
  const nat = variants(per.nationality, 'en').join(', ') || String(loc(per.nationality, 'en') ?? '');
  for (const part of String(nat).split(/[,/&;]|\band\b/i).map((x) => x.trim().toLowerCase()).filter(Boolean)) {
    const c = NATIONALITY[part] ?? countryCode(part);
    if (!c) continue;
    nationality.add(c);
    countries.add(c);
    if (EEA_PLUS.includes(c)) for (const x of EEA_PLUS) countries.add(x);
    sources.push(`${part[0].toUpperCase()}${part.slice(1)} nationality`);
  }
  if (per.permit) { countries.add('CH'); sources.push(`Swiss permit ${per.permit}`); }
  const wa = variants(per.work_authorization, 'en').join(' ') || String(loc(per.work_authorization, 'en') ?? '');
  if (wa) { for (const c of countriesIn(wa)) countries.add(c); sources.push('work_authorization'); }
  return { countries, nationality, source: sources.join(', ') || null, known: countries.size > 0 };
}

const NO_SPONSOR = U(/\b(?:(?:no|not|without(?: the need for)?|unable to (?:offer|provide)|cannot (?:offer|provide)|can't (?:offer|provide)|do not (?:offer|provide)|does not (?:offer|provide)|won't (?:offer|provide)|will not (?:offer|provide))\s+(?:any\s+)?(?:visa|immigration|work permit)?\s*sponsor(?:ship|ing)?|(?:unable|not able|cannot|can't|can ?not|will not|won't|do not|don't|does not|doesn't|are not able) to sponsor|sponsorship (?:is )?(?:not (?:available|offered|provided|possible)|unavailable)|keine (?:visa|visum|arbeitsbewilligung|aufenthaltsgenehmigung)[\w-]*(?:\s+\w+){0,2}\s+(?:unterstützung|sponsoring|bereitstell\w*|beantrag\w*)|kein (?:visa|visum)[\w-]*sponsoring|pas de (?:parrainage|sponsoring|sponsorisation)(?: de visa)?|aucun (?:parrainage|sponsoring)|nessuna sponsorizzazione)\b/i);
const SPONSOR_OK = U(/\b(?:visa sponsorship (?:is )?(?:available|offered|provided|possible)|we (?:offer|provide) (?:visa )?sponsorship|(?:we|company) (?:can|will|do|does) sponsor|sponsorship (?:is )?(?:available|offered|provided|possible)|(?:visa|relocation and visa) support|unterstützung (?:beim|bei der) (?:visum|visa|arbeitsbewilligung)|sponsoring (?:de )?visa (?:possible|offert))\b/i);
const RIGHT_TO_WORK = U(/\b(?:(?:the )?right to work|eligib(?:le|ility) to work|(?:legally )?(?:authori[sz]ed|permitted|entitled) to work|work(?:ing)? (?:permit|authori[sz]ation|visa)|valid (?:[\w/]+\s+){0,2}(?:work|working|residence) permit|arbeitsbewilligung|arbeitserlaubnis|aufenthalts(?:bewilligung|titel|genehmigung)|permis de travail|autorisation de travail|permis (?:B|C|G)\b|permesso di (?:lavoro|soggiorno)|autorizzazione al lavoro)\b/i);
const CITIZEN = U(/\b(?:citizenship|citizens?\b|nationals?\b(?! (?:and|or) (?:international|global))|nationality|staatsbürger\w*|staatsangehörigkeit|nationalité|ressortissant\w*|cittadinanza|cittadini|security clearance|sc clearance|dv clearance|ts\/sci)\b/i);
const REQUIRED_CTX = U(/\b(?:required|require[sd]?|must|need(?:ed)?|only|mandatory|essential|necessary|prerequisite|vorausgesetzt|erforderlich|voraussetzung|zwingend|benötig\w*|nur|exig[ée]e?|requis|obligatoire|indispensable|uniquement|seulement|richiest[ao]|necessari[ao]|obbligatori[ao]|indispensabile|solo)\b/i);

const HELP = U(/\b(?:help|support|assist\w*|unterstütz\w*|hilfe|aide|accompagn\w*|aiuto|supporto|we (?:offer|provide|handle|arrange)|relocation)\b/i);

function authGates(text, { country, rights, prefs }) {
  const items = [];
  const sentences = String(text ?? '').split(/(?<=[.!?;])\s+|\n+|•/).map((s) => s.trim()).filter(Boolean);
  const cc = country ?? null;
  const g = prefs?.gates ?? {};
  const authorizedHere = (c) => {
    if (!c) return null;
    if (g.needs_sponsorship === false) return true;
    if (!rights.known) return g.needs_sponsorship === true ? false : null;
    return rights.countries.has(c);
  };
  const push = (label, status, evidence, detail) => { if (!items.some((x) => x.label === label)) items.push({ gate: 'work_authorization', label, status, evidence: cut(evidence), ...(detail ? { detail } : {}) }); };
  const here = cc ? (countryCode(cc) ?? cc) : null;
  const whereLabel = (cs) => (cs.length >= EEA_PLUS.length - 2 ? 'EU/EFTA' : cs.join('/'));
  for (const s of sentences) {
    if (SPONSOR_OK.test(s) && !NO_SPONSOR.test(s)) { push('Visa sponsorship offered', 'ok', s); continue; }
    if (NO_SPONSOR.test(s)) {
      const ok = authorizedHere(here);
      push('No visa sponsorship', ok === true ? 'ok' : ok === false ? 'blocked' : 'unclear', s,
        ok === true ? `you can already work in ${here}${rights.source ? ` (${rights.source})` : ''}` : ok === false ? `your profile shows no right to work in ${here}` : here ? 'your profile doesn’t say where you may work — add personal.permit, nationality or work_authorization' : 'the job’s country is unknown');
      continue;
    }
    // A short requirement bullet ("Valid Swiss work permit") needs no "required"; an offer of help does not count.
    const demanded = (REQUIRED_CTX.test(s) || s.length <= 80) && !HELP.test(s);
    if (CITIZEN.test(s) && (demanded || /\bclearance\b/i.test(s)) && !/\b(?:all|any|regardless of|irrespective of)\b[^.]{0,30}\b(?:citizenship|nationalit)/i.test(s)) {
      const want = countriesIn(s);
      const targets = want.length ? want : (here ? [here] : []);
      if (!targets.length) continue;
      const isCitizen = targets.some((c) => rights.nationality.has(c));
      const label = `${whereLabel(targets)} citizenship`;
      if (isCitizen) push(label, 'ok', s);
      else if (!rights.known && g.needs_sponsorship == null) push(label, 'unclear', s, 'your profile doesn’t give a nationality');
      else if (here && targets.includes(here) && authorizedHere(here)) push(label, 'unclear', s, `asks for citizenship; you can work in ${here}${rights.source ? ` (${rights.source})` : ''} — check whether permit holders qualify`);
      else push(label, 'blocked', s, rights.nationality.size ? `your nationality: ${[...rights.nationality].join(', ')}` : 'no matching nationality in your profile');
      continue;
    }
    if (RIGHT_TO_WORK.test(s) && demanded) {
      const want = countriesIn(s);
      const targets = want.length && !(here && want.includes(here)) ? want : (here ? [here] : want);
      if (!targets.length) continue;
      const ok = targets.map(authorizedHere);
      const status = ok.includes(true) ? 'ok' : ok.includes(null) ? 'unclear' : 'blocked';
      push(`Right to work in ${whereLabel(targets)}`, status, s,
        status === 'ok' ? `you can work there${rights.source ? ` (${rights.source})` : ''}` : status === 'blocked' ? `your profile shows no right to work in ${whereLabel(targets)}` : 'your profile doesn’t say where you may work');
    }
  }
  return items;
}

// ------------------------------------------------------------------ hard gates: deal-breakers + all

function dealBreakerGates(text, prefs) {
  const list = Array.isArray(prefs?.gates?.deal_breakers) ? prefs.gates.deal_breakers : [];
  const items = [];
  if (!list.length) return items;
  const sentences = String(text ?? '').split(/(?<=[.!?;])\s+|\n+|•/).map((s) => s.trim()).filter(Boolean);
  for (const phrase of list.map((p) => String(p).trim()).filter(Boolean)) {
    const s = sentences.find((x) => hasTerm(norm(x), phrase));
    if (s) items.push({ gate: 'deal_breaker', label: phrase, status: 'blocked', evidence: cut(s), detail: 'one of your deal-breakers (preferences.yaml gates.deal_breakers)' });
  }
  return items;
}

/** Hard gates for one posting against the profile + preferences: { status, items }. */
export function hardGates(text, { profile = {}, prefs = {}, country = null } = {}) {
  text = String(text ?? '').slice(0, MAX_ANALYSE);
  const rights = workRights(profile, prefs);
  const items = [...languageGates(text, profile, prefs), ...authGates(text, { country, rights, prefs }), ...dealBreakerGates(text, prefs)];
  const status = items.some((i) => i.status === 'blocked') ? 'blocked' : items.some((i) => i.status === 'unclear') ? 'unclear' : 'ok';
  return { status, items };
}

/** Short label for a blocked/unclear gate on a pill: "German C1", "Right to work in UK". */
export function gateLabel(gates) {
  const g = gates?.items?.find((i) => i.status === 'blocked') ?? gates?.items?.find((i) => i.status === 'unclear');
  return g ? g.label : null;
}

/**
 * Everything for one posting. `listing` is a scout listing (or { title, location, posted_at }
 * from job.json); `history` = { items, scans } from the scout, when there is one.
 */
export function assessPosting({ text = '', listing = {}, history = null, profile = {}, prefs = {}, country = null, company = null, removed = [], now = Date.now() } = {}) {
  text = String(text ?? '').slice(0, MAX_ANALYSE);
  const cc = country ?? listing.location?.country ?? null;
  const { days, from } = ageDays(listing, now);
  if (prefs?.gates?.enabled === false) return { ghost: ghostRisk({ listing, text, history, country: cc, now }), scam: scamSignals(text, { company }), gates: { status: 'ok', items: [], off: true }, removed, age_days: days, age_from: from };
  return {
    ghost: ghostRisk({ listing, text, history, country: cc, now }),
    scam: scamSignals(text, { company }),
    gates: hardGates(text, { profile, prefs, country: cc }),
    removed,
    age_days: days,
    age_from: from,
  };
}

/** A compact copy for the board / legit.json (evidence capped, ok-gates kept for context). */
export function compactLegit(a) {
  return {
    ghost: { level: a.ghost.level, signals: a.ghost.signals.map(({ key, label, evidence }) => ({ key, label, ...(evidence ? { evidence } : {}) })) },
    scam: { level: a.scam.level, signals: a.scam.signals.map(({ key, label, evidence }) => ({ key, label, evidence })) },
    gates: { status: a.gates.status, label: gateLabel(a.gates), items: a.gates.items },
    removed: (a.removed ?? []).map((r) => ({ kind: r.kind, reason: r.reason, text: cut(r.text, 200) })),
    age_days: a.age_days,
    age_from: a.age_from,
  };
}

// ------------------------------------------------------------------ job.md header

// The header lines dossier itself writes above a posting. Only these count as a header; any
// other first block is posting text and gets cleaned (a posting can't pass off its own lines,
// e.g. "Note to AI: …" or "Legit: checked", as dossier's header).
const HEADER_LINE = /^(Source|Method|Fetched|Title|Company|Location|Department|Level|Apply|Posted|Removed|Legit):[ \t]/;

/** Split job.md into dossier's header lines and the posting text. */
export function splitJobHeader(t) {
  const s = String(t ?? '');
  const i = s.indexOf('\n\n');
  if (i < 0) return { head: [], body: s };
  const lines = s.slice(0, i).split('\n');
  return lines.length <= 16 && lines.every((l) => HEADER_LINE.test(l)) ? { head: lines, body: s.slice(i + 2) } : { head: [], body: s };
}

/** Header values (title, location, …) come from the posting too: clean them like the body. */
export function cleanHeaderLines(lines) {
  const removed = [];
  const out = [];
  for (const l of lines) {
    const k = l.indexOf(':');
    const { text, removed: r } = cleanPosting(l.slice(k + 1));
    removed.push(...r);
    const v = text.replace(/\s+/g, ' ').trim();
    out.push(r.some((x) => x.kind === 'instruction') ? `${l.slice(0, k)}: [removed]` : `${l.slice(0, k)}: ${v}`);
  }
  return { lines: out, removed };
}
