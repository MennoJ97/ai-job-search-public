// Data source: Magnet.me's public jobs feed, https://magnet.me/jobs.ndjson.
// Magnet.me's llms.txt names this feed as the route for "structured job data at
// scale instead of crawling search result pages", and robots.txt disallows the
// `query=` / `country=` search URLs. So the CLI downloads the feed (narrowed with
// the documented `since` parameter) and does all filtering client-side; it never
// builds search-page URLs. Detail reads the public job page's schema.org
// JobPosting JSON-LD, since feed descriptions are 250-character teasers.

import { mkdirSync, readFileSync, statSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

export const SITE_BASE = "https://magnet.me"
export const FEED_URL = `${SITE_BASE}/jobs.ndjson`

const UA = "Mozilla/5.0 (compatible; magnet-cli/1.0)"

export function writeError(error: string, code: string): void {
  process.stderr.write(JSON.stringify({ error, code }) + "\n")
}

/** An error that carries the contract error code it should be reported under. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

// ---------------------------------------------------------------------------
// Fetch with backoff
// ---------------------------------------------------------------------------

const RETRY_BUDGET_MS = 30_000

/** The wait a 429/503 asks for via `Retry-After`, in ms, or null when absent or unreadable. */
export function retryAfterMs(header: string | null, now = Date.now()): number | null {
  if (!header) return null
  const value = header.trim()
  if (/^\d+$/.test(value)) return Number(value) * 1000
  const date = Date.parse(value)
  if (Number.isNaN(date)) return null
  return Math.max(date - now, 0)
}

/**
 * GET a URL as text. Retries 429/5xx with exponential backoff and jitter (max 6
 * retries, honouring Retry-After within RETRY_BUDGET_MS); returns null on a 404.
 */
export async function fetchText(url: string, accept: string, timeoutMs = 60_000): Promise<string | null> {
  const maxRetries = 6
  let delay = 500
  let waited = 0
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let response: Response
    try {
      response = await fetch(url, {
        headers: { "User-Agent": UA, Accept: accept },
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (e) {
      throw new CliError(`could not reach magnet.me (${e instanceof Error ? e.message : String(e)})`, "NETWORK_ERROR")
    }
    if (response.status === 429 || response.status >= 500) {
      if (attempt === maxRetries) {
        throw new CliError(`Magnet.me request failed: ${response.status} ${response.statusText}`, "HTTP_ERROR")
      }
      const backoff = delay + Math.floor(Math.random() * 500)
      const wait = Math.max(backoff, retryAfterMs(response.headers.get("Retry-After")) ?? 0)
      if (waited + wait > RETRY_BUDGET_MS) {
        throw new CliError(
          `Magnet.me request failed: ${response.status} ${response.statusText}; ` +
            `the server asked to retry in ${Math.ceil(wait / 1000)}s, past this CLI's ${RETRY_BUDGET_MS / 1000}s retry budget`,
          "HTTP_ERROR",
        )
      }
      await sleep(wait)
      waited += wait
      delay = Math.min(delay * 2, 8000)
      continue
    }
    if (response.status === 404) return null
    if (!response.ok) {
      throw new CliError(`Magnet.me request failed: ${response.status} ${response.statusText}`, "HTTP_ERROR")
    }
    return await response.text()
  }
  throw new CliError("Magnet.me request failed after retries", "HTTP_ERROR")
}

// ---------------------------------------------------------------------------
// Feed download with a short-lived cache
// ---------------------------------------------------------------------------

// /scrape runs several searches back to back as separate processes. The feed is
// a few MB, so each window (`since`, rounded to the UTC day) is downloaded once
// and reused for 15 minutes. The server itself sends `Cache-Control: max-age=300`.
const CACHE_TTL_MS = 15 * 60_000
let cacheDir = join(tmpdir(), "magnet-cli")

/** Tests point the cache at a throwaway directory. */
export function setCacheDirForTests(dir: string): void {
  cacheDir = dir
}

/** The `since` timestamp for a --jobage window: UTC midnight `days` days ago. */
export function sinceFor(days: number, now = Date.now()): string {
  const d = new Date(now - days * 86_400_000)
  d.setUTCHours(0, 0, 0, 0)
  return d.toISOString().replace(".000Z", "Z")
}

export function feedUrl(since: string): string {
  return `${FEED_URL}?since=${encodeURIComponent(since)}`
}

export interface FeedText {
  text: string
  cached: boolean
}

/** The raw NDJSON for a window, from the cache when fresh, else from magnet.me. */
export async function loadFeed(since: string, now = Date.now()): Promise<FeedText> {
  const file = join(cacheDir, `jobs-${since.slice(0, 10)}.ndjson`)
  try {
    if (now - statSync(file).mtimeMs < CACHE_TTL_MS) return { text: readFileSync(file, "utf8"), cached: true }
  } catch {
    // no cache yet
  }
  const text = await fetchText(feedUrl(since), "application/x-ndjson, application/json")
  if (text === null) throw new CliError(`${FEED_URL} not found - Magnet.me has moved its jobs feed`, "SEARCH_FAILED")
  try {
    mkdirSync(cacheDir, { recursive: true })
    writeFileSync(file, text)
  } catch {
    // An unwritable tmpdir only costs a re-download next time.
  }
  return { text, cached: false }
}

// ---------------------------------------------------------------------------
// Feed records
// ---------------------------------------------------------------------------

/** One line of jobs.ndjson - the fields this skill reads. */
export interface MagnetJob {
  id: string | number
  role: string | null
  company: string | null
  companyId?: string | number | null
  location: { city?: string | null; countryCode?: string | null } | null
  remote: boolean | null
  employment: string | null
  tag: string | null // JOB, INTERNSHIP, TRAINEESHIP, GRADUATE_INTERNSHIP, ...
  jobFunctions: string[] | null
  language: string | null
  description: string | null // a ~250-character teaser
  timestamp: string | null // last updated / published
  validThrough: string | null
  pages: Record<string, string> | null // language -> canonical job URL
}

/** Parse NDJSON line by line; a malformed line is counted and skipped, never fatal. */
export function parseFeed(text: string): { jobs: MagnetJob[]; skipped: number } {
  const jobs: MagnetJob[] = []
  let skipped = 0
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const row = JSON.parse(trimmed) as MagnetJob
      if (row && row.id != null && typeof row.role === "string") jobs.push(row)
      else skipped++
    } catch {
      skipped++
    }
  }
  return { jobs, skipped }
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** Lower-case and strip diacritics, so "Eindhoven" == "eindhoven" and "één" == "een". */
export function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
}

/**
 * Parse -q into OR-groups of AND-ed terms: `optical engineer OR photonics`
 * means (optical AND engineer) OR photonics. A "quoted phrase" is one term.
 * Only an upper-case `OR` splits groups, as in a web search.
 */
export function parseQuery(q: string): string[][] {
  const groups: string[][] = [[]]
  const re = /"([^"]+)"|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(q))) {
    if (m[2] === "OR") {
      groups.push([])
      continue
    }
    const term = fold((m[1] ?? m[2]).trim())
    if (term) groups[groups.length - 1].push(term)
  }
  return groups.filter((g) => g.length > 0)
}

