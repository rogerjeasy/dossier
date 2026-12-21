(() => {
  'use strict';
  const boot = JSON.parse(document.getElementById('boot').textContent);
  const TOKEN = boot.token;
  const $ = (s, el = document) => el.querySelector(s);
  const MOBILE = () => window.matchMedia('(max-width: 900px)').matches;

  // ------------------------------------------------------------ DOM helper (text only, never innerHTML)
  const SVG_TAGS = new Set(['svg', 'path', 'circle', 'polyline', 'line', 'rect']);
  // Job URLs come from scraped careers pages: only http(s) and same-origin paths may become links.
  function safeUrl(u) {
    try { return ['http:', 'https:'].includes(new URL(String(u), location.href).protocol) ? String(u) : null; } catch { return null; }
  }
  function h(tag, attrs, ...kids) {
    const el = SVG_TAGS.has(tag) ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
    for (const [k, v] of Object.entries(attrs ?? {})) {
      if (v == null || v === false) continue;
      if (k === 'href' && !safeUrl(v)) continue;
      if (k === 'class') el.setAttribute('class', v);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return el;
  }
  const ICONS = {
    check: 'M3.5 8.5l3 3 6-7',
    x: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
    warn: 'M8 2.8l5.6 10H2.4L8 2.8zM8 7v2.6M8 11.4v.01',
    dot: 'M8 6.4a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2z',
    minus: 'M4.5 8h7',
    ext: 'M9.5 3h3.5v3.5M13 3L7.5 8.5M11 9.5V13H3V5h3.5',
    doc: 'M4.5 2h5l3 3v9h-8zM9.5 2v3h3M6.5 8.5h4M6.5 11h4',
    search: 'M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM14 14l-3.4-3.4',
    spark: 'M8 2v2.5M8 11.5V14M2 8h2.5M11.5 8H14M3.8 3.8l1.8 1.8M10.4 10.4l1.8 1.8M3.8 12.2l1.8-1.8M10.4 5.6l1.8-1.8',
    back: 'M10 3L5 8l5 5',
    chev: 'M4 6l4 4 4-4',
    sliders: 'M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6M10 3v3M6 10v3',
    info: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 7.2V11M8 5v.01',
    inbox: 'M2 9l2-6h8l2 6v4H2zM2 9h3.5l1 2h3l1-2H14',
    target: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 11A3 3 0 1 0 8 5a3 3 0 0 0 0 6zM8 8.01V8',
    send: 'M2.5 8L13.5 2.5 9.5 13.5 7.5 9z',
    eyeoff: 'M2 2l12 12M6.6 6.7A2 2 0 0 0 9.3 9.4M4.2 4.4C2.9 5.3 2 6.6 1.6 8c1 2.8 3.6 4.7 6.4 4.7 1.2 0 2.3-.3 3.3-.9M7 3.4c.3 0 .7-.1 1-.1 2.8 0 5.4 1.9 6.4 4.7-.3.9-.8 1.7-1.4 2.4',
    refresh: 'M13 3v3.5H9.5M3 13V9.5h3.5M12.3 6.5A5 5 0 0 0 3.6 5.1M3.7 9.5a5 5 0 0 0 8.7 1.4',
    people: 'M6 7.4a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4zM2 13c.4-2.3 2-3.6 4-3.6s3.6 1.3 4 3.6M10.6 3.2a2.2 2.2 0 0 1 0 4.2M11.9 9.6c1.2.4 1.9 1.6 2.1 3.4',
  };
  const icon = (n, cls) => h('svg', { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: cls }, h('path', { d: ICONS[n] }));

  // ------------------------------------------------------------ state
  let S = null;
  const ui = {
    tab: null, q: '', country: '', sort: 'fit', newOnly: false, warmOnly: false, showHidden: false, hideBlocked: false,
    sel: null, picked: new Set(), busy: new Set(), editCriteria: false, critDraft: '', postingOpen: new Set(), mobileOpen: false, loaded: false,
  };
  // Filters are remembered per board: every scout is served from the same origin, so one shared
  // key would carry e.g. a Germany filter from one company's board into another's.
  const storeKey = () => `dossier-board:${S?.company ?? ''}`;
  function restore() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storeKey()) ?? 'null');
      if (saved) Object.assign(ui, { tab: saved.tab ?? null, country: saved.country ?? '', sort: saved.sort ?? 'fit', sel: saved.sel ?? null });
    } catch { /* fresh */ }
  }
  const persist = () => { if (!S) return; try { sessionStorage.setItem(storeKey(), JSON.stringify({ tab: ui.tab, country: ui.country, sort: ui.sort, sel: ui.sel })); } catch { /* private mode */ } };

  const api = (p) => `${p}${p.includes('?') ? '&' : '?'}t=${encodeURIComponent(TOKEN)}`;
  async function call(method, p, body) {
    const r = await fetch(api(p), { method, headers: { 'X-Dossier-Token': TOKEN, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  }
  async function load() {
    const r = await fetch(api('/api/state'));
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const first = !S;
    S = await r.json();
    if (first) restore();
    ui.loaded = true;
    render();
  }

  let toastTimer = null;
  function toast(msg, err = false) {
    const t = $('#toast');
    t.replaceChildren(icon(err ? 'warn' : 'check'), h('span', {}, msg));
    t.className = `toast show${err ? ' err' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'toast'; }, 4200);
  }
  async function act(key, fn, okMsg) {
    if (ui.busy.has(key)) return false;
    ui.busy.add(key); render();
    try { await fn(); if (okMsg) toast(okMsg); await load(); return true; } catch (e) { toast(e.message, true); return false; } finally { ui.busy.delete(key); render(); }
  }

  // ------------------------------------------------------------ helpers
  const FIT_LABEL = { strong: 'Strong match', good: 'Good match', stretch: 'Stretch', no: 'Not a fit' };
  const STATE_LABEL = { queued: 'Queued', working: 'Writing', review: 'Ready for review', done: 'Final PDFs', failed: 'Couldn’t finish' };
  const fmtDate = (iso) => { if (!iso) return ''; const d = new Date(iso); return Number.isFinite(d.getTime()) ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : ''; };
  const flagOf = (cc) => (cc && /^[A-Z]{2}$/.test(cc) ? String.fromCodePoint(...[...(cc === 'UK' ? 'GB' : cc)].map((c) => 127397 + c.charCodeAt(0))) : '');
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return 'the careers site'; } };
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const activeReq = (j) => (j.request && j.request.state !== 'cancelled' ? j.request : null);
  const sep = () => h('span', { class: 's', 'aria-hidden': 'true' });
  const join = (bits) => bits.filter(Boolean).flatMap((b, i) => (i ? [sep(), b] : [b]));

  // ------------------------------------------------------------ freshness + legitimacy (risk, never a verdict)
  const OLDER_AFTER = 30;
  function ageText(j, short = false) {
    if (j.age_days == null) return null;
    const d = j.age_days;
    const when = d === 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
    if (short) return j.age_from === 'posted' ? `Posted ${when}` : `Seen ${when}`;
    return j.age_from === 'posted' ? `Posted ${when}` : `First seen ${when} (the site gives no posting date)`;
  }
  const GHOST_SHORT = { reposted: 'reposted', evergreen: 'talent pool', old: 'old posting', 'long-open': 'open for long', 'no-salary': 'no salary' };
  const isBlocked = (j) => j.legit?.gates?.status === 'blocked';
  const riskyGhost = (j) => ['medium', 'high'].includes(j.legit?.ghost?.level);
  const riskyScam = (j) => ['medium', 'high'].includes(j.legit?.scam?.level);
  function legitPills(j) {
    const L = j.legit;
    const out = [];
    if (L && isBlocked(j)) out.push(h('span', { class: 'pill blocked', title: 'A hard requirement your profile doesn’t show — open the role for the phrase it’s based on' }, `Blocked: ${L.gates.label}`));
    if (L && riskyScam(j)) out.push(h('span', { class: 'pill risk scam', title: L.scam.signals.map((x) => x.label).join('\n') }, icon('warn'), 'Scam signals'));
    if (L && riskyGhost(j)) out.push(h('span', { class: 'pill risk', title: L.ghost.signals.map((x) => x.label).join('\n') }, `Ghost risk: ${GHOST_SHORT[L.ghost.signals.slice().sort((a, b) => (b.key === 'reposted') - (a.key === 'reposted'))[0]?.key] ?? L.ghost.level}`));
    else if (j.age_days != null && j.age_days > OLDER_AFTER && j.open) out.push(h('span', { class: 'pill soft', title: ageText(j) }, 'Older posting'));
    return out;
  }
  function legitSec(j, flags = []) {
    const L = j.legit;
    const items = [];
    const li = (cls, ic, text, sub) => h('li', {}, h('span', { class: `ic ${cls}` }, icon(ic)), h('span', {}, text, sub ? h('span', { class: 'sub' }, sub) : null));
    const quote = (g) => [g.evidence ? `“${g.evidence}”` : null, g.detail].filter(Boolean).join(' — ');
    for (const g of (L?.gates?.items ?? []).filter((x) => x.status !== 'ok')) {
      items.push(li(g.status === 'blocked' ? 'blocker' : 'unclear', g.status === 'blocked' ? 'x' : 'minus', `${g.status === 'blocked' ? 'Likely blocked' : 'Check'}: ${g.label}`, quote(g)));
    }
    for (const x of L?.scam?.signals ?? []) items.push(li('blocker', 'warn', `Scam warning sign: ${x.label}`, x.evidence ? `“${x.evidence}”` : null));
    for (const x of L?.ghost?.signals ?? []) items.push(li(riskyGhost(j) ? 'major' : 'minor', riskyGhost(j) ? 'warn' : 'dot', `Ghost-job risk: ${x.label}`, null));
    if (L?.removed?.length) {
      items.push(li('minor', 'eyeoff', `dossier removed ${plural(L.removed.length, 'hidden or instruction-like passage')} from this posting before anyone read it`,
        L.removed.slice(0, 2).map((r) => `${r.reason}${r.text ? `: “${r.text}”` : ''}`).join(' · ')));
    }
    if (j.age_days != null && j.age_days > OLDER_AFTER && !(L?.ghost?.signals ?? []).some((x) => x.key === 'old')) items.push(li('minor', 'dot', `Older posting — ${ageText(j).toLowerCase()}`, null));
    for (const f of flags) items.push(li('major', 'warn', f, null));
    if (!items.length) return null;
    const risky = L && (isBlocked(j) || riskyGhost(j) || riskyScam(j) || L.gates?.status === 'unclear');
    return sec('Worth knowing', null, h('ul', { class: 'checks' }, items),
      risky ? h('p', { class: 'hint' }, 'Risk signals from the posting and dossier’s re-scans — not verdicts. The role stays on the board; check the source before you spend time on it, and tell Claude if a gate is wrong (your profile may be missing a language or a permit).') : null);
  }

  // ------------------------------------------------------------ tabs + filtering
  const TABS = [
    { key: 'matches', label: 'Matches', test: (j) => j.verdict && ['strong', 'good'].includes(j.verdict.fit), sw: 'var(--strong)' },
    { key: 'stretch', label: 'Stretch', test: (j) => j.verdict?.fit === 'stretch', sw: 'var(--stretch)' },
    { key: 'no', label: 'Not a fit', test: (j) => j.verdict?.fit === 'no', sw: 'var(--no)' },
    { key: 'wait', label: 'To screen', test: (j) => !j.verdict, sw: 'var(--border-strong)' },
    { key: 'mine', label: 'Your CVs', test: (j) => Boolean(activeReq(j)) || Boolean(j.application) },
    { key: 'all', label: 'All', test: () => true },
  ];
  const baseVisible = (j) => (ui.showHidden || !j.hidden);
  function tabCount(t) { return S.jobs.filter((j) => baseVisible(j) && t.test(j)).length; }
  function defaultTab() {
    const c = Object.fromEntries(TABS.map((t) => [t.key, tabCount(t)]));
    if (c.mine && S.jobs.some((j) => ['queued', 'working', 'review'].includes(activeReq(j)?.state))) return c.matches ? 'matches' : 'mine';
    if (c.matches) return 'matches';
    if (c.stretch) return 'stretch';
    if (c.wait) return 'wait';
    return 'all';
  }
  function filtered() {
    const tab = TABS.find((t) => t.key === ui.tab) ?? TABS[0];
    let list = S.jobs.filter((j) => baseVisible(j) && tab.test(j));
    if (ui.newOnly) list = list.filter((j) => j.is_new);
    if (ui.warmOnly) list = list.filter((j) => j.warm?.count);
    if (ui.hideBlocked) list = list.filter((j) => !isBlocked(j));
    if (ui.country) list = list.filter((j) => (j.location?.country ?? '—') === ui.country);
    if (ui.q) {
      const words = ui.q.toLowerCase().split(/\s+/).filter(Boolean);
      list = list.filter((j) => { const hay = [j.title, j.department, j.location?.text, j.seniority, j.verdict?.headline].join(' ').toLowerCase(); return words.every((w) => hay.includes(w)); });
    }
    if (ui.sort === 'new') list = [...list].sort((a, b) => String(b.first_seen ?? '').localeCompare(String(a.first_seen ?? '')) || (b.verdict?.score ?? 0) - (a.verdict?.score ?? 0));
    if (ui.sort === 'title') list = [...list].sort((a, b) => a.title.localeCompare(b.title));
    return list;
  }

  // ------------------------------------------------------------ app bar, notice, hero
  function renderAppbar() {
    const q = S.queue;
    const qbits = [];
    if (q.working) qbits.push(h('span', { class: 'qi' }, h('span', { class: 'pill state' }, h('span', { class: 'spin' }), 'Writing'), h('b', {}, q.working)));
    if (q.queued) qbits.push(h('span', { class: 'qi' }, 'Queued ', h('b', {}, q.queued)));
    if (q.review) qbits.push(h('span', { class: 'qi' }, 'To review ', h('b', {}, q.review)));
    $('#appbar').replaceChildren(
      h('div', { class: 'brand' }, 'dossier'),
      h('nav', { class: 'crumbs', 'aria-label': 'Location' }, h('span', {}, 'Job board'), h('span', { class: 'sep', 'aria-hidden': 'true' }, '/'), h('b', {}, S.company)),
      h('span', { class: 'grow' }),
      h('span', { class: 'queue', 'aria-live': 'polite' }, qbits),
      h('span', { class: `listen${S.listening ? ' on' : ''}`, title: S.listening ? 'Claude picks up what you click right away' : 'What you click is saved; Claude picks it up when you’re back in the terminal' },
        h('span', { class: 'dot' }), S.listening ? 'Claude is listening' : 'Claude is away'),
    );
  }

  function renderNotice() {
    const n = $('#notice');
    const waiting = S.queue.queued > 0 || S.screen_request?.state === 'queued' || S.criteria_request?.state === 'queued';
    if (waiting && !S.listening) {
      n.hidden = false;
      n.replaceChildren(icon('info'), h('span', {}, 'Your requests are saved. Claude isn’t listening right now — say ', h('code', {}, 'check the job board'), ' in the terminal and it picks them up.'));
    } else n.hidden = true;
  }

  function renderHero() {
    const t = S.totals;
    const sub = [
      h('span', {}, `${t.open.toLocaleString()} open roles`),
      t.matching != null ? h('span', {}, `${t.matching} match what you asked for`) : h('span', {}, `${t.shortlisted} relevant to your profile`),
      h('span', {}, `${t.screened} screened`),
      S.source_url ? h('a', { href: S.source_url, target: '_blank', rel: 'noopener noreferrer' }, `Read ${fmtDate(S.fetched_at)} from ${host(S.source_url)}`) : h('span', {}, `Read ${fmtDate(S.fetched_at)}`),
      t.new ? h('span', { class: 'pill new' }, `${t.new} new since ${fmtDate(S.previous_fetch)}`) : null,
    ].filter(Boolean);
    const seg = [['strong', t.strong, 'Strong'], ['good', t.good, 'Good'], ['stretch', t.stretch, 'Stretch'], ['no', t.no, 'Not a fit'], ['wait', t.unscreened, 'To screen']];
    const total = seg.reduce((a, [, n]) => a + n, 0) || 1;
    $('#hero').replaceChildren(
      h('div', {}, h('h1', {}, S.company), h('p', { class: 'sub' }, sub.flatMap((b, i) => (i ? [h('span', { class: 'sep', 'aria-hidden': 'true' }), b] : [b])))),
      h('div', { class: 'dist', role: 'img', 'aria-label': seg.map(([, n, l]) => `${n} ${l}`).join(', ') },
        h('div', { class: 'dbar' }, seg.filter(([, n]) => n).map(([k, n]) => h('span', { class: k, style: `flex-grow:${n / total}`, title: `${n} ${k}` }))),
        h('div', { class: 'legend' }, seg.filter(([, n]) => n).map(([k, n, l]) => h('span', {}, h('i', { class: k, style: `background:var(--${k === 'wait' ? 'border-strong' : k})` }), h('b', {}, n), l)))),
    );
  }

  // ------------------------------------------------------------ criteria
  const EXAMPLE = 'e.g. software engineer or full stack developer, Switzerland or anywhere in Europe, junior to associate, Python, no Java, posted in the last 2 weeks, visa sponsorship';
  function renderCriteria() {
    const box = $('#criteria');
    const cr = S.criteria_request;
    const row = [icon('sliders')];
    if (S.criteria.length) {
      row.push(h('span', { class: 'clabel' }, 'Looking for'));
      row.push(h('span', { class: 'cchips' }, S.criteria.map((c) => h('span', { class: `cchip ${c.key}`, title: c.key === 'notes' ? `Checked by the screener on every role: ${c.label}` : c.label }, c.label))));
    } else {
      row.push(h('span', { class: 'clabel' }, 'Showing the roles that fit your profile. Tell Claude what you’re after to narrow it down.'));
    }
    row.push(h('span', { class: 'grow' }));
    if (S.criteria.length && S.totals.matching != null) row.push(h('span', { class: 'cmatch' }, h('b', {}, S.totals.matching), ` of ${S.totals.open.toLocaleString()} match`));
    if (!ui.editCriteria) row.push(h('button', { class: 'btn small', type: 'button', onclick: () => { ui.editCriteria = true; renderCriteria(); $('#crit-input')?.focus(); } }, S.criteria.length ? 'Change' : 'Narrow it down'));
    const kids = [h('div', { class: 'crow' }, row)];
    if (ui.editCriteria) {
      const input = h('textarea', { id: 'crit-input', rows: '2', placeholder: EXAMPLE, 'aria-label': 'What are you looking for?', maxlength: '1500' });
      input.value = ui.critDraft;
      input.addEventListener('input', () => { ui.critDraft = input.value; });
      const close = () => { ui.editCriteria = false; renderCriteria(); };
      const send = async () => {
        const text = input.value.trim();
        if (!text) { input.focus(); return; }
        const ok = await act('criteria', () => call('POST', '/api/requests', { kind: 'criteria', text }), S.listening ? 'Sent — Claude is updating the search.' : 'Saved — Claude updates the search when you’re back in the terminal.');
        if (ok) { ui.critDraft = ''; close(); }
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); if (e.key === 'Escape') close(); });
      kids.push(h('div', { class: 'cedit' }, input, h('div', { class: 'cbtns' },
        h('button', { class: 'btn primary small', type: 'button', disabled: ui.busy.has('criteria'), onclick: send }, icon('send'), 'Update the search'),
        h('button', { class: 'btn ghost small', type: 'button', onclick: close }, 'Cancel'),
        h('span', { class: 'chelp' }, 'Plain words: titles, countries or regions, cities, remote, level, contract type, must-have skills, things to avoid, and anything else you care about. ', h('kbd', {}, '⌘↵'), ' sends.'))));
    }
    if (cr && cr.state !== 'done') kids.push(h('div', { class: 'cpending', role: 'status' }, h('span', { class: 'spin' }), cr.state === 'working' ? 'Claude is updating the search: ' : 'Waiting for Claude to update the search: ', h('q', {}, cr.text)));
    else if (cr) kids.push(h('div', { class: 'cpending done', role: 'status' }, icon('check'), 'Search updated'));
    box.replaceChildren(...kids);
  }

  // ------------------------------------------------------------ tabs + tools
  function renderTabs() {
    $('#tabs').replaceChildren(...TABS.map((t) => {
      const n = tabCount(t);
      if (t.key === 'mine' && !n) return null;
      if (t.key === 'no' && !n) return null;
      return h('button', { class: 'tab', role: 'tab', type: 'button', 'aria-selected': String(ui.tab === t.key), onclick: () => { ui.tab = t.key; ui.sel = null; persist(); render(); } },
        t.sw ? h('span', { class: 'sw', style: `background:${t.sw}`, 'aria-hidden': 'true' }) : null, t.label, h('span', { class: 'n' }, n));
    }).filter(Boolean));
  }
  function buildTools() {
    const input = h('input', { type: 'search', placeholder: 'Search roles', 'aria-label': 'Search roles', oninput: (e) => { ui.q = e.target.value; renderList(); renderDetail(); } });
    input.value = ui.q;
    const country = h('select', { 'aria-label': 'Country', onchange: (e) => { ui.country = e.target.value; persist(); renderList(); renderDetail(); } });
    const sort = h('select', { 'aria-label': 'Sort', onchange: (e) => { ui.sort = e.target.value; persist(); renderList(); } },
      h('option', { value: 'fit' }, 'Best fit'), h('option', { value: 'new' }, 'Newest'), h('option', { value: 'title' }, 'A–Z'));
    sort.value = ui.sort;
    const tog = (key, label) => {
      const b = h('button', { class: 'toggle', type: 'button', 'aria-pressed': String(ui[key]), onclick: () => { ui[key] = !ui[key]; b.setAttribute('aria-pressed', String(ui[key])); render(); } }, label);
      return b;
    };
    $('#tools').replaceChildren(...[
      h('div', { class: 'search' }, icon('search'), input, h('kbd', {}, '/')),
      h('div', { class: 'select' }, country, icon('chev')),
      h('div', { class: 'select' }, sort, icon('chev')),
      tog('newOnly', 'New'),
      S?.warm?.count ? tog('warmOnly', 'People you know') : null,
      S?.totals?.blocked ? tog('hideBlocked', `Hide blocked (${S.totals.blocked})`) : null,
      tog('showHidden', 'Dismissed'),
    ].filter(Boolean)); // replaceChildren would print a null as the text "null"

  }
  function renderCountries() {
    const sel = $('#tools select[aria-label="Country"]');
    if (!sel) return;
    sel.replaceChildren(h('option', { value: '' }, 'All countries'),
      ...S.countries.map((c) => h('option', { value: c.cc }, `${flagOf(c.cc)}  ${c.cc === '—' ? 'Unknown' : c.cc} · ${c.n}`)));
    // A remembered country this board doesn't have would filter everything out behind an "All countries" label.
    if (ui.country && !S.countries.some((c) => c.cc === ui.country)) { ui.country = ''; persist(); }
    sel.value = ui.country;
  }

  // ------------------------------------------------------------ list
  function requestPill(r) {
    if (!r) return null;
    const cls = r.state === 'done' ? 'pill state done' : r.state === 'failed' ? 'pill state failed' : 'pill state';
    return h('span', { class: cls }, r.state === 'working' ? h('span', { class: 'spin' }) : null, STATE_LABEL[r.state] ?? r.state);
  }
  function rowTags(j) {
    const tags = [];
    const r = activeReq(j);
    if (r) tags.push(requestPill(r));
    if (j.is_new) tags.push(h('span', { class: 'pill new' }, 'New'));
    tags.push(...legitPills(j));
    if (j.warm?.count) {
      const near = j.warm.people.filter((p) => p.match === 'exact' && (p.why === 'team' || p.why === 'recruiting')).length;
      tags.push(h('span', { class: 'pill warm', title: j.warm.people.filter((p) => p.match === 'exact').map((p) => `${p.name}${p.position ? ` — ${p.position}` : ''}`).join('\n') },
        icon('people'), near ? `${plural(near, 'contact')} close to this role` : `${plural(j.warm.count, 'contact')} at ${S.company}`));
    }
    const also = (j.pre?.criteria_met ?? []).find((m) => /^country: .+\(/.test(m));
    if (also) tags.push(h('span', { class: 'pill met' }, `Also in ${also.replace(/^.*\((.*)\)$/, '$1').split(',')[0]}`));
    if (!j.open) tags.push(h('span', { class: 'pill closed' }, 'Closed'));
    if (j.salary) tags.push(h('span', { class: 'pill soft', title: 'Pay as the posting states it' }, j.salary));
    if (j.application && !r) tags.push(h('span', { class: `pill ${j.application.stage === 'drafted' ? 'drafted' : 'applied'}` }, j.application.stage === 'drafted' ? 'CV drafted' : j.application.stage[0].toUpperCase() + j.application.stage.slice(1)));
    if (j.in_screen) tags.push(h('span', { class: 'pill state' }, 'Queued for screening'));
    if (!j.verdict) for (const f of (j.pre?.flags ?? []).slice(0, 2)) tags.push(h('span', { class: 'pill flag' }, f));
    return tags;
  }
  function row(j, idx) {
    const v = j.verdict;
    const fit = v ? v.fit : 'pre';
    const score = v ? v.score : j.pre?.score ?? 0;
    const selected = ui.sel === j.id;
    const el = h('div', { class: `row${j.hidden ? ' is-hidden' : ''}`, role: 'option', tabindex: selected ? '0' : '-1', 'aria-selected': String(selected), 'data-id': j.id,
      style: `animation-delay:${Math.min(idx, 12) * 18}ms`,
      onclick: () => select(j.id, { open: true }),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(j.id, { open: true }); } } },
    h('div', { class: 'side' }, h('div', { class: `score ${fit}`, style: `--p:${Math.max(0, Math.min(100, score))}`, 'aria-label': v ? `Fit ${score} of 100` : `Quick rank ${score}` }, h('span', {}, String(score))),
      h('span', { class: `fit ${fit}` }, v ? ({ strong: 'Strong', good: 'Good', stretch: 'Stretch', no: 'No' })[fit] : 'Ranked')),
    h('div', { class: 't' }, j.title),
    h('div', { class: 'm' }, join([
      j.location?.text ? h('span', {}, flagOf(j.location.country) ? h('span', { class: 'flag', 'aria-hidden': 'true' }, flagOf(j.location.country)) : null, j.location.text.split(',').slice(0, 2).join(',')) : null,
      j.seniority ? h('span', {}, j.seniority) : null,
      j.department ? h('span', {}, j.department.split(' · ').pop()) : null,
      j.age_days != null ? h('span', { class: 'age' }, ageText(j, true)) : null,
    ])),
    v?.headline ? h('p', { class: 'hl' }, v.headline) : null,
    h('div', { class: 'tags' }, rowTags(j)));
    if (!v && !j.in_screen && j.open) {
      const box = h('input', { type: 'checkbox', 'aria-label': `Pick ${j.title} for screening`, checked: ui.picked.has(j.id),
        onclick: (e) => e.stopPropagation(), onchange: (e) => { e.target.checked ? ui.picked.add(j.id) : ui.picked.delete(j.id); renderBulk(); } });
      el.append(h('label', { class: 'pick', title: 'Pick for screening', onclick: (e) => e.stopPropagation() }, box));
    }
    return el;
  }
  function emptyState() {
    const anyScreened = S.totals.screened > 0;
    const msgs = {
      matches: anyScreened ? ['No strong or good matches here', 'Look at the Stretch tab, change the search, or screen more roles.'] : ['Nothing screened yet', 'Claude is reading the postings — this page fills in by itself.'],
      stretch: ['No stretch roles', 'Nothing here needs a leap.'],
      wait: ['Everything is screened', 'Every role that matched has a verdict.'],
      mine: ['No CVs yet', 'Open a role and choose “Generate CV + cover letter”.'],
    };
    const [title, text] = (ui.q || ui.country || ui.newOnly || ui.hideBlocked) ? ['Nothing matches these filters', 'Clear the search or pick another country.'] : msgs[ui.tab] ?? ['Nothing here', ''];
    return h('div', { class: 'empty' }, icon('inbox'), h('b', {}, title), h('p', {}, text));
  }
  function renderList() {
    const list = $('#list');
    if (!ui.loaded) { list.replaceChildren(...Array.from({ length: 5 }, () => h('div', { class: 'skel skel-row' }))); return; }
    const items = filtered();
    if (!items.some((j) => j.id === ui.sel) && !MOBILE()) ui.sel = items[0]?.id ?? null;
    const kids = [];
    if (ui.tab === 'wait' && items.length) {
      const next = items.filter((j) => !j.in_screen && j.open).slice(0, 12).map((j) => j.id);
      kids.push(h('div', { class: 'list-h' }, h('h2', {}, 'Quick-ranked'), h('p', {}, 'Keyword match against your profile. Pick the ones worth a proper read.'),
        next.length && !S.screen_request ? h('button', { class: 'btn small', type: 'button', onclick: () => screen(next) }, `Screen the next ${next.length}`) : null,
        S.screen_request ? h('span', { class: 'pill state' }, h('span', { class: 'spin' }), S.screen_request.state === 'working' ? `Screening ${S.screen_request.n}` : `${S.screen_request.n} queued`) : null));
    }
    if (!items.length) kids.push(emptyState());
    items.forEach((j, i) => kids.push(row(j, i)));
    list.replaceChildren(...kids);
    renderBulk();
  }

  // ------------------------------------------------------------ detail
  function steps(r) {
    const order = ['queued', 'working', 'review', 'done'];
    const labels = { queued: 'Queued', working: 'Writing', review: 'Your review', done: 'Final PDFs' };
    if (r.state === 'failed') return h('div', { class: 'steps' }, h('span', { class: 's fail' }, h('i', {}, icon('x')), 'Couldn’t finish'));
    const at = order.indexOf(r.state);
    return h('div', { class: 'steps', role: 'status', 'aria-label': `Progress: ${labels[r.state] ?? r.state}` },
      order.map((s, i) => {
        const done = i < at || r.state === 'done';
        const now = i === at && r.state !== 'done';
        return h('span', { class: `s${done ? ' done' : now ? ` now${s === 'working' ? ' spin' : ''}` : ''}` }, h('i', {}, done ? icon('check') : null), labels[s]);
      }));
  }
  function actionBar(j) {
    const r = activeReq(j);
    const busy = (k) => ui.busy.has(`${k}:${j.id}`);
    const gen = (letter) => act(`gen:${j.id}`, () => call('POST', '/api/requests', { kind: 'generate', job_id: j.id, letter }),
      S.listening ? 'Sent — Claude is starting on it.' : 'Saved — Claude starts on it when you’re back in the terminal.');
    const hide = h('button', { class: 'btn ghost small', type: 'button', onclick: () => act(`hide:${j.id}`, () => call('POST', '/api/hide', { job_id: j.id, hidden: !j.hidden }), j.hidden ? 'Back on the board.' : 'Dismissed — find it under “Dismissed”.') },
      icon('eyeoff'), j.hidden ? 'Show again' : 'Not interested');
    const out = [];
    if (!j.verdict) {
      if (j.in_screen) out.push(h('span', { class: 'pill state' }, h('span', { class: 'spin' }), 'Queued for screening'));
      else if (j.open) out.push(h('button', { class: 'btn primary', type: 'button', disabled: Boolean(S.screen_request) || ui.busy.has('screen'), title: S.screen_request ? 'A screening round is already queued' : null, onclick: () => screen([j.id]) }, icon('target'), 'Screen this role'));
      out.push(h('span', { class: 'grow' }), hide);
      return out;
    }
    if (!r || r.state === 'failed') {
      if (!j.open) out.push(h('span', { class: 'reqnote' }, 'This role is no longer listed on the careers page.'));
      else {
        const lr = j.verdict.cover_letter === 'required';
        out.push(h('button', { class: 'btn primary', type: 'button', disabled: busy('gen'), onclick: () => gen(true) }, icon('spark'), r ? 'Try again' : 'Generate CV + cover letter'));
        out.push(h('button', { class: 'btn', type: 'button', disabled: busy('gen') || lr, title: lr ? 'This posting asks for a cover letter' : null, onclick: () => gen(false) }, 'CV only'));
      }
      out.push(h('span', { class: 'grow' }), hide);
      if (r?.note) out.push(h('span', { class: 'reqnote' }, r.note));
      if (r) out.unshift(steps(r));
      return out;
    }
    out.push(steps(r));
    if (r.state === 'queued') out.push(h('button', { class: 'btn small', type: 'button', onclick: () => act(`cancel:${j.id}`, () => call('DELETE', `/api/requests/${r.id}`), 'Cancelled.') }, 'Cancel'));
    if (r.state === 'working') out.push(h('span', { class: 'reqnote' }, r.note || 'Claude is writing it in the terminal. This page updates by itself.'));
    if (r.state === 'review') {
      if (r.preview?.url) out.push(h('a', { class: 'btn primary', href: r.preview.url, target: '_blank', rel: 'noopener' }, 'Open the preview', icon('ext')));
      else out.push(h('span', { class: 'reqnote' }, 'Ready for your review — the preview opens in its own tab.'));
    }
    if (r.state === 'done') {
      if (r.pdfs.includes('cv')) out.push(h('a', { class: 'btn', href: api(`/pdf/${encodeURIComponent(j.id)}/cv`), target: '_blank', rel: 'noopener' }, icon('doc'), 'CV'));
      if (r.pdfs.includes('letter')) out.push(h('a', { class: 'btn', href: api(`/pdf/${encodeURIComponent(j.id)}/letter`), target: '_blank', rel: 'noopener' }, icon('doc'), 'Cover letter'));
      const applyHref = j.apply_url || j.url;
      if (applyHref) out.push(h('a', { class: 'btn primary', href: applyHref, target: '_blank', rel: 'noopener noreferrer' }, 'Apply on their site', icon('ext')));
      if (!j.application || j.application.stage === 'drafted') {
        out.push(h('button', { class: 'btn ok', type: 'button', disabled: busy('applied'), onclick: () => act(`applied:${j.id}`, () => call('POST', '/api/applied', { job_id: j.id }), 'Marked as applied — it’s on your tracker.') }, icon('check'), 'I applied'));
      } else out.push(h('span', { class: 'pill applied' }, icon('check'), j.application.stage[0].toUpperCase() + j.application.stage.slice(1)));
    }
    if (r.note && r.state !== 'working') out.push(h('span', { class: 'reqnote' }, r.note));
    return out;
  }
  const REF_LABEL = { queued: 'Queued — Claude drafts it in the terminal', working: 'Claude is drafting it in the terminal', review: 'Draft ready in the terminal', done: 'Draft ready in the terminal', failed: 'Couldn’t draft it — ask in the terminal' };
  function warmSec(j) {
    const w = j.warm;
    if (!w || !(w.count || w.maybe)) return null;
    const ref = j.referral && j.referral.state !== 'cancelled' ? j.referral : null;
    const ask = (p) => act(`ref:${j.id}`, () => call('POST', '/api/requests', { kind: 'referral', job_id: j.id, note: p.name }),
      S.listening ? `Claude is drafting a referral ask to ${p.name.split(' ')[0]}.` : 'Saved — Claude drafts it when you’re back in the terminal.');
    const busy = ui.busy.has(`ref:${j.id}`);
    const shown = w.people.slice(0, 3);
    const more = w.count + w.maybe - shown.length;
    return sec(`People you know at ${S.company}`, w.count || null,
      h('ul', { class: 'people' }, shown.map((p) => h('li', {},
        h('span', { class: 'av', 'aria-hidden': 'true' }, p.name.split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase()),
        h('span', { class: 'who' },
          p.url ? h('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer' }, p.name) : h('b', {}, p.name),
          h('span', { class: 'sub' }, [p.position, p.match === 'partial' ? `maybe — listed at ${p.company ?? 'a related company'}` : null, p.connected_on ? `connected ${fmtDate(p.connected_on)}` : null].filter(Boolean).join(' · '))),
        h('span', { class: `pill why ${p.why}` }, p.label),
        ref || !j.open ? null : h('button', { class: 'btn small', type: 'button', disabled: busy, onclick: () => ask(p) }, icon('send'), 'Ask for a referral')))),
      ref ? h('p', { class: 'reqnote' }, `${REF_LABEL[ref.state] ?? ref.state}${ref.person ? ` (to ${ref.person})` : ''}${ref.note ? ` — ${ref.note}` : ''}`) : null,
      h('p', { class: 'hint' }, `${more > 0 ? `+${more} more in your LinkedIn export. ` : ''}Referred candidates are interviewed far more often than cold applicants — ask before you apply. Nothing is sent for you.${S.warm?.stale ? ` Your export is ${S.warm.export_age_days} days old; a fresh one may show more people.` : ''}`));
  }
  function sec(title, count, ...kids) {
    return h('section', { class: 'd-sec' }, h('h3', {}, title, count != null ? h('span', { class: 'c' }, count) : null), ...kids);
  }
  function verdictBody(j) {
    const v = j.verdict;
    const body = [];
    body.push(h('div', { class: `verdict ${v.fit}` },
      h('div', { class: `score big ${v.fit}`, style: `--p:${v.score}`, 'aria-label': `Fit ${v.score} of 100` }, h('span', {}, String(v.score))),
      h('div', {}, h('div', { class: 'vl' }, h('span', { class: `fit ${v.fit}` }, FIT_LABEL[v.fit]),
        v.meets_requirements ? h('span', { class: 'pill met' }, icon('check'), 'Meets the requirements') : null),
      v.headline ? h('p', {}, v.headline) : null)));
    const why = v.why.length ? sec('Why you', null, h('ul', { class: 'checks' }, v.why.map((w) => h('li', {}, h('span', { class: 'ic ok' }, icon('check')),
      h('span', {}, w.text, w.evidence.slice(0, 3).map((e) => h('span', { class: 'ev', title: e }, e.replace(/^[a-z]+:/, ''))))))) ) : null;
    const gaps = sec('Gaps', v.gaps.length || null, v.gaps.length ? h('ul', { class: 'checks' }, v.gaps.map((g) => h('li', {}, h('span', { class: `ic ${g.severity}` }, icon(g.severity === 'minor' ? 'dot' : 'warn')),
      h('span', {}, g.text, g.closable ? h('span', { class: 'ask' }, 'Claude can ask you') : null)))) : h('ul', { class: 'checks' }, h('li', {}, h('span', { class: 'ic ok' }, icon('check')), h('span', {}, 'None found'))));
    body.push(h('div', { class: 'two' }, why, gaps));
    if (v.criteria_check?.length) {
      body.push(sec('Your wishes', null, h('ul', { class: 'checks' }, v.criteria_check.map((c) => h('li', {}, h('span', { class: `ic ${c.status}` }, icon(c.status === 'met' ? 'check' : c.status === 'not-met' ? 'x' : 'minus')),
        h('span', {}, c.text, h('span', { class: 'sub' }, c.status === 'unclear' ? (c.note || 'The posting doesn’t say.') : c.note || '')))))));
    }
    if (v.must_haves.length) {
      const cnt = (s) => v.must_haves.filter((m) => m.status === s).length;
      const met = cnt('met');
      const total = v.must_haves.length;
      body.push(sec('Requirements', `${met} of ${total} met`,
        h('div', { class: 'reqbar' }, h('div', { class: 'track', role: 'img', 'aria-label': `${met} met, ${cnt('partial')} partly, ${cnt('missing')} missing` },
          ['met', 'partial', 'missing'].map((s) => (cnt(s) ? h('span', { class: s, style: `flex-grow:${cnt(s) / total}` }) : null)),
          cnt('judgment') ? h('span', { style: `flex-grow:${cnt('judgment') / total}` }) : null)),
        h('ul', { class: 'reqs' }, v.must_haves.map((m) => h('li', {}, h('span', { class: `st ${m.status}` }, m.status), h('span', {}, m.text, m.evidence ? h('span', { class: 'evt' }, m.evidence) : null))))));
    }
    const facts = [];
    if (v.seniority) facts.push(['Seniority', [v.seniority.level, { ok: 'right level', stretch: 'a step up', 'too-senior': 'too senior', 'too-junior': 'too junior' }[v.seniority.verdict]].filter(Boolean).join(' · ') + (v.seniority.note ? ` — ${v.seniority.note}` : '')]);
    if (v.location_note) facts.push(['Location', v.location_note]);
    facts.push(['Cover letter', { required: 'Required', requested: 'Requested', optional: 'Optional', 'not-mentioned': 'Not mentioned' }[v.cover_letter] ?? 'Not mentioned']);
    if (j.employment) facts.push(['Contract', j.employment]);
    facts.push(['Pay', j.salary ? `${j.salary} (as the posting states it)` : 'Not stated — ask Claude what you may ask for (pay rights)']);
    body.push(sec('Details', null, h('div', { class: 'facts' }, facts.map(([k, val]) => h('div', { class: 'fact' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, val))))));
    if (j.description) {
      const open = ui.postingOpen.has(j.id);
      body.push(sec('The posting', null, h('div', { class: `posting${open ? ' open' : ''}`, tabindex: '0' }, j.description),
        h('div', { class: 'more' }, h('button', { class: 'btn small', type: 'button', onclick: () => { open ? ui.postingOpen.delete(j.id) : ui.postingOpen.add(j.id); renderDetail(); } }, open ? 'Show less' : 'Read the whole posting'),
          ' ', j.url ? h('a', { class: 'btn ghost small', href: j.url, target: '_blank', rel: 'noopener noreferrer' }, `On ${host(j.url)}`, icon('ext')) : null)));
    }
    return body;
  }
  function preBody(j) {
    const p = j.pre ?? { score: 0, parts: {} };
    const body = [h('div', { class: 'verdict pre' },
      h('div', { class: 'score big pre', style: `--p:${p.score ?? 0}` }, h('span', {}, String(p.score ?? '–'))),
      h('div', {}, h('div', { class: 'vl' }, h('span', { class: 'fit pre' }, 'Not screened yet')),
        h('p', {}, 'Quick keyword ranking against your profile. Ask Claude to screen it for an honest verdict on every requirement.')))];
    if (p.matched_skills?.length) body.push(sec('Your skills it mentions', p.matched_skills.length, h('div', { class: 'skills' }, p.matched_skills.map((s) => h('span', { class: 'pill soft' }, s)))));
    const met = (p.criteria_met ?? []).map((m) => m.replace(/^(\w+): /, (x, k) => `${k[0].toUpperCase()}${k.slice(1)}: `));
    if (met.length) body.push(sec('Matches what you asked for', null, h('ul', { class: 'checks' }, met.map((m) => h('li', {}, h('span', { class: 'ic ok' }, icon('check')), h('span', {}, m))))));
    const worth = legitSec(j, p.flags ?? []);
    if (worth) body.push(worth);
    if (j.url) body.push(h('div', {}, h('a', { class: 'btn', href: j.url, target: '_blank', rel: 'noopener noreferrer' }, `Read the posting on ${host(j.url)}`, icon('ext'))));
    return body;
  }
  function renderDetail() {
    const d = $('#detail');
    if (!ui.loaded) { d.replaceChildren(h('div', { class: 'd-head' }, h('div', { class: 'skel', style: 'height:24px;width:70%' }), h('div', { class: 'skel', style: 'height:14px;width:40%;margin-top:10px' })), h('div', { class: 'd-body' }, h('div', { class: 'skel', style: 'height:110px' }), h('div', { class: 'skel', style: 'height:160px' }))); return; }
    const j = S.jobs.find((x) => x.id === ui.sel && filtered().some((y) => y.id === x.id));
    d.classList.toggle('open', Boolean(j && ui.mobileOpen));
    if (!j) { d.replaceChildren(h('div', { class: 'empty' }, icon('doc'), h('b', {}, 'Pick a role'), h('p', {}, 'Its verdict, the evidence behind it and the posting show here.'))); return; }
    const also = (j.pre?.criteria_met ?? []).find((m) => /^country: .+\(/.test(m));
    const meta = join([
      j.location?.text ? h('span', {}, flagOf(j.location.country) ? h('span', { class: 'flag', 'aria-hidden': 'true' }, flagOf(j.location.country)) : null, j.location.text) : null,
      also ? h('span', { class: 'pill met' }, `Also in ${also.replace(/^.*\((.*)\)$/, '$1')}`) : null,
      j.department ? h('span', {}, j.department) : null,
      j.seniority ? h('span', {}, j.seniority) : null,
      j.age_days != null ? h('span', { title: j.posted_at ? fmtDate(j.posted_at) : j.first_seen ? `First seen ${fmtDate(j.first_seen)}` : null }, ageText(j)) : null,
      j.is_new ? h('span', { class: 'pill new' }, 'New') : null,
      !j.open ? h('span', { class: 'pill closed' }, 'Closed') : null,
    ]);
    const head = h('div', { class: 'd-head' },
      h('button', { class: 'btn ghost small d-back', type: 'button', onclick: () => { ui.mobileOpen = false; renderDetail(); } }, icon('back'), 'All roles'),
      h('h2', { class: 'd-title' }, j.url ? h('a', { href: j.url, target: '_blank', rel: 'noopener noreferrer', title: `Open on ${host(j.url)}` }, j.title, icon('ext')) : j.title),
      h('div', { class: 'd-meta' }, meta),
      h('div', { class: 'd-actions' }, actionBar(j)));
    const scrollTop = d.dataset.for === j.id ? d.scrollTop : 0;
    const body = j.verdict ? verdictBody(j) : preBody(j);
    const warm = warmSec(j);
    if (warm) body.splice(1, 0, warm);
    if (j.verdict) { const worth = legitSec(j); if (worth) body.splice(1, 0, worth); }
    d.replaceChildren(head, h('div', { class: 'd-body' }, body));
    d.dataset.for = j.id;
    d.scrollTop = scrollTop;
  }
  function select(id, { open = false, focus = false } = {}) {
    ui.sel = id;
    if (open && MOBILE()) ui.mobileOpen = true;
    persist();
    for (const el of document.querySelectorAll('#list .row')) {
      const on = el.dataset.id === id;
      el.setAttribute('aria-selected', String(on));
      el.tabIndex = on ? 0 : -1;
      if (on && focus) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
    }
    renderDetail();
  }

  // ------------------------------------------------------------ screening + bulk
  function screen(ids) {
    return act('screen', () => call('POST', '/api/requests', { kind: 'screen', job_ids: ids }), S.listening ? 'Claude is screening them now.' : 'Saved — Claude screens them when you’re back in the terminal.')
      .then(() => { ui.picked.clear(); renderBulk(); });
  }
  function renderBulk() {
    const bar = $('#bulk');
    const n = ui.picked.size;
    bar.hidden = n === 0 || Boolean(S?.screen_request);
    bar.replaceChildren(`${plural(n, 'role')} picked`, h('button', { class: 'btn primary', type: 'button', onclick: () => screen([...ui.picked]) }, icon('target'), 'Screen them'),
      h('button', { class: 'btn ghost', type: 'button', onclick: () => { ui.picked.clear(); renderList(); } }, 'Clear'));
  }

  // ------------------------------------------------------------ render
  let toolsBuilt = '';
  function render() {
    if (!S) { renderList(); renderDetail(); return; }
    if (!ui.tab || !TABS.some((t) => t.key === ui.tab) || (!tabCount(TABS.find((t) => t.key === ui.tab)) && !ui.q)) ui.tab = defaultTab();
    document.title = `${S.company} · ${S.totals.strong + S.totals.good} matches — dossier`;
    renderAppbar();
    renderNotice();
    renderHero();
    if (!ui.editCriteria) renderCriteria();
    renderTabs();
    // Rebuilt only when a conditional toggle appears or goes (keeps the search box focus otherwise).
    const toolsKey = `${Boolean(S.warm?.count)}:${S.totals.blocked ?? 0}`;
    if (toolsBuilt !== toolsKey) { buildTools(); toolsBuilt = toolsKey; }
    renderCountries();
    renderList();
    renderDetail();
  }

  // ------------------------------------------------------------ keyboard + live updates
  document.addEventListener('keydown', (e) => {
    const typing = /input|textarea|select/i.test(document.activeElement?.tagName ?? '');
    if (e.key === '/' && !typing) { e.preventDefault(); $('#tools input[type=search]')?.focus(); return; }
    if (e.key === 'Escape') {
      if (ui.mobileOpen) { ui.mobileOpen = false; renderDetail(); return; }
      if (typing) document.activeElement.blur();
      return;
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey || !S) return;
    const items = filtered();
    const i = items.findIndex((j) => j.id === ui.sel);
    if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); const n = items[Math.min(items.length - 1, i + 1)]; if (n) select(n.id, { focus: true }); }
    if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); const n = items[Math.max(0, i - 1)]; if (n) select(n.id, { focus: true }); }
    if (e.key === 'o') { const j = items[i]; if (safeUrl(j?.url)) window.open(j.url, '_blank', 'noopener'); }
  });

  function connect() {
    const es = new EventSource(api('/events'));
    es.addEventListener('refresh', () => load().catch(() => {}));
    es.addEventListener('listening', (e) => { try { S.listening = JSON.parse(e.data).listening; renderAppbar(); renderNotice(); } catch { /* ignore */ } });
  }

  render();
  load().then(connect).catch((e) => { $('#list').replaceChildren(h('div', { class: 'empty' }, icon('warn'), h('b', {}, 'Couldn’t load the board'), h('p', {}, e.message))); });
  setInterval(() => load().catch(() => {}), 30000);
})();
