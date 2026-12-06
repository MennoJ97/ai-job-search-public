# PhotonJobs - URL & page-data reference

Recon done 2026-10-20 for `/add-portal`. PhotonJobs (`find.photonjobs.nl`) is
PhotonDelta's job board, hosted on Getro. Getro boards are Next.js apps: every page
is server-rendered and embeds its Redux state in
`<script id="__NEXT_DATA__" type="application/json">`. The CLI reads that blob
from the public pages. Getro's JSON API is not used.

## Access gate (Step 2.4)

| Check | Finding |
|-------|---------|
| `https://find.photonjobs.nl/robots.txt` | One group for `ExaSearchBot`, `AhrefsBot`, `meta-externalagent` (`Disallow:` empty, `Crawl-delay: 10`). **No `User-agent: *` group**, so nothing is disallowed for other agents. Sitemap: `/sitemap.xml` |
| `https://api.getro.com/robots.txt` | `User-agent: *` / `Disallow: /` - **not used** |
| `python3 tools/robots_check.py https://find.photonjobs.nl/jobs` | `ALLOWED` |
| Login | Not needed for `/jobs` or job pages |
| Bot protection | None seen: the honest UA `Mozilla/5.0 (compatible; photonjobs-cli/1.0)` gets `200` everywhere |
| Volume | 97 jobs on 2026-10-20 (`jobs.total`), all in the Netherlands |

## Search

`GET https://find.photonjobs.nl/jobs` or `GET https://find.photonjobs.nl/jobs?q=<keywords>`

| Parameter | Effect |
|-----------|--------|
| `q` | Server-side keyword filter (`q=optical` -> `total: 23`). Loose matching: also hits company tags |
| `page` | **Ignored** - `?page=2` returns the same first 20 |

`props.pageProps.initialState.jobs`:

| Field | Notes |
|-------|-------|
| `found[]` | Up to 20 jobs, newest first |
| `total` | Match count for the query (the whole board without `q`) |

Per job (`found[]`): `id` (number), `title`, `slug` (`<id>-<kebab-title>`), `url`
(employer's posting, or the board page for board-hosted jobs), `createdAt` (epoch
**seconds**), `locations` (`["Eindhoven, Netherlands"]`), `searchableLocations`
(city, province, country, `"Europe"`), `locationDetails`, `workMode` (`on_site`,
`hybrid`, `remote`, null), `seniority` (`entry_level`, `associate`, `mid_senior`,
`senior`, `cxo`, `internship`, null), `skills[]`, `source` (`career_page`, ...),
`organization` (`name`, `slug`, `industryTags[]`, `headCount`, `stage`, `logoUrl`),
`compensation*`, `hasDescription`, `featured`.

The 20 newest jobs spanned 2026-09-29 to 2026-10-16 (17 days) on 2026-10-20.

## Detail

`GET https://find.photonjobs.nl/companies/<org-slug>/jobs/<id>[-<slug>]`

The org slug is not checked: `/companies/-/jobs/97189238` resolves the job by id.
An unknown id returns `404` (Next.js `/404` page).

`props.pageProps.initialState.jobs.currentJob`: `id` (string), `title`, `slug`,
`url`, `description` (employer HTML), `postedAt` / `descriptionLastUpdatedAt` /
`expiresAt` / `closedAt` / `deactivatedAt` (ISO), `status` (`active`, ...),
`employmentTypes[]` (`full_time`, ...), `locations[]` (`{id, name, placeId}`),
`organization` (`id`, `domain`, `name`, `logoUrl`), `applicationMethod`,
`compensationAmountMinCents` / `MaxCents`, `compensationCurrency`,
`compensationPeriod` (`period_not_defined`, ...), `jobFunctions[]`.

## Sitemap

`/sitemap.xml` lists the board pages, ~67 company pages and ~78 job pages
(`/companies/<org>/jobs/<id>-<slug>`). The CLI does not use it; it is an
alternative full index if the `?q=` rendering ever goes away.
