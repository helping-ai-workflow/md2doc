'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageBlockKeys` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageBlockKeys = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// v3.24.0: block operations from the keyboard.
//
// Keys for operations the ⠿ menu and the ⠿ drag already do, nothing new on
// the screen:
//   Ctrl/Cmd+Shift+↑ / ↓   move the caret's block one block up / down —
//                          the ⠿ drag's own drop (performBlockDrop()), so
//                          the same gates, refusals and one undo step;
//   Ctrl/Cmd+D             建立副本 (duplicateBlockViaMenu());
//   Ctrl/Cmd+Alt+0 … 4     轉換成 文字 / 標題 1 … 4 (convertBlockViaMenu()).
// The heading keys read e.key, so a layout whose AltGr (Ctrl+Alt) types a
// character on a digit key (German AltGr+0 is `}`) keeps typing it; on a
// Mac, where Option changes e.key, they read e.code. Presses queue: each one
// runs once the previous one's render has landed, on the block the caret is
// in by then, so a held Ctrl+Shift+↓ walks the block down step by step.
// In a new empty paragraph (a transient) they do nothing.
// One that was typed in, or the half of a split that could not be written yet, is
// written first (block-move.js's writtenBlock()).
//
// Flight state: forField, held, opening.
// State read: blockSelection.
// State written: nothing.
// Gives: blockKeysKeydown.
function create(page) {
  const {
    pageState, flightState, activeFlightSurface, otherField, FLIGHT_IS_MAC, commitsSettled, settleCommits, isTransient, holdsNoText, selectionFocusBlockEl,
    moveBlockByKey, writtenBlock, duplicateBlockViaMenu, convertBlockViaMenu, structureGesture,
  } = page;

  function blockKeyAction(e) {
    const mod = FLIGHT_IS_MAC ? (e.metaKey && !e.ctrlKey) : (e.ctrlKey && !e.metaKey);
    if (!mod || typeof e.key !== 'string') return null;
    if (e.shiftKey && !e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      return { kind: 'move', dir: e.key === 'ArrowUp' ? -1 : 1 };
    }
    if (!e.shiftKey && !e.altKey && (e.key === 'd' || e.key === 'D')) return { kind: 'duplicate' };
    if (e.altKey && !e.shiftKey) {
      const digit = FLIGHT_IS_MAC ? (/^Digit([0-4])$/.exec(e.code || '') || [])[1] : (/^[0-4]$/.test(e.key) ? e.key : null);
      if (digit) return { kind: 'convert', target: digit === '0' ? 'text' : 'h' + digit };
    }
    return null;
  }
  function blockKeysKeydown(e) {
    if (e.isComposing) return false;
    const act = blockKeyAction(e);
    if (!act) return false;
    const t = e.target && e.target.closest ? e.target.closest('.ed-wys-cell, .ed-wys-armed') : null;
    const blockEl = t ? t.closest('.ed-block') : pageState.blockSelection && e.target === selectionFocusBlockEl() ? e.target : null;
    // Behind keys that are held it is for the block the caret is in by then, wherever it is now.
    const waits = flightState.held.length > 0;
    if (!blockEl && !(waits && flightState.opening && !otherField(e.target))) return false;
    e.preventDefault();
    if (waits && flightState.forField) return true; // none of these in a field
    if (!waits && isTransient(blockEl) && holdsNoText(blockEl)) return true;
    // A save waits for it, and it for the keys before it.
    structureGesture(() => runBlockKey(act, waits ? null : blockEl));
    return true;
  }
  async function runBlockKey(act, blockEl) {
    if (!commitsSettled()) await settleCommits();
    const text = blockEl && blockEl.isConnected ? null : activeFlightSurface();
    let el = text ? text.closest('.ed-block') : blockEl;
    if (!el || (isTransient(el) && holdsNoText(el))) return;
    if (act.kind === 'move') { await moveBlockByKey(el, act.dir); return; }
    el = await writtenBlock(el);
    if (!el) return;
    if (act.kind === 'duplicate') { await duplicateBlockViaMenu(el); return; }
    if (act.kind === 'convert') await convertBlockViaMenu(el, act.target);
  }

  return {
    blockKeysKeydown,
  };
}

return { create };
});
