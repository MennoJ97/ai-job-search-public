#!/usr/bin/env bun
// Self-contained CLI for Magnet.me, the Dutch career network for students,
// graduates and young professionals. Searches its public jobs feed
// (magnet.me/jobs.ndjson, which Magnet.me's llms.txt offers for structured job
// data) entirely client-side, and reads one job's JobPosting JSON-LD for
// `detail`. Zero runtime dependencies: plain bun + fetch.

import { runSearch, type SearchOpts } from "./commands/search.js"
import { runDetail } from "./commands/detail.js"
import { enumKey, FUNCTIONS, TYPES, writeError } from "./helpers.js"

interface Flags {
  _: string[]
  [k: string]: string | boolean | string[]
}

const ALIAS: Record<string, string> = { q: "query", l: "location", n: "limit", t: "type" }

const BOOLEAN_FLAGS = new Set(["title-only", "remote", "no-description", "help", "h"])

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

const DEFAULT_JOBAGE = 14
const MAX_JOBAGE = 120
const MAX_LIMIT = 100

const HELP = `magnet-cli — search Magnet.me jobs (Netherlands; students, graduates, young professionals)

USAGE
  bun run src/cli.ts search [-q "<keywords>"] [-l <city,...>] [flags]
  bun run src/cli.ts detail <id|url> [--format json|plain]

SEARCH FLAGS (all filtering is client-side on the jobs feed)
  --query, -q <text>      Keywords; words are AND-ed, "quoted phrases" kept, and an
                          upper-case OR separates alternatives:
                          -q "optical OR photonics OR \\"applied physics\\""
                          Matches title, company and the feed's description teaser.
  --title-only            Match keywords in the title only.
  --location, -l <list>   Comma-separated cities (exact, accent-insensitive):
                          utrecht,amersfoort,eindhoven. Den Haag/The Hague and
                          Den Bosch/'s-Hertogenbosch are aliased.
  --country <cc|any>      ISO country code. Default NL; "any" for all.
  --type, -t <list>       ${Object.keys(TYPES).join(", ")}.
                          Default: all.
  --function <list>       Job functions, e.g. engineering,research,it,analyst. Default: all.
  --language <nl|en>      Posting language.
  --remote                Remote jobs only.
  --jobage <days>         Updated or published within N days (feed "since"). Default ${DEFAULT_JOBAGE}, max ${MAX_JOBAGE}.
  --page <n>              1-indexed page of --limit results. Default 1.
  --limit, -n <n>         Results per page. Default 25, max ${MAX_LIMIT}.
  --no-description        Drop the teaser text from output.
  --format <fmt>          json (default) | table | plain.

DETAIL
  <id|url>                A search result's id, or a magnet.me/en/opportunity/<id>/... URL.

EXAMPLES
  bun run src/cli.ts search -q "optical OR photonics OR physicist" --format table
  bun run src/cli.ts search --function engineering,research -l utrecht,amersfoort --type job,traineeship
  bun run src/cli.ts detail 1095954 --format plain

The feed is cached in the system temp dir for 15 minutes per --jobage window.
Source: Magnet.me public jobs feed.
`

const KNOWN_FLAGS: Record<string, Set<string>> = {
  search: new Set([
    "query", "title-only", "location", "country", "type", "function", "language", "remote",
    "jobage", "page", "limit", "no-description", "format", "help", "h",
  ]),
  detail: new Set(["format", "help", "h"]),
}

function bad(error: string, code = "BAD_ARG"): number {
  writeError(error, code)
  return 1
}

function intFlag(name: string, raw: string | boolean | string[] | undefined): number | null {
  const val = typeof raw === "string" ? Number(raw.trim()) : NaN
  if (!Number.isInteger(val) || val < 1) {
    bad(`--${name} must be a whole number of at least 1, got "${raw}"`)
    return null
  }
  return val
}

function list(raw: string | boolean | string[] | undefined): string[] {
  return typeof raw === "string" ? raw.split(",").map((s) => s.trim()).filter(Boolean) : []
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
    for (const name of ["query", "location", "country", "type", "function", "language", "format"]) {
      const v = flags[name]
      if (v !== undefined && (typeof v !== "string" || !v.trim())) return bad(`--${name} requires a non-empty value`)
    }
    if (!["json", "table", "plain"].includes(fmt)) return bad(`--format must be one of json|table|plain, got "${fmt}"`)

    // An unknown filter value would match nothing and look like "no jobs today".
    const types: string[] = []
    for (const t of list(flags.type)) {
      const key = t.toLowerCase().replace(/[\s_]+/g, "-")
      if (!TYPES[key]) return bad(`--type "${t}" is not one of ${Object.keys(TYPES).join(", ")}`)
      types.push(TYPES[key])
    }
    const functions: string[] = []
    for (const f of list(flags.function)) {
      const key = enumKey(f)
      if (!FUNCTIONS.includes(key)) {
        return bad(`--function "${f}" is not one of ${FUNCTIONS.map((x) => x.toLowerCase().replace(/_/g, "-")).join(", ")}`)
      }
      functions.push(key)
    }

    let country: string | null = "NL"
    if (typeof flags.country === "string") {
      const c = flags.country.trim()
      if (c.toLowerCase() === "any") country = null
      else if (/^[A-Za-z]{2}$/.test(c)) country = c.toUpperCase()
      else return bad(`--country must be a two-letter ISO code or "any", got "${c}"`)
    }

    let language: string | null = null
    if (typeof flags.language === "string") {
      language = flags.language.trim().toLowerCase()
      if (!["nl", "en"].includes(language)) return bad(`--language must be nl or en, got "${flags.language}"`)
    }

    let jobage = DEFAULT_JOBAGE
    if (flags.jobage !== undefined) {
      const v = intFlag("jobage", flags.jobage)
      if (v === null) return 1
      if (v > MAX_JOBAGE) return bad(`--jobage must be at most ${MAX_JOBAGE} days (each window downloads the feed since then)`)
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
      limit = Math.min(v, MAX_LIMIT)
    }

    const query = typeof flags.query === "string" ? flags.query.trim() : undefined
    if (flags["title-only"] && !query) return bad("--title-only needs keywords in --query")

    const opts: SearchOpts = {
      query,
      titleOnly: flags["title-only"] === true,
      locations: list(flags.location),
      country,
      types,
      functions,
      language,
      remoteOnly: flags.remote === true,
      jobage,
      page,
      limit,
      format: fmt as SearchOpts["format"],
      includeDescription: !flags["no-description"],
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
