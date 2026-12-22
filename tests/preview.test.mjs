// Live preview: feedback store, layout mapping, keyword boxes, server security + SSE, CLI loop.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

process.env.DOSSIER_PREVIEW_POLL_MS = '60';
process.env.DOSSIER_PREVIEW_IDLE_MS = '400';

const store = await import('../scripts/lib/preview/store.mjs');
const layout = await import('../scripts/lib/preview/layout.mjs');
const { createPreviewServer } = await import('../scripts/lib/preview/server.mjs');
const { pageHtml, scriptJson } = await import('../scripts/lib/preview/page.mjs');

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, '..', 'scripts', 'dossier.mjs');

function tmpApp({ pass = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dossier-preview-'));
  fs.writeFileSync(path.join(dir, 'check.json'), JSON.stringify({ pass, errors: [], warnings: [], coverage: { must_haves: [], nice_to_haves: [], key_terms: { total: 0, found: [], missing: [] } } }));
  fs.writeFileSync(path.join(dir, 'selection.json'), JSON.stringify({ lang: 'en', sections: [] }));
  return dir;
}

// ------------------------------------------------------------------ store

test('feedback store: add, edit, delete, submit, round, reply', () => {
  const app = tmpApp();
  const a = store.addItem(app, { source: 'page', kind: 'comment', text: '  shorter please ', target: { doc: 'cv', entry_id: 'experience:x', bullet_id: 'b1', line_text: '• Did X', page: 1, bbox: [1, 2, 3, 4] } });
  assert.equal(a.id, 'r1-1');
  assert.equal(a.text, 'shorter please');
  assert.deepEqual(a.target, { doc: 'cv', entry_id: 'experience:x', bullet_id: 'b1', line_text: '• Did X', page: 1, bbox: [1, 2, 3, 4] });
  const b = store.addItem(app, { source: 'terminal', text: 'add Kubernetes', target: { entry_id: 'experience:x' } });
  assert.equal(b.id, 'r1-2');
  store.deleteItem(app, 'r1-1');
  const c = store.addItem(app, { source: 'page', kind: 'edit', text: 'New words', target: { entry_id: 'experience:x', bullet_id: 'b1' } });
  assert.equal(c.id, 'r1-3', 'ids are never reused after a delete');
  store.updateItem(app, 'r1-3', { text: 'Newer words' });
  assert.equal(store.readFeedback(app).items.find((i) => i.id === 'r1-3').text, 'Newer words');

  store.submit(app);
  let f = store.readFeedback(app);
  assert.equal(f.state, 'submitted');
  assert.ok(f.submitted_at);
  assert.throws(() => store.addItem(app, { source: 'page', text: 'late', target: {} }), (e) => e.status === 409);
  // A terminal request while submitted joins the batch.
  store.addItem(app, { source: 'terminal', text: 'also this', target: {} });
  assert.equal(store.waitResult(store.readFeedback(app)).items.length, 3);

  store.replyItem(app, 'r1-2', 'Not done: Kubernetes is not in your profile.');
  f = store.nextRound(app);
  assert.equal(f.round, 2);
  assert.equal(f.state, 'open');
  assert.equal(f.items.length, 0);
  assert.equal(f.previous[0].items.length, 3);
  assert.equal(f.previous[0].items.find((i) => i.id === 'r1-2').reply.text, 'Not done: Kubernetes is not in your profile.');
  // Replies can still land on an archived item.
  store.replyItem(app, 'r1-3', 'Applied.');
  assert.equal(store.readFeedback(app).previous[0].items.find((i) => i.id === 'r1-3').reply.text, 'Applied.');
  assert.equal(store.addItem(app, { source: 'page', text: 'next', target: {} }).id, 'r2-5');
});

test('feedback store: approve, terminal reopen, submit needs items', () => {
  const app = tmpApp();
  assert.throws(() => store.submit(app), /nothing to send/);
  store.approve(app, { by: 'page' });
  assert.equal(store.readFeedback(app).state, 'approved');
  assert.throws(() => store.addItem(app, { source: 'page', text: 'x', target: {} }), /approved/);
  store.addItem(app, { source: 'terminal', text: 'one more change', target: {} });
  const f = store.readFeedback(app);
  assert.equal(f.state, 'open');
  assert.equal(f.approved_at, null);
});

test('feedback store: undo items replace each other; keep clears the undo', () => {
  const app = tmpApp();
  const change = { kind: 'changed', section: 'experience', ref: 'experience:x', bullet_id: 'b1', before: 'old', after: 'new' };
  store.addItem(app, { kind: 'undo', text: 'old', change, target: { entry_id: 'experience:x', bullet_id: 'b1' } });
  store.addItem(app, { kind: 'undo', text: 'old', change, target: { entry_id: 'experience:x', bullet_id: 'b1' } });
  let f = store.readFeedback(app);
  assert.equal(f.items.length, 1);
  const key = store.changeKey(change);
  assert.equal(f.decisions[key], 'undo');
  store.setDecision(app, key, 'keep');
  f = store.readFeedback(app);
  assert.equal(f.items.length, 0);
  assert.equal(f.decisions[key], 'keep');
  // An "added" change can be undone with empty text (remove the bullet).
  const added = store.addItem(app, { kind: 'undo', text: '', change: { ...change, kind: 'added', before: null }, target: {} });
  assert.equal(added.text, '');
});

test('feedback store: validation', () => {
  const app = tmpApp();
  assert.throws(() => store.addItem(app, { kind: 'shout', text: 'x', target: {} }), /kind/);
  assert.throws(() => store.addItem(app, { text: '   ', target: {} }), /required/);
  assert.throws(() => store.addItem(app, { text: 'x'.repeat(4001), target: {} }), /longer/);
  assert.throws(() => store.addItem(app, { text: 'x', target: { bbox: [1, 2, 3] } }), /bbox/);
  assert.throws(() => store.addItem(app, { text: 'x', target: { doc: 'other' } }), /doc/);
  assert.throws(() => store.addItem(app, { text: 'x', target: { page: 'one' } }), /page/);
  assert.throws(() => store.addItem(app, { kind: 'edit', text: 'x', target: {} }), /entry_id/);
  assert.throws(() => store.addItem(app, { kind: 'undo', text: 'x', target: {} }), /change/);
  assert.throws(() => store.addItem(app, { source: 'web', text: 'x', target: {} }), /source/);
});

// ------------------------------------------------------------------ layout

const W = (x0, y0, text, w = 30, h = 10) => ({ x0, y0, x1: x0 + w, y1: y0 + h, text });
function line(words) {
  return { x0: Math.min(...words.map((w) => w.x0)), y0: Math.min(...words.map((w) => w.y0)), x1: Math.max(...words.map((w) => w.x1)), y1: Math.max(...words.map((w) => w.y1)), words };
}

test('parseBbox decodes entities and keeps word boxes', () => {
  const html = `<doc><page width="595.0" height="842.0"><flow><block><line xMin="10" yMin="20" xMax="90" yMax="30">
    <word xMin="10" yMin="20" xMax="40" yMax="30">R&amp;D</word><word xMin="45" yMin="20" xMax="90" yMax="30">&lt;AI&gt;&#39;s</word></line></block></flow></page></doc>`;
  const [p] = layout.parseBbox(html);
  assert.equal(p.width, 595);
  assert.equal(p.lines[0].words.map((w) => w.text).join(' '), "R&D <AI>'s");
  assert.deepEqual([p.lines[0].words[1].x0, p.lines[0].words[1].y1], [45, 30]);
});

test('groupRows merges left/right columns of one visual row', () => {
  const rows = layout.groupRows([
    line([W(400, 100, 'Zurich,'), W(440, 100, 'Switzerland')]),
    line([W(40, 100.4, 'Acme'), W(80, 100.4, 'Insurance')]),
    line([W(40, 115, 'Research')]),
  ]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].text, 'Acme Insurance Zurich, Switzerland');
  assert.equal(rows[1].text, 'Research');
});

