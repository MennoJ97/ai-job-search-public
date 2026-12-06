// Data source: the Brainport Eindhoven job list (brainporteindhoven.com/int/work/jobs),
// a ~37k-vacancy aggregator for Brabant, Noord/Midden-Limburg and Arnhem-Nijmegen
// built on partout.dev's "data platform". The page embeds a widget:
//
//   <joblist-data-platform api-url="https://brainport-joblist.partout.dev/api/v1/"
//                          api-token="..." ...>
//
// and the widget's own JS calls {api-url}vacancies with `Authorization: Bearer
// <api-token>` for every anonymous visitor. This CLI makes that same request: it
// reads the token from the public page on every run and keeps it in memory only
// (never on disk, never in the repo). The user approved this on 2026-10-20.
//
// What the API gives us (GET only, both paths allowed by the API host's robots.txt):
//   vacancies?page=&per_page=&filter[searchTerm]=&filter[location][]=&filter[segment][]=
//            &filter[language]=&filter[id][]=   -> { data: [...], links, meta }
// There is no /vacancies/<id> route (404); the widget looks favourites up with
// filter[id][], and so does `detail`.

import { mkdirSync, readFileSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

export const PAGE_URL = "https://brainporteindhoven.com/int/work/jobs"

const UA = "Mozilla/5.0 (compatible; brainport-cli/1.0)"

/** The API returns at most 100 rows per page, whatever per_page asks for. */
export const API_PAGE_SIZE = 100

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

// ---------------------------------------------------------------------------
// Throttle: a gap between requests across processes
// ---------------------------------------------------------------------------

// Neither robots.txt sets a Crawl-delay. Each CLI call makes two requests (the
// page for the token, then the API), so 3 s keeps a /scrape run of several
// queries at the pace of a person clicking through the widget.
const REQUEST_GAP_MS = 3_000
let requestGapMs = REQUEST_GAP_MS

/** Tests stub fetch and have no server to be polite to; they lower the gap here. */
export function setRequestGapForTests(ms: number): void {
  requestGapMs = ms
}

const STAMP_DIR = join(tmpdir(), "brainport-cli")
const STAMP_FILE = join(STAMP_DIR, "last-request")

function readStamp(): number {
  try {
    const n = Number(readFileSync(STAMP_FILE, "utf8").trim())
    return Number.isFinite(n) ? n : 0
  } catch {
    return 0
  }
}

function writeStamp(ms: number): void {
  try {
    mkdirSync(STAMP_DIR, { recursive: true })
    writeFileSync(STAMP_FILE, String(ms))
  } catch {
    // An unwritable tmpdir only loses the cross-process gap, never the request.
  }
}

async function throttle(): Promise<void> {
  if (requestGapMs <= 0) return
  const wait = readStamp() + requestGapMs - Date.now()
  if (wait > 0) await sleep(Math.min(wait, requestGapMs))
  writeStamp(Date.now())
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

// ---------------------------------------------------------------------------
// Fetch with backoff
// ---------------------------------------------------------------------------

const RETRY_BUDGET_MS = 30_000
const MAX_NETWORK_RETRIES = 2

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
 * retries, honouring Retry-After within RETRY_BUDGET_MS). Returns null on a 404;
 * a 401/403 is AUTH_REJECTED (the widget token stopped working - do not work
 * around it).
 */
export async function fetchText(url: string, headers: Record<string, string>): Promise<string | null> {
  const host = new URL(url).hostname
  const maxRetries = 6
  let delay = 500
  let waited = 0

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    await throttle()
    let response: Response
    try {
      response = await fetch(url, {
        headers: { "User-Agent": UA, ...headers },
        signal: AbortSignal.timeout(20_000),
      })
    } catch (e) {
      // The API occasionally stalls past the timeout; two more tries cover that.
      if (attempt < MAX_NETWORK_RETRIES) {
        await sleep(delay)
        delay = Math.min(delay * 2, 8000)
        continue
      }
      throw new CliError(`could not reach ${host} (${e instanceof Error ? e.message : String(e)})`, "NETWORK_ERROR")
    }

    if (response.status === 429 || response.status >= 500) {
      if (attempt === maxRetries) {
        throw new CliError(`${host} request failed: ${response.status} ${response.statusText}`, "HTTP_ERROR")
      }
      const backoff = delay + Math.floor(Math.random() * 500)
      const wait = Math.max(backoff, retryAfterMs(response.headers.get("Retry-After")) ?? 0)
      if (waited + wait > RETRY_BUDGET_MS) {
        throw new CliError(
          `${host} request failed: ${response.status} ${response.statusText}; ` +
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
    if (response.status === 401 || response.status === 403) {
      throw new CliError(
        `${host} refused the request (${response.status}) - the Brainport widget token no longer grants access. ` +
          `Do not work around this; record it under "Not covered" in search-queries.md.`,
        "AUTH_REJECTED",
      )
    }
    if (!response.ok) {
      throw new CliError(`${host} request failed: ${response.status} ${response.statusText}`, "HTTP_ERROR")
    }
    return await response.text()
  }
  throw new CliError(`${host} request failed after retries`, "HTTP_ERROR")
}

// ---------------------------------------------------------------------------
// The widget's API endpoint and token, read from the public page
// ---------------------------------------------------------------------------

export interface WidgetConfig {
  apiUrl: string // ends with "/"
  token: string
}

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`))
  return m ? decodeHtmlEntities(m[1]).trim() : null
}

/**
 * The api-url and api-token of the page's <joblist-data-platform> widget. The
 * API host is pinned to *.partout.dev: if the page ever points the widget
 * elsewhere, that is a change a maintainer should look at, not follow blindly.
 */
export function parseWidgetConfig(html: string): WidgetConfig {
  const tag = html.match(/<joblist-data-platform\b[^>]*>/)?.[0]
  if (!tag) {
    throw new CliError("the jobs page has no <joblist-data-platform> widget - the Brainport page changed", "WIDGET_CHANGED")
  }
  const apiUrl = attr(tag, "api-url")
  const token = attr(tag, "api-token")
  if (!apiUrl || !token) {
    throw new CliError("the job-list widget has no api-url/api-token - the Brainport page changed", "WIDGET_CHANGED")
  }
  let parsed: URL
  try {
    parsed = new URL(apiUrl)
  } catch {
    throw new CliError(`the widget's api-url is not a URL: "${apiUrl}"`, "WIDGET_CHANGED")
  }
  if (parsed.protocol !== "https:" || !/(^|\.)partout\.dev$/i.test(parsed.hostname)) {
    throw new CliError(
      `the widget now points at ${parsed.origin}, not a partout.dev host - check the page before following it`,
      "WIDGET_CHANGED",
    )
  }
  return { apiUrl: apiUrl.endsWith("/") ? apiUrl : `${apiUrl}/`, token }
}

export async function loadWidgetConfig(): Promise<WidgetConfig> {
  const html = await fetchText(PAGE_URL, { Accept: "text/html,application/xhtml+xml" })
  if (html === null) throw new CliError(`${PAGE_URL} not found - the Brainport job list moved`, "WIDGET_CHANGED")
  return parseWidgetConfig(html)
}

// ---------------------------------------------------------------------------
// Query string, serialised the way the widget does it
// ---------------------------------------------------------------------------

export type FilterValue = string | number | boolean | Array<string | number>

/**
 * The widget's serializeParams: `filter` entries become filter[<key>], arrays
 * repeat as <key>[]=<v>, values are URI-encoded and brackets are left as-is.
 */
export function serializeParams(params: Record<string, string | number>, filter: Record<string, FilterValue>): string {
  const parts: string[] = []
  const push = (key: string, value: FilterValue) => {
    if (Array.isArray(value)) value.forEach((v) => parts.push(`${key}[]=${encodeURIComponent(String(v))}`))
    else parts.push(`${key}=${encodeURIComponent(String(value))}`)
  }
  for (const [k, v] of Object.entries(params)) push(k, v)
  for (const [k, v] of Object.entries(filter)) push(`filter[${k}]`, v)
  return parts.join("&")
}

/** The `vacancies` response envelope (Laravel pagination). */
export interface VacanciesPage {
  data: Vacancy[]
  meta: { current_page: number; last_page: number; total: number; per_page: number }
}

export async function fetchVacancies(
  cfg: WidgetConfig,
  params: { page: number; per_page: number },
  filter: Record<string, FilterValue>,
): Promise<VacanciesPage> {
  const url = `${cfg.apiUrl}vacancies?${serializeParams(params, filter)}`
  const body = await fetchText(url, { Accept: "application/json", Authorization: `Bearer ${cfg.token}` })
  if (body === null) throw new CliError("the vacancies endpoint is gone (404) - the Brainport API changed", "BAD_RESPONSE")
  let doc: unknown
  try {
    doc = JSON.parse(body)
  } catch {
    throw new CliError("the vacancies endpoint did not return JSON", "BAD_RESPONSE")
  }
  const page = doc as Partial<VacanciesPage>
  if (!Array.isArray(page.data) || !page.meta || typeof page.meta.total !== "number") {
    throw new CliError("the vacancies response has no data array or meta.total - the Brainport API changed", "BAD_RESPONSE")
  }
  return page as VacanciesPage
}

// ---------------------------------------------------------------------------
// Regions (the API's "segments") and ids
// ---------------------------------------------------------------------------

/** The regional segments from GET filters (2026-10-20); the other segments are per-employer feeds. */
export const REGIONS: Record<string, { id: number; label: string }> = {
  brainport: { id: 2, label: "Brainport region (Eindhoven area)" },
  brabant: { id: 3, label: "Province of Noord-Brabant" },
  limburg: { id: 20, label: "Noord & Midden-Limburg" },
  "arnhem-nijmegen": { id: 21, label: "Arnhem & Nijmegen" },
}

/** Segment ids for a comma-separated --region list, or the first unknown name. */
export function parseRegions(raw: string): { ids: number[] } | { unknown: string } {
  const ids: number[] = []
  for (const part of raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    const name = part.replace(/[\s&]+/g, "-").replace(/-+/g, "-")
    const region = REGIONS[name] ?? (name === "nijmegen" || name === "arnhem" ? REGIONS["arnhem-nijmegen"] : undefined)
    if (region) ids.push(region.id)
    else if (/^\d+$/.test(name)) ids.push(Number(name))
    else return { unknown: part }
  }
  return { ids: [...new Set(ids)] }
}

/** A vacancy id is 32 lower-case hex characters (a UUID without dashes). */
export function normalizeId(input: string): string | null {
  const id = input.trim().toLowerCase().replace(/-/g, "")
  return /^[0-9a-f]{32}$/.test(id) ? id : null
}

// ---------------------------------------------------------------------------
// Text cleaning
// ---------------------------------------------------------------------------

function numericEntity(cp: number): string {
  return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ""
}

export function decodeHtmlEntities(text: string): string {
  return text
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

/**
 * The API's descriptions are plain text with source indentation ("\n       ");
 * trim each line and cap blank runs. Any stray tags are stripped. Null when empty.
 */
export function cleanText(text: string | null | undefined): string | null {
  if (!text) return null
  const out = decodeHtmlEntities(text.replace(/<\s*br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " "))
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  return out || null
}

export function cleanTitle(title: string | null | undefined): string {
  return decodeHtmlEntities(title ?? "").replace(/\s+/g, " ").trim() || "(untitled)"
}

/** The source host without "www." (werk.nl, nationalevacaturebank.nl, indeed.com, ...). */
export function sourceHost(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "")
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Wire shape and contract results
// ---------------------------------------------------------------------------

interface Labelled {
  id?: number | string | null
  label?: string | null
}

/** One entry of `data` - the fields this skill reads. */
export interface Vacancy {
  id: string
  title: string | null
  description: string | null
  url: string | null // the source posting: werk.nl, NVB, Indeed, Adzuna, an employer site, ...
  language: string | null
  job_date: string | null // YYYY-MM-DD
  posting_count?: number | null
  organization?: { name?: string | null; industry_label?: string | null } | null
  profession?: { label?: string | null } | null
  profession_isco_code?: Labelled | null
  education_level?: Labelled | null
  contract_type?: Labelled | null
  organization_size?: Labelled | null
  location?: { name?: string | null; postal_code?: string | null; remote_possible?: boolean | null } | null
  hours_per_week?: { from?: number | null; to?: number | null } | null
  salary?: {
    from?: number | null // monthly EUR, normalised by the platform
    to?: number | null
    from_rate?: number | null // in the source's own unit (time_scale)
    to_rate?: number | null
    time_scale?: string | null // "M" month, "A" year, "H" hour
  } | null
  location_remote_possible?: boolean | null
  segment_ids?: number[] | null
}

/** A search result in the portal-skill contract shape (plus Brainport extras). */
export interface JobResult {
  id: string
  title: string
  company: string | null
  location: string | null
  date: string | null // job_date
  url: string | null // the source posting (there is no per-job Brainport page)
  source: string | null // host of url
  language: string | null
  contract_type: string | null
  education_level: string | null
  remote_possible: boolean | null
  salary: string | null
  description: string | null // excerpt from the source, often cut mid-sentence
}

const euro = (n: number) => `€${Math.round(n).toLocaleString("en-US")}`

/** "€6,250–10,583/month" from the platform's monthly-normalised range, or null. */
export function formatSalary(s: Vacancy["salary"]): string | null {
  const min = s?.from ?? null
  const max = s?.to ?? null
  if (!min && !max) return null
  const range = min && max && min !== max ? `${euro(min)}–${euro(max).slice(1)}` : euro((min || max) as number)
  return `${range}/month`
}

function label(l: Labelled | null | undefined): string | null {
  const v = l?.label?.trim()
  return v && v !== "Onbekend" && v !== "Unknown" ? v : null
}

export function toResult(v: Vacancy): JobResult {
  return {
    id: String(v.id),
    title: cleanTitle(v.title),
    company: v.organization?.name?.trim() || null,
    location: v.location?.name?.trim() || null,
    date: v.job_date && /^\d{4}-\d{2}-\d{2}/.test(v.job_date) ? v.job_date.slice(0, 10) : null,
    url: v.url?.trim() || null,
    source: sourceHost(v.url),
    language: v.language || null,
    contract_type: label(v.contract_type),
    education_level: label(v.education_level),
    remote_possible: v.location_remote_possible ?? v.location?.remote_possible ?? null,
    salary: formatSalary(v.salary),
    description: cleanText(v.description),
  }
}

export interface JobDetailResult extends JobResult {
  hours_per_week: string | null
  profession: string | null
  isco: string | null
  industry: string | null
  organization_size: string | null
  postal_code: string | null
  posting_count: number | null
  regions: string[]
}

export function toDetail(v: Vacancy): JobDetailResult {
  const h = v.hours_per_week
  const hours = h?.from || h?.to ? (h.from && h.to && h.from !== h.to ? `${h.from}–${h.to}` : String(h.from || h.to)) : null
  const isco = v.profession_isco_code?.id ? `${v.profession_isco_code.id} ${v.profession_isco_code.label ?? ""}`.trim() : null
  const regionById = new Map(Object.values(REGIONS).map((r) => [r.id, r.label]))
  return {
    ...toResult(v),
    hours_per_week: hours,
    profession: v.profession?.label?.trim() || null,
    isco,
    industry: v.organization?.industry_label?.trim() || null,
    organization_size: label(v.organization_size),
    postal_code: v.location?.postal_code?.trim() || null,
    posting_count: typeof v.posting_count === "number" ? v.posting_count : null,
    regions: (v.segment_ids ?? []).map((id) => regionById.get(id)).filter((s): s is string => !!s),
  }
}