/** True when `text` satisfies any OR-group (every term of it present). */
export function matchesQuery(text: string, groups: string[][]): boolean {
  if (groups.length === 0) return true
  const hay = fold(text)
  return groups.some((g) => g.every((t) => hay.includes(t)))
}

// Both spellings of the cities that Magnet.me lists under two names.
const CITY_ALIASES: Record<string, string[]> = {
  "den haag": ["the hague", "'s-gravenhage", "s-gravenhage"],
  "the hague": ["den haag", "'s-gravenhage", "s-gravenhage"],
  "den bosch": ["'s-hertogenbosch", "s-hertogenbosch"],
  "'s-hertogenbosch": ["den bosch", "s-hertogenbosch"],
}

/** Expand --location terms with their aliases, folded. */
export function cityTerms(raw: string[]): string[] {
  const out = new Set<string>()
  for (const r of raw) {
    const t = fold(r.trim())
    if (!t) continue
    out.add(t)
    for (const a of CITY_ALIASES[t] ?? []) out.add(fold(a))
  }
  return [...out]
}

/** Exact (folded) city match against any term. */
export function matchesCity(job: MagnetJob, terms: string[]): boolean {
  if (terms.length === 0) return true
  const city = job.location?.city ? fold(job.location.city.trim()) : ""
  return city !== "" && terms.includes(city)
}

// The feed's `tag` values (2026-10-20), as --type accepts them.
export const TYPES: Record<string, string> = {
  job: "JOB",
  internship: "INTERNSHIP",
  traineeship: "TRAINEESHIP",
  "graduate-internship": "GRADUATE_INTERNSHIP",
  "graduate-scheme": "GRADUATE_SCHEME",
  placement: "PLACEMENT",
  event: "EVENT",
  "inhouse-day": "INHOUSE_DAY",
  "business-course": "BUSINESS_COURSE",
}

