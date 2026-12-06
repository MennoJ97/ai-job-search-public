#!/usr/bin/env python3
"""Local web UI for the job search: application board, document review, interview practice.

Run from anywhere:  python tools/job_ui/server.py [--port 8765] [--no-browser]

Reads live from the workspace, so whatever /apply, /outcome or /interview last
wrote is what the page shows:
- job_search_tracker.csv                      application rows and status
- cv/, cover_letters/                         the tailored PDFs and LaTeX sources
- documents/applications/<slug>/              posting, outcome, prep packs, and
      interview_questions.json                question bank per application
- .claude/skills/job-application-assistant/07-interview-prep.md   STAR library

Writes only these, all from explicit actions on the page:
- the `status` field of a tracker row (canonical vocabulary only, see /outcome)
- documents/applications/<slug>/review_notes.json   document review notes, and
      comments anchored to selected text in the CV, letter or posting
- documents/applications/<slug>/practice_log.json   interview practice attempts
- the `status` of a ranked job in job_scraper/seen_jobs.json, to `skipped` only
      (the Skip button on the "To apply" row)

With Claude Code installed, two buttons run it headless on the user's subscription
(claude_bridge.py): practice feedback (read-only) and applying the review notes to
the CV and letter (edits cv/ and cover_letters/, compiles, verifies; anything more
is asked on the page through permission_mcp.py, within a fixed hard-deny list).

Binds to 127.0.0.1 only. Write requests must carry a JSON body and a matching
Host/Origin, so another site open in the browser cannot post to it.

Stdlib only.
"""

import argparse
import csv
import io
import json
import re
import sys
import threading
import unicodedata
import uuid
import webbrowser
import zipfile
from datetime import date, datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

import claude_bridge

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import rank_state  # noqa: E402  (tools/, for the ranked-jobs row on the board)

ROOT = Path(__file__).resolve().parents[2]
STATIC = Path(__file__).resolve().parent / "static"
TRACKER = ROOT / "job_search_tracker.csv"
ARCHIVE = ROOT / "documents" / "applications"
INTERVIEW_GUIDE = ROOT / ".claude" / "skills" / "job-application-assistant" / "07-interview-prep.md"

TRACKER_FIELDS = [
    "date", "company", "sector", "role", "role_type", "channel", "status",
    "contact_person", "fit_rating", "notes", "cv_file", "cover_letter_file",
    "source", "deadline",
]

# Canonical tracker vocabulary from /outcome. Legacy space spellings are read, never written.
STATUSES = [
    "drafted", "applied", "interview", "offer", "hired",
    "rejected", "no_response", "offer_declined", "withdrawn",
]
FINAL = {"hired", "rejected", "no_response", "offer_declined", "withdrawn"}
LEGACY = {"no response": "no_response", "offer declined": "offer_declined"}

# The six dashboard buckets /html-report uses.
BUCKETS = {
    "drafted": "drafted", "applied": "active", "interview": "interview",
    "offer": "offer", "hired": "hired",
}

# Documents a review comment can be anchored to: these, plus the language versions an
# application has (cv_nl, cover_letter_nl, ...; see doc_files).
COMMENT_DOCS = ("cv", "cover_letter", "posting")
CONTEXT_CHARS = 60

# CV and cover letter: (id, tracker field, path prefix, label, short label).
DOC_KINDS = (
    ("cv", "cv_file", "cv/main_", "CV", "CV"),
    ("cover_letter", "cover_letter_file", "cover_letters/cover_", "Cover letter", "Letter"),
)
# A language version is <stem>_<code>.tex/.pdf; only these codes count, so a slug that
# happens to end in two letters (..._rd) is never mistaken for one.
LANG_CODES = {"en", "nl", "de", "fr", "da", "sv", "no", "nb", "fi", "es", "it", "pt", "pl"}
DEFAULT_LANG = "en"  # CLAUDE.md: CV language English
BABEL_LANGS = {
    "dutch": "nl", "english": "en", "british": "en", "american": "en", "ukenglish": "en", "usenglish": "en",
    "german": "de", "ngerman": "de", "french": "fr", "danish": "da", "swedish": "sv", "norsk": "no",
    "finnish": "fi", "spanish": "es", "italian": "it", "portuguese": "pt", "polish": "pl",
}
# Frequent words that tell Dutch from English when a source declares no language.
NL_WORDS = {"de", "het", "een", "en", "van", "ik", "mijn", "voor", "met", "bij", "dat", "niet", "ook", "naar", "zijn", "wat", "heb", "werk"}
EN_WORDS = {"the", "and", "of", "to", "my", "for", "with", "at", "that", "not", "also", "this", "have", "work", "which", "from"}
_lang_cache = {}

