import { describe, expect, test } from "bun:test";
import { parseJSON, runCLI } from "./helpers";

// Live smoke test against the real EURES API: one search, one detail. The CLI
// spaces requests 10 s apart (europa.eu Crawl-delay), so each call can take ~10 s.
// A RATE_LIMITED answer means the EC edge is throttling this IP - not a parser
// break - so it is reported as a skip rather than a failure.

interface SearchDoc {
  meta: { count: number; total: number; origins: Record<string, number> | null };
  results: Array<{ id: string; title: string; url: string; date: string | null; origin: string | null }>;
}

function rateLimited(stderr: string): boolean {
  try {
    return JSON.parse(stderr).code === "RATE_LIMITED";
  } catch {
    return false;
  }
}

describe("live EURES API", () => {
  let firstId: string | null = null;

  test("search returns real NL results with id/title/url", async () => {
    const r = await runCLI(["search", "-q", "software engineer", "-l", "utrecht", "--limit", "5", "--no-description"]);
    if (r.exitCode !== 0 && rateLimited(r.stderr)) {
      console.warn("skipped: EURES is rate-limiting this IP");
      return;
    }
    const doc = parseJSON<SearchDoc>(r);
    expect(doc.results.length).toBeGreaterThanOrEqual(1);
    for (const res of doc.results) {
      expect(res.id).toBeTruthy();
      expect(res.title).toBeTruthy();
      expect(res.title).not.toMatch(/<|&amp;/);
      expect(res.url).toStartWith("https://europa.eu/eures/portal/jv-se/jv-details/");
      expect(res.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    expect(doc.meta.origins?.["werk.nl"] ?? 0).toBeGreaterThan(0);
    firstId = doc.results[0].id;
  }, 30_000);

  test("detail returns readable text for a search hit", async () => {
    if (!firstId) return;
    const r = await runCLI(["detail", firstId, "--format", "json"]);
    if (r.exitCode !== 0 && rateLimited(r.stderr)) {
      console.warn("skipped: EURES is rate-limiting this IP");
      return;
    }
    const job = parseJSON<{ id: string; title: string; description: string | null }>(r);
    expect(job.id).toBe(firstId);
    expect(job.title).toBeTruthy();
    expect(job.description ?? "").not.toMatch(/<\/?[a-z]+[^>]*>/i);
  }, 30_000);
});
