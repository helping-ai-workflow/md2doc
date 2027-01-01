'use strict';
// lib/compare.js: what counts as a change, what it is called, and that taking
// changes back one by one always ends at the old version. The random part runs
// over the repo's own documents with a fixed seed; MD2DOC_COMPARE_SEED and
// MD2DOC_COMPARE_RUNS widen it.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { compare, applyEdit } = require('../lib/compare.js');

const texts = (a, b) => compare(a, b).changes.map((c) => c.place + '｜' + c.text);
const undo = (b, c) => applyEdit(b.split('\n'), c.edit).join('\n');
// Every change taken back, the last first, each from a fresh comparison.
function undoAll(a, b) {
  let cur = b;
  for (let i = 0; i < 400; i++) {
    const { changes } = compare(a, cur);
    if (!changes.length) return cur;
    const c = changes.filter((x) => x.edit).pop();
    assert.ok(c, 'no edit for ' + changes[0].text);
    cur = undo(cur, c);
  }
  throw new Error('never ended');
}
const only = (name, a, b, want) => {
  assert.deepStrictEqual(texts(a, b), want, name);
  assert.strictEqual(undoAll(a, b), a, name + ': back to the old bytes');
  console.log('  ' + name + ' OK');
};
const none = (name, a, b) => { assert.deepStrictEqual(texts(a, b), [], name); assert.deepStrictEqual(texts(b, a), [], name + ', the other way'); console.log('  ' + name + ' OK'); };

// ── what does not count ──
none('a paragraph wrapped elsewhere', '# A\n\n本模組把平行資料\n轉成串列 and more words\n', '# A\n\n本模組把平行資料轉成串列 and\nmore words\n');
none('blank lines', '# A\n\na\n\nb\n', '# A\n\n\n\na\n\n\nb\n\n\n');
none('table padding and dashes', '| a | b |\n|---|---|\n| 1 | 2 |\n', '|a|b|\n|:-----|---|\n|  1  |2|\n'.replace(':', ''));
none('list marker', '- a\n- b\n  - c\n', '* a\n* b\n  + c\n');
none('numbers of an ordered list', '1. a\n2. b\n', '1. a\n1. b\n');
none('emphasis spelling', 'a **b** *c* d\n', 'a __b__ _c_ d\n');
none('fence spelling', '```js\nx\n```\n', '~~~~js\nx\n~~~~\n');
none('heading spelling', '# A\n\n## B\n', 'A\n===\n\nB\n---\n');
none('an anchor and a comment', '圖 1：a\n\nb\n', '<a id="x"></a>圖 1：a\n\n<!-- note -->\n\nb\n');
none('CRLF and a BOM', '# A\n\nb\n', '\ufeff# A\r\n\r\nb\r\n');

// ── words ──
only('a Chinese word', '# A\n\n重置為非同步重置，低有效。\n', '# A\n\n重置為同步重置，低有效。\n', ['A｜非同步 → 同步']);
only('words changed for others are one change', '# A\n\n鮑率固定為 115200，由外部除頻。\n', '# A\n\n鮑率由 baud_div 設定，由外部除頻。\n', ['A｜固定為 115200 → 由 baud_div 設定']);
only('two places in one paragraph', 'the quick brown fox jumps over the lazy dog today\n', 'the slow brown fox jumps over the lazy cat today\n', ['文件開頭｜quick → slow', '文件開頭｜dog → cat']);
only('inside emphasis', 'a **very old thing** b\n', 'a **very new thing** b\n', ['文件開頭｜old → new']);
only('emphasis put on a word', 'the plain word stands here alone\n', 'the **plain** word stands here alone\n', ['文件開頭｜「plain」的格式或連結']);
only('a link leads elsewhere', 'see [the page](a.html) for more\n', 'see [the page](b.html) for more\n', ['文件開頭｜「the page」的格式或連結']);
only('code', 'use `a[7:0]` here now\n', 'use `a[15:0]` here now\n', ['文件開頭｜a[7:0] → a[15:0]']);
only('a formula in a line', '寬度是 $W$，深度是 8。\n', '寬度是 $W+1$，深度是 8。\n', ['文件開頭｜W → W+1']);
only('the address of a link defined below', 'see [x] and [y][Y]\n\n[x]: a.html\n[y]: b.html\n', 'see [x] and [y][Y]\n\n[x]: a.html\n[y]: c.html\n', ['連結 [y]｜b.html → c.html']);
only('a wrapped line in a quote', '> one two three\n> four five six\n', '> one two three\n> four 5 six\n', ['文件開頭｜five → 5']);
only('a heading', '# A\n\n## 時脈\n\nx\n', '# A\n\n## 時脈與重置\n\nx\n', ['時脈與重置｜新增「與重置」']);

