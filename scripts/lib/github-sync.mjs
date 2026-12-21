// GitHub freshness (design §4): GraphQL inventory with REST fallbacks, per-repo evidence keyed
// by head_oid, snapshot diff → inbox, automatic link rewrites on renames, contributions,
// the SessionStart probe, digest and private-data purge. Cache: <workspace>/github/.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { PLUGIN_ROOT, readJsonIf, writeJson, readYaml } from './util.mjs';
import { AFFILIATION, createClient, resolveToken, scopeNotes, GithubError } from './github-api.mjs';
import { fetchEvidenceBatch, buildEvidence, evidenceFileName, languageShares, loadTechMap } from './github-evidence.mjs';
import { scanGithub, extractUrls, cleanReadme } from './github.mjs';

export const CLI = path.join(PLUGIN_ROOT, 'scripts', 'dossier.mjs');
const SNAPSHOTS_KEPT = 10;
const PROBE_THROTTLE_MIN = 30;
const LOCK_STALE_MIN = 15;

export function githubPaths(ws) {
  const dir = path.join(ws, 'github');
  return {
    dir,
    repos: path.join(dir, 'repos.json'),
    evidence: path.join(dir, 'evidence'),
    etags: path.join(dir, 'etags.json'),
    snapshots: path.join(dir, 'snapshots'),
    inbox: path.join(dir, 'inbox.json'),
    contributions: path.join(dir, 'contributions.json'),
    probe: path.join(dir, 'probe.json'),
    lock: path.join(dir, 'sync.lock'),
    log: path.join(dir, 'sync.log'),
  };
}

const safeJson = (p, fallback = null) => { try { return readJsonIf(p, fallback); } catch { return fallback; } };
const iso = (d) => new Date(d).toISOString();
const hoursBetween = (a, b) => (new Date(b) - new Date(a)) / 3.6e6;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const fmtDay = (d) => { const x = new Date(d); return Number.isNaN(+x) ? String(d) : `${String(x.getUTCDate()).padStart(2, '0')} ${MONTHS[x.getUTCMonth()]}`; };
const shortHash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 6);

/** profile + preferences, tolerant of missing files. */
export function readWorkspaceBits(ws) {
  const prof = path.join(ws, 'profile', 'profile.yaml');
  const prefsPath = path.join(ws, 'profile', 'preferences.yaml');
  let profile = null;
  let prefs = {};
  try { if (fs.existsSync(prof)) profile = readYaml(prof); } catch { profile = null; }
  try { if (fs.existsSync(prefsPath)) prefs = readYaml(prefsPath) ?? {}; } catch { prefs = {}; }
  return { profile, prefs, profilePath: prof };
}

// ---------- inventory ----------

// The inventory runs in two steps because GitHub kills GraphQL requests after 10 s and
// languages/defaultBranchRef are slow per repo: an ordered id pass, then `nodes(ids:)` detail
// chunks. Languages + head are re-read only for repos whose pushedAt changed.
// Both `ownerAffiliations` and `affiliations` are needed — with only the first, org repos the
// user reaches as a member are missing (verified 2026-11-10: 78 vs 91 repos).
const AFF = '[OWNER, COLLABORATOR, ORGANIZATION_MEMBER]';
const IDS_QUERY = `query($cursor: String) {
  viewer {
    login id createdAt
    organizations(first: 100) { nodes { login } }
    repositories(first: 100, after: $cursor, ownerAffiliations: ${AFF}, affiliations: ${AFF},
                 orderBy: {field: PUSHED_AT, direction: DESC}) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes { id pushedAt isFork }
    }
  }
  rateLimit { cost remaining resetAt }
}`;
const META_FIELDS = `id databaseId name nameWithOwner owner { login } isPrivate visibility isFork isArchived
        description homepageUrl url createdAt pushedAt stargazerCount
        repositoryTopics(first: 20) { nodes { topic { name } } }
        licenseInfo { spdxId } primaryLanguage { name } viewerPermission`;
const HEAVY_FIELDS = `id languages(first: 20, orderBy: {field: SIZE, direction: DESC}) { totalSize edges { size node { name } } }
        defaultBranchRef { name target { oid } }`;
const nodesQuery = (fields) => `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Repository { ${fields} } } }`;

async function pool(items, size, fn) {
  const out = [];
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}
const chunk = (list, n) => { const c = []; for (let i = 0; i < list.length; i += n) c.push(list.slice(i, i + n)); return c; };

async function gqlRetry(client, query, vars) {
  try { return await client.graphql(query, vars); } catch (e) {
    if (e.rateLimited || (e.status && e.status < 500)) throw e;
    return client.graphql(query, vars); // one retry on timeout / 502
  }
}

export function repoFromGraphql(n, user) {
  const owner = n.owner?.login ?? n.nameWithOwner.split('/')[0];
  const owned = owner.toLowerCase() === String(user).toLowerCase();
  return {
    id: n.id,
    database_id: n.databaseId ?? null,
    name: n.name,
    full_name: n.nameWithOwner,
    owner,
    owned,
    private: Boolean(n.isPrivate),
    visibility: String(n.visibility ?? (n.isPrivate ? 'PRIVATE' : 'PUBLIC')).toLowerCase(),
    url: n.url,
    description: n.description ?? '',
    homepage: n.homepageUrl || null,
    topics: (n.repositoryTopics?.nodes ?? []).map((t) => t.topic.name),
    language: n.primaryLanguage?.name ?? null,
    languages: n._languages ?? languageShares((n.languages?.edges ?? []).map((e) => ({ name: e.node.name, bytes: e.size }))),
    stars: n.stargazerCount ?? 0,
    fork: Boolean(n.isFork),
    archived: Boolean(n.isArchived),
    profile_readme: owned && n.name.toLowerCase() === String(user).toLowerCase(),
    created_at: n.createdAt,
    pushed_at: n.pushedAt,
    default_branch: n.defaultBranchRef?.name ?? null,
    head_oid: n.defaultBranchRef?.target?.oid ?? null,
    license: n.licenseInfo?.spdxId ?? null,
    viewer_permission: n.viewerPermission ?? null,
    display_policy: n.isPrivate ? 'hidden' : 'link',
  };
}

