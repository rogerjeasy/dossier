// Live preview server: node:http on 127.0.0.1, one per application, started detached by
// `dossier preview APP`. Every request needs the per-session token (?t=… or X-Dossier-Token);
// writes also need JSON + the token header, so other local pages cannot post to it.
//   node server.mjs APP [--port P] [--token T]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  readFeedback, writeSession, readSession, feedbackPath, previewDir, addItem, updateItem, deleteItem,
  setDecision, submit, approve, FeedbackError,
} from './store.mjs';
import { buildState, buildStamp } from './state.mjs';
import { pageHtml } from './page.mjs';
import { approveAndFinalize } from '../finalize.mjs';

export const MAX_BODY = 64 * 1024;
const IDLE_MS = Number(process.env.DOSSIER_PREVIEW_IDLE_MS ?? 2 * 60 * 60 * 1000);
const POLL_MS = Number(process.env.DOSSIER_PREVIEW_POLL_MS ?? 700);

export const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
export const CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const data = isBuf || typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': isBuf ? 'application/octet-stream' : typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', ...headers });
  res.end(data);
}

export function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooBig = false;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { if (!tooBig) { tooBig = true; reject(new FeedbackError('request body too large', 413)); } return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooBig) return;
      if (!size) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new FeedbackError('body must be JSON')); }
    });
    req.on('error', reject);
  });
}

/**
 * Create (not start) the server. Returns {server, start(port) → Promise<port>, stop()}.
 * opts: {token, onIdle}
 */
