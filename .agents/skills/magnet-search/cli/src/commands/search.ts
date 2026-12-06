import {
  cityTerms,
  CliError,
  loadFeed,
  matchesCity,
  matchesQuery,
  parseFeed,
  parseQuery,
  sinceFor,
  toResult,
  writeError,
  type JobResult,
  type MagnetJob,
} from "../helpers.js"

export interface SearchOpts {
  query?: string
  titleOnly: boolean
  locations: string[] // raw --location terms (cities)
  country: string | null // upper-case ISO code, or null for any
  types: string[] // feed tag values, e.g. JOB, TRAINEESHIP; empty = all
  functions: string[] // feed jobFunctions values; empty = all
  language: string | null
  remoteOnly: boolean
  jobage: number
  page: number
  limit: number
  format: "json" | "table" | "plain"
  includeDescription: boolean
}

/** Apply every client-side filter, newest first. */
export function filterJobs(jobs: MagnetJob[], opts: SearchOpts): MagnetJob[] {
  const groups = parseQuery(opts.query ?? "")
  const cities = cityTerms(opts.locations)
  return jobs
    .filter((j) => !opts.country || (j.location?.countryCode ?? "").toUpperCase() === opts.country)
    .filter((j) => matchesCity(j, cities))
    .filter((j) => opts.types.length === 0 || (j.tag != null && opts.types.includes(j.tag)))
    .filter((j) => opts.functions.length === 0 || (j.jobFunctions ?? []).some((f) => opts.functions.includes(f)))
    .filter((j) => !opts.language || j.language === opts.language)
    .filter((j) => !opts.remoteOnly || j.remote === true)
    .filter((j) =>
      matchesQuery(opts.titleOnly ? j.role ?? "" : [j.role, j.company, j.description].filter(Boolean).join(" \n "), groups),
    )
    .sort((a, b) => (b.timestamp ?? "").localeCompare(a.timestamp ?? ""))
}

function renderTable(rows: JobResult[]): string {
  if (rows.length === 0) return "No results."
  const columns: Array<{ header: string; width: number; cell: (r: JobResult) => string }> = [
    { header: "TITLE", width: 46, cell: (r) => r.title },
    { header: "COMPANY", width: 24, cell: (r) => r.company ?? "—" },
    { header: "LOCATION", width: 20, cell: (r) => r.location ?? "—" },
    { header: "DATE", width: 10, cell: (r) => r.date ?? "—" },
    { header: "TYPE", width: 11, cell: (r) => r.type ?? "—" },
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
        `  ${r.company ?? "—"} · ${r.location ?? "—"} · ${r.date ?? "—"} · ${r.type ?? "—"}${r.remote ? " · remote" : ""}`,
        `  id: ${r.id}`,
        `  ${r.url}`,
        ...(r.description ? [`  ${r.description}`] : []),
      ].join("\n"),
    )
    .join("\n\n")
}

export async function runSearch(opts: SearchOpts): Promise<number> {
  try {
    const since = sinceFor(opts.jobage)
    const feed = await loadFeed(since)
    const { jobs, skipped } = parseFeed(feed.text)
    if (jobs.length === 0 && feed.text.trim() !== "") {
      throw new CliError("jobs.ndjson held no parseable job records - the feed format changed", "BAD_RESPONSE")
    }

    const matched = filterJobs(jobs, opts)
    const start = (opts.page - 1) * opts.limit
    let rows = matched.slice(start, start + opts.limit).map(toResult)
    if (!opts.includeDescription) rows = rows.map((r) => ({ ...r, description: null }))

    if (opts.format === "table") {
      process.stdout.write(renderTable(rows) + "\n")
    } else if (opts.format === "plain") {
      process.stdout.write(renderPlain(rows) + "\n")
    } else {
      const meta = {
        count: rows.length,
        page: opts.page,
        page_size: opts.limit,
        total: matched.length,
        feed_jobs: jobs.length,
        feed_skipped: skipped,
        since,
        cached: feed.cached,
        source: "Magnet.me jobs feed (magnet.me/jobs.ndjson)",
      }
      process.stdout.write(JSON.stringify({ meta, results: rows }, null, 2) + "\n")
    }
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), e instanceof CliError ? e.code : "SEARCH_FAILED")
    return 1
  }
}
