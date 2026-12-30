'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageCaretKeep` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageCaretKeep = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The caret kept across a render that replaces the block it is in: read off as a
// block id and an offset into the text the block shows, and put back in the block
// drawn anew. A save, the toolbar and the history steps use it.
//
// Document: blocks.
// State read: currentBurst.
// State written: patchLandedSurface.
// Gives: captureCaretForSave, restoreCaretForSave, surfaceUnits, caretPlaceIn, caretUnitAfterRender,
// placeCaretAtUnit.
function create(page) {
  const {
    pageState, docState, contentEl, itemParagraphOf, leavesAround, placeCaretAtEnd, editSurfaceOf, tailBrAfter,
    blockContentEl, isTransient, burstBaselineHtml, sameBurstHtml, lineBelowPicture, captureBlockIdentity, blockElSaved,
  } = page;

  // v3.4.0 §3: the save button's own caret rescue. commitThenSave() in client.js
  // may resolve (commit + re-render) a still-open burst before save() ever
  // runs, and that render is exactly the class of render that strands the
  // caret on BODY when the caret was sitting inside the block being
  // replaced — recorded, for undo/redo/image, in activateToolbarCursor()'s
  // own comment ("join them ONLY when the surface has an uncommitted
  // edit"), and unconditionally for quote/code/line (backlog #6, still
  // open). `save` must not become a fourth name on that list — and
  // deliberately does NOT reuse undo()/redo()'s own path to avoid it:
  // neither of them has any rescue at all (that gap is recorded as
  // deferred, not fixed), so there is nothing there worth copying.
  //
  // What captureCaretForSave() saves: which `.ed-block` the caret's FOCUS
  // end was in (`data-block-id` — stable across a same-shape commit, since
  // buildBlockMap() numbers every block by document order starting at 0 on
  // every render, and a text-only edit that neither adds nor removes a
  // block leaves every block's id exactly where it was) and how many
  // characters into that block's own rendered text that end sat (every text
  // node before it, concatenated — the same measure
  // `Range.toString().length` gives over a selectNodeContents() range
  // clipped to that point). restoreCaretForSave() reverses it: walk the
  // (possibly brand-new) block's text nodes until that many characters are
  // consumed, and collapse a Range there. It is a no-op whenever the caret
  // was never stranded in the first place (the common case — a clean
  // document, or a burst with nothing uncommitted, never touches the DOM at
  // all) — checked by asking whether focus is still on BODY afterwards, not
  // by trying to predict which of the paths above ran.
  //
  // Review C1: `sel.focusNode`/`focusOffset`, not `anchorNode`/
  // `anchorOffset`, and no `!sel.isCollapsed` bail-out. The first version
  // gave up on any non-collapsed selection entirely — MEASURED: type at the
  // end of a block without committing, extend the selection left with
  // Shift+ArrowLeft, click save — restoreCaretForSave() never ran at all
  // (captureCaretForSave() had already returned null), and the caret was
  // left exactly where quote/code/line leave it: on BODY, typing silently
  // discarded. That is backlog #6's own symptom, reached through a keyboard
  // path that is not remotely rare (fix a typo with Shift+Arrow, then Ctrl+
  // S/Alt+F10+Enter on `save`). A collapsed caret is only the special case
  // where anchor and focus already coincide; using focus and dropping the
  // guard restores BOTH cases through one path. Collapsing the RESTORED
  // caret at that single point (rather than reconstructing the whole
  // pre-click range) is deliberate — landing at the focus end, one keyboard
  // Shift+Arrow removed from BODY rather than on it, is what backlog #6
  // asks for; there is no saved anchor position left to rebuild a
  // non-collapsed selection FROM once the block has been re-rendered.
  function captureCaretForSave() {
    pageState.patchLandedSurface = null;
    const sel = typeof window.getSelection === 'function' ? window.getSelection() : null;
    if (!sel || sel.rangeCount === 0) return null;
    const focus = sel.focusNode;
    if (!focus) return null;
    const host = focus.nodeType === 1 ? focus : focus.parentElement;
    const blockEl = host && host.closest ? host.closest('.ed-block') : null;
    if (!blockEl) return null;
    const blockId = blockEl.getAttribute('data-block-id');
    // v3.18.2 (final review M2): a new paragraph has no id before it is written;
    // its commit puts the focus in the block it became (resolveTransientBurst()).
    if (blockId === null) {
      const own = isTransient(blockEl) ? caretPlaceIn(blockEl, focus, sel.focusOffset) : null;
      return own ? { transient: true, place: own } : null;
    }
    const measure = document.createRange();
    measure.selectNodeContents(blockEl);
    measure.setEnd(focus, sel.focusOffset);
    const place = caretPlaceIn(blockEl, focus, sel.focusOffset);
    // v3.17.16 R3 (K5): where the block starts and how many blocks there are,
    // so the restore can tell its block from the one that took its id.
    const rec = docState.blocks.find((b) => b.id === Number(blockId));
    return { blockId: blockId, offset: measure.toString().length, place,
      startLine: rec ? rec.startLine : null, count: docState.blocks.length,
      was: captureBlockIdentity(blockEl) };
  }

  // `history`: around an undo or a redo, where a space or a line that is gone
  // is the step itself, so nothing is put back (v3.18.2 K21 / K22).
  function restoreCaretForSave(saved, opts) {
    const history = !!(opts && opts.history);
    // Nothing to do when the caret was never stranded — leave whatever is
    // focused (including a genuinely different block the user clicked into
    // meanwhile) alone. v3.18.2 K24: what a patch's own landing is in is the
    // caret's block at its end, which is stranded as well (not around an undo or
    // a redo, whose landing that is).
    if (!saved) return;
    if (saved.transient) {
      const surface = editSurfaceOf(document.activeElement);
      if (history || !surface || isTransient(surface.closest('.ed-block')) ||
          surfaceUnits(surface).text.trim() !== saved.place.text.trim()) return;
      placeCaretAtUnit(surface, caretUnitAfterRender(surface, saved.place, true), true, saved.place.tail);
      return;
    }
    const landed = !history && pageState.patchLandedSurface && saved.place &&
      pageState.patchLandedSurface === document.activeElement ? pageState.patchLandedSurface : null;
    pageState.patchLandedSurface = null;
    if (!landed && document.activeElement !== document.body) return;
    // v3.17.16 R3 (K5, v3.17.13 review M1): ids are numbered by document
    // order, so a commit that removes this block, or adds or removes one
    // above it, hands its id to a neighbour. Only the block that still starts
    // where it did, with no fewer blocks than before (a box that split into
    // two keeps the first half's id), is the same one; otherwise the caret
    // stays put.
    // Measured before: an untouched "/" 標題 1 discarded on save (now kept,
    // R4) put the caret into the paragraph below, and W was written there.
    // What was held (page/held-writes.js) went into the file with this save, and may
    // have moved the block: with evenly spaced paragraphs the one above it then had
    // its id and its line, and the next keys.
    let blockEl = history ? null : blockElSaved(saved.was);
    if (!blockEl) {
      const rec = docState.blocks.find((b) => b.id === Number(saved.blockId));
      if (!rec || rec.startLine !== saved.startLine || docState.blocks.length < saved.count) return;
      blockEl = contentEl.querySelector('.ed-block[data-block-id="' + saved.blockId + '"]');
    }
    // Review M1 (v3.4.0): no block left to place a caret in leaves it on BODY;
    // BODY is not focusable, so there is no better fallback here.
    let surface = blockEl && blockContentEl(blockEl);
    if (!surface || (!history && lineBelowPicture(blockEl))) return;
    const place = saved.place;
    if (place) {
      // v3.18.2 K20: the same cell, never the one the block-wide count ran into.
      if (place.cell !== null) surface = blockEl.querySelectorAll('.ed-wys-cell')[place.cell];
      if (!surface || (landed && landed !== surface)) return;
      placeCaretAtUnit(surface, caretUnitAfterRender(surface, place, !history), !history, place.tail);
      return;
    }
    const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT);
    let remaining = saved.offset;
    let node = walker.nextNode();
    let target = null;
    let targetOffset = 0;
    while (node) {
      if (remaining <= node.nodeValue.length) { target = node; targetOffset = remaining; break; }
      remaining -= node.nodeValue.length;
      node = walker.nextNode();
    }
    if (!target) { placeCaretAtEnd(surface); return; }
    const range = document.createRange();
    range.setStart(target, targetOffset);
    range.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  // v3.18.2 K20-K24: a surface as the caret counts it across a render: one unit a
  // character (any whitespace a space), a `\n` a <br>, U+FFFC an image. The tail
  // <br> (insertBrAtCaret()) is never written, so it counts for nothing. Characters
  // alone cannot tell the end of a line from the start of the next (final review I3).
  function surfaceUnits(surface) {
    const at = [];
    let text = '';
    const add = (node, t) => { at.push({ node, start: text.length, len: t.length }); text += t; };
    const walk = (parent) => {
      for (let n = parent.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 3) { if (n.data.length) add(n, n.data.replace(/[\s\u00a0]/g, ' ')); continue; }
        if (n.nodeType !== 1) continue;
        if (n.nodeName === 'BR') { if (n.getAttribute('data-ed-tail') !== '1') add(n, '\n'); continue; }
        if (n.nodeName === 'IMG' || n.nodeName === 'INPUT') { add(n, '\ufffc'); continue; }
        walk(n);
      }
    };
    walk(surface);
    return { at, text };
  }
  function indexInParent(node) {
    return Array.prototype.indexOf.call(node.parentNode.childNodes, node);
  }
  // { cell, text, offset }: the surface, as text units and the caret's place among
  // them; null when the caret is in none. A caret behind the last <br>, with no
  // line of its own there (placeCaretAtEnd()), is drawn in front of it.
  function caretPlaceIn(blockEl, node, offset) {
    const surface = editSurfaceOf(node);
    if (!surface || !blockEl.contains(surface)) return null;
    const caret = document.createRange();
    caret.setStart(node, offset);
    caret.collapse(true);
    const { at, text } = surfaceUnits(surface);
    let n = 0;
    for (let i = 0; i < at.length; i++) {
      const u = at[i];
      if (u.node === node) { n = u.start + Math.min(offset, u.len); break; }
      const passed = u.node.nodeType === 3 ? caret.comparePoint(u.node, u.len) <= 0
        : caret.comparePoint(u.node.parentNode, indexInParent(u.node) + 1) <= 0;
      if (!passed) break;
      n = u.start + u.len;
    }
    const last = at[at.length - 1];
    if (last && last.node.nodeName === 'BR' && n === text.length && !leavesAround(caret, surface).after.length) n--;
    return {
      cell: surface.classList.contains('ed-wys-cell')
        ? Array.prototype.indexOf.call(blockEl.querySelectorAll('.ed-wys-cell'), surface) : null,
      text, offset: n,
      // v3.18.5 m1: the tail <br> was on screen (insertBrAtCaret()).
      tail: !!surface.querySelector('br[data-ed-tail="1"]'),
    };
  }
  // What is put back on screen is not an edit: the burst a patch's landing opened
  // there, if any, starts over from it.
  function putBackOnScreen(surface, put) {
    const burst = pageState.currentBurst;
    const untouched = !!(burst && burst.editEl && burst.editEl.contains(surface)) &&
      sameBurstHtml(burstBaselineHtml(burst.editEl), burst.original);
    put();
    if (!untouched) return;
    burst.original = burstBaselineHtml(burst.editEl);
    burst.history.start();
  }
  // Where `place` is in the re-rendered surface. A heading's and a cell's render
  // trims the spaces at its ends: a leading one moves the place, and trailing ones
  // the caret was behind are put back as the U+00A0 the engine typed (the file has
  // them), so the next word is not glued to the last (`putBack`: a save, not an
  // undo). Measured on c51b0e4: `x `, Ctrl+S, foo — `xfoo` in a heading, foo in
  // the NEXT cell in a table. Where the render changed the text itself, the place
  // is kept by whichever side of the caret is as it was.
  function caretUnitAfterRender(surface, place, putBack) {
    const was = place.text;
    const now = surfaceUnits(surface).text;
    if (was === now) return place.offset;
    const trim = (t) => t.replace(/^ +| +$/g, '');
    if (trim(was) === trim(now)) {
      const lead = (t) => t.length - t.replace(/^ +/, '').length;
      const offset = Math.max(0, place.offset - Math.max(0, lead(was) - lead(now)));
      const missing = offset - now.length;
      if (missing <= 0 || !now.length || !putBack) return Math.min(offset, now.length);
      const host = itemParagraphOf(surface, true) || surface;
      const last = host.lastChild;
      const spaces = '\u00a0'.repeat(missing);
      putBackOnScreen(surface, () => {
        if (last && last.nodeType === 3) last.appendData(spaces);
        else host.appendChild(document.createTextNode(spaces));
      });
      return offset;
    }
    if (now.indexOf(was.slice(0, place.offset)) === 0) return place.offset;
    const after = was.slice(place.offset);
    if (now.slice(now.length - after.length) === after) return now.length - after.length;
    return Math.min(place.offset, now.length);
  }
  // K22: behind a last <br> there is no line to stand on, and the caret went in
  // front of it, so the next character was written before the break (`Alpha.foo<br>`
  // measured on c51b0e4). The tail <br> Shift+Enter makes is put back, and the
  // caret in front of it; it is never written.
  // v3.18.5 m1: it is put back wherever the caret goes (`hadTail`: it was on
  // screen before the save). Without it the render's last <br> only holds the
  // empty last line, and the engine takes it out with the first character typed
  // on that line: three Shift+Enter, ArrowLeft, Ctrl+S, foo wrote
  // `Alpha.<br><br>foo` (measured on b20096c, both engines, every surface).
  function placeCaretAtUnit(surface, offset, putBack, hadTail) {
    const { at } = surfaceUnits(surface);
    let point = null;
    for (let i = 0; i < at.length && !point; i++) {
      const u = at[i];
      if (u.node.nodeType === 3) {
        if (offset <= u.start + u.len) point = [u.node, Math.max(0, offset - u.start)];
      } else if (offset <= u.start) {
        point = [u.node.parentNode, indexInParent(u.node)];
      }
    }
    const last = at[at.length - 1];
    if (!point && last && last.node.nodeName === 'BR' && putBack) {
      const tail = document.createElement('br');
      tail.setAttribute('data-ed-tail', '1');
      putBackOnScreen(surface, () => last.node.parentNode.insertBefore(tail, last.node.nextSibling));
      point = [tail.parentNode, indexInParent(tail)];
    } else if (point && putBack && hadTail && last && last.node.nodeName === 'BR' &&
        tailBrAfter(last.node, surface) === false) {
      const tail = document.createElement('br');
      tail.setAttribute('data-ed-tail', '1');
      putBackOnScreen(surface, () => last.node.parentNode.insertBefore(tail, last.node.nextSibling));
    }
    if (!point) { placeCaretAtEnd(surface); return; }
    const range = document.createRange();
    range.setStart(point[0], point[1]);
    range.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  return {
    captureCaretForSave, restoreCaretForSave, surfaceUnits, caretPlaceIn, caretUnitAfterRender, placeCaretAtUnit,
  };
}

return { create };
});
