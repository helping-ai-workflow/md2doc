'use strict';
// Text typed while the server draws nothing (or slowly), then something else done before
// it is written: [name, document, hand => steps, the file wanted]. The server is down from
// `d.down()` on, and back at the end or at `d.up()`. Until then the draft already says what
// the file will. test/editor-click.test.js runs them; `d` there:
//   { page, down(), up(), slow(ms), click(text), end(text), key, type(text), paste(text, html), plus(text) }
const HEAD = '# Head\n\nAlpha.\n\nBeta.\n\n- aaa\n- bbb\n\nGamma.\n\n```js\nlet x;\n```\n\nOmega.\n';
const TAB = '# Head\n\nAlpha.\n\n| h |\n|---|\n| cel |\n\n```js\nlet x;\n```\n\nBeta.\n\nOmega.\n';
const FM = '---\ntitle: Tfm\nauth: Afm\n---\n\n# Head\n\nAlpha.\n\n```js\nlet x;\n```\n\nBeta.\n\nOmega.\n';
const THREE = 'Alpha.\n\nBeta.\n\nGamma.\n';
function put(md, ...pairs) {
  return pairs.reduce((t, [a, b]) => { if (!t.includes(a)) throw new Error('held-cases: ' + a); return t.replace(a, () => b); }, md);
}
const typeIn = (text, word) => async (d) => { await d.end(text); await d.type(word); };
const inCode = async (d) => { await d.page.locator('.content pre').filter({ hasText: 'let x;' }).click({ force: true, position: { x: 45, y: 22 } }); await d.quiet(); };
const inCaption = async (d) => { await d.page.click('.ed-cap-slot', { force: true }); await d.quiet(); };
const inField = (key) => async (d) => { await d.page.click('.ed-fm-field[data-fm-key="' + key + '"]', { force: true }); await d.quiet(); await d.key('End'); };

const CASES = [];
const add = (name, md, steps, want, o) => CASES.push(Object.assign({ name, md, steps, want }, o));

// ── several paragraphs pasted ──
const FIRST = {
  'a paragraph': [typeIn('Gamma.', 'G'), ['Gamma.', 'Gamma.G']],
  'a new paragraph': [async (d) => { await d.end('Gamma.'); await d.key('Enter'); await d.type('NEW'); }, ['Gamma.', 'Gamma.\n\nNEW']],
  'an item': [typeIn('aaa', 'I'), ['- aaa', '- aaaI']],
  'code': [async (d) => { await inCode(d); await d.key('Control+End'); await d.type('C'); }, ['let x;', 'let x;C']],
  'a heading': [typeIn('Head', 'H'), ['# Head', '# HeadH']],
};
const INTO = {
  'a paragraph': ['Beta.', ['Beta.', 'Beta.pp\n\nzzW']],
  'a heading': ['Head', ['# Head', '# Headpp\n\nzzW']],
  'an item': ['bbb', ['- bbb', '- bbbpp\n- zzW']],
};
for (const [first, [type, held]] of Object.entries(FIRST)) for (const [into, [at, pasted]] of Object.entries(INTO)) {
  if (first === 'a heading' && into === 'a heading') continue; // the document has one
  add('paste of two paragraphs in ' + into + ', ' + first + ' held', HEAD, async (d) => {
    await d.down(); await type(d); await d.end(at); await d.paste('pp\n\nzz'); await d.type('W');
  }, put(HEAD, held, pasted));
}
const twice = async (d) => { await d.down(); await d.end('Gamma.'); await d.paste('g1\n\ng2'); await d.end('Beta.'); await d.paste('pp\n\nzz'); await d.type('W'); };
add('paste of two paragraphs in two blocks', HEAD, twice, put(HEAD, ['Gamma.', 'Gamma.g1\n\ng2'], INTO['a paragraph'][1]));
add('paste with its format, a paragraph held', HEAD, async (d) => {
  await d.down(); await typeIn('Gamma.', 'G')(d); await d.end('Beta.'); await d.paste('pp\n\nzz', '<p>pp</p><p>z<b>z</b></p>'); await d.type('W');
}, put(HEAD, ['Beta.', 'Beta.pp\n\nz**zW**'], ['Gamma.', 'Gamma.G']));
add('paste in the item typed in before, both held', HEAD, async (d) => {
  await d.down(); await typeIn('aaa', 'I')(d); await d.end('bbb'); await d.paste('pp\n\nzz'); await d.type('W');
  await typeIn('aaaI', 'K')(d); await d.paste('q\n\nr'); await d.type('Y');
}, put(HEAD, ['- aaa', '- aaaIKq\n- rY'], ['- bbb', '- bbbpp\n- zzW']));
add('two items and a paragraph typed in', HEAD, async (d) => {
  await d.down(); await typeIn('aaa', 'I')(d); await typeIn('bbb', 'J')(d); await typeIn('Gamma.', 'G')(d);
}, put(HEAD, ['aaa', 'aaaI'], ['bbb', 'bbbJ'], ['Gamma.', 'Gamma.G']));

