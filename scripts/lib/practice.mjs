// Interview practice and round debriefs (feature 7). Deterministic half only: which questions
// to ask, how an answer does on concrete checks, where practice sessions and debriefs live.
// The interview skill runs the conversation. No overall grade, no voice / face / emotion
// scoring (the EU AI Act bans emotion recognition in recruitment), and never live help
// during a real interview.
//
//   APP/practice/<YYYY-MM-DD>-<n>.json   one practice session (questions + logged answers)
//   APP/debriefs/round-<N>.json + .md    what happened in a real interview round
import fs from 'node:fs';
import path from 'node:path';
import { UserError, readJsonIf, writeJson, today, loc } from './util.mjs';
import { norm, hasTerm, builtinTech, termsOf, stemWord } from './keywords.mjs';
import { numbersIn } from './guardrails.mjs';
import { checkAgainstProfile } from './linkedin.mjs';
import { knownSkills, indexProfile, entryCorpus } from './profile.mjs';
import { guessLang } from './checks.mjs';

export const MODES = ['drill', 'behavioural', 'mixed', 'ai-interviewer'];
export const LANGS = ['en', 'de', 'fr', 'it'];
export const WORDS_PER_MINUTE = 150; // calm interview speech: ~130–160 words a minute
export const LENGTH_BAND = { min: 120, max: 300 }; // ≈ 1–2 minutes spoken
export const AI_TIME_LIMIT_SEC = 120;

const L = (lang) => (LANGS.includes(lang) ? lang : 'en');
const fill = (tpl, vars) => tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');

// ---------------------------------------------------------------------------------------
// Question templates (the skill may rephrase; the ids and links stay).

const T = {
  drill: {
    en: 'On your CV: "{text}". Walk me through it: what was your part, and how do you know it worked?',
    de: 'In Ihrem Lebenslauf steht: „{text}“. Erzählen Sie mir davon: Was war Ihr Anteil, und woran haben Sie den Erfolg gemessen?',
    fr: 'Votre CV indique : « {text} ». Racontez-moi : quel était votre rôle exact, et comment avez-vous mesuré le résultat ?',
    it: 'Nel suo CV c\'è scritto: «{text}». Me ne parli: qual era il suo ruolo e come ha misurato il risultato?',
  },
  must: {
    en: 'The role needs "{text}". Tell me about a time you used that: what did you do, and what came of it?',
    de: 'Die Stelle verlangt „{text}“. Erzählen Sie von einer Situation, in der Sie das eingesetzt haben: Was haben Sie getan, und mit welchem Ergebnis?',
    fr: 'Le poste demande « {text} ». Parlez-moi d\'une situation où vous l\'avez mis en pratique : qu\'avez-vous fait, et avec quel résultat ?',
    it: 'Il ruolo richiede «{text}». Mi racconti una situazione in cui l\'ha messo in pratica: cosa ha fatto e con quale risultato?',
  },
  story: {
    en: 'Tell me about this: {title}. What was the situation, what did you do, and what was the result?',
    de: 'Erzählen Sie mir davon: {title}. Wie war die Ausgangslage, was haben Sie getan, und was war das Ergebnis?',
    fr: 'Parlez-moi de ceci : {title}. Quel était le contexte, qu\'avez-vous fait, et quel a été le résultat ?',
    it: 'Mi parli di questo: {title}. Qual era la situazione, cosa ha fatto e qual è stato il risultato?',
  },
  intro: {
    en: 'Please introduce yourself and tell us why you applied for this role.',
    de: 'Bitte stellen Sie sich kurz vor und sagen Sie uns, warum Sie sich auf diese Stelle beworben haben.',
    fr: 'Présentez-vous brièvement et dites-nous pourquoi vous avez postulé à ce poste.',
    it: 'Si presenti brevemente e ci dica perché si è candidato/a per questo ruolo.',
  },
};

// Generic behavioural questions, used when the story bank has too few stories. They link to
// no fact: the answer still goes through the truth check.
const GENERIC = [
  ['conflict', {
    en: 'Tell me about a disagreement with a colleague and how you handled it.',
    de: 'Erzählen Sie von einer Meinungsverschiedenheit mit einem Kollegen und wie Sie damit umgegangen sind.',
    fr: 'Parlez-moi d\'un désaccord avec un collègue et de la manière dont vous l\'avez géré.',
    it: 'Mi racconti di un disaccordo con un collega e di come l\'ha gestito.',
  }],
  ['failure', {
    en: 'Tell me about something that went wrong and what you changed afterwards.',
    de: 'Erzählen Sie von etwas, das schiefgelaufen ist, und was Sie danach geändert haben.',
    fr: 'Parlez-moi de quelque chose qui a mal tourné et de ce que vous avez changé ensuite.',
    it: 'Mi racconti di qualcosa che è andato storto e di cosa ha cambiato dopo.',
  }],
  ['priorities', {
    en: 'Tell me about a time you had too much to do. How did you decide what came first?',
    de: 'Erzählen Sie von einer Zeit, in der Sie zu viel zu tun hatten. Wie haben Sie entschieden, was zuerst kommt?',
    fr: 'Parlez-moi d\'un moment où vous aviez trop à faire. Comment avez-vous décidé des priorités ?',
    it: 'Mi racconti di un momento in cui aveva troppo da fare. Come ha deciso le priorità?',
  }],
  ['learning', {
    en: 'Tell me about a time you had to learn something new quickly.',
    de: 'Erzählen Sie von einer Situation, in der Sie schnell etwas Neues lernen mussten.',
    fr: 'Parlez-moi d\'une situation où vous avez dû apprendre quelque chose de nouveau rapidement.',
    it: 'Mi racconti di una situazione in cui ha dovuto imparare qualcosa di nuovo in fretta.',
  }],
];

