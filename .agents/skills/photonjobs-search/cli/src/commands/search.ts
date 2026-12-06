import { CliError, extractJobsState, fetchPage, toResult, writeError, type GetroJob, type JobResult } from "../helpers.js"

// The board server-renders the first 20 matches of a query and nothing beyond:
// `?page=` is ignored, and paging in the browser goes through api.getro.com,
// which robots.txt disallows. So one request is the whole result set we can
// see; `meta.total` says how many matches exist in all.
export const SSR_PAGE_SIZE = 20

export interface SearchOpts {
  query?: string
  locations: string[] // lower-case substrings, OR-ed, matched client-side
  jobage?: number
  limit: number
  format: "json" | "table" | "plain"
}

export function searchPath(query: string | undefined): string {
  return query ? `/jobs?q=${encodeURIComponent(query)}` : "/jobs"
}

/**
 * Keep jobs whose location matches any --location term. Getro's
 * searchableLocations carries the city, province, country and "Europe", so
 * "eindhoven", "north brabant" and "netherlands" all work.
 */
export function matchesLocation(job: GetroJob, terms: string[]): boolean {
  if (terms.length === 0) return true
  const hay = [...(job.searchableLocations ?? []), ...(job.locations ?? [])].join(" | ").toLowerCase()
  return terms.some((t) => hay.includes(t))
}

/** Drop results added more than `days` days ago (UTC date compare). */
export function withinJobage(rows: JobResult[], days: number | undefined, now = Date.now()): JobResult[] {
  if (!days) return rows
  const cutoff = new Date(now - days * 86_400_000).toISOString().slice(0, 10)
  return rows.filter((r) => r.date !== null && r.date >= cutoff)
}

function renderTable(rows: JobResult[]): string {
  if (rows.length === 0) return "No results."
  const columns: Array<{ header: string; width: number; cell: (r: JobResult) => string }> = [
    { header: "TITLE", width: 46, cell: (r) => r.title },
    { header: "COMPANY", width: 24, cell: (r) => r.company ?? "—" },
    { header: "LOCATION", width: 26, cell: (r) => r.location ?? "—" },
    { header: "DATE", width: 10, cell: (r) => r.date ?? "—" },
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
        `  ${r.company ?? "—"} · ${r.location ?? "—"} · ${r.date ?? "—"}${r.seniority ? ` · ${r.seniority}` : ""}`,
        `  id: ${r.id}`,
        `  ${r.url}`,
        ...(r.apply_url && r.apply_url !== r.url ? [`  apply: ${r.apply_url}`] : []),
      ].join("\n"),
    )
    .join("\n\n")
}

export async function runSearch(opts: SearchOpts): Promise<number> {
  try {
    const html = await fetchPage(searchPath(opts.query))
    if (html === null) throw new CliError("/jobs not found - the PhotonJobs board has moved", "SEARCH_FAILED")
    const state = extractJobsState(html)
    if (!Array.isArray(state.found)) throw new CliError("board state has no jobs.found array", "BAD_RESPONSE")

    const matched = state.found.filter((j) => matchesLocation(j, opts.locations))
    const rows = withinJobage(matched.map(toResult), opts.jobage).slice(0, opts.limit)
    const total = typeof state.total === "number" ? state.total : null

    if (opts.format === "table") {
      process.stdout.write(renderTable(rows) + "\n")
    } else if (opts.format === "plain") {
      process.stdout.write(renderPlain(rows) + "\n")
    } else {
      const meta = {
        count: rows.length,
        page: 1,
        total,
        // True when the board holds more matches than the 20 it renders: narrow the query.
        truncated: total !== null && total > state.found.length,
        source: "PhotonJobs (find.photonjobs.nl, PhotonDelta)",
      }
      process.stdout.write(JSON.stringify({ meta, results: rows }, null, 2) + "\n")
    }
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), e instanceof CliError ? e.code : "SEARCH_FAILED")
    return 1
  }
}