test('similarity ignores bold markup, LaTeX dashes and hyphenation', () => {
  assert.equal(layout.similarity('Cut **runtime** by 60% -- fast', 'Cut runtime by 60% – fast'), 1);
  assert.ok(layout.similarity('implemen- ting the model', 'implementing the model') > 0.9);
  assert.ok(layout.similarity('Built a RAG search', 'Trained a vision model') < 0.3);
});

test('mapCvRows maps headings, summary, header lines and wrapped bullets', () => {
  const selection = {
    lang: 'en', summary: 'Engineer building **agentic** systems.',
    sections: [
      { key: 'experience', entries: [
        { ref: 'experience:acme', title: 'Engineer', bullets: [{ from: 'a1', text: 'Reduced runtime by **60%** with torch.fft across the whole pipeline.' }, { from: 'a2', text: 'Shipped the search service.' }] },
        { ref: 'experience:beta', title: 'Intern', bullets: [{ from: 'b1', text: 'Curated training datasets for model training.' }] },
      ] },
      { key: 'skills', rows: [{ label: 'ML', items: ['PyTorch'] }] },
    ],
  };
  let y = 50;
  const L = (...parts) => { const ws = []; let x = parts[0][0]; for (const t of parts.slice(1)) { ws.push(W(x, y, t)); x += 35; } y += 14; return line(ws); };
  const lines = [
    L([200], 'Jane', 'Doe'),
    L([40], 'Profile'),
    L([40], 'Engineer', 'building', 'agentic', 'systems.'),
    L([40], 'Experience'),
    L([40], 'Acme', 'Corp'),
    L([40], 'Engineer'),
    L([42], '•', 'Reduced', 'runtime', 'by', '60%', 'with', 'torch.fft'),
    L([77], 'across', 'the', 'whole', 'pipeline.'),
    L([42], '•', 'Shipped', 'the', 'search', 'service.'),
    L([40], 'Beta', 'GmbH'),
    L([40], 'Intern'),
    L([42], '•', 'Curated', 'training', 'datasets', 'for', 'model', 'training.'),
    L([40], 'Skills'),
    L([40], 'ML', 'PyTorch'),
  ];
  const pages = [{ width: 595, height: 842, rows: layout.groupRows(lines) }];
  // With a profile index, the org names identify header lines.
  const profileIndex = new Map([['experience:acme', { entry: { org: 'Acme Corp' } }], ['experience:beta', { entry: { org: 'Beta GmbH' } }]]);
  layout.mapCvRows(pages, selection, { profileIndex });
  const t = Object.fromEntries(pages[0].rows.map((r) => [r.text, r.target]));
  assert.equal(t['Jane Doe'].kind, 'header');
  assert.equal(t.Profile.kind, 'heading');
  assert.equal(t['Engineer building agentic systems.'].entry_id, 'summary');
  assert.equal(t['Engineer building agentic systems.'].editable, true);
  assert.equal(t['Acme Corp'].entry_id, 'experience:acme');
  assert.equal(t['• Reduced runtime by 60% with torch.fft'].bullet_id, 'a1');
  assert.equal(t['across the whole pipeline.'].bullet_id, 'a1', 'continuation line belongs to the same bullet');
  assert.equal(t['across the whole pipeline.'].edit_text, selection.sections[0].entries[0].bullets[0].text);
  assert.equal(t['• Shipped the search service.'].bullet_id, 'a2');
  assert.equal(t['Beta GmbH'].entry_id, 'experience:beta');
  assert.equal(t.Intern.entry_id, 'experience:beta');
  assert.equal(t['• Curated training datasets for model training.'].bullet_id, 'b1');
  assert.equal(t['ML PyTorch'].entry_id, 'skills');

  // Without a profile, header lines fall back to the entry of the next bullet group.
  const bare = [{ width: 595, height: 842, rows: layout.groupRows(lines) }];
  layout.mapCvRows(bare, selection);
  assert.equal(bare[0].rows.find((r) => r.text === 'Beta GmbH').target.entry_id, 'experience:beta');
});

