'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const U = require('../lib/editor/block-units.js');

const h = (text) => ({ type: 'html', text });
const p = (text) => ({ type: 'paragraph', text: text || 'p' });
const li = (indent, text) => ({ type: 'li', indent, text: text || '- i' });
const para = (indent) => ({ type: 'paragraph', para: true, indent, text: 'c' });
const row = { type: 'paragraph', blank: true, text: '' };
const FM = { type: 'frontMatter' };

// ── htmlPairs: which blocks are the two ends of one html element ─────────
const D = '<details>\n<summary>s</summary>';
[
  ['closed', [p(), h(D), p(), h('</details>'), p()], [[1, 3]]],
  ['in one block', [h(D + 'x</details>')], []],
  ['never closed', [h(D), p(), p()], []],
  ['never opened', [p(), h('</details>')], []],
  ['nested', [h(D), h(D), p(), h('</details>'), h('</details>')], [[1, 3], [0, 4]]],
  ['nested, the outer one never closed', [h(D), h(D), p(), h('</details>'), p()], [[1, 3]]],
  ['one closes and the next opens in the same block', [h(D), p(), h('</details>\n' + D), p(), h('</details>')], [[0, 2], [2, 4]]],
  ['a void tag, a self-closed one, a <p> left open', [h('<div><br><img src=x><x-a /><p>'), p(), h('</div>')], [[0, 2]]],
  ['any case, an attribute holding >', [h('<DIV title="a > b">'), p(), h('</div>')], [[0, 2]]],
  ['a tag in a comment', [h('<!-- <div> -->'), p(), h('</div>')], []],
  ['a tag in a script', [h('<script>"<div>"</script>'), p(), h('</div>')], []],
  ['a closer at the end of a paragraph', [h('<div align="center">'), p('text</div>')], [[0, 1]]],
  ['a tag in code, or escaped', [p('write `<details>` or \\<details>'), p(), h('</details>')], []],
  ['a closer right below an item, which marked leaves in it', [h(D), li(0), li(0, '- x\n</details>'), p()], [[0, 2]]],
  ['an inner one closed so: the outer closer is not taken for it', [h(D), h(D), li(0, '- x\n</details>'), p(), h('</details>')], [[1, 2], [0, 4]]],
  ['a closer in the code of an item', [h(D), li(0, '- x\n  ```\n  </details>\n  ```'), li(0, '- `</details>`'), li(0, '- y\n\n      </details>'), h('</details>')], [[0, 4]]],
  ['one opened and closed in an item', [h(D), li(0, '- <details>\n  t\n  </details>'), h('</details>')], [[0, 2]]],
  ['one opened in an item ends with it', [h(D), li(0, '- <details> t'), li(0), p(), h('</details>')], [[0, 4]]],
  ['one around an item\'s second paragraph is the list\'s own', [h(D), li(0, '- <details>'), para(1), { type: 'html', para: true, indent: 1, text: '  </details>' }, h('</details>')], [[0, 4]]],
  ['an inline tag left open', [p('Use the <b> tag.'), p(), p('Then close with </b>.')], []],
  ['an anchor left open', [h('<a id="top">'), p(), p('x</a>')], []],
  ['a container tag named in a sentence', [p('Use the <div> tag.'), p(), p('Then </div> closes it.'), h('</div>')], []],
  ['nor inside a real one', [h('<div>'), p('Use the <div> tag.'), p('Then </div> closes it.'), h('</div>')], [[0, 3]]],
  ['a tag in a fenced block', [{ type: 'code', text: '<details>' }, p(), h('</details>')], []],
].forEach(([what, recs, want]) => assert.deepStrictEqual(U.htmlPairs(recs), want, what));

