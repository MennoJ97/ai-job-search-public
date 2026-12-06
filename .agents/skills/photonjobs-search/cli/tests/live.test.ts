import { describe, expect, test } from "bun:test";
import { parseJSON, runCLI } from "./helpers";

// Live smoke test against find.photonjobs.nl: one search, one detail. The CLI
// spaces requests 5 s apart, so the pair takes ~10 s.

interface SearchDoc {
  meta: { count: number; total: number | null; truncated: boolean };
  results: Array<{ id: string; title: string; company: string | null; url: string; date: string | null }>;
}

describe("live PhotonJobs board", () => {
  let firstId: string | null = null;

  test("search returns real results with id/title/url", async () => {
    const r = await runCLI(["search", "-q", "engineer", "--limit", "5"]);
    const doc = parseJSON<SearchDoc>(r);
    expect(doc.results.length).toBeGreaterThanOrEqual(1);
    expect(doc.meta.total).toBeGreaterThanOrEqual(doc.results.length);
    for (const res of doc.results) {
      expect(res.id).toMatch(/^\d+$/);
      expect(res.title).toBeTruthy();
      expect(res.title).not.toMatch(/<|&amp;/);
      expect(res.company).toBeTruthy();
      expect(res.url).toStartWith("https://find.photonjobs.nl/companies/");
      expect(res.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    firstId = doc.results[0].id;
  }, 30_000);

  test("detail returns readable text for a search hit", async () => {
    if (!firstId) return;
    const r = await runCLI(["detail", firstId, "--format", "json"]);
    const job = parseJSON<{ id: string; title: string; description: string | null }>(r);
    expect(job.id).toBe(firstId);
    expect(job.title).toBeTruthy();
    expect(job.description ?? "").not.toMatch(/<\/?[a-z]+[^>]*>/i);
  }, 30_000);
});
