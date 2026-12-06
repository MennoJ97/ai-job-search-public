// One adapter per applicant-tracking system. Each turns a company's public
// board into the shared Job shape, fetches one posting's full text, and
// recognises that ATS's posting URLs so `detail` can take a link.
//
// Endpoints and response fields are documented in ../../url-reference.md.

import {
  cleanInline,
  daysAgoIso,
  decodeHtmlEntities,
  fetchJSON,
  fetchText,
  fold,
  htmlToText,
  isNetherlands,
  isoDate,
  type Ats,
  type Company,
  type Job,
  type JobDetail,
} from "./helpers.js"

export interface ListContext {
  /** --location value: "nl", "all", or free text. */
  location: string
}

export interface ListResult {
  jobs: Job[]
  /** True when the board itself filtered to the Netherlands (Workday facet, Eightfold location). */
  serverFilteredNL?: boolean
  /** True when pagination stopped at the page cap before the board ran out. */
  truncated?: boolean
}

export interface Adapter {
  list(c: Company, ctx: ListContext): Promise<ListResult>
  detail(c: Company, localId: string): Promise<JobDetail | null>
  /** The board-local job id when `url` is a posting on this company's board, else null. */
  matchUrl(c: Company, url: URL): string | null
}

/**
 * A company's defaultLocation fills a missing location, and is appended to one
 * that names no recognisable Dutch place: Homerun boards often carry an office
 * name ("InnovationQuarter") instead of a town. Only set it for single-site
 * Dutch employers, where every posting really is at that location.
 */
function withDefaultLocation(c: Company, location: string | null): string | null {
  if (!c.defaultLocation) return location || null
  if (!location) return c.defaultLocation
  return isNetherlands(location) ? location : joinLocation(location, c.defaultLocation)
}

function job(c: Company, localId: string, fields: Omit<Job, "id" | "company" | "sector" | "source">): Job {
  return {
    id: `${c.id}:${localId}`,
    company: c.name,
    sector: c.sector,
    source: c.ats,
    ...fields,
    location: withDefaultLocation(c, fields.location),
  }
}

function detailOf(c: Company, localId: string, fields: Omit<JobDetail, "id" | "company" | "source">): JobDetail {
  return {
    id: `${c.id}:${localId}`,
    company: c.name,
    source: c.ats,
    ...fields,
    location: withDefaultLocation(c, fields.location),
  }
}

/**
 * Join location parts, skipping blanks and any comma-separated piece already
 * present - Recruitee repeats "Amsterdam, Nederland" after the full
 * "Amsterdam, Noord-Holland, Nederland".
 */
export function joinLocation(...parts: (string | null | undefined)[]): string | null {
  const out: string[] = []
  for (const p of parts) {
    for (const piece of (p ?? "").split(",")) {
      const t = piece.trim()
      if (t && !out.some((o) => fold(o) === fold(t))) out.push(t)
    }
  }
  return out.length ? out.join(", ") : null
}

function pathParts(url: URL): string[] {
  return url.pathname.split("/").filter(Boolean)
}

/**
 * Whether `url` is on the company's own careers domain (the host of its
 * `careersUrl`, ignoring a leading "www."). Boards that publish postings on the
 * employer's domain (careers.qblox.com/o/…, asm.com/open-vacancies/?gh_jid=…)
 * emit those URLs from `search`, so `detail` must accept them. Safe: the id is
 * still looked up on this company's own board, never fetched from the URL.
 */
