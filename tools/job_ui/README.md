# Job search UI

A local web app over this workspace: every application and its status, the tailored CV and
cover letter side by side with the posting, and interview practice per application.

```bash
python tools/job_ui/server.py
```

Opens http://127.0.0.1:8765/ (`--port N` to change, `--no-browser` to skip opening a tab).
Stdlib only, no install. It reads the files live, so after `/apply`, `/outcome` or `/interview`
just refresh the page.

## What it shows

| Page | Source |
|------|--------|
| **Applications** board (Drafted / Applied / Interview / Offer / Closed), deadlines, fit | `job_search_tracker.csv` |
| **To apply** row above the board: jobs `/rank` scored 60+ that are not in the tracker yet, best first, with strengths/gaps and a "Copy /apply" button (read-only) | `job_scraper/seen_jobs.json` via `tools/rank_state.py opportunities` |
| **Review documents**: CV and cover letter PDFs in every language version, the archived posting, LaTeX sources (the "LaTeX" switch in a viewer), one at a time or **side by side** (any two, e.g. posting next to CV, or the English CV next to the Dutch one; "Compare with posting" on the Overview opens that pair) | `cv/`, `cover_letters/`, `documents/applications/<slug>/job_posting.md` |
| **Interview prep**: pitch, likely questions with talking points, claims to defend, questions to ask | `documents/applications/<slug>/interview_questions.json` |
| **Practice**: mock interview or drill, timer, dictation (Chrome/Edge), self-rating | same question bank |
| **Interview gym**: STAR stories, tough questions, questions to ask | `.claude/skills/job-application-assistant/07-interview-prep.md` |

## Downloading an application

**⬇ Download PDFs** on an application's Overview gives one zip with its compiled CV and cover
letter PDFs, every language version, named for uploading to a job portal. A Word file next to a
PDF (`cv/main_<slug>.docx`, for recruiters that ask for Word) goes in too, as the same name with
`.docx`, and the button then reads **⬇ Download PDFs + Word**. File names:
`Firstname_Lastname_CV_ACME.pdf`, `Firstname_Lastname_Cover_letter_ACME.pdf`, or with `_EN`/`_NL` when a document
exists in more than one language. The name comes from `- **Name:**` in `CLAUDE.md`, the company
from the tracker row. LaTeX sources, notes and the posting stay out. The button only appears once
there is a PDF or Word file to download.

## What it writes

Only on an explicit action in the page:

- **Status** dropdown → the `status` field of that tracker row (canonical `/outcome` vocabulary only). The rest of the file stays byte-identical.
- **Save review** → `documents/applications/<slug>/review_notes.json`: the notes per document version under its id (`cv`, `cv_nl`, `cover_letter`, ...) and the checklist as `"<id>:<item>": true|false`
- **Comment** (select text in the CV, letter or posting, then click Comment) → the `comments` list in the same `review_notes.json`, saved immediately: `{id, doc, page, quote, prefix, suffix, note, ts}`, plus `only_this: true` when ticked. `doc` is the document id. The quote is the selected text, so Claude can find the exact line in the `.tex` source; `prefix`/`suffix` are the ~40 characters around it, which pick the right occurrence when the phrase appears more than once (in the highlights and for Claude; older comments without them fall back to their page, then the first match). A comment whose quote no longer appears after a recompile is flagged "Text changed".
- **✓ / Reopen** on a comment → `resolved_at` and `resolved_by` (`you` or `claude`) on it, removed again by Reopen. Nothing is deleted.

### Resolved comments

