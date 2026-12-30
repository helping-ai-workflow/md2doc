'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageCellRange` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageCellRange = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// Several cells of a table selected at once: by dragging, by Shift+click and by
// Shift+arrows, drawn on the page, emptied, and marked bold or the like. The
// arithmetic is the pure lib/editor/cell-range.js; the clipboard is cell-clipboard.js.
//
// State read: currentBurst, tePointer.
// State written: nothing.
// Gives: cellRangeBurst, cellPointOf, cellAtPoint, showSelToolbarForCellRange, paintCellRange, setCellRange,
// clearCellRange, ensureFocusedCellBurst, beginCellRangeShiftClick, handleCellRangeKeydown, armCellDrag,
// updateCellDrag, endCellDrag, clearCellRangeContents, applyMarkToCellRange.
function create(page) {
  const {
    pageState, cellRangeLib, placeCaretAtSurfaceStart, clearNativeTextSelection, ensureBurst, snapBurstIfActive,
    colIndexOf, allRowsOf, closestMarkAncestor, wholeSelectionMark, unwrapElement, wrapRangeIn, trimRangeToText,
    hideSelToolbar, positionSelToolbar,
  } = page;

  // ── Table cell-range selection ───────────────────────────────────────────
  // Spec: docs/superpowers/specs/2026-09-24-editor-cell-range-design.md.
  // The range lives on the TABLE burst as row/column indices
  // (currentBurst.cellRange = { anchor: {r, c}, focus: {r, c} }), never as
  // cell nodes: undo/redo swap the table's innerHTML, and indices survive
  // that where nodes would not. A range over exactly one cell is no range.
  // The paint (.ed-cell-range) is stripped by burstBaselineHtml(), so it
  // never reaches a snapshot or a commit.

  function cellRangeBurst() {
    return pageState.currentBurst && pageState.currentBurst.blockType === 'table' && pageState.currentBurst.cellRange
      ? pageState.currentBurst : null;
  }

  function cellPointOf(cellEl) {
    const tableEl = cellEl && cellEl.closest('table');
    if (!tableEl) return null;
    const r = allRowsOf(tableEl).indexOf(cellEl.parentElement);
    return r < 0 ? null : { r: r, c: colIndexOf(cellEl) };
  }

  function cellAtPoint(tableEl, p) {
    const row = allRowsOf(tableEl)[p.r];
    return row ? (row.cells[Math.min(p.c, row.cells.length - 1)] || null) : null;
  }

  function cellRangeCells(burst) {
    const rect = cellRangeLib.normalize(burst.cellRange.anchor, burst.cellRange.focus);
    return cellRangeLib.cellsIn(rect).map((p) => cellAtPoint(burst.editEl, p)).filter(Boolean);
  }

  function unpaintCellRange(tableEl) {
    tableEl.classList.remove('ed-cell-range-active');
    Array.prototype.forEach.call(tableEl.querySelectorAll('.ed-cell-range'),
      (el) => el.classList.remove('ed-cell-range'));
  }

  // The toolbar is normally driven by a non-collapsed native selection; a
  // range keeps the native caret collapsed, so it is shown over the range.
  function showSelToolbarForCellRange() {
    const burst = cellRangeBurst();
    if (!burst) return;
    const cells = cellRangeCells(burst);
    if (!cells.length) return;
    const r = document.createRange();
    r.setStartBefore(cells[0]);
    r.setEndAfter(cells[cells.length - 1]);
    positionSelToolbar(r);
  }

  // Re-applies the paint from the state, clamping the state to the table
  // first (a structural undo can leave fewer rows or columns).
  function paintCellRange() {
    const burst = pageState.currentBurst && pageState.currentBurst.blockType === 'table' ? pageState.currentBurst : null;
    if (!burst) return;
    unpaintCellRange(burst.editEl);
    if (!burst.cellRange) return;
    const rows = allRowsOf(burst.editEl);
    if (!rows.length) { burst.cellRange = null; return; }
    const clampP = (p) => {
      const r = Math.max(0, Math.min(rows.length - 1, p.r));
      return { r: r, c: Math.max(0, Math.min(rows[r].cells.length - 1, p.c)) };
    };
    const anchor = clampP(burst.cellRange.anchor);
    const focus = clampP(burst.cellRange.focus);
    if (cellRangeLib.isSingle(anchor, focus)) { burst.cellRange = null; return; }
    burst.cellRange = { anchor: anchor, focus: focus };
    burst.editEl.classList.add('ed-cell-range-active');
    cellRangeCells(burst).forEach((el) => el.classList.add('ed-cell-range'));
    const focusCell = cellAtPoint(burst.editEl, focus);
    if (focusCell) {
      if (document.activeElement !== focusCell) focusCell.focus({ preventScroll: true });
      placeCaretAtSurfaceStart(focusCell);
    }
    showSelToolbarForCellRange();
  }

  function setCellRange(anchor, focus) {
    if (!pageState.currentBurst || pageState.currentBurst.blockType !== 'table' || !anchor || !focus) return;
    pageState.currentBurst.cellRange = { anchor: anchor, focus: focus };
    paintCellRange();
  }

  function clearCellRange() {
    const burst = pageState.currentBurst && pageState.currentBurst.blockType === 'table' ? pageState.currentBurst : null;
    if (!burst || !burst.cellRange) return;
    burst.cellRange = null;
    unpaintCellRange(burst.editEl);
    hideSelToolbar();
  }

  // v3.18.1 K13: the focused cell of `tableEl`, when its burst was resolved
  // without it losing focus, gets one again: a range is state of the burst, and
  // without it a drag or a Shift+click selected nothing.
  function ensureFocusedCellBurst(tableEl) {
    const a = document.activeElement;
    const cell = a && a.closest ? a.closest('.ed-wys-cell') : null;
    if (cell && cell.closest('table') === tableEl) ensureBurst(cell);
  }

  // Shift+click on another cell of the table whose burst is open. Shift+click
  // inside the active cell (with no range yet) stays a native text selection.
  function beginCellRangeShiftClick(e) {
    const cellEl = e.target.closest && e.target.closest('.ed-wys-cell');
    if (!cellEl) return false;
    const tableEl = cellEl.closest('table');
    ensureFocusedCellBurst(tableEl); // v3.18.1 K13
    const burst = pageState.currentBurst;
    if (!burst || burst.blockType !== 'table' || burst.editEl !== tableEl) return false;
    const base = burst.cellRange ? burst.cellRange.anchor
      : (burst.activeCellEl ? cellPointOf(burst.activeCellEl) : null);
    const target = cellPointOf(cellEl);
    if (!base || !target) return false;
    if (!burst.cellRange && cellRangeLib.isSingle(base, target)) return false;
    e.preventDefault();
    clearNativeTextSelection();
    setCellRange(base, target);
    return true;
  }

  // Keys while a range stands. True = handled (the caller returns).
  function handleCellRangeKeydown(e, cellEl) {
    const plain = !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
    // Tab / Enter move or edit at the caret, not over the range: clear it and
    // let the key take its ordinary path. A range left standing would make
    // the next keystroke clear the RANGE and land in its focus cell.
    if (e.key === 'Tab' || e.key === 'Enter') { clearCellRange(); return false; }
    if (e.key === 'Escape') { e.preventDefault(); clearCellRange(); return true; }
    if (plain && /^Arrow(Up|Down|Left|Right)$/.test(e.key)) {
      e.preventDefault();
      clearCellRange();
      return true;
    }
    const RANGE_MARK_KEYS = { b: 'STRONG', i: 'EM', u: 'U' };
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && RANGE_MARK_KEYS[e.key.toLowerCase()]) {
      e.preventDefault();
      applyMarkToCellRange(RANGE_MARK_KEYS[e.key.toLowerCase()]);
      return true;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      clearCellRangeContents('range-clear');
      paintCellRange();
      return true;
    }
    // A printable character: clear the range, collapse to the focus cell and
    // let the browser insert the character there (no preventDefault).
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing) {
      const burst = cellRangeBurst();
      const focusCell = cellAtPoint(burst.editEl, burst.cellRange.focus);
      clearCellRangeContents('range-type', false);
      clearCellRange();
      if (focusCell) { focusCell.focus({ preventScroll: true }); placeCaretAtSurfaceStart(focusCell); }
      return true;
    }
    const SHIFT_DIR = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
    if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && SHIFT_DIR[e.key]) {
      e.preventDefault();
      const burst = cellRangeBurst();
      const rows = allRowsOf(burst.editEl);
      const focus = cellRangeLib.step(burst.cellRange.focus, SHIFT_DIR[e.key],
        rows.length, rows[0].cells.length);
      setCellRange(burst.cellRange.anchor, focus);
      if (!cellRangeBurst()) hideSelToolbar();
      return true;
    }
    return false;
  }

  // Drag across cells. Armed on every press on a cell body (grips are
  // chrome: hitTestGrip() runs first and the pointerdown returns before
  // this). While the pointer stays in the origin cell the native text
  // selection is untouched; entering another cell of the SAME table starts
  // the range. Outside the table the block-selection drag owns the gesture.
  let cellDrag = null;

  function armCellDrag(e) {
    const cellEl = e.target.closest && e.target.closest('.ed-wys-cell');
    cellDrag = cellEl
      ? { pointerId: e.pointerId, originCell: cellEl, tableEl: cellEl.closest('table'), active: false }
      : null;
  }

  function updateCellDrag(e) {
    if (!cellDrag || e.pointerId !== cellDrag.pointerId || pageState.tePointer) return;
    if (typeof e.buttons === 'number' && e.buttons === 0) { cellDrag = null; return; }
    const overEl = document.elementFromPoint(e.clientX, e.clientY);
    const overCell = overEl && overEl.closest && overEl.closest('.ed-wys-cell');
    if (!overCell || overCell.closest('table') !== cellDrag.tableEl) return;
    if (!cellDrag.active && overCell === cellDrag.originCell) return;
    ensureFocusedCellBurst(cellDrag.tableEl); // v3.18.1 K13
    const burst = pageState.currentBurst;
    if (!burst || burst.blockType !== 'table' || burst.editEl !== cellDrag.tableEl) return;
    cellDrag.active = true;
    e.preventDefault();
    clearNativeTextSelection();
    setCellRange(cellPointOf(cellDrag.originCell), cellPointOf(overCell));
  }

  function endCellDrag() {
    const st = cellDrag;
    cellDrag = null;
    // mouseup can leave a native selection behind; re-collapse onto the focus cell.
    if (st && st.active) paintCellRange();
  }

  // Empties every cell in the range as ONE burst-history step. Typing over
  // a range passes `snapAfter` false: the clear and the character typed into
  // the focus cell then land in the same step (the typing debounce snaps
  // them together), so one Ctrl+Z undoes both.
  function clearCellRangeContents(reason, snapAfter) {
    const burst = cellRangeBurst();
    if (!burst) return;
    snapBurstIfActive(burst.editEl, reason + '-pre');
    cellRangeCells(burst).forEach((el) => { el.innerHTML = ''; });
    if (snapAfter !== false) snapBurstIfActive(burst.editEl, reason);
  }

  // A mark over a range applies to each cell's WHOLE content. The state is
  // "every non-empty cell is wholly inside `tag`": true removes it from every
  // cell, false wraps every cell (after unwrapping partial marks, so no
  // nesting). Empty cells are skipped.
  function applyMarkToCellRange(tag) {
    const burst = cellRangeBurst();
    if (!burst) return;
    const cells = cellRangeCells(burst).filter((el) => el.textContent.trim() !== '');
    if (!cells.length) return;
    const wholly = (cell) => {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.data.trim() && !closestMarkAncestor(n, tag, cell)) return false;
      }
      return true;
    };
    const on = !cells.every(wholly);
    snapBurstIfActive(burst.editEl, 'range-mark-pre');
    cells.forEach((cell) => {
      Array.prototype.slice.call(cell.querySelectorAll(tag.toLowerCase()))
        .forEach((m) => unwrapElement(m));
      if (on) {
        // Trimmed to the text, as applyMarkToggle() does: a mark closing
        // after a space (`**a **`) is not a closing delimiter in markdown.
        const r = document.createRange();
        r.selectNodeContents(cell);
        if (trimRangeToText(r)) {
          // v3.17.8 D2 (final review I2): a cell whose text is one code span
          // (a signal-name column) trims to the code's own text node, and the
          // wrap landed inside the <code>, which the save drops. The mark goes
          // around the code instead (`**`b`**`), as it goes around every other
          // cell's text.
          const code = tag !== 'CODE' ? wholeSelectionMark(r, 'CODE', cell) : null;
          if (code) r.selectNode(code);
          wrapRangeIn(r, tag, cell);
        }
      }
    });
    snapBurstIfActive(burst.editEl, 'range-mark');
    paintCellRange();
  }

  return {
    cellRangeBurst, cellPointOf, cellAtPoint, showSelToolbarForCellRange, paintCellRange, setCellRange,
    clearCellRange, ensureFocusedCellBurst, beginCellRangeShiftClick, handleCellRangeKeydown, armCellDrag,
    updateCellDrag, endCellDrag, clearCellRangeContents, applyMarkToCellRange,
  };
}

return { create };
});
