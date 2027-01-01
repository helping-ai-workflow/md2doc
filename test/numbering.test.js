#!/usr/bin/env node
'use strict';
// lib/numbering.js: figure, table and section numbers and the links that name
// them. Every case is a document before a write, the one after it, and the
// document the step has to end in.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const N = require('../lib/numbering.js');
const { UndoStack } = require('../lib/editor/lineops.js');

let count = 0;
const check = (name, fn) => { fn(); count++; console.log('ok   ' + name); };
const L = (s) => s.replace(/^\n/, '').split('\n');

// The write that turns `a` into `b`, as the editor's one contiguous op.
function opOf(a, b) {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let q = 0;
  while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  return { startLine: p + 1, endLine: a.length - q, before: a.slice(p, a.length - q), after: b.slice(p, b.length - q) };
}
const settle = (a, b, o) => N.settle(a, b, Object.assign({ op: opOf(a, b) }, o));
const step = (a, b, o) => settle(L(a), L(b), o).lines.join('\n');

const DOC = `
# UART

## 1. 概述

方塊圖見 [圖 1](#fig-block)，訊號見 [表 1](#tbl-io)。

![](block.png)

<a id="fig-block"></a>圖 1：傳送器方塊圖

<a id="tbl-io"></a>表 1：介面訊號

| 訊號 | 說明 |
|---|---|
| txd | 見 [如圖 2 所示](#fig-fsm) |

## 2. 控制

### <a id="sec-fsm"></a>2.1 狀態機

- 狀態轉換見 [圖 2](#fig-fsm)
  - 內層 [**圖 2**](#fig-fsm)

![](fsm.png)

<a id="fig-fsm"></a>圖 2：狀態圖

### 2.2 時序

見 [第 2.1 節](#sec-fsm)、[2.1 狀態機](#sec-fsm)、[這裡](#sec-fsm)。
`;

check('a consistent document: nothing to say, and an edit of plain text writes nothing', () => {
  const a = L(DOC);
  assert.deepStrictEqual(N.look(a), { stale: 0, dead: [] });
  const b = a.slice();
  b[4] = b[4] + '多一句。';
  assert.deepStrictEqual(settle(a, b).edits, []);
});

check('a figure put in first moves every number, in captions, links, tables and lists', () => {
  const b = DOC.replace('## 1. 概述\n', '## 1. 概述\n\n![](sys.png)\n\n圖 1：系統架構\n');
  const r = settle(L(DOC), L(b));
  assert.strictEqual(r.lines.join('\n'), L(b.replace('圖 1：傳送器', '圖 2：傳送器').replace('圖 2：狀態圖', '圖 3：狀態圖')
    .replace('[圖 1](#fig-block)', '[圖 2](#fig-block)').replace('[如圖 2 所示]', '[如圖 3 所示]')
    .replace('[圖 2](#fig-fsm)', '[圖 3](#fig-fsm)').replace('[**圖 2**]', '[**圖 3**]')).join('\n'));
  assert.deepStrictEqual([r.changed, r.stale, r.dead, r.lost], [6, 0, 0, false], 'the new one is not counted');
});

check('a figure put in with no caption takes a number too', () => {
  const b = DOC.replace('## 1. 概述\n', '## 1. 概述\n\n![](sys.png)\n');
  assert.ok(step(DOC, b).includes('圖 2：傳送器方塊圖'));
  assert.ok(step(DOC, b).includes('圖 3：狀態圖'));
  assert.deepStrictEqual(N.prefixes(L(step(DOC, b))).fig.map((x) => x.prefix), ['圖 1：', '圖 2：', '圖 3：']);
});

check('a section put in gets its number, and the sections, links and texts behind it move', () => {
  const b = DOC.replace('## 2. 控制', '## 時脈\n\n只有一個時脈。\n\n## 2. 控制');
  const out = step(DOC, b);
  assert.ok(out.includes('\n## 2. 時脈\n') && out.includes('\n## 3. 控制\n') && out.includes('</a>3.1 狀態機') && out.includes('### 3.2 時序'), out);
  assert.ok(out.includes('見 [第 3.1 節](#sec-fsm)、[3.1 狀態機](#sec-fsm)、[這裡](#sec-fsm)。'), out);
});

check('a deleted figure: the numbers behind it close up, its links stay and are counted', () => {
  const b = DOC.replace('![](block.png)\n\n<a id="fig-block"></a>圖 1：傳送器方塊圖\n\n', '');
  const r = settle(L(DOC), L(b));
  const out = r.lines.join('\n');
  assert.ok(out.includes('</a>圖 1：狀態圖') && out.includes('[如圖 1 所示](#fig-fsm)') && out.includes('[圖 1](#fig-block)'), out);
  assert.deepStrictEqual([r.changed, r.dead, r.lost], [4, 1, true]);
  assert.deepStrictEqual(N.deadRefs(r.lines).map((x) => [x.line, x.id]), [[4, 'fig-block']]);
});

check('cut and pasted back somewhere else, the link is alive and right again', () => {
  const fig = '![](block.png)\n\n<a id="fig-block"></a>圖 1：傳送器方塊圖\n\n';
  const cut = step(DOC, DOC.replace(fig, ''));
  const back = settle(L(cut), L(cut + '\n' + fig));
  assert.ok(back.lines.join('\n').includes('</a>圖 2：傳送器方塊圖') && back.lines.join('\n').includes('[圖 2](#fig-block)'));
  assert.deepStrictEqual([back.stale, back.dead], [0, 0]);
});

check('two sections change places', () => {
  const a = '## 1. A\n\n見 [第 2 節](#sec-b)。\n\n## <a id="sec-b"></a>2. B\n\n文';
  assert.strictEqual(step(a, '## <a id="sec-b"></a>2. B\n\n文\n\n## 1. A\n\n見 [第 2 節](#sec-b)。'),
    '## <a id="sec-b"></a>1. B\n\n文\n\n## 2. A\n\n見 [第 1 節](#sec-b)。');
});

check('a copy does not keep the id, wherever it lands', () => {
  const cap = '![](fsm.png)\n\n<a id="fig-fsm"></a>圖 2：狀態圖\n';
  const below = step(DOC, DOC.replace(cap, cap + '\n' + cap));
  assert.strictEqual(below.split('id="fig-fsm"').length, 2, below);
  assert.ok(below.includes('</a>圖 2：狀態圖\n\n![](fsm.png)\n\n圖 3：狀態圖\n'), below);
  const above = step(DOC, DOC.replace('## 1. 概述\n', '## 1. 概述\n\n' + cap));
  assert.ok(above.includes('## 1. 概述\n\n![](fsm.png)\n\n圖 1：狀態圖\n'), above);
  assert.ok(above.includes('<a id="fig-fsm"></a>圖 3：狀態圖') && above.includes('[圖 3](#fig-fsm)'), above);
  const head = step(DOC, DOC.replace('### 2.2 時序', '### <a id="sec-fsm"></a>2.1 狀態機\n\n### 2.2 時序'));
  assert.ok(head.includes('\n### 2.2 狀態機\n') && head.includes('### 2.3 時序'), head);
  assert.strictEqual(step('<a id="x"></a>\n\nA', '<a id="x"></a>\n\nA\n\n<a id="x"></a>'), '<a id="x"></a>\n\nA\n\n<a id="x-2"></a>', 'alone on its line it gets one of its own');
  assert.strictEqual(step('<a id="a"></a>\n\nA', '<a id="a"></a>\n\nA\n\n<a id="a"></a>'), '<a id="a"></a>\n\nA\n\n<a id="a-2"></a>', 'an id named as the tag is');
});

check('numbers that were wrong before are left alone, by every later step, and counted', () => {
  const gap = DOC.replace('</a>圖 2：', '</a>圖 5：').split('[圖 2](#fig-fsm)').join('[圖 5](#fig-fsm)').replace('**圖 2**', '**圖 5**').replace('如圖 2', '如圖 5');
  assert.strictEqual(N.look(L(gap)).stale, 4);
  const more = gap.replace('## 1. 概述\n', '## 1. 概述\n\n![](sys.png)\n\n圖 1：系統架構\n');
  const r = settle(L(gap), L(more));
  assert.strictEqual(r.lines.join('\n'), L(more).join('\n'));
  assert.ok(r.stale > 0 && r.changed === 0);
  // The sections were right, so they go on being kept right.
  const sec = step(gap, gap.replace('## 2. 控制', '## 時脈\n\n## 2. 控制'));
  assert.ok(sec.includes('## 2. 時脈') && sec.includes('## 3. 控制') && sec.includes('圖 5：狀態圖'), sec);
  // The button writes them all, and then nothing is left.
  const u = N.updateAll(L(more));
  assert.strictEqual(u.changed, r.stale);
  assert.strictEqual(N.look(N.applyEdits(L(more), u.edits)).stale, 0);
});

check('one link that was wrong before stays, the others move', () => {
  const a = '見 [圖 7](#fig-a) 與 [圖 1](#fig-a)。\n\n![](a.png)\n\n<a id="fig-a"></a>圖 1：甲';
  const r = settle(L(a), L(a.replace('![](a.png)', '![](n.png)\n\n圖 1：新\n\n![](a.png)')));
  assert.strictEqual(r.lines[0], '見 [圖 7](#fig-a) 與 [圖 2](#fig-a)。');
  assert.strictEqual(r.stale, 1);
});

check('a number the author types is the author\'s', () => {
  const r = settle(L(DOC), L(DOC.replace('## 2. 控制', '## 5. 控制')));
  assert.deepStrictEqual([r.edits, r.changed, r.stale > 0], [[], 0, true]);
  assert.deepStrictEqual(settle(L(DOC), L(DOC.replace('### 2.2 時序', '### 時序'))).edits, []);
});

