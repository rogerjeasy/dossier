#!/usr/bin/env node
// SessionStart hook entry: `node scripts/lib/github-hook.mjs` ≡ `dossier github probe --hook`.
// Loads only the GitHub modules (fast, and independent of every other command module),
// prints nothing unless something changed, and always exits 0 — a hook must never break a
// session. Hard deadline 8 s (the hook timeout is 10 s).
import { probeGithub, hookOutput } from './github-sync.mjs';
import { workspaceDir } from './util.mjs';

export async function runHook({ write = (s) => process.stdout.write(s) } = {}) {
  try {
    let ws = null;
    try { ws = workspaceDir({ required: false }); } catch { ws = null; }
    if (!ws) return;
    const out = hookOutput(await probeGithub({ workspace: ws }));
    if (out) write(`${out}\n`);
  } catch { /* silent by design */ }
}

const isMain = import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('github-hook.mjs');
if (isMain) {
  setTimeout(() => process.exit(0), 8000).unref();
  // Drain stdin (the hook input JSON) without waiting on it.
  process.stdin.on('error', () => {}).resume();
  setImmediate(() => process.stdin.destroy());
  await runHook();
  process.exit(0);
}
