---
name: photonjobs-search
version: 1.0.0
description: >
  Use this skill to search PhotonJobs (find.photonjobs.nl), PhotonDelta's job board
  for the Dutch integrated-photonics ecosystem, or to look up one PhotonJobs
  posting. ~100 vacancies from photonics companies and their partners in the
  Netherlands (TNO, EFFECT Photonics, SMART Photonics, PhotonFirst, Bright
  Photonics, Aircision, ...), mostly around Eindhoven, Nijmegen and Delft. Trigger
  phrases: photonics jobs Netherlands, PhotonDelta vacancies, photonjobs,
  integrated photonics jobs, optical engineer jobs Eindhoven, fotonica vacatures,
  vacatures fotonica, banen in de fotonica, look up this PhotonJobs vacancy.
context: fork
enabled: true  # set to false to keep this portal installed but have /scrape skip it
allowed-tools: Bash(bun run .agents/skills/photonjobs-search/cli/src/cli.ts *)
---

# PhotonJobs Search Skill (Netherlands, photonics)

Search **[PhotonJobs](https://find.photonjobs.nl/jobs)**, the job board PhotonDelta
runs for the Dutch integrated-photonics ecosystem. No login, no API key, **zero
runtime dependencies** - it runs with just `bun`.

**How it reads the board:** PhotonJobs runs on Getro, a Next.js app that
server-renders every page with its job data embedded as JSON (`__NEXT_DATA__`).
The CLI reads those public pages. It never calls Getro's API (`api.getro.com`),
whose robots.txt disallows everything; `find.photonjobs.nl`'s own robots.txt has
no rule for general user agents.

**Why a CLI rather than `site:` queries:** WebSearch returned nothing for
`site:find.photonjobs.nl` on 2026-10-20, so the old fallback query saw almost none
of this board.

## Commands

### Search jobs

```bash
bun run .agents/skills/photonjobs-search/cli/src/cli.ts search [-q "<keywords>"] [-l <places>] [flags]
```

- `--query <text>` / `-q <text>` - keywords, matched by the board itself (title,
  company, skills and company tags, loosely: `-q optical` also returns a
  Financial Accountant at a photonics company). Without `-q` you get the **20 most
  recently added jobs**, which spans roughly 2-3 weeks of postings.
- `--location <list>` / `-l <list>` - comma-separated place names, OR-ed, matched
  client-side on city, province and country (`eindhoven`, `nijmegen`,
  `"north brabant"`, `netherlands`).
- `--jobage <days>` - added to the board within N days (client-side on `date`).
- `--page <n>` - only `1` is accepted. The board renders the first 20 matches of a
  query and no more (further pages come from the disallowed Getro API). When
  `meta.truncated` is `true`, narrow the query instead.
- `--limit <n>` / `-n <n>` - max results printed (max 20). Default 20.
- `--format json|table|plain` - default `json`.

Search results carry no description; use `detail` for it.

Query syntax: keywords are matched loosely by the board itself; phrase quoting and OR not verified.

### Fetch one job

```bash
bun run .agents/skills/photonjobs-search/cli/src/cli.ts detail <id|url> [--format json|plain]
```

`id` is a search result's numeric `id`; a
`https://find.photonjobs.nl/companies/<org>/jobs/<id>-<slug>` URL works too. Adds
the full `description`, `status`, `expires`, `employment_types` and `salary` (when
the employer publishes one).

## How `/scrape` should use it

The whole board is ~100 jobs, so two or three calls cover it:

1. `search --jobage 14` - every job added in the scrape window (the 20 newest
   reach back further than 14 days).
2. One or two keyword passes for older roles still open:
   `search -q "optical"`, `search -q "physicist"`, `search -q "metrology"`.

Each call waits 5 s after the previous one.

## Usage examples

```bash
# Everything added in the last two weeks
bun run .agents/skills/photonjobs-search/cli/src/cli.ts search --jobage 14 --format table

# Optical / photonics roles, any age
bun run .agents/skills/photonjobs-search/cli/src/cli.ts search -q "optical" --format table

# Engineering roles in Eindhoven or Nijmegen
bun run .agents/skills/photonjobs-search/cli/src/cli.ts search -q "engineer" -l eindhoven,nijmegen --format table

# Scientist / researcher roles
bun run .agents/skills/photonjobs-search/cli/src/cli.ts search -q "scientist" --format plain

# Full text of one job
bun run .agents/skills/photonjobs-search/cli/src/cli.ts detail 96537278 --format plain
```

## Output formats

| Format | Best for |
|--------|----------|
| `json` | Default - programmatic use |
| `table` | Quick scanning (title, company, location, date, id) |
| `plain` | Reading results or one job (`detail`) |

Search JSON is `{ "meta": { "count", "page", "total", "truncated", "source" }, "results": [...] }`.
Each result has `id`, `title`, `company`, `location`, `date` (added to the board,
`YYYY-MM-DD`), `url` (the PhotonJobs page), `apply_url` (the employer's own
posting), `work_mode`, `seniority`, `skills`; missing values are `null`.
`meta.total` is the board's match count for the query; `truncated` is `true` when
that exceeds the 20 it renders. Errors go to **stderr** as
`{ "error": "...", "code": "..." }` with exit code `1`.

## Notes

- **The board mixes industry and academic posts.** TU/e PhD and assistant-professor
  vacancies appear next to industry roles, as do HR, finance and operator jobs at
  photonics companies. Filter them in ranking, not here.
- **Overlap with the company watchlist.** Many PhotonJobs employers (TNO, EFFECT
  Photonics, SMART Photonics, Nobleo, Sioux, ...) are also on
  `company-watchlist-search`. Deduplicate on `apply_url` / title + company.
- `apply_url` usually points at the employer's ATS or careers page; for jobs hosted
  on the board itself it equals `url`.
- `seniority` (`entry-level`, `mid-senior`, `senior`, `internship`, ...) is Getro's
  own classification and is often `null`.
- Dates: `date` comes from Getro's `createdAt` (when the board picked the job up),
  which can be later than the employer's own publication date.