check('headings without numbers stay without; a new one is numbered as the one beside it is', () => {
  const plain = '# T\n\n## A\n\n## B';
  assert.strictEqual(step(plain, plain + '\n\n## C'), plain + '\n\n## C');
  const part = '## 1. A\n\n## 2. B\n\n## 附錄';
  assert.strictEqual(step(part, '## 新\n\n' + part), '## 1. 新\n\n## 2. A\n\n## 3. B\n\n## 附錄');
  assert.strictEqual(step('## 1. A\n\n## 2. B', '## 新\n\n## 1. A\n\n## 2. B'), '## 1. 新\n\n## 2. A\n\n## 3. B');
  assert.strictEqual(step('## 1. A\n\n## 2. B', '## 1. A\n\n##\n\n## 2. B'), '## 1. A\n\n##\n\n## 2. B', 'an empty one waits for its words');
  assert.strictEqual(step('## 1. A\n\n##\n\n## 2. B', '## 1. A\n\n## 新\n\n## 2. B'), '## 1. A\n\n## 2. 新\n\n## 3. B');
  assert.strictEqual(step('## 1. A\n\n## 2. B', '## 1. A\n\n### 子\n\n## 2. B'), '## 1. A\n\n### 子\n\n## 2. B', 'no other heading of its level');
});

check('a number at the head of a title is not always a section number', () => {
  for (const s of ['## Intro\n\n## 10 Gb Ethernet\n\n## Clock', '# T\n\n## 2024年計畫\n\n## 1.x y', '## Modes\n\n### 8 bit\n\n### Wide\n\n### Off',
    '### Figure 3-1: Read\n\n### Figure 3-4: Write']) {
    assert.strictEqual(N.look(L(s)).stale, 0, s);
    assert.strictEqual(step(s, '## New\n\n' + s), '## New\n\n' + s);
  }
});

check('the forms a heading\'s number is written in are kept', () => {
  const forms = [['1. A', '2. B', '新', '1. 新'], ['1 甲 A', '2 B', '新', '1 新'], ['1、A', '2、B', '新', '1、新'], ['第 1 章 A', '第 2 章 B', '新', '第 1 章 新'], ['Chapter 1: A', 'Chapter 2: B', 'New', 'Chapter 1: New']];
  for (const [a, b, n, want] of forms) {
    const out = step(`## ${a}\n\n## ${b}`, `## ${n}\n\n## ${a}\n\n## ${b}`).split('\n\n');
    assert.strictEqual(out[0], '## ' + want);
    assert.ok(/2.*A$/.test(out[1]) && /3.*B$/.test(out[2]), out.join('|'));
  }
  const mixed = '## 1. A\n\n### 1.1 a\n\n### 1.2. b\n\n### 1.3. c\n\n### 1.4 d\n\n## 2、B\n\n## 3. C';
  assert.deepStrictEqual(N.faults(L(mixed)), []);
  assert.strictEqual(step(mixed, mixed.replace('### 1.1 a\n\n', '')), '## 1. A\n\n### 1.1. b\n\n### 1.2. c\n\n### 1.3 d\n\n## 2、B\n\n## 3. C', 'written in two ways');
  assert.strictEqual(step('# 1. A\n\n## 1.1 a\n\n# 2. B', '# 新\n\n# 1. A\n\n## 1.1 a\n\n# 2. B'), '# 1. 新\n\n# 2. A\n\n## 2.1 a\n\n# 3. B', 'chapters may be H1');
  assert.strictEqual(step('第 1 章 A\n===\n\n第 2 章 B\n===', '新\n===\n\n第 1 章 A\n===\n\n第 2 章 B\n==='), '第 1 章 新\n===\n\n第 2 章 A\n===\n\n第 3 章 B\n===', 'underlined headings');
});

check('a file that is one chapter of a book, and one that begins at 0', () => {
  const ch = '# 3. 控制\n\n## 3.1 甲\n\n## 3.2 乙\n\n![](a.png)\n\n圖 3-1：甲';
  assert.strictEqual(N.look(L(ch)).stale, 0);
  assert.ok(step(ch, ch.replace('## 3.2', '## 新\n\n## 3.2')).includes('## 3.2 新\n\n## 3.3 乙'));
  assert.strictEqual(N.look(L('## 3.1 甲\n\n## 3.2 乙\n\n![](a.png)\n\n圖 3-1：甲')).stale, 0);
  assert.strictEqual(N.look(L('## 0. 前言\n\n## 1. 甲\n\n## 2. 乙')).stale, 0);
  assert.strictEqual(N.look(L('## 5. 甲\n\n## 6. 乙\n\n## 8. 丙')).stale, 1, 'chapters 5 to 9 of a book, one left out');
  assert.strictEqual(N.look(L('## 甲\n\n### 1. a\n\n### 2. b\n\n## 乙\n\n### 1. c\n\n### 2. d')).stale, 0, 'counted anew under each plain chapter');
});

check('圖 3-1 counts anew in every chapter and follows the chapter', () => {
  const a = `
## 1. A

![](a.png)

圖 1-1：甲

## 2. B

![](b.png)

<a id="fig-b"></a>圖 2-1：乙

![](c.png)

圖 2-2：丙

見 [圖 2-1](#fig-b)、[圖 2.1](#fig-b)
`;
  assert.strictEqual(N.look(L(a)).stale, 0);
  const sec = step(a, a.replace('## 2. B', '## 新\n\n## 2. B'));
  assert.ok(sec.includes('圖 3-1：乙') && sec.includes('圖 3-2：丙') && sec.includes('[圖 3-1](#fig-b)、[圖 3.1](#fig-b)'), sec);
  const fig = step(a, a.replace('![](b.png)', '![](n.png)\n\n圖 2-1：新\n\n![](b.png)'));
  assert.ok(fig.includes('圖 1-1：甲') && fig.includes('圖 2-2：乙') && fig.includes('圖 2-3：丙'), fig);
  // The new caption's words follow the document's.
  assert.deepStrictEqual(N.prefixes(L(a + '\n![](z.png)\n')).fig.map((x) => x.prefix), ['圖 1-1：', '圖 2-1：', '圖 2-2：', '圖 2-3：']);
  // Chapters without numbers count by their place; without any, the captions say.
  assert.strictEqual(N.look(L(a.replace('## 1. A', '## 第一章').replace('## 2. B', '## 第二章'))).stale, 0);
  assert.strictEqual(N.look(L('![](a.png)\n\n圖 4-1：甲\n\n![](b.png)\n\n圖 4-2：乙')).stale, 0);
  assert.strictEqual(N.look(L('![](a.png)\n\n圖 4-1：甲\n\n![](b.png)\n\n圖 4-3：乙')).stale, 1);
});

check('the word, the spacing, the colon and the bold of a caption are the document\'s', () => {
  const a = '![](a.png)\n\n**Figure 1:** first\n\n![](b.png)\n\n**Figure 2:** second\n\n[Fig. 2](#x)';
  assert.strictEqual(step(a, '![](n.png)\n\n**Figure 1:** new\n\n' + a).split('\n\n').filter((x) => x.includes('Figure')).join('|'),
    '**Figure 1:** new|**Figure 2:** first|**Figure 3:** second');
  assert.strictEqual(N.prefixes(L('![](n.png)\n\n' + a)).fig[0].prefix, 'Figure 1: ');
  assert.strictEqual(N.prefixes(L('![](n.png)\n\n圖1:甲\n\n![](n.png)')).fig[1].prefix, '圖2:');
  assert.strictEqual(N.prefixes(L('![](n.png)\n\nFigure 1: a\n\n| a |\n|---|\n| 1 |')).tab[0].prefix, 'Table 1: ', 'a first table follows the figures');
  assert.strictEqual(N.prefixes(L('![](n.png)')).fig[0].prefix, '圖 1：');
});

check('pictures without a caption that the document never counted go on not counting', () => {
  const a = '![logo](logo.png)\n\n![](a.png)\n\n圖 1：甲\n\n![](b.png)\n\n圖 2：乙';
  assert.strictEqual(N.look(L(a)).stale, 0);
  assert.strictEqual(step(a, a.replace('![](a.png)', '![](n.png)\n\n圖 1：新\n\n![](a.png)')), a.replace('![](a.png)', '![](n.png)\n\n圖 1：新\n\n![](a.png)').replace('圖 1：甲', '圖 2：甲').replace('圖 2：乙', '圖 3：乙'));
});

check('a picture whose title is its caption', () => {
  const a = '![](a.png "圖 1：甲")\n\n![](b.png "圖 2：乙")';
  assert.strictEqual(step(a, '![](n.png)\n\n圖 1：新\n\n' + a), '![](n.png)\n\n圖 1：新\n\n![](a.png "圖 2：甲")\n\n![](b.png "圖 3：乙")');
});

check('never touched: code, formulas, comments, html, quotes, plain mentions, text without a number', () => {
  const rest = '見圖 1。`[圖 1](#fig-a)` 與 $[圖 1](#fig-a)$ <!-- [圖 1](#fig-a) --> \\[圖 1](#fig-a) ![圖 1](#fig-a) [UART 1](#fig-a) [這裡](#fig-a)\n\n' +
    '```\n[圖 1](#fig-a)\n\n圖 1：甲\n```\n\n- 項\n\n      [圖 1](#fig-a)\n\n  ```c\n  [圖 1](#fig-a)\n  ```\n\n$$\n[圖 1](#fig-a)\n$$\n\n<p><a href="#fig-a">圖 1</a> [圖 1](#fig-a)</p>\n\n> 圖 1：甲\n>\n>     [圖 1](#fig-a)\n>\n> ```\n> [圖 1](#fig-a)\n> ```\n>\n> `[圖 1](#fig-a)` $[圖 1](#fig-a)$\n>\n> <p>[圖 1](#fig-a)</p>\n>\n> ## 1. 引\n\n' +
    '### Figure 9-2:\n\n### Figure 9-3: 名\n\n*Figure 3-2 名*\n\n*Figure 3-2: 名*\n\n§3.5 Figure 3-2';
  const a = '![](a.png)\n\n<a id="fig-a"></a>圖 1：甲\n\n' + rest;
  const b = '![](n.png)\n\n圖 1：新\n\n' + a;
  assert.strictEqual(step(a, b), b.replace('</a>圖 1：甲', '</a>圖 2：甲'));
});

