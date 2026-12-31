'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageCaretArrows` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageCaretArrows = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The arrow keys across blocks and table cells: where the caret is drawn, whether it
// is on the first or the last line of its surface, and the step into the block or
// the cell beside it, at the same x.
//
// Document: blocks.
// State read: transient.
// State written: transientLandedLine.
// Gives: arrowWalkKeydown, caretClientX, caretAtEdge, selectionFocusAtEdge, arrowLandOn, moveTableCellByArrow,
// walkToAdjacentBlockByArrow, arrowGoalX.
function create(page) {
  const {
    pageState, docState, switchAwayFrom, showError, placeCaretAtEnd, placeCaretAtSurfaceStart,
    DROPPED_GESTURE_MESSAGE, isTransient, transientToRows, leavesEnterRow, transientSurfaceEmpty,
    transientIsOnlyBlock, removeTransient, blockElAtLine, focusableSurfaceOf, setBlockSelection, blockRecOf,
    captureBlockIdentity, refindBlock, tableCellsOf, colIndexOf, allRowsOf, typeAhead,
  } = page;

  // Arrow walk: ↑ on the first line / ↓ on the last line crosses into the
  // neighbouring block. Anywhere else — and with any modifier, a
  // non-collapsed selection or an IME composition — the browser's own move.
  // True when the key was at that edge (taken, or nothing to walk to).
  function arrowWalkKeydown(e, editEl) {
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.shiftKey || e.ctrlKey ||
        e.altKey || e.metaKey || e.isComposing) return false;
    const dir = e.key === 'ArrowUp' ? -1 : 1;
    if (!caretAtEdge(editEl, dir < 0 ? 'up' : 'down')) return false;
    const fromBlockEl = editEl.closest('.ed-block');
    const step = (el) => (dir > 0 ? el.nextElementSibling : el.previousElementSibling);
    let probe = fromBlockEl ? step(fromBlockEl) : null;
    while (probe && !probe.classList.contains('ed-block')) probe = step(probe);
    if (probe) {
      e.preventDefault();
      walkToAdjacentBlockByArrow(fromBlockEl, dir, caretClientX());
    }
    return true;
  }

  // ── Arrow-key navigation across blocks and table cells ──────────────────
  // Spec: docs/superpowers/specs/2026-09-23-editor-arrow-nav-design.md.
  // Every block is its own contenteditable, so the native caret cannot cross
  // into a neighbour; these helpers do that crossing once the caret is at the
  // text boundary, and leave every other arrow press to the browser.

  // The x a walk aims for when it starts from a SELECTED block, which has no
  // caret to read one from: the x of the last walk that had one.
  let arrowGoalX = null;

  function collapsedCaretRangeIn(surface) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null;
    const r = sel.getRangeAt(0);
    return surface.contains(r.startContainer) ? r : null;
  }

  // First line's top and last line's bottom, from the surface's own line
  // boxes. Null for a surface with nothing that paints (empty).
  function surfaceLineBounds(surface) {
    const all = document.createRange();
    all.selectNodeContents(surface);
    const rects = Array.prototype.filter.call(all.getClientRects(), (r) => r.height > 0);
    if (!rects.length) return null;
    let top = Infinity;
    let bottom = -Infinity;
    rects.forEach((r) => { top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom); });
    return { top: top, bottom: bottom,
      firstH: rects[0].height, lastH: rects[rects.length - 1].height };
  }

  // A collapsed range's rect. A caret at an ELEMENT offset (right after a
  // <br>, which is where Shift+Enter leaves it) has no rect of its own, so
  // the character beside it is measured instead: the one after it when that
  // is text on the same line, else the one before it, at its far edge. The
  // text may be inside an element (a pasted `**nn**`). Null when neither
  // side is text (an empty line between <br>s, or an empty surface).
  function caretRectOf(range) {
    const rects = range.getClientRects();
    if (rects.length && rects[0].height > 0) return rects[0];
    const b = range.getBoundingClientRect();
    if (b.height > 0) return b;
    const node = range.startContainer;
    const at = range.startOffset;
    const charRect = (text, i) => {
      const r = document.createRange();
      r.setStart(text, i);
      r.setEnd(text, i + 1);
      const cr = r.getClientRects();
      return cr.length && cr[0].height > 0 ? cr[0] : null;
    };
    const farEdge = (text) => {
      const cr = charRect(text, text.data.length - 1);
      return cr && { left: cr.right, top: cr.top, bottom: cr.bottom, height: cr.height };
    };
    const textIn = (el, side) => {
      while (el && el.nodeType === Node.ELEMENT_NODE) el = el[side];
      return el && el.nodeType === Node.TEXT_NODE && el.data.length ? el : null;
    };
    if (node.nodeType === Node.TEXT_NODE) {
      if (at < node.data.length) return charRect(node, at);
      return at > 0 ? farEdge(node) : null;
    }
    const next = textIn(node.childNodes[at], 'firstChild');
    if (next) return charRect(next, 0);
    const prev = textIn(node.childNodes[at - 1], 'lastChild');
    return prev && farEdge(prev);
  }

  function caretClientX() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    const rect = caretRectOf(sel.getRangeAt(0));
    return rect ? rect.left : null;
  }

  // Whether the collapsed caret in `surface` is on its first line ('up'),
  // last line ('down'), at its start ('left') or at its end ('right'). False
  // for a non-collapsed selection or a caret outside `surface`. A caret with
  // no rect falls back to the text test, which is right for the one shape
  // that produces it (an empty line, whose only neighbours are <br>s).
  function rangeAtEdge(surface, r, dir) {
    const before = document.createRange();
    before.setStart(surface, 0);
    before.setEnd(r.startContainer, r.startOffset);
    const after = document.createRange();
    after.setStart(r.startContainer, r.startOffset);
    after.setEnd(surface, surface.childNodes.length);
    const atStart = before.toString() === '';
    const atEnd = after.toString() === '';
    if (dir === 'left') return atStart;
    if (dir === 'right') return atEnd;
    const bounds = surfaceLineBounds(surface);
    const cr = caretRectOf(r);
    if (!bounds || !cr) return dir === 'up' ? atStart : atEnd;
    const half = cr.height / 2;
    return dir === 'up' ? cr.top - bounds.top < half : bounds.bottom - cr.bottom < half;
  }

  function caretAtEdge(surface, dir) {
    const r = collapsedCaretRangeIn(surface);
    return r ? rangeAtEdge(surface, r, dir) : false;
  }

  // The same edge test for the SELECTION'S FOCUS point, so Shift+Arrow can
  // tell when a text selection has reached the cell's boundary.
  function selectionFocusAtEdge(surface, dir) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !surface.contains(sel.focusNode)) return false;
    const r = document.createRange();
    r.setStart(sel.focusNode, sel.focusOffset);
    r.collapse(true);
    return rangeAtEdge(surface, r, dir);
  }

  // caretPositionFromPoint() HIT-TESTS, so the target line must be on
  // screen and not under the fixed .ed-toolbar, or the point resolves to
  // whatever is painted there instead. With `onLastLine` given, the LINE is
  // what is brought into reach, not the surface's top: for a surface taller
  // than the viewport, revealing its top pushes its last line off-screen.
  // Without it (a selected block, a cell entered by ←/→), the top.
  function scrollSurfaceIntoReach(surface, onLastLine) {
    surface.scrollIntoView({ block: 'nearest' });
    const bar = document.querySelector('.ed-toolbar');
    const barBottom = bar ? bar.getBoundingClientRect().bottom : 0;
    const bounds = onLastLine === undefined ? null : surfaceLineBounds(surface);
    let top;
    let bottom;
    if (bounds) {
      top = onLastLine ? bounds.bottom - bounds.lastH : bounds.top;
      bottom = onLastLine ? bounds.bottom : bounds.top + bounds.firstH;
    } else {
      top = surface.getBoundingClientRect().top;
      bottom = top;
    }
    if (top < barBottom) window.scrollBy(0, top - barBottom - 8);
    else if (bottom > window.innerHeight) window.scrollBy(0, bottom - window.innerHeight + 8);
  }

  // Collapsed caret on the surface's first line (or last, `onLastLine`) at
  // the character nearest `x`. No x, an empty surface, or a point that
  // resolves outside the surface → the line's start (first) / end (last).
  function landCaretAtX(surface, x, onLastLine) {
    scrollSurfaceIntoReach(surface, onLastLine);
    const fallback = () => {
      if (onLastLine) placeCaretAtEnd(surface); else placeCaretAtSurfaceStart(surface);
    };
    const bounds = surfaceLineBounds(surface);
    if (!bounds || x === null) { fallback(); return; }
    const box = surface.getBoundingClientRect();
    const y = onLastLine ? bounds.bottom - bounds.lastH / 2 : bounds.top + bounds.firstH / 2;
    const px = Math.min(Math.max(x, box.left + 1), box.right - 1);
    let node = null;
    let offset = 0;
    if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(px, y);
      if (p) { node = p.offsetNode; offset = p.offset; }
    } else if (document.caretRangeFromPoint) {
      const rr = document.caretRangeFromPoint(px, y);
      if (rr) { node = rr.startContainer; offset = rr.startOffset; }
    }
    if (!node || !surface.contains(node)) { fallback(); return; }
    window.getSelection().setBaseAndExtent(node, offset, node, offset);
  }

  // Puts the caret (or the block selection) on `blockEl` arriving from
  // direction `delta`: from above (+1) onto its first line, from below (-1)
  // onto its last.
  function arrowLandOn(blockEl, delta, x) {
    const surface = focusableSurfaceOf(blockEl);
    if (!surface) {
      // No typing surface (fenced code, blockquote, hr, a degraded block):
      // stop ON it as a one-block selection. setBlockSelection() moves the
      // roving focus to its wrapper, which is where the plain-arrow, Enter
      // and Delete branches of the document keydown pick it up.
      const rec = blockRecOf(blockEl);
      if (!rec || rec.endLine < rec.startLine) return;
      setBlockSelection({ anchorLine: rec.startLine, focusLine: rec.startLine });
      scrollSurfaceIntoReach(blockEl);
      return;
    }
    const tableEl = blockEl.querySelector('table');
    if (tableEl && surface.classList.contains('ed-wys-cell')) {
      // Entering a table: the header row from above, the last row from
      // below, in the column whose span holds x (nearest centre otherwise).
      const rows = allRowsOf(tableEl);
      const row = delta > 0 ? rows[0] : rows[rows.length - 1];
      const cells = Array.prototype.slice.call(row.cells);
      const ax = x !== null ? x : arrowGoalX;
      let cell = cells[0];
      if (ax !== null) {
        let best = Infinity;
        cells.forEach((c) => {
          const r = c.getBoundingClientRect();
          const d = ax >= r.left && ax <= r.right ? 0 : Math.abs((r.left + r.right) / 2 - ax);
          if (d < best) { best = d; cell = c; }
        });
      }
      cell.focus({ preventScroll: true });
      landCaretAtX(cell, ax, delta < 0);
      return;
    }
    surface.focus({ preventScroll: true });
    landCaretAtX(surface, x, delta < 0);
  }

  // All four arrows inside a table cell, once the caret is at that text
  // boundary. Moving within the table is not a burst switch — the burst
  // spans the whole table and the cell's own focusin updates activeCellEl —
  // so nothing commits here. Leaving the table (header ↑, last row ↓) goes
  // through the block walk, which resolves the burst first.
  function moveTableCellByArrow(cellEl, key, x) {
    const tableEl = cellEl.closest('table');
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      const cells = tableCellsOf(tableEl);
      const i = cells.indexOf(cellEl) + (key === 'ArrowLeft' ? -1 : 1);
      if (i < 0 || i >= cells.length) return false;
      cells[i].focus({ preventScroll: true });
      scrollSurfaceIntoReach(cells[i]);
      if (key === 'ArrowLeft') placeCaretAtEnd(cells[i]); else placeCaretAtSurfaceStart(cells[i]);
      return true;
    }
    const delta = key === 'ArrowUp' ? -1 : 1;
    const rows = allRowsOf(tableEl);
    const r = rows.indexOf(cellEl.parentElement) + delta;
    if (r < 0 || r >= rows.length) {
      walkToAdjacentBlockByArrow(tableEl.closest('.ed-block'), delta, x);
      return true;
    }
    const target = rows[r].cells[Math.min(colIndexOf(cellEl), rows[r].cells.length - 1)];
    target.focus({ preventScroll: true });
    landCaretAtX(target, x, delta < 0);
    return true;
  }

  // The arrow sibling of walkToAdjacentBlockByTab(), with the same order:
  // resolve the open burst FIRST (its commit can re-render .content), then
  // find the destination in the document that exists afterwards.
  //
  // The leaving block's commit CAN change the source line count — a table row
  // inserted inside the burst adds one — which moves the destination's start
  // line when it lies below, so its identity alone stops re-resolving the
  // moment the commit was a full render (the first one after a page load
  // always is). The SOURCE block's own start line does not move under its
  // own edit, so the destination is re-derived as its neighbour first; the
  // identity is the fallback for a commit that removed the source block.
  // What is typed before the caret is there is typed there then, whatever is pressed next.
  function walkToAdjacentBlockByArrow(fromBlockEl, delta, x) { return typeAhead(() => walkByArrow(fromBlockEl, delta, x), true); }
  async function walkByArrow(fromBlockEl, delta, x) {
    const step = (el) => (delta > 0 ? el.nextElementSibling : el.previousElementSibling);
    const nextBlock = (el) => {
      let n = el ? step(el) : null;
      while (n && !n.classList.contains('ed-block')) n = step(n);
      return n;
    };
    // v3.43.2: an empty line the writer asked for is written, as leaving it
    // by a click does, and the walk goes on from the row it became.
    if (leavesEnterRow(null) && pageState.transient.el === fromBlockEl) {
      if (!nextBlock(fromBlockEl)) return;
      const line = await transientToRows(fromBlockEl, 1);
      fromBlockEl = line === null ? null : blockElAtLine(line);
      if (!fromBlockEl) return;
    }
    // v3.14.0 T5: leaving a transient. Empty: it wrote nothing, so it is
    // removed and the walk lands on the real neighbour — no render. With
    // text: it is committed first (commitLinesAtTransient() records
    // transientLandedLine) and the walk goes on from the paragraph it became.
    if (isTransient(fromBlockEl)) {
      if (transientSurfaceEmpty(fromBlockEl)) {
        const target = nextBlock(fromBlockEl);
        if (!target) return;
        if (!transientIsOnlyBlock(fromBlockEl)) removeTransient();
        if (x !== null) arrowGoalX = x;
        arrowLandOn(target, delta, x !== null ? x : arrowGoalX);
        return;
      }
      pageState.transientLandedLine = null;
      if (!(await switchAwayFrom()) || pageState.transientLandedLine === null) return;
      fromBlockEl = blockElAtLine(pageState.transientLandedLine);
      if (!fromBlockEl) return;
    }
    let dest = nextBlock(fromBlockEl);
    if (!dest) return;
    const destWasTransient = isTransient(dest);
    const srcStartLine = (blockRecOf(fromBlockEl) || {}).startLine;
    const destIdentity = captureBlockIdentity(dest);
    const ok = await switchAwayFrom();
    if (!ok) return;
    if (!document.body.contains(dest)) {
      const srcRec = docState.blocks.find((b) => b.startLine === srcStartLine);
      const liveSrc = srcRec
        ? document.querySelector('.ed-block[data-block-id="' + srcRec.id + '"]') : null;
      dest = (liveSrc && nextBlock(liveSrc)) || refindBlock(dest, destIdentity);
      // A transient destination is gone with the render that committed the
      // source; there is nothing to re-resolve and nothing was dropped.
      if (!dest) { if (!destWasTransient) showError(DROPPED_GESTURE_MESSAGE); return; }
    }
    if (x !== null) arrowGoalX = x;
    arrowLandOn(dest, delta, x !== null ? x : arrowGoalX);
  }

  return {
    arrowWalkKeydown, caretClientX, caretAtEdge, selectionFocusAtEdge, arrowLandOn, moveTableCellByArrow,
    walkToAdjacentBlockByArrow,
    get arrowGoalX() { return arrowGoalX; },
    set arrowGoalX(v) { arrowGoalX = v; },
  };
}

return { create };
});
