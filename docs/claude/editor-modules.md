# The edit page's feature files (lib/editor/page/)

Read this file before adding code to the edit page or moving code out of `lib/editor/client.js`.

`client.js` was one function of 37,900 lines in which every feature could read and write every variable. It is being
split, one feature a file, by pure moves (owner decision, 2026-12-29). `client.js` may only shrink:
`CLIENT_MAX_LINES` in `test/editor-modules.test.js` is lowered by every batch and never raised. **New edit-page code goes
in a file of its own.**

| Kind | Where | What it may touch |
|---|---|---|
| Pure core | `lib/editor/*.js` (`lineops.js`, `inline-md.js`, `find-md.js`, …) | its arguments; loads in node, has its own test |
| The document | `lib/editor/doc-state.js` | owns the text, the block map, the undo steps and what is on disk; loads in node, has its own test (below) |
| The screen | `lib/editor/render-state.js` | owns what is drawn, which render requests are out and the redraw that is owed; loads in node, has its own test (below) |
| What is typed during a write | `lib/editor/flight-state.js` | owns the count of writes that are out and the keys held for them, with their places; loads in node, has its own test (below) |
| Feature file | `lib/editor/page/*.js` | the DOM, plus exactly what `create(page)` was handed |
| `client.js` | `lib/editor/client.js` | the rest: the shared variables, and the wiring that hands them out |

There is no bundler. `lib/editor/page/index.js` holds the list (`FILES`); `server.js` puts each file in its own nonced
`<script>` ahead of `client.js`. The npm package takes `lib/` whole and the Windows bundle copies `lib/` as npm packs it, so
neither needs a change for a new file.

## The shape of a feature file

- A UMD header (`root.md2docPage<Name> = factory()`), like the pure modules. Nothing runs at load: no DOM read, no listener.
- A comment that says what the feature is, then the checked parts: `State read:`, `State written:`, `Document:` (what it uses
  of `docState`, only when it does), `Render state:` and `Flight state:` (the same for `renderState` and `flightState`), `Gives:` (names of what `create()` returns), and the destructuring at the top of `create(page)`, which is the list of what it needs.
- `create(page)` runs once. Its body is the code as it stood in `client.js`, at the same indentation, so `git blame -C`
  and `git diff --color-moved` still follow it.
- Its own state is `let` inside `create()`. Nobody else sees it, unless `create()` returns an accessor for it.

## The document: `lib/editor/doc-state.js`

`docState` (created once at the top of `client.js`, handed to a feature file by name) is the only place that holds the
document. Everybody reads `docState.lines`, `.blocks`, `.mtimeMs` and `.stack`; nobody can set them. It is frozen, `.stack`
answers questions (`depth`, `isDirty()`, `top()`, `since(mark)`, …) and has no `push` or `undo`, and a change is a named action:

| Action | What it is |
|---|---|
| `commit(plan)` | one write. `plan(state)` is a commit function of the pure core (`commitRangeEdit`, …) and returns `{ lines, blocks, op }`; the answer comes back, the text is changed, the map waits for the render |
| `commitBoth(plan, …)` | the open typing and the change that cuts it off, as two steps |
| `moveBlocks(result)` / `putBlocksBack(result)` | the map moved with the write at once, for the paths that need it before the render |
| `rollback(result)` / `rollbackNewest(…)` | that write taken back, because its render failed; the map moved with it too |
| `undo()`, `redo()` / `undoFailed(…)`, `redoFailed(…)` | a step, and the step put back when its render failed |
| `discardNewest()` / `putBack(…)` | an untouched insert taken away with no redo left, and put back |
| `drawBlocks(map)` / `undrawBlocks(…)` | the map a render brought, and the one before it when it cannot be drawn |
| `checkpoint()`, `returnTo(…)`, `settleBlocks(…)` | the waveform window: where it opened, back to there, the map settled from its own arithmetic |
| `saved(…)` / `overwritesDisk(…)` | the disk holds the text of that receipt; the next save writes over a changed file |

The comment on each action in the file is the contract; this table is the way in.

