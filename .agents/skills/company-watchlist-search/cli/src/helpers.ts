// Shared plumbing for the company-watchlist CLI: fetching with backoff, HTML to
// text, the watchlist loader, and the location / keyword / age filters that
// every ATS adapter's output passes through.
//
// Data source: each company's own applicant-tracking system (ATS) public job
// feed - the same JSON/XML the company's careers page renders from. No
// authentication. See ../../url-reference.md for every endpoint.

import { readFileSync } from "node:fs"
import { join } from "node:path"

export function writeError(error: string, code: string): void {
  process.stderr.write(JSON.stringify({ error, code }) + "\n")
}

const UA = "Mozilla/5.0 (compatible; company-watchlist-cli/1.0)"

export interface FetchOpts {
  method?: "GET" | "POST"
  body?: unknown
  accept?: string
}

/**
 * Fetch text with exponential backoff (plus jitter) on 429/5xx. Returns null
 * on a 404 so a removed posting or a renamed board reads as "nothing there"
 * rather than a crash; any other non-2xx throws.
 */
export async function fetchText(url: string, opts: FetchOpts = {}): Promise<string | null> {
  const maxRetries = 6
  let delay = 500
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const headers: Record<string, string> = {
      "User-Agent": UA,
      Accept: opts.accept ?? "application/json",
      "Accept-Language": "en-US,en;q=0.9,nl;q=0.8",
    }
    if (opts.body !== undefined) headers["Content-Type"] = "application/json"
    const response = await fetch(url, {
      method: opts.method ?? "GET",
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      redirect: "follow",
      signal: AbortSignal.timeout(20000),
    })
    if (response.status === 429 || response.status >= 500) {
      if (attempt === maxRetries) {
        throw new Error(`Request failed: ${response.status} ${response.statusText}`)
      }
      const jitter = Math.floor(Math.random() * 500)
      await new Promise((r) => setTimeout(r, delay + jitter))
      delay = Math.min(delay * 2, 8000)
      continue
    }
    if (response.status === 404) return null
    if (!response.ok) {
      throw new Error(`Request failed: ${response.status} ${response.statusText}`)
    }
    return response.text()
  }
  throw new Error("Request failed after max retries")
}

/** fetchText + JSON.parse; null on 404. */
export async function fetchJSON<T = any>(url: string, opts: FetchOpts = {}): Promise<T | null> {
  const text = await fetchText(url, opts)
  if (text === null) return null
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error(`Response from ${new URL(url).host} was not JSON`)
  }
}

// ---------------------------------------------------------------------------
// Text cleanup

function numericEntity(cp: number): string {
  return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ""
}

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, dec) => numericEntity(parseInt(dec, 10)))
    .replace(/&#[xX]([0-9a-fA-F]+);/g, (_, hex) => numericEntity(parseInt(hex, 16)))
    // Last, so "&amp;lt;" decodes to the literal "&lt;" and not to "<".
    .replace(/&amp;/g, "&")
}

/** Strip tags and collapse whitespace on one line. */
export function cleanInline(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim()
}

/**
 * Render description HTML as readable plain text: block-level closes and <br>
 * become newlines, list items get a bullet, each line is cleaned separately so
 * the breaks survive.
 */
export function htmlToText(html: string | null | undefined): string | null {
  if (!html) return null
  // Greenhouse ships its content entity-escaped ("&lt;p&gt;"); decode once
  // first when the markup arrives escaped.
  const source = /&lt;\/?[a-z]/i.test(html) && !/<\/?[a-z]/i.test(html) ? decodeHtmlEntities(html) : html
  const withBreaks = source
    .replace(/\s+/g, " ")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n• ")
    .replace(/<\/(p|li|ul|ol|div|h\d|tr|section)>/gi, "\n")
  const text = withBreaks
    .split("\n")
    .map(cleanInline)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  return text || null
}

/** Lowercase and strip diacritics, so "Café" matches "cafe". */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
}

// ---------------------------------------------------------------------------
// Watchlist

export const ATS_TYPES = [
  "ashby",
  "greenhouse",
  "lever",
  "recruitee",
  "workday",
  "homerun",
  "teamtailor",
  "personio",
  "workable",
  "eightfold",
  "bamboohr",
  "hroffice",
  "successfactors",
  "wordpress",
] as const
export type Ats = (typeof ATS_TYPES)[number]

