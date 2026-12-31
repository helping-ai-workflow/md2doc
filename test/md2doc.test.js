#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-test-'));
const mdPath = path.join(tmpDir, 'heading-links.md');
const htmlPath = path.join(tmpDir, 'heading-links.html');

fs.writeFileSync(
  mdPath,
  [
    '# Top',
    '',
    '## Heading [ref](#top) and `code`',
    '',
    '### Deep Section',
    '',
    '#### Deeper Section',
    '',
    'Paragraph.',
    '',
  ].join('\n'),
  'utf8'
);

const run = spawnSync('node', ['lib/md2doc.js', mdPath, htmlPath], {
  cwd: path.resolve(__dirname, '..'),
  encoding: 'utf8',
});

if (run.status !== 0) {
  process.stderr.write(run.stdout || '');
  process.stderr.write(run.stderr || '');
  process.exit(run.status || 1);
}

const html = fs.readFileSync(htmlPath, 'utf8');

assert.match(html, /<nav class="toc"/, 'expected TOC markup');
assert.match(html, /<ul class="toc-list toc-list-level-1">/, 'expected nested TOC root list');
// v3.8.0 (design review item 7+8): this fixture's single H1 "Top" is the
// document title, so its sections are the TOC's top level and "Top" has no row.
assert.doesNotMatch(
  html.slice(html.indexOf('<nav class="toc"'), html.indexOf('</nav>')),
  /href="#top"/,
  'single-H1 title is not a TOC row'
);
assert.match(
  html,
  /<ul class="toc-list toc-list-level-1">\s*<li class="toc-item toc-level-1 toc-parent">\s*<div class="toc-row"><button type="button" class="toc-twisty" aria-expanded="false" aria-controls="toc-sub-heading-ref-and-code" aria-label="[^"]*" title="展開／收合"><svg[^>]*><path d="m9 18 6-6-6-6"\/><\/svg><\/button><a href="#heading-ref-and-code"/,
  'expected the first section to head the TOC, collapsed by default'
);
assert.match(
  html,
  /<div class="toc-row"><button type="button" class="toc-twisty"[^>]*>[\s\S]*?<\/button><a href="#heading-ref-and-code" title="Heading ref and code">Heading ref and code<\/a><\/div>\s*<details>\s*<summary hidden><\/summary>\s*<ul class="toc-list toc-list-level-2" id="toc-sub-heading-ref-and-code">/,
  'expected nested TOC section to be collapsible'
);
assert.match(html, /<a href="#deeper-section" title="Deeper Section">Deeper Section<\/a>/, 'expected deeper heading to appear in TOC');
assert.match(
  html,
  /<h2 id="heading-ref-and-code" class="heading-with-anchor[^"]*"[^>]*>Heading <a href="#top">ref<\/a> and <code>code<\/code><a class="heading-anchor" href="#heading-ref-and-code" aria-label="連到「Heading ref and code」">#<\/a><button class="sec-copy" type="button" data-sec="\d+" title="複製此節" aria-label="複製此節"><svg[^]*?<\/svg><\/button><\/h2>/,
  'expected inline heading markdown to render as HTML (v3.28.0: 複製此節 right after the #)'
);

// Task 1 — reader shell assertions
assert.match(html, /<section class="reader-tools"/, 'expected reader tools container');
assert.match(html, /<input[^>]+type="search"[^>]+id="doc-search-input"/, 'expected search input');
assert.match(html, /<button[^>]+id="doc-search-submit"/, 'expected search submit button');
assert.match(html, /<button[^>]+id="doc-search-clear"/, 'expected search clear button');
assert.match(html, /<button[^>]+id="toc-expand-all"/, 'expected expand-all button');
assert.match(html, /<button[^>]+id="toc-collapse-all"/, 'expected collapse-all button');
assert.match(html, /<section class="search-results" id="search-results"/, 'expected search results container');
assert.match(html, /<nav class="toc"[^>]*data-reader-toc/, 'expected TOC reader hook');

