'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const C = require('../lib/editor/wave-codec.js');
const S = require('../lib/editor/wave-store.js');

// ---------------------------------------------------------------------------
// fixtures
//
// SRC 是 brief 逐字給的那一份。GSRC 帶 group —— 這批的沉默 bug 全都住在「攤平的
// 顯示編號」與「容器路徑」不一致的那道縫裡，而沒有 group 的 fixture 上兩套編號
// 剛好重合，測不出來（wave-codec.test.js Task 3 fix round 2 的教訓）。所以除了
// brief 那一段之外，每一段都站在 GSRC 上。
// ---------------------------------------------------------------------------
const SRC = [
  '{ signal: [',
  '  { name: "clk",  wave: "p......" },   // 主時脈',
  "  { name: 'data', wave: 'x.34.5x', data: ['a','b','c'] },",
  ']}',
].join('\n');

const GSRC = [
  '{ signal: [',
  '  { name: "a", wave: "01" },   // lane a',
  '  ["grp",',
  '    { name: "b", wave: "01" },   // lane b',
  '    { name: "c", wave: "01" },   // lane c',
  '  ],',
  '  { name: "d", wave: "01" },   // lane d',
  ']}',
].join('\n');

// 比的是整棵樹的形狀，不是攤平的名字順序：插在 group 前面與插在 group 裡第一條
// lane 前面，攤平之後長得一模一樣。（copy 自 wave-codec.test.js 的同名 helper）
const laneShape = function (doc) {
  const walk = function (arr) {
    const out = [];
    for (const item of arr) {
      if (Array.isArray(item)) out.push(walk(item));
      else if (item !== null && typeof item === 'object') out.push(item.name);
      else out.push(item);
    }
    return out;
  };
  return walk(doc.signal);
};

const clone = function (doc) { return JSON.parse(JSON.stringify(doc)); };

// ---------------------------------------------------------------------------
// T1：brief 那一段，逐字。外加一條「patch 真的算過」的斷言——只回原文的 store
// 也能讓上面四行 isDirty 與那條註解斷言全綠，那樣的 fixture 等於沒測。
// ---------------------------------------------------------------------------
{
  const s = S.createStore(SRC);
  assert.strictEqual(s.isDirty(), false, '剛開的 store 不是髒的');
  s.apply('set-cell', (d) => C.setCell(d, 0, 2, '1'));
  assert.strictEqual(s.isDirty(), true);
  s.undo();
  assert.strictEqual(s.isDirty(), false, 'undo 回到原點就不再是髒的');
  s.redo();
  assert.strictEqual(s.isDirty(), true);

  const patch = s.toPatch();
  assert.strictEqual(patch.ok, true);
  assert.ok(patch.text.includes('// 主時脈'), '註解必須存活到 patch 產出');

  // 這一條才是 T1 的牙齒：改過的值必須真的寫進去，而且沿用原本的雙引號
  assert.ok(patch.text.includes('wave: "p.1p..."'),
    'patch 必須真的寫回改過的 wave。Got ' + JSON.stringify(patch.text));
  assert.strictEqual(C.parseSource(patch.text).doc.signal[0].wave, 'p.1p...');
  // 其餘位元組逐字不動
  assert.strictEqual(patch.text, SRC.replace('"p......"', '"p.1p..."'),
    '除了那一個值，整份來源必須逐字不動');
}

// ---------------------------------------------------------------------------
// T2：lane 編號是 codec 的攤平顯示順序。編號 2 是 group 裡的 c，naive 的
// ['signal',2] 指到的是 d —— 兩條都存在，所以指錯了不會有人拒絕。
// ---------------------------------------------------------------------------
{
  const s = S.createStore(GSRC);
  assert.strictEqual(s.apply('set-cell', (d) => C.setCell(d, 2, 1, 'x')), true,
    'apply 有改到東西時要回 true');
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, true, 'Got ' + JSON.stringify(patch));
  const back = C.parseSource(patch.text);
  assert.strictEqual(back.ok, true, 'patch 出來的文字必須還讀得回來');
  assert.strictEqual(back.doc.signal[1][2].wave, '0x', '改的必須是 group 裡的 c');
  assert.strictEqual(back.doc.signal[2].wave, '01', 'd 不准被碰');
  assert.strictEqual(back.doc.signal[1][1].wave, '01', 'b 不准被碰');
  assert.ok(patch.text.includes('// lane c') && patch.text.includes('// lane d'),
    '四條註解都要留著');
  assert.strictEqual(patch.text, GSRC.replace('{ name: "c", wave: "01" }',
    '{ name: "c", wave: "0x" }'), '其餘位元組逐字不動');
}

// ---------------------------------------------------------------------------
// T3：isDirty 比的是文件，不是堆疊。改走再改回來 —— 堆疊上有兩筆，文件卻跟原點
// 一模一樣，檔案寫回去會是同一份位元組，所以那不是髒的。
// 用 `doc !== baseDoc` 的實作在這裡會紅。
// ---------------------------------------------------------------------------
{
  const s = S.createStore(GSRC);
  s.apply('rename', (d) => C.renameLane(d, 1, 'Z'));
  assert.strictEqual(s.isDirty(), true);
  s.apply('rename', (d) => C.renameLane(d, 1, 'b'));
  assert.notStrictEqual(s.doc, C.parseSource(GSRC).doc, '確實是另一個物件');
  assert.strictEqual(s.isDirty(), false,
    '改走再改回來，文件跟原點等值，就不是髒的');
  assert.strictEqual(s.canUndo(), true, '而堆疊上確實還有兩筆可以 undo');

  const patch = s.toPatch();
  assert.strictEqual(patch.ok, true, 'Got ' + JSON.stringify(patch));
  assert.strictEqual(patch.text, GSRC, '沒有差異就不該有任何位元組被動到');

  s.undo();
  s.undo();
  assert.strictEqual(s.isDirty(), false);
  assert.strictEqual(s.canUndo(), false);
}

// ---------------------------------------------------------------------------
// T4：rename 的兩條 recipe。有 name 走 set，沒有 name 走 insert —— 這是 codec
// 唯一有分支的 recipe，挑錯邊會被拒絕（不會靜默寫錯），所以兩邊都要釘。
// ---------------------------------------------------------------------------
{
  const s = S.createStore(GSRC);
  s.apply('rename', (d) => C.renameLane(d, 2, 'C2'));
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, true, 'Got ' + JSON.stringify(patch));
  assert.deepStrictEqual(laneShape(C.parseSource(patch.text).doc), laneShape(s.doc),
    'rename：doc 與 patch 必須改到同一條 lane');
  assert.ok(patch.text.includes('// lane c'), '被改名那條旁邊的註解要留著');
}
{
  const NSRC = [
    '{ signal: [',
    '  { wave: "01" },   // spacer',
    '  ["grp",',
    '    { name: "b", wave: "01" },',
    '  ],',
    ']}',
  ].join('\n');
  const s = S.createStore(NSRC);
  s.apply('rename', (d) => C.renameLane(d, 0, 'S'));
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, true,
    '沒有 name 的 lane 要走 insert，不是 set。Got ' + JSON.stringify(patch));
  assert.ok(patch.text.includes('// spacer'), '整條 lane 沒有被重寫，註解還在');
  const back = C.parseSource(patch.text);
  assert.strictEqual(back.ok, true);
  assert.strictEqual(back.doc.signal[0].name, 'S');
  assert.strictEqual(back.doc.signal[0].wave, '01');
}
{
  // 欄位被拿掉 —— 走 codec 的 remove（member 層），不是把整條 lane 重寫
  const s = S.createStore(GSRC);
  s.apply('drop-name', (d) => {
    const next = clone(d);
    delete next.signal[1][1].name;
    return next;
  });
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, true, 'Got ' + JSON.stringify(patch));
  const back = C.parseSource(patch.text);
  assert.strictEqual(back.ok, true);
  assert.strictEqual('name' in back.doc.signal[1][1], false, 'name 必須真的不見');
  assert.strictEqual(back.doc.signal[1][1].wave, '01', '同一條 lane 的其他欄位不准動');
  assert.ok(patch.text.includes('// lane b'), '旁邊的註解要留著');
}

// ---------------------------------------------------------------------------
// T5：add 的 recipe。編號 1 = 插進 group 裡、在 b 前面；naive 的 ['signal',1]
// 會插在整個 group 前面，攤平之後看起來一樣，只有比樹形才看得出來。
// ---------------------------------------------------------------------------
{
  for (const k of [0, 1, 2, 3, 4]) {
    const s = S.createStore(GSRC);
    s.apply('add-lane', (d) => C.addLane(d, k, { name: 'N', wave: '00' }));
    const patch = s.toPatch();
    assert.strictEqual(patch.ok, true, 'add ' + k + ' Got ' + JSON.stringify(patch));
    assert.deepStrictEqual(laneShape(C.parseSource(patch.text).doc), laneShape(s.doc),
      'add ' + k + '：doc 與 patch 必須插在同一個位置');
    for (const note of ['// lane a', '// lane b', '// lane c', '// lane d']) {
      assert.ok(patch.text.includes(note), 'add ' + k + ' 之後 ' + note + ' 要還在');
    }
  }
}

// ---------------------------------------------------------------------------
// T6：remove 的 recipe，以及「group 被掏空就跟著走」。兩條 lane 分兩次刪，
// patch 這一側必須算出「刪掉整個 group」，不是留一個空殼在檔案裡。
// ---------------------------------------------------------------------------
{
  const s = S.createStore(GSRC);
  s.apply('remove-lane', (d) => C.removeLane(d, 1));
  const one = s.toPatch();
  assert.strictEqual(one.ok, true, 'Got ' + JSON.stringify(one));
  assert.deepStrictEqual(laneShape(C.parseSource(one.text).doc), laneShape(s.doc));
  assert.ok(one.text.includes('// lane c'), 'c 的註解要留著');
  assert.ok(!one.text.includes('// lane b'), 'b 的註解要跟著 b 走');

  s.apply('remove-lane', (d) => C.removeLane(d, 1));
  const both = s.toPatch();
  assert.strictEqual(both.ok, true, 'Got ' + JSON.stringify(both));
  assert.deepStrictEqual(laneShape(s.doc), ['a', 'd'], 'doc 這一側 group 已經沒了');
  assert.deepStrictEqual(laneShape(C.parseSource(both.text).doc), ['a', 'd'],
    '被掏空的 group 必須跟著最後一條 lane 一起消失');
  assert.ok(!both.text.includes('grp'), '空的 group 不准留在檔案裡');
  assert.ok(both.text.includes('// lane a') && both.text.includes('// lane d'));
}

// ---------------------------------------------------------------------------
// T7：move 的 recipe。搬進 group 裡，而且註解要跟著搬（remove + insert 做不到，
// 因為 insert 寫的是值，值不帶註解）。
// ---------------------------------------------------------------------------
{
  // [1,0] / [0,1] / [2,1] / [1,2] 是**相鄰對調**，而且跨 group 邊界：fix1 之前
  // 這四個全部靜默搬錯 lane（LIS 在相鄰對調上永遠有兩個等長解）。
  for (const pair of [[3, 1], [0, 3], [3, 0], [1, 0], [0, 1], [2, 1], [1, 2], [2, 3], [3, 2]]) {
    const s = S.createStore(GSRC);
    s.apply('move-lane', (d) => C.moveLane(d, pair[0], pair[1]));
    const patch = s.toPatch();
    assert.strictEqual(patch.ok, true,
      'move ' + pair + ' Got ' + JSON.stringify(patch));
    assert.deepStrictEqual(laneShape(C.parseSource(patch.text).doc), laneShape(s.doc),
      'move ' + pair + '：doc 與 patch 必須排出同一個順序');
    for (const note of ['// lane a', '// lane b', '// lane c', '// lane d']) {
      assert.ok(patch.text.includes(note), 'move ' + pair + ' 之後 ' + note + ' 要還在');
    }
  }
}

// ---------------------------------------------------------------------------
// T8：一次 patch 只表達得出一個 move。兩條 lane 都離開原本的相對順序時，
// 兩個 move 的目的地都算在同一份來源上，誰先落地沒有定義 —— 所以這裡拒絕，
// 用 codec 的拒絕形狀回報，而不是猜一個順序。
// ---------------------------------------------------------------------------
{
  const s = S.createStore(GSRC);
  s.apply('move-lane', (d) => C.moveLane(d, 0, 3));
  s.apply('move-lane', (d) => C.moveLane(d, 0, 3));
  assert.deepStrictEqual(laneShape(s.doc), [['grp', 'c'], 'd', 'a', 'b'],
    '先確認 fixture 真的把兩條 lane 都搬離原本的相對順序');
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, false, '兩個 move 必須被拒絕，不是猜一個順序');
  assert.strictEqual(typeof patch.reason, 'string');
  assert.ok(patch.reason.length > 0, '拒絕要說得出理由');
  assert.strictEqual(patch.text, undefined, '拒絕就不准附一份重寫過的文字');
}

