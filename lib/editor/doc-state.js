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

  // v3.4.0 batch3 Task 7 fix 1 (F2) — the block map after an edit that changed
  // the line count INSIDE one block and nowhere else.
  //
  // This is not `ops.shiftBlocks()` on its own, and the difference is the whole
  // point. `commitRangeEdit()` anchors its shift on "the last block ENDING at
  // or before the edited range", and for an edit to a fenced block's BODY that
  // anchor is the block BEFORE the fence — so its answer moves the fenced
  // block's own `startLine`, which did not move, and leaves its `endLine`
  // where it was, which did. Here the edited block is named outright: it keeps
  // its `startLine`, its `endLine` absorbs the delta, every block after it
  // moves by the delta, and every block before it is untouched.
  //
  // Why it exists at all: the wave editor defers the block map to the render at
  // the end of a session, and a render can FAIL. Before this, a failed close
  // render left `blocks` addressing the pre-session document while `lines`
  // carried the session's delta — MEASURED, the next ordinary paragraph edit
  // then committed over the blank line after the closing fence, eating the
  // separator and duplicating the paragraph, with no warning of any kind. The
  // rule this restores is that no ordinary edit may ever land against a block
  // map the renderer has not confirmed: where the renderer cannot confirm it,
  // the session's own arithmetic settles it instead.
  function shiftBlocksAfterBodyEdit(blocks, blockId, delta) {
    if (delta === 0) return blocks;
    return blocks.map((b) => {
      if (b.id === blockId) return Object.assign({}, b, { endLine: b.endLine + delta });
      if (b.id > blockId) {
        return Object.assign({}, b, { startLine: b.startLine + delta, endLine: b.endLine + delta });
      }
      return b;
    });
  }

  // `opened` is what the server sent with the page: { lines, blocks, mtimeMs }.
  //
  //   lines     the document's lines, without line endings. A new array for
  //             every change, never written in place: code compares it by identity.
  //   blocks    where each block of the last render starts and ends. Behind
  //             `lines` from a write until its render lands.
  //   mtimeMs   the file's time at the open or the last save.
  //   stack     the undo steps (UndoStack, lineops.js), to ask, not to change.
  //
  // There is no setter. A change is one of the named actions below, and a new
  // kind of change is a new action here with its test. The arrays themselves are
  // handed out as they are, not frozen: nothing here stops code from writing in
  // one. The tests do (test/tools/frozen-client.js freezes them on every page a
  // test drives), as far as a test runs that code.
  //
  // `follow(before, after, op)` (optional) is asked after every step that is not
  // written `asIs`: which other lines have to change with it (the numbers of
  // figures, tables, sections and the references to them: page/numbers.js). It
  // answers [{ line, before, after }] or null; they become part of the step.
  function create(opened, follow) {
    let lines = opened.lines;
    let blocks = opened.blocks;
    let mtimeMs = opened.mtimeMs;
    const stack = new ops.UndoStack();
    // What the document was before an action, by the object the action answered
    // with. An action that takes another one back asks for that object, so
    // nothing but what this module held can be put back.
    const before = new WeakMap();

    // ── one write ──
    // `plan(state)` is a commit function (commitRangeEdit() and its kin in
    // client.js) over { lines, blocks, stack }: it pushes its step and answers
    // { lines, blocks, op }. Returned as it is. `lines` moves here and only when
    // a step was pushed; `blocks` waits for the render. While `plan` runs,
    // docState still reads as it was. `asIs`: what the author wrote stands as it
    // is, no number follows it (the Markdown pane, a restored draft, replacing).
    function commit(plan, asIs) {
      const was = { lines, blocks };
      const top = stack.top();
      const result = plan({ lines, blocks, stack });
      if (result) before.set(result, was);
      if (stack.top() !== top) {
        if (!asIs) numberAlong(was.lines, result);
        lines = result.lines;
      }
      return result;
    }
    // The lines that change with the step just pushed, put on it and in `result`.
    function numberAlong(from, result) {
      const op = stack.top();
      const also = follow ? follow(from, result.lines, op) : null;
      if (!also || !also.length) return;
      op.also = also;
      const out = result.lines.slice();
      for (const e of also) out[e.line] = e.after;
      result.lines = out;
    }

    // ── what was typed, then a structure over it, as two steps of one gesture ──
    // `typed(state)` may be null, or write nothing. `structure(state, typed)` runs on
    // the state the typing leaves. Answers { typed, result }: `typed` is null when it
    // pushed no step. Each is taken back by its own rollback(), the newest first.
    // docState reads as it was until both are worked out, as in commit().
    function commitBoth(typed, structure) {
      const was = { lines, blocks };
      const first = typed ? typed({ lines, blocks, stack }) : null;
      const written = first && first.op ? first : null;
      if (written) {
        before.set(written, was);
        numberAlong(was.lines, written);
      }
      const mid = written ? { lines: written.lines, blocks: written.blocks, stack } : { lines, blocks, stack };
      const result = structure(mid, written);
      before.set(result, { lines: mid.lines, blocks });
      if (result.op) numberAlong(mid.lines, result);
      lines = result.op ? result.lines : mid.lines;
      return { typed: written, result };
    }

    // ── a render landed ──
    // `drawn` is the block map the server answered with. The answer is what
    // undrawBlocks() needs when putting that render on the page threw.
    function drawBlocks(drawn) {
      const landing = {};
      before.set(landing, { lines, blocks });
      blocks = drawn;
      return landing;
    }
    function undrawBlocks(landing) { blocks = before.get(landing).blocks; }

    // ── the block map moved with a write, ahead of its render ──
    // Only where something is written again before that render: the Markdown pane,
    // and a burst committed on top of a retried structure. `result` is what
    // commit() / commitBoth() answered; `known` is the block map of a write that
    // covered several blocks, when its caller has it. putBlocksBack() is for the
    // retry that fails.
    let movedBy = null;   // { result, blocks }: the write the map was last moved with
    function moveBlocks(result, known) {
      if (!before.has(result)) throw new Error('docState.moveBlocks: not a write of this document');
      blocks = (result.op && known) || result.blocks;
      movedBy = { result, blocks };
    }
    function putBlocksBack(result) { blocks = before.get(result).blocks; }

    // ── undo and redo, one step ──
    // Null when there is none, else { lines, op } with `op` as it was written.
    // undoFailed() / redoFailed() take the answer back when its render failed: only
    // while that step is still the one a redo (an undo) would move. Something written
    // or stepped meanwhile leaves it as it is; its text put back without its step, or
    // another step moved in its place, and the text and the stack say two things.
    function step(moved) {
      if (moved === null) return null;
      before.set(moved, { lines, blocks });
      lines = moved.lines;
      return moved;
    }
    function undo() { return step(stack.undo(lines)); }
    function redo() { return step(stack.redo(lines)); }
    function undoFailed(moved) {
      if (stack.redoTail().pop() === moved.op) lines = stack.redo(lines).lines;
    }
    function redoFailed(moved) {
      if (stack.top() === moved.op) lines = stack.undo(lines).lines;
    }

    // ── the newest step taken away as if it had never been made ──
    // An inserted block left untouched goes with its step: no redo brings it
    // back. Null when there is no step. putBack() when its render failed, and
    // nothing has moved the text since.
    function discardNewest() { return step(stack.discardTop(lines)); }
    function putBack(discarded) {
      if (lines !== discarded.lines) return;
      stack.push(discarded.op);
      lines = before.get(discarded).lines;
    }

    // ── the file ──
    // A save landed: `token` is stack.saveToken() taken as its text was sent
    // (lineops.js, markSaved(), says why), `at` the file's new time.
    function saved(token, at) {
      mtimeMs = at;
      stack.markSaved(token);
    }
    // 仍要覆寫 on the conflict card: the next save replaces what the file holds
    // now, written at `at` by something else. The document itself does not change.
    function overwritesDisk(at) { mtimeMs = at; }

    // ── a run of writes over one block, drawn once at its end (the waveform editor) ──
    // checkpoint() is taken before the first of them.
    function checkpoint() {
      const mark = Object.freeze({ lines, blocks, redoTail: Object.freeze(stack.redoTail()) });
      before.set(mark, mark);
      return mark;
    }
    // The run came back to the text it began with: its `count` steps go, and what
    // was there is put back as it was, the redo branch their first push cleared
    // included. The caller has asked waveDiscardIsSafe() that they are the top ones.
    function returnTo(mark, count) {
      const was = before.get(mark);
      for (let i = 0; i < count; i++) if (stack.discardTop(lines) === null) break;
      stack.setRedoTail(was.redoTail);
      lines = was.lines;
      blocks = was.blocks;
    }
    // The run is over: the block map its writes come to, for a render that may fail.
    function settleBlocks(mark, blockId) {
      const was = before.get(mark);
      blocks = shiftBlocksAfterBodyEdit(was.blocks, blockId, lines.length - was.lines.length);
    }

    // ── for a test only ──
    // The text loses every line below its first `n`, with no step and no word to
    // the block map: how a test reaches a document whose lines went away under
    // something that held on to them (window.__edTestTruncateTo). Never an edit.
    function cutForTest(n) { lines = lines.slice(0, n); }

    // ── a write whose render failed ──
    // Takes the write `result` back: the screen never showed it. Only while its
    // step is still the newest one. A Ctrl+Z or another write during the render
    // puts something else on top, and undoing that would reverse an edit the
    // failure has nothing to do with (D21): then nothing changes. A write that
    // pushed no step (`op` null: unchanged text, or a refused range) moved nothing
    // and has nothing to take back. A write of several steps (`ops`) goes newest
    // first. A block map moved with the write goes back with it, unless a render
    // has drawn another since.
    function rollback(result) {
      for (const op of (result.ops || [result.op]).filter(Boolean).reverse()) {
        if (stack.top() !== op) continue;
        lines = stack.undo(lines).lines;
        if (movedBy && movedBy.result === result && blocks === movedBy.blocks) blocks = before.get(result).blocks;
      }
    }
    // The newest step, whatever wrote it (reconcileScreen(): writes whose failed
    // render was dropped for a newer one). False when there is none.
    function rollbackNewest() {
      const back = stack.undo(lines);
      if (back) lines = back.lines;
      return back !== null;
    }

    // The undo stack as the page may see it: every question, no way to move it.
    const steps = Object.freeze({
      get depth() { return stack.depth; },
      get savedDepth() { return stack.savedDepth; },
      isDirty: () => stack.isDirty(),
      top: () => stack.top(),
      has: (op) => stack.has(op),
      redoTail: () => stack.redoTail(),
      saveToken: () => stack.saveToken(),
      markOf: (from, isIt) => stack.markOf(from, isIt),
      since: (mark) => stack.since(mark),
    });

    return Object.freeze({
      get lines() { return lines; },
      get blocks() { return blocks; },
      get mtimeMs() { return mtimeMs; },
      stack: steps,
      commit, commitBoth, drawBlocks, undrawBlocks, moveBlocks, putBlocksBack,
      undo, redo, undoFailed, redoFailed,
      discardNewest, putBack, checkpoint, returnTo, settleBlocks, saved, overwritesDisk,
      rollback, rollbackNewest, cutForTest,
    });
  }

  return { create, shiftBlocksAfterBodyEdit };
});
