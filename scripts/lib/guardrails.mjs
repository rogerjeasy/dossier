// Truth guardrails: deterministic checks that the tailored content stays within
// The user's real, confirmed experience. Strict per-entry scope (design §6.8 item 7).
import { allVariants, loc, variants } from './util.mjs';
import { indexProfile, entryCorpus, knownSkills, textOf, usable, titleWithTeam } from './profile.mjs';
import { norm, hasTerm, builtinTech, termsOf } from './keywords.mjs';

// Digits glued to a letter ("v2", "S3", "B2") are names/versions, not metrics.
const NUM_RE = /(?<![A-Za-z])\d+(?:[.,]\d+)?\s*%?|\b(?:two|three|four|five|six|seven|eight|nine|ten)\b/gi;

export function numbersIn(text) {
  return [...String(text).matchAll(NUM_RE)].map((m) => m[0].replace(/\s+/g, '').replace(',', '.').toLowerCase());
}

const wordCount = (s) => String(s).trim().split(/\s+/).filter(Boolean).length;

function stripMarkup(s) {
  return String(s ?? '').replace(/\*\*/g, '');
}

/** Gap answers the user gave for this application, grouped by entry ref ("*" = not tied to an entry). */
function gapAnswersByRef(answers) {
  const by = new Map();
  for (const g of answers?.gap_answers ?? []) {
    if (!g.has) continue;
    const key = g.entry_ref ?? '*';
    by.set(key, [...(by.get(key) ?? []), g]);
  }
  return by;
}

/**
 * Check selection against profile. Returns {errors[], warnings[], rewrites[]}.
 * rewrites lists every bullet whose final text differs from all stored variants (for the report).
 */
