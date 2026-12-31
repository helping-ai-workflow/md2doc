'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageFlight` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageFlight = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// ── v3.13.1 T1: the commit-in-flight input guard ──────────────────────
// A commit awaits /api/render and then rebuilds the surfaces it covers from
// `lines`. Anything typed into a surface while that request is out lands in
// DOM the render is about to throw away. Measured before this (audit
// 2026-10-10): Enter then an immediate `type('new')` in a tight list lost
// every character in Chromium and wrote an extra empty `-` item; with the
// render held 800 ms, 100% loss in both engines.
//
// While a flight is active (flightActive(): a commit in flight, or held
// entries still waiting to replay), what is typed into an armed surface is held in
// flightState (lib/editor/flight-state.js) instead of reaching the DOM — text, paste, and the keys
// that edit or move: Enter, Tab, Backspace/Delete (and their word/line
// chords), arrows, Home/End. Escape drops everything held (R12: Escape
// means "throw away what I have not committed", in flight or not). Once
// the render has landed and its caller has placed focus, the entries are
// replayed in order, each through the path the live input would have taken
// (ruling R13): text through the browser's own insertText (which replaces a
// selection and rebalances whitespace; insertTextAtCaret() is the fallback),
// paste through routePaste(), keys as a keydown through the
// document handler — so ↑/↓ can still cross blocks and a table cell still
// owns its keys — and, when no handler claims the key, its native default
// (execCommand deletion, Selection.modify movement).
//
// WHERE an entry replays (fix rounds 1-3):
//  * A "continuation" entry (pos === null) replays at the selection the
//    replay has reached — wherever focus is once the caller placed it, or
//    wherever an earlier replayed key moved it (a held ArrowDown that walks
//    to the next block takes the keys typed after it there). A held key
//    never moves the DOM selection; a pointer press does, so the press
//    first PINS the run of continuation entries that opened the flight to
//    the selection it is about to move away from (pinFirstFlightRun(); a
//    failed render pins it too, since then no caller places focus). Every
//    other run already starts at a positioned entry. Measured before round
//    3: click B@5, `xy`, click Omega, `Z` replayed `xy` at B's start.
//  * A "positioned" entry is the first one held after a pointer press into
//    a surface during the flight: it carries a tag (surface, block id,
//    table cell index) and the full selection (anchor and focus offsets),
//    restored before it replays. Its offsets are the ones the user saw,
//    in the surface's text at hold time, and the tag records how many
//    replayed edits that surface had logged by then (`logAt`). Just before
//    it replays, the offsets are mapped through the edits logged in that
//    surface AFTER that point — the ones the user's text did not hold yet
//    — as measured (flightState.logEdit() / mapped(); v3.14.0 T7, D10,
//    fix round 1). When a render replaces the surface, the offsets are
//    mapped through the old surface's later edits right there and the tag
//    starts over against the new one's log. The tag is re-pointed when a render
//    replaces its surface: by the committed run's own line map for an item
//    of a list run the commit rewrote (an item the split pushed down a
//    line, the provisional item), otherwise by its block's start line,
//    shifted by the commit's line delta when it lay below the edited range.
//    Measured before round 2: Enter, `ab`, click `charlie`, `Z` saved
//    `- abZ` with charlie untouched.
//  * A pointer press during the flight with nothing typed after it becomes
//    a { kind: 'focus' } entry, so the click is not lost to the commit's
//    own focusBlockAtLine().
//
// A press that has something to do before the keys after it have a place (a field that
// opens, a block that is moved) is an entry too, `opens`: typeAhead() in press-keep.js makes
// it. The replay stops there until its work is done. While there is one, what is typed is
// kept wherever the focus is (flightSurfaceOfEvent()), and is replayed into whatever has the focus
// then: a text, a 文件資訊 field, a caption, a formula's box.
//
// A failed render keeps the buffer too: rerenderAll() leaves `.content`
// untouched on failure, every surface is still connected, and the replay
// lands where it was typed.
//
// Document: blocks, lines.
// Render state: reconcileOwed.
// Flight state: active, add, addLineMap, begins, commits, holds, opening, place, drawnOver, dropAll, dropForStaleScreen, dropRun, dropTyping, ends,
// fallBackTo, fallback, forField, held, hold, logEdit, logLength, mapped, nested, pinFirst, placeOnSelection, press, putBack, replay, unpinFirst,
// repoint, rested, skip, take, takePress.
// State read: blockSelection, shortcutRawBoxFlight, switching.
// State written: nothing.
// Gives: flightActive, beginCommitFlight, endCommitFlight, scheduleFlightFlush, flightSurfaceOf,
// activeFlightSurface, flightTagOf, addFlightLineMap, joinedLineMap, piecesLineMap, flightLineMapOf, provisionalLineOf,
// pinFirstFlightRun,
// holdFlightEntry, holdFlightSave, reanchorFlightBuffer, caretMoveForKey, takeBackComposedText,
// drainHeldKeysIntoRawBox, holdFlightKeydown, wireFlightInput, flightSurfaceOfEvent, FLIGHT_IS_MAC, otherField, replayTarget,
// holdOpeningKey, flushFlightBuffer.
function create(page) {
  const {
    pageState, renderState, docState, flightState, selectionSnapshotIn, restoreSelection, insertTextAtCaret, blockContentEl,
    ensureBurst, snapBurstIfActive, cellRangeBurst, routeHeldPaste, boldInBoldSurface, caretSettle, noteStaleScreenDrop, applySelectionClasses,
    commitThenSave, showUnexpectedFailure, showNotice, FLIGHT_DROPPED_MESSAGE, banners, autoSize, contentEl, selectionFocusBlockEl,
  } = page;

  const STALE_TAG = 'stale';
  const flightActive = () => flightState.active;
  function beginCommitFlight() { flightState.begins(); }

  // Not a synchronous decrement. The caller's continuation after
  // `await safeRerenderAll(...)` — focusBlockAtLine(), an arrow walk's
  // landing — is a microtask, so it runs before this timer and focus is
  // placed before the replay. Keys that arrive between the render landing
  // and the timer are still held, behind the earlier ones.
  function endCommitFlight() {
    setTimeout(() => {
      if (flightState.ends()) { landedAt = performance.now(); caretSettle(); flushFlightBuffer(); landedAt = performance.now(); }
    }, 0);
  }

  // ── what is typed goes on where it was typed ──
  // Just after a redraw, a character goes behind the one typed before it, also when something put the
  // caret back at the start of that text in between: 「內」 and then 「文」 was saved as 「文內」 now and
  // then in Playwright's WebKit, in the paragraph an Enter had opened while the numbers were written
  // (what moved the caret was not found). Only then, and only with nobody having moved it: no key but
  // the typed ones, no press, the text as the last character left it.
  const LANDED_MS = 2000;
  let landedAt = -Infinity;
  let typedAt = null; // { surface, text, offset }: behind the character typed last
  function noteTyped(e) {
    const surface = e.inputType === 'insertText' && !e.isComposing ? flightSurfaceOf(e.target) && activeFlightSurface() : null;
    const at = surface ? selectionSnapshotIn(surface) : null;
    typedAt = at && at.anchor && at.anchor === at.focus ? { surface, text: surface.textContent, offset: at.anchor } : null;
  }
  // The place the next character belongs at when the caret is no longer there, or null.
  function strayedFrom(surface) {
    if (!typedAt || typedAt.surface !== surface || performance.now() - landedAt > LANDED_MS || surface.textContent !== typedAt.text) return null;
    const at = selectionSnapshotIn(surface);
    return at.anchor === 0 && at.focus === 0 ? typedAt.offset : null;
  }
  function wireTypedPlace() {
    document.addEventListener('input', noteTyped, true);
    document.addEventListener('pointerdown', () => { typedAt = null; }, true);
    document.addEventListener('compositionstart', () => { typedAt = null; }, true);
    document.addEventListener('keydown', (e) => {
      if (/^(?:Shift|CapsLock|AltGraph|Unidentified|Process|Dead)$/.test(e.key)) return;
      if (Array.from(e.key).length > 1 || ((e.ctrlKey || e.metaKey) && !e.getModifierState('AltGraph'))) typedAt = null;
    }, true);
  }

  // A replay that had to wait for a focus change resumes from here (the
  // focusin handlers call it once their burst is open).
  function scheduleFlightFlush() {
    if (flightState.held.length && !flightState.commits) setTimeout(flushFlightBuffer, 0);
  }

  function flightSurfaceOf(node) {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    return el && el.closest ? el.closest('.ed-wys-armed, .ed-wys-cell') : null;
  }
  function activeFlightSurface() {
    return flightSurfaceOf(document.activeElement);
  }

  // A field that is no part of the text, and no press opens: the find bar, a dialog.
  const FIELDS = 'input, textarea, select, [role="dialog"]';
  function otherField(el) {
    return !!(el && el.closest) && !!el.closest(FIELDS) && !contentEl.contains(el) && !el.closest('.ed-mathpop, .ed-imgtb');
  }
  // What the replay types in: the text with the focus, or a field a press opened.
  function replayTarget() {
    const el = document.activeElement;
    return activeFlightSurface() || (el && el !== document.body && !otherField(el) &&
      (el.isContentEditable || /^(?:TEXTAREA|INPUT)$/.test(el.nodeName)) ? el : null);
  }

  function flightTagOf(snap) {
    if (!snap || !snap.surface) return null;
    const blockEl = snap.surface.closest('.ed-block');
    const isCell = snap.surface.classList.contains('ed-wys-cell');
    const fmLine = snap.surface.getAttribute('data-fm-line');
    return {
      surface: snap.surface,
      blockId: blockEl ? blockEl.getAttribute('data-block-id') : null,
      cellIndex: isCell && blockEl
        ? Array.prototype.indexOf.call(blockEl.querySelectorAll('.ed-wys-cell'), snap.surface) : null,
      fmLine,
      anchor: snap.anchor, focus: snap.focus,
      logAt: flightState.logLength(snap.surface),
    };
  }

  // v3.15.0 T10 (D22, R28): a commit's own line map, added to one still
  // waiting for its render instead of replacing it. The only waiting map is
  // retryPendingStructure()'s, while the `other` burst it resolves commits
  // (resolveBurst()'s list branch, commitLinesAtTransient()). Called once
  // `lines` holds this commit: the waiting map's entries are kept only while
  // the line count is the one they were taken at (`atLength`), and this
  // commit's entries win for a block both name. Any other map is replaced, as
  // before.
  function addFlightLineMap(map) { flightState.addLineMap(map, docState.lines.length); }
  // The map of a block (`gone`, or null) that was joined into the one at `line`, its text
  // `seam` characters into it: a press in it goes there.
  function joinedLineMap(ids, gone, line, seam) {
    if (!gone || !line) return { ids, provisional: null };
    return { ids: Object.assign({ [gone.id]: line }, ids), provisional: null, seams: { [gone.id]: seam } };
  }
  // The committed run's lines after the commit: the serializer's own
  // line -> block map (`lineMeta`, one entry per emitted line), keyed by the
  // block ids the run had before it. The provisional item has no id.
  // Several of them (a paste of several paragraphs): `els`, the run's blocks,
  // says which one has the caret.
  function flightLineMapOf(lineMeta, startLine, els) {
    const map = { ids: {}, provisional: null };
    const k0 = provisionalLineOf(lineMeta, els, (el) => el.contains(document.activeElement));
    if (k0 !== -1) map.provisional = startLine + k0;
    (lineMeta || []).forEach((m, k) => {
      if (m.blank) return;
      if (m.blockId === null || m.blockId === undefined) {
        if (map.provisional === null) map.provisional = startLine + k;
      } else if (!(m.blockId in map.ids)) {
        map.ids[m.blockId] = startLine + k;
      }
    });
    return map;
  }

  // A run written as pieces with a blank line between them: `metas`, each one's lineMeta.
  function piecesLineMap(pieces, metas, startLine) {
    const map = { ids: {}, provisional: null };
    let at = startLine;
    pieces.forEach((md, i) => {
      Object.assign(map.ids, flightLineMapOf(metas[i], at).ids);
      at += md.split('\n').length + 1;
    });
    return map;
  }

  // The line of `lineMeta` where the item with no id that `is` names starts, or
  // -1: such an item writes one marker line, in the order of `els`.
  function provisionalLineOf(lineMeta, els, is) {
    const at = (els || []).filter((el) => el.getAttribute('data-block-id') === null && el.getAttribute('data-block-type') === 'li').findIndex(is);
    let n = 0;
    return at === -1 ? -1 : lineMeta.findIndex((m) => m.blockId === null && !m.blank && !!m.marker && n++ === at);
  }

  // v3.14.0 T7 (D10): what each replayed entry did to its surface, measured
  // rather than predicted: surface -> [{ at, delta }] in replay order, cleared
  // when the buffer empties. A positioned entry's offsets were taken in the
  // DOM the user clicked, which none of the held edits had reached yet; each
  // logged edit moves an offset at or past its `at` by its `delta`, never
  // back over `at`. Predicting the shift at hold time counted only
  // held TEXT: measured before, a Backspace,
  // a paste or a replaced word ahead of a second click in the same paragraph
  // put that click's keys one character, two, or eight away from it, and two
  // clicks at one spot replayed their keys in reverse order.
  function surfaceTextLength(surface) {
    const r = document.createRange();
    r.selectNodeContents(surface);
    return r.toString().length;
  }
  // Ctrl/Cmd+B / I / U (no Alt, no Shift): the native formatting command.
  function formatCommandForKey(e) {
    const mod = FLIGHT_IS_MAC ? (e.metaKey && !e.ctrlKey) : (e.ctrlKey && !e.metaKey);
    if (!mod || e.altKey || e.shiftKey || typeof e.key !== 'string') return null;
    const k = e.key.toLowerCase();
    return k === 'b' ? 'bold' : k === 'i' ? 'italic' : k === 'u' ? 'underline' : null;
  }

  // Pins the run of continuation entries that opened this flight (if it is
  // still unpinned) to `snap`, or to its own first entry's hint — where it
  // was typed — when there is no usable selection.
  function pinFirstFlightRun(snap) {
    const first = flightState.held[0];
    if (first && !first.pos) flightState.pinFirst(snap && snap.anchor !== null ? flightTagOf(snap) : null);
  }

  function holdFlightEntry(surface, entry) {
    flightState.hold(entry, () => (flightSurfaceOf(surface) === surface ? flightTagOf(selectionSnapshotIn(surface)) : null));
  }

  // v3.18.4 K26: Ctrl+S or 存檔 while keys are held for a render. The save
  // used to wait for the render only and go out before they replayed: the
  // file had `x` and not the `y` typed during the render, the status read
  // 「未儲存」, and they needed another save (measured on 7520c75, both
  // engines, paragraph, heading, list item and cell). Held behind them
  // instead, and replayed in order (flushFlightBuffer()). With nothing held
  // the press keeps its old way (it waits for the render, then saves); and
  // during a ``` / `> ` shortcut's flight too, whose drains into the new box
  // hold no save. A held save is not typing (Ctrl+Z keeps it, see
  // flightState.dropTyping()) and carries no position.
  function holdFlightSave() {
    if (!flightState.holds || !flightState.held.some((en) => !en.opens) || pageState.shortcutRawBoxFlight) return false;
    flightState.add({ kind: 'save' });
    return true;
  }

  // After a render lands: re-point every tag whose surface it replaced.
  function reanchorFlightBuffer(before, editRange, lineMap) {
    const over = flightState.drawnOver;
    if (over && flightState.takePress()) flightState.add({ kind: 'focus', pos: flightTagOf(over) });
    flightState.fallBackTo(over && !over.surface.isConnected ? flightTagOf(over) : null);
    const pinned = flightState.held[0] && flightState.held[0].kind !== 'focus' ? flightState.held[0].pos : null;
    const typedInIt = !!pinned && !!pinned.surface && !pinned.surface.textContent.trim() && ((pinned.blockId === null && !pinned.fmLine) || (!!over && pinned.surface === over.surface));
    flightState.repoint((pos) => {
      if (pos.surface && pos.surface.isConnected) {
        const own = pos.surface.closest('.ed-block');
        pos.blockId = own ? own.getAttribute('data-block-id') : pos.blockId;
        return;
      }
      let line = null;
      if (lineMap) {
        if (pos.blockId === null) line = lineMap.provisional;
        else if (pos.blockId in lineMap.ids) line = lineMap.ids[pos.blockId];
      }
      // Fix round 3 (R84): a reconciliation redraw's `before` describes the
      // last drawn document, not `lines`, so a block's old line names nothing
      // now. The tag is marked so no later render maps it either; the entry
      // is dropped with the notice rather than replayed on a wrong line.
      if (lineMap && lineMap.staleBlocks) { pos.blockId = STALE_TAG; }
      else if (line === null && pos.blockId !== null) {
        const rec = (before || []).find((b) => b.id === Number(pos.blockId));
        if (rec) {
          line = rec.startLine;
          if (editRange && line > editRange.endLine) line += editRange.delta;
        }
      }
      // Fix round 1 (I1): on a commit render, the render replaced the surface
      // with one built from the source that commit wrote, which holds every
      // edit the replay made in the old one before the commit. So the offsets
      // are mapped through the old surface's later edits now, and the tag
      // starts over against the new surface's log. This holds for a commit
      // render only (final review M2): a rollback render (the
      // PENDING_STRUCTURE_LOST branch) or a global undo() render builds the
      // surface from a source without those edits, and a held click's offset
      // can then be off by their length. Accepted for v3.14.0: neither is
      // reached by a known gesture short of four inside one render. Measured before: click B@5, X, click Omega, Y, click
      // B@10, Z — Z landed one character short, `BravoX parZagraph`.
      if (pos.surface) {
        pos.anchor = flightState.mapped(pos, pos.anchor);
        pos.focus = flightState.mapped(pos, pos.focus);
      }
      const seam = lineMap && lineMap.seams && pos.blockId !== null ? lineMap.seams[pos.blockId] : 0;
      if (seam && pos.anchor !== null) { pos.anchor += seam; pos.focus += seam; }
      pos.surface = null;
      pos.logAt = 0;
      if (line === null) return;
      const nb = docState.blocks.find((b) => b.startLine === line);
      const nEl = nb ? document.querySelector('.ed-block[data-block-id="' + nb.id + '"]') : null;
      if (!nEl) return;
      let surf = pos.cellIndex !== null && pos.cellIndex !== undefined
        ? nEl.querySelectorAll('.ed-wys-cell')[pos.cellIndex] || null
        : pos.fmLine ? nEl.querySelector('.ed-fm-field[data-fm-line="' + pos.fmLine + '"]') : blockContentEl(nEl);
      if (surf && !surf.matches('.ed-wys-armed, .ed-wys-cell, .ed-fm-field')) surf = null;
      pos.surface = surf;
      pos.logAt = flightState.logLength(surf);
      pos.blockId = String(nb.id);
    });
    // An empty line that was drawn over: it has no line of its own to be found by.
    if (typedInIt && !(lineMap && lineMap.staleBlocks)) flightState.unpinFirst();
  }

  // A deletion chord's input type, and a caret chord's movement, per
  // platform (Ctrl on Linux/Windows, Alt and Cmd on a Mac).
  const FLIGHT_IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform);
  function deletionForKey(e) {
    const word = FLIGHT_IS_MAC ? (e.altKey && !e.metaKey && !e.ctrlKey) : (e.ctrlKey && !e.metaKey && !e.altKey);
    const line = FLIGHT_IS_MAC && e.metaKey && !e.altKey && !e.ctrlKey;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    if (e.key === 'Backspace') {
      return plain ? 'deleteContentBackward' : word ? 'deleteWordBackward' : line ? 'deleteSoftLineBackward' : null;
    }
    if (e.key === 'Delete') {
      return plain ? 'deleteContentForward' : word ? 'deleteWordForward' : line ? 'deleteSoftLineForward' : null;
    }
    return null;
  }
  function caretMoveForKey(e) {
    const word = FLIGHT_IS_MAC ? (e.altKey && !e.metaKey && !e.ctrlKey) : (e.ctrlKey && !e.metaKey && !e.altKey);
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    const extend = !!e.shiftKey;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if (!plain && !word) return null;
      return { dir: e.key === 'ArrowLeft' ? 'backward' : 'forward', unit: word ? 'word' : 'character', extend };
    }
    if (!plain) return null;
    if (e.key === 'Home' || e.key === 'End') return { dir: e.key === 'Home' ? 'backward' : 'forward', unit: 'lineboundary', extend };
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') return { dir: e.key === 'ArrowUp' ? 'backward' : 'forward', unit: 'line', extend };
    return null;
  }
  function isHeldTyping(en) {
    return en.kind === 'text' || en.kind === 'paste' || en.kind === 'delete' || en.kind === 'format' ||
      (en.kind === 'key' && !caretMoveForKey(en));
  }
  function flightHoldsKey(e) {
    if ((e.key === 'Enter' || e.key === 'Tab') && !e.ctrlKey && !e.metaKey && !e.altKey) return true;
    return !!(deletionForKey(e) || caretMoveForKey(e));
  }

  // The native default of a deletion, against the restored selection: a
  // selection is deleted whole; a collapsed caret deletes one character, or
  // is first extended by a word / to the line boundary.
  function nativeFlightDeletion(t, target) {
    const back = /Backward$/.test(t);
    const unit = /Word/.test(t) ? 'word' : (/Line/.test(t) ? 'lineboundary' : null);
    if (target.value !== undefined) { // a box of source: its selection is its own
      const lineStart = back && target.value[target.selectionStart - 1] === '\n'; // the line break alone
      if (unit && !lineStart && target.selectionStart === target.selectionEnd) moveInBox(target, { dir: back ? 'backward' : 'forward', unit, extend: true });
      if (!unit || lineStart || target.selectionStart !== target.selectionEnd) document.execCommand(back ? 'delete' : 'forwardDelete');
      return;
    }
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    if (sel.isCollapsed && unit) {
      if (!sel.modify) return;
      sel.modify('extend', back ? 'backward' : 'forward', unit);
      // Nothing to delete in that direction: a collapsed 'delete' would take
      // a character instead.
      if (sel.isCollapsed) return;
    }
    snapBurstIfActive(target, 'replay-pre');
    document.execCommand(sel.isCollapsed && !back ? 'forwardDelete' : 'delete');
    snapBurstIfActive(target, 'replay');
  }

  // A caret movement in a box of source.
  function moveInBox(box, move) {
    const v = box.value;
    const back = move.dir === 'backward';
    const anchor = box.selectionDirection === 'backward' ? box.selectionEnd : box.selectionStart;
    let at = box.selectionDirection === 'backward' ? box.selectionStart : box.selectionEnd;
    if (move.unit === 'character') {
      if (box.selectionStart !== box.selectionEnd && !move.extend) at = back ? box.selectionStart : box.selectionEnd;
      else at += back ? -1 : 1;
    } else if (move.unit === 'word') {
      at = back ? v.slice(0, at).replace(/[^\s]*\s*$/, '').length : v.length - v.slice(at).replace(/^\s*[^\s]*/, '').length;
    } else {
      const start = v.lastIndexOf('\n', at - 1) + 1;
      const end = v.indexOf('\n', at) === -1 ? v.length : v.indexOf('\n', at);
      if (move.unit === 'lineboundary') at = back ? start : end;
      else if (back) at = start === 0 ? 0 : Math.min(v.lastIndexOf('\n', start - 2) + 1 + at - start, start - 1);
      else {
        const next = v.indexOf('\n', end + 1) === -1 ? v.length : v.indexOf('\n', end + 1);
        at = end === v.length ? end : Math.min(end + 1 + at - start, next);
      }
    }
    at = Math.max(0, Math.min(v.length, at));
    const from = move.extend ? anchor : at;
    box.setSelectionRange(Math.min(from, at), Math.max(from, at), at < from ? 'backward' : 'forward');
  }

  // Answers whether the page left it to the browser.
  function pressKey(item, target) {
    return target.dispatchEvent(new KeyboardEvent('keydown', { key: item.key, shiftKey: item.shiftKey,
      ctrlKey: item.ctrlKey, altKey: item.altKey, metaKey: item.metaKey, bubbles: true, cancelable: true }));
  }
  function replayFlightEntry(item, target) {
    const field = flightSurfaceOf(target) !== target; // one a press opened: plain text
    if (item.kind === 'text' && !/[\r\n]/.test(item.data)) {
      // The browser's own insertText, not insertTextAtCaret(): it replaces a
      // selection the same way, and it also rebalances the whitespace around
      // the caret the way live typing does (measured: a held Ctrl+Backspace
      // leaves `ab` + NBSP, and only the native insertion of the next `e`
      // turns that back into `ab e`).
      //
      // v3.15.0 T1 (R17): one character at a time, as it was typed. Held text
      // is coalesced into one entry (holdFlightEntry()), so a single insertText
      // of "/表" or "## T" would reach the input listeners as ONE event and
      // neither the "/" menu nor a Markdown shortcut would ever see the key
      // that triggers it. A character that starts a commit (a shortcut's
      // space) stops the replay right there, like a replayed Enter does: the
      // rest goes back to the front of the buffer as a continuation entry and
      // replays once that render has landed, into the block it built.
      //
      // Its input events note it in the undo history as live typing: what is typed right behind
      // it goes in the same step.
      const chars = Array.from(item.data);
      for (let i = 0; i < chars.length; i++) {
        const back = strayedFrom(target);
        if (back !== null) restoreSelection(target, back, back);
        if (!document.execCommand('insertText', false, chars[i])) {
          insertTextAtCaret(chars[i]);
          snapBurstIfActive(target, 'replay'); // this one raises no input event
        }
        if ((flightState.commits > 0 || pageState.switching) && i < chars.length - 1) {
          flightState.putBack({ kind: 'text', data: chars.slice(i + 1).join('') });
          break;
        }
      }
    } else if (item.kind === 'text') {
      // Text with a line break in it (an IME or autocorrect replacement, never
      // a key) goes in whole, as before.
      snapBurstIfActive(target, 'replay-pre');
      insertTextAtCaret(item.data);
      snapBurstIfActive(target, 'replay');
    } else if (item.kind === 'paste' && field) {
      const text = item.dt.getData('text/plain').replace(/\r\n?/g, '\n');
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }); // code has its own way
      target.dispatchEvent(ev);
      if (text && !ev.defaultPrevented) document.execCommand('insertText', false, text);
    } else if (item.kind === 'paste') {
      routeHeldPaste(target, item);
    } else if (item.kind === 'delete') {
      nativeFlightDeletion(item.inputType, target);
    } else if (item.kind === 'format') {
      // v3.14.0 T7 (D9): the command the live chord runs natively.
      // v3.18.4 K33: Ctrl+B in a heading or a header cell goes the way the
      // live chord does (boldInBoldSurface(), the formatBold listener's own
      // rule): the replay's execCommand raises no beforeinput, so the engine's
      // "un-bold" ran there instead of the editor's toggle (Chromium kept
      // `**Bold**` bold, measured on 7520c75).
      if (field || (item.command === 'bold' && boldInBoldSurface(target))) return;
      snapBurstIfActive(target, 'replay-pre');
      document.execCommand(item.command);
      snapBurstIfActive(target, 'replay');
    } else if (item.kind === 'key') {
      if (!pressKey(item, target)) return;
      const del = deletionForKey(item);
      if (del) { nativeFlightDeletion(del, target); return; }
      if (field && item.key === 'Enter') { document.execCommand('insertText', false, '\n'); return; }
      const move = caretMoveForKey(item);
      if (move && target.value !== undefined) { moveInBox(target, move); return; }
      const sel = window.getSelection();
      if (move && sel.modify) sel.modify(move.extend ? 'extend' : 'move', move.dir, move.unit);
    }
  }

  function flushFlightBuffer() {
    if (flightState.commits || pageState.switching) return;
    // v3.15.0 B5 fix round 4 (R86 (2)): keys held while a reconciliation was
    // out that then failed. The screen they would replay into is not `lines`,
    // so they are dropped (see burstsLocked()), not replayed onto it.
    if (renderState.reconcileOwed && flightState.active && flightState.held.length) {
      flightState.dropForStaleScreen();
      noteStaleScreenDrop();
      return;
    }
    // v3.18.9: a pointer press into a surface after the render landed but
    // before this replay (endCommitFlight()'s timer), with nothing typed since,
    // is a focus entry behind the held keys. reanchorFlightBuffer() makes one
    // only for a press before the render landed; this one was kept nowhere,
    // the replay took the caret back to where the held keys were typed and
    // left it there, and the next key went into the paragraph the user had
    // just clicked away from. Measured before (Chromium ~3 in 100, WebKit
    // rarer): click A, type, click B, type Z, click C, type Y — Y written in
    // B (`BZY` or `YBZ`), C untouched.
    if (flightState.held.length && flightState.takePress()) {
      const snap = selectionSnapshotIn(activeFlightSurface());
      if (snap) flightState.add({ kind: 'focus', pos: flightTagOf(snap) });
    }
    let dropped = false;
    let droppedRawBoxKey = false;
    // Replay in order. A replayed key, or the focus change to a positioned
    // entry's surface, can start a new commit (or wait on one); the rest
    // waits and resumes from its endCommitFlight() or the focusin handlers.
    while (flightState.held.length && !flightState.commits && !pageState.switching) {
      const item = flightState.held[0];
      // v3.15.0 B2 fix round 3 (R68): a key held only for a raw box's drain
      // (Escape / Ctrl+Enter during a ``` / `> ` shortcut) that reached the
      // ordinary flush instead is dropped, with the notice; a position it
      // carried passes to the next entry of its run. The notice does not
      // replace a red card that is up (the failed render's): that card is the
      // record of the failure, and the page has one banner (E2; the same rule
      // as showWaveNotice()).
      if (item.rawBoxOnly) {
        flightState.skip();
        droppedRawBoxKey = true;
        continue;
      }
      // v3.18.4 K26: a save asked for while keys were held (holdFlightSave())
      // runs here, after them: it resolves the burst they replayed into and
      // saves that. Its commit holds the keys behind it the same way.
      if (item.waits) break; // a press at work: typeAhead() goes on from here
      if (item.opens && !item.pos) {
        flightState.take();
        // Blocks selected behind what is written now have the keyboard, not the text it went into.
        if (item.blocks && pageState.blockSelection) applySelectionClasses();
        continue;
      }
      if (item.kind === 'save') {
        flightState.take();
        const field = activeFlightSurface() ? null : replayTarget();
        // In a field: as the key pressed there, which leaves it open for what is typed next.
        if (field) {
          flightState.replay(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: !FLIGHT_IS_MAC, metaKey: FLIGHT_IS_MAC, bubbles: true, cancelable: true })));
        } else commitThenSave().catch(showUnexpectedFailure);
        continue;
      }
      let target = null;
      if (item.pos) {
        target = item.pos.surface && item.pos.surface.isConnected ? item.pos.surface : null;
        if (!target) { flightState.take(); dropped = true; continue; }
        if (flightSurfaceOf(target) !== target) {
          // A 文件資訊 field: the focus opens it, a press at work of its own. Once: where the
          // text left cannot be written the focus goes back there, and the keys with it.
          flightState.place(() => target.focus());
          restoreSelection(target, flightState.mapped(item.pos, item.pos.anchor), flightState.mapped(item.pos, item.pos.focus));
          flightState.take();
          continue;
        }
        if (replayTarget() !== target) {
          flightState.place(() => target.focus());
          if (flightState.commits || pageState.switching) break;
        }
        // No anchor: pressed with Shift, from where the caret is.
        const from = item.turn && item.pos.anchor === null ? selectionSnapshotIn(target).anchor : flightState.mapped(item.pos, item.pos.anchor);
        restoreSelection(target, from, flightState.mapped(item.pos, item.pos.focus));
      } else {
        target = replayTarget();
        // A key before it selected a block (Delete in front of a table, ↑ to 文件資訊): the block's.
        // Not one selected behind the keys: that has its own entry.
        const picked = !target && item.kind === 'key' && !flightState.held.some((en) => en.blocks) ? selectionFocusBlockEl() : null;
        if (picked) {
          flightState.take();
          flightState.replay(() => pressKey(item, picked)); // no more: the browser's own would be in the text left
          continue;
        }
        const fb = flightState.fallback;
        if (!target && fb && fb.surface && fb.surface.isConnected) {
          fb.surface.focus();
          restoreSelection(fb.surface, flightState.mapped(fb, fb.anchor),
            flightState.mapped(fb, fb.focus));
          if (flightState.commits || pageState.switching) break;
          flightState.fallBackTo(null);
          target = activeFlightSurface();
        }
        if (!target) { flightState.take(); dropped = true; continue; }
      }
      flightState.take();
      if (item.kind !== 'focus') {
        const pre = selectionSnapshotIn(target);
        const len0 = surfaceTextLength(target);
        // v3.18.2 K25: the burst first. The replay's execCommand raises no
        // beforeinput, so a surface left without one (a second Ctrl+S between
        // the render and this replay resolved it) kept the text on screen,
        // status clean, and it was never written.
        flightState.replay(() => {
          ensureBurst(target);
          replayFlightEntry(item, target);
        });
        // T7: measured only where it can be — the surface still on screen
        // and still focused (an Enter that moved the caret on, a commit that
        // replaced the surface, is no edit IN it to map through).
        if (pre && pre.anchor !== null && target.isConnected && replayTarget() === target) {
          const post = selectionSnapshotIn(target);
          if (post && post.focus !== null) {
            const delta = surfaceTextLength(target) - len0;
            const s0 = Math.min(pre.anchor, pre.focus === null ? pre.anchor : pre.focus);
            const at = Math.min(s0, post.focus - Math.max(delta, 0));
            flightState.logEdit(target, at, delta);
          }
        }
      }
    }
    flightState.rested();
    if (dropped) showNotice(FLIGHT_DROPPED_MESSAGE);
    else if (droppedRawBoxKey && !(banners.activeBanner !== null && document.contains(banners.activeBanner) &&
        banners.activeBanner.getAttribute('data-level') === 'error')) showNotice(FLIGHT_DROPPED_MESSAGE);
  }

  // Where an event types while a write is out; while a press is at work, whatever has the
  // focus: the text just left, a field not open yet, nothing at all.
  function flightSurfaceOfEvent(e) {
    if (!flightState.holds) return null;
    // The selected blocks' keys, until one of them has its work to do.
    const { held } = flightState;
    const acts = held.slice(held.findLastIndex((en) => en.blocks) + 1).some((en) => en.waits);
    if (pageState.blockSelection && !acts && e.target.matches && e.target.matches('.ed-block')) return null;
    return flightSurfaceOf(e.target) || (flightState.opening && !otherField(e.target) ? e.target : null);
  }
  // A key while a press is at work. A letter too: with the focus on nothing no other event has it.
  function holdOpeningKey(e) {
    if (e.isComposing || e.keyCode === 229 || cellRangeBurst()) return false;
    const target = flightSurfaceOfEvent(e);
    if (!target) return false;
    const typed = !e.metaKey && ((!e.ctrlKey && !e.altKey) || e.getModifierState('AltGraph'));
    if (!typed || Array.from(e.key).length !== 1) return holdFlightKeydown(e);
    e.preventDefault();
    holdFlightEntry(target, { kind: 'text', data: e.key });
    return true;
  }

  // An IME composition cannot be cancelled (its beforeinput is not
  // cancelable), so the committed text is already in the DOM when
  // compositionend reports it. It is taken back out when it sits right
  // before the caret, which leaves the buffer its only owner — a render that
  // keeps this surface (a failed one, or a patch that does not cover it)
  // would otherwise show it twice once the replay lands. Returns false when
  // it cannot be found there; the caller holds it anyway, and the render
  // that replaces the surface is what removes the DOM copy.
  function takeBackComposedText(data) {
    const sel = window.getSelection();
    if (!data || !sel.rangeCount) return false;
    const r = sel.getRangeAt(0);
    if (!r.collapsed || r.startContainer.nodeType !== 3) return false;
    const node = r.startContainer;
    const start = r.startOffset - data.length;
    if (start < 0 || node.data.slice(start, r.startOffset) !== data) return false;
    node.deleteData(start, data.length);
    const c = document.createRange();
    c.setStart(node, start);
    c.collapse(true);
    sel.removeAllRanges();
    sel.addRange(c);
    return true;
  }

  // R59: the keys held while the render that opened the raw box was out —
  // typed into the paragraph the box replaced — go into the box at its caret,
  // before the gesture's flight ends (applyShortcut()'s finally), in order:
  // text as typed, Enter as a line break, except on the fence row of the box
  // the ``` shortcut opened, where it moves to the body (R22), and Backspace
  // as one character back. An entry a click positioned elsewhere stops it and
  // is left to the ordinary flush. The first other held key (an arrow,
  // Escape, Ctrl+Enter…) stops it too, and it and the keys after it up to the
  // next positioned entry are dropped WITH the dropped-keys notice (R66):
  // never silently.
  function drainHeldKeysIntoRawBox(enterToBody) {
    const ta = document.activeElement;
    if (!ta || ta.nodeName !== 'TEXTAREA' || !ta.classList.contains('ed-raw')) return;
    let changed = false;
    while (flightState.held.length) {
      const en = flightState.held[0];
      if (en.pos || en.opens) break;
      const plain = en.kind === 'key' && !en.ctrlKey && !en.metaKey && !en.altKey;
      if (en.kind === 'text') {
        ta.setRangeText(en.data, ta.selectionStart, ta.selectionEnd, 'end');
      } else if (plain && en.key === 'Enter') {
        const nl = ta.value.indexOf('\n');
        if (enterToBody && !en.shiftKey && nl !== -1 && ta.selectionStart === ta.selectionEnd &&
            ta.selectionStart <= nl) {
          ta.setSelectionRange(nl + 1, nl + 1);
        } else {
          ta.setRangeText('\n', ta.selectionStart, ta.selectionEnd, 'end');
        }
      } else if (plain && !en.shiftKey && en.key === 'Backspace') {
        const a = ta.selectionStart;
        const b = ta.selectionEnd;
        if (a !== b) ta.setRangeText('', a, b, 'end');
        else if (a > 0) ta.setRangeText('', a - 1, a, 'end');
      } else {
        flightState.dropRun();
        showNotice(FLIGHT_DROPPED_MESSAGE);
        break;
      }
      flightState.take();
      changed = true;
    }
    if (changed) autoSize(ta);
  }

  // v3.13.1 T1: a key that edits or moves, pressed while a commit is in
  // flight, would act on DOM the render is about to replace. Held, in order
  // with the text around it, and replayed by flushFlightBuffer() through
  // this same handler (see the top of this file). An IME's own keys (isComposing)
  // are left alone. Escape drops everything held (R12) and then carries on
  // to its usual meaning. A standing table cell range keeps its own keys —
  // its Delete clears the range, which a held character delete would not.
  function holdFlightKeydown(e) {
    if (!flightState.holds || e.isComposing || cellRangeBurst()) return false;
    const flightSurface = flightSurfaceOfEvent(e);
    // v3.15.0 B2 fix round 2 (R66): while a ``` / `> ` shortcut renders its
    // raw box, Escape and Ctrl/Cmd+Enter are held in order like the keys
    // around them; the box's drain (drainHeldKeysIntoRawBox()) stops at
    // them and says so, rather than Escape silently dropping what was typed.
    // R68: such an entry is for that drain ONLY (`rawBoxOnly`): wherever
    // else it reaches — the box never took focus, a click moved the target,
    // the render failed — flushFlightBuffer() drops it and never replays it,
    // with the notice unless a failed render's red card is up (R69).
    if (flightSurface && pageState.shortcutRawBoxFlight &&
        (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey)))) {
      e.preventDefault();
      holdFlightEntry(flightSurface, { kind: 'key', key: e.key, shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, rawBoxOnly: true });
      return true;
    }
    if (flightSurface && e.key === 'Escape') {
      if (flightState.forField) { // that field's own Escape: code and a formula keep what is typed
        e.preventDefault();
        holdFlightEntry(flightSurface, { kind: 'key', key: 'Escape' });
        return true;
      }
      flightState.dropAll();
    }
    // Ctrl/Cmd+Z with keys held: the most recent thing to undo is that
    // typing, which never reached the document — dropping it IS the undo,
    // and the commit in flight stays (the next Ctrl+Z, with nothing held,
    // undoes it as usual). Measured before: the undo reverted the Enter
    // underneath the held keys, and they replayed into the next item
    // (`abccharlie`). Held navigation (and a click's focus entry) is not
    // typing and stays; a dropped entry's position passes to the next kept
    // entry of its run.
    if (flightSurface && flightState.held.some(isHeldTyping) && (e.ctrlKey || e.metaKey) && !e.shiftKey &&
        !e.altKey && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      flightState.dropTyping(isHeldTyping);
      return true;
    }
    // v3.14.0 T7 (D9): Ctrl/Cmd+B/I/U is held too and replays as the same
    // native command — let through, it formatted DOM the render replaced.
    const formatCommand = flightSurface ? formatCommandForKey(e) : null;
    if (formatCommand) {
      e.preventDefault();
      const entry = { kind: 'format', command: formatCommand };
      holdFlightEntry(flightSurface, entry);
      // v3.18.4 K33: text selected during the flight with nothing held
      // before the chord: that selection is what it formats. As a
      // continuation it replayed at the caret the render's caller put back
      // (the selection was an empty string, measured on 7520c75) and marked
      // nothing. Only a range, and only first in the buffer: behind held
      // keys the selection on screen is not where they leave the caret.
      flightState.placeOnSelection(entry);
      return true;
    }
    if (flightSurface && flightHoldsKey(e)) {
      e.preventDefault();
      holdFlightEntry(flightSurface, { kind: 'key', key: e.key, shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey });
      return true;
    }
    return false;
  }

  // Registered in this order; client.js calls it where its own listeners need it.
  function wireFlightInput() {
    wireTypedPlace();
    // v3.13.1 T1: a pointer press into a surface during a flight moves the
    // selection the user means the next held key for (flightState.press()).
    // A press anywhere else — the toolbar, the margin — is not one.
    // Capture phase: this runs before the press moves the selection, which is
    // what pins the opening run to where it was typed (see pinFirstFlightRun()).
    document.addEventListener('pointerdown', (e) => {
      if (!flightState.holds) return;
      pinFirstFlightRun(selectionSnapshotIn(activeFlightSurface()));
      if (flightSurfaceOf(e.target)) flightState.press();
    }, true);

    // v3.13.1 T1: the input half of the commit-in-flight guard (see
    // the top of this file). Registered ahead of the native-format listener below,
    // both in the capture phase, so a held keystroke never reaches it.
    //
    // `isComposing` insertText is skipped: an engine that reports a
    // composition's commit that way also reports it to compositionend below,
    // and the text must be held once.
    //
    // The text compositionend just held. An engine that inserts a
    // composition's commit AFTER compositionend (WebKit's
    // insertFromComposition) would put it in the DOM a second time; that
    // insertion is cancelled, or taken back out on its input event when it
    // cannot be cancelled. Cleared on the next task: the follow-up arrives in
    // the same one or not at all.
    let composedHeld = null;
    let composedTakeBack = null;
    document.addEventListener('beforeinput', (e) => {
      if (composedHeld !== null && e.data === composedHeld &&
          (e.inputType === 'insertFromComposition' || e.inputType === 'insertText')) {
        composedHeld = null;
        if (e.cancelable) e.preventDefault(); else composedTakeBack = e.data;
        return;
      }
      const surface = flightSurfaceOfEvent(e);
      if (!surface) {
        // An engine has read the caret by now, so the character goes in the way a held one does.
        const own = !flightState.nested && e.inputType === 'insertText' && !e.isComposing && e.cancelable && e.data ? flightSurfaceOf(e.target) : null;
        const back = own ? strayedFrom(own) : null;
        if (back === null) return;
        e.preventDefault();
        flightState.add({ kind: 'text', data: e.data, pos: flightTagOf({ surface: own, anchor: back, focus: back }) });
        scheduleFlightFlush();
        return;
      }
      const t = e.inputType;
      if ((t === 'insertText' || t === 'insertReplacementText') && !e.isComposing) {
        // insertReplacementText (autocorrect, spellcheck) carries its text in
        // dataTransfer in some engines and in `data` in others.
        const data = e.data != null ? e.data
          : (e.dataTransfer && e.dataTransfer.getData('text/plain')) || '';
        e.preventDefault();
        if (data) holdFlightEntry(surface, { kind: 'text', data });
        return;
      }
      // A deletion that did not come from a held key (the keyboard ones are
      // held at keydown — WebKit fires no beforeinput at all for Backspace on
      // an empty surface, measured): a context-menu delete, say.
      if (/^delete/.test(t) && t !== 'deleteByCut' && t !== 'deleteByDrag' && t !== 'deleteCompositionText') {
        e.preventDefault();
        holdFlightEntry(surface, { kind: 'delete', inputType: t });
      }
    }, true);
    document.addEventListener('input', (e) => {
      if (composedTakeBack !== null && e.data === composedTakeBack) takeBackComposedText(e.data);
      composedTakeBack = null;
    }, true);
    // Known limit: a composition still open when the flight ends is left to
    // the browser — its compositionend arrives with no flight to hold it, and
    // if the render replaced the surface mid-composition, what the engine does
    // with the rest of it is its own.
    document.addEventListener('compositionend', (e) => {
      const surface = flightSurfaceOfEvent(e);
      if (!surface || !e.data) return;
      takeBackComposedText(e.data);
      holdFlightEntry(surface, { kind: 'text', data: e.data });
      composedHeld = e.data;
      setTimeout(() => { composedHeld = null; }, 0);
    }, true);
  }

  return {
    flightActive, beginCommitFlight, endCommitFlight, scheduleFlightFlush, flightSurfaceOf, activeFlightSurface,
    flightTagOf, addFlightLineMap, joinedLineMap, piecesLineMap, flightLineMapOf, provisionalLineOf, pinFirstFlightRun, holdFlightEntry,
    holdFlightSave, reanchorFlightBuffer, caretMoveForKey, takeBackComposedText, drainHeldKeysIntoRawBox,
    holdFlightKeydown, wireFlightInput, flightSurfaceOfEvent, FLIGHT_IS_MAC, otherField, replayTarget, holdOpeningKey, flushFlightBuffer,
  };
}

return { create };

});
