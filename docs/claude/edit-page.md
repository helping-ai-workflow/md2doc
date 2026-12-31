# Edit page features

Split out of `CLAUDE.md` (its former Repo Layout section) on 2026-12-19, text unchanged. Read this file before touching screenshot mode, outline and keys, TOC chevrons, in-place editing of formulas, footnotes, 文件資訊, quotes and lists, the edit-mode list renderer.

**Edit-page screenshot mode (v3.21.1; trigger moved in v3.21.3).** The reader's own
`#capture-mode-toggle` (📷 in the outline's `.toc-header-actions`, beside Expand / Collapse all; on a
phone inside the drawer the toolbar's ☰ opens) is drawn on the edit page too, marked
`data-edit-capture`: the reader runtime skips its own click listener for a button with that
attribute, and `lib/editor/page/capture-mode.js`'s delegated `isCaptureToggle(` click listener (its mousedown is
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
sections). `lib/editor/page/outline.js`'s `scheduleOutlineRefresh(` (debounced, after a render lands in `rerenderAll`)
hands it to the reader runtime's `window.__md2docRefreshToc`, which swaps `.toc > .toc-list` in place
and rebuilds `tocLinks` / `sections` / the rail (`buildTocRail(`); the reader page never calls it.
A document without a heading has the sidebar in the page, not shown (`body[data-toc-empty]`, which the refresh sets and clears), so a first heading
brings it (`outline:` in editor-click).
`wireOutlineJumps(` keeps a TOC press from taking the caret and scrolls the heading itself
(`.content [id] { scroll-margin-top: calc(var(--ed-toolbar-h) + 12px) }` in `editModeLayoutCss`).
Typed inline Markdown: `inline-md.js`'s pure `typedInlineMark(` decides, `wireInlineShortcuts(` (`lib/editor/page/typed-marks.js`)
swaps the characters between two burst snapshots and moves the next input out of the new mark
(`moveTypedOutOfMark(`). `![text](path)` becomes a picture the same way (`markElement(`: its own Markdown in `data-md2doc-img`, drawn by the
next render), and so does a paste that is one link or one picture, whole (`putWords(`, page/paste.js; `written as Markdown:` in
editor-click). Block keys: `blockKeysKeydown(` (Ctrl+Shift+↑/↓ through `performBlockDrop`,
Ctrl+D, Ctrl+Alt+0–4), each after the one before it (`typeAhead(`). Plain-text Markdown / TSV paste:
`paste-md.js`'s `plainTextAsMarkdown(`. Plain text with an empty line in it is several paragraphs:
`pasteParagraphs(` (page/paste.js) puts each in a block of its own through Enter's own commits (`splitBlockAtCaret(`,
`splitItem(`, a transient's one insertion, a quote's split inside its surface); `paste text:` in editor-click. Enter, Tab and
such a paste in a list beside an item that holds code, a table or a picture: `listRunSupportsStructuralEdit(…, { carriesOthers })`
asks list-md.js for `refusing` (names of what the replay of the other items' own lines does not cover), not `unsupported`.
- **An item's code is a block of its own** (`held` in `blockmap.js`, `data-held` on the page; a fence or indented code right below the
  item's text or after its children). The item's text is typed in place, and the code is edited in place like any other code block, with the
  item's column as its prefix (`heldBody(`). A list write never reads it off the page: `heldSource(` (list-md.js) takes its lines from the
  file and moves them with the item's column; one that cannot be moved (a line left of the column) refuses.
  Tab and Shift+Tab take an item's paragraphs along too (`withOwnText(`). A line that is code by its indent alone, right below
  text (three levels of tabs), cannot move: the edit is refused (`heldMoves(`). Behind a top-level marker marked does not count a
  tab (`baseOf(` in list-md.js): what is set in by one tab below stands past the item's text.
  Code right below the text goes where the item goes: Tab, ⠿ 刪除, 建立副本 (`withOwnCode(`, page/list-para-plan.js); code after a child stays, as the
  child does (it is then the item's above it), unless the child is in the selection too. A selection that holds code or a paragraph of an item is
  deleted, set in, copied, moved and converted like one of items (`listRunHolding(`); without its item it can only be deleted, and the rest says so.
  A ⠿ drop between an item and what it holds lands past it (`landingOf(` in block-units.js, `dropPlace(`). Nothing may stand at the depth of
  code whose fence is not closed (`openFence(`, `openCode(`; `open` in indent-clamp.js): Tab there says so. An empty item with an empty line above its child is written with U+200B (`childBelow`), or the child
  would move out a level. Deleting the selected code takes only the code (`removeOwnCode(`). An item that starts with code (`- ` + a fence) is still one
  raw block. Empty lines between two neighbours of the file are written as they stand (`gapBefore`), and a line of spaces after an item is no
  item's. `an item with code:` in editor-click, `held` rows in `test/blockmap.test.js` and `test/list-md.test.js`.
- **A list is written the way the file has it.** `sourceOf(` (list-md.js, through page/as-written.js) gives an item's own marker, the
  spaces or tabs before and behind it, its box, its column and its parent. An item nobody touched is its own lines; one typed in changes its
  text only (`asFiled`); one that is new is written like the sibling above it. Leads are counted anew only for an item whose depth, parent or
  marker width above it changed, and what it holds moves with it (`movedLine(`). marked's columns: a tab before a marker is 4, each tab right
  behind a top-level marker 3; `[ ]` beside a tab is text there and a box in a nested item (`task` on the record says which).
  `as written:` and `random written lists:` in editor-click.
- **No list is written anew over a line nobody owns.** What else an item holds after its child items (a quote, a table) is in no block's range
  (`pushListItemBlocks` in `blockmap.js`), so `everyLineOwned(` in `list-md.js` looks for such a line in the run's range, and the
  indented ones right below it, and `listRunSupportsStructuralEdit(` refuses; typing in an item then writes that item only.
  An emptied top-level item leaves such a list on its own line (`withoutItem(`, asked by `emptyItemAlone(` in `client.js`), and a new block below an item goes
  under all it holds (`lastLineUnder(`); `code after child items:` in editor-click.
- **A paste over a selection** (`pasteOverSelection(`, page/paste.js) takes its place: the words of a one-paragraph copy in the line, blocks between the text
  before and after it; in an item or a quote blocks still land below. `paste over a selection:` in editor-click.
- **Formatted words from elsewhere** go in at the caret, with their format (`lineHtml(`, paste-md.js; `pasteWords(`, page/paste.js). Of several
  paragraphs the first goes on from the text before the caret and the last goes on in the text behind it (`pasteParas(`, the plain-text split). Blocks
  that begin or end with a paragraph join the same way in a paragraph or a heading (`blocksHtml(`, `pasteBetween(…, ends)`). Blocks with neither, and
  mixed blocks in an item or a quote, land below. A heading of another tab takes the place of an emptied heading or item. `paste html at the caret:`.
- **A list pasted** is written `- a`, `1. a`, all an item holds at its text (`addListItemRule(`, paste-md.js). Put in a list, it stands at the depth of
  the item above it, with that item's marker, spaces and counting (`writtenBelow(`, list-md.js; `pastedBelow(`, page/as-written.js); the numbers
  of the items below are left as they are. `paste a list in a list:`.
- **A cut leaves one space** and no mark around nothing (`takeOut(`, page/cell-clipboard.js), and what is put back joins the equal mark or link it was
  cut from (`joinAlike(`). `cut and pasted back:`.
- **A line cut or copied on the page** (`copyLine(`, page/cell-clipboard.js: part of one paragraph, item, heading or quote paragraph that
  holds more than words, or a whole heading) is kept as its nodes, so the paste puts back every spelling, at the caret. `pasteWords(` takes it, and
  any copy of one paragraph where the text was emptied. A whole heading stays a block, except into an emptied heading or item. A cell takes
  words with marks from anywhere (`cellHtml(` in paste-md.js), each block a line. `cut and pasted back:`, `paste html in a cell:` in editor-click.
- **Names are not words to 尋找與取代**: `visibleText(src, kind, lines)` in `find-md.js` lexes a block with the definitions of the whole document, so `![x][r]`, `[x][r]`
  and `[^r]` keep `r`; the words of `[r]` are found and skipped.
  Only what marked takes for a definition is left out (`definitionLines(`): `[TODO]: fix it` in a paragraph is words.
- **Ctrl+Z after Enter in a list** puts the caret where Enter was pressed: `endOfChange(` (page/caret-land.js) reads a list's numbers as one sign and whole
  lines taken out as the end of the line above; `op.enterAt` says it for an Enter at an item's start. `undo caret:` in editor-click.
- **A write whose render failed after the user went to another block** is held as a pending structure (page/held-writes.js), several if the server stays away;
  the caret stays where the user went. With nothing else focused the block is focused again, as before. `failed-render:` in editor-click.
  Every reader of what is held (the retry, the draft) asks `pendingText(`: it spells the text as the lines it replaces, or says `refused` when something
  on the block has no Markdown any more, and then nothing is written and the page says so. A block that was only clicked holds nothing. Its `blocks` say
  where the blocks among several held ones are; one retry runs at a time (`structureRetry`). `held writes:` in editor-click; `test/tools/held-random.js`
  makes the same random edits with a server that draws nothing and with one that does and asks for the same file: run
  `node test/tools/held-random.js <first seed> <how many>` after any change here.
  **An open editor** (code, source box, diagram panel, formula, caption, a 文件資訊 field) is held too, still open: `holdOpenEditor(` makes it a part of the
  pending structure when another surface starts to be typed in or a retry starts, the part reads its `snapshot()`, and `pendingLanded(` ends it (`end()`) once
  written. A new kind of editor gives `snapshot` and `end`. `failed render:` in editor-click.
- **An action whose render failed leaves the caret where it was**: the gesture's code returns before it places a caret, and puts a list's attributes back
  (`listAsItStood(`, page/step-render.js). A list run held for a retry is every member's own run (`setPendingListRun(`): an item converted to another kind
  of list ends the run above it, and a retry that read one run deleted the items below from the file. Keys pressed while a move is out go through
  `typeAhead(`. `strike(` in held-random.js plays random actions that fail and types a word after each: the word is in the file behind the text the caret stood behind.
- **A structure made while another is held** (a paste of several paragraphs, a run of list items) is not sent: `holdStructure(` puts its part with the others,
  in one undo step. Two parts of one list run write it once, up to the last line either covers (`endNow(`). A paste goes where the page cannot split
  (text held already, an empty line): its words go in with `<br>`; whole blocks are not pasted, and the error card says so.
- **A caption is a paragraph beside its block** (`beside` in its editor, page/captions.js): held, it is written as a line above or below the block as that is
  by then, so a cell of the same table can be typed in meanwhile.
- **An editor of its own (code, a 文件資訊 field, a formula, a diagram) does not open over text that cannot be written yet**: `switchAwayFrom()` fails, and
  `caretBack()` (press-keep.js) gives the caret back to the text it left, so the keys go on there.
- `test/tools/held-cases.js` lists these, one case a line, with the file wanted: the checks `held cases:` (the draft, the file, Ctrl+Z, Ctrl+Y) and
  `typed ahead:` (press something, type at once, slow or no renders). A new thing that opens on a press gets a line in `AHEAD`.
- **Presses take turns** (press-keep.js): something else pressed while keys wait for the first field opens after it, and after its keys. A text pressed then is
  taken at its turn too (its place is an entry like the keys, and the press itself is stopped); the same thing pressed again is the same opening.
- **A field of the burst's own (a formula, a link's address) is left through `leaveBurst(`** (held-writes.js), or what is typed elsewhere in an outage is not held.
  A formula's change has a burst from its first key on (`burstForFormula(`): a save reads it with the field still open.
- **The draft holds an open editor where its block will be** once what is held is written (`withEditor(`, drafts.js), not where it is now.
- `wander(` in held-random.js presses any kind of place (文件資訊, captions, formulas, cells, pastes) and types a word at once, drawing at 0–500 ms or not at all
  (`ONLY=wander node test/tools/held-random.js <first seed> <how many>`). `mix(` does the same random steps without a pause and one at a time and
  wants one file (the hand that waits is what is right); `keep(` wants every word typed in the file once, in an outage too.
- **A heading is one line**: `onOneLine(` (convert-md.js) writes a meant break as `<br>` and any other line end as a space, for a commit, a conversion, the
  `# ` shortcut and a paste.
- **A caret offset behind a picture** is a fraction (`PICTURE`, page/caret-land.js): a picture has no letters, so each one between the last letter and the
  caret adds 1/1024. Whoever does arithmetic on an offset floors it. `picture caret:` in editor-click.
- **A subscript or a superscript pasted** is written `~x~` / `^x^`, or as the tag where that cannot be (`addScriptRule(`, paste-md.js). An empty
  `<sub></sub>` of the file carries `data-md2doc-mark="empty"`; one without it was left by a deletion and is dropped. `scripts:`, `line parts:` in editor-click.
- **A block a patch keeps** gets `data-list-start` / `data-run-start` from the new render (`syncListStarts(` in `patchmap.js`): list gestures write both on
  the page's own elements. `list starts:` in editor-click.
- **What a list edit may write beside other content** (`list-md.js`): an item under one that ends in an html block gets an empty line first
  (`openHtmlCol`); an empty numbered item right below a quote or a table gets U+200B; an empty to-do with a line of its own keeps
  that line over a child item (`childBelow`); five spaces after a marker are one, and code. An item that ends in a closing tag nothing
  in it opened has `closer` on its record (`endsInStrayCloser(` in `task-items.js`): the page does not show the tag, so typing writes the line
  back as it is and ⠿ 刪除 on that item is refused.
  `test/tools/list-random.js` makes random lists with content before and after child items, edits them, and asks after each edit that what
  was not touched is there byte for byte. `editor-click` runs 32 fixed seeds (`random list edits`); run others with
  `node test/tools/list-random.js <first seed> <how many>` after any change to how a list is written. `list-written.js` beside it is the other
  half (`… chromium written`): tabs, wide markers, every marker, code, paragraphs and open fences in items; ⠿ drags, moves by key and selections; and that
  the draft is what is saved and each edit is one undo step.
- **Lines a block ends with and the page does not show** (`unseen` on its record, `markUnseen(` in `blockmap.js`): a closing tag, link and
  footnote definitions in an item or a quote. Typing writes them back as they are (`unseenIn(` in `client.js`). A definition anywhere else in
  the block (`hidden`) means it is not typed in on the page. A key that would move such an item is refused.
- **Nothing typed is dropped** (`keepUnwritten(` in `client.js`): text that cannot be written stays on the page, open, with the notice; it
  never goes back to the old text. What the browser wraps typed words in is taken off first (`page/engine-marks.js`).
- **Whose clipboard** (`data-md2doc-key`): each load has a random key on all it copies. Markdown in the attributes of a copy without it
  is anybody's: pictures are written anew (`pictureAnew(`), blocks only when nothing in them could be HTML (`isTameMarkdown(`).
- **Cells on the clipboard** (`page/cell-clipboard.js`): copy and cut mark their HTML (`data-md2doc-cells`, `data-md2doc-cell`), and a
  paste into a cell rebuilds what a cell can hold from a list (`cleanInline(`), never the HTML as it came. One spreadsheet cell with a link or a
  mark goes in at the caret the same way (`loneInline(` in `paste-md.js`).
- **A picture in a line of text** (a paragraph with words, an item, a heading, a quote, a table cell) carries its source
  (`data-md2doc-img`, `withSource(` in `lib/md2doc.js`, edit mode), because the page shows an embedded copy of the file;
  `inline-md.js` writes it back. A paragraph that is one picture has none: it is a block to select (`pictureBlock`), and a line whose
  words were deleted becomes one at the next render, with a new empty line below it for the caret (`lineBelowPicture(`). A draw.io
  drawing in a line of text ends the `<p>`, so such a paragraph is not armed (`canWysiwygForBlock(`).
- **`~2~` and `^2^`** are drawn with `data-md2doc-mark` in edit mode, and an html `<sub>` / `<sup>` without it: each is written back as it was
  (`walkChildren(` in `inline-md.js`). Both engines keep the caret inside at an edge; `page/line-parts.js` moves what is typed there
  beside it. `line parts:` in editor-click.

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
The keys live in `lib/editor/page/quote-keys.js`, `quoteLiKeydown(` / `handleQuoteKeydown(` (the body itself in `quote-body.js`; DOM in the burst, like the paragraph keys): Enter / Tab / Shift+Tab /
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
| `lib/editor/block-catalog.js` | The block catalogue behind the editor's "/" menu (＋ and the toolbar's 在上方／在下方插入 open the same menu): the 26 items in five groups (基本 / 清單 / 區塊 / 提示框 / 圖表; 16 in four until v3.27.0), the menu filter (case-insensitive prefix match on each word of an item's label and keywords), the empty skeleton each item writes (`TABLE_SKELETON` is the one 3 × 2 table for every entry point), and the Markdown-shortcut matcher (`matchShortcut`, `shortcutLines`). Pure UMD, no DOM: `window.md2docBlockCatalog`, injected by `lib/editor/server.js` the same way as `convert-md.js`, interpolated raw into a `<script>` (so never a closing script tag in it); tested by `test/block-catalog.test.js` | `function filterSlashItems(` |
| `lib/editor/code-edit.js` | The pure core of the editor's in-place code editing, no DOM and no editor state: the language table (`CODE_LANGS`, equal to `lib/highlight.js`'s registered list; a unit row keeps them in step) with `langLabel` / `filterLangs` / `setFenceLang` for the language chip and menu; `parseFence` / `buildFence` for the fence around the body (the fence is lengthened past any backtick run in the body, char and info string kept); `newlineWithIndent` (Enter keeps the indent) and `indentLines` (Tab / Shift+Tab); and `TextHistory`, the edit's own Ctrl+Z stack. UMD: `window.md2docCodeEdit`, injected by `lib/editor/server.js` the same way as `block-catalog.js`, so never a closing script tag in it; tested by `test/code-edit.test.js` | `function buildFence(` |
| `lib/editor/dot-preview.js` + `lib/editor/dot-worker.js` | The Graphviz preview's worker thread: `dot-preview.js` keeps one `worker_threads` Worker alive (created on the first preview, `unref`'d while idle, recreated after a crash) and hands each source to `dot-worker.js`, which calls `renderDotSvg` off the main thread, so a large diagram's layout never blocks the editor server. An engine error comes back as an ordinary Error (the server answers 422); a dead worker is flagged `crashed` (the server answers 500). `/api/preview` is the only caller; tested by the `graphviz worker` row in `test/editor-server.test.js` | `function createDotPreview(` |
| `lib/editor/settings.js` | The edit page's remembered theme, kept server-side in `settings.json` under `MD2DOC_CONFIG_DIR` or `~/.md2doc` (the home folder, not the Windows portable folder, which the next zip replaces). The editor's port is random, so its origin and its localStorage change every session; `createEditorServer({ configDir })` writes the stored theme onto the served page's `<html>` (`withStoredTheme(` in `server.js`, which also swaps the localStorage boot script for `window.__md2docThemeStore='server'`), and `lib/theme/runtime.js` then posts a toggle to `POST /api/theme`. Only `lib/editor/cli.js` passes a `configDir`; a server built without one (every test that does not ask for it) keeps the old localStorage behaviour and answers `/api/theme` 404. The reader page is untouched | `function writeTheme(` |
| `lib/chromium.js` (v3.22.1) | How md2doc starts headless Chromium (PDF, the Mermaid and draw.io bakes): sandboxed unless root on Linux, `MD2DOC_NO_SANDBOX=1`, or a sandboxed launch failed on Linux (retried once without); and `noBrowserMessage(`, the CLI's one-line `[ERROR]` when no browser starts for a PDF | `function launchChromium(` |
| `lib/utf8.js` (v3.22.1) | `isUtf8Bytes(`: the editor refuses to open or save a file that is not UTF-8 (GET /edit 422, /api/save 422 `not-utf8`), the CLI render warns | `function isUtf8Bytes(` |
| `lib/wsl-path.js` (v3.22.0) | `isWslUncPath(` (a `\\wsl.localhost\…` / `\\wsl$\…` path, either slash, with or without `\\?\UNC\`) and `inputNotFoundMessage(` (bin's "input not found", plus the hint that Windows cannot follow a WSL symlink: measured lstat EISDIR / read ENOENT on WSL 1 and 2). `lib/editor/server.js`'s `writeDocument(` saves such a file IN PLACE (tmp copy first, then `r+` write + truncate through the file's own handle, tmp removed after), because the usual tmp + rename through the WSL file server gave a new inode with the default mode (640 → 644 measured) and Windows cannot chmod it back; elsewhere it keeps the rename and, off Windows, copies the old mode onto the tmp first. Since v3.22.1 it also resolves a symlink first (the link stays a link), writes a file with more than one hard link in place too, refuses a read-only file (`EREADONLY`, `/api/save` 403), and fsyncs the tmp and (POSIX) the folder. `/api/save`'s conflict guard is the mtime compare PLUS `baselineHashes` (SHA-256 of the bytes each baseline mtime was handed out with): same mtime, different bytes (`touch -r`) is a 409 | `function isWslUncPath(` |
| `lib/editor/find-md.js` (v3.27.0) | The pure core of the edit page's 尋找與取代 (Ctrl+F / Ctrl+H, the toolbar's 🔍): `visibleText(src, kind)` builds a block's text as a reader sees it from its Markdown source (markers, URLs, images, raw HTML tags and inline math left out) with a map from each visible character back to its source offset; `findAll` (case / whole-word options), `sourceRange` and `replaceMatches`, which writes a replacement only where the match maps to consecutive source characters (never across a marker, an escape or an entity). Code blocks and Mermaid / Graphviz / WaveDrom / math sources are searched and replaced too (`kindOf`); a rule and a raw HTML block are not. The client (`computeFindMatches(` in `lib/editor/page/find-bar.js`) marks the DOM with the CSS Custom Highlight API when a block's DOM text gives the same matches, and marks the whole block otherwise; a replacement is one `commitRangeEdit` (one undo step). UMD: `window.md2docFindMd` (reads `window.marked`, so it is injected after `MARKED_SRC`), never a closing script tag in it; tested by `test/find-md.test.js` | `function visibleText(` |
| `lib/editor/md-pane.js` (v3.42.0) | The source pane of the three views (頁面 / 並排預覽 / 純原始碼): the button's icons and titles (`modeButton(`), the smallest changed run of lines (`changedRun(`), the line colouring (`highlightLines(`, text identical to the line, colour only), the scroll map (`mapY(`) and the textarea itself (`create(`). Holds no document state. UMD: `window.md2docMdPane`; tested by `test/md-pane.test.js` | `const VIEW_MODES` |
| `lib/spec-syntax.js` (v3.28.0) | Front matter (a `---` block at byte 0 of simple `key: value` lines → one `frontMatter` token), footnotes (`footnoteDef` block token, `footnoteRef` inline token only when its id is defined) and callouts (a blockquote whose first line is `[!NOTE]` … gets `callout`), installed on marked's shared registry at require time like `lib/task-items.js`. Required by BOTH `lib/md2doc.js` and `lib/editor/blockmap.js`, so the two lex the same blocks; `blockmap.js`'s dropped-definition step skips a `[^id]:` line (it is a token, not a link definition). The byte-0 test is `Lexer.prototype.lex` recording the document it was given (`md2docDoc`). Footnote numbering is per render (`beginFootnotes` / `endFootnotes` around the synchronous parse, like `blockMathText`) | `function parseFrontMatter(` |
| `lib/section-copy.js` (v3.28.0) | 複製此節: puts a section on the clipboard as text/html (computed styles inlined, svg → PNG through a canvas, images as data URIs; an svg the canvas refuses, e.g. Mermaid's foreignObject labels, stays svg) and text/plain (Markdown) in ONE `ClipboardItem` created inside the click. UMD: inlined into the reader page after the runtime (`installReader()`, data in `#md2doc-section-source`) and injected into the edit page by `server.js` (`window.md2docSectionCopy`), so never a closing script tag in it | `function copySection(` |
| `lib/editor/renumber.js` (v3.28.0) | 重新編號標題's pure planner (`planRenumber`) and its two messages; `lib/editor/page/heading-tools.js`'s `renumberHeadingsViaMenu(` applies the plan as ONE `commitFencedRangeAndRender` op (one undo step). Tested by `test/renumber.test.js` | `function planRenumber(` |
| `lib/spec-template.js` (v3.28.0) | `md2doc --new`'s template text (the owner-approved content verbatim, date = local today) | `function specTemplate(` |
| `lib/editor/front-matter-edit.js` (v3.29.0) | 文件資訊 edited in place, the pure core: `fieldsOf(blockLines)` (each key with its line index in the block, nested values and comments kept out; the key / close patterns equal `spec-syntax.js`'s, a unit row compares them) and `fieldLine(key, value)` (one `key: value` line, double-quoted only where YAML would read it otherwise; every written value reads back through `parseFrontMatter`). UMD: `window.md2docFrontMatterEdit`, injected by `server.js` like `block-catalog.js`, never a closing script tag in it; tested by `test/front-matter-edit.test.js` | `function fieldsOf(` |
| `lib/editor/render-delta.js` (v3.30.0) | POST /api/render's delta against a render the page holds: `encode` / `decode` (prefix, suffix, middle of parts, blocks and TOC sections; `shiftBlockIds` for a kept suffix part), `decodesTo` (the server's proof before it sends one), `snapshot` (the page's untouchable copy of its base). UMD: `window.md2docRenderDelta`, injected by `server.js` right after patchmap.js, never a closing script tag in it; tested by `test/render-delta.test.js` | `function decodesTo(` |
| `lib/mermaid-bake.js` (v3.30.0) | Mermaid for the edit page, drawn by the server: `createMermaidMemo` (by SHA-256 of the source, LRU, `inflight`, `idle()`, `warm`), `bakeMermaidSources` (misses drawn in the background on one page per bake browser, light then dark, ids `md2doc-mermaid-<hash>-l` / `-d`), `BAKE_BODY_STYLE` (the reader's body font, compared with the page's by a unit row). Called by `bakeEditMermaidParts(` in `lib/md2doc.js` | `function bakeMermaidSources(` |
| `lib/node-version.js` (v3.31.0) | The Node.js floor (22.12.0, = `package.json` engines; a `cli.test.js` row compares them): `nodeTooOld(version)` and the zh-TW + English `nodeTooOldMessage(`, checked by `bin/md2doc.js` before anything else loads | `function nodeTooOld(` |
| `lib/editor/update-notice.js` (v3.33.0) | The Windows zip's 「有新版本」, the pure core (approved preview KkuZwMgiDxKuceVPsEWrh4, option A + B-lite): `CHECK_URL` (the ONE request: GET of GitHub's latest release, sent by the edit page with `credentials: 'omit'`, `referrerPolicy: 'no-referrer'`, no version), `shouldCheck` (once a day, not while off or backing off), `readRelease` (tag + the `md2doc-win-x64-vX.Y.Z.zip` asset, github.com only), `afterResponse` / `afterFailure` (silent; 403 / 429 back off by `Retry-After` / `X-RateLimit-Reset`, a week at most), `offerOf` (newer, not `skip`ped, not snoozed by ×), `cleanPatch` (what `POST /api/update` keeps). State: settings.json's `update` object (`readUpdate` / `writeUpdate` in settings.js), read by the launcher too (`windows/launcher/src/update.rs`, no network; its field names are a contract). On only when `lib/editor/cli.js`'s `portableUpdateCheck(` sees `MD2DOC_PORTABLE` (set by `launch.rs`) and neither `MD2DOC_NO_UPDATE_CHECK=1` nor a `no-update-check` file beside md2doc.exe; then the server injects this UMD (`window.md2docUpdateNotice`) and `ED.update`. client.js draws `.ed-update` before `.page-layout` (in flow; in `CAPTURE_HIDE_EDITOR`) and the 檢查更新 switch at the shortcut sheet's foot (`buildUpdateSwitch(`). Tests: `test/update-notice.test.js`, `v3330 update` rows in editor-click (GitHub faked by `page.route`, set up in the runner's `opts.before`), `update::tests` in the launcher | `function offerOf(` |
| `lib/editor/update-install.js` (v3.36.0) | The edit server's side of the in-place update: `installMode(` (`'install'` / `'off'` for `no-auto-install` / `MD2DOC_NO_AUTO_INSTALL=1` / no md2doc.exe / `'unwritable'`), `createInstaller(` (`start` spawns `md2doc.exe --update-download`, `status` reads `_update\progress.json` and turns a dead updater into an error, `cancel` writes `_update\cancel`, `clear`, `apply` spawns `md2doc.exe --update-apply -- <files>`), and the session notes `<configDir>/sessions/<pid>.json` (`otherSessions(`: the other documents open from the same folder, so 儲存並更新 names them). Routes `POST /api/update/{start,status,cancel,clear,apply}` in `server.js` (404 without a root, 409 when install is off); `apply` answers then ends the server (`shutdownOnce(server, 'update')`). Test seam `updateHooks` ({ spawn, alive }). Tested by `test/update-notice.test.js` and the `v3360 update` rows in editor-click | `function createInstaller(` |

**Figure and table captions (v3.40.0, approved preview PVSduY6rkHMvQekLpPLLFb v4).** One pure planner, `lib/captions.js`
(`planCaptions(` over marked's top-level tokens; unit rows in `test/captions.test.js`), decides for the reader, the PDF and the
edit page alike which paragraphs ARE captions (a 「表 N：」 / `Table N:` one right above a table → `p.md-caption.md-caption-above`;
a 「圖 N：」 / `Figure N:` one right below an image-only paragraph or a Mermaid / Graphviz / WaveDrom fence →
`md-caption-below`; drawn as the image caption, 13px muted; print keeps each on its figure's or table's page) and which
figures / tables still NEED one (no title or alt; no caption paragraph; no `accTitle` / graph `label` / `head.text`). N counts
every figure (or table) in document order. `markCaptionTokens(` in `lib/md2doc.js` applies the plan; the edit-mode loop writes
`data-cap="fig|tab"` `data-cap-n` on a block that needs one. `drawCaptionSlots(` in `lib/editor/page/captions.js` (after every `rerenderAll` and at
open) puts a `.ed-cap-slot` as the block's LAST child (never the first: `blockContentEl(` is the first element child) whose
prefix and words are CSS (`data-prefix`, `data-ph`), so find, copy and the serializers read no text there; a table's sits in the
`padding-top` its block keeps. A press (`wireCaptionSlots(`, window capture, ahead of every document listener; the press's own
mouseup / click are owned wherever WebKit lands them) starts an `activeEditor` session (`startCaptionEdit(`, like 文件資訊's
field); Enter / switch-away writes ONE `commitFencedRangeAndRender` over the block's lines (`capValueOf(`: a
`表 N：…` paragraph above the table, a `圖 N：…` paragraph below the picture or after the fence). The toolbar's 「N 項圖表未附說明」 is `.ed-cap-status`, first in
`.ed-toolbar-status` (so `layoutToolbar` / `fitFileName` make room), and its list `.ed-cap-list`. Both `.ed-cap-slot` and
`.ed-cap-list` are in `CAPTURE_HIDE_EDITOR`. While one is typed in, its key hint (`::after`) floats below a figure's, above a
table's, and the block being edited keeps a 15px margin on that side. A figure's caption is centred, a table's starts at the
table's left edge, and the two back to back are 30px apart, captions and placeholders alike (v3.43.1, owner choice A). A
picture on a line of its own is centred (v3.43.2): `p.md-image` / `figure.md-figure` for the reader, `.ed-block[data-image]` (a grid whose
one column is the picture's width, the block itself page-wide so ⠿ stays in the margin) on the edit page. One inside a quote or a list stays at the left on both.
A divider's ⠿ is centred on its line, unrounded (`alignGutterTops()`).
Since v3.44.0 (owner choice 2A) a picture's new caption is a 「圖 N：」 paragraph below it, with its own ⠿, as a diagram's is; a title
caption is still drawn and edited by 圖說. On a picture with no title 圖說 goes to that paragraph (`captionPictureBelow()`; with alt text
the placeholder is drawn for the occasion, `data-cap-asked`). All grips draw `gripDotsHtml()` / `.ed-grip-dots` (owner choice 1A):
3px dots 5px apart on a 20x24 plate, the column grip's on its side. No dismissal, by owner decision. Rows: `v3400 caption` in editor-click (both
engines), the 14-figure page-break row in cli-pdf.

## The document as Markdown (v3.42.0)

One toolbar button (`view-mode`, Ctrl+Alt+M by `e.code`) cycles 頁面 → 並排預覽 → 純原始碼; `<html data-ed-view>` is `split` /
`src`, absent on the page (approved preview J8qhoTT26fwpTaUHhT2Uwg; a document always opens on the page). `setViewMode(` in
`client.js` switches; `lib/editor/md-pane.js` is the pane.

- **`lines` stays the one document.** Typing is committed 350 ms after a pause (at most 1.5 s after the first key, never
  during an IME composition) by `commitMdText(` → `commitSourceText(` (one op over the changed run, no block guard) →
  `safeRerenderAll`. `.content` is the live preview, `inert` while the pane is up. No second render path.
- **Everything else goes through hooks, not a second copy**: `resolveOpenSession()` flushes the pane, so Ctrl+S, export,
  undo and the update round see all that was typed; `documentIsDirty()` counts pending pane text (so a file changed
  elsewhere shows the conflict card, never a silent reload over it); `rerenderAll()` hands the pane `lines` before each
  request, and `sync(` skips a box that holds something not yet written. A failed render rolls `lines` back and leaves
  the text in the box, pending.
- **The coloured copy under the transparent textarea must wrap where it does**: same font, padding and `white-space`, colour
  only (`mdpane: the coloured copy breaks its lines…`). Line numbers are `data-n` attributes: a CSS counter restyled every
  line per key.
- **Find** (`computeFindMatches(`) searches the source over the pane: matches carry `blockEl: null`; a new reader of
  `findMatches` has to take that.
- **A reload the page does itself keeps the view** (`rememberViewForReload(`, sessionStorage, once);
  `restoreViewAfterReload()` runs last in the file, after every `const` it reaches.
- Over the pane the toolbar keeps only `MD_PANE_ALLOWED` (toolbar-model.js); the caption line and the update banner are
  hidden until the page is back.

## 「分頁」 on a drawing (v3.42.0)

Approved preview: EfZP87M4r3Y42XKexGWVqV (choice A). `lib/editor/page/sheet-toolbar.js`: `sheetsOf(` / `showSheetToolbarFor(` /
`openSheetMenu(` / `pickSheet(`; the element is `.ed-imgtb.ed-sheettb`, so every press rule of the image
toolbar covers it. `bakeDrawio(…, edit)` puts `data-ed-sheets` (base64 UTF-8 JSON `{ names, refs, at }`;
`at` -1 all pages, -2 a page the file has not) on the box in edit mode only. `refs` is what goes after `#`
(`pageRefsOf` in `lib/drawio.js`: the name, or the number for a repeated or missing name). Opened by the
mouse the menu takes no focus, so an open edit stays open until a page is picked; opened by Enter on the
selected drawing it does. Checks: `sheet menu:` in `test/editor-click.test.js`, `pageRefsOf` in
`test/vsdx.test.js`. Not covered: a drawing inside a list item, a quote, a table or a line of text.

## Blank rows (v3.43.0)

Owner decision, 2026-12-28 (「A，notion like」): a blank line the writer kept is stored as an extra blank line in the `.md`
and drawn on the edit page, in HTML and in the PDF.

- **What is a row** (`blankRowLines()`, `lib/editor/blockmap.js`): between two top-level blocks n blank lines are one separator
  and n − 1 rows; at the top of the file all n are rows; after the last block n − 1 (none after an unclosed fence). None inside
  lists, quotes or fences. A row is a `{ type: 'paragraph', blank: true }` block of one line. The renderer draws the same rows
  (`blankRowParts()` on the edit page, `withBlankRows()` for the reader and the PDF, which leave out those after the last block).
  The two must agree, or every block id below is off.
- **Separators** (pure half of `client.js`): a separator follows a block with text and none follows a row, so typing in a row
  adds one and removing a row takes none. `commitRangeEdit`, `commitRangeRemoval`, `commitBlockInsertion`, `commitRowInsertion`,
  `commitBlockToRows` and `planBlockMoveWithRows` each hold their part; `test/blank-rows.test.js` reads every commit back over
  all documents of up to five units.
- **Rows and lists**: between two items of one list the blank lines are the list's own spacing, so no row can stand there.
  Dropping one there is refused; when what stood between two lists of one kind leaves and only rows would remain, the rows go
  too and the lists join (`listsMetOverRows()`, the `seq` filter in `moveSpanAcrossLists()`). `listJoinOf()` and
  `widenRangeForListMerge()` look past rows to find the list a new item joins.
- **Writing one**: a transient the writer asked for (`keepRow`: Enter; since v3.43.2 also ＋, 在上方／下方插入 and 文字 in the "/"
  menu) is written by `resolveTransientBurst()` when it is left or saved, by an arrow key out of it, by a press below the last
  block, by Enter in it, by its own ⠿, and before a ⠿ or ＋ on another block acts (`leavesEnterRow()`). That write redraws the page, so a gesture
  that resolves the open session must find its block again (`refindBlock()`), as the code, formula and diagram editors do.
  One a press below the text or an inserted diagram made has no `keepRow` and goes when it is left empty.
- **Converting a selection** leaves its rows as rows; where the result is a list they go (`keepRows` in
  `convertBlockViaMenuBody()`). A row converted alone converts.
- A line holding a full-width or non-breaking space is a paragraph, not blank: `isBlankLine()` counts spaces and tabs only,
  and so must every test of a source line in `client.js`: `mdBlank()`, never `trim()`, which also takes U+00A0 and U+3000 and left
  such a line without its separator (v3.43.2). Spaces typed in an empty line are not a paragraph, though: `holdsNoText()` keeps it
  a row on commit, and `dropLineSpaces()` clears them before ＋ or a toolbar item acts.
- **Dragging** a line not written yet, or any block beside one: `performBlockDrop()` writes the line first (v3.43.2).
- Browser checks: `blank rows: …` in `test/editor-click.test.js`.

## Moving blocks (2026-12-29)

What one ⠿ action takes along and how far one step goes is decided by the pure `lib/editor/block-units.js`
(`test/block-units.test.js`); `lib/editor/page/block-move.js` reads the page into its records.

- **An html element with blank lines in it** (`<details>`, `<div align="center">`) is several blocks. `htmlPairs(` matches its
  tags across blocks; `resolveGutterOperands(…, { whole: true })` (move, drag, 刪除, 建立副本, MD 原始碼; Ctrl+X's text through
  `blockSelectionSource()`) grows the set to both ends and marks it `verbatim`: one range of lines, whatever is inside. A tag that
  never closes makes no pair. Only container tags opened in an html block count; items are read for closers too (`- two</details>`). A
  closing tag on the line right below a list is a block of its own: `closerBelowList(` in `lib/task-items.js` ends the list there, as
  CommonMark does (marked reads it into the last item), for the reader and the edit page alike. The blocks inside stay blocks of their own; 轉換成 and Tab do not grow the set.
- **A list item moves with everything under it**, children and second paragraphs, in every gesture (⠿ 上移 / 下移, Ctrl+Shift+↑ / ↓,
  drag, a selection). Until 2026-12-29 a drag inside the item's own list left them behind for the next item to adopt.
  ⠿ 刪除 still leaves them, re-anchored.
- **One step** passes a whole neighbour (`stepOf(`): an item with its subtree, an html element with its content. At the edge of what
  the block stands in (its parent item, the `<details>` around it) it leaves that. `null` is "nowhere to go", which is also what
  disables 上移 / 下移 in the menu.

## Finding a pressed block again (2026-12-29)

A gesture often commits something else first, and every render gives all blocks new ids. `lib/editor/page/find-block.js` finds the
block again by its **place**: the lines it was drawn from, followed through each op pushed on the undo stack since (`markOf(` /
`since(` / `followSpan(` in `lib/editor/lineops.js`). So one of two identical blocks is acted on at the first try, also when it was
pressed while a write was rendering. Failing that, by its **content**, when it is the only block of its type that has it. When an
edit wrote into the block's own lines and a twin exists, when an undo or redo was rendering at the press, or across a
reconciliation, neither holds. A block whose own held write the gesture's retry has just written is found by the line that write put it on
(`noteRetried(` / `blockElRetried(`), so the first ⠿ action after the server is back needs one press (`held writes: the server is back`).
Otherwise the gesture is refused with 「文件已更新，請重試這個操作」. Checks: `twins:` and `gutter-unique:`.

## 轉換成 a list, from a quote (2026-12-29)

`listItemsOf(` / `emitItems(` in `lib/editor/convert-md.js`: a quote or callout that holds items, headings or an inner quote becomes
several items, each at its depth; every other paragraph is an item of its own, one below an item's children goes last among them, and
code or a table is the content of an item. A quote of plain paragraphs stays one item, and so does one holding `$$` or html
(`holdsForeign(`), whose lines are not Markdown. Both list paths use it (`convertBlocksIntoList()`
and `convertSpanAcrossLists()`). A heading's text is escaped when it leaves its `#` line (`stripMarker(`'s `target`). Checks:
`convert items:` and `test/convert-md.test.js`.

## An edit keeps the author's spelling (`lib/editor/keep-md.js`)

The serializers write one spelling (`*em*`, `[address](address)`). `keepSpelling(source, text, defs)` puts back the source's
wherever the text then still reads the same (parsed by marked, HTML compared); an edit never reads the same, so it stays.
The number of lines never changes. Who asks: `asWritten()` in every commit of typed text (`resolveBurst()`,
`typedInBurst()`, `commitTypingThenStructure()`, `splitBlock()`), `listAsWritten()` in `serializeListEls()`, and
`reuseRow()` for an edited table cell. A source box (MD 原始碼) never does: what is typed there is the spelling.
- **What the comparison knows**: `$…$`, `$$` blocks, `[[…]]`, `~sub~` and `^sup^` are read by the page's own rules (copied from
  `lib/md2doc.js` and marked-katex-extension; the unit test fails when they differ) and compare as their source, so `\,` and `,`
  in a formula are two things and an edited formula is never put back. A citation or a formula is one token.
- **Comments** show nothing, so nothing compares them: a comment is one token, it is put back alone when the browser dropped it with the
  space beside it, never with that space, and never twice (`commentsKept()`, `listAsWritten()` for a split item).
- `linkApart()`: words typed right against a written-out link are a difference of their own.
- Over `MAX_CELLS` differences to compare, or past `MAX_READ`, nothing (more) is put back: the serializer's text is written.
- `lib/editor/page/typed-space.js`: a space the browser wrote as U+00A0 while typing (behind a mark, or the author's own in front
  of one) is a plain space again at the next character.
Tests: `test/keep-md.test.js`, `spelling kept:` in `editor-click.test.js`.

## The first press after typing (`lib/editor/page/press-keep.js`)

Leaving a text commits it, and the commit redraws the page: every block at the first commit after opening (or whenever the
patch path declines), the changed one later. A press on any control runs in that moment, so its element, or the block
with the caret, can be gone when the gesture goes on. Rules for a control that opens something or changes a block:

- **The control keeps the focus where it is**: `preventDefault()` on `mousedown` for every button drawn outside a text. Otherwise
  the press itself commits, the redraw lands before the button comes up, and the browser sends no click. A picture or a
  diagram is not a button (its press leaves the text on purpose): the release gives it the lost click.
- **`liveForPress(blockEl)`** instead of `switchAwayFrom()` + `if (!blockEl.isConnected) return`: it finds the block again, says so
  when it cannot, and leaves the text first, so that text's own `focusout` does not close the editor being opened.
- **A render does not take the caret** (`caretTake()` / `caretSettle()` around `rerenderAll()`): put back in the same text unless the caller
  placed it somewhere, an editor is open, blocks are selected or 截圖模式 is on. It never scrolls the page.
- **A gesture that ends in the text leaves a caret**: the new cell after a table insert, the nearest one after a delete, the caption
  after Enter, an empty line below an inserted picture.
- **`typeAhead(open)`** around what opens a field: what is typed, pressed and pasted before it is open goes into it, in order. There is one list of what
  waits (`flightState.held`, editor-modules.md): the press is an entry in it (`flightState.opens()`), what was typed before is replayed before `open()` goes on, what
  comes after when it is done, where it left the caret. So a second press takes its turn, a save is behind the keys before it, and nothing typed is dropped: if nothing
  opened, the keys go on in the text that was left. With nothing typed yet a press elsewhere ends it: ask `still()`
  after every wait, before `switchAwayFrom()` too, or it closes what the later press opened. Keys in the find bar or a dialog are never held.
- **A typed character goes behind the one before it** for two seconds after a redraw (`strayedFrom(` in flight.js), also when the caret was put back at
  the start of that text by something that is not the writer. Playwright's WebKit saved 「內文」 as 「文內」 in 4 of 110 runs; the cause was not found (not in Chromium,
  not in WebKitGTK 2.52 in 554 runs). A key other than a letter, a press or a changed text ends it. `keys typed as the redraw lands`, `a key goes behind` in editor-click.
- **`structureGesture(run, blockEl)`** (press-keep.js) around what deletes, copies, converts or moves a block (`blockEl` found again when its turn comes), and `trackToolbarEdit(` for the toolbar's:
  the same for the caret they put back. Typed before that, a key went into the text the drawing took away and was lost (⠿ 刪除 on a server that
  answers at once lost one). `held order:` (`test/tools/held-order.js`) has the mixed ones: arrows, Enter, Tab, Ctrl+B, Ctrl+Z, Escape, pastes, a save or a second press among the letters.
  The keys that leave a text or a field (↓, Tab, Enter in a paragraph or a caption, Backspace of a list item, a paste of blocks, Escape in code, a save of a field) go through `typeAhead(…, true)` for the same reason. Checks: `typed after:`
  A table's ＋ controls go through `structureGesture(` too; the grips' menus do not yet. A press on nothing while words are held keeps the focus and has no click: the browser would give the focus to a cell near it.
  A write that joins a block into another, or splits a list, says where the lines went (`joinedLineMap(`, `piecesLineMap(` in flight.js), or a held press lands one block off.
  (`DONE` in `test/tools/held-cases.js`; a new action on a block gets a line there), and `level` in `wander(`.

A new control gets a row in `FP_CONTROLS` (`test/editor-click.test.js`, 「first press after typing: …」): pressed on a page nothing
was typed in, after a first and after a later commit, with the button held 120 ms, and all three have to end the same.

**Where the caret goes when the page redraws what it stood in** (`lib/editor/page/caret-land.js`). After any gesture made with
the caret in the text, the caret is in the text and the next key is typed; one gesture is one undo step. `historyStep(`:
an undo or redo of the document lands at the end of what the op changed, found through the SOURCE (line, column) and the block's
visible text; a caret whose block was kept stays. `burstStep(`: the same inside one surface or table. `landAfterPaste(`: the
end of the last pasted line; below a picture or a divider a new empty line that belongs to the paste (`withGesture`). It lands
only while the caret is still the paste's to put: `pasteHold(` is taken when the paste is made, before the upload and the render,
and a press or a key that moved the focus ends it (`paste under way` in editor-click). A paste
of cells leaves nothing selected. A code edit opened by the gesture that made the block carries `born` (that gesture's op):
Ctrl+Z with nothing left in the code goes on to the document (`stepPastCodeEdit(`); one opened by a click never does. A new gesture
gets a row in `GESTURES` (editor-click, `caret after every gesture`). A press beside a picture or on a divider selects the
block. A file's byte order mark never reaches the page: `textOf(` / `bytesLike(` in server.js.
