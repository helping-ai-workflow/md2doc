'use strict';
const assert = require('assert');
const tm = require('../lib/editor/toolbar-model.js');

let checks = 0;
function eq(actual, expected, msg) {
  assert.deepStrictEqual(actual, expected, msg + '\n  actual:   ' + JSON.stringify(actual) +
    '\n  expected: ' + JSON.stringify(expected));
  checks += 1;
}
function ok(cond, msg) {
  assert.ok(cond, msg);
  checks += 1;
}

// --- BUTTONS roster ----------------------------------------------------------

ok(Array.isArray(tm.BUTTONS), 'BUTTONS is an array');
eq(tm.BUTTONS.length, 27, '27 顆（v3.10.0 移除原始碼模式；v3.21.1 加的拍照模式 v3.21.3 搬到大綱標頭；v3.26.0 加了匯出；v3.27.0 加尋找與取代、鍵盤快捷鍵；v3.42.0 加頁面／並排／原始碼；v3.53.0 加版本與審閱）');
ok(!tm.BUTTONS.some((b) => b.id === 'capture'), 'v3.21.3: the camera lives in the outline header, not the toolbar');
ok(!tm.BUTTONS.some((b) => b.id === 'preview'), 'the source-mode button is gone');

const ids = tm.BUTTONS.map((b) => b.id);
eq(new Set(ids).size, ids.length, 'button ids have no duplicates');

for (const b of tm.BUTTONS) {
  ok(typeof b.id === 'string' && b.id.length > 0, 'button has string id: ' + JSON.stringify(b));
  ok(typeof b.group === 'string' && b.group.length > 0, 'button has string group: ' + b.id);
  ok(typeof b.label === 'string', 'button has string label: ' + b.id);
  ok(typeof b.icon === 'string', 'button has string icon: ' + b.id);
  ok(typeof b.title === 'string', 'button has string title: ' + b.id);
}

// BUTTONS is a frozen array, and each entry is frozen too.
ok(Object.isFrozen(tm.BUTTONS), 'BUTTONS array is frozen');
ok(tm.BUTTONS.every((b) => Object.isFrozen(b)), 'every button object is frozen');

// --- GROUPS --------------------------------------------------------------

eq(tm.GROUPS, ['file', 'history', 'block', 'inline', 'indent', 'insert', 'view'],
  'seven groups, spec render order (v3.4.0 §3 adds file at the front)');

// GROUPS 攤平後（依 GROUPS 順序抓出屬於每個 group 的 button id）等於 BUTTONS 的 id 集合
const flattened = [];
for (const g of tm.GROUPS) {
  for (const b of tm.BUTTONS) {
    if (b.group === g) flattened.push(b.id);
  }
}
eq(new Set(flattened), new Set(ids), 'GROUPS 攤平後的 id 集合等於 BUTTONS 的 id 集合');
eq(flattened.length, ids.length, 'every button belongs to exactly one known group');

// group id set is exactly the six named groups, and every button's group is one of them
for (const b of tm.BUTTONS) {
  ok(tm.GROUPS.includes(b.group), 'button ' + b.id + ' belongs to a known group');
}

// exact roster from spec §4 table, per-group in render order
const expectedByGroup = {
  file: ['save', 'export', 'review'],
  history: ['undo', 'redo'],
  block: ['headings', 'quote', 'code', 'list', 'ordered-list', 'check'],
  inline: ['bold', 'italic', 'strike', 'inline-code', 'link'],
  indent: ['outdent', 'indent'],
  insert: ['table', 'insert-before', 'insert-after', 'line', 'image'],
  view: ['find', 'view-mode', 'outline', 'shortcuts'],
};
for (const g of tm.GROUPS) {
  eq(tm.BUTTONS.filter((b) => b.group === g).map((b) => b.id), expectedByGroup[g],
    'group ' + g + ' roster matches spec §4 table');
}

