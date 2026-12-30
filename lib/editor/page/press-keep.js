'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPagePressKeep` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPagePressKeep = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The first press after typing. Leaving a paragraph commits it, and the commit
// redraws the page: the first one of a session replaces every block, a later
// one the block that changed. The pressed control's block and the block with
// the caret can both be gone when the gesture goes on. This is the one place
// for the rules that follow from it:
//   liveForPress(): the pressed block, found again after the commit;
//   caretTake() / caretSettle(): a render never takes the caret away;
//   a press on a picture still opens it when the commit redrew it before the
//   button came up;
//   typeAhead(): keys typed before the pressed field is open go into it.
//
// Document: blocks.
// Render state: blocksCommits.
// State read: currentBurst, activeEditor, switching, blockSelection.
// State written: nothing.
// Gives: liveForPress, caretTake, caretDrawn, caretSettle, typeAhead.
function create(page) {
  const {
    pageState, renderState, docState, switchAwayFrom, settledGestureBlock, captureBlockIdentity, refindBlock, ownsOpenSession,
    showError, showNotice, DROPPED_GESTURE_MESSAGE, FLIGHT_DROPPED_MESSAGE,
    activeFlightSurface, captureCaretForSave, restoreCaretForSave, surfaceUnits, waveEditorIsModal,
    blockElAtLine, placeCaretAtUnit, caretUnitAfterRender, captureModeOn, contentEl, ED_LIGHTBOX_TARGETS, settleCommits, ensureBurst, editSurfaceOf,
  } = page;

  // `blockEl` once whatever was open has been written, found again when that
  // redrew it. null: the session stays open with its banner, or the block is
  // gone (the notice is shown). What had the focus is left first, so its own
  // focusout cannot end the edit the caller is about to open; with `keepCaret`
  // (the wave editor gives the keyboard back when it closes) the caret stands
  // in its text again instead.
  async function liveForPress(blockEl, o) {
    const keepCaret = !!(o && o.keepCaret);
    const gone = () => !!(o && o.still && !o.still()); // the writer pressed something else since
    blockEl = await settledGestureBlock(blockEl);
    if (!blockEl || gone()) return null;
    const seen = renderState.blocksCommits ? null : captureBlockIdentity(blockEl);
    const own = ownsOpenSession(blockEl);
    const ae = document.activeElement;
    if (!keepCaret && ae && ae !== document.body && !ae.classList.contains('ed-block') &&
        typeof ae.blur === 'function') ae.blur();
    if (pageState.switching || pageState.activeEditor || pageState.currentBurst) {
      if (!(await switchAwayFrom())) return null;
      if (gone()) return null;
      if (keepCaret) {
        caretSettle();
        if (pageState.currentBurst && !(await switchAwayFrom())) return null;
      }
      blockEl = refindBlock(blockEl, seen, own);
      if (!blockEl) showError(DROPPED_GESTURE_MESSAGE, null, null);
    }
    return blockEl;
  }

  // ── the caret across a render ───────────────────────────────────────────
  // Taken right before the DOM is replaced, only when the focus is in a text
  // surface then (a gesture that takes the focus off first keeps it off).
  // Settled after the render's caller has had its turn: a caller that put the
  // focus or the caret somewhere knows better, and so does an open editor.
  let taken = null;    // captureCaretForSave()'s record
  let drawnAt = null;  // where the render itself left the selection
  function selectionPoint() {
    const sel = window.getSelection();
    return sel && sel.rangeCount ? { node: sel.focusNode, offset: sel.focusOffset, el: document.activeElement } : null;
  }
  function caretTake() {
    // A second render before the first one's caret was settled: still that one.
    if (activeFlightSurface()) taken = captureCaretForSave();
    else if (document.activeElement !== document.body) taken = null;
  }
  function caretDrawn() { drawnAt = taken ? selectionPoint() : null; }
  // The texts (cells) that read as the one the caret was in: { id, el }.
  function ownTexts(saved) {
    return docState.blocks.map((b) => {
      const el = blockElAtLine(b.startLine);
      const armed = el && el.querySelector('.ed-wys-armed');
      return { id: b.id, el: !el ? null : saved.place.cell !== null ? el.querySelectorAll('.ed-wys-cell')[saved.place.cell]
        : armed && armed.closest('.ed-block') === el ? armed : null };
    }).filter((o) => o.el && surfaceUnits(o.el).text.trim() === saved.place.text.trim());
  }
  function caretSettle() {
    const saved = taken;
    const at = drawnAt;
    taken = drawnAt = null;
    if (!saved || !saved.place || pageState.activeEditor || pageState.blockSelection || waveEditorIsModal() || captureModeOn()) return;
    const surface = activeFlightSurface();
    if (surface) {
      const now = selectionPoint();
      if (!at || !now || now.node !== at.node || now.offset !== at.offset || now.el !== at.el) return;
      // The same text, or the caret's place in it says nothing.
      if (surfaceUnits(surface).text.trim() !== saved.place.text.trim()) return;
    }
    const own = ownTexts(saved);
    // Its number and first line can be a neighbour's by now (a picture written
    // above it), so its text says which block it is.
    if (saved.transient || own.some((o) => o.id === Number(saved.blockId))) restoreCaretForSave(saved);
    if (document.activeElement !== document.body) return;
    if (own.length !== 1 || !saved.place.text.trim()) return;
    own[0].el.focus({ preventScroll: true });
    placeCaretAtUnit(own[0].el, caretUnitAfterRender(own[0].el, saved.place, true), true, saved.place.tail);
  }

  // ── a press on a picture or a diagram ───────────────────────────────────
  // The press takes the focus off the text, which commits it; the picture is
  // then another node before the button comes up, and the browser sends no
  // click at all. The release gives the same picture its click.
  let picturePress = null; // { el, at }
  const pictures = () => Array.from(contentEl.querySelectorAll(ED_LIGHTBOX_TARGETS));
  document.addEventListener('mousedown', (e) => {
    const el = e.button === 0 && e.target.closest ? e.target.closest(ED_LIGHTBOX_TARGETS) : null;
    picturePress = el && contentEl.contains(el) ? { el, at: pictures().indexOf(el) } : null;
  }, true);
  document.addEventListener('click', () => { picturePress = null; }, true);
  document.addEventListener('mouseup', (e) => {
    const press = picturePress;
    if (!press || press.el.isConnected || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    const el = pictures()[press.at];
    if (!el || !el.contains(e.target)) return;
    setTimeout(() => {
      if (picturePress !== press || !el.isConnected) return;
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY }));
    }, 0);
  }, true);

  // ── keys typed ahead of the field a press opens ─────────────────────────
  // From the press until `open()` is done, text, Enter and Backspace are kept
  // in order; then they are typed into the field it opened. With no field
  // open they go with the notice. A press elsewhere, or a field outside the
  // text that took the focus, ends it: `still()` is false, nothing opens.
  // Except a press on something else in the page that is not a text (the next
  // caption) with keys kept: those are written first, where they were typed.
  let hold = null;         // the keys, in order
  let holdFrom = null;     // the event whose press it is
  const opening = new Set(); // every hold whose open() is not done
  const FIELDS = 'input, textarea, select, [role="dialog"]';
  function leave(e, keepTyped) {
    if (e === holdFrom) return;
    let lost = false;
    opening.forEach((keys) => {
      if (keepTyped && keys.length) return;
      opening.delete(keys);
      if (hold === keys) hold = null;
      if (keys.length) lost = true;
    });
    if (lost) showNotice(FLIGHT_DROPPED_MESSAGE);
  }
  window.addEventListener('mousedown', (e) => {
    const el = e.target;
    leave(e, contentEl.contains(el) && !el.isContentEditable && !el.closest(FIELDS));
  }, true);
  window.addEventListener('focusin', (e) => {
    if (e.target.closest && e.target.closest(FIELDS) && !contentEl.contains(e.target)) leave(e);
  }, true);
  window.addEventListener('keydown', (e) => {
    if (!hold || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.keyCode === 229) return;
    if (e.target.closest && e.target.closest(FIELDS)) return;
    if (Array.from(e.key).length !== 1 && e.key !== 'Enter' && e.key !== 'Backspace') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    hold.push(e.key);
  }, true);
  function typeKey(field, key) {
    if (key.length > 1) {
      const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      field.dispatchEvent(ev);
      if (ev.defaultPrevented) return;
    }
    if (key === 'Backspace') document.execCommand('delete');
    else document.execCommand('insertText', false, key === 'Enter' ? '\n' : key);
  }
  async function typeAhead(open) {
    const mine = hold = [];
    opening.add(mine);
    holdFrom = window.event || null;
    try {
      const done = await open(() => opening.has(mine));
      // The focus it left may have started a write of what is held: typed while that is
      // out, the keys were in no burst, and the next drawing took them away. A field with an
      // editor of its own (a caption, a source box) gets them now: the next press, already
      // waiting, would take the focus from it.
      if (mine.length && !pageState.activeEditor) {
        await settleCommits();
        ensureBurst(editSurfaceOf(document.activeElement));
      }
      return done;
    } finally {
      const left = !opening.delete(mine);
      if (hold === mine) hold = null;
      let lost = false;
      (left ? [] : mine).forEach((key) => {
        const field = document.activeElement;
        if (field && (field.isContentEditable || field.tagName === 'TEXTAREA')) typeKey(field, key);
        else lost = true;
      });
      if (lost) showNotice(FLIGHT_DROPPED_MESSAGE);
    }
  }

  return {
    liveForPress, caretTake, caretDrawn, caretSettle, typeAhead,
  };
}

return { create };
});
