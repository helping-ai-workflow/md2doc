'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageDrawioRefresh` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageDrawioRefresh = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// A draw.io or Visio file the document shows has changed on disk: its drawing is replaced by a
// fresh one, with the reader left on the same page of it. Runs on the heartbeat of
// server-link.js, so it waits for whatever the user is doing instead of ending it.
//
// Render state: drawnParts, setPart.
// State read: gutterMenuBlockEl, tePointer, blockDragState, toolbarMenuEl.
// State written: nothing.
// Document: blocks, lines.
// Gives: flushDrawioNotice, refreshStaleDrawio, drawioAckPending.

// v3.4.0 batch2 Task 6 fix round 1 (review F6) — which page of a re-baked
// multi-page drawio box the reader should land on, and whether we are
// entitled to tell them their page is gone.
//
// Page names are NOT identities. lib/drawio.js's pageNamesOf() pushes '' for
// any <diagram> with no name attribute (normal in hand-written and
// tool-exported files) and nothing de-duplicates the list, so the old
// `newNames.indexOf(keepName)` had two opposite failure modes on perfectly
// ordinary input: an all-unnamed file always resolved to index 0, silently
// moving the reader back to page 1 with no banner; and a `keepName` of null
// (nothing identifiable was open) resolved to -1, raising a banner claiming
// a deletion that never happened. A false banner is worse than no banner —
// it is what teaches a user to ignore the true one.
//
// So: use the name only where the name IS an identity (non-empty AND unique
// in the old list), fall back to position otherwise, and claim deletion only
// where it is actually established — a once-unique name that is now absent,
// or a position the document no longer reaches.
//
// `gone: false` with a moved `landOn` is not silence: the caller lands the
// reader on a page that is genuinely the same one (renumbered by a reorder),
// which is the outcome Ruling B2-P1's "page still there" branch describes.
function resolveDrawioLanding(oldNames, activeIdx, newNames) {
  const olds = Array.isArray(oldNames) ? oldNames : [];
  const news = Array.isArray(newNames) ? newNames : [];
  if (news.length === 0) return { landOn: 0, gone: false };
  // Nothing identifiable was open (no visible .drawio-page, or an index the
  // old name list never had). We know nothing, so we claim nothing.
  if (!(activeIdx >= 0) || activeIdx >= olds.length) return { landOn: 0, gone: false };
  const name = olds[activeIdx];
  let oldCount = 0;
  for (let i = 0; i < olds.length; i++) if (olds[i] === name) oldCount++;
  if (name !== '' && oldCount === 1) {
    const hits = [];
    for (let i = 0; i < news.length; i++) if (news[i] === name) hits.push(i);
    // Exactly one match: a rename-free reorder, resolved exactly.
    // More than one: the name stopped being an identity between the two
    // bakes — land on the first bearer, but do NOT claim a deletion we
    // cannot establish.
    if (hits.length > 0) return { landOn: hits[0], gone: false };
    return { landOn: 0, gone: true };
  }
  // Empty or duplicated name: position is the only sound identity left.
  if (activeIdx < news.length) return { landOn: activeIdx, gone: false };
  return { landOn: 0, gone: true };
}

