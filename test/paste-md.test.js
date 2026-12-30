'use strict';
const assert = require('assert');
// The page has the browser's DOMParser; here it is turndown's own.
const domino = require(require.resolve('@mixmark-io/domino', { paths: [require.resolve('turndown')] }));
global.DOMParser = class { parseFromString(html) { return domino.createDocument(html); } };
const pm = require('../lib/editor/paste-md.js');

let checks = 0;
function ok(actual, msg) {
  assert.ok(actual, msg);
  checks += 1;
}
function eq(actual, expected, msg) {
  assert.deepStrictEqual(actual, expected, msg + '\n  actual:   ' + JSON.stringify(actual) +
    '\n  expected: ' + JSON.stringify(expected));
  checks += 1;
}

// --- htmlToMarkdown: fixed turndown configuration (ATX heading, `-` bullet,
//     fenced code) plus the GFM shapes turndown's core does not ship --------

eq(pm.htmlToMarkdown('<h2>Title</h2>'), '## Title', 'h2 -> ATX heading');
eq(pm.htmlToMarkdown('<h1>One</h1>'), '# One', 'h1 -> ATX heading');

const emphasis = pm.htmlToMarkdown('<p><strong>b</strong> <em>i</em> <del>d</del></p>');
ok(emphasis.includes('**b**'), 'strong -> **');
ok(emphasis.includes('*i*'), 'em -> *');
ok(emphasis.includes('~~d~~'), 'del -> ~~');

const strike = pm.htmlToMarkdown('<p><s>s1</s> <strike>s2</strike></p>');
ok(strike.includes('~~s1~~'), 's -> ~~');
ok(strike.includes('~~s2~~'), 'strike -> ~~');

const list = pm.htmlToMarkdown('<ul><li>alpha</li><li>beta</li></ul>');
ok(/^-\s+alpha$/m.test(list), 'ul li -> "- " bullet, alpha line');
ok(/^-\s+beta$/m.test(list), 'ul li -> "- " bullet, beta line');

const code = pm.htmlToMarkdown('<pre><code>const a = 1;</code></pre>');
eq(code, '```\nconst a = 1;\n```', 'pre>code -> fenced code block');

const codeWithLang = pm.htmlToMarkdown('<pre><code class="language-js">const a = 1;</code></pre>');
ok(codeWithLang.startsWith('```'), 'pre>code with a language class still fences');
ok(codeWithLang.includes('const a = 1;'), 'fenced code keeps the body');

const table = pm.htmlToMarkdown(
  '<table><thead><tr><th>A</th><th>B</th></tr></thead>' +
  '<tbody><tr><td>1</td><td>2</td></tr></tbody></table>'
);
const tableLines = table.split('\n').filter((l) => l !== '');
eq(tableLines[0], '| A | B |', 'table header row');
ok(/^\|\s*---\s*\|\s*---\s*\|$/.test(tableLines[1]), 'table separator row');
eq(tableLines[2], '| 1 | 2 |', 'table data row');

// A table with no <thead>/<th> still needs a separator row to lex as GFM.
const tableNoHead = pm.htmlToMarkdown('<table><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>');
const noHeadLines = tableNoHead.split('\n').filter((l) => l !== '');
eq(noHeadLines[0], '| 1 | 2 |', 'headerless table: first row becomes the header row');
ok(/^\|\s*---\s*\|\s*---\s*\|$/.test(noHeadLines[1]), 'headerless table: synthesized separator row');
eq(noHeadLines[2], '| 3 | 4 |', 'headerless table: second row is data');

// Fix-round-1, Critical: a literal `|` in cell content used to add a
// phantom column instead of being escaped. Exact HTML from the review.
const pipeTable = pm.htmlToMarkdown(
  '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>a|b</td><td>2</td></tr></tbody></table>'
);
const pipeLines = pipeTable.split('\n').filter((l) => l !== '');
eq(pipeLines[0], '| A | B |', 'pipe-in-cell: header row unaffected');
eq(pipeLines[2], '| a\\|b | 2 |', 'pipe-in-cell: literal | is escaped as \\|, not a phantom column');
eq((pipeLines[2].match(/(?<!\\)\|/g) || []).length, 3,
  'pipe-in-cell: exactly 3 unescaped | (2 columns) -- the pre-fix bug produced 4');

// Fix-round-1, Important: colspan used to leave the row short of the
// table's real width. Exact HTML from the review.
const colspanTable = pm.htmlToMarkdown(
  '<table><thead><tr><th colspan=2>AB</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>'
);
const colspanLines = colspanTable.split('\n').filter((l) => l !== '');
eq(colspanLines[0], '| AB |  |', 'colspan=2 header expands to 2 cells, the second one empty');
ok(/^\|\s*---\s*\|\s*---\s*\|$/.test(colspanLines[1]), 'colspan: separator row has 2 columns, matching the body');
eq(colspanLines[2], '| 1 | 2 |', 'colspan: body row unaffected, now aligned to the header width');

// Fix-round-1, Important: a nested <table> inside a <td>. After the pipe
// escape and the rectangle normalization above, the inner table's own
// pipes/newlines must collapse into ONE escaped, single-line outer cell
// (not a stream of stray pipes that breaks the outer row's lex).
const nestedTable = pm.htmlToMarkdown(
  '<table><tbody><tr><td><table><tr><td>x</td><td>y</td></tr></table></td><td>z</td></tr></tbody></table>'
);
const nestedLines = nestedTable.split('\n').filter((l) => l !== '');
eq(nestedLines.length, 2, 'nested table: outer table is exactly 2 lexable lines (header + separator)');
nestedLines.forEach((l, i) => {
  eq((l.match(/(?<!\\)\|/g) || []).length, 3, 'nested table line ' + i + ': exactly 3 unescaped | (2 columns)');
});

eq(pm.htmlToMarkdown(''), '', 'empty html -> empty string');
eq(pm.htmlToMarkdown(null), '', 'null html -> empty string, does not throw');

// --- pickPayload: clipboard payload selection -------------------------------

eq(
  pm.pickPayload({ 'text/html': '<h1>Title</h1>', 'text/plain': 'Title' }, false),
  { kind: 'markdown', value: '# Title' },
  'text/html present, not plainOnly -> markdown'
);