function onOwnDomain(c: Company, url: URL): boolean {
  const bare = (h: string) => h.toLowerCase().replace(/^www\./, "")
  try {
    return !!c.careersUrl && bare(new URL(c.careersUrl).hostname) === bare(url.hostname)
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// XML (Atom / RSS / Personio) - shallow regex parsing, chunked per entry so a
// malformed entry cannot break the rest.

function unCdata(s: string): string {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
}

/** Inner text of the first <tag> in `chunk` (CDATA unwrapped, entities decoded for plain text). */
export function xmlTag(chunk: string, tag: string): string | null {
  const esc = tag.replace(/[.*+?^${}()|[\]\\:]/g, "\\$&")
  const m = chunk.match(new RegExp(`<${esc}(?:\\s[^>]*)?>([\\s\\S]*?)</${esc}>`, "i"))
  if (!m) return null
  const raw = m[1]
  return /<!\[CDATA\[/.test(raw) ? unCdata(raw).trim() : decodeHtmlEntities(raw).trim()
}

export function xmlBlocks(xml: string, tag: string): string[] {
  const esc = tag.replace(/[.*+?^${}()|[\]\\:]/g, "\\$&")
  return xml.split(new RegExp(`<${esc}(?=[\\s>])`, "i")).slice(1)
}

// ---------------------------------------------------------------------------
// Ashby - GET api.ashbyhq.com/posting-api/job-board/{board}

const ashby: Adapter = {
  async list(c) {
    const data = await fetchJSON(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(c.board)}`)
    const jobs = (data?.jobs ?? [])
      .filter((j: any) => j.isListed !== false)
      .map((j: any) => {
        const country = j.address?.postalAddress?.addressCountry
        const secondary = (j.secondaryLocations ?? []).map((s: any) => s.location).filter(Boolean)
        return job(c, j.id, {
          title: j.title,
          location: joinLocation(j.location, country, ...secondary),
          date: isoDate(j.publishedAt),
          url: j.jobUrl ?? `https://jobs.ashbyhq.com/${c.board}/${j.id}`,
          department: j.department ?? j.team ?? null,
          _text: j.descriptionPlain ?? null,
        })
      })
    return { jobs }
  },
  async detail(c, localId) {
    const data = await fetchJSON(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(c.board)}`)
    const j = (data?.jobs ?? []).find((x: any) => x.id === localId)
    if (!j) return null
    return detailOf(c, localId, {
      title: j.title,
      location: joinLocation(j.location, j.address?.postalAddress?.addressCountry),
      date: isoDate(j.publishedAt),
      url: j.jobUrl,
      department: j.department ?? null,
      employmentType: j.employmentType ?? null,
      description: j.descriptionPlain?.trim() || htmlToText(j.descriptionHtml),
    })
  },
  matchUrl(c, url) {
    const p = pathParts(url)
    return url.hostname === "jobs.ashbyhq.com" && p[0]?.toLowerCase() === c.board.toLowerCase() && p[1] ? p[1] : null
  },
}

// ---------------------------------------------------------------------------
// Greenhouse - GET boards-api.greenhouse.io/v1/boards/{board}/jobs?content=true

function greenhouseLocation(j: any): string | null {
  const offices = (j.offices ?? []).map((o: any) => o.location || o.name)
  return joinLocation(j.location?.name, ...offices)
}

const greenhouse: Adapter = {
  async list(c) {
    const data = await fetchJSON(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(c.board)}/jobs?content=true`)
    const jobs = (data?.jobs ?? []).map((j: any) =>
      job(c, String(j.id), {
        title: j.title,
        location: greenhouseLocation(j),
        date: isoDate(j.first_published ?? j.updated_at),
        url: j.absolute_url,
        department: (j.departments ?? []).map((d: any) => d.name).join(", ") || null,
        _text: htmlToText(j.content),
      }),
    )
    return { jobs }
  },
  async detail(c, localId) {
    const j = await fetchJSON(
      `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(c.board)}/jobs/${encodeURIComponent(localId)}`,
    )
    if (!j) return null
    return detailOf(c, localId, {
      title: j.title,
      location: greenhouseLocation(j),
      date: isoDate(j.first_published ?? j.updated_at),
      url: j.absolute_url,
      department: (j.departments ?? []).map((d: any) => d.name).join(", ") || null,
      employmentType: null,
      description: htmlToText(j.content),
      deadline: isoDate(j.application_deadline),
    })
  },
  matchUrl(c, url) {
    // Greenhouse embeds on the employer's site link postings as ?gh_jid=<id>.
    const ghJid = url.searchParams.get("gh_jid")
    if (onOwnDomain(c, url)) return ghJid && /^\d+$/.test(ghJid) ? ghJid : null
    if (!/(^|\.)greenhouse\.io$/.test(url.hostname)) return null
    const p = pathParts(url)
    const i = p.indexOf("jobs")
    return i === 1 && p[0].toLowerCase() === c.board.toLowerCase() && /^\d+$/.test(p[2] ?? "") ? p[2] : null
  },
}

// ---------------------------------------------------------------------------
// Lever - GET api.lever.co/v0/postings/{board}?mode=json (api.eu.lever.co for EU boards)

function leverApi(c: Company): string {
  return `https://api${c.region === "eu" ? ".eu" : ""}.lever.co/v0/postings/${encodeURIComponent(c.board)}`
}

function leverText(j: any): string | null {
  const lists = (j.lists ?? []).map((l: any) => `${l.text}\n${htmlToText(l.content) ?? ""}`).join("\n\n")
  return [j.descriptionPlain, lists, j.additionalPlain].filter(Boolean).join("\n\n").trim() || null
}

const lever: Adapter = {
  async list(c) {
    const data = await fetchJSON(`${leverApi(c)}?mode=json`)
    const jobs = (Array.isArray(data) ? data : []).map((j: any) =>
      job(c, j.id, {
        title: j.text,
        location: joinLocation(j.categories?.location, ...(j.categories?.allLocations ?? []), j.country),
        date: isoDate(j.createdAt),
        url: j.hostedUrl,
        department: j.categories?.department ?? j.categories?.team ?? null,
        _text: leverText(j),
      }),
    )
    return { jobs }
  },
  async detail(c, localId) {
    const j = await fetchJSON(`${leverApi(c)}/${encodeURIComponent(localId)}?mode=json`)
    if (!j) return null
    return detailOf(c, localId, {
      title: j.text,
      location: joinLocation(j.categories?.location, ...(j.categories?.allLocations ?? [])),
      date: isoDate(j.createdAt),
      url: j.hostedUrl,
      department: j.categories?.department ?? j.categories?.team ?? null,
      employmentType: j.categories?.commitment ?? null,
      description: leverText(j),
    })
  },
  matchUrl(c, url) {
    const p = pathParts(url)
    return /^jobs(\.eu)?\.lever\.co$/.test(url.hostname) && p[0]?.toLowerCase() === c.board.toLowerCase() && p[1]
      ? p[1]
      : null
  },
}

// ---------------------------------------------------------------------------
// Recruitee - GET {board}.recruitee.com/api/offers/

