---
name: eures-search
version: 1.0.0
description: >
  Use this skill to search live job vacancies in the Netherlands on EURES, the EU's
  job mobility portal (europa.eu/eures), or to look up one EURES posting. EURES
  mirrors every werk.nl (UWV) vacancy under EU Regulation 2016/589, so this is the
  compliant route to the werk.nl vacancy pool - werk.nl's own terms ban scrapers.
  Covers all sectors and levels, filterable by Dutch province. Trigger phrases:
  find jobs in the Netherlands, Dutch job search, vacancies near Utrecht, werk.nl
  vacancies, EURES jobs, "are there any <role> jobs in <province>", vacatures
  zoeken, vacatures in Utrecht, banen in Nederland, werk zoeken, look up this EURES
  vacancy.
context: fork
enabled: true  # set to false to keep this portal installed but have /scrape skip it
allowed-tools: Bash(bun run .agents/skills/eures-search/cli/src/cli.ts *)
---

# EURES Search Skill (Netherlands)

Search Netherlands vacancies on **[EURES](https://europa.eu/eures/portal/jv-se/home)**,
the European Labour Authority's job mobility portal, through the public JSON API
behind its job-search page. No login, no API key, **zero runtime dependencies** -
it runs with just `bun`.

**Why EURES for the Dutch market:** EU Regulation 2016/589 obliges public employment
services to share their vacancies with EURES, and UWV does - in October 2026,
~99.8% of the ~254,000 NL vacancies on EURES came from werk.nl. werk.nl's own
terms (Art. 13) forbid scrapers and bots; EURES's legal notice instead authorises
re-use with the European Labour Authority acknowledged as the source.

## Politeness and attribution

- **One request every 10 seconds.** europa.eu's robots.txt sets `Crawl-delay: 10`,
  and the CLI enforces it across processes (a timestamp file in the system temp
  dir), so back-to-back `/scrape` queries wait their turn. A burst of fast requests
  gets this IP redirected to `sorry.ec.europa.eu` for ~10 minutes; the CLI reports
  that as `RATE_LIMITED` and never retries it. Keep runs to a handful of queries.
- **Credit the source.** Content is © European Labour Authority (re-use authorised
  with acknowledgement); vacancy texts belong to the employers who posted them.
  Personal job search only - no bulk export or republishing.

## Commands

### Search vacancies

```bash
bun run .agents/skills/eures-search/cli/src/cli.ts search [-q "<keywords>"] [-l <provinces>] [flags]
```

- `--query <text>` / `-q <text>` - keywords. **Words are OR-ed** and ranked by
  relevance (`"software engineer"` also matches "Service Engineer"); the API has no
  phrase or AND operator. Matches title, description and ESCO occupation.
- `--title-only` - match the keywords in the job **title** only. Far more precise:
  `-q optical --title-only` returns the ~10 optics roles in NL instead of thousands
  of loose matches. Use it for specialist titles.
- `--location <list>` / `-l <list>` - comma-separated **provinces** by English or Dutch
  name or NUTS-2 code: `groningen`, `friesland`, `drenthe`, `overijssel`,
  `gelderland`, `flevoland`, `noord-holland`, `zeeland`, `utrecht`, `zuid-holland`,
  `noord-brabant`, `limburg` (or `nl11`...`nl42`). Default: all of the Netherlands.
  EURES filters by region, not city or radius - a city name is rejected.
- `--jobage <days>` - first published within N days. Applied client-side on `date`
  (EURES's own period filter keys on the last-modified date, which werk.nl bumps on
  every repost), so a page can return fewer than `--limit` results.
- `--sort relevance|recent` - default `relevance` with `-q`, `recent` without.
- `--page <n>` - 1-indexed API page of 50 results. Default 1.
- `--limit <n>` / `-n <n>` - max results printed (client-side cap, max 50). Default 25.
- `--no-description` - drop descriptions from JSON (lean discovery pass).
- `--format json|table|plain` - default `json`.

**Search results already carry the description**, so do not loop `detail` over
search hits - with a 10 s crawl delay that is slow and wasteful. Use `detail` for
the deadline, salary, application link, or a single posting looked up by id/URL.

Query syntax: words are OR-ed and ranked by relevance; phrase quoting not honoured; no AND (use `--title-only` to tighten).

### Fetch one vacancy

```bash
bun run .agents/skills/eures-search/cli/src/cli.ts detail <id|url> [--format json|plain]
```

`id` is a search result's `id`; a `https://europa.eu/eures/portal/jv-se/jv-details/<id>`
URL works too. Adds `deadline`, `salary`, `working_languages`, `apply_url` (the
employer's own vacancy page), `application_methods`, and `source_reference`
(`WERKNL<number>` for werk.nl vacancies). Contact persons' names and phone numbers
are deliberately left out.

## Usage examples

```bash
# Optics roles anywhere in NL, title match only
bun run .agents/skills/eures-search/cli/src/cli.ts search -q "optical" --title-only --format table

# Photonics / optical engineering within ~1 h of Utrecht
bun run .agents/skills/eures-search/cli/src/cli.ts search -q "optical engineer" -l utrecht,zuid-holland,noord-holland,gelderland,noord-brabant --limit 20 --format table

# Scientific software roles in Utrecht province, last 14 days
bun run .agents/skills/eures-search/cli/src/cli.ts search -q "software engineer" -l utrecht --jobage 14 --format table

# Metrology roles in Noord-Brabant (Eindhoven / Brainport)
bun run .agents/skills/eures-search/cli/src/cli.ts search -q "metrology" -l noord-brabant --format table

# Quantum roles in Zuid-Holland (Delft / Leiden), titles only
bun run .agents/skills/eures-search/cli/src/cli.ts search -q "quantum" --title-only -l zuid-holland --format table

# Full detail for one vacancy
bun run .agents/skills/eures-search/cli/src/cli.ts detail NWI5MWU0MTYtZDc5ZS1kYzM3LWUwNjMtNjg5M2IyMGFkZTUwIDQy --format plain
```

## Output formats

| Format | Best for |
|--------|----------|
| `json` | Default - programmatic use; the only format carrying descriptions |
| `table` | Quick scanning (title, company, region, date, origin, id) |
| `plain` | Reading one vacancy (`detail`) |

Search JSON is `{ "meta": { "count", "page", "page_size", "total", "origins", "source" }, "results": [...] }`.
Each result has `id`, `title`, `company`, `location`, `date` (first published,
`YYYY-MM-DD`), `updated`, `url`, `origin`, `contract`, `schedule`, `language`,
`description`; missing values are `null`. `meta.origins` counts the **whole query's**
hits per data origin (e.g. `{"werk.nl": 3165, "eures-cp-1": 1}`). Errors go to
**stderr** as `{ "error": "...", "code": "..." }` with exit code `1`; `RATE_LIMITED`
means the EC edge is throttling this IP (wait, do not retry).

## Notes

- **`company` is `null` for almost every werk.nl vacancy** - EURES does not carry the
  employer name for them. This is the data, not a broken parser: the employer
  usually appears in the description's first line or the `apply_url` domain. Health
  checks must not flag this portal as degraded for null companies.
- werk.nl descriptions on EURES are a **summary** (often cut with "..."); the full
  text is on the employer's page at `apply_url`.
- `location` is a NUTS-3 region ("Utrecht (NL350)", "Arnhem-Nijmegen (NL226)") in
  search results; `detail` adds the city.
- Most werk.nl vacancies are Dutch-language even when the title is English; check
  `working_languages` in `detail` against the Language Gate.
- `origin` is decoded from the id itself (base64 of `"<reference> <connectionPoint>"`):
  connection point 42 is werk.nl; others are labelled `eures-cp-<n>`.
- Many werk.nl vacancies come through staffing agencies (`contract: temporary`), and
  the same role can appear several times (one per region or repost) - deduplicate
  on title + description.
