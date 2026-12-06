---
name: brainport-search
version: 1.0.0
description: >
  Use this skill to search the Brainport Eindhoven job list
  (brainporteindhoven.com/int/work/jobs), Brainport Development's aggregator of
  ~37,000 vacancies in the Eindhoven region, Noord-Brabant, Noord/Midden-Limburg and
  Arnhem-Nijmegen, or to look up one of its vacancies. It gathers postings from
  werk.nl, Nationale Vacaturebank, Indeed, Adzuna, academictransfer and employer
  sites (ASML, SMART Photonics, TNO, Bright Photonics, imec, ...) with the employer
  name attached. Trigger phrases: Brainport jobs, jobs in Eindhoven, high-tech jobs
  Eindhoven, semiconductor jobs Brabant, photonics jobs Eindhoven, jobs in
  Nijmegen, vacatures Eindhoven, vacatures Brainport, banen in Brabant, werken in
  de Brainport-regio, look up this Brainport vacancy.
context: fork
enabled: true  # set to false to keep this portal installed but have /scrape skip it
allowed-tools: Bash(bun run .agents/skills/brainport-search/cli/src/cli.ts *)
---

# Brainport Search Skill (Netherlands: Eindhoven, Brabant, Arnhem-Nijmegen)

Search the **[Brainport Eindhoven job list](https://brainporteindhoven.com/int/work/jobs)**,
run by Brainport Development on partout.dev's data platform. No login and no
user-supplied key. The skill has **zero runtime dependencies** and runs with just `bun`.

**How it reads the list:** the jobs page embeds a widget
(`<joblist-data-platform api-url=... api-token=...>`) whose JavaScript calls
`brainport-joblist.partout.dev/api/v1/vacancies` with that public bearer token
for every anonymous visitor. On each run the CLI fetches the page, reads the token,
and makes the same request. The token is kept **in memory only**: never written to
disk, the repo or any output. The user approved this approach on 2026-10-20. Both
robots.txt files allow the paths used, and Brainport's disclaimer has no clause on
automated access. If the API ever answers 401/403 (`AUTH_REJECTED`), the token
route has been closed: stop and record the board as not covered. Do not look for
another way in.

**Personal job search only.** Keep volume low: a handful of searches per
`/scrape`, no bulk export or republishing. Vacancy texts belong to the employers
and the boards they came from.

## Commands

### Search vacancies

```bash
bun run .agents/skills/brainport-search/cli/src/cli.ts search [-q "<keywords>"] [-l <places>] [-r <regions>] [flags]
```

- `--query <text>` / `-q <text>` - keywords, matched by the API in the title,
  description and company. All the words must match: `"optical engineer"` returns 32
  rows, `optical` returns 47. Quotes do nothing. With `-q`, results are ordered by
  relevance. Without it, they come **newest first**.
- `--location <list>` / `-l <list>` - comma-separated place names, OR-ed. Matching
  is exact but case-insensitive: `eindhoven,veldhoven,"son en breugel",nijmegen`.
  Places outside the covered regions (e.g. `utrecht`) return nothing.
- `--region <list>` / `-r <list>` - comma-separated regions, OR-ed:
  `brainport` (Eindhoven area, ~10.5k), `brabant` (all of Noord-Brabant),
  `arnhem-nijmegen` (~5.3k), `limburg` (Noord & Midden-Limburg). The default is
  everything (~37k).
- `--language en|nl` - posting language. About 6% of the list is English (2,239
  rows), 10% in the Brainport region.
- `--remote` - only vacancies marked remote-possible.
- `--jobage <days>` - dated within N days. This is client-side on `job_date`, over
  the 100 rows of the requested page.
- `--page <n>` - API page of 100 rows (1-indexed). `meta.more_pages` says whether
  another page exists.
- `--limit <n>` / `-n <n>` - max results printed (max 100). Default 100.
- `--format json|table|plain` - default `json`.

**Search results already carry the description** (see Notes for its limits). Use
`detail` for the extra fields or to re-check a single id.

Query syntax: every word must match, in any order; quotes do nothing; no OR.

### Fetch one vacancy

```bash
bun run .agents/skills/brainport-search/cli/src/cli.ts detail <id> [--format json|plain]
```

`id` is a search result's 32-character `id`. The API has **no per-vacancy route**
(`vacancies/<id>` is a 404). `detail` instead makes the request the widget uses for
its favourites list, `vacancies?filter[id][]=<id>`. It returns the same record plus
`hours_per_week`, `profession`, `isco`, `industry`, `organization_size`,
`postal_code`, `posting_count` and `regions`. There is no Brainport page per
vacancy: `url` is the source posting.

## How `/scrape` should use it

Pick the regions within your commute; the examples below use
`brainport,brabant,arnhem-nijmegen`. On 2026-10-20, every core keyword
had fewer than 100 matches in those regions, so a single page covers each one:

```bash
bun run .agents/skills/brainport-search/cli/src/cli.ts search -q photonics -r brainport,brabant,arnhem-nijmegen --jobage 14
bun run .agents/skills/brainport-search/cli/src/cli.ts search -q optical -r brainport,brabant,arnhem-nijmegen --jobage 14
bun run .agents/skills/brainport-search/cli/src/cli.ts search -q metrology -r brainport,brabant,arnhem-nijmegen --jobage 14
bun run .agents/skills/brainport-search/cli/src/cli.ts search -q laser -r brainport,brabant,arnhem-nijmegen --jobage 14
bun run .agents/skills/brainport-search/cli/src/cli.ts search -q physicist -r brainport,brabant,arnhem-nijmegen --jobage 14
bun run .agents/skills/brainport-search/cli/src/cli.ts search -q quantum -r brainport,brabant,arnhem-nijmegen --jobage 14
```

Add `"scientific software"`, `"data scientist"` or `optics` when a run has room.
Each call takes ~6 s (two requests 3 s apart). If `meta.total` for a keyword ever
exceeds 100, also fetch `--page 2`: keyword results are relevance-ordered, so
`--jobage` alone cannot see past page 1.

**Deduplicate before ranking.** The list aggregates other boards that `/scrape`
already covers:

- **werk.nl** (about two-thirds of the rows): the same vacancy is in `eures-search`
  under the external reference `WERKNL<n>` for `https://www.werk.nl/nl/vacatures/<n>`.
  Brainport adds the **employer name**, which EURES lacks for werk.nl vacancies.
  Never fetch the werk.nl URL itself: werk.nl's terms ban scrapers.
- **Indeed** (`nl.indeed.com/viewjob?jk=...`, `indeed.com/viewjob`): robots.txt
  disallows every Indeed job page. Judge the vacancy from this API's
  `description`, then **find the employer's own posting** (company watchlist,
  careers page, or a WebSearch for title + company) and use that as the
  posting URL.