function recruiteeLocation(o: any): string | null {
  const locs = (o.locations ?? []).map((l: any) => joinLocation(l.city, l.country))
  return joinLocation(o.location, ...locs, o.country)
}

function recruiteeText(o: any): string | null {
  return [htmlToText(o.description), htmlToText(o.requirements)].filter(Boolean).join("\n\n") || null
}

const recruitee: Adapter = {
  async list(c) {
    const data = await fetchJSON(`https://${c.board}.recruitee.com/api/offers/`)
    const jobs = (data?.offers ?? [])
      .filter((o: any) => !o.status || o.status === "published")
      .map((o: any) =>
        job(c, String(o.id), {
          title: o.title,
          location: recruiteeLocation(o),
          date: isoDate(o.published_at ?? o.created_at),
          url: o.careers_url ?? `https://${c.board}.recruitee.com/o/${o.slug}`,
          department: o.department ?? null,
          _text: recruiteeText(o),
        }),
      )
    return { jobs }
  },
  async detail(c, localId) {
    const data = await fetchJSON(`https://${c.board}.recruitee.com/api/offers/`)
    const o = (data?.offers ?? []).find((x: any) => String(x.id) === localId || x.slug === localId)
    if (!o) return null
    return detailOf(c, String(o.id), {
      title: o.title,
      location: recruiteeLocation(o),
      date: isoDate(o.published_at ?? o.created_at),
      url: o.careers_url,
      department: o.department ?? null,
      employmentType: o.employment_type_code ?? null,
      description: recruiteeText(o),
      deadline: isoDate(o.close_at),
    })
  },
  matchUrl(c, url) {
    const p = pathParts(url)
    const host = url.hostname.toLowerCase() === `${c.board.toLowerCase()}.recruitee.com` || onOwnDomain(c, url)
    return host && p[0] === "o" && p[1] ? p[1] : null
  },
}

// ---------------------------------------------------------------------------
// Workday - POST {tenant}.{host}.myworkdayjobs.com/wday/cxs/{tenant}/{site}/jobs

const WD_PAGE = 20 // Workday rejects larger page sizes
export const WD_MAX_PAGES = 15

function workdayBase(c: Company): string {
  return `https://${c.board}.${c.workday!.host}.myworkdayjobs.com/wday/cxs/${c.board}/${c.workday!.site}`
}

/**
 * Find the facet values that select the Netherlands. Facets nest (Airbus puts
 * locationCountry under locationMainGroup), and the parameter names are
 * tenant-specific, so search the whole tree for values whose descriptor is
 * Dutch and prefer a parameter that names a country.
 */
export function workdayNlFacets(facets: any[]): Record<string, string[]> | null {
  const hits = new Map<string, string[]>()
  const walk = (list: any[], param: string | null) => {
    for (const f of list ?? []) {
      if (f?.facetParameter && Array.isArray(f.values)) {
        walk(f.values, f.facetParameter)
      } else if (param && f?.id && typeof f.descriptor === "string" && isNetherlands(f.descriptor)) {
        hits.set(param, [...(hits.get(param) ?? []), f.id])
      }
    }
  }
  walk(facets, null)
  if (hits.size === 0) return null
  const params = [...hits.keys()]
  const country = params.find((p) => /country/i.test(p))
  const best = country ?? params.sort((a, b) => hits.get(b)!.length - hits.get(a)!.length)[0]
  return { [best]: hits.get(best)! }
}

/** "Posted Today" / "Posted Yesterday" / "Posted 3 Days Ago" / "Posted 30+ Days Ago". */
export function workdayAge(postedOn: string | null | undefined): { days: number; exact: boolean } | null {
  if (!postedOn) return null
  const s = postedOn.toLowerCase()
  if (s.includes("today")) return { days: 0, exact: true }
  if (s.includes("yesterday")) return { days: 1, exact: true }
  const m = s.match(/(\d+)(\+)?\s*days?\s*ago/)
  return m ? { days: parseInt(m[1], 10), exact: !m[2] } : null
}