test('mapLetterRows maps paragraph lines, not short header lines', () => {
  let y = 50;
  const L = (...ws) => { const l = line(ws.map((t, i) => W(40 + i * 35, y, t))); y += 14; return l; };
  const pages = [{ width: 595, height: 842, rows: layout.groupRows([L('Databricks'), L('Dear', 'Hiring', 'Team,'), L('Databricks', 'builds', 'Genie', 'Code', 'and'), L('I', 'built', 'Prism.'), L('Kind', 'regards,')]) }];
  layout.mapLetterRows(pages, { salutation: 'Dear Hiring Team,', paragraphs: ['Databricks builds Genie Code and I built Prism.'], closing: 'Kind regards,' });
  const ids = pages[0].rows.map((r) => r.target.bullet_id);
  assert.deepEqual(ids, [null, 'salutation', 'p1', 'p1', 'closing']);
});

test('keywordHits finds multi-word, plural, joined and slash terms', () => {
  let y = 50;
  const L = (...ws) => { const l = line(ws.map((t, i) => W(40 + i * 35, y, t))); y += 14; return l; };
  const pages = [{ rows: layout.groupRows([L('Built', 'AI', 'agents', 'with'), L('CI/CD', 'and', 'Node.js'), L('model', 'monitoring.')]) }];
  const h = layout.keywordHits({ cv: pages }, ['AI Agents', 'CI/CD', 'NodeJS', 'Model Monitoring', 'Databricks']);
  assert.equal(h['AI Agents'][0].boxes.length, 2);
  assert.equal(h['CI/CD'][0].boxes.length, 1);
  assert.equal(h.NodeJS[0].boxes.length, 1, 'node.js → "node js" joins to nodejs');
  assert.equal(h['Model Monitoring'][0].boxes.length, 2, 'matches across a line break');
  assert.deepEqual(h.Databricks, []);
  assert.equal(h['AI Agents'][0].doc, 'cv');
  assert.equal(h['AI Agents'][0].page, 1);
});

