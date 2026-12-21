// `dossier pace | pause | calibrate | data-request` — a sustainable search: effort-based weekly
// goals, a pause switch, whether dossier's scores predicted the user's interviews, and a
// data-access request after a rejection.
import path from 'node:path';
import { workspaceDir, readJsonIf, today, loc } from '../lib/util.mjs';
import { loadPreferences, loadProfile } from '../lib/profile.mjs';
import { parseFlags, out, appDir } from '../lib/cli.mjs';
import { pace, paceText, setPause, readPause, calibrate, calibrateText } from '../lib/pace.mjs';
import { buildRequest, lawFor } from '../lib/datarequest.mjs';
import { readStatus, writeStatus, daysBetween } from '../lib/ledger.mjs';

export const help = `  pace [--text] [--week YYYY-MM-DD]
                                 this week's effort (applications, tailored CVs, referral asks,
                                 follow-ups, practice) against your own weekly goals — no streaks
  pause (--weeks N | --until D) [--reason "…"] | pause --off
                                 pause the search: reminders go quiet until then
  calibrate [--text]             did dossier's fit / screener scores predict your interviews?
                                 plus a sent → response → interview → offer funnel per channel
  data-request APP [--lang en|de|fr|it] [--answered]
                                 after a rejection: a GDPR / UK GDPR / Swiss FADP access request
                                 (incl. how automated screening decided) — template, not legal advice`;

const bool = (flags, k) => flags[k] === true || flags[k] === 'true';

export const commands = {
  pace(args) {
    const { flags } = parseFlags(args);
    const ws = workspaceDir();
    const week = typeof flags.week === 'string' ? flags.week : null;
    const r = pace(ws, { prefs: loadPreferences(ws), week });
    out(bool(flags, 'text') ? paceText(r) : r);
  },

  pause(args) {
    const { flags } = parseFlags(args);
    const ws = workspaceDir();
    if (bool(flags, 'off')) { setPause(ws, { off: true }); return out({ paused: null, note: 'Welcome back — reminders are on again.' }); }
    if (!flags.weeks && !flags.until) return out({ paused: readPause(ws) });
    const p = setPause(ws, { until: typeof flags.until === 'string' ? flags.until : null, weeks: flags.weeks ?? null,
      reason: typeof flags.reason === 'string' ? flags.reason : null });
    out({ paused: p, note: `Paused until ${p.until}. No reminders until then; everything stays as it is.` });
  },

  calibrate(args) {
    const { flags } = parseFlags(args);
    const r = calibrate(workspaceDir());
    out(bool(flags, 'text') ? calibrateText(r) : r);
  },

  'data-request'(args) {
    const { flags, pos } = parseFlags(args);
    const dir = appDir(pos[0]);
    const s = readStatus(dir);
    if (bool(flags, 'answered')) {
      s.data_request = { ...(s.data_request ?? {}), answered_at: typeof flags.at === 'string' ? flags.at : today() };
      writeStatus(dir, s);
      return out({ app: dir, data_request: s.data_request });
    }
    const job = readJsonIf(path.join(dir, 'job.json')) ?? {};
    const selection = readJsonIf(path.join(dir, 'selection.json')) ?? {};
    const country = selection.country ?? job.location?.country ?? null;
    const lang = typeof flags.lang === 'string' ? flags.lang : selection.lang ?? job.lang ?? 'en';
    let name = null;
    try {
      const p = loadProfile(workspaceDir()).personal ?? {};
      name = [loc(p.first_name, lang), loc(p.last_name, lang)].filter(Boolean).join(' ') || loc(p.name, lang) || null;
    } catch { name = null; }
    const applied = s.history.find((h) => h.stage === 'applied')?.at ?? null;
    const rejected = [...s.history].reverse().find((h) => h.stage === 'rejected')?.at ?? null;
    const req = buildRequest({ company: job.company, role: job.role, country, applied, name: name ?? '[your name]', lang });
    const fast = applied && rejected ? daysBetween(applied, rejected) : null;
    out({
      app: dir, stage: s.stage, company: job.company ?? null, role: job.role ?? null, country, law_key: lawFor(country),
      ...req,
      ...(fast != null ? { days_to_rejection: fast, ...(fast <= 2 ? { fast_rejection: 'Rejected within 2 days of applying — often a sign of automated screening, which the request asks about.' } : {}) } : {}),
      ...(s.stage !== 'rejected' ? { warning: `This application is at "${s.stage}", not rejected — a data request is usually for after a decision.` } : {}),
      after_sending: `Save the text and record it: dossier sent ${path.basename(dir)} --kind data-request --file <file>. The answer is due within ${req.deadline_days ?? 30} days; the agenda reminds you. When they answer: dossier data-request ${path.basename(dir)} --answered.`,
    });
  },
};
