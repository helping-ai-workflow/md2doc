'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageItemLanding` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageItemLanding = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The last step of an insert: the paragraph's lines become the item's (a failed render leaves the text
// as it was typed), and the caret goes into the new block, its raw box, or an empty paragraph below it.
//
// State read: currentBurst.
// State written: pristineInsert.
// Document: blocks, commit, lines, rollback.
// Gives: replaceParagraphWithItem, replaceParagraphWithLines, landSlashItem.
function create(page) {
  const {
    pageState, commitRangeEdit, commitRangeRemoval, growOverBlanks, docState, RENDER_SUPERSEDED,
    safeRerenderAll, openRawEditor, quoteBodyOf, focusQuoteBody, focusInsertedBlock,
    createTransient, syncEmptyMark, isListKind, listJoinOf, listJoinLines, startBurst,
    endBurstWithoutResolve,
  } = page;

  // A real paragraph that holds only "/query" becomes the item: one op over
  // its own lines.
  async function replaceParagraphWithItem(blockEl, surface, item) {
    if (!item.lines) return;
    // R58: next to a list of its own family, the item joins it tight.
    const join = isListKind(item.id) ? listJoinOf(blockEl, item.id) : null;
    const startLine = join
      ? await replaceParagraphWithLines(blockEl, surface, listJoinLines(join, item.id, []), join.side)
      : await replaceParagraphWithLines(blockEl, surface, item.lines);
    if (startLine !== null) await landSlashItem(startLine, item, false);
  }
  // One commitRangeEdit() over a real paragraph's lines; resolves to its start
  // line, or null when nothing landed. Its burst ends first (the render
  // detaches the surface, and a focusout resolving it would write the
  // "/query" too). A failed render leaves the surface exactly as it was
  // typed — the offsets of keys held during the render were taken in that
  // text, so they replay where they were typed (B1 fix, I1: putting the old
  // text back replayed them into the middle of it, `AlpSubha.`) — and
  // reopens its burst against the pre-gesture baseline, so leaving it commits
  // what the screen shows.
  async function replaceParagraphWithLines(blockEl, surface, newLines, joinSide) {
    const id = blockEl.getAttribute('data-block-id');
    const block = id === null ? null : docState.blocks.find((b) => b.id === Number(id));
    if (!block) return null;
    const original = pageState.currentBurst && pageState.currentBurst.blockEl === blockEl ? pageState.currentBurst.original : null;
    if (pageState.currentBurst && pageState.currentBurst.blockEl === blockEl) endBurstWithoutResolve();
    // v3.43.0: a blank row the "/圖片" was typed in stays; only that text goes.
    if (newLines.length === 0 && block.blank) {
      surface.innerHTML = '';
      syncEmptyMark(surface);
      return block.startLine;
    }
    // R58 (`joinSide`): the blank lines to the list being joined go too.
    // v3.17.3 A6: no lines at all is a removal (the dismissed 圖片 picker),
    // the paragraph and one blank line with it, like removeEmptiedParagraph().
    const range = newLines.length === 0 ? [block.startLine, block.endLine]
      : growOverBlanks(docState.lines, block.startLine, block.endLine, joinSide || null, docState.blocks);
    const result = docState.commit((st) => newLines.length === 0
      ? commitRangeRemoval(st, range[0], range[1])
      : commitRangeEdit(st, range[0], range[1], newLines.join('\n')));
    if (result.op === null) return null;
    const editRange = { startLine: Math.min(result.op.startLine, result.op.endLine + 1),
      endLine: Math.max(result.op.startLine - 1, result.op.endLine),
      delta: result.op.after.length - result.op.before.length };
    const ok = await safeRerenderAll(editRange);
    if (!ok) {
      docState.rollback(result);
      if (surface.isConnected && !pageState.currentBurst) {
        startBurst(surface);
        if (original !== null && pageState.currentBurst && pageState.currentBurst.editEl === surface) pageState.currentBurst.original = original;
      }
      return null;
    }
    if (ok === RENDER_SUPERSEDED) return null; // v3.15.0 T9 (R32): superseded — the newer render's caller lands the caret.
    return range[0];
  }

  // Where the caret goes once an item's lines have landed at `startLine` (D4):
  // a heading / list item / table cell takes it (pristine when the skeleton is
  // empty and `pristine` allows), code and quote open their raw box, a
  // divider or a diagram puts a focused empty paragraph right below itself.
  async function landSlashItem(startLine, item, pristine) {
    const target = docState.blocks.find((b) => b.startLine === startLine);
    const el = target ? document.querySelector('.ed-block[data-block-id="' + target.id + '"]') : null;
    if (!el) return;
    if (item.kind === 'divider' || item.kind === 'fence') {
      createTransient(el, { focus: true });
      return;
    }
    if (pristine && item.pristine) pageState.pristineInsert = { blockId: target.id };
    // v3.27.0 (7): a callout and a 折疊區塊 are edited in their raw box, the
    // caret on the callout's body line / on 標題 selected.
    // v3.28.0 (owner rule: edit in place): a quote or callout that can be
    // typed in takes the caret in its body instead.
    if ((item.kind === 'quote' || item.kind === 'callout') && quoteBodyOf(el) &&
        quoteBodyOf(el).classList.contains('ed-wys-armed')) {
      focusQuoteBody(quoteBodyOf(el), true);
      return;
    }
    if (item.kind === 'quote') {
      await openRawEditor(el, undefined, { value: '> ', caret: 2 });
      return;
    }
    if (item.kind === 'callout') {
      const src = item.lines.join('\n');
      await openRawEditor(el, undefined, { value: src, caret: src.length });
      return;
    }
    if (item.kind === 'html') {
      await openRawEditor(el);
      const ta = el.isConnected ? el.querySelector('.ed-raw') : null;
      const at = ta ? ta.value.indexOf('標題') : -1;
      if (at >= 0) ta.setSelectionRange(at, at + 2);
      return;
    }
    await focusInsertedBlock(startLine, item.kind);
  }

  return {
    replaceParagraphWithItem, replaceParagraphWithLines, landSlashItem,
  };
}

return { create };

});
