# ATS feed reference

The public, unauthenticated endpoints this skill reads, one per applicant-tracking
system, with the fields each adapter uses. Update this file (and
`cli/src/adapters.ts`) when an ATS changes its API. All endpoints were verified
live on 2026-10-20 unless noted.

No endpoint here needs a login or API key. They are the same feeds each company's
careers page renders from. Requests carry the User-Agent
`Mozilla/5.0 (compatible; company-watchlist-cli/1.0)`.

## Finding a company's ATS

Fetch the careers page (`python3 tools/fetch_page.py '<url>' --out <tmpfile>`) and
grep the HTML for:

| Fingerprint in the page | ATS | Where the slug is |
|---|---|---|
| `jobs.ashbyhq.com/<slug>` | ashby | URL path |
| `greenhouse.io/<slug>` / `boards.greenhouse.io/embed/job_board?for=<slug>` | greenhouse | path or `for=` |
| `jobs.lever.co/<slug>` / `jobs.eu.lever.co/<slug>` | lever | path (`.eu.` means `"region": "eu"`) |
| `<slug>.recruitee.com`, or an `RTWidget({"companies": [...]})` embed | recruitee | subdomain. The widget's company id is **not** the slug; open one job link to find the subdomain |
| `<tenant>.wdN.myworkdayjobs.com/<lang>/<site>` | workday | tenant, `wdN`, site |
| `<slug>.homerun.co`, `feed.homerun.co/<slug>` | homerun | subdomain |
| `<slug>.teamtailor.com` | teamtailor | subdomain |
| `<slug>.jobs.personio.de` / `.personio.com` | personio | subdomain |
| `apply.workable.com/<slug>` | workable | path |
| `<tenant>.eightfold.ai/careers` | eightfold | subdomain; `domain=` is the employer's web domain |
| `<slug>.bamboohr.com/careers` | bamboohr | subdomain |
| `<slug>.inhroffice.com` (HR Office) | hroffice | subdomain |
| `/job/<slug>/<id>/` links, `jobTitle-link` class, `performancemanager.successfactors.eu` scripts (SAP SuccessFactors Career Site Builder) | successfactors | the career-site host |
| WordPress site, no ATS (`/wp-json/` in the page, vacancies as posts) | wordpress | site origin + post type from `/wp-json/wp/v2/types` |

Two shortcuts:
- **Recruitee RTWidget:** the widget's company id (numeric or a hash like
  `gus9wgc5nh`) is not the subdomain. The offers carry a `mailbox_email` /
  `careers_url` naming the real one, which is how Smart Photonics' slug
  `smartphotonicsbv` was found.
- **Guessing slugs:** a guessed Greenhouse/Recruitee/Personio slug that returns
  jobs needs one more check, that the board's company name and offices match.
  QphoX (`qphox`) and Single Quantum (`singlequantum`) were confirmed that way.
## Endpoints

### Ashby
- `api.ashbyhq.com` publishes no `robots.txt` (it answers 401). This is Ashby's
  documented public Job Postings API, meant for custom careers pages.
- List: `GET https://api.ashbyhq.com/posting-api/job-board/{slug}` → `{ jobs: [...] }`
- Fields: `id`, `title`, `department`/`team`, `location`, `secondaryLocations[].location`,
  `address.postalAddress.addressCountry`, `publishedAt` (ISO), `isListed`, `jobUrl`,
  `employmentType`, `descriptionPlain`, `descriptionHtml`.
- Detail: no per-job endpoint is needed, because the list already carries `descriptionPlain`.
- Posting URL: `https://jobs.ashbyhq.com/{slug}/{id}`.

### Greenhouse
- List: `GET https://boards-api.greenhouse.io/v1/boards/{slug}/jobs?content=true` → `{ jobs: [...] }`
- Fields: `id`, `title`, `location.name`, `offices[].location`, `departments[].name`,
  `first_published` (preferred) / `updated_at`, `absolute_url`, `content`.
  **`content` is entity-escaped HTML** (`&lt;p&gt;`). `htmlToText` decodes it once.
