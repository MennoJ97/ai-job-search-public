// Data source: the public JSON API behind the EURES job-search SPA
// (europa.eu/eures/portal/jv-se). Reads are unauthenticated; the European Labour
// Authority's legal notice authorises re-use with ELA acknowledged as the source.
// Like freehire-search there is no markup to parse: we POST a search criteria
// object, GET a vacancy by id, and reshape the JSON into the portal-skill
// contract's result fields.
//
// Politeness is part of the contract here, not an afterthought: europa.eu's
// robots.txt sets `Crawl-delay: 10`, and the EC edge answers a burst of API calls
// by redirecting every /eures/api/ request to sorry.ec.europa.eu for several
// minutes. So every request waits for a 10 s gap since the previous one - across
// processes, via a timestamp file - and a sorry-page redirect fails at once with
// RATE_LIMITED instead of being retried into a longer block.

import { mkdirSync, readFileSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

export const API_BASE = "https://europa.eu/eures/api/jv-searchengine/public"
export const PORTAL_BASE = "https://europa.eu/eures/portal/jv-se"

const UA = "Mozilla/5.0 (compatible; eures-cli/1.0)"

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
// Throttle: honour europa.eu's `Crawl-delay: 10` across CLI invocations
// ---------------------------------------------------------------------------

const CRAWL_DELAY_MS = 10_000
let crawlDelayMs = CRAWL_DELAY_MS

/** Tests stub fetch and have no server to be polite to; they lower the gap here. */
export function setCrawlDelayForTests(ms: number): void {
  crawlDelayMs = ms
}

const STAMP_DIR = join(tmpdir(), "eures-cli")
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

/**
 * Wait until `crawlDelayMs` has passed since the last request any eures-cli
 * process made, then record this one. /scrape runs several searches back to
 * back as separate processes, so an in-memory timer alone would not space them.
 */
async function throttle(): Promise<void> {
  if (crawlDelayMs <= 0) return
  const wait = readStamp() + crawlDelayMs - Date.now()
  if (wait > 0) await sleep(Math.min(wait, crawlDelayMs))
  writeStamp(Date.now())
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

// ---------------------------------------------------------------------------
// Fetch with backoff
// ---------------------------------------------------------------------------

// The most one request sleeps across all its retries (on top of the crawl delay).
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

/** True when a redirect points at the EC's throttling page. */
export function isSorryRedirect(location: string | null): boolean {
  if (!location) return false
  try {
    return new URL(location).hostname.toLowerCase() === "sorry.ec.europa.eu"
  } catch {
    return /sorry\.ec\.europa\.eu/i.test(location)
  }
}

const RATE_LIMITED_MESSAGE =
  "EURES redirected to its throttling page (sorry.ec.europa.eu): the EC edge is rate-limiting this IP. " +
  "Wait 10-15 minutes before the next call and keep volume low; do not retry in a loop."

/**
 * Call the EURES API and parse its JSON. Retries 429/5xx with exponential backoff
 * and jitter (max 6 retries, honouring Retry-After within RETRY_BUDGET_MS);
 * returns null on a 404. A redirect to sorry.ec.europa.eu throws RATE_LIMITED
 * immediately - retrying is what extends that block.
 */
export async function apiRequest<T>(path: string, body?: unknown): Promise<T | null> {
  const url = `${API_BASE}${path}`
  const maxRetries = 6
  let delay = 500
  let waited = 0

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    await throttle()
    let response: Response
    try {
      response = await fetch(url, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "User-Agent": UA,
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(20_000),
      })
    } catch (e) {
      throw new CliError(
        `could not reach the EURES API (${e instanceof Error ? e.message : String(e)})`,
        "NETWORK_ERROR",
      )
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("Location")
      if (isSorryRedirect(location)) throw new CliError(RATE_LIMITED_MESSAGE, "RATE_LIMITED")
      throw new CliError(`EURES API answered an unexpected redirect (${response.status} to ${location ?? "?"})`, "BAD_RESPONSE")
    }

    if (response.status === 429 || response.status >= 500) {
      if (attempt === maxRetries) {
        throw new CliError(`EURES API request failed: ${response.status} ${response.statusText}`, "HTTP_ERROR")
      }
      const backoff = delay + Math.floor(Math.random() * 500)
      const wait = Math.max(backoff, retryAfterMs(response.headers.get("Retry-After")) ?? 0)
      if (waited + wait > RETRY_BUDGET_MS) {
        throw new CliError(
          `EURES API request failed: ${response.status} ${response.statusText}; ` +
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
      throw new CliError(`EURES API request failed: ${response.status} ${response.statusText}`, "HTTP_ERROR")
    }
    const parsed = (await response.json().catch(() => null)) as T | null
    if (parsed === null) throw new CliError("EURES API returned an unparseable response body", "BAD_RESPONSE")
    return parsed
  }
  throw new CliError("EURES API request failed after retries", "HTTP_ERROR")
}

// ---------------------------------------------------------------------------
// Ids, origins, locations
// ---------------------------------------------------------------------------

// EURES connection point 42 is UWV's werk.nl: every vacancy it sends carries a
// documentId of the form WERKNL<number>. Other connection points are labelled
// by number only - their owners are not documented in the API.
const ORIGINS: Record<string, string> = { "42": "werk.nl" }

/**
 * The connection point (data origin) a vacancy id encodes. A EURES id is the
 * base64 (unpadded) of "<reference> <connectionPointId>", so the origin is known
 * from a search hit without fetching its detail. Null for an undecodable id.
 */
export function connectionPoint(id: string): string | null {
  try {
    const padded = id.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (id.length % 4)) % 4)
    const decoded = Buffer.from(padded, "base64").toString("utf8")
    const m = /^[\x21-\x7e]{4,} (\d+)$/.exec(decoded)
    return m ? m[1] : null
  } catch {
    return null
  }
}

