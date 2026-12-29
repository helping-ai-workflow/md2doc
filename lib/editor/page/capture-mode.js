'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageCaptureMode` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageCaptureMode = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// Screenshot mode on the edit page: the reader's own mode, plus the page not being
// editable while it is on, and the scroll position and the caret back after it.
//
// State read: blockSelection.
// State written: nothing.
// Gives: captureModeOn.
function create(page) {
  const {
    pageState, switchAwayFrom, clearBlockSelection, captureCaretForSave, restoreCaretForSave,
    updateToolbar, exitToolbarKeynav, closeFindBar,
  } = page;

  // ── v3.21.1: screenshot mode (since v3.21.3 the sidebar's camera) ───────
  // The reader's screenshot mode (lib/md2doc.js, setCaptureMode, published as
  // window.__md2docSetCaptureMode) plus what the edit page adds: its CSS hides
  // the editor's own chrome (toolbar, ⠿ ＋, menus, cards), and here the page
  // stops being editable while the mode is on.
  //
  // Entering resolves whatever is open, as leaving a block does (a modified
  // burst or raw box commits; a failed commit keeps its card and the mode is
  // not entered), then takes focus and the selection off the page. With
  // neither, no key and no IME composition has an editable place to land; captureGuard() below
  // also takes every key, press, paste and drop before the editor's own
  // listeners see it. Esc leaves: the scroll position and the caret
  // (captureCaretForSave() / restoreCaretForSave(), the pair a save uses) come
  // back as they were. The page keys a reader scrolls with still scroll.
  let captureSaved = null;
  function captureModeOn() { return document.body.hasAttribute('data-capture-mode'); }
  async function enterCaptureMode() {
    if (captureModeOn() || typeof window.__md2docSetCaptureMode !== 'function') return;
    exitToolbarKeynav();
    closeFindBar(); // v3.27.0: its marks are not part of the page
    const x = window.scrollX;
    const y = window.scrollY;
    const caret = captureCaretForSave();
    if (!(await switchAwayFrom())) return;
    const ae = document.activeElement;
    if (ae && ae !== document.body && typeof ae.blur === 'function') ae.blur();
    // Measured: with focus off the block but the selection still in it,
    // Chromium wrote an IME composition (CDP Input.insertText) into the block.
    const sel = window.getSelection();
    if (sel && sel.rangeCount) sel.removeAllRanges();
    if (pageState.blockSelection) clearBlockSelection();
    captureSaved = { caret, x, y };
    window.__md2docSetCaptureMode(true);
    window.scrollTo(x, y);
  }
  function exitCaptureMode() {
    if (!captureModeOn()) return;
    const saved = captureSaved;
    captureSaved = null;
    window.__md2docSetCaptureMode(false);
    if (!saved) return;
    window.scrollTo(saved.x, saved.y);
    restoreCaretForSave(saved.caret);
    // Placing the caret can scroll it into view; the page stays where it was.
    window.scrollTo(saved.x, saved.y);
    updateToolbar();
  }
  const CAPTURE_SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
    'PageUp', 'PageDown', 'Home', 'End', ' ']);
  function captureGuard(e) {
    if (!captureModeOn()) return;
    e.stopImmediatePropagation();
    if (e.type === 'keydown' && e.key === 'Escape') {
      e.preventDefault();
      exitCaptureMode();
      return;
    }
    // A scroll key keeps its default (the page scrolls) only while nothing
    // editable holds focus, which entering made sure of.
    const ae = document.activeElement;
    const idle = !ae || ae === document.body || ae === document.documentElement;
    if (e.type === 'keydown' && idle && !e.ctrlKey && !e.metaKey && !e.altKey &&
        CAPTURE_SCROLL_KEYS.has(e.key)) return;
    if (e.cancelable) e.preventDefault();
  }
  ['keydown', 'keypress', 'keyup', 'beforeinput', 'paste', 'cut', 'drop', 'dragstart', 'dragover',
    'pointerdown', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu']
    .forEach((type) => window.addEventListener(type, captureGuard, true));
  // v3.21.3: the trigger is the reader's own camera in the outline's header
  // (#capture-mode-toggle, data-edit-capture on this page, so the reader
  // runtime leaves its click alone). Delegated, so a re-rendered outline keeps
  // it. Its mousedown keeps focus and the caret where they are, as a toolbar
  // button's does, so Esc can put the caret back.
  function isCaptureToggle(t) {
    return !!(t && t.closest && t.closest('#capture-mode-toggle'));
  }
  document.addEventListener('mousedown', (e) => {
    if (isCaptureToggle(e.target)) e.preventDefault();
  });
  document.addEventListener('click', (e) => {
    if (!isCaptureToggle(e.target)) return;
    e.preventDefault();
    enterCaptureMode();
  });

  return {
    captureModeOn,
  };
}

return { create };

});
