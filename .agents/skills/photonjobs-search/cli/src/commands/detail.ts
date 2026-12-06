import { CliError, extractJobsState, fetchPage, normalizeId, toDetail, writeError, type JobDetailResult } from "../helpers.js"

export interface DetailOpts {
  id: string // a numeric job id, an "<id>-<slug>", or a find.photonjobs.nl job URL
  format: "json" | "plain"
}

function renderPlain(job: JobDetailResult): string {
  const lines = [job.title, `${job.company ?? "—"} · ${job.location ?? "—"}`]
  const field = (label: string, value: string | null) => {
    if (value) lines.push(`${label}: ${value}`)
  }
  field("Posted", job.date)
  field("Expires", job.expires)
  field("Status", job.status)
  field("Employment", job.employment_types.length ? job.employment_types.join(", ") : null)
  field("Salary", job.salary)
  field("Apply", job.apply_url)
  lines.push("", job.description ?? "(no description)", "", `URL: ${job.url}`, `id: ${job.id}`)
  return lines.join("\n")
}

export async function runDetail(opts: DetailOpts): Promise<number> {
  const id = normalizeId(opts.id)
  if (!id) {
    writeError(
      `could not parse a PhotonJobs job id from "${opts.id}" - pass a search result's id or a find.photonjobs.nl/companies/<org>/jobs/<id> URL`,
      "BAD_ID",
    )
    return 1
  }
  try {
    // Any org slug resolves by job id; "-" keeps the request independent of it.
    const html = await fetchPage(`/companies/-/jobs/${id}`)
    if (html === null) {
      writeError("job not found (closed or removed from the board)", "NOT_FOUND")
      return 1
    }
    const current = extractJobsState(html).currentJob
    if (!current) throw new CliError("job page carries no currentJob - the Getro board state changed", "BAD_RESPONSE")
    const job = toDetail(current)
    process.stdout.write((opts.format === "plain" ? renderPlain(job) : JSON.stringify(job, null, 2)) + "\n")
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), e instanceof CliError ? e.code : "DETAIL_FAILED")
    return 1
  }
}
