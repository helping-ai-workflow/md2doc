'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageRenderApply` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageRenderApply = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// A render put on the page: only the blocks that changed when what is on the page is still what was drawn last, all of it
// otherwise. Everything that pointed into the blocks it replaces is let go, re-armed or pointed at the new ones here.
//
// Document: blocks.
// Render state: drawnParts.
// State read: nothing.
// State written: transient.
// Gives: domMatchesLastRender, patchableDom, transientKeptThroughRender, restoreKeptTransient.
function create(page) {
  const {
    pageState, renderState, docState, contentEl, transientSurfaceEmpty, transientIsOnlyBlock, blockElAtLine,
    blockRecOf,
  } = page;

  // v3.2.0 Task F: patch-vs-fallback dispatch.
  //
  // `scrollY`/`declaredRange` are rerenderAll()'s own pre-fetch captures
  // (see its comments) — applyFullRender() needs them for the same
  // window.scrollTo()/rebuildBlockSelection() calls the tail always made,
  // but as a sibling function it cannot reach rerenderAll()'s locals by
  // closure, so they ride along here instead.
  //
  // `scrollY` is forwarded to applyFullRender() ONLY (controller ruling F3):
  // the fallback needs it because `contentEl.innerHTML = ...` destroys and
  // rebuilds every node, collapsing the scroll extent to zero for an instant;
  // the patch path leaves the prefix and suffix nodes attached, so the scroll
  // position never moves and re-applying a pre-fetch scrollY would fight the
  // browser (the reader may legitimately be somewhere else by the time the
  // response lands).
  //
  // `editRange` gates the patch attempt AS A BOOLEAN and in no other way: the
  // 3 call sites with no committed op pass nothing and fall back by contract.
  // Its VALUE is forwarded to patchmap(), which never reads it (決議 4(b) — it
  // is advisory, and seeding the span from an op's line range measurably
  // widens the answer), so neither the direction nor the width of the range
  // affects the plan. The first commit after a page load is ALWAYS a full
  // render. That is specified behaviour, not a bug: the parts it would be
  // compared against were read back off the page (`partsAreSeeded`,
  // render-state.js), and patchmap() diffs the strings.
  // Fix round 2: applyPatch()'s index arithmetic addresses `contentEl`'s
  // element children POSITIONALLY against `renderState.drawnParts`. That
  // correspondence is not free — several gestures mutate .content's child list DIRECTLY, in the
  // window between two renders, and every one of them breaks it:
  //
  //   :insertListItemAfter()   inserts a PROVISIONAL li (no data-block-id at
  //                            all) as a sibling before its own commit renders
  //   :splitListItemAtCaret()  same shape, on Enter inside a li
  //   :duplicateListItem()     inserts cloneNode()d copies, which carry the
  //                            ORIGINAL's data-block-id — duplicated ids
  //   :moveListItem()          re-inserts existing li elements at a new
  //                            position: the COUNT is unchanged and every id
  //                            is still present, only the ORDER moved
  //   :removeListItem()        REMOVES li elements outright (the Backspace-
  //                            join and multi-item-delete paths), so the
  //                            child count drops below the parts'
  //                            before the render that would explain it
  //
  // MEASURED on the ＋→清單 gesture with a dirty burst open on the anchor
  // (test/editor-client-runtime.test.js:3918): two commits land back to back,
  // and at the second one there are 3 parts while contentEl has 4
  // children. patchmap computes a zero-width insertion at index 2, the removal
  // loop removes nothing, and the fragment is inserted BEFORE the provisional
  // node — which nobody then removes. Four li blocks where three belong. The
  // fallback never had the problem: `innerHTML =` wipes whatever the gesture
  // left behind.
  //
  // So the patch path checks, cheaply and positionally, that the DOM still
  // reads exactly as the last render left it: same number of children, and
  // child i still carrying block i's id. Any of the four mutations above fails
  // one of those, and that render falls back — i.e. exactly the pre-v3.2.0
  // behaviour for those gestures, which is why this cannot regress them.
  //
  // ⚠ What it does NOT check is whether a kept node's MARKUP still equals the
  // part that produced it — a gesture that rewrites an attribute in place
  // (data-indent, data-list-start) without changing the child list passes this
  // guard. That is a different family (kept nodes carrying stale local state)
  // and is tracked separately; do not grow this predicate into it without
  // measuring the cost, because unlike this walk that one is not O(1) per node.
  function domMatchesLastRender() {
    if (!Array.isArray(renderState.drawnParts) || !Array.isArray(docState.blocks)) return false;
    if (docState.blocks.length !== renderState.drawnParts.length) return false;
    const kids = contentEl.children;
    if (kids.length !== renderState.drawnParts.length) return false;
    for (let i = 0; i < kids.length; i++) {
      // Compared against blocks[i].id rather than against `i`: the two are the
      // same today (blockmap.js hands out a positional ordinal, which is what
      // makes patchmap's idDelta rewrite work at all) but the JOIN KEY is the
      // id, and stating it that way is what keeps this honest if that identity
      // is ever relaxed.
      if (kids[i].getAttribute('data-block-id') !== String(docState.blocks[i].id)) return false;
    }
    return true;
  }

  // v3.30.0 (perf): the DOM a patch may still be applied to when it does not
  // read exactly as the last render left it. Two gestures put a child with no
  // data-block-id into `.content` ahead of their own commit: the transient
  // being committed (resolveTransientBurst()) and the right half a paragraph or
  // a list item split draws (splitSurfaceAtCaret(), insertListItemAfter()).
  // Each forced the full redraw, about half a second on a spec-sized document,
  // where the full redraw's only effect on that child is to take it away. A
  // patch takes it away too, when every such child sits inside the span the
  // patch replaces (patchmap.js cover()): the result is the same child list.
  // Anything else (a clone, a moved or a missing block) still falls back, as domMatchesLastRender()
  // describes. → { extras } (empty when the DOM reads exactly), or null.
  function patchableDom() {
    if (domMatchesLastRender()) return { extras: [] };
    if (!Array.isArray(renderState.drawnParts) || !Array.isArray(docState.blocks) || docState.blocks.length !== renderState.drawnParts.length) return null;
    const extras = [];
    let real = 0;
    for (const el of Array.prototype.slice.call(contentEl.children)) {
      if (el.hasAttribute('data-block-id')) {
        if (real >= docState.blocks.length || el.getAttribute('data-block-id') !== String(docState.blocks[real].id)) return null;
        real++;
      } else if ((pageState.transient && el === pageState.transient.el) ||
                 (el.classList.contains('ed-block') && /^(paragraph|li)$/.test(el.getAttribute('data-block-type')) &&
                  !el.hasAttribute('data-ed-transient') && !el.hasAttribute('data-list-para'))) {
        extras.push({ el: el, after: real - 1 });   // `after`: the real child before it
      } else {
        return null;
      }
    }
    if (real !== renderState.drawnParts.length) return null;
    return { extras: extras };
  }

  // ── v3.17.3 B10: which transient a render keeps ───────────────────────
  //
  // A render replaces every `.content` child, so it used to drop the
  // transient with them (D3). That took away the empty paragraph an Enter at
  // a block's start leaves ABOVE the caret as soon as the block below it was
  // committed: measured, Enter at `Omega.`'s start, type X, then ArrowUp —
  // the paragraph was gone and the caret landed in `Alpha.` at offset 1; a
  // click on it instead left focus on the body. This is the one rule for that
  // (Task 7's nested-list commit goes through it too): an EMPTY transient
  // whose whole neighbourhood above sits before the render's edit — the
  // edit starts at or below the first real block after it — is the same
  // element after the render, back after the block it followed (the lines
  // above the edit do not move, so that block keeps its start line), still
  // `transient`, and focused again if it had focus. Anything else is dropped
  // as before: a transient with text is committed by its own path, never
  // rendered over; an edit at or above it may have moved or removed the block
  // it follows; a reconciliation redraw restores no transient.
  // R29 (fix round 1): and only while the user is still at it — focus is in
  // the transient, or in the block right below it that this render commits
  // (the caret an Enter at that block's start left there; an ArrowUp held
  // behind the commit still has it there when this runs). A transient the
  // user has left (a press into another block) is not kept: it was never
  // written, so it goes as an empty transient that was left goes (D3), and
  // while one stands on screen outside the span a render replaces, that render
  // is a full one (patchableDom(), v3.30.0: before, every render was).
  //   → null, or { t, anchorLine, focused }; anchorLine null = top of
  //     `.content`.
  function transientKeptThroughRender(editRange, isReconcile) {
    const t = pageState.transient;
    if (!t || (t.writing && t.keepRow) || isReconcile || !editRange || !t.el.isConnected || t.el.parentNode !== contentEl) return null;
    if (!transientSurfaceEmpty(t.el) || transientIsOnlyBlock(t.el)) return null;
    const realSibling = (step) => {
      let n = step(t.el);
      while (n && !(n.classList.contains('ed-block') && n.getAttribute('data-block-id') !== null)) n = step(n);
      return n;
    };
    const belowEl = realSibling((n) => n.nextElementSibling);
    const below = blockRecOf(belowEl);
    if (!below || editRange.startLine < below.startLine) return null;
    const ae = document.activeElement;
    if (!ae || !(t.el.contains(ae) || belowEl.contains(ae))) return null;
    const aboveEl = realSibling((n) => n.previousElementSibling);
    const above = aboveEl ? blockRecOf(aboveEl) : null;
    if (aboveEl && !above) return null;
    return { t, anchorLine: above ? above.startLine : null, focused: t.el.contains(document.activeElement) };
  }

  // applyFullRender()'s half, against the new `blocks`: the element goes back
  // right after the block now starting at `anchorLine`. A block no longer
  // there leaves it dropped.
  function restoreKeptTransient(kept) {
    const el = kept.t.el;
    const after = kept.anchorLine === null ? null : blockElAtLine(kept.anchorLine);
    if (kept.anchorLine !== null && !after) return;
    if (after) after.parentNode.insertBefore(el, after.nextSibling);
    else contentEl.insertBefore(el, contentEl.firstChild);
    // M1 (fix round 1): `stayEl` is nulled, not re-pointed at the block now
    // below. burstUndo() reads it as "Ctrl+Z in that block takes the
    // transient away as the Enter's undo step", which holds only while
    // nothing has been committed since the Enter. This render committed
    // something (it has an editRange), so the next Ctrl+Z belongs to that
    // newer op; taking the older Enter's transient first would undo out of
    // order. The transient goes when it is left (D3).
    kept.t.stayEl = null;
    pageState.transient = kept.t;
  }

  return {
    domMatchesLastRender, patchableDom, transientKeptThroughRender, restoreKeptTransient,
  };
}

return { create };

});
