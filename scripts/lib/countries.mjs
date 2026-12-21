// Country / region rule lookup from references/countries.yaml.
import path from 'node:path';
import { PLUGIN_ROOT, readYaml, yaml } from './util.mjs';

let cache = null;

export function loadCountries() {
  // DEFAULT_SCHEMA so the file can use YAML merge keys (<<); it is plugin-owned data.
  cache ??= readYaml(path.join(PLUGIN_ROOT, 'references', 'countries.yaml'), { schema: yaml.DEFAULT_SCHEMA });
  return cache;
}

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over ?? {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object'
      ? { ...base[k], ...v }
      : v;
  }
  return out;
}

/**
 * Resolve rules for a country code (ISO-3166 alpha-2, "UK" accepted) and optional region
 * code such as "CH-FR". Returns the merged rules plus {code, region, known}.
 */
export function rulesFor(country, region) {
  const all = loadCountries();
  let code = String(country || '').toUpperCase();
  if (all[code]?.alias) code = all[code].alias;
  const known = Boolean(all[code]);
  let rules = merge(all.default, all[code]);
  const reg = region ? String(region).toUpperCase() : null;
  if (reg && all[reg]) rules = merge(rules, all[reg]);
  delete rules.alias;
  return { ...rules, code: known ? code : 'default', region: reg && all[reg] ? reg : null, known };
}
