// Polite HTTP for careers sites. dossier reads a site's own public job API, one request at a
// time per site, with a pause between requests where the site pages slowly (Workday). When a
// site says "too many requests" (429/503) it waits as long as the site asks (Retry-After) and
// tries again a few times; when the site keeps refusing, or answers with an anti-robot check
// ("Just a moment…"), it stops and says so: BlockedError, with when to try again.
// It never tries to get past an anti-robot check, and never disguises itself as a browser.

export const UA = 'Mozilla/5.0 (compatible; dossier-scout/0.8; +https://github.com/rogerjeasy/dossier)';

const BACKOFF_S = [5, 15, 45];   // waits before the 1st, 2nd, 3rd retry when the site gives no Retry-After
const MAX_WAIT_S = 60;           // a longer Retry-After: stop now and come back later instead of blocking
const RETRY_LATER_S = { rate_limited: 15 * 60, bot_check: 60 * 60 }; // when to come back if the site doesn't say
const CHALLENGE_RE = /just a moment|cf-chl|challenge-platform|attention required|checking your browser|captcha|are you a robot|access denied/i;

export class BlockedError extends Error {
  constructor({ kind, status, host, url, retryAt }) {
    super(kind === 'bot_check'
      ? `${host} answered with an anti-robot check (HTTP ${status}); dossier does not try to get past it`
      : `${host} asked dossier to slow down (HTTP ${status}) and kept refusing; try again after ${retryAt}`);
    this.name = 'BlockedError';
    Object.assign(this, { kind, status, host, url, retryAt });
  }

  toJSON() {
    return { kind: this.kind, status: this.status, host: this.host, at: new Date().toISOString(), retry_at: this.retryAt };
  }
}

const sleepReal = (ms) => new Promise((r) => setTimeout(r, ms));
const hosts = new Map(); // host → { tail: Promise, next: epoch ms, gap: ms } — shared by every caller in this process

/** "120" or an HTTP date → seconds from now (null when absent or unreadable). */
export function retryAfterSeconds(value, now = Date.now()) {
  if (value == null || value === '') return null;
  const s = String(value).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const t = Date.parse(s);
  return Number.isFinite(t) ? Math.max(0, Math.round((t - now) / 1000)) : null;
}

async function isChallenge(r) {
  if (String(r.headers?.get?.('cf-mitigated') ?? '').toLowerCase() === 'challenge') return true;
  if (![403, 429, 503].includes(r.status)) return false;
  const type = String(r.headers?.get?.('content-type') ?? '');
  if (type && !/html|text\/plain/i.test(type)) return false;
  try { return CHALLENGE_RE.test(String(await (r.clone ? r.clone() : r).text()).slice(0, 20000)); } catch { return false; }
}

/** Wait for this host's turn: one request at a time, at least `gap` ms apart. */
function turn(host, gap, { sleep, now }) {
  const h = hosts.get(host) ?? { tail: Promise.resolve(), next: 0, gap: 0 };
  hosts.set(host, h);
  h.gap = Math.max(h.gap, gap);
  let release;
  const mine = new Promise((r) => { release = r; });
  const ready = h.tail.then(async () => {
    const wait = h.next - now();
    if (wait > 0) await sleep(wait);
  });
  h.tail = ready.then(() => mine);
  return ready.then(() => () => { h.next = now() + h.gap; release(); });
}

/**
 * fetch() with manners. ctx = { fetch, sleep?, now? }; opts.gap = ms between requests to
 * this host. Returns the Response when it is ok; throws BlockedError when the site refuses,
 * Error(HTTP n) for any other failure.
 */
export async function politeFetch(ctx, url, init = {}, { gap = 0, retries = BACKOFF_S.length } = {}) {
  const sleep = ctx.sleep ?? sleepReal;
  const now = ctx.now ?? Date.now;
  const host = new URL(url).host;
  for (let attempt = 0; ; attempt += 1) {
    const done = await turn(host, gap, { sleep, now });
    let r;
    try { r = await ctx.fetch(url, { ...init, headers: { 'User-Agent': UA, ...(init.headers ?? {}) } }); } finally { done(); }
    if (r.ok) return r;
    if (await isChallenge(r)) {
      throw new BlockedError({ kind: 'bot_check', status: r.status, host, url, retryAt: new Date(now() + RETRY_LATER_S.bot_check * 1000).toISOString() });
    }
    const asked = retryAfterSeconds(r.headers?.get?.('retry-after'), now());
    // 429 always means "slow down"; a 503 only when it says for how long (else it's an outage).
    if (r.status === 429 || (r.status === 503 && asked != null)) {
      const wait = asked ?? BACKOFF_S[Math.min(attempt, BACKOFF_S.length - 1)];
      if (attempt >= retries || wait > MAX_WAIT_S) {
        const later = Math.max(asked ?? 0, RETRY_LATER_S.rate_limited);
        throw new BlockedError({ kind: 'rate_limited', status: r.status, host, url, retryAt: new Date(now() + later * 1000).toISOString() });
      }
      // Slow down for the rest of this run too, not just this request.
      const h = hosts.get(host);
      h.gap = Math.max(h.gap * 2, 2000);
      h.next = Math.max(h.next, now() + wait * 1000);
      continue;
    }
    throw new Error(`${init.method ?? 'GET'} ${url} → HTTP ${r.status}`);
  }
}

/** For tests: forget every host's pacing state. */
export function _resetHosts() { hosts.clear(); }
