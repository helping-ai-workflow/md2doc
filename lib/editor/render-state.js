'use strict';
// What the edit page knows about its own drawing, in one place: what is on the
// screen, which /api/render requests are out, and the redraw owed when the
// screen may not be the document. client.js and lib/editor/page/*.js read it
// from here (docs/claude/editor-modules.md, "The screen"). Pure: loads in node,
// no DOM (test/render-state.test.js); the document itself is doc-state.js.
// Injected ahead of client.js as `window.md2docRenderState`; interpolated raw
// into a <script> tag, so it must never contain a closing script tag.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docRenderState = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  // `opened` is the page as the server sent it, which counts as a render:
  // { lines, parts, unclosed }. There is no setter: a change is one of the named
  // actions below, and a new kind of change is a new action here with its test.
  // The arrays are handed out as they are and nobody may write in one; the tests
  // freeze them (test/tools/frozen-client.js).
  function create(opened) {

    // ── what is on the screen ──
    //   drawn.parts    a string of HTML for each block, as last drawn: what the next
    //                  patch is worked out against.
    //   drawn.seeded   they were read back from the page at the open. That is the
    //                  parser's own spelling (`hidden` is `hidden=""`), not the
    //                  server's string: good for which block is where, never for
    //                  patchmap(), which compares the strings. So the first commit
    //                  after a page load is always a full render.
    let drawn = { parts: opened.parts, seeded: true };
    let drawnLines = opened.lines;          // the document's lines when the last render landed
    let drawnUnclosed = opened.unclosed;    // that document ended in a fence nobody closed
    let drawnContent = opened.lines.join('\n');   // the text the last render was asked for
    let drawnSeq = 0;                       // and the number of its request
    let depthAtLanding = 0;                 // the undo steps there were when it landed
    // Since the last render landed: an answer was dropped for a newer one (what its
    // gesture did to the page itself may still be there), and the texts of the dropped
    // answers that were failures. The newer render decides for them (reconcileScreen()).
    let droppedSince = false;
    const droppedFailures = new Set();

    // ── the requests ──
    let askedSeq = 0;      // the number of the newest request
    let inFlight = 0;      // asked and not yet answered
    let base = null;       // { render, r }: the last answer, which the next request names

    // ── the screen drawn again because it may not be the document ──
    //   reconciling        from the moment that redraw is decided. Not the same as
    //                      `reconcilePromise !== null`: the redraw runs a stretch at once, and
    //                      asks for its render there, before there is a promise to hold.
    //   nextIsReconcile    the next request is that redraw's
    //   reconcileOwed      it failed: the screen still is not the document, and nothing
    //                      may be committed against it until one lands
    //   reconcileEpoch     how many landed. A block noted before one was read off a
    //                      screen the block map did not describe: it is not looked up after.
    //   carry              typing a block held when a redraw that then failed started
    //   captured           the raw box and the focus, taken as the redraw is put on the page
    let reconciling = false;
    let reconcilePromise = null;
    let nextIsReconcile = false;
    let reconcileOwed = false;
    let reconcileEpoch = 0;
    let carry = null;
    let captured = null;

    // ── a request goes out, its answer comes back ──
    // request() answers its number. answered() is for any answer, and for none.
    function request() { inFlight++; return ++askedSeq; }
    function answered() { inFlight--; }
    // The answer to request `seq` for `content` is not put on the page: the document
    // moved on. An answer older than the render on the screen leaves no trace: that
    // render was asked for after it and has decided already.
    function dropped(seq, content, failed) {
      if (seq <= drawnSeq) return;
      droppedSince = true;
      if (failed) droppedFailures.add(content);
    }

    // ── the answer the next request names as its base (render-delta.js) ──
    // Only a newer one replaces it: two answers can land in either order. `snapshot`
    // is called for that one only, a copy the page never applies or writes in.
    function adoptBase(render, snapshot) {
      if (base && base.render >= render) return;
      base = { render, r: snapshot() };
    }
    function forgetBase() { base = null; }

    // ── a render is put on the page ──
    // drawParts() comes before the page is touched: writing it takes the focus
    // out of an open editor, and what that sets off runs inside the write and must
    // find the new parts. The answer is what undrawParts() needs when putting them
    // on the page threw.
    function drawParts(parts) {
      const before = drawn;
      drawn = { parts, seeded: false };
      return before;
    }
    function undrawParts(before) { drawn = before; }
    // One block's drawing replaced outside a render (a draw.io file changed on disk).
    function setPart(i, html) {
      const parts = drawn.parts.slice();
      parts[i] = html;
      drawn = { parts, seeded: drawn.seeded };
    }
    // It is on the page. `lines` is the document it shows, `depth` its undo steps:
    // nothing dropped before this is owed a drawing.
    function landed(now) {
      drawnLines = now.lines;
      drawnUnclosed = now.unclosed;
      depthAtLanding = now.depth;
      droppedSince = false;
      droppedFailures.clear();
    }
    // And its scroll position and caret are back. Later than landed(), and apart from
    // it: whatever placing them sets off still reads the render before as the one shown.
    function shown(content, seq) {
      drawnContent = content;
      drawnSeq = seq;
    }

    // ── the redraw ──
    // reconcileStarts(), then reconcileRuns() with its promise once there is one;
    // the redraw's own request takes the mark; captureAtDraw() as it is put on the page;
    // reconcileSettled() when it has its answer, whatever that is; then reconcileDrew()
    // or reconcileFailed(). (An answer dropped for a newer render is neither.)
    function reconcileStarts() { reconciling = true; nextIsReconcile = true; }
    function reconcileRuns(promise) { reconcilePromise = promise; return promise; }
    function takeReconcileMark() {
      const marked = nextIsReconcile;
      nextIsReconcile = false;
      return marked;
    }
    function captureAtDraw(what) { captured = what; }
    function takeCapture() {
      const what = captured;
      captured = null;
      return what;
    }
    function reconcileSettled() { reconciling = false; reconcilePromise = null; }
    function reconcileDrew() { reconcileOwed = false; reconcileEpoch++; }
    function reconcileFailed() { reconcileOwed = true; }
    function keepCarry(typing) { carry = typing; }
    function dropCarry() { carry = null; }

    // ── questions ──
    // The answer to `seq` is older than what is on the screen.
    function isStale(seq) { return seq < drawnSeq; }
    // The page may show something else than `content`.
    function mayDiffer(content) { return droppedSince || content !== drawnContent; }
    // `content` is a text whose render failed and was dropped for a newer one, with a
    // step made since the last landing on top: that step may be taken back.
    function mayRollBack(content, depth) {
      return droppedSince && droppedFailures.has(content) && depth > depthAtLanding;
    }

    return Object.freeze({
      get drawnParts() { return drawn.parts; },
      get partsAreSeeded() { return drawn.seeded; },
      get drawnLines() { return drawnLines; },
      get drawnUnclosed() { return drawnUnclosed; },
      get drawnContent() { return drawnContent; },
      get askedSeq() { return askedSeq; },
      get inFlight() { return inFlight; },
      get base() { return base; },
      get reconciling() { return reconciling; },
      get reconcilePromise() { return reconcilePromise; },
      get reconcileOwed() { return reconcileOwed; },
      get reconcileEpoch() { return reconcileEpoch; },
      get carry() { return carry; },
      // A redraw is out or owed: the screen is not the document, so nothing is committed.
      get blocksCommits() { return reconcilePromise !== null || reconcileOwed; },
      isStale, mayDiffer, mayRollBack,
      request, answered, dropped, adoptBase, forgetBase,
      drawParts, undrawParts, setPart, landed, shown,
      reconcileStarts, reconcileRuns, takeReconcileMark, captureAtDraw, takeCapture,
      reconcileSettled, reconcileDrew, reconcileFailed, keepCarry, dropCarry,
    });
  }

  return { create };
});
