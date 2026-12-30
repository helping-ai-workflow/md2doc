'use strict';
// lib/editor/keep-md.js: an edited text keeps the author's spelling of
// everything that was not edited. [source, what the editor wrote, expected].
const assert = require('assert');
const { keepSpelling, linkDefs, readsAsFormula } = require('../lib/editor/keep-md.js');
const defs = linkDefs(['# D', '[r]: http://r.r', '[^1]: note', 'text [x]: y']);
assert.strictEqual(defs, '[r]: http://r.r', 'link definitions only');
[
  ['See https://a.b/c?x=1&y=2 now', 'See [https://a.b/c?x=1&y=2](https://a.b/c?x=1&y=2) nowQ', 'See https://a.b/c?x=1&y=2 nowQ'],
  ['www.a.com, j@a.com now', '[www.a.com](http://www.a.com), [j@a.com](mailto:j@a.com) nowQ', 'www.a.com, j@a.com nowQ'],
  ['<https://a.b> <j@a.com> now', '[https://a.b](https://a.b) [j@a.com](mailto:j@a.com) nowQ', '<https://a.b> <j@a.com> nowQ'],
  ['[t][r] and [r] now', '[t](http://r.r) and [r](http://r.r) nowQ', '[t][r] and [r] nowQ'],
  ['[t][r] now', '[tX](http://r.r) now', '[tX][r] now'],
  ['A &amp; b &#169; c\\# 1\\. now', 'A & b © c# 1. nowQ', 'A &amp; b &#169; c\\# 1\\. nowQ'],
  ['one  \ntwo now', 'one\\\ntwo nowQ', 'one  \ntwo nowQ'],
  ['_em_ and __st__ <b>x</b> now', '*em* and **st** **x** nowQ', '_em_ and __st__ <b>x</b> nowQ'],
  ['a * b [x] < 5 ~5 now', 'a \\* b \\[x\\] &lt; 5 \\~5 nowQ', 'a * b [x] < 5 ~5 nowQ'],
  ['- _a_ b', '* *a* bc', '* _a_ bc'],                       // the marker is the list's own
  ['    - _a_ b', '    - *a* bc', '    - _a_ bc'],             // a deep item is no code block
  ['[^1]: note https://a.b', '[^1]: noteQ [https://a.b](https://a.b)', '[^1]: noteQ https://a.b'],
  ['See https://a.b', 'See [https://a.b](https://a.b) more', 'See https://a.b more'],
  ['<https://a.b>', 'Q [https://a.b](https://a.b) more', 'Q <https://a.b> more'],
  ['a@b.c, www.a.b', '[a@b.c](mailto:a@b.c), [www.a.b](http://www.a.b)Q', 'a@b.c, [www.a.b](http://www.a.b)Q'],
  ['~x~ a ~5 b ~6 c^2 _d_', '~x~ a \\~5 b \\~6 c\\^2 *d* Q', '~x~ a ~5 b ~6 c^2 _d_ Q'],
  ['a ~x\\~y~ b', 'a ~x\\\\~y~ bN', 'a ~x\\~y~ bN'],
  ['a ~5~ b', 'a \\~5\\~ b', 'a \\~5~ b'],                       // a subscript taken off
  // A mark's opening and its closing tag go back together, or not at all.
  ['See <b>A</b> and <b>B</b> now.', 'See **the A** and **B** now.', 'See **the A** and <b>B</b> now.'],
  ['See <b>A</b> and <b>B</b> now.', 'See **A** and **B x** now.', 'See <b>A</b> and **B x** now.'],
  ['<i>A</i> <s>B</s> <i>C</i> <s>D</s>', '*A x* ~~B~~ *C* ~~D y~~', '*A x* ~~B~~ <i>C</i> ~~D y~~'],
  // An edit always stays.
  ['a _b_ c', 'a b c', 'a b c'],
  ['16*1024 x', '16\\*1024\\*8 x', '16*1024\\*8 x'],
  ['a * b', 'a \\*b\\*', 'a *b\\*'],
  ['\\## x', '##x', '##x'],                                     // the line start's own escape goes
  ['##  foo _a_', '## foo *a* b', '## foo _a_ b'],
  ['a <!-- c --> _b_ d', 'a <!-- c --> *b* dx', 'a <!-- c --> _b_ dx'],
  ['a <!-- c -->b d', 'ab d', 'a<!-- c -->b d'],                // nor does one go with it
  ['a <!-- c --><!-- d --> b', 'ab', 'a<!-- c --><!-- d -->b'],
  ['a <!-- c -->b d', 'a<!-- c -->b d', 'a<!-- c -->b d'],       // the space beside a comment is an edit
  ['a <!-- c --> d', 'a d <!-- c -->x', 'a d <!-- c -->x'],      // nor written twice
  ['&copy; 2024', '\\&copy; 2024', '\\&copy; 2024'],
  ['word', 'word ', 'word '],
  ['## Sub', '## \u00a0Sub', '## \u00a0Sub'],
  ['x^2^ y', 'x\\^2\\^ y', 'x\\^2^ y'],                      // a superscript taken off
  ['see [[doc]] y', 'see \\[\\[doc\\]\\] y', 'see \\[\\[doc\\]\\] y'], // a citation made text
  // A formula and a citation are what their source says: an edit in one stays.
  ['Set ${1,2}$ _here_.', 'Set $\\{1,2\\}$ *here*.', 'Set $\\{1,2\\}$ _here_.'],
  ['$a\\,b$ x', '$a,b$ x', '$a,b$ x'],
  ['為$a\\;b\\{c\\}$是 _x_', '為$a;b{c}$是 *x*', '為$a;b{c}$是 _x_'],
  ['> $$\n> a\\,b\n> $$', '> $$\n> a,b\n> $$', '> $$\n> a,b\n> $$'],
  ['see \\[[[doc, §2]] _x_', 'see \\[[[doc, §2]] *x* y', 'see \\[[[doc, §2]] _x_ y'],
  ['https://a.b/c $a<b$ 3 $\\{a\\}$ x', '[https://a.b/c](https://a.b/c) $p(a)$ 3 $\\{a\\}$ x', 'https://a.b/c $p(a)$ 3 $\\{a\\}$ x'],
  ['see [[doc\\_a]] x', 'see [[doc_a]] x', 'see [[doc_a]] x'],
  ['cost $5 and $6 _x_', 'cost \\$5 and \\$6 *x* y', 'cost $5 and $6 _x_ y'],
].forEach(([source, text, want]) => {
  const got = keepSpelling(source, text, defs);
  assert.strictEqual(got, want, 'keep: ' + JSON.stringify([source, text]));
  assert.strictEqual(got.split('\n').length, text.split('\n').length, 'the number of lines stays');
});
{ // The slowest text it still compares, and one past that: left as written.
  const long = (n) => Array.from({ length: n }, (_, i) => 'w' + i + ' _e_ https://a.b/' + i).join(' ');
  const written = (t) => t.replace(/_e_/g, '*e*').replace(/https:\S+/g, '[$&]($&)') + ' Q';
  const t0 = Date.now();
  const got = keepSpelling(long(92), written(long(92)), '');
  const ms = Date.now() - t0;
  assert.ok(got === long(92) + ' Q', 'a long paragraph is compared, not given up');
  assert.ok(ms < 1500, 'and stays bounded: ' + ms + ' ms');
  assert.ok(keepSpelling(long(94), written(long(94)), '') === written(long(94)), 'past the limit nothing is put back');
}
{ // One formula, or something the file would read otherwise.
  for (const [md, block, want] of [['$x$', false, true], ['$$x$$', false, true], ['$x\\$', false, false], ['$x\\\\$', false, true],
    ['$x$z$', false, false], ['$x\\$z$', false, true], ['$\\text{a$b$}$', false, false], ['$$\na\n\nb\n$$', true, true],
    ['$$\na\\\n$$', true, false], ['$$\na\\\\\n$$', true, true], ['$$\na\n$$\nb\n$$', true, false], ['$\na\n$', true, true]]) {
    assert.strictEqual(readsAsFormula(md, block), want, 'one formula: ' + JSON.stringify(md));
  }
  const fs = require('fs');
  const own = fs.readFileSync(require.resolve('../lib/editor/keep-md.js'), 'utf8');
  const rule = (f, re) => re.exec(fs.readFileSync(require.resolve(f), 'utf8'))[0].replace(/^const blockRule/, 'const BLOCK_MATH_RULE');
  for (const r of [rule('../lib/md2doc.js', /const CJK_MATH_NEIGHBOUR = [^\n]*/), rule('../lib/md2doc.js', /const INLINE_MATH_RULE = [^;]*;/),
    ...['~(?=\\S)([^~\\s\\n]+)~', '\\^(?=\\S)([^^\\s\\n]+)\\^'].map((r) => { assert.ok(fs.readFileSync(require.resolve('../lib/md2doc.js'), 'utf8').includes('/^' + r + '/'), r); return '/^' + r + '/'; }),
    rule('marked-katex-extension', /const blockRule = [^\n]*/)]) assert.ok(own.includes(r), 'the page\'s own rule: ' + r);
}
assert.strictEqual(keepSpelling('bbb [r]', 'bbb [r](http://x.y)Z', '[r]: http://x.y'), 'bbb [r]Z', 'a letter right after a link by reference');
assert.strictEqual(require('../lib/editor/keep-md.js').linkDefs(['> [r]: http://x.y', '  [q]: http://q', '[^1]: n']), '[r]: http://x.y\n[q]: http://q');
console.log('keep-md.test.js OK');
