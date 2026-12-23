'use strict';
// v3.42.0: the pure half of the Markdown pane (lib/editor/md-pane.js) and the
// commit it makes (commitSourceText() in lib/editor/client.js). The page's half
// is driven in test/editor-click.test.js (「mdpane:」).
const assert = require('assert');
const p = require('../lib/editor/md-pane.js');
const { commitSourceText } = require('../lib/editor/client.js');
const ops = require('../lib/editor/lineops.js');

// The button: three views round and round; the title names both ends.
assert.deepStrictEqual(['page', 'split', 'src'].map(p.nextMode), ['split', 'src', 'page']);
assert.deepStrictEqual(['page', 'split', 'src'].map((m) => p.modeButton(m)), [
  { icon: 'file-text', title: '目前：頁面。按一下換成並排預覽 (Ctrl+Alt+M)' },
  { icon: 'columns-2', title: '目前：並排預覽。按一下換成純原始碼 (Ctrl+Alt+M)' },
  { icon: 'code', title: '目前：純原始碼。按一下換成頁面 (Ctrl+Alt+M)' },
]);

// changedRun: the smallest run of lines, 1-based; `to` = `from` - 1 inserts.
assert.strictEqual(p.changedRun(['a', 'b'], ['a', 'b']), null);
assert.deepStrictEqual(p.changedRun(['a', 'b', 'c'], ['a', 'X', 'c']), { from: 2, to: 2, after: ['X'] });
assert.deepStrictEqual(p.changedRun(['a', 'c'], ['a', 'b', 'c']), { from: 2, to: 1, after: ['b'] });
assert.deepStrictEqual(p.changedRun(['a', 'b', 'c'], ['a', 'c']), { from: 2, to: 2, after: [] });
assert.deepStrictEqual(p.changedRun(['a', 'a'], ['a', 'a', 'a']), { from: 3, to: 2, after: ['a'] }, 'repeated lines do not overlap');
assert.deepStrictEqual(p.changedRun([''], ['x', '']), { from: 1, to: 0, after: ['x'] });

// commitSourceText: exactly the text typed, one op, blocks after it moved.
for (const [from, to] of [
  ['# D\n\nAlpha.\n\nOmega.\n', '# D\n\nAlpha.\nmore\n\nOmega.\n'],
  ['# D\n\nAlpha.\n', ''],
  ['', '# D\n\n\n\n'],
  ['- a\n  - b\n', '- a\n\n\n   b  \n'],
]) {
  const stack = new ops.UndoStack();
  const lines = from.split('\n');
  const r = commitSourceText({ lines, blocks: [], stack }, to, p.changedRun);
  assert.strictEqual(r.lines.join('\n'), to);
  assert.strictEqual(stack.undo(r.lines).lines.join('\n'), from, 'one undo is the text before');
}
{
  const stack = new ops.UndoStack();
  const blocks = [{ id: 0, startLine: 1, endLine: 1 }, { id: 1, startLine: 3, endLine: 3 }, { id: 2, startLine: 5, endLine: 5 }];
  const r = commitSourceText({ lines: ['# D', '', 'A', '', 'Z'], blocks, stack }, '# D\n\nA\nA2\n\nZ', p.changedRun);
  assert.deepStrictEqual(r.blocks.map((b) => b.startLine), [1, 3, 6]);
  assert.strictEqual(commitSourceText({ lines: ['a'], blocks: [], stack }, 'a', p.changedRun).op, null, 'no change, no op');
}

// The caret after an outside change (undo): past what changed.
assert.strictEqual(p.caretAfterChange('abXYcd', 'abcd'), 2);
assert.strictEqual(p.caretAfterChange('abcd', 'abXYcd'), 4);

// The coloured copy reads exactly as the line does, whatever is on it.
const text = ['---', 'title: x', '---', '# A <b> & c', '', '> - [ ] **b** `a*b*` [l](u) ![i](p)', '| a | b |', '```js', '# not a heading', '~~~', '```', '## B',
  '1. x', '`` ` ``', '**open', '~~~', 'in', '~~~~', 'out `a', '\t code', '<script>'];
const html = p.highlightLines(text);
const plain = (h) => h.replace(/<\/?span[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
assert.deepStrictEqual(html.map(plain), text);
const cls = (i) => (html[i].match(/ed-md-[a-z]+/g) || []).map((c) => c.slice(6)).join();
assert.deepStrictEqual([3, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 17, 18].map(cls),
  ['head', 'mark,strong,code,link,link', 'mark,mark,mark', 'mark', 'fenced', 'fenced', 'mark', 'head', 'mark', '', 'fenced', 'mark', ''],
  'a fence is one colour until its own closing line');

// Places between two anchors are interpolated, both ways.
const map = [[0, 40], [100, 140], [200, 440]];
assert.deepStrictEqual([0, 50, 150, 200].map((y) => p.mapY(map, y, 0)), [40, 90, 290, 440]);
assert.deepStrictEqual([40, 90, 290, 440].map((y) => p.mapY(map, y, 1)), [0, 50, 150, 200]);

assert.ok(!/<\/script/i.test(require('fs').readFileSync(require.resolve('../lib/editor/md-pane.js'), 'utf8')), 'inlined into a script tag');
console.log('md-pane.test.js OK');
