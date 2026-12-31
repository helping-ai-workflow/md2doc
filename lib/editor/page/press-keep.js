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
//   typeAhead(): what is typed before the pressed field is open goes into it;
//   a press whose write was refused gives the caret back to the text it left.
//
// Document: blocks.
// Render state: blocksCommits, reconcileEpoch.
// Flight state: add, drop, fallBackTo, fallback, held, holds, mapped, nested, opened, opening, opens, place, takePress, typedAfter, waitAt, waited.
// State read: currentBurst, activeEditor, switching, blockSelection.
// State written: nothing.
// Gives: liveForPress, caretTake, caretDrawn, caretSettle, typeAhead, structureGesture, openOn, caretBack, blocksPicked, pickedSince.
function create(page) {
  const {
    pageState, renderState, docState, flightState, switchAwayFrom, settledGestureBlock, captureBlockIdentity, refindBlock, ownsOpenSession,
    showError, DROPPED_GESTURE_MESSAGE, showUnexpectedFailure, trackStructuralKey, pressOnBlock, blockElByPress, blockElSaved, blockKeysKeydown,
    activeFlightSurface, captureCaretForSave, restoreCaretForSave, surfaceUnits, waveEditorIsModal,
    blockElAtLine, placeCaretAtUnit, caretUnitAfterRender, captureModeOn, contentEl, ED_LIGHTBOX_TARGETS, commitsSettled,
    flightSurfaceOf, flightTagOf, holdFlightEntry, holdOpeningKey, holdPaste, otherField, replayTarget, flushFlightBuffer, takeBackComposedText, placeCaretAtSurfaceStart, selectionSnapshotIn, restoreSelection, offsetInSurface,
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
      blockEl = refindBlock(blockEl, seen, own) || (seen && seen.reconcileEpoch === renderState.reconcileEpoch ? blockElSaved(seen) : null);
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
    // Words are held and have a place to go to, which is not where the caret was before.
    const goesTo = flightState.fallback && flightState.fallback.surface;
    if (!surface && goesTo && goesTo.isConnected && flightState.held.some((en) => !en.opens)) return;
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
  let lost = null; // { el, snap }: what lost the focus last, and its selection
  const TEXTS = '.ed-wys-armed, .ed-wys-cell, .ed-fm-field, .ed-fm-new [contenteditable], .ed-cap-text, pre[data-ed-code-edit], textarea';
  window.addEventListener('focusout', (e) => {
    const el = e.target && e.target.closest && contentEl.contains(e.target) ? e.target.closest(TEXTS) : null;
    if (!el || (el.matches('.ed-fm-field') && !pageState.activeEditor)) return;
    lost = { el, snap: selectionSnapshotIn(el) };
  }, true);
  window.addEventListener('focusin', (e) => {
    if (!e.target.matches || !e.target.matches('.ed-fm-field')) lost = null;
  }, true);
  function caretBack() {
    const was = lost;
    const at = document.activeElement;
    const nowhere = !at || at === document.body ||
      (at.matches('.ed-fm-field') && !(pageState.activeEditor && pageState.activeEditor.field === at));
    if (!was || !nowhere || !was.el.isConnected || !(was.el.isContentEditable || was.el.tagName === 'TEXTAREA')) return;
    lost = null;
    flightState.place(() => was.el.focus({ preventScroll: true })); // a field opens ahead of the keys that wait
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

  // ── what is typed before a press has done its work ──────────────────────
  // A press that opens a field, or deletes, copies, converts or moves a block, has an entry
  // among what is held for a write (flightState.opens()): what is typed from the press on is
  // behind it, in order, and is replayed (flight.js) once open() is done, where that left the
  // caret. So one press takes its turn after the keys of the one before it. With no field
  // open the keys go on in the text that was left. A press elsewhere with nothing typed yet
  // ends a field's: `still()` is false, nothing opens.
  // What a press among the held ones is, beside its place in that list: { run, again, key, from, at },
  // `at` what was pressed. The latest press is the last of them in the list, never a note of its own.
  const presses = new WeakMap();
  function latest() {
    const entry = flightState.held.filter((en) => presses.has(en)).pop();
    return entry ? Object.assign({ entry }, presses.get(entry)) : null;
  }
  let outside = null;        // a field outside the page (the find bar) that took the focus meanwhile
  const REACH_POLL_MS = 25;
  const DONE_POLL_MS = 4;
  const pressedOf = (el) => (el && el.closest ? el.closest('.ed-fm-field, .ed-cap-slot, .ed-math, pre') || el : null);
  const byPointer = (e) => !!e && /^(?:mousedown|click|focusin)$/.test(e.type);
  const typedLast = () => { const n = flightState.held.length; return n > 0 && !flightState.held[n - 1].opens; };
  // `again === 'field'`: a save made in a field, which stays open. 'key': an Enter, a Backspace or
  // a paste: what is pressed next with nothing typed yet opens as it does behind any write.
  // `again` (刪除, 建立副本, a move, the toolbar): each press is one of its own, on the same button too.
  function typeAhead(open, again) {
    const e = window.event || null;
    const last = latest();
    const own = flightState.nested; // made by a replayed key: what is behind waits for it anyway
    if (!own && !again && last && last.entry.waits && !last.again && byPointer(e) && last.from && last.from !== e &&
        last.from.type === e.type && last.at === pressedOf(e.target) && !flightState.typedAfter(last.entry)) return last.run; // pressed twice
    // Behind what was typed before it, behind an action on a block, and such an action behind any write.
    const later = !own && (typedLast() || (again && !commitsSettled()) || (flightState.opening && (again || (last.again && !last.key))));
    if (!own && flightState.takePress() && !(byPointer(e) && flightSurfaceOf(e.target))) {
      flightState.add({ kind: 'focus', pos: flightTagOf(selectionSnapshotIn(activeFlightSurface())) });
    }
    const entry = flightState.opens(!again || again === 'field');
    const mine = { run: null, again: !!again, key: again === 'key', from: e, at: byPointer(e) ? pressedOf(e.target) : null };
    presses.set(entry, mine);
    const run = work(entry, open, later);
    mine.run = run.catch(() => {});
    return run;
  }
  // An action on a block (client.js's structureGesture()). `blockEl`: the one it names, as it
  // was at the press: the action may wait for the keys before it.
  function structureGesture(run, blockEl) {
    return trackStructuralKey(typeAhead(onBlock(run, blockEl), true)).catch(showUnexpectedFailure);
  }
  // What opens on a block: the same, found again when its turn comes.
  function openOn(blockEl, run) { return typeAhead(onBlock(run, blockEl)); }
  function onBlock(run, blockEl) {
    const press = blockEl ? pressOnBlock(blockEl) : null;
    return () => {
      const live = !blockEl || blockEl.isConnected ? blockEl : blockElByPress(press);
      if (blockEl && !live) { showError(DROPPED_GESTURE_MESSAGE, null, null); return undefined; } // never on another one
      return run(live);
    };
  }
  async function work(entry, open, later) {
    const left = flightTagOf(selectionSnapshotIn(activeFlightSurface()));
    if (left) flightState.waitAt(left);
    try {
      if (later) await reached(entry);
      if (later && entry.field && !flightState.held.includes(entry)) return undefined; // pressed elsewhere meanwhile
      // An action is for the text it was pressed in, wherever a later press took the focus.
      if (later && !entry.field && !activeFlightSurface()) {
        // The keys before it may have moved on (an arrow): the text that press took it from.
        const was = lost && lost.snap && lost.el.isConnected && flightSurfaceOf(lost.el) === lost.el ? lost : null;
        if (was) {
          was.el.focus({ preventScroll: true });
          restoreSelection(was.el, was.snap.anchor, was.snap.focus);
        } else if (left && left.surface && left.surface.isConnected) {
          left.surface.focus({ preventScroll: true });
          restoreSelection(left.surface, flightState.mapped(left, left.anchor), flightState.mapped(left, left.focus));
        }
      }
      return await open(() => flightState.held.includes(entry), later);
    } finally {
      // The replay starts where this left the caret, whatever takes the focus until it can. Not
      // where a press comes next: what that opens has the focus.
      const next = flightState.held[flightState.held.indexOf(entry) + 1];
      const there = flightState.typedAfter(entry) && !next.opens && !commitsSettled() ? replayTarget() : null;
      const at = there && selectionSnapshotIn(there);
      if (there) {
        while (!commitsSettled()) await new Promise((r) => setTimeout(r, DONE_POLL_MS));
        if (there !== document.activeElement && there.isConnected && (there.isContentEditable || there.value !== undefined)) {
          flightState.place(() => there.focus({ preventScroll: true }));
          if (there.isContentEditable) restoreSelection(there, at.anchor, at.focus);
        }
      }
      if (left) flightState.waited(left);
      if (flightState.typedAfter(entry)) {
        caretBack();
        if (!replayTarget()) flightState.fallBackTo(left);
      }
      const now = flightTagOf(selectionSnapshotIn(activeFlightSurface()));
      if (now && !commitsSettled()) flightState.fallBackTo(now); // for what is typed before the replay can start
      flightState.opened(entry, now);
      flushFlightBuffer();
      if (outside) backOutside(outside).catch(() => {});
    }
  }
  // Until everything before `entry` is typed and written.
  async function reached(entry) {
    const there = () => !flightState.held.includes(entry) || (flightState.held[0] === entry && commitsSettled());
    while (!there()) {
      if (commitsSettled()) flushFlightBuffer();
      if (!there()) await new Promise((r) => setTimeout(r, REACH_POLL_MS));
    }
  }
  async function backOutside(el) {
    outside = null;
    while (flightState.held.length || !commitsSettled()) await new Promise((r) => setTimeout(r, REACH_POLL_MS));
    if (el.isConnected && el.getClientRects().length) el.focus({ preventScroll: true });
  }
  // Something else was pressed before the field opened, and nothing was typed for it.
  function leave(e) {
    const last = latest();
    if (!last || last.again || !last.entry.waits || last.from === e || flightState.typedAfter(last.entry)) return;
    if (last.at && pressedOf(e.target) === last.at) return; // pressed again while it opens
    if (e.target.closest && e.target.closest('[data-ed-tb]')) return; // the toolbar acts on what opens
    flightState.drop(last.entry);
  }
  let onNothing = false; // that press: its click would close the field too
  window.addEventListener('click', (e) => {
    if (onNothing) e.stopImmediatePropagation();
    onNothing = false;
  }, true);
  window.addEventListener('mousedown', (e) => {
    onNothing = false;
    leave(e);
    const el = e.target;
    // An editor whose words are on their way to the file is on the screen a while yet: what is typed
    // in it now is in nobody's hands. The click opens the block again.
    const box = pageState.switching && pageState.activeEditor && el.closest('pre[data-ed-code-edit], textarea.ed-raw, .ed-mathblock-edit');
    if (box && pageState.activeEditor.blockEl.contains(box)) { e.preventDefault(); return; }
    // A press on nothing: the browser would give the focus to a text near it (a cell beside the
    // margin), and the field the held words are for would close without them.
    if (flightState.opening && flightState.held.some((en) => !en.opens) && !el.closest('button, a, input, textarea, select, [contenteditable]')) {
      e.preventDefault();
      onNothing = !el.closest('.ed-block');
    }
    if (!flightState.opening || !(typedLast() || flightState.held.length > 1) || !contentEl.contains(el) || !el.isContentEditable) return;
    const last = latest();
    const again = !!last && last.at === pressedOf(el) && !flightState.typedAfter(last.entry); // nothing typed since
    if (again && last.entry.opens) return; // it opens already
    // A text pressed while keys or a second action wait: it has its turn after them, and the focus stays till then.
    const text = el.closest(TEXTS);
    if (!text || !text.closest('.ed-block')) return;
    const reach = reaches(e, last);
    if (e.shiftKey && !reach) return; // to another text: a selection of blocks
    const at = offsetAt(text, e);
    e.preventDefault();
    flightState.takePress();
    const [from, to] = reach && again ? [last.entry.pos.anchor, at] : e.shiftKey ? [null, at] : unitAt(text, at, e.detail);
    let entry = again ? last.entry : null;
    if (entry) Object.assign(entry.pos, { anchor: from, focus: to });
    else {
      entry = flightState.add({ kind: 'focus', turn: true, field: text.matches('.ed-fm-field'), pos: flightTagOf({ surface: text, anchor: from, focus: to }) });
      presses.set(entry, { from: e, at: pressedOf(el) });
    }
    drag = { entry, text, from, to };
  }, true);
  // The selection such a press makes: drawn with the button down, by words, by lines. Its text is
  // asked again at the end: the render may have come meanwhile and the press had its turn.
  let drag = null;
  // Blocks are selected while something waits: an entry of its own behind it. What was pressed
  // before works on what was selected then, and leaves this selection alone (pickedSince()).
  function blocksPicked() {
    if (!flightState.holds) return;
    if (drag && flightState.held.includes(drag.entry)) flightState.drop(drag.entry); // the press it began with
    drag = null;
    flightState.takePress();
    if (!flightState.held.length || !flightState.held[flightState.held.length - 1].blocks) flightState.add({ opens: true, blocks: true });
  }
  function pickedSince() { return flightState.held.some((en) => en.blocks); }
  // With Shift, in the text pressed before it, which has not had its turn: the selection grows there.
  function reaches(e, last) { return e.shiftKey && !!last && !!last.entry.turn && last.at === pressedOf(e.target); }
  window.addEventListener('pointerdown', (e) => { if (reaches(e, latest())) e.stopPropagation(); }, true); // no selection of blocks
  function offsetAt(text, e) {
    const at = document.caretPositionFromPoint ? document.caretPositionFromPoint(e.clientX, e.clientY) : null;
    const r = !at && document.caretRangeFromPoint ? document.caretRangeFromPoint(e.clientX, e.clientY) : null;
    const node = at ? at.offsetNode : r && r.startContainer;
    return node && text.contains(node) ? offsetInSurface(text, node, at ? at.offset : r.startOffset) : 0;
  }
  function unitAt(text, at, times) {
    if (times < 2) return [at, at];
    const said = text.textContent;
    if (times > 2) return [0, said.length];
    const words = typeof Intl.Segmenter === 'function' ? Array.from(new Intl.Segmenter(undefined, { granularity: 'word' }).segment(said)) : [];
    const word = words.find((w) => w.index <= at && at < w.index + w.segment.length) || words[words.length - 1];
    return word ? [word.index, word.index + word.segment.length] : [at, at];
  }
  window.addEventListener('mousemove', (e) => {
    if (!drag || drag.from === null) return;
    const { entry } = drag;
    const text = flightState.held.includes(entry) ? drag.text : entry.pos.surface;
    if (!text || !text.isConnected || !text.contains(e.target)) return;
    const at = offsetAt(text, e);
    const [from, to] = at < drag.from ? [drag.to, at] : [drag.from, Math.max(at, drag.to)];
    if (flightState.held.includes(entry)) Object.assign(entry.pos, { anchor: from, focus: to });
    else restoreSelection(text, flightState.mapped(entry.pos, from), flightState.mapped(entry.pos, to));
  }, true);
  window.addEventListener('mouseup', () => { drag = null; }, true);
  window.addEventListener('focusin', (e) => {
    if (!otherField(e.target) || !flightState.opening) return;
    if (typedLast()) outside = e.target; else leave(e);
  }, true);
  window.addEventListener('keydown', (e) => {
    // A key for a block too, before the field that has the focus takes it for its own.
    if (flightState.opening && (holdOpeningKey(e) || blockKeysKeydown(e))) e.stopImmediatePropagation();
  }, true);
  // A composition or a paste where no text has the focus (flight.js has those in a text).
  const elsewhere = (e) => flightState.opening && !flightSurfaceOf(e.target) && !otherField(e.target);
  window.addEventListener('compositionend', (e) => {
    if (!elsewhere(e) || !e.data) return;
    e.stopImmediatePropagation();
    if (e.target.isContentEditable) takeBackComposedText(e.data);
    holdFlightEntry(e.target, { kind: 'text', data: e.data });
  }, true);
  window.addEventListener('beforeinput', (e) => {
    if (elsewhere(e) && e.inputType === 'insertFromComposition') e.preventDefault();
  }, true);
  window.addEventListener('paste', (e) => {
    if (elsewhere(e) && holdPaste(e)) e.stopImmediatePropagation();
  }, true);

  return {
    liveForPress, caretTake, caretDrawn, caretSettle, typeAhead, structureGesture, openOn, caretBack, blocksPicked, pickedSince,
  };
}

return { create };
});
