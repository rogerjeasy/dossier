// Shared helpers: paths, config, YAML/JSON IO, localisation.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from '../vendor/js-yaml.mjs';

export const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function configPath() {
  const base = process.env.DOSSIER_CONFIG_DIR || path.join(os.homedir(), '.config', 'dossier');
  return path.join(base, 'config.json');
}

export function readConfig() {
  const p = configPath();
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {};
}

export function writeConfig(cfg) {
  const p = configPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(cfg, null, 2) + '\n');
}

/** Workspace dir: $DOSSIER_WORKSPACE, else config, else error. */
export function workspaceDir({ required = true } = {}) {
  const ws = process.env.DOSSIER_WORKSPACE || readConfig().workspace;
  if (!ws && required) {
    throw new UserError('No dossier workspace configured. Run the dossier setup skill first (or set DOSSIER_WORKSPACE).');
  }
  return ws ? path.resolve(expandHome(ws)) : null;
}

export function expandHome(p) {
  return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p;
}

export class UserError extends Error {}

export function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function readJsonIf(p, fallback = null) {
  return fs.existsSync(p) ? readJson(p) : fallback;
}

export function writeJson(p, data) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(data, null, 2) + '\n');
}

export function readYaml(p, { schema = yaml.CORE_SCHEMA } = {}) {
  // CORE_SCHEMA: no implicit timestamps (keeps "1996-10-04" a string) and no custom types.
  return yaml.load(fs.readFileSync(p, 'utf8'), { schema });
}

export function writeYaml(p, data) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, yaml.dump(data, { lineWidth: 100, noRefs: true, schema: yaml.CORE_SCHEMA }));
}

export { yaml };

/**
 * A localised value is either a plain string or {en: ..., fr: ..., de: ...}.
 * Falls back to English, then to the first available language.
 */
export function loc(value, lang) {
  if (value == null) return '';
  if (typeof value !== 'object' || Array.isArray(value)) return value;
  return value[lang] ?? value.en ?? Object.values(value)[0] ?? '';
}

/** Like loc() but tells whether the requested language was really present. */
export function hasLang(value, lang) {
  return value != null && (typeof value !== 'object' || Array.isArray(value) || value[lang] != null);
}

/** Bullet/title variants: string | string[] | {en: string|string[], fr: ...}. Returns string[]. */
export function variants(value, lang) {
  const v = loc(value, lang);
  if (v == null || v === '') return [];
  return Array.isArray(v) ? v : [v];
}

/** Every variant in every language, flattened. */
export function allVariants(value) {
  if (value == null) return [];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(allVariants);
  return Object.values(value).flatMap(allVariants);
}

export function slugify(s) {
  return String(s)
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'x';
}

export function today() {
  return new Date().toISOString().slice(0, 10);
}
