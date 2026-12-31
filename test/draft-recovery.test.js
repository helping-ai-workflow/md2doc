#!/usr/bin/env node
'use strict';

// Unsaved work that survives a crash, in real browsers (Chromium and WebKit):
// lib/editor/page/drafts.js on the edit page against lib/editor/draft-store.js.
//
//   crash:   type, SIGKILL the browser and the md2doc process, open the file
//            again and get the text back. The server is the real CLI, in a
//            process of its own.
//   same:    what the draft holds while a block is being typed in is, byte for
//            byte, what Ctrl+S then writes, for every kind of block.
//   the rest: when a draft goes, two tabs, a file changed meanwhile, a folder
//            that cannot be written, and a document nobody edits.
//
// Run:   npm run test:browser (part of it), or
//        MD2DOC_ENGINES=chromium node test/draft-recovery.test.js [part of a name]

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawn } = require('child_process');
const playwright = require('playwright');
const { createEditorServer } = require('../lib/editor/server.js');
const listRandom = require('./tools/list-random.js');
const { createDraftStore } = require('../lib/editor/draft-store.js');

const { CLIENT_SRC } = require('./tools/frozen-client.js');
const BIN = path.join(__dirname, '..', 'bin', 'md2doc.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const only = process.argv[2] || '';
const engines = (process.env.MD2DOC_ENGINES || 'chromium,webkit').split(',').map((s) => s.trim()).filter(Boolean);

const F = '\x60\x60\x60';
// One black dot on a 160 x 100 canvas: large enough for the picture toolbar.
const GIF = Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64');
GIF.writeUInt16LE(160, 6); GIF.writeUInt16LE(100, 8);
const DOC = [
  '---', 'status: draft', 'owner: MAC', '---', '',
  '# Title', '', 'First paragraph with **bold** text.', '',
  'Pic ![p](p.png) and H~2~O tail.', '',
  '- one', '- two', '  - deep', '', '  Under two.', '', '- three', '- held', '  ```js', '  let held = 1;', '  ```', '',
  '1. first', '2. second', '',
  '| Signal | Width |', '|---|---|', '| clk | 1 |', '| rst | 2 |', '',
  F + 'js', 'let a = 1;', F, '',
  '> quoted line', '',
  '$$', 'x + y', '$$', '',
  'Refers[^1] here.', '', '[^1]: The note.', '',
  '![old](data:image/gif;base64,' + GIF.toString('base64') + ')', '',
  'Last paragraph.', '',
].join('\n');

const temps = [];
function temp(md) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-recovery-'));
  temps.push(dir);
  const file = path.join(dir, 'doc.md');
  fs.writeFileSync(file, md === undefined ? DOC : md, 'utf8');
  return { file, cfg: path.join(dir, 'cfg'), drafts: path.join(dir, 'cfg', 'drafts') };
}
const read = (t) => fs.readFileSync(t.file, 'utf8');
const draftFiles = (t) => { try { return fs.readdirSync(t.drafts).filter((n) => n.endsWith('.json')); } catch (e) { return []; } };

// Reads until `ok` holds or the time is up, and returns the last value read:
// the caller asserts on it, so a wrong guess fails with the real value.
async function until(get, ok, ms) {
  const t0 = Date.now();
  for (;;) {
    const v = await get();
    if (ok(v) || Date.now() - t0 > (ms || 15000)) return v;
    await wait(25); // the poll interval
  }
}
const status = (page) => page.evaluate(() => window.__md2docDrafts.status());
// The newest text has reached the disk (or there was nothing to write).
async function draftSettled(page) {
  const s = await until(() => status(page), (v) => !v.pending);
  assert.strictEqual(s.pending, false, 'the draft was written: ' + JSON.stringify(s));
  assert.strictEqual(s.readError, null, 'the page could be read');
  return s;
}
const offers = (page) => page.evaluate(() => window.__md2docDrafts.offers());
const offered = (page, n) => until(() => offers(page), (o) => o.length >= n, 6000);
async function open(browser, url, viewport) {
  const context = await browser.newContext({ viewport: viewport || { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.errs = [];
  page.on('pageerror', (e) => page.errs.push(String(e)));
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForSelector('.ed-toolbar');
  await page.waitForFunction(() => !!window.__md2docDrafts);
  return page;
}
async function save(page) {
  const isSave = (r) => new URL(r.url()).pathname === '/api/save';
  const [res] = await Promise.all([page.waitForResponse(isSave, { timeout: 20000 }), page.keyboard.press('Control+s')]);
  return res.status();
}

// ── how each kind of block is opened for typing ──
const clickEnd = (sel, text) => async (page) => {
  await page.locator(sel).filter({ hasText: text }).last().click();
  await page.keyboard.press('End');
};
async function rawBox(page, text) {
  const block = page.locator('.content > .ed-block').filter({ hasText: text }).last();
  await block.hover();
  await block.locator(':scope > .ed-handle').click();
  await page.waitForSelector('.ed-handle-menu-btn', { state: 'visible' });
  await page.evaluate(() => [...document.querySelectorAll('.ed-handle-menu-btn')].find((b) => b.textContent.trim() === 'MD 原始碼').click());
  await page.waitForSelector('textarea.ed-raw');
  await page.keyboard.press('Control+End');
}
const SURFACES = {
  'a paragraph': { open: clickEnd('.content p', 'First paragraph') },
  'a line with a picture': { open: clickEnd('.content p', 'tail.') },
  'a table cell': { open: clickEnd('.content td', 'clk') },
  'a code block': { open: async (page) => {
    await page.locator('.content pre').filter({ hasText: 'let a' }).click();
    await page.waitForSelector('pre[data-ed-code-edit]');
    await page.keyboard.press('Control+End');
  } },
  'an item that holds code': { open: clickEnd('.ed-li-text', 'held') },
  'the code of an item': { open: async (page) => {
    await page.locator('.content pre').filter({ hasText: 'let held' }).click();
    await page.waitForSelector('pre[data-ed-code-edit]');
    await page.keyboard.press('Control+End');
  } },
  'a raw box': { open: (page) => rawBox(page, 'Last paragraph.') },
  'a heading': { open: clickEnd('.content h1', 'Title') },
  'a list item': { open: clickEnd('.ed-li-text', 'two') },
  'a nested item': { open: clickEnd('.ed-li-text', 'deep') },
  'a numbered item': { open: clickEnd('.ed-li-text', 'second') },
  'a paragraph under an item': { open: clickEnd('.content p', 'Under two.') },
  'a quote': { open: clickEnd('.content blockquote p, .content blockquote', 'quoted line') },
  'a footnote': { open: clickEnd('.ed-block[data-block-type="footnoteDef"] .ed-wys-armed', 'The note.') },
  'a formula': { typed: ' + zq7', open: async (page) => {
    await page.locator('.ed-block .katex-display').first().click();
    await page.waitForSelector('textarea.ed-mathblock-src');
    await page.keyboard.press('Control+End');
  } },
  'a 文件資訊 field': { open: async (page) => {
    await page.locator('.ed-fm-field[data-fm-key="owner"]').click();
    await page.keyboard.press('End');
  } },
  'a new 文件資訊 row': { typed: 'zq7', open: async (page) => {
    await page.locator('.ed-fm-add').click();
    await page.waitForSelector('.ed-fm-new .ed-fm-name');
    await page.keyboard.type('reviewer');
    await page.keyboard.press('Tab');
  } },
  'a new paragraph under an item': { open: async (page) => {
    await clickEnd('.content p', 'Under two.')(page);
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-ed-transient][data-list-para]');
  } },
  'a new list item': { open: async (page) => { await clickEnd('.ed-li-text', 'three')(page); await page.keyboard.press('Enter'); } },
  'the alternative text of a picture': { typed: 'zq7', open: async (page) => {
    // The toolbar hides on a scroll, so the scroll comes first.
    await page.evaluate(() => new Promise((r) => {
      document.querySelector('.content img[alt="old"]').scrollIntoView({ block: 'center' });
      requestAnimationFrame(() => requestAnimationFrame(r));
    }));
    await page.locator('.content img[alt="old"]').hover();
    await page.locator('.ed-imgtb-btn', { hasText: '替代文字' }).click();
    await page.waitForSelector('.ed-imgtb-input');
  }, commit: 'Enter' },
  'the caption of a table': { typed: 'zq7', open: async (page) => {
    await page.locator('.content table').hover();
    await page.locator('[data-cap="tab"] .ed-cap-text').first().click();
  } },
  'a new paragraph': { open: async (page) => { await clickEnd('.content p', 'Last paragraph.')(page); await page.keyboard.press('Enter'); } },
  'the Markdown pane': { open: async (page) => {
    await page.keyboard.press('Control+Alt+m');
    await page.waitForSelector('textarea.ed-md-ta');
    await page.click('textarea.ed-md-ta');
    await page.keyboard.press('Control+End');
  } },
};
const TYPED = 'zq7 & <b> * done';

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

// ── crash ──
// The real thing: the CLI in its own process, the browser in its own.
function startCli(t) {
  const child = spawn(process.execPath, [BIN, '--edit', '--no-open', t.file], {
    env: Object.assign({}, process.env, { MD2DOC_CONFIG_DIR: t.cfg, MD2DOC_LAUNCHER_NO_OPEN: '1' }), stdio: ['ignore', 'pipe', 'inherit'],
  });
  const url = new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (b) => { out += b; const m = /http:\/\/127\.0\.0\.1:\d+\/\S+/.exec(out); if (m) resolve(m[0]); });
    child.on('exit', (code) => reject(new Error('md2doc exited ' + code + ': ' + out)));
  });
  url.catch(() => {});
  return { child, url };
}
function killed(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const gone = new Promise((r) => child.once('exit', r));
  child.kill('SIGKILL');
  return gone;
}
for (const name of ['a paragraph', 'a table cell', 'a code block', 'a raw box']) {
  check('crash: mid-typing in ' + name + ', the browser and md2doc are killed, the text comes back', async (engine) => {
    const t = temp();
    const cli = startCli(t);
    const host = await playwright[engine].launchServer();
    let expected;
    try {
      const page = await open(await playwright[engine].connect(host.wsEndpoint()), await cli.url);
      await SURFACES[name].open(page);
      await page.keyboard.type(TYPED);
      // No blur, no commit, no save: only the pause a draft waits for.
      const s = await draftSettled(page);
      assert.strictEqual(s.held, true, 'a draft is held');
      expected = await page.evaluate(() => window.__md2docDrafts.textNow());
      assert.strictEqual(await page.evaluate(() => document.title.startsWith('● ')), true, 'still unsaved');
    } finally {
      await Promise.all([host.kill(), killed(cli.child)]);
    }
    assert.strictEqual(read(t), DOC, 'the file never changed');
    assert.ok(expected.includes('zq7'), expected);
    const again = startCli(t);
    const browser = await playwright[engine].launch();
    try {
      const page = await open(browser, await again.url);
      const found = await offered(page, 1);
      assert.deepStrictEqual(found.map((o) => [o.inUse, o.changedOnDisk]), [[false, false]]);
      assert.ok(Math.abs(Date.now() - found[0].savedAt) < 120000, 'the time it was written');
      assert.strictEqual(await page.evaluate(() => document.body.textContent.includes('zq7') && !!document.querySelector('.content') &&
        document.querySelector('.content').textContent.includes('zq7')), false, 'offered, not applied');
      assert.strictEqual(await page.evaluate((id) => window.__md2docDrafts.restore(id), found[0].id), true);
      assert.ok((await page.locator('.content').textContent()).includes('zq7'), 'on the page');
      assert.strictEqual(read(t), DOC, 'restoring wrote nothing to the file');
      await draftSettled(page);
      assert.strictEqual(draftFiles(t).length, 2, 'the restored draft stays until the save, beside this page\'s own');
      assert.strictEqual(await save(page), 200);
      assert.strictEqual(read(t), expected);
      const left = await until(() => draftFiles(t), (n) => n.length === 0);
      assert.deepStrictEqual(left, [], 'saved: no draft is left');
      assert.deepStrictEqual(page.errs, []);
    } finally {
      await browser.close();
      await killed(again.child);
    }
  });
}

