#!/usr/bin/env node
'use strict';
// Defects found by working in the edit page by hand, one failing check each.
// A check asserts what a writer expects, so it is RED until the defect is
// fixed; then move it to test/editor-click.test.js. Not part of npm test.
//
//   node test/tools/journeys/defects.js                every check
//   node test/tools/journeys/defects.js "D01"          one of them
//   MD2DOC_REPEAT=3 node test/tools/journeys/defects.js   each three times
//   MD2DOC_ENGINES=webkit node test/tools/journeys/defects.js
//
// Names: D<number> r<rank>: 1 loses or corrupts text, 2 blocks the action,
// 3 confusing, 4 cosmetic.
const assert = require('assert');
const { open, closeAll, DESKTOP } = require('./lib.js');

const FENCE = '\x60\x60\x60';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAGQAAAAyCAIAAAAlV+npAAAAUklEQVR42u3QMQ0AAAgDsPk3jQZ+niZVkCZwUwqykIUsZCELWchCFrKQhSxkIQtZyEIWspCFLGQhC1nIQhaykIUsZCELWchCFrKQhSxkIQvZWgZ5AAFkGK3nAAAAAElFTkSuQmCC', 'base64');
const checks = [];
function check(name, viewport, fn, opts) { checks.push({ name, viewport, fn, opts: opts || {} }); }

// ── Rank 1: text lost or changed ────────────────────────────────────────────
const CONT = '# D\n\nAlpha.\n\n- one\n\n  second paragraph\n- two\n\nOmega.\n';
for (const kind of ['編號列表', '待辦清單', '項目符號列表']) {
  check('D01 r1 convert: a selection ending at an item keeps that item\'s second paragraph (' + kind + ')', DESKTOP, async (page, d) => {
    assert.strictEqual(await d.select('Alpha.', 'one'), 2, 'guard: two blocks selected');
    await d.menu('Alpha.', '轉換成', kind);
    const disk = await d.save();
    assert.ok(disk.includes('second paragraph'), 'the paragraph is gone, notice ' + await d.notice() + ': ' + JSON.stringify(disk));
  }, { md: CONT });
}
const STYLES = {
  Excel: ['Name\tBits\r\nEN\t1\r\n', '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta name=Generator content="Microsoft Excel 15"><style>\r\n<!--table\r\n\t{mso-displayed-decimal-separator:"\\.";}\r\n.xl65\r\n\t{text-align:left;}\r\n-->\r\n</style></head><body><table><!--StartFragment--><tr><td>Name</td><td>Bits</td></tr><tr><td>EN</td><td>1</td></tr><!--EndFragment--></table></body></html>'],
  'Google Sheets': ['Name\tBits\nEN\t1', '<google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #ccc;}br {mso-data-placement:same-cell;}--></style><table><tbody><tr><td>Name</td><td>Bits</td></tr><tr><td>EN</td><td>1</td></tr></tbody></table>'],
  Word: ['Text\r\n\r\nMore', '<html xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta name=Generator content="Microsoft Word 15"><style>\r\n<!--\r\n /* Font Definitions */\r\n p.MsoNormal {margin:0cm;}\r\n-->\r\n</style></head><body><!--StartFragment--><p class=MsoNormal>Text<o:p></o:p></p><p class=MsoNormal>More<o:p></o:p></p><!--EndFragment--></body></html>'],
};
for (const from of Object.keys(STYLES)) {
  check('D02 r1 paste: the style sheet ' + from + ' puts on the clipboard is not written into the document', DESKTOP, async (page, d) => {
    await d.click('Alpha.');
    await d.paste(STYLES[from][0], STYLES[from][1]);
    const disk = await d.save();
    assert.ok(!/mso|border:|margin:/i.test(disk), 'CSS in the document: ' + JSON.stringify(disk));
  }, { md: '# D\n\nAlpha.\n\nOmega.\n' });
}
check('D03 r1 paste: a cell merged over two rows leaves the next row\'s values in their own columns', DESKTOP, async (page, d) => {
  await d.click('Alpha.');
  await d.paste('Reg\tField\r\nCTRL\tEN\r\n\tMODE\r\n', '<table><tr><td>Reg</td><td>Field</td></tr><tr><td rowspan=2>CTRL</td><td>EN</td></tr><tr><td>MODE</td></tr></table>');
  const row = (await d.save()).split('\n').find((l) => l.includes('MODE'));
  assert.strictEqual(row.replace(/\s+/g, ''), '||MODE|', 'MODE is a Field, not a Reg');
}, { md: '# D\n\nAlpha.\n\nOmega.\n' });
const DETAILS = '<details>\n<summary>More</summary>\n\nbody\n\n</details>';
check('D04 r1 折疊區塊 with a blank line in it: ⠿ 下移 takes the whole of it', DESKTOP, async (page, d) => {
  await d.menu(2, '下移');
  assert.strictEqual(await d.save(), '# D\n\nAlpha.\n\nOmega.\n\n' + DETAILS + '\n');
}, { md: '# D\n\nAlpha.\n\n' + DETAILS + '\n\nOmega.\n' });
check('D04 r1 折疊區塊 with a blank line in it: ⠿ 刪除 leaves no </details> behind', DESKTOP, async (page, d) => {
  await d.menu(2, '刪除');
  assert.strictEqual(await d.save(), '# D\n\nAlpha.\n\nOmega.\n');
}, { md: '# D\n\nAlpha.\n\n' + DETAILS + '\n\nOmega.\n' });
check('D05 r1 上移: an item does not take over the second paragraph of the item above', DESKTOP, async (page, d) => {
  await d.menu('two', '上移');
  assert.strictEqual(await d.save(), '# D\n\nAlpha.\n\n- two\n- one\n\n  second paragraph\n\nOmega.\n');
}, { md: CONT });
check('D05 r1 下移: an item keeps its own second paragraph', DESKTOP, async (page, d) => {
  await d.menu('one', '下移');
  assert.strictEqual(await d.save(), '# D\n\nAlpha.\n\n- two\n- one\n\n  second paragraph\n\nOmega.\n');
}, { md: CONT });
check('D05 r1 下移: an item keeps its own children', DESKTOP, async (page, d) => {
  await d.menu('two', '下移');
  assert.strictEqual(await d.save(), '# D\n\n- one\n  - k1\n- three\n- two\n  - k2\n');
}, { md: '# D\n\n- one\n  - k1\n- two\n  - k2\n- three\n' });
check('D05 r1 下移: an only child does not end up above its parent', DESKTOP, async (page, d) => {
  await d.menu('one', '下移');
  assert.strictEqual(await d.save(), '# D\n\n- two\n- one\n  - k1\n');
}, { md: '# D\n\n- one\n  - k1\n- two\n' });
check('D06 r1 table: typing right after pasting cells does not wipe the pasted cells', DESKTOP, async (page, d) => {
  await d.click('Q');
  await d.paste('a\tb\nc\td', null);
  await d.type('X');
  const disk = await d.save();
  assert.ok(/b/.test(disk) && /c/.test(disk), 'the pasted cells are gone: ' + JSON.stringify(disk));
}, { md: '| Q | R |\n|---|---|\n| s | t |\n' });

