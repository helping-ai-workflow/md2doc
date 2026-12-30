'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageStepRender` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageStepRender = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The two ends of a structural step's render: the lines it covers, and the page put
// back when it could not be drawn. A step that keeps nothing for a retry (a list item
// turned into a heading, a selection deleted) is taken back whole: the file is as it
// was, so the list on the screen has to be too, or the next word typed in it writes
// the half that was changed.
//
// State read: nothing.
// State written: nothing.
// Gives: editRangeOf, listAsItStood.
function create(page) {
  const { contentEl, mutateListRun, setBlockIndent } = page;

  // The lines a step changed, as safeRerenderAll() takes them; undefined: all of them.
  function editRangeOf(op) {
    return op ? { startLine: Math.min(op.startLine, op.endLine + 1), endLine: Math.max(op.startLine - 1, op.endLine),
      delta: op.after.length - op.before.length } : undefined;
  }

  // Taken before a gesture moves or removes blocks on the page; the answer puts them
  // back. Only what moved is touched: a block put in again loses the caret in it.
  function listAsItStood() {
    const els = Array.from(contentEl.children);
    const indents = els.map((el) => el.getAttribute('data-indent'));
    return () => mutateListRun(() => els.forEach((el, i) => {
      if (el.parentNode !== contentEl) contentEl.insertBefore(el, i ? els[i - 1].nextSibling : contentEl.firstChild);
      if (indents[i] !== null && indents[i] !== el.getAttribute('data-indent')) setBlockIndent(el, indents[i]);
    }));
  }

  return {
    editRangeOf, listAsItStood,
  };
}

return { create };

});
