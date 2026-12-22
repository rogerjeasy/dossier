(() => {
  'use strict';
  const boot = JSON.parse(document.getElementById('boot').textContent);
  const TOKEN = boot.token;
  // Interface language (en/fr/de/it): strings in scout/strings.mjs, helper in ui/i18n.js.
  /* global dossierI18n */
  const I = dossierI18n(boot.i18n, { storageKey: 'dossier.lang' });
  const t = I.t;
  const isEn = () => I.lang === 'en';
  /** A translated string, or `fallback` when the key has none (server text we can't map). */
  const tk = (key, fallback, vars) => { const s = t(key, vars); return s === key ? fallback : s; };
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
  /** A translated sentence with nodes in it: "{b} of {total} match" + { b: <b>3</b> }. Text stays text. */
  function rich(key, vars, slots) {
    const s = t(key, vars);
    const out = [];
    let last = 0;
    s.replace(/\{(\w+)\}/g, (m, k, at) => {
      if (!slots[k]) return m;
      if (at > last) out.push(s.slice(last, at));
      out.push(slots[k]);
      last = at + m.length;
      return m;
    });
    if (last < s.length) out.push(s.slice(last));
    return out;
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
    const el = $('#toast');
    el.replaceChildren(icon(err ? 'warn' : 'check'), h('span', {}, msg));
    el.className = `toast show${err ? ' err' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, 4200);
  }
  async function act(key, fn, okMsg) {
    if (ui.busy.has(key)) return false;
    ui.busy.add(key); render();
    try { await fn(); if (okMsg) toast(okMsg); await load(); return true; } catch (e) { toast(e.message, true); return false; } finally { ui.busy.delete(key); render(); }
  }

  // ------------------------------------------------------------ helpers
  const fitLabel = (fit) => tk(`fit.${fit}`, fit);
  const stateLabel = (s) => tk(`state.${s}`, s);
  const stageLabel = (s) => tk(`stage.${s}`, s ? s[0].toUpperCase() + s.slice(1) : '');
  const fmtDate = (iso) => { if (!iso) return ''; const d = new Date(iso); return Number.isFinite(d.getTime()) ? d.toLocaleDateString(I.lang, { day: 'numeric', month: 'short', year: 'numeric' }) : ''; };
  const fmtNum = (n) => Number(n ?? 0).toLocaleString(I.lang);
  const flagOf = (cc) => (cc && /^[A-Z]{2}$/.test(cc) ? String.fromCodePoint(...[...(cc === 'UK' ? 'GB' : cc)].map((c) => 127397 + c.charCodeAt(0))) : '');
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return t('host.fallback'); } };
  const activeReq = (j) => (j.request && j.request.state !== 'cancelled' ? j.request : null);
  const sep = () => h('span', { class: 's', 'aria-hidden': 'true' });
  const join = (bits) => bits.filter(Boolean).flatMap((b, i) => (i ? [sep(), b] : [b]));
  const sentLive = (live, later) => (S.listening ? t(live) : t(later));

  // ------------------------------------------------------------ server labels → the interface language
  // English keeps the server's exact wording; other languages map the stable keys (signal keys,
  // gate kinds, fixed phrasings). Anything unrecognised is shown as the server wrote it.
  const LANG_WORDS = ['German', 'French', 'Italian', 'English', 'Spanish', 'Dutch'];
  const LANG_RE = new RegExp(`\\b(${LANG_WORDS.join('|')})\\b`, 'g');
  const langNames = (s) => String(s).replace(LANG_RE, (m) => t(`langName.${m}`)).replace(/ or /g, ` ${t('word.or')} `);
  const isLangLabel = (s) => new RegExp(`^(?:native )?(?:${LANG_WORDS.join('|')})(?: or (?:${LANG_WORDS.join('|')}))*(?: (?:[ABC][12]|native))?$`).test(s);
  function gateLabelT(label, gate = null) {
    const s = String(label ?? '');
    if (isEn() || !s) return s;
    let m;
    if (s === 'Visa sponsorship offered') return t('gate.sponsor');
    if (s === 'No visa sponsorship') return t('gate.noSponsor');
    if ((m = s.match(/^Right to work in (.+)$/))) return t('gate.rightToWork', { where: m[1] });
    if (gate === 'deal_breaker') return s;
    if ((m = s.match(/^(.+) citizenship$/)) && !/ /.test(m[1])) return t('gate.citizenship', { where: m[1] });
    if (gate && gate !== 'language') return s;
    if ((m = s.match(/^native (\w+)$/)) && LANG_WORDS.includes(m[1])) return t('gate.native', { lang: langNames(m[1]) });
    if ((m = s.match(/^(.+): a plus$/)) && isLangLabel(m[1])) return t('gate.plus', { langs: langNames(m[1]) });
    if ((m = s.match(/^(.+): not required$/)) && isLangLabel(m[1])) return t('gate.notRequired', { langs: langNames(m[1]) });
    if ((m = s.match(/^(\w+) \(the posting is in \1\)$/)) && LANG_WORDS.includes(m[1])) return t('gate.postingIn', { lang: langNames(m[1]) });
    if (gate === 'language' || isLangLabel(s)) return langNames(s);
    return s;
  }
  function gateDetailT(d) {
    const s = String(d ?? '');
    if (isEn() || !s) return s;
    let m;
    const src = (x) => (x ? ` (${x})` : '');
    if ((m = s.match(/^you list (\w+) (\S+)$/)) && LANG_WORDS.includes(m[1])) return t('gate.d.youList', { lang: langNames(m[1]), level: m[2] });
    if ((m = s.match(/^no (.+) in your profile$/)) && isLangLabel(m[1])) return t('gate.d.noLang', { langs: langNames(m[1]) });
    if (/^one of your deal-breakers/.test(s)) return t('gate.d.dealBreaker');
    if ((m = s.match(/^your profile shows no right to work in (.+)$/))) return t('gate.d.noRight', { where: m[1] });
    if ((m = s.match(/^you can already work in (\S+?)(?: \((.+)\))?$/))) return t('gate.d.canWork', { where: m[1], src: src(m[2]) });
    if ((m = s.match(/^you can work there(?: \((.+)\))?$/))) return t('gate.d.canWorkThere', { src: src(m[1]) });
    if ((m = s.match(/^asks for citizenship; you can work in (\S+?)(?: \((.+)\))? — check whether permit holders qualify$/))) return t('gate.d.citizenshipPermit', { where: m[1], src: src(m[2]) });
    if (/^your profile doesn’t say where you may work — add/.test(s)) return t('gate.d.unknownWhereAdd');
    if (s === 'your profile doesn’t say where you may work') return t('gate.d.unknownWhere');
    if (s === 'the job’s country is unknown') return t('gate.d.countryUnknown');
    if (s === 'your profile doesn’t give a nationality') return t('gate.d.noNationality');
    if (s === 'no matching nationality in your profile') return t('gate.d.noMatchNat');
    if ((m = s.match(/^your nationality: (.+)$/))) return t('gate.d.nationality', { list: m[1] });
    return s;
  }
  function gateEvidenceT(e) {
    const s = String(e ?? '');
    const m = isEn() ? null : s.match(/^The posting is written in (\w+) and doesn't say \1 isn't needed$/);
    return m && LANG_WORDS.includes(m[1]) ? t('gate.e.writtenIn', { lang: langNames(m[1]) }) : s;
  }
  function signalT(kind, x) {
    const label = String(x?.label ?? '');
    if (isEn()) return label;
    const num = Number((label.match(/(\d+)/) ?? [])[1]);
    if (kind === 'ghost') {
      if (x.key === 'old') return t(/^posted/.test(label) ? 'ghost.oldPosted' : 'ghost.oldListed', { n: num });
      if (x.key === 'reposted') { const d = label.match(/closed on (\d{4}-\d{2}-\d{2})/); return d ? t('ghost.repostedOn', { date: fmtDate(d[1]) }) : t('ghost.reposted'); }
      if (x.key === 'long-open') return t('ghost.longOpen', { n: num });
      if (x.key === 'evergreen') return t('ghost.evergreen', { word: x.evidence ?? (label.match(/“(.+?)”/) ?? [])[1] ?? '' });
      if (x.key === 'no-salary') return t('ghost.noSalary');
      return label;
    }
    if (x.key === 'personal-email') return t('scam.personalEmail', { who: S?.company || t('scam.employer'), domain: (label.match(/\(([^()]+)\)\s*$/) ?? [])[1] ?? '' });
    const keys = { 'off-platform': 'scam.offPlatform', fees: 'scam.fees', 'too-good': 'scam.tooGood', urgency: 'scam.urgency', 'id-bank': 'scam.idBank' };
    return keys[x.key] ? t(keys[x.key]) : label;
  }
  function removedT(r) {
    if (isEn()) return r.reason;
    const keys = { 'tag-characters': 'removed.tagChars', invisible: 'removed.invisible', 'large-hidden': 'removed.largeHidden', 'hidden-html': 'removed.hiddenHtml', instruction: 'removed.instruction' };
    if (!keys[r.kind]) return r.reason;
    const n = Number((String(r.reason).match(/^(\d+)/) ?? [])[1]);
    return t(keys[r.kind], Number.isFinite(n) ? { n } : {});
  }
  function critChipT(c) {
    const s = String(c.label ?? '');
    if (isEn()) return s;
    let m;
    if (c.key === 'remote') return s === 'Remote only' ? t('crit.chip.remoteOnly') : s === 'No remote' ? t('crit.chip.noRemote') : s;
    if (c.key === 'posted' && (m = s.match(/^last (\d+) days$/))) return t('crit.chip.posted', { n: Number(m[1]) });
    if (c.key === 'keywords' && (m = s.match(/^mentions (.+)$/))) return t('crit.chip.mentions', { x: m[1].replace(/ or /g, ` ${t('word.or')} `) });
    if (c.key === 'exclude' && (m = s.match(/^not (.+)$/))) return t('crit.chip.not', { x: m[1] });
    if (c.key === 'location' && / or remote$/.test(s)) return `${s.replace(/ or remote$/, '')} ${t('crit.chip.orRemote')}`;
    return s;
  }
  function critMetT(m) {
    const s = String(m);
    const cap = (k) => `${k[0].toUpperCase()}${k.slice(1)}`;
    const kv = s.match(/^(\w+): (.*)$/);
    if (kv) return `${tk(`critMet.${kv[1]}`, cap(kv[1]))}: ${kv[2]}`;
    return tk(`critMet.${s}`, cap(s));
  }
  function preFlagT(f) {
    const s = String(f);
    if (isEn()) return s;
    let m;
    if ((m = s.match(/^off-field: (.+)$/))) return t('flag.offField', { x: m[1] });
    if ((m = s.match(/^not asked: (.+)$/))) return t('flag.notAsked', { x: m[1] });
    if ((m = s.match(/^asks (\d+)\+ years$/))) return t('flag.years', { n: Number(m[1]) });
    if ((m = s.match(/^too senior: (.+)$/))) return t('flag.tooSenior', { x: m[1] });
    return s;
  }

  // ------------------------------------------------------------ freshness + legitimacy (risk, never a verdict)
  const OLDER_AFTER = 30;
  function ageText(j, short = false) {
    if (j.age_days == null) return null;
    const d = j.age_days;
    const when = d === 0 ? t('age.today') : d === 1 ? t('age.yesterday') : t('age.daysAgo', { n: d });
    if (short) return j.age_from === 'posted' ? t('age.posted', { when }) : t('age.seen', { when });
    return j.age_from === 'posted' ? t('age.posted', { when }) : t('age.firstSeenLong', { when });
  }
  const GHOST_SHORT = { reposted: 'ghostShort.reposted', evergreen: 'ghostShort.evergreen', old: 'ghostShort.old', 'long-open': 'ghostShort.longOpen', 'no-salary': 'ghostShort.noSalary' };
  const isBlocked = (j) => j.legit?.gates?.status === 'blocked';
  const riskyGhost = (j) => ['medium', 'high'].includes(j.legit?.ghost?.level);
  const riskyScam = (j) => ['medium', 'high'].includes(j.legit?.scam?.level);
  function legitPills(j) {
    const L = j.legit;
    const out = [];
    if (L && isBlocked(j)) {
      const g = (L.gates.items ?? []).find((x) => x.label === L.gates.label);
      out.push(h('span', { class: 'pill blocked', title: t('pill.blockedTip') }, t('pill.blocked', { label: gateLabelT(L.gates.label, g?.gate) })));
    }
    if (L && riskyScam(j)) out.push(h('span', { class: 'pill risk scam', title: L.scam.signals.map((x) => signalT('scam', x)).join('\n') }, icon('warn'), t('pill.scam')));
    if (L && riskyGhost(j)) {
      const top = L.ghost.signals.slice().sort((a, b) => (b.key === 'reposted') - (a.key === 'reposted'))[0]?.key;
      out.push(h('span', { class: 'pill risk', title: L.ghost.signals.map((x) => signalT('ghost', x)).join('\n') }, t('pill.ghost', { what: GHOST_SHORT[top] ? t(GHOST_SHORT[top]) : tk(`level.${L.ghost.level}`, L.ghost.level) })));
    } else if (j.age_days != null && j.age_days > OLDER_AFTER && j.open) out.push(h('span', { class: 'pill soft', title: ageText(j) }, t('pill.older')));
    return out;
  }
  function legitSec(j, flags = []) {
    const L = j.legit;
    const items = [];
    const li = (cls, ic, text, sub) => h('li', {}, h('span', { class: `ic ${cls}` }, icon(ic)), h('span', {}, text, sub ? h('span', { class: 'sub' }, sub) : null));
    const quote = (g) => [g.evidence ? `“${gateEvidenceT(g.evidence)}”` : null, gateDetailT(g.detail)].filter(Boolean).join(' — ');
    for (const g of (L?.gates?.items ?? []).filter((x) => x.status !== 'ok')) {
      const label = gateLabelT(g.label, g.gate);
      items.push(li(g.status === 'blocked' ? 'blocker' : 'unclear', g.status === 'blocked' ? 'x' : 'minus', g.status === 'blocked' ? t('legit.blocked', { label }) : t('legit.check', { label }), quote(g)));
    }
    for (const x of L?.scam?.signals ?? []) items.push(li('blocker', 'warn', t('legit.scam', { label: signalT('scam', x) }), x.evidence ? `“${x.evidence}”` : null));
    for (const x of L?.ghost?.signals ?? []) items.push(li(riskyGhost(j) ? 'major' : 'minor', riskyGhost(j) ? 'warn' : 'dot', t('legit.ghost', { label: signalT('ghost', x) }), null));
    if (L?.removed?.length) {
      items.push(li('minor', 'eyeoff', t('legit.removed', { n: L.removed.length }),
        L.removed.slice(0, 2).map((r) => `${removedT(r)}${r.text ? `: “${r.text}”` : ''}`).join(' · ')));
    }
    if (j.age_days != null && j.age_days > OLDER_AFTER && !(L?.ghost?.signals ?? []).some((x) => x.key === 'old')) items.push(li('minor', 'dot', t('legit.older', { age: isEn() ? ageText(j).toLowerCase() : ageText(j) }), null));
    for (const f of flags) items.push(li('major', 'warn', preFlagT(f), null));
    if (!items.length) return null;
    const risky = L && (isBlocked(j) || riskyGhost(j) || riskyScam(j) || L.gates?.status === 'unclear');
    return sec(t('legit.title'), null, h('ul', { class: 'checks' }, items),
      risky ? h('p', { class: 'hint' }, t('legit.hint')) : null);
  }

  // ------------------------------------------------------------ tabs + filtering
  const TABS = [
    { key: 'matches', test: (j) => j.verdict && ['strong', 'good'].includes(j.verdict.fit), sw: 'var(--strong)' },
    { key: 'stretch', test: (j) => j.verdict?.fit === 'stretch', sw: 'var(--stretch)' },
    { key: 'no', test: (j) => j.verdict?.fit === 'no', sw: 'var(--no)' },
    { key: 'wait', test: (j) => !j.verdict, sw: 'var(--border-strong)' },
    { key: 'mine', test: (j) => Boolean(activeReq(j)) || Boolean(j.application) },
    { key: 'all', test: () => true },
  ];
  const baseVisible = (j) => (ui.showHidden || !j.hidden);
  function tabCount(tb) { return S.jobs.filter((j) => baseVisible(j) && tb.test(j)).length; }
  function defaultTab() {
    const c = Object.fromEntries(TABS.map((tb) => [tb.key, tabCount(tb)]));
    if (c.mine && S.jobs.some((j) => ['queued', 'working', 'review'].includes(activeReq(j)?.state))) return c.matches ? 'matches' : 'mine';
    if (c.matches) return 'matches';
    if (c.stretch) return 'stretch';
    if (c.wait) return 'wait';
    return 'all';
  }
  function filtered() {
    const tab = TABS.find((tb) => tb.key === ui.tab) ?? TABS[0];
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
    if (ui.sort === 'title') list = [...list].sort((a, b) => a.title.localeCompare(b.title, I.lang));
    return list;
  }

  // ------------------------------------------------------------ shell (static HTML strings) + language switcher
  const langSel = I.switcher(h, () => {
    langSel.setAttribute('aria-label', t('ui.language'));
    langSel.setAttribute('title', t('ui.language'));
    renderShell();
    toolsBuilt = '';
    render();
    if (S && ui.editCriteria) renderCriteria();
  });
  const langBox = h('div', { class: 'select lang' }, langSel, icon('chev'));
  function renderShell() {
    const set = (sel, key) => { const el = $(sel); if (el) el.setAttribute('aria-label', t(key)); };
    const skip = $('a.skip');
    if (skip) skip.textContent = t('shell.skip');
    set('#hero', 'shell.overview');
    set('#criteria', 'shell.criteria');
    set('#tabs', 'shell.tabs');
    set('#list', 'shell.roles');
    set('#detail', 'shell.selected');
    const keys = $('p.keys');
    if (keys) {
      keys.replaceChildren(
        h('span', {}, h('kbd', {}, '↑'), h('kbd', {}, '↓'), ` ${t('shell.keys.move')}`),
        h('span', {}, h('kbd', {}, 'o'), ` ${t('shell.keys.open')}`),
        h('span', {}, h('kbd', {}, '/'), ` ${t('shell.keys.search')}`));
    }
    if (!S) { document.title = t('shell.title'); $('#appbar').replaceChildren(h('div', { class: 'brand' }, 'dossier'), h('span', { class: 'grow' }), langBox); }
  }

  // ------------------------------------------------------------ app bar, notice, hero
  function renderAppbar() {
    const q = S.queue;
    const qbits = [];
    if (q.working) qbits.push(h('span', { class: 'qi' }, h('span', { class: 'pill state' }, h('span', { class: 'spin' }), t('state.working')), h('b', {}, q.working)));
    if (q.queued) qbits.push(h('span', { class: 'qi' }, `${t('state.queued')} `, h('b', {}, q.queued)));
    if (q.review) qbits.push(h('span', { class: 'qi' }, `${t('app.toReview')} `, h('b', {}, q.review)));
    $('#appbar').replaceChildren(
      h('div', { class: 'brand' }, 'dossier'),
      h('nav', { class: 'crumbs', 'aria-label': t('app.location') }, h('span', {}, t('app.board')), h('span', { class: 'sep', 'aria-hidden': 'true' }, '/'), h('b', {}, S.company)),
      h('span', { class: 'grow' }),
      h('span', { class: 'queue', 'aria-live': 'polite' }, qbits),
      langBox,
      h('span', { class: `listen${S.listening ? ' on' : ''}`, title: S.listening ? t('app.listenOnTip') : t('app.listenOffTip') },
        h('span', { class: 'dot' }), S.listening ? t('app.listening') : t('app.away')),
    );
  }

  function renderNotice() {
    const n = $('#notice');
    const waiting = S.queue.queued > 0 || S.screen_request?.state === 'queued' || S.criteria_request?.state === 'queued';
    if (waiting && !S.listening) {
      n.hidden = false;
      n.replaceChildren(icon('info'), h('span', {}, rich('notice.away', {}, { cmd: h('code', {}, t('notice.cmd')) })));
    } else n.hidden = true;
  }

  function renderHero() {
    const T = S.totals;
    const sub = [
      h('span', {}, t('hero.open', { n: T.open, num: fmtNum(T.open) })),
      T.matching != null ? h('span', {}, t('hero.matching', { n: T.matching })) : h('span', {}, t('hero.relevant', { n: T.shortlisted })),
      h('span', {}, t('hero.screened', { n: T.screened })),
      S.source_url ? h('a', { href: S.source_url, target: '_blank', rel: 'noopener noreferrer' }, t('hero.readFrom', { date: fmtDate(S.fetched_at), host: host(S.source_url) })) : h('span', {}, t('hero.read', { date: fmtDate(S.fetched_at) })),
      T.new ? h('span', { class: 'pill new' }, t('hero.newSince', { n: T.new, date: fmtDate(S.previous_fetch) })) : null,
    ].filter(Boolean);
    const seg = [['strong', T.strong, t('fitShort.strong')], ['good', T.good, t('fitShort.good')], ['stretch', T.stretch, t('fitShort.stretch')], ['no', T.no, t('tab.no')], ['wait', T.unscreened, t('tab.wait')]];
    const total = seg.reduce((a, [, n]) => a + n, 0) || 1;
    $('#hero').replaceChildren(
      h('div', {}, h('h1', {}, S.company), h('p', { class: 'sub' }, sub.flatMap((b, i) => (i ? [h('span', { class: 'sep', 'aria-hidden': 'true' }), b] : [b])))),
      h('div', { class: 'dist', role: 'img', 'aria-label': seg.map(([, n, l]) => `${n} ${l}`).join(', ') },
        h('div', { class: 'dbar' }, seg.filter(([, n]) => n).map(([k, n, l]) => h('span', { class: k, style: `flex-grow:${n / total}`, title: `${n} ${l}` }))),
        h('div', { class: 'legend' }, seg.filter(([, n]) => n).map(([k, n, l]) => h('span', {}, h('i', { class: k, style: `background:var(--${k === 'wait' ? 'border-strong' : k})` }), h('b', {}, n), l)))),
    );
  }

  // ------------------------------------------------------------ criteria
  function renderCriteria() {
    const box = $('#criteria');
    const cr = S.criteria_request;
    const row = [icon('sliders')];
    if (S.criteria.length) {
      row.push(h('span', { class: 'clabel' }, t('crit.lookingFor')));
      row.push(h('span', { class: 'cchips' }, S.criteria.map((c) => { const label = critChipT(c); return h('span', { class: `cchip ${c.key}`, title: c.key === 'notes' ? t('crit.notesTip', { label }) : label }, label); })));
    } else {
      row.push(h('span', { class: 'clabel' }, t('crit.none')));
    }
    row.push(h('span', { class: 'grow' }));
    if (S.criteria.length && S.totals.matching != null) row.push(h('span', { class: 'cmatch' }, rich('crit.matchOf', { total: fmtNum(S.totals.open) }, { b: h('b', {}, S.totals.matching) })));
    if (!ui.editCriteria) row.push(h('button', { class: 'btn small', type: 'button', onclick: () => { ui.editCriteria = true; renderCriteria(); $('#crit-input')?.focus(); } }, S.criteria.length ? t('crit.change') : t('crit.narrow')));
    const kids = [h('div', { class: 'crow' }, row)];
    if (ui.editCriteria) {
      const input = h('textarea', { id: 'crit-input', rows: '2', placeholder: t('crit.example'), 'aria-label': t('crit.inputAria'), maxlength: '1500' });
      input.value = ui.critDraft;
      input.addEventListener('input', () => { ui.critDraft = input.value; });
      const close = () => { ui.editCriteria = false; renderCriteria(); };
      const send = async () => {
        const text = input.value.trim();
        if (!text) { input.focus(); return; }
        const ok = await act('criteria', () => call('POST', '/api/requests', { kind: 'criteria', text }), sentLive('crit.sentLive', 'crit.sentLater'));
        if (ok) { ui.critDraft = ''; close(); }
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); if (e.key === 'Escape') close(); });
      kids.push(h('div', { class: 'cedit' }, input, h('div', { class: 'cbtns' },
        h('button', { class: 'btn primary small', type: 'button', disabled: ui.busy.has('criteria'), onclick: send }, icon('send'), t('crit.update')),
        h('button', { class: 'btn ghost small', type: 'button', onclick: close }, t('common.cancel')),
        h('span', { class: 'chelp' }, rich('crit.help', {}, { k: h('kbd', {}, '⌘↵') })))));
    }
    if (cr && cr.state !== 'done') kids.push(h('div', { class: 'cpending', role: 'status' }, h('span', { class: 'spin' }), rich(cr.state === 'working' ? 'crit.working' : 'crit.waiting', {}, { q: h('q', {}, cr.text) })));
    else if (cr) kids.push(h('div', { class: 'cpending done', role: 'status' }, icon('check'), t('crit.done')));
    box.replaceChildren(...kids);
  }

  // ------------------------------------------------------------ tabs + tools
  function renderTabs() {
    $('#tabs').replaceChildren(...TABS.map((tb) => {
      const n = tabCount(tb);
      if (tb.key === 'mine' && !n) return null;
      if (tb.key === 'no' && !n) return null;
      return h('button', { class: 'tab', role: 'tab', type: 'button', 'aria-selected': String(ui.tab === tb.key), onclick: () => { ui.tab = tb.key; ui.sel = null; persist(); render(); } },
        tb.sw ? h('span', { class: 'sw', style: `background:${tb.sw}`, 'aria-hidden': 'true' }) : null, t(`tab.${tb.key}`), h('span', { class: 'n' }, n));
    }).filter(Boolean));
  }
  function buildTools() {
    const input = h('input', { type: 'search', placeholder: t('tools.search'), 'aria-label': t('tools.search'), oninput: (e) => { ui.q = e.target.value; renderList(); renderDetail(); } });
    input.value = ui.q;
    const country = h('select', { id: 'country-sel', 'aria-label': t('tools.country'), onchange: (e) => { ui.country = e.target.value; persist(); renderList(); renderDetail(); } });
    const sort = h('select', { 'aria-label': t('tools.sort'), onchange: (e) => { ui.sort = e.target.value; persist(); renderList(); } },
      h('option', { value: 'fit' }, t('sort.fit')), h('option', { value: 'new' }, t('sort.new')), h('option', { value: 'title' }, t('sort.title')));
    sort.value = ui.sort;
    const tog = (key, label) => {
      const b = h('button', { class: 'toggle', type: 'button', 'aria-pressed': String(ui[key]), onclick: () => { ui[key] = !ui[key]; b.setAttribute('aria-pressed', String(ui[key])); render(); } }, label);
      return b;
    };
    $('#tools').replaceChildren(...[
      h('div', { class: 'search' }, icon('search'), input, h('kbd', {}, '/')),
      h('div', { class: 'select' }, country, icon('chev')),
      h('div', { class: 'select' }, sort, icon('chev')),
      tog('newOnly', t('tools.new')),
      S?.warm?.count ? tog('warmOnly', t('tools.warm')) : null,
      S?.totals?.blocked ? tog('hideBlocked', t('tools.hideBlocked', { n: S.totals.blocked })) : null,
      tog('showHidden', t('tools.dismissed')),
    ].filter(Boolean)); // replaceChildren would print a null as the text "null"

  }
  function renderCountries() {
    const sel = $('#country-sel');
    if (!sel) return;
    sel.replaceChildren(h('option', { value: '' }, t('tools.allCountries')),
      ...S.countries.map((c) => h('option', { value: c.cc }, `${flagOf(c.cc)}  ${c.cc === '—' ? t('tools.unknownCountry') : c.cc} · ${c.n}`)));
    // A remembered country this board doesn't have would filter everything out behind an "All countries" label.
    if (ui.country && !S.countries.some((c) => c.cc === ui.country)) { ui.country = ''; persist(); }
    sel.value = ui.country;
  }

  // ------------------------------------------------------------ list
  function requestPill(r) {
    if (!r) return null;
    const cls = r.state === 'done' ? 'pill state done' : r.state === 'failed' ? 'pill state failed' : 'pill state';
    return h('span', { class: cls }, r.state === 'working' ? h('span', { class: 'spin' }) : null, stateLabel(r.state));
  }
  function rowTags(j) {
    const tags = [];
    const r = activeReq(j);
    if (r) tags.push(requestPill(r));
    if (j.is_new) tags.push(h('span', { class: 'pill new' }, t('pill.new')));
    tags.push(...legitPills(j));
    if (j.warm?.count) {
      const near = j.warm.people.filter((p) => p.match === 'exact' && (p.why === 'team' || p.why === 'recruiting')).length;
      tags.push(h('span', { class: 'pill warm', title: j.warm.people.filter((p) => p.match === 'exact').map((p) => `${p.name}${p.position ? ` — ${p.position}` : ''}`).join('\n') },
        icon('people'), near ? t('pill.warmNear', { n: near }) : t('pill.warmAt', { n: j.warm.count, company: S.company })));
    }
    const also = (j.pre?.criteria_met ?? []).find((m) => /^country: .+\(/.test(m));
    if (also) tags.push(h('span', { class: 'pill met' }, t('pill.alsoIn', { where: also.replace(/^.*\((.*)\)$/, '$1').split(',')[0] })));
    if (!j.open) tags.push(h('span', { class: 'pill closed' }, t('pill.closed')));
    if (j.salary) tags.push(h('span', { class: 'pill soft', title: t('pill.payTip') }, j.salary));
    if (j.application && !r) tags.push(h('span', { class: `pill ${j.application.stage === 'drafted' ? 'drafted' : 'applied'}` }, stageLabel(j.application.stage)));
    if (j.in_screen) tags.push(h('span', { class: 'pill state' }, t('pill.queuedScreen')));
    if (!j.verdict) for (const f of (j.pre?.flags ?? []).slice(0, 2)) tags.push(h('span', { class: 'pill flag' }, preFlagT(f)));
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
    h('div', { class: 'side' }, h('div', { class: `score ${fit}`, style: `--p:${Math.max(0, Math.min(100, score))}`, 'aria-label': v ? t('row.fitAria', { score }) : t('row.quickAria', { score }) }, h('span', {}, String(score))),
      h('span', { class: `fit ${fit}` }, v ? tk(`fitShort.${fit}`, fit) : t('fitShort.ranked'))),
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
      const box = h('input', { type: 'checkbox', 'aria-label': t('row.pickAria', { title: j.title }), checked: ui.picked.has(j.id),
        onclick: (e) => e.stopPropagation(), onchange: (e) => { e.target.checked ? ui.picked.add(j.id) : ui.picked.delete(j.id); renderBulk(); } });
      el.append(h('label', { class: 'pick', title: t('row.pickTip'), onclick: (e) => e.stopPropagation() }, box));
    }
    return el;
  }
  function emptyState() {
    const anyScreened = S.totals.screened > 0;
    const msgs = {
      matches: anyScreened ? ['empty.matches', 'empty.matchesText'] : ['empty.unscreened', 'empty.unscreenedText'],
      stretch: ['empty.stretch', 'empty.stretchText'],
      wait: ['empty.wait', 'empty.waitText'],
      mine: ['empty.mine', 'empty.mineText'],
    };
    const [title, text] = (ui.q || ui.country || ui.newOnly || ui.hideBlocked) ? ['empty.filters', 'empty.filtersText'] : msgs[ui.tab] ?? ['empty.nothing', null];
    return h('div', { class: 'empty' }, icon('inbox'), h('b', {}, t(title)), h('p', {}, text ? t(text, { action: t('act.generate') }) : ''));
  }
  function renderList() {
    const list = $('#list');
    if (!ui.loaded) { list.replaceChildren(...Array.from({ length: 5 }, () => h('div', { class: 'skel skel-row' }))); return; }
    const items = filtered();
    if (!items.some((j) => j.id === ui.sel) && !MOBILE()) ui.sel = items[0]?.id ?? null;
    const kids = [];
    if (ui.tab === 'wait' && items.length) {
      const next = items.filter((j) => !j.in_screen && j.open).slice(0, 12).map((j) => j.id);
      kids.push(h('div', { class: 'list-h' }, h('h2', {}, t('list.quickRanked')), h('p', {}, t('list.quickRankedText')),
        next.length && !S.screen_request ? h('button', { class: 'btn small', type: 'button', onclick: () => screen(next) }, t('list.screenNext', { n: next.length })) : null,
        S.screen_request ? h('span', { class: 'pill state' }, h('span', { class: 'spin' }), S.screen_request.state === 'working' ? t('list.screening', { n: S.screen_request.n }) : t('list.queuedN', { n: S.screen_request.n })) : null));
    }
    if (!items.length) kids.push(emptyState());
    items.forEach((j, i) => kids.push(row(j, i)));
    list.replaceChildren(...kids);
    renderBulk();
  }

  // ------------------------------------------------------------ detail
  function steps(r) {
    const order = ['queued', 'working', 'review', 'done'];
    const label = (s) => tk(`step.${s}`, s);
    if (r.state === 'failed') return h('div', { class: 'steps' }, h('span', { class: 's fail' }, h('i', {}, icon('x')), t('state.failed')));
    const at = order.indexOf(r.state);
    return h('div', { class: 'steps', role: 'status', 'aria-label': t('step.aria', { label: label(r.state) }) },
      order.map((s, i) => {
        const done = i < at || r.state === 'done';
        const now = i === at && r.state !== 'done';
        return h('span', { class: `s${done ? ' done' : now ? ` now${s === 'working' ? ' spin' : ''}` : ''}` }, h('i', {}, done ? icon('check') : null), label(s));
      }));
  }
  function actionBar(j) {
    const r = activeReq(j);
    const busy = (k) => ui.busy.has(`${k}:${j.id}`);
    const gen = (letter) => act(`gen:${j.id}`, () => call('POST', '/api/requests', { kind: 'generate', job_id: j.id, letter }), sentLive('act.sentLive', 'act.sentLater'));
    const hide = h('button', { class: 'btn ghost small', type: 'button', onclick: () => act(`hide:${j.id}`, () => call('POST', '/api/hide', { job_id: j.id, hidden: !j.hidden }), j.hidden ? t('act.backOnBoard') : t('act.dismissedToast', { tab: t('tools.dismissed') })) },
      icon('eyeoff'), j.hidden ? t('act.showAgain') : t('act.notInterested'));
    const out = [];
    if (!j.verdict) {
      if (j.in_screen) out.push(h('span', { class: 'pill state' }, h('span', { class: 'spin' }), t('pill.queuedScreen')));
      else if (j.open) out.push(h('button', { class: 'btn primary', type: 'button', disabled: Boolean(S.screen_request) || ui.busy.has('screen'), title: S.screen_request ? t('act.screenQueuedTip') : null, onclick: () => screen([j.id]) }, icon('target'), t('act.screenThis')));
      out.push(h('span', { class: 'grow' }), hide);
      return out;
    }
    if (!r || r.state === 'failed') {
      if (!j.open) out.push(h('span', { class: 'reqnote' }, t('act.noLonger')));
      else {
        const lr = j.verdict.cover_letter === 'required';
        out.push(h('button', { class: 'btn primary', type: 'button', disabled: busy('gen'), onclick: () => gen(true) }, icon('spark'), r ? t('act.tryAgain') : t('act.generate')));
        out.push(h('button', { class: 'btn', type: 'button', disabled: busy('gen') || lr, title: lr ? t('act.letterRequiredTip') : null, onclick: () => gen(false) }, t('act.cvOnly')));
      }
      out.push(h('span', { class: 'grow' }), hide);
      if (r?.note) out.push(h('span', { class: 'reqnote' }, r.note));
      if (r) out.unshift(steps(r));
      return out;
    }
    out.push(steps(r));
    if (r.state === 'queued') out.push(h('button', { class: 'btn small', type: 'button', onclick: () => act(`cancel:${j.id}`, () => call('DELETE', `/api/requests/${r.id}`), t('act.cancelled')) }, t('common.cancel')));
    if (r.state === 'working') out.push(h('span', { class: 'reqnote' }, r.note || t('act.writingNote')));
    if (r.state === 'review') {
      if (r.preview?.url) out.push(h('a', { class: 'btn primary', href: r.preview.url, target: '_blank', rel: 'noopener' }, t('act.openPreview'), icon('ext')));
      else out.push(h('span', { class: 'reqnote' }, t('act.reviewNote')));
    }
    if (r.state === 'done') {
      if (r.pdfs.includes('cv')) out.push(h('a', { class: 'btn', href: api(`/pdf/${encodeURIComponent(j.id)}/cv`), target: '_blank', rel: 'noopener' }, icon('doc'), t('act.cv')));
      if (r.pdfs.includes('letter')) out.push(h('a', { class: 'btn', href: api(`/pdf/${encodeURIComponent(j.id)}/letter`), target: '_blank', rel: 'noopener' }, icon('doc'), t('act.letter')));
      const applyHref = j.apply_url || j.url;
      if (applyHref) out.push(h('a', { class: 'btn primary', href: applyHref, target: '_blank', rel: 'noopener noreferrer' }, t('act.apply'), icon('ext')));
      if (!j.application || j.application.stage === 'drafted') {
        out.push(h('button', { class: 'btn ok', type: 'button', disabled: busy('applied'), onclick: () => act(`applied:${j.id}`, () => call('POST', '/api/applied', { job_id: j.id }), t('act.appliedToast')) }, icon('check'), t('act.applied')));
      } else out.push(h('span', { class: 'pill applied' }, icon('check'), stageLabel(j.application.stage)));
    }
    if (r.note && r.state !== 'working') out.push(h('span', { class: 'reqnote' }, r.note));
    return out;
  }
  function warmSec(j) {
    const w = j.warm;
    if (!w || !(w.count || w.maybe)) return null;
    const ref = j.referral && j.referral.state !== 'cancelled' ? j.referral : null;
    const ask = (p) => act(`ref:${j.id}`, () => call('POST', '/api/requests', { kind: 'referral', job_id: j.id, note: p.name }),
      S.listening ? t('ref.askLive', { name: p.name.split(' ')[0] }) : t('ref.askLater'));
    const busy = ui.busy.has(`ref:${j.id}`);
    const shown = w.people.slice(0, 3);
    const more = w.count + w.maybe - shown.length;
    const hint = [more > 0 ? t('warm.more', { n: more }) : null, t('warm.hint'), S.warm?.stale ? t('warm.stale', { n: S.warm.export_age_days }) : null].filter(Boolean).join(' ');
    return sec(t('warm.title', { company: S.company }), w.count || null,
      h('ul', { class: 'people' }, shown.map((p) => h('li', {},
        h('span', { class: 'av', 'aria-hidden': 'true' }, p.name.split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase()),
        h('span', { class: 'who' },
          p.url ? h('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer' }, p.name) : h('b', {}, p.name),
          h('span', { class: 'sub' }, [p.position, p.match === 'partial' ? t('warm.maybe', { company: p.company ?? t('warm.relatedCompany') }) : null, p.connected_on ? t('warm.connected', { date: fmtDate(p.connected_on) }) : null].filter(Boolean).join(' · '))),
        h('span', { class: `pill why ${p.why}` }, tk(`warm.why.${p.why}`, p.label)),
        ref || !j.open ? null : h('button', { class: 'btn small', type: 'button', disabled: busy, onclick: () => ask(p) }, icon('send'), t('warm.ask'))))),
      ref ? h('p', { class: 'reqnote' }, `${tk(`ref.${ref.state}`, ref.state)}${ref.person ? ` (${t('ref.to', { person: ref.person })})` : ''}${ref.note ? ` — ${ref.note}` : ''}`) : null,
      h('p', { class: 'hint' }, hint));
  }
  function sec(title, count, ...kids) {
    return h('section', { class: 'd-sec' }, h('h3', {}, title, count != null ? h('span', { class: 'c' }, count) : null), ...kids);
  }
  function verdictBody(j) {
    const v = j.verdict;
    const body = [];
    body.push(h('div', { class: `verdict ${v.fit}` },
      h('div', { class: `score big ${v.fit}`, style: `--p:${v.score}`, 'aria-label': t('row.fitAria', { score: v.score }) }, h('span', {}, String(v.score))),
      h('div', {}, h('div', { class: 'vl' }, h('span', { class: `fit ${v.fit}` }, fitLabel(v.fit)),
        v.meets_requirements ? h('span', { class: 'pill met' }, icon('check'), t('v.meets')) : null),
      v.headline ? h('p', {}, v.headline) : null)));
    const why = v.why.length ? sec(t('v.why'), null, h('ul', { class: 'checks' }, v.why.map((w) => h('li', {}, h('span', { class: 'ic ok' }, icon('check')),
      h('span', {}, w.text, w.evidence.slice(0, 3).map((e) => h('span', { class: 'ev', title: e }, e.replace(/^[a-z]+:/, ''))))))) ) : null;
    const gaps = sec(t('v.gaps'), v.gaps.length || null, v.gaps.length ? h('ul', { class: 'checks' }, v.gaps.map((g) => h('li', {}, h('span', { class: `ic ${g.severity}` }, icon(g.severity === 'minor' ? 'dot' : 'warn')),
      h('span', {}, g.text, g.closable ? h('span', { class: 'ask' }, t('v.claudeAsk')) : null)))) : h('ul', { class: 'checks' }, h('li', {}, h('span', { class: 'ic ok' }, icon('check')), h('span', {}, t('v.noneFound')))));
    body.push(h('div', { class: 'two' }, why, gaps));
    if (v.criteria_check?.length) {
      body.push(sec(t('v.wishes'), null, h('ul', { class: 'checks' }, v.criteria_check.map((c) => h('li', {}, h('span', { class: `ic ${c.status}` }, icon(c.status === 'met' ? 'check' : c.status === 'not-met' ? 'x' : 'minus')),
        h('span', {}, c.text, h('span', { class: 'sub' }, c.status === 'unclear' ? (c.note || t('v.unclear')) : c.note || '')))))));
    }
    if (v.must_haves.length) {
      const cnt = (s) => v.must_haves.filter((m) => m.status === s).length;
      const met = cnt('met');
      const total = v.must_haves.length;
      body.push(sec(t('v.reqs'), t('v.reqsMet', { met, total }),
        h('div', { class: 'reqbar' }, h('div', { class: 'track', role: 'img', 'aria-label': t('v.reqAria', { met, partial: cnt('partial'), missing: cnt('missing') }) },
          ['met', 'partial', 'missing'].map((s) => (cnt(s) ? h('span', { class: s, style: `flex-grow:${cnt(s) / total}` }) : null)),
          cnt('judgment') ? h('span', { style: `flex-grow:${cnt('judgment') / total}` }) : null)),
        h('ul', { class: 'reqs' }, v.must_haves.map((m) => h('li', {}, h('span', { class: `st ${m.status}` }, tk(`mh.${m.status}`, m.status)), h('span', {}, m.text, m.evidence ? h('span', { class: 'evt' }, m.evidence) : null))))));
    }
    const facts = [];
    if (v.seniority) facts.push([t('fact.seniority'), [v.seniority.level, v.seniority.verdict ? tk(`sen.${v.seniority.verdict}`, null) : null].filter(Boolean).join(' · ') + (v.seniority.note ? ` — ${v.seniority.note}` : '')]);
    if (v.location_note) facts.push([t('fact.location'), v.location_note]);
    facts.push([t('fact.letter'), tk(`cl.${v.cover_letter}`, t('cl.not-mentioned'))]);
    if (j.employment) facts.push([t('fact.contract'), j.employment]);
    facts.push([t('fact.pay'), j.salary ? t('fact.payStated', { pay: j.salary }) : t('fact.payNone')]);
    body.push(sec(t('v.details'), null, h('div', { class: 'facts' }, facts.map(([k, val]) => h('div', { class: 'fact' }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, val))))));
    if (j.description) {
      const open = ui.postingOpen.has(j.id);
      body.push(sec(t('v.posting'), null, h('div', { class: `posting${open ? ' open' : ''}`, tabindex: '0' }, j.description),
        h('div', { class: 'more' }, h('button', { class: 'btn small', type: 'button', onclick: () => { open ? ui.postingOpen.delete(j.id) : ui.postingOpen.add(j.id); renderDetail(); } }, open ? t('v.showLess') : t('v.readAll')),
          ' ', j.url ? h('a', { class: 'btn ghost small', href: j.url, target: '_blank', rel: 'noopener noreferrer' }, t('v.on', { host: host(j.url) }), icon('ext')) : null)));
    }
    return body;
  }
  function preBody(j) {
    const p = j.pre ?? { score: 0, parts: {} };
    const body = [h('div', { class: 'verdict pre' },
      h('div', { class: 'score big pre', style: `--p:${p.score ?? 0}` }, h('span', {}, String(p.score ?? '–'))),
      h('div', {}, h('div', { class: 'vl' }, h('span', { class: 'fit pre' }, t('pre.notScreened'))),
        h('p', {}, t('pre.text'))))];
    if (p.matched_skills?.length) body.push(sec(t('pre.skills'), p.matched_skills.length, h('div', { class: 'skills' }, p.matched_skills.map((s) => h('span', { class: 'pill soft' }, s)))));
    const met = (p.criteria_met ?? []).map(critMetT);
    if (met.length) body.push(sec(t('pre.matches'), null, h('ul', { class: 'checks' }, met.map((m) => h('li', {}, h('span', { class: 'ic ok' }, icon('check')), h('span', {}, m))))));
    const worth = legitSec(j, p.flags ?? []);
    if (worth) body.push(worth);
    if (j.url) body.push(h('div', {}, h('a', { class: 'btn', href: j.url, target: '_blank', rel: 'noopener noreferrer' }, t('pre.readOn', { host: host(j.url) }), icon('ext'))));
    return body;
  }
  function renderDetail() {
    const d = $('#detail');
    if (!ui.loaded) { d.replaceChildren(h('div', { class: 'd-head' }, h('div', { class: 'skel', style: 'height:24px;width:70%' }), h('div', { class: 'skel', style: 'height:14px;width:40%;margin-top:10px' })), h('div', { class: 'd-body' }, h('div', { class: 'skel', style: 'height:110px' }), h('div', { class: 'skel', style: 'height:160px' }))); return; }
    const j = S.jobs.find((x) => x.id === ui.sel && filtered().some((y) => y.id === x.id));
    d.classList.toggle('open', Boolean(j && ui.mobileOpen));
    if (!j) { d.replaceChildren(h('div', { class: 'empty' }, icon('doc'), h('b', {}, t('detail.pick')), h('p', {}, t('detail.pickText')))); return; }
    const also = (j.pre?.criteria_met ?? []).find((m) => /^country: .+\(/.test(m));
    const meta = join([
      j.location?.text ? h('span', {}, flagOf(j.location.country) ? h('span', { class: 'flag', 'aria-hidden': 'true' }, flagOf(j.location.country)) : null, j.location.text) : null,
      also ? h('span', { class: 'pill met' }, t('pill.alsoIn', { where: also.replace(/^.*\((.*)\)$/, '$1') })) : null,
      j.department ? h('span', {}, j.department) : null,
      j.seniority ? h('span', {}, j.seniority) : null,
      j.age_days != null ? h('span', { title: j.posted_at ? fmtDate(j.posted_at) : j.first_seen ? t('detail.firstSeen', { date: fmtDate(j.first_seen) }) : null }, ageText(j)) : null,
      j.is_new ? h('span', { class: 'pill new' }, t('pill.new')) : null,
      !j.open ? h('span', { class: 'pill closed' }, t('pill.closed')) : null,
    ]);
    const head = h('div', { class: 'd-head' },
      h('button', { class: 'btn ghost small d-back', type: 'button', onclick: () => { ui.mobileOpen = false; renderDetail(); } }, icon('back'), t('detail.back')),
      h('h2', { class: 'd-title' }, j.url ? h('a', { href: j.url, target: '_blank', rel: 'noopener noreferrer', title: t('detail.openOn', { host: host(j.url) }) }, j.title, icon('ext')) : j.title),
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
    return act('screen', () => call('POST', '/api/requests', { kind: 'screen', job_ids: ids }), sentLive('screen.live', 'screen.later'))
      .then(() => { ui.picked.clear(); renderBulk(); });
  }
  function renderBulk() {
    const bar = $('#bulk');
    const n = ui.picked.size;
    bar.hidden = n === 0 || Boolean(S?.screen_request);
    bar.replaceChildren(t('bulk.picked', { n }), h('button', { class: 'btn primary', type: 'button', onclick: () => screen([...ui.picked]) }, icon('target'), t('bulk.screen')),
      h('button', { class: 'btn ghost', type: 'button', onclick: () => { ui.picked.clear(); renderList(); } }, t('bulk.clear')));
  }

  // ------------------------------------------------------------ render
  let toolsBuilt = '';
  function render() {
    if (!S) { renderList(); renderDetail(); return; }
    if (!ui.tab || !TABS.some((tb) => tb.key === ui.tab) || (!tabCount(TABS.find((tb) => tb.key === ui.tab)) && !ui.q)) ui.tab = defaultTab();
    document.title = t('doc.title', { company: S.company, n: S.totals.strong + S.totals.good });
    renderAppbar();
    renderNotice();
    renderHero();
    if (!ui.editCriteria) renderCriteria();
    renderTabs();
    // Rebuilt only when a conditional toggle appears or goes, or the language changes (keeps the search box focus otherwise).
    const toolsKey = `${Boolean(S.warm?.count)}:${S.totals.blocked ?? 0}:${I.lang}`;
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

  renderShell();
  render();
  load().then(connect).catch((e) => { $('#list').replaceChildren(h('div', { class: 'empty' }, icon('warn'), h('b', {}, t('err.load')), h('p', {}, e.message))); });
  setInterval(() => load().catch(() => {}), 30000);
})();
