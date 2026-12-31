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

check('headings without numbers stay without; a new one gets a number only when all others of its level have one', () => {
  const plain = '# T\n\n## A\n\n## B';
  assert.strictEqual(step(plain, plain + '\n\n## C'), plain + '\n\n## C');
  const part = '## 1. A\n\n## 2. B\n\n## 附錄';
  assert.strictEqual(step(part, '## 新\n\n' + part), '## 新\n\n' + part);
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
  const forms = [['1. A', '2. B', '新', '1. 新'], ['1 A', '2 B', '新', '1 新'], ['1、A', '2、B', '新', '1、新'], ['第 1 章 A', '第 2 章 B', '新', '第 1 章 新'], ['Chapter 1: A', 'Chapter 2: B', 'New', 'Chapter 1: New']];
  for (const [a, b, n, want] of forms) {
    const out = step(`## ${a}\n\n## ${b}`, `## ${n}\n\n## ${a}\n\n## ${b}`).split('\n\n');
    assert.strictEqual(out[0], '## ' + want);
    assert.ok(/2.*A$/.test(out[1]) && /3.*B$/.test(out[2]), out.join('|'));
  }
  assert.strictEqual(step('# 1. A\n\n## 1.1 a\n\n# 2. B', '# 新\n\n# 1. A\n\n## 1.1 a\n\n# 2. B'), '# 1. 新\n\n# 2. A\n\n## 2.1 a\n\n# 3. B', 'chapters may be H1');
  assert.strictEqual(step('第 1 章 A\n===\n\n第 2 章 B\n===', '新\n===\n\n第 1 章 A\n===\n\n第 2 章 B\n==='), '第 1 章 新\n===\n\n第 2 章 A\n===\n\n第 3 章 B\n===', 'underlined headings');
});

check('a file that is one chapter of a book, and one that begins at 0', () => {
  const ch = '# 3. 控制\n\n## 3.1 甲\n\n## 3.2 乙\n\n![](a.png)\n\n圖 3-1：甲';
  assert.strictEqual(N.look(L(ch)).stale, 0);
  assert.ok(step(ch, ch.replace('## 3.2', '## 新\n\n## 3.2')).includes('## 3.2 新\n\n## 3.3 乙'));
  assert.strictEqual(N.look(L('## 3.1 甲\n\n## 3.2 乙\n\n![](a.png)\n\n圖 3-1：甲')).stale, 0);
  assert.strictEqual(N.look(L('## 0. 前言\n\n## 1. 甲\n\n## 2. 乙')).stale, 0);
  assert.strictEqual(N.look(L('## 2. 甲\n\n## 3. 乙')).stale, 2, 'any other start is a gap');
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