check('a link in a quote or a callout follows, its captions and headings do not', () => {
  const a = '![](a.png)\n\n<a id="fig-a"></a>圖 1：甲\n\n> [!NOTE]\n> 見[圖 1](#fig-a)與圖 1。\n>\n> - 也看[圖 1](#fig-a)\n>\n> 圖 1：引用裡的\n\n- 項\n\n  > [圖 1](#fig-a)';
  const r = settle(L(a), L('![](n.png)\n\n圖 1：新\n\n' + a));
  assert.strictEqual(r.lines.join('\n'), '![](n.png)\n\n圖 1：新\n\n' + a.replace('</a>圖 1：', '</a>圖 2：').split('[圖 1](').join('[圖 2]('));
  assert.strictEqual(r.changed, 4);
  assert.strictEqual(N.faults(L(a.replace('見[圖 1]', '見[圖 5]'))).length, 1, '--check reads it too');
});

check('front matter and $$ blocks hold no headings and no figures', () => {
  assert.deepStrictEqual(N.targets(L('---\ntitle: 1. X\nversion: 2\n---\n\n## 1. A\n\n$$\n# 9. x\n\n| a |\n$$\n\n[x]: http://a.b\n## 2. B')).map((t) => [t.line, t.label, t.title]),
    [[5, '第 1 節', 'A'], [14, '第 2 節', 'B']]);
});

check('a link by the heading\'s own name goes on leading there', () => {
  const a = '- [2. 控制](#2-控制)\n- [2.1 狀態機](#21-狀態機) [2.1 狀態機](#2-1-狀態機)\n\n## 1. 概述\n\n## 2. 控制\n\n### 2.1 狀態機';
  assert.strictEqual(step(a, a.replace('## 2.', '## 時脈\n\n## 2.')),
    '- [3. 控制](#3-控制)\n- [3.1 狀態機](#31-狀態機) [3.1 狀態機](#3-1-狀態機)\n\n## 1. 概述\n\n## 2. 時脈\n\n## 3. 控制\n\n### 3.1 狀態機');
  assert.deepStrictEqual(N.look(L('[a](#nowhere) [b](#top) [c](#) [d](#概述)\n\n## 概述')).dead.map((r) => r.id), ['nowhere']);
});

check('the anchor of a new reference is written with it, once, and an author\'s own is used', () => {
  const a = '見 。\n\n## 1. 甲\n\n![](a.png)\n\n**圖 1：狀態圖**\n\n| a |\n|---|\n| 1 |';
  const t = N.targets(L(a));
  assert.deepStrictEqual(t.map((x) => [x.kind, x.line, x.label, x.title]), [['sec', 2, '第 1 節', '甲'], ['fig', 6, '圖 1', '狀態圖']]);
  const id = N.newId('fig', '狀態圖', new Map());
  assert.strictEqual(id, 'fig-狀態圖');
  const b = a.replace('見 。', '見 [圖 1](#fig-狀態圖)。');
  assert.strictEqual(step(a, b, { pending: new Map([[id, 6]]) }), b.replace('**圖 1', '<a id="fig-狀態圖"></a>**圖 1'));
  assert.strictEqual(step(a, a + '\n', { pending: new Map([[id, 6]]) }), a + '\n', 'nothing refers to it: nothing is written');
  const h = a.replace('見 。', '見 [第 1 節](#sec-甲)。');
  assert.ok(step(a, h, { pending: new Map([['sec-甲', 2]]) }).includes('## <a id="sec-甲"></a>1. 甲'));
  assert.strictEqual(N.newId('fig', '狀態圖', new Map([['fig-狀態圖', 1]])), 'fig-狀態圖-2');
  assert.strictEqual(N.newId('tab', 'UART TX 介面', new Map()), 'tbl-uart-tx-介面');
  assert.strictEqual(N.targets(L('![](a.png)\n\n<a id="mine"></a>圖 1：甲'))[0].id, 'mine');
});

check('lists and headings that only look numbered keep out of each other\'s way', () => {
  const a = '1. one\n2. two\n\n## 1. A\n\n## 2. B';
  assert.strictEqual(step(a, a.replace('2. two', '2. two\n3. three')), a.replace('2. two', '2. two\n3. three'));
});

check('any step on a right document ends in a right one, keeps its lines, and comes back by undo', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let run = 0; run < 300; run++) {
    const chapters = rnd(2);
    const units = [];
    const add = (at) => {
      const k = rnd(4);
      const name = 'n' + rnd(1000000);
      units.splice(at, 0, k === 0 ? { t: 'h', d: 2 + rnd(2), name } : k === 1 ? { t: 'f', name, id: rnd(2) ? 'fig-' + name : '' } : k === 2 ? { t: 't', name, id: rnd(2) ? 'tab-' + name : '' } : { t: 'p', name });
    };
    units.push({ t: 'h', d: 2, name: 'first' }, { t: 'f', name: 'f0', id: 'fig-f0' }, { t: 't', name: 't0', id: 'tbl-t0' }, { t: 'h', d: 3, name: 'sub' });
    for (let i = 0; i < 12; i++) add(rnd(units.length) + 1);
    const text = (list) => {
      let f = 0; let t = 0; let c = 0; let s = 0;
      const num = {};
      for (const u of list) {
        if (u.t === 'h' && u.d === 2) { c++; s = 0; if (chapters) f = t = 0; u.n = String(c); }
        if (u.t === 'h' && u.d === 3) { s++; u.n = c + '.' + s; }
        if (u.t === 'f') u.n = (chapters ? c + '-' : '') + ++f;
        if (u.t === 't') u.n = (chapters ? c + '-' : '') + ++t;
        if (u.id) num[u.id] = u;
      }
      return list.map((u) => {
        const a = u.id ? '<a id="' + u.id + '"></a>' : '';
        if (u.t === 'h') return '#'.repeat(u.d) + ' ' + u.n + (u.d === 2 ? '. ' : ' ') + u.name;
        if (u.t === 'f') return '![](a.png)\n\n' + a + '圖 ' + u.n + '：' + u.name;
        if (u.t === 't') return a + '表 ' + u.n + '：' + u.name + '\n\n| a |\n|---|\n| 1 |';
        return u.name + Object.values(num).map((x) => ' [' + (x.t === 'f' ? '圖 ' : '表 ') + x.n + '](#' + x.id + ')').join('');
      });
    };
    const first = text(units);
    const doc = first.join('\n\n').split('\n');
    assert.strictEqual(N.look(doc).stale, 0, doc.join('\n'));
    // Move one unit, take one out, or put a copy in: the units after it follow.
    const parts = first.slice();
    const kind = rnd(3);
    const at = 4 + rnd(parts.length - 4);
    const taken = parts.splice(at, 1)[0];
    if (kind === 0) parts.splice(1 + rnd(parts.length), 0, taken);
    if (kind === 1) parts.splice(at, 0, taken, taken);
    const next = parts.join('\n\n').split('\n');
    const op = opOf(doc, next);
    const r = N.settle(doc, next, { op });
    const shown = '\n--- before\n' + doc.join('\n') + '\n--- after\n' + r.lines.join('\n');
    assert.strictEqual(r.lines.length, next.length, shown);
    assert.strictEqual(r.stale, 0, shown);
    assert.strictEqual(new Set(r.lines.join('\n').match(/<a id="[^"]*"/g) || []).size, (r.lines.join('\n').match(/<a id="/g) || []).length, 'ids are unique' + shown);
    const stack = new UndoStack();
    assert.ok(stack && r.edits.every((e) => next[e.line] === e.before && r.lines[e.line] === e.after), shown);
    assert.deepStrictEqual(N.settle(r.lines, r.lines.slice(), {}).edits, [], shown);
  }
});

// ── when in doubt, nothing (review of 2026-12-31) ──
const quiet = (doc, why) => {
  assert.deepStrictEqual([N.look(L(doc)).stale, N.faults(L(doc))], [0, []], (why || '') + '\n' + doc);
  for (const put of ['## 新\n\n' + doc, doc + '\n\n## 新', doc.replace(/\n\n/, '\n\n## 新\n\n')]) assert.strictEqual(step(doc, put), put, (why || '') + '\n' + put);
};

check('F1 a new title that begins with an amount or a year keeps it, behind its number', () => {
  const into = (doc, title, want) => assert.strictEqual(step(doc, doc + '\n\n' + title), doc + '\n\n' + want);
  into('## 1. A\n\n## 2. B', '## 10 Gb Ethernet', '## 3. 10 Gb Ethernet');
  into('## 1. A\n\n## 2. B', '## 2024 年計畫', '## 3. 2024 年計畫');
  into('## 1. A\n\n## 2. B', '## 3 Gb Ethernet', '## 3. 3 Gb Ethernet');
  into('## 1. A\n\n### 1.1 x', '### 3.3 V rail', '### 1.2 3.3 V rail');
  into('## 1 甲\n\n## 2 乙', '## 10 Gb Ethernet', '## 3 10 Gb Ethernet');
  into('## 1 甲\n\n## 2 乙', '## 3 C', '## 3 C');
  into('## 1. A\n\n## 2. B', '## 9. C', '## 3. C');
  // One put in where the heading first was empty, as the edit page does it.
  assert.strictEqual(step('## 1. A\n\n##\n\n## 2. B', '## 1. A\n\n## 10 Gb Ethernet\n\n## 2. B'), '## 1. A\n\n## 2. 10 Gb Ethernet\n\n## 3. B');
  // One that is there goes on being a title.
  const a = '## 1 甲\n\n## 2 乙\n\n## 10 Gb Ethernet';
  assert.strictEqual(N.look(L(a)).stale, 0);
  assert.strictEqual(step(a, a.replace('## 2 乙', '## 2 新\n\n## 2 乙')), a.replace('## 2 乙', '## 2 新\n\n## 2 乙'), 'one of them is an amount: none of them is touched');
  const b = '## 1. A\n\n## 2. B\n\n## 3 Gb Ethernet';
  assert.strictEqual(step(b, '## 0 dB\n\n' + b), '## 1. 0 dB\n\n## 2. A\n\n## 3. B\n\n## 3 Gb Ethernet');
});

