#!/usr/bin/env node
// dossier MCP server — stdio, JSON-RPC 2.0, newline-delimited, no dependencies (design §8.4).
// Exposes the deterministic checks to any MCP client (Cursor, Claude Desktop, …). Every
// tool runs the dossier CLI (`node scripts/dossier.mjs <cmd>`) and returns its JSON.
//
// Dual-era server per the MCP spec (modelcontextprotocol.io/specification, 2026-07-28):
//  - modern clients send `io.modelcontextprotocol/protocolVersion` in every request's
//    `_meta` and may probe with `server/discover`;
//  - legacy clients (2025-11-25 and earlier) open with `initialize` + `notifications/initialized`.
// stdout carries protocol messages only; diagnostics go to stderr.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts', 'dossier.mjs');
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version; } catch { return '0.0.0'; } })();
const SERVER_INFO = { name: 'dossier', title: 'dossier — resume checks', version: VERSION };

export const MODERN_VERSIONS = ['2026-07-28'];
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const PV = 'io.modelcontextprotocol/protocolVersion';
const INSTRUCTIONS = 'dossier keeps a master profile and checks tailored resumes against it. '
  + 'dossier_check_text checks any text (bullet, summary, letter paragraph, LinkedIn text, outreach note) for invented numbers or technologies and AI-voice / placeholder issues. '
  + 'dossier_build renders and checks an application; dossier_score returns its screener-style score; dossier_status lists applications by stage; dossier_followups lists the follow-ups, thank-you notes and decisions that are due; dossier_github_sync refreshes the GitHub evidence cache.';

