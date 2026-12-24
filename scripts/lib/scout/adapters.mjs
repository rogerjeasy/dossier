// Careers-page adapters: read every open role from the site's own public job API.
// Each adapter: { name, label, match(url) → params|null, list(params, ctx) → listing[],
// detail?(params, listing, ctx) → {text, apply_url?} }. ctx = { fetch }.
// A listing is normalised to:
//   { id, title, url, apply_url, location: {text, city, country}, department, seniority,
//     employment, posted_at, description (plain text, when the list call already has it) }
import { htmlToText, countryCode, clean } from './text.mjs';
import { politeFetch, BlockedError } from './http.mjs';

export { BlockedError };

export const MAX_LISTINGS = 3000;
const WORKDAY_GAP_MS = 1000; // Workday pages 20 roles at a time and rate-limits bursts: one request a second

async function getJson(ctx, url, { method = 'GET', body = null, headers = {}, gap = 0 } = {}) {
  const r = await politeFetch(ctx, url, {
    method,
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  }, { gap });
  return r.json();
}

async function getText(ctx, url) {
  const r = await politeFetch(ctx, url, { signal: AbortSignal.timeout(30000) });
  return r.text();
}

const loc = (text, city = null, country = null) => {
  const t = clean(text ?? [city, country].filter(Boolean).join(', '), 200);
  return { text: t, city: city ? clean(city, 80) : null, country: countryCode(country) ?? countryCode(t) };
};

const iso = (v) => {
  if (v == null || v === '') return null;
  const d = typeof v === 'number' ? new Date(v) : new Date(String(v));
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : null;
};

// ------------------------------------------------------------------ Goldman Sachs (higher.gs.com)

const GS_API = 'https://api-higher.gs.com/gateway/api/v1/graphql';
const GS_LIST = `query GetRoles($searchQueryInput: RoleSearchQueryInput!) {
  roleSearch(searchQueryInput: $searchQueryInput) { totalCount items {
    roleId corporateTitle jobTitle jobFunction division skills status
    locations { primary state country city } jobType { code description } externalSource { sourceId } } } }`;
const GS_DETAIL = `query GetRoleById($externalSourceId: String!, $externalSourceFetch: Boolean) {
  role(externalSourceId: $externalSourceId, externalSourceFetch: $externalSourceFetch) {
    roleId jobTitle corporateTitle descriptionHtml skillset applyActive status
    compensation { minSalary maxSalary currency }
    externalSource { externalApplicationUrl sourceId } } }`;

