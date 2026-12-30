'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageTableInsert` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageTableInsert = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The ＋ controls of a table: the bubble on the edge between two rows or columns, and
// the bars below and beside it that add one at the end; and the burst such a
// control writes in, opened on the table when none is.
//
// Document: blocks.
// State read: currentBurst.
// State written: nothing.
// Gives: colInsertBubble, rowInsertBubble, hideTableInsertBubbles, hideTableAddBars, placeTableAddBars,
// updateTableAddBars, appendTableRow, tableIdentityOf, ensureTableBurstOpen, armNewTableCells, landInNewCell,
// updateTableInsertBubbles, addBarTableEl.
function create(page) {
  const {
    pageState, docState, contentEl, switchAwayFrom, showError, placeCaretAtSurfaceStart, DROPPED_GESTURE_MESSAGE,
    blockContentEl, blockElAtLine, tableCellsOf, headerRowOf, bodyRowsOf, allRowsOf, insertRow, insertColumn,
    ensureFocusedCellBurst, hideTableGrips,
  } = page;

  // ── Task 5: hover-edge column/row insert bubbles ────────────────────────
  // A SINGLETON pair of "＋" bubble buttons (never one node per boundary —
  // Global Constraint) built once and repositioned via getBoundingClientRect()
  // onto whichever boundary (if any) the pointer is currently near, driven by
  // a single throttled (rAF-coalesced) document `mousemove` listener wired
  // near the bottom of client.js alongside the other delegated listeners.
  // Column bubble: shown near a table's TOP edge, over the RIGHT edge of one
  // of its header cells (documented decision: only a boundary AFTER an
  // existing column is offered — there is no "insert before the first
  // column" boundary, since insertColumn(tableEl, colIndex)'s own contract
  // is "insert after colIndex"; see the task-5 report). Row bubble: shown
  // near a table's LEFT edge, over the BOTTOM edge of the header or any body
  // row (see insertRow()'s own "header counts as the first boundary" note
  // in table-grid.js).
  const TB_EDGE_PX = 10; // proximity threshold, in CSS px, for "near a boundary"
  const TB_BUBBLE_SIZE = 18; // must match .ed-tb-insert's CSS width/height

  function buildTableInsertBubble(cls, ariaLabel) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ed-tb-insert ' + cls;
    b.textContent = '＋';
    b.setAttribute('aria-label', ariaLabel);
    b.hidden = true;
    // Same "keep the burst's focus/selection intact across the click" idiom
    // as .ed-seltb's own buttons (buildSelToolbar()) — without this,
    // the bubble (outside any cell) stealing focus on mousedown would fire a
    // focusout on the currently-focused cell BEFORE the click handler ever
    // runs, which (since the bubble sits outside the table) would look like
    // "focus left the table" and commit the burst before the insert applies.
    b.addEventListener('mousedown', (e) => e.preventDefault());
    document.body.appendChild(b);
    return b;
  }
  const colInsertBubble = buildTableInsertBubble('ed-tb-insert-col', '插入欄');
  const rowInsertBubble = buildTableInsertBubble('ed-tb-insert-row', '插入列');

  function hideTableInsertBubbles() {
    colInsertBubble.hidden = true;
    rowInsertBubble.hidden = true;
  }

  // ── v3.15.0 T8 (D20): trailing add-row / add-column bars ──────────────
  // Two SINGLETON bars beside the ＋ bubbles above (never one per table):
  // .ed-tb-addrow, as wide as the grid and 22px tall at most (R97: no taller
  // than the gap above the block under the table), under the last row;
  // .ed-tb-addcol, 22px wide and as tall as the grid, right of the last
  // column. The grid is measured from the header row's and the last row's
  // rects because the table element is a display:block scroll box whose own
  // rect is the whole content width; the right bar's x is
  // min(gridRight, tableRect.right), so on a table that scrolls sideways it
  // sits at the visible right edge. Shown while the pointer is over an armed
  // table or a bar, hidden 300 ms after it leaves both, and hidden like the
  // bubbles on scroll, render and burst resolution (every site that hides the
  // bubbles hides these too). A click adds a row after the last row (caret in
  // its first cell) or a column after the last (caret in its header cell):
  // one burst step, committed when the table is left. Every press is
  // preventDefault()ed on mousedown, so the bar never takes focus.
  const TB_ADDBAR_PX = 22; // must match .ed-tb-addrow's height / .ed-tb-addcol's width
  const TB_ADDBAR_MIN_PX = 8; // R97: the bottom bar's least height, under a tightly spaced table
  const TB_ADDBAR_HIDE_MS = 300;
  let addBarTableEl = null;   // the table the bars are placed against
  let addBarHideTimer = null; // the pending 300 ms hide, if any

  function buildTableAddBar(cls, label) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = '＋';
    b.setAttribute('aria-label', label);
    b.title = label;
    b.tabIndex = -1;
    b.hidden = true;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    document.body.appendChild(b);
    return b;
  }
  const addRowBar = buildTableAddBar('ed-tb-addrow', '新增一列');
  const addColBar = buildTableAddBar('ed-tb-addcol', '新增一欄');

  function cancelAddBarHide() {
    if (addBarHideTimer) { clearTimeout(addBarHideTimer); addBarHideTimer = null; }
  }
  function hideTableAddBars() {
    cancelAddBarHide();
    addRowBar.hidden = true;
    addColBar.hidden = true;
    addBarTableEl = null;
  }

  function placeTableAddBars(tableEl) {
    const headerRow = headerRowOf(tableEl);
    const rows = allRowsOf(tableEl);
    if (!headerRow || !rows.length) { hideTableAddBars(); return; }
    const hr = headerRow.getBoundingClientRect();
    const lr = rows[rows.length - 1].getBoundingClientRect();
    const tr = tableEl.getBoundingClientRect();
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const visL = Math.max(hr.left, tr.left);
    const visR = Math.min(hr.right, tr.right);
    addRowBar.style.left = visL + 'px';
    addRowBar.style.width = Math.max(0, visR - visL) + 'px';
    // ceil: a fractional bottom written back as a style can land a hair above
    // the row it is meant to sit under.
    const rowTop = Math.ceil(lr.bottom);
    addRowBar.style.top = rowTop + 'px';
    // v3.15.0 final fix wave (R97, final review I5 / R75): the bar stops above
    // the block under the table — the gap, floored, kept between 8 and 22 px;
    // 22 with nothing below. At a fixed 22 px it covered the top of the next
    // paragraph's first line (measured: bar 283–305, next block at 299.4,
    // its text from 302.4), so a click there added a row.
    let next = tableEl.closest('.ed-block');
    next = next ? next.nextElementSibling : null;
    while (next && !(next.classList && next.classList.contains('ed-block'))) next = next.nextElementSibling;
    const gap = next ? Math.floor(next.getBoundingClientRect().top - rowTop) : TB_ADDBAR_PX;
    addRowBar.style.height = Math.max(TB_ADDBAR_MIN_PX, Math.min(TB_ADDBAR_PX, gap)) + 'px';
    addColBar.style.left = Math.min(Math.ceil(Math.min(hr.right, tr.right)), vw - TB_ADDBAR_PX) + 'px';
    addColBar.style.top = hr.top + 'px';
    addColBar.style.height = Math.max(0, lr.bottom - hr.top) + 'px';
    addRowBar.hidden = false;
    addColBar.hidden = false;
    addBarTableEl = tableEl;
  }

  // Called from the rAF-throttled mousemove listener beside
  // updateTableInsertBubbles(). The pointer on a bar (or on the grips,
  // bubbles or edge menu that sit over the table) keeps the bars on the table
  // they were placed against; anywhere else that is not an armed table starts
  // the 300 ms hide.
  function updateTableAddBars(x, y, target) {
    const t = target && target.closest ? target : null;
    if (t && addBarTableEl && t.closest('.ed-tb-addrow, .ed-tb-addcol, .ed-tb-insert, .ed-te-grip, .ed-te-menu')) {
      cancelAddBarHide();
      return;
    }
    const blockEl = t && t.closest('.ed-block[data-block-type="table"]');
    const tableEl = blockEl ? blockContentEl(blockEl) : null;
    if (tableEl && tableEl.classList.contains('ed-wys-table')) {
      cancelAddBarHide();
      placeTableAddBars(tableEl);
      return;
    }
    if (addBarTableEl && !addBarHideTimer) addBarHideTimer = setTimeout(hideTableAddBars, TB_ADDBAR_HIDE_MS);
  }

  // A row after the last row, as one burst step on the table's open burst.
  // Returns the new row's first cell, or null when this table's burst is not
  // the open one. A header-only table has no <tbody> yet; one is made.
  function appendTableRow(tableEl) {
    if (!pageState.currentBurst || pageState.currentBurst.blockType !== 'table' || pageState.currentBurst.editEl !== tableEl) return null;
    const headerRow = headerRowOf(tableEl);
    if (!headerRow) return null;
    pageState.currentBurst.history.snap('insert-row-pre');
    if (!tableEl.tBodies[0]) tableEl.appendChild(document.createElement('tbody'));
    const body = bodyRowsOf(tableEl);
    insertRow(tableEl, body.length ? body[body.length - 1] : headerRow);
    armNewTableCells(tableEl);
    pageState.currentBurst.history.snap('insert-row');
    const last = bodyRowsOf(tableEl).slice(-1)[0];
    return last ? last.cells[0] || null : null;
  }

  // A column after the last column, as one burst step. Returns the new
  // header cell, or null when this table's burst is not the open one.
  function appendTableColumn(tableEl) {
    if (!pageState.currentBurst || pageState.currentBurst.blockType !== 'table' || pageState.currentBurst.editEl !== tableEl) return null;
    const headerRow = headerRowOf(tableEl);
    if (!headerRow || !headerRow.cells.length) return null;
    const n = headerRow.cells.length;
    pageState.currentBurst.history.snap('insert-col-pre');
    insertColumn(tableEl, n - 1);
    armNewTableCells(tableEl);
    pageState.currentBurst.history.snap('insert-col');
    return headerRowOf(tableEl).cells[n] || null;
  }

  // Shared by both bars: open (or keep) the table's burst, append, put the
  // caret in the new cell, and keep the bars on the grown grid.
  async function runAddBar(append) {
    const tableEl = addBarTableEl;
    if (!tableEl) return;
    const liveTableEl = await ensureTableBurstOpen(tableEl);
    if (!liveTableEl) return;
    const cell = append(liveTableEl);
    if (!cell) return;
    cell.focus();
    placeCaretAtSurfaceStart(cell);
    hideTableInsertBubbles(); // the boundary geometry just changed
    hideTableGrips();
    if (document.body.contains(liveTableEl)) placeTableAddBars(liveTableEl);
  }
  function onAddRowBarClick() { return runAddBar(appendTableRow); }
  function onAddColBarClick() { return runAddBar(appendTableColumn); }
  addRowBar.addEventListener('click', (e) => { e.stopPropagation(); onAddRowBarClick(); });
  addColBar.addEventListener('click', (e) => { e.stopPropagation(); onAddColBarClick(); });

  // Ensures a table burst is open and focused on `tableEl` (brief: "auto-
  // start a burst if none open — decide semantics, document"). Chosen
  // policy: focuses the table's FIRST cell — same fallback Phase-2's own ✎
  // button used ("opens the session with the FIRST cell active"). A NO-OP
  // (touches neither focus nor `switchAwayFrom()`) when `tableEl`'s OWN
  // burst is ALREADY the open one, so a rapid sequence of bubble clicks on
  // the same table never re-focuses/re-selects anything mid-sequence.
  // Resolves whatever ELSE is open first, same precondition every other
  // open path in the page uses. cell.focus() synchronously starts the
  // burst via the delegated focusin listener's table-cell branch (see
  // handleTableCellFocusIn()) — no separate direct call needed here.
  //
  // Final-review Finding 6 (Important): `switchAwayFrom()` here may resolve
  // a DIFFERENT block's dirty burst (the whole reason this function exists
  // — a ＋ bubble / edge-menu op / row drop on a table that ISN'T the
  // currently-focused one still needs whatever else is open committed
  // first). That commit's rerenderAll() swaps the WHOLE `.content`
  // subtree, not just the block that was dirty — which detaches `tableEl`
  // too, even though the table itself was never the thing being resolved.
  // The old `!document.body.contains(tableEl)` check treated that as
  // "table's gone" and bailed out, silently discarding the insert/delete/
  // align/drop the caller was trying to perform. Capture this table's OWN
  // identity FIRST and, same stale-node recovery the focusin listener
  // uses, re-resolve the LIVE table by it when the original reference no
  // longer resolves — returning that live element (which callers now
  // use in place of their own now-possibly-stale `tableEl`) instead of a
  // bare boolean, so a caller can never accidentally keep operating on the
  // detached node it started with.
  //
  // S1 (Critical): that recovery used to key on `data-block-id`, which is
  // NOT stable across the very commit it is recovering from. blockmap.js
  // renumbers ids 0..n-1 in document order on EVERY render (`nextId =
  // {v:0}`), so a resolved burst that changes the NUMBER of blocks before
  // this table (e.g. a dirty raw-edit textarea whose source splits one
  // paragraph into two) shifts every later id down — and the id captured
  // here then names a DIFFERENT block. `classList.contains('ed-wys-table')`
  // was the only guard, and every table passes it, so the gesture silently
  // rewrote an untouched neighbouring table (a row drag even promoted one of
  // its body rows to its header). The fix added `startLine` — see
  // blockElAtLine()'s own comment — and a real identity check (header cell
  // count, header cell text, row count) before handing the block to a caller
  // that is about to mutate it.
  //
  // v3.4.0 Task 12: `startLine` ALONE carries the same hazard, one shape
  // over. DRIVEN, not argued (the v3.3.0 final review tried and could not,
  // because its fixture's commit never detached the table, so this branch
  // never ran at all): a six-line paragraph above the table, its raw editor
  // left dirty with a ONE-line replacement, then a row drag on the table.
  // The drop's own switchAwayFrom() commits that raw edit — the session's
  // first render, so it is a full `.content` rewrite and `tableEl` really is
  // detached here — and every block below moves up 5 lines. With the two
  // tables 5 lines apart, the SECOND table's new startLine is exactly the
  // first one's captured one; with matching header cells and row counts,
  // tableIdentityOf() agrees; and the drag reordered the neighbour's rows on
  // screen and on disk while the dragged table sat untouched. Instrumented
  // run and assertion: test/table-anchor-recovery.test.js.
  //
  // So this asks the SAME composite anchor handleTableCellFocusIn()
  // asks, for the same reason its comment writes down — the two handles fail
  // on DIFFERENT commits (a line added ahead of the table with the block
  // count unchanged breaks startLine but not the id; a block added ahead of
  // it with the line count unchanged breaks the id but not startLine), so
  // neither subsumes the other and the id is asked first. Whichever answers,
  // tableIdentityOf() still has to agree. A commit that defeats BOTH handles
  // leaves nothing to resolve; returning null drops the gesture, which is
  // the conservative half of the trade — never mutating the wrong table
  // beats completing every gesture.
  // v3.4.0 Task 12: this used to be row count + HEADER cell text only, and
  // that is exactly as much as two different tables in one document can
  // share by accident — "| A | B |" over two rows describes an enormous
  // number of real tables, and a document that repeats a header (a register
  // map, a pin list, one table per block) has several. Both call sites use
  // this to decide whether a block they re-resolved by a possibly-stale
  // handle is the table the gesture started on, so a collision there is not
  // a near miss: the row drag Task 12 drove reordered the NEIGHBOUR's rows,
  // on screen and on disk, while the dragged table sat untouched. Every
  // row's cells go in, so two tables collide only when their rendered text
  // is identical cell for cell.
  //
  // The commit being recovered from is always some OTHER block's (a burst on
  // THIS table early-returns before any of this), so this table's own
  // rendered text is what it was when the handle was captured — the stronger
  // identity refuses collisions without refusing the table itself.
  //
  // The delimiters are written as ESCAPES, not as literal control bytes.
  // They used to be literal, which made grep classify this whole 9643-line
  // file as binary and SILENTLY TRUNCATE its output — a real investigation
  // was misled by it. The runtime value is identical.
  function tableIdentityOf(tableEl) {
    const headerRow = tableEl ? headerRowOf(tableEl) : null;
    if (!headerRow) return null;
    const rows = allRowsOf(tableEl);
    return rows.length + '\x01' + rows.map((r) =>
      Array.prototype.slice.call(r.cells).map((c) => c.textContent).join('\x00')).join('\x02');
  }
  // v3.4.0 §2: `forDrag` narrows the policy above for the ROW/COLUMN DRAG
  // callers only (performRowDrop()/performColDrop(), table-drag.js) — every other
  // caller (the insert-row/insert-column hover bubbles, the edge menu's
  // insert / alignment items (v3.15.0 T7),
  // deleteRow/deleteColumn's own callers) keeps focusing cells[0] with a
  // normal, scrolling focus() exactly as before, unchanged.
  //
  // Why a drag needs a DIFFERENT policy, not just a smaller guard elsewhere:
  // a drag gesture never had a focused cell of its own, yet THIS function's
  // own `cell.focus()` a few lines down is what actually opens the burst in
  // the first place — the delegated focusin listener
  // (handleTableCellFocusIn()) is what calls
  // startTableBurst() there (ensureFocusedCellBurst(), v3.18.1, only where a
  // cell of this table already has the focus), so the call can't simply be skipped for a drag; the
  // burst would never open at all, and every existing row/column drag
  // scenario that asserts "a drop auto-starts a burst" (a cell must be
  // focused afterward) would break. What can change for a drag, since it
  // never had an opinion about WHICH cell should end up focused, is WHICH
  // cell this picks and HOW it focuses it:
  //   - `{ preventScroll: true }` — a plain focus() with no options scrolls
  //     its target into view. A stack-traced probe (measured, not guessed —
  //     see performRowDrop()'s own comment for the full write-up)
  //     found this is only HALF the "drag jumps to the header" symptom's
  //     origin: restoreTableFocus() (there) always re-resolves and
  //     re-focuses the SAME cell this call already focused — there is no
  //     way to skip that second focus() by checking an index, since the
  //     index it would check is always valid by the time it's read (same
  //     comment). So restoreTableFocus()'s own focus() ALSO needs
  //     `preventScroll: true` — this call alone was never going to be
  //     enough.
  //   - the first BODY cell (a <td>), not cells[0] (the header <th>) — a
  //     table drag's own regression scenario asserts the resulting active
  //     element is not a header cell. Every cell (header or body) already
  //     carries 'ed-wys-cell' (armEditables()'s table branch, arm time), so
  //     a body cell satisfies "a drop auto-starts a burst" exactly as well
  //     as the header did — and restoreTableFocus() re-focuses whichever
  //     cell THIS picks, so picking a body cell here is what keeps its own
  //     re-focus off the header too. Falls back to cells[0] only when the
  //     table has no body row at all (nothing to drag in that case anyway).
  // `at`: [row, column] of the cell to open in when no cell has the caret yet.
  async function ensureTableBurstOpen(tableEl, forDrag, at) {
    // v3.18.1 K13: a focused cell of this table with no burst — measured on
    // 6481440, the header's first cell after Ctrl+S: ＋ and the edge menus did
    // nothing (the focus() below is a no-op there and opens no burst), and from
    // any other cell the caret moved to the first one.
    ensureFocusedCellBurst(tableEl);
    if (pageState.currentBurst && pageState.currentBurst.blockType === 'table' && pageState.currentBurst.editEl === tableEl) return tableEl;
    const blockEl = tableEl.closest('.ed-block');
    const blockIdAttr = blockEl ? blockEl.getAttribute('data-block-id') : null;
    const blockId = blockEl ? Number(blockEl.getAttribute('data-block-id')) : null;
    const block = blockId != null ? docState.blocks.find((b) => b.id === blockId) : null;
    const startLine = block ? block.startLine : null;
    const identity = tableIdentityOf(tableEl);
    const ok = await switchAwayFrom();
    if (!ok) return null;
    let liveTableEl = tableEl;
    if (!document.body.contains(tableEl)) {
      // Both handles are gated by the SAME identity check, so a candidate
      // that is not a live armed table, or is a table this gesture never
      // touched, simply does not answer and the next handle gets its turn —
      // rather than each handle carrying its own copy of the two refusals.
      const isThisTable = (t) => !!(t && t.classList &&
        t.classList.contains('ed-wys-table') && identity != null &&
        tableIdentityOf(t) === identity);
      const liveTableFrom = (candidateBlockEl) => {
        const t = candidateBlockEl ? blockContentEl(candidateBlockEl) : null;
        return isThisTable(t) ? t : null;
      };
      liveTableEl =
        liveTableFrom(blockIdAttr != null
          ? document.querySelector('.ed-block[data-block-id="' + blockIdAttr + '"]') : null) ||
        liveTableFrom(startLine != null ? blockElAtLine(startLine) : null);
      // v3.4.0 Task 12, second half: identity says "this LOOKS like the table
      // the gesture started on", and a handle says "and it is at the place I
      // remember". Neither says the answer was the only one available. DRIVEN
      // on two byte-identical tables (a shape a register map or a pin list
      // produces by itself) with the gesture on the SECOND one: the commit
      // renumbered the ids, the captured id landed on the FIRST twin, and
      // identity — which cannot tell twins apart, however much of the table
      // it hashes — waved it through. The drag reordered the first table's
      // rows and left the dragged one alone, on screen and on disk.
      //
      // So when the document holds more than one table this gesture could
      // have started on, no handle is allowed to break the tie: nothing here
      // knows which twin the user pressed, and the wrong guess rewrites a
      // table they never touched. Refuse instead — the same conservative half
      // of the trade this whole recovery already takes. Counted over
      // `contentEl` (not the whole document) so the grip/bubble chrome
      // outside it can never be mistaken for a candidate.
      if (liveTableEl && Array.prototype.slice.call(
        contentEl.querySelectorAll('.ed-wys-table')).filter(isThisTable).length !== 1) {
        liveTableEl = null;
      }
      // T7: the refusal used to `return null` in silence — the drag, the
      // insert, the alignment change simply did not happen and nothing on
      // screen said why, which is indistinguishable from a broken control.
      // Dropping is still the right answer (see the S1 comment above); saying
      // nothing was not.
      if (!liveTableEl) {
        showError(DROPPED_GESTURE_MESSAGE, null, null); return null;
      }
    }
    if (pageState.currentBurst && pageState.currentBurst.blockType === 'table' && pageState.currentBurst.editEl === liveTableEl) return liveTableEl;
    const cells = tableCellsOf(liveTableEl);
    const atRow = at && allRowsOf(liveTableEl)[at[0]];
    const cell = forDrag ? (cells.find((c) => c.tagName !== 'TH') || cells[0]) : (atRow && atRow.cells[at[1]]) || cells[0];
    if (!cell) return null;
    if (forDrag) cell.focus({ preventScroll: true }); else cell.focus();
    return (pageState.currentBurst && pageState.currentBurst.blockType === 'table' && pageState.currentBurst.editEl === liveTableEl)
      ? liveTableEl : null;
  }

  // A cell inserted by insertColumn()/insertRow() (reused unchanged from
  // Phase 2, table-grid.js) is plain markup with no
  // contenteditable/class attributes of its own; the hover-insert click
  // handlers below call this immediately after each insert so the new
  // cell is armed exactly like every other cell in an already-armed table
  // (idempotent: only touches cells that aren't already armed, so it's
  // safe to call unconditionally over the whole table rather than tracking
  // exactly which cells an insert just created).
  function armNewTableCells(tableEl) {
    tableCellsOf(tableEl).forEach((cell) => {
      if (!cell.classList.contains('ed-wys-cell')) {
        cell.setAttribute('contenteditable', 'true');
        cell.classList.add('ed-wys-cell');
      }
    });
  }

  // The caret goes into what an insert just made, so what is typed next does.
  function landInNewCell(tableEl, rowIndex, colIndex) {
    armNewTableCells(tableEl);
    const cell = allRowsOf(tableEl)[rowIndex].cells[colIndex];
    cell.focus();
    placeCaretAtSurfaceStart(cell);
  }

  async function onColInsertBubbleClick() {
    const tableEl = hoveredInsertTableEl;
    const colIndex = Number(colInsertBubble.dataset.colIndex);
    if (!tableEl || Number.isNaN(colIndex)) return;
    // `tableEl` may be detached by a commit elsewhere: use the LIVE table. A
    // stale `colIndex` (set at an earlier hover) would silently append the
    // column at the END, so an index that names no column drops the gesture.
    const liveTableEl = await ensureTableBurstOpen(tableEl);
    if (!liveTableEl) return;
    const headerRow = headerRowOf(liveTableEl);
    const targetCell = headerRow ? headerRow.cells[colIndex] : null;
    // No sentinel to exclude here (contrast afterRowIndex: -1 above) — any
    // colIndex that doesn't name a real column on the live table is stale.
    // Same policy as the DROPPED_GESTURE_MESSAGE precedent the page already
    // uses throughout (performBlockDrop()/performListItemDrop() et al.,
    // 15 call sites): can't relocate it on the live table -> drop the
    // gesture and say so, never guess.
    if (!targetCell) {
      showError(DROPPED_GESTURE_MESSAGE, null, null);
      return;
    }
    pageState.currentBurst.history.snap('insert-col-pre');
    insertColumn(liveTableEl, colIndex);
    landInNewCell(liveTableEl, 0, colIndex + 1);
    pageState.currentBurst.history.snap('insert-col');
    hideTableInsertBubbles(); // the boundary geometry just changed; wait for the next mousemove
    hideTableAddBars();
    hideTableGrips(); // same reasoning — a shifted column index would otherwise stay stale
  }
  colInsertBubble.addEventListener('click', (e) => { e.stopPropagation(); onColInsertBubbleClick(); });

  async function onRowInsertBubbleClick() {
    const tableEl = hoveredInsertTableEl;
    const afterRowIndex = Number(rowInsertBubble.dataset.afterRowIndex); // -1 -> header (first body row)
    if (!tableEl || Number.isNaN(afterRowIndex)) return;
    // Final-review Finding 6: same live-table swap as onColInsertBubbleClick()
    // above — the table element reference has to be re-resolved.
    //
    // ⚠ RETRACTION, resolved in v3.4.0 (backlog #2). An earlier revision of
    // this comment went on to say that `afterRowIndex`, being a plain
    // integer, stays valid across that swap. Ruling T3-9 measured the
    // opposite: `afterRowIndex` is set by updateTableInsertBubbles() at
    // HOVER time, which can be arbitrarily earlier than this click — the
    // table's row count can shrink in between (its own delete-row, an undo,
    // anything) without a fresh mousemove ever repositioning the bubble to
    // notice. `tableIdentityOf()`'s row-count component (used by
    // ensureTableBurstOpen()'s own detached-table guard below) does NOT
    // catch this: identity is captured from `tableEl` at THIS click, in the
    // same synchronous prefix as `afterRowIndex` was just read above — it
    // always matches whatever the table looks like right now, so a handover
    // whose SOURCE the row count came from is unrelated to this table passes
    // it clean. `bodyRowsOf(liveTableEl)[afterRowIndex]` is the only place
    // that can see the stale index was for a row that no longer exists — a
    // naive `afterRow` falsy check does not distinguish "no row after this
    // one" (afterRowIndex: -1, `null` deliberately) from "this index no
    // longer names anything" (`undefined`), and insertRow() treats both
    // identically: `tbody.insertBefore(newRow, tbody.firstChild)`, i.e. the
    // row lands at the TOP of the table instead of the gesture being
    // dropped. Task 14's hide-on-approach fix (see updateTableInsertBubbles()
    // below) made this bubble reliably pressable, which widened the exposure
    // of this deferred defect rather than narrowing it.
    const liveTableEl = await ensureTableBurstOpen(tableEl);
    if (!liveTableEl) return;
    const afterRow = afterRowIndex >= 0 ? bodyRowsOf(liveTableEl)[afterRowIndex] : null;
    // afterRowIndex >= 0 names a SPECIFIC row that must still exist on the
    // live table; afterRowIndex === -1 deliberately produces a `null`
    // afterRow (the header-boundary/first-body-row case) and must NOT be
    // caught here. Same policy as performRowDrop()/runDeleteRow():
    // can't relocate it on the live table -> drop the gesture and say so,
    // never guess.
    if (afterRowIndex >= 0 && !afterRow) {
      showError(DROPPED_GESTURE_MESSAGE, null, null);
      return;
    }
    pageState.currentBurst.history.snap('insert-row-pre');
    insertRow(liveTableEl, afterRow);
    landInNewCell(liveTableEl, afterRowIndex + 2, 0);
    pageState.currentBurst.history.snap('insert-row');
    hideTableInsertBubbles();
    hideTableAddBars();
    hideTableGrips(); // same reasoning as onColInsertBubbleClick() above
  }
  rowInsertBubble.addEventListener('click', (e) => { e.stopPropagation(); onRowInsertBubbleClick(); });

  // The table the bubbles are currently positioned against, if any — set by
  // updateTableInsertBubbles() below, read back by the two click handlers
  // above (dataset carries WHICH boundary; this carries WHICH table).
  let hoveredInsertTableEl = null;

  // Recomputes bubble visibility/position from the latest throttled pointer
  // coordinates — called from the mousemove listener wired near the bottom
  // of client.js. `target` is whatever element was directly under the
  // pointer (Event#target) at those coordinates.
  function updateTableInsertBubbles(x, y, target) {
    const blockEl = target && target.closest && target.closest('.ed-block[data-block-type="table"]');
    // v3.3.0 F7: a raised bubble, and the row grip, are `position: fixed`
    // overlays on document.body painted OVER the very band that raises the
    // bubble — the bubble is centred on the boundary it offers and the row
    // grip straddles the table's left border — so a pointer reaching for a
    // bubble arrives on one of them and `target` stops being a table
    // descendant. Resolving the table from `target` alone then hides the
    // bubble the pointer is reaching for, the next mousemove finds a cell
    // again and raises it, and the bubble flickers along the whole
    // approach; whether it is up when the press lands comes down to where
    // the last move happened to fall. MEASURED on this repo's puppeteer,
    // walking the pointer horizontally across the row bubble's own band: the
    // mousemove targets alternated between the bubble and whatever is
    // painted under it, and the bubble went hidden on the alternating
    // events where the bubble itself was the target. So fall back to the table
    // this hover already resolved, and leave the proximity tests below to
    // decide visibility from x/y exactly as they do for any other pointer
    // position, rather than freezing whatever was last shown.
    //
    // The `.ed-block::before` corridor needs no entry here: it is a
    // pseudo-element OF the block, so a hit inside it reports the block as
    // `target` and the closest() above already matches (MEASURED at
    // x = tableLeft - 10: `DIV.ed-block`). That is why nothing in this fix
    // touches its `pointer-events`, which lib/md2doc.js documents as
    // deliberately absent — being hit-testable is what that corridor is for.
    // That "for" is this fix's hit-test above, not the corridor's ONLY job:
    // the same rule also carries the block's own ⠿/＋ gutter :hover reveal
    // (lib/md2doc.js's own comment on `.ed-block::before` — "deliberately
    // NOT pointer-events: none: that would stop it being hit-tested, which
    // is the entire mechanism"). This fix measured that the hit-test still
    // resolves to the block for the bubble; it did not re-measure whether
    // the gutter's hover reveal still behaves as before, so setting
    // `pointer-events: none` here to simplify the table-bubble case remains
    // untried, not merely undesirable.
    //
    // The COLUMN grip is deliberately absent from the list below: it is
    // anchored on the header cell's CENTRE while the column bubble's band
    // hugs that same cell's RIGHT edge. MEASURED on the fixture used to
    // drive this fix, the column grip spanned x [639.3, 667.3] while the
    // header cells' right edges sat at 894 and 1375.5 — the grip's rect
    // never reaches either band, so a guard for it here is one no test on
    // this fixture could hold down.
    let tableEl = blockEl ? blockContentEl(blockEl) : null;
    if (!tableEl && target && target.closest &&
      target.closest('.ed-tb-insert, .ed-te-grip-row')) {
      tableEl = hoveredInsertTableEl;
    }
    if (!tableEl || !tableEl.classList.contains('ed-wys-table')) {
      hideTableInsertBubbles();
      hoveredInsertTableEl = null;
      return;
    }
    hoveredInsertTableEl = tableEl;
    const tableRect = tableEl.getBoundingClientRect();
    const half = TB_BUBBLE_SIZE / 2;

    let colShown = false;
    const headerRow = headerRowOf(tableEl);
    if (headerRow && Math.abs(y - tableRect.top) <= TB_EDGE_PX) {
      const headerCells = Array.prototype.slice.call(headerRow.cells);
      for (let i = 0; i < headerCells.length; i++) {
        const r = headerCells[i].getBoundingClientRect();
        if (Math.abs(x - r.right) <= TB_EDGE_PX) {
          colInsertBubble.dataset.colIndex = String(i);
          colInsertBubble.style.left = (r.right - half) + 'px';
          colInsertBubble.style.top = (tableRect.top - half) + 'px';
          colInsertBubble.hidden = false;
          colShown = true;
          break;
        }
      }
    }
    if (!colShown) colInsertBubble.hidden = true;

    let rowShown = false;
    if (Math.abs(x - tableRect.left) <= TB_EDGE_PX) {
      const boundaries = [];
      if (headerRow) boundaries.push({ y: headerRow.getBoundingClientRect().bottom, afterRowIndex: -1 });
      bodyRowsOf(tableEl).forEach((row, i) => {
        boundaries.push({ y: row.getBoundingClientRect().bottom, afterRowIndex: i });
      });
      for (let i = 0; i < boundaries.length; i++) {
        if (Math.abs(y - boundaries[i].y) <= TB_EDGE_PX) {
          rowInsertBubble.dataset.afterRowIndex = String(boundaries[i].afterRowIndex);
          rowInsertBubble.style.left = (tableRect.left - half) + 'px';
          rowInsertBubble.style.top = (boundaries[i].y - half) + 'px';
          rowInsertBubble.hidden = false;
          rowShown = true;
          break;
        }
      }
    }
    if (!rowShown) rowInsertBubble.hidden = true;
  }

  return {
    colInsertBubble, rowInsertBubble, hideTableInsertBubbles, hideTableAddBars, placeTableAddBars, updateTableAddBars,
    appendTableRow, tableIdentityOf, ensureTableBurstOpen, armNewTableCells, landInNewCell, updateTableInsertBubbles,
    get addBarTableEl() { return addBarTableEl; },
  };
}

return { create };
});
