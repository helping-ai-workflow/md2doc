'use strict';
// lib/editor/keep-md.js: an edited text keeps the author's spelling of
// everything that was not edited. [source, what the editor wrote, expected].
const assert = require('assert');
const { keepSpelling, linkDefs } = require('../lib/editor/keep-md.js');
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
  // An edit always stays.
  ['a _b_ c', 'a b c', 'a b c'],
  ['16*1024 x', '16\\*1024\\*8 x', '16*1024\\*8 x'],
  ['a * b', 'a \\*b\\*', 'a *b\\*'],
  ['\\## x', '##x', '##x'],                                     // the line start's own escape goes
  ['##  foo _a_', '## foo *a* b', '## foo _a_ b'],
  ['a <!-- c --> _b_ d', 'a *b* dx', 'a <!-- c --> _b_ dx'],     // a comment is never lost
  ['a <!-- c --> d', 'a d <!-- c -->x', 'a d <!-- c -->x'],      // nor written twice
  ['&copy; 2024', '\\&copy; 2024', '\\&copy; 2024'],
  ['word', 'word ', 'word '],
  ['## Sub', '## \u00a0Sub', '## \u00a0Sub'],
  ['x^2^ y', 'x\\^2\\^ y', 'x\\^2\\^ y'],                      // a superscript taken off
  ['see [[doc]] y', 'see \\[\\[doc\\]\\] y', 'see [\\[doc]] y'], // a citation made text
].forEach(([source, text, want]) => {
  const got = keepSpelling(source, text, defs);
  assert.strictEqual(got, want, 'keep: ' + JSON.stringify([source, text]));
  assert.strictEqual(got.split('\n').length, text.split('\n').length, 'the number of lines stays');
});
{
  const long = Array.from({ length: 900 }, (_, i) => 'w' + i + ' _e_ https://a.b/' + i).join(' ');
  const t0 = Date.now();
  keepSpelling(long, long.replace(/_e_/g, '*e*').replace(/https:\S+/g, '[$&]($&)') + 'Q', '');
  assert.ok(Date.now() - t0 < 1500, 'a very long paragraph stays bounded: ' + (Date.now() - t0) + ' ms');
}
console.log('keep-md.test.js OK');