export function checkSelection({ selection, profile, job, answers }) {
  const errors = [];
  const warnings = [];
  const rewrites = [];
  const lang = selection.lang ?? 'en';
  const idx = indexProfile(profile);
  const gaps = gapAnswersByRef(answers);

  // Technology vocabulary: built-in + profile + whatever the job asks for.
  const jobTerms = [
    ...(job?.must_haves ?? []).flatMap((r) => termsOf(r, lang)),
    ...(job?.nice_to_haves ?? []).flatMap((r) => termsOf(r, lang)),
    ...(job?.key_terms ?? []).map((k) => loc(k, lang)),
  ];
  const vocab = [...new Set([...builtinTech(), ...knownSkills(profile), ...jobTerms])].filter((t) => t && t.length > 1);
  const profileRaw = entryCorpusAll(profile, answers);
  const profileNorm = norm(profileRaw);

  for (const sec of selection.sections ?? []) {
    if (sec.key === 'skills') {
      checkSkills(sec, profile, answers, errors);
      continue;
    }
    for (const sel of sec.entries ?? []) {
      const hit = idx.get(sel.ref);
      const where = sel.ref;
      if (!hit) { errors.push(`${where}: unknown profile entry`); continue; }
      const { entry } = hit;
      if (!usable(entry, { ref: where, answers })) {
        errors.push(`${where}: entry is ${entry.use === 'never' ? 'marked use: never (allow it for this application with answers.json allow_entries)' : 'not confirmed'} in the profile`);
      }

      const entryGaps = gaps.get(where) ?? [];
      const rawCorpus = `${entryCorpus(entry)}\n${entryGaps.map((g) => g.text).join('\n')}`;
      const corpus = norm(rawCorpus);

      // Title must be a stored variant (any language); otherwise flag for the user.
      if (sel.title) {
        const stored = allVariants(entry.titles ?? entry.title ?? entry.degree ?? []);
        const inLang = variants(entry.titles ?? entry.title ?? entry.degree, lang);
        // A stored title with the entry's team appended ("Title, Team" or run together) is the same title.
        const team = loc(entry.team, lang);
        const bareChosen = team ? titleWithTeam(sel.title, team) : sel.title;
        const matches = (t) => norm(t) === norm(sel.title) || (team && norm(titleWithTeam(t, team)) === norm(bareChosen));
        if (!stored.some(matches)) {
          const msg = `${where}: reframed title "${sel.title}" is not a stored title variant`;
          if (inLang.length && (entry.titles?.[lang] || entry.title?.[lang] || entry.degree?.[lang])) errors.push(msg);
          else warnings.push(`${msg} (new translation; confirm in report)`);
        }
      }

      for (const b of sel.bullets ?? []) {
        const text = stripMarkup(b.text);
        const tag = `${where} bullet "${text.slice(0, 50)}…"`;
        let sources = [];
        if (String(b.from).startsWith('gap:')) {
          const g = entryGaps.find((x) => `gap:${x.id}` === b.from);
          if (!g) { errors.push(`${tag}: gap answer ${b.from} not found for this entry`); continue; }
          sources = [g.text];
        } else {
          const src = idx.bullet(where, b.from);
          if (!src) { errors.push(`${tag}: source bullet "${b.from}" not in this entry`); continue; }
          sources = allVariants(textOf(src));
        }

        const tn = norm(text);
        // The user's own words (typed in the preview or the terminal): trusted as their statement, so the
        // tech/number/length checks don't apply. Placeholders (lint) and private names (checks) still block.
        const edit = answers?.user_edits?.[`${where}.${b.from}`];
        if (edit != null && norm(stripMarkup(edit)) === tn) continue;
        // Technologies: anything named must exist in this entry's own evidence.

        for (const term of vocab) {
          if (hasTerm(tn, term) && !hasTerm(corpus, term, { stem: true })) {
            errors.push(`${tag}: mentions "${term}", which is not in ${where}'s own profile text`);
          }
        }
        // Numbers: every number must appear in the entry's evidence.
        const corpusNums = new Set(numbersIn(rawCorpus));
        for (const n of numbersIn(text)) {
          if (!corpusNums.has(n)) errors.push(`${tag}: number "${n}" is not in ${where}'s profile text`);
        }
        // Dropped metrics: numbers present in every stored variant of the source.
        const srcNumSets = sources.map((s) => new Set(numbersIn(s)));
        // Calendar years (event names like "Zentral Hack 2026") are not metrics a bullet must keep.
        const required = srcNumSets.length
          ? [...srcNumSets[0]].filter((n) => srcNumSets.every((set) => set.has(n)) && !/^(19|20)\d\d$/.test(n))
          : [];
        const outNums = new Set(numbersIn(text));
        for (const n of required) if (!outNums.has(n)) warnings.push(`${tag}: dropped metric "${n}" from the source bullet`);
        // Length growth.
        const maxSrc = Math.max(...sources.map(wordCount), 1);
        if (wordCount(text) > Math.ceil(maxSrc * 1.5) + 2) {
          errors.push(`${tag}: ${wordCount(text)} words vs ${maxSrc} in the longest source variant (>+50%)`);
        }
        if (!sources.some((s) => norm(s) === tn)) rewrites.push({ ref: where, from: b.from, before: sources[0], after: text });
      }
    }
  }

  // Summary / headline: free text, but every technology and number must exist somewhere in the profile.
  for (const [k, v] of [['summary', selection.summary], ['headline', selection.header?.headline]]) {
    if (!v) continue;
    const tn = norm(stripMarkup(v));
    for (const term of vocab) {
      if (hasTerm(tn, term) && !hasTerm(profileNorm, term, { stem: true })) errors.push(`${k}: mentions "${term}", which is nowhere in the profile`);
    }
    const nums = new Set(numbersIn(profileRaw));
    for (const n of numbersIn(v)) if (!nums.has(n)) errors.push(`${k}: number "${n}" is not supported by the profile`);
    if (/\b\d+\+?\s*(years?|ans|jahre)\b/i.test(v)) warnings.push(`${k}: states years of experience — verify it against the dates`);
  }
  return { errors, warnings, rewrites };
}

function entryCorpusAll(profile, answers) {
  return [profile.skills, ...['experience', 'education', 'projects', 'hackathons', 'opensource', 'awards', 'teaching', 'supervision']
    .flatMap((s) => (profile[s] ?? []).filter((e) => usable(e, { ref: `${s}:${e.id}`, answers })))]
    .map((e) => entryCorpus(e ?? {})).join('\n');
}

function checkSkills(sec, profile, answers, errors) {
  const known = norm([...knownSkills(profile), ...(answers?.gap_answers ?? []).filter((g) => g.has && g.skill).map((g) => g.skill)].join(' | '));
  for (const row of sec.rows ?? []) {
    for (const item of row.items ?? []) {
      if (!hasTerm(known, item)) errors.push(`skills: "${item}" is not a skill in the profile`);
    }
  }
}