The comment list shows **Open** comments by default, with **Resolved** and **All** one click away;
resolved comments lose their highlight in the Open view and show faint in the others. Open
comments flagged "Text changed" get a **Resolve all** bar: their quote is gone, so they were most
likely dealt with, but they are never resolved without that click. The check covers every
document of the application (each PDF's text is read in the background), not only the one on
screen; without PDF.js (offline) it falls back to the documents on screen.

Apply with Claude sends only the open comments, each with its id, and asks Claude to end its report
with `APPLIED: <ids>`. When the run finishes, the server resolves exactly those comments (`resolved_by:
"claude"`, `resolved_job`), limited to ones that were in the request and are still open; the panel
log says how many. A report without the line marks nothing. **Copy prompt** instead asks the session
you paste it into to mark the comments it applied in `review_notes.json` itself.

### Language versions

A CV or letter can exist in more than one language: next to `cv/main_<slug>.tex` (id `cv`), a
`cv/main_<slug>_<lang>.tex` such as `_nl` (id `cv_nl`), and the same for `cover_letters/cover_<slug>`.
Only real language codes count, so a slug ending in two letters (`..._rd`) is not mistaken for one.
A file's language comes from its suffix, else its `babel` option, else a Dutch/English word count.

With more than one version, every tab, comment, note and checklist is labelled with its
language (CV (EN), CV (NL)), and each version gets its own notes and checklist, plus "Same
content as the other language version" and, for a non-English one, "Headings and boilerplate in
this language". **Apply with Claude** (and **Copy prompt**, which fetches the same request from
`/api/applications/<slug>/claude-prompt`) lists every version and asks Claude to carry content
changes over to the other language versions, written naturally rather than translated word for
word, while wording, grammar and register changes stay where they were made. Tick **This version
only** on a comment to keep it to its own file. Every version is recompiled and checked.
- **Rating a practice answer** → appends to `documents/applications/<slug>/practice_log.json` (with Claude's feedback, if you asked for it)

All three are tracked in this private repo like the other progress files, so commit them when you want them on another machine.

## Claude Code from the page

With [Claude Code](https://claude.com/claude-code) installed and logged in (`claude` on PATH, or the
native installer's `~/.local/bin`), two buttons run it headless (`claude -p`) on your own
subscription, no API key involved (`claude_bridge.py`):

- **Ask Claude for feedback** (Practice) → feedback on the current answer appears under it and is
  saved with your rating (`feedback` in `practice_log.json`). Sonnet, read-only tools. Moving to the
  next question cancels a run still going.
- **Apply with Claude** (Review documents) → saves the review, then applies the comments and notes
  to the CV and letter sources, recompiles both PDFs and runs the Verification Checklist. Progress
  streams into the panel; the PDFs reload when it ends. Edits in `cv/` and `cover_letters/` and
  running `lualatex`, `xelatex`, `tools/verify_pdf.py`, `tools/verify_layout.py` and `pdftotext`
  need no approval. Anything else (a web lookup to verify a company claim, another file, another
  command) appears as a **permission card** on the panel with the exact URL, path or command:
  **Allow once**, **Allow … for this run** (same host, same command prefix or same file; never for
  chained shell commands, and never saved anywhere) or **Deny**. Unanswered cards are denied after
  5 minutes; Cancel denies the open ones.

### Permission guardrails

Some requests never reach a card. Claude Code refuses them by rule (`--disallowedTools`), and
`claude_bridge.hard_denied()` refuses them again server-side:

- git that changes history or discards work: `push`, `commit`, `reset`, `checkout`, `restore`,
  `clean`, `rebase`, `stash`
- `sudo`, recursive `rm`, anything touching `.env`
- edits to `.claude/`, `.github/`, `.git/` or `tools/security_guards.py`
- any file outside the repository, read or write

How it works: `claude_bridge.py` starts the apply run with `--permission-mode default` and
`--permission-prompt-tool mcp__jobui__approve`, served by `permission_mcp.py` (a stdlib MCP server
started for that run only, alongside `--strict-mcp-config`). The helper forwards each request to
`/api/claude/jobs/<id>/permission-request` with a per-job secret token the page never sees, and the
server holds it until your click arrives at `/api/claude/jobs/<id>/permissions/<request>`
(same-origin JSON only). Feedback runs stay read-only with `--permission-mode dontAsk`.

The server builds both prompts from the files on disk; the page only names the application, the
question and your answer. `ANTHROPIC_API_KEY` is removed from the child environment so a key in your
shell can't switch a run to API billing. Runs count toward your Claude usage limits; the page warns
once a limit window passes 75%.

"Copy prompt" next to each button (or the only button, without Claude Code installed) copies the
same request to the clipboard for a Claude Code session of your choice.

## Question banks

`interview_questions.json` per application:

```json
{
  "generated": "YYYY-MM-DD", "company": "...", "role": "...", "pitch": "...",
  "questions": [{"id": "...", "category": "warmup|motivation|technical|behavioral|gap|tough|closing",
                 "question": "...", "why_asked": "...", "talking_points": ["..."],
                 "star": "<### title in 07-interview-prep.md> or null", "pitfalls": ["..."]}],
  "claims_to_defend": [{"claim": "...", "source": "cv|cover_letter", "be_ready_to": "..."}],
  "questions_to_ask": ["..."]
}
```

For a new application, ask Claude Code to write one in this shape from the posting, the submitted
documents and the profile. Company facts in a bank are not web-verified; run `/interview` before a
real round.

## PDF rendering

The CV and cover letter are drawn with PDF.js 3.11.174 (loaded from cdnjs, pinned, with subresource
integrity) so their text can be selected and commented on; the PDFs themselves are read from this
server and never leave the machine. Without internet the viewer falls back to the browser's own PDF
viewer, and commenting on the PDFs is off (the posting can still be commented).

## Safety

Binds to 127.0.0.1. Requests with a foreign `Host` are refused (DNS rebinding), writes need a JSON
body and a same-origin `Origin`, and the file viewer serves only `.pdf/.tex/.md/.txt/.json` from
`cv/`, `cover_letters/` and `documents/applications/`. Posting text and Claude's output are escaped
before display. Starting a Claude run is a write like the others (same-origin JSON only), and its
permissions are fixed server-side per job; only the run's own helper can file permission requests.
