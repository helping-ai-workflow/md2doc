# md2doc — Contributor Notes

## Repo Layout

Single-file renderer. Everything lives in `lib/md2doc.js`:

Every row carries an ANCHOR — a string you can `grep -n` for — because line
numbers here go stale fast and silently. Five of the six rows were wrong by
thousands of lines until v3.6.0 Task 18 re-measured them (against a 6242-line
file); by v3.29.0 every row had drifted by 600–3300 lines again and two anchors
(`module.exports = { renderMarkdown };`, `const [,, src, dst] = process.argv;`)
no longer existed. v3.30.0 re-measured them against a 9613-line file, and v3.31.0
(maint batch 7) again after merging it. **Re-derive from the anchor; do not trust
the number.** Ranges below are measured against the lib of v3.31.0, a 9653-line
file, each from its anchor with `grep -n`.

| Region | Purpose | Range — anchor to `grep -n` |
|---|---|---|
| Top | `require`s, deferred-diagram placeholder constants, inline-script tag discovery (WaveDrom / Mermaid, `firstExistingPath` → `safeResolve` → `inlineScriptTag`), KaTeX CSS inlining | 1–201 — `function inlineScriptTag(` (133); ends at the `── marked setup` banner (202) |
| `marked` setup | Subscript / superscript inline extensions, md2doc's own inline math rule (`inlineMathExtension(`, 221) + `marked-katex-extension`'s block rule, citations, installed once at require time (see the comment there for why not per-call) | 202–447 — `marked.use({` (first at 269) |
| Module helpers | The edit-mode list renderer (`renderEditModeList(`, 570; `renderContinuationBlock(`, 539), `detectDocLang(`, the screenshot-mode hide lists (`CAPTURE_HIDE_READER`, 732), title / front-matter / section-copy / footnote / icon helpers | 448–1012 — `function renderEditModeList(` (570) |
| `renderMarkdown()` | The main exported function. **Every ⤷ row below is nested inside it**, which is why their line numbers move whenever anything above them does | 1013–8836 — `async function renderMarkdown(` (1013); `diagramEnginePaths` (8840) and `module.exports = {` (8841) follow it |
| ⤷ Asset inlining | `SRC_DIR` + `inlineImageSrc` / `inlineImagesInHtmlChunk` — local image srcs (relative, absolute, `file:` URLs) resolved against the **source markdown** and base64-inlined as `data:` URIs | 1067–1306 — `// ── Local image assets` (1067); ends just above `let bodyHtml` (1307) |
| ⤷ Custom renderer + TOC | `renderer.image` / `html` / `code` / `heading` / `paragraph` / `text` / `listitem` / `blockquote` / `table`, `buildTocTree`, the section index fed to search, the edit-mode per-part loop and its bakes, `partsOnly`'s early return | 1307–2285 — `const renderer = new Renderer();` (1332), `function buildTocTree(` (1401), `if (opts.editMode && opts.partsOnly)` (2278) |
| ⤷ HTML template | The `<!DOCTYPE html>` template literal the rest of the output is assembled into | 2286–8790 — `// ── HTML template` (2286), `const html = ` + backtick (3369), closing `</html>` + backtick (8790) |
| ⤷ `<style>` block | Embedded CSS for HTML output | 3375–6053 — `<style>` (3375) to its `</style>` (6053) |
| ⤷ `<script>` reader runtime | Search / scroll-sync / TOC collapse / sidebar drawer / zoom-resize scroll anchoring / diagram lightbox / diagram readability floor (`applyDiagramScale`) | 6103–8788 — `<!-- Reader runtime -->` (6103) to its `</script>` (8788) |
| Bake helpers | `bakeGraphviz` / `bakeDrawio` / `bakeWaveDromBody` / `renderMermaidSvgs` / `bakeEditMermaidParts` / `bakeMermaidHtml` / `bakeDiagrams` / `launchBrowser` / `makeLazyBrowserRef` / `createBakeBrowser` — the async post-passes that resolve the deferred-diagram placeholders; `firstDotBrace` (8850) / `loadGraphviz` / `renderDotSvg` lead in | 8847–9429 — `async function bakeGraphviz(` (8939) |
| Output dispatch / CLI | `.html` write or puppeteer-driven `.pdf` export; `readStdin` / `pdfFooterTemplate` / `PRINT_EXTRAS_FN` / `printPdf(` (9596) are declared after the CLI block | 9430–9653 (end) — `// ── CLI` (9430), `if (require.main === module) {` (9436) |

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
- *draw.io*: `lib/drawio.js` keeps ONE viewer page per browser (`viewerPageEntry(`; diagrams drawn one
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
  exactly; anything else is the full `{ parts, blocks, toc, render }`. `client.js`'s
  `resolveRenderAnswer(` decodes against the base that request sent (`renderBase`, a `snapshot(` the
  editor never touches) and asks again without a base if a decode ever fails; everything after it reads
  the full `j` as before. The draw.io refresh's own `/api/render` sends no base. Rows: `render-delta.test.js`
  (in `npm test`), the delta row of `editor-server.test.js`, `v3300 delta` in `editor-click`.
- *partsOnly*: `/api/render` renders with `partsOnly` (`renderEdit(…, true)`), which returns right after
  the edit-mode parts, blocks, drawioRefs and TOC are built (`if (opts.editMode && opts.partsOnly)`):
  the reader page around them was 4.7 MB built, baked and themed per commit, then thrown away. GET /edit
  still renders the page. Also per render: `footnoteDefLineStart(` (spec-syntax.js) replaces a regex
  marked's paragraph `start()` ran over the whole rest of the document, and `dotSvgMemo` lays each distinct
  dot source out once per process.
- *Gap extras*: `patchableDom(` lets a patch through when `.content` holds, besides the last render's
  blocks, the transient being committed or a paragraph split's right half (id-less children that each
  forced a full redraw, ~0.5–2.4 s on a spec) and every such child sits inside the span the patch replaces
  (`gapExtrasFit(`); `applyPatch(`'s `extras` are removed with the span (`transient = null` for the
  transient), exactly what the full redraw's innerHTML did to them. A provisional list item, a clone, a
  moved or a missing block still fall back. Rows: `v3300 split` / `v3300 transient` in `editor-click`,
  the `v3.30.0 diff renders` journey scenario.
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

