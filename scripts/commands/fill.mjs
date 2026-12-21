// `dossier fill plan | fill record | fill portal` — the deterministic half of the fill skill:
// map captured form fields to confirmed data, and keep a copy of what was entered.
// Nothing here opens a browser, and nothing ever submits.
import fs from 'node:fs';
import path from 'node:path';
import { UserError, workspaceDir, readJsonIf, writeJson, expandHome } from '../lib/util.mjs';
import { loadProfile, loadPreferences } from '../lib/profile.mjs';
import { parseFlags, out, appDir } from '../lib/cli.mjs';
import { planFill, recordSubmission, assertFillable, portalOf, PORTAL_NOTES } from '../lib/fill.mjs';

export const help = `  fill plan APP (--fields FILE | --fields-json '[…]') [--url URL]
                                 map form fields [{id, label, type, options?, required?}] to
                                 confirmed data → per field fill|upload|select|check|ask|leave
                                 (writes APP/submission/plan.json); refuses LinkedIn / Indeed
  fill record APP --file FILLED.json [--screenshot PNG] [--url URL]
                                 keep a copy of exactly what was entered (APP/submission/);
                                 does not change the stage — the user submits and says so
  fill portal URL                which portal (greenhouse|lever|ashby|workday|…) + its field patterns`;

function readFields(flags) {
  if (typeof flags['fields-json'] === 'string') {
    try { return JSON.parse(flags['fields-json']); } catch (e) { throw new UserError(`--fields-json is not valid JSON: ${e.message}`); }
  }
  if (typeof flags.fields === 'string') {
    const f = path.resolve(expandHome(flags.fields));
    if (!fs.existsSync(f)) throw new UserError(`fields file not found: ${f}`);
    const data = JSON.parse(fs.readFileSync(f, 'utf8'));
    return Array.isArray(data) ? data : data.fields;
  }
  throw new UserError('give the captured fields: --fields FILE or --fields-json \'[{"id":"…","label":"…","type":"text"}]\'');
}

export const commands = {
  fill(args) {
    const [sub, ...rest] = args;
    const { flags, pos } = parseFlags(rest);
    if (sub === 'portal') {
      const url = pos[0] ?? flags.url;
      const portal = assertFillable(url);
      return out({ url, portal, notes: PORTAL_NOTES[portal] ?? null });
    }
    if (sub === 'plan') {
      const app = appDir(pos[0]);
      const ws = workspaceDir();
      const job = readJsonIf(path.join(app, 'job.json'));
      let url = typeof flags.url === 'string' ? flags.url : null;
      if (url) assertFillable(url);
      else {
        // The posting may have been found on LinkedIn/Indeed; the form we fill is the employer's own.
        const candidate = job?.apply_url ?? job?.source?.url ?? null;
        url = ['linkedin', 'indeed'].includes(portalOf(candidate)) ? null : candidate;
      }
      const plan = planFill({
        fields: readFields(flags), profile: loadProfile(ws), prefs: loadPreferences(ws), app, job,
        answers: readJsonIf(path.join(app, 'answers.json')), screening: readJsonIf(path.join(app, 'screening.json')), url,
      });
      const file = path.join(app, 'submission', 'plan.json');
      writeJson(file, { at: new Date().toISOString(), ...plan });
      return out({ app, plan: file, ...plan });
    }
    if (sub === 'record') {
      const app = appDir(pos[0]);
      if (typeof flags.file !== 'string') throw new UserError('fill record APP --file FILLED.json [--screenshot PNG]');
      const file = path.resolve(expandHome(flags.file));
      if (!fs.existsSync(file)) throw new UserError(`file not found: ${file}`);
      const filled = JSON.parse(fs.readFileSync(file, 'utf8'));
      const { record, path: saved } = recordSubmission(app, {
        filled,
        screenshot: typeof flags.screenshot === 'string' ? path.resolve(expandHome(flags.screenshot)) : null,
        url: typeof flags.url === 'string' ? flags.url : null,
      });
      return out({
        app, saved, fields: record.fields.length, uploads: record.uploads, screenshot: record.screenshot ? path.join(app, 'submission', record.screenshot) : null,
        mismatches: record.mismatches, left_for_user: record.left_for_user, portal: record.portal ?? portalOf(record.url),
        next: 'Tell the user to review the page and press Submit themselves. When they say they applied: dossier outcome APP applied --route career-site',
      });
    }
    throw new UserError('fill plan APP --fields FILE | fill record APP --file FILLED.json | fill portal URL');
  },
};
