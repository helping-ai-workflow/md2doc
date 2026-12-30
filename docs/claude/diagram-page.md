# Diagrams on paper and the error box (`lib/diagram-page.js`)

One UMD file (`md2docDiagramPage`), used by Node (`lib/md2doc.js` writes the error box at render time) and inlined
into the page as `<script data-md2doc-diagram-page>` when the page has a diagram host or an `<img>` (`diagramPageTag`; not
for the svg of a heading's button: 36 KB). A baked page has no `uses*` flag left, so a new kind of host goes in that test. Guard:
`test/diagram-page.test.js` (in `npm test`), which reads the page with the print layout on and the printed PDF.

## The error box

`errorHtml(kind, source, line)`: title, 「第 N 行寫法有誤」, the escaped source. CSS `.diagram-error*` in
`lib/md2doc.js`; the red is the token already used for errors, so dark mode follows. Who draws it:

| Engine | At render time | In the page |
|---|---|---|
| Mermaid | `bakeMermaidHtml(` (no dark twin) | `boxErrors(` in `lib/theme/runtime.js` → `boxMermaidErrors(` |
| Graphviz | `bakeGraphviz(`: `<div class="graphviz">` + the box | none (always baked) |
| WaveDrom | none; the script tag carries `data-md2doc-line` | `boxWaveErrors(` after `ProcessAll()`; the edit page's hook calls `boxWaveError(` |

- **The line is the one to change, in the author's own source.** Mermaid removes front matter, `%%{…}%%` and comments
  before it counts, so `mermaidErrorLine(` maps back (`mermaidCleaned(`). Graphviz stops at the end of the file for a quote
  that is never closed; `dotErrorLine(` names the opening quote, also when
  other quotes follow (`strayQuoteLine(`). A parser that stops at the end of the source says nothing: the last opener left
  open is named (`openLine(`, `openBracketLine(`; Mermaid tells it by `hash.expected` holding the closer), else no line.
- **`waveScript(` in `lib/md2doc.js` is the only writer of `<script type="WaveDrom">`.** It turns the `<` of `</script`,
  `<script` and `<!--` into `\u003c` (the same character in a WaveJSON string) and keeps the author's text in
  `data-md2doc-raw`, which the error box shows (`waveSource(`). The waveform editor reads the `.md`, not the tag.
- **Left as they were**: draw.io / Visio (`圖無法渲染：…`: the reason is about a file or a page name, there is no source
  line and the source is not the author's text), math (KaTeX shows the formula in red, inline too), and the message
  under the live preview of the edit page's diagram editor.
- A failed Graphviz is a diagram host on the edit page, so Enter opens the diagram panel, as for Mermaid.

## Paper: `preparePrint()` / `restorePrint()`

They run on `beforeprint` / `afterprint`, which `page.pdf()` fires too, so the PDF, Ctrl+P and the edit page's own print
share one path. Listeners go in at DOMContentLoaded, after the theme runtime's (a dark page is light by then). Every change
is undone from a list (`later(`, `setStyle(`); the test compares the page before and after. A drawing that throws
prints as it did before.

**Tall (`fitTall(`).** Room = `PAGE_H` less the caption, the headings right above and a draw.io page name. One page if the
smallest type stays ≥ 6pt (`MIN_FONT`), else pieces: copies of the svg with a cropped `viewBox`, each on its own page, a
`.print-next` line under all but the last. The original stays at zero size, because markers and gradients are referred to by id.
`obstacles(` gives every text line and shape a cost, `bestCut(` takes the cheapest gap, the lowest of equals:

- text 100000, a box 1000: never cut while there is another place;
- a frame round boxes (subgraph, loop) 10, a line along the cut or an arrowhead 5, a narrow gap 4, right beside a box 2:
  only avoided. The box itself and the 3 units beside it are separate spans, or a Gantt chart's 4-unit gaps close up;
- arrowheads are measured from their `<marker>` (`tipSpans(`), on both sides of the line's end and turned by `orient`: a crow's
  foot with a circle is 35 units long, and a class diagram's triangle starts where its line ends;
- no cut below the top of the last text or shape, and white space under it is worth no page (`drawnEnd(`).

**No clean gap** (one box taller than the page): a shorter page if there is a gap further up, else the cut goes through the
box where it has no text. Pictures (`img`, an SVG file included) have no parts and are never cut in gaps: one
page when that takes 0.5 of their size or more, else left as they are, to run over pages. **In a table cell** nothing is cut
or folded (a table row does not break, and one taller than a page is printed over what follows): shrunk to the page.

**Wide waveform (`foldWave(`).** Only when the type would print under 6pt. `readWave(` reads the drawn svg, `foldsOf(` picks the
cycles (dynamic programming: fewest rows, then even ones, then few labels cut); an arrow may not be crossed. A label a fold
cuts is written in each row that holds all of it, or shortened once (`shorten(`). Rows share the widest row's width so the
names stand in one column. **Not folded, shrunk as before**: an arrow no fold can miss,
`reg` / `assign`, `config.marks: false`, and so many lanes that a row at 6pt is taller than a page.

The folded original's groups are `display: none`, only its skin is needed: laid out and tagged twice, a document with 14
wide waveforms took 5.5 s to print, 3.5 s now (3.4 s before folding; `preparePrint()` itself is 0.35 s of it).

**A4 upright is assumed** (`PAGE_W`, `PAGE_H`): `beforeprint` is not told the paper. On Ctrl+P with landscape or a smaller
sheet the pieces do not fit it. `@page { size: A4 portrait }` was measured and left out: `--pdf` does not change, but Ctrl+P
then ignores the reader's own choice of Letter or landscape.

A cut diagram starts on a new page unless it follows a heading, so the page before can end early.
