'use strict';
// The pure half of lib/editor/page/quote-body.js: a quote's lines with their `>`
// columns off and on, and where the fenced code inside it is.
const assert = require('assert');
const { unquoted, quoteFenceRanges, quoteFenceRangesDeep, quoteStripDepth, quotePrefixed } = require('../lib/editor/page/quote-body.js');

assert.deepStrictEqual(unquoted(['> a', '>b', '   > c', '>  d', '> > e', '>', 'lazy', '    > code']),
  ['a', 'b', 'c', ' d', '> e', '', 'lazy', '    > code'], 'one column off, the space after it with it');

for (const [name, src, want] of [
  ['none', ['a', 'b'], []],
  ['one', ['a', '```js', 'x', '```', 'b'], [{ start: 1, end: 3 }]],
  ['two, tildes too', ['```', '```', '~~~', 'x', '~~~'], [{ start: 0, end: 1 }, { start: 2, end: 4 }]],
  ['a longer close, and spaces after it', ['```', 'x', '`````  '], [{ start: 0, end: 2 }]],
  ['a shorter run does not close it', ['````', '```', '````'], [{ start: 0, end: 2 }]],
  ['the other sign does not close it', ['~~~', '```', '~~~'], [{ start: 0, end: 2 }]],
  ['words behind the sign do not close it', ['```', '``` js', '```'], [{ start: 0, end: 2 }]],
  ['unclosed, to the end', ['a', '```', 'x', 'y'], [{ start: 1, end: 3 }]],
  ['a backtick in the info string is no fence', ['``` a`b', 'x'], []],
  ['a backtick in the info string of tildes is one', ['~~~ a`b', '~~~'], [{ start: 0, end: 1 }]],
  ['four spaces in is no fence', ['    ```', 'x'], []],
]) assert.deepStrictEqual(quoteFenceRanges(src), want, name);

for (const [name, src, want] of [
  ['its own, depth 0', ['a', '```', 'x', '```'], [{ start: 1, end: 3, depth: 0 }]],
  ['in a nested quote, counted in the outer lines', ['a', '> b', '> ```', '> x', '> ```', 'c'], [{ start: 2, end: 4, depth: 1 }]],
  ['two levels in', ['> > ```', '> > ```'], [{ start: 0, end: 1, depth: 2 }]],
  ['two levels in, written tight', ['>> ```', '>> ```'], [{ start: 0, end: 1, depth: 2 }]],
  ['in document order across levels', ['```', '```', '> ~~~', '> ~~~', '', '```', '```'],
    [{ start: 0, end: 1, depth: 0 }, { start: 2, end: 3, depth: 1 }, { start: 5, end: 6, depth: 0 }]],
  ['an unclosed one ends with its nested quote', ['> ```', '> x', '```', '```'], [{ start: 0, end: 1, depth: 1 }, { start: 2, end: 3, depth: 0 }]],
  ['a > inside a fence is text of it', ['```', '> x', '```'], [{ start: 0, end: 2, depth: 0 }]],
]) assert.deepStrictEqual(quoteFenceRangesDeep(src), want, name);

assert.strictEqual(quoteStripDepth('> > x', 0), '> > x');
assert.strictEqual(quoteStripDepth('> > x', 1), '> x');
assert.strictEqual(quoteStripDepth('>> x', 2), 'x');
assert.strictEqual(quoteStripDepth('> x', 2), 'x', 'fewer columns than asked');

assert.strictEqual(quotePrefixed('a\n\n  b', '> '), '> a\n>\n>   b', 'an empty line has no space behind the >');
assert.strictEqual(quotePrefixed('a\n', '> > '), '> > a\n> >');
assert.strictEqual(quotePrefixed('a\n\nb', ''), 'a\n\nb', 'a block of its own has no column');

// Off and on again gives back the lines a quote is written with.
const written = ['> ```js', '> a', '>', '>   b', '> ```'];
assert.deepStrictEqual(quotePrefixed(unquoted(written).join('\n'), '> ').split('\n'), written);

console.log('quote body lines OK');