const FOLLOW = {
  part: { en: 'What was your part exactly, versus the team\'s?', de: 'Was war genau Ihr Anteil, im Unterschied zum Team?', fr: 'Quel était exactement votre rôle, par rapport à celui de l\'équipe ?', it: 'Qual era esattamente il suo ruolo rispetto a quello del team?' },
  measure: { en: 'How did you measure that? What number tells you it worked?', de: 'Wie haben Sie das gemessen? Welche Zahl zeigt, dass es funktioniert hat?', fr: 'Comment l\'avez-vous mesuré ? Quel chiffre montre que cela a fonctionné ?', it: 'Come l\'ha misurato? Quale numero dimostra che ha funzionato?' },
  result: { en: 'What happened in the end? What changed because of it?', de: 'Was ist am Ende dabei herausgekommen? Was hat sich dadurch verändert?', fr: 'Qu\'est-ce que cela a donné au final ? Qu\'est-ce qui a changé grâce à cela ?', it: 'Come è andata a finire? Cosa è cambiato grazie a questo?' },
  term: { en: 'Where exactly did {term} come into it?', de: 'Wo genau kam {term} dabei ins Spiel?', fr: 'Où exactement {term} est-il intervenu ?', it: 'Dove è entrato in gioco esattamente {term}?' },
  how: { en: 'Which tools or methods did you use, concretely?', de: 'Welche Werkzeuge oder Methoden haben Sie konkret eingesetzt?', fr: 'Quels outils ou méthodes avez-vous utilisés, concrètement ?', it: 'Quali strumenti o metodi ha usato, concretamente?' },
  neutral: { en: 'Thank you. Is there anything you would like to add?', de: 'Danke. Möchten Sie noch etwas ergänzen?', fr: 'Merci. Souhaitez-vous ajouter quelque chose ?', it: 'Grazie. Vuole aggiungere qualcosa?' },
};

export function followUp(key, lang, vars = {}) {
  return fill(FOLLOW[key][L(lang)], vars);
}

// ---------------------------------------------------------------------------------------
// Must-have terms and links.

const STOP = new Set(('with and the for from into that this have has using use used years year experience strong solid good '
  + 'excellent proven knowledge understanding ability skills skill working work least plus least other related similar '
  + 'environment environments hands least familiarity proficiency proficient').split(' '));

/** Matchable terms of a must-have: its `terms`, else up to 4 significant words of its text. */
export function mustHaveTerms(m, lang = 'en') {
  const t = termsOf(m ?? {}, lang);
  if (t.length) return { terms: t, need: Number.isInteger(m.min) && m.min > 0 ? Math.min(m.min, t.length) : 1, derived: false };
  const words = [...new Set(norm(m?.text ?? '').trim().split(' ').filter((w) => w.length >= 5 && !STOP.has(w) && !/^\d/.test(w)))].slice(0, 4);
  return { terms: words, need: Math.max(1, Math.ceil(words.length / 2)), derived: true };
}

function touches(text, mh, lang) {
  const { terms, need } = mustHaveTerms(mh, lang);
  if (!terms.length) return false;
  const n = norm(text);
  return terms.filter((t) => hasTerm(n, t, { stem: true })).length >= need;
}

// ---------------------------------------------------------------------------------------
// Question list.

/**
 * Deterministic question list for a session. Inputs: interviewFacts() output, job.json
 * (terms), match.json (strength), the story bank, earlier sessions (weak must-haves first).
 * Weight of a must-have: 1, +1 when match.json grades it partial/none or no CV bullet shows
 * it, +1 when earlier practice left it weak. Questions about heavier must-haves come first.
 */
export function buildQuestions({ facts, job = null, match = null, stories = null, history = [], mode = 'mixed', n = 6, lang = null }) {
  if (!MODES.includes(mode)) throw new UserError(`--mode must be one of ${MODES.join('|')}`);
  const lg = L(lang ?? facts?.lang ?? 'en');
  const musts = (job?.must_haves ?? facts?.must_haves ?? []).filter((m) => m && m.id);
  const bullets = [];
  for (const e of facts?.entries ?? []) for (const b of e.bullets ?? []) bullets.push({ ref: e.ref, id: b.id, text: b.text, sources: b.sources ?? [] });
  const strength = new Map((match?.requirements ?? []).filter((r) => r.kind !== 'nice').map((r) => [r.id, r.strength]));
  const weakBefore = new Set(weakFromHistory(history));
  const weight = new Map(musts.map((m) => {
    const onCv = bullets.some((b) => touches(`${b.text}\n${b.sources.join('\n')}`, m, lg));
    const w = 1 + (['partial', 'none'].includes(strength.get(m.id)) || !onCv ? 1 : 0) + (weakBefore.has(m.id) ? 1 : 0);
    return [m.id, w];
  }));
  const linked = (text) => musts.filter((m) => touches(text, m, lg)).map((m) => m.id);
  const score = (ids) => ids.reduce((a, id) => a + (weight.get(id) ?? 0), 0);
  const strip = (s) => String(s ?? '').replace(/\*\*/g, '');

  const drill = bullets.map((b, i) => {
    const ids = linked(`${b.text}\n${b.sources.join('\n')}`);
    return { id: `b:${b.ref}#${b.id}`, kind: 'drill', prompt: fill(T.drill[lg], { text: strip(b.text).replace(/[.\s]+$/, '') }), must_haves: ids,
      bullet: { ref: b.ref, id: b.id, text: strip(b.text) }, _w: score(ids), _i: i };
  }).sort((a, b) => b._w - a._w || a._i - b._i);

  const must = musts.filter((m) => (m.check ?? 'keywords') !== 'years').map((m, i) => {
    const best = bullets.map((b) => ({ b, hit: touches(`${b.text}\n${b.sources.join('\n')}`, m, lg) })).find((x) => x.hit)?.b;
    return { id: `m:${m.id}`, kind: 'must-have', prompt: fill(T.must[lg], { text: m.text }), must_haves: [m.id],
      ...(best ? { bullet: { ref: best.ref, id: best.id, text: strip(best.text) } } : {}), _w: weight.get(m.id) ?? 1, _i: i };
  }).sort((a, b) => b._w - a._w || a._i - b._i);

  const bank = (stories?.stories ?? []).filter((s) => s?.id && s.status !== 'retired');
  const story = bank.map((s, i) => {
    const text = [s.title, ...['situation', 'task', 'action', 'result'].map((k) => loc(s[k], s.lang ?? 'en')), ...(s.themes ?? []), ...(s.questions ?? [])].join('\n');
    const ids = linked(text);
    const q = (s.questions ?? [])[0];
    return { id: `s:${s.id}`, kind: 'behavioural', prompt: q && (s.lang ?? 'en') === lg ? q : fill(T.story[lg], { title: s.title ?? s.id }),
      must_haves: ids, story: { id: s.id, title: s.title ?? null, refs: s.refs ?? [], status: s.status ?? 'draft' },
      _w: score(ids) + (s.status === 'confirmed' ? 0.5 : 0), _i: i };
  }).sort((a, b) => b._w - a._w || a._i - b._i);
  const generic = GENERIC.map(([key, t], i) => ({ id: `g:${key}`, kind: 'behavioural', prompt: t[lg], must_haves: [], _w: 0, _i: i }));
  const behavioural = [...story, ...generic];

  let list;
  if (mode === 'drill') list = drill;
  else if (mode === 'behavioural') list = behavioural;
  else {
    // Round-robin: must-have, drill, behavioural — the heaviest of each first.
    const queues = mode === 'ai-interviewer' ? [must, behavioural, drill] : [must, drill, behavioural];
    list = [];
    const seen = new Set();
    for (let k = 0; list.length < 200 && queues.some((q) => q.length > k); k++) {
      for (const q of queues) if (q[k] && !seen.has(q[k].id)) { seen.add(q[k].id); list.push(q[k]); }
    }
    if (mode === 'ai-interviewer') list.unshift({ id: 'g:intro', kind: 'intro', prompt: T.intro[lg], must_haves: [] });
  }
  const timeLimit = mode === 'ai-interviewer' ? AI_TIME_LIMIT_SEC : null;
  return list.slice(0, Math.max(1, Number(n) || 6)).map(({ _w, _i, ...q }) => ({
    ...q, lang: lg, time_limit_sec: timeLimit,
    follow_ups: mode === 'ai-interviewer' ? [followUp('neutral', lg)] : [followUp('part', lg), followUp('measure', lg), followUp('result', lg)],
  }));
}