export interface Company {
  /** Short kebab-case key; also the prefix of every job id from this board. */
  id: string
  name: string
  sector: string
  ats: Ats
  /** Board slug / account name (Workday, Eightfold: the tenant; WordPress: the site origin). */
  board: string
  /** Workday only: the wdN host shard and the career-site name. */
  workday?: { host: string; site: string }
  /** Eightfold only: the employer domain the API is scoped to, e.g. "stmicroelectronics.com". */
  eightfold?: { domain: string }
  /**
   * SuccessFactors only: server-side keywords that scope a large site (TU Delft ->
   * ["quantum", "photonic"]) and/or a server-side location search (GKN -> "Netherlands").
   */
  successfactors?: { queries?: string[]; locationsearch?: string }
  /** WordPress only: the REST post type that holds vacancies, e.g. "vacature". */
  wordpress?: { postType: string }
  /** Lever only: "eu" for boards hosted on api.eu.lever.co. */
  region?: "eu"
  careersUrl: string
  /**
   * Single-site Dutch employers only: fills a posting with no location and is
   * appended to one that names no Dutch place (an office name, say).
   */
  defaultLocation?: string
  /**
   * Group boards shared by several companies only: keeps postings whose
   * department contains this text (NTS Group's board -> "NTS Optel").
   */
  department?: string
  enabled?: boolean
  notes?: string
}

export interface Watchlist {
  companies: Company[]
}

const DEFAULT_WATCHLIST = join(import.meta.dir, "../../companies.json")

/**
 * Load the watchlist. COMPANY_WATCHLIST overrides the path (the tests point it
 * at a fixture); it is an env var rather than a flag because it is
 * configuration, not a search filter.
 */
export function loadWatchlist(path = process.env.COMPANY_WATCHLIST || DEFAULT_WATCHLIST): Company[] {
  let raw: string
  try {
    raw = readFileSync(path, "utf-8")
  } catch {
    throw new Error(`watchlist not found at ${path}`)
  }
  let data: Watchlist
  try {
    data = JSON.parse(raw)
  } catch {
    throw new Error(`watchlist ${path} is not valid JSON`)
  }
  if (!data || !Array.isArray(data.companies)) {
    throw new Error(`watchlist ${path} must be an object with a "companies" array`)
  }
  const seen = new Set<string>()
  for (const c of data.companies) {
    if (!c.id || !c.name || !c.ats || !c.board) {
      throw new Error(`watchlist entry ${JSON.stringify(c.name ?? c.id)} needs id, name, ats and board`)
    }
    if (!(ATS_TYPES as readonly string[]).includes(c.ats)) {
      throw new Error(`watchlist entry "${c.id}" has unsupported ats "${c.ats}" (supported: ${ATS_TYPES.join(", ")})`)
    }
    if (c.ats === "workday" && (!c.workday?.host || !c.workday?.site)) {
      throw new Error(`watchlist entry "${c.id}" is a workday board and needs workday.host and workday.site`)
    }
    if (c.ats === "eightfold" && !c.eightfold?.domain) {
      throw new Error(`watchlist entry "${c.id}" is an eightfold board and needs eightfold.domain`)
    }
    if (c.ats === "successfactors" && !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(c.board)) {
      throw new Error(`watchlist entry "${c.id}": a successfactors board is the career-site host, e.g. "jobs.esa.int"`)
    }
    if (c.ats === "wordpress") {
      if (!c.wordpress?.postType) throw new Error(`watchlist entry "${c.id}" is a wordpress site and needs wordpress.postType`)
      if (!/^https:\/\/[a-z0-9.-]+$/i.test(c.board)) {
        throw new Error(`watchlist entry "${c.id}": a wordpress board is the site origin, e.g. "https://example.com" (no path)`)
      }
    }
    if (seen.has(c.id)) throw new Error(`watchlist has duplicate id "${c.id}"`)
    if (c.id.includes(":")) throw new Error(`watchlist id "${c.id}" must not contain ":" (it separates id parts)`)
    seen.add(c.id)
  }
  return data.companies
}

// ---------------------------------------------------------------------------
// Normalized job shape

export interface Job {
  /** "<companyId>:<board-local job id>" - what `detail` takes. */
  id: string
  title: string
  company: string
  location: string | null
  /** ISO date (YYYY-MM-DD) the posting went live, or null when unknown. */
  date: string | null
  url: string
  department: string | null
  sector: string
  source: Ats
  /** Internal only (not emitted by search): text used by --match full. */
  _text?: string | null
  /** Internal only: lower bound on age in days when only a bucket is known ("30+ days"). */
  _minAgeDays?: number
}