// ── blocks ──
only('a paragraph', '# A\n\na b c\n\nd e f\n', '# A\n\na b c\n\nnew text\n\nd e f\n', ['A｜新增一段「new text」']);
only('a section is one change', '# A\n\n## B\n\nx\n', '# A\n\n## N\n\np\n\n- i\n\n### N2\n\nq\n\n## B\n\nx\n', ['N｜新增一節「N」']);
only('a row', '| n | d |\n|---|---|\n| clk | 時脈 |\n| busy | 忙 |\n', '| n | d |\n|---|---|\n| clk | 時脈 |\n| en | 開 |\n| busy | 忙 |\n', ['文件開頭，表格｜新增一列 en']);
only('two rows gone', '表 1：x\n\n| n | d |\n|---|---|\n| a | 1 |\n| b | 2 |\n| c | 3 |\n', '表 1：x\n\n| n | d |\n|---|---|\n| c | 3 |\n', ['表 1｜刪除 2 列：a、b']);
only('a cell', '表 1：x\n\n| n | d |\n|---|---|\n| a | in |\n| b | in |\n', '表 1：x\n\n| n | d |\n|---|---|\n| a | in |\n| b | out |\n', ['表 1，b｜in → out']);
only('an empty cell filled', '| n | d |\n|---|---|\n| a |  |\n| b | in |\n', '| n | d |\n|---|---|\n| a | x |\n| b | in |\n', ['文件開頭，表格，a｜新增「x」']);
only('a column', '| n | d |\n|---|---|\n| a | in |\n', '| n | w | d |\n|---|---|---|\n| a | 8 | in |\n', ['文件開頭，表格｜新增「w」欄']);
only('a pipe in a cell', '| n | d |\n|---|---|\n| a | x \\| y |\n', '| n | d |\n|---|---|\n| a | x \\| z |\n', ['文件開頭，表格，a｜y → z']);
only('items', '- a\n- b\n- c\n', '- a\n- b\n- n1 x\n- n2 y\n- c\n', ['文件開頭｜新增 2 項']);
only('an item in an item', '- a\n  - b\n- c\n', '- a\n  - b\n  - d\n- c\n', ['文件開頭｜新增一項「d」']);
only('a box ticked', '- [ ] do it\n- [ ] more\n', '- [x] do it\n- [ ] more\n', ['文件開頭｜勾選「do it」']);
only('a callout of another kind', '> [!NOTE]\n> text\n', '> [!WARNING]\n> text\n', ['文件開頭｜提示框的類型有修改']);
only('a line of code', '```js\na();\nb();\nc();\n```\n', '```js\na();\nc();\n```\n', ['文件開頭｜刪除 1 行程式碼']);
only('a waveform', '```wavedrom\n{signal:[{name:"a",wave:"p."}]}\n```\n', '```wavedrom\n{signal:[{name:"a",wave:"p.."}]}\n```\n', ['文件開頭｜波形有修改']);
only('a formula', 'x\n\n$$\na\n$$\n', 'x\n\n$$\nb\n$$\n', ['文件開頭｜公式有修改']);
only('a drawing nothing like the one before', '# A\n\n```mermaid\ngraph TD; A-->B\n```\n', '# A\n\n```mermaid\nsequenceDiagram\n  X->>Y: z\n```\n', ['A｜圖有修改']);
only('the front matter', '---\nversion: 1.0\nauthor: a\n---\n# A\n', '---\nversion: 1.1\nauthor: a\n---\n# A\n', ['文件資訊｜版本：1.0 → 1.1']);
only('a footnote', 'x[^1]\n\n[^1]: old note\n', 'x[^1]\n\n[^1]: new note\n', ['註腳 1｜old → new']);

