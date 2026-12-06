# photonjobs-cli

Search PhotonJobs (`find.photonjobs.nl`), PhotonDelta's job board for the Dutch
integrated-photonics ecosystem, by reading the job data the board's Next.js pages
embed (`__NEXT_DATA__`). No login, no API key, zero runtime dependencies. Getro's
own API (`api.getro.com`) is disallowed by robots.txt and never called.

```bash
bun run src/cli.ts search --jobage 14 --format table
bun run src/cli.ts search -q "optical" -l eindhoven,nijmegen
bun run src/cli.ts detail <id> --format plain
```

See `../SKILL.md` for flags, output shape and board quirks, and
`../url-reference.md` for the page structure.

## Politeness

Every request waits until 5 s have passed since the previous one from any
photonjobs-cli process, via a timestamp file in the system temp dir.

## Development

```bash
bun install          # dev types only
bun run typecheck
bun run test         # unit tests + one live search and detail
```