export interface JobDetail {
  id: string
  title: string
  company: string
  location: string | null
  date: string | null
  url: string
  department: string | null
  employmentType: string | null
  description: string | null
  /** Application deadline (YYYY-MM-DD) when the board publishes one, else null. */
  deadline?: string | null
  source: Ats
}

/** Normalize any date-ish string to YYYY-MM-DD, or null. */
export function isoDate(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null
  // A string that already starts with a calendar date keeps it as written:
  // converting "2026-10-15T21:19:21-04:00" to UTC would report the 16th.
  if (typeof value === "string") {
    const lead = value.trim().match(/^(\d{4}-\d{2}-\d{2})(?:$|[T ])/)
    if (lead) return lead[1]
  }
  // Epoch milliseconds (Lever) and RFC 2822 (RSS pubDate) go through Date.
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10)
}

export function daysAgoIso(days: number, now = new Date()): string {
  return new Date(now.getTime() - days * 86400000).toISOString().slice(0, 10)
}

// ---------------------------------------------------------------------------
// Location filter

// Country names and the cities/towns where the watchlist companies (and most
// Dutch high-tech) actually sit. A posting location is "NL" when it names the
// country or one of these places. Extend the list when a board reports a town
// that is missing - a miss drops a real Dutch job silently.
const NL_COUNTRY = /\b(netherlands|nederland|the netherlands|holland|nld)\b|(^|[\s,(/-])nl($|[\s,)/-])/
const NL_PLACES = [
  "amsterdam", "rotterdam", "den haag", "the hague", "s-gravenhage", "'s-gravenhage", "utrecht",
  "eindhoven", "delft", "leiden", "enschede", "nijmegen", "groningen", "veldhoven", "almere",
  "noordwijk", "alkmaar", "haarlem", "hengelo", "twente", "helmond", "s-hertogenbosch",
  "den bosch", "breda", "tilburg", "arnhem", "wageningen", "zwolle", "maastricht", "heerlen",
  "sittard", "geleen", "venlo", "amersfoort", "apeldoorn", "deventer", "schiphol", "hoofddorp",
  "zoetermeer", "dordrecht", "nieuwegein", "waalre", "son en breugel", "best", "nuenen",
  "hilversum", "amstelveen", "leeuwarden", "emmen", "assen", "oss", "uden", "vlissingen",
  "middelburg", "katwijk", "oegstgeest", "rijswijk", "capelle aan den ijssel", "gouda",
  "houten", "zeist", "bilthoven", "petten", "dwingeloo", "budel", "nijkerk", "ede",
  "sassenheim", "drachten", "duiven", "veenendaal", "culemborg", "roermond", "weert", "venray",
  "zaandam", "lelystad", "harderwijk", "sliedrecht", "barneveld", "doetinchem", "almelo",
  "high tech campus", "brainport", "noord-brabant", "noord-holland", "zuid-holland",
  "gelderland", "overijssel", "flevoland",
]
const NL_PLACE_RE = new RegExp(
  `(^|[^a-z])(${NL_PLACES.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})($|[^a-z])`,
)

export function isNetherlands(location: string | null | undefined): boolean {
  if (!location) return false
  const l = fold(location)
  return NL_COUNTRY.test(l) || NL_PLACE_RE.test(l)
}

/**
 * --location semantics: "nl" (default) keeps Dutch postings, "all" keeps
 * everything, any other text is a case/diacritic-insensitive substring match.
 */
export function locationMatches(mode: string, location: string | null): boolean {
  const m = fold(mode.trim())
  if (m === "all") return true
  if (m === "nl") return isNetherlands(location)
  return location !== null && fold(location).includes(m)
}

// ---------------------------------------------------------------------------
// Keyword filter

/**
 * --query semantics: comma-separated alternatives, each a set of words that
 * must all appear. "optical engineer, photonics" matches a title containing
 * both "optical" and "engineer", or one containing "photonics".
 */
export function parseQuery(query: string | undefined): string[][] {
  if (!query) return []
  return query
    .split(",")
    .map((alt) => fold(alt).split(/\s+/).filter(Boolean))
    .filter((terms) => terms.length > 0)
}

export function queryMatches(alternatives: string[][], haystack: string): boolean {
  if (alternatives.length === 0) return true
  const h = fold(haystack)
  return alternatives.some((terms) => terms.every((t) => h.includes(t)))
}

/** Run async tasks with a fixed concurrency cap, preserving input order. */
export async function mapPool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  })
  await Promise.all(workers)
  return out
}
