import { afterEach, describe, expect, test } from "bun:test";
import { ADAPTERS, WD_MAX_PAGES } from "../src/adapters";
import type { Company } from "../src/helpers";
import { json, mockFetch, xml } from "./helpers";

// Minimal responses shaped like each ATS's live payload (field names checked
// against the real endpoints, 2026-10-20). Only the fields the adapters read.

let restore = () => {};
afterEach(() => restore());

function co(partial: Partial<Company> & Pick<Company, "ats" | "board">): Company {
  return { id: "x", name: "X Co", sector: "photonics", careersUrl: "https://example.com", ...partial } as Company;
}

describe("ashby", () => {
  const c = co({ ats: "ashby", board: "ashco" });
  const board = {
    jobs: [
      {
        id: "u1", title: "Optical Engineer", department: "R&D", location: "Delft", publishedAt: "2026-10-01T09:00:00.000+00:00",
        isListed: true, jobUrl: "https://jobs.ashbyhq.com/ashco/u1", descriptionPlain: "Build lasers.",
        address: { postalAddress: { addressCountry: "Netherlands" } }, secondaryLocations: [],
      },
      { id: "u2", title: "Hidden", isListed: false, location: "Delft", jobUrl: "x" },
    ],
  };

  test("list normalizes, appends the country, and skips unlisted jobs", async () => {
    ({ restore } = mockFetch([(u) => (u.pathname === "/posting-api/job-board/ashco" ? json(board) : null)]));
    const { jobs } = await ADAPTERS.ashby.list(c, { location: "nl" });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ id: "x:u1", title: "Optical Engineer", location: "Delft, Netherlands", date: "2026-10-01", department: "R&D" });
  });

  test("detail finds the job on the board", async () => {
    ({ restore } = mockFetch([() => json(board)]));
    const d = await ADAPTERS.ashby.detail(c, "u1");
    expect(d?.description).toBe("Build lasers.");
    expect(await ADAPTERS.ashby.detail(c, "missing")).toBeNull();
  });

  test("matchUrl only accepts this board's postings", () => {
    expect(ADAPTERS.ashby.matchUrl(c, new URL("https://jobs.ashbyhq.com/ashco/u1"))).toBe("u1");
    expect(ADAPTERS.ashby.matchUrl(c, new URL("https://jobs.ashbyhq.com/other/u1"))).toBeNull();
  });
});

describe("greenhouse", () => {
  const c = co({ ats: "greenhouse", board: "greenco" });
  const j = {
    id: 42, title: "MEMS Engineer", location: { name: "Rijswijk" }, first_published: "2026-10-15T21:19:21-04:00",
    updated_at: "2026-10-16T18:59:09-04:00", absolute_url: "https://job-boards.greenhouse.io/greenco/jobs/42",
    departments: [{ name: "MEMS" }], offices: [{ name: "Rijswijk", location: "Rijswijk, Netherlands" }],
    content: "&lt;p&gt;Design resonators.&lt;/p&gt;",
  };

  test("list prefers first_published and merges office locations", async () => {
    ({ restore } = mockFetch([(u) => (u.pathname === "/v1/boards/greenco/jobs" && u.searchParams.get("content") === "true" ? json({ jobs: [j] }) : null)]));
    const { jobs } = await ADAPTERS.greenhouse.list(c, { location: "nl" });
    expect(jobs[0]).toMatchObject({ id: "x:42", date: "2026-10-15", location: "Rijswijk, Netherlands", department: "MEMS" });
    expect(jobs[0]._text).toBe("Design resonators.");
  });

  test("detail decodes the escaped content; 404 is null", async () => {
    ({ restore } = mockFetch([(u) => (u.pathname.endsWith("/jobs/42") ? json(j) : new Response("", { status: 404 }))]));
    expect((await ADAPTERS.greenhouse.detail(c, "42"))?.description).toBe("Design resonators.");
    expect(await ADAPTERS.greenhouse.detail(c, "43")).toBeNull();
  });

  test("matchUrl accepts both greenhouse hosts", () => {
    expect(ADAPTERS.greenhouse.matchUrl(c, new URL("https://boards.greenhouse.io/greenco/jobs/42"))).toBe("42");
    expect(ADAPTERS.greenhouse.matchUrl(c, new URL("https://job-boards.eu.greenhouse.io/greenco/jobs/42"))).toBe("42");
    expect(ADAPTERS.greenhouse.matchUrl(c, new URL("https://greenhouse.io.evil.example/greenco/jobs/42"))).toBeNull();
  });

  test("matchUrl accepts ?gh_jid= on the employer's own domain, www-insensitive", () => {
    const own = co({ ats: "greenhouse", board: "greenco", careersUrl: "https://www.greenco.example/careers" });
    expect(ADAPTERS.greenhouse.matchUrl(own, new URL("http://greenco.example/careers/job?gh_jid=5013664101"))).toBe("5013664101");
    expect(ADAPTERS.greenhouse.matchUrl(own, new URL("https://www.greenco.example/open-vacancies/?gh_jid=42"))).toBe("42");
    expect(ADAPTERS.greenhouse.matchUrl(own, new URL("https://www.greenco.example/careers"))).toBeNull();
    expect(ADAPTERS.greenhouse.matchUrl(own, new URL("https://www.greenco.example/x?gh_jid=abc"))).toBeNull();
    expect(ADAPTERS.greenhouse.matchUrl(own, new URL("https://evil.example/x?gh_jid=42"))).toBeNull();
  });
});