// ------------------------------------------------------------------ page

test('page HTML embeds data safely and never trusts file text', () => {
  const evil = '</script><script>alert(1)</script>';
  const html = pageHtml({ mode: 'static', data: { title: evil, docs: {} }, title: evil });
  assert.ok(!html.includes('<script>alert(1)'));
  assert.ok(html.includes('&lt;/script&gt;'));
  assert.equal(JSON.parse(scriptJson({ a: evil, b: ' ' })).a, evil);
  const js = fs.readFileSync(path.join(here, '..', 'scripts', 'lib', 'preview', 'assets', 'page.js'), 'utf8');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(js), 'the page builds DOM nodes, never HTML strings');
});

// ------------------------------------------------------------------ server

function request(port, { method = 'GET', path: p = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', (e) => (e.code === 'ECONNRESET' || e.code === 'EPIPE' ? resolve({ status: 'reset' }) : reject(e)));
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function sse(port, token) {
  const events = [];
  let resolveNext = null;
  const req = http.get({ host: '127.0.0.1', port, path: `/events?t=${token}`, headers: { Host: `127.0.0.1:${port}` } }, (res) => {
    let buf = '';
    res.on('data', (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = chunk.match(/^event: (.+)$/m)?.[1];
        if (ev) { events.push(ev); resolveNext?.(); }
      }
    });
  });
  return {
    events,
    async waitFor(name, ms = 3000) {
      const t0 = Date.now();
      while (!events.includes(name)) {
        if (Date.now() - t0 > ms) throw new Error(`no ${name} event; got ${events.join(',')}`);
        await new Promise((r) => { resolveNext = r; setTimeout(r, 50); });
      }
    },
    close() { req.destroy(); },
  };
}

test('server: token, host, JSON-only writes, body cap, item lifecycle, SSE', async () => {
  const app = tmpApp();
  const s = createPreviewServer(app, { token: 'tok123' });
  const port = await s.start(0);
  try {
    const sess = store.readSession(app);
    assert.equal(sess.port, port);
    assert.equal(sess.pid, process.pid);
    assert.match(sess.url, /^http:\/\/127\.0\.0\.1:\d+\/\?t=tok123$/);

    assert.equal((await request(port, { path: '/' })).status, 403);
    assert.equal((await request(port, { path: '/?t=nope' })).status, 403);
    assert.equal((await request(port, { path: '/?t=tok123', headers: { Host: 'evil.example:80' } })).status, 421);
    const page = await request(port, { path: '/?t=tok123' });
    assert.equal(page.status, 200);
    assert.match(page.headers['content-security-policy'], /default-src 'none'/);
    assert.equal(page.headers['referrer-policy'], 'no-referrer');

    const json = { 'Content-Type': 'application/json' };
    const item = JSON.stringify({ kind: 'comment', text: 'Shorter', target: { doc: 'cv', entry_id: 'summary' } });
    assert.equal((await request(port, { method: 'POST', path: '/api/items?t=tok123', headers: json, body: item })).status, 403, 'token in the URL alone cannot write');
    assert.equal((await request(port, { method: 'POST', path: '/api/items?t=tok123', headers: { 'X-Dossier-Token': 'tok123', 'Content-Type': 'text/plain' }, body: item })).status, 415);
    const big = await request(port, { method: 'POST', path: '/api/items?t=tok123', headers: { ...json, 'X-Dossier-Token': 'tok123' }, body: 'x'.repeat(70 * 1024) });
    assert.ok(big.status === 413 || big.status === 'reset');

    const events = sse(port, 'tok123');
    await events.waitFor('hello');
    const created = await request(port, { method: 'POST', path: '/api/items?t=tok123', headers: { ...json, 'X-Dossier-Token': 'tok123' }, body: item });
    assert.equal(created.status, 201);
    const id = JSON.parse(created.body).id;
    assert.equal(JSON.parse(created.body).source, 'page', 'the page cannot claim to be the terminal');
    await events.waitFor('feedback');

    const bad = await request(port, { method: 'POST', path: '/api/items?t=tok123', headers: { ...json, 'X-Dossier-Token': 'tok123' }, body: JSON.stringify({ kind: 'nope', text: 'x' }) });
    assert.equal(bad.status, 400);
    assert.match(JSON.parse(bad.body).error, /kind/);

    assert.equal((await request(port, { method: 'PATCH', path: `/api/items/${id}?t=tok123`, headers: { ...json, 'X-Dossier-Token': 'tok123' }, body: JSON.stringify({ text: 'Much shorter' }) })).status, 200);
    const state = JSON.parse((await request(port, { path: '/api/state?t=tok123' })).body);
    assert.equal(state.feedback.items[0].text, 'Much shorter');
    assert.equal(state.ats.source, 'fallback');
    assert.equal(state.integrity, null);
    assert.ok(state.changes.note);

    assert.equal((await request(port, { method: 'POST', path: '/api/submit?t=tok123', headers: { ...json, 'X-Dossier-Token': 'tok123' }, body: '{}' })).status, 200);
    assert.equal(store.readFeedback(app).state, 'submitted');
    assert.equal((await request(port, { method: 'DELETE', path: `/api/items/${id}?t=tok123`, headers: { 'X-Dossier-Token': 'tok123' } })).status, 409);

    store.nextRound(app);
    await events.waitFor('reload');
    events.events.length = 0;
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(path.join(app, 'check.json'), later, later); // a new build landed
    await events.waitFor('reload');

    assert.equal((await request(port, { method: 'POST', path: '/api/approve?t=tok123', headers: { ...json, 'X-Dossier-Token': 'tok123' }, body: '{}' })).status, 200);
    assert.equal(store.readFeedback(app).approved_by, 'page');
    events.close();
  } finally {
    await s.stop();
  }
  assert.ok(store.readSession(app).stopped_at);
});

test('server: a failing build is withheld from the page', async () => {
  const app = tmpApp({ pass: false });
  fs.mkdirSync(path.join(app, 'cv'));
  fs.writeFileSync(path.join(app, 'cv', 'resume.pdf'), '%PDF-1.4 not really');
  const s = createPreviewServer(app, { token: 't', writeSessionFile: false });
  const port = await s.start(0);
  try {
    const state = JSON.parse((await request(port, { path: '/api/state?t=t' })).body);
    assert.equal(state.docs.cv.blocked, true);
    assert.deepEqual(state.docs.cv.pages, []);
  } finally { await s.stop(); }
});

test('server: ATS extractor paths cannot leave the application folder', async () => {
  const app = tmpApp();
  fs.mkdirSync(path.join(app, 'cv'));
  fs.writeFileSync(path.join(app, 'cv', 'raw.txt'), 'line one\nline two\n');
  const check = JSON.parse(fs.readFileSync(path.join(app, 'check.json'), 'utf8'));
  check.ats = { extractors: { raw: 'cv/raw.txt', evil: '../../../../etc/hosts' }, issues: [{ extractor: 'raw', line: 2, line_text: 'line two', message: 'glued', severity: 'error' }], parse_score: 90 };
  fs.writeFileSync(path.join(app, 'check.json'), JSON.stringify(check));
  const s = createPreviewServer(app, { token: 't', writeSessionFile: false });
  const port = await s.start(0);
  try {
    const { ats } = JSON.parse((await request(port, { path: '/api/state?t=t' })).body);
    assert.deepEqual(Object.keys(ats.extractors), ['raw']);
    assert.equal(ats.issues.length, 1);
    assert.equal(ats.parse_score, 90);
  } finally { await s.stop(); }
});

test('server: exits by itself when idle', async () => {
  const app = tmpApp();
  let idle = false;
  const s = createPreviewServer(app, { token: 't', writeSessionFile: false, onIdle: () => { idle = true; } });
  await s.start(0);
  try {
    const t0 = Date.now();
    while (!idle && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 50));
    assert.ok(idle, 'onIdle fired after DOSSIER_PREVIEW_IDLE_MS');
  } finally { await s.stop(); }
});

