import { describe, expect, test } from "bun:test";
import {
  cleanText,
  formatSalary,
  normalizeId,
  parseRegions,
  parseWidgetConfig,
  serializeParams,
  sourceHost,
  toDetail,
  toResult,
  type Vacancy,
} from "../src/helpers";
import { searchFilter, withinJobage, type SearchOpts } from "../src/commands/search";

// Shape trimmed from a live vacancies response (2026-10-20).
const VACANCY: Vacancy = {
  id: "bb99f6fafa95489e81669827b1e90883",
  title: "Principal  Scientist",
  description: "At SMART Photonics, we develop PICs.\n       As a Principal Scientist you report to our CTO.\n\n\n\n   Our ideal candidate &amp; more",
  url: "https://www.nationalevacaturebank.nl/vacature/88b16c5a/principal-scientist",
  language: "en",
  job_date: "2026-08-20",
  posting_count: 2,
  organization: { name: "SMART Photonics", industry_label: "Education / Research" },
  profession: { label: "Research Executive" },
  profession_isco_code: { id: "1223", label: "Research and development managers" },
  education_level: { id: 0, label: "Onbekend" },
  contract_type: { id: 1, label: "Permanent contract" },
  organization_size: { id: 1, label: "1-9" },
  location: { name: "Eindhoven", postal_code: "5612", remote_possible: false },
  hours_per_week: { from: 32, to: 40 },
  salary: { from: 6250, to: 10583, from_rate: 75000, to_rate: 127000, time_scale: "A" },
  location_remote_possible: false,
  segment_ids: [2, 3, 19],
};

const PAGE = `<div><joblist-data-platform id="c52153" class="h-bg-grey" api-url="https://brainport-joblist.partout.dev/api/v1/" api-token="tok&amp;en" :enable-search="1" :english-only="1" :segment="2"></joblist-data-platform></div>`;

