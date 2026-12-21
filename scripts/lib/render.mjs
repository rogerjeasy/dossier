// selection.json + profile + country rules → a self-contained Awesome-CV LaTeX folder.
// Agents never write LaTeX: they choose content (selection.json); this file owns layout.
import fs from 'node:fs';
import path from 'node:path';
import { PLUGIN_ROOT, loc, variants, readJsonIf } from './util.mjs';
import { esc, rich, link } from './latex.mjs';
import { formatRange, formatYm, formatFullDate } from './dates.mjs';
import { indexProfile, titleWithTeam, hackathonsAs, opensourceAs, loadPreferences, chooseHeaderEmail, preference } from './profile.mjs';
import { rulesFor } from './countries.mjs';
import { sectionTitle, label, consentText } from './i18n.mjs';

const SEP = '\\quad\\textbar\\quad ';

const SKILLS_ENV = String.raw`% Skills table whose two columns always sum to \textwidth (the user's override:
% the stock class can overflow and silently drop characters on wrapped rows).
\renewenvironment{cvskills}{%
  \vspace{\acvSectionContentTopSkip}
  \vspace{-2.0mm}
  \begin{center}
    \setlength\tabcolsep{0pt}
    \setlength{\extrarowheight}{0pt}
    \begin{tabular*}{\textwidth}{@{} R{5.35cm} @{\hspace{1.2ex}} L{\textwidth-5.35cm-1.2ex} @{}}
}{%
    \end{tabular*}
  \end{center}
}
\renewcommand*{\cvskill}[2]{%
  \skilltypestyle{#1} & \skillsetstyle{#2} \\
}`;

/** Copy the template assets (class + fonts) into dir. */
export function copyTemplateAssets(dir) {
  const tpl = path.join(PLUGIN_ROOT, 'templates');
  fs.mkdirSync(path.join(dir, 'fonts'), { recursive: true });
  fs.copyFileSync(path.join(tpl, 'resume', 'awesome-cv.cls'), path.join(dir, 'awesome-cv.cls'));
  for (const f of fs.readdirSync(path.join(tpl, 'fonts'))) {
    fs.copyFileSync(path.join(tpl, 'fonts', f), path.join(dir, 'fonts', f));
  }
}

/** The printed date of an entry (also used by the checker to find it in the extracted text). */
export function entryDate(entry, rules, lang) {
  if (entry.start || entry.end) return formatRange(entry.start, entry.end, rules.date_format, lang);
  if (entry.date) {
    // Free-text dates such as "Spring 2023" are allowed for teaching terms.
    try { return formatYm(entry.date, rules.date_format, lang); } catch { return loc(entry.date, lang); }
  }
  if (entry.term) return loc(entry.term, lang);
  return '';
}

function bulletsTex(bullets) {
  if (!bullets?.length) return '';
  const items = bullets.map((b) => `        \\item ${rich(b.text)}`).join('\n');
  return `\n      \\begin{cvitems}\n${items}\n      \\end{cvitems}\n    `;
}

function firstLink(entry) {
  const l = (entry.links ?? [])[0];
  return l ? (typeof l === 'string' ? l : l.url) : null;
}

/**
 * What one selected entry prints, as plain text, line by line:
 *   title ........ date        (line 1 — the date ALWAYS shares the line with the entry's name)
 *   subtitle ..... location    (organisation / institution / tagline / award — event)
 *   tech           (projects)
 *   url            (printed link)
 *   bullets
 * The renderer escapes these; the checker looks for them in every extractor's output.
 */
