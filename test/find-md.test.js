'use strict';
// v3.27.0 (5): the pure core of find & replace (lib/editor/find-md.js) — the
// visible text of a block built from its source, the map back into the
// source, matching, and replacements that never touch a syntax marker.
const assert = require('assert');
const f = require('../lib/editor/find-md.js');

const vis = (src, kind) => f.visibleText(src, kind).text;
const rep = (src, kind, q, r, o) => {
  const v = f.visibleText(src, kind);
  return f.replaceMatches(src, v.map, f.findAll(v.text, q, o), r);
};

// kindOf: the block map's type and, for a fence, its language.
assert.strictEqual(f.kindOf('paragraph', 'x'), 'paragraph');
assert.strictEqual(f.kindOf('code', '```js\nx\n```'), 'code');
assert.strictEqual(f.kindOf('code', '    x'), 'code');
for (const lang of ['mermaid', 'dot', 'graphviz', 'wavedrom', 'math']) assert.strictEqual(f.kindOf('code', '```' + lang + '\nx\n```'), 'diagram', lang);
assert.strictEqual(f.kindOf('paragraph', '$$\nx\n$$'), 'diagram', 'a display-math block');
assert.strictEqual(f.kindOf('hr', '---'), 'none');
assert.strictEqual(f.kindOf('html', '<div>x</div>'), 'none');
assert.strictEqual(f.kindOf('li', '- x'), 'li');

// The visible text: markers, URLs, images, tags and inline math left out.
assert.strictEqual(vis('Use `a_b` and **bold** or [label *em*](http://u/a_b).', 'paragraph'), 'Use a_b and bold or label em.');
assert.strictEqual(vis('x ![alt](p.png "T") y <b>z</b> $m^2$ w', 'paragraph'), 'x  y z  w');
assert.strictEqual(vis('a &amp; b \\* c', 'paragraph'), 'a & b * c');
assert.strictEqual(vis('## Head ##', 'heading'), 'Head');
assert.strictEqual(vis('Setext', 'heading'), 'Setext');
assert.strictEqual(vis('    - [x] done `c`', 'li'), 'done c');
assert.strictEqual(vis('12. twelve', 'li'), 'twelve');
assert.strictEqual(vis('> one\n> > two', 'blockquote'), 'one\ntwo');
assert.strictEqual(vis('| A | `b` |\n|---|---|\n| c\\|d | e |', 'table'), 'A\nb\nc|d\ne');
assert.strictEqual(vis('```js\nconst x = 1;\n```', 'code'), 'const x = 1;');
assert.strictEqual(vis('~~~\na\nb\n~~~', 'code'), 'a\nb');
assert.strictEqual(vis('    indented', 'code'), 'indented');
assert.strictEqual(vis('```mermaid\ngraph TD\n```', 'diagram'), 'graph TD');
assert.strictEqual(vis('---', 'none'), '');

// Matching: case-insensitive by default, whole words on request, left to
// right, non-overlapping.
assert.deepStrictEqual(f.findAll('Foo foo FOO', 'foo'), [{ start: 0, end: 3 }, { start: 4, end: 7 }, { start: 8, end: 11 }]);
assert.deepStrictEqual(f.findAll('Foo foo FOO', 'foo', { caseSensitive: true }), [{ start: 4, end: 7 }]);
assert.deepStrictEqual(f.findAll('foo fooBar barfoo foo_1 foo.', 'foo', { wholeWord: true }).map((m) => m.start), [0, 24]);
assert.deepStrictEqual(f.findAll('aaaa', 'aa'), [{ start: 0, end: 2 }, { start: 2, end: 4 }]);
assert.deepStrictEqual(f.findAll('x', ''), []);
assert.deepStrictEqual(f.findAll('訊號 tx 訊號', '訊號').length, 2);