// ── a caption, then its own table ──
const CAPPED = put(TAB, ['| h |', '表 1：CAP\n\n| h |'], ['cel', 'celX']);
const capThenCell = async (d) => { await d.down(); await inCaption(d); await d.type('CAP'); await typeIn('cel', 'X')(d); };
add('a caption, then a cell of its table', TAB, capThenCell, CAPPED);
const TOP = TAB.replace('# Head\n\nAlpha.\n\n', '');
add('a caption, then a cell of its table, the first block of the file', TOP, capThenCell, put(TOP, ['| h |', '表 1：CAP\n\n| h |'], ['cel', 'celX']));
add('a caption, a cell, a paragraph and the cell again', TAB, async (d) => {
  await capThenCell(d); await typeIn('Beta.', 'B')(d); await typeIn('celX', 'Y')(d);
}, put(CAPPED, ['celX', 'celXY'], ['Beta.', 'Beta.B']));
add('a caption, a cell, a paste in a paragraph', TAB, async (d) => {
  await capThenCell(d); await d.end('Alpha.'); await d.paste('pp\n\nzz'); await d.type('W');
}, put(CAPPED, ['Alpha.', 'Alpha.pp\n\nzzW']));

add('a paste, then the caption of the table under it', '# Head\n\nBeta.\n\n| h |\n|---|\n| cel |\n\nOmega.\n', async (d) => {
  await d.down(); await d.end('Beta.'); await d.paste('pp\n\nzz'); await d.type('W'); await inCaption(d); await d.type('CAP');
}, '# Head\n\nBeta.pp\n\nzzW\n\n表 1：CAP\n\n| h |\n|---|\n| cel |\n\nOmega.\n');
add('a caption, a paste, and the caption pressed again left of its words', TAB, async (d) => {
  await d.down(); await inCaption(d); await d.type('CAP'); await d.end('Alpha.'); await d.paste('pp\n\nzz'); await d.type('W');
  await d.page.locator('.ed-cap-slot').click({ force: true, position: { x: 1, y: 6 } }); await d.type('T');
}, put(TAB, ['| h |', '表 1：TCAP\n\n| h |'], ['Alpha.', 'Alpha.pp\n\nzzW']));

// ── a field of the text's own (a formula, a link's address), then something else ──
const CHIP = '# Head\n\nIn $m$ line.\n\n| h |\n|---|\n| cel |\n\nBeta.\n\nOmega.\n';
const inFormula = async (d) => { await d.page.click('.content .ed-math'); await d.quiet(); };
add('a formula in a line, then a cell', CHIP, async (d) => { await d.down(); await inFormula(d); await d.type('AA'); await typeIn('cel', 'X')(d); }, put(CHIP, ['$m$', '$mAA$'], ['cel', 'celX']));
add('a formula in a line, then a paragraph', CHIP, async (d) => { await d.down(); await inFormula(d); await d.type('AA'); await typeIn('Beta.', 'B')(d); }, put(CHIP, ['$m$', '$mAA$'], ['Beta.', 'Beta.B']));
add('a word, the address of a link begun, then a paragraph', HEAD, async (d) => {
  await d.down(); await typeIn('Alpha.', 'X')(d); await d.key('Control+a'); await d.key('Control+k'); await d.type('http://u.v/'); await typeIn('Beta.', 'B')(d);
}, put(HEAD, ['Alpha.', 'Alpha.X'], ['Beta.', 'Beta.B']));

