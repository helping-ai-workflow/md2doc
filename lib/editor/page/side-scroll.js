'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageSideScroll` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageSideScroll = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// A wide table or code block scrolled sideways stays where it is when a commit
// redraws it: the redraw makes a new element, which starts at its left edge.
//
// State read: nothing.
// State written: nothing.
// Gives: sideScrollTake, sideScrollPut.
function create(page) {
  const { contentEl } = page;

  // What was scrolled sideways, so a render asks these few and not the page.
  const seen = new Set();
  document.addEventListener('scroll', (e) => {
    if (e.target.nodeType === 1 && e.target.scrollLeft > 0 && contentEl.contains(e.target)) seen.add(e.target);
  }, true);

  // Tables with tables, code with code, in the page's order.
  const kindOf = (el) => (el.tagName === 'TABLE' || el.tagName === 'PRE' ? el.tagName.toLowerCase() : null);
  const all = (kind) => Array.from(contentEl.querySelectorAll(kind));

  let taken = [];
  // Right before the page is redrawn.
  function sideScrollTake() {
    taken = [];
    // The scroll of a key pressed just now may not have been told yet.
    const ae = document.activeElement;
    const near = ae && contentEl.contains(ae) ? ae.closest('table, pre') : null;
    if (near) seen.add(near);
    seen.forEach((el) => {
      const kind = kindOf(el);
      if (!el.isConnected || !kind || !el.scrollLeft) { seen.delete(el); return; }
      const list = all(kind);
      taken.push({ el, kind, left: el.scrollLeft, text: el.textContent, at: list.indexOf(el), n: list.length });
    });
  }
  // Right after. The same element, else the one in its place when none was
  // added or removed, else the only one that reads the same.
  function sideScrollPut() {
    taken.forEach((t) => {
      if (t.el.isConnected) return;
      seen.delete(t.el);
      const list = all(t.kind);
      const alike = list.filter((el) => el.textContent === t.text);
      const el = list.length === t.n ? list[t.at] : alike.length === 1 ? alike[0] : null;
      if (el && !el.scrollLeft) { el.scrollLeft = t.left; if (el.scrollLeft) seen.add(el); }
    });
    taken = [];
  }

  return {
    sideScrollTake, sideScrollPut,
  };
}

return { create };
});
