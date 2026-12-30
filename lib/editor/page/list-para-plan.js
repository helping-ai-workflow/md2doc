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
// And the code an item holds (`data-held`): withOwnCode() names the items with the
// code right below their text, which goes where they go; removeOwnCode() takes a
// selected one out of its item.
//
// Document: blocks, commit, lines, rollback.
// State read: nothing.
// State written: nothing.
// Gives: LIST_PARA_STAND_ID, planTransientAsListPara, withOwnCode, withOwnText, heldCannotMove, openCode, intoOpenCode, removeOwnCode.
function create(page) {
  const {
    docState, listMd, mdBlank, commitListParaRemoval, declareCollapse, safeRerenderAll, blockRecOf, nextBlockEl, previousBlockEl,
    listParaParentFrom, listParaSpanOf, bystanderCarryOver, serializeListEls,
    runRangeOfBlocks, commitRangeEdit, refuseStructuralListEdit, SWALLOW_MESSAGE,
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
    if (out.refusing.length) return null; // not what the carried items hold: they are written back as they are
    const at = out.lineMeta.findIndex((m) => m.blockId === LIST_PARA_STAND_ID);
    const range = runRangeOfBlocks(state, span);
    if (at < 0 || !range) return null;
    return { out, at, range, result: commitRangeEdit(state, range.startLine, range.endLine, out.md) };
  }

  const depthOf = (el) => Number(el.getAttribute('data-indent')) || 0;
  // (Below its child items too, when they are in the set.)
  function withOwnCode(liEls, paras) {
    const out = [];
    liEls.forEach((li, i) => {
      if (out.indexOf(li) === -1) out.push(li);
      const owns = liEls.slice(0, i + 1).filter((x) => !x.hasAttribute('data-list-para') && depthOf(x) < depthOf(li)).concat(li.hasAttribute('data-list-para') ? [] : li);
      const isTheirs = (n) => {
        let p = previousBlockEl(n);
        for (; p && depthOf(p) >= depthOf(n); p = previousBlockEl(p));
        return owns.indexOf(p) !== -1;
      };
      for (let n = nextBlockEl(li); n && (paras ? n.hasAttribute('data-list-para') : n.hasAttribute('data-held')) && isTheirs(n); n = nextBlockEl(n)) if (out.indexOf(n) === -1) out.push(n);
    });
    return out;
  }
  // What moves with items that go a level in or out: their paragraphs too.
  const withOwnText = (liEls) => withOwnCode(liEls, true);
  // Code with a line left of its item's text: where the item moves, it cannot follow.
  function heldCannotMove(el) {
    return el.hasAttribute('data-held') && !listMd.heldMoves(docState.lines, docState.blocks, blockRecOf(el));
  }
  function openCode(el) {
    const rec = el && el.hasAttribute('data-held') ? blockRecOf(el) : null;
    return !!rec && listMd.openFence(docState.lines.slice(rec.startLine - 1, rec.endLine));
  }
  // Would a block at `depth` right below `el` become part of its code? Then it is said, and nothing moves.
  function intoOpenCode(el, depth) {
    if (!openCode(el) || depth < depthOf(el)) return false;
    refuseStructuralListEdit(SWALLOW_MESSAGE);
    return true;
  }
  async function removeOwnCode(el, selection) {
    const rec = el.hasAttribute('data-held') ? blockRecOf(el) : null;
    if (!rec || !selection || selection.anchorLine !== rec.startLine || selection.focusLine !== rec.startLine) return false;
    const i = docState.blocks.indexOf(rec);
    declareCollapse(null);
    const result = docState.commit((st) => {
      // Text right below it would become the text above it.
      const below = st.blocks[i + 1];
      const joins = below && below.listPara && !below.held && below.startLine === rec.endLine + 1 && !mdBlank(st.lines[rec.startLine - 2]);
      return joins ? commitRangeEdit(st, rec.startLine, rec.endLine, '')
        : commitListParaRemoval(st, rec, st.blocks[i - 1] || null, below || null);
    });
    if (!(await safeRerenderAll())) docState.rollback(result);
    return true;
  }

  return {
    LIST_PARA_STAND_ID, planTransientAsListPara, withOwnCode, withOwnText, heldCannotMove, openCode, intoOpenCode, removeOwnCode,
  };
}

return { create };

});
