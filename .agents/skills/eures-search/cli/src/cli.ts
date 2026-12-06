#!/usr/bin/env bun
// Self-contained CLI for the EURES job-search API, scoped to Netherlands
// vacancies (which include every werk.nl / UWV vacancy, mirrored to EURES under
// Regulation (EU) 2016/589). Zero runtime dependencies: plain bun + fetch.
//
// Source: European Labour Authority (ELA), EURES portal - re-use authorised with
// ELA acknowledged as the source (eures.europa.eu/eures-legal-notice_en).

import { runSearch, type KeywordField, type SearchOpts, type SortOrder } from "./commands/search.js"
import { runDetail } from "./commands/detail.js"
import { locationCode, writeError } from "./helpers.js"

interface Flags {
  _: string[]
  [k: string]: string | boolean | string[]
}

const ALIAS: Record<string, string> = { q: "query", l: "location", n: "limit" }

// Flags that never take a value; everything else consumes the next argument.
const BOOLEAN_FLAGS = new Set(["title-only", "no-description", "help", "h"])

function parseFlags(argv: string[]): Flags {
  const flags: Flags = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith("-") || a === "-") {
      ;(flags._ as string[]).push(a)
      continue
    }
    const name = a.replace(/^-+/, "")
    const key = ALIAS[name] ?? name
    const next = argv[i + 1]
    let value: string | boolean = true
    if (!BOOLEAN_FLAGS.has(key) && next !== undefined && !next.startsWith("-")) {
      value = next
      i++
    }
    flags[key] = value
  }
  return flags
}

const HELP = `eures-cli — search EURES (EU job mobility portal) vacancies in the Netherlands

USAGE
  bun run src/cli.ts search [-q "<keywords>"] [-l <province,...>] [flags]
  bun run src/cli.ts detail <id|url> [--format json|plain]

SEARCH FLAGS
  --query, -q <text>      Keywords. Words are OR-ed and ranked by relevance; the
                          API has no phrase or AND operator.
  --title-only            Match keywords in the job title only (much more precise).
  --location, -l <list>   Comma-separated provinces (English or Dutch name, or
                          NUTS-2 code): utrecht, zuid-holland, noord-holland,
                          gelderland, noord-brabant, flevoland, ... Default: all NL.
  --jobage <days>         First published within N days (client-side on date).
  --sort <order>          relevance (default with -q) | recent (default without).
  --page <n>              1-indexed API page of 50 results. Default 1.
  --limit, -n <n>         Max results printed (client-side cap). Default 25, max 50.
  --no-description        Drop descriptions from JSON output (lean discovery pass).
  --format <fmt>          json (default) | table | plain.

DETAIL
  <id|url>                A search result's id, or a
                          https://europa.eu/eures/portal/jv-se/jv-details/<id> URL.

EXAMPLES
  bun run src/cli.ts search -q "optical engineer" -l utrecht,zuid-holland,gelderland --format table
  bun run src/cli.ts search -q "photonics" --title-only --jobage 14
  bun run src/cli.ts detail <id> --format plain

Every request waits 10 s after the previous one (europa.eu robots.txt Crawl-delay).
Source: European Labour Authority (ELA), EURES portal.
`

const KNOWN_FLAGS: Record<string, Set<string>> = {
  search: new Set([
    "query", "title-only", "location", "jobage", "sort", "page", "limit", "no-description", "format", "help", "h",
  ]),
  detail: new Set(["format", "help", "h"]),
}

function bad(error: string, code = "BAD_ARG"): number {
  writeError(error, code)
  return 1
}

/** A whole number >= 1, or null (after writing the error). */
function intFlag(name: string, raw: string | boolean | string[] | undefined): number | null {
  const val = typeof raw === "string" ? Number(raw.trim()) : NaN
  if (!Number.isInteger(val) || val < 1) {
    bad(`--${name} must be a whole number of at least 1, got "${raw}"`)
    return null
  }
  return val
}

async function main(): Promise<number> {
  const flags = parseFlags(process.argv.slice(2))
  const cmd = (flags._ as string[])[0]

  if (!cmd || flags.help || flags.h) {
    process.stdout.write(HELP)
    return cmd ? 0 : 1
  }

  const known = KNOWN_FLAGS[cmd]
  if (!known) return bad(`Unknown command "${cmd}"`, "BAD_CMD")
  // A silently discarded filter changes what the search returns with no error.
  for (const key of Object.keys(flags)) {
    if (key !== "_" && !known.has(key)) {
      return bad(
        `unknown flag --${key} for '${cmd}' - flags are never silently ignored; see --help for the supported flags`,
        "UNKNOWN_FLAG",
      )
    }
  }

  const fmt = flags.format !== undefined ? String(flags.format) : "json"

  if (cmd === "search") {
    if ((flags._ as string[]).length > 1) {
      return bad(`unexpected argument "${(flags._ as string[])[1]}" - pass keywords with -q "<text>"`)
    }
    for (const name of ["query", "location", "sort", "format"]) {
      const v = flags[name]
      if (v !== undefined && (typeof v !== "string" || !v.trim())) return bad(`--${name} requires a non-empty value`)
    }
    if (!["json", "table", "plain"].includes(fmt)) return bad(`--format must be one of json|table|plain, got "${fmt}"`)

    const sort = flags.sort as string | undefined
    if (sort !== undefined && sort !== "relevance" && sort !== "recent") {
      return bad(`--sort must be relevance or recent, got "${sort}"`)
    }

    const locations: string[] = []
    if (typeof flags.location === "string") {
      for (const item of flags.location.split(",").map((s) => s.trim()).filter(Boolean)) {
        const code = locationCode(item)
        if (!code) {
          return bad(
            `--location "${item}" is not a Dutch province or NUTS-2 code (e.g. utrecht, zuid-holland, nl35); ` +
              `EURES filters by region, not by city`,
          )
        }
        if (!locations.includes(code)) locations.push(code)
      }
    }
    // "nl" alongside a province would widen the province back to the whole country.
    const scoped = locations.length > 1 ? locations.filter((c) => c !== "nl") : locations

    let jobage: number | undefined
    if (flags.jobage !== undefined) {
      const v = intFlag("jobage", flags.jobage)
      if (v === null) return 1
      jobage = v
    }
    let page = 1
    if (flags.page !== undefined) {
      const v = intFlag("page", flags.page)
      if (v === null) return 1
      page = v
    }
    let limit = 25
    if (flags.limit !== undefined) {
      const v = intFlag("limit", flags.limit)
      if (v === null) return 1
      limit = Math.min(v, 50)
    }

    const opts: SearchOpts = {
      query: typeof flags.query === "string" ? flags.query.trim() : undefined,
      field: (flags["title-only"] ? "title" : "everywhere") as KeywordField,
      locations: scoped,
      jobage,
      page,
      limit,
      sort: sort as SortOrder | undefined,
      format: fmt as SearchOpts["format"],
      includeDescription: !flags["no-description"],
    }
    if (flags["title-only"] && !opts.query) return bad("--title-only needs keywords in --query")
    return runSearch(opts)
  }

  // detail
  const id = (flags._ as string[])[1]
  if (!id) return bad("detail requires an <id|url>", "NO_ID")
  if (!["json", "plain"].includes(fmt)) return bad(`--format must be one of json|plain, got "${fmt}"`)
  return runDetail({ id, format: fmt as "json" | "plain" })
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    writeError(e instanceof Error ? e.message : String(e), "INTERNAL_ERROR")
    process.exit(1)
  })