// v3.26.0: 匯出 sits directly after 存檔, before the first separator.
eq(ids.slice(0, 3), ['save', 'export', 'review'], 'export right after save, 版本與審閱 right after export');
eq(tm.BUTTONS[1].icon, 'download', 'export draws the Lucide download icon');
eq(tm.BUTTONS[1].title, '匯出', 'export title / aria-label is 匯出');

// v3.26.0: never disabled except while an export runs — no block, a clean
// document, a continuation paragraph, an empty transient all leave it on.
{
  const ctxs = [
    { blockType: null }, { blockType: undefined, dirty: false }, { dirty: true },
    { inListPara: true }, { transient: 'empty' }, { blockType: 'heading', headingDepth: 1 },
  ];
  for (const o of ctxs) {
    eq(tm.deriveState(Object.assign({ blockType: 'paragraph', indent: 0 }, o)).export.disabled, false,
      'export enabled for ' + JSON.stringify(o));
  }
  eq(tm.deriveState({ blockType: 'paragraph', exporting: true }).export.disabled, true, 'export disabled while exporting');
  eq(tm.deriveState({ blockType: null, exporting: true }).export.disabled, true, 'export disabled while exporting, no block');
  eq(tm.deriveState({ blockType: 'paragraph', exporting: true }).save.disabled, true, 'exporting touches nothing else');
}

// --- deriveState: every button gets an entry --------------------------------

function baseCtx(overrides) {
  return Object.assign({
    blockType: 'paragraph',
    indent: 0,
    headingDepth: undefined,
    inList: false,
    listOrdered: false,
    hasSelection: false,
    mode: 'edit',
  }, overrides || {});
}

{
  const state = tm.deriveState(baseCtx());
  for (const id of ids) {
    ok(Object.prototype.hasOwnProperty.call(state, id), 'deriveState entry exists for ' + id);
    ok(typeof state[id].active === 'boolean', id + '.active is boolean');
    ok(typeof state[id].mixed === 'boolean', id + '.mixed is boolean');
    ok(typeof state[id].disabled === 'boolean', id + '.disabled is boolean');
  }
}

// --- H2 heading block --------------------------------------------------------

{
  const state = tm.deriveState(baseCtx({ blockType: 'heading', headingDepth: 2 }));
  eq(state.headings.active, true, 'H2 block makes headings.active true');
  eq(state.headings.label, 'H2', 'H2 block sets headings.label to H2');
}

// non-heading block: headings not active, label falls back to 'H'
{
  const state = tm.deriveState(baseCtx({ blockType: 'paragraph' }));
  eq(state.headings.active, false, 'paragraph block: headings not active');
  eq(state.headings.label, 'H', 'non-heading label defaults to H');
}

// --- ordered vs unordered list -----------------------------------------------

{
  const state = tm.deriveState(baseCtx({ blockType: 'li', inList: true, listOrdered: true, indent: 1 }));
  eq(state['ordered-list'].active, true, 'ordered list: ordered-list active');
  eq(state.list.active, false, 'ordered list: list not active');
}

{
  const state = tm.deriveState(baseCtx({ blockType: 'li', inList: true, listOrdered: false, indent: 1 }));
  eq(state.list.active, true, 'unordered list: list active');
  eq(state['ordered-list'].active, false, 'unordered list: ordered-list not active');
}

// v3.10.0: the whole-document source mode and its button are gone; the
// state object has no entry for it either.
{
  const st = tm.deriveState(baseCtx({}));
  ok(!('preview' in st), 'deriveState has no preview entry');
}

// --- fix round 1, Minor: bold/italic tooltips must not promise keybindings --
// that don't exist. client.js only wires Ctrl+Z / Ctrl+Y / Ctrl+Enter /
// Ctrl+S. undo/redo name real bindings and keep them; bold/italic don't.

