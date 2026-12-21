// Small text helpers for careers-page data: HTML → plain text, country names → ISO codes.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', bull: '•', middot: '·', eacute: 'é', egrave: 'è', agrave: 'à', uuml: 'ü', ouml: 'ö', auml: 'ä', szlig: 'ß', ccedil: 'ç' };

export function decodeEntities(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** HTML (possibly entity-escaped, as Greenhouse sends it) → readable plain text with line breaks. */
export function htmlToText(html) {
  let s = String(html ?? '');
  if (/&lt;\/?[a-z]/i.test(s) && !/<[a-z]/i.test(s)) s = decodeEntities(s);
  s = s.replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/(p|div|section|ul|ol|h[1-6]|tr|table|blockquote)>/gi, '\n')
    .replace(/<(p|div|section|h[1-6]|tr|table|blockquote)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  s = decodeEntities(s).replace(/ /g, ' ');
  return s.split('\n').map((l) => l.replace(/[ \t\f\v]+/g, ' ').trim())
    .join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n• \n/g, '\n').trim();
}

// dossier uses UK (not GB) for the United Kingdom, like references/countries.yaml.
const COUNTRY_CODES = {
  'united states': 'US', 'united states of america': 'US', usa: 'US', us: 'US', 'u.s.': 'US', america: 'US',
  'united kingdom': 'UK', uk: 'UK', gb: 'UK', 'great britain': 'UK', england: 'UK', scotland: 'UK', wales: 'UK', 'northern ireland': 'UK',
  switzerland: 'CH', schweiz: 'CH', suisse: 'CH', svizzera: 'CH', ch: 'CH',
  germany: 'DE', deutschland: 'DE', de: 'DE', austria: 'AT', österreich: 'AT', at: 'AT',
  france: 'FR', fr: 'FR', belgium: 'BE', belgique: 'BE', belgië: 'BE', luxembourg: 'LU', netherlands: 'NL', 'the netherlands': 'NL', nederland: 'NL', holland: 'NL',
  ireland: 'IE', italy: 'IT', italia: 'IT', spain: 'ES', españa: 'ES', portugal: 'PT', poland: 'PL', polska: 'PL', 'czech republic': 'CZ', czechia: 'CZ',
  sweden: 'SE', denmark: 'DK', norway: 'NO', finland: 'FI', iceland: 'IS', estonia: 'EE', lithuania: 'LT', latvia: 'LV', hungary: 'HU', romania: 'RO', bulgaria: 'BG', greece: 'GR', croatia: 'HR', serbia: 'RS', ukraine: 'UA', turkey: 'TR', türkiye: 'TR',
  canada: 'CA', mexico: 'MX', brazil: 'BR', argentina: 'AR', chile: 'CL', colombia: 'CO',
  india: 'IN', japan: 'JP', china: 'CN', "people's republic of china": 'CN', 'hong kong': 'HK', 'hong kong sar': 'HK', singapore: 'SG', 'korea, republic of': 'KR', 'south korea': 'KR', korea: 'KR', taiwan: 'TW',
  australia: 'AU', 'new zealand': 'NZ', 'united arab emirates': 'AE', uae: 'AE', 'saudi arabia': 'SA', qatar: 'QA', israel: 'IL', egypt: 'EG',
  'south africa': 'ZA', nigeria: 'NG', kenya: 'KE', morocco: 'MA', philippines: 'PH', vietnam: 'VN', 'viet nam': 'VN', thailand: 'TH', malaysia: 'MY', indonesia: 'ID',
};

const US_STATES = new Set('AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'.split(' '));

/** "Switzerland" | "CH" | "gb" | "Zurich, Switzerland" → ISO-ish code (UK for Britain) or null. */
export function countryCode(value) {
  if (value == null) return null;
  const s = String(value).trim();
  if (!s) return null;
  const k = s.toLowerCase();
  if (COUNTRY_CODES[k]) return COUNTRY_CODES[k];
  if (/^[a-z]{2}$/i.test(s)) return s.toUpperCase() === 'GB' ? 'UK' : s.toUpperCase();
  if (/^[a-z]{3}$/i.test(s)) {
    const three = { USA: 'US', GBR: 'UK', CHE: 'CH', DEU: 'DE', FRA: 'FR', IND: 'IN', JPN: 'JP', CAN: 'CA', AUS: 'AU', NLD: 'NL', IRL: 'IE', POL: 'PL', SGP: 'SG', HKG: 'HK', ESP: 'ES', ITA: 'IT', AUT: 'AT', BEL: 'BE', SWE: 'SE' }[s.toUpperCase()];
    if (three) return three;
  }
  // Free text: try the last comma part, then any known country name inside it.
  const parts = s.split(/[,;/|–-]/).map((p) => p.trim()).filter(Boolean);
  for (const p of parts.reverse()) {
    const c = COUNTRY_CODES[p.toLowerCase()];
    if (c) return c;
    if (US_STATES.has(p) && parts.length > 1) return 'US';
  }
  for (const [name, code] of Object.entries(COUNTRY_CODES)) {
    if (name.length > 3 && new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(s)) return code;
  }
  if (/\bremote\b/i.test(s)) return null;
  return null;
}

/** Collapse whitespace and cap length (titles, departments). */
export function clean(s, max = 300) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}
