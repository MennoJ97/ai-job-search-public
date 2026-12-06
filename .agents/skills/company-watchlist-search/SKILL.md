---
name: company-watchlist-search
version: 1.0.0
description: >
  Use this skill to search the career pages of a curated watchlist of specific
  companies - Dutch photonics, quantum, semiconductor, space/aerospace, defence,
  energy-grid and innovation-investment employers (Smart Photonics, EFFECT Photonics, Signify,
  QuantWare, QphoX, Qblox, NXP, ASM, SiTime, Philips, Thales Nederland, Airbus
  Netherlands, NLR, GKN Fokker, Damen Naval, Nedinsco, ESA ESTEC, ISISPACE,
  cosine, TU Delft/QuTech, Alliander/Liander, Invest-NL, BOM and more, listed in companies.json) - by reading each company's own
  applicant-tracking-system feed (Ashby, Greenhouse, Lever, Recruitee, Workday,
  Homerun, Teamtailor, Personio, Workable, Eightfold, BambooHR, HR Office,
  SAP SuccessFactors, WordPress), or to look up one posting from those boards. Trigger phrases: jobs at my target companies,
  watchlist jobs, photonics jobs Netherlands, quantum jobs Delft, defence or
  space jobs Netherlands, company career pages, "does <company> have openings", vacatures bij doelbedrijven, werken bij,
  fotonica vacatures, vacatures Eindhoven/Delft/Enschede.
context: fork
enabled: true  # set to false to keep this portal installed but have /scrape skip it
allowed-tools: Bash(bun run .agents/skills/company-watchlist-search/cli/src/cli.ts *)
---

# Company Watchlist Search Skill

Searches a **curated list of employers' own career boards** instead of a job board.
Most company careers pages are rendered from a hosted applicant-tracking system
(ATS) that also publishes the same list as public JSON or XML. This skill reads
those feeds directly, normalizes them into the shared portal shape, and filters
them to the Netherlands by default. No authentication, no API keys, and **zero
runtime dependencies**: it runs with just `bun`.

The watchlist is data, not code: **`companies.json`** next to this file. Add a
company by adding one entry (see "Adding a company" below). No parser changes
are needed when its ATS is one of the ten supported.

> This is a fork-local skill built on the `/add-portal` contract (same `search` /
> `detail` commands, flags, JSON shape and error convention), so `/scrape`
> discovers it automatically. It differs from a portal in one way: there is no
> server-side search across companies. Each run fetches every selected board and
> filters client-side, so `--company`/`--sector` are the cheap way to narrow a run.

## Commands

### Search the watchlist

```bash
bun run .agents/skills/company-watchlist-search/cli/src/cli.ts search [flags]
```

| Flag | Meaning |
|------|---------|
| `--query`, `-q <text>` | Keywords. **Commas separate alternatives**; the words within one alternative must all appear. `-q "optical engineer, photonics"` = (optical AND engineer) OR photonics. Diacritic- and case-insensitive. Optional: no query returns every posting that passes the other filters. |
| `--match title\|full` | `title` (default) matches title + department. `full` also searches the description (only boards whose list feed carries one: Ashby, Greenhouse, Lever, Recruitee, Homerun, Teamtailor, Personio, Eightfold, WordPress; not Workday, Workable, BambooHR or HR Office). Expect more noise with `full`, because boilerplate mentions everything. |
| `--location`, `-l <text>` | `nl` (default) keeps postings in the Netherlands, by country name/code or a known Dutch city. `all` disables the filter. Any other text is a substring match, e.g. `-l Eindhoven`, `-l Germany`. |
| `--company`, `-c <ids>` | Comma-separated watchlist ids (see `companies`). Naming a disabled company runs it anyway. |
| `--sector`, `-s <names>` | Comma-separated sectors as used in `companies.json` (run `companies` to see them): currently `photonics`, `quantum`, `semicon`, `hightech`, `space`, `aerospace`, `defence`, `energy`, `research`, `investment`. |
| `--jobage <days>` | Posted within N days. **Undated postings are kept** (flag them "date unknown"). Workday reports "30+ days" as a bucket; those are dropped for any `--jobage` under 30. |
| `--limit`, `-n <n>` | Results per page (default 50). |
| `--page <n>` | 1-indexed page of `--limit` results. **Every page re-fetches every board**, so prefer one call with a large `--limit` (e.g. `--limit 500`) to paging. |
| `--format json\|table\|plain` | Default `json`. |

