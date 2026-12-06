# Brainport job list - endpoint reference

Investigated 2026-10-20. The public page is `https://brainporteindhoven.com/int/work/jobs`.
It is a TYPO3 page with a Vue widget; the widget code lives in
`/typo3conf/ext/site_template/Resources/Public/dist/app.<hash>.js`, in the
`joblist-data-platform` component and its request service.

## Access and terms

| Check | Result |
|---|---|
| `brainporteindhoven.com/robots.txt` | `User-agent: *` disallows only `/typo3/`, `/typo3_src/`, `/*?tx_*`. `/int/work/jobs` is allowed |
| `brainport-joblist.partout.dev/robots.txt` | `User-agent: *` / `Disallow:` (empty: everything allowed) |
| Terms | `/int/disclaimer` (Brainport Development B.V.) covers liability and the informative nature of the site. It has no clause on automated access or scraping |
| Auth | Bearer token from the page's widget tag, the same for every anonymous visitor. Read at runtime, never stored. The user approved this route on 2026-10-20 |

## Widget tag (on the page)

```html
<joblist-data-platform api-url="https://brainport-joblist.partout.dev/api/v1/" api-token="…"
  :enabled-filters="[…]" :enable-search="1" :enable-pagination="0" page-limit=""
  :english-only="1" :segment="2" :market="0">
```

- `english-only="1"` makes the widget send `filter[language]=en` by default.
- `segment="2"` makes it send `filter[segment]=2` (the Brainport region).
- `page-limit` is empty, so the widget uses its default `per_page=15` and appends pages
  on "load more".

## GET `{api-url}vacancies`

Headers: `Authorization: Bearer <api-token>`. The widget's `serializeParams`
writes `filter` entries as `filter[<key>]` and arrays as `<key>[]=<v>`, with values
URI-encoded and brackets left unencoded.

| Parameter | Meaning |
|---|---|
| `page`, `per_page` | Laravel pagination. `per_page` is **capped at 100** (500 returns 100) |
| `filter[searchTerm]` | Keywords. Multi-word terms narrow (AND-like), and quotes have no effect. Results are relevance-ordered. The widget ignores terms under 3 characters |
| `filter[language]` | `en` / `nl` |
| `filter[location][]` | Place name from `filters.locations`. Matching is exact but case-insensitive, and repeated values are OR-ed |
| `filter[segment][]` | Segment id, repeatable and OR-ed (the widget sends a scalar `filter[segment]=2`; both work) |
| `filter[id][]` | Vacancy id(s). The widget uses this for favourites, and `detail` uses it |
| `filter[location_remote_possible]` | `1` / `true` |
| `filter[category][]`, `[contract_type][]`, `[education_level][]`, `[professions][]`, `[organization_size][]`, `[area][]`, `[brainport_market][]`, `[working_hours]`, `[salary_min]`+`[salary_max]` | Further widget filters. The CLI does not use them |
| `sort` | Ignored. Unfiltered results are newest first (`job_date` desc) |

Response: `{ data: [...], links: {first,last,prev,next}, meta: {current_page, from, last_page, path, per_page, to, total} }`.

Each `data[]` row has these fields:

- `id`: 32 hex characters
- `title`
- `description`: plain-text excerpt with source indentation. It is often truncated and sometimes empty
- `url`: the source posting
- `language`, `job_date` (`YYYY-MM-DD`), `is_featured`, `posting_count`
- `organization {name, industry_id, industry_label}`
- `profession {id, label, group_*, class_*}`, `profession_isco_code {id, label}`
- `education_level {id, label, label_nl}`, `contract_type {id, label}`, `organization_size {id, label}`
- `location {name, postal_code, coordinates, remote_possible, organization_location_name}`
- `hours_per_week {from, to}`
- `salary {value, from, to, from_rate, to_rate, time_scale}`
- `location_remote_possible`, `brainport_market_ids[]`, `segment_ids[]`

In `salary`, `from`/`to` are monthly EUR as normalised by the platform.
`from_rate`/`to_rate` are in the source's unit, given by `time_scale`: `A`
annual, `M` monthly, `H` hourly.

There is **no** `vacancies/<id>` route: it returns 404 `The route … could not be found`.

## GET `{api-url}filters`

Lists the filter options:

- `industries`, `organization_sizes`, `contract_types`, `working_hours`, `education_levels`
- `locations`: ~400 place names in Brabant, Limburg and Gelderland
- `areas`, `salary_range`, `location_remote_possible`
- `brainport_markets`: only `2 Semiconductor`
- `segments`

The segments split into two kinds:

- **Regional** (hard-coded in `REGIONS`): `2` Brainport region, `3` Province of
  Noord-Brabant, `20` Noord & midden Limburg, `21` Arnhem & Nijmegen.
- **Per-employer feeds**: `4` ASML, `6` AAE, `7` Advantech, `19` Brainport Academy
  Semicon, and others.

## Volumes (2026-10-20)

| Slice | Vacancies |
|---|---|
| All | 37,332 |
| Segment 2 (Brainport region) | 10,536 (1,078 English) |
| Segment 21 (Arnhem & Nijmegen) | 5,273 |
| `nl` / `en` | 35,093 / 2,239 |
| `searchTerm=photonics` | 24 |

Source mix in 100 newest Brainport-region rows: werk.nl 66, Nationale
Vacaturebank 7, careerjet 7, vacant.nl 6, then Randstad, jobbird, Indeed, ymatch,
Adzuna and employer sites. Keyword hits for high-tech roles skew more towards
employer sites, Adzuna, NVB and Indeed.