/** Human label for a connection point: "werk.nl" for 42, else "eures-cp-<n>". */
export function originLabel(cp: string | null): string | null {
  if (!cp) return null
  return ORIGINS[cp] ?? `eures-cp-${cp}`
}

/** A EURES id must decode to "<reference> <connectionPoint>"; anything else is not one. */
export function isEuresId(id: string): boolean {
  return /^[A-Za-z0-9_-]{16,}$/.test(id) && connectionPoint(id) !== null
}

/**
 * The vacancy id from a bare id or a portal URL
 * (https://europa.eu/eures/portal/jv-se/jv-details/<id>?lang=en). A URL on any
 * other host or path is rejected rather than reduced to its last segment.
 */
export function normalizeId(input: string): string | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  if (/^https?:\/\//i.test(trimmed) || /^europa\.eu\//i.test(trimmed)) {
    let parsed: URL
    try {
      parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
    } catch {
      return null
    }
    if (parsed.hostname.toLowerCase() !== "europa.eu") return null
    const m = parsed.pathname.match(/^\/eures\/portal\/jv-se\/jv-details\/([A-Za-z0-9_-]+)\/?$/)
    return m && isEuresId(m[1]) ? m[1] : null
  }
  return isEuresId(trimmed) ? trimmed : null
}

export function portalUrl(id: string): string {
  return `${PORTAL_BASE}/jv-details/${id}?lang=en`
}

