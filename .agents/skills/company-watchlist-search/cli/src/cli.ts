#!/usr/bin/env bun
// Self-contained CLI that searches a curated watchlist of companies' own career
// boards, by reading each one's public applicant-tracking-system feed (Ashby,
// Greenhouse, Lever, Recruitee, Workday, Homerun, Teamtailor, Personio,
// Workable, Eightfold, or a WordPress vacancy post type). The watchlist lives in ../../companies.json. No external
// CLI framework and zero runtime dependencies, so it runs anywhere `bun` is.

import { runSearch, type SearchOpts } from "./commands/search.js"
import { runDetail, type DetailOpts } from "./commands/detail.js"
import { loadWatchlist, writeError, type Company } from "./helpers.js"

interface Flags {
  _: string[]
  [k: string]: string | boolean | string[]
}

function parseFlags(argv: string[]): Flags {
  const flags: Flags = { _: [] }
  const alias: Record<string, string> = { q: "query", l: "location", n: "limit", c: "company", s: "sector" }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith("-")) {
      const key = alias[a.replace(/^-+/, "")] ?? a.replace(/^-+/, "")
      const next = argv[i + 1]
      if (next === undefined || next.startsWith("-")) {
        flags[key] = true
      } else {
        flags[key] = next
        i++
      }
    } else {
      ;(flags._ as string[]).push(a)
    }
  }
  return flags
}

const HELP = `company-watchlist-cli — search the career boards of a curated company watchlist

USAGE
  bun run src/cli.ts search [flags]
  bun run src/cli.ts detail <company:job-id|url> [--format json|plain]
  bun run src/cli.ts companies [--sector <s>] [--format json|table]

SEARCH FLAGS
  --query, -q <text>      Keywords. Commas separate alternatives; words within one
                          alternative must all match. e.g. "optical engineer, photonics"
  --location, -l <text>   nl (default) = postings in the Netherlands; all = no filter;
                          anything else = substring match, e.g. "Eindhoven".
  --company, -c <ids>     Comma-separated watchlist ids (see 'companies'). Default: all.
  --sector, -s <names>    Comma-separated sectors, e.g. photonics,quantum. Default: all.
  --jobage <days>         Posted within N days. Undated postings are kept.
  --match <mode>          title (default: title + department) | full (also the description).
  --page <n>              1-indexed page. Default 1.
  --limit, -n <n>         Results per page (default 50). Each page re-fetches every
                          board, so prefer one call with a large --limit to paging.
  --format <fmt>          json (default) | table | plain.

EXAMPLES
  bun run src/cli.ts search --jobage 14 --format table
  bun run src/cli.ts search -q "photonic, optical, laser" --sector photonics --format table
  bun run src/cli.ts search -q "quantum, cryogenic, rf engineer" -l Delft --format table
  bun run src/cli.ts search -q "investment" --sector investment --jobage 30
  bun run src/cli.ts detail quantware:dd6f7584-20d8-4e3a-8359-e07950673d74 --format plain
  bun run src/cli.ts companies --format table
`

const KNOWN_FLAGS: Record<string, Set<string>> = {
  search: new Set(["query", "location", "company", "sector", "jobage", "match", "page", "limit", "format", "help", "h"]),
  detail: new Set(["format", "help", "h"]),
  companies: new Set(["sector", "format", "help", "h"]),
}

function badArg(error: string): number {
  writeError(error, "BAD_ARG")
  return 1
}

/** A present string flag must carry a non-empty value; returns null when absent. */
function stringFlag(flags: Flags, name: string): string | null | false {
  const v = flags[name]
  if (v === undefined) return null
  if (typeof v !== "string" || !v.trim()) return false
  return v.trim()
}

function intFlag(flags: Flags, name: string): number | null | false {
  const raw = flags[name]
  if (raw === undefined) return null
  // Number(), not parseInt(): parseInt truncates "1.5" to 1 silently.
  const val = typeof raw === "string" ? Number(raw.trim()) : NaN
  if (!Number.isInteger(val) || val < 1) return false
  return val
}

function listFlag(flags: Flags, name: string): string[] | null | false {
  const v = stringFlag(flags, name)
  if (v === null || v === false) return v
  return v.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)
}

/** Narrow the watchlist by --company / --sector, rejecting names that match nothing. */
function selectCompanies(all: Company[], ids: string[] | null, sectors: string[] | null): Company[] | string {
  let chosen = all.filter((c) => c.enabled !== false)
  if (ids) {
    const unknown = ids.filter((id) => !all.some((c) => c.id === id))
    if (unknown.length) return `unknown --company id(s): ${unknown.join(", ")} (run 'companies' for the list)`
    // Naming a company explicitly runs it even when it is disabled.
    chosen = all.filter((c) => ids.includes(c.id))
  }
  if (sectors) {
    const known = new Set(all.map((c) => c.sector.toLowerCase()))
    const unknown = sectors.filter((s) => !known.has(s))
    if (unknown.length) return `unknown --sector(s): ${unknown.join(", ")} (known: ${[...known].sort().join(", ")})`
    chosen = chosen.filter((c) => sectors.includes(c.sector.toLowerCase()))
  }
  return chosen
}

