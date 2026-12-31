'use strict';
// Steps pressed one after another without a wait, while the server is slow: a press that has
// work to do, and what is typed, pressed and pasted behind it. The file has to say what the
// same hand gets from a page that keeps up. `steps` is a list of: '<Key>' a key, '{bar id}' a
// toolbar button, '{at Text}' a press at the end of that text, '{dbl Text}' '{tri Text}' two and
// three presses in it, '{drag Text}' one drawn over all of it, '{over Text Text}' from one to another, '{slow Text Text}' the same without haste, '{shift Text}' one near its start with Shift,
// '{field name}' a 文件資訊 field, '{cap fig|table}' a caption, '{code}' its start, '{code end}', '{math}', '{margin}',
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
  const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
  (document.activeElement || document.body).dispatchEvent(ev);
  if (!ev.defaultPrevented) document.execCommand('insertText', false, t); // what the browser does with a real one
}, [plain, html]);
// Before the page loads, so that its own listeners come after this one.
const guard = (page) => page.addInitScript(() => {
  let miss = false;
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    window.addEventListener(type, (e) => {
      if (type === 'pointerdown') {
        const [q, t] = window.__aim || [];
        const el = q && e.target.closest ? e.target.closest(q) : null;
        miss = !!q && !(el && el.textContent.includes(t));
        if (miss) window.__missed = true;
      }
      if (miss) { e.stopImmediatePropagation(); e.preventDefault(); }
    }, true);
  }
});
// A page that is slow to replay: what it does right after a render comes `ms` later, so that the
// next press lands before the held keys are replayed. Else that takes luck: once in 60 or less.
const late = (page, ms) => page.addInitScript((n) => {
  const set = window.setTimeout;
  window.setTimeout = (run, at, ...rest) => set(run, at || n, ...rest);
}, ms);
async function step(page, s) {
  const key = /^<(.+)>$/.exec(s);
  if (key) return page.keyboard.press(key[1]);
  const [, what, arg] = /^\{(\w+)(?: (.*))?\}$/.exec(s) || [];
  if (!what) return page.keyboard.type(s);
  // Not under the toolbar: `force` presses whatever is at the point.
  // A render or the caret can move the page between the measurement and the press: guard() keeps
  // one that lands on something else from the page, and it is pressed again.
  const press = async (css, text, at, how) => {
    for (let i = 0; i < 40; i++) {
      const p = await page.evaluate(([q, t, o]) => {
        const el = [...document.querySelectorAll(q)].filter((x) => x.textContent.includes(t)).pop();
        if (!el) return null;
        if (el.closest('.content')) el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        window.__aim = [q, t]; window.__missed = false;
        return r.width ? { x: r.left + (o ? (o.x < 0 ? r.width + o.x : o.x) : r.width / 2), to: r.right - 1, y: r.top + (o ? o.y : r.height / 2) } : null;
      }, [css, text || '', at]);
      if (p) await (how ? how(p) : page.mouse.click(p.x, p.y));
      if (p && !(await page.evaluate(() => { const m = window.__missed; window.__aim = null; window.__missed = false; return m; }))) return;
      await new Promise((r) => setTimeout(r, 20)); // not there yet
    }
    throw new Error('nothing to press for ' + s);
  };
  if (what === 'bar') return press('[data-ed-tb="' + arg + '"]');
  if (what === 'at') { await press('.content .ed-wys-armed, .content .ed-wys-cell', arg); return page.keyboard.press('End'); }
  const TEXT = '.content .ed-wys-armed, .content .ed-wys-cell';
  if (what === 'dbl' || what === 'tri') return press(TEXT, arg, { x: 14, y: 12 }, (p) => page.mouse.click(p.x, p.y, { clickCount: what === 'dbl' ? 2 : 3 }));
  if (what === 'shift') return press(TEXT, arg, { x: 14, y: 12 }, async (p) => { await page.keyboard.down('Shift'); await page.mouse.click(p.x, p.y); await page.keyboard.up('Shift'); });
  if (what === 'drag') {
    return press(TEXT, arg, { x: 3, y: 12 }, async (p) => {
      await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x + 60, p.y, { steps: 3 }); await page.mouse.move(p.to, p.y); await page.mouse.up();
    });
  }
  if (what === 'over' || what === 'slow') { // from one text over another, with the button down; at a hand's pace
    const [from, to] = arg.split(' ');
    return press(TEXT, from, { x: 3, y: 12 }, async (p) => {
      const b = await surface(page, to).boundingBox();
      const pause = () => (what === 'slow' ? new Promise((r) => setTimeout(r, 100)) : null);
      await page.mouse.move(p.x, p.y); await page.mouse.down(); await pause();
      await page.mouse.move(p.x + 10, (p.y + b.y + 12) / 2, { steps: 3 }); await pause();
      await page.mouse.move(b.x + 30, b.y + 12, { steps: 3 }); await pause(); await page.mouse.up(); await pause();
    });
  }
  if (what === 'field') return press('.ed-fm-field[data-fm-key="' + arg + '"]');
  // The same caption once it is a paragraph, too: right of its words.
  if (what === 'cap') return press(arg === 'fig' ? '.ed-block[data-cap="fig"] .ed-cap-slot, .content .md-caption-below' : '.ed-block[data-block-type="table"] .ed-cap-slot, .content .md-caption-above', '', { x: 200, y: 12 });
  if (what === 'code') return press('.content pre', 'let x;', { x: arg === 'end' ? 120 : 14, y: 22 });
  if (what === 'math') return press('.content .katex-display');
  if (what === 'hold') { // the button comes up as soon as an edit has taken the pressed formula off the page: no click follows
    return press('.content .katex-display', '', null, async (p) => {
      await page.mouse.move(p.x, p.y);
      await page.evaluate(([x, y]) => { window.__held = document.elementFromPoint(x, y); }, [p.x, p.y]);
      await page.mouse.down();
      await page.evaluate(async () => { for (let i = 0; i < 300 && window.__held.isConnected; i++) await new Promise((r) => setTimeout(r, 5)); });
      await page.mouse.up();
    });
  }
  if (what === 'margin') return page.mouse.click(1430, 500);
  if (what === 'paste') return clipboard(page, PASTES[arg]);
  if (what === 'wait') return new Promise((r) => setTimeout(r, Number(arg))); // the pace is what is tested
  throw new Error('no step ' + s);
}
// `slow(ms)` sets the time of a render; -1: none comes back until the end. The caret starts behind an X typed at the end of Beta.
// `careful`: a hand that waits after every step.
async function play(page, quiet, slow, c, ms, careful) {
  await surface(page, 'Omega.').click(); await page.keyboard.press('End'); await page.keyboard.type('Q');
  await page.keyboard.press('Control+s'); await quiet();
  await surface(page, c.at || 'Beta.').click(); await page.keyboard.press('End'); await page.keyboard.type('X');
  await slow(ms);
  for (const s of c.steps) { await step(page, s); if (careful) await quiet(); }
  await quiet(); await slow(0); if (ms === -1) { await surface(page, 'Omega.').click({ timeout: 5000 }); await quiet(); }
  await page.keyboard.press('Control+s'); await quiet();
  await page.keyboard.press('Control+s'); await quiet();
}

