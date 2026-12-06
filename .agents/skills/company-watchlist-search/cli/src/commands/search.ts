import { ADAPTERS } from "../adapters.js"
import {
  fold,
  locationMatches,
  mapPool,
  parseQuery,
  queryMatches,
  writeError,
  type Company,
  type Job,
} from "../helpers.js"

export interface SearchOpts {
  query?: string
  location: string // "nl" | "all" | free text
  companies: Company[]
  jobage?: number
  match: "title" | "full"
  page: number
  limit?: number
  format: "json" | "table" | "plain"
}

/** Results per --page when --limit is not given. The boards are fetched whole, so paging is client-side. */
export const PAGE_SIZE = 50
const CONCURRENCY = 6

type PublicJob = Omit<Job, "_text" | "_minAgeDays">

function publicJob(j: Job): PublicJob {
  const { _text, _minAgeDays, ...rest } = j
  return rest
}

function ageOk(j: Job, jobage: number | undefined, now: Date): boolean {
  if (jobage === undefined) return true
  if (j._minAgeDays !== undefined) return j._minAgeDays <= jobage
  // Undated postings stay in: /scrape flags them "date unknown" rather than
  // dropping a live job because its board omits the field.
  if (!j.date) return true
  const age = (now.getTime() - new Date(`${j.date}T00:00:00Z`).getTime()) / 86400000
  return age <= jobage + 1 // +1: a date-only value from "today" in another timezone
}

function renderTable(jobs: PublicJob[]): string {
  if (jobs.length === 0) return "No results."
  const header = `${"COMPANY".padEnd(22)} ${"TITLE".padEnd(50)} ${"LOCATION".padEnd(26)} DATE`
  const rows = jobs.map(
    (j) =>
      `${j.company.slice(0, 22).padEnd(22)} ${j.title.slice(0, 50).padEnd(50)} ${(j.location || "—").slice(0, 26).padEnd(26)} ${j.date || "—"}`,
  )
  return [header, "-".repeat(header.length), ...rows].join("\n")
}

export async function runSearch(opts: SearchOpts): Promise<number> {
  const now = new Date()
  const alternatives = parseQuery(opts.query)
  const errors: { company: string; error: string }[] = []
  const truncated: string[] = []

  const perBoard = await mapPool(opts.companies, CONCURRENCY, async (c) => {
    try {
      const res = await ADAPTERS[c.ats].list(c, { location: opts.location })
      if (res.truncated) truncated.push(c.id)
      return res.jobs.filter((j) => {
        if (c.department && !fold(j.department ?? "").includes(fold(c.department))) return false
        // A board that filtered to the Netherlands server-side can report
        // "3 Locations" for a multi-site posting; trust its filter.
        const locOk = res.serverFilteredNL && fold(opts.location) === "nl" ? true : locationMatches(opts.location, j.location)
        if (!locOk) return false
        const haystack = [j.title, j.department, opts.match === "full" ? j._text : null].filter(Boolean).join(" \n ")
        return queryMatches(alternatives, haystack) && ageOk(j, opts.jobage, now)
      })
    } catch (e) {
      errors.push({ company: c.id, error: e instanceof Error ? e.message : String(e) })
      return [] as Job[]
    }
  })

  if (errors.length === opts.companies.length && opts.companies.length > 0) {
    writeError(
      `every board failed: ${errors.map((e) => `${e.company}: ${e.error}`).join("; ")}`,
      "SEARCH_FAILED",
    )
    return 1
  }

  // Newest first; undated postings last, then alphabetical so output is stable.
  const all = perBoard
    .flat()
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.company.localeCompare(b.company) || a.title.localeCompare(b.title))
  // --limit is the page size when given: every page re-fetches the boards, so
  // one call with a large --limit beats paging through them.
  const size = opts.limit ?? PAGE_SIZE
  const start = (opts.page - 1) * size
  const results = all.slice(start, start + size).map(publicJob)

  if (opts.format === "table") {
    process.stdout.write(renderTable(results) + "\n")
    if (errors.length) process.stdout.write(`\n(${errors.length} board(s) failed: ${errors.map((e) => e.company).join(", ")})\n`)
  } else if (opts.format === "plain") {
    process.stdout.write(
      results
        .map((j) => `${j.title}\n  ${j.company} · ${j.location || "—"} · ${j.date || "—"}\n  id: ${j.id}\n  ${j.url}`)
        .join("\n\n") + "\n",
    )
  } else {
    process.stdout.write(
      JSON.stringify(
        {
          meta: {
            count: results.length,
            page: opts.page,
            total: all.length,
            companiesQueried: opts.companies.length,
            location: opts.location,
            errors,
            truncated,
          },
          results,
        },
        null,
        2,
      ) + "\n",
    )
  }
  return 0
}
