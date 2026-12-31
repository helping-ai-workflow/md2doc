'use strict';
// Random edits while the server draws nothing, and the same edits with a server
// that does: the two files have to be equal (lib/editor/page/held-writes.js). Each
// step goes to a block by a click and types in it, replaces its text, takes back
// what it typed, empties it, or does nothing at all (now and then with the server back for one step); then the server is back and one
// more key is pressed. After every click the caret has to be in the block clicked.
// (A code block is clicked with the server there, and typed in without it.)
//
// strike(): an action the server does not draw (Enter, Backspace, Tab, a move, a
// conversion, the menus, a paste, ...) and a word typed right after it, some at once.
// Every word typed has to be in the file at the end, once, behind the text the caret
// stood behind, and so has all the text nothing was done to.
//
// wander(), mix(), keep(): see there.
//   test/editor-click.test.js runs the seeds of the suite;
//   node test/tools/held-random.js [first seed] [how many] [engine] runs others.
//   LATE=60: on a page that is slow to replay (held-order.js, late()).
const assert = require('assert');
const { random } = require('./list-random.js');
const order = require('./held-order.js');

const DOC = '# Head\n\nAlpha _one_.\n\nBeta two.\n\n- aaa\n- bbb _it_\n  - kkk\n- ccc\n\n> Quote\n\n| h |\n|---|\n| cell |\n\nUnder\n=====\n\nEnd.\n\n*   star\n*   star2\n\n1) num\n3) num3\n\n>said __q__\n>lazy *z*\n\nh1|h2\n:-|--:\nc1|c2   \n\n```js\nlet x;\n```\n\n1. item\n\n   ~~~\n   inner\n   ~~~\n\n> said\n>\n> ```\n> told\n> ```\n';
// [the block, by its text at the start; can it be emptied and left so; is it only ever
// clicked: spelled as the page would not write it, so a write of it shows]
const BLOCKS = [['Head'], ['Alpha one.', true], ['Beta two.', true], ['aaa'], ['bbb it'], ['kkk'], ['ccc'], ['Quote'], ['cell'], ['End.', true],
  ['let x;', 'code'], ['inner', 'code'], ['told', 'code'],
  ['Under', false, true], ['star2', false, true], ['num3', false, true], ['said q', false, true], ['c1', false, true]];
const AFTER = ['Control+s', 'Enter', 'Tab', 'Backspace', 'Delete', 'x', 'Control+Shift+ArrowUp', 'Control+d'];

function script(seed) {
  const r = random(seed);
  const steps = [];
  for (let i = 0, n = 2 + r.int(5); i < n; i++) {
    const b = r.pick(BLOCKS);
    steps.push({ block: BLOCKS.indexOf(b), op: b[2] ? 'nothing' : r.pick(['nothing', 'nothing', 'type', 'type', 'replace', 'back', b[1] === true ? 'empty' : 'type']), word: 'w' + seed + 'n' + i, up: r.chance(0.15) });
  }
  const last = r.int(BLOCKS.length - 8);
  steps.push({ block: last, op: 'nothing', last: true });
  return { steps, after: r.pick(AFTER), home: r.chance(0.3) };
}

const noticeOf = (page) => page.evaluate(() => (document.querySelector('.ed-conflict .ed-msg-text') || {}).textContent || null);