// ------------------------------------------------------------------ CLI loop

function cli(...args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, DOSSIER_PREVIEW_IDLE_MS: '600000' } });
  return { status: r.status, json: r.stdout.trim() ? JSON.parse(r.stdout) : null, stderr: r.stderr };
}

test('CLI: preview start → add → (page submits) → wait → round → stop', async () => {
  const app = tmpApp();
  const started = cli('preview', app, '--no-open');
  assert.equal(started.status, 0, started.stderr);
  try {
    assert.equal(started.json.opened, false);
    assert.equal(started.json.round, 1);
    assert.ok(started.json.pid !== process.pid);
    const again = cli('preview', app, '--no-open');
    assert.equal(again.json.reused, true);
    assert.equal(again.json.pid, started.json.pid);

    const added = cli('preview', 'add', app, '--text', 'Lead with the 60% result', '--entry', 'experience:uzh', '--bullet', 'uzh-fft');
    assert.equal(added.json.added.source, 'terminal');
    assert.deepEqual([added.json.added.target.entry_id, added.json.added.target.bullet_id], ['experience:uzh', 'uzh-fft']);

    const timedOut = cli('preview', 'wait', app, '--timeout', '1');
    assert.equal(timedOut.json.timeout, true);
    assert.equal(timedOut.json.state, 'open');

    // The page presses "Send changes".
    const { port, token } = store.readSession(app);
    const sent = await request(port, { method: 'POST', path: `/api/submit?t=${token}`, headers: { 'Content-Type': 'application/json', 'X-Dossier-Token': token }, body: '{}' });
    assert.equal(sent.status, 200);
    const waited = cli('preview', 'wait', app, '--timeout', '5');
    assert.equal(waited.json.state, 'submitted');
    assert.equal(waited.json.items.length, 1);

    const replied = cli('preview', 'reply', app, '--id', waited.json.items[0].id, '--text', 'Done.');
    assert.equal(replied.json.replied.reply.text, 'Done.');
    const round = cli('preview', 'round', app);
    assert.equal(round.json.round, 2);
    assert.equal(round.json.state, 'open');
    assert.equal(store.readSession(app).round, 2);

    const approved = cli('preview', 'approve', app);
    assert.equal(approved.json.state, 'approved');
    assert.equal(cli('preview', 'wait', app).json.approved_by, 'terminal');
    assert.equal(cli('preview', 'status', app).json.running, true);
  } finally {
    const stopped = cli('preview', 'stop', app);
    assert.equal(stopped.json.stopped, true);
  }
  assert.equal(cli('preview', 'status', app).json.running, false);
});

