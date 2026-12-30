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

    // ── a write whose render failed ──
    // Takes the write `result` back: the screen never showed it. Only while its
    // step is still the newest one. A Ctrl+Z or another write during the render
    // puts something else on top, and undoing that would reverse an edit the
    // failure has nothing to do with (D21): then nothing changes. A write that
    // pushed no step (`op` null: unchanged text, or a refused range) has none to
    // take back, and undo() would pop the user's previous, unrelated edit.
    // A write of several steps (`ops`) goes newest first.
    function rollback(result, prevLines) {
      const steps = result.ops ? result.ops.filter(Boolean).reverse() : [result.op];
      for (const op of steps) {
        const top = stack.top();
        if (op && top !== null && top !== op) continue;
        const back = op ? stack.undo(lines) : null;
        lines = back ? back.lines : prevLines;
      }
    }
    // The newest step, whatever wrote it (reconcileScreen(): writes whose failed
    // render was dropped for a newer one). False when there is none.
    function rollbackNewest() {
      const back = stack.undo(lines);
      if (back) lines = back.lines;
      return back !== null;
    }

    return Object.freeze({
      get lines() { return lines; },
      get blocks() { return blocks; },
      get mtimeMs() { return mtimeMs; },
      get stack() { return stack; },
      // On their way out: each write becomes a named action.
      set lines(v) { lines = v; },
      set blocks(v) { blocks = v; },
      set mtimeMs(v) { mtimeMs = v; },
      rollback, rollbackNewest,
    });
  }

  return { create };
});
