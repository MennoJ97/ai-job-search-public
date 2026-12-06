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

  test("detail with a non-Magnet URL exits 1 with BAD_ID", async () => {
    const r = await runCLI(["detail", "https://example.com/en/opportunity/123"]);
    expect(r.exitCode).toBe(1);
    expect(errorOf(r.stderr).code).toBe("BAD_ID");
  });

  test("an unknown --type is rejected rather than matching nothing", async () => {
    const r = await runCLI(["search", "--type", "apprenticeship"]);
    expect(r.exitCode).toBe(1);
    expect(errorOf(r.stderr).error).toContain("apprenticeship");
  });

  test("an unknown --function is rejected rather than matching nothing", async () => {
    const r = await runCLI(["search", "--function", "physics"]);
    expect(r.exitCode).toBe(1);
    expect(errorOf(r.stderr).error).toContain("physics");
  });

  test("--title-only without a query is rejected", async () => {
    const r = await runCLI(["search", "--title-only"]);
    expect(r.exitCode).toBe(1);
    expect(errorOf(r.stderr).code).toBe("BAD_ARG");
  });

  for (const [flag, value] of [
    ["--jobage", "0"],
    ["--jobage", "500"],
    ["--page", "abc"],
    ["--limit", "0"],
    ["--country", "Netherlands"],
    ["--language", "de"],
    ["--format", "xml"],
  ]) {
    test(`${flag} ${value} is rejected`, async () => {
      const r = await runCLI(["search", flag, value]);
      expect(r.exitCode).toBe(1);
      expect(errorOf(r.stderr).code).toBe("BAD_ARG");
    });
  }

  test("an unknown command exits 1", async () => {
    const r = await runCLI(["list"]);
    expect(r.exitCode).toBe(1);
    expect(errorOf(r.stderr).code).toBe("BAD_CMD");
  });
});
