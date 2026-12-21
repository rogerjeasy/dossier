// `dossier upskill | segment detect | gaps | verify-pack` — helpers for career changers,
// returners and recurring skill gaps, and a recruiter-verifiability checklist (feature 10).
import { UserError, workspaceDir } from '../lib/util.mjs';
import { loadProfile, loadPreferences } from '../lib/profile.mjs';
import { parseFlags, out, appDir } from '../lib/cli.mjs';
import {
  upskillReport, upskillText, detectSegment, segmentText, timelineGaps, gapsText, verifyPack, verifyText, GAP_MONTHS,
} from '../lib/segment.mjs';

export const help = `  upskill [--text] [--min 2]     must-haves you miss again and again across scouted roles
                                 (screen/*.json) and applications (match.json), ranked by how many
                                 roles they block → input for a learning plan
  segment detect [--text]        career-change / returner / new-grad: preferences.yaml \`segment\`
                                 or hints from the profile and goals
  gaps [--text] [--months 6]     timeline gaps > 6 months with truthful framings (returners)
  verify-pack APP [--text]       can a recruiter verify the CV? identity, links (from integrity),
                                 public projects, dates vs LinkedIn export, credentials`;

function flagsAndPos(args) {
  const { flags, pos } = parseFlags(args);
  for (const k of ['text']) if (typeof flags[k] === 'string') { pos.push(flags[k]); flags[k] = true; }
  return { flags, pos };
}

function profileOrNull(ws) {
  try { return loadProfile(ws); } catch { return null; }
}

export const commands = {
  upskill(args) {
    const { flags } = flagsAndPos(args);
    const ws = workspaceDir();
    const min = Number(flags.min ?? 2);
    const r = upskillReport(ws, { profile: profileOrNull(ws), min: Number.isFinite(min) && min > 0 ? min : 2 });
    out(flags.text ? upskillText(r) : r);
  },

  segment(args) {
    const [sub, ...rest] = args;
    if (sub !== 'detect') throw new UserError('segment detect [--text]');
    const { flags } = flagsAndPos(rest);
    const ws = workspaceDir();
    const r = detectSegment(loadProfile(ws), loadPreferences(ws));
    out(flags.text ? segmentText(r) : r);
  },

  gaps(args) {
    const { flags } = flagsAndPos(args);
    const ws = workspaceDir();
    const months = Number(flags.months ?? GAP_MONTHS);
    const gaps = timelineGaps(loadProfile(ws), { minMonths: Number.isFinite(months) && months > 0 ? months : GAP_MONTHS });
    out(flags.text ? gapsText(gaps) : {
      gaps,
      rules: 'The user decides what is shown. Never invent activity to fill a gap; a career break needs only their own short reason (profile.yaml career_breaks).',
    });
  },

  async 'verify-pack'(args) {
    const { flags, pos } = flagsAndPos(args);
    const dir = appDir(pos[0]);
    const ws = workspaceDir();
    const r = await verifyPack({ app: dir, ws, profile: loadProfile(ws) });
    out(flags.text ? verifyText(r) : r);
  },
};