// ---------------------------------------------------------------------------
// T9：codec 的拒絕原封不動往上傳。決定使用者答案的是 Task 7，不是 store；
// 這裡不准偷偷改寫整個區塊當作退路。
//
// fixture 要挑「codec 真的會拒絕」的那一種。第一版用的是把 name 從字串換成物件，
// 那個 codec 其實寫得出來（replace 看的是**舊**值是不是含物件），於是斷言永遠綠——
// 等於沒測。真正到得了的拒絕是：`data` 寫成跨行、裡面還有註解，而長度變了，
// 一格一格換不掉、整個換又會把那些註解重排掉。
// ---------------------------------------------------------------------------
{
  const DSRC = [
    '{ signal: [',
    '  { name: "a", wave: "2222", data: [',
    "      'A',   // first",
    "      'B',",
    "      'C',",
    "      'D',",
    '  ] },',
    ']}',
  ].join('\n');
  const s = S.createStore(DSRC);
  s.apply('delete-cycles', (d) => C.deleteCycles(d, 0, 1));
  assert.strictEqual(s.doc.signal[0].wave, '222');
  assert.deepStrictEqual(s.doc.signal[0].data, ['B', 'C', 'D'],
    '先確認 fixture 真的讓 data 的長度變了');
  assert.strictEqual(s.isDirty(), true);

  const patch = s.toPatch();
  assert.strictEqual(patch.ok, false, 'codec 拒絕的東西，store 不准說成功');
  assert.strictEqual(typeof patch.reason, 'string', '理由要原封不動帶上來');
  assert.ok(patch.rewroteRange && typeof patch.rewroteRange.start === 'number' &&
    typeof patch.rewroteRange.end === 'number',
    'rewroteRange 也要原封不動帶上來（Task 7 要拿它給使用者看）。Got ' +
    JSON.stringify(patch.rewroteRange));
  assert.strictEqual(patch.text, undefined, '不准有 fallback 的重寫文字');
  assert.ok(DSRC.slice(patch.rewroteRange.start, patch.rewroteRange.end).includes('// first'),
    'rewroteRange 要指到真的那一段，不是隨手填的數字');

  // 被拒絕之後 store 本身不准動：doc 還在，還是髒的，下次再問還是同一個拒絕
  assert.strictEqual(s.isDirty(), true);
  assert.strictEqual(s.toPatch().ok, false);
}
{
  // 另一種拒絕：值自己含著自己，沒有 WaveJSON 的拼法。store 不准自己去序列化。
  const s = S.createStore(GSRC);
  s.apply('hand', (d) => {
    const next = clone(d);
    next.signal[0].loop = next.signal[0];
    return next;
  });
  assert.strictEqual(s.isDirty(), true);
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, false, '寫不出來的值要拒絕，不是寫個空物件進去');
  assert.strictEqual(typeof patch.reason, 'string');
  assert.strictEqual(patch.text, undefined);
}

// ---------------------------------------------------------------------------
// T10：data。改一個 label 是逐格 set（陣列裡的註解與其他格的拼法都不准動）；
// 字串換成陣列是 codec 專門為它開的 replace。
// ---------------------------------------------------------------------------
{
  const s = S.createStore(SRC);
  s.apply('hand', (d) => {
    const next = clone(d);
    next.signal[1].data[1] = 'B';
    return next;
  });
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, true, 'Got ' + JSON.stringify(patch));
  assert.strictEqual(patch.text, SRC.replace("'b'", "'B'"),
    '只有那一格會變，連引號都沿用。Got ' + JSON.stringify(patch.text));
}
{
  const src = ['{ signal: [',
    '  { name: "a", wave: "03", data: "A",   // about data',
    '    phase: 0 },',
    ']}'].join('\n');
  const s = S.createStore(src);
  s.apply('set-cell', (d) => C.setCell(d, 0, 0, '2'));
  assert.deepStrictEqual(s.doc.signal[0].data, ['', 'A'],
    '先確認 fixture 真的逼出字串→陣列的換型');
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, true, '字串換陣列要走 replace。Got ' + JSON.stringify(patch));
  assert.ok(patch.text.includes('// about data'), 'data 旁邊的註解要留著');
  const back = C.parseSource(patch.text);
  assert.strictEqual(back.ok, true);
  assert.strictEqual(back.doc.signal[0].wave, '23');
  assert.deepStrictEqual(back.doc.signal[0].data, ['', 'A']);
  assert.strictEqual(back.doc.signal[0].phase, 0, 'phase 的位置與值都不准動');
}

// ---------------------------------------------------------------------------
// T11：堆疊本身。沒改到東西的 apply 不佔一格（否則使用者要按兩次 undo 才會動），
// 兩端也不准越界。
// ---------------------------------------------------------------------------
{
  const s = S.createStore(GSRC);
  assert.strictEqual(s.undo(), false, '原點上 undo 回 false');
  assert.strictEqual(s.redo(), false, '沒有東西可以 redo');

  assert.strictEqual(s.apply('set-cell', (d) => C.setCell(d, 99, 0, '1')), false,
    '超出範圍的 op：codec 回同一個 doc，store 要當作沒發生');
  assert.strictEqual(s.canUndo(), false, '沒改到東西就不准佔一格堆疊');
  assert.strictEqual(s.isDirty(), false);

  assert.strictEqual(s.apply('set-cell', (d) => C.setCell(d, 0, 1, 'x')), true);
  assert.strictEqual(s.undoName(), 'set-cell', 'op 的名字要留著給 Task 7 併批次用');
  assert.strictEqual(s.undo(), true);
  assert.strictEqual(s.redoName(), 'set-cell');
  assert.strictEqual(s.undo(), false);

  // undo 之後再 apply，被丟掉的那條 redo 不准復活
  assert.strictEqual(s.redo(), true);
  assert.strictEqual(s.undo(), true);
  s.apply('rename', (d) => C.renameLane(d, 0, 'A2'));
  assert.strictEqual(s.canRedo(), false, 'apply 之後 redo 這一支要被截掉');
  assert.strictEqual(s.doc.signal[0].name, 'A2');
  assert.strictEqual(s.doc.signal[0].wave, '01', '被截掉的那一步不准留在文件上');
}

// ---------------------------------------------------------------------------
// T12：讀不回來的來源。store 不丟例外，而且不准假裝乾淨地產出 patch。
// ---------------------------------------------------------------------------
{
  const s = S.createStore('{ signal: [ {name: } ] }');
  assert.strictEqual(s.ok, false, '壞掉的來源要說出來');
  assert.strictEqual(s.doc, null);
  assert.strictEqual(s.isDirty(), false);
  assert.strictEqual(s.apply('set-cell', (d) => C.setCell(d, 0, 0, '1')), false);
  assert.strictEqual(s.undo(), false);
  assert.strictEqual(s.redo(), false);
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, false, '讀不回來的來源不可能有最小 patch');
  assert.strictEqual(typeof patch.reason, 'string');
  assert.strictEqual(patch.text, undefined);
  // 這一格的 rewroteRange 是 null，而且是**刻意**的：沒有 span 表、也沒有任何一筆
  // edit，沒有東西可以框給使用者看；出問題的位置在 s.error.offset。
  assert.strictEqual(patch.rewroteRange, null);
  assert.strictEqual(typeof s.error.offset, 'number');
  assert.ok(s.error.message.length > 0);
}

// ---------------------------------------------------------------------------
// T13：跨 lane 的 op（加 cycle）—— group 裡的 lane 跟外面的一起變，一份 patch
// 裡四筆 set 互不重疊，四條註解全留。
// ---------------------------------------------------------------------------
{
  const s = S.createStore(GSRC);
  s.apply('insert-cycles', (d) => C.insertCycles(d, 1, 2));
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, true, 'Got ' + JSON.stringify(patch));
  const back = C.parseSource(patch.text);
  assert.strictEqual(back.ok, true);
  assert.strictEqual(back.doc.signal[0].wave, '0..1');
  assert.strictEqual(back.doc.signal[1][1].wave, '0..1', 'group 裡的也要一起變寬');
  assert.strictEqual(back.doc.signal[1][2].wave, '0..1');
  assert.strictEqual(back.doc.signal[2].wave, '0..1');
  for (const note of ['// lane a', '// lane b', '// lane c', '// lane d']) {
    assert.ok(patch.text.includes(note), note + ' 要還在');
  }
  assert.strictEqual(patch.text, GSRC.split('wave: "01"').join('wave: "0..1"'),
    '四條 lane 之外的位元組逐字不動');
}

// ---------------------------------------------------------------------------
// T14：group 的標題被改掉、同時又有結構性變動 —— codec 沒有任何 op 會這樣做，
// 只有手寫的 fn 到得了。到不了的事情要拒絕，不准靜默漏掉那次改名。
// ---------------------------------------------------------------------------
{
  const s = S.createStore(GSRC);
  s.apply('hand', (d) => {
    const next = clone(C.removeLane(d, 0));
    next.signal[0][0] = 'GRP';
    return next;
  });
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, false,
    '結構變動與 group 改名同時發生時要拒絕。Got ' + JSON.stringify(patch));
  assert.strictEqual(typeof patch.reason, 'string');
}

// ---------------------------------------------------------------------------
// T16：兩種操作疊在同一次存檔上。這四格是量出來的，不是想出來的：
// 結構性改動與別條 lane 的內容改動可以同一份 patch 寫回去；但是「同一條 lane
// 又搬又改」與「兩條新 lane 插在同一個位置」在同一份來源上沒有定義，由 codec
// 拒絕、store 原封不動往上傳。
// ---------------------------------------------------------------------------
{
  const s = S.createStore(GSRC);
  s.apply('add-lane', (d) => C.addLane(d, 1, { name: 'N', wave: '00' }));
  s.apply('set-cell', (d) => C.setCell(d, 0, 1, 'x'));
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, true, '加一條 lane 加上改別條的內容。Got ' + JSON.stringify(patch));
  const back = C.parseSource(patch.text);
  assert.deepStrictEqual(laneShape(back.doc), laneShape(s.doc));
  assert.strictEqual(back.doc.signal[0].wave, '0x');
  assert.ok(patch.text.includes('// lane b'), '新 lane 不准偷走鄰居的註解');
}
{
  const s = S.createStore(GSRC);
  s.apply('remove-lane', (d) => C.removeLane(d, 0));
  s.apply('set-cell', (d) => C.setCell(d, 2, 1, 'x'));
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, true, '刪一條 lane 加上改別條的內容。Got ' + JSON.stringify(patch));
  const back = C.parseSource(patch.text);
  assert.deepStrictEqual(laneShape(back.doc), laneShape(s.doc));
  assert.strictEqual(back.doc.signal[1].wave, '0x',
    '刪掉之後的編號 2 是 d —— 兩套編號在這裡會給出不同答案');
  assert.strictEqual(back.doc.signal[0][1].wave, '01');
}
{
  const s = S.createStore(GSRC);
  s.apply('move-lane', (d) => C.moveLane(d, 3, 1));
  s.apply('rename', (d) => C.renameLane(d, 1, 'D2'));
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, false,
    '同一條 lane 又搬又改：搬走的位元組裡就含著要改的那個值，不是局部替換');
  assert.strictEqual(typeof patch.reason, 'string');
  assert.strictEqual(patch.text, undefined);
}
{
  const s = S.createStore(GSRC);
  s.apply('add-lane', (d) => C.addLane(d, 1, { name: 'N1', wave: '00' }));
  s.apply('add-lane', (d) => C.addLane(d, 1, { name: 'N2', wave: '00' }));
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, false, '兩條新 lane 插在同一個位置，誰先誰後沒有定義');
  assert.strictEqual(typeof patch.reason, 'string');
  assert.strictEqual(patch.text, undefined);
}

