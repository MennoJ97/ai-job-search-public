import { describe, expect, test } from "bun:test";
import {
  cleanHtml,
  connectionPoint,
  formatLocation,
  isSorryRedirect,
  locationCode,
  normalizeId,
  originLabel,
  toDetail,
  toResult,
  type EuresSearchHit,
  type EuresVacancy,
} from "../src/helpers";
import { buildBody, publicationPeriod, withinJobage } from "../src/commands/search";

// base64("5dc527a3-6b9b-41d2-e063-6893b20a2e69 42") without padding - a werk.nl id.
const WERKNL_ID = "NWRjNTI3YTMtNmI5Yi00MWQyLWUwNjMtNjg5M2IyMGEyZTY5IDQy";
// base64("4f30c22b-63c0-4af8-91ac-347f0393e59d 3") - another connection point.
const CP3_ID = "NGYzMGMyMmItNjNjMC00YWY4LTkxYWMtMzQ3ZjAzOTNlNTlkIDM";

function hit(overrides: Partial<EuresSearchHit> = {}): EuresSearchHit {
  return {
    id: WERKNL_ID,
    title: "Optical Design Engineer &amp; Architect ",
    description: "<ul> \n<li> \n<p>Design optics</p> </li> \n<li><p>Zemax &amp; ray-tracing</p></li></ul>",
    creationDate: Date.UTC(2026, 8, 16),
    lastModificationDate: Date.UTC(2026, 9, 15),
    numberOfPosts: 1,
    locationMap: { NL: ["NL226"] },
    euresFlag: false,
    positionScheduleCodes: ["fulltime"],
    positionOfferingCode: "directhire",
    employer: null,
    availableLanguages: ["nl"],
    ...overrides,
  };
}

describe("ids and origins", () => {
  test("decodes the connection point a vacancy id carries", () => {
    expect(connectionPoint(WERKNL_ID)).toBe("42");
    expect(connectionPoint(CP3_ID)).toBe("3");
    expect(connectionPoint("not-an-id")).toBeNull();
  });

  test("labels connection point 42 as werk.nl and others by number", () => {
    expect(originLabel("42")).toBe("werk.nl");
    expect(originLabel("3")).toBe("eures-cp-3");
    expect(originLabel(null)).toBeNull();
  });

  test("accepts a bare id or a portal detail URL, rejects other hosts and paths", () => {
    expect(normalizeId(WERKNL_ID)).toBe(WERKNL_ID);
    expect(normalizeId(`https://europa.eu/eures/portal/jv-se/jv-details/${WERKNL_ID}?lang=en`)).toBe(WERKNL_ID);
    expect(normalizeId(`europa.eu/eures/portal/jv-se/jv-details/${WERKNL_ID}`)).toBe(WERKNL_ID);
    expect(normalizeId(`https://evil.example/eures/portal/jv-se/jv-details/${WERKNL_ID}`)).toBeNull();
    expect(normalizeId(`https://europa.eu.evil.io/eures/portal/jv-se/jv-details/${WERKNL_ID}`)).toBeNull();
    expect(normalizeId("https://europa.eu/eures/portal/jv-se/search")).toBeNull();
    expect(normalizeId("hello")).toBeNull();
  });

  test("recognises only the EC throttling page as a sorry redirect", () => {
    expect(isSorryRedirect("https://sorry.ec.europa.eu/")).toBe(true);
    expect(isSorryRedirect("https://europa.eu/eures/portal/")).toBe(false);
    expect(isSorryRedirect(null)).toBe(false);
  });
});

describe("locations", () => {
  test("maps province names (English or Dutch) and NUTS-2 codes", () => {
    expect(locationCode("Utrecht")).toBe("nl35");
    expect(locationCode("zuid-holland")).toBe("nl36");
    expect(locationCode("South Holland")).toBe("nl36");
    expect(locationCode("NL41")).toBe("nl41");
    expect(locationCode("Netherlands")).toBe("nl");
    expect(locationCode("Amersfoort")).toBeNull();
    expect(locationCode("nl99")).toBeNull();
  });

  test("labels NUTS-3 regions and falls back to the country code", () => {
    expect(formatLocation({ NL: ["NL350"] })).toBe("Utrecht (NL350)");
    expect(formatLocation({ DE: [null], NL: ["NL226"] })).toBe("DE; Arnhem-Nijmegen (NL226)");
    expect(formatLocation(null)).toBeNull();
  });
});

