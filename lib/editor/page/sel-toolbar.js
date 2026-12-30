'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageSelToolbar` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageSelToolbar = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The bar that floats over selected text: bold, italic, strikethrough, underline, code, link.
// onSelectionChangeForToolbar() is the one selectionchange listener of an open session; who opens
// the session attaches it (startBurst(), startTableBurst() in client.js) and keeps it in
// selToolbarListener, and resetSelToolbarState() takes it off again.
//
// State read: slashMenu, slashComposing.
// State written: selToolbarEditEl.
// Gives: resetSelToolbarState, onSelectionChangeForToolbar, reselectAndReposition, applyMarkToggle,
//   paintSelToolbarMarks, selToolbar, hideSelToolbar, positionSelToolbar, tabSelectedCellEl,
//   selToolbarOffViewport, selToolbarListener.
function create(page) {
  const {
    pageState, icons, closeSlashMenu, refreshSlashMenu, wholeSelectionMark, unwrapElement,
    wrapRangeIn, trimRangeToText, overlappingMarks, extendRangeOverMarks, wrapRefusedInCode,
    snapBurstIfActive, showSelToolbarForCellRange, applyMarkToCellRange, cellRangeBurst,
    toolbarTopInset, closeLinkField, linkFieldOpen, applyLinkToggle, hideLinkCard, watchLinkCard,
    forgetDismissedLinkCard, updateToolbar,
  } = page;

  // ── Phase-2 Task 4: floating selection toolbar (bold/italic/code/link) ──
  // Shown over a non-collapsed selection INSIDE the active WYSIWYG editor's
  // content element (startBurst() and startTableBurst() in client.js attach
  // the selectionchange listener driving this per session); hidden on
  // commit/cancel/selection-collapse; never shown outside a WYSIWYG session.
  // Built once and moved via
  // document.body append/remove rather than re-created per session.
  //
  // Toggle policy (verbatim from the brief): if the ENTIRE selection lies
  // within one mark element of the target type, unwrap it (remove the
  // wrapper, keep its content in place). Otherwise wrap the selection's
  // contents in a new mark element. When the selection PARTIALLY overlaps an
  // existing mark of that type (touches it but isn't fully inside it), the
  // simplest deterministic policy — extend the selection to cover that
  // mark's full extent, then unwrap — is used instead of trying to split the
  // mark at the selection boundary.
  //
  // Marks map EXACTLY to the elements the inline serializer consumes
  // (STRONG/EM/CODE/A/DEL/U, see inline-md.js's walkChildren) — never a
  // <span>, which the serializer treats as either transparent (no
  // attributes) or unsupported (styled). No execCommand anywhere below —
  // every mutation is plain Range/Node surgery (extractContents/insertNode/
  // insertBefore).

  // Task 15: the cell whose whole contents the Tab walk selected, or null.
  // Tab now writes a full-cell selection on every press, and
  // onSelectionChangeForToolbar() below asks only "is there a non-collapsed
  // selection inside `selToolbarEditEl`" — which a Tab-made selection answers
  // yes to, so the floating .ed-seltb rose over the cell on every press.
  //
  // Keyed on the CELL ELEMENT, never on a Range. A release condition phrased
  // as "the selection went collapsed" would fire on its own during a
  // re-render: measured across a commit that took the full-render route, a
  // Range built over a cell before it neither threw nor reported itself
  // broken afterwards, while the cell it was built from did — see the probe
  // figures quoted with the release check in onSelectionChangeForToolbar().
  //
  // Released the moment the live selection stops being exactly this cell's
  // contents, which is also what keeps a HAND-MADE selection out of the
  // suppression: the boundary points written here are the cell element itself
  // at offset zero and at its child count, while a selection the user builds
  // is anchored in the text. Driven on a cell holding 'c2', a drag across it,
  // a double click, a triple click and Ctrl+A each read back a startContainer
  // of '#text', so none of them matches.
  //
  // What this cannot reach, and does not cause: a press that begins INSIDE the
  // standing selection is Chromium's own drag-the-selected-text gesture.
  // Driven straight after a Tab, it dispatched dragstart and dragend and not
  // one selectionchange, so no release condition of any shape gets a hearing —
  // the same with this suppression removed. Anything that collapses the
  // selection first (a click, an arrow key) puts an ordinary drag back, and
  // that drag releases here. Meanwhile the FIXED toolbar's inline buttons stay
  // enabled throughout: hasFormattableSelection() answers for those and knows
  // nothing about this flag, measured with B live over a suppressed selection.
  let tabSelectedCellEl = null;
  // Task 16: set when positionSelToolbar() below takes .ed-seltb down over a
  // selection that left the viewport while staying alive, and cleared when
  // the bar goes back up. Its lifetime has to reach OUTSIDE the
  // `selToolbar.parentNode` gate in onAnyScroll(), because that gate is what
  // the removal turns against the bar: with the node detached the gate
  // returns before anything can re-ask.
  //
  // Measured on a paragraph selection in a document of filler paragraphs,
  // before this flag existed — scrolled to +150 the bar followed, its top
  // moving 192 -> 42; at +1500 it was gone from the DOM; scrolled back to the
  // top it stayed gone while the selection still read non-collapsed with its
  // rect back at top 234. A synthetic selectionchange dispatched at that
  // point put the bar back at top 192, which is what says the missing state
  // was the permission to re-ask rather than a live selection.
  //
  // Opposite polarity to tabSelectedCellEl above: that flag holds the bar
  // DOWN, this one lets it back UP. Keyed on neither a cell nor a Range — the
  // defect reproduces on a paragraph, where there is no cell to key on, and
  // the re-ask reads the selection back off the document when it fires. It
  // says nothing about WHY the bar is down right now: measured after a Tab
  // walk moved on from a scrolled-away selection, it read true while Task
  // 15's suppression was what held the bar down.
  let selToolbarOffViewport = false;
  // The currently-attached onSelectionChangeForToolbar function reference (or
  // null) — kept here rather than in the session that attached it, so that a
  // render (applyRenderResult(), render-apply.js) can take it off without knowing
  // the session.
  let selToolbarListener = null;

  // Idempotent: safe to call any number of times, including when no session
  // is open (removeEventListener on a null/already-removed listener,
  // hideSelToolbar() on an already-detached node, and `= null` on an
  // already-null variable are all no-ops). This is what lets rerenderAll()
  // below reset this state UNCONDITIONALLY, the same way it already does for
  // `activeEditor` — see its call site's comment.
  function resetSelToolbarState() {
    if (selToolbarListener) {
      document.removeEventListener('selectionchange', selToolbarListener);
      selToolbarListener = null;
    }
    hideSelToolbar();
    // v3.15.0 T1: the "/" menu belongs to the same open session (a render or
    // the burst's end takes it down with the bar).
    closeSlashMenu();
    // v3.15.0 T5: so does the URL field (a render replaces the surface it
    // would act on).
    closeLinkField({ restore: false });
    hideLinkCard();
    forgetDismissedLinkCard();
    pageState.selToolbarEditEl = null;
    // Task 15: the Tab suppression is part of the same "a session is open"
    // state, so it goes down with the rest of it.
    tabSelectedCellEl = null;
    // Task 16: same reasoning — "the bar is down because it scrolled out of
    // view" is a statement about an open session's selection, and there is no
    // session left to make it about.
    selToolbarOffViewport = false;
  }

  // Shows/repositions/hides the floating selection toolbar as the selection
  // changes during an open session. selectionchange (not mouseup) is the
  // reliable signal — mouseup alone misses keyboard-driven selections
  // (Shift+arrow, Ctrl+A, …). It reads `selToolbarEditEl` fresh on every
  // firing, so ONE listener, attached ONCE per burst, keeps working for a
  // table burst too as Tab/click moves which cell is active
  // (startTableBurst() / handleTableCellFocusIn() in client.js update it).
  function onSelectionChangeForToolbar() {
    // v3.15.0 T1: the open "/" menu follows the caret (closes once it leaves
    // the query) on the same listener, not on a second one.
    // R96: not while an IME composes (wireSlashMenu()).
    if (pageState.slashMenu && !pageState.slashComposing) refreshSlashMenu();
    // v3.15.0 T5: while the URL field is up, the selection is the input's own
    // caret; the toolbar stays hidden and nothing below may act on it.
    if (linkFieldOpen()) return;
    // v3.15.0 T6: the link card follows the caret on this same listener.
    watchLinkCard();
    if (cellRangeBurst()) { showSelToolbarForCellRange(); return; }
    // v3.1.0: the fixed toolbar's five inline-format buttons enable/disable on
    // exactly the same question this listener already answers ("is there a
    // non-collapsed selection inside `selToolbarEditEl`?"), so it piggybacks
    // here instead of attaching a SECOND document-level selectionchange
    // listener.
    //
    // That is not just tidiness. test/editor-client-runtime.test.js
    // instruments document.addEventListener for this exact type and asserts
    // the live count is 1 during a session and 0 after — the property being
    // that a burst's listener is removed on rerender and never stacks. A
    // permanent second listener would not leak or stack, but it would move
    // that counter's baseline and force three numeric assertions plus a
    // waitForFunction(count === 0) to be rewritten around it, weakening a
    // leak guard to accommodate a convenience. Reusing this one keeps the
    // guard exactly as written, and is also strictly more correct: with no
    // burst open `selToolbarEditEl` is null, so `hasSelection` is false —
    // which is precisely when this listener is not attached.
    try {
      const selNow = window.getSelection();
      if (!selNow || selNow.rangeCount === 0 || selNow.isCollapsed) { hideSelToolbar(); return; }
      const range = selNow.getRangeAt(0);
      if (!pageState.selToolbarEditEl ||
          !pageState.selToolbarEditEl.contains(range.startContainer) ||
          !pageState.selToolbarEditEl.contains(range.endContainer)) {
        hideSelToolbar();
        return;
      }
      // Task 15 (T15-5): a selection the Tab walk wrote keeps this bar down.
      // Asked here, below the collapsed exit above, on purpose — focusing a
      // cell parks a collapsed selection in it a moment before the walk writes
      // the real one, and releasing on that would let the bar up again on the
      // very press this is suppressing.
      //
      // The BOUNDARY comparison is the working half: it says whether this is
      // still the Tab's own selection or one the user has since built by hand,
      // and each of its four terms was ablated on its own against a selection
      // differing in that term alone — every one of them left its own input
      // wrongly suppressed, and no other.
      //
      // The isConnected term is belt and braces, and honestly so: ablating it
      // changed no measured behaviour, because a detached cell fails the
      // boundary comparison as well. It is asked anyway because the cell
      // element is the only handle that can be asked at all — driven across a
      // commit that took the full-render route, a Range built over a cell
      // beforehand reported startContainer.isConnected true and covered the
      // empty string afterwards, while that same cell reported isConnected
      // false. A Range collapses in silence, so a release keyed on one would
      // fire during a re-render of its own accord.
      if (tabSelectedCellEl) {
        if (tabSelectedCellEl.isConnected &&
            range.startContainer === tabSelectedCellEl && range.startOffset === 0 &&
            range.endContainer === tabSelectedCellEl &&
            range.endOffset === tabSelectedCellEl.childNodes.length) {
          hideSelToolbar();
          return;
        }
        tabSelectedCellEl = null;
      }
      positionSelToolbar(range);
    } finally {
      // In a `finally` so every early return above still refreshes the bar —
      // the collapse-to-caret exits are exactly the ones that must turn the
      // mark buttons back off.
      updateToolbar();
    }
  }

  // Restores the DOM selection to `r` and repositions the toolbar over it —
  // used after every wrap/unwrap so a second click on the same (now
  // re-marked) content sees the right selection, and so the toolbar doesn't
  // wait on the async native selectionchange event to catch up.
  function reselectAndReposition(r) {
    if (!r) { hideSelToolbar(); return; }
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    positionSelToolbar(r);
  }

  // Applies the toggle policy for a plain mark type (STRONG/EM/CODE/DEL/U —
  // link has its own entry point below because it also needs a URL).
  function applyMarkToggle(tag, rootEl) {
    if (cellRangeBurst()) { applyMarkToCellRange(tag); return; }
    const root = rootEl || pageState.selToolbarEditEl;
    if (!root) return;
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    if (range.collapsed) return;
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return;

    const whole = wholeSelectionMark(range, tag, root);
    if (whole) {
      snapBurstIfActive(root, 'mark-pre');
      reselectAndReposition(unwrapElement(whole));
      snapBurstIfActive(root, 'mark');
      return;
    }
    const overlapping = overlappingMarks(range, tag, root);
    if (overlapping.length > 0) {
      snapBurstIfActive(root, 'mark-pre');
      const extended = extendRangeOverMarks(range, overlapping);
      // Re-query against the EXTENDED range: `overlapping` above was
      // computed from the original (smaller) range, and every mark the
      // extended range now fully covers must be removed.
      overlappingMarks(extended, tag, root).forEach((m) => unwrapElement(m));
      reselectAndReposition(extended);
      snapBurstIfActive(root, 'mark');
      return;
    }
    if (!trimRangeToText(range)) return;   // 全空白／collapsed 選取：no-op
    // v3.17.8 D2: judged on the TRIMMED range, as the wrap sees it. A double
    // click on a code span's last word also selects the space after it; the
    // untrimmed range then ends outside the <code>, the trim pulls it back in,
    // and the wrap landed inside the code (final review I1).
    if (wrapRefusedInCode(range, tag, root)) return;
    snapBurstIfActive(root, 'mark-pre');
    reselectAndReposition(wrapRangeIn(range, tag, root));
    snapBurstIfActive(root, 'mark');
  }

  // The .ed-seltb buttons, paired with the mark each one toggles, for
  // paintSelToolbarMarks() below. Filled by buildSelToolbar(), which runs once.
  const selToolbarMarkBtns = [];

  const SELTB_ICON = {
    'ed-seltb-b': 'bold', 'ed-seltb-i': 'italic', 'ed-seltb-s': 'strikethrough',
    'ed-seltb-u': 'underline', 'ed-seltb-code': 'code', 'ed-seltb-link': 'link',
  };

  function buildSelToolbar() {
    const el = document.createElement('div');
    el.className = 'ed-seltb';
    function addBtn(cls, label, ariaLabel, tag, onClick) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ed-seltb-btn ' + cls;
      b.innerHTML = icons.svg(SELTB_ICON[cls], 16);
      b.setAttribute('aria-label', ariaLabel);
      b.setAttribute('aria-pressed', 'false');
      selToolbarMarkBtns.push({ btn: b, tag: tag });
      // Keep the DOM selection intact across the click: without this, the
      // button (outside the contenteditable root) stealing focus on
      // mousedown would collapse the selection before the click handler
      // ever runs, leaving nothing left to act on.
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
      el.appendChild(b);
      return b;
    }
    addBtn('ed-seltb-b', 'B', 'Bold', 'STRONG', () => applyMarkToggle('STRONG'));
    addBtn('ed-seltb-i', 'I', 'Italic', 'EM', () => applyMarkToggle('EM'));
    addBtn('ed-seltb-s', 'S', '刪除線', 'DEL', () => applyMarkToggle('DEL'));
    addBtn('ed-seltb-u', 'U', '底線', 'U', () => applyMarkToggle('U'));
    addBtn('ed-seltb-code', '<>', 'Code', 'CODE', () => applyMarkToggle('CODE'));
    const sep = document.createElement('span');
    sep.className = 'ed-seltb-sep';
    sep.setAttribute('aria-hidden', 'true');
    el.appendChild(sep);
    addBtn('ed-seltb-link', '\u{1F517}', 'Link', 'A', () => applyLinkToggle());
    return el;
  }

  // v3.3.0 (F2): the floating bar's own four-state painting, from the same
  // `ctx.marks` the fixed toolbar's five are derived from.
  //
  // ⚠ `aria-disabled`, never the `disabled` property. Each of these buttons
  // keeps the selection alive across its own click through the `mousedown`
  // preventDefault() addBtn() installs above, and a disabled <button>
  // dispatches no mousedown at all, so that preventDefault would never run.
  //
  // MEASURED, real mouse press (move / down / 80ms / up) on the B button over
  // an inert selection, with a capture-phase counter on `document` and a click
  // counter on the button itself. As it ships:
  //   {"active":"P.ed-wys-armed","sel":" ","seltb":true,"downs":1,"clicks":1}
  // and the block's innerHTML byte-identical before and after. The same press
  // with `disabled` set on that button instead:
  //   {"active":"BODY.","sel":" ","seltb":false,"downs":0,"clicks":0}
  // — no mousedown reaches the document at all, the focus lands on BODY and
  // the bar is gone by the time the press ends. buildToolbar() can afford
  // `disabled` on the fixed bar because it installs a capture-phase
  // `pointerdown` guard on that bar's container; there is no such
  // container-level interception here.
  //
  // So the press on an inert button still runs applyMarkToggle(), which is
  // fine: the same measurement shows the block unchanged. Nothing here needs
  // to intercept it.
  let selToolbarMarkSig = null;
  function paintSelToolbarMarks(marks) {
    const sig = JSON.stringify(marks);
    if (sig === selToolbarMarkSig) return;
    selToolbarMarkSig = sig;
    selToolbarMarkBtns.forEach((entry) => {
      const m = marks ? marks[entry.tag] : null;
      entry.btn.setAttribute('aria-pressed',
        m === 'whole' ? 'true' : (m === 'partial' ? 'mixed' : 'false'));
      if (m === 'inert') entry.btn.setAttribute('aria-disabled', 'true');
      else entry.btn.removeAttribute('aria-disabled');
    });
  }

  const selToolbar = buildSelToolbar();

  function hideSelToolbar() {
    if (selToolbar.parentNode) selToolbar.parentNode.removeChild(selToolbar);
  }

  // Viewport-clamped, positioned above the selection by default; falls back
  // to below when there isn't room above (and is clamped horizontally/
  // vertically to stay fully on-screen either way). Coordinates are
  // viewport-relative (getBoundingClientRect()) to match `.ed-seltb`'s
  // `position: fixed`.
  function positionSelToolbar(range) {
    const rect = range.getBoundingClientRect();
    // v3.2.1: 原本的零矩形檢查是死碼 —— 實測捲出視野的 Range 仍保有
    // 151x17 的矩形，永遠到不了這一支。改成真正的視窗外檢查。
    const topInset = toolbarTopInset();
    if (rect.bottom <= topInset || rect.top >= window.innerHeight ||
        rect.right <= 0 || rect.left >= window.innerWidth) {
      // Task 16: of the exits that take this bar down, this is the one that
      // leaves a live selection behind, so it is the one that arms the
      // re-ask on scroll. Walked by grepping hideSelToolbar(), its other
      // callers are reached by a session ending, by the selection collapsing
      // or leaving the edit root, by Task 15's Tab suppression, or by a mark
      // toggle with no range to reselect.
      selToolbarOffViewport = true;
      hideSelToolbar(); return;
    }
    if (!selToolbar.parentNode) document.body.appendChild(selToolbar);
    selToolbarOffViewport = false;
    const gap = 8, margin = 4;
    const tbRect = selToolbar.getBoundingClientRect();
    let top = rect.top - tbRect.height - gap;
    if (top < margin) top = rect.bottom + gap; // not enough room above -> below
    top = Math.max(margin, Math.min(top, window.innerHeight - tbRect.height - margin));
    let left = rect.left + rect.width / 2 - tbRect.width / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - tbRect.width - margin));
    selToolbar.style.top = top + 'px';
    selToolbar.style.left = left + 'px';
  }

  return {
    resetSelToolbarState, onSelectionChangeForToolbar, reselectAndReposition, applyMarkToggle,
    paintSelToolbarMarks, selToolbar, hideSelToolbar, positionSelToolbar,
    get tabSelectedCellEl() { return tabSelectedCellEl; },
    set tabSelectedCellEl(v) { tabSelectedCellEl = v; },
    get selToolbarOffViewport() { return selToolbarOffViewport; },
    get selToolbarListener() { return selToolbarListener; },
    set selToolbarListener(v) { selToolbarListener = v; },
  };
}

return { create };

});
