// Per-bullet version history (design v0.3 §6.4): archive selection.json on every build as
// history/vN-selection.json and diff two selections bullet by bullet.
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './util.mjs';

// vN-selection.json (a build) and vN-selection.<label>.json (e.g. .pre-review) snapshots.
const SNAP_RE = /^v(\d+)-selection(?:\.([\w-]+))?\.json$/;

function snapshots(appDir) {
  const dir = path.join(appDir, 'history');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).map((f) => ({ f, m: f.match(SNAP_RE) })).filter((x) => x.m)
    .map(({ f, m }) => ({ version: Number(m[1]), label: m[2] ?? null, path: path.join(dir, f) }))
    // Highest version first; for one version the plain build snapshot wins over labelled ones.
    .sort((a, b) => b.version - a.version || (a.label ? 1 : 0) - (b.label ? 1 : 0));
}

/** Stable JSON (sorted keys) so key order never makes two selections "different". */
export function canonical(x) {
  if (Array.isArray(x)) return `[${x.map(canonical).join(',')}]`;
  if (x && typeof x === 'object') return `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canonical(x[k])}`).join(',')}}`;
  return JSON.stringify(x ?? null);
}

/** All history snapshots, newest first: [{version, label, path}]. */
export function listHistory(appDir) {
  return snapshots(appDir);
}

/** Latest snapshot (plain vN-selection.json preferred within a version) or null. */
export function latestHistory(appDir) {
  const s = snapshots(appDir)[0];
  return s ? { version: s.version, path: s.path, selection: readJson(s.path) } : null;
}

/**
 * Copy APP/selection.json to APP/history/vN-selection.json, N = 1 + the highest N of any
 * selection snapshot. Skipped (returns the existing version) when identical to the latest.
 * Other build artifacts of the same build may reuse the returned `version`.
 */
export function archiveSelection(appDir) {
  const src = path.join(appDir, 'selection.json');
  if (!fs.existsSync(src)) return { version: null, path: null, skipped: true, reason: 'no selection.json' };
  const cur = readJson(src);
  const latest = latestHistory(appDir);
  if (latest && canonical(latest.selection) === canonical(cur)) {
    return { version: latest.version, path: latest.path, skipped: true };
  }
  const version = (latest?.version ?? 0) + 1;
  const out = path.join(appDir, 'history', `v${version}-selection.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.copyFileSync(src, out);
  return { version, path: out, skipped: false };
}

// ---------------------------------------------------------------------------------------

const wordSet = (s) => new Set(String(s ?? '').toLowerCase().replace(/\*\*/g, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));
function similarity(a, b) {
  const A = wordSet(a); const B = wordSet(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const w of A) if (B.has(w)) n += 1;
  return n / (A.size + B.size - n);
}

function entriesOf(sel) {
  const map = new Map();
  for (const s of sel?.sections ?? []) {
    if (s.key === 'skills') continue;
    for (const e of s.entries ?? []) map.set(e.ref, { section: s.key, entry: e });
  }
  return map;
}

function skillRows(sel) {
  const rows = new Map();
  for (const s of sel?.sections ?? []) if (s.key === 'skills') for (const r of s.rows ?? []) rows.set(r.label, (r.items ?? []).join(', '));
  return rows;
}

const bulletKey = (b, i) => b.from ?? b.id ?? `#${i}`;

/**
 * Diff two selection.json objects. Bullets align by bullet id (`from`) within the same entry
 * ref; bullets left over in an entry are then paired by wording similarity (a reworded bullet
 * whose source id changed), else reported as added / removed. Entry fields title / tagline /
 * tech, the summary, headline and skills rows are diffed too (bullet_id null, `field` set).
 * Returns {changes: [{kind, section, ref, bullet_id, field?, before, after, source}], unchanged}.
 */
export function diffSelections(prev, cur) {
  const changes = [];
  let unchanged = 0;
  const push = (c) => changes.push({ kind: c.kind, section: c.section, ref: c.ref ?? null, bullet_id: c.bullet_id ?? null,
    ...(c.field ? { field: c.field } : {}), before: c.before ?? null, after: c.after ?? null, source: c.source ?? null,
    ...(c.previous_source ? { previous_source: c.previous_source } : {}) });

  for (const [field, section] of [['summary', 'summary'], ['headline', 'header']]) {
    const a = field === 'summary' ? prev?.summary : prev?.header?.headline;
    const b = field === 'summary' ? cur?.summary : cur?.header?.headline;
    if ((a ?? null) === (b ?? null)) continue;
    push({ kind: a == null ? 'added' : b == null ? 'removed' : 'changed', section, field, before: a, after: b });
  }

  const P = entriesOf(prev);
  const C = entriesOf(cur);
  const refs = [...new Set([...C.keys(), ...P.keys()])];
  for (const ref of refs) {
    const p = P.get(ref); const c = C.get(ref);
    const section = (c ?? p).section;
    const pb = p?.entry.bullets ?? []; const cb = c?.entry.bullets ?? [];
    if (!p || !c) {
      const kind = p ? 'removed' : 'added';
      const list = p ? pb : cb;
      if (!list.length) push({ kind, section, ref, field: 'entry', before: p ? ref : null, after: c ? ref : null });
      list.forEach((b, i) => push({ kind, section, ref, bullet_id: bulletKey(b, i), before: p ? b.text : null, after: c ? b.text : null, source: bulletKey(b, i) }));
      continue;
    }
    for (const field of ['title', 'tagline', 'tech', 'compact']) {
      const a = p.entry[field]; const b = c.entry[field];
      if (canonical(a) === canonical(b)) continue;
      const show = (v) => (Array.isArray(v) ? v.join(', ') : v ?? null);
      push({ kind: 'changed', section, ref, field, before: show(a), after: show(b) });
    }
    if (p.section !== c.section) push({ kind: 'changed', section: c.section, ref, field: 'section', before: p.section, after: c.section });

    const prevBy = new Map(pb.map((b, i) => [bulletKey(b, i), b]));
    const matched = new Set();
    const leftCur = [];
    cb.forEach((b, i) => {
      const k = bulletKey(b, i);
      const old = prevBy.get(k);
      if (!old) { leftCur.push({ b, k }); return; }
      matched.add(k);
      if (old.text === b.text) unchanged += 1;
      else push({ kind: 'changed', section, ref, bullet_id: k, before: old.text, after: b.text, source: k });
    });
    const leftPrev = pb.map((b, i) => ({ b, k: bulletKey(b, i) })).filter((x) => !matched.has(x.k));
    for (const { b, k } of leftCur) {
      let best = -1; let score = 0;
      leftPrev.forEach((x, j) => { const s = similarity(x.b.text, b.text); if (s > score) { score = s; best = j; } });
      if (best >= 0 && score >= 0.3) {
        const [old] = leftPrev.splice(best, 1);
        push({ kind: 'changed', section, ref, bullet_id: k, before: old.b.text, after: b.text, source: k, previous_source: old.k });
      } else push({ kind: 'added', section, ref, bullet_id: k, before: null, after: b.text, source: k });
    }
    for (const { b, k } of leftPrev) push({ kind: 'removed', section, ref, bullet_id: k, before: b.text, after: null, source: k });
  }

  const PR = skillRows(prev); const CR = skillRows(cur);
  for (const label of new Set([...CR.keys(), ...PR.keys()])) {
    const a = PR.get(label); const b = CR.get(label);
    if (a === b) continue;
    push({ kind: a == null ? 'added' : b == null ? 'removed' : 'changed', section: 'skills', ref: `skills:${label}`, field: 'row', before: a, after: b });
  }
  return { changes, unchanged };
}
