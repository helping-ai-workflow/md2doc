'use strict';
// Drives the real edit page the way a person does (real mouse, real keys), for
// the journeys in this folder and for defects.js. Every press is aimed at a
// point where elementFromPoint says the target is, so a miss is reported as a
// miss of the script and never as a defect of the page.
//
//   const d = await open('# D\n\nAlpha.\n');
//   await d.click('Alpha.'); await d.key('End', 'Enter'); await d.type('Bravo.');
//   await d.save(); d.disk();
//   await closeAll();
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const playwright = require('playwright');
const { createEditorServer } = require('../../../lib/editor/server.js');

const { CLIENT_SRC } = require('../frozen-client.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const DESKTOP = { width: 1440, height: 900 };
const browsers = {};
const servers = [];

async function browserOf(engine) {
  if (!browsers[engine]) {
    // A container may carry a Chromium of another revision than Playwright's own.
    const spare = '/opt/pw-browsers/chromium';
    const own = playwright[engine].executablePath();
    browsers[engine] = playwright[engine].launch(engine === 'chromium' && !fs.existsSync(own) && fs.existsSync(spare) ? { executablePath: spare } : {});
  }
  return browsers[engine];
}

// The blocks as the page shows them: type, depth, text; `~` in front of a line
// that is not in the document yet, `_` for a blank row.
const readBlocks = () => [...document.querySelectorAll('.content .ed-block')].map((b) => {
  const c = b.cloneNode(true);
  c.querySelectorAll('.ed-handle, .ed-insert, .ed-cap-slot, .ed-code-chips, .ed-li-marker, .katex-mathml, svg, style, .ed-imgtb').forEach((x) => x.remove());
  const depth = Number(b.getAttribute('data-indent') || 0);
  const kind = b.getAttribute('data-lang') || '';
  return (b.hasAttribute('data-ed-transient') ? '~' : '') + (b.hasAttribute('data-ed-blank') ? '_' : '') +
    b.getAttribute('data-block-type') + (depth ? '@' + depth : '') + (kind ? '(' + kind + ')' : '') +
    (b.querySelector('img') ? '[img]' : '') + ':' + c.textContent.replace(/\s+/g, ' ').trim();
});

async function open(md, opts) {
  const o = opts || {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-journey-'));
  const mdPath = path.join(dir, 'doc.md');
  fs.writeFileSync(mdPath, md, 'utf8');
  for (const rel of Object.keys(o.assets || {})) {
    const f = path.join(dir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, o.assets[rel]);
  }
  const srv = await createEditorServer(Object.assign({ files: [mdPath], clientJs: CLIENT_SRC }, o.drafts ? { configDir: path.join(dir, 'config') } : {}));
  servers.push(srv);
  const browser = await browserOf(o.engine || 'chromium');
  const context = await browser.newContext(Object.assign({ viewport: DESKTOP }, o.ctx));
  const page = await context.newPage();
  const out = { n: 0, total: 0 };
  const counted = (r) => { const p = new URL(r.url()).pathname; return p.startsWith('/api/') && !/^\/api\/(alive|ping|update)/.test(p); };
  page.on('request', (r) => { if (counted(r)) { out.n++; out.total++; } });
  page.on('requestfinished', (r) => { if (counted(r)) out.n--; });
  page.on('requestfailed', (r) => { if (counted(r)) out.n--; });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e && e.message || e)));
  const url = srv.urlFor(mdPath);
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForSelector('.ed-toolbar');

  const d = { page, dir, mdPath, errors, srv, url, out };
  // Nothing asked of the server is still out, and the page stayed quiet for two reads.
  d.quiet = async () => {
    const end = Date.now() + 15000;
    let calm = 0;
    let last = -1;
    while (calm < 2) {
      if (Date.now() > end) throw new Error('quiet: ' + out.n + ' request(s) still out after 15 s');
      await page.evaluate(() => new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 15)));
      calm = out.n === 0 && out.total === last ? calm + 1 : 0;
      last = out.total;
    }
  };
  d.disk = () => fs.readFileSync(mdPath, 'utf8');
  d.blocks = () => page.evaluate(readBlocks);
  d.shot = (file, o2) => page.screenshot(Object.assign({ path: file }, o2));
  d.key = async (...keys) => { for (const k of keys) { await page.keyboard.press(k); await d.quiet(); } };
  // No wait between keys: the pace of a fast typist.
  d.fast = async (...keys) => { for (const k of keys) await page.keyboard.press(k); await d.quiet(); };
  d.type = async (t, delay) => { await page.keyboard.type(t, delay ? { delay } : undefined); await d.quiet(); };
  d.save = async () => {
    const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/save', { timeout: 6000 }).catch(() => null);
    await page.keyboard.press('Control+s');
    const r = await answered;
    await d.quiet();
    if (!r) d.noSave = true;
    return d.disk();
  };
  d.reopen = async () => { await page.goto(srv.urlFor(mdPath), { waitUntil: 'load' }); await page.waitForSelector('.ed-toolbar'); await d.quiet(); };
  d.notice = () => page.evaluate(() => (document.querySelector('.ed-conflict .ed-msg-text') || {}).textContent || null);
  // Where typing goes: the focused surface, its text and the caret in it.
  d.caret = () => page.evaluate(() => {
    const a = document.activeElement;
    if (!a || a === document.body) return null;
    if (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT') return { in: a.className, text: a.value, at: a.selectionStart };
    if (!a.isContentEditable) return { in: a.className || a.tagName, text: null, at: null };
    const sel = getSelection();
    if (!sel.rangeCount || !a.contains(sel.focusNode)) return { in: a.className, text: a.textContent, at: null };
    const r = document.createRange(); r.setStart(a, 0); r.setEnd(sel.focusNode, sel.focusOffset);
    return { in: a.className, text: a.textContent, at: r.toString().length };
  });
  // The n-th block (number) or the innermost block whose text holds `t`.
  d.blockHandle = async (t) => {
    const h = await page.evaluateHandle((q) => {
      const all = [...document.querySelectorAll('.content .ed-block')];
      if (typeof q === 'number') return all[q < 0 ? all.length + q : q] || null;
      const own = (b) => { const c = b.cloneNode(true); c.querySelectorAll('.ed-block, .ed-cap-slot').forEach((x) => x.remove()); return c.textContent; };
      return all.find((b) => own(b).includes(q)) || null;
    }, t);
    const el = h.asElement();
    assert.ok(el, 'script: no block ' + JSON.stringify(t));
    return el;
  };
  d.press = async (x, y, o2) => { await page.mouse.move(x - 3, y - 2); await page.mouse.move(x, y); await page.mouse.click(x, y, o2); await d.quiet(); };
  // A press on a character of the block's text (`at` 0-based; default: the end).
  d.click = async (t, at, o2) => {
    const el = await d.blockHandle(t);
    await el.evaluate((b) => { const r = b.getBoundingClientRect(); if (r.top < 90 || r.bottom > innerHeight - 20) b.scrollIntoView({ block: 'center' }); });
    await d.quiet();
    const p = await el.evaluate((b, [q, a]) => {
      const walk = document.createTreeWalker(b, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.parentElement.closest('.ed-handle, .ed-insert, .ed-cap-slot, .ed-li-marker, .ed-code-chips') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
      let all = '';
      const nodes = [];
      for (let n = walk.nextNode(); n; n = walk.nextNode()) { nodes.push([n, all.length]); all += n.data; }
      if (!all.trim()) { const s = b.querySelector('[contenteditable="true"]') || b; const r = s.getBoundingClientRect(); return { x: r.left + 5, y: r.top + r.height / 2 }; }
      const from = typeof q === 'string' ? all.indexOf(q) : 0;
      const len = typeof q === 'string' ? q.length : all.trimEnd().length;
      const end = a === undefined || a === null || a >= len;
      const i = from + (end ? len - 1 : a);
      const [n, base] = nodes.filter((x) => x[1] <= i).pop();
      const r = document.createRange(); r.setStart(n, i - base); r.setEnd(n, i - base + 1);
      const c = r.getBoundingClientRect();
      const x = end ? c.right - 0.5 : c.left + 0.5;
      const y = c.top + c.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, miss: hit && b.contains(hit) ? null : (hit && (hit.className || hit.tagName)) || 'nothing' };
    }, [t, at]);
    assert.ok(!p.miss, 'script: the press on ' + JSON.stringify(t) + ' would land on ' + p.miss);
    await d.press(p.x, p.y, o2);
  };
  // The centre of the block's ⠿ or ＋, after the hover that shows it.
  d.gutter = async (t, cls) => {
    const el = await d.blockHandle(t);
    await el.evaluate((b) => { const r = b.getBoundingClientRect(); if (r.top < 90 || r.top > innerHeight - 60) b.scrollIntoView({ block: 'center' }); });
    await d.quiet();
    const b = await el.boundingBox();
    await page.mouse.move(b.x + Math.min(30, b.width / 2), b.y + Math.min(12, b.height / 2));
    await d.quiet();
    const p = await el.evaluate((e, c) => {
      const h = [...e.children].find((x) => x.classList.contains(c));
      if (!h) return { miss: 'no ' + c };
      const r = h.getBoundingClientRect();
      const x = r.left + r.width / 2; const y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, miss: hit && h.contains(hit) ? null : 'over ' + c + ': ' + (hit && (hit.className.baseVal || hit.className || hit.tagName)) };
    }, cls);
    assert.ok(!p.miss, 'script: ' + JSON.stringify(t) + ' ' + p.miss);
    return p;
  };
  d.plus = async (t, alt) => {
    const p = await d.gutter(t, 'ed-insert');
    if (alt) await page.keyboard.down('Alt');
    await page.mouse.move(p.x, p.y); await page.mouse.click(p.x, p.y);
    if (alt) await page.keyboard.up('Alt');
    await d.quiet();
  };
  d.menuLabels = () => page.evaluate(() => [...document.querySelectorAll('.ed-handle-menu-btn')].filter((b) => b.getClientRects().length).map((b) => b.textContent.trim() + (b.disabled || b.getAttribute('aria-disabled') === 'true' ? ' (off)' : '')));
  d.menu = async (t, ...labels) => {
    const p = await d.gutter(t, 'ed-handle');
    await page.mouse.move(p.x, p.y); await page.mouse.click(p.x, p.y);
    await page.waitForFunction(() => [...document.querySelectorAll('.ed-handle-menu-btn')].some((b) => b.getClientRects().length), null, { timeout: 3000 });
    for (const l of labels) {
      const q = await page.evaluateHandle((l2) => [...document.querySelectorAll('.ed-handle-menu-btn')].reverse().find((b) => b.getClientRects().length && (b.textContent.trim() === l2 || b.textContent.trim().startsWith(l2))) || null, l);
      assert.ok(q.asElement(), 'script: no menu item ' + l + ' in ' + JSON.stringify(await d.menuLabels()));
      await q.asElement().click({ timeout: 3000 });
      await wait(60);
    }
    await d.quiet();
  };
  // ⠿ of block `a` dropped on the upper (`top`) or lower half's edge of block `b`.
  d.drag = async (a, b, where) => {
    const p = await d.gutter(a, 'ed-handle');
    const to = await (await d.blockHandle(b)).boundingBox();
    const y = where === 'bottom' ? to.y + to.height - Math.min(2, to.height / 4) : to.y + Math.min(2, to.height / 4);
    await page.mouse.move(p.x, p.y); await page.mouse.down();
    await page.mouse.move(p.x + 2, (p.y + y) / 2, { steps: 6 });
    await page.mouse.move(p.x + 2, y, { steps: 6 });
    await wait(60);
    const line = await page.evaluate(() => { const i = document.querySelector('.ed-block-drop-indicator'); return !!i && i.getClientRects().length > 0; });
    await page.mouse.up(); await d.quiet();
    return line;
  };
  d.shiftClick = async (t) => { await page.keyboard.down('Shift'); try { await d.click(t, 1); } finally { await page.keyboard.up('Shift'); } };
  d.select = async (a, b) => { await d.shiftClick(a); await d.shiftClick(b); return page.evaluate(() => document.querySelectorAll('.ed-block.ed-selected').length); };
  d.slash = async (query) => { await page.keyboard.type('/' + query); await wait(40); await page.keyboard.press('Enter'); await d.quiet(); };
  d.slashOpen = () => page.evaluate(() => { const m = document.querySelector('.ed-slash-menu'); return !!m && !m.hidden && m.getClientRects().length > 0; });
  d.paste = async (text, html) => {
    await page.evaluate(([t, h]) => {
      const dt = new DataTransfer();
      if (t != null) dt.setData('text/plain', t);
      if (h != null) dt.setData('text/html', h);
      (document.activeElement || document.body).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    }, [text, html]);
    await d.quiet();
  };
  d.close = () => context.close();
  await d.quiet();
  return d;
}

async function closeAll() {
  for (const k of Object.keys(browsers)) { await (await browsers[k]).close(); delete browsers[k]; }
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => { s.close(() => r()); if (s.closeAllConnections) s.closeAllConnections(); setTimeout(r, 1000); })));
}

// Runs [name, async fn] pairs, `width` at a time, and prints each result.
async function runAll(list, width) {
  const only = process.argv[2];
  const todo = list.filter((x) => !only || x[0].includes(only));
  let failed = 0;
  await Promise.all(Array.from({ length: width || 4 }, async () => {
    while (todo.length) {
      const [name, fn] = todo.shift();
      try { const r = await fn(); console.log('ok   ' + name + (r === undefined ? '' : '\n' + r)); }
      catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + String(e && e.message || e).split('\n').slice(0, 60).join('\n     ')); }
    }
  }));
  await closeAll();
  return failed;
}

module.exports = { open, closeAll, runAll, wait, DESKTOP };
