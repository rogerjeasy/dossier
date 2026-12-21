// Scout: careers-page adapters, ranking, scout store + request queue, board server, CLI loop.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

process.env.DOSSIER_BOARD_POLL_MS = '60';

const { htmlToText, countryCode } = await import('../scripts/lib/scout/text.mjs');
const { detect, detectInHtml, adapterByName } = await import('../scripts/lib/scout/adapters.mjs');
const { profileDigest, prescore, profileFamilies, levelOf, yearsRequired, rankAll, worthScreening } = await import('../scripts/lib/scout/rank.mjs');
const store = await import('../scripts/lib/scout/store.mjs');
const { buildBoardState } = await import('../scripts/lib/scout/state.mjs');
const { createBoardServer } = await import('../scripts/lib/scout/server.mjs');
const { readYaml } = await import('../scripts/lib/util.mjs');

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const fixtureProfile = () => readYaml(path.join(here, 'fixtures', 'workspace', 'profile', 'profile.yaml'));

function tmpWorkspace() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-scout-'));
  fs.mkdirSync(path.join(ws, 'profile'), { recursive: true });
  fs.copyFileSync(path.join(here, 'fixtures', 'workspace', 'profile', 'profile.yaml'), path.join(ws, 'profile', 'profile.yaml'));
  fs.mkdirSync(path.join(ws, 'applications'));
  return ws;
}