// `drive`: { page, quiet, fail(on), disk() }. Answers the file.
async function play(drive, seed, fails) {
  const { page, quiet } = drive;
  const { steps, after, home } = script(seed);
  const said = [];
  const now = BLOCKS.map((b) => b[0]);
  const gone = new Set();
  for (const s of steps) {
    const code = BLOCKS[s.block][1] === 'code';
    if (fails) await drive.fail(!s.up && !s.last && !code);
    if (gone.has(s.block)) continue;
    const at = page.locator(code ? '.content pre' : '.content .ed-wys-armed, .content .ed-wys-cell').filter({ hasText: now[s.block] }).last();
    await at.click();
    await quiet(page);
    if (code && fails) await drive.fail(!s.up);
    const where = await page.evaluate(() => document.activeElement.textContent.trim());
    assert.ok(where.includes(now[s.block]), 'seed ' + seed + ': the caret is in ' + JSON.stringify(where) + ', clicked ' + now[s.block] + ' after ' + said.join(', '));
    said.push(now[s.block] + ' ' + s.op);
    if (s.op === 'nothing') continue;
    await page.keyboard.press('End');
    if (s.op === 'type' || s.op === 'back') await page.keyboard.type(s.word);
    if (s.op === 'back') for (let i = 0; i < s.word.length; i++) await page.keyboard.press('Backspace');
    if (s.op === 'replace') { await page.keyboard.press('Control+a'); await page.keyboard.type(s.word); now[s.block] = s.word; }
    if (s.op === 'type') now[s.block] += s.word;
    if (s.op === 'empty') { await page.keyboard.press('Control+a'); await page.keyboard.press('Backspace'); gone.add(s.block); }
  }
  await page.keyboard.press(home ? 'Home' : 'End');
  await page.keyboard.press(after);
  await quiet(page);
  // What was held is written first, and then the one key does what it does.
  assert.ok(!/請重試/.test(await noticeOf(page) || ''), 'seed ' + seed + ': the key was asked for again after ' + said.join(', ') + ', ' + after);
  await page.keyboard.press('Control+s');
  await quiet(page);
  const notice = await noticeOf(page);
  return { said: said.concat(home ? 'Home' : 'End', after).join(', '), file: drive.disk(), notice };
}

// `held`, `plain`: the two hands.
async function compare(plain, held, seed) {
  const [h, p] = await Promise.all([play(held, seed, true), play(plain, seed, false)]);
  assert.strictEqual(h.file, p.file, 'seed ' + seed + ': ' + h.said + ' (' + h.notice + ')');
}

// ── strike() ───────────────────────────────────────────────────────────────
const STRIKE_DOC = '# D\n\nAlpha one.\n\n## Beta two\n\n- aaa a1\n- bbb b1\n  - kkk k1\n- ccc c1\n\n  ddd d1\n- eee e1\n\n  ```\n  ql\n  ```\n- fff f1\n\n> Quote q1\n\n1. n1 one\n2. n2 two\n\n- [ ] task t1\n\nGamma three.\n\n```\nlet x;\n```\n\nEnd z1.\n';
const STRUCK = ['Alpha one.', 'Beta two', 'aaa a1', 'bbb b1', 'kkk k1', 'ccc c1', 'ddd d1', 'eee e1', 'fff f1', 'Quote q1', 'n2 two', 'task t1', 'Gamma three.'];
const KEYS = ['Enter', 'Backspace', 'Delete', 'Tab', 'Shift+Tab', 'Control+d', 'Control+Shift+ArrowUp', 'Control+Shift+ArrowDown',
  'Control+Alt+0', 'Control+Alt+2', 'Control+Alt+3'];
