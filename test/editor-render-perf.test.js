#!/usr/bin/env node
'use strict';

// v3.30.0 (perf): a commit on a spec-sized document, and Mermaid on the edit page.
//
// 1. A commit's render. On the 650 KB spec-scale fixture (test/tools/big-doc.js,
//    ~1,900 blocks) an Enter in the middle of a paragraph took 2.4 s from the
//    key to the page drawn on the cloud container (1.6 s on a 275 KB one): the
//    server built and themed the whole reader page around the parts it sent
//    (4.4 MB of JSON, every block), and the page redrew every block because the
//    split's right half stood in `.content` ahead of the render. Now
//    /api/render answers a delta against the render the page holds
//    (lib/editor/render-delta.js), the server skips the page it never sent
//    (partsOnly), and a patch takes the split's right half away with the span
//    it replaces (patchableDom() in page/render-apply.js). Measured after, same machine:
//    ~280 ms, ~2.6 KB per answer. Checked here: every commit after the first is
//    answered as a delta of at most DELTA_BYTES, lands as a patch (a block far
//    from the edit is the same node after it), and the median from the key to
//    the frame after the render stays under the budget.
// 2. Mermaid on the edit page. The server draws each diagram light and dark
//    (lib/mermaid-bake.js), so the page ships no engine and a full redraw (the
//    first commit after the open) draws no diagram in the browser. Measured on
//    10 diagrams: 269 ms (210 ms of long tasks) to every diagram drawn again
//    before, 61 ms (none) after. Checked here: no engine on the page, every
//    host drawn at load, and after the full redraw every host is the server's
//    drawing again within the budget.
//
// Budgets: twice to three times this machine's numbers, CI's (process.env.CI,
// the perf runner) twice those. Chromium only: the numbers are Chromium's.
//
// Run: npm run test:browser (part of it), or alone.

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const playwright = require('playwright');
const { createEditorServer } = require('../lib/editor/server.js');
const { writeBigDoc } = require('./tools/big-doc');

const CLIENT_SRC = fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', 'client.js'), 'utf8');
const CI = !!process.env.CI;
const COMMIT_BUDGET_MS = CI ? 1600 : 800;
const MERMAID_REDRAW_BUDGET_MS = CI ? 400 : 200;
const DELTA_BYTES = 64 * 1024;
const COMMITS = 6;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

// Wraps fetch before the page's own code runs: each /api/render answer's
// size and kind, and the time its body was read.
const RECORD_RENDERS = () => {
  window.__renders = [];
  const of = window.fetch;
  window.fetch = async function (u) {
    const res = await of.apply(this, arguments);
    if (String(u) === '/api/render') {
      res.clone().text().then((t) => {
        let kind = 'unreadable';
        try { kind = JSON.parse(t).delta ? 'delta' : 'full'; } catch (e) { /* kept */ }
        window.__renders.push({ bytes: t.length, kind });
      });
    }
    return res;
  };
};

function mermaidDoc(n) {
  const F = '\x60\x60\x60';
  const out = ['# Mermaid fixture', ''];
  for (let i = 1; i <= n; i++) {
    out.push('## Diagram ' + i, '', 'Paragraph before diagram ' + i + '.', '',
      F + 'mermaid', 'graph LR', '  A' + i + '[Idle ' + i + '] --> B' + i + '[Verify]', '  B' + i + ' --> C' + i + '[Active]',
      '  C' + i + ' --> A' + i, F, '', 'Paragraph after diagram ' + i + '.', '');
  }
  return out.join('\n');
}

