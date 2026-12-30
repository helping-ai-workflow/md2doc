'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageToolbarContext` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageToolbarContext = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// What the two toolbars report on, measured fresh each time: the block, which marks the
// selection is in, what is open or running. The rule that makes a button on, off or grey out of
// it is lib/editor/toolbar-model.js.
//
// State read: selToolbarEditEl, findBarEl.
// State written: nothing.
// Document: lines.
// Gives: hasFormattableSelection, toolbarContext.
function create(page) {
  const {
    pageState, headingDepthOf, mdPaneLib, docState, documentIsDirty, isListParaEl, isTransient,
    transientSurfaceEmpty, depthTransientListTbIds, wholeSelectionMark, trimRangeToText,
    overlappingMarks, wrapRefusedInCode, blockRecOf, liveToolbarBlock, shortcutSheetIsOpen,
    viewMode, exportRuns,
  } = page;

  // Final review item 5: the EXACT predicate applyMarkToggle() and
  // applyLinkToggle() gate on — all four of their conditions, not three.
  // Kept as one function so the toolbar's enablement and the actions' own
  // refusal cannot drift apart: whenever this says true, both actions run.
  //
  // The fourth condition (containment) is the one `hasSelection` used to
  // omit, and it is reachable: a drag-select that STARTS inside an open
  // burst and ENDS in the next block leaves the selection non-collapsed with
  // `selToolbarEditEl` still set. The floating selection toolbar already
  // asks this same question of itself and correctly hides (see its
  // selectionchange listener, page/sel-toolbar.js), but updateToolbar() still ran and lit
  // the five inline-format buttons over a selection every one of them
  // silently refuses — precisely the dead-button failure this version's
  // enablement wiring exists to remove.
  function hasFormattableSelection(sel) {
    if (!pageState.selToolbarEditEl || !sel || sel.rangeCount === 0 || sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    if (range.collapsed) return false;
    return pageState.selToolbarEditEl.contains(range.startContainer) &&
      pageState.selToolbarEditEl.contains(range.endContainer);
  }

  // The mark elements the toolbars toggle. 'U' is here because .ed-seltb has a
  // U button (buildSelToolbar(), page/sel-toolbar.js); toolbar-model.js's
  // MARK_TAG_BY_ID covers the fixed toolbar's inline group and does not
  // mention it.
  const MARK_TAGS = ['STRONG', 'EM', 'DEL', 'CODE', 'A', 'U'];

  // v3.3.0 (F2): which of those marks the current selection is in, as the
  // four-state vocabulary both toolbars paint from — or null when there is no
  // formattable selection at all. The three non-null states below name the
  // branch applyMarkToggle() would take on that tag, in its own order:
  //
  //   'whole'   `wholeSelectionMark()` hit — the unwrap branch.
  //   'partial' `overlappingMarks()` non-empty — the extend-and-unwrap branch.
  //   'none'    neither — the wrap branch, which would wrap something.
  //   'inert'   neither, and the wrap branch would refuse.
  //
  // Two things about 'inert' are load-bearing and neither is guessable from
  // the button:
  //
  //  * It is asked per tag, not once. Only applyMarkToggle()'s THIRD branch is
  //    guarded by trimRangeToText(); the first two run to completion on an
  //    all-whitespace selection. MEASURED: with the single space inside
  //    `**bold text**` selected, pressing B took the unwrap branch — the
  //    <strong> was gone, the paragraph's text was unchanged, and the file
  //    saved back with no `**` in it. So drawing every button inert there
  //    would grey out a button that acts.
  //  * (v3.17.8 D2) A selection wholly inside one <code> makes every other
  //    tag's would-wrap state 'inert' too, 'A' included: wrapRefusedInCode().
  //  * Otherwise 'A' never reaches it. The link button does not go through
  //    applyMarkToggle() at all — applyLinkToggle() has the same first two
  //    branches, and since v3.4.0 its third refuses an all-whitespace
  //    selection through trimRangeToText() before the URL field opens. The
  //    button still acts on every other selection, and the toolbar's enabled
  //    state is a different question from whether this one press does
  //    anything, so 🔗 is never drawn inert here.
  //
  // trimRangeToText() is tag-independent, so it is asked once. It is asked
  // with a CLONE: it calls setStart/setEnd on the range it is handed whenever
  // it returns true, and this function runs on every selectionchange, so the
  // live range would have the user's own selection edges pulled in off every
  // caret move that the open burst's selectionchange listener hears. `wholeSelectionMark()` and `overlappingMarks()` take the live
  // range. test/editor-journey.test.js drives a keyboard selection across a
  // marked run and asserts, at each step, that the range's boundary points are
  // byte-identical either side of the selectionchange dispatch and that the
  // string it covers has grown by one character. Ablated to check the suite can
  // see it: putting a setStart() into wholeSelectionMark(), and again into
  // overlappingMarks(), each turned the suite red.
  function selectionMarkStates(sel) {
    if (!hasFormattableSelection(sel)) return null;
    const root = pageState.selToolbarEditEl;
    const range = sel.getRangeAt(0);
    const trimmed = range.cloneRange();
    const wrappable = trimRangeToText(trimmed);
    const out = {};
    for (const tag of MARK_TAGS) {
      if (wholeSelectionMark(range, tag, root)) out[tag] = 'whole';
      else if (overlappingMarks(range, tag, root).length > 0) out[tag] = 'partial';
      else if (wrapRefusedInCode(wrappable ? trimmed : range, tag, root)) out[tag] = 'inert';   // v3.17.8 D2, trimmed as the wrap sees it
      else if (wrappable || tag === 'A') out[tag] = 'none';
      else out[tag] = 'inert';
    }
    return out;
  }

  // ctx for toolbarModel.deriveState(). Every field is read off the DOM /
  // `lines` at call time; nothing is cached, so a stale value cannot outlive
  // a render.
  function toolbarContext() {
    const blockEl = liveToolbarBlock();
    const blockType = blockEl ? blockEl.getAttribute('data-block-type') : null;
    let headingDepth = 1;
    if (blockType === 'heading') {
      const rec = blockRecOf(blockEl);
      if (rec && rec.endLine >= rec.startLine) headingDepth = headingDepthOf(docState.lines[rec.startLine - 1]);
    }
    const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
    return {
      blockType: blockType,
      indent: blockEl ? (Number(blockEl.getAttribute('data-indent')) || 0) : 0,
      headingDepth: headingDepth,
      inList: blockType === 'li',
      listOrdered: !!blockEl && blockEl.getAttribute('data-list-type') === 'ol',
      // The mark buttons act through applyMarkToggle()/applyLinkToggle();
      // hasFormattableSelection() (just above) is their refusal test spelled
      // once, rather than a looser "is anything selected anywhere on the page".
      hasSelection: hasFormattableSelection(sel),
      // The identity behind that boolean: selectionMarkStates() (just above)
      // measures it here because toolbar-model.js may not touch the DOM, and
      // .ed-seltb is painted from the same measurement — see updateToolbar().
      marks: selectionMarkStates(sel),
      // v3.4.0 §3: the `save` button's own state. documentIsDirty() (just
      // above burstHasUncommittedEdit()'s own comment) is the SAME
      // expression setDirty() paints the title dot from — not a second copy
      // of it.
      dirty: documentIsDirty(),
      // v3.14.0 T4 (D15): 'empty' | 'text' on a transient paragraph, else null.
      transient: blockEl && isTransient(blockEl)
        ? (transientSurfaceEmpty(blockEl) ? 'empty' : 'text') : null,
      // v3.18.0 T4 (design §6): a list item's continuation paragraph, a
      // committed one or a depth transient — text only (PR-8).
      inListPara: isListParaEl(blockEl),
      // Final review I1 (R22): the list buttons that still make a sibling
      // item there (an empty depth transient made from a nested item).
      listParaItems: isListParaEl(blockEl) ? depthTransientListTbIds(blockEl) : [],
      // v3.27.0: 尋找與取代 and 鍵盤快捷鍵 are pressed while their panel is open.
      findOpen: !!pageState.findBarEl,
      shortcutsOpen: shortcutSheetIsOpen(),
      // v3.42.0: which of the three views is up (setViewMode()).
      mdPane: viewMode() !== 'page',
      viewButton: mdPaneLib ? mdPaneLib.modeButton(viewMode()) : null,
      // v3.26.0: 匯出 is off while an export runs (exportRun below).
      exporting: exportRuns(),
    };
  }

  return {
    hasFormattableSelection, toolbarContext,
  };
}

return { create };

});
