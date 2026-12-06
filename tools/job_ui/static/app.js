"use strict";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const COLUMNS = [
  { key: "drafted", label: "Drafted", color: "var(--faint)", hint: "Documents ready, not sent" },
  { key: "active", label: "Applied", color: "var(--info)", hint: "Sent, waiting" },
  { key: "interview", label: "Interview", color: "var(--violet)", hint: "In process" },
  { key: "offer", label: "Offer", color: "var(--ok)", hint: "Offer or hired", also: ["hired"] },
  { key: "closed", label: "Closed", color: "var(--danger)", hint: "Rejected, withdrawn, no response" },
];

const STATUS_LABEL = {
  drafted: "Drafted", applied: "Applied", interview: "Interview", offer: "Offer", hired: "Hired",
  rejected: "Rejected", no_response: "No response", offer_declined: "Offer declined", withdrawn: "Withdrawn",
};

const CATEGORIES = ["warmup", "motivation", "technical", "behavioral", "gap", "tough", "closing"];
const CAT_LABEL = {
  warmup: "Warm-up", motivation: "Motivation", technical: "Technical", behavioral: "Behavioural",
  gap: "Gap", tough: "Tough", closing: "Closing",
};
const MOCK_SHAPE = ["warmup", "motivation", "technical", "technical", "behavioral", "gap", "tough"];
const TARGET_SECONDS = 120;
// A viewer shows a document id (cv, cv_nl, cover_letter, ..., posting), or a CV or
// letter's LaTeX source as "<id>:tex". The first two are the old saved-preference names.
const LEGACY_DOC_KEYS = { cv_tex: "cv:tex", cl_tex: "cover_letter:tex" };
const DOC_KEY = /^(posting|(cv|cover_letter)(_[a-z]{2})?(:tex)?)$/;
// PDF.js renders the CV and letter with a selectable text layer. Pinned version with
// subresource integrity; only the library comes from the CDN, the PDFs never leave this machine.
const PDFJS_BASE = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174";
const PDFJS_SRI = "sha384-/1qUCSGwTur9vjf/z9lmu/eCUYbpOTgSjmpbMQZ1/CtX2v/WcAIKqRv+U1DUCG6e";

const REVIEW_CHECKS = {
  cv: [
    "Exactly 2 pages, no orphaned entry titles",
    "Profile statement is tailored to this role",
    "Bullets reframed to the posting's requirements",
    "Gaps acknowledged, nothing fabricated",
    "Dates, titles and contact details correct",
    "Claude Code named where AI tooling appears",
  ],
  cover_letter: [
    "Exactly 1 page, signature fits",
    "Addressed to the right person",
    "Opening is specific to this company",
    "Company claims are verified",
    "Tone matches the CV, no contradictions",
    "Reads like me, not like a template",
  ],
};

// The checklist for one version of the CV or letter: the standard items, plus what
// matters once a document exists in more than one language.
function reviewChecks(v, a) {
  const items = [...REVIEW_CHECKS[v.kind]];
  if (a.docs.variants.filter((x) => x.kind === v.kind).length > 1) items.push("Same content as the other language version");
  if (v.lang !== "en") items.push("Headings and boilerplate in this language");
  return items;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const view = $("#view");

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function safeUrl(url) {
  return /^https?:\/\//i.test(url || "") ? url : null;
}

async function api(path, body) {
  const opts = body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  };
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

let toastTimer;
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
}

async function copy(text, label = "Copied") {
  try {
    await navigator.clipboard.writeText(text);
    toast(label);
  } catch {
    toast("Clipboard not available");
  }
}

function fileUrl(path) {
  return `/api/file?path=${encodeURIComponent(path)}`;
}

// ---------------------------------------------------------------------------
// Claude Code, run headless by the server on the user's own subscription
// ---------------------------------------------------------------------------

const JOB_STATUS = { running: "Working", done: "Done", error: "Failed", cancelled: "Cancelled", timeout: "Timed out" };

async function loadClaude() {
  try { state.claude = await api("/api/claude"); } catch { state.claude = { available: false, jobs: [], rate: {} }; }
  return state.claude;
}

// Starts a job; a 409 for the same job kind on this application reattaches to the running one.
async function startClaude(slug, kind, body) {
  const res = await fetch(`/api/applications/${encodeURIComponent(slug)}/claude-${kind}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 409 && data.job?.kind === kind && data.job?.slug === slug) return data.job;
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// Polls a job once a second until it ends; onUpdate gets the accumulated job after every poll.
function followJob(id, onUpdate) {
  const job = { id, status: "running", events: [], result: null, error: null, started: null };
  let since = 0;
  let stopped = false;
  const tick = async () => {
    try {
      const j = await api(`/api/claude/jobs/${encodeURIComponent(id)}?since=${since}`);
      since = j.next;
      job.events.push(...j.events);
      Object.assign(job, { status: j.status, result: j.result, error: j.error, started: j.started, permissions: j.permissions || [] });
      if (j.rate && state.claude) state.claude.rate = j.rate;
    } catch (err) {
      Object.assign(job, { status: "error", error: err.message });
    }
    if (stopped) return;
    onUpdate(job);
    if (job.status === "running") setTimeout(tick, 1000);
  };
  tick();
  return { job, stop() { stopped = true; } };
}

function cancelJob(id) {
  api(`/api/claude/jobs/${encodeURIComponent(id)}/cancel`, {}).catch(() => {});
}

function elapsed(iso) {
  const t = new Date(iso);
  return isNaN(t) ? "" : fmtSecs(Math.max(0, Math.round((Date.now() - t) / 1000)));
}

// Usage warning from the last run's rate-limit event, shown from 75% of a window.
function rateNote() {
  const r = state.claude?.rate;
  if (!r || !(r.utilization >= 0.75)) return "";
  const win = { five_hour: "5-hour", seven_day: "weekly", seven_day_opus: "weekly Opus" }[r.rateLimitType] || "usage";
  return `<span class="chip warn" title="Reported by Claude Code on its last run">Claude ${win} limit ${Math.round(r.utilization * 100)}% used</span>`;
}

function jobLog(job) {
  const items = job.events.map((e) => (e.kind === "text"
    ? `<div class="ev text md">${md(e.text)}</div>`
    : `<div class="ev ${["warn", "perm"].includes(e.kind) ? e.kind : "tool"}">${esc(e.text)}</div>`)).join("");
  return `<div class="claude-log">${items || `<div class="ev tool">Starting Claude Code…</div>`}</div>`;
}

function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso.length <= 10 ? iso + "T00:00:00" : iso);
  if (isNaN(d)) return iso;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function fmtDateTime(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function fmtSecs(s) {
  const m = Math.floor(Math.abs(s) / 60);
  const r = Math.abs(s) % 60;
  return `${s < 0 ? "-" : ""}${m}:${String(r).padStart(2, "0")}`;
}

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function deadlineChip(app) {
  if (app.days_left === null || app.days_left === undefined) return "";
  const d = app.days_left;
  if (d < 0) return `<span class="chip" title="Deadline ${esc(app.deadline)}">Deadline passed</span>`;
  const cls = d <= 7 ? "danger" : d <= 14 ? "warn" : "";
  const txt = d === 0 ? "Due today" : `${d}d left`;
  return `<span class="chip ${cls}" title="Deadline ${esc(app.deadline)}">⏱ ${txt}</span>`;
}

function fitChip(fit) {
  if (fit === null || fit === undefined) return "";
  const cls = fit >= 75 ? "ok" : fit >= 60 ? "accent" : "warn";
  return `<span class="chip ${cls} fit" title="Fit rating">Fit ${fit}</span>`;
}

function statusChip(status) {
  const cls = { drafted: "", applied: "info", interview: "violet", offer: "ok", hired: "ok" }[status] ?? "danger";
  return `<span class="chip ${cls}">${esc(STATUS_LABEL[status] || status)}</span>`;
}

function catChip(cat) {
  return `<span class="chip cat-${esc(cat)}">${esc(CAT_LABEL[cat] || cat)}</span>`;
}

// Minimal, escape-first markdown for postings and outcome notes (untrusted text).
function md(text) {
  if (!text) return "";
  const inline = (s) => esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  const out = [];
  let list = null;
  const flush = () => { if (list) { out.push(`<ul>${list.join("")}</ul>`); list = null; } };
  let para = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${para.join(" ")}</p>`); para = []; } };
  for (const raw of text.replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/)) {
    const line = raw.trimEnd();
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    const li = line.match(/^\s*(?:[-*+]|\d+\.)\s+(.*)$/);
    if (h) { flushPara(); flush(); const n = Math.min(h[1].length + 1, 4); out.push(`<h${n}>${inline(h[2])}</h${n}>`); }
    else if (li) { flushPara(); (list ||= []).push(`<li>${inline(li[1])}</li>`); }
    else if (!line.trim()) { flushPara(); flush(); }
    else if (/^---+$/.test(line.trim())) { flushPara(); flush(); out.push("<hr>"); }
    else { flush(); para.push(inline(line)); }
  }
  flushPara(); flush();
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// State + routing
// ---------------------------------------------------------------------------

const state = {
  apps: [],
  statuses: [],
  guide: null,
  detail: null,
  detailTab: "overview",
  docTab: "cv",
  docSplit: false,
  docPanes: ["posting", "cv"],
  prepFilter: "all",
  practice: null,
  commentFilter: "open",
  oppsRows: 1,
  oppsBelow: false,
  claude: null,
  applyJob: null,
  dismissedJobs: new Set(),
};

(function loadDocPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem("jobui-docs") || "{}");
    const norm = (k) => LEGACY_DOC_KEYS[k] || k;
    const valid = (k) => typeof k === "string" && DOC_KEY.test(norm(k));
    if (typeof saved.split === "boolean") state.docSplit = saved.split;
    if (Array.isArray(saved.panes) && saved.panes.length === 2 && saved.panes.every(valid)) state.docPanes = saved.panes.map(norm);
    if (valid(saved.tab)) state.docTab = norm(saved.tab);
  } catch { /* storage blocked or corrupt */ }
})();

async function loadApps() {
  const data = await api("/api/applications");
  state.apps = data.applications;
  state.statuses = data.statuses;
}

async function loadGuide() {
  if (!state.guide) state.guide = await api("/api/guide");
  return state.guide;
}

function setNav(key) {
  $$(".mainnav a").forEach((a) => a.classList.toggle("active", a.dataset.nav === key));
}

async function route() {
  stopPractice();
  clearHighlights();
  hidePop();
  view.classList.remove("wide");
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  try {
    if (parts[0] === "app" && parts[1]) {
      setNav("board");
      await renderDetail(parts[1], parts[2] || "overview");
    } else if (parts[0] === "gym") {
      setNav("gym");
      await renderGym();
    } else {
      setNav("board");
      await renderBoard();
    }
  } catch (err) {
    view.innerHTML = `<div class="card empty-state">Could not load: ${esc(err.message)}</div>`;
  }
  view.focus({ preventScroll: true });
}

window.addEventListener("hashchange", () => { window.scrollTo(0, 0); route(); });

// ---------------------------------------------------------------------------
// Board
// ---------------------------------------------------------------------------

