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
// State read: blocks, currentBurst, activeEditor, switching, blockSelection.
// State written: nothing.
// Gives: liveForPress, caretTake, caretDrawn, caretSettle, caretBelowPicture, typeAhead.
function create(page) {
  const {
    pageState, switchAwayFrom, settledGestureBlock, captureBlockIdentity, refindBlock, ownsOpenSession,
    reconcileBlocksCommits, showError, showNotice, DROPPED_GESTURE_MESSAGE, FLIGHT_DROPPED_MESSAGE,
    activeFlightSurface, captureCaretForSave, restoreCaretForSave, surfaceUnits, waveEditorIsModal,
    blockSourceOf, blockElAtLine, createTransient, placeCaretAtUnit, caretUnitAfterRender,
    captureModeOn, contentEl, ED_LIGHTBOX_TARGETS,
  } = page;

  // `blockEl` once whatever was open has been written, found again when that
  // redrew it. null: the session stays open with its banner, or the block is
  // gone (the notice is shown). What had the focus is left first, so its own
  // focusout cannot end the edit the caller is about to open; with `keepCaret`
  // (the wave editor gives the keyboard back when it closes) the caret stands
  // in its text again instead.
  async function liveForPress(blockEl, o) {
    const keepCaret = !!(o && o.keepCaret);
    blockEl = await settledGestureBlock(blockEl);
    if (!blockEl) return null;
    const seen = reconcileBlocksCommits() ? null : captureBlockIdentity(blockEl);
    const own = ownsOpenSession(blockEl);
    const ae = document.activeElement;
    if (!keepCaret && ae && ae !== document.body && !ae.classList.contains('ed-block') &&
        typeof ae.blur === 'function') ae.blur();
    if (pageState.switching || pageState.activeEditor || pageState.currentBurst) {
      if (!(await switchAwayFrom())) return null;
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
    restoreCaretForSave(saved);
    if (document.activeElement !== document.body) return;
    // Its block is on another line, or fewer blocks are left (a block above it
    // was deleted): the only text that reads as the caret's own.
    const own = pageState.blocks.map((b) => blockElAtLine(b.startLine)).map((el) => {
      if (!el) return null;
      if (saved.place.cell !== null) return el.querySelectorAll('.ed-wys-cell')[saved.place.cell];
      const s = el.querySelector('.ed-wys-armed');
      return s && s.closest('.ed-block') === el ? s : null;
    }).filter((s) => s && surfaceUnits(s).text.trim() === saved.place.text.trim());
    if (own.length !== 1 || !saved.place.text.trim()) return;
    own[0].focus({ preventScroll: true });
    placeCaretAtUnit(own[0], caretUnitAfterRender(own[0], saved.place, true), true, saved.place.tail);
  }

  // A picture holds no caret: with none left in a text, the next key goes into
  // an empty paragraph below it, as below a divider or a diagram.
  function caretBelowPicture(source) {
    caretSettle();
    if (activeFlightSurface() || pageState.activeEditor || pageState.blockSelection) return;
    const mine = pageState.blocks.filter((b) => blockSourceOf(b) === source).pop();
    const el = mine ? blockElAtLine(mine.startLine) : null;
    if (el) createTransient(el, { focus: true });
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
  // open they go with the notice.
  let hold = null; // [{ key }]
  window.addEventListener('keydown', (e) => {
    if (!hold || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.keyCode === 229) return;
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
    try {
      return await open();
    } finally {
      if (hold === mine) hold = null;
      let lost = false;
      mine.forEach((key) => {
        const field = document.activeElement;
        if (field && (field.isContentEditable || field.tagName === 'TEXTAREA')) typeKey(field, key);
        else lost = true;
      });
      if (lost) showNotice(FLIGHT_DROPPED_MESSAGE);
    }
  }

  return {
    liveForPress, caretTake, caretDrawn, caretSettle, caretBelowPicture, typeAhead,
  };
}

return { create };
});
