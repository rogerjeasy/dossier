// `dossier preview …` — live browser preview with change requests from the page and the terminal.
// Command modules export {help, commands}; dossier.mjs merges them.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { UserError, readJsonIf } from '../lib/util.mjs';
import { parseFlags, out, appDir } from '../lib/cli.mjs';
import {
  previewDir, sessionPath, feedbackPath, readSession, writeSession, readFeedback, pidAlive, addItem, replyItem,
  nextRound, approve, waitResult, FeedbackError, resetStaleApproval,
} from '../lib/preview/store.mjs';
import { buildState } from '../lib/preview/state.mjs';
import { pageHtml } from '../lib/preview/page.mjs';

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'preview', 'server.mjs');

export const help = `  preview APP [--port P] [--no-open]
                                 live preview in your default browser (ATS view, keyword
                                 overlay, change requests) → APP/preview/session.json
  preview wait APP [--timeout S] block until the page sends changes or approves; print items
  preview add APP --text "…" [--entry REF] [--bullet ID] [--kind comment|edit]
                                 record a terminal request (shown on the page)
  preview reply APP --id ID --text "…"   answer a request on the page
  preview round APP              a new build landed: reload the page, round+1
  preview approve APP            record approval given in the terminal
  preview status APP             session + feedback summary
  preview stop APP               stop the server
  preview export APP             static shareable APP/dossier.html (no server, no edit controls)`;

