// GitHub HTTP layer: auth ladder, fetch with timeouts, conditional requests (ETags), GraphQL,
// and request counters. Read-only: only GET requests and GraphQL queries (never mutations).
import { spawnSync } from 'node:child_process';

export const API_BASE = 'https://api.github.com';
export const AFFILIATION = 'affiliation=owner,collaborator,organization_member&visibility=all';

export class GithubError extends Error {
  constructor(message, { status = 0, rateLimited = false } = {}) {
    super(message);
    this.status = status;
    this.rateLimited = rateLimited;
  }
}

/** Token from the signed-in `gh` CLI, or null (gh missing, signed out, or slow). */
export function ghToken() {
  try {
    const r = spawnSync('gh', ['auth', 'token'], { encoding: 'utf8', timeout: 3000 });
    return r.status === 0 ? r.stdout.trim() || null : null;
  } catch { return null; }
}

/**
 * Auth ladder (design §4.1): `gh auth token` → GH_TOKEN / GITHUB_TOKEN → none (public-only).
 * Never asks for a token. `gh` is injectable for tests.
 */
export function resolveToken({ env = process.env, gh = ghToken } = {}) {
  const fromGh = env.DOSSIER_GITHUB_NO_GH ? null : gh();
  if (fromGh) return { token: fromGh, source: 'gh' };
  const fromEnv = env.GH_TOKEN || env.GITHUB_TOKEN;
  if (fromEnv) return { token: fromEnv, source: 'env' };
  return { token: null, source: 'none' };
}

/** Parse the `Link` header into {next, last, …}. */
export function parseLink(header) {
  const links = {};
  for (const part of String(header ?? '').split(',')) {
    const m = part.match(/<([^>]+)>\s*;\s*rel="([^"]+)"/);
    if (m) links[m[2]] = m[1];
  }
  return links;
}

/**
 * Client over fetch. opts: {token, fetchImpl, timeoutMs, base}.
 * rest(path, {etag}) → {status, data, etag, links}; status 304 → data null.
 * graphql(query, vars) → {data, errors}; throws only when there is no data at all.
 */
export function createClient({ token = null, fetchImpl = globalThis.fetch, timeoutMs = 8000, graphqlTimeoutMs = 15000, base = API_BASE } = {}) {
  const stats = { rest: 0, graphql: 0, not_modified: 0, errors: 0 };
  const state = { scopes: null, rate: null };

  async function send(url, { method = 'GET', body, etag, accept = 'application/vnd.github+json', timeout = timeoutMs } = {}) {
    const headers = { Accept: accept, 'User-Agent': 'dossier', 'X-GitHub-Api-Version': '2022-11-28' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (etag) headers['If-None-Match'] = etag;
    if (body) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetchImpl(url, { method, headers, body, signal: AbortSignal.timeout(timeout) });
    } catch (e) {
      stats.errors++;
      throw new GithubError(`network: ${e.name === 'TimeoutError' ? 'timeout' : e.message}`);
    }
    const h = (k) => res.headers?.get?.(k) ?? null;
    const scopes = h('x-oauth-scopes');
    if (scopes != null) state.scopes = scopes.split(',').map((s) => s.trim()).filter(Boolean);
    if (h('x-ratelimit-remaining') != null) {
      state.rate = { remaining: Number(h('x-ratelimit-remaining')), limit: Number(h('x-ratelimit-limit')),
        reset: Number(h('x-ratelimit-reset')), resource: h('x-ratelimit-resource') };
    }
    if (res.status === 304) { stats.not_modified++; return { res, h }; }
    if (res.status >= 400) {
      stats.errors++;
      const limited = (res.status === 403 || res.status === 429) && (h('x-ratelimit-remaining') === '0' || h('retry-after') != null);
      let msg = `HTTP ${res.status}`;
      try { const j = await res.json(); if (j?.message) msg += `: ${j.message}`; } catch { /* body not JSON */ }
      throw new GithubError(`${method} ${url.replace(base, '')}: ${msg}`, { status: res.status, rateLimited: limited });
    }
    return { res, h };
  }

  const urlOf = (p) => (/^https?:/.test(p) ? p : `${base}/${String(p).replace(/^\//, '')}`);

  return {
    authenticated: Boolean(token),
    stats,
    get scopes() { return state.scopes; },
    get rate() { return state.rate; },

    async rest(path, { etag } = {}) {
      stats.rest++;
      const { res, h } = await send(urlOf(path), { etag });
      if (res.status === 304) return { status: 304, data: null, etag, links: {} };
      return { status: res.status, data: await res.json(), etag: h('etag'), links: parseLink(h('link')) };
    },

    /** Plain JSON GET (the `api(path)` shape scanGithub expects). */
    async restJson(path) { return (await this.rest(path)).data; },

    async graphql(query, variables = {}) {
      if (!token) throw new GithubError('GraphQL needs a token');
      stats.graphql++;
      const { res } = await send(`${base}/graphql`, { method: 'POST', body: JSON.stringify({ query, variables }), timeout: graphqlTimeoutMs });
      const j = await res.json();
      if (!j.data) throw new GithubError(`GraphQL: ${(j.errors ?? []).map((e) => e.message).join('; ') || 'no data'}`);
      return { data: j.data, errors: j.errors ?? [] };
    },
  };
}

/** Notes about missing scopes (classic OAuth tokens only; fine-grained tokens send no header). */
export function scopeNotes(scopes) {
  if (!scopes) return [];
  const has = (s) => scopes.includes(s) || (s === 'read:org' && scopes.includes('admin:org'));
  const notes = [];
  if (!has('repo')) notes.push('token lacks the `repo` scope — private repos are not visible (gh auth refresh -h github.com -s repo)');
  if (!has('read:org')) notes.push('token lacks `read:org` — organisation repos may be missing (gh auth refresh -h github.com -s read:org)');
  return notes;
}