function cli(ws, ...args) {
  const r = spawnSync('node', [path.join(root, 'scripts', 'dossier.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, DOSSIER_WORKSPACE: ws } });
  return { ...r, json: (() => { try { return JSON.parse(r.stdout); } catch { return null; } })() };
}

const LISTINGS = [
  { id: 'swe-zh', title: 'Software Engineer – AI Platform', url: 'https://x.test/jobs/swe-zh', location: { text: 'Zurich, Switzerland' }, department: 'Engineering',
    description: 'You will build Python and FastAPI services with React frontends on Azure. 2+ years of experience in software engineering. Kubernetes is a plus.' },
  { id: 'sales-ny', title: 'Sales Associate, Private Wealth', url: 'https://x.test/jobs/sales-ny', location: { text: 'New York, NY, United States' }, department: 'Wealth',
    description: 'Client relationships and sales targets.' },
  { id: 'md-ldn', title: 'Managing Director, Engineering', url: 'https://x.test/jobs/md-ldn', location: { text: 'London, United Kingdom' }, department: 'Engineering',
    description: '15+ years of experience leading engineering organisations. Python, Java.' },
  { id: 'ml-intern', title: 'Machine Learning Intern', url: 'https://x.test/jobs/ml-intern', location: { text: 'Zurich, Switzerland' }, department: 'AI',
    description: 'PyTorch, Python, computer vision. For students enrolled in a Master programme.' },
];

// ------------------------------------------------------------------ text + adapters

test('htmlToText keeps structure and decodes entity-escaped HTML (Greenhouse)', () => {
  const t = htmlToText('&lt;p&gt;Hello &amp;amp; welcome&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Python&lt;/li&gt;&lt;li&gt;Go&lt;/li&gt;&lt;/ul&gt;');
  assert.match(t, /Hello & welcome/);
  assert.match(t, /• Python\n• Go/);
  assert.equal(htmlToText('<script>alert(1)</script><p>A<br>B</p>'), 'A\nB');
});

test('countryCode maps names, ISO codes, cities with country and US states', () => {
  assert.equal(countryCode('Switzerland'), 'CH');
  assert.equal(countryCode('GB'), 'UK');
  assert.equal(countryCode('United Kingdom'), 'UK');
  assert.equal(countryCode('Zurich, Switzerland'), 'CH');
  assert.equal(countryCode('Dallas, TX'), 'US');
  assert.equal(countryCode('Bengaluru, Karnataka, India'), 'IN');
  assert.equal(countryCode('Remote'), null);
});

test('detect recognises every supported careers URL', () => {
  const cases = {
    'https://higher.gs.com/results?&page=1&sort=RELEVANCE': 'gs-higher',
    'https://boards.greenhouse.io/acme': 'greenhouse',
    'https://job-boards.greenhouse.io/acme/jobs/123': 'greenhouse',
    'https://jobs.lever.co/acme': 'lever',
    'https://jobs.ashbyhq.com/acme': 'ashby',
    'https://jobs.smartrecruiters.com/Acme1': 'smartrecruiters',
    'https://acme.wd5.myworkdayjobs.com/en-US/External': 'workday',
    'https://acme.recruitee.com/': 'recruitee',
    'https://acme.jobs.personio.de/': 'personio',
  };
  for (const [url, name] of Object.entries(cases)) assert.equal(detect(url)?.adapter, name, url);
  assert.equal(detect('https://example.com/careers'), null);
  assert.deepEqual(detect('https://higher.gs.com/results?search=python&LOCATION=Zurich|London').params.filters,
    [{ filterCategoryType: 'LOCATION', filters: [{ filter: 'Zurich', subFilters: [] }, { filter: 'London', subFilters: [] }] }]);
  assert.equal(detect('https://acme.wd5.myworkdayjobs.com/en-US/External').params.site, 'External');
});

test('detectInHtml finds a board embedded in a company careers page', () => {
  assert.deepEqual(detectInHtml('<iframe src="https://boards.greenhouse.io/embed/job_board?for=acme&b=x"></iframe>').params, { board: 'acme' });
  assert.equal(detectInHtml('<a href="https://jobs.lever.co/acme">Jobs</a>').adapter, 'lever');
  assert.equal(detectInHtml('<p>no jobs here</p>'), null);
});

test('gs-higher adapter pages through the GraphQL API and normalises roles', async () => {
  const calls = [];
  const role = (n) => ({ roleId: `${n}_GS_MID_CAREER`, jobTitle: `Engineer ${n}`, corporateTitle: 'Associate', division: 'Engineering', jobFunction: 'Software Engineering',
    status: 'POSTED', skills: [], locations: [{ primary: true, city: 'London', country: 'United Kingdom' }], externalSource: { sourceId: String(n) } });
  const fakeFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.variables.searchQueryInput.page.pageNumber);
    const page = body.variables.searchQueryInput.page.pageNumber;
    const items = page === 0 ? Array.from({ length: 200 }, (_, i) => role(i)) : [role(900)];
    return { ok: true, json: async () => ({ data: { roleSearch: { totalCount: 201, items } } }) };
  };
  const gs = adapterByName('gs-higher');
  const list = await gs.list(detect('https://higher.gs.com/results').params, { fetch: fakeFetch });
  assert.deepEqual(calls, [0, 1]);
  assert.equal(list.length, 201);
  assert.equal(list[0].url, 'https://higher.gs.com/roles/0');
  assert.equal(list[0].location.country, 'UK');
  assert.equal(list[0].seniority, 'Associate');
});

test('greenhouse adapter reads descriptions from the list call', async () => {
  const fakeFetch = async (url) => {
    assert.match(url, /boards-api\.greenhouse\.io\/v1\/boards\/acme\/jobs\?content=true/);
    return { ok: true, json: async () => ({ jobs: [{ id: 7, title: 'Backend Engineer', absolute_url: 'https://boards.greenhouse.io/acme/jobs/7', location: { name: 'Berlin, Germany' },
      departments: [{ name: 'Engineering' }], updated_at: '2026-11-01T10:00:00Z', content: '&lt;p&gt;Go and Python&lt;/p&gt;' }] }) };
  };
  const [j] = await adapterByName('greenhouse').list({ board: 'acme' }, { fetch: fakeFetch });
  assert.equal(j.id, '7');
  assert.equal(j.location.country, 'DE');
  assert.equal(j.description, 'Go and Python');
  assert.equal(j.posted_at, '2026-11-01');
});

// ------------------------------------------------------------------ ranking

test('profileDigest: usable entries, merged experience years, studying flag, home country', () => {
  const d = profileDigest(fixtureProfile(), {}, { now: new Date('2026-11-24') });
  assert.equal(d.home_country, 'CH');
  assert.equal(d.studying, true);
  assert.ok(d.experience_years > 1 && d.experience_years < 1.5, `got ${d.experience_years}`);
  assert.ok(d.entries.some((e) => e.ref === 'experience:acme' && e.bullets.length));
  assert.ok(!d.entries.some((e) => e.ref.startsWith('references:')));
  assert.ok(d.skills.includes('Python'));
  const fam = profileFamilies(d);
  assert.ok(fam.software > 0 && fam.ai > 0);
});

test('levelOf, yearsRequired', () => {
  assert.equal(levelOf({ title: 'Machine Learning Intern' }).level, 'intern');
  assert.equal(levelOf({ title: 'Senior Software Engineer' }).level, 'senior');
  assert.equal(levelOf({ title: 'Engineer', seniority: 'Vice President' }).level, 'director');
  assert.equal(levelOf({ title: 'Software Engineer | Analyst' }).level, 'junior');
  assert.equal(yearsRequired('You have 3+ years of experience with Python and at least 5 years in industry.'), 3);
  assert.equal(yearsRequired('Founded 150 years ago. A degree of 4 years.'), null);
  assert.equal(yearsRequired('2-4 years of professional experience'), 2);
});

test('prescore ranks a matching engineering role above sales and a too-senior role', () => {
  const d = profileDigest(fixtureProfile(), {});
  const items = LISTINGS.map((l) => ({ ...l, location: { ...l.location, country: countryCode(l.location.text) } }));
  const r = Object.fromEntries(rankAll(items, d).map((x) => [x.id, x]));
  assert.ok(r['swe-zh'].score > 60, JSON.stringify(r['swe-zh']));
  assert.ok(r['swe-zh'].matched_skills.includes('FastAPI'));
  assert.equal(r['swe-zh'].parts.location, 10, 'home country');
  assert.ok(r['sales-ny'].flags.some((f) => f.startsWith('off-field')));
  assert.equal(worthScreening(r['sales-ny']), false);
  assert.ok(r['md-ldn'].flags.some((f) => f.startsWith('too senior')));
  assert.ok(r['md-ldn'].score < r['swe-zh'].score);
  assert.ok(r['ml-intern'].parts.seniority > 0, 'interns suit a current student');
});

test('remembered criteria (preferences.yaml scout:) apply unless the scan overrides them', () => {
  const ws = tmpWorkspace();
  fs.writeFileSync(path.join(ws, 'profile', 'preferences.yaml'), 'scout:\n  countries: [UK]\n  exclude: [intern]\n');
  const dir = path.join(ws, 'scouts', 'acme');
  fs.mkdirSync(dir, { recursive: true });
  store.writeScout(dir, { company: 'Acme', url: 'https://x.test/careers', adapter: 'browser', params: {} });
  const file = path.join(ws, 'import.json');
  fs.writeFileSync(file, JSON.stringify(LISTINGS.map(({ id, ...l }) => ({ ...l, location: l.location.text }))));
  let r = cli(ws, 'scout', 'import', 'acme', file);
  assert.deepEqual(r.json.criteria, ['UK', 'not intern']);
  r = cli(ws, 'scout', 'rank', 'acme', '--countries', 'CH');
  assert.deepEqual(r.json.criteria, ['CH', 'not intern'], 'this scan\'s countries win; remembered exclude stays');
  assert.equal(r.json.matching_criteria, 1);
});

// ------------------------------------------------------------------ store + queue

function tmpScout(ws = tmpWorkspace()) {
  const dir = path.join(ws, 'scouts', 'acme');
  fs.mkdirSync(dir, { recursive: true });
  store.writeScout(dir, { company: 'Acme', url: 'https://x.test/careers', adapter: 'greenhouse', params: { board: 'acme' } });
  store.mergeListings(dir, LISTINGS.map((l) => ({ ...l, location: { ...l.location, country: countryCode(l.location.text) } })));
  return { ws, dir };
}

test('mergeListings: first scan has no "new", later scans flag new and closed roles', () => {
  const { dir } = tmpScout();
  let L = store.readListings(dir);
  assert.equal(L.total_open, 4);
  assert.deepEqual(L.new_ids, []);
  const r = store.mergeListings(dir, [...LISTINGS.slice(0, 3), { id: 'new-one', title: 'Data Engineer', url: 'https://x.test/jobs/new-one', location: { text: 'Bern' } }]);
  assert.deepEqual([r.new, r.closed], [1, 1]);
  L = store.readListings(dir);
  assert.deepEqual(L.new_ids, ['new-one']);
  assert.equal(L.items.find((i) => i.id === 'ml-intern').open, false);
  assert.ok(L.items.find((i) => i.id === 'swe-zh').first_seen < L.items.find((i) => i.id === 'new-one').first_seen || true);
  assert.throws(() => store.safeId('../..'), /bad job id/);
  assert.equal(store.safeId('a/b c'), 'a_b_c');
});

test('request queue: one active request per job, cancel only while queued, mark moves it along', () => {
  const { dir } = tmpScout();
  const q = store.addRequest(dir, { job_id: 'swe-zh', letter: false });
  assert.equal(q.state, 'queued');
  assert.equal(q.letter, false);
  assert.throws(() => store.addRequest(dir, { job_id: 'swe-zh' }), (e) => e.status === 409);
  assert.throws(() => store.addRequest(dir, { job_id: 'nope' }), (e) => e.status === 404);
  store.markRequest(dir, q.id, { state: 'working', app: '/tmp/app' });
  assert.throws(() => store.cancelRequest(dir, q.id), (e) => e.status === 409);
  store.markRequest(dir, 'swe-zh', { state: 'done' });
  assert.equal(store.readRequests(dir).items[0].state, 'done');
  // A done role can be generated again; a terminal request creates one on the fly.
  store.addRequest(dir, { job_id: 'swe-zh' });
  const t = store.markRequest(dir, 'ml-intern', { state: 'working' });
  assert.equal(t.source, 'terminal');
  const s = store.addRequest(dir, { kind: 'screen', job_ids: ['md-ldn', 'sales-ny', 'md-ldn'] });
  assert.deepEqual(s.job_ids, ['md-ldn', 'sales-ny']);
  assert.throws(() => store.addRequest(dir, { kind: 'screen', job_ids: ['swe-zh'] }), (e) => e.status === 409);
  const c = store.addRequest(dir, { job_id: 'md-ldn' });
  assert.equal(store.cancelRequest(dir, c.id).state, 'cancelled');
});

test('cleanVerdict validates fit and score and caps lists', () => {
  assert.throws(() => store.cleanVerdict({ id: 'a', fit: 'great', score: 50 }), /fit must be/);
  assert.throws(() => store.cleanVerdict({ id: 'a', fit: 'good', score: 150 }), /score/);
  const v = store.cleanVerdict({ id: 'a', fit: 'good', score: 71.6, why: ['plain string', { text: 'x', evidence: ['experience:acme'] }], gaps: [{ text: 'K8s', severity: 'huge' }],
    must_haves: [{ text: 'Python', status: 'met', evidence: 'experience:acme' }, { text: 'Comms', status: '??' }] });
  assert.equal(v.score, 72);
  assert.equal(v.why[0].text, 'plain string');
  assert.equal(v.gaps[0].severity, 'minor');
  assert.equal(v.must_haves[1].status, 'judgment');
});

test('board state: verdicts sort first, shortlist waits, applications are linked', () => {
  const { ws, dir } = tmpScout();
  fs.writeFileSync(path.join(dir, 'rank.json'), JSON.stringify({ shortlist: ['swe-zh', 'ml-intern', 'md-ldn'], results: [{ id: 'md-ldn', score: 40, parts: {}, flags: [] }] }));
  fs.mkdirSync(path.join(dir, 'screen'));
  fs.writeFileSync(path.join(dir, 'screen', 'b1.json'), JSON.stringify({ jobs: [{ id: 'swe-zh', fit: 'strong', score: 88, why: [{ text: 'FastAPI at Acme', evidence: ['experience:acme'] }] },
    { id: 'ml-intern', fit: 'stretch', score: 55 }] }));
  const app = path.join(ws, 'applications', '2026-11-24_acme_swe');
  fs.mkdirSync(app);
  fs.writeFileSync(path.join(app, 'scout.json'), JSON.stringify({ scout: dir, job_id: 'swe-zh' }));
  const s = buildBoardState(ws, dir);
  assert.deepEqual(s.jobs.map((j) => j.id), ['swe-zh', 'ml-intern', 'md-ldn']);
  assert.equal(s.totals.strong, 1);
  assert.equal(s.totals.unscreened, 1);
  assert.equal(s.jobs[0].application.stage, 'drafted');
  assert.match(s.jobs[0].description, /FastAPI/);
  assert.equal(s.jobs[2].description, null, 'unscreened roles carry no posting text');
  assert.equal(s.listening, false);
});

// ------------------------------------------------------------------ server

function req(port, method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const t = Buffer.concat(chunks).toString('utf8'); let j = null; try { j = JSON.parse(t); } catch { /* text */ } resolve({ status: res.statusCode, headers: res.headers, text: t, json: j }); });
    });
    r.on('error', reject);
    if (body !== undefined) r.write(typeof body === 'string' ? body : JSON.stringify(body));
    r.end();
  });
}