// ---------------------------------------------------------------------------
// T17：把所有單一 move 掃過一遍。相鄰對調（t === f-1、t === f+1）是 lane list 上
// 最常見的手勢，而它在攤平的顯示順序上**永遠有兩個等長的解**——「把 f 往上搬一格」
// 與「把 f-1 往下搬一格」順序一模一樣、樹卻不一樣。只靠順序選不出來，所以 fix1
// 改成逐個候選驗證：把 patch 寫出來、讀回去，跟 doc 比。這一段把兩個 fixture 的
// 每一個有序對都釘住。
// ---------------------------------------------------------------------------
{
  const SIX = [
    '{ signal: [',
    '  { name: "a", wave: "01" },   // lane a',
    '  ["g1",',
    '    { name: "b", wave: "01" },   // lane b',
    '    { name: "c", wave: "01" },   // lane c',
    '  ],',
    '  { name: "d", wave: "01" },   // lane d',
    '  ["g2",',
    '    { name: "e", wave: "01" },   // lane e',
    '    { name: "f", wave: "01" },   // lane f',
    '  ],',
    ']}',
  ].join('\n');
  for (const fixture of [{ src: GSRC, n: 4, tag: 'GSRC' }, { src: SIX, n: 6, tag: 'SIX' }]) {
    for (let from = 0; from < fixture.n; from++) {
      for (let to = 0; to < fixture.n; to++) {
        if (from === to) continue;
        const tag = fixture.tag + ' move ' + from + '->' + to;
        const s = S.createStore(fixture.src);
        s.apply('move-lane', (d) => C.moveLane(d, from, to));
        const patch = s.toPatch();
        assert.strictEqual(patch.ok, true, tag + ' 必須寫得回去。Got ' + JSON.stringify(patch));
        const back = C.parseSource(patch.text);
        assert.strictEqual(back.ok, true, tag + ' 寫出來的文字必須讀得回來');
        assert.deepStrictEqual(laneShape(back.doc), laneShape(s.doc),
          tag + '：patch 讀回來的樹必須就是 doc 的樹');
        for (const note of ['// lane a', '// lane b', '// lane c', '// lane d']) {
          assert.ok(patch.text.includes(note), tag + ' 之後 ' + note + ' 要還在');
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// T18：一條 lane 被刪、另一條 lane 搬出同一個 group，兩件事合起來把 group 掏空。
// codec 的 move 只收「在**原文**裡就已經空掉」的容器，刪除那一側也只看得到自己那
// 一條，於是舊版會在檔案裡留下 `["g1",]` —— 正是集合式刪除要防的那個空殼。
// 現在「誰離開了容器」是從整份計畫算的；而這個組合沒有單一份 patch 寫得出來
// （group 的位元組範圍含著要搬走的那條 lane），所以誠實拒絕，不是掉一個殼。
// ---------------------------------------------------------------------------
{
  const ESRC = [
    '{ signal: [',
    '  { name: "a", wave: "01" },   // lane a',
    '  ["g1",',
    '    { name: "b", wave: "01" },   // lane b',
    '    { name: "c", wave: "01" },   // lane c',
    '  ],',
    '  { name: "d", wave: "01" },   // lane d',
    ']}',
  ].join('\n');
  const s = S.createStore(ESRC);
  s.apply('remove-lane', (d) => C.removeLane(d, 2));   // 刪掉 c
  s.apply('move-lane', (d) => C.moveLane(d, 1, 2));    // 把 b 拖到最後
  assert.deepStrictEqual(laneShape(s.doc), ['a', 'd', 'b'],
    '先確認 fixture：doc 這一側 g1 已經整個不見了');
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, false,
    '刪除與搬移聯手掏空的 group，不准留殼、也不准假裝成功。Got ' + JSON.stringify(patch));
  assert.strictEqual(patch.text, undefined, '拒絕就不准附文字');
  assert.strictEqual(typeof patch.reason, 'string');
  assert.ok(patch.reason.includes('deletion and a drag'),
    '這一種要由 store 自己說清楚是哪兩件事撞在一起，不是退回 codec 的「範圍重疊」。' +
    'Got ' + JSON.stringify(patch.reason));
  assert.ok(patch.rewroteRange && typeof patch.rewroteRange.start === 'number',
    '要給呼叫端一段可以框起來給使用者看的範圍');

  // 單獨搬出去、group 因此空掉的那一種**必須照樣寫得出來**（codec 的 move 本來就
  // 收這一種），不可以被上面那條規則誤殺
  const one = S.createStore([
    '{ signal: [',
    '  { name: "a", wave: "01" },   // lane a',
    '  ["solo",',
    '    { name: "b", wave: "01" },   // lane b',
    '  ],',
    '  { name: "d", wave: "01" },   // lane d',
    ']}',
  ].join('\n'));
  one.apply('move-lane', (d) => C.moveLane(d, 1, 2));
  const p2 = one.toPatch();
  assert.strictEqual(p2.ok, true, '只有 move 掏空的 group 要照樣寫得回去。Got ' +
    JSON.stringify(p2));
  assert.deepStrictEqual(laneShape(C.parseSource(p2.text).doc), laneShape(one.doc));
  assert.ok(!p2.text.includes('solo'), '空掉的 group 連標題一起走');
  assert.ok(p2.text.includes('// lane b'), 'move 要把註解一起帶走');
}

// ---------------------------------------------------------------------------
// T19：交出去的文件是唯讀的。堆疊最底下那一份就是 baseDoc 本人，直接寫進去會
// 同時改掉「現況」與「原點」，於是 isDirty() 說不髒、patch 逐字等於原文——編輯
// 靜默蒸發。凍起來，讓它在犯錯的當下大聲壞掉。
// ---------------------------------------------------------------------------
{
  const s = S.createStore(GSRC);
  assert.strictEqual(Object.isFrozen(s.doc), true, 'doc 必須凍住');
  assert.strictEqual(Object.isFrozen(s.doc.signal), true, 'signal 也要凍住');
  assert.strictEqual(Object.isFrozen(s.doc.signal[1]), true, 'group 也要凍住');
  assert.strictEqual(Object.isFrozen(s.doc.signal[1][1]), true, 'group 裡的 lane 也要凍住');
  assert.throws(() => { s.doc.signal[0].name = 'HACKED'; }, TypeError,
    '寫進交出去的文件要當場丟，不是靜默蒸發');
  assert.strictEqual(s.doc.signal[0].name, 'a');
  assert.strictEqual(s.isDirty(), false);
  assert.strictEqual(s.toPatch().text, GSRC);

  // apply 之後那一份也一樣（含 data 陣列這種可變的葉子）
  s.apply('set-cell', (d) => C.setCell(d, 0, 1, 'x'));
  assert.strictEqual(Object.isFrozen(s.doc), true);
  assert.throws(() => { s.doc.signal[0].wave = 'zz'; }, TypeError);
  const t = S.createStore(SRC);
  assert.strictEqual(Object.isFrozen(t.doc.signal[1].data), true, 'data 陣列也要凍住');
  assert.throws(() => { t.doc.signal[1].data.push('d'); }, TypeError);
}

// ---------------------------------------------------------------------------
// T20：apply 收到的東西要像一份 WaveJSON 文件。`{}` 與 `[]` 不是 null、也不是
// 純量，舊版會收下、佔一格堆疊，然後 toPatch() 回一個 ok:true、把整個 block
// 清成 `{ }` 的 patch——對一個以「寧可拒絕也不重寫」為原則的層來說是最壞的形狀。
// ---------------------------------------------------------------------------
{
  for (const junk of [{}, [], { signal: 'nope' }, { signal: null }]) {
    const s = S.createStore(GSRC);
    assert.strictEqual(s.apply('junk', () => junk), false,
      '不像文件的東西不准進堆疊：' + JSON.stringify(junk));
    assert.strictEqual(s.canUndo(), false);
    assert.strictEqual(s.isDirty(), false);
    assert.strictEqual(s.toPatch().text, GSRC);
  }
  // 而原本就沒有 signal 的來源，照樣編輯得動（不是把「有 signal」當成硬性條件）
  const nosig = S.createStore('{ head: { text: "hi" } }');
  assert.strictEqual(nosig.ok, true);
  assert.strictEqual(nosig.apply('hand', (d) => {
    const next = clone(d);
    next.head.text = 'bye';
    return next;
  }), true);
  const p = nosig.toPatch();
  assert.strictEqual(p.ok, true, 'Got ' + JSON.stringify(p));
  assert.strictEqual(p.text, '{ head: { text: "bye" } }');
}

// ---------------------------------------------------------------------------
// T21：apply 的 callback 丟例外時，例外往上走（呼叫端自己的 bug 不該被吞掉），
// 而 store 自己一格都不動。Task 7 要知道這條合約，所以釘住它。
// ---------------------------------------------------------------------------
{
  const s = S.createStore(GSRC);
  s.apply('rename', (d) => C.renameLane(d, 0, 'A2'));
  const before = s.doc;
  assert.throws(() => {
    s.apply('boom', () => { throw new Error('boom'); });
  }, /boom/, '例外要往上傳，不是變成一個安靜的 false');
  assert.strictEqual(s.doc, before, '丟完之後文件必須是同一個物件');
  assert.strictEqual(s.canUndo(), true);
  assert.strictEqual(s.canRedo(), false, '丟掉的那一步不准佔一格');
  assert.strictEqual(s.undoName(), 'rename');
  assert.strictEqual(s.toPatch().ok, true);
}

// ---------------------------------------------------------------------------
// T22：store 自己的拒絕也要帶得出可以給使用者看的範圍，而 codec 的拒絕理由必須
// 逐字就是 codec 說的那一句（控制器的裁示是「原封不動」，不是「意思到了」）。
// ---------------------------------------------------------------------------
{
  const s = S.createStore(GSRC);
  s.apply('move-lane', (d) => C.moveLane(d, 0, 3));
  s.apply('move-lane', (d) => C.moveLane(d, 0, 3));
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, false);
  assert.ok(patch.rewroteRange, '兩個 move 的拒絕要有範圍');
  const r = patch.rewroteRange;
  assert.ok(typeof r.start === 'number' && typeof r.end === 'number' && r.end > r.start);
  assert.ok(GSRC.slice(r.start, r.end).includes('lane a'),
    '範圍要真的框住被拖的那幾條 lane。Got ' + JSON.stringify(GSRC.slice(r.start, r.end)));
  assert.ok(patch.reason.includes('more than one lane'),
    '理由要說出是「不只一條 lane 要搬」，不是最後那道網的通用訊息。Got ' +
    JSON.stringify(patch.reason));
}
{
  const s = S.createStore(GSRC);
  s.apply('hand', (d) => {
    const next = clone(d);
    next.signal[0].loop = next.signal[0];
    return next;
  });
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, false);
  // 逐字比對 codec 自己會說的那一句
  const r = C.parseSource(GSRC);
  const direct = C.patchSource(GSRC, r, [{
    op: 'insert', path: ['signal', 0, 'loop'], value: (function () {
      const o = { name: 'a' }; o.self = o; return o;
    }()),
  }]);
  assert.strictEqual(direct.ok, false);
  assert.strictEqual(patch.reason, direct.reason,
    'codec 的理由必須原封不動，不准換成自己的說法');
}

// ---------------------------------------------------------------------------
// T23：最後一道網 —— 計畫寫出來、讀回去，跟 doc 不一樣就拒絕。
// 手寫的 fn 可以做出結構性改動（這裡是把 group 拆掉、lane 留著），而計畫器只會
// 產生「刪 lane／一個 move／插 lane／存活 lane 的欄位 diff」，表達不出來。
// 舊版對這一種是 ok:true 而 group 原封不動留在檔案裡。
// ---------------------------------------------------------------------------
{
  const s = S.createStore(GSRC);
  s.apply('dissolve', (d) => {
    const next = clone(C.removeLane(d, 3));
    next.signal = [next.signal[0], next.signal[1][1], next.signal[1][2]];
    return next;
  });
  assert.deepStrictEqual(laneShape(s.doc), ['a', 'b', 'c'], '先確認 fixture：group 被拆掉了');
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, false,
    'group 被手動拆掉時要拒絕，不是把 group 原封不動留在檔案裡。Got ' +
    JSON.stringify(patch));
  assert.strictEqual(patch.text, undefined);
  assert.ok(patch.rewroteRange && typeof patch.rewroteRange.start === 'number');
}

// ---------------------------------------------------------------------------
// T24：凍結只有在 strict mode 下才會丟。這個模組自己是 strict，但寫進 store.doc 的
// 那一行在**呼叫端**的檔案裡，所以有牙齒的是呼叫端的 'use strict'。今天帶著這個
// 模組進瀏覽器的是 client.js（第一行就是 prologue），而 server.js 是原樣內嵌它。
// 實測（本 session，non-strict 探針）：對凍住的文件寫五次，四次是**靜默**的，只有
// push 會丟——也就是說這個前提一旦破掉，F3 的症狀會原封不動回來，只是不再連 baseline
// 一起壞掉，所以更難發現。把前提釘住。
// ---------------------------------------------------------------------------
{
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', f), 'utf8');
  // prologue 的定義是「檔案的第一個 statement」，兩種引號都算數
  const prologue = (text) => /^(?:'use strict';|"use strict";)/.test(text);
  const pageFiles = require('../lib/editor/page/index.js').PAGE_PARTS.map((p) => 'page/' + p.name);
  for (const f of ['client.js', 'wave-store.js', 'wave-codec.js'].concat(pageFiles)) {
    assert.strictEqual(prologue(read(f)), true,
      f + ' 的第一件事必須是 strict prologue（凍結的牙齒靠它）');
  }
  // server 把 client 原樣塞進 <script>，中間不准夾任何東西——夾了就不是 prologue 了。
  // v3.22.1 起標籤帶 CSP 的 nonce 屬性（`${N}`，只是屬性），標籤的 `>` 之後仍然緊接 client。
  assert.ok(read('server.js').includes('<script${N}>${clientJs}</script>'),
    'client.js 必須原樣內嵌，prologue 才會留在最前面');
  assert.ok(read('server.js').includes("const N = nonceAttr(nonce);"), 'N 是 nonce 屬性');

  // 守衛自己的牙齒：這幾種「看起來有 strict、其實不是 prologue」都必須被抓到
  for (const bite of ['/* md2doc */\n\'use strict\';\n',
    '(function () {\n\'use strict\';\n',
    '\n\'use strict\';',
    'const x = 1;\n\'use strict\';']) {
    assert.strictEqual(prologue(bite), false, '守衛必須抓到 ' + JSON.stringify(bite));
  }
  // 而兩種引號的真 prologue 都不准誤傷
  assert.strictEqual(prologue("'use strict';\nconst x = 1;"), true);
  assert.strictEqual(prologue('"use strict";\nconst x = 1;'), true);
}

// ---------------------------------------------------------------------------
// T25：凍結不准蔓延到呼叫端還握著的物件。手寫的 fn 可能把一個重複使用的 lane 範本
// 或剪貼簿的一列直接放進文件裡；如果那個物件被就地凍住，呼叫端下一次 push 會在離
// 現場很遠的地方丟。所以是 copy-on-accept：沒凍住的節點抄一份、凍我們自己的那份，
// 已經凍住的（＝上一版文件裡的）照原樣共用，結構共享與 lane 的物件識別都不受影響。
// ---------------------------------------------------------------------------
{
  const s = S.createStore(GSRC);
  const before = s.doc;
  const clipboard = ['A', 'B'];
  const template = { name: 'T', wave: '23', data: clipboard };
  assert.strictEqual(s.apply('hand', (d) => ({ signal: d.signal.concat([template]) })), true);

  assert.strictEqual(Object.isFrozen(template), false, '交進來的物件不准被凍住');
  assert.strictEqual(Object.isFrozen(clipboard), false, '連裡面的陣列也不准');
  clipboard.push('C');          // 不准丟
  template.name = 'T2';         // 不准丟
  assert.deepStrictEqual(clipboard, ['A', 'B', 'C']);

  const lane = s.doc.signal[s.doc.signal.length - 1];
  assert.notStrictEqual(lane, template, 'store 拿的是自己的副本');
  assert.strictEqual(lane.name, 'T', '呼叫端後來改自己的物件，改不到 store 裡');
  assert.deepStrictEqual(lane.data, ['A', 'B'], 'data 也是自己的副本');
  assert.strictEqual(Object.isFrozen(lane), true);
  assert.strictEqual(Object.isFrozen(lane.data), true);

  // 而沒被碰過的 lane 仍然是**同一個物件**——抄的是新的那些，不是整份文件
  assert.strictEqual(s.doc.signal[0], before.signal[0], '沒動到的 lane 必須原樣共用');
  assert.strictEqual(s.doc.signal[1], before.signal[1], 'group 也是');
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, true, 'Got ' + JSON.stringify(patch));
  assert.ok(patch.text.includes('name: "T"'));

  // 抄的是**結構**不是樹：同一個節點被指到兩次，抄完還是同一個節點（含自己指到自己
  // 的那種——T9/T22 靠它，codec 才會說「這個值含著自己」而不是說「太深了」）
  const shared = ['S'];
  const two = S.createStore(GSRC);
  two.apply('hand', (d) => ({
    signal: d.signal.concat([{ name: 'P', wave: '3', data: shared },
      { name: 'Q', wave: '3', data: shared }]),
  }));
  const lanes = two.doc.signal;
  assert.strictEqual(lanes[lanes.length - 1].data, lanes[lanes.length - 2].data,
    '被指到兩次的節點，抄完還是同一個');
  assert.strictEqual(Object.isFrozen(shared), false, '而呼叫端那一份還是活的');
}