/**
 * GraphQL inventory. prevRepos lets unchanged repos (same pushedAt) keep their languages and
 * head_oid without re-reading them. Returns {viewer, nodes, rate, heavy_fetched}.
 */
export async function graphqlInventory(client, { prevRepos = [], includeForks = false } = {}) {
  const list = [];
  let cursor = null;
  let viewer = null;
  let rate = null;
  for (let page = 0; page < 20; page++) {
    const { data } = await gqlRetry(client, IDS_QUERY, { cursor });
    viewer ??= { login: data.viewer.login, id: data.viewer.id, created_at: data.viewer.createdAt, orgs: (data.viewer.organizations?.nodes ?? []).map((o) => o.login) };
    rate = data.rateLimit ?? rate;
    const conn = data.viewer.repositories;
    list.push(...conn.nodes);
    if (!conn.pageInfo?.hasNextPage) break;
    cursor = conn.pageInfo.endCursor;
  }
  const wanted = list.filter((n) => includeForks || !n.isFork);
  const prevById = new Map(prevRepos.filter((r) => r.id).map((r) => [r.id, r]));
  const reuse = (n) => { const p = prevById.get(n.id); return p && p.pushed_at === n.pushedAt && p.head_oid && Array.isArray(p.languages) ? p : null; };
  const heavyIds = wanted.filter((n) => !reuse(n)).map((n) => n.id);
  const metas = (await pool(chunk(wanted.map((n) => n.id), 25), 3, async (ids) => (await gqlRetry(client, nodesQuery(META_FIELDS), { ids })).data.nodes)).flat();
  const heavy = new Map((await pool(chunk(heavyIds, 10), 3, async (ids) => (await gqlRetry(client, nodesQuery(HEAVY_FIELDS), { ids })).data.nodes)).flat()
    .filter(Boolean).map((h) => [h.id, h]));
  const nodes = metas.filter(Boolean).map((m) => {
    const h = heavy.get(m.id);
    if (h) return { ...m, languages: h.languages, defaultBranchRef: h.defaultBranchRef };
    const p = reuse(m);
    return { ...m, _languages: p?.languages ?? [], defaultBranchRef: p ? { name: p.default_branch, target: { oid: p.head_oid } } : null };
  });
  return { viewer, nodes, rate, heavy_fetched: heavyIds.length };
}

/** Evidence freshness stamp: head_oid when known (GraphQL), else pushed_at (REST fallback). */
export const stampOf = (r) => r.head_oid ?? r.pushed_at ?? null;

const CARRY = ['first_seen_at', 'evidence', 'evidence_stamp', 'evidence_errors', 'live_urls', 'showcase_urls', 'stack', 'commit_share'];

/** Merge the fresh list with the previous cache: carry evidence summaries, keep unreachable repos. */
export function mergeInventory(prev, fresh, { includesPrivate, includeForks, now }) {
  const prevById = new Map((prev?.repos ?? []).filter((r) => r.id).map((r) => [r.id, r]));
  const seen = new Set();
  const repos = fresh.map((r) => {
    seen.add(r.id);
    const p = prevById.get(r.id);
    const out = { ...r, status: 'active', first_seen_at: now };
    if (p) {
      for (const k of CARRY) if (p[k] !== undefined) out[k] = p[k];
      if (!r.languages?.length && p.languages?.length) out.languages = p.languages;
      if (p.display_policy && p.private === r.private) out.display_policy = p.display_policy;
    }
    return out;
  });
  for (const p of prev?.repos ?? []) {
    if (!p.id || seen.has(p.id)) continue;
    if (p.private && !includesPrivate) continue; // not visible in this mode — not lost
    if (p.fork && !includeForks) continue;
    repos.push({ ...p, status: 'unreachable', unreachable_since: p.unreachable_since ?? now });
  }
  return repos;
}

// ---------- diff ----------

/**
 * Diff two inventories → [{kind, repo_id, repo, name, private, owned, from?, note}].
 * Kinds: new, newly_visible, renamed, updated, archived, visibility_changed, unreachable.
 * prev v1 (no ids, no head_oid) is matched by full_name/name and compared by pushed_at day.
 */
export function diffInventories(prev, next) {
  if (!prev?.repos) return [];
  const v1 = prev.version !== 2;
  const key = (r) => String(r.full_name ?? `${prev.user}/${r.name}`).toLowerCase();
  const byId = new Map(prev.repos.filter((r) => r.id).map((r) => [r.id, r]));
  const byName = new Map(prev.repos.map((r) => [key(r), r]));
  const widened = !prev.includes_private && next.includes_private;
  const changes = [];
  const base = (r) => ({ repo_id: r.id, repo: r.full_name, name: r.name, private: r.private, owned: r.owned });
  for (const r of next.repos) {
    if (r.status === 'unreachable') continue;
    const p = byId.get(r.id) ?? (v1 || !r.id ? byName.get(key(r)) : null);
    if (!p) {
      if (prev.scanned_at && r.created_at && r.created_at > prev.scanned_at) changes.push({ kind: 'new', ...base(r) });
      // A widened view (public-only scan → signed-in scan) is a new baseline, not news.
      else if (!(widened && (r.private || r.owned === false))) changes.push({ kind: 'newly_visible', ...base(r) });
      continue;
    }
    if (p.status === 'unreachable') { changes.push({ kind: 'newly_visible', ...base(r), note: 'reachable again' }); continue; }
    if (p.full_name && p.full_name !== r.full_name) changes.push({ kind: 'renamed', ...base(r), from: p.full_name });
    const headChanged = p.head_oid && r.head_oid ? p.head_oid !== r.head_oid
      : (p.pushed_at && r.pushed_at && String(r.pushed_at).slice(0, v1 ? 10 : 30) > String(p.pushed_at).slice(0, v1 ? 10 : 30));
    if (headChanged && !r.profile_readme) changes.push({ kind: 'updated', ...base(r), stamp: stampOf(r) });
    if (!p.archived && r.archived) changes.push({ kind: 'archived', ...base(r) });
    if (p.private !== undefined && p.private !== r.private) {
      changes.push({ kind: 'visibility_changed', ...base(r), note: r.private ? 'public → private: remove its links from the profile' : 'private → public' });
    }
  }
  for (const r of next.repos) {
    if (r.status !== 'unreachable') continue;
    const p = byId.get(r.id);
    if (p && p.status !== 'unreachable') changes.push({ kind: 'unreachable', ...base(r), note: 'deleted, transferred away, or access lost (SSO / token approval)' });
  }
  return changes;
}