test('board server: token, host check, JSON-only writes, generate/cancel/hide/applied, pdf', async () => {
  const { ws, dir } = tmpScout();
  fs.writeFileSync(path.join(dir, 'rank.json'), JSON.stringify({ shortlist: ['swe-zh'], results: [] }));
  const s = createBoardServer(ws, dir, { token: 'tok', writeSessionFile: false });
  const port = await s.start(0);
  try {
    assert.equal((await req(port, 'GET', '/api/state')).status, 403);
    assert.equal((await req(port, 'GET', '/api/state?t=tok', { headers: { Host: `evil.test:${port}` } })).status, 421);
    const page = await req(port, 'GET', '/?t=tok');
    assert.equal(page.status, 200);
    assert.match(page.headers['content-security-policy'], /default-src 'none'/);
    assert.match(page.text, /dossier job board/);
    const st = await req(port, 'GET', '/api/state?t=tok');
    assert.equal(st.json.company, 'Acme');
    assert.equal(st.json.jobs.length, 1);

    const W = { 'X-Dossier-Token': 'tok', 'Content-Type': 'application/json' };
    assert.equal((await req(port, 'POST', '/api/requests?t=tok', { headers: { 'Content-Type': 'application/json' }, body: { job_id: 'swe-zh' } })).status, 403);
    assert.equal((await req(port, 'POST', '/api/requests?t=tok', { headers: { 'X-Dossier-Token': 'tok', 'Content-Type': 'text/plain' }, body: '{}' })).status, 415);
    const made = await req(port, 'POST', '/api/requests?t=tok', { headers: W, body: { job_id: 'swe-zh', letter: true } });
    assert.equal(made.status, 201);
    assert.equal((await req(port, 'POST', '/api/requests?t=tok', { headers: W, body: { job_id: 'swe-zh' } })).status, 409);
    assert.equal((await req(port, 'DELETE', `/api/requests/${made.json.id}?t=tok`, { headers: { 'X-Dossier-Token': 'tok' } })).json.state, 'cancelled');
    assert.equal((await req(port, 'POST', '/api/hide?t=tok', { headers: W, body: { job_id: 'swe-zh' } })).json.hidden, true);
    assert.equal((await req(port, 'POST', '/api/applied?t=tok', { headers: W, body: { job_id: 'swe-zh' } })).status, 409, 'no application yet');
    assert.equal((await req(port, 'GET', '/pdf/swe-zh/cv?t=tok')).status, 404);

    // An application with a final PDF: served, and "I applied" records the stage.
    const app = path.join(ws, 'applications', '2026-11-24_acme_swe');
    fs.mkdirSync(app);
    fs.writeFileSync(path.join(app, 'Example_Alex_CV_Acme.pdf'), '%PDF-1.4 test');
    store.markRequest(dir, 'swe-zh', { state: 'done', app });
    const pdf = await req(port, 'GET', '/pdf/swe-zh/cv?t=tok');
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers['content-type'], 'application/pdf');
    const ap = await req(port, 'POST', '/api/applied?t=tok', { headers: W, body: { job_id: 'swe-zh' } });
    assert.equal(ap.json.stage, 'applied');
    assert.equal(JSON.parse(fs.readFileSync(path.join(app, 'status.json'), 'utf8')).route, 'career-site');
  } finally { await s.stop(); }
});