async function renderBoard() {
  // The "To apply" row is a bonus: a missing or broken seen_jobs.json must not take the board down.
  const [, opps] = await Promise.all([loadApps(), api("/api/opportunities").catch(() => null)]);
  const apps = state.apps;
  const open = apps.filter((a) => !a.final);
  const drafted = apps.filter((a) => a.status === "drafted");
  const live = apps.filter((a) => ["applied", "interview", "offer"].includes(a.status));
  const upcoming = open.filter((a) => a.days_left !== null && a.days_left >= 0).sort((a, b) => a.days_left - b.days_left);
  const next = upcoming[0];
  const totalQ = apps.reduce((s, a) => s + a.question_count, 0);
  const practiced = apps.reduce((s, a) => s + a.practice.practiced, 0);

  const cardsFor = (col) => apps
    .filter((a) => a.bucket === col.key || (col.also || []).includes(a.bucket))
    .sort((a, b) => (a.days_left ?? 9999) - (b.days_left ?? 9999) || (b.fit ?? 0) - (a.fit ?? 0));

  view.innerHTML = `
    <div class="row">
      <h1>Applications</h1>
      <span class="spacer"></span>
      <span class="muted small">Live from <code>job_search_tracker.csv</code></span>
      <button class="btn small" id="refresh">↻ Refresh</button>
    </div>
    <div class="kpis">
      <div class="card kpi"><div class="label">Open</div><div class="value">${open.length}</div>
        <div class="sub">${apps.length} tracked in total</div></div>
      <div class="card kpi"><div class="label">Ready to send</div><div class="value">${drafted.length}</div>
        <div class="sub">${drafted.filter((a) => a.reviewed).length} reviewed by you</div></div>
      <div class="card kpi"><div class="label">Next deadline</div>
        <div class="value">${next ? (next.days_left === 0 ? "Today" : `${next.days_left}d`) : "–"}</div>
        <div class="sub">${next ? `${esc(next.company)} · ${fmtDate(next.deadline)}` : "No dated deadlines"}</div></div>
      <div class="card kpi"><div class="label">Interview practice</div>
        <div class="value">${practiced}<span class="muted" style="font-size:15px"> / ${totalQ}</span></div>
        <div class="sub">${live.length ? `${live.length} live process${live.length > 1 ? "es" : ""}` : "questions practised"}</div></div>
    </div>
    ${oppsSection(opps)}
    <div class="board">
      ${COLUMNS.map((col) => {
        const cards = cardsFor(col);
        return `<section class="col" aria-label="${col.label}">
          <div class="col-head"><span class="dot" style="background:${col.color}"></span>${col.label}
            <span class="count" title="${col.hint}">${cards.length}</span></div>
          ${cards.length ? cards.map(appCard).join("") : `<div class="col-empty">${col.hint}</div>`}
        </section>`;
      }).join("")}
    </div>`;
  $("#refresh").onclick = () => renderBoard().then(() => toast("Refreshed"));
  const more = $("#opps-more");
  if (more) more.onclick = () => { state.oppsRows += 1; renderBoard(); };
  const fewer = $("#opps-fewer");
  if (fewer) fewer.onclick = () => { state.oppsRows = 1; renderBoard(); };
  const below = $("#opps-below");
  if (below) below.onclick = () => { state.oppsBelow = !state.oppsBelow; renderBoard(); };
  $$("[data-apply-url]").forEach((b) => {
    b.onclick = () => copy(`/apply ${b.dataset.applyUrl}`, "Copied /apply command");
  });
  $$("[data-skip-key]").forEach((b) => {
    b.onclick = async () => {
      const o = opps.opportunities.find((x) => x.key === b.dataset.skipKey);
      const name = o ? `${o.company || "Unknown employer"}: ${o.title}` : b.dataset.skipKey;
      if (!confirm(`Skip ${name}? This marks it skipped in seen_jobs.json, and /rank will not list it again.`)) return;
      b.disabled = true;
      try {
        await api(`/api/opportunities/${encodeURIComponent(b.dataset.skipKey)}/skip`, {});
        await renderBoard();
        toast(`Skipped ${o ? o.company || o.title : "job"}`);
      } catch (err) {
        b.disabled = false;
        toast(`Not skipped: ${err.message}`);
      }
    };
  });
}

// Ranked by /rank, not yet in the tracker: what to draft next. Good Fit (60+) by default,
// one row of the best up front so the board stays in view.
const OPP_MIN = 60;

function oppsSection(data) {
  if (!data || !data.state_found) return "";
  // Whole rows only: .opps-row has 5 columns, 3 at <=1100px (stacked below 760px, where 3 is plenty).
  // "Show more" adds one row per click.
  const perRow = window.matchMedia("(max-width: 1100px)").matches ? 3 : 5;
  const all = data.opportunities;
  const strong = all.filter((o) => (o.rank_score ?? 0) >= OPP_MIN);
  const pool = state.oppsBelow ? all : strong;
  const shown = pool.slice(0, perRow * state.oppsRows);
  const belowCount = all.length - strong.length;
  return `<section class="opps" aria-label="To apply">
    <div class="row opps-head">
      <h2>To apply</h2>
      <span class="count">${pool.length}</span>
      <span class="muted small">Ranked by <code>/rank</code>, not drafted yet · triage scores from the posting text only</span>
      <span class="spacer"></span>
      ${belowCount ? `<button class="btn small ghost" id="opps-below">${state.oppsBelow ? `Only ${OPP_MIN}+` : `Include ${belowCount} below ${OPP_MIN}`}</button>` : ""}
      ${state.oppsRows > 1 && pool.length > perRow ? `<button class="btn small ghost" id="opps-fewer">Show fewer</button>` : ""}
      ${shown.length < pool.length ? `<button class="btn small" id="opps-more">Show more (${pool.length - shown.length})</button>` : ""}
    </div>
    ${shown.length ? `<div class="opps-row">${shown.map(oppCard).join("")}</div>`
      : `<div class="col-empty">No ranked jobs at ${OPP_MIN}+ waiting. Run <code>/scrape</code> and <code>/rank</code> for fresh ones.</div>`}
  </section>`;
}

function oppCard(o) {
  const url = safeUrl(o.url);
  const flags = [];
  if (o.location_verdict === "FLAG") flags.push(`<span class="chip warn" title="Commute or travel needs a check">⚠ Location</span>`);
  if (o.language_gate === "FLAG") flags.push(`<span class="chip warn" title="${esc(o.language_note || "")}">⚠ Language</span>`);
  if (o.guard && o.guard !== "clean" && !/^posting_guard: clean/.test(o.guard)) {
    flags.push(`<span class="chip warn" title="${esc(o.guard)}">⚠ Read carefully</span>`);
  }
  const list = (items) => items.map((s) => `<li>${esc(s)}</li>`).join("");
  return `<div class="card opp-card">
    <div class="company">${esc(o.company || "Unknown employer")}</div>
    <div class="role">${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(o.title)}</a>` : esc(o.title)}</div>
    <div class="meta">
      ${scoreChip(o)}
      ${deadlineChip(o)}
      ${flags.join("")}
    </div>
    ${o.location ? `<div class="where muted small">${esc(o.location)}</div>` : ""}
    ${o.strengths.length || o.gaps.length ? `<details class="why">
      <summary>Why it ranked here</summary>
      ${o.strengths.length ? `<div class="why-label">Strengths</div><ul>${list(o.strengths)}</ul>` : ""}
      ${o.gaps.length ? `<div class="why-label">Gaps</div><ul>${list(o.gaps)}</ul>` : ""}
    </details>` : ""}
    <div class="foot">
      <span>${esc((o.portal || "").replace(/-search$/, ""))}${o.rank_date ? ` · ranked ${fmtDate(o.rank_date)}` : ""}</span>
      <span class="actions">
        <button class="btn small ghost" data-skip-key="${esc(o.key)}" title="Mark it skipped in seen_jobs.json, so it leaves this row for good">Skip</button>
        ${url ? `<button class="btn small" data-apply-url="${esc(url)}" title="Copy an /apply command for this posting">Copy /apply</button>` : ""}
      </span>
    </div>
  </div>`;
}

function scoreChip(o) {
  const s = o.rank_score;
  if (s === null || s === undefined) return "";
  const cls = s >= 75 ? "ok" : s >= 60 ? "accent" : "warn";
  return `<span class="chip ${cls} fit" title="${esc(o.rank_verdict || "")}">Score ${s}</span>`;
}

function appCard(a) {
  const q = a.question_count;
  const pct = q ? Math.round((a.practice.practiced / q) * 100) : 0;
  const docs = [a.docs.cv.pdf ? "CV" : null, a.docs.cover_letter.pdf ? "Letter" : null].filter(Boolean);
  if (a.docs.multilingual) docs.push([...new Set(a.docs.variants.map((v) => v.lang.toUpperCase()))].join("+"));
  return `<a class="card app-card" href="#/app/${encodeURIComponent(a.slug)}">
    <div class="company">${esc(a.company)}</div>
    <div class="role">${esc(a.role)}</div>
    <div class="meta">
      ${fitChip(a.fit)}
      ${a.final ? statusChip(a.status) : deadlineChip(a)}
      ${a.status === "drafted" ? (a.reviewed ? `<span class="chip ok">✓ Reviewed</span>` : `<span class="chip">Review pending</span>`) : ""}
      ${a.comments ? `<span class="chip info" title="Comments on the documents">💬 ${a.comments}</span>` : ""}
    </div>
    ${q ? `<div class="progress" title="${a.practice.practiced} of ${q} questions practised"><span style="width:${pct}%"></span></div>` : ""}
    <div class="foot"><span>${docs.length ? docs.join(" · ") : "No documents"}</span>
      <span>${q ? `${a.practice.practiced}/${q} practised` : "No question bank"}</span></div>
  </a>`;
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

const TABS = [
  ["overview", "Overview"],
  ["documents", "Review documents"],
  ["prep", "Interview prep"],
  ["practice", "Practice"],
  ["history", "Practice log"],
];

async function renderDetail(slug, tab) {
  if (!state.detail || state.detail.slug !== slug || tab === "overview") {
    state.detail = await api(`/api/applications/${encodeURIComponent(slug)}`);
  }
  // A detail link opened directly never went through the board, which loads the status list.
  if (!state.statuses.length) await loadApps();
  await loadGuide();
  if (!state.claude) await loadClaude();
  const a = state.detail;
  state.detailTab = TABS.some(([k]) => k === tab) ? tab : "overview";
  view.classList.toggle("wide", state.detailTab === "documents");
  const src = safeUrl(a.source);
  view.innerHTML = `
    <div class="crumbs"><a href="#/">Applications</a> / ${esc(a.company)}</div>
    <div class="detail-head">
      <div class="titles">
        <h1>${esc(a.company)}</h1>
        <div class="role">${esc(a.role)}</div>
        <div class="row" style="margin-top:9px">${fitChip(a.fit)} ${a.final ? "" : deadlineChip(a)}
          ${src ? `<a class="small" href="${esc(src)}" target="_blank" rel="noopener noreferrer">Original posting ↗</a>` : ""}</div>
      </div>
      <label class="row small muted">Status
        <select class="status-select" id="status">
          ${state.statuses.map((s) => `<option value="${s}" ${s === a.status ? "selected" : ""}>${STATUS_LABEL[s] || s}</option>`).join("")}
        </select>
      </label>
    </div>
    <div class="tabs" role="tablist">
      ${TABS.map(([k, label]) => `<button role="tab" data-tab="${k}" class="${k === state.detailTab ? "active" : ""}">${label}${
        k === "prep" && a.bank ? ` <span class="faint">${a.bank.questions.length}</span>` : ""}${
        k === "history" && a.log.length ? ` <span class="faint">${a.log.length}</span>` : ""}</button>`).join("")}
    </div>
    <div id="tab-body"></div>`;

  $$(".tabs button").forEach((b) => {
    b.onclick = () => { location.hash = `#/app/${encodeURIComponent(slug)}/${b.dataset.tab}`; };
  });
  $("#status").onchange = async (e) => {
    const value = e.target.value;
    const prev = a.status;
    if (!confirm(`Set ${a.company} to "${STATUS_LABEL[value]}"? This writes job_search_tracker.csv.`)) {
      e.target.value = prev;
      return;
    }
    try {
      const res = await api(`/api/applications/${encodeURIComponent(slug)}/status`, { status: value });
      a.status = res.status;
      toast(`Status set to ${STATUS_LABEL[res.status]}`);
      if (state.detailTab === "overview") renderOverview();
    } catch (err) {
      e.target.value = prev;
      toast(`Not saved: ${err.message}`);
    }
  };

  ({ overview: renderOverview, documents: renderDocuments, prep: renderPrep, practice: renderPractice, history: renderHistory })[state.detailTab]();
}

