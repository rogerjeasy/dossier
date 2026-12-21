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

// ------------------------------------------------------------------ hidden text
// Postings sometimes carry text a reader never sees (display:none, 1px or white text, pushed
// off-screen) — often instructions aimed at AI tools. htmlToText keeps each hidden passage as
// one marked line so legit.mjs can remove it *and report it*; nothing is dropped silently.

export const HIDDEN_MARK = '⟦dossier-hidden';
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const HIDDEN_STYLE = [
  [/display\s*:\s*none/i, 'display:none'],
  [/visibility\s*:\s*hidden/i, 'visibility:hidden'],
  [/(?:^|[;\s])font-size\s*:\s*(?:0(?:\.\d+)?(?:px|pt|em|rem|%)?|[12](?:\.\d+)?px|[01](?:\.\d+)?pt)\s*(?:;|!|$)/i, 'tiny text'],
  [/(?:^|[;\s])opacity\s*:\s*0(?:\.0\d*)?\s*(?:;|!|$)/i, 'opacity:0'],
  [/(?:^|[;\s])color\s*:\s*(?:#fff(?:fff)?\b|white\b|transparent\b|rgba?\(\s*255\s*,\s*255\s*,\s*255\b)/i, 'white text'],
  [/(?:^|[;\s])(?:left|top|text-indent)\s*:\s*-\d{3,}/i, 'off-screen'],
  [/(?:^|[;\s])(?:height|width|max-height)\s*:\s*0(?:px)?\s*(?:;|$)[\s\S]*overflow\s*:\s*hidden|overflow\s*:\s*hidden[\s\S]*(?:^|[;\s])(?:height|width|max-height)\s*:\s*0(?:px)?\s*(?:;|$)/i, 'zero-size box'],
  [/clip\s*:\s*rect\(\s*0/i, 'clipped'],
];

function hiddenReason(tag) {
  if (/^<[a-z][\w-]*\s(?:[^>]*\s)?hidden(?:\s|=|\/?>)/i.test(tag)) return 'hidden attribute';
  const m = tag.match(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  if (!m) return null;
  const style = decodeEntities(m[1] ?? m[2] ?? '');
  for (const [re, reason] of HIDDEN_STYLE) {
    if (!re.test(style)) continue;
    // White text on a coloured background is visible.
    if (reason === 'white text' && /background(?:-color)?\s*:\s*(?!\s*(?:#fff(?:fff)?\b|white\b|transparent\b))/i.test(style)) continue;
    return reason;
  }
  return null;
}

// Elements whose end tag is optional. By the HTML parsing rules an open one is closed by a
// sibling start tag (<p>…<p>, <li>…<li>), unless a scope element opened inside it is still open
// (a nested <ul> for <li>), and by the end tag of an element opened before it (</div>).
const P_CLOSERS = 'address article aside blockquote details dialog div dl dd dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main menu nav ol p pre section table ul';
const IMPLIED = Object.fromEntries(Object.entries({
  p: [P_CLOSERS, 'button table object template'],
  li: ['li', 'ul ol menu'],
  dt: ['dt dd', 'dl'],
  dd: ['dt dd', 'dl'],
  td: ['td th tr tbody thead tfoot', 'table'],
  th: ['td th tr tbody thead tfoot', 'table'],
  tr: ['tr tbody thead tfoot', 'table'],
  option: ['option optgroup', 'select datalist'],
}).map(([k, [closers, scope]]) => [k, { closers: new Set(closers.split(' ')), scope: new Set(scope.split(' ')) }]));

// Hidden text is always removed, whatever its size (a size cap would let a planted
// instruction through by padding it). A region this large is labelled separately, so a person
// can check that the visible posting is still complete (a collapsed tab, an unclosed tag).
export const LARGE_HIDDEN_MARK = '⟦dossier-large-hidden';
const LARGE_HIDDEN_CHARS = 2000;
const LARGE_HIDDEN_SHARE = 0.3;
const LARGE_HIDDEN_MIN = 200; // a share alone never flags a short passage in a short posting

// Hidden text goes back into the HTML inside its marker paragraph, and that HTML is decoded
// again later: escape it so it decodes exactly once (else "&amp;#10;" would become a newline
// and split the rest off the marker line, keeping it in the posting).
const inert = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\s+/g, ' ');

const plainText = (html) => decodeEntities(String(html).replace(/<[^>]+>/g, ' ')).replace(/[⟦⟧]/g, '').replace(/\s+/g, ' ').trim();

/**
 * Remove elements a reader can't see. Returns the HTML with each hidden element replaced by a
 * marked paragraph (`⟦dossier-hidden:reason⟧ text`), the list of what was hidden, and `flagged`:
 * hidden regions over 2,000 characters or 30% of the document, marked
 * `⟦dossier-large-hidden:reason:chars⟧ text` instead — removed all the same, labelled apart.
 * Matching is by tag name, so an unclosed <p> inside a hidden <div> can't swallow the page, and
 * an unclosed hidden <p>/<li>/<td>/<option> ends where HTML would end it.
 */
export function stripHiddenHtml(html, { total = null } = {}) {
  const src = String(html ?? '');
  const docChars = total ?? plainText(src).length;
  const removed = [];
  const flagged = [];
  let out = '';
  let last = 0;
  let open = null; // { name, reason, buf, raw, inner: [names opened inside] }
  const flush = () => {
    const text = plainText(open.buf);
    if (text.length > LARGE_HIDDEN_CHARS || (text.length > LARGE_HIDDEN_MIN && text.length > LARGE_HIDDEN_SHARE * docChars)) {
      flagged.push({ reason: open.reason, chars: text.length, text: text.slice(0, 300) });
      removed.push({ reason: open.reason, text, large: true });
      out += `<p>${LARGE_HIDDEN_MARK}:${open.reason}:${text.length}⟧ ${inert(text)}</p>`;
    } else if (text) {
      removed.push({ reason: open.reason, text });
      out += `<p>${HIDDEN_MARK}:${open.reason}⟧ ${inert(text)}</p>`;
    }
    open = null;
  };
  for (const m of src.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g)) {
    const [tag, raw] = m;
    const name = raw.toLowerCase();
    const closing = tag[1] === '/';
    const selfClosing = VOID.has(name) || /\/>$/.test(tag);
    let before = src.slice(last, m.index);
    last = m.index + tag.length;
    if (open) {
      open.buf += `${before} `;
      open.raw += before;
      before = '';
      const rule = IMPLIED[open.name];
      if (!closing) {
        if (!(rule && rule.closers.has(name) && !open.inner.some((n) => rule.scope.has(n)))) {
          if (!selfClosing) open.inner.push(name);
          open.raw += tag;
          continue;
        }
        flush(); // implicitly closed; this start tag is processed below as visible HTML
      } else {
        const k = open.inner.lastIndexOf(name);
        if (k >= 0) { open.inner.length = k; open.raw += tag; continue; }
        if (name === open.name) { flush(); continue; }
        if (!rule) { open.raw += tag; continue; } // a stray end tag inside a hidden <div>
        flush(); // an ancestor's end tag closes the open <p>/<li>/…; it is kept below
      }
    }
    out += before;
    const reason = !closing && !selfClosing ? hiddenReason(tag) : null;
    if (reason) { open = { name, reason, buf: '', raw: '', inner: [] }; continue; }
    out += tag;
  }
  if (open) { open.buf += src.slice(last); open.raw += src.slice(last); flush(); } else out += src.slice(last);
  return { html: out, removed, flagged };
}

/** HTML (possibly entity-escaped, as Greenhouse sends it) → readable plain text with line breaks. */
export function htmlToText(html) {
  let s = String(html ?? '');
  if (/&lt;\/?[a-z]/i.test(s) && !/<[a-z]/i.test(s)) s = decodeEntities(s);
  s = s.replace(/<(script|style|noscript|template)[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
  if (/\sstyle\s*=|\shidden\b/i.test(s)) s = stripHiddenHtml(s).html;
  s = s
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