// NUTS 2024 labels for the Netherlands, as the EURES portal names them
// (shared-data i18n keys global.nuts.NL*). Provinces are NUTS-2, the regions
// inside them NUTS-3; the API reports a vacancy's location at NUTS-3.
export const NL_NUTS: Record<string, string> = {
  NL11: "Groningen", NL111: "East Groningen", NL112: "Delfzijl and surroundings", NL113: "Rest of Groningen",
  NL114: "East Groningen", NL115: "Rest of Groningen",
  NL12: "Friesland", NL124: "North Friesland", NL125: "Southwest Friesland", NL126: "Southeast Friesland",
  NL127: "North Friesland", NL128: "Southwest Friesland",
  NL13: "Drenthe", NL131: "North Drenthe", NL132: "Southeast Drenthe", NL133: "Southwest Drenthe",
  NL21: "Overijssel", NL211: "North Overijssel", NL212: "Southwest Overijssel", NL213: "Twente",
  NL22: "Gelderland", NL221: "Veluwe", NL224: "Southwest Gelderland", NL225: "Achterhoek", NL226: "Arnhem-Nijmegen",
  NL23: "Flevoland", NL230: "Flevoland",
  NL32: "North Holland", NL321: "Kop van North Holland", NL323: "IJmond", NL325: "Zaanstreek",
  NL327: "Gooi and Vechtstreek", NL328: "Alkmaar and surroundings", NL329: "Greater Amsterdam",
  NL32A: "Greater Haarlem", NL32B: "Greater Amsterdam",
  NL34: "Zeeland", NL341: "Zeeland Flanders", NL342: "Other Zeeland",
  NL35: "Utrecht", NL350: "Utrecht",
  NL36: "South Holland", NL361: "The Hague agglomeration", NL362: "Delft and Westland",
  NL363: "Leiden and Bollenstreek", NL364: "Southeast South Holland", NL365: "East South Holland",
  NL366: "Greater Rotterdam",
  NL41: "North Brabant", NL411: "West North Brabant", NL412: "Central North Brabant",
  NL413: "Northeast North Brabant", NL414: "Southeast North Brabant", NL415: "Central North Brabant",
  NL416: "Northeast North Brabant",
  NL42: "Limburg", NL421: "North Limburg", NL422: "Central Limburg", NL423: "South Limburg",
}

// --location accepts a province name (English or Dutch) or its NUTS-2 code.
// These are the codes the search's POSITION_LOCATION facet lists for NL.
export const PROVINCES: Record<string, string> = {
  groningen: "nl11",
  friesland: "nl12", fryslan: "nl12",
  drenthe: "nl13",
  overijssel: "nl21",
  gelderland: "nl22",
  flevoland: "nl23",
  "noord-holland": "nl32", "north-holland": "nl32",
  zeeland: "nl34",
  utrecht: "nl35",
  "zuid-holland": "nl36", "south-holland": "nl36",
  "noord-brabant": "nl41", "north-brabant": "nl41", brabant: "nl41",
  limburg: "nl42",
}

const PROVINCE_CODES = new Set(Object.values(PROVINCES))

/**
 * Map one --location item to a EURES location code: "nl" / "netherlands" for
 * the whole country, a province name, or a NUTS-2 code (nl35). Null if unknown.
 */
export function locationCode(raw: string): string | null {
  const key = raw.trim().toLowerCase().replace(/\s+/g, "-")
  if (["nl", "netherlands", "nederland", "the-netherlands"].includes(key)) return "nl"
  if (PROVINCES[key]) return PROVINCES[key]
  if (PROVINCE_CODES.has(key)) return key
  return null
}

/** "Utrecht (NL350)"-style label for a locationMap, e.g. {NL: ["NL350"]}. */
export function formatLocation(map: Record<string, Array<string | null>> | null | undefined): string | null {
  if (!map) return null
  const parts: string[] = []
  for (const [country, regions] of Object.entries(map)) {
    const named = (regions ?? []).filter((r): r is string => !!r)
    if (named.length === 0) {
      parts.push(country)
      continue
    }
    for (const r of named) {
      const label = NL_NUTS[r.toUpperCase()]
      parts.push(label ? `${label} (${r.toUpperCase()})` : `${country} ${r.toUpperCase()}`)
    }
  }
  return parts.length ? parts.join("; ") : null
}

/** YYYY-MM-DD (UTC) from an epoch-ms timestamp, or null. */
export function isoDate(ms: number | null | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return null
  return new Date(ms).toISOString().slice(0, 10)
}

// ---------------------------------------------------------------------------
// Text cleaning
// ---------------------------------------------------------------------------

function numericEntity(cp: number): string {
  return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ""
}

