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
//   typeAhead(): keys typed before the pressed field is open go into it;
//   a press whose write was refused gives the caret back to the text it left.
//
// Document: blocks.
// Render state: blocksCommits.
// State read: currentBurst, activeEditor, switching, blockSelection.
// State written: nothing.
// Gives: liveForPress, caretTake, caretDrawn, caretSettle, typeAhead, caretBack.
function create(page) {
  const {
    pageState, renderState, docState, switchAwayFrom, settledGestureBlock, captureBlockIdentity, refindBlock, ownsOpenSession,
    showError, showNotice, DROPPED_GESTURE_MESSAGE, FLIGHT_DROPPED_MESSAGE,
    activeFlightSurface, captureCaretForSave, restoreCaretForSave, surfaceUnits, waveEditorIsModal,
    blockElAtLine, placeCaretAtUnit, caretUnitAfterRender, captureModeOn, contentEl, ED_LIGHTBOX_TARGETS, commitsSettled, settleCommits, ensureBurst,
    editSurfaceOf, takeBackComposedText, placeCaretAtSurfaceStart, selectionSnapshotIn, restoreSelection, offsetInSurface,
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

  // ── a press whose write was refused ─────────────────────────────────────
  // The press took the focus off a text, the write of that text failed, and
  // what was pressed did not open: the focus is on nothing (or on a field
  // with no edit of its own). The keys typed next belong where the writer
  // was: the text gets the focus back, with the caret where it stood.
  let left = null; // { el, snap }: what lost the focus last, and its selection
  const TEXTS = '.ed-wys-armed, .ed-wys-cell, .ed-fm-field, .ed-fm-new [contenteditable], .ed-cap-text, pre[data-ed-code-edit], textarea';
  window.addEventListener('focusout', (e) => {
    const el = e.target && e.target.closest && contentEl.contains(e.target) ? e.target.closest(TEXTS) : null;
    if (!el || (el.matches('.ed-fm-field') && !pageState.activeEditor)) return;
    left = { el, snap: selectionSnapshotIn(el) };
  }, true);
  window.addEventListener('focusin', (e) => {
    if (!e.target.matches || !e.target.matches('.ed-fm-field')) left = null;
  }, true);
  function caretBack() {
    const was = left;
    const at = document.activeElement;
    const nowhere = !at || at === document.body ||
      (at.matches('.ed-fm-field') && !(pageState.activeEditor && pageState.activeEditor.field === at));
    if (!was || !nowhere || !was.el.isConnected || !(was.el.isContentEditable || was.el.tagName === 'TEXTAREA')) return;
    left = null;
    was.el.focus({ preventScroll: true });
    if (was.snap && was.snap.anchor !== null) restoreSelection(was.el, was.snap.anchor, was.snap.focus);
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

  // A press on the padding of a text gives it the focus and can leave the caret in what
  // stands around it (the left edge of a footnote): keys then went nowhere.
  document.addEventListener('mouseup', () => {
    const el = activeFlightSurface();
    const sel = window.getSelection();
    if (el && sel && sel.isCollapsed && sel.anchorNode && !el.contains(sel.anchorNode)) placeCaretAtSurfaceStart(el);
  }, true);

  // ── keys typed ahead of the field a press opens ─────────────────────────
  // From the press until `open()` is done, text, Enter and Backspace are kept
  // in order; then they are typed into the field it opened. With no field
  // open they go with the notice. A press elsewhere, or a field outside the
  // text that took the focus, ends it: `still()` is false, nothing opens.
  // Except a press on something else in the page with keys kept: those are written
  // first, where they were typed; then what was pressed has its turn, a text too.
  let hold = null;         // the keys, in order; { text } is a composition's or a paste's
  let holdFrom = null;     // the event whose press it is
  let holdAt = null;       // what was pressed for it
  let holdRun = null;      // its typeAhead()
  let turn = null;         // the keys of a text that takes its turn: a field it opens gets these
  const opening = new Set(); // every hold whose open() is not done
  const pressedOf = (el) => (el && el.closest ? el.closest('.ed-fm-field, .ed-cap-slot, .ed-math, pre') || el : null);
  const FIELDS = 'input, textarea, select, [role="dialog"]';
  // A field that is not what a hold opens: the find bar, a dialog.
  const otherField = (el) => !!(el && el.closest) && !!el.closest(FIELDS) && !contentEl.contains(el) && !el.closest('.ed-mathpop, .ed-imgtb');
  function leave(e, keepTyped) {
    if (e === holdFrom) return;
    if (hold && holdAt && pressedOf(e.target) === holdAt) return; // pressed again while it opens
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
    const inPage = contentEl.contains(el) && !el.closest(FIELDS);
    const waits = inPage && el.isContentEditable && hold && hold.length && pressedOf(el) !== holdAt ? textPressed(e) : null;
    leave(e, inPage);
    if (!waits) return;
    e.preventDefault(); // the focus stays where the first field is opened from
    typeAhead(async (still) => { if (still()) await takeTurn(waits); });
  }, true);
  // A text pressed while keys wait for another field: which one, and where in it.
  function textPressed(e) {
    const el = e.target.closest(TEXTS);
    const blockEl = el && el.closest('.ed-block');
    if (!blockEl) return null;
    const at = document.caretPositionFromPoint ? document.caretPositionFromPoint(e.clientX, e.clientY) : null;
    const r = !at && document.caretRangeFromPoint ? document.caretRangeFromPoint(e.clientX, e.clientY) : null;
    const node = at ? at.offsetNode : r && r.startContainer;
    return { el, blockEl, seen: renderState.blocksCommits ? null : captureBlockIdentity(blockEl), nth: textsOf(blockEl).indexOf(el),
      offset: node && el.contains(node) ? offsetInSurface(el, node, at ? at.offset : r.startOffset) : 0 };
  }
  const textsOf = (blockEl) => Array.from(blockEl.querySelectorAll(TEXTS));
  async function takeTurn(w) {
    await settleCommits();
    const blockEl = refindBlock(w.blockEl, w.seen, false);
    const el = w.el.isConnected ? w.el : blockEl && textsOf(blockEl)[w.nth];
    if (!el) return;
    turn = hold;
    try {
      el.focus({ preventScroll: true });
      restoreSelection(el, w.offset, w.offset);
      if (turn !== hold) await turnRun;
    } finally { turn = null; }
  }
  window.addEventListener('focusin', (e) => {
    if (otherField(e.target)) leave(e);
  }, true);
  window.addEventListener('keydown', (e) => {
    if (!hold || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.keyCode === 229) return;
    if (otherField(e.target)) return;
    if (Array.from(e.key).length !== 1 && e.key !== 'Enter' && e.key !== 'Backspace') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    hold.push(e.key);
  }, true);
  // A composition cannot be stopped at its keys: what it put into the text that
  // still has the focus comes out again and waits its turn, as a paste does.
  window.addEventListener('compositionend', (e) => {
    if (!hold || !e.data || otherField(e.target)) return;
    e.stopImmediatePropagation();
    if (e.target.isContentEditable) takeBackComposedText(e.data);
    hold.push({ text: e.data });
  }, true);
  window.addEventListener('beforeinput', (e) => {
    if (hold && e.inputType === 'insertFromComposition' && !otherField(e.target)) e.preventDefault();
  }, true);
  window.addEventListener('paste', (e) => {
    const text = hold && !otherField(e.target) && e.clipboardData ? e.clipboardData.getData('text/plain') : '';
    if (!text) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    hold.push({ text: text.replace(/\r\n?/g, '\n') });
  }, true);
  function typeKey(field, key) {
    if (key.text) { document.execCommand('insertText', false, key.text); return; }
    if (key.length > 1) {
      const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      field.dispatchEvent(ev);
      if (ev.defaultPrevented) return;
    }
    if (key === 'Backspace') document.execCommand('delete');
    else document.execCommand('insertText', false, key === 'Enter' ? '\n' : key);
  }
  let turnRun = null;
  // `again` (刪除, 建立副本, a move): each press is one of its own, on the same button too.
  function typeAhead(open, again) {
    if (turn) { const keys = turn; turn = null; return (turnRun = open(() => opening.has(keys))); }
    const e = window.event;
    const pressed = hold && holdFrom && e && e !== holdFrom && /^(?:mousedown|click)$/.test(e.type);
    if (pressed && !again && e.type === holdFrom.type && pressedOf(e.target) === holdAt) return holdRun; // pressed twice
    // Another press, and keys wait for the one before: that one first.
    const before = pressed && hold.length ? holdRun : null;
    const run = openThenType(before ? async (still) => { await before; return still() ? open(still) : null; } : open);
    holdRun = run.catch(() => {});
    return run;
  }
  async function openThenType(open) {
    const mine = hold = [];
    opening.add(mine);
    holdFrom = window.event || null;
    holdAt = holdFrom && /^(?:mousedown|click|focusin)$/.test(holdFrom.type) ? pressedOf(holdFrom.target) : null;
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
      await typeHeld(mine, !opening.delete(mine));
    }
  }
  // A key that starts a write (Enter in a text): the keys after it, and those typed
  // meanwhile, go where its caret is put. Keys are kept only while it waits: Enter is
  // sent as a key event, and would be kept again, for ever.
  async function typeHeld(mine, left) {
    let lost = false;
    while (mine.length && !left) {
      const field = document.activeElement;
      const key = mine.shift();
      if (hold === mine) hold = null;
      if (field && (field.isContentEditable || /^(?:TEXTAREA|INPUT)$/.test(field.tagName))) typeKey(field, key);
      else lost = true;
      if (mine.length && !commitsSettled()) {
        if (!hold) hold = mine;
        await settleCommits();
        ensureBurst(editSurfaceOf(document.activeElement));
      }
    }
    if (hold === mine) hold = null;
    if (lost) showNotice(FLIGHT_DROPPED_MESSAGE);
  }

  return {
    liveForPress, caretTake, caretDrawn, caretSettle, typeAhead, caretBack,
  };
}

return { create };
});
