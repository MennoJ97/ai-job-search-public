import { describe, expect, test } from "bun:test";
import {
  canonicalUrl,
  cityTerms,
  findJobPosting,
  matchesCity,
  matchesQuery,
  normalizeId,
  parseFeed,
  parseQuery,
  sinceFor,
  toDetail,
  toResult,
  type MagnetJob,
} from "../src/helpers";
import { filterJobs, type SearchOpts } from "../src/commands/search";

// Records shaped like live magnet.me/jobs.ndjson lines (2026-10-20).
const ASML: MagnetJob = {
  id: "1095954",
  role: "Senior Integrated Optics Researcher",
  company: "ASML",
  companyId: "2302",
  location: { city: "Veldhoven", countryCode: "NL" },
  remote: false,
  employment: null,
  tag: "JOB",
  jobFunctions: ["RESEARCH", "ENGINEERING"],
  language: "en",
  description: "ASML is relentlessly driving the semiconductor industry’s quest… photonic solutions",
  timestamp: "2026-10-15T12:16:41.469Z",
  validThrough: "2027-01-13T12:16:41.469Z",
  pages: {
    en: "https://magnet.me/en/opportunity/1095954/senior-integrated-optics-researcher",
    nl: "https://magnet.me/nl-NL/vacature/1095954/senior-integrated-optics-researcher",
  },
};
const TRAINEE: MagnetJob = {
  ...ASML,
  id: "1090001",
  role: "Traineeship Data & Tech",
  company: "Gemeente Den Haag",
  location: { city: "The Hague", countryCode: "NL" },
  tag: "TRAINEESHIP",
  jobFunctions: ["IT"],
  language: "nl",
  description: "Word trainee bij de gemeente.",
  timestamp: "2026-10-18T08:00:00.000Z",
  remote: true,
};
const ABROAD: MagnetJob = { ...ASML, id: "42984", role: "Optical intern", location: { city: "Rotterdam", countryCode: "US" } };

const BASE: SearchOpts = {
  titleOnly: false,
  locations: [],
  country: "NL",
  types: [],
  functions: [],
  language: null,
  remoteOnly: false,
  jobage: 14,
  page: 1,
  limit: 25,
  format: "json",
  includeDescription: true,
};

describe("parseFeed", () => {
  test("parses NDJSON and skips malformed lines", () => {
    const text = [JSON.stringify(ASML), "{not json", "", JSON.stringify({ foo: 1 }), JSON.stringify(TRAINEE)].join("\n");
    const { jobs, skipped } = parseFeed(text);
    expect(jobs.map((j) => j.id)).toEqual(["1095954", "1090001"]);
    expect(skipped).toBe(2);
  });
});

describe("query parsing", () => {
  test("words AND, OR separates groups, quotes keep phrases, accents fold", () => {
    expect(parseQuery('optic engineer OR "Applied Physics" OR één')).toEqual([
      ["optic", "engineer"],
      ["applied physics"],
      ["een"],
    ]);
    expect(parseQuery("")).toEqual([]);
  });

  test("matching is substring-based and case/accent-insensitive", () => {
    const groups = parseQuery("optic OR photonic");
    expect(matchesQuery("Senior Integrated Optics Researcher", groups)).toBe(true);
    expect(matchesQuery("Senior Accountant", groups)).toBe(false);
    expect(matchesQuery("Ingénieur", parseQuery("ingenieur"))).toBe(true);
  });
});

describe("filters", () => {
  const jobs = [ASML, TRAINEE, ABROAD];

  test("defaults to the Netherlands, newest first", () => {
    expect(filterJobs(jobs, BASE).map((j) => j.id)).toEqual(["1090001", "1095954"]);
    expect(filterJobs(jobs, { ...BASE, country: null }).length).toBe(3);
  });

  test("query searches title, company and teaser; --title-only only the title", () => {
    expect(filterJobs(jobs, { ...BASE, query: "photonic" }).map((j) => j.id)).toEqual(["1095954"]);
    expect(filterJobs(jobs, { ...BASE, query: "photonic", titleOnly: true })).toEqual([]);
  });

  test("type, function, language, remote and city filters", () => {
    expect(filterJobs(jobs, { ...BASE, types: ["TRAINEESHIP"] }).map((j) => j.id)).toEqual(["1090001"]);
    expect(filterJobs(jobs, { ...BASE, functions: ["RESEARCH"] }).map((j) => j.id)).toEqual(["1095954"]);
    expect(filterJobs(jobs, { ...BASE, language: "nl" }).map((j) => j.id)).toEqual(["1090001"]);
    expect(filterJobs(jobs, { ...BASE, remoteOnly: true }).map((j) => j.id)).toEqual(["1090001"]);
    expect(filterJobs(jobs, { ...BASE, locations: ["veldhoven"] }).map((j) => j.id)).toEqual(["1095954"]);
  });

  test("Den Haag matches a job listed as The Hague", () => {
    expect(cityTerms(["Den Haag"])).toContain("the hague");
    expect(matchesCity(TRAINEE, cityTerms(["den haag"]))).toBe(true);
    expect(matchesCity(TRAINEE, cityTerms(["utrecht"]))).toBe(false);
  });
});