// Named entities that show up in Dutch postings, beyond the XML five.
const NAMED: Record<string, string> = {
  eacute: "é", euml: "ë", egrave: "è", iuml: "ï", ouml: "ö", uuml: "ü", auml: "ä",
  euro: "€", ndash: "–", mdash: "—", hellip: "…", bull: "•",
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
 * A EURES description (HTML from werk.nl, or plain text with newlines from other
 * sources) as readable text: block tags become line breaks, list items get a
 * bullet, entities are decoded and whitespace collapsed. Null when empty.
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
    // werk.nl wraps each bullet as <li><p>..</p></li>: pull the text up to its
    // dash and drop the blank line the closing tags leave between bullets.
    .replace(/^-\n+/gm, "- ")
    .replace(/\n{2,}(?=- )/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
  return text || null
}

/** Title text: entities decoded, whitespace collapsed. */
export function cleanTitle(title: string | null | undefined): string {
  return decodeHtmlEntities(title ?? "").replace(/\s+/g, " ").trim() || "(untitled)"
}

// ---------------------------------------------------------------------------
// Wire shapes and contract results
// ---------------------------------------------------------------------------

/** One hit of POST /jv-search/search - the fields this skill reads. */
export interface EuresSearchHit {
  id: string
  title: string | null
  description: string | null
  creationDate: number | null
  lastModificationDate: number | null
  numberOfPosts: number | null
  locationMap: Record<string, Array<string | null>> | null
  euresFlag: boolean | null
  positionScheduleCodes: string[] | null
  positionOfferingCode: string | null
  employer: { name: string | null; website?: string | null } | null
  availableLanguages: string[] | null
}

export interface EuresSearchResponse {
  numberRecords: number
  jvs: EuresSearchHit[]
  facets?: Record<string, { facetEntriesList?: Array<{ code: string; count: number }> }>
}

/**
 * Totals per data origin for the whole query (not just this page), from the
 * CONNECTION_POINT_ID facet: e.g. { "werk.nl": 3160, "eures-cp-3": 6 }.
 */
export function originCounts(res: EuresSearchResponse): Record<string, number> | null {
  const entries = res.facets?.CONNECTION_POINT_ID?.facetEntriesList
  if (!Array.isArray(entries)) return null
  const out: Record<string, number> = {}
  for (const e of entries.filter((x) => x.count > 0).sort((a, b) => b.count - a.count)) {
    out[originLabel(String(e.code)) ?? String(e.code)] = e.count
  }
  return out
}

/** A search result in the portal-skill contract shape (plus EURES extras). */
export interface JobResult {
  id: string
  title: string
  company: string | null
  location: string | null
  date: string | null // first published on EURES
  updated: string | null // last modified (werk.nl refreshes this on repost)
  url: string
  origin: string | null // "werk.nl" or "eures-cp-<n>"
  contract: string | null
  schedule: string | null
  language: string | null
  description: string | null
}

export function toResult(h: EuresSearchHit): JobResult {
  const cp = connectionPoint(h.id)
  return {
    id: h.id,
    title: cleanTitle(h.title),
    company: h.employer?.name?.trim() || null,
    location: formatLocation(h.locationMap),
    date: isoDate(h.creationDate),
    updated: isoDate(h.lastModificationDate),
    url: portalUrl(h.id),
    origin: originLabel(cp),
    contract: h.positionOfferingCode || null,
    schedule: h.positionScheduleCodes?.length ? h.positionScheduleCodes.join(", ") : null,
    language: h.availableLanguages?.[0] ?? null,
    description: cleanHtml(h.description),
  }
}

/** GET /jv/id/<id> - the fields this skill reads. */
export interface EuresVacancy {
  id: string
  documentId: string | null
  connectionPointId: string | number | null
  creationDate: number | null
  lastModificationDate: number | null
  preferredLanguage: string | null
  jvProfiles: Record<string, EuresProfile>
}

export interface EuresProfile {
  title: string | null
  description: string | null
  numberOfPosts?: number | null
  positionOfferingCode?: string | null
  positionScheduleCodes?: string[] | null
  workingLanguageCodes?: string[] | null
  employer?: { name?: string | null; website?: string | null } | null
  locations?: Array<{
    countryCode?: string | null
    region?: string | null
    cityName?: string | null
    postalCode?: string | null
  }> | null
  offeredRemunerationPackage?: {
    salaries?: Array<{
      minimumSalary?: number | null
      maximumSalary?: number | null
      referenceSalary?: number | null
      currencyCode?: string | null
      payingIntervalCode?: string | null
    }> | null
  } | null
  applicationInstructions?: string[] | null
  personContacts?: Array<{
    communications?: { webProfiles?: Array<{ uri?: string | null }> | null } | null
  }> | null
  lastApplicationDate?: number | null
  requiredEducationLevelCode?: string | number | null
}

export interface JobDetailResult extends JobResult {
  source_reference: string | null // e.g. WERKNL71764382
  deadline: string | null
  salary: string | null
  working_languages: string[]
  apply_url: string | null
  application_methods: string[]
}

/** Title-case a city the API sends in capitals ("UTRECHT" -> "Utrecht"). */
function cityCase(city: string): string {
  if (city !== city.toUpperCase()) return city
  return city.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, sep, ch) => sep + ch.toUpperCase())
}

