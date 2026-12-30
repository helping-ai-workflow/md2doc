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
//   test/editor-click.test.js runs the seeds of the suite;
//   node test/tools/held-random.js [first seed] [how many] [engine] runs others.
const assert = require('assert');
const { random } = require('./list-random.js');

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

module.exports = { compare, strike, DOC, STRIKE_DOC };

if (require.main === module) {
  const { open, closeAll } = require('./journeys/lib.js');
  const [first, count, engine] = [Number(process.argv[2]) || 1, Number(process.argv[3]) || 40, process.argv[4] || 'chromium'];
  const openPage = async (md) => {
    const d = await open(md, { engine });
    let bad = false;
    let late = 0;
    await d.page.route('**/api/render', async (r) => (bad ? (late && await new Promise((q) => setTimeout(q, late)), r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' })) : r.continue()));
    return { page: d.page, quiet: () => d.quiet(), fail: async (on, ms) => { bad = on; late = ms || 0; }, disk: d.disk, close: d.close,
      menu: (t, l) => d.menu(t, ...[].concat(l)), plus: (t) => d.plus(t), paste: (t, h) => d.paste(t, h || undefined) };
  };
  (async () => {
    let next = first;
    let red = 0;
    await Promise.all([1, 2, 3].map(async () => {
      while (next < first + count) {
        const seed = next++;
        const both = process.env.ONLY !== 'strike';
        const hands = [await openPage(STRIKE_DOC)].concat(both ? [await openPage(DOC), await openPage(DOC)] : []);
        try { await strike(hands[0], seed); if (both) await compare(hands[1], hands[2], seed); } catch (e) { red++; console.log('FAIL ' + String(e.message).slice(0, 900)); } finally { for (const h of hands) await h.close(); }
      }
    }));
    console.log('held-random: ' + red + ' of ' + count + ' seeds failed');
    if (closeAll) await closeAll();
    process.exit(red ? 1 : 0);
  })();
}