function strikes(seed) {
  const r = random(seed);
  const steps = [];
  for (let i = 0, n = 1 + r.int(3); i < n; i++) {
    const act = r.pick([['key'], ['key'], ['key'], ['type'], ['paste'], ['menu'], ['plus'], ['code']])[0];
    steps.push({ act, on: r.pick(act === 'menu' || act === 'plus' ? STRUCK.filter((x) => x !== 'ddd d1') : STRUCK), // (a second paragraph of an item has no ⠿)
       place: r.pick(['Home', 'Home', 'End', 'mid']), key: r.pick(KEYS), text: r.pick(['# ', '- ', '> ', '1. ']),
      paste: r.pick([['pp', ''], ['pp\n\nzz', ''], ['ppp', '<p>p<b>p</b>p</p>'], ['pp zz', '<p>p<b>p</b></p><p>zz</p>']]), menu: r.pick(['建立副本', '上移', '刪除', '下移', ['轉換成', '編號列表'], ['轉換成', '項目符號列表'], ['轉換成', '引用'], ['轉換成', '文字']]),
      word: 'W' + seed + 'x' + i + 'w', fast: r.chance(0.4), up: r.chance(0.2) });
  }
  return steps;
}
// The caret's own surface up to the caret, letters and digits only.
const before = (page) => page.evaluate(() => {
  const a = document.activeElement;
  if (!a || a === document.body) return null;
  if (a.value !== undefined) return a.value.slice(0, a.selectionStart).split('\n').pop().replace(/[^A-Za-z0-9]/g, '');
  const sel = getSelection();
  if (!sel.rangeCount || !a.contains(sel.focusNode)) return null;
  const cell = sel.focusNode.nodeType === 1 ? sel.focusNode : sel.focusNode.parentElement;
  const own = cell.closest('p, li, td, th') && a.contains(cell.closest('p, li, td, th')) ? cell.closest('p, li, td, th') : a;
  const r = document.createRange(); r.setStart(own, 0); r.setEnd(sel.focusNode, sel.focusOffset);
  return r.toString().split('\n').pop().replace(/[^A-Za-z0-9]/g, '');
});