/** Every question the facts allow (mixed order, no cap) — used to resolve an id without a session. */
export function allQuestions(args) {
  return buildQuestions({ ...args, mode: 'mixed', n: 1000 });
}

// ---------------------------------------------------------------------------------------
// Scoring. Each check: {status: pass|warn|fail|n/a, detail, …}. No total, no grade.

const B = '(?<![\\p{L}\\p{N}])';
const E = '(?![\\p{L}\\p{N}])';
const rx = (phrases) => new RegExp(`${B}(?:${phrases.join('|')})${E}`, 'giu');

const STAR = {
  situation: {
    en: rx(['when i', 'at the time', 'back then', 'in my (?:role|job|internship|team|previous)', 'our team', 'the (?:project|company|client|team) (?:was|had|needed)', 'we had', 'there was', 'there were', 'context', 'background', 'situation', 'at (?:acme|my company|work)']),
    de: rx(['damals', 'als ich', 'zu der zeit', 'in meiner (?:rolle|stelle|position|zeit)', 'bei (?:der|dem|meinem|meiner)', 'ausgangslage', 'unser team', 'es gab', 'situation', 'kontext', 'hintergrund']),
    fr: rx(["à l'époque", 'lorsque', "quand j'", 'quand je', 'dans mon (?:poste|stage|rôle|équipe)', 'chez', 'le contexte', 'notre équipe', 'il y avait', 'la situation']),
    it: rx(["all'epoca", 'quando', 'nel mio (?:ruolo|stage|team)', 'presso', 'il contesto', 'il nostro team', "c'era", "c'erano", 'la situazione']),
  },
  task: {
    en: rx(['my (?:task|goal|job|responsibility|role|assignment) was', 'i was (?:asked|responsible|tasked|in charge)', 'i needed to', 'i had to', 'needed to', 'had to', 'the goal was', 'the aim was', 'objective', 'challenge was', 'problem was']),
    de: rx(['meine aufgabe', 'das ziel war', 'ziel war', 'ich sollte', 'ich musste', 'musste', 'verantwortlich', 'herausforderung', 'problem war']),
    fr: rx(['ma (?:mission|tâche)', 'mon (?:rôle|objectif)', 'je devais', 'il fallait', "l'objectif", 'objectif', 'chargée?', 'le défi', 'le problème']),
    it: rx(['il mio compito', "l'obiettivo", 'obiettivo', 'dovevo', 'responsabile', 'incaricat[oa]', 'la sfida', 'il problema']),
  },
  action: {
    en: rx(['i (?:then |also |first |personally )?(?:[a-z]+ed|built|wrote|led|ran|made|set up|took|drove|chose|found|brought|began|spoke|taught|sold|met|kept|got|gave|went|did|split|cut|put|rewrote|drew)']),
    de: rx(['ich (?:habe|hab|hatte|bin|war)', 'ich \\p{L}+te', 'habe ich', 'hab ich']),
    fr: rx(["j['’]ai", 'je (?:suis|me suis)', "j['’]avais", 'je \\p{L}+ais']),
    it: rx(['ho \\p{L}+(?:ato|uto|ito)', 'sono \\p{L}+(?:ato|ata|uto|ito)', 'ho deciso', 'ho fatto', 'ho scritto']),
  },
  result: {
    en: rx(['result', 'as a result', 'in the end', 'outcome', 'which (?:led|meant|reduced|cut|increased|saved|let)', 'reduced', 'increased', 'improved', 'saved', 'cut', 'grew', 'achieved', 'shipped', 'launched', 'learned', 'learnt', 'so that', 'afterwards']),
    de: rx(['ergebnis', 'resultat', 'dadurch', 'am ende', 'schließlich', 'reduziert', 'gesteigert', 'verbessert', 'gespart', 'erreicht', 'gelernt', 'sodass', 'so dass']),
    fr: rx(['résultat', 'au final', 'finalement', 'ainsi', 'réduit', 'augmenté', 'amélioré', 'économisé', 'permis de', 'appris', 'abouti', 'de sorte que']),
    it: rx(['risultato', 'alla fine', 'così', 'ridotto', 'aumentato', 'migliorato', 'risparmiato', 'permesso di', 'imparato', 'ottenuto']),
  },
};

