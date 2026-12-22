// Interface language for the browser pages (preview, job board). The documents themselves
// have their own language; this is only the page around them.
//   preferences.yaml: ui_language: en | fr | de | it   (setup stores the language the user
//   writes in). Without it the page follows the browser's language. A switcher on each page
//   overrides both (remembered in the browser).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { workspaceDir } from '../util.mjs';
import { loadPreferences } from '../profile.mjs';

export const UI_LANGS = ['en', 'fr', 'de', 'it'];
export const UI_LANG_NAMES = { en: 'English', fr: 'Français', de: 'Deutsch', it: 'Italiano' };

const here = path.dirname(fileURLToPath(import.meta.url));
/** The client-side helper, inlined into each page before the page script. */
export const i18nScript = () => fs.readFileSync(path.join(here, 'i18n.js'), 'utf8');

export function normLang(v) {
  const l = String(v ?? '').trim().toLowerCase().slice(0, 2);
  return UI_LANGS.includes(l) ? l : null;
}

/** The user's interface language from preferences, or null (→ the browser decides). */
export function uiLanguage(ws = null) {
  try {
    const w = ws ?? workspaceDir();
    return normLang(loadPreferences(w).ui_language);
  } catch { return null; }
}

/**
 * What a page needs: the preferred language and every language's strings (small; the page
 * can switch without a reload). `strings` = {en: {...}, fr: {...}, ...}; English is complete,
 * the others may leave a key out (it falls back to English).
 */
export function i18nBoot(strings, lang = null) {
  return { lang: normLang(lang), langs: UI_LANGS, names: UI_LANG_NAMES, strings };
}

/** Server-side lookup for the few strings in the HTML shell (skip link, aria labels). */
export function tServer(strings, lang, key) {
  const l = normLang(lang) ?? 'en';
  return strings[l]?.[key] ?? strings.en?.[key] ?? key;
}
