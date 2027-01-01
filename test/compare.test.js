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
