'use strict';
// lib/editor/doc-state.js: the document the edit page holds, and the named
// actions that are the only way to change it.
const assert = require('assert');
const { create } = require('../lib/editor/doc-state.js');
const { commitRangeEdit, commitRangeRemoval, commitShortcut } = require('../lib/editor/client.js');
const { CLIENT_SRC, freezeState } = require('./tools/frozen-client.js');
const { CLIENT_ONLY } = require('./tools/client-source.js');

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

// ── nothing outside can write it ──────────────────────────────────────────
{
  const doc = create(opened());
  const { lines, blocks } = doc;
  for (const name of ['lines', 'blocks', 'mtimeMs', 'stack', 'more']) {
    assert.throws(() => { doc[name] = null; }, TypeError, name + ' has no setter');
  }
  assert.throws(() => { doc.stack.depth = 3; }, TypeError);
  for (const name of ['push', 'undo', 'redo', 'discardTop', 'setRedoTail', 'markSaved']) {
    assert.strictEqual(doc.stack[name], undefined, 'the stack handed out cannot ' + name);
  }
  // A commit function run on docState itself, and not inside commit(), is refused.
  assert.throws(() => commitRangeEdit(doc, 3, 3, 'ONE'), TypeError);
  doc.stack.redoTail().push({});
  assert.deepStrictEqual(doc.stack.redoTail(), [], 'a copy');
  assert.strictEqual(doc.lines, lines);
  assert.strictEqual(doc.blocks, blocks);
}

// ── the arrays as the browser tests get them: frozen (test/tools/frozen-client.js) ──
{
  const root = { md2docDocState: { create } };
  freezeState(root);
  const doc = root.md2docDocState.create(opened());
  const { lines, blocks } = doc;
  const everyWrite = (what) => {
    for (const [name, write] of [
      ['a line pushed on a name taken out of docState', () => { const { lines: l } = doc; l.push(''); }],
      ['a line set', () => { doc.lines[0] = 'x'; }],
      ['the length', () => { doc.lines.length = 0; }],
      ['a found record', () => { const b = doc.blocks.find((r) => r.id === 1); b.startLine += 1; }],
      ['every record', () => { doc.blocks.forEach((b) => { b.startLine += 1; }); }],
      ['a record pushed', () => { doc.blocks.push({}); }],
    ]) assert.throws(write, TypeError, name + ', ' + what);
  };
  everyWrite('at the open');
  assert.strictEqual(doc.lines, lines, 'the same array each time');
  assert.strictEqual(doc.blocks, blocks);
  for (const key of ['lines', 'blocks']) {
    assert.throws(() => doc.commit((st) => { st[key].push(''); return null; }), TypeError, 'nor inside a commit function: ' + key);
    assert.throws(() => doc.commitBoth((st) => commitRangeEdit(st, 3, 3, 'typed'), (st) => { st[key].push(''); return null; }), TypeError, 'nor on what the typing left: ' + key);
    while (doc.stack.depth) doc.undo();
  }
  const r = doc.commit((st) => commitRangeEdit(st, 3, 3, 'ONE'));
  everyWrite('after a write');
  doc.moveBlocks(r);
  everyWrite('after the map moved');
  doc.drawBlocks([block(0, 1), block(1, 3)]);
  everyWrite('after a render');
  assert.deepStrictEqual(Object.keys(doc).sort(), Object.keys(create(opened())).sort(), 'every action is there');
  assert.ok(Object.isFrozen(doc));
  const plain = create(opened());
  plain.lines.push('');
  assert.strictEqual(plain.lines.length, 6, 'the page that ships is not frozen');
  assert.ok(CLIENT_SRC.startsWith("'use strict';\n(function freezeState(") && CLIENT_SRC.endsWith(CLIENT_ONLY));
}

// ── cutForTest(): lines gone with no step ─────────────────────────────────
{
  const doc = create(opened());
  const { lines, blocks } = doc;
  doc.cutForTest(3);
  assert.deepStrictEqual(doc.lines, ['# T', '', 'one']);
  assert.strictEqual(doc.blocks, blocks);
  assert.strictEqual(lines.length, 5, 'the old array is not written in');
  assert.strictEqual(doc.stack.depth, 0);
  assert.strictEqual(doc.undo(), null);
}

