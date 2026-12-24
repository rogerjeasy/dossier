#!/usr/bin/env node
// SessionStart hook: one line when a newer dossier has been published than the one installed,
// with how to update. Claude Code only updates plugins from a marketplace like this one by
// itself when the user turned auto-update on for it, so without this line most people would
// keep running an old version, fixes included.
//
// At most one network request a day: the published plugin.json from the repository named in
// this plugin's own `homepage` (so a fork checks its own repo). Nothing about the user is sent.
// Silent when up to date, offline, or turned off: preferences.yaml `updates: {check: false}`,
// DISABLE_UPDATES / DISABLE_AUTOUPDATER / CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC.
// Always exits 0.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { workspaceDir } from './util.mjs';
import { loadPreferences } from './profile.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DAY_MS = 24 * 60 * 60 * 1000;

export function installed(root = ROOT) {
  try { return JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin', 'plugin.json'), 'utf8')); } catch { return null; }
}

/** https://github.com/owner/repo → the raw URL of its published plugin.json (null if not GitHub). */
export function manifestUrl(homepage) {
  const m = String(homepage ?? '').match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  return m ? `https://raw.githubusercontent.com/${m[1]}/${m[2]}/HEAD/.claude-plugin/plugin.json` : null;
}

// The published version is shown to the user and put into the session's context: only a
// plain x.y.z (or x.y.z-tag) is accepted, so the remote file can't carry text into either.
const VERSION_RE = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.]{1,20})?$/;
export const validVersion = (v) => (typeof v === 'string' && VERSION_RE.test(v) ? v : null);

/** 1 when a is newer than b, -1 when older, 0 when equal or unreadable. */
export function compareVersions(a, b) {
  const p = (v) => validVersion(v)?.match(/^(\d+)\.(\d+)\.(\d+)/).slice(1).map(Number);
  const x = p(a); const y = p(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}

const LINES = {
  en: ({ name, latest, current }) => `${name} ${latest} is out (you have ${current}). Update: /plugin → Marketplaces → ${name} → Update marketplace, then /reload-plugins. Turn on auto-update there to get later fixes by themselves.`,
  fr: ({ name, latest, current }) => `${name} ${latest} est disponible (vous avez la ${current}). Mise à jour : /plugin → Marketplaces → ${name} → Update marketplace, puis /reload-plugins. Activez l'auto-update au même endroit pour recevoir les prochaines corrections automatiquement.`,
  de: ({ name, latest, current }) => `${name} ${latest} ist da (installiert: ${current}). Aktualisieren: /plugin → Marketplaces → ${name} → Update marketplace, dann /reload-plugins. Dort auch Auto-Update einschalten, dann kommen künftige Korrekturen von selbst.`,
  it: ({ name, latest, current }) => `${name} ${latest} è disponibile (hai la ${current}). Aggiorna: /plugin → Marketplaces → ${name} → Update marketplace, poi /reload-plugins. Attiva lì l'auto-update per ricevere da soli i prossimi aggiornamenti.`,
};

const statePathDefault = () => path.join(process.env.DOSSIER_CONFIG_DIR || path.join(os.homedir(), '.config', 'dossier'), 'update-check.json');

export function disabled(env = process.env, prefs = null) {
  if (prefs?.updates?.check === false) return true;
  return ['DISABLE_UPDATES', 'DISABLE_AUTOUPDATER', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'].some((k) => env[k] && env[k] !== '0');
}

/**
 * → {line, context} | null. `fetchImpl`, `nowMs`, `statePath`, `root` are for tests.
 * The latest published version is cached for a day; the notice is shown once a day.
 */
export async function updateNotice({ fetchImpl = fetch, nowMs = Date.now(), statePath = statePathDefault(), root = ROOT, env = process.env, prefs = null, lang = 'en' } = {}) {
  if (disabled(env, prefs)) return null;
  const me = installed(root);
  const url = manifestUrl(me?.homepage);
  if (!validVersion(me?.version) || !url) return null;
  let state = {};
  try { state = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch { state = {}; }
  let latest = validVersion(state.latest);
  if (!state.checked_at || nowMs - Date.parse(state.checked_at) >= DAY_MS) {
    try {
      const r = await fetchImpl(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(2500) });
      if (r.ok) latest = validVersion((await r.json())?.version) ?? latest;
    } catch { /* offline: try again tomorrow */ }
    state = { ...state, checked_at: new Date(nowMs).toISOString(), latest };
  }
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const show = latest && compareVersions(latest, me.version) > 0 && !(state.shown_on === today && state.shown_version === latest);
  if (show) Object.assign(state, { shown_on: today, shown_version: latest });
  try { fs.mkdirSync(path.dirname(statePath), { recursive: true }); fs.writeFileSync(statePath, JSON.stringify(state)); } catch { /* read-only: fine */ }
  if (!show) return null;
  const name = me.name ?? 'dossier';
  const line = (LINES[lang] ?? LINES.en)({ name, latest, current: me.version });
  return {
    line,
    context: `dossier update notice: version ${latest} is published, ${me.version} is installed. If the user asks how to update, or before you work around a dossier bug, tell them (in their language): run /plugin, open Marketplaces, choose ${name}, choose "Update marketplace" (or: claude plugin update ${name}@${name}), then /reload-plugins; and turn on auto-update in that same screen so later versions install by themselves. Do not interrupt an unrelated task with it.`,
  };
}

export async function runHook({ write = (s) => process.stdout.write(s) } = {}) {
  try {
    let prefs = null;
    try { const ws = workspaceDir({ required: false }); prefs = ws ? loadPreferences(ws) : null; } catch { prefs = null; }
    const d = await updateNotice({ prefs, lang: ['fr', 'de', 'it'].includes(prefs?.ui_language) ? prefs.ui_language : 'en' });
    if (d) write(`${JSON.stringify({ systemMessage: d.line, hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: d.context } })}\n`);
  } catch { /* silent by design */ }
}

const isMain = import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('update-hook.mjs');
if (isMain) {
  setTimeout(() => process.exit(0), 4000).unref();
  process.stdin.on('error', () => {}).resume();
  setImmediate(() => process.stdin.destroy());
  await runHook();
  process.exit(0);
}
