# eures-cli

Search EURES (the EU job mobility portal) for vacancies in the Netherlands - which
includes every werk.nl/UWV vacancy - through the public JSON API behind
`europa.eu/eures/portal/jv-se`. No login, no API key, zero runtime dependencies.

```bash
bun run src/cli.ts search -q "optical engineer" -l utrecht,zuid-holland --format table
bun run src/cli.ts search -q "optical" --title-only --jobage 30
bun run src/cli.ts detail <id> --format plain
```

See `../SKILL.md` for flags, output shape and portal quirks, and
`../url-reference.md` for the endpoints.

## Politeness

Every request waits until 10 s have passed since the previous one from any
eures-cli process (europa.eu robots.txt `Crawl-delay: 10`), via a timestamp file in
the system temp dir. A redirect to `sorry.ec.europa.eu` (the EC edge throttling the
IP) exits 1 with `RATE_LIMITED` and is never retried.

## Development

```bash
bun install          # dev types only
bun run typecheck
bun run test         # unit tests (mocked fetch) + one live search and detail
```

The live test (`tests/live.test.ts`) makes two real requests ~10 s apart and skips
itself if EURES answers `RATE_LIMITED`.

Source: European Labour Authority (ELA), EURES portal - re-use authorised with ELA
acknowledged as the source.
