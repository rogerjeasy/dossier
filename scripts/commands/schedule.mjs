// `dossier schedule install|remove|status [github|watch]` — local daily jobs, never in the cloud
// (the profile and applications stay on this machine).
//   github  daily GitHub reconcile (design §4.9): `dossier github sync --quiet`, 08:30,
//           ~/Library/LaunchAgents/com.dossier.github-sync.plist, log <workspace>/github/sync.log
//   watch   the watchlist: `dossier watch run --due --quiet`, 08:00 (each board re-scans daily or
//           weekly as it was added), com.dossier.watch.plist, log <workspace>/scouts/watch.log
// macOS: a LaunchAgent. Linux: prints the crontab line (never edits crontab). Elsewhere: explains
// and does nothing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { UserError, workspaceDir, expandHome } from '../lib/util.mjs';
import { parseFlags, out } from '../lib/cli.mjs';
import { CLI, githubPaths } from '../lib/github-sync.mjs';
import { which } from '../lib/pdf.mjs';
import { watchLog } from '../lib/watch.mjs';

export const LABEL = 'com.dossier.github-sync';

/** The scheduled jobs: what runs, when by default, where it logs. */
export const JOBS = {
  github: { label: LABEL, args: ['github', 'sync', '--quiet'], time: '08:30', log: (ws) => githubPaths(ws).log, what: 'GitHub sync' },
  watch: { label: 'com.dossier.watch', args: ['watch', 'run', '--due', '--quiet'], time: '08:00', log: watchLog, what: 'watchlist re-scan' },
};

export const help = `  schedule install [github|watch] [--time HH:MM] [--dry-run] | remove [github|watch] | status
                                 local daily jobs (macOS LaunchAgent; on Linux prints the crontab
                                 line to add): github = GitHub sync (default, 08:30); watch = re-scan
                                 the watchlist (08:00, \`dossier watch run --due\`). Also: schedule watch [--at HH:MM]`;

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function agentsDir() {
  return process.env.DOSSIER_LAUNCH_AGENTS_DIR || path.join(os.homedir(), 'Library', 'LaunchAgents');
}

