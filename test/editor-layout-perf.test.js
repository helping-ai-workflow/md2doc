#!/usr/bin/env node
'use strict';

// v3.23.0 (perf): opening the edit page lays the page out a constant number
// of times, not once per block.
//
// alignGutterTops() (lib/editor/client.js) puts each block's ⠿ / ＋ pair on
// its first line of text. It used to measure a block and write its
// --ed-pair-top in the same loop turn, so a block's measurement could force a
// fresh layout of the whole page after the previous block's write, and each
// layout costs more on a bigger page (1.39 s of self time at open on a real
// spec of 1,917 blocks). It now measures every block first and writes after.
//
// The count is Chromium's own (CDP Performance.getMetrics LayoutCount), read
// once the page has armed every block, on a generated document of ~1,000
// blocks with no diagram (the edit page still draws Mermaid and WaveDrom live,
// and each of those lays out on its own). Measured on the cloud container,
// 1,012 blocks: LayoutCount 5 with the two passes, 282 without them. The bound
// leaves room for unrelated chrome (the toolbar, the TOC) to add a few.
// Chromium only: WebKit has no LayoutCount.
//
// Run: npm run test:browser (part of it), or alone.

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const playwright = require('playwright');
const { createEditorServer } = require('../lib/editor/server.js');

const LAYOUT_BOUND = 40;
const CLIENT_SRC = fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', 'client.js'), 'utf8');

function bigDoc() {
  const out = ['# Layout count fixture', ''];
  for (let s = 1; s <= 175; s++) {
    out.push('## Section ' + s, '');
    out.push('Paragraph ' + s + ' with **bold**, `code` and enough words to wrap over more than one line in the editor column at 1440 pixels wide.', '');
    out.push('- item one of ' + s, '- item two of ' + s, '  - nested item', '');
    if (s % 3 === 0) out.push('| Bits | Field | Access |', '|---|---|---|', '| 7:0 | f_' + s + ' | RW |', '| 15:8 | g_' + s + ' | RO |', '');
    if (s % 4 === 0) out.push('```verilog', 'assign q_' + s + ' = a & b;', '```', '');
    if (s % 5 === 0) out.push('> A quote in section ' + s, '');
  }
  return out.join('\n');
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-layout-perf-'));
  const mdPath = path.join(dir, 'doc.md');
  fs.writeFileSync(mdPath, bigDoc(), 'utf8');
  const srv = await createEditorServer({ files: [mdPath], clientJs: CLIENT_SRC });
  const browser = await playwright.chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    await page.goto(srv.urlFor(mdPath), { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelectorAll('.ed-block .ed-handle').length > 0);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const metrics = (await cdp.send('Performance.getMetrics')).metrics;
    const layouts = metrics.find((m) => m.name === 'LayoutCount').value;
    const blocks = await page.evaluate(() => document.querySelectorAll('.ed-block[data-block-id]').length);
    const handles = await page.evaluate(() => document.querySelectorAll('.ed-block .ed-handle').length);
    // Every block measured: a heading's pair sits lower than a paragraph's
    // (its line box is taller), so the pairs carry more than one value.
    const tops = await page.evaluate(() => Array.from(document.querySelectorAll('.ed-block'),
      (b) => b.style.getPropertyValue('--ed-pair-top')).filter(Boolean));
    console.log('editor-layout-perf: ' + blocks + ' blocks, ' + handles + ' pairs, LayoutCount ' + layouts +
      ' (bound ' + LAYOUT_BOUND + ')');
    assert.ok(blocks >= 900, 'the fixture is about 1,000 blocks: ' + blocks);
    assert.strictEqual(tops.length, handles, 'every block with a pair has its --ed-pair-top written');
    assert.ok(new Set(tops).size >= 2, 'the pairs are measured per block: ' + JSON.stringify(Array.from(new Set(tops))));
    assert.ok(layouts <= LAYOUT_BOUND, 'opening the edit page must not lay out once per block: LayoutCount ' +
      layouts + ' for ' + blocks + ' blocks (bound ' + LAYOUT_BOUND + ')');
  } finally {
    await browser.close();
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('editor-layout-perf: OK');
})().catch((e) => { console.error(e); process.exit(1); });
