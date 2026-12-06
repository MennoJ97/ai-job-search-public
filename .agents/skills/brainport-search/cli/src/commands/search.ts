import {
  API_PAGE_SIZE,
  CliError,
  fetchVacancies,
  loadWidgetConfig,
  toResult,
  writeError,
  type FilterValue,
  type JobResult,
} from "../helpers.js"

export interface SearchOpts {
  query?: string
  locations: string[] // place names, OR-ed, matched by the API (case-insensitive, exact)
  regions: number[] // segment ids, OR-ed
  language?: "en" | "nl"
  remote: boolean
  jobage?: number
  page: number
  limit: number
  format: "json" | "table" | "plain"
}

/** The filter object for one search, in the widget's key names. */
export function searchFilter(opts: SearchOpts): Record<string, FilterValue> {
  const filter: Record<string, FilterValue> = {}
  if (opts.query) filter.searchTerm = opts.query
  if (opts.language) filter.language = opts.language
  if (opts.locations.length) filter.location = opts.locations
  if (opts.regions.length) filter.segment = opts.regions
  if (opts.remote) filter.location_remote_possible = 1
  return filter
}

/** Drop results dated more than `days` days ago (UTC date compare). */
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
    { header: "LOCATION", width: 16, cell: (r) => r.location ?? "—" },
    { header: "DATE", width: 10, cell: (r) => r.date ?? "—" },
    { header: "LANG", width: 4, cell: (r) => r.language ?? "—" },
    { header: "SOURCE", width: 18, cell: (r) => r.source ?? "—" },
    { header: "ID", width: 32, cell: (r) => r.id },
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
        `  ${r.company ?? "—"} · ${r.location ?? "—"} · ${r.date ?? "—"} · ${r.language ?? "—"}` +
          `${r.contract_type ? ` · ${r.contract_type}` : ""}${r.salary ? ` · ${r.salary}` : ""}`,
        `  id: ${r.id}`,
        `  ${r.url ?? "(no source URL)"}`,
      ].join("\n"),
    )
    .join("\n\n")
}

export async function runSearch(opts: SearchOpts): Promise<number> {
  try {
    const cfg = await loadWidgetConfig()
    // Always ask for a full page: --jobage then filters 100 rows, not --limit rows.
    const res = await fetchVacancies(cfg, { page: opts.page, per_page: API_PAGE_SIZE }, searchFilter(opts))
    const rows = withinJobage(res.data.map(toResult), opts.jobage).slice(0, opts.limit)

    if (opts.format === "table") {
      process.stdout.write(renderTable(rows) + "\n")
    } else if (opts.format === "plain") {
      process.stdout.write(renderPlain(rows) + "\n")
    } else {
      const meta = {
        count: rows.length,
        page: opts.page,
        last_page: res.meta.last_page,
        // Matches for the API filters, before --jobage and --limit.
        total: res.meta.total,
        more_pages: opts.page < res.meta.last_page,
        source: "Brainport Eindhoven job list (brainporteindhoven.com, partout.dev data platform)",
      }
      process.stdout.write(JSON.stringify({ meta, results: rows }, null, 2) + "\n")
    }
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), e instanceof CliError ? e.code : "SEARCH_FAILED")
    return 1
  }
}