export function parseTime(t = '08:30') {
  const m = String(t).match(/^(\d{1,2}):(\d{2})$/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new UserError(`--time must be HH:MM (got ${t})`);
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

/** PATH for the agent: launchd starts with a minimal PATH, but `gh` must be found for the token. */
export function agentPath() {
  const dirs = [path.dirname(process.execPath)];
  const gh = which('gh');
  if (gh) dirs.push(path.dirname(gh));
  dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin');
  return [...new Set(dirs)].join(':');
}

/** The LaunchAgent plist (pure — tested). */
export function launchAgentPlist({ node = process.execPath, cli = CLI, workspace, hour = 8, minute = 30, log, pathEnv = agentPath(), label = LABEL, args: cmd = JOBS.github.args }) {
  const args = [node, cli, ...cmd];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>DOSSIER_WORKSPACE</key>
    <string>${xml(workspace)}</string>
    <key>PATH</key>
    <string>${xml(pathEnv)}</string>
  </dict>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>${hour}</integer>
    <key>Minute</key>
    <integer>${minute}</integer>
  </dict>
  <key>RunAtLoad</key>
  <false/>
  <key>ProcessType</key>
  <string>Background</string>
  <key>LowPriorityIO</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xml(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`;
}

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** The crontab line for Linux (pure — tested). */
export function crontabLine({ node = process.execPath, cli = CLI, workspace, hour = 8, minute = 30, log, args = JOBS.github.args }) {
  return `${minute} ${hour} * * * DOSSIER_WORKSPACE=${shq(workspace)} ${shq(node)} ${shq(cli)} ${args.join(' ')} >> ${shq(log)} 2>&1`;
}

/** Set `key: value` in preferences.yaml by text edit (keeps comments and layout). */
export function setPreference(ws, key, value) {
  const p = path.join(ws, 'profile', 'preferences.yaml');
  if (!fs.existsSync(path.dirname(p))) return false;
  const src = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  const re = new RegExp(`^${key}:.*$`, 'm');
  const next = re.test(src) ? src.replace(re, `${key}: ${value}`) : `${src}${src && !src.endsWith('\n') ? '\n' : ''}${key}: ${value}\n`;
  fs.writeFileSync(p, next);
  return true;
}

const uid = () => (typeof process.getuid === 'function' ? process.getuid() : 501);
const launchctl = (...a) => spawnSync('launchctl', a, { encoding: 'utf8' });

function jobStatus(ws, name, platform) {
  const job = JOBS[name];
  const plistPath = path.join(agentsDir(), `${job.label}.plist`);
  const installed = platform === 'darwin' && fs.existsSync(plistPath);
  const loaded = installed && launchctl('print', `gui/${uid()}/${job.label}`).status === 0;
  const log = job.log(ws);
  let last = null;
  try { last = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).at(-1) ?? null; } catch { last = null; }
  return { installed, loaded, plist_path: platform === 'darwin' ? plistPath : null, log, last_log_line: last };
}

export const commands = {
  async schedule(args) {
    const { flags, pos } = parseFlags(args);
    let sub = pos[0] ?? 'status';
    let name = pos[1] ?? 'github';
    if (JOBS[sub]) { name = sub; sub = pos[1] ?? 'install'; } // `schedule watch [--at 08:00]`
    if (!JOBS[name]) throw new UserError(`schedule ${sub} ${Object.keys(JOBS).join('|')}`);
    const job = JOBS[name];
    if (flags.workspace) process.env.DOSSIER_WORKSPACE = expandHome(String(flags.workspace));
    const ws = workspaceDir();
    const log = job.log(ws);
    const { hour, minute } = parseTime(flags.time ?? flags.at ?? job.time);
    const plistPath = path.join(agentsDir(), `${job.label}.plist`);
    const platform = flags.platform ?? process.platform;
    const opts = { workspace: ws, hour, minute, log, args: job.args };

    if (sub === 'install') {
      if (platform === 'darwin') {
        const plist = launchAgentPlist({ ...opts, label: job.label });
        if (flags['dry-run']) return out({ dry_run: true, job: name, plist_path: plistPath, plist });
        fs.mkdirSync(path.dirname(plistPath), { recursive: true });
        fs.mkdirSync(path.dirname(log), { recursive: true });
        fs.writeFileSync(plistPath, plist);
        launchctl('bootout', `gui/${uid()}/${job.label}`);
        const r = launchctl('bootstrap', `gui/${uid()}`, plistPath);
        if (name === 'github') setPreference(ws, 'github_sync', 'daily');
        return out({ job: name, installed: plistPath, loaded: r.status === 0, ...(r.status ? { launchctl_error: r.stderr.trim() } : {}),
          runs: `daily ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`, log, ...(name === 'github' ? { preference: 'github_sync: daily' } : {}),
          note: 'runs on this machine only (it needs the Mac to be awake); nothing runs in the cloud' });
      }
      if (platform === 'linux') {
        return out({ job: name, installed: false, note: 'add this line with `crontab -e` (dossier never edits crontab):', crontab: crontabLine(opts) });
      }
      return out({ job: name, installed: false, note: name === 'github' ? `no scheduler support on ${platform}; the session probe keeps GitHub fresh instead`
        : `no scheduler support on ${platform}; run \`dossier watch run --due\` yourself (or ask "anything new at my companies?")` });
    }

    if (sub === 'remove') {
      if (platform === 'darwin') {
        const existed = fs.existsSync(plistPath);
        if (!flags['dry-run']) {
          launchctl('bootout', `gui/${uid()}/${job.label}`);
          fs.rmSync(plistPath, { force: true });
          if (name === 'github') setPreference(ws, 'github_sync', 'session');
        }
        return out({ job: name, removed: existed, plist_path: plistPath, ...(name === 'github' ? { preference: 'github_sync: session' } : {}) });
      }
      if (platform === 'linux') return out({ job: name, removed: false, note: 'remove the dossier line with `crontab -e`', crontab: crontabLine(opts) });
      return out({ job: name, removed: false });
    }

    if (sub === 'status') {
      // GitHub fields stay at the top level (as before); every job is listed under `jobs`.
      return out({ platform, ...jobStatus(ws, 'github', platform), jobs: Object.fromEntries(Object.keys(JOBS).map((k) => [k, jobStatus(ws, k, platform)])) });
    }
    throw new UserError('schedule install [github|watch] [--time HH:MM] [--dry-run] | remove [github|watch] | status');
  },
};
