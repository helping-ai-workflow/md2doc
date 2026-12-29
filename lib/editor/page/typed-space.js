'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageTypedSpace` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageTypedSpace = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// A space an engine wrote as U+00A0 while someone typed is a plain space again,
// or the file gets a no-break space nobody asked for. Three places no engine
// turns back by itself: the space typed right behind a mark or a link, the one
// typed right in front of it (`the ` before a bold word), and the author's own
// space at the end of a text, in front of a mark, a formula or a
// code span, when a space is typed before it.
//
// State read: nothing.
// State written: nothing.
// Gives: nothing.
function create(page) {
  const { contentEl } = page;

  const NB = '\u00a0';
  let typed = false;  // the last input was a space
  let tail = null;    // the text whose last space was a plain one before the typing

  // Character `at` of `node`, a U+00A0 between two visible things, made plain.
  function plain(node, at) {
    const before = at > 0 ? node.data.charAt(at - 1) : beside(node.previousSibling);
    const after = at + 1 < node.data.length ? node.data.charAt(at + 1) : beside(node.nextSibling);
    if (node.data.charAt(at) !== NB || !/\S/.test(before) || !/\S/.test(after)) return false;
    const sel = window.getSelection();
    const keep = sel.isCollapsed && sel.anchorNode === node ? sel.anchorOffset : -1;
    node.replaceData(at, 1, ' ');
    if (keep >= 0) sel.collapse(node, keep);
    return true;
  }
  // A neighbour that ends or starts a line leaves the space at an edge.
  function beside(node) {
    return node && node.nodeType === 1 && node.nodeName !== 'BR' ? 'x' : '';
  }

  contentEl.addEventListener('beforeinput', (e) => {
    const node = window.getSelection().anchorNode;
    if (e.isComposing || !node || node.nodeType !== 3) tail = null;
    else if (node.data.slice(-1) === ' ') tail = node;
    else if (tail !== node) tail = null;
  }, true);
  contentEl.addEventListener('input', (e) => {
    if (e.isComposing) return;
    const was = typed;
    typed = e.inputType === 'insertText' && e.data === ' ';
    if (e.inputType !== 'insertText' || !e.data) { tail = null; return; }
    const sel = window.getSelection();
    const node = sel.anchorNode;
    if (was && !typed && node && node.nodeType === 3) {
      const at = sel.anchorOffset - e.data.length - 1;
      if (at >= 0) plain(node, at);
    }
    if (typed && node && node.nodeType === 3 && sel.anchorOffset === node.data.length) plain(node, node.data.length - 1);
    if (tail && (!tail.isConnected || tail.data.slice(-1) !== NB || e.data === NB || plain(tail, tail.data.length - 1))) tail = null;
  }, true);
  // The caret moves: what comes next is not typed right after that space.
  function moved() { typed = false; tail = null; }
  document.addEventListener('mousedown', moved, true);
  document.addEventListener('keydown', (e) => {
    if (/^(Arrow|Home|End|Page|Enter|Escape|Tab)/.test(e.key || '')) moved();
  }, true);

  return {
    // (nothing: it only listens)
  };
}

return { create };
});