// ---------- inbox ----------

const ID_PREFIX = { new: 'n', newly_visible: 's', renamed: 'r', updated: 'u', archived: 'a', visibility_changed: 'p', unreachable: 'x' };

/**
 * Add changes to the inbox. Dedupe: one pending item per (kind, repo); a pending `updated`
 * item is refreshed in place. Renames arrive already applied (status accepted).
 * announced: probe.json map "kind:repo_id" → ISO, so lines the probe already printed are not
 * repeated. Returns {inbox, added: [items]}.
 */
export function updateInbox(inbox, changes, { since, now, announced = {} }) {
  const items = [...(inbox?.items ?? [])];
  const added = [];
  for (const c of changes) {
    const existing = items.find((i) => i.kind === c.kind && i.repo_id === c.repo_id && i.status === 'pending');
    const k = `${c.kind}:${c.repo_id}`;
    if (existing) {
      const newer = c.stamp && existing.stamp !== c.stamp;
      if (newer) {
        // A further change: announce again unless the probe already did after the last detection.
        if (announced[k] && announced[k] >= existing.detected_at) existing.announced_at = announced[k];
        else delete existing.announced_at;
      }
      Object.assign(existing, { repo: c.repo, name: c.name, detected_at: now, ...(c.stamp ? { stamp: c.stamp } : {}), ...(c.note ? { note: c.note } : {}) });
      continue;
    }
    const item = {
      id: `${ID_PREFIX[c.kind] ?? 'i'}${shortHash(`${c.kind}|${c.repo_id}|${c.stamp ?? c.from ?? ''}|${now}`)}`,
      kind: c.kind, repo: c.repo, repo_id: c.repo_id, name: c.name, private: c.private, owned: c.owned,
      ...(c.from ? { from: c.from } : {}), ...(c.stamp ? { stamp: c.stamp } : {}),
      since, detected_at: now, status: c.status ?? 'pending', note: c.note ?? null,
      ...(announced[k] && (!since || announced[k] >= since) ? { announced_at: announced[k] } : {}),
    };
    items.push(item);
    added.push(item);
  }
  return { inbox: { version: 1, updated_at: now, items }, added };
}

export function setInboxStatus(ws, ids, status, now = iso(Date.now())) {
  const p = githubPaths(ws).inbox;
  const inbox = safeJson(p, { version: 1, items: [] });
  const changed = [];
  const missing = [];
  for (const id of ids) {
    const it = inbox.items.find((i) => i.id === id);
    if (!it) { missing.push(id); continue; }
    it.status = status;
    it.decided_at = now;
    changed.push(id);
  }
  inbox.updated_at = now;
  writeJson(p, inbox);
  return { changed, missing, status };
}

// ---------- renames → profile links ----------

const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Rewrite github.com/<from> URLs to github.com/<to> in profile text. Returns {text, count}. */
export function rewriteRepoLinks(text, renames) {
  let count = 0;
  let out = String(text);
  for (const { from, to } of renames) {
    const re = new RegExp(`(github\\.com/)${reEsc(from)}(?=\\.git\\b|[/#?\\s"')\\]]|$)`, 'gim');
    out = out.replace(re, (m, pre) => { count++; return `${pre}${to}`; });
  }
  return { text: out, count };
}

/** Apply renames to profile.yaml (backup + CHANGELOG line). Returns {count, backup}. */
export function applyRenames(ws, renames, now = iso(Date.now())) {
  const prof = path.join(ws, 'profile', 'profile.yaml');
  if (!renames.length || !fs.existsSync(prof)) return { count: 0, backup: null };
  const before = fs.readFileSync(prof, 'utf8');
  const { text, count } = rewriteRepoLinks(before, renames);
  if (!count) return { count: 0, backup: null };
  const backup = path.join(ws, 'profile', 'profile.before-rename.yaml');
  fs.writeFileSync(backup, before);
  fs.writeFileSync(prof, text);
  const log = path.join(ws, 'profile', 'CHANGELOG.md');
  const lines = renames.map((r) => `- GitHub rename ${r.from} → ${r.to}: profile links rewritten automatically.`).join('\n');
  fs.appendFileSync(log, `${fs.existsSync(log) && !fs.readFileSync(log, 'utf8').endsWith('\n') ? '\n' : ''}\n## ${now.slice(0, 10)} — GitHub renames (dossier github sync)\n- Backup: profile.before-rename.yaml (${count} link${count === 1 ? '' : 's'}).\n${lines}\n`);
  return { count, backup };
}

// ---------- contributions (§4.6) ----------

const REPO_FRAG = 'repository { id nameWithOwner isPrivate owner { login } }';
const windowQuery = (wins) => `query {\n  viewer {\n${wins.map((w, i) => `    w${i}: contributionsCollection(from: ${JSON.stringify(w.from)}, to: ${JSON.stringify(w.to)}) {
      startedAt endedAt totalCommitContributions totalIssueContributions totalPullRequestContributions
      totalPullRequestReviewContributions totalRepositoriesWithContributedCommits
      restrictedContributionsCount hasAnyRestrictedContributions
      commitContributionsByRepository(maxRepositories: 100) { ${REPO_FRAG} contributions(first: 1) { totalCount } }
      pullRequestContributionsByRepository(maxRepositories: 100) { ${REPO_FRAG} contributions(first: 1) { totalCount } }
      issueContributionsByRepository(maxRepositories: 100) { ${REPO_FRAG} contributions(first: 1) { totalCount } }
      pullRequestReviewContributionsByRepository(maxRepositories: 100) { ${REPO_FRAG} contributions(first: 1) { totalCount } }
    }`).join('\n')}\n  }\n}`;