function nextStepText(a) {
  const prep = a.bank ? "Practise the question bank" : "Run <code>/interview " + esc(a.company.toLowerCase()) + "</code> in Claude Code for a prep pack";
  switch (a.status) {
    case "drafted":
      return a.review && a.review.updated
        ? "Documents reviewed. Submit the application, then set the status to <b>Applied</b>."
        : "Review the CV and cover letter (Review documents tab), then submit and set the status to <b>Applied</b>.";
    case "applied": return `Waiting on the employer. ${prep} so you are ready when they call.`;
    case "interview": return `${prep}. After each round, run <code>/outcome ${esc(a.company.toLowerCase())}</code> to log feedback.`;
    case "offer": return "Compare the offer against your floor (~€5k gross/month all-in) and start date (early March 2027).";
    default: return "Closed. Run <code>/outcome</code> if the result and lessons are not recorded yet.";
  }
}

function renderOverview() {
  const a = state.detail;
  const body = $("#tab-body");
  body.innerHTML = `
    <div class="grid2">
      <div class="stack">
        <div class="next-step">${nextStepText(a)}</div>
        <div class="card pad">
          <h2 style="margin-bottom:12px">Details</h2>
          <dl class="facts">
            <dt>Status</dt><dd>${statusChip(a.status)}</dd>
            <dt>Sector</dt><dd>${esc(a.sector) || "–"}</dd>
            ${a.role_type ? `<dt>Role type</dt><dd>${esc(a.role_type)}</dd>` : ""}
            <dt>Channel</dt><dd>${esc(a.channel) || "–"}</dd>
            <dt>Contact</dt><dd>${esc(a.contact_person) || "–"}</dd>
            <dt>Drafted</dt><dd>${fmtDate(a.date)}</dd>
            <dt>Deadline</dt><dd>${a.deadline ? `${fmtDate(a.deadline)} ${deadlineChip(a)}` : "Not stated"}</dd>
            <dt>Fit rating</dt><dd>${a.fit ?? "–"}${a.fit !== null ? " / 100" : ""}</dd>
          </dl>
        </div>
        <div class="card pad">
          <h2 style="margin-bottom:8px">Notes</h2>
          <p class="muted">${esc(a.notes) || "None"}</p>
        </div>
      </div>
      <div class="stack">
        <div class="card pad">
          <h2 style="margin-bottom:10px">Documents</h2>
          ${docLinks(a)}
          <div class="row" style="margin-top:12px">
            <a class="btn primary" href="#/app/${encodeURIComponent(a.slug)}/documents">Review documents</a>
            <a class="btn" id="compare" href="#/app/${encodeURIComponent(a.slug)}/documents">Compare with posting</a>
            <a class="btn" href="#/app/${encodeURIComponent(a.slug)}/practice">Practise interview</a>
            ${a.docs.variants.some((v) => v.pdf || v.docx)
              ? `<a class="btn" href="/api/applications/${encodeURIComponent(a.slug)}/package" download
                   title="One zip with the final CV and cover letter PDFs (and Word files), every language version, named for uploading">⬇ Download ${a.docs.variants.some((v) => v.docx) ? "PDFs + Word" : "PDFs"}</a>`
              : ""}
          </div>
        </div>
        <div class="card pad">
          <h2 style="margin-bottom:8px">Outcome</h2>
          ${a.outcome ? `<div class="md">${md(a.outcome)}</div>` : `<p class="muted">No <code>outcome.md</code> yet. Run <code>/outcome</code> after hearing back.</p>`}
          ${a.prep_packs.length ? `<h3 style="margin:12px 0 6px">Prep packs</h3><ul>${a.prep_packs.map((p) =>
            `<li><a href="${fileUrl(p.path)}" target="_blank">${esc(p.name)}</a></li>`).join("")}</ul>` : ""}
        </div>
      </div>
    </div>`;
  $("#compare").onclick = () => { state.docSplit = true; state.docPanes = ["posting", "cv"]; saveDocPrefs(); };
}

function docLinks(a) {
  const line = (label, files) => `<div class="row" style="padding:5px 0">
      <span style="min-width:96px;font-weight:600">${label}</span>
      ${files.pdf ? `<a class="btn small" href="${fileUrl(files.pdf)}" target="_blank">PDF ↗</a>` : `<span class="chip warn">No PDF</span>`}
      ${files.tex ? `<a class="btn small ghost" href="${fileUrl(files.tex)}" target="_blank">LaTeX</a>` : ""}
      ${files.docx ? `<a class="btn small ghost" href="${fileUrl(files.docx)}" download>Word</a>` : ""}
    </div>`;
  const vs = a.docs.variants;
  if (!vs.length) return line("CV", a.docs.cv) + line("Cover letter", a.docs.cover_letter);
  return vs.map((v) => line(esc(v.label), v)).join("");
}

// ---------------------------------------------------------------------------
// Documents review
// ---------------------------------------------------------------------------

// Every version of the CV and letter (one per language), then the posting.
function docTabs(a) {
  return [...a.docs.variants.map((v) => [v.id, v.label]), ["posting", "Job posting"]];
}

function variantOf(id, a = state.detail) {
  return a?.docs.variants.find((v) => v.id === id) || null;
}

function docLabel(id, a = state.detail) {
  return id === "posting" ? "Posting" : variantOf(id, a)?.short || DOC_LABEL[id] || id;
}

// A saved choice can name a version this application doesn't have: fall back to its first document.
function usableKey(key, a = state.detail) {
  const id = String(key || "").split(":")[0];
  return id === "posting" || variantOf(id, a) ? key : a.docs.variants[0]?.id || "posting";
}

function saveDocPrefs() {
  try {
    localStorage.setItem("jobui-docs", JSON.stringify({ split: state.docSplit, panes: state.docPanes, tab: state.docTab }));
  } catch { /* storage blocked */ }
}

function renderDocuments() {
  const a = state.detail;
  const review = a.review || {};
  const checks = review.checklist || {};
  const canRun = state.claude?.available;
  const body = $("#tab-body");
  body.innerHTML = `
    <div class="docs-toolbar" id="docs-toolbar"></div>
    <div class="docs-layout" id="docs-layout">
      <div class="docs-viewers" id="docs-viewers"></div>
      <aside class="card pad side-panel stack">
        <div class="row"><h2>Review</h2><span class="spacer"></span>
          ${review.updated ? `<span class="chip ok" title="${esc(review.updated)}">Saved ${fmtDateTime(review.updated)}</span>` : `<span class="chip">Not reviewed</span>`}</div>
        <div>
          <div class="row" style="margin-bottom:4px"><h3>Comments</h3><span class="spacer"></span>
            <div class="seg small" id="comment-filter" role="group" aria-label="Show comments"></div></div>
          <div id="comment-tools"></div>
          <div class="comment-list" id="comment-list"></div>
        </div>
        ${a.docs.variants.map((v) => {
          const items = reviewChecks(v, a);
          const done = items.filter((c) => checks[`${v.id}:${c}`]).length;
          // Main-language versions open; other languages fold away, their state shown in the summary.
          const open = !a.docs.multilingual || v.id === v.kind || review[v.id];
          return `
          <details class="review-doc" ${open ? "open" : ""}>
            <summary><h3>${esc(v.label)}</h3><span class="small muted">${done}/${items.length} checked${review[v.id] ? " · notes" : ""}</span></summary>
            <div class="checklist">${items.map((c) => {
              const id = `${v.id}:${c}`;
              return `<label><input type="checkbox" data-check="${esc(id)}" ${checks[id] ? "checked" : ""}> <span>${esc(c)}</span></label>`;
            }).join("")}</div>
            <textarea data-notes="${esc(v.id)}" placeholder="Changes you want in the ${esc(v.label.replace("Cover letter", "letter"))}…" style="min-height:80px;margin-top:6px">${esc(review[v.id] || "")}</textarea>
          </details>`;
        }).join("")}
        ${a.docs.multilingual ? `<p class="small muted">Content changes in a comment or note carry over to the other language versions; wording stays in the version you wrote it on. Tick "This version only" on a comment to keep it there.</p>` : ""}
        <div class="row">
          <button class="btn primary" id="save-review">Save review</button>
          ${canRun
            ? `<button class="btn" id="apply-claude" title="Save, then let Claude Code apply the comments and notes, recompile and verify">Apply with Claude</button>
               <button class="btn small ghost" id="copy-review" title="Copy the request instead, to paste into a Claude Code session">Copy prompt</button>`
            : `<button class="btn" id="copy-review" title="Copy a request for Claude Code">Send to Claude…</button>`}
        </div>
        <div id="claude-job"></div>
        <p class="small faint hint">Saved to <code>documents/applications/${esc(a.slug)}/review_notes.json</code> (comments save as you add them). ${canRun
          ? `"Apply with Claude" saves, then runs Claude Code on your subscription: it edits <code>cv/</code> and <code>cover_letters/</code>, recompiles both PDFs and runs the checklist, and asks here before anything else (a web lookup, another file or command). Unanswered requests are denied after 5 minutes.`
          : `"Send to Claude" copies a prompt you can paste into Claude Code to apply the comments and notes and recompile. Install Claude Code to run it from here.`}</p>
      </aside>
    </div>`;

  const collect = () => ({
    notes: Object.fromEntries($$("[data-notes]", body).map((t) => [t.dataset.notes, t.value])),
    checklist: Object.fromEntries($$("[data-check]", body).map((c) => [c.dataset.check, c.checked])),
  });
  $("#save-review").onclick = async () => {
    try {
      a.review = await api(`/api/applications/${encodeURIComponent(a.slug)}/review`, collect());
      toast("Review saved");
      renderDocuments();
    } catch (err) { toast(`Not saved: ${err.message}`); }
  };
  // Saves, then copies the server-built request: the same one Apply with Claude sends,
  // without the headless-run limits.
  $("#copy-review").onclick = async () => {
    try {
      a.review = await api(`/api/applications/${encodeURIComponent(a.slug)}/review`, collect());
      const { prompt } = await api(`/api/applications/${encodeURIComponent(a.slug)}/claude-prompt`);
      copy(prompt, "Saved, and the prompt is copied: paste it into Claude Code");
    } catch (err) { toast(`Not copied: ${err.message}`); }
  };
  const applyBtn = $("#apply-claude");
  if (applyBtn) {
    applyBtn.onclick = async () => {
      if (!confirm("Claude Code will edit the CV and letter sources, recompile both PDFs and run the checklist. "
        + "It takes a few minutes and counts toward your Claude usage. Start?")) return;
      try {
        a.review = await api(`/api/applications/${encodeURIComponent(a.slug)}/review`, collect());
        const started = await startClaude(a.slug, "apply", {});
        state.dismissedJobs.delete(started.id);
        followApply(a.slug, started.id);
      } catch (err) { toast(`Claude: ${err.message}`); }
    };
    // Reattach to a run that is going (or just ended) for this application, e.g. after a reload.
    loadClaude().then((c) => {
      const last = (c.jobs || []).find((j) => j.kind === "apply" && j.slug === a.slug);
      if (last && !state.dismissedJobs.has(last.id) && state.detail === a) followApply(a.slug, last.id);
    });
  }
  $("#comment-list").onclick = onCommentListClick;
  renderApplyJob();
  renderViewers();
  loadDocTexts(a).then(() => { if (state.detail === a) refreshHighlights(); });
}

