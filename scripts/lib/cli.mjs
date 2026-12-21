// Shared CLI helpers for dossier.mjs and the command modules in scripts/commands/.
import fs from 'node:fs';
import path from 'node:path';
import { UserError, workspaceDir, expandHome, readJsonIf } from './util.mjs';
import { loadProfile } from './profile.mjs';

export function parseFlags(args) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      if (v !== undefined) flags[k] = v;
      else if (args[i + 1] && !args[i + 1].startsWith('--')) flags[k] = args[++i];
      else flags[k] = true;
    } else pos.push(a);
  }
  return { flags, pos };
}

export const out = (x) => process.stdout.write(typeof x === 'string' ? `${x}\n` : `${JSON.stringify(x, null, 2)}\n`);

export function appDir(arg) {
  if (!arg) throw new UserError('application folder required');
  const p = expandHome(arg);
  if (fs.existsSync(p)) return path.resolve(p);
  const inWs = path.join(workspaceDir(), 'applications', arg);
  if (fs.existsSync(inWs)) return inWs;
  throw new UserError(`application folder not found: ${arg}`);
}

export function appInputs(dir) {
  const ws = workspaceDir();
  return {
    ws,
    profile: loadProfile(ws),
    selection: readJsonIf(path.join(dir, 'selection.json')),
    job: readJsonIf(path.join(dir, 'job.json')),
    answers: readJsonIf(path.join(dir, 'answers.json')),
  };
}