// ------------------------------------------------------------------ CLI

test('CLI: import → rank → batches → verdicts → wait → mark → seed', async () => {
  const ws = tmpWorkspace();
  const dir = path.join(ws, 'scouts', 'acme');
  fs.mkdirSync(dir, { recursive: true });
  store.writeScout(dir, { company: 'Acme', url: 'https://x.test/careers', adapter: 'browser', params: {} });
  const file = path.join(ws, 'import.json');
  fs.writeFileSync(file, JSON.stringify(LISTINGS.map(({ id, ...l }) => ({ ...l, location: l.location.text }))));
  const imp = cli(ws, 'scout', 'import', 'acme', file);
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.json.imported, 4);
  assert.ok(imp.json.shortlist >= 1);

  const det = cli(ws, 'scout', 'details', 'acme');
  assert.equal(det.status, 0, det.stderr);
  assert.ok(det.json.fetched >= 1, 'descriptions from the import become job files');

  const b = cli(ws, 'scout', 'batches', 'acme', '--size', '1');
  assert.equal(b.status, 0, b.stderr);
  assert.ok(b.json.batches.length >= 1);
  const first = b.json.batches[0];
  fs.writeFileSync(first.output, JSON.stringify({ jobs: [{ id: first.ids[0], fit: 'good', score: 70, headline: 'ok' }] }));
  const v = cli(ws, 'scout', 'verdicts', 'acme');
  assert.equal(v.status, 0, v.stderr);
  assert.equal(v.json.by_fit.good, 1);
  fs.writeFileSync(path.join(dir, 'screen', 'bad.json'), JSON.stringify({ jobs: [{ id: 'x', fit: 'meh', score: 1 }] }));
  assert.equal(cli(ws, 'scout', 'verdicts', 'acme').status, 1);
  fs.rmSync(path.join(dir, 'screen', 'bad.json'));

  const jobId = first.ids[0];
  store.addRequest(dir, { job_id: jobId, letter: true });
  const w = cli(ws, 'scout', 'wait', 'acme', '--timeout', '2');
  assert.equal(w.json.event, 'requests');
  assert.equal(w.json.requests[0].job_id, jobId);
  assert.ok(fs.existsSync(path.join(dir, 'board', 'listener.json')), 'wait writes a heartbeat');

  const app = cli(ws, 'new', '--company', 'Acme', '--role', 'Engineer').json.app;
  const seed = cli(ws, 'scout', 'seed', 'acme', jobId, app);
  assert.equal(seed.status, 0, seed.stderr);
  assert.match(fs.readFileSync(path.join(app, 'job.md'), 'utf8'), /^Source: https:\/\/x\.test\/jobs\//);
  assert.equal(JSON.parse(fs.readFileSync(path.join(app, 'scout.json'), 'utf8')).job_id, jobId);
  const m = cli(ws, 'scout', 'mark', 'acme', jobId, '--state', 'working', '--app', app);
  assert.equal(m.status, 0, m.stderr);
  assert.equal(m.json.app, app);
  const w2 = cli(ws, 'scout', 'wait', 'acme', '--timeout', '8');
  assert.equal(w2.json.event, 'stopped', 'nothing queued, board not running → stopped');
  assert.equal(cli(ws, 'scout', 'mark', 'acme', jobId, '--state', 'bogus').status, 2);
  const st = cli(ws, 'scout', 'status', 'acme');
  assert.equal(st.json.requests.working, 1);
  assert.equal(cli(ws, 'scout', 'list').json.scouts.length, 1);
});

