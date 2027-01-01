'use strict';
// v3.15.0 T1: the "/" menu's block catalogue (lib/editor/block-catalog.js) —
// its items (16; 25 since v3.27.0; 26 since v3.42.0; 27 since v3.51.0), their groups, the filter (D7) and the skeletons (D5).
const assert = require('assert');
const cat = require('../lib/editor/block-catalog.js');
const ids = (q) => cat.filterSlashItems(q).map((i) => i.id);
// v3.27.0 (7): + 標題 4, 折疊區塊, the five callouts (提示框), 暫存器欄位 and draw.io 圖.
assert.deepStrictEqual(cat.SLASH_ITEMS.map((i) => i.id), ['text','h1','h2','h3','h4','ul','ol','task','quote','code','divider','table','image','details','ref',
  'note','tip','important','warning','caution','mermaid','graphviz','wavedrom','math','reg','drawio','visio']);
assert.deepStrictEqual(cat.SLASH_GROUPS.map((g) => g.label), ['基本','清單','區塊','提示框','圖表']);
assert.strictEqual(ids('').length, 27);
assert.deepStrictEqual(ids('表'), ['table']);
assert.deepStrictEqual(ids('h2'), ['h2']);
assert.deepStrictEqual(ids('code'), ['code']);
assert.deepStrictEqual(ids('程式'), ['code']);
assert.deepStrictEqual(ids('MER'), ['mermaid']);
assert.deepStrictEqual(ids('圖'), ['image','mermaid','graphviz','drawio','visio']);
assert.deepStrictEqual(ids('visio'), ['visio']);
assert.deepStrictEqual(ids('vsdx'), ['visio']);
assert.deepStrictEqual(ids('heading'), ['h1','h2','h3','h4']);
assert.deepStrictEqual(ids('callout'), ['note','tip','important','warning','caution']);
assert.deepStrictEqual(ids('reg'), ['reg']);
assert.deepStrictEqual(ids('draw'), ['drawio']);
assert.deepStrictEqual(ids('折疊'), ['details']);
assert.deepStrictEqual([ids('引用'), ids('交叉'), ids('ref')], [['quote','ref'], ['ref'], ['ref']]);
assert.deepStrictEqual(ids('zzz'), []);
assert.deepStrictEqual(cat.itemById('task').lines, ['- [ ] ']);
assert.deepStrictEqual(cat.TABLE_SKELETON, ['| A | B | C |', '|---|---|---|', '|  |  |  |', '|  |  |  |']);
assert.deepStrictEqual(cat.itemById('math').lines, ['$$', 'x^2', '$$']);
assert.deepStrictEqual(cat.SLASH_ITEMS.filter((i) => i.pristine === false).map((i) => i.id), ['mermaid','graphviz','wavedrom','math','reg']);
// The rest of the interface the client reads: labels, hints and lines in the
// order the spec's table gives them, and the two items with no skeleton.
assert.deepStrictEqual(cat.SLASH_ITEMS.map((i) => i.label), ['文字','標題 1','標題 2','標題 3','標題 4','項目符號列表','編號列表','待辦清單','引用','程式碼','分隔線','表格','圖片','折疊區塊','交叉引用',
  '備註','提示','重要','警告','注意','Mermaid 圖','Graphviz 圖','WaveDrom 波形','數學公式','暫存器欄位','draw.io 圖','Visio 圖']);
assert.deepStrictEqual(cat.SLASH_ITEMS.map((i) => i.hint), ['','#','##','###','####','-','1.','[]','>','\x60\x60\x60','---','','','▸','也可以直接打 @',
  '[!NOTE]','[!TIP]','[!IMPORTANT]','[!WARNING]','[!CAUTION]','','','','$$','reg','','']);
assert.deepStrictEqual(cat.SLASH_ITEMS.map((i) => i.group), ['basic','basic','basic','basic','basic','list','list','list','block','block','block','block','block','block','block',
  'callout','callout','callout','callout','callout','diagram','diagram','diagram','diagram','diagram','diagram','diagram']);
assert.deepStrictEqual(cat.SLASH_ITEMS.map((i) => i.icon).slice(13), ['square-chevron-down','link','info','lightbulb','message-square-warning','triangle-alert','octagon-alert',
  'mermaid','graphviz','wavedrom','math','reg','workflow','workflow']);