describe("parseWidgetConfig", () => {
  test("reads api-url and api-token from the widget tag", () => {
    const cfg = parseWidgetConfig(PAGE);
    expect(cfg.apiUrl).toBe("https://brainport-joblist.partout.dev/api/v1/");
    expect(cfg.token).toBe("tok&en");
  });

  test("adds a missing trailing slash", () => {
    const cfg = parseWidgetConfig(PAGE.replace("api/v1/", "api/v1"));
    expect(cfg.apiUrl).toBe("https://brainport-joblist.partout.dev/api/v1/");
  });

  test("a page without the widget is WIDGET_CHANGED, not an empty result", () => {
    expect(() => parseWidgetConfig("<html></html>")).toThrow(/joblist-data-platform/);
  });

  test("a widget without a token is WIDGET_CHANGED", () => {
    expect(() => parseWidgetConfig(PAGE.replace(/ api-token="[^"]*"/, ""))).toThrow(/api-token/);
  });

  test("an API host outside partout.dev is refused", () => {
    expect(() => parseWidgetConfig(PAGE.replace("brainport-joblist.partout.dev", "evil.example.com"))).toThrow(
      /not a partout\.dev host/,
    );
    expect(() => parseWidgetConfig(PAGE.replace("partout.dev", "partout.dev.example.com"))).toThrow(/partout\.dev/);
    expect(() => parseWidgetConfig(PAGE.replace("https://", "http://"))).toThrow(/partout\.dev/);
  });
});

describe("serializeParams", () => {
  test("matches the widget: filter[key], arrays as key[]=, values encoded", () => {
    expect(
      serializeParams(
        { page: 1, per_page: 100 },
        { searchTerm: "optical engineer", location: ["Eindhoven", "Son en Breugel"], segment: [2] },
      ),
    ).toBe(
      "page=1&per_page=100&filter[searchTerm]=optical%20engineer&filter[location][]=Eindhoven" +
        "&filter[location][]=Son%20en%20Breugel&filter[segment][]=2",
    );
  });
});

describe("searchFilter", () => {
  const base: SearchOpts = { locations: [], regions: [], remote: false, page: 1, limit: 100, format: "json" };

  test("no flags means no filter (the whole list, newest first)", () => {
    expect(searchFilter(base)).toEqual({});
  });

  test("maps every flag to the widget's filter key", () => {
    expect(
      searchFilter({ ...base, query: "photonics", language: "en", locations: ["eindhoven"], regions: [2, 21], remote: true }),
    ).toEqual({
      searchTerm: "photonics",
      language: "en",
      location: ["eindhoven"],
      segment: [2, 21],
      location_remote_possible: 1,
    });
  });
});

describe("parseRegions", () => {
  test("names, aliases and numeric ids", () => {
    expect(parseRegions("brainport, Arnhem & Nijmegen")).toEqual({ ids: [2, 21] });
    expect(parseRegions("nijmegen,brabant,limburg")).toEqual({ ids: [21, 3, 20] });
    expect(parseRegions("2,2")).toEqual({ ids: [2] });
  });

  test("an unknown name is reported, not dropped", () => {
    expect(parseRegions("brainport,utrecht")).toEqual({ unknown: "utrecht" });
  });
});

describe("normalizeId", () => {
  test("accepts the 32-hex id, with or without dashes, any case", () => {
    expect(normalizeId("BB99F6FAFA95489E81669827B1E90883")).toBe("bb99f6fafa95489e81669827b1e90883");
    expect(normalizeId("bb99f6fa-fa95-489e-8166-9827b1e90883")).toBe("bb99f6fafa95489e81669827b1e90883");
  });

  test("rejects anything else", () => {
    expect(normalizeId("12345")).toBeNull();
    expect(normalizeId("https://www.werk.nl/nl/vacatures/71362920")).toBeNull();
  });
});

describe("toResult / toDetail", () => {
  test("maps a vacancy to the contract shape", () => {
    const r = toResult(VACANCY);
    expect(r).toEqual({
      id: "bb99f6fafa95489e81669827b1e90883",
      title: "Principal Scientist",
      company: "SMART Photonics",
      location: "Eindhoven",
      date: "2026-08-20",
      url: "https://www.nationalevacaturebank.nl/vacature/88b16c5a/principal-scientist",
      source: "nationalevacaturebank.nl",
      language: "en",
      contract_type: "Permanent contract",
      education_level: null, // "Onbekend" means unknown
      remote_possible: false,
      salary: "€6,250–10,583/month",
      description:
        "At SMART Photonics, we develop PICs.\nAs a Principal Scientist you report to our CTO.\n\nOur ideal candidate & more",
    });
  });

  test("missing fields are null, never omitted", () => {
    const r = toResult({ id: "x", title: null, description: null, url: null, language: null, job_date: null });
    expect(r.title).toBe("(untitled)");
    for (const key of ["company", "location", "date", "url", "source", "salary", "description", "remote_possible"]) {
      expect(r).toHaveProperty(key, null);
    }
  });

  test("detail adds hours, classification and regions", () => {
    const d = toDetail(VACANCY);
    expect(d.hours_per_week).toBe("32–40");
    expect(d.isco).toBe("1223 Research and development managers");
    expect(d.industry).toBe("Education / Research");
    expect(d.posting_count).toBe(2);
    expect(d.regions).toEqual(["Brainport region (Eindhoven area)", "Province of Noord-Brabant"]);
  });
});

describe("formatSalary", () => {
  test("a range, a single value, and none", () => {
    expect(formatSalary({ from: 3502, to: 5401 })).toBe("€3,502–5,401/month");
    expect(formatSalary({ from: 2621, to: 2621 })).toBe("€2,621/month");
    expect(formatSalary({ from: null, to: null })).toBeNull();
    expect(formatSalary(null)).toBeNull();
  });
});

describe("cleanText / sourceHost", () => {
  test("strips stray tags and blank runs", () => {
    expect(cleanText("<p>One</p><br>Two\n\n\n\nThree")).toBe("One\nTwo\n\nThree");
    expect(cleanText("   ")).toBeNull();
  });

  test("source host drops www.", () => {
    expect(sourceHost("https://www.werk.nl/nl/vacatures/71362920")).toBe("werk.nl");
    expect(sourceHost("https://nl.indeed.com/viewjob?jk=1")).toBe("nl.indeed.com");
    expect(sourceHost("not a url")).toBeNull();
  });
});

describe("withinJobage", () => {
  test("keeps rows on or after the cutoff and drops undated rows", () => {
    const now = Date.parse("2026-10-20T12:00:00Z");
    const rows = [
      { ...toResult(VACANCY), date: "2026-10-19" },
      { ...toResult(VACANCY), date: "2026-10-06" },
      { ...toResult(VACANCY), date: "2026-10-05" },
      { ...toResult(VACANCY), date: null },
    ];
    expect(withinJobage(rows, 14, now).map((r) => r.date)).toEqual(["2026-10-19", "2026-10-06"]);
    expect(withinJobage(rows, undefined, now)).toHaveLength(4);
  });
});