check('F2 a document without numbers is not taken for one with them', () => {
  for (const doc of ['# T\n\n## 10 Gb Ethernet\n\ntext', '# T\n\n## 2024 年報\n\ntext', '# 5 GHz 設計\n\ntext', '# T\n\n## 2024.01\n\n## 2024.02 b', '## 2024.01 a\n\n## 2024.02 b',
    '# T\n\n## 1999. a\n\n## 2000. b', '# T\n\n## 5. 甲\n\ntext', '# T\n\n## 10 a\n\n## 11 b', '## 3. c\n\n## 2. b\n\n## 1. a', '### 3.3 V\n\n### 5.0 V', '# T\n\n## 1 個問題\n\n## 其他']) quiet(doc);
  // A part of a book: two in a row with a mark, or 5.1 under 5.
  assert.ok(step('## 5. 甲\n\n## 6. 乙', '## 5. 甲\n\n## 新\n\n## 6. 乙').endsWith('## 6. 新\n\n## 7. 乙'));
  assert.ok(step('## 第 5 章 甲\n\n## 第 6 章 乙', '## 新\n\n## 第 5 章 甲\n\n## 第 6 章 乙').startsWith('## 第 5 章 新\n\n## 第 6 章 甲\n\n'));
  assert.ok(step('# 5 甲\n\n## 5.1 a\n\n## 5.2 b', '# 5 甲\n\n## 5.1 a\n\n## 新\n\n## 5.2 b').endsWith('## 5.2 新\n\n## 5.3 b'));
});

check('F3 in a reference only the number of the target\'s own kind, and only when it is the only one', () => {
  const doc = '## 1. A\n\n## <a id="b"></a>2. 版本\n\n![](a.png)\n\n<a id="f"></a>圖 1：甲\n\n<a id="t"></a>表 1：乙\n\n| a |\n|---|\n| 1 |\n\n';
  const after = (line) => {
    const put = '## 新\n\n![](n.png)\n\n圖 1：新\n\n表 1：新\n\n| a |\n|---|\n| 1 |\n\n';
    const out = step(doc + line, put + doc + line).split('\n').pop();
    assert.deepStrictEqual(N.faults(step(doc + line, put + doc + line).split('\n')), [], out);
    return out;
  };
  for (const [from, to] of [['[第 1 節圖 1](#f)', '[第 1 節圖 2](#f)'], ['[第 2 節](#b)', '[第 3 節](#b)'], ['[2](#b)', '[3](#b)'], ['[2. 版本](#b)', '[3. 版本](#b)'], ['[見圖 1 與表 1](#t)', '[見圖 1 與表 2](#t)'], ['[§2](#b)', '[§3](#b)']]) {
    assert.strictEqual(after(from), to);
  }
  for (const same of ['[Figures 1 and 2](#f)', '[圖 1-3](#f)', '[圖 1、2](#f)', '[圖 1 至 3](#f)', '[圖 1、圖 2](#f)', '[表 3](#b)', '[表 1](#f)', '[Section 2 of RFC 793](#b)', '[Section 2 of the standard](#b)', '[RFC 793 第 2 節](#b)',
    '[2024](#b)', '[7](#b)', '[圖 1a](#f)', '[第 2 點](#b)', '[2 個版本](#b)', '[第 2.1 節](#b)']) assert.strictEqual(after(same), same);
  assert.strictEqual(after('[2024](#2-版本)'), '[2024](#3-版本)', 'the name of the heading it leads to, not the year');
  // A lone number is moved, never told.
  assert.deepStrictEqual(N.faults(L(doc + '[圖 7](#f) [7](#f) [第 3 節](#b)')).map((x) => x.ref), ['圖 7', '第 3 節']);
});

check('F4 a heading of another level takes that level\'s number, and its references follow', () => {
  const doc = '## 1. A\n\n### 1.1 x\n\n## <a id="b"></a>2. B\n\n### 2.1 y\n\n## 3. C\n\n見 [第 2 節](#b)、[第 2.1 節](#2-1-y)、[C](#3-c)';
  const down = settle(L(doc), L(doc.replace('## <a', '### <a')));
  assert.strictEqual(down.lines.join('\n'), '## 1. A\n\n### 1.1 x\n\n### <a id="b"></a>1.2 B\n\n### 1.3 y\n\n## 2. C\n\n見 [第 1.2 節](#b)、[第 1.3 節](#1-3-y)、[C](#2-c)');
  assert.deepStrictEqual([down.stale, down.changed], [0, 5]);
  const up = step(down.lines.join('\n'), down.lines.join('\n').replace('### <a', '## <a'));
  assert.strictEqual(up, doc);
  assert.strictEqual(step('## 1. A\n\n## 2. B\n\n## 3. C', '## 1. A\n\n### 2. B\n\n## 3. C'), '## 1. A\n\n### 1.1 B\n\n## 2. C', 'the first of its level');
  const plain = '## 1. A\n\n### x\n\n## 2. B\n\n## 3. C';
  assert.strictEqual(step(plain, plain.replace('## 2. B', '### 2. B')), '## 1. A\n\n### x\n\n### 2. B\n\n## 2. C', 'a level without numbers');
});

check('F5 an anchor on a line of its own, above the target or its caption, and <a name>', () => {
  for (const [a, cap] of [['<a id="f"></a>\n\n![](a.png)', '圖 1：甲'], ['![](a.png)', '<a id="f"></a>\n圖 1：甲'], ['![](a.png)', '<a name="f"></a>圖 1：甲'], ['<a name="f"></a>\n\n![](a.png)', '圖 1：甲']]) {
    const doc = '見 [圖 1](#f)。\n\n' + a + '\n\n' + cap;
    assert.strictEqual(step(doc, doc.replace(a, '![](n.png)\n\n圖 1：新\n\n' + a)), ('見 [圖 2](#f)。\n\n![](n.png)\n\n圖 1：新\n\n' + a + '\n\n' + cap).replace('圖 1：甲', '圖 2：甲'));
    assert.strictEqual(N.look(L(doc.replace('[圖 1]', '[圖 4]'))).stale, 1, 'told when wrong');
    assert.deepStrictEqual(N.targets(L(doc)).map((t) => t.id), ['f'], 'the author\'s own is used');
  }
  for (const between of ['\n\n', '\n']) {
    const doc = '見 [第 1 節](#s)、[表 1](#t)。\n\n<a id="s"></a>' + between + '## 1. A\n\n<a id="t"></a>' + between.repeat(1) + '表 1：甲\n\n| a |\n|---|\n| 1 |';
    const out = step(doc, doc.replace('<a id="s">', '## 新\n\n表 1：新\n\n| a |\n|---|\n| 1 |\n\n<a id="s">'));
    assert.ok(out.startsWith('見 [第 2 節](#s)、[表 2](#t)。') && out.includes('## 2. A') && out.includes('表 2：甲'), out);
  }
});

check('F6 captions on the other side: figures above, tables below, that kind is left alone', () => {
  const figs = '見 [圖 5](#f)\n\n圖 1：甲\n\n![](a.png)\n\n<a id="f"></a>圖 2：乙\n\n![](b.png)\n\n圖 3：丙\n\n![](c.png)';
  const tabs = '| a |\n|---|\n| 1 |\n\n表 1：甲\n\n| b |\n|---|\n| 1 |\n\n表 2：乙';
  for (const doc of [figs, tabs, figs + '\n\n' + tabs, '圖 1：甲\n\n![](a.png)']) {
    assert.deepStrictEqual([N.look(L(doc)).stale, N.faults(L(doc)), N.updateAll(L(doc)).edits], [0, [], []], doc);
    for (const put of ['圖 1：新\n\n![](n.png)\n\n' + doc, '| n |\n|---|\n| 1 |\n\n表 1：新\n\n' + doc]) assert.strictEqual(step(doc, put), put);
  }
  assert.deepStrictEqual(N.targets(L(figs)).map((t) => t.label), ['圖 1', '圖 2', '圖 3']);
  // The other kind goes on, and a caption left behind does not turn a document round.
  const both = '![](a.png)\n\n圖 1：甲\n\n' + tabs;
  assert.ok(step(both, '![](n.png)\n\n圖 1：新\n\n' + both).includes('圖 2：甲'));
  assert.ok(step('圖 1：舊\n\n![](b.png)\n\n圖 1：乙\n\n![](c.png)\n\n圖 2：丙', '圖 1：舊\n\n![](n.png)\n\n圖 1：新\n\n![](b.png)\n\n圖 1：乙\n\n![](c.png)\n\n圖 2：丙').endsWith('圖 2：乙\n\n![](c.png)\n\n圖 3：丙'));
});

check('F6 captions of drawings md2doc does not know as figures are counted by the document', () => {
  const doc = '圖 1：甲\n\n```\n+--+\n```\n\n![](b.png)\n\n圖 2：乙';
  assert.deepStrictEqual([N.look(L(doc)).stale, N.faults(L(doc))], [0, []]);
  assert.deepStrictEqual(N.faults(L('![](a.png)\n\n圖 1：甲\n\n![](b.png)\n\n圖 3：乙')).length, 1);
});

