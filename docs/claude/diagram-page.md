# Diagrams on paper and the error box (`lib/diagram-page.js`)

One UMD file (`md2docDiagramPage`), used by Node (`lib/md2doc.js` writes the error box at render time) and inlined
into the page as `<script data-md2doc-diagram-page>` when the page has a diagram or a picture. Guard:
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
  that is never closed; `dotErrorLine(` names the opening quote. No line from the engine → no second line, never a guess.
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
- arrowheads are measured from their `<marker>` (`tipLength(`): a crow's foot with a circle is 35 units long.

**No clean gap** (one box taller than the page): a shorter page if there is a gap further up, else the cut goes through the
box where it has no text. Pictures (`img`, an SVG file included) have no parts: always one page.

**Wide waveform (`foldWave(`).** Only when the type would print under 6pt. `readWave(` reads the drawn svg, `foldsOf(` picks the
cycles (dynamic programming: fewest rows, then even ones, then few labels cut); an arrow may not be crossed. Rows share
the widest row's width so the names stand in one column. **Not folded, shrunk as before**: an arrow no fold can miss,
`reg` / `assign`, `config.marks: false`, and so many lanes that a row at 6pt is taller than a page.

A cut diagram starts on a new page unless it follows a heading, so the page before can end early.