- Detail: `GET https://boards-api.greenhouse.io/v1/boards/{slug}/jobs/{id}`.
- Note: `updated_at` is bumped in bulk when a company edits its board. Use
  `first_published` for posting age.

### Lever
- List: `GET https://api.lever.co/v0/postings/{slug}?mode=json` → `[...]`
  (EU boards: `api.eu.lever.co`).
- Fields: `id`, `text` (title), `categories.{location, allLocations, team, department, commitment}`,
  `createdAt` (epoch ms), `hostedUrl`, `descriptionPlain`, `lists[].{text, content}`, `additionalPlain`.
- Detail: `GET .../v0/postings/{slug}/{id}?mode=json`.

### Recruitee
- List: `GET https://{slug}.recruitee.com/api/offers/` → `{ offers: [...] }`
- Fields: `id`, `slug`, `title`, `status`, `location`, `locations[].{city, country}`, `country`,
  `published_at` (`"2026-10-07 10:03:21 UTC"`), `careers_url`, `department`,
  `description`, `requirements` (HTML), `employment_type_code`.
- Detail: from the list, by `id` or `slug`. A careers URL `…/o/{slug}` carries the slug.
- A wrong slug returns **404**.

### Workday
- List: `POST https://{tenant}.{wdN}.myworkdayjobs.com/wday/cxs/{tenant}/{site}/jobs`
  with body `{"appliedFacets": {...}, "limit": 20, "offset": N, "searchText": ""}`
  → `{ total, facets, jobPostings: [{ title, externalPath, locationsText, postedOn, bulletFields }] }`.
  - `limit` above 20 is rejected.
  - `total` is only reliable on the **first** page.
  - `postedOn` is relative text: `Posted Today`, `Posted Yesterday`, `Posted N Days Ago`, `Posted 30+ Days Ago`.
  - Facets nest and their parameter names are tenant-specific (Airbus:
    `locationMainGroup` → `locationCountry` / `locations`). The CLI walks the tree for
    values whose `descriptor` is Dutch, prefers a parameter containing "country", and
    re-queries with `appliedFacets: { <param>: [<ids>] }`. With no Dutch facet it falls
    back to `searchText: "Netherlands"`.
  - A wrong site name returns **422**, not 404.
- Detail: `GET https://{tenant}.{wdN}.myworkdayjobs.com/wday/cxs/{tenant}/{site}{externalPath}`
  → `jobPostingInfo.{title, jobDescription, location, additionalLocations, startDate, timeType, externalUrl}`.
- Posting URL: `https://{tenant}.{wdN}.myworkdayjobs.com/en-US/{site}{externalPath}`.

### Homerun
- List: `GET https://feed.homerun.co/{slug}` → Atom XML.
- Per `<entry>`: `<title>`, `<link href>`, `<id>` (`job_…`), `<description>` (CDATA HTML),
  `<department><name>`, `<location><name>`, `<type><name>`, `<updated>` (`"2026-06-18 15:14:53"`).
- Detail: from the feed, by `<id>` or by the first path segment of the posting URL
  (`https://{slug}.homerun.co/{job-slug}/nl`).
- Single-site companies often omit `<location>`. Set `defaultLocation` in the watchlist.

### Teamtailor
- List: `GET https://{slug}.teamtailor.com/jobs.rss` → RSS.
- Per `<item>`: `<title>`, `<link>` (`…/jobs/{numeric-id}-{slug}`), `<pubDate>` (RFC 2822),
  `<description>`, `<tt:department>`, `<tt:locations><tt:location><tt:city>/<tt:country>`.
- Detail: from the feed, by the numeric id.

