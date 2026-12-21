#!/usr/bin/env node
// SessionStart hook: a one-paragraph digest of follow-through that is due today (follow-ups,
// thank-you notes, decisions, deadlines, "probably closed"). Silent when nothing is due, at
// most once a day unless something new becomes due, off with preferences.yaml
// `followups: {reminders: false}`. Never sends anything; always exits 0.
import fs from 'node:fs';
import path from 'node:path';
import { workspaceDir, today } from './util.mjs';
import { loadPreferences } from './profile.mjs';
import { agenda } from './ledger.mjs';
import { cadenceFrom } from './followup.mjs';

const MAX_LISTED = 4;

export function digest(ws, { now = today(), statePath = path.join(ws, 'applications', '.digest.json'), force = false } = {}) {
  const prefs = loadPreferences(ws);
  if (!cadenceFrom(prefs).reminders) return null;
  const r = agenda(ws, { now, prefs, horizon: 0 });
  if (!r.due.length) return null;
  const keys = r.due.map((x) => `${x.app}:${x.kind}:${x.due}`);
  let seen = null;
  try { seen = JSON.parse(fs.readFileSync(statePath, 'utf8')); } catch { seen = null; }
  const fresh = keys.filter((k) => !(seen?.keys ?? []).includes(k));
  if (!force && seen?.date === now && !fresh.length) return null;
  try { fs.writeFileSync(statePath, JSON.stringify({ date: now, keys })); } catch { /* read-only workspace: still show it */ }
  const items = r.due.slice(0, MAX_LISTED).map((x) => `${x.company} (${x.role}): ${x.label}`);
  const more = r.due.length > MAX_LISTED ? `; +${r.due.length - MAX_LISTED} more` : '';
  const list = `${items.join('; ')}${more}`;
  const line = `dossier: ${r.due.length} application${r.due.length === 1 ? ' needs' : 's need'} follow-through today — ${list}${/[?.!]$/.test(list) ? '' : '.'} Say "follow-ups" for drafts.`;
  return {
    line,
    context: `${line} If the user asks, use the dossier track skill (follow-ups): \`dossier followups --text\`, draft with \`dossier followup-facts\`. `
      + 'Do not interrupt an unrelated task with it; nothing is ever sent for them.',
  };
}

export function hookJson(d) {
  if (!d) return '';
  return JSON.stringify({ systemMessage: d.line, hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: d.context } });
}

export async function runHook({ write = (s) => process.stdout.write(s) } = {}) {
  try {
    let ws = null;
    try { ws = workspaceDir({ required: false }); } catch { ws = null; }
    if (!ws || !fs.existsSync(path.join(ws, 'applications'))) return;
    const out = hookJson(digest(ws));
    if (out) write(`${out}\n`);
  } catch { /* silent by design */ }
}

const isMain = import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('followup-hook.mjs');
if (isMain) {
  setTimeout(() => process.exit(0), 4000).unref();
  process.stdin.on('error', () => {}).resume();
  setImmediate(() => process.stdin.destroy());
  await runHook();
  process.exit(0);
}
