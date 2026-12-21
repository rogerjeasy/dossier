// LinkedIn export + outreach checks, JSON Resume interop, MCP server (design §8.3–8.4).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  parseCsv, parseConnections, connectionsAt, normCompany, companyMatch, checkAgainstProfile, lengthCheck, linkedinFacts, findConnectionsCsv,
} from '../scripts/lib/linkedin.mjs';
import { toJsonResume, fromJsonResume } from '../scripts/lib/jsonresume.mjs';
import { readYaml } from '../scripts/lib/util.mjs';
import { importFolder } from '../scripts/lib/import-tex.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const fxWs = path.join(here, 'fixtures', 'workspace');
const profile = () => readYaml(path.join(fxWs, 'profile', 'profile.yaml'));
const job = () => JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'app', 'job.json'), 'utf8'));

const CSV = '\uFEFFNotes:\r\n"When exporting your connection data, you may notice that some of the email addresses are missing. You will only see email addresses for connected members who have allowed their connections to see or download their email address using this setting https://www.linkedin.com/psettings/privacy/email. You can learn more about this here, ""Learn more""."\r\n\r\n'
  + 'First Name,Last Name,URL,Email Address,Company,Position,Connected On\r\n'
  + 'Maria,Muster,https://www.linkedin.com/in/maria-muster,,"Example Bank AG","Head of AI, Platform",15 Oct 2024\r\n'
  + 'Jean,Dupont,https://www.linkedin.com/in/jdupont,jean@example.org,Example Bank,"Engineer ""ML""",03 Jan 2023\r\n'
  + 'Ana,Silva,https://www.linkedin.com/in/asilva,,"Example Bank Wealth Management","Analyst\nZurich",01 Feb 2025\r\n'
  + 'Tom,Ex,https://www.linkedin.com/in/tex,,Examples Banking Ltd,Dev,01 Feb 2025\r\n'
  + 'Lee,Go,https://www.linkedin.com/in/lgo,,"Google, Inc.",SWE,02 Feb 2025\r\n'
  + ',,,,,,\r\n';

test('CSV parser handles quotes, escaped quotes, commas and newlines inside fields', () => {
  assert.deepEqual(parseCsv('a,"b,c","d ""e""","f\ng"\n1,2'), [['a', 'b,c', 'd "e"', 'f\ng'], ['1', '2']]);
});

test('parseConnections skips the Notes preamble and maps the LinkedIn columns', () => {
  const c = parseConnections(CSV);
  assert.equal(c.length, 5);
  assert.deepEqual(c[0], { first_name: 'Maria', last_name: 'Muster', name: 'Maria Muster', url: 'https://www.linkedin.com/in/maria-muster', email: null, company: 'Example Bank AG', position: 'Head of AI, Platform', connected_on: '2024-10-15' });
  assert.equal(c[1].position, 'Engineer "ML"');
  assert.equal(c[1].email, 'jean@example.org');
  assert.equal(c[2].position, 'Analyst\nZurich');
  assert.throws(() => parseConnections('a,b\n1,2'), /not a LinkedIn Connections.csv/);
});

test('company matching ignores legal forms, case and punctuation; partial = whole-word prefix', () => {
  assert.equal(normCompany('Example Bank AG'), 'example bank');
  assert.equal(normCompany('Google, Inc.'), 'google');
  assert.equal(normCompany('Société Générale S.A.'), 'societe generale');
  assert.equal(normCompany('AG'), 'ag', 'never normalises to nothing');
  assert.equal(companyMatch('Data Bricks', 'Databricks, Inc.'), 'exact');
  assert.equal(companyMatch('Google Cloud', 'Google'), 'partial');
  assert.equal(companyMatch('Googleplex', 'Google'), null);
  assert.equal(companyMatch('IBM Research', 'IB'), null, 'short names need an exact match');
  const m = connectionsAt(parseConnections(CSV), 'Example Bank');
  assert.deepEqual(m.map((x) => [x.name, x.match]), [['Maria Muster', 'exact'], ['Jean Dupont', 'exact'], ['Ana Silva', 'partial']]);
  assert.deepEqual(connectionsAt(parseConnections(CSV), 'Google LLC').map((x) => x.name), ['Lee Go']);
});

