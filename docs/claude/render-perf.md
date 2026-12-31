# Render and open-time performance

Split out of `CLAUDE.md` (its former Repo Layout section) on 2026-12-19, text unchanged. Read this file before touching reader diagram drawing, render-time and edit-page render perf.

**Reader diagrams are drawn at render time (open-time perf).** The reader page ships no
WaveDrom or Mermaid engine: `bakeWaveDromBody(` draws every ```` ```wavedrom ```` fence in Node
with the engine's own `renderAny` (same index / `notFirstSignal` / `notFirstAssign` as `WaveDrom.ProcessAll` (wavedrom 3.11), sources
parsed by `waveCodec.parseSource`, never eval'd), and `bakeMermaidHtml(` draws every mermaid host
light and dark in the bake Chromium (the drawio browser), light in the host, dark in a
`<template data-md2doc-mermaid-dark>` after it; `lib/theme/runtime.js` swaps the two as markup
(`bakedMermaid`). Either one falls back to the old in-browser drawing (engine embedded) when it
cannot bake: a source the codec cannot read, `WAVEDROM_JS` / `WAVEDROM_SKIN_JS` set, no Chromium
(`[WARN] mermaid not pre-rendered`). Edit mode: WaveDrom stays live; Mermaid is baked too since
v3.30.0 when the server is built with `mermaidBake` (below), and the diagram panel's preview stays
live (`renderMermaid`). `test/diagram-load-perf.test.js` (`test:browser`) holds the open-time budget
and the parity with the live drawing.

**Render-time perf (v3.23.0).** Four rules the speed depends on; each has a test.
- *draw.io and Visio*: `lib/drawio.js` keeps ONE viewer page per browser (`viewerPageEntry(`, plus one
  importer page when a document has a `.vsdx`: `bakeVsdxSvg(` turns it into an mxfile there, `lib/vsdx.js`
  reads the zip and page list in Node, `test/vsdx.test.js`; both pages are offline; diagrams drawn one
  after another, the `.mxgraph` element removed after each, the page dropped if it crashed, replaced
  after `VIEWER_PAGE_RECYCLE` diagrams), and `renderMarkdown` bakes each distinct `.drawio` text once
  per render through a memo (`createSvgMemo(`, keyed by SHA-256; `html` and `bodyHtml` share it).
  A caller may pass `opts.drawioMemo` and `opts.browserRef`; a render never closes a browser it was
  handed. `test/drawio.test.js` holds byte-identical SVGs from a reused page and the bake counts
  (`drawio.stats()`).
- *Editor server*: one session memo and one bake browser (`createBakeBrowser(` in `lib/md2doc.js`:
  kept open while idle, closed with the server, relaunched after `disconnected`) for every
  `renderEdit(` (GET /edit/:id and /api/render). Launched with puppeteer's signal handlers OFF
  (its SIGTERM / SIGHUP handler closes the browser and does not exit; its SIGINT one exits 130 ahead
  of cli.js): `SESSION_SIGNALS` kills Chromium and re-raises a signal nothing else listens for, so
  `kill <pid>` still ends `md2doc --edit` (row in `test/cli-edit.test.js`). The staleness heartbeat is untouched (each render
  still stamps every referenced file; an edited `.drawio` is a new key). `prerender: true` (only
  `lib/editor/cli.js` passes it) renders each file right after listen; the FIRST GET takes it only
  when mtime, SHA-256 and every referenced `.drawio` stamp are unchanged and it is under 30 s old
  (`takePrerender(`). Rows in `test/editor-server.test.js`.
- *Edit page*: `alignGutterTops(` in `client.js` measures every block, then writes every
  `--ed-pair-top` (read/write interleaved forced one layout per block).
  `test/editor-layout-perf.test.js` (Chromium, `test:browser` and `test:browser:perf`) bounds
  LayoutCount at open on ~1,000 blocks.
- *PDF*: `printPdf(` sleeps `DIAGRAM_RENDER_WAIT_MS` only when the HTML still has a
  `data-md2doc-diagram-engine` script (a fallback page); otherwise fonts + two frames.
  `test/cli-pdf.test.js` (in `npm test`) compares the PDF with one printed after the old 2.5 s sleep,
  dates, `/ID` and Chromium's `(nodeNNN)` structure ids blanked (those count DOM nodes the renderer
  made, so they move with whatever else ran in that browser).

**Edit-page render perf (v3.30.0).** Four rules; each has a test.
- *Delta answers*: `POST /api/render` numbers each answer (`render`); a body naming one the server
  still keeps (`base`, the last `RENDERS_KEPT` = 8 per file, `keepRender(`) is answered
  `{ render, base, delta }` (`lib/editor/render-delta.js`: prefix / suffix / middle of parts, blocks
  and the TOC's sections, a kept suffix part's `data-block-id` moved by `idDelta`, a kept block's lines
  by `lineDelta`). The server sends a delta only after `decodesTo(` proved it decodes to the render
  exactly; anything else is the full `{ parts, blocks, toc, render }`. `resolveRenderAnswer(`
  (`page/render-request.js`) decodes against the base that request sent (`renderState.base`, a `snapshot(`
  the editor never touches) and asks again without a base if a decode ever fails; everything after it reads
  the full `j` as before. The draw.io refresh's own `/api/render` sends no base. Rows: `render-delta.test.js`
  (in `npm test`), the delta row of `editor-server.test.js`, `v3300 delta` in `editor-click`.
- *partsOnly*: `/api/render` renders with `partsOnly` (`renderEdit(…, true)`), which returns right after
  the edit-mode parts, blocks, drawioRefs and TOC are built (`if (opts.editMode && opts.partsOnly)`):
  the reader page around them was 4.7 MB built, baked and themed per commit, then thrown away. GET /edit
  still renders the page. Also per render: `footnoteDefLineStart(` (spec-syntax.js) replaces a regex
  marked's paragraph `start()` ran over the whole rest of the document, and `dotSvgMemo` lays each distinct
  dot source out once per process.
- *Gap extras*: `patchableDom(` (`page/render-apply.js`, like `applyPatch(`) lets a patch through when `.content` holds, besides the last render's
  blocks, the transient being committed or a paragraph's or list item's split-off half (id-less children that each
  forced a full redraw, ~0.5–2.4 s on a spec) and every such child sits inside the span the patch replaces
  (`cover(` in `patchmap.js` grows it by up to 3 kept blocks a side: words typed at the start of a split's right
  half read as a block put in before it); `applyPatch(`'s `extras` are removed with the span (`transient = null` for the
  transient), exactly what the full redraw's innerHTML did to them. A clone, a
  moved or a missing block still fall back. Rows: `v3300 split` / `v3300 transient` in `editor-click`,
  the `v3.30.0 diff renders` journey scenario.
  Measured on the 2,553-block spec fixture: words and Enter, again and again, 2.0–2.4 s an Enter before `cover(`, 0.5 s
  after (a plain 2,500-block document 0.7–0.9 s, then 0.2 s).
- *Not done: the first commit after an open* is still a full redraw (0.9 s and 2 s on those two: ~0.3 s layout, the
  rest arming every block), because `renderState.drawnParts` is then read off the DOM and is not the server's own strings
  (`renderState.partsAreSeeded`). What it would take: after the load, while the page is idle and nothing was committed, ask
  `/api/render` for the parts of `ED.lines`, keep them with `renderState.drawParts(` when their count and ids match the DOM, which
  clears the flag. It removes the "first commit is always full" property that the journey suite's primed / unprimed axis
  is built on, so those scenarios need their own way to force a full redraw first.
- *Baked Mermaid on the edit page*: with `createEditorServer({ mermaidBake: true })` (only
  `lib/editor/cli.js` passes it, like `prerender`; tests that want it pass it, `mermaidBakeWait` draws
  before answering), `renderMarkdown`'s edit-mode loop hands its mermaid jobs to `bakeEditMermaidParts(`:
  `lib/mermaid-bake.js` draws each distinct source light and dark on ONE page per bake browser (the draw.io
  viewer page's pattern) and keeps it in the session memo. A miss is drawn in the BACKGROUND (an open never
  waits for Chromium to start; a commit waits once the page is up, `memo.warm`); a host already drawn
  becomes the reader's markup (light in the host, dark in `<template data-md2doc-mermaid-dark>`,
  `data-md2doc-baked`, `data-md2doc-src`), and when every host is, the page ships no engine.
  `takePrerender(` renders afresh when its prerender's pending diagrams have all landed since.
  `lib/theme/runtime.js`'s `adoptMermaids(` takes a baked fresh host's two renders from its markup
  (`bakedPair(`, remembered by source: the diagram panel's cancel restores a copy taken while dark) and
  `__md2docThemeMermaid` needs no engine for them; `__md2docInitDiagrams` asks it first, and
  `ensureDiagramEngines(` loads the engine only for a `.mermaid:not([data-md2doc-baked])`. Rows: the
  `v3300 mermaid` checks in `editor-click`, `test/editor-render-perf.test.js` (`test:browser` and
  `test:browser:perf`: the spec commit's delta size, patch and key-to-drawn budget, and the 10-diagram full
  redraw drawing nothing in the page).

**The reader page carries nothing it does not use** (`slimReaderPage(` in `lib/reader-slim.js`, called right after
`applyReaderTheme(` in `renderMarkdown`; never for `opts.editMode`). The reader and the edit page share one
stylesheet in the template, so the finished reader page loses the rules whose selector needs an `.ed-` class or a
`data-ed-` attribute, the `ed-*` / `wave-*` colours no kept rule reads, the CSS comments and the whole-line `//`
comments of its scripts. Measured on an empty document: 328,691 bytes before, 174,479 after; `docs/readme/demo.md`
830,450 to 673,107. So a comment in the template or in `lib/theme/runtime.js` costs a reader nothing, a rule for the
edit page must name an `.ed-` class or a `data-ed-` attribute, and a test that looks for an edit-page rule or a comment
renders with `editMode: true`. `test/reader-slim.test.js`: the scripts minify to the same programs, every other rule
is kept in order, and light, dark, phone and print are the same pixels.
