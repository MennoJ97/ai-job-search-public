import { ADAPTERS } from "../adapters.js"
import { writeError, type Company } from "../helpers.js"

export interface DetailOpts {
  id: string
  companies: Company[]
  format: "json" | "plain"
}

/**
 * Resolve `<companyId>:<jobId>` (what `search` emits) or a posting URL on one
 * of the watchlist's boards. A URL is only accepted when it parses to a host
 * and path that belong to a configured board, so an arbitrary link cannot make
 * the CLI fetch some other company's posting.
 */
export function resolveId(input: string, companies: Company[]): { company: Company; localId: string } | null {
  const trimmed = input.trim()
  if (/^https?:\/\//i.test(trimmed)) {
    let url: URL
    try {
      url = new URL(trimmed)
    } catch {
      return null
    }
    for (const c of companies) {
      const localId = ADAPTERS[c.ats].matchUrl(c, url)
      if (localId) return { company: c, localId }
    }
    return null
  }
  const sep = trimmed.indexOf(":")
  if (sep <= 0) return null
  const company = companies.find((c) => c.id === trimmed.slice(0, sep))
  const localId = trimmed.slice(sep + 1)
  return company && localId ? { company, localId } : null
}

export async function runDetail(opts: DetailOpts): Promise<number> {
  const resolved = resolveId(opts.id, opts.companies)
  if (!resolved) {
    writeError(
      `"${opts.id}" is not a "<company>:<job>" id from search, nor a posting URL on a watchlist board`,
      "BAD_ID",
    )
    return 1
  }
  try {
    const d = await ADAPTERS[resolved.company.ats].detail(resolved.company, resolved.localId)
    if (!d) {
      writeError(`posting ${opts.id} not found - it may have closed`, "NOT_FOUND")
      return 1
    }
    if (opts.format === "plain") {
      process.stdout.write(
        [
          d.title,
          `${d.company} · ${d.location || "—"} · ${d.date || "—"}`,
          d.employmentType ? `Type: ${d.employmentType}` : null,
          d.deadline ? `Deadline: ${d.deadline}` : null,
          d.department ? `Department: ${d.department}` : null,
          d.url,
          "",
          d.description || "(this board's feed carries no description - read the posting at the URL above)",
        ]
          .filter((l) => l !== null)
          .join("\n") + "\n",
      )
    } else {
      process.stdout.write(JSON.stringify(d, null, 2) + "\n")
    }
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), "DETAIL_FAILED")
    return 1
  }
}