describe("lever", () => {
  test("EU boards use api.eu.lever.co and epoch-ms dates", async () => {
    const c = co({ ats: "lever", board: "levco", region: "eu" });
    let host = "";
    ({ restore } = mockFetch([
      (u) => {
        host = u.hostname;
        return json([
          { id: "l1", text: "Laser Engineer", createdAt: Date.UTC(2026, 9, 2), hostedUrl: "https://jobs.eu.lever.co/levco/l1",
            categories: { location: "Eindhoven", team: "Hardware", allLocations: ["Eindhoven"] }, descriptionPlain: "Lasers.", lists: [] },
        ]);
      },
    ]));
    const { jobs } = await ADAPTERS.lever.list(c, { location: "nl" });
    expect(host).toBe("api.eu.lever.co");
    expect(jobs[0]).toMatchObject({ id: "x:l1", date: "2026-10-02", location: "Eindhoven", department: "Hardware" });
  });
});

describe("recruitee", () => {
  const c = co({ ats: "recruitee", board: "recco" });
  const offers = {
    offers: [
      { id: 7, slug: "analist", title: "Analist", status: "published", location: "Amsterdam, Noord-Holland, Nederland",
        locations: [{ city: "Amsterdam", country: "Nederland" }], published_at: "2026-10-07 10:03:21 UTC",
        careers_url: "https://recco.recruitee.com/o/analist", department: "Capital", description: "<p>Wij zoeken</p>", requirements: "<p>MSc</p>" },
      { id: 8, slug: "old", title: "Old", status: "closed", location: "Amsterdam" },
    ],
  };

  test("list keeps published offers and de-duplicates locations", async () => {
    ({ restore } = mockFetch([(u) => (u.hostname === "recco.recruitee.com" ? json(offers) : null)]));
    const { jobs } = await ADAPTERS.recruitee.list(c, { location: "nl" });
    expect(jobs.map((j) => j.id)).toEqual(["x:7"]);
    expect(jobs[0]).toMatchObject({ location: "Amsterdam, Noord-Holland, Nederland", date: "2026-10-07" });
  });

  test("detail resolves by slug too (what a URL carries)", async () => {
    ({ restore } = mockFetch([() => json(offers)]));
    const d = await ADAPTERS.recruitee.detail(c, "analist");
    expect(d).toMatchObject({ id: "x:7", description: "Wij zoeken\n\nMSc" });
    expect(ADAPTERS.recruitee.matchUrl(c, new URL("https://recco.recruitee.com/o/analist"))).toBe("analist");
  });

  test("matchUrl accepts the board's own careers domain, and nothing else", () => {
    const own = co({ ats: "recruitee", board: "recco", careersUrl: "https://careers.recco.example/" });
    expect(ADAPTERS.recruitee.matchUrl(own, new URL("https://careers.recco.example/o/analist"))).toBe("analist");
    expect(ADAPTERS.recruitee.matchUrl(own, new URL("https://recco.recruitee.com/o/analist"))).toBe("analist");
    expect(ADAPTERS.recruitee.matchUrl(own, new URL("https://careers.recco.example/about"))).toBeNull();
    expect(ADAPTERS.recruitee.matchUrl(own, new URL("https://careers.recco.example.evil.test/o/analist"))).toBeNull();
    expect(ADAPTERS.recruitee.matchUrl(own, new URL("https://other.recruitee.com/o/analist"))).toBeNull();
    expect(ADAPTERS.recruitee.matchUrl(co({ ats: "recruitee", board: "recco", careersUrl: "not a url" }),
      new URL("https://recco.recruitee.com/o/analist"))).toBe("analist");
  });
});