// ── in-process server, one browser ──
async function boot(t, opts) {
  return createEditorServer(Object.assign({ files: [t.file], clientJs: CLIENT_SRC, configDir: t.cfg }, opts || {}));
}
const withPage = (md, fn, opts) => async (engine, browser) => {
  const t = temp(md);
  const srv = await boot(t, opts);
  const page = await open(browser, srv.urlFor(t.file));
  try {
    await fn(page, t, srv, browser);
    assert.deepStrictEqual(page.errs, [], 'page errors');
  } finally {
    await page.context().close();
    srv.close();
  }
};

for (const name of Object.keys(SURFACES)) {
  check('same: the draft of ' + name + ' is what Ctrl+S writes', withPage(undefined, async (page, t) => {
    await SURFACES[name].open(page);
    await page.keyboard.type(SURFACES[name].typed || TYPED);
    // Keys pressed while the Enter's render is out are held until it lands.
    await until(() => page.evaluate(() => window.__md2docDrafts.textNow()), (x) => x.includes('zq7'), 5000);
    // One read of the page, with nothing committed in between.
    const [now, html] = await page.evaluate(() => {
      const before = document.querySelector('.content').innerHTML;
      const text = window.__md2docDrafts.textNow();
      return [text, before === document.querySelector('.content').innerHTML];
    });
    assert.strictEqual(html, true, 'reading the page changed nothing on it');
    assert.ok(now.includes('zq7'), now);
    assert.strictEqual(read(t), DOC);
    if (SURFACES[name].commit) await page.keyboard.press(SURFACES[name].commit);
    assert.strictEqual(await save(page), 200);
    assert.strictEqual(now, read(t));
  }));
}
check('a formula that is not one yet is kept as it was typed', withPage(undefined, async (page) => {
  await SURFACES['a formula'].open(page);
  await page.keyboard.type(' + \\frac{');
  const now = await page.evaluate(() => window.__md2docDrafts.textNow());
  assert.ok(now.includes('$$\nx + y + \\frac{\n$$'), now);
}));
// A formula the file could not read back is held in its field: nothing of it is
// written, and the page itself still shows the last one that was a formula.
for (const [where, md, want] of [
  ['a paragraph', 'Q $x$ and $y$ end.', (f) => 'Q ' + f + ' and $y$ end.'],
  ['a list item', '- one\n- Q $x$ end\n  - deep', (f) => '- one\n- Q ' + f + ' end\n  - deep'],
  ['a table cell', '| a | b |\n|---|---|\n| $x$ | $y$ |', (f) => '| a | b |\n|---|---|\n| ' + f + ' | $y$ |'],
  ['a quote', '> Q $x$ end.', (f) => '> Q ' + f + ' end.'],
]) for (const typed of ['zq7\\', '$zq7$']) {
  const doc = (body) => '# D\n\n' + body + '\n\nOmega.\n';
  check('a formula held in its field (' + typed + ') is kept: ' + where, withPage(doc(md), async (page, t) => {
    await page.locator('.ed-math').first().click();
    await page.waitForSelector('.ed-mathpop-input');
    await page.keyboard.type(typed);
    const s = await draftSettled(page);
    assert.strictEqual(s.held, true);
    const kept = JSON.parse(fs.readFileSync(path.join(t.drafts, draftFiles(t)[0]), 'utf8')).text;
    assert.strictEqual(kept, doc(want('$x' + typed + '$')));
    const runs = (await page.evaluate(() => window.__md2docDrafts.status())).cost.runs;
    await wait(3000);
    assert.strictEqual((await page.evaluate(() => window.__md2docDrafts.status())).cost.runs, runs, 'read once, not again and again');
    assert.strictEqual(await page.locator('.ed-mathpop-input').inputValue(), 'x' + typed, 'the field is as it was');
    assert.strictEqual(read(t), doc(md), 'the file has nothing of it');
  }));
}
check('the draft keeps the spelling a save keeps', withPage('# D\n\nA _word_ and __bold__ <https://a.example/> here.\n\n> A _word_ quoted.\n\n* A _word_ item\n* two\n', async (page, t) => {
  for (const sel of ['.content p', '.content blockquote p, .content blockquote', '.ed-li-text']) {
    await clickEnd(sel, 'word')(page);
    await page.keyboard.type(' zq7');
    const now = await textNow(page);
    assert.strictEqual(await save(page), 200);
    assert.strictEqual(now, read(t), sel);
  }
  assert.strictEqual(read(t).match(/_word_/g).length, 3, read(t));
}));
check('an Enter whose render failed is in the draft, and typing after it', withPage(undefined, async (page, t) => {
  let hit = 0;
  await page.route('**/api/render', (route) => { hit++; return route.fulfill({ status: 500, contentType: 'text/plain', body: 'boom' }); });
  await page.route('**/__live', (route) => route.fulfill({ status: 204, body: '' }));
  await until(() => page.evaluate(() => fetch('/__live').then((r) => r.status, () => 0)), (s) => s === 204);
  await page.locator('.content h1').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await until(() => hit, (n) => n > 0);
  await page.waitForSelector('.ed-conflict[data-level="error"]');
  const s = await draftSettled(page);
  assert.strictEqual(s.held, true);
  const kept = JSON.parse(fs.readFileSync(path.join(t.drafts, draftFiles(t)[0]), 'utf8')).text;
  assert.ok(/# Ti\n\n(?:# )?tle\n/.test(kept), kept.slice(0, 120));
}));
check('same: an emptied paragraph, and a Windows file keeps its line ends', withPage(DOC.replace(/\n/g, '\r\n'), async (page, t) => {
  await clickEnd('.content p', 'Last paragraph.')(page);
  for (let i = 0; i < 'Last paragraph.'.length; i++) await page.keyboard.press('Backspace');
  const emptied = await page.evaluate(() => window.__md2docDrafts.textNow());
  assert.strictEqual(emptied.includes('Last'), false);
  await page.keyboard.type('Other');
  const now = await page.evaluate(() => window.__md2docDrafts.textNow());
  assert.strictEqual(await save(page), 200);
  assert.strictEqual(now, read(t));
  assert.strictEqual(/[^\r]\n/.test(now), false, 'every line ends as the file\'s do');
}));

check('a document nobody edits writes nothing', withPage(undefined, async (page, t) => {
  await SURFACES['a paragraph'].open(page);
  await SURFACES['a table cell'].open(page);
  await SURFACES['a raw box'].open(page);
  await page.click('.ed-cancel');
  await draftSettled(page);
  const s = await status(page);
  assert.deepStrictEqual([s.held, s.cost.writes], [false, 0]);
  assert.strictEqual(fs.existsSync(t.cfg), false, 'not even the folder');
}));

check('undo back to the saved text removes the draft; so does deleting what was typed', withPage(undefined, async (page, t) => {
  await SURFACES['a paragraph'].open(page);
  await page.keyboard.type('abc');
  await draftSettled(page);
  assert.strictEqual(draftFiles(t).length, 1);
  for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
  await until(() => draftFiles(t), (n) => n.length === 0);
  assert.deepStrictEqual(draftFiles(t), [], 'typed and deleted again');
  await page.keyboard.type('def');
  await page.locator('.content h1').click(); // commits the paragraph
  await draftSettled(page);
  assert.strictEqual(draftFiles(t).length, 1);
  await page.keyboard.press('Control+z');
  await until(() => draftFiles(t), (n) => n.length === 0);
  assert.deepStrictEqual(draftFiles(t), [], 'undone');
  await page.keyboard.press('Control+y');
  await until(() => draftFiles(t), (n) => n.length === 1);
  assert.strictEqual(draftFiles(t).length, 1, 'and redone');
}));

check('steady typing is written every few seconds, not only after a pause', withPage(undefined, async (page, t) => {
  await SURFACES['a paragraph'].open(page);
  // Time is the subject here: a key every 100 ms never leaves an 800 ms pause.
  const t0 = Date.now();
  let at = null;
  while (at === null && Date.now() - t0 < 15000) {
    await page.keyboard.type('k');
    await wait(100);
    if (draftFiles(t).length) at = Date.now() - t0;
  }
  assert.ok(at !== null && at < 8000, 'first draft after ' + at + ' ms of steady typing');
}));

check('two tabs on one file: two drafts, neither offered while its tab is open, both kept', withPage(undefined, async (page, t, srv, browser) => {
  const second = await open(browser, srv.urlFor(t.file));
  await SURFACES['a paragraph'].open(page);
  await page.keyboard.type('from one');
  await SURFACES['a heading'].open(second);
  await second.keyboard.type('from two');
  await draftSettled(page); await draftSettled(second);
  assert.strictEqual(draftFiles(t).length, 2);
  const third = await open(browser, srv.urlFor(t.file));
  await until(() => third.evaluate(async () => window.__md2docDrafts.status().pending), (p) => !p);
  assert.deepStrictEqual(await offers(third), [], 'both are being typed into');
  await second.context().close();
  const free = await offered(third, 1);
  assert.strictEqual(free.length, 1, 'the closed tab\'s draft is offered');
  const texts = draftFiles(t).map((n) => JSON.parse(fs.readFileSync(path.join(t.drafts, n), 'utf8')).text);
  assert.deepStrictEqual([texts.filter((x) => x.includes('from one')).length, texts.filter((x) => x.includes('from two')).length], [1, 1]);
  await third.context().close();
}));

// A page that closed with unsaved work, then `change` to the file, then opened again.
const reopened = (change, fn) => async (engine, browser) => {
  const t = temp();
  const srv = await boot(t);
  try {
    const page = await open(browser, srv.urlFor(t.file));
    await SURFACES['a paragraph'].open(page);
    await page.keyboard.type('mine');
    await draftSettled(page);
    const text = await page.evaluate(() => window.__md2docDrafts.textNow());
    await page.context().close();
    change(t);
    const next = await open(browser, srv.urlFor(t.file));
    const found = await offered(next, 1);
    assert.strictEqual(found.length, 1);
    await fn(next, t, found[0], text);
    assert.deepStrictEqual(next.errs, []);
    await next.context().close();
  } finally { srv.close(); }
};
check('a restored draft is unsaved work, one undo from the file', reopened(() => {}, async (page, t, offer, text) => {
  assert.strictEqual(offer.changedOnDisk, false);
  await page.evaluate((id) => window.__md2docDrafts.restore(id), offer.id);
  assert.strictEqual(await page.evaluate(() => window.__md2docDrafts.textNow()), text);
  assert.strictEqual(await page.evaluate(() => document.title.startsWith('● ')), true);
  await page.keyboard.press('Control+z');
  const back = await until(() => page.evaluate(() => window.__md2docDrafts.textNow()), (x) => x === DOC);
  assert.strictEqual(back, DOC);
  // The text goes back at once, the title when the page has been drawn.
  assert.strictEqual(await until(() => page.evaluate(() => document.title.startsWith('● ')), (x) => x === false), false);
}));
check('discarding removes the draft and leaves the file', reopened(() => {}, async (page, t, offer) => {
  await page.evaluate((id) => window.__md2docDrafts.discard(id), offer.id);
  assert.deepStrictEqual([draftFiles(t), await offers(page), read(t)], [[], [], DOC]);
}));
const THEIRS = DOC.replace('Last paragraph.', 'Changed elsewhere.');
for (const [how, change] of [
  ['', (t) => fs.writeFileSync(t.file, THEIRS)],
  [' and its old time put back', (t) => { const st = fs.statSync(t.file); fs.writeFileSync(t.file, THEIRS); fs.utimesSync(t.file, st.atime, st.mtime); }],
]) {
  check('the file changed meanwhile' + how + ': the offer says so, and saving the draft is a conflict', reopened(change, async (page, t, offer, text) => {
    assert.strictEqual(offer.changedOnDisk, true);
    assert.ok((await page.locator('.content').textContent()).includes('Changed elsewhere.'), 'the page shows the file');
    await page.evaluate((id) => window.__md2docDrafts.restore(id), offer.id);
    assert.strictEqual(await page.evaluate(() => window.__md2docDrafts.textNow()), text);
    assert.strictEqual(await save(page), 409);
    assert.strictEqual(read(t), THEIRS, 'the newer file is untouched');
    await page.waitForSelector('.ed-conflict[data-conflict="unsaved"]');
    await draftSettled(page);
    assert.strictEqual(draftFiles(t).length, 2, 'and the draft is still kept, beside this page\'s own');
  }));
}
const restore = (page, id) => page.evaluate((x) => window.__md2docDrafts.restore(x), id);
const textNow = (page) => page.evaluate(() => window.__md2docDrafts.textNow());
const clean = (page) => until(() => page.evaluate(() => !document.title.startsWith('● ')), (x) => x);
const change = (t) => fs.writeFileSync(t.file, THEIRS);
// The restore undone: the page is clean and closes without a question, so the
// draft has to be there still, and offered.
check('a restore that is undone gives the draft back', reopened(() => {}, async (page, t, offer, text) => {
  assert.strictEqual(await restore(page, offer.id), true);
  await draftSettled(page);
  assert.deepStrictEqual(await offers(page), [], 'taken');
  await page.keyboard.press('Control+z');
  assert.strictEqual(await clean(page), true);
  await draftSettled(page);
  assert.deepStrictEqual((await offered(page, 1)).map((o) => o.id), [offer.id], 'offered again');
  const kept = () => draftFiles(t).map((n) => JSON.parse(fs.readFileSync(path.join(t.drafts, n), 'utf8')).text);
  assert.deepStrictEqual(await until(kept, (k) => k.length === 1), [text], 'and on disk');
  assert.strictEqual(await save(page), 200, 'a save that changes nothing');
  await page.keyboard.press('Control+y');
  await until(() => textNow(page), (x) => x === text);
  assert.deepStrictEqual(await until(() => offers(page), (o) => o.length === 0), [], 'redone: taken again');
  assert.strictEqual(await save(page), 200);
  assert.deepStrictEqual(await until(() => draftFiles(t), (n) => n.length === 0), [], 'saved: none is left');
}));
check('a restore over a changed file, undone: the page saves as before; redone: a conflict again', reopened(change, async (page, t, offer, text) => {
  assert.strictEqual(await restore(page, offer.id), true);
  await page.keyboard.press('Control+z');
  assert.strictEqual(await clean(page), true);
  await page.keyboard.press('Control+y');
  await until(() => textNow(page), (x) => x === text);
  assert.strictEqual(await save(page), 409, 'redone');
  assert.strictEqual(read(t), THEIRS);
  await page.keyboard.press('Control+z');
  assert.strictEqual(await clean(page), true);
  await SURFACES['a heading'].open(page);
  await page.keyboard.type(' new');
  assert.strictEqual(await save(page), 200, 'undone: nothing of the draft is in it');
  assert.strictEqual(read(t), THEIRS.replace(/^# Title/m, '# Title new'));
  assert.deepStrictEqual((await until(() => offers(page), (o) => o.length === 1 && o[0].changedOnDisk)).map((o) => [o.id, o.changedOnDisk]), [[offer.id, true]]);
}));
// The list asked for by the first undo answers while the redo is not drawn yet, and the second
// undo comes before it is.
check('a restore undone, redone and undone while the list is late: the draft is offered again', reopened(change, async (page, t, offer, text) => {
  const held = { '/api/draft/list': [], '/api/render': [] };
  const holding = new Set();
  await page.route((u) => u.pathname in held, (r) => { const p = new URL(r.request().url()).pathname; if (holding.has(p)) held[p].push(r); else r.continue(); });
  const letGo = async (p) => { holding.delete(p); await Promise.all(held[p].splice(0).map((r) => r.continue())); };
  assert.strictEqual(await restore(page, offer.id), true);
  holding.add('/api/draft/list');
  await page.keyboard.press('Control+z');
  assert.strictEqual(await clean(page), true);
  assert.strictEqual(await until(() => held['/api/draft/list'].length, (n) => n > 0), 1, 'guard: the list is asked for');
  holding.add('/api/render');
  await page.keyboard.press('Control+y');
  await until(() => held['/api/render'].length, (n) => n > 0);
  assert.strictEqual(await textNow(page), text, 'guard: redone, and not drawn');
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/draft/list');
  await letGo('/api/draft/list');
  await (await answered).finished();
  await page.keyboard.press('Control+z');
  await wait(100); // the key is read
  await letGo('/api/render');
  assert.strictEqual(await until(() => textNow(page), (x) => x !== text) !== text, true, 'guard: undone');
  assert.deepStrictEqual((await offered(page, 1)).map((o) => o.id), [offer.id]);
}));
check('a conflict answered with 仍要覆寫 writes the restored draft', reopened(change, async (page, t, offer, text) => {
  assert.strictEqual(await restore(page, offer.id), true);
  assert.strictEqual(await save(page), 409);
  const isSave = (r) => new URL(r.url()).pathname === '/api/save';
  await page.getByText('仍要覆寫').click();
  const [res] = await Promise.all([page.waitForResponse(isSave, { timeout: 20000 }), page.getByText('再按一次確認覆寫').click()]);
  assert.strictEqual(res.status(), 200);
  assert.strictEqual(read(t), text);
}));
check('two drafts restored one over the other: each undo and redo has its own base', async (engine, browser) => {
  const t = temp();
  const srv = await boot(t);
  try {
    for (const typed of ['first draft', 'second draft']) {
      const page = await open(browser, srv.urlFor(t.file));
      await SURFACES['a paragraph'].open(page);
      await page.keyboard.type(typed);
      await draftSettled(page);
      await page.context().close();
    }
    change(t);
    const page = await open(browser, srv.urlFor(t.file));
    const [second, first] = await offered(page, 2);
    const has = (typed) => until(() => textNow(page), (x) => x.includes(typed)).then((x) => assert.ok(x.includes(typed), x));
    const ids = async () => (await offers(page)).map((o) => o.id);
    assert.strictEqual(await restore(page, first.id), true);
    assert.strictEqual(await restore(page, second.id), true);
    await has('second draft');
    assert.deepStrictEqual(await until(ids, (x) => x.length === 1), [first.id], 'the one that is not on the page is on offer');
    await page.keyboard.press('Control+z');
    await has('first draft');
    assert.deepStrictEqual(await until(ids, (x) => x[0] === second.id), [second.id]);
    const own = () => draftFiles(t).map((n) => JSON.parse(fs.readFileSync(path.join(t.drafts, n), 'utf8'))).find((d) => d.id !== first.id && d.id !== second.id);
    const kept = await until(own, (d) => d && d.text.includes('first draft'));
    assert.deepStrictEqual([kept.from, kept.baseMtimeMs], [first.id, first.baseMtimeMs], 'its own draft says what it began from');
    assert.strictEqual(await save(page), 409, 'back to the first');
    assert.strictEqual(read(t), THEIRS);
    await page.keyboard.press('Control+y');
    await has('second draft');
    assert.strictEqual(await save(page), 409, 'the second again');
    assert.strictEqual(read(t), THEIRS);
    await page.getByText('仍要覆寫').last().click();
    await page.getByText('再按一次確認覆寫').click();
    await until(() => read(t), (x) => x.includes('second draft'));
    assert.ok(read(t).includes('second draft'), 'written when told to');
    await SURFACES['a heading'].open(page);
    await page.keyboard.type(' new');
    assert.strictEqual(await save(page), 200, 'and then saved as any document is');
    const mine = read(t);
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await has('first draft');
    assert.strictEqual(await save(page), 409, 'the first was never in the file');
    assert.strictEqual(read(t), mine);
    assert.deepStrictEqual(page.errs, []);
    await page.context().close();
  } finally { srv.close(); }
});
check('a draft that says what the page says already is not a step of its own', reopened(() => {}, async (page, t, offer, text) => {
  const [name] = draftFiles(t);
  const rec = JSON.parse(fs.readFileSync(path.join(t.drafts, name), 'utf8'));
  const twin = '0123456789abcdef01234567';
  fs.writeFileSync(path.join(t.drafts, name.replace(rec.id, twin)), JSON.stringify({ ...rec, id: twin }));
  await page.reload({ waitUntil: 'load' });
  await offered(page, 2);
  assert.strictEqual(await restore(page, offer.id), true);
  assert.strictEqual(await restore(page, twin), true);
  assert.deepStrictEqual(await offers(page), []);
  await draftSettled(page);
  const own = draftFiles(t).map((n) => JSON.parse(fs.readFileSync(path.join(t.drafts, n), 'utf8'))).find((d) => d.from);
  assert.strictEqual(own && own.from, offer.id, 'the page is still the first one restored');
  await page.keyboard.press('Control+z');
  assert.strictEqual(await clean(page), true, 'one undo');
  assert.strictEqual((await offered(page, 2)).length, 2, 'both on offer again');
}));
check('edited and saved with the offer open, then restored: the save is a conflict', reopened(() => {}, async (page, t, offer, text) => {
  await SURFACES['a heading'].open(page);
  await page.keyboard.type(' new');
  assert.strictEqual(await save(page), 200);
  const mine = read(t);
  assert.ok(/^# Title new/m.test(mine));
  assert.strictEqual(await restore(page, offer.id), true);
  assert.strictEqual(await textNow(page), text);
  assert.strictEqual(await save(page), 409);
  assert.strictEqual(read(t), mine, 'what was just saved is untouched');
}));
check('Ctrl+S while a restore is still being drawn is a conflict too', reopened(change, async (page, t, offer) => {
  let let_go;
  const held = new Promise((r) => { let_go = r; });
  let asked = 0;
  await page.route('**/api/render', async (route) => { asked++; await held; await route.continue(); });
  await page.route('**/__live', (route) => route.fulfill({ status: 204, body: '' }));
  await until(() => page.evaluate(() => fetch('/__live').then((r) => r.status, () => 0)), (s) => s === 204);
  const done = restore(page, offer.id);
  await until(() => asked, (n) => n > 0);
  const isSave = (r) => new URL(r.url()).pathname === '/api/save';
  const saved = page.waitForResponse(isSave, { timeout: 20000 });
  await page.keyboard.press('Control+s');
  await Promise.race([saved, wait(1500)]);
  let_go();
  assert.strictEqual((await saved).status(), 409);
  assert.strictEqual(await done, true);
  assert.strictEqual(read(t), THEIRS);
}));
check('a draft that is not answered stays, beside the new one', reopened(() => {}, async (page, t, offer) => {
  await SURFACES['a heading'].open(page);
  await page.keyboard.type(' new');
  await draftSettled(page);
  assert.strictEqual(draftFiles(t).length, 2);
  assert.strictEqual(await save(page), 200);
  await until(() => draftFiles(t), (n) => n.length === 1);
  assert.deepStrictEqual(draftFiles(t).map((n) => n.split('.')[1]), [offer.id], 'a save removes this page\'s own only');
}));

check('a folder that cannot be written disturbs nothing', withPage(undefined, async (page, t) => {
  fs.writeFileSync(t.cfg, 'a file where the folder should be');
  await SURFACES['a paragraph'].open(page);
  await page.keyboard.type('still typing');
  const s = await until(() => status(page), (v) => v.failures > 0);
  assert.ok(s.failures > 0 && s.lastError, JSON.stringify(s));
  assert.strictEqual(await page.evaluate(() => !!document.querySelector('.ed-conflict')), false, 'no notice');
  await page.keyboard.type(' on');
  assert.strictEqual(await page.evaluate(() => document.activeElement.textContent.includes('still typing on')), true, 'the caret stayed');
  assert.strictEqual(await save(page), 200);
  assert.ok(read(t).includes('still typing on'));
}));

// ── the draft is the save, for lists and quotes nobody thought of ──
// Random edits (test/tools/list-random.js: fixed seeds), and at every stop the text a draft would
// hold is read just before Ctrl+S: it is what the save then writes, or, where the save is refused
// with a notice, the file and nothing made up.
const counting = new WeakMap();
function watch(page) {
  const n = { out: 0, total: 0 };
  counting.set(page, n);
  const counted = (r) => /^\/api\/(?!alive|ping|update|draft)/.test(new URL(r.url()).pathname);
  page.on('request', (r) => { if (counted(r)) { n.out++; n.total++; } });
  for (const end of ['requestfinished', 'requestfailed']) page.on(end, (r) => { if (counted(r)) n.out--; });
}
// Nothing asked of the server is still out, and nothing more was asked for two reads.
async function quiet(page) {
  const n = counting.get(page);
  const t0 = Date.now();
  for (let calm = 0, last = -1; calm < 2;) {
    assert.ok(Date.now() - t0 < 15000, 'the page came to rest');
    await page.evaluate(() => new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 15)));
    calm = n.out === 0 && n.total === last ? calm + 1 : 0;
    last = n.total;
  }
}
const paste = (page, text) => page.evaluate((t) => {
  const data = new DataTransfer();
  data.setData('text/plain', t);
  document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
}, text);
const met = { saved: 0, 'nothing to save': 0, refused: 0, different: 0 };
async function sameAsSaved(page, t, what) {
  await quiet(page);
  const was = read(t);
  const draft = await textNow(page);
  await page.keyboard.press('Control+s');
  await quiet(page);
  const now = read(t);
  const said = await card(page);
  met[draft === now ? (now === was ? 'nothing to save' : 'saved') : said && now === was ? 'refused' : 'different']++;
  if (said && now === was && draft !== now) return;
  if (draft !== now) throw new Error(what + ': the draft is not what was saved\n--- draft\n' + draft + '\n--- saved\n' + now + '\n--- before\n' + was);
}
const random = (n, md, fn) => withPage(md, async (page, t) => { watch(page); await quiet(page); await fn(page, t); });
const LIST_SEEDS = Number(process.env.MD2DOC_DRAFT_SEEDS || 16);
const FIRST = Number(process.env.MD2DOC_DRAFT_FIRST || 101);
for (let seed = FIRST; seed < FIRST + LIST_SEEDS; seed++) {
  check('the draft is the save: random list edits, seed ' + seed, random(seed, listRandom.makeDoc(seed), async (page, t) => {
    const then = (fn) => async (...a) => { await fn(...a); await quiet(page); };
    const hand = listRandom.handOf(page, { quiet: () => quiet(page), key: then((k) => page.keyboard.press(k)), type: then((x) => page.keyboard.type(x)),
      paste: then((x) => paste(page, x)), notice: () => card(page).then((c) => c && c[1]) });
    hand.save = async () => { await sameAsSaved(page, t, 'seed ' + seed); return read(t); };
    await listRandom.run(hand, seed, 5);
  }));
}
// What the engine puts around typed words, and has not been taken off yet (while a composition is
// open nothing is): put there without an input event, which is when the page would take it off.
const BOLD = '<span style="font-weight: normal;">zq7</span>';
const LOOK = '<font color="#0550ae"><span style="font-size: 13px;">zq7</span></font>';
const LEFT = '# Head *it* end\n\nPara `c` end.\n\n- item `c` end\n  - child\n\n  [d]: http://x.y/d\n\n> Quote end\n>\n> [r]: http://x.y/r\n\n| Head |\n|---|\n| cell |\n\nLast.\n';
for (const [what, sel, text, html, want] of [
  ['an un-bold in a heading', 'h1', 'Head', BOLD, '# Head *it* end**zq7**'],
  ['an un-bold in a header cell', 'th', 'Head', BOLD, '| Head**zq7** |'],
  ['an un-bold in a cell', 'td', 'cell', BOLD, '| cellzq7 |'],
  ['a code look in a paragraph', '.content > .ed-block > p, .content > .ed-block p', 'Para', LOOK, 'Para `c` end.zq7'],
  ['a code look in an item', '.ed-li-text', 'item', LOOK, '- item `c` endzq7'],
  ['words with no paragraph in a quote', '.ed-quote-body', 'Quote', null, '> zq7\n>\n> [r]: http://x.y/r'],
]) {
  check('the draft is the save: ' + what, random(0, LEFT, async (page, t) => {
    await page.locator(sel).filter({ hasText: text }).first().click();
    await quiet(page);
    await page.evaluate((h) => {
      const el = document.activeElement;
      if (h === null) el.textContent = 'zq7'; else (el.querySelector(':scope > p') || el).insertAdjacentHTML('beforeend', h);
      window.__was = [el, el.innerHTML];
    }, html);
    const draft = await textNow(page);
    assert.strictEqual(await page.evaluate(() => window.__was[0].innerHTML === window.__was[1]), true, 'reading it changed nothing on the page');
    assert.ok(draft.includes(want), draft);
    await sameAsSaved(page, t, what);
    assert.strictEqual(read(t), draft);
  }));
}
// The same in a paragraph not written yet, below an item (its text is judged, not how the engine drew it).
for (const [what, before, after] of [
  ['the last item', '- one\n- two\n\n  Under.\n', '\nEnd.\n'],
  ['an item with one below it', '- one\n\n  Under.\n', '\n- two\n\nEnd.\n'],
  ['a nested item', '1. one\n   - kid\n\n     Under.\n', '2. two\n\nEnd.\n'],
]) {
  for (const [how, html] of [['a code look', LOOK], ['an un-bold', BOLD]]) {
    check('the draft is the save: ' + how + ' in a new paragraph under ' + what, random(0, before + after, async (page, t) => {
      await clickEnd('.content p', 'Under.')(page);
      await page.keyboard.press('Enter');
      await page.waitForSelector('[data-ed-transient][data-list-para]');
      await quiet(page);
      await page.evaluate((h) => { document.activeElement.innerHTML = h; }, html);
      const draft = await textNow(page);
      assert.ok(/zq7/.test(draft), draft);
      await sameAsSaved(page, t, what);
      assert.strictEqual(read(t), draft);
    }));
  }
}
// Blocks left while the server draws nothing: all of them are in the draft (page/held-writes.js).
check('the draft is the save: blocks whose write could not be drawn', random(0, 'Alpha\n\n- one\n- two\n\n| h |\n|---|\n| cell |\n\nEnd\n', async (page, t) => {
  await page.route('**/api/render', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' }));
  for (const text of ['two', 'Alpha', 'cell', 'one', 'End']) {
    await page.locator('.ed-wys-armed, .ed-wys-cell').filter({ hasText: text }).last().click();
    await quiet(page);
    await page.keyboard.press('End');
    await page.keyboard.type('7');
  }
  const want = 'Alpha7\n\n- one7\n- two7\n\n| h |\n|---|\n| cell7 |\n\nEnd7\n';
  assert.strictEqual(await textNow(page), want);
  await page.unroute('**/api/render');
  await sameAsSaved(page, t, 'held');
  assert.strictEqual(read(t), want);
}));
// Blocks held on both sides of the one typed in, with fewer lines than before.
const TALL = '# Head\n\n' + 'Filler.\n\n'.repeat(6);
for (const order of [['Alpha', 'End', 'cell'], ['End', 'Alpha', 'two', 'cell'], ['one', 'End', 'Alpha', 'two']]) {
  check('the draft is the save: ' + order.join(', ') + ' held, Alpha emptied', random(0, TALL + 'Alpha\n\n- one\n- two\n\n| h |\n|---|\n| cell |\n\nEnd\n', async (page, t) => {
    await page.route('**/api/render', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' }));
    let want = TALL + '\n- one\n- two\n\n| h |\n|---|\n| cell |\n\nEnd\n';
    for (const text of order) {
      await page.locator('.ed-wys-armed, .ed-wys-cell').filter({ hasText: text }).last().click();
      await quiet(page);
      if (text === 'Alpha') { await page.keyboard.press('Control+a'); await page.keyboard.press('Backspace'); continue; }
      await page.keyboard.press('End');
      await page.keyboard.type('7');
      want = want.replace(text, text + '7');
    }
    const draft = await textNow(page);
    await page.unroute('**/api/render');
    await sameAsSaved(page, t, 'held');
    assert.strictEqual(read(t), draft);
    assert.strictEqual(draft, want);
  }));
}
// A real composition: what is being composed is typed text to a draft, wherever it is typed.
for (const [what, sel, text, want] of [
  ['a paragraph', '.content p', 'Para _it_ en', 'Para _it_ en你好x'], ['an item', '.ed-li-text', 'item', '- item你好x'],
  ['a heading', 'h1', 'Head', '# Head你好x'], ['a quote', '.ed-quote-body', 'Quote', '> Quote你好x'], ['a cell', 'td', 'cell', '| cell你好x |'],
]) {
  check('the draft is the save: an input method composing in ' + what, async (engine, browser) => {
    if (engine !== 'chromium') return;
    await random(0, '# Head\n\nPara _it_ en\n\n- item\n\n> Quote\n\n| h |\n|---|\n| cell |\n\nEnd\n', async (page, t) => {
      await page.locator(sel).filter({ hasText: text.split(' ')[0] }).first().click();
      await quiet(page);
      await page.keyboard.press('End');
      const cdp = await page.context().newCDPSession(page);
      for (const part of ['ㄋ', 'ㄋㄧ', '你']) await cdp.send('Input.imeSetComposition', { text: part, selectionStart: part.length, selectionEnd: part.length });
      const composing = await textNow(page);
      assert.strictEqual(composing, read(t).replace(text, text + '你'), 'while it is open');
      assert.strictEqual(await page.evaluate(() => document.activeElement.textContent.includes('你')), true, 'reading it did not end it');
      await cdp.send('Input.insertText', { text: '你好' });
      await page.keyboard.type('x');
      await draftSettled(page);
      const [file] = draftFiles(t);
      const draft = await textNow(page);
      assert.ok(file && draft.includes(want), draft);
      await sameAsSaved(page, t, what);
      assert.strictEqual(read(t), draft);
    })(engine, browser);
  });
}
// Lines of a list that no item owns, and an emptied paragraph between two lists.
for (const [what, md, text, keys] of [
  ['an item of a list with a definition no item owns', '- a\n  - b\n\n  [d]: http://x.y/d\n\n- c\n\nSee [d].\n', 'c', ['End', 'x']],
  ['an item with a definition below its text', '- a\n\n  [^n]: note\n- c\n\nSee[^n].\n', 'a', ['End', 'x']],
  ['a to-do with a child and a closing tag', '<details>\n<summary>S</summary>\n\n- [ ] todo\n  - child\n\n  </details>\n\nEnd.\n', 'child', ['End', 'x']],
  ['the parent to-do of one', '<details>\n<summary>S</summary>\n\n- [ ] todo\n  - child\n\n  </details>\n\nEnd.\n', 'todo', ['End', 'x']],
  ['an emptied paragraph between two lists', '- a\n- b\n\nMid\n\n- c\n- d\n', 'Mid', ['End', 'Backspace', 'Backspace', 'Backspace']],
  ['an emptied paragraph between a list and a paragraph with a comment', '- a\n\nMid <!-- k -->\n\nEnd.\n', 'Mid', ['Home', 'Delete', 'Delete', 'Delete']],
]) {
  check('the draft is the save: ' + what, random(0, md, async (page, t) => {
    await page.locator('.ed-li-text, .content p').filter({ hasText: new RegExp('^\\s*' + text) }).first().click();
    await quiet(page);
    for (const k of keys) { if (k.length === 1) await page.keyboard.type(k); else await page.keyboard.press(k); await quiet(page); }
    await sameAsSaved(page, t, what);
    assert.notStrictEqual(read(t), md, 'something was written');
  }));
}
// The same for the other blocks that are typed in, from a page that holds each of them.
const MIXED = [
  '# Head **bold** and `co de` end', '',
  'Para one with `code` and **bold**.', '',
  '> Quote one', '>', '> more [ref] text', '>', '> [ref]: http://x.y/ref', '',
  '> [!NOTE]', '> Call `out` text', '>', '> [^q]: note in a quote', '',
  '> - in a quote', '> - [ ] box', '',
  '- alpha', '  - beta', '', '  [adef]: http://x.y/adef', '',
  'Between.', '',
  '- gamma', '- `co de` delta', '', '  [^ln]: note in an item', '',
  '<details>', '<summary>S</summary>', '', '- [ ] todo', '  - child', '', '  </details>', '',
  '| Head `c` | **B** two |', '|---|---|', '| cell `x` | y |', '',
  '1. one', '2. two', '',
  'Refers[^q] [^ln] [adef].', '',
].join('\n');
const MOVES = ['type', 'bold and type', 'over code', 'over all', 'empty', 'empty and type', 'enter', 'enter twice', 'backspace', 'break', 'space'];
async function mixedEdits(page, t, seed) {
  const r = listRandom.random(seed);
  const log = [];
  for (let i = 0; i < 6; i++) {
    const n = await page.evaluate(() => (window.__surfaces = [...document.querySelectorAll('.content .ed-wys-armed, .content .ed-wys-cell')]).length);
    const at = r.int(n);
    const move = r.pick(MOVES);
    const word = 'New' + seed + 'x' + i;
    await page.evaluate(() => { const m = document.querySelector('.ed-conflict .ed-msg-x'); if (m) m.click(); });
    const where = await page.evaluate(([k, how]) => {
      const el = window.__surfaces[k];
      el.focus();
      const sel = getSelection();
      sel.selectAllChildren(el);
      const code = how === 'over code' && el.querySelector('code');
      if (code) { const all = sel.getRangeAt(0); sel.setBaseAndExtent(code.firstChild, 0, all.endContainer, all.endOffset); }
      else if (how === 'backspace') sel.collapseToStart();
      else if (!/^over all|^empty/.test(how)) sel.collapseToEnd();
      return (el.closest('.ed-block') || el).getAttribute('data-block-type') + ' ' + JSON.stringify(el.textContent.slice(0, 20));
    }, [at, move]);
    log.push(move + ' in ' + where);
    await quiet(page);
    const key = async (k) => { await page.keyboard.press(k); await quiet(page); };
    if (move === 'bold and type') await key('Control+b');
    if (/^empty|^backspace/.test(move)) await key('Backspace');
    if (/^enter/.test(move)) await key('Enter');
    if (move === 'enter twice') await key('Enter');
    if (move === 'break') await key('Shift+Enter');
    if (move === 'space') await page.keyboard.type('  '); else if (move !== 'empty') await page.keyboard.type(word + ' z');
    await sameAsSaved(page, t, 'seed ' + seed + ': ' + log.join(', then '));
  }
}
for (let seed = FIRST; seed < FIRST + LIST_SEEDS; seed++) {
  check('the draft is the save: random edits of the other blocks, seed ' + seed, random(seed, MIXED, (page, t) => mixedEdits(page, t, seed)));
}

// ── the bar that offers it (lib/editor/page/draft-bar.js) ──
const bar = (page) => page.evaluate(() => {
  const el = document.querySelector('.ed-draft');
  if (!el || !el.firstChild) return null;
  const note = el.querySelector('.ed-draft-note');
  const pick = el.querySelector('select');
  return { text: el.querySelector('.ed-update-text > span').textContent, note: note.hidden ? null : note.textContent,
    warn: el.querySelector('.ed-update-bar').classList.contains('warn'),
    buttons: [...el.querySelectorAll('button')].map((b) => b.textContent || b.getAttribute('aria-label')),
    times: pick && [...pick.options].map((o) => o.textContent) };
});
const barThere = (page) => until(() => bar(page), Boolean);
const barGone = async (page) => assert.strictEqual(await until(() => bar(page), (b) => b === null), null);
const card = (page) => page.evaluate(() => { const c = document.querySelector('.ed-conflict'); return c && [c.getAttribute('data-level'), c.querySelector('.ed-msg-text').textContent]; });
const timeOf = (ms) => { const d = new Date(ms); const two = (n) => String(n).padStart(2, '0');
  return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + two(d.getHours()) + ':' + two(d.getMinutes()); };
const FOUND = (ms) => '找到上次沒有儲存的內容，最後修改時間是 ' + timeOf(ms) + '。';
const CHANGED = '這個檔案在那之後已在別處被修改。還原不會直接覆寫檔案，儲存時會再請你選擇。';
const FAILED = ['error', '無法還原這份內容，草稿仍保留。請稍後再試。'];
const LATER = '稍後再決定，草稿會保留';
// A draft another process left, found while this page is open.
async function offerNow(page, t) {
  const store = createDraftStore({ configDir: t.cfg });
  await store.write(t.file, { id: '0123456789abcdef01234567', text: DOC + '\nLate.\n', baseMtimeMs: fs.statSync(t.file).mtimeMs, baseHash: null });
  await page.evaluate(() => window.__md2docDrafts.look());
  await barThere(page);
}
const MEANT = 600; // a second press sooner than half a second is not one that was meant
const press = (page, name) => page.locator('.ed-draft').getByRole('button', { name, exact: true }).click();

check('the bar, by hand: typed, not saved, the browser killed, opened again, 還原, Ctrl+Z, 還原 again, saved', async (engine) => {
  const t = temp();
  const cli = startCli(t);
  const host = await playwright[engine].launchServer();
  let expected;
  try {
    const page = await open(await playwright[engine].connect(host.wsEndpoint()), await cli.url);
    await SURFACES['a paragraph'].open(page);
    await page.keyboard.type(TYPED);
    await draftSettled(page);
    expected = await textNow(page);
    assert.strictEqual(await bar(page), null, 'its own draft is not offered to it');
  } finally { await Promise.all([host.kill(), killed(cli.child)]); }
  const again = startCli(t);
  const browser = await playwright[engine].launch();
  try {
    const page = await open(browser, await again.url);
    const b = await barThere(page);
    const [offer] = await offers(page);
    assert.deepStrictEqual(b, { text: FOUND(offer.savedAt), note: null, warn: false, buttons: ['還原', '捨棄', LATER], times: null });
    assert.strictEqual(await textNow(page), DOC, 'the page shows the file');
    const saveStatus = () => page.evaluate(() => document.querySelector('.ed-toolbar').textContent.includes('有未儲存的變更'));
    assert.strictEqual(await saveStatus(), false);
    await press(page, '還原');
    await barGone(page);
    assert.deepStrictEqual(await until(() => card(page), Boolean), ['notice', '已還原 ' + timeOf(offer.savedAt) + ' 的內容，尚未儲存。按 Ctrl+Z 可以回到檔案目前的內容。']);
    assert.strictEqual(await textNow(page), expected);
    assert.strictEqual(await saveStatus(), true, 'the toolbar says so');
    assert.strictEqual(read(t), DOC);
    await page.keyboard.press('Control+z');
    assert.strictEqual(await until(() => textNow(page), (x) => x === DOC), DOC);
    assert.strictEqual((await barThere(page)).text, FOUND(offer.savedAt), 'undone: offered again');
    await press(page, '還原');
    await barGone(page);
    assert.strictEqual(await save(page), 200);
    assert.strictEqual(read(t), expected);
    assert.deepStrictEqual(await until(() => draftFiles(t), (n) => n.length === 0), []);
    assert.deepStrictEqual(page.errs, []);
  } finally {
    await browser.close();
    await killed(again.child);
  }
});
check('the bar: 捨棄 asks once more, and leaves the file', reopened(() => {}, async (page, t) => {
  await barThere(page);
  await press(page, '捨棄');
  assert.deepStrictEqual((await bar(page)).buttons, ['還原', '再按一次確認捨棄', LATER]);
  assert.strictEqual(draftFiles(t).length, 1, 'not yet');
  await wait(MEANT);
  await press(page, '再按一次確認捨棄');
  await barGone(page);
  assert.deepStrictEqual(draftFiles(t), []);
  assert.strictEqual(read(t), DOC);
}));
check('the bar: a double click, a held Enter or a quick second press discards nothing', reopened(() => {}, async (page, t, offer) => {
  await barThere(page);
  const drop = page.locator('.ed-draft-drop');
  const armed = async () => (await bar(page)).buttons[1] === '再按一次確認捨棄';
  const kept = async (what) => { await wait(200); assert.deepStrictEqual([draftFiles(t).some((n) => n.includes(offer.id)), await armed()], [true, true], what); };
  await drop.dblclick();
  await kept('a double click');
  await wait(MEANT);
  await drop.evaluate((b) => b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 })));
  await kept('a slow double click');
  await page.locator('.content p').filter({ hasText: 'First paragraph' }).click();
  assert.strictEqual(await armed(), false, 'a press elsewhere');
  await drop.click();
  await page.keyboard.type('x');
  assert.strictEqual(await armed(), false, 'typing on');
  await drop.focus();
  for (let i = 0; i < 24; i++) { await page.keyboard.down('Enter'); await wait(30); }
  await page.keyboard.up('Enter');
  await kept('Enter held down');
  await page.keyboard.press('Tab');
  assert.strictEqual(await armed(), false, 'the focus left');
  await drop.focus();
  await page.keyboard.press('Enter');
  await wait(MEANT);
  await page.keyboard.press('Enter');
  await barGone(page);
  assert.strictEqual(draftFiles(t).some((n) => n.includes(offer.id)), false);
}));
// Holds the answers of one server to one route: the work is done, the page is not told. In the
// server, not with page.route: while that holds a request, WebKit does not send what a page that
// is going away asks for. The checks run side by side, so only that server's answers are touched
// (by its port), and `end` is node's own again once nobody holds any. Returns: let them go.
const holds = new Map(); // port -> { route, waiting }
const nodesEnd = http.ServerResponse.prototype.end;
function holdAnswers(url, route) {
  const port = Number(new URL(url).port);
  const mine = { route, waiting: [] };
  holds.set(port, mine);
  http.ServerResponse.prototype.end = function end(...args) {
    const hold = this.req && holds.get(this.req.socket.localPort);
    if (!hold || this.req.url.split('?')[0] !== hold.route) return nodesEnd.apply(this, args);
    hold.waiting.push(() => nodesEnd.apply(this, args));
    return this;
  };
  return () => {
    holds.delete(port);
    if (!holds.size) http.ServerResponse.prototype.end = nodesEnd;
    mine.waiting.forEach((answer) => answer());
  };
}
// The first write has reached the disk and its answer has not come back: the page must know that
// there may be a draft to take away.
for (const [what, act] of [
  ['deleted again', async (page) => { for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace'); }],
  ['saved', async (page) => { assert.strictEqual(await save(page), 200); }]]) {
  check('text ' + what + ' while the first draft is still being written, then the tab closed: no draft is left', async (engine, browser) => {
    const t = temp();
    const srv = await boot(t);
    let letGo = () => {};
    try {
      const page = await open(browser, srv.urlFor(t.file));
      letGo = holdAnswers(srv.urlFor(t.file), '/api/draft/write');
      await SURFACES['a paragraph'].open(page);
      await page.keyboard.type('mine');
      assert.strictEqual((await until(() => draftFiles(t), (n) => n.length === 1)).length, 1, 'written');
      assert.strictEqual((await status(page)).pending, true, 'not answered');
      await act(page);
      await page.goto('about:blank');
      assert.deepStrictEqual(await until(() => draftFiles(t), (n) => n.length === 0, 3000), []);
      await page.context().close();
    } finally { letGo(); srv.close(); }
  });
}
check('the bar: 捨棄 with the server not answering says that, not that an edit failed', reopened(() => {}, async (page, t) => {
  await barThere(page);
  await page.route('**/api/draft/discard', (route) => route.abort());
  await press(page, '捨棄');
  await wait(MEANT);
  await press(page, '再按一次確認捨棄');
  assert.deepStrictEqual(await until(() => card(page), Boolean), ['error', '編輯伺服器已停止，變更尚未儲存。']);
  assert.strictEqual(draftFiles(t).length, 1);
  assert.strictEqual(await page.locator('.ed-draft-go').isEnabled(), true);
}));
check('the bar: 捨棄 that the server refuses says why, and keeps the draft and the bar', reopened(() => {}, async (page, t) => {
  await barThere(page);
  const refuse = async (json, want) => {
    await page.unroute('**/api/draft/discard');
    await page.route('**/api/draft/discard', (route) => route.fulfill({ status: 507, json }));
    await wait(MEANT);
    await press(page, '再按一次確認捨棄');   // still asked after a refusal: one press tries again
    assert.deepStrictEqual(await until(async () => { const c = await card(page); return c && c[1] === want ? c : null; }, Boolean).catch(() => card(page)), ['error', want]);
    assert.strictEqual(draftFiles(t).length, 1);
    assert.strictEqual(await page.locator('.ed-draft-go').isEnabled(), true);
  };
  await press(page, '捨棄');
  await refuse({ error: 'draft-failed', code: 'EACCES', reason: '沒有權限刪除 ~/.md2doc/drafts 裡的檔案' }, '無法捨棄：沒有權限刪除 ~/.md2doc/drafts 裡的檔案。');
  await refuse({ error: 'unknown file' }, '無法捨棄：編輯伺服器回報錯誤（unknown file）。');
}));
check('the bar leaves the focus in the document, and the page where it was', reopened(() => {}, async (page) => {
  const at = () => page.evaluate(() => {
    const a = document.activeElement;
    return { where: a === document.body ? 'body' : a.closest('.content') ? 'document' : a.className, text: a.textContent.slice(0, 5), y: window.scrollY, last: Math.round([...document.querySelectorAll('.content p')].pop().getBoundingClientRect().top) };
  });
  await barThere(page);
  await page.setViewportSize({ width: 1280, height: 420 });
  const paragraph = page.locator('.content p').filter({ hasText: 'First paragraph' });
  await paragraph.click();
  await page.keyboard.press('End');
  await page.locator('.ed-draft-go').focus();
  await page.evaluate(() => window.scrollTo(0, 300));
  const { last } = await until(at, (a) => a.y > 200);
  // ✕: back in the paragraph, at the caret.
  await page.locator('.ed-draft .ed-update-close').focus();
  await page.keyboard.press('Enter');
  await barGone(page);
  const back = await at();
  assert.deepStrictEqual([back.where, back.text], ['document', 'First'], JSON.stringify(back));
  assert.ok(Math.abs(back.last - last) <= 1, 'the text did not move: ' + JSON.stringify([back, last]));
  assert.strictEqual(await page.evaluate(() => { const s = getSelection(); return s.anchorNode.textContent.slice(0, s.anchorOffset).slice(-5); }), 'text.', 'the caret');
  for (const [name, how] of [['還原', async () => { await page.locator('.ed-draft-go').focus(); await page.keyboard.press('Enter'); }],
    ['捨棄', async () => { await page.locator('.ed-draft-drop').focus(); await page.keyboard.press('Enter'); await wait(MEANT); await page.keyboard.press('Enter'); }]]) {
    await page.reload({ waitUntil: 'load' });
    await barThere(page);
    await how();
    await barGone(page);
    const now = await until(at, (a) => a.where !== 'body', 2000);
    assert.strictEqual(now.where, 'document', name + ': ' + JSON.stringify(now));
    if (name === '還原') {
      await page.keyboard.press('Control+z');
      await barThere(page);
    }
  }
}));
check('the bar is a status region that is there, empty, before it says anything', async (engine, browser) => {
  const t = temp();
  const srv = await boot(t);
  try {
    const page = await open(browser, srv.urlFor(t.file));
    const region = () => page.evaluate(() => {
      const el = document.querySelector('.ed-draft');
      const kept = window.__region === el;
      window.__region = el;
      return el && { role: el.getAttribute('role'), kept, empty: !el.firstChild, height: el.offsetHeight };
    });
    assert.deepStrictEqual(await region(), { role: 'status', kept: false, empty: true, height: 0 });
    await offerNow(page, t);
    assert.deepStrictEqual(await region().then((r) => [r.kept, r.empty]), [true, false]);
    await page.context().close();
  } finally { srv.close(); }
});
check('the bar that comes late, and goes, leaves the text that is read where it is', async (engine, browser) => {
  const t = temp();
  const srv = await boot(t);
  try {
    const page = await open(browser, srv.urlFor(t.file), { width: 1280, height: 420 });
    await page.evaluate(() => window.scrollTo(0, 300));
    await until(() => page.evaluate(() => window.scrollY), (y) => y > 200);
    const top = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() =>
      r(Math.round([...document.querySelectorAll('.content p')].pop().getBoundingClientRect().top)))))));
    const before = await top();
    await offerNow(page, t);
    assert.ok(Math.abs(await top() - before) <= 1, 'came: ' + JSON.stringify([before, await top()]));
    await press(page, LATER);
    await barGone(page);
    assert.ok(Math.abs(await top() - before) <= 1, 'went: ' + JSON.stringify([before, await top()]));
    assert.deepStrictEqual(page.errs, []);
    await page.context().close();
  } finally { srv.close(); }
});
check('the bar: ✕ puts it away and keeps the draft for the next opening', reopened(() => {}, async (page, t) => {
  await barThere(page);
  assert.strictEqual(await page.locator('.ed-draft .ed-update-close').getAttribute('title'), LATER);
  await press(page, LATER);
  await barGone(page);
  assert.strictEqual(draftFiles(t).length, 1);
  await page.reload({ waitUntil: 'load' });
  assert.ok(await barThere(page));
}));
check('the bar over a changed file warns, and the save asks', reopened(change, async (page, t, offer) => {
  const b = await barThere(page);
  assert.deepStrictEqual([b.text, b.note, b.warn], [FOUND(offer.savedAt), CHANGED, true]);
  await press(page, '還原');
  await barGone(page);
  assert.strictEqual(await save(page), 409);
  assert.strictEqual(read(t), THEIRS);
}));
check('the bar says when it could not restore, and stays; a draft gone meanwhile only leaves', reopened(() => {}, async (page, t, offer) => {
  await barThere(page);
  await page.route('**/api/draft/read', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
  await press(page, '還原');
  assert.deepStrictEqual(await until(() => card(page), Boolean), FAILED);
  assert.strictEqual(await page.locator('.ed-draft-go').isEnabled(), true, 'it can be pressed again');
  assert.strictEqual(draftFiles(t).length, 1);
  await page.unroute('**/api/draft/read');
  await page.locator('.ed-conflict .ed-msg-x').click();
  for (const n of draftFiles(t)) fs.unlinkSync(path.join(t.drafts, n));
  await press(page, '還原');
  await barGone(page);
  assert.strictEqual(await card(page), null, 'nothing is said to be kept: ' + offer.id);
}));
check('the bar with two drafts: the one chosen is restored, the other stays on offer', reopened(() => {}, async (page, t, offer) => {
  const [name] = draftFiles(t);
  const rec = JSON.parse(fs.readFileSync(path.join(t.drafts, name), 'utf8'));
  const old = { ...rec, id: '0123456789abcdef01234567', savedAt: rec.savedAt - 3600e3, text: DOC + '\nOlder.\n', baseHash: 'f'.repeat(64) };
  fs.writeFileSync(path.join(t.drafts, name.replace(rec.id, old.id)), JSON.stringify(old));
  await page.reload({ waitUntil: 'load' });
  const b = await barThere(page);
  assert.deepStrictEqual(b, { text: '找到 2 份沒有儲存的內容。請選擇要還原的時間。', note: null, warn: false,
    buttons: ['還原', '捨棄', LATER], times: [timeOf(offer.savedAt), timeOf(old.savedAt)] });
  const pick = page.getByLabel('草稿時間');
  await press(page, '捨棄');
  await pick.selectOption(old.id);
  const c = await bar(page);
  assert.deepStrictEqual([c.note, c.warn, c.buttons[1]], [CHANGED, true, '捨棄'], 'what is said is about the one chosen, and it is asked anew');
  await press(page, '還原');
  assert.strictEqual(await until(() => textNow(page), (x) => x === old.text), old.text);
  assert.strictEqual((await until(() => bar(page), (x) => x && x.times === null)).text, FOUND(offer.savedAt));
  await page.keyboard.press('Control+z');
  assert.deepStrictEqual((await until(() => bar(page), (x) => x && x.times)).times, b.times, 'the newest first again');
}));
// Whether this engine scrolls a reloaded page back at all: asked of a plain, static, tall page, so
// that an edit page that fails to is told from an engine that does not. Chromium does.
async function scrollsBack(context) {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!DOCTYPE html><title>tall</title><div style="height:3000px">tall</div>');
  });
  await new Promise((done) => srv.listen(0, '127.0.0.1', done));
  const page = await context.newPage();
  try {
    await page.setViewportSize({ width: 1280, height: 420 });
    await page.goto('http://127.0.0.1:' + srv.address().port + '/');
    await page.evaluate(() => window.scrollTo(0, 500));
    await until(() => page.evaluate(() => window.scrollY), (y) => y === 500);
    await page.reload({ waitUntil: 'load' });
    return await until(() => page.evaluate(() => window.scrollY), (y) => y === 500) === 500;
  } finally {
    await page.close();
    srv.closeAllConnections();
    srv.close();
  }
}
check('the bar is seen on a page opened again where it was scrolled to', reopened(() => {}, async (page) => {
  const engine = page.context().browser().browserType().name();
  const back = await scrollsBack(page.context());
  if (engine === 'chromium') assert.ok(back, 'Chromium scrolls a reloaded page back');
  await page.bringToFront();
  await barThere(page);
  await page.setViewportSize({ width: 1280, height: 420 });
  await page.evaluate(() => window.scrollTo(0, 500));
  await until(() => page.evaluate(() => window.scrollY), (y) => y > 300);
  await page.addInitScript(() => {
    window.__tall = {};
    for (const [on, name] of [[document, 'DOMContentLoaded'], [window, 'load']]) {
      on.addEventListener(name, () => { window.__tall[name] = [window.scrollY, document.documentElement.scrollHeight]; });
    }
  });
  await page.reload({ waitUntil: 'load' });
  await barThere(page);
  const look = (scrolled) => until(() => page.evaluate(() => {
    const top = (s) => Math.round(document.querySelector(s).getBoundingClientRect().top);
    const bottom = (s) => Math.round(document.querySelector(s).getBoundingClientRect().bottom);
    return { y: window.scrollY, bar: top('.ed-draft'), below: bottom('.ed-draft'), tb: bottom('.ed-toolbar'), side: top('.reader-sidebar'), tall: window.__tall };
  }), scrolled);
  const there = (a) => a.y > 300 && a.bar === a.tb && a.side >= a.below;
  let at = await look(back ? there : () => true);
  if (!back) {
    console.log('     [' + engine + '] does not scroll a reloaded plain page back: scrolled by the check instead');
    await page.evaluate(() => window.scrollTo(0, 500));
    at = await look(there);
  }
  assert.ok(at.y > 300, (back ? 'a plain page is scrolled back here, this one is not: ' : 'scrolled: ') + JSON.stringify(at));
  assert.strictEqual(at.bar, at.tb, 'under the toolbar');
  assert.ok(at.side >= at.below, 'the outline is not under it: ' + JSON.stringify(at));
}));
check('the bar with drafts of the same minute: those times have their seconds, the others do not', reopened(() => {}, async (page, t, offer) => {
  const [name] = draftFiles(t);
  const rec = JSON.parse(fs.readFileSync(path.join(t.drafts, name), 'utf8'));
  const minute = Math.floor(rec.savedAt / 60e3) * 60e3 - 3600e3;
  ['05', '42'].forEach((s, i) => {
    const id = '0123456789abcdef0123456' + i;
    fs.writeFileSync(path.join(t.drafts, name.replace(rec.id, id)), JSON.stringify({ ...rec, id, savedAt: minute + Number(s) * 1000, text: DOC + '\n' + s + '\n' }));
  });
  await page.reload({ waitUntil: 'load' });
  assert.deepStrictEqual((await barThere(page)).times, [timeOf(offer.savedAt), timeOf(minute) + ':42', timeOf(minute) + ':05']);
}));
check('the bar\'s buttons: at the right on one line, at the left when they go below the text', reopened(() => {}, async (page) => {
  await barThere(page);
  const at = (width) => page.setViewportSize({ width, height: 800 }).then(() => page.evaluate(() => {
    const box = (s) => document.querySelector(s).getBoundingClientRect();
    const [row, text, go, x] = ['.ed-draft .ed-update-bar', '.ed-draft .ed-update-text', '.ed-draft-go', '.ed-draft .ed-update-close'].map(box);
    return { below: go.top >= text.bottom, left: Math.round(go.left - row.left), right: Math.round(row.right - x.right) };
  }));
  const wide = await at(1280);
  assert.deepStrictEqual([wide.below, wide.right], [false, 14], JSON.stringify(wide));
  const narrow = await at(390);
  assert.deepStrictEqual([narrow.below, narrow.left], [true, 14], JSON.stringify(narrow));
}));
check('the bar from the keyboard: Tab, Enter, and Ctrl+Z after it', reopened(() => {}, async (page, t, offer, text) => {
  await barThere(page);
  await page.locator('.ed-draft-go').focus();
  await page.keyboard.press('Enter');
  await barGone(page);
  assert.strictEqual(await textNow(page), text);
  await page.keyboard.press('Control+z');
  assert.strictEqual(await until(() => textNow(page), (x) => x === DOC), DOC);
}));
// Each of the two is wholly on the screen and is what a press there reaches.
const UPDATE = { current: '3.31.0' };
for (const [what, width, pinned] of [['', 1280, false], [' at 390px', 390, false], [' at 390px, the pinned note after an update', 390, true]]) {
  check('the bar and 「有新版本」 together' + what, async (engine, browser) => {
    const t = temp();
    fs.mkdirSync(t.cfg, { recursive: true });
    fs.writeFileSync(path.join(t.cfg, 'settings.json'), JSON.stringify({ update: { latest: '3.32.0', lastCheck: Date.now() } }));
    const srv = await boot(t, { updateCheck: UPDATE });
    try {
      const first = await open(browser, srv.urlFor(t.file));
      await SURFACES['a paragraph'].open(first);
      await first.keyboard.type('mine');
      await draftSettled(first);
      await first.context().close();
      const page = await open(browser, srv.urlFor(t.file), { width, height: 500 });
      await barThere(page);
      await page.waitForSelector('.ed-update:not(.ed-draft)');
      if (pinned) await page.evaluate(() => document.querySelector('.ed-update:not(.ed-draft)').classList.add('ed-update-pinned'));
      const seen = await page.evaluate(() => {
        const box = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; };
        const hits = [...document.querySelectorAll('.ed-update button:not([hidden]), .ed-update a, .ed-update-text')].filter((e) => e.getClientRects().length).map((e) => {
          const r = e.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return !!at && (e.contains(at) || at.contains(e) && at.closest('.ed-update') === e.closest('.ed-update')) && r.left >= 0 && r.right <= innerWidth;
        });
        return { tb: box('.ed-toolbar'), draft: box('.ed-draft'), update: box('.ed-update:not(.ed-draft)'), layout: box('.page-layout')[0], hits, wide: document.documentElement.scrollWidth <= innerWidth };
      });
      assert.strictEqual(seen.draft[0], seen.tb[1], 'right under the toolbar: ' + JSON.stringify(seen));
      assert.strictEqual(seen.update[0], seen.draft[1], 'the other below it');
      assert.ok(seen.layout >= seen.update[1] && seen.layout - seen.update[1] <= 24, 'then the page: ' + JSON.stringify(seen));
      assert.ok(seen.hits.length >= 6 && seen.hits.every(Boolean), JSON.stringify(seen));
      assert.ok(seen.wide, 'no sideways scroll');
      // Scrolled, it stays; so does the pinned note, below it.
      await page.evaluate(() => window.scrollTo(0, 400));
      const [draft, update] = await until(() => page.evaluate(() => ['.ed-draft', '.ed-update:not(.ed-draft)'].map((s) => document.querySelector(s).getBoundingClientRect()).map((r) => [Math.round(r.top), Math.round(r.bottom)])), (x) => pinned || x[1][0] < 0);
      assert.strictEqual(draft[0], seen.tb[1], 'still under the toolbar');
      if (pinned) assert.strictEqual(update[0], draft[1], 'the note is not covered');
      assert.deepStrictEqual(page.errs, []);
      await page.context().close();
    } finally { srv.close(); }
  });
}