Query syntax: commas separate alternatives and the words within one alternative must all appear, in any order (`-q 'optical engineer, photonics'`); matching is a local, case- and diacritic-insensitive substring test, so quote characters are matched literally and return nothing; no OR.

### Fetch full job detail

```bash
bun run .agents/skills/company-watchlist-search/cli/src/cli.ts detail <company:job-id|url> [--format json|plain]
```

Takes the `id` a search result carries (`quantware:dd6f…`, `airbus:/job/Leiden/…`)
or a posting URL **on one of the watchlist's boards** (`https://jobs.ashbyhq.com/quantware/…`,
`https://job-boards.greenhouse.io/sitimecorporation/jobs/…`, a `*.myworkdayjobs.com`
link, …). Recruitee, Greenhouse and Homerun boards that publish on the employer's
own domain are accepted too, as the host of the company's `careersUrl`
(`careers.qblox.com/o/…`, `asm.com/open-vacancies/?gh_jid=…`,
`werkenbij.innovatiefondsnoordholland.nl/…`); the id is still looked up on that
company's own board. Any other URL is rejected with `BAD_ID` before a request is made.
Returns the full description as readable text, plus employment type and department
where the ATS supplies them.

### List the watchlist

```bash
bun run .agents/skills/company-watchlist-search/cli/src/cli.ts companies [--sector <s>] [--format json|table]
```

## Usage examples

```bash
# Everything new at the watchlist in the Netherlands, last 14 days
bun run .agents/skills/company-watchlist-search/cli/src/cli.ts search --jobage 14 --format table

# Photonics roles at the photonics companies
bun run .agents/skills/company-watchlist-search/cli/src/cli.ts search -s photonics -q "photonic, optical, laser, integrated" --format table

# Quantum / RF hardware roles around Delft
bun run .agents/skills/company-watchlist-search/cli/src/cli.ts search -s quantum -q "quantum, rf, cryogenic, microwave" -l Delft --format table

# Investment / fund-manager roles at the regional development companies (Dutch titles too)
bun run .agents/skills/company-watchlist-search/cli/src/cli.ts search -s investment -q "investment, investeringen, fondsmanager, analist" --format table

# Alliander/Liander roles worth a look (the board is mostly field/monteur work)
bun run .agents/skills/company-watchlist-search/cli/src/cli.ts search -s energy -q "r&d, research, data, digitalisering, meten, consultant elektriciteit, innovatie, analist" --format table

# Engineering roles at one company, anywhere in the world
bun run .agents/skills/company-watchlist-search/cli/src/cli.ts search -c sitime -q "engineer" -l all --format table

# Full posting text
bun run .agents/skills/company-watchlist-search/cli/src/cli.ts detail quantware:dd6f7584-20d8-4e3a-8359-e07950673d74 --format plain
```

## How `/scrape` should use it

The companies are already pre-selected, so the expensive part is volume, not
relevance. Per run:

1. **Small sectors** (`quantum`, `photonics`, `investment`, `space`, `research`): run
   `search -s <sector> --jobage 14` **without** a query and let the Step 3 fit
   check decide. A good-fit role at a target company is often titled in a way no
   query anticipates ("Process Engineer", "Device Metrology Lead").
2. **Large employers** (`semicon`, `hightech`, `aerospace`, `defence`, `energy`, and Signify
   in `photonics`: NXP, ASM, SiTime, Nearfield, Philips, Thales, Damen, GKN, Airbus, Alliander …): add `-q` with the priority category's keywords as comma
   alternatives, so a run doesn't return dozens of unrelated roles.
3. Pass `--limit 500` so the whole result arrives in one call.
4. Read `meta.errors` and report failed boards in the Step 5 summary. One
   board failing does not fail the run. A non-empty `meta.truncated` means a
   large board hit the page cap: narrow it with `-q`. A board that times out
   (ESA did on 2026-11-04) usually answers on a retry with `-c <id>` alone.