const workday: Adapter = {
  async list(c, ctx) {
    const base = workdayBase(c)
    const nl = fold(ctx.location) === "nl"
    let appliedFacets: Record<string, string[]> = {}
    let searchText = ""
    let serverFilteredNL = false

    let first = await fetchJSON(`${base}/jobs`, {
      method: "POST",
      body: { appliedFacets, limit: WD_PAGE, offset: 0, searchText },
    })
    if (!first) return { jobs: [] }
    if (nl) {
      const facets = workdayNlFacets(first.facets ?? [])
      if (facets) {
        appliedFacets = facets
        serverFilteredNL = true
      } else {
        // No country/location facet names the Netherlands: fall back to a
        // full-text search, which Workday also runs against location text.
        searchText = "Netherlands"
      }
      first = await fetchJSON(`${base}/jobs`, {
        method: "POST",
        body: { appliedFacets, limit: WD_PAGE, offset: 0, searchText },
      })
      if (!first) return { jobs: [] }
    }

    // `total` is only reliable on the first page; later pages may report 0.
    const total: number = first.total ?? 0
    const postings: any[] = [...(first.jobPostings ?? [])]
    let truncated = false
    for (let page = 1; postings.length < total; page++) {
      if (page >= WD_MAX_PAGES) {
        truncated = true
        break
      }
      const next = await fetchJSON(`${base}/jobs`, {
        method: "POST",
        body: { appliedFacets, limit: WD_PAGE, offset: page * WD_PAGE, searchText },
      })
      const batch = next?.jobPostings ?? []
      if (batch.length === 0) break
      postings.push(...batch)
    }

    const now = new Date()
    const jobs = postings
      .filter((p) => p.externalPath && p.title)
      .map((p) => {
        const age = workdayAge(p.postedOn)
        return job(c, p.externalPath, {
          title: p.title,
          location: p.locationsText ?? null,
          date: age?.exact ? daysAgoIso(age.days, now) : null,
          url: `https://${c.board}.${c.workday!.host}.myworkdayjobs.com/en-US/${c.workday!.site}${p.externalPath}`,
          department: null,
          _text: null,
          _minAgeDays: age && !age.exact ? age.days : undefined,
        })
      })
    return { jobs, serverFilteredNL, truncated }
  },
  async detail(c, localId) {
    const path = localId.startsWith("/") ? localId : `/${localId}`
    const data = await fetchJSON(`${workdayBase(c)}${path}`)
    const j = data?.jobPostingInfo
    if (!j) return null
    return detailOf(c, path, {
      title: j.title,
      location: joinLocation(j.location, ...(j.additionalLocations ?? []), j.country?.descriptor),
      date: isoDate(j.startDate),
      url: j.externalUrl ?? `https://${c.board}.${c.workday!.host}.myworkdayjobs.com/en-US/${c.workday!.site}${path}`,
      department: null,
      employmentType: j.timeType ?? null,
      description: htmlToText(j.jobDescription),
    })
  },
  matchUrl(c, url) {
    if (url.hostname.toLowerCase() !== `${c.board}.${c.workday!.host}.myworkdayjobs.com`.toLowerCase()) return null
    const m = url.pathname.match(/^(?:\/[a-z]{2}-[A-Z]{2})?\/([^/]+)(\/job\/.+)$/)
    return m && m[1].toLowerCase() === c.workday!.site.toLowerCase() ? m[2] : null
  },
}

// ---------------------------------------------------------------------------
// Homerun - GET feed.homerun.co/{board} (Atom)

function homerunEntries(xml: string) {
  return xmlBlocks(xml, "entry").map((e) => {
    const link = e.match(/<link[^>]*href="([^"]+)"/i)?.[1] ?? null
    const dept = e.match(/<department>[\s\S]*?<name>([\s\S]*?)<\/name>/i)?.[1]
    const loc = e.match(/<location>[\s\S]*?<name>([\s\S]*?)<\/name>/i)?.[1]
    const type = e.match(/<type>[\s\S]*?<name>([\s\S]*?)<\/name>/i)?.[1]
    return {
      id: xmlTag(e, "id"),
      title: xmlTag(e, "title"),
      link: link ? decodeHtmlEntities(link) : null,
      department: dept ? cleanInline(unCdata(dept)) : null,
      location: loc ? cleanInline(unCdata(loc)) : null,
      type: type ? cleanInline(unCdata(type)) : null,
      updated: xmlTag(e, "published") ?? xmlTag(e, "updated"),
      description: xmlTag(e, "description") ?? xmlTag(e, "content"),
    }
  })
}

const homerun: Adapter = {
  async list(c) {
    const xml = await fetchText(`https://feed.homerun.co/${encodeURIComponent(c.board)}`, { accept: "application/atom+xml, application/xml" })
    const jobs = homerunEntries(xml ?? "")
      .filter((e) => e.id && e.title && e.link)
      .map((e) =>
        job(c, e.id!, {
          title: e.title!,
          location: e.location,
          date: isoDate(e.updated),
          url: e.link!,
          department: e.department,
          _text: htmlToText(e.description),
        }),
      )
    return { jobs }
  },
  async detail(c, localId) {
    const xml = await fetchText(`https://feed.homerun.co/${encodeURIComponent(c.board)}`, { accept: "application/atom+xml, application/xml" })
    const e = homerunEntries(xml ?? "").find(
      (x) => x.id === localId || (x.link && new URL(x.link).pathname.split("/").filter(Boolean)[0] === localId),
    )
    if (!e || !e.id) return null
    return detailOf(c, e.id, {
      title: e.title ?? "(untitled)",
      location: e.location,
      date: isoDate(e.updated),
      url: e.link ?? c.careersUrl,
      department: e.department,
      employmentType: e.type,
      description: htmlToText(e.description),
    })
  },
  matchUrl(c, url) {
    const p = pathParts(url)
    const host = url.hostname.toLowerCase() === `${c.board.toLowerCase()}.homerun.co` || onOwnDomain(c, url)
    return host && p[0] ? p[0] : null
  },
}

// ---------------------------------------------------------------------------
// Teamtailor - GET {board}.teamtailor.com/jobs.rss

function teamtailorItems(xml: string) {
  return xmlBlocks(xml, "item").map((i) => {
    const link = xmlTag(i, "link")
    const locBlock = i.match(/<tt:locations>([\s\S]*?)<\/tt:locations>/i)?.[1] ?? ""
    const locs = xmlBlocks(locBlock, "tt:location").map((l) =>
      joinLocation(xmlTag(l, "tt:city") ?? xmlTag(l, "tt:name"), xmlTag(l, "tt:country")),
    )
    return {
      id: link?.match(/\/jobs\/(\d+)/)?.[1] ?? xmlTag(i, "guid"),
      title: xmlTag(i, "title"),
      link,
      location: joinLocation(...locs),
      department: xmlTag(i, "tt:department"),
      date: xmlTag(i, "pubDate"),
      description: xmlTag(i, "description"),
    }
  })
}

