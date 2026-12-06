// Data source: PhotonJobs (find.photonjobs.nl), PhotonDelta's job board for the
// Dutch integrated-photonics ecosystem. The board runs on Getro, a Next.js app:
// every page is server-rendered with its Redux state in a
// <script id="__NEXT_DATA__"> JSON blob. We read that blob from the public pages
// and never call Getro's own API - api.getro.com's robots.txt is `Disallow: /`,
// while find.photonjobs.nl's robots.txt has no `User-agent: *` group at all.
//
// What the pages give us:
//   /jobs?q=<keywords>                 -> jobs.found (<= 20) + jobs.total, server-filtered
//   /companies/<org>/jobs/<id>[-slug]  -> jobs.currentJob, with the full description
// The org slug in a detail URL is not checked (any value resolves by job id), so
// `detail` takes just the numeric id.

import { mkdirSync, readFileSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

export const BOARD_BASE = "https://find.photonjobs.nl"

const UA = "Mozilla/5.0 (compatible; photonjobs-cli/1.0)"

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
// Throttle: a small board, so keep a gap between requests across processes
// ---------------------------------------------------------------------------

// robots.txt sets `Crawl-delay: 10` only for a few named crawlers, none of them
// us; 5 s still keeps a /scrape run of several queries gentle on a niche board.
const REQUEST_GAP_MS = 5_000
let requestGapMs = REQUEST_GAP_MS

/** Tests stub fetch and have no server to be polite to; they lower the gap here. */
export function setRequestGapForTests(ms: number): void {
  requestGapMs = ms
}

const STAMP_DIR = join(tmpdir(), "photonjobs-cli")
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
 * GET a board page as text. Retries 429/5xx with exponential backoff and jitter
 * (max 6 retries, honouring Retry-After within RETRY_BUDGET_MS); returns null
 * on a 404.
 */
export async function fetchPage(path: string): Promise<string | null> {
  const url = `${BOARD_BASE}${path}`
  const maxRetries = 6
  let delay = 500
  let waited = 0

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    await throttle()
    let response: Response
    try {
      response = await fetch(url, {
        headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml" },
        signal: AbortSignal.timeout(20_000),
      })
    } catch (e) {
      throw new CliError(
        `could not reach find.photonjobs.nl (${e instanceof Error ? e.message : String(e)})`,
        "NETWORK_ERROR",
      )
    }

    if (response.status === 429 || response.status >= 500) {
      if (attempt === maxRetries) {
        throw new CliError(`PhotonJobs request failed: ${response.status} ${response.statusText}`, "HTTP_ERROR")
      }
      const backoff = delay + Math.floor(Math.random() * 500)
      const wait = Math.max(backoff, retryAfterMs(response.headers.get("Retry-After")) ?? 0)
      if (waited + wait > RETRY_BUDGET_MS) {
        throw new CliError(
          `PhotonJobs request failed: ${response.status} ${response.statusText}; ` +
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
      throw new CliError(`PhotonJobs request failed: ${response.status} ${response.statusText}`, "HTTP_ERROR")
    }
    return await response.text()
  }
  throw new CliError("PhotonJobs request failed after retries", "HTTP_ERROR")
}

// ---------------------------------------------------------------------------
// __NEXT_DATA__ extraction
// ---------------------------------------------------------------------------

/** The `jobs` slice of the board's Redux state, as the pages embed it. */
export interface JobsState {
  found?: GetroJob[]
  total?: number
  currentJob?: GetroJobDetail | null
}

/**
 * Pull `props.pageProps.initialState.jobs` out of a page's __NEXT_DATA__ blob.
 * Throws BAD_RESPONSE when the blob is missing or unparseable - that means Getro
 * changed how it renders, which a caller must hear about rather than get [].
 */
export function extractJobsState(html: string): JobsState {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)
  if (!m) throw new CliError("page has no __NEXT_DATA__ block - the Getro board markup changed", "BAD_RESPONSE")
  let data: unknown
  try {
    data = JSON.parse(m[1])
  } catch {
    throw new CliError("page's __NEXT_DATA__ block is not valid JSON", "BAD_RESPONSE")
  }
  const jobs = (data as { props?: { pageProps?: { initialState?: { jobs?: JobsState } } } })?.props?.pageProps
    ?.initialState?.jobs
  if (!jobs || typeof jobs !== "object") {
    throw new CliError("__NEXT_DATA__ has no initialState.jobs - the Getro board state changed", "BAD_RESPONSE")
  }
  return jobs
}

// ---------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------

/**
 * The numeric Getro job id from a bare id ("97189238"), a slug
 * ("97189238-junior-engineer"), or a board URL
 * (https://find.photonjobs.nl/companies/<org>/jobs/<id>-<slug>). A URL on any
 * other host is rejected rather than reduced to its last segment.
 */
export function normalizeId(input: string): string | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  if (/^https?:\/\//i.test(trimmed) || /^find\.photonjobs\.nl\//i.test(trimmed)) {
    let parsed: URL
    try {
      parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
    } catch {
      return null
    }
    if (parsed.hostname.toLowerCase() !== "find.photonjobs.nl") return null
    const m = parsed.pathname.match(/^\/companies\/[^/]+\/jobs\/(\d+)(?:-[^/]*)?\/?$/)
    return m ? m[1] : null
  }
  const m = trimmed.match(/^(\d+)(?:-[a-z0-9-]*)?$/i)
  return m ? m[1] : null
}

