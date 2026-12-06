#!/usr/bin/env bun
// Self-contained CLI for PhotonJobs (find.photonjobs.nl), PhotonDelta's job board
// for the Dutch integrated-photonics ecosystem. Reads the server-rendered board
// pages (Getro / Next.js __NEXT_DATA__); never calls api.getro.com, which
// robots.txt disallows. Zero runtime dependencies: plain bun + fetch.

import { runSearch, SSR_PAGE_SIZE, type SearchOpts } from "./commands/search.js"
import { runDetail } from "./commands/detail.js"
import { writeError } from "./helpers.js"

interface Flags {
  _: string[]
  [k: string]: string | boolean | string[]
}

const ALIAS: Record<string, string> = { q: "query", l: "location", n: "limit" }

const BOOLEAN_FLAGS = new Set(["help", "h"])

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

const HELP = `photonjobs-cli — search PhotonJobs (find.photonjobs.nl), PhotonDelta's photonics job board

USAGE
  bun run src/cli.ts search [-q "<keywords>"] [-l <place,...>] [flags]
  bun run src/cli.ts detail <id|url> [--format json|plain]

SEARCH FLAGS
  --query, -q <text>      Keywords, matched by the board itself. Without -q you get
                          the 20 most recently added jobs (about 2-3 weeks' worth).
  --location, -l <list>   Comma-separated place names, OR-ed, matched client-side on
                          city/province/country (e.g. eindhoven, nijmegen, "north brabant").
  --jobage <days>         Added to the board within N days (client-side).
  --page <n>              Only 1: the board renders the first ${SSR_PAGE_SIZE} matches per query
                          and nothing more. Narrow the query when meta.truncated is true.
  --limit, -n <n>         Max results printed. Default ${SSR_PAGE_SIZE}, max ${SSR_PAGE_SIZE}.
  --format <fmt>          json (default) | table | plain.

DETAIL
  <id|url>                A search result's id (e.g. 97189238), or a
                          https://find.photonjobs.nl/companies/<org>/jobs/<id>-<slug> URL.

EXAMPLES
  bun run src/cli.ts search --jobage 14 --format table
  bun run src/cli.ts search -q "optical" --format table
  bun run src/cli.ts search -q "engineer" -l eindhoven,nijmegen
  bun run src/cli.ts detail 97189238 --format plain

Requests are spaced 5 s apart across processes.
Source: PhotonJobs, run by PhotonDelta on Getro.
`

const KNOWN_FLAGS: Record<string, Set<string>> = {
  search: new Set(["query", "location", "jobage", "page", "limit", "format", "help", "h"]),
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
    for (const name of ["query", "location", "format"]) {
      const v = flags[name]
      if (v !== undefined && (typeof v !== "string" || !v.trim())) return bad(`--${name} requires a non-empty value`)
    }
    if (!["json", "table", "plain"].includes(fmt)) return bad(`--format must be one of json|table|plain, got "${fmt}"`)

    let jobage: number | undefined
    if (flags.jobage !== undefined) {
      const v = intFlag("jobage", flags.jobage)
      if (v === null) return 1
      jobage = v
    }
    if (flags.page !== undefined) {
      const v = intFlag("page", flags.page)
      if (v === null) return 1
      // A silently repeated page 1 would look like new results; say so instead.
      if (v > 1) {
        return bad(
          `--page ${v}: PhotonJobs renders only the first ${SSR_PAGE_SIZE} matches of a query ` +
            `(further pages come from api.getro.com, which robots.txt disallows) - narrow --query instead`,
          "PAGE_UNSUPPORTED",
        )
      }
    }
    let limit = SSR_PAGE_SIZE
    if (flags.limit !== undefined) {
      const v = intFlag("limit", flags.limit)
      if (v === null) return 1
      limit = Math.min(v, SSR_PAGE_SIZE)
    }

    const locations =
      typeof flags.location === "string"
        ? flags.location
            .split(",")
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean)
        : []

    const opts: SearchOpts = {
      query: typeof flags.query === "string" ? flags.query.trim() : undefined,
      locations,
      jobage,
      limit,
      format: fmt as SearchOpts["format"],
    }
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