const OWN = {
  en: { i: rx(['i', 'my', 'me', 'myself', "i'm", "i've", "i'd"]), we: rx(['we', 'our', 'us', "we're", "we've", 'the team']) },
  de: { i: rx(['ich', 'mein', 'meine', 'meinen', 'meinem', 'meiner', 'mir', 'mich']), we: rx(['wir', 'unser', 'unsere', 'unseren', 'unserem', 'uns', 'das team']) },
  fr: { i: rx(['je', "j'\\p{L}+", 'mon', 'ma', 'mes', 'moi']), we: rx(['nous', 'notre', 'nos', 'on', "l'équipe"]) },
  it: { i: rx(['io', 'mio', 'mia', 'miei', 'mie', 'ho', 'sono']), we: rx(['noi', 'nostro', 'nostra', 'nostri', 'abbiamo', 'siamo', 'il team']) },
};

const FILLER = {
  en: { filler: ['um', 'uh', 'erm', 'you know', 'basically', 'actually', 'literally', 'sort of', 'kind of', 'i mean', 'like,'], hedge: ['i think', 'i guess', 'maybe', 'probably', "i'm not sure", 'i believe', 'somewhat', 'i tried to', 'a bit', 'more or less', 'just'] },
  de: { filler: ['äh', 'ähm', 'halt', 'eigentlich', 'irgendwie', 'sozusagen', 'quasi', 'also,'], hedge: ['vielleicht', 'ich glaube', 'ich denke', 'wahrscheinlich', 'ein bisschen', 'eher', 'mehr oder weniger', 'ich habe versucht'] },
  fr: { filler: ['euh', 'ben', 'genre', 'en fait', 'du coup', 'voilà', 'quoi,', 'bref'], hedge: ['peut-être', 'je pense', 'je crois', 'un peu', 'plutôt', 'disons', "j'ai essayé", 'plus ou moins'] },
  it: { filler: ['ehm', 'cioè', 'tipo', 'praticamente', 'insomma', 'diciamo'], hedge: ['magari', 'forse', 'credo', 'penso', "un po'", 'più o meno', 'ho provato'] },
};

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const count = (re, t) => [...t.matchAll(re)].length;
const clean = (s) => String(s ?? '').replace(/[’‘]/g, "'").toLowerCase();

/** Number + following unit word ("6 teams", "40 %") → [{num, unit}] for consistency checks. */
function unitPairs(text) {
  const out = [];
  for (const m of String(text).matchAll(/(?<![\p{L}\d])(\d+(?:[.,]\d+)?)\s*(%|\p{L}{3,})/gu)) {
    out.push({ num: m[1].replace(',', '.'), unit: m[2] === '%' ? '%' : stemWord(m[2].toLowerCase()).replace(/s$/, '') });
  }
  return out;
}

/**
 * Score one answer to one question. Returns {question_id, lang, words, est_seconds, checks,
 * improvements[≤3], follow_up}. `sources` = extra text the user stated (stored knockout
 * answers, gap answers) that counts as profile for the truth check.
 */
