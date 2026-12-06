import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { runSearch, type SearchOpts } from "../src/commands/search";
import { runDetail } from "../src/commands/detail";
import { setCrawlDelayForTests } from "../src/helpers";

const WERKNL_ID = "NWRjNTI3YTMtNmI5Yi00MWQyLWUwNjMtNjg5M2IyMGEyZTY5IDQy";

const originalFetch = globalThis.fetch;
const originalStdout = process.stdout.write;
const originalStderr = process.stderr.write;

beforeAll(() => setCrawlDelayForTests(0));

afterEach(() => {
  globalThis.fetch = originalFetch;
  process.stdout.write = originalStdout;
  process.stderr.write = originalStderr;
});

function capture(stream: "stdout" | "stderr"): () => string {
  let buf = "";
  process[stream].write = ((chunk: string | Uint8Array) => {
    buf += chunk.toString();
    return true;
  }) as typeof process.stdout.write;
  return () => buf;
}

interface Call {
  url: string;
  init?: RequestInit;
}

/** Stub fetch with a queue of responses; returns the calls it saw. */
function mockFetch(...responses: Response[]): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    const next = responses.shift();
    if (!next) throw new Error("unexpected extra fetch");
    return next;
  }) as typeof fetch;
  return calls;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const opts: SearchOpts = {
  query: "optical engineer",
  field: "everywhere",
  locations: ["nl35"],
  page: 1,
  limit: 25,
  format: "json",
  includeDescription: true,
};

const searchBody = {
  numberRecords: 2,
  jvs: [
    {
      id: WERKNL_ID,
      title: "Optical Design Engineer",
      description: "<p>Design optics</p>",
      creationDate: Date.UTC(2026, 9, 1),
      lastModificationDate: Date.UTC(2026, 9, 2),
      locationMap: { NL: ["NL350"] },
      positionScheduleCodes: ["fulltime"],
      positionOfferingCode: "directhire",
      employer: null,
      availableLanguages: ["nl"],
    },
  ],
  facets: {
    CONNECTION_POINT_ID: {
      facetEntriesList: [
        { code: "3", count: 1 },
        { code: "42", count: 1 },
        { code: "8", count: 0 },
      ],
    },
  },
};

describe("search", () => {
  test("POSTs the criteria with an honest UA and prints the contract JSON", async () => {
    const calls = mockFetch(json(searchBody));
    const out = capture("stdout");
    expect(await runSearch(opts)).toBe(0);

    expect(calls[0].url).toBe("https://europa.eu/eures/api/jv-searchengine/public/jv-search/search");
    expect(calls[0].init?.method).toBe("POST");
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers["User-Agent"]).toBe("Mozilla/5.0 (compatible; eures-cli/1.0)");
    const sent = JSON.parse(String(calls[0].init?.body));
    expect(sent.locationCodes).toEqual(["nl35"]);
    expect(sent.resultsPerPage).toBe(50);

    const doc = JSON.parse(out());
    expect(doc.meta).toMatchObject({ count: 1, page: 1, total: 2, origins: { "werk.nl": 1, "eures-cp-3": 1 } });
    expect(doc.results[0]).toMatchObject({ id: WERKNL_ID, company: null, origin: "werk.nl", date: "2026-10-01" });
    expect(doc.results[0].description).toBe("Design optics");
  });

  test("--no-description nulls the bodies and --limit caps client-side", async () => {
    const two = { ...searchBody, jvs: [searchBody.jvs[0], { ...searchBody.jvs[0], title: "Second" }] };
    mockFetch(json(two));
    const out = capture("stdout");
    expect(await runSearch({ ...opts, limit: 1, includeDescription: false })).toBe(0);
    const doc = JSON.parse(out());
    expect(doc.results).toHaveLength(1);
    expect(doc.results[0].description).toBeNull();
  });

  test("a redirect to the EC sorry page fails at once with RATE_LIMITED", async () => {
    const calls = mockFetch(new Response("", { status: 307, headers: { Location: "https://sorry.ec.europa.eu/" } }));
    const err = capture("stderr");
    capture("stdout");
    expect(await runSearch(opts)).toBe(1);
    expect(calls).toHaveLength(1);
    expect(JSON.parse(err())).toMatchObject({ code: "RATE_LIMITED" });
  });

  test("retries a 503 and then succeeds", async () => {
    const calls = mockFetch(new Response("busy", { status: 503 }), json(searchBody));
    capture("stdout");
    expect(await runSearch(opts)).toBe(0);
    expect(calls).toHaveLength(2);
  });

  test("a body without jvs is an error, not an empty result", async () => {
    mockFetch(json({ numberRecords: 0 }));
    const err = capture("stderr");
    expect(await runSearch(opts)).toBe(1);
    expect(JSON.parse(err()).code).toBe("BAD_RESPONSE");
  });
});

describe("detail", () => {
  test("GETs the vacancy by id and prints it", async () => {
    const calls = mockFetch(
      json({
        id: WERKNL_ID,
        documentId: "WERKNL1",
        connectionPointId: "42",
        creationDate: Date.UTC(2026, 9, 1),
        lastModificationDate: null,
        preferredLanguage: "nl",
        jvProfiles: { nl: { title: "Engineer", description: "<p>Text</p>" } },
      }),
    );
    const out = capture("stdout");
    expect(await runDetail({ id: WERKNL_ID, format: "json" })).toBe(0);
    expect(calls[0].url).toBe(
      `https://europa.eu/eures/api/jv-searchengine/public/jv/id/${WERKNL_ID}?requestLang=en&preferredLang=en`,
    );
    expect(JSON.parse(out())).toMatchObject({ title: "Engineer", origin: "werk.nl", source_reference: "WERKNL1" });
  });

  test("an expired vacancy (404) exits 1 with NOT_FOUND", async () => {
    mockFetch(json({ errorType: "RESOURCE_UNAVAILABLE" }, 404));
    const err = capture("stderr");
    expect(await runDetail({ id: WERKNL_ID, format: "json" })).toBe(1);
    expect(JSON.parse(err()).code).toBe("NOT_FOUND");
  });

  test("a non-EURES id is rejected before any request", async () => {
    const calls = mockFetch();
    const err = capture("stderr");
    expect(await runDetail({ id: "https://www.werk.nl/nl/vacatures/123", format: "json" })).toBe(1);
    expect(calls).toHaveLength(0);
    expect(JSON.parse(err()).code).toBe("BAD_ID");
  });
});
