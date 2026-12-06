import {
  canonicalUrl,
  CliError,
  fetchText,
  findJobPosting,
  jobPageUrl,
  normalizeId,
  toDetail,
  writeError,
  type JobDetailResult,
} from "../helpers.js"

export interface DetailOpts {
  id: string // a numeric Magnet.me job id or a magnet.me job URL
  format: "json" | "plain"
}

function renderPlain(job: JobDetailResult): string {
  const lines = [job.title, `${job.company ?? "—"} · ${job.location ?? "—"}`]
  const field = (label: string, value: string | null) => {
    if (value) lines.push(`${label}: ${value}`)
  }
  field("Posted", job.date)
  field("Valid through", job.valid_through)
  field("Employment", job.employment_type)
  field("Salary", job.salary)
  field("Company careers", job.company_careers_url)
  lines.push("", job.description ?? "(no description)", "", `URL: ${job.url}`, `id: ${job.id}`)
  return lines.join("\n")
}

export async function runDetail(opts: DetailOpts): Promise<number> {
  const id = normalizeId(opts.id)
  if (!id) {
    writeError(
      `could not parse a Magnet.me job id from "${opts.id}" - pass a search result's id or a magnet.me/en/opportunity/<id> URL`,
      "BAD_ID",
    )
    return 1
  }
  try {
    // /en/opportunity/<id> redirects to the canonical /<id>/<slug> page.
    const html = await fetchText(jobPageUrl(id), "text/html,application/xhtml+xml", 20_000)
    if (html === null) {
      writeError("job not found (closed or removed)", "NOT_FOUND")
      return 1
    }
    const ld = findJobPosting(html)
    if (!ld) {
      // Unknown ids 404 (above); a page without JobPosting markup means the
      // markup changed, which the caller must hear about.
      throw new CliError("job page has no JobPosting JSON-LD - the Magnet.me page markup changed", "BAD_RESPONSE")
    }
    const job = toDetail(id, canonicalUrl(html, jobPageUrl(id)), ld)
    process.stdout.write((opts.format === "plain" ? renderPlain(job) : JSON.stringify(job, null, 2)) + "\n")
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), e instanceof CliError ? e.code : "DETAIL_FAILED")
    return 1
  }
}