// Elements laid out around every kind of block, their closing tags with and
// without a blank line above: each opener takes exactly its own element.
{
  const { buildBlockMap } = require('../lib/editor/blockmap.js');
  const LEAVES = ['para', '- x', '- x\n- y', '1. x\n   - k', '- a\n\n  second', '- a\n  - b', '> q', '| a |\n|---|\n| b |',
    '```\n<details>\n```', 'Use the <div> tag.', 'close with </div> ok', '- `</details>` code', '- a\n\n  ```\n  </details>\n  ```',
    'a <b>', '</b> z', '- <details><summary>s</summary>t</details>', '# h', '- use <details> x\n- y', '~~~\n</div>\n~~~', 'text\\</div>'];
  let seed = 5;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return Math.floor(seed / 65536) % n; };
  let tight = 0;
  for (let k = 0; k < 2000; k++) {
    const L = [];
    const els = [];
    const fill = (d) => {
      for (let i = rnd(3); i >= 0; i--) {
        if (d > 2 || rnd(3)) { L.push(...LEAVES[rnd(LEAVES.length)].split('\n'), ''); continue; }
        const tag = ['details', 'div', 'section'][rnd(3)];
        const from = L.length + 1;
        L.push('<' + tag + '>', '');
        fill(d + 1);
        if (!/^<\//.test(L[L.length - 2]) && rnd(2)) { L.pop(); tight++; }
        L.push('</' + tag + '>');
        els.push([from, L.length]);
        L.push('');
      }
    };
    fill(0);
    const map = buildBlockMap(L.join('\n')).blocks;
    const recs = map.map((r) => ({ type: r.type, para: r.listPara, indent: r.indent, blank: r.blank, text: L.slice(r.startLine - 1, r.endLine).join('\n') }));
    const pairs = U.htmlPairs(recs);
    els.forEach(([from, to]) => {
      const i = map.findIndex((r) => r.startLine === from);
      const [a, b] = U.wholeRange(pairs, i, i);
      assert.deepStrictEqual([map[a].startLine, map[b].endLine], [from, to], L.join('\n'));
    });
  }
  assert.ok(tight > 300, 'guard: closing tags right below a block');
}

// ── wholeRange ───────────────────────────────────────────────────────────
{
  const pairs = [[2, 4], [1, 6], [6, 8]];
  [[0, 0, 0, 0], [2, 2, 2, 4], [4, 4, 2, 4], [3, 3, 3, 3], [5, 5, 5, 5], [1, 1, 1, 8], [8, 8, 1, 8], [0, 2, 0, 8], [3, 5, 2, 5]]
    .forEach(([i, j, a, b]) => assert.deepStrictEqual(U.wholeRange(pairs, i, j), [a, b], i + '..' + j));
}

// ── stepOf ───────────────────────────────────────────────────────────────
const step = (recs, i, j, dir) => {
  const s = U.stepOf(recs, U.htmlPairs(recs), i, j, dir);
  return s && [s.at, s.base, s.to];
};
const LIST = [p(), li(0), li(1), li(1), li(0), para(1), li(0), p()];
[
  ['a paragraph past a paragraph', [p(), p(), p()], 0, 0, 1, [2, 0, 1]],
  ['the last one to the end', [p(), p()], 0, 0, 1, [2, 0, 1]],
  ['up', [p(), p()], 1, 1, -1, [0, 0, 0]],
  ['nothing above the first', [p(), p()], 0, 0, -1, null],
  ['nothing below the last', [p(), p()], 1, 1, 1, null],
  ['a blank row is one step', [p(), row, p()], 0, 0, 1, [2, 0, 1]],
  ['a row beside a row goes past the block behind it', [p(), row, row, p()], 1, 1, 1, [4, 0, 3]],
  ['up too', [p(), row, row], 2, 2, -1, [0, 0, 0]],
  ['the last item of a list passes the rows below it', [li(0), li(0), row, row, p(), p()], 1, 1, 1, [5, 0, 4]],
  ['and stays when nothing is behind them', [li(0), li(0), row], 1, 1, 1, null],
  ['a list of one item stops between rows', [li(0), row, row, p()], 0, 0, 1, [2, 0, 1]],
  ['nothing goes above the front matter', [FM, p()], 1, 1, -1, null],
  ['the front matter stays', [FM, p()], 0, 0, 1, null],
  ['an item with children goes past an item with a second paragraph', LIST, 1, 1, 1, [6, 0, 3]],
  ['and back', LIST, 4, 4, -1, [1, 0, 1]],
  ['an item past the item above with its second paragraph', LIST, 6, 6, -1, [4, 0, 4]],
  ['a child past its sibling', LIST, 2, 2, 1, [4, 1, 3]],
  ['the first child goes above its parent, to its level', LIST, 2, 2, -1, [1, 0, 1]],
  ['the last child goes past the next item', LIST, 3, 3, 1, [6, 0, 5]],
  ['the last item leaves the list', LIST, 6, 6, 1, [8, 0, 7]],
  ['a paragraph past a whole item, not into it', LIST, 0, 0, 1, [4, 0, 3]],
  ['and up past one', [li(0), li(1), para(2), p()], 3, 3, -1, [0, 0, 0]],
  ['a child past its parent\'s second paragraph', [li(0), li(1), para(1), li(0)], 1, 1, 1, [3, 1, 2]],
  ['a child under its parent\'s code goes above the parent', [li(0), li(0), Object.assign(para(1), { held: true }), li(1)], 3, 3, -1, [1, 0, 1]],
  ['a selection moves as one', [p(), p(), p()], 0, 1, 1, [3, 0, 1]],
  ['past a whole <details>', [p(), h(D), p(), h('</details>'), p()], 0, 0, 1, [4, 0, 3]],
  ['up past a whole <details>', [p(), h(D), p(), h('</details>'), p()], 4, 4, -1, [1, 0, 1]],
  ['a <details> past a paragraph', [p(), h(D), p(), h('</details>'), p()], 1, 3, 1, [5, 0, 2]],
  ['out of the <details> it stands in, up', [p(), h(D), p(), h('</details>'), p()], 2, 2, -1, [1, 0, 1]],
  ['and down', [p(), h(D), p(), h('</details>'), p()], 2, 2, 1, [4, 0, 3]],
  ['past nested ones', [p(), h(D), h(D), h('</details>'), h('</details>')], 0, 0, 1, [5, 0, 4]],
  ['an inner one past its neighbour only', [h(D), h(D), p(), h('</details>'), p(), h('</details>')], 1, 3, 1, [5, 0, 2]],
  ['past an unclosed one', [p(), h(D), p()], 0, 0, 1, [2, 0, 1]],
  ['out of the second of two that touch', [h(D), p(), h('</details>\n' + D), p(), h('</details>')], 3, 3, -1, [2, 0, 2]],
].forEach(([what, recs, i, j, dir, want]) => assert.deepStrictEqual(step(recs, i, j, dir), want, what));