const PR_SEARCH = `query($q: String!, $cursor: String) {
  search(type: ISSUE, query: $q, first: 100, after: $cursor) {
    issueCount pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { title url mergedAt additions deletions repository { id nameWithOwner isPrivate owner { login } } } }
  }
}`;

/** 1-year windows from account creation to now: [{from, to}] (to = from + 1y − 1s, clipped). */
export function contributionWindows(createdAt, now) {
  const wins = [];
  let from = new Date(createdAt);
  const end = new Date(now);
  while (from < end) {
    const next = new Date(from);
    next.setUTCFullYear(next.getUTCFullYear() + 1);
    const to = new Date(Math.min(next - 1000, +end));
    wins.push({ from: iso(from), to: iso(to) });
    from = next;
  }
  return wins;
}

function windowFromData(w, c, now) {
  const by = new Map();
  const add = (list, field) => {
    for (const x of list ?? []) {
      const r = x.repository;
      if (!by.has(r.id)) by.set(r.id, { id: r.id, full_name: r.nameWithOwner, private: r.isPrivate, owner: r.owner.login, commits: 0, prs: 0, issues: 0, reviews: 0 });
      by.get(r.id)[field] += x.contributions?.totalCount ?? 0;
    }
  };
  add(c.commitContributionsByRepository, 'commits');
  add(c.pullRequestContributionsByRepository, 'prs');
  add(c.issueContributionsByRepository, 'issues');
  add(c.pullRequestReviewContributionsByRepository, 'reviews');
  return {
    from: w.from, to: w.to, fetched_at: now,
    commits: c.totalCommitContributions, prs: c.totalPullRequestContributions, issues: c.totalIssueContributions,
    reviews: c.totalPullRequestReviewContributions, repos_with_commits: c.totalRepositoriesWithContributedCommits,
    restricted: c.restrictedContributionsCount, has_restricted: c.hasAnyRestrictedContributions,
    by_repo: [...by.values()].sort((a, b) => b.commits - a.commits),
  };
}

/**
 * Contributions layer. Refetches only missing windows and windows still open at the last
 * fetch; merged PRs incrementally (merged:>= last sync − 2 days). Returns the new document.
 */
export async function fetchContributions(client, { user, createdAt, prev, repos, now }) {
  const wins = contributionWindows(createdAt, now);
  const old = new Map((prev?.windows ?? []).map((w) => [w.from, w]));
  // A window is final once it was fetched after its end; the open (current) window is always refetched.
  const stale = wins.filter((w) => { const o = old.get(w.from); return !o || new Date(o.fetched_at) < new Date(w.to); });
  const fetched = new Map();
  for (let i = 0; i < stale.length; i += 3) {
    const chunk = stale.slice(i, i + 3);
    const { data } = await client.graphql(windowQuery(chunk));
    chunk.forEach((w, j) => { const c = data.viewer[`w${j}`]; if (c) fetched.set(w.from, windowFromData(w, c, now)); });
  }
  const windows = wins.map((w) => fetched.get(w.from) ?? old.get(w.from)).filter(Boolean);

  const prs = new Map((prev?.merged_prs ?? []).map((p) => [p.url, p]));
  let q = `is:pr is:merged author:${user} -user:${user}`;
  if (prev?.merged_prs_synced_at) q += ` merged:>=${new Date(new Date(prev.merged_prs_synced_at) - 2 * 864e5).toISOString().slice(0, 10)}`;
  let cursor = null;
  for (let page = 0; page < 10; page++) {
    const { data } = await client.graphql(PR_SEARCH, { q, cursor });
    for (const n of data.search.nodes ?? []) {
      if (!n?.url) continue;
      prs.set(n.url, { title: n.title, url: n.url, repo: n.repository.nameWithOwner, repo_id: n.repository.id, private: n.repository.isPrivate,
        merged_at: n.mergedAt, additions: n.additions, deletions: n.deletions });
    }
    if (!data.search.pageInfo?.hasNextPage) break;
    cursor = data.search.pageInfo.endCursor;
  }
  const merged = [...prs.values()].sort((a, b) => String(b.merged_at).localeCompare(String(a.merged_at)));

  const agg = new Map();
  for (const w of windows) {
    for (const r of w.by_repo) {
      if (!agg.has(r.id)) agg.set(r.id, { ...r, commits: 0, prs: 0, issues: 0, reviews: 0 });
      const a = agg.get(r.id);
      for (const k of ['commits', 'prs', 'issues', 'reviews']) a[k] += r[k];
    }
  }
  const ownedOf = new Map((repos ?? []).map((r) => [r.id, r.owned]));
  const sum = (k) => windows.reduce((a, w) => a + (w[k] ?? 0), 0);
  return {
    version: 1, user, updated_at: now, account_created_at: createdAt, includes_private: true,
    totals: { commits: sum('commits'), prs: sum('prs'), issues: sum('issues'), reviews: sum('reviews'), restricted: sum('restricted'), merged_prs_elsewhere: merged.length },
    windows,
    repos: [...agg.values()].map((r) => ({ ...r, owned: ownedOf.get(r.id) ?? r.owner.toLowerCase() === user.toLowerCase() })).sort((a, b) => b.commits - a.commits),
    merged_prs: merged,
    merged_prs_synced_at: now,
    team_repos: teamRepos(repos, merged),
  };
}

/** Team repos: not owned, or the user's default-branch commit share < 80%. */
export function teamRepos(repos, mergedPrs = []) {
  return (repos ?? []).filter((r) => r.status !== 'unreachable' && !r.fork && (r.owned === false || (r.commit_share?.share != null && r.commit_share.share < 0.8)))
    .map((r) => ({ id: r.id, full_name: r.full_name, owned: r.owned, private: r.private, mine: r.commit_share?.mine ?? null, total: r.commit_share?.total ?? null,
      share: r.commit_share?.share ?? null, merged_prs: mergedPrs.filter((p) => p.repo_id === r.id).length }));
}

// ---------- snapshots, lock ----------

