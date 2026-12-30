'use strict';
const assert = require('assert');
const cm = require('../lib/editor/convert-md.js');

let checks = 0;
function eq(actual, expected, msg) {
  assert.deepStrictEqual(actual, expected, msg + '\n  actual:   ' + JSON.stringify(actual) +
    '\n  expected: ' + JSON.stringify(expected));
  checks += 1;
}

// Finding 1's corruption is a TOKEN-SHAPE fact, not a string fact: the bad
// output lexed as code,paragraph. Assert against marked itself.
const { marked } = require('marked');
function lexTypes(ls) { return marked.lexer(ls.join('\n')).map((t) => t.type); }

// --- stripMarker: every kind the menu can be opened on -----------------------

eq(cm.stripMarker(['- alpha'], 'li').content, ['alpha'], 'ul item');
eq(cm.stripMarker(['  - alpha'], 'li').content, ['alpha'], 'indented ul item keeps no indent');
eq(cm.stripMarker(['1. alpha'], 'li').content, ['alpha'], 'ol item');
eq(cm.stripMarker(['10. alpha'], 'li').content, ['alpha'], 'two-digit ol item');
eq(cm.stripMarker(['- [ ] alpha'], 'li').content, ['alpha'], 'unchecked task');
eq(cm.stripMarker(['- [x] alpha'], 'li').content, ['alpha'], 'checked task');
eq(cm.stripMarker(['1. [X] alpha'], 'li').content, ['alpha'], 'ordered checked task, capital X');
eq(cm.stripMarker(['* alpha'], 'li').content, ['alpha'], 'asterisk bullet');
eq(cm.stripMarker(['+ alpha'], 'li').content, ['alpha'], 'plus bullet');
eq(cm.stripMarker(['1) alpha'], 'li').content, ['alpha'], 'paren-delimited ordinal');

eq(cm.stripMarker(['## alpha'], 'heading').content, ['alpha'], 'atx heading');
eq(cm.stripMarker(['###### alpha'], 'heading').content, ['alpha'], 'h6');
eq(cm.stripMarker(['## alpha ##'], 'heading').content, ['alpha'], 'closed atx heading');

eq(cm.stripMarker(['> alpha'], 'blockquote').content, ['alpha'], 'blockquote');
eq(cm.stripMarker(['> alpha', '> beta'], 'blockquote').content, ['alpha', 'beta'], 'two-line quote');
eq(cm.stripMarker(['>alpha'], 'blockquote').content, ['alpha'], 'quote with no space');

eq(cm.stripMarker(['```js', 'const a = 1;', '```'], 'code').content, ['const a = 1;'],
  'fenced code drops both fences and the info string');
eq(cm.stripMarker(['```', 'a', 'b', '```'], 'code').content, ['a', 'b'], 'multi-line fenced code');
eq(cm.stripMarker(['~~~', 'a', '~~~'], 'code').content, ['a'], 'tilde fence');

eq(cm.stripMarker(['alpha'], 'paragraph').content, ['alpha'], 'paragraph is its own content');
eq(cm.stripMarker(['alpha', 'beta'], 'paragraph').content, ['alpha', 'beta'], 'two-line paragraph');

// A shape we cannot strip must say so rather than guess.
eq(cm.stripMarker(['    indented code'], 'code').ok, false, 'indented code block is not strippable');
eq(cm.stripMarker([], 'paragraph').ok, false, 'no source lines is not strippable');

// --- emitAs: every target the submenu offers --------------------------------

