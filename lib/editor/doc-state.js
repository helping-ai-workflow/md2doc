'use strict';
// The document the edit page holds, in one place: its lines, its block map, the
// undo steps and the file's time. client.js and lib/editor/page/*.js read it
// from here (docs/claude/editor-modules.md, "The document"). Pure: loads in
// node, no DOM (test/doc-state.test.js). Injected ahead of client.js as
// `window.md2docDocState`; interpolated raw into a <script> tag, so it must
// never contain a closing script tag.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./lineops.js'));
  else root.md2docDocState = factory(root.md2docLineOps);
})(typeof self !== 'undefined' ? self : this, function (ops) {

  // `opened` is what the server sent with the page: { lines, blocks, mtimeMs }.
  //
  //   lines     the document's lines, without line endings. A new array for
  //             every change, never written in place: code compares it by identity.
  //   blocks    where each block of the last render starts and ends. Behind
  //             `lines` from a write until its render lands.
  //   mtimeMs   the file's time at the open or the last save.
  //   stack     the undo steps (UndoStack, lineops.js).
  function create(opened) {
    let lines = opened.lines;
    let blocks = opened.blocks;
    let mtimeMs = opened.mtimeMs;
    const stack = new ops.UndoStack();

    return Object.freeze({
      get lines() { return lines; },
      get blocks() { return blocks; },
      get mtimeMs() { return mtimeMs; },
      get stack() { return stack; },
      // On their way out: each write becomes a named action.
      set lines(v) { lines = v; },
      set blocks(v) { blocks = v; },
      set mtimeMs(v) { mtimeMs = v; },
    });
  }

  return { create };
});