- **Nationale Vacaturebank** (`nationalevacaturebank.nl`): its vacancy pages sit
  behind a consent wall and its API is robots-disallowed. Find the employer's
  posting, as for Indeed.
- **Adzuna, careerjet, vacant.nl, jobbird**: also aggregators. Look for the
  employer's posting.
- **Employer sites, academictransfer, PhotonJobs employers** (ASML, TNO, SMART
  Photonics, ...): dedupe against `company-watchlist-search` and
  `photonjobs-search` on title + company.

The same job can appear twice from two sources, with different ids and dates (e.g.
ASML's "Senior Integrated Optics Researcher" via two Adzuna links). `posting_count`
in `detail` counts the source postings the platform merged into one row.

## Usage examples

```bash
# Photonics roles anywhere on the list
bun run .agents/skills/brainport-search/cli/src/cli.ts search -q photonics --format table

# Optical engineering roles in the Eindhoven area, last two weeks
bun run .agents/skills/brainport-search/cli/src/cli.ts search -q "optical engineer" -r brainport --jobage 14 --format table

# English-language physics roles in Eindhoven, Veldhoven or Nijmegen
bun run .agents/skills/brainport-search/cli/src/cli.ts search -q physicist -l eindhoven,veldhoven,nijmegen --language en --format plain

# Everything new in Arnhem-Nijmegen today and yesterday (newest first without -q)
bun run .agents/skills/brainport-search/cli/src/cli.ts search -r arnhem-nijmegen --jobage 2 --format table

# Full record for one vacancy
bun run .agents/skills/brainport-search/cli/src/cli.ts detail bb99f6fafa95489e81669827b1e90883 --format plain
```

## Output formats

| Format | Best for |
|--------|----------|
| `json` | Default - programmatic use |
| `table` | Quick scanning (title, company, location, date, language, source, id) |
| `plain` | Reading results or one vacancy (`detail`) |

Search JSON is `{ "meta": { "count", "page", "last_page", "total", "more_pages", "source" }, "results": [...] }`.
Each result has these fields:

- `id`, `title`, `company`, `location`, `date` (`job_date`, `YYYY-MM-DD`)
- `url`: the source posting; `source`: its host, e.g. `werk.nl` or `nl.indeed.com`
- `language`, `contract_type`, `education_level`, `remote_possible`
- `salary`: e.g. `€6,250–10,583/month`, normalised to monthly by the platform
- `description`

Missing values are `null`. `meta.total` counts the matches for the API filters
before `--jobage` and `--limit` are applied. Errors go to **stderr** as
`{ "error": "...", "code": "..." }` with exit code `1`. `WIDGET_CHANGED` means the
page no longer embeds the widget as expected. `AUTH_REJECTED` means the token no
longer works.

## Notes

- **Descriptions are excerpts.** The platform stores a few paragraphs per posting
  (0-2,000 characters) and often cuts them mid-sentence. Some werk.nl rows have
  none. Read the employer's full posting before scoring a promising hit.
- **The list mixes industry and academic posts.** TU/e PhD and faculty vacancies
  appear next to industry roles, as do many staffing-agency and MBO-level jobs.
  Filter them in ranking per the deal-breakers in `04-job-evaluation.md`.
- **`job_date`** is when the platform picked the posting up. Unfiltered results run
  newest first, and the list adds ~100 vacancies a day in the Brainport region
  alone.
- **`salary`** uses the platform's monthly normalisation (`salary.from/to`). The
  source's own unit (annual `A`, monthly `M`, hourly `H`) is in the raw API's
  `from_rate`/`to_rate`. Most rows carry no salary.
- **`organization_size` and `industry`** are the platform's own guesses and are
  often wrong (SMART Photonics is listed as "1-9" employees, "Education /
  Research").
- The `/int` page's widget defaults to English-only postings in the Brainport
  region. This CLI applies neither default, so pass `--language en` or
  `-r brainport` to reproduce what the page shows.
