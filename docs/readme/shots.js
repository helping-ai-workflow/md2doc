#!/usr/bin/env node
'use strict';

// Regenerates the README screenshots in docs/images/readme/ from
// docs/readme/demo.md (a made-up document, so no real spec ever shows up).
// Headless Chromium through the repo's Playwright devDependency; nothing opens
// on the desktop.
//
//   node docs/readme/shots.js
//
// The demo is rendered with bin/md2doc.js, which draws Mermaid in puppeteer's
// Chromium. Without one it falls back to drawing in the page (a WARN), so give
// it one (PUPPETEER_EXECUTABLE_PATH) to shoot what a user sees.

const fs = require('fs');
const os = require('os');
const path = require('path');
const playwright = require('playwright');
const { execFileSync } = require('child_process');
const { createEditorServer } = require('../../lib/editor/server.js');
const review = require('../../lib/review.js');
const { placeAt } = require('../../lib/review-place.js');
const { readDocument } = require('../../lib/review-text.js');

const repo = path.resolve(__dirname, '..', '..');
const demo = path.join(__dirname, 'demo.md');
const outDir = path.join(repo, 'docs', 'images', 'readme');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const DESKTOP = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.5 };
// JPEG quality: the owner keeps the repo small, so every shot stays at or under
// the size of the one it replaces (v3.14.1's set came to about 830 KB).
const QUALITY = 78;
const PHONE = { viewport: { width: 390, height: 760 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

// caret: 'initial' — Playwright hides the caret by injecting a <style>, and the
// edit page counts that DOM change as an edit (the status turns to unsaved).
// `quality` overrides QUALITY for one shot: v3.25.0's zh-TW chrome made three
// of them a few hundred bytes larger at 78, over the file each replaces;
// v3.27.0 (the toolbar's file name and two more buttons) took editor.jpg
// and wave-editor.jpg lower again.
async function shot(page, name, clip, quality = QUALITY) {
  await page.screenshot({ path: path.join(outDir, name), type: 'jpeg', quality, clip, caret: 'initial' });
  console.log('wrote docs/images/readme/' + name);
}

// Puts a heading's top `offset` px below the top of the window.
async function scrollTo(page, text, offset) {
  await page.evaluate(({ text, offset }) => {
    const h = [...document.querySelectorAll('h2, h3')].find((e) => e.textContent.includes(text));
    window.scrollTo(0, h.getBoundingClientRect().top + window.scrollY - offset);
  }, { text, offset });
  await wait(500);
}

async function setDark(page) {
  await page.click('#md2doc-theme-toggle');
  await wait(1200);
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-shots-'));
  const html = path.join(tmp, 'demo.html');
  const md = fs.readFileSync(demo, 'utf8');
  execFileSync(process.execPath, [path.join(repo, 'bin', 'md2doc.js'), demo, '--out', html, '--quiet']);
  const url = 'file://' + html;

  const browser = await playwright.chromium.launch();
  const open = async (ctxOpts, target) => {
    const ctx = await browser.newContext(ctxOpts);
    const page = await ctx.newPage();
    await page.goto(target || url);
    await wait(1500);
    return page;
  };

  // Reading view, light: table and block diagram.
  let page = await open(DESKTOP);
  await scrollTo(page, '2. 介面訊號', 24);
  await shot(page, 'reader.jpg', undefined, 77);   // v3.38.0: the TOC's chevrons

  // Search: the hits are marked in the text.
  await page.fill('#doc-search-input', 'tx_ready');
  await page.press('#doc-search-input', 'Enter');
  await wait(800);
  await shot(page, 'search.jpg', undefined, 75);   // v3.38.0: the TOC's chevrons; v3.39.0: the hit bar (75 keeps the file under the one it replaced)
  await page.context().close();

  // Dark: timing diagram and state machine.
  page = await open(DESKTOP);
  await setDark(page);
  await scrollTo(page, '5. 時序', 24);
  await shot(page, 'dark.jpg');
  await page.context().close();

  // Collapsed sidebar (v3.19.0): the 32px rail, hovered so it lists the sections.
  page = await open(DESKTOP);
  await scrollTo(page, '4. 狀態機', 24);
  await page.click('#toc-collapse-toggle');
  await wait(900);
  const track = await page.locator('.toc-rail-track').boundingBox();
  await page.mouse.move(track.x + track.width / 2, track.y + track.height * 0.6);
  await wait(500);
  await shot(page, 'rail.jpg');
  await page.context().close();

  // Lightbox on the block diagram.
  page = await open(DESKTOP);
  await scrollTo(page, '3. 方塊圖', 24);
  await page.click('main.content .graphviz svg');
  await wait(800);
  await shot(page, 'lightbox.jpg', { x: 0, y: 0, width: 1280, height: 380 }, 76);
  await page.context().close();

  // Phone: page and drawer.
  page = await open(PHONE);
  await shot(page, 'phone.jpg');
  await page.click('#sidebar-toggle');
  await wait(600);
  await shot(page, 'phone-toc.jpg', undefined, 77);   // v3.38.0: the drawer's chevrons and 40px rows
  await page.context().close();

  // Edit mode on a scratch copy, so the screenshots never write to demo.md.
  const editMd = path.join(tmp, 'demo.md');
  fs.writeFileSync(editMd, md);
  const clientJs = fs.readFileSync(path.join(repo, 'lib', 'editor', 'client.js'), 'utf8');
  const srv = await createEditorServer({ files: [editMd], clientJs });
  page = await open(DESKTOP, srv.urlFor(editMd));
  await scrollTo(page, '2. 介面訊號', 70);
  const cell = page.locator('main table tbody tr').nth(2).locator('td').nth(3);
  const box = await cell.boundingBox();
  await page.mouse.click(box.x + box.width - 6, box.y + box.height / 2);
  await wait(400);
  await page.keyboard.down('Shift');
  for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.up('Shift');
  await wait(500);
  await shot(page, 'editor.jpg', undefined, 72);   // v3.26.0: 匯出 in the toolbar; v3.27.0: the file name, 🔍 and ⌨; v3.40.0: the caption placeholders and 「N 項圖表未附說明」 v3.42.0: the view button (74 kept it under the file it replaced); v3.53.0: 版本與審閱, 72

  // v3.42.0: the source beside its preview, then back to the page.
  await page.keyboard.press('Escape');
  for (let i = 0; i < 3; i++) {
    await page.locator('[data-ed-tb="view-mode"]').click(); await wait(700);
    if (i === 0) await shot(page, 'md-source.jpg', { x: 0, y: 0, width: 1280, height: 400 }, 60);
  }

  // v3.51.0: the list of "@", on a document of its own (the demo has no numbered figures).
  const refMd = path.join(tmp, 'refs.md');
  fs.writeFileSync(refMd, ['# UART 傳送器', '', '## 1. 概述', '', '資料通路見[圖 1](#fig-path)，位元順序如後。', '',
    '```mermaid', 'graph LR', '  HOST[Host] --> BUF[輸入暫存] --> SH[移位暫存器]', '```', '', '<a id="fig-path"></a>圖 1：資料通路', '',
    '## 2. 控制', '', '```mermaid', 'graph LR', '  IDLE --> START --> DATA --> STOP', '```', '', '圖 2：傳送狀態圖', '',
    '表 1：介面訊號', '', '| 訊號 | 方向 |', '|---|---|', '| tx_valid | in |', ''].join('\n'));
  const refSrv = await createEditorServer({ files: [refMd], clientJs });
  const refPage = await open({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: 1.25 }, refSrv.urlFor(refMd));
  await refPage.locator('main p', { hasText: '資料通路見' }).click();
  await refPage.keyboard.press('End');
  await refPage.keyboard.type('狀態轉換見 @');
  await wait(500);
  await shot(refPage, 'references.jpg', { x: 320, y: 44, width: 960, height: 580 }, 70);
  await refPage.context().close();
  await refSrv.close();

  // v3.53.0: 比較版本, the demo against an older one sent for review.
  const cmpMd = path.join(tmp, 'spec.md');
  const was = md.replace('同時為 1 時完成交握', '都為 1 時開始傳送').replace('| `tx_data` | in | 8 |', '| `tx_data` | in | 7 |')
    .replace(/\| `txd` .*\n/, '| `busy` | out | 1 | 傳送中為 1 |\n').replace('  baud -> shift [label="tick"];\n', '').replace('非同步重置', '同步重置');
  fs.writeFileSync(cmpMd, md);
  fs.writeFileSync(path.join(tmp, 'spec.comments.json'), JSON.stringify({ version: 1, comments: [], reviews: [{ id: '1', label: '第一次送審', date: '2026-12-20', source: was }] }));
  const cmpSrv = await createEditorServer({ files: [cmpMd], clientJs });
  const cmpPage = await open({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.25 }, cmpSrv.urlFor(cmpMd));
  await cmpPage.click('[data-ed-tb="review"]');
  await cmpPage.click('[data-review="compare"]');
  await wait(2500);
  const view = await (await cmpPage.$('.ed-compare-frame')).contentFrame();
  await view.click('.cmp-list button:nth-of-type(2)');
  await wait(400);
  await shot(cmpPage, 'compare.jpg', { x: 0, y: 0, width: 1280, height: 620 }, 70);
  await cmpPage.context().close();
  await cmpSrv.close();

  // v3.54.0: comments of two colleagues beside the text, one chosen.
  const revMd = path.join(tmp, 'review.md');
  const revText = ['---', '版本: v1.3', '---', '', '# UART 傳送器', '', '## 1. 概述', '',
    '本模組把平行資料轉成串列輸出，鮑率固定為 115200。', '', '啟動時先送出一個低電位的起始位元，接著由低位元開始送出資料。', '',
    '表 1：介面訊號', '', '| 訊號 | 方向 | 說明 |', '|---|---|---|', '| `tx_valid` | in | 資料有效 |', '| `tx_ready` | out | 可以接收下一筆 |', '',
    '## 2. 重置', '', '- 非同步重置，同步釋放', '- 重置期間 `txd` 保持高電位', ''].join('\n');
  const read = readDocument(revText).text;
  const say = (n, author, quote, text, suggest) => ({ id: 'c-' + n, review: 'r-1', by: 'p-' + author, author, date: '2027-01-02T00:00:00.000Z', quote, text,
    ...(suggest ? { suggest } : {}), status: 'open', place: placeAt(read, read.indexOf(quote.replace(/\s/g, '')), quote.replace(/\s/g, '').length) });
  fs.writeFileSync(revMd, revText);
  fs.writeFileSync(path.join(tmp, 'review.comments.json'), review.stringify({ version: 1,
    reviews: [{ id: 'r-1', label: 'v1.3', date: '2027-01-02T00:00:00.000Z', source: revText }], comments: [
      say(1, '審閱者甲', '鮑率固定為 115200', '客戶要能改鮑率。', '鮑率由 baud_div 設定'),
      say(2, '審閱者乙', '可以接收下一筆', 'FIFO 滿的時候呢？')] }));
  const revSrv = await createEditorServer({ files: [revMd], clientJs });
  const revPage = await open({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: 1.25 }, revSrv.urlFor(revMd));
  await revPage.locator('.rv-card').first().click();
  await wait(600);
  await shot(revPage, 'review.jpg', undefined, 70);
  await revPage.context().close();
  await revSrv.close();

  // Waveform editor.
  await page.keyboard.press('Escape');
  const d = page.locator('.wavedrom-diagram').first();
  await d.scrollIntoViewIfNeeded(); await wait(300);
  const wb = await d.boundingBox();
  await page.mouse.move(wb.x + 10, wb.y + wb.height / 2);
  await page.mouse.move(wb.x + wb.width / 2, wb.y + wb.height / 2, { steps: 5 });
  await wait(300);
  await page.locator('.ed-wave-edit-btn').click();
  await wait(1200);
  await shot(page, 'wave-editor.jpg', { x: 0, y: 0, width: 1280, height: 440 }, 71);   // v3.26.0: 匯出 in the toolbar; v3.27.0: the file name, 🔍 and ⌨; v3.40.0: 73 keeps it under the file it replaced
  await page.context().close();

  await browser.close();
  await srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
