# EURES - URL & API reference

Recon done 2026-10-20 for `/add-portal`. EURES's job search is an Angular SPA
(`https://europa.eu/eures/portal/jv-se/search`); the endpoints below are the JSON
API it calls, found in its `jv-search` service bundle. All public, no login.

## Access gate (Step 2.4)

| Check | Finding |
|-------|---------|
| `https://europa.eu/robots.txt` | `/eures/` not disallowed; `Crawl-delay: 10` in the `User-agent: *` group |
| `https://eures.europa.eu/robots.txt` | Drupal defaults only (`/admin/`, `/search/`, `/user/*`) - nothing on the job search |
| Legal notice (`eures.europa.eu/eures-legal-notice_en`) | "Re-use is authorised, provided that ELA is acknowledged as the source"; ELA/EURES logos excluded. No clause on automated access |
| EU legal notice (`european-union.europa.eu/legal-notice_en`) | EU-owned content under CC BY 4.0 unless indicated otherwise |
| EURES privacy statement | Logs user actions "to detect web crawlers (for example, number of pages viewed within a time period)" |
| Login | Not needed for search or detail (`/public/...` paths); `/private/...` paths are for saved searches only |
| Bot protection | None on normal traffic. A burst (~12 calls at ~3 s spacing) got the IP redirected (`307` to `https://sorry.ec.europa.eu/`, "Network Error (tcp_error)") on every `/eures/api/` path for ~10 minutes, while other IPs were served normally - a rate limit, which the 10 s crawl delay avoids |
| Official feed | None found: a data.europa.eu search for EURES vacancies returns only national/statistical datasets, no reusable EURES vacancy feed |
| Honest UA | `Mozilla/5.0 (compatible; eures-cli/1.0)` gets `200` on every endpoint |

## Search

`POST https://europa.eu/eures/api/jv-searchengine/public/jv-search/search`
(`Content-Type: application/json`)

```json
{
  "resultsPerPage": 50, "page": 1, "sortSearch": "BEST_MATCH",
  "keywords": [{ "keyword": "optical engineer", "specificSearchCode": "EVERYWHERE" }],
  "publicationPeriod": null,
  "locationCodes": ["nl35"],
  "occupationUris": [], "skillUris": [], "requiredExperienceCodes": [],
  "positionScheduleCodes": [], "sectorCodes": [], "educationAndQualificationLevelCodes": [],
  "educationGroupCodes": [], "positionOfferingCodes": [], "euresFlagCodes": [],
  "otherBenefitsCodes": [], "requiredLanguages": [], "advSearchRequiredLanguages": [],
  "minNumberPost": null, "sessionId": "eures-cli", "requestLanguage": "en"
}
```

| Field | Values | Notes |
|-------|--------|-------|
| `resultsPerPage` | 10, 25, 50 (the UI's options) | CLI always sends 50 |
| `page` | 1-indexed | |
| `sortSearch` | `BEST_MATCH`, `MOST_RECENT` | `MOST_RECENT` orders by last modification |
| `keywords[].specificSearchCode` | `EVERYWHERE`, `TITLE`, `DESCRIPTION`, `EMPLOYER`, `LEGAL_ID`, `JOB_VACANCY_ID` | Words are OR-ed in every mode; quotes are ignored |
| `locationCodes` | `nl` (country), `nl35` (NUTS-2, lowercase) | NUTS 2024: nl11 Groningen, nl12 Friesland, nl13 Drenthe, nl21 Overijssel, nl22 Gelderland, nl23 Flevoland, nl32 Noord-Holland, nl34 Zeeland, nl35 Utrecht, nl36 Zuid-Holland, nl41 Noord-Brabant, nl42 Limburg; `nl-NS` = unspecified. Old `nl31` (Utrecht, NUTS 2013) returns 0 |
| `publicationPeriod` | `LAST_DAY`, `LAST_THREE_DAYS`, `LAST_WEEK`, `LAST_MONTH`, `null` | Filters on `lastModificationDate`, not creation |

Response: `{ numberRecords, jvs: [...], facets: {...} }`.

Per hit (`jvs[]`): `id`, `title`, `description` (HTML for werk.nl, plain text with
newlines for some others), `creationDate` / `lastModificationDate` (epoch ms),
`numberOfPosts`, `locationMap` (`{"NL": ["NL350"]}`, NUTS-3, `[null]` when only the
country is known), `euresFlag`, `jobCategoriesCodes` (ESCO URIs),
`positionScheduleCodes`, `positionOfferingCode`, `employer` (`null` for werk.nl
vacancies; `{name, website, ...}` for some other origins), `availableLanguages`,
`translations`.

Facets used: `CONNECTION_POINT_ID` (`[{code, count}]` - data origin counts for
the whole query; `42` = werk.nl), `POSITION_LOCATION` (country -> NUTS-2 tree).

## Detail

`GET https://europa.eu/eures/api/jv-searchengine/public/jv/id/{id}?requestLang=en&preferredLang=en`

404 with `{"errorType": "RESOURCE_UNAVAILABLE"}` for an expired vacancy.

Top level: `id`, `reference` (UUID), `documentId` (`WERKNL71764382` for werk.nl),
`connectionPointId` (`"42"`), `source` (`"NL"`), `creationDate`,
`lastModificationDate`, `preferredLanguage`, `jvProfiles` (keyed by language).

Per profile (`jvProfiles.nl`): `title`, `description`, `numberOfPosts`,
`positionOfferingCode`, `positionScheduleCodes`, `employmentPeriod`,
`workingLanguageCodes`, `locations[]` (`countryCode`, `region` (nl350), `cityName`
(upper case), `postalCode`), `requiredEducationLevelCode`, `requiredSkills`,
`requiredExperiences`, `offeredRemunerationPackage.salaries[]` (`minimumSalary`,
`maximumSalary`, `referenceSalary`, `currencyCode`, `payingIntervalCode`),
`applicationInstructions[]` (comma-joined methods), `personContacts[]` (name,
phone, address and `communications.webProfiles[].uri` - the CLI keeps only the
URI), `lastApplicationDate` (epoch ms).

## Ids and public URLs

- The vacancy `id` is unpadded base64 of `"<reference> <connectionPointId>"`, e.g.
  `NWRjNTI3YTMtNmI5Yi00MWQyLWUwNjMtNjg5M2IyMGEyZTY5IDQy` ->
  `5dc527a3-6b9b-41d2-e063-6893b20a2e69 42`. The origin is therefore known from
  a search hit without a detail call.
- Public page: `https://europa.eu/eures/portal/jv-se/jv-details/{id}?lang=en`.

## Other public endpoints (unused)

- `GET .../public/statistics/getNumberOfJobs` -> `{"numberOfJobs": 2614621}`
- `GET https://europa.eu/eures/api/shared-data-rest-api/public/i18n/en/ALL,JVSE` -
  UI labels, including NUTS names (`global.nuts.NL350` -> "Utrecht"); the CLI
  embeds the NL subset in `helpers.ts` (`NL_NUTS`).