eq(cm.emitAs(['alpha'], 'text', {}), ['alpha'], 'to text');
eq(cm.emitAs(['alpha'], 'h1', {}), ['# alpha'], 'to h1');
eq(cm.emitAs(['alpha'], 'h6', {}), ['###### alpha'], 'to h6');
for (const [src, want, why] of [
  ['aa `x  \ny` bb `p\\\nq`', 'aa `x y` bb `p\\ q`', 'no line break is meant in code'],
  ['aa ``x ` \\\ny``  \ncc', 'aa ``x ` \\ y``<br>cc', 'nor in code between two backticks; one after it is'],
  ['a \\` b  \nc ` d\\\ne', 'a \\` b<br>c ` d<br>e', 'an escaped backtick and a lone one open no code'],
  ['a\\\\\nb', 'a\\\\ b', 'an escaped backslash is no line break'],
  ['a <a title="x  \ny">k</a>\\\nb', 'a <a title="x y">k</a><br>b', 'nor in a tag'],
  ['a <!-- x\\\ny --> b', 'a <!-- x\\ y --> b', 'nor in a comment'],
  ['a < b  \nc > d', 'a < b<br>c > d', 'a lone < is no tag'],
]) eq(cm.onOneLine(src), want, 'on one line: ' + why);
eq(cm.emitAs(['Use C #'], 'h2', {}), ['## Use C \\#'], 'to h2 keeps a trailing closing-sequence-looking #');
eq(cm.emitAs(['Use C \\#'], 'h2', {}), ['## Use C \\#'], 'to h2: an already escaped # is not escaped twice');
eq(cm.emitAs(['C#'], 'h2', {}), ['## C#'], 'to h2: a # glued to a word is text already');
eq(cm.emitAs(['alpha'], 'ul', {}), ['- alpha'], 'to bullet list');
eq(cm.emitAs(['alpha'], 'ol', {}), ['1. alpha'], 'to ordered list');
eq(cm.emitAs(['alpha'], 'task', {}), ['- [ ] alpha'], 'to task list');
eq(cm.emitAs(['alpha'], 'quote', {}), ['> alpha'], 'to quote');
eq(cm.emitAs(['alpha'], 'code', {}), ['```', 'alpha', '```'], 'to code');

eq(cm.emitAs(['alpha', 'beta'], 'quote', {}), ['> alpha', '> beta'], 'multi-line to quote');
eq(cm.emitAs(['alpha', 'beta'], 'code', {}), ['```', 'alpha', 'beta', '```'], 'multi-line to code');

// indentPrefix is supplied by the caller, which owns the marker-width stack.
eq(cm.emitAs(['alpha'], 'ul', { indentPrefix: '  ' }), ['  - alpha'], 'indented bullet');
eq(cm.emitAs(['alpha'], 'ol', { indentPrefix: '   ', ordinal: 3 }), ['   3. alpha'], 'indented ordinal');
eq(cm.emitAs(['alpha'], 'task', { checked: true }), ['- [x] alpha'], 'checked task preserved');

// A heading cannot hold more than one line: the rest is dropped by the caller,
// so emitAs must refuse to invent a shape that re-lexes as two blocks.
eq(cm.emitAs(['alpha', 'beta'], 'h2', {}), ['## alpha beta'], 'multi-line to heading joins with a space');

// --- the target list the submenu renders ------------------------------------

eq(cm.CONVERT_TARGETS.map((t) => t.id),
  ['text', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'task', 'code', 'quote',
    'callout-note', 'callout-tip', 'callout-important', 'callout-warning', 'callout-caution'],
  'submenu order, spec 3.2 v1 — no collapsible list in this version; v3.28.0 adds the five callouts');
eq(cm.CONVERT_TARGETS.map((t) => t.label),
  ['文字', '標題 1', '標題 2', '標題 3', '標題 4', '標題 5', '標題 6',
   '項目符號列表', '編號列表', '待辦清單', '程式碼', '引用', '備註', '提示', '重要', '警告', '注意'],
  'submenu labels');

// v3.28.0: callouts. The marker line is stripped as a marker, never kept as
// text; a callout target writes it in front, blank lines as a bare `>`.
eq(cm.stripMarker(['> [!WARNING]', '> a', '>', '> b'], 'blockquote'), { content: ['a', '', 'b'], ok: true },
  'a callout loses its marker line with its quote column');
