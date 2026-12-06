import { describe, expect, test } from "bun:test";
import {
  cleanHtml,
  dateFromEpochSeconds,
  extractJobsState,
  normalizeId,
  toDetail,
  toResult,
  type GetroJob,
  type GetroJobDetail,
} from "../src/helpers";
import { matchesLocation, searchPath, withinJobage } from "../src/commands/search";

// Shapes trimmed from live find.photonjobs.nl pages (2026-10-20).
const JOB: GetroJob = {
  id: 97189238,
  title: "Junior Engineer - Dynamics &amp; Control",
  slug: "97189238-junior-engineer-dynamics-control",
  url: "https://nobleo-technology.nl/careers/junior-engineer-dynamics-control/",
  createdAt: 1792154036,
  locations: ["Eindhoven, Netherlands"],
  searchableLocations: ["Eindhoven, Netherlands", "North Brabant, Netherlands", "Netherlands", "Europe"],
  workMode: "on_site",
  seniority: "entry_level",
  skills: ["Control Systems", "Python (Programming Language)"],
  source: "career_page",
  organization: { name: "Nobleo Technology", slug: "nobleo-technology-2" },
};

const DETAIL: GetroJobDetail = {
  id: "97189238",
  title: "Junior Engineer - Dynamics & Control",
  slug: "97189238-junior-engineer-dynamics-control",
  url: "https://nobleo-technology.nl/careers/junior-engineer-dynamics-control/",
  description: "<div><p><strong>Junior Engineer</strong></p><ul><li><p>MATLAB &amp; Simulink</p></li><li>Python</li></ul></div>",
  postedAt: "2026-10-16T12:33:56.021Z",
  expiresAt: null,
  status: "active",
  employmentTypes: ["full_time"],
  locations: [{ name: "Eindhoven, Netherlands" }],
  compensationAmountMinCents: 450000,
  compensationAmountMaxCents: 600000,
  compensationCurrency: "EUR",
  compensationPeriod: "monthly",
  organization: { name: "Nobleo Technology", slug: "nobleo-technology-2" },
};

function page(jobs: object): string {
  const data = { props: { pageProps: { initialState: { jobs } } }, page: "/jobs" };
  return `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`;
}

describe("extractJobsState", () => {
  test("reads jobs.found and jobs.total from __NEXT_DATA__", () => {
    const state = extractJobsState(page({ found: [JOB], total: 97 }));
    expect(state.total).toBe(97);
    expect(state.found?.[0].id).toBe(97189238);
  });

  test("a page without __NEXT_DATA__ is a BAD_RESPONSE, not an empty result", () => {
    expect(() => extractJobsState("<html>maintenance</html>")).toThrow(/__NEXT_DATA__/);
  });

  test("a blob without initialState.jobs is a BAD_RESPONSE", () => {
    const html = `<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{}}}</script>`;
    expect(() => extractJobsState(html)).toThrow(/initialState\.jobs/);
  });
});

describe("toResult", () => {
  test("maps a board job to the contract shape", () => {
    const r = toResult(JOB);
    expect(r).toMatchObject({
      id: "97189238",
      title: "Junior Engineer - Dynamics & Control",
      company: "Nobleo Technology",
      location: "Eindhoven, Netherlands",
      date: "2026-10-16",
      url: "https://find.photonjobs.nl/companies/nobleo-technology-2/jobs/97189238-junior-engineer-dynamics-control",
      apply_url: "https://nobleo-technology.nl/careers/junior-engineer-dynamics-control/",
      work_mode: "on-site",
      seniority: "entry-level",
    });
  });

  test("missing values become null, never undefined", () => {
    const r = toResult({ ...JOB, organization: null, locations: null, createdAt: null, url: null, seniority: null });
    expect(r.company).toBeNull();
    expect(r.location).toBeNull();
    expect(r.date).toBeNull();
    expect(r.apply_url).toBeNull();
    expect(r.seniority).toBeNull();
  });
});

describe("toDetail", () => {
  test("cleans the description and formats salary", () => {
    const d = toDetail(DETAIL);
    expect(d.description).toBe("Junior Engineer\n- MATLAB & Simulink\n- Python");
    expect(d.salary).toBe("EUR 4,500–6,000/monthly");
    expect(d.employment_types).toEqual(["full-time"]);
    expect(d.date).toBe("2026-10-16");
  });
});

describe("normalizeId", () => {
  test("accepts ids, slugs and board URLs", () => {
    expect(normalizeId("97189238")).toBe("97189238");
    expect(normalizeId("97189238-junior-engineer")).toBe("97189238");
    expect(
      normalizeId("https://find.photonjobs.nl/companies/nobleo-technology-2/jobs/97189238-junior-engineer-dynamics-control"),
    ).toBe("97189238");
  });

  test("rejects other hosts and non-job paths", () => {
    expect(normalizeId("https://example.com/companies/x/jobs/97189238")).toBeNull();
    expect(normalizeId("https://find.photonjobs.nl/companies/tno")).toBeNull();
    expect(normalizeId("junior-engineer")).toBeNull();
  });
});

describe("search helpers", () => {
  test("query goes in ?q=, encoded", () => {
    expect(searchPath(undefined)).toBe("/jobs");
    expect(searchPath("optical engineer")).toBe("/jobs?q=optical%20engineer");
  });

  test("location terms match city, province or country", () => {
    expect(matchesLocation(JOB, [])).toBe(true);
    expect(matchesLocation(JOB, ["eindhoven"])).toBe(true);
    expect(matchesLocation(JOB, ["north brabant"])).toBe(true);
    expect(matchesLocation(JOB, ["nijmegen", "netherlands"])).toBe(true);
    expect(matchesLocation(JOB, ["delft"])).toBe(false);
  });

  test("jobage drops older and undated results", () => {
    const now = Date.parse("2026-10-20T00:00:00Z");
    const rows = [toResult(JOB), { ...toResult(JOB), date: "2026-09-01" }, { ...toResult(JOB), date: null }];
    expect(withinJobage(rows, 14, now).map((r) => r.date)).toEqual(["2026-10-16"]);
  });

  test("epoch seconds become a UTC date", () => {
    expect(dateFromEpochSeconds(1792154036)).toBe("2026-10-16");
    expect(dateFromEpochSeconds(0)).toBeNull();
  });

  test("cleanHtml returns null for empty input", () => {
    expect(cleanHtml("")).toBeNull();
    expect(cleanHtml("<p> </p>")).toBeNull();
  });
});
