'use strict';
// lib/editor/doc-state.js: the document the edit page holds, and the named
// actions that are the only way to change it.
const assert = require('assert');
const { create } = require('../lib/editor/doc-state.js');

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

console.log('doc-state OK');
