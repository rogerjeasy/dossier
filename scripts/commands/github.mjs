// `dossier github …` — GitHub freshness (design §4). Command modules export {help, commands};
// dossier.mjs merges them.
import { UserError, workspaceDir, expandHome } from '../lib/util.mjs';
import { parseFlags, out } from '../lib/cli.mjs';
import { GithubError } from '../lib/github-api.mjs';
import {
  syncGithub, probeGithub, hookOutput, digest, setInboxStatus, purgePrivate, githubPaths,
} from '../lib/github-sync.mjs';
import { readJsonIf } from '../lib/util.mjs';

export const help = `  github [sync] [--user U] [--readmes N] [--forks] [--public-only] [--full] [--quiet]
         [--no-contributions] [--private-evidence]
                                 inventory every repo you can see (private, org, collaborator)
                                 + evidence for repos whose HEAD changed + contributions + diff
                                 → <workspace>/github/ (repos.json, evidence/, inbox.json, …)
  github probe [--hook] [--force]  cheap change check (one conditional request, 30-min throttle);
                                 starts a background sync when repos changed
  github digest [--json]         the inbox and cache status, human-readable
  github inbox [accept|dismiss ID...]  list inbox items / confirm or dismiss them
  github purge-private           delete cached evidence of private repos
  (all accept --workspace DIR)`;

function wsFrom(flags) {
  if (flags.workspace) process.env.DOSSIER_WORKSPACE = expandHome(String(flags.workspace));
  return workspaceDir();
}

const SUBS = {
  async sync(flags) {
    const ws = wsFrom(flags);
    let r;
    try {
      r = await syncGithub({
        workspace: ws, user: flags.user, readmes: flags.readmes !== undefined ? Number(flags.readmes) : undefined,
        includeForks: Boolean(flags.forks), includePrivate: !flags['public-only'], full: Boolean(flags.full),
        contributions: !flags['no-contributions'], ...(flags['private-evidence'] ? { privateEvidence: true } : {}),
      });
    } catch (e) {
      if (e instanceof GithubError) {
        if (flags.quiet) { out(JSON.stringify({ at: new Date().toISOString(), status: 'error', error: e.message })); process.exitCode = 1; return; }
        throw new UserError(`GitHub sync failed: ${e.message}`);
      }
      throw e;
    }
    if (flags.quiet) {
      out(JSON.stringify({ at: new Date().toISOString(), status: r.status, source: r.source, repos: r.repos, changes: r.changes?.length ?? 0,
        inbox_pending: r.inbox?.pending ?? 0, evidence_fetched: r.evidence?.fetched ?? 0, requests: r.requests }));
    } else out(r);
  },

  async probe(flags) {
    if (flags.hook) {
      // Hook mode: silent unless something changed; never fails.
      try {
        let ws = null;
        try { ws = flags.workspace ? wsFrom(flags) : workspaceDir({ required: false }); } catch { ws = null; }
        const s = ws ? hookOutput(await probeGithub({ workspace: ws, force: Boolean(flags.force) })) : '';
        if (s) out(s);
      } catch { /* silent */ }
      return;
    }
    let ws = null;
    try { ws = flags.workspace ? wsFrom(flags) : workspaceDir({ required: false }); } catch { ws = null; }
    if (!ws) return out({ status: 'no-workspace', line: null });
    out(await probeGithub({ workspace: ws, force: Boolean(flags.force) }));
  },

  async digest(flags) {
    const ws = wsFrom(flags);
    if (flags.json) {
      const P = githubPaths(ws);
      const inbox = readJsonIf(P.inbox, { items: [] });
      const data = readJsonIf(P.repos);
      return out({ synced_at: data?.scanned_at ?? null, includes_private: data?.includes_private ?? null, counts: data?.counts ?? null,
        warnings: data?.warnings ?? [], pending: inbox.items.filter((i) => i.status === 'pending') });
    }
    out(digest(ws));
  },

  async inbox(flags, pos) {
    const ws = wsFrom(flags);
    const [action, ...ids] = pos;
    if (!action) {
      const inbox = readJsonIf(githubPaths(ws).inbox, { items: [] });
      const status = flags.status ?? 'pending';
      return out({ items: inbox.items.filter((i) => status === 'all' || i.status === status) });
    }
    if (!['accept', 'dismiss'].includes(action)) throw new UserError('github inbox [accept|dismiss ID...]');
    if (!ids.length) throw new UserError(`github inbox ${action} needs at least one item id`);
    const r = setInboxStatus(ws, ids, action === 'accept' ? 'accepted' : 'dismissed');
    out(r);
    if (r.missing.length) process.exitCode = 1;
  },

  async 'purge-private'(flags) {
    out(purgePrivate(wsFrom(flags)));
  },
};

export const commands = {
  async github(args) {
    const { flags, pos } = parseFlags(args);
    const sub = pos[0] && SUBS[pos[0]] ? pos.shift() : 'sync';
    if (pos.length && sub === 'sync') throw new UserError(`unknown github subcommand "${pos[0]}" (sync | probe | digest | inbox | purge-private)`);
    await SUBS[sub](flags, pos);
  },
};
