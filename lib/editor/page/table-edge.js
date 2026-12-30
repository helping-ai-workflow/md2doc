'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageTableEdge` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageTableEdge = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The grips on a table's edge, one for the row and one for the column under the
// pointer, and the menu a click on one opens: insert, delete, align. Dragging a
// grip is table-drag.js.
//
// State read: currentBurst.
// State written: nothing.
// Gives: TE_DRAG_THRESHOLD_PX, hideTableEdgeMenu, teEdgeMenu, teMenuKeydown, showColumnMenu, showRowMenu, rowGrip,
// colGrip, hideTableGrips, updateTableEdgeGrips, hitTestGrip, teMenuKind, teMenuTableEl, teMenuColIndex, teMenuRowEl,
// teHighlightEls, suppressEdgeMenuAutoHide, gripRowTableEl, gripRowEl, gripColTableEl.
function create(page) {
  const {
    pageState, showError, showNotice, placeCaretAtEnd, DROPPED_GESTURE_MESSAGE, blockContentEl, gripDotsHtml,
    menuIconMarkup, deleteBlockViaGutter, colIndexOf, headerRowOf, bodyRowsOf, allRowsOf, insertRow, deleteRow,
    insertColumn, deleteColumn, setColumnAlign, columnAlignOf, ensureTableBurstOpen, landInNewCell,
    hideTableInsertBubbles, hideTableAddBars, toolbarTopInset,
  } = page;

  // ── Task 6: table edge-click menus (delete/align) + row drag-reorder ────
  // Clicking a column's grip handle (the horizontal 6-dot affordance shown
  // just above the column while hovering it — see the "Notion-style grip
  // handles" section below) selects the column: every th/td in it gets
  // '.ed-te-hl' and a floating menu appears (v3.15.0 T7: a vertical list —
  // insert left / right, alignment, delete). Clicking a row's grip handle
  // (the vertical 6-dot affordance shown at the row's own left edge while
  // hovering it) selects the row the same way, with insert above / below
  // and delete. Since v3.11 the HEADER row's grip opens the same row menu
  // (deleting it promotes the first body row); since v3.15.0 that menu
  // leaves out insert-above.
  // User-acceptance feedback on the ORIGINAL design (an
  // invisible TE_EDGE_PX=8 proximity zone hugging the table's raw top/left
  // pixel edge, with no visible affordance at all) was that it was
  // unusably small — pixel-hunting a click target with no visual cue. The
  // grips below are the fix: real, adequately-sized (≥18×24px) elements the
  // user can actually see and aim for. Both grips are overlay elements
  // `position: fixed`-appended to document.body — never DOM CHILDREN of a
  // contenteditable cell, even though the row grip visually overlaps one
  // (since §4.2 conflict 2 landed in S4 T1 it sits ENTIRELY inside the first
  // column, within that cell's own widened left padding; see the geometry
  // note in the "Notion-style row/column grip handles" section below). So —
  // unlike the old zones, which
  // sat INSIDE an already-permanently-contenteditable cell and needed the
  // delegated `pointerdown` listener (client.js) to preventDefault() there to
  // stop native caret placement from stealing the click — a grip's own
  // buildTableGrip()-installed `mousedown` preventDefault() is what keeps
  // focus put now (same "keep focus put" idiom buildTableInsertBubble()
  // documents for the hover-insert bubbles in table-insert.js).
  //
  // Row drag starts from the SAME row grip. EVERY row is draggable and every
  // row gets a grip, the header <tr> included (spec §3.10/§4.6: in markdown a
  // table's first row IS its header, so position alone decides header
  // identity — dragging a data row above the header PROMOTES it, and the old
  // header becomes a data row). EVERY row's grip — the header's included —
  // uses the SAME geometry: centred on the table's left border, vertically
  // centred on its own row. There is no per-row-type special case.
  //
  // After a small movement threshold (distinguishing "click to open the
  // menu" from "press-and-drag"), a drop-indicator line tracks the pointer
  // between rows — including an "above the header" boundary; releasing
  // performs a PURE MOVE via rebuildTableSections(), which re-lays the same
  // <tr>/<th>/<td> nodes across thead/tbody so whichever row ended up first
  // becomes the header row. That rebuild necessarily DETACHES the cell that
  // currently holds focus, so Chromium fires a synchronous focusout
  // mid-mutation — exactly the quirk stepTableHistory()'s
  // innerHTML-snapshot restore has to guard. performRowDrop() therefore
  // wraps it in `suppressTableFocusout` — one of the sites that set that flag,
  // alongside stepTableHistory(), performColDrop() and
  // restoreDiscardedBurst()'s table branch; test/editor-client.test.js pins
  // the set and audits each one for its try/finally — and puts focus back
  // explicitly via restoreTableFocus(). An earlier
  // revision moved the <tr> with a plain `insertBefore()`, which reparents
  // in one synchronous step, never blurs, and needed no guard — the header
  // promotion requirement is what retired that. The menu's delete ops (which
  // DO remove nodes) sidestep the same hazard a different way — see
  // refocusAwayFromColumn()/refocusAwayFromRow() below.
  //
  // Both the menu (delete/align) and the drag's DOM move are burst
  // mutations: ensureTableBurstOpen() (table-insert.js) auto-starts a burst
  // on this table if none is open yet, then the op snapshots the live DOM
  // (`snap('<reason>-pre')`), mutates it, and snapshots again — committed on
  // table-leave like any other table edit. The pre-snapshot is v3.3.0 地基 B;
  // see snapBurstIfActive()'s comment for why a lone post-snapshot loses the
  // text the user typed into a cell just before the structural edit. The
  // structural ops it names (insert/delete row and column, cycle column align,
  // drag row and column) call currentBurst.history.snap() DIRECTLY rather than
  // through snapBurstIfActive(), which is why they were not in that function's
  // call-site inventory — the guard snapBurstIfActive() applies is already
  // supplied here by ensureTableBurstOpen()'s non-null return, which is
  // itself conditioned on `currentBurst.editEl === liveTableEl`. Refusal banners reuse the exact wording the retired
  // Phase-2 click-select edit toolbar used for these same three guards (see
  // commit 0661cde, now dead code with zero call sites — this task is what
  // revived deleteRow()/deleteColumn() and the align op unchanged, per
  // the brief's explicit "wire, don't rewrite"; v3.15.0 T7 replaced the align
  // cycle with setColumnAlign() and added the inserts). This grip-based revision
  // keeps every one of those downstream primitives (menu building, delete/
  // align ops, drag-drop pointer machinery) UNCHANGED — only the "what
  // counts as a hit" question moved from raw geometry (hitTestEdgeZone(),
  // now retired) to hitTestGrip() (defined in the grip section below).
  const TE_DRAG_THRESHOLD_PX = 5; // pointer movement before a press becomes a drag
  const TE_MENU_GAP_PX = 6;
  const TE_MENU_EDGE_PX = 6; // v3.15.0 T7: the menu's margin from a viewport edge

  // The column/row currently selected by the edge menu (or all-null when
  // closed) — read by the menu's own button handlers below, cleared by
  // hideTableEdgeMenu().
  let teMenuKind = null;    // 'col' | 'row' | null
  let teMenuTableEl = null;
  let teMenuColIndex = null; // meaningful only when teMenuKind === 'col'
  let teMenuRowEl = null;    // meaningful only when teMenuKind === 'row'
  // Elements currently wearing the '.ed-te-hl' highlight class — tracked so
  // clearEdgeHighlight() can strip it again without re-deriving the
  // (possibly now-stale, post-delete) column/row it came from.
  let teHighlightEls = [];

  // v3.2.1 fix round 1: same idiom as `suppressTableFocusout`/
  // `suppressLiFocusout` in client.js — a flag set for the exact synchronous-ish
  // span of one operation that would otherwise be torn down by a listener
  // reacting to a side effect THAT OPERATION ITSELF triggers. Here:
  // runSetAlign()'s (v3.15.0 T7; runCycleAlign()'s before it)
  // `ensureTableBurstOpen()` can call a cell's `.focus()`,
  // which can scroll the page for real — and the resulting 'scroll' event
  // is asynchronous relative to the focus() call (measured: it does not
  // reliably land before the function's own code resumes after the
  // `await`), so a plain "check teMenuKind again afterward" re-open would
  // race it and sometimes miss. onAnyScroll() checks this flag before
  // calling hideTableEdgeMenu() so the menu's open state is never torn down
  // in the first place during that span, whichever tick the event lands on.
  let suppressEdgeMenuAutoHide = false;

  function clearEdgeHighlight() {
    // classList.remove() leaves a dangling `class=""` behind on any element
    // the renderer/armEditables() emitted with NO class of its own — a
    // col-default cell in a table that was never armed — and
    // that residue is a real innerHTML diff that defeats resolveBurst()'s
    // zero-edit guard, canonically rewriting a table the user only
    // highlighted. Same fix cancelTeDrag()/the pointerup drag branch already
    // apply to the dragged row's own class — drop the attribute when it
    // goes empty, here too.
    teHighlightEls.forEach((el) => {
      el.classList.remove('ed-te-hl');
      if (!el.className) el.removeAttribute('class');
    });
    teHighlightEls = [];
  }

  function highlightColumn(tableEl, colIndex) {
    clearEdgeHighlight();
    allRowsOf(tableEl).forEach((row) => {
      const cell = row.cells[colIndex];
      if (cell) { cell.classList.add('ed-te-hl'); teHighlightEls.push(cell); }
    });
  }

  // S3 (Important): the class goes on the row's CELLS, exactly like
  // highlightColumn() above — never on the `<tr>`. A `<tr>` highlight paints
  // nothing the user can see: `th { background: #f6f8fa }` and the sticky
  // first column's `background: #ffffff` are painted by the CELLS, which sit
  // ABOVE the row box, and `!important` does not let a rule on one element
  // beat an opaque background painted by a different element on top of it.
  // The header row (all-`<th>`) rendered as ZERO pixels changed, and the
  // body-row case lost its first cell to the sticky rule for the same
  // reason — while the Esc gate below still counted that invisible state as
  // "a selection is open" and ate the user's next Escape.
  function highlightRow(rowEl) {
    clearEdgeHighlight();
    Array.prototype.slice.call(rowEl.cells).forEach((cell) => {
      cell.classList.add('ed-te-hl');
      teHighlightEls.push(cell);
    });
  }

  function hideTableEdgeMenu() {
    teEdgeMenu.hidden = true;
    clearEdgeHighlight();
    setTeMenuCursor(null);
    teMenuKind = null;
    teMenuTableEl = null;
    teMenuColIndex = null;
    teMenuRowEl = null;
  }

  // v3.15.0 T7 (D18): a SINGLETON vertical menu (never one per column/row —
  // same Global Constraint the hover-insert bubbles follow), built once
  // and relabeled / shown-or-hidden per teMenuKind by showColumnMenu() /
  // showRowMenu() below, never rebuilt. Column form: 左側插入欄, 右側插入欄,
  // the alignment row (靠左 / 置中 / 靠右, aria-pressed on the current one),
  // a separator, 刪除欄. Row form: 上方插入列, 下方插入列, a separator,
  // 刪除列 — the header row's menu leaves out 上方插入列 (there is no row
  // above a header; deleting it still promotes the first body row, R12).
  // Every press is preventDefault()ed on mousedown so the menu never takes
  // focus and never ends the burst (see buildTableInsertBubble(), and
  // the focusout handler, which also exempts '.ed-te-menu').
  function setTeMenuButtonLabel(b, label, icon) {
    b.innerHTML = menuIconMarkup(icon);
    b.appendChild(document.createTextNode(label));
  }
  function buildTeMenuButton(cls, label, icon, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ed-te-menu-btn ' + cls;
    setTeMenuButtonLabel(b, label, icon);
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
    return b;
  }
  const teEdgeMenu = document.createElement('div');
  teEdgeMenu.className = 'ed-te-menu';
  teEdgeMenu.setAttribute('role', 'menu');
  teEdgeMenu.hidden = true;
  // A press on the menu's own padding or separator must not take focus out of
  // the burst either.
  teEdgeMenu.addEventListener('mousedown', (e) => e.preventDefault());
  const teInsertBeforeBtn = buildTeMenuButton('ed-te-menu-ins-before', '', 'colLeft', async () => {
    if (teMenuKind === 'col') await runInsertColumn('left');
    else if (teMenuKind === 'row') await runInsertRow('above');
  });
  const teInsertAfterBtn = buildTeMenuButton('ed-te-menu-ins-after', '', 'colRight', async () => {
    if (teMenuKind === 'col') await runInsertColumn('right');
    else if (teMenuKind === 'row') await runInsertRow('below');
  });
  const teAlignRow = document.createElement('div');
  teAlignRow.className = 'ed-te-menu-align';
  teAlignRow.setAttribute('role', 'group');
  const TE_ALIGNS = [
    { align: 'left', label: '靠左', icon: 'alignLeft' },
    { align: 'center', label: '置中', icon: 'alignCenter' },
    { align: 'right', label: '靠右', icon: 'alignRight' },
  ];
  const teAlignBtns = TE_ALIGNS.map((a) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ed-te-menu-btn ed-te-menu-align-btn';
    b.innerHTML = menuIconMarkup(a.icon);
    b.setAttribute('aria-label', a.label);
    b.title = a.label;
    b.setAttribute('aria-pressed', 'false');
    b.dataset.align = a.align;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', (e) => { e.stopPropagation(); runSetAlign(a.align); });
    teAlignRow.appendChild(b);
    return b;
  });
  const teMenuSep = document.createElement('div');
  teMenuSep.className = 'ed-te-menu-sep';
  teMenuSep.setAttribute('role', 'separator');
  const teDeleteBtn = buildTeMenuButton('ed-te-menu-delete', '', 'trash', async () => {
    if (teMenuKind === 'col') await runDeleteColumn();
    else if (teMenuKind === 'row') await runDeleteRow();
  });
  teEdgeMenu.appendChild(teInsertBeforeBtn);
  teEdgeMenu.appendChild(teInsertAfterBtn);
  teEdgeMenu.appendChild(teAlignRow);
  teEdgeMenu.appendChild(teMenuSep);
  teEdgeMenu.appendChild(teDeleteBtn);
  document.body.appendChild(teEdgeMenu);

  // aria-pressed follows the column's header alignment (none when unset).
  function syncTeAlignPressed() {
    const cur = (teMenuKind === 'col' && teMenuTableEl) ? columnAlignOf(teMenuTableEl, teMenuColIndex) : null;
    teAlignBtns.forEach((b) => b.setAttribute('aria-pressed', b.dataset.align === cur ? 'true' : 'false'));
  }

  // ── The keyboard cursor (D19) ──
  // ↑↓ walk the visible buttons in order — the alignment row is three stops —
  // ←→ move within the alignment row, Enter runs the button under the cursor,
  // Escape closes (the Escape prologue's edge-menu rung). The cursor starts
  // on nothing, so the first ↓ lands on the first item.
  function teMenuStops() {
    return Array.prototype.slice.call(teEdgeMenu.querySelectorAll('.ed-te-menu-btn'))
      .filter((b) => !b.hidden && !(b.parentElement === teAlignRow && teAlignRow.hidden));
  }
  function setTeMenuCursor(btn) {
    const old = teEdgeMenu.querySelector('[data-ed-te-cursor]');
    if (old) old.removeAttribute('data-ed-te-cursor');
    if (btn) btn.setAttribute('data-ed-te-cursor', '');
  }
  function teMenuKeydown(e) {
    if (teEdgeMenu.hidden || !teMenuKind || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
    const k = e.key;
    const cur = teEdgeMenu.querySelector('[data-ed-te-cursor]');
    if (k === 'ArrowDown' || k === 'ArrowUp') {
      e.preventDefault();
      const stops = teMenuStops();
      if (!stops.length) return true;
      const i = stops.indexOf(cur);
      let next;
      if (i < 0) next = k === 'ArrowDown' ? 0 : stops.length - 1;
      else next = (i + (k === 'ArrowDown' ? 1 : -1) + stops.length) % stops.length;
      setTeMenuCursor(stops[next]);
      return true;
    }
    if ((k === 'ArrowLeft' || k === 'ArrowRight') && cur && cur.parentElement === teAlignRow) {
      e.preventDefault();
      const i = teAlignBtns.indexOf(cur) + (k === 'ArrowRight' ? 1 : -1);
      if (i >= 0 && i < teAlignBtns.length) setTeMenuCursor(teAlignBtns[i]);
      return true;
    }
    if (k === 'Enter' && cur) {
      e.preventDefault();
      cur.click();
      return true;
    }
    return false;
  }

  // v3.15.0 T7 (D19): one placement for both forms, shared by showColumnMenu(),
  // showRowMenu() and runSetAlign()'s reposition so they can never drift
  // apart. `anchorRect` is the header cell (column) or the row (row).
  //   column: under the column grip (which straddles the table's top border),
  //           its left edge at the column's left edge;
  //   row:    right of the row grip (which straddles the table's left border),
  //           its top at the row's top.
  // Then clamped horizontally to the table's visible box (the table element
  // is a display:block scroll box, so its rect IS that box) and to the
  // viewport, and vertically to the viewport with the top floored at
  // toolbarTopInset(). The menu is shown first so its real size is measured,
  // never hard-coded (the two forms differ in height).
  function placeTeMenu(kind, tableEl, anchorRect) {
    teEdgeMenu.hidden = false;
    const w = teEdgeMenu.offsetWidth;
    const h = teEdgeMenu.offsetHeight;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const vh = window.innerHeight;
    const tableRect = tableEl.getBoundingClientRect();
    let left;
    let top;
    if (kind === 'col') {
      const gh = colGrip.offsetHeight || 20;
      left = anchorRect.left;
      top = anchorRect.top + gh / 2 + TE_MENU_GAP_PX;
    } else {
      const gw = rowGrip.offsetWidth || gripRowWidthPx();
      left = tableRect.left + gw / 2 + TE_MENU_GAP_PX;
      top = anchorRect.top;
    }
    left = Math.min(left, Math.min(tableRect.right, vw) - w);
    left = Math.max(left, Math.max(tableRect.left, 0));
    left = Math.max(TE_MENU_EDGE_PX, Math.min(left, vw - w - TE_MENU_EDGE_PX));
    top = Math.min(top, vh - h - TE_MENU_EDGE_PX);
    top = Math.max(top, toolbarTopInset());
    teEdgeMenu.style.left = left + 'px';
    teEdgeMenu.style.top = top + 'px';
  }

  function showColumnMenu(tableEl, colIndex) {
    if (teMenuKind === 'col' && teMenuTableEl === tableEl && teMenuColIndex === colIndex) {
      hideTableEdgeMenu(); // re-clicking the same column's edge toggles the menu closed
      return;
    }
    teMenuKind = 'col';
    teMenuTableEl = tableEl;
    teMenuColIndex = colIndex;
    teMenuRowEl = null;
    setTeMenuCursor(null);
    setTeMenuButtonLabel(teInsertBeforeBtn, '左側插入欄', 'colLeft');
    setTeMenuButtonLabel(teInsertAfterBtn, '右側插入欄', 'colRight');
    setTeMenuButtonLabel(teDeleteBtn, '刪除欄', 'trash');
    teInsertBeforeBtn.hidden = false;
    teAlignRow.hidden = false;
    syncTeAlignPressed();
    highlightColumn(tableEl, colIndex);
    const headerRow = headerRowOf(tableEl);
    const cell = headerRow ? headerRow.cells[colIndex] : null;
    placeTeMenu('col', tableEl, (cell || tableEl).getBoundingClientRect());
  }

  function showRowMenu(tableEl, rowEl) {
    if (teMenuKind === 'row' && teMenuTableEl === tableEl && teMenuRowEl === rowEl) {
      hideTableEdgeMenu(); // re-clicking the same row's edge toggles the menu closed
      return;
    }
    teMenuKind = 'row';
    teMenuTableEl = tableEl;
    teMenuRowEl = rowEl;
    teMenuColIndex = null;
    setTeMenuCursor(null);
    setTeMenuButtonLabel(teInsertBeforeBtn, '上方插入列', 'rowAbove');
    setTeMenuButtonLabel(teInsertAfterBtn, '下方插入列', 'rowBelow');
    setTeMenuButtonLabel(teDeleteBtn, '刪除列', 'trash');
    // R12: nothing goes above a header row.
    teInsertBeforeBtn.hidden = rowEl === headerRowOf(tableEl);
    teAlignRow.hidden = true;
    highlightRow(rowEl);
    placeTeMenu('row', tableEl, rowEl.getBoundingClientRect());
  }

  // Moves `currentBurst.activeCellEl` to a cell that will SURVIVE deleting
  // `colIndex` — called BEFORE deleteColumn() so the removal never touches
  // the currently-focused node in the first place. A plain .focus() call
  // here fires a focusout+focusin pair that both resolve to cells inside
  // the SAME table — the delegated focusout handler's `stillInTable` check
  // (relatedTarget still inside tableEl) already treats that as a normal
  // in-burst cell move, not "left the table" — so this needs no
  // suppressTableFocusout: unlike stepTableHistory()'s innerHTML-
  // snapshot restore, nothing here ever detaches the currently-focused node
  // WHILE it's still focused.
  function refocusAwayFromColumn(tableEl, colIndex) {
    const burst = pageState.currentBurst;
    if (!burst || !burst.activeCellEl || !document.body.contains(burst.activeCellEl)) return;
    if (colIndexOf(burst.activeCellEl) !== colIndex) return;
    const row = burst.activeCellEl.parentElement;
    const alt = row.cells[colIndex + 1] || row.cells[colIndex - 1];
    if (alt) { alt.focus(); placeCaretAtEnd(alt); }
  }

  // Mirrors refocusAwayFromColumn() for a doomed ROW: the same column of
  // `altRow`, else of the row that takes its place, else of the one above.
  function refocusAwayFromRow(tableEl, rowEl, altRow) {
    const burst = pageState.currentBurst;
    if (!burst || !burst.activeCellEl || !document.body.contains(burst.activeCellEl)) return;
    if (burst.activeCellEl.parentElement !== rowEl) return;
    const rows = allRowsOf(tableEl);
    const idx = rows.indexOf(rowEl);
    altRow = altRow || rows[idx + 1] || rows[idx - 1];
    if (!altRow) return;
    const colIdx = colIndexOf(burst.activeCellEl);
    const alt = altRow.cells[colIdx] || altRow.cells[0];
    if (alt) { alt.focus(); placeCaretAtEnd(alt); }
  }

  async function runDeleteColumn() {
    const tableEl = teMenuTableEl;
    const colIndex = teMenuColIndex;
    if (!tableEl || colIndex == null) return;
    // Final-review Finding 6: use the LIVE table (a dirty burst on a
    // DIFFERENT block may have just committed inside ensureTableBurstOpen(),
    // swapping `.content` and detaching `tableEl`) — column index is a
    // plain integer, stable across that swap, so only the element itself
    // needs re-resolving.
    const liveTableEl = await ensureTableBurstOpen(tableEl, false, [0, colIndex]);
    if (!liveTableEl) return;
    const headerRow = headerRowOf(liveTableEl);
    if (!headerRow || headerRow.cells.length <= 1) {
      showNotice('這是表格的最後一欄。要刪除整張表格，請用 ⠿ → 刪除。');
      return;
    }
    pageState.currentBurst.history.snap('delete-col-pre');
    refocusAwayFromColumn(liveTableEl, colIndex);
    deleteColumn(liveTableEl, colIndex);
    pageState.currentBurst.history.snap('delete-col');
    hideTableEdgeMenu();
  }

  async function runDeleteRow() {
    const tableEl = teMenuTableEl;
    const rowEl = teMenuRowEl;
    if (!tableEl || !rowEl) return;
    // Final-review Finding 6: `rowEl` is a DOM node, not an index — capture
    // its ORDINAL position in the (still-live-at-this-point) table BEFORE
    // ensureTableBurstOpen() can possibly commit a different block's dirty
    // burst and swap `.content` out from under it, then re-locate the row
    // at that same position in the LIVE table afterward. A plain
    // `document.body.contains(rowEl)` check can't recover from this the
    // way it can for a stable index — the row must be re-found by where it
    // WAS, not by its (now-stale) identity.
    const rowIndex = allRowsOf(tableEl).indexOf(rowEl);
    const liveTableEl = await ensureTableBurstOpen(tableEl, false, [rowIndex, 0]);
    if (!liveTableEl) return;
    const liveRowEl = rowIndex >= 0 ? allRowsOf(liveTableEl)[rowIndex] : null;
    if (!liveRowEl) return;
    // v3.11 (Notion does what the gesture says): deleting the header row
    // promotes the first body row into it; with no body rows left the table
    // has nothing to keep, so the whole table block goes. The last BODY row
    // goes like any other — a header-only table is valid GFM.
    if (liveRowEl === headerRowOf(liveTableEl)) {
      const firstBody = bodyRowsOf(liveTableEl)[0];
      if (!firstBody) {
        hideTableEdgeMenu();
        const tableBlockEl = liveTableEl.closest('.ed-block');
        if (tableBlockEl) await deleteBlockViaGutter(tableBlockEl);
        return;
      }
      pageState.currentBurst.history.snap('delete-header-pre');
      const head = liveRowEl.cells;
      for (let i = 0; i < head.length; i++) {
        const src = firstBody.cells[i];
        head[i].innerHTML = src ? src.innerHTML : '';
      }
      const extra = firstBody.getAttribute('data-md2doc-extra');
      liveRowEl.toggleAttribute('data-md2doc-extra', extra !== null);
      if (extra !== null) liveRowEl.setAttribute('data-md2doc-extra', extra);
      refocusAwayFromRow(liveTableEl, firstBody, liveRowEl);
      deleteRow(firstBody);
      pageState.currentBurst.history.snap('delete-header');
      hideTableEdgeMenu();
      return;
    }
    pageState.currentBurst.history.snap('delete-row-pre');
    refocusAwayFromRow(liveTableEl, liveRowEl);
    deleteRow(liveRowEl);
    pageState.currentBurst.history.snap('delete-row');
    hideTableEdgeMenu();
  }

  // v3.15.0 T7 (D18): 左側插入欄 / 右側插入欄. Same live-table recovery and
  // stale-index refusal as onColInsertBubbleClick(); the new column is
  // one burst step (snap before and after), committed when the table is left.
  async function runInsertColumn(side) {
    const tableEl = teMenuTableEl;
    const colIndex = teMenuColIndex;
    if (!tableEl || colIndex == null) return;
    const liveTableEl = await ensureTableBurstOpen(tableEl);
    if (!liveTableEl) return;
    const headerRow = headerRowOf(liveTableEl);
    if (!headerRow || !headerRow.cells[colIndex]) {
      showError(DROPPED_GESTURE_MESSAGE, null, null);
      return;
    }
    pageState.currentBurst.history.snap('insert-col-pre');
    insertColumn(liveTableEl, side === 'left' ? colIndex - 1 : colIndex);
    landInNewCell(liveTableEl, 0, side === 'left' ? colIndex : colIndex + 1);
    pageState.currentBurst.history.snap('insert-col');
    hideTableEdgeMenu();
    hideTableInsertBubbles(); // the boundary geometry just changed
    hideTableAddBars();
    hideTableGrips(); // a shifted column index would otherwise stay stale
  }

  // v3.15.0 T7 (D18): 上方插入列 / 下方插入列. The row is re-found by its
  // ordinal position on the live table, exactly as runDeleteRow() does.
  // insertRow() places "after the header" as the first body row, which is
  // what 下方插入列 on the header and 上方插入列 on the first body row both
  // mean. The header row's menu has no 上方插入列 (R12); reached anyway, it
  // does nothing.
  async function runInsertRow(side) {
    const tableEl = teMenuTableEl;
    const rowEl = teMenuRowEl;
    if (!tableEl || !rowEl) return;
    const rowIndex = allRowsOf(tableEl).indexOf(rowEl);
    const liveTableEl = await ensureTableBurstOpen(tableEl);
    if (!liveTableEl) return;
    const rows = allRowsOf(liveTableEl);
    const liveRowEl = rowIndex >= 0 ? rows[rowIndex] : null;
    if (!liveRowEl) { showError(DROPPED_GESTURE_MESSAGE, null, null); return; }
    let afterRow = liveRowEl;
    if (side === 'above') {
      if (liveRowEl === headerRowOf(liveTableEl)) return;
      afterRow = rows[rowIndex - 1] || null;
    }
    pageState.currentBurst.history.snap('insert-row-pre');
    insertRow(liveTableEl, afterRow);
    landInNewCell(liveTableEl, side === 'above' ? rowIndex : rowIndex + 1, 0);
    pageState.currentBurst.history.snap('insert-row');
    hideTableEdgeMenu();
    hideTableInsertBubbles();
    hideTableAddBars();
    hideTableGrips();
  }

  // v3.15.0 T7 (D18, R34): 靠左 / 置中 / 靠右 set the column's alignment and
  // the menu stays open with the pressed button following. It inherits the
  // scroll survival the old cycling button carried:
  //
  // ensureTableBurstOpen() can call a cell's .focus(), which can scroll
  // the page for real — and onAnyScroll calls hideTableEdgeMenu() on every
  // scroll, which would reset teMenuKind/teMenuTableEl/teMenuColIndex to null
  // and un-highlight the column, breaking the "stays open" contract. Measured
  // TWICE (v3.2.1): (1) a plain "re-check state and re-show if it changed" fix
  // RACES the resulting 'scroll' event, which is asynchronous relative to the
  // `.focus()` call and does not reliably land before this function resumes
  // after the `await` — so the menu's own auto-hide is suppressed for this
  // span instead (`suppressEdgeMenuAutoHide`, see its own comment). (2)
  // clearing that suppression in a plain `finally` right after the `await`
  // ALSO raced it. Browsers dispatch a pending scroll before the next
  // requestAnimationFrame callback runs, so the flag is held through one rAF
  // tick, which lets a pending scroll land AND be swallowed before it lifts.
  async function runSetAlign(align) {
    const tableEl = teMenuTableEl;
    const colIndex = teMenuColIndex;
    if (!tableEl || colIndex == null) return;
    let liveTableEl;
    suppressEdgeMenuAutoHide = true;
    try {
      liveTableEl = await ensureTableBurstOpen(tableEl, false, [0, colIndex]);
      if (!liveTableEl) { suppressEdgeMenuAutoHide = false; return; }
      if (columnAlignOf(liveTableEl, colIndex) !== align) {
        pageState.currentBurst.history.snap('align-col-pre');
        setColumnAlign(liveTableEl, colIndex, align);
        pageState.currentBurst.history.snap('align-col');
      }
    } catch (e) {
      suppressEdgeMenuAutoHide = false;
      throw e;
    }
    requestAnimationFrame(() => {
      suppressEdgeMenuAutoHide = false;
      // v3.2.1 fix round 2: suppressing hideTableEdgeMenu() only stops
      // onAnyScroll from closing the menu — it does NOT stop
      // ensureTableBurstOpen()'s own switchAwayFrom() from closing it for an
      // UNRELATED, legitimate reason when a burst was open on a DIFFERENT
      // block: switchAwayFrom() -> resolveBurst() -> hideTableEdgeMenu()
      // (unconditional) nulls the menu state and clears the highlight. An
      // unguarded reposition would then make that correctly-closed menu
      // visible again — empty of highlight and inert (its teMenuKind /
      // teMenuColIndex are null, so the next press reads no target) — a
      // zombie floating over the document. Only reposition when the menu is
      // STILL the one this call acted on: same kind, same column, and the
      // table identity matches EITHER `tableEl` (what showColumnMenu() was
      // called with, untouched since) or `liveTableEl` (belt-and-braces).
      if (teMenuKind !== 'col' || teMenuColIndex !== colIndex ||
          (teMenuTableEl !== liveTableEl && teMenuTableEl !== tableEl)) return;
      // The column's cells are the SAME nodes (setColumnAlign() only touches
      // the `style` attribute), so the highlight is still valid. The menu is
      // `position: fixed`, so if the suppressed span scrolled the page its
      // left/top are stale relative to the header cell — reposition (a no-op
      // scroll gives the same numbers back), and let aria-pressed follow.
      syncTeAlignPressed();
      const headerRow = headerRowOf(liveTableEl);
      const cell = headerRow ? headerRow.cells[colIndex] : null;
      if (cell) placeTeMenu('col', liveTableEl, cell.getBoundingClientRect());
    });
    syncTeAlignPressed();
  }

  // ── Notion-style row/column grip handles ─────────────────────────────
  // Two singleton overlay elements — same "one shared node, repositioned
  // via getBoundingClientRect(), never one per row/column" Global Constraint
  // the hover-insert bubbles follow. `rowGrip` is a vertical 6-dot
  // handle shown at the LEFT EDGE of whichever row the pointer is currently
  // hovering any cell of — EVERY row, the header included (spec §3.10: the
  // header is draggable too, since position alone decides header identity;
  // since v3.11 its click opens the same row menu, which since v3.15.0
  // leaves out insert-above) — positioned identically on every row, header
  // included; `colGrip` is a horizontal 6-dot handle
  // shown just ABOVE whichever column the pointer is hovering (every
  // column, header included — the column menu's insert/align/delete all apply
  // to header cells too). Built once by buildTableGrip() below and driven by
  // updateTableEdgeGrips(), called from the SAME rAF-throttled mousemove
  // listener (wired near the bottom of client.js) that already drives
  // updateTableInsertBubbles() — see its own comment for the coalescing
  // contract this reuses.
  // Geometry, per axis (v3.0.1: they are mirror images again):
  //   COLUMN grip: its CENTRELINE coincides with the table's TOP border, so
  //     its hit rect straddles that border by half its own height on each
  //     side (P0-a).
  //   ROW grip: its CENTRELINE coincides with the table's LEFT border, so
  //     its hit rect straddles that border by half its own width on each
  //     side — same shape as the column grip, restored in v3.0.1 (spec §4.2
  //     hit-test conflict 2).
  //
  // History: why the row axis briefly broke the symmetry, and how that was
  // undone. The block's own gutter ⠿ hangs outside the content box, and a
  // table block's own table starts at that same left edge, so a row grip
  // centred on the table's left border occupied [blockLeft-10, blockLeft+10]
  // and overlapped the ⠿'s right 6px. Both are position: fixed / absolutely
  // positioned overlays and the grip is a document.body child at z-index 7,
  // so the grip won that hit test whenever it was showing — which is
  // whenever the pointer had recently been over a table cell. MEASURED on
  // v2.12.0 at 1400x900 with the row grip parked on the HEADER row (the only
  // row whose 28px-tall grip reaches the ⠿'s own top-20px band):
  // elementFromPoint() walked across the table block's ⠿ at its vertical
  // centre answered .ed-handle for x 390..401 and the ROW GRIP for x
  // 402..407. S4 makes the ⠿ a drag handle, so those 6px would have started
  // a table ROW drag instead of a block move.
  //
  // S4 T1 (v2.12.0) fixed that by INSETTING the grip instead — its left edge
  // on the table's left border, entirely inside the table, no more straddle.
  // That broke the row/column symmetry (the column grip still straddles the
  // table's top border, because nothing of the page's own chrome lives up
  // there) and was reported as a v3.0.1 visual regression. An even earlier
  // revision (v2.10.1) had already tried an inset like it and been reverted,
  // because a 20px grip inside a cell whose left padding is 14px sits on
  // that cell's TEXT — S4 T1 avoided repeating that by widening the first
  // column's own edit-mode padding to clear the inset grip.
  //
  // v3.0.1 undoes the inset rather than re-tuning it: the row grip goes back
  // to straddling the border (this file's change, see updateTableEdgeGrips()
  // below), and the ⠿/＋ pair itself moves further LEFT instead (a shift
  // token declared alongside the gutter's own tokens in lib/md2doc.js) — the
  // overlap is removed at its SOURCE, not by moving the grip out of the
  // ⠿'s way. That also means the first column's edit-mode padding widening
  // is gone: the grip's straddling half (10px) fits inside the column's
  // default 14px padding on its own, so v2.10.1's original defect does not
  // come back. Neither the ⠿'s right edge nor the grip's left edge is
  // written down as a literal on either side of the gap between them — see
  // the shift-token comment in lib/md2doc.js's edit-mode :root block, which
  // this file deliberately does not name (test/editor-client.test.js forbids
  // the retired hover-gutter class name as a bare substring and the token
  // name contains it) — so the two cannot drift apart the way v2.11.0's pair
  // position once did (the CSS comment claiming "an 8px gap" was describing
  // that stale position, which v2.11.1 replaced).
  // test/editor-client-runtime.test.js asserts BOTH directions: every pixel
  // of a block's ⠿ answers that ⠿ (row grip hidden and showing), and the row
  // grip's own centre answers the row grip.
  // Either way the grip's hit rect DOES overlap the insert bubble's hit
  // rect (the bubble extends TB_BUBBLE_SIZE/2 = 9px past the edge on its
  // own axis). Non-intersection via rect separation is no longer possible
  // or required. Instead, "insert-bubble click is never eaten by the grip"
  // is maintained by z-index ordering: .ed-te-grip-row/.ed-te-grip-col
  // carry z-index:7 (these rulesets come after .ed-te-grip's z-index:9 in
  // source-order with equal specificity, so the later value wins), which
  // is below the bubble's z-index:8. The browser's hit-test therefore
  // awards a click at the overlap corner to the BUBBLE, not the grip,
  // even though their rects overlap.
  // test/editor-client-runtime.test.js's "table grip/bubble click priority"
  // scenario asserts this via document.elementFromPoint() at the exact
  // reported overlap corner AND verifies the z-index ordering directly —
  // re-verify it if either the grip's or bubble's z-index ever changes.

  // --ed-te-grip-row-w, read once and cached. The token is the single source
  // of truth for the grip's width (lib/md2doc.js declares it); parsing it here
  // means the JS never carries a second copy of the number.
  let gripRowWidthCache = null;
  function gripRowWidthPx() {
    if (gripRowWidthCache !== null) return gripRowWidthCache;
    const raw = getComputedStyle(document.documentElement)
      .getPropertyValue('--ed-te-grip-row-w');
    const n = parseFloat(raw);
    gripRowWidthCache = Number.isFinite(n) && n > 0 ? n : 20;
    return gripRowWidthCache;
  }

  function buildTableGrip(cls, ariaLabel) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ed-te-grip ' + cls;
    b.setAttribute('aria-label', ariaLabel);
    b.innerHTML = gripDotsHtml();
    b.hidden = true;
    // Same "keep the burst's focus/selection intact across the click" idiom
    // buildTableInsertBubble() documents — without this, the grip
    // (a document.body child, never a descendant of the table it is pinned
    // to, however far inside the table's own edge it is drawn) stealing
    // focus on mousedown would fire a focusout on the currently-focused
    // cell BEFORE this gesture's own `pointerdown` handler even runs.
    b.addEventListener('mousedown', (e) => e.preventDefault());
    document.body.appendChild(b);
    return b;
  }
  const rowGrip = buildTableGrip('ed-te-grip-row', '列選項 / 拖曳排序');
  const colGrip = buildTableGrip('ed-te-grip-col', '欄選項 / 拖曳排序');

  // Which table/row/column the two grips are CURRENTLY pinned to — updated
  // by updateTableEdgeGrips() below, read back by hitTestGrip() at
  // pointerdown time. `gripRowEl` is a live DOM reference (read
  // synchronously, at the moment of the click/press that follows the hover
  // that set it — no staleness window); `gripColIndex` is a plain ordinal
  // integer, same "stable across a live-table swap" reasoning
  // runDeleteColumn() etc. above already rely on for column indices.
  let gripRowTableEl = null;
  let gripRowEl = null;
  let gripColTableEl = null;
  let gripColIndex = null;

  // v3.0.2 — the gutter keep-alive for the table row grip. Held in its own
  // module-level reference, NOT read back off `gripRowTableEl`, because
  // hideTableGrips() below nulls that first: a teardown
  // that went looking for the block through it would find null exactly when
  // it needs to clear the class, and rerenderAll()'s hideTableGrips() call
  // reaches it with the table already detached.
  let gutterKeepEl = null;

  function setGutterKeep(blockEl) {
    const next = blockEl || null;
    if (gutterKeepEl === next) return;
    if (gutterKeepEl) gutterKeepEl.classList.remove('ed-keep-lit');
    gutterKeepEl = next;
    if (gutterKeepEl) gutterKeepEl.classList.add('ed-keep-lit');
  }

  function clearGutterKeep() { setGutterKeep(null); }

  // The block whose gutter the CURRENTLY SHOWN row grip is covering, or null
  // when there is nothing to keep lit. Two conditions, both load-bearing:
  //
  //   • gripRowTableEl / gripRowEl may be null while a grip is nonetheless
  //     visible — a header-only table takes the else branch at 7466-7470 and
  //     nulls both, then the column grip is shown unconditionally just
  //     below. Both callers of this function are reached in that state.
  //   • only the HEADER row's grip shares a Y with the ⠿. Keeping the
  //     gutter lit for a body row's grip would light the ⠿ in a place the
  //     defect never occurred — a behaviour change beyond the fix.
  function headerGripBlock() {
    if (!gripRowTableEl || !gripRowEl) return null;
    if (gripRowEl !== headerRowOf(gripRowTableEl)) return null;
    return gripRowTableEl.closest('.ed-block');
  }

  function hideTableGrips() {
    rowGrip.hidden = true;
    colGrip.hidden = true;
    // Task 8 fix round 1 (Minor 4): clear BOTH grips' dragging visual — a
    // row and a column can each wear `ed-te-grip-dragging` mid-drag, and
    // this is reachable while one is in flight (e.g. a burst resolution
    // calling hideTableGrips() mid-gesture), so leaving colGrip out was
    // exactly the row/col asymmetry this task exists to remove.
    rowGrip.classList.remove('ed-te-grip-dragging');
    colGrip.classList.remove('ed-te-grip-dragging');
    gripRowTableEl = null;
    gripRowEl = null;
    gripColTableEl = null;
    gripColIndex = null;
    clearGutterKeep();
  }

  // Bug fix (user acceptance) — history: grips were originally BOTH
  // border-straddling (P0-a), and were visible on hover but UNREACHABLE by a
  // real pointer. Root cause — a pointer travelling from inside a cell
  // toward a grip necessarily crossed a ~10px corridor OUTSIDE the table's
  // border on the way (the grip's own left/top half). The naive hit test
  // below ("on a cell, or hide") hid the grip the instant the pointer left
  // the table/cell — BEFORE it ever reached the grip — so only a
  // teleporting click (every existing test used pressReleaseAt()/
  // gripCenter(), which jump straight to the grip's own coordinates) could
  // ever land on it; a real mouse gesture could not.
  //
  // Current geometry (v3.0.1 restored the row axis to mirror the column
  // axis — see the "Notion-style row/column grip handles" section comment
  // above for the S4 T1 detour into an inset row grip and how it was
  // undone): BOTH grips straddle their own border again, the COLUMN grip
  // half above / half below the table's TOP border and the ROW grip half
  // outside / half inside the table's LEFT border. The corridor-crossing
  // bug described above therefore applies to BOTH axes' straddling shape in
  // principle, and pointInColGripZone() still covers the column's
  // outside-the-border corridor exactly as before. pointInRowGripZone()
  // deliberately does NOT get an equivalent corridor formula back, even
  // though the straddle is back — see its own comment for why the padded
  // grip rect alone is still sufficient.
  //
  // Review fix (Important, first pass over-permissive): the first version of
  // this fix kept a grip visible while the pointer was ANYWHERE within the
  // table's rect expanded by the grip's own footprint — i.e. along the
  // table's FULL height/width, not just near the row/column the grip is
  // actually anchored to. On a tall table, hovering row 1 then moving the
  // pointer to the left margin at row 10's height (far below row 1's grip,
  // reviewer live-reproduced) kept row 1's grip visible at its now-stale
  // position instead of hiding it. Fixed by gating the keep-zone on the
  // SPECIFIC shown grip's own anchor (pointInRowGripZone()/
  // pointInColGripZone() below) instead of the whole table.
  //
  // What each keep-zone covers TODAY:
  //   pointInColGripZone() keeps the ORIGINAL corridor shape: the union of
  //     (the column grip's own padded rect) and (the straight strip between
  //     the grip's own TOP edge and the table's top border, x clamped to the
  //     anchor COLUMN's own horizontal extent, padded). The column grip
  //     straddles the top border, so that corridor is real.
  //   pointInRowGripZone() is the padded grip rect ALONE, no corridor term —
  //     kept that way through the v3.0.1 straddle restoration on purpose,
  //     not left behind by accident. A pointer travelling from inside a body
  //     cell to the row grip's own centre (which sits exactly on the
  //     table's left border) never has to leave the table's horizontal
  //     extent on the way there, so the padded rect alone already covers
  //     every REAL (non-teleporting) approach this file's own test suite
  //     exercises — see "table grips: the row grip straddles the table's
  //     left border again…" in test/editor-client-runtime.test.js. That is
  //     narrower than the column axis's guarantee (nothing approaches the
  //     row grip from further out along the table's own left edge the way a
  //     pointer can approach the column grip from above it), which is why
  //     the two functions are allowed to stay asymmetric even though the
  //     grips' shapes are not. If a future report finds a real pointer path
  //     that does need a corridor term here, that is a new, separate defect
  //     — not evidence this reasoning was wrong when it was written.
  // A pointer outside either grip's own zone is a genuine exit and still
  // hides the grip via hideTableGrips(), same as before. Neither fix touches
  // either grip's size or z-index, so the click-priority guarantee (bubble
  // z-index:8 > grip z-index:7 — see the comment above buildTableGrip())
  // is unaffected — this only changes how long an already-shown grip STAYS
  // visible, never where it sits. See
  // test/editor-client-runtime.test.js's "grip reachability by a REAL
  // (non-teleporting) pointer" scenario (positive case) and "grip hover
  // corridor is anchored to its own row, not the whole table" (the
  // reviewer's negative-case repro).
  const TE_GRIP_ZONE_PAD_PX = 4; // sub-pixel-rounding slack around a grip's own rect / its anchor row/column extent

  function pointInPaddedRect(x, y, rect, pad) {
    return x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad;
  }

  function pointInRowGripZone(x, y) {
    if (rowGrip.hidden || !gripRowTableEl || !gripRowEl ||
      !document.body.contains(gripRowEl) || !document.body.contains(gripRowTableEl)) return false;
    // v3.0.1 恢復跨界：row grip 的中心線重新落在表格左邊界上（不再是
    // S4 T1 那個左緣頂在邊界上、整個縮進表格內側的做法）。與 ⠿ 的重疊
    // 改在源頭解決——往左再位移的是頁面 gutter 的 ⠿/＋ 那一對按鈕本身
    // （多移動一個位移 token，宣告在 lib/md2doc.js 的編輯模式 :root 區
    // 塊，此檔案依慣例不直接引用其名稱），不是移動 grip。
    //
    // 走廊公式沒有跟著補回來，是刻意維持的範圍決定，不是漏掉：
    // TE_GRIP_ZONE_PAD_PX=4 的 padded rect 涵蓋 [tableLeft-14,
    // tableLeft+14]（grip 本身 20px 寬、跨在邊界上是 [tableLeft-10,
    // tableLeft+10]，外加 4px 緩衝）。指標從儲存格內側走向 grip 中心
    // （正好落在 tableLeft）的整段路徑，x 一律 >= tableLeft，從未離開
    // 表格的水平範圍，所以「儲存格 -> grip」這條測試套件唯一驗證過的
    // 真實（非瞬移）路徑，本來就不需要走廊公式。哪天真的量到一條需要
    // 走廊的真實路徑（例如從表格左側、gutter 那一側靠近），那是新的、
    // 獨立的缺陷，不代表這裡當初的推論錯了。
    //
    // 誠實記一筆巧合，不要誤讀成保證：⠿ 的右緣恰好落在 tableLeft-14，
    // 與這個 padded rect 的左緣相觸、不重疊——這是 TE_GRIP_ZONE_PAD_PX
    // 這個寫死的 4，與 lib/md2doc.js 那個 4px 呼吸間距 token 兩個各自
    // 獨立宣告出來的巧合，不是誰推導誰的保證。任一邊數值改動，觸點都
    // 可能變成 1px 縫隙或重疊，沒有任何型別檢查會抓到。這是既有狀態，
    // 不是本次修正引入或修掉的東西。
    //
    // 對使用者可見的差別：離開表格左側不再等於立刻收掉 row grip——padded
    // rect 本身就已經探出表格邊界 14px，所以指標要離開這整個 padded rect
    // （水平或垂直）才會真的收掉，錨定那一列的高度也不例外。
    return pointInPaddedRect(x, y, rowGrip.getBoundingClientRect(), TE_GRIP_ZONE_PAD_PX);
  }

  function pointInColGripZone(x, y) {
    if (colGrip.hidden || !gripColTableEl || gripColIndex == null ||
      !document.body.contains(gripColTableEl)) return false;
    const gc = colGrip.getBoundingClientRect();
    if (pointInPaddedRect(x, y, gc, TE_GRIP_ZONE_PAD_PX)) return true;
    // Same header-cell-first, hovered-cell-fallback basis
    // updateTableEdgeGrips() itself positions the column grip against — see
    // its own comment for why (every WYSIWYG-armed table has a header in
    // practice; defensive only).
    const headerRow = headerRowOf(gripColTableEl);
    const anchorCell = headerRow ? headerRow.cells[gripColIndex] : null;
    if (!anchorCell) return false;
    const tableRect = gripColTableEl.getBoundingClientRect();
    const cellRect = anchorCell.getBoundingClientRect();
    return y >= gc.top && y <= tableRect.top &&
      x >= cellRect.left - TE_GRIP_ZONE_PAD_PX && x <= cellRect.right + TE_GRIP_ZONE_PAD_PX;
  }

  // Recomputes grip visibility/position from the latest throttled pointer
  // coordinates — called from the mousemove listener wired near the bottom
  // of client.js. `target` is whatever element was directly under the
  // pointer (Event#target) at those coordinates, same contract
  // updateTableInsertBubbles() uses.
  function updateTableEdgeGrips(x, y, target) {
    // Both grips are `position: fixed` overlays appended to document.body
    // (same as the hover-insert bubbles) rather than descendants of the
    // table — the column grip PAINTS half outside it (straddling the top
    // border) and the row grip paints inside the first column (§4.2
    // conflict 2). Either way neither is a table descendant, so the moment
    // the real pointer crosses from a cell onto
    // the grip itself, `target` is the grip and is no
    // longer inside any '.ed-block[data-block-type="table"]' or 'th, td'.
    // Without this guard, that transition would hit the "nothing found"
    // branches below and hide the very grip the pointer just moved onto —
    // pulling it out from under a user trying to click/press it. Leave
    // whatever was last shown untouched instead; hideTableGrips() (called
    // from table-leave, burst-end, and drag-start elsewhere) already covers
    // every path that actually needs to clear it.
    //
    // v3.4.0 (backlog #11, closing Ruling T14-5's deferral): the list below
    // now also names '.ed-tb-insert' — the hover-insert ＋ bubble is the same
    // kind of `position: fixed` overlay painted over the same band as the two
    // grips, and without this the pointer standing on it fell through to the
    // branches beneath and took the ⠿ grips down (hideTableGrips() nulling
    // gripRowTableEl/gripRowEl/gripColTableEl/gripColIndex, not just hiding
    // the DOM).
    //
    // MEASURED effect on setGutterKeep(), which T14-5 left unmeasured: on a
    // 2-row/2-col fixture, hovering the header row raised the row grip at
    // rect {left:402, top:175.7, right:422, bottom:203.7}. The row-insert
    // bubble for "after the header row" rendered at {left:403, top:199.4,
    // right:421, bottom:217.4} — the bubble's OWN vertical centre (208.4)
    // already sits 0.6px below pointInRowGripZone()'s padded zone (bottom
    // 207.7 = grip bottom + the 4px pad), so a pointer landing there hit the
    // "not in zone" branch and called hideTableGrips() even before this fix.
    // Only the bubble's own top ~8px sliver (199.4-207.7) actually overlaps
    // the zone. Review round 2, M2: that 8.4px is this fixture's number, not
    // a constant — the general form (derived from the row grip's fixed
    // CSS height 28px, vertically centred on its own row per
    // buildTableGrip()/the row-grip positioning above, TE_GRIP_ZONE_PAD_PX=4,
    // and the bubble's own half-height 9px) is
    // `overlap = max(0, 27 - headerRowHeight / 2)` for any header row
    // taller than 18px (shorter than that and the whole 18px bubble sits
    // inside the zone — unreachable in practice, since padding alone
    // ('th, td { padding: 7px 14px }') already puts a real header row above
    // it). It hits 0 — no overlap at all — once the header row is >=54px
    // tall. This fixture's 37.3px header row gives 27 - 18.6 = 8.4, matching
    // the measured number above.
    //
    // The column-insert bubble does NOT overlap the row grip's
    // zone on the fixture measured above (x=[884.6, 902.6] against the
    // grip's padded x=[398,426]) — review round 2 corrected an earlier draft
    // of this comment that called that "structural", i.e. impossible in
    // general. It is not: the column bubble sits at `cellRight - half`
    // (half = TB_BUBBLE_SIZE/2 = 9), so it overlaps the row grip's own
    // padded zone (right edge at tableLeft + TE_GRIP_ZONE_PAD_PX = tableLeft
    // + 14, see pointInRowGripZone()) whenever `cellRight <= tableLeft + 23`.
    // The FIRST column is the only one close enough to matter, and its
    // MINIMUM width from `th, td { padding: 7px 14px; border: 1px solid … }`
    // alone (an empty or near-empty first cell) is ~30px — a 7px margin
    // above the 23px threshold, not a structural gap. That margin is a CSS
    // padding constant, not a geometric guarantee, and this repo's own
    // `table { overflow-x: auto }` can erode it directly: scrolling a wide
    // table's inner content moves `cellRect.right` toward (and, scrolled far
    // enough, past) `tableRect.left` while the row grip stays anchored to
    // the table's own (unscrolled) left edge, so the same overlap this
    // function already tolerates for the row-insert bubble becomes reachable
    // for the column-insert bubble too on a sufficiently scrolled table. The
    // BEHAVIOUR conclusion is unaffected either way — that path's delta is
    // still only the same cosmetic keep-lit loss described above, since
    // '.ed-tb-insert' never matches '.ed-te-grip-row' regardless of which
    // bubble the pointer is on — only the "never" in this comment was wrong.
    //
    // So the only real change is: for the narrow case where (a) the header
    // row's own grip is the one currently shown AND (b) the pointer is in
    // that ~8px sliver of the header row's insert bubble, the old fallback
    // branch below (pointInRowGripZone()/pointInColGripZone(), reached by
    // NOT matching this guard) could call setGutterKeep(headerGripBlock())
    // and light the gutter; the widened guard here calls setGutterKeep(null)
    // unconditionally instead (same as the existing column-grip branch),
    // because '.ed-tb-insert' never matches '.ed-te-grip-row'. The ⠿'s
    // keep-lit assist is not applied while the pointer sits in that sliver.
    // Accepted: it is a purely cosmetic loss (the block's own :hover keeps
    // the ⠿ visible whenever the pointer is actually over the block; keep-lit
    // only covers the pointer being OUTSIDE it) confined to an ~8px band on
    // one bubble, against hideTableGrips() tearing down all four module-level
    // refs and both grips' DOM visibility on every approach to any bubble —
    // the defect this task exists to close.
    if (target && target.closest &&
      (target.closest('.ed-te-grip-row') || target.closest('.ed-te-grip-col') || target.closest('.ed-tb-insert'))) {
      // v3.0.2: only the ROW grip is the one that covers the ⠿'s approach.
      // Testing the hit rather than reusing the branch condition matters —
      // the column grip (and, as of v3.4.0, the insert bubble) sits nowhere
      // near a position lighting the gutter should follow, and lighting it
      // from there is the behaviour change this fix is scoped to avoid.
      setGutterKeep(target.closest('.ed-te-grip-row') ? headerGripBlock() : null);
      return;
    }
    const blockEl = target && target.closest && target.closest('.ed-block[data-block-type="table"]');
    const tableEl = blockEl ? blockContentEl(blockEl) : null;
    const cellEl = (tableEl && target && target.closest) ? target.closest('th, td') : null;
    const onValidCell = !!(tableEl && tableEl.classList.contains('ed-wys-table') && cellEl && tableEl.contains(cellEl));
    if (!onValidCell) {
      // Not directly over a table cell — either the pointer genuinely left
      // the table, or (the bug fixed above) it is travelling through the
      // corridor toward a grip that's already shown, anchored to ITS OWN
      // row/column only (see pointInRowGripZone()/pointInColGripZone()'s own
      // comment for why not the whole table). Keep that grip up while still
      // in its zone; only actually hide once the pointer has left both
      // zones entirely.
      const inRowZone = pointInRowGripZone(x, y);
      if (inRowZone || pointInColGripZone(x, y)) {
        setGutterKeep(inRowZone ? headerGripBlock() : null);
        return;
      }
      hideTableGrips();
      return;
    }
    clearGutterKeep();

    const tableRect = tableEl.getBoundingClientRect();
    const rowEl = cellEl.parentElement;
    const headerRow = headerRowOf(tableEl);
    const colIndex = colIndexOf(cellEl);

    // Row grip: every row, including the header — the first row of a
    // markdown table IS the header, so any row must be draggable to the
    // top to become it. ONE position rule for all of them (user acceptance:
    // 「grip 位置都一樣」) — its CENTRELINE on the table's left border, i.e.
    // straddling it half outside / half inside the table, restored in
    // v3.0.1 (spec §4.2 hit-test conflict 2 — see the geometry note above
    // buildTableGrip() for the S4 T1 detour into an inset grip and how it
    // was undone), vertically centred on its own row; no
    // header special case. v3.11: that includes a header-only table — its
    // grip opens the row menu (刪除列 there removes the table); the DRAG is
    // what must not empty the thead, and performRowDrop() refuses it.
    if (rowEl) {
      gripRowTableEl = tableEl;
      gripRowEl = rowEl;
      const r = rowEl.getBoundingClientRect();
      // Fallback height matches .ed-te-grip-row's own CSS height exactly
      // (24) — offsetHeight reads 0 while `hidden` (display: none) is still
      // true on the FIRST show of a hover session, before the
      // `hidden = false` assignment below takes effect.
      const gh = rowGrip.offsetHeight || 24;
      // v3.0.1: back to STRADDLING the table's left border (the S4 T1 inset
      // was a workaround for the ⠿ hit-test overlap; the ⠿/＋ pair has
      // since moved further left via a CSS shift token in lib/md2doc.js,
      // which removes the overlap at its source). The width is read from the
      // token rather than written as a literal here: offsetWidth reads 0
      // while `hidden` is still true on the first show of a hover session,
      // and a hard-coded fallback is exactly the CSS/JS drift the token
      // exists to prevent.
      const gw = rowGrip.offsetWidth || gripRowWidthPx();
      rowGrip.style.left = (tableRect.left - gw / 2) + 'px';
      rowGrip.style.top = (r.top + r.height / 2 - gh / 2) + 'px';
      rowGrip.hidden = false;
    } else {
      gripRowTableEl = null;
      gripRowEl = null;
      rowGrip.hidden = true;
    }

    // Column grip: every column, positioned against the HEADER cell's own
    // span (falling back to the hovered cell's own span if the table has no
    // header — defensive; every WYSIWYG-armed table has one in practice).
    gripColTableEl = tableEl;
    gripColIndex = colIndex;
    const headerCell = headerRow ? headerRow.cells[colIndex] : null;
    const cr = (headerCell || cellEl).getBoundingClientRect();
    // Fallback dims match .ed-te-grip-col's own CSS width/height (24x20) —
    // same first-show-while-still-hidden reasoning as the row grip above.
    const cgh = colGrip.offsetHeight || 20;
    const cgw = colGrip.offsetWidth || 24;
    colGrip.style.left = (cr.left + cr.width / 2 - cgw / 2) + 'px';
    colGrip.style.top = (tableRect.top - cgh / 2) + 'px';
    colGrip.hidden = false;
  }

  // Whether the pointer landed on a grip at pointerdown — replaces the
  // retired hitTestEdgeZone()'s pixel-proximity geometry with a simple "is
  // the target one of the two grip elements" check, returning the exact
  // same shape ({kind, tableEl, colIndex} or {kind, tableEl, rowEl,
  // isHeader}) hitTestEdgeZone() used to, so every downstream consumer
  // below (the drag-threshold check, showColumnMenu()/showRowMenu(),
  // performRowDrop()) needed NO changes.
  function hitTestGrip(target) {
    if (!target || !target.closest) return null;
    if (target.closest('.ed-te-grip-row')) {
      if (!gripRowTableEl || !gripRowEl || !document.body.contains(gripRowEl)) return null;
      return { kind: 'row', tableEl: gripRowTableEl, rowEl: gripRowEl,
        isHeader: gripRowEl === headerRowOf(gripRowTableEl) };
    }
    if (target.closest('.ed-te-grip-col')) {
      // The `document.body.contains()` detach check mirrors the row branch
      // above: the two axes are symmetric gestures now (Task 8 gave the
      // column its own drag), so a stale `gripColTableEl` left pointing at a
      // table that a rerenderAll()/burst-resolution already swapped out must
      // fail the hit-test rather than hand a detached node to performColDrop().
      if (!gripColTableEl || gripColIndex == null || !document.body.contains(gripColTableEl)) return null;
      return { kind: 'col', tableEl: gripColTableEl, colIndex: gripColIndex };
    }
    return null;
  }

  return {
    TE_DRAG_THRESHOLD_PX, hideTableEdgeMenu, teEdgeMenu, teMenuKeydown, showColumnMenu, showRowMenu, rowGrip, colGrip,
    hideTableGrips, updateTableEdgeGrips, hitTestGrip,
    get teMenuKind() { return teMenuKind; },
    get teMenuTableEl() { return teMenuTableEl; },
    get teMenuColIndex() { return teMenuColIndex; },
    get teMenuRowEl() { return teMenuRowEl; },
    get teHighlightEls() { return teHighlightEls; },
    get suppressEdgeMenuAutoHide() { return suppressEdgeMenuAutoHide; },
    get gripRowTableEl() { return gripRowTableEl; },
    get gripRowEl() { return gripRowEl; },
    get gripColTableEl() { return gripColTableEl; },
  };
}

return { create };
});