// Task 1 — serialized section data + bootstrap hooks
assert.match(html, /<script id="reader-section-data" type="application\/json">/, 'expected serialized section data');
assert.match(html, /const readerState = \{/, 'expected reader state bootstrap');
assert.match(html, /function performSearch\(/, 'expected search function bootstrap');
assert.match(html, /function syncActiveHeading\(/, 'expected scroll sync function bootstrap');

// Task 3 — TOC state CSS + handlers
assert.match(html, /\.toc a\.is-active \{/, 'expected active TOC CSS');
assert.match(html, /\.toc a\.is-match \{/, 'expected matched TOC CSS');
assert.match(html, /toc-expand-all/, 'expected TOC expand-all handler');
assert.match(html, /toc-collapse-all/, 'expected TOC collapse-all handler');

// Task 4 — search runtime
assert.match(html, /function renderSearchResults\(/, 'expected result renderer');
assert.match(html, /function selectResult\(/, 'expected result selector');
assert.match(html, /mark\.search-hit\.is-selected/, 'expected selected-hit CSS');

// Task 1 (layout) — B1: narrow overflow-wrap to prose only
assert.match(
  html,
  /\.content p,\s*\.content li,\s*\.content blockquote,\s*\.content h1,\s*\.content h2,\s*\.content h3,\s*\.content h4,\s*\.content h5,\s*\.content h6,\s*\.content dt,\s*\.content dd \{\s*overflow-wrap: anywhere;\s*word-break: break-word;\s*\}/,
  'expected prose-only overflow-wrap rule (incl. headings + dl)'
);
assert.doesNotMatch(
  html,
  /\.content \{[^}]*overflow-wrap: anywhere/,
  '.content should no longer carry overflow-wrap: anywhere'
);
assert.doesNotMatch(
  html,
  /\.content \{[^}]*word-break: break-word/,
  '.content should no longer carry word-break: break-word'
);
assert.match(
  html,
  /\.content \{\s*min-width: 0;\s*flex: 1 1 auto;\s*\}/,
  '.content base flex rule (min-width: 0; flex: 1 1 auto) still present'
);

// Task 2 (layout) — B2: atomic token nowrap inside table cells
assert.match(
  html,
  /\.content table th,\s*\.content table td \{\s*overflow-wrap: normal;\s*word-break: normal;\s*\}/,
  'expected td/th wrap reset'
);
assert.match(
  html,
  /\.content table th \{\s*white-space: nowrap;\s*\}/,
  'expected th nowrap'
);
assert.match(
  html,
  /\.content table td code,\s*\.content table th code \{\s*white-space: nowrap;\s*\}/,
  'expected td/th code nowrap'
);

// Task 2 (editor) — P0-b: splitter drag-line hugs TOC side, not centered
// Anchor with (?:^|\}) so a scoped `body[...] .sidebar-splitter {` override can
// never satisfy this guard while the unscoped base rule is missing.
assert.match(html, /(?:^|\})\s*\.sidebar-splitter\s*\{[^}]*justify-content:\s*flex-start/,
  'sidebar-splitter must justify-content: flex-start');
assert.match(html, /\.sidebar-splitter::before\s*\{[^}]*margin-left:\s*4px/,
  'sidebar-splitter::before must carry margin-left: 4px');

// Task 3 (layout) — B3 fixture: classify and emit colgroup + cell classes
const tableMdPath  = path.join(tmpDir, 'tables.md');
const tableHtmlPath = path.join(tmpDir, 'tables.html');
fs.writeFileSync(
  tableMdPath,
  [
    '# Tables',
    '',
    '| Signal | Dir | Width | Clock Domain | Description |',
    '|---|---|---|---|---|',
    '| `pmac_tx_tvalidchk` | In | 1 | `clk_tx` | TVALIDCHK：`pmac_tx_tvalid` parity，由上游 pMAC TX Core 產生，本模組驗證。 |',
    '| `pmac_tx_tready`    | Out | 1 | `clk_tx` | backpressure |',
    '',
  ].join('\n'),
  'utf8'
);

const runTables = spawnSync('node', ['lib/md2doc.js', tableMdPath, tableHtmlPath], {
  cwd: path.resolve(__dirname, '..'),
  encoding: 'utf8',
});
if (runTables.status !== 0) {
  process.stderr.write(runTables.stdout || '');
  process.stderr.write(runTables.stderr || '');
  process.exit(runTables.status || 1);
}
const tablesHtml = fs.readFileSync(tableHtmlPath, 'utf8');

assert.match(tablesHtml, /<colgroup>/, 'expected colgroup emitted');
// Signal column: all-`<code>`, short tokens, no whitespace → narrow
assert.match(
  tablesHtml,
  /<colgroup><col class="col-narrow"><col class="col-narrow"><col class="col-narrow"><col class="col-narrow"><col class="col-prose"><\/colgroup>/,
  'expected exact 4 narrow + 1 prose colgroup'
);
assert.match(tablesHtml, /<th class="cell-narrow">Signal<\/th>/, 'expected Signal header tagged narrow');
assert.match(tablesHtml, /<th class="cell-prose">Description<\/th>/, 'expected Description header tagged prose');
assert.match(tablesHtml, /<td class="cell-narrow"><code>pmac_tx_tvalidchk<\/code><\/td>/,
  'expected Signal data cell tagged narrow with intact code span');
assert.match(tablesHtml, /<td class="cell-prose">TVALIDCHK/, 'expected Description data cell tagged prose');

// Task 3 (layout) — B3 CSS support
assert.match(
  tablesHtml,
  /\.content table col\.col-narrow \{\s*width: 1%;\s*\}/,
  'expected col-narrow width:1% rule'
);
assert.match(
  tablesHtml,
  /\.content table col\.col-prose \{\s*width: auto;\s*\}/,
  'expected col-prose width:auto rule'
);
assert.match(
  tablesHtml,
  /\.content table th\.cell-narrow,\s*\.content table td\.cell-narrow \{\s*white-space: nowrap;\s*\}/,
  'expected cell-narrow nowrap rule'
);

// Task 4 (layout) — B4: sticky first column
assert.match(
  tablesHtml,
  /\.content table tbody td:first-child,\s*\.content table thead th:first-child \{\s*position: sticky;\s*left: 0;\s*z-index: 1;\s*background: var\(--md-bg\);\s*\}/,
  'expected sticky first-column rule'
);
// v3.8.0 (design review item 3): no grey header and no zebra rows. The sticky
// first column still paints opaque white so scrolled cells don't show through.
assert.match(
  tablesHtml,
  /\.content table thead th:first-child \{\s*background: var\(--md-bg\);\s*\}/,
  'expected sticky header first-column background override'
);
assert.doesNotMatch(tablesHtml, /\n\s*tr:nth-child\(even\) \{ background: #fafbfc; \}/, 'zebra striping removed');
assert.doesNotMatch(tablesHtml, /\.content table tbody tr:nth-child\(even\) td:first-child \{/, 'zebra sticky-column override removed');

// Task 5 (layout) — A1: TOC adaptive width (default via CSS var fallback so the
// drag-splitter can override it; see reader-panels.test.js for the drag runtime)
assert.match(
  html,
  /\.reader-sidebar \{[^}]*flex: 0 0 auto;[^}]*\}/,
  'expected sidebar flex 0 0 auto'
);
assert.match(
  html,
  /\.reader-sidebar \{[^}]*width: var\(--md2doc-sidebar-w, clamp\(220px, 22vw, 300px\)\);[^}]*\}/,
  'expected sidebar width var with clamp fallback'
);

// Task 6 (layout) — A2: TOC collapse toggle + persistence
assert.match(html, /<button[^>]+id="toc-collapse-toggle"[^>]*>/, 'expected collapse toggle button');
assert.match(html, /aria-label="收合目錄"/, 'expected accessible label');
// v3.19.0 (issue 92): the collapsed rail is 32px and its flex-basis stays
// auto (a 36px flex-basis could not be interpolated, so collapse snapped).
assert.match(
  html,
  /body\[data-toc-collapsed\] \.reader-sidebar,\s*\.reader-sidebar\[data-toc-anim="closing"\] \{\s*width: 32px;\s*min-width: 32px;\s*\}/,
  'expected collapsed sidebar CSS'
);
assert.doesNotMatch(html, /flex-basis: 36px/, 'collapsed state keeps flex-basis auto');
assert.match(
  html,
  /body\[data-toc-collapsed\] \.reader-tools,\s*body\[data-toc-collapsed\] \.search-results,\s*body\[data-toc-collapsed\] \.toc \> \.toc-list,\s*body\[data-toc-collapsed\] \.toc-breadcrumb,\s*body\[data-toc-collapsed\] \.toc-title,\s*body\[data-toc-collapsed\] \.toc-header-actions > :is\(#toc-expand-all, #toc-collapse-all, #capture-mode-toggle\) \{\s*display: none;\s*\}/,
  'expected collapsed inner-element hide rules'
);

// TOC no-wrap + sticky breadcrumb (2026-06-28)
// req-1: single-line items, no word-break wrap. Ellipsis was replaced by the
// shift+wheel horizontal peek (reader-panels.test.js) — full natural width.
assert.match(html, /\.toc a \{[^}]*white-space: nowrap;[^}]*\}/, 'expected .toc a white-space: nowrap');
assert.match(html, /\.toc a \{[^}]*width: max-content;[^}]*\}/, 'expected .toc a natural width for horizontal peek');
assert.doesNotMatch(html, /\.toc a \{[^}]*word-break: break-word/, '.toc a should no longer wrap via word-break');
// tooltip: full text on hover for clipped items
assert.match(html, /<a href="#deeper-section" title="Deeper Section">Deeper Section<\/a>/, 'expected title= on TOC link');
// req-3: sticky breadcrumb replaces the static Contents header
assert.match(html, /<div class="toc-breadcrumb" data-toc-breadcrumb/, 'expected breadcrumb container');
// v3.8.0 (design review item 7+8): the "Contents" title row is back; the
// breadcrumb stays in the DOM (hidden) and the TOC highlights the active path.
assert.match(html, /<span class="toc-title">目錄<\/span>/, 'Contents title row');
assert.match(html, /\.toc-breadcrumb \{/, 'expected breadcrumb CSS block');
assert.match(html, /\.toc-breadcrumb a \{/, 'expected breadcrumb anchor CSS');
// runtime population driven by scroll-sync
assert.match(html, /function renderBreadcrumb\(/, 'expected renderBreadcrumb function');
assert.match(html, /renderBreadcrumb\(sectionId\)/, 'expected renderBreadcrumb invoked from sync');
assert.match(html, /localStorage\.getItem\('md2doc\.toc\.collapsed'\)/, 'expected localStorage read');
assert.match(html, /localStorage\.setItem\('md2doc\.toc\.collapsed'/, 'expected localStorage write');
assert.match(html, /toggleAttribute\('data-toc-collapsed', collapsed\)/, 'expected toggle handler');

console.log('md2doc heading rendering test passed');

// v3.4.0 §1: marked's inline text/codespan tokens carry an already-escaped
// `text`, while heading token's own `text` is raw. flattenTokenText() must
// not hand the escaped form out — handing it out lets escapeHtml() double-
// escape it in the TOC label, and slugifyHeading() folds the entity NAMES
// (amp/lt/gt) into the anchor.
{
  const dblMd = path.join(tmpDir, 'double-escape.md');
  const dblHtml = path.join(tmpDir, 'double-escape.html');
  fs.writeFileSync(dblMd, [
    '# Alpha & Beta',
    '',
    'text',
    '',
    '## C < D > E',
    '',
    'more',
    '',
    // v3.8.0: a lone H1 is the title and has no TOC row; a second H1 keeps
    // "Alpha & Beta" as a row so its TOC label escaping is still exercised.
    '# Second',
    '',
    'tail',
    '',
  ].join('\n'), 'utf8');

  const drun2 = spawnSync('node', ['lib/md2doc.js', dblMd, dblHtml], {
    cwd: path.resolve(__dirname, '..'),
    encoding: 'utf8',
  });
  assert.strictEqual(drun2.status, 0, 'double-escape fixture renders');
  const dhtml2 = fs.readFileSync(dblHtml, 'utf8');

  assert.ok(dhtml2.includes('href="#alpha-beta"'),
    'slug 不得含實體名稱 amp。Got: ' +
    (dhtml2.match(/href="#[^"]*"/g) || []).join(', '));
  assert.ok(dhtml2.includes('href="#c-d-e"'),
    'slug 不得含實體名稱 lt / gt。Got: ' +
    (dhtml2.match(/href="#[^"]*"/g) || []).join(', '));

  assert.ok(!dhtml2.includes('&amp;amp;'),
    'TOC 標籤不得雙重跳脫（&amp;amp; 會顯示成 &amp;）');
  assert.ok(!dhtml2.includes('&amp;lt;'),
    'TOC 標籤不得雙重跳脫（&amp;lt; 會顯示成 &lt;）');

  // TOC 連結本身仍必須是單層跳脫的合法 HTML
  assert.ok(dhtml2.includes('title="Alpha &amp; Beta"'),
    'TOC 的 title 應為單層跳脫。Got: ' +
    (dhtml2.match(/title="[^"]*"/g) || []).join(', '));

  console.log('md2doc heading double-escape test passed');
}

// v3.4.0 Task 1 fix round 1: HTML 註解不得滲進 slug。
// flattenTokenText() 改成回傳未跳脫文字之後，任何「靠角括號形狀猜標籤」的
// 判別都要面對 <!-- --> / <!DOCTYPE> / <? ?> 這些不以字母開頭的形狀。
{
  const commentMd = path.join(tmpDir, 'html-comment-heading.md');
  const commentHtml = path.join(tmpDir, 'html-comment-heading.html');
  fs.writeFileSync(commentMd, [
    '## Section <!-- note --> Title',
    '',
    'text',
    '',
  ].join('\n'), 'utf8');

  const crun = spawnSync('node', ['lib/md2doc.js', commentMd, commentHtml], {
    cwd: path.resolve(__dirname, '..'),
    encoding: 'utf8',
  });
  assert.strictEqual(crun.status, 0, 'html-comment-heading fixture renders');
  const chtml = fs.readFileSync(commentHtml, 'utf8');

  assert.ok(chtml.includes('href="#section-title"'),
    'HTML 註解不得滲進 slug。Got: ' +
    (chtml.match(/href="#[^"]*"/g) || []).join(', '));

  console.log('md2doc heading html-comment slug test passed');
}

// --- Mermaid block: escaped source + CDN v11 ---
{
    const mermaidMd = path.join(tmpDir, 'mermaid.md');
    const mermaidHtml = path.join(tmpDir, 'mermaid.html');
    fs.writeFileSync(mermaidMd, [
        '# Diagram',
        '',
        '```mermaid',
        'flowchart TD',
        '    A["make IP=&lt;IP&gt; run"] --> B["x<br/>y"]',
        '```',
        '',
    ].join('\n'), 'utf8');

    const mrun = spawnSync('node', ['lib/md2doc.js', mermaidMd, mermaidHtml], {
        cwd: path.resolve(__dirname, '..'),
        encoding: 'utf8',
    });
    assert.strictEqual(mrun.status, 0, 'mermaid fixture renders');
    const mhtml = fs.readFileSync(mermaidHtml, 'utf8');

    // v3.21 (open-time diagram drawing): the reader draws mermaid at render
    // time, so the host holds the svg and the source travels in
    // data-md2doc-src. The source must still be escaped exactly once more:
    // the author's `&lt;IP&gt;` reaches mermaid as written (so the label reads
    // <IP>), and a raw `<br/>` stays text instead of becoming an element.
    assert.match(mhtml, /<div class="mermaid" data-processed="true" data-md2doc-baked="" data-md2doc-src="[^"]*&amp;lt;IP&amp;gt;[^"]*&lt;br\/&gt;[^"]*">/,
        'baked host keeps the escaped source');
    assert.match(mhtml, /<div class="mermaid"[^>]*><svg[\s\S]*?&lt;IP&gt;[\s\S]*?<\/svg><\/div><template data-md2doc-mermaid-dark=""><svg[^>]*data-md2doc-live=""/,
        'light svg in the host (label drawn as <IP>), dark svg in the template after it');
    assert.doesNotMatch(mhtml, /cdn\.jsdelivr\.net/, 'mermaid bundled — no CDN fallback');
    assert.doesNotMatch(mhtml, /data-md2doc-diagram-engine/, 'a baked page embeds no diagram engine');

    // No Chromium: the page draws mermaid on open, as before v3.21, and says so once.
    const fallbackHtml = path.join(tmpDir, 'mermaid-fallback.html');
    const frun = spawnSync('node', ['lib/md2doc.js', mermaidMd, fallbackHtml], {
        cwd: path.resolve(__dirname, '..'),
        encoding: 'utf8',
        env: Object.assign({}, process.env, { PUPPETEER_EXECUTABLE_PATH: path.join(tmpDir, 'no-such-chrome') }),
    });
    assert.strictEqual(frun.status, 0, 'mermaid fixture renders without Chromium: ' + frun.stderr);
    assert.match(frun.stderr, /\[WARN\] mermaid not pre-rendered/, 'the fallback is reported');
    const fhtml = fs.readFileSync(fallbackHtml, 'utf8');
    assert.match(fhtml, /<div class="mermaid">[\s\S]*?&amp;lt;IP&amp;gt;[\s\S]*?<\/div>/,
        'entity-written labels survive HTML parsing');
    assert.match(fhtml, /<div class="mermaid">[\s\S]*?&lt;br\/&gt;[\s\S]*?<\/div>/,
        'raw <br/> in mermaid source is escaped, not element-ified');
    assert.match(fhtml, /if \(typeof mermaid !== 'undefined'\)/, 'local mermaid init guard present (fallback embeds the engine)');
}

console.log('md2doc mermaid escaping test passed');

// ── text-only doc must NOT embed the mermaid/wavedrom runtimes ──
const plainMd = path.join(tmpDir, 'plain.md');
const plainHtml = path.join(tmpDir, 'plain.html');
fs.writeFileSync(plainMd, ['# Plain', '', 'Just text, no diagrams.', ''].join('\n'), 'utf8');
const prun = spawnSync('node', ['lib/md2doc.js', plainMd, plainHtml], {
  cwd: path.resolve(__dirname, '..'), encoding: 'utf8',
});
assert.strictEqual(prun.status, 0, 'plain fixture renders');
const phtml = fs.readFileSync(plainHtml, 'utf8');
assert.doesNotMatch(phtml, /if \(typeof mermaid !== 'undefined'\)/, 'no mermaid runtime embedded in a diagram-free doc');
assert.doesNotMatch(phtml, /WaveDrom\.ProcessAll|WaveSkin/, 'no wavedrom runtime embedded in a diagram-free doc');
console.log('md2doc conditional-injection test passed');

// ── dot/graphviz renders in-process via WASM (no system 'dot' binary) ──
const dotMd = path.join(tmpDir, 'dot.md');
const dotHtml = path.join(tmpDir, 'dot.html');
fs.writeFileSync(dotMd, ['# Dot', '', '```dot', 'digraph { a -> b; }', '```', ''].join('\n'), 'utf8');

const drun = spawnSync(process.execPath, ['lib/md2doc.js', dotMd, dotHtml], {
  cwd: path.resolve(__dirname, '..'),
  encoding: 'utf8',
  // Strip any system 'dot' from PATH to prove we do NOT shell out to it.
  // Use process.execPath (absolute node binary path) so the spawn itself
  // succeeds even with PATH scrubbed to /nonexistent.
  env: { ...process.env, PATH: '/nonexistent' },
});
assert.strictEqual(drun.status, 0, 'dot fixture renders with no system dot on PATH');
const dhtml = fs.readFileSync(dotHtml, 'utf8');
assert.match(dhtml, /<div class="graphviz"><svg/, 'dot block rendered to inline SVG via WASM');
assert.doesNotMatch(dhtml, /data-graphviz-src=/, 'placeholder fully replaced by SVG');
assert.doesNotMatch(dhtml, /dot render failed/, 'no spawnSync ENOENT warning');
console.log('md2doc dot WASM test passed');

// ── KaTeX math: ```math fence + $$ display + $ inline, offline fonts ──
{
  const mathMd = path.join(tmpDir, 'math.md');
  const mathHtml = path.join(tmpDir, 'math.html');
  fs.writeFileSync(mathMd, [
    '# Math',
    '',
    '```math',
    'Q = RoPE(Q_{raw})',
    '```',
    '',
    'Display: $$a^2 + b^2 = c^2$$',
    '',
    'Inline value $x_i$ here.',
    '',
    'A bad one: $\\nosuchmacro{x}$ should not crash.',
    '',
  ].join('\n'), 'utf8');
  const mr = spawnSync('node', ['lib/md2doc.js', mathMd, mathHtml], { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' });
  assert.strictEqual(mr.status, 0, 'math fixture renders (bad expr w/ throwOnError:false does not crash)');
  const mh = fs.readFileSync(mathHtml, 'utf8');
  // fenced ```math → katex, not a raw code block
  assert.match(mh, /class="katex/, 'fenced math renders to katex');
  assert.doesNotMatch(mh, /<code class="language-math">Q = RoPE/, 'fenced math not left as raw code block');
  // $$ display wrapper
  assert.match(mh, /katex-display/, 'display $$ renders katex-display');
  // fence + display + inline → at least 3 katex spans
  assert.ok((mh.match(/class="katex/g) || []).length >= 3, 'fence + display + inline all rendered');
  // offline: CSS injected, fonts base64-embedded, no relative/CDN font refs
  assert.match(mh, /<style data-md2doc-math>/, 'katex style injected when math present');
  assert.match(mh, /url\(data:font\/woff2;base64,/, 'fonts base64-embedded');
  assert.doesNotMatch(mh, /url\(fonts\//, 'no relative font path remains (all inlined)');
  assert.doesNotMatch(mh, /cdn\.jsdelivr\.net\/npm\/katex/, 'no KaTeX CDN reference');
  console.log('md2doc katex math test passed');
}

// ── math-free doc must NOT inject katex CSS; currency/shell stays literal ──
{
  const nm = path.join(tmpDir, 'nomath.md');
  const nmHtml = path.join(tmpDir, 'nomath.html');
  fs.writeFileSync(nm, ['# No math', '', 'Just prose, costs $5 to $10 today and $PATH stays literal.', ''].join('\n'), 'utf8');
  const nr = spawnSync('node', ['lib/md2doc.js', nm, nmHtml], { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' });
  assert.strictEqual(nr.status, 0, 'math-free fixture renders');
  const nmh = fs.readFileSync(nmHtml, 'utf8');
  assert.doesNotMatch(nmh, /class="katex/, 'no katex in math-free doc (currency not mis-parsed)');
  assert.doesNotMatch(nmh, /data-md2doc-math/, 'no katex CSS injected in math-free doc');
  console.log('md2doc katex conditional-injection test passed');
}

// ── v3.18.3 K28: the editor writes typed `^` / `$` escaped; the reader shows them as text ──
{
  const em = path.join(tmpDir, 'escaped-ext.md');
  const emHtml = path.join(tmpDir, 'escaped-ext.html');
  fs.writeFileSync(em, ['# E', '', 'Typed x\\^2\\^ and \\$x^2\\$ and \\$\\$y\\$\\$ end.', ''].join('\n'), 'utf8');
  const er = spawnSync('node', ['lib/md2doc.js', em, emHtml], { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' });
  assert.strictEqual(er.status, 0, 'escaped-ext fixture renders');
  const eh = fs.readFileSync(emHtml, 'utf8');
  assert.match(eh, /Typed x\^2\^ and \$x\^2\$ and \$\$y\$\$ end\./, 'K28: escaped ^ / $ read as the text typed');
  assert.doesNotMatch(eh, /<sup>|class="katex/, 'K28: no superscript, no formula');
  console.log('md2doc escaped ^ / $ test passed');
}

// ── --bake-svg produces inert SVG with no diagram-engine runtime ──
// Capability-gated: needs a usable Chromium. Logs a visible skip if absent —
// this gates on environment capability, it does not silence a correctness failure.
// puppeteer 25+: executablePath() returns a Promise (awaited, so a missing
// browser config is a skip, not an unhandled rejection).
(async function bakeSvgTest() {
  let chromiumOk = true;
  try { await require('puppeteer').executablePath(); }
  catch (_) { chromiumOk = false; }
  if (!chromiumOk) { console.log('[SKIP] bake-svg test: Chromium unavailable in this environment'); return; }

  const bMd = path.join(tmpDir, 'bake.md');
  const bHtml = path.join(tmpDir, 'bake.html');
  fs.writeFileSync(bMd, ['# Bake', '', '```mermaid', 'graph TD; A-->B;', '```', ''].join('\n'), 'utf8');
  const br = spawnSync('node', ['lib/md2doc.js', bMd, bHtml, '--bake-svg'], {
    cwd: path.resolve(__dirname, '..'), encoding: 'utf8',
  });
  assert.strictEqual(br.status, 0, 'bake-svg render succeeds');
  const bh = fs.readFileSync(bHtml, 'utf8');
  assert.match(bh, /<svg/, 'baked output contains inline SVG');
  assert.doesNotMatch(bh, /data-md2doc-diagram-engine/, 'diagram-engine runtime scripts stripped from baked output');
  assert.doesNotMatch(bh, /<div class="mermaid">\s*graph TD/, 'unrendered mermaid placeholder replaced');
  console.log('md2doc bake-svg test passed');
})();

// ── Collapsing the TOC leaves a usable restore control (regression) ──
// Bug: clicking #toc-collapse-toggle shrank the sidebar to a 36px rail but the
// header's expand-all/collapse-all buttons pushed the restore toggle past the
// rail's right edge, where overflow:hidden clipped it — collapse with no way back.
// Capability-gated on Chromium (like the bake test); logs a visible [SKIP] if absent.
(async function tocCollapseRestoreTest() {
  let puppeteer;
  try { puppeteer = require('puppeteer'); await puppeteer.executablePath(); }
  catch (_) { console.log('[SKIP] toc-collapse restore test: Chromium unavailable'); return; }

  const tocMd = path.join(tmpDir, 'toc-collapse.md');
  const tocHtmlOut = path.join(tmpDir, 'toc-collapse.html');
  fs.writeFileSync(tocMd, ['# One', '', '## Two', '', '### Three', '', 'Body text.', ''].join('\n'), 'utf8');
  const tr = spawnSync('node', ['lib/md2doc.js', tocMd, tocHtmlOut], { cwd: path.resolve(__dirname, '..'), encoding: 'utf8' });
  assert.strictEqual(tr.status, 0, 'toc fixture renders');

  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const page = await browser.newPage();
    // Desktop width: the rail-collapse path (#toc-collapse-toggle), not the
    // mobile hamburger (which is the ≤1080px path).
    await page.setViewport({ width: 1280, height: 900 });
    await page.goto('file://' + path.resolve(tocHtmlOut), { waitUntil: 'load' });

    // v3.19.0: the collapse animates (about 250ms) before the state lands.
    await page.click('#toc-collapse-toggle');
    await new Promise((r) => setTimeout(r, 600));
    const collapsed = await page.evaluate(() => document.body.hasAttribute('data-toc-collapsed'));
    assert.strictEqual(collapsed, true, 'sidebar collapses on toggle click');

    // The restore toggle must stay fully inside the collapsed rail (not clipped
    // away by overflow:hidden), or the user can never click it back.
    const fits = await page.evaluate(() => {
      const tog = document.getElementById('toc-collapse-toggle');
      const bar = document.querySelector('.reader-sidebar');
      if (!tog || !bar) return false;
      const t = tog.getBoundingClientRect();
      const b = bar.getBoundingClientRect();
      const s = getComputedStyle(tog);
      const visible = s.display !== 'none' && s.visibility !== 'hidden' && t.width > 0 && t.height > 0;
      return visible && t.right <= b.right + 1 && t.left >= b.left - 1;
    });
    assert.strictEqual(fits, true, 'restore toggle stays within the collapsed rail (clickable, not clipped)');

    await page.click('#toc-collapse-toggle');
    await new Promise((r) => setTimeout(r, 600));
    const restored = await page.evaluate(() => !document.body.hasAttribute('data-toc-collapsed'));
    assert.strictEqual(restored, true, 'clicking the toggle restores the sidebar');
    console.log('md2doc toc-collapse restore test passed');
  } finally {
    await browser.close();
  }
})().catch((err) => { console.error((err && err.stack) || err); process.exit(1); });

// v3.10.0 Task 10: a task item drops its bullet and keeps its own text in a
// span, so a checked item's strike-through stops at its own words.
(async () => {
  const { renderMarkdown } = require('../lib/md2doc.js');
  const render = async (md) => (await renderMarkdown(md, path.join(tmpDir, 'tasks.md'), {})).bodyHtml;
  const html = await render('- [x] done\n  - [ ] child\n- [ ] open\n- plain\n');
  assert.ok(/<li class="task-item is-checked"><input[^>]*checked[^>]*>\s*<span class="task-text">done<\/span>\s*<ul>/.test(html), 'checked task wraps only its own text: ' + html);
  assert.ok(/<li class="task-item"><input[^>]*>\s*<span class="task-text">child<\/span><\/li>/.test(html), 'unchecked child');
  assert.ok(/<li>plain<\/li>/.test(html), 'plain items untouched');
  // v3.24.0: each checkbox is named by its item's own text (a screen reader
  // said "checkbox, not checked" with no word of what).
  assert.ok(/<input[^>]*checked[^>]*aria-label="done">/.test(html) && /<input[^>]*aria-label="child">/.test(html) &&
    /<input[^>]*aria-label="open">/.test(html), 'checkboxes are named by their text: ' + html);
  const named = await render('- [ ] see **the** `a<b` & [link](https://x.y) "q"\n');
  assert.ok(named.includes('aria-label="see the a&lt;b &amp; link &quot;q&quot;"'), 'the name is plain text: ' + named);
  const loose = await render('- [x] a\n\n- [ ] b\n');
  assert.ok(loose.includes('<span class="task-text">a</span></p>'), 'loose task item: ' + loose);
  // A block child ends the item's own text too (review finding: the span used
  // to run on into a nested blockquote and strike it).
  const bq = await render('- [x] a\n  > q\n');
  assert.ok(/<span class="task-text">a<\/span><blockquote>/.test(bq), 'span stops before a block child: ' + bq);
  // v3.15.0 B2 fix round 1 (R56): an item whose whole text is `[ ]` / `[x]` is
  // an empty to-do. marked trims the space after the box when the item is the
  // last of a nested list, so `- a\n  - [ ] ` lexes the child as a plain item
  // "[ ]"; the shared token normalizer reads it as a task, for the reader and
  // the editor's block map alike.
  const nested = await render('- a\n  - [ ] \n\nAfter.\n');
  assert.ok(/<li class="task-item"><input[^>]*>\s*<span class="task-text"><\/span><\/li>/.test(nested), 'nested-last empty to-do: ' + nested);
  assert.ok(nested.indexOf('[ ]') === -1, 'no literal box text: ' + nested);
  const checkedEmpty = await render('- a\n  - [X]\n');
  assert.ok(/<li class="task-item is-checked"><input[^>]*checked/.test(checkedEmpty), '[X] reads as checked: ' + checkedEmpty);
  const escaped = await render('- \\[ \\]\n');
  assert.ok(/<li>\[ \]<\/li>/.test(escaped), 'an escaped box stays text: ' + escaped);
  console.log('md2doc task-item rendering test passed');
})().catch((err) => { console.error((err && err.stack) || err); process.exit(1); });

// v3.12.0: fenced code gets a copy button — in the reader only. The button
// sits on a wrapper beside the <pre> (not inside it: <pre> scrolls sideways
// and would carry the button away), holds an icon and no text (search and
// select-all must not pick up a label), and is never emitted in edit mode,
// where it would land inside the editable surface.
(async () => {
  const { renderMarkdown } = require('../lib/md2doc.js');
  const fake = path.join(tmpDir, 'copy.md');
  const md = '```js\nconst a = 1;\n```\n\n```\nplain <b>\n```\n\n```x" onmouseover="y\nq\n```\n\n```math\nx^2\n```\n\n```mermaid\ngraph TD; A-->B\n```\n';
  const { html, bodyHtml } = await renderMarkdown(md, fake, {});
  const blocks = bodyHtml.match(/<div class="code-block"><pre><code class="language-[^"]*"[^>]*>[\s\S]*?<\/code><\/pre><button class="code-copy" type="button" aria-label="複製程式碼" title="複製程式碼"><svg[\s\S]*?<\/svg><\/button><\/div>/g) || [];
  assert.strictEqual(blocks.length, 3, 'js, unlabelled and odd-info-string fences each get a wrapper + button: ' + bodyHtml);
  assert.ok(blocks[1].includes('<code class="language-">plain &lt;b&gt;</code>'), 'unlabelled block text still escaped: ' + blocks[1]);
  assert.ok(blocks[2].includes('class="language-x&quot; onmouseover=&quot;y"'), 'info string still escaped inside the wrapper: ' + blocks[2]);
  assert.ok(!/<button class="code-copy"[^>]*>[^<]*[A-Za-z]/.test(bodyHtml), 'button carries no text node');
  // Five fences, three buttons: math (KaTeX) and mermaid are not code to copy.
  assert.strictEqual((bodyHtml.match(/class="code-copy"/g) || []).length, 3, 'exactly three buttons');
  // The print sheet hides the button: a PDF has nothing to click.
  const print = html.slice(html.indexOf('@media print {'));
  assert.ok(/\.code-copy\s*\{[^}]*display:\s*none/.test(print), 'print CSS hides .code-copy');
  // Edit mode: no wrapper, no button — the editor's DOM stays as it was.
  const edit = await renderMarkdown(md, fake, { editMode: true });
  assert.ok(!edit.html.includes('class="code-copy"') && !edit.html.includes('class="code-block"'), 'edit mode emits no copy button or wrapper');
  console.log('md2doc code copy button render test passed');
})().catch((err) => { console.error((err && err.stack) || err); process.exit(1); });

// v3.13.1 (R3, user decision B): a TOC whose top level is two or more H1
// chapters carries data-toc-chapters, so CSS can set the chapters apart. A
// single-H1 document is flattened (its H2s become the top level) and gets no
// marker; neither does a lone H1 or a document with no H1.
(async () => {
  const { renderMarkdown } = require('../lib/md2doc.js');
  const fake = path.join(tmpDir, 'chapters.md');
  const marked = async (md) => /<nav class="toc"[^>]*data-toc-chapters/.test((await renderMarkdown(md, fake, {})).html);
  assert.strictEqual(await marked('# A\n\npara\n\n## A.1\n\nx\n\n# B\n\ny\n'), true, 'two H1 chapters: marker present');
  assert.strictEqual(await marked('# Title\n\n## One\n\nx\n\n## Two\n\ny\n'), false, 'single H1 flattened: no marker');
  assert.strictEqual(await marked('# Only\n\npara\n'), false, 'lone H1: no marker');
  assert.strictEqual(await marked('## One\n\nx\n\n## Two\n\ny\n'), false, 'no H1: no marker');
  console.log('md2doc TOC chapter marker test passed');
})().catch((err) => { console.error((err && err.stack) || err); process.exit(1); });

// v3.13.1 (R7 甲): a Markdown-native inline <svg> is wrapped in .inline-svg so
// dark mode can give it a white plate. Decided at BLOCK level: marked lexes the
// one-line form as a paragraph of html/text tokens (the <text> content is a text
// token), so the rule reads the block's own trimmed source, not its token types.
// An svg inside prose is left alone, and so is edit mode (reader output only).
(async () => {
  const { renderMarkdown } = require('../lib/md2doc.js');
  const fake = path.join(tmpDir, 'inline-svg.md');
  const body = async (md, opts) => (await renderMarkdown(md, fake, opts || {})).bodyHtml;
  assert.match(await body('<svg width="20" height="10"><text>x</text></svg>\n'), /<p class="inline-svg"><svg/, 'one-line svg paragraph is wrapped');
  assert.match(await body('<svg width="20" height="10">\n<text>x</text>\n</svg>\n'), /<div class="inline-svg"><svg/, 'block html svg is wrapped');
  assert.doesNotMatch(await body('Text <svg width="5"><circle r="2"/></svg> after\n'), /inline-svg/, 'svg in prose is not wrapped');
  assert.doesNotMatch(await body('<svg width="5"></svg> and <svg width="6"></svg>\n'), /inline-svg/, 'prose between two svgs is not wrapped');
  // Fix round 1: an svg nested in an outer svg that a blank line split into
  // several blocks is not wrapped (a <div>/<p> there closes the outer svg early);
  // once the outer svg is closed, the next svg-only block is wrapped again.
  const nested = await body('<svg width="40" height="40">\n<rect width="5" height="5"/>\n\n<svg x="10" width="10" height="10">\n<circle r="3"/>\n</svg>\n\n</svg>\n\n' +
    '<svg width="20" height="10"><text>z</text></svg>\n');
  assert.ok(!/<div class="inline-svg"><svg x="10"/.test(nested) && !/<p class="inline-svg"><svg x="10"/.test(nested), 'nested svg is not wrapped: ' + nested);
  assert.match(nested, /<p class="inline-svg"><svg width="20"/, 'the svg after the closed outer one is wrapped: ' + nested);
  // Fix round 2: only real html counts as an open svg. A code span naming <svg>,
  // or an svg left unclosed inside a paragraph (its </p> ends the svg in the
  // browser too), must not cost every later svg its plate.
  const later = { codespan: 'Use the `<svg>` element.\n\n<svg width="20" height="10"><text>x</text></svg>\n',
    codespanBlock: 'Use the `<svg>` element.\n\n<svg width="20" height="10">\n<text>x</text>\n</svg>\n',
    unclosedTypo: '<svg width="5"><circle r="2"/>\n\npara\n\n<svg width="20" height="10"><text>x</text></svg>\n',
    looseListCode: '- write `<svg viewBox="0 0 1 1">`\n\n- b\n\n<svg width="20" height="10"><text>x</text></svg>\n',
    // Fix round 3: an html comment naming <svg> opens nothing.
    commentBlock: '<!-- <svg> -->\n\n<svg width="20" height="10">\n<text>x</text>\n</svg>\n' };
  for (const [k, md] of Object.entries(later)) assert.match(await body(md), /class="inline-svg"><svg width="20"/, k + ': the later svg keeps its plate');
  const gv = (await renderMarkdown('# G\n\n```dot\ndigraph { a -> b; }\n```\n', fake, {})).html;
  assert.match(gv, /<div class="graphviz"><svg/, 'guard: the graphviz svg is rendered');
  assert.doesNotMatch(gv, /class="inline-svg"/, 'a graphviz svg is not inside .inline-svg');
  // v3.17.4 E5: every Markdown-native inline svg is plated, whatever sits beside it.
  const E5S = '<svg width="20" height="10"><text>x</text></svg>';
  const e5tight = await body('- ' + E5S + '\n- x\n');
  assert.match(e5tight, /<li data-svg-plate="1">\s*<svg/, 'E5: tight item holding an svg is plated: ' + e5tight);
  assert.strictEqual((e5tight.match(/data-svg-plate/g) || []).length, 1, 'E5: only the item with the svg is plated');
  assert.match(await body('- a ' + E5S + '\n'), /<li data-svg-plate="1">/, 'E5: tight item with text beside the svg is plated');
  assert.match(await body('- a ' + E5S + '\n\n- b\n'), /<p data-svg-plate="1">a <svg/, 'E5: loose item paragraph with text is plated');
  assert.match(await body('Text ' + E5S + ' more.\n'), /<p data-svg-plate="1">Text <svg/, 'E5: paragraph with text is plated');
  for (const [mark, cls] of [[' ', 'task-item'], ['x', 'task-item is-checked']]) {
    const tk = await body('- [' + mark + '] x ' + E5S + '\n');
    assert.match(tk, new RegExp('<li class="' + cls + '" data-svg-plate="1"><input[^>]*> <span class="task-text">x <svg'), 'E5: task item [' + mark + '] keeps task-item + task-text and is plated: ' + tk);
  }
  assert.doesNotMatch(await body('- a\n  - b ' + E5S + '\n'), /<li data-svg-plate="1">\s*a/, 'E5: an outer item is not plated for a nested item svg');
  assert.doesNotMatch((await renderMarkdown('# G\n\n```dot\ndigraph { a -> b; }\n```\n', fake, {})).bodyHtml, /data-svg-plate/, 'E5: a graphviz diagram is not plated');
  assert.doesNotMatch(await body('Use the `<svg>` element.\n'), /data-svg-plate/, 'E5: a code span naming svg is not plated');
  const editBody = (md) => body(md, { editMode: true });
  assert.match(await editBody('<svg width="20" height="10">\n<text>x</text>\n</svg>\n'), /<div class="ed-block" data-block-id="\d+" data-block-type="[a-z]+" data-svg-plate="1">/, 'edit mode marks an svg-only block');
  assert.match(await editBody('<svg width="20" height="10"><text>x</text></svg>\n'), /data-svg-plate="1"/, 'edit mode marks a one-line svg paragraph');
  // v3.17.4 E5 (R14), migrated from 'svg in prose is not marked': the edit page marks it, like the reader.
  assert.match(await editBody('Text <svg width="5"><circle r="2"/></svg> after\n'), /<div class="ed-block" data-block-id="\d+" data-block-type="[a-z]+" data-svg-plate="1">/, 'svg beside text in a paragraph is marked');
  assert.doesNotMatch(await editBody('Use the `<svg>` element.\n'), /data-svg-plate/, 'a code span naming svg is not marked');
  assert.doesNotMatch(await editBody('<svg width="20" height="10">\n<text>x</text>\n</svg>\n'), /inline-svg/, 'still no inline-svg wrapper in edit mode');
  // v3.17.3 C10: an svg in a list item's own text is marked too (tight, loose, svg-only).
  assert.match(await editBody('- item <svg width="20" height="10"><text>x</text></svg>\n- two\n'), /data-block-type="li"[^>]*data-svg-plate="1"/, 'tight list item with an svg is marked');
  // v3.18.0 T1, migrated: the svg line after a loose item's first paragraph is
  // a continuation block now, so the plate is on that block (old: on the li).
  assert.match(await editBody('- a\n\n  <svg width="20" height="10"><text>x</text></svg>\n'), /data-block-type="paragraph" data-list-para="1"[^>]*data-svg-plate="1"/, 'an svg in a loose item\'s continuation paragraph is marked on the continuation block');
  assert.doesNotMatch(await editBody('- a\n\n  <svg width="20" height="10"><text>x</text></svg>\n'), /data-block-type="li"[^>]*data-svg-plate="1"/, 'the item above an svg continuation is not marked');
  assert.match(await editBody('- a <svg width="20" height="10"><text>x</text></svg>\n\n- b\n'), /data-block-type="li"[^>]*data-svg-plate="1"/, 'loose list item with an svg in its own text is marked');
  assert.doesNotMatch(await editBody('- item\n- two\n'), /data-svg-plate/, 'a list without an svg is not marked');
  assert.doesNotMatch(await body('<svg width="20" height="10"><text>x</text></svg>\n\n<svg width="20">\n<text>y</text>\n</svg>\n', { editMode: true }),
    /inline-svg/, 'edit mode emits no inline-svg wrapper');
  console.log('md2doc inline svg wrapper test passed');
})().catch((err) => { console.error((err && err.stack) || err); process.exit(1); });

// v3.13.1 (T9b): the search list's section index reads a section the way the
// reader's in-text marks do. Math is its TeX source (inline, display and a
// math fence); a fenced code block is indexed as written (no tag stripping:
// `a<b && c>d` is code, not a tag); a hard break and a literal <br> are a
// space; each block is indexed once (a blockquote's or a loose list item's
// paragraphs used to appear twice); an image's alt text and diagram sources
// are not text on the page and are not indexed.
(async () => {
  const { renderMarkdown } = require('../lib/md2doc.js');
  const fake = path.join(tmpDir, 'section-text.md');
  const index = async (md) => {
    const { html } = await renderMarkdown(md, fake, {});
    const m = html.match(/<script id="reader-section-data" type="application\/json">([\s\S]*?)<\/script>/);
    return JSON.parse(m[1]).map((s) => s.searchText);
  };
  const md = [
    '## S', '',
    'Inline $x^2 + y$ here.', '',
    '$$', 'E = mc^2', '$$', '',
    '```math', '\\alpha', '```', '',
    '```js', 'const reg_a = 1; // if (a<b && c>d)', '```', '',
    'hard one  ', 'hard two<br>raw', '',
    '> quoted `<b>` line', '',
    '- loose a', '', '- loose b', '',
    'mid', '',
    '- [x] done', '  - nested', '',
    '![alt text](x.png) after', '',
    '```mermaid', 'graph TD; Q-->R', '```', '',
  ].join('\n');
  assert.deepStrictEqual(await index(md), [
    'S Inline x^2 + y here. E = mc^2 \\alpha const reg_a = 1; // if (a<b && c>d) hard one hard two raw quoted <b> line loose a loose b mid done nested after',
  ]);
  // Fix round 1: a list item's text is indexed in reading order with its block
  // children (code, blockquote, table, nested list), and a loose item's
  // paragraphs after a nested list are indexed at all.
  const lists = [
    '## L', '',
    '- alpha item', '  ```', '  codeline inside', '  ```', '  after code tail', '',
    'x', '',
    '- i1 lead', '', '  > bq inside', '', '  after bq words', '',
    '- i2 lead', '', '  | a |', '  |---|', '  | c |', '', '  after table words', '',
    '- i3 lead', '', '  - sub', '', '  after sub words', '', '  more after sub', '',
  ].join('\n');
  assert.deepStrictEqual(await index(lists), [
    'L alpha item codeline inside after code tail x i1 lead bq inside after bq words i2 lead a c after table words i3 lead sub after sub words more after sub',
  ]);
  // Fix round 2: the edit page shows the same search box and reads the same
  // section index, so edit mode must index each list item once, in the edit
  // DOM's order. That order is the reader's, except that a nested list is
  // drawn after its parent item's whole block (a paragraph that follows the
  // nested list in the source is drawn before it).
  const both = async (md) => [(await index(md))[0], await (async () => {
    const { html } = await renderMarkdown(md, fake, { editMode: true });
    const m = html.match(/<script id="reader-section-data" type="application\/json">([\s\S]*?)<\/script>/);
    return JSON.parse(m[1])[0].searchText;
  })()];
  assert.deepStrictEqual(await both('## T\n\n- tight x\n- tight y\n  - sub\n'),
    ['T tight x tight y sub', 'T tight x tight y sub'], 'tight list with a nested item');
  assert.deepStrictEqual(await both('## T\n\n- loose one\n\n- loose two\n'),
    ['T loose one loose two', 'T loose one loose two'], 'loose list');
  assert.deepStrictEqual(await both('## T\n\n- [ ] task a\n- [x] **task** b\n\n1. ord\n   ```\n   code x\n   ```\n   after\n'),
    ['T task a task b ord code x after', 'T task a task b ord code x after'], 'task items and an item with a code block');
  // v3.18.0 T1, migrated (old edit order 'T lead tailpara sub'): the paragraph
  // after the nested list is a continuation block of its own, drawn in source
  // order, so the edit page indexes it in the reader's order.
  assert.deepStrictEqual(await both('## T\n\n- lead\n\n  - sub\n\n  tailpara\n'),
    ['T lead sub tailpara', 'T lead sub tailpara'], 'a paragraph after a nested list (a continuation block, in source order)');
  assert.deepStrictEqual(await both('## T\n\n- one\n\n  P\n\n  - two\n  - three\n- four\n'),
    ['T one P two three four', 'T one P two three four'], 'v3180: the B12 bytes are indexed once each, in source order');
  console.log('md2doc section index test passed');
})().catch((err) => { console.error((err && err.stack) || err); process.exit(1); });

// v3.16.0: the reader's TOC header carries the screenshot-mode button, between
// Collapse all and the sidebar toggle; since v3.21.3 the edit page has it there too.
(async () => {
  const { renderMarkdown } = require('../lib/md2doc.js');
  const fake = path.join(tmpDir, 'capture.md');
  const md = '# Doc\n\n## One\n\nx\n\n## Two\n\ny\n';
  const { html } = await renderMarkdown(md, fake, {});
  const order = ['toc-expand-all', 'toc-collapse-all', 'capture-mode-toggle', 'toc-collapse-toggle'].map((id) => html.indexOf('<button id="' + id + '"'));
  assert.ok(order.every((at) => at > 0), 'all four header buttons present: ' + order);
  assert.deepStrictEqual([...order].sort((a, b) => a - b), order, 'button order in the header: ' + order);
  assert.match(html, /<button id="capture-mode-toggle" type="button" aria-label="截圖模式" title="[^"]*Esc[^"]*"><svg/);
  // v3.21.3: the edit page has the same button in the same place, marked for
  // lib/editor/client.js (the reader runtime leaves its click alone there).
  const edit = await renderMarkdown(md, fake, { editMode: true });
  const editOrder = ['toc-expand-all', 'toc-collapse-all', 'capture-mode-toggle', 'toc-collapse-toggle'].map((id) => edit.html.indexOf('<button id="' + id + '"'));
  assert.ok(editOrder.every((at) => at > 0), 'edit mode: all four header buttons present: ' + editOrder);
  assert.deepStrictEqual([...editOrder].sort((a, b) => a - b), editOrder, 'edit mode: button order in the header: ' + editOrder);
  assert.match(edit.html, /<button id="capture-mode-toggle" type="button" data-edit-capture aria-label="截圖模式"/);
  assert.ok(!/<button id="capture-mode-toggle"[^>]*data-edit-capture/.test(html), 'the reader page keeps its own click handler');
  console.log('md2doc screenshot mode button render test passed');
})().catch((err) => { console.error((err && err.stack) || err); process.exit(1); });

// v3.17.0 T4 (D12): renderDotSvg is the one dot path for the bake and the
// editor preview: a bare svg laid out in Helvetica, and the engine's error
// otherwise.
(async () => {
  const { renderDotSvg } = require('../lib/md2doc.js');
  const svg = await renderDotSvg('digraph { a -> b }');
  assert.match(svg, /^<svg[\s\S]*Helvetica/, 'bare svg in Helvetica, got ' + svg.slice(0, 60));
  assert.ok(!/<\?xml|<!DOCTYPE|<!--/.test(svg), 'no xml declaration, doctype or comment');
  await assert.rejects(() => renderDotSvg('digraph {'), /syntax error/, 'the engine error is thrown');
  // The engine crashes on this one, but only a fresh engine does: one that drew
  // right-angle lines before (`square`) drew it with an arrow to nowhere.
  const crash = `digraph {
  rankdir=LR; splines=ortho; nodesep=0.8; ranksep=1.2;
  node [shape=box];
  core [label="shared event_counter\\nCOUNTERS=12\\nWORD_WIDTH=32"];
  store [label="value memory unit\\n12 words x 32-bit"];
  regs [label="register interface\\ncommand / status"];
  events -> core [xlabel="event_valid / event_data"];
  core -> store [xlabel="read / write request"];
  store -> core [xlabel="registered read data"];
  regs -> core [xlabel="control / command"];
  core -> regs [xlabel="read data / done"];
}`;
  const { Graphviz } = require('@hpcc-js/wasm-graphviz');
  const engine = await Graphviz.load();
  assert.throws(() => engine.dot(crash), /unreachable/, 'the engine is mended: drop the polyline drawing in layDot');
  Graphviz.unload();
  const { renderMarkdown } = require('../lib/md2doc.js');
  const square = 'digraph { splines=ortho; a -> b }';
  const before = await renderDotSvg(square);
  let told = 0;
  const drawn = await renderDotSvg(crash, () => told++);
  assert.strictEqual(told, 1);
  assert.strictEqual((drawn.match(/class="edge"/g) || []).length, 5);
  // Every arrow ends at the edge of a box: no line to nowhere.
  const nums = (str) => str.trim().split(/[ ,]+/).map(Number);
  const boxes = [...drawn.matchAll(/class="node"[\s\S]*?points="([^"]+)"/g)].map((m) => nums(m[1]))
    .map((n) => [Math.min(...n.filter((_, i) => !(i % 2))), Math.max(...n.filter((_, i) => !(i % 2))), Math.min(...n.filter((_, i) => i % 2)), Math.max(...n.filter((_, i) => i % 2))]);
  assert.strictEqual(boxes.length, 4);
  for (const m of drawn.matchAll(/class="edge"[\s\S]*?points="([^"]+)"/g)) {
    const n = nums(m[1]);
    const near = boxes.some((b) => n.some((x, i) => !(i % 2) && x > b[0] - 3 && x < b[1] + 3 && n[i + 1] > b[2] - 3 && n[i + 1] < b[3] + 3));
    assert.ok(near, 'an arrow ends at no box: ' + m[1]);
  }
  told = 0;
  const together = await Promise.all([square, crash, square, crash].map((s) => renderDotSvg(s, () => told++)));
  assert.deepStrictEqual([told, together], [2, [before, drawn, before, drawn]], 'laid out at once, each by a fresh engine');
  assert.strictEqual(await renderDotSvg(square), before, 'the diagrams after it are drawn as before');
  const report = [];
  await renderMarkdown('```dot\n' + crash + '\n```\n\n```dot\n' + square + '\n```', __filename, { noTheme: true, report: (r) => report.push(r) });
  assert.deepStrictEqual(report.map((r) => r.code), ['graphviz-lines']);
  console.log('md2doc renderDotSvg test passed');
})().catch((err) => { console.error((err && err.stack) || err); process.exit(1); });

// v3173 N2: the edit-mode block model gives the block after a link reference
// definition its own line, not the definition's (marked drops the definition
// without a token); the walk still renders one part per block.
(async () => {
  const { renderMarkdown } = require('../lib/md2doc.js');
  const fake = path.join(tmpDir, 'n2.md');
  for (const [md, want] of [
    ['A.\n\n[r]: http://u\n\nP.\n', [['paragraph', 1, 1], ['paragraph', 5, 5]]],
    ['- a\n\n[r]: http://u\n\nP.\n', [['li', 1, 1], ['paragraph', 5, 5]]],
  ]) {
    const r = await renderMarkdown(md, fake, { editMode: true });
    assert.deepStrictEqual(r.blocks.map((b) => [b.type, b.startLine, b.endLine]), want, 'v3173 N2: ' + JSON.stringify(md));
    assert.strictEqual(r.parts.length, want.length, 'v3173 N2: one part per block');
  }
  console.log('md2doc v3173 N2 block line test passed');
})().catch((err) => { console.error((err && err.stack) || err); process.exit(1); });

// v3.17.9 D8: `[[...]]` is a citation only where marked reads inline text.
// The old raw-text pre-pass rewrote it inside code spans, fenced code and
// HTML comments too, so the code showed `<a href=…>` as text and the editor
// wrote that HTML back into the file on the first edit of the block.
(async () => {
  const { renderMarkdown } = require('../lib/md2doc.js');
  const fake = path.join(tmpDir, 'd8.md');
  const body = async (md, o) => (await renderMarkdown(md, fake, o || {})).bodyHtml;
  // inside code: literal
  let h = await body('An `[[upstream-spec]]` anchor.\n');
  assert.ok(h.includes('<code>[[upstream-spec]]</code>'), 'D8 code span keeps [[...]] literal: ' + h);
  h = await body('```\nx = [[a]]\n```\n');
  assert.ok(/<code[^>]*>x = \[\[a\]\]<\/code>/.test(h), 'D8 fenced code keeps [[...]] literal: ' + h);
  h = await body('| a | b |\n|---|---|\n| `[[upstream-spec]]` x | [[ref]] |\n');
  assert.ok(h.includes('<code>[[upstream-spec]]</code> x'), 'D8 code span in a table cell: ' + h);
  assert.ok(h.includes('<a href="#ref">[ref]</a>'), 'D8 a real citation in a cell still links: ' + h);
  h = await body('Cl.2<!-- [[ieee, Cl.2]] --> end\n');
  assert.ok(h.includes('<!-- [[ieee, Cl.2]] -->'), 'D8 an HTML comment keeps its bytes: ' + h);
  h = await body('An escaped \\[[x]] stays text.\n');
  assert.ok(h.includes('An escaped [[x]] stays text.'), 'D8 \\[[x]] is literal text: ' + h);
  // real citations: the HTML of v3.17.8, byte for byte
  h = await body('A [[a & b]] z and [[real-ref, §3]].\n');
  assert.ok(h.includes('<p>A <a href="#a &amp; b">[a &amp; b]</a> z and <a href="#real-ref">[real-ref, §3]</a>.</p>'), 'D8 citation HTML unchanged: ' + h);
  // heading id and search text: the values v3.17.8 produced (measured on main ba94128)
  const r = await renderMarkdown('# T\n\n## See [[ref-1, §2]] here\n\nA [[a & b]] z.\n', fake, {});
  assert.ok(r.bodyHtml.includes('<h2 id="see-ref-1-2-here"'), 'D8 heading id unchanged: ' + r.bodyHtml);
  assert.ok(r.html.includes('"title":"See [ref-1, §2] here","searchText":"See [ref-1, §2] here A [a & b] z."'), 'D8 section index text unchanged');
  // v3.18.0 Q9 (user): a citation column is measured by its visible text,
  // `[body]`, as a link is. v3.17.9 kept the old pre-pass's anchor markup
  // here (narrow, prose) so a patch release did not re-lay-out tables; the
  // markup made every citation column read as prose, which only matters at
  // ≤1080px (the 15em prose floor). Same class as the plain-text column with
  // the same visible text.
  h = await body('| id | src |\n|---|---|\n| R-1 | [[upstream-spec §3.1#verify]] |\n| R-2 | [[upstream-spec §2.3]] |\n');
  assert.ok(h.includes('<colgroup><col class="col-narrow"><col></colgroup>'), 'Q9 citation column measured by its visible text: ' + h);
  const plain = await body('| id | src |\n|---|---|\n| R-1 | \\[upstream-spec §3.1#verify\\] |\n| R-2 | \\[upstream-spec §2.3\\] |\n');
  assert.strictEqual(/<colgroup>.*?<\/colgroup>/.exec(h)[0], /<colgroup>.*?<\/colgroup>/.exec(plain)[0], 'Q9 same classes as the same visible text');
  h = await body('| id | src |\n|---|---|\n| R-1 | [[ieee-802-3-2022, Cl.4.2.3.3]]、[[rfc-2819-mib, Cl.2]] |\n| R-2 | [[ieee-802-3-2022, Cl.30.3.1.1.25]] |\n| R-3 | [[rfc-2819-mib, Cl.2]] |\n');
  assert.ok(h.includes('<colgroup><col class="col-narrow"><col></colgroup>'), 'Q9 a column of short citations is not prose: ' + h);
  // a citation inside a link label or an image alt (final review #2): marked's
  // label allows one nested bracket level and `[[...]]` is two, so without
  // the link tokenizer's masking the whole link fell apart into text. The
  // link HTML is v3.17.8's (measured on main ba94128); the alt is the
  // citation's visible text (v3.17.8 put the anchor's markup there).
  h = await body('[see [[ref]]](#sec) and [see [[a, §2]] and [[b]]](#s "t")\n');
  assert.ok(h.includes('<p><a href="#sec">see <a href="#ref">[ref]</a></a> and <a href="#s" title="t">see <a href="#a">[a, §2]</a> and <a href="#b">[b]</a></a></p>'), 'D8 link label with citations: ' + h);
  h = await body('![see [[r]]](x.png)\n');
  assert.ok(h.includes('<img src="x.png" alt="see [r]">'), 'D8 image alt with a citation: ' + h);
  // an escaped `\[[` in a label is not a citation (re-review R1): not masked,
  // so marked reads the label as it always would (here: no link at all)
  h = await body('[a \\[[x]]](u)\n');
  assert.ok(h.includes('<p>[a [[x]]](u)</p>'), 'D8 escaped citation in a label stays literal: ' + h);
  h = await body('[a [[r]] \\[[s]]](u)\n');
  assert.ok(h.includes('<p>[a <a href="#r">[r]</a> [[s]]](u)</p>'), 'D8 only the unescaped one cites: ' + h);
  h = await body('![a \\[[r]]](i.png)\n');
  assert.ok(h.includes('<p>![a [[r]]](i.png)</p>'), 'D8 escaped citation in an alt: ' + h);
  h = await body('[[x]](u)\n');
  assert.ok(h.includes('<p><a href="#x">[x]</a>(u)</p>'), 'D8 a citation then (u) is not a link: ' + h);
  // re-review round 3 C4: a citation in the title or href of a link whose
  // label also cites is literal there, as it is when the label has none
  // (`[a](u "t [[y]]")` keeps `title="t [[y]]"`); the link used to fall apart.
  h = await body('[a [[x]] b](u "t [[y]]") and [c [[x]]]([[y]])\n');
  assert.ok(h.includes('<p><a href="u" title="t [[y]]">a <a href="#x">[x]</a> b</a> and <a href="%5B%5By%5D%5D">c <a href="#x">[x]</a></a></p>'), 'D8 citation in a cited link\'s title / href: ' + h);
  // re-review round 4: a backtick inside a nested bracket is a plain
  // character to marked's label (only the outer level reads code spans), so
  // the label scan must not skip a code span there either
  h = await body('[a [`] b `x` [[c]]](u)\n');
  assert.ok(h.includes('<p><a href="u">a [<code>] b </code>x` <a href="#c">[c]</a></a></p>'), 'D8 backtick in a nested bracket: ' + h);
  h = await body('[x [`] c](u "[[y]]`") z]](v)\n');
  assert.ok(!h.includes('\u0000'), 'D8 no mask byte leaks into the output: ' + JSON.stringify(h));
  // re-review round 3 C3: the link tokenizer masked the whole rest of the
  // paragraph at every `[`, and each unclosed `[[` scanned to the end of the
  // line: one 8000-character line of `[[a ` took 10 s (v3.17.8: 26 ms).
  {
    const t0 = Date.now();
    await body('[[a '.repeat(2000) + '](u)\n');
    await body('[a] '.repeat(8000) + '[[c]]\n');
    await body('see [[ref\n'.repeat(8000));
    const ms = Date.now() - t0;
    assert.ok(ms < 2000, 'D8 many [[ / [ in one paragraph stay fast: ' + ms + ' ms');
  }
  // edit mode: the block map still lines up
  const e = await renderMarkdown('x [[ref-1, §2]] `[[c]]`\n\ntail\n', fake, { editMode: true });
  assert.deepStrictEqual(e.blocks.map((b) => [b.startLine, b.endLine]), [[1, 1], [3, 3]], 'D8 edit-mode lines');
  assert.ok(e.parts[0].includes('<code>[[c]]</code>'), 'D8 edit-mode code literal: ' + e.parts[0]);
  console.log('md2doc v3179 D8 citation-in-code test passed');
})().catch((err) => { console.error((err && err.stack) || err); process.exit(1); });

// v3.18.0 T1 (v3180 continuation): an item's continuation paragraph is a block
// of its own in edit mode — data-block-type="paragraph" data-list-para="1"
// data-indent = the item's depth + 1 — drawn in source order between the child
// lists. The item's own block keeps only its first paragraph. The reader is
// untouched. data-list-loose ignores a continuation's own blank lines (PR-4).
(async () => {
  const { renderMarkdown } = require('../lib/md2doc.js');
  const fake = path.join(tmpDir, 'v3180-cont.md');
  const B12 = '- one\n\n  P\n\n  - two\n  - three\n- four\n';
  const A10 = '- parent\n  - c1\n\n  P\n\n  - c2\n- after\n';
  const openTags = (parts) => parts.map((p) => {
    const tag = p.match(/^<div class="ed-block"[^>]*>/)[0];
    const attr = (n) => { const m = tag.match(new RegExp(' ' + n + '="([^"]*)"')); return m ? m[1] : null; };
    const text = p.replace(/<[^>]+>/g, '').trim();
    return { type: attr('data-block-type'), para: attr('data-list-para'), indent: attr('data-indent'),
      loose: attr('data-list-loose'), start: attr('data-list-start'), run: attr('data-run-start'), text, part: p };
  });
  const edit = async (md) => {
    const r = await renderMarkdown(md, fake, { editMode: true });
    return { tags: openTags(r.parts), r };
  };
  // B12: block order, the continuation's attributes, and one's surface.
  {
    const { tags } = await edit(B12);
    assert.deepStrictEqual(tags.map((t) => [t.type, t.para, t.indent, t.text]), [
      ['li', null, '0', 'one'],
      ['paragraph', '1', '1', 'P'],
      ['li', null, '1', 'two'],
      ['li', null, '1', 'three'],
      ['li', null, '0', 'four'],
    ], 'v3180 continuation: B12 block order');
    assert.ok(tags[0].part.includes('<div class="ed-li-text"><p>one</p></div>'), 'v3180 continuation: one\'s surface is exactly <p>one</p>: ' + tags[0].part);
    assert.match(tags[1].part, /^<div class="ed-block" data-block-id="1" data-block-type="paragraph" data-list-para="1" data-indent="1" style="--ed-indent:1"><p>P<\/p>/,
      'v3180 continuation: the continuation block markup: ' + tags[1].part);
    assert.strictEqual(tags[2].start, '1', 'v3180 continuation: the child list below P starts a list');
    assert.strictEqual(tags[2].run, '1', 'v3180 continuation: the child list below P starts a run');
    assert.strictEqual(tags[4].run, null, 'v3180 continuation: four continues the outer run');
    // PR-4: the list's only blank lines are P's own, so the stamp is gone.
    assert.deepStrictEqual(tags.filter((t) => t.type === 'li').map((t) => t.loose), [null, null, null, null],
      'v3180 continuation: B12 carries no data-list-loose');
  }
  // A10: P after c1, before c2; c2 starts a new list.
  {
    const { tags } = await edit(A10);
    assert.deepStrictEqual(tags.map((t) => [t.type, t.para, t.indent, t.text]), [
      ['li', null, '0', 'parent'],
      ['li', null, '1', 'c1'],
      ['paragraph', '1', '1', 'P'],
      ['li', null, '1', 'c2'],
      ['li', null, '0', 'after'],
    ], 'v3180 continuation: A10 block order (P after c1, before c2)');
    assert.strictEqual(tags[3].start, '1', 'v3180 continuation: c2 starts a list');
    assert.strictEqual(tags[4].loose, null, 'v3180 continuation: A10 after carries no data-list-loose');
  }
  // Depth 2, an ordered parent, a two-line continuation, several continuations.
  {
    const d2 = (await edit('- parent\n  - c1\n\n    P\n\n    - c1a\n  - c2\n- after\n')).tags;
    assert.deepStrictEqual(d2.map((t) => [t.type, t.indent, t.text]), [
      ['li', '0', 'parent'], ['li', '1', 'c1'], ['paragraph', '2', 'P'], ['li', '2', 'c1a'], ['li', '1', 'c2'], ['li', '0', 'after'],
    ], 'v3180 continuation: depth 2');
    assert.strictEqual(d2[4].run, null, 'v3180 continuation: c2 continues the depth-1 run past the depth-2 continuation');
    const ol = (await edit('1. one\n\n   P\n\n   - two\n2. four\n')).tags;
    assert.deepStrictEqual(ol.map((t) => [t.type, t.indent, t.text]), [['li', '0', 'one'], ['paragraph', '1', 'P'], ['li', '1', 'two'], ['li', '0', 'four']],
      'v3180 continuation: ordered parent');
    const two = (await edit('- one\n\n  P line1\n  P line2\n\n  - two\n')).tags;
    assert.ok(two[1].part.includes('<p>P line1\nP line2</p>'), 'v3180 continuation: a two-line continuation is one <p>: ' + two[1].part);
    const many = (await edit('- a\n\n  P1\n\n  P2\n\n  - b\n\n  P3\n- c\n')).tags;
    assert.deepStrictEqual(many.map((t) => [t.type, t.text]), [['li', 'a'], ['paragraph', 'P1'], ['paragraph', 'P2'], ['li', 'b'], ['paragraph', 'P3'], ['li', 'c']],
      'v3180 continuation: several continuations in source order');
  }
  // An item's code is a block of its own; the allow-list still leaves an item with a quote whole.
  {
    const { tags } = await edit('- a\n\n  ```\n  x\n  ```\n\n  P\n');
    assert.deepStrictEqual(tags.map((t) => [t.type, t.indent]), [['li', '0'], ['paragraph', '1'], ['paragraph', '1']], 'an item with a fence: the code and P are blocks of its depth');
    assert.ok(tags[1].part.includes('data-held="1"') && tags[2].part.includes('<p>P</p>'), 'the code, then P');
    const quote = (await edit('- a\n\n  > x\n\n  P\n')).tags;
    assert.deepStrictEqual(quote.map((t) => t.type), ['li'], 'v3180 continuation: an item with a quote is not split');
    assert.ok(quote[0].part.includes('<p>P</p>'), 'v3180 continuation: its paragraph stays in the item');
  }
  // The reader is untouched: its body is byte-identical to e74eeae's (the
  // literals were captured from a git archive of e74eeae).
  const READER_BASE = [
    [B12, '<ul>\n<li><p>one</p>\n<p>P</p>\n<ul>\n<li>two</li>\n<li>three</li>\n</ul>\n</li>\n<li><p>four</p>\n</li>\n</ul>\n'],
    [A10, '<ul>\n<li><p>parent</p>\n<ul>\n<li>c1</li>\n</ul>\n<p>P</p>\n<ul>\n<li>c2</li>\n</ul>\n</li>\n<li><p>after</p>\n</li>\n</ul>\n'],
  ];
  for (const [md, want] of READER_BASE) {
    const { bodyHtml } = await renderMarkdown(md, fake, {});
    assert.strictEqual(bodyHtml, want, 'v3180 continuation: reader body byte-identical to e74eeae for ' + JSON.stringify(md));
  }
  // PR-4 as revised by R14 (T1 review I2): only the blank lines INSIDE an
  // item (before a continuation, and between it and more of the same item)
  // are ignored. The blank line between an item's last content (a
  // continuation included) and the next item is a separator and counts, as on
  // e74eeae and in the reader.
  for (const md of ['- a\n\n  P\n\n- b\n', '- a\n  - b\n\n  P\n\n- c\n', '- a\n\n  P\n\n- b\n\n  Q\n\n- c\n']) {
    const { tags } = await edit(md);
    const stamps = tags.filter((t) => t.type === 'li' && t.indent === '0').map((t) => t.loose);
    assert.ok(stamps.every((v) => v === '1'), 'v3180 continuation (R14): a blank line after a continuation, before the next item, keeps the stamp in ' +
      JSON.stringify(md) + ': ' + JSON.stringify(stamps));
  }
  // PR-4 stamp: a real blank line between items keeps it.
  {
    const { tags } = await edit('- x\n\n- a\n\n  P\n\n- c\n');
    assert.deepStrictEqual(tags.filter((t) => t.type === 'li').map((t) => [t.text, t.loose]), [['x', '1'], ['a', '1'], ['c', '1']],
      'v3180 continuation: a list with a blank line between x and a stays loose');
    const lead = (await edit('- a\n\n  - b\n\n  P\n- c\n')).tags;
    assert.deepStrictEqual(lead.filter((t) => t.indent === '0' && t.type === 'li').map((t) => t.loose), ['1', '1'],
      'v3180 continuation: a blank between a head and its child list (not a continuation\'s) keeps the stamp');
    // A list token with no planned item keeps marked's own answer.
    const plain = (await edit('- x\n\n- y\n')).tags;
    assert.deepStrictEqual(plain.map((t) => t.loose), ['1', '1'], 'v3180 continuation: an unplanned loose list keeps its stamp');
  }
  // v3.18.0 T3: list-md.js writes an empty item followed by its own
  // continuation as `- ` + U+200B (T2 ruling R15). The receiving half: the
  // head renders as `<p>U+200B</p>` (the item is loose), and the surface must
  // render EMPTY as for a tight item, or the next keystroke lands beside the
  // invisible character and writes it back out (measured in T3: Enter at the
  // end of `one` in B12, then X, wrote `- X` + U+200B).
  for (const md of ['- one\n- \u200b\n\n  P\n\n  - two\n', '1. \u200b\n\n   P\n', '- [ ] \u200b\n\n  P\n']) {
    const { tags } = await edit(md);
    const head = tags.find((t) => t.type === 'li' && t.text.indexOf('one') === -1);
    assert.ok(head && head.part.includes('<div class="ed-li-text"></div>'),
      'v3180 continuation (T3): an escaped empty head renders an empty surface in ' + JSON.stringify(md) + ': ' + (head && head.part));
    assert.ok(tags.some((t) => t.para === '1' && t.text === 'P'), 'v3180 continuation (T3): and its continuation is still a block of its own');
  }
  console.log('md2doc v3180 continuation edit-render test passed');
})().catch((err) => { console.error((err && err.stack) || err); process.exit(1); });

// v3.18.8 (marked 15): a code span holding an escaped backtick no longer
// throws off the delimiter pairing after it. On marked 14.1.4 this rendered
// `*<em>356** C (`lib/</em>.js…` (CLAUDE.md's v3.17.0 paragraph, reduced).
(async () => {
  const { renderMarkdown } = require('../lib/md2doc.js');
  const html = (await renderMarkdown('A `` \\` `` B **356** C (`lib/*.js`, `x`) D.\n', path.join(tmpDir, 'b3.md'), {})).bodyHtml;
  assert.ok(/<strong>356<\/strong> C \(<code>lib\/\*\.js<\/code>, <code>x<\/code>\) D\./.test(html), 'v3188 B3: ' + html);
  console.log('md2doc v3188 code-span pairing test passed');
})().catch((err) => { console.error((err && err.stack) || err); process.exit(1); });

// v3.28.0 (15 / 17A / 18): front matter, callouts, footnotes, 複製此節.
(async () => {
  const { renderMarkdown } = require('../lib/md2doc.js');
  const { buildBlockMap } = require('../lib/editor/blockmap.js');
  const { parseFrontMatter } = require('../lib/spec-syntax.js');
  const FM = '---\ntitle: "Hidden Title"\nversion: 0.3\nauthor: \'O\'\'Neil\'\nstatus: 草稿\ndate: 2026-12-16\nowner: <b>x</b>\ntags:\n  - a\n  - b\n---\n';
  const P = path.join(tmpDir, 'v324.md');

  // 15: the block becomes the <dl> right after the first H1, labels mapped,
  // other keys as written, file order, title not a row, nested shown raw.
  let r = await renderMarkdown(FM + '# Spec\n\n## 1. One\n\nText.\n', P, {});
  const dl = r.bodyHtml.match(/<\/h1>\n<dl class="doc-meta" data-front-matter>([\s\S]*?)<\/dl>/);
  assert.ok(dl, 'v324 fm: the grid follows the H1: ' + r.bodyHtml.slice(0, 400));
  assert.deepStrictEqual([...dl[1].matchAll(/<dt>([\s\S]*?)<\/dt><dd>([\s\S]*?)<\/dd>/g)].map((m) => [m[1], m[2]]),
    [['版本', '0.3'], ['作者', 'O\'Neil'], ['狀態', '草稿'], ['日期', '2026-12-16'], ['owner', '&lt;b&gt;x&lt;/b&gt;'],
      ['tags', '<span class="doc-meta-raw">  - a\n  - b</span>']]);
  assert.ok(!/<hr>/.test(r.bodyHtml) && !/version: 0\.3/.test(r.bodyHtml), 'v324 fm: no hr, no raw lines in the body');
  assert.ok(!/<title>Hidden Title/.test(r.html) && !/Hidden Title/.test(r.bodyHtml), 'v324 fm: title ignored when the document has an H1');
  const tocNav = (r.html.match(/<nav class="toc"[\s\S]*?<\/nav>/) || [''])[0];
  assert.ok(/1\. One/.test(tocNav), 'guard: the TOC was found');
  assert.ok(!/version|0\.3|Hidden|k: v/.test(tocNav), 'v324 fm: nothing of it in the TOC: ' + tocNav);
  // No H1: the grid leads the body and `title` names the page.
  r = await renderMarkdown(FM + '## 1. One\n', P, {});
  assert.ok(r.bodyHtml.startsWith('<dl class="doc-meta" data-front-matter>'), 'v324 fm: no H1 -> grid first');
  assert.match(r.html, /<title>Hidden Title<\/title>/, 'v324 fm: title names the page without an H1');
  // Not front matter: not at byte 0, or a line that is no key.
  assert.strictEqual(parseFrontMatter('\n' + FM), null);
  assert.strictEqual(parseFrontMatter('---\nJust a sentence\n---\n'), null);
  assert.strictEqual(parseFrontMatter('---\na: b\n'), null, 'unclosed');
  assert.strictEqual(parseFrontMatter('---\r\na: b\r\n---\r\nx').raw, '---\r\na: b\r\n---\r\n', 'CRLF raw kept');
  r = await renderMarkdown('# T\n\n---\nk: v\n---\n', P, {});
  assert.ok(!/data-front-matter/.test(r.bodyHtml), 'v324 fm: a --- block below the top is untouched');
  // Edit mode: ONE block of its own, caption above the reader's grid, lines 1..11.
  const ed = await renderMarkdown(FM + '# Spec\n', P, { editMode: true });
  assert.ok(ed.bodyHtml.startsWith('<div class="ed-block" data-block-id="0" data-block-type="frontMatter"><div class="ed-front-matter"><div class="ed-fm-caption">文件資訊</div><dl class="doc-meta" data-front-matter><dt>版本</dt>'),
    'v324 fm: edit block: ' + ed.bodyHtml.slice(0, 300));
  // The edit page's live outline (/api/render's `toc`, v3.24.0) has the
  // headings only: nothing of the front matter, not as an entry nor in search.
  const live = (await renderMarkdown(FM + '# Spec\n\n## 1. One\n', P, { editMode: true })).toc;
  assert.ok(/1\. One/.test(live.html), 'guard: the live TOC was built: ' + live.html);
  assert.ok(!/version|0\.3|Hidden|tags/.test(live.html + JSON.stringify(live.sections)),
    'v325 fm: the live TOC carries nothing of the front matter: ' + live.html + JSON.stringify(live.sections));
  const bm = buildBlockMap(FM + '# Spec\n').blocks;
  assert.deepStrictEqual(bm.map((b) => [b.type, b.startLine, b.endLine]), [['frontMatter', 1, 11], ['heading', 12, 12]]);
  console.log('md2doc v3.28.0 front matter test passed');

  // 17A callouts: five kinds, marker line gone, class + title row; a plain
  // quote and an unknown marker stay quotes.
  const kinds = [['NOTE', 'note', '備註'], ['TIP', 'tip', '提示'], ['IMPORTANT', 'important', '重要'], ['WARNING', 'warning', '警告'], ['caution', 'caution', '注意']];
  const cmd = kinds.map((k) => '> [!' + k[0] + ']\n> body ' + k[1] + '\n').join('\n') + '\n> plain\n\n> [!FOO]\n> x\n';
  r = await renderMarkdown(cmd, P, {});
  kinds.forEach((k) => {
    assert.match(r.bodyHtml, new RegExp('<blockquote class="callout co-' + k[1] + '"><div class="t"><svg[^>]*>[\\s\\S]*?</svg>' + k[2] + '</div>\\n<p>body ' + k[1] + '</p>\\n</blockquote>'),
      'v324 callout ' + k[1]);
  });
  assert.ok(!/\[!NOTE\]/.test(r.bodyHtml), 'v324 callout: marker removed');
  assert.match(r.bodyHtml, /<blockquote>\n<p>plain<\/p>/, 'v324 callout: a plain quote is a quote');
  assert.match(r.bodyHtml, /<blockquote>\n<p>\[!FOO\]/, 'v324 callout: an unknown marker is text');
  // Edit mode: still a blockquote block, drawn as the callout.
  const edc = await renderMarkdown('> [!WARNING]\n> careful\n', P, { editMode: true });
  assert.match(edc.bodyHtml, /data-block-type="blockquote"><blockquote class="callout co-warning">/, 'v324 callout: edit page draws it');
  console.log('md2doc v3.28.0 callout test passed');

  // 17A footnotes: numbered by FIRST reference (not definition order), a
  // repeat reuses its number, an undefined reference stays text, definitions
  // leave the flow and are listed at the end with a back link.
  const fmd = 'A[^z] b[^a] c[^z] d[^nope].\n\n[^a]: Alpha **bold**.\n[^z]: Zed\n    more zed\n[^unused]: never cited\n';
  r = await renderMarkdown(fmd, P, {});
  assert.match(r.bodyHtml, /<p>A<sup class="fn" id="fnref-1"><a href="#fn-1">\[1\]<\/a><\/sup> b<sup class="fn" id="fnref-2"><a href="#fn-2">\[2\]<\/a><\/sup> c<sup class="fn" id="fnref-1-2"><a href="#fn-1">\[1\]<\/a><\/sup> d\[\^nope\]\.<\/p>/,
    'v324 fn refs: ' + r.bodyHtml);
  assert.match(r.bodyHtml, /<section class="footnotes" data-footnotes><b>註腳<\/b><ol><li id="fn-1">Zed\nmore zed <a href="#fnref-1" class="fn-back" aria-label="回到引用處">↩<\/a><\/li><li id="fn-2">Alpha <strong>bold<\/strong>\. <a href="#fnref-2"/,
    'v324 fn section: ' + r.bodyHtml);
  assert.ok(!/never cited/.test(r.bodyHtml), 'v324 fn: an unreferenced definition is not listed');
  assert.ok(!/\[\^a\]:/.test(r.bodyHtml), 'v324 fn: definitions left the flow');
  // Edit mode: definitions stay where they are, numbered; references carry their id.
  const edf = await renderMarkdown(fmd, P, { editMode: true });
  assert.match(edf.bodyHtml, /<sup class="fn" id="fnref-1" data-md2doc-fn="z" contenteditable="false"><a href="#fn-1">\[1\]<\/a><\/sup>/);
  // v3.29.0 (2A): the text is its own span (the edit page's surface), the
  // number is chrome the caret never enters, the label rides on .fn-def.
  assert.match(edf.bodyHtml, /data-block-type="footnoteDef"><div class="fn-def" data-fn-label="a"><sup class="fn-def-n" contenteditable="false">\[2\]<\/sup> <span class="fn-def-t">Alpha <strong>bold<\/strong>\.<\/span><\/div>/);
  assert.match(edf.bodyHtml, /data-block-type="footnoteDef"><div class="fn-def" data-fn-label="unused"><sup class="fn-def-n" contenteditable="false">\[unused\]<\/sup> <span class="fn-def-t">never cited<\/span><\/div>/);
  assert.deepStrictEqual(buildBlockMap(fmd).blocks.map((b) => [b.type, b.startLine, b.endLine]),
    [['paragraph', 1, 1], ['footnoteDef', 3, 3], ['footnoteDef', 4, 5], ['footnoteDef', 6, 6]]);
  console.log('md2doc v3.28.0 footnote test passed');

  // v3.29.0 (3b): on the edit page an inline formula is one atomic chip that
  // carries its source; the reader draws it as before.
  {
    const mmd = '其中 $W_{bus}$ 為寬度， $$\\sum$$ 也是。\n';
    const ed = await renderMarkdown(mmd, P, { editMode: true });
    assert.match(ed.bodyHtml, /<span class="ed-math" data-md2doc-math="\$W_\{bus\}\$" contenteditable="false"><span class="katex">/, 'v3290 chip: ' + ed.bodyHtml.slice(0, 300));
    assert.match(ed.bodyHtml, /<span class="ed-math" data-md2doc-math="\$\$\\sum\$\$" contenteditable="false"><span class="katex-display">/, 'v3290 chip: inline $$');
    const rd = await renderMarkdown(mmd, P, {});
    assert.ok(!/ed-math|data-md2doc-math/.test(rd.bodyHtml), 'v3290 chip: never on the reader');
    assert.match(rd.bodyHtml, /其中 <span class="katex">/);
    console.log('md2doc v3.29.0 inline formula chip test passed');
  }
  // v3.29.0 (3C, owner decision): CJK characters and fullwidth punctuation are
  // neighbours of the `$` delimiters; currency and escaped dollars stay text.
  for (const [src, n] of [
    ['寬度$W$為', 1], ['$x$的值', 1], ['（$a$）', 1], ['$y$，接著', 1], ['用$a$與$b$相加', 2], ['為 $W$ 是', 1],
    ['$5 和 $6 元', 0], ['價格$5和$6元', 0], ['\\$5 與 \\$6', 0], ['cost $5 to $10', 0], ['a$x$b', 0],
  ]) {
    const got = ((await renderMarkdown(src + '\n', P, {})).bodyHtml.match(/class="katex"/g) || []).length;
    assert.strictEqual(got, n, 'v3290 3C: ' + src);
    const ed = ((await renderMarkdown(src + '\n', P, { editMode: true })).bodyHtml.match(/class="ed-math"/g) || []).length;
    assert.strictEqual(ed, n, 'v3290 3C edit page: ' + src);
  }
  console.log('md2doc v3.29.0 CJK-adjacent inline math test passed');

  // 18: 複製此節 on every top-level heading of the reader, with the section's
  // source carried in the page; never in edit mode's markup.
  r = await renderMarkdown('# T\n\n## 1. A\n\nx[^n]\n\n### 1.1 B\n\ny\n\n## 2. C\n\n[^n]: note\n', P, {});
  assert.strictEqual((r.html.match(/<button class="sec-copy" type="button" data-sec="\d+" title="複製此節" aria-label="複製此節">/g) || []).length, 4);
  const src = JSON.parse(r.html.match(/<script id="md2doc-section-source" type="application\/json">([^<]*)<\/script>/)[1]);
  const sec = (i) => src.text.slice(src.sections[i][0], src.sections[i][1]).replace(/\n+$/, '');
  assert.strictEqual(sec(1), '## 1. A\n\nx[^n]\n\n### 1.1 B\n\ny', 'v324 sec: an H2 runs to the next H2');
  assert.strictEqual(sec(2), '### 1.1 B\n\ny');
  assert.deepStrictEqual(src.sections[1][2], [0], 'v324 sec: the cited note outside the section is carried');
  const edh = await renderMarkdown('# T\n\n## A\n', P, { editMode: true });
  assert.ok(!/sec-copy/.test(edh.bodyHtml) && !/md2doc-section-source/.test(edh.html), 'v324 sec: edit markup has none');
  console.log('md2doc v3.28.0 copy-section render test passed');
})().catch((err) => { console.error((err && err.stack) || err); process.exit(1); });

// Chinese has no spaces: a long Chinese cell is prose, not a narrow identifier
// kept on one line; a short one stays narrow.
(async () => {
  const { renderMarkdown } = require('../lib/md2doc.js');
  const { bodyHtml } = await renderMarkdown('| A | B |\n|---|---|\n| 系統重置 | ' + '接收端準備好時拉高，'.repeat(12) + ' |\n', path.join(tmpDir, 'cjk.md'), {});
  assert.match(bodyHtml, /<td class="cell-narrow">系統重置<\/td><td class="cell-prose">接收端/);
  console.log('md2doc long Chinese cell test passed');
})().catch((err) => { console.error((err && err.stack) || err); process.exit(1); });