// Replacement: inside a code span, bold, a link label, a table cell, a code
// block; never the URL, never across a marker, an escape or an entity.
assert.deepStrictEqual(rep('`tx` **tx** [tx](http://tx)', 'paragraph', 'tx', 'RX'), { src: '`RX` **RX** [RX](http://tx)', replaced: 3, skipped: 0 });
assert.deepStrictEqual(rep('a*b* stays', 'paragraph', 'ab', 'Z'), { src: 'a*b* stays', replaced: 0, skipped: 1 });
assert.deepStrictEqual(rep('a\\_b', 'paragraph', 'a_b', 'Z'), { src: 'a\\_b', replaced: 0, skipped: 1 });
assert.deepStrictEqual(rep('a &amp; b', 'paragraph', '&', '+'), { src: 'a &amp; b', replaced: 0, skipped: 1 });
assert.deepStrictEqual(rep('| h |\n|---|\n| aa |', 'table', 'a', 'b'), { src: '| h |\n|---|\n| bb |', replaced: 2, skipped: 0 });
assert.deepStrictEqual(rep('> quote one\n> two', 'blockquote', 'two', '2'), { src: '> quote one\n> 2', replaced: 1, skipped: 0 });
assert.deepStrictEqual(rep('- [ ] task a', 'li', 'a', 'b'), { src: '- [ ] tbsk b', replaced: 2, skipped: 0 });
assert.deepStrictEqual(rep('```js\nab = ab;\n```', 'code', 'ab', 'x'), { src: '```js\nx = x;\n```', replaced: 2, skipped: 0 });
assert.deepStrictEqual(rep('## a ##', 'heading', 'a', 'b'), { src: '## b ##', replaced: 1, skipped: 0 });
// The replacement goes in as typed, and the line count never changes.
assert.strictEqual(rep('one two', 'paragraph', 'two', '**2**').src, 'one **2**');
assert.strictEqual(f.sourceRange([0, 1, 2], { start: 0, end: 3 }).end, 3);
assert.strictEqual(f.sourceRange([0, 2], { start: 0, end: 2 }), null);
assert.strictEqual(f.sourceRange([-1, 1], { start: 0, end: 2 }), null);

// The names a document defines are not words: a picture's label, a link's, a
// footnote's. The words that are a link's name too are found, not written over.
const DOC = ['[r]: a.png', '[^r]: note'];
const repIn = (src, kind) => { const v = f.visibleText(src, kind, DOC); return f.replaceMatches(src, v.map, f.findAll(v.text, 'r', {}), 'Q'); };
assert.deepStrictEqual(repIn('r ![alt r][r] [word][r] [r] [r][] ![r] [^r]', 'paragraph'),
  { src: 'Q ![alt r][r] [woQd][r] [r] [r][] ![r] [^r]', replaced: 2, skipped: 2 });
assert.deepStrictEqual(repIn('- a r ![][r]\n\n  [r]: u', 'li'), { src: '- a Q ![][r]\n\n  [r]: u', replaced: 1, skipped: 0 });
assert.deepStrictEqual(repIn('> r ![][r]\n>\n> [r]: u', 'blockquote'), { src: '> Q ![][r]\n>\n> [r]: u', replaced: 1, skipped: 0 });
// A line that only looks like a definition is on the page: what goes on a paragraph, or has no address.
for (const [src, kind, text] of [
  ['> Note\n> [TODO]: fix the clock', 'blockquote', 'Note\n[TODO]: fix the clock'],
  ['- a\n  [TODO]: fix the clock too', 'li', 'a\n  [TODO]: fix the clock too'],
  ['- a\n\n  [TODO]: fix the clock', 'li', 'a\n\n  [TODO]: fix the clock'],
  ['    - a\n\n      [q]: http://x', 'li', 'a'],
  ['> a\n>\n> [q]:\n> http://x\n>\n> b', 'blockquote', 'a\nb'],
  ['- a\n  [^1]: note', 'li', 'a'],
]) assert.strictEqual(f.visibleText(src, kind, src.split('\n')).text.replace(/\s*\n\s*\n\s*/g, src.includes('q]') ? '\n' : '\n\n  ').trim(), text, src);
assert.deepStrictEqual(repIn('| r ![x][r] |\n|---|\n| [no][z] r |', 'table'), { src: '| Q ![x][r] |\n|---|\n| [no][z] Q |', replaced: 2, skipped: 0 });
// A name nobody defines is text, as it is on the page.
assert.strictEqual(repIn('![alt][zr]', 'paragraph').src, '![alt][zQ]');

console.log('find-md.test.js OK');