const appProp = { type: 'string', description: 'Application folder: a name under <workspace>/applications (e.g. 2026-10-28_acme_ai-engineer) or an absolute path' };
export const TOOLS = [
  { name: 'dossier_build', title: 'Build and check a resume',
    description: 'Render, compile and check the tailored CV of an application (truth guardrails, ATS text, layout). Returns pass, pdf path, metrics, errors and warnings.',
    inputSchema: { type: 'object', properties: { app: appProp }, required: ['app'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
  { name: 'dossier_check_text', title: 'Check a text against the profile',
    description: 'Lint a text for AI-voice tells and placeholders, and check that every number and technology in it exists in the master profile. Optional length limit by kind (headline 220 chars, about 2600 chars, note 120 words, invite 200 chars).',
    inputSchema: { type: 'object', properties: {
      text: { type: 'string', description: 'The text to check' },
      where: { type: 'string', description: 'Label used in findings, e.g. "summary" or "experience:acme"' },
      kind: { type: 'string', enum: ['bullet', 'summary', 'letter', 'headline', 'about', 'note', 'invite'], description: 'Text kind; headline/about/note/invite also get a length check' },
      app: { ...appProp, description: `${appProp.description}. When given, numbers/terms from that posting are warnings instead of errors.` },
    }, required: ['text'], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'dossier_score', title: 'Score an application',
    description: 'Screener-style score of a built application: match score with its parts, must-have and key-term coverage, XYZ coverage.',
    inputSchema: { type: 'object', properties: { app: appProp }, required: ['app'], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'dossier_github_sync', title: 'Sync GitHub evidence',
    description: 'Refresh the local GitHub cache (repos the user can see, READMEs, languages) into <workspace>/github/. Never edits the profile; changes go to a pending inbox.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } },
  { name: 'dossier_status', title: 'Application board',
    description: 'All applications grouped by stage (drafted, applied, screen, interview, offer, closed) with ages and follow-up hints; with app, that application\'s status history.',
    inputSchema: { type: 'object', properties: { app: appProp }, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'dossier_followups', title: 'Follow-ups due',
    description: 'What needs follow-through across applications: follow-ups after silence, thank-you notes after interviews, offers to decide, deadlines, applications that are probably closed — due today and in the next days. Never sends anything.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false } },
];

/** Run the dossier CLI; resolves {code, stdout, stderr}. */
function runCli(args, { timeout = 300_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGTERM'); stderr += `\n(timed out after ${timeout / 1000} s)`; }, timeout);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: 1, stdout, stderr: `${stderr}${e.message}` }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, stdout, stderr }); });
  });
}

function toolResult(text, { isError = false } = {}) {
  let structured;
  try { const j = JSON.parse(text); if (j && typeof j === 'object' && !Array.isArray(j)) structured = j; } catch { /* plain text */ }
  return { content: [{ type: 'text', text }], ...(structured ? { structuredContent: structured } : {}), isError };
}

async function cliTool(args, opts) {
  const r = await runCli(args, opts);
  if (r.code !== 0 && !r.stdout.trim()) return toolResult(r.stderr.trim() || `dossier ${args[0]} failed (exit ${r.code})`, { isError: true });
  return toolResult(r.stdout.trim(), { isError: r.code !== 0 && r.code !== 1 });
}

const LINT_KIND = { bullet: 'bullet', summary: 'summary', headline: 'summary', letter: 'letter', about: 'letter', note: 'letter', invite: 'letter' };

async function checkText({ text, where = 'text', kind, app }) {
  // In-process: imports are lazy so a missing lint module (or workspace) degrades, not crashes.
  const { workspaceDir, readJsonIf } = await import('./lib/util.mjs');
  const { loadProfile } = await import('./lib/profile.mjs');
  const { checkAgainstProfile, lengthCheck, LIMITS } = await import('./lib/linkedin.mjs');
  const ws = workspaceDir();
  const profile = loadProfile(ws);
  let job = null;
  let jobText = '';
  if (app) {
    const { appDir } = await import('./lib/cli.mjs');
    const dir = appDir(app);
    job = readJsonIf(path.join(dir, 'job.json'));
    const md = path.join(dir, 'job.md');
    if (fs.existsSync(md)) jobText = fs.readFileSync(md, 'utf8');
  }
  const truth = checkAgainstProfile(text, profile, { job, jobText, where });
  let lint;
  try {
    const mod = await import('./lib/lint.mjs');
    const rules = mod.loadLintRules ? mod.loadLintRules(ws) : undefined;
    lint = mod.lintTexts([{ where, text, kind: LINT_KIND[kind] ?? (where === 'summary' || where === 'headline' ? 'summary' : 'bullet') }], { rules });
  } catch (e) {
    lint = { skipped: `lint not available (${e.code ?? e.message})` };
  }
  const length = kind && LIMITS[kind] ? lengthCheck(text, kind) : null;
  const lintErrors = Array.isArray(lint.errors) ? lint.errors.length : Number(lint.errors ?? 0);
  const pass = truth.errors.length === 0 && !lintErrors && !length?.over;
  return toolResult(JSON.stringify({ pass, truth, lint, ...(length ? { length } : {}) }, null, 2));
}

async function score({ app }) {
  const r = await runCli(['score', app]);
  if (r.code === 0 && r.stdout.trim()) return toolResult(r.stdout.trim());
  if (!/unknown command/.test(r.stderr)) return toolResult(r.stderr.trim() || r.stdout.trim(), { isError: true });
  // No `dossier score` command in this version: read the last build's metrics.
  const { appDir } = await import('./lib/cli.mjs');
  const { readJsonIf } = await import('./lib/util.mjs');
  const dir = appDir(app);
  const check = readJsonIf(path.join(dir, 'check.json'));
  if (!check) return toolResult(`no check.json in ${dir} — run dossier_build first`, { isError: true });
  const m = check.metrics ?? {};
  return toolResult(JSON.stringify({ app: dir, source: 'check.json', pass: check.pass, match_score: m.match_score ?? null,
    coverage: m.coverage ?? null, xyz: m.xyz ?? null, grade: m.grade ?? check.grade ?? null, pages: m.pages ?? null }, null, 2));
}

export async function callTool(name, args = {}) {
  switch (name) {
    case 'dossier_build': return cliTool(['build', String(args.app)], { timeout: 600_000 });
    case 'dossier_check_text': return checkText(args);
    case 'dossier_score': return score(args);
    case 'dossier_github_sync': return cliTool(['github', 'sync'], { timeout: 300_000 });
    case 'dossier_status': return cliTool(args.app ? ['status', String(args.app)] : ['status']);
    case 'dossier_followups': return cliTool(['followups']);
    default: return null;
  }
}

class RpcError extends Error {
  constructor(code, message, data) { super(message); this.code = code; this.data = data; }
}

const state = { legacy: null }; // negotiated legacy version after `initialize`, scoped to this process

function negotiate(method, params) {
  const requested = params?._meta?.[PV];
  if (requested) {
    if (!MODERN_VERSIONS.includes(requested) && !LEGACY_VERSIONS.includes(requested)) {
      throw new RpcError(-32022, 'Unsupported protocol version', { supported: [...MODERN_VERSIONS, ...LEGACY_VERSIONS], requested });
    }
    return 'modern';
  }
  if (state.legacy || ['initialize', 'ping', 'server/discover'].includes(method)) return 'legacy';
  throw new RpcError(-32602, `missing _meta["${PV}"] (send it on every request, or open with initialize); supported: ${[...MODERN_VERSIONS, ...LEGACY_VERSIONS].join(', ')}`);
}

async function dispatch(method, params) {
  switch (method) {
    case 'initialize': {
      const asked = params?.protocolVersion;
      state.legacy = LEGACY_VERSIONS.includes(asked) ? asked : LEGACY_VERSIONS[0];
      return { protocolVersion: state.legacy, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS };
    }
    case 'server/discover':
      return { supportedVersions: [...MODERN_VERSIONS, ...LEGACY_VERSIONS], capabilities: { tools: {} }, instructions: INSTRUCTIONS };
    case 'ping': return {};
    case 'tools/list': return { tools: TOOLS };
    case 'tools/call': {
      const name = params?.name;
      if (!TOOLS.some((t) => t.name === name)) throw new RpcError(-32602, `Unknown tool: ${name}`);
      try {
        return await callTool(name, params.arguments ?? {});
      } catch (e) {
        return toolResult(`${name} failed: ${e.message}`, { isError: true });
      }
    }
    default: throw new RpcError(-32601, `Method not found: ${method}`);
  }
}

/** Handle one parsed JSON-RPC message; returns the response object, or null for notifications. */
export async function handle(msg) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    if (msg && typeof msg === 'object' && ('result' in msg || 'error' in msg)) return null; // a response to us; we send no requests
    return { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32600, message: 'Invalid Request' } };
  }
  const isNotification = !('id' in msg) || msg.id === null;
  if (isNotification) return null; // notifications/initialized, notifications/cancelled, …
  try {
    const era = negotiate(msg.method, msg.params);
    const result = await dispatch(msg.method, msg.params);
    const out = era === 'modern' || msg.method === 'server/discover'
      ? { resultType: 'complete', ...result, _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO } }
      : result;
    return { jsonrpc: '2.0', id: msg.id, result: out };
  } catch (e) {
    const error = e instanceof RpcError ? { code: e.code, message: e.message, ...(e.data ? { data: e.data } : {}) } : { code: -32603, message: e.message };
    return { jsonrpc: '2.0', id: msg.id, error };
  }
}

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

async function onLine(line) {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  if (Array.isArray(msg)) { // JSON-RPC batch (2025-03-26 clients)
    const res = (await Promise.all(msg.map(handle))).filter(Boolean);
    if (res.length) send(res);
    return;
  }
  const res = await handle(msg);
  if (res) send(res);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      onLine(line).catch((e) => process.stderr.write(`dossier-mcp: ${e.stack}\n`));
    }
  });
  process.stdin.on('end', () => { if (buf.trim()) onLine(buf).catch(() => {}); });
}
