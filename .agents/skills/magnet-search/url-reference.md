# Magnet.me - URL & feed reference

Recon done 2026-10-20 for `/add-portal`.

## Access gate (Step 2.4)

| Check | Finding |
|-------|---------|
| `https://magnet.me/robots.txt` | `User-Agent: *` / `Allow: /`; disallows `/_/*query=*`, `/en/*query=*`, `/nl-NL/*query=*` (and the same for `country=`), plus admin/analytics/apply paths. `/jobs.ndjson` and job pages are allowed |
| `https://magnet.me/llms.txt` | Names `https://magnet.me/jobs.ndjson` as the "machine-readable feed of currently public jobs" to use "when you need structured job data at scale instead of crawling search result pages"; asks clients to "avoid crawling arbitrary search-query permutations" and not to derive filtered listing URLs from the feed |
| `python3 tools/robots_check.py 'https://magnet.me/jobs.ndjson?since=...'` | `ALLOWED` |
| Login | Not needed for the feed or job pages |
| Bot protection | None seen; the honest UA `Mozilla/5.0 (compatible; magnet-cli/1.0)` gets `200` |

The CLI therefore never requests `/nl-NL/vacatures?query=...`-style search pages.

## Feed

`GET https://magnet.me/jobs.ndjson[?since=<ISO-8601>]`

- `Content-Type: application/x-ndjson;charset=utf-8`, `Cache-Control: max-age=300`.
- One JSON object per line.
- `since` returns jobs whose `timestamp` is at or after it. On 2026-10-20,
  `since=2026-10-06T00:00:00Z` (14 days) returned **7,846 jobs, 5.1 MB, ~2 s**.

Per line:

| Field | Example / notes |
|-------|-----------------|
| `id` | `"1095954"` (string) |
| `role` | job title |
| `company` | employer name (string) |
| `companyId` | `"2302"` |
| `location` | `{ "city": "Veldhoven", "countryCode": "NL" }`; 7,784/7,846 NL; both "Den Haag" and "The Hague" occur |
| `remote` | boolean (88 true) |
| `employment` | always `null` in the sample |
| `tag` | `JOB` 6865, `INTERNSHIP` 671, `TRAINEESHIP` 165, `GRADUATE_INTERNSHIP` 104, `EVENT` 27, `PLACEMENT` 7, `INHOUSE_DAY` 5, `GRADUATE_SCHEME` 1, `BUSINESS_COURSE` 1 |
| `jobFunctions` | `["RESEARCH", "ENGINEERING"]`; 26 values seen (see `FUNCTIONS` in `cli/src/helpers.ts`) |
| `language` | `nl` 6315, `en` 1531 |
| `description` | plain-text teaser, max ~250 characters, no HTML |
| `timestamp` | ISO, "last updated/publication" |
| `validThrough` | ISO or `null` (set on ~40%) |
| `pages` | `{ "en": "https://magnet.me/en/opportunity/<id>/<slug>", "nl": "https://magnet.me/nl-NL/vacature/<id>/<slug>" }` |

## Detail

`GET https://magnet.me/en/opportunity/<id>` -> `301` to `/en/opportunity/<id>/<slug>`;
an unknown id -> `404`.

The page carries `<script type="application/ld+json">` blocks: a `JobPosting`
(plus `WebSite` and `BreadcrumbList`). JobPosting fields used: `title`,
`description` (HTML, full text, ~6k characters for the ASML sample), `datePosted`,
`validThrough`, `employmentType` (`FULL_TIME`, `INTERN`, ...), `directApply`,
`hiringOrganization` (`name`, `url` = Magnet company page, `sameAs` = employer
careers site), `jobLocation.address` (`addressLocality`, `addressRegion`,
`addressCountry`), `baseSalary` when present. `<link rel="canonical">` gives the
slugged URL.
