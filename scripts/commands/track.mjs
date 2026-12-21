// `dossier status | outcome | insights | spray-check | record-variant | interview …` —
// the outcome ledger and interview-pack helpers (design §8.1, §8.2).
import fs from 'node:fs';
import path from 'node:path';
import { UserError, workspaceDir, readJsonIf, readYaml, loc, allVariants, expandHome, today } from '../lib/util.mjs';
import { loadProfile, profilePaths, indexProfile, entryCorpus, textOf, loadPreferences } from '../lib/profile.mjs';
import { rulesFor } from '../lib/countries.mjs';
import { parseFlags, out, appDir } from '../lib/cli.mjs';
import {
  STAGES, ROUTES, readStatus, setStage, recordVariant, variantFromApp, board, boardText, insights, insightsText, sprayWarning,
  agenda, agendaText, addContact, removeContact, recordSent, snooze, listApps, appInfo, daysBetween,
} from '../lib/ledger.mjs';
import { checkAgainstProfile, LIMITS, normCompany } from '../lib/linkedin.mjs';
import { SENT_KINDS, classifyEmail, matchEmail, nextStep, cadenceFrom } from '../lib/followup.mjs';
import { loadConnections } from '../lib/warm.mjs';
import { latestDebrief } from '../lib/practice.mjs';

export const help = `  status [APP] [--text]          board of all applications by stage, with ages + follow-up hints
                                 (APP: that application's status.json)
  outcome APP <stage> [--route R] [--note "…"] [--at YYYY-MM-DD] [--on YYYY-MM-DD]
                                 record a stage: ${STAGES.join('|')}
                                 route: ${ROUTES.join('|')}; --on = date of the call/interview
  followups [--text] [--horizon N]
                                 what's due: follow-ups, thank-you notes, decisions, deadlines,
                                 "probably closed" — today and the next N (7) days
  followup-facts APP --kind follow-up|thank-you|withdrawal|referral-ask
                                 everything a follow-through draft may use (dates, contacts,
                                 what was sent before, proof points already on the CV)
  contact APP add --name N [--role R] [--email E] [--url U] [--source user|connection|posting]
  contact APP list | contact APP remove <id|name|email>
                                 the people on an application (recruiter, referrer, interviewer)
  sent APP --kind ${SENT_KINDS.join('|')} [--to NAME] [--file F] [--at D]
                                 record what the user sent (a copy of F is kept); restarts the clock
  snooze APP (--until D | --days N | --off)
                                 quiet an application's reminders (deadlines still show)
  inbox-match (--file F | --text T) [--from ADDR] [--subject S]
                                 which application an employer email is about and what stage it
                                 signals → a proposal for the user to confirm (never applied)
  insights [--text]              response / interview rates by route, coverage band, pages,
                                 letter, language (needs ≥ 5 applications with an outcome)
  spray-check --company C [--exclude APP]
                                 don't-spray warning for apply preflight → {warning|null}
  record-variant APP             store the finalized variant (cv sha, coverage band, pages,
                                 letter, lang) in status.json
  interview facts APP            everything the interview coach may cite: per bullet the
                                 profile sources, entry facts, must-haves, knockout answers
  interview check APP            truth-check interview.md + profile/stories.yaml`;

// `--text` takes no value, but parseFlags would swallow a following positional.
function flagsAndPos(args) {
  const { flags, pos } = parseFlags(args);
  for (const k of ['text', 'quiet']) if (typeof flags[k] === 'string') { pos.push(flags[k]); flags[k] = true; }
  return { flags, pos };
}

const storiesPath = (ws) => path.join(profilePaths(ws).dir, 'stories.yaml');

/** Knockout answers the user stored (preferences.yaml `knockout:`), per country where given. */
export function knockoutAnswers(prefs, country) {
  const k = prefs?.knockout ?? {};
  const pick = (v) => {
    if (v == null) return null;
    if (typeof v === 'object' && !Array.isArray(v) && (v.by_country || v.default !== undefined)) {
      return v.by_country?.[country] ?? v.default ?? null;
    }
    return v;
  };
  return Object.fromEntries(Object.entries(k).map(([key, v]) => [key, pick(v)]));
}