- **A new kind of change is a new action**, with its section in `test/doc-state.test.js`, never a setter.
- **What stops a write from outside, and where.** In the shipped page: setting `docState.x` throws, and `.stack` has nothing to
  change it with. `docState.lines` and `.blocks` are the real arrays, not frozen, so writing in one is not stopped there. In
  the tests: `test/tools/frozen-client.js` freezes both arrays and every block record on each page the browser suites drive
  (the timing suites serve the plain file), so any spelling of such a write throws, if a scenario runs that line.
  `documentWrites(` in `test/editor-modules.test.js` reads the source and finds only the plain spellings
  (`docState.lines.push(`, a name given to the array), in lines no scenario runs too. A new test that drives the page takes
  `CLIENT_SRC` from `frozen-client.js`; the same test file checks that.
- **What a failure puts back moves with its step or not at all.** `rollback`, `undoFailed`, `redoFailed` and `putBack` act only while
  their own step is still the one to move; written or stepped over meanwhile, they change nothing. The Markdown pane writes while a
  Ctrl+Z's render is out, so a slow failure can come back last. `test/tools/render-random.js` plays such runs.
- `cutForTest(n)` is the one exception to "a change is an edit": it drops lines with no undo step, for
  `window.__edTestTruncateTo` only.
- **`lines` is a new array after every write and the same one otherwise.** Code compares it by identity (`as-written.js`'s
  cache, the waveform redo offer), so an action must not copy it for nothing, and nobody may write in one.
- **While a plan runs, `docState` still reads as before the write.** A plan works on the `state` it is given.
- **A draft is not a write.** `page/drafts.js` works out the text a commit would give from copies and reads `docState` only.
- Nothing in the page reloads the file into `docState`: 載入新版本 reloads the page, and a restored draft is a `commit`.

## The screen: `lib/editor/render-state.js`

`renderState` (created once in `client.js`, where the page the server sent is first read) is the only place that knows what is on the
screen. It has the form of `docState`: read by everybody, frozen, no setter, one named action for each change, the arrays frozen in the
tests. The comment on each action in the file is the contract.

| Group | Read | Actions |
|---|---|---|
| What is drawn | `drawnParts`, `partsAreSeeded`, `drawnLines`, `drawnUnclosed`, `drawnContent`; `mayDiffer(content)`, `mayRollBack(content, depth)`, `isStale(seq)` | `drawParts` / `undrawParts`, `setPart`, `landed`, `shown` |
| The requests | `askedSeq`, `inFlight`, `base` | `request`, `answered`, `dropped`, `adoptBase`, `forgetBase` |
| The redraw that is owed | `reconciling`, `reconcilePromise`, `reconcileOwed`, `reconcileEpoch`, `carry`, `blocksCommits` | `reconcileStarts`, `reconcileRuns`, `takeReconcileMark`, `captureAtDraw` / `takeCapture`, `reconcileSettled`, `reconcileDrew`, `reconcileFailed`, `keepCarry` / `dropCarry` |

Four things that look as if they could be merged or moved, and cannot:

- **`drawParts()` comes before `.content` is written.** The write takes the focus out of an open editor, and what that sets off runs
  inside the write.
- **`landed()` and `shown()` are two moments.** The first is inside the render's own application; the second comes after it, once the
  scroll position and the caret are back.
- **`reconciling` is not `reconcilePromise !== null`.** The redraw asks for its render before there is a promise to hold.
- **One part is replaced with `setPart(i, html)`**, which makes a new array, never by writing in `drawnParts`.

What a render does to variables that are not about drawing (`activeEditor`, `currentBurst`, `transient`, …) is not in it: those belong to
the features that declare them.

## What is typed during a write: `lib/editor/flight-state.js`

A write asks for a render and then replaces the text it covers, so what is typed meanwhile is held and typed again when it is drawn.
`flightState` (the form of `renderState`: frozen, no setter, named actions, `held` a new array after every change) knows what is held and
where it goes; `page/flight.js` reads the events, holds the keys and replays them. The comment at the top of that file is the whole rule.

