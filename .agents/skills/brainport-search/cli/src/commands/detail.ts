import { CliError, fetchVacancies, loadWidgetConfig, normalizeId, toDetail, writeError, type JobDetailResult } from "../helpers.js"

export interface DetailOpts {
  id: string // a search result's 32-hex id
  format: "json" | "plain"
}

function renderPlain(job: JobDetailResult): string {
  const lines = [job.title, `${job.company ?? "—"} · ${job.location ?? "—"}`]
  const field = (name: string, value: string | number | null) => {
    if (value !== null && value !== "") lines.push(`${name}: ${value}`)
  }
  field("Date", job.date)
  field("Language", job.language)
  field("Contract", job.contract_type)
  field("Education", job.education_level)
  field("Hours/week", job.hours_per_week)
  field("Salary", job.salary)
  field("Remote possible", job.remote_possible === null ? null : job.remote_possible ? "yes" : "no")
  field("Profession", job.profession)
  field("Industry", job.industry)
  field("Organisation size", job.organization_size)
  field("Regions", job.regions.join(", "))
  lines.push("", job.description ?? "(no description)", "", `Source: ${job.url ?? "—"}`, `id: ${job.id}`)
  return lines.join("\n")
}

export async function runDetail(opts: DetailOpts): Promise<number> {
  const id = normalizeId(opts.id)
  if (!id) {
    writeError(`could not parse a Brainport vacancy id from "${opts.id}" - pass a search result's 32-character id`, "BAD_ID")
    return 1
  }
  try {
    const cfg = await loadWidgetConfig()
    // No /vacancies/<id> route exists; the widget fetches favourites this way.
    const res = await fetchVacancies(cfg, { page: 1, per_page: 1 }, { id: [id] })
    const hit = res.data.find((v) => String(v.id) === id)
    if (!hit) {
      writeError("vacancy not found (expired or removed from the job list)", "NOT_FOUND")
      return 1
    }
    const job = toDetail(hit)
    process.stdout.write((opts.format === "plain" ? renderPlain(job) : JSON.stringify(job, null, 2)) + "\n")
    return 0
  } catch (e) {
    writeError(e instanceof Error ? e.message : String(e), e instanceof CliError ? e.code : "DETAIL_FAILED")
    return 1
  }
}