eq(
  pm.pickPayload({ 'text/html': '<h1>Title</h1>', 'text/plain': 'Title' }, true),
  { kind: 'text', value: 'Title' },
  'plainOnly true -> text even though text/html is present'
);

eq(
  pm.pickPayload({ 'text/plain': 'just text' }, false),
  { kind: 'text', value: 'just text' },
  'no text/html -> falls back to text/plain'
);

// Fix-round-2 ruling: in the default (non-plainOnly) path, text/html now
// beats an image when both are present -- a rich-text copy (Word/browser/
// Confluence) routinely carries a bitmap of the same content alongside the
// HTML, and the image-first rule from round 1 made that bitmap win over the
// markdown this whole track exists to produce. Three-flavour case: html +
// image + plain, default path -> html wins.
eq(
  pm.pickPayload({ 'image/png': 'BLOB', 'text/plain': 'fallback', 'text/html': '<p>fallback</p>' }, false),
  { kind: 'markdown', value: 'fallback' },
  'default path: html + image + plain all present -> html wins (fix-round-2)'
);

// The two branches fix-round-2 must NOT disturb, re-confirmed explicitly:
eq(
  pm.pickPayload({ 'image/png': 'BLOB' }, false),
  { kind: 'image', blob: 'BLOB' },
  'default path: image-only (no text/html at all) -> still image'
);
eq(
  pm.pickPayload({ 'image/png': 'BLOB', 'text/plain': 'fallback', 'text/html': '<p>fallback</p>' }, true),
  { kind: 'text', value: 'fallback' },
  'plainOnly path: html + image + plain all present -> text still wins (fix-round-1, unchanged)'
);

// Fix-round-1 ruling: plainOnly wins over an image when a text flavour
// exists -- both branches of that ruling, explicit and side by side.
eq(
  pm.pickPayload({ 'image/png': 'BLOB', 'text/plain': 'plain text present' }, true),
  { kind: 'text', value: 'plain text present' },
  'plainOnly + image present + text/plain present -> text wins (honour the gesture)'
);
eq(
  pm.pickPayload({ 'image/png': 'BLOB' }, true),
  { kind: 'image', blob: 'BLOB' },
  'plainOnly + image present + NO text flavour at all -> falls through to image'
);

// v3.4.1: a file with no MIME at all -- a .drawio -- arrives under the fixed
// 'file' key, because this map is keyed by MIME and that file has none. The
// rule for WHICH files are insertable lives in client.js's insertableFile();
// what is pinned here is only that the key is looked at.
eq(
  pm.pickPayload({ file: 'BLOB' }, false),
  { kind: 'image', blob: 'BLOB' },
  "a MIME-less file under the 'file' key is picked up like an image"
);
eq(
  pm.pickPayload({ file: 'BLOB', 'text/html': '<p>x</p>' }, false),
  { kind: 'markdown', value: 'x' },
  "html still wins over a 'file' payload -- same precedence as image/*"
);
eq(
  pm.pickPayload({ file: 'BLOB', 'text/plain': 'p' }, true),
  { kind: 'text', value: 'p' },
  "plainOnly still wins over a 'file' payload -- same precedence as image/*"
);

eq(
  pm.pickPayload({}, false),
  { kind: 'text', value: '' },
  'nothing on the clipboard -> empty text, does not throw'
);

