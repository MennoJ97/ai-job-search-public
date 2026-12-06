import {
  apiRequest,
  CliError,
  originCounts,
  toResult,
  writeError,
  type EuresSearchResponse,
  type JobResult,
} from "../helpers.js"

const SEARCH_PATH = "/jv-search/search"

// The API pages server-side; the CLI always asks for the largest page the portal
// offers (10/25/50) so one request covers a /scrape query, then --limit caps the
// output client-side. Fewer, larger requests suit a 10 s crawl delay.
export const PAGE_SIZE = 50

export type SortOrder = "relevance" | "recent"
export type KeywordField = "everywhere" | "title"

export interface SearchOpts {
  query?: string
  field: KeywordField
  locations: string[] // EURES location codes: "nl" or NUTS-2 like "nl35"
  jobage?: number
  page: number
  limit: number
  sort?: SortOrder
  format: "json" | "table" | "plain"
  includeDescription: boolean
}

// EURES's publicationPeriod buckets, smallest first. They filter on a vacancy's
// LAST MODIFICATION date, which werk.nl bumps on every repost - so they are only a
// coarse pre-filter, and --jobage is applied exactly on `date` client-side.
const PERIODS: Array<[number, string]> = [
  [1, "LAST_DAY"],
  [3, "LAST_THREE_DAYS"],
  [7, "LAST_WEEK"],
  [30, "LAST_MONTH"],
]

/** The narrowest publication period that still covers `days`, or null above 30. */
export function publicationPeriod(days: number | undefined): string | null {
  if (!days) return null
  for (const [limit, code] of PERIODS) if (days <= limit) return code
  return null
}

/** The criteria object the EURES search SPA posts, with every facet left open. */
export function buildBody(opts: SearchOpts): Record<string, unknown> {
  const sort = opts.sort ?? (opts.query ? "relevance" : "recent")
  return {
    resultsPerPage: PAGE_SIZE,
    page: opts.page,
    sortSearch: sort === "relevance" ? "BEST_MATCH" : "MOST_RECENT",
    keywords: opts.query
      ? [{ keyword: opts.query, specificSearchCode: opts.field === "title" ? "TITLE" : "EVERYWHERE" }]
      : [],
    publicationPeriod: publicationPeriod(opts.jobage),
    occupationUris: [],
    skillUris: [],
    requiredExperienceCodes: [],
    positionScheduleCodes: [],
    sectorCodes: [],
    educationAndQualificationLevelCodes: [],
    educationGroupCodes: [],
    positionOfferingCodes: [],
    locationCodes: opts.locations.length ? opts.locations : ["nl"],
    euresFlagCodes: [],
    otherBenefitsCodes: [],
    requiredLanguages: [],
    advSearchRequiredLanguages: [],
    minNumberPost: null,
    sessionId: "eures-cli",
    requestLanguage: "en",
  }
}

/** Drop results first published more than `days` days ago (UTC date compare). */
export function withinJobage(rows: JobResult[], days: number | undefined, now = Date.now()): JobResult[] {
  if (!days) return rows
  const cutoff = new Date(now - days * 86_400_000).toISOString().slice(0, 10)
  return rows.filter((r) => r.date !== null && r.date >= cutoff)
}

function renderTable(rows: JobResult[]): string {
  if (rows.length === 0) return "No results."
  const columns: Array<{ header: string; width: number; cell: (r: JobResult) => string }> = [
    { header: "TITLE", width: 44, cell: (r) => r.title },
    { header: "COMPANY", width: 24, cell: (r) => r.company ?? "—" },
    { header: "LOCATION", width: 32, cell: (r) => r.location ?? "—" },
    { header: "DATE", width: 10, cell: (r) => r.date ?? "—" },
    { header: "ORIGIN", width: 11, cell: (r) => r.origin ?? "—" },
    // The id is never truncated: a cut id cannot be passed to `detail`.
    { header: "ID", width: Math.max(2, ...rows.map((r) => r.id.length)), cell: (r) => r.id },
  ]
  const row = (cells: string[]) => cells.map((c, i) => c.slice(0, columns[i].width).padEnd(columns[i].width)).join("  ")
  const header = row(columns.map((c) => c.header))
  return [header, "-".repeat(header.length), ...rows.map((r) => row(columns.map((c) => c.cell(r))))].join("\n")
}

function renderPlain(rows: JobResult[]): string {
  if (rows.length === 0) return "No results."
  return rows
    .map((r) =>
      [
        r.title,
        `  ${r.company ?? "—"} · ${r.location ?? "—"} · ${r.date ?? "—"} · via ${r.origin ?? "?"}`,
        `  id: ${r.id}`,
        `  ${r.url}`,
      ].join("\n"),
    )
    .join("\n\n")
}

export async function runSearch(opts: SearchOpts): Promise<number> {
  try {
    const res = await apiRequest<EuresSearchResponse>(SEARCH_PATH, buildBody(opts))
    if (!res) throw new CliError(`${SEARCH_PATH} not found - the EURES search API has moved`, "SEARCH_FAILED")
    if (!Array.isArray(res.jvs)) throw new CliError("EURES search response has no jvs array", "BAD_RESPONSE")

    let rows = withinJobage(res.jvs.map(toResult), opts.jobage).slice(0, opts.limit)
    if (!opts.includeDescription) rows = rows.map((r) => ({ ...r, description: null }))

    if (opts.format === "table") {
      process.stdout.write(renderTable(rows) + "\n")
    } else if (opts.format === "plain") {
      process.stdout.write(renderPlain(rows) + "\n")
    } else {
      const meta = {
        count: rows.length,
        page: opts.page,
        page_size: PAGE_SIZE,
        total: res.numberRecords ?? null,
        origins: originCounts(res),
        source: "EURES (European Labour Authority)",
      }
      process.stdout.write(JSON.stringify({ meta, results: rows }, null, 2) + "\n")
    }
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), e instanceof CliError ? e.code : "SEARCH_FAILED")
    return 1
  }
}