// ── commit(): one write ───────────────────────────────────────────────────
{
  const doc = create(opened());
  const was = doc.lines, blocks = doc.blocks;
  let seen = null;
  const r = doc.commit((st) => {
    const out = commitRangeEdit(st, 3, 3, 'ONE\nmore');
    seen = { lines: doc.lines, depth: doc.stack.depth };
    return out;
  });
  assert.strictEqual(seen.lines, was, 'while the write is worked out the document reads as it was');
  assert.deepStrictEqual(doc.lines, ['# T', '', 'ONE', 'more', '', 'two']);
  assert.strictEqual(doc.lines, r.lines, 'the very array the write answered');
  assert.deepStrictEqual(was, ['# T', '', 'one', '', 'two'], 'the old array is not written in');
  assert.strictEqual(doc.stack.top(), r.op);
  assert.strictEqual(doc.stack.isDirty(), true);
  assert.strictEqual(doc.blocks, blocks, 'the block map waits for the render');

  // nothing to write: the same array, no step
  const now = doc.lines;
  assert.strictEqual(doc.commit((st) => commitRangeEdit(st, 1, 1, '# T')).op, null);
  assert.strictEqual(doc.commit(() => null), null, 'a plan that is refused outright');
  assert.strictEqual(doc.commit(() => ({ lines: ['x'], blocks: [], op: null })).op, null, 'nothing pushed, nothing written');
  assert.strictEqual(doc.lines, now);
  assert.strictEqual(doc.stack.depth, 1);
}

// ── commitBoth(): what was typed, then a structure over it ────────────────
{
  const doc = create(opened());
  const was = doc.lines, blocks = doc.blocks;
  // `one` typed into `ONE` + a line, then block 2 taken away where the typing left it.
  const both = () => doc.commitBoth((st) => commitRangeEdit(st, 3, 3, 'ONE\nmore'), (st, typed) => {
    assert.strictEqual(st.lines, typed.lines, 'the structure works on the state the typing leaves');
    assert.strictEqual(st.blocks[2].startLine, 6);
    assert.strictEqual(doc.lines, was, 'and the document still reads as it was');
    return commitRangeRemoval(st, st.blocks[2].startLine, st.blocks[2].endLine);
  });
  let w = both();
  assert.deepStrictEqual(doc.lines, ['# T', '', 'ONE', 'more']);
  assert.strictEqual(doc.stack.depth, 2);
  assert.strictEqual(doc.stack.top(), w.result.op);
  assert.strictEqual(doc.blocks, blocks);
  doc.rollback(w.result);
  assert.deepStrictEqual(doc.lines, w.typed.lines, 'the structure alone');
  doc.rollback(w.typed);
  assert.deepStrictEqual(doc.lines, was);
  assert.strictEqual(doc.stack.depth, 0);

  // typed only; structure only; neither
  w = doc.commitBoth((st) => commitRangeEdit(st, 3, 3, 'ONE'), (st) => commitRangeEdit(st, 1, 1, '# T'));
  assert.strictEqual(w.result.op, null);
  assert.strictEqual(doc.lines, w.typed.lines, 'a structure that writes nothing leaves the typing');
  assert.strictEqual(doc.stack.depth, 1);
  w = doc.commitBoth((st) => commitRangeEdit(st, 3, 3, 'ONE'), (st) => commitRangeEdit(st, 5, 5, 'TWO'));
  assert.strictEqual(w.typed, null, 'typing that changed nothing is no step');
  assert.strictEqual(doc.stack.depth, 2);
  const now = doc.lines;
  w = doc.commitBoth(null, (st) => commitRangeEdit(st, 5, 5, 'TWO'));
  assert.strictEqual(doc.lines, now);
  assert.strictEqual(doc.stack.depth, 2);
}