test('truth check for free text: profile facts pass, invented ones fail, posting-only terms warn', () => {
  const p = profile();
  const ok = checkAgainstProfile('I built an agentic platform used across 6 teams with Python and FastAPI; 2nd place at the Example Cloud Agent Hackathon.', p);
  assert.deepEqual(ok.errors, []);
  const bad = checkAgainstProfile('Led 12 engineers on Snowflake pipelines. [Company] would benefit.', p);
  assert.ok(bad.errors.some((e) => e.includes('number "12"')), bad.errors.join('\n'));
  assert.ok(bad.errors.some((e) => e.includes('"Snowflake"')));
  assert.ok(bad.errors.some((e) => e.includes('placeholder "[Company]"')));
  const j = { ...job(), key_terms: [...job().key_terms, 'Snowflake'] };
  const w = checkAgainstProfile('Your team runs Snowflake; I built FastAPI services.', p, { job: j });
  assert.deepEqual(w.errors, []);
  assert.ok(w.warnings.some((x) => x.includes('"Snowflake" comes from the posting')));
  // Unconfirmed / use: never entries do not vouch for anything.
  const p2 = profile();
  p2.experience[1].status = 'unreviewed';
  assert.ok(checkAgainstProfile('Trained models with PyTorch and OpenCV.', p2).errors.some((e) => e.includes('OpenCV')));
});

test('length limits: headline 220 chars, About 2600 chars, note 120 words', () => {
  assert.equal(lengthCheck('x'.repeat(220), 'headline').over, false);
  assert.equal(lengthCheck('x'.repeat(221), 'headline').over, true);
  assert.equal(lengthCheck('y'.repeat(2601), 'about').over, true);
  assert.equal(lengthCheck(Array(121).fill('w').join(' '), 'note').over, true);
  assert.equal(lengthCheck(Array(120).fill('w').join(' '), 'note').over, false);
});

test('linkedin facts list only usable entries, localised, plus the target role', () => {
  const p = profile();
  p.projects[0].use = 'never';
  const f = linkedinFacts(p, { lang: 'fr', job: job() });
  assert.deepEqual(f.limits.headline, { chars: 220 });
  assert.equal(f.current[0].org, 'Acme Insurance');
  assert.equal(f.current[0].title, 'Ingénieur Full Stack (étudiant)');
  assert.equal(f.projects.length, 0);
  assert.equal(f.hackathons[0].award, '2e place, piste Observabilité');
  assert.equal(f.target.company, 'Example Bank');
});