| Group | Read | Actions |
|---|---|---|
| The writes that are out | `commits`, `active` | `begins` / `ends`, `replay(run)`, `place(run)` |
| A press at work (a field that opens, a block that is moved) | `opening`, `holds`, `nested`, `forField`, `typedAfter(entry)` | `opens(field)` / `opened(entry, tag)` |
| The keys, in order | `held` | `hold(entry, tagNow)`, `add`, `placeOnSelection`, `take`, `putBack`, `skip`, `drop`, `dropRun`, `dropRunBehindFirst`, `dropAll`, `dropTyping`, `dropForStaleScreen`, `rested` |
| A press between them | | `press` / `takePress`, `pinFirst(tag)` |
| Offsets through the replay's own edits | `logLength(surface)`, `mapped(tag, offset)` | `logEdit` |
| A render that replaced the texts | `drawnOver`, `fallback` | `noteDrawnOver`, `fallBackTo`, `repoint(point)`, `waitAt` / `waited`, `setLineMap`, `addLineMap`, `takeLineMap(lineCount)` |

- **A tag is a place in a text** (its surface, block id, cell and offsets). `repoint` hands out every tag there is; the page gives each its new
  surface, in the tag itself, so a focus change that waits reads the tag it gave `waitAt`.
- **A write that moves blocks says where** with `setLineMap` before its render is asked for; the next render takes the map, once.
- **One list, one order.** A press with something to do first is an entry in `held` (`typeAhead(` in `page/press-keep.js`); the replay stops there until it is done.
  It was a second list of letters, Enter and Backspace for a while: arrows, Tab, Ctrl+Z and pastes went the other way round it, and an Enter replayed was kept again,
  for ever. `active` is false while only a press is at work (it opens bursts itself); `holds` is what an input listener asks.
- **What a press opened keeps the focus.** `work()` in `press-keep.js` gives the caret back for the words behind an action, never where a press comes next.
- **The latest press is read from `held`** (`latest()` in `press-keep.js`), never kept beside it: a second note of "what was pressed last" fell behind the list
  (the same code block pressed again, a field gone back to, a text pressed after a replayed Enter), and words went elsewhere or nowhere.
- **A selection made while words wait** (two or three presses, the button held down, Shift in the text pressed before) is in that press's own entry.
- **Blocks selected while something waits are an entry too** (`blocksPicked()`): the action before it works on what was selected at its own press (`pickedSince()`) and leaves the new
  selection alone, and the keyboard goes to the selected blocks when the entry's turn comes, not to the text the words went into. Before, 引用 moved the selection to its quote and Delete removed that.
- **Between a render and the replay the page looks ready and is not**: no write is out, and keys still wait. What opens or acts on a press asks `flightState.holds`, not only `commitsSettled()`, and
  looks at the block the caret is in after they are replayed. `late()` in `test/tools/held-order.js` makes that moment long (`held order, the replay late:`, and `LATE=60` for `held-random.js`).