// --- v3.17.5 R2: pasted bold / italic whose text starts or ends with
//     punctuation next to a word character. turndown already moves edge
//     whitespace outside the delimiters; punctuation it wrapped blind, and the
//     result lands in the file as source (client.js's 'markdown' paste branch).
//     Measured on 4d7669f: `前面<b>「引號」</b>後面` -> `前面**「引號」**後面`,
//     shown with literal asterisks. The oracle is the reader's own marked
//     (requiring lib/md2doc.js installs its extensions), last in the file.
{
  const { marked } = require('marked');
  require('../lib/md2doc.js');
  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
  const shownText = (h) => h.replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|#39);/g, (m, n) => ENT[n])
    .replace(/\s+/g, ' ').trim();
  function pasted(name, html, bytes, want, text) {
    const md = pm.htmlToMarkdown(html);
    eq(md, bytes, 'v3175 R2 ' + name + ': bytes');
    const out = marked.parse(md);
    ok(out.includes(want), 'v3175 R2 ' + name + ': ' + JSON.stringify(out) + ' lacks ' + JSON.stringify(want));
    eq(shownText(out), text, 'v3175 R2 ' + name + ': the reader shows the pasted text');
  }
  pasted('cjk brackets', '<p>前面<b>「引號」</b>後面</p>', '前面<!-- -->**「引號」**<!-- -->後面', '<strong>「引號」</strong>', '前面「引號」後面');
  pasted('cjk full stop', '<p><strong>中文。</strong>後面</p>', '**中文。**<!-- -->後面', '<strong>中文。</strong>', '中文。後面');
  pasted('em', '<p>a<em>中文。</em>後</p>', 'a*中文。*<!-- -->後', '<em>中文。</em>', 'a中文。後');
  pasted('symbol', '<p>x<strong>$5</strong>y</p>', 'x<!-- -->**$5**y', '<strong>$5</strong>', 'x$5y');
  pasted('nested run guarded outside', '<p>a<b><i>「x」</i></b>b</p>', 'a<!-- -->***「x」***<!-- -->b', '「x」</', 'a「x」b');
  pasted('through a span', '<p>前<span><b>「x」</b></span>後</p>', '前<!-- -->**「x」**<!-- -->後', '<strong>「x」</strong>', '前「x」後');
  // final review I3: an empty element beside the bold (a Word bookmark, an
  // empty span) is skipped, and a wrapper turndown writes no syntax for is
  // looked through
  pasted('empty anchor before', '<p>前<a name="_Toc1"></a><b>「x」</b>後</p>', '前<!-- -->**「x」**<!-- -->後', '<strong>「x」</strong>', '前「x」後');
  pasted('empty span after', '<p>前<b>「x」</b><span></span>後</p>', '前<!-- -->**「x」**<!-- -->後', '<strong>「x」</strong>', '前「x」後');
  pasted('through u', '<p><u><b>「x」</b></u>後</p>', '**「x」**<!-- -->後', '<strong>「x」</strong>', '「x」後');
  pasted('through sup', '<p>前<sup><b>「x」</b></sup></p>', '前^**「x」**^', '<strong>「x」</strong>', '前「x」');
  // re-review C1 / I1: the separator never lands at the start of a line --
  // marked reads a line opening `<!--` as an HTML block, which ends the
  // paragraph and leaves the stars literal. A <br> inside a skipped wrapper,
  // or a block before / after, is a line edge: nothing is looked past it.
  function noLineStartComment(name, html) {
    const md = pm.htmlToMarkdown(html);
    ok(!/(^|\n)<!--/.test(md), 'v3175 R2 ' + name + ': no line starts with the separator, ' + JSON.stringify(md));
    ok(/<strong>「x」<\/strong>/.test(marked.parse(md)), 'v3175 R2 ' + name + ': bold taken, ' + JSON.stringify(marked.parse(md)));
  }
  noLineStartComment('br in a span before', '<p>前<span><br></span><b>「x」</b>後</p>');
  noLineStartComment('br in a Word span before', '<p>前<span lang="EN-US"><span></span><br></span><b>「x」</b>後</p>');
  noLineStartComment('div before', '<div>前</div><b>「x」</b>後');
  noLineStartComment('p before', '<p>前</p><b>「x」</b>後');
  noLineStartComment('li before', '<ul><li>前</li></ul><b>「x」</b>後');
  noLineStartComment('br at the end of a span before', '<p><span>前<br></span><b>「x」</b>後</p>');
  noLineStartComment('br at the end of a nested span before', '<p><span>前<span><br></span></span><b>「x」</b>後</p>');
  // re-review round 3, I1': an EMPTY block still writes a line edge
  noLineStartComment('empty p before', '<p>前</p><p></p><b>「x」</b>後');
  noLineStartComment('empty p between', '前<p></p><b>「x」</b>後');
  noLineStartComment('empty div before', '<div>前<div></div><b>「x」</b>後</div>');
  noLineStartComment('empty list before', '<div>前<ul><li></li></ul><b>「x」</b>後</div>');
  noLineStartComment('empty table before', '<div>前<table><tr><td></td></tr></table><b>「x」</b></div>');
  // ...while an inline element that writes nothing is still looked past: a
  // bold holding only a <br> is dropped by its rule, and Word's empty <o:p>
  pasted('bold holding only a br', '<p>aa<b><br></b><b>「x」</b>後</p>', 'aa<!-- -->**「x」**<!-- -->後', '<strong>「x」</strong>', 'aa「x」後');
  pasted('word o:p', '<p>前<o:p></o:p><b>「x」</b>後</p>', '前<!-- -->**「x」**<!-- -->後', '<strong>「x」</strong>', '前「x」後');
  pasted('br in a span before, bytes', '<p>前<span><br></span><b>「x」</b>後</p>', '前  \n**「x」**<!-- -->後', '<strong>「x」</strong>', '前「x」後');
  pasted('div after', '<p>前<b>「x」</b></p><div>後</div>', '前<!-- -->**「x」**\n\n後', '<strong>「x」</strong>', '前「x」 後');
  // final review I2, paste side
  pasted('emoji before', '<p>📌<b>「重點」</b>請看</p>', '📌<!-- -->**「重點」**<!-- -->請看', '<strong>「重點」</strong>', '📌「重點」請看');
  // final review (minor): a hard break at the edge of a pasted bold
  pasted('hard break at the end', '<p><b>x<br></b>y</p>', '**x**  \ny', '<strong>x</strong><br>', 'xy');
  // nothing where the neighbour already satisfies the rule
  pasted('punct neighbours', '<p>「<b>引號</b>」</p>', '「**引號**」', '<strong>引號</strong>', '「引號」');
  pasted('space neighbours', '<p>前 <b>「x」</b> 後</p>', '前 **「x」** 後', '<strong>「x」</strong>', '前 「x」 後');
  pasted('turndown space', '<p>alpha<b> 「x」</b> delta</p>', 'alpha **「x」** delta', '<strong>「x」</strong>', 'alpha 「x」 delta');
  pasted('word edges', '<p>x<b>中</b>y</p>', 'x**中**y', '<strong>中</strong>', 'x中y');
}

