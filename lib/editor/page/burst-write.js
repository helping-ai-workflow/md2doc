'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageBurstWrite` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageBurstWrite = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// What the block being typed in writes to the file, without writing it. The one place
// that says so: resolveBurst() in client.js commits it, and a draft (drafts.js) reads it,
// so a rule changed here is changed in both. Nothing here touches the page.
//
// `st` is { lines, blocks, stack }. `surface` is the burst's own, or a settled copy of it
// (settledCopy() in engine-marks.js). Each answers { refused: true } where Markdown has no
// spelling for what is there, or { result } with the commit (`op` null: nothing changed).
//
// State read: nothing.
// State written: nothing.
// Gives: planBurstWrite, isEmptiedParagraph, emptiedCanBeRow, planEmptiedRemoval, planLeftBlock.
function create(page) {
  const {
    inlineMd, tableMd, listMd, keepMd, commitEdit, commitRangeEdit, commitRangeRemoval, commitTightRemoval, listParaRemovalIn,
    listsMetOverRows, emptiedParagraphJoinsLists, rowFitsBetween, previousBlockEl, nextBlockEl, closestLiBlock,
    listRunOf, runRangeOfBlocks, runLinesOwned, serializeListEls, bystanderCarryOver, sharedMarkerLinesBefore,
    blockOwnsNoLine, extractBlockSource, burstCommitText, typedAsWritten, commitBlockToRows,
  } = page;
  const REFUSED = { refused: true };

  function planBurstWrite(st, burst, surface) {
    if (burst.blockType === 'li') return planListItem(st, burst, surface);
    const rec = st.blocks.find((b) => b.id === burst.blockId);
    if (burst.blockType === 'table') {
      // The table's current source lines, so the author's column widths stay (v3.0.1).
      const t = tableMd.serializeTable(surface, rec ? extractBlockSource(st.lines, rec) : null, keepMd.linkDefs(st.lines));
      return t.unsupported.length ? REFUSED : { result: commitEdit(st, burst.blockId, t.md) };
    }
    const read = burst.blockType === 'blockquote' ? inlineMd.serializeQuoteBody(surface) : inlineMd.serializeInline(surface);
    if (read.unsupported.length) return REFUSED;
    return { result: commitEdit(st, burst.blockId, typedAsWritten(burst.blockId, burstCommitText(burst, surface))) };
  }

  // Task 7 (Phase 4): the item's whole list run is written again, every other item
  // carried as its source lines (bystanderCarryOver()): typing in one item never
  // rewrites another. `map` says where the run's items are after the commit.
  function planListItem(st, burst, surface) {
    const item = closestLiBlock(burst.editEl);
    const run = listRunOf(item);
    if (!run.length) return REFUSED;
    const carryOver = bystanderCarryOver(run, item);
    // A copy of the surface is read in a copy of its item.
    let els = run;
    if (surface !== burst.editEl) {
      const copy = item.cloneNode(true);
      if (item === burst.editEl) copy.replaceChildren(...surface.childNodes);
      else copyOf(burst.editEl, item, copy).replaceWith(surface);
      els = run.map((el) => (el === item ? copy : el));
    }
    const { md, unsupported, unsupportedByLi, lineMeta } = serializeListEls(els, { carryOver });
    const id = String(burst.blockId);
    // The item itself holds something the serializer cannot write (spec §8).
    if (unsupportedByLi.some((u) => u.blockId === id)) return REFUSED;
    const range = runRangeOfBlocks(st, run);
    if (!range) return REFUSED;
    const rec = st.blocks.find((b) => b.id === burst.blockId);
    const kept = rec && listMd.besideCode(st.lines, st.blocks, run.map((el) => st.blocks.find((b) => String(b.id) === el.getAttribute('data-block-id'))).filter(Boolean), rec, md, lineMeta);
    if (kept) return { result: commitRangeEdit(st, rec.startLine, rec.endLine, kept) };
    // v3.11: a LOOSE run holding a same-line nest ('- - b', an item with no line of its
    // own): written again, that nest takes its canonical multi-line form, which inside a
    // loose list changes the rendered nesting (measured: '- - - b' came back with an
    // escaped empty item). Only the edited item's lines then, which keeps it.
    const looseWithNest = run.some((el) => blockOwnsNoLine(el)) && run.some((el) => el.getAttribute('data-list-loose') === '1');
    // The run holds something that cannot be written back, or lines no item owns: only the
    // edited item's own lines. F-W (silent data loss): asked of `unsupported`, the superset
    // (a loose item, stray text, a foreign element), not of `unsupportedByLi`.
    if (unsupported.length || looseWithNest || !runLinesOwned(run)) {
      if (!rec) return REFUSED;
      // Its lines are found by `lineMeta`, never by the distance in the source: `md` has
      // fewer lines where a block is refused or a blank line is dropped, and a hard-wrapped
      // item has several (the whole range is replaced). Its ids are attribute strings.
      const own = lineMeta.map((m, k) => (m.blockId === id ? k : -1)).filter((k) => k >= 0);
      if (!own.length) return REFUSED;
      // Round 5/6: the markers of ancestors with no line of their own ('- - b') stand on
      // this item's line and are not its own: without them it lost its parent.
      const text = sharedMarkerLinesBefore(lineMeta, own[0], rec)
        .concat(md.split('\n').slice(own[0], own[own.length - 1] + 1)).join('\n');
      return { result: text === '' ? commitRangeRemoval(st, rec.startLine, rec.endLine)
        : commitRangeEdit(st, rec.startLine, rec.endLine, text) };
    }
    return { result: md === '' ? commitRangeRemoval(st, range.startLine, range.endLine)
      : commitRangeEdit(st, range.startLine, range.endLine, md), map: { lineMeta, startLine: range.startLine, run } };
  }
  // The node of `copy` that stands where `node` stands in `root`.
  function copyOf(node, root, copy) {
    const path = [];
    for (let n = node; n !== root; n = n.parentNode) path.unshift(Array.prototype.indexOf.call(n.parentNode.childNodes, n));
    return path.reduce((n, i) => n.childNodes[i], copy);
  }

  // v3.15.0 final fix wave (R95, final review I3): a paragraph left with no text and no
  // image goes, or stays as an empty line: serialized, the placeholder <br> a browser
  // leaves in it wrote a literal `<br>` line. A heading keeps its `#` run (R45).
  // v3.17.0 T10 (N6): the burst's own surface decides, not transientSurfaceEmpty().
  // v3.17.12 R3: whitespace alone counts as nothing (`Alpha </span> <!-- k -->` emptied
  // keeps the source's space between the two).
  function isEmptiedParagraph(burst, surface) {
    return burst.blockType === 'paragraph' && !!surface && (surface.textContent === '' || inlineMd.surfaceIsEmptied(surface)) &&
      !surface.querySelector('img');
  }
  // v3.43.0: as an empty line, unless none can stand there or its comments have to be kept.
  function emptiedCanBeRow(burst, rec) {
    return burst.blockType === 'paragraph' && !rec.listPara && !inlineMd.keptCommentsMd(burst.editEl) &&
      rowFitsBetween(previousBlockEl(burst.blockEl), nextBlockEl(burst.blockEl));
  }
  // Removed otherwise. `preceding`: the block above it, where the caret goes.
  function planEmptiedRemoval(st, burst, rec) {
    const met = listsMetOverRows(st, rec.startLine, rec.endLine);
    const preceding = st.blocks.filter((b) => b.id !== rec.id && b.endLine < rec.startLine && !(met && b.blank)).pop() || null;
    // v3.17.11 R5 (M-empty): its comments are not removed with it; they stay as its line.
    // v3.18.0 T4 (design §5.3, PR-3): a continuation goes with exactly the blank lines its
    // insert wrote (listParaRemovalIn()); its kept comments keep its column.
    const listPara = !!rec.listPara && !!burst.paraPrefix;
    const kept = inlineMd.keptCommentsMd(burst.editEl);
    const result = kept ? commitEdit(st, rec.id, listPara ? kept.split('\n').map((l) => (l === '' ? '' : burst.paraPrefix + l)).join('\n') : kept)
      : listPara ? listParaRemovalIn(st, rec.id)
      : emptiedParagraphJoinsLists(rec, preceding) ? commitTightRemoval(st, rec.startLine, rec.endLine)
      : commitRangeRemoval(st, rec.startLine, rec.endLine);
    return { result, preceding, listPara };
  }

  // What the block writes when it is left as it is now, an emptied paragraph included.
  function planLeftBlock(st, burst, surface) {
    const rec = st.blocks.find((b) => b.id === burst.blockId);
    if (!rec || !isEmptiedParagraph(burst, surface)) return planBurstWrite(st, burst, surface);
    const row = st.blocks.length > 1 && emptiedCanBeRow(burst, rec) ? commitBlockToRows(st, rec.id, 1) : null;
    return { result: row && row.op ? row : planEmptiedRemoval(st, burst, rec).result };
  }

  return {
    planBurstWrite, isEmptiedParagraph, emptiedCanBeRow, planEmptiedRemoval, planLeftBlock,
  };
}

return { create };

});
