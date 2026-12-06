---
name: magnet-search
version: 1.0.0
description: >
  Use this skill to search Magnet.me, the Dutch career network for students,
  graduates and young professionals, or to look up one Magnet.me vacancy. Covers
  jobs, traineeships, graduate schemes and internships across the Netherlands
  (ASML, TNO, SMART Photonics, ESA ESTEC, consultancies, government), read from
  Magnet.me's public jobs feed. Strong on starter and first-industry-job roles.
  Trigger phrases: Magnet.me jobs, starter jobs Netherlands, graduate jobs
  Netherlands, traineeship Netherlands, first job after PhD Netherlands,
  vacatures voor starters, traineeships, startersfuncties, werk na je promotie,
  look up this Magnet.me vacancy.
context: fork
enabled: true  # set to false to keep this portal installed but have /scrape skip it
allowed-tools: Bash(bun run .agents/skills/magnet-search/cli/src/cli.ts *)
---

# Magnet.me Search Skill (Netherlands)

Search **[Magnet.me](https://magnet.me/nl-NL/vacatures)**, a Dutch career network
of 6,000+ employers aimed at students, graduates and young professionals. No login,
no API key, **zero runtime dependencies** - it runs with just `bun`.

**How it reads the site:** Magnet.me's `llms.txt` points automated clients to
`https://magnet.me/jobs.ndjson`, a public feed of every open job, and its
robots.txt disallows the `query=` / `country=` search URLs. So `search`
downloads the feed for the `--jobage` window (via the feed's own `since`
parameter) and does **all filtering client-side**. `detail` reads one public job
page's schema.org `JobPosting` data.

## Commands

### Search jobs

```bash
bun run .agents/skills/magnet-search/cli/src/cli.ts search [-q "<keywords>"] [-l <cities>] [flags]
```

- `--query <text>` / `-q <text>` - keywords. Words are **AND-ed**, `"quoted phrases"`
  stay together, and an upper-case `OR` separates alternatives:
  `-q 'optic OR photonic OR "applied physics"'`. Matching is substring-based and
  accent/case-insensitive on title, company and the feed's description teaser.
  Use stems: `optic` catches optics and optical, `photonic` catches photonics.
  (`physic` also catches "physician", so prefer `physicist`/`natuurkund`.)
- `--title-only` - match keywords in the title only.
- `--location <list>` / `-l <list>` - comma-separated **cities**, exact match:
  `utrecht,amersfoort,eindhoven`. Den Haag / The Hague and Den Bosch /
  's-Hertogenbosch are aliased (the feed uses both spellings).
- `--country <cc|any>` - default `NL`; `any` includes the few foreign listings.
- `--type <list>` / `-t <list>` - `job`, `traineeship`, `graduate-scheme`,
  `internship`, `graduate-internship`, `placement`, `event`, `inhouse-day`,
  `business-course`. Default: all.
- `--function <list>` - Magnet.me job functions: `engineering`, `research`, `it`,
  `analyst`, `consulting`, `finance`, `product-management`, ... (unknown values
  are rejected with the full list). Default: all.
- `--language nl|en` - posting language.
- `--remote` - remote jobs only.
- `--jobage <days>` - updated or published within N days. Default **14**, max 120.
  A bigger window means a bigger download (~5 MB per 14 days).
- `--page <n>` / `--limit <n>` - client-side paging, newest first. Default 25 per
  page, max 100.
- `--no-description` - drop the teaser.
- `--format json|table|plain` - default `json`.

Query syntax: words are AND-ed; double quotes inside the argument keep a phrase together (e.g. `--query '"applied physics"'`); upper-case `OR` separates alternatives; matching is a local substring test, so stems work (`optic`).

### Fetch one job

```bash
bun run .agents/skills/magnet-search/cli/src/cli.ts detail <id|url> [--format json|plain]
```

`id` is a search result's numeric `id`; `magnet.me/en/opportunity/<id>/...` and
`magnet.me/nl-NL/vacature/<id>/...` URLs work too. Returns the full `description`,
`date` (posted), `valid_through`, `employment_type`, `salary` (when published),
and `company_careers_url`.

## How `/scrape` should use it

One feed download serves every query in a run (cached 15 minutes), so several
narrow searches cost no more than one:

```bash
bun run .agents/skills/magnet-search/cli/src/cli.ts search -q 'optic OR photonic OR metrolog OR laser OR physicist OR natuurkund' --type job,traineeship,graduate-scheme --format json
bun run .agents/skills/magnet-search/cli/src/cli.ts search -q 'quantum OR cryogen OR "scientific software" OR "research software"' --type job,traineeship --format json
bun run .agents/skills/magnet-search/cli/src/cli.ts search -q 'scientist OR physicist OR R&D OR "data scientist"' --title-only -l utrecht,amersfoort,hilversum,nieuwegein,zeist,houten,bilthoven --type job,traineeship --format json
```

Broad local queries need `--title-only`: some employers' teasers repeat the
same boilerplate on every vacancy, so matching descriptions near Utrecht pulls in
dozens of installation-engineering jobs. `--function engineering` on its own is
dominated by construction and installation roles.

## Usage examples

```bash
# Photonics / optics / metrology roles posted or updated in the last 14 days
bun run .agents/skills/magnet-search/cli/src/cli.ts search -q 'optic OR photonic OR metrolog' --type job --format table

# Research and engineering jobs in and around Utrecht
bun run .agents/skills/magnet-search/cli/src/cli.ts search --function research,engineering -l utrecht,amersfoort,nieuwegein --format table

# Traineeships and graduate schemes, English-language postings
bun run .agents/skills/magnet-search/cli/src/cli.ts search --type traineeship,graduate-scheme --language en --format table

# Deep-tech investment / venture roles
bun run .agents/skills/magnet-search/cli/src/cli.ts search -q 'venture OR "investment analyst" OR "investment associate"' --format table

# Full text of one vacancy
bun run .agents/skills/magnet-search/cli/src/cli.ts detail 1095954 --format plain
```

## Output formats

| Format | Best for |
|--------|----------|
| `json` | Default - programmatic use |
| `table` | Quick scanning (title, company, location, date, type, id) |
| `plain` | Reading results with their teaser, or one job (`detail`) |

Search JSON is `{ "meta": { "count", "page", "page_size", "total", "feed_jobs", "feed_skipped", "since", "cached", "source" }, "results": [...] }`.
Each result has `id`, `title`, `company`, `location` (`"Utrecht, NL"`), `date`,
`url` (English job page), `url_nl`, `type`, `functions`, `language`, `remote`,
`valid_through`, `description` (teaser); missing values are `null`. `total` is the
number of matches in the window; `feed_jobs` the number of jobs in the window
before filtering. Errors go to **stderr** as `{ "error": "...", "code": "..." }`
with exit code `1`.

## Notes

- **`date` is the feed's `timestamp`, "last updated/publication"**, so an older
  vacancy that was edited reappears in a short window. `detail`'s `date` is the
  JobPosting `datePosted`.
- **Descriptions in search are 250-character teasers** (often cut with "…"). Run
  `detail` before scoring a promising hit.
- **The feed mixes industry and academia.** TU Delft / VU PhD and postdoc posts
  appear alongside industry jobs; filter them in ranking.
- Most postings are Dutch (`language: nl`, ~80%); check the Language Gate on
  `detail` text, not the title.
- A handful of records carry an odd `countryCode` (e.g. a Rotterdam job marked
  `US`); the default `--country NL` drops those. Use `--country any` to see them.
- Overlap: many employers here (ASML, TNO, SMART Photonics) are also on
  `company-watchlist-search`; deduplicate on title + company.