// A picture whose file is another one: listed, its old file is not text.
{
  const assets = { keyOf: (side, href) => side + href };
  const { changes } = compare('![a](a.png)\n', '![a](a.png)\n', { assets });
  assert.deepStrictEqual(changes.map((c) => [c.text, c.edit, c.file]), [['圖檔內容有更新', null, true]]);
  const inText = compare('see ![a](a.png) here\n', 'see ![a](a.png) here\n', { assets }).changes;
  assert.deepStrictEqual(inText.map((c) => [c.text, c.edit]), [['圖檔內容有更新', null]]);
  console.log('  a picture of the same name OK');
}

// A picture named by reference: its address stands in a definition elsewhere.
only('the address of a picture by reference', '# T\n\n![p][i]\n\nx ![q][i] y\n\n[i]: a.png\n', '# T\n\n![p][i]\n\nx ![q][i] y\n\n[i]: b.png\n', ['圖片 [i]｜a.png → b.png']);
only('a picture by its name alone', '# T\n\n![i]\n\n[i]: a.png\n', '# T\n\n![i]\n\n[i]: b.png\n', ['圖片 [i]｜a.png → b.png']);
only('the definition of a picture gone', '# T\n\n![p][i]\n\n[i]: a.png\n', '# T\n\n![p][i]\n', ['圖片 [i]｜刪除圖片位址 a.png']);
only('the definition of a picture in a line gone', '# T\n\nx ![p][i] y\n\n[i]: a.png\n', '# T\n\nx ![p][i] y\n', ['圖片 [i]｜刪除圖片位址 a.png']);
only('two pictures in a line, the address of the second gone', '![q][i] 1 ![p][j] 2\n\n[i]: a.png\n[j]: b.png\n', '![q][i] 1 ![p][j] 2\n\n[i]: a.png\n', ['圖片 [j]｜刪除圖片位址 b.png']);
only('a paragraph gone whose picture has another address since', '# T\n\nsee ![p][i] here\n\n[i]: a.png\n', '# T\n\n[i]: b.png\n', ['T｜刪除一段「see p here」', '圖片 [i]｜a.png → b.png']);
{
  const a = '# T\n\n![p][i]\n';
  const b = a + '\n[i]: a.png\n';
  assert.deepStrictEqual(texts(a, b), ['圖片 [i]｜新增圖片位址 a.png']);
  assert.deepStrictEqual(compare(a, undo(b, compare(a, b).changes[0])).changes, []);
  // Another file with the same picture in it looks the same.
  const assets = { keyOf: (side, href) => (/^[xy]\.png$/.test(href) ? 'same' : href) };
  for (const [x, y] of [['![p](x.png)\n', '![p](y.png)\n'], ['![p][i]\n\n[i]: x.png\n', '![p][i]\n\n[i]: y.png\n']]) assert.deepStrictEqual(compare(x, y, { assets }).changes, []);
  console.log('  a definition that came, and the same picture under another name OK');
}