export function writeSnapshot(ws, data, now) {
  const dir = githubPaths(ws).snapshots;
  fs.mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, `${now.slice(0, 10)}.json`), {
    version: 2, scanned_at: data.scanned_at, includes_private: data.includes_private,
    repos: data.repos.map((r) => ({ id: r.id, full_name: r.full_name, private: r.private, archived: r.archived, status: r.status, head_oid: r.head_oid, pushed_at: r.pushed_at, created_at: r.created_at })),
  });
  const files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  for (const f of files.slice(0, Math.max(0, files.length - SNAPSHOTS_KEPT))) fs.rmSync(path.join(dir, f));
}

function pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

export function lockActive(ws, now = Date.now()) {
  const l = safeJson(githubPaths(ws).lock);
  return Boolean(l && (now - new Date(l.at)) / 6e4 < LOCK_STALE_MIN && pidAlive(l.pid));
}

// ---------- sync ----------

/**
 * Full sync. opts: {workspace, user?, client?, now?, readmes=40, includeForks, includePrivate,
 * contributions=true, full=false, privateEvidence?}. Network goes through `client` only.
 * Returns a summary (also what `dossier github sync` prints).
 */
export async function syncGithub(opts) {
  const ws = opts.workspace;
  const P = githubPaths(ws);
  const now = opts.now ?? iso(Date.now());
  const { profile } = readWorkspaceBits(ws);
  const prev = safeJson(P.repos);
  const user = opts.user ?? profile?.personal?.github ?? prev?.user;
  if (!user) throw new GithubError('no GitHub user: pass --user or set personal.github in the profile');
  const readmes = opts.readmes ?? 40;
  const includeForks = Boolean(opts.includeForks);
  const includePrivate = opts.includePrivate !== false;
  const settings = { private_evidence: true, ...(prev?.settings ?? {}) };
  if (opts.privateEvidence !== undefined) settings.private_evidence = Boolean(opts.privateEvidence);

  let auth = null;
  let client = opts.client;
  if (!client) { auth = resolveToken(); client = createClient({ token: auth.token }); }
  const warnings = [];
  const etags = safeJson(P.etags, {});
  const prevV2 = prev?.version === 2 ? prev : null;

  fs.mkdirSync(P.dir, { recursive: true });
  if (lockActive(ws) && !opts.ignoreLock) return { status: 'locked', note: 'another sync is running' };
  writeJson(P.lock, { pid: process.pid, at: now });
  try {
    let source;
    let viewer = null;
    let fresh = null;
    let reused = false;
    let restEvidence = new Map();

    if (client.authenticated) {
      // Cheap gate: the same conditional request each time; 304 = nothing changed in the
      // first 100 repos since the last full inventory (free when authorised).
      const gateUrl = `user/repos?${AFFILIATION}&sort=pushed&per_page=100`;
      let gate = null;
      try { gate = await client.rest(gateUrl, { etag: etags[gateUrl]?.etag }); } catch (e) { if (e.rateLimited) throw e; }
      if (gate?.status === 200 && gate.etag) etags[gateUrl] = { etag: gate.etag, at: now };
      if (gate?.status === 304 && prevV2?.source === 'graphql' && prevV2.user === user && includePrivate === prevV2.includes_private
          && !opts.full && hoursBetween(prevV2.inventory_at ?? 0, now) < 24) {
        reused = true;
        source = 'graphql';
        viewer = { login: user, id: prevV2.viewer_id, created_at: prevV2.account_created_at, orgs: prevV2.orgs ?? [] };
        fresh = prevV2.repos.filter((r) => r.status !== 'unreachable');
      } else {
        try {
          const inv = await graphqlInventory(client, { prevRepos: prevV2?.repos ?? [], includeForks });
          if (inv.viewer.login.toLowerCase() === String(user).toLowerCase()) {
            viewer = inv.viewer;
            source = 'graphql';
            fresh = inv.nodes.map((n) => repoFromGraphql(n, user));
          } else {
            warnings.push(`signed in as ${inv.viewer.login}, not ${user} — public repos of ${user} only`);
          }
        } catch (e) {
          if (e.rateLimited) throw e;
          warnings.push(`GraphQL inventory failed (${e.message}) — used the REST list instead`);
        }
      }
    } else {
      warnings.push(`no GitHub token — public repos only; run \`gh auth login\` as ${user} to include private and org repos`);
    }

    if (!fresh) {
      // REST fallback: /user/repos when the token is the user's, else the public list.
      let login = null;
      if (client.authenticated) { try { login = (await client.restJson('user')).login; } catch { login = null; } }
      const prevById = new Map((prev?.repos ?? []).map((r) => [r.id, r]));
      let budget = readmes;
      const scan = await scanGithub({
        user, includeForks, includePrivate, login, api: (p) => client.restJson(p),
        needEvidence: (e) => {
          const p = prevById.get(e.id);
          if (e.private && !settings.private_evidence) return false;
          if (p && p.evidence_stamp === stampOf(e) && p.evidence && fs.existsSync(path.join(P.dir, p.evidence))) return false;
          return budget-- > 0;
        },
      });
      source = scan.includes_private ? 'rest' : 'rest-public';
      fresh = scan.repos.map((r) => {
        if (r.readme_raw !== undefined || r.readme !== undefined) restEvidence.set(r.id, { readme_text: r.readme_raw ?? null, head_oid: null });
        const { readme, readme_raw, live_urls, showcase_urls, ...rest } = r;
        return rest;
      });
    }

    fresh = fresh.filter((r) => (includeForks || !r.fork) && (includePrivate || !r.private));
    const includesPrivate = source === 'graphql' || source === 'rest' ? includePrivate : false;
    const repos = reused ? prevV2.repos.map((r) => ({ ...r })) : mergeInventory(prev?.version === 2 ? prev : null, fresh, { includesPrivate, includeForks, now });

    // ---- evidence (only for repos whose stamp changed, newest first, ≤ readmes) ----
    const ev = { fetched: 0, unchanged: 0, pending: 0, errors: 0, redactions: 0 };
    const techMap = loadTechMap();
    const evidenceOk = (r) => r.evidence && r.evidence_stamp === stampOf(r) && fs.existsSync(path.join(P.dir, r.evidence));
    const wantEvidence = repos.filter((r) => r.status === 'active' && (includeForks || !r.fork) && !(r.private && !settings.private_evidence));
    const todo = wantEvidence.filter((r) => !evidenceOk(r)).sort((a, b) => String(b.pushed_at).localeCompare(String(a.pushed_at)));
    ev.unchanged = wantEvidence.length - todo.length;
    const writeEvidence = (r, raw) => {
      const doc = buildEvidence(r, raw, { user, cleanReadme, extractUrls, techMap, now });
      const rel = path.join('evidence', evidenceFileName(r.id));
      writeJson(path.join(P.dir, rel), doc);
      Object.assign(r, { evidence: rel, evidence_stamp: stampOf(r), live_urls: doc.live_urls, showcase_urls: doc.showcase_urls,
        stack: doc.stack.map((s) => s.name), commit_share: doc.commits ?? r.commit_share ?? null });
      if (raw.head_oid && !r.head_oid) r.head_oid = raw.head_oid;
      delete r.evidence_errors;
      ev.fetched++;
      if (doc.redactions) { ev.redactions += doc.redactions; warnings.push(`${doc.redactions} likely secret(s) redacted from ${r.private ? 'a private repo' : r.full_name} — rotate them if real`); }
    };
    const failed = (r, e) => {
      ev.errors++;
      r.evidence_errors = (r.evidence_errors ?? 0) + 1;
      if (r.evidence_errors >= 3) r.evidence_stamp = stampOf(r); // give up until the repo changes
      r.evidence_error = String(e?.message ?? e).slice(0, 200);
    };
    if (source === 'graphql') {
      const batch = todo.slice(0, readmes);
      let limited = false;
      await pool(chunk(batch, 2), 3, async (pair) => {
        if (limited) return;
        let res;
        try { res = await fetchEvidenceBatch(client, pair, { viewerId: viewer?.id }); } catch (e) {
          if (e.rateLimited) { limited = true; return; }
          res = new Map();
          for (const r of pair) {
            try { res.set(r.id, (await fetchEvidenceBatch(client, [r], { viewerId: viewer?.id })).get(r.id)); } catch (e2) { res.set(r.id, { error: e2.message }); }
          }
        }
        for (const r of pair) {
          const raw = res.get(r.id);
          if (!raw || raw.error) failed(r, raw?.error ?? 'no data'); else writeEvidence(r, raw);
        }
      });
      if (limited) warnings.push('rate limited — evidence refresh stopped early');
    } else {
      for (const r of todo) { const raw = restEvidence.get(r.id); if (raw) writeEvidence(r, raw); }
    }
    ev.pending = wantEvidence.filter((r) => !evidenceOk(r)).length;

    // ---- warnings: scopes, org coverage ----
    warnings.push(...scopeNotes(client.scopes));
    if (source === 'graphql') {
      const owners = new Set(repos.filter((r) => r.status === 'active').map((r) => r.owner.toLowerCase()));
      for (const org of viewer?.orgs ?? []) {
        if (!owners.has(org.toLowerCase())) warnings.push(`org ${org} returned no repos — SSO authorisation or org approval likely needed (https://github.com/settings/connections/applications)`);
      }
    }

    const data = {
      version: 2, user, viewer_id: viewer?.id ?? prevV2?.viewer_id ?? null, account_created_at: viewer?.created_at ?? prevV2?.account_created_at ?? null,
      scanned_at: now, inventory_at: reused ? prevV2.inventory_at : now, source, includes_private: includesPrivate,
      scopes: client.scopes ?? prevV2?.scopes ?? null, orgs: viewer?.orgs ?? prevV2?.orgs ?? [], settings,
      warnings: [...new Set(warnings)],
      counts: {
        repos: repos.filter((r) => r.status === 'active').length, private: repos.filter((r) => r.status === 'active' && r.private).length,
        not_owned: repos.filter((r) => r.status === 'active' && !r.owned).length, unreachable: repos.filter((r) => r.status === 'unreachable').length,
      },
      repos,
    };

    // ---- diff → inbox, renames applied ----
    const changes = reused ? [] : diffInventories(prev, data);
    const renames = changes.filter((c) => c.kind === 'renamed').map((c) => ({ from: c.from, to: c.repo }));
    const applied = applyRenames(ws, renames, now);
    for (const c of changes) {
      if (c.kind === 'renamed') { c.status = 'accepted'; c.note = applied.count ? `profile links rewritten (${applied.count} in total); backup profile.before-rename.yaml` : 'no profile links pointed at the old name'; }
    }
    const probe = safeJson(P.probe, {});
    const { inbox, added } = updateInbox(safeJson(P.inbox, { version: 1, items: [] }), changes, { since: prev?.scanned_at ?? null, now, announced: probe.announced ?? {} });

    // ---- contributions ----
    let contrib = null;
    const prevContrib = safeJson(P.contributions);
    if (source === 'graphql' && opts.contributions !== false && data.account_created_at) {
      const due = !reused || !prevContrib || hoursBetween(prevContrib.updated_at, now) >= 6;
      if (due) {
        try {
          contrib = await fetchContributions(client, { user, createdAt: data.account_created_at, prev: prevContrib, repos, now });
          writeJson(P.contributions, contrib);
        } catch (e) { data.warnings.push(`contributions not refreshed: ${e.message}`); }
      } else if (prevContrib) {
        prevContrib.team_repos = teamRepos(repos, prevContrib.merged_prs);
        writeJson(P.contributions, prevContrib);
      }
    }

    writeJson(P.repos, data);
    writeJson(P.inbox, inbox);
    writeJson(P.etags, etags);
    if (!reused || !fs.existsSync(path.join(P.snapshots, `${now.slice(0, 10)}.json`))) writeSnapshot(ws, data, now);

    return {
      status: 'ok', user, source, includes_private: includesPrivate, inventory: reused ? 'unchanged (304)' : 'refreshed',
      repos: data.counts.repos, private: data.counts.private, not_owned: data.counts.not_owned, unreachable: data.counts.unreachable,
      evidence: ev,
      changes: changes.map((c) => ({ kind: c.kind, repo: c.repo, ...(c.from ? { from: c.from } : {}) })),
      inbox: { added: added.length, pending: inbox.items.filter((i) => i.status === 'pending').length },
      renames_applied: applied.count,
      contributions: contrib ? { windows: contrib.windows.length, merged_prs_elsewhere: contrib.merged_prs.length, team_repos: contrib.team_repos.length } : prevContrib ? 'unchanged' : null,
      requests: { ...client.stats },
      rate_remaining: client.rate?.remaining ?? null,
      warnings: data.warnings,
      written: P.dir,
    };
  } finally {
    try { fs.rmSync(P.lock, { force: true }); } catch { /* ignore */ }
  }
}

