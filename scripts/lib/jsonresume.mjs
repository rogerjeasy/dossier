// JSON Resume (https://jsonresume.org/schema, v1.0.0) export from the master profile, and
// import into the same raw-record shape `dossier import` produces, so profile-curator merges
// it like any other source (design §8.4). Only confirmed entries with use ≠ never are exported;
// date of birth, nationality, permit, marital status and photo are never exported.
import { loc, allVariants, today } from './util.mjs';
import { usable, textOf } from './profile.mjs';
import { loadCountries } from './countries.mjs';

const first = (v, lang) => allVariants(loc(v, lang))[0] ?? undefined;

function bulletTexts(entry, lang) {
  return (entry.bullets ?? []).map((b) => {
    const t = textOf(b);
    const list = allVariants(t[lang] ?? t.en ?? Object.values(t)[0]);
    const weak = new Set(b.weak?.[lang] ?? []);
    return list.find((_, i) => !weak.has(i)) ?? list[0];
  }).filter(Boolean).map((s) => String(s).replace(/\*\*/g, ''));
}

const date = (v) => (v && v !== 'present' && /^\d{4}(-\d{2})?(-\d{2})?$/.test(String(v)) ? String(v) : undefined);
const url = (e) => e.links?.[0]?.url;
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)));

function countryCode(country) {
  const names = [loc(country, 'en'), ...allVariants(country)].map((s) => String(s).toLowerCase());
  for (const [code, r] of Object.entries(loadCountries())) {
    if (/^[A-Z]{2}$/.test(code) && r?.name && names.includes(String(r.name).toLowerCase())) return code;
  }
  return undefined;
}

