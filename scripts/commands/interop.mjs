// `dossier export jsonresume` / `dossier import-jsonresume` — JSON Resume interop (design §8.4).
import fs from 'node:fs';
import path from 'node:path';
import { UserError, workspaceDir, writeJson, readJson, expandHome } from '../lib/util.mjs';
import { loadProfile } from '../lib/profile.mjs';
import { parseFlags, out } from '../lib/cli.mjs';
import { toJsonResume, fromJsonResume } from '../lib/jsonresume.mjs';

export const help = `  export jsonresume [--lang en] [--out F] [--full-address] [--no-phone]
                                 master profile → JSON Resume v1.0.0 (confirmed entries only;
                                 no date of birth, nationality, permit, photo)
  import-jsonresume FILE [--out F]
                                 JSON Resume → raw records (same shape as dossier import) for
                                 the profile-curator merge`;

export const commands = {
  export(args) {
    const { flags, pos } = parseFlags(args);
    if (pos[0] !== 'jsonresume') throw new UserError('usage: dossier export jsonresume [--lang en] [--out F]');
    const profile = loadProfile(workspaceDir());
    const doc = toJsonResume(profile, { lang: typeof flags.lang === 'string' ? flags.lang : 'en', fullAddress: Boolean(flags['full-address']), phone: !flags['no-phone'] });
    if (typeof flags.out === 'string') {
      const p = path.resolve(expandHome(flags.out));
      writeJson(p, doc);
      out({ written: p, work: doc.work.length, education: doc.education.length, projects: doc.projects.length, skills: doc.skills.length });
    } else out(doc);
  },

  'import-jsonresume'(args) {
    const { flags, pos } = parseFlags(args);
    if (!pos[0]) throw new UserError('usage: dossier import-jsonresume FILE [--out F]');
    const file = path.resolve(expandHome(pos[0]));
    if (!fs.existsSync(file)) throw new UserError(`file not found: ${file}`);
    let doc;
    try { doc = readJson(file); } catch (e) { throw new UserError(`not valid JSON: ${e.message}`); }
    let data;
    try { data = fromJsonResume(doc, { file }); } catch (e) { throw new UserError(e.message); }
    if (typeof flags.out === 'string') {
      const p = path.resolve(expandHome(flags.out));
      writeJson(p, data);
      out({ written: p, folders: data.folders.map((f) => ({ folder: f.folder, records: f.records.length })) });
    } else out(data);
  },
};