// ---------- probe (§4.4) ----------

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const names = (list) => { const n = list.map((c) => c.name ?? String(c.repo).split('/').pop()); return n.length <= 3 ? n.join(', ') : `${n.slice(0, 3).join(', ')}, …`; };

/** One factual line for a set of changes, or null. */
export function changeLine(changes, since) {
  const by = (k) => changes.filter((c) => c.kind === k);
  const parts = [];
  const nw = by('new');
  if (nw.length) parts.push(`${plural(nw.length, 'new repo')} (${names(nw)})`);
  const vis = by('newly_visible');
  if (vis.length) parts.push(`${plural(vis.length, 'newly visible repo')} (${names(vis)})`);
  const up = by('updated');
  if (up.length) parts.push(`${up.length} updated${up.length <= 3 ? ` (${names(up)})` : ''}`);
  const rn = by('renamed');
  if (rn.length) parts.push(`${plural(rn.length, 'rename')} (${rn.map((c) => `${String(c.from).split('/').pop()} → ${c.name}`).slice(0, 2).join(', ')})`);
  const ar = by('archived');
  if (ar.length) parts.push(`${ar.length} archived`);
  const vc = by('visibility_changed');
  if (vc.length) parts.push(`${plural(vc.length, 'visibility change')}`);
  const un = by('unreachable');
  if (un.length) parts.push(`${un.length} no longer reachable`);
  if (!parts.length) return null;
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return `dossier: ${list} on GitHub${since ? ` since ${fmtDay(since)}` : ''} — say "dossier sync" to review.`;
}