// ── rollback(): a write whose render failed ───────────────────────────────
// `one` → `ONE`, then what the case does before the render's failure arrives.
{
  const write = (doc, line, text) => doc.commit((st) => commitRangeEdit(st, line, line, text));
  // the failed write goes, and only that one
  {
    const doc = create(opened());
    write(doc, 5, 'TWO');
    const failed = write(doc, 3, 'ONE');
    doc.rollback(failed);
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
    const same = write(doc, 3, 'one');
    assert.strictEqual(same.op, null, 'guard: unchanged text pushes nothing');
    doc.rollback(same);
    assert.strictEqual(doc.lines, before);
    assert.strictEqual(doc.stack.depth, 1, 'the earlier edit stands');
  }
  // D21: something newer on top, or the write already undone: nothing moves
  {
    const doc = create(opened());
    const failed = write(doc, 3, 'ONE');
    write(doc, 5, 'TWO');
    const now = doc.lines;
    doc.rollback(failed);
    assert.strictEqual(doc.lines, now, 'a newer write on top: the same array');
    assert.strictEqual(doc.stack.depth, 2);
    assert.deepStrictEqual(doc.stack.redoTail(), []);
  }
  // nothing left on the stack: the lines the write began from
  {
    const doc = create(opened());
    const before = doc.lines;
    const failed = write(doc, 3, 'ONE');
    doc.undo();
    doc.rollback(failed);
    assert.deepStrictEqual(doc.lines, before);
  }
  // a write that pushed no step has nothing to take back, whatever was written since
  for (const nothing of [
    (doc) => write(doc, 3, 'one'),
    (doc) => doc.commitBoth(null, (st) => commitRangeEdit(st, 3, 3, 'one')).result,
  ]) {
    const doc = create(opened());
    const same = nothing(doc);
    assert.strictEqual(same.op, null);
    const since = write(doc, 5, 'TWO');
    doc.rollback(same);
    assert.deepStrictEqual(doc.lines, ['# T', '', 'one', '', 'TWO'], 'what was written since is still there');
    assert.strictEqual(doc.stack.top(), since.op);
  }
  // every step undone to the bottom, then the failure
  {
    const doc = create(opened());
    const both = doc.commitBoth((st) => commitRangeEdit(st, 3, 3, 'ONE'), (st) => commitRangeEdit(st, 5, 5, 'TWO'));
    doc.undo(); doc.undo();
    const bare = doc.lines;
    doc.rollback(both.result);
    doc.rollback(both.typed);
    assert.strictEqual(doc.lines, bare, 'the typing does not come back without its step');
  }
  // two steps (a Markdown shortcut) go together, newest first
  {
    const doc = create(opened());
    const before = doc.lines;
    const r = doc.commit((st) => commitShortcut(st, { blockId: 1 }, ['\\# one'], ['# one'], null, null));
    assert.strictEqual(doc.stack.depth, 2, 'guard: the literal and the conversion');
    doc.rollback(r);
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

// ── drawBlocks() / undrawBlocks(): a render landed ────────────────────────
{
  const doc = create(opened());
  const was = doc.blocks, lines = doc.lines;
  const next = [block(0, 1, 5)];
  const landing = doc.drawBlocks(next);
  assert.strictEqual(doc.blocks, next);
  assert.strictEqual(doc.lines, lines);
  assert.strictEqual(doc.stack.depth, 0);
  doc.undrawBlocks(landing);
  assert.strictEqual(doc.blocks, was);
}

// ── moveBlocks() / putBlocksBack(): the block map ahead of a render ───────
{
  const doc = create(opened());
  const was = doc.blocks;
  const r = doc.commit((st) => commitRangeEdit(st, 3, 3, 'ONE\nmore'));
  doc.moveBlocks(r);
  assert.strictEqual(doc.blocks, r.blocks);
  assert.deepStrictEqual(doc.blocks.map((b) => b.startLine), [1, 3, 6]);
  doc.putBlocksBack(r);
  assert.strictEqual(doc.blocks, was);
  // rollback() takes the map back with the lines, unless a render has drawn another one
  doc.moveBlocks(r);
  doc.rollback(r);
  assert.deepStrictEqual(doc.lines, opened().lines);
  assert.strictEqual(doc.blocks, was);
  const twice = doc.commit((st) => commitRangeEdit(st, 3, 3, 'ONE\nmore'));
  doc.moveBlocks(twice);
  const drawn = [block(0, 1), block(1, 3)];
  doc.drawBlocks(drawn);
  doc.rollback(twice);
  assert.strictEqual(doc.blocks, drawn);
  doc.drawBlocks(was);
  // a write that changed nothing leaves the very map that was there
  const same = doc.commitBoth(null, (st) => commitRangeEdit(st, 1, 1, '# T')).result;
  doc.moveBlocks(same);
  assert.strictEqual(doc.blocks, was);
  assert.throws(() => doc.moveBlocks({ blocks: [] }), /not a write of this document/);
  assert.strictEqual(doc.blocks, was);
}

// ── undo() / redo() ───────────────────────────────────────────────────────
{
  const doc = create(opened());
  assert.strictEqual(doc.undo(), null);
  assert.strictEqual(doc.redo(), null);
  const first = doc.lines;
  const r = doc.commit((st) => commitRangeEdit(st, 3, 3, 'ONE'));
  const written = doc.lines;

  const u = doc.undo();
  assert.strictEqual(u.op, r.op, 'the step as it was written');
  assert.strictEqual(doc.lines, u.lines);
  assert.deepStrictEqual(doc.lines, first);
  doc.undoFailed(u);
  assert.deepStrictEqual(doc.lines, written, 'an undo that was not drawn is redone');
  assert.strictEqual(doc.stack.depth, 1);
  assert.deepStrictEqual(doc.stack.redoTail(), []);

  doc.undo();
  const again = doc.redo();
  assert.strictEqual(again.op, r.op);
  assert.deepStrictEqual(doc.lines, written);
  doc.redoFailed(again);
  assert.deepStrictEqual(doc.lines, first, 'a redo that was not drawn is undone');
  assert.deepStrictEqual(doc.stack.redoTail(), [r.op]);

  // Something was written before the failure arrived: the step and the text stay
  // together, so the undo stands, and so does what was written after it.
  doc.redo();
  const lost = doc.undo();
  const typed = doc.commit((st) => commitRangeEdit(st, 5, 5, 'TWO'));
  const now = doc.lines;
  doc.undoFailed(lost);
  assert.strictEqual(doc.lines, now);
  assert.strictEqual(doc.stack.top(), typed.op);
  // That write taken away again: a redo would bring back it, not the lost step.
  doc.undo();
  const bare = doc.lines;
  doc.undoFailed(lost);
  assert.strictEqual(doc.lines, bare, 'the step on the redo branch is another one');
  assert.deepStrictEqual(doc.stack.redoTail(), [typed.op]);

  // The same for a redo.
  const back = doc.redo();
  const more = doc.commit((st) => commitRangeEdit(st, 3, 3, 'MORE'));
  const kept = doc.lines;
  doc.redoFailed(back);
  assert.strictEqual(doc.lines, kept, 'the newer write is not the one to take back');
  assert.strictEqual(doc.stack.top(), more.op);
  doc.undo();
  doc.undo();
  const none = doc.lines;
  doc.redoFailed(back);
  assert.strictEqual(doc.lines, none, 'nor is there anything to take back when it is undone already');
}

// ── discardNewest() / putBack() ───────────────────────────────────────────
{
  const doc = create(opened());
  assert.strictEqual(doc.discardNewest(), null);
  const first = doc.lines;
  const r = doc.commit((st) => commitRangeEdit(st, 3, 3, 'ONE'));
  const written = doc.lines;
  const gone = doc.discardNewest();
  assert.strictEqual(gone.op, r.op);
  assert.deepStrictEqual(doc.lines, first);
  assert.strictEqual(doc.stack.isDirty(), false);
  assert.deepStrictEqual(doc.stack.redoTail(), [], 'nothing to redo: it was never made');
  doc.putBack(gone);
  assert.strictEqual(doc.lines, written);
  assert.strictEqual(doc.stack.top(), r.op);
  // written meanwhile: the insert stays away, the writing stays
  const again = doc.discardNewest();
  const since = doc.commit((st) => commitRangeEdit(st, 5, 5, 'TWO'));
  const now = doc.lines;
  doc.putBack(again);
  assert.strictEqual(doc.lines, now);
  assert.strictEqual(doc.stack.top(), since.op);
}

// ── saved() / overwritesDisk(): the file ──────────────────────────────────
{
  const doc = create(opened());
  doc.commit((st) => commitRangeEdit(st, 3, 3, 'ONE'));
  const token = doc.stack.saveToken();
  doc.commit((st) => commitRangeEdit(st, 5, 5, 'TWO'));   // typed while the save was out
  const lines = doc.lines;
  doc.saved(token, 200);
  assert.strictEqual(doc.mtimeMs, 200);
  assert.strictEqual(doc.stack.isDirty(), true, 'the file holds what was sent, not what is here now');
  assert.strictEqual(doc.lines, lines);
  doc.undo();
  assert.strictEqual(doc.stack.isDirty(), false);

  doc.overwritesDisk(300);
  assert.strictEqual(doc.mtimeMs, 300);
  assert.strictEqual(doc.stack.isDirty(), false, 'only the time the next save is based on');
}

// ── checkpoint() / returnTo() / settleBlocks(): a waveform session ────────
{
  const doc = create({ lines: ['# W', '', '```wavedrom', 'A', '```', '', 'end'],
    blocks: [block(0, 1, 1, 'heading'), block(1, 3, 5, 'code'), block(2, 7)], mtimeMs: 1 });
  const edit = doc.commit((st) => commitRangeEdit(st, 7, 7, 'END'));
  doc.undo();                                  // one step on the redo branch
  const { lines, blocks } = doc;
  const mark = doc.checkpoint();
  doc.commit((st) => commitRangeEdit(st, 4, 4, 'B\nC'));
  doc.commit((st) => commitRangeEdit(st, 4, 5, 'A'));
  assert.deepStrictEqual(doc.stack.redoTail(), [], 'guard: the first write cleared the redo branch');
  doc.returnTo(mark, 2);
  assert.strictEqual(doc.lines, lines, 'the same arrays, not equal ones');
  assert.strictEqual(doc.blocks, blocks);
  assert.strictEqual(doc.stack.depth, 0);
  assert.deepStrictEqual(doc.stack.redoTail(), [edit.op]);

  // kept: the fence grew by two lines, everything below it moved by two
  doc.commit((st) => commitRangeEdit(st, 4, 4, 'B\nC\nD'));
  assert.strictEqual(doc.blocks, blocks, 'not while the session runs');
  doc.settleBlocks(mark, 1);
  assert.deepStrictEqual(doc.blocks.map((b) => [b.startLine, b.endLine]), [[1, 1], [3, 7], [9, 9]]);
  assert.throws(() => doc.returnTo({ lines: ['x'], blocks: [], redoTail: [] }, 0), TypeError, 'only a checkpoint it made');
}

// ── follow: lines that change with a step are part of it ──────────────────
{
  const asked = [];
  // Every line 'n…' becomes 'n' and the count of lines, whatever wrote the step.
  const follow = (from, to, op) => { asked.push([from.length, to.length, op.startLine]); return to.map((l, line) => ({ line, before: l, after: l[0] === 'n' ? 'n' + to.length : l })).filter((e) => e.before !== e.after); };
  const doc = create({ lines: ['n5', '', 'one', '', 'n5'], blocks: [block(0, 1), block(1, 3), block(2, 5)], mtimeMs: 1 }, follow);
  const l0 = doc.lines;
  const r = doc.commit((st) => commitRangeEdit(st, 3, 3, 'one\ntwo'));
  assert.deepStrictEqual(doc.lines, ['n6', '', 'one', 'two', '', 'n6']);
  assert.strictEqual(r.lines, doc.lines, 'the answer is the document');
  assert.strictEqual(doc.stack.depth, 1);
  doc.undo(); assert.deepStrictEqual(doc.lines, l0);
  doc.redo(); assert.deepStrictEqual(doc.lines[5], 'n6');
  doc.rollback(r); assert.deepStrictEqual(doc.lines, l0, 'a failed render takes them back too');
  const both = doc.commitBoth((st) => commitRangeEdit(st, 3, 3, 'ONE\nTWO'), (st) => { assert.strictEqual(st.lines[0], 'n6', 'the structure is worked out on the numbered text'); return commitRangeEdit(st, 1, 1, 'n0\nx'); });
  assert.deepStrictEqual(doc.lines, ['n7', 'x', '', 'ONE', 'TWO', '', 'n7'], 'a line of the step itself too');
  doc.undo(); assert.deepStrictEqual(doc.lines, both.typed.lines);
  doc.undo(); assert.deepStrictEqual(doc.lines, l0);
  const n = asked.length;
  doc.commit((st) => commitRangeEdit(st, 3, 3, 'a\nb'), true);
  assert.deepStrictEqual([doc.lines[0], asked.length], ['n5', n], 'written as it is: nobody is asked');
  assert.strictEqual(doc.commit((st) => commitRangeEdit(st, 3, 4, 'a\nb')).op, null);
  assert.strictEqual(asked.length, n, 'no step, no question');
}

console.log('doc-state OK');