assert.deepStrictEqual(cat.SLASH_ITEMS.filter((i) => i.lines === null).map((i) => i.id), ['text', 'image', 'ref', 'drawio', 'visio']);
assert.deepStrictEqual(cat.itemById('h4').lines, ['####']);
assert.deepStrictEqual(cat.itemById('details').lines, ['<details>', '<summary>標題</summary>', '…', '</details>']);
assert.deepStrictEqual(cat.itemById('warning').lines, ['> [!WARNING]', '> ']);
assert.deepStrictEqual(['note','tip','important','warning','caution'].map((id) => cat.itemById(id).kind), ['callout','callout','callout','callout','callout']);
assert.strictEqual(cat.itemById('details').kind, 'html');
assert.strictEqual(cat.itemById('drawio').kind, 'drawio');
{
  // 暫存器欄位: a WaveDrom reg fence whose fields add up to 32 bits.
  const reg = cat.itemById('reg').lines;
  assert.strictEqual(reg[0], '\x60\x60\x60wavedrom');
  assert.strictEqual(reg[reg.length - 1], '\x60\x60\x60');
  const body = reg.slice(1, -1).join('\n');
  const bits = (body.match(/bits: (\d+)/g) || []).map((b) => Number(b.slice(6))).reduce((a, b) => a + b, 0);
  assert.strictEqual(bits, 32, 'the reg skeleton is 32 bits');
  // eslint-disable-next-line no-new-func
  assert.ok(Array.isArray(new Function('return (' + body + ')')().reg), 'the reg skeleton is a { reg: [...] } object');
}
assert.deepStrictEqual(cat.itemById('h3').lines, ['###']);
assert.deepStrictEqual(cat.itemById('ol').lines, ['1.']);
assert.deepStrictEqual(cat.itemById('quote').lines, ['>']);
assert.deepStrictEqual(cat.itemById('code').lines, ['\x60\x60\x60', '', '\x60\x60\x60']);
assert.deepStrictEqual(cat.itemById('divider').lines, ['---']);
assert.deepStrictEqual(cat.itemById('mermaid').lines, ['\x60\x60\x60mermaid', 'graph TD', '  A --> B', '\x60\x60\x60']);
assert.deepStrictEqual(cat.itemById('graphviz').lines, ['\x60\x60\x60dot', 'digraph { a -> b }', '\x60\x60\x60']);
assert.deepStrictEqual(cat.itemById('wavedrom').lines, ['\x60\x60\x60wavedrom', "{ signal: [{ name: 'clk', wave: 'p....' }] }", '\x60\x60\x60']);
assert.strictEqual(cat.itemById('nope'), null);
assert.deepStrictEqual(ids('TaBlE'), ['table'], 'case-insensitive');
assert.deepStrictEqual(ids('able'), [], 'prefix, not substring');
// v3.15.0 T3: the Markdown shortcut matcher (D3) and the lines a match
// writes (D5 skeletons when nothing follows the caret). NBSP is written as an
// escape: a contenteditable often types a trailing space as U+00A0.
const ms = cat.matchShortcut;
assert.deepStrictEqual(ms('## ', false), { kind: 'heading', depth: 2 });
assert.deepStrictEqual(ms('##\u00a0', false), { kind: 'heading', depth: 2 });
assert.deepStrictEqual(ms('###### ', true), { kind: 'heading', depth: 6 });
assert.strictEqual(ms('####### ', true), null);
assert.deepStrictEqual([ms('- ', true), ms('* ', true)], [{ kind: 'ul' }, { kind: 'ul' }]);
assert.deepStrictEqual([ms('-\u00a0', true), ms('*\u00a0', false)], [{ kind: 'ul' }, { kind: 'ul' }]);
assert.deepStrictEqual(ms('12. ', true), { kind: 'ol', start: 12 });
assert.deepStrictEqual(ms('3.\u00a0', false), { kind: 'ol', start: 3 });
assert.deepStrictEqual([ms('[] ', true), ms('[ ] ', true)], [{ kind: 'task' }, { kind: 'task' }]);
assert.deepStrictEqual(ms('[ ]\u00a0', true), { kind: 'task' });
assert.deepStrictEqual(ms('> ', false), { kind: 'quote' });
assert.deepStrictEqual(ms('>\u00a0', true), { kind: 'quote' });
assert.deepStrictEqual([ms('\x60\x60\x60', true), ms('\x60\x60\x60', false)], [{ kind: 'code' }, null]);
assert.deepStrictEqual([ms('---', true), ms('---', false)], [{ kind: 'divider' }, null]);
assert.deepStrictEqual([ms('a## ', true), ms('#', true), ms('1.', true)], [null, null, null]);
assert.deepStrictEqual([ms('## x', true), ms(' ## ', true), ms('1234567890. ', true), ms('+ ', true)], [null, null, null, null]);
assert.deepStrictEqual(cat.shortcutLines({ kind: 'heading', depth: 2 }, []), ['##']);
assert.deepStrictEqual(cat.shortcutLines({ kind: 'heading', depth: 2 }, ['']), ['##']);
assert.deepStrictEqual(cat.shortcutLines({ kind: 'heading', depth: 2 }, ['Title']), ['## Title']);
assert.deepStrictEqual(cat.shortcutLines({ kind: 'heading', depth: 1 }, ['a', 'b']), ['# a b'], 'a heading is one line');
assert.deepStrictEqual(cat.shortcutLines({ kind: 'ul' }, []), ['-']);
assert.deepStrictEqual(cat.shortcutLines({ kind: 'ul' }, ['x', 'y']), ['- x', '  y']);
assert.deepStrictEqual(cat.shortcutLines({ kind: 'task' }, []), ['- [ ] ']);
assert.deepStrictEqual(cat.shortcutLines({ kind: 'task' }, ['x']), ['- [ ] x']);
assert.deepStrictEqual(cat.shortcutLines({ kind: 'ol', start: 3 }, []), ['3.']);
assert.deepStrictEqual(cat.shortcutLines({ kind: 'ol', start: 3 }, ['x']), ['3. x']);
assert.deepStrictEqual(cat.shortcutLines({ kind: 'ol', start: 12 }, ['x', 'y']), ['12. x', '    y']);
assert.deepStrictEqual(cat.shortcutLines({ kind: 'quote' }, []), ['>']);
assert.deepStrictEqual(cat.shortcutLines({ kind: 'quote' }, ['a', 'b']), ['> a', '> b']);
assert.deepStrictEqual(cat.shortcutLines({ kind: 'code' }, []), ['\x60\x60\x60', '', '\x60\x60\x60']);
assert.deepStrictEqual(cat.shortcutLines({ kind: 'divider' }, []), ['---']);
// v3.18.0 T4 (design §5.2, PR-8): in a list item's continuation paragraph
// (a committed one or a depth transient) the menu offers 文字 only, whatever the
// query; with no context, or a false flag, the filter is unchanged.
assert.deepStrictEqual(cat.filterSlashItems('', { listPara: true }).map((i) => i.id), ['text', 'ref']);
assert.deepStrictEqual(cat.filterSlashItems('p', { listPara: true }).map((i) => i.id), ['text']);
assert.deepStrictEqual(cat.filterSlashItems('表', { listPara: true }).map((i) => i.id), []);
assert.deepStrictEqual(cat.filterSlashItems('h', { listPara: true }).map((i) => i.id), []);
assert.strictEqual(cat.filterSlashItems('', { listPara: false }).length, 27);
// v3.18.0 T5 ruling R22: a depth paragraph made from a nested item also
// offers the three list items, nothing else.
assert.deepStrictEqual(cat.filterSlashItems('', { listPara: true, listItems: ['ul', 'ol', 'task'] }).map((i) => i.id), ['text', 'ul', 'ol', 'task', 'ref']);
// v3.18.1 K12: only the kinds the caller names, in menu order.
assert.deepStrictEqual(cat.filterSlashItems('', { listPara: true, listItems: ['task', 'ol'] }).map((i) => i.id), ['text', 'ol', 'task', 'ref']);
assert.deepStrictEqual(cat.filterSlashItems('', { listPara: true, listItems: [] }).map((i) => i.id), ['text', 'ref']);
assert.deepStrictEqual(cat.filterSlashItems('表', { listPara: true, listItems: ['ul', 'ol', 'task'] }).map((i) => i.id), []);
assert.deepStrictEqual(cat.filterSlashItems('', { listPara: false, listItems: ['ul'] }).length, 27);
assert.deepStrictEqual(cat.filterSlashItems('表', {}).map((i) => i.id), ['table']);
console.log('block-catalog.test.js OK');