eq(cm.stripMarker(['> [!note]  '], 'blockquote'), { content: [], ok: true }, 'a lower-case marker with trailing space is a marker');
eq(cm.stripMarker(['> [!NOTE] x'], 'blockquote'), { content: ['[!NOTE] x'], ok: true }, 'text after the bracket is not a marker');
eq(cm.emitAs(['a', '', 'b'], 'quote', {}), ['> a', '>', '> b'], 'a blank line in a quote is a bare >');
eq(cm.emitAs(['a', '', 'b'], 'callout-tip', {}), ['> [!TIP]', '> a', '>', '> b'], 'to a callout');
eq(cm.emitAs(['a'], 'callout-caution', { indentPrefix: '  ' }), ['  > [!CAUTION]', '  > a'], 'an indented callout');
eq(cm.calloutKindOf('callout-important'), 'important', 'calloutKindOf');
eq(cm.calloutKindOf('quote'), null, 'quote is not a callout');

eq(cm.targetIsList('ul'), true, 'ul is a list target');
eq(cm.targetIsList('task'), true, 'task is a list target');
eq(cm.targetIsList('h3'), false, 'a heading is not a list target');
eq(cm.listAttrsFor('task'), { listType: 'ul', task: true }, 'task is ul x task, spec 4.1 orthogonality');
eq(cm.listAttrsFor('ol'), { listType: 'ol', task: false }, 'ol is not a task');
eq(cm.listAttrsFor('text'), null, 'text has no list attrs');

// --- round trip: strip then re-emit is identity for the same shape ----------

for (const [line, kind, target] of [
  ['- alpha', 'li', 'ul'],
  ['1. alpha', 'li', 'ol'],
  ['- [x] alpha', 'li', 'task'],
  ['## alpha', 'heading', 'h2'],
  ['##', 'heading', 'h2'],
  ['> alpha', 'blockquote', 'quote'],
]) {
  const s = cm.stripMarker([line], kind);
  const opts = kind === 'li' && /\[x\]/i.test(line) ? { checked: true } : {};
  eq(cm.emitAs(s.content, target, opts), [line], 'round trip ' + line);
}

// ============================================================================
// Post-review fixes. Every expectation below was measured against marked
// 14.1.4 before it was written; where a measurement contradicted the review
// finding, the measurement won and the comment says so.
// ============================================================================

// --- finding 1: emitAs must negotiate the opening fence length --------------
// A body that itself contains a fence line closed the block early: the output
// lexed as code,paragraph, i.e. `after` escaped the block into the document.
// Measured: a run of N backticks is closed only by a run of >= N of the SAME
// character, indented at most 3 columns, carrying no info string.
eq(cm.emitAs(['before', '```', 'after'], 'code', {}),
  ['````', 'before', '```', 'after', '````'], 'a body fence forces a longer opening fence');
eq(lexTypes(cm.emitAs(['before', '```', 'after'], 'code', {})), ['code'],
  'the emitted block must lex as ONE code token, not code,paragraph');
eq(cm.emitAs(['a', '`````', 'b'], 'code', {}), ['``````', 'a', '`````', 'b', '``````'],
  'a 5-run needs a 6-fence');
eq(lexTypes(cm.emitAs(['a', '`````', 'b'], 'code', {})), ['code'], 'and the 6-fence really holds');
eq(cm.emitAs(['a', '  ```', 'b'], 'code', {}), ['````', 'a', '  ```', 'b', '````'],
  '2 columns of indent still closes a fence, so that line still counts');
// Measured, against the review instruction: a TILDE run cannot close a
// backtick fence, so it must not inflate one.
eq(cm.emitAs(['a', '~~~', 'b'], 'code', {}), ['```', 'a', '~~~', 'b', '```'],
  'a tilde run does not close a backtick fence, so no inflation');
eq(lexTypes(cm.emitAs(['a', '~~~', 'b'], 'code', {})), ['code'], 'and it really is one token');
// Measured: 4 columns is past the closing-fence window, and an inline run is
// not a fence line at all. Neither may inflate the fence.
eq(cm.emitAs(['a', '    ```', 'b'], 'code', {}), ['```', 'a', '    ```', 'b', '```'],
  '4 columns of indent is past the closing-fence window');
eq(lexTypes(cm.emitAs(['a', '    ```', 'b'], 'code', {})), ['code'], 'and that block holds too');
eq(cm.emitAs(['a ``` b'], 'code', {}), ['```', 'a ``` b', '```'],
  'an inline run is not a fence line');
eq(lexTypes(cm.emitAs(['a ``` b'], 'code', {})), ['code'], 'and that block holds too');

