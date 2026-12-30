'use strict';
// Random typing, Ctrl+Z, Ctrl+Y and Ctrl+S while the server draws slowly, out of
// order, or not at all. When it is back:
//   - the file is what is on the screen (the source box and what is typed on the page
//     after it; the page, read by a reload);
//   - Ctrl+Z to the end is the document as it was opened, and on the way back with
//     Ctrl+Y that file is there again: the text and the undo steps never say two things;
//   - a run with no Ctrl+Z or Ctrl+Y in it leaves the file a good server leaves.
//   test/editor-click.test.js runs the seeds of the suite;
//   node test/tools/render-random.js [first seed] [how many] [engine] runs others.
const assert = require('assert');
const { random } = require('./list-random.js');

const DOC = '---\nauth: Vgn\n---\n\n# Head\n\nAlpha _one_.\n\nBeta two.\n\n| h |\n|---|\n| cel |\n\nIn $m$ line.\n\n- aaa\n- bbb\n  - kkk\n\nGamma three.\n\n```js\nlet x;\n```\n\nEnd.\n';
const WORDS = ['Head', 'Alpha', 'Beta', 'aaa', 'bbb', 'kkk', 'Gamma', 'End.'];
const OPENED = { field: '.ed-fm-field[data-fm-key="auth"]', caption: '.ed-block[data-block-type="table"] .ed-cap-slot', formula: '.content .ed-math' };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const GONE = { ms: 0, bad: true };
const FAST = { ms: 0, bad: false };

// Odd seeds work in the source pane, even ones on the page (its code block too).
function script(seed) {
  const r = random(seed);
  const pane = seed % 2 === 1;
  const history = seed % 3 !== 0;
  const steps = [];
  for (let i = 0, n = 6 + r.int(8); i < n; i++) {
    const op = r.pick(['type', 'type', 'line', 'back', 'save', 'flip', 'flip', 'lines'].concat(pane ? [] : ['code', 'code', 'field', 'caption', 'formula', 'paras']).concat(history ? ['undo', 'undo', 'redo', 'late', 'late'] : []));
    steps.push({ op, word: r.pick(WORDS), text: 'w' + i, wait: r.pick([0, 0, 60, 450, 700]), key: r.pick(['Control+z', 'Control+z', 'Control+y']) });
  }
  if (pane && r.chance(0.5)) steps.push({ op: 'lines', wait: 0, answers: [GONE, GONE, GONE, GONE] });
  // How each answer comes: after how long, and whether it is a failure.
  const answers = [];
  for (let i = 0; i < 60; i++) answers.push({ ms: r.pick([0, 0, 40, 150, 300, 500, 900, 2500]), bad: r.chance(0.4) });
  return { pane, history, steps, answers };
}

const boxText = (page) => page.evaluate(() => { const t = document.querySelector('textarea.ed-md-input, .ed-md textarea, textarea'); return t ? t.value : null; });
const shown = (page) => page.evaluate(() => [...document.querySelectorAll('.content .ed-block[data-block-id]')].map((b) => {
  const c = b.cloneNode(true);
  c.querySelectorAll('.ed-handle, .ed-insert, .ed-cap-slot, .ed-code-chips, .ed-li-marker, .ed-gutter').forEach((x) => x.remove());
  return b.getAttribute('data-block-type') + ':' + c.textContent.replace(/\s+/g, ' ').trim();
}));