/** Facts pack for the interview coach — selection bullets with their stored sources, per entry. */
export function interviewFacts({ app, profile, prefs = {}, stories = null }) {
  const selection = readJsonIf(path.join(app, 'selection.json'));
  if (!selection) throw new UserError('selection.json missing — the interview pack needs a finished application');
  const job = readJsonIf(path.join(app, 'job.json')) ?? {};
  const answers = readJsonIf(path.join(app, 'answers.json')) ?? {};
  const idx = indexProfile(profile);
  const lang = selection.lang ?? 'en';
  const entries = [];
  for (const sec of selection.sections ?? []) {
    if (sec.key === 'skills') continue;
    for (const sel of sec.entries ?? []) {
      const hit = idx.get(sel.ref);
      if (!hit) continue;
      const e = hit.entry;
      const gaps = (answers.gap_answers ?? []).filter((g) => g.has && g.entry_ref === sel.ref);
      entries.push({
        ref: sel.ref,
        name: String(loc(e.org ?? e.name ?? e.project ?? e.institution ?? e.title ?? e.id, lang)),
        title: sel.title ?? allVariants(loc(e.titles ?? e.degree ?? e.title, lang))[0] ?? null,
        dates: { start: e.start ?? null, end: e.end ?? null, date: e.date ?? null },
        tech: e.tech ?? [],
        links: (e.links ?? []).map((l) => l.url),
        award: e.award ? loc(e.award, lang) : undefined,
        notes: e.notes ?? undefined,
        bullets: (sel.bullets ?? []).map((b) => {
          const gap = String(b.from).startsWith('gap:') ? gaps.find((g) => `gap:${g.id}` === b.from) : null;
          const src = gap ? null : idx.bullet(sel.ref, b.from);
          return { id: b.from, text: b.text, sources: gap ? [gap.text] : src ? allVariants(textOf(src)) : [] };
        }),
        other_bullets: (e.bullets ?? []).filter((b) => !(sel.bullets ?? []).some((x) => x.from === b.id))
          .map((b) => ({ id: b.id, text: allVariants(loc(textOf(b), lang))[0] ?? allVariants(textOf(b))[0] })),
        gap_answers: gaps.map((g) => ({ id: g.id, requirement: g.requirement, text: g.text })),
      });
    }
  }
  const country = selection.country ?? answers.country ?? job.location?.country;
  const rules = rulesFor(country, selection.region ?? answers.region);
  const per = profile.personal ?? {};
  const ko = knockoutAnswers(prefs, rules.code === 'default' ? country : rules.code);
  return {
    app, company: job.company ?? null, role: job.role ?? null, lang,
    country: { code: rules.code, name: rules.name, known: rules.known, notes: rules.notes ?? null },
    must_haves: (job.must_haves ?? []).map((m) => ({ id: m.id, text: m.text, check: m.check ?? 'keywords' })),
    nice_to_haves: (job.nice_to_haves ?? []).map((m) => ({ id: m.id, text: m.text })),
    responsibilities: job.responsibilities ?? [],
    application_notes: job.application_notes ?? null,
    headline: selection.header?.headline ?? null,
    summary: selection.summary ?? null,
    entries,
    skills: (selection.sections ?? []).filter((s) => s.key === 'skills').flatMap((s) => s.rows ?? []),
    languages: (profile.languages ?? []).map((l) => ({ name: loc(l.name, lang), level: l.level ?? null, native: Boolean(l.native) })),
    knockout: {
      permit: per.permit ?? null,
      work_authorization: per.work_authorization ? loc(per.work_authorization, lang) : null,
      nationality: per.nationality ? loc(per.nationality, lang) : null,
      location: [per.address?.city, loc(per.address?.country, lang)].filter(Boolean).join(', ') || null,
      ...ko,
      salary_rule: 'Salary: only the user\'s stored answer (preferences.yaml knockout.salary); never a figure from the posting, the web or a guess.',
      missing: ['notice_period', 'earliest_start', 'salary', 'relocation', 'remote'].filter((k) => ko[k] == null),
    },
    stories: (stories?.stories ?? []).map((s) => ({ id: s.id, title: s.title, refs: s.refs ?? [], themes: s.themes ?? [], status: s.status ?? 'draft' })),
    rules: 'Facts only from entries[].bullets[].sources, entries[] fields, gap answers and knockout values. Anything else is a question for the user.',
  };
}