// --- finding 3: only a REAL closing fence may be dropped --------------------
// stripMarker matched "looks like a fence" without comparing character or
// length, so it ate a line of the user's code whenever the last line was a
// fence-shaped line that marked does NOT treat as closing.
eq(cm.stripMarker(['````', 'a', '```'], 'code').content, ['a', '```'],
  'a shorter run does not close a longer fence, so it is content');
eq(cm.stripMarker(['```', 'a', '~~~'], 'code').content, ['a', '~~~'],
  'a tilde run does not close a backtick fence');
eq(cm.stripMarker(['~~~', 'a', '```'], 'code').content, ['a', '```'], 'and the mirror case');
eq(cm.stripMarker(['```', 'a', '```js'], 'code').content, ['a', '```js'],
  'a closing fence may not carry an info string');
eq(cm.stripMarker(['```', 'a', '    ```'], 'code').content, ['a', '    ```'],
  '4 columns of indent is past the closing-fence window');
eq(cm.stripMarker(['```', 'a', '   ```'], 'code').content, ['a'],
  '3 columns of indent still closes');
eq(cm.stripMarker(['```', 'a'], 'code').content, ['a'],
  'an unterminated fence keeps every body line');
// MEASURED CORRECTION to review finding 3: a LONGER run of the same character
// really does close a shorter fence (marked: '````\na\n```' keeps the '```',
// but '```\na\n````' does not). The original example was not a bug.
eq(cm.stripMarker(['```js', 'a', '````'], 'code').content, ['a'],
  'a longer run of the same char DOES close');

// --- finding 2, revised in v3.11: a multi-line li strips its CONTENT column -----
// Finding 2 refused a multi-line li because the old code flattened every
// continuation with replace(/^\s+/, ''), destroying structure. v3.11 converts
// it without that guess: each continuation loses exactly the marker's width
// (deeper indentation keeps its relative columns), and only a lazy line
// indented LESS than that loses all of its leading whitespace.
eq(cm.stripMarker(['- a', '  cont'], 'li'), { content: ['a', 'cont'], ok: true },
  'a hard-wrapped li strips the content column off its continuation');
eq(cm.stripMarker(['- a', '      indented cont'], 'li').content, ['a', '    indented cont'],
  'only the content column goes; the extra indentation stays relative, not flattened');
eq(cm.stripMarker(['1. a', 'lazy cont'], 'li').content, ['a', 'lazy cont'],
  'a lazy continuation (less indent than the content column) loses its leading space');
eq(cm.stripMarker(['- [x] a', '  cont'], 'li').content, ['a', 'cont'], 'the checkbox comes off the first line only');
eq(cm.stripMarker(['- a'], 'li').ok, true, 'a single-line li is unaffected');

// --- finding 4: an empty ATX heading is a heading --------------------------
// Measured: marked lexes '#', '##', '###', '## ##' and '#### #' all as a
// heading whose text is ''. Refusing them showed the user 此區塊的格式無法轉換
// when they opened the menu on an empty heading.
eq(cm.stripMarker(['##'], 'heading'), { content: [''], ok: true },
  'a hashes-only heading is empty, not unstrippable');
eq(cm.stripMarker(['#'], 'heading').content, [''], 'h1 likewise');
eq(cm.stripMarker(['## ##'], 'heading').content, [''], 'a bare closing sequence leaves empty content');
eq(cm.stripMarker(['#### #'], 'heading').content, [''], 'ditto with an odd-length closing run');
eq(cm.stripMarker(['## '], 'heading').content, [''], 'hashes plus a trailing space');
eq(cm.stripMarker(['## alpha#'], 'heading').content, ['alpha#'],
  'a # not preceded by a space is content, not a closing sequence');
eq(cm.stripMarker(['## alpha #x'], 'heading').content, ['alpha #x'], 'a non-run tail is content');
eq(cm.stripMarker(['## alpha  ##  '], 'heading').content, ['alpha'],
  'closing run plus trailing whitespace');
