(() => {
  'use strict';
  // Every value from the application folder is rendered with textContent / attributes, never as HTML.
  const boot = JSON.parse(document.getElementById('boot').textContent);
  // Interface language (the documents keep their own): strings in preview/strings.mjs, helper in ui/i18n.js.
  /* global dossierI18n */
  const I = dossierI18n(boot.i18n, { storageKey: 'dossier.lang' });
  const t = I.t;
  const tOr = (key, fallback, vars) => { const v = t(key, vars); return v === key ? fallback : v; };
  const LIVE = boot.mode === 'live';
  const TOKEN = boot.token;
  let S = boot.data || null;
  const ui = { doc: 'cv', tab: 'ats', extractor: null, wrap: false, overlay: false, focusTerm: null, activeRow: null, pop: null, drafts: {}, editing: null, approveArm: 0, finalising: false, connected: false };

  // ------------------------------------------------------------ helpers
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'style') Object.assign(el.style, v);
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
    return el;
  }
  const $ = (id) => document.getElementById(id);
  const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };
  const pct = (a, b) => `${(100 * a) / b}%`;
  const fb = () => (S && S.feedback) || { items: [], previous: [], state: 'open', decisions: {}, round: 1 };
  const isOpen = () => LIVE && fb().state === 'open';
  const strip = (s) => String(s || '').replace(/\*\*/g, '');

  let toastTimer = null;
  function toast(msg) {
    const el = $('toast'); el.textContent = msg; el.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
  }

  async function api(method, path, body) {
    const sep = path.includes('?') ? '&' : '?';
    const r = await fetch(`${path}${sep}t=${encodeURIComponent(TOKEN)}`, {
      method, cache: 'no-store',
      headers: Object.assign({ 'X-Dossier-Token': TOKEN }, body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let j = null;
    try { j = await r.json(); } catch (e) { j = null; }
    if (!r.ok) throw new Error((j && j.error) || `${r.status} ${r.statusText}`);
    return j;
  }

  const sectionName = (s) => (s ? tOr(`section.${s}`, s) : '');
  function targetLabel(g) {
    if (!g) return t('target.general');
    const parts = [];
    if (g.doc === 'letter') parts.push(t('doc.letter'));
    if (g.entry_id && g.entry_id !== 'letter') parts.push(g.entry_id);
    if (g.bullet_id) parts.push(g.bullet_id);
    if (!parts.length) parts.push(g.doc === 'letter' ? t('doc.letter') : t('doc.cv'));
    return parts.join(' › ');
  }
  function fmtDate(s) {
    const d = new Date(s || '');
    if (Number.isNaN(d.getTime())) return String(s || '').slice(0, 10);
    try { return d.toLocaleDateString(I.lang, { year: 'numeric', month: 'short', day: 'numeric' }); } catch (e) { return String(s).slice(0, 10); }
  }

  // The HTML shell is translated by the server for the preferred language; keep it in step
  // when the switcher changes the language.
  function renderShell() {
    const set = (id, attr, key) => { const el = $(id); if (el) { if (attr) el.setAttribute(attr, t(key)); else el.textContent = t(key); } };
    set('skip', null, 'shell.skip');
    set('doc-col', 'aria-label', 'shell.docPreview');
    set('panel', 'aria-label', 'shell.panel');
    set('panel-tabs', 'aria-label', 'shell.panels');
  }

  // ------------------------------------------------------------ top bar
  function renderTop() {
    const top = clear($('top'));
    const f = fb();
    const chips = h('div', { class: 'chips' });
    if (LIVE) chips.append(h('span', { class: 'chip accent', title: t('top.roundTitle') }, t('top.round', { round: f.round })));
    if (S && S.check) {
      const w = S.check.warnings.length;
      chips.append(h('span', { class: `chip ${S.check.pass ? (w ? 'warn' : 'ok') : 'err'}`, title: S.check.warnings.join('\n') || t('top.checksPassTitle') },
        S.check.pass ? (w ? t('top.checksPassWarn', { n: w }) : t('top.checksPass')) : t('top.checksFail')));
    }
    if (LIVE) {
      if (f.state === 'submitted') chips.append(h('span', { class: 'chip warn' }, t('top.sent')));
      if (f.state === 'approved') chips.append(h('span', { class: 'chip ok' }, t('top.approved')));
      chips.append(h('span', { class: 'chip', title: ui.connected ? t('top.liveTitle') : t('top.offlineTitle') },
        h('span', { class: `dot ${ui.connected ? 'live' : ''}` }), ui.connected ? t('top.live') : t('top.offline')));
    } else if (S) chips.append(h('span', { class: 'chip' }, t('top.shared', { date: fmtDate(S.generated_at) })));
    top.append(h('div', { class: 'brand' }, 'dossier', h('small', {}, t('top.brandSub'))), h('div', { class: 'job', title: S ? S.title : '' }, S ? S.title : t('common.loading')), chips);
    top.append(I.switcher(h, () => { renderAll(); const sw = document.querySelector('#top .lang-switch'); if (sw) sw.focus(); }));
    if (LIVE) {
      const n = f.items.length;
      const send = h('button', { class: 'btn primary', type: 'button', disabled: !(isOpen() && n > 0), onclick: onSend,
        title: n ? t('top.sendTitle') : t('top.sendTitleEmpty') }, n ? t('top.sendN', { n }) : t('top.send'));
      // One click approves. Only unsent requests ask for a second click, so they aren't lost.
      const armed = n > 0 && isOpen() && Date.now() - ui.approveArm < 5000;
      const approveLabel = ui.finalising ? t('top.finalising') : armed ? t('top.approveConfirm', { n }) : f.state === 'approved' ? t('top.approved') : t('top.approve');
      const appr = h('button', { class: `btn approve ${armed ? 'confirm' : ''}`, type: 'button', disabled: f.state === 'approved' || ui.finalising, onclick: onApprove,
        title: t('top.approveTitle') }, approveLabel);
      top.append(h('div', { class: 'actions' }, send, appr));
    }
  }

  function renderBanner() {
    const b = clear($('banner'));
    if (!LIVE || !S) return;
    const f = fb();
    if (f.state === 'submitted') b.append(h('div', { class: 'banner info' }, t('banner.sent', { n: f.items.length, next: f.round + 1 })));
    else if (f.state === 'approved') b.append(finalBanner(f));
  }

  async function onSend() {
    try { await api('POST', '/api/submit', {}); await refreshFeedback(); toast(t('toast.sent')); }
    catch (e) { toast(t('toast.sendFailed', { error: e.message })); }
  }
  async function onApprove() {
    const n = fb().items.length;
    if (n > 0 && isOpen() && Date.now() - ui.approveArm > 5000) { ui.approveArm = Date.now(); renderTop(); setTimeout(renderTop, 5100); return; }
    ui.approveArm = 0;
    ui.finalising = true; renderTop(); renderBanner();
    try {
      await api('POST', '/api/approve', {});
      ui.finalising = false;
      await refreshFeedback();
      const fin = fb().finalized;
      toast(fin && fin.files && fin.files.length ? t('final.ready') : t('toast.approved'));
    } catch (e) { ui.finalising = false; renderTop(); renderBanner(); toast(t('toast.approveFailed', { error: e.message })); }
  }

  function fileLabel(name) {
    if (/_CV_/.test(name)) return [t('file.resume'), false];
    if (/_CoverLetter_/.test(name)) return [t('file.letter'), false];
    if (name === 'dossier.html') return [t('file.page'), true];
    return [name, false];
  }
  function finalBanner(f) {
    const fin = f.finalized;
    if (!fin || ui.finalising) return h('div', { class: 'banner info' }, t('final.creating'));
    if (fin.error) return h('div', { class: 'banner warn' }, t('final.error', { error: fin.error }));
    const links = fin.files.map((name) => {
      const [label, download] = fileLabel(name);
      const href = `/files/${encodeURIComponent(name)}?t=${encodeURIComponent(TOKEN)}${download ? '&download=1' : ''}`;
      return h('a', { class: 'btn', href, target: download ? null : '_blank', rel: 'noopener', download: download ? name : null, title: name }, label);
    });
    return h('div', { class: 'banner ok final' }, h('strong', {}, t('final.ready')),
      h('div', { class: 'files' }, ...links), h('small', {}, t('final.saved')));
  }

  // ------------------------------------------------------------ document
  function docs() { return (S && S.docs) || {}; }

  function renderDocTabs() {
    const el = clear($('doc-tabs'));
    const d = docs();
    if (!d[ui.doc]) ui.doc = d.cv ? 'cv' : d.letter ? 'letter' : 'cv';
    const tl = h('div', { role: 'tablist', 'aria-label': t('doc.tabs'), style: { display: 'flex', gap: '4px' } });
    for (const [k, label] of [['cv', t('doc.cv')], ['letter', t('doc.letter')]]) {
      if (!d[k]) continue;
      tl.append(h('button', { class: 'tabbtn', role: 'tab', type: 'button', 'aria-selected': String(ui.doc === k), 'aria-controls': 'doc-area',
        onclick: () => { ui.doc = k; closePop(); renderDocTabs(); renderPages(); } }, label));
    }
    el.append(tl, h('span', { class: 'spacer' }));
    el.append(h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(ui.overlay), onclick: () => setOverlay(!ui.overlay) },
      h('span', { class: 'track', 'aria-hidden': 'true' }), t('doc.overlay')));
  }

  function setOverlay(on, term) {
    ui.overlay = on;
    if (!on) ui.focusTerm = null;
    if (term !== undefined) ui.focusTerm = term;
    renderDocTabs(); renderMarks();
    if (ui.tab === 'keywords') renderPanel();
  }

  function itemsForRow(row, page) {
    const rt = row.target || {};
    const list = fb().items.concat();
    return list.filter((it) => {
      const g = it.target || {};
      if ((g.doc || 'cv') !== ui.doc) return false;
      if (g.bullet_id && rt.bullet_id) return g.bullet_id === rt.bullet_id && g.entry_id === rt.entry_id;
      if (g.bbox && g.page === page.n) return Math.abs(g.bbox[1] - row.bbox[1]) < 1 && Math.abs(g.bbox[0] - row.bbox[0]) < 2;
      if (g.entry_id && !g.bullet_id && !g.bbox) return g.entry_id === rt.entry_id && rt.kind !== 'bullet' && rt.kind !== 'heading';
      return false;
    });
  }

  function renderPages() {
    const area = clear($('doc-area'));
    const d = docs()[ui.doc];
    if (!S) { area.append(h('p', { class: 'hint' }, t('common.loading'))); return; }
    if (!d) { area.append(h('div', { class: 'blocked' }, h('h2', {}, t('doc.noneTitle')), h('p', {}, t('doc.noneBody')))); return; }
    if (d.blocked) {
      area.append(h('div', { class: 'blocked' }, h('h2', {}, t('doc.waiting')), h('p', {}, d.reason),
        d.errors && d.errors.length ? h('ul', { class: 'plain-list' }, d.errors.slice(0, 8).map((e) => h('li', {}, String(e)))) : null));
      return;
    }
    if (LIVE) area.append(h('p', { class: 'hint', id: 'doc-hint' }, hintText()));
    let first = true;
    for (const page of d.pages) {
      const fig = h('figure', { class: 'page', 'data-page': page.n, style: { aspectRatio: `${page.width} / ${page.height}`, margin: '0 auto 18px' } });
      fig.append(h('span', { class: 'page-num', 'aria-hidden': 'true' }, t('doc.pageNum', { n: page.n, total: d.pages.length })));
      if (page.img) fig.append(h('img', { src: page.img, alt: t(ui.doc === 'cv' ? 'doc.pageAltCv' : 'doc.pageAltLetter', { n: page.n }), draggable: 'false' }));
      fig.append(h('div', { class: 'layer marks', 'data-marks': page.n }));
      const rows = h('div', { class: 'layer rows', role: LIVE ? 'list' : null, 'aria-label': t('doc.linesOnPage', { n: page.n }) });
      for (const row of page.rows) {
        if (!row.text.trim() || (row.target && row.target.kind === 'heading' && !LIVE)) continue;
        const [x0, y0, x1, y1] = row.bbox;
        const padY = 1.2, padX = 2;
        const attrs = {
          class: 'row', 'data-row': row.id, type: 'button',
          style: { left: pct(x0 - padX, page.width), top: pct(y0 - padY, page.height), width: pct(x1 - x0 + 2 * padX, page.width), height: pct(y1 - y0 + 2 * padY, page.height) },
          'aria-label': row.target && row.target.editable ? t('doc.rowEditable', { text: row.text }) : row.text,
          tabindex: first ? '0' : '-1',
        };
        first = false;
        let el;
        if (LIVE) {
          el = h('button', Object.assign(attrs, { role: 'listitem', onclick: (ev) => { ev.stopPropagation(); openPop(row, page, fig); }, onkeydown: (ev) => rowKeys(ev, row) }));
        } else el = h('div', { class: 'row', 'data-row': row.id, style: attrs.style, title: row.text });
        if (LIVE && itemsForRow(row, page).length) el.classList.add('has-item');
        rows.append(el);
      }
      fig.append(rows);
      area.append(fig);
    }
    renderMarks();
    if (ui.pop) { const p = ui.pop; ui.pop = null; reopenPop(p); }
  }

  function hintText() {
    const st = fb().state;
    return st === 'open' ? t('hint.open') : st === 'approved' ? t('hint.approved') : t('hint.locked');
  }

  function rowKeys(ev, row) {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
    ev.preventDefault();
    const all = Array.from(document.querySelectorAll('#doc-area .row'));
    const i = all.findIndex((x) => x.dataset.row === row.id);
    const next = all[ev.key === 'ArrowDown' ? Math.min(i + 1, all.length - 1) : Math.max(i - 1, 0)];
    if (next) { all.forEach((x) => x.setAttribute('tabindex', '-1')); next.setAttribute('tabindex', '0'); next.focus(); }
  }

  function renderMarks() {
    const d = docs()[ui.doc];
    document.querySelectorAll('#doc-area [data-marks]').forEach((layer) => clear(layer));
    if (!d || d.blocked || !ui.overlay || !S.keywords) return;
    const hits = S.keywords.hits || {};
    const terms = ui.focusTerm ? [ui.focusTerm] : Object.keys(hits);
    for (const term of terms) {
      for (const hit of hits[term] || []) {
        if (hit.doc !== ui.doc) continue;
        const page = d.pages[hit.page - 1];
        const layer = document.querySelector(`#doc-area [data-marks="${hit.page}"]`);
        if (!page || !layer) continue;
        for (const [x0, y0, x1, y1] of hit.boxes) {
          layer.append(h('span', { class: `mark ${ui.focusTerm ? 'focus' : ''}`, title: term,
            style: { left: pct(x0 - 0.6, page.width), top: pct(y0 - 0.4, page.height), width: pct(x1 - x0 + 1.2, page.width), height: pct(y1 - y0 + 0.8, page.height) } }));
        }
      }
    }
  }

  function scrollToTerm(term) {
    const hits = (S.keywords.hits || {})[term] || [];
    if (!hits.length) return;
    const hit = hits.find((x) => x.doc === 'cv') || hits[0];
    if (hit.doc !== ui.doc) { ui.doc = hit.doc; renderDocTabs(); renderPages(); }
    requestAnimationFrame(() => {
      const mark = document.querySelector(`#doc-area [data-marks="${hit.page}"] .mark`);
      if (mark) mark.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }

  function findRowEl(target) {
    const d = docs()[target.doc || 'cv'];
    if (!d || d.blocked) return null;
    for (const page of d.pages) {
      for (const row of page.rows) {
        const rt = row.target || {};
        const hit = target.bullet_id ? (rt.bullet_id === target.bullet_id && rt.entry_id === target.entry_id)
          : target.bbox ? (page.n === target.page && Math.abs(row.bbox[1] - target.bbox[1]) < 1)
            : target.entry_id ? rt.entry_id === target.entry_id && rt.kind !== 'heading' : false;
        if (hit) return row.id;
      }
    }
    return null;
  }

  function jumpTo(target) {
    if (!target) return;
    const doc = target.doc || 'cv';
    if (ui.doc !== doc) { ui.doc = doc; renderDocTabs(); renderPages(); }
    const id = findRowEl(target);
    const el = id && document.querySelector(`#doc-area [data-row="${CSS.escape(id)}"]`);
    if (!el) { toast(t('toast.lineGone')); return; }
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  }

  // ------------------------------------------------------------ popover (comment / edit)
  function closePop(restoreFocus) {
    const old = document.querySelector('.popover');
    if (old) old.remove();
    document.querySelectorAll('#doc-area .row.active').forEach((x) => x.classList.remove('active'));
    const p = ui.pop; ui.pop = null;
    if (restoreFocus && p) { const el = document.querySelector(`#doc-area [data-row="${CSS.escape(p.row.id)}"]`); if (el) el.focus(); }
  }

  function reopenPop(p) {
    const d = docs()[ui.doc];
    if (!d || d.blocked) return;
    for (const page of d.pages) {
      const row = page.rows.find((r) => r.text === p.row.text && Math.abs(r.bbox[1] - p.row.bbox[1]) < 3);
      if (row) { const fig = document.querySelector(`#doc-area .page[data-page="${page.n}"]`); if (fig) openPop(row, page, fig, p.mode); return; }
    }
  }

  function openPop(row, page, fig, mode) {
    closePop();
    const rt = row.target || { kind: 'line' };
    mode = mode || 'comment';
    ui.pop = { row, page: page.n, mode };
    const rowEl = fig.querySelector(`[data-row="${CSS.escape(row.id)}"]`);
    if (rowEl) rowEl.classList.add('active');
    const key = `${ui.doc}|${row.id}|${mode}`;
    const target = { doc: ui.doc, entry_id: rt.entry_id || null, bullet_id: rt.bullet_id || null, line_text: row.text, page: page.n, bbox: row.bbox };
    const existing = itemsForRow(row, page);

    const pop = h('div', { class: 'popover', role: 'dialog', 'aria-label': mode === 'edit' ? t('pop.editText') : t('pop.request'), onclick: (e) => e.stopPropagation() });
    const where = h('div', { class: 'where' }, h('span', { class: 'tag' }, sectionName(rt.section) || t('section.line')), targetLabel(target));
    pop.append(where, h('blockquote', {}, row.text));
    if (existing.length) {
      pop.append(h('ul', { class: 'existing', 'aria-label': t('pop.existing') }, existing.map((it) => h('li', {}, h('span', { class: `tag src-${it.source}` }, tOr(`kind.${it.kind}`, it.kind)), ' ', it.text || t('pop.undoEmpty')))));
    }
    if (!isOpen()) {
      pop.append(h('p', { class: 'note' }, fb().state === 'approved' ? t('hint.approved') : t('pop.sentWait')),
        h('div', { class: 'row-btns' }, h('button', { class: 'btn small', type: 'button', onclick: () => closePop(true) }, t('common.close'))));
    } else {
      const ta = h('textarea', { 'aria-label': mode === 'edit' ? t('pop.newText') : t('pop.request'), placeholder: mode === 'edit' ? '' : t('pop.placeholder'), maxlength: '4000' });
      ta.value = ui.drafts[key] != null ? ui.drafts[key] : mode === 'edit' ? (rt.edit_text || '') : '';
      ta.addEventListener('input', () => { ui.drafts[key] = ta.value; });
      const save = async () => {
        const text = ta.value.trim();
        if (!text) { ta.focus(); return; }
        if (mode === 'edit' && text === String(rt.edit_text || '').trim()) { toast(t('toast.unchanged')); return; }
        try {
          await api('POST', '/api/items', { kind: mode === 'edit' ? 'edit' : 'comment', target, text });
          delete ui.drafts[key];
          closePop(true);
          await refreshFeedback();
          toast(mode === 'edit' ? t('toast.editAdded') : t('toast.requestAdded'));
        } catch (e) { toast(t('toast.saveFailed', { error: e.message })); }
      };
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); }
        if (e.key === 'Escape') { e.preventDefault(); closePop(true); }
      });
      if (mode === 'edit') pop.append(h('p', { class: 'note' }, t('pop.editNote')));
      pop.append(ta);
      const btns = h('div', { class: 'row-btns' });
      btns.append(h('button', { class: 'btn primary small', type: 'button', onclick: save }, mode === 'edit' ? t('pop.saveEdit') : t('pop.add')));
      if (rt.editable && mode === 'comment') btns.append(h('button', { class: 'btn small', type: 'button', onclick: () => openPop(row, page, fig, 'edit') }, t('pop.editText')));
      if (mode === 'edit') btns.append(h('button', { class: 'btn small', type: 'button', onclick: () => openPop(row, page, fig, 'comment') }, t('pop.commentInstead')));
      btns.append(h('button', { class: 'btn ghost small', type: 'button', onclick: () => closePop(true) }, t('common.cancel')), h('span', { class: 'grow' }), h('span', { class: 'kbd' }, t('pop.kbd')));
      pop.append(btns);
      setTimeout(() => { ta.focus(); if (mode === 'edit') ta.setSelectionRange(ta.value.length, ta.value.length); }, 0);
    }
    pop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closePop(true); } });
    // Anchor below the line (above it near the bottom of the page).
    const below = row.bbox[3] / page.height < 0.72;
    const left = Math.max(0, Math.min(row.bbox[0] / page.width, 0.45));
    pop.style.left = `${left * 100}%`;
    if (below) pop.style.top = `calc(${pct(row.bbox[3] + 3, page.height)})`;
    else pop.style.bottom = `calc(100% - ${pct(row.bbox[1] - 3, page.height)})`;
    fig.append(pop);
    if (pop.scrollIntoView) pop.scrollIntoView({ block: 'nearest' });
  }

  document.addEventListener('click', (e) => { if (ui.pop && !e.target.closest('.popover') && !e.target.closest('.row')) closePop(); });

  // ------------------------------------------------------------ panel
  const TABS = () => {
    const keys = ['ats', 'keywords', 'integrity'];
    if (LIVE) keys.push('changes', 'requests');
    else { if (S && S.match) keys.push('match'); if (S && S.interview) keys.push('interview'); }
    return keys.map((k) => [k, t(`tab.${k}`)]);
  };

  function renderTabs() {
    const el = clear($('panel-tabs'));
    const tabs = TABS();
    if (!tabs.some(([k]) => k === ui.tab)) ui.tab = tabs[0][0];
    for (const [k, label] of tabs) {
      const n = k === 'requests' ? fb().items.length : k === 'changes' && S && S.changes ? (S.changes.changes || []).length : 0;
      el.append(h('button', { class: 'ptab', role: 'tab', type: 'button', id: `tab-${k}`, 'aria-selected': String(ui.tab === k), 'aria-controls': 'panel-body', tabindex: ui.tab === k ? '0' : '-1',
        onclick: () => { ui.tab = k; renderTabs(); renderPanel(); },
        onkeydown: (e) => {
          if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
          const i = tabs.findIndex(([x]) => x === ui.tab);
          ui.tab = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length][0];
          renderTabs(); renderPanel(); $(`tab-${ui.tab}`).focus();
        } }, label, n ? h('span', { class: 'count' }, String(n)) : null));
    }
  }

  function renderPanel() {
    const body = clear($('panel-body'));
    body.setAttribute('role', 'tabpanel');
    body.setAttribute('aria-labelledby', `tab-${ui.tab}`);
    if (!S) { body.append(h('p', { class: 'muted' }, t('common.loading'))); return; }
    ({ ats: panelAts, keywords: panelKeywords, integrity: panelIntegrity, changes: panelChanges, requests: panelRequests, match: panelMatch, interview: panelInterview }[ui.tab] || panelAts)(body);
  }

  function panelAts(body) {
    const a = S.ats || { extractors: {}, issues: [] };
    const names = Object.keys(a.extractors || {});
    if (!names.length) { body.append(h('div', { class: 'empty' }, t('ats.empty'))); return; }
    if (!ui.extractor || !names.includes(ui.extractor)) ui.extractor = names.includes('layout') ? 'layout' : names[0];
    const issues = (a.issues || []);
    const seg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': t('ats.extractor') });
    for (const n of names) {
      const c = issues.filter((i) => i.extractor === n).length;
      seg.append(h('button', { type: 'button', role: 'radio', 'aria-checked': String(ui.extractor === n), onclick: () => { ui.extractor = n; renderPanel(); } }, n, c ? h('span', { class: 'n' }, `(${c})`) : null));
    }
    const tb = h('div', { class: 'toolbar' }, seg, h('button', { class: 'btn small', type: 'button', 'aria-pressed': String(ui.wrap), onclick: () => { ui.wrap = !ui.wrap; renderPanel(); } }, t('ats.wrap')));
    if (a.parse_score != null) tb.append(h('span', { class: `chip ${a.parse_score >= 90 ? 'ok' : a.parse_score >= 70 ? 'warn' : 'err'}`, title: t('ats.parseTitle') }, t('ats.parse', { score: a.parse_score })));
    body.append(tb);
    body.append(h('p', { class: 'note' }, a.source === 'check' ? t('ats.noteCheck') : t('ats.noteBasic')));
    const lines = String(a.extractors[ui.extractor]).replace(/\f/g, '\n').replace(/\n+$/, '').split('\n');
    const mine = issues.filter((i) => i.extractor === ui.extractor);
    const byLine = new Map();
    for (const is of mine) {
      let ln = Number(is.line);
      if (!(ln >= 1 && ln <= lines.length) && is.line_text) ln = lines.findIndex((l) => l.includes(String(is.line_text).trim())) + 1;
      if (ln >= 1) { if (!byLine.has(ln)) byLine.set(ln, []); byLine.get(ln).push(is); }
    }
    if (mine.length) {
      body.append(h('h3', {}, t('ats.issues', { n: mine.length })));
      body.append(h('ul', { class: 'issues' }, mine.map((is) => h('li', { tabindex: '0', role: 'button',
        onclick: () => scrollAts(is), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); scrollAts(is); } } },
      h('span', { class: `st ${is.severity === 'error' ? 'err' : 'warn'}` }, is.severity === 'error' ? '✕' : '!'), ' ', is.line ? `${t('ats.line', { n: is.line })} ` : '', String(is.message || '')))));
    } else if (a.source === 'check') body.append(h('p', { class: 'note' }, t('ats.noIssues', { name: ui.extractor })));
    const ol = h('ol', { class: `ats-lines ${ui.wrap ? 'wrap' : ''}`, 'aria-label': t('ats.extraction', { name: ui.extractor }) });
    lines.forEach((l, i) => {
      const iss = byLine.get(i + 1);
      const sev = iss ? (iss.some((x) => x.severity === 'error') ? 'error' : 'warning') : '';
      ol.append(h('li', { class: iss ? `issue sev-${sev}` : null, 'data-ln': i + 1 }, h('span', { class: 'ln' }, String(i + 1)), h('span', { class: 'tx' }, l || ' ')));
      if (iss) for (const x of iss) ol.append(h('li', { class: `msg sev-${x.severity === 'error' ? 'error' : 'warning'}` }, String(x.message || '')));
    });
    body.append(ol);
  }
  function scrollAts(is) {
    const el = document.querySelector(`.ats-lines li[data-ln="${Number(is.line) || 0}"]`) || Array.from(document.querySelectorAll('.ats-lines li')).find((li) => is.line_text && li.textContent.includes(is.line_text));
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function termChip(term, found) {
    const all = (S.keywords.hits || {})[term] || [];
    const count = (doc) => all.filter((x) => x.doc === doc).reduce((n, x) => n + x.boxes.length, 0);
    const cvN = count('cv'), letterN = count('letter');
    if (!found && !cvN && !letterN) return h('span', { class: 'term missing', title: t('kw.notInCv') }, term);
    const inCv = found || cvN > 0;
    const title = !inCv ? t('kw.letterOnly', { letter: letterN })
      : t(cvN ? (letterN ? 'kw.inCvNLetter' : 'kw.inCvN') : (letterN ? 'kw.inCvLetter' : 'kw.inCv'), { cv: cvN, letter: letterN });
    return h('button', { class: `term ${inCv ? 'found' : 'missing letter-only'}`, type: 'button', 'aria-pressed': String(ui.focusTerm === term), title,
      onclick: () => { const on = ui.focusTerm !== term; setOverlay(true, on ? term : null); if (on) scrollToTerm(term); } },
    term, cvN ? h('span', { class: 'x' }, `×${cvN}`) : null, !inCv ? h('span', { class: 'x' }, t('kw.letterTag')) : null);
  }

  function reqList(list) {
    return h('ul', { class: 'reqs' }, list.map((r) => {
      const st = r.covered === null ? ['na', '⚖', t('req.judgment')] : r.covered ? ['ok', '✓', t('req.covered')] : ['err', '✕', t('req.missing')];
      const li = h('li', {}, h('div', { class: 'head' }, h('span', { class: `st ${st[0]}`, title: st[2], 'aria-label': st[2] }, st[1]), h('span', {}, String(r.text || r.id))));
      if (r.check === 'years') li.append(h('div', { class: 'note', style: { marginLeft: '26px' } }, t('req.years', { found: r.years_found ?? '?', min: r.years_min ?? '?' })));
      if (r.terms && r.terms.length) li.append(h('div', { class: 'terms' }, r.terms.map((x) => termChip(String(x), (r.found || []).includes(x)))));
      return li;
    }));
  }

  function panelKeywords(body) {
    const k = S.keywords;
    if (!k) { body.append(h('div', { class: 'empty' }, t('kw.empty'))); return; }
    const sc = k.scores || {};
    const must = k.must_haves || [];
    const scored = must.filter((m) => m.covered !== null);
    const cov = scored.filter((m) => m.covered).length;
    const kp = sc.key_terms_pct;
    const band = kp == null ? '' : kp > 70 ? 'warn' : kp >= 40 ? 'ok' : 'warn';
    body.append(h('div', { class: 'toolbar' }, h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(ui.overlay), onclick: () => setOverlay(!ui.overlay) },
      h('span', { class: 'track', 'aria-hidden': 'true' }), t('kw.highlight')), ui.focusTerm ? h('button', { class: 'btn small ghost', type: 'button', onclick: () => setOverlay(true, null) }, t('kw.showAll')) : null));
    body.append(h('div', { class: 'stats' },
      h('div', { class: `stat ${cov === scored.length ? 'ok' : 'err'}` }, h('div', { class: 'v' }, `${cov}/${scored.length}`), h('div', { class: 'l' }, must.length > scored.length ? t('kw.mustEvidencedJudgment', { n: must.length - scored.length }) : t('kw.mustEvidenced'))),
      kp != null ? h('div', { class: `stat ${band}` }, h('div', { class: 'v' }, `${kp}%`), h('div', { class: 'l' }, t('kw.keyTermsStat', { found: (k.key_terms.found || []).length, total: k.key_terms.total ?? '?' }))) : null,
      k.match_score ? h('div', { class: 'stat' }, h('div', { class: 'v' }, String(k.match_score.total)), h('div', { class: 'l' }, t('kw.matchScore'))) : null));
    if (kp != null) body.append(h('p', { class: 'note' }, kp > 70 ? t('kw.stuffing') : kp >= 40 ? t('kw.inBand') : t('kw.below')));
    body.append(h('h3', {}, t('kw.must')), reqList(must));
    if ((k.nice_to_haves || []).length) body.append(h('h3', {}, t('kw.nice')), reqList(k.nice_to_haves));
    const kt = k.key_terms || {};
    body.append(h('h3', {}, t('kw.keyTerms')));
    body.append(h('div', { class: 'terms', style: { marginLeft: 0 } }, (kt.found || []).map((x) => termChip(x, true)), (kt.missing || []).map((x) => termChip(x, false))));
  }

  const STATUS = { pass: ['ok', '✓'], fail: ['err', '✕'], warn: ['warn', '!'], not_checked: ['na', '–'] };
  function panelIntegrity(body) {
    const it = S.integrity;
    if (!it) body.append(h('div', { class: 'empty' }, t('int.empty')));
    else {
      const items = it.items || [];
      body.append(h('div', { class: `banner ${it.pass ? 'ok' : 'warn'}`, style: { margin: '0 0 12px' } }, it.pass ? t('int.pass') : t('int.attention')));
      body.append(h('ul', { class: 'integrity-items' }, items.map((x) => {
        const s = STATUS[x.status] || STATUS.not_checked;
        return h('li', {}, h('span', { class: `st ${s[0]}`, 'aria-label': tOr(`status.${x.status}`, String(x.status || '')) }, s[1]), h('div', {}, h('div', {}, String(x.label || x.id)), x.detail ? h('div', { class: 'detail' }, String(x.detail)) : null));
      })));
    }
    const c = S.check;
    if (c && (c.errors.length || c.warnings.length)) {
      body.append(h('h3', {}, t('int.buildChecks')));
      body.append(h('ul', { class: 'plain-list' }, c.errors.map((e) => h('li', { style: { color: 'var(--err)' } }, String(e))), c.warnings.map((w) => h('li', {}, String(w)))));
    }
  }

  function panelChanges(body) {
    const c = S.changes || { available: false };
    if (!c.available || !c.version) { body.append(h('div', { class: 'empty' }, c.note || t('ch.none'))); return; }
    const list = c.changes || [];
    body.append(h('p', { class: 'note' }, `${t('ch.since', { version: c.version })}${c.label ? ` (${c.label})` : ''}${c.unchanged != null ? ` · ${t('ch.unchanged', { n: Number(c.unchanged) })}` : ''}. ${t('ch.help')}`));
    if (!list.length) { body.append(h('div', { class: 'empty' }, t('ch.nothing'))); return; }
    const dec = fb().decisions || {};
    body.append(h('ul', { class: 'cards' }, list.map((ch) => {
      const key = `${ch.ref || ''}#${ch.bullet_id || ''}#${ch.field || ''}`;
      const d = dec[key] || null;
      const card = h('li', { class: 'card' });
      card.append(h('div', { class: 'meta' }, h('span', { class: `tag ${ch.kind}` }, tOr(`ch.kind.${ch.kind}`, ch.kind)), sectionName(ch.section), ch.ref ? `› ${ch.ref}` : '', ch.bullet_id ? `› ${ch.bullet_id}` : '', ch.field && ch.field !== 'summary' ? `· ${ch.field}` : '', ch.source ? h('span', { title: t('ch.sourceTitle') }, t('ch.from', { source: ch.source })) : null));
      const diff = h('div', { class: 'diff' });
      if (ch.before) diff.append(h('del', {}, strip(ch.before)));
      if (ch.after) diff.append(h('ins', {}, strip(ch.after)));
      card.append(diff);
      card.append(h('div', { class: 'row-btns', style: { display: 'flex', gap: '6px', marginTop: '8px' } },
        h('button', { class: 'btn small', type: 'button', 'aria-pressed': String(d === 'keep'), disabled: !isOpen(), onclick: () => decide(key, d === 'keep' ? null : 'keep') }, d === 'keep' ? t('ch.kept') : t('ch.keep')),
        h('button', { class: 'btn small', type: 'button', 'aria-pressed': String(d === 'undo'), disabled: !isOpen() || d === 'undo', onclick: () => undo(ch) }, d === 'undo' ? t('ch.undoRequested') : t('ch.undo')),
        ch.after && (ch.ref || ch.section === 'summary') ? h('button', { class: 'btn ghost small', type: 'button', onclick: () => jumpTo({ doc: 'cv', entry_id: ch.ref || ch.section, bullet_id: ch.bullet_id }) }, t('ch.show')) : null));
      return card;
    })));
  }
  async function decide(key, decision) {
    try { await api('POST', '/api/decision', { key, decision }); await refreshFeedback(); } catch (e) { toast(t('toast.saveFailed', { error: e.message })); }
  }
  async function undo(ch) {
    try {
      await api('POST', '/api/items', { kind: 'undo', target: { doc: 'cv', entry_id: ch.ref || (ch.section === 'summary' ? 'summary' : ch.section === 'header' ? 'header' : null), bullet_id: ch.bullet_id || null, line_text: strip(ch.after || ch.before || '').slice(0, 1000) },
        text: ch.kind === 'added' ? '' : String(ch.before || ''), change: { kind: ch.kind, section: ch.section || null, ref: ch.ref || null, bullet_id: ch.bullet_id || null, field: ch.field || null, before: ch.before == null ? null : String(ch.before), after: ch.after == null ? null : String(ch.after) } });
      await refreshFeedback();
      toast(t('toast.undoAdded'));
    } catch (e) { toast(t('toast.undoFailed', { error: e.message })); }
  }

  function itemCard(it, editable) {
    const card = h('li', { class: 'card' });
    const kindLabel = tOr(`kind.${it.kind}`, it.kind);
    card.append(h('div', { class: 'meta' }, h('span', { class: `tag src-${it.source}` }, tOr(`source.${it.source}`, it.source)), h('span', { class: 'tag' }, kindLabel),
      h('button', { class: 'btn ghost small', type: 'button', title: t('req.showOnPage'), onclick: () => jumpTo(it.target) }, targetLabel(it.target)), h('span', {}, it.id)));
    if (it.target && it.target.line_text && it.kind !== 'edit') card.append(h('div', { class: 'note', style: { margin: '0 0 6px' } }, `“${it.target.line_text}”`));
    if (ui.editing === it.id && editable) {
      // The draft survives a re-render (e.g. switching the interface language).
      const dk = `item|${it.id}`;
      const ta = h('textarea', { 'aria-label': t('req.textLabel'), maxlength: '4000' }); ta.value = ui.drafts[dk] != null ? ui.drafts[dk] : it.text;
      ta.addEventListener('input', () => { ui.drafts[dk] = ta.value; });
      const stop = () => { delete ui.drafts[dk]; ui.editing = null; };
      const save = async () => { try { await api('PATCH', `/api/items/${encodeURIComponent(it.id)}`, { text: ta.value }); stop(); await refreshFeedback(); } catch (e) { toast(e.message); } };
      ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save(); if (e.key === 'Escape') { stop(); renderPanel(); } });
      card.append(ta, h('div', { class: 'row-btns' }, h('button', { class: 'btn primary small', type: 'button', onclick: save }, t('common.save')), h('button', { class: 'btn ghost small', type: 'button', onclick: () => { stop(); renderPanel(); } }, t('common.cancel'))));
      setTimeout(() => ta.focus(), 0);
    } else {
      if (it.kind === 'edit') card.append(h('div', { class: 'note', style: { margin: '0 0 4px' } }, t('req.newText')));
      if (it.kind === 'undo') card.append(h('div', { class: 'text' }, it.change && it.change.kind === 'added' ? t('req.removeAdded') : t('req.restore', { text: strip(it.text) })));
      else card.append(h('div', { class: 'text' }, it.text));
      if (editable) {
        const btns = h('div', { class: 'row-btns' });
        if (it.kind !== 'undo') btns.append(h('button', { class: 'btn small', type: 'button', onclick: () => { ui.editing = it.id; renderPanel(); } }, t('req.edit')));
        btns.append(h('button', { class: 'btn small danger', type: 'button', onclick: async () => { try { await api('DELETE', `/api/items/${encodeURIComponent(it.id)}`); await refreshFeedback(); toast(t('toast.removed')); } catch (e) { toast(e.message); } } }, t('req.delete')));
        card.append(btns);
      }
    }
    if (it.reply) card.append(h('div', { class: 'reply' }, h('b', {}, t('req.reply')), it.reply.text));
    return card;
  }

  function panelRequests(body) {
    const f = fb();
    body.append(h('p', { class: 'note' }, t('req.note')));
    if (!f.items.length) body.append(h('div', { class: 'empty' }, f.state === 'approved' ? t('req.emptyApproved') : t('req.empty')));
    else body.append(h('ul', { class: 'cards' }, f.items.map((it) => itemCard(it, isOpen()))));
    const prev = (f.previous || []).filter((r) => (r.items || []).length).slice().reverse();
    for (const r of prev) {
      body.append(h('details', { class: 'prev' }, h('summary', {}, t('req.prevRound', { round: r.round, n: r.items.length })), h('ul', { class: 'cards', style: { marginTop: '8px' } }, r.items.map((it) => itemCard(it, false)))));
    }
  }

  function panelMatch(body) {
    body.append(h('p', { class: 'note' }, t('match.note')));
    body.append(h('ul', { class: 'cards' }, (S.match || []).map((r) => h('li', { class: 'card' },
      h('div', { class: 'meta' }, h('span', { class: 'tag' }, r.kind ? tOr(`match.kind.${r.kind}`, r.kind) : ''), r.strength ? h('span', {}, tOr(`match.strength.${r.strength}`, r.strength)) : null),
      h('div', {}, r.text || r.id), r.evidence.length ? h('ul', { class: 'plain-list', style: { marginTop: '6px' } }, r.evidence.map((e) => h('li', {}, `${e.ref}${e.bullet ? ` › ${e.bullet}` : ''}: `, h('span', { class: 'muted' }, e.why)))) : null))));
  }

  function panelInterview(body) {
    const iv = S.interview || {};
    const list = iv.interview_prep || iv.questions || iv.items || [];
    if (!Array.isArray(list) || !list.length) { body.append(h('pre', { style: { whiteSpace: 'pre-wrap' } }, JSON.stringify(iv, null, 2))); return; }
    body.append(h('ul', { class: 'cards' }, list.map((q) => h('li', { class: 'card' },
      h('div', { style: { fontWeight: '600' } }, String(q.requirement || q.question || '')), q.story ? h('div', { class: 'text', style: { marginTop: '6px' } }, String(q.story)) : null,
      Array.isArray(q.likely_questions) ? h('ul', { class: 'plain-list', style: { marginTop: '6px' } }, q.likely_questions.map((x) => h('li', {}, String(x)))) : null))));
  }

  // ------------------------------------------------------------ data + live updates
  function renderAll() { renderShell(); renderTop(); renderBanner(); renderDocTabs(); renderPages(); renderTabs(); renderPanel(); }

  async function refreshState() {
    S = await api('GET', '/api/state');
    renderAll();
  }
  async function refreshFeedback() {
    const f = await api('GET', '/api/feedback');
    const roundChanged = S && S.feedback && S.feedback.round !== f.round;
    if (roundChanged) return refreshState();
    S.feedback = f; S.round = f.round;
    renderTop(); renderBanner(); renderTabs();
    const hint = $('doc-hint'); if (hint) hint.textContent = hintText();
    if (ui.tab === 'requests' || ui.tab === 'changes') renderPanel();
    // Re-mark rows without rebuilding the pages (keeps an open popover and its draft).
    const d = docs()[ui.doc];
    if (d && !d.blocked) for (const page of d.pages) for (const row of page.rows) {
      const el = document.querySelector(`#doc-area [data-row="${CSS.escape(row.id)}"]`);
      if (el) el.classList.toggle('has-item', itemsForRow(row, page).length > 0);
    }
  }

  function connect() {
    const es = new EventSource(`/events?t=${encodeURIComponent(TOKEN)}`);
    es.addEventListener('open', () => { ui.connected = true; renderTop(); });
    es.addEventListener('hello', (e) => {
      ui.connected = true;
      try { const d = JSON.parse(e.data); if (S && d.round !== fb().round) refreshState().catch(() => {}); } catch (_) { /* ignore */ }
      renderTop();
    });
    es.addEventListener('reload', async (e) => {
      let d = {};
      try { d = JSON.parse(e.data); } catch (_) { /* ignore */ }
      try { await refreshState(); toast(d.reason === 'round' ? t('toast.roundReady', { round: d.round }) : t('toast.newBuild')); } catch (err) { toast(t('toast.reloadFailed', { error: err.message })); }
    });
    es.addEventListener('feedback', () => { refreshFeedback().catch(() => {}); });
    es.addEventListener('error', () => { ui.connected = false; renderTop(); });
  }

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ui.pop) closePop(true); });

  if (LIVE) {
    renderAll();
    refreshState().catch((e) => { clear($('doc-area')).append(h('div', { class: 'blocked' }, h('h2', {}, t('doc.loadFailed')), h('p', {}, e.message))); });
    connect();
  } else renderAll();
})();