# Files the document viewer may serve, relative to ROOT.
SERVABLE_DIRS = ("cv", "cover_letters", "documents/applications")
SERVABLE_TYPES = {
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".tex": "text/plain; charset=utf-8",
    ".md": "text/plain; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".json": "application/json; charset=utf-8",
}
STATIC_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
}

_write_lock = threading.Lock()


# ---------------------------------------------------------------------------
# Tracker
# ---------------------------------------------------------------------------

def slugify(text):
    """documents/README.md Subfolder naming: lowercase, underscores, [a-z0-9_] only."""
    s = re.sub(r"\s+", "_", text.lower())
    s = re.sub(r"[^a-z0-9_]", "", s)
    return re.sub(r"_+", "_", s).strip("_")


def row_slug(row):
    """The archive folder for a row: from its CV filename, else company_role."""
    m = re.match(r"^cv/main_(.+)\.(tex|pdf)$", (row.get("cv_file") or "").strip())
    if m:
        return m.group(1)
    return slugify(f"{row.get('company', '')}_{row.get('role', '')}")


def normalize_status(value):
    v = (value or "").strip().lower()
    return LEGACY.get(v, v)


def bucket(status):
    s = normalize_status(status)
    return BUCKETS.get(s, "closed")


def read_tracker(path=None):
    """Return (rows, newline). Short legacy rows get empty trailing fields."""
    path = path or TRACKER
    if not path.exists():
        return [], "\n"
    raw = path.read_bytes().decode("utf-8-sig")
    newline = "\r\n" if "\r\n" in raw else "\n"
    reader = csv.reader(io.StringIO(raw, newline=""))
    header = next(reader, None) or TRACKER_FIELDS
    rows = []
    for values in reader:
        if not any(v.strip() for v in values):
            continue
        values = values + [""] * (len(header) - len(values))
        rows.append(dict(zip(header, values)))
    return rows, newline


def write_tracker(rows, newline, path=None):
    path = path or TRACKER
    header = list(rows[0].keys()) if rows else TRACKER_FIELDS
    buf = io.StringIO(newline="")
    writer = csv.writer(buf, lineterminator=newline)
    writer.writerow(header)
    for row in rows:
        writer.writerow([row.get(f, "") for f in header])
    tmp = path.with_suffix(".csv.tmp")
    tmp.write_bytes(buf.getvalue().encode("utf-8"))
    tmp.replace(path)


def set_status(slug, new_status, path=None):
    new_status = normalize_status(new_status)
    if new_status not in STATUSES:
        raise ValueError(f"unknown status {new_status!r}")
    with _write_lock:
        rows, newline = read_tracker(path)
        hits = [r for r in rows if row_slug(r) == slug]
        if len(hits) != 1:
            raise KeyError(slug)
        hits[0]["status"] = new_status
        write_tracker(rows, newline, path)
    return new_status


# ---------------------------------------------------------------------------
# Archive files
# ---------------------------------------------------------------------------