describe("search results", () => {
  test("maps a hit to the contract fields with nulls, never omissions", () => {
    const r = toResult(hit());
    expect(r).toMatchObject({
      id: WERKNL_ID,
      title: "Optical Design Engineer & Architect",
      company: null,
      location: "Arnhem-Nijmegen (NL226)",
      date: "2026-09-16",
      updated: "2026-10-15",
      url: `https://europa.eu/eures/portal/jv-se/jv-details/${WERKNL_ID}?lang=en`,
      origin: "werk.nl",
      contract: "directhire",
      schedule: "fulltime",
      language: "nl",
    });
    expect(r.description).toBe("- Design optics\n- Zemax & ray-tracing");
  });

  test("keeps the employer name when EURES sends one", () => {
    expect(toResult(hit({ id: CP3_ID, employer: { name: " Hays " } })).company).toBe("Hays");
  });

  test("decodes entities once (no double decoding)", () => {
    expect(cleanHtml("a &amp;lt; b")).toBe("a &lt; b");
    expect(cleanHtml("")).toBeNull();
  });
});

describe("search request", () => {
  const base = { field: "everywhere" as const, locations: [], page: 1, limit: 25, format: "json" as const, includeDescription: true };

  test("defaults to the whole of NL, relevance with keywords, recency without", () => {
    const withQ = buildBody({ ...base, query: "optical engineer" });
    expect(withQ.locationCodes).toEqual(["nl"]);
    expect(withQ.sortSearch).toBe("BEST_MATCH");
    expect(withQ.keywords).toEqual([{ keyword: "optical engineer", specificSearchCode: "EVERYWHERE" }]);
    expect(buildBody(base).sortSearch).toBe("MOST_RECENT");
    expect(buildBody(base).keywords).toEqual([]);
  });

  test("--title-only searches the TITLE field and provinces pass through", () => {
    const b = buildBody({ ...base, query: "photonics", field: "title", locations: ["nl35", "nl36"] });
    expect(b.keywords).toEqual([{ keyword: "photonics", specificSearchCode: "TITLE" }]);
    expect(b.locationCodes).toEqual(["nl35", "nl36"]);
  });

  test("jobage picks the narrowest publication period that covers it", () => {
    expect(publicationPeriod(undefined)).toBeNull();
    expect(publicationPeriod(1)).toBe("LAST_DAY");
    expect(publicationPeriod(2)).toBe("LAST_THREE_DAYS");
    expect(publicationPeriod(7)).toBe("LAST_WEEK");
    expect(publicationPeriod(14)).toBe("LAST_MONTH");
    expect(publicationPeriod(60)).toBeNull();
  });

  test("jobage is enforced on the first-published date client-side", () => {
    const now = Date.UTC(2026, 9, 20);
    const rows = [
      toResult(hit({ creationDate: Date.UTC(2026, 9, 18) })),
      toResult(hit({ creationDate: Date.UTC(2026, 8, 1), lastModificationDate: Date.UTC(2026, 9, 19) })),
    ];
    expect(withinJobage(rows, 7, now)).toHaveLength(1);
    expect(withinJobage(rows, undefined, now)).toHaveLength(2);
  });
});

describe("detail", () => {
  const vacancy: EuresVacancy = {
    id: WERKNL_ID,
    documentId: "WERKNL00000001",
    connectionPointId: "42",
    creationDate: Date.UTC(2026, 9, 1),
    lastModificationDate: Date.UTC(2026, 9, 10),
    preferredLanguage: "nl",
    jvProfiles: {
      nl: {
        title: "Medior Data Engineer",
        description: "Bouw &eacute;n onderhoud<br>datapijplijnen",
        positionOfferingCode: "temporary",
        positionScheduleCodes: ["fulltime"],
        workingLanguageCodes: ["nl"],
        locations: [{ countryCode: "nl", region: "nl350", cityName: "UTRECHT", postalCode: "3500AA" }],
        offeredRemunerationPackage: { salaries: [{ referenceSalary: 4000, currencyCode: "EUR" }] },
        applicationInstructions: ["Online application form,Telephone"],
        personContacts: [
          {
            communications: { webProfiles: [{ uri: "https://jobs.example.org/apply/1" }] },
          },
        ],
        lastApplicationDate: Date.UTC(2026, 10, 1),
      },
    },
  };

  test("reshapes a vacancy and keeps only the application link from contacts", () => {
    const d = toDetail(vacancy)!;
    expect(d).toMatchObject({
      title: "Medior Data Engineer",
      company: null,
      location: "Utrecht, NL",
      date: "2026-10-01",
      deadline: "2026-11-01",
      salary: "EUR 4000 (reference)",
      origin: "werk.nl",
      source_reference: "WERKNL00000001",
      apply_url: "https://jobs.example.org/apply/1",
      application_methods: ["Online application form", "Telephone"],
      working_languages: ["nl"],
      language: "nl",
    });
    expect(d.description).toBe("Bouw én onderhoud\ndatapijplijnen");
    expect(JSON.stringify(d)).not.toContain("3500AA");
  });

  test("prefers an English profile when the vacancy has one", () => {
    const both = { ...vacancy, jvProfiles: { ...vacancy.jvProfiles, en: { title: "Data Engineer", description: "x" } } };
    expect(toDetail(both)!.title).toBe("Data Engineer");
    expect(toDetail({ ...vacancy, jvProfiles: {} })).toBeNull();
  });
});
