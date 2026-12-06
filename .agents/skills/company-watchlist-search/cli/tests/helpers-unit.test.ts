import { describe, expect, test } from "bun:test";
import {
  htmlToText,
  isNetherlands,
  isoDate,
  locationMatches,
  parseQuery,
  queryMatches,
} from "../src/helpers";
import { joinLocation, workdayAge, workdayNlFacets } from "../src/adapters";

describe("isNetherlands", () => {
  test.each([
    "Delft, Netherlands",
    "Amsterdam, Noord-Holland, Nederland",
    "Rijswijk",
    "Eindhoven, NL",
    "Remote - Netherlands",
    "'s-Hertogenbosch",
    "Veldhoven (Brainport)",
    "High Tech Campus 9, Eindhoven",
  ])("%s is Dutch", (loc) => expect(isNetherlands(loc)).toBe(true));

  test.each(["Ottawa", "Remote - Germany", "Bangalore", "Getafe Area", "Bestwig, Germany", "Swedesboro", null])(
    "%s is not Dutch",
    (loc) => expect(isNetherlands(loc)).toBe(false),
  );
});

describe("locationMatches", () => {
  test("all keeps everything, including no location", () => {
    expect(locationMatches("all", null)).toBe(true);
  });
  test("free text is a diacritic-insensitive substring", () => {
    expect(locationMatches("eindhoven", "Eindhoven, Netherlands")).toBe(true);
    expect(locationMatches("Zurich", "Zürich, Switzerland")).toBe(true);
    expect(locationMatches("delft", "Leiden")).toBe(false);
  });
});

describe("query matching", () => {
  test("commas are alternatives, words within one must all appear", () => {
    const q = parseQuery("optical engineer, photonics");
    expect(queryMatches(q, "Senior Optical Design Engineer")).toBe(true);
    expect(queryMatches(q, "Photonics Test Lead")).toBe(true);
    expect(queryMatches(q, "Optical Sales Manager")).toBe(false);
  });
  test("no query matches everything", () => {
    expect(queryMatches(parseQuery(undefined), "anything")).toBe(true);
  });
});

describe("isoDate", () => {
  test("keeps the calendar date as written instead of shifting to UTC", () => {
    expect(isoDate("2026-10-15T21:19:21-04:00")).toBe("2026-10-15");
  });
  test("handles Recruitee/Homerun space-separated stamps", () => {
    expect(isoDate("2026-10-07 10:03:21 UTC")).toBe("2026-10-07");
    expect(isoDate("2026-06-18 15:14:53")).toBe("2026-06-18");
  });
  test("handles epoch ms and RFC 2822", () => {
    expect(isoDate(Date.UTC(2026, 8, 1, 12))).toBe("2026-09-01");
    expect(isoDate("Tue, 01 Sep 2026 12:00:00 +0000")).toBe("2026-09-01");
  });
  test("garbage is null", () => {
    expect(isoDate("soon")).toBeNull();
    expect(isoDate(null)).toBeNull();
  });
});

describe("htmlToText", () => {
  test("keeps paragraph and list structure", () => {
    expect(htmlToText("<p>Intro &amp; more</p><ul><li>One</li><li>Two</li></ul>")).toBe("Intro & more\n\n• One\n\n• Two");
  });
  test("decodes Greenhouse's entity-escaped markup", () => {
    expect(htmlToText("&lt;p&gt;Hello&lt;/p&gt;&lt;p&gt;World&lt;/p&gt;")).toBe("Hello\nWorld");
  });
});

describe("joinLocation", () => {
  test("drops pieces already present", () => {
    expect(joinLocation("Amsterdam, Noord-Holland, Nederland", "Amsterdam, Nederland", "Nederland")).toBe(
      "Amsterdam, Noord-Holland, Nederland",
    );
  });
});

describe("workday helpers", () => {
  test("postedOn buckets", () => {
    expect(workdayAge("Posted Today")).toEqual({ days: 0, exact: true });
    expect(workdayAge("Posted Yesterday")).toEqual({ days: 1, exact: true });
    expect(workdayAge("Posted 6 Days Ago")).toEqual({ days: 6, exact: true });
    expect(workdayAge("Posted 30+ Days Ago")).toEqual({ days: 30, exact: false });
    expect(workdayAge(undefined)).toBeNull();
  });

  test("finds the Netherlands in a nested country facet", () => {
    const facets = [
      { facetParameter: "jobFamily", values: [{ descriptor: "Engineering", id: "e1" }] },
      {
        facetParameter: "locationMainGroup",
        values: [
          { facetParameter: "locationCountry", values: [{ descriptor: "Germany", id: "de" }, { descriptor: "Netherlands", id: "nl" }] },
          { facetParameter: "locations", values: [{ descriptor: "Leiden", id: "lei" }, { descriptor: "Amsterdam Area", id: "ams" }] },
        ],
      },
    ];
    expect(workdayNlFacets(facets)).toEqual({ locationCountry: ["nl"] });
  });

  test("falls back to the location facet with the most Dutch sites", () => {
    const facets = [{ facetParameter: "locations", values: [{ descriptor: "Eindhoven", id: "a" }, { descriptor: "Delft", id: "b" }, { descriptor: "Munich", id: "c" }] }];
    expect(workdayNlFacets(facets)).toEqual({ locations: ["a", "b"] });
  });

  test("no Dutch facet value is null", () => {
    expect(workdayNlFacets([{ facetParameter: "locations", values: [{ descriptor: "Munich", id: "c" }] }])).toBeNull();
  });
});
