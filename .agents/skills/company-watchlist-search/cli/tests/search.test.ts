import { afterEach, describe, expect, test } from "bun:test";
import { runSearch, type SearchOpts } from "../src/commands/search";
import { runDetail } from "../src/commands/detail";
import { daysAgoIso, type Company } from "../src/helpers";
import { json, mockFetch } from "./helpers";

const ash: Company = { id: "ash", name: "Ash Co", sector: "quantum", ats: "ashby", board: "ashco", careersUrl: "https://example.com" };
const gh: Company = { id: "gh", name: "Green Co", sector: "semicon", ats: "greenhouse", board: "greenco", careersUrl: "https://example.com" };

const ashBoard = {
  jobs: [
    { id: "a1", title: "Quantum Design Engineer", department: "R&D", location: "Delft", publishedAt: daysAgoIso(2), isListed: true, jobUrl: "https://jobs.ashbyhq.com/ashco/a1", descriptionPlain: "superconducting qubits" },
    { id: "a2", title: "Sales Manager", department: "Revenue", location: "Delft", publishedAt: daysAgoIso(40), isListed: true, jobUrl: "https://jobs.ashbyhq.com/ashco/a2", descriptionPlain: "sell quantum chips" },
    { id: "a3", title: "Field Engineer", department: "Support", location: "Boston, United States", publishedAt: daysAgoIso(1), isListed: true, jobUrl: "https://jobs.ashbyhq.com/ashco/a3" },
  ],
};
const ghBoard = {
  jobs: [{ id: 9, title: "MEMS Engineer", location: { name: "Rijswijk" }, first_published: daysAgoIso(5), absolute_url: "https://job-boards.greenhouse.io/greenco/jobs/9", departments: [], offices: [] }],
};

let restore = () => {};
let stdout = "";
let stderr = "";
const origOut = process.stdout.write;
const origErr = process.stderr.write;

function capture() {
  stdout = "";
  stderr = "";
  process.stdout.write = ((c: string | Uint8Array) => ((stdout += c.toString()), true)) as typeof process.stdout.write;
  process.stderr.write = ((c: string | Uint8Array) => ((stderr += c.toString()), true)) as typeof process.stderr.write;
}

afterEach(() => {
  restore();
  process.stdout.write = origOut;
  process.stderr.write = origErr;
});

function boards(failGreenhouse = false) {
  ({ restore } = mockFetch([
    (u) => (u.hostname === "api.ashbyhq.com" ? json(ashBoard) : null),
    (u) => (u.hostname === "boards-api.greenhouse.io" ? (failGreenhouse ? new Response("no", { status: 403 }) : json(ghBoard)) : null),
  ]));
}

const base: SearchOpts = { location: "nl", companies: [ash, gh], match: "title", page: 1, format: "json" };

async function search(opts: Partial<SearchOpts>) {
  capture();
  const code = await runSearch({ ...base, ...opts });
  return { code, out: stdout ? JSON.parse(stdout) : null };
}

describe("runSearch", () => {
  test("merges boards, keeps Dutch postings, newest first", async () => {
    boards();
    const { code, out } = await search({});
    expect(code).toBe(0);
    expect(out.results.map((j: any) => j.id)).toEqual(["ash:a1", "gh:9", "ash:a2"]);
    expect(out.meta).toMatchObject({ count: 3, total: 3, companiesQueried: 2, errors: [] });
    expect(out.results[0]._text).toBeUndefined();
  });

  test("--location all includes the Boston posting", async () => {
    boards();
    const { out } = await search({ location: "all" });
    expect(out.results.map((j: any) => j.id)).toContain("ash:a3");
  });

  test("--jobage drops postings older than N days", async () => {
    boards();
    const { out } = await search({ jobage: 14 });
    expect(out.results.map((j: any) => j.id)).toEqual(["ash:a1", "gh:9"]);
  });

  test("--query matches titles by default and descriptions with --match full", async () => {
    boards();
    expect((await search({ query: "quantum" })).out.results.map((j: any) => j.id)).toEqual(["ash:a1"]);
    boards();
    expect((await search({ query: "quantum", match: "full" })).out.results.map((j: any) => j.id)).toEqual(["ash:a1", "ash:a2"]);
  });

  test("one failing board is reported in meta.errors without failing the run", async () => {
    boards(true);
    const { code, out } = await search({});
    expect(code).toBe(0);
    expect(out.meta.errors).toEqual([{ company: "gh", error: "Request failed: 403 " }]);
    expect(out.results.map((j: any) => j.id)).toEqual(["ash:a1", "ash:a2"]);
  });

  test("every board failing exits 1 with SEARCH_FAILED on stderr", async () => {
    boards(true);
    const { code } = await search({ companies: [gh] });
    expect(code).toBe(1);
    expect(stdout).toBe("");
    expect(JSON.parse(stderr).code).toBe("SEARCH_FAILED");
  });

  test("--limit caps the emitted results but not meta.total", async () => {
    boards();
    const { out } = await search({ limit: 1 });
    expect(out.meta).toMatchObject({ count: 1, total: 3 });
  });

  test("--limit is the page size for --page", async () => {
    boards();
    const { out } = await search({ limit: 2, page: 2 });
    expect(out.results.map((j: any) => j.id)).toEqual(["ash:a2"]);
  });

  test("a company's department keeps only that department's postings on a shared board", async () => {
    boards();
    const { out } = await search({ companies: [{ ...ash, department: "r&d" }, gh] });
    expect(out.results.map((j: any) => j.id)).toEqual(["ash:a1", "gh:9"]);
  });
});

describe("runDetail", () => {
  test("a posting that vanished exits 1 with NOT_FOUND", async () => {
    boards();
    capture();
    expect(await runDetail({ id: "ash:gone", companies: [ash], format: "json" })).toBe(1);
    expect(JSON.parse(stderr).code).toBe("NOT_FOUND");
  });

  test("a search id round-trips to the full description", async () => {
    boards();
    capture();
    expect(await runDetail({ id: "ash:a1", companies: [ash, gh], format: "json" })).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ id: "ash:a1", description: "superconducting qubits" });
  });
});