// The feed's `jobFunctions` values (2026-10-20), as --function accepts them.
export const FUNCTIONS = [
  "ACCOUNTING", "ADMINISTRATIVE", "ANALYST", "BUSINESS_DEVELOPMENT", "CONSULTING", "CUSTOMER_SERVICE",
  "DESIGN", "EDUCATION", "ENGINEERING", "FINANCE", "FISCAL", "GENERAL_BUSINESS", "HEALTH_CARE",
  "HUMAN_RESOURCES", "IT", "LEGAL", "MANAGEMENT", "MARKETING", "PRODUCT_MANAGEMENT", "PROJECT_MANAGEMENT",
  "PUBLIC_RELATIONS", "PURCHASING", "RESEARCH", "SALES", "SUPPLY_CHAIN", "WRITING_AND_EDITING",
]

/** "graduate-internship" / "Graduate Internship" -> "GRADUATE_INTERNSHIP"-style key. */
export function enumKey(s: string): string {
  return s.trim().toUpperCase().replace(/[\s-]+/g, "_")
}

// ---------------------------------------------------------------------------
// Ids and text
// ---------------------------------------------------------------------------

/**
 * The numeric job id from a bare id or a magnet.me job URL
 * (/en/opportunity/<id>/<slug>, /nl-NL/vacature/<id>/<slug>, ...). A URL on any
 * other host is rejected rather than reduced to a number.
 */
export function normalizeId(input: string): string | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  if (/^https?:\/\//i.test(trimmed) || /^magnet\.me\//i.test(trimmed)) {
    let parsed: URL
    try {
      parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
    } catch {
      return null
    }
    if (!["magnet.me", "www.magnet.me"].includes(parsed.hostname.toLowerCase())) return null
    const m = parsed.pathname.match(/^\/[A-Za-z-]+\/(?:opportunity|vacature|stage|traineeship|job)\/(\d+)(?:\/[^/]*)?\/?$/)
    return m ? m[1] : null
  }
  return /^\d+$/.test(trimmed) ? trimmed : null
}

export function jobPageUrl(id: string): string {
  return `${SITE_BASE}/en/opportunity/${id}`
}

function numericEntity(cp: number): string {
  return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ""
}

const NAMED: Record<string, string> = {
  eacute: "é", euml: "ë", egrave: "è", iuml: "ï", ouml: "ö", uuml: "ü", auml: "ä",
  euro: "€", ndash: "–", mdash: "—", hellip: "…", bull: "•", middot: "·",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
}

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&([a-z]+);/g, (m, name: string) => NAMED[name] ?? m)
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => numericEntity(parseInt(dec, 10)))
    .replace(/&#[xX]([0-9a-fA-F]+);/g, (_, hex) => numericEntity(parseInt(hex, 16)))
    .replace(/&amp;/g, "&")
}

/** HTML description as readable text: block tags to line breaks, bullets, entities decoded. */
export function cleanHtml(html: string | null | undefined): string | null {
  if (!html) return null
  const withBreaks = html
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*li[^>]*>/gi, "\n- ")
    .replace(/<\/(p|li|ul|ol|div|h\d|tr)>/gi, "\n")
  const text = decodeHtmlEntities(withBreaks.replace(/<[^>]+>/g, " "))
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/^-\n+/gm, "- ")
    .replace(/\n{2,}(?=- )/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  return text || null
}

function cleanText(s: string | null | undefined): string | null {
  const t = decodeHtmlEntities(s ?? "").replace(/\s+/g, " ").trim()
  return t || null
}

/** YYYY-MM-DD from an ISO timestamp, or null. */
export function isoDate(s: string | null | undefined): string | null {
  if (!s) return null
  const t = Date.parse(s)
  return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10)
}

// ---------------------------------------------------------------------------
// Contract results
// ---------------------------------------------------------------------------

export interface JobResult {
  id: string
  title: string
  company: string | null
  location: string | null
  date: string | null // feed timestamp: last updated / published
  url: string
  url_nl: string | null
  type: string | null // job, internship, traineeship, ...
  functions: string[]
  language: string | null
  remote: boolean
  valid_through: string | null
  description: string | null // feed teaser, ~250 characters
}

/** lower-kebab label for a feed enum ("GRADUATE_INTERNSHIP" -> "graduate-internship"). */
function label(v: string): string {
  return v.toLowerCase().replace(/_/g, "-")
}