export function scoreAnswer({ answer, question, profile, job = null, jobText = '', sources = [], lang = null, mode = null }) {
  const text = String(answer ?? '').trim();
  if (!text) throw new UserError('the answer is empty');
  const q = question ?? { id: null, kind: 'behavioural', must_haves: [] };
  const guessed = guessLang(text);
  const lg = L(guessed && LANGS.includes(guessed) ? guessed : (lang ?? q.lang ?? 'en'));
  const t = clean(text);
  const words = text.split(/\s+/).filter(Boolean).length;
  const estSeconds = Math.round((words / WORDS_PER_MINUTE) * 60);
  const checks = {};

  // STAR structure.
  const found = Object.fromEntries(Object.entries(STAR).map(([k, byLang]) => [k, count(byLang[lg], t) > 0]));
  const missing = Object.keys(found).filter((k) => !found[k]);
  checks.star = {
    status: found.action && found.result && missing.length <= 1 ? 'pass' : 'warn',
    found, missing,
    detail: missing.length ? `no clear ${missing.join(', ')} signal` : 'situation, task, action and result all present',
  };

  // Ownership: "I" vs "we".
  const iN = count(OWN[lg].i, t);
  const weN = count(OWN[lg].we, t);
  checks.ownership = {
    status: weN > iN && iN < 3 ? 'warn' : 'pass', i: iN, we: weN,
    detail: weN > iN && iN < 3 ? `"we" ${weN}× vs "I" ${iN}×: the interviewer can't tell what you did` : `"I" ${iN}× vs "we" ${weN}×`,
  };

  // Specificity: numbers and named tools.
  const vocab = [...new Set([...builtinTech(), ...knownSkills(profile ?? {})])].filter((x) => x && x.length > 1);
  const tn = norm(text);
  const tools = vocab.filter((v) => hasTerm(tn, v));
  const nums = [...new Set(numbersIn(text))];
  const technical = ['drill', 'must-have'].includes(q.kind);
  const specOk = technical ? nums.length > 0 && tools.length > 0 : nums.length > 0 || tools.length > 0;
  checks.specificity = {
    status: specOk ? 'pass' : 'warn', numbers: nums, tools,
    detail: specOk ? `${nums.length} number(s), ${tools.length} named tool(s)`
      : [!nums.length && 'no number', technical && !tools.length && 'no named tool or method'].filter(Boolean).join(', ') || 'nothing concrete',
  };

  // Truth: every number and technology must be in the profile (or the user's stored answers).
  const truth = checkAgainstProfile(text, profile, { job, jobText, sources, lang: lg, where: 'answer' });
  checks.truth = {
    status: truth.errors.length ? 'fail' : truth.warnings.length ? 'warn' : 'pass',
    errors: truth.errors, warnings: truth.warnings,
    detail: truth.errors.length ? `${truth.errors.length} claim(s) the profile doesn't support` : truth.warnings.length ? 'uses posting terms (fine about the job, not as your experience)' : 'every number and technology is in your profile',
  };

  // Coverage of the linked must-haves.
  const musts = (job?.must_haves ?? []).filter((m) => (q.must_haves ?? []).includes(m.id));
  if (!musts.length) checks.coverage = { status: 'n/a', items: [], detail: 'no must-have linked to this question' };
  else {
    const items = musts.map((m) => {
      const { terms, need } = mustHaveTerms(m, lg);
      const hit = terms.filter((x) => hasTerm(tn, x, { stem: true }));
      return { id: m.id, text: m.text, terms, found: hit, covered: hit.length >= need };
    });
    const miss = items.filter((i) => !i.covered);
    checks.coverage = {
      status: miss.length ? 'warn' : 'pass', items,
      detail: miss.length ? `not said: ${miss.map((i) => `${i.id} (${i.terms.slice(0, 3).join(', ')})`).join('; ')}` : 'names every linked must-have',
    };
  }

  // Consistency with the CV bullet the answer defends.
  if (!q.bullet?.text) checks.consistency = { status: 'n/a', detail: 'no CV line linked' };
  else {
    const bNums = [...new Set(numbersIn(q.bullet.text))];
    const notSaid = bNums.filter((x) => !nums.includes(x));
    const aPairs = unitPairs(text);
    const conflicts = [];
    for (const bp of unitPairs(q.bullet.text)) {
      for (const ap of aPairs) if (ap.unit === bp.unit && ap.num !== bp.num) conflicts.push(`CV says ${bp.num} ${bp.unit}, answer says ${ap.num}`);
    }
    let foreign = [];
    const hit = profile ? indexProfile(profile).get(q.bullet.ref) : null;
    if (hit) {
      const own = new Set(numbersIn(entryCorpus(hit.entry)));
      foreign = nums.filter((x) => !own.has(x) && !truth.errors.some((e) => e.includes(`"${x}"`)));
    }
    const vocabB = vocab.filter((v) => hasTerm(norm(q.bullet.text), v));
    const toolsNotSaid = vocabB.filter((v) => !tools.includes(v));
    checks.consistency = {
      status: conflicts.length ? 'fail' : notSaid.length || foreign.length ? 'warn' : 'pass',
      conflicts, cv_numbers_not_said: notSaid, numbers_from_other_entries: foreign, cv_tools_not_said: toolsNotSaid,
      detail: conflicts.length ? conflicts.join('; ')
        : [notSaid.length && `the CV line says ${notSaid.join(', ')}; your answer doesn't`, foreign.length && `${foreign.join(', ')} belong(s) to another entry, not ${q.bullet.ref}`].filter(Boolean).join('; ') || 'matches the CV line',
    };
  }

  // Length band for speaking.
  const limit = q.time_limit_sec ?? (mode === 'ai-interviewer' ? AI_TIME_LIMIT_SEC : null);
  const tooLong = words > LENGTH_BAND.max || (limit && estSeconds > limit);
  checks.length = {
    status: words < LENGTH_BAND.min || tooLong ? 'warn' : 'pass', words, est_seconds: estSeconds, band: LENGTH_BAND, time_limit_sec: limit ?? null,
    detail: words < LENGTH_BAND.min ? `${words} words ≈ ${estSeconds}s spoken; aim for ${LENGTH_BAND.min}–${LENGTH_BAND.max} (1–2 min)`
      : tooLong ? `${words} words ≈ ${estSeconds}s spoken${limit ? ` (limit ${limit}s)` : ''}; cut to ${LENGTH_BAND.max} words or fewer`
        : `${words} words ≈ ${estSeconds}s spoken`,
  };

  // Filler and hedging.
  const tally = (list) => Object.fromEntries(list.map((p) => [p.replace(/,$/, ''), count(new RegExp(`${B}${esc(p)}${p.endsWith(',') ? '' : E}`, 'giu'), t)]).filter(([, c]) => c > 0));
  const filler = tally(FILLER[lg].filler);
  const hedge = tally(FILLER[lg].hedge);
  const total = [...Object.values(filler), ...Object.values(hedge)].reduce((a, b) => a + b, 0);
  const per100 = words ? Math.round((total / words) * 1000) / 10 : 0;
  checks.filler = {
    status: total >= 3 && per100 > 1.5 ? 'warn' : 'pass', filler, hedging: hedge, per_100_words: per100,
    detail: total ? `${total} filler/hedging word(s): ${Object.keys({ ...filler, ...hedge }).join(', ')}` : 'no filler or hedging',
  };

  const improvements = improvementsFor(checks, q, lg);
  const fu = mode === 'ai-interviewer' || q.time_limit_sec ? followUp('neutral', lg) : adaptiveFollowUp(checks, lg);
  return { question_id: q.id ?? null, kind: q.kind ?? null, lang: lg, words, est_seconds: estSeconds, checks, improvements, follow_up: fu };
}

function adaptiveFollowUp(c, lg) {
  if (c.ownership.status !== 'pass') return followUp('part', lg);
  if (c.coverage.status === 'warn') {
    const term = c.coverage.items.find((i) => !i.covered)?.terms[0];
    if (term) return followUp('term', lg, { term });
  }
  if (!c.specificity.numbers.length) return followUp('measure', lg);
  if (c.star.missing.includes('result')) return followUp('result', lg);
  if (!c.specificity.tools.length) return followUp('how', lg);
  return null;
}