/** Compare the probe's top-N list with the cache → changes (REST objects). */
export function probeChanges(list, cache) {
  const byId = new Map((cache?.repos ?? []).filter((r) => r.id).map((r) => [r.id, r]));
  const byName = new Map((cache?.repos ?? []).map((r) => [String(r.full_name ?? `${cache.user}/${r.name}`).toLowerCase(), r]));
  const out = [];
  for (const r of list ?? []) {
    const p = byId.get(r.node_id) ?? byName.get(String(r.full_name).toLowerCase());
    const base = { repo_id: r.node_id, repo: r.full_name, name: r.name };
    if (!p) {
      if (r.fork) continue;
      out.push({ kind: cache?.scanned_at && r.created_at > cache.scanned_at ? 'new' : 'newly_visible', ...base });
      continue;
    }
    if (p.full_name && p.full_name !== r.full_name) out.push({ kind: 'renamed', ...base, from: p.full_name });
    const n = p.pushed_at && String(p.pushed_at).length <= 10 ? 10 : 30;
    if (r.pushed_at && p.pushed_at && String(r.pushed_at).slice(0, n) > String(p.pushed_at).slice(0, n) && !p.profile_readme) out.push({ kind: 'updated', ...base });
  }
  return out;
}

export function spawnBackgroundSync(ws) {
  const P = githubPaths(ws);
  fs.mkdirSync(P.dir, { recursive: true });
  try { if (fs.existsSync(P.log) && fs.statSync(P.log).size > 1e6) fs.writeFileSync(P.log, ''); } catch { /* ignore */ }
  const fd = fs.openSync(P.log, 'a');
  const child = spawn(process.execPath, [CLI, 'github', 'sync', '--quiet'], {
    detached: true, stdio: ['ignore', fd, fd], env: { ...process.env, DOSSIER_WORKSPACE: ws },
  });
  child.unref();
  fs.closeSync(fd);
  return child.pid;
}

/**
 * Session probe. Silent (line null) unless something changed. Throttled (30 min) for the
 * network part; offline/errors → silent. opts: {workspace, client?, now?, force?,
 * spawnSync?(ws), throttleMin?}. Returns {status, line, spawned, requests}.
 */