// [the steps, what the lines are after them: { a line of DOC: what it is now }, and the same when
// no render comes back until the end (the press did nothing then, and the keys went on where they were)].
const B = 'Beta.', G = 'Gamma.', T = 'title: Tfm', U = 'auth: Afm', H = '| h |', C = 'let x;', F = '\ndigraph { a -> b }\n```\n', A = 'Alpha.\n\nBeta.';
const quote = '{bar quote}', dup = '<Control+d>', up = '<Control+Shift+ArrowUp>';
const ORDER = [
  // Enter and Backspace among the letters
  [[quote, 'ab', '<Enter>', 'c'], { [B]: '> Beta.Xab\n>\n> c' }, 'Beta.Xabc'],
  [['<Control+Alt+2>', 'ab', '<Enter>', 'c'], { [B]: '## Beta.Xab\n\nc' }, 'Beta.Xabc'],
  [[dup, 'ab', '<Enter>', 'c'], { [B]: 'Beta.Xab\n\nc\n\nBeta.X' }, 'Beta.Xabc'],
  [[up, 'ab', '<Enter>', 'c'], { [A]: 'Beta.Xab\n\nc\n\nAlpha.' }, 'Beta.Xabc'],
  [[quote, 'ab', '<Backspace>', 'c'], { [B]: '> Beta.Xac' }, 'Beta.Xac'],
  [[quote, 'ab', '<Shift+Enter>', 'c'], { [B]: '> Beta.Xab<br>c' }, 'Beta.Xab<br>c'],
  // something else pressed right after them
  [[quote, 'abc', '{bar save}'], { [B]: '> Beta.Xabc' }, 'Beta.Xabc'],
  [['<Control+Alt+2>', 'abc', '{bar save}'], { [B]: '## Beta.Xabc' }, 'Beta.Xabc'],
  [[quote, 'ab', '<Control+s>', 'cd'], { [B]: '> Beta.Xabcd' }, 'Beta.Xabcd'],
  [[quote, 'abc', '{margin}'], { [B]: '> Beta.Xabc' }, 'Beta.Xabc'],
  [[quote, 'abc', '<Control+f>'], { [B]: '> Beta.Xabc' }, 'Beta.Xabc'],
  [[quote, 'ab', '{at Gamma.}', 'cd'], { [B]: '> Beta.Xab', [G]: 'Gamma.cd' }, { [B]: 'Beta.Xab', [G]: 'Gamma.cd' }],
  [[dup, 'ab', '{at Gamma.}', 'cd'], { [B]: 'Beta.Xab\n\nBeta.X', [G]: 'Gamma.cd' }, { [B]: 'Beta.Xab', [G]: 'Gamma.cd' }],
  [[up, 'ab', up, 'cd', '<Enter>', 'ef'], { ['# Head\n\n' + A]: 'Beta.Xabcd\n\nef\n\n# Head\n\nAlpha.' }, 'Beta.Xabcdef'],
  // keys that move, delete, mark or take back
  [[quote, 'ab', '<ArrowDown>', '<End>', 'cd'], { [B]: '> Beta.Xab', [G]: 'Gamma.cd' }, 'Beta.Xabcd'],
  [[quote, 'ab', '<ArrowLeft>', 'c'], { [B]: '> Beta.Xacb' }, 'Beta.Xacb'],
  [[quote, '<Home>', 'ab', '<End>', 'cd'], { [B]: '> abBeta.Xcd' }, 'abBeta.Xcd'],
  [[quote, '<Home>', '<Delete>', 'a'], { [B]: '> aeta.X' }, 'aeta.X'],
  [[quote, 'abc def', '<Control+Backspace>', 'g'], { [B]: '> Beta.Xabc g' }, 'Beta.Xabc g'],
  [[quote, 'ab', '<Control+b>', 'cd'], { [B]: '> Beta.Xab**cd**' }, 'Beta.Xab**cd**'],
  [[quote, 'abc', '<Control+z>', 'd'], { [B]: '> Beta.Xd' }, 'Beta.Xd'],
  [[quote, 'a', '{wait 60}', 'bc', '<Control+z>', 'd'], { [B]: '> Beta.Xd' }, 'Beta.Xd'], // some of it replayed, some not
  [[quote, 'ab', '<Escape>', 'cd'], { [B]: '> Beta.Xcd' }],
  [[dup, '<Enter>', 'ab', '<Tab>', 'cd'], { '- bbb': '- bbbX\n  - abcd\n- bbbX' }, null, 'bbb'],
  [[dup, 'ab', '<Shift+Tab>', 'cd'], { '- bbb': '- bbbXabcd\n- bbbX' }, { '- bbb': '- bbbXabcd' }, 'bbb'],
  // the block that is pressed is one the action moves; the caret walks out before the words are typed
  [['<Control+Shift+ArrowDown>', '{at Gamma.}', 'ab'], { ['Beta.\n\nGamma.']: 'Gamma.ab\n\nBeta.X' }, { [B]: 'Beta.X', [G]: 'Gamma.ab' }],
  [['<Control+Shift+ArrowUp>', '{at aaa}', 'ab'], { '- aaa\n- bbb': '- bbbX\n- aaaab' }, { '- aaa\n- bbb': '- aaaab\n- bbbX' }, 'bbb'],
  [['<ArrowDown>', 'cd', '{bar save}'], { '- bbb\n- ccc': '- bbbX\n- ccccd' }, null, 'bbb'],
  // the text that is pressed joins another, or gets another line, before the words are typed
  [['<Control+Alt+2>', '<Delete>', '{at Gamma.}', 'cd'], { 'Beta.\n\nGamma.': '## Beta.XGamma.cd' }],
  [['<Home>', '<Backspace>', '<Backspace>', 'ab', '{at ccc}', 'cd'], { '- aaa\n- bbb\n- ccc': '- aaaabbbbX\n- ccccd' }, null, 'bbb'],
  [['<Enter>', '<Enter>', 'ab', '{bar save}', '{bar save}', '{field auth}', 'cd'], { '- bbb\n- ccc': '- bbbX\n\nab\n\n- ccc', [U]: U + 'cd' }, null, 'bbb'],
  [['<ArrowDown>', 'cd', '{margin}'], { '- bbb\n- ccc': '- bbbX\n- ccccd' }, null, 'bbb'],
  [['<ArrowDown>', 'cd', '{at Gamma.}', 'ef'], { '- bbb\n- ccc': '- bbbX\n- ccccd', [G]: 'Gamma.ef' }, null, 'bbb'],
  // one toolbar button after the other
  [['{bar check}', '{bar quote}', 'ab'], { [B]: '> Beta.Xab' }, 'Beta.Xab'],
  [['{bar check}', '<Enter>', '{bar quote}', 'ab'], { [B]: '- [ ] Beta.X\n\n> ab' }],
  [['{math}', '{bar quote}'], { [B]: 'Beta.X', '$$\nq\n$$': '> $$\n> q\n> $$' }],
  // pastes: what they are, not their words on one line
  [[dup, '{wait 20}', '{paste two}'], { [B]: 'Beta.Xp1\n\np2\n\nBeta.X' }],
  [[dup, '{wait 20}', '{paste list}'], { [B]: 'Beta.X\n\n- l1\n- l2\n\nBeta.X' }],
  [[dup, '{wait 20}', '{paste marked}'], { [B]: 'Beta.Xmm **nn**\n\nBeta.X' }, 'Beta.Xmm **nn**'],
  [[dup, 'ab', '{paste word}', 'cd'], { [B]: 'Beta.Xabwwcd\n\nBeta.X' }, 'Beta.Xabwwcd'],
  // a field that opens
  [['{field title}', 'abc', '{bar save}'], { [T]: T + 'abc', [B]: 'Beta.X' }, 'Beta.Xabc'],
  [['{field title}', 'ab', '<Tab>', 'cd'], { [T]: T + 'ab', [U]: U + 'cd', [B]: 'Beta.X' }, 'Beta.Xabcd'],
  [['{field title}', 'ab', '<Enter>', 'cd'], { [T]: T + 'ab', [U]: U + 'cd', [B]: 'Beta.X' }, 'Beta.Xabcd'],
  [['{field title}', '<Home>', 'ab'], { [T]: 'title: abTfm', [B]: 'Beta.X' }, 'abBeta.X'],
  [['{field title}', '{paste word}'], { [T]: T + 'ww', [B]: 'Beta.X' }, 'Beta.Xww'],
  [['{field title}', 'ab', '{field auth}', 'cd'], { [T]: T + 'ab', [U]: U + 'cd', [B]: 'Beta.X' }, 'Beta.Xabcd'],
  [['{field title}', 'ab', '{at Gamma.}', 'cd'], { [T]: T + 'ab', [B]: 'Beta.X', [G]: 'Gamma.cd' }, { [B]: 'Beta.Xab', [G]: 'Gamma.cd' }],
  [[dup, '{field auth}', 'ab'], { [U]: U + 'ab', [B]: 'Beta.X\n\nBeta.X' }, 'Beta.Xab'],
  [['{field title}', 'ab', '{at Gamma.}', '<Control+Alt+3>', 'cd'], { [T]: T + 'ab', [B]: 'Beta.X', [G]: '### Gamma.cd' }, { [B]: 'Beta.Xab', [G]: 'Gamma.cd' }],
  [['{cap fig}', '<Control+d>', '{at Gamma.}', 'ab'], { [B]: 'Beta.X', [G]: 'Gamma.ab' }, { [B]: 'Beta.X', [G]: 'Gamma.ab' }],
  [['{cap table}', '<Enter>', '{cap table}', 'ab'], { [H]: '表 1：ab\n\n' + H, [B]: 'Beta.X' }, 'Beta.Xab'],
  [['{math}', '{at Gamma.}', '{paste list}', 'ab'], { [B]: 'Beta.X', [G]: 'Gamma.\n\n- l1\n- l2ab' }],
  [['{code}', 'ab', '<Escape>'], { [C]: 'ablet x;', [B]: 'Beta.X' }],
  [['{math}', 'ab', '<Escape>'], { ['$$\nq']: '$$\nqab', [B]: 'Beta.X' }],
  [['{field title}', 'ab', '<Escape>'], { [B]: 'Beta.X' }],
  [['{cap table}', 'ab', '<ArrowLeft>', 'c'], { [H]: '表 1：acb\n\n' + H, [B]: 'Beta.X' }, 'Beta.Xacb'],
  [['{cap table}', 'ab', '<Enter>', 'cd'], { [H]: '表 1：abcd\n\n' + H, [B]: 'Beta.X' }, 'Beta.Xabcd'],
  [['{cap fig}', 'ab', '{cap table}', 'cd'], { [H]: '表 1：cd\n\n' + H, [F]: F + '\n圖 1：ab\n', [B]: 'Beta.X' }, 'Beta.Xabcd'],
  [['{cap table}', 'abc', '{margin}'], { [H]: '表 1：abc\n\n| h |', [B]: 'Beta.X' }, 'Beta.Xabc'],
  [['{cap fig}', 'abc', '{margin}'], { [F]: F + '\n圖 1：abc\n', [B]: 'Beta.X' }, 'Beta.Xabc'],
  [['{cap fig}', 'abc', '<Control+f>'], { [F]: F + '\n圖 1：abc\n', [B]: 'Beta.X' }, 'Beta.Xabc'],
  [['{code}', 'ab', '<Enter>', 'cd'], { [C]: 'ab\ncdlet x;', [B]: 'Beta.X' }, 'Beta.Xabcd'],
  [['{code}', 'ab', '<ArrowRight>', 'c'], { [C]: 'ablcet x;', [B]: 'Beta.X' }, 'Beta.Xabc'],
  [['{math}', 'ab', '<Enter>', 'cd'], { ['$$\nq']: '$$\nqab\ncd', [B]: 'Beta.X' }, 'Beta.Xabcd'],
  [['{math}', 'ab', '<Home>', 'c'], { ['$$\nq']: '$$\ncqab', [B]: 'Beta.X' }, 'cBeta.Xab'],
  // left or saved, then typed on at once
  [['{field title}', '{wait 700}', 'ab', '<Control+s>', 'cd'], { [T]: T + 'abcd', [B]: 'Beta.X' }],
  [[dup, 'ab', '{paste list}', '<Tab>', 'cd'], { [B]: 'Beta.Xab\n\n- l1\n  - l2cd\n\nBeta.X' }],
  [[dup, '{bar quote}', '{field auth}', 'ab'], { [U]: U + 'ab', [B]: '> Beta.X\n\nBeta.X' }],
  // a key or a paste that makes the line the words go in
  [['<Enter>', 'ab', '{at Gamma.}', 'cd'], { [B]: 'Beta.X\n\nab', [G]: 'Gamma.cd' }],
  [['<Enter>', 'ab', '{field auth}', 'cd'], { [U]: U + 'cd', [B]: 'Beta.X\n\nab' }],
  [['<Enter>', 'ab', '{field auth}', 'cd'], { [U]: U + 'cd', '- bbb': '- bbbX\n- ab' }, null, 'bbb'],
  [['<Home>', '<Backspace>', 'ab', '{at Gamma.}', 'cd'], { [G]: 'Gamma.cd', '- aaa\n- bbb\n- ccc': '- aaa\n\nabbbbX\n\n- ccc' }, null, 'bbb'],
  [['{paste list}', 'ab', '{at Gamma.}', 'cd'], { [B]: 'Beta.X\n\n- l1\n- l2ab', [G]: 'Gamma.cd' }],
  [['<Enter>', 'ab', '{field auth}', '<Control+Alt+3>', 'cd'], { [U]: U + 'cd', [B]: 'Beta.X\n\nab' }],
  [['ab', '<Control+s>', 'cd', '{at Gamma.}', '{wait 700}', '{bar quote}', 'ef'], { [B]: 'Beta.Xabcd', [G]: '> Gamma.ef' }],
  [['{field title}', '{at Gamma.}', '{bar quote}', 'ab'], { [B]: 'Beta.X', [G]: '> Gamma.ab' }],
  [['{field title}', '{at Gamma.}', '{field auth}', 'ab'], { [U]: U + 'ab', [B]: 'Beta.X' }],
  [['{field auth}', 'ab', '{paste word}', '<Control+s>', 'cd'], { [U]: U + 'abwwcd', [B]: 'Beta.X' }, 'Beta.Xabwwcd'],
  [['{cap table}', '{wait 700}', 'ab', '<Control+s>', 'cd'], { [H]: '表 1：abcd\n\n' + H, [B]: 'Beta.X' }],
  [['{cap table}', '{wait 700}', 'ab', '<Enter>', 'cd'], { [H]: '表 1：abcd\n\n' + H, [B]: 'Beta.X' }],
  [['{code}', '{wait 700}', 'ab', '<Escape>', 'cd'], { [C + '\n```']: 'ablet x;\n```\n\ncd', [B]: 'Beta.X' }],
  [[dup, 'ab', '{cap table}', 'cd'], { [H]: '表 1：cd\n\n' + H, '- bbb': '- bbbXab\n- bbbX' }, null, 'bbb'],
  // the same thing pressed again after some words, or a field or a text gone back to
  [['{code end}', 'ab', '{code end}', 'cd'], { [C]: 'let x;abcd', [B]: 'Beta.X' }],
  [['{code end}', 'ab', '{code}', 'cd'], { [C]: 'cdlet x;ab', [B]: 'Beta.X' }],
  [['{code end}', 'ab', '{code end}', '{wait 1500}', 'cd'], { [C]: 'let x;abcd', [B]: 'Beta.X' }],
  [['{math}', 'ab', '{math}', 'cd'], { ['$$\nq']: '$$\nqabcd', [B]: 'Beta.X' }],
  [['{field title}', 'ab', '{field auth}', 'cd', '{field title}', 'ef'], { [T]: T + 'abef', [U]: U + 'cd', [B]: 'Beta.X' }],
  [['{field title}', 'ab', '{at Gamma.}', 'cd', '{field title}', 'ef'], { [T]: T + 'abef', [B]: 'Beta.X', [G]: 'Gamma.cd' }],
  [['{field auth}', 'ab', '{at Gamma.}', '{field auth}', 'cd'], { [U]: U + 'abcd', [B]: 'Beta.X' }],
  [['{code end}', 'ab', '{at Gamma.}', 'cd', '{code end}', 'ef'], { [C]: 'let x;abef', [B]: 'Beta.X', [G]: 'Gamma.cd' }],
  [['{math}', 'ab', '{at Gamma.}', 'cd', '{math}', 'ef'], { ['$$\nq']: '$$\nqabef', [B]: 'Beta.X', [G]: 'Gamma.cd' }],
  [['{math}', 'ab', '{at Gamma.}', 'cd', '{hold math}', 'ef'], { ['$$\nq']: '$$\nqabef', [B]: 'Beta.X', [G]: 'Gamma.cd' }],
  [['{cap table}', 'ab', '{at Gamma.}', 'cd', '{cap table}', 'ef'], { [H]: '表 1：abef\n\n' + H, [B]: 'Beta.X', [G]: 'Gamma.cd' }],
  // the same with the first one open for a while: it is still on the screen while its words are written
  [['{code end}', '{wait 1500}', 'ab', '{at Gamma.}', '{code end}', 'ef'], { [C]: 'let x;abef', [B]: 'Beta.X' }],
  [['{code end}', '{wait 1500}', 'ab', '{at Gamma.}', 'cd', '{code end}', 'ef'], { [C]: 'let x;abef', [B]: 'Beta.X', [G]: 'Gamma.cd' }],
  [['{math}', '{wait 1500}', 'ab', '{at Gamma.}', '{math}', 'ef'], { ['$$\nq']: '$$\nqabef', [B]: 'Beta.X' }],
  [['{math}', '{wait 1500}', 'ab', '{at Gamma.}', '{hold math}', 'ef'], { ['$$\nq']: '$$\nqabef', [B]: 'Beta.X' }],
  [['{field title}', '{wait 1500}', 'ab', '{at Gamma.}', '{field title}', 'ef'], { [T]: T + 'abef', [B]: 'Beta.X' }],
  [['{cap table}', '{wait 1500}', 'ab', '{at Gamma.}', '{cap table}', 'ef'], { [H]: '表 1：abef\n\n' + H, [B]: 'Beta.X' }],
  // a selection made while words wait: by words, lines, the button down, Shift
  [['<Enter>', 'ab', '{dbl Gamma.}', 'cd'], { [B]: 'Beta.X\n\nab', [G]: 'cd.' }],
  [['<Enter>', 'ab', '{dbl Gamma.}', '{wait 1500}', '<Control+b>'], { [B]: 'Beta.X\n\nab', [G]: '**Gamma**.' }],
  [[quote, 'ab', '{dbl Gamma.}', 'cd'], { [B]: '> Beta.Xab', [G]: 'cd.' }],
  [['<Enter>', 'ab', '{tri Gamma.}', 'cd'], { [B]: 'Beta.X\n\nab', [G]: 'cd' }],
  [[quote, 'ab', '{drag Gamma.}', 'cd'], { [B]: '> Beta.Xab', [G]: 'cd' }],
  [[quote, 'ab', '{drag Gamma.}', '{wait 1500}', '<Delete>', 'cd'], { [B]: '> Beta.Xab', [G]: 'cd' }],
  [['<Enter>', 'ab', '{at Gamma.}', '{shift Gamma.}', 'cd'], { [B]: 'Beta.X\n\nab', [G]: 'Gcd' }],
  // blocks selected while words wait: the keyboard is theirs, and the action before leaves them selected
  [[quote, 'ab', '{over Gamma. aaa}', '<Delete>'], { [B]: '> Beta.Xab', 'Gamma.\n\n- aaa\n': '' }],
  [[quote, 'ab', '{over Gamma. aaa}', '{wait 1500}', '<Delete>'], { [B]: '> Beta.Xab', 'Gamma.\n\n- aaa\n': '' }],
  [['ab', '{over Gamma. aaa}', '<Delete>'], { [B]: 'Beta.Xab', 'Gamma.\n\n- aaa\n': '' }],
  [['ab', '{slow Gamma. aaa}', '<Delete>'], { [B]: 'Beta.Xab', 'Gamma.\n\n- aaa\n': '' }],
  [['{code end}', 'ab', '{over Gamma. aaa}', '{wait 1500}', '<Delete>'], { [C]: 'let x;ab', [B]: 'Beta.X', 'Gamma.\n\n- aaa\n': '' }],
  [[quote, 'ab', '{over Gamma. aaa}', '<Escape>', '{at Alpha.}', 'cd'], { ['Alpha.\n']: 'Alpha.cd\n', [B]: '> Beta.Xab' }],
  // a cell of the table whose caption is being typed
  [['{cap table}', 'ab', '{at Gamma.}', 'cd', '{at cel}', 'ef'], { [H]: '表 1：ab\n\n' + H, '| cel |': '| celef |', [B]: 'Beta.X', [G]: 'Gamma.cd' }],
  [['{cap table}', '{wait 700}', 'ab', '{at cel}', 'ef'], { [H]: '表 1：ab\n\n' + H, '| cel |': '| celef |', [B]: 'Beta.X' }],
  // a text pressed after an Enter that was replayed
  [['<Control+s>', 'ab', '<Enter>', 'cd', '{wait 550}', '{at Gamma.}', 'ef'], { [B]: 'Beta.Xab\n\ncd', [G]: 'Gamma.ef' }],
  // a paste right behind an undo in a quote; ↑ to 文件資訊 selects it, and the key behind is not for the text left
  [[quote, 'g', '<Control+z>', '{wait 300}', '{paste word}'], { [B]: '> Beta.Xww' }],
  [['<Control+Shift+ArrowUp>', '<Control+Shift+ArrowUp>', '<ArrowUp>', '<Control+Backspace>', '<Control+Backspace>'], { ['# Head\n\n' + A]: 'Beta.X\n\n# Head\n\nAlpha.' }],
  // ↓ from right behind bold text that was pasted: the column is kept
  [['{paste marked}', '<ArrowDown>', 'ab'], { '- bbb\n- ccc': '- bbbXmm **nn**\n- cccab' }, null, 'bbb'],
].map(asCase);
// The same on a page that is slow to replay (late()): pressed between the render and the keys before it.
const LATE = [
  [['<Tab>', '{at Gamma.}', '<ArrowLeft>', '<Shift+Enter>', '{wait 440}', '{field auth}', '{wait 600}', 'ab'], { '- bbb': '  - bbbX', [G]: 'Gamma<br>.', [U]: U + 'ab' }, null, 'bbb'],
  ...[470, 480, 490].map((n) => [[dup, '<Home>', '<ArrowUp>', quote, '{wait ' + n + '}', '{field auth}', '{wait 600}', 'ab'], { '- aaa\n- bbb': '> aaa\n\n- bbbX\n- bbbX', [U]: U + 'ab' }, null, 'bbb']),
  [['<Enter>', '<Delete>', '{wait 160}', up, 'ab'], { ['Beta.\n\nGamma.']: 'abGamma.\n\nBeta.X' }],
  [['<Control+Alt+3>', '<Delete>', '<Delete>', '<Backspace>'], { '- ccc\n\n| h |\n|---|\n| cel |\n': '\n### ccc\n' }, null, 'ccc'],
].map(asCase);
function asCase([steps, slow, down, at]) { return { steps, at, slow: file(slow), down: down ? file(typeof down === 'string' ? { [B]: down } : down) : null }; }
function file(lines) {
  let out = DOC.replace('Omega.', 'Omega.Q');
  for (const [was, now] of Object.entries(lines)) { if (out.split(was).length !== 2) throw new Error('not once: ' + was); out = out.replace(was, () => now); }
  return out;
}

module.exports = { DOC, ORDER, LATE, guard, late, play, step };
