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
// Document: lines, rollbackNewest, stack.
// Render state: blocksCommits, carry, dropCarry, inFlight, keepCarry, mayDiffer, mayRollBack, reconcileDrew,
//   reconcileFailed, reconcileOwed, reconcilePromise, reconcileRuns, reconcileSettled, reconcileStarts, reconciling,
//   takeCapture.
// Flight state: setLineMap.
// State read: activeEditor, currentBurst.
// State written: discardedRawEdit.
// Gives: reconcileScreen, startReconcileRender, screenMatchesLines, burstsLocked, staleScreenInput,
//   noteStaleScreenDrop, captureForReconcile.
function create(page) {
  const {
    pageState, renderState, docState, flightState, contentEl, burstHasUncommittedEdit, setDirty, banners, showError, showNotice,
    flightActive, FLIGHT_DROPPED_MESSAGE, flightSurfaceOf, activeFlightSurface, selectionSnapshotIn, restoreSelection,
    syncEmptyMark, burstBaselineHtml, sameBurstHtml, startBurst, endBurstWithoutResolve, restoreDiscardedRawEdit,
    safeRerenderAll,
  } = page;

  // v3.15.0 B5 fix rounds 1–2 (R77, R79): "the newer render's caller does
  // those" holds only while the newer render LANDS. When it fails, its caller
  // rolls `lines` back — to a state that the dropped response may have been
  // the only one to draw (review-b5 C1: the split's render was dropped for the
  // undo's, the undo's failed, undo() put the split back, and `blocks` still
  // described the unsplit document; the next commit overwrote a line). And a
  // dropped render's gesture may have changed the DOM itself (a split's
  // id-less right half) with nothing left to draw it over (re-review r1 H1).
  // So ONE rule (R79): whenever the last render in flight has answered —
  // applied, dropped, or failed and rolled back — reconcileScreen() draws
  // `lines` again in full if the screen may differ from it. What was drawn and
  // dropped, and whether that redraw is out or owed, is in renderState
  // (render-state.js).

  // v3.15.0 B5 fix round 2 (R79, R80): the one reconciliation. Runs once no
  // render is out (a render still out decides instead). First the ops whose
  // dropped render FAILED are rolled back, newest first (the newer render
  // decided for them, and it did not land them); only ops pushed since the
  // last applied render, and only while `lines` still reads as one of those
  // failed contents (R77). Then, if anything was rolled back, a response was
  // dropped since the last apply, or `lines` is not what was last drawn, the
  // document is drawn again from `lines` (a full render). That redraw never
  // destroys the failure record or a raw box (R80): it keeps a render-failure
  // card up, and an open raw box's text is stashed by value and the box
  // reopened on it afterwards (the Escape stash's own restore path, with its
  // staleness guard). Its own failure does not reconcile again, so a server
  // that keeps failing is not polled.
  function reconcileScreen() {
    if (renderState.inFlight > 0 || renderState.reconciling) return;
    let rolled = false;
    while (renderState.mayRollBack(docState.lines.join('\n'), docState.stack.depth)) {
      if (!docState.rollbackNewest()) break;
      rolled = true;
    }
    if (!rolled && !renderState.mayDiffer(docState.lines.join('\n'))) return;
    startReconcileRender();
  }

  // The redraw itself. A burst's uncommitted typing is carried through it by
  // value (R84): taken here (keys typed during the flight are held, so the
  // surface does not change meanwhile), and put back into the one surface the
  // redraw drew with the same pre-edit content, with its burst reopened on
  // the old baseline so the next commit writes it. The raw box and the focus
  // are taken at apply time (captureForReconcile()). What cannot be put back
  // is never dropped silently: it goes into a red card.
  function startReconcileRender() {
    if (renderState.reconcilePromise) return renderState.reconcilePromise;
    const b = pageState.currentBurst;
    const carry = b && !b.transient && burstHasUncommittedEdit()
      ? { surface: b.editEl, original: b.original, html: b.editEl.innerHTML, sel: selectionSnapshotIn(b.editEl) }
      : null;
    if (pageState.currentBurst) endBurstWithoutResolve();
    renderState.reconcileStarts();
    flightState.setLineMap({ ids: {}, provisional: null, staleBlocks: true });
    setDirty();
    return renderState.reconcileRuns((async () => {
      let ok = false;
      try {
        ok = await safeRerenderAll();
      } finally {
        renderState.reconcileSettled();
      }
      const cap = renderState.takeCapture();
      if (ok === true) {
        renderState.reconcileDrew();
        await restoreAfterReconcile(carry || renderState.carry, cap);
        renderState.dropCarry();
      } else {
        // Nothing was drawn: the typed surface is still on screen; it gets
        // its burst back (or, if another burst is open now, the typing is
        // kept for the next attempt).
        // Fix round 4 (R86 (2)): not after a failure. The screen is stale, so
        // no burst opens on it; the typing waits for the redraw that lands.
        if (!ok) renderState.reconcileFailed();
        if (carry && !renderState.reconcileOwed && carry.surface.isConnected && !pageState.currentBurst) {
          startBurst(carry.surface);
          if (pageState.currentBurst && pageState.currentBurst.editEl === carry.surface) pageState.currentBurst.original = carry.original;
        } else if (carry) {
          renderState.keepCarry(carry);
        }
      }
      // A commit that landed during the redraw skipped its own reconcile.
      if (ok) setTimeout(reconcileScreen, 0);
      return ok === true;
    })());
  }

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
    reconcileScreen, startReconcileRender, screenMatchesLines, burstsLocked, staleScreenInput, noteStaleScreenDrop,
    captureForReconcile,
  };
}

return { create };

});