// ---------------------------------------------------------------------------
// T26：兩個候選都重現得出來時，它們必須是**同一份文字**——否則「取第一個」就變成
// 一個沒有人看得到的偏好（T17 比的是樹與註解有沒有活著，比不出註解落在哪一行）。
// 候選是用 codec 直接手搭的，所以 codec 哪天讓兩種寫法的註解落點不一樣，這裡會紅。
// ---------------------------------------------------------------------------
{
  const CSRC = [
    '{ signal: [',
    '  { name: "a", wave: "01" },   // lane a',
    '  { name: "b", wave: "01" },   // lane b',
    '  ["grp",',
    '    { name: "c", wave: "01" },   // lane c',
    '    { name: "d", wave: "01" },   // lane d',
    '    { name: "x", wave: "01" },   // lane x',
    '  ],',
    '  { name: "e", wave: "01" },   // lane e',
    ']}',
  ].join('\n');
  // 每一行上「名字 → 同一行的註解」的對應，用來檢查註解有沒有跟著它的 lane 走
  const notes = function (text) {
    const out = {};
    for (const line of text.split('\n')) {
      const m = /name:\s*"([^"]+)"/.exec(line);
      const c = /\/\/\s*(.+)$/.exec(line);
      if (m) out[m[1]] = c === null ? null : c[1].trim();
    }
    return out;
  };
  const want = notes(CSRC);
  const r0 = C.parseSource(CSRC);
  const n = C.lanePaths(r0.doc).length;
  let bothReproduced = 0;
  for (let f = 0; f + 1 < n; f++) {
    const s = S.createStore(CSRC);
    s.apply('mv', (d) => C.moveLane(d, f, f + 1));
    const patch = s.toPatch();
    assert.strictEqual(patch.ok, true, 'pair ' + f + ' Got ' + JSON.stringify(patch));
    assert.deepStrictEqual(notes(patch.text), want,
      'pair ' + f + '：每一條註解都要留在它自己那條 lane 的那一行');

    // 手搭兩個候選：「上面那條被拖下來」與「下面那條被拖上去」
    const r = C.parseSource(CSRC);
    const shape = (t) => JSON.stringify(C.parseSource(t).doc);
    const built = [
      C.patchSource(CSRC, r, [{ op: 'move', path: C.lanePath(r.doc, f),
        to: C.laneInsertPath(r.doc, f + 2) }]),
      C.patchSource(CSRC, r, [{ op: 'move', path: C.lanePath(r.doc, f + 1),
        to: C.laneInsertPath(r.doc, f) }]),
    ];
    const good = built.filter(function (b) {
      return b.ok === true && shape(b.text) === JSON.stringify(s.doc);
    });
    assert.ok(good.length >= 1, 'pair ' + f + '：至少要有一個候選重現得出 doc');
    assert.strictEqual(patch.text, good[0].text,
      'pair ' + f + '：store 交出來的必須就是重現得出 doc 的那個候選');
    if (good.length === 2) {
      bothReproduced++;
      assert.strictEqual(good[0].text, good[1].text,
        'pair ' + f + '：兩個候選都重現得出來時，它們必須逐字相同——不然「取第一個」' +
        '就是一個沒人看得到的偏好');
    }
  }
  assert.ok(bothReproduced >= 1,
    '這個 fixture 必須真的含有「兩個候選都成立」的那一格，否則上面那條斷言是空的。' +
    'Got ' + bothReproduced);
}

// ---------------------------------------------------------------------------
// T27：拒絕的話要對得起使用者做過的事。相鄰對調有兩個讀法，兩個都寫不出來的時候，
// 贏的那個拒絕**可能**在描述使用者沒做過的那個拖曳——所以訊息要先說「這個重排有
// 不只一個讀法」，再說被拒絕的那個讀法為什麼不行。只有一個讀法時不准加這句。
// ---------------------------------------------------------------------------
{
  // 兩個候選：刪掉 c、把 b 拖到最後（「d 被拖到中間」同樣解釋得了這個順序）
  const ESRC = [
    '{ signal: [',
    '  { name: "a", wave: "01" },   // lane a',
    '  ["g1",',
    '    { name: "b", wave: "01" },   // lane b',
    '    { name: "c", wave: "01" },   // lane c',
    '  ],',
    '  { name: "d", wave: "01" },   // lane d',
    ']}',
  ].join('\n');
  const s = S.createStore(ESRC);
  s.apply('remove-lane', (d) => C.removeLane(d, 2));
  s.apply('move-lane', (d) => C.moveLane(d, 1, 2));
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, false);
  assert.ok(patch.reason.includes('more than one reading'),
    '有兩個讀法時要先說出來。Got ' + JSON.stringify(patch.reason));
  assert.ok(patch.reason.includes('deletion and a drag'),
    '而且還是要說出被拒絕的那個讀法為什麼不行');

  // 只有一個讀法的同一種衝突：訊息不准假裝有歧義
  const LSRC = [
    '{ signal: [',
    '  { name: "a", wave: "01" },   // lane a',
    '  ["g1",',
    '    { name: "b", wave: "01" },   // lane b',
    '    { name: "c", wave: "01" },   // lane c',
    '  ],',
    '  { name: "d", wave: "01" },   // lane d',
    '  { name: "e", wave: "01" },   // lane e',
    ']}',
  ].join('\n');
  const one = S.createStore(LSRC);
  one.apply('remove-lane', (d) => C.removeLane(d, 2));
  one.apply('move-lane', (d) => C.moveLane(d, 1, 3));
  assert.deepStrictEqual(laneShape(one.doc), ['a', 'd', 'e', 'b'],
    '先確認 fixture：只有「b 被拖到最後」解釋得了這個順序');
  const p2 = one.toPatch();
  assert.strictEqual(p2.ok, false);
  assert.ok(p2.reason.includes('deletion and a drag'));
  assert.ok(!p2.reason.includes('more than one reading'),
    '只有一個讀法時不准說有歧義。Got ' + JSON.stringify(p2.reason));
}

// ---------------------------------------------------------------------------
// T28：巢狀有多深才會撞到天花板——量出來釘住。61 層還存得起來，62 層在 parseSource
// 就被擋下，所以 store 自己那條「太深」的拒絕從任何**讀得回來的**來源都到不了；
// fix2 把那條死碼刪掉，這一格是它的依據，將來 codec 的天花板動了這裡會紅。
// ---------------------------------------------------------------------------
{
  const deep = (n) => '{ signal: [\n  { name: "a", wave: "01", deep: ' +
    '['.repeat(n) + '1' + ']'.repeat(n) + ' },\n]}';
  const s = S.createStore(deep(61));
  assert.strictEqual(s.ok, true, '61 層必須讀得回來');
  s.apply('set-cell', (d) => C.setCell(d, 0, 1, 'x'));
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, true, '61 層必須存得起來。Got ' + JSON.stringify(patch));
  assert.ok(patch.text.includes('wave: "0x"'));
  const tooDeep = S.createStore(deep(62));
  assert.strictEqual(tooDeep.ok, false, '62 層在 parseSource 就被擋下');
  assert.strictEqual(tooDeep.toPatch().ok, false);
}