/** The board's own page for a job (stable, shareable). */
export function boardUrl(orgSlug: string | null | undefined, jobSlug: string | null | undefined, id: string): string {
  return `${BOARD_BASE}/companies/${orgSlug || "-"}/jobs/${jobSlug || id}`
}

// ---------------------------------------------------------------------------
// Text cleaning
// ---------------------------------------------------------------------------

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

/**
 * A Getro description (employer HTML) as readable text: block tags become line
 * breaks, list items get a bullet, entities are decoded and whitespace
 * collapsed. Null when empty.
 */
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

export function cleanTitle(title: string | null | undefined): string {
  return decodeHtmlEntities(title ?? "").replace(/\s+/g, " ").trim() || "(untitled)"
}

/** YYYY-MM-DD (UTC) from epoch seconds, or null. */
export function dateFromEpochSeconds(s: number | null | undefined): string | null {
  if (typeof s !== "number" || !Number.isFinite(s) || s <= 0) return null
  return new Date(s * 1000).toISOString().slice(0, 10)
}

/** YYYY-MM-DD from an ISO timestamp, or null. */
export function dateFromIso(s: string | null | undefined): string | null {
  if (!s) return null
  const t = Date.parse(s)
  return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10)
}

/** Getro's snake_case enums ("on_site", "mid_senior") as plain words. */
function enumLabel(v: string | null | undefined): string | null {
  if (!v || /not_defined$/.test(v)) return null
  return v.replace(/_/g, "-")
}

// ---------------------------------------------------------------------------
// Wire shapes and contract results
// ---------------------------------------------------------------------------

/** One entry of jobs.found on /jobs - the fields this skill reads. */
export interface GetroJob {
  id: number
  title: string | null
  slug: string | null
  url: string | null // the employer's own posting (or the board page for board-hosted jobs)
  createdAt: number | null // epoch seconds
  locations: string[] | null
  searchableLocations: string[] | null
  workMode: string | null
  seniority: string | null
  skills: string[] | null
  source: string | null
  organization: { name: string | null; slug: string | null } | null
}

/** jobs.currentJob on a detail page - the fields this skill reads. */
export interface GetroJobDetail {
  id: number | string
  title: string | null
  slug: string | null
  url: string | null
  description: string | null
  postedAt: string | null
  expiresAt: string | null
  status: string | null
  employmentTypes: string[] | null
  locations: Array<{ name?: string | null }> | null
  workMode?: string | null
  seniority?: string | null
  compensationAmountMinCents: number | null
  compensationAmountMaxCents: number | null
  compensationCurrency: string | null
  compensationPeriod: string | null
  organization: { name: string | null; slug?: string | null; domain?: string | null } | null
}

/** A search result in the portal-skill contract shape (plus PhotonJobs extras). */
export interface JobResult {
  id: string
  title: string
  company: string | null
  location: string | null
  date: string | null // added to the board
  url: string // the PhotonJobs page
  apply_url: string | null // the employer's own posting
  work_mode: string | null
  seniority: string | null
  skills: string[]
}

export function toResult(j: GetroJob): JobResult {
  const id = String(j.id)
  return {
    id,
    title: cleanTitle(j.title),
    company: j.organization?.name?.trim() || null,
    location: j.locations?.length ? j.locations.join("; ") : null,
    date: dateFromEpochSeconds(j.createdAt),
    url: boardUrl(j.organization?.slug, j.slug, id),
    apply_url: j.url?.trim() || null,
    work_mode: enumLabel(j.workMode),
    seniority: enumLabel(j.seniority),
    skills: j.skills ?? [],
  }
}

export interface JobDetailResult extends JobResult {
  description: string | null
  status: string | null
  expires: string | null
  employment_types: string[]
  salary: string | null
}

function formatSalary(j: GetroJobDetail): string | null {
  const min = j.compensationAmountMinCents
  const max = j.compensationAmountMaxCents
  if (min == null && max == null) return null
  const cur = j.compensationCurrency ? `${j.compensationCurrency} ` : ""
  const per = enumLabel(j.compensationPeriod)
  const amount = (c: number) => Math.round(c / 100).toLocaleString("en-US")
  const range = min != null && max != null ? `${amount(min)}–${amount(max)}` : amount((min ?? max) as number)
  return `${cur}${range}${per ? `/${per}` : ""}`
}

export function toDetail(j: GetroJobDetail): JobDetailResult {
  const id = String(j.id)
  const locations = (j.locations ?? []).map((l) => l.name?.trim()).filter((s): s is string => !!s)
  return {
    id,
    title: cleanTitle(j.title),
    company: j.organization?.name?.trim() || null,
    location: locations.length ? locations.join("; ") : null,
    date: dateFromIso(j.postedAt),
    url: boardUrl(j.organization?.slug, j.slug, id),
    apply_url: j.url?.trim() || null,
    work_mode: enumLabel(j.workMode ?? null),
    seniority: enumLabel(j.seniority ?? null),
    skills: [],
    description: cleanHtml(j.description),
    status: j.status || null,
    expires: dateFromIso(j.expiresAt),
    employment_types: (j.employmentTypes ?? []).map((t) => enumLabel(t)).filter((s): s is string => !!s),
    salary: formatSalary(j),
  }
}
