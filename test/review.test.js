'use strict';
// lib/review.js and its parts: the comments file, a returned copy read as data, where
// a comment stands after the text changed, and 套用. Notes: docs/claude/review.md.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const review = require('../lib/review.js');
const places = require('../lib/review-place.js');
const { readDocument, squeeze, OBJ } = require('../lib/review-text.js');
const { carrier } = require('../lib/review-carry.js');
const { planOf, linesOfPlan } = require('../lib/review-apply.js');

let n = 0;
function test(name, run) { run(); n++; console.log(name + ' OK'); }

// ── the text a reader sees ──
const SPEC = [
  '---', 'title: 傳送器規格', 'version: v1.3', 'author: 審閱者甲', '---', '',
  '# 傳送器', '',
  '## 1. 概述', '',
  '把**平行資料**轉成`串列`輸出，鮑率由 `baud_div` 設定，寬度 $W$ 為 8[^1]。見 [連結](https://a.b/c)。', '',
  '- 第一項', '  - 巢狀 **項目**', '- [ ] 待辦', '',
  '> [!NOTE]', '> 注意事項', '',
  '> 引言', '> - 引言裡的清單', '',
  '表 1：介面訊號', '',
  '| 訊號 | 說明 |', '|---|---|', '| `clk` | 系統時脈 |', '| `rst_n` | 同步重置，低電位有效 |', '',
  '```wavedrom', '{ signal: [{ name: "clk", wave: "p..." }] }', '```', '',
  '圖 1：交握時序', '',
  '```js', 'const a = 1;', '```', '',
  '[^1]: 註腳內容', '',
].join('\n');

test('readDocument: the words, one character for each drawing and formula, their source', () => {
  const d = readDocument(SPEC);
  assert.strictEqual(d.text, '版本v1.3作者審閱者甲傳送器1.概述把平行資料轉成串列輸出，鮑率由baud_div設定，寬度' + OBJ + '為8。見連結。' +
    '第一項巢狀項目待辦注意事項引言引言裡的清單表1：介面訊號訊號說明clk系統時脈rst_n同步重置，低電位有效' + OBJ + '圖1：交握時序consta=1;註腳內容');
  const at = (s) => { const i = d.text.indexOf(s); return [d.src.slice(d.units[i].at, d.units[i + s.length - 1].end), d.units[i].fmt]; };
  assert.deepStrictEqual(at('平行資料'), ['平行資料', 'strong']);
  assert.deepStrictEqual(at('baud_div'), ['baud_div', 'code']);
  assert.deepStrictEqual(at('系統時脈'), ['系統時脈', 'cell']);
  assert.deepStrictEqual(at('引言裡的清單'), ['引言裡的清單', '']);
  assert.deepStrictEqual(at('註腳內容'), ['註腳內容', '']);
});
test('readDocument: entities, escapes, a wrapped line in a list in a quote, CRLF', () => {
  const d = readDocument('a &lt; b \\* c\r\n\r\n> - one\r\n>   two &amp; **three**\r\n');
  assert.strictEqual(d.text, 'a<b*conetwo&three');
  const src = (c) => { const u = d.units[d.text.indexOf(c)]; return d.src.slice(u.at, u.end); };
  assert.deepStrictEqual([src('<'), src('*'), src('&')], ['&lt;', '\\*', '&amp;']);
  assert.strictEqual(d.src.slice(d.units[d.text.indexOf('three')].at).slice(0, 5), 'three');
});