// Still refused, because marked does not lex these as headings either.
eq(cm.stripMarker(['#alpha'], 'heading').ok, false, 'no space after the hashes is not a heading');
eq(cm.stripMarker(['####### alpha'], 'heading').ok, false, 'seven hashes is not a heading');

// An empty heading must not gain a trailing space on the way back out, or a
// no-op conversion would rewrite bytes.
eq(cm.emitAs([''], 'h2', {}), ['##'], 'an empty heading emits no trailing space');
eq(cm.emitAs([], 'h2', {}), ['##'], 'no content at all, same');
eq(lexTypes(cm.emitAs([''], 'h2', {})), ['heading'], 'and it still lexes as a heading');

// A quote as list items: its own items and nesting, its other text as items.
const asList = (q, target, kind) => {
  const r = cm.listItemsOf(q.split('\n'), kind || 'blockquote', target);
  return cm.emitItems(r.items, target, {}).join('\n');
};
for (const [q, target, want] of [
  ['> - q\n> - r', 'ul', '- q\n- r'],
  ['> - q\n>   - k\n>     more\n> - r', 'ol', '1. q\n   1. k\n      more\n2. r'],
  ['> intro:\n> - q\n>\n> tail\n> two', 'ul', '- intro:\n- q\n- tail\n  two'],
  ['> 1. a\n>    lazy\n>\n>    second\n>    1. k\n>\n>    after\n> 2. b', 'ul', '- a\n  lazy\n\n  second\n  - k\n  - after\n- b'],
  ['> # 1. T\n> body\n> - x', 'ul', '- 1\\. T\n- body\n- x'],
  ['> > in\n> > - k\n>\n> out', 'ul', '- in\n- k\n- out'],
  ['> [!NOTE]\n> - [x] done\n> - [ ] todo', 'task', '- [x] done\n- [ ] todo'],
  ['> - - x\n> - y', 'ul', '- x\n- y'],
  ['> - q\n>\n>   ```\n>   - code\n>   ```\n> - r', 'ul', '- q\n\n  ```\n  - code\n  ```\n- r'],
  ['> a\n> 2. b', 'ul', '- a\n  2. b'],
  // Formulas and html are not read as Markdown: the quote is one item then.
  ['> $$\n> a\n> =\n> b\n> $$', 'ul', '- $$\n  a\n  =\n  b\n  $$'],
  ['> <pre>\n> - a\n> # b\n> </pre>', 'ul', '- <pre>\n  - a\n  # b\n  </pre>'],
  ['> t\n> <!-- a\n> # b -->', 'ul', '- t\n  <!-- a\n  # b -->'],
  ['> <details>\n>\n> - a\n>\n> </details>', 'ul', '- <details>\n\n  - a\n\n  </details>'],
  ['> - q\n>\n>   $$\n>   - a\n>   $$', 'ul', '- - q\n\n    $$\n    - a\n    $$'],
  ['> - <https://a.b> `$x`\n> - r', 'ul', '- <https://a.b> `$x`\n- r'],
  ['> - q\n>   ```\n>   <div>$$\n>   ```', 'ul', '- q\n\n  ```\n  <div>$$\n  ```'],
  ['> a\n>\n> b', 'ul', '- a\n\n  b'],
]) eq(asList(q, target), want, 'quote → ' + target + ': ' + JSON.stringify(q));
eq(asList('## 1. Alpha', 'ul', 'heading'), '- 1\\. Alpha', 'a heading\'s text stays text');
eq(cm.stripMarker(['## - a'], 'heading', 'text').content, ['\\- a'], 'as a paragraph too');
eq(cm.stripMarker(['## - a'], 'heading', 'h1').content, ['- a'], 'on a heading line it needs nothing');
eq(cm.stripMarker(['> - q', '> - r'], 'blockquote', 'h1').content, ['q', 'r'], 'one heading line holds the words, not the markers');
eq(cm.emitItems([{ depth: 0, lines: ['a'] }, { depth: 1, lines: ['b'] }, { depth: 0, lines: ['c'] }], 'ol', { ordinal: 9, style: ')' }),
  ['9) a', '   1. b', '10) c'], 'numbered on from the list it joins, in its style');

console.log('convert-md.test.js OK (' + checks + ' checks)');