export function entryParts(section, sel, entry, rules, lang) {
  const parts = {
    section, title: '', date: entryDate(entry, rules, lang), subtitle: '',
    location: loc(entry.location, lang) || '', tech: null,
    // Printed links only where they are the evidence (repo, demo, Devpost), as before.
    url: !sel.compact && ['projects', 'hackathons', 'opensource'].includes(section) ? firstLink(entry) : null,
    bullets: sel.compact ? [] : (sel.bullets ?? []),
  };
  const chosenTitle = (fallback) => sel.title ?? variants(fallback, lang)[0] ?? '';
  switch (section) {
    case 'experience':
      parts.title = titleWithTeam(chosenTitle(entry.titles ?? entry.title), loc(entry.team, lang));
      parts.team = loc(entry.team, lang) || null;
      parts.subtitle = loc(entry.org, lang);
      break;
    case 'education':
      parts.title = chosenTitle(entry.degree);
      parts.subtitle = loc(entry.institution, lang);
      break;
    case 'projects': {
      parts.title = loc(entry.name, lang);
      parts.subtitle = sel.tagline ?? loc(entry.tagline, lang) ?? '';
      const tech = sel.tech ?? entry.tech ?? [];
      if (tech.length && !sel.compact) parts.tech = { label: label('tech', lang), items: tech };
      break;
    }
    case 'hackathons': {
      parts.title = loc(entry.project ?? entry.name, lang);
      // Award first (the distinctive signal), then event and location/scale on the same line.
      const event = [loc(entry.event, lang), loc(entry.location, lang)].filter(Boolean).join(' | ');
      parts.subtitle = [loc(entry.award, lang), event].filter(Boolean).join(' — ');
      parts.location = '';
      break;
    }
    case 'opensource':
      parts.title = loc(entry.title, lang);
      parts.subtitle = loc(entry.project, lang);
      break;
    case 'awards':
    case 'teaching':
    case 'supervision':
      parts.title = sel.title ?? loc(entry.title, lang);
      parts.subtitle = loc(entry.org, lang);
      break;
    case 'references': {
      parts.title = loc(entry.name, lang);
      parts.date = '';
      parts.location = '';
      parts.url = null;
      const lines = [];
      if (entry.role) lines.push({ text: `${loc(entry.role, lang)}${entry.institution ? `, ${loc(entry.institution, lang)}` : ''}` });
      const contact = [entry.email, entry.phone].filter(Boolean).join(' | ');
      if (contact) lines.push({ text: contact });
      parts.bullets = lines;
      break;
    }
    default:
      throw new Error(`Unknown section "${section}"`);
  }
  for (const k of ['title', 'subtitle', 'location', 'date']) parts[k] = String(parts[k] ?? '').trim();
  return parts;
}

/** Map one selected entry to \dossierentry (date on the title line in every section). */
/**
 * Escape and keep the last two words of a wrapping line together ("9,733~participants"), so
 * a subtitle never ends with one word alone on its last line. `~` is a non-breaking space in
 * TeX: no extra character reaches the PDF text, extractors still read a normal space.
 */
export function noWidow(text) {
  const e = esc(text);
  const i = e.lastIndexOf(' ');
  if (i < 0 || e.length - i > 16 || !/\S/.test(e.slice(0, i))) return e;
  return `${e.slice(0, i)}~${e.slice(i + 1)}`;
}

function entryTex(section, sel, entry, rules, lang) {
  const p = entryParts(section, sel, entry, rules, lang);
  const extra = [];
  if (p.tech) extra.push(`\\textbf{${esc(p.tech.label)}:} ${p.tech.items.map(esc).join(' \\textbar{} ')}`);
  // The printed URL on its own small line: ATS parsers read visible text, not link targets.
  if (p.url) extra.push(`{\\fontsize{9pt}{1em}\\selectfont ${link(p.url)}}`);
  return [
    '  \\dossierentry',
    `    {${esc(p.title)}}`,
    `    {${esc(p.date)}}`,
    `    {${noWidow(p.subtitle)}}`,
    `    {${esc(p.location)}}`,
    `    {${extra.map((x) => `\\entrypositionstyle{${x}}`).join('\\par ')}}`,
    `    {${bulletsTex(p.bullets)}}%`,
    '',
  ].join('\n');
}

/**
 * preferences.yaml `hackathons_as`: section (default) keeps a "Hackathons" section; projects /
 * experience move its entries into that section (appended; created in place if absent). Entries
 * keep their hackathon layout (award — event line). Pure: returns a new selection.
 */
export function applyHackathonsAs(selection, mode) {
  return moveSectionInto(selection, 'hackathons', mode);
}

/** Same move for the open-source section (`opensource_as`). */
export function applyOpensourceAs(selection, mode) {
  return moveSectionInto(selection, 'opensource', mode);
}

/** What is printed: the writers' selection after hackathons_as and opensource_as. */
export function printedSelection(selection, prefs) {
  return applyOpensourceAs(applyHackathonsAs(selection, hackathonsMode(selection, prefs)), opensourceMode(selection, prefs));
}

function moveSectionInto(selection, fromKey, mode) {
  if (!selection || !mode || mode === 'section') return selection;
  const secs = selection.sections ?? [];
  const hi = secs.findIndex((s) => s.key === fromKey);
  if (hi < 0) return selection;
  const hack = secs[hi];
  const out = secs.map((s) => ({ ...s }));
  const ti = out.findIndex((s) => s.key === mode);
  if (ti >= 0) {
    out[ti].entries = [...(out[ti].entries ?? []), ...(hack.entries ?? [])];
    out.splice(hi, 1);
  } else {
    out[hi] = { ...hack, key: mode, title: null };
  }
  return { ...selection, sections: out };
}