/** Truth check of stories.yaml: ids, refs, and every number/tech inside the linked entries' text. */
export function checkStories(doc, profile) {
  const errors = [];
  const warnings = [];
  const idx = indexProfile(profile);
  const ids = new Set();
  for (const [i, s] of (doc?.stories ?? []).entries()) {
    const where = `stories[${i}]${s?.id ? ` (${s.id})` : ''}`;
    if (!s?.id || !/^[a-z0-9][a-z0-9-]*$/.test(s.id)) errors.push(`${where}: id missing or not kebab-case`);
    if (ids.has(s?.id)) errors.push(`${where}: duplicate id`);
    ids.add(s?.id);
    const refs = s?.refs ?? [];
    if (!refs.length) errors.push(`${where}: needs at least one entry ref`);
    const sources = [];
    for (const r of refs) {
      const [ref, bullet] = String(r).split('#');
      const hit = idx.get(ref);
      if (!hit) { errors.push(`${where}: unknown ref ${ref}`); continue; }
      if (bullet && !idx.bullet(ref, bullet)) errors.push(`${where}: bullet ${bullet} not in ${ref}`);
      sources.push(entryCorpus(hit.entry));
    }
    for (const k of ['situation', 'task', 'action', 'result']) if (!s?.[k]) warnings.push(`${where}: ${k} is empty`);
    const text = ['situation', 'task', 'action', 'result'].map((k) => loc(s?.[k], s?.lang ?? 'en')).join('\n');
    // Story facts must sit inside the entries it links (strict scope, like resume bullets).
    const scoped = checkAgainstProfile(text, { skills: { categories: [] } }, { sources: [...sources, ...(s?.sources ?? [])], where });
    errors.push(...scoped.errors);
  }
  return { errors, warnings, stories: ids.size };
}