// Waits until no /api/render is out and the page has drawn twice since.
async function settled(page, n0) {
  const deadline = Date.now() + 30000;
  while (await page.evaluate(() => window.__renders.length) <= n0) {
    if (Date.now() > deadline) throw new Error('no /api/render answer within 30 s');
    await wait(10);
  }
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-editor-render-perf-'));
  const bigPath = writeBigDoc(dir);
  const merPath = path.join(dir, 'mermaid.md');
  fs.writeFileSync(merPath, mermaidDoc(10), 'utf8');
  const srv = await createEditorServer({ files: [bigPath, merPath], clientJs: CLIENT_SRC, mermaidBake: true, mermaidBakeWait: true });
  const browser = await playwright.chromium.launch();
  try {
    // ── 1. commits on the spec-sized document ──
    {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await page.addInitScript(RECORD_RENDERS);
      await page.goto(srv.urlFor(bigPath), { waitUntil: 'load' });
      await page.waitForFunction(() => document.querySelectorAll('.ed-block .ed-handle').length > 0, null, { timeout: 60000 });
      const blocks = await page.evaluate(() => document.querySelectorAll('.content > .ed-block').length);
      assert.ok(blocks > 1500, 'the fixture is spec-sized: ' + blocks + ' blocks');
      // One Enter in the middle of the nth long paragraph; the time from the
      // key to the frame after its render landed.
      const splitAt = async (nth) => {
        const at = await page.evaluate((nth) => {
          const ps = [...document.querySelectorAll('.content > .ed-block[data-block-type="paragraph"]:not([data-list-para]) > p')]
            .filter((p) => p.textContent.length > 80);
          const p = ps[nth];
          p.scrollIntoView({ block: 'center' });
          const r = p.getBoundingClientRect();
          return { x: r.left + 40, y: r.top + 8 };
        }, nth);
        await page.mouse.click(at.x, at.y); await wait(100);
        const n0 = await page.evaluate(() => window.__renders.length);
        await page.evaluate(() => { const hs = document.querySelectorAll('.content > .ed-block[data-block-type="heading"]'); hs[hs.length - 1].__perfKeep = 1; });
        const t0 = Date.now();
        await page.keyboard.press('Enter');
        await settled(page, n0);
        const ms = Date.now() - t0;
        const kept = await page.evaluate(() => { const hs = document.querySelectorAll('.content > .ed-block[data-block-type="heading"]'); return hs[hs.length - 1].__perfKeep === 1; });
        const r = await page.evaluate(() => window.__renders[window.__renders.length - 1]);
        await wait(300);
        return { ms, kept, bytes: r.bytes, kind: r.kind };
      };
      const first = await splitAt(5);
      assert.strictEqual(first.kind, 'full', 'the first render carries the whole render');
      const rs = [];
      for (let i = 0; i < COMMITS; i++) rs.push(await splitAt(20 + i * 15));
      console.log('editor-render-perf: spec (' + blocks + ' blocks) Enter split, key to drawn: first ' + first.ms + ' ms (' +
        first.bytes + ' B), then ' + JSON.stringify(rs.map((r) => r.ms)) + ' ms, answers ' + JSON.stringify(rs.map((r) => r.bytes)) + ' B');
      rs.forEach((r, i) => {
        assert.strictEqual(r.kind, 'delta', 'commit ' + i + ' is answered as a delta');
        assert.ok(r.bytes <= DELTA_BYTES, 'commit ' + i + '\'s answer is ' + r.bytes + ' B (at most ' + DELTA_BYTES + ')');
        assert.strictEqual(r.kept, true, 'commit ' + i + ' lands as a patch: a block far from the split is the same node');
      });
      const med = median(rs.map((r) => r.ms));
      assert.ok(med <= COMMIT_BUDGET_MS, 'median key-to-drawn ' + med + ' ms, budget ' + COMMIT_BUDGET_MS + ' ms' + (CI ? ' (CI)' : ''));
      // Two words and Enter, again and again: in a paragraph, then in a list
      // (each was a full redraw, 0.7-0.9 s on 2,500 blocks).
      for (const [what, type] of [['paragraph', 'paragraph'], ['list item', 'li']]) {
        await page.evaluate((t) => {
          const els = [...document.querySelectorAll('.content > .ed-block[data-block-type="' + t + '"]:not([data-list-para]) [contenteditable="true"]')]
            .map((e) => document.createTreeWalker(e, NodeFilter.SHOW_TEXT).nextNode()).filter((n) => n && n.data.trim().length > 5);
          const n = els[els.length >> 1]; n.parentElement.scrollIntoView({ block: 'center' }); n.parentElement.closest('[contenteditable="true"]').focus();
          getSelection().collapse(n, 5);
          const hs = document.querySelectorAll('.content > .ed-block[data-block-type="heading"]');
          hs[hs.length - 1].__perfKeep = 2;
        }, type);
        await wait(100);
        const times = [];
        for (let i = 0; i < 4; i++) {
          await page.keyboard.type('ab');
          const n0 = await page.evaluate(() => window.__renders.length);
          const t0 = Date.now();
          await page.keyboard.press('Enter'); await settled(page, n0);
          times.push(Date.now() - t0);
          await wait(200);
        }
        console.log('editor-render-perf: words and Enter in a ' + what + ', key to drawn ' + JSON.stringify(times) + ' ms');
        assert.strictEqual(await page.evaluate(() => { const hs = document.querySelectorAll('.content > .ed-block[data-block-type="heading"]'); return hs[hs.length - 1].__perfKeep; }), 2,
          'every Enter in a ' + what + ' lands as a patch');
        assert.ok(median(times) <= COMMIT_BUDGET_MS, 'median ' + median(times) + ' ms, budget ' + COMMIT_BUDGET_MS + ' ms');
      }
      await page.close();
    }
    // ── 2. Mermaid on the edit page ──
    {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await page.addInitScript(RECORD_RENDERS);
      await page.goto(srv.urlFor(merPath), { waitUntil: 'domcontentloaded' });
      const atLoad = await page.evaluate(() => ({
        engine: typeof window.mermaid,
        drawn: [...document.querySelectorAll('.content .mermaid')].filter((h) => h.hasAttribute('data-md2doc-baked') && h.querySelector('svg')).length,
      }));
      assert.deepStrictEqual(atLoad, { engine: 'undefined', drawn: 10 }, 'every diagram is in the page drawn, and no engine');
      await page.waitForFunction(() => document.querySelectorAll('.ed-block .ed-handle').length > 0);
      await wait(300);
      // The first commit after the open: a full redraw of every block.
      const at = await page.evaluate(() => {
        const p = document.querySelectorAll('.content > .ed-block[data-block-type="paragraph"] > p')[1];
        const r = p.getBoundingClientRect();
        return { x: r.left + 10, y: r.top + 8 };
      });
      await page.mouse.click(at.x, at.y); await page.keyboard.press('End'); await page.keyboard.type(' more');
      const n0 = await page.evaluate(() => window.__renders.length);
      await page.evaluate(() => {
        window.__lt = 0;
        new PerformanceObserver((l) => l.getEntries().forEach((e) => { window.__lt += e.duration; })).observe({ type: 'longtask' });
        const before = new Set(document.querySelectorAll('.content .mermaid'));
        window.__redrawn = null;
        const t0 = performance.now();
        (function poll() {
          const hs = [...document.querySelectorAll('.content .mermaid')];
          const fresh = hs.length === 10 && hs.every((h) => !before.has(h));
          if (fresh && hs.every((h) => h.hasAttribute('data-md2doc-baked') && h.querySelector('svg'))) { window.__redrawn = performance.now() - t0; return; }
          requestAnimationFrame(poll);
        })();
      });
      await page.locator('.ed-block[data-block-type="heading"]').first().click();
      await settled(page, n0);
      await page.waitForFunction(() => window.__redrawn !== null, null, { timeout: 30000 });
      const after = await page.evaluate(() => ({ ms: Math.round(window.__redrawn), lt: Math.round(window.__lt), engine: typeof window.mermaid }));
      console.log('editor-render-perf: 10 Mermaid, full redraw to every diagram drawn ' + after.ms + ' ms, long tasks ' + after.lt + ' ms');
      assert.strictEqual(after.engine, 'undefined', 'still no engine: nothing was drawn in the page');
      assert.ok(after.ms <= MERMAID_REDRAW_BUDGET_MS, 'every diagram back within ' + MERMAID_REDRAW_BUDGET_MS + ' ms' + (CI ? ' (CI)' : '') + ': ' + after.ms);
      await page.close();
    }
  } finally {
    await browser.close();
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('editor-render-perf: OK');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
