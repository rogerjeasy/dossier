// letter.json + profile → one-page cover letter in a regional style, typographically
// matching the resume (Roboto, same accent colour). Styles: dach-din5008 | ch | fr-formal | it-formal | anglo.
import fs from 'node:fs';
import path from 'node:path';
import { PLUGIN_ROOT, loc } from './util.mjs';
import { esc, rich, link } from './latex.mjs';
import { formatFullDate } from './dates.mjs';
import { rulesFor } from './countries.mjs';
import { label, consentText } from './i18n.mjs';

function addressLines(a, lang) {
  if (!a) return [];
  if (typeof a === 'string') return a.split(/,\s*/);
  return [a.street, [a.postal_code, a.city].filter(Boolean).join(' '), loc(a.country, lang)].filter(Boolean);
}

function recipientLines(r = {}) {
  return [r.company, r.department, r.contact, r.street, r.postal_city, r.country].filter(Boolean);
}

const lines = (arr) => arr.map(esc).join('\\\\\n');
const SEP = '\\quad\\textbar\\quad ';

export function renderLetter({ appDir, profile, letter, include = {}, email = null }) {
  const lang = letter.lang ?? 'en';
  const rules = rulesFor(letter.country, letter.region);
  const style = letter.style ?? rules.letter_style ?? 'anglo';
  const per = profile.personal ?? {};
  const dir = path.join(appDir, 'letter');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'fonts'), { recursive: true });
  for (const f of fs.readdirSync(path.join(PLUGIN_ROOT, 'templates', 'fonts'))) {
    if (f.startsWith('Roboto')) fs.copyFileSync(path.join(PLUGIN_ROOT, 'templates', 'fonts', f), path.join(dir, 'fonts', f));
  }

  const name = `${per.first_name} ${per.last_name}`;
  const fullDateStyle = style === 'anglo' && rules.full_date_format === 'long-us' ? 'long-us' : 'long';
  const dateText = formatFullDate(letter.date, fullDateStyle, lang);
  const place = letter.place ?? per.address?.city ?? '';
  // Same header choices as the resume (answers.json include): contact links and address mode.
  const inc = { phone: true, email: true, linkedin: false, github: false, address: 'full', ...include };
  const contact = [];
  if (inc.phone && per.phone) contact.push(esc(per.phone));
  // Same address as the resume header (chooseHeaderEmail), passed in by the CLI.
  const mail = email ?? per.email;
  if (inc.email && mail) contact.push(`\\href{mailto:${mail}}{${esc(mail)}}`);
  if (inc.linkedin && per.linkedin) contact.push(link(`https://www.linkedin.com/in/${per.linkedin}`));
  if (inc.github && per.github) contact.push(link(`https://github.com/${per.github}`));
  const senderAddr = letter.include_address === false || !inc.address ? []
    : inc.address === 'city' ? [[per.address?.city, loc(per.address?.country, lang)].filter(Boolean).join(', ')]
      : addressLines(per.address, lang);

  const head = String.raw`{\fontsize{20pt}{1em}\headerfont\bfseries\color{darktext} ${esc(per.first_name)} \color{text}${esc(per.last_name)}}\\[1mm]
{\fontsize{9pt}{1.25em}\selectfont\color{text}${[senderAddr.map(esc).join(', '), contact.join(SEP)].filter(Boolean).join('\\\\')}}\\[-1mm]
{\color{gray}\rule{\textwidth}{0.6pt}}`;

  const recipient = lines(recipientLines(letter.recipient));
  const subject = `\\textbf{${esc(letter.subject)}}`;
  const body = (letter.paragraphs ?? []).map(rich).join('\n\n');
  const salutation = esc(letter.salutation);
  const closing = esc(letter.closing);
  const signature = letter.signature !== false ? `\\\\[12mm]${esc(name)}` : `\\\\[2mm]${esc(name)}`;
  const enclosures = letter.enclosures?.length
    ? `\n\n\\vspace{4mm}{\\small ${esc(letter.enclosures_label ?? label('enclosures', lang))}: ${letter.enclosures.map(esc).join(', ')}}`
    : '';
  // Data-protection consent (customary in Italy): small, last, after enclosures.
  const consent = consentText(rules, letter.consent, lang);
  const consentTex = consent ? `\n\n\\vspace{3mm}{\\fontsize{7.5pt}{1.2em}\\selectfont\\color{gray}${esc(consent)}}` : '';

  let content;
  switch (style) {
    case 'dach-din5008':
      // DIN 5008-like: recipient block at window position (left), date flush right,
      // bold subject without the word "Betreff".
      content = String.raw`${head}
\vspace{12mm}
\begin{minipage}[t][32mm][t]{85mm}
${recipient}
\end{minipage}

\vspace{4mm}
\hfill ${esc(place ? `${place}, ${dateText}` : dateText)}

\vspace{6mm}
${subject}

\vspace{6mm}
${salutation}

${body}

\vspace{4mm}
${closing}${signature}${enclosures}`;
      break;
    case 'ch':
      // Swiss business letter: recipient block on the right (SN 010130 window right),
      // place and date left above the subject.
      content = String.raw`${head}
\vspace{12mm}
\hfill\begin{minipage}[t][32mm][t]{75mm}
${recipient}
\end{minipage}

\vspace{4mm}
${esc(place ? `${place}, ${dateText}` : dateText)}

\vspace{6mm}
${subject}

\vspace{6mm}
${salutation}

${body}

\vspace{4mm}
${closing}${signature}${enclosures}`;
      break;
    case 'fr-formal':
      content = String.raw`${head}
\vspace{10mm}
\hfill\begin{minipage}[t]{75mm}
${recipient}
\end{minipage}

\vspace{8mm}
\hfill ${esc(`${place ? `${place}, ` : ''}${lang === 'fr' ? 'le ' : ''}${dateText}`)}

\vspace{6mm}
\textbf{${esc(label('subject', lang))}\,:} ${esc(letter.subject)}

\vspace{6mm}
${salutation}

${body}

${closing}

\vspace{4mm}
\hfill\begin{minipage}[t]{60mm}\raggedleft\vspace*{${letter.signature !== false ? '10mm' : '2mm'}}${esc(name)}\end{minipage}${enclosures}`;
      break;
    case 'it-formal': {
      // Italian business letter: recipient block on the right ("Spett.le <Company>",
      // "Alla c.a. <contact>"), place and date on the right, bold "Oggetto:" line, closing,
      // signature on the right.
      const r = letter.recipient ?? {};
      const company = r.company && lang === 'it' && !/^spett/i.test(r.company) ? `Spett.le ${r.company}` : r.company;
      const contact = r.contact && lang === 'it' && !/^(alla|c\.a\.)/i.test(r.contact) ? `Alla c.a. ${r.contact}` : r.contact;
      content = String.raw`${head}
\vspace{10mm}
\hfill\begin{minipage}[t]{75mm}
${lines(recipientLines({ ...r, company, contact }))}
\end{minipage}

\vspace{8mm}
\hfill ${esc(place ? `${place}, ${dateText}` : dateText)}

\vspace{6mm}
\textbf{${esc(label('subject', lang))}: ${esc(letter.subject)}}

\vspace{6mm}
${salutation}

${body}

${closing}

\vspace{2mm}
\hfill\begin{minipage}[t]{60mm}\raggedleft\vspace*{${letter.signature !== false ? '10mm' : '2mm'}}${esc(name)}\end{minipage}${enclosures}`;
      break;
    }
    case 'anglo':
    default:
      content = String.raw`${head}
\vspace{8mm}
${esc(dateText)}

\vspace{5mm}
${recipient}

\vspace{6mm}
${subject}

\vspace{5mm}
${salutation}

${body}

\vspace{3mm}
${closing}${signature}${enclosures}`;
  }

  const paper = rules.paper === 'letter' ? 'letterpaper' : 'a4paper';
  const margins = style === 'dach-din5008' ? 'left=25mm,right=20mm,top=15mm,bottom=20mm' : 'left=22mm,right=20mm,top=15mm,bottom=20mm';
  const tex = String.raw`% Generated by dossier from letter.json. Edit letter.json and re-render.
\documentclass[11pt,${paper}]{article}
\usepackage[${margins}]{geometry}
\usepackage{fontspec}
\defaultfontfeatures{Ligatures={TeX,NoCommon}}
\setmainfont[Path=fonts/, UprightFont=*-Light, BoldFont=*-Medium, ItalicFont=*-LightItalic, BoldItalicFont=*-MediumItalic]{Roboto}
\newfontfamily\headerfont[Path=fonts/, UprightFont=*-Regular, BoldFont=*-Bold]{Roboto}
\usepackage{xcolor}
\definecolor{darktext}{HTML}{414141}
\definecolor{text}{HTML}{333333}
\definecolor{linkblue}{HTML}{2A5DB0}
\usepackage[hidelinks,unicode]{hyperref}
\hypersetup{colorlinks=true, urlcolor=linkblue, linkcolor=linkblue,
  pdftitle={${esc(name)} – ${esc(label('coverLetter', lang))}},
  pdfauthor={${esc(name)}}, pdflang={${lang}}}
% Uniform spacing after periods: abbreviations ("c.a.", "rif.", "Dr.") get no sentence gap.
\frenchspacing
\setlength{\parindent}{0pt}
\setlength{\parskip}{0.8\baselineskip}
\pagestyle{empty}
\linespread{1.08}
\begin{document}
\raggedright
${content}${consentTex}
\end{document}
`;
  const texPath = path.join(dir, 'letter.tex');
  fs.writeFileSync(texPath, tex);
  return { dir, texPath, style };
}
