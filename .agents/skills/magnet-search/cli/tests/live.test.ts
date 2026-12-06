import { describe, expect, test } from "bun:test";
import { parseJSON, runCLI } from "./helpers";

// Live smoke test against magnet.me: one feed search (a few MB, cached for 15
// minutes in the system temp dir) and one detail page.

interface SearchDoc {
  meta: { count: number; total: number; feed_jobs: number; since: string };
  results: Array<{ id: string; title: string; company: string | null; url: string; date: string | null }>;
}

describe("live Magnet.me feed", () => {
  let firstId: string | null = null;

  test("search returns real NL results with id/title/url", async () => {
    const r = await runCLI(["search", "-q", "engineer", "--jobage", "7", "--limit", "5"]);
    const doc = parseJSON<SearchDoc>(r);
    expect(doc.meta.feed_jobs).toBeGreaterThan(100);
    expect(doc.results.length).toBeGreaterThanOrEqual(1);
    for (const res of doc.results) {
      expect(res.id).toMatch(/^\d+$/);
      expect(res.title).toBeTruthy();
      expect(res.title).not.toMatch(/<|&amp;/);
      expect(res.url).toStartWith("https://magnet.me/");
      expect(res.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    firstId = doc.results[0].id;
  }, 60_000);

  test("detail returns readable text for a search hit", async () => {
    if (!firstId) return;
    const r = await runCLI(["detail", firstId, "--format", "json"]);
    const job = parseJSON<{ id: string; title: string; description: string | null }>(r);
    expect(job.id).toBe(firstId);
    expect(job.title).toBeTruthy();
    expect((job.description ?? "").length).toBeGreaterThan(250);
    expect(job.description ?? "").not.toMatch(/<\/?[a-z]+[^>]*>/i);
  }, 30_000);
});