{
  const bold = tm.BUTTONS.find((b) => b.id === 'bold');
  const italic = tm.BUTTONS.find((b) => b.id === 'italic');
  eq(bold.title, '粗體', 'bold title carries no shortcut hint');
  eq(italic.title, '斜體', 'italic title carries no shortcut hint');
  ok(!/Ctrl/i.test(bold.title), 'bold title never mentions Ctrl');
  ok(!/Ctrl/i.test(italic.title), 'italic title never mentions Ctrl');

  const undo = tm.BUTTONS.find((b) => b.id === 'undo');
  const redo = tm.BUTTONS.find((b) => b.id === 'redo');
  ok(/Ctrl\+Z/i.test(undo.title), 'undo title still names its real Ctrl+Z binding');
  ok(/Ctrl\+Y/i.test(redo.title), 'redo title still names its real Ctrl+Y binding');
}

// --- fix round 1, Minor: check is a block-group conversion target, not -----
// gated on already being in a list (that made it dead for the primary case:
// converting a bare paragraph into a task-list item). It follows the same
// rule as its block-group siblings quote/code/list/ordered-list — no extra
// gate beyond the shared no-block / source-mode rules.

{
  const state = tm.deriveState(baseCtx({ blockType: 'paragraph', inList: false }));
  eq(state.check.disabled, false, 'check is enabled on a bare paragraph, not gated on inList');
  eq(state.quote.disabled, false, "check's block-group sibling quote is enabled too, for comparison");
}
{
  const state = tm.deriveState(baseCtx({ blockType: 'li', inList: true, listOrdered: true, indent: 1 }));
  eq(state.check.disabled, false, 'check stays enabled inside a list too');
}

// --- indent / outdent ---------------------------------------------------------

// not in a list: both outdent and indent disabled
{
  const state = tm.deriveState(baseCtx({ inList: false, indent: 2 }));
  eq(state.outdent.disabled, true, 'not in list: outdent disabled');
  eq(state.indent.disabled, true, 'not in list: indent disabled');
}

// in a list, indent 0: outdent disabled, indent enabled
{
  const state = tm.deriveState(baseCtx({ inList: true, indent: 0 }));
  eq(state.outdent.disabled, true, 'indent 0: outdent disabled');
  eq(state.indent.disabled, false, 'indent 0: indent (increase) still enabled');
}

// in a list, indent > 0: neither disabled
{
  const state = tm.deriveState(baseCtx({ inList: true, indent: 1 }));
  eq(state.outdent.disabled, false, 'in list, indent 1: outdent enabled');
  eq(state.indent.disabled, false, 'in list, indent 1: indent enabled');
}

// --- no block (rerenderAll zeroed state) -------------------------------------

{
  const state = tm.deriveState(baseCtx({ blockType: null }));
  // v3.26.0: + export; v3.27.0: + the two panels (find, shortcuts), which touch no block.
  const allowed = new Set(['undo', 'redo', 'outline', 'export', 'review', 'find', 'view-mode', 'shortcuts']);
  for (const id of ids) {
    if (allowed.has(id)) {
      eq(state[id].disabled, false, id + ' stays enabled with no block');
    } else {
      eq(state[id].disabled, true, id + ' is disabled with no block');
    }
  }
}

// v3.27.0: 尋找與取代 and 鍵盤快捷鍵 are pressed while their panel is open,
// and only then; both sit in the view group, find left of outline, shortcuts last.
{
  const closed = tm.deriveState(baseCtx({}));
  eq([closed.find.active, closed.shortcuts.active], [false, false], 'panels closed: neither pressed');
  const open = tm.deriveState(baseCtx({ findOpen: true, shortcutsOpen: true }));
  eq([open.find.active, open.shortcuts.active], [true, true], 'panels open: both pressed');
  eq([tm.BUTTONS.find((b) => b.id === 'find').toggle, tm.BUTTONS.find((b) => b.id === 'shortcuts').toggle], [true, true], 'both are toggles');
  eq(ids.slice(-4), ['find', 'view-mode', 'outline', 'shortcuts'], 'the view button right after find, shortcuts the last button');
  eq([tm.BUTTONS.find((b) => b.id === 'find').icon, tm.BUTTONS.find((b) => b.id === 'shortcuts').icon], ['search', 'keyboard'], 'their icons');
  eq([tm.BUTTONS.find((b) => b.id === 'find').title, tm.BUTTONS.find((b) => b.id === 'shortcuts').title], ['尋找與取代 (Ctrl+F)', '鍵盤快捷鍵'], 'their titles');
}