// ---------------------------------------------------------------------------
// T29：history 上限 200。`history.length === 200` 只是代理指標；真正要釘住的是
// 「退場的是最舊的那些、游標 at 跟著退場筆數一起往下移、canUndo 剛好在保留窗口的
// 底部變 false、redo 沒有被上限的裁剪誤傷」。用 apply 回傳的 store.doc 物件本身
// （frozen，之後絕不重建）當身分證——undo/redo 回到同一格會拿回同一個物件參考，
// 比對 opName 字串更硬。
//
// 邊界本身（第 199／200／201 步的轉折）跟穩態（再往後很多步）都要各自釘一次，
// 不能只測其中一邊——199 步時上限還沒碰到、200 步時第一筆（base）剛好被擠掉、
// 201 步時連 apply #1 的結果也被擠掉，這三格答案不一樣。
// ---------------------------------------------------------------------------
{
  const s = S.createStore(SRC);
  const docs = [s.doc]; // docs[0] = base（apply 之前的原始文件）

  // 走到 i 步之後，保留窗口最舊那一格的「概念編號」——base 之後推 i 步、上限
  // 200，退場規則是超過就從最前面丟一格，所以底部 = max(0, i - 199)。
  const floorOf = (i) => Math.max(0, i - 199);

  // 從目前位置一路 undo 到底，確認拿到的正是 docs[expectedFloor] 那個物件，
  // canUndo 剛好在那裡變 false，然後原路 redo 回頂端，確認拿回 docs[expectedTop]、
  // canRedo 剛好在那裡變 false。往返之後游標位置不變，不影響外層繼續 apply。
  const checkWindow = (expectedTop, expectedFloor, label) => {
    assert.strictEqual(s.doc, docs[expectedTop], label + '：目前應該站在第 ' +
      expectedTop + ' 步的文件上');
    let undone = 0;
    while (s.canUndo()) { s.undo(); undone++; }
    assert.strictEqual(s.doc, docs[expectedFloor], label + '：退到底應該是第 ' +
      expectedFloor + ' 步的文件（不是更舊的），Got 第幾步 = ' +
      docs.indexOf(s.doc));
    assert.strictEqual(s.canUndo(), false, label + '：保留窗口底部 canUndo 必須是 false');
    let redone = 0;
    while (s.canRedo()) { s.redo(); redone++; }
    assert.strictEqual(redone, undone, label + '：redo 步數必須跟 undo 步數對稱');
    assert.strictEqual(s.doc, docs[expectedTop], label + '：redo 回頂端必須拿回同一個物件');
    assert.strictEqual(s.canRedo(), false, label + '：頂端 canRedo 必須是 false');
  };

  for (let i = 1; i <= 199; i++) {
    const ch = i % 2 === 0 ? '1' : '0';
    assert.strictEqual(s.apply('step' + i, (d) => C.setCell(d, 0, 1, ch)), true);
    docs.push(s.doc);
  }
  // 199 步：base + 199 筆 = 200 筆，剛好頂到上限，還沒有任何一筆被擠掉。
  checkWindow(199, 0, '199 步（頂到上限，還沒退場）');

  {
    const ch = 200 % 2 === 0 ? '1' : '0';
    assert.strictEqual(s.apply('step200', (d) => C.setCell(d, 0, 1, ch)), true);
    docs.push(s.doc);
  }
  // 200 步：base 被擠掉，最舊的變成 apply #1 的結果。這是轉折本身。
  checkWindow(200, 1, '200 步（base 剛被擠掉）');

  {
    const ch = 201 % 2 === 0 ? '1' : '0';
    assert.strictEqual(s.apply('step201', (d) => C.setCell(d, 0, 1, ch)), true);
    docs.push(s.doc);
  }
  // 201 步：連 apply #1 的結果都被擠掉了，底部往前挪到 #2。
  checkWindow(201, 2, '201 步（apply #1 也被擠掉）');

  for (let i = 202; i <= 250; i++) {
    const ch = i % 2 === 0 ? '1' : '0';
    assert.strictEqual(s.apply('step' + i, (d) => C.setCell(d, 0, 1, ch)), true);
    docs.push(s.doc);
  }
  // 穩態：不只測轉折那一下，再往後推很多步，上限要一直守住、底部要一直跟著挪。
  checkWindow(250, 51, '250 步（穩態，遠超過上限）');

  // ---- redo 不能被上限的裁剪誤傷 -----------------------------------------
  //
  // 上限裁剪（從前面 shift 掉最舊一筆）跟既有的 redo-tail 裁剪（apply 時
  // `history.length = at + 1` 從後面砍掉還沒被蓋掉的重做分支）動的是陣列的
  // 兩端，理論上不會互相干擾——這裡直接量出來：站在頂端往回 undo 5 步、留一段
  // 合法的 redo 分支，開一個新分支（這會砍掉那 5 筆），確認新分支正常成立，而且
  // 保留窗口的底部（#51，同上）完全沒被這次「未觸發上限」的 push 動到。
  for (let k = 0; k < 5; k++) s.undo();
  assert.strictEqual(s.redoName(), 'step246', '分岔前，redo 名字必須是被留在原地的那一步');
  const beforeBranch = s.doc;
  assert.strictEqual(s.apply('branch', (d) => C.setCell(d, 0, 1, '|')), true);
  const branchTop = s.doc;
  assert.notStrictEqual(branchTop, beforeBranch, '新分支必須是一份新文件');
  assert.strictEqual(s.canRedo(), false, '開新分支之後，舊的 redo 尾巴必須不見');
  assert.strictEqual(s.redoName(), null);
  // 這次 push 沒有頂到上限（砍尾巴讓陣列長度遠低於 200），所以底部應該完全沒動。
  let undoneAfterBranch = 0;
  while (s.canUndo()) { s.undo(); undoneAfterBranch++; }
  assert.strictEqual(s.doc, docs[51], '未觸發上限的分支不該動到保留窗口的底部');

  // 再把游標放回分支頂端，確認拿回的正是分支自己那份文件，不是被裁掉的舊尾巴。
  for (let k = 0; k < undoneAfterBranch; k++) s.redo();
  assert.strictEqual(s.doc, branchTop, 'redo 回頂端必須是分支自己那份文件');

  // 從分支再繼續推過 200 筆，確認上限的裁剪不會因為中途分岔過就認錯「最新」。
  for (let i = 1; i <= 250; i++) {
    const ch = i % 2 === 0 ? '1' : '0';
    assert.strictEqual(s.apply('after-branch-' + i, (d) => C.setCell(d, 0, 2, ch)), true);
  }
  const afterBranchTop = s.doc;
  let count = 0;
  while (s.canUndo()) { s.undo(); count++; }
  assert.strictEqual(count, 199, '分岔過的 history 一樣要守住 200 筆的上限（199 次 undo 到底）');
  assert.strictEqual(s.canUndo(), false);
  while (s.canRedo()) s.redo();
  assert.strictEqual(s.doc, afterBranchTop, '分岔過的 history 一樣要能完整 redo 回頂端');
}

// ---------------------------------------------------------------------------
// T30：v3.6.0 Task 13 fix round 1（Critical 1）—— 同一個物件在同一個 session 裡
// 拿到兩個新欄位，兩次都要 toPatch() ok。`toPatch()` 永遠是拿 SESSION 一開始
// 的原始文字去比對現在的 doc（不是逐手勢累計），所以「兩個新欄位」不必是同一個
// gesture 打進去的——分兩次 apply、中間夾別的動作，一樣會撞到同一個 bug：舊版
// `diffMembers` 對每一個新 key 各自推一條 `insert` edit，而兩條 edit 都是對著
// 「這個物件目前最後一個既有成員」算插入點，兩個 edit 誰都看不到誰，於是落在
// 同一個 offset 上，被 patchSource 自己的「兩個 edit 落在同一個地方」防呆擋下
// 來——不是間歇性的，是每一次都會，因為根源不是隨機的 race，是同一個 anchor。
//
// Lane 面板的 period/phase 是這個 bug 第一個會被使用者摸到的入口，但六個尺規
// 欄位（head/foot 的 tick/tock/every）走的是同一條 `diffMembers`，一樣中招
// ——所以下面兩段都測：lane pair 與 ruler pair，外加一段三個新欄位一次疊上去
// 確認不是只修了「剛好兩個」這個特例。
// ---------------------------------------------------------------------------
{
  // lane pair：period 再 phase，兩次個別 apply，兩次都要 ok。
  const s = S.createStore(GSRC);
  assert.strictEqual(s.apply('set period', (d) => C.setLaneField(d, 0, 'period', 2)), true);
  const afterPeriod = s.toPatch();
  assert.strictEqual(afterPeriod.ok, true,
    'T30：只加一個新欄位必須 ok（這條本來就沒壞，先確認沒被新程式改壞）。Got ' +
    JSON.stringify(afterPeriod));
  assert.strictEqual(s.apply('set phase', (d) => C.setLaneField(d, 0, 'phase', 3)), true);
  const afterPhase = s.toPatch();
  assert.strictEqual(afterPhase.ok, true,
    'T30：Critical 1 —— 同一條 lane 先 period 後 phase，第二次 toPatch 必須還是 ok。Got ' +
    JSON.stringify(afterPhase));
  const back = C.parseSource(afterPhase.text);
  assert.strictEqual(back.ok, true, 'T30：patch 出來的文字必須讀得回來');
  assert.strictEqual(back.doc.signal[0].period, 2, 'T30：period 必須真的寫回');
  assert.strictEqual(back.doc.signal[0].phase, 3, 'T30：phase 必須真的寫回');
  assert.strictEqual(typeof back.doc.signal[0].period, 'number',
    'T30：period 必須是數字，不是字串（wave-geometry 的 typeof 閘門只認數字）');
  assert.strictEqual(typeof back.doc.signal[0].phase, 'number', 'T30：phase 同理');
}
{
  // ruler pair：head.tick 再 head.every，兩個都是 head 這個已存在物件的新欄位。
  const HSRC = [
    '{ head: { text: "T" }, signal: [',
    '  { name: "a", wave: "01" },',
    ']}',
  ].join('\n');
  const s = S.createStore(HSRC);
  assert.strictEqual(
    s.apply('set head.tick', (d) => C.setBannerField(d, 'head', 'tick', '3')), true);
  assert.strictEqual(s.toPatch().ok, true, 'T30：只加 head.tick 必須 ok');
  assert.strictEqual(
    s.apply('set head.every', (d) => C.setBannerField(d, 'head', 'every', '2')), true);
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, true,
    'T30：Critical 1 的尺規版本 —— head.tick 後 head.every，第二次 toPatch 必須 ok。Got ' +
    JSON.stringify(patch));
  const back = C.parseSource(patch.text);
  assert.strictEqual(back.ok, true);
  assert.strictEqual(back.doc.head.text, 'T', 'T30：原本就有的 head.text 不准被動到');
  assert.strictEqual(back.doc.head.tick, '3');
  assert.strictEqual(back.doc.head.every, '2');
}
{
  // 三個新欄位疊在同一個物件上（不是只修了「剛好兩個」的特例）。
  const FSRC = [
    '{ foot: {}, signal: [',
    '  { name: "a", wave: "01" },',
    ']}',
  ].join('\n');
  const s = S.createStore(FSRC);
  s.apply('set foot.tick', (d) => C.setBannerField(d, 'foot', 'tick', '1'));
  s.apply('set foot.tock', (d) => C.setBannerField(d, 'foot', 'tock', '2'));
  s.apply('set foot.every', (d) => C.setBannerField(d, 'foot', 'every', '3'));
  const patch = s.toPatch();
  assert.strictEqual(patch.ok, true,
    'T30：三個新欄位疊在同一個 session 上也必須 ok，不是只有剛好兩個才修好。Got ' +
    JSON.stringify(patch));
  const back = C.parseSource(patch.text);
  assert.strictEqual(back.ok, true);
  assert.strictEqual(back.doc.foot.tick, '1');
  assert.strictEqual(back.doc.foot.tock, '2');
  assert.strictEqual(back.doc.foot.every, '3');
}