**Edit-page screenshot mode (v3.21.1; trigger moved in v3.21.3).** The reader's own
`#capture-mode-toggle` (📷 in the outline's `.toc-header-actions`, beside Expand / Collapse all; on a
phone inside the drawer the toolbar's ☰ opens) is drawn on the edit page too, marked
`data-edit-capture`: the reader runtime skips its own click listener for a button with that
attribute, and `client.js`'s delegated `isCaptureToggle(` click listener (its mousedown is
`preventDefault`ed like a toolbar button's, so the caret stays put) calls `enterCaptureMode(`: one
path per page. The toolbar has no `capture` item since v3.21.3 (22 buttons; 23 since v3.26.0's `export`; 25 since v3.27.0 added 尋找與取代 and 鍵盤快捷鍵). `enterCaptureMode(` resolves the open session
(`switchAwayFrom()`), takes focus AND the selection off the page (a selection left in a block took a
CDP IME composition with focus on BODY), then calls the reader runtime's `setCaptureMode` through
`window.__md2docSetCaptureMode`. `captureGuard(` (window, capture phase) swallows every key, press,
paste and drop while `body[data-capture-mode]` is set; Esc runs `exitCaptureMode(`, which puts the
caret back with `restoreCaretForSave()` and the scroll position back. The CSS that hides the editor's
chrome sits beside `.page-layout { padding-top: var(--ed-toolbar-h); }` in `editModeLayoutCss`.

**Edit-page outline and keys (v3.24.0).** `/api/render` answers `{ parts, blocks, toc }`: `toc` is
`renderMarkdown`'s `liveToc` (the TOC list HTML from `renderTocNodes`, the chapters flag, the search
sections). `client.js`'s `scheduleOutlineRefresh(` (debounced, after a render lands in `rerenderAll`)
hands it to the reader runtime's `window.__md2docRefreshToc`, which swaps `.toc > .toc-list` in place
and rebuilds `tocLinks` / `sections` / the rail (`buildTocRail(`); the reader page never calls it.
`wireOutlineJumps(` keeps a TOC press from taking the caret and scrolls the heading itself
(`.content [id] { scroll-margin-top: calc(var(--ed-toolbar-h) + 12px) }` in `editModeLayoutCss`).
Typed inline Markdown: `inline-md.js`'s pure `typedInlineMark(` decides, `wireInlineShortcuts(`
swaps the characters between two burst snapshots and moves the next input out of the new mark
(`moveTypedOutOfMark(`). Block keys: `blockKeysKeydown(` (Ctrl+Shift+↑/↓ through `performBlockDrop`,
Ctrl+D, Ctrl+Alt+0–4), queued on `blockKeyChain`. Plain-text Markdown / TSV paste:
`paste-md.js`'s `plainTextAsMarkdown(`.

**TOC chevrons (v3.38.0, approved preview 9RzX26q77iiYbrDGmsgiYd, option A).** `renderTocNodes(` writes every parent row as
`<li class="toc-item … toc-parent"><div class="toc-row"><button class="toc-twisty" aria-expanded aria-controls="toc-sub-<id>"
aria-label="<title> 的子節">` + `READER_ICONS.chevron` + the link `</div><details><summary hidden></summary><ul … id="toc-sub-<id>">`;
a leaf is `li > a` as before. The row is OUTSIDE the `<details>` (which keeps only the open state and the child list): a link or a
button inside a `<summary>` is axe's serious `nested-interactive`, and main had that on every parent row until the README demo's H3s
made the a11y checks see one. So a parent's link is `li > .toc-row > a` (never `details > summary > a`), its branch is the row's
`nextElementSibling` (`tocBranchOf(` / `tocRowOf(` / `tocKey(` in the runtime). The reader runtime's delegated click toggles the
branch (never the link); a capture `toggle` listener plus `syncTocTwisties(` (after `__md2docRefreshToc`) keep `aria-expanded` true
to `details.open` whatever opened it, and the chevron's turn is CSS on `[aria-expanded="true"]`. The desktop track (`border-left`)
is on a `.toc-row` and a leaf's `a`, text 14px further per level; the drawer's rows are at least 40px and the button 40px wide (it
lies over the link's 8px padding). Accordion (owner choice): `tocManualOpen` / `tocManualClosed`, keyed by the row's href so they
survive the outline refresh: `collapseOtherTocDetails(` keeps what a chevron opened (and the branches holding it),
`expandTocAncestors(` skips an active-path branch a chevron closed until `syncActiveHeading` moves to another section; Collapse all
clears both. The edit page's `wireOutlineJumps(` prevents the chevron's mousedown (the caret stays). Rows: `toc:` / `desktop: a
chevron` / `desktop: the chevron is a keyboard button` / `desktop: the accordion keeps` / `phone: tapping a section chevron` in
reader-click, `v3380 toc` in editor-click, the markup rows in reader-design and md2doc.test, and both axe scans (the demo now has
parent rows).

**Formulas, footnote text and 文件資訊 edited in place (v3.29.0, approved preview X94XUfMDx519XZ6gWXeLY7).**
- *Inline `$…$`*: on the edit page `renderMarkdown` draws each as one chip (the `inlineKatex` renderer under
  `inlineMathChips`, set beside `blockMathText`): `span.ed-math[data-md2doc-math="<source as written>"][contenteditable=false]`,
  so a paragraph (heading, item, cell, footnote text) holding a formula stays armed (before, its KaTeX markup made it
  unsupported and the whole paragraph opened as a raw box). `inline-md.js` writes the chip back verbatim
  (`mathChipPiece(`) and `settleMathChips(` adds ONE space where the inline rule would otherwise not read it as a
  formula (a `$` right after a Latin letter or digit, or one of those right after it; not at the start or end of a mark's
  or link's own content, which marked lexes on its own). The inline rule is md2doc's own since 3C (owner decision):
  `inlineMathExtension(` / `INLINE_MATH_RULE` in `lib/md2doc.js`, marked-katex-extension's rule plus
  `CJK_MATH_NEIGHBOUR` (CJK characters, fullwidth punctuation) on both sides, so `寬度$W$為` is math in the reader, the
  PDF and the edit page; the extension's own inline rule is filtered out, its block rule kept. inline-md.js carries the
  same class (a unit row compares the two sources). Audited when it went in: no `.md` in the repo and no test fixture
  string rendered differently. The chip's sentinel is U+F8F1, NOT U+E000
  (table-md.js's code-pipe placeholder). A press on a chip opens `.ed-mathpop` (`openMathChip(`): the change belongs to
  the surface's burst (the document focusout exempts `.ed-mathpop`, like `.ed-linkbar`; `closeMathPop(` opens a burst
  from the chip's original state when none holds the surface: a press during another edit's render lost it otherwise).
  KaTeX for the live drawing is `GET /api/lib/katex.js` (`loadDiagramEngine('katex.js')`).
- *`$$` blocks*: `editMathInPlace(` (from `openDegradedBlock(`), an `activeEditor` session like the in-place code edit
  (`mathEditState`, `commitFencedRangeAndRender`, the `$$` lines kept). The raw box stays on ⠿ → MD 原始碼.
- *Footnote text*: `.fn-def > .fn-def-t` is an ordinary armed surface of block type `footnoteDef` (one-line definitions
  only, `footnoteDefArmable(`); `blockDepthOf(` returns its LABEL and `commitTextOf(` writes `[^label]: `. Enter / Shift+Enter
  do nothing there, a paste lands on its one line, and `toolbar-model.js` turns the block buttons off.
  `blockEdgeDelete` / `mergeSurfaceOf` already skip any type but paragraph / heading / li, so nothing merges into it.
- *文件資訊*: `armFrontMatter(` redraws the card from `lines` (front-matter-edit.js), one `.ed-fm-field` per value
  (contenteditable plaintext-only), a nested value as `.ed-fm-lock` (opens the raw box AFTER the click's dispatch,
  `openFmRawLater(`: the click delegator runs after it with a microtask checkpoint between). A field is an
  `activeEditor` session (`startFmEdit(` / `commitFmEdit(`) writing ONE line. Owner's A/B 3tCiHBXEuVFPaYWHMJNq2E: 1A
  `＋ 新增欄位` adds a DOM-only row (`openFmNewRow(`, its own `activeEditor`), the name typed first, its line inserted above
  the closing `---` when left with a name, dropped without one; 2B the row's `×` (`deleteFmRow(`, on hover; none on the last
  field) removes the key and its nested lines. Both rewrite the block whole (`commitFmBlock(`), one undo step; an
  emptied value stays an empty `key:`. Rows are `div.ed-fm-row` (display: contents) inside the dl. The click delegator leaves
  `.ed-block[data-ed-fm]` and `[data-ed-math-edit]` to their own handlers, except their ⠿ / ＋.
- CSS: every rule of the four lives in `editModeLayoutCss` (edit page only), not the shared stylesheet: shipped to the
  reader page they cost its sidebar toggle's style recalc (15.4 vs 12.6 ms, Chromium under load) and PR #121's
  WebKit `sidebar D1` went red twice. That check now reads the painted width every frame from the click
  (`paintedSidebarFrames`), not at a fixed 100 ms: WebKit's first moving frame came ~95 ms after the click under load.
- Tests: `v3290` rows in `editor-click` (both engines; the IME rows Chromium only), the `v3.29.0 in place` journey
  scenario (one CRLF document, four edits, undo), `front-matter-edit.test.js`, rows in `inline-md.test.js` / `md2doc.test.js`.

**Lists and fenced code inside a quote / callout, in place (v3.32.0, approved preview Gnp7vmRxo9F7T6jkx9rGpT, batch 1).**
The quote stays ONE block whose `.ed-quote-body` is one surface (v3.28.0); it may now hold `<ul>` / `<ol>` (tight, inline items,
one sublist at an item's end) and fenced code. `prepareQuoteBody(` (client.js, at arm time) writes the file's list style onto the
body (`data-ed-list-style`, from inline-md.js's `quoteListStyleOf(`: bullet, `.`/`)`, `1. 2.` or `1. 1.`, the sublist indent,
a list right after a paragraph) and wraps each top-level fenced `<pre>` in a `.ed-qcode` island (contenteditable=false,
`data-ed-fence` = its lines without `> `, `data-ed-qcode` = its index). `serializeQuoteBody(` writes lists in that style and an
island verbatim; such a body is armed only when, untouched, it writes back exactly its own lines (`canWysiwygForQuote(`).
The keys live in `quoteLiKeydown(` / `handleQuoteKeydown(` (DOM in the burst, like the paragraph keys): Enter / Tab / Shift+Tab /
Backspace / Delete as on a list outside; the empty-item Enter makes a paragraph after the list, and Enter in an empty LAST
paragraph leaves the box (`settleEnterSource` + `openEdgeParagraph`). An island is the in-place code edit
(`editCodeInPlace(` on the `.ed-qcode`): `codeBlockRange(` gives its lines (quote start + offset, `> ` prefix), the commit
writes `quotePrefixed(` lines, the body is DISARMED while it is open (`data-ed-qcode-open`, so no surface handler's
`closest('.ed-wys-armed')` takes the host's keys) and re-armed by `endCodeEditVisual(`. Anything else in a quote (table,
diagram; nested quotes since v3.35.0, task items and loose items since v3.34.0) keeps MD 原始碼, and the box says why (`quoteRawReason(`, ahead of
the hint; not when opened from ⠿ → MD 原始碼). Tests: `v3320 quote` rows in editor-click (both engines; the IME row Chromium only),
the `v3.32.0 quote` journey scenario (CRLF, two edits, undo), rows in inline-md.test.js.
Since v3.34.0 (owner follow-up) task lists and loose lists too: `prepareQuoteBody(` swaps the reader's disabled `<input>`
for the editor's `.ed-li-check` (`quoteTaskBox(`; the gap after it is CSS, a typed-into item loses the space node), an item's
text lives in its text holder (`quoteLiHost(`: the `<li>`, its one `<p>` in a loose list, `span.task-text` in a task item;
inline-md.js `quoteItemOwn(` reads the same), Enter makes an item of the same shape (`quoteItemShell(`: an unchecked task
item, a loose item's `<p>`), Backspace at a top-level item's start makes it a paragraph where it stands (owner decision,
as outside: the list splits, its children rise, a numbered tail restarts at 1), a press on a box is `toggleQuoteTask(` (written first, then ONE op over the quote, caret kept,
found again by identity and box index), and the file's `[x]` / `[X]` (`taskX`) and a loose list's blank lines are written
back. Rows: `v3340 quote` in editor-click, the `v3.34.0 quote tasks` journey scenario.

**Nested quotes in place (v3.35.0, approved preview BACzkzWkha4NPPveTbkhKq, choice A; batch 2).** A `<blockquote>` inside
`.ed-quote-body` is part of the body's one surface (drawn by the reader's own `blockquote` rule: the grey line only), at any depth.
`serializeQuoteBody(` (inline-md.js) writes a nested quote as a body of its own (`serializeQuoteBody(n, style)`, the root's style
handed down) with one more column (`quoteNestLines(`), `[!NOTE]` & co. escaped; a callout inside a quote is unsupported. The file's
`>>` spelling is `qtight` in `data-ed-list-style` (`quoteListStyleOf(srcLines, rawLines)`, which also reads list style with every
marker off), so `quoteBlockText(md, marker, bodyEl)` takes the body: every caller passes it. `prepareQuoteBody(` now runs for any
body holding a list, a `<pre>` or a quote, so the exact round-trip in `canWysiwygForQuote(` guards nested quotes too (a lazy line, a
mixed spelling: MD 原始碼). Code islands are numbered in document order over every level (`quoteFenceRangesDeep(` /
`quoteIslandPres(`); `codeBlockRange(` strips `depth` columns (`quoteStripDepth(`) and writes a prefix of every column. Keys
(`handleQuoteKeydown(`; `quoteParaOf(` finds a paragraph at any depth): Enter in a nested quote's empty LAST paragraph moves it out
one level (`quoteUnnestLast(`); Backspace at a nested quote's first paragraph moves it out above the rest (`quoteUnnestFirst(`);
Backspace right after a nested quote joins its last paragraph (an empty one goes back in, `quoteJoinIntoNested(`); `> ` typed at a
paragraph's start moves it in one level, merging with a nested quote above or below (`wireQuoteNestShortcut(` / `quoteNestPara(`).
Tab does nothing to a paragraph (choice A; Tab stays the list's). Raw-box test rows that needed a quote opening MD 原始碼 hold
`> # X` (a heading in a quote, same length as `> > X`) since this release. Tests: `v3350 nested quote` rows in editor-click (both
engines; the IME row Chromium only), the `v3.35.0 nested quote` journey scenario, rows in inline-md.test.js.

**Edit-mode list renderer (v3.18.0).** `renderEditModeList(` (above `renderMarkdown`, so outside
the table's regions) walks a list token in lockstep with `lib/editor/blockmap.js`'s
`pushListItemBlocks()`; both ask the same `continuationPlan(item)` whether an item splits. A split
item's continuation paragraph (a second or later paragraph of the item, before, between or after its
child lists) is a block of its own, written by `renderContinuationBlock(`:
`data-block-type="paragraph"` **`data-list-para="1"`** `data-indent="k"` `style="--ed-indent:k"`, k
being the parent item's depth + 1, drawn on the parent's text column by the
`.ed-block[data-list-para="1"] > p` rule. The list's `data-list-loose` comes from
`listLooseIgnoringContinuations(` (blockmap.js): a continuation's own blank lines do not make the list
loose, the blank line between an item's last content and its next sibling does. In `client.js` such a
block is an li-family block that is not an item (`liAttrs()` → `cont: true`, `isListParaEl()`), and
its record carries `listPara: true`. The reader view is untouched.

Helpers outside `lib/md2doc.js` (the first two since v3.10.0, the next two since v3.13.0, the next one since v3.15.0, the next one since v3.17.0, the next one since v3.17.3, the next one since v3.21.1, the next two since v3.22.1, the next one since v3.22.0, the next one since v3.27.0, the next four since v3.28.0, the next one since v3.29.0, the next two since v3.30.0, the next one since v3.31.0, the last one since v3.36.0):

| File | Purpose | Anchor |
|---|---|---|
| `lib/highlight.js` | Fenced-code syntax colour at render time (highlight.js core + the registered languages); `renderer.code` calls it | `function highlightCode(` |
| `lib/editor/icons.js` | The Lucide icons the editor draws (UMD: `window.md2docIcons`, injected by `lib/editor/server.js`) | `function svg(name, size)` |
| `lib/editor/wave-canvas.js` | The wave editor's canvas, drawn by the WaveDrom engine itself (`RenderWaveForm` at scale 1.5, dark recolour via `window.md2docTheme.recolourSvg`), plus the client-coordinate bridge the interaction layer uses (`cellAt`, `boundaryAt`, `cellRectClient`, `anchorClient`, `labelBoxes`, `overflow`). Injected by `lib/editor/server.js` as `window.__md2docWave['wave-canvas.js']`; tested by `test/wave-canvas.test.js` (Playwright, in `test:browser`) | `function createCanvas(opts)` |
| `lib/wave-overflow.js` | Data-label width estimate (Helvetica AFM table) and the labels wider than their segment: the CLI's stderr overflow warning (`renderMarkdown`'s `warnWaveOverflow` option) and the editor's 「改每拍 K×」 suggestion. In the browser it lands at `window.__md2docWave['wave-overflow.js']` (the server's CommonJS shim) | `function overflowOf(doc)` |
| `lib/editor/block-catalog.js` | The block catalogue behind the editor's "/" menu (＋ and the toolbar's 在上方／在下方插入 open the same menu): the 25 items in five groups (基本 / 清單 / 區塊 / 提示框 / 圖表; 16 in four until v3.27.0), the menu filter (case-insensitive prefix match on each word of an item's label and keywords), the empty skeleton each item writes (`TABLE_SKELETON` is the one 3 × 2 table for every entry point), and the Markdown-shortcut matcher (`matchShortcut`, `shortcutLines`). Pure UMD, no DOM: `window.md2docBlockCatalog`, injected by `lib/editor/server.js` the same way as `convert-md.js`, interpolated raw into a `<script>` (so never a closing script tag in it); tested by `test/block-catalog.test.js` | `function filterSlashItems(` |
| `lib/editor/code-edit.js` | The pure core of the editor's in-place code editing, no DOM and no editor state: the language table (`CODE_LANGS`, equal to `lib/highlight.js`'s registered list; a unit row keeps them in step) with `langLabel` / `filterLangs` / `setFenceLang` for the language chip and menu; `parseFence` / `buildFence` for the fence around the body (the fence is lengthened past any backtick run in the body, char and info string kept); `newlineWithIndent` (Enter keeps the indent) and `indentLines` (Tab / Shift+Tab); and `TextHistory`, the edit's own Ctrl+Z stack. UMD: `window.md2docCodeEdit`, injected by `lib/editor/server.js` the same way as `block-catalog.js`, so never a closing script tag in it; tested by `test/code-edit.test.js` | `function buildFence(` |
| `lib/editor/dot-preview.js` + `lib/editor/dot-worker.js` | The Graphviz preview's worker thread: `dot-preview.js` keeps one `worker_threads` Worker alive (created on the first preview, `unref`'d while idle, recreated after a crash) and hands each source to `dot-worker.js`, which calls `renderDotSvg` off the main thread, so a large diagram's layout never blocks the editor server. An engine error comes back as an ordinary Error (the server answers 422); a dead worker is flagged `crashed` (the server answers 500). `/api/preview` is the only caller; tested by the `graphviz worker` row in `test/editor-server.test.js` | `function createDotPreview(` |
| `lib/editor/settings.js` | The edit page's remembered theme, kept server-side in `settings.json` under `MD2DOC_CONFIG_DIR` or `~/.md2doc` (the home folder, not the Windows portable folder, which the next zip replaces). The editor's port is random, so its origin and its localStorage change every session; `createEditorServer({ configDir })` writes the stored theme onto the served page's `<html>` (`withStoredTheme(` in `server.js`, which also swaps the localStorage boot script for `window.__md2docThemeStore='server'`), and `lib/theme/runtime.js` then posts a toggle to `POST /api/theme`. Only `lib/editor/cli.js` passes a `configDir`; a server built without one (every test that does not ask for it) keeps the old localStorage behaviour and answers `/api/theme` 404. The reader page is untouched | `function writeTheme(` |
| `lib/chromium.js` (v3.22.1) | How md2doc starts headless Chromium (PDF, the Mermaid and draw.io bakes): sandboxed unless root on Linux, `MD2DOC_NO_SANDBOX=1`, or a sandboxed launch failed on Linux (retried once without); and `noBrowserMessage(`, the CLI's one-line `[ERROR]` when no browser starts for a PDF | `function launchChromium(` |
| `lib/utf8.js` (v3.22.1) | `isUtf8Bytes(`: the editor refuses to open or save a file that is not UTF-8 (GET /edit 422, /api/save 422 `not-utf8`), the CLI render warns | `function isUtf8Bytes(` |
| `lib/wsl-path.js` (v3.22.0) | `isWslUncPath(` (a `\\wsl.localhost\…` / `\\wsl$\…` path, either slash, with or without `\\?\UNC\`) and `inputNotFoundMessage(` (bin's "input not found", plus the hint that Windows cannot follow a WSL symlink: measured lstat EISDIR / read ENOENT on WSL 1 and 2). `lib/editor/server.js`'s `writeDocument(` saves such a file IN PLACE (tmp copy first, then `r+` write + truncate through the file's own handle, tmp removed after), because the usual tmp + rename through the WSL file server gave a new inode with the default mode (640 → 644 measured) and Windows cannot chmod it back; elsewhere it keeps the rename and, off Windows, copies the old mode onto the tmp first. Since v3.22.1 it also resolves a symlink first (the link stays a link), writes a file with more than one hard link in place too, refuses a read-only file (`EREADONLY`, `/api/save` 403), and fsyncs the tmp and (POSIX) the folder. `/api/save`'s conflict guard is the mtime compare PLUS `baselineHashes` (SHA-256 of the bytes each baseline mtime was handed out with): same mtime, different bytes (`touch -r`) is a 409 | `function isWslUncPath(` |
| `lib/editor/find-md.js` (v3.27.0) | The pure core of the edit page's 尋找與取代 (Ctrl+F / Ctrl+H, the toolbar's 🔍): `visibleText(src, kind)` builds a block's text as a reader sees it from its Markdown source (markers, URLs, images, raw HTML tags and inline math left out) with a map from each visible character back to its source offset; `findAll` (case / whole-word options), `sourceRange` and `replaceMatches`, which writes a replacement only where the match maps to consecutive source characters (never across a marker, an escape or an entity). Code blocks and Mermaid / Graphviz / WaveDrom / math sources are searched and replaced too (`kindOf`); a rule and a raw HTML block are not. The client (`computeFindMatches(` in `client.js`) marks the DOM with the CSS Custom Highlight API when a block's DOM text gives the same matches, and marks the whole block otherwise; a replacement is one `commitRangeEdit` (one undo step). UMD: `window.md2docFindMd` (reads `window.marked`, so it is injected after `MARKED_SRC`), never a closing script tag in it; tested by `test/find-md.test.js` | `function visibleText(` |
| `lib/spec-syntax.js` (v3.28.0) | Front matter (a `---` block at byte 0 of simple `key: value` lines → one `frontMatter` token), footnotes (`footnoteDef` block token, `footnoteRef` inline token only when its id is defined) and callouts (a blockquote whose first line is `[!NOTE]` … gets `callout`), installed on marked's shared registry at require time like `lib/task-items.js`. Required by BOTH `lib/md2doc.js` and `lib/editor/blockmap.js`, so the two lex the same blocks; `blockmap.js`'s dropped-definition step skips a `[^id]:` line (it is a token, not a link definition). The byte-0 test is `Lexer.prototype.lex` recording the document it was given (`md2docDoc`). Footnote numbering is per render (`beginFootnotes` / `endFootnotes` around the synchronous parse, like `blockMathText`) | `function parseFrontMatter(` |
| `lib/section-copy.js` (v3.28.0) | 複製此節: puts a section on the clipboard as text/html (computed styles inlined, svg → PNG through a canvas, images as data URIs; an svg the canvas refuses, e.g. Mermaid's foreignObject labels, stays svg) and text/plain (Markdown) in ONE `ClipboardItem` created inside the click. UMD: inlined into the reader page after the runtime (`installReader()`, data in `#md2doc-section-source`) and injected into the edit page by `server.js` (`window.md2docSectionCopy`), so never a closing script tag in it | `function copySection(` |
| `lib/editor/renumber.js` (v3.28.0) | 重新編號標題's pure planner (`planRenumber`) and its two messages; `client.js`'s `renumberHeadingsViaMenu(` applies the plan as ONE `commitFencedRangeAndRender` op (one undo step). Tested by `test/renumber.test.js` | `function planRenumber(` |
| `lib/spec-template.js` (v3.28.0) | `md2doc --new`'s template text (the owner-approved content verbatim, date = local today) | `function specTemplate(` |
| `lib/editor/front-matter-edit.js` (v3.29.0) | 文件資訊 edited in place, the pure core: `fieldsOf(blockLines)` (each key with its line index in the block, nested values and comments kept out; the key / close patterns equal `spec-syntax.js`'s, a unit row compares them) and `fieldLine(key, value)` (one `key: value` line, double-quoted only where YAML would read it otherwise; every written value reads back through `parseFrontMatter`). UMD: `window.md2docFrontMatterEdit`, injected by `server.js` like `block-catalog.js`, never a closing script tag in it; tested by `test/front-matter-edit.test.js` | `function fieldsOf(` |
| `lib/editor/render-delta.js` (v3.30.0) | POST /api/render's delta against a render the page holds: `encode` / `decode` (prefix, suffix, middle of parts, blocks and TOC sections; `shiftBlockIds` for a kept suffix part), `decodesTo` (the server's proof before it sends one), `snapshot` (the page's untouchable copy of its base). UMD: `window.md2docRenderDelta`, injected by `server.js` right after patchmap.js, never a closing script tag in it; tested by `test/render-delta.test.js` | `function decodesTo(` |
| `lib/mermaid-bake.js` (v3.30.0) | Mermaid for the edit page, drawn by the server: `createMermaidMemo` (by SHA-256 of the source, LRU, `inflight`, `idle()`, `warm`), `bakeMermaidSources` (misses drawn in the background on one page per bake browser, light then dark, ids `md2doc-mermaid-<hash>-l` / `-d`), `BAKE_BODY_STYLE` (the reader's body font, compared with the page's by a unit row). Called by `bakeEditMermaidParts(` in `lib/md2doc.js` | `function bakeMermaidSources(` |
| `lib/node-version.js` (v3.31.0) | The Node.js floor (22.12.0, = `package.json` engines; a `cli.test.js` row compares them): `nodeTooOld(version)` and the zh-TW + English `nodeTooOldMessage(`, checked by `bin/md2doc.js` before anything else loads | `function nodeTooOld(` |
| `lib/editor/update-notice.js` (v3.33.0) | The Windows zip's 「有新版本」, the pure core (approved preview KkuZwMgiDxKuceVPsEWrh4, option A + B-lite): `CHECK_URL` (the ONE request: GET of GitHub's latest release, sent by the edit page with `credentials: 'omit'`, `referrerPolicy: 'no-referrer'`, no version), `shouldCheck` (once a day, not while off or backing off), `readRelease` (tag + the `md2doc-win-x64-vX.Y.Z.zip` asset, github.com only), `afterResponse` / `afterFailure` (silent; 403 / 429 back off by `Retry-After` / `X-RateLimit-Reset`, a week at most), `offerOf` (newer, not `skip`ped, not snoozed by ×), `cleanPatch` (what `POST /api/update` keeps). State: settings.json's `update` object (`readUpdate` / `writeUpdate` in settings.js), read by the launcher too (`windows/launcher/src/update.rs`, no network; its field names are a contract). On only when `lib/editor/cli.js`'s `portableUpdateCheck(` sees `MD2DOC_PORTABLE` (set by `launch.rs`) and neither `MD2DOC_NO_UPDATE_CHECK=1` nor a `no-update-check` file beside md2doc.exe; then the server injects this UMD (`window.md2docUpdateNotice`) and `ED.update`. client.js draws `.ed-update` before `.page-layout` (in flow; in `CAPTURE_HIDE_EDITOR`) and the 檢查更新 switch at the shortcut sheet's foot (`buildUpdateSwitch(`). Tests: `test/update-notice.test.js`, `v3330 update` rows in editor-click (GitHub faked by `page.route`, set up in the runner's `opts.before`), `update::tests` in the launcher | `function offerOf(` |
| `lib/editor/update-install.js` (v3.36.0) | The edit server's side of the in-place update: `installMode(` (`'install'` / `'off'` for `no-auto-install` / `MD2DOC_NO_AUTO_INSTALL=1` / no md2doc.exe / `'unwritable'`), `createInstaller(` (`start` spawns `md2doc.exe --update-download`, `status` reads `_update\progress.json` and turns a dead updater into an error, `cancel` writes `_update\cancel`, `clear`, `apply` spawns `md2doc.exe --update-apply -- <files>`), and the session notes `<configDir>/sessions/<pid>.json` (`otherSessions(`: the other documents open from the same folder, so 儲存並更新 names them). Routes `POST /api/update/{start,status,cancel,clear,apply}` in `server.js` (404 without a root, 409 when install is off); `apply` answers then ends the server (`shutdownOnce(server, 'update')`). Test seam `updateHooks` ({ spawn, alive }). Tested by `test/update-notice.test.js` and the `v3360 update` rows in editor-click | `function createInstaller(` |

**Windows portable app (v3.20.0, issue #93).** `windows/` is code, not docs (the docs-only rule
does not cover it), and the npm package never ships it (`package.json` `files` whitelist, `.npmignore`):

| Path | Purpose | Anchor |
|---|---|---|
| `windows/launcher/` | Rust GUI-subsystem launcher `md2doc.exe`: HKCU-only registration (`--register` / `--unregister` / `--status-json`, self-heal when the folder moved). Since v3.20.2 (issue #97) Register = `register_app` (the Open-with app) + `claim_default` (class default `Software\Classes\<ext>` = `md2doc.markdown`, `FileExts\<ext>\UserChoice` / `UserChoiceLatest` deleted); Unregister also clears that class default whatever it points at, plus `UserChoice` / `UserChoiceLatest`; self-heal runs `register_app` only and never claims the default. `RegRoot.file_exts` puts the `FileExts` keys under the test root too; launching `runtime\node.exe app\bin\md2doc.js --edit <file>` with no console and output to `logs\`, the no-argument status dialog. Since v3.22.0 a file inside WSL (`is_wsl_path(`: `\\wsl.localhost\…`, `\\wsl$\…`, their `\\?\UNC\` forms) is opened like any other (v1 refused it with a dialog, issue #93's v1 rule, superseded): `normalize_file_arg(` turns `\\?\UNC\x` into `\\x` (and `\\?\C:\` into `C:\`) before node sees it, the URL wait is `URL_TIMEOUT_WSL` (60 s, the first access may start the distro) instead of 20 s, and the log says `file is inside WSL`. Since v3.25.0 the status dialog is zh-TW with its four buttons as stacked command links (`DIALOG_FLAGS` = `TDF_ALLOW_DIALOG_CANCELLATION | TDF_USE_COMMAND_LINKS`, order = `BUTTONS`), every dialog / MessageBox string is zh-TW while log lines stay English, `register_app` also writes the right-click verbs `md2doc.open` / `md2doc.pdf` under `Software\Classes\SystemFileAssociations\<ext>\shell` (not on the ProgID: one copy covers md2doc-as-default too, a second would list each verb twice; `owned_keys` deletes them; `needs_heal(` also fires when the PDF verb is missing, so an older registration gains them on the next launch), and `--pdf <file>` (`Mode::Pdf` in `launch.rs`) runs `md2doc.js --pdf <file> --out <same folder>\<stem>.pdf` (`pdf_path(`), waits for the child, no dialog on success. Pure decisions are unit-tested on Linux (`cargo test`); `#[cfg(windows)]` code is checked by cross-compiling (`--target x86_64-pc-windows-gnu`) and run only on the GitHub Windows runner | `fn plan(` |
| `windows/icon/` | The owner's icons (v3.21.2, redrawn in v3.21.3) as SVG source, the only form committed: `app.svg` / `file.svg` for 32 px and up, `app-small.svg` / `file-small.svg` (fewer details) for 24 px and under. The app icon is a white M on a blue gradient letter plate (left), with an italic # of four rounded bars woven over and under each other behind it, showing above, right of and below the plate; `app.svg` adds a soft `feDropShadow` under the plate (resvg 0.51 renders it; `src/icon.rs` checks the shadow pixels) and a faint white inner stroke, `app-small.svg` has neither and thicker bars. The file icon is a light page with a grey outline and folded corner, blue text lines on its right half, and a blue M letter plate overlapping its left edge. **No `.ico` or `.png` is ever committed**: they are generated at build time | `viewBox="0 0 64 64"` |
| `windows/launcher/build.rs` (icons) | Rasterizes each SVG with `resvg` at 16 / 20 / 24 / 32 / 40 / 48 / 64 / 256 px (`ICON_SIZES`; BMP entries below 256, PNG at 256), packs `OUT_DIR/app.ico` and `OUT_DIR/file.ico` with `ico`, and on Windows targets embeds them as icon resources 1 and 2, i.e. **index 0 = the app, index 1 = the `.md` file icon**: GNU in the same windres `.rc` as the manifest, MSVC through `embed-resource` (rc.exe; the manifest stays with the linker). The ProgID's `DefaultIcon` is `"<exe>",1` (`default_icon(` in `registry.rs`, part of `register_app`, so self-heal rewrites it and Unregister's ProgID delete removes it); the status dialog sends the app icon with `WM_SETICON` (`set_window_icon(` in `dialog.rs`). `src/icon.rs`'s tests read the generated `.ico` files (sizes, nothing blank, blue at 256 px); `windows.yml` checks the exe's two icons and the registered `DefaultIcon` | `fn build_ico(` |
| `windows/package.js`, `windows/smoke.js` | Build `md2doc-win-x64-v<version>.zip` (official `node.exe`, SHA-256 checked; `npm pack` of this repo installed with `PUPPETEER_SKIP_DOWNLOAD=1`, its node_modules then replaced by `windows/bundle.js`'s; the launcher) and smoke-test the unzipped folder on Windows (HTML with every diagram kind and highlighted code, PDF, the edit page's `/api/lib/*` engines and a Graphviz preview through the worker, save, CRLF, the folder against `ZIP_LIMITS`). Before the zip is written, `folderCensus(` / `censusProblems(` check the folder against `ZIP_LIMITS` (see the journey rule below). v3.21.4 pruned node_modules instead (`pruneNodeModules(`, an allow-list of file kinds: 14,848 → 3,503 files); v3.21.5's bundle superseded it and the prune code and its tests were removed | `function zipName(` |
| `windows/dialog-shot.ps1` (v3.25.0) | Run by `windows.yml` (Windows PowerShell 5.1; the file carries a UTF-8 BOM, or 5.1 reads its CJK as ANSI): opens the real status dialog under the registry test root, checks through UI Automation (they are panes of class `CCCommandLink` there, not buttons) that the four command links exist with their zh-TW labels, stack vertically at one left edge and width, and that 取消登記 is enabled exactly when registered, screenshots it with `PrintWindow`, and closes it with `WM_CLOSE`. The PNGs are the `md2doc-dialog-screenshots` artifact. The Explorer menu itself is not captured: the verbs live under the test root, which Explorer does not read; the job runs the registered PDF verb's command line instead | `$want = @(` |
| `windows/wsl-smoke.js` (v3.22.0) | The `wsl` job of `windows.yml` (matrix WSL 1 / WSL 2, Ubuntu 24.04 through `Vampire/setup-wsl` pinned by commit): from the unzipped folder it opens a `.md` inside the distro through `\\wsl.localhost` (and `\\wsl$`), renders HTML / PDF into the distro, drives the launcher and the editor API (save, a second save on the returned mtime, an edit made inside WSL → 409, the same with `touch -r` → 409, asset paste / DELETE, Graphviz preview, draw.io staleness, `\\?\UNC\` form, a cold start after `wsl --terminate`), and checks every result from inside the distro (`wsl.exe … stat` / `base64`), never through the path it wrote by. Every check runs even after a failure; a JSON block of measured facts (the WSL version that really ran, mtimes, modes, inodes, timings) ends the log. An unusable WSL is a loud `INFRASTRUCTURE` failure, never a skip. Launch the launcher with `stdio: 'ignore'` (as Explorer does): with pipes, spawnSync waits for the detached node that inherits them | `function wslVersionOf(` |
| `windows/bundle.js` (v3.21.5) | Rebuilds the zip's `app/node_modules` (3.21.3: ~14,800 files; now ~48, the whole folder ~100). `bin/`, `lib/`, `vendor/` ship untouched (they read their own files through `__dirname`, spawn `lib/md2doc.js`, start `dot-worker.js`). The specifiers are **scanned** from `lib/` and `bin/`, never listed by hand: each bare `require('<spec>')` becomes one file at the path Node resolves it to (an esbuild bundle, or the file copied verbatim when it has no `require(` in it, e.g. highlight.js's core and languages, which `browserBundle` also reads raw); each `require.resolve` / `safeResolve` literal is copied verbatim (one an `exports` map does not list, e.g. `wavedrom/wavedrom.min.js` since wavedrom 3.6, is found in the package folder by `resolveSpec(`, as `safeResolve(` does at run time) (plus the woff2 fonts `katex.min.css` names). No `package.json` under node_modules; a package that is not installed (optional peers: `typescript`, `bufferutil`, …) stays a run-time require. One `THIRD-PARTY-LICENSES.txt` from esbuild's metafile. esbuild is a pinned devDependency, so every job that runs `package.js` runs `npm install` first. `test/windows-bundle.test.js` (in `npm test`) packs and bundles from this checkout into a temp folder outside the repo, then checks every specifier resolves inside it, the render (HTML and PDF) and the editor's engines and preview are the same bytes as this checkout's, and a file budget derived from `ZIP_LIMITS`. A new `require.resolve` of a computed name (like `browserBundle`'s) is invisible to the scan: add it to that test's list | `function scanSpecifiers(` |

**In-place update (v3.36.0, approved preview Q7zivfCKm1TPshW3ZxDbzX, option A; batch 1).** The banner's
「更新到 X.Y.Z」 and the status dialog's install the newest release into the folder the zip was unpacked to. The work
is the launcher's, `windows/launcher/src/selfupdate/` (a program cannot replace the files it runs from):
`release.rs` (GitHub's answer, the host allow-list: https to api.github.com / github.com /
objects.githubusercontent.com / release-assets.githubusercontent.com only, every redirect followed by
`flow::fetch(` and checked; the ed25519 check over `md2doc-win-x64\n<version>\n<sha256>\n`), `unzip.rs` (its own
reader: names checked before anything is written, the unpacked folder compared with the central directory after
unpacking AND again before the swap, `check_tree(`), `swap.rs` (items move into `_old\` and in from
`_update\stage\md2doc\` by renames, md2doc.exe out LAST and in FIRST so a cut-short swap always leaves one to
double-click, each move journalled in `_update\journal.json`; `recover(` at every launch puts a cut-short swap
back), `flow.rs` (`download(` / `apply(` over the `Net` trait: the whole sequence runs in the Linux unit tests with
a fake network), `state.rs` (`progress.json`, the codes the page and the dialog word: `Fail`), `text.rs` (the
dialogs' zh-TW, the same sentences as `update-notice.js`'s `failText(`; a unit row compares them), `win.rs`
(WinHTTP with AUTOMATIC_PROXY and the logged-on user's credentials for a 407, the node.exe processes whose image is
`<root>\runtime\node.exe`, free space, the exclusive `_update\lock`, the new version's `--version`), `run.rs`
(`--update-download`, `--update-apply [--] <files>`, `at_launch(`: a staged update is swapped by the next
double-click when nothing runs from the folder). `src/update_dialog.rs` is the dialog's progress and result. The
release key's public half is `windows/update-key.pub` (build.rs embeds it; while it holds no key line nothing is
ever installed); the private half is ONLY the repository secret `MD2DOC_UPDATE_SIGNING_KEY`
(`windows/update-key.js`: `generate` for the owner, `check` before tagging in publish.yml, `sign` / `verify` in its
windows-zip job, which uploads `<zip>.sig` with the zip). A `test-update` build (cargo feature) reads a fake GitHub,
a throw-away key and forced failures from the environment (`run.rs`); `windows/update-smoke.js` runs every scenario
against it on the Windows runner and `windows/update-dialog-shot.ps1` presses the dialog for real. Batch 2
(v3.37.0) reuses the same tab at the same position: `POST /api/update/apply` runs a ROUND (`coordinate(` in
`update-install.js`) over this server and every peer session of the folder (their notes in
`<configDir>/sessions/<pid>.json` carry port and token; a peer is reached over HTTP with its own cookie). Each
server tells its pages `prepare` as an `md2doc-update` event on /api/alive (`roundPrepare(`); a page resolves what is
open, asks 「有未儲存的變更」 when dirty (`askToSaveForUpdate(`), notes its place (`updatePlace(`: the top block by
source line + its offset, the caret as captureCaretForSave() gives it, mtime) in sessionStorage AND
`POST /api/update/prepared`, and waits (`.ed-update-leave`). All ready → each server's resume note
(`sessions/resume-<pid>.json`), a plan, the peers end, `md2doc.exe --update-apply --resume-plan <plan>`; the
launcher swaps and runs `md2doc.exe --resume-session <note>` per session (the folder's exe: new or put back), which
starts node on the old port with MD2DOC_RESUME (cli.js `readResumeNote(`: old token, places; the note is deleted).
The waiting tab pings /api/ping until the address answers, reloads, and `restoreUpdatePlace(` scrolls and puts the
caret back (after `load`: the browser's own scroll restoration would undo it), then `POST /api/resume-ack`; the 「已更新」 note is then pinned under the toolbar (`.ed-update-pinned`, out of the flow, drawn before the place is measured) until × or `RESUMED_NOTE_MS` (10 s; owner choice B). No ack in
60 s, or the port taken: a new tab (`RESUME_WAIT_MS`); the old tab gives up after 90 s (`updateGaveUp(`). A
declined / blocked / timed-out round is `abort`ed everywhere and nothing is swapped.

**Code signing: not done (owner decision 2026-12-17); revisit before wide external distribution.**
`md2doc.exe` is unsigned, so a downloaded zip meets SmartScreen's 「Windows 已保護您的電腦」 on first run;
README's 「第一次執行的 SmartScreen 警告」 says what to press and how 解除封鎖 on the zip avoids it.

**Node.js floor: 22.12 (v3.31.0, owner decision 2026-12-17).** puppeteer 25+ is ES-module only and
declares `engines.node >=22.12.0`; `package.json` says the same, every workflow's `setup-node` is 22,
and `bin/md2doc.js` checks first (`lib/node-version.js`, `nodeTooOld(`) and prints one zh-TW + English
line instead of puppeteer's error. The Windows zip ships its own `node.exe` (`windows/node-version.txt`).

`.github/workflows/windows.yml` runs all of it on `windows-latest` and is **not a required check**:
it is path-filtered, and a path-filtered required check never reports on a PR that does not touch
those paths, which would block every other merge (see `.github/docs-only.sh`). md2doc-core bugs it
finds on native Windows are filed as issues, not fixed in the PR that found them. Development never
touches the owner's real HKCU and never opens a window on the owner's desktop: registry writes go
under `HKCU\Software\md2doc-test\<MD2DOC_REG_ROOT>` on the runner only. The release attaches the zip
from a `windows-zip` job in `publish.yml` that runs after the npm publish and never blocks it; a failed
zip is rebuilt with that workflow's *Run workflow* and the version. **Only the newest GitHub Release is
kept** (owner decision 2026-12-10): the same job then deletes every older release and its zip with
`gh release delete` (never `--cleanup-tag`: the git tags stay, `publish.yml` reads them to know what
is released, and each version's notes stay in `CHANGELOG.md`). No binary is ever committed to git.

**Think Through the User's Whole Journey With the Zip (owner rule, v3.21.4).** Anything shipped to
Windows users is checked along the whole path a colleague takes: download (zip size), unzip with
Explorer's "Extract all" (file count, path length: the 14,917 files of v3.20–v3.21.3 made it slow
and nobody measured it until users complained), first run (SmartScreen / Mark-of-the-Web prompts,
registering as the `.md` app), upgrading into a new folder (the old folder stays registered until the
new `md2doc.exe` is opened and *Make md2doc the .md app* pressed; README says so), and removal. A
release that changes packaging reports the zip's file count, unpacked size and longest path (the
build log prints all three). Guard: `ZIP_LIMITS` in `windows/package.js` (130 files, 90-character
paths since v3.21.5, from its measured 101 files / 72 characters with modest headroom; v3.21.4's were
4,000 / 140 over a pruned 3,503 / 109) fails the build via `censusProblems(`, `windows/smoke.js`
checks the unzipped folder against the same limits on Windows, and `test/windows-package.test.js`
pins both numbers.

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
get it from `nonceOwnScripts(` (everything outside `<main class="content">`, found by its exact
template anchors), and the document's own HTML never does. So a new inline `<script>` on the edit page
must go through the inject list or the template (outside `<main>`), never an inline `on…=` attribute,
and nothing may `eval`: edit mode draws WaveDrom with `md2docWaveNoEval` (the codec's
`parseSource`) instead of `ProcessAll`. `test/editor-click.test.js`'s `csp:` checks count the violations.

**匯出 (v3.26.0).** The toolbar's `export` button (right after `save`, before the first separator;
`toggleToolbarExportMenu(` in `client.js`, the H▾ menu's own `toolbarMenuEl` machinery) posts the
page's text, as `/api/render` does, to `POST /api/export` `{ fileId, format: 'pdf'|'html', text, temp? }`.
An open edit commits first and nothing is saved. `lib/editor/export.js` (`function runExport(`) renders
it in a CHILD process, `node lib/md2doc.js <doc.md> <tmp out> --stdin` (the CLI's own render and
`printPdf(`), so a long PDF never blocks the server's event loop, then copies the result beside the
.md (or into `<tmpdir>/md2doc-export/` with `temp: true`) and classifies the copy's fs error:
`busy` (EBUSY; EPERM / EACCES on an existing file on Windows: a PDF reader holds it, 409),
`unwritable` (403), a child exit 3 (`EXIT_NO_BROWSER`, `printPdf` could not start a browser) is
`no-browser` (503). `POST /api/export-open` `{ id, what: 'file'|'folder' }` opens only a file this
server exported (by the id `/api/export` answered): `openViewer` / `revealInFolder` (`lib/editor/open.js`,
Explorer `/select,` on Windows). `exportHooks` on `createEditorServer` are the test seams (copyFile,
spawnChild, tempRoot, openFile, reveal). The PDF itself (CLI and 匯出 alike): `printPdf(` runs
`PRINT_EXTRAS_FN` in the page first (inserts the contents page `nav.ptoc` for ≥ 3 H2–H4, reads the
footer's title and 版本), then prints with `pdfFooterTemplate(` (`#57606a` literal: Chromium's
header/footer page reads no stylesheet). `<title>` is `firstH1Text(` of the body, else the file stem.
The edit page's `@media print` hides `CAPTURE_HIDE_READER` + `CAPTURE_HIDE_EDITOR`, the same two
lists the screenshot-mode rules are generated from (`captureHideRule(`): add a control to the list,
not to one of the rules. `test/cli-pdf.test.js` reads PDFs with `pdftotext` / `pdfinfo`
(poppler-utils; `ci.yml` installs it for the `main` group).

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

Tests live in `test/` — `md2doc.test.js` (renderer), `images.test.js` (image assets), `scroll-anchor.test.js` (zoom/resize reading position), `lightbox.test.js` (diagram popup), `cli.test.js`, `code-operator.test.js`, `highlight.test.js` (syntax colour), `code-edit.test.js` (the in-place code edit's pure core, `lib/editor/code-edit.js`), `theme-runtime.test.js` (`lib/theme/runtime.js` in a vm: the order of Mermaid renders on its serial chain); mostly regex assertions against rendered HTML. `editor-click.test.js` is the edit page's click-through check (Playwright, Chromium + WebKit, part of `test:browser`; the two IME checks run in Chromium only, `opts.engines`, because they drive composition through CDP); `wave-canvas.test.js` checks the wave editor's engine canvas the same way (also `test:browser` only — CI's `test` job installs no browsers). Run with `npm test`; a new file must be added to the `test` script in `package.json`.

**Reader click-through checks** — `npm run test:browser` (`test/reader-click.test.js`)
clicks every reader control for real in Chromium and WebKit at 1440×900 and 390×844 and
asserts from DOM geometry, never screenshots. One check is the exception: the drawer TOC
jump runs in Chromium only, at 900×800 with classic (space-taking) scrollbars, in its own
browser (`opts.engines` + `opts.launch`). It is not part of `npm test`; CI runs it in
`.github/workflows/browser.yml`, which has no path filter: its `click` job is a required check and
runs on every pull request (since the test-speed change it is an aggregate job, see **Sharded and
parallel test runs** below). `test:browser` also runs `test/reader-anim-perf.test.js` (v3.20.1): the
sidebar toggle's animation on a README-scale page and on a generated document the size of a real
spec, asserting that the column width changes once per toggle, the layout budget, the latency from
the click to the first moving frame, and no skipped frame while it moves (the timing bounds in
Chromium only; WebKit prints its numbers). Any change to the reading
view (sidebar, TOC, search, mobile bar, tables, focus, lightbox) adds or updates a click
check in the same change and runs this suite before it is called done — the user should
never be the one who finds a reader UI bug. One-time setup: `npx playwright install chromium webkit`.

**Sharded and parallel test runs.** `test/tools/shard.js` splits `reader-click` and
`editor-click` by check index, round-robin: `MD2DOC_SHARD=i/N` runs checks `i-1, i-1+N, …`;
`MD2DOC_WORKERS=K` makes the file fork K such shards of itself and print their output in shard
order (default one per core, at most 4); `MD2DOC_LIST=1` prints the checks without a browser.
With both set, the K workers split shard i/N again (worker s runs `(i + N*(s-1))/(N*K)`), which is
how a CI job uses its runner's cores. Checks stay independent (each has its own server, context and
page; each worker its own browser), and the runners carry on past a failure, so every shard
reports every failing check. `test/shard-partition.test.js` (in `npm test`) reads the shard counts
from `browser.yml`'s matrix (`# shards: <suite>=N`) and `ci.yml`'s, and proves the shards are
disjoint and add up to the unsharded run, and that nested workers cover exactly their shard.
`test/tools/run-suites.js` splits `npm test` into groups derived from the `test` script: `runtime`
(editor-client-runtime), `journey` (editor-journey) and `main` (every other file, script order).
The two long suites are split again into **scenario shards** by `test/tools/segments.js` (the same
`MD2DOC_SHARD` / `MD2DOC_WORKERS` / `MD2DOC_LIST`, plus `MD2DOC_ONLY=<text>` to run the scenarios
whose name contains it and `MD2DOC_TIMES=1` for each scenario's seconds): every top-level scenario
sits behind a `seg.scenario('name')` gate, numbered in source order. Inside a shard a suite still
stops at its first throw; see "The Two Long Puppeteer Suites" below for what a new scenario owes
the gate. `run-suites.js --parallel` runs `main` beside 3 shards of each long suite
(`PARALLEL_WORKERS`); `main` never sees the split variables.

CI: `browser.yml` runs a `scope` job (docs-only.sh), then `click-checks` per engine × 4 shards
(each runs shard i/4 of `reader-click` and then of `editor-click`, `MD2DOC_WORKERS: 4` inside the
job), and `perf` (the four timing suites plus the edit page's layout count and, since v3.30.0, its render timing (`editor-render-perf`), alone on a runner), then
the required `click`, green only when every job was. `ci.yml` runs `scope`, then two jobs, one
`- { run: '<part> + <part>' }` matrix line each (`run-suites.js --run`, which the partition test
parses with the runner's own `parseRun`): `test (main + journey x4)` and `test (runtime x4)`, then the
required `test`. Until 2026-12-16 it was `reader-click` per engine plus `editor-click` per engine × 5
shards (3 workers each) and five `ci.yml` jobs: 18 jobs at once, under the free
plan's 20 concurrent runners. Measured before (v3.21.2, run 48716948358 / 48716948307, from the
job logs): the click step 2 h 53 min (editor-click 2 h 37 min of it), `npm test` 38 min 35 s
(runtime 15 min 48 s, journey 18 min 40 s). After PR #105 (runs 48873257830 / 48873257965, wall
clock of the workflow run): `click` 18 min 25 s (editor-click test steps 870–1010 s), `test`
19 min 18 s (test steps: main 275 s, runtime 950 s, journey 1118 s). After the scenario shards and
the in-job workers (PR #106, runs 49217830996 / 49217830896, same method): `test` 5 min 11 s (test
steps: main 274 s, runtime 228 / 247 s, journey 166 / 174 s, so `main` is now the long pole),
`click` 7 min 43 s (editor-click test steps 306–383 s, reader-click 141 / 154 s, perf 237 s; each
browser job also spends 33–71 s on its browser setup step).

Measured on the 4-core cloud container, 2026-12-11, wall clock of each command: editor-click
Chromium in one process (main at 9151188, 1741 checks) 4654 s; with `MD2DOC_WORKERS=2` 2360 s, with
4 1242 s (1742 checks); WebKit with 4 1348 s (1727 checks); `npm run test:browser` click part
(reader-click 273 checks 215 s + editor-click 3469 checks 2605 s, both engines, 4 workers);
`npm run test:parallel` 1141 s (main 305 s, runtime 990 s, journey 1141 s). Every one of those runs
green. After the scenario shards (2026-12-14, same container, each run green): the two long suites
unsplit, side by side, journey 1122 s and runtime 966 s (17a1f6c); `npm run test:parallel` 485 s
(main 294 s, runtime 485 s and journey 460 s with 3 workers each). The slowest scenarios, measured
with `MD2DOC_TIMES=1` under that load: runtime's S3 T8 sweep 148 s and S2 T8 conversion matrix
99 s (both land in runtime's shard 2 of 3, hence its 484 s against 261 s for the other two),
journey's V2 toolbar matrix 53 s and V4 mark property 52 s. `npm run test:browser` at the same
commit: reader-click 273 checks 207 s and editor-click 3469 checks 2509 s (4 workers, green), then
wave-canvas's WebKit redraw budget red again (medians 25 / 24 / 26 ms against 24 ms), the
known-red above; diagram-load-perf and theme-toggle-perf, run by hand after it, green. **`wave-canvas`'s redraw budget fails on this container with or without the change**: on
main at 9151188, idle machine, Chromium medians 15–23 ms against 16 ms (2 of 3 runs red) and WebKit
26–48 ms against 24 ms (every run red). Do not loosen it from here; CI uses its own CI budgets on
the `perf` runner.

## CI Minutes Are Paid (2026-12-16)

The organisation pays for Actions minutes. GitHub bills each job's run time **rounded up to whole
minutes, per job**, and a Windows minute counts twice, so a job's fixed cost (start, checkout,
`npm install`, browser setup: 30–70 s, measured below) plus its rounding (half a minute on average)
is paid once per job. Four rules, each already in the workflows:

- **Concurrency cancel.** `ci.yml`, `browser.yml` and `windows.yml` carry
  `concurrency: { group: <workflow>-<PR number or ref>, cancel-in-progress: true }`: a new push to a
  PR cancels the run still going for the old head. `publish.yml` keeps its own group with
  `cancel-in-progress: false` (a release is never cut in half). The aggregates `test` and `click` stay
  `if: always()`: a superseded run reports them RED on its old commit, never green, and the newest
  commit's run is never cancelled by an older one. Measured before: 16 CI and 20 browser runs since
  2026-12-01 were superseded while still running (`batch4-export` alone: four in a row).
- **Timeouts.** Every job of `ci.yml` and `browser.yml` has `timeout-minutes` (scope / aggregates 5,
  test jobs 20, perf 15; the measured jobs take 6–8 min), `windows.yml` 20 (was 45, billed ×2).
  Without one a hung browser runs to GitHub's 6 h default.
- **Few, full jobs.** Pack work onto a runner's 4 cores rather than spreading it over more runners:
  `main` is one process that mostly waits (measured on the 4-core container: alone ~300 s, beside
  journey x4 322 s with journey's own 306 s unchanged), so it shares a runner with a long suite.
  The wsl legs of `windows.yml` test the zip the `windows` job built (artifact `md2doc-win-zip`,
  one-day retention) instead of each running `npm install` + cargo + `package.js` again (~85 s a leg,
  billed ×2). Before adding a job or a matrix leg, count its fixed cost.
- **No duplicate runs.** Each workflow runs on `pull_request` (and by hand); nothing on `push` to
  `main` re-runs a suite (`publish.yml` has no `npm test`). Push once, after the green local gate
  (next section): every push to a PR is a full paid run of all three workflows.

Measured before (run 49824370694 / 49824370698 / 49811432041, PR #116 / #115, billed = each job's
duration rounded up; jobs API; wall = run start to last update): `CI` 7 jobs **28** min, 6.3 min
wall (test steps: main 307 s, runtime 235 / 256 s, journey 216 / 156 s; setup per job 25–45 s,
poppler 23 s of it in `main`), `browser` 15 jobs **94** min, 10.5 min wall (editor-click 37–71 s
browser setup + 330–412 s test step each, the WebKit `install-deps` alone 41 s), `windows` 3 jobs
11 min = **22** billed, 3.8 min wall: about **144 billed minutes per push** to a code PR (windows
only when its paths change). PR #119's first run (49852233403 / 49852233073 / 49852233251): `CI`
**17** billed, 7.4 min wall (`main + journey x4` 427 s, `runtime x4` 401 s); `browser` the seven
click-checks jobs that ran their tests 418–552 s each, 64 billed with perf; `windows` 22 billed
(wsl legs 150 s each, 6 + 6 instead of 8 + 8, but the windows job's cargo was cold: 276 s).

**Caches are per branch.** A pull request reads its own branch's caches and `main`'s, nothing
else, and these three workflows run on pull requests only, so `main` held no cache and the FIRST run
of every new PR branch started cold: npm, the Playwright browsers (PR #119: no WebKit cache, then a
slow apt mirror held one job in `playwright install` until its 20 min timeout cancelled it) and
cargo. `cache-warm.yml` fills them on `main` (when `package.json`, the browsers action or the Cargo
files change, weekly, and by hand) and does nothing on a hit. A new cache key read by a PR workflow
belongs in it. `npm install` uses `setup-node`'s npm cache keyed on `package.json`
(`package-lock.json` is gitignored: versions still resolve fresh, only tarballs come from the cache).

**More workers is not free for timing checks.** reader-click runs 3 workers, not 4: with 4 on the
4-core runner WebKit missed the sidebar's first animation frames (`sidebar D1`, PR #119's first
run). editor-click runs 4. The repository is public, and GitHub's standard hosted runners are free
for public repositories: if the bill does not move, check what is billed before cutting further.

## Push Once, After a Green Local Gate

**Do not push a fix to see whether CI likes it.** On a feature branch, commit
locally and keep going; push only after the full local gate is green on a clean
tree (`git status` empty). The two commands run one after the other, never at the
same time (each already uses every core it should, and the timing suites inside
`test:browser` run only after the click workers have exited):

```bash
npm run test:parallel     # everything CI's test jobs run: npm test's main group beside 3 shards of each long suite (~8 min here)
npm run test:browser      # Chromium + WebKit click checks with parallel workers, then the timing suites (~50 min here)
```

`rtk proxy npm test` (sequential, about 40 min) and `npm run test:browser:chromium` /
`test:browser:webkit` / `test:browser:perf` still work; each piece is well under a cloud
session's 2-hour limit for one background command.

CI is the final confirmation and should run once per batch, not once per fix.
It is still worth that one run: the runner lays the page out at fractional
pixels this machine does not, and v3.10.0's ⠿ / row-grip contact only showed
up there (CI #66). Learned the hard way on PR #44: pushing after every fix let
CI find the next leftover each time, roughly fifteen 40-minute runs in a day.

Before a long run, sweep every test for every way a changed contract is read
(a button count AND the counts derived from it, a selector AND its sibling
spellings, a message AND its fragments). The long suites stop at the first
throw, so each site the sweep misses costs one whole run.

The exception is a handoff push (the branch has to move to another machine):
push, and say in the PR that it is unverified.

## Release Flow

Tests run **once per release, on the pull request**. `main` is protected: merging
needs a PR whose `test` (CI) and `click` (browser) checks are green on a branch that
is up to date with `main`, and nobody pushes to `main` directly. So a merge lands
exactly the tree that was tested, and nothing re-runs the suites afterwards: the
push to `main` runs only `publish.yml`, which does not run `npm test`
(before this, v3.12.1 ran `npm test` four times — PR, merge, release commit, tag —
about 145 runner-minutes and 40 minutes between merge and npm).

The version is bumped **inside the PR**; the merge releases it (since v3.18.6):

```bash
# on the feature branch, before merging:
npm version <major|minor|patch> --no-git-tag-version   # package.json only (package-lock.json is gitignored)
# CHANGELOG.md top heading: ## vX.Y.Z — YYYY-MM-DD
git commit -am "chore: release vX.Y.Z"
# push → PR → wait for `test` and `click` → merge (keep every commit):
gh api -X PUT repos/helping-ai-workflow/md2doc/pulls/<N>/merge -f merge_method=merge
```

The push to `main` triggers `.github/workflows/publish.yml`. When `package.json`'s
version has no tag yet, that one job runs `scripts/release-check.js` (tag =
`package.json` version = top CHANGELOG heading, commit on `origin/main`) → a smoke
render → creates the annotated tag `vX.Y.Z` on the merge commit (with its
`GITHUB_TOKEN`) → `npm publish`. A merge that leaves the version alone (docs-only)
finds the tag already there and stops after its first step. The registry updates
within a couple of minutes. Nobody pushes a tag by hand any more — a cloud session
cannot (its proxy refuses tag pushes) — but a hand-pushed `vX.Y.Z` still works:
the same file runs the same checks without the tagging step, and a version already
on npm is never published twice.

The tag and the publish are one job on purpose: a tag pushed with `GITHUB_TOKEN`
starts no other workflow, so a separate tag-triggered job would never run.

Check the release: `gh api 'repos/helping-ai-workflow/md2doc/actions/workflows/publish.yml/runs?per_page=1' --jq '.workflow_runs[0] | .head_branch + " " + .status + " " + (.conclusion // "")'`
(`main completed success`) and `npm view @helping-ai-workflow/md2doc version`.

**Do NOT run `npm publish` manually.** The auto-publish handles it. Manual publish risks racing the GitHub Action or publishing an out-of-sync build.

**Verify locally** with `npm install -g @helping-ai-workflow/md2doc@latest && md2doc --version`.

Feature branches that aren't ready to ship: just push the branch (no version bump).

### README Moves With the Change

**A user-visible change (a new feature, a change in behaviour, a change in the interface) updates
`README.md` in the same PR. When the interface visibly changes, re-shoot the affected screenshots
with `node docs/readme/shots.js`** (it renders `docs/readme/demo.md` and writes
`docs/images/readme/*.jpg`; update the script when the UI it drives has moved, and the captions
under each image in `README.md`). Owner decision, 2026-12-11, after the README fell behind
v3.15–v3.21.2 (the bake-at-render-time diagrams, the sidebar rail, both screenshot modes).
The owner watches the repo's size: keep the shots JPEG, no larger in pixels than before, and each
file at or under the one it replaces (`QUALITY` in `shots.js`). For Mermaid to be baked the way a
user sees it, run the script with a Chromium puppeteer can launch (in a cloud session:
`PUPPETEER_EXECUTABLE_PATH` set to the `chrome` under `/opt/pw-browsers/chromium-*/chrome-linux64/`).

### UI Changes Are Previewed First (owner rule, 2026-12-16)

Any user-visible change (controls, menus, banners, dialog and message text, layout, PDF look) is
shown to the owner as a clickable artifact preview and approved **before** it is implemented. Until
then, build only the plumbing that nothing draws (a server route, a client state or event), and give
any text the user could meet a plain placeholder marked as pending the preview. After implementing,
screenshot the real page and compare it with the approved preview before the PR merges. A bug fix
that restores the expected behaviour without new chrome is not gated.

### Edit In Place, Notion-Like (owner rule, 2026-12-16)

Text content on the edit page is edited directly where it is shown, with the caret in place, never
through a separate source box. Raw / MD 原始碼 editing is acceptable only as an explicit secondary
option (⠿ → MD 原始碼) or for diagram sources. Any block that can only be edited through a source
box is a gap to report to the owner, not a finished feature. v3.28.0 moved blockquotes and callouts
to in-place editing because of this rule (before, a click on a quote opened the raw box, and the
first draft of callouts did the same; the owner rejected it). Still source-only today, and reported:
footnote definitions with continuation lines, and a quote holding a table, a diagram, an item of two paragraphs, a quote inside a list item,
a callout inside a quote, or a lazy (`>`-less) continuation line.

### Reader and Edit Page Stay Consistent

A control that exists on the reader page and is brought to the edit page (or the reverse) keeps the
same position, icon and behaviour unless the owner asks otherwise. v3.21.1 put the edit page's
screenshot button in the editor toolbar instead of the reader's TOC header (`#capture-mode-toggle`),
nobody compared the two pages, and the owner found it (fixed in v3.21.3). Before calling such a change
done, screenshot the reader and the edit page side by side at the same viewport and compare where the
control sits.

### Docs-Only Pull Requests

A PR that changes nothing but `README.md`, `CLAUDE.md` and `docs/**` skips the
whole gate: no local `npm test` / `test:browser`, no version bump, no tag. Both
workflows still run, but their `scope` job (`.github/docs-only.sh`) skips every
test job, so `test` and `click` go green in about a minute and the PR can merge.
GitHub shows the new README at merge; the npm page keeps the old one until the
next release that ships code. Ask the user before turning a docs-only change
into a release. (v3.14.1 shipped a README rewrite through the full flow: about
1.5 hours, and the user called it too long.)

`CHANGELOG.md` is not on the list: `test/editor-client-runtime.test.js` edits
the real `CHANGELOG.md` as a fixture, so a change to it runs the suites. Adding
a path to the list in `docs-only.sh` means first grepping `test/` for every
read of it.

If the repository ever becomes private, the free plan loses branch protection and
the "tested once on the PR" guarantee with it — restore the `push: main` trigger in
`ci.yml` and `browser.yml` and the `npm test` step in `publish.yml` first (since
v3.18.6 a push to `main` publishes a new version straight away).

## When Touching `renderer.table`

The custom table renderer emits `<colgroup>` + per-cell `class="cell-narrow|cell-prose"` based on a content heuristic (`classifyColumns` in `lib/md2doc.js`). Two non-obvious rules:

1. `unbreakableRun` regex omits `_` — snake_case identifiers like `pmac_tx_tvalidchk` would otherwise be classified as one 17-char unbreakable token and never reach the ≤ 12 narrow threshold. `_` is treated as a break point for classification only; CSS `white-space: nowrap` on `<td><code>` still keeps the rendered token whole.
2. The heuristic uses **data rows only** for `hasWhitespace` / `maxTokenLen` / `avgCellLen`. Headers like "Clock Domain" contain whitespace but are not representative of cell content. Header is used as fallback only when the column has no data rows.

If you change either rule, re-run `npm test` and visually re-check `mac_merge_tx_spec.md` rendered output — that's the realistic stress test for the heuristic.

## Lightbox Zoom — Do NOT Use `transform: scale()`

`.lightbox-canvas` is resized in px (`width = naturalWidth * zoom`) and its child is
`width: 100%; height: auto`. That is deliberate: a CSS transform scales the painted
pixels but leaves the scroll extent at the pre-zoom size, so the enlarged edges become
unreachable — which defeats the whole point of the overlay. `test/lightbox.test.js`
asserts `stage.scrollWidth > stage.clientWidth` after zooming, and a transform-based
rewrite fails it.

`.lightbox-stage` needs `position: relative`: it must be the canvas's `offsetParent`
for the cursor-anchored zoom maths.

## CSS Cascade — Read Before Editing

`.content { min-width: 0; flex: 1 1 auto; }` is the flex base for the content column; **do not** add `overflow-wrap` / `word-break` here — those are prose-only and live on `.content p, .content li, .content blockquote`. There's a test guard asserting this; if you regress it the suite will fail.

Sticky first column uses `position: sticky; left: 0; background: #ffffff` on `tbody td:first-child` + `thead th:first-child`. v3.8.0 removed zebra striping and the grey header (horizontal rules only); the first column keeps its opaque white so horizontally scrolled cells don't show through it.

## Dark Mode — Colours Go Through `lib/theme/tokens.js`

The reader's colours are themed by a post-pass (`applyReaderTheme`, called at the
end of `renderMarkdown`), not by editing the HTML template literal. Every colour
literal in the reader `<style>` block that has a role in `THEME_TOKENS` is
rewritten to `var(--md-<name>)`, and `:root` defines it from
`THEME_TOKENS[].light[0]` in `lib/theme/tokens.js`. To change a light colour, change
the literal in `lib/md2doc.js` AND its `light` entry in `THEME_TOKENS` (and set its
`dark` value); an edited literal that is no longer in the table is neither rewritten
nor themed, and the allow-list check fails if the two disagree.

**Adding a new colour literal to reader CSS:** give it a role in `THEME_TOKENS`
(light literal + dark value) or, if it must stay fixed, add it to `KEEP_LITERALS`
with the reason. `test/reader-design.test.js` fails on any literal that is in
neither — that is the allow-list doing its job. Rules whose selector contains `.lightbox`
are skipped (already dark). Since v3.10.0 the editor is themed: its chrome uses `direct`
roles (`ed-*`, `syn-*`) written as `var(--md-…)` in the CSS — a direct role's light value
never claims a reader literal — and the waveform editor keeps literals mapped by `wave-*`
roles. In `.ed-` rules every `rgba()` must be a role or listed in `KEEP_RGBA`.

The browser side is `lib/theme/runtime.js`, plain JS inlined into the page — it is
NOT inside the template literal, so backslashes and regexes are fine there, but it
must never contain a closing script tag (a test guards that). The theme attribute
is `data-md2doc-theme`, never `data-theme` (hosts such as the artifact viewer write
their own `data-theme`). `renderMarkdown(…, { noTheme: true })` skips the post-pass;
only the light-lock test uses it.

## Editor Client — Guarded Retired-Name Substrings

`test/editor-client.test.js` asserts `lib/editor/client.js` contains none of a list of bare substrings naming retired editor-bar internals (`ed-bar`, `attachGutters`, `dismissBar`, etc., matched with plain `includes`, not word boundaries) — ordinary prose can trip it (a comment mentioning "fixed-bar" once reddened the whole suite via `ed-bar`), so grep that guarded list before committing a new comment into `client.js`.

**But do not count occurrences in `client.js` with `grep`.** The file carries a
literal NUL byte — `const DRAWIO_FP_SEP = '\u0000';`, line 17608, offset 1010799 —
so GNU grep (3.11, measured) classifies it as binary and *prints
`binary file matches` instead of the matches*. The failure is silent when you
pipe: `grep -o waveEditBtn lib/editor/client.js | wc -l` reports **0**, the same
answer as "not present"; `grep -ao …| wc -l` and node's `String.indexOf` both
report **16**. A plain `grep -n` for a pattern that matches line 17608 prints
nothing either. `grep -c` happens to be unaffected (it counts *lines*, not
occurrences), which is why this hides for so long.

So: for any count or absence check in `client.js`, use `String.indexOf` in node
(what the guard test itself uses) or `grep -a`. A count taken with `grep -o`
reads as a clean guard — which is exactly the direction that lets a retired name
ship.

## Counting With Shell Tools — Three Ways The Number Lied

The `grep -o` trap above is one instance of a wider problem: a shell tool
answers the question it was asked, which is often not the question you meant.
v3.6.0 lost review time to all three of these.

**1. `git diff | grep` can return nothing, silently.** Observed twice on this
branch — once by the controller, once independently by a reviewer — a piped
`git diff` produced no output at all while the same diff redirected to a file
produced the expected lines. The environment's RTK wrapper summarises large
diffs, and a summary contains none of the `+`/`-` lines a filter is looking
for. **The conditions were never pinned down**: the same command on other
ranges reproduced fine, so this is recorded as observed-not-characterised
rather than as a rule about which diffs are affected.

What makes it expensive is the direction of the failure. A deletion audit —
"did this change remove any assertion?" — reads an empty result as **no
deletions**, which is the answer that lets a weakened test ship. Same shape as
`grep -o` on `client.js`: the silent failure and the clean bill of health are
the same output.

So: when the answer matters, **redirect `git diff` to a file and read the
file**, or go through `rtk proxy`. Never pipe it.

**2. Counting lines that contain a word is not counting statements.** A fix
round reported "6 assertions removed, 16 added" from
`grep -c '^+.*assert'`. The real numbers were 5 and 10: seven of the extra
hits were comment prose — `// So the assertions are:`, `// It is asserted
present rather than`, and four more. The word appears in writing about the
code as often as in the code.

**3. Say which range and which method, or three people get three numbers.**
The same deletion audit produced 50, 52 and 57 from three parties. All three
were arrived at honestly: 50 was correct for `b915295..aec8c5d`, 57 is correct
for `b915295..5d719b1`, and 52 does not reproduce at any commit on the branch.
The same happened with the backtick count (352 vs 348, both correct, different
definitions — see the template-literal section above). A number quoted without
its range and its method is not a measurement; it is a rumour that outlives the
commit it came from.

## The Two Long Puppeteer Suites — No Per-Scenario `try`/`catch`

`test/editor-client-runtime.test.js` and `test/editor-journey.test.js` run every
scenario in one unguarded sequence. **The first throw ends the run**, so every
scenario after it is silently not executed — the log just stops. Two consequences
that cost this repo 20 minutes a pop, twice in one batch:

1. **A `TimeoutError` returns zero information.** Never use a bare
   `waitForFunction` to wait for a value you can predict. Use
   `act → settle → grace → read the actual value → assert.strictEqual(...)`, so a
   wrong guess prints the real value instead of `Timeout 30000ms exceeded`.
2. **"The test exists" is not "the test ran."** A v3.4.0 data-correctness bug
   (a table row drag re-pointing the caret at the wrong cell, so every subsequent
   keystroke lands in the wrong cell) sat undetected because scenario 1 always
   threw first and scenario 2 was never reached. When you add a scenario, confirm
   it actually appears in the `OK` output — an unreached scenario reads exactly
   like a passing one.

**Split into shards since test-speed-2 (`test/tools/segments.js`).** Each top-level scenario is
`if (seg.scenario('name')) { … }` in the suite's own function, numbered in the order that function
reaches the gates; a shard runs every N-th one, in order, and its first throw ends that shard only
(a worker that dies without its tally line fails the parent). What that asks of a scenario:

- **A new scenario gets a gate** at the top level of the function, never inside a loop or a
  branch (the index must not depend on run-time values). A further statement of the same scenario
  (a trailing `console.log('… OK')`, a second block) is `if (seg.also())`. A scenario left without
  a gate would run in every shard; `MD2DOC_LIST=1` (run by `shard-partition.test.js`) fails on
  anything printed outside a gate, and that test also checks the gate count against the listing.
- **No scenario may lean on another's leftovers**: a shard runs a different subset before it.
  Two blocks that share state are one scenario (`seg.also()`): wave T9b compares against the
  bytes T9a saved (`mouseCreatedDisk`). editor-client-runtime's scenarios that drive `setup()`'s
  document each take a fresh copy, `const { url, mdPath } = await sharedDoc();` (they used to share
  one server and one file). Declarations between scenarios (helpers, fixture text) run in every
  shard, so they stay pure.
- **"The test ran"** now also has a count: each shard ends with
  `<suite>: k of n scenarios ran (shard i/N)`, and reaching that line means every one of its k
  scenarios finished. The `OK` lines of all shards together are the unsplit run's, as a multiset
  (checked when the split went in: journey 199, runtime 378, none missing or extra).
- One scenario on its own: `MD2DOC_ONLY='<part of its name>' node test/editor-journey.test.js`
  (`MD2DOC_LIST=1` prints the names).

Reading a red run: a failure carrying **0 `AssertionError`** plus
`TargetCloseError` / `Navigating frame was detached` / `Protocol error` is
infrastructure (the browser was reaped), not a product defect — rerun. A
`TimeoutError` landing on a **newly written fixture** is usually real; one landing
on a **pre-existing helper the diff never touched** is usually flake. Either way,
rerun until green — never interpret a red run you have not reproduced.

**A third category the two rules above will misclassify: the run that read a
tree nobody ever committed.** `npm test` opens each suite's files when that
suite starts, ~20 suites in, so a long run that overlaps an agent writing to the
same working tree executes a mixture of revisions. That red carries real
`AssertionError`s — so the rule above calls it a product defect — and it is not
one; it is unattributable, and chasing it costs a full run plus the diagnosis.
It happened once here (v3.4.0 batch 3): the failure message quoted a string that
`git grep` finds **zero** times at the revision the run started from, zero at the
revision that landed mid-run, and zero at HEAD. It only ever existed on disk,
uncommitted.

So: **never start a long suite while anything else is editing the same tree**, and
before believing any long-run failure, `git grep` a distinctive string from its
message against the revision the run started from. Zero hits means the run is
void — rerun on a clean tree (`git status` empty) and do not attribute it. A
separate worktree is the way to run and edit at once.

## Font Metrics Differ Between This Machine and CI

The reader and editor font stack starts `-apple-system, BlinkMacSystemFont,
"Segoe UI", "Helvetica Neue", Arial, …`. On a machine with Inter installed
(the cloud container has it), fontconfig resolves "Segoe UI" and
"Helvetica Neue" to Inter; the CI runner has no Inter and lands on other
fonts. Text widths differ, so a check that hard-codes where a width lands
passes in CI and fails here, or the other way round, with the product right
both times. Six checks did exactly that after v3.18.8, all test-side:

- `scroll-anchor` required a 60px column change to cross a line-count step;
- two `ArrowDown out of a just-edited paragraph` rows expected the caret
  after a space that, in Inter, is the farther boundary;
- the TOC jump clicked a long title's box centre, which a 300px sidebar
  clips (the box is `max-content`).

So: derive a position from the page (nearest boundary, measured edge), press
where a reader presses (the row's text, not its box centre), and size a
reflow so it crosses a step in any font. To check a fix in the CI-like fonts,
hide Inter with a `FONTCONFIG_FILE` whose `<rejectfont>` globs
`/usr/share/fonts/opentype/inter/*`; to go back, UNSET the variable
(`env -u FONTCONFIG_FILE`). `FONTCONFIG_FILE=""` is not unset: it loads a
different configuration and produced failures of its own during this
investigation.

## WebKit's First Frames on a Cold Shader Cache (Playwright 1.66)

Playwright 1.66's WebKit (27.2) on Linux draws NO frame for about a second the first time a browser
process composites a blurred `box-shadow` (the phone drawer's), while Mesa compiles its GL shaders
into an empty `~/.cache/mesa_shader_cache`, which every new CI runner has. Measured on the cloud
container with that folder removed: no `requestAnimationFrame` from 65 ms to 958 ms after ☰, then the
drawer at its end; a read in the gap sees the last frame's sample (computed transform 2-4 % into the
slide) while `getAnimations()` may already say `finished`. A `left` / `translate` transition or
`will-change` changes nothing; a warm cache, or the second page of the same browser, never shows it.
So it is the environment, not the product (no state waits for the transition, and Safari on iOS /
macOS draws through Core Animation / Metal, not Mesa). reader-click answers it twice:
`warmUpFrames(` draws one throwaway transition with that shadow in each browser it launches, and
`sidebarSettled(` reads only inside a frame. To reproduce: `rm -rf ~/.cache/mesa_shader_cache`
before a WebKit run. PR #123 kept Playwright 1.63 for this; `test: Playwright 1.66 …` moved it on.

## Never Infer a Hit From `getBoundingClientRect()`

The browser dispatches a press through `elementFromPoint` / `elementsFromPoint`, which
account for stroke width, `pointer-events`, paint order and transparency. A rectangle
comparison knows none of that, and it **lies in both directions**:

- **False red.** v3.5.0 had a guard asserting a selection rect covered a label before
  pressing it. The boxes said no; `elementFromPoint` at that exact pixel said the rect
  really was on top. The guard was measuring the wrong thing, not reporting a real
  change.
- **False green.** Two boxes overlapping proves nothing when the top one carries
  `pointer-events: none` — it never intercepts at all.

Related, and measured here: **SVG paint order is document order.** In v3.5–v3.12 the
editor's own `renderCanvas` drew every lane before it drew the edges, so an invisible
10px `.ed-wave-edge-hit` stroke sat on top of every bus label underneath it — no matter
which `if` the hit-testing code happened to run first. A fix that only reorders the
checks does nothing. Since v3.13.0 the same rule decides it one level up: the WaveDrom
engine draws the waveform, names and labels (`lib/editor/wave-canvas.js`) and the
editor's interaction layer (`createLayer` in `wave-draw.js`) sits over the whole engine
svg, so `elementFromPoint` on an engine-drawn label or name always returns the layer.
Those two are hit geometrically instead (`labelHitAt` / `nameHitAt` in `wave-ui.js`,
from `canvas.labelBoxes()` and the measured lane tops) — the one sanctioned exception to
the rule above; everything the layer draws itself (dots, ⠿, edge hits, handles) is still
hit through `elementFromPoint`.

And: **a zero-length path has no hit area at all** (butt cap, no `stroke-linecap`).
A self-loop edge degenerates to exactly that, which is why it needs its handle to stay
hittable rather than relying on its line.

## One Concept, Two Definitions, and a Layer That Assumes They Agree

Three separate defects in v3.5.0 had the same shape — the same idea defined differently
at two ends of the system, with the code in between assuming one answer:

- `node` string indices are **cells**, while the drawing thinks in **cycles**; `.` and
  `|` occupy a cell but are not their own cycle.
- `getBoundingClientRect` boxes versus `elementFromPoint` hits (above).
- An empty string means "unset" to the engine's `captext` (a truthy test) and
  "set, draw the default ruler" to its `ticktock` (an `=== undefined` test) — so
  clearing a field had to DELETE the key, not write `''`.

When you touch a value that crosses a boundary, check what the far side does with it
rather than what your side means by it. Measure both ends.

## Changing a Count, a Roster, or a Pinned Measurement

Before you change any "number of X" — button counts, enabled-button tallies,
`scrollWidth` values in comments — grep the whole repo for that literal first.
Adding one toolbar button in v3.4.0 hit four test files, and one of the hits was
not the literal at all but a completeness assertion over the button-id set
(`TB_ROWS` in `editor-journey.test.js`).

Two rules that fall out of it:

- **Present-tense descriptions migrate; historical measurement narratives do
  not.** A comment saying "owns the 22-button roster" is a claim about today and
  must become 23. A comment saying "v3.2.1 measured 7/22 disabled" is a record of
  a measurement — editing the number fabricates data that was never measured.
- **Re-measure, don't recompute.** When a change invalidates a `MEASURED` comment,
  take the measurement again. A v3.4.0 gap tweak looked like it only moved one
  pinned number from 555 to 522; re-measuring showed the *other* number in the
  same sentence was already wrong (75, actually 42). This repo makes real
  decisions from `MEASURED` comments, so a stale one is expensive.

## A Traversal Bound Is Not a Count — Deriving Beats Grepping

The rule above says grep for a literal before changing a count. v3.5.0 followed it and
still went red: growing the wave editor's brush roster from 11 to 22 broke a scenario
whose Tab walk was capped at `60`. That `60` is not a count of anything — it is a
**traversal bound that merely has to be big enough for a count kept somewhere else**,
so grepping for `11`, `22` or `brush` finds nothing.

The general form: **changing a roster can break a constant that only has to be large
enough for that roster.** Those constants are invisible to the grep the rule above
prescribes.

So: a bound over a collection should be DERIVED from that collection at the point of
use, not written as a number. `test/editor-journey.test.js` now computes its Tab caps
from the dialog's actual focusable count (`modalFocusableCap`), using the same selector
and the same filters as `wave-ui.js`'s own `focusables()` — a copy of the product's
rule, not a second opinion about it. Each site says in a comment why it is derived, or
someone will simplify it back to a number.

## `lib/md2doc.js`'s CSS Lives Inside a JS Template Literal

The `<style>` block is built inside a template literal, so **a backtick anywhere in a
comment you add there breaks the whole file** — and the break is a syntax error far from
where you typed it. This bit v3.5.0 twice, in two different tasks.

**`node --check` does NOT catch it.** A stray backtick usually closes the literal early
and leaves something that still PARSES — the file is valid JavaScript that means a
different thing, and the damage only appears when the renderer runs. v3.6.0's Task 10 shipped
exactly that: `node --check` clean, then `renderMarkdown` died at runtime with
`wave is not defined`.

So the check is not a syntax check. Either render a real document
(`node bin/md2doc.js some.md --out some.html` and confirm it exits 0 and writes the HTML —
always pass `--out`: without it the CLI opens the platform viewer, which on WSL is a Windows
browser on the user's desktop), or count the
backticks in the file and confirm the total is unchanged from the previous commit — a
correct edit to a CSS comment never changes that count.

**Say which count you took.** There are two, they differ, and both are correct — which is
how v3.6.0 spent a review round on two agents reporting 352 and 348 and each thinking the
other had miscounted. Measured at v3.5.0 (`be5cea1`) and again at v3.6.0, identical at
both, this branch moved neither:

- **352** — every backtick byte in the file.
- **4** of those are `` \` `` escapes, all on ONE line (4474 when measured at v3.5.0 and v3.6.0, inside a nested template
  literal: ``// refresh re-bakes a \`.drawio\`/\`.xml\` source that changed on disk``). In the lib of the commit that adds this sentence
  that line is 4760; the count is unchanged.
- **348** — structural backticks, i.e. the ones that actually open or close a literal.

**Measured at v3.10.0** (`9d19f50`, after `renderer.code` gained one template literal for
syntax colour): **354** every backtick byte, **4** `` \` `` escapes (still all on one line, 4856
in that lib), **350** structural. The 352 / 348 above stay as the v3.5.0–v3.9 record.

**Measured at v3.12.0** (after `renderer.code` split its fenced-code output into a `pre`
literal plus a wrapper literal for the copy button): **356** every backtick byte, **4** `` \` ``
escapes (one line, 4913 in that lib), **352** structural.

**Measured at v3.13.0** (`lib/md2doc.js` as last changed in `642d1a5`, unchanged at the
release commit; Task 3 of the wave redesign added one template literal for the CLI's
overflow warning): **358** every backtick byte, **4** `` \` `` escapes (one line, 4782 in
that lib), **354** structural. Counted with node, a backslash directly before the backtick
counting as an escape.

**Measured at v3.15.0** (`lib/md2doc.js` as last changed in `ec0b386`, unchanged at the
release commit; this release's edits to it — editor CSS, the reader's search fix — added
no backtick, and v3.14.1 measured the same): **358** every backtick
byte, **4** `` \` `` escapes (one line, 5283 in that lib, a 6822-line file), **354** structural —
unchanged from v3.13.0. Counted with node over the file's characters, a backslash directly
before the backtick counting as an escape.

**Measured at v3.17.0** (`lib/md2doc.js` as last changed in `b469ef5`, the image toolbar's
CSS, which added no backtick): **360** every backtick byte, **4** `` \` `` escapes (one line,
5555 in that lib, a 7118-line file), **356** structural. The +2 over v3.15.0 came in with
v3.16.0's screenshot mode (`bedc1b1` 358, `effb475` 360); nothing in this release's editor work
(all in `lib/editor/*.js`, `lib/theme/runtime.js` and CSS without backticks) moved it. The one
change to the lib's JavaScript, `loadGraphviz` / `renderDotSvg` (the Graphviz bake split out so
`/api/preview` can share it, `247579e`), is string concatenation and moved it neither. Counted with
node over the file's characters, a backslash directly before the backtick counting as an escape.

**Measured at v3.17.9** (the `[[...]]` citation moved from a text pre-pass inside `renderMarkdown`
to a require-time `citation` inline extension plus a `link` tokenizer override for citations inside a
link label; the +46 are comment prose and the extension's renderer literal, all outside the HTML
template): **406** every backtick byte, **4** `` \` `` escapes (one line), **402** structural, in a
7268-line file. Counted with node over the file's characters, a backslash
directly before the backtick counting as an escape.

**Measured at v3.18.0** (`lib/md2doc.js` as last changed in `d7eb9a3`; T1 added the continuation
block's renderer and its CSS rule, whose markup is template literals outside the HTML template, and
comment prose): **436** every backtick byte, **4** `` \` `` escapes (one line), **432** structural, in a
7486-line file. Counted with node over the file's characters, a backslash directly before the
backtick counting as an escape.

**Measured at v3.31.0** (maint batch 7, after merging v3.30.0, which measured 488; this release added
the `file:` URL image path and the `safeResolve` comment, all outside the HTML template): **492** every
backtick byte, **4** `` \` `` escapes (one line, 7594 in that lib), **488** structural, in a 9653-line
file. Counted with node over the file's characters, a backslash directly before the backtick counting
as an escape.

Both totals are even, which is the property the check is really after; an odd one either
way means a literal is unbalanced. Quote the number AND its definition, or the next reader
re-litigates it.

Related and separate: **a backslash collapses the same way a backtick does.** Earlier in
the v3.6.0 batch a `\s` inside the literal became a bare `s` and silently disabled half a
feature. Nothing in the file is collapsing today.

That `<style>` block is also where every `.ed-wave-*` rule lives: visual properties
(stroke, fill, opacity, dashes) belong there as CSS classes, not as inline SVG attributes
— a renderer with two styling mechanisms means the next person changing colours edits one
and silently misses the other.

## A False Sentence Next to Correct Code Costs a Fix Round

v3.6.0 found four of these, none of which reddened a single test:

- `test/wave-geometry.test.js` asserted `'斜坡終點即錨點'`. The number was right and the
  reason was wrong — the engine's anchor is the ramp's **midpoint**, the 50% crossing. The
  claim had been derived from `0m0`, which is a same-level blip, not a transition.
- `isLineBrick` was a **deny-list**, so its comment described what it excluded while the
  code silently included `zzz`/`uuu`/`ddd`, whose geometry nobody had measured.
- `edgeHitAt`'s comment said "`SIZES.nameColWidth` is 0 in this file" three lines from the
  commit that changed it to 120.
- `renderUnmodelled`'s neighbour claimed "zero occurrences of `hscale`, `period` or
  `phase`" a task after all three were modelled.

Each one would have sent the next reader to a wrong conclusion, and one of them (the first)
had already misled this project's own design notes for three tasks. When you change a
value, grep the file for prose that names it. A comment is an assertion with no test.

## Prefer an Allow-List Wherever a Rule Selects Cases

`isLineBrick` excluded bus, `xxx` and clock, and therefore silently admitted every brick
nobody had thought about. Rewritten as `isRampPair` — both sides must be `000` or `111` —
the next brush someone adds defaults to the OLD behaviour instead of to unverified new
behaviour.

The same shape appeared in `editor-journey.test.js`: T6b excluded decorations by class
name, so every new decoration had to be added to the list. Bounding the collection to the
grid's own measured extent excludes the whole name column at once, permanently. Keep a
deny-list only for things that genuinely fall INSIDE the allowed region.

Watch the escape hatch: the allow-list must test the same thing the exclusion does.
`uuu` maps to the level `'1'`, so a check written against level characters would have let
it straight back through a list built on brick names.

## Counting Is the Weakest Assertion

Two defects in one task survived a count and died to a position:

- `every` filters on `(index + base)`, not the bare index, so `head:{tick:3, every:2}`
  keeps labels **4 and 6**. The brief's assertion counted labels, and both behaviours give
  the same count for its fixture.
- Under `config.hscale: 2` the ruler's tick COUNT was already right and only its PITCH was
  wrong, so a count-only check passed on a ruler drawn at half the correct spacing.

Pin label text and x positions. Counting proves a loop ran, not that it ran over the right
things.

## A Test That Measures the Product Still Needs the Product to Draw in the Right Place

T6b buckets shapes into lane rows by measuring the painted grid rather than reading the
canvas's published attributes, deliberately: *"An editor that draws nothing is
indistinguishable from a correct one when both halves of the comparison come from the same
source."* That property is worth keeping — but when Task 6 moved the canvas origin and the
grid lines were still drawn from `y1='0'`, the measurement anchored on the wrong place and
the failure stopped naming its cause. A measurement-based test does not stop being useful
when the drawing is wrong; it stops being diagnostic.

## Three Ways a Puppeteer Press Lands Somewhere Else

v3.6.0's name column and ruler band broke every press helper in `editor-journey.test.js`,
three times, three different ways:

1. **Derived coordinates.** `cellPoint` computed a cell from `svg.height / laneCount` and
   `svg.width / cycleCount`. Both divisions are wrong the moment the SVG contains anything
   that is not lanes and cycles.
2. **Coordinates captured before a scroll.** `dragBetween(a, b)` resolved `b` before
   pressing `a`, and pressing `a` can scroll. The stale drop point produced "nothing
   happened" — which is exactly what a no-op-refusal assertion wants to see.
3. **Coordinates measured but clipped.** `getBoundingClientRect()` returns viewport
   coordinates even for content a scroll container has clipped, so a press on an element
   6px past the edge silently hit whatever was painted there instead.

All three now go through one `pointInCanvas(page, locate, msg)`: scroll, re-read, assert
visibility as a POST-condition. Resolve a point at the last possible moment, never before
a call that can scroll, and never reimplement the scroll arithmetic beside it.

## A Probe Fixture Shaped Like the Real One Is Not the Real One

A Task 8 self-check reported five dropped shapes where the suite's actual fixture drops
six, because its probe document omitted a lane and a `{}` spacer. The count never shipped,
but the evidence audited a document nobody runs. Use the literal fixture.

## Copying a Linked Worktree Does Not Detach It

A linked worktree's `.git` is a pointer file holding an absolute gitdir path. `cp -r` it to
`/tmp` and the copy's git commands operate on the ORIGINAL worktree's index — during
v3.6.0 that briefly staged a stale blob into the tree being reviewed. Probe in place, or
create a real worktree with `git worktree add`.

## The Transient Paragraph (v3.14.0)

Markdown cannot hold an empty block: a blank line is a separator, so an empty paragraph has no bytes to live in. The editor therefore keeps an empty paragraph as a **transient**: a DOM-only `.ed-block` marked `data-ed-transient` with **no `data-block-id`**, which owns no line until it has text. Every render drops it (`applyFullRender` clears the state), and it is discarded when left empty.

Gestures that create one — every caller of `createTransient(` in `lib/editor/client.js`, which is the list to trust over this sentence: Enter at the end or start of a block, Enter in an emptied paragraph or heading, Enter on an empty list item, Backspace on an empty top-level item or an empty heading, ＋ (Alt+＋ above) and the toolbar's 在上方／在下方插入 — which since v3.15.0 also open the "/" menu on the new transient (`openInsertMenuAt`) —, a "/" item picked in a paragraph that has other text (the paragraph commits and the item goes into a transient below it), 分隔線 on a transient, a divider or a diagram (Mermaid / Graphviz / WaveDrom / math) landed by "/", or a divider by the `---` shortcut (a focused transient below it), a real paragraph emptied and committed while focus stays inside it, e.g. Ctrl+S (`removeEmptiedParagraph`), a click below the last block, and a blank file or the deletion of the last block (`ensureEmptyDocTransient` after every render; the only block there, never removed).

Since v3.18.0 a transient can have a **depth** (`createTransient(after, { depth })`, `setTransientDepth`): made relative to a nested item or to a continuation paragraph, it carries `data-list-para="1"` and `data-indent` and commits as that item's continuation (`commitTransientAsListPara`, which re-serializes the list span). The callers that pass a depth: `insertTransientBelow` (＋, 在下方插入 and `insertBlockBelow('paragraph')`), `insertTransientAbove` (Alt+＋ and 在上方插入; a depth transient goes directly before the item), `openEdgeParagraph` (Enter at the start or end of a continuation), `insertSlashItem` (any "/" item picked in a continuation that has other text: the continuation commits and the depth transient goes below it; a non-text item then reaches `insertAtTransient`, which refuses it with the PR-8 notice), `replaceEmptiedBlockWithTransient` and `removeEmptiedParagraph` (the follow-up paragraph of an emptied continuation, where it was). The first four are creation gestures and ask `depthTransientRefused` first, so a list that cannot take the commit refuses up front with 「此清單含不支援的格式，無法調整結構」 and nothing is created. The two emptied-paragraph follow-ups do NOT ask it and never refuse: they make a depth transient only where `listParaSpanOf(listParaParentFrom(anchor, depth))` finds a span that can take the commit, and otherwise the pre-v3.18.0 depth-0 paragraph after the subtree (the removal has already been written; the user's next text is kept either way). A depth transient's "/" menu offers 文字 only, plus 項目符號列表 / 編號列表 / 待辦清單 when it was made from a nested item (＋ / 在下方插入 on it, or 在上方插入 with an item of its depth right above it; `depthTransientListAnchor`), and only the kinds `listContinuationOf` can write there (`depthTransientListKinds`, v3.18.1): those make a sibling item at that depth through `continueListAtTransient`, as before v3.18.0. Everything else still makes a depth-0 transient.

Walker rule: any new code that walks `.ed-block` must decide to skip or include a transient, and any reader of `data-block-id` must survive `null` (`Number(null) === 0` silently binds to block 0, which is how a failed split render could once overwrite line 1).

## Do NOT Stage

- `docs/superpowers/specs/`, `docs/superpowers/plans/` — local working state from brainstorming / writing-plans skills. Not for the repo (already in `.gitignore`? — if not, the rule still stands).
- `*.html` files generated by `md2doc foo.md` for testing — output, not source.
- `node_modules/`, `.cache/puppeteer/`, etc. (covered by `.gitignore`).
