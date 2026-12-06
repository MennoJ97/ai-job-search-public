# Template: clean-rule

- **Type:** Cover letter
- **Source extension:** .tex
- **Engine/toolchain:** xelatex
- **Page limit:** 1 page
- **Fonts:** Proxima Nova if `fonts/ProximaNova-Regular.otf` and `fonts/ProximaNova-Bold.otf` sit next to the .tex (not bundled: licensed font, not installed on this machine); otherwise TeX Gyre Heros (system font, ships with MiKTeX/TeX Live), which is what the PDFs currently use
- **Class/packages:** article; fontspec, geometry, enumitem, hyperref (all standard). Does not use cover.cls.

## Compile command

    cd cover_letters && rm -f <file>.pdf && mkdir -p build && xelatex -interaction=nonstopmode -output-directory=build <file>.tex && mv build/<file>.pdf ./

## Style rules

- Matches the clean-rule CV in font and rules, with a `\small` body on a 10 pt article. Unlike the CV, the name is not a large display heading: a 32 pt name looks odd on a letter (Oct 2026).
- Header: name (bold, 12 pt), phone and email as one block on the left; recipient (company) and date in bold on the right; a full-width 0.6 pt rule underneath. No photo on the letter.
- Body paragraphs are separated by `\parskip` 9 pt (no indents, no `\lettercontent`). Bullets are a plain `itemize` in the body, so they use the body font automatically (the cover.cls Raleway workaround is not needed).
- Sign-off is the closing phrase, `\\`, then the name, left-aligned.
- English date "25 October 2026". Dutch: "Utrecht, 25 oktober 2026", and a bold "Betreft:" line opens the body.
- Salutation follows `06-cover-letter-templates.md` (recruiter-only contact: "Dear hiring manager," in lower case / Dutch "Beste lezer,").

## Known pitfalls

- None recorded. The 1-page limit leaves room to spare at about 450 words, so check that the letter has not grown beyond what the CV supports rather than padding it.
