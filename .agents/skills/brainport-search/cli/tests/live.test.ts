import { describe, expect, test } from "bun:test";
import { parseJSON, runCLI } from "./helpers";

// Live smoke test against the Brainport job list: one search, one detail. Each
// call fetches the page (for the widget token) and the API, 3 s apart, so the
// pair takes ~12 s.
// A NETWORK_ERROR answer means a host could not be reached at all (DNS or
// connection failure, e.g. the partout.dev outage of 2026-10-21) - not a parser
// break - so it is reported as a skip rather than a failure, like EURES's
// RATE_LIMITED. An HTTP error or a changed page still fails.

interface SearchDoc {
  meta: { count: number; page: number; total: number; last_page: number };
  results: Array<{ id: string; title: string; company: string | null; url: string | null; date: string | null }>;
}

function unreachable(stderr: string): boolean {
  try {
    return JSON.parse(stderr).code === "NETWORK_ERROR";
  } catch {
    return false;
  }
}

describe("live Brainport job list", () => {
  let firstId: string | null = null;

  test("search returns real results with id/title/url", async () => {
    const r = await runCLI(["search", "-q", "photonics", "--limit", "5"]);
    if (r.exitCode !== 0 && unreachable(r.stderr)) {
      console.warn(`skipped: Brainport job list unreachable - ${r.stderr}`);
      return;
    }
    const doc = parseJSON<SearchDoc>(r);
    expect(doc.results.length).toBeGreaterThanOrEqual(1);
    expect(doc.meta.total).toBeGreaterThanOrEqual(doc.results.length);
    for (const res of doc.results) {
      expect(res.id).toMatch(/^[0-9a-f]{32}$/);
      expect(res.title).toBeTruthy();
      expect(res.company).toBeTruthy();
      expect(res.url).toStartWith("http");
      expect(res.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    firstId = doc.results[0].id;
  }, 30_000);

  test("detail finds the same vacancy by id", async () => {
    if (!firstId) return;
    const r = await runCLI(["detail", firstId, "--format", "json"]);
    const job = parseJSON<{ id: string; title: string; description: string | null }>(r);
    expect(job.id).toBe(firstId);
    expect(job.title).toBeTruthy();
    expect(job.description ?? "").not.toMatch(/<\/?[a-z]+[^>]*>/i);
  }, 30_000);
});
