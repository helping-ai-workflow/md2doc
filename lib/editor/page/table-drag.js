'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageTableDrag` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageTableDrag = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// A row or a column dragged by its grip: the line where it would land, the drop, and
// the ways the drag is called off. The listeners that drive it, and tePointer (the
// press itself), are in client.js.
//
// State read: currentBurst.
// State written: suppressTableFocusout, tePointer, selToolbarEditEl.
// Gives: teDropIndicator, updateDropIndicator, updateColDropIndicator, releaseTeCapture, cancelTeDrag,
// performRowDrop, performColDrop.
function create(page) {
  const {
    pageState, placeCaretAtEnd, tableCellsOf, colIndexOf, headerRowOf, bodyRowsOf, allRowsOf, cellStyleAlign,
    ensureTableBurstOpen, armNewTableCells, rowGrip, colGrip, hideTableEdgeMenu, hideTableGrips,
  } = page;

  // The singleton drop-indicator line shown while dragging a row (never one
  // per boundary — same Global Constraint as the hover-insert bubbles /
  // edge menu).
  const teDropIndicator = document.createElement('div');
  teDropIndicator.className = 'ed-te-drop-indicator';
  teDropIndicator.hidden = true;
  document.body.appendChild(teDropIndicator);

  // Nearest row-drop target for `clientY` — a discriminated union:
  // {mode:'above-header', y} | {mode:'before-row', rowIndex, y} |
  // {mode:'append', y}. `rowIndex` is an ordinal into allRowsOf(). The
  // header row is now itself a candidate boundary (spec §4.6: the first row
  // of a markdown table IS its header, so promoting any row to first place
  // has to go through an explicit "above the header" target) — `<=` on the
  // header's own midline gives "released exactly on the header's centre" an
  // unambiguous home in `above-header` rather than leaving it to float
  // between two branches.
  //
  // spec §4.6：`<=` 讓「釋放點恰在表頭正中央」有明確歸屬（above-header）。
  // 既有那條綠測試釋放在表頭列的 bottom，落在 FALSE 側，仍走下面的
  // body 中線鏈、仍得 3,1,2，因此不需要改它的期望值。
  function nearestRowDropTarget(tableEl, clientY) {
    const headerRow = headerRowOf(tableEl);
    if (headerRow) {
      const hr = headerRow.getBoundingClientRect();
      if (clientY <= hr.top + hr.height / 2) return { mode: 'above-header', y: hr.top };
    }
    const all = allRowsOf(tableEl);
    const rows = bodyRowsOf(tableEl);
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i].getBoundingClientRect();
      if (clientY < r.top + r.height / 2) {
        return { mode: 'before-row', rowIndex: all.indexOf(rows[i]), y: r.top };
      }
    }
    const last = rows[rows.length - 1];
    const y = last ? last.getBoundingClientRect().bottom
      : (headerRow ? headerRow.getBoundingClientRect().bottom : tableEl.getBoundingClientRect().top);
    return { mode: 'append', y };
  }

  function updateDropIndicator(clientY) {
    const tableEl = pageState.tePointer.hit.tableEl;
    const target = nearestRowDropTarget(tableEl, clientY);
    pageState.tePointer.dropTarget = target;
    const tableRect = tableEl.getBoundingClientRect();
    teDropIndicator.style.left = tableRect.left + 'px';
    teDropIndicator.style.width = tableRect.width + 'px';
    teDropIndicator.style.top = (target.y - 1) + 'px';
    // The indicator is a shared singleton with the COLUMN drop indicator
    // (updateColDropIndicator() below), which drives a vertical line and
    // therefore sets `height` itself — a row drag must write its own back
    // every time or a prior column drag's height would leak into this one.
    teDropIndicator.style.height = '3px';
  }

  // Column-drop counterpart of updateDropIndicator() above: a vertical line
  // spanning the table's full height at the nearest column boundary, rather
  // than a horizontal line spanning its width.
  function updateColDropIndicator(clientX) {
    const tableEl = pageState.tePointer.hit.tableEl;
    const target = nearestColDropTarget(tableEl, clientX);
    pageState.tePointer.dropTarget = target;
    const tableRect = tableEl.getBoundingClientRect();
    teDropIndicator.style.left = (target.x - 1) + 'px';
    teDropIndicator.style.width = '3px';
    teDropIndicator.style.top = tableRect.top + 'px';
    teDropIndicator.style.height = tableRect.height + 'px';
  }

  // Review fix (Critical): best-effort releasePointerCapture() — a no-op
  // (wrapped in try/catch) when the browser already auto-released it (the
  // normal case on a clean pointerup/pointercancel) or `captureEl` got
  // detached from the document in the meantime (e.g. a burst resolution
  // mid-gesture). Shared by cancelTeDrag() and the pointerup handler (client.js)
  // so capture is released on every exit path, not just the happy one.
  function releaseTeCapture(st) {
    if (st && st.captureEl && typeof st.captureEl.releasePointerCapture === 'function') {
      try { st.captureEl.releasePointerCapture(st.pointerId); } catch (err) { /* already released/detached — fine */ }
    }
  }

  // Unconditional cleanup of the in-flight edge-zone gesture — called from
  // FIVE places: Esc-during-drag (a distinct gesture from Esc-reverts-burst
  // — see handleTableCellKeydown(), which owns Escape for a focused
  // cell; the global keydown listener in client.js intercepts Escape BEFORE that
  // branch whenever a drag is actually in flight), the new `pointercancel`
  // and window `blur` listeners there (review fix, Critical — see their own
  // comments), a DEFENSIVE clear at the top of the `pointerdown` listener
  // there (in case a PRIOR gesture's pointerup/pointercancel never reached
  // us at all — same hazard), and every table-burst-end path
  // (rerenderAll()/resolveBurst()/revertTableBurstAndEnd()/
  // tableBurstUndo()/tableBurstRedo()).
  //
  // Review fix (Important): the null-out is unconditional on `tePointer`
  // being set — NOT gated on `.dragging` (the original bug: a burst
  // resolution landing during the pressed-but-pre-threshold window used to
  // leave `tePointer` referencing a row/table that innerHTML/rerenderAll()
  // was about to detach, since this returned early for a non-dragging
  // gesture). No mutation ever happens here either way — a pre-threshold
  // press never moved the row, and an in-flight drag only ever moved the
  // INDICATOR line, never the row itself (see performRowDrop(), the only
  // place that actually calls insertBefore()) — so there's nothing to
  // revert regardless of which state this was called from.
  function cancelTeDrag() {
    if (!pageState.tePointer) return;
    releaseTeCapture(pageState.tePointer);
    if (pageState.tePointer.dragging && pageState.tePointer.hit && pageState.tePointer.hit.rowEl) {
      const draggedRowEl = pageState.tePointer.hit.rowEl;
      draggedRowEl.classList.remove('ed-te-row-dragging');
      // classList.add() CREATED the attribute on a renderer-emitted `<tr>`
      // (marked's table renderer emits rows with no class at all), and
      // classList.remove() leaves `class=""` behind rather than dropping
      // it. That residue is a real innerHTML diff, so resolveBurst()'s
      // zero-edit guard (`burst.editEl.innerHTML === burst.original`) would
      // see "edited" for a gesture that changed nothing and canonically
      // rewrite a hand-padded table. Drop the attribute when it went empty.
      if (!draggedRowEl.className) draggedRowEl.removeAttribute('class');
    }
    // Either grip may still be wearing its "active drag handle" visual (see
    // the pointermove listener in client.js) — strip both unconditionally, same
    // belt-and-braces reasoning as the `ed-te-row-dragging` removal above.
    rowGrip.classList.remove('ed-te-grip-dragging');
    colGrip.classList.remove('ed-te-grip-dragging');
    teDropIndicator.hidden = true;
    pageState.tePointer = null;
  }

  // 對齊是**欄**屬性（分隔列由表頭 cells 的 style 合成），所以重建前先讀
  // 出來、重建後套回新的表頭列。只在 align 非 null 時寫，否則會把原本
  // 沒有 style 的欄寫成 ':---'（spec §4.6 的 attribute-byte 冪等要求）。
  function columnAlignsOf(tableEl) {
    const headerRow = headerRowOf(tableEl);
    if (!headerRow) return [];
    return Array.prototype.slice.call(headerRow.cells).map(cellStyleAlign);
  }

  // TH ↔ TD 改名。tag 已經正確就原樣返回——**不重造**，否則屬性落地順序
  // 會與 armEditables() 不同，innerHTML 隨之改變，於是「原地放回」也會
  // 被 zero-edit guard 判定為有編輯而 commit（整表 canonical 重寫）。
  //
  // 需要重造時，屬性一律照 cell.attributes 的**原順序**逐一複製，不做任何
  // 特例、也不對「當初是怎麼 arm 的」做任何假設：重造出來的 cell 屬性序列
  // 與原本那顆逐字相同，byte-identity 要的就只是這個。
  //
  // 之所以不能寫死順序（連「contenteditable 一律擺最後」都不行）：arm 當下
  // 的順序**逐欄不同**，取決於 classifyColumns()（lib/md2doc.js）給那一欄的
  // 等級。col-narrow / col-prose 的 cell renderer 會給 class，armEditables()
  // 再把 contenteditable 接在後面 → `class, style, contenteditable`；但
  // col-default 的 cell renderer **完全不給 class**，於是
  // setAttribute('contenteditable') 先落地、classList.add('ed-wys-cell') 才
  // 把 class 建出來 → `style, contenteditable, class`。任何固定順序都會弄壞
  // 其中一種，讓「拖下去再拖回來」列序還原、位元卻沒還原，觸發整表
  // canonical 重寫。逐字複製對三種等級同時成立。
  function retagCell(cell, tagName) {
    if (cell.nodeName === tagName) return cell;
    const next = document.createElement(tagName.toLowerCase());
    Array.prototype.slice.call(cell.attributes).forEach((attr) => {
      next.setAttribute(attr.name, attr.value);
    });
    while (cell.firstChild) next.appendChild(cell.firstChild);
    cell.parentElement.replaceChild(next, cell);
    return next;
  }

  // 依 orderedRows 重建 thead/tbody：第一列進 thead（cells 轉 th），其餘
  // 進 tbody（cells 轉 td）。不變式「thead 恰有一列」由此保證。
  function rebuildTableSections(tableEl, orderedRows, aligns) {
    const thead = tableEl.tHead;
    const tbody = tableEl.tBodies[0];
    if (!thead || !tbody || orderedRows.length === 0) return;
    orderedRows.forEach((row, i) => {
      const wantTag = i === 0 ? 'TH' : 'TD';
      Array.prototype.slice.call(row.cells).forEach((cell) => retagCell(cell, wantTag));
      (i === 0 ? thead : tbody).appendChild(row);
    });
    const newHeader = orderedRows[0];
    aligns.forEach((align, i) => {
      const cell = newHeader.cells[i];
      if (cell && align) cell.setAttribute('style', 'text-align:' + align);
    });
  }

  // 重建必然 detach 持有焦點的儲存格；focusout 被 suppressTableFocusout
  // 吃掉之後沒有人會把焦點放回去，document.activeElement 會落到 <body>，
  // 於是 keydown 走不到 handleTableCellKeydown，Ctrl+Z 會落到全域 undo()
  // 而先 commit 再退。用序位重新解析目標格並真的 focus。
  // v3.4.0 §2 (measured, not guessed — see the two call sites' own comment
  // below for the full chain): by the time this runs, BOTH callers' drags
  // already have SOME cell focused — either the burst was already open
  // (the user had genuinely clicked/edited a cell themselves;
  // ensureTableBurstOpen() early-returns without calling focus() at all in
  // that case) or ensureTableBurstOpen() just opened a fresh one via its
  // own `forDrag` branch (which DOES call focus(), on the first body
  // cell). Either way, a plain focus() here was re-focusing that SAME cell
  // a second time — a stack-traced probe caught exactly that: two focus()
  // calls on the identical element, the second one (this one) with no
  // options, immediately followed by the page scrolling. `preventScroll`
  // stops that second, redundant scroll without changing which cell ends
  // up focused.
  // v3.4.0 §2: `cellIndex < 0`'s fallback used to be `cells[0]` — the
  // header cell — inherited from before this function had a `forDrag`-style
  // "avoid the header" policy anywhere. It stayed reachable in theory (a
  // negative index means "no cell to re-resolve"), but the row/col-drop
  // stale-index defect fixed below (both call sites now re-resolve against
  // a rebuild-stable coordinate rather than a cell reference/ordinal that
  // may have moved) removes every realistic path that could still produce
  // one here: a drag never deletes the active row/cell, only reorders it,
  // so a valid `activeCellEl` captured before the drop always resolves to
  // SOME live cell afterward. Changed anyway, defensively, since both of
  // this function's only two callers are drag paths (same fact the
  // `forDrag` policy (table-insert.js) is built on): prefer the first BODY cell over
  // the header, same as `ensureTableBurstOpen()`'s own `forDrag` pick — a
  // drag landing on the header is exactly the symptom this whole task
  // fixed, so a fallback that still could is worth closing even if nothing
  // currently reaches it. Falls through to `cells[0]` only when the table
  // has no body row at all; `if (!cell) return` below still means "don't
  // focus anything" for the fully-empty case, covering that alternative
  // too.
  function restoreTableFocus(tableEl, cellIndex) {
    const cells = tableCellsOf(tableEl);
    const cell = cellIndex >= 0
      ? cells[Math.min(cellIndex, cells.length - 1)]
      : (cells.find((c) => c.tagName !== 'TH') || cells[0]);
    if (!cell) return;
    if (pageState.currentBurst && pageState.currentBurst.blockType === 'table') pageState.currentBurst.activeCellEl = cell;
    pageState.selToolbarEditEl = cell;
    cell.focus({ preventScroll: true });
    placeCaretAtEnd(cell);
  }

  async function performRowDrop(tableEl, rowEl, dropTarget) {
    // rowEl/dropTarget 都是 pointerdown/拖曳期間抓的；ensureTableBurstOpen()
    // 可能 resolve 掉別的 block 的 dirty burst 並換掉整片 .content，所以
    // 先轉成 allRowsOf() 的 ordinal，之後在 live table 上重新定位。
    const rowIndex = allRowsOf(tableEl).indexOf(rowEl);
    // v3.4.0 §2: `forDrag=true` — see ensureTableBurstOpen()'s own comment.
    // A row drag never had a focused cell of its own, so if this call is
    // the one that opens the burst, it must neither scroll the page nor
    // land on the header cell.
    const liveTableEl = await ensureTableBurstOpen(tableEl, true);
    if (!liveTableEl) return;
    // A header-only table has nowhere to move its one row to.
    if (!bodyRowsOf(liveTableEl).length) return;
    const liveRows = allRowsOf(liveTableEl);
    if (rowIndex < 0 || !liveRows[rowIndex]) return;

    let toIndex;
    if (dropTarget.mode === 'above-header') toIndex = 0;
    else if (dropTarget.mode === 'append') toIndex = liveRows.length;
    else toIndex = dropTarget.rowIndex;

    const order = liveRows.slice();
    const moved = order.splice(rowIndex, 1)[0];
    order.splice(toIndex > rowIndex ? toIndex - 1 : toIndex, 0, moved);
    if (order.every((row, i) => row === liveRows[i])) return; // 原地放回：不動 DOM、不 snap

    pageState.currentBurst.history.snap('drag-row-pre');
    const aligns = columnAlignsOf(liveTableEl);
    // 重排不重建 <tr>，但 retagCell() 會換掉跨越表頭邊界的儲存格，而且 cell 的
    // 序位會變；「列＋欄」在重排前後都穩，所以記下這兩個，重排後再找回同一格。
    // 游標已脫離文件的儲存格沒有 parentElement，先用 contains() 擋掉。
    const activeCellBefore = (pageState.currentBurst && pageState.currentBurst.activeCellEl &&
      document.body.contains(pageState.currentBurst.activeCellEl)) ? pageState.currentBurst.activeCellEl : null;
    const activeRowEl = activeCellBefore ? activeCellBefore.parentElement : null;
    const activeColIdx = activeCellBefore ? colIndexOf(activeCellBefore) : -1;
    pageState.suppressTableFocusout = true;
    try {
      rebuildTableSections(liveTableEl, order, aligns);
    } finally {
      pageState.suppressTableFocusout = false;
    }
    armNewTableCells(liveTableEl);
    const restoredCell = (activeRowEl && activeColIdx >= 0) ? activeRowEl.cells[activeColIdx] : null;
    const activeIndex = restoredCell ? tableCellsOf(liveTableEl).indexOf(restoredCell) : -1;
    restoreTableFocus(liveTableEl, activeIndex);
    // 插入路徑早就這樣做了，drop 路徑一直沒有：不清的話 grip 還釘在舊
    // 座標、teMenuColIndex 指向已經換位的欄。
    hideTableGrips();
    hideTableEdgeMenu();
    // 一律 snap（去重交給 history 自己）。舊碼用 nextSibling 比對判斷
    // 「有沒有動」，對「第一列與唯一 body 列對調」永遠回 false。
    pageState.currentBurst.history.snap('drag-row');
  }

  // 欄落點：以表頭各 cell 的中線決定要插到哪個 ordinal 之前。
  function nearestColDropTarget(tableEl, clientX) {
    const headerRow = headerRowOf(tableEl);
    if (!headerRow) return { index: 0, x: tableEl.getBoundingClientRect().left };
    const cells = Array.prototype.slice.call(headerRow.cells);
    for (let i = 0; i < cells.length; i++) {
      const r = cells[i].getBoundingClientRect();
      if (clientX < r.left + r.width / 2) return { index: i, x: r.left };
    }
    const last = cells[cells.length - 1].getBoundingClientRect();
    return { index: cells.length, x: last.right };
  }

  // <colgroup> 決定欄寬，且編輯器至今從沒碰過它；不跟著搬的話欄寬會錯位，
  // 而 table-md.js 不看 colgroup ⇒ 純 markdown 斷言抓不到這個 bug。
  function reorderColgroup(tableEl, fromIndex, toIndex) {
    const cg = tableEl.querySelector('colgroup');
    if (!cg) return;
    const cols = Array.prototype.slice.call(cg.children);
    if (!cols[fromIndex]) return;
    const moved = cols.splice(fromIndex, 1)[0];
    cols.splice(toIndex > fromIndex ? toIndex - 1 : toIndex, 0, moved);
    cols.forEach((c) => cg.appendChild(c));
  }

  async function performColDrop(tableEl, fromIndex, toIndex) {
    // v3.4.0 §2: `forDrag=true` — same reasoning as performRowDrop() above.
    const liveTableEl = await ensureTableBurstOpen(tableEl, true);
    if (!liveTableEl) return;
    if (toIndex === fromIndex || toIndex === fromIndex + 1) return; // 原地放回
    // 短列必須讓整個操作放棄，不能只跳過那一列（final review M4）：原本
    // `if (!moved) return;` 在 forEach 裡面，短列會被略過、其他列照搬 —— 結果
    // 是欄位彼此錯位，而每一列的 cell 數量都跟原本一樣，ragged-table guard
    // 看不出任何異常。寧可整個不動。
    const dropRows = allRowsOf(liveTableEl);
    if (!dropRows.length || dropRows.some((row) => !row.cells[fromIndex])) return;
    pageState.currentBurst.history.snap('drag-col-pre');
    pageState.suppressTableFocusout = true;
    try {
      dropRows.forEach((row) => {
        const cells = Array.prototype.slice.call(row.cells);
        const moved = cells.splice(fromIndex, 1)[0];
        cells.splice(toIndex > fromIndex ? toIndex - 1 : toIndex, 0, moved);
        cells.forEach((c) => row.appendChild(c));
      });
      reorderColgroup(liveTableEl, fromIndex, toIndex);
    } finally {
      pageState.suppressTableFocusout = false;
    }
    // v3.4.0 §2（量出來的，不是猜的——完整說明見 performRowDrop() 對應處的
    // 同一段註解）：這裡曾經寫過 `if (activeIndex >= 0) restoreTableFocus(...)`，
    // 想靠 index 擋掉這次呼叫，但 `activeIndex` 在這裡結構上永遠 >= 0
    // （ensureTableBurstOpen() 只有在 currentBurst 確實是這個表格時才回傳
    // 非 null，而 currentBurst.activeCellEl 在 startTableBurst() 建立
    // currentBurst 的同一個賦值式裡就一定被設好）——這條路走不通，不要
    // 再試。真正的捲動來源是 restoreTableFocus() 自己那次 focus()，修法
    // 落在它自己身上（`{ preventScroll: true }`），這裡維持無條件呼叫。
    //
    // 另一個既存缺陷，跟列拖曳同根、但失效方式不同（欄重排動的是「同一列
    // 裡 cell 的順序」，不是列本身）：這裡原本也是在上面重排「之前」用
    // `tableCellsOf(liveTableEl).indexOf(currentBurst.activeCellEl)` 算
    // `activeIndex`，重排之後才用——欄一旦搬過，每一列裡 cell 的順序都變
    // 了，`tableCellsOf()`（跨全表攤平）算出來的序位一樣是舊的。用同一支
    // 探針量過：欄重排的 forEach 是 `row.appendChild(c)`，對已經是那個
    // row 子節點的 cell 只是搬動、從不建立新節點（跟列拖曳的 retagCell()
    // 不同，欄拖曳完全不牽涉 TH／TD 轉換），所以不需要「列＋欄」那組座標
    // ——重排後直接用同一顆 `currentBurst.activeCellEl` 物件重算一次
    // indexOf() 就對了，物件本身沒被換過。
    const activeIndex = (pageState.currentBurst && pageState.currentBurst.activeCellEl)
      ? tableCellsOf(liveTableEl).indexOf(pageState.currentBurst.activeCellEl) : -1;
    restoreTableFocus(liveTableEl, activeIndex);
    hideTableGrips();
    hideTableEdgeMenu();
    pageState.currentBurst.history.snap('drag-col');
  }

  return {
    teDropIndicator, updateDropIndicator, updateColDropIndicator, releaseTeCapture, cancelTeDrag, performRowDrop,
    performColDrop,
  };
}

return { create };
});