export const commands = {
  status(args) {
    const { flags, pos } = flagsAndPos(args);
    if (pos[0]) {
      const dir = appDir(pos[0]);
      const s = readStatus(dir);
      return out(flags.text ? `${path.basename(dir)}: ${s.stage}${s.route ? ` via ${s.route}` : ''}\n${s.history.map((h) => `  ${h.at}  ${h.stage}${h.note ? ` — ${h.note}` : ''}`).join('\n')}` : { app: dir, ...s });
    }
    const ws = workspaceDir();
    const b = board(ws, { prefs: loadPreferences(ws), connections: loadConnections(ws)?.connections ?? null });
    out(flags.text ? boardText(b) : b);
  },

  outcome(args) {
    const { flags, pos } = flagsAndPos(args);
    const [app, stage] = pos;
    if (!app || !stage) throw new UserError(`usage: dossier outcome APP <${STAGES.join('|')}> [--route R] [--note "…"]`);
    const dir = appDir(app);
    const s = setStage(dir, stage, { route: flags.route, note: typeof flags.note === 'string' ? flags.note : undefined, at: flags.at, on: flags.on });
    const next = {
      applied: `follow up on ${nextStep({ stage: 'applied', applied_at: s.history.find((h) => h.stage === 'applied')?.at ?? today() }, s, today(), cadenceFrom(loadPreferences(workspaceDir())))?.due ?? 'in ~7 days'} if nothing comes back`,
      screen: 'offer the interview pack (interview skill)',
      interview: fs.existsSync(path.join(dir, 'interview.md')) ? `interview pack ready: ${path.join(dir, 'interview.md')}` : 'generate the interview pack now (interview skill)',
      offer: `record it: dossier offer set ${path.basename(dir)} --base … --currency … (offer skill); compare: dossier offer compare`,
    }[s.stage] ?? null;
    out({ app: dir, ...s, ...(next ? { next } : {}) });
  },

  insights(args) {
    const { flags } = flagsAndPos(args);
    const r = insights(workspaceDir());
    out(flags.text ? insightsText(r) : r);
  },

  'spray-check'(args) {
    const { flags } = parseFlags(args);
    const exclude = flags.exclude ? appDir(flags.exclude) : null;
    const company = typeof flags.company === 'string' ? flags.company : readJsonIf(path.join(exclude ?? '', 'job.json'))?.company;
    out({ company: company ?? null, warning: sprayWarning(workspaceDir(), company, { exclude }) });
  },

  'record-variant'(args) {
    const dir = appDir(args[0]);
    const v = variantFromApp(dir);
    out({ app: dir, ...recordVariant(dir, v) });
  },

  interview(args) {
    const [sub, ...rest] = args;
    const ws = workspaceDir();
    const profile = loadProfile(ws);
    const prefsFile = profilePaths(ws).preferences;
    const prefs = fs.existsSync(prefsFile) ? readYaml(prefsFile) ?? {} : {};
    const sp = storiesPath(ws);
    const stories = fs.existsSync(sp) ? readYaml(sp) : null;
    const dir = appDir(rest[0]);
    if (sub === 'facts') return out(interviewFacts({ app: dir, profile, prefs, stories }));
    if (sub === 'check') {
      const md = path.join(dir, 'interview.md');
      const job = readJsonIf(path.join(dir, 'job.json'));
      const answers = readJsonIf(path.join(dir, 'answers.json')) ?? {};
      const jobMd = path.join(dir, 'job.md');
      const extra = [
        ...(answers.gap_answers ?? []).filter((g) => g.has).map((g) => g.text),
        JSON.stringify(prefs.knockout ?? {}),
        JSON.stringify(profile.personal ?? {}),
      ];
      const r = { interview_md: null, stories: null };
      if (fs.existsSync(md)) {
        // Markdown list numbering ("1. …") is structure, not a claim.
        const mdText = fs.readFileSync(md, 'utf8').replace(/^(\s*)\d+[.)]\s+/gm, '$1');
        r.interview_md = checkAgainstProfile(mdText, profile, {
          job, jobText: fs.existsSync(jobMd) ? fs.readFileSync(jobMd, 'utf8') : '', sources: extra, where: 'interview.md',
        });
      }
      if (stories) r.stories = checkStories(stories, profile);
      const errors = [...(r.interview_md?.errors ?? []), ...(r.stories?.errors ?? [])];
      out({ pass: errors.length === 0, ...r });
      if (errors.length) process.exitCode = 1;
      return;
    }
    throw new UserError('interview facts APP | interview check APP');
  },

  followups(args) {
    const { flags } = flagsAndPos(args);
    const ws = workspaceDir();
    const r = agenda(ws, { prefs: loadPreferences(ws), horizon: Number(flags.horizon) > 0 ? Number(flags.horizon) : 7 });
    out(flags.text ? agendaText(r) : r);
  },

  'followup-facts'(args) {
    const { flags, pos } = flagsAndPos(args);
    const kind = String(flags.kind ?? 'follow-up');
    if (!['follow-up', 'thank-you', 'withdrawal', 'referral-ask'].includes(kind)) throw new UserError('--kind follow-up|thank-you|withdrawal|referral-ask');
    const dir = appDir(pos[0]);
    out(followupFacts(dir, kind));
  },

  contact(args) {
    const { flags, pos } = flagsAndPos(args);
    const [app, sub = 'list', ref] = pos;
    const dir = appDir(app);
    const str = (k) => (typeof flags[k] === 'string' ? flags[k] : null);
    if (sub === 'add') return out({ app: dir, contacts: addContact(dir, { name: str('name'), role: str('role'), email: str('email'), url: str('url'), source: str('source') ?? 'user', note: str('note') }).contacts });
    if (sub === 'remove') return out({ app: dir, contacts: removeContact(dir, ref ?? str('name') ?? str('email')).contacts });
    if (sub === 'list') return out({ app: dir, contacts: readStatus(dir).contacts ?? [] });
    throw new UserError('contact APP add|list|remove');
  },

  sent(args) {
    const { flags, pos } = flagsAndPos(args);
    const dir = appDir(pos[0]);
    const file = typeof flags.file === 'string' ? path.resolve(expandHome(flags.file)) : null;
    const s = recordSent(dir, { kind: String(flags.kind ?? ''), at: flags.at, to: typeof flags.to === 'string' ? flags.to : null, file, note: typeof flags.note === 'string' ? flags.note : null });
    const ws = workspaceDir();
    const step = nextStep(appInfo(dir, today()), s, today(), cadenceFrom(loadPreferences(ws)));
    out({ app: dir, recorded: s.sent.at(-1), next: step ? { kind: step.kind, due: step.due, label: step.label } : null });
  },

  snooze(args) {
    const { flags, pos } = flagsAndPos(args);
    const dir = appDir(pos[0]);
    if (flags.off) return out({ app: dir, snooze_until: snooze(dir).snooze_until ?? null });
    if (!flags.until && !flags.days) throw new UserError('snooze APP --until YYYY-MM-DD | --days N | --off');
    out({ app: dir, snooze_until: snooze(dir, { until: typeof flags.until === 'string' ? flags.until : null, days: flags.days ?? null }).snooze_until });
  },

  'inbox-match'(args) {
    const { flags } = parseFlags(args); // here --text carries the email body
    let text = typeof flags.text === 'string' ? flags.text : '';
    if (typeof flags.file === 'string') text = fs.readFileSync(path.resolve(expandHome(flags.file)), 'utf8');
    const subject = typeof flags.subject === 'string' ? flags.subject : '';
    const from = typeof flags.from === 'string' ? flags.from : '';
    if (!text && !subject) throw new UserError('give the email: --file F or --text T (plus --from / --subject when you have them)');
    const ws = workspaceDir();
    const now = today();
    const apps = listApps(ws).map((d) => appInfo(d, now)).filter((a) => a.stage !== 'drafted' || a.finalized);
    const signal = classifyEmail(`${subject}\n${text}`);
    const matches = matchEmail(apps, { from, subject, text }, { normCompany }).slice(0, 3);
    const top = matches[0];
    const clear = top && (matches.length === 1 || top.score > matches[1].score);
    const ORDER = ['drafted', 'applied', 'screen', 'interview', 'offer'];
    let proposal = null;
    let note = null;
    if (!top) note = 'No tracked application matches this email. If it is about one, say which.';
    else if (!clear) note = `Could be ${matches.map((m) => `${m.company} (${m.role})`).join(' or ')} — ask the user which.`;
    else if (signal.kind === 'ack') note = 'Acknowledgement only — no stage change. The follow-up clock keeps running from the application date.';
    else if (!signal.stage) note = 'No clear outcome in this email — show it to the user rather than guessing.';
    else if (signal.stage === top.stage) note = `Already at ${top.stage}.`;
    else if (ORDER.includes(signal.stage) && ORDER.indexOf(signal.stage) < ORDER.indexOf(top.stage)) note = `It reads like ${signal.stage}, but the application is already at ${top.stage} — likely an older email.`;
    else {
      proposal = { app: top.app, company: top.company, role: top.role, from_stage: top.stage, stage: signal.stage,
        command: `dossier outcome ${top.app} ${signal.stage}${signal.stage === 'interview' || signal.stage === 'screen' ? ' [--on YYYY-MM-DD]' : ''} --note "<one line from the email>"` };
    }
    out({ signal, matches, proposal, note, confirm: 'Show the proposal to the user; record it only after they say yes.' });
  },
};

