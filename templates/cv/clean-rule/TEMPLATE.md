# Template: clean-rule

- **Type:** CV
- **Source extension:** .tex
- **Engine/toolchain:** lualatex
- **Page limit:** 2 pages
- **Fonts:** Proxima Nova if `fonts/ProximaNova-Regular.otf` and `fonts/ProximaNova-Bold.otf` sit next to the .tex (not bundled: licensed font, not installed on this machine); otherwise TeX Gyre Heros (system font, ships with MiKTeX/TeX Live), which is what the PDFs currently use
- **Class/packages:** article; fontspec, geometry, graphicx, tikz, enumitem, needspace, hyperref (all standard)

## Compile command

    cd cv && rm -f <file>.pdf && mkdir -p build && lualatex -interaction=nonstopmode -output-directory=build <file>.tex && mv build/<file>.pdf ./

## Style rules

- Layout adopted from a reference CV (Oct 2026); only the design was taken, none of its content.
- Header: round-clipped photo (3.3 cm circle) on the left, name at 32 pt bold, then city, phone, email and a `linkedin | github | website` line as literal text (ATS reads it). The photo is `cv/profile.jpg` (800x800 px, scaled from your own portrait); the slot stays empty if the file is missing.
- Body is `\small` on a 10 pt article (about 9 pt), margins 2.4 cm left/right, 1.2 cm top/bottom.
- Every section opens with `\sectionhead{...}`: a full-width 0.6 pt rule, then the title in letter-spaced bold capitals.
- Jobs and degrees use `\entry{Organisation}{Role}{Dates}{Location}`: organisation bold left, dates bold right, role bold on the next line with the location right-aligned in regular weight, then an itemize list. `\entry` includes `\needspace{5\baselineskip}`, so titles never orphan.
- Section order (English): Profile, Core Competencies, Professional Experience, Independent Projects (built with Claude Code), Education, Languages, Publications, References. Dutch: Profiel, Vaardigheden, Werkervaring, Eigen projecten (gebouwd met Claude Code), Opleiding, Talen, Publicaties, Referenties; add `\usepackage[dutch]{babel}`.
- Dates as "Jul 2022 - Jan 2027" (Dutch: "jul 2022 - jan 2027", "heden").
- Independent projects as `\textbf{\href{url}{Name}}: description`. Add a year in brackets only when the projects span different years; when they share one, it adds nothing.
- Write UTF-8 characters directly (ö, ë); lualatex handles them.

## Known pitfalls

- `LetterSpace` in `\sectionhead` must stay at 6 or below: at 8 and up, pdftotext extracts "E D U C AT I O N", so ATS loses the section headings. Re-check with `pdftotext -layout` after any change.
- A Dutch CV runs longer than the English one; if a line spills to page 3, put `\enlargethispage{2-3\baselineskip}` right before the last `\sectionhead`.
- Build the file with Python or the Write tool, not a bash heredoc: in a Python string `"\b"` becomes a backspace character and breaks `\baselineskip`.