const teamtailor: Adapter = {
  async list(c) {
    const xml = await fetchText(`https://${c.board}.teamtailor.com/jobs.rss`, { accept: "application/rss+xml, application/xml" })
    const jobs = teamtailorItems(xml ?? "")
      .filter((i) => i.id && i.title && i.link)
      .map((i) =>
        job(c, i.id!, {
          title: i.title!,
          location: i.location,
          date: isoDate(i.date),
          url: i.link!,
          department: i.department,
          _text: htmlToText(i.description),
        }),
      )
    return { jobs }
  },
  async detail(c, localId) {
    const xml = await fetchText(`https://${c.board}.teamtailor.com/jobs.rss`, { accept: "application/rss+xml, application/xml" })
    const i = teamtailorItems(xml ?? "").find((x) => x.id === localId)
    if (!i) return null
    return detailOf(c, localId, {
      title: i.title ?? "(untitled)",
      location: i.location,
      date: isoDate(i.date),
      url: i.link ?? c.careersUrl,
      department: i.department,
      employmentType: null,
      description: htmlToText(i.description),
    })
  },
  matchUrl(c, url) {
    if (url.hostname.toLowerCase() !== `${c.board.toLowerCase()}.teamtailor.com`) return null
    return url.pathname.match(/\/jobs\/(\d+)/)?.[1] ?? null
  },
}

// ---------------------------------------------------------------------------
// Personio - GET {board}.jobs.personio.de/xml

function personioPositions(xml: string) {
  return xmlBlocks(xml, "position").map((p) => {
    const offices = xmlBlocks(p.match(/<additionalOffices>([\s\S]*?)<\/additionalOffices>/i)?.[1] ?? "", "office").map(
      (o) => cleanInline(unCdata(o.replace(/<\/office>[\s\S]*$/, "").replace(/^[^>]*>/, ""))),
    )
    const descs = xmlBlocks(p, "jobDescription").map((d) => {
      const name = xmlTag(d, "name")
      const value = htmlToText(xmlTag(d, "value"))
      return [name, value].filter(Boolean).join("\n")
    })
    return {
      id: xmlTag(p, "id"),
      title: xmlTag(p, "name"),
      office: xmlTag(p, "office"),
      offices,
      department: xmlTag(p, "department"),
      employmentType: xmlTag(p, "employmentType"),
      createdAt: xmlTag(p, "createdAt"),
      description: descs.join("\n\n") || null,
    }
  })
}

const personio: Adapter = {
  async list(c) {
    const xml = await fetchText(`https://${c.board}.jobs.personio.de/xml?language=en`, { accept: "application/xml" })
    const jobs = personioPositions(xml ?? "")
      .filter((p) => p.id && p.title)
      .map((p) =>
        job(c, p.id!, {
          title: p.title!,
          location: joinLocation(p.office, ...p.offices),
          date: isoDate(p.createdAt),
          url: `https://${c.board}.jobs.personio.de/job/${p.id}`,
          department: p.department,
          _text: p.description,
        }),
      )
    return { jobs }
  },
  async detail(c, localId) {
    const xml = await fetchText(`https://${c.board}.jobs.personio.de/xml?language=en`, { accept: "application/xml" })
    const p = personioPositions(xml ?? "").find((x) => x.id === localId)
    if (!p) return null
    return detailOf(c, localId, {
      title: p.title ?? "(untitled)",
      location: joinLocation(p.office, ...p.offices),
      date: isoDate(p.createdAt),
      url: `https://${c.board}.jobs.personio.de/job/${localId}`,
      department: p.department,
      employmentType: p.employmentType,
      description: p.description,
    })
  },
  matchUrl(c, url) {
    if (!new RegExp(`^${c.board.toLowerCase()}\\.jobs\\.personio\\.(de|com)$`).test(url.hostname.toLowerCase())) return null
    return url.pathname.match(/\/job\/(\d+)/)?.[1] ?? null
  },
}

// ---------------------------------------------------------------------------
// Workable - GET apply.workable.com/api/v1/widget/accounts/{board}

function workableLocation(j: any): string | null {
  const locs = (j.locations ?? []).filter((l: any) => !l.hidden).map((l: any) => joinLocation(l.city, l.region, l.country))
  return joinLocation(...locs, j.city, j.country)
}