describe("eightfold", () => {
  const c = co({ ats: "eightfold", board: "efco", eightfold: { domain: "efco.com" } });
  const pos = (id: number) => ({ id, name: `Role ${id}`, location: "Amsterdam, Netherlands", locations: ["Amsterdam, Netherlands"],
    t_create: Date.UTC(2026, 3, 21) / 1000, canonicalPositionUrl: `https://efco.eightfold.ai/careers/job/${id}`, department: "Sales" });

  test("scopes to the domain and Netherlands, pages by 10, converts epoch seconds", async () => {
    const m = mockFetch([
      (u) => {
        const start = Number(u.searchParams.get("start"));
        return json({ count: 12, positions: Array.from({ length: start === 0 ? 10 : 2 }, (_, i) => pos(start + i)) });
      },
    ]);
    restore = m.restore;
    const { jobs } = await ADAPTERS.eightfold.list(c, { location: "nl" });
    expect(m.requests[0].url.pathname).toBe("/api/apply/v2/jobs");
    expect(m.requests[0].url.searchParams.get("domain")).toBe("efco.com");
    expect(m.requests[0].url.searchParams.get("location")).toBe("Netherlands");
    expect(m.requests).toHaveLength(2);
    expect(jobs).toHaveLength(12);
    expect(jobs[0]).toMatchObject({ id: "x:0", location: "Amsterdam, Netherlands", date: "2026-04-21", department: "Sales" });
  });

  test("detail and matchUrl", async () => {
    ({ restore } = mockFetch([(u) => (u.pathname === "/api/apply/v2/jobs/7" ? json({ ...pos(7), job_description: "<p>Sell MEMS</p>" }) : null)]));
    expect((await ADAPTERS.eightfold.detail(c, "7"))?.description).toBe("Sell MEMS");
    expect(ADAPTERS.eightfold.matchUrl(c, new URL("https://efco.eightfold.ai/careers/job/7"))).toBe("7");
  });
});

describe("bamboohr", () => {
  const c = co({ ats: "bamboohr", board: "bbco", defaultLocation: "Amsterdam, Netherlands" });
  test("list (no dates, null locations fall back) and detail", async () => {
    ({ restore } = mockFetch([
      (u) => (u.pathname === "/careers/list"
        ? json({ meta: { totalCount: 1 }, result: [{ id: "58", jobOpeningName: "Optics Engineer", departmentLabel: "R&D", location: { city: null, state: null }, atsLocation: {} }] })
        : null),
      (u) => (u.pathname === "/careers/58/detail"
        ? json({ result: { jobOpening: { jobOpeningName: "Optics Engineer", description: "<p>Tweezers</p>", employmentStatusLabel: "Full-Time", datePosted: "2026-10-01", location: {}, atsLocation: {} } } })
        : null),
    ]));
    const { jobs } = await ADAPTERS.bamboohr.list(c, { location: "nl" });
    expect(jobs[0]).toMatchObject({ id: "x:58", location: "Amsterdam, Netherlands", date: null, url: "https://bbco.bamboohr.com/careers/58" });
    expect(await ADAPTERS.bamboohr.detail(c, "58")).toMatchObject({ description: "Tweezers", employmentType: "Full-Time", date: "2026-10-01" });
    expect(ADAPTERS.bamboohr.matchUrl(c, new URL("https://bbco.bamboohr.com/careers/58"))).toBe("58");
  });
});

