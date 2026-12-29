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
// caret where it is, and each render that lands refreshes the list.
//
// State read: nothing.
// State written: nothing.
// Gives: wireOutlineJumps, scheduleOutlineRefresh.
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

  return {
    wireOutlineJumps, scheduleOutlineRefresh,
  };
}

return { create };

});