// ---------------------------------------------------------------------------
// T31（wave redesign P1 Task 8b，Ruling R15）：群組的結構變更寫回成局部 patch。
//
// 和下一條組成群組、解散群組、群組上移／下移在畫面上都做得到，但以前除了「上移、
// 上面是 lane」之外每一個都撞上「沒辦法只改幾個位元組寫回」的紅卡。下面每一列對應
// brief 量測表的一列，斷言的是**整份輸出文字**（所以未動到的前綴與後綴逐位元組相同
// 是一起釘住的），再加一次讀回比對：輸出讀回來必須就是 store 現在的文件。
//
// 群組的上移／下移與改名走 UI 真正用的那一條：wave-panels 的 commitGroupMove /
// commitGroupTitle，不是這裡另寫一份「交換兩個元素」——兩份交換規則只會慢慢分家。
//
// 每一列各自回報（收齊之後才一起判），這樣 RED 的時候看得到是哪幾列紅、各自為什麼。
// ---------------------------------------------------------------------------
{
  const geometry = require('../lib/editor/wave-geometry.js');
  const panelsOver = function (s) {
    return require('../lib/editor/wave-panels.js').createPanels({
      d: null, overlay: null, codec: C, geometry: geometry,
      actions: { commit: function (name, fn) { return s.apply(name, fn); } },
    });
  };
  const expectWrite = function (s, want, what) {
    const p = s.toPatch();
    assert.strictEqual(p.ok, true, what + '：必須寫得回去。Got ' + JSON.stringify(p));
    assert.strictEqual(p.text, want, what + '：輸出逐字比對。Got\n' + p.text);
    const back = C.parseSource(p.text);
    assert.strictEqual(back.ok, true, what + '：輸出讀得回來');
    assert.deepStrictEqual(clone(back.doc), clone(s.doc), what + '：讀回來就是 store 的文件');
  };
  const failures = [];
  const row = function (name, fn) {
    try {
      fn();
    } catch (err) {
      failures.push(name + ' — ' + String(err.message).split('\n')[0]);
    }
  };

  // 多行、每條旁邊都有註解、b 上面還有一段屬於它的註解
  const LSRC = [
    '{ signal: [',
    '  { name: "a", wave: "01" },   // lane a',
    '  // about b',
    '  { name: "b", wave: "01" },   // lane b',
    '  { name: "c", wave: "01" },   // lane c',
    '  { name: "d", wave: "01" },   // lane d',
    ']}',
  ].join('\n');
  // 同一份文件寫成一行
  const OSRC = "{signal: [{name: 'a', wave: '01'}, {name: 'b', wave: '01'}, " +
    "{name: 'c', wave: '01'}, {name: 'd', wave: '01'}]}";
  const OGSRC = "{signal: [{name: 'a', wave: '01'}, ['grp', {name: 'b', wave: '01'}, " +
    "{name: 'c', wave: '01'}], {name: 'd', wave: '01'}]}";

  // 列 1：groupLanes(doc, [1,2]) —— 和下一條組成群組，接著改名（UI 的兩個手勢）。
  // 新群組的標題照「新字串」的寫法（這份來源全是雙引號），自己一行、跟它的鄰居同縮排，
  // 寫在 b 上面那段註解的上面（註解是 b 的，跟著 b 進群組）；收尾的 ] 緊貼在最後一條
  // 的值後面、它原本的逗號前面。lane 的位元組一個都沒動。
  row('列 1 和下一條組成群組 + 改名（多行）', function () {
    const s = S.createStore(LSRC);
    assert.strictEqual(s.apply('group-lanes', (d) => C.groupLanes(d, [1, 2], '')), true);
    expectWrite(s, [
      '{ signal: [',
      '  { name: "a", wave: "01" },   // lane a',
      '  ["",',
      '  // about b',
      '  { name: "b", wave: "01" },   // lane b',
      '  { name: "c", wave: "01" }],   // lane c',
      '  { name: "d", wave: "01" },   // lane d',
      ']}',
    ].join('\n'), '和下一條組成群組');
    assert.strictEqual(panelsOver(s).commitGroupTitle(['signal', 1], 'grp'), true,
      'guard: 改名有改到東西');
    expectWrite(s, [
      '{ signal: [',
      '  { name: "a", wave: "01" },   // lane a',
      '  ["grp",',
      '  // about b',
      '  { name: "b", wave: "01" },   // lane b',
      '  { name: "c", wave: "01" }],   // lane c',
      '  { name: "d", wave: "01" },   // lane d',
      ']}',
    ].join('\n'), '和下一條組成群組 + 改名');
  });
  // 列 1 的 [0,1]，一行的來源：標題跟鄰居一樣排在同一行，引號照這份來源的單引號
  row('列 1 [0,1] 一行的來源', function () {
    const s = S.createStore(OSRC);
    assert.strictEqual(s.apply('group-lanes', (d) => C.groupLanes(d, [0, 1], '')), true);
    expectWrite(s, "{signal: [['', {name: 'a', wave: '01'}, {name: 'b', wave: '01'}], " +
      "{name: 'c', wave: '01'}, {name: 'd', wave: '01'}]}", '一行的來源組成群組');
  });
  // 最後兩條組成群組：收尾的 ] 後面沒有逗號，也照樣成立
  row('列 1 最後兩條', function () {
    const s = S.createStore(OSRC);
    assert.strictEqual(s.apply('group-lanes', (d) => C.groupLanes(d, [2, 3], 'tail')), true);
    expectWrite(s, "{signal: [{name: 'a', wave: '01'}, {name: 'b', wave: '01'}, " +
      "['tail', {name: 'c', wave: '01'}, {name: 'd', wave: '01'}]]}", '最後兩條組成群組');
  });

  // 列 2：ungroupLanes —— 解散群組。標題那一行整行拿掉，收尾那一行也是；成員的
  // 位元組（含縮排與旁邊的註解）原封不動，c 的逗號留著隔開後面的 d。
  row('列 2 解散群組（多行）', function () {
    const s = S.createStore(GSRC);
    assert.strictEqual(s.apply('ungroup', (d) => C.ungroupLanes(d, 1)), true);
    expectWrite(s, [
      '{ signal: [',
      '  { name: "a", wave: "01" },   // lane a',
      '    { name: "b", wave: "01" },   // lane b',
      '    { name: "c", wave: "01" },   // lane c',
      '  { name: "d", wave: "01" },   // lane d',
      ']}',
    ].join('\n'), '解散群組');
  });
  // 一行的來源：解散之後跟從來沒有群組過的那一行逐字相同
  row('列 2 解散群組（一行）', function () {
    const s = S.createStore(OGSRC);
    assert.strictEqual(s.apply('ungroup', (d) => C.ungroupLanes(d, 2)), true);
    expectWrite(s, OSRC, '一行的來源解散群組');
  });
  // 解散群組再改裡面一格：兩個改動互不重疊，一起寫回
  row('列 2 解散群組 + 改一格', function () {
    const s = S.createStore(GSRC);
    assert.strictEqual(s.apply('ungroup', (d) => C.ungroupLanes(d, 1)), true);
    assert.strictEqual(s.apply('paint', (d) => C.setCell(d, 1, 0, '1')), true);
    expectWrite(s, [
      '{ signal: [',
      '  { name: "a", wave: "01" },   // lane a',
      '    { name: "b", wave: "11" },   // lane b',
      '    { name: "c", wave: "01" },   // lane c',
      '  { name: "d", wave: "01" },   // lane d',
      ']}',
    ].join('\n'), '解散群組 + 改一格');
  });

  // 列 3：群組上移，上面是一條 lane（以前就寫得回去；這裡把輸出逐字釘住）
  row('列 3 群組上移，上面是 lane', function () {
    const s = S.createStore(GSRC);
    assert.strictEqual(panelsOver(s).commitGroupMove(['signal', 1], -1), true);
    expectWrite(s, [
      '{ signal: [',
      '  ["grp",',
      '    { name: "b", wave: "01" },   // lane b',
      '    { name: "c", wave: "01" },   // lane c',
      '  ],',
      '  { name: "a", wave: "01" },   // lane a',
      '  { name: "d", wave: "01" },   // lane d',
      ']}',
    ].join('\n'), '群組上移，上面是 lane');
  });

  // 列 4：群組上移，上面是另一個群組 —— 兩個群組的標題與成員都原封不動地換位
  row('列 4 群組上移，上面是群組', function () {
    const src = [
      '{ signal: [',
      '  ["g1",',
      '    { name: "a", wave: "01" },   // lane a',
      '  ],',
      '  ["g2",',
      '    { name: "b", wave: "01" },   // lane b',
      '    { name: "c", wave: "01" },   // lane c',
      '  ],',
      '  { name: "d", wave: "01" },   // lane d',
      ']}',
    ].join('\n');
    const s = S.createStore(src);
    assert.strictEqual(panelsOver(s).commitGroupMove(['signal', 1], -1), true);
    expectWrite(s, [
      '{ signal: [',
      '  ["g2",',
      '    { name: "b", wave: "01" },   // lane b',
      '    { name: "c", wave: "01" },   // lane c',
      '  ],',
      '  ["g1",',
      '    { name: "a", wave: "01" },   // lane a',
      '  ],',
      '  { name: "d", wave: "01" },   // lane d',
      ']}',
    ].join('\n'), '群組上移，上面是群組');
  });

  // 列 5：群組下移，下面是一條 lane
  row('列 5 群組下移，下面是 lane', function () {
    const s = S.createStore(GSRC);
    assert.strictEqual(panelsOver(s).commitGroupMove(['signal', 1], 1), true);
    expectWrite(s, [
      '{ signal: [',
      '  { name: "a", wave: "01" },   // lane a',
      '  { name: "d", wave: "01" },   // lane d',
      '  ["grp",',
      '    { name: "b", wave: "01" },   // lane b',
      '    { name: "c", wave: "01" },   // lane c',
      '  ],',
      ']}',
    ].join('\n'), '群組下移，下面是 lane');
  });

  // 列 6：群組下移，下面是一列 {} 空白列
  row('列 6 群組下移，下面是空白列', function () {
    const src = [
      '{ signal: [',
      '  { name: "a", wave: "01" },   // lane a',
      '  ["grp",',
      '    { name: "b", wave: "01" },   // lane b',
      '    { name: "c", wave: "01" },   // lane c',
      '  ],',
      '  {},   // spacer',
      '  { name: "d", wave: "01" },   // lane d',
      ']}',
    ].join('\n');
    const s = S.createStore(src);
    assert.strictEqual(panelsOver(s).commitGroupMove(['signal', 1], 1), true);
    expectWrite(s, [
      '{ signal: [',
      '  { name: "a", wave: "01" },   // lane a',
      '  {},   // spacer',
      '  ["grp",',
      '    { name: "b", wave: "01" },   // lane b',
      '    { name: "c", wave: "01" },   // lane c',
      '  ],',
      '  { name: "d", wave: "01" },   // lane d',
      ']}',
    ].join('\n'), '群組下移，下面是空白列');
  });

  // 列 7：群組下移，下面是另一個群組，而且它是陣列的最後一個、沒有尾逗號
  row('列 7 群組下移，下面是群組', function () {
    const src = [
      '{ signal: [',
      '  { name: "x", wave: "01" },   // lane x',
      '  ["g1",',
      '    { name: "a", wave: "01" },   // lane a',
      '  ],',
      '  ["g2",',
      '    { name: "b", wave: "01" },   // lane b',
      '  ]',
      ']}',
    ].join('\n');
    const s = S.createStore(src);
    assert.strictEqual(panelsOver(s).commitGroupMove(['signal', 1], 1), true);
    expectWrite(s, [
      '{ signal: [',
      '  { name: "x", wave: "01" },   // lane x',
      '  ["g2",',
      '    { name: "b", wave: "01" },   // lane b',
      '  ],',
      '  ["g1",',
      '    { name: "a", wave: "01" },   // lane a',
      '  ],',
      ']}',
    ].join('\n'), '群組下移，下面是群組');
  });

  // 列 8：巢狀群組在它的父群組裡下移
  row('列 8 巢狀群組下移', function () {
    const src = [
      '{ signal: [',
      '  { name: "a", wave: "01" },   // lane a',
      '  ["outer",',
      '    ["inner",',
      '      { name: "b", wave: "01" },   // lane b',
      '    ],',
      '    { name: "c", wave: "01" },   // lane c',
      '  ],',
      '  { name: "d", wave: "01" },   // lane d',
      ']}',
    ].join('\n');
    const s = S.createStore(src);
    assert.strictEqual(panelsOver(s).commitGroupMove(['signal', 1, 1], 1), true);
    expectWrite(s, [
      '{ signal: [',
      '  { name: "a", wave: "01" },   // lane a',
      '  ["outer",',
      '    { name: "c", wave: "01" },   // lane c',
      '    ["inner",',
      '      { name: "b", wave: "01" },   // lane b',
      '    ],',
      '  ],',
      '  { name: "d", wave: "01" },   // lane d',
      ']}',
    ].join('\n'), '巢狀群組下移');
  });

  // 列 9：一行的來源裡群組下移。搬家帶著它自己的逗號（move 一向如此），所以結尾
  // 留下一個 WaveJSON 合法的尾逗號；其餘位元組逐字不動。
  row('列 9 一行的來源群組下移', function () {
    const s = S.createStore(OGSRC);
    assert.strictEqual(panelsOver(s).commitGroupMove(['signal', 1], 1), true);
    expectWrite(s, "{signal: [{name: 'a', wave: '01'}, {name: 'd', wave: '01'}, " +
      "['grp', {name: 'b', wave: '01'}, {name: 'c', wave: '01'}],]}", '一行的來源群組下移');
  });

  // 列 10：moveLane 跨進群組（以前就寫得回去；輸出逐字釘住，旁邊的註解跟著 lane 走）
  row('列 10 moveLane 跨進群組', function () {
    const s = S.createStore(GSRC);
    assert.strictEqual(s.apply('move', (d) => C.moveLane(d, 0, 1)), true);
    expectWrite(s, [
      '{ signal: [',
      '  ["grp",',
      '    { name: "b", wave: "01" },   // lane b',
      '    { name: "a", wave: "01" },   // lane a',
      '    { name: "c", wave: "01" },   // lane c',
      '  ],',
      '  { name: "d", wave: "01" },   // lane d',
      ']}',
    ].join('\n'), 'moveLane 跨進群組');
  });

  assert.deepStrictEqual(failures, [], 'T31 有幾列沒寫回去：\n  ' + failures.join('\n  '));
}