describe("hroffice", () => {
  const c = co({ ats: "hroffice", board: "hrco" });
  test("parses DD-MM-YYYY dates; detail has no description", async () => {
    ({ restore } = mockFetch([
      () => json([{ id: 390911, title: "Optical Engineer", customFunction: null, city: "Eindhoven", country: "Nederland", publishDate: "15-10-2026" }]),
    ]));
    const { jobs } = await ADAPTERS.hroffice.list(c, { location: "nl" });
    expect(jobs[0]).toMatchObject({ id: "x:390911", location: "Eindhoven, Nederland", date: "2026-10-15", url: "https://hrco.inhroffice.com/en/job/390911" });
    expect(await ADAPTERS.hroffice.detail(c, "390911")).toMatchObject({ title: "Optical Engineer", description: null });
    expect(ADAPTERS.hroffice.matchUrl(c, new URL("https://hrco.inhroffice.com/nl/job/390911"))).toBe("390911");
  });
});

describe("successfactors", () => {
  const c = co({ ats: "successfactors", board: "jobs.sfco.example", successfactors: { queries: ["quantum", "optic"] } });
  const tilePage = (ids: number[]) => ids.map((id) => `<li class="job-tile job-id-${id}" data-url="/job/Noordwijk-Role-${id}/${id}/">
      <a class="jobTitle-link fontcolor1" href="/job/Noordwijk-Role-${id}/${id}/">Role ${id}</a>
      <span id="job-${id}-desktop-section-multilocation-label" aria-describedby="job-${id}-desktop-section-multilocation-value" class="section-label">Workplace</span>
      <div id="job-${id}-desktop-section-multilocation-value">Noordwijk, NL &bull; Frascati, IT</div>
    </li>`).join("").replace(/&bull;/g, "•");
  const tablePage = `<table><tr class="data-row"><td><a href="/job/Delft-PhD-Quantum-2628-CD/137/" class="jobTitle-link">PhD Quantum</a></td>
      <td><span class="jobFacility">QuTech</span></td></tr></table>`;

  test("tile template: label is not the value, bullets become ';', pages until empty", async () => {
    const m = mockFetch([
      (u) => {
        const start = Number(u.searchParams.get("startrow"));
        if (u.searchParams.get("q") === "quantum") return new Response(start === 0 ? tilePage([1, 2]) : start === 2 ? tilePage([3]) : "<html></html>");
        return new Response(start === 0 ? tilePage([2]) : "<html></html>"); // "optic" repeats job 2
      },
    ]);
    restore = m.restore;
    const { jobs } = await ADAPTERS.successfactors.list(c, { location: "nl" });
    expect(jobs.map((j) => j.id)).toEqual(["x:Noordwijk-Role-1/1", "x:Noordwijk-Role-2/2", "x:Noordwijk-Role-3/3"]);
    expect(jobs[0]).toMatchObject({ title: "Role 1", location: "Noordwijk, NL; Frascati, IT", url: "https://jobs.sfco.example/job/Noordwijk-Role-1/1/" });
    expect(m.requests.map((r) => `${r.url.searchParams.get("q")}@${r.url.searchParams.get("startrow")}`)).toEqual(["quantum@0", "quantum@2", "quantum@3", "optic@0", "optic@1"]);
  });

  test("a site that re-serves its last page past the end does not loop to the cap", async () => {
    const m = mockFetch([(u) => new Response(u.searchParams.get("startrow") === "0" ? tilePage([1, 2]) : tilePage([2]))]);
    restore = m.restore;
    const res = await ADAPTERS.successfactors.list({ ...c, successfactors: undefined }, { location: "nl" });
    expect(res.jobs).toHaveLength(2);
    expect(res.truncated).toBe(false);
    expect(m.requests).toHaveLength(2);
  });

  test("locationsearch is sent with every page request", async () => {
    const m = mockFetch([(u) => new Response(u.searchParams.get("startrow") === "0" ? tilePage([9]) : "")]);
    restore = m.restore;
    await ADAPTERS.successfactors.list({ ...c, successfactors: { locationsearch: "Netherlands" } }, { location: "nl" });
    expect(m.requests.map((r) => r.url.searchParams.get("locationsearch"))).toEqual(["Netherlands", "Netherlands"]);
  });

  test("table template reads the facility as department", async () => {
    ({ restore } = mockFetch([(u) => new Response(u.searchParams.get("startrow") === "0" ? tablePage : "")]));
    const { jobs } = await ADAPTERS.successfactors.list({ ...c, successfactors: undefined }, { location: "all" });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ id: "x:Delft-PhD-Quantum-2628-CD/137", title: "PhD Quantum", department: "QuTech" });
  });

  test("detail reads schema.org metadata and the description span; matchUrl", async () => {
    const page = `<html><head><title>Role 1 Job Details | SF</title></head><body>
      <span itemprop="jobLocation"><meta itemprop="streetAddress" content="Noordwijk, NL"></span>
      <meta itemprop="datePosted" content="Fri Oct 16 00:00:00 UTC 2026"><meta itemprop="validThrough" content="Sat Nov 07 23:00:00 UTC 2026">
      <span itemprop="title">Role 1</span>
      <span itemprop="description"><span class="jobdescription"><p>Build optical payloads</p></span></div></div></div>
      <div class="joblayouttoken">footer</div></body></html>`;
    ({ restore } = mockFetch([(u) => (u.pathname === "/job/Noordwijk-Role-1/1/" ? new Response(page) : null)]));
    const d = await ADAPTERS.successfactors.detail(c, "Noordwijk-Role-1/1");
    expect(d).toMatchObject({ title: "Role 1", location: "Noordwijk, NL", date: "2026-10-16", deadline: "2026-11-07", description: "Build optical payloads" });
    expect(ADAPTERS.successfactors.matchUrl(c, new URL("https://jobs.sfco.example/job/Noordwijk-Role-1/1/"))).toBe("Noordwijk-Role-1/1");
  });

  test("detail finds the description whatever the attribute order, and stops at its own closing span", async () => {
    const page = `<div class="job"><span itemprop="description" class="jobdescription"><p><span style="x">Nested</span> text</p></span></div>
      <footer><span>Cookie banner</span></footer>`;
    ({ restore } = mockFetch([() => new Response(page)]));
    const d = await ADAPTERS.successfactors.detail(c, "Papendrecht-Role/2");
    expect(d?.description).toBe("Nested text");
    expect(ADAPTERS.successfactors.matchUrl(c, new URL("https://jobs.sfco.example/search/?q=x"))).toBeNull();
  });
});