export function toResult(j: MagnetJob): JobResult {
  const id = String(j.id)
  const city = j.location?.city?.trim() || null
  const cc = j.location?.countryCode?.trim() || null
  return {
    id,
    title: cleanText(j.role) ?? "(untitled)",
    company: cleanText(j.company),
    location: city && cc ? `${city}, ${cc}` : city ?? cc,
    date: isoDate(j.timestamp),
    url: j.pages?.en || j.pages?.nl || jobPageUrl(id),
    url_nl: j.pages?.nl || null,
    type: j.tag ? label(j.tag) : null,
    functions: (j.jobFunctions ?? []).map(label),
    language: j.language || null,
    remote: j.remote === true,
    valid_through: isoDate(j.validThrough),
    description: cleanText(j.description),
  }
}

// ---------------------------------------------------------------------------
// Detail: schema.org JobPosting on the public job page
// ---------------------------------------------------------------------------

export interface JobPostingLd {
  "@type"?: string | string[]
  title?: string
  description?: string
  datePosted?: string
  validThrough?: string
  employmentType?: string | string[]
  directApply?: boolean
  hiringOrganization?: { name?: string; sameAs?: string; url?: string } | null
  jobLocation?:
    | { address?: { addressLocality?: string; addressRegion?: string; addressCountry?: string } }
    | Array<{ address?: { addressLocality?: string; addressRegion?: string; addressCountry?: string } }>
    | null
  baseSalary?: {
    currency?: string
    value?: { minValue?: number; maxValue?: number; value?: number; unitText?: string }
  } | null
}

/** Every JSON-LD object on a page, flattening arrays and @graph. */
export function jsonLdObjects(html: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  const re = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    let data: unknown
    try {
      data = JSON.parse(m[1])
    } catch {
      continue
    }
    const stack = Array.isArray(data) ? [...data] : [data]
    while (stack.length) {
      const item = stack.shift()
      if (!item || typeof item !== "object") continue
      const obj = item as Record<string, unknown>
      if (Array.isArray(obj["@graph"])) stack.push(...(obj["@graph"] as unknown[]))
      out.push(obj)
    }
  }
  return out
}

export function findJobPosting(html: string): JobPostingLd | null {
  for (const obj of jsonLdObjects(html)) {
    const t = obj["@type"]
    if (t === "JobPosting" || (Array.isArray(t) && t.includes("JobPosting"))) return obj as JobPostingLd
  }
  return null
}

export interface JobDetailResult {
  id: string
  title: string
  company: string | null
  location: string | null
  date: string | null // datePosted
  url: string
  valid_through: string | null
  employment_type: string | null
  salary: string | null
  company_careers_url: string | null
  description: string | null
}

function ldLocation(ld: JobPostingLd): string | null {
  const places = Array.isArray(ld.jobLocation) ? ld.jobLocation : ld.jobLocation ? [ld.jobLocation] : []
  const parts = places
    .map((p) => {
      const a = p.address ?? {}
      const city = a.addressLocality?.trim()
      return [city, a.addressCountry?.trim()].filter(Boolean).join(", ")
    })
    .filter(Boolean)
  return parts.length ? [...new Set(parts)].join("; ") : null
}

function ldSalary(ld: JobPostingLd): string | null {
  const v = ld.baseSalary?.value
  if (!v) return null
  const cur = ld.baseSalary?.currency ? `${ld.baseSalary.currency} ` : ""
  const per = v.unitText ? `/${v.unitText.toLowerCase()}` : ""
  if (v.minValue != null && v.maxValue != null) return `${cur}${v.minValue}–${v.maxValue}${per}`
  const one = v.minValue ?? v.maxValue ?? v.value
  return one != null ? `${cur}${one}${per}` : null
}

export function toDetail(id: string, url: string, ld: JobPostingLd): JobDetailResult {
  const emp = Array.isArray(ld.employmentType) ? ld.employmentType.join(", ") : ld.employmentType
  return {
    id,
    title: cleanText(ld.title) ?? "(untitled)",
    company: cleanText(ld.hiringOrganization?.name),
    location: ldLocation(ld),
    date: isoDate(ld.datePosted),
    url,
    valid_through: isoDate(ld.validThrough),
    employment_type: emp ? label(emp) : null,
    salary: ldSalary(ld),
    company_careers_url: ld.hiringOrganization?.sameAs?.trim() || null,
    description: cleanHtml(ld.description),
  }
}

/** The canonical page URL from a fetched page (its <link rel="canonical">), else the requested one. */
export function canonicalUrl(html: string, fallback: string): string {
  const m = html.match(/<link[^>]*rel="canonical"[^>]*href="([^"]+)"/i) ?? html.match(/<link[^>]*href="([^"]+)"[^>]*rel="canonical"/i)
  return m && /^https:\/\/magnet\.me\//.test(m[1]) ? m[1] : fallback
}
