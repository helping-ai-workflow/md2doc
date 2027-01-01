# Edit server and export

Split out of `CLAUDE.md` (its former Repo Layout section) on 2026-12-19, text unchanged. Read this file before touching the edit server's token and CSP, 匯出, `/api/preview` versus `/api/render`.

**The edit server's session token and CSP (v3.22.1).** `createEditorServer` mints a random token per
session. `urlFor(` returns `/edit/<i>?t=<token>` (what cli.js prints and opens, what the Windows
launcher reads from the log); GET of that URL answers 302 to the clean `/edit/<i>` with an HttpOnly
SameSite=Strict cookie `md2doc-<port>=<token>`, and every other request without that cookie is 403
(`sendForbidden(`). A browser (Playwright, puppeteer) needs nothing: `page.goto(srv.urlFor(…))`
follows the redirect. A node-side client must send the cookie: in-process test helpers use
`sessionCookieFor(port)` (or `srv.cookie` with `srv.pageUrlFor(…)`), out-of-process ones
(cli-edit, windows-bundle, `windows/smoke.js`, `windows/wsl-smoke.js`) take the token from the printed
URL. The edit page is served with `editPageCsp(` (`script-src 'nonce-…' 'strict-dynamic'`, no
`unsafe-inline`, no `unsafe-eval`): every script md2doc injects carries the nonce, the template's own
get it from `nonceOwnScripts(` in `lib/page-nonce.js` (everything outside `<main class="content">`, found by its exact
template anchors), and the document's own HTML never does. So a new inline `<script>` on the edit page
must go through the inject list or the template (outside `<main>`), never an inline `on…=` attribute,
and nothing may `eval`: edit mode draws WaveDrom with `md2docWaveNoEval` (the codec's
`parseSource`) instead of `ProcessAll`. `test/editor-click.test.js`'s `csp:` checks count the violations.