function detailLocation(p: EuresProfile): string | null {
  const parts = (p.locations ?? []).map((l) => {
    const city = l.cityName?.trim() ? cityCase(l.cityName.trim()) : null
    const region = l.region ? NL_NUTS[l.region.toUpperCase()] ?? l.region.toUpperCase() : null
    const country = l.countryCode?.toUpperCase() ?? null
    return [city, region && region !== city ? region : null, country].filter(Boolean).join(", ")
  })
  const joined = parts.filter(Boolean).join("; ")
  return joined || null
}

function formatSalary(p: EuresProfile): string | null {
  const s = p.offeredRemunerationPackage?.salaries?.find(
    (x) => x.minimumSalary != null || x.maximumSalary != null || x.referenceSalary != null,
  )
  if (!s) return null
  const cur = s.currencyCode ? `${s.currencyCode} ` : ""
  const per = s.payingIntervalCode ? `/${s.payingIntervalCode}` : ""
  if (s.minimumSalary != null && s.maximumSalary != null) return `${cur}${s.minimumSalary}–${s.maximumSalary}${per}`
  if (s.minimumSalary != null || s.maximumSalary != null) return `${cur}${s.minimumSalary ?? s.maximumSalary}${per}`
  return `${cur}${s.referenceSalary}${per} (reference)`
}

/**
 * The profile to show: English when the vacancy has one, else its preferred
 * language, else whichever exists. werk.nl vacancies are Dutch-only.
 */
export function pickProfile(v: EuresVacancy): { lang: string; profile: EuresProfile } | null {
  const langs = Object.keys(v.jvProfiles ?? {})
  if (langs.length === 0) return null
  const lang = langs.includes("en") ? "en" : v.preferredLanguage && langs.includes(v.preferredLanguage) ? v.preferredLanguage : langs[0]
  return { lang, profile: v.jvProfiles[lang] }
}

/**
 * Reshape a vacancy into the detail result. Contact persons' names, phone
 * numbers and addresses are deliberately not carried over: only the
 * application link leaves the CLI.
 */
export function toDetail(v: EuresVacancy): JobDetailResult | null {
  const picked = pickProfile(v)
  if (!picked) return null
  const { lang, profile: p } = picked
  const cp = v.connectionPointId != null ? String(v.connectionPointId) : connectionPoint(v.id)
  const applyUrl =
    (p.personContacts ?? [])
      .flatMap((c) => c.communications?.webProfiles ?? [])
      .map((w) => w.uri?.trim())
      .find((u): u is string => !!u && /^https?:\/\//i.test(u)) ?? null
  return {
    id: v.id,
    title: cleanTitle(p.title),
    company: p.employer?.name?.trim() || null,
    location: detailLocation(p),
    date: isoDate(v.creationDate),
    updated: isoDate(v.lastModificationDate),
    url: portalUrl(v.id),
    origin: originLabel(cp),
    contract: p.positionOfferingCode || null,
    schedule: p.positionScheduleCodes?.length ? p.positionScheduleCodes.join(", ") : null,
    language: lang,
    description: cleanHtml(p.description),
    source_reference: v.documentId || null,
    deadline: isoDate(p.lastApplicationDate),
    salary: formatSalary(p),
    working_languages: p.workingLanguageCodes ?? [],
    apply_url: applyUrl,
    application_methods: (p.applicationInstructions ?? [])
      .flatMap((s) => s.split(","))
      .map((s) => s.trim())
      .filter(Boolean),
  }
}