function followApply(slug, id) {
  if (state.applyJob?.id === id) { renderApplyJob(); return; }
  if (state.applyJob) state.applyJob.handle.stop();
  let sawRunning = false;
  const asked = new Set();
  const handle = followJob(id, async (job) => {
    sawRunning ||= job.status === "running";
    // A new permission request while the panel is out of sight: say where to answer it.
    const fresh = (job.permissions || []).filter((r) => !asked.has(r.id));
    fresh.forEach((r) => asked.add(r.id));
    if (fresh.length && !$("#claude-job")) toast("Claude is asking for permission: open Review documents to answer");
    renderApplyJob();
    // Finished while we watched: reload so the recompiled PDFs and moved comments show.
    if (job.status !== "running" && sawRunning && state.detail?.slug === slug) {
      state.detail = await api(`/api/applications/${encodeURIComponent(slug)}`);
      if (state.detailTab === "documents" && $("#claude-job")) renderDocuments();
    }
  });
  state.applyJob = { id, slug, handle, job: handle.job, drawn: "" };
}

function renderApplyJob() {
  const el = $("#claude-job");
  const s = state.applyJob;
  if (!el) return;
  if (!s || s.slug !== state.detail?.slug || state.dismissedJobs.has(s.id)) { el.innerHTML = ""; return; }
  const job = s.job;
  const running = job.status === "running";
  const applyBtn = $("#apply-claude");
  if (applyBtn) applyBtn.disabled = running;
  const asks = running ? job.permissions || [] : [];
  // Redraw only on news, so the log keeps its scroll position between polls; the clocks tick on their own.
  const key = `${job.status}:${job.events.length}:${asks.map((r) => r.id).join(",")}:${el.childElementCount}`;
  if (key === s.drawn) {
    const clock = $("#apply-clock", el);
    if (clock) clock.textContent = elapsed(job.started);
    $$("[data-expires]", el).forEach((t) => { t.textContent = timeLeft(t.dataset.expires); });
    return;
  }
  el.innerHTML = `<div class="claude-card">
    <div class="row">
      ${running
        ? `<span class="spinner"></span><b class="small">${asks.length ? "Claude is waiting for your permission" : "Claude is applying your notes"}</b><span class="small muted" id="apply-clock">${elapsed(job.started)}</span>`
        : `<span class="chip ${job.status === "done" ? "ok" : "danger"}">Claude: ${esc(JOB_STATUS[job.status] || job.status)}</span>`}
      <span class="spacer"></span>
      <button class="btn small ghost" id="apply-${running ? "cancel" : "dismiss"}">${running ? "Cancel" : "Dismiss"}</button>
    </div>
    ${asks.map((r) => `<div class="perm-ask" data-req="${esc(r.id)}">
      <div class="row"><b class="small">${esc(r.summary)}</b><span class="spacer"></span>
        <span class="small muted" title="Denied automatically when this runs out">⏱ <span data-expires="${esc(r.expires)}">${timeLeft(r.expires)}</span></span></div>
      <code class="perm-detail">${esc(r.detail)}</code>
      ${r.why ? `<div class="small muted">${esc(r.why)}</div>` : ""}
      <div class="row perm-actions">
        <button class="btn small primary" data-decision="once">Allow once</button>
        ${r.scope ? `<button class="btn small" data-decision="run" title="Until this run ends; nothing is saved">Allow ${esc(r.scope)} for this run</button>` : ""}
        <button class="btn small ghost" data-decision="deny">Deny</button>
      </div></div>`).join("")}
    ${rateNote()}
    ${jobLog(job)}
    ${job.result ? `<div class="md small claude-result">${md(job.result)}</div>` : ""}
    ${job.error && job.error !== job.result ? `<p class="small" style="color:var(--danger)">${esc(job.error)}</p>` : ""}
  </div>`;
  s.drawn = `${job.status}:${job.events.length}:${asks.map((r) => r.id).join(",")}:${el.childElementCount}`;
  const log = $(".claude-log", el);
  log.scrollTop = log.scrollHeight;
  $$(".perm-ask", el).forEach((card) => {
    card.querySelectorAll("[data-decision]").forEach((b) => {
      b.onclick = async () => {
        card.querySelectorAll("button").forEach((x) => { x.disabled = true; });
        try {
          await api(`/api/claude/jobs/${encodeURIComponent(s.id)}/permissions/${encodeURIComponent(card.dataset.req)}`, { decision: b.dataset.decision });
        } catch (err) { toast(`Not sent: ${err.message}`); }
        // The card goes once the next poll no longer lists the request.
      };
    });
  });
  const cancel = $("#apply-cancel", el);
  if (cancel) cancel.onclick = () => cancelJob(s.id);
  const dismiss = $("#apply-dismiss", el);
  if (dismiss) dismiss.onclick = () => { state.dismissedJobs.add(s.id); renderApplyJob(); };
}

function timeLeft(iso) {
  const t = new Date(iso);
  return isNaN(t) ? "" : fmtSecs(Math.max(0, Math.round((t - Date.now()) / 1000)));
}

// Rebuilds only the toolbar and viewers, so switching layout keeps unsaved review notes.
function renderViewers() {
  const a = state.detail;
  const split = state.docSplit;
  state.docTab = usableKey(state.docTab);
  state.docPanes = state.docPanes.map((k) => usableKey(k));
  const tabs = docTabs(a);
  // The side-by-side pickers also offer each LaTeX source; single view reaches it from the viewer bar.
  const choices = [...tabs, ...a.docs.variants.filter((v) => v.tex).map((v) => [`${v.id}:tex`, `${v.label} source`])];
  const options = (sel) => choices.map(([k, l]) => `<option value="${k}" ${k === sel ? "selected" : ""}>${esc(l)}</option>`).join("");
  const current = state.docTab.split(":")[0];
  $("#docs-toolbar").innerHTML = `
    ${split
      ? `<span class="small muted">Pick a document for each side</span>
         <button class="btn small" id="swap" title="Swap left and right">⇄ Swap</button>`
      : `<div class="subtabs">${tabs.map(([k, l]) => `<button data-doc="${k}" class="${k === current ? "active" : ""}">${esc(l)}</button>`).join("")}</div>`}
    <span class="spacer"></span>
    <div class="seg" role="group" aria-label="Layout">
      <button data-mode="single" class="${split ? "" : "active"}" aria-pressed="${!split}">Single</button>
      <button data-mode="split" class="${split ? "active" : ""}" aria-pressed="${split}">Side by side</button>
    </div>`;
  $("#docs-layout").classList.toggle("split", split);
  $("#docs-viewers").innerHTML = split
    ? state.docPanes.map((k, i) => `<div class="pane">
        <select class="status-select pane-select" data-pane="${i}" aria-label="${i ? "Right" : "Left"} document">${options(k)}</select>
        <div class="card viewer" data-viewer="${i}"></div></div>`).join("")
    : `<div class="pane"><div class="card viewer" data-viewer="0"></div></div>`;

  $$("#docs-toolbar .subtabs button").forEach((b) => {
    b.onclick = () => {
      state.docTab = b.dataset.doc;
      $$("#docs-toolbar .subtabs button").forEach((x) => x.classList.toggle("active", x === b));
      saveDocPrefs();
      showDoc($('[data-viewer="0"]'), state.docTab);
    };
  });
  $$("[data-pane]").forEach((s) => {
    s.onchange = () => {
      state.docPanes[Number(s.dataset.pane)] = s.value;
      saveDocPrefs();
      showDoc($(`[data-viewer="${s.dataset.pane}"]`), s.value);
    };
  });
  $$("#docs-toolbar .seg button").forEach((b) => {
    b.onclick = () => { state.docSplit = b.dataset.mode === "split"; saveDocPrefs(); renderViewers(); };
  });
  const swap = $("#swap");
  if (swap) swap.onclick = () => { state.docPanes.reverse(); saveDocPrefs(); renderViewers(); };

  if (split) state.docPanes.forEach((k, i) => showDoc($(`[data-viewer="${i}"]`), k));
  else showDoc($('[data-viewer="0"]'), state.docTab);
}

async function showDoc(el, key) {
  const a = state.detail;
  el.dataset.key = key;
  const token = (el._token = {});
  if (el._ro) { el._ro.disconnect(); el._ro = null; }
  const hint = `<span class="small faint">Select text to comment</span>`;
  const [id, mode] = key.split(":");
  const v = variantOf(id, a);
  // Flip this viewer between a document's PDF and its LaTeX source.
  const flip = (to, label) => `<button class="btn small ghost" data-flip="${esc(to)}">${label}</button>`;
  const pdf = (path, label) => {
    if (!path) {
      el.innerHTML = `<div class="empty-state">No compiled ${esc(label)} PDF. Ask Claude Code to compile it.</div>`;
      return null;
    }
    el.innerHTML = `<div class="viewer-bar"><span>${esc(path)}</span><span class="spacer"></span>${hint}
        ${v.tex ? flip(`${id}:tex`, "LaTeX") : ""}<a href="${fileUrl(path)}" target="_blank">Open in new tab ↗</a></div>
      <div class="pdf-scroll" data-comment-root="${esc(id)}"><div class="empty-state small">Rendering…</div></div>`;
    return renderPdf(el, $(".pdf-scroll", el), path, label, token);
  };
  const tex = async (path) => {
    if (!path) return `<div class="empty-state">No LaTeX source found.</div>`;
    const res = await fetch(fileUrl(path));
    return `<div class="viewer-bar"><span>${esc(path)}</span><span class="spacer"></span>${v.pdf ? flip(id, "PDF") : ""}</div>
      <div class="textdoc"><pre>${esc(await res.text())}</pre></div>`;
  };
  // A slow LaTeX fetch must not overwrite a document picked after it started.
  const later = async (html) => { const out = await html; if (el._token === token) el.innerHTML = out; };
  if (id === "posting") {
    el.innerHTML = a.posting
      ? `<div class="viewer-bar"><span>documents/applications/${esc(a.slug)}/job_posting.md</span><span class="spacer"></span>${hint}</div>
         <div class="textdoc md" data-comment-root="posting">${md(a.posting)}</div>`
      : `<div class="empty-state">No archived posting.</div>`;
  } else if (!v) {
    el.innerHTML = `<div class="empty-state">No such document.</div>`;
  } else if (mode === "tex") {
    await later(tex(v.tex));
  } else {
    await pdf(v.pdf, v.label);
    return;
  }
  refreshHighlights();
}

// The LaTeX/PDF switch in a viewer bar: the pane (or single view) remembers the choice.
document.addEventListener("click", (e) => {
  const btn = e.target.closest?.("[data-flip]");
  const el = btn?.closest("[data-viewer]");
  if (!el) return;
  const to = btn.dataset.flip;
  if (state.docSplit) {
    const i = Number(el.dataset.viewer);
    state.docPanes[i] = to;
    const sel = $(`[data-pane="${i}"]`);
    if (sel) sel.value = to;
  } else {
    state.docTab = to;
  }
  saveDocPrefs();
  showDoc(el, to);
});

// ---------------------------------------------------------------------------
// PDF rendering (PDF.js: canvas plus a selectable text layer, so text can be commented)
// ---------------------------------------------------------------------------

let pdfjsPromise = null;

function loadPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = `${PDFJS_BASE}/pdf.min.js`;
      s.integrity = PDFJS_SRI;
      s.crossOrigin = "anonymous";
      s.referrerPolicy = "no-referrer";
      s.onload = () => {
        if (!window.pdfjsLib) { reject(new Error("PDF.js did not load")); return; }
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = `${PDFJS_BASE}/pdf.worker.min.js`;
        resolve(window.pdfjsLib);
      };
      s.onerror = () => { s.remove(); reject(new Error("Could not load the PDF renderer (offline?)")); };
      document.head.appendChild(s);
    }).catch((err) => { pdfjsPromise = null; throw err; });
  }
  return pdfjsPromise;
}

// The text of every document of an application, folded like the highlighting folds it,
// so "Text changed" covers all of them and not only the one on screen. PDFs are read
// off screen with PDF.js; without it (offline) only documents on screen are checked.
async function loadDocTexts(a) {
  if (a._texts) return a._texts;
  const texts = {};
  if (a.posting) {
    const div = document.createElement("div");
    div.innerHTML = md(a.posting);
    texts.posting = matchChars(div.textContent);
  }
  try {
    const lib = await loadPdfJs();
    for (const v of a.docs.variants) {
      if (!v.pdf) continue;
      const doc = await lib.getDocument({ url: fileUrl(v.pdf) }).promise;
      let text = "";
      for (let p = 1; p <= doc.numPages; p++) {
        text += (await (await doc.getPage(p)).getTextContent()).items.map((it) => it.str).join("");
      }
      texts[v.id] = matchChars(text);
      doc.destroy();
    }
  } catch { /* PDF.js unavailable: on-screen documents are still checked */ }
  a._texts = texts;
  return texts;
}

async function renderPdf(el, scroller, path, label, token) {
  let lib, doc;
  try {
    lib = await loadPdfJs();
    doc = await lib.getDocument({ url: fileUrl(path) }).promise;
  } catch (err) {
    if (el._token !== token) return;
    // The browser's own viewer still shows the document, just without comments.
    scroller.outerHTML = `<div class="warn-bar small">${esc(err.message)}. Showing the browser's viewer; commenting is off.</div>
      <iframe src="${fileUrl(path)}#navpanes=0&view=FitH" title="${esc(label)}"></iframe>`;
    return;
  }
  if (el._token !== token) { doc.destroy(); return; }

  const draw = async () => {
    const width = scroller.clientWidth - 24;
    if (width < 80) return;
    scroller._width = scroller.clientWidth;
    const keepTop = scroller.scrollHeight ? scroller.scrollTop / scroller.scrollHeight : 0;
    const ratio = window.devicePixelRatio || 1;
    const pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      if (el._token !== token) return;
      const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
      const wrap = document.createElement("div");
      wrap.className = "pdf-page";
      wrap.dataset.page = n;
      wrap.style.width = `${Math.floor(viewport.width)}px`;
      wrap.style.height = `${Math.floor(viewport.height)}px`;
      wrap.style.setProperty("--scale-factor", viewport.scale);
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      canvas.style.width = wrap.style.width;
      canvas.style.height = wrap.style.height;
      const text = document.createElement("div");
      text.className = "textLayer";
      wrap.append(canvas, text);
      pages.push({ page, viewport, canvas, text });
    }
    scroller.replaceChildren(...pages.map((p) => p.canvas.parentElement));
    scroller.scrollTop = keepTop * scroller.scrollHeight;
    // The text layer does not wait for the canvas: canvas painting is paced by
    // requestAnimationFrame, which stalls in background tabs, and comments only need the text.
    pages.forEach(({ page, viewport, canvas }) => {
      page.render({
        canvasContext: canvas.getContext("2d"), viewport,
        transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null,
      }).promise.catch(() => { /* superseded by a re-fit */ });
    });
    await Promise.all(pages.map(async ({ page, viewport, text }) => {
      await lib.renderTextLayer({ textContentSource: page.streamTextContent(), container: text, viewport, textDivs: [] }).promise;
      // PDF.js's trick against selections jumping to the end of the layer while dragging.
      const end = document.createElement("div");
      end.className = "endOfContent";
      text.append(end);
    }));
    if (el._token === token) refreshHighlights();
  };

  await draw();
  // Re-fit when the pane width changes (window resize, layout switch).
  let timer;
  el._ro = new ResizeObserver(() => {
    if (!scroller.isConnected) { el._ro?.disconnect(); return; }
    if (Math.abs(scroller.clientWidth - scroller._width) < 24) return;
    clearTimeout(timer);
    timer = setTimeout(draw, 200);
  });
  el._ro.observe(scroller);
}

// ---------------------------------------------------------------------------
// Comments: select text in the CV, letter or posting, attach a note
// ---------------------------------------------------------------------------

const DOC_LABEL = { cv: "CV", cover_letter: "Letter", posting: "Posting" };
// Comments sort by document (each version in turn, the posting last), then page.
function docOrder(id) {
  const ids = [...(state.detail?.docs.variants || []).map((v) => v.id), "posting"];
  const i = ids.indexOf(id);
  return i < 0 ? ids.length : i;
}

// "This version only" applies where a document has another language version to carry over to.
function canCarry(doc) {
  const v = variantOf(doc);
  return !!v && state.detail.docs.variants.some((x) => x.kind === v.kind && x.id !== v.id);
}

function onlyThisBox(checked) {
  return `<label class="small only-this" title="Don't carry this change over to the other language versions">
    <input type="checkbox" data-only-this ${checked ? "checked" : ""}> This version only</label>`;
}
const canHighlight = typeof Highlight !== "undefined" && !!(window.CSS && CSS.highlights);
const commentRanges = new Map();

function matchChars(text) {
  // Compare without whitespace or soft hyphens, after NFKC (folds LaTeX ligatures like "ﬁ"):
  // a selection's toString() and the text layer disagree on spacing, never on characters.
  return [...text.normalize("NFKC")].filter((ch) => !/\s/.test(ch) && ch !== "­").join("");
}

function textIndex(root) {
  const pdfRoot = root.classList.contains("pdf-scroll");
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (pdfRoot && !n.parentElement.closest(".textLayer") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const parts = [];
  const pos = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n.data;
    for (let i = 0; i < t.length; i++) {
      const folded = matchChars(t[i]);
      for (let k = 0; k < folded.length; k++) pos.push([n, i]);
      parts.push(folded);
    }
  }
  return { key: parts.join(""), pos };
}

const pageOf = (node) => Number(node.parentElement?.closest(".pdf-page")?.dataset.page) || null;

// Where a quote occurs more than once, the comment's stored surroundings pick the
// occurrence: the most matching characters just before and after, then its page.
function findRange(index, quote, c = {}) {
  const q = matchChars(quote);
  if (!q) return null;
  const hits = [];
  for (let at = index.key.indexOf(q); at >= 0; at = index.key.indexOf(q, at + 1)) hits.push(at);
  if (!hits.length) return null;
  let i = hits[0];
  if (hits.length > 1) {
    const pre = matchChars(c.prefix || "");
    const suf = matchChars(c.suffix || "");
    let best = -1;
    for (const at of hits) {
      const before = index.key.slice(Math.max(0, at - pre.length), at);
      const after = index.key.slice(at + q.length, at + q.length + suf.length);
      let score = 0;
      while (score < before.length && before[before.length - 1 - score] === pre[pre.length - 1 - score]) score++;
      for (let k = 0; k < after.length && after[k] === suf[k]; k++) score++;
      if (c.page && pageOf(index.pos[at][0]) === c.page) score += 0.5;
      if (score > best) { best = score; i = at; }
    }
  }
  const [sn, so] = index.pos[i];
  const [en, eo] = index.pos[i + q.length - 1];
  const r = document.createRange();
  r.setStart(sn, so);
  r.setEnd(en, eo + 1);
  return r;
}

function refreshHighlights() {
  const comments = state.detail?.review?.comments || [];
  commentRanges.clear();
  const found = new Set();
  const shown = new Set();
  const normal = [];
  const active = [];
  const done = [];
  for (const root of $$("[data-comment-root]")) {
    if (root.classList.contains("pdf-scroll") && !root.querySelector(".textLayer span")) continue;
    const doc = root.dataset.commentRoot;
    shown.add(doc);
    const index = textIndex(root);
    for (const c of comments) {
      if (c.doc !== doc) continue;
      const r = findRange(index, c.quote, c);
      if (!r) continue;
      found.add(c.id);
      // Resolved comments stay unmarked (and unclickable) in the Open view, and faint in the others.
      if (c.resolved_at && state.commentFilter === "open" && c.id !== state.activeComment) continue;
      if (!commentRanges.has(c.id)) commentRanges.set(c.id, r);
      if (c.id === state.activeComment) active.push(r);
      else (c.resolved_at ? done : normal).push(r);
    }
  }
  if (canHighlight) {
    CSS.highlights.set("review-comment", new Highlight(...normal));
    CSS.highlights.set("review-comment-resolved", new Highlight(...done));
    CSS.highlights.set("review-comment-active", new Highlight(...active));
  }
  // On screen: the quote wasn't found in the rendered text. Elsewhere: not in that document's text.
  const texts = state.detail?._texts || {};
  state.orphans = new Set(comments.filter((c) => (shown.has(c.doc)
    ? !found.has(c.id)
    : c.doc in texts && !texts[c.doc].includes(matchChars(c.quote)))).map((c) => c.id));
  renderCommentList();
  if (state.pendingScroll && commentRanges.has(state.pendingScroll)) {
    scrollToComment(state.pendingScroll);
    state.pendingScroll = null;
  }
}

function clearHighlights() {
  if (canHighlight) CSS.highlights.clear();
  commentRanges.clear();
}

function scrollToComment(id) {
  const r = commentRanges.get(id);
  const target = r && (r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement);
  target?.scrollIntoView({ block: "center", behavior: "smooth" });
}