// `hand`: { page, quiet, answer(fn or null), disk(), reload() }.
async function play(hand, seed, bad) {
  const { page, quiet } = hand;
  const { pane, steps, answers } = script(seed);
  const said = [pane ? 'pane' : 'page'];
  if (pane) { await page.keyboard.press('Control+Alt+m'); await quiet(page); }
  let n = 0;
  let first = [];   // the answers a step asks for, ahead of the drawn ones
  await hand.answer(bad ? () => first.shift() || answers[n++ % answers.length] : null);
  for (const s of steps) {
    said.push(s.op + (s.op === 'type' ? ' ' + s.text + '@' + s.word : '') + (s.wait ? ' +' + s.wait : ''));
    if (s.answers) { await quiet(page); first = s.answers.slice(); }
    if (s.op === 'late') {
      // An undo (a redo) whose failure comes back last, after other writes were drawn.
      await quiet(page);
      first = [{ ms: 2200, bad: true }, FAST, FAST];
      await page.keyboard.press(s.key);
      if (pane) for (const k of ['q', 'Backspace']) { await pause(150); await page.keyboard.press(k); await pause(450); }
      await quiet(page);
      first = [];
    } else if (s.op === 'undo') await page.keyboard.press('Control+z');
    else if (s.op === 'redo') await page.keyboard.press('Control+y');
    else if (s.op === 'save') await page.keyboard.press('Control+s');
    else if (pane) {
      if (s.op === 'type') {
        await page.evaluate((w) => { const t = document.querySelector('textarea'); t.focus(); const i = t.value.indexOf(w); const at = i < 0 ? t.value.length : i + w.length; t.setSelectionRange(at, at); }, s.word);
        await page.keyboard.type(s.text);
      } else if (s.op === 'flip' || s.op === 'lines') {
        // Written, and written back: the same text again, two steps further on.
        const key = s.op === 'flip' ? 'q' : 'Enter';
        await page.keyboard.press(key); await page.keyboard.press(key);
        await pause(450);
        await page.keyboard.press('Backspace'); await page.keyboard.press('Backspace');
        await pause(450);
      } else await page.keyboard.press(s.op === 'line' ? 'Enter' : 'Backspace');
    } else {
      if (s.op === 'type') {
        const at = page.locator('.content .ed-wys-armed').filter({ hasText: s.word }).last();
        if (!(await at.count())) { said.push('(gone)'); continue; }
        await at.click({ force: true, timeout: 5000 });
        // Until the caret is there: a render still out may be moving it.
        if (!bad) await quiet(page);
        await page.keyboard.press('End');
        await page.keyboard.type(s.text);
      } else if (s.op === 'code') {
        const at = page.locator('.content pre').filter({ hasText: 'let x;' }).last();
        if (!(await at.count())) { said.push('(gone)'); continue; }
        await at.click({ force: true, timeout: 5000 });
        if (!bad) await quiet(page);
        await page.keyboard.press('End');
        await page.keyboard.type(s.text);
      } else if (OPENED[s.op]) {
        // Opened by the press: what is typed at once waits for it.
        const at = page.locator(OPENED[s.op]).first();
        if (!(await at.count())) { said.push('(gone)'); continue; }
        await at.click({ force: true, timeout: 5000 });
        await page.keyboard.type(s.text);
      } else if (s.op === 'paras') {
        const at = page.locator('.content .ed-wys-armed').filter({ hasText: s.word }).last();
        if (!(await at.count())) { said.push('(gone)'); continue; }
        await at.click({ force: true, timeout: 5000 });
        if (!bad) await quiet(page);
        await page.keyboard.press('End');
        await page.evaluate((t) => { const dt = new DataTransfer(); dt.setData('text/plain', t); document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, s.text + 'p\n\n' + s.text + 'q');
      } else if (s.op === 'line') { await page.keyboard.type('n'); } else await page.keyboard.press('Backspace');
    }
    if (s.wait) await pause(s.wait);
  }
  await pause(pane ? 500 : 0);
  await hand.answer(null);
  await quiet(page);
  let want = null;
  if (pane) {
    // Back on the page, a word at the end of a line far down: that line, and no other.
    want = await boxText(page);
    await page.keyboard.press('Control+Alt+m'); await quiet(page);
    await page.keyboard.press('Control+Alt+m'); await quiet(page);
    await page.locator('.content .ed-wys-armed').filter({ hasText: 'End.' }).last().click();
    want = want.replace(/End\..*/, (l) => l + 'z');
  }
  await page.keyboard.press('End'); await page.keyboard.type('z');
  await page.keyboard.press('Control+s');
  await quiet(page);
  // What was held is written first, and the page may ask for the key again.
  await page.keyboard.press('Control+s');
  await quiet(page);
  return { said: said.join(', '), want };
}

// Every text the file has on the way of `key` to its end.
async function walk(hand, key, each) {
  const seen = [hand.disk()];
  for (let still = 0; still < (each === 1 ? 3 : 2) && seen.length < 90;) {
    for (let k = 0; k < each; k++) { await hand.page.keyboard.press(key); await hand.quiet(hand.page); }
    await hand.page.keyboard.press('Control+s'); await hand.quiet(hand.page);
    const now = hand.disk();
    if (now === seen[seen.length - 1]) still++; else { still = 0; seen.push(now); }
  }
  return seen;
}

async function run(hand, seed, plain) {
  const { said, want } = await play(hand, seed, true);
  const file = hand.disk();
  const { pane, history } = script(seed);
  const at = 'seed ' + seed + ': ' + said;
  if (pane) assert.strictEqual(file, want, at + ' | the file is not what the source showed');
  assert.strictEqual(await hand.page.title(), 'Head', at + ' | unsaved after a save');
  {
    const now = await shown(hand.page);
    const fresh = await hand.freshShown(shown);
    assert.deepStrictEqual(now, fresh, at + ' | the page does not show the file');
  }
  if (!history && pane) {
    await play(plain, seed, false);
    assert.strictEqual(file, plain.disk(), at + ' | not what a good server leaves');
  }
  if (await hand.page.evaluate(() => !!document.activeElement.closest('pre, .ed-fm-field, .ed-mathpop'))) {
    // An open code block, 文件資訊 field or formula keeps Ctrl+Z to itself: out of it first.
    await hand.page.locator('.content .ed-wys-armed').last().click();
    await hand.quiet(hand.page);
  }
  assert.strictEqual((await walk(hand, 'Control+z', 6)).pop(), DOC, at + ' | Ctrl+Z to the end');
  const forth = await walk(hand, 'Control+y', 1);
  if (forth.indexOf(file) === -1) assert.strictEqual(forth.pop(), file, at + ' | Ctrl+Y to the end never has the file');
}

module.exports = { run, script, DOC };

if (require.main === module) {
  const { open, closeAll } = require('./journeys/lib.js');
  const [first, count, engine] = [Number(process.argv[2]) || 1, Number(process.argv[3]) || 40, process.argv[4] || 'chromium'];
  const openHand = async () => {
    const d = await open(DOC, { engine });
    let answer = null;
    await d.page.route('**/api/render', async (r) => {
      const a = answer ? answer() : null;
      if (!a) return r.continue();
      if (a.ms) await pause(a.ms);
      return (a.bad ? r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' }) : r.continue()).catch(() => {});
    });
    return { page: d.page, quiet: () => d.quiet(), answer: async (fn) => { answer = fn; }, disk: d.disk, close: d.close,
      freshShown: async (read) => { const p = await d.page.context().newPage(); await p.goto(d.srv.urlFor(d.mdPath), { waitUntil: 'load' }); await p.waitForSelector('.ed-toolbar'); const got = await read(p); await p.close(); return got; } };
  };
  (async () => {
    let next = first;
    let red = 0;
    await Promise.all(Array.from({ length: Number(process.env.MD2DOC_WORKERS) || 4 }).map(async () => {
      while (next < first + count) {
        const seed = next++;
        const { pane, history } = script(seed);
        const hands = [await openHand()].concat(pane && !history ? [await openHand()] : []);
        try { await run(hands[0], seed, hands[1]); } catch (e) { red++; console.log('FAIL ' + String(e.message).slice(0, 1100)); } finally { for (const h of hands) await h.close(); }
      }
    }));
    console.log('render-random: ' + red + ' of ' + count + ' seeds failed');
    await closeAll();
    process.exit(red ? 1 : 0);
  })();
}
