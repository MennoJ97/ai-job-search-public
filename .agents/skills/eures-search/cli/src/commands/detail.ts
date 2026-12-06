import { apiRequest, CliError, normalizeId, toDetail, writeError, type EuresVacancy, type JobDetailResult } from "../helpers.js"

export interface DetailOpts {
  id: string // a EURES vacancy id or a europa.eu/eures/portal/jv-se/jv-details/<id> URL
  format: "json" | "plain"
}

function renderPlain(job: JobDetailResult): string {
  const lines = [job.title, `${job.company ?? "—"} · ${job.location ?? "—"}`]
  const field = (label: string, value: string | null) => {
    if (value) lines.push(`${label}: ${value}`)
  }
  field("Published", job.date)
  field("Updated", job.updated)
  field("Deadline", job.deadline)
  field("Contract", job.contract)
  field("Schedule", job.schedule)
  field("Salary", job.salary)
  field("Working languages", job.working_languages.length ? job.working_languages.join(", ") : null)
  field("Origin", job.origin && job.source_reference ? `${job.origin} (${job.source_reference})` : job.origin)
  field("Apply", job.apply_url)
  lines.push("", job.description ?? "(no description)", "", `URL: ${job.url}`, `id: ${job.id}`)
  return lines.join("\n")
}

export async function runDetail(opts: DetailOpts): Promise<number> {
  const id = normalizeId(opts.id)
  if (!id) {
    writeError(
      `could not parse a EURES vacancy id from "${opts.id}" - pass a search result's id or a europa.eu/eures/portal/jv-se/jv-details/<id> URL`,
      "BAD_ID",
    )
    return 1
  }
  try {
    const vacancy = await apiRequest<EuresVacancy>(
      `/jv/id/${encodeURIComponent(id)}?requestLang=en&preferredLang=en`,
    )
    // EURES answers 404 (errorType RESOURCE_UNAVAILABLE) for an expired vacancy.
    if (!vacancy) {
      writeError("vacancy not found (expired or withdrawn)", "NOT_FOUND")
      return 1
    }
    const job = toDetail(vacancy)
    if (!job) throw new CliError("EURES vacancy has no language profile to show", "BAD_RESPONSE")
    process.stdout.write((opts.format === "plain" ? renderPlain(job) : JSON.stringify(job, null, 2)) + "\n")
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), e instanceof CliError ? e.code : "DETAIL_FAILED")
    return 1
  }
}