const gsHigher = {
  name: 'gs-higher',
  label: 'Goldman Sachs careers (higher.gs.com)',
  company: 'Goldman Sachs',
  match(url) {
    if (!/^higher\.gs\.com$/i.test(url.hostname)) return null;
    // Query string: search=…, sort=RELEVANCE|POSTED_DATE, filter categories as KEY=a|b.
    const q = url.searchParams;
    const filters = [];
    for (const [k, v] of q) {
      if (!/^[A-Z_]+$/.test(k) || !v) continue;
      filters.push({ filterCategoryType: k, filters: v.split('|').filter(Boolean).map((f) => ({ filter: f, subFilters: [] })) });
    }
    const campus = /\/campus/i.test(url.pathname);
    return { search: q.get('search') ?? '', sort: q.get('sort') === 'POSTED_DATE' ? 'POSTED_DATE' : 'RELEVANCE', filters, campus };
  },
  async list(p, ctx) {
    const items = [];
    const run = async (filters) => {
      items.length = 0;
      for (let page = 0; items.length < MAX_LISTINGS; page++) {
        const res = await getJson(ctx, GS_API, {
          method: 'POST', headers: { Origin: 'https://higher.gs.com' },
          body: { operationName: 'GetRoles', query: GS_LIST, variables: { searchQueryInput: {
            page: { pageSize: 200, pageNumber: page }, sort: { sortStrategy: p.sort, sortOrder: 'DESC' }, filters,
            experiences: p.campus ? ['CAMPUS'] : ['EARLY_CAREER', 'PROFESSIONAL'], searchTerm: p.search } } },
        });
        if (res.errors?.length) throw new Error(`GS API: ${res.errors[0].message}`);
        const batch = res.data?.roleSearch?.items ?? [];
        items.push(...batch);
        if (!batch.length || items.length >= (res.data?.roleSearch?.totalCount ?? 0)) break;
      }
    };
    try { await run(p.filters); } catch (e) {
      if (!p.filters.length) throw e;
      await run([]); // a filter the API did not accept: read everything, the ranking narrows it
    }
    return items.filter((r) => !r.status || r.status === 'POSTED').map((r) => {
      const l = (r.locations ?? []).find((x) => x.primary) ?? r.locations?.[0] ?? {};
      const sid = r.externalSource?.sourceId ?? String(r.roleId).split('_')[0];
      return {
        id: String(r.roleId),
        title: clean(r.jobTitle),
        url: `https://higher.gs.com/roles/${encodeURIComponent(sid)}`,
        apply_url: null,
        location: { ...loc([l.city, l.state, l.country].filter(Boolean).join(', '), l.city, l.country),
          others: (r.locations ?? []).filter((x) => x !== l).map((x) => clean([x.city, x.country].filter(Boolean).join(', '))) },
        department: clean([r.division, r.jobFunction].filter(Boolean).join(' · ')),
        seniority: r.corporateTitle ?? null,
        employment: r.jobType?.description ?? null,
        posted_at: null,
        skills: r.skills ?? [],
        source_id: sid,
      };
    });
  },
  async detail(p, item, ctx) {
    const res = await getJson(ctx, GS_API, {
      method: 'POST', headers: { Origin: 'https://higher.gs.com' },
      body: { operationName: 'GetRoleById', query: GS_DETAIL, variables: { externalSourceId: item.source_id, externalSourceFetch: false } },
    });
    const r = res.data?.role;
    if (!r) throw new Error(`GS API: no role ${item.source_id}${res.errors?.[0] ? ` (${res.errors[0].message})` : ''}`);
    const pay = r.compensation?.maxSalary ? `\n\nCompensation: ${r.compensation.minSalary}–${r.compensation.maxSalary} ${r.compensation.currency}` : '';
    return { text: htmlToText(r.descriptionHtml) + pay, apply_url: r.externalSource?.externalApplicationUrl ?? null, open: r.applyActive !== false };
  },
};

// ------------------------------------------------------------------ Greenhouse

const greenhouse = {
  name: 'greenhouse',
  label: 'Greenhouse job board',
  match(url) {
    const h = url.hostname.toLowerCase();
    if (h === 'boards-api.greenhouse.io') { const m = url.pathname.match(/\/v1\/boards\/([^/]+)/); return m ? { board: m[1] } : null; }
    if (!/(^|\.)greenhouse\.io$/.test(h)) return null;
    const forParam = url.searchParams.get('for');
    if (forParam) return { board: forParam };
    const seg = url.pathname.split('/').filter(Boolean)[0];
    return seg && seg !== 'embed' ? { board: seg } : null;
  },
  async list(p, ctx) {
    const res = await getJson(ctx, `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(p.board)}/jobs?content=true`);
    return (res.jobs ?? []).map((j) => ({
      id: String(j.id), title: clean(j.title), url: j.absolute_url, apply_url: j.absolute_url,
      location: loc(j.location?.name), department: clean((j.departments ?? []).map((d) => d.name).join(' · ')),
      seniority: null, employment: null, posted_at: iso(j.updated_at ?? j.first_published),
      description: j.content ? htmlToText(j.content) : null,
    }));
  },
};

// ------------------------------------------------------------------ Lever