/** Facts for a follow-up / thank-you / withdrawal / referral-ask draft. */
export function followupFacts(dir, kind) {
  const job = readJsonIf(path.join(dir, 'job.json')) ?? {};
  const selection = readJsonIf(path.join(dir, 'selection.json')) ?? {};
  const s = readStatus(dir);
  const now = today();
  const applied = s.history.find((h) => h.stage === 'applied')?.at ?? null;
  const entry = [...s.history].reverse().find((h) => h.stage === s.stage) ?? null;
  const prev = (s.sent ?? []).map((x) => {
    const f = x.file ? path.join(dir, x.file) : null;
    return { ...x, text: f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null };
  });
  const proof = (selection.sections ?? []).filter((sec) => sec.key !== 'skills')
    .flatMap((sec) => (sec.entries ?? []).map((e) => ({ ref: e.ref, bullets: (e.bullets ?? []).slice(0, 2).map((b) => b.text) })))
    .filter((e) => e.bullets.length).slice(0, 3);
  const limitKey = { 'follow-up': 'followup', 'thank-you': 'thanks', withdrawal: 'withdrawal', 'referral-ask': 'note' }[kind];
  const count = (k) => (s.sent ?? []).filter((x) => x.kind === k && (!applied || x.at >= applied)).length;
  return {
    app: dir, kind, company: job.company ?? null, role: job.role ?? null, posting_url: job.source?.url ?? job.url ?? null,
    lang: selection.lang ?? job.lang ?? 'en', country: selection.country ?? job.location?.country ?? null,
    stage: s.stage, stage_since: entry?.at ?? null, call_on: entry?.on ?? null, applied_at: applied,
    days_since_applied: applied ? daysBetween(applied, now) : null, route: s.route ?? null,
    history: s.history, contacts: s.contacts ?? [], sent_before: prev,
    debrief: kind === 'thank-you' || kind === 'follow-up' ? latestDebrief(dir) : null,
    follow_ups_sent: count('follow-up'), max_follow_ups: cadenceFrom(loadPreferences(workspaceDir())).max,
    must_haves: (job.must_haves ?? []).slice(0, 3).map((m) => m.text),
    proof_points: proof,
    limit: { kind: limitKey, ...LIMITS[limitKey] },
    rules: [
      'Facts only from proof_points (already on the CV), the posting, history notes and contacts. Never invent a conversation, a name or a date.',
      'Write in `lang` (the application\'s language) unless the user asks otherwise; address the contact if there is one, else the usual greeting for the country.',
      'follow-up: role + the date applied, one line of fit, one easy ask ("is there anything else you need from me?"). The last allowed follow-up says so kindly. No guilt, no "just checking in".',
      'thank-you: thank them for the call on call_on, one specific point from the history note or the debrief (interviewers, one topic from debrief.questions) if there is one, one line of fit. Nothing the user did not say happened; mention an open promise (e.g. a code sample) as attached only if the user attached it.',
      'withdrawal: thank them, withdraw clearly, a reason only if the user gave one, leave the door open.',
      'referral-ask: use the outreach skill rules (≤ 120 words, an easy out).',
      `Check before showing: dossier outreach-check --kind ${limitKey} --file <draft> --app <APP>.`,
    ],
  };
}

