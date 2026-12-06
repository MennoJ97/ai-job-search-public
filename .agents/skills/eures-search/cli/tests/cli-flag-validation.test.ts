import { describe, expect, test } from "bun:test";
import { runCLI } from "./helpers";

// Every case here fails validation before any request, so none touches the network.

function errorOf(stderr: string): { error: string; code: string } {
  return JSON.parse(stderr);
}

describe("flag validation", () => {
  test("an unknown flag exits 1 with a JSON error on stderr", async () => {
    const r = await runCLI(["search", "-q", "engineer", "--bogus", "x"]);
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toBe("");
    expect(errorOf(r.stderr).code).toBe("UNKNOWN_FLAG");
  });

  test("detail without an id exits 1", async () => {
    const r = await runCLI(["detail"]);
    expect(r.exitCode).toBe(1);
    expect(errorOf(r.stderr).code).toBe("NO_ID");
  });

  test("detail with a non-EURES URL exits 1 with BAD_ID", async () => {
    const r = await runCLI(["detail", "https://www.werk.nl/nl/vacatures/123"]);
    expect(r.exitCode).toBe(1);
    expect(errorOf(r.stderr).code).toBe("BAD_ID");
  });

  test("a city instead of a province is rejected, not silently widened", async () => {
    const r = await runCLI(["search", "-q", "engineer", "-l", "Amersfoort"]);
    expect(r.exitCode).toBe(1);
    expect(errorOf(r.stderr).error).toContain("Amersfoort");
  });

  for (const [flag, value] of [
    ["--jobage", "0"],
    ["--jobage", "1.5"],
    ["--page", "abc"],
    ["--limit", "0"],
  ]) {
    test(`${flag} ${value} is rejected`, async () => {
      const r = await runCLI(["search", "-q", "engineer", flag, value]);
      expect(r.exitCode).toBe(1);
      expect(errorOf(r.stderr).code).toBe("BAD_ARG");
    });
  }

  test("an empty --query is rejected", async () => {
    const r = await runCLI(["search", "-q"]);
    expect(r.exitCode).toBe(1);
    expect(errorOf(r.stderr).code).toBe("BAD_ARG");
  });

  test("--format and --sort take only documented values", async () => {
    expect((await runCLI(["search", "-q", "x", "--format", "xml"])).exitCode).toBe(1);
    expect((await runCLI(["search", "-q", "x", "--sort", "salary"])).exitCode).toBe(1);
    expect((await runCLI(["detail", "x", "--format", "table"])).exitCode).toBe(1);
  });

  test("--title-only without keywords is rejected", async () => {
    const r = await runCLI(["search", "--title-only"]);
    expect(r.exitCode).toBe(1);
    expect(errorOf(r.stderr).code).toBe("BAD_ARG");
  });

  test("an unknown command exits 1", async () => {
    const r = await runCLI(["crawl"]);
    expect(r.exitCode).toBe(1);
    expect(errorOf(r.stderr).code).toBe("BAD_CMD");
  });

  test("--help prints usage and exits 0", async () => {
    const r = await runCLI(["search", "--help"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("eures-cli");
  });
});
