// `dossier schedule install|remove|status` — daily GitHub reconcile (design §4.9).
// macOS: a LaunchAgent (~/Library/LaunchAgents/com.dossier.github-sync.plist, daily 08:30)
// running `dossier github sync --quiet`, logging to <workspace>/github/sync.log.
// Linux: prints the crontab line (never edits crontab). Elsewhere: explains and does nothing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { UserError, workspaceDir, expandHome } from '../lib/util.mjs';
import { parseFlags, out } from '../lib/cli.mjs';
import { CLI, githubPaths } from '../lib/github-sync.mjs';
import { which } from '../lib/pdf.mjs';

export const LABEL = 'com.dossier.github-sync';

export const help = `  schedule install [--time HH:MM] [--dry-run] | remove | status
                                 daily background GitHub sync (macOS LaunchAgent; on Linux
                                 prints the crontab line to add)`;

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
export function launchAgentPlist({ node = process.execPath, cli = CLI, workspace, hour = 8, minute = 30, log, pathEnv = agentPath(), label = LABEL }) {
  const args = [node, cli, 'github', 'sync', '--quiet'];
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
export function crontabLine({ node = process.execPath, cli = CLI, workspace, hour = 8, minute = 30, log }) {
  return `${minute} ${hour} * * * DOSSIER_WORKSPACE=${shq(workspace)} ${shq(node)} ${shq(cli)} github sync --quiet >> ${shq(log)} 2>&1`;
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

export const commands = {
  async schedule(args) {
    const { flags, pos } = parseFlags(args);
    const sub = pos[0] ?? 'status';
    if (flags.workspace) process.env.DOSSIER_WORKSPACE = expandHome(String(flags.workspace));
    const ws = workspaceDir();
    const log = githubPaths(ws).log;
    const { hour, minute } = parseTime(flags.time ?? '08:30');
    const plistPath = path.join(agentsDir(), `${LABEL}.plist`);
    const platform = flags.platform ?? process.platform;

    if (sub === 'install') {
      if (platform === 'darwin') {
        const plist = launchAgentPlist({ workspace: ws, hour, minute, log });
        if (flags['dry-run']) return out({ dry_run: true, plist_path: plistPath, plist });
        fs.mkdirSync(path.dirname(plistPath), { recursive: true });
        fs.mkdirSync(path.dirname(log), { recursive: true });
        fs.writeFileSync(plistPath, plist);
        launchctl('bootout', `gui/${uid()}/${LABEL}`);
        const r = launchctl('bootstrap', `gui/${uid()}`, plistPath);
        setPreference(ws, 'github_sync', 'daily');
        return out({ installed: plistPath, loaded: r.status === 0, ...(r.status ? { launchctl_error: r.stderr.trim() } : {}),
          runs: `daily ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`, log, preference: 'github_sync: daily' });
      }
      if (platform === 'linux') {
        return out({ installed: false, note: 'add this line with `crontab -e` (dossier never edits crontab):', crontab: crontabLine({ workspace: ws, hour, minute, log }) });
      }
      return out({ installed: false, note: `no scheduler support on ${platform}; the session probe keeps GitHub fresh instead` });
    }

    if (sub === 'remove') {
      if (platform === 'darwin') {
        const existed = fs.existsSync(plistPath);
        if (!flags['dry-run']) {
          launchctl('bootout', `gui/${uid()}/${LABEL}`);
          fs.rmSync(plistPath, { force: true });
          setPreference(ws, 'github_sync', 'session');
        }
        return out({ removed: existed, plist_path: plistPath, preference: 'github_sync: session' });
      }
      if (platform === 'linux') return out({ removed: false, note: 'remove the dossier line with `crontab -e`', crontab: crontabLine({ workspace: ws, hour, minute, log }) });
      return out({ removed: false });
    }

    if (sub === 'status') {
      const installed = platform === 'darwin' && fs.existsSync(plistPath);
      const loaded = installed && launchctl('print', `gui/${uid()}/${LABEL}`).status === 0;
      let last = null;
      try { last = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).at(-1) ?? null; } catch { last = null; }
      return out({ platform, installed, loaded, plist_path: platform === 'darwin' ? plistPath : null, log, last_log_line: last });
    }
    throw new UserError('schedule install [--time HH:MM] [--dry-run] | remove | status');
  },
};