async function main(): Promise<number> {
  const flags = parseFlags(process.argv.slice(2))
  const cmd = (flags._ as string[])[0]

  if (!cmd || flags.help || flags.h) {
    process.stdout.write(HELP)
    return cmd ? 0 : 1
  }

  // Reject unknown flags instead of silently discarding them: a discarded
  // filter changes what the search returns with no error.
  const knownFlags = KNOWN_FLAGS[cmd]
  if (!knownFlags) {
    writeError(`Unknown command "${cmd}"`, "BAD_CMD")
    return 1
  }
  for (const key of Object.keys(flags)) {
    if (key === "_" || knownFlags.has(key)) continue
    writeError(
      `unknown flag --${key} for '${cmd}' - flags are never silently ignored, because a discarded filter changes what the search returns; see --help for the supported flags`,
      "UNKNOWN_FLAG",
    )
    return 1
  }

  let watchlist: Company[]
  try {
    watchlist = loadWatchlist()
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), "BAD_WATCHLIST")
    return 1
  }

  if (cmd === "search") {
    const query = stringFlag(flags, "query")
    if (query === false) return badArg("--query requires a non-empty value")
    const location = stringFlag(flags, "location")
    if (location === false) return badArg("--location requires a value: nl, all, or a place name")
    const ids = listFlag(flags, "company")
    if (ids === false) return badArg("--company requires a comma-separated list of watchlist ids")
    const sectors = listFlag(flags, "sector")
    if (sectors === false) return badArg("--sector requires a comma-separated list of sectors")
    const match = flags.match === undefined ? "title" : flags.match
    if (match !== "title" && match !== "full") return badArg(`--match must be title|full, got "${match}"`)
    const fmt = flags.format === undefined ? "json" : String(flags.format)
    if (!["json", "table", "plain"].includes(fmt)) return badArg(`--format must be one of json|table|plain, got "${fmt}"`)
    const nums: Record<string, number | null> = {}
    for (const name of ["jobage", "page", "limit"]) {
      const v = intFlag(flags, name)
      if (v === false) return badArg(`--${name} must be a whole number of at least 1, got "${flags[name]}"`)
      nums[name] = v
    }
    const companies = selectCompanies(watchlist, ids, sectors)
    if (typeof companies === "string") return badArg(companies)

    const opts: SearchOpts = {
      query: query ?? undefined,
      location: location ?? "nl",
      companies,
      jobage: nums.jobage ?? undefined,
      match,
      page: nums.page ?? 1,
      limit: nums.limit ?? undefined,
      format: fmt as SearchOpts["format"],
    }
    return runSearch(opts)
  }

  if (cmd === "detail") {
    const id = (flags._ as string[])[1]
    if (!id) {
      writeError("detail requires a <company:job-id|url>", "NO_ID")
      return 1
    }
    const fmt = flags.format === undefined ? "json" : String(flags.format)
    if (!["json", "plain"].includes(fmt)) return badArg(`--format must be one of json|plain, got "${fmt}"`)
    const opts: DetailOpts = { id, companies: watchlist, format: fmt as DetailOpts["format"] }
    return runDetail(opts)
  }

  // companies
  const sectors = listFlag(flags, "sector")
  if (sectors === false) return badArg("--sector requires a comma-separated list of sectors")
  const fmt = flags.format === undefined ? "json" : String(flags.format)
  if (!["json", "table"].includes(fmt)) return badArg(`--format must be one of json|table, got "${fmt}"`)
  const chosen = selectCompanies(watchlist, null, sectors)
  if (typeof chosen === "string") return badArg(chosen)
  const disabled = sectors ? [] : watchlist.filter((c) => c.enabled === false)
  const rows = [...chosen, ...disabled]
  if (fmt === "table") {
    const header = `${"ID".padEnd(24)} ${"NAME".padEnd(32)} ${"SECTOR".padEnd(11)} ${"ATS".padEnd(15)} BOARD`
    const lines = rows.map(
      (c) =>
        `${c.id.padEnd(24)} ${c.name.slice(0, 32).padEnd(32)} ${c.sector.padEnd(11)} ${c.ats.padEnd(15)} ${c.board}${c.enabled === false ? "  (disabled)" : ""}`,
    )
    process.stdout.write([header, "-".repeat(header.length), ...lines].join("\n") + "\n")
  } else {
    process.stdout.write(JSON.stringify({ meta: { count: rows.length }, results: rows }, null, 2) + "\n")
  }
  return 0
}

// Set exitCode and let the process end on its own: process.exit() right after a
// large write can cut a piped stdout short (a 1000-result search was truncated
// mid-JSON), because the pipe has not drained yet.
main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((e) => {
    writeError(e instanceof Error ? e.message : String(e), "INTERNAL_ERROR")
    process.exitCode = 1
  })