function tmpWs() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-extras-'));
  fs.cpSync(path.join(fxWs, 'profile'), path.join(ws, 'profile'), { recursive: true });
  const app = path.join(ws, 'applications', '2026-11-01_example-bank_ai-engineer');
  fs.mkdirSync(app, { recursive: true });
  for (const f of fs.readdirSync(path.join(here, 'fixtures', 'app'))) fs.copyFileSync(path.join(here, 'fixtures', 'app', f), path.join(app, f));
  fs.mkdirSync(path.join(ws, 'imports', 'Basic_LinkedInDataExport_11-10-2026'), { recursive: true });
  return { ws, app };
}
const cli = (ws, ...args) => spawnSync('node', [path.join(root, 'scripts', 'dossier.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, DOSSIER_WORKSPACE: ws } });

test('dossier connections finds the export in imports/ and matches the application company', () => {
  const { ws } = tmpWs();
  let r = cli(ws, 'connections', '2026-11-01_example-bank_ai-engineer');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).source, null);
  assert.match(JSON.parse(r.stdout).note, /Get a copy of your data/);
  fs.writeFileSync(path.join(ws, 'imports', 'Basic_LinkedInDataExport_11-10-2026', 'Connections.csv'), CSV);
  assert.match(findConnectionsCsv(ws), /Connections\.csv$/);
  r = cli(ws, 'connections', '2026-11-01_example-bank_ai-engineer');
  const o = JSON.parse(r.stdout);
  assert.equal(o.company, 'Example Bank');
  assert.equal(o.total_connections, 5);
  assert.deepEqual(o.matches.map((m) => m.name), ['Maria Muster', 'Jean Dupont', 'Ana Silva']);
  r = cli(ws, 'connections', '--company', 'Nobody GmbH');
  assert.equal(JSON.parse(r.stdout).matches.length, 0);
  assert.match(JSON.parse(r.stdout).note, /None of your 5 connections/);
});

test('dossier linkedin and outreach-check', () => {
  const { ws } = tmpWs();
  let r = cli(ws, 'linkedin', '2026-11-01_example-bank_ai-engineer');
  assert.equal(r.status, 0, r.stderr);
  const f = JSON.parse(r.stdout);
  assert.equal(f.limits.about.chars, 2600);
  assert.equal(f.target.role, 'AI Engineer');
  r = cli(ws, 'linkedin', '--general');
  assert.equal(JSON.parse(r.stdout).app, null);
  r = cli(ws, 'outreach-check', '--kind', 'headline', '--text', 'Full Stack & AI Engineer | Python, FastAPI, React | 2nd Place, Observability Track');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(JSON.parse(r.stdout).pass, true);
  r = cli(ws, 'outreach-check', '--kind', 'headline', '--text', `AI Engineer with 10 years of Snowflake ${'x'.repeat(220)}`);
  assert.equal(r.status, 1);
  const bad = JSON.parse(r.stdout);
  assert.equal(bad.length.over, true);
  assert.ok(bad.truth.errors.some((e) => e.includes('"10"')));
  r = cli(ws, 'outreach-check', '--kind', 'tweet', '--text', 'x');
  assert.equal(r.status, 2);
});

test('JSON Resume export: confirmed entries only, no sensitive personal data, localised', () => {
  const p = profile();
  p.projects.push({ id: 'draft', status: 'unreviewed', name: 'Draft Thing', bullets: [] });
  const doc = toJsonResume(p, { lang: 'en' });
  assert.equal(doc.basics.name, 'Alex Example');
  assert.equal(doc.basics.location.countryCode, 'CH');
  assert.equal(doc.basics.location.address, undefined, 'street only with fullAddress');
  assert.deepEqual(doc.basics.profiles.map((x) => x.network), ['GitHub', 'LinkedIn']);
  const s = JSON.stringify(doc);
  for (const secret of ['1995-03-07', 'Canadian', 'photo.png', 'Single', 'Draft Thing']) assert.ok(!s.includes(secret), secret);
  assert.equal(doc.work[0].name, 'Acme Insurance');
  assert.equal(doc.work[0].startDate, '2025-11');
  assert.equal(doc.work[0].endDate, undefined, 'present → no endDate');
  assert.match(doc.work[0].highlights[0], /across 6 teams/);
  assert.equal(doc.education[0].area, 'MSc in Applied Information and Data Science');
  assert.ok(doc.projects.some((x) => x.type === 'hackathon' && x.name === 'Ember: Migration Agent'));
  assert.ok(doc.awards.some((x) => x.title === '2nd Place, Observability Track'));
  assert.deepEqual(doc.languages.map((l) => l.language), ['English', 'French']);
  assert.equal(doc.references[0].name, 'Prof. Dr. Jane Doe');
  const fr = toJsonResume(p, { lang: 'fr', fullAddress: true, phone: false });
  assert.equal(fr.work[0].position, 'Ingénieur Full Stack (étudiant)');
  assert.match(fr.work[0].highlights[0], /dans 6 équipes/);
  assert.equal(fr.basics.location.address, 'Musterstrasse 1');
  assert.equal(fr.basics.phone, undefined);
});

test('JSON Resume import gives dossier-import-shaped raw records; export → import round-trips', () => {
  const data = fromJsonResume(toJsonResume(profile()), { file: 'resume.json' });
  assert.deepEqual(Object.keys(data), ['imported_at', 'folders']);
  const f = data.folders[0];
  assert.equal(f.source, 'jsonresume');
  assert.equal(f.header.name[0].value, 'Alex Example');
  assert.equal(f.header.github[0].value, 'alexexample');
  assert.equal(f.header.linkedin[0].value, 'alex-example');
  const exp = f.records.find((r) => r.section === 'Experience');
  // Same keys an Awesome-CV import record has (import-tex.mjs), plus structured dates/tech.
  for (const k of ['file', 'file_in_main', 'kind', 'section', 'commented', 'position', 'title', 'date', 'items']) assert.ok(k in exp, k);
  assert.equal(exp.kind, 'entry');
  assert.equal(exp.position, 'Full Stack Engineer (Working Student)');
  assert.equal(exp.title, 'Acme Insurance');
  assert.equal(exp.start, '2025-11');
  assert.equal(exp.end, 'present');
  assert.equal(exp.items[0].commented, false);
  assert.ok(exp.tech.includes('FastAPI'));
  assert.ok(f.records.some((r) => r.section === 'Hackathons' && r.position === 'Ember: Migration Agent'));
  const skills = f.records.filter((r) => r.kind === 'skill');
  assert.ok(skills.some((r) => r.label === 'Programming languages' && r.items.includes('Go')));
  assert.ok(skills.some((r) => r.section === 'Languages' && r.items.includes('English (C2)')));
  const edu = f.records.find((r) => r.section === 'Education');
  assert.equal(edu.title, 'Example University of Applied Sciences and Arts');
  // A third-party document with work/education/summary/volunteer/certificates.
  const ext = fromJsonResume({ basics: { name: 'X Y', summary: 'Hello', profiles: [{ network: 'GitHub', url: 'https://github.com/xy' }] },
    work: [{ name: 'Co', position: 'Dev', startDate: '2020-01', endDate: '2021-02', summary: 'Did things', highlights: ['A', 'B'] }],
    education: [{ institution: 'Uni', area: 'CS', studyType: 'BSc', score: '5.5' }], volunteer: [{ organization: 'Club', position: 'Coach' }],
    certificates: [{ name: 'AWS SAA', issuer: 'AWS', date: '2024-01' }] });
  const r = ext.folders[0].records;
  assert.equal(ext.folders[0].header.github[0].value, 'xy');
  assert.equal(r.find((x) => x.kind === 'paragraph').text, 'Hello');
  assert.deepEqual(r.find((x) => x.section === 'Experience').items.map((i) => i.text), ['Did things', 'A', 'B']);
  assert.equal(r.find((x) => x.section === 'Education').position, 'BSc in CS');
  assert.ok(r.some((x) => x.section === 'Volunteering'));
  assert.ok(r.some((x) => x.section === 'Certificates' && x.title === 'AWS'));
  assert.throws(() => fromJsonResume({ foo: 1 }), /not a JSON Resume/);
});

test('import record keys match the Awesome-CV importer', () => {
  // Guard: if import-tex.mjs changes its record shape, JSON Resume import must follow.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-tex-'));
  fs.mkdirSync(path.join(dir, 'resume'));
  fs.writeFileSync(path.join(dir, 'resume.tex'), '\\name{A}{B}\n\\input{resume/experience.tex}\n');
  fs.writeFileSync(path.join(dir, 'resume', 'experience.tex'), '\\cvsection{Experience}\n\\begin{cventries}\n\\cventry{Dev}{Co}{Zurich}{2020 - 2021}{\\begin{cvitems}\\item{Did}\\end{cvitems}}\n\\end{cventries}\n');
  const tex = importFolder(dir).records[0];
  const json = fromJsonResume({ work: [{ name: 'Co', position: 'Dev', location: 'Zurich', startDate: '2020', endDate: '2021', highlights: ['Did'] }] }).folders[0].records[0];
  for (const k of Object.keys(tex)) if (k !== 'links') assert.ok(k in json, `missing ${k}`);
  assert.deepEqual(Object.keys(json.items[0]).sort(), Object.keys(tex.items[0]).sort());
});

test('dossier export jsonresume / import-jsonresume CLI', () => {
  const { ws } = tmpWs();
  const outFile = path.join(ws, 'resume.json');
  let r = cli(ws, 'export', 'jsonresume', '--out', outFile);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).work, 2);
  assert.equal(JSON.parse(fs.readFileSync(outFile, 'utf8')).meta.version, 'v1.0.0');
  r = cli(ws, 'import-jsonresume', outFile, '--out', path.join(ws, 'imports', 'jsonresume.json'));
  assert.equal(r.status, 0, r.stderr);
  assert.ok(JSON.parse(r.stdout).folders[0].records > 5);
  r = cli(ws, 'export', 'pdf');
  assert.equal(r.status, 2);
  r = cli(ws, 'import-jsonresume', path.join(ws, 'missing.json'));
  assert.equal(r.status, 2);
});