function create(page) {
  const {
    pageState, renderState, ED, docState, contentEl, banners, showNotice, domMatchesLastRender, armEditables,
    closeGutterMenu, colInsertBubble, rowInsertBubble, tableEdge, teEdgeMenu, rowGrip, colGrip,
    hideTableEdgeMenu, hideTableGrips, hideSheetToolbar, sheetToolbarIsIn,
  } = page;

  // v3.4.0 batch2 Task 6 (Ruling B2-2) — background refresh for a referenced
  // `.drawio`/`.xml` file that changed on disk, triggered by the ping loop
  // (server-link.js) seeing `{stale:true}`.
  //
  // Deliberately NOT rerenderAll(): that function carries edit-commit
  // semantics nobody asked for here (dropDiscardedBurst/dropDiscardedRawEdit,
  // the swallowed-fence banner, `pendingSelectionRange` consumption) — this
  // only ever touches blocks whose OWN baked diagram actually differs, never
  // reassigns `blocks`/`lines` (the source text did not change, only a
  // referenced file's bytes did), and never moves focus out of an editor.
  //
  // ── Fix round 2 (re-review G1): ONE criterion for "is there a diagram here"
  //
  // The first cut asked two different questions. The pre-fetch guard asked the
  // DOM (`querySelector('.drawio')`); the per-block loop asked a text regex
  // over the part strings. They disagree on a block whose rendered markup
  // merely CONTAINS the literal — a fenced code block or a table cell
  // documenting this very feature, which this repo's own docs plausibly hold.
  // Three consequences, all of them real:
  //   * a fenced code block selected as a diagram block and was replaced
  //     wholesale on every re-bake (G3),
  //   * the pre-fetch guard could not see a bail the loop would take, so with
  //     F2's retry in place the caret resting in that code block cost a full
  //     /api/render — headless Chromium, every page of every referenced
  //     diagram — every 10 seconds, forever, with the diagram never updating,
  //   * and because the bootstrap seed is the HTML parser's re-serialisation
  //     rather than the server's own strings, the cheap equality of
  //     one part with the drawn one never fired on an unedited tab, so ONE external
  //     write re-swapped EVERY diagram block on the page (G4).
  //
  // Both sides now ask the same question, and it is the structural one: does
  // this markup contain a real element with class `drawio`? The old side reads
  // the live node; the new side parses the part and reads that. Text that
  // merely quotes the markup parses to a text node inside <code> and is not
  // selected by anything. DRAWIO_TEXT_HINT survives only as a cheap SUPERSET
  // prefilter so the parse is skipped for the overwhelming majority of blocks
  // — it never decides anything on its own.
  //
  // And "did it actually change" is answered by a fingerprint of the baked
  // diagram taken through the SAME parser on both sides (so the seed's
  // non-byte-identity cannot leak in), deliberately ignoring `hidden` — that
  // is the reader's page selection, not part of the bake.
  const DRAWIO_TEXT_HINT = /class="[^"]*\bdrawio\b/;
  const DRAWIO_FP_SEP = '\u0000';

  // Fix round 3 (re-review2 H2): ALL of them, not the first.
  // `![a](a.drawio) ![b](b.drawio)` on one markdown line is ONE block holding
  // TWO `.drawio` boxes — verified by render, and a table row of diagrams does
  // the same. Round 2 compared only `querySelector('.drawio')`, so a change to
  // the SECOND file left the comparison equal, the loop `continue`d, `applied`
  // stayed true, the tab ACKED, and the server advanced its baseline past an
  // update the DOM never took: silent, permanent, and exactly the invariant
  // F2 exists to hold. Everything below therefore works on the whole list.
  function drawioBoxesIn(node) {
    return (node && node.querySelectorAll)
      ? Array.prototype.slice.call(node.querySelectorAll('.drawio'))
      : [];
  }
  function drawioBoxIn(node) {
    return (node && node.querySelector) ? node.querySelector('.drawio') : null;
  }
  function parsePartMarkup(part) {
    const t = document.createElement('template');
    t.innerHTML = part;
    return t;
  }
  // Fix round 3 (re-review2 H3): the reader's annotation feature mutates the
  // live `.drawio-page` IN PLACE — `annoSyncInline()` (lib/md2doc.js) wraps the
  // visible <svg> in `<span class="anno-inline-wrap">` and appends an
  // `<svg class="anno-inline">` overlay beside it, and the wrap is never
  // removed again. The fresh parse of a part never carries either, so an
  // annotated diagram could NEVER fingerprint equal, and G4's whole point —
  // "a write to a.drawio must not touch the block holding b.drawio" — failed
  // for exactly the blocks carrying the reader's own work.
  //
  // Normalising undoes the wrap on a CLONE so the comparison sees the bake
  // again. MEASURED: normalising an annotated page yields a string byte-equal
  // to an unannotated page baked from the same file (1170 chars vs 2171 raw).
  // The clone only happens when the cheap `querySelector` says there is
  // something to undo, so an unannotated document pays one selector per page.
  function drawioPageMarkup(pageEl) {
    if (!pageEl.querySelector('.anno-inline-wrap')) return pageEl.innerHTML;
    const c = pageEl.cloneNode(true);
    Array.prototype.forEach.call(c.querySelectorAll('svg.anno-inline'),
      function (o) { if (o.parentNode) o.parentNode.removeChild(o); });
    Array.prototype.forEach.call(c.querySelectorAll('.anno-inline-wrap'),
      function (w) {
        const parent = w.parentNode;
        if (!parent) return;
        while (w.firstChild) parent.insertBefore(w.firstChild, w);
        parent.removeChild(w);
      });
    return c.innerHTML;
  }
  // Identity of what was BAKED into one `.drawio` box. `hidden` is excluded on
  // purpose (page selection is view state this function must not react to),
  // and so is the page-navigation node the init hook appends — it is a child
  // of the box, never of a `.drawio-page`. A failed bake has no pages, so its
  // rendered error text is its identity instead.
  function drawioFingerprint(box) {
    if (!box) return null;
    const pages = box.querySelectorAll('.drawio-page');
    if (!pages.length) return 'raw' + DRAWIO_FP_SEP + box.innerHTML;
    const out = ['pages' + DRAWIO_FP_SEP + (box.getAttribute('data-drawio-pages') || '')];
    for (let i = 0; i < pages.length; i++) out.push(drawioPageMarkup(pages[i]));
    return out.join(DRAWIO_FP_SEP);
  }
  // Identity of every diagram in one block. The count leads, so a block that
  // gained or lost a box can never collide with one that did not.
  function drawioBlockFingerprint(boxes) {
    const out = [String(boxes.length)];
    for (let i = 0; i < boxes.length; i++) out.push(drawioFingerprint(boxes[i]));
    return out.join(DRAWIO_FP_SEP + DRAWIO_FP_SEP);
  }

  let drawioRefreshInFlight = false;
  // Fix round 1 (review F2): the token from the last refresh that ACTUALLY
  // landed in the DOM, to be handed back on the next heartbeat. The server
  // advances that tab's staleness baseline on this and on nothing else, so
  // every bail path below — by simply not setting it — is genuinely retried
  // on the next tick instead of losing the change for the rest of the
  // session.
  let drawioAckPending = null;

  // ── Fix round 2 (re-review G1b): a persistent bail must not cost a bake ──
  //
  // The three pre-fetch bails below make the long-lived conditions free, and
  // G1a removes the one post-fetch bail whose condition the pre-fetch side
  // could not see. What this backs up is everything that cannot be enumerated
  // in advance: /api/render answering 500 deterministically, a server whose
  // ref list flaps between two tabs, a future bail nobody thought about here.
  // Any of those would otherwise re-issue a full render + Chromium bake on
  // every 10s beat for the life of the session.
  //
  // Only a bail that already PAID for a fetch counts. A pre-fetch bail is free
  // and must stay instant, or a reader who simply rested their caret in a
  // diagram block would be punished with minutes of latency once they moved.
  //
  // The update is delayed, never dropped: the server keeps re-reporting the
  // same staleness (F2's invariant is untouched), and the next attempt after
  // the blocking condition clears applies it. DOWNSIDE, stated plainly: after
  // a run of paid bails, a refresh that WOULD now succeed can wait up to
  // DRAWIO_BACKOFF_CAP_MS before it is tried. That is the price of bounding
  // the bake rate to once per that interval instead of once per beat.
  const DRAWIO_BACKOFF_BASE_MS = 10000;
  const DRAWIO_BACKOFF_CAP_MS = 160000;
  const DRAWIO_FETCH_TIMEOUT_MS = 120000;
  let drawioBailStreak = 0;
  let drawioNextAttemptAt = 0;

  // Fix round 2 (re-review G6): the deferred notice now carries the moment it
  // was raised. A banner that surfaces minutes late describes a landing the
  // reader has long since navigated away from — worse than no banner, and the
  // same "teaches the user to ignore it" failure F6 was about.
  const DRAWIO_NOTICE_TTL_MS = 60000;
  // Fix round 1 (review F5): a notice this background path wants to show but
  // must not show YET. showBanner() is destructive by construction — its
  // first statement removes whatever banner is up — and every other caller in
  // this file is a response to a user gesture. This one fires from a timer,
  // and the banner it would remove can be the disk-conflict one, which is the
  // user's only route to resolving a conflict on the one data-safety-critical
  // path this editor has (it carries the Reload button). So the notice waits
  // for an empty slot instead of taking one.
  let drawioDeferredNotice = null;
  // showBanner() also tears down these four overlays unconditionally. That is
  // right for a gesture-driven caller and wrong for a timer: firing it while
  // the reader has a grip, an insert bubble, the table edge menu or the H▾
  // dropdown open closes it under them at a moment nothing on screen
  // explains. So the flush waits for those too (re-review G6).
  function noticeTeardownWouldDisrupt() {
    if (pageState.toolbarMenuEl) return true;
    if (teEdgeMenu && !teEdgeMenu.hidden) return true;
    if (rowGrip && !rowGrip.hidden) return true;
    if (colGrip && !colGrip.hidden) return true;
    if (rowInsertBubble && !rowInsertBubble.hidden) return true;
    if (colInsertBubble && !colInsertBubble.hidden) return true;
    return false;
  }
  function noteDrawioNotice(message) {
    if (banners.activeBanner || noticeTeardownWouldDisrupt()) {
      drawioDeferredNotice = { message: message, at: Date.now() };
      return;
    }
    drawioDeferredNotice = null;
    showNotice(message);
  }
  function flushDrawioNotice() {
    if (!drawioDeferredNotice) return;
    if (Date.now() - drawioDeferredNotice.at > DRAWIO_NOTICE_TTL_MS) {
      drawioDeferredNotice = null;   // stale: it no longer describes the page
      return;
    }
    if (banners.activeBanner || noticeTeardownWouldDisrupt()) return;
    const m = drawioDeferredNotice.message;
    drawioDeferredNotice = null;
    showNotice(m);
  }
  const DRAWIO_PAGE_GONE_MSG =
    '目前檢視的 drawio 分頁已不存在（可能已刪除或改名），已切回第一頁。';
  // Fix round 3 (re-review2 H3 / Q1 ruling). Annotations are reading-session
  // scratch — lib/md2doc.js keeps them in a WeakMap keyed by the source node
  // and says so ("In-memory only — gone on reload"; nothing writes them to
  // localStorage or to disk) — but they are still the reader's own work, and
  // a re-bake changes the geometry they were drawn over, so carrying them
  // across would place marks on shapes that moved. They are dropped, and the
  // reader is told which diagram lost them and why.
  const DRAWIO_ANNO_DROPPED_MSG =
    '這張 drawio 圖在磁碟上被改過，已重新繪製；畫在舊版上的註記無法對應到新的圖形，已移除。';

  // What "never yank focus out from under the user" actually has to mean here.
  //
  // An EDITING SURFACE — a contenteditable, a raw-source textarea, an input —
  // is something the user is working IN; replacing the node under it destroys
  // work in progress and is never acceptable for a refresh nobody asked for.
  // Anything else that merely happens to hold focus is not: MEASURED — a
  // click on the multi-page navigation leaves that <button> as
  // document.activeElement, and it sits inside the very block a re-bake
  // replaces. Treating that as "the user is busy here" means the reader who
  // just picked a page, alt-tabbed to Draw.io and edited the file comes back
  // to a diagram that (with fix round 1's retry in place) refuses to update
  // for the whole session instead of losing the update once. So the guard is
  // scoped to surfaces, and a focused non-surface is allowed to be replaced.
  function focusIsEditingSurface(node) {
    if (!node) return false;
    if (node.isContentEditable) return true;
    const tag = node.tagName;
    return tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT';
  }

  // Is the user editing inside a block that carries a diagram we may be about
  // to replace? Checked BEFORE the fetch as well as per block after it: with
  // F2's retry in place an unconditional fetch would otherwise re-run a full
  // headless-Chromium bake every 10 seconds for as long as that editor stays
  // open. G1a is what makes this pre-check and the per-block skip agree: both
  // now ask drawioBoxIn() about the same live node.
  function drawioBlockHoldsEditingFocus() {
    const ae = document.activeElement;
    if (!ae || !contentEl.contains(ae)) return false;
    if (!focusIsEditingSurface(ae)) return false;
    const kids = contentEl.children;
    for (let i = 0; i < kids.length; i++) {
      if (!kids[i].contains(ae)) continue;
      return !!drawioBoxIn(kids[i]);
    }
    return false;
  }

  async function refreshStaleDrawio(token) {
    if (drawioRefreshInFlight) return;
    // Review question Q2 / G1b: the cheap "there is nothing on screen this
    // could possibly change" and "the user is in the middle of something"
    // answers are given BEFORE the fetch, so a condition that can hold
    // indefinitely never costs a bake. None of them acks — nothing was
    // applied, so the next tick must ask again.
    if (!contentEl.querySelector('.drawio')) return;
    if (!domMatchesLastRender()) return;
    if (drawioBlockHoldsEditingFocus()) return;
    // Fix round 2 (re-review G7): a block drag in flight addresses every block
    // by ordinal across .content. applyPatch()/applyFullRender() cancel it
    // because they are gesture-driven and the gesture is already over; a
    // background timer has no such licence, so it waits the drag out instead.
    // Free and self-clearing — a drag is a pointer gesture, it cannot last.
    if (pageState.blockDragState) return;
    // Fix round 3 (re-review2 H1): a `.drawio` inside a table cell makes the
    // whole TABLE block replaceable by this path (verified by render — round
    // 2's report claimed the opposite). A live row/column pointer gesture
    // addresses rows and cells inside that table, so the refresh waits it out
    // rather than cancelling it from a timer — the same construction, and the
    // same reasoning, as `blockDragState` just above.
    if (pageState.tePointer) return;
    if (Date.now() < drawioNextAttemptAt) return;
    drawioRefreshInFlight = true;
    // Fix round 2 (re-review G8): without a deadline, one request that never
    // settles (a server wedged inside a bake — bakeDrawioSvg() has no
    // per-page timeout of its own) leaves this flag true forever, every later
    // {stale:true} returns at the line above, and the whole feature is
    // silently and permanently dead until the user reloads, with no signal at
    // all. An abort turns that into an ordinary paid bail: backed off, retried.
    const ctl = (typeof AbortController === 'function') ? new AbortController() : null;
    const abortTimer = ctl
      ? setTimeout(function () { try { ctl.abort(); } catch (e) { /* already settled */ } },
                   DRAWIO_FETCH_TIMEOUT_MS)
      : null;
    let paidForAFetch = false;
    let acked = false;
    try {
      const startContent = docState.lines.join('\n');
      let res;
      paidForAFetch = true;
      try {
        const init = {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ fileId: ED.fileId, content: startContent }),
        };
        if (ctl) init.signal = ctl.signal;
        res = await fetch('/api/render', init);
      } catch (e) { return; }
      if (!res.ok) return;
      let j;
      try { j = await res.json(); } catch (e) { return; }
      if (!Array.isArray(j.parts) || !Array.isArray(j.blocks)) return;
      // A real edit may have landed (and its own rerenderAll() already read
      // the file fresh) while this request was in flight — `lines` no
      // longer matches what this response was computed from, so there is
      // nothing left to apply; the document already shows current content.
      if (docState.lines.join('\n') !== startContent) return;
      if (!Array.isArray(renderState.drawnParts) || renderState.drawnParts.length !== j.parts.length ||
          !Array.isArray(docState.blocks) || docState.blocks.length !== j.blocks.length) return;
      // Same precondition applyPatch()'s own plan requires (see
      // domMatchesLastRender()'s comment): several list gestures mutate
      // .content's child list directly, between renders, without going
      // through a commit yet. If the DOM does not positionally match
      // the drawn parts right now, a mid-gesture edit is in flight — bail rather
      // than swap the wrong child. Re-read after the await, because the
      // pre-fetch check above cannot speak for the time the render took; same
      // for the block drag.
      if (!domMatchesLastRender()) return;
      if (pageState.blockDragState) return;
      if (pageState.tePointer) return;
      // Every block this refresh was responsible for has to land before the
      // server is told the tab is up to date. One skipped block means the
      // user is still looking at stale bytes, which is exactly the state F2
      // says must keep being retried.
      let applied = true;
      for (let i = 0; i < j.parts.length; i++) {
        const el = contentEl.children[i];
        const oldBoxes = drawioBoxesIn(el);
        // The prefilter is a superset test and decides nothing: it only says
        // "parsing this part might be worth it".
        if (!oldBoxes.length && !DRAWIO_TEXT_HINT.test(j.parts[i])) continue;
        const tpl = parsePartMarkup(j.parts[i]);
        const newBoxes = drawioBoxesIn(tpl.content);
        // Neither side holds a real diagram — the hint matched text that only
        // quotes this markup (a fenced code block, a table cell). Not a
        // candidate for anything, by either criterion.
        if (!oldBoxes.length && !newBoxes.length) continue;
        // Every diagram in the block is compared, and the bake is identical:
        // nothing to do. This is what keeps one external write from re-swapping
        // every OTHER diagram on the page (G4) — while H2 is why it has to be
        // every box and not just the first.
        if (drawioBlockFingerprint(oldBoxes) === drawioBlockFingerprint(newBoxes)) {
          // v3.42.0: the same drawing, but the file's other pages changed: only
          // the 分頁 menu's list moves (a swap would drop the reader's marks).
          oldBoxes.forEach((box, k) => {
            const list = newBoxes[k].getAttribute('data-ed-sheets');
            if (list === null || list === box.getAttribute('data-ed-sheets')) return;
            box.setAttribute('data-ed-sheets', list);
            renderState.setPart(i, j.parts[i]);
            if (sheetToolbarIsIn(box)) hideSheetToolbar();
          });
          continue;
        }

        if (!el) { applied = false; continue; }
        // Never destroy an editor the user has open in this block — see
        // focusIsEditingSurface() for why it is surfaces and not "anything
        // focused". Not applied, so not acked: the next tick tries again, and
        // because the pre-fetch guard asks drawioBoxIn() about the same live
        // node, that next tick bails BEFORE paying for a render.
        if (el.contains(document.activeElement) && focusIsEditingSurface(document.activeElement)) {
          applied = false; continue;
        }
        // Fix round 2 (re-review G7): `gutterMenu` is ONE shared node,
        // appended as a CHILD of whichever block it is open for (v3.15.0 T2
        // retired the ＋ menu that shared the idiom). Replacing that block
        // detaches the singleton with no close path run, leaving
        // `gutterMenuBlockEl` pointing at a node no future click can reach — the exact hazard
        // applyPatch()/applyFullRender() call closeGutterMenu() for. Scoped to the
        // block actually being replaced rather than called unconditionally
        // the way those two do, and the reason is the one F5 turns on: they
        // run on a user gesture that is already over, this runs on a 10s
        // timer, and closing a menu the reader has open on an UNRELATED block
        // would be a fresh instance of exactly the defect F5 closed.
        if (pageState.gutterMenuBlockEl === el) closeGutterMenu();
        // Fix round 3 (re-review2 H1). Round 2's report said 「一個 drawio 區塊
        // 永遠不是表格」 and refused the table resets on that basis. The claim is
        // FALSE — rendering `| ![d](d.drawio) | x |` yields a
        // `data-block-type="table"` block whose first cell holds the box, so
        // this path really can replace a whole table. The grips and the edge
        // menu live on document.body, so the swap does not detach them: they
        // stay visibly floating while `teMenuTableEl` / `teMenuRowEl` /
        // `gripRowTableEl` / `gripRowEl` / `gripColTableEl` point into a tree
        // nothing can reach. Scoped exactly like the two menus above, and for
        // the same reason. (A live row/column POINTER gesture is not handled
        // here at all — `if (tePointer) return;` above waits it out rather
        // than killing it from a timer, the same construction `blockDragState`
        // uses. The insert bubbles hold no element reference of their own —
        // hideTableInsertBubbles() only flips two `hidden` flags — so nothing
        // of theirs can dangle; the next mousemove re-derives them.)
        if ((tableEdge.teMenuTableEl && el.contains(tableEdge.teMenuTableEl)) ||
            (tableEdge.teMenuRowEl && el.contains(tableEdge.teMenuRowEl))) hideTableEdgeMenu();
        if ((tableEdge.gripRowTableEl && el.contains(tableEdge.gripRowTableEl)) ||
            (tableEdge.gripRowEl && el.contains(tableEdge.gripRowEl)) ||
            (tableEdge.gripColTableEl && el.contains(tableEdge.gripColTableEl))) hideTableGrips();
        // A non-surface node inside this block (the roving-tabindex holder of
        // a block selection, a page button just clicked) is about to stop
        // existing. Put focus back on the block wrapper afterwards when the
        // wrapper is a legitimate focus holder, so a keyboard user keeps
        // their place instead of being dropped at <body>.
        const refocusWrapper = el.contains(document.activeElement) && el.hasAttribute('tabindex');

        // Ruling B2-2 (c): preserve the reader's currently-open page across
        // the swap, falling back to the first page with a visible banner when
        // it genuinely no longer exists. resolveDrawioLanding() (at the top
        // of this file, unit-tested) owns the "is a page name an identity
        // here at all" question — see its comment.
        //
        // Fix round 3 (re-review2 H2, second half): captured for EVERY box in
        // the block, not just the first, so a second multi-page diagram in one
        // block keeps the reader's page too.
        const oldLandings = oldBoxes.map(function (box) {
          if (!box.hasAttribute('data-drawio-pages')) return null;
          let names = [];
          try { names = JSON.parse(atob(box.getAttribute('data-drawio-pages') || '')); }
          catch (e2) { names = []; }
          if (!Array.isArray(names) || names.length < 2) return null;
          const pages = box.querySelectorAll('.drawio-page');
          const activePage = box.querySelector('.drawio-page:not([hidden])');
          return {
            names: names,
            activeIdx: activePage ? Array.prototype.indexOf.call(pages, activePage) : -1,
          };
        });

        // Fix round 3 (re-review2 H3, Q1 ruling). The reader's annotations are
        // drawn INTO this block's `.drawio-page` and cannot be carried onto a
        // re-baked diagram whose geometry is different — but dropping the
        // user's own work silently is not something this codebase does. The
        // unrelated-write case never reaches here at all (drawioPageMarkup()
        // normalises the annotation subtree out of the fingerprint, so such a
        // block compares equal and is not swapped); what is left is the case
        // where the annotated diagram's OWN bytes changed, and that one is
        // told. Same principle as B2-P1: the two outcomes must not both be
        // silent.
        const hadAnnotations = !!(el.querySelector && el.querySelector('.anno-inline-wrap'));

        const fresh = tpl.content.firstElementChild;
        if (!fresh) { applied = false; continue; }
        armEditables(tpl.content);
        // Best-effort carry-over of the wrapper's own visual state. Never
        // reaches into blockSelection / applySelectionClasses() here — that
        // call also moves focus, which a background refresh must never do.
        if (el.classList.contains('ed-selected')) fresh.classList.add('ed-selected');
        if (el.hasAttribute('tabindex')) fresh.setAttribute('tabindex', el.getAttribute('tabindex'));

        el.replaceWith(fresh);
        renderState.setPart(i, j.parts[i]);
        // preventScroll: this is a background refresh — .focus()'s default
        // scroll-into-view would yank the reader's viewport to a block they
        // merely left focused before scrolling away.
        if (refocusWrapper && fresh.focus) fresh.focus({ preventScroll: true });
        if (hadAnnotations) noteDrawioNotice(DRAWIO_ANNO_DROPPED_MSG);

        // Fix round 1 (review F5 second half): the page landing and its
        // notice happen whether or not the page-navigation hook exists.
        // They used to sit INSIDE the hook check, so a document that was
        // single-page when the tab opened (the hook is gated on that, by a
        // byte-exact guard test) lost the page preservation AND the
        // "your page is gone" notice together — both branches of Ruling
        // B2-P1 going silent at once. Only the navigation rebuild itself
        // genuinely depends on the hook.
        if (window.__md2docInitDrawioSheetBar) {
          try { window.__md2docInitDrawioSheetBar(fresh); } catch (e4) { /* navigation only */ }
        }
        const freshBoxes = drawioBoxesIn(fresh);
        // Align old boxes to new ones BY POSITION, and only when the block
        // still holds the same number of diagrams. A block whose box count
        // changed has had one reference stop (or start) being bakeable, and
        // position no longer identifies anything — landing every box on the
        // baked default is then the only answer we can stand behind. Claiming
        // a page deletion there would be the same false-banner mistake F6 was
        // about, so that case is deliberately quiet.
        if (freshBoxes.length !== oldBoxes.length) continue;
        for (let b = 0; b < freshBoxes.length; b++) {
          const prev = oldLandings[b];
          if (!prev) continue;                       // was not a multi-page box
          const box = freshBoxes[b];
          if (!box.hasAttribute('data-drawio-pages')) continue;
          let newNames = [];
          try { newNames = JSON.parse(atob(box.getAttribute('data-drawio-pages') || '')); }
          catch (e3) { newNames = []; }
          if (!Array.isArray(newNames)) newNames = [];
          const newPages = box.querySelectorAll('.drawio-page');
          const landing = resolveDrawioLanding(prev.names, prev.activeIdx, newNames);
          // Review Q1: clamp. `data-drawio-pages` and the .drawio-page children
          // are emitted together by lib/md2doc.js so they cannot disagree
          // today, but an out-of-range index here hides EVERY page and paints a
          // blank box — one line is cheaper than that failure.
          let landOn = landing.landOn;
          if (!(landOn >= 0) || landOn >= newPages.length) landOn = 0;
          for (let p = 0; p < newPages.length; p++) newPages[p].hidden = p !== landOn;
          const bar = box.querySelector('.drawio-sheetbar');
          if (bar) {
            bar.querySelectorAll('button').forEach(function (btn, bidx) {
              btn.setAttribute('aria-pressed', bidx === landOn ? 'true' : 'false');
            });
          }
          if (landing.gone) noteDrawioNotice(DRAWIO_PAGE_GONE_MSG);
        }
      }
      if (applied && typeof token === 'string' && token !== '') {
        drawioAckPending = token;
        acked = true;
      }
    } finally {
      if (abortTimer) clearTimeout(abortTimer);
      drawioRefreshInFlight = false;
      if (acked) {
        drawioBailStreak = 0;
        drawioNextAttemptAt = 0;
      } else if (paidForAFetch) {
        drawioBailStreak += 1;
        const wait = Math.min(DRAWIO_BACKOFF_BASE_MS * Math.pow(2, drawioBailStreak),
                              DRAWIO_BACKOFF_CAP_MS);
        drawioNextAttemptAt = Date.now() + wait;
      }
    }
  }

  return {
    flushDrawioNotice, refreshStaleDrawio,
    get drawioAckPending() { return drawioAckPending; },
    set drawioAckPending(v) { drawioAckPending = v; },
  };
}

return { create, resolveDrawioLanding };

});
