#!/usr/bin/env bun
// Self-contained CLI for the Brainport Eindhoven job list
// (brainporteindhoven.com/int/work/jobs), a ~37k-vacancy aggregator for Brabant,
// Noord/Midden-Limburg and Arnhem-Nijmegen. Reads the public widget token from
// the page at runtime and makes the same API request the page's widget makes.
// Zero runtime dependencies: plain bun + fetch.

import { runSearch, type SearchOpts } from "./commands/search.js"
import { runDetail } from "./commands/detail.js"
import { API_PAGE_SIZE, parseRegions, REGIONS, writeError } from "./helpers.js"

interface Flags {
  _: string[]
  [k: string]: string | boolean | string[]
}

const ALIAS: Record<string, string> = { q: "query", l: "location", r: "region", n: "limit" }

const BOOLEAN_FLAGS = new Set(["help", "h", "remote"])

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

const REGION_NAMES = Object.keys(REGIONS).join(", ")

const HELP = `brainport-cli — search the Brainport Eindhoven job list (~37k vacancies: Brabant, Limburg, Arnhem-Nijmegen)

USAGE
  bun run src/cli.ts search [-q "<keywords>"] [-l <place,...>] [-r <region,...>] [flags]
  bun run src/cli.ts detail <id> [--format json|plain]

SEARCH FLAGS
  --query, -q <text>      Keywords, matched by the API (title, description, company);
                          several words must all match. Results are relevance-ordered;
                          without -q they are newest first.
  --location, -l <list>   Comma-separated place names, OR-ed, exact (case-insensitive):
                          eindhoven, veldhoven, "son en breugel", nijmegen, ...
  --region, -r <list>     Comma-separated regions, OR-ed: ${REGION_NAMES}.
  --language <en|nl>      Posting language (the /int widget defaults to en).
  --remote                Only vacancies marked remote-possible.
  --jobage <days>         Dated within N days (client-side on job_date, over the
                          ${API_PAGE_SIZE} rows of the requested page).
  --page <n>              API page, ${API_PAGE_SIZE} rows each (1-indexed). Default 1.
  --limit, -n <n>         Max results printed. Default ${API_PAGE_SIZE}, max ${API_PAGE_SIZE}.
  --format <fmt>          json (default) | table | plain.

DETAIL
  <id>                    A search result's 32-character id. There is no per-job
                          Brainport page; results link to the source posting.

EXAMPLES
  bun run src/cli.ts search -q photonics --format table
  bun run src/cli.ts search -q "optical engineer" -r brainport --jobage 14
  bun run src/cli.ts search -q physicist -l eindhoven,veldhoven,nijmegen --language en
  bun run src/cli.ts detail bb99f6fafa95489e81669827b1e90883 --format plain

Every call fetches the jobs page for the widget's public token (kept in memory
only), then the API. Requests are spaced 3 s apart across processes.
Source: Brainport Development's job list, run on partout.dev's data platform.
`

const KNOWN_FLAGS: Record<string, Set<string>> = {
  search: new Set(["query", "location", "region", "language", "remote", "jobage", "page", "limit", "format", "help", "h"]),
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
    for (const name of ["query", "location", "region", "language", "format"]) {
      const v = flags[name]
      if (v !== undefined && (typeof v !== "string" || !v.trim())) return bad(`--${name} requires a non-empty value`)
    }
    if (!["json", "table", "plain"].includes(fmt)) return bad(`--format must be one of json|table|plain, got "${fmt}"`)

    const language = typeof flags.language === "string" ? flags.language.trim().toLowerCase() : undefined
    if (language !== undefined && language !== "en" && language !== "nl") {
      return bad(`--language must be en or nl, got "${flags.language}"`)
    }

    let regions: number[] = []
    if (typeof flags.region === "string") {
      const parsed = parseRegions(flags.region)
      if ("unknown" in parsed) return bad(`--region: unknown region "${parsed.unknown}" - use ${REGION_NAMES}`)
      regions = parsed.ids
    }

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
    let limit = API_PAGE_SIZE
    if (flags.limit !== undefined) {
      const v = intFlag("limit", flags.limit)
      if (v === null) return 1
      limit = Math.min(v, API_PAGE_SIZE)
    }

    const locations =
      typeof flags.location === "string"
        ? flags.location
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : []

    const opts: SearchOpts = {
      query: typeof flags.query === "string" ? flags.query.trim() : undefined,
      locations,
      regions,
      language: language as SearchOpts["language"],
      remote: flags.remote === true,
      jobage,
      page,
      limit,
      format: fmt as SearchOpts["format"],
    }
    return runSearch(opts)
  }

  // detail
  const id = (flags._ as string[])[1]
  if (!id) return bad("detail requires an <id>", "NO_ID")
  if (!["json", "plain"].includes(fmt)) return bad(`--format must be one of json|plain, got "${fmt}"`)
  return runDetail({ id, format: fmt as "json" | "plain" })
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    writeError(e instanceof Error ? e.message : String(e), "INTERNAL_ERROR")
    process.exit(1)
  })