const homepageUrl = (h) => (h ? (/^https?:\/\//.test(h) ? h : `https://${h}`) : undefined);

/** Master profile → JSON Resume document. */
export function toJsonResume(profile, { lang = 'en', fullAddress = false, phone = true } = {}) {
  const per = profile.personal ?? {};
  const L = (v) => (v == null || v === '' ? undefined : String(loc(v, lang)));
  const live = (s) => (profile[s] ?? []).filter(usable);
  const loc_ = (e) => L(e.location);
  const profiles = [
    per.github && { network: 'GitHub', username: per.github, url: `https://github.com/${per.github}` },
    per.linkedin && { network: 'LinkedIn', username: per.linkedin, url: `https://www.linkedin.com/in/${per.linkedin}` },
  ].filter(Boolean);
  const work = [
    ...live('experience').map((e) => clean({
      name: L(e.org), position: first(e.titles, lang), location: loc_(e), url: url(e),
      startDate: date(e.start), endDate: date(e.end), highlights: bulletTexts(e, lang),
      ...(e.tech?.length ? { keywords: e.tech } : {}),
    })),
    ...['teaching', 'supervision'].flatMap((s) => live(s).map((e) => clean({
      name: L(e.org), position: L(e.title), location: loc_(e), url: url(e),
      startDate: date(e.start ?? e.date), endDate: date(e.end), summary: L(e.term),
      highlights: bulletTexts(e, lang), 'x-dossier-section': s,
    }))),
  ];
  const projects = [
    ...live('projects').map((e) => clean({
      name: L(e.name), description: L(e.tagline), highlights: bulletTexts(e, lang),
      keywords: e.tech, startDate: date(e.start), endDate: date(e.end), url: url(e),
    })),
    ...live('hackathons').map((e) => clean({
      name: L(e.project), description: [L(e.award), L(e.event)].filter(Boolean).join(', ') || undefined,
      highlights: bulletTexts(e, lang), keywords: e.tech, entity: L(e.event), type: 'hackathon',
      startDate: date(e.date ?? e.start), endDate: date(e.end ?? e.date), url: url(e),
    })),
    ...live('opensource').map((e) => clean({
      name: L(e.title), description: L(e.project), highlights: bulletTexts(e, lang),
      keywords: e.tech, type: 'open-source', startDate: date(e.date ?? e.start), url: url(e),
    })),
  ];
  const doc = {
    $schema: 'https://raw.githubusercontent.com/jsonresume/resume-schema/v1.0.0/schema.json',
    basics: clean({
      name: `${per.first_name ?? ''} ${per.last_name ?? ''}`.trim(),
      label: L(per.position), email: per.email, phone: phone ? per.phone : undefined, url: homepageUrl(per.homepage),
      location: per.address ? clean({
        address: fullAddress ? per.address.street : undefined, postalCode: fullAddress ? per.address.postal_code : undefined,
        city: L(per.address.city), region: L(per.address.region), countryCode: countryCode(per.address.country),
      }) : undefined,
      profiles,
    }),
    work,
    education: live('education').map((e) => clean({
      institution: L(e.institution), area: first(e.degree, lang), studyType: undefined, url: url(e),
      startDate: date(e.start), endDate: date(e.end), courses: bulletTexts(e, lang),
    })),
    awards: [
      ...live('awards').map((e) => clean({ title: L(e.title), awarder: L(e.org), date: date(e.date ?? e.start), summary: bulletTexts(e, lang)[0] })),
      ...live('hackathons').filter((e) => e.award).map((e) => clean({ title: L(e.award), awarder: L(e.event), date: date(e.date ?? e.start), summary: L(e.project) })),
    ],
    skills: (profile.skills?.categories ?? []).map((c) => clean({ name: loc(c.label, lang), keywords: (c.items ?? []).map((i) => String(loc(i, lang))) })),
    languages: (profile.languages ?? []).map((l) => clean({ language: loc(l.name, lang), fluency: [l.level, l.native ? loc(l.level_label, lang) || 'Native' : loc(l.level_label, lang)].filter(Boolean).join(' – ') || undefined })),
    projects,
    references: live('references').map((e) => clean({ name: L(e.name), reference: [L(e.role), L(e.institution)].filter(Boolean).join(', ') || undefined })),
    meta: { version: 'v1.0.0', lastModified: new Date().toISOString(), 'x-dossier': { lang, generated: today(), note: 'Confirmed entries only; personal data (DOB, nationality, permit, photo) omitted.' } },
  };
  return doc;
}

const range = (s, e) => [s, e ?? (s ? 'Present' : null)].filter(Boolean).join(' – ');

/**
 * JSON Resume document → `dossier import`-compatible raw data:
 * `{imported_at, folders:[{folder, path, source:'jsonresume', header, inputs:[], records:[...]}]}`.
 * Records use the Awesome-CV import shape (kind entry|skill|paragraph, section, position,
 * title, location, date, items[{text}], links) plus `start`/`end`/`tech` when known.
 */
export function fromJsonResume(doc, { file = 'resume.json' } = {}) {
  if (!doc || typeof doc !== 'object' || (!doc.basics && !doc.work && !doc.education)) throw new Error('not a JSON Resume document (no basics/work/education)');
  const b = doc.basics ?? {};
  const v = (value) => (value ? [{ value: String(value), commented: false }] : undefined);
  const prof = (net) => (b.profiles ?? []).find((p) => String(p.network ?? '').toLowerCase() === net);
  const handle = (p, re) => p?.username || (p?.url?.match(re)?.[1]) || null;
  const header = clean({
    name: v(b.name), position: v(b.label), email: v(b.email), mobile: v(b.phone), homepage: v(b.url),
    github: v(handle(prof('github'), /github\.com\/([^/?#]+)/i)),
    linkedin: v(handle(prof('linkedin'), /linkedin\.com\/in\/([^/?#]+)/i)),
    address: v([b.location?.address, [b.location?.postalCode, b.location?.city].filter(Boolean).join(' '), b.location?.region, b.location?.countryCode].filter(Boolean).join(', ')),
  });
  const records = [];
  const base = (ptr) => ({ file: `${file}#/${ptr}`, file_in_main: 'active', commented: false });
  const items = (list) => (list ?? []).filter(Boolean).map((t) => ({ text: String(t), commented: false }));
  const links = (u) => (u ? [{ url: u, text: u }] : undefined);
  if (b.summary) records.push({ ...base('basics/summary'), kind: 'paragraph', section: 'Summary', text: String(b.summary) });

  (doc.work ?? []).forEach((w, i) => records.push(clean({
    ...base(`work/${i}`), kind: 'entry',
    section: w['x-dossier-section'] === 'teaching' ? 'Teaching' : w['x-dossier-section'] === 'supervision' ? 'Supervision' : 'Experience',
    position: w.position ?? '', title: w.name ?? '', location: w.location ?? '', date: range(w.startDate, w.endDate),
    start: w.startDate, end: w.endDate ?? (w.startDate ? 'present' : undefined),
    items: items([...(w.summary ? [w.summary] : []), ...(w.highlights ?? [])]), tech: w.keywords, links: links(w.url),
  })));
  (doc.volunteer ?? []).forEach((w, i) => records.push(clean({
    ...base(`volunteer/${i}`), kind: 'entry', section: 'Volunteering', position: w.position ?? '', title: w.organization ?? '',
    location: '', date: range(w.startDate, w.endDate), start: w.startDate, end: w.endDate,
    items: items([...(w.summary ? [w.summary] : []), ...(w.highlights ?? [])]), links: links(w.url),
  })));
  (doc.education ?? []).forEach((e, i) => records.push(clean({
    ...base(`education/${i}`), kind: 'entry', section: 'Education',
    position: [e.studyType, e.area].filter(Boolean).join(' in ') || e.area || '', title: e.institution ?? '', location: '',
    date: range(e.startDate, e.endDate), start: e.startDate, end: e.endDate,
    items: items([...(e.score ? [`Grade: ${e.score}`] : []), ...(e.courses ?? [])]), links: links(e.url),
  })));
  (doc.projects ?? []).forEach((p, i) => records.push(clean({
    ...base(`projects/${i}`), kind: 'entry', section: p.type === 'hackathon' ? 'Hackathons' : p.type === 'open-source' ? 'Open Source' : 'Projects',
    position: p.name ?? '', title: p.description ?? p.entity ?? '', location: '', date: range(p.startDate, p.endDate),
    start: p.startDate, end: p.endDate, items: items(p.highlights), tech: p.keywords, links: links(p.url),
  })));
  (doc.awards ?? []).forEach((a, i) => records.push(clean({
    ...base(`awards/${i}`), kind: 'entry', section: 'Awards', position: a.title ?? '', title: a.awarder ?? '', location: '',
    date: a.date ?? '', start: a.date, items: items(a.summary ? [a.summary] : []),
  })));
  (doc.certificates ?? []).forEach((c, i) => records.push(clean({
    ...base(`certificates/${i}`), kind: 'entry', section: 'Certificates', position: c.name ?? '', title: c.issuer ?? '', location: '',
    date: c.date ?? '', start: c.date, items: [], links: links(c.url),
  })));
  (doc.publications ?? []).forEach((p, i) => records.push(clean({
    ...base(`publications/${i}`), kind: 'entry', section: 'Publications', position: p.name ?? '', title: p.publisher ?? '', location: '',
    date: p.releaseDate ?? '', start: p.releaseDate, items: items(p.summary ? [p.summary] : []), links: links(p.url),
  })));
  (doc.skills ?? []).forEach((s, i) => records.push({ ...base(`skills/${i}`), kind: 'skill', section: 'Skills', label: s.name ?? '', items: (s.keywords ?? []).map(String) }));
  if (doc.languages?.length) {
    records.push({ ...base('languages'), kind: 'skill', section: 'Languages', label: 'Languages',
      items: doc.languages.map((l) => [l.language, l.fluency ? `(${l.fluency})` : ''].filter(Boolean).join(' ')) });
  }
  (doc.references ?? []).forEach((r, i) => records.push(clean({
    ...base(`references/${i}`), kind: 'entry', section: 'References', position: r.name ?? '', title: '', location: '', date: '',
    items: items(r.reference ? [r.reference] : []),
  })));
  return { imported_at: today(), folders: [{ folder: `jsonresume:${file.split('/').pop()}`, path: file, source: 'jsonresume', header, inputs: [], paper: 'a4', records }] };
}