function setActiveComment(id, { reveal = false } = {}) {
  state.activeComment = id;
  refreshHighlights();
  if (reveal) $(`[data-cid="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function showComment(id) {
  const c = (state.detail.review?.comments || []).find((x) => x.id === id);
  if (!c) return;
  state.activeComment = id;
  if ($(`[data-comment-root="${c.doc}"]`)) {
    refreshHighlights();
    scrollToComment(id);
    return;
  }
  // Not on screen: open it, then scroll once it has rendered.
  state.pendingScroll = id;
  if (state.docSplit) state.docPanes[state.docPanes[0] === "posting" ? 1 : 0] = c.doc;
  else state.docTab = c.doc;
  saveDocPrefs();
  renderViewers();
}

async function saveComments(body) {
  const a = state.detail;
  const res = await api(`/api/applications/${encodeURIComponent(a.slug)}/comments`, body);
  a.review = { ...(a.review || {}), comments: res.comments };
  refreshHighlights();
  return res.comments;
}

const COMMENT_FILTERS = [["open", "Open"], ["resolved", "Resolved"], ["all", "All"]];

function renderCommentList() {
  const box = $("#comment-list");
  if (!box) return;
  const all = [...(state.detail.review?.comments || [])].sort((x, y) =>
    docOrder(x.doc) - docOrder(y.doc) || (x.page || 0) - (y.page || 0) || x.ts.localeCompare(y.ts));
  const open = all.filter((c) => !c.resolved_at);
  const counts = { open: open.length, resolved: all.length - open.length, all: all.length };
  const f = state.commentFilter;
  $("#comment-filter").innerHTML = COMMENT_FILTERS.map(([k, l]) =>
    `<button data-filter="${k}" class="${k === f ? "active" : ""}" aria-pressed="${k === f}">${l} ${counts[k]}</button>`).join("");
  $$("#comment-filter [data-filter]").forEach((b) => {
    b.onclick = () => { state.commentFilter = b.dataset.filter; refreshHighlights(); };
  });
  // Open comments whose quote is gone after a recompile were most likely dealt with.
  const changed = open.filter((c) => state.orphans?.has(c.id));
  $("#comment-tools").innerHTML = f !== "resolved" && changed.length
    ? `<div class="row small changed-bar"><span>${changed.length} open comment${changed.length === 1 ? "" : "s"} with changed text</span><span class="spacer"></span>
        <button class="btn small" id="resolve-changed">✓ Resolve ${changed.length === 1 ? "it" : `all ${changed.length}`}</button></div>`
    : "";
  if ($("#resolve-changed")) {
    $("#resolve-changed").onclick = async () => {
      try { await saveComments({ action: "resolve", ids: changed.map((c) => c.id) }); toast(`Resolved ${changed.length}`); } catch (err) { toast(`Not saved: ${err.message}`); }
    };
  }
  const shown = all.filter((c) => f === "all" || (f === "open") === !c.resolved_at);
  if (!shown.length) {
    box.innerHTML = `<p class="small muted">${!all.length
      ? "Select text in the CV, cover letter or posting and click <b>Comment</b>."
      : f === "open" ? `No open comments. ${counts.resolved} resolved under <b>Resolved</b>.` : "Nothing resolved yet."}</p>`;
    return;
  }
  box.innerHTML = shown.map((c) => {
    const done = !!c.resolved_at;
    const by = c.resolved_by === "claude" ? "Applied by Claude" : "Resolved";
    return `
    <div class="comment ${done ? "resolved" : ""} ${c.id === state.activeComment ? "active" : ""}" data-cid="${esc(c.id)}">
      <div class="row small" style="gap:6px">
        <span class="chip ${c.doc === "posting" ? "info" : "accent"}">${esc(docLabel(c.doc))}${c.page ? ` · p.${c.page}` : ""}</span>
        ${c.only_this && canCarry(c.doc) ? `<span class="chip" title="Not carried over to the other language versions">This version only</span>` : ""}
        ${done ? `<span class="chip ok" title="${esc(c.resolved_at)}">${by} · ${fmtDateTime(c.resolved_at)}</span>` : ""}
        ${!done && state.orphans?.has(c.id) ? `<span class="chip warn" title="The quoted text is not in the current version of the document">Text changed</span>` : ""}
        <span class="spacer"></span>
        <button class="btn small ghost" data-act="show">Show</button>
        ${done
          ? `<button class="btn small ghost" data-act="reopen" title="Back to the open comments">Reopen</button>`
          : `<button class="btn small ghost" data-act="edit">Edit</button>
             <button class="btn small ghost" data-act="resolve" title="Mark as dealt with">✓</button>`}
        <button class="btn small ghost" data-act="delete" aria-label="Delete comment">✕</button>
      </div>
      <blockquote class="quote">${esc(c.quote)}</blockquote>
      <div class="note pre">${esc(c.note)}</div>
    </div>`;
  }).join("");
}

async function onCommentListClick(e) {
  const btn = e.target.closest("[data-act]");
  const item = e.target.closest("[data-cid]");
  if (!item) return;
  const id = item.dataset.cid;
  if (!btn) { setActiveComment(id); return; }
  const c = (state.detail.review?.comments || []).find((x) => x.id === id);
  if (btn.dataset.act === "show") showComment(id);
  if (btn.dataset.act === "resolve" || btn.dataset.act === "reopen") {
    try {
      await saveComments({ action: btn.dataset.act, id });
      toast(btn.dataset.act === "resolve" ? "Resolved" : "Reopened");
    } catch (err) { toast(`Not saved: ${err.message}`); }
  }
  if (btn.dataset.act === "delete") {
    if (!confirm("Delete this comment?")) return;
    try { await saveComments({ action: "delete", id }); toast("Comment deleted"); } catch (err) { toast(`Not deleted: ${err.message}`); }
  }
  if (btn.dataset.act === "edit" && c) {
    const note = $(".note", item);
    note.outerHTML = `<div class="edit-note"><textarea style="min-height:70px">${esc(c.note)}</textarea>
      <div class="row" style="margin-top:6px">${canCarry(c.doc) ? onlyThisBox(c.only_this) : ""}<span class="spacer"></span>
        <button class="btn small primary" data-save>Save</button><button class="btn small ghost" data-cancel>Cancel</button></div></div>`;
    const box = $(".edit-note", item);
    const area = $("textarea", box);
    const only = $("[data-only-this]", box);
    area.focus();
    box.onclick = (ev) => ev.stopPropagation();
    $("[data-cancel]", box).onclick = (ev) => { ev.stopPropagation(); renderCommentList(); };
    $("[data-save]", box).onclick = async (ev) => {
      ev.stopPropagation();
      const edit = { action: "edit", id, note: area.value, ...(only ? { only_this: only.checked } : {}) };
      try { await saveComments(edit); toast("Comment updated"); } catch (err) { toast(`Not saved: ${err.message}`); }
    };
  }
}

// The floating "Comment" button and note form that follow a text selection.
const pop = document.createElement("div");
pop.className = "card comment-pop";
pop.hidden = true;
document.body.append(pop);
let pendingComment = null;

function hidePop() {
  pop.hidden = true;
  pop.dataset.mode = "";
}

function placePop(rect, height) {
  const w = pop.offsetWidth || 120;
  const below = rect.bottom + 8 + height < innerHeight;
  pop.style.top = `${Math.max(8, below ? rect.bottom + 8 : rect.top - height - 8)}px`;
  pop.style.left = `${Math.min(Math.max(8, rect.right - w / 2), innerWidth - w - 8)}px`;
}

// About 40 characters on each side of a selection, stored with the comment so a phrase
// that occurs more than once can be told apart (in the highlights and for Claude).
function contextOf(root, range, n = 40) {
  const side = (from, to) => {
    const r = document.createRange();
    r.setStart(...from);
    r.setEnd(...to);
    return r.toString().replace(/\s+/g, " ");
  };
  try {
    const before = side([root, 0], [range.startContainer, range.startOffset]);
    const after = side([range.endContainer, range.endOffset], [root, root.childNodes.length]);
    return { prefix: before.slice(-n).trimStart(), suffix: after.slice(0, n).trimEnd() };
  } catch {
    return {};
  }
}

function checkSelection() {
  if (pop.dataset.mode === "form") return;
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed) { hidePop(); return; }
  const range = sel.getRangeAt(0);
  const host = range.commonAncestorContainer;
  const root = (host.nodeType === 1 ? host : host.parentElement)?.closest("[data-comment-root]");
  const quote = sel.toString().replace(/\s+/g, " ").trim();
  if (!root || quote.length < 2) { hidePop(); return; }
  const start = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  pendingComment = { doc: root.dataset.commentRoot, page: Number(start.closest(".pdf-page")?.dataset.page) || null, quote, ...contextOf(root, range) };
  pop.dataset.mode = "button";
  pop.innerHTML = `<button class="btn small primary" data-pop-add>💬 Comment</button>`;
  pop.hidden = false;
  placePop(range.getBoundingClientRect(), 34);
}

function openCommentForm() {
  const p = pendingComment;
  const rect = pop.getBoundingClientRect();
  pop.dataset.mode = "form";
  pop.innerHTML = `
    <div class="small muted" style="margin-bottom:4px">${esc(docLabel(p.doc))}${p.page ? ` · p.${p.page}` : ""}</div>
    <blockquote class="quote">${esc(p.quote)}</blockquote>
    <textarea placeholder="What should change here?" style="min-height:80px"></textarea>
    ${canCarry(p.doc) ? `<div style="margin-top:6px">${onlyThisBox(false)}</div>` : ""}
    <div class="row" style="margin-top:8px"><span class="small faint">Ctrl+Enter to save</span><span class="spacer"></span>
      <button class="btn small ghost" data-pop-cancel>Cancel</button><button class="btn small primary" data-pop-save>Save comment</button></div>`;
  placePop(rect, pop.offsetHeight);
  const area = $("textarea", pop);
  area.focus();
  const save = async () => {
    if (!area.value.trim()) { toast("Write a note first"); return; }
    const only = $("[data-only-this]", pop);
    try {
      const comments = await saveComments({ action: "add", ...p, note: area.value, ...(only?.checked ? { only_this: true } : {}) });
      hidePop();
      getSelection().removeAllRanges();
      setActiveComment(comments[comments.length - 1].id, { reveal: true });
      toast("Comment saved");
    } catch (err) { toast(`Not saved: ${err.message}`); }
  };
  $("[data-pop-save]", pop).onclick = save;
  $("[data-pop-cancel]", pop).onclick = hidePop;
  area.onkeydown = (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) save();
    if (e.key === "Escape") hidePop();
  };
}

// Keep the text selection alive while clicking the button.
pop.addEventListener("mousedown", (e) => { if (pop.dataset.mode === "button") e.preventDefault(); });
pop.addEventListener("click", (e) => { if (e.target.closest("[data-pop-add]")) openCommentForm(); });
document.addEventListener("mouseup", (e) => {
  $$(".textLayer .endOfContent.active").forEach((x) => x.classList.remove("active"));
  if (!pop.contains(e.target)) setTimeout(checkSelection, 0);
});
document.addEventListener("mousedown", (e) => {
  const layer = e.target.closest?.(".textLayer");
  if (layer) $(".endOfContent", layer)?.classList.add("active");
  if (!pop.contains(e.target) && pop.dataset.mode === "button") hidePop();
});
document.addEventListener("keyup", (e) => { if (e.shiftKey && e.key.startsWith("Arrow")) checkSelection(); });
document.addEventListener("scroll", () => { if (pop.dataset.mode === "button") hidePop(); }, true);
// Clicking highlighted text selects its comment in the list.
document.addEventListener("click", (e) => {
  if (!e.target.closest?.("[data-comment-root]") || !getSelection().isCollapsed) return;
  const caret = document.caretRangeFromPoint?.(e.clientX, e.clientY);
  if (!caret) return;
  for (const [id, r] of commentRanges) {
    if (r.isPointInRange(caret.startContainer, caret.startOffset)) { setActiveComment(id, { reveal: true }); return; }
  }
});

// ---------------------------------------------------------------------------
// Interview prep (study)
// ---------------------------------------------------------------------------

function storyFor(title) {
  if (!title || !state.guide) return null;
  return state.guide.stories.find((s) => s.title === title) || null;
}

function guideBlock(q) {
  const story = storyFor(q.star);
  const pitch = q.category === "warmup" && /yourself/i.test(q.question) && state.detail?.bank?.pitch;
  return `<div class="guide">
    ${q.why_asked ? `<h4>Why they ask</h4><p>${esc(q.why_asked)}</p>` : ""}
    ${pitch ? `<h4>Your prepared pitch</h4><p class="pitch">${esc(pitch)}</p>` : ""}
    ${q.talking_points?.length ? `<h4>Talking points</h4><ul>${q.talking_points.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}
    ${q.star ? `<h4>STAR story</h4><p><b>${esc(q.star)}</b>${story ? `<br><span class="muted">${esc(story.what)}</span>` : ""}
      ${story && !story.complete ? `<br><span class="chip warn" style="margin-top:4px">S/T/A/R not written yet — see Interview gym</span>` : ""}</p>` : ""}
    ${q.pitfalls?.length ? `<h4>Avoid</h4><ul>${q.pitfalls.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}
  </div>`;
}

function noBank(a) {
  return `<div class="card empty-state">
    <h2 style="margin-bottom:8px">No question bank for this application yet</h2>
    <p>Ask Claude Code to write <code>documents/applications/${esc(a.slug)}/interview_questions.json</code>,
    or run <code>/interview ${esc(a.company.toLowerCase())}</code> for a full prep pack.</p>
    <p>Meanwhile, the <a href="#/gym">Interview gym</a> has your STAR stories and the common tough questions.</p></div>`;
}

function renderPrep() {
  const a = state.detail;
  const body = $("#tab-body");
  if (!a.bank) { body.innerHTML = noBank(a); return; }
  const bank = a.bank;
  const latest = a.log.reduce((m, e) => (m[e.question_id] = e.rating, m), {});
  const cats = CATEGORIES.filter((c) => bank.questions.some((q) => q.category === c));
  const shown = bank.questions.filter((q) => state.prepFilter === "all" || q.category === state.prepFilter);
  body.innerHTML = `
    <div class="grid2 prep-grid">
      <div class="stack">
        ${bank.pitch ? `<div class="card pad"><div class="row"><h2>Your pitch: "Tell me about yourself"</h2><span class="spacer"></span>
          <button class="btn small" id="copy-pitch">Copy</button></div><p class="pitch" style="margin-top:10px">${esc(bank.pitch)}</p></div>` : ""}
        <div class="card pad">
          <div class="row" style="margin-bottom:8px"><h2>Likely questions</h2><span class="spacer"></span>
            <a class="btn small primary" href="#/app/${encodeURIComponent(a.slug)}/practice">Practise ▸</a></div>
          <div class="subtabs">
            <button data-f="all" class="${state.prepFilter === "all" ? "active" : ""}">All ${bank.questions.length}</button>
            ${cats.map((c) => `<button data-f="${c}" class="${state.prepFilter === c ? "active" : ""}">${CAT_LABEL[c]} ${bank.questions.filter((q) => q.category === c).length}</button>`).join("")}
          </div>
          <div class="q-list">${shown.map((q) => `
            <details class="q"><summary>
              <span class="rate-dot rate-${latest[q.id] || 0}" title="${latest[q.id] ? ["", "Needs work", "OK", "Strong"][latest[q.id]] : "Not practised"}"></span>
              <span class="qtext">${esc(q.question)}</span>${catChip(q.category)}</summary>
              <div class="body">${guideBlock(q)}</div></details>`).join("")}
          </div>
        </div>
      </div>
      <div class="stack">
        ${bank.claims_to_defend?.length ? `<div class="card pad"><h2 style="margin-bottom:4px">Claims to defend</h2>
          <p class="small muted">The interviewer read these. Every one must hold up in depth.</p>
          ${bank.claims_to_defend.map((c) => `<div style="padding:9px 0;border-top:1px solid var(--border)">
            <div class="row" style="gap:6px"><span class="chip ${c.source === "cv" ? "accent" : "info"}">${c.source === "cv" ? "CV" : "Letter"}</span></div>
            <div style="margin:4px 0 2px;font-weight:550">${esc(c.claim)}</div>
            <div class="small muted">${esc(c.be_ready_to)}</div></div>`).join("")}</div>` : ""}
        ${bank.questions_to_ask?.length ? `<div class="card pad"><h2 style="margin-bottom:8px">Questions to ask them</h2>
          <ul>${bank.questions_to_ask.map((q) => `<li>${esc(q)}</li>`).join("")}</ul></div>` : ""}
        <p class="small faint">Generated ${fmtDate(bank.generated)} from the posting, your submitted documents and profile. Company facts are not web-verified; run <code>/interview</code> before a real round.</p>
      </div>
    </div>`;
  $$(".subtabs button", body).forEach((b) => { b.onclick = () => { state.prepFilter = b.dataset.f; renderPrep(); }; });
  const cp = $("#copy-pitch");
  if (cp) cp.onclick = () => copy(bank.pitch, "Pitch copied");
}

// ---------------------------------------------------------------------------
// Practice
// ---------------------------------------------------------------------------

const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;

function stopPractice() {
  const p = state.practice;
  if (!p) return;
  stopFeedback(p);
  clearInterval(p.timer);
  if (p.rec) { try { p.rec.stop(); } catch { /* already stopped */ } }
  state.practice = null;
}

function latestRatings(log) {
  return log.reduce((m, e) => (m[e.question_id] = e.rating, m), {});
}

function buildQueue(mode, category) {
  const a = state.detail;
  const qs = a.bank.questions;
  const latest = latestRatings(a.log);
  if (mode === "mock") {
    const used = new Set();
    const queue = [];
    for (const cat of MOCK_SHAPE) {
      const pick = shuffle(qs.filter((q) => q.category === cat && !used.has(q.id)))[0];
      if (pick) { used.add(pick.id); queue.push(pick); }
    }
    return queue;
  }
  const pool = qs.filter((q) => category === "all" || q.category === category);
  // Weakest first: never practised, then needs work, OK, strong; random within each.
  return shuffle(pool).sort((x, y) => (latest[x.id] || 0) - (latest[y.id] || 0));
}

function renderPractice() {
  stopPractice();
  const a = state.detail;
  const body = $("#tab-body");
  if (!a.bank) { body.innerHTML = noBank(a); return; }
  const latest = latestRatings(a.log);
  const counts = [0, 1, 2, 3].map((r) => a.bank.questions.filter((q) => (latest[q.id] || 0) === r).length);
  const cats = CATEGORIES.filter((c) => a.bank.questions.some((q) => q.category === c));
  body.innerHTML = `
    <div class="practice practice-setup stack">
      <div class="card pad row" style="gap:18px">
        <div><div class="small muted">Not practised</div><b style="font-size:20px">${counts[0]}</b></div>
        <div><div class="small muted">Needs work</div><b style="font-size:20px;color:var(--danger)">${counts[1]}</b></div>
        <div><div class="small muted">OK</div><b style="font-size:20px;color:var(--warn)">${counts[2]}</b></div>
        <div><div class="small muted">Strong</div><b style="font-size:20px;color:var(--ok)">${counts[3]}</b></div>
        <span class="spacer"></span>
        <span class="small muted">Answer out loud, aim for ~2 minutes,<br>then compare with the guide and rate yourself.</span>
      </div>
      <div class="modes">
        <button class="card mode" id="mode-mock">
          <h3>🎙 Mock interview</h3>
          <p class="muted small">${MOCK_SHAPE.length} questions in interview order: warm-up, motivation, technical, behavioural, a gap probe and a tough one. Guide hidden until you finish each answer.</p>
        </button>
        <div class="card mode" style="cursor:default">
          <h3>🎯 Drill</h3>
          <p class="muted small">Every question in a category, weakest first.</p>
          <div class="row" style="margin-top:10px">
            <select class="status-select" id="drill-cat">
              <option value="all">All categories (${a.bank.questions.length})</option>
              ${cats.map((c) => `<option value="${c}">${CAT_LABEL[c]} (${a.bank.questions.filter((q) => q.category === c).length})</option>`).join("")}
            </select>
            <button class="btn primary" id="mode-drill">Start drill</button>
          </div>
        </div>
      </div>
    </div>`;
  $("#mode-mock").onclick = () => startPractice("mock", "all");
  $("#mode-drill").onclick = () => startPractice("drill", $("#drill-cat").value);
}

function startPractice(mode, category) {
  const queue = buildQueue(mode, category);
  if (!queue.length) { toast("No questions in that selection"); return; }
  state.practice = { mode, queue, idx: 0, results: [], timer: null, rec: null, lang: "en-GB" };
  showQuestion();
}

function showQuestion() {
  const p = state.practice;
  const a = state.detail;
  const q = p.queue[p.idx];
  stopFeedback(p);
  clearInterval(p.timer);
  p.seconds = 0;
  p.phase = "ready";
  const body = $("#tab-body");
  body.innerHTML = `
    <div class="practice">
      <div class="steps">${p.queue.map((_, i) => `<span class="${i < p.idx ? "done" : i === p.idx ? "now" : ""}"></span>`).join("")}</div>
      <div class="card qcard">
        <div class="row">${catChip(q.category)}<span class="small muted">${p.mode === "mock" ? "Mock interview" : "Drill"} · ${p.idx + 1} of ${p.queue.length}</span>
          <span class="spacer"></span><button class="btn small ghost" id="quit">End session</button></div>
        <div class="question">${esc(q.question)}</div>
        <div class="row" style="margin-top:16px">
          <span class="timer" id="timer">0:00</span><span class="small muted">/ ${fmtSecs(TARGET_SECONDS)}</span>
          <span class="spacer"></span>
          ${Speech ? `<select class="status-select small" id="lang" title="Dictation language">
              <option value="en-GB" ${p.lang === "en-GB" ? "selected" : ""}>English</option>
              <option value="nl-NL" ${p.lang === "nl-NL" ? "selected" : ""}>Nederlands</option></select>
            <button class="btn" id="dictate">🎤 Dictate</button>` : ""}
          <button class="btn primary" id="start">Start answering</button>
        </div>
        <div class="timer-bar" id="timer-bar"><span style="width:0%"></span></div>
        <textarea id="answer" placeholder="Answer out loud. Jot key points here, or dictate (Chrome/Edge) to keep a transcript." style="min-height:140px"></textarea>
        <div class="row" style="margin-top:12px">
          <button class="btn" id="reveal">Show guide</button>
          ${state.claude?.available
            ? `<button class="btn" id="claude-run" title="Claude Code reads the guide and your documents and answers here">Ask Claude for feedback</button>
               <button class="btn small ghost" id="claude" title="Copy the prompt instead, to paste into a Claude Code session">Copy prompt</button>`
            : `<button class="btn ghost" id="claude" title="Copy question, guide and your answer for feedback in Claude Code">Ask Claude for feedback…</button>`}
          <span class="spacer"></span>
          <button class="btn ghost" id="skip">Skip ▸</button>
        </div>
        <div id="claude-body"></div>
        <div id="reveal-body"></div>
      </div>
    </div>`;

  const startTimer = () => {
    if (p.phase !== "ready") return;
    p.phase = "answering";
    $("#start").textContent = "Answering…";
    $("#start").disabled = true;
    p.timer = setInterval(() => {
      p.seconds += 1;
      const t = $("#timer");
      if (!t) return;
      t.textContent = fmtSecs(p.seconds);
      const over = p.seconds > TARGET_SECONDS;
      t.classList.toggle("over", over);
      $("#timer-bar").classList.toggle("over", over);
      $("#timer-bar > span").style.width = `${Math.min(100, (p.seconds / TARGET_SECONDS) * 100)}%`;
    }, 1000);
  };
  $("#start").onclick = startTimer;
  $("#answer").addEventListener("input", startTimer, { once: true });
  $("#quit").onclick = () => finishPractice();
  $("#skip").onclick = () => advance();
  $("#reveal").onclick = () => reveal();
  $("#claude").onclick = () => {
    const text = [
      `Mock interview feedback, please. Application: ${a.company} – ${a.role} (documents/applications/${a.slug}/).`,
      `Question (${CAT_LABEL[q.category]}): ${q.question}`,
      q.why_asked ? `What they probe: ${q.why_asked}` : "",
      q.talking_points?.length ? `My prepared talking points:\n${q.talking_points.map((t) => `- ${t}`).join("\n")}` : "",
      `My answer (${fmtSecs(p.seconds)}):\n${$("#answer").value.trim() || "(spoken, no transcript)"}`,
      "Give brief feedback per 07-interview-prep.md: what worked, what to sharpen, which STAR story would serve better. Keep it consistent with my submitted CV and letter and never add experience I don't have.",
    ].filter(Boolean).join("\n\n");
    copy(text, "Copied, paste it into Claude Code");
  };
  if ($("#claude-run")) $("#claude-run").onclick = () => askFeedback();
  if (Speech) {
    $("#lang").onchange = (e) => { p.lang = e.target.value; };
    $("#dictate").onclick = () => toggleDictation();
  }
}

// Leaving a question cancels its feedback run, so an abandoned answer doesn't use up Claude usage.
function stopFeedback(p) {
  if (p.feedbackJob) {
    p.feedbackJob.stop();
    if (p.feedbackJob.job.status === "running") cancelJob(p.feedbackJob.job.id);
  }
  p.feedbackJob = null;
  p.feedback = null;
}

async function askFeedback() {
  const p = state.practice;
  const a = state.detail;
  const q = p.queue[p.idx];
  stopFeedback(p);
  renderFeedback({ status: "running", events: [] });
  try {
    const started = await startClaude(a.slug, "feedback", { question_id: q.id, answer: $("#answer").value, seconds: p.seconds });
    if (state.practice !== p || p.queue[p.idx] !== q) { cancelJob(started.id); return; }
    p.feedbackJob = followJob(started.id, (job) => {
      if (state.practice === p && p.queue[p.idx] === q) renderFeedback(job);
    });
  } catch (err) {
    renderFeedback({ status: "error", events: [], error: err.message });
  }
}

function renderFeedback(job) {
  const p = state.practice;
  const el = $("#claude-body");
  const btn = $("#claude-run");
  if (!el || !p) return;
  const running = job.status === "running";
  const step = [...job.events].reverse().find((e) => e.kind === "tool");
  if (running) {
    el.innerHTML = `<div class="claude-card row"><span class="spinner"></span>
      <span class="small muted">${esc(step ? step.text : "Starting Claude Code…")}</span>
      <span class="spacer"></span><button class="btn small ghost" id="claude-cancel">Cancel</button></div>`;
    $("#claude-cancel").onclick = () => { if (p.feedbackJob) cancelJob(p.feedbackJob.job.id); };
  } else if (job.status === "done" && job.result) {
    p.feedback = job.result;
    el.innerHTML = `<div class="claude-card">
      <div class="row"><h3>Claude's feedback</h3><span class="spacer"></span>${rateNote()}</div>
      <div class="md small claude-result">${md(job.result)}</div>
      <p class="small faint">Saved with your rating in the practice log.</p></div>`;
  } else {
    el.innerHTML = `<div class="claude-card"><span class="chip danger">${esc(JOB_STATUS[job.status] || job.status)}</span>
      <span class="small">${esc(job.error || "No feedback came back.")}</span></div>`;
  }
  if (btn) {
    btn.disabled = running;
    btn.textContent = running ? "Claude is thinking…" : p.feedback ? "Ask again" : "Ask Claude for feedback";
  }
}

function toggleDictation() {
  const p = state.practice;
  const btn = $("#dictate");
  if (p.rec) {
    p.rec.stop();
    return;
  }
  const rec = new Speech();
  rec.lang = p.lang;
  rec.continuous = true;
  rec.interimResults = true;
  const box = $("#answer");
  const base = box.value ? box.value.trimEnd() + " " : "";
  let finalText = "";
  rec.onresult = (ev) => {
    let interim = "";
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const r = ev.results[i];
      if (r.isFinal) finalText += r[0].transcript.trim() + " ";
      else interim += r[0].transcript;
    }
    box.value = base + finalText + interim;
  };
  rec.onend = () => {
    if (state.practice) state.practice.rec = null;
    if (btn.isConnected) { btn.classList.remove("rec"); btn.textContent = "🎤 Dictate"; }
  };
  rec.onerror = (ev) => toast(`Dictation: ${ev.error}`);
  rec.start();
  p.rec = rec;
  btn.classList.add("rec");
  btn.textContent = "■ Stop";
  if (p.phase === "ready") $("#start").click();
}

function reveal() {
  const p = state.practice;
  const q = p.queue[p.idx];
  clearInterval(p.timer);
  if (p.rec) p.rec.stop();
  p.phase = "reveal";
  $("#start").disabled = true;
  $("#reveal").disabled = true;
  $("#reveal-body").innerHTML = `<div class="reveal">
    ${guideBlock(q)}
    <h3 style="margin-top:16px">How did that go?</h3>
    <div class="ratings">
      <button class="r1" data-r="1">Needs work<span class="k">Missing structure or content</span></button>
      <button class="r2" data-r="2">OK<span class="k">Covered most points</span></button>
      <button class="r3" data-r="3">Strong<span class="k">Clear, specific, on time</span></button>
    </div></div>`;
  $$(".ratings button").forEach((b) => { b.onclick = () => rate(Number(b.dataset.r)); });
  $("#reveal-body").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function rate(rating) {
  const p = state.practice;
  const a = state.detail;
  const q = p.queue[p.idx];
  try {
    const res = await api(`/api/applications/${encodeURIComponent(a.slug)}/practice`, {
      question_id: q.id, question: q.question, rating, seconds: p.seconds, answer: $("#answer").value,
      feedback: p.feedback || "",
    });
    a.log.push(res.entry);
    p.results.push({ q, rating, seconds: p.seconds });
  } catch (err) {
    toast(`Not saved: ${err.message}`);
    return;
  }
  advance();
}

function advance() {
  const p = state.practice;
  if (p.rec) p.rec.stop();
  p.idx += 1;
  if (p.idx >= p.queue.length) finishPractice();
  else showQuestion();
}

function finishPractice() {
  const p = state.practice;
  const a = state.detail;
  if (!p) return;
  clearInterval(p.timer);
  if (p.rec) p.rec.stop();
  const results = p.results;
  stopPractice();
  const body = $("#tab-body");
  const label = ["", "Needs work", "OK", "Strong"];
  const cls = ["", "danger", "warn", "ok"];
  const avg = results.length ? results.reduce((s, r) => s + r.rating, 0) / results.length : 0;
  body.innerHTML = `
    <div class="practice card pad stack">
      <div class="row"><h2>Session done</h2><span class="spacer"></span>
        <span class="muted">${results.length} answered${results.length ? ` · average ${avg.toFixed(1)} / 3` : ""}</span></div>
      ${results.length ? `<table class="history-table"><thead><tr><th>Question</th><th>Time</th><th>Rating</th></tr></thead><tbody>
        ${results.map((r) => `<tr><td>${esc(r.q.question)}</td><td>${fmtSecs(r.seconds)}</td>
          <td><span class="chip ${cls[r.rating]}">${label[r.rating]}</span></td></tr>`).join("")}</tbody></table>`
        : `<p class="muted">Nothing rated this time.</p>`}
      <div class="row">
        <button class="btn primary" id="again">Practise again</button>
        <a class="btn" href="#/app/${encodeURIComponent(a.slug)}/prep">Study the guide</a>
        <a class="btn ghost" href="#/app/${encodeURIComponent(a.slug)}/history">Full log</a>
      </div>
    </div>`;
  $("#again").onclick = () => renderPractice();
}

// ---------------------------------------------------------------------------
// Practice log
// ---------------------------------------------------------------------------

function renderHistory() {
  const a = state.detail;
  const body = $("#tab-body");
  if (!a.log.length) {
    body.innerHTML = `<div class="card empty-state">No practice yet. <a href="#/app/${encodeURIComponent(a.slug)}/practice">Start a session</a>.</div>`;
    return;
  }
  const label = ["", "Needs work", "OK", "Strong"];
  const cls = ["", "danger", "warn", "ok"];
  body.innerHTML = `<div class="card pad">
    <p class="small muted">Stored in <code>documents/applications/${esc(a.slug)}/practice_log.json</code>.</p>
    <table class="history-table"><thead><tr><th>When</th><th>Question</th><th>Time</th><th>Rating</th></tr></thead><tbody>
    ${[...a.log].reverse().map((e) => `<tr>
      <td class="small muted" style="white-space:nowrap">${fmtDateTime(e.ts)}</td>
      <td>${esc(e.question)}${e.answer ? `<details><summary class="small muted" style="cursor:pointer">Your answer</summary><p class="pre small">${esc(e.answer)}</p></details>` : ""}${e.feedback ? `<details><summary class="small muted" style="cursor:pointer">Claude's feedback</summary><div class="md small">${md(e.feedback)}</div></details>` : ""}</td>
      <td>${fmtSecs(e.seconds)}</td>
      <td><span class="chip ${cls[e.rating]}">${label[e.rating]}</span></td></tr>`).join("")}
    </tbody></table></div>`;
}

// ---------------------------------------------------------------------------
// Interview gym (general library)
// ---------------------------------------------------------------------------

async function renderGym() {
  const g = await loadGuide();
  const done = g.stories.filter((s) => s.complete).length;
  view.innerHTML = `
    <div class="row"><h1>Interview gym</h1><span class="spacer"></span>
      <span class="muted small">From <code>07-interview-prep.md</code></span></div>
    <p class="muted" style="margin:6px 0 18px">Your story library and the questions that come up everywhere. Per-application practice lives on each application's Practice tab.</p>

    <div class="row" style="margin-bottom:10px"><h2>STAR stories</h2>
      <span class="chip ${done === g.stories.length ? "ok" : "warn"}">${done} of ${g.stories.length} written out</span></div>
    ${done < g.stories.length ? `<div class="next-step" style="margin-bottom:14px">Most stories are still stubs. Fill in Situation, Task, Action and Result in
      <code>.claude/skills/job-application-assistant/07-interview-prep.md</code>, or ask Claude Code to interview you for them one at a time. A story you can tell in 90 seconds beats one you improvise.</div>` : ""}
    <div class="stories">${g.stories.map((s) => `
      <div class="card pad story">
        <div class="row" style="align-items:flex-start"><h3 style="flex:1">${esc(s.title)}</h3>
          ${s.complete ? `<span class="chip ok">Ready</span>` : `<span class="chip warn">Stub</span>`}</div>
        ${s.what ? `<p class="small" style="margin-top:6px">${esc(s.what)}</p>` : ""}
        ${s.why || s.use_for ? `<p class="small muted">Use for: ${esc(s.why || s.use_for)}</p>` : ""}
        <div class="star-grid">${["s", "t", "a", "r"].map((k) =>
          `<b>${k.toUpperCase()}</b><span class="${s.star[k] ? "" : "empty"}">${esc(s.star[k]) || "not written"}</span>`).join("")}</div>
      </div>`).join("")}</div>

    <div class="grid2" style="margin-top:22px">
      <div class="card pad"><h2 style="margin-bottom:6px">Tough questions</h2>
        ${g.tough.map((t) => `<details class="q"><summary><span class="qtext">${esc(t.question)}</span></summary>
          <div class="body small">${md(t.advice)}</div></details>`).join("")}</div>
      <div class="stack">
        <div class="card pad"><h2 style="margin-bottom:8px">Questions to ask</h2>
          ${g.ask.map((grp) => `<h3 style="margin:10px 0 4px">${esc(grp.group)}</h3><ul class="small">${grp.items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>`).join("")}</div>
        ${g.tips.length ? `<div class="card pad"><h2 style="margin-bottom:8px">Phone and video tips</h2><ul class="small">${g.tips.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></div>` : ""}
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Theme + boot
// ---------------------------------------------------------------------------

(function theme() {
  const root = document.documentElement;
  let saved = null;
  try { saved = localStorage.getItem("jobui-theme"); } catch { /* storage blocked */ }
  if (saved) root.dataset.theme = saved;
  $("#theme-toggle").onclick = () => {
    const dark = root.dataset.theme
      ? root.dataset.theme === "dark"
      : matchMedia("(prefers-color-scheme: dark)").matches;
    root.dataset.theme = dark ? "light" : "dark";
    try { localStorage.setItem("jobui-theme", root.dataset.theme); } catch { /* storage blocked */ }
  };
})();

route();