describe("wordpress", () => {
  const c = co({ ats: "wordpress", board: "https://wpco.example", wordpress: { postType: "vacature" }, defaultLocation: "Delft, Netherlands" });
  const post = { id: 2255, date: "2026-10-20T08:15:36", status: "publish", link: "https://wpco.example/vacature/project-manager/",
    title: { rendered: "Project Manager I/O &amp; Systems" }, content: { rendered: "<p>Lead projects</p>" } };

  test("lists published posts with decoded titles and the default location", async () => {
    ({ restore } = mockFetch([(u) => (u.pathname === "/wp-json/wp/v2/vacature" ? json([post, { ...post, id: 1, status: "draft" }]) : null)]));
    const { jobs } = await ADAPTERS.wordpress.list(c, { location: "nl" });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ id: "x:2255", title: "Project Manager I/O & Systems", location: "Delft, Netherlands", date: "2026-10-20" });
  });

  test("detail by id, or by the slug a posting URL carries", async () => {
    const m = mockFetch([
      (u) => (u.pathname === "/wp-json/wp/v2/vacature/2255" ? json(post) : null),
      (u) => (u.searchParams.get("slug") === "project-manager" ? json([post]) : null),
    ]);
    restore = m.restore;
    expect((await ADAPTERS.wordpress.detail(c, "2255"))?.description).toBe("Lead projects");
    const slug = ADAPTERS.wordpress.matchUrl(c, new URL(post.link));
    expect(slug).toBe("project-manager");
    expect(await ADAPTERS.wordpress.detail(c, slug!)).toMatchObject({ id: "x:2255" });
    expect(ADAPTERS.wordpress.matchUrl(c, new URL("https://other.example/vacature/project-manager/"))).toBeNull();
  });
});