function improvementsFor(c, q, lg) {
  const out = [];
  const add = (s) => { if (out.length < 3) out.push(s); };
  if (c.truth.status === 'fail') {
    add(`Drop or check these: ${c.truth.errors.map((e) => e.replace(/^answer: /, '')).slice(0, 3).join('; ')}. If it is true, add it to your profile first (profile skill); an interviewer will ask for the detail.`);
  }
  if (c.consistency.status === 'fail') add(`Match your CV line: ${c.consistency.conflicts.slice(0, 2).join('; ')}. Interviewers compare the story with the resume.`);
  if (c.coverage.status === 'warn') {
    const miss = c.coverage.items.filter((i) => !i.covered);
    add(`Name the requirement: say ${miss.map((i) => `"${i.terms[0] ?? i.text}"`).slice(0, 2).join(' and ')} where it really applies, so the link to "${miss[0].text}" is explicit.`);
  }
  if (c.consistency.status === 'warn' && c.consistency.cv_numbers_not_said?.length) {
    add(`Use the number your CV already gives (${c.consistency.cv_numbers_not_said.join(', ')}): "${q.bullet.text}".`);
  }
  if (c.ownership.status === 'warn') add('Say what you did: swap "we" for "I" where it was your work, and give the team credit once, briefly.');
  if (c.star.status === 'warn') {
    const tip = { situation: 'one sentence of context (where, when, what was at stake)', task: 'what you were asked to achieve', action: 'the steps you took, in the first person', result: 'how it ended: a number, a change, or what you learned' };
    add(`Complete the story: add ${c.star.missing.map((k) => tip[k]).join('; ')}.`);
  }
  if (c.specificity.status === 'warn') add(c.specificity.numbers.length ? 'Name the tools or methods you actually used (from your profile).' : 'Give one concrete number from your profile (size, time, count, %). If you have none, say how you knew it worked.');
  if (c.length.status === 'warn') add(c.length.words < LENGTH_BAND.min ? `Say more: about ${LENGTH_BAND.min}–${LENGTH_BAND.max} words (1–2 minutes) lets you cover situation, action and result.` : `Shorten to under ${c.length.time_limit_sec ? `${c.length.time_limit_sec} seconds` : `${LENGTH_BAND.max} words`}: keep one example and the result.`);
  if (c.filler.status === 'warn') add(`Cut the softeners (${Object.keys({ ...c.filler.filler, ...c.filler.hedging }).slice(0, 4).join(', ')}): state what you did plainly.`);
  return out;
}

// ---------------------------------------------------------------------------------------
// Sessions: APP/practice/<YYYY-MM-DD>-<n>.json

export const practiceDir = (app) => path.join(app, 'practice');

export function listSessions(app) {
  const d = practiceDir(app);
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter((f) => /^\d{4}-\d{2}-\d{2}-\d+\.json$/.test(f))
    .map((f) => ({ id: f.replace(/\.json$/, ''), path: path.join(d, f) }))
    .sort((a, b) => {
      const [da, na] = [a.id.slice(0, 10), Number(a.id.slice(11))];
      const [db, nb] = [b.id.slice(0, 10), Number(b.id.slice(11))];
      return da.localeCompare(db) || na - nb;
    })
    .map((s) => ({ ...s, data: readJsonIf(s.path) }));
}

export function readSession(app, id) {
  const sid = String(id ?? '').replace(/\.json$/, '');
  if (!/^\d{4}-\d{2}-\d{2}-\d+$/.test(sid)) throw new UserError(`practice session ids look like 2026-12-21-1, not "${sid}" (dossier practice list APP)`);
  const p = path.join(practiceDir(app), `${sid}.json`);
  const data = readJsonIf(p);
  if (!data) throw new UserError(`no practice session ${id} (dossier practice list APP)`);
  return { path: p, data };
}

/** Write a new session file and return it. */
export function startSession(app, { questions, mode, lang, date = today() }) {
  const taken = listSessions(app).filter((s) => s.id.startsWith(date)).map((s) => Number(s.id.slice(11)));
  const id = `${date}-${(taken.length ? Math.max(...taken) : 0) + 1}`;
  const session = {
    version: 1, id, app: path.basename(app), mode, lang, created_at: date,
    time_limit_sec: mode === 'ai-interviewer' ? AI_TIME_LIMIT_SEC : null,
    questions, answers: [],
  };
  const p = path.join(practiceDir(app), `${id}.json`);
  writeJson(p, session);
  return { path: p, session };
}

/** Append one answer + its score to a session (several attempts per question are kept). */
export function logAnswer(app, sessionId, { question_id, answer, score, at = today() }) {
  const { path: p, data } = readSession(app, sessionId);
  if (!data.questions?.some((q) => q.id === question_id)) throw new UserError(`question ${question_id} is not in session ${sessionId}`);
  const attempt = (data.answers ?? []).filter((a) => a.question_id === question_id).length + 1;
  data.answers = [...(data.answers ?? []), { question_id, attempt, at, answer, score }];
  writeJson(p, data);
  return { path: p, attempt, answers: data.answers.length };
}

/** Must-have ids whose latest practised answer still left coverage or specificity short. */
export function weakFromHistory(sessions) {
  const latest = new Map();
  for (const s of sessions ?? []) {
    const qs = new Map((s.data?.questions ?? []).map((q) => [q.id, q]));
    for (const a of s.data?.answers ?? []) {
      const q = qs.get(a.question_id);
      for (const id of q?.must_haves ?? []) latest.set(id, a.score?.checks ?? {});
    }
  }
  return [...latest].filter(([, c]) => c.coverage?.status === 'warn' || c.specificity?.status === 'warn' || c.truth?.status === 'fail').map(([id]) => id);
}

const CHECKS = ['star', 'ownership', 'specificity', 'truth', 'coverage', 'consistency', 'length', 'filler'];

/**
 * Trends across sessions: per-check pass share per session, per must-have attempts and
 * whether it stays weak, and which story to strengthen. Inputs: job.json, the story bank.
 */