const lever = {
  name: 'lever',
  label: 'Lever job board',
  match(url) {
    if (!/^jobs\.(eu\.)?lever\.co$/i.test(url.hostname)) return null;
    const seg = url.pathname.split('/').filter(Boolean)[0];
    return seg ? { company: seg, eu: /\.eu\./i.test(url.hostname) } : null;
  },
  async list(p, ctx) {
    const res = await getJson(ctx, `https://api.${p.eu ? 'eu.' : ''}lever.co/v0/postings/${encodeURIComponent(p.company)}?mode=json`);
    return (Array.isArray(res) ? res : []).map((j) => {
      const lists = (j.lists ?? []).map((l) => `${l.text}\n${htmlToText(l.content)}`).join('\n\n');
      return {
        id: String(j.id), title: clean(j.text), url: j.hostedUrl, apply_url: j.applyUrl ?? j.hostedUrl,
        location: loc(j.categories?.location ?? (j.categories?.allLocations ?? []).join(', '), null, j.country),
        department: clean([j.categories?.department, j.categories?.team].filter(Boolean).join(' · ')),
        seniority: null, employment: j.categories?.commitment ?? null, posted_at: iso(j.createdAt),
        description: [j.descriptionPlain, lists, j.additionalPlain].filter(Boolean).join('\n\n').trim() || null,
      };
    });
  },
};

// ------------------------------------------------------------------ Ashby

const ashby = {
  name: 'ashby',
  label: 'Ashby job board',
  match(url) {
    if (!/^jobs\.ashbyhq\.com$/i.test(url.hostname)) return null;
    const seg = url.pathname.split('/').filter(Boolean)[0];
    return seg ? { board: seg } : null;
  },
  async list(p, ctx) {
    const res = await getJson(ctx, `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(p.board)}?includeCompensation=true`);
    return (res.jobs ?? []).filter((j) => j.isListed !== false).map((j) => ({
      id: String(j.id), title: clean(j.title), url: j.jobUrl, apply_url: j.applyUrl ?? j.jobUrl,
      location: loc(j.location, j.address?.postalAddress?.addressLocality, j.address?.postalAddress?.addressCountry),
      department: clean([j.department, j.team].filter(Boolean).join(' · ')),
      seniority: null, employment: j.employmentType ?? null, posted_at: iso(j.publishedAt),
      remote: j.isRemote ? 'remote' : null,
      description: j.descriptionPlain ?? (j.descriptionHtml ? htmlToText(j.descriptionHtml) : null),
    }));
  },
};

// ------------------------------------------------------------------ SmartRecruiters

const smartrecruiters = {
  name: 'smartrecruiters',
  label: 'SmartRecruiters',
  match(url) {
    if (!/^(jobs|careers)\.smartrecruiters\.com$/i.test(url.hostname)) return null;
    const seg = url.pathname.split('/').filter(Boolean)[0];
    return seg ? { company: seg } : null;
  },
  async list(p, ctx) {
    const out = [];
    for (let offset = 0; out.length < MAX_LISTINGS; offset += 100) {
      const res = await getJson(ctx, `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(p.company)}/postings?limit=100&offset=${offset}`);
      const batch = res.content ?? [];
      out.push(...batch);
      if (!batch.length || out.length >= (res.totalFound ?? 0)) break;
    }
    return out.map((j) => ({
      id: String(j.id), title: clean(j.name), url: `https://jobs.smartrecruiters.com/${encodeURIComponent(p.company)}/${j.id}`,
      apply_url: `https://jobs.smartrecruiters.com/${encodeURIComponent(p.company)}/${j.id}`,
      location: loc([j.location?.city, j.location?.region, j.location?.country?.toUpperCase?.()].filter(Boolean).join(', '), j.location?.city, j.location?.country),
      department: clean(j.department?.label ?? j.function?.label ?? ''),
      seniority: j.experienceLevel?.label ?? null, employment: j.typeOfEmployment?.label ?? null, posted_at: iso(j.releasedDate),
      description: null,
    }));
  },
  async detail(p, item, ctx) {
    const j = await getJson(ctx, `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(p.company)}/postings/${encodeURIComponent(item.id)}`);
    const s = j.jobAd?.sections ?? {};
    const text = ['jobDescription', 'qualifications', 'additionalInformation', 'companyDescription']
      .map((k) => s[k]?.text ? `${s[k].title ?? ''}\n${htmlToText(s[k].text)}` : '').filter(Boolean).join('\n\n');
    return { text, apply_url: j.applyUrl ?? item.apply_url };
  },
};