describe("workday", () => {
  const c = co({ ats: "workday", board: "workco", workday: { host: "wd3", site: "Careers" } });
  const facets = [{ facetParameter: "locationCountry", values: [{ descriptor: "Netherlands", id: "nl-id" }, { descriptor: "France", id: "fr-id" }] }];
  const posting = (n: number) => ({ title: `Engineer ${n}`, externalPath: `/job/Leiden/Engineer_${n}`, locationsText: "2 Locations", postedOn: "Posted 3 Days Ago" });

  test("applies the Netherlands facet, paginates, and trusts the server filter", async () => {
    const m = mockFetch([
      (u, init) => {
        const body = JSON.parse(String(init?.body));
        if (Object.keys(body.appliedFacets).length === 0) return json({ total: 900, facets, jobPostings: [] });
        if (body.offset === 0) return json({ total: 25, jobPostings: Array.from({ length: 20 }, (_, i) => posting(i)) });
        return json({ total: 0, jobPostings: Array.from({ length: 5 }, (_, i) => posting(20 + i)) });
      },
    ]);
    restore = m.restore;
    const res = await ADAPTERS.workday.list(c, { location: "nl" });
    expect(m.requests[0].url.pathname).toBe("/wday/cxs/workco/Careers/jobs");
    expect((m.requests[1].body as any).appliedFacets).toEqual({ locationCountry: ["nl-id"] });
    expect(res.serverFilteredNL).toBe(true);
    expect(res.jobs).toHaveLength(25);
    expect(res.jobs[0].id).toBe("x:/job/Leiden/Engineer_0");
    expect(res.jobs[0].url).toBe("https://workco.wd3.myworkdayjobs.com/en-US/Careers/job/Leiden/Engineer_0");
    expect(res.jobs[0].date).not.toBeNull();
  });

  test("falls back to searchText when no facet names the Netherlands", async () => {
    const m = mockFetch([() => json({ total: 0, facets: [], jobPostings: [] })]);
    restore = m.restore;
    const res = await ADAPTERS.workday.list(c, { location: "nl" });
    expect((m.requests[1].body as any).searchText).toBe("Netherlands");
    expect(res.serverFilteredNL).toBe(false);
  });

  test("stops at the page cap and reports truncation", async () => {
    const m = mockFetch([() => json({ total: 10000, jobPostings: Array.from({ length: 20 }, (_, i) => posting(i)) })]);
    restore = m.restore;
    const res = await ADAPTERS.workday.list(c, { location: "all" });
    expect(res.truncated).toBe(true);
    expect(m.requests).toHaveLength(WD_MAX_PAGES);
  });

  test("'30+ Days Ago' leaves the date null but records the minimum age", async () => {
    ({ restore } = mockFetch([() => json({ total: 1, jobPostings: [{ ...posting(1), postedOn: "Posted 30+ Days Ago" }] })]));
    const { jobs } = await ADAPTERS.workday.list(c, { location: "all" });
    expect(jobs[0].date).toBeNull();
    expect(jobs[0]._minAgeDays).toBe(30);
  });

  test("detail GETs the externalPath; matchUrl strips the locale", async () => {
    let path = "";
    ({ restore } = mockFetch([
      (u) => {
        path = u.pathname;
        return json({ jobPostingInfo: { title: "Engineer 1", location: "Leiden", jobDescription: "<p>Satellites</p>", startDate: "2026-10-01", timeType: "Full time" } });
      },
    ]));
    const d = await ADAPTERS.workday.detail(c, "/job/Leiden/Engineer_1");
    expect(path).toBe("/wday/cxs/workco/Careers/job/Leiden/Engineer_1");
    expect(d).toMatchObject({ description: "Satellites", employmentType: "Full time", date: "2026-10-01" });
    expect(ADAPTERS.workday.matchUrl(c, new URL("https://workco.wd3.myworkdayjobs.com/en-US/Careers/job/Leiden/Engineer_1"))).toBe("/job/Leiden/Engineer_1");
    expect(ADAPTERS.workday.matchUrl(c, new URL("https://workco.wd3.myworkdayjobs.com/OtherSite/job/Leiden/Engineer_1"))).toBeNull();
  });
});