- **An editor being left is not open** (`switching`): its text is on the screen till the render replaces it, and a press on it opens the block again. A place in code that was pressed
  moves with what is written before it (`codePressAt()`'s `tag`).
- **What opens on a block goes through `openOn(blockEl, run)`**: the block is found again when its turn comes, and refused with the notice when it is gone, never taken for another one.
- **Words typed for a block that a failed write never made** (分隔線, 表格 out of an open box) go with the notice, not into the box (`dropRunBehindFirst`).
- **`forField`: what is typed now is for a field a press opens**, so an Escape is that field's own (code and a formula keep their text) and a block's shortcut is not the block's.
- Text whose write failed is `page/held-writes.js`.

## Shared state

The other shared variables (`activeEditor`, …) are declared in `client.js`. A feature file reaches one
as `pageState.activeEditor`: `pageState` (right below `docState` in `client.js`) is an object of accessors, a getter for each
variable a feature file reads and a setter only for one it writes. Every feature file is strict, so writing a variable
that has no setter throws. Read `pageState.x` each time it is needed, as the closure did; do not copy it to a local across an
`await` where the old code did not.

Functions and constants are handed over by name, as themselves. A constant is handed over when `create()` runs, so
`create()` must stand below it in `client.js` (a function declaration is hoisted and may stand anywhere). Everything between
the top of `client.js` and that `create()` that runs at load must not call what it gives.

What a feature gives comes back by name (`const { drawCaptionSlots } = window.md2docPageCaptions.create({ … })`), so the callers
in `client.js` do not change. When a caller reads one of the feature's own variables, `create()`'s result is kept in a
const and the caller reads it there through a getter (`imageTools.imgTbBlock`), never a copy. A setter beside it exists only
where a caller writes the variable (`banners.activeBannerIsRefusal = true`).

A feature file never reads another one's global. What one needs from another goes through `client.js`: created first,
handed to the second. When each needs the other, or the giver has to be created lower down (its listeners keep their
place), the giver's `create()` result is kept in a const and the name is a declared function right below it:
`function isImageBlock(blockEl) { return imageTools.isImageBlock(blockEl); }`. It is hoisted, so a file created above can be
handed it. It passes every parameter on, the optional ones too, and must not be called before the const exists.

A constant cannot be handed over that way. One that a file needs and that is declared below its `create()` is moved up, with its
comment, to right above it (`DROPPED_GESTURE_MESSAGE` over `code-chips.js`), rather than moving `create()` down past other
listeners.

A source guard in `test/` that reads the moved code by its spelling now sees `pageState.x` for `x`, and `docState.lines` for `lines`. Change the pattern to
match both; one that expects no match (`[]`, `-1`) goes on passing without checking anything, so look for those by hand.

## Moving a feature

1. Take a stretch of whole top-level statements. Look at what crosses its edge in both directions: variables read,
   variables written, functions called, names used by the rest. If it writes more than a few shared variables, it is not
   separable yet.
2. Move the text unchanged. The only edits are `x` → `pageState.x` for a shared variable, and `<feature>.x` in `client.js`
   for a variable the feature now owns.
3. Call `create()` where the code stood, so listeners are added in the same order as before: several features listen on
   `window` or `document` in the capture phase, and the first added is the first to run.
4. Add the file to `FILES`, add accessors to `pageState`, lower `CLIENT_MAX_LINES`.
5. A comment that says why a rule exists moves along. A long account of how something was debugged may be cut to its rule.

## Tests

- `test/editor-modules.test.js` reads all of the above from the source: the line limit, `FILES` against the folder, the header
  against the code, what `client.js` hands over against what the file asks for, and **no name left behind**: a function that
  moved and is still called by its bare name would be a ReferenceError only when that line runs, so the test finds every
  free name of every file with esbuild's scope analysis (`freeNames(`) and allows only the browser's (`BROWSER_NAMES`).
- A test that checks what the source says (retired names, the detach census, call-site counts) reads `clientSource()` from
  `test/tools/client-source.js`: `client.js` plus every feature file, so moving a feature does not take it out of the check. One that
  looks at a file at a time uses that module's `CLIENT_ONLY` / `PAGE_PARTS`.
- Browser tests need nothing: `createEditorServer({ clientJs })` injects the feature files itself.

## The files

| File | Feature |
|---|---|
| `as-written.js` | Typed text committed in the author's own spelling (the pure core is `lib/editor/keep-md.js`) |
| `typed-space.js` | A space the browser wrote as U+00A0 while typing becomes a plain space again |
| `side-scroll.js` | A table or code block scrolled sideways stays there across a render, and the page itself where it was while its pictures and diagrams grow back (WebKit has no scroll anchoring) |
| `press-keep.js` | The first press after typing: the pressed control found again after the commit's redraw, the caret kept across a render, keys typed before a field is open |
| `captions.js` | Figure and table captions in place, and the toolbar's 「N 項圖表未附說明」 list |
| `step-render.js` | What a gesture of several writes draws (`editRangeOf(`), and a list put back as it stood when its write could not be drawn (`listAsItStood(`) |
| `convert-span.js` | 轉換成 over a selection of mixed blocks, or of items of two lists |
| `block-move.js` | What a ⠿ action takes with it (an html element with blank lines in it is several blocks), and one step of ⠿ 上移 / 下移, Ctrl+Shift+↑ / ↓. The rules are the pure `lib/editor/block-units.js` (`test/block-units.test.js`) |
| `block-keys.js` | The block keys: Ctrl+Shift+↑ / ↓, Ctrl+D, Ctrl+Alt+0 … 4. Presses queue; a paragraph not written yet is written first (`block-move.js`'s `writtenBlock()`) |
| `find-block.js` | The block a gesture named, found again after a render replaced its node: by its place followed through the edits since, or by unique content. `blockElSaved(` is the one for a caret kept across a save, `heldBlock(` / `lineOfHeld(` for the ends of a block selection and the block a drag started in (a press can write what was typed above it, which moves its line) |
| `caret-land.js` | Where the caret goes after an undo, a redo or a paste redrew what it stood in |
| `flight.js` | What is typed while a write is out: held in order, given to the text the render drew (or to the source box a shortcut opened), with the line map that says where a block went |
| `caret-place.js` | The caret and the selection in one surface: where it stands, put at the start or the end, kept as offsets and put back, text or a line break inserted there, the surface cut in two there. Commits nothing |
| `caret-keep.js` | The caret kept across the render of a save, a toolbar press or a history step: a block id and an offset into the text shown |
| `caret-arrows.js` | ↑ ↓ ← → out of a block or a table cell into the one beside it, at the same x |
| `diagram-panel.js` | The 編輯圖表 button on a Graphviz / Mermaid block and the panel it opens (source, live preview, its own undo) |
| `render-request.js` | A render: the text sent to `/api/render`, the answer read (whole or as a delta), then put on the page, dropped for a newer one, or reported as failed. `safeRerenderAll()` is the way in, `rerenderAll()` without its net |
| `render-apply.js` | A render put on the page: the changed blocks only (`applyPatch()`) or all of it (`applyFullRender()`), and everything that pointed into the replaced blocks let go or pointed at the new ones |
| `reconcile.js` | The page drawn again from the document when the two may differ (`reconcileScreen()`), the gate every commit passes first (`screenMatchesLines()`), and the typing, the raw box and the focus carried through it |
| `diagram-engines.js` | Mermaid, WaveDrom, the KaTeX stylesheet, … loaded when the first diagram that needs one appears on a page opened without it |
| `sheet-toolbar.js` | 「分頁」: which page of a draw.io / Visio file a drawing shows |
| `drawio-refresh.js` | A draw.io / Visio file changed on disk: its drawing on the page replaced by a fresh one, on the page of the file it was on, never under an open editor or a gesture (which page: the pure `resolveDrawioLanding()`) |
| `server-link.js` | The heartbeat and the open connection to the edit server: the file changed on disk (reload, or the conflict bar when there is unsaved work), a drawing's file changed, the server gone or back |
| `image-toolbar.js` | The toolbar over a picture: 替換, 替代文字, 圖說, 刪除 |
| `export-menu.js` | The toolbar's 匯出 menu, its progress and its result cards |
| `status-slot.js` | The right-hand end of the toolbar: the file's name and whether the disk holds what the page shows (`test/status-slot.test.js`) |
| `update-banner.js` | 「有新版本」 and 「更新到 X.Y.Z」 on the Windows zip; its pure core is `lib/editor/update-notice.js` |
| `capture-mode.js` | Screenshot mode on the edit page: the reader's mode, the page not editable meanwhile, the scroll position and the caret back after Esc |
| `link-card.js` | The card under a link the caret rests in: its address, 開啟, 編輯, 移除 |
| `image-insert.js` | A picture, a draw.io or a Visio file put into the page: the file dialog, the upload, files dropped from outside |
| `text-drag.js` | Selected text dragged to another place in the page |
| `paste.js` | A paste: which clipboard flavour is taken and where it lands, and Ctrl+Shift+V (plain text only) |
| `cell-clipboard.js` | A table's cells on the clipboard: copy, cut and paste of several cells or of part of one, with their pictures, marks and links, and formatted words put at the caret |
| `table-grid.js` | A table's rows and columns on the page: found, inserted, deleted, a column's alignment. DOM only |
| `cell-range.js` | Several cells selected at once: dragging, Shift+click, Shift+arrows, emptied, marked. The arithmetic is `lib/editor/cell-range.js` |
| `table-insert.js` | The ＋ bubbles and bars that insert a row or a column, and the burst a table control writes in (`ensureTableBurstOpen()`) |
| `table-edge.js` | The grips on a table's edge, for the row and the column under the pointer, and the menu one opens: insert, delete, align |
| `table-drag.js` | A row or a column dragged by its grip: the line where it would land, the drop, and calling it off |
| `engine-marks.js` | What the browser wraps typed text in on its own (a weight, a font), taken off again |
| `link-field.js` | The field a link's address is typed in: the link button, Ctrl+K, an address pasted over a selection |
| `front-matter.js` | 文件資訊 edited in place, its fields added and taken out; the pure core is `lib/editor/front-matter-edit.js` |
| `math-edit.js` | Formulas edited in place: a `$$` block, and the field over a formula inside a line |
| `find-bar.js` | 尋找與取代: the bar, its marks on the page, the replacing; the pure core is `lib/editor/find-md.js` |
| `shortcut-sheet.js` | The keyboard shortcut sheet, and the page-wide chords (Ctrl+F / Ctrl+H, Ctrl+Alt+M, 「?」) |
| `heading-tools.js` | 重新編號標題 in a heading's ⠿ menu, and the 複製此節 button beside a heading; the pure cores are `lib/editor/renumber.js` and `lib/section-copy.js` |
| `outline.js` | The sidebar's outline: a row scrolls to its heading without taking the caret, and the list follows each render |
| `typed-marks.js` | Inline Markdown while typing (`**x**`, `[text](url)`, …) becomes the formatting, and Ctrl+E; the rule is `typedInlineMark()` in `lib/editor/inline-md.js` |
| `line-parts.js` | What stands in a line of text and is not plain text: typing at the edge of a subscript or superscript goes beside it, and inline code goes around a picture, a formula or a footnote mark |
| `mark-range.js` | A mark (`<strong>`, `<em>`, `<code>`, `<a>`, …) around a range of the page: found, put on, taken off, the range trimmed to its text. DOM only; no state |
| `sel-toolbar.js` | The bar that floats over selected text (bold, italic, strikethrough, underline, code, link): shown, moved and hidden with the selection, its buttons' pressed state, and what a press does |
| `toolbar-context.js` | What the toolbar's state is worked out from: the block, the marks the selection is in, what is open. It measures; `lib/editor/toolbar-model.js` decides |
| `toolbar.js` | The toolbar at the top of the page: built from the roster in `lib/editor/toolbar-model.js`, painted after every change, its keyboard cursor (Alt+F10), which buttons fit the row and which go under ⋯, and the block it acts on |
| `toolbar-menu.js` | The panels that open under a toolbar button: 標題 1 to 6, and ⋯ 更多 with the buttons that did not fit; the keyboard cursor in a panel, and closing it (匯出's panel is `export-menu.js`) |
| `code-chips.js` | The chips over a fenced code block: its language (and the menu that changes it) and copy |
| `code-edit-session.js` | The in-place edit of a fenced code block: opening it at the click, its keys, its own undo history and colours, its commit, cancel and re-anchor |
| `reenter-hold.js` | Ctrl+S or a language pick in an open code edit or raw box: commit, open it again at the same caret, and the keys typed meanwhile held and replayed; a new paragraph's gesture claiming those keys; the ``` shortcut's held keys |
| `numbers.js` | The numbers of figures, tables and sections that moved with a step: the notice, 更新編號, the flash, dead references in red, a click on a reference (`numbering.md`) |
| `ref-menu.js` | The list a typed "@" or 交叉引用 opens, and the link it writes (`numbering.md`) |
| `slash-menu.js` | The "/" menu: when a typed "/" opens it, the query and the filtered list, its place at the caret, its keys, and what picking an item does with the paragraph it was opened in |
| `item-landing.js` | A paragraph that held only "/query" replaced by the picked item's lines, as one step, and where the caret goes once an inserted item is on the page |
| `quote-body.js` | A quote or a callout edited in place: which ones can be, how its lines are read and written with the `>` column, the code inside it, its task boxes. The line rules are pure (`test/quote-body.test.js`) |
| `quote-keys.js` | The keys in a quote: its paragraphs, its list items, the quotes nested in it, `> ` typed to nest one, and the quote turned back into paragraphs |
| `banners.js` | The one banner on the page: `showError()` / `showNotice()`, what is on screen and what may take it down |
| `wave-session.js` | The 編輯波形 button, the waveform editor opened over a block, its write-back and the undo of a whole session; the editor itself is `lib/editor/wave-ui.js` |
| `list-para-plan.js` | How a new paragraph inside a list is written, as a plan: the commit in `client.js` writes it, a draft reads it |
| `burst-write.js` | What the block being typed in writes to the file, as a plan: `resolveBurst()` commits it, a draft reads it |
| `held-writes.js` | Text whose write could not be drawn: blocks left for another one, and the open editor (code, source box, diagram, formula, caption, 文件資訊), held as a pending structure, so the caret stays where the user went and the next write takes them along |
| `drafts.js` | Unsaved work kept against a crash ([drafts.md](drafts.md)) |
| `draft-bar.js` | The bar under the toolbar that offers it back: 還原, 捨棄, ✕ |
