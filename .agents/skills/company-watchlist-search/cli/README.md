# company-watchlist-cli

CLI that searches a curated watchlist of companies' **own career boards** by reading
each company's public applicant-tracking-system (ATS) feed, and filters the merged
result to the Netherlands by default.

**Data source**: per-ATS public feeds (Ashby, Greenhouse, Lever, Recruitee,
Workday, Homerun, Teamtailor, Personio, Workable, Eightfold, plus WordPress vacancy
post types for companies without an ATS). See `../url-reference.md`.
**Watchlist**: `../companies.json` (override the path with the `COMPANY_WATCHLIST` env var).
**Authentication**: none.
**Dependencies**: none (plain `bun` + `fetch`). `bun install` only pulls dev type defs.

## Installation

```bash
cd .agents/skills/company-watchlist-search/cli
bun install   # optional, only installs TypeScript dev types
```

## Commands

| Command | Description |
|---------|-------------|
| `search` | Search every enabled board (narrow with `--company` / `--sector`; `--limit` is the page size) |
| `detail` | Full text of one posting, by `company:job-id` or posting URL |
| `companies` | List the watchlist |

`search` accepts `--format json|table|plain` (default `json`); `detail` accepts
`--format json|plain`; `companies` accepts `--format json|table`. All errors are
written to **stderr** as `{ "error": "...", "code": "..." }` with exit code `1`.

## Quick examples

```bash
bun run src/cli.ts search --jobage 14 --format table
bun run src/cli.ts search -s photonics -q "photonic, optical, laser" --format table
bun run src/cli.ts search -c airbus -q "satellite, payload" --format table
bun run src/cli.ts detail quantware:dd6f7584-20d8-4e3a-8359-e07950673d74 --format plain
bun run src/cli.ts companies --format table
```

## Layout

```
src/cli.ts              arg parsing, validation, command dispatch, `companies`
src/helpers.ts          fetch with backoff, HTML→text, watchlist loader, NL/keyword/date filters
src/adapters.ts         one adapter per ATS: list, detail, matchUrl
src/commands/search.ts  fan-out over boards (6 in parallel), filter, sort, page
src/commands/detail.ts  id/URL resolution and detail rendering
```

## Tests

```bash
bun run test        # offline: every adapter runs against saved responses via a mocked fetch
bun run typecheck
```

The suite never touches the network. A request no mock route answers throws.