// ---------------------------------------------------------------------------
// T32（Task 8b fix round 1，Ruling R16）：每次寫回成功之後，store 換底到寫出去的那份
// 文字（store.rebase(text)），所以下一個 toPatch 只看到「這一個手勢」。編輯器整個
// session 只有一個 store，以前每個手勢都拿「開啟時的原文」比，兩步的群組操作
// （組成群組→下移、下移→解散…）一律被拒絕。isDirty 仍然量「開啟時的原文」。
// ---------------------------------------------------------------------------
{
  const geometry = require('../lib/editor/wave-geometry.js');
  const panelsOver = function (s) {
    return require('../lib/editor/wave-panels.js').createPanels({
      d: null, overlay: null, codec: C, geometry: geometry,
      actions: { commit: function (name, fn) { return s.apply(name, fn); } },
    });
  };
  // 照編輯器的節奏跑：一個手勢、一次 toPatch、寫回成功就換底
  const gesture = function (s, what, act) {
    assert.strictEqual(act(), true, what + '：guard: 這個手勢有改到東西');
    const p = s.toPatch();
    assert.strictEqual(p.ok, true, what + '：必須寫得回去。Got ' + JSON.stringify(p));
    const back = C.parseSource(p.text);
    assert.deepStrictEqual(clone(back.doc), clone(s.doc), what + '：讀回來就是 store 的文件');
    assert.strictEqual(s.rebase(p.text), true, what + '：寫回成功之後換底');
    return p.text;
  };
  const failures = [];
  const row = function (name, fn) {
    try {
      fn();
    } catch (err) {
      failures.push(name + ' — ' + String(err.message).split('\n')[0]);
    }
  };
  const LSRC = [
    '{ signal: [',
    '  { name: "a", wave: "01" },   // lane a',
    '  // about b',
    '  { name: "b", wave: "01" },   // lane b',
    '  { name: "c", wave: "01" },   // lane c',
    '  { name: "d", wave: "01" },   // lane d',
    ']}',
  ].join('\n');
  const TWOG = JSON.stringify({ signal: [{ name: 'x', wave: '01..' },
    ['g1', { name: 'a', wave: '01..' }], ['g2', { name: 'b', wave: '1.0.' }, { name: 'c', wave: '0.1.' }],
    { name: 'd', wave: '0...' }] });
  const SIX = JSON.stringify({ signal: ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => ({ name: n, wave: '01' })) });

  row('組成群組 → 下移（多行，逐字）', function () {
    const s = S.createStore(LSRC);
    gesture(s, '組成群組', () => s.apply('group-lanes', (d) => C.groupLanes(d, [1, 2], '')));
    const text = gesture(s, '下移', () => panelsOver(s).commitGroupMove(['signal', 1], 1));
    assert.strictEqual(text, [
      '{ signal: [',
      '  { name: "a", wave: "01" },   // lane a',
      '  { name: "d", wave: "01" },   // lane d',
      '  ["",',
      '  // about b',
      '  { name: "b", wave: "01" },   // lane b',
      '  { name: "c", wave: "01" }],   // lane c',
      ']}',
    ].join('\n'), '組成群組 → 下移 的最後輸出。Got\n' + text);
  });
  row('組成群組 → 改名 → 下移', function () {
    const s = S.createStore(LSRC);
    gesture(s, '組成群組', () => s.apply('group-lanes', (d) => C.groupLanes(d, [1, 2], '')));
    gesture(s, '改名', () => panelsOver(s).commitGroupTitle(['signal', 1], 'grp'));
    const text = gesture(s, '下移', () => panelsOver(s).commitGroupMove(['signal', 1], 1));
    assert.ok(text.includes('["grp",') && text.includes('// about b') && text.includes('// lane d'), text);
  });
  row('組成群組 → 上移', function () {
    const s = S.createStore(LSRC);
    gesture(s, '組成群組', () => s.apply('group-lanes', (d) => C.groupLanes(d, [1, 2], '')));
    gesture(s, '上移', () => panelsOver(s).commitGroupMove(['signal', 1], -1));
    assert.deepStrictEqual(laneShape(s.doc), [['', 'b', 'c'], 'a', 'd']);
  });
  row('群組改名 → 下移', function () {
    const s = S.createStore(GSRC);
    gesture(s, '改名', () => panelsOver(s).commitGroupTitle(['signal', 1], 'bus'));
    const text = gesture(s, '下移', () => panelsOver(s).commitGroupMove(['signal', 1], 1));
    assert.strictEqual(text, [
      '{ signal: [',
      '  { name: "a", wave: "01" },   // lane a',
      '  { name: "d", wave: "01" },   // lane d',
      '  ["bus",',
      '    { name: "b", wave: "01" },   // lane b',
      '    { name: "c", wave: "01" },   // lane c',
      '  ],',
      ']}',
    ].join('\n'), '群組改名 → 下移。Got\n' + text);
  });
  row('下移 → 解散', function () {
    const s = S.createStore(GSRC);
    gesture(s, '下移', () => panelsOver(s).commitGroupMove(['signal', 1], 1));
    const text = gesture(s, '解散', () => s.apply('ungroup', (d) => C.ungroupLanes(d, 2)));
    assert.strictEqual(text, [
      '{ signal: [',
      '  { name: "a", wave: "01" },   // lane a',
      '  { name: "d", wave: "01" },   // lane d',
      '    { name: "b", wave: "01" },   // lane b',
      '    { name: "c", wave: "01" },   // lane c',
      ']}',
    ].join('\n'), '下移 → 解散。Got\n' + text);
  });
  row('解散 → 搬一條 lane', function () {
    const s = S.createStore(GSRC);
    gesture(s, '解散', () => s.apply('ungroup', (d) => C.ungroupLanes(d, 1)));
    gesture(s, '搬 d 上去', () => s.apply('move', (d) => C.moveLane(d, 3, 2)));
    assert.deepStrictEqual(laneShape(s.doc), ['a', 'b', 'd', 'c']);
  });
  row('解散 g1 → 解散 g2', function () {
    const s = S.createStore(TWOG);
    gesture(s, '解散 g1', () => s.apply('ungroup', (d) => C.ungroupLanes(d, 1)));
    const text = gesture(s, '解散 g2', () => s.apply('ungroup', (d) => C.ungroupLanes(d, 2)));
    assert.strictEqual(text, JSON.stringify({ signal: [{ name: 'x', wave: '01..' }, { name: 'a', wave: '01..' },
      { name: 'b', wave: '1.0.' }, { name: 'c', wave: '0.1.' }, { name: 'd', wave: '0...' }] }));
  });
  row('組成群組(a,b) → 組成群組(d,e)', function () {
    const s = S.createStore(SIX);
    gesture(s, '組成群組 a,b', () => s.apply('group-lanes', (d) => C.groupLanes(d, [0, 1], '')));
    gesture(s, '組成群組 d,e', () => s.apply('group-lanes', (d) => C.groupLanes(d, [3, 4], '')));
    assert.deepStrictEqual(laneShape(s.doc), [['', 'a', 'b'], 'c', ['', 'd', 'e'], 'f']);
  });
  row('組成群組 → 刪一條無關的 lane', function () {
    const s = S.createStore(SIX);
    gesture(s, '組成群組', () => s.apply('group-lanes', (d) => C.groupLanes(d, [0, 1], '')));
    gesture(s, '刪 f', () => s.apply('remove', (d) => C.removeLane(d, 5)));
    assert.deepStrictEqual(laneShape(s.doc), [['', 'a', 'b'], 'c', 'd', 'e']);
  });
  row('換底之後 undo：寫回的是反向的那一個手勢，回到原文逐字', function () {
    const s = S.createStore(GSRC);
    gesture(s, '下移', () => panelsOver(s).commitGroupMove(['signal', 1], 1));
    assert.strictEqual(s.isDirty(), true, '寫回之後相對開啟時的原文是髒的');
    const text = gesture(s, 'undo', () => s.undo());
    assert.strictEqual(text, GSRC, 'undo 寫回的是原文。Got\n' + text);
    assert.strictEqual(s.isDirty(), false, '回到開啟時的樣子就不髒，即使中間寫回過');
    const again = gesture(s, 'redo', () => s.redo());
    assert.deepStrictEqual(laneShape(C.parseSource(again).doc), ['a', 'd', ['grp', 'b', 'c']]);
    assert.strictEqual(s.isDirty(), true);
  });
  // client.js 的「session 回到開啟時的位元組就把自己的 op 收回去」靠的是逐字相同。
  // 一行的群組下移會留下尾逗號，反向的那一個手勢補不回來；所以 undo 回到開啟時的
  // 文件時，寫回的就是開啟時的原文本身。
  row('undo 回到開啟時的文件：寫回開啟時的原文，逐字', function () {
    const src = "{signal: [{name: 'a', wave: '01'}, ['grp', {name: 'b', wave: '01'}, " +
      "{name: 'c', wave: '01'}], {name: 'd', wave: '01'}]}";
    const s = S.createStore(src);
    const moved = gesture(s, '下移', () => panelsOver(s).commitGroupMove(['signal', 1], 1));
    assert.ok(moved.endsWith('],]}'), 'guard: 搬家留下了尾逗號 ' + moved);
    assert.strictEqual(gesture(s, 'undo', () => s.undo()), src);
    assert.strictEqual(s.isDirty(), false);
  });
  row('換底只收「就是現在這份文件」的文字；拒絕之後底不動', function () {
    const s = S.createStore(GSRC);
    assert.strictEqual(s.apply('paint', (d) => C.setCell(d, 0, 0, '1')), true);
    assert.strictEqual(s.rebase(GSRC), false, '不是現在這份文件的文字不能拿來換底');
    assert.strictEqual(s.rebase('{ not wavejson'), false, '讀不回來的文字不能拿來換底');
    const p = s.toPatch();
    assert.strictEqual(p.ok, true);
    assert.strictEqual(p.text, GSRC.replace('{ name: "a", wave: "01" }', '{ name: "a", wave: "11" }'),
      '底還是原文，所以 patch 照舊只改那一格');
  });

  assert.deepStrictEqual(failures, [], 'T32 有幾條流程沒寫回去：\n  ' + failures.join('\n  '));
}