// ---- MCP server --------------------------------------------------------------------------

function mcpSession(ws) {
  const child = spawn('node', [path.join(root, 'scripts', 'mcp.mjs')], { env: { ...process.env, DOSSIER_WORKSPACE: ws }, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  const waiting = new Map();
  const extra = [];
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const msg = JSON.parse(line); // stdout must carry only JSON-RPC lines
      const w = waiting.get(msg.id);
      if (w) { waiting.delete(msg.id); w(msg); } else extra.push(msg);
    }
  });
  const request = (id, method, params) => new Promise((resolve) => {
    waiting.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })}\n`);
  });
  const notify = (method) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
  const raw = (line) => child.stdin.write(`${line}\n`);
  return { request, notify, raw, extra, close: () => { child.stdin.end(); child.kill(); } };
}

const modern = (extra = {}) => ({ _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }, ...extra });

test('MCP (legacy handshake): initialize, notifications/initialized, tools/list, tools/call, ping', { timeout: 30_000 }, async () => {
  const { ws } = tmpWs();
  const s = mcpSession(ws);
  try {
    const init = await s.request(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    assert.equal(init.result.protocolVersion, '2025-06-18');
    assert.deepEqual(init.result.capabilities, { tools: { listChanged: false } });
    assert.equal(init.result.serverInfo.name, 'dossier');
    s.notify('notifications/initialized');
    const old = await mcpSession(ws);
    const fallback = await old.request(1, 'initialize', { protocolVersion: '2023-01-01' });
    assert.equal(fallback.result.protocolVersion, '2025-11-25', 'unknown legacy version → latest legacy');
    old.close();
    const list = await s.request(2, 'tools/list');
    assert.deepEqual(list.result.tools.map((t) => t.name), ['dossier_build', 'dossier_check_text', 'dossier_score', 'dossier_github_sync', 'dossier_status', 'dossier_followups']);
    for (const t of list.result.tools) {
      assert.equal(t.inputSchema.type, 'object');
      assert.ok(t.description.length > 40);
    }
    const st = await s.request(3, 'tools/call', { name: 'dossier_status', arguments: {} });
    assert.equal(st.result.isError, false);
    assert.equal(JSON.parse(st.result.content[0].text).total, 1);
    assert.equal(st.result.structuredContent.groups[0].stage, 'drafted');
    const chk = await s.request(4, 'tools/call', { name: 'dossier_check_text', arguments: { text: 'Built an agentic platform across 40 teams on Snowflake.', where: 'summary' } });
    const body = JSON.parse(chk.result.content[0].text);
    assert.equal(body.pass, false);
    assert.ok(body.truth.errors.some((e) => e.includes('number "40"')));
    assert.ok(body.truth.errors.some((e) => e.includes('"Snowflake"')));
    assert.ok(body.lint.findings || body.lint.skipped, 'lint ran or was skipped cleanly');
    const sc = await s.request(5, 'tools/call', { name: 'dossier_score', arguments: { app: '2026-11-01_example-bank_ai-engineer' } });
    assert.equal(sc.result.isError, true, 'no check.json yet');
    const unknownTool = await s.request(6, 'tools/call', { name: 'rm_rf', arguments: {} });
    assert.equal(unknownTool.error.code, -32602);
    const ping = await s.request(7, 'ping');
    assert.deepEqual(ping.result, {});
    const nope = await s.request(8, 'resources/list');
    assert.equal(nope.error.code, -32601);
    s.raw('{not json');
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(s.extra.some((m) => m.error?.code === -32700));
  } finally { s.close(); }
});

test('MCP (2026-07-28 stateless): server/discover, per-request _meta, unsupported version', { timeout: 30_000 }, async () => {
  const { ws } = tmpWs();
  const s = mcpSession(ws);
  try {
    const d = await s.request('d1', 'server/discover', modern());
    assert.equal(d.result.resultType, 'complete');
    assert.ok(d.result.supportedVersions.includes('2026-07-28'));
    assert.ok(d.result.supportedVersions.includes('2025-11-25'));
    assert.deepEqual(d.result.capabilities, { tools: {} });
    assert.equal(d.result._meta['io.modelcontextprotocol/serverInfo'].name, 'dossier');
    const list = await s.request(2, 'tools/list', modern());
    assert.equal(list.result.resultType, 'complete');
    assert.equal(list.result.tools.length, 6);
    const bad = await s.request(3, 'tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } });
    assert.equal(bad.error.code, -32022);
    assert.equal(bad.error.data.requested, '1900-01-01');
    assert.ok(bad.error.data.supported.includes('2026-07-28'));
    const missing = await s.request(4, 'tools/list');
    assert.equal(missing.error.code, -32602, 'no _meta and no initialize → invalid params');
    const call = await s.request(5, 'tools/call', modern({ name: 'dossier_check_text', arguments: { text: 'Built FastAPI services used across 6 teams.' } }));
    assert.equal(call.result.resultType, 'complete');
    assert.equal(JSON.parse(call.result.content[0].text).truth.errors.length, 0);
  } finally { s.close(); }
});

test('mcp/dossier.json is a valid client config pointing at scripts/mcp.mjs', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'mcp', 'dossier.json'), 'utf8'));
  assert.equal(cfg.mcpServers.dossier.command, 'node');
  assert.match(cfg.mcpServers.dossier.args[0], /scripts\/mcp\.mjs$/);
});