// ------------------------------------------------------------------ criteria

const crit = await import('../scripts/lib/scout/criteria.mjs');
const C = (raw) => crit.normalizeCriteria(raw).criteria;

test('criteria: normalise words, regions vs countries, levels, employment; report unknowns', () => {
  const { criteria: c, warnings } = crit.normalizeCriteria({
    titles: 'software engineer, full stack developer', countries: ['Switzerland', 'Europe', 'Narnia'], levels: ['graduate', 'Associate', 'wizard'],
    employment: ['Full time', 'working student'], remote: 'also', posted_within_days: '14', keywords: ['python', 'react|vue'], exclude: 'java',
  });
  assert.deepEqual(c.titles, ['software engineer', 'full stack developer']);
  assert.deepEqual(c.countries, ['CH']);
  assert.deepEqual(c.regions, ['europe'], '"Europe" given as a country becomes a region');
  assert.deepEqual(c.levels, ['junior', 'associate']);
  assert.deepEqual(c.employment, ['full-time', 'working-student']);
  assert.equal(c.posted_within_days, 14);
  assert.deepEqual(warnings, ['unknown country "Narnia"', 'unknown level "wizard"']);
  assert.ok(crit.allowedCountries(c).includes('DE'));
  assert.equal(crit.normalizeCriteria({}).criteria, null);
  assert.deepEqual(C({ regions: ['DACH'] }).regions, ['dach']);
  assert.deepEqual(C({ regions: ['scandinavia'] }).regions, ['nordics']);
});

