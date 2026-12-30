'use strict';
// Random edits while the server draws nothing, and the same edits with a server
// that does: the two files have to be equal (lib/editor/page/held-writes.js). Each
// step goes to a block by a click and types in it, replaces its text, takes back
// what it typed, empties it, or does nothing at all (now and then with the server back for one step); then the server is back and one
// more key is pressed. After every click the caret has to be in the block clicked.
//   test/editor-click.test.js runs the seeds of the suite;
//   node test/tools/held-random.js [first seed] [how many] [engine] runs others.
const assert = require('assert');
const { random } = require('./list-random.js');

const DOC = '# Head\n\nAlpha _one_.\n\nBeta two.\n\n- aaa\n- bbb _it_\n  - kkk\n- ccc\n\n> Quote\n\n| h |\n|---|\n| cell |\n\nUnder\n=====\n\nEnd.\n\n*   star\n*   star2\n\n1) num\n3) num3\n\n>said __q__\n>lazy *z*\n\nh1|h2\n:-|--:\nc1|c2   \n';
// [the block, by its text at the start; can it be emptied and left so; is it only ever
// clicked: spelled as the page would not write it, so a write of it shows]
const BLOCKS = [['Head'], ['Alpha one.', true], ['Beta two.', true], ['aaa'], ['bbb it'], ['kkk'], ['ccc'], ['Quote'], ['cell'], ['End.', true],
  ['Under', false, true], ['star2', false, true], ['num3', false, true], ['said q', false, true], ['c1', false, true]];
const AFTER = ['Control+s', 'Enter', 'Tab', 'Backspace', 'Delete', 'x', 'Control+Shift+ArrowUp', 'Control+d'];

function script(seed) {
  const r = random(seed);
  const steps = [];
  for (let i = 0, n = 2 + r.int(5); i < n; i++) {
    const b = r.pick(BLOCKS);
    steps.push({ block: BLOCKS.indexOf(b), op: b[2] ? 'nothing' : r.pick(['nothing', 'nothing', 'type', 'type', 'replace', 'back', b[1] ? 'empty' : 'type']), word: 'w' + seed + 'n' + i, up: r.chance(0.15) });
  }
  const last = r.int(BLOCKS.length - 5);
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
    if (fails) await drive.fail(!s.up && !s.last);
    if (gone.has(s.block)) continue;
    const at = page.locator('.content .ed-wys-armed, .content .ed-wys-cell').filter({ hasText: now[s.block] }).last();
    await at.click();
    await quiet(page);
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

module.exports = { compare, DOC };

if (require.main === module) {
  const { open, closeAll } = require('./journeys/lib.js');
  const [first, count, engine] = [Number(process.argv[2]) || 1, Number(process.argv[3]) || 40, process.argv[4] || 'chromium'];
  const openPage = async (md) => {
    const d = await open(md, { engine });
    let bad = false;
    await d.page.route('**/api/render', (r) => (bad ? r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' }) : r.continue()));
    return { page: d.page, quiet: () => d.quiet(), fail: async (on) => { bad = on; }, disk: d.disk, close: d.close };
  };
  (async () => {
    let next = first;
    let red = 0;
    await Promise.all([1, 2, 3].map(async () => {
      while (next < first + count) {
        const seed = next++;
        const hands = [await openPage(DOC), await openPage(DOC)];
        try { await compare(hands[0], hands[1], seed); } catch (e) { red++; console.log('FAIL ' + String(e.message).slice(0, 900)); } finally { for (const h of hands) await h.close(); }
      }
    }));
    console.log('held-random: ' + red + ' of ' + count + ' seeds failed');
    if (closeAll) await closeAll();
    process.exit(red ? 1 : 0);
  })();
}