def read_json(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(path)


def read_review(folder):
    review = read_json(folder / "review_notes.json", {})
    return review if isinstance(review, dict) else {}


def update_comments(folder, body, docs=COMMENT_DOCS):
    """Add, edit or delete one comment in review_notes.json; returns the new list.

    A comment anchors a note to text the user selected in a document: Claude
    finds `quote` in the LaTeX source (or posting) to act on it. `docs` are the
    document ids this application has. `only_this` marks a comment on a CV or
    letter that must not be carried over to its other language versions.
    """
    action = body.get("action")
    now = datetime.now().isoformat(timespec="seconds")
    with _write_lock:
        review = read_review(folder)
        comments = [c for c in review.get("comments") or [] if isinstance(c, dict)]
        if action == "add":
            doc = body.get("doc")
            quote = " ".join(str(body.get("quote", "")).split())[:2000]
            note = str(body.get("note", "")).strip()[:5000]
            page = body.get("page")
            if doc not in docs:
                raise ValueError(f"comments are for {', '.join(docs)}")
            if not quote or not note:
                raise ValueError("a comment needs selected text and a note")
            comment = {
                "id": uuid.uuid4().hex[:12],
                "doc": doc,
                "page": page if type(page) is int and page > 0 else None,
                "quote": quote,
                "note": note,
                "ts": now,
            }
            # The text just before and after the selection: tells repeated phrases apart.
            for side in ("prefix", "suffix"):
                text = " ".join(str(body.get(side) or "").split())[:CONTEXT_CHARS]
                if text:
                    comment[side] = text
            if body.get("only_this") is True and doc != "posting":
                comment["only_this"] = True
            comments.append(comment)
        elif action in ("resolve", "reopen"):
            ids = body.get("ids") if isinstance(body.get("ids"), list) else [body.get("id")]
            ids = {str(i) for i in ids if i}
            match = [c for c in comments if c.get("id") in ids]
            if not match:
                raise KeyError(", ".join(sorted(ids)))
            for c in match:
                if action == "resolve":
                    c.setdefault("resolved_at", now)
                    c.setdefault("resolved_by", "you")
                else:
                    for k in ("resolved_at", "resolved_by", "resolved_job"):
                        c.pop(k, None)
        elif action in ("edit", "delete"):
            cid = str(body.get("id", ""))
            match = [c for c in comments if c.get("id") == cid]
            if not match:
                raise KeyError(cid)
            if action == "delete":
                comments = [c for c in comments if c.get("id") != cid]
            else:
                note = str(body.get("note", "")).strip()[:5000]
                if not note:
                    raise ValueError("a comment needs a note")
                match[0]["note"] = note
                match[0]["edited"] = now
                if "only_this" in body:
                    if body["only_this"] is True and match[0].get("doc") != "posting":
                        match[0]["only_this"] = True
                    else:
                        match[0].pop("only_this", None)
        else:
            raise ValueError("action must be add, edit, delete, resolve or reopen")
        review["comments"] = comments
        write_json(folder / "review_notes.json", review)
    return comments


def mark_applied(folder, ids, job_id):
    """Resolve the comments an apply run reported as applied; returns how many changed.

    Only comments still open are touched, so a run never overrides a manual reopen
    made after it started.
    """
    now = datetime.now().isoformat(timespec="seconds")
    with _write_lock:
        review = read_review(folder)
        marked = 0
        for c in review.get("comments") or []:
            if isinstance(c, dict) and c.get("id") in ids and not c.get("resolved_at"):
                c.update({"resolved_at": now, "resolved_by": "claude", "resolved_job": job_id})
                marked += 1
        if marked:
            write_json(folder / "review_notes.json", review)
    return marked


def read_text(path):
    try:
        return path.read_text(encoding="utf-8")
    except OSError:
        return None


def rel(path):
    return path.relative_to(ROOT).as_posix()


def detect_lang(tex_path):
    """Language of a LaTeX source: its babel/polyglossia setting, else a Dutch/English
    word count. None when it can't tell. Cached per file version."""
    try:
        key = (str(tex_path), tex_path.stat().st_mtime_ns)
    except OSError:
        return None
    if key in _lang_cache:
        return _lang_cache[key]
    text = read_text(tex_path) or ""
    lang = None
    m = re.search(r"\\usepackage\[([^\]]*)\]\{babel\}", text)
    if m:
        opts = [o.strip().lower() for o in m.group(1).split(",") if o.strip()]
        # babel's main language is main=..., else the last option.
        main = [o.split("=", 1)[1] for o in opts if o.startswith("main=")]
        lang = next((BABEL_LANGS[o] for o in main + opts[::-1] if o in BABEL_LANGS), None)
    if lang is None:
        m = re.search(r"\\(?:setdefaultlanguage|setmainlanguage)(?:\[[^\]]*\])?\{(\w+)\}", text)
        lang = BABEL_LANGS.get(m.group(1).lower()) if m else None
    if lang is None:
        words = re.findall(r"[a-z]+", re.sub(r"\\[a-zA-Z@]+|%[^\n]*", " ", text).lower())
        nl = sum(w in NL_WORDS for w in words)
        en = sum(w in EN_WORDS for w in words)
        if nl + en >= 20:
            lang = "nl" if nl > en else "en"
    _lang_cache[key] = lang
    return lang


# A Word version (<stem>.docx) is for recruiters that ask for Word; it rides along with the PDF.
DOC_EXTS = ("pdf", "tex", "docx")


def _doc_exts(stem_path):
    return {ext: rel(p) for ext in DOC_EXTS if (p := stem_path.with_name(f"{stem_path.name}.{ext}")).is_file()}


def doc_files(row, slug):
    """CV and cover letter (pdf + tex, and docx when there is one) that exist for a row, with their language versions.

    `cv` and `cover_letter` are the unsuffixed files (document ids "cv", "cover_letter").
    `variants` lists every version of both, the unsuffixed one first, then files named
    <stem>_<lang>, e.g. main_<slug>_nl.tex (id "cv_nl"), each with its language. Labels
    carry the language only when the application has more than one version of a document.
    """
    out, variants = {}, []
    for kind, field, prefix, label, short in DOC_KINDS:
        listed = (row.get(field) or "").strip()
        stem = ROOT / (listed.rsplit(".", 1)[0] if listed else f"{prefix}{slug}")
        versions = [(kind, None, _doc_exts(stem))]
        suffixes = {p.stem[len(stem.name) + 1:] for p in stem.parent.glob(f"{stem.name}_*") if p.suffix[1:] in DOC_EXTS}
        versions += [(f"{kind}_{s}", s, _doc_exts(stem.with_name(f"{stem.name}_{s}"))) for s in sorted(suffixes & LANG_CODES)]
        for vid, suffix, files in versions:
            lang = suffix or (detect_lang(ROOT / files["tex"]) if files.get("tex") else None) or DEFAULT_LANG
            if vid == kind:
                out[kind] = {**files, "lang": lang}
            if files:
                variants.append({"id": vid, "kind": kind, "lang": lang, "label": label, "short": short, **files})
    multilingual = any(sum(v["kind"] == k[0] for v in variants) > 1 for k in DOC_KINDS)
    if multilingual:
        for v in variants:
            v["label"] += f" ({v['lang'].upper()})"
            v["short"] += f" ({v['lang'].upper()})"
    out["variants"] = variants
    out["multilingual"] = multilingual
    return out


def candidate_name():
    """The candidate's name from CLAUDE.md's Identity block (`- **Name:** Jane Doe (...)`),
    for download file names. Empty when it isn't there."""
    m = re.search(r"^- \*\*Name:\*\*\s*([^(\n]+)", read_text(ROOT / "CLAUDE.md") or "", re.MULTILINE)
    return m.group(1).strip() if m else ""


def file_part(text):
    """An ASCII piece of a file name, words joined by underscores: "Groove Quantum" -> "Groove_Quantum"."""
    ascii_text = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode()
    return re.sub(r"[^A-Za-z0-9]+", "_", ascii_text).strip("_")


def package(row):
    """The application's final PDFs, and Word versions where they exist, as one zip for
    uploading: every language version of the CV and cover letter, named <Name>_CV_<Company>.pdf
    (and .docx; plus _<LANG> when a document exists in more than one language). Returns
    (zip file name, zip bytes), or None without a PDF or Word file."""
    slug = row_slug(row)
    variants = [v for v in doc_files(row, slug)["variants"] if v.get("pdf") or v.get("docx")]
    name, company = file_part(candidate_name()), file_part(row.get("company")) or slug
    kind_part = {"cv": "CV", "cover_letter": "Cover_letter"}
    entries, seen = [], set()
    for v in variants:
        several = sum(x["kind"] == v["kind"] for x in variants) > 1
        parts = [name, kind_part[v["kind"]], company, v["lang"].upper() if several else ""]
        arcname = "_".join(p for p in parts if p)
        if arcname in seen:  # two versions in the same language: keep both, by document id
            arcname += f"_{v['id']}"
        seen.add(arcname)
        entries += [(f"{arcname}.{ext}", ROOT / v[ext]) for ext in ("pdf", "docx") if v.get(ext)]
    if not entries:
        return None
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for arcname, path in entries:
            z.write(path, arcname)
    zip_name = "_".join(p for p in (name, company, file_part(row.get("role"))) if p) or slug
    return f"{zip_name}.zip", buf.getvalue()


def comment_docs(docs):
    """Document ids a comment on this application may be anchored to: the fixed three, as
    before language versions existed, plus every version this application has."""
    return COMMENT_DOCS + tuple(v["id"] for v in docs["variants"] if v["id"] not in COMMENT_DOCS)


def days_left(deadline):
    try:
        return (date.fromisoformat(deadline.strip()) - date.today()).days
    except (AttributeError, ValueError):
        return None


def practice_summary(log):
    """Latest rating per question, plus totals."""
    latest = {}
    for entry in log:
        qid = entry.get("question_id")
        if qid:
            latest[qid] = entry.get("rating")
    return {
        "attempts": len(log),
        "practiced": len(latest),
        "strong": sum(1 for r in latest.values() if r == 3),
        "latest": latest,
        "last": log[-1]["ts"] if log else None,
    }


def application_summary(row):
    slug = row_slug(row)
    folder = ARCHIVE / slug
    bank = read_json(folder / "interview_questions.json", None)
    log = read_json(folder / "practice_log.json", [])
    review = read_json(folder / "review_notes.json", {})
    if not isinstance(review, dict):
        review = {}
    status = normalize_status(row.get("status"))
    try:
        fit = int(float(row.get("fit_rating") or ""))
    except ValueError:
        fit = None
    return {
        "slug": slug,
        "date": row.get("date", ""),
        "company": row.get("company", ""),
        "role": row.get("role", ""),
        "sector": row.get("sector", ""),
        "role_type": row.get("role_type", ""),
        "channel": row.get("channel", ""),
        "status": status,
        "bucket": bucket(status),
        "final": status in FINAL,
        "contact_person": row.get("contact_person", ""),
        "fit": fit,
        "notes": row.get("notes", ""),
        "source": row.get("source", ""),
        "deadline": (row.get("deadline") or "").strip(),
        "days_left": days_left(row.get("deadline") or ""),
        "docs": doc_files(row, slug),
        "question_count": len(bank.get("questions", [])) if isinstance(bank, dict) else 0,
        "practice": practice_summary(log if isinstance(log, list) else []),
        "reviewed": bool(review.get("updated")),
        "comments": len(claude_bridge.open_comments(review)),
    }


def application_detail(row):
    summary = application_summary(row)
    folder = ARCHIVE / summary["slug"]
    packs = sorted(p.name for p in folder.glob("interview_prep_*.md")) if folder.is_dir() else []
    summary.update({
        "posting": read_text(folder / "job_posting.md"),
        "outcome": read_text(folder / "outcome.md"),
        "prep_packs": [{"name": n, "path": rel(folder / n)} for n in packs],
        "review": read_json(folder / "review_notes.json", {}),
        "bank": read_json(folder / "interview_questions.json", None),
        "log": read_json(folder / "practice_log.json", []),
    })
    return summary


# ---------------------------------------------------------------------------
# 07-interview-prep.md
# ---------------------------------------------------------------------------

def _sections(text, level):
    """Split markdown into (heading, body) at the given heading level."""
    pattern = re.compile(rf"^{'#' * level} (.+)$", re.MULTILINE)
    marks = list(pattern.finditer(text))
    for i, m in enumerate(marks):
        end = marks[i + 1].start() if i + 1 < len(marks) else len(text)
        yield m.group(1).strip(), text[m.end():end]


def _strip_comments(text):
    return re.sub(r"<!--.*?-->", "", text, flags=re.DOTALL)


def parse_interview_guide(path=INTERVIEW_GUIDE):
    text = _strip_comments(read_text(path) or "")
    top = dict(_sections(text, 2))
    stories = []
    for source in ("Ready-Made STAR Examples", "STAR Candidates (Complete Manually)"):
        for title, body in _sections(top.get(source, ""), 3):
            if "[PROJECT_NAME]" in title:
                continue
            fields = {}
            for key, label in (("source", "Source"), ("what", "What happened"), ("why", "Why it matters"), ("use_for", "Use for")):
                m = re.search(rf"\*\*{label}:\*\*\s*(.+)", body)
                fields[key] = m.group(1).strip() if m else ""
            star = {}
            for key, label in (("s", "Situation"), ("t", "Task"), ("a", "Action"), ("r", "Result")):
                m = re.search(rf"^- {label}:[ \t]*(.*)$", body, re.MULTILINE) or re.search(rf"\*\*{key.upper()}:\*\*\s*(.+)", body)
                star[key] = m.group(1).strip() if m else ""
            stories.append({"title": title, **fields, "star": star, "complete": all(star.values())})

    tough = []
    for title, body in _sections(top.get("Common Tough Questions", ""), 3):
        tough.append({"question": title.strip('"'), "advice": body.strip()})

    ask = []
    for title, body in _sections(top.get("Questions You Should Ask Interviewers", ""), 3):
        items = [re.sub(r'^-\s*"?|"$', "", line.strip()) for line in body.splitlines() if line.strip().startswith("-")]
        ask.append({"group": title, "items": items})

    tips = [line.strip()[2:] for line in top.get("Phone/Video Interview Tips", "").splitlines() if line.strip().startswith("- ")]
    star_format = top.get("STAR Format", "").strip()
    return {"stories": stories, "tough": tough, "ask": ask, "tips": tips, "star_format": star_format}


# ---------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------

class Handler(BaseHTTPRequestHandler):
    server_version = "JobUI/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    # -- helpers -----------------------------------------------------------

    def _send(self, status, body, ctype="application/json; charset=utf-8", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        elif isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _error(self, status, message):
        self._send(status, {"error": message})

    def _host_ok(self):
        host = (self.headers.get("Host") or "").split(":")[0]
        return host in ("127.0.0.1", "localhost")

    def _same_origin(self):
        origin = self.headers.get("Origin")
        if origin is None:
            return True
        return urlparse(origin).hostname in ("127.0.0.1", "localhost")

    def _json_body(self):
        if not (self.headers.get("Content-Type") or "").startswith("application/json"):
            raise ValueError("expected application/json")
        length = int(self.headers.get("Content-Length") or 0)
        if length > 1_000_000:
            raise ValueError("body too large")
        return json.loads(self.rfile.read(length) or b"{}")

    def _find(self, slug):
        rows, _ = read_tracker()
        for row in rows:
            if row_slug(row) == slug:
                return row
        return None

    # -- routes ------------------------------------------------------------

    def do_GET(self):
        if not self._host_ok():
            return self._error(HTTPStatus.FORBIDDEN, "bad host")
        url = urlparse(self.path)
        parts = [unquote(p) for p in url.path.strip("/").split("/") if p]

        if not parts or parts[0] in ("app", "index.html"):
            return self._static("index.html")
        if parts[0] == "static" and len(parts) == 2:
            return self._static(parts[1])
        if parts[0] != "api":
            return self._error(HTTPStatus.NOT_FOUND, "not found")

        route = parts[1:]
        if route == ["applications"]:
            rows, _ = read_tracker()
            apps = [application_summary(r) for r in rows]
            return self._send(HTTPStatus.OK, {"applications": apps, "statuses": STATUSES, "today": date.today().isoformat()})
        if route == ["opportunities"]:
            # Ranked by /rank but not in the tracker yet: the "To apply" row on the board.
            try:
                data = rank_state.opportunities(rank_state.STATE, TRACKER, date.today())
            except (OSError, ValueError, SystemExit) as err:  # load_state exits on a malformed file
                return self._error(HTTPStatus.INTERNAL_SERVER_ERROR, f"could not read seen_jobs.json: {err}")
            return self._send(HTTPStatus.OK, data)
        if len(route) == 2 and route[0] == "applications":
            row = self._find(route[1])
            if row is None:
                return self._error(HTTPStatus.NOT_FOUND, "no such application")
            return self._send(HTTPStatus.OK, application_detail(row))
        if len(route) == 3 and route[0] == "applications" and route[2] == "claude-prompt":
            # "Copy prompt": the same request Apply with Claude sends, for a session of your own.
            row = self._find(route[1])
            if row is None:
                return self._error(HTTPStatus.NOT_FOUND, "no such application")
            app = application_summary(row)
            prompt = claude_bridge.apply_prompt(app, read_review(ARCHIVE / app["slug"]), headless=False)
            if prompt is None:
                return self._error(HTTPStatus.BAD_REQUEST, "nothing to apply: add comments or notes first")
            return self._send(HTTPStatus.OK, {"prompt": prompt})
        if len(route) == 3 and route[0] == "applications" and route[2] == "package":
            # "Download": the final CV and letter PDFs (and Word files), every language, as one zip.
            row = self._find(route[1])
            if row is None:
                return self._error(HTTPStatus.NOT_FOUND, "no such application")
            built = package(row)
            if built is None:
                return self._error(HTTPStatus.NOT_FOUND, "no compiled PDFs or Word files for this application yet")
            zip_name, data = built
            return self._send(HTTPStatus.OK, data, "application/zip",
                              {"Content-Disposition": f'attachment; filename="{zip_name}"'})
        if route == ["guide"]:
            return self._send(HTTPStatus.OK, parse_interview_guide())
        if route == ["file"]:
            target = (parse_qs(url.query).get("path") or [""])[0]
            return self._file(target)
        if route == ["claude"]:
            return self._send(HTTPStatus.OK, claude_bridge.status())
        if len(route) == 3 and route[:2] == ["claude", "jobs"]:
            job = claude_bridge.get_job(route[2])
            if job is None:
                return self._error(HTTPStatus.NOT_FOUND, "no such job")
            try:
                since = max(0, int((parse_qs(url.query).get("since") or ["0"])[0]))
            except ValueError:
                since = 0
            return self._send(HTTPStatus.OK, {**job.to_json(since), "rate": claude_bridge.rate_limit})
        return self._error(HTTPStatus.NOT_FOUND, "not found")

    def do_POST(self):
        if not (self._host_ok() and self._same_origin()):
            return self._error(HTTPStatus.FORBIDDEN, "cross-origin write refused")
        parts = [unquote(p) for p in urlparse(self.path).path.strip("/").split("/") if p]
        if len(parts) == 5 and parts[:3] == ["api", "claude", "jobs"] and parts[4] == "cancel":
            try:
                self._json_body()
            except ValueError as exc:
                return self._error(HTTPStatus.BAD_REQUEST, str(exc))
            job = claude_bridge.get_job(parts[3])
            if job is None:
                return self._error(HTTPStatus.NOT_FOUND, "no such job")
            job.cancel()
            return self._send(HTTPStatus.OK, job.summary())
        if len(parts) == 5 and parts[:3] == ["api", "claude", "jobs"] and parts[4] == "permission-request":
            return self._permission_request(parts[3])
        if len(parts) == 6 and parts[:3] == ["api", "claude", "jobs"] and parts[4] == "permissions":
            try:
                body = self._json_body()
            except ValueError as exc:
                return self._error(HTTPStatus.BAD_REQUEST, str(exc))
            job = claude_bridge.get_job(parts[3])
            if job is None:
                return self._error(HTTPStatus.NOT_FOUND, "no such job")
            try:
                answered = job.answer(parts[5], body.get("decision"))
            except ValueError as exc:
                return self._error(HTTPStatus.BAD_REQUEST, str(exc))
            if not answered:
                return self._error(HTTPStatus.GONE, "that request was already answered or has expired")
            return self._send(HTTPStatus.OK, {"ok": True})
        if len(parts) == 4 and parts[:2] == ["api", "opportunities"] and parts[3] == "skip":
            try:
                self._json_body()
            except ValueError as exc:
                return self._error(HTTPStatus.BAD_REQUEST, str(exc))
            try:
                with _write_lock:
                    rank_state.skip(rank_state.STATE, parts[2])
            except KeyError:
                return self._error(HTTPStatus.NOT_FOUND, "no such job in seen_jobs.json")
            except ValueError as exc:
                return self._error(HTTPStatus.CONFLICT, str(exc))
            except (OSError, SystemExit) as err:  # load_state exits on a malformed file
                return self._error(HTTPStatus.INTERNAL_SERVER_ERROR, f"could not write seen_jobs.json: {err}")
            return self._send(HTTPStatus.OK, {"key": parts[2], "status": "skipped"})
        if len(parts) != 4 or parts[:2] != ["api", "applications"]:
            return self._error(HTTPStatus.NOT_FOUND, "not found")
        slug, action = parts[2], parts[3]
        try:
            body = self._json_body()
        except ValueError as exc:
            return self._error(HTTPStatus.BAD_REQUEST, str(exc))
        row = self._find(slug)
        if row is None:
            return self._error(HTTPStatus.NOT_FOUND, "no such application")
        folder = ARCHIVE / slug

        if action in ("claude-feedback", "claude-apply"):
            return self._claude(action, row, folder, body)

        if action == "status":
            try:
                status = set_status(slug, body.get("status", ""))
            except ValueError as exc:
                return self._error(HTTPStatus.BAD_REQUEST, str(exc))
            except KeyError:
                return self._error(HTTPStatus.CONFLICT, "slug matches zero or several tracker rows")
            return self._send(HTTPStatus.OK, {"status": status, "bucket": bucket(status)})

        if action == "review":
            # Notes per document version, stored under its id (cv, cv_nl, cover_letter, ...).
            # A body with only cv/cover_letter fields is the single-version form.
            notes = body.get("notes")
            if not isinstance(notes, dict):
                notes = {k: body[k] for k in ("cv", "cover_letter") if k in body}
            ids = {"cv", "cover_letter", *(v["id"] for v in doc_files(row, slug)["variants"])}
            with _write_lock:
                # Merge, so saving the notes never drops the comments made on the documents.
                review = read_review(folder)
                review.update({k: str(v)[:20000] for k, v in notes.items() if k in ids})
                review.update({
                    "checklist": {str(k)[:80]: bool(v) for k, v in dict(body.get("checklist") or {}).items()},
                    "updated": datetime.now().isoformat(timespec="seconds"),
                })
                write_json(folder / "review_notes.json", review)
            return self._send(HTTPStatus.OK, review)

        if action == "comments":
            try:
                comments = update_comments(folder, body, comment_docs(doc_files(row, slug)))
            except ValueError as exc:
                return self._error(HTTPStatus.BAD_REQUEST, str(exc))
            except KeyError:
                return self._error(HTTPStatus.NOT_FOUND, "no such comment")
            return self._send(HTTPStatus.OK, {"comments": comments})

        if action == "practice":
            try:
                rating = int(body.get("rating"))
            except (TypeError, ValueError):
                rating = 0
            if rating not in (1, 2, 3):
                return self._error(HTTPStatus.BAD_REQUEST, "rating must be 1, 2 or 3")
            entry = {
                "ts": datetime.now().isoformat(timespec="seconds"),
                "question_id": str(body.get("question_id", ""))[:120],
                "question": str(body.get("question", ""))[:600],
                "rating": rating,
                "seconds": max(0, int(body.get("seconds") or 0)),
                "answer": str(body.get("answer", ""))[:20000],
            }
            feedback = str(body.get("feedback") or "").strip()[:20000]
            if feedback:
                entry["feedback"] = feedback
            with _write_lock:
                log = read_json(folder / "practice_log.json", [])
                if not isinstance(log, list):
                    log = []
                log.append(entry)
                write_json(folder / "practice_log.json", log)
            return self._send(HTTPStatus.OK, {"entry": entry, "practice": practice_summary(log)})

        return self._error(HTTPStatus.NOT_FOUND, "not found")

    def _claude(self, action, row, folder, body):
        """Start a headless Claude Code job. The prompt is built here from files on disk;
        the request only picks the question and carries the practice answer."""
        app = application_summary(row)
        sent = set()
        if action == "claude-feedback":
            bank = read_json(folder / "interview_questions.json", None)
            questions = bank.get("questions", []) if isinstance(bank, dict) else []
            qid = str(body.get("question_id", ""))
            question = next((q for q in questions if isinstance(q, dict) and q.get("id") == qid), None)
            if question is None:
                return self._error(HTTPStatus.NOT_FOUND, "no such question in the bank")
            try:
                seconds = max(0, int(body.get("seconds") or 0))
            except (TypeError, ValueError):
                seconds = 0
            kind, title = "feedback", f"Feedback: {question.get('question', '')[:80]}"
            prompt = claude_bridge.feedback_prompt(app, question, str(body.get("answer", ""))[:20000], seconds)
        else:
            kind, title = "apply", f"Apply review notes: {app['company']}"
            if not any(v.get("tex") for v in app["docs"]["variants"]):
                return self._error(HTTPStatus.BAD_REQUEST, "no LaTeX source found for this application")
            review = read_review(folder)
            prompt = claude_bridge.apply_prompt(app, review)
            if prompt is None:
                return self._error(HTTPStatus.BAD_REQUEST, "nothing to apply: add comments or notes first")
            sent = {c["id"] for c in claude_bridge.open_comments(review) if c.get("id")}
        on_done = None
        if kind == "apply" and sent:
            def on_done(job):
                # Resolve only comments that were in this request and are still open.
                if job.applied is None:
                    job._add("warn", "Claude's report didn't list the comments it applied, so none were marked resolved")
                    return
                n = mark_applied(folder, set(job.applied) & sent, job.id)
                job._add("perm", f"Marked {n} comment{'' if n == 1 else 's'} as applied by Claude (reopen any in the Resolved list)")
        try:
            ui_url = f"http://127.0.0.1:{self.server.server_address[1]}"
            job = claude_bridge.start(kind, app["slug"], title, prompt, ROOT, ui_url, on_done)
        except FileNotFoundError as exc:
            return self._error(HTTPStatus.SERVICE_UNAVAILABLE, str(exc))
        except claude_bridge.Busy as exc:
            return self._send(HTTPStatus.CONFLICT, {"error": "a Claude job is already running", "job": exc.job.summary()})
        except OSError as exc:
            return self._error(HTTPStatus.INTERNAL_SERVER_ERROR, f"could not start claude: {exc}")
        return self._send(HTTPStatus.ACCEPTED, job.summary())

    def _permission_request(self, job_id):
        """From the job's permission helper only (per-job token): holds the request
        until the user answers on the Apply panel or the timeout denies it."""
        job = claude_bridge.get_job(job_id)
        if job is None or not job.token_ok(self.headers.get("X-Job-Token")):
            return self._error(HTTPStatus.FORBIDDEN, "unknown job or token")
        try:
            body = self._json_body()
        except ValueError as exc:
            return self._error(HTTPStatus.BAD_REQUEST, str(exc))
        data = body.get("input") if isinstance(body.get("input"), dict) else {}
        decision = job.request_permission(str(body.get("tool_name", ""))[:100], data)
        return self._send(HTTPStatus.OK, decision)

    def _static(self, name):
        path = (STATIC / name).resolve()
        if path.parent != STATIC.resolve() or not path.is_file() or path.suffix not in STATIC_TYPES:
            return self._error(HTTPStatus.NOT_FOUND, "not found")
        self._send(HTTPStatus.OK, path.read_bytes(), STATIC_TYPES[path.suffix])

    def _file(self, target):
        path = (ROOT / target).resolve()
        allowed = any(path.is_relative_to((ROOT / d).resolve()) for d in SERVABLE_DIRS)
        if not allowed or not path.is_file() or path.suffix.lower() not in SERVABLE_TYPES:
            return self._error(HTTPStatus.NOT_FOUND, "not found")
        self._send(
            HTTPStatus.OK, path.read_bytes(), SERVABLE_TYPES[path.suffix.lower()],
            {"Content-Disposition": f'inline; filename="{path.name}"'},
        )


def main(argv=None):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true", help="do not open a browser tab")
    args = parser.parse_args(argv)

    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    url = f"http://127.0.0.1:{args.port}/"
    print(f"Job search UI on {url}  (Ctrl+C to stop)", flush=True)
    if not args.no_browser:
        threading.Timer(0.5, webbrowser.open, (url,)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
