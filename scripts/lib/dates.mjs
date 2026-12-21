// Date parsing and per-country / per-language formatting.

const MONTHS = {
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  fr: ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'],
  de: ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'],
  it: ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'],
  nl: ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'],
  es: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'],
};

const PRESENT = { en: 'Present', fr: "Aujourd'hui", de: 'heute', it: 'oggi', nl: 'heden', es: 'actualidad' };

/** Accepts "2025-11", "2025-11-03", "2025", "present"/"now". Returns {y, m} | 'present' | null. */
export function parseYm(v) {
  if (v == null || v === '') return null;
  const s = String(v).trim().toLowerCase();
  if (['present', 'now', 'current', 'ongoing'].includes(s)) return 'present';
  let m = s.match(/^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/);
  if (m) return { y: +m[1], m: +m[2] };
  m = s.match(/^(\d{4})$/);
  if (m) return { y: +m[1], m: null };
  throw new Error(`Unrecognised date "${v}" (use YYYY-MM, YYYY or present)`);
}

function pad(n) {
  return String(n).padStart(2, '0');
}

/**
 * Format one point in time.
 * fmt: "MM.YYYY" | "MM/YYYY" | "Mon YYYY" (month name, short for en-US style) | "Month YYYY"
 */
export function formatYm(v, fmt, lang = 'en') {
  const d = typeof v === 'object' && v !== null ? v : parseYm(v);
  if (d == null) return '';
  if (d === 'present') return PRESENT[lang] ?? PRESENT.en;
  if (d.m == null) return String(d.y);
  switch (fmt) {
    case 'MM.YYYY': return `${pad(d.m)}.${d.y}`;
    case 'MM/YYYY': return `${pad(d.m)}/${d.y}`;
    case 'Mon YYYY': {
      const name = (MONTHS[lang] ?? MONTHS.en)[d.m - 1];
      return `${lang === 'en' ? name.slice(0, 3) : name} ${d.y}`;
    }
    case 'Month YYYY': return `${(MONTHS[lang] ?? MONTHS.en)[d.m - 1]} ${d.y}`;
    default: return `${pad(d.m)}/${d.y}`;
  }
}

export function formatRange(start, end, fmt, lang = 'en') {
  const a = formatYm(start, fmt, lang);
  const b = formatYm(end, fmt, lang);
  if (a && b && a !== b) return `${a} – ${b}`; // U+2013: TeX ligatures are off (ATS)
  return a || b;
}

/** Full date for letters and date of birth. */
export function formatFullDate(iso, style, lang = 'en') {
  const [y, m, d] = String(iso).split('-').map(Number);
  const months = MONTHS[lang] ?? MONTHS.en;
  switch (style) {
    case 'DD.MM.YYYY': return `${pad(d)}.${pad(m)}.${y}`;
    case 'DD/MM/YYYY': return `${pad(d)}/${pad(m)}/${y}`;
    case 'MM/DD/YYYY': return `${pad(m)}/${pad(d)}/${y}`;
    case 'long-us': return `${months[m - 1]} ${d}, ${y}`;
    case 'long':
    default:
      if (lang === 'de') return `${d}. ${months[m - 1]} ${y}`;
      if (lang === 'fr' && d === 1) return `1er ${months[m - 1]} ${y}`;
      return `${d} ${months[m - 1]} ${y}`;
  }
}

/** Month index for interval arithmetic; 'present' → current month. */
export function monthIndex(v, { end = false } = {}) {
  const d = typeof v === 'object' && v !== null ? v : parseYm(v);
  if (d == null) return null;
  if (d === 'present') {
    const now = new Date();
    return now.getFullYear() * 12 + now.getMonth();
  }
  return d.y * 12 + ((d.m ?? (end ? 12 : 1)) - 1);
}