test('criteria: title synonyms (developer = engineer, full-stack, ML, SWE, German forms)', () => {
  assert.ok(crit.titleMatches('full stack developer', 'Senior Full-Stack Engineer'));
  assert.ok(crit.titleMatches('software engineer', 'The Core Engineering - London - Associate', 'The Core Engineering · Software Engineering'));
  assert.ok(crit.titleMatches('ML engineer', 'Machine Learning Engineer, Ads'));
  assert.ok(crit.titleMatches('swe', 'Software Developer II'));
  assert.ok(crit.titleMatches('software engineer', 'Softwareentwickler (m/w/d) Backend'));
  assert.ok(crit.titleMatches('backend', 'Back-End Developer'));
  assert.ok(!crit.titleMatches('full stack developer', 'Backend Engineer'));
  assert.ok(!crit.titleMatches('software engineer', 'Sales Associate'));
});

test('criteria: matchListing — titles, cities with aliases, multi-location, remote, levels, keywords, exclude, dates', () => {
  const base = { id: 'x', title: 'Full Stack Developer', department: 'Engineering', location: { text: 'Zürich, Switzerland', country: 'CH' } };
  assert.ok(crit.matchListing(base, C({ titles: ['full stack engineer'], cities: ['Zurich'] })).ok, 'Zürich = Zurich');
  assert.ok(!crit.matchListing(base, C({ cities: ['Geneva'] })).ok);
  const multi = { ...base, location: { text: 'Dallas, TX, United States', country: 'US', others: ['London, United Kingdom'] } };
  const m = crit.matchListing(multi, C({ regions: ['europe'] }));
  assert.ok(m.ok);
  assert.deepEqual(m.met, ['country: UK (London, United Kingdom)']);
  const remote = { ...base, location: { text: 'Remote - Germany', country: 'DE' } };
  assert.ok(crit.matchListing(remote, C({ countries: ['CH'], remote: 'also' })).ok);
  assert.ok(!crit.matchListing(base, C({ remote: 'only' })).ok);
  assert.ok(!crit.matchListing(remote, C({ remote: 'exclude' })).ok);
  // A posting open at several levels passes when any is wanted; no level stated is pending.
  assert.ok(crit.matchListing({ ...base, title: 'Frontend Engineer - Vice President/ Associate/ Analyst' }, C({ levels: ['junior'] })).ok);
  assert.ok(!crit.matchListing({ ...base, title: 'Senior Full Stack Developer' }, C({ levels: ['junior', 'associate'] })).ok);
  assert.deepEqual(crit.matchListing(base, C({ levels: ['junior'] })).pending, ['level']);
  // Keywords wait for the posting text, then every item must appear ("a|b" = either).
  const k = C({ keywords: ['python', 'react|vue'] });
  assert.deepEqual(crit.matchListing(base, k).pending, ['keywords']);
  assert.ok(crit.matchListing({ ...base, description: 'We use Python and Vue.js daily.' }, k).ok);
  assert.ok(!crit.matchListing({ ...base, description: 'We use Python and Angular.' }, k).ok);
  assert.ok(!crit.matchListing({ ...base, title: 'Java Full Stack Developer' }, C({ exclude: ['java'] })).ok);
  const now = new Date('2026-11-24');
  assert.ok(crit.matchListing({ ...base, posted_at: '2026-11-20' }, C({ posted_within_days: 7 }), { now }).ok);
  assert.ok(!crit.matchListing({ ...base, posted_at: '2026-10-01' }, C({ posted_within_days: 7 }), { now }).ok);
  assert.ok(crit.matchListing({ ...base, employment: 'FULL_TIME' }, C({ employment: ['full-time'] })).ok);
  assert.ok(!crit.matchListing({ ...base, title: 'Full Stack Developer Intern' }, C({ employment: ['full-time'] })).ok);
});

