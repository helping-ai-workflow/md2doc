'use strict';
// Steps pressed one after another without a wait, while the server is slow: a press that has
// work to do, and what is typed, pressed and pasted behind it. The file has to say what the
// same hand gets from a page that keeps up. `steps` is a list of: '<Key>' a key, '{bar id}' a
// toolbar button, '{menu Block/Item}' the ⠿ menu, '{at Text}' a press at the end of that text,
// '{field name}' a 文件資訊 field, '{cap fig|table}' a caption, '{code}', '{math}', '{margin}',
// '{paste n}' one of PASTES; anything else is typed.
const DOC = '---\ntitle: Tfm\nauth: Afm\n---\n\n# Head\n\nAlpha.\n\nBeta.\n\nGamma.\n\n- aaa\n- bbb\n- ccc\n\n| h |\n|---|\n| cel |\n\n```js\nlet x;\n```\n\n$$\nq\n$$\n\n```dot\ndigraph { a -> b }\n```\n\nOmega.\n';
const PASTES = {
  two: ['p1\n\np2', ''], list: ['- l1\n- l2', ''], marked: ['mm nn', '<p>mm <b>nn</b></p>'], word: ['ww', ''],
};
const surface = (page, text) => page.locator('.content .ed-wys-armed, .content .ed-wys-cell').filter({ hasText: text }).last();
// The events are made in one go: `clipboard(page, plain, html)` sends a paste to what has the focus.
const clipboard = (page, [plain, html]) => page.evaluate(([t, h]) => {
  const dt = new DataTransfer();
  dt.setData('text/plain', t); if (h) dt.setData('text/html', h);
  (document.activeElement || document.body).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
}, [plain, html]);
async function step(page, s) {
  const key = /^<(.+)>$/.exec(s);
  if (key) return page.keyboard.press(key[1]);
  const [, what, arg] = /^\{(\w+)(?: (.*))?\}$/.exec(s) || [];
  if (!what) return page.keyboard.type(s);
  const press = (loc, o) => loc.click(Object.assign({ force: true, timeout: 5000 }, o));
  if (what === 'bar') return press(page.locator('[data-ed-tb="' + arg + '"]'));
  if (what === 'at') { await press(surface(page, arg)); return page.keyboard.press('End'); }
  if (what === 'field') return press(page.locator('.ed-fm-field[data-fm-key="' + arg + '"]'));
  if (what === 'cap') return press(page.locator(arg === 'fig' ? '.ed-block[data-cap="fig"] .ed-cap-slot' : '.ed-block[data-block-type="table"] .ed-cap-slot'));
  if (what === 'code') return press(page.locator('.content pre').filter({ hasText: 'let x;' }), { position: { x: 14, y: 22 } });
  if (what === 'math') return press(page.locator('.content .katex-display'));
  if (what === 'margin') return page.mouse.click(1430, 500);
  if (what === 'paste') return clipboard(page, PASTES[arg]);
  if (what === 'wait') return new Promise((r) => setTimeout(r, Number(arg))); // the pace is what is tested
  throw new Error('no step ' + s);
}
// `slow(ms)` sets the time of a render. The caret starts behind an X typed at the end of Beta.
async function play(page, quiet, slow, c, ms) {
  await surface(page, 'Omega.').click(); await page.keyboard.press('End'); await page.keyboard.type('Q');
  await page.keyboard.press('Control+s'); await quiet();
  await surface(page, c.at || 'Beta.').click(); await page.keyboard.press('End'); await page.keyboard.type('X');
  await slow(ms);
  for (const s of c.steps) await step(page, s);
  await quiet(); await slow(0);
  await page.keyboard.press('Control+s'); await quiet();
  await page.keyboard.press('Control+s'); await quiet();
}

module.exports = { DOC, play, step };