export function createPreviewServer(app, { token = crypto.randomBytes(18).toString('base64url'), onIdle = null, writeSessionFile = true } = {}) {
  app = path.resolve(app);
  let lastActivity = Date.now();
  const clients = new Set();
  let cache = null; // {stamp, round, state}
  let port = null;
  let approving = false;

  const touch = () => { lastActivity = Date.now(); };
  const imageFor = (doc, n, file, key) => `/img/${doc}-${n}.png?t=${encodeURIComponent(token)}&v=${key}`;

  async function state() {
    const stamp = buildStamp(app);
    const fb = readFeedback(app);
    if (!cache || cache.stamp !== stamp || cache.round !== fb.round) {
      cache = { stamp, round: fb.round, state: await buildState(app, { imageFor }) };
    }
    return { ...cache.state, round: fb.round, feedback: fb };
  }

  function broadcast(event, data) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(msg);
  }

  function hostOk(req) {
    const h = String(req.headers.host ?? '');
    return h === `127.0.0.1:${port}` || h === `localhost:${port}`;
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (!hostOk(req)) return send(res, 421, 'wrong host');
    const tok = url.searchParams.get('t') ?? req.headers['x-dossier-token'];
    if (!safeEqual(tok, token)) return send(res, 403, 'forbidden — open the URL printed by `dossier preview`');
    const p = url.pathname;
    const m = req.method;
    if (p !== '/events') touch();

    if (m === 'GET' && p === '/') {
      return send(res, 200, pageHtml({ mode: 'live', token }), { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP });
    }
    if (m === 'GET' && p === '/api/ping') return send(res, 200, { ok: true, app, pid: process.pid, round: readFeedback(app).round });
    if (m === 'GET' && p === '/api/state') return send(res, 200, await state());
    if (m === 'GET' && p === '/api/feedback') return send(res, 200, readFeedback(app));
    if (m === 'GET' && p.startsWith('/files/')) {
      // Only the final files of this approval, by exact name: PDFs open in the browser, the
      // shareable page downloads (it is opened from disk, not from this server).
      const name = decodeURIComponent(p.slice('/files/'.length));
      const fin = readFeedback(app).finalized;
      if (!fin?.files?.includes(name) || name !== path.basename(name)) return send(res, 404, 'not found');
      const file = path.join(app, name);
      if (!fs.existsSync(file)) return send(res, 404, 'not found');
      const pdf = name.endsWith('.pdf');
      return send(res, 200, fs.readFileSync(file), {
        'Content-Type': pdf ? 'application/pdf' : 'application/octet-stream',
        'Content-Disposition': `${pdf && !url.searchParams.has('download') ? 'inline' : 'attachment'}; filename="${name.replace(/[^\w.-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      });
    }
    if (m === 'GET' && p.startsWith('/img/')) {
      const mm = p.match(/^\/img\/(cv|letter)-(\d{1,2})\.png$/);
      if (!mm) return send(res, 404, 'not found');
      const dir = path.join(previewDir(app), 'pages');
      const file = fs.existsSync(dir) && fs.readdirSync(dir).find((f) => {
        const fm = f.match(/^(cv|letter)-(\d+)\.png$/);
        return fm && fm[1] === mm[1] && Number(fm[2]) === Number(mm[2]);
      });
      if (!file) return send(res, 404, 'not found');
      return send(res, 200, fs.readFileSync(path.join(dir, file)), { 'Content-Type': 'image/png' });
    }
    if (m === 'GET' && p === '/events') {
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
      res.write(`retry: 2000\nevent: hello\ndata: ${JSON.stringify({ round: readFeedback(app).round })}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return undefined;
    }

    if (m === 'POST' || m === 'PATCH' || m === 'DELETE') {
      // Writes: JSON only, token in a header (a cross-site form or no-cors fetch cannot set either).
      if (!safeEqual(req.headers['x-dossier-token'], token)) return send(res, 403, 'missing X-Dossier-Token');
      if (m !== 'DELETE' && !String(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, 'JSON only');
      const body = m === 'DELETE' ? {} : await readBody(req);
      if (m === 'POST' && p === '/api/items') return send(res, 201, addItem(app, { ...body, source: 'page' }));
      const im = p.match(/^\/api\/items\/(r\d+-\d+)$/);
      if (im && m === 'PATCH') return send(res, 200, updateItem(app, im[1], body, { source: 'page' }));
      if (im && m === 'DELETE') return send(res, 200, deleteItem(app, im[1], { source: 'page' }));
      if (m === 'POST' && p === '/api/decision') return send(res, 200, setDecision(app, body.key, body.decision ?? null));
      if (m === 'POST' && p === '/api/submit') return send(res, 200, submit(app));
      if (m === 'POST' && p === '/api/approve') {
        // One click: approve and make the final files here, so nothing waits on the terminal.
        if (approving) return send(res, 409, { error: 'already finalising' });
        approving = true;
        try { readFeedback(app); return send(res, 200, await approveAndFinalize(app, { by: 'page' })); } finally { approving = false; }
      }
    }
    return send(res, 404, 'not found');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (e instanceof FeedbackError) {
        // An oversized body: answer, then drop the connection instead of reading the rest.
        if (e.status === 413) { res.on('finish', () => req.destroy()); send(res, 413, { error: e.message }, { Connection: 'close' }); }
        else send(res, e.status, { error: e.message });
      }
      else { process.stderr.write(`${e.stack}\n`); send(res, 500, { error: 'internal error' }); }
    });
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;

  // Watch for new builds (check.json mtime) and round/feedback changes.
  let lastStamp = buildStamp(app);
  let lastFb = null;
  let lastRound = readFeedback(app).round;
  let pendingStamp = null;
  const fbMtime = () => { try { return fs.statSync(feedbackPath(app)).mtimeMs; } catch { return 0; } };
  lastFb = fbMtime();
  const timer = setInterval(() => {
    const stamp = buildStamp(app);
    if (stamp !== lastStamp) {
      // Debounce one tick so a build that writes several files is seen once.
      if (pendingStamp !== stamp) { pendingStamp = stamp; return; }
      lastStamp = stamp; pendingStamp = null; cache = null; touch();
      broadcast('reload', { reason: 'build', round: readFeedback(app).round });
    }
    const fm = fbMtime();
    if (fm !== lastFb) {
      lastFb = fm; touch();
      const fb = readFeedback(app);
      if (fb.round !== lastRound) { lastRound = fb.round; cache = null; broadcast('reload', { reason: 'round', round: fb.round }); }
      else broadcast('feedback', { round: fb.round, state: fb.state, items: fb.items.length });
    }
    if (Date.now() - lastActivity > IDLE_MS) { onIdle?.(); }
  }, POLL_MS);
  timer.unref();
  const keepalive = setInterval(() => { for (const res of clients) res.write(': keepalive\n\n'); }, 25000);
  keepalive.unref();

  return {
    server,
    token,
    get port() { return port; },
    get url() { return `http://127.0.0.1:${port}/?t=${encodeURIComponent(token)}`; },
    start(p = 0) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(p, '127.0.0.1', () => {
          port = server.address().port;
          if (writeSessionFile) {
            const prev = readSession(app) ?? {};
            writeSession(app, {
              url: `http://127.0.0.1:${port}/?t=${encodeURIComponent(token)}`, port, pid: process.pid, round: readFeedback(app).round,
              token, app, started_at: new Date().toISOString(), stopped_at: null, log: path.join(previewDir(app), 'server.log'),
              ...(prev.opened ? { opened: prev.opened } : {}),
            });
          }
          resolve(port);
        });
      });
    },
    stop(reason = 'stopped') {
      clearInterval(timer); clearInterval(keepalive);
      for (const res of clients) { try { res.end(); } catch { /* closed */ } }
      clients.clear();
      if (writeSessionFile) {
        const s = readSession(app);
        if (s && s.pid === process.pid) writeSession(app, { ...s, stopped_at: new Date().toISOString(), stop_reason: reason });
      }
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

// ---------------------------------------------------------------- run as a detached process

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [app, ...rest] = process.argv.slice(2);
  const flag = (k) => { const i = rest.indexOf(`--${k}`); return i >= 0 ? rest[i + 1] : undefined; };
  const s = createPreviewServer(app, {
    token: process.env.DOSSIER_PREVIEW_TOKEN || undefined,
    onIdle: () => { process.stderr.write(`${new Date().toISOString()} idle for ${IDLE_MS} ms — exiting\n`); s.stop('idle').then(() => process.exit(0)); },
  });
  const shutdown = (sig) => s.stop(sig).then(() => process.exit(0));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  // Render once before listening so the first page load is instant.
  buildState(path.resolve(app), { imageFor: () => null }).catch((e) => process.stderr.write(`prerender: ${e.message}\n`));
  s.start(Number(flag('port') ?? 0)).then((port) => process.stderr.write(`${new Date().toISOString()} dossier preview on 127.0.0.1:${port} pid ${process.pid}\n`))
    .catch((e) => { process.stderr.write(`listen failed: ${e.message}\n`); process.exit(1); });
}
