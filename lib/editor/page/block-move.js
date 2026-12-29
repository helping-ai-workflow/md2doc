'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageBlockMove` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageBlockMove = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// What a ⠿ action takes with it, and the one-step moves (⠿ 上移 / 下移,
// Ctrl+Shift+↑ / ↓). The rules are the pure lib/editor/block-units.js.
//
// State read: blockSelection, blocks, lines.
// State written: nothing.
// Gives: wholeSpanOf, moveBlockByKey, canStep.
function create(page) {
  const {
    pageState, blockUnits, selectionLib, blockDropCandidates, blockRecOf, performBlockDrop, editSurfaceOf, selectionSnapshotIn,
    blockContentEl, restoreSelection, isBlankRow,
  } = page;

  const sourceOf = (rec) => (rec && (rec.type === 'html' || rec.type === 'paragraph')
    ? pageState.lines.slice(rec.startLine - 1, rec.endLine).join('\n') : '');

  // The records `recs` stand for when a ⠿ action keeps html whole: an element
  // like <details> with blank lines inside is several blocks, and an action on
  // one end of it takes everything between its tags. null when that is just
  // `recs`.
  function wholeSpanOf(recs) {
    const all = pageState.blocks;
    const i = all.indexOf(recs[0]);
    const j = all.indexOf(recs[recs.length - 1]);
    const pairs = blockUnits.htmlPairs(all.map((r) => ({ type: r.type, para: r.listPara, text: sourceOf(r) })));
    const [from, to] = blockUnits.wholeRange(pairs, i, j);
    return i < 0 || (from === i && to === j) ? null : all.slice(from, to + 1);
  }

  // One step for the block at `at`, or for the selection it is part of, in
  // blockDropCandidates() order, a line not written yet included.
  function stepFrom(els, at, dir) {
    if (at < 0) return null;
    const set = selectionLib.resolveMembership(pageState.blockSelection, pageState.blocks, blockRecOf(els[at])).members;
    const place = (rec) => els.findIndex((el) => blockRecOf(el) === rec);
    const recs = els.map((el) => {
      const type = el.getAttribute('data-block-type');
      return { type, indent: el.getAttribute('data-indent'), para: type === 'paragraph' && el.getAttribute('data-list-para') === '1',
        blank: isBlankRow(el), text: sourceOf(blockRecOf(el)) };
    });
    const pairs = blockUnits.htmlPairs(recs);
    const [i, j] = set.length > 1
      ? blockUnits.wholeRange(pairs, place(set[0]), place(set[set.length - 1])) : blockUnits.wholeRange(pairs, at, at);
    return blockUnits.stepOf(recs, pairs, i, j, dir);
  }

  function canStep(el, dir) {
    const els = blockDropCandidates();
    return stepFrom(els, els.indexOf(el), dir) !== null;
  }

  // One step of a move, as a drop on the ⠿ drag's own targets. The caret is
  // put back in the moved block, at the same character, when that block is
  // found again at its new place with the same text.
  async function moveBlockByKey(el, dir) {
    const els = blockDropCandidates();
    const i = els.indexOf(el);
    const step = stepFrom(els, i, dir);
    if (!step) return;
    const dropTarget = step.at < els.length ? { mode: 'before-block', blockIndex: step.at } : { mode: 'append' };
    const landing = step.to + (i - step.from);
    const surface = editSurfaceOf(document.activeElement);
    const snap = surface && el.contains(surface) ? selectionSnapshotIn(surface) : null;
    const cellIndex = surface && surface.classList.contains('ed-wys-cell')
      ? Array.prototype.indexOf.call(el.querySelectorAll('.ed-wys-cell'), surface) : -1;
    const text = el.textContent;
    await performBlockDrop({ sourceIndex: i, dropTarget, base: step.base, dragging: true });
    const moved = blockDropCandidates()[landing];
    if (!moved || moved.textContent !== text || pageState.blockSelection) return;
    const into = cellIndex >= 0 ? moved.querySelectorAll('.ed-wys-cell')[cellIndex] : blockContentEl(moved);
    if (!into || !into.isContentEditable) return;
    into.focus();
    if (snap && snap.anchor !== null) restoreSelection(into, snap.anchor, snap.focus);
  }

  return {
    wholeSpanOf, moveBlockByKey, canStep,
  };
}

return { create };
});
