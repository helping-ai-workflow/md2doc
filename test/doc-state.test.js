'use strict';
// lib/editor/doc-state.js: the document the edit page holds, and the named
// actions that are the only way to change it.
const assert = require('assert');
const { create } = require('../lib/editor/doc-state.js');
const { commitRangeEdit, commitShortcut } = require('../lib/editor/client.js');

const block = (id, startLine, endLine, type) => ({ id, type: type || 'paragraph', startLine, endLine: endLine || startLine });
const opened = () => ({
  lines: ['# T', '', 'one', '', 'two'],
  blocks: [block(0, 1, 1, 'heading'), block(1, 3), block(2, 5)],
  mtimeMs: 100,
});

// ── it opens on what the server sent ──────────────────────────────────────
{
  const sent = opened();
  const doc = create(sent);
  assert.strictEqual(doc.lines, sent.lines);
  assert.strictEqual(doc.blocks, sent.blocks);
  assert.strictEqual(doc.mtimeMs, 100);
  assert.strictEqual(doc.stack.depth, 0);
  assert.strictEqual(doc.stack.isDirty(), false);
}

// ── rollback(): a write whose render failed ───────────────────────────────
// `one` → `ONE`, then what the case does before the render's failure arrives.
{
  const write = (doc, line, text) => {
    const r = commitRangeEdit(doc, line, line, text);
    doc.lines = r.lines;
    return r;
  };
  // the failed write goes, and only that one
  {
    const doc = create(opened());
    write(doc, 5, 'TWO');
    const before = doc.lines;
    const failed = write(doc, 3, 'ONE');
    doc.rollback(failed, before);
    assert.deepStrictEqual(doc.lines, ['# T', '', 'one', '', 'TWO'], 'the failed write is gone, the one before it stays');
    assert.strictEqual(doc.stack.depth, 1);
    assert.deepStrictEqual(doc.stack.redoTail(), [failed.op], 'and a redo can bring it back');
  }
  // a refused or unchanged write pushed nothing, so the step on top is the
  // user's earlier edit, which undo() would pop
  {
    const doc = create(opened());
    write(doc, 5, 'TWO');
    const before = doc.lines;
    const same = commitRangeEdit(doc, 3, 3, 'one');
    assert.strictEqual(same.op, null, 'guard: unchanged text pushes nothing');
    doc.rollback(same, before);
    assert.strictEqual(doc.lines, before);
    assert.strictEqual(doc.stack.depth, 1, 'the earlier edit stands');
  }
  // D21: something newer on top, or the write already undone: nothing moves
  {
    const doc = create(opened());
    const before = doc.lines;
    const failed = write(doc, 3, 'ONE');
    write(doc, 5, 'TWO');
    const now = doc.lines;
    doc.rollback(failed, before);
    assert.strictEqual(doc.lines, now, 'a newer write on top: the same array');
    assert.strictEqual(doc.stack.depth, 2);
    assert.deepStrictEqual(doc.stack.redoTail(), []);
  }
  // nothing left on the stack: the lines the write began from
  {
    const doc = create(opened());
    const before = doc.lines;
    const failed = write(doc, 3, 'ONE');
    doc.lines = doc.stack.undo(doc.lines).lines;
    doc.rollback(failed, before);
    assert.strictEqual(doc.lines, before);
  }
  // two steps (a Markdown shortcut) go together, newest first
  {
    const doc = create(opened());
    const before = doc.lines;
    const r = commitShortcut(doc, { blockId: 1 }, ['\\# one'], ['# one'], null, null);
    doc.lines = r.lines;
    assert.strictEqual(doc.stack.depth, 2, 'guard: the literal and the conversion');
    doc.rollback(r, before);
    assert.deepStrictEqual(doc.lines, before);
    assert.strictEqual(doc.stack.depth, 0);
  }
  // rollbackNewest(): whatever is on top, and false when nothing is
  {
    const doc = create(opened());
    write(doc, 3, 'ONE');
    write(doc, 5, 'TWO');
    assert.strictEqual(doc.rollbackNewest(), true);
    assert.deepStrictEqual(doc.lines, ['# T', '', 'ONE', '', 'two']);
    assert.strictEqual(doc.rollbackNewest(), true);
    const now = doc.lines;
    assert.strictEqual(doc.rollbackNewest(), false);
    assert.strictEqual(doc.lines, now);
  }
}

console.log('doc-state OK');