export function practiceSummary(app, { job = null, stories = null, lang = 'en' } = {}) {
  const sessions = listSessions(app);
  const perSession = sessions.map((s) => {
    const answers = s.data?.answers ?? [];
    const pass = {};
    for (const k of CHECKS) {
      const rel = answers.filter((a) => a.score?.checks?.[k] && a.score.checks[k].status !== 'n/a');
      pass[k] = rel.length ? { pass: rel.filter((a) => a.score.checks[k].status === 'pass').length, of: rel.length } : null;
    }
    return { id: s.id, mode: s.data?.mode ?? null, questions: s.data?.questions?.length ?? 0, answered: answers.length, pass };
  });
  const musts = job?.must_haves ?? [];
  const byMust = new Map(musts.map((m) => [m.id, { id: m.id, text: m.text, attempts: [] }]));
  for (const s of sessions) {
    const qs = new Map((s.data?.questions ?? []).map((q) => [q.id, q]));
    for (const a of s.data?.answers ?? []) {
      for (const id of qs.get(a.question_id)?.must_haves ?? []) {
        const c = a.score?.checks ?? {};
        byMust.get(id)?.attempts.push({ session: s.id, question_id: a.question_id, coverage: c.coverage?.status ?? null, specificity: c.specificity?.status ?? null, truth: c.truth?.status ?? null, star: c.star?.status ?? null });
      }
    }
  }
  const mustHaves = [...byMust.values()].map((m) => {
    const last = m.attempts.at(-1);
    const weak = !last || last.coverage === 'warn' || last.specificity === 'warn' || last.truth === 'fail';
    const why = !last ? 'not practised yet' : [last.coverage === 'warn' && 'requirement not named', last.specificity === 'warn' && 'nothing concrete', last.truth === 'fail' && 'unsupported claim'].filter(Boolean).join(', ') || null;
    return { ...m, practised: m.attempts.length, weak, why, trend: m.attempts.map((x) => (x.coverage === 'pass' && x.specificity === 'pass' && x.truth !== 'fail' ? 'ok' : 'weak')) };
  });
  // Which story to strengthen: the one that covers the weakest practised must-have.
  const bank = (stories?.stories ?? []).filter((s) => s?.id && s.status !== 'retired');
  const suggestions = [];
  for (const m of mustHaves.filter((x) => x.weak).sort((a, b) => Number(b.practised > 0) - Number(a.practised > 0)).slice(0, 3)) {
    const mh = musts.find((x) => x.id === m.id);
    const story = bank.find((s) => touches([s.title, ...['situation', 'task', 'action', 'result'].map((k) => loc(s[k], s.lang ?? 'en')), ...(s.themes ?? [])].join('\n'), mh, lang));
    if (!m.practised) {
      suggestions.push({ must_have: m.id, story: null, text: `Not practised yet: ${m.id} (${m.text}). Start a session; questions on it come first.` });
      continue;
    }
    suggestions.push(story
      ? { must_have: m.id, story: story.id, text: `Strengthen story "${story.id}" for ${m.id} (${m.text}): ${m.why ?? 'practise it'}. Add your own part and a number from the entries it references.` }
      : { must_have: m.id, story: null, text: `No story covers ${m.id} (${m.text}). Ask interview-coach for a draft story from the entry that best shows it; if nothing does, prepare an honest gap answer.` });
  }
  return { app, sessions: perSession, must_haves: mustHaves, suggestions };
}

