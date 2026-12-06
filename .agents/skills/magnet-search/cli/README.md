# magnet-cli

Search Magnet.me jobs in the Netherlands through its public jobs feed
(`magnet.me/jobs.ndjson`, the route Magnet.me's `llms.txt` offers for structured
job data), filtered client-side. No login, no API key, zero runtime dependencies.

```bash
bun run src/cli.ts search -q 'optic OR photonic OR metrolog' --type job --format table
bun run src/cli.ts search --function research,engineering -l utrecht,amersfoort
bun run src/cli.ts detail <id> --format plain
```

See `../SKILL.md` for flags, output shape and feed quirks, and
`../url-reference.md` for the feed and page structure.

## Politeness

The CLI never requests Magnet.me's `?query=` search pages (robots.txt disallows
them). Each `--jobage` window of the feed is downloaded once and cached in the
system temp dir (`magnet-cli/`) for 15 minutes, so the several searches of a
`/scrape` run share one download.

## Development

```bash
bun install          # dev types only
bun run typecheck
bun run test         # unit tests + one live feed search and detail
```