describe("homerun", () => {
  const c = co({ ats: "homerun", board: "homeco", defaultLocation: "Tilburg, Netherlands" });
  const feed = `<?xml version="1.0" encoding="UTF-8" ?>
<feed xmlns="http://www.w3.org/2005/Atom"><title type="text">Home Co</title>
  <entry>
    <title type="text">Legal Counsel</title>
    <link rel="alternate" type="text/html" href="https://homeco.homerun.co/legal-counsel-3"></link>
    <id>job_abc</id>
    <description type="html"><![CDATA[<p>Juridisch <b>advies</b></p>]]></description>
    <department><name>Legal</name></department>
    <location><name>Breda</name></location>
    <type><name>Part-time</name></type>
    <updated>2026-06-18 15:14:53</updated>
  </entry>
  <entry>
    <title type="text">Open sollicitatie</title>
    <link rel="alternate" type="text/html" href="https://homeco.homerun.co/open-sollicitatie"></link>
    <id>job_def</id>
    <updated>2026-01-01 00:00:00</updated>
  </entry>
</feed>`;

  test("parses Atom entries; a missing location falls back to the company default", async () => {
    ({ restore } = mockFetch([(u) => (u.hostname === "feed.homerun.co" && u.pathname === "/homeco" ? xml(feed) : null)]));
    const { jobs } = await ADAPTERS.homerun.list(c, { location: "nl" });
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ id: "x:job_abc", title: "Legal Counsel", location: "Breda", department: "Legal", date: "2026-06-18" });
    expect(jobs[1].location).toBe("Tilburg, Netherlands");
  });

  test("matchUrl accepts the employer's own careers domain", () => {
    const own = co({ ats: "homerun", board: "homeco", careersUrl: "https://werkenbij.homeco.example/" });
    expect(ADAPTERS.homerun.matchUrl(own, new URL("https://werkenbij.homeco.example/legal-counsel-3"))).toBe("legal-counsel-3");
    expect(ADAPTERS.homerun.matchUrl(own, new URL("https://homeco.homerun.co/legal-counsel-3"))).toBe("legal-counsel-3");
    expect(ADAPTERS.homerun.matchUrl(own, new URL("https://werkenbij.homeco.example/"))).toBeNull();
    expect(ADAPTERS.homerun.matchUrl(own, new URL("https://other.example/legal-counsel-3"))).toBeNull();
  });

  test("an office-name location gets the company default appended", async () => {
    ({ restore } = mockFetch([() => xml(feed.replace("<name>Breda</name>", "<name>Home Co HQ</name>"))]));
    const { jobs } = await ADAPTERS.homerun.list(c, { location: "nl" });
    expect(jobs[0].location).toBe("Home Co HQ, Tilburg, Netherlands");
  });

  test("detail resolves an entry by URL slug", async () => {
    ({ restore } = mockFetch([() => xml(feed)]));
    const slug = ADAPTERS.homerun.matchUrl(c, new URL("https://homeco.homerun.co/legal-counsel-3/nl"));
    expect(slug).toBe("legal-counsel-3");
    const d = await ADAPTERS.homerun.detail(c, slug!);
    expect(d).toMatchObject({ id: "x:job_abc", description: "Juridisch advies", employmentType: "Part-time" });
  });
});