export async function probeGithub(opts) {
  const ws = opts.workspace;
  const now = opts.now ?? iso(Date.now());
  if (!ws || !fs.existsSync(ws)) return { status: 'no-workspace', line: null };
  const { profile, prefs } = readWorkspaceBits(ws);
  if (!profile) return { status: 'no-profile', line: null };
  if (String(prefs?.github_sync ?? '').toLowerCase() === 'off') return { status: 'off', line: null };
  const P = githubPaths(ws);
  const cache = safeJson(P.repos);
  const user = profile.personal?.github ?? cache?.user;
  if (!user) return { status: 'no-user', line: null };
  const state = safeJson(P.probe, {});
  state.announced ??= {};
  state.lines ??= [];
  const doSpawn = opts.spawnSync ?? spawnBackgroundSync;
  let status = 'unchanged';
  let spawned = false;
  let changes = [];
  let client = null;

  const throttled = !opts.force && state.last_probe_at && (new Date(now) - new Date(state.last_probe_at)) / 6e4 < (opts.throttleMin ?? PROBE_THROTTLE_MIN);
  if (throttled) status = 'throttled';
  else {
    state.last_probe_at = now;
    if (!cache) {
      if (!lockActive(ws)) { doSpawn(ws); spawned = true; }
      status = 'first-sync';
    } else {
      try {
        client = opts.client ?? createClient({ token: resolveToken().token, timeoutMs: 4000 });
        const self = client.authenticated && cache.includes_private;
        const url = self ? `user/repos?sort=pushed&per_page=5&${AFFILIATION}` : `users/${user}/repos?sort=pushed&per_page=5`;
        const etags = safeJson(P.etags, {});
        const r = await client.rest(url, { etag: etags[url]?.etag });
        if (r.status === 200) {
          if (r.etag) { etags[url] = { etag: r.etag, at: now }; writeJson(P.etags, etags); }
          changes = probeChanges(r.data, cache);
          if (changes.length) {
            status = 'changed';
            if (!lockActive(ws)) { doSpawn(ws); spawned = true; }
          }
        } else status = 'not-modified';
      } catch { status = 'offline'; }
    }
  }

  // Pending inbox items (e.g. from the daily sync) that no line has mentioned yet.
  const inbox = safeJson(P.inbox);
  const fresh = changes.filter((c) => !state.announced[`${c.kind}:${c.repo_id}`] || c.kind === 'updated');
  const freshKeys = new Set(fresh.map((c) => `${c.kind}:${c.repo_id}`));
  const unannounced = (inbox?.items ?? []).filter((i) => i.status === 'pending' && !i.announced_at && !freshKeys.has(`${i.kind}:${i.repo_id}`));
  const all = [...fresh, ...unannounced];
  const since = unannounced.length && !fresh.length ? unannounced.map((i) => i.since).filter(Boolean).sort()[0] ?? cache?.scanned_at : cache?.scanned_at;
  let line = changeLine(all, since);
  const h = line ? shortHash(line) : null;
  if (line && state.lines.includes(h)) line = null;
  if (line) {
    state.lines = [...state.lines, h].slice(-50);
    for (const c of all) state.announced[`${c.kind}:${c.repo_id}`] = now;
    const keys = Object.entries(state.announced).sort((a, b) => b[1].localeCompare(a[1])).slice(0, 500);
    state.announced = Object.fromEntries(keys);
    if (unannounced.length) {
      for (const i of unannounced) i.announced_at = now;
      writeJson(P.inbox, inbox);
    }
  }
  try { writeJson(P.probe, state); } catch { /* read-only workspace: stay silent */ }
  return { status, line, spawned, requests: client ? { ...client.stats } : { rest: 0, graphql: 0, not_modified: 0, errors: 0 } };
}

/** SessionStart hook output (JSON) for a probe result, or '' to stay silent. */
export function hookOutput(result) {
  if (!result?.line) return '';
  return JSON.stringify({ systemMessage: result.line, hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: result.line } });
}

// ---------- digest, purge ----------

const KIND_LABEL = { new: 'new', newly_visible: 'newly visible', renamed: 'renamed', updated: 'updated', archived: 'archived', visibility_changed: 'visibility', unreachable: 'unreachable' };

export function digest(ws) {
  const P = githubPaths(ws);
  const data = safeJson(P.repos);
  const inbox = safeJson(P.inbox, { items: [] });
  const contrib = safeJson(P.contributions);
  if (!data) return 'dossier: no GitHub cache yet — run `dossier github sync`.';
  const pending = inbox.items.filter((i) => i.status === 'pending');
  const lines = [`GitHub (${data.user}) — synced ${String(data.scanned_at).slice(0, 16).replace('T', ' ')} via ${data.source}; ${data.counts?.repos ?? data.repos.length} repos`
    + ` (${data.counts?.private ?? 0} private, ${data.counts?.not_owned ?? 0} org/collaborator)${data.includes_private ? '' : ' — public only (run `gh auth login`)'}`];
  if (!pending.length) lines.push('Inbox: nothing pending.');
  else {
    lines.push(`Inbox: ${pending.length} pending (matching only until confirmed):`);
    const sym = { new: '+', newly_visible: '+', updated: '~', renamed: '→', archived: '▫', visibility_changed: '!', unreachable: '⨯' };
    for (const i of pending) {
      lines.push(`  ${sym[i.kind] ?? '·'} [${i.id}] ${KIND_LABEL[i.kind] ?? i.kind}: ${i.from ? `${i.from} → ` : ''}${i.repo}${i.private ? ' (private)' : ''}${i.owned === false ? ' (team/org)' : ''}${i.note ? ` — ${i.note}` : ''}`);
    }
  }
  const auto = inbox.items.filter((i) => i.kind === 'renamed' && i.status === 'accepted' && i.detected_at >= (data.inventory_at ?? data.scanned_at));
  for (const i of auto) lines.push(`  → renamed ${i.from} → ${i.repo} (applied automatically)`);
  if (contrib) lines.push(`Contributions: ${contrib.totals.commits} commits, ${contrib.totals.prs} PRs, ${contrib.merged_prs.length} merged PRs in others' repos, ${contrib.team_repos.length} team repos.`);
  for (const w of data.warnings ?? []) lines.push(`Note: ${w}`);
  return lines.join('\n');
}

export function purgePrivate(ws) {
  const P = githubPaths(ws);
  const data = safeJson(P.repos);
  if (!data) return { purged: 0 };
  let purged = 0;
  for (const r of data.repos) {
    if (!r.private) continue;
    if (r.evidence) { fs.rmSync(path.join(P.dir, r.evidence), { force: true }); purged++; }
    for (const k of ['evidence', 'evidence_stamp', 'live_urls', 'showcase_urls', 'stack', 'commit_share']) delete r[k];
  }
  // Orphaned evidence files of private repos (e.g. from an older cache).
  const priv = new Set(data.repos.filter((r) => r.private).map((r) => evidenceFileName(r.id)));
  if (fs.existsSync(P.evidence)) for (const f of fs.readdirSync(P.evidence)) if (priv.has(f)) { fs.rmSync(path.join(P.evidence, f), { force: true }); }
  data.settings = { ...(data.settings ?? {}), private_evidence: false };
  writeJson(P.repos, data);
  const contrib = safeJson(P.contributions);
  let prs = 0;
  if (contrib) {
    contrib.merged_prs = contrib.merged_prs.filter((p) => { if (p.private) prs++; return !p.private; });
    writeJson(P.contributions, contrib);
  }
  return { purged, private_merged_prs_removed: prs, private_evidence: false, note: 'private repo metadata is kept (needed by the private-name build check); `dossier github sync --private-evidence` re-enables evidence for private repos' };
}
