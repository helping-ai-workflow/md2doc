'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageFindBlock` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageFindBlock = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The block a gesture named, found again after a render replaced its node. A
// gesture often writes something else first (the paragraph that was being
// typed in), or is pressed while a write is still rendering. Ids are given
// anew on every render, so they prove nothing. Three things do:
//
//   - its place: the lines it is drawn from, taken through every edit made
//     since (the ops on the undo stack, lineops.js followSpan()). It holds for
//     a block with an identical twin too.
//   - what a write that had to wait says of it (retryPendingStructure() in
//     client.js): it was pressed as the screen showed it, and the file has that
//     now, so its lines are not the ones it was pressed with.
//   - its content, when it is the only block of its type that has it.
//
// None: null, and the caller refuses with DROPPED_GESTURE_MESSAGE. Never
// across a reconciliation, whose document is not the one that was pressed.
//
// Document: blocks, lines, stack.
// Render state: blocksCommits, drawnContent, reconcileEpoch.
// State read: historyRenderSeq, historyRendersInFlight.
// State written: nothing.
// Gives: heldBlock, lineOfHeld, blockSourceOf, captureBlockIdentity, blockElByIdentity, pressOnBlock,
//   blockElByPress, noteRetried, blockElRetried, blockElSaved.
function create(page) {
  const {
    pageState, renderState, ops, docState, contentEl, transientCommits, blockContentEl, blockRecOf, blockElById,
  } = page;

  function blockSourceOf(block) {
    return docState.lines.slice(block.startLine - 1, block.endLine).join('\n');
  }

  // Where `rec` is drawn from. The screen can be some edits behind `lines`
  // while a write renders; null when it is not simply behind.
  function placeOf(rec) {
    const drawn = renderState.drawnContent;
    const mark = rec.endLine < rec.startLine ? null : docState.stack.markOf(docState.lines, (l) => l.join('\n') === drawn);
    return mark && { mark, startLine: rec.startLine, endLine: rec.endLine, type: rec.type,
      source: drawn.split('\n').slice(rec.startLine - 1, rec.endLine).join('\n') };
  }
  // What the lines of `place` say at `at`: the same, but for a number that moved.
  function sourceAt(place, at) {
    return at.wrote ? place.source.split('\n').map((l, k) => (at.wrote.has(k) ? at.wrote.get(k) : l)).join('\n') : place.source;
  }
  // `landing`: a render is being put on the page, so the blocks are those of `lines` already.
  function blockElAtPlace(place, landing) {
    const since = place && docState.stack.since(place.mark);
    const at = since && ops.followSpan(since, place.startLine, place.endLine);
    if (!at || (!landing && docState.lines.join('\n') !== renderState.drawnContent)) return null;
    const rec = docState.blocks.find((b) => b.startLine === at.startLine && b.endLine === at.endLine && b.type === place.type);
    return rec && blockSourceOf(rec) === sourceAt(place, at) ? blockElById(rec.id) : null;
  }

  // `ids`: the line each block of the screen `drawn` starts at in `lines`, which
  // the retry has just written.
  let retried = null;
  function noteRetried(drawn, ids) { retried = { drawn, ids, mark: docState.stack.markOf(docState.lines, () => true) }; }
  function blockElRetried(was) {
    if (!was || !retried || was.drawn !== retried.drawn || !(was.id in retried.ids) || docState.lines.join('\n') !== renderState.drawnContent) return null;
    const since = docState.stack.since(retried.mark);
    const line = retried.ids[was.id];
    const at = since && ops.followSpan(since, line, line);
    const rec = at && docState.blocks.find((b) => b.startLine === at.startLine && b.endLine >= b.startLine);
    return rec && rec.type === was.type ? blockElById(rec.id) : null;
  }

  // The same block after a write in it, and whatever was held, above it too. It may read otherwise
  // by now: for a caret, and for what opens a block anew, not for a change of what was pressed.
  function blockElSaved(was) {
    const written = blockElRetried(was);
    const since = !written && was && was.place && docState.stack.since(was.place.mark);
    if (!since || docState.lines.join('\n') !== renderState.drawnContent) return written;
    let line = was.place.startLine;
    let wrote = 1; // the lines it may start at: a caption is written above its table
    for (const op of since) {
      if (op.endLine < line) line += op.after.length - op.before.length;
      else if (op.startLine < line || !op.after.length) return null; // written as part of something larger, or taken out
      else if (op.startLine === line) wrote = Math.max(wrote, op.after.length);
    }
    const rec = docState.blocks.find((b) => b.startLine >= line && b.startLine < line + wrote && b.endLine >= b.startLine && b.type === was.type);
    return rec ? blockElById(rec.id) : null;
  }

  // Taken while nothing is in flight: `source` is read from `lines`. `tail`,
  // the lines below the block, and `transientSeq` are for the gesture whose own
  // commit rewrites the block (reresolveBlockElAfterSelfCommit()).
  function captureBlockIdentity(blockEl) {
    const b = blockEl ? blockRecOf(blockEl) : null;
    if (!b) return null;
    return { id: b.id, drawn: renderState.drawnContent, startLine: b.startLine, type: b.type, source: blockSourceOf(b), place: placeOf(b),
      tail: docState.lines.length - b.endLine, transientSeq: transientCommits.seq, reconcileEpoch: renderState.reconcileEpoch };
  }
  function blockElByIdentity(identity) {
    if (!identity || identity.reconcileEpoch !== renderState.reconcileEpoch) return null;
    const there = blockElAtPlace(identity.place);
    if (there) return there;
    const written = blockElRetried(identity);
    if (written) return written;
    const hits = docState.blocks.filter((b) => b.type === identity.type && blockSourceOf(b) === identity.source);
    return hits.length === 1 ? blockElById(hits[0].id) : null;
  }

  // A block as the screen draws it: its type and its text, white space folded
  // (a typed NBSP reads as the render's space). A list item's is its own line,
  // not its children's; any other block's is without the editor's chrome,
  // which a hover may add or drop between two renders.
  const DRAWN_PRINT_CHROME = '.ed-handle, .ed-insert, .ed-sec-tools, button';
  function drawnBlockPrint(blockEl) {
    let text = '';
    if (blockEl.getAttribute('data-block-type') === 'li') {
      const own = blockContentEl(blockEl);
      text = own ? own.textContent : '';
    } else {
      const copy = blockEl.cloneNode(true);
      copy.querySelectorAll(DRAWN_PRINT_CHROME).forEach((x) => x.remove());
      text = copy.textContent;
    }
    return { type: blockEl.getAttribute('data-block-type'), text: text.replace(/\s+/g, ' ').trim() };
  }
  function uniqueBlockElByPrint(print) {
    const hits = Array.prototype.slice.call(contentEl.querySelectorAll('.ed-block[data-block-id]')).filter((el) => {
      const p = drawnBlockPrint(el);
      return p.type === print.type && p.text === print.text;
    });
    return hits.length === 1 ? hits[0] : null;
  }

  // A press while a write is in flight. Its content is what the block read on
  // screen, typing included, and counts only when it was unique then as well.
  // Not when an undo or redo was rendering or renders meanwhile: its result was
  // not on the screen that was pressed.
  function pressOnBlock(blockEl) {
    const rec = blockRecOf(blockEl);
    const print = drawnBlockPrint(blockEl);
    const steady = pageState.historyRendersInFlight === 0;
    return { print: steady && uniqueBlockElByPrint(print) === blockEl ? print : null, place: steady && rec ? placeOf(rec) : null,
      retried: steady && rec ? { id: rec.id, type: rec.type, drawn: renderState.drawnContent } : null,
      epoch: renderState.reconcileEpoch, historyAt: pageState.historyRenderSeq };
  }
  // Asked once the write has landed.
  function blockElByPress(press) {
    if (press.epoch !== renderState.reconcileEpoch || press.historyAt !== pageState.historyRenderSeq || renderState.blocksCommits) return null;
    // It may read otherwise by now: what was typed in it before the press is written.
    return blockElAtPlace(press.place) || blockElSaved(press.retried && Object.assign({ place: press.place }, press.retried)) || (press.print ? uniqueBlockElByPrint(press.print) : null);
  }

  // The line a block starts at, asked again after any number of renders: `held` is
  // heldBlock()'s answer at the press. Null when it cannot be told.
  function heldBlock(blockEl) {
    const rec = blockRecOf(blockEl);
    return rec && { el: blockEl, place: placeOf(rec), epoch: renderState.reconcileEpoch };
  }
  // Where `place` is on the screen, which may be behind `lines` again (a second write renders).
  function blockElOnScreen(place) {
    const now = place && docState.stack.markOf(docState.lines, (l) => l.join('\n') === renderState.drawnContent);
    const since = now && docState.stack.since(place.mark);
    if (!since || now.depth < place.mark.depth) return null;
    const at = ops.followSpan(since.slice(0, now.depth - place.mark.depth), place.startLine, place.endLine);
    const rec = at && docState.blocks.find((b) => b.startLine === at.startLine && b.endLine === at.endLine && b.type === place.type);
    const source = rec && renderState.drawnContent.split('\n').slice(rec.startLine - 1, rec.endLine).join('\n');
    return rec && source === sourceAt(place, at) ? blockElById(rec.id) : null;
  }
  function lineOfHeld(held, landing) {
    if (!held) return null;
    const el = held.el.isConnected ? held.el : held.epoch === renderState.reconcileEpoch ? (landing ? blockElAtPlace(held.place, true) : blockElOnScreen(held.place)) : null;
    const rec = blockRecOf(el);
    return rec ? rec.startLine : null;
  }

  return {
    heldBlock, lineOfHeld, blockSourceOf, captureBlockIdentity, blockElByIdentity, pressOnBlock, blockElByPress, noteRetried, blockElRetried, blockElSaved,
  };
}

return { create };
});