const workable: Adapter = {
  async list(c) {
    const data = await fetchJSON(`https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(c.board)}`)
    const jobs = (data?.jobs ?? []).map((j: any) =>
      job(c, j.shortcode, {
        title: j.title,
        location: workableLocation(j),
        date: isoDate(j.published_on ?? j.created_at),
        url: `https://apply.workable.com/${c.board}/j/${j.shortcode}/`,
        department: j.department || null,
        _text: null,
      }),
    )
    return { jobs }
  },
  async detail(c, localId) {
    const j = await fetchJSON(
      `https://apply.workable.com/api/v2/accounts/${encodeURIComponent(c.board)}/jobs/${encodeURIComponent(localId)}`,
    )
    if (!j) return null
    const loc = j.location ?? {}
    return detailOf(c, localId, {
      title: j.title,
      location: joinLocation(loc.city, loc.region, loc.country),
      date: isoDate(j.published),
      url: `https://apply.workable.com/${c.board}/j/${localId}/`,
      department: (j.department ?? []).join?.(", ") || null,
      employmentType: j.type ?? null,
      description: [htmlToText(j.description), htmlToText(j.requirements), htmlToText(j.benefits)].filter(Boolean).join("\n\n") || null,
    })
  },
  matchUrl(c, url) {
    const p = pathParts(url)
    return url.hostname === "apply.workable.com" && p[0]?.toLowerCase() === c.board.toLowerCase() && p[1] === "j" && p[2]
      ? p[2]
      : null
  },
}

// ---------------------------------------------------------------------------
// Eightfold - GET {tenant}.eightfold.ai/api/apply/v2/jobs?domain={domain}

const EF_PAGE = 10 // the API returns at most 10 positions per call
export const EF_MAX_PAGES = 20

function eightfoldBase(c: Company): string {
  return `https://${c.board}.eightfold.ai/api/apply/v2/jobs`
}

function eightfoldDate(epochSeconds: number | null | undefined): string | null {
  return typeof epochSeconds === "number" ? isoDate(epochSeconds * 1000) : null
}

const eightfold: Adapter = {
  async list(c, ctx) {
    const nl = fold(ctx.location) === "nl"
    const jobs: Job[] = []
    let truncated = false
    for (let page = 0; ; page++) {
      if (page >= EF_MAX_PAGES) {
        truncated = true
        break
      }
      const params = new URLSearchParams({ domain: c.eightfold!.domain, start: String(page * EF_PAGE), num: String(EF_PAGE) })
      if (nl) params.set("location", "Netherlands")
      const data = await fetchJSON(`${eightfoldBase(c)}?${params}`)
      const positions = data?.positions ?? []
      for (const p of positions) {
        jobs.push(
          job(c, String(p.id), {
            title: p.posting_name || p.name,
            location: joinLocation(...(p.locations ?? []), p.location),
            date: eightfoldDate(p.t_create),
            url: p.canonicalPositionUrl ?? `https://${c.board}.eightfold.ai/careers/job/${p.id}`,
            department: p.department || null,
            _text: htmlToText(p.job_description),
          }),
        )
      }
      if (positions.length < EF_PAGE || jobs.length >= (data?.count ?? 0)) break
    }
    // The location parameter is a geo search, so it can pull in a nearby
    // border town; serverFilteredNL stays false and the client-side NL check runs.
    return { jobs, truncated }
  },
  async detail(c, localId) {
    const params = new URLSearchParams({ domain: c.eightfold!.domain })
    const p = await fetchJSON(`${eightfoldBase(c)}/${encodeURIComponent(localId)}?${params}`)
    if (!p || !p.id) return null
    return detailOf(c, localId, {
      title: p.posting_name || p.name,
      location: joinLocation(...(p.locations ?? []), p.location),
      date: eightfoldDate(p.t_create),
      url: p.canonicalPositionUrl ?? `https://${c.board}.eightfold.ai/careers/job/${localId}`,
      department: p.department || null,
      employmentType: null, // `type` is Eightfold's source label ("ATS"), not an employment type
      description: htmlToText(p.job_description),
    })
  },
  matchUrl(c, url) {
    if (url.hostname.toLowerCase() !== `${c.board.toLowerCase()}.eightfold.ai`) return null
    return url.pathname.match(/\/careers\/job\/(\d+)/)?.[1] ?? url.searchParams.get("pid")
  },
}

// ---------------------------------------------------------------------------
// BambooHR - GET {board}.bamboohr.com/careers/list

function bambooLocation(j: any): string | null {
  const l = j.location ?? {}
  const a = j.atsLocation ?? {}
  return joinLocation(l.city ?? a.city, l.state ?? a.state ?? a.province, l.addressCountry ?? a.country)
}

const bamboohr: Adapter = {
  async list(c) {
    const data = await fetchJSON(`https://${c.board}.bamboohr.com/careers/list`)
    const jobs = (data?.result ?? []).map((j: any) =>
      job(c, String(j.id), {
        title: j.jobOpeningName,
        location: bambooLocation(j),
        date: null, // the list carries no posting date
        url: `https://${c.board}.bamboohr.com/careers/${j.id}`,
        department: j.departmentLabel ?? null,
        _text: null,
      }),
    )
    return { jobs }
  },
  async detail(c, localId) {
    const data = await fetchJSON(`https://${c.board}.bamboohr.com/careers/${encodeURIComponent(localId)}/detail`)
    const j = data?.result?.jobOpening
    if (!j) return null
    return detailOf(c, localId, {
      title: j.jobOpeningName,
      location: bambooLocation(j),
      date: isoDate(j.datePosted),
      url: j.jobOpeningShareUrl ?? `https://${c.board}.bamboohr.com/careers/${localId}`,
      department: j.departmentLabel ?? null,
      employmentType: j.employmentStatusLabel ?? null,
      description: htmlToText(j.description),
    })
  },
  matchUrl(c, url) {
    if (url.hostname.toLowerCase() !== `${c.board.toLowerCase()}.bamboohr.com`) return null
    return url.pathname.match(/\/careers\/(\d+)/)?.[1] ?? null
  },
}