describe("teamtailor", () => {
  test("parses RSS items with tt:locations", async () => {
    const c = co({ ats: "teamtailor", board: "ttco" });
    const rss = `<?xml version="1.0"?><rss xmlns:tt="https://teamtailor.com/locations"><channel>
      <item>
        <title>Photonics Engineer</title>
        <description><![CDATA[<p>Chips</p>]]></description>
        <pubDate>Tue, 01 Sep 2026 12:00:00 +0000</pubDate>
        <link>https://ttco.teamtailor.com/jobs/123456-photonics-engineer</link>
        <guid>https://ttco.teamtailor.com/jobs/123456-photonics-engineer</guid>
        <tt:department>Engineering</tt:department>
        <tt:locations><tt:location><tt:name>HQ</tt:name><tt:city>Enschede</tt:city><tt:country>Netherlands</tt:country></tt:location></tt:locations>
      </item>
    </channel></rss>`;
    ({ restore } = mockFetch([(u) => (u.pathname === "/jobs.rss" ? xml(rss) : null)]));
    const { jobs } = await ADAPTERS.teamtailor.list(c, { location: "nl" });
    expect(jobs[0]).toMatchObject({ id: "x:123456", location: "Enschede, Netherlands", date: "2026-09-01", department: "Engineering" });
    expect(ADAPTERS.teamtailor.matchUrl(c, new URL("https://ttco.teamtailor.com/jobs/123456-photonics-engineer"))).toBe("123456");
  });
});

describe("personio", () => {
  test("parses positions with offices and job descriptions", async () => {
    const c = co({ ats: "personio", board: "pco" });
    const body = `<?xml version="1.0" encoding="UTF-8"?><workzag-jobs>
      <position>
        <id>555</id><office>Enschede</office>
        <additionalOffices><office>Eindhoven</office></additionalOffices>
        <department>Assembly</department><name>Packaging Engineer</name>
        <jobDescriptions><jobDescription><name>Your role</name><value><![CDATA[<p>Align fibres</p>]]></value></jobDescription></jobDescriptions>
        <employmentType>permanent</employmentType><createdAt>2026-08-20T10:00:00+00:00</createdAt>
      </position>
    </workzag-jobs>`;
    ({ restore } = mockFetch([(u) => (u.hostname === "pco.jobs.personio.de" ? xml(body) : null)]));
    const { jobs } = await ADAPTERS.personio.list(c, { location: "nl" });
    expect(jobs[0]).toMatchObject({ id: "x:555", title: "Packaging Engineer", location: "Enschede, Eindhoven", date: "2026-08-20" });
    expect(jobs[0]._text).toBe("Your role\nAlign fibres");
  });
});

describe("workable", () => {
  test("lists widget jobs and builds apply URLs", async () => {
    const c = co({ ats: "workable", board: "wkco" });
    ({ restore } = mockFetch([
      () => json({ jobs: [{ title: "Test Engineer", shortcode: "ABC123", department: "QA", published_on: "2026-09-10",
        locations: [{ city: "Delft", country: "Netherlands", hidden: false }] }] }),
    ]));
    const { jobs } = await ADAPTERS.workable.list(c, { location: "nl" });
    expect(jobs[0]).toMatchObject({ id: "x:ABC123", location: "Delft, Netherlands", url: "https://apply.workable.com/wkco/j/ABC123/" });
    expect(ADAPTERS.workable.matchUrl(c, new URL("https://apply.workable.com/wkco/j/ABC123/"))).toBe("ABC123");
  });
});
