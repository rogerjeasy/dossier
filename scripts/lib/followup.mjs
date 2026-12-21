// Follow-through: what each application needs next (follow-up, thank-you, decide, close) and
// when, from its status.json — and a reader for employer emails that turns one into a
// *proposed* stage change. Pure functions; ledger.mjs does the file work. Nothing is ever sent.

/** Cadence defaults; preferences.yaml `followups:` overrides any of them. */
export const CADENCE = {
  first_after: 7,       // days after applying before the first follow-up
  then_every: 7,        // days between follow-ups / after an interview
  max: 2,               // follow-ups before suggesting "probably closed"
  close_after: 30,      // days of silence after applying → "mark ghosted?"
  thank_you_within: 2,  // days after an interview a thank-you note still makes sense
  referral_wait: 5,     // days to wait on a referral ask before applying anyway
  reminders: true,      // session-start digest on/off
};

export const SENT_KINDS = ['referral-ask', 'follow-up', 'thank-you', 'withdrawal', 'data-request', 'other'];

/** Days a company has to answer a data-access request (GDPR: one month; FADP: 30 days). */
export const DATA_REQUEST_DAYS = 30;

export function cadenceFrom(prefs) {
  const f = prefs?.followups ?? {};
  const c = { ...CADENCE };
  for (const k of Object.keys(CADENCE)) {
    if (k === 'reminders') { if (f.reminders === false || f.reminders === 'off') c.reminders = false; continue; }
    const n = Number(f[k]);
    if (Number.isFinite(n) && n >= 0) c[k] = Math.round(n);
  }
  return c;
}

const dayNum = (iso) => {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000;
};
export const addDays = (iso, n) => new Date((dayNum(iso) + n) * 86_400_000).toISOString().slice(0, 10);
const days = (from, to) => Math.round(dayNum(to) - dayNum(from));
const maxDate = (...xs) => xs.filter(Boolean).sort().at(-1) ?? null;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/**
 * The next follow-through step for one application, or null.
 * `a`: {stage, applied_at, deadline, finalized, interview_pack, ready_at}; `s`: status.json.
 * → {kind, due, label, draft?} — kind: deadline|apply|referral-nudge|follow-up|thank-you|prep|decide|close
 */
export function nextStep(a, s, now, cfg = CADENCE) {
  const sent = [...(s?.sent ?? [])].sort((x, y) => String(x.at).localeCompare(String(y.at)));
  const history = s?.history ?? [];
  const snoozed = s?.snooze_until && s.snooze_until > now;
  const entry = [...history].reverse().find((h) => h.stage === a.stage) ?? null;
  const after = (kind, d) => sent.filter((x) => (!kind || x.kind === kind) && x.at >= d);

  switch (a.stage) {
    case 'drafted': {
      if (a.deadline && /^\d{4}-\d{2}-\d{2}$/.test(a.deadline)) {
        const left = days(now, a.deadline);
        if (left >= 0 && left <= 3) return { kind: 'deadline', due: addDays(a.deadline, -3) < now ? now : addDays(a.deadline, -3), label: left ? `apply by ${a.deadline} (${left} d left)` : `apply today — deadline ${a.deadline}` };
      }
      if (snoozed) return null;
      const ask = after('referral-ask', '0000').at(-1);
      if (ask) {
        return { kind: 'referral-nudge', due: addDays(ask.at, cfg.referral_wait), draft: 'follow-up',
          label: `referral ask${ask.to ? ` to ${ask.to}` : ''} sent ${days(ask.at, now)} d ago — apply anyway, or one friendly nudge?` };
      }
      if (a.finalized && a.ready_at) return { kind: 'apply', due: addDays(a.ready_at, 3), label: `CV ready ${days(a.ready_at, now)} d — did you apply?` };
      return null;
    }
    case 'applied': {
      if (snoozed || !a.applied_at) return null;
      const ap = a.applied_at;
      const fus = after('follow-up', ap);
      const last = fus.at(-1)?.at ?? null;
      if (fus.length >= cfg.max) {
        return { kind: 'close', due: maxDate(addDays(ap, cfg.close_after), addDays(last, 10)),
          label: `no reply after ${plural(fus.length, 'follow-up')} (applied ${days(ap, now)} d ago) — mark ghosted?` };
      }
      if (!fus.length && days(ap, now) >= cfg.close_after) {
        return { kind: 'close', due: addDays(ap, cfg.close_after), draft: 'follow-up', label: `no reply in ${days(ap, now)} d — mark ghosted, or one last follow-up?` };
      }
      const due = last ? addDays(last, cfg.then_every) : addDays(ap, cfg.first_after);
      return { kind: 'follow-up', due, draft: 'follow-up',
        label: last ? `followed up ${days(last, now)} d ago, no reply — follow-up ${fus.length + 1} of ${cfg.max}?` : `applied ${days(ap, now)} d ago — follow-up 1 of ${cfg.max}?` };
    }
    case 'screen':
    case 'interview': {
      const what = a.stage === 'screen' ? 'screening call' : 'interview';
      const on = entry?.on ?? null;
      if (on && on > now) {
        return { kind: 'prep', due: addDays(on, -2) < now ? now : addDays(on, -2),
          label: `${what} on ${on} (in ${days(now, on)} d)${a.interview_pack ? ' — interview pack ready' : ' — make the interview pack?'}` };
      }
      if (snoozed) return null;
      const ref = on ?? entry?.at ?? now;
      if (on && !after('thank-you', on).length && days(on, now) <= cfg.thank_you_within) {
        return { kind: 'thank-you', due: on, draft: 'thank-you', label: `thank-you note for the ${what} on ${on}?` };
      }
      const touched = maxDate(ref, after(null, ref).at(-1)?.at);
      const wait = on ? cfg.then_every : cfg.then_every + 3;
      return { kind: 'follow-up', due: addDays(touched, wait), draft: 'follow-up',
        label: `${what} ${on ? `on ${on}` : `stage since ${ref}`}, no news for ${days(touched, now)} d — follow up?` };
    }
    case 'offer': {
      const dl = a.offer_deadline && /^\d{4}-\d{2}-\d{2}$/.test(a.offer_deadline) ? a.offer_deadline : null;
      if (dl) return { kind: 'decide', due: addDays(dl, -3) < now ? now : addDays(dl, -3), label: dl < now ? `offer deadline ${dl} has passed — ask for more time if you still need it` : `decide on the offer by ${dl} (${days(now, dl)} d left)` };
      return { kind: 'decide', due: entry?.at ?? now, label: `offer ${days(entry?.at ?? now, now)} d ago — decide, negotiate or ask for time` };
    }
    default: {
      // Closed: only a pending data-access request still has a clock.
      const dr = after('data-request', '0000').at(-1);
      if (!dr || (s?.data_request?.answered_at && s.data_request.answered_at >= dr.at)) return null;
      const due = addDays(dr.at, DATA_REQUEST_DAYS);
      return { kind: 'data-request', due,
        label: due <= now ? `data request sent ${days(dr.at, now)} d ago, no answer — the deadline passed (${due}); a reminder, then the regulator` : `data request sent ${days(dr.at, now)} d ago — answer due by ${due}` };
    }
  }
}