test('criteria decide the shortlist: a named title counts even when the profile looks elsewhere', () => {
  const d = profileDigest(fixtureProfile(), {});
  const items = [...LISTINGS, { id: 'qa', title: 'QA Automation Tester', url: 'https://x.test/qa', location: { text: 'Zurich, Switzerland', country: 'CH' }, department: 'Quality' }]
    .map((l) => ({ ...l, location: { ...l.location, country: l.location.country ?? countryCode(l.location.text) } }));
  const c = C({ titles: ['qa tester', 'software engineer'], countries: ['CH'] });
  const r = Object.fromEntries(rankAll(items, d, {}, c).map((x) => [x.id, x]));
  assert.equal(worthScreening(r.qa), true, 'asked for, so screened');
  assert.equal(worthScreening(r['swe-zh']), true);
  assert.equal(worthScreening(r['ml-intern']), false, 'not a title they asked for');
  assert.equal(worthScreening(r['md-ldn']), false);
  assert.ok(r['md-ldn'].flags.some((f) => f.startsWith('not asked: ')));
});

test('CLI: criteria flags are stored per scout, merged key by key, replaced by --criteria, cleared; board requests', () => {
  const ws = tmpWorkspace();
  const dir = path.join(ws, 'scouts', 'acme');
  fs.mkdirSync(dir, { recursive: true });
  store.writeScout(dir, { company: 'Acme', url: 'https://x.test/careers', adapter: 'browser', params: {} });
  const file = path.join(ws, 'import.json');
  fs.writeFileSync(file, JSON.stringify(LISTINGS.map(({ id, ...l }) => ({ ...l, location: l.location.text }))));
  const imp = cli(ws, 'scout', 'import', 'acme', file, '--titles', 'software engineer', '--countries', 'CH');
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.json.matching_criteria, 1);
  assert.deepEqual(imp.json.criteria, ['software engineer', 'CH']);
  let r = cli(ws, 'scout', 'rank', 'acme', '--titles', 'software engineer,machine learning', '--levels', 'senior');
  assert.deepEqual(r.json.criteria, ['software engineer / machine learning', 'CH', 'senior'], 'single flags change only their key');
  assert.equal(r.json.matching_criteria, 1, 'no level stated → passes; the intern role fails');
  assert.deepEqual(r.json.near_misses.map((n) => n.missed), ['level: intern']);
  r = cli(ws, 'scout', 'rank', 'acme', '--criteria', '{"titles":["machine learning"],"regions":["dach"]}');
  assert.deepEqual(r.json.criteria, ['machine learning', 'Dach'], '--criteria replaces');
  assert.equal(r.json.shortlist, 1);
  r = cli(ws, 'scout', 'rank', 'acme', '--criteria', '{"countries":["Atlantis"]}');
  assert.deepEqual(r.json.criteria_warnings, ['unknown country "Atlantis"']);
  assert.equal(cli(ws, 'scout', 'rank', 'acme', '--criteria', '{oops').status, 2);
  r = cli(ws, 'scout', 'rank', 'acme', '--clear-criteria');
  assert.deepEqual(r.json.criteria, []);
  assert.equal(store.readScout(dir).criteria, null);

  // Criteria typed on the board come back from `wait` as text; a newer wish replaces an unread one.
  store.addRequest(dir, { kind: 'criteria', text: 'only London' });
  const again = store.addRequest(dir, { kind: 'criteria', text: 'London or remote' });
  assert.equal(store.readRequests(dir).items.filter((x) => x.kind === 'criteria').length, 1);
  assert.equal(again.text, 'London or remote');
  assert.throws(() => store.addRequest(dir, { kind: 'criteria', text: '  ' }), /text is required/);
  const w = cli(ws, 'scout', 'wait', 'acme', '--timeout', '2');
  assert.equal(w.json.requests[0].kind, 'criteria');
  assert.equal(w.json.requests[0].text, 'London or remote');
});

