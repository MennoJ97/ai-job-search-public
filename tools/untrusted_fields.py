#!/usr/bin/env python3
"""Neutralise remote-derived free text before it is stored or shown to a model.

seen_jobs.json keeps a handful of free-text fields that come, directly or
through a scoring agent's paraphrase, from third-party pages: a posting's
title, company and location (scrape_state), and the scoring agent's
strengths/gaps bullets, language note, guard line and fetch-error reason
(rank_state). /scrape and /rank print those fields back into the model's
context on every later run, so a field that carries prompt-shaped text is a
standing injection vector - the posting body passes posting_guard once, but
the stored fields were never re-checked.

`clean_field` is applied on write (store/apply) and again on read (every row
the tools project), so entries written before this module existed are covered
too. It:

- strips invisible characters (zero-width, bidi overrides, tag characters)
  with posting_guard's own `clean_text`;
- replaces control characters, drops HTML tags and backticks, and folds all
  whitespace to single spaces, so a field can never start a fake
  "system:" / "assistant:" line or close a code fence;
- replaces URLs with a placeholder (a stored field has no business carrying a
  link the model might follow; the posting URL lives in its own field);
- replaces the whole field with REDACTED when posting_guard's instruction
  patterns match, rather than trying to cut the payload out of it;
- caps the length.

The tooling-word pattern (curl/wget/ssh/scp) is left out on purpose: job
titles and requirement bullets name those tools as ordinary skills ("Git,
Linux, SSH"), and one such bullet is not an instruction.

`fetch_error_code` maps a fetch-failure reason to a small fixed vocabulary, so
the retry logic and the report have a machine value that no remote text can
shape.
"""

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from posting_guard import INSTRUCTION_PATTERNS, URL, clean_text  # noqa: E402

REDACTED = "[removed: instruction-like text]"
LINK = "[link removed]"

TITLE_MAX = 200
COMPANY_MAX = 120
LOCATION_MAX = 120
BULLET_MAX = 500
NOTE_MAX = 300

# posting_guard's patterns minus the tooling words: "SSH" or "curl" in a
# requirements bullet or a DevOps title is a skill, not a command.
FIELD_PATTERNS = [p for p in INSTRUCTION_PATTERNS if "curl|wget" not in p.pattern]

CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f]")
HTML_TAG = re.compile(r"<[^<>]{0,200}>")
BACKTICKS = re.compile(r"`+")


def clean_field(value, limit: int):
    """`value` as safe single-line text, REDACTED, or None for a missing value.

    A non-string is stringified first (a hand-edited state file can hold one).
    The result never contains a newline, a control character, an invisible
    character, an HTML tag, a backtick or a URL, and is at most `limit`
    characters long.
    """
    if value is None:
        return None
    text = value if isinstance(value, str) else str(value)
    text, _ = clean_text(text)
    # Scan line by line before folding as well: folding would move a
    # "\nassistant: ..." role line off the line start its pattern anchors on,
    # and a field that tried to open one is injection-shaped either way.
    if any(pattern.search(line) for line in text.splitlines() for pattern in FIELD_PATTERNS):
        return REDACTED
    text = CONTROL.sub(" ", text)
    text = HTML_TAG.sub(" ", text)
    text = BACKTICKS.sub("", text)
    text = URL.sub(LINK, text)
    text = " ".join(text.split())
    if any(pattern.search(text) for pattern in FIELD_PATTERNS):
        return REDACTED
    if len(text) > limit:
        text = text[: limit - 1].rstrip() + "…"
    return text


def clean_bullets(value, limit: int = BULLET_MAX, count: int = 3) -> list[str]:
    """Strengths/gaps as at most `count` cleaned bullets; a bare string is one
    bullet, empty and non-text items are dropped."""
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list):
        return []
    out = []
    for item in value:
        text = clean_field(item, limit)
        if text:
            out.append(text)
    return out[:count]


# Fetch-failure reasons, checked in order: the first match wins. Specific
# causes come before generic status codes because agents often name both
# ("403 because robots.txt blocked the retry").
FETCH_ERROR_CODES = (
    ("robots_blocked", re.compile(r"robots", re.I)),
    ("consent_wall", re.compile(r"consent", re.I)),
    ("login_wall", re.compile(r"login|log in|sign[- ]?in|\b401\b", re.I)),
    ("http_403", re.compile(r"\b403\b|forbidden", re.I)),
    ("http_410", re.compile(r"\b410\b|\bgone\b", re.I)),
    ("not_found", re.compile(r"\b404\b|not[_ ]found|withdrawn|removed", re.I)),
    ("server_error", re.compile(r"\b5\d\d\b|server error", re.I)),
    ("timeout", re.compile(r"\btimed?[ -]?out", re.I)),
    ("app_shell", re.compile(r"app shell|loading|javascript|js[- ]rendered|title only", re.I)),
    ("empty_page", re.compile(r"\bempty\b|unparseable|no (?:posting )?text", re.I)),
    ("no_employer_copy", re.compile(r"no (?:\w+ )?(?:employer|matching|own) (?:copy|posting|page)", re.I)),
)
FETCH_ERROR_VOCAB = tuple(code for code, _ in FETCH_ERROR_CODES) + ("other",)


def fetch_error_code(reason) -> str:
    """One of FETCH_ERROR_VOCAB for a free-text fetch-failure reason."""
    text = str(reason or "")
    for code, pattern in FETCH_ERROR_CODES:
        if pattern.search(text):
            return code
    return "other"
