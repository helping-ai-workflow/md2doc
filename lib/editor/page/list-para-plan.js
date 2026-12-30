'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageListParaPlan` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageListParaPlan = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// How a new paragraph inside a list is written, without writing it:
// commitTransientAsListPara() in client.js commits the plan, and a draft
// (drafts.js) reads it. The rules are in the comment above that function.
//
// State read: nothing.
// State written: nothing.
// Gives: LIST_PARA_STAND_ID, planTransientAsListPara.
function create(page) {
  const {
    previousBlockEl, listParaParentFrom, listParaSpanOf, bystanderCarryOver, serializeListEls,
    runRangeOfBlocks, commitRangeEdit,
  } = page;

  const LIST_PARA_STAND_ID = 'list-para-new';
  const EMPTY_LIST_ITEM_LINE_RE = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]+\[[ xX]\])?[ \t]*$/;
  // The write alone, pure over `state` (the draft reads it too); null = refused.
  function planTransientAsListPara(el, newLines, state) {
    const k = Number(el.getAttribute('data-indent')) || 0;
    const parent = listParaParentFrom(previousBlockEl(el), k);
    // The same gate depthTransientRefused() asks before the transient is made.
    const span = listParaSpanOf(parent, el);
    if (!span || span.indexOf(el) === -1) return null;
    const stand = document.createElement('div');
    stand.className = 'ed-block';
    stand.setAttribute('data-block-type', 'paragraph');
    stand.setAttribute('data-list-para', '1');
    stand.setAttribute('data-indent', String(k));
    stand.setAttribute('data-block-id', LIST_PARA_STAND_ID);
    const els = span.map((x) => (x === el ? stand : x));
    const carry = Object.assign({}, bystanderCarryOver(span, el) || {});
    // Review I2 (ruling R16): an EMPTY parent (`- [ ] `, `-`, `1.`) is not
    // replayed: re-serialized, it gets list-md.js's U+200B for an empty item
    // followed by its own continuation. Replayed as `- [ ] `, marked folded the
    // new P into it on the next read (one item, lines 1–4).
    const parentId = parent.getAttribute('data-block-id');
    if (parentId !== null && carry[parentId] && carry[parentId].length === 1 &&
        EMPTY_LIST_ITEM_LINE_RE.test(carry[parentId][0])) delete carry[parentId];
    // A paragraph line's own leading whitespace is not content (and four of
    // it would be code): the column is the serializer's to state.
    carry[LIST_PARA_STAND_ID] = newLines.map((l) => String(l).replace(/^[ \t]+/, ''));
    const out = serializeListEls(els, { carryOver: carry });
    if (out.unsupported.length) return null;
    const at = out.lineMeta.findIndex((m) => m.blockId === LIST_PARA_STAND_ID);
    const range = runRangeOfBlocks(state, span);
    if (at < 0 || !range) return null;
    return { out, at, range, result: commitRangeEdit(state, range.startLine, range.endLine, out.md) };
  }

  return {
    LIST_PARA_STAND_ID, planTransientAsListPara,
  };
}

return { create };

});