5. **First run for a company: drop `--jobage`.** The 14-day window only works
   once `seen_jobs.json` already holds a company's older postings. A company
   added to `companies.json` (or the whole watchlist, on its first run) gets one
   `search -c <id>` run **without** `--jobage`, so roles posted before it joined
   the watchlist are seen once. Without this, everything older than 14 days at
   the first run is never recorded: the 2026-11-04 backfill found 205 such
   postings, including good fits that had been open since June–September.

## Output formats

| Format | Best for |
|--------|----------|
| `json` | Default, for programmatic use |
| `table` | Quick human-readable scanning |
| `plain` | Reading a single job's full detail (`detail` command) |

Search JSON is
`{ "meta": { "count", "page", "total", "companiesQueried", "location", "errors": [{company, error}], "truncated": [ids] }, "results": [...] }`.
Each result has `id`, `title`, `company`, `location`, `date` (`YYYY-MM-DD` or
`null`), `url`, `department`, `sector`, and `source` (the ATS). Missing values are `null`.
Search results do **not** carry descriptions; use `detail` for a shortlisted job.
Errors go to **stderr** as `{ "error": "...", "code": "..." }` with exit code `1`.
A run exits `1` only when *every* selected board failed.

## Adding a company

1. Find the ATS: open the company's careers page and look for the job links or
   the embedded widget. The fingerprints and the slug location for each ATS are
   in `url-reference.md`.
2. Verify the feed answers (the commands are in `url-reference.md`), then add an entry:
   ```json
   { "id": "acme", "name": "Acme Photonics", "sector": "photonics", "ats": "recruitee",
     "board": "acmephotonics", "careersUrl": "https://acme.example/careers" }
   ```
   - Workday also needs `"workday": { "host": "wd3", "site": "<SiteName>" }`. `board` is the tenant.
   - Eightfold needs `"eightfold": { "domain": "<employer domain>" }`. `board` is the tenant.
   - SuccessFactors: `board` is the career-site host (`"jobs.esa.int"`). Optional
     `"successfactors": { "queries": ["quantum", "optic"], "locationsearch": "Netherlands" }`
     scopes a large site server-side (keywords, location, or both).
   - WordPress (no ATS, vacancies are a custom post type): `board` is the site origin
     (`"https://example.nl"`) and `"wordpress": { "postType": "<type>" }`. Find the
     type in `/wp-json/wp/v2/types`.
   - Lever boards on the EU cluster need `"region": "eu"`.
   - `defaultLocation` (single-site Dutch employers only) fills postings with no
     location and is appended to ones that name no Dutch place, such as an office name.
   - `department` (boards shared by a group of companies) keeps only postings whose
     department contains this text, e.g. `"department": "NTS Optel"` on NTS Group's board.
   - `"enabled": false` keeps an entry but skips it in default runs.
3. Check it: `search -c acme -l all --format table`.

Companies whose careers site has **no public feed** (custom-built sites, sites
that refuse automated requests, or feeds `robots.txt` disallows) cannot be
watched here. Those go in `.claude/skills/job-scraper/search-queries.md` as
WebSearch queries. ASML, TNO, Prodrive, VDL ETG and others live there. Always
check `robots.txt` before adding a feed (`python3 tools/robots_check.py <feed-url>`).

## Notes

- Volume: one request per board per run (Workday, Eightfold and SuccessFactors
  paginate, capped at 15, 20 and 20 pages, the last per keyword). Six boards are fetched in parallel. An
  honest `company-watchlist-cli/1.0` User-Agent is sent. These are the same public
  feeds the companies' own careers pages load.
- 429/5xx responses are retried with exponential backoff and jitter. A 404 board
  (renamed slug) yields zero jobs, not an error, so if a company suddenly shows
  nothing, re-check its slug.
- The Netherlands filter matches country names/codes and a list of Dutch towns
  in `cli/src/helpers.ts` (`NL_PLACES`). A posting whose location is only a town
  missing from that list is dropped. Add the town when that happens.
- Defence employers (Damen Naval, Thales, Hensoldt, Nedinsco) often require EU
  or Dutch nationality and security screening. Check the posting before scoring fit.
- Workday boards are filtered to the Netherlands **server-side** through the
  tenant's own country facet, so multi-site postings ("3 Locations") still come
  through.
- Some feeds carry no posting text: WordPress sites built with a page builder
  (Delft Circuits) and HR Office (Anteryon). `detail` then says so; read the
  posting URL with WebFetch.
