'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageOutline` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageOutline = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The sidebar's outline on the edit page: a press on a row scrolls to its heading and leaves the
// caret where it is, and each render that lands refreshes the list. The toolbar's 大綱 shows and hides it.
//
// State read: nothing.
// State written: nothing.
// Gives: wireOutlineJumps, scheduleOutlineRefresh, toggleOutlineSidebar.
function create(page) {
  const {} = page;

  // ── v3.24.0: the outline on the edit page ──────────────────────────────
  //
  // A row of the sidebar's outline is a plain `<a href="#id">`. On the edit
  // page the browser's own fragment jump focused the heading it landed on
  // (an editable surface), which opened its burst and took the caret out of
  // the block the user was typing in; and the jump put the heading under the
  // fixed toolbar (the CSS side is editModeLayoutCss's scroll-margin-top).
  // A press on a row (or on a mark of the collapsed rail, which clicks its
  // row) keeps the focus where it is, as a toolbar button's does, and the
  // click scrolls the heading into view itself instead of following the
  // link. The reader runtime's own click listener (the row's pin, the
  // drawer closing on a phone) still runs: this one does not stop the event.
  function outlineJumpTarget(e) {
    const t = e.target && e.target.closest ? e.target : null;
    return t ? t.closest('.toc a[href^="#"], [data-toc-breadcrumb] a[href^="#"]') : null;
  }
  function wireOutlineJumps() {
    document.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !e.target || !e.target.closest) return;
      // v3.38.0: a row's chevron (.toc-twisty) keeps the caret put too.
      if (outlineJumpTarget(e) || e.target.closest('.toc-rail-mark, .toc-twisty')) e.preventDefault();
    }, true);
    document.addEventListener('click', (e) => {
      const link = outlineJumpTarget(e);
      if (!link || e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
      let id = link.getAttribute('href').slice(1);
      try { id = decodeURIComponent(id); } catch (err) { /* keep it as written */ }
      const target = id ? document.getElementById(id) : null;
      if (!target) return;
      e.preventDefault();
      target.scrollIntoView({ block: 'start' });
    }, true);
  }

  // The live outline: each render that lands hands the reader runtime the
  // TOC list and the search sections it made (renderMarkdown's `toc`, passed
  // on by /api/render), so a heading added or renamed shows in the sidebar
  // and the search finds it without a reload. Debounced: a run of commits
  // (typing that commits block by block, an undo burst) rebuilds it once,
  // with the newest render's outline.
  const OUTLINE_REFRESH_MS = 150;
  let outlineRefreshTimer = 0;
  let outlineRefreshData = null;
  function scheduleOutlineRefresh(toc) {
    if (!toc || !window.__md2docRefreshToc) return;
    outlineRefreshData = toc;
    if (outlineRefreshTimer) clearTimeout(outlineRefreshTimer);
    outlineRefreshTimer = setTimeout(() => {
      outlineRefreshTimer = 0;
      const data = outlineRefreshData;
      outlineRefreshData = null;
      try { window.__md2docRefreshToc(data); } catch (err) { /* the outline is never worth a broken edit */ }
    }, OUTLINE_REFRESH_MS);
  }

  // ── 大綱 ───────────────────────────────────────────────────────────────
  // TWO attributes, chosen by viewport, and that is not an accident.
  //
  // `body[data-sidebar-open]` is the reader runtime's own attribute (see
  // lib/md2doc.js's setSidebarOpen()) and it drives the MOBILE drawer. The
  // first cut of this function reused it on desktop too, on the premise that
  // nothing outside the max-width:1080px block read it. That premise was
  // false, and the failure was severe: `body[data-sidebar-open]
  // .sidebar-scrim { display: block; }` sits at BASE scope, so on a desktop
  // viewport the button painted a full-viewport 35%-black scrim over the
  // whole page (position:fixed; inset:0; z-index:98) — the document went
  // grey and unclickable, and the scrim's own click handler then called
  // setSidebarOpen(false), so the first click anywhere undid it and the
  // whole gesture read as a flicker.
  //
  // Desktop therefore gets a PRIVATE attribute nothing else reads,
  // `data-ed-outline-hidden`, matched by an edit-mode-only rule in
  // lib/md2doc.js. Named for the non-default state because the desktop
  // outline is a sticky column shown by default, which is also what lets
  // aria-expanded below stay truthful on both viewports.
  function toggleOutlineSidebar(viaKeyboard) {
    // The same 1080px breakpoint the stylesheet's own drawer block uses.
    const mobile = typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 1080px)').matches;
    let expanded;
    if (mobile) {
      // Mirror onto documentElement too, exactly as lib/md2doc.js's own
      // setSidebarOpen() does — the scroll lock is `html[data-sidebar-open]
      // { overflow: hidden }` (documentElement, not body, is what a real
      // gesture actually scrolls; see that rule's comment in lib/md2doc.js).
      // Final-review C1: this toolbar entry point set only `body`, so the
      // drawer visually opened but the scroll lock never engaged — the ONLY
      // way into the drawer in edit mode (`.sidebar-toggle` is display:none
      // there, see T11-2) left backlog #12 unfixed for edit mode specifically.
      expanded = !document.body.hasAttribute('data-sidebar-open');
      if (expanded) {
        document.body.setAttribute('data-sidebar-open', '');
        document.documentElement.setAttribute('data-sidebar-open', '');
      } else {
        document.body.removeAttribute('data-sidebar-open');
        document.documentElement.removeAttribute('data-sidebar-open');
      }
    } else {
      expanded = document.body.hasAttribute('data-ed-outline-hidden');
      if (expanded) document.body.removeAttribute('data-ed-outline-hidden');
      else document.body.setAttribute('data-ed-outline-hidden', '');
    }
    const toggle = document.getElementById('sidebar-toggle');
    if (toggle) toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    // backlog #9: v3.3.0 gave a keyboard route to OPEN the drawer (this very
    // button, reachable through the toolbar's F12 keynav) but none to
    // OPERATE what is inside it — the TOC links and the search box
    // (`#doc-search-input`, lib/md2doc.js's reader-sidebar markup) were
    // unreachable by keyboard once the drawer was open, because F12's
    // cursor is VIRTUAL (see its own load-bearing comment: "no toolbar
    // button ever takes DOM focus") and a bare Tab with NOTHING focused is
    // deliberately swallowed elsewhere in this file (§3.5's block-indent
    // contract, a few hundred lines down) — so a keyboard user who had
    // never clicked into a real control was left with no Tab destination at
    // all, drawer open or not.
    //
    // Scoped to the KEYBOARD path only: a mouse click reaches this same
    // function, and buildToolbar()'s own mousedown-preventDefault() note is
    // explicit that a toolbar press must NOT steal focus from whatever
    // burst the mouse user has open — forcing focus into the search box on
    // every click would blur that burst (committing it) for no reason a
    // mouse user asked for. Also scoped to `expanded`: a toggle that just
    // HID the drawer has nowhere sensible to send focus.
    //
    // Task 9 review M3: `viaKeyboard`, an explicit parameter threaded from
    // activateToolbarCursor() — NOT `toolbarRovingIndex >= 0`, which was
    // the first cut's test and is wrong: toolbarRovingIndex says whether
    // keynav is CURRENTLY on, not which INPUT DEVICE fired this particular
    // activation. MEASURED: press Alt+F10 (keynav now on), then click ☰
    // with the MOUSE — toolbarRovingIndex is still >= 0 from the earlier
    // keypress, so the old test treated a plain mouse click as "keyboard",
    // stealing focus into the search box exactly as the commit message for
    // backlog #9 says it must not ("a mouse click on the same button must
    // not steal focus"). `viaKeyboard` is true on ONE call path only —
    // activateToolbarCursor(), which IS the keyboard route — regardless of
    // whatever toolbarRovingIndex happens to hold at the time.
    if (expanded && viaKeyboard) {
      const search = document.getElementById('doc-search-input');
      if (search) search.focus();
    }
  }

  return {
    wireOutlineJumps, scheduleOutlineRefresh, toggleOutlineSidebar,
  };
}

return { create };

});