// The definition written in a quote or an item.
for (const [where, put] of [['a quote', (d) => '> [p][i]\n>\n> ' + d + '\n'], ['an item', (d) => '- [p][i]\n\n  ' + d + '\n- b\n'], ['a quote in an item', (d) => '- x\n\n  > [p][i]\n  >\n  > ' + d + '\n'], ['a callout', (d) => '> [!NOTE]\n> [p][i]\n>\n> ' + d + '\n'], ['the first line of a quote', (d) => '> ' + d + '\n>\n> [p][i]\n']]) {
  only('the address of a link in ' + where, '# T\n\n' + put('[i]: a.html'), '# T\n\n' + put('[i]: b.html'), ['連結 [i]｜a.html → b.html']);
  for (const [a, b] of [[put('[i]: a.html'), put('').replace(/^[> ]+$/gm, (l) => l.trimEnd())], [put('').replace(/^[> ]+$/gm, (l) => l.trimEnd()), put('[i]: a.html')]]) {
    const list = compare(a, b).changes;
    assert.strictEqual(list.length, 1, where + ': ' + list.map((c) => c.text));
    assert.deepStrictEqual(compare(a, undo(b, list[0])).changes, [], where);
  }
}
only('a quote gone with the address in it', 'x\n\n> [p][i]\n>\n> [i]: a.html\n\ny\n', 'x\n\ny\n', ['文件開頭｜刪除引用「p」']);
only('a quote new with the address in it', 'x\n\ny\n', 'x\n\n> [p][i]\n>\n> [i]: a.html\n\ny\n', ['文件開頭｜新增引用「p」']);

// A fence further in, or further out: a line goes back in the indent of the fence as it stands.
{
  const sole = (name, a, b, left, want) => {
    const { changes } = compare(a, b);
    assert.deepStrictEqual(changes.map((c) => c.text), want, name);
    let cur = b;
    for (let k = changes.length; k > 0; k--) { const list = compare(a, cur).changes; assert.strictEqual(list.length, k, name + ': one press, one line'); cur = undo(cur, list[k - 1]); }
    assert.strictEqual(cur, left, name);
    assert.deepStrictEqual(compare(a, cur).changes, [], name);
    console.log('  ' + name + ' OK');
  };
  sole('a fence no longer indented', '  ```python\n  def f():\n      return 1\n  ```\n', '```python\ndef f():\n    return 2\n```\n', '```python\ndef f():\n    return 1\n```\n', ['1 → 2']);
  sole('a fence indented now', '```python\ndef f():\n\n    return 1\n```\n', '   ```py\n   def f():\n       return 2\n   ```\n', '   ```python\n   def f():\n\n       return 1\n   ```\n', ['語言 python → py', '修改 2 行程式碼']);
  // The number a list starts with; those after it only follow.
  sole('a list that starts elsewhere', '1. a\n2. b\n', '5. a\n6. b\n', '1. a\n6. b\n', ['編號從 1 開始 → 從 5 開始']);
  sole('a list in an item that starts elsewhere', '- x\n\n  1. a\n  2. b\n', '- x\n\n  4. a\n  5. b\n', '- x\n\n  1. a\n  5. b\n', ['編號從 1 開始 → 從 4 開始']);
  sole('another start and a new first item', '3. aa bb\n', '1. zz yy\n2. aa bb\n', '3. aa bb\n', ['編號從 3 開始 → 從 1 開始', '新增一項「zz yy」']);
  // Another width of the number: what stands under the words of the item moves along, and no item falls out.
  for (const [x, y] of [[9, 10], [10, 9], [1, 100], [100, 1]]) {
    for (const [what, put] of [['', (t) => t], [' in a quote', (t) => t.replace(/^/gm, '> ').replace(/ +$/gm, '').replace(/\n>$/, '\n')], [' in an item', (t) => '- top\n\n' + t.replace(/^(?=.)/gm, '  ')]]) {
      const doc = (n, more) => { const p = ' '.repeat(String(n).length + 2); return put(n + '. a\n\n' + p + 'cont\n\n' + p + '- x\n' + p + '  - deep\n' + (n + 1) + '. b' + (more || '') + '\n'); };
      const name = x + ' to ' + y + what;
      const press = (a, b, text) => {
        const list = compare(a, b).changes;
        const c = list.find((k) => k.text === text);
        assert.ok(c, name + ': ' + list.map((k) => k.text));
        const next = undo(b, c);
        assert.deepStrictEqual(compare(a, next).changes.map((k) => k.text), list.filter((k) => k !== c).map((k) => k.text), name + ': only that one goes\n' + next);
        return next;
      };
      press(doc(x), doc(y, ' more'), '編號從 ' + x + ' 開始 → 從 ' + y + ' 開始');
      // The first item gone, the first item new: the one behind it takes the number.
      const two = doc(x);
      const first = (t, n) => put(n + '. zz yy\n\n' + ' '.repeat(String(n).length + 2) + 'qq ww\n') + (what === ' in an item' ? t.slice(7) : t);
      press(first(two, y), two, '刪除一項「zz yy qq ww」');
      press(two, first(two, y), '新增一項「zz yy qq ww」');
    }
  }
  console.log('  a number of another width OK');
  none('the numbers after the first', '1. a\n1. b\n1. c\n', '1. a\n2. b\n9. c\n');
}