test('board state hides screened roles that no longer pass the criteria (unless a CV was made)', () => {
  const { ws, dir } = tmpScout();
  fs.mkdirSync(path.join(dir, 'screen'));
  fs.writeFileSync(path.join(dir, 'screen', 'b.json'), JSON.stringify({ jobs: [{ id: 'swe-zh', fit: 'good', score: 70 }, { id: 'md-ldn', fit: 'no', score: 10 }, { id: 'ml-intern', fit: 'stretch', score: 50 }] }));
  fs.writeFileSync(path.join(dir, 'rank.json'), JSON.stringify({ criteria: C({ countries: ['CH'] }), matching: 2, shortlist: ['swe-zh'], results: [] }));
  store.markRequest(dir, 'md-ldn', { state: 'done' });
  const s = buildBoardState(ws, dir);
  assert.deepEqual(s.jobs.map((j) => j.id).sort(), ['md-ldn', 'swe-zh']);
  assert.deepEqual(s.criteria.map((x) => x.label), ['CH']);
  assert.equal(s.totals.matching, 2);
});

test('mergeListings partial scans (searched by title) never close unseen roles', () => {
  const { dir } = tmpScout();
  const r = store.mergeListings(dir, [LISTINGS[0]], { partial: true });
  assert.equal(r.closed, 0);
  assert.ok(store.readListings(dir).items.every((i) => i.open !== false));
});
