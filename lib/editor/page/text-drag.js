'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageTextDrag` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageTextDrag = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// Selected text dragged to another place, in the same block or in another one: what
// is dropped where, the marks it takes along, and the write as one step.
//
// State read: lines, blocks, currentBurst.
// State written: structureMutated.
// Gives: wireTextDrop, textDrag.
function create(page) {
  const {
    pageState, mdBlank, inlineMd, stack, contentEl, switchAwayFrom, showError, showNotice,
    offsetInSurface, pointInSurface, restoreSelection, flightLineMapOf, blockContentEl,
    blockOwnsNoLine, serializeListEls, listRunOf, runRangeOfBlocks, blockDepthOf, isTransient,
    surfaceCommitText, prefixLines, paraPrefixOf, dropEmptyInlines, withFocusoutSuppressed,
    startStructuralKey, structuralKeyFailed, sameSeamMark, mergeSurfaceOf, commitTypingThenStructure,
    ownsOpenSession, endBurstWithoutResolve, blockElAtLine, blockRecOf, captureBlockIdentity,
    DROPPED_GESTURE_MESSAGE, commitsSettled, settleCommits, refindBlock, bystanderCarryOver,
    listRunSupportsStructuralEdit, dragCarriesFiles, waveEditorIsModal, isImageBlock,
  } = page;

  // ── v3.17.3 B2 (R12): selected text dragged to another block ───────────
  // Before, the browser's own move ran in two halves: the source's
  // deleteByDrag went into the source's burst and the target's insertFromDrop
  // into the target's DOM, and the source's commit re-rendered over the
  // target. Measured: `Alpha bravo charlie.` / `Omega delta.`, `bravo`
  // dragged into `Omega`, the file then held neither `bravo` (both engines).
  // Now a drag that starts in the document and lands in ANOTHER block is the
  // editor's: the drop is cancelled (and with it both browser halves) and the
  // move is written by moveDroppedText() as one op. Both ends must be a plain
  // text surface (a paragraph, a heading or a list item); a table cell, a
  // code block, a diagram, an image, a raw box, the code edit or a transient
  // paragraph at either end refuses the drop with a notice, and the source
  // keeps its text; so does a drop outside every block (fix round 1, R38: the
  // search box, the link field, the page around the document). v3.17.4 D1
  // (R4): a drop inside the drag's own text surface is the editor's move too
  // (moveDroppedText(), one op): left to the browser, Chromium's own move
  // wrote a U+00A0 where it closed the gap. A drag that did not start in the
  // document, or that carries files, is not this code's at all.
  //
  // `textDrag`: { blockEl, surface, range, text, handled, hadFiles } from dragstart to
  // just after dragend, or null. `surface` / `range` are null when the drag
  // is not a text selection in a plain surface (a table cell, an image).
  // `handled` (set at the drop): this code took the drop, so any input the
  // browser still raises for it (the source's deleteByDrag, an
  // insertFromDrop) is cancelled by the beforeinput guard below. Measured
  // with an event trace on a refused drop: neither engine raised either once
  // the drop was cancelled; the guard is there so an engine that does cannot
  // write the source behind the move.
  let textDrag = null;
  const TEXT_DROP_REFUSED_MESSAGE = '這段文字無法放在這裡，原文保持不動';

  function elementOfNode(node) {
    return node && (node.nodeType === 1 ? node : node.parentElement);
  }
  // The plain text surface of `blockEl` a drag can move text out of or into:
  // a paragraph, heading or list item's armed surface; never a transient
  // (its text has no line yet, R12: refused) or a picture.
  function textDropSurfaceOf(blockEl) {
    if (!blockEl || isTransient(blockEl) || blockEl.getAttribute('data-block-id') === null) return null;
    if (isImageBlock(blockEl)) return null;
    return mergeSurfaceOf(blockEl);
  }
  // The browser's caret under a point, as an offset in `surface`'s text, or
  // null when the point is not over that surface's text.
  function surfaceOffsetFromPoint(surface, x, y) {
    let node = null;
    let off = 0;
    if (typeof document.caretPositionFromPoint === 'function') {
      const p = document.caretPositionFromPoint(x, y);
      if (p) { node = p.offsetNode; off = p.offset; }
    } else if (typeof document.caretRangeFromPoint === 'function') {
      const r = document.caretRangeFromPoint(x, y);
      if (r) { node = r.startContainer; off = r.startOffset; }
    }
    if (!node || !surface.contains(node)) return null;
    return offsetInSurface(surface, node, off);
  }
  function refuseTextDrop() {
    showNotice(TEXT_DROP_REFUSED_MESSAGE);
  }

  // The block a drag event is over, or null outside every block.
  function dragBlockAt(e) {
    const t = elementOfNode(e.target);
    return t && contentEl.contains(t) ? t.closest('.ed-block') : null;
  }
  // The drag this code answers for `e`, or null: an in-document drag
  // (`textDrag`). An event that carries files belongs to it only when its
  // dragstart carried them too (a picture dragged out of the page, refused
  // rather than uploaded as a copy, v3.17.4 D4); a picture or a .drawio from
  // the desktop is wireImageDrop()'s whatever state a previous drag left.
  function textDragFor(e) {
    return textDrag && (!dragCarriesFiles(e) || textDrag.hadFiles) ? textDrag : null;
  }

  function wireTextDrop() {
    // Fix round 1 (I1): `dragend` is dispatched to the node the drag started
    // on, and a move detaches that node (the deleted range, a dropped empty
    // mark, normalize()), so a document listener never hears it. Measured
    // before: after moving a whole bold word, `textDrag` stayed set with
    // `handled`, and the next external drop (a text, a PNG file) was
    // cancelled with the refusal notice. The listener therefore goes on the
    // node itself (it still fires there once detached), the document one is
    // kept for every other ending, and the next press clears it whatever
    // happened.
    const endTextDrag = (drag) => {
      setTimeout(() => { if (textDrag === drag) textDrag = null; }, 0);
    };
    document.addEventListener('dragstart', (e) => {
      textDrag = null;
      const t = elementOfNode(e.target);
      if (!t || !contentEl.contains(t)) return;
      const blockEl = t.closest('.ed-block');
      if (!blockEl || !contentEl.contains(blockEl)) return;
      // `hadFiles` (v3.17.4 D4, R6): the dragstart already carried Files, so an
      // in-page drag (a picture) is told apart from a file dropped from outside.
      const drag = { blockEl, surface: null, range: null, text: '', handled: false, hadFiles: dragCarriesFiles(e) };
      const sel = window.getSelection();
      const surface = textDropSurfaceOf(blockEl);
      if (surface && sel.rangeCount && !sel.isCollapsed) {
        const r = sel.getRangeAt(0);
        // The selection is what is dragged only when the press was on it (a
        // picture inside the same block drags itself, not the selection).
        if (surface.contains(r.startContainer) && surface.contains(r.endContainer) && r.intersectsNode(t)) {
          drag.surface = surface;
          drag.range = r.cloneRange();
          drag.text = r.toString();
        }
      }
      textDrag = drag;
      if (e.target && typeof e.target.addEventListener === 'function') {
        e.target.addEventListener('dragend', () => endTextDrag(drag), { once: true });
      }
    }, true);
    const clearOnPress = () => { textDrag = null; };
    document.addEventListener('pointerdown', clearOnPress, true);
    document.addEventListener('mousedown', clearOnPress, true);
    // A drop needs a dragover the page accepted. A text surface accepts one
    // by itself; a code block, a diagram, a picture or the page outside the
    // blocks does not, and the refusal there would be silent. So everywhere
    // but the drag's own block the drag is accepted, and the drop arrives
    // and says why it is refused.
    const acceptTextDrag = (e) => {
      const drag = textDragFor(e);
      if (!drag) return;
      const t = elementOfNode(e.target);
      if (!t || t.isContentEditable) return;
      // A drag that carried Files from its dragstart (a picture) over its own
      // non-text block is taken here too, so wireImageDrop's bubble dragover
      // cannot answer it with a copy (v3.17.4 D4).
      const ownFiles = drag.hadFiles && dragBlockAt(e) === drag.blockEl && !textDropSurfaceOf(drag.blockEl);
      if (dragBlockAt(e) === drag.blockEl && !ownFiles) return;
      if (ownFiles) e.stopPropagation();
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    };
    // WebKit also needs the dragenter accepted: otherwise the drag's current
    // target becomes the body and no dragover or drop reaches the block
    // (measured on a code block: dragenter, then dragend, nothing between).
    document.addEventListener('dragenter', acceptTextDrag, true);
    document.addEventListener('dragover', acceptTextDrag, true);
    // Capture phase, so it runs ahead of wireImageDrop()'s listener, which a
    // picture dragged out of the document would otherwise reach.
    document.addEventListener('drop', (e) => {
      const drag = textDragFor(e);
      if (!drag || waveEditorIsModal()) return;
      const destBlockEl = dragBlockAt(e);
      if (destBlockEl === drag.blockEl) {
        // A block that is not a text surface (a code block's code edit, a
        // table's cells, a raw box, a picture block's alt field) keeps its own
        // drop handling inside itself, as before v3.17.4.
        if (!textDropSurfaceOf(drag.blockEl)) {
          // Carrying Files from its dragstart (a picture dropped back on
          // itself): neither an upload nor a replace, and no notice (v3.17.4
          // D4). Without Files the block's own drop handling is left alone.
          if (drag.hadFiles) { e.preventDefault(); e.stopPropagation(); drag.handled = true; }
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        drag.handled = true;
        // v3.17.4 D1 (R4): a drag with no text selection (a picture inside
        // the paragraph drags itself) dropped in its own block does nothing,
        // with no notice; so does a drop point off the surface's text.
        if (!drag.surface || !drag.text) return;
        const ownOffset = surfaceOffsetFromPoint(drag.surface, e.clientX, e.clientY);
        if (ownOffset === null) return;
        // The selected text moved within its own block: the editor's move.
        moveDroppedText(drag.blockEl, drag.range, drag.blockEl, ownOffset).catch(structuralKeyFailed);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      drag.handled = true;
      // Fix round 1 (M4, R38): outside every block (the search box, the link
      // field, the page around the document) the drop is refused too; before,
      // an input there took the text out of the document.
      if (!destBlockEl) { refuseTextDrop(); return; }
      const carried = e.dataTransfer ? e.dataTransfer.getData('text/plain') : '';
      const destSurface = textDropSurfaceOf(destBlockEl);
      const destOffset = destSurface ? surfaceOffsetFromPoint(destSurface, e.clientX, e.clientY) : null;
      if (!drag.surface || !drag.text || !carried || destOffset === null) { refuseTextDrop(); return; }
      moveDroppedText(drag.blockEl, drag.range, destBlockEl, destOffset).catch(structuralKeyFailed);
    }, true);
    // Cleared once the drag's own trailing input (deleteByDrag) has had its
    // turn, which comes right after dragend.
    document.addEventListener('dragend', () => endTextDrag(textDrag), true);
  }

  // The dragged fragment, marks included: Range.cloneContents() keeps a mark
  // only when the range crosses it, so a selection wholly inside `**bravo**`
  // would come out as plain `bravo`. The inline elements between the range
  // and the surface are put back around it (shallow clones, attributes kept,
  // so a link keeps its href).
  function fragmentWithMarks(range, surface) {
    let frag = range.cloneContents();
    for (let n = elementOfNode(range.commonAncestorContainer); n && n !== surface && surface.contains(n);
      n = n.parentElement) {
      if (n.nodeName === 'P' || n.nodeName === 'DIV') continue; // a loose item's own paragraph
      const wrap = n.cloneNode(false);
      wrap.appendChild(frag);
      frag = document.createDocumentFragment();
      frag.appendChild(wrap);
    }
    return frag;
  }

  // Fix round 1 (I2, R37): the moved fragment fitted to the drop point. A
  // mark it carries that the drop point already sits inside is unwrapped:
  // `**bravo**` dropped into `**delta**` wrote `**de**bravo**lta**`, which
  // reparses with bravo NOT bold. A link dropped inside a link has no
  // Markdown at all (links do not nest; measured, the destination link came
  // back broken), and inside inline code no mark and no line break can be written (a
  // code span holds text only; a break used to vanish silently, v3.17.4 D2),
  // so those two are refused: false.
  const MARK_KIND = { STRONG: 'b', B: 'b', EM: 'i', I: 'i', DEL: 's', S: 's', STRIKE: 's', U: 'u', CODE: 'code', A: 'a' };
  function fitFragmentToDrop(frag, atNode, surface) {
    const kinds = {};
    for (let n = elementOfNode(atNode); n && n !== surface && surface.contains(n); n = n.parentElement) {
      if (MARK_KIND[n.nodeName]) kinds[MARK_KIND[n.nodeName]] = true;
    }
    const els = Array.prototype.slice.call(frag.querySelectorAll('*'));
    if (kinds.a && els.some((el) => el.nodeName === 'A')) return false;
    if (kinds.code && els.length) return false;
    els.forEach((el) => {
      if (!kinds[MARK_KIND[el.nodeName]] || el.nodeName === 'A') return;
      while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el);
      el.parentNode.removeChild(el);
    });
    return true;
  }
  // Merges `a` with its next sibling while both are the same mark
  // (sameSeamMark()), repeated inward, as joinSeam() does at a join.
  function mergeMarkSeam(a) {
    let n = a;
    while (n && sameSeamMark(n, n.nextSibling)) {
      const b = n.nextSibling;
      const inner = n.lastChild;
      while (b.firstChild) n.appendChild(b.firstChild);
      b.parentNode.removeChild(b);
      n = inner;
    }
  }

  // One end of a drag move: the lines it rewrites and how to serialize it.
  // A paragraph or heading rewrites its own lines; a list item rewrites its
  // whole run (its markers are run-global), with every other item replayed
  // from the file. null: this end cannot be written here.
  function textMoveEnd(blockEl, surface) {
    const type = blockEl.getAttribute('data-block-type');
    if (type === 'li') {
      const run = listRunOf(blockEl);
      const range = run.length ? runRangeOfBlocks({ lines: pageState.lines, blocks: pageState.blocks, stack }, run) : null;
      if (!range || blockOwnsNoLine(blockEl)) return null;
      return { kind: 'run', run, lis: [blockEl], first: range.startLine, last: range.endLine };
    }
    const rec = blockRecOf(blockEl);
    if (!rec || rec.endLine < rec.startLine) return null;
    if (inlineMd.serializeInline(surface).unsupported.length) return null;
    return { kind: 'block', blockEl, surface, type, depth: blockDepthOf(type, surface), id: rec.id,
      first: rec.startLine, last: rec.endLine, paraPrefix: paraPrefixOf(rec) };
  }
  // { text, ids } for one end, ids relative to its first line; text null when
  // the end is a paragraph left with no text (it is removed, as an emptied
  // paragraph is, R95).
  function textMoveEndText(end) {
    if (end.kind === 'run') {
      const carry = bystanderCarryOver(end.run, end.lis[0]);
      if (carry && end.lis[1]) delete carry[end.lis[1].getAttribute('data-block-id')];
      const out = serializeListEls(end.run, { carryOver: carry });
      return { text: out.md, ids: flightLineMapOf(out.lineMeta, 0).ids };
    }
    if (end.type === 'paragraph' && end.surface.textContent === '' && !end.surface.querySelector('img')) {
      // v3.17.11 R5: its comments stay as its line.
      const kept = inlineMd.keptCommentsMd(end.surface);
      return kept ? { text: kept, ids: {} } : { text: null, ids: {} };
    }
    // v3.18.0 T4: a continuation end keeps its column (burstCommitText()'s rule).
    return { text: prefixLines(surfaceCommitText(end.surface, end.type, end.depth), end.paraPrefix), ids: { [end.id]: 0 } };
  }

  // v3.17.3 B2 (R12): the move behind a text drop. `srcRange` is the dragged
  // selection in `srcBlockEl`'s surface, `destOffset` the drop point as an
  // offset in `destBlockEl`'s surface. The dragged fragment, with its marks,
  // leaves the source and goes in at the drop point, and the span from the
  // first affected line to the last is written as ONE commitRangeEdit (one
  // Ctrl+Z): both ends serialized, the lines between them kept byte for byte.
  // Pending typing is committed first, as its own op (D4), through the same
  // switchAwayFrom() a ⠿ drag takes, and both blocks are found again after it
  // (refindBlock(), as performBlockDrop() does). From there on it is
  // synchronous up to commitTypingThenStructure() (the v3.13.1 guard); a
  // failed render keeps the moved text on screen as a pending structure (D7).
  // v3.17.4 D1 (R4): `srcBlockEl` may be `destBlockEl` (a move inside one
  // block); `destOffset` is then in the surface's text BEFORE the move, a
  // drop inside the dragged text [from, to] writes nothing, and one past it
  // lands `to - from` earlier once the text has left.
  async function moveDroppedText(srcBlockEl, srcRange, destBlockEl, destOffset) {
    const srcSurface0 = textDropSurfaceOf(srcBlockEl);
    if (!srcSurface0 || !srcSurface0.contains(srcRange.startContainer) ||
        !srcSurface0.contains(srcRange.endContainer)) { refuseTextDrop(); return; }
    const from = offsetInSurface(srcSurface0, srcRange.startContainer, srcRange.startOffset);
    const to = offsetInSurface(srcSurface0, srcRange.endContainer, srcRange.endOffset);
    const dragged = srcSurface0.textContent.slice(from, to);
    if (!(to > from)) { refuseTextDrop(); return; }
    const same = srcBlockEl === destBlockEl;
    if (same && destOffset >= from && destOffset <= to) return;
    // Where the text goes in, counted once the dragged text has left.
    const insertAt = !same || destOffset <= to ? destOffset
      : Math.floor(destOffset) === Math.floor(to) ? from + (destOffset - to)
        : destOffset - (Math.floor(to) - Math.floor(from));
    // v3.15.0 R100 (b), as performBlockDrop(): no identity is taken while a
    // commit is in flight; both ends must still be on screen once it lands.
    if (!commitsSettled()) {
      await settleCommits();
      if (!srcBlockEl.isConnected || !destBlockEl.isConnected) {
        showError(DROPPED_GESTURE_MESSAGE, null, null);
        return;
      }
    }
    const srcIdentity = captureBlockIdentity(srcBlockEl);
    const destIdentity = captureBlockIdentity(destBlockEl);
    const srcSelf = ownsOpenSession(srcBlockEl);
    const destSelf = ownsOpenSession(destBlockEl);
    if (!(await switchAwayFrom())) return;
    if (!commitsSettled()) await settleCommits();
    const src = refindBlock(srcBlockEl, srcIdentity, srcSelf);
    const dest = refindBlock(destBlockEl, destIdentity, destSelf);
    const srcSurface = src ? textDropSurfaceOf(src) : null;
    const destSurface = dest ? textDropSurfaceOf(dest) : null;
    if (!srcSurface || !destSurface || (src === dest) !== same ||
        srcSurface.textContent.slice(from, to) !== dragged || Math.floor(destOffset) > destSurface.textContent.length) {
      showError(DROPPED_GESTURE_MESSAGE, null, null);
      return;
    }
    let ends;
    const a = textMoveEnd(src, srcSurface);
    const b = textMoveEnd(dest, destSurface);
    if (!a || !b) { refuseTextDrop(); return; }
    if (same) {
      // One block: one end (a list item's run with `lis: [src]`).
      if (a.kind === 'run' && !listRunSupportsStructuralEdit(a.run, src)) { refuseTextDrop(); return; }
      ends = [a];
    } else if (a.kind === 'run' && b.kind === 'run' && a.run[0] === b.run[0]) {
      if (!listRunSupportsStructuralEdit(a.run, [src, dest])) { refuseTextDrop(); return; }
      ends = [{ kind: 'run', run: a.run, lis: [src, dest], first: a.first, last: a.last }];
    } else {
      if ((a.kind === 'run' && !listRunSupportsStructuralEdit(a.run, src)) ||
          (b.kind === 'run' && !listRunSupportsStructuralEdit(b.run, dest))) { refuseTextDrop(); return; }
      ends = a.first < b.first ? [a, b] : [b, a];
      if (ends[0].last >= ends[1].first) { refuseTextDrop(); return; }
    }
    const range = document.createRange();
    const p = pointInSurface(srcSurface, from);
    const q = pointInSurface(srcSurface, to);
    range.setStart(p[0], p[1]);
    range.setEnd(q[0], q[1]);
    // The fragment is built, fitted to where it lands and asked of the inline
    // serializer before anything on screen changes; the source's own nodes
    // are untouched by all three (cloneContents()).
    const frag = fragmentWithMarks(range, srcSurface);
    // Where it lands: in one block, the point is taken after the dragged text
    // has left, so the fit reads a copy of the surface with that delete
    // already done (the same steps as the real one below).
    let at = pointInSurface(destSurface, destOffset);
    let fitAt = at;
    let fitSurface = destSurface;
    if (same) {
      fitSurface = srcSurface.cloneNode(true);
      const p0 = pointInSurface(fitSurface, from);
      const q0 = pointInSurface(fitSurface, to);
      const gone = document.createRange();
      gone.setStart(p0[0], p0[1]);
      gone.setEnd(q0[0], q0[1]);
      gone.deleteContents();
      dropEmptyInlines(fitSurface);
      fitSurface.normalize();
      fitAt = pointInSurface(fitSurface, insertAt);
    }
    if (!fitFragmentToDrop(frag, fitAt[0], fitSurface)) { refuseTextDrop(); return; }
    // A heading is one line: a hard break in the moved text becomes a space.
    if (dest.getAttribute('data-block-type') === 'heading') {
      Array.prototype.slice.call(frag.querySelectorAll('br')).forEach((br) => {
        br.parentNode.replaceChild(document.createTextNode(' '), br);
      });
    }
    const probe = document.createElement('p');
    probe.appendChild(frag.cloneNode(true));
    if (inlineMd.serializeInline(probe).unsupported.length) { refuseTextDrop(); return; }
    if (pageState.currentBurst) endBurstWithoutResolve();
    startStructuralKey();
    const movedLen = frag.textContent.length;
    withFocusoutSuppressed(() => {
      range.deleteContents();
      dropEmptyInlines(srcSurface);
      srcSurface.normalize();
      if (same) at = pointInSurface(destSurface, insertAt);
      const firstIn = frag.firstChild;
      const lastIn = frag.lastChild;
      const ins = document.createRange();
      ins.setStart(at[0], at[1]);
      ins.collapse(true);
      ins.insertNode(frag);
      // A moved mark that lands against one of the same kind becomes one
      // mark (`**bravo**` dropped at the start of `**delta**` is
      // `**bravodelta**`, not two bold runs with an empty HTML comment
      // between them). normalize()
      // first: insertNode() splits the text node it lands in and leaves an
      // empty one at the seam. Right seam first: the left one may absorb the
      // first inserted node. A text node normalize() merged away has no mark
      // seam to join.
      destSurface.normalize();
      if (lastIn && lastIn.isConnected) mergeMarkSeam(lastIn);
      if (firstIn && firstIn.isConnected && firstIn.previousSibling) mergeMarkSeam(firstIn.previousSibling);
      dropEmptyInlines(destSurface);
      destSurface.normalize();
      pageState.structureMutated = true;
    });
    const first = ends[0].first;
    const last = ends[ends.length - 1].last;
    const serialize = () => {
      const t0 = textMoveEndText(ends[0]);
      const ids = {};
      const place = (rel, at) => Object.keys(rel).forEach((id) => { ids[id] = at + rel[id]; });
      if (ends.length === 1) {
        place(t0.ids, first);
        return { text: t0.text, lineMap: { ids, provisional: null } };
      }
      const t1 = textMoveEndText(ends[1]);
      let gap = pageState.lines.slice(ends[0].last, ends[1].first - 1);
      // An emptied paragraph goes with one blank line next to it.
      if (t0.text === null && gap.length && mdBlank(gap[0])) gap = gap.slice(1);
      if (t1.text === null && gap.length && mdBlank(gap[gap.length - 1])) gap = gap.slice(0, -1);
      const head = t0.text === null ? [] : t0.text.split('\n');
      place(t0.ids, first);
      place(t1.ids, first + head.length + gap.length);
      const out = head.concat(gap, t1.text === null ? [] : t1.text.split('\n'));
      // Final review I3 (R56): `gap` is every line between the two ends,
      // sliced from `lines` (only a blank next to an emptied paragraph is
      // dropped), so the text carries a definition there already. Unflagged,
      // keepDefinitionLines() appended a second copy. The one-end text (one
      // list run) has no gap: a list run never spans a definition.
      return { text: out.join('\n'), lineMap: { ids, provisional: null }, carriesGap: true };
    };
    const s = serialize();
    const destId = dest.getAttribute('data-block-id');
    const ok = await commitTypingThenStructure({ typed: null, text: s.text, carriesGap: s.carriesGap === true,
      range: () => [first, last], oldRange: [first, last], lineMap: s.lineMap,
      pending: { surfaces: same ? [srcSurface] : [srcSurface, destSurface], serialize } });
    if (!ok) return;
    // The moved text stays selected where it landed, as the browser's own
    // move leaves it.
    const landed = s.lineMap.ids[destId] !== undefined ? blockElAtLine(s.lineMap.ids[destId]) : null;
    const surface = landed ? blockContentEl(landed) : null;
    if (!surface || !surface.classList.contains('ed-wys-armed')) return;
    surface.focus();
    restoreSelection(surface, insertAt, Math.floor(insertAt) + movedLen);
  }

  return {
    wireTextDrop,
    get textDrag() { return textDrag; },
  };
}

return { create };

});
