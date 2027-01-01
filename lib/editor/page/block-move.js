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
// Document: blocks, lines.
// State read: blockSelection, transient, pendingStructure.
// State written: nothing.
// Gives: wholeSpanOf, settledEnds, dropPlace, moveBlockByKey, moveBlockViaMenu, writtenBlock, canStep, movedLines.
function create(page) {
  const {
    pageState, docState, blockUnits, selectionLib, blockDropCandidates, blockRecOf, performBlockDrop, editSurfaceOf, selectionSnapshotIn,
    blockContentEl, restoreSelection, isBlankRow, isTransient, holdsNoText, leavesEnterRow, transientForGutter,
    commitsSettled, settleCommits, settledGestureBlock, switchAwayFrom, captureBlockIdentity, refindBlock,
  } = page;

  const sourceOf = (rec) => (rec && (rec.type === 'html' || rec.type === 'paragraph' || rec.type === 'li')
    ? docState.lines.slice(rec.startLine - 1, rec.endLine).join('\n') : '');

  const pairsOf = (recs) => blockUnits.htmlPairs(recs.map((r) => (r
    ? { type: r.type, para: r.listPara, indent: r.indent, blank: r.blank, text: sourceOf(r) } : { type: 'paragraph', blank: true, text: '' })));

  // The figures and tables of `recs` that have a caption, as indices into it
  // (block-units.js withCaptions()). A record that is null is a line not written yet.
  // One that stands half in an html element, its caption past the closing tag, is none:
  // the element would go along with all that is in it.
  function captionUnits(recs) {
    const pairs = pairsOf(recs);
    const at = (line) => recs.findIndex((r) => r && r.startLine <= line + 1 && r.endLine > line);
    return window.md2docNumbering.units(docState.lines)
      .map((u) => ({ at: at(u.line), lo: at(u.from), hi: at(u.to - 1) }))
      .filter((u) => u.at >= 0 && u.lo >= 0 && u.hi >= 0 && u.lo <= u.at && u.at <= u.hi)
      .filter((u) => { const [a, b] = blockUnits.wholeRange(pairs, u.lo, u.hi); return a === u.lo && b === u.hi; });
  }

  // The records `recs` stand for when a ⠿ action keeps html whole: an element
  // like <details> with blank lines inside is several blocks, and an action on
  // one end of it takes everything between its tags. null when that is just
  // `recs`, and for items alone: the last one can hold the closing tag, and is
  // still an item. `cutsList`: the range ends inside a list, not at a tag.
  //
  // `captions`: a figure or a table takes its caption along (v3.52.0, owner choice
  // 1A); `html` says whether tags made the span longer. The caption's own ⠿ acts on
  // the caption alone, and so does MD 原始碼 on either.
  function wholeSpanOf(recs, captions) {
    const all = docState.blocks;
    const i = all.indexOf(recs[0]);
    const j = all.indexOf(recs[recs.length - 1]);
    const pairs = pairsOf(all);
    const [a, b] = captions && i >= 0 ? blockUnits.withCaptions(captionUnits(all), i, j) : [i, j];
    const [from, to] = blockUnits.wholeRange(pairs, a, b);
    const inList = (r) => r.type === 'li' || !!r.listPara;
    if (i < 0 || (from === i && to === j) || recs.every(inList)) return null;
    const whole = all.slice(from, to + 1);
    return { recs: whole, cutsList: inList(all[from]) || (inList(all[to]) && !pairs.some(([, q]) => q === to)), html: from !== a || to !== b };
  }

  // After a move of the lines of `src`: the line each block of `was` that it passed or took
  // starts on now, for what is typed in one before it is drawn. What it passed is the same
  // lines still, on the other side of it.
  function movedLines(was, src, { op, newRange }) {
    const ids = {};
    const inSrc = (b) => b.startLine >= src.startLine && b.startLine <= src.endLine;
    const inOp = was.filter((b) => b.startLine >= op.startLine && b.startLine <= op.endLine);
    const passed = inOp.filter((b) => !inSrc(b));
    if (!passed.length) return ids;
    const from = passed[0].startLine;
    const text = op.before.slice(from - op.startLine, passed[passed.length - 1].endLine - op.startLine + 1);
    let k = from > src.startLine ? 0 : newRange.endLine + 1 - op.startLine;
    while (k < op.after.length && text.some((l, i) => op.after[k + i] !== l)) k++;
    inOp.forEach((b) => { ids[b.id] = inSrc(b) ? newRange.startLine + b.startLine - src.startLine : op.startLine + k + b.startLine - from; });
    return ids;
  }

  // The source and the destination of a drop, ready to be read: `null` when
  // one of them cannot be found any more. A write still rendering is waited for.
  //
  // A line opened with Enter or ＋ is not in the file yet, and what is typed in
  // it is written by the move's own first commit, which draws it anew: so it is
  // written before the move, whichever end it is. An empty line that is dropped
  // when left stands for what is below it.
  async function settledEnds(source, dest) {
    if (!commitsSettled()) {
      const live = await Promise.all([settledGestureBlock(source), dest && settledGestureBlock(dest)]);
      if (!live[0] || (dest && !live[1])) return null;
      [source, dest] = live;
    }
    const els = blockDropCandidates();
    const open = pageState.transient && pageState.transient.el.isConnected ? pageState.transient.el : null;
    if (!open || (source !== open && holdsNoText(open) && !leavesEnterRow(null))) {
      return [source, open && dest === open ? els[els.indexOf(open) + 1] || null : dest];
    }
    const at = els.indexOf(open);
    const written = await transientForGutter(open);
    const now = blockDropCandidates();
    const more = now.length - els.length; // what was typed can be several blocks
    if (!written || more < 0 || (more && source === open)) return null;
    const live = (el) => { const i = els.indexOf(el); return i < 0 ? null : now[i > at ? i + more : i]; };
    return [live(source), live(dest)];
  }

  // The ⠿ drag's place in front of block `i`: past what the item above it holds.
  function dropPlace(els, sourceIndex, i) {
    const source = blockRecOf(els[sourceIndex]);
    const recs = els.map((el) => ({ indent: el.getAttribute('data-indent'), para: el.getAttribute('data-list-para') === '1' }));
    const members = source ? selectionLib.resolveMembership(pageState.blockSelection, docState.blocks, source).members : [];
    return blockUnits.landingOf(recs, blockUnits.besideCaption(captionUnits(els.map(blockRecOf)), i),
      members.length > 0 && members.every((r) => r.type === 'li' || r.listPara));
  }

  // One step for the block at `at`, or for the selection it is part of, in
  // blockDropCandidates() order, a line not written yet included.
  function stepFrom(els, at, dir) {
    if (at < 0) return null;
    const set = selectionLib.resolveMembership(pageState.blockSelection, docState.blocks, blockRecOf(els[at])).members;
    const place = (rec) => els.findIndex((el) => blockRecOf(el) === rec);
    const recs = els.map((el) => {
      const type = el.getAttribute('data-block-type');
      return { type, indent: el.getAttribute('data-indent'), para: type === 'paragraph' && el.getAttribute('data-list-para') === '1',
        held: el.hasAttribute('data-held'),
        blank: isBlankRow(el) || (isTransient(el) && holdsNoText(el)), text: sourceOf(blockRecOf(el)) };
    });
    const pairs = blockUnits.htmlPairs(recs);
    const first = set.length > 1 ? place(set[0]) : at;
    const last = set.length > 1 ? place(set[set.length - 1]) : at;
    const items = recs.slice(first, last + 1).every((r) => r.type === 'li' || r.para);
    const units = captionUnits(els.map(blockRecOf));
    // A figure and its caption are passed together, as an element and its content are.
    const passed = pairs.concat(units.map((u) => [u.lo, u.hi]));
    if (items) return blockUnits.stepOf(recs, passed, first, last, dir);
    const [i, j] = blockUnits.wholeRange(pairs, ...blockUnits.withCaptions(units, first, last));
    return blockUnits.stepOf(recs, passed, i, j, dir);
  }

  function canStep(el, dir) {
    const els = blockDropCandidates();
    return stepFrom(els, els.indexOf(el), dir) !== null;
  }

  // One step of a move, as a drop on the ⠿ drag's own targets. The caret is
  // put back in the moved block, at the same character, when that block is
  // found again at its new place with the same text. What is typed before the caret
  // is back is typed there then (structureGesture() in client.js).
  async function moveBlockByKey(el, dir) {
    const live = await writtenBlock(el);
    if (live) await oneStep(live, dir);
  }
  // v3.27.0 (8): 上移 / 下移 are the keyboard's Ctrl+Shift+↑ / ↓
  // (moveBlockByKey(): the ⠿ drag's own drop onto the seam above the previous
  // block / below the next one, one commit, one Ctrl+Z, the caret following
  // the block). A press waits for a commit in flight, as the key does.
  async function moveBlockViaMenu(blockEl, dir) {
    if (!commitsSettled()) await settleCommits();
    if (!blockEl || !blockEl.isConnected || isTransient(blockEl)) return;
    await moveBlockByKey(blockEl, dir);
  }
  // The block a key means, in the file: a paragraph just opened with Enter or ＋
  // and typed in, or the half of a split whose render failed, is written first,
  // with the caret where it was. null: an empty line, or it could not be written.
  async function writtenBlock(el) {
    const at = () => editSurfaceOf(document.activeElement);
    const surface = at();
    const snap = surface && el.contains(surface) ? selectionSnapshotIn(surface) : null;
    if (pageState.pendingStructure) {
      const seen = blockRecOf(el) ? captureBlockIdentity(el) : null;
      if (!(await switchAwayFrom())) return null;
      if (!el.isConnected || (!isTransient(el) && !blockRecOf(el))) {
        el = (seen && refindBlock(el, seen, true)) || (at() ? at().closest('.ed-block') : null);
      }
    }
    if (el && isTransient(el)) el = holdsNoText(el) ? null : await transientForGutter(el);
    if (!el || !blockRecOf(el)) return null;
    const into = blockContentEl(el);
    if (snap && snap.anchor !== null && !el.contains(document.activeElement) && into && into.isContentEditable) {
      into.focus();
      restoreSelection(into, snap.anchor, snap.focus);
    }
    return el;
  }
  async function oneStep(el, dir) {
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
    wholeSpanOf, settledEnds, dropPlace, moveBlockByKey, moveBlockViaMenu, writtenBlock, canStep, movedLines,
  };
}

return { create };
});