test('CLI: preview refuses a build whose checks fail', () => {
  const r = cli('preview', tmpApp({ pass: false }), '--no-open');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not passed/);
});

test('server: one Approve on the page makes the final files and serves only those', async () => {
  const app = tmpApp();
  fs.writeFileSync(path.join(app, 'job.json'), JSON.stringify({ company: 'Acme AG', role: 'ML Engineer' }));
  fs.mkdirSync(path.join(app, 'cv'));
  fs.writeFileSync(path.join(app, 'cv', 'resume.pdf'), '%PDF-1.4 test');
  fs.writeFileSync(path.join(app, 'secret.txt'), 'not for the page');
  const prev = process.env.DOSSIER_WORKSPACE;
  process.env.DOSSIER_WORKSPACE = path.join(here, 'fixtures', 'workspace');
  const s = createPreviewServer(app, { token: 'tok', writeSessionFile: false });
  const port = await s.start(0);
  const json = { 'Content-Type': 'application/json', 'X-Dossier-Token': 'tok' };
  try {
    const r = await request(port, { method: 'POST', path: '/api/approve?t=tok', headers: json, body: '{}' });
    assert.equal(r.status, 200);
    const f = JSON.parse(r.body);
    assert.equal(f.state, 'approved');
    assert.ok(f.finalized.files.includes('Example_Alex_CV_AcmeAG.pdf'), JSON.stringify(f.finalized));
    assert.ok(fs.existsSync(path.join(app, 'Example_Alex_CV_AcmeAG.pdf')));
    const pdf = await request(port, { path: '/files/Example_Alex_CV_AcmeAG.pdf?t=tok' });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers['content-type'], 'application/pdf');
    assert.match(pdf.headers['content-disposition'], /^inline/);
    assert.match((await request(port, { path: '/files/Example_Alex_CV_AcmeAG.pdf?t=tok&download=1' })).headers['content-disposition'], /^attachment/);
    for (const bad of ['secret.txt', '..%2Fsecret.txt', 'check.json', '%2Fetc%2Fpasswd']) {
      assert.equal((await request(port, { path: `/files/${bad}?t=tok` })).status, 404, bad);
    }
    assert.equal((await request(port, { path: '/files/Example_Alex_CV_AcmeAG.pdf' })).status, 403, 'needs the token');
    // A new round (a new build) withdraws the files from the page.
    store.nextRound(app);
    assert.equal(store.readFeedback(app).finalized, undefined);
    assert.equal((await request(port, { path: '/files/Example_Alex_CV_AcmeAG.pdf?t=tok' })).status, 404);
  } finally {
    await s.stop();
    if (prev === undefined) delete process.env.DOSSIER_WORKSPACE; else process.env.DOSSIER_WORKSPACE = prev;
  }
});

test('page: Approve is one click unless requests are unsent; the banner offers the final files', () => {
  const js = fs.readFileSync(path.join(here, '..', 'scripts', 'lib', 'preview', 'assets', 'page.js'), 'utf8');
  assert.match(js, /const armed = n > 0 && isOpen\(\)/);
  assert.match(js, /function finalBanner/);
  assert.doesNotMatch(js, /Claude is finalising your documents/);
});