// ---------------------------------------------------------------------------
// HR Office - GET {board}.inhroffice.com/api/en/vacancies
//
// Undocumented JSON behind the HR Office (hroffice.nl) job portal. It is a
// list only - no detail endpoint was found - so `detail` returns the list
// entry without a description; read the posting page for the text.

/** HR Office dates are DD-MM-YYYY. */
export function dmyDate(value: string | null | undefined): string | null {
  const m = value?.match(/^(\d{2})-(\d{2})-(\d{4})$/)
  return m ? `${m[3]}-${m[2]}-${m[1]}` : isoDate(value)
}

function hrofficeJobs(c: Company, data: any): Job[] {
  return (Array.isArray(data) ? data : []).map((j: any) =>
    job(c, String(j.id), {
      title: j.title,
      location: joinLocation(j.city, j.country),
      date: dmyDate(j.publishDate),
      url: `https://${c.board}.inhroffice.com/en/job/${j.id}`,
      department: j.customFunction ?? null,
      _text: null,
    }),
  )
}

const hroffice: Adapter = {
  async list(c) {
    return { jobs: hrofficeJobs(c, await fetchJSON(`https://${c.board}.inhroffice.com/api/en/vacancies`)) }
  },
  async detail(c, localId) {
    const j = hrofficeJobs(c, await fetchJSON(`https://${c.board}.inhroffice.com/api/en/vacancies`)).find(
      (x) => x.id === `${c.id}:${localId}`,
    )
    if (!j) return null
    return detailOf(c, localId, {
      title: j.title,
      location: j.location,
      date: j.date,
      url: j.url,
      department: j.department,
      employmentType: null,
      description: null,
    })
  },
  matchUrl(c, url) {
    if (url.hostname.toLowerCase() !== `${c.board.toLowerCase()}.inhroffice.com`) return null
    return url.pathname.match(/\/job\/(\d+)/)?.[1] ?? null
  },
}

// ---------------------------------------------------------------------------
// SAP SuccessFactors Career Site Builder - GET https://{host}/search/?q=&startrow=N
//
// Server-rendered HTML (the RSS under /services/ is robots-disallowed on the
// sites checked). Two templates exist: job tiles (<li class="job-tile">, ESA)
// and a results table (<tr class="data-row">, TU Delft). Both carry a
// "jobTitle-link" anchor to /job/<slug>/<numeric id>/; the field cells differ.

export const SF_MAX_PAGES = 20

/**
 * Inner HTML of the first <span> matching `open`, following nested spans to
 * its own closing tag (attribute order differs between sites: ESA writes
 * class="jobdescription" first, GKN puts itemprop="description" before it).
 */
export function spanContent(html: string, open: RegExp): string | null {
  const m = open.exec(html)
  if (!m) return null
  const start = m.index + m[0].length
  const tag = /<span\b[^>]*>|<\/span\s*>/gi
  tag.lastIndex = start
  let depth = 1
  let t: RegExpExecArray | null
  while ((t = tag.exec(html)) !== null) {
    depth += t[0][1] === "/" ? -1 : 1
    if (depth === 0) return html.slice(start, t.index)
  }
  return html.slice(start)
}

function sfField(chunk: string, names: string[]): string | null {
  for (const n of names) {
    // Tile template: id="job-<id>-desktop-section-<name>-value">…</div>. Anchor
    // on id=: the label span names the same id in aria-describedby.
    const tile = chunk.match(new RegExp(`id="job-\\d+-desktop-section-${n}-value"[^>]*>([\\s\\S]*?)</div>`, "i"))
    if (tile) return cleanInline(tile[1]).replace(/\s*•\s*/g, "; ").replace(/;\s*$/, "") || null
    // Table template: <span class="job<Name>">…</span>
    const cell = chunk.match(new RegExp(`<span class="job${n}"[^>]*>([\\s\\S]*?)</span>`, "i"))
    if (cell) return cleanInline(cell[1]) || null
  }
  return null
}

export function parseSuccessFactors(html: string): { path: string; title: string; location: string | null; date: string | null; department: string | null }[] {
  const chunks = html.includes('<li class="job-tile ') ? html.split('<li class="job-tile ').slice(1) : html.split('class="data-row').slice(1)
  const out = []
  for (const chunk of chunks) {
    const a = chunk.match(/<a[^>]*class="jobTitle-link[^"]*"[^>]*href="(\/job\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/i)
      ?? chunk.match(/<a[^>]*href="(\/job\/[^"]+)"[^>]*class="jobTitle-link[^"]*"[^>]*>([\s\S]*?)<\/a>/i)
    if (!a) continue
    const title = cleanInline(a[2])
    if (!title) continue
    out.push({
      path: decodeHtmlEntities(a[1]).replace(/^\/job\//, "").replace(/\/$/, ""),
      title,
      location: sfField(chunk, ["multilocation", "location", "Location", "city"]),
      date: isoDate(sfField(chunk, ["date", "Date"])),
      department: sfField(chunk, ["Facility", "facility", "department", "Department"]),
    })
  }
  return out
}