check('F7 every level begins at 0 or at 1, each row as it is written', () => {
  const doc = '## 1. A\n\n### 1.0 a\n\n### 1.1 b\n\n#### 1.1.0 x\n\n#### 1.1.1 y\n\n## 2. B\n\n### 2.1 c\n\n### 2.2 d';
  assert.deepStrictEqual(N.faults(L(doc)), []);
  assert.strictEqual(step(doc, doc.replace('### 1.1 b', '### 新\n\n### 1.1 b').replace('### 2.2 d', '### 新\n\n### 2.2 d')).replace(/#+ /g, '').replace(/\n\n/g, '|'),
    '1. A|1.0 a|1.1 新|1.2 b|1.2.0 x|1.2.1 y|2. B|2.1 c|2.2 新|2.3 d');
  assert.strictEqual(step(doc, '## 新\n\n' + doc).split('\n\n')[2], '### 2.0 a');
  assert.strictEqual(N.faults(L(doc.replace('1.1.1', '1.1.2'))).length, 1, 'a real gap is told');
  const cont = '表 1-1：甲\n\n| a |\n|---|\n| 1 |\n\n表 1-1：甲（續）\n\n| a |\n|---|\n| 1 |\n\nTable 1-2: b\n\n| a |\n|---|\n| 1 |\n\nTable 1-2: b (Cont\'d)\n\n| a |\n|---|\n| 1 |\n\n表 1-3：丙\n\n| a |\n|---|\n| 1 |';
  assert.deepStrictEqual(N.faults(L('## 1. A\n\n' + cont)), []);
  assert.deepStrictEqual(step('## 1. A\n\n' + cont, '## 1. A\n\n表 1-1：新\n\n| a |\n|---|\n| 1 |\n\n' + cont).match(/(?:表|Table) 1-\d/g), ['表 1-1', '表 1-2', '表 1-2', 'Table 1-3', 'Table 1-3', '表 1-4']);
  assert.strictEqual(N.faults(L(cont.replace('（續）', '乙'))).length, 1, 'the same number twice is told');
});

check('F8 what a page gives an id: headings in quotes and lists, footnotes', () => {
  const doc = '> ## 引用裡\n\n- ### 清單裡\n\n## 重複\n\n> ## 重複\n\n字[^n]。\n\n[^n]: 註。\n\n';
  const dead = (id) => N.look(L(doc + '[x](#' + id + ')')).dead.length;
  assert.deepStrictEqual(['引用裡', '清單裡', '重複', '重複-2', 'fn-1', 'fnref-1', 'fnref-2', '重複-3'].map(dead), [0, 0, 0, 0, 0, 0, 1, 1]);
});

check('F9 sections whose chapter is gone keep their numbers, and it is told', () => {
  const doc = '## 1. A\n\n### 1.1 x\n\n### 1.2 y\n\n## 2. B\n\n### 2.1 z';
  const r = settle(L(doc), L(doc.replace('## 1. A\n\n', '')));
  assert.deepStrictEqual([r.lines.join('\n'), r.kept], ['### 1.1 x\n\n### 1.2 y\n\n## 1. B\n\n### 1.1 z', 2]);
  assert.strictEqual(step(r.lines.join('\n'), '## 新\n\n' + r.lines.join('\n')), '## 1. 新\n\n### 1.1 x\n\n### 1.2 y\n\n## 2. B\n\n### 2.1 z');
});

check('F10 01, 02 keep their width', () => {
  let doc = '';
  for (let i = 1; i <= 9; i++) doc += `## 0${i}. 章\n\n![](a.png)\n\n<a id="f${i}"></a>圖 0${i}：x\n\n[圖 0${i}](#f${i}) [圖 ${i}](#f${i})\n\n`;
  assert.strictEqual(N.look(L(doc)).stale, 0);
  const more = step(doc, '## 新\n\n![](n.png)\n\n圖 01：新\n\n' + doc);
  assert.ok(more.startsWith('## 01. 新') && more.includes('## 02. 章') && more.includes('圖 02：x\n\n[圖 02](#f1) [圖 2](#f1)') && more.includes('## 10. 章') && more.includes('圖 10：x\n\n[圖 10](#f9) [圖 10](#f9)'), more);
  assert.ok(step(more, more.replace('## 01. 新\n\n![](n.png)\n\n圖 01：新\n\n', '')).includes('## 09. 章\n\n![](a.png)\n\n<a id="f9"></a>圖 09：x'));
});

check('F11 a backslash at the end of code escapes nothing', () => {
  const doc = '在 `C:\\` 見 [圖 1](#f)，\\`[圖 1](#f)\\` 與 ``a`b\\`` [圖 1](#f)。\n\n![](a.png)\n\n<a id="f"></a>圖 1：甲';
  assert.strictEqual(step(doc, doc.replace('![](a.png)', '![](n.png)\n\n圖 1：新\n\n![](a.png)')).split('[圖 2](#f)').length, 4);
});

check('F12 a link with its address below: [text][name]', () => {
  const doc = '見 [圖 1][f]、[圖 1][F]、[第 1 節][s]、[圖 1][no]、`[圖 1][f]`。\n\n[f]: #fig-a\n[s]: #1-a "A"\n[圖 1]: #fig-a\n\n## 1. A\n\n![](a.png)\n\n<a id="fig-a"></a>圖 1：甲\n\n[圖 1]';
  assert.strictEqual(step(doc, doc.replace('## 1. A', '## 新\n\n![](n.png)\n\n圖 1：新\n\n## 1. A')),
    doc.replace('## 1. A', '## 1. 新\n\n![](n.png)\n\n圖 1：新\n\n## 2. A').replace('[圖 1][f]、[圖 1][F]、[第 1 節][s]', '[圖 2][f]、[圖 2][F]、[第 2 節][s]').replace('#1-a', '#2-a').replace('</a>圖 1', '</a>圖 2'));
  assert.deepStrictEqual(N.faults(L(doc.replace('[圖 1][f]', '[圖 3][f]'))).map((x) => [x.ref, x.line]), [['圖 3', 0]]);
  assert.deepStrictEqual(N.look(L('[a][x]\n\n[x]: #gone')).dead.map((r) => r.id), ['gone']);
});

check('any step on a right document of any kind ends in the document written anew, and undo and redo give back every byte', () => {
  let seed = 11;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  // from: what a row begins with; top: the first chapter; wide: 01; above: captions over the figures; plain: headings without numbers.
  const KINDS = [
    { name: 'from 1', from: 1, top: 1 }, { name: 'from 0', from: 0, top: 0 }, { name: '01', from: 1, top: 1, wide: 1 }, { name: 'per chapter', from: 1, top: 1, chapters: 1 },
    { name: 'captions above', from: 1, top: 1, above: 1 }, { name: 'chapters 5 to 9', from: 1, top: 5, chapters: 1 }, { name: 'plain headings', from: 1, top: 1, plain: 1 },
    { name: 'no mark', from: 1, top: 1, bare: 1 }, { name: 'anchors on their own line', from: 1, top: 1, apart: 1 }, { name: '[text][name]', from: 1, top: 1, defs: 1 },
  ];
  const SAID = ['', '10 Gb ', '2024 年 ', '3.3 V ', '5 ', '圖 9 '];
  let steps = 0;
  for (let run = 0; run < 900; run++) {
    const k = KINDS[run % KINDS.length];
    const word = () => SAID[rnd(SAID.length)] + 'n' + rnd(1e9);
    // A title with nothing but a space behind its number may not begin with one that fits there.
    const title = () => (k.bare ? 'n' + rnd(1e9) : word());
    const units = [{ t: 'h', d: 2, name: title() }, { t: 'h', d: 3, name: title() }, { t: 'f', name: word(), id: 'fig-a' }, { t: 't', name: word(), id: 'tbl-a' }, { t: 'h', d: 2, name: title() }, { t: 'h', d: 3, name: title() }];
    for (let i = 0; i < 12; i++) {
      const g = 'g' + rnd(1e9);
      units.splice(2 + rnd(units.length - 1), 0, [{ t: 'h', d: 2 + rnd(2), name: title(), id: 'sec-' + g }, { t: 'f', name: word(), id: 'fig-' + g }, { t: 't', name: word(), id: 'tbl-' + g }, { t: 'p', name: word() }][rnd(4)]);
    }
    const pad = (n) => (k.wide ? String(n).padStart(2, '0') : String(n));
    // The document of `list`; `numbers`: unit → the number it had, for what the step may not change.
    const write = (list, numbers) => {
      let c = k.top - 1; let s = 0; let f = 0; let t = 0;
      const n = new Map();
      for (const u of list) {
        if (u.t === 'h' && u.d === 2) { c++; s = k.from - 1; if (k.chapters) f = t = 0; n.set(u, pad(c)); }
        if (u.t === 'h' && u.d === 3) n.set(u, pad(c) + '.' + ++s);
        if (u.t === 'f') { f++; n.set(u, k.above && numbers.has(u.of || u) ? numbers.get(u.of || u) : (k.chapters ? c + '-' : '') + pad(f)); }
        if (u.t === 't') n.set(u, (k.chapters ? c + '-' : '') + pad(++t));
      }
      const blocks = list.map((u) => {
        const a = u.id && !u.of ? '<a id="' + u.id + '"></a>' + (k.apart ? '\n\n' : '') : '';
        if (u.t === 'h') return (k.apart ? a : '') + '#'.repeat(u.d) + ' ' + (k.apart ? '' : a) + (k.plain ? '' : n.get(u) + (u.d === 2 && !k.bare ? '. ' : ' ')) + u.name;
        if (u.t === 'f' && k.above) return a.trim() + '圖 ' + n.get(u) + '：' + u.name + '\n\n![](a.png)';
        if (u.t === 'f') return (k.apart ? a : '') + '![](a.png)\n\n' + (k.apart ? '' : a) + '圖 ' + n.get(u) + '：' + u.name;
        if (u.t === 't') return a + '表 ' + n.get(u) + '：' + u.name + '\n\n| a |\n|---|\n| 1 |';
        return u.name + ' 圖 1、第 2 節';
      });
      const refs = units.filter((u) => u.id && !(k.plain && u.t === 'h')).map((u) => {
        const num = list.includes(u) ? n.get(u) : numbers.get(u);
        const text = (u.t === 'f' ? '圖 ' : u.t === 't' ? '表 ' : '第 ') + num + (u.t === 'h' ? ' 節' : '');
        return '[' + text + (k.defs ? '][' + u.id + ']' : '](#' + u.id + ')');
      });
      return { n, md: ['# 文件', ...blocks].join('\n\n') + '\n\n### \n\n' + refs.join(' ') + (k.defs ? '\n\n' + units.filter((u) => u.id).map((u) => '[' + u.id + ']: #' + u.id).join('\n') : '') };
    };
    const first = write(units, new Map());
    const doc = first.md.split('\n');
    const shown = (...more) => '\n' + k.name + ', run ' + run + more.map((x) => '\n---\n' + x).join('');
    assert.deepStrictEqual([N.look(doc).stale, N.look(doc).dead.length, N.faults(doc)], [0, 0, []], shown(first.md));
    // One unit moved, taken out, put in new, or copied. Units above the second heading stay.
    const list = units.slice();
    const at = 2 + rnd(list.length - 2);
    const how = rnd(4);
    if (how === 0) list.splice(2 + rnd(list.length - 2), 0, list.splice(at, 1)[0]);
    if (how === 1) list.splice(at, 1);
    if (how === 2) list.splice(at, 0, Object.assign({}, units[at], { id: '', name: title(), isNew: true }));
    if (how === 3) list.splice(at + 1, 0, Object.assign({}, units[at], { of: units[at] }));
    if (k.above && how === 2 && units[at].t === 'f') first.n.set(list[at], '1');
    // What the write leaves behind: every unit as it stood, a new one with no number or with its neighbour's.
    const bare = (u) => (u.t === 'h' ? '#'.repeat(u.d) + ' ' + u.name : null);
    const parts = first.md.split('\n\n### \n\n');
    const texts = new Map();
    let from = parts[0].indexOf('\n\n') + 2;
    units.forEach((u) => {
      const own = write([u], new Map()).md.split('\n\n### \n\n')[0].slice('# 文件\n\n'.length).split('\n').length;
      const text = parts[0].slice(from).split('\n').slice(0, own).join('\n');
      texts.set(u, text);
      from += text.length + 2;
    });
    const raw = list.map((u) => {
      if (u.isNew) return bare(u) || (u.t === 'p' ? u.name + ' 圖 1、第 2 節' : texts.get(units[at]).replace(/<a id="[^"]*"><\/a>\n*/, '').replace(/：.*/, '：' + u.name).replace(/圖 [\d-]+/, k.above ? '圖 1' : '$&'));
      return texts.get(u.of || u);
    });
    const next = ['# 文件', ...raw].join('\n\n') + '\n\n### \n\n' + parts[1];
    const b = next.split('\n');
    const op = opOf(doc, b);
    const r = N.settle(doc, b, { op });
    let want = write(list, first.n).md;
    if (k.apart && how === 3 && units[at].id) want = null; // an anchor alone on its line gets a name of its own, checked above
    // No heading but new ones can be the first or the last of a kind here, so there is always one to go by.
    if (want !== null) assert.strictEqual(r.lines.join('\n'), want, shown(first.md, 'after\n' + next));
    assert.strictEqual(N.look(r.lines).stale, 0, shown(first.md, next));
    const full = Object.assign({}, op, { also: r.edits.map((e) => ({ line: e.line, before: e.before, after: e.after })) });
    const stack = new UndoStack();
    stack.push(full);
    assert.strictEqual(stack.undo(r.lines).lines.join('\n'), first.md, shown());
    assert.strictEqual(stack.redo(doc).lines.join('\n'), r.lines.join('\n'), shown());
    assert.deepStrictEqual(N.settle(r.lines, r.lines.slice(), {}).edits, []);
    steps++;
  }
  console.log('     ' + steps + ' steps on ' + KINDS.length + ' kinds of document');
});

// ── the second review (N1 to N7) ──
// Steps of one sitting: each knows what the ones before it took out or left behind, as the page does.
const sitting = (doc) => {
  const at = { doc, gone: [], left: [], stale: 0 };
  at.to = (next) => {
    const r = settle(L(at.doc), L(next), { gone: at.gone, left: at.left });
    Object.assign(at, { doc: r.lines.join('\n'), gone: r.gone.concat(at.gone), left: r.left, stale: r.stale });
    return at.doc;
  };
  return at;
};
const J = (...parts) => parts.join('\n\n');

check('N1 a heading cut and pasted elsewhere, or brought from another chapter, has one number', () => {
  const s = sitting(J('## 1. 甲', '### 1.1 aa', '### 1.2 bb', '## 2. 乙', '### 2.1 cc'));
  s.to(s.doc.replace('### 1.1 aa\n\n', ''));
  assert.strictEqual(s.to(s.doc + '\n\n### 1.1 aa'), J('## 1. 甲', '### 1.1 bb', '## 2. 乙', '### 2.1 cc', '### 2.2 aa'));
  const d = J('## 1. 甲', '### 1.1 a', '## 2. 乙', '### 2.1 x', '### 2.2 y');
  assert.strictEqual(step(d, d + '\n\n## 7. 時脈\n\n### 7.1 來源\n\n### 7.2 頻率'), d + '\n\n## 3. 時脈\n\n### 3.1 來源\n\n### 3.2 頻率');
  assert.strictEqual(step(d, d + '\n\n### 7.1 來源\n\n### 7.2 頻率'), d + '\n\n### 2.3 來源\n\n### 2.4 頻率');
  assert.strictEqual(step(d, d + '\n\n### 2.1.2 深'), d + '\n\n### 2.3 深', 'one from a deeper level');
  assert.strictEqual(step(d, d + '\n\n### 2.5 g'), d + '\n\n### 2.3 g');
  for (const amount of ['802.11 無線', '2.5 倍加速', '2.0 版', '2.0 版本', '1.2.3 版修正', '10.0.0.1 位址', '0.5 秒', '3.3 V 電源', '2.5 mV 雜訊', '1.8 A', '2.4 GHz 模式', '1.5 MHz', '1.5 kHz', '1.5 Hz', '2.5 Gbps', '2.5 Gb Ethernet', '1.5 b/s', '1.5 ns', '1.5 us', '1.5 ms 逾時', '0.5 mm', '1.5 W']) {
    assert.strictEqual(step(d, d + '\n\n### ' + amount), d + '\n\n### 2.3 ' + amount);
  }
});

check('N1 a section about versions or a layout is one', () => {
  const d = J('## 1. 甲', '### 1.1 a', '## 2. 乙', '### 2.1 x');
  for (const title of ['版本紀錄', '版面配置', '度量', '秒級回應']) assert.strictEqual(step(d, d + '\n\n### 2.7 ' + title), d + '\n\n### 2.2 ' + title);
  const e = J('## 1 版本說明', '## 2 控制');
  assert.strictEqual(step(e, e.replace('## 2', '## 新\n\n## 2')), J('## 1 版本說明', '## 2 新', '## 3 控制'));
});

check('P2 a typed N.M is a number where it belongs, else words of the title', () => {
  const d = J('## 1. PHY', '### 1.1 概述');
  const into = (title) => step(d, d + '\n\n### ' + title).slice(d.length + 2);
  for (const title of ['2.5 GBASE-T 模式', '2.5 BASE-X', '10.3 BASE-R', '2.5 G 模式', '2.5 Gigabit', '5.0 Gen', '0.3 UI 抖動', '1.5 LSB', '1.5 cycles', '2.5 percent', '1.5 次', '1.5 吋', '5.1 聲道', '2.5 未知單位', '7.1 來源', '7.1.2 深']) {
    assert.strictEqual(into(title), '### 1.2 ' + title);
  }
  // The number due (also in front of what may be a unit), one of this chapter, one with its like in the same paste.
  assert.deepStrictEqual(['1.2 來源', '1.2 倍頻器', '1.2 UI 設計', '1.7 來源'].map(into), ['### 1.2 來源', '### 1.2 倍頻器', '### 1.2 UI 設計', '### 1.2 來源']);
  assert.strictEqual(into('7.1 來源\n\n### 7.2 頻率'), '### 1.2 來源\n\n### 1.3 頻率');
  const s = sitting(J('## 1. 甲', '### 1.1 a', '### 1.2 b', '## 2. 乙', '### 2.1 c'));
  s.to(s.doc.replace('### 1.2 b\n\n', ''));
  assert.ok(s.to(s.doc + '\n\n### 1.2 b').endsWith('### 2.1 c\n\n### 2.2 b'), 'taken out before');
});

check('P3 numbers that hang on a chapter and are not counted: told of when the chapter moves', () => {
  const put = (doc) => { const s = sitting(doc); s.to(doc.replace('## 2.', '## 新\n\n## 2.')); return s; };
  const upd = (s) => N.applyEdits(L(s.doc), N.updateAll(L(s.doc), s.left).edits).join('\n');
  for (const [kids, stale, after] of [
    [['### 2.4b 限制'], 1, ['### 3.4b 限制']], [['### 2.6.1 甲', '### 2.6.2 乙'], 2, ['### 3.6.1 甲', '### 3.6.2 乙']],
    [['### 2.3 限制', '### 雜'], 1, ['### 3.3 限制', '### 雜']], [['### 2.5 V 電源', '### 雜'], 0, null],
  ]) {
    const s = put(J('## 1. a', '## 2. b', ...kids, '## 3. c'));
    assert.deepStrictEqual([s.doc, s.stale], [J('## 1. a', '## 2. 新', '## 3. b', ...kids, '## 4. c'), stale]);
    if (after) assert.strictEqual(upd(s), J('## 1. a', '## 2. 新', '## 3. b', ...after, '## 4. c'));
  }
  // It is still told of after another move, and no more once it is right or the chapter is back.
  const s = put(J('## 1. a', '## 2. b', '### 2.4b 限制', '## 3. c'));
  assert.strictEqual(N.look(L(J('## 1. a', '## 2. b', '### 2.4b 限制', '## 3. c')), s.left).stale, 0, 'undone');
  s.to('## 再\n\n' + s.doc);
  assert.deepStrictEqual([s.stale, upd(s).includes('### 4.4b 限制')], [1, true]);
  s.to(s.doc.replace('### 2.4b', '### 4.4b'));
  assert.strictEqual(s.stale, 0);
});

check('P3 the only section of a chapter goes along, with its references', () => {
  const doc = J('## 1. a', '## 2. b', '### <a id="s"></a>2.3 限制', '見 [第 2.3 節](#s)、[這裡](#2-3-限制)');
  const r = settle(L(doc), L(doc.replace('## 2.', '## 新\n\n## 2.')));
  assert.deepStrictEqual([r.lines.join('\n'), r.stale], [J('## 1. a', '## 2. 新', '## 3. b', '### <a id="s"></a>3.3 限制', '見 [第 3.3 節](#s)、[這裡](#3-3-限制)'), 0]);
});

check('N1 a single number with only a space behind it: with its own N.x, or just cut out of this document', () => {
  const d = J('## 1 概述', '### 1.1 a', '## 2 控制', '### 2.1 b', '## 3 測試');
  assert.strictEqual(step(d, d + '\n\n## 7 時脈\n\n### 7.1 來源'), d + '\n\n## 4 時脈\n\n### 4.1 來源');
  assert.strictEqual(step(d, d + '\n\n## 7 時脈'), d + '\n\n## 4 7 時脈');
  assert.strictEqual(step(d, d + '\n\n## 4 時脈'), d + '\n\n## 4 時脈', 'the very number that belongs there');
  const s = sitting(d);
  s.to(s.doc.replace('## 2 控制\n\n', ''));
  assert.strictEqual(s.to(s.doc + '\n\n## 2 控制'), J('## 1 概述', '### 1.1 a', '### 1.2 b', '## 2 測試', '## 3 控制'));
  const other = sitting(d);
  other.to(other.doc.replace('## 2 控制\n\n', ''));
  assert.ok(other.to(other.doc + '\n\n## 2 控制器').endsWith('\n\n## 3 2 控制器'), 'not the same words');
});

check('N2 amounts and versions as titles are no numbers', () => {
  for (const [a, b, c] of [['1 lane 模式', '2 lane 模式', '4 lane 模式'], ['1 lane 模式', '2 lane 模式', '3 lane 模式'], ['1 lane', '2 lanes', '3 lanes'], ['1.0 初版', '1.1 修正', '1.2 新增'],
    ['0 dBm', '1 dBm', '2 dBm'], ['1 V 電源', '2 甲', '3 乙'], ['1 甲', '2 乙', '4 丙']]) {
    const doc = J('# T', '## ' + a, '## ' + b, '## ' + c);
    quiet(doc);
    for (const gone of [a, b, c]) assert.strictEqual(step(doc, doc.replace('\n\n## ' + gone, '')), doc.replace('\n\n## ' + gone, ''));
  }
  // The same with a mark, or with the numbers of a chapter above them, are numbers.
  assert.strictEqual(step(J('## 1. 1 lane', '## 2. 2 lanes', '## 3. 4 lanes'), J('## 2. 2 lanes', '## 3. 4 lanes')), J('## 1. 2 lanes', '## 2. 4 lanes'));
  assert.strictEqual(step(J('# 1 甲', '## 1.0 初', '## 1.1 次'), J('# 1 甲', '## 1.1 次')), J('# 1 甲', '## 1.0 次'));
});

check('N3 other numbers in a reference do not keep its own from following', () => {
  const doc = '## 1. 甲\n\n## <a id="b"></a>2. 乙\n\n![](a.png)\n\n<a id="f"></a>圖 1：波形\n\n![](c.png)\n\n圖 2：丙\n\n';
  const after = (line) => step(doc + line, '## 新\n\n![](n.png)\n\n圖 1：新\n\n' + doc + line).split('\n').pop();
  for (const [from, to] of [['圖 1 的 AXI4 時序', '圖 2 的 AXI4 時序'], ['圖 1 I2C', '圖 2 I2C'], ['圖 1：rx0 波形', '圖 2：rx0 波形'], ['圖 1（第 3 頁）', '圖 2（第 3 頁）'], ['見 AXI4 的圖 1', '見 AXI4 的圖 2']]) {
    assert.strictEqual(after('[' + from + '](#f)'), '[' + to + '](#f)');
  }
  assert.strictEqual(after('[chapter 2, 10 Gb](#b)'), '[chapter 3, 10 Gb](#b)');
  for (const same of ['[圖 1a](#f)', '[圖 1 至 3](#f)', '[圖 1-3](#f)', '[圖 1、2](#f)', '[圖 1 與圖 2](#f)', '[圖 2 的 AXI4](#f)', '[RFC 793 Section 2](#b)', '[RFC 793, Section 2](#b)', '[Section 2 of RFC 793](#b)', '[Section 2 of the 2019 edition](#b)']) assert.strictEqual(after(same), same);
});

check('N4 whether a level is numbered is asked chapter by chapter', () => {
  const plain = ['### 一', '### 二', '### 三', '### 四', '### 五', '### 六'];
  const d = J('## 1. 安裝', '## 2. 設定', '## 3. 工具', ...plain, '## 4. 檢查', '### 4.1 a', '### 4.2 b', '### 4.3 c', '### 4.4 d', '## 5. 完');
  assert.deepStrictEqual(N.faults(L(d)), []);
  assert.strictEqual(step(d, d.replace('## 2.', '## 新\n\n## 2.')), J('## 1. 安裝', '## 2. 新', '## 3. 設定', '## 4. 工具', ...plain, '## 5. 檢查', '### 5.1 a', '### 5.2 b', '### 5.3 c', '### 5.4 d', '## 6. 完'));
  assert.strictEqual(step(d, d.replace('### 4.2', '### 新\n\n### 4.2').replace('### 二', '### 新二\n\n### 二')),
    d.replace('### 4.4', '### 4.5').replace('### 4.3', '### 4.4').replace('### 4.2', '### 4.2 新\n\n### 4.3').replace('### 二', '### 新二\n\n### 二'));
});

check('N6 behind a numbered heading a new one is numbered, behind one without it is not', () => {
  for (const end of ['參考資料', '附錄 A']) {
    const d = J('## 1. 甲', '## 2. 乙', '## ' + end);
    assert.strictEqual(step(d, d.replace('## 2.', '## 新\n\n## 2.')), J('## 1. 甲', '## 2. 新', '## 3. 乙', '## ' + end));
    assert.strictEqual(step(d, d.replace('## ' + end, '## 新\n\n## ' + end)), J('## 1. 甲', '## 2. 乙', '## 3. 新', '## ' + end));
    assert.strictEqual(step(d, d + '\n\n## 新'), d + '\n\n## 新');
  }
});

check('N6 a number of another level that a move left behind is told of, and 更新編號 takes it away', () => {
  const s = sitting(J('## 1. 甲', '### x', '## 2. 乙', '### y', '## 3. 丙'));
  assert.strictEqual(s.to(s.doc.replace('## 2.', '### 2.')), J('## 1. 甲', '### x', '### 2. 乙', '### y', '## 2. 丙'));
  assert.strictEqual(s.stale, 1);
  assert.strictEqual(N.look(L(s.doc), s.left).stale, 1, 'still so later');
  assert.strictEqual(N.look(L(s.doc)).stale, 0, 'nobody knows when the file is only opened');
  assert.strictEqual(N.applyEdits(L(s.doc), N.updateAll(L(s.doc), s.left).edits).join('\n'), J('## 1. 甲', '### x', '### 乙', '### y', '## 2. 丙'));
  s.to(s.doc.replace('### 2. 乙', '### 乙'));
  assert.strictEqual(s.stale, 0, 'gone once it is written away');
});

check('N7 a part of a longer text, a section continued and a lone 3.2 are not reported', () => {
  const F = (n) => '![](a' + n + '.png)\n\n圖 ' + n + '：x';
  const T = (n) => '表 ' + n + '：x\n\n| a |\n|---|\n| 1 |';
  for (const doc of [J(F(5), F(6), F(7)), J(F(12)), J(T(3), T(4)), J('## 1. a', '## 2. b', '## 2. b (continued)', '## 3. c'), J('## 1. a', '## 2. b', '## 2. b（續）', '## 3. c'),
    J('# T', '### 3.2 只有這個', '文字'), J('## 1. a', '### 3.2 只有這個', '## 2. b')]) {
    assert.deepStrictEqual([N.faults(L(doc)), N.look(L(doc)).stale], [[], 0], doc);
  }
  assert.deepStrictEqual(N.faults(L(J(F(5), F(7)))).map((x) => [x.num, x.want]), [['7', '6']], 'a gap is still one');
  // The excerpt goes on counting from where it began, and a continued section goes with its first part.
  assert.strictEqual(step(J(F(5), F(6)), J(F(5), '![](n.png)\n\n圖 6：新', F(6))), J(F(5), '![](n.png)\n\n圖 6：新', F(6).replace('圖 6', '圖 7')));
  assert.strictEqual(step(J('## 1. a', '## 2. b', '## 2. b（續）', '## 3. c'), J('## 1. a', '## 新', '## 2. b', '## 2. b（續）', '## 3. c')), J('## 1. a', '## 2. 新', '## 3. b', '## 3. b（續）', '## 4. c'));
});

check('N5 one chapter with only a space behind its number says nothing about the next', () => {
  assert.strictEqual(step('## 1 概述', '## 1 概述\n\n## 新'), '## 1 概述\n\n## 新');
  assert.strictEqual(step('## 1. 概述', '## 1. 概述\n\n## 新'), '## 1. 概述\n\n## 2. 新');
});

check('random steps on chapters numbered and not, with an appendix without a number', () => {
  let seed = 20270101;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  let name = 0;
  // A chapter: { t, own: its headings are numbered, kids }. As it should be written; `raw` one was just typed.
  const write = (doc, mark) => {
    const out = ['# 文件'];
    let n = 0;
    for (const c of doc.chapters) {
      n++;
      out.push(c.raw ? '## ' + c.t : `## ${n}${mark} ${c.t}`);
      c.kids.forEach((k, i) => out.push(k.raw || !c.own ? '### ' + k.t : `### ${n}.${i + 1} ${k.t}`));
      out.push('內文。');
    }
    return J(...out, '## 參考資料', '結尾。');
  };
  let steps = 0;
  for (let k = 0; k < 60; k++) {
    const mark = k % 2 ? '.' : '';
    const kid = () => ({ t: '子' + ++name + '題' });
    const chapter = (own) => ({ t: '章' + ++name + '題', own, kids: Array.from({ length: 2 + rnd(4) }, kid) });
    const doc = { chapters: Array.from({ length: 3 + rnd(3) }, (_, i) => chapter(i % 2 === k % 4 % 2)) };
    const s = sitting(write(doc, mark));
    for (let i = 0; i < 12; i++) {
      const at = rnd(doc.chapters.length);
      const c = doc.chapters[at];
      const how = rnd(4);
      if (how === 0) { // a chapter typed behind this one: the headings above stay, so what is below is the next one's
        const fresh = { t: '章' + ++name + '題', own: false, kids: [], raw: true };
        doc.chapters.splice(at + 1, 0, fresh);
      } else if (how === 1 && doc.chapters.length > 3 && doc.chapters.filter((x) => x.own).length > (c.own ? 1 : 0)) doc.chapters.splice(at, 1);
      else if (how === 2 && c.kids.length) c.kids.splice(1 + rnd(c.kids.length), 0, Object.assign(kid(), { raw: true }));
      else if (c.kids.length > 2) c.kids.splice(rnd(c.kids.length), 1);
      else continue;
      // What the write leaves: every heading that was there as it stood.
      const was = new Map(L(s.doc).filter((l) => /^#/.test(l)).map((l) => [/\S+$/.exec(l)[0], l]));
      const typed = write(doc, mark).split('\n').map((l) => { const t = /^#/.test(l) && /\S+$/.exec(l)[0]; return t && was.has(t) ? was.get(t) : l; }).join('\n');
      for (const x of doc.chapters) { delete x.raw; x.kids.forEach((y) => delete y.raw); }
      s.to(typed);
      assert.strictEqual(s.doc, write(doc, mark), 'after\n' + typed);
      assert.deepStrictEqual([s.stale, N.faults(L(s.doc))], [0, []]);
      steps++;
    }
  }
  assert.ok(steps > 400, steps + ' steps');
});

check('a caption given to a figure or taken from it counts as a figure put in or taken out', () => {
  // This document does not count its picture without a caption.
  const a = ['![](a.png)', '', '圖 1：甲', '', '![](b.png)', '', '![](c.png)', '', '圖 2：丙'];
  const b = a.slice(0, 6).concat(['圖 2：乙', ''], a.slice(6));
  assert.deepStrictEqual(settle(a, b).lines.filter((l) => /圖/.test(l)), ['圖 1：甲', '圖 2：乙', '圖 3：丙']);
  assert.deepStrictEqual(settle(b.slice(0, 9).concat(['圖 3：丙']), a.slice(0, 7).concat(['圖 3：丙'])).stale, 0);
});

check('a figure left in front of the first chapter belongs to none', () => {
  const a = '## 1. 甲\n\n![](a.png)\n\n圖 1-1：甲圖\n\n## 2. 乙\n\n![](b.png)\n\n圖 2-1：乙圖'.split('\n');
  const r = settle(a, a.slice(2));
  assert.deepStrictEqual([r.lines.filter((l) => /圖 |##/.test(l)), r.stale], [['圖 1-1：甲圖', '## 1. 乙', '圖 1-1：乙圖'], 0]);
});

check('a row that begins with 0 stays so when 更新編號 puts other numbers right', () => {
  const a = J('## 1. a', '### 1.1 x', '## 2. 決策', '### 2.0 總表', '### 2.1 甲', '見 [第 2.1 節](#2-1-甲)', '## 3. c', '### 3.1 y', '### 3.1.1 深');
  const s = sitting(a);
  s.to(a.replace('## 2.', '## 新\n\n## 2.'));
  const now = J('## 1. a', '### 1.1 x', '## 2. 新', '## 3. 決策', '### 3.0 總表', '### 3.1 甲', '見 [第 3.1 節](#3-1-甲)', '## 4. c', '### 4.1 y', '### 3.1.1 深');
  assert.deepStrictEqual([s.doc, s.stale], [now, 1]);
  assert.strictEqual(N.applyEdits(L(s.doc), N.updateAll(L(s.doc), s.left).edits).join('\n'), now.replace('### 3.1.1', '### 4.1.1'));
});
check('a size under a chapter that moves is not its section', () => {
  for (const kid of ['### 2.5-inch drive', '### 2.5/5G 模式']) {
    const s = sitting(J('## 1. a', '## 2. b', kid, '## 3. c'));
    s.to(s.doc.replace('## 2.', '## 新\n\n## 2.'));
    assert.deepStrictEqual([s.doc, s.stale], [J('## 1. a', '## 2. 新', '## 3. b', kid, '## 4. c'), 0], kid);
  }
});

check('what an id leads to', () => {
  const l = '## <a id="s"></a>1. 控制\n\n![](a.png)\n\n<a id="f"></a>圖 1：甲'.split('\n');
  const t = (id) => { const x = N.targetOf(l, id); return x && [x.kind, x.label, x.title, x.line, x.capLine]; };
  assert.deepStrictEqual([t('s'), t('f'), t('no')], [['sec', '第 1 節', '控制', 0, 0], ['fig', '圖 1', '甲', 2, 4], null]);
});

check('a caption with its number in bold has a title without the marks', () => {
  for (const cap of ['**圖 1：** 狀態圖', '**圖 1：狀態**圖', '圖 1：**狀態**圖', '__圖 1：__ 狀態圖']) {
    assert.deepStrictEqual(N.targets(['![](a.png)', '', cap]).map((t) => [t.label, t.title]), [['圖 1', '狀態圖']], cap);
  }
});
check('the id a new link is written with is no other anchor\'s, promise\'s or heading\'s', () => {
  const doc = ['<a id="fig-a"></a>', '', '# Fig B', '', '![](a.png)', '', '圖 1：A', '', '![](b.png)', '', '圖 2：B', '', '![](c.png)', '', '<a id="own"></a>圖 3：C'];
  const ids = N.targets(doc).filter((t) => t.kind === 'fig').map((t) => N.idFor(doc, t));
  assert.deepStrictEqual(ids, ['fig-a-2', 'fig-b-2', 'own']);
  assert.strictEqual(N.idFor(doc, N.targets(doc).filter((t) => t.kind === 'fig')[0], ['fig-a-2']), 'fig-a-3');
});
check('the rules it shares with the renderer are the renderer\'s', () => {
  const lib = fs.readFileSync(path.join(__dirname, '..', 'lib', 'md2doc.js'), 'utf8');
  const cjk = /const CJK_MATH_NEIGHBOUR = \/(\[.*?\])\//.exec(lib)[1];
  assert.ok(N.MATH.source.includes(cjk), 'the characters a formula may stand beside');
});

check('a figure and a table with their captions, as the lines that move together', () => {
  const at = (md) => N.units(md.split('\n')).map((u) => [u.line, u.from, u.to]);
  assert.deepStrictEqual(at('![](a.png)\n\n圖 1：甲\n\n表 1：乙\n\n| a |\n|---|\n| 1 |\n'), [[0, 0, 3], [6, 4, 9]]);
  assert.deepStrictEqual(at('![](a.png)\n\n文字\n\n| a |\n|---|\n'), [], 'none has one');
  assert.deepStrictEqual(at('<a id="f"></a>\n\n![](a.png)\n\n圖 1：甲\n'), [[2, 0, 5]], 'an anchor on a line of its own');
  for (const wrap of ['<div align="center">', '<div style="page-break-before: always"></div>', '<div>\n<a id="f"></a>']) {
    const from = wrap.split('\n').length + 1;
    assert.deepStrictEqual(at(wrap + '\n\n![](a.png)\n\n文字\n\n</div>\n'), [], 'html in front is not the figure\'s: ' + wrap);
    assert.deepStrictEqual(at(wrap + '\n\n![](a.png)\n\n圖 1：甲\n'), [[from, from, from + 3]], wrap);
  }
  assert.deepStrictEqual(at('<a id="f"></a>\n\n<div>\n\n![](a.png)\n\n圖 1：甲\n\n</div>\n'), [[4, 4, 7]], 'an anchor outside the element stays there');
  assert.deepStrictEqual(at('圖 1：甲\n\n![](a.png)\n\n圖 2：乙\n\n![](b.png)\n'), [[2, 0, 3], [6, 4, 7]], 'captions above, in the whole document');
});
check('a document of 300 figures is read and settled quickly', () => {
  let s = '# Doc\n\n';
  for (let i = 1; i <= 300; i++) s += (i % 10 === 1 ? `## ${(i - 1) / 10 + 1}. 章\n\n` : '') + `說明 [圖 ${i}](#fig-${i})${'文字'.repeat(60)}\n\n![](a${i}.png)\n\n<a id="fig-${i}"></a>圖 ${i}：第 ${i} 張\n\n`;
  const a = s.split('\n');
  N.look(a);
  const b = a.slice();
  b.splice(4, 0, '![](n.png)', '', '圖 1：新', '');
  const t = process.hrtime.bigint();
  const r = settle(a, b);
  const ms = Number(process.hrtime.bigint() - t) / 1e6;
  console.log('     300 figures: ' + ms.toFixed(1) + ' ms for ' + r.changed + ' numbers');
  assert.deepStrictEqual([r.changed, r.stale], [600, 0]);
  assert.ok(ms < 500, ms + ' ms');
});

console.log('numbering.test.js OK (' + count + ' checks)');