// v3.42.0: the Markdown pane. The button carries the view's own icon and title;
// with the pane up only what acts on the whole document, or at its caret, is on.
{
  const viewButton = { icon: 'code', title: 'T' };
  eq(tm.deriveState(baseCtx({ viewButton }))['view-mode'].icon, 'code', 'the icon follows the view');
  const st = tm.deriveState(baseCtx({ blockType: null, dirty: true, mdPane: true, viewButton }));
  eq(ids.filter((id) => !st[id].disabled), ['save', 'export', 'review', 'undo', 'redo', 'image', 'find', 'view-mode', 'shortcuts'], 'what stays on over the pane');
  const inBlock = tm.deriveState(baseCtx({ hasSelection: true, dirty: false, exporting: true, mdPane: true, viewButton }));
  eq(ids.filter((id) => !inBlock[id].disabled), ['review', 'undo', 'redo', 'image', 'find', 'view-mode', 'shortcuts'], 'a clean document has nothing to save; an export is running');
}

{
  const state = tm.deriveState(baseCtx({ blockType: undefined }));
  eq(state.bold.disabled, true, 'undefined blockType is also treated as no-block');
  eq(state.undo.disabled, false, 'undo stays enabled with undefined blockType');
}

// --- purity: no document/window/navigator reference in source --------------
//
// No `window.` assertion here, deliberately: the module's own header comment
// documents the UMD injection target as `window.md2docToolbarModel`, so a
// naive `!/\bwindow\./.test(src)` guard would red on that comment, not on a
// real violation. The promise still holds at runtime — the UMD wrapper picks
// `root = typeof self !== 'undefined' ? self : this`, never a bare `window`
// — this file just cannot assert it by source-text search the way it does
// for `document.`/`navigator.`. Don't add the assertion; it fails on the
// header, not on a regression.

{
  const src = require('fs').readFileSync(require.resolve('../lib/editor/toolbar-model.js'), 'utf8');
  ok(!/\bdocument\./.test(src), 'module source never references document.');
  ok(!/\bnavigator\./.test(src), 'module source never references navigator.');
}

// v3.2.0: hasSelection 真的被讀取（v3.1.0 只收不讀）
{
  const base = { blockType: 'paragraph', indent: 0, headingDepth: 1,
                 inList: false, listOrdered: false, mode: 'edit' };
  const withSel = tm.deriveState(Object.assign({}, base, { hasSelection: true }));
  const noSel = tm.deriveState(Object.assign({}, base, { hasSelection: false }));
  for (const id of ['bold', 'italic', 'strike', 'inline-code', 'link']) {
    assert.strictEqual(withSel[id].disabled, false, id + ' 有選取時 enabled');
    assert.strictEqual(noSel[id].disabled, true, id + ' 沒選取時 disabled');
  }
  // 非行內格式鈕不受 hasSelection 影響
  assert.strictEqual(withSel.quote.disabled, noSel.quote.disabled,
    'quote 不隨 hasSelection 改變');
}

