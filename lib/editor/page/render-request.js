'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageRenderRequest` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageRenderRequest = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// A render: the document's text sent to /api/render, the answer read (whole, or as the changes since an earlier one), and
// whether it is put on the page, dropped because the document has moved on, or reported as failed.
//
// Document: blocks, lines.
// Render state: adoptBase, answered, base, dropped, forgetBase, inFlight, isStale, reconciling, request, shown,
//   takeReconcileMark.
// State read: historyRendersInFlight.
// State written: lastRenderSel, pendingFlightLineMap, pendingSelectionRange, renderAskedText.
// Gives: rerenderAll, safeRerenderAll.
function create(page) {
  const {
    pageState, renderState, docState, ED, EOL, mdPane, dropDiscardedBurst, dropDiscardedRawEdit, dismissRefusalBanner,
    describeFailure, showUnexpectedFailure, showRenderFailure, RENDER_SUPERSEDED, describeHttpFailure,
    applyRenderResult, reconcileScreen, beginCommitFlight, endCommitFlight, activeFlightSurface, selectionSnapshotIn,
    pinFirstFlightRun, reanchorFlightBuffer, caretTake, caretDrawn, sideScrollTake, sideScrollPut,
  } = page;

  // v3.30.0 (perf): the last render this tab received, kept as the `base` of
  // the next POST /api/render, which then answers with a delta against it
  // (lib/editor/render-delta.js; the server proves each delta before sending
  // it): `renderState.base`. Its `r` ({ parts, blocks, toc }) is the module's
  // own snapshot, never the arrays the editor applies. Only rerenderAll() sends
  // a base; every answer it decodes is the full render the code below has
  // always read.
  function renderRequestBody(content, sentBase) {
    const body = { fileId: ED.fileId, content: content };
    if (sentBase) body.base = sentBase.render;
    return JSON.stringify(body);
  }
  function adoptRenderBase(j) {
    const rd = window.md2docRenderDelta;
    if (!rd || !j || !Number.isInteger(j.render)) return;
    if (!Array.isArray(j.parts) || !Array.isArray(j.blocks)) return;
    renderState.adoptBase(j.render, () => rd.snapshot(j));
  }
  // The full render an answer stands for: the answer itself when it is one, or
  // its delta decoded against the base this request sent. A delta that does
  // not decode (it never should: the server decoded it first) is asked for
  // again without a base. Throws when that second ask fails, which the caller
  // reports as an unreadable answer.
  async function resolveRenderAnswer(j, sentBase, content) {
    if (j && j.delta) {
      const rd = window.md2docRenderDelta;
      const got = (rd && sentBase && sentBase.render === j.base) ? rd.decode(sentBase.r, j.delta) : null;
      if (got) {
        got.render = j.render;
        adoptRenderBase(got);
        return got;
      }
      renderState.forgetBase();
      const res = await fetch('/api/render', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: renderRequestBody(content, null),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      j = await res.json();
    }
    adoptRenderBase(j);
    return j;
  }

  // ── full re-render (used by commit / undo / redo) ──────────────────────
  // Returns true on success (DOM + blocks + dirty-dot all updated). Returns
  // false on ANY failure — network throw, non-ok status, or a malformed
  // response — WITHOUT touching contentEl.innerHTML or `blocks`, and shows
  // a dismissible banner explaining what happened. Never throws: every
  // await is inside its own try/catch, so callers never see a rejection.
  // v3.15.0 T9: returns RENDER_SUPERSEDED (truthy) for a response whose
  // request content `lines` no longer holds — see `sent` below.
  async function rerenderAll(editRange) {
    // T21 item 1: this render is about to replace the surfaces the stash names,
    // so whatever Escape put there stops being restorable here. The staleness
    // guard in restoreDiscardedBurst() would refuse it anyway; dropping it at
    // the source is what keeps a dead history object from being held.
    dropDiscardedBurst();
    // v3.4.0 (Task 7 item 5): same reasoning, same source, for the raw-editor
    // twin — this render is about to replace `lines`' rendering of whatever
    // discardedRawEdit's stashed `source` names.
    dropDiscardedRawEdit();
    const scrollY = window.scrollY;
    // S3 Task 5 (§4.4 step 2): the line range this render's operation declared
    // for the rebuilt selection. Consumed HERE, before the first failure exit,
    // rather than down at the rebuild itself: every `return false` below
    // leaves `blockSelection` untouched — which is what makes a line-range
    // selection survive a failed render for free — and a declaration left
    // standing would then land on some LATER, unrelated render instead.
    const declaredRange = pageState.pendingSelectionRange;
    pageState.pendingSelectionRange = undefined;
    // v3.15.0 T9 (D21): the content this request asks to render. Two renders
    // can be out at once (an undo, or another commit, during a slow one) and
    // their responses can land in either order. Whichever lands when `lines`
    // no longer reads as what it sent is superseded at every exit below,
    // failures included: not applied, no card, nothing for its caller to roll
    // back. Content equality, the model refreshStaleDrawio() already uses.
    const sent = docState.lines.join('\n');
    pageState.renderAskedText = docState.lines.join(EOL); // v3.22.1: downloadOnScreenMarkdown()
    // v3.42.0: a change that did not come from the Markdown pane (an undo) is in
    // it before the request goes out, so typing goes on from the new text.
    if (mdPane) mdPane.sync(sent);
    const isReconcile = renderState.takeReconcileMark();
    const seq = renderState.request();
    // R77: a dropped response is recorded; a dropped FAILURE also by content.
    // R83: only one requested after the render on screen. An older response arriving late
    // changes nothing on screen, and its failure is none: a newer render decides.
    const superseded = (failed) => {
      if (docState.lines.join('\n') === sent && !(failed && renderState.isStale(seq))) return false;
      renderState.dropped(seq, sent, failed);
      return true;
    };
    let res;
    const sentBase = renderState.base;   // v3.30.0: the base this request names
    try {
      res = await fetch('/api/render', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: renderRequestBody(sent, sentBase),
      });
    } catch (e) {
      renderState.answered();
      if (superseded(true)) return RENDER_SUPERSEDED;
      showRenderFailure('這次修改沒有套用：連不到編輯伺服器（' + describeFailure(e) +
        '）。文件維持修改前的樣子。');
      return false;
    }
    if (!res.ok) {
      const reason = await describeHttpFailure(res);
      renderState.answered();
      if (superseded(true)) return RENDER_SUPERSEDED;
      showRenderFailure('這次修改沒有套用：' + reason + '。文件維持修改前的樣子。');
      return false;
    }
    let j;
    try {
      j = await resolveRenderAnswer(await res.json(), sentBase, sent);
    } catch (e) {
      renderState.answered();
      if (superseded(true)) return RENDER_SUPERSEDED;
      showRenderFailure('這次修改沒有套用：伺服器回傳的內容無法解析。文件維持修改前的樣子。');
      return false;
    }
    renderState.answered();
    if (!Array.isArray(j.parts) || !Array.isArray(j.blocks)) {
      if (superseded(true)) return RENDER_SUPERSEDED;
      showRenderFailure('這次修改沒有套用：伺服器回傳的內容無法解析。文件維持修改前的樣子。');
      return false;
    }
    if (superseded(false)) return RENDER_SUPERSEDED;
    // Past every failure exit: this render is going to happen, so whatever
    // gesture asked for it has succeeded. Review recommendation 5 — a stale
    // structural refusal is cleared HERE and nowhere else.
    dismissRefusalBanner();
    // `scrollY` and `declaredRange` were taken before the request went out (their
    // own comments above say why) and ride along to applyRenderResult() as
    // parameters, not inside `j`, which is the server's answer.
    // v3.13.1 R11: the selection right before the DOM is replaced — a click,
    // drag or double-click into another block during this request has
    // already put it there. The focusin re-resolve and the flight replay
    // restore it, anchor and focus both.
    pageState.lastRenderSel = selectionSnapshotIn(activeFlightSurface());
    if (pageState.historyRendersInFlight === 0) caretTake(); // an undo lands its own
    sideScrollTake();
    const applied = await applyRenderResult(j, editRange, scrollY, declaredRange, isReconcile);
    sideScrollPut();
    caretDrawn();
    if (applied) { renderState.shown(sent, seq); if (mdPane) mdPane.rendered(); }
    return applied;
  }

  // Defensive wrapper around every rerenderAll() call site: guarantees the
  // caller never sees an unhandled rejection even if a future change to
  // rerenderAll() (or one of its callees) introduces a stray throw.
  //
  // `editRange` passes straight through to rerenderAll(). Callers
  // with a real committed op compute it there and pass it; the 3 no-op call
  // sites (restore()'s rangeMode exit, the per-li unsupported-format
  // refusal, and commitListStructure()'s no-range exit) pass nothing, which
  // falls back to a full re-render by contract — patch can only compare
  // renderer output, never DOM the user has already touched.
  //
  // v3.13.1 T1: every render is also a "commit in flight" for the input guard
  // below — see `commitFlight`. A render that lands re-points every held
  // entry's tag at the surface that now holds the same source.
  async function safeRerenderAll(editRange) {
    const blocksBefore = docState.blocks;
    let lineMap = pageState.pendingFlightLineMap;
    pageState.pendingFlightLineMap = null;
    // v3.15.0 T10 (R28): a map taken before another commit changed the number
    // of lines (retryPendingStructure()'s `atLength`) is not trusted.
    if (lineMap && lineMap.atLength !== undefined && lineMap.atLength !== docState.lines.length) lineMap = null;
    beginCommitFlight();
    let ok = false;
    try {
      ok = await rerenderAll(editRange);
      return ok;
    } catch (e) {
      showUnexpectedFailure(e);
      return false;
    } finally {
      // v3.15.0 T9 (D21): a superseded render is neither: it replaced no
      // surface, so there is nothing to re-anchor, and the newer render's own
      // flight re-anchors and places focus, so nothing is pinned either.
      if (ok === RENDER_SUPERSEDED) { /* the newer render does both */ }
      else if (ok) reanchorFlightBuffer(blocksBefore, editRange, lineMap);
      // A failed render: nothing places focus afterwards (commitListStructure()
      // skips its focusBlockAtLine(), and a failed blur-commit refocuses the
      // block it could not commit), so the opening run replays where it was
      // typed. Measured before round 3: edit A, click B@5, `ZZ`, render 500 —
      // `ZZ` went to the start of A.
      else pinFirstFlightRun(null);
      // R79: once no render is out, whatever this one's outcome. Scheduled
      // before the flight ends, so it runs after the caller's own rollback (a
      // continuation of this await) and before held keys replay.
      if (renderState.inFlight === 0 && !renderState.reconciling) setTimeout(reconcileScreen, 0);
      endCommitFlight();
    }
  }

  return {
    rerenderAll, safeRerenderAll,
  };
}

return { create };

});
