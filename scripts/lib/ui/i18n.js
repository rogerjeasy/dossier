// dossier page i18n (inlined before the page script; no dependencies).
//   const { t, lang, switcher } = dossierI18n(boot.i18n, { storageKey: 'dossier.lang' });
//   t('key')                       → the string in the current language (English fallback)
//   t('key', { n: 3, name: 'X' })  → "{n}" / "{name}" filled in; with `n`, a key_one /
//                                    key_other pair is used when present (plural forms)
//   switcher(h, onChange)          → a <select> of languages; remembers the choice
// eslint-disable-next-line no-unused-vars
function dossierI18n(cfg, opts) {
  'use strict';
  const storageKey = (opts && opts.storageKey) || 'dossier.lang';
  const c = cfg || {};
  const strings = c.strings || { en: {} };
  const langs = (c.langs || ['en']).filter((l) => strings[l]);
  const ok = (l) => (l && langs.includes(l) ? l : null);
  let stored = null;
  try { stored = localStorage.getItem(storageKey); } catch (e) { /* private mode */ }
  const nav = String((navigator.languages && navigator.languages[0]) || navigator.language || '').slice(0, 2).toLowerCase();
  let lang = ok(stored) || ok(c.lang) || ok(nav) || 'en';
  document.documentElement.lang = lang;

  function pick(key, n) {
    const tables = [strings[lang] || {}, strings.en || {}];
    for (const tb of tables) {
      if (n != null) {
        const k = `${key}_${n === 1 ? 'one' : 'other'}`;
        if (tb[k] != null) return tb[k];
      }
      if (tb[key] != null) return tb[key];
    }
    return key;
  }
  function t(key, vars) {
    const v = vars || {};
    const s = pick(key, typeof v.n === 'number' ? v.n : null);
    return String(s).replace(/\{(\w+)\}/g, (m, k) => (v[k] != null ? String(v[k]) : m));
  }
  function switcher(h, onChange) {
    const sel = h('select', { class: 'lang-switch', 'aria-label': t('ui.language'), title: t('ui.language'),
      onchange: (e) => {
        lang = ok(e.target.value) || 'en';
        document.documentElement.lang = lang;
        try { localStorage.setItem(storageKey, lang); } catch (err) { /* private mode */ }
        if (onChange) onChange(lang);
      } });
    for (const l of langs) {
      const o = h('option', { value: l }, (c.names && c.names[l]) || l.toUpperCase());
      if (l === lang) o.selected = true;
      sel.append(o);
    }
    return sel;
  }
  return { t, switcher, get lang() { return lang; } };
}