**Opening the edit URL on WSL (v3.40.1).** `resolveViewerCommand(` in `lib/editor/open.js` gives a URL to
`rundll32.exe url.dll,FileProtocolHandler`, never to `explorer.exe`, which opens a folder when the URL
has a `=` (every edit URL's `?t=`). File paths still go to `explorer.exe`. When the edit URL's shape
changes, `windows/wsl-smoke.js`'s "tokened edit URL reaches the default browser" is the check that
tries it for real; `test/open-viewer.test.js` only pins the command.

**匯出 (v3.26.0).** The toolbar's `export` button (right after `save`, before the first separator;
`toggleToolbarExportMenu(` in `lib/editor/page/export-menu.js`, the H▾ menu's own `toolbarMenuEl` machinery) posts the
page's text, as `/api/render` does, to `POST /api/export` `{ fileId, format: 'pdf'|'html', text, temp? }`.
An open edit commits first and nothing is saved. `lib/editor/export.js` (`function runExport(`) renders
it in a CHILD process, `node lib/md2doc.js <doc.md> <tmp out> --stdin` (the CLI's own render and
`printPdf(`), so a long PDF never blocks the server's event loop, then copies the result beside the
.md (or into `<tmpdir>/md2doc-export/` with `temp: true`) and classifies the copy's fs error:
`busy` (EBUSY; EPERM / EACCES on an existing file on Windows: a PDF reader holds it, 409),
`unwritable` (403), a child exit 3 (`EXIT_NO_BROWSER`, `printPdf` could not start a browser) is
`no-browser` (503). `POST /api/export-open` `{ id, what: 'file'|'folder' }` opens only a file this
server exported (by the id `/api/export` or `/api/compare/export` answered; the latter's child gets `--page`, a finished page: [compare.md](compare.md)): `openViewer` / `revealInFolder` (`lib/editor/open.js`,
Explorer `/select,` on Windows). `exportHooks` on `createEditorServer` are the test seams (copyFile,
spawnChild, tempRoot, openFile, reveal). The PDF itself (CLI and 匯出 alike): `printPdf(` runs
`PRINT_EXTRAS_FN` in the page first (inserts the contents page `nav.ptoc` for ≥ 3 H2–H4, reads the
footer's title and 版本), then prints with `pdfFooterTemplate(` (`#57606a` literal: Chromium's
header/footer page reads no stylesheet). `<title>` is `firstH1Text(` of the body, else the file stem.
The edit page's `@media print` hides `CAPTURE_HIDE_READER` + `CAPTURE_HIDE_EDITOR`, the same two
lists the screenshot-mode rules are generated from (`captureHideRule(`): add a control to the list,
not to one of the rules. `test/cli-pdf.test.js` reads PDFs with `pdftotext` / `pdfinfo`
(poppler-utils; `ci.yml` installs it for the `main` group). `page.pdf` runs with `tagged: true, outline: true`:
Chromium writes the structure tree and an outline with one bookmark per heading (H1–H6, the contents
page's own 目錄 H2 included), nested by level. `pdfStructureChecks(` in cli-pdf reads the outline
straight from the file (Skia writes outline items as plain objects) and `pdfinfo -struct`; drop either
option and it fails.

**Nothing is cut off on paper.** On screen a wide table, code line or formula scrolls; on paper it lost its right
end. Code wraps and drawings shrink in the reader's `@media print`; tables and `.katex-display` are measured by
`fitForPrint(` in the reader runtime, at `beforeprint` (Ctrl+P and `page.pdf()` both fire it), and put back at
`afterprint`: long cells wrap (`print-fit` / `print-long`), then the table shrinks (`zoom`, not under
`PRINT_MIN_ZOOM`), then words break (`print-break`). The width measured against is A4's, `PRINT_COL_PX`: change it
with `printPdf(`'s margins. `pdfNothingCutOff(` in cli-pdf holds a marker at the end of each. A diagram taller
than a page and a waveform wider than one are laid out by `lib/diagram-page.js` ([its notes](diagram-page.md)); still
small: any other very wide diagram.

**What the PDF leaves out or adds.** Every page of a multi-page `.drawio` / Visio picture is printed, each under its name
(`data-page-name`, print CSS), and shrinks to share one sheet of paper with it, or is cut over pages when that would put its type under 6pt; a relative, `//`, `file:` or drive link is plain text on paper (`linkSurvivesPrint(` in the
reader runtime, undone on `afterprint`), so no `file:///` path of the author's machine gets in; the Author property comes
from the document's own metadata (`withPdfAuthor(`). `test/cli-pdf.test.js` reads each from a real PDF.

**What the CLI says about a mistake** is `lib/cli-errors.js`: one line with the path and the next step. The render
child prints it and exits `EXIT_FILE` (4), and `bin/md2doc.js` then exits 1 without a second line. An error that is not a
user's mistake keeps its stack.

**`/api/preview` is not `/api/render`.** `POST /api/render` re-renders the document with
`renderMarkdown` and records its draw.io references with `trackDrawioRefs` (the staleness
heartbeat reads them). `POST /api/preview` (v3.17.0) serves the diagram panel's live Graphviz
preview of a source that is not saved yet, so it is stateless: it calls `renderDotSvg` only
(since v3.17.3 in a worker thread, `lib/editor/dot-preview.js` / `lib/editor/dot-worker.js`),
never `renderMarkdown` and never `trackDrawioRefs`, and it answers 200 `{svg}`, 422 `{error}`
(the engine's first line), 500 `{error}` (the worker died) or 400 / 403 / 415. Do not route a preview through `/api/render`:
that would record an unsaved source's references and re-render the whole document on every keystroke.
Mermaid previews never reach the server (`md2docTheme.renderMermaid` in the page).

⚠ **Both closing-tag anchors above have the same trap: the one you want is the
LAST occurrence inside its region, never the first hit `grep` prints.** "to its
`</style>`" and "to its `</script>`" are descriptions, not recipes — grep for
either one, take the first hit, and you land thousands of lines from the region.
The two tags are NOT symmetric about WHERE the decoy sits, which is why they are
spelled out separately rather than under one sentence.

- `</script>` — `grep -n '</script>' lib/md2doc.js` prints **nine** lines in
  v3.31.0: **138, 178, 1790, 2293, 2464, 6091, 6104, 8788, 9219** (line 2293 holds
  two, so it is ten occurrences; `grep -n` counts lines). First-hit readers land on
  **138**, inside `inlineScriptTag`. **6104 is the seventh line, not the first**: it
  is `<script id="reader-section-data" …>…</script>`, a one-line JSON data tag that
  opens AND closes between the `<!-- Reader runtime -->` marker (6103) and the
  runtime's own `<script>` at 6105 — i.e. the decoy that sits INSIDE the region you
  are aiming at, which is a different hazard from the one grep hands you first. The
  runtime's own is the LAST `</script>` before `</body>` (8789), NOT the last in the
  file: 9219 is a string in `bakeWaveDromBody(`. Or anchor on `})();` + `</script>`
  at 8787–8788. (v3.6.0 measured seven lines: 112, 153, 1007, 1364, 3973, 3986, 5897.)
- `</style>` — here the first hit IS the decoy, and that asymmetry is the point.
  `grep -n '</style>'` prints **three** lines in v3.31.0, **199**, **6053** and
  **9277**. Line 199 is `` return `<style data-md2doc-math>${css}</style>`; `` inside
  the KaTeX CSS inliner, **5854 lines** before the real one; 9277 is the Mermaid
  bake page's `setContent` string in `renderMermaidSvgs(`. The real one is the LAST
  `</style>` before the template's `</head>` (6055; the other `</head>`, 9277, is
  that same bake string). `<style` (no slash) matches five lines: 199, 3375, 7590,
  8630, 9276, of which 7590 and 8630 are prose in comments and 199 / 9276 the two
  decoys. (v3.6.0 measured two `</style>` lines, 174 and 3935, and four `<style`.)

Recipe for both: **last occurrence before the enclosing close tag**, never the
first occurrence in the file.

CLI entry point: `bin/md2doc.js`. Shells out to `lib/md2doc.js` once per input, handing it every
output of that input (`node lib/md2doc.js in.md out.html out.pdf --list-outputs`; one render, the PDF
printed in the render's own browser; before v3.23.0 it was once per `(input, format)` pair).

**A picked file that is already in the folder is referenced, not copied (v3.43.0).** The browser never tells the page a
file's path, so `POST /api/asset` looks for the same bytes and name under the document's folder (another name only in
`assets/`, where an earlier copy may be `a-2.png`; `lib/editor/find-asset.js`, breadth
first, `assets/` first, bounded in entries and time; hidden folders, `node_modules` and links skipped) and answers
`{ path, reused: true }`. A reused file leaves `writtenAssets`, so `DELETE /api/asset` cannot take it back. The draw.io starter
sends `fresh: true` (two untouched starters are byte-equal and must stay two files). Tests that upload a picture beside an
equal one use `PNG_160_NEW`.

Tests live in `test/` — `md2doc.test.js` (renderer), `images.test.js` (image assets), `scroll-anchor.test.js` (zoom/resize reading position), `lightbox.test.js` (diagram popup), `cli.test.js`, `code-operator.test.js`, `highlight.test.js` (syntax colour), `code-edit.test.js` (the in-place code edit's pure core, `lib/editor/code-edit.js`), `theme-runtime.test.js` (`lib/theme/runtime.js` in a vm: the order of Mermaid renders on its serial chain); mostly regex assertions against rendered HTML. `editor-click.test.js` is the edit page's click-through check (Playwright, Chromium + WebKit, part of `test:browser`; the two IME checks run in Chromium only, `opts.engines`, because they drive composition through CDP); `wave-canvas.test.js` checks the wave editor's engine canvas the same way (also `test:browser` only — CI's `test` job installs no browsers). Run with `npm test`; a new file must be added to the `test` script in `package.json`.
