# `lib/md2doc.js` region map

Split out of `CLAUDE.md` (its former Repo Layout section) on 2026-12-19, text unchanged. Read this file before touching the regions of `lib/md2doc.js` and their grep anchors.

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