describe("toResult", () => {
  test("maps a feed record to the contract shape", () => {
    expect(toResult(ASML)).toMatchObject({
      id: "1095954",
      title: "Senior Integrated Optics Researcher",
      company: "ASML",
      location: "Veldhoven, NL",
      date: "2026-10-15",
      url: "https://magnet.me/en/opportunity/1095954/senior-integrated-optics-researcher",
      type: "job",
      functions: ["research", "engineering"],
      valid_through: "2027-01-13",
      remote: false,
    });
  });

  test("missing values become null, and a missing page map falls back to the id URL", () => {
    const r = toResult({ ...ASML, company: null, location: null, timestamp: null, pages: null, tag: null });
    expect(r.company).toBeNull();
    expect(r.location).toBeNull();
    expect(r.date).toBeNull();
    expect(r.type).toBeNull();
    expect(r.url).toBe("https://magnet.me/en/opportunity/1095954");
  });
});

describe("ids and windows", () => {
  test("normalizeId accepts ids and magnet.me job URLs only", () => {
    expect(normalizeId("1095954")).toBe("1095954");
    expect(normalizeId("https://magnet.me/en/opportunity/1095954/senior-integrated-optics-researcher")).toBe("1095954");
    expect(normalizeId("https://magnet.me/nl-NL/vacature/1095954/x")).toBe("1095954");
    expect(normalizeId("https://example.com/en/opportunity/1095954")).toBeNull();
    expect(normalizeId("https://magnet.me/en/company/asml")).toBeNull();
    expect(normalizeId("abc")).toBeNull();
  });

  test("since is UTC midnight N days back, so the cache key is stable within a day", () => {
    const now = Date.parse("2026-10-20T15:42:00Z");
    expect(sinceFor(14, now)).toBe("2026-10-06T00:00:00Z");
    expect(sinceFor(14, now + 3_600_000)).toBe("2026-10-06T00:00:00Z");
  });
});

describe("detail parsing", () => {
  const html = `<html><head><link rel="canonical" href="https://magnet.me/en/opportunity/1095954/senior-integrated-optics-researcher">
<script type="application/ld+json">{"@type":"WebSite","url":"https://magnet.me"}</script>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting","title":"Senior Integrated Optics Researcher",
"description":"<h2>Introduction</h2><p>Optics &amp; Photonics group</p><ul><li>Veldhoven</li></ul>","datePosted":"2026-10-15T12:16:41.469Z",
"validThrough":"2027-01-13T12:16:41.469Z","employmentType":"FULL_TIME","hiringOrganization":{"@type":"Organization","name":"ASML","sameAs":"https://www.asml.com/en/careers"},
"jobLocation":{"@type":"Place","address":{"@type":"PostalAddress","addressLocality":"Veldhoven","addressCountry":"NL"}},
"baseSalary":{"currency":"EUR","value":{"minValue":5000,"maxValue":7000,"unitText":"MONTH"}}}</script></head></html>`;

  test("finds the JobPosting among other JSON-LD and maps it", () => {
    const ld = findJobPosting(html);
    expect(ld).not.toBeNull();
    const d = toDetail("1095954", canonicalUrl(html, "x"), ld!);
    expect(d).toMatchObject({
      title: "Senior Integrated Optics Researcher",
      company: "ASML",
      location: "Veldhoven, NL",
      date: "2026-10-15",
      valid_through: "2027-01-13",
      employment_type: "full-time",
      salary: "EUR 5000–7000/month",
      company_careers_url: "https://www.asml.com/en/careers",
      url: "https://magnet.me/en/opportunity/1095954/senior-integrated-optics-researcher",
    });
    expect(d.description).toBe("Introduction\nOptics & Photonics group\n- Veldhoven");
  });

  test("a page without JobPosting yields null", () => {
    expect(findJobPosting('<script type="application/ld+json">{"@type":"WebSite"}</script>')).toBeNull();
  });
});
