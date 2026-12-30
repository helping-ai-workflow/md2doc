'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageReconcile` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageReconcile = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The page drawn again from the document when the two may differ: a render that failed or was dropped can leave something else on
// the screen. While that redraw is out or owed nothing is committed, and what was being typed is carried through it.
//
// Render state: blocksCommits, reconcileOwed, reconcilePromise.
// State read: activeEditor, currentBurst.
// State written: discardedRawEdit.
// Gives: screenMatchesLines, burstsLocked, staleScreenInput, noteStaleScreenDrop, captureForReconcile,
//   restoreAfterReconcile.
function create(page) {
  const {
    pageState, renderState, contentEl, banners, showError, showNotice, startReconcileRender, flightActive,
    FLIGHT_DROPPED_MESSAGE, flightSurfaceOf, activeFlightSurface, selectionSnapshotIn, restoreSelection, syncEmptyMark,
    burstBaselineHtml, sameBurstHtml, startBurst, endBurstWithoutResolve, restoreDiscardedRawEdit,
  } = page;

  // R84: the gate every commit path passes first. true = the screen is
  // `lines` (no reconciliation out or owed); false = it is not, and the
  // caller commits nothing.
  async function screenMatchesLines() {
    if (renderState.reconcilePromise) await renderState.reconcilePromise;
    if (renderState.reconcileOwed) await startReconcileRender();
    return !renderState.blocksCommits;
  }

  // v3.15.0 B5 fix round 4 (R86 (2)): the structural half of the gate. While
  // a reconciliation is out or owed, the screen is not `lines`, so no burst
  // opens on it (startBurst(), startTableBurst()), and while one is owed what
  // is typed into a surface is dropped with the notice (staleScreenInput()
  // and the listeners that call it; flushFlightBuffer() for keys held during
  // a reconciliation that then failed). Every path that commits from a burst
  // or from typed text — Markdown shortcuts, the "/" menu, structural keys,
  // a plain commit — inherits it: there is no burst and no typed text for it
  // to commit. A press into a surface runs the owed reconciliation (the
  // focusin trigger, and the pointerdown one for a surface that already has
  // focus); once one lands, the surfaces are the redrawn ones and bursts open
  // again. Measured before (re-review b5 r3): the press's own reconciliation
  // failed too, focusin opened a burst on the stale `Omega.`, and `# ` there
  // committed through the stale `blocks` over `paragraph text.`.
  function burstsLocked() { return renderState.blocksCommits; }
  function staleScreenInput(target) {
    if (!renderState.reconcileOwed || flightActive()) return null;
    return flightSurfaceOf(target);
  }

  // The red card stays up (it is the record of the failure, and the page has
  // one banner); the notice shows only when no red card is.
  function noteStaleScreenDrop() {
    if (banners.activeBanner !== null && document.contains(banners.activeBanner) &&
        banners.activeBanner.getAttribute('data-level') === 'error') return;
    showNotice(FLIGHT_DROPPED_MESSAGE);
  }

  function captureForReconcile() {
    const raw = pageState.activeEditor && pageState.activeEditor.snapshot ? pageState.activeEditor.snapshot() : null;
    const surf = activeFlightSurface();
    let focus = null;
    if (surf && surf.classList.contains('ed-wys-armed') && !surf.closest('[data-ed-transient]')) {
      focus = { surface: surf, sel: selectionSnapshotIn(surf),
        original: pageState.currentBurst && pageState.currentBurst.editEl === surf ? pageState.currentBurst.original : burstBaselineHtml(surf) };
    }
    if (pageState.currentBurst) endBurstWithoutResolve();
    return { raw, focus };
  }

  function surfaceDrawnAs(original) {
    const found = Array.prototype.filter.call(contentEl.querySelectorAll('.ed-wys-armed'),
      (el) => !el.closest('[data-ed-transient]') && sameBurstHtml(burstBaselineHtml(el), original));
    return found.length === 1 ? found[0] : null;
  }

  async function restoreAfterReconcile(carry, cap) {
    const lost = [];
    let focused = false;
    // The raw box first, and alone: one editing session at a time, and
    // reopening it must find no other session to resolve (openRawEditor()
    // would switch away from it — from inside a resolution that is waiting
    // for this very function).
    if (cap && cap.raw) {
      pageState.discardedRawEdit = cap.raw;
      if (!(await restoreDiscardedRawEdit({ unique: true }))) lost.push(cap.raw.value);
      focused = true;
      if (carry) {
        const tmp = document.createElement('div');
        tmp.innerHTML = carry.html;
        lost.push(tmp.textContent);
        carry = null;
      }
    }
    if (carry) {
      const el = surfaceDrawnAs(carry.original);
      if (el) {
        el.innerHTML = carry.html;
        syncEmptyMark(el);
        startBurst(el);
        if (pageState.currentBurst && pageState.currentBurst.editEl === el) pageState.currentBurst.original = carry.original;
        el.focus();
        if (carry.sel && carry.sel.anchor !== null) restoreSelection(el, carry.sel.anchor, carry.sel.focus);
        focused = true;
      } else {
        const tmp = document.createElement('div');
        tmp.innerHTML = carry.html;
        lost.push(tmp.textContent);
      }
    }
    if (!focused && cap && cap.focus && !(carry && cap.focus.surface === carry.surface)) {
      const el = surfaceDrawnAs(cap.focus.original);
      if (el) {
        el.focus();
        if (cap.focus.sel && cap.focus.sel.anchor !== null) restoreSelection(el, cap.focus.sel.anchor, cap.focus.sel.focus);
      }
    }
    if (lost.length) {
      showError('畫面重新整理後，有還沒寫進檔案的文字找不到原本的位置，沒有寫進檔案：「' +
        lost.join('」「') + '」', null, null);
    }
  }

  return {
    screenMatchesLines, burstsLocked, staleScreenInput, noteStaleScreenDrop, captureForReconcile,
    restoreAfterReconcile,
  };
}

return { create };

});