// ── Rank 2: the action does not happen ──────────────────────────────────────
const TWINS = { '分隔線': '---', '空白行': '', '同一張圖': '![](a.png)', '空表格': '| A | B |\n|---|---|\n|  |  |' };
for (const what of Object.keys(TWINS)) {
  check('D07 r2 ⠿ on one of two alike blocks (' + what + ') works right after typing elsewhere', DESKTOP, async (page, d) => {
    await d.click('Alpha.'); await d.type('x');
    const n = (await d.blocks()).length;
    await d.menu(2, '刪除');
    assert.deepStrictEqual([await d.notice(), (await d.blocks()).length], [null, n - 1]);
  }, { md: '# D\n\nAlpha.\n\n' + TWINS[what] + '\n\nMid.\n\n' + TWINS[what] + '\n\nOmega.\n' });
}
check('D07 r2 ＋ on one of two dividers works right after typing elsewhere', DESKTOP, async (page, d) => {
  await d.click('Alpha.'); await d.type('x');
  await d.plus(2); await d.type('new');
  assert.strictEqual(await d.save(), '# D\n\nAlpha.x\n\n---\n\nnew\n\nMid.\n\n---\n\nOmega.\n');
}, { md: '# D\n\nAlpha.\n\n---\n\nMid.\n\n---\n\nOmega.\n' });
check('D08 r2 drag: a block dropped right above a line just typed goes there', DESKTOP, async (page, d) => {
  await d.click('Alpha.'); await d.key('Enter'); await d.type('new');
  await d.drag('Omega.', 'new', 'top');
  assert.strictEqual(await d.notice(), null);
  assert.strictEqual(await d.save(), '# D\n\nAlpha.\n\nOmega.\n\nnew\n\nBravo.\n');
}, { md: '# D\n\nAlpha.\n\nBravo.\n\nOmega.\n' });
check('D09 r2 undo: Ctrl+Z takes back 轉換成 程式碼', DESKTOP, async (page, d) => {
  await d.menu('Alpha.', '轉換成', '程式碼');
  await d.key('Control+z', 'Control+z', 'Control+z');
  assert.deepStrictEqual(await d.blocks(), ['heading:D', 'paragraph:Alpha.', 'paragraph:Omega.']);
}, { md: '# D\n\nAlpha.\n\nOmega.\n' });
check('D09 r2 undo: Ctrl+Z takes back a code block opened by three backquotes', DESKTOP, async (page, d) => {
  await d.click('Alpha.'); await d.key('Enter'); await d.type(FENCE);
  await d.key('Control+z', 'Control+z', 'Control+z');
  assert.ok(!(await d.blocks()).some((b) => b.startsWith('code')), JSON.stringify(await d.blocks()));
}, { md: '# D\n\nAlpha.\n\nOmega.\n' });
check('D10 r2 下移 on a selection moves it whichever ⠿ of the selection is pressed', DESKTOP, async (page, d) => {
  await d.select('Alpha.', 'Bravo.');
  await d.menu('Alpha.', '下移');
  assert.strictEqual(await d.save(), '# D\n\nCharlie.\n\nAlpha.\n\nBravo.\n');
}, { md: '# D\n\nAlpha.\n\nBravo.\n\nCharlie.\n' });
check('D11 r2 undo of Enter in a list leaves the caret in the list', DESKTOP, async (page, d) => {
  await d.click('two'); await d.key('Enter', 'Control+z');
  await d.type('X');
  const disk = await d.save();
  assert.ok(disk.includes('twoX'), 'the typing went nowhere: ' + JSON.stringify(disk));
}, { md: '# D\n\n- one\n- two\n\nOmega.\n' });
check('D12 r2 paste of several blocks leaves a caret to go on typing at', DESKTOP, async (page, d) => {
  await d.click('Alpha.');
  await d.paste('one\n\ntwo', '<p>one</p><p>two</p>');
  await d.type('XYZ');
  const disk = await d.save();
  assert.ok(disk.includes('XYZ'), 'the typing went nowhere: ' + JSON.stringify(disk));
}, { md: '# D\n\nAlpha.\n\nOmega.\n' });
check('D13 r2 paste from Google Docs writes no stray ** around the whole', DESKTOP, async (page, d) => {
  await d.click('Alpha.');
  await d.paste('bold text\na', '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:700">bold</span><span> text</span></p><ul><li dir="ltr"><p dir="ltr"><span>a</span></p></li></ul></b>');
  await d.save();
  const shown = (await d.blocks()).join('|');
  assert.ok(!shown.includes('**'), 'asterisks on the page: ' + shown);
}, { md: '# D\n\nAlpha.\n\nOmega.\n' });

