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
// State read: nothing.
// State written: nothing.
// Gives: surfaceDrawnAs.
function create(page) {
  const {
    contentEl, burstBaselineHtml, sameBurstHtml,
  } = page;

  function surfaceDrawnAs(original) {
    const found = Array.prototype.filter.call(contentEl.querySelectorAll('.ed-wys-armed'),
      (el) => !el.closest('[data-ed-transient]') && sameBurstHtml(burstBaselineHtml(el), original));
    return found.length === 1 ? found[0] : null;
  }

  return {
    surfaceDrawnAs,
  };
}

return { create };

});