### Personio
- List: `GET https://{slug}.jobs.personio.de/xml?language=en` → XML.
- Per `<position>`: `<id>`, `<name>`, `<office>`, `<additionalOffices><office>`,
  `<department>`, `<employmentType>`, `<createdAt>`,
  `<jobDescriptions><jobDescription><name>/<value>` (CDATA HTML).
- Posting URL: `https://{slug}.jobs.personio.de/job/{id}`.

### Workable
- List: `GET https://apply.workable.com/api/v1/widget/accounts/{slug}` → `{ jobs: [...] }`
- Fields: `title`, `shortcode`, `department`, `published_on`, `created_at`,
  `locations[].{city, region, country, hidden}`, `city`, `country`.
- Detail: `GET https://apply.workable.com/api/v2/accounts/{slug}/jobs/{shortcode}` →
  `description`, `requirements`, `benefits` (HTML), `location`, `published`, `type`.
- Posting URL: `https://apply.workable.com/{slug}/j/{shortcode}/`.

### Eightfold
- List: `GET https://{tenant}.eightfold.ai/api/apply/v2/jobs?domain={domain}&start=N&num=10[&location=Netherlands]`
  → `{ count, positions: [...] }`. At most 10 per call. `location` is a geo search, so the
  client-side NL filter still runs.
- Fields: `id`, `name` / `posting_name`, `location`, `locations[]`, `t_create` (epoch
  **seconds**), `canonicalPositionUrl`, `department`, `job_description` (HTML). `type` is
  the source label (`"ATS"`), not an employment type.
- Detail: `GET .../api/apply/v2/jobs/{id}?domain={domain}`.
- The `domain` must be the employer domain Eightfold knows (`stmicroelectronics.com`;
  `st.com` 404s).

### BambooHR
- List: `GET https://{slug}.bamboohr.com/careers/list` → `{ meta: { totalCount }, result: [{ id, jobOpeningName, departmentLabel, location.{city,state}, atsLocation.{city,state,country} }] }`.
  No posting date in the list.
- Detail: `GET .../careers/{id}/detail` → `result.jobOpening.{jobOpeningName, description (HTML), employmentStatusLabel, datePosted, jobOpeningShareUrl, location}`.
- Posting URL: `https://{slug}.bamboohr.com/careers/{id}`.

### HR Office (hroffice.nl)
- List: `GET https://{slug}.inhroffice.com/api/en/vacancies` → `[{ id, title, customFunction, city, country, publishDate }]`
  (`publishDate` is `DD-MM-YYYY`). Undocumented; it is what the portal's own page loads.
- No detail endpoint found (`/api/en/vacancies/{id}` returns the HTML shell), so
  `detail` has no description. Read the posting page.
- Posting URL: `https://{slug}.inhroffice.com/en/job/{id}` (redirects to `/nl/job/{id}`).

### SAP SuccessFactors Career Site Builder (HTML)
- List: `GET https://{host}/search/?q={keyword}&startrow=N` (server-rendered HTML,
  allowed by `robots.txt`; the `/services/` RSS is not). Page size is whatever the site
  renders (ESA 25, TU Delft ~14); the adapter advances `startrow` by the rows it got and
  stops on an empty page (cap 20 pages per keyword).
- Two templates:
  - **Tiles** (ESA): `<li class="job-tile …">` with `a.jobTitle-link[href=/job/…]`, and
    fields in `<div id="job-{id}-desktop-section-{field}-value">`. The location field is
    `multilocation` and joins sites with "•". The label span names the same id in
    `aria-describedby`, so the regex anchors on `id=`.
  - **Table** (TU Delft): `<tr class="data-row">` with `a.jobTitle-link`, `span.jobFacility`
    (faculty / QuTech), `span.jobShifttype` (deadline). No location column, so set `defaultLocation`.
- Neither template shows a posting date in the list. The detail page carries it.
- Detail: `GET https://{host}/job/{slug}/{id}/`. Read `itemprop="datePosted"` (`Fri Oct 16 00:00:00 UTC 2026`),
  `itemprop="streetAddress"`, and `<span class="jobdescription">` for the text.
