# brainport-cli

Search the Brainport Eindhoven job list (`brainporteindhoven.com/int/work/jobs`), an
aggregator of ~37k vacancies in Brabant, Limburg and Arnhem-Nijmegen. On each run
the CLI reads the public bearer token that the page embeds for its own widget, then
makes the widget's request to `brainport-joblist.partout.dev/api/v1/vacancies`. The
token is kept in memory only. The CLI needs no user-supplied key and has zero
runtime dependencies.

```bash
bun run src/cli.ts search -q photonics --format table
bun run src/cli.ts search -q optical -r brainport,brabant,arnhem-nijmegen --jobage 14
bun run src/cli.ts detail <id> --format plain
```

See `../SKILL.md` for flags, output shape, and overlap with other boards. See
`../url-reference.md` for the API.

## Politeness

Every request waits until 3 s have passed since the previous one from any
brainport-cli process. A timestamp file in the system temp dir enforces this.
Each call makes two requests: the page, then the API.

## Development

```bash
bun install          # dev types only
bun run typecheck
bun run test         # unit tests + one live search and detail
```