// ------------------------------------------------------------------ Workday

const workday = {
  name: 'workday',
  label: 'Workday careers site',
  searchable: true, // 20 roles a page: with wanted titles, search for each instead of reading all
  match(url) {
    const m = url.hostname.match(/^([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com$/i);
    if (!m) return null;
    const segs = url.pathname.split('/').filter(Boolean).filter((s) => !/^[a-z]{2}-[A-Z]{2}$/.test(s));
    const site = segs[0] === 'wday' ? segs[3] : segs[0];
    return site ? { host: url.hostname, tenant: m[1], site, search: url.searchParams.get('q') ?? '' } : null;
  },
  async list(p, ctx) {
    const base = `https://${p.host}/wday/cxs/${p.tenant}/${p.site}`;
    const seen = new Map();
    const toListing = (j) => ({
      id: j.externalPath.split('/').pop(), title: clean(j.title),
      url: `https://${p.host}/${p.site}${j.externalPath}`, apply_url: `https://${p.host}/${p.site}${j.externalPath}/apply`,
      location: loc(j.locationsText), department: '', seniority: null, employment: null,
      posted_at: null, posted_text: j.postedOn ?? null, path: j.externalPath, description: null,
    });
    try {
      for (const searchText of ctx.searches?.length ? ctx.searches : [p.search]) {
        let total = Infinity;
        for (let offset = 0; offset < total && seen.size < MAX_LISTINGS; offset += 20) {
          const res = await getJson(ctx, `${base}/jobs`, { method: 'POST', body: { appliedFacets: {}, limit: 20, offset, searchText }, gap: WORKDAY_GAP_MS });
          if (offset === 0) total = res.total ?? 0;
          const batch = res.jobPostings ?? [];
          for (const j of batch) if (j.externalPath && !seen.has(j.externalPath)) seen.set(j.externalPath, j);
          if (!batch.length) break;
        }
      }
    } catch (e) {
      // Keep what was read before the site said stop: the scan resumes from there later.
      if (e instanceof BlockedError) e.partial = [...seen.values()].map(toListing);
      throw e;
    }
    return [...seen.values()].map(toListing);
  },
  async detail(p, item, ctx) {
    const res = await getJson(ctx, `https://${p.host}/wday/cxs/${p.tenant}/${p.site}${item.path}`, { gap: WORKDAY_GAP_MS });
    const j = res.jobPostingInfo ?? {};
    return { text: htmlToText(j.jobDescription), apply_url: j.externalUrl ? `${j.externalUrl}/apply` : item.apply_url,
      location: j.country?.descriptor ? loc(j.location ?? item.location.text, null, j.country.descriptor) : undefined, posted_at: iso(j.startDate) };
  },
};

// ------------------------------------------------------------------ Recruitee

const recruitee = {
  name: 'recruitee',
  label: 'Recruitee careers site',
  match(url) {
    const m = url.hostname.match(/^([a-z0-9-]+)\.recruitee\.com$/i);
    return m ? { company: m[1] } : null;
  },
  async list(p, ctx) {
    const res = await getJson(ctx, `https://${p.company}.recruitee.com/api/offers/`);
    return (res.offers ?? []).map((j) => ({
      id: String(j.id), title: clean(j.title), url: j.careers_url, apply_url: j.careers_apply_url ?? j.careers_url,
      location: loc(j.location, j.city, j.country_code ?? j.country), department: clean(j.department ?? ''),
      seniority: j.experience ?? null, employment: j.employment_type_code ?? null, posted_at: iso(j.published_at),
      description: [htmlToText(j.description), htmlToText(j.requirements)].filter(Boolean).join('\n\n') || null,
    }));
  },
};

// ------------------------------------------------------------------ Personio

const personio = {
  name: 'personio',
  label: 'Personio careers site',
  match(url) {
    const m = url.hostname.match(/^([a-z0-9-]+)\.jobs\.personio\.(de|com)$/i);
    return m ? { company: m[1], tld: m[2] } : null;
  },
  async list(p, ctx) {
    const xml = await getText(ctx, `https://${p.company}.jobs.personio.${p.tld}/xml?language=en`);
    const tag = (s, t) => { const m = s.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)); return m ? m[1].replace(/^<!\[CDATA\[|\]\]>$/g, '').trim() : ''; };
    return [...xml.matchAll(/<position>([\s\S]*?)<\/position>/g)].map(([, s]) => {
      const id = tag(s, 'id');
      const descs = [...s.matchAll(/<jobDescription>([\s\S]*?)<\/jobDescription>/g)].map(([, d]) => `${tag(d, 'name')}\n${htmlToText(tag(d, 'value'))}`);
      const url = `https://${p.company}.jobs.personio.${p.tld}/job/${id}`;
      return {
        id, title: clean(htmlToText(tag(s, 'name'))), url, apply_url: url,
        location: loc(tag(s, 'office')), department: clean(tag(s, 'department')),
        seniority: tag(s, 'seniority') || null, employment: tag(s, 'employmentType') || null, posted_at: iso(tag(s, 'createdAt')),
        description: descs.join('\n\n') || null,
      };
    });
  },
};