// ── finding a place again ──
// `quote` (its k-th occurrence) commented in `before`; what stands there in `after`.
function carried(before, after, quote, k = 0) {
  const a = readDocument(before);
  const b = readDocument(after);
  const key = squeeze(quote);
  const all = places.occurrences(a.text, key);
  assert(all.length > k, 'the fixture has no ' + quote);
  const to = carrier(a, b)(all[k], key.length);
  if (to < 0) return null;
  assert.strictEqual(b.text.substr(to, key.length), key);
  return b.src.slice(0, b.units[to].at).split('\n').length; // 1-based line
}
const P = '第一段說明系統時脈的來源。\n\n第二段說明重置的條件，低電位有效。\n\n第三段說明輸出。\n';
test('carry: unchanged text, text added before, between and after', () => {
  assert.strictEqual(carried(P, P, '低電位有效'), 3);
  assert.strictEqual(carried(P, '前言\n\n' + P + '\n後記\n', '低電位有效'), 5);
  assert.strictEqual(carried(SPEC, SPEC.replace('## 1. 概述', '## 1. 概述\n\n新的一段'), '同步重置，低電位有效'), 30);
});
test('carry: the same line changed beside the words, and in them', () => {
  assert.strictEqual(carried(P, P.replace('第二段說明', '第二段另外說明'), '低電位有效'), 3);
  assert.strictEqual(carried(P, P.replace('低電位', '高電位'), '低電位有效'), null);
  assert.strictEqual(carried(P, P.replace('條件，', '條件（見下），'), '重置的條件'), 3);
  assert.strictEqual(carried(P, P.replace('第二段說明重置的條件，低電位有效。\n\n', ''), '低電位有效'), null);
});
test('carry: formatting only, and a paragraph wrapped anew, is no change of the words', () => {
  assert.strictEqual(carried(P, P.replace('低電位有效', '**低電位**有效'), '低電位有效'), 3);
  assert.strictEqual(carried(P, P.replace('條件，低電位', '條件，\n低電位'), '條件，低電位有效'), 3);
});
test('carry: a word that is there many times stays on its own one', () => {
  const t = (rows) => '| 訊號 | 說明 |\n|---|---|\n' + rows.map((r) => '| ' + r + ' | 保留 |\n').join('');
  const was = t(['a', 'b', 'c', 'd']);
  assert.strictEqual(carried(was, was, '保留', 2), 5);
  assert.strictEqual(carried(was, t(['x', 'a', 'b', 'c', 'd']), '保留', 2), 6);
  assert.strictEqual(carried(was, t(['a', 'b', 'd']), '保留', 2), null);   // its row is gone
  assert.strictEqual(carried(was, t(['a', 'b', 'c2', 'd']), '保留', 2), 5); // its row was edited, the cell was not
});
test('carry: of several equal lines one is gone, so which one is left is not certain', () => {
  const was = '同上\n\n甲\n\n同上\n\n乙\n\n同上\n';
  assert.strictEqual(carried(was, was, '同上', 1), 5);
  assert.strictEqual(carried(was, '甲\n\n乙\n\n同上\n', '同上', 1), null);
  assert.strictEqual(carried(was, '甲\n\n同上\n\n乙\n\n同上\n', '同上', 1), 3); // both neighbours are there
});
test('carry: a moved paragraph is followed, a short word that turns up elsewhere is not', () => {
  const long = '這一段有足夠的長度可以確定就是它自己沒有別的。';
  assert.strictEqual(carried(long + '\n\n甲段\n\n乙段\n', '甲段\n\n乙段\n\n' + long + '\n', '足夠的長度可以確定'), 5);
  assert.strictEqual(carried('時脈\n\n甲段落\n\n乙段落\n', '甲段落\n\n乙段落\n\n丙的時脈\n', '時脈'), null);
});
test('carry: a short line moved as it was is followed, when there is only one of it', () => {
  const list = '- 項目一\n- 項目二\n- 項目三\n\n後面\n';
  assert.strictEqual(carried(list, '- 項目二\n- 項目一\n- 項目三\n\n後面\n', '項目二'), 1);
  assert.strictEqual(carried(list, '- 項目一\n- 項目三\n- 項目二\n\n後面\n', '項目'.concat('二')), 3);
  assert.strictEqual(carried(list, '- 項目一\n- 項目三\n\n後面\n\n> - 項目二\n', '項目二'), null); // not the same kind of block
  assert.strictEqual(carried(list, '- 項目一\n- 項目三\n\n項目二\n\n後面\n', '項目二'), null);
  assert.strictEqual(carried(list, '- 項目一\n- 項目三\n- 項目二\n- 項目二\n\n後面\n', '項目二'), null); // which of them?
  assert.strictEqual(carried('甲\n\n乙\n\n丙\n', '乙\n\n丙\n\n甲\n', '甲'), 5);
  assert.strictEqual(carried('時脈\n\n甲段落\n\n乙段落\n', '甲段落\n\n乙段落\n時脈\n', '時脈'), null); // a line of a paragraph
  assert.strictEqual(carried('| a | b |\n|---|---|\n| 1 | 一 |\n| 2 | 二 |\n', '| a | b |\n|---|---|\n| 2 | 二 |\n| 1 | 一 |\n', '一'), 4);
});
test('carry: a diagram is its source: changed is changed, moved is followed', () => {
  const wave = '```wavedrom\n{ signal: [{ name: "clk", wave: "p..." }] }\n```\n';
  const was = '甲\n\n' + wave + '\n乙\n\n' + wave.replace('clk', 'rst') + '\n丙\n';
  const at = (after, k) => carried(was, after, OBJ, k);
  assert.strictEqual(at('新的\n\n' + was, 0), 5);
  assert.strictEqual(at(was.replace('"p..."', '"p...."'), 0), null);
  assert.strictEqual(at(was.replace('"p..."', '"p...."'), 1), 9);
  assert.strictEqual(at('甲\n\n乙\n\n' + wave.replace('clk', 'rst') + '\n丙\n\n' + wave, 0), 11);
});
test('carry: over two paragraphs, over a formula', () => {
  assert.strictEqual(carried(P, '前\n\n' + P, '的來源。第二段說明'), 3);
  assert.strictEqual(carried(P, P.replace('來源。\n\n', '來源。\n\n插入的一段\n\n'), '的來源。第二段說明'), null);
  assert.strictEqual(carried(SPEC, SPEC.replace('$W$ 為 8', '$W$ 為 16'), '寬度' + OBJ + '為'), 11);
  assert.strictEqual(carried(SPEC, SPEC.replace('$W$', '$N$'), '寬度' + OBJ + '為'), null);
});
test('carry never answers other words: every short quote of a document against edits of it', () => {
  // each line taken out, doubled, or swapped with the next, in turn
  const lines = SPEC.split('\n');
  const a = readDocument(SPEC);
  let asked = 0;
  let lost = 0;
  for (let l = 5; l < lines.length - 1; l++) {
    for (const edit of [(x) => x.splice(l, 1), (x) => x.splice(l, 0, x[l]), (x) => { [x[l], x[l + 1]] = [x[l + 1], x[l]]; }]) {
      const now = lines.slice();
      edit(now);
      const from = lines.map((_, k) => k); // which line each of them was
      edit(from);
      const b = readDocument(now.join('\n'));
      const carry = carrier(a, b);
      for (let i = 0; i + 4 <= a.text.length; i += 3) {
        const to = carry(i, 4);
        asked++;
        if (to < 0) { lost++; continue; }
        assert.strictEqual(b.text.substr(to, 4), a.text.substr(i, 4));
        const line = (doc, k) => doc.src.slice(0, doc.units[k].at).split('\n').length - 1;
        assert.strictEqual(from[line(b, to)], line(a, i), a.text.substr(i, 4) + ' after an edit of line ' + (l + 1));
      }
    }
  }
  assert(asked > 4000 && lost < asked / 10, lost + ' of ' + asked + ' not found');
});