// ── an editor of its own is not opened over held text: the keys stay where the caret was ──
add('a press on code: the keys go on in the paragraph', FM, async (d) => { await d.down(); await typeIn('Alpha.', 'X')(d); await inCode(d); await d.type('hello'); }, put(FM, ['Alpha.', 'Alpha.Xhello']));
add('a press on a 文件資訊 field: the keys go on in the paragraph', FM, async (d) => {
  await d.down(); await typeIn('Alpha.', 'X')(d); await d.page.click('.ed-fm-field'); await d.quiet(); await d.type('hello');
}, put(FM, ['Alpha.', 'Alpha.Xhello']));
add('a press on code: the keys go on in the caption', TAB, async (d) => { await d.down(); await inCaption(d); await d.type('CAP'); await inCode(d); await d.type('hello'); }, put(TAB, ['| h |', '表 1：CAPhello\n\n| h |']));
add('a press on another 文件資訊 field: the keys go on in the first', FM, async (d) => {
  await d.down(); await inField('title')(d); await d.type('X'); await d.page.click('.ed-fm-field[data-fm-key="auth"]'); await d.quiet(); await d.type('Y');
}, put(FM, ['Tfm', 'TfmXY']));

// ── a move of what is not written yet, the server back ──
for (const [key, dir] of [['Control+Shift+ArrowUp', -1], ['Control+Shift+ArrowDown', 1]]) {
  const moved = (word) => { const all = ['Alpha.', 'Beta.', 'Gamma.']; all.splice(dir < 0 ? 0 : 2, 0, word); return all.join('\n\n') + '\n'; };
  const go = async (d) => { await d.up(); await d.key(key); await d.type('Z'); };
  add('move of a new paragraph, ' + key, THREE, async (d) => { await d.down(); await d.end('Alpha.'); await d.key('Enter'); await d.type('NEW'); await d.quiet(); await go(d); }, moved('NEWZ'), { moves: true });
  add('move of a paragraph made with ＋, ' + key, THREE, async (d) => { await d.down(); await d.plus('Alpha.'); await d.type('NEW'); await d.key('Control+s'); await go(d); }, moved('NEWZ'), { moves: true });
  add('move of a paragraph made with ＋ while the server is slow, ' + key, THREE, async (d) => { await d.plus('Alpha.'); await d.type('NEW'); await d.slow(300); await d.key(key); await d.type('Z'); }, moved('NEWZ'), { moves: true });
  add('move of a new item, ' + key, '- aaa\n- bbb\n- ccc\n', async (d) => { await d.down(); await d.end('bbb'); await d.key('Enter'); await d.type('NEW'); await d.quiet(); await go(d); },
    dir < 0 ? '- aaa\n- NEWZ\n- bbb\n- ccc\n' : '- aaa\n- bbb\n- ccc\n- NEWZ\n', { moves: true });
}

// ── a press on something else, and keys at once ──
// [what, how it is pressed, the words' line in the file, what is under the pointer first]
const AHEAD_DOC = '---\ntitle: Tfm\nauth: Afm\ntags:\n  - a\n---\n\n# Head\n\nAlpha.\n\nBeta.\n\n| h |\n|---|\n| cel |\n\n```js\nlet x;\n```\n\n$$\nq\n$$\n\nIn $m$ line.\n\n```dot\ndigraph { a -> b }\n```\n\n- aaa\n- bbb\n\n> Quote\n\nNote[^1].\n\nOmega.\n\n[^1]: Foot\n';
const WORD = 'abcdefgh';
const inside = (text) => '(' + Array.from({ length: text.length + 1 }, (_, i) => text.slice(0, i) + WORD + text.slice(i)).map((s) => s.replace(/[$^|()[\]{}.*+?\\]/g, '\\$&')).join('|') + ')';
const line = (front, text, after) => new RegExp('\\n' + front + inside(text) + (after || '') + '\\n');
const press = (sel, o) => (p) => p.locator(sel).last().click(Object.assign({ force: true }, o));
const words = (text) => (p, o) => p.locator('.content .ed-wys-armed, .content .ed-wys-cell').filter({ hasText: text }).last().click(Object.assign({ force: true }, o));
const AHEAD = [
  ['a 文件資訊 field', press('.ed-fm-field[data-fm-key="title"]'), line('title: "?', 'Tfm', '"?')],
  ['a 文件資訊 name', (p) => p.locator('dt[data-fm-line]').first().click({ force: true }), line('title: "?', 'Tfm', '"?')],
  ['＋新增欄位', press('.ed-fm-add'), new RegExp('\\n' + WORD + ':')],
  ['the 文件資訊 source', press('.ed-fm-lock'), new RegExp(WORD)],
  ['a table caption', press('.ed-block[data-block-type="table"] .ed-cap-slot'), line('表 1：', '')],
  ['a figure caption', press('.ed-block[data-cap="fig"] .ed-cap-slot'), line('圖 1：', '')],
  ['a table cell', words('cel'), line('\\| ', 'cel', ' \\|')],
  ['a formula', press('.content .katex-display'), line('', 'q')],
  ['a formula in a line', press('.content .ed-math'), line('In \\$', 'm', '\\$ line\\.')],
  ['a footnote, at its edge', press('.fn-def-t', { position: { x: 1, y: 6 } }), line('\\[\\^1\\]: ', 'Foot')],
  ['a footnote', press('.fn-def-t', { position: { x: 14, y: 6 } }), line('\\[\\^1\\]: ', 'Foot')],
  ['code', (p) => p.locator('.content pre').filter({ hasText: 'let x;' }).click({ force: true, position: { x: 40, y: 22 } }), new RegExp('\\n(?!' + WORD + '|let x;)' + inside('let x;') + '\\n')], // where it was pressed
  ['a diagram', press('.ed-diagram-edit-btn'), line('', 'digraph { a -> b }'), (p) => p.hover('.graphviz')],
  ['a paragraph', words('Beta.'), line('', 'Beta.')],
  ['an item', words('bbb'), line('- ', 'bbb')],
  ['a quote', words('Quote'), line('> ', 'Quote')],
];

