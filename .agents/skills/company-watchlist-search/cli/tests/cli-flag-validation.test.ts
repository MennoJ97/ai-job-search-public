import { describe, expect, test } from "bun:test";
import { join } from "path";
import { parseJSON, parsedStderr, runCLI } from "./helpers";

// Every case here fails (or lists) before any request is made, so the suite
// needs no network.

async function expectError(args: string[], code: string, env: Record<string, string> = {}) {
  const result = await runCLI(args, env);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  const err = parsedStderr(result.stderr);
  expect(err.code).toBe(code);
  expect(err.error).toBeTruthy();
  return err;
}

describe("company-watchlist CLI argument validation", () => {
  test("unknown flag exits 1 with UNKNOWN_FLAG", async () => {
    await expectError(["search", "--bogus", "x"], "UNKNOWN_FLAG");
  });

  test("unknown command exits 1 with BAD_CMD", async () => {
    await expectError(["crawl"], "BAD_CMD");
  });

  for (const name of ["jobage", "page", "limit"]) {
    test(`--${name} fractional exits 1 with BAD_ARG instead of truncating`, async () => {
      const err = await expectError(["search", `--${name}`, "1.5"], "BAD_ARG");
      expect(err.error).toMatch(new RegExp(name));
    });
    test(`--${name} without a value exits 1 with BAD_ARG`, async () => {
      await expectError(["search", `--${name}`], "BAD_ARG");
    });
  }

  test("empty --query exits 1 instead of matching everything", async () => {
    await expectError(["search", "-q", ""], "BAD_ARG");
  });

  test("bare --location exits 1", async () => {
    await expectError(["search", "-l"], "BAD_ARG");
  });

  test("unknown --company id exits 1 and names it", async () => {
    const err = await expectError(["search", "-c", "ash,nope"], "BAD_ARG");
    expect(err.error).toContain("nope");
  });

  test("unknown --sector exits 1 and lists the known sectors", async () => {
    const err = await expectError(["search", "-s", "biotech"], "BAD_ARG");
    expect(err.error).toContain("quantum");
  });

  test("--match other than title|full exits 1", async () => {
    await expectError(["search", "--match", "fuzzy"], "BAD_ARG");
  });

  test("--format csv exits 1", async () => {
    await expectError(["search", "--format", "csv"], "BAD_ARG");
  });

  test("detail without an id exits 1 with NO_ID", async () => {
    await expectError(["detail"], "NO_ID");
  });

  test("detail rejects a URL that is not on a watchlist board", async () => {
    await expectError(["detail", "https://jobs.ashbyhq.com/someone-else/123"], "BAD_ID");
    await expectError(["detail", "https://evil.example/ashco/123"], "BAD_ID");
  });

  test("detail rejects an id whose company prefix is unknown", async () => {
    await expectError(["detail", "nope:123"], "BAD_ID");
  });

  test("a missing watchlist file exits 1 with BAD_WATCHLIST", async () => {
    await expectError(["companies"], "BAD_WATCHLIST", {
      COMPANY_WATCHLIST: join(import.meta.dir, "fixtures/does-not-exist.json"),
    });
  });
});

describe("companies command", () => {
  test("lists enabled companies, then disabled ones flagged", async () => {
    const out = parseJSON<{ meta: { count: number }; results: { id: string; enabled?: boolean }[] }>(
      await runCLI(["companies"]),
    );
    expect(out.meta.count).toBe(5);
    expect(out.results.at(-1)).toMatchObject({ id: "off", enabled: false });
  });

  test("--sector narrows the list", async () => {
    const out = parseJSON<{ results: { id: string }[] }>(await runCLI(["companies", "-s", "quantum"]));
    expect(out.results.map((c) => c.id)).toEqual(["ash"]);
  });

  test("the shipped companies.json loads and every entry is well-formed", async () => {
    const result = await runCLI(["companies"], {
      COMPANY_WATCHLIST: join(import.meta.dir, "../../companies.json"),
    });
    const out = parseJSON<{ meta: { count: number } }>(result);
    expect(out.meta.count).toBeGreaterThan(0);
  });
});