// v3.3.0 (F2): ctx.marks 的四個值各自對到什麼。deriveState 不看 DOM，也不
// 知道 'inert' 是怎麼算出來的（那是 client.js 的 selectionMarkStates()）——
// 它只負責把每個 tag 的答案翻成該顆按鈕的 active / mixed / disabled。
{
  const base = { blockType: 'paragraph', indent: 0, headingDepth: 1, inList: false,
                 listOrdered: false, hasSelection: true, mode: 'edit' };
  const mk = (m) => tm.deriveState(Object.assign({}, base, { marks: m }));

  const whole = mk({ STRONG: 'whole', EM: 'none', DEL: 'none', CODE: 'none', A: 'none' });
  eq(whole.bold, { active: true, mixed: false, disabled: false }, 'whole -> bold pressed in');
  eq(whole.italic, { active: false, mixed: false, disabled: false }, 'whole 只影響自己那顆');

  const partial = mk({ STRONG: 'partial', EM: 'none', DEL: 'none', CODE: 'none', A: 'none' });
  eq(partial.bold, { active: false, mixed: true, disabled: false }, 'partial -> bold mixed，而且仍可按');

  const none = mk({ STRONG: 'none', EM: 'none', DEL: 'none', CODE: 'none', A: 'none' });
  eq(none.bold, { active: false, mixed: false, disabled: false }, 'none -> bold 既不 active 也不 mixed');

  const inert = mk({ STRONG: 'inert', EM: 'inert', DEL: 'inert', CODE: 'inert', A: 'none' });
  eq(inert.bold, { active: false, mixed: false, disabled: true }, 'inert -> bold disabled');
  eq(inert.link, { active: false, mixed: false, disabled: false },
    'inert 是 per-tag 的：同一次 marks 裡 A 是 none，link 就不該被停用');

  // marks 缺席（client 在沒有可格式化選取時交 null）不得憑空點亮任何一顆。
  for (const m of [null, undefined]) {
    const st = tm.deriveState(Object.assign({}, base, { marks: m }));
    for (const id of ['bold', 'italic', 'strike', 'inline-code', 'link']) {
      eq({ active: st[id].active, mixed: st[id].mixed }, { active: false, mixed: false },
        'marks=' + String(m) + ' 時 ' + id + ' 不得 active/mixed');
    }
  }
}

// v3.2.0: toggle 欄位存在，且恰好標在 deriveState 會設 active 的那些鈕上。
//
// Final review item 11: 這條原本把答案硬寫成
// ['code','headings','list','ordered-list','preview','quote'] ——那正好是這次
// 改動想要停止手抄的那份清單。硬寫的版本對「deriveState 新增第七顆會設
// active 的鈕、但 BUTTONS 那邊忘了標 toggle: true」完全無感：兩邊都還是六，
// 測試照樣綠。改成掃一組 ctx 矩陣、把**實際**出現過 active: true 的 id 收集
// 起來，再跟 BUTTONS 上的 toggle 旗標比對；兩邊一漂就紅。
{
  // v3.10.0: no mode dimension any more — the whole-document source mode
  // (and docsource.js, which owned the mode roster) was removed.
  const BLOCK_TYPES = [null, undefined, 'paragraph', 'heading', 'blockquote',
    'code', 'li', 'table', 'image', 'html', 'hr'];
  // v3.3.0 (F2): `marks` is the dimension that makes the five inline buttons
  // reachable at all. Without it the sweep can never observe one of them
  // active, so the flip to toggle: true reads here as a drift between the two
  // lists rather than as the thing it is. Enumerated as whole ctx values
  // rather than as one more nested loop: the tags are independent of each
  // other in deriveState (one `for` over MARK_IDS, no cross-tag term), so the
  // full cross-product of every state on every tag would blow the run up and
  // observe nothing a uniform sweep plus a mixed row does not already reach.
  const TAGS = Object.keys(tm.MARK_TAG_BY_ID).map((id) => tm.MARK_TAG_BY_ID[id]);
  const uniform = (v) => { const o = {}; for (const t of TAGS) o[t] = v; return o; };
  const MARK_CTXS = [undefined, null, uniform('whole'), uniform('partial'),
    uniform('none'), uniform('inert'),
    { STRONG: 'whole', EM: 'partial', DEL: 'none', CODE: 'inert', A: 'none' }];
  // `mixed` is as much of a lie-vector as `active`: the client writes
  // aria-pressed="mixed" from it, on the same buttons and through the same
  // gate. Collected into the SAME set the comparison uses, so a button that
  // can only ever go mixed is caught too.
  const observedActive = new Set();
  let combos = 0;
  for (const marks of MARK_CTXS) {
    for (const blockType of BLOCK_TYPES) {
      for (const inList of [false, true]) {
        for (const listOrdered of [false, true]) {
          for (const indent of [0, 1, 2]) {
            for (const headingDepth of [1, 2, 3, 4, 5, 6]) {
              for (const hasSelection of [false, true]) {
                // v3.27.0: the two panels' open flags join the sweep.
                for (const panels of [false, true]) {
                  combos++;
                  const st = tm.deriveState({ blockType, indent, headingDepth,
                    inList, listOrdered, hasSelection, marks, findOpen: panels, shortcutsOpen: panels });
                  // 不在這裡逐鈕 ok()：那會把 checks 灌到十萬級而毫無資訊量，
                  // 型別本身上面「deriveState entry exists」那段已經釘住了。
                  for (const id of ids) if (st[id].active || st[id].mixed) observedActive.add(id);
                }
              }
            }
          }
        }
      }
    }
  }
  ok(combos > 1000, 'the ctx sweep is actually broad (' + combos + ' combinations)');
  const declaredToggles = tm.BUTTONS.filter((b) => b.toggle).map((b) => b.id).sort();
  assert.deepStrictEqual(
    Array.from(observedActive).sort(),
    declaredToggles,
    'every button deriveState can set active:true or mixed:true must carry ' +
    'toggle:true, and no other button may — observed active/mixed: ' +
    JSON.stringify(Array.from(observedActive).sort()) +
    ', declared toggle: ' + JSON.stringify(declaredToggles));
  assert.strictEqual(tm.BUTTONS.every((b) => typeof b.toggle === 'boolean'), true,
    '每顆按鈕都要有 toggle 欄位（不得 undefined）');
}

