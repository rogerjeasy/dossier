// Job board server: node:http on 127.0.0.1, one per scout folder, started detached by
// `dossier scout board SCOUT`. Same security model as the preview server: a per-session
// token on every request, JSON + X-Dossier-Token on writes, Host must be 127.0.0.1/localhost.
//   node server.mjs WORKSPACE SCOUT_DIR [--port P]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { SECURITY_HEADERS, CSP, safeEqual, send, readBody } from '../preview/server.mjs';
import { setStage } from '../ledger.mjs';
import { UserError } from '../util.mjs';
import { writeJsonAtomic } from '../preview/store.mjs';
import { scoutPaths, readRequests, addRequest, cancelRequest, setHidden, listenerAlive, ScoutError } from './store.mjs';
import { buildBoardState, boardStamp, finalPdfs, linkedApplications } from './state.mjs';
import { boardHtml } from './page.mjs';

const IDLE_MS = Number(process.env.DOSSIER_BOARD_IDLE_MS ?? 6 * 60 * 60 * 1000);
const POLL_MS = Number(process.env.DOSSIER_BOARD_POLL_MS ?? 800);

export function createBoardServer(ws, dir, { token = crypto.randomBytes(18).toString('base64url'), onIdle = null, writeSessionFile = true } = {}) {
  ws = path.resolve(ws);
  dir = path.resolve(dir);
  const P = scoutPaths(dir);
  const clients = new Set();
  let lastActivity = Date.now();
  let port = null;
  let cache = null;

  const touch = () => { lastActivity = Date.now(); };
  const state = () => {
    const stamp = boardStamp(ws, dir);
    if (!cache || cache.stamp !== stamp) cache = { stamp, state: buildBoardState(ws, dir) };
    return { ...cache.state, listening: listenerAlive(dir) };
  };
  const broadcast = (event, data) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(msg);
  };
  const hostOk = (req) => {
    const h = String(req.headers.host ?? '');
    return h === `127.0.0.1:${port}` || h === `localhost:${port}`;
  };

  /** The application folder behind a job: its latest request, else an earlier application. */
  function appFor(jobId) {
    const r = [...readRequests(dir).items].reverse().find((x) => (!x.kind || x.kind === 'generate') && x.job_id === jobId && x.app);
    if (r?.app && fs.existsSync(r.app)) return r.app;
    return linkedApplications(ws, dir).byJob.get(jobId)?.app ?? null;
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (!hostOk(req)) return send(res, 421, 'wrong host');
    const tok = url.searchParams.get('t') ?? req.headers['x-dossier-token'];
    if (!safeEqual(tok, token)) return send(res, 403, 'forbidden — open the URL printed by `dossier scout board`');
    const p = url.pathname;
    const m = req.method;
    if (p !== '/events') touch();

    if (m === 'GET' && p === '/') return send(res, 200, boardHtml({ token }), { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': CSP });
    if (m === 'GET' && p === '/api/ping') return send(res, 200, { ok: true, scout: dir, pid: process.pid });
    if (m === 'GET' && p === '/api/state') return send(res, 200, state());
    if (m === 'GET' && p === '/events') {
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
      res.write(`retry: 2000\nevent: hello\ndata: {}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return undefined;
    }
    const pm = p.match(/^\/pdf\/([A-Za-z0-9._-]+)\/(cv|letter)$/);
    if (m === 'GET' && pm) {
      const app = appFor(pm[1]);
      const file = app ? finalPdfs(app)[pm[2]] : null;
      if (!file || !fs.existsSync(file)) return send(res, 404, 'not ready');
      return send(res, 200, fs.readFileSync(file), { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${path.basename(file).replace(/[^A-Za-z0-9._-]/g, '_')}"` });
    }

    if (m === 'POST' || m === 'DELETE') {
      if (!safeEqual(req.headers['x-dossier-token'], token)) return send(res, 403, 'missing X-Dossier-Token');
      if (m !== 'DELETE' && !String(req.headers['content-type'] ?? '').startsWith('application/json')) return send(res, 415, 'JSON only');
      const body = m === 'DELETE' ? {} : await readBody(req);
      if (m === 'POST' && p === '/api/requests') {
        const r = addRequest(dir, { kind: body.kind ?? 'generate', job_id: body.job_id, job_ids: body.job_ids, letter: body.letter !== false, note: body.note ?? null, text: body.text ?? null });
        return send(res, 201, r);
      }
      const dm = p.match(/^\/api\/requests\/(q\d+)$/);
      if (m === 'DELETE' && dm) return send(res, 200, cancelRequest(dir, dm[1]));
      if (m === 'POST' && p === '/api/hide') return send(res, 200, setHidden(dir, body.job_id, body.hidden !== false));
      if (m === 'POST' && p === '/api/applied') {
        const app = appFor(String(body.job_id ?? ''));
        if (!app) throw new ScoutError('no application for this role yet', 409);
        const s = setStage(app, 'applied', { route: 'career-site' });
        cache = null;
        return send(res, 200, { stage: s.stage, app: path.basename(app) });
      }
    }
    return send(res, 404, 'not found');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      const status = Number.isInteger(e?.status) ? e.status : null;
      if (status === 413) { res.on('finish', () => req.destroy()); return send(res, 413, { error: e.message }, { Connection: 'close' }); }
      if (status || e instanceof ScoutError) return send(res, status ?? 400, { error: e.message });
      if (e instanceof UserError) return send(res, 400, { error: e.message });
      process.stderr.write(`${e.stack}\n`);
      return send(res, 500, { error: 'internal error' });
    });
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;

  let lastStamp = boardStamp(ws, dir);
  let pending = null;
  let lastListening = listenerAlive(dir);
  const timer = setInterval(() => {
    const stamp = boardStamp(ws, dir);
    if (stamp !== lastStamp) {
      if (pending !== stamp) { pending = stamp; return; } // debounce one tick
      lastStamp = stamp; pending = null; cache = null; touch();
      broadcast('refresh', { reason: 'data' });
    }
    const l = listenerAlive(dir);
    if (l !== lastListening) { lastListening = l; broadcast('listening', { listening: l }); }
    if (Date.now() - lastActivity > IDLE_MS) onIdle?.();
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
            writeJsonAtomic(P.session, { url: `http://127.0.0.1:${port}/?t=${encodeURIComponent(token)}`, port, pid: process.pid, token, scout: dir, workspace: ws,
              started_at: new Date().toISOString(), stopped_at: null, log: path.join(P.board, 'server.log') });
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
        try {
          const s = JSON.parse(fs.readFileSync(P.session, 'utf8'));
          if (s.pid === process.pid) writeJsonAtomic(P.session, { ...s, stopped_at: new Date().toISOString(), stop_reason: reason });
        } catch { /* no session file */ }
      }
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [ws, dir, ...rest] = process.argv.slice(2);
  const flag = (k) => { const i = rest.indexOf(`--${k}`); return i >= 0 ? rest[i + 1] : undefined; };
  const s = createBoardServer(ws, dir, {
    token: process.env.DOSSIER_BOARD_TOKEN || undefined,
    onIdle: () => { process.stderr.write(`${new Date().toISOString()} idle — exiting\n`); s.stop('idle').then(() => process.exit(0)); },
  });
  const shutdown = (sig) => s.stop(sig).then(() => process.exit(0));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  s.start(Number(flag('port') ?? 0)).then((port) => process.stderr.write(`${new Date().toISOString()} dossier board on 127.0.0.1:${port} pid ${process.pid}\n`))
    .catch((e) => { process.stderr.write(`listen failed: ${e.message}\n`); process.exit(1); });
}