// ---------------------------------------------------------------------------
// T33（Task 8b fix round 2，Ruling R17）：換底之後的 undo 也要寫得回去。
//
// 換底之後，undo 是對著新的底規劃的「一個反向手勢」。刪掉的 lane 要回到「群組前面、
// 群組那一層」或「群組最後一條的後面」，或是被掏空的群組要整個回來——這些對著新的底
// 都說不出來（laneInsertPath 只能從群組的頭加入；回來的標題被 title census 擋下）。
// d149c88 對著開啟時的原文規劃整個 session，這些都寫得回去。所以對著新底規劃被拒絕
// 時，toPatch 也對著開啟時的原文規劃一次，讀回比對決定用哪一個。這裡每一列 undo 之後
// 的文件都**不是**開啟時的文件（每條都先改了別的地方），所以 :285 那條「回到原點就
// 寫回原文」的捷徑幫不上忙。
// ---------------------------------------------------------------------------
{
  const geometry = require('../lib/editor/wave-geometry.js');
  const panelsOver = function (s) {
    return require('../lib/editor/wave-panels.js').createPanels({
      d: null, overlay: null, codec: C, geometry: geometry,
      actions: { commit: function (name, fn) { return s.apply(name, fn); } },
    });
  };
  const gesture = function (s, what, act) {
    assert.strictEqual(act(), true, what + '：guard: 這個手勢有改到東西');
    const p = s.toPatch();
    assert.strictEqual(p.ok, true, what + '：必須寫得回去。Got ' + JSON.stringify(p));
    const back = C.parseSource(p.text);
    assert.deepStrictEqual(clone(back.doc), clone(s.doc), what + '：讀回來就是 store 的文件');
    assert.strictEqual(s.rebase(p.text), true, what + '：寫回成功之後換底');
    return p.text;
  };
  const failures = [];
  const row = function (name, fn) {
    try {
      fn();
    } catch (err) {
      failures.push(name + ' — ' + String(err.message).split('\n')[0]);
    }
  };
  const paint = (s, lane) => () => s.apply('paint', (d) => C.setCell(d, lane, 0, '1'));
  const del = (s, lane) => () => s.apply('remove', (d) => C.removeLane(d, lane));
  const wave11 = (src, name) => src.replace('{ name: "' + name + '", wave: "01" }',
    '{ name: "' + name + '", wave: "11" }');

  row('改 d → 刪 a（群組前面那一條）→ undo', function () {
    const s = S.createStore(GSRC);
    gesture(s, '改 d', paint(s, 3));
    gesture(s, '刪 a', del(s, 0));
    assert.strictEqual(gesture(s, 'undo', () => s.undo()), wave11(GSRC, 'd'));
    assert.strictEqual(s.isDirty(), true, 'guard: undo 之後不是開啟時的文件');
  });
  row('改 a → 刪 c（群組最後一條）→ undo', function () {
    const s = S.createStore(GSRC);
    gesture(s, '改 a', paint(s, 0));
    gesture(s, '刪 c', del(s, 2));
    assert.strictEqual(gesture(s, 'undo', () => s.undo()), wave11(GSRC, 'a'));
  });
  row('改 a → 刪 b → 刪 c（群組被掏空）→ undo', function () {
    const s = S.createStore(GSRC);
    gesture(s, '改 a', paint(s, 0));
    gesture(s, '刪 b', del(s, 1));
    gesture(s, '刪 c', del(s, 1));
    assert.strictEqual(gesture(s, 'undo', () => s.undo()),
      wave11(GSRC, 'a').replace('    { name: "b", wave: "01" },   // lane b\n', ''));
  });
  row('下移 grp → 刪 d → undo', function () {
    const s = S.createStore(GSRC);
    const moved = gesture(s, '下移', () => panelsOver(s).commitGroupMove(['signal', 1], 1));
    gesture(s, '刪 d', del(s, 1));
    assert.strictEqual(gesture(s, 'undo', () => s.undo()), moved);
  });
  row('組成群組 → 刪 a → undo', function () {
    const src = [
      '{ signal: [',
      '  { name: "a", wave: "01" },   // lane a',
      '  { name: "b", wave: "01" },   // lane b',
      '  { name: "c", wave: "01" },   // lane c',
      '  { name: "d", wave: "01" },   // lane d',
      ']}',
    ].join('\n');
    const s = S.createStore(src);
    const grouped = gesture(s, '組成群組', () => s.apply('group-lanes', (d) => C.groupLanes(d, [1, 2], '')));
    gesture(s, '刪 a', del(s, 0));
    assert.strictEqual(gesture(s, 'undo', () => s.undo()), grouped);
  });

  // 上面五列的 undo 都落在寫回過的狀態上，被下面那條「寫回過就用那時的位元組」先接住。
  // 這一列讓 R17 自己站出來：拒絕之後底不動，下一個手勢就跟被拒絕的那一個一起對著
  // 新底規劃 —— 這裡兩個被拒絕的手勢（組成群組把 g1 攤平、刪 c 碰上標題普查）之後，
  // 解散 g1 那一下對著新底說不出來，對著原文（整個 session 的寫法）寫得出來。
  row('拒絕之後的下一個手勢：對著新底說不出來，對著原文寫得出來（R17）', function () {
    const src = JSON.stringify({ signal: [{ name: 'x', wave: '01..' }, ['g1', { name: 'a', wave: '01..' }],
      ['g2', { name: 'b', wave: '1.0.' }, { name: 'c', wave: '0.1.' }], { name: 'd', wave: '0...' }] });
    const s = S.createStore(src);
    gesture(s, '上移 g1', () => panelsOver(s).commitGroupMove(['signal', 1], -1));
    assert.strictEqual(s.apply('group-lanes', (d) => C.groupLanes(d, [0, 1], '')), true);
    assert.strictEqual(s.toPatch().ok, false, 'guard: 把 g1 攤平的組成群組被拒絕（不換底）');
    assert.strictEqual(s.apply('remove', (d) => C.removeLane(d, 3)), true);
    assert.strictEqual(s.toPatch().ok, false, 'guard: 刪 c 也被拒絕');
    const text = gesture(s, '解散', () => s.apply('ungroup', (d) => C.ungroupLanes(d, 0)));
    assert.strictEqual(text, '{"signal":[{"name":"a","wave":"01.."}, {"name":"x","wave":"01.."},' +
      '["g2",{"name":"b","wave":"1.0."},],{"name":"d","wave":"0..."}]}');
  });
  // undo / redo 回到一個**已經寫回過**的狀態：寫回去的就是那時候寫出去的位元組。
  // 對著新底規劃的反向手勢讀得回來，但它是「插入一個值」，c 旁邊的註解就沒了；
  // 對著原文規劃也可能說不出來（下面第二列：群組換位 + 改標題 + 刪 lane，兩邊都拒絕）。
  row('改 a → 解散 → 刪 b → 刪 c → undo：c 回來時旁邊的註解也回來', function () {
    const s = S.createStore(GSRC);
    gesture(s, '解散', () => s.apply('ungroup', (d) => C.ungroupLanes(d, 1)));
    gesture(s, '改 a', paint(s, 0));
    const before = gesture(s, '刪 b', del(s, 1));
    gesture(s, '刪 c', del(s, 1));
    assert.strictEqual(gesture(s, 'undo', () => s.undo()), before);
    assert.ok(before.includes('// lane c'), 'guard: 那時候 c 旁邊有註解');
  });
  row('上移 g1 → 改標題 → 改 x → 刪 c（g2 最後一條）→ undo', function () {
    const src = JSON.stringify({ signal: [{ name: 'x', wave: '01..' }, ['g1', { name: 'a', wave: '01..' }],
      ['g2', { name: 'b', wave: '1.0.' }, { name: 'c', wave: '0.1.' }], { name: 'd', wave: '0...' }] });
    const s = S.createStore(src);
    gesture(s, '上移 g1', () => panelsOver(s).commitGroupMove(['signal', 1], -1));
    gesture(s, '改標題', () => panelsOver(s).commitGroupTitle(['signal', 0], 't4'));
    const before = gesture(s, '改 x', paint(s, 1));
    gesture(s, '刪 c', del(s, 3));
    assert.strictEqual(gesture(s, 'undo', () => s.undo()), before);
    gesture(s, 'redo', () => s.redo());
    assert.deepStrictEqual(laneShape(s.doc), [['t4', 'a'], 'x', ['g2', 'b'], 'd']);
  });

  // Fix round 3（Ruling R18）：寫回過的位元組也要再過一次讀回比對。一條只凍結了外層
  // 的 lane（裡面的陣列呼叫端還握著）會原封不動地被收進堆疊，之後被改掉——
  // 記下來的位元組就不再是這份文件；這時要退回兩個規劃，不能照抄。
  row('寫回過的位元組讀回來不再是這份文件時，不照抄（R18）', function () {
    const src = "{signal: [{name: 'a', wave: '01'}, {name: 'b', wave: '01'}]}";
    const s = S.createStore(src);
    const inner = ['x'];
    gesture(s, '淺凍結的 lane', () => s.apply('evil', (d) => Object.assign({}, d,
      { signal: [Object.freeze({ name: 'a', wave: '01', data: inner }), d.signal[1]] })));
    gesture(s, '改 b', paint(s, 1));
    assert.strictEqual(s.undo(), true);
    inner[0] = 'MUTATED';
    const p = s.toPatch();
    if (p.ok === true) {
      const back = C.parseSource(p.text);
      assert.deepStrictEqual(clone(back.doc), clone(s.doc), 'ok 的 patch 一定讀得回這份文件');
    }
  });

  assert.deepStrictEqual(failures, [], 'T33 有幾條 undo 沒寫回去：\n  ' + failures.join('\n  '));
}

// ---------------------------------------------------------------------------
// T15：守衛要有牙齒 —— 不碰 DOM、不執行字串。
// 清單跟 wave-codec.test.js 同一份，只少掉 `require(`（本檔正當地 require codec）。
// 樣式與咬痕 copy 自 test/wave-geometry.test.js：散文讓路給守衛，不是反過來。
// ---------------------------------------------------------------------------
{
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', 'wave-store.js'),
    'utf8');

  const HOSTS = 'document|window|navigator|globalThis|screen|location|self';
  const DOM = new RegExp(
    '\\b(?:' + HOSTS + ')\\s*\\??\\s*(?:\\.\\s*[A-Za-z_$]|\\[)' +
    '|\\btypeof\\s+(?:' + HOSTS + ')\\b' +
    '|[=(,]\\s*(?:' + HOSTS + ')\\s*[;,)]');
  assert.strictEqual(DOM.test(src), false,
    'wave-store.js 不得碰 DOM。Got ' + JSON.stringify((DOM.exec(src) || [])[0]));
  for (const bite of [
    'if (at === 0) { return document.body.clientWidth; }',
    "const SCALE = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;",
    'const w = window["innerWidth"];',
    'const w = window?.innerWidth;',
    'const { devicePixelRatio } = window;',
    'const x = window\n  .innerWidth;',
  ]) {
    assert.strictEqual(DOM.test(bite), true, '守衛必須抓到 ' + JSON.stringify(bite));
  }
  for (const prose of [
    ' * the document the GUI is editing, not strict JSON.',
    ' * a broken document comes back as a store that refuses.',
  ]) {
    assert.strictEqual(DOM.test(prose), false, '散文不得誤傷：' + JSON.stringify(prose));
  }

  const BANNED = ['eval', 'Function', 'constructor', 'runInNewContext',
    'setTimeout', 'setInterval', 'import('];
  for (const bad of BANNED) {
    assert.strictEqual(src.indexOf(bad), -1,
      'wave-store.js 不得出現 ' + JSON.stringify(bad) + '（會執行程式碼的拼法一律擋）');
  }
  for (const bite of ["const SNEAK = Function('return 40')();",
    "({}).constructor.constructor('return 30')()",
    "setTimeout('save()', 0)"]) {
    assert.ok(BANNED.some(function (bad) { return bite.indexOf(bad) !== -1; }),
      'BANNED 必須抓到 ' + JSON.stringify(bite));
  }

  // require 只准有一個，而且只准是 codec：lane 的順序只能有一份
  const requires = src.match(/require\(([^)]*)\)/g) || [];
  assert.deepStrictEqual(requires, ["require('./wave-codec.js')"],
    'wave-store.js 只准 require codec 一個。Got ' + JSON.stringify(requires));
}

// patchWith：問「再做這幾步會寫出什麼」，store 自己一點都不動（重做的那一段也還在）
{
  const { createStore } = require('../lib/editor/wave-store.js');
  const codec = require('../lib/editor/wave-codec.js');
  const store = createStore('{ "signal": [\n  { "name": "clk", "wave": "p.." }\n] }');
  const name = (v) => (doc) => codec.renameLane(doc, 0, v);
  store.apply('a', name('one'));
  store.apply('b', name('two'));
  store.undo();
  const doc = store.doc;
  assert.strictEqual(store.patchWith([name('x'), name('y')]).text, '{ "signal": [\n  { "name": "y", "wave": "p.." }\n] }');
  assert.strictEqual(store.doc, doc);
  assert.strictEqual(store.undoName(), 'a');
  assert.strictEqual(store.redo() && store.doc.signal[0].name, 'two');
}

console.log('wave-store.test.js OK');