// Text in a field of the waveform editor, no Enter yet: the draft has it, and
// reading it changes nothing there.
const WAVE_MD = '# D\n\n' + F + 'wavedrom\n{ "signal": [\n  { "name": "clk", "wave": "p...." },\n  { "name": "bus", "wave": "x3.4x", "data": ["A", "B"] }\n] }\n' + F + '\n\nOmega.\n';
for (const [what, openField, typed, want] of [
  ['a signal name', async (page) => { await page.focus('[data-focus-key="grip-0"]'); await page.keyboard.press('F2'); }, 'sysclk', ['"clk"', '"sysclk"']],
  ['the title of the drawing', async (page) => { await page.click('.ed-wave-settings'); await page.focus('[data-focus-key="ed-wave-set-head"]'); }, 'Title', ['\n] }', '\n], head: { text: "Title" } }']],
]) {
  check('waveform editor: ' + what + ' being typed is in the draft', async (engine, browser) => {
    const t = temp(WAVE_MD);
    const srv = await boot(t);
    try {
      const page = await open(browser, srv.urlFor(t.file));
      const d = page.locator('.wavedrom-diagram').first();
      await d.hover(); await page.locator('.ed-wave-edit-btn').click(); await page.waitForSelector('.ed-wave-panel');
      await openField(page);
      await page.waitForFunction(() => /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName));
      await page.keyboard.type(typed);
      await draftSettled(page);
      const draft = JSON.parse(fs.readFileSync(path.join(t.drafts, draftFiles(t)[0]), 'utf8'));
      assert.ok(JSON.stringify(draft).includes(typed), JSON.stringify(draft));
      assert.strictEqual(await page.evaluate(() => window.__edTestWaveState().seam.ops), 0, 'nothing was written by the reading');
      await page.keyboard.press('Control+s');
      const saved = await until(() => read(t), (x) => x !== WAVE_MD);
      assert.strictEqual(saved.replace(/\s/g, ''), WAVE_MD.replace(want[0], want[1]).replace(/\s/g, ''));
      assert.strictEqual(draft.text, saved, 'the draft was what the save writes');
      assert.deepStrictEqual(page.errs, []);
      await page.context().close();
    } finally { srv.close(); }
  });
}

(async () => {
  let failed = 0; let ran = 0;
  for (const engine of engines) {
    const browser = await playwright[engine].launch();
    // Each check has its own file, server and browser context.
    const todo = checks.filter(([name]) => name.includes(only));
    ran += todo.length;
    await Promise.all(Array.from({ length: Math.min(4, os.cpus().length) }, async () => {
      while (todo.length) {
        const [name, fn] = todo.shift();
        try { await fn(engine, browser); console.log('ok   [' + engine + '] ' + name); } catch (e) {
          failed++;
          console.log('FAIL [' + engine + '] ' + name + '\n     ' + (e && e.stack));
        }
      }
    }));
    await browser.close();
  }
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
  if (!ran) { console.error('no check matched ' + JSON.stringify(only)); process.exit(1); }
  if (failed) { console.error(JSON.stringify(met)); console.error(failed + ' of ' + ran + ' draft-recovery check(s) failed'); process.exit(1); }
  if (met.saved) console.log('the draft is the save: ' + JSON.stringify(met));
  console.log('draft-recovery: ' + ran + ' checks passed');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
