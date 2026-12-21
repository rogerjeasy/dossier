// GitHub scan helpers: URL extraction, README cleaning, the REST inventory (fallback when
// GraphQL fails or there is no token) and privacy helpers over the cache.
// The full sync (GraphQL inventory, evidence, diff, inbox, probe) lives in github-sync.mjs.
// Deterministic data gathering only — relevance and wording are the github-scout agent's job.
import fs from 'node:fs';
import path from 'node:path';
import { AFFILIATION, createClient, resolveToken } from './github-api.mjs';
import { languageShares } from './github-evidence.mjs';

const LIVE_HOSTS = [
  'vercel.app', 'netlify.app', 'onrender.com', 'run.app', 'github.io', 'cloudfront.net',
  'awsapprunner.com', 'streamlit.app', 'hf.space', 'huggingface.co/spaces', 'fly.dev',
  'railway.app', 'herokuapp.com', 'pages.dev', 'azurewebsites.net', 'web.app', 'firebaseapp.com',
];
const SHOWCASE_HOSTS = ['devpost.com', 'youtube.com', 'youtu.be', 'loom.com', 'medium.com', 'dev.to'];

/** Extract live-demo and showcase URLs from README markdown/HTML. */
export function extractUrls(text, user = null) {
  const urls = [...new Set((String(text).match(/https?:\/\/[^\s)\]"'<>`]+/g) ?? []).map((u) => u.replace(/[.,;:]+$/, '')))];
  // github.io pages count only when they are the user's own (not linked docs of other projects).
  const ownPages = (u) => !u.includes('github.io') || (user && new RegExp(`^https?://${user}\\.github\\.io`, 'i').test(u));
  const isLive = (u) => LIVE_HOSTS.some((h) => u.includes(h)) && ownPages(u)
    && !/\.(png|jpe?g|gif|svg|webp)(\?|$)/i.test(u) && !u.includes('github.com');
  const isShow = (u) => SHOWCASE_HOSTS.some((h) => u.includes(h));
  return { live: urls.filter(isLive), showcase: urls.filter(isShow) };
}

/** Strip badges, HTML and images so agents read the substance of a README. */
export function cleanReadme(md, max = 7000) {
  return String(md)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/<img[^>]*>/gi, '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

/** Normalise one REST repo object to the v2 cache shape (languages filled in later). */
export function repoFromRest(r, user) {
  const owner = r.owner?.login ?? user;
  const fullName = r.full_name ?? `${owner}/${r.name}`;
  const owned = owner.toLowerCase() === String(user).toLowerCase();
  return {
    id: r.node_id ?? null,
    database_id: r.id ?? null,
    name: r.name,
    full_name: fullName,
    owner,
    owned,
    private: Boolean(r.private),
    visibility: r.visibility ?? (r.private ? 'private' : 'public'),
    url: r.html_url ?? `https://github.com/${fullName}`,
    description: r.description ?? '',
    homepage: r.homepage || null,
    topics: r.topics ?? [],
    language: r.language ?? null,
    languages: [],
    stars: r.stargazers_count ?? 0,
    fork: Boolean(r.fork),
    archived: Boolean(r.archived),
    profile_readme: owned && r.name.toLowerCase() === String(user).toLowerCase(),
    created_at: r.created_at ?? null,
    pushed_at: r.pushed_at ?? null,
    default_branch: r.default_branch ?? null,
    head_oid: null,
    license: r.license?.spdx_id ?? null,
    viewer_permission: r.permissions ? (r.permissions.admin ? 'ADMIN' : r.permissions.push ? 'WRITE' : 'READ') : null,
    display_policy: r.private ? 'hidden' : 'link',
  };
}

/**
 * REST inventory. opts: {user, includeForks=false, includePrivate=true, readmes=25, api?, login?,
 * needEvidence?(entry, index) → bool}.
 * Signed in as `user` it lists every repo the account can see — private, org and collaborator
 * repos included (`/users/{user}/repos` returns public repos only); otherwise the public list.
 * `api(path)` / `login` are injectable for tests; by default a fetch client with the auth
 * ladder token is used. For repos where needEvidence() is true (default: the first `readmes`)
 * it reads languages (bytes) and the README into `languages` / `readme_raw`, `readme`,
 * `live_urls`, `showcase_urls`.
 * Returns {user, scanned_at, source, includes_private, repos} sorted by last push (newest first).
 */
export async function scanGithub({ user, includeForks = false, includePrivate = true, readmes = 25, api, login, needEvidence } = {}) {
  let source = 'test';
  if (!api) {
    const auth = resolveToken();
    const client = createClient({ token: auth.token });
    if (auth.token) {
      try { login = (await client.restJson('user')).login; } catch { login = null; }
    }
    source = login ? 'rest' : 'rest-public';
    api = (p) => client.restJson(p);
  }
  const self = Boolean(login) && login.toLowerCase() === String(user).toLowerCase();
  const listPath = self
    ? `user/repos?${AFFILIATION}&sort=pushed&per_page=100`
    : `users/${user}/repos?sort=pushed&per_page=100`;
  let list = [];
  for (let page = 1; page < 10; page++) {
    const batch = await api(`${listPath}&page=${page}`);
    list = list.concat(batch);
    if (batch.length < 100) break;
  }
  list = list
    .filter((r) => includeForks || !r.fork)
    .filter((r) => includePrivate || !r.private)
    .sort((a, b) => String(b.pushed_at).localeCompare(String(a.pushed_at)));

  const want = needEvidence ?? ((_e, i) => i < readmes);
  const repos = [];
  for (const [i, r] of list.entries()) {
    const entry = repoFromRest(r, user);
    if (want(entry, i)) {
      try {
        const langs = await api(`repos/${entry.full_name}/languages`);
        entry.languages = languageShares(Object.entries(langs ?? {}).map(([name, bytes]) => ({ name, bytes })));
      } catch { entry.languages = []; }
      try {
        const rm = await api(`repos/${entry.full_name}/readme`);
        const md = Buffer.from(rm.content ?? '', rm.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8');
        const urls = extractUrls(md, user);
        entry.readme_raw = md;
        entry.readme = cleanReadme(md);
        entry.live_urls = [...new Set([entry.homepage, ...urls.live].filter(Boolean))];
        entry.showcase_urls = urls.showcase;
      } catch {
        entry.readme = null;
        entry.live_urls = entry.homepage ? [entry.homepage] : [];
      }
    }
    repos.push(entry);
  }
  return { user, scanned_at: new Date().toISOString().slice(0, 10), source, includes_private: self && includePrivate, repos };
}

/**
 * Strings that must never appear on a resume or letter: for every private repo in the cache,
 * its name, full_name (owner/name) and github.com URL. Reads <workspace>/github/repos.json.
 */
export function privateRepoNames(workspace) {
  const p = path.join(workspace, 'github', 'repos.json');
  if (!fs.existsSync(p)) return [];
  let data;
  try { data = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return []; }
  const out = new Set();
  for (const r of data.repos ?? []) {
    if (!r.private) continue;
    const full = r.full_name ?? (r.owner && r.name ? `${r.owner}/${r.name}` : null);
    if (r.name) out.add(r.name);
    if (full) { out.add(full); out.add(`github.com/${full}`); out.add(`https://github.com/${full}`); }
    if (r.url) out.add(r.url);
  }
  return [...out];
}

export {
  resolveToken, createClient, scopeNotes, GithubError,
} from './github-api.mjs';
export {
  redactSecrets, parseManifest, deriveStack, languageShares, lookupTech, loadTechMap,
} from './github-evidence.mjs';