// ── Rank 3: confusing ───────────────────────────────────────────────────────
check('D14 r3 a press on the empty space beside a centred picture does not open its source', DESKTOP, async (page, d) => {
  const b = await (await d.blockHandle(2)).boundingBox();
  await d.press(b.x + 12, b.y + 20);
  assert.strictEqual(await page.evaluate(() => document.querySelectorAll('textarea.ed-raw').length), 0);
}, { md: '# D\n\nAlpha.\n\n![](a.png)\n\nOmega.\n' });
check('D15 r3 a quote holding a list converts to a list without an error and without an empty bullet', DESKTOP, async (page, d) => {
  await d.menu('q', '轉換成', '項目符號列表');
  assert.strictEqual(await d.notice(), null);
  assert.strictEqual(await d.save(), '# D\n\n- q\n- r\n\nOmega.\n');
}, { md: '# D\n\n> - q\n> - r\n\nOmega.\n' });

(async () => {
  const only = process.argv.slice(2).find((a) => !a.startsWith('-'));
  const engines = (process.env.MD2DOC_ENGINES || 'chromium').split(',');
  const repeat = Number(process.env.MD2DOC_REPEAT || 1);
  const todo = [];
  for (const engine of engines) for (const c of checks) if (!only || c.name.includes(only)) todo.push({ engine, c });
  const lines = [];
  await Promise.all(Array.from({ length: Number(process.env.MD2DOC_WORKERS || 4) }, async () => {
    while (todo.length) {
      const { engine, c } = todo.shift();
      let red = 0;
      let first = '';
      for (let i = 0; i < repeat; i++) {
        let d;
        try {
          d = await open(c.opts.md, Object.assign({ engine, assets: { 'a.png': PNG }, ctx: { viewport: c.viewport } }, c.opts.open));
          await c.fn(d.page, d);
          assert.deepStrictEqual(d.errors, [], 'page errors');
        } catch (e) { red++; first = first || String(e && e.message || e).split('\n').slice(0, 12).join('\n       '); }
        if (d) await d.close();
      }
      lines.push([c.name, (red ? 'FAIL ' : 'ok   ') + '[' + engine + '] ' + c.name + ' (red ' + red + '/' + repeat + ')' + (first ? '\n       ' + first : '')]);
    }
  }));
  await closeAll();
  lines.sort((a, b) => (a[0] < b[0] ? -1 : 1)).forEach((l) => console.log(l[1]));
  const failed = lines.filter((l) => l[1].startsWith('FAIL')).length;
  console.log(failed + ' of ' + lines.length + ' checks red');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