// `drive`: as play()'s, and `menu(text, label)`, `plus(text)`, `paste(text, html)`.
async function strike(drive, seed) {
  const { page, quiet } = drive;
  const said = [];
  const typed = [];
  const changed = new Set();
  for (const s of strikes(seed)) {
    await drive.fail(false);
    const code = s.act === 'code';
    const at = page.locator(code ? '.content pre' : '.content .ed-wys-armed').filter({ hasText: code ? 'let x;' : s.on }).last();
    if (!(await at.count()) || /W\d+x/.test(await at.textContent())) continue; // a word typed in a word is two halves
    await at.click(); await quiet(page);
    await page.keyboard.press(s.place === 'Home' ? 'Home' : 'End');
    if (s.place === 'mid') for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowLeft');
    await quiet(page);
    await drive.fail(true, s.fast ? 200 : 0);
    const what = code ? 'code' : s.act === 'key' ? s.key : s.act === 'type' ? s.text : s.act === 'menu' ? s.menu : s.act === 'paste' ? JSON.stringify(s.paste) : '+';
    said.push((code ? 'let x;' : s.on) + ' ' + s.place + ' ' + what + (s.fast ? ' fast' : '') + (s.up ? ' up' : ''));
    const now = s.fast && s.menu !== '刪除';
    if (s.act === 'type' || s.act === 'paste' || (s.act === 'key' && /Backspace|Delete/.test(s.key))) changed.add(s.on);
    if (s.act === 'menu' && s.menu === '刪除') { changed.add(s.on); ({ 'bbb b1': ['kkk k1'], 'ccc c1': ['ddd d1'], 'eee e1': ['ql'] }[s.on] || []).forEach((t) => changed.add(t)); }
    if (s.act === 'key') await page.keyboard.press(s.key);
    else if (s.act === 'type') await page.keyboard.type(s.text);
    else if (s.act === 'paste') await drive.paste(s.paste[0], s.paste[1]);
    else if (s.act === 'menu') await drive.menu(s.on, s.menu);
    else if (s.act === 'plus') await drive.plus(s.on);
    if (!now) await quiet(page);
    // Not done: the block with the caret is the one it was in (two letters of it nothing here deletes).
    const stays = s.act === 'type' || (s.act === 'key' && (s.key !== 'Enter' || s.place === 'Home'));
    const where = () => page.evaluate(() => document.activeElement.textContent);
    if (stays && !now) assert.ok((await where()).includes(s.on.slice(1, 3)), 'seed ' + seed + ': the caret went to ' + JSON.stringify(await where()) + ' after ' + said.join(', '));
    const stood = now ? null : await before(page);
    if (s.up) await drive.fail(false);
    if (!now && stood === null) { said.push('(no caret)'); continue; }
    await page.keyboard.type(s.word);
    await quiet(page);
    if (now || s.up) {
      const has = await page.evaluate((w) => document.querySelector('.content').textContent.includes(w), s.word);
      assert.ok(has, 'seed ' + seed + ': ' + s.word + ' is nowhere on the page after ' + said.join(', '));
    }
    if (stays && now) assert.ok((await where()).includes(s.on.slice(1, 3)), 'seed ' + seed + ': the caret went to ' + JSON.stringify(await where()) + ' after ' + said.join(', '));
    const after = await before(page);
    if (after !== null && after.endsWith(s.word)) typed.push([s.word, after.slice(0, -s.word.length)]);
    else assert.fail('seed ' + seed + ': the caret is behind ' + JSON.stringify(after) + ' after ' + said.join(', ') + ' and ' + s.word + ' (it was behind ' + JSON.stringify(stood) + ')');
    if (stood !== null && !s.up) assert.strictEqual(after, stood + s.word, 'seed ' + seed + ': where the caret stood, after ' + said.join(', '));
    if (await page.evaluate(() => !!document.querySelector('.ed-slash, .ed-slash-menu') && document.querySelector('.ed-slash, .ed-slash-menu').getClientRects().length > 0)) await page.keyboard.press('Escape');
  }
  await drive.fail(false);
  await quiet(page);
  await page.locator('.content .ed-wys-armed').filter({ hasText: 'End z1.' }).last().click();
  await quiet(page);
  for (let i = 0; i < 2; i++) { await page.keyboard.press('Control+s'); await quiet(page); }
  const file = drive.disk();
  const at = 'seed ' + seed + ': ' + said.join(', ') + ' (' + await noticeOf(page) + ')\n' + file + '\n';
  // Everything not deleted, pasted into or cut by a marker is there still.
  const bare = (t) => t.replace(/^[\s>]*(?:(?:[-*]|\d+\.|#+)\s+)*/gm, '').replace(/W\d+x\dw/g, '').replace(/[^A-Za-z0-9]/g, '');
  const now = bare(file);
  STRUCK.concat(['ql', 'let x;', 'End z1.']).filter((t) => !changed.has(t)).forEach((t) => assert.ok(now.includes(bare(t)), at + JSON.stringify(t) + ' is gone'));
  for (const [w, front] of typed) {
    const lines = file.split('\n').filter((l) => l.includes(w));
    assert.strictEqual(lines.length, 1, at + w + ' is in ' + lines.length + ' lines');
    assert.ok(lines[0].split(w)[0].replace(/[^A-Za-z0-9]/g, '').endsWith(front), at + w + ' stood behind ' + JSON.stringify(front));
  }
}

// ── wander() ───────────────────────────────────────────────────────────────
// Something pressed and a word typed at once, whatever has to open first (a 文件資訊 field, a
// caption, a formula, code) and whether the text just left can be written: each step's renders
// take 0 to 500 ms, or fail. Now and then two paragraphs are pasted first, Enter is pressed, or the text is made a heading.
// A word is in the file once, whole: in what was pressed, or, where nothing could be written and
// that did not open, behind the word before it (and the formula that is in). The draft says the file before it is written.
const WANDER_DOC = '---\ntitle: Tfm\nauth: Vgn\n---\n\n# Head\n\nAlpha.\n\nBeta.\n\n| hh |\n|---|\n| cel |\n\n```js\nlet x;\n```\n\n$$\nq\n$$\n\nIn $m$ line.\n\n```dot\ndigraph { a -> b }\n```\n\n- aaa\n- bbb\n\n> Quote\n\nNote[^1].\n\nOmega.\n\n[^1]: Foot\n';
const text = (t) => (p) => p.locator('.content .ed-wys-armed, .content .ed-wys-cell').filter({ hasText: t }).last();
const first = (sel) => (p) => p.locator(sel).first();
// [what, where it is pressed, its line in the file; what may be done in it]
const PLACES = [
  ['title', first('.ed-fm-field[data-fm-key="title"]'), /^title: .*fm/], ['auth', first('.ed-fm-field[data-fm-key="auth"]'), /^auth: .*gn/],
  ['table caption', first('.ed-block[data-block-type="table"] .ed-cap-slot'), /^表 1：/], ['figure caption', first('.ed-block[data-cap="fig"] .ed-cap-slot'), /^圖 1：/],
  ['cell', text('el'), /^\| .*el.* \|$/], ['formula', first('.content .katex-display'), /^\S*q\S*$/], ['formula in a line', first('.content .ed-math'), /In \$.*m.*\$.*line\.$/],
  ['code', (p) => p.locator('.content pre').filter({ hasText: 'et x;' }).first(), /et x;$/],
  ['Alpha', text('lpha.'), /lpha\./, true], ['Beta', text('eta.'), /eta\./, true], ['item', text('aa'), /^- .*aa/, true], ['item 2', text('bb'), /^- .*bb/, true],
  ['quote', text('uote'), /^> .*uote/], ['heading', text('ead'), /^# .*ead/], ['footnote', first('.fn-def-t'), /^\[\^1\]: .*oot/],
];
function wanders(seed) {
  const r = random(seed);
  const steps = [];
  for (let i = 0, n = 3 + r.int(4); i < n; i++) {
    const at = r.int(PLACES.length);
    steps.push({ at, op: PLACES[at][3] ? r.pick(['type', 'type', 'paste', 'enter'].concat(/^[AB]/.test(PLACES[at][0]) ? ['level', 'level'] : [])) : 'type', wait: r.chance(0.3), ms: r.pick([0, 0, 60, 150, 300, 500]), down: r.chance(0.45), word: 'W' + seed + 'x' + i + 'w' });
  }
  return steps;
}
// `drive`: as play()'s, `slow(ms)`, `paste(text)`, `draft()`.
async function wander(drive, seed) {
  const { page, quiet } = drive;
  const said = [];
  const put = [];
  let down = false;
  let last = null;
  for (const s of wanders(seed)) {
    const [what, find, line] = PLACES[s.at];
    down = down || s.down;                 // away until the end once it is away
    await drive.fail(down, s.ms); await drive.slow(s.ms);
    said.push(what + ' ' + s.op + (down ? ' down' : ' ' + s.ms) + (s.wait ? ' wait' : ''));
    const el = find(page);
    if (!(await el.count())) { said.push('(gone)'); continue; }
    // At its very start: a word is never typed inside another. (A table's edges are buttons.)
    await el.click(Object.assign({ force: true, timeout: 5000 }, what === 'cell' ? {} : { position: what === 'code' ? { x: 14, y: 22 } : { x: 1, y: 6 } }));
    if (what === 'cell') await page.keyboard.press('Home');
    if (s.wait || s.op !== 'type') await quiet(page);
    const behind = what + s.op;
    if (s.op === 'paste') { await drive.paste('P' + s.word + '\n\nQ' + s.word); }
    if (s.op === 'level') await page.keyboard.press('Control+Alt+' + (1 + (s.at + put.length) % 3));
    if (s.op === 'enter') { await page.keyboard.press('End'); await page.keyboard.press('Enter'); }
    await page.keyboard.type(s.word, { delay: 15 });
    await quiet(page);
    put.push({ word: s.word, line: s.op === 'type' ? line : null, op: s.op, down, last, what: behind });
    last = s.word;
  }
  await quiet(page);
  const draft = drive.draft ? await drive.draft() : null;
  await drive.fail(false); await drive.slow(0);
  await page.locator('.content .ed-wys-armed').filter({ hasText: 'Omega.' }).last().click();
  await quiet(page);
  for (let i = 0; i < 2; i++) { await page.keyboard.press('Control+s'); await quiet(page); }
  const file = drive.disk();
  const at = 'seed ' + seed + ': ' + said.join(', ') + ' (' + await noticeOf(page) + ')\n' + file + '\n';
  assert.strictEqual(await noticeOf(page), null, at);
  for (const w of put) {
    const lines = file.split('\n').filter((l) => l.split(/P(?=W)|Q(?=W)/).join('').includes(w.word));
    const own = file.split('\n').filter((l) => l.replace(new RegExp('[PQ]' + w.word, 'g'), '').includes(w.word));
    assert.strictEqual(own.length, 1, at + w.word + ' is in ' + own.length + ' lines, ' + lines.length + ' with what was pasted');
    if (w.op === 'paste') assert.ok(file.includes('P' + w.word) && file.includes('Q' + w.word + w.word), at + 'the paste before ' + w.word);
    const kept = w.down && w.last && new RegExp(w.last + '(\\$ )?' + w.word).test(own[0].replace(/[PQ]?W\d+x\dw/g, (x) => (x === w.last || x === w.word ? x : '')));
    if (w.line) assert.ok(w.line.test(own[0]) || kept, at + w.word + ' is not in ' + w.what);
  }
  const bare = file.replace(/[PQ]?W\d+x\dw/g, '').replace(/^(表|圖) 1：$/gm, '').replace(/<br>/g, '').replace(/[^A-Za-z0-9]/g, '');
  assert.strictEqual(bare, WANDER_DOC.replace(/[^A-Za-z0-9]/g, ''), at + 'the text that was there');
  if (draft !== null) assert.strictEqual(draft, file, at + 'the draft was not the file');
}

// ── mix() ──────────────────────────────────────────────────────────────────
// Everything a hand can do behind an action, in any order and without a pause (held-order.js has
// the steps), renders of 0 to 500 ms; and the same by a hand that waits after every step. One file.
const START = ['<Enter>', '<Tab>', '{paste two}', '{paste list}', '{bar quote}', '{bar list}', '{bar check}', '<Control+Alt+2>', '<Control+d>', '<Control+Shift+ArrowUp>', '<Control+Shift+ArrowDown>', '{field title}', '{cap table}', '{cap fig}', '{math}', '{code}'];
const THEN = ['w', 'w', 'w', 'w', '<Enter>', '<Backspace>', '<Delete>', '<ArrowLeft>', '<ArrowRight>', '<ArrowUp>', '<ArrowDown>', '<Home>', '<End>', '<Tab>', '<Shift+Tab>', '<Shift+Enter>',
  '<Control+b>', '<Control+Backspace>', '<Control+s>', '<Control+d>', '<Control+Shift+ArrowUp>', '<Control+Alt+3>',
  '{paste two}', '{paste list}', '{paste marked}', '{paste word}', '{at Gamma.}', '{field auth}', '{cap table}', '{bar quote}', '{bar save}'];
// In a field some of them are the browser's own, or leave it with the caret nowhere, where the
// careful hand's next word is lost and the fast one's is not: nothing to compare.
const BOX = /^\{(?:cap|math|code)/, FIELD = /^\{(?:cap|math|code|field)/;
const NOT_IN_FIELD = ['<Shift+Enter>', '<Control+Shift+ArrowUp>', '{bar quote}', '{bar save}'], NOT_IN_BOX = NOT_IN_FIELD.concat('<Tab>', '<Shift+Tab>', '<Control+s>');
function steps(r, start, then, n) {
  const out = [start];
  let place = start;
  for (let i = 0; i < n; i++) {
    const t = r.pick(then);
    if ((BOX.test(place) ? NOT_IN_BOX : FIELD.test(place) ? NOT_IN_FIELD : []).includes(t)) continue;
    if (t === '<Enter>' && (place === '{field auth}' || (place === '{field title}' && out.includes(t)))) continue; // past the last one
    // Between the two fields only: before the first and past the last the caret is nowhere.
    if (/Tab>$/.test(t) && place.startsWith('{field') && (t === (place === '{field auth}' ? '<Tab>' : '<Shift+Tab>') || out.slice(out.lastIndexOf(place)).some((x) => /^<(?:Enter|(?:Shift\+)?Tab)>$/.test(x)))) continue;
    if (t === '<Enter>' && place.startsWith('{cap') && !out.slice(out.lastIndexOf(place)).some((x) => /^(?:w\d|\{paste)/.test(x))) continue; // of an empty caption
    if (/^<Control\+(?:d|Alt|Shift)/.test(t) && place.startsWith('{cap') && out.lastIndexOf('<Enter>') > out.lastIndexOf(place)) continue; // the caption is a paragraph once it is drawn
    if (t === '{paste two}' && out.includes('{bar quote}')) continue; // in a quote it is one the page cannot write, and nothing else opens
    if (t === '{at Gamma.}' || FIELD.test(t)) place = t;
    out.push(t === 'w' ? 'w' + i + 'v' : t);
  }
  return out;
}
function mixes(seed) {
  const r = random(seed);
  const list = steps(r, r.pick(START), THEN, 3 + r.int(6));
  // Taken back at once: only right behind the action, and one letter: a word drawn between two of its letters is two steps.
  if (!FIELD.test(list[0]) && r.chance(0.15)) {
    const back = r.pick(['<Control+z>', '<Escape>']);
    // Escape takes back what is held; a hand that waits has its letter undone and the block left as it is then.
    if (back === '<Escape>') list.splice(1, list.length, ...list.slice(1).filter((t) => /^w\d/.test(t)));
    if (back !== '<Escape>' || list[0] !== '<Enter>') list.splice(1, 0, 'g', back);
  }
  return { at: r.pick(['Beta.', 'Beta.', 'bbb', 'aaa']), steps: list, ms: r.pick([0, 10, 100, 300, 500]) };
}
async function mix(fast, careful, seed) {
  const c = mixes(seed);
  // What is pressed can be gone by then (a table a key deleted): the same for both hands.
  const gone = (e) => { if (!/^nothing to press/.test(e.message)) throw e; return e.message; };
  const go = async (drive, wait) => { const none = await order.play(drive.page, drive.quiet, drive.slow, c, wait ? 0 : c.ms, wait).then(() => '', gone); if (none) return { file: none, notice: none }; return { file: drive.disk(), notice: await noticeOf(drive.page) }; };
  const [a, b] = await Promise.all([go(fast, false), go(careful, true)]);
  if (b.file === b.notice) return; // gone for the hand that waits, not yet for the fast one: nothing to compare
  if (a.file !== b.file) assert.fail('seed ' + seed + ': ' + c.at + ' ' + c.steps.join(' ') + ', ' + c.ms + ' ms (' + a.notice + ' / ' + b.notice + ')\n' + changed(a.file) + '\n' + changed(b.file));
}
// The lines that are not as they were.
const changed = (file) => { const was = order.DOC.split('\n'); return JSON.stringify(file.split('\n').filter((l) => l && !was.includes(l))) + ' gone: ' + JSON.stringify(was.filter((l) => !file.split('\n').includes(l))); };

// ── keep() ─────────────────────────────────────────────────────────────────
// The same without a key that deletes or takes back, and with renders that fail until the end as
// well: every word that was typed is in the file, whole, once.
const KEEP = ['w', 'w', 'w', 'w', '<Enter>', '<Home>', '<End>', '<Shift+Tab>', '<Shift+Enter>', '<Control+b>', '<Control+s>',
  '<Control+Shift+ArrowUp>', '<Control+Shift+ArrowDown>', '<Control+Alt+3>', '{paste marked}', '{at Gamma.}', '{field auth}', '{cap table}', '{cap fig}', '{bar quote}', '{bar save}'];
async function keep(hand, seed) {
  const r = random(seed);
  const start = r.pick(START.filter((s) => s !== '<Control+d>'));
  const c = { at: r.pick(['Beta.', 'bbb']), steps: steps(r, start, KEEP, 4 + r.int(6)), ms: r.pick([-1, -1, 0, 10, 100, 500]) };
  let gone = false;
  await order.play(hand.page, hand.quiet, async (ms) => { await hand.fail(ms === -1); await hand.slow(Math.max(0, ms)); }, c, c.ms).catch((e) => { gone = /^nothing to press/.test(e.message); if (!gone) throw e; });
  if (gone) return; // the picture went with an action
  const file = hand.disk();
  const not = c.steps.filter((s) => /^w\d+v$/.test(s) && file.replace(/\*\*/g, '').split(s).length !== 2);
  if (not.length) assert.fail('seed ' + seed + ': ' + c.at + ' ' + c.steps.join(' ') + ', ' + c.ms + ' ms: ' + not.join(' ') + ' (' + await noticeOf(hand.page) + ')\n' + changed(file));
}

module.exports = { compare, strike, wander, mix, keep, DOC, STRIKE_DOC, WANDER_DOC };

if (require.main === module) {
  const { open, closeAll } = require('./journeys/lib.js');
  const [first, count, engine] = [Number(process.argv[2]) || 1, Number(process.argv[3]) || 40, process.argv[4] || 'chromium'];
  const openPage = async (md) => {
    const d = await open(md, { engine, drafts: true });
    if (md === order.DOC) { await order.guard(d.page); if (process.env.LATE) await order.late(d.page, Number(process.env.LATE)); await d.reopen(); }
    let bad = false;
    let late = 0;
    let slow = 0;
    let drawn = 0;
    await d.page.route('**/api/render', async (r) => {
      drawn++;
      const failing = bad;
      if (failing ? late : slow) await new Promise((q) => setTimeout(q, failing ? late : slow));
      return failing ? r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' }) : r.continue();
    });
    // Between two renders of a late page nothing is out, and keys still wait.
    const quiet = async () => { for (let n = -1; n !== drawn;) { n = drawn; await d.quiet(); if (process.env.LATE) await new Promise((q) => setTimeout(q, 4 * process.env.LATE)); } };
    return { page: d.page, quiet, fail: async (on, ms) => { bad = on; late = ms || 0; }, disk: d.disk, close: d.close, slow: async (ms) => { slow = ms; },
      draft: () => d.page.evaluate(() => (window.__md2docDrafts ? window.__md2docDrafts.textNow() : null)),
      menu: (t, l) => d.menu(t, ...[].concat(l)), plus: (t) => d.plus(t), paste: (t, h) => d.paste(t, h || undefined) };
  };
  // A page that hangs is a failure too.
  const within = (run, what) => { let t; return Promise.race([run, new Promise((_, no) => { t = setTimeout(() => no(new Error(what + ' did not end in a minute')), 60000); })]).finally(() => clearTimeout(t)); };
  (async () => {
    let next = first;
    let red = 0;
    await Promise.all([1, 2, 3].map(async () => {
      while (next < first + count) {
        const seed = next++;
        const only = process.env.ONLY; // strike, wander, compare, mix or keep; all of them without it
        const hands = await Promise.all([STRIKE_DOC, WANDER_DOC, DOC, DOC, order.DOC, order.DOC, order.DOC].map((md, i) => (!only || ['strike', 'wander', 'compare', 'compare', 'mix', 'mix', 'keep'][i] === only ? openPage(md) : null)));
        try { if (hands[0]) await strike(hands[0], seed); if (hands[1]) await wander(hands[1], seed); if (hands[2]) await compare(hands[2], hands[3], seed); if (hands[4]) await within(mix(hands[4], hands[5], seed), 'seed ' + seed); if (hands[6]) await within(keep(hands[6], seed), 'seed ' + seed); } catch (e) { red++; console.log('FAIL ' + String(e.message).slice(0, 900)); } finally { for (const h of hands) if (h) await h.close(); }
      }
    }));
    console.log('held-random: ' + red + ' of ' + count + ' seeds failed');
    if (closeAll) await closeAll();
    process.exit(red ? 1 : 0);
  })();
}