/** The hackathons_as mode in force for this selection (selection override > preferences). */
export function hackathonsMode(selection, prefs) {
  return hackathonsAs(prefs, selection?.country, selection?.hackathons_as ?? selection?.layout?.hackathons_as);
}

/** The opensource_as mode in force for this selection (selection override > preferences). */
export function opensourceMode(selection, prefs) {
  return opensourceAs(prefs, selection?.country, selection?.opensource_as ?? selection?.layout?.opensource_as);
}

const CEFR_WORDS = {
  en: { C2: 'Proficient', C1: 'Advanced', B2: 'Upper intermediate', B1: 'Intermediate', A2: 'Elementary', A1: 'Beginner' },
  fr: { C2: 'Maîtrise', C1: 'Avancé', B2: 'Intermédiaire avancé', B1: 'Intermédiaire', A2: 'Élémentaire', A1: 'Débutant' },
  de: { C2: 'Verhandlungssicher', C1: 'Fliessend', B2: 'Gut', B1: 'Mittel', A2: 'Grundkenntnisse', A1: 'Anfänger' },
};

function cefrWord(level, lang) {
  if (!level) return '';
  return (CEFR_WORDS[lang] ?? CEFR_WORDS.en)[level] ?? level;
}

function languagesRow(profile, rules, lang) {
  const parts = (profile.languages ?? []).map((l) => {
    const name = loc(l.name, lang);
    const level = rules.cefr_levels && l.level ? l.level : loc(l.level_label, lang) || cefrWord(l.level, lang);
    return level ? `${name} (${level})` : name;
  });
  return parts.length ? { label: label('languages', lang), items: parts } : null;
}

function skillsTex(sec, profile, rules, lang) {
  const rows = [...(sec.rows ?? [])];
  if (sec.languages) {
    const lr = languagesRow(profile, rules, lang);
    if (lr) rows.push(lr);
  }
  const body = rows
    .map((r) => `  \\cvskill\n    {${esc(r.label)}}\n    {${r.items.map(esc).join(', ')}}`)
    .join('\n');
  return `\\begin{cvskills}\n${body}\n\\end{cvskills}\n`;
}

/** Header personal-details line according to the include flags. */
export function personalLine(personal, include, lang, rules) {
  const parts = [];
  if (include.permit && personal.permit) parts.push(`${label('permit', lang)}: ${loc(personal.permit, lang)}`);
  if (include.work_authorization && personal.work_authorization) parts.push(loc(personal.work_authorization, lang));
  if (include.nationality && personal.nationality) parts.push(`${label('nationality', lang)}: ${loc(personal.nationality, lang)}`);
  if (include.date_of_birth && personal.date_of_birth) {
    parts.push(`${label('born', lang)}: ${formatFullDate(personal.date_of_birth, rules.full_date_format === 'long' ? 'DD.MM.YYYY' : rules.full_date_format, lang)}`);
  }
  if (include.marital_status && personal.marital_status) parts.push(`${label('marital', lang)}: ${loc(personal.marital_status, lang)}`);
  return parts;
}

function addressText(personal, mode, lang) {
  const a = personal.address;
  if (!a || !mode) return '';
  if (typeof a === 'string') return mode === 'full' ? a : '';
  // Region (canton/county) only when it adds something: "Thalwil, Zurich, Switzerland".
  const region = a.region ? loc(a.region, lang) : '';
  const city = [a.city, region && region !== a.city ? region : '', loc(a.country, lang)].filter(Boolean).join(', ');
  if (mode === 'city') return city;
  return [a.street, [a.postal_code, a.city].filter(Boolean).join(' '), loc(a.country, lang)].filter(Boolean).join(', ');
}

/**
 * Render the CV folder. Returns {dir, texPath, photo}.
 * opts: {appDir, workspace, profile, selection, job}
 */