// One very long paragraph with hundreds of small changes: each is its own, and it does not take the server with it.
{
  const words = ['clock', '**data**', 'reset', '`tx`', '時脈', '資料', 'valid', '[ready](a.html)'];
  let s = 7;
  const next = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s; };
  let old = '';
  while (Buffer.byteLength(old) < 69000) old += words[(next() >> 8) % 8] + ' ' + ((next() >> 8) % 977) + ' ';
  let n = 0;
  const now = old.split(' ').map((w, i) => (i % 40 === 7 ? (n++, w + 'x') : w)).join(' ');
  const t = process.hrtime.bigint();
  const { changes } = compare(old + '\n', now + '\n');
  const ms = Number(process.hrtime.bigint() - t) / 1e6;
  assert.ok(n > 200 && changes.length > 200 && changes.length <= n, n + ' → ' + changes.length);
  assert.ok(ms < 4000, 'compared in ' + Math.round(ms) + ' ms');
  for (const k of [0, changes.length >> 1, changes.length - 1]) assert.strictEqual(compare(old + '\n', undo(now + '\n', changes[k])).changes.length, changes.length - 1);
  console.log('  a paragraph of 69 KB with ' + changes.length + ' changes OK (' + Math.round(ms) + ' ms)');
}

// ── numbers that only follow ──
{
  const fig = (n, t) => '圖 ' + n + '：' + t + '\n';
  const wave = (w) => '```wavedrom\n{signal:[{name:"a",wave:"' + w + '"}]}\n```\n\n';
  const a = '# T\n\n## 1. 甲\n\n見圖 2 與[2. 乙](#2-乙)。\n\n' + wave('p.') + fig(1, '一') + '\n## 2. 乙\n\n' + wave('p...') + fig(2, '二');
  const b = '# T\n\n## 1. 甲\n\n見圖 3 與[3. 乙](#3-乙)。\n\n' + wave('p.') + fig(1, '一') + '\n## 2. 新\n\n' + wave('n') + fig(2, '新') + '\n## 3. 乙\n\n' + wave('p...') + fig(3, '二');
  const { changes } = compare(a, b);
  assert.deepStrictEqual(changes.map((c) => c.type + ' ' + c.text), ['add 新增一節「2. 新」', 'num 編號跟著調整 4 處']);
  assert.strictEqual(changes[1].edit, null, 'the numbers are right while the section is there');
  assert.strictEqual(undoAll(a, b), a, 'numbers and the id of the link go back together');
  console.log('  numbers that follow are one line OK');
}