// ------------------------------------------------------------------ employer emails

// Phrases per outcome in en/fr/de/it. Order of precedence: rejection > offer > interview > screen > ack.
const SIGNALS = {
  rejection: [
    /\bunfortunately\b/i, /\bregret to inform\b/i, /\b(not|won't|will not) (be )?(moving|move) forward\b/i, /\bdecided (to )?(proceed|move forward|go ahead) with (other|another)/i,
    /\bposition has (now )?been filled\b/i, /\bnot (been )?selected\b/i, /\bother candidates? whose\b/i, /\b(unable|not able) to offer you\b/i,
    /\bleider\b/i, /\babsage\b/i, /\bnicht (weiter )?berücksichtigen\b/i, /\b(für|mit) (eine[nm]? )?andere[nm]? (kandidat|bewerb)/i, /\bentschieden,? .{0,40}nicht\b/i,
    /\bmalheureusement\b/i, /\bne (pas )?(pouvons|pourrons) (pas )?donner suite\b/i, /\bpas (pu )?(être )?retenue?\b/i, /\bautres? candidat/i, /\bdonner une suite favorable\b/i,
    /\bpurtroppo\b/i, /\bnon (è stata|sei stato|sei stata) selezionat/i, /\baltri candidati\b/i, /\bnon (potremo|possiamo) proseguire\b/i,
  ],
  offer: [
    /\b(pleased|happy|delighted|excited) to (extend|make) (you )?(an |a formal )?offer\b/i, /\boffer letter\b/i, /\bjob offer\b/i, /\bemployment (contract|agreement)\b/i,
    /\b(vertrags|arbeits)angebot\b/i, /\barbeitsvertrag\b/i, /\bzusage\b/i,
    /\bproposition (d'embauche|de contrat)\b/i, /\bpromesse d'embauche\b/i, /\bcontrat de travail\b/i,
    /\bofferta di lavoro\b/i, /\bproposta di assunzione\b/i, /\bcontratto di lavoro\b/i,
  ],
  interview: [
    /\binterview\b/i, /\b(onsite|on-site|final) (round|interview)\b/i, /\btechnical (interview|assessment|round)\b/i, /\bmeet the team\b/i,
    /\bvorstellungsgespräch\b/i, /\b(persönliches|zweites|finales) gespräch\b/i,
    /\bentretien\b/i,
    /\bcolloquio\b/i,
  ],
  screen: [
    /\b(phone|recruiter|hr|intro(ductory)?|initial|first|short) (screen|call|chat|conversation)\b/i, /\bscreening call\b/i,
    /\b(telefon|video)(interview|gespräch)\b/i, /\berstgespräch\b/i, /\bkennenlerngespräch\b/i,
    /\b(premier|bref) échange\b/i, /\bentretien téléphonique\b/i, /\bappel (de découverte|rapide)\b/i,
    /\bcolloquio (conoscitivo|telefonico)\b/i, /\bprimo contatto\b/i, /\bchiamata conoscitiva\b/i,
  ],
  ack: [
    /\b(we have |we've )?received your application\b/i, /\bthank you for (your )?(applying|application|interest)\b/i, /\bapplication (has been )?received\b/i,
    /\beingangsbestätigung\b/i, /\b(ihre|deine) bewerbung (ist )?(bei uns )?eingegangen\b/i, /\bvielen dank für (ihre|deine) bewerbung\b/i,
    /\bbien reçu votre candidature\b/i, /\bnous avons (bien )?reçu votre candidature\b/i, /\bmerci (pour|de) votre candidature\b/i,
    /\babbiamo ricevuto la tua candidatura\b/i, /\bgrazie per (la tua|la sua|aver inviato la) candidatura\b/i,
  ],
};
const SCHEDULING = /\b(availability|available|time slots?|schedule|calendly|book a (time|slot)|termin|verfügbarkeit|disponibilit[éà]|créneau|fissare)\b/i;
const STAGE_OF = { rejection: 'rejected', offer: 'offer', interview: 'interview', screen: 'screen', ack: null };

/** Which outcome an employer email signals. → {kind, stage|null, phrases, scheduling} */
export function classifyEmail(text) {
  const t = String(text ?? '');
  const hits = {};
  for (const [k, list] of Object.entries(SIGNALS)) hits[k] = list.map((re) => t.match(re)?.[0]).filter(Boolean);
  // "Unfortunately we can't make Tuesday — could we move the interview?" is not a rejection:
  // a rejection needs its phrase without a scheduling request, or two rejection phrases.
  const scheduling = SCHEDULING.test(t);
  let kind = 'unknown';
  if (hits.rejection.length >= 2 || (hits.rejection.length && !scheduling && !hits.offer.length)) kind = 'rejection';
  else if (hits.offer.length) kind = 'offer';
  else if (hits.screen.length) kind = 'screen';
  else if (hits.interview.length && (scheduling || hits.interview.length > 1)) kind = 'interview';
  else if (hits.ack.length) kind = 'ack';
  else if (hits.interview.length) kind = 'interview';
  return { kind, stage: STAGE_OF[kind] ?? null, phrases: [...new Set(hits[kind] ?? [])].slice(0, 4), scheduling };
}

const ATS_HOSTS = /(greenhouse|lever|ashbyhq|workday|myworkday|smartrecruiters|recruitee|personio|successfactors|taleo|icims|jobvite|teamtailor|workable|bamboohr|join\.com|softgarden|onlyfy|prescreen|umantis|rexx)/i;
const STOP = new Set(['the', 'and', 'for', 'with', 'senior', 'junior', 'm/w/d', 'f/m/d', 'w/m/d', 'engineer', 'manager', 'intern', 'student', 'working']);

/**
 * Which tracked application an email is about. `apps`: [{app, company, role, stage}] (board apps).
 * Scores the sender's domain, the subject and the body against company and role names.
 * → [{app, company, role, stage, score, why}] best first (score ≥ 2 only)
 */
export function matchEmail(apps, { from = '', subject = '', text = '' } = {}, { normCompany }) {
  const domain = (String(from).match(/@([^>\s]+)/)?.[1] ?? '').toLowerCase();
  const label = domain.split('.').slice(-2, -1)[0] ?? '';
  const viaAts = ATS_HOSTS.test(domain);
  const low = (s) => normCompany(s);
  const subj = ` ${low(subject)} `;
  const body = ` ${low(String(text).slice(0, 4000))} `;
  const res = [];
  for (const a of apps) {
    const c = low(a.company);
    if (!c) continue;
    let score = 0;
    const why = [];
    const squash = c.replace(/ /g, '');
    if (label && !viaAts && (label === squash || squash.startsWith(label) || label.startsWith(squash))) { score += 3; why.push(`sender ${domain}`); }
    if (subj.includes(` ${c} `)) { score += 2; why.push('company in subject'); } else if (body.includes(` ${c} `)) { score += 1; why.push('company in text'); }
    const roleToks = low(a.role).split(' ').filter((t) => t.length >= 3 && !STOP.has(t));
    const roleHits = roleToks.filter((t) => subj.includes(` ${t} `) || body.includes(` ${t} `)).length;
    if (roleToks.length && roleHits / roleToks.length >= 0.5) { score += 1; why.push('role mentioned'); }
    if (score >= 2) res.push({ app: a.app, company: a.company, role: a.role, stage: a.stage, score, why });
  }
  const closed = new Set(['rejected', 'ghosted', 'withdrawn']);
  return res.sort((x, y) => y.score - x.score || Number(closed.has(x.stage)) - Number(closed.has(y.stage)));
}
