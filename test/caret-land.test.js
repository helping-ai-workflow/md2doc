'use strict';
// The pure half of lib/editor/page/caret-land.js: where a change ends, and where
// a place in a block's source is in the text the page shows.
const assert = require('assert');
const { changeEnd, endOfChange, shownPlace } = require('../lib/editor/page/caret-land.js');
const findMd = require('../lib/editor/find-md.js');

for (const [now, was, want] of [
  ['ab', 'ab', null], ['ab', 'aXb', 1], ['aXb', 'ab', 2], ['', 'abc', 0], ['abc', '', 3],
  ['aaa', 'aa', 3], ['one two', 'one 2', 7],
]) assert.strictEqual((changeEnd(now, was) || { end: null }).end, want, JSON.stringify([now, was]));

for (const [name, now, was, want] of [
  ['an Enter at the end of an item taken back', ['- one', '- two'], ['- one', '- two', '-'], { row: 1, col: 5 }],
  ['an Enter in the middle of one', ['- two'], ['- t', '- wo'], { row: 0, col: 3 }],
  ['that Enter again', ['- t', '- wo'], ['- two'], { row: 1, col: 2 }],
  ['a deleted block brought back with its blank line', ['Alpha.', ''], [], { row: 0, col: 6 }],
  ['an Enter in a numbered list, the numbers below one less', ['1. one', '2. two', '3. three'], ['1. one', '2. two', '3.', '4. three'], { row: 1, col: 6 }],
  ['the same, the op starting at the new item', ['2. two'], ['2. ', '3. two'], { row: -1, col: Infinity }],
  ['in the middle of item 10', ['10. two', '11. three'], ['10. t', '11. wo', '12. three'], { row: 0, col: 5 }],
  ['nothing written', [], ['x'], null],
  ['nothing changed', ['abc'], ['abc'], { row: 0, col: 3 }],
]) assert.deepStrictEqual(endOfChange(now, was), want, name);

// `|` marks the place in the source and, in the last column, in the text shown.
for (const [name, kind, source, shown] of [
  ['plain', 'paragraph', 'Al|pha', 'Al|pha'],
  ['behind a mark', 'paragraph', 'a **bold** t|ext', 'a bold t|ext'],
  ['inside a mark', 'paragraph', 'a **bo|ld** text', 'a bo|ld text'],
  ['after a space', 'paragraph', 'one |two', 'one |two'],
  ['the start of a list item', 'li', '- |two', '|two'],
  ['the start of the second line', 'paragraph', 'one\n|two', 'one |two'],
  ['the start of a heading', 'heading', '## |Two', '|Two'],
  ['in a link', 'paragraph', 'see [the d|oc](x.md) now', 'see the d|oc now'],
]) {
  const src = source.replace('|', '');
  const at = shownPlace(shown.replace('|', ''), findMd.visibleText(src, kind), src, source.indexOf('|'));
  assert.strictEqual(at, shown.indexOf('|'), name);
}
console.log('caret-land.test.js OK');