export function renderCv({ appDir, workspace, profile, selection: selIn, job, prefs: prefsIn }) {
  const prefs = prefsIn ?? loadPreferences(workspace);
  const selection = printedSelection(selIn, prefs);
  const lang = selection.lang ?? 'en';
  const rules = rulesFor(selection.country, selection.region);
  // Data-protection consent line (customary on Italian CVs): rule-driven, selection.consent overrides.
  const cvConsent = consentText(rules, selection.consent, lang);
  const idx = indexProfile(profile);
  const dir = path.join(appDir, 'cv');
  fs.rmSync(dir, { recursive: true, force: true });
  copyTemplateAssets(dir);

  const per = profile.personal ?? {};
  const include = { phone: true, email: true, github: true, linkedin: true, homepage: false, ...(selection.header?.include ?? {}) };
  const paper = selection.paper ?? rules.paper ?? 'a4';

  // Photo
  let photoLine = '';
  if (include.photo && per.photo) {
    const src = path.join(workspace, 'profile', per.photo);
    if (!fs.existsSync(src)) throw new Error(`Photo not found: ${src}`);
    const dest = 'photo' + path.extname(per.photo).toLowerCase();
    fs.copyFileSync(src, path.join(dir, dest));
    photoLine = `\\photo[rectangle,edge,right]{${dest}}`;
  }

  // Contact line: links show the URL itself. Icons are opt-in (selection.header.icons) and
  // wrapped in an empty ActualText span, so PDF text extraction (ATS) never sees the glyphs.
  const icon = (cmd) => (selection.header?.icons ? `\\BeginAccSupp{method=escape,ActualText={}}${cmd}\\EndAccSupp{}\\,` : '');
  const contact = [];
  if (include.phone && per.phone) contact.push(icon('\\faPhone') + esc(per.phone));
  const email = chooseHeaderEmail(profile, { job, prefs: { email_choice: preference(prefs, 'email_choice', selection.country) } });
  if (include.email && email.email) contact.push(icon('\\faEnvelope') + `\\href{mailto:${email.email}}{${esc(email.email)}}`);
  if (include.linkedin && per.linkedin) contact.push(icon('\\faLinkedin') + link(`https://www.linkedin.com/in/${per.linkedin}`));
  if (include.github && per.github) contact.push(icon('\\faGithub') + link(`https://github.com/${per.github}`));
  if (include.homepage && per.homepage) contact.push(link(per.homepage.startsWith('http') ? per.homepage : `https://${per.homepage}`));
  const personalParts = personalLine(per, include, lang, rules).map(esc);
  const extra = [contact.join(SEP), personalParts.join(SEP)].filter(Boolean).join(' \\\\[0.6mm] ');

  // include.address: "full" | "city" | false; default comes from the country rule.
  const addressMode = include.address !== undefined
    ? include.address
    : (rules.personal.address === 'omit' ? false : rules.personal.address);
  const address = addressText(per, addressMode, lang);
  const headline = selection.header?.headline;
  // layout.tighten: 0 (default) | 1 smaller section skips | 2 also a smaller bottom margin.
  const tighten = Number(selection.layout?.tighten ?? 0);
  // Space after each entry (the visible gap is this minus the 2 mm the next entry pulls up).
  // layout.entry_gap (mm, 2.5–5) overrides; tighten 2 alone does not remove the gap.
  const gapIn = Number(selection.layout?.entry_gap);
  const entryGap = Number.isFinite(gapIn) && gapIn >= 2.5 && gapIn <= 5 ? gapIn : 3.5;
  const fullName = `${per.first_name} ${per.last_name}`;
  const paperSize = paper === 'letter' ? { w: 612, h: 792 } : { w: 595, h: 842 };
  const role = job?.role ?? headline ?? '';

  const sectionsTex = [];
  if (selection.summary) {
    sectionsTex.push(`\\cvsection{${esc(sectionTitle('summary', lang))}}\n\n\\begin{cvparagraph}\n${rich(selection.summary)}\n\\end{cvparagraph}\n`);
  }
  for (const sec of selection.sections ?? []) {
    const title = esc(sec.title ?? sectionTitle(sec.key, lang));
    let body = '';
    if (sec.key === 'skills') body = skillsTex(sec, profile, rules, lang);
    else {
      for (const sel of sec.entries ?? []) {
        const hit = idx.get(sel.ref);
        if (!hit) throw new Error(`selection references unknown entry "${sel.ref}"`);
        body += entryTex(hit.section, sel, hit.entry, rules, lang);
      }
      if (body) body = `\\begin{cventries}\n${body}\\end{cventries}\n`;
    }
    if (body.trim()) sectionsTex.push(`${sec.break_before ? '\\clearpage\n' : ''}\\cvsection{${title}}\n\n${body}`);
  }

  const meta = {
    pdftitle: `${fullName} – ${lang === 'de' ? 'Lebenslauf' : 'CV'}${role ? ` – ${role}` : ''}`,
    pdfauthor: fullName,
    pdfsubject: role ? `${role}${job?.company ? ` at ${job.company}` : ''}` : 'Curriculum Vitae',
  };

  const tex = String.raw`%!TEX TS-program = xelatex
%!TEX encoding = UTF-8 Unicode
% Generated by dossier. Edit selection.json and re-render instead of editing this file.
% Template: Awesome-CV (posquit0, CC BY-SA 4.0), patched copy vendored by dossier.
\documentclass[11pt, ${paper === 'letter' ? 'letterpaper' : 'a4paper'}]{awesome-cv}
\usepackage{xcolor}
\usepackage{hyperref}
\usepackage{accsupp}
\definecolor{linkblue}{HTML}{2A5DB0}
\hypersetup{
  colorlinks=true, urlcolor=linkblue, linkcolor=linkblue, citecolor=linkblue,
  pdftitle={${esc(meta.pdftitle)}},
  pdfauthor={${esc(meta.pdfauthor)}},
  pdfsubject={${esc(meta.pdfsubject)}},
  pdflang={${lang}}
}
\geometry{left=1.4cm, top=${photoLine ? '.8cm' : '.5cm'}, right=1.4cm, bottom=${tighten >= 2 ? '1.4cm' : '1.8cm'}, footskip=.5cm}
${tighten >= 1 ? '\\renewcommand{\\acvSectionTopSkip}{1.5mm}\n\\renewcommand{\\acvSectionContentTopSkip}{1.5mm}' : ''}
\renewcommand{\dossierentryskip}{${entryGap}mm}
\fontdir[fonts/]
% No hyphenation: a keyword split across lines ("evalua-tion") is invisible to ATS search.
\hyphenpenalty=10000
\exhyphenpenalty=10000
\emergencystretch=3em
\colorlet{awesome}{awesome-darknight}
\setbool{acvSectionColorHighlight}{true}
\renewcommand{\acvHeaderSocialSep}{\quad\textbar\quad}
\renewcommand{\acvHeaderAfterSocialSkip}{3mm}
\makeatletter
\patchcmd{\@sectioncolor}{\color}{\mdseries\color}{}{}
\makeatother
% Page footer "Name – page N" on multi-page CVs, placed for PDF text extractors that join pages
% without a newline (pdftotext -raw puts only \f there; naive pypdf joins put nothing): on pages
% 2+ it is drawn FIRST in the content stream (shipout background), on every other page LAST
% (foreground). Each page join then glues footer to footer, never an entry's last word to the
% next entry's title, and every entry title starts a line in every extractor.
\makeatletter
\providecommand\dossierlastpage{1}
\AtEndDocument{\immediate\write\@auxout{\gdef\string\dossierlastpage{\thepage}}}
\newcommand\dossierfooter{\put(${paperSize.w / 2},-${paperSize.h - 22}){\makebox[0pt][c]{\fontsize{8pt}{1em}\bodyfont\color{gray}${esc(fullName)} – ${esc(label('page', lang))} \thepage}}}
\AddToHook{shipout/background}{\ifnum\value{page}>1 \dossierfooter\fi}
\AddToHook{shipout/foreground}{\ifnum\value{page}=1 \ifnum\dossierlastpage>1 \dossierfooter\fi\fi}
\makeatother

${SKILLS_ENV}

${photoLine}
\name{${esc(per.first_name)}}{${esc(per.last_name)}}
${headline ? `\\position{${esc(headline)}}` : ''}
${address ? `\\address{${esc(address)}}` : ''}
${extra ? `\\extrainfo{${extra}}` : ''}

\begin{document}
\makecvheader[C]

${sectionsTex.join('\n')}
${cvConsent ? `\\par\\vspace{4mm}\\noindent{\\fontsize{7pt}{1.15em}\\bodyfont\\color{gray}${esc(cvConsent)}}` : ''}
\end{document}
`;
  const texPath = path.join(dir, 'resume.tex');
  fs.writeFileSync(texPath, tex.replace(/\n{3,}/g, '\n\n'));
  return { dir, texPath, photo: Boolean(photoLine), email: email.email, email_switched: email.switched, hackathons_as: hackathonsMode(selIn, prefs), opensource_as: opensourceMode(selIn, prefs) };
}

export function loadAppInputs(appDir) {
  return {
    selection: readJsonIf(path.join(appDir, 'selection.json')),
    answers: readJsonIf(path.join(appDir, 'answers.json')),
    job: readJsonIf(path.join(appDir, 'job.json')),
  };
}