- `successfactors.queries`: server-side keywords, each searched separately and merged
  by job path. Used to scope TU Delft (`quantum`, `photonic`, `optic`, `QuTech`).
- `successfactors.locationsearch`: server-side location filter (`locationsearch=` on
  every page), for big global sites: GKN Aerospace and Hensoldt use `"Netherlands"`.
- Some sites (GKN) re-serve the last page for a `startrow` past the end. Paging stops
  when a page adds no new job for the current keyword.

### WordPress (no ATS)
- List: `GET {site}/wp-json/wp/v2/{postType}?per_page=100` → `[ { id, date, status, link, title.rendered, content.rendered } ]`.
- Detail: `GET .../{postType}/{id}`, or `?slug={slug}` (what a posting URL carries).
- No structured location, so set `defaultLocation`. Page-builder sites (Delft
  Circuits) expose an empty `content.rendered`.
- Post types in use: Delft Circuits `vacature`, EFFECT Photonics `career`,
  PhotonDelta `careers_type`, NOM `vacancies`.

## Feeds checked and not used

| Feed | Why |
|---|---|
| SmartRecruiters `api.smartrecruiters.com` | `robots.txt` allows only LinkedInBot (`User-agent: * / Disallow: /`). The adapter was removed. |
| SAP SuccessFactors RSS (`/services/rss/job/` on `careers.tudelft.nl` and `jobs.esa.int`) | `/services/` is disallowed in both `robots.txt` files. The `successfactors` adapter reads the allowed `/search/` HTML instead. |
| VDL Groep's `werkenbijvdl.nl/api/vacancy/` | Public JSON (371 group-wide vacancies, company per vacancy), but every query parameter or POST body is ignored or 404s, so only the newest 8 are reachable and VDL ETG can't be isolated. VDL ETG / VDL Defentec stay WebSearch queries. |
| Getro (`api.getro.com`, behind PhotonDelta's PhotonJobs board and Quantum Delta NL's job board) | `robots.txt`: `Disallow: /`. `jobs.quantumdelta.nl` disallows everything too. |
| HiBob (EFFECT Photonics) | Works, but the company's WordPress `career` feed carries the same postings without a custom header. |

## Sites without a usable feed

These careers sites were checked and cannot be read by this skill: they have no
feed, block automated requests, or their feed is disallowed by `robots.txt`.
WebSearch queries in `.claude/skills/job-scraper/search-queries.md` cover them
("Target companies without a feed").

| Company | Why |
|---|---|
| ASML | Next.js + Sitecore site that builds its list in the browser. `robots.txt` disallows the filtered search URLs (`/*?query=`, `/*?job_country=`, …). Individual postings (`/en/careers/find-your-job/<slug>-j<digits>`) are allowed, so use `site:asml.com/en/careers/find-your-job`. |
| TNO, Prodrive, VDL ETG, Demcon, Sioux, NTS, Nobleo, MI-Partners, Besi, Ampleon, SRON | Own CMS / server-rendered HTML with no JSON feed (Demcon embeds Carerix data in `__NUXT_DATA__`; Sioux is OTYS; VDL is Connexys behind a client-rendered list). |
| LioniX, BRIGHT Photonics, Aluvia Photonics | Static WordPress / site-builder pages; jobs inline or open application only. |
| Orange Quantum Systems, Delmic, Nexperia / ITEC | Sites refuse automated requests (403). |
| Morphotonics | Recruitee public API disabled; the widget endpoint (`career.recruitee.com/api/c/{id}/widget/`) serves no robots.txt to confirm against. |
| Hittech (non-Multin companies) | Group WordPress posts at `hittech.com/career/`; only Hittech Multin is on Recruitee. |
| Oost NL, Brightlands, LIOF | AFAS / Drupal / JobPromo pages, no feed. |