// ── 套用 ──
function applied(src, quote, suggest) {
  const d = readDocument(src);
  const key = squeeze(quote);
  const i = d.text.indexOf(key);
  assert(i >= 0, 'the fixture has no ' + quote);
  const plan = planOf(d, i, key.length, suggest);
  if (!plan) return null;
  const l = linesOfPlan(d, plan);
  const lines = d.src.split('\n');
  assert.deepStrictEqual(lines.slice(l.startLine, l.endLine + 1), l.before);
  lines.splice(l.startLine, l.before.length, ...l.after);
  return lines.join('\n');
}
const LINE = '把**平行資料**轉成`串列`輸出，鮑率由 `baud_div` 設定，見 [連結](https://a.b/c) 與寬度 $W$ 為 8。';
test('apply: only what differs is written, and the formatting around it stays', () => {
  assert.strictEqual(applied(LINE, '平行資料轉成串列輸出', '並列資料轉成串列送出'), LINE.replace('平行資料', '並列資料').replace('輸出', '送出'));
  assert.strictEqual(applied(LINE, '鮑率由 baud_div 設定', '鮑率由 baud_cfg 決定'), LINE.replace('baud_div', 'baud_cfg').replace('設定', '決定'));
  assert.strictEqual(applied(LINE, '見 連結 與', '見 說明 與'), LINE.replace('[連結]', '[說明]'));
  assert.strictEqual(applied(LINE, '寬度' + OBJ + '為 8', '寬度 W 為 16'), LINE.replace('為 8', '為 16'));
  assert.strictEqual(applied('a `x` b', 'a x b', 'a b'), 'a b');
  assert.strictEqual(applied('甲乙', '乙', '乙 `tx_en`'), '甲乙 `tx_en`');
});
test('apply: in a cell, an item in a quote, a heading, a callout, a code block, 文件資訊', () => {
  assert.strictEqual(applied(SPEC, '系統時脈', '時脈 | 100 MHz'), SPEC.replace('系統時脈', '時脈 \\| 100 MHz'));
  assert.strictEqual(applied(SPEC, '引言裡的清單', '引言中的清單'), SPEC.replace('引言裡的清單', '引言中的清單'));
  assert.strictEqual(applied(SPEC, '1. 概述', '1. 總覽'), SPEC.replace('1. 概述', '1. 總覽'));
  assert.strictEqual(applied(SPEC, '注意事項', '# 1 < 2 & *x*'), SPEC.replace('注意事項', '\\# 1 &lt; 2 & \\*x\\*'));
  assert.strictEqual(applied(SPEC, 'const a = 1;', 'const a = 2;\nlet b = `x`;'), SPEC.replace('const a = 1;', 'const a = 2;\nlet b = `x`;'));
  assert.strictEqual(applied(SPEC, 'v1.3', 'v1.4'), SPEC.replace('v1.3', 'v1.4'));
  assert.strictEqual(applied(SPEC, '圖 1：交握時序', '圖 1：讀取交握時序'), SPEC.replace('圖 1：交握', '圖 1：讀取交握'));
});
test('apply: refused where it cannot be written with certainty', () => {
  assert.strictEqual(applied(LINE, '連結 與寬度', '其他'), null);                 // half of a link and what follows
  assert.strictEqual(applied(LINE, '寬度' + OBJ + '為', '寬度 N 為'), null);       // the formula itself
  assert.strictEqual(applied('第一段\n\n第二段', '第一段第二段', '合成一段'), null);  // two paragraphs in one
  assert.strictEqual(applied(SPEC, '版本 v1.3', '修訂 v1.3'), null);              // the label of a field
  assert.strictEqual(applied(SPEC, 'clk 系統時脈', 'clock'), null);              // two cells
  assert.strictEqual(applied('一行字', '一行字', '兩行\n\n字'), null);
  assert.strictEqual(applied('一行字', '一行字', '一行字'), null);               // nothing to change
  assert.strictEqual(applied('一行字', '一行字', '  '), null);
});
test('apply: whatever is suggested, the document says just that and nothing else moved', () => {
  const nasty = ['</script><b>', '`', '``x``', '**', '_a_', '~~x~~', '$x$', '$$', '[^1]', '[[a]]', '![a](b)', '&amp;', '\\', '|', '- x', '1. x', '> x', '```', '---', '<!-- x', 'a\u0000b', '#', '===', '[x]: y', 'https://a.b', '^x^', '~x~', '😀', ' x '];
  const quotes = ['第一項', '項目', '平行資料', 'baud_div', '系統時脈', '注意事項', '引言裡的清單', 'consta=1;', '註腳內容', '連結', '概述'];
  let wrote = 0;
  for (const q of quotes) {
    for (const s of nasty) {
      const out = applied(SPEC, q, s);
      if (out === null) continue;
      wrote++;
      const a = readDocument(SPEC);
      const b = readDocument(out);
      const i = a.text.indexOf(q);
      const asked = squeeze(q === 'consta=1;' ? s : s.replace(/`([^`\n]+)`/g, '$1'));
      assert.strictEqual(b.text, a.text.slice(0, i) + asked + a.text.slice(i + q.length), q + ' <- ' + s);
      assert.strictEqual(b.shape, a.shape, q + ' <- ' + s);
    }
  }
  assert(wrote > quotes.length * nasty.length * 0.6, 'most of them can be written: ' + wrote);
});

// ── the file ──
const comment = (id, more) => Object.assign({ id, review: 'r1', by: 'w1', author: '審閱者甲', date: '2027-01-02T03:04:05.000Z', quote: '低電位有效', text: '為什麼', status: 'open' }, more);
const placeOf = (text, quote, k = 0) => { const d = readDocument(text).text; const key = squeeze(quote); return places.placeAt(d, places.occurrences(d, key)[k], key.length); };
const storeWith = (source, comments) => ({ version: 1, reviews: [{ id: 'r1', label: 'v1.3', date: '2027-01-01T00:00:00.000Z', source }], comments });
const dataWith = (comments, more) => review.readData(Object.assign({ version: 1, name: 'spec', review: { id: 'r1', label: 'v1.3' }, comments }, more)).data;

test('store: written the same each time, keys in order, unknown ones kept', () => {
  const s = { comments: [Object.assign({ extra: 1 }, comment('c1', { place: placeOf(P, '低電位有效') }))], later: { a: [1] }, reviews: [{ source: P, label: 'v1', x: 2, id: 'r1', date: 'd' }], version: 1 };
  const text = review.stringify(s);
  assert.deepStrictEqual(Object.keys(JSON.parse(text)), ['version', 'reviews', 'comments', 'later']);
  assert.deepStrictEqual(Object.keys(JSON.parse(text).reviews[0]), ['id', 'label', 'date', 'source', 'x']);
  assert.strictEqual(JSON.parse(text).comments[0].extra, 1);
  assert.strictEqual(review.stringify(review.parseStore(text).store), text);
});
test('store: a damaged file is an error, whatever is wrong with it', () => {
  for (const t of ['', '{', 'null', '[]', '{}', '{"version":1}', '{"version":1,"reviews":{},"comments":[]}', '{"version":1,"reviews":[],"comments":[{"id":"x"}]}',
    '{"version":1,"reviews":[{"id":"a b","source":""}],"comments":[]}', '{"version":1,"reviews":[{"id":"a"}],"comments":[]}']) {
    assert(review.parseStore(t).error, t);
  }
  // what test() would take for an id, and words that are none
  const c = { id: 'a', text: 'x', author: 'x' };
  for (const bad of [{ id: undefined }, { id: null }, { id: ['a'] }, { id: true }, { by: 5 }, { review: ['r'] }, { suggest: {} }, { quote: 1 }, { status: [] }]) {
    assert.strictEqual(review.parseStore(JSON.stringify({ version: 1, reviews: [], comments: [Object.assign({}, c, bad)] })).error, 'shape', JSON.stringify(bad));
  }
  for (const r of [{ source: '' }, { id: null, source: '' }, { id: ['r'], source: '' }, { id: 'r', source: '', label: 3 }]) assert.strictEqual(review.parseStore(JSON.stringify({ version: 1, reviews: [r], comments: [] })).error, 'shape', JSON.stringify(r));
  for (const r of [{}, [1], [{ id: 'a' }], [{ id: ['a'], by: 'x', date: 'x' }]]) assert.strictEqual(review.parseStore(JSON.stringify({ version: 1, reviews: [], comments: [], removed: r })).error, 'shape');
  assert.strictEqual(review.parseStore('{"version":2,"reviews":[],"comments":[]}').error, 'newer');
  assert.deepStrictEqual(review.parseStore('\uFEFF' + review.stringify(review.newStore())).store, review.newStore());
});
test('newReview: the label, the last ten, the same text again, places in the new text', () => {
  let s = review.newStore();
  const o = (i) => ({ id: 'r' + i, date: '2027-01-02T00:00:00.000Z', day: '2027-01-02', name: 'spec' });
  assert.strictEqual(review.newReview(s, SPEC, o(0)).store.reviews[0].label, 'v1.3');
  assert.strictEqual(review.newReview(s, P, o(0)).store.reviews[0].label, '送審版 2027-01-02');
  for (let i = 1; i <= 12; i++) s = review.newReview(s, P + i, o(i)).store;
  assert.deepStrictEqual(s.reviews.map((r) => r.id), ['r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11', 'r12']);
  assert.strictEqual(s.reviews[9].source, P + 12);
  assert.strictEqual(review.newReview(s, P + 12, o(13)).data.review.id, 'r12');
  const was = storeWith(P, [comment('c1', { place: placeOf(P, '低電位有效'), replies: [{ id: 'a1', from: 'author', text: '好' }] }), comment('c2', { place: placeOf(P, '輸出') })]);
  const sent = review.newReview(was, '前言\n\n' + P.replace('輸出', '輸入'), o(2));
  assert.deepStrictEqual(sent.store.comments.map((c) => c.review), ['r2', 'r1']);
  assert.strictEqual(sent.data.comments[0].replies[0].text, '好');
  assert.strictEqual(sent.data.comments[1].place, null);
  assert(!('source' in sent.data.review));
});

test('newReview: a comment with nothing written in it stays in the file and out of the copy', () => {
  const s = review.parseStore(JSON.stringify(storeWith(P, [comment('c1', { text: '  ', place: placeOf(P, '低電位有效') }), comment('c2', { place: placeOf(P, '輸出') })]))).store;
  const r = review.newReview(s, P, { id: 'r2', date: '2027-01-02T00:00:00.000Z', day: '2027-01-02', name: 'spec' });
  assert.deepStrictEqual([r.data.comments.map((c) => c.id), r.store.comments.map((c) => c.id)], [['c2'], ['c1', 'c2']]);
});

// ── a returned copy ──
test('import: what its writer deleted goes, unless the author has dealt with it; nobody else can', () => {
  const at = '2027-01-05T00:00:00.000Z';
  const s = storeWith(P, [comment('c1'), comment('c2', { replies: [{ id: 'a1', from: 'author', text: '好' }] }), comment('c3', { status: 'done', done: at }), comment('c4'), comment('c5'), comment('c6', { edited: '2027-01-06T00:00:00.000Z' })]);
  const removed = ['c1', 'c2', 'c3', 'c5', 'c6', 'c9'].map((id) => ({ id, by: 'w1', date: at })).concat({ id: 'c4', by: 'w2', date: at }, { id: 'c4', by: ['w1'], date: at }, { id: 'c4', date: at }, null);
  const r = review.importData(s, dataWith([], { removed }), 'spec', new Set(['c5']));
  assert.strictEqual(r.withdrawn, 4);
  assert.deepStrictEqual(r.store.comments.map((c) => [c.id, c.withdrawn]), [['c2', at], ['c3', at], ['c4', undefined], ['c5', at], ['c6', undefined]]);
  assert.strictEqual(review.importData(r.store, dataWith([], { removed }), 'spec').withdrawn, 0, 'told once only');
  // a copy with it, from before; then one written anew
  assert.deepStrictEqual([review.importData(r.store, dataWith([comment('c1')]), 'spec').added, review.importData(r.store, dataWith([comment('c1', { edited: '2027-01-07T00:00:00.000Z' })]), 'spec').added], [0, 1]);
  assert.strictEqual(review.importData(s, dataWith([]), 'spec').withdrawn, 0, 'not in the copy is not deleted');
  assert.deepStrictEqual(review.parseStore(review.stringify(r.store)).store, JSON.parse(JSON.stringify(r.store)));
});
test('import: added once, the writer\'s newer words taken, the author\'s marks kept', () => {
  const store = storeWith(P, []);
  const c = comment('c1', { place: placeOf(P, '低電位有效') });
  let r = review.importData(store, dataWith([c, comment('c2', { author: '審閱者乙', place: null })]), 'spec');
  assert.deepStrictEqual([r.added, r.changed, r.same], [2, 0, 0]);
  let s = review.act(r.store, { id: 'c1', act: 'reply', reply: 'a1', text: '已改', at: '2027-01-03T00:00:00.000Z' });
  s = review.act(s, { id: 'c1', act: 'done', at: '2027-01-03T00:00:00.000Z' });
  r = review.importData(s, dataWith([c]), 'spec');
  assert.deepStrictEqual([r.added, r.changed, r.same], [0, 0, 1]);
  assert.strictEqual(r.store.comments[0].status, 'done');
  r = review.importData(s, dataWith([Object.assign({}, c, { text: '還是不懂', edited: '2027-01-04T00:00:00.000Z' })]), 'spec');
  assert.deepStrictEqual([r.added, r.changed, r.store.comments[0].status, r.store.comments[0].text, r.store.comments[0].replies.length], [0, 1, 'open', '還是不懂', 1]);
  // an older copy of it, later
  assert.strictEqual(review.importData(r.store, dataWith([c]), 'spec').store.comments[0].text, '還是不懂');
});
test('import: a copy of another document is refused, one of this name whose review is no longer kept is not', () => {
  const c = comment('c1', { review: 'r99', place: placeOf(P, '第二段說明重置的條件，低電位有效。') });
  assert.strictEqual(review.importData(storeWith(P, []), dataWith([c], { name: 'other', review: { id: 'r99' } }), 'spec').error, 'other');
  const r = review.importData(storeWith(P, []), dataWith([c, comment('c2', { review: 'r99', place: placeOf(P, '輸出') })], { review: { id: 'r99' } }), 'spec');
  assert.deepStrictEqual(review.locate(r.store, P).map((w) => w.line), [2, 4]);
  assert.deepStrictEqual(review.locate(r.store, '輸出\n').map((w) => w.line), [-1, -1]);
});
test('import: nothing of a hostile copy but text, in bounds', () => {
  const bad = [null, 7, [], {}, { id: '<b>', text: 'x' }, { id: 'a', text: '' }, { id: 'b', text: 5 }, { id: 'x'.repeat(65), text: 'x' },
    { id: '__proto__', text: '</script><script>alert(1)</script>', author: 'x'.repeat(1e5), quote: 'q'.repeat(1e5), suggest: 's'.repeat(2e5), place: { key: 'x'.repeat(1e6) }, review: { }, replies: [{ id: 'r', from: 'x', text: 'y' }, 3], status: 'gone', evil: 1, toString: 1 },
    { id: 'd', text: 'a\u0000\u202Eb\uD800', author: ' \n ', date: 'soon', place: { key: 'k', before: 1, after: '', nth: 0, of: 1 } }];
  const { data, unread } = review.readData({ version: 1, name: 'spec', review: { id: 'r1' }, comments: bad });
  assert.deepStrictEqual([data.comments.map((c) => c.id), unread], [['__proto__', 'd'], 8]);
  const [x, d] = data.comments;
  assert.deepStrictEqual([x.author.length, x.quote.length, x.suggest.length, x.place, x.review, x.status, x.evil, x.replies.length, x.replies[0].from], [100, 5000, 100000, null, '', 'open', undefined, 1, 'author']);
  assert.deepStrictEqual([d.text, d.author, d.date, d.place], ['ab\uFFFD', '未署名', undefined, null]);
  const s = review.importData(storeWith(P, []), data, 'spec').store;
  assert(review.parseStore(review.stringify(s)).store, 'what was taken in can be read back');
  assert.strictEqual(({}).text, undefined);
  for (const v of [null, [], {}, { version: 1 }, { version: 1, review: { id: '../x' }, comments: [] }, { version: 2 }, { version: 1, review: { id: 'r' }, comments: new Array(5001).fill({}) }]) assert(review.readData(v).error, JSON.stringify(v).slice(0, 60));
});
test('readCopy: only the data block of the file, and what it holds cannot end it', () => {
  const v = { version: 1, name: 'spec', review: { id: 'r1', label: 'v1' }, comments: [comment('c1', { text: '</script><!-- \u2028x', place: null })] };
  const json = review.scriptJson(v);
  assert(!/[<\u2028]/.test(json));
  const html = (j) => '<!doctype html><p>x</p><script>throw 1</script><script type="application/json" id="md2doc-review-data">' + j + '</script></body>';
  assert.strictEqual(review.readCopy(html(json)).data.comments[0].text, '</script><!-- \u2028x');
  assert.strictEqual(review.readCopy('<p>an ordinary page</p>').error, 'none');
  assert.strictEqual(review.readCopy(html('{')).error, 'broken');
});

// ── what the edit page shows ──
test('view: places, 套用 only where it can be written, no source sent along', () => {
  const s = storeWith(SPEC, [
    comment('c1', { place: placeOf(SPEC, '系統時脈'), suggest: '時脈' }),
    comment('c2', { place: placeOf(SPEC, '版本v1.3'), suggest: '修訂 v1.3' }),
    comment('c3', { place: placeOf(SPEC, '低電位有效'), suggest: '低電位動作' }),
    comment('c4', { place: null, suggest: 'x' }),
  ]);
  const now = SPEC.replace('低電位有效', '高電位有效');
  const v = review.view(s, now);
  assert.deepStrictEqual(v.map((c) => [c.index >= 0, c.canApply]), [[true, true], [true, false], [false, undefined], [false, undefined]]);
  assert.strictEqual(places.find(readDocument(now).text, v[0].place), v[0].index);
  assert.deepStrictEqual(review.applyPlan(s, now, 'c1').after, ['| `clk` | 時脈 |']);
  assert.strictEqual(review.applyPlan(s, now, 'c3'), null);
});
test('a block of bold keys under the title, which the page shows without its colons', () => {
  const t = '# 規格\n\n**版本:** 0.3\n**作者：** 甲\n\n內文\n';
  const shown = { key: '版本0.3作者', before: '規格', after: '甲內文', nth: 0, of: 1 };
  const w = review.locate(storeWith(t, [comment('c1', { place: shown })]), t)[0];
  assert.deepStrictEqual([w.place && w.place.key, w.line], ['版本:0.3作者', 2]);
});
test('a picture in a line that was changed is still that picture, another one is not', () => {
  const t = '文字旁的 ![甲](a.png) 和 ![乙](b.png) 圖片。\n';
  const at = readDocument(t).text.indexOf(places.OBJ);
  const s = storeWith(t, [comment('c1', { place: places.placeAt(readDocument(t).text, at, 1) })]);
  const where = (now) => { const w = review.locate(s, now)[0]; return w.index; };
  assert.strictEqual(where('在' + t), at + 1);
  assert.strictEqual(where(t.replace('a.png', 'c.png')), -1);
  assert.strictEqual(where('改寫 ![乙](b.png) 圖片。\n'), -1);
});
test('act: done, open and reply; an unknown comment or an empty reply is nothing', () => {
  const s = storeWith(P, [comment('c1')]);
  const done = review.act(s, { id: 'c1', act: 'done', applied: true, at: '2027-01-03T00:00:00.000Z' });
  assert.deepStrictEqual([done.comments[0].status, done.comments[0].applied, s.comments[0].status], ['done', true, 'open']);
  const open = review.act(done, { id: 'c1', act: 'open' });
  assert.deepStrictEqual([open.comments[0].status, 'applied' in open.comments[0], 'done' in open.comments[0]], ['open', false, false]);
  assert.strictEqual(review.act(s, { id: 'nope', act: 'done' }), null);
  assert.strictEqual(review.act(s, { id: 'c1', act: 'reply', reply: 'a', text: '  ' }), null);
  assert.strictEqual(review.act(s, { id: 'c1', act: 'remove' }), null);
});
test('200 comments on a long document are placed in a moment', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'docs', 'claude', 'edit-page.md'), 'utf8');
  const d = readDocument(text).text;
  const cs = [];
  for (let i = 0; i < 200; i++) cs.push(comment('c' + i, { place: places.placeAt(d, Math.floor(i * (d.length - 20) / 200), 12), suggest: '改成這樣' }));
  const t0 = process.hrtime.bigint();
  const v = review.view(storeWith(text, cs), '前言\n\n' + text);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert(v.every((c) => c.index >= 0), 'all found');
  console.log('  200 comments on ' + d.length + ' characters: ' + Math.round(ms) + ' ms');
  assert(ms < 5000, ms + ' ms');
});

test('a table of 600 rows with 100 suggestions: one cell changed, everything told in a moment', () => {
  const rows = Array.from({ length: 600 }, (_, i) => '| sig_' + i + ' | 第' + i + '列說明文字 | **粗**與 `code` |');
  const text = '# 標題\n\n| a | b | c |\n|---|---|---|\n' + rows.join('\n') + '\n\n後面\n';
  const s = storeWith(text, Array.from({ length: 100 }, (_, i) => comment('c' + i, { place: placeOf(text, '第' + i * 6 + '列說明'), suggest: '改成的說明' })));
  review.view(s, text);
  const now = text.replace('第3列說明', '第3列另外說明');
  const t0 = process.hrtime.bigint();
  const v = review.view(s, now);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert(v.every((c) => c.canApply));
  const p = review.applyPlan(s, now, 'c50');
  assert.deepStrictEqual([p.startLine, p.before, p.after], [304, [rows[300]], [rows[300].replace('第300列說明', '改成的說明')]]);
  console.log('  600 rows, 100 suggestions: ' + Math.round(ms) + ' ms');
  assert(ms < 300, ms + ' ms');
});
test('closersFor: what a document leaves open, and nothing for what it closes', () => {
  const { closersFor } = require('../lib/review-balance.js');
  for (const [html, want] of [['<p>a < b <b>x</b> <a href="a>b">y</a> <!-- <b> --> <!--> <br/><img alt="<i>">', ''], ['<script>"<b>"</script><style>a<b{}</style><textarea><b></textarea>', ''], ['<svg/><svg><g/></svg>', ''],
    ['<a name=top>', '</a>'], ['<b><I>', '</i></b>'], ['<table><tr><td><b>', '</b></td></table>'], ['<!-- x', '-->'], ['<b><!--', '--></b>'], ['<textarea>x</texta', '</textarea>'], ['<script>a</b>', '</script>'],
    ['<div title="x>y', '">'], ['<select', '></select>'], ['<?php', '>'], ['</b><b>', '</b>']]) assert.strictEqual(closersFor(html), want, html);
});

test('a very long source, 2000 paragraphs beside a picture of 4 MB: one comment is placed in a moment', () => {
  const text = Array.from({ length: 2000 }, (_, i) => '第' + i + '段說明文字。').join('\n\n') + '\n\n![圖](data:image/png;base64,' + 'A'.repeat(4e6) + ')\n';
  const a = readDocument(text);
  const b = readDocument('前言\n\n' + text);
  const t0 = process.hrtime.bigint();
  const at = carrier(a, b)(a.text.indexOf('第999段'), 5);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.strictEqual(b.text.substr(at, 5), '第999段');
  console.log('  4 MB, 2000 paragraphs: ' + Math.round(ms) + ' ms');
  assert(ms < 1000, ms + ' ms');
});
test('closersFor, nonceScriptTags: a letter that grows when it is made small moves nothing', () => {
  const { closersFor } = require('../lib/review-balance.js');
  const { nonceScriptTags } = require('../lib/page-nonce.js');
  const far = 'İ'.repeat(40);
  assert.strictEqual(closersFor('<p>' + far + '</p>\n<p class="x">b</p>'), '');
  assert.strictEqual(closersFor('<p>' + far + '</p><B>x'), '</b>');
  assert.strictEqual(nonceScriptTags('<p>' + far + '</p><script>a<b</script><p>c</p>', 'N'), '<p>' + far + '</p><script nonce="N">a<b</script><p>c</p>');
});
test('import: taken back first, the comment itself later: the same in either order', () => {
  const at = '2027-01-05T00:00:00.000Z';
  const fromA = dataWith([comment('c3')], { removed: [{ id: 'c1', by: 'w1', date: at }] });
  const fromB = dataWith([comment('c1'), comment('c2', { by: 'w2' })]);
  const run = (...list) => list.reduce((s, d) => review.importData(s, d, 'spec').store, storeWith(P, []));
  const seen = (s) => [s.comments.map((c) => c.id).sort(), s.removed];
  assert.deepStrictEqual(seen(run(fromA, fromB)), [['c2', 'c3'], [{ id: 'c1', by: 'w1', date: at }]]);
  assert.deepStrictEqual(seen(run(fromB, fromA)), seen(run(fromA, fromB)));
  const only = dataWith([], { removed: [{ id: 'c1', by: 'w1', date: at }] });
  assert.deepStrictEqual([review.importData(storeWith(P, []), only, 'spec').noted, review.importData(run(only), only, 'spec').noted], [1, 0]);
  // somebody else's word for it is none, and does not stand in the way of the writer's
  const other = dataWith([], { removed: [{ id: 'c1', by: 'w9', date: at }] });
  assert.deepStrictEqual(seen(run(other, fromB))[0], ['c1', 'c2']);
  assert.deepStrictEqual(seen(run(fromA, other, fromB))[0], ['c2', 'c3']);
  // written anew after that
  const anew = dataWith([comment('c1', { edited: '2027-01-07T00:00:00.000Z' })]);
  assert.deepStrictEqual([seen(run(only, anew)), seen(run(anew, only))], [[['c1'], undefined], [['c1'], undefined]]);
});

console.log('review: ' + n + ' tests passed');
