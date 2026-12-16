'use strict';
// v3.26.0 (16): 重新編號標題's pure planner (lib/editor/renumber.js), and the
// two message builders the edit page shows.
const assert = require('assert');
const { planRenumber, confirmMessage, doneMessage } = require('../lib/editor/renumber.js');
const sc = require('../lib/section-copy.js');

const H = (depth, text) => ({ depth, text });
const texts = (hs, changes) => {
  const out = hs.map((h) => h.text);
  changes.forEach((c) => { out[c.index] = c.text; });
  return out;
};

// Document order and depth: H2 n, H3 n.m, H4 n.m.k; deeper counters reset.
{
  const hs = [H(1, '1. Title'), H(2, '1. 概述'), H(3, '1.2 目的'), H(3, '1.3 範圍'), H(4, '1.3.7 細節'),
    H(2, '3. 介面'), H(3, '3.2 訊號'), H(2, '5 時序')];
  const ch = planRenumber(hs);
  assert.deepStrictEqual(texts(hs, ch), ['1. Title', '1. 概述', '1.1 目的', '1.2 範圍', '1.2.1 細節',
    '2. 介面', '2.1 訊號', '3 時序']);
  // Pins the pairs (positions, not a count): H1 never, an unchanged number never.
  assert.deepStrictEqual(ch.map((c) => [c.index, c.from, c.to]),
    [[2, '1.2', '1.1'], [3, '1.3', '1.2'], [4, '1.3.7', '1.2.1'], [5, '3', '2'], [6, '3.2', '2.1'], [7, '5', '3']]);
  assert.strictEqual(confirmMessage(ch), '將更新 6 個標題的編號（1.2 → 1.1、1.3 → 1.2 …）。');
  assert.strictEqual(doneMessage(ch.length), '已更新 6 個標題，Ctrl+Z 可復原');
}
// Unnumbered headings are untouched and do not count; the trailing dot is kept
// as written; text after the number is kept byte for byte.
{
  const hs = [H(2, '修訂紀錄'), H(2, '2.  概述  **x**'), H(3, 'Notes'), H(3, '9.9 子'), H(2, '1.2.3. 怪')];
  const ch = planRenumber(hs);
  assert.deepStrictEqual(texts(hs, ch), ['修訂紀錄', '1.  概述  **x**', 'Notes', '1.1 子', '2. 怪']);
}
// Nothing to do; one or two changes have no ellipsis.
{
  assert.deepStrictEqual(planRenumber([H(2, '1. a'), H(3, '1.1 b'), H(2, '2. c')]), []);
  assert.deepStrictEqual(planRenumber([]), []);
  const ch = planRenumber([H(2, '2. a')]);
  assert.strictEqual(confirmMessage(ch), '將更新 1 個標題的編號（2 → 1）。');
  // A number must be followed by a space: "2024年" or "1.x" is not a section number.
  assert.deepStrictEqual(planRenumber([H(2, '2024年計畫'), H(2, '1.x y')]), []);
}
// 複製此節's toast text and section end (lib/section-copy.js, pure parts).
{
  assert.strictEqual(sc.copiedMessage('1.2 Sub-block 2', 3), '已複製 1.2 Sub-block 2（含 3 張圖）');
  assert.strictEqual(sc.copiedMessage('概述', 0), '已複製 概述');
  assert.strictEqual(sc.FAILED_MESSAGE, '無法複製（瀏覽器拒絕存取剪貼簿）');
  assert.deepStrictEqual([2, 3, 3, 2, 4].map((d, i, a) => sc.sectionEnd(a, i)), [3, 2, 3, 5, 5]);
}
console.log('renumber.test.js OK');