// The number of a caption stands behind its 「圖」, or in the title of the picture: each is marked where it stands.
{
  const wave = (w) => '```wavedrom\n{signal:[{name:"a",wave:"' + w + '"}]}\n```\n\n';
  for (const cap of ['圖 N：時序', '**圖 N：** 時序', '<a id="f"></a>圖 N：時序', '圖 3-N：時序']) {
    const k = (n) => cap.replace('N', n);
    const ref = (n) => '見' + (cap.includes('3-') ? '圖 3-' : '圖 ') + n + '。\n\n';
    const r = compare('# T\n\n' + ref(1) + wave('p.') + k(1) + '\n', '# T\n\n' + ref(2) + wave('n') + k(1).replace('時序', '新') + '\n\n' + wave('p.') + k(2) + '\n');
    assert.deepStrictEqual(r.changes.map((c) => c.text), ['新增圖', '編號跟著調整 2 處'], cap);
    assert.strictEqual((JSON.stringify(r.tokens).match(/cmp-num/g) || []).length, 2, cap + ': as many marks as the list says');
  }
  const r = compare('# T\n\n見圖 1。\n\n![x](a.png "圖 1：甲")\n', '# T\n\n見圖 2。\n\n![y](b.png "圖 1：乙")\n\n![x](a.png "圖 2：甲")\n');
  assert.deepStrictEqual(r.changes.map((c) => c.text), ['新增圖片', '編號跟著調整 2 處'], 'a caption in a title');
  console.log('  the number of a caption OK');
}

// ── what one press takes back ──
// The list loses the one line that was pressed, whichever it was.
{
  const base = '# 規格\n\n第一段 one two three four。\n\n> 引言 a b c d\n>\n> 第二句 e f g h\n\n> [!NOTE]\n> 提示 i j k l\n\n| 名 | 值 |\n|---|---|\n| a | 1 |\n| b | 2 |\n\n- 甲 one two\n\n  續 three four\n- 乙\n  - 丙\n\n```js\na();\nb();\nlong line one;\nq\n```\n\n最後一段話。\n';
  const steps = [['one two three', 'one 2 three'], ['> 引言', '> 新的開頭一句\n>\n> 引言'], ['e f g h', 'e f G h'], ['i j k', 'i J k'], ['> [!NOTE]\n', '> [!NOTE]\n> 加在前面的話。\n>\n'], ['| a | 1 |', '| a | 7 |\n| z | 9 |'], ['- 甲 one', '- 全新\n\n  甲 one'],
    ['續 three', '續 THREE'], ['  - 丙', '  - 丙\n  - 丁'], ['b();\n', 'c();\n'], ['one;\nq\n', 'one;\nq\nr\n'], ['- 乙\n', '- 乙改\n'], ['最後一段話。', '插入一段。\n\n最後一段話。'], ['> 引言 a b c d\n>\n', '']];
  const key = (c) => c.place + '｜' + c.text;
  let tried = 0;
  for (let n = 1; n < 1 << steps.length; n += 37) {
    for (const turn of [0, 1]) {
      const other = steps.reduce((t, [x, y], i) => (n >> i & 1 ? t.replace(x, () => y) : t), base);
      const [a, b] = turn ? [other, base] : [base, other];
      const { changes } = compare(a, b);
      for (const c of changes) {
        const left = compare(a, undo(b, c)).changes;
        assert.deepStrictEqual(left.map(key), changes.filter((x) => x !== c).map(key), 'after ' + key(c) + ' in\n' + b);
        tried++;
      }
    }
  }
  console.log('  one press takes back one line of the list, ' + tried + ' times OK');
}
// What can only go back together is one line, which names all of it: here the fence of the new block is too short for the old line.
{
  const a = '````\none\n```\ntwo three\nfour\nfive\n````\n';
  const b = '```\none\ntwo 3\nfour\nfive\nsix\n```\n';
  const { changes, alias } = compare(a, b);
  assert.deepStrictEqual(changes.map((c) => c.text), ['修改 2 行程式碼（連同：新增 1 行程式碼）']);
  assert.deepStrictEqual([...alias.values()], [changes[0].id], 'the marks of the other lead to it');
  assert.strictEqual(undo(b, changes[0]), a);
  console.log('  what goes back together is one line OK');
}