export function summaryText(r) {
  const lines = [`${path.basename(r.app)}: ${r.sessions.length} practice session(s)`];
  for (const s of r.sessions) {
    const parts = CHECKS.filter((k) => s.pass[k]).map((k) => `${k} ${s.pass[k].pass}/${s.pass[k].of}`);
    lines.push(`  ${s.id} (${s.mode ?? '?'}, ${s.answered}/${s.questions} answered)${parts.length ? `  ${parts.join(' · ')}` : ''}`);
  }
  if (r.must_haves.length) {
    lines.push('', 'must-haves:');
    for (const m of r.must_haves) lines.push(`  ${m.weak ? '!' : '✓'} ${m.id} ${m.text}${m.practised ? `  [${m.trend.join(' → ')}]` : ''}${m.weak && m.why ? `  (${m.why})` : ''}`);
  }
  if (r.suggestions.length) lines.push('', 'next:', ...r.suggestions.map((s) => `  - ${s.text}`));
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------
// Round debriefs: APP/debriefs/round-<N>.json + round-<N>.md

export const debriefDir = (app) => path.join(app, 'debriefs');
const LIST_KEYS = ['interviewers', 'questions', 'went_well', 'went_badly', 'promises', 'story_ideas'];

// Headings a pasted notes.md may use for each list (EN/DE/FR/IT, loose).
const HEADINGS = [
  ['interviewers', /interviewer|panel|who|gesprächspartner|interlocuteur|intervistator/i],
  ['questions', /question|asked|fragen|gefragt|domand/i],
  ['went_well', /went well|good|strength|gut gelaufen|positiv|bien passé|points forts|andato bene/i],
  ['went_badly', /went badly|bad|weak|improve|didn.t go|schlecht|verbessern|mal passé|à améliorer|andato male|migliorare/i],
  ['promises', /promise|follow.?up|to send|todo|to do|versprochen|nachreichen|promis|à envoyer|promesso|da inviare/i],
  ['story_ideas', /story|stories|geschichte|histoire|storia/i],
];

/** Pull list sections out of free-form notes ("## Questions" + "- …" lines). */
export function parseDebriefNotes(md) {
  const out = Object.fromEntries(LIST_KEYS.map((k) => [k, []]));
  const rest = [];
  let cur = null;
  for (const line of String(md ?? '').split('\n')) {
    const h = line.match(/^\s*(?:#{1,6}\s*|\*\*)(.+?)(?:\*\*)?:?\s*$/);
    if (h && !/^\s*[-*+]\s/.test(line)) {
      cur = HEADINGS.find(([, re]) => re.test(h[1]))?.[0] ?? null;
      if (!cur) rest.push(line);
      continue;
    }
    const item = line.match(/^\s*[-*+]\s+(?:\[[ xX]\]\s*)?(.+)$/) ?? line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (cur && item) out[cur].push(item[1].trim());
    else if (!cur || line.trim()) rest.push(line);
  }
  // Lines that went into no list (free prose, unknown headings): kept as notes.
  Object.defineProperty(out, 'rest', { value: rest.join('\n').trim(), enumerable: false });
  return out;
}

const asList = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map((x) => (typeof x === 'string' ? x.trim() : x)).filter(Boolean);

function normPromise(p) {
  if (p && typeof p === 'object') return { text: String(p.text ?? '').trim(), done: Boolean(p.done), ...(p.due ? { due: p.due } : {}) };
  return { text: String(p).trim(), done: false };
}

function normInterviewer(x) {
  if (x && typeof x === 'object') return { name: String(x.name ?? '').trim(), ...(x.role ? { role: String(x.role).trim() } : {}) };
  const m = String(x).match(/^(.+?)\s*[(,–-]\s*([^)]+?)\)?$/);
  return m ? { name: m[1].trim(), role: m[2].trim() } : { name: String(x).trim() };
}

/**
 * Add or update the debrief of round N. Lists are merged with what is already stored
 * (no duplicates); notes replace earlier notes only when given. Returns {json, md, debrief}.
 */
export function addDebrief(app, { round, on = null, format = null, notes = null, company = null, role = null, at = today(), ...lists } = {}) {
  const n = Number(round);
  if (!Number.isInteger(n) || n < 1) throw new UserError('--round must be a whole number ≥ 1');
  if (on && !/^\d{4}-\d{2}-\d{2}$/.test(String(on))) throw new UserError('--on must be YYYY-MM-DD');
  const jp = path.join(debriefDir(app), `round-${n}.json`);
  const prev = readJsonIf(jp) ?? { version: 1, round: n, created_at: at };
  const parsed = notes ? parseDebriefNotes(notes) : {};
  const merged = {};
  for (const k of LIST_KEYS) {
    const items = [...asList(prev[k]), ...asList(parsed[k]), ...asList(lists[k])];
    const norm1 = k === 'promises' ? items.map(normPromise) : k === 'interviewers' ? items.map(normInterviewer) : items.map(String);
    const seen = new Map();
    for (const it of norm1) {
      const key = (typeof it === 'string' ? it : it.text ?? it.name ?? '').toLowerCase();
      if (!key) continue;
      // A promise marked done stays done.
      if (seen.has(key) && k === 'promises') seen.get(key).done ||= it.done;
      else if (!seen.has(key)) seen.set(key, it);
    }
    merged[k] = [...seen.values()];
  }
  const d = {
    ...prev, version: 1, round: n, on: on ?? prev.on ?? null, format: format ?? prev.format ?? null,
    company: company ?? prev.company ?? null, role: role ?? prev.role ?? null,
    ...merged, notes: notes ?? prev.notes ?? null, updated_at: at,
  };
  writeJson(jp, d);
  const mdPath = path.join(debriefDir(app), `round-${n}.md`);
  fs.writeFileSync(mdPath, debriefMarkdown(d));
  return { json: jp, md: mdPath, debrief: d };
}

/** Mark a promise done by its 1-based number or a piece of its text. */
export function markPromiseDone(app, round, ref, { at = today() } = {}) {
  const jp = path.join(debriefDir(app), `round-${Number(round)}.json`);
  const d = readJsonIf(jp);
  if (!d) throw new UserError(`no debrief for round ${round}`);
  const list = d.promises ?? [];
  const i = /^\d+$/.test(String(ref)) ? Number(ref) - 1 : list.findIndex((p) => p.text.toLowerCase().includes(String(ref).toLowerCase()));
  if (!list[i]) throw new UserError(`no promise "${ref}" in round ${round}`);
  list[i].done = true;
  list[i].done_at = at;
  d.updated_at = at;
  writeJson(jp, d);
  fs.writeFileSync(path.join(debriefDir(app), `round-${d.round}.md`), debriefMarkdown(d));
  return d;
}

export function debriefMarkdown(d) {
  const sec = (title, items, fmt = (x) => `- ${x}`) => (items?.length ? [`## ${title}`, ...items.map(fmt), ''] : []);
  return [
    `# Round ${d.round} debrief${d.company ? `: ${d.company}${d.role ? `, ${d.role}` : ''}` : ''}`, '',
    ...(d.on ? [`Date: ${d.on}`] : []), ...(d.format ? [`Format: ${d.format}`] : []),
    ...(d.interviewers?.length ? [`Interviewers: ${d.interviewers.map((i) => (i.role ? `${i.name} (${i.role})` : i.name)).join(', ')}`] : []), '',
    ...sec('Questions asked', d.questions),
    ...sec('Went well', d.went_well),
    ...sec('Went badly', d.went_badly),
    ...sec('Promised', d.promises, (p) => `- [${p.done ? 'x' : ' '}] ${p.text}`),
    ...sec('Story ideas (drafts for the story bank)', d.story_ideas),
    ...(d.notes && parseDebriefNotes(d.notes).rest ? ['## Notes', '', parseDebriefNotes(d.notes).rest, ''] : []),
  ].join('\n').replace(/\n{3,}/g, '\n\n');
}

export function listDebriefs(app) {
  const d = debriefDir(app);
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).map((f) => f.match(/^round-(\d+)\.json$/)).filter(Boolean)
    .map((m) => ({ round: Number(m[1]), path: path.join(d, m[0]), data: readJsonIf(path.join(d, m[0])) }))
    .filter((x) => x.data).sort((a, b) => a.round - b.round);
}

/**
 * The most recent debrief of an application (highest round), or null. For thank-you and
 * follow-up drafts: who the user met, what was discussed, and what they promised to send.
 * @param {string} appDir absolute application folder
 * @returns {null | {round:number, on:string|null, format:string|null, interviewers:{name:string, role?:string}[],
 *   questions:string[], went_well:string[], went_badly:string[], promises:{text:string, done:boolean}[],
 *   open_promises:string[], story_ideas:string[], notes:string|null, updated_at:string, json:string, md:string}}
 */
export function latestDebrief(appDir) {
  const last = listDebriefs(appDir).at(-1);
  if (!last) return null;
  const d = last.data;
  return {
    round: d.round, on: d.on ?? null, format: d.format ?? null,
    interviewers: d.interviewers ?? [], questions: d.questions ?? [], went_well: d.went_well ?? [], went_badly: d.went_badly ?? [],
    promises: d.promises ?? [], open_promises: (d.promises ?? []).filter((p) => !p.done).map((p) => p.text),
    story_ideas: d.story_ideas ?? [], notes: d.notes ?? null, updated_at: d.updated_at ?? null,
    json: last.path, md: last.path.replace(/\.json$/, '.md'),
  };
}

/** Extra profile-side sources for the truth check: stored knockout answers + gap answers + personal. */
export function truthSources({ prefs = {}, answers = {}, profile = {} } = {}) {
  return [
    ...(answers.gap_answers ?? []).filter((g) => g.has).map((g) => g.text),
    JSON.stringify(prefs.knockout ?? {}),
    JSON.stringify(profile.personal ?? {}),
  ];
}