async function ping(session, timeoutMs = 1500) {
  if (!session?.port || !session?.token) return null;
  try {
    const r = await fetch(`http://127.0.0.1:${session.port}/api/ping?t=${encodeURIComponent(session.token)}`, { signal: AbortSignal.timeout(timeoutMs) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

async function running(dir) {
  const s = readSession(dir);
  if (!s || s.stopped_at || !pidAlive(s.pid)) return null;
  const p = await ping(s);
  return p && path.resolve(p.app) === path.resolve(dir) && p.pid === s.pid ? s : null;
}

export function openBrowser(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]]
      : ['xdg-open', [url]];
  try {
    const c = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    c.on('error', () => {});
    c.unref();
    return true;
  } catch { return false; }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function publicSession(s, extra = {}) {
  return { url: s.url, port: s.port, pid: s.pid, round: s.round, session: sessionPath(s.app), feedback: feedbackPath(s.app), ...extra };
}

function feedbackError(fn) {
  try { return fn(); } catch (e) {
    if (e instanceof FeedbackError) throw new UserError(e.message);
    throw e;
  }
}

async function start(args) {
  const { flags, pos } = parseFlags(args);
  const dir = appDir(pos[0]);
  const check = readJsonIf(path.join(dir, 'check.json'));
  if (!check) throw new UserError('check.json missing — run `dossier build` first');
  if (!check.pass) throw new UserError('the CV has not passed its checks — the preview only shows passing builds');
  const noOpen = Boolean(flags['no-open']);
  // Reopening after a rebuild: an approval given on an older build must not carry over.
  const reset = fs.existsSync(feedbackPath(dir)) ? feedbackError(() => resetStaleApproval(dir)) : false;
  const live = await running(dir);
  if (live) {
    const opened = noOpen ? false : openBrowser(live.url);
    return out(publicSession(readSession(dir) ?? live, { reused: true, opened, ...(reset ? { stale_approval_reset: true } : {}) }));
  }
  fs.mkdirSync(previewDir(dir), { recursive: true });
  if (!fs.existsSync(feedbackPath(dir))) feedbackError(() => initFeedback(dir));
  const log = path.join(previewDir(dir), 'server.log');
  const fd = fs.openSync(log, 'a');
  const args2 = [SERVER, dir];
  if (flags.port) args2.push('--port', String(Number(flags.port)));
  const child = spawn(process.execPath, args2, { detached: true, stdio: ['ignore', fd, fd], env: process.env });
  child.unref();
  fs.closeSync(fd);
  const deadline = Date.now() + 15000;
  let s = null;
  while (Date.now() < deadline) {
    await wait(150);
    const cur = readSession(dir);
    if (cur?.pid === child.pid && !cur.stopped_at && await ping(cur)) { s = cur; break; }
    if (child.exitCode !== null || !pidAlive(child.pid)) break;
  }
  if (!s) {
    const tail = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').slice(-5).join('\n') : '';
    throw new UserError(`preview server did not start${tail ? `:\n${tail}` : ''}`);
  }
  const opened = noOpen ? false : openBrowser(s.url);
  writeSession(dir, { ...s, opened });
  out(publicSession(readSession(dir) ?? s, { reused: false, opened, log, ...(reset ? { stale_approval_reset: true } : {}) }));
}

function initFeedback(dir) {
  // First start: an empty feedback file at round 1.
  const p = feedbackPath(dir);
  if (!fs.existsSync(p)) fs.writeFileSync(p, `${JSON.stringify(readFeedback(dir), null, 2)}\n`);
}

export const commands = {
  async preview(args) {
    const [sub, ...rest] = args;
    const subs = {
      async wait(a) {
        const { flags, pos } = parseFlags(a);
        const dir = appDir(pos[0]);
        const timeout = Number(flags.timeout ?? 0) * 1000;
        const t0 = Date.now();
        let lastAlive = Date.now();
        for (;;) {
          // An approval for an older build is not an answer: open a new round and keep waiting.
          if (feedbackError(() => resetStaleApproval(dir))) { await wait(200); continue; }
          const f = readFeedback(dir);
          if (f.state === 'submitted' || f.state === 'approved') return out(waitResult(f));
          if (timeout && Date.now() - t0 >= timeout) return out(waitResult(f, { timeout: true }));
          const s = readSession(dir);
          if (s && pidAlive(s.pid) && !s.stopped_at) lastAlive = Date.now();
          else if (Date.now() - lastAlive > 3000) return out(waitResult(f, { stopped: true, note: 'preview server is not running' }));
          await wait(500);
        }
      },
      add(a) {
        const { flags, pos } = parseFlags(a);
        const dir = appDir(pos[0]);
        if (typeof flags.text !== 'string') throw new UserError('--text "…" is required');
        const kind = flags.kind ?? 'comment';
        const doc = flags.doc ?? (flags.entry === 'letter' ? 'letter' : 'cv');
        const item = feedbackError(() => addItem(dir, { source: 'terminal', kind, text: flags.text,
          target: { doc, entry_id: typeof flags.entry === 'string' ? flags.entry : null, bullet_id: typeof flags.bullet === 'string' ? flags.bullet : null } }));
        out({ added: item, state: readFeedback(dir).state });
      },
      reply(a) {
        const { flags, pos } = parseFlags(a);
        const dir = appDir(pos[0]);
        if (!flags.id || typeof flags.text !== 'string') throw new UserError('--id ID and --text "…" are required');
        out({ replied: feedbackError(() => replyItem(dir, String(flags.id), flags.text)) });
      },
      round(a) {
        const dir = appDir(parseFlags(a).pos[0]);
        const f = feedbackError(() => nextRound(dir));
        const check = readJsonIf(path.join(dir, 'check.json'));
        const s = readSession(dir);
        out({ round: f.round, state: f.state, url: s?.url ?? null, running: Boolean(s && !s.stopped_at && pidAlive(s.pid)),
          ...(check?.pass ? {} : { warning: 'check.json does not pass — the page will wait for a passing build' }) });
      },
      approve(a) {
        const dir = appDir(parseFlags(a).pos[0]);
        const f = feedbackError(() => approve(dir, { by: 'terminal' }));
        out({ state: f.state, round: f.round, approved_at: f.approved_at });
      },
      async status(a) {
        const dir = appDir(parseFlags(a).pos[0]);
        const s = readSession(dir);
        const live = await running(dir);
        const f = readFeedback(dir);
        out({ running: Boolean(live), url: s?.url ?? null, pid: s?.pid ?? null, round: f.round, state: f.state, items: f.items.length,
          previous_rounds: f.previous.length, stopped_at: s?.stopped_at ?? null });
      },
      async stop(a) {
        const dir = appDir(parseFlags(a).pos[0]);
        const s = readSession(dir);
        if (!s) return out({ stopped: false, note: 'no preview session' });
        const live = await running(dir);
        if (live) {
          try { process.kill(s.pid, 'SIGTERM'); } catch { /* already gone */ }
          for (let i = 0; i < 30 && pidAlive(s.pid); i++) await wait(100);
        }
        const now = readSession(dir) ?? s;
        if (!now.stopped_at) writeSession(dir, { ...now, stopped_at: new Date().toISOString(), stop_reason: 'stop' });
        out({ stopped: true, was_running: Boolean(live), pid: s.pid });
      },
      async export(a) {
        const dir = appDir(parseFlags(a).pos[0]);
        const imageFor = (doc, n, file) => `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
        const state = await buildState(dir, { imageFor, includeExtras: true });
        // A shared copy carries no requests, replies or session details.
        state.feedback = { round: state.round, state: 'open', items: [], previous: [], decisions: {} };
        state.changes = null;
        const html = pageHtml({ mode: 'static', data: state, title: `${state.title} — dossier` });
        const target = path.join(dir, 'dossier.html');
        fs.writeFileSync(target, html);
        out({ written: target, bytes: Buffer.byteLength(html), pages: Object.fromEntries(Object.entries(state.docs).map(([k, v]) => [k, v.blocked ? 'blocked (checks not passing)' : v.pages.length])) });
      },
    };
    if (sub && subs[sub]) return subs[sub](rest);
    return start(args);
  },
};