// ── nothing in common ──
{
  const a = '# 規格\n\n第一份文件講時脈。\n\n- 甲\n- 乙\n';
  const b = '# Menu\n\nSoup of the day.\n\n| dish | price |\n|---|---|\n| stew | 9 |\n';
  assert.ok(compare(a, b).changes.length >= 2);
  assert.strictEqual(compare('', b).changes.length, 1, 'an empty old version: all of it is new');
  assert.strictEqual(undoAll(a, b).trim(), a.trim());
  console.log('  two documents with nothing in common OK');
}

// ── random edits over real documents ──
{
  let seed = Number(process.env.MD2DOC_COMPARE_SEED) || 7;
  const runs = Number(process.env.MD2DOC_COMPARE_RUNS) || 260;
  const ri = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return Math.floor((seed / 0x80000000) * n); };
  const pick = (list) => list[ri(list.length)];
  const root = path.join(__dirname, '..');
  const docs = ['README.md', 'docs/readme/demo.md', 'lib/syntax.md', 'test/fixtures/roundtrip.md', 'test/fixtures/roundtrip-lists.md', 'docs/claude/numbering.md']
    .map((f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r/g, '').split('\n'));
  const words = ['新字', '同步', 'clk', '42', '**粗**', '`code`', ' 空 格 ', '。', '|', '$x^2$', '[連結](#a)', '圖 2', '- ', '> ', '## ', '<b>x</b>'];
  const rows = ['', '- 新項目', '  - 子項', '1. 一', '| a | b |', '> 引用', '> [!NOTE]', '## 新標題', '新的段落。', '```', '$$', '---', '圖 1：說明', '[^1]: 註腳', '[a]: http://x.y', '    縮排', '<div>', '</div>'];
  const edit = (L) => {
    const i = ri(L.length);
    const at = ri((L[i] || '').length + 1);
    switch (ri(8)) {
      case 0: L.splice(i, 1 + ri(3)); break;
      case 1: L.splice(i, 0, ...L.slice(ri(L.length)).slice(0, 1 + ri(4))); break;
      case 2: case 3: if (L[i]) L[i] = L[i].slice(0, at) + pick(words) + L[i].slice(at + ri(4)); break;
      case 4: L.splice(i, 0, '', '另一段 text。', ''); break;
      case 5: { const cut = L.splice(i, 1 + ri(5)); L.splice(ri(L.length + 1), 0, ...cut); break; }
      case 6: L.splice(i, 0, pick(rows)); break;
      default: L[i] = pick(words) + (L[i] || '');
    }
  };
  let steps = 0;
  for (let n = 0; n < runs; n++) {
    const doc = pick(docs);
    const from = ri(Math.max(1, doc.length - 50));
    const old = doc.slice(from, from + 15 + ri(60));
    const now = old.slice();
    for (let k = 1 + ri(7); k > 0; k--) edit(now);
    const a = old.join('\n');
    let cur = now.join('\n');
    let changes;
    for (let g = 0; g < 120; g++) {
      ({ changes } = compare(a, cur));
      if (!changes.length) break;
      const c = pick(changes);
      assert.ok(c.edit || c.type === 'num', 'run ' + n + ': ' + c.text + ' cannot be taken back');
      if (c.edit) { cur = undo(cur, c); steps++; }
    }
    assert.ok(!changes.length, 'run ' + n + ' never got back to the old version: ' + JSON.stringify(changes.map((c) => c.text)));
  }
  console.log('  ' + runs + ' random edits taken back in ' + steps + ' steps OK');
}
console.log('compare.test.js OK');