const successfactors: Adapter = {
  async list(c) {
    const jobs: Job[] = []
    const seen = new Set<string>()
    let truncated = false
    // Each keyword is its own server-side search; results merge by job path.
    for (const q of c.successfactors?.queries?.length ? c.successfactors.queries : [""]) {
      // Some sites re-serve the last page for a startrow past the end, so stop
      // when a page adds nothing new for this keyword, not only when it is empty.
      const seenThisQuery = new Set<string>()
      for (let page = 0, startrow = 0; ; page++) {
        if (page >= SF_MAX_PAGES) {
          truncated = true
          break
        }
        const params = new URLSearchParams({ q, startrow: String(startrow) })
        if (c.successfactors?.locationsearch) params.set("locationsearch", c.successfactors.locationsearch)
        const html = await fetchText(`https://${c.board}/search/?${params}`, { accept: "text/html" })
        const page_ = parseSuccessFactors(html ?? "")
        const fresh = page_.filter((r) => !seenThisQuery.has(r.path))
        if (fresh.length === 0) break
        for (const r of fresh) seenThisQuery.add(r.path)
        const rows = fresh.filter((r) => !seen.has(r.path))
        for (const r of rows) {
          seen.add(r.path)
          jobs.push(
            job(c, r.path, {
              title: r.title,
              location: r.location,
              date: r.date,
              url: `https://${c.board}/job/${r.path}/`,
              department: r.department,
              _text: null,
            }),
          )
        }
        startrow += page_.length
      }
    }
    return { jobs, truncated }
  },
  async detail(c, localId) {
    const path = localId.replace(/^\/?(job\/)?/, "").replace(/\/$/, "")
    const html = await fetchText(`https://${c.board}/job/${path}/`, { accept: "text/html" })
    if (!html) return null
    const meta = (prop: string) => html.match(new RegExp(`itemprop="${prop}"[^>]*content="([^"]*)"`, "i"))?.[1] ?? null
    const description = htmlToText(spanContent(html, /<span\b[^>]*class="jobdescription"[^>]*>/i))
    const title = html.match(/itemprop="title"[^>]*>([\s\S]*?)<\//i)?.[1] ?? html.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? ""
    return detailOf(c, path, {
      title: cleanInline(title).replace(/\s*Job Details.*$/i, "") || "(untitled)",
      location: meta("streetAddress") ?? meta("addressLocality"),
      date: isoDate(meta("datePosted")),
      url: `https://${c.board}/job/${path}/`,
      department: null,
      employmentType: null,
      description,
      deadline: isoDate(meta("validThrough")),
    })
  },
  matchUrl(c, url) {
    if (url.hostname.toLowerCase() !== c.board.toLowerCase()) return null
    const m = url.pathname.match(/^\/job\/(.+?\/\d+)\/?$/)
    return m ? decodeURIComponent(m[1]) : null
  },
}

// ---------------------------------------------------------------------------
// WordPress - GET {site}/wp-json/wp/v2/{postType}?per_page=100
//
// For small companies whose careers page is a WordPress custom post type with
// no ATS behind it. Posts carry no structured location: set defaultLocation.

function wpUrl(c: Company, suffix = ""): string {
  return `${c.board.replace(/\/+$/, "")}/wp-json/wp/v2/${encodeURIComponent(c.wordpress!.postType)}${suffix}`
}

function wpJob(c: Company, p: any): Job {
  return job(c, String(p.id), {
    title: cleanInline(p.title?.rendered ?? ""),
    location: null,
    date: isoDate(p.date),
    url: p.link,
    department: null,
    _text: htmlToText(p.content?.rendered),
  })
}

const wordpress: Adapter = {
  async list(c) {
    const data = await fetchJSON(wpUrl(c, "?per_page=100"))
    const jobs = (Array.isArray(data) ? data : [])
      .filter((p: any) => (!p.status || p.status === "publish") && p.link && p.title?.rendered)
      .map((p: any) => wpJob(c, p))
    return { jobs }
  },
  async detail(c, localId) {
    // A numeric id comes from search; a slug comes from a posting URL.
    let p: any
    if (/^\d+$/.test(localId)) {
      p = await fetchJSON(wpUrl(c, `/${localId}`))
    } else {
      const found = await fetchJSON(wpUrl(c, `?slug=${encodeURIComponent(localId)}`))
      p = Array.isArray(found) ? found[0] : null
    }
    if (!p || !p.id) return null
    localId = String(p.id)
    const j = wpJob(c, p)
    return detailOf(c, localId, {
      title: j.title,
      location: null,
      date: j.date,
      url: j.url,
      department: null,
      employmentType: null,
      description: j._text ?? null,
    })
  },
  matchUrl(c, url) {
    // Posting URLs are /<section>/<slug>/ on the site: resolve by the last
    // path segment (a page outside the post type just finds nothing).
    if (url.origin.toLowerCase() !== c.board.replace(/\/+$/, "").toLowerCase()) return null
    return url.searchParams.get("p") ?? pathParts(url).at(-1) ?? null
  },
}

export const ADAPTERS: Record<Ats, Adapter> = {
  ashby,
  greenhouse,
  lever,
  recruitee,
  workday,
  homerun,
  teamtailor,
  personio,
  workable,
  eightfold,
  bamboohr,
  hroffice,
  successfactors,
  wordpress,
}