// ── landingOf(): a drag's place is past what the item above it holds ─────
[
  ['between an item and its code', [li(0), para(1), li(0)], 1, false, 2, undefined],
  ['an item there: the same', [li(0), para(1), li(0)], 1, true, 2, undefined],
  ['between the code and the paragraph of one item', [li(0), para(1), para(1), li(0)], 2, true, 3, undefined],
  ['above a child of it: where it was dropped', [li(0), para(1), li(1)], 2, false, 2, undefined],
  ['an item below the children, above what stands under them: a child', [li(0), li(1), para(1), li(0)], 2, true, 2, 1],
  ['a block there goes past it', [li(0), li(1), para(1), li(0)], 2, false, 3, undefined],
].forEach(([what, recs, at, item, to, base]) => assert.deepStrictEqual(U.landingOf(recs, at, item), { at: to, base }, what));

// ── a figure or a table and its caption (v3.52.0) ────────────────────────
// 0 p, 1 figure, 2 its caption, 3 p, 4 a table's name, 5 the table, 6 p
const UNITS = [{ at: 1, lo: 1, hi: 2 }, { at: 5, lo: 4, hi: 5 }];
[
  ['the figure takes its caption', 1, 1, [1, 2]],
  ['the table takes its name', 5, 5, [4, 5]],
  ['a caption goes alone', 2, 2, [2, 2]],
  ['a name goes alone', 4, 4, [4, 4]],
  ['a selection that ends at the figure', 0, 1, [0, 2]],
  ['and one over both', 1, 5, [1, 5]],
].forEach(([what, i, j, want]) => assert.deepStrictEqual(U.withCaptions(UNITS, i, j), want, what));
assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 6].map((at) => U.besideCaption(UNITS, at)), [0, 1, 3, 3, 4, 4, 6], 'nothing is dropped between the two');
assert.deepStrictEqual([1, 2, 3, 4].map((at) => U.besideCaption([{ at: 2, lo: 1, hi: 3 }], at)), [1, 1, 4, 4], 'anchor, figure, caption: below the figure is below all');
const SEVEN = [p(), p(), p(), p(), p(), p(), p()];
const PAIRS = UNITS.map((u) => [u.lo, u.hi]);
[
  ['a paragraph past a figure and its caption', 3, 3, -1, { at: 1, base: 0, from: 3, to: 1 }],
  ['a figure and its caption past a table and its name', 1, 2, 1, { at: 4, base: 0, from: 1, to: 2 }],
  ['a caption alone past its own figure only', 2, 2, -1, { at: 1, base: 0, from: 2, to: 1 }],
].forEach(([what, i, j, dir, want]) => assert.deepStrictEqual(U.stepOf(SEVEN, PAIRS, i, j, dir), want, what));

// ── how the page loads it ────────────────────────────────────────────────
const SRC = fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', 'block-units.js'), 'utf8');
assert.ok(!/<\/script/i.test(SRC), 'block-units.js is interpolated into a script tag');
const root = {};
new Function('self', 'module', SRC)(root, undefined);
assert.deepStrictEqual(Object.keys(root.md2docBlockUnits), Object.keys(U));
console.log('block-units.test.js: OK');
