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
// State read: transient.
// State written: nothing.
// Gives: domMatchesLastRender, patchableDom.
function create(page) {
  const {
    pageState, renderState, docState, contentEl,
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

  return {
    domMatchesLastRender, patchableDom,
  };
}

return { create };

});