export const ADAPTERS = [gsHigher, greenhouse, lever, ashby, smartrecruiters, workday, recruitee, personio];

export function adapterByName(name) {
  return ADAPTERS.find((a) => a.name === name) ?? null;
}

/** Recognise a careers URL directly. → {adapter, params} | null */
export function detect(urlString) {
  let url;
  try { url = new URL(urlString); } catch { return null; }
  for (const a of ADAPTERS) {
    const params = a.match(url);
    if (params) return { adapter: a.name, params };
  }
  return null;
}

/**
 * A company careers page that embeds a known board (Greenhouse iframe, Lever/Ashby links,
 * Workday redirect …): find the board URL in its HTML.
 */
export function detectInHtml(html) {
  const s = String(html ?? '');
  const patterns = [
    /https?:\/\/boards\.greenhouse\.io\/embed\/job_board(?:\/js)?\?for=[a-z0-9_-]+/i,
    /https?:\/\/(?:job-)?boards(?:\.eu)?\.greenhouse\.io\/[a-z0-9_-]+/i,
    /https?:\/\/jobs\.(?:eu\.)?lever\.co\/[a-z0-9_.-]+/i,
    /https?:\/\/jobs\.ashbyhq\.com\/[a-z0-9_.%-]+/i,
    /https?:\/\/[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?[A-Za-z0-9_-]+/,
    /https?:\/\/(?:jobs|careers)\.smartrecruiters\.com\/[A-Za-z0-9_-]+/,
    /https?:\/\/[a-z0-9-]+\.recruitee\.com/i,
    /https?:\/\/[a-z0-9-]+\.jobs\.personio\.(?:de|com)/i,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (!m) continue;
    const hit = detect(m[0].replace(/&amp;/g, '&'));
    if (hit && !['embed', 'js', 'api'].includes(String(Object.values(hit.params)[0]).toLowerCase())) return { ...hit, found: m[0] };
  }
  return null;
}

/** Resolve a URL to an adapter: direct match, else look inside the page's HTML. */
export async function resolve(urlString, ctx) {
  const direct = detect(urlString);
  if (direct) return { ...direct, via: 'url' };
  try {
    const html = await getText(ctx, urlString);
    const embedded = detectInHtml(html);
    if (embedded) return { adapter: embedded.adapter, params: embedded.params, via: 'html', found: embedded.found };
  } catch (e) {
    // An anti-robot check or a site that keeps saying "too many requests": a browser would hit
    // the same wall, so say so instead of sending one.
    if (e instanceof BlockedError) return { adapter: 'browser', params: { url: urlString }, via: 'none', blocked: e.toJSON() };
  }
  return { adapter: 'browser', params: { url: urlString }, via: 'none' };
}