// v3.4.0 §3: 儲存按鈕
{
  const save = tm.BUTTONS.find((b) => b.id === 'save');
  assert.ok(save, 'BUTTONS 必須有 save');
  assert.strictEqual(save.group, 'file', 'save 屬於 file 群組');
  assert.strictEqual(save.toggle, false, 'save 不是 toggle');
  assert.strictEqual(tm.GROUPS[0], 'file',
    'file 群組排在最前。Got ' + JSON.stringify(tm.GROUPS));
  assert.deepStrictEqual(tm.GROUPS.slice(1),
    ['history', 'block', 'inline', 'indent', 'insert', 'view'],
    '既有群組順序不得改變');

  // 髒 / 乾淨
  const dirty = tm.deriveState({ mode: 'edit', blockType: 'paragraph', dirty: true });
  assert.strictEqual(dirty.save.disabled, false, '有未存檔變更時 save 必須可按');
  const clean = tm.deriveState({ mode: 'edit', blockType: 'paragraph', dirty: false });
  assert.strictEqual(clean.save.disabled, true, '沒有變更時 save 必須是灰的');

  // 沒有任何 block 時（rerenderAll 之後的歸零狀態）仍要能存
  const noBlock = tm.deriveState({ mode: 'edit', blockType: null, dirty: true });
  assert.strictEqual(noBlock.save.disabled, false,
    'save 不得因為沒有作用中 block 就變灰 —— 未存檔的變更跟游標在哪無關');
}

{
  const icons = require('../lib/editor/icons.js');
  for (const b of tm.BUTTONS) {
    ok(icons.NAMES.includes(b.icon), 'toolbar icon is a known Lucide name: ' + b.id + ' -> ' + b.icon);
  }
  const s = icons.svg('bold', 16);
  ok(/^<svg class="ed-ico"/.test(s) && s.includes('aria-hidden="true"') && s.includes('width="16"'), 'svg() shape');
  // No whitespace between tags: it would become text nodes inside every ⠿ / ＋
  // and leak into the block's textContent (measured: 6 spaces per block).
  ok(icons.NAMES.every((n) => !/>\s+</.test(icons.svg(n, 16))), 'icon markup has no whitespace text nodes');
  ok(!/<\/script/i.test(require('fs').readFileSync(require.resolve('../lib/editor/icons.js'), 'utf8')), 'icons.js is inlined into a script tag');
  // v3.15.0 T1 (R43 M7): the "/" menu's catalogue is inlined the same way.
  ok(!/<\/script/i.test(require('fs').readFileSync(require.resolve('../lib/editor/block-catalog.js'), 'utf8')), 'block-catalog.js is inlined into a script tag');
}