// v3.17.7 F2: a `|` in a pasted table cell is a cell boundary to GFM unless an
// ODD run of backslashes precedes it (marked's splitCells(), the parity rule
// v3.17.6 wrote down in table-md.js). escapePipes() used to skip every `|`
// with a `\` before it, so a cell whose text held `\|` (turndown writes that
// backslash as `\\`) was cut in two. Measured on 71fedaa:
//   <td>a \| b</td>          -> `| a \\| b |`   -> cells `a \` and `b`
//   <td><code>a \| b</code>  -> `` `a \| b` `` -> the code shows `a | b`
{
  const { Marked } = require('marked');
  const gfm = new Marked({ gfm: true });
  // [cell html] -> the body row's cells as the reader renders them
  function bodyCells(cellHtml) {
    const md = pm.htmlToMarkdown('<table><tr><th>h</th><th>k</th></tr><tr><td>' + cellHtml + '</td><td>x</td></tr></table>');
    const body = gfm.parse(md).replace(/\n/g, '').match(/<tbody><tr>(.*?)<\/tr><\/tbody>/);
    return { md, cells: body ? body[1].split('</td>').filter(Boolean).map((c) => c.replace(/^<td>/, '')) : null };
  }
  function cellsAre(name, cellHtml, firstCell) {
    const got = bodyCells(cellHtml);
    eq(got.cells, [firstCell, 'x'], 'v3177 F2 ' + name + ' (md ' + JSON.stringify(got.md) + ')');
  }
  cellsAre('text, one backslash', 'a \\| b', 'a \\| b');
  cellsAre('text, two backslashes', 'a \\\\| b', 'a \\\\| b');
  cellsAre('text, bare pipe', 'a | b', 'a | b');
  cellsAre('code, bare pipe', '<code>a | b</code>', '<code>a | b</code>');
  cellsAre('code, two backslashes', '<code>a \\\\| b</code>', '<code>a \\\\| b</code>');
  // An odd run before the `|` in code has no GFM spelling at all (v3.17.6):
  // the backslash that keeps the pipe in the cell is the one GFM deletes. The
  // characters are kept, written as text; only the code style is lost.
  cellsAre('code, one backslash', '<code>a \\| b</code>', 'a \\| b');
  // Every character, including the ones the reader would otherwise read as
  // markup (final review: `^2^`, `~~y~~`, `$x$`, `<!--`, `&amp;` all came
  // through as superscript, strikethrough, math, a swallowed comment, `&`).
  {
    const reader = require('marked').marked;
    require('../lib/md2doc.js');
    for (const code of ['a ^2^ \\| ~~y~~ $x$', 'a<!-- \\| -->', 'a &amp;copy; \\| <b>']) {
      const md = pm.htmlToMarkdown('<table><tr><th>h</th></tr><tr><td><code>' +
        code.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</code></td></tr></table>');
      const html = reader.parse(md);
      const cell = html.replace(/\n/g, '').match(/<tbody><tr><td>(.*?)<\/td><\/tr><\/tbody>/);
      const shown = cell && cell[1].replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
      eq(shown, code, 'v3177 F2 unspellable code keeps every character (md ' + JSON.stringify(md) + ')');
    }
  }
  // code without a pipe is untouched
  cellsAre('code, no pipe', '<code>a \\ b</code>', '<code>a \\ b</code>');
}

// v3.17.8 D3 (paste): pasted TEXT that spells markup is text. Measured on
// 3b51ce9: a page showing `a &amp; b` pasted as `a &amp; b` (reader: `a & b`),
// one showing `<b>x</b> y` pasted as real bold, and `a <!-- c --> b` lost
// its middle. turndown's escape() handles Markdown punctuation only.
{
  const { Marked } = require('marked');
  const m = new Marked({ gfm: true });
  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"' };
  const text = (md) => m.parse(md).replace(/<[^>]+>/g, '').replace(/&(amp|lt|gt|quot);/g, (x, n) => ENT[n]).replace(/\s+/g, ' ').trim();
  for (const [html, shown] of [
    ['<p>a &amp;amp; b</p>', 'a &amp; b'],
    ['<p>&lt;b&gt;x&lt;/b&gt; y</p>', '<b>x</b> y'],
    ['<p>a &lt;!-- c --&gt; b</p>', 'a <!-- c --> b'],
    ['<p>see &lt;http://x.y&gt;</p>', 'see <http://x.y>'],
    ['<table><tr><th>h</th></tr><tr><td>x &amp;lt; y</td></tr></table>', 'h x &lt; y'],
  ]) {
    const md = pm.htmlToMarkdown(html);
    eq(text(md), shown, 'v3178 D3 paste ' + JSON.stringify(html) + ' wrote ' + JSON.stringify(md));
  }
  // nothing that was not markup moves
  eq(pm.htmlToMarkdown('<p>1 &lt; 2 &amp; AT&amp;T</p>'), '1 < 2 & AT&T', 'v3178 D3 paste: a bare < and & stay bare');
  eq(pm.htmlToMarkdown('<p><code>&amp;amp; &lt;b&gt;</code></p>'), '`&amp; <b>`', 'v3178 D3 paste: code is literal already');
}

// v3.18.7 F1: blocks copied in the editor carry their source lines, which win
// over turning the HTML back into Markdown; a broken escape falls back to it.
{
  const md = 'Alpha **one**.\n\n- l1\n- `l2`';
  const html = '<div data-md2doc-source="' + encodeURIComponent(md) + '"><p>Alpha <strong>one</strong>.</p></div>';
  eq(JSON.stringify(pm.pickPayload({ 'text/html': html, 'text/plain': md }, false)), JSON.stringify({ kind: 'markdown', value: md }), 'v3187 F1: the source lines are pasted');
  eq(pm.pickPayload({ 'text/html': html, 'text/plain': md }, true).kind, 'text', 'v3187 F1: Ctrl+Shift+V still pastes the plain flavour');
  const say = (src, key) => pm.pickPayload({ 'text/html': '<div data-md2doc-key="k1" data-md2doc-source="' + encodeURIComponent(src) + '"><p>shown</p></div>' }, false, [], key).value;
  const evil = 'x <img src=x onerror=alert(1)>';
  eq(say(evil, 'k1'), evil, 'this page\'s own copy is taken as it is');
  for (const src of [evil, '$`a$ <img src=x onerror=alert(1)> `b', '[a](javascript:alert(1))', '[a](java&#115;cript:alert(1))', '[a][r]\n\n[r]: javascript:alert(1)']) {
    eq(say(src, 'k2'), 'shown', 'nobody vouches for it: ' + src);
    eq(say(src), 'shown', 'nor without a key: ' + src);
  }
  eq(say('# T\n\n[^1] ![p](a.png)', 'k2'), '# T\n\n[^1] ![p](a.png)', 'another tab\'s ordinary blocks stay as they were written');
  eq(pm.isOnePicture('![<img src=x onerror=alert(1)>]', ['x']), false, 'a reference nothing defines');
  eq(pm.isOnePicture('![`](a "` <img src=x onerror=alert(1)> ")'), false, 'what marked does not read as one picture');
  eq(pm.pictureAnew('![a](javascript:alert(1))'), null, 'a picture that is no picture');
  eq(pm.pictureAnew('![a<b](<my p.png> "t")').md, '![a\\<b](<my p.png> "t")', 'a picture written anew');
  eq(pm.pickPayload({ 'text/html': '<div data-md2doc-source="%E0%A4%A"><p><b>x</b></p></div>' }, false).value, '**x**', 'v3187 F1: a broken source falls back to the HTML');
}

// v3.24.0: a text/plain-only payload that is Markdown blocks (or TSV rows)
// lands as blocks; prose, a single line and Ctrl+Shift+V stay text.
{
  const md = (t) => pm.pickPayload({ 'text/plain': t }, false);
  const blocks = [
    ['a heading and a paragraph', '## Title\n\nSome text.'],
    ['two bullets', '- one\n- two'],
    ['two ordered items', '1. one\n2) two'],
    ['two task items', '- [ ] a\n- [x] b'],
    ['a closed fence', '```js\nx = 1;\n```'],
    ['a closed tilde fence', '~~~\nx\n~~~'],
    ['a GFM table', '| a | b |\n|---|:--:|\n| 1 | 2 |'],
    ['two quote lines', '> q\n> r'],
    ['a heading over a list', '# T\n- a'],
  ];
  for (const [what, t] of blocks) eq(md(t), { kind: 'markdown', value: t }, 'v3240 paste: ' + what + ' is Markdown');
  eq(md('\r\n## T\r\n\r\nx\r\n\r\n'), { kind: 'markdown', value: '## T\n\nx' }, 'v3240 paste: CRLF and edge blank lines');
  const prose = [
    ['a single line with a marker', '## Title'],
    ['a single bullet', '- one'],
    ['two lines of prose', 'Hello world.\nSecond line.'],
    ['one dash line in a letter', 'Dear Bob,\n- see below\nThanks'],
    ['a shell script with comments', '# install\nnpm ci\n# run\nnpm test'],
    ['an unclosed fence', '```\ncode'],
    ['a setext underline under a pipe-less line', 'Title\n---'],
    ['prose with a pipe over a rule', 'a | b\n---'],
    ['a single quote line then prose', '> q\nreply'],
    ['emphasis only', 'some *word*\nand **more**'],
    ['a hashtag', '#tag one\n#tag two'],
  ];
  for (const [what, t] of prose) eq(md(t), { kind: 'text', value: t }, 'v3240 paste: ' + what + ' stays text');
  eq(md('a\tb\nc\td'), { kind: 'markdown', value: '| a | b |\n| --- | --- |\n| c | d |' }, 'v3240 paste: TSV becomes a table');
  eq(md('h1\th2\th3\n1\t\t3\n'), { kind: 'markdown', value: '| h1 | h2 | h3 |\n| --- | --- | --- |\n| 1 |  | 3 |' }, 'v3240 paste: an empty TSV cell');
  eq(md('a|x\tb\\|y\nc\td'), { kind: 'markdown', value: '| a\\|x | b\\\\\\|y |\n| --- | --- |\n| c | d |' }, 'v3240 paste: pipes in TSV cells are escaped');
  eq(md('a\tb\nc'), { kind: 'text', value: 'a\tb\nc' }, 'v3240 paste: a line without a tab is not TSV');
  eq(md('a\tb\nc\td\te'), { kind: 'text', value: 'a\tb\nc\td\te' }, 'v3240 paste: ragged TSV stays text');
  eq(md('a\tb'), { kind: 'text', value: 'a\tb' }, 'v3240 paste: one TSV line stays text');
  eq(md('a\tb\n\nc\td'), { kind: 'text', value: 'a\tb\n\nc\td' }, 'v3240 paste: TSV with a blank line inside stays text');
  eq(pm.pickPayload({ 'text/plain': '## T\n\nx' }, true), { kind: 'text', value: '## T\n\nx' }, 'v3240 paste: Ctrl+Shift+V stays literal');
  eq(pm.pickPayload({ 'text/plain': 'a\tb\nc\td' }, true), { kind: 'text', value: 'a\tb\nc\td' }, 'v3240 paste: Ctrl+Shift+V keeps TSV literal');
  // The table it writes reads back as the cells pasted.
  const { marked } = require('marked');
  const html = marked.parse(pm.plainTextAsMarkdown('a|x\tb\\|y\nc\td'));
  ok(html.includes('<th>a|x</th>') && html.includes('<th>b\\|y</th>'), 'v3240 paste: escaped TSV cells read back: ' + html);
}

// --- the clipboard's HTML holds more than its content (D02) ----------------
// Payloads written from knowledge of what each program puts in text/html, not
// captured; each keeps the parts that used to land in the document.
const OFFICE_STYLE = '<style>\r\n<!--table\r\n\t{mso-displayed-decimal-separator:"\\.";}\r\n.xl65\r\n\t{text-align:left;}\r\n-->\r\n</style>';
eq(pm.htmlToMarkdown('<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta name=Generator content="Microsoft Excel 15"><title>Book1</title>' +
  '<!--[if gte mso 9]><xml><x:ExcelWorkbook><x:Name>Sheet1</x:Name></x:ExcelWorkbook></xml><![endif]-->' + OFFICE_STYLE + '</head><body><table><!--StartFragment-->' +
  '<col width=64><tr><td>Name</td><td>Bits</td></tr><tr><td>EN</td><td>1</td></tr><tr height=0 style=\'display:none\'><td>gone</td><td></td></tr><!--EndFragment-->' +
  '<![if supportMisalignedColumns]><tr height=0 style=\'display:none\'><td width=64></td></tr><![endif]></table></body></html>'),
'| Name | Bits |\n| --- | --- |\n| EN | 1 |', 'Excel: no style sheet, comment, XML, title or hidden row');
eq(pm.htmlToMarkdown('<google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #ccc;}--></style><table><colgroup><col width="100"/></colgroup><tbody><tr><td>A</td><td>B</td></tr></tbody></table>'),
  '| A | B |\n| --- | --- |', 'Google Sheets: the style sheet in the body is dropped');
eq(pm.htmlToMarkdown('<html xmlns:w="urn:schemas-microsoft-com:office:word"><head><!--[if gte mso 9]><xml><w:View>Normal</w:View></xml><![endif]-->' + OFFICE_STYLE +
  '</head><body lang=ZH-TW><!--StartFragment--><h1>Title<o:p></o:p></h1><p class=MsoNormal><b style=\'mso-bidi-font-weight:normal\'>Bold</b> text' +
  '<span style=\'display:none;mso-hide:all\'>secret</span><o:p></o:p></p><p class=MsoNormal><o:p>&nbsp;</o:p></p><!--EndFragment--></body></html>'),
'# Title\n\n**Bold** text', 'Word, Outlook: style sheet, hidden text and empty paragraphs are dropped, bold stays');
const wordItem = (level, mark, text) => '<p class=MsoListParagraph style=\'margin-left:24.0pt;mso-list:l0 level' + level + ' lfo1\'><![if !supportLists]>' +
  '<span style=\'font-family:Wingdings;mso-list:Ignore\'>' + mark + '<span style=\'font:7.0pt "Times New Roman"\'>&nbsp;&nbsp; </span></span><![endif]>' + text + '<o:p></o:p></p>\r\n';
const items = (md) => md.split('\n').filter((l) => l.trim());
eq(items(pm.htmlToMarkdown(wordItem(1, 'l', 'a') + wordItem(2, 'n', 'a1') + wordItem(1, 'l', 'b') + '<p>x</p>' + wordItem(1, '3.', 'c') + wordItem(2, '3.1.', 'c1') + wordItem(1, '4.', 'd'))),
  ['- a', '  - a1', '- b', 'x', '3. c', '   1. c1', '4. d'], 'Word lists: the drawn bullet is not text, levels and numbers are kept');
eq(pm.htmlToMarkdown('<p>a<script>var x = "<b>";</script><template>t</template><svg><title>icon</title><style>.a{}</style></svg>b<span hidden>h</span></p><style>p{color:red}</style>'),
  'ab', 'web page: script, template, svg title and hidden nodes are dropped');
eq(pm.htmlToMarkdown('<style>p{}</style><!-- only -->'), '', 'nothing but a style sheet is nothing');

// --- merged cells (D03) ----------------------------------------------------
// Ruling: every value stays in its own column; what a merge covers is empty.
const rowsOf = (html) => pm.htmlToMarkdown(html).split('\n').filter((l, i) => i !== 1).map((l) => l.replace(/^\| | \|$/g, '').split('|').map((c) => c.trim()));
const MERGED = [
  ['two rows, first column', '<tr><td>Reg</td><td>Field</td></tr><tr><td rowspan=2>CTRL</td><td>EN</td></tr><tr><td>MODE</td></tr><tr><td>S</td><td>T</td></tr>',
    [['Reg', 'Field'], ['CTRL', 'EN'], ['', 'MODE'], ['S', 'T']]],
  ['two rows, last column', '<tr><td>a</td><td rowspan=2>b</td></tr><tr><td>c</td></tr>', [['a', 'b'], ['c', '']]],
  ['two merges side by side', '<tr><td rowspan=2>a</td><td rowspan=3>b</td><td>c</td></tr><tr><td>d</td></tr><tr><td>e</td><td>f</td></tr>',
    [['a', 'b', 'c'], ['', '', 'd'], ['e', '', 'f']]],
  ['a 2 x 2 block', '<tr><td>1</td><td colspan=2 rowspan=2>B</td><td>2</td></tr><tr><td>3</td><td>4</td></tr><tr><td>5</td><td>6</td><td>7</td><td>8</td></tr>',
    [['1', 'B', '', '2'], ['3', '', '', '4'], ['5', '6', '7', '8']]],
  ['a two-line header', '<thead><tr><th rowspan=2>Sig</th><th colspan=2>Bits</th></tr><tr><th>hi</th><th>lo</th></tr></thead><tbody><tr><td>x</td><td>1</td><td>0</td></tr></tbody>',
    [['Sig', 'Bits', ''], ['', 'hi', 'lo'], ['x', '1', '0']]],
  ['rowspan ends with its group', '<thead><tr><th rowspan=5>A</th><th>B</th></tr></thead><tbody><tr><td rowspan=0>c</td><td>d</td></tr><tr><td>e</td></tr></tbody>',
    [['A', 'B'], ['c', 'd'], ['', 'e']]],
  ['a hidden row under the merge', '<tr><td rowspan=3>a</td><td>b</td></tr><tr style="display:none"><td>gone</td></tr><tr><td>c</td></tr>', [['a', 'b'], ['', 'c']]],
];
MERGED.forEach(([what, html, want]) => {
  eq(rowsOf('<table>' + html + '</table>'), want, 'merged cells: ' + what);
  eq(pm.htmlTableGrid('<style>td{}</style><table>' + html + '</table>', (c) => c.textContent), want, 'the same into cells: ' + what);
});
eq(pm.htmlTableGrid('<p>x</p>', String), null, 'no table, no grid');

// --- weight and style as the CSS says (D13) --------------------------------
const GDOC = '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1">';
eq(pm.htmlToMarkdown(GDOC + '<h1 dir="ltr"><span style="font-weight:700">Head</span></h1><p dir="ltr"><span style="font-weight:700;font-style:normal;text-decoration:none">bold</span>' +
  '<span style="font-weight:400"> text </span><span style="font-weight:400;font-style:italic">it</span><span style="font-weight:700;font-style:italic">both</span> ' +
  '<span style="text-decoration:line-through">old</span></p></b><br class="Apple-interchange-newline">'),
'# Head\n\n**bold** text *it**both*** ~~old~~', 'Google Docs: the wrapping <b> is not bold, the spans are what they say');
eq(items(pm.htmlToMarkdown(GDOC + '<p><span>x</span></p><br><ul><li dir="ltr"><p><span>a</span></p></li><ul><li><p><span style="font-weight:700">a1</span></p></li></ul><li><p>b</p></li></ul></b>')),
  ['x', '- a', '  - **a1**', '- b'], 'Google Docs: a nested list stays nested, an empty line between blocks adds nothing');
eq(pm.htmlToMarkdown(GDOC + '<ol><li dir="ltr" aria-level="1"><p dir="ltr" role="presentation"><span>a</span></p></li><li><p><span>b</span></p></li><ul><li><p>b1</p></li><li><p>b2</p></li></ul><li><p>c</p></li></ol></b>'),
  '1. a\n2. b\n   - b1\n   - b2\n3. c', 'Google Docs: no empty line between a list\'s items');
eq(pm.htmlToMarkdown('<ol start="9"><li>a<ul><li>a1</li></ul></li><li><p>b</p><p>more</p><pre><code>x\n  y</code></pre></li></ol>'),
  '9. a\n   - a1\n10. b\n\n    more\n\n    \x60\x60\x60\n    x\n      y\n    \x60\x60\x60', 'a list is written as the editor writes one: what an item holds stands at its text');
ok(/a\n\s*\n-/.test(pm.htmlToMarkdown('<ul><li><p>a</p></li><li><p>b</p></li></ul>')), 'a list a page draws loose stays loose');

// --- code told by its looks (VS Code, JetBrains) ---------------------------
const VSC = (body) => '<meta charset=\'utf-8\'><div style="color: #cccccc;background-color: #1f1f1f;font-family: Consolas, \'Courier New\', monospace;font-weight: normal;font-size: 14px;line-height: 19px;white-space: pre;">' + body + '</div>';
const VLINE = (...spans) => '<div>' + spans.map((t) => '<span style="color: #c586c0;font-weight: bold;">' + t + '</span>').join('') + '</div>';
eq(pm.htmlToMarkdown(VSC(VLINE('def', ' f(a):') + '<br>' + VLINE('    # 註解 *x*') + '<br><br>' + VLINE('    ', 'return', ' a &lt; 1  ') + VLINE('```'))),
  '````\ndef f(a):\n\n    # 註解 *x*\n\n\n    return a < 1  \n```\n````', 'VS Code: every line, empty line and indent');
eq(pm.htmlToMarkdown('<p>a</p>' + VSC(VLINE('  x') + VLINE('\u00a0\u00a0y')) + '<p>b</p>'), 'a\n\n```\n  x\n  y\n```\n\nb', 'the same between paragraphs');
eq(pm.htmlToMarkdown('<html><body><pre style="font-family:\'JetBrains Mono\',monospace;"><span>if</span> x:<br>    y()<br><br>z</pre></body></html>'),
  '```\nif x:\n    y()\n\nz\n```', 'JetBrains: a <pre> with no <code> in it');
eq(pm.htmlToMarkdown('<p><span style="font-family:Consolas,monospace;white-space:pre-wrap">a</span></p><div style="white-space:pre-wrap">b</div>'), 'a\n\nb', 'a font alone, or white space alone, is not code');

// --- one cell, one line of code: words for the sentence --------------------
const lone = (html, text) => pm.pickPayload({ 'text/html': html, 'text/plain': text || '' }, false);
eq(lone('<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head>' + OFFICE_STYLE + '</head><body><table border=0><!--StartFragment--><col width=64><tr height=20><td height=20 class=xl65>EN_*x* <br>\r\n  二</td></tr><!--EndFragment--></table></body></html>', '"EN\n二"\r\n'),
  { kind: 'text', value: 'EN_*x*\n二' }, 'one Excel cell is its words');
eq(lone('<table><tr><td></td></tr></table>', '\r\n'), { kind: 'text', value: '' }, 'an empty cell is nothing');
eq(lone('<table><tr><td>a</td><td></td></tr></table>').kind, 'markdown', 'two cells are a table');
eq(lone('<table><tr><td>a</td></tr><tr><td>b</td></tr></table>').kind, 'markdown', 'two rows are a table');
eq(lone('<p>x</p><table><tr><td>a</td></tr></table>').kind, 'markdown', 'a cell beside a paragraph is a table');
eq(lone('<table><tr><td><p>a</p><p>b</p></td></tr></table>').kind, 'markdown', 'a cell holding blocks is not words');
eq(lone(VSC(VLINE('  foo_', 'bar()')), '  foo_bar()'), { kind: 'text', value: 'foo_bar()' }, 'one line of VS Code is words');
eq(lone(VSC(VLINE('a') + VLINE('b'))).kind, 'markdown', 'two lines are code');
[
  ['a word taken out of bold', '<p><strong>a <span style="font-weight:normal">plain</span> b</strong></p>', '**a** plain **b**'],
  ['bold given twice', '<p><strong><span style="font-weight:700">x</span></strong></p>', '**x**'],
  ['two bold runs side by side', '<p><b>x</b><b>y</b></p>', '**xy**'],
  ['bold around blocks', '<b><p>one</p><p>two <i>t</i></p></b>', '**one**\n\n**two *t***'],
  ['bold inside code', '<p>k <code><b>x</b>y</code></p>', 'k `xy`'],
  ['code inside CSS bold', '<p><span style="font-weight:bold">see <code>x</code></span> y</p>', '**see `x`** y'],
  ['a link inside CSS bold', '<p><span style="font-weight:bold">see <a href="https://e.x/">it</a></span></p>', '**see [it](https://e.x/)**'],
  ['a bold paragraph by CSS (Outlook)', '<p style="font-weight:bold">From:</p>', '**From:**'],
  ['Word\'s mso-bidi-font-weight is not a weight', '<p><b style=\'mso-bidi-font-weight:normal\'>x</b> y</p>', '**x** y'],
  ['what Chrome writes on a plain copy', '<meta charset=\'utf-8\'><span style="font-weight: 400; font-style: normal; text-decoration-style: initial; display: inline !important;">hello</span>', 'hello'],
  ['medium weight is not bold', '<p style="font-weight:500">x</p>', 'x'],
  ['CJK bold beside punctuation', '<p>前面<span style="font-weight:700">「引號」</span>後面</p>', '前面<!-- -->**「引號」**<!-- -->後面'],
  ['header cells are bold already (Sheets)', '<table><tr><td style="font-weight:bold">N</td></tr><tr><td style="font-weight:bold">v</td></tr></table>', '| N |\n| --- |\n| **v** |'],
].forEach(([what, html, want]) => eq(pm.htmlToMarkdown(html), want, 'marks: ' + what));

// --- what a cell shows, and what is only a number -----------------------------
// Excel hides the part of a text that its column is too narrow for (from
// knowledge, not captured); mso-hide is what a hidden text has.
const CUT = '<table><tr><td>N</td></tr><tr><td>Quarterly rev<span style=\'display:none\'>enue total</span></td></tr></table>';
eq(rowsOf(CUT), [['N'], ['Quarterly revenue total']], 'Excel: a text cut by a narrow column is whole');
eq(pm.htmlTableGrid(CUT, (c) => c.textContent), [['N'], ['Quarterly revenue total']], 'the same into cells');
eq(rowsOf('<table><tr><td>N</td></tr><tr><td>a<span style=\'display:none;mso-hide:all\'>secret</span></td></tr></table>'), [['N'], ['a']], 'hidden text in a cell stays out');
eq(pm.htmlToMarkdown('<p>a<span style="display:none">secret</span></p>'), 'a', 'outside a table display:none is hidden');
const wordCells = (cells) => '<table>' + cells.map((c) => '<tr><td>' + c + '</td><td><p class=MsoNormal>v</p></td></tr>').join('') + '</table>';
eq(rowsOf(wordCells(['<p>No.</p>', wordItem(1, '1.', ''), wordItem(1, '2.', '')])), [['No.', 'v'], ['1\\.', 'v'], ['2\\.', 'v']].map((r) => [r[0].replace('\\', ''), r[1]]), 'Word: a numbered column keeps its numbers');
eq(rowsOf(wordCells(['<p>x</p>', wordItem(1, '1.', 'one') + wordItem(1, '2.', 'two'), wordItem(1, 'l', 'dot')])).map((r) => r[0].replace(/\s+/g, ' ')), ['x', '1\\. one 2\\. two', '• dot'], 'Word: a list in a cell is text, its bullet a bullet');
eq(items(pm.htmlToMarkdown(wordItem(1, '1.', 'a') + wordItem(1, '2.', '') + wordItem(1, '3.', 'c'))), ['1. a', '2.', '3. c'], 'Word: a paragraph that is only a number keeps it');
{
  let deep = 'x'; for (let i = 0; i < 1000; i++) deep = '<span style="font-weight:700">' + deep + '</span>';
  const t = process.hrtime.bigint();
  eq(pm.htmlToMarkdown('<p>' + deep + '</p>'), '**x**', '1000 spans deep');
  const ms = Number(process.hrtime.bigint() - t) / 1e6;
  ok(ms < 2000, '1000 spans deep took ' + ms + ' ms (it grew with the cube of the depth)');
}

// A picture copied out of a table cell of the edit page keeps its own source.
eq(pm.htmlToMarkdown('<p>a <img src="data:image/png;base64,AA" alt="x" data-md2doc-img="![x](a.png)"> b</p>'), 'a ![x](a.png) b', 'own picture');
for (const raw of ['<b>x</b>', '![x](a.png) # H', '![x][r]']) {
  eq(pm.htmlToMarkdown('<p><img src="u.png" alt="x" data-md2doc-img="' + raw.replace(/</g, '&lt;') + '"></p>'), '![x](u.png)', 'only one picture is taken as source: ' + raw);
}

for (const raw of ['![x\\|y](<my p.png> "t")', '![a [b]](c.png)', '![x](b(1).png)', "![x](a.png 't')", '![x]( a.png )', '![](a.png)', '<img src="a.png" width="3">']) ok(pm.isOnePicture(raw), 'one picture: ' + raw);
for (const raw of ['', 'x', '![x](a b.png)', '![x](a.png) ![y](b.png)', '![x](<a> b)', '[x](a.png)', '![x](a.png)\n# H', '<img src=x onerror=alert(1)>', '<img src="a.png"><b>']) ok(!pm.isOnePicture(raw), 'not one picture: ' + raw);
eq([['[ R  s]: a.png'], ['x'], ['    [r s]: a.png']].map((l) => pm.isOnePicture('![x][r s]', l)), [true, false, false], 'a reference counts where the document defines it');
eq(pm.htmlToMarkdown('<p><img src="u.png" alt="x" data-md2doc-img="![x][r]"></p>', ['[r]: a.png']), '![x][r]', 'own picture by reference');
{
  const cell = (inner, style) => pm.pickPayload({ 'text/plain': 'go', 'text/html': '<table><tr><td' + (style ? ' style="' + style + '"' : '') + '>' + inner + '</td></tr></table>' });
  eq(cell('go'), { kind: 'text', value: 'go' }, 'one plain cell is words');
  eq(cell('<span style="color:red">go</span>'), { kind: 'text', value: 'go' }, 'a colour is no format to keep');
  eq(cell('<a href="http://u.v">go</a>'), { kind: 'inline', value: '<a href="http://u.v">go</a>' }, 'one cell with a link keeps it');
  eq(cell('H<sub>2</sub>O'), { kind: 'inline', value: 'H<sub>2</sub>O' }, 'one cell with a subscript keeps it');
  eq(cell('go', 'font-weight:700'), { kind: 'inline', value: '<strong>go</strong>' }, 'bold set on the cell');
  ok(/http:\/\/u\.v/.test(pm.pickPayload({ 'text/html': '<pre>go <a href="http://u.v">b</a></pre>' }).value), 'one linked line in a <pre> keeps its link');
}

// A subscript and a superscript are written as the page writes them, or as the tag.
for (const [html, want] of [
  ['H<sub>2</sub>O x<sup>2</sup>', 'H~2~O x^2^'],
  ['a<sub>b c</sub>', 'a<sub>b c</sub>'],
  ['x<sub>1</sub><sup>2</sup>', 'x<sub>1</sub><sup>2</sup>'],
  ['<del>x</del><sub>1</sub>', '~~x~~<sub>1</sub>'],
  ['a<sup> </sup>b', 'a b'],
]) eq(pm.htmlToMarkdown('<p>' + html + '</p>'), want, html);

// Words for a table's cell: each block a line, marks kept, null where plain text says it all.
for (const [html, want] of [
  ['<p>aa <b>bb</b> <a href="http://u.v">c</a></p>', 'aa <b>bb</b> <a href="http://u.v">c</a>'],
  ['<meta charset="utf-8"><span style="font-weight:700">bb</span> x', '<strong><span style="font-weight:700">bb</span></strong> x'],
  ['<p>one</p>\n<p>t<i>w</i>o</p>', 'one<br><br>t<i>w</i>o'],
  ['<b>a</b> <i>b</i>', '<b>a</b> <i>b</i>'], ['<b>a</b>\n<br>\n<i>b</i>', '<b>a</b><br><i>b</i>'],
  ['<div><h2>h</h2><ul><li>a</li><li><p>b <code>c</code></p></li></ul></div>', 'h<br>a<br>b <code>c</code>'],
  ['aa<br><br><em>b</em><br>', 'aa<br><br><em>b</em>'],
  ['<p>plain</p><p>words</p>', null], ['<pre><b>x</b></pre>', null], ['<table><tr><td><b>x</b></td><td>y</td></tr></table>', null], ['', null],
]) eq(pm.cellHtml(html), want, 'cell: ' + html);

console.log('paste-md.test.js: ' + checks + ' checks passed');