// Typed right after a block is deleted, copied, converted or moved, while that is written:
// the word goes where the caret is put. [name, `menu` (the ⠿ of that block) or a press, the lines after].
const DONE_DOC = '# Head\n\nAlpha.\n\nBeta.\n\n- aaa\n- bbb\n\nGamma.\n';
const key = (k) => (p) => p.keyboard.press(k);
const bar = (id) => press('[data-ed-tb="' + id + '"]');
const done = (a, b) => put(DONE_DOC, [a, b]);
const DONE = [
  ['⠿ 刪除', 'Beta.', ['刪除'], put(DONE_DOC, ['Alpha.\n\nBeta.', 'Alpha.' + WORD])],
  ['⠿ 刪除 of an item', 'bbb', ['刪除'], done('- aaa\n- bbb', '- aaa' + WORD)],
  ['⠿ 建立副本', 'Beta.', ['建立副本'], done('Beta.', 'Beta.' + WORD + '\n\nBeta.')],
  ['⠿ 標題 2', 'Beta.', ['轉換成', '標題 2'], done('Beta.', '## Beta.' + WORD)],
  ['⠿ 引用', 'Beta.', ['轉換成', '引用'], done('Beta.', '> Beta.' + WORD)],
  ['⠿ 程式碼', 'Beta.', ['轉換成', '程式碼'], done('Beta.', '```\n' + WORD + 'Beta.\n```')],
  ['Delete on two selected blocks', 'Alpha.', async (p) => {
    await words('Beta.')(p, { modifiers: ['Shift'] });
    await p.waitForSelector('.ed-block.ed-selected');
    await p.keyboard.press('Delete');
  }, done('# Head\n\nAlpha.\n\nBeta.', '# Head' + WORD)],
  ['Ctrl+D', 'Beta.', key('Control+d'), done('Beta.', 'Beta.X' + WORD + '\n\nBeta.X')],
  ['Ctrl+Alt+2', 'Beta.', key('Control+Alt+2'), done('Beta.', '## Beta.X' + WORD)],
  ['Ctrl+Shift+↑', 'Beta.', key('Control+Shift+ArrowUp'), put(DONE_DOC, ['Alpha.\n\nBeta.', 'Beta.X' + WORD + '\n\nAlpha.'])],
  ['the toolbar 引用', 'Beta.', bar('quote'), done('Beta.', '> Beta.X' + WORD)],
  ['the toolbar 清單', 'bbb', bar('list'), done('- bbb', '\nbbbX' + WORD)],
  ['the toolbar 表格', 'Beta.', bar('table'), done('Beta.', 'Beta.X\n\n| A | B | C |\n|---|---|---|\n| ' + WORD + ' |  |  |\n|  |  |  |')],
];

module.exports = { CASES, twice, AHEAD, AHEAD_DOC, WORD, DONE, DONE_DOC };