// --- v3.14.0 T4: the toolbar on a transient paragraph ----------------------------
{
  const base = { blockType: 'paragraph', indent: null, inList: false, hasSelection: false, dirty: false };
  const s = tm.deriveState(Object.assign({ transient: 'empty' }, base));
  // v3.15.0 T2 (D11, R25): migrated from "disables only the five buttons" —
  // quote, numbered and check now insert their skeleton on an empty one.
  eq(['quote', 'ordered-list', 'check', 'indent', 'outdent', 'table', 'list', 'code', 'line', 'image', 'insert-after'].map((id) => s[id].disabled),
    [false, false, false, true, true, false, false, false, false, false, false], 'an empty transient disables only indent and outdent');
  const t = tm.deriveState(Object.assign({ transient: 'text' }, base));
  eq(['quote', 'ordered-list', 'check'].map((id) => t[id].disabled), [false, false, false], 'a transient with text disables nothing extra');
}

// --- v3.18.0 T4 (design §6, PR-8): a list item's continuation paragraph ------------
// (a committed one or a depth transient) takes text only: the block group, 表格,
// 分隔線 and 圖片 are off; inline marks, 在上方／在下方插入, undo / save stay as they were.
{
  const base = { blockType: 'paragraph', indent: 1, inList: false, hasSelection: true, dirty: true };
  const s = tm.deriveState(Object.assign({ inListPara: true }, base));
  eq(['headings', 'quote', 'code', 'list', 'ordered-list', 'check', 'table', 'line', 'image'].map((id) => s[id].disabled),
    [true, true, true, true, true, true, true, true, true], 'inListPara disables the block group, table, line and image');
  eq(['bold', 'italic', 'strike', 'inline-code', 'link', 'insert-before', 'insert-after', 'undo', 'redo', 'save', 'outline'].map((id) => s[id].disabled),
    [false, false, false, false, false, false, false, false, false, false, false], 'inListPara keeps the inline marks, the inserts and the rest');
  const t = tm.deriveState(Object.assign({ inListPara: true, transient: 'empty' }, base));
  eq(['table', 'quote', 'insert-after'].map((id) => t[id].disabled), [true, true, false], 'an empty depth transient: the same');
  const plain = tm.deriveState(Object.assign({ inListPara: false }, base));
  eq(['table', 'quote', 'line', 'image'].map((id) => plain[id].disabled), [false, false, false, false], 'a plain paragraph is unchanged');
  // v3.18.0 final review I1 (R22): an empty depth transient made from a nested
  // item makes a sibling item with 清單 / 編號 / 待辦 — the client names the ids
  // that would (ctx.listParaItems); the rest of the block group stays off.
  const li = tm.deriveState(Object.assign({ inListPara: true, transient: 'empty', listParaItems: ['list', 'ordered-list', 'check'] }, base));
  eq(['list', 'ordered-list', 'check'].map((id) => li[id].disabled), [false, false, false], 'listParaItems turns the named list buttons on');
  eq(['headings', 'quote', 'code', 'table', 'line', 'image'].map((id) => li[id].disabled),
    [true, true, true, true, true, true], 'listParaItems leaves the other block buttons off');
  const one = tm.deriveState(Object.assign({ inListPara: true, transient: 'empty', listParaItems: ['check'] }, base));
  eq(['list', 'ordered-list', 'check'].map((id) => one[id].disabled), [true, true, false], 'only the named ids');
  const foreign = tm.deriveState(Object.assign({ inListPara: true, listParaItems: ['table', 'quote'] }, base));
  eq(['table', 'quote'].map((id) => foreign[id].disabled), [true, true], 'an id outside the three list buttons is ignored');
}

console.log('toolbar-model.test.js OK (' + checks + ' checks)');
