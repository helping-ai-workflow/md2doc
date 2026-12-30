'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageTableGrid` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageTableGrid = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// A table's rows and columns on the page: found, inserted, deleted, a column's
// alignment read and set. Bare DOM steps; whoever calls them opens the burst they
// belong to, takes its snapshot and moves the caret.
//
// State read: nothing.
// State written: nothing.
// Gives: colIndexOf, headerRowOf, bodyRowsOf, allRowsOf, insertRow, deleteRow, insertColumn, deleteColumn,
// cellStyleAlign, setColumnAlign, columnAlignOf.
function create(page) {
  const {} = page;

  // ── Table structure ops (row/col add/del, alignment) ────────────────────
  // DOM only, whichever control asks: the ＋ buttons (table-insert.js) insert,
  // the column / row menu (table-edge.js) inserts, deletes and sets the alignment.
  //
  // Column index is read via the real DOM's native `<tr>.cells` (this file
  // — unlike table-md.js's node-stub-constrained walk — has always used
  // real DOM APIs). Alignment is READ from the HEADER cell only
  // (columnAlignOf(), which the menu's aria-pressed follows), but applied to
  // every cell (th+td) in the column: table-md.js's serializeTable() reads alignment from the header
  // row alone (documented "column-uniform assumption" in that file), so
  // leaving body cells out of sync here would silently diverge from what
  // gets committed — see setColumnAlign() below.
  function colIndexOf(cellEl) {
    return Array.prototype.indexOf.call(cellEl.parentElement.cells, cellEl);
  }

  function headerRowOf(tableEl) {
    return tableEl.tHead ? tableEl.tHead.rows[0] : null;
  }

  function bodyRowsOf(tableEl) {
    const tbody = tableEl.tBodies[0];
    return tbody ? Array.prototype.slice.call(tbody.rows) : [];
  }

  // All rows (header first, then body, in document order) — every row/col
  // structural op below walks this list so header + body cells stay in
  // lockstep column-for-column.
  function allRowsOf(tableEl) {
    const header = headerRowOf(tableEl);
    return (header ? [header] : []).concat(bodyRowsOf(tableEl));
  }

  // Inserts a new, empty body row directly after `afterRow` — or as the
  // FIRST body row when `afterRow` is the header (or there is no body yet):
  // there is no "row before the header" to insert after, so a header-
  // adjacent ＋ boundary falls through to this same first-body-row
  // placement (this is exactly why the hover-insert bubble (table-insert.js) treats the
  // header's own bottom edge as its own boundary, `afterRowIndex: -1`).
  function insertRow(tableEl, afterRow) {
    const colCount = headerRowOf(tableEl) ? headerRowOf(tableEl).cells.length : 0;
    const tbody = tableEl.tBodies[0];
    const newRow = document.createElement('tr');
    for (let i = 0; i < colCount; i++) newRow.appendChild(document.createElement('td'));
    if (afterRow && afterRow.parentElement === tbody) {
      afterRow.parentElement.insertBefore(newRow, afterRow.nextSibling);
    } else if (tbody) {
      tbody.insertBefore(newRow, tbody.firstChild);
    }
  }

  function deleteRow(rowEl) {
    if (rowEl && rowEl.parentElement) rowEl.parentElement.removeChild(rowEl);
  }

  // Inserts a new, empty cell (th in the header row, td everywhere else) at
  // `colIndex + 1` in EVERY row — never just the focused row — so the table
  // stays rectangular (every row the same cell count), a precondition
  // table-md.js's column-uniform alignment reading (and this file's own
  // colIndexOf()) both assume. v3.15.0 T7: `colIndex === -1` inserts before
  // the first column (左側插入欄 on column 0); any other index that names no
  // cell still appends at the end, as before.
  function insertColumn(tableEl, colIndex) {
    allRowsOf(tableEl).forEach((row) => {
      const isHeader = row === headerRowOf(tableEl);
      const cell = document.createElement(isHeader ? 'th' : 'td');
      // 新欄是空的，narrow 與空儲存格一致；classifyColumns() 是 render 時
      // 的啟發式，編輯器無法重跑，下一次 commit 全量重繪時才會重算。
      cell.className = 'cell-narrow';
      if (colIndex === -1) { row.insertBefore(cell, row.cells[0] || null); return; }
      const ref = row.cells[colIndex];
      row.insertBefore(cell, ref ? ref.nextSibling : null);
    });
    const cg = tableEl.querySelector('colgroup');
    if (cg) {
      const col = document.createElement('col');
      col.className = 'col-narrow';
      if (colIndex === -1) { cg.insertBefore(col, cg.firstChild); return; }
      const ref = cg.children[colIndex];
      cg.insertBefore(col, ref ? ref.nextSibling : null);
    }
  }

  function deleteColumn(tableEl, colIndex) {
    allRowsOf(tableEl).forEach((row) => {
      const cell = row.cells[colIndex];
      if (cell) row.removeChild(cell);
    });
    const cg = tableEl.querySelector('colgroup');
    if (cg && cg.children[colIndex]) cg.removeChild(cg.children[colIndex]);
  }

  // Mirrors table-md.js's own cellAlign() (that file can't require this one
  // — node-test-constrained to childNodes/getAttribute only — so the tiny
  // regex is duplicated rather than shared; keep both in sync if the style
  // form ever changes).
  function cellStyleAlign(cell) {
    const style = cell.getAttribute('style');
    if (!style) return null;
    const m = /text-align\s*:\s*(left|right|center)/.exec(style);
    return m ? m[1] : null;
  }

  // v3.15.0 T7 (D18): the column menu's 靠左 / 置中 / 靠右 set the alignment
  // directly — it replaced the left → center → right cycle of the old single
  // button. Written on every cell of the column (see the section comment
  // above for why not the header alone). There is still no way back to the
  // unset GFM `---` from the menu.
  function setColumnAlign(tableEl, colIndex, align) {
    allRowsOf(tableEl).forEach((row) => {
      const cell = row.cells[colIndex];
      if (cell) cell.setAttribute('style', 'text-align:' + align);
    });
  }

  // The header cell's alignment, the one table-md.js serialises; null when
  // the column has none.
  function columnAlignOf(tableEl, colIndex) {
    const headerRow = headerRowOf(tableEl);
    const headerCell = headerRow ? headerRow.cells[colIndex] : null;
    return headerCell ? cellStyleAlign(headerCell) : null;
  }

  return {
    colIndexOf, headerRowOf, bodyRowsOf, allRowsOf, insertRow, deleteRow, insertColumn, deleteColumn, cellStyleAlign,
    setColumnAlign, columnAlignOf,
  };
}

return { create };
});
