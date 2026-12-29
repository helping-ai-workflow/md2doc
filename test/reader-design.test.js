#!/usr/bin/env node
'use strict';

// v3.8.0 reader design review — every approved decision is pinned here.
// Spec: docs/superpowers/specs/2026-10-01-reader-design-review-design.md
// Run one check: node test/reader-design.test.js "<substring of its name>"

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');
const puppeteer = require('puppeteer');

const REPO = path.resolve(__dirname, '..');
const LIB = path.join(REPO, 'lib', 'md2doc.js');
const BIN = path.join(REPO, 'bin', 'md2doc.js');
const { renderMarkdown } = require('../lib/md2doc.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-design-'));
let seq = 0;

function writeMd(lines) {
  const md = path.join(tmpDir, 'doc' + (++seq) + '.md');
  fs.writeFileSync(md, Array.isArray(lines) ? lines.join('\n') : lines, 'utf8');
  return md;
}

function render(lines, extraArgs = []) {
  const md = writeMd(lines);
  const out = md.replace(/\.md$/, '.html');
  const r = spawnSync(process.execPath, [LIB, md, out, ...extraArgs], { cwd: REPO, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, 'render failed: ' + r.stderr);
  return { html: fs.readFileSync(out, 'utf8'), htmlPath: out };
}

// Body of the first CSS rule whose selector text is exactly `selector`
// (rule starts at a line start). Returns null when absent.
function cssRule(html, selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = html.match(new RegExp('\\n\\s*' + esc + '\\s*\\{([^}]*)\\}'));
  return m ? m[1] : null;
}

const checks = [];
function check(name, fn) { checks.push({ name, fn }); }

let browser;
async function openPage(htmlPath, width = 1440, height = 900) {
  const page = await browser.newPage();
  await page.setViewport({ width, height });
  await page.goto('file://' + htmlPath, { waitUntil: 'load' });
  await new Promise((r) => setTimeout(r, 300));
  return page;
}

const EN = ['# Spec', '', 'This document describes the transmit path of the block in detail.', ''];
const ZH = ['# 規格', '', '本 IP 不含 internal CSR；safety 欄位的 register-side 容器由 SoC external register file 維護。', ''];

// ── Task 1: fonts and <html lang> ──────────────────────────────────────────
check('lang: Chinese-heavy prose is tagged zh-Hant', async () => {
  assert.match(render(ZH).html, /<html lang="zh-Hant">/);
});
check('lang: English prose stays en', async () => {
  assert.match(render(EN).html, /<html lang="en">/);
});
check('lang: text inside code is not counted', async () => {
  const { html } = render([...EN, '\x60\x60\x60', '中文中文中文中文中文中文中文中文中文中文中文中文中文中文', '\x60\x60\x60', '']);
  assert.match(html, /<html lang="en">/);
});
check('lang: --lang=<tag> overrides detection', async () => {
  assert.match(render(EN, ['--lang=ja']).html, /<html lang="ja">/);
});
check('lang: a malformed --lang never reaches the HTML', async () => {
  const { html } = render(EN, ['--lang="><script>x</script>']);
  assert.match(html, /<html lang="en">/);
  assert.ok(!html.includes('<script>x</script>'), 'hostile tag text leaked into the page');
});
check('cli: md2doc --lang rejects a malformed tag with exit 2', async () => {
  const md = writeMd(EN);
  const r = spawnSync(process.execPath, [BIN, md, '--lang', 'bad tag!', '--out', md.replace(/\.md$/, '.html')], { cwd: REPO, encoding: 'utf8' });
  assert.strictEqual(r.status, 2, 'exit status, stderr=' + r.stderr);
  // Today the flag is unknown, which also exits 2 — the message tells them apart.
  assert.match(r.stderr, /--lang must be a language tag/);
});
check('cli: md2doc --lang reaches the page', async () => {
  const md = writeMd(EN);
  const out = md.replace(/\.md$/, '.html');
  const r = spawnSync(process.execPath, [BIN, md, '--lang', 'zh-Hant', '--out', out], { cwd: REPO, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(fs.readFileSync(out, 'utf8'), /<html lang="zh-Hant">/);
});
check('font: body stack names the Traditional Chinese faces', async () => {
  const body = cssRule(render(EN).html, 'body');
  assert.ok(body, 'body rule found');
  for (const face of ['"PingFang TC"', '"Microsoft JhengHei"', '"Noto Sans CJK TC"', '"Noto Sans TC"']) {
    assert.ok(body.includes(face), 'body font-family lacks ' + face + ': ' + body);
  }
});
check('font: code stack starts with Cascadia Mono and has a CJK fallback', async () => {
  const code = cssRule(render(EN).html, 'code');
  assert.match(code, /font-family: "Cascadia Mono", Consolas, "SFMono-Regular", "Liberation Mono", Menlo, "Microsoft JhengHei", monospace;/);
});

// ── Task 2: tables ─────────────────────────────────────────────────────────
const TABLE_MD = [
  '# T', '',
  '| Signal | Dir | Width | Description |',
  '|---|---|---|---|',
  '| `rg_verify_status[2:0]` | Out | 3 | Cl.99.4.7 verify 6-enum state reported to the host after every handshake attempt, including retries and the final verdict |',
  '| `rcv_v` | In | 1 | event indicator |',
  '| `rcv_r` | In | 1 | event indicator |',
  '',
];
check('table: cells align to the top and digits are tabular', async () => {
  const { htmlPath } = render(TABLE_MD);
  const page = await openPage(htmlPath);
  const s = await page.evaluate(() => {
    const td = document.querySelector('.content table tbody td');
    return { va: getComputedStyle(td).verticalAlign, num: getComputedStyle(document.querySelector('.content table')).fontVariantNumeric };
  });
  await page.close();
  assert.strictEqual(s.va, 'top');
  assert.strictEqual(s.num, 'tabular-nums');
});
check('table: horizontal rules only, no zebra, no grey header', async () => {
  const { htmlPath } = render(TABLE_MD);
  const page = await openPage(htmlPath);
  const s = await page.evaluate(() => {
    const cs = (sel) => getComputedStyle(document.querySelector(sel));
    return {
      tdLeft: cs('.content tbody td:nth-child(2)').borderLeftWidth,
      tdBottom: cs('.content tbody td:nth-child(2)').borderBottomWidth,
      thBottom: cs('.content thead th:nth-child(2)').borderBottomWidth,
      thBg: cs('.content thead th:nth-child(2)').backgroundColor,
      evenBg: cs('.content tbody tr:nth-child(2)').backgroundColor,
      evenFirstBg: cs('.content tbody tr:nth-child(2) td:first-child').backgroundColor,
    };
  });
  await page.close();
  assert.strictEqual(s.tdLeft, '0px', 'no vertical rules');
  assert.strictEqual(s.tdBottom, '1px');
  assert.strictEqual(s.thBottom, '2px');
  assert.ok(['rgba(0, 0, 0, 0)', 'rgb(255, 255, 255)'].includes(s.thBg), 'header not grey: ' + s.thBg);
  assert.ok(['rgba(0, 0, 0, 0)', 'rgb(255, 255, 255)'].includes(s.evenBg), 'no zebra row: ' + s.evenBg);
  assert.strictEqual(s.evenFirstBg, 'rgb(255, 255, 255)', 'sticky first column stays opaque white');
});
check('table: on a phone the prose column keeps 15em and the table scrolls', async () => {
  const { htmlPath } = render(TABLE_MD);
  const page = await openPage(htmlPath, 390, 844);
  const s = await page.evaluate(() => {
    const t = document.querySelector('.content table');
    const prose = t.querySelector('tbody td:last-child');
    return { proseW: prose.getBoundingClientRect().width, scrolls: t.scrollWidth > t.clientWidth, rowH: t.querySelector('tbody tr').getBoundingClientRect().height };
  });
  await page.close();
  assert.ok(s.proseW >= 15 * 13.5 - 1, 'prose column >= 15em of the 13.5px table font, got ' + s.proseW);
  assert.ok(s.scrolls, 'table scrolls horizontally instead of squeezing');
  assert.ok(s.rowH < 140, 'row is no longer a tall column of wrapped text, got ' + s.rowH);
});

// ── Task 3: headings ───────────────────────────────────────────────────────
const HEAD_MD = ['# Doc', '', '## 4. Assumptions', '', 'Intro.', '', '### 4.1 Assumptions', '', '**Decision:** text.', '', '#### 3.4.2 AD-MMTX-002 — layout', '', 'Body.', '', '### IF-TX-04 — Dual slave', '', 'Body.', ''];
check('heading: leading section number is wrapped, text unchanged', async () => {
  const { html, htmlPath } = render(HEAD_MD);
  assert.match(html, /<h3 id="4-1-assumptions"[^>]*><span class="sec">4\.1<\/span> Assumptions<a class="heading-anchor"/);
  assert.match(html, /<h2 id="4-assumptions"[^>]*><span class="sec">4\.<\/span> Assumptions/);
  assert.match(html, /<h3 id="if-tx-04-dual-slave"[^>]*>IF-TX-04 — Dual slave/, 'non-numbered heading untouched');
  const page = await openPage(htmlPath);
  const t = await page.evaluate(() => document.getElementById('4-1-assumptions').firstChild.textContent + document.getElementById('4-1-assumptions').childNodes[1].textContent);
  await page.close();
  assert.strictEqual(t, '4.1 Assumptions', 'number + original space survive in textContent');
});
check('heading: edit mode keeps the plain heading markup', async () => {
  const { bodyHtml } = await renderMarkdown(HEAD_MD.join('\n'), path.join(tmpDir, 'edit.md'), { editMode: true });
  assert.ok(!bodyHtml.includes('class="sec"'), 'no section span in edit mode');
});
check('heading: H3/H4 scale and more space above than below', async () => {
  const { htmlPath } = render(HEAD_MD);
  const page = await openPage(htmlPath);
  const s = await page.evaluate(() => {
    const px = (el, p) => parseFloat(getComputedStyle(el)[p]);
    const body = parseFloat(getComputedStyle(document.body).fontSize);
    const h2 = document.getElementById('4-assumptions');
    const h3 = document.getElementById('4-1-assumptions');
    const h4 = document.querySelector('h4');
    return { h3: px(h3, 'fontSize') / body, h4: px(h4, 'fontSize') / body,
      h2top: px(h2, 'marginTop') / px(h2, 'fontSize'), h2bot: px(h2, 'marginBottom') / px(h2, 'fontSize'),
      h3top: px(h3, 'marginTop') / px(h3, 'fontSize'), h3bot: px(h3, 'marginBottom') / px(h3, 'fontSize'),
      h4top: px(h4, 'marginTop') / px(h4, 'fontSize'), h4bot: px(h4, 'marginBottom') / px(h4, 'fontSize') };
  });
  await page.close();
  const near = (a, b) => Math.abs(a - b) < 0.02;
  assert.ok(near(s.h3, 1.3) && near(s.h4, 1.1), 'sizes ' + JSON.stringify(s));
  assert.ok(near(s.h2top, 2.2) && near(s.h2bot, 0.7), 'h2 margins ' + JSON.stringify(s));
  assert.ok(near(s.h3top, 2.0) && near(s.h3bot, 0.5), 'h3 margins ' + JSON.stringify(s));
  assert.ok(near(s.h4top, 1.8) && near(s.h4bot, 0.4), 'h4 margins ' + JSON.stringify(s));
});

// ── Task 4: inline code ────────────────────────────────────────────────────
check('code: inline code has no chip, #b93a0c text, 0.92em; code blocks untouched', async () => {
  const { htmlPath } = render(['# C', '', 'Signal `rcv_v` here.', '', '| A |', '|---|', '| `clk_tx` |', '', '\x60\x60\x60', 'block()', '\x60\x60\x60', '']);
  const page = await openPage(htmlPath);
  const s = await page.evaluate(() => {
    const st = (el) => { const c = getComputedStyle(el); return { bg: c.backgroundColor, color: c.color, size: parseFloat(c.fontSize), pad: c.paddingLeft }; };
    const p = document.querySelector('.content p code');
    return { p: st(p), pFont: parseFloat(getComputedStyle(p.parentElement).fontSize), td: st(document.querySelector('.content td code')), pre: st(document.querySelector('.content pre code')) };
  });
  await page.close();
  assert.strictEqual(s.p.bg, 'rgba(0, 0, 0, 0)');
  assert.strictEqual(s.p.color, 'rgb(185, 58, 12)');
  assert.strictEqual(s.p.pad, '0px');
  assert.ok(Math.abs(s.p.size / s.pFont - 0.92) < 0.01, 'ratio ' + s.p.size / s.pFont);
  assert.strictEqual(s.td.color, 'rgb(185, 58, 12)', 'table cells too');
  assert.notStrictEqual(s.pre.color, 'rgb(185, 58, 12)', 'code blocks keep their colour');
});

// ── Task 5: diagrams ───────────────────────────────────────────────────────
check('mermaid: base theme with md2doc link blue, in reader and edit mode', async () => {
  // A flowchart, not a state diagram: flowchart nodes take primaryBorderColor
  // directly as their stroke, so the computed colour is unambiguous.
  const { html, htmlPath } = render(['# M', '', '\x60\x60\x60mermaid', 'graph TD', '  A[Start] --> B[End]', '\x60\x60\x60', '']);
  assert.ok(!/theme: 'default'/.test(html), 'default theme gone');
  // v3.21: the reader is drawn at render time (bakeMermaidHtml), with the
  // runtime's light variables; the engine and its init are no longer shipped.
  assert.match(html, /<div class="mermaid" data-processed="true" data-md2doc-baked=""[^>]*><svg/, 'drawn at render time');
  assert.ok(!/data-md2doc-diagram-engine="mermaid"/.test(html), 'no mermaid engine in the reader');
  const page = await openPage(htmlPath);
  await page.waitForFunction(() => document.querySelector('.mermaid svg .node rect, .mermaid svg rect.basic'), { timeout: 15000 });
  const stroke = await page.evaluate(() => getComputedStyle(document.querySelector('.mermaid svg .node rect, .mermaid svg rect.basic')).stroke);
  await page.close();
  assert.strictEqual(stroke, 'rgb(9, 105, 218)');
  const { html: edit } = await renderMarkdown('# M\n\n\x60\x60\x60mermaid\ngraph TD\nA-->B\n\x60\x60\x60\n', path.join(tmpDir, 'm.md'), { editMode: true });
  assert.match(edit, /mermaid\.initialize\(\{ startOnLoad: false, theme: 'base'/);
});
check('graphviz: default Times is replaced, an author font is kept', async () => {
  const plain = render(['# G', '', '\x60\x60\x60dot', 'digraph { a -> b [label="go"]; }', '\x60\x60\x60', '']).html;
  assert.ok(!plain.includes('font-family="Times,serif"'), 'Times left in the SVG');
  // @hpcc-js/wasm-graphviz 1.32 writes the hyphen as a character reference.
  assert.match(plain, /font-family="Helvetica,sans(-|&#45;)Serif"/);
  const authored = render(['# G', '', '\x60\x60\x60dot', 'digraph { node [fontname="Courier"]; a -> b; }', '\x60\x60\x60', '']).html;
  assert.match(authored, /font-family="Courier(,monospace)?"/); // graphviz appends its generic fallback
});

// ── Task 6: metadata block ─────────────────────────────────────────────────
const META = ['# Spec', '', '**Document Type:** Module spec (profile `ip-spec`)', '**Version:** 0.19', '**Owner:** Heping Li', '', '## 1. Overview', '', 'Body.', ''];
check('meta: lines after the first H1 become a two-column list', async () => {
  const { html } = render(META);
  assert.match(html, /<dl class="doc-meta"><dt>Document Type<\/dt><dd>Module spec \(profile <code>ip-spec<\/code>\)<\/dd><dt>Version<\/dt><dd>0\.19<\/dd><dt>Owner<\/dt><dd>Heping Li<\/dd><\/dl>/);
});
check('meta: one non-matching line leaves the paragraph alone', async () => {
  const { html } = render(['# Spec', '', '**Version:** 0.19', 'plain sentence', '']);
  assert.ok(!html.includes('class="doc-meta"'));
});
check('meta: only the paragraph right after the FIRST H1', async () => {
  const { html } = render(['# Spec', '', 'Intro first.', '', '# Second', '', '**Version:** 0.19', '**Owner:** X', '', '## A', '', '**Key:** v', '**Other:** w', '']);
  assert.ok(!html.includes('class="doc-meta"'), 'a later H1 or an H2 never triggers it');
});
check('meta: edit mode keeps the paragraph', async () => {
  const { bodyHtml } = await renderMarkdown(META.join('\n'), path.join(tmpDir, 'meta.md'), { editMode: true });
  assert.ok(!bodyHtml.includes('class="doc-meta"'));
});
check('meta: two-column grid on the metadata panel grey', async () => {
  const { htmlPath } = render(META);
  const page = await openPage(htmlPath);
  const s = await page.evaluate(() => { const c = getComputedStyle(document.querySelector('.doc-meta')); return { d: c.display, cols: c.gridTemplateColumns.split(' ').length, bg: c.backgroundColor }; });
  await page.close();
  assert.deepStrictEqual(s, { d: 'grid', cols: 2, bg: 'rgb(246, 248, 250)' });
});

// ── Task 7: sidebar ────────────────────────────────────────────────────────
const SIDE_MD = ['# Doc', '', '## 1. Alpha', '', 'zebrafinch alpha text.', '', '### 1.1 Alpha child', '', 'More zebrafinch.', '', '## 2. Beta', '', 'Beta text.', ''];
check('sidebar: markup — Contents row, icon buttons, labelled clear, keyboard-only submit', async () => {
  const { html } = render(SIDE_MD);
  assert.match(html, /<span class="toc-title">目錄<\/span>/);
  // v3.19.0 (issue 92): one word, as the documentation sites it was compared with use;
  // the long form (143px) did not fit a 220px sidebar's pill.
  assert.match(html, /placeholder="搜尋"/);
  assert.doesNotMatch(html, /Search this document/);
  assert.match(html, />搜尋<\/label>/, 'label text kept for screen readers');
  assert.match(html, /<button id="doc-search-submit" type="button" tabindex="-1">搜尋<\/button>/);
  assert.match(html, /<button id="doc-search-clear" type="button" aria-label="清除搜尋" title="清除搜尋"><svg/);
  for (const id of ['toc-expand-all', 'toc-collapse-all', 'toc-collapse-toggle', 'search-prev', 'search-next']) {
    assert.match(html, new RegExp('<button id="' + id + '"[^>]*><svg'), id + ' carries an icon');
  }
});
// v3.19.0 (issue 92): the desktop sidebar has no panel at all (transparent);
// the <= 1080px drawer keeps its grey panel.
check('sidebar: no panel on desktop, grey drawer on the phone, no inner cards, visually hidden label', async () => {
  const { htmlPath } = render(SIDE_MD);
  const phone = await openPage(htmlPath, 390, 844);
  const drawer = await phone.$eval('.reader-sidebar', (e) => getComputedStyle(e).backgroundColor);
  await phone.close();
  assert.strictEqual(drawer, 'rgb(243, 245, 247)', 'the drawer keeps its panel');
  const page = await openPage(htmlPath);
  const s = await page.evaluate(() => {
    const c = (sel) => getComputedStyle(document.querySelector(sel));
    return { panel: c('.reader-sidebar').backgroundColor, tocBorder: c('.toc').borderTopWidth, toolsBg: c('.reader-tools').backgroundColor,
      labelW: document.querySelector('.reader-search-label').getBoundingClientRect().width, headerDir: c('.toc-header').flexDirection };
  });
  await page.close();
  assert.strictEqual(s.panel, 'rgba(0, 0, 0, 0)');
  assert.strictEqual(s.tocBorder, '0px');
  assert.strictEqual(s.toolsBg, 'rgba(0, 0, 0, 0)');
  assert.ok(s.labelW <= 1, 'label visually hidden, width ' + s.labelW);
  assert.strictEqual(s.headerDir, 'row');
});
check('sidebar: clear button appears only with text and clears the search', async () => {
  const { htmlPath } = render(SIDE_MD);
  const page = await openPage(htmlPath);
  const hiddenWhenEmpty = await page.$eval('#doc-search-clear', (b) => getComputedStyle(b).display);
  await page.type('#doc-search-input', 'zebrafinch');
  await page.keyboard.press('Enter');
  await new Promise((r) => setTimeout(r, 200));
  const shown = await page.$eval('#doc-search-clear', (b) => getComputedStyle(b).display);
  const resultsRow = await page.$eval('.search-results-header', (h) => getComputedStyle(h).flexDirection);
  const match = await page.$eval('.toc a.is-match', (a) => getComputedStyle(a).backgroundColor);
  await page.click('#doc-search-clear');
  await new Promise((r) => setTimeout(r, 150));
  const after = await page.evaluate(() => ({ value: document.getElementById('doc-search-input').value, results: document.getElementById('search-results').hidden }));
  await page.close();
  assert.strictEqual(hiddenWhenEmpty, 'none');
  assert.notStrictEqual(shown, 'none');
  assert.strictEqual(resultsRow, 'row', 'Results 1/N and the arrows share one row');
  assert.strictEqual(match, 'rgb(255, 245, 194)', 'search hits are yellow');
  assert.deepStrictEqual(after, { value: '', results: true });
});
check('sidebar: current location is blue and its whole path is bold', async () => {
  const { htmlPath } = render(SIDE_MD);
  const page = await openPage(htmlPath);
  await page.evaluate(() => document.getElementById('1-1-alpha-child').scrollIntoView());
  await new Promise((r) => setTimeout(r, 500));
  const s = await page.evaluate(() => {
    const active = document.querySelector('.toc a.is-active');
    const parent = active.closest('li').parentElement.closest('li').querySelector(':scope > .toc-row > a');
    return { bg: getComputedStyle(active).backgroundColor, color: getComputedStyle(active).color, edge: getComputedStyle(active).borderLeftColor, parentWeight: getComputedStyle(parent).fontWeight, crumb: getComputedStyle(document.querySelector('.toc-breadcrumb')).display };
  });
  await page.close();
  // v3.19.0 (issue 92): on desktop the active row is blue text on a blue left
  // edge, no fill; the <= 1080px drawer keeps the filled row (checked below).
  assert.strictEqual(s.bg, 'rgba(0, 0, 0, 0)');
  assert.strictEqual(s.color, 'rgb(9, 105, 218)');
  assert.strictEqual(s.edge, 'rgb(9, 105, 218)');
  assert.strictEqual(s.parentWeight, '600', 'ancestor row bold');
  assert.strictEqual(s.crumb, 'none', 'breadcrumb replaced by the path highlight');
  const phone = await openPage(htmlPath, 390, 844);
  await phone.evaluate(() => document.getElementById('1-1-alpha-child').scrollIntoView());
  await new Promise((r) => setTimeout(r, 500));
  const d = await phone.$eval('.toc a.is-active', (a) => ({ bg: getComputedStyle(a).backgroundColor, color: getComputedStyle(a).color }));
  await phone.close();
  assert.deepStrictEqual(d, { bg: 'rgb(219, 230, 243)', color: 'rgb(5, 80, 174)' }, 'the drawer keeps the filled active row');
});

check('sidebar: an active PARENT row keeps the active colour', async () => {
  // Filler pads every section so scrolling to a parent heading makes IT the active row.
  const fill = Array.from({ length: 30 }, (_, i) => 'Filler paragraph ' + i + '.\n');
  // Padding after the title too (Task 8): the title has no TOC row any more, so
  // "1. Alpha" must not already be on screen at load, or the observer never reports it.
  const md = ['# Doc', '', ...fill, '## 1. Alpha', '', ...fill, '### 1.1 Alpha child', '', ...fill, '## 2. Beta', '', ...fill].join('\n');
  const { htmlPath } = render(md.split('\n'));
  const page = await openPage(htmlPath);
  await page.evaluate(() => document.getElementById('1-alpha').scrollIntoView());
  await new Promise((r) => setTimeout(r, 500));
  const s = await page.evaluate(() => {
    const a = document.querySelector('.toc a.is-active');
    return { inSummary: a.parentElement.className, text: a.textContent.trim(), color: getComputedStyle(a).color, bg: getComputedStyle(a).backgroundColor };
  });
  await page.close();
  assert.strictEqual(s.inSummary, 'toc-row', 'active row is a parent row (v3.38.0: its .toc-row), got ' + JSON.stringify(s));
  // v3.19.0 (issue 92): the desktop active colour (no fill).
  assert.strictEqual(s.color, 'rgb(9, 105, 218)');
  assert.strictEqual(s.bg, 'rgba(0, 0, 0, 0)');
});

// ── Task 8: TOC root ───────────────────────────────────────────────────────
check('toc: a single H1 title is not a TOC row; its sections are the top level', async () => {
  const { html } = render(SIDE_MD);
  const toc = html.slice(html.indexOf('<nav class="toc"'), html.indexOf('</nav>'));
  assert.ok(!toc.includes('href="#doc"'), 'title row removed');
  assert.match(toc, /<ul class="toc-list toc-list-level-1">\s*<li class="toc-item toc-level-1 toc-parent">\s*<div class="toc-row"><button type="button" class="toc-twisty" aria-expanded="false" aria-controls="toc-sub-1-alpha" aria-label="[^"]*" title="展開／收合"><svg[^>]*><path d="m9 18 6-6-6-6"\/><\/svg><\/button><a href="#1-alpha"/);
});
// v3.38.0: one chevron per parent row, none on a leaf.
check('toc: every parent row has its chevron button and no leaf has one', async () => {
  const { html } = render(['# One', '', '## One A', '', '### One A i', '', 'x', '', '## One B', '', 'y', '', '# Two', '', 'z', '']);
  const toc = html.slice(html.indexOf('<nav class="toc"'), html.indexOf('</nav>'));
  const parents = (toc.match(/<li class="toc-item[^"]*toc-parent">/g) || []).length;
  const twisties = (toc.match(/class="toc-twisty"/g) || []).length;
  assert.strictEqual(parents, 2, 'One and One A are parents');
  assert.strictEqual(twisties, parents, 'one chevron per parent');
  assert.ok(!/<li class="toc-item toc-level-\d">(?:(?!<\/li>)[\s\S])*toc-twisty/.test(toc), 'no leaf carries a chevron');
});
check('toc: a document with several H1s keeps every H1 row', async () => {
  const { html } = render(['# One', '', '## One A', '', 'x', '', '# Two', '', '## Two A', '', 'y', '']);
  const toc = html.slice(html.indexOf('<nav class="toc"'), html.indexOf('</nav>'));
  assert.ok(toc.includes('href="#one"') && toc.includes('href="#two"'), 'both chapters listed');
});
check('toc: Collapse all at the top of the page keeps the top level visible', async () => {
  const { htmlPath } = render(SIDE_MD);
  const page = await openPage(htmlPath);
  await page.click('#toc-collapse-all');
  await new Promise((r) => setTimeout(r, 150));
  const visible = await page.$$eval('.toc > .toc-list > li > .toc-row > a, .toc > .toc-list > li > a', (as) => as.filter((a) => a.getBoundingClientRect().height > 0).length);
  await page.close();
  assert.strictEqual(visible, 2, 'both top-level sections still visible');
});
check('toc: top-level rows are not bold until on the active path', async () => {
  const { htmlPath } = render(SIDE_MD);
  const page = await openPage(htmlPath);
  const w = await page.$eval('.toc a[href="#2-beta"]', (a) => getComputedStyle(a).fontWeight);
  await page.close();
  assert.strictEqual(w, '400');
});

// ── Task 9: mobile ─────────────────────────────────────────────────────────
const LONG_MD = ['# Doc', '', '## 1. Alpha', '', ...Array(40).fill('Filler paragraph for scrolling.\n'), '## 2. Beta', '', ...Array(40).fill('More filler text here.\n'), ''];
check('mobile: 44px bar holds the menu button and the current section title', async () => {
  const { htmlPath } = render(LONG_MD);
  const page = await openPage(htmlPath, 390, 844);
  const top = await page.evaluate(() => { const b = document.getElementById('mobile-bar'); const r = b.getBoundingClientRect(); return { h: r.height, y: r.top, pos: getComputedStyle(b).position, hasToggle: !!b.querySelector('#sidebar-toggle'), title: document.getElementById('mobile-bar-title').textContent }; });
  await page.evaluate(() => window.scrollTo(0, document.getElementById('2-beta').getBoundingClientRect().top + scrollY - 50));
  await new Promise((r) => setTimeout(r, 400));
  const later = await page.$eval('#mobile-bar-title', (t) => t.textContent);
  await page.close();
  assert.deepStrictEqual({ h: top.h, y: top.y, pos: top.pos, hasToggle: top.hasToggle }, { h: 44, y: 0, pos: 'fixed', hasToggle: true });
  assert.strictEqual(top.title, 'Doc');
  assert.strictEqual(later, '2. Beta');
});
check('mobile: drawer opens below the bar and only casts a shadow while open', async () => {
  const { htmlPath } = render(LONG_MD);
  const page = await openPage(htmlPath, 390, 844);
  const closed = await page.$eval('.reader-sidebar', (s) => getComputedStyle(s).boxShadow);
  await page.click('#sidebar-toggle');
  await new Promise((r) => setTimeout(r, 300));
  const open = await page.$eval('.reader-sidebar', (s) => ({ top: s.getBoundingClientRect().top, shadow: getComputedStyle(s).boxShadow }));
  await page.close();
  assert.strictEqual(closed, 'none', 'no shadow strip at the left edge while closed');
  assert.strictEqual(open.top, 44);
  assert.notStrictEqual(open.shadow, 'none');
});
check('mobile: heading anchors are hidden and a TOC jump lands below the bar', async () => {
  const { htmlPath } = render(LONG_MD);
  const page = await openPage(htmlPath, 390, 844);
  const opacity = await page.$eval('[id="2-beta"] .heading-anchor', (a) => getComputedStyle(a).opacity);
  await page.evaluate(() => { location.hash = '#2-beta'; });
  await new Promise((r) => setTimeout(r, 300));
  const y = await page.$eval('[id="2-beta"]', (h) => h.getBoundingClientRect().top);
  await page.close();
  assert.strictEqual(opacity, '0');
  assert.ok(y >= 44, 'heading below the 44px bar, top=' + y);
});
check('mobile: edit mode hides the reader bar', async () => {
  // The base stylesheet carries one `.mobile-bar { display: none; }` for
  // desktop; edit mode must add a second, unconditional one after the
  // reader's mobile rule (the edit toolbar owns the top of the screen).
  const count = (h) => (h.match(/\.mobile-bar \{ display: none; \}/g) || []).length;
  const { html: edit } = await renderMarkdown(LONG_MD.join('\n'), path.join(tmpDir, 'mb.md'), { editMode: true });
  const { html: read } = await renderMarkdown(LONG_MD.join('\n'), path.join(tmpDir, 'mb.md'), {});
  assert.strictEqual(count(read), 1, 'reader: desktop rule only');
  assert.strictEqual(count(edit), 2, 'edit: desktop rule + edit-mode rule');
});

// ── Task 10: focus ─────────────────────────────────────────────────────────
check('focus: Tab from the search box goes straight to a blue-ringed button', async () => {
  const { htmlPath } = render(SIDE_MD);
  const page = await openPage(htmlPath);
  await page.focus('#doc-search-input');
  await page.keyboard.press('Tab');
  const s = await page.evaluate(() => { const a = document.activeElement; const c = getComputedStyle(a); return { id: a.id, outline: c.outlineStyle + ' ' + c.outlineWidth + ' ' + c.outlineColor }; });
  await page.close();
  assert.strictEqual(s.id, 'toc-expand-all', 'hidden submit and the empty-state clear are skipped');
  assert.strictEqual(s.outline, 'solid 2px rgb(9, 105, 218)');
});
check('focus: TOC header button shows inset ring (no clipping)', async () => {
  const { htmlPath } = render(SIDE_MD);
  const page = await openPage(htmlPath);
  await page.focus('#toc-collapse-all');
  // v3.16.0: the screenshot-mode button sits between Collapse all and the
  // sidebar toggle, so Tab reaches it first; both carry the inset ring.
  for (const id of ['capture-mode-toggle', 'toc-collapse-toggle']) {
    await page.keyboard.press('Tab');
    const s = await page.evaluate(() => { const a = document.activeElement; const c = getComputedStyle(a); return { id: a.id, outline: c.outlineStyle + ' ' + c.outlineWidth + ' ' + c.outlineColor, outlineOffset: c.outlineOffset }; });
    assert.strictEqual(s.id, id);
    assert.strictEqual(s.outline, 'solid 2px rgb(9, 105, 218)', id + ' ring');
    assert.strictEqual(s.outlineOffset, '-2px', id + ' ring is inset');
  }
  await page.close();
});

// ── Final fix wave A: print must not clip table columns ────────────────────
check('print: a wide prose table fits the page and its first column is not sticky', async () => {
  const sent = 'This column carries a long sentence that wraps across several lines in a register description.';
  const rows = ['| Reg | Offset | Access | Reset | Description | Notes |', '|---|---|---|---|---|---|'];
  for (let i = 0; i < 4; i++) rows.push('| R' + i + ' | 0x0' + i + ' | RW | 0 | ' + sent + ' | ' + sent + ' |');
  const { htmlPath } = render(['# Doc', '', ...rows, '']);
  const page = await openPage(htmlPath, 680, 900);
  await page.emulateMediaType('print');
  await new Promise((r) => setTimeout(r, 200));
  const s = await page.evaluate(() => {
    const t = document.querySelector('.content table');
    return { sw: t.scrollWidth, cw: t.clientWidth, pos: getComputedStyle(t.querySelector('tbody td:first-child')).position };
  });
  await page.close();
  assert.ok(s.sw <= s.cw, 'table clips in print: scrollWidth ' + s.sw + ' > clientWidth ' + s.cw);
  assert.strictEqual(s.pos, 'static');
});

// ── Final fix wave C: graphviz labels must fit the metrics they render in ──
check('graphviz: node and edge labels stay inside their shapes', async () => {
  const { htmlPath } = render(['# Doc', '', '\x60\x60\x60dot',
    'digraph G { rankdir=LR; a [shape=box, label="A rather long box node label for the decoder"]; b [shape=box, label="Second long node label here"]; a -> b [label="frame header encoder"]; }',
    '\x60\x60\x60', '']);
  const page = await openPage(htmlPath);
  const r = await page.evaluate(() => {
    const svg = document.querySelector('.graphviz svg');
    const sb = svg.getBoundingClientRect();
    const bad = [];
    svg.querySelectorAll('g.node').forEach((g) => {
      const t = g.querySelector('text').getBoundingClientRect();
      const p = g.querySelector('polygon').getBoundingClientRect();
      if (t.left < p.left - 0.5 || t.right > p.right + 0.5) bad.push('node text ' + Math.round(t.width) + ' in polygon ' + Math.round(p.width));
    });
    let edgeRight = 0;
    svg.querySelectorAll('g.edge text').forEach((t) => { edgeRight = Math.max(edgeRight, t.getBoundingClientRect().right); });
    return { bad, edgeRight, svgRight: sb.right };
  });
  await page.close();
  assert.deepStrictEqual(r.bad, [], 'node text overflows its box');
  assert.ok(r.edgeRight <= r.svgRight + 0.5, 'edge label right ' + r.edgeRight + ' > svg right ' + r.svgRight);
});

// ── Final fix wave E: language detection ───────────────────────────────────
check('lang: a Japanese paragraph is tagged ja', async () => {
  const { html } = render(['# 仕様', '', 'このブロックの送信経路について詳しく説明します。データはクロックごとに転送されます。', '']);
  assert.match(html, /<html lang="ja">/);
});
check('lang: a Korean paragraph is tagged ko', async () => {
  const { html } = render(['# 사양', '', '이 블록의 전송 경로를 자세히 설명합니다. 데이터는 클록마다 전달됩니다.', '']);
  assert.match(html, /<html lang="ko">/);
});
check('lang: one kana in a Chinese document stays zh-Hant', async () => {
  assert.match(render(['# 規格', '', ZH[2] + ' 這個の符號只是個例外。', '']).html, /<html lang="zh-Hant">/);
});
check('lang: Han characters inside a tilde fence are not counted', async () => {
  const { html } = render([...EN, '~~~', '中文中文中文中文中文中文中文中文中文中文中文中文中文中文', '~~~', '']);
  assert.match(html, /<html lang="en">/);
});

// ── Final fix wave E: a heading-less document has no mobile bar ───────────
check('mobile: a document with no headings has no bar and no sideways scroll', async () => {
  const { html, htmlPath } = render(['Just a paragraph of prose with no heading at all.', '', 'Another one.', '']);
  assert.ok(!/<div class="mobile-bar"/.test(html) && !/<header class="mobile-bar"/.test(html) && !/class="mobile-bar"/.test(html), 'bar element is emitted');
  const page = await openPage(htmlPath, 390, 844);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await page.close();
  assert.ok(over <= 0, 'sideways overflow ' + over);
});

// ── Residual fixes (Ruling 19) ─────────────────────────────────────────────
check('graphviz: a quoted id containing a brace still renders to svg', async () => {
  const { html } = render(['# Doc', '', '\x60\x60\x60dot', 'digraph "a{b" { a -> b }', '\x60\x60\x60', '']);
  assert.ok(/<div class="graphviz"><svg/.test(html), 'no svg; got ' + (html.includes('language-dot') ? 'the <pre> fallback' : 'nothing'));
});
check('graphviz: a brace in a leading comment does not take the injection', async () => {
  const { htmlPath } = render(['# Doc', '', '\x60\x60\x60dot',
    '// note {', 'digraph G { a [shape=box, label="A rather long box node label for the decoder"]; }', '\x60\x60\x60', '']);
  const page = await openPage(htmlPath);
  const r = await page.evaluate(() => {
    const g = document.querySelector('.graphviz svg g.node');
    if (!g) return null;
    const t = g.querySelector('text').getBoundingClientRect();
    const p = g.querySelector('polygon').getBoundingClientRect();
    return { tw: t.width, pw: p.width, inside: t.left >= p.left - 0.5 && t.right <= p.right + 0.5 };
  });
  await page.close();
  assert.ok(r, 'graph rendered');
  assert.ok(r.inside, 'text ' + r.tw + ' overflows polygon ' + r.pw);
});
const ZHLONG = '這一段是很長很長的中文說明文字，描述傳送路徑如何把每一個資料拍轉送出去並且保持旁帶訊號對齊。';
const ENWORDS = 'Notes about the block and the transmit path of the design are kept in English here.';
check('lang: an inline mention of the tilde fence is not a fence', async () => {
  assert.match(render(['# Doc', '', ENWORDS + ' Use \x60~~~\x60 ' + ZHLONG + ZHLONG + ' to close with \x60~~~\x60 again.', '']).html, /<html lang="zh-Hant">/);
});
check('lang: a longer tilde fence is not closed by a shorter ~~~ line', async () => {
  assert.match(render(['# Doc', '', ENWORDS, '', '~~~~', 'code', '~~~', 'more code', '~~~~', '', ZHLONG + ZHLONG, '', '~~~', 'plain code', '~~~', '']).html, /<html lang="zh-Hant">/);
});
check('lang: ~~~ in the middle of prose is not a fence', async () => {
  assert.match(render(['# Doc', '', ENWORDS + ' The ~~~ marker ' + ZHLONG + ZHLONG + ' The ~~~ marker ends.', '']).html, /<html lang="zh-Hant">/);
});
check('mobile: a document with no headings has no top band reserved for the bar', async () => {
  const { htmlPath } = render(['Just a paragraph of prose with no heading at all.', '', 'Another one.', '']);
  const page = await openPage(htmlPath, 390, 844);
  const top = await page.evaluate(() => document.querySelector('.content p').getBoundingClientRect().top + window.scrollY);
  await page.close();
  // 24px base page padding + the paragraph's own 15px margin = 39; with the
  // bar's 60px band it was 75. (The brief's 24 is below what the base layout
  // alone produces, so the bound is 40.)
  assert.ok(top <= 40, 'first paragraph top ' + top + 'px');
});
check('mobile: a document with headings keeps the 60px band under the bar', async () => {
  const { htmlPath } = render(SIDE_MD);
  const page = await openPage(htmlPath, 390, 844);
  const pad = await page.evaluate(() => getComputedStyle(document.querySelector('.page-layout')).paddingTop);
  await page.close();
  assert.strictEqual(pad, '60px');
});

// ── Cursors Windows actually draws (v3.8.1) ───────────────────────────────
// Chromium-based browsers on Windows (Edge, Chrome) draw ten CSS cursors from
// bitmaps bundled in the browser instead of asking Windows: col-resize,
// row-resize, grab, grabbing, zoom-in, zoom-out, cell, alias, copy,
// vertical-text (ui/base/cursor/cursor_loader_win.cc returns
// MAKEINTRESOURCE(IDC_...) for exactly those). They ignore the user's pointer
// size and colour settings, so a user with large coloured accessibility
// cursors gets a small white one on a white page — exactly where md2doc asks
// for a drag or a zoom. Every other keyword maps to a system cursor
// (ew-resize → IDC_SIZEWE, move → IDC_SIZEALL, pointer → IDC_HAND) and follows
// those settings. This scan covers states a click test cannot reach cheaply
// (mid-drag classes, edit mode).
const BITMAP_CURSORS = ['col-resize', 'row-resize', 'grab', 'grabbing', 'zoom-in', 'zoom-out', 'cell', 'alias', 'copy', 'vertical-text'];
check('cursor: no source sets a cursor Windows draws from a browser bitmap', async () => {
  const lib = path.join(__dirname, '..', 'lib');
  const files = [path.join(lib, 'md2doc.js')].concat(
    fs.readdirSync(path.join(lib, 'editor')).filter((f) => f.endsWith('.js')).map((f) => path.join(lib, 'editor', f)),
    fs.readdirSync(path.join(lib, 'theme')).filter((f) => f.endsWith('.js')).map((f) => path.join(lib, 'theme', f)));
  const re = new RegExp('cursor\\s*[:=]\\s*[\'"]?(' + BITMAP_CURSORS.join('|') + ')\\b', 'g');
  const hits = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    const lines = src.split('\n');
    for (let m; (m = re.exec(src));) {
      const n = src.slice(0, m.index).split('\n').length;
      // Prose in a comment may name these keywords; a declaration never starts a comment line.
      if (/^\s*(\/\/|\*|\/\*)/.test(lines[n - 1])) continue;
      hits.push(path.basename(f) + ':' + n + ' ' + m[1]);
    }
  }
  assert.deepStrictEqual(hits, []);
  assert.ok(files.some((f) => f.endsWith(path.join('theme', 'runtime.js'))), 'guard: the scan covers lib/theme');
});

// ── v3.9.0 dark mode ───────────────────────────────────────────────────────
// Spec: docs/superpowers/specs/2026-10-02-dark-mode-design.md
const THEME = require('../lib/theme/tokens.js');
const THEME_MD = ['# Theme', '', '**Owner:** QA', '**Version:** 1', '', '## 1. Alpha', '',
  'Prose with `inline_code` and a [link](https://example.com) and zebrafinch.', '',
  '| Signal | Dir | Description |', '|---|---|---|', '| `rcv_v` | In | Verify indicator after every handshake attempt |', '',
  '> A quote.', '', '\x60\x60\x60mermaid', 'graph LR', '  A[Start] --> B[End]', '\x60\x60\x60', '',
  '\x60\x60\x60dot', 'digraph { node [shape=box, style=filled, fillcolor="#90caf9"]; a -> b [label="go"]; }', '\x60\x60\x60', '',
  '## 2. Beta', '', 'More zebrafinch text.', ''];

async function computedColours(htmlPath) {
  const page = await openPage(htmlPath);
  await new Promise((r) => setTimeout(r, 2500));
  const out = await page.evaluate(() => {
    const props = ['color', 'backgroundColor', 'borderTopColor', 'borderBottomColor', 'borderLeftColor', 'outlineColor', 'fill', 'stroke'];
    return [...document.querySelectorAll('body *')]
      .filter((e) => !e.closest('#md2doc-theme-toggle') && !/^(SCRIPT|STYLE)$/.test(e.tagName))
      .map((e) => { const c = getComputedStyle(e); return e.tagName + ' ' + props.map((p) => c[p]).join('|'); });
  });
  await page.close();
  return out;
}

check('theme: light rendering is identical with and without the theme post-pass', async () => {
  const src = path.join(tmpDir, 'lock.md');
  const md = THEME_MD.join('\n');
  const themed = await renderMarkdown(md, src, {});
  const plain = await renderMarkdown(md, src, { noTheme: true });
  assert.notStrictEqual(themed.html, plain.html, 'guard: the post-pass changed the HTML');
  assert.match(themed.html, /var\(--md-bg\)/, 'guard: literals were rewritten');
  const a = path.join(tmpDir, 'lock-themed.html'); fs.writeFileSync(a, themed.html);
  const b = path.join(tmpDir, 'lock-plain.html'); fs.writeFileSync(b, plain.html);
  const [ca, cb] = [await computedColours(a), await computedColours(b)];
  assert.strictEqual(ca.length, cb.length, 'same element count');
  const diff = ca.map((v, i) => (v === cb[i] ? null : i + ': ' + cb[i] + '  ->  ' + v)).filter(Boolean);
  assert.deepStrictEqual(diff.slice(0, 5), [], diff.length + ' element(s) changed colour in light');
});
check('theme: edit mode output carries the theme (v3.10.0)', async () => {
  const src = path.join(tmpDir, 'edit-theme.md');
  const { html } = await renderMarkdown(THEME_MD.join('\n'), src, { editMode: true });
  for (const s of ['md2doc-theme-toggle', '--md-bg', '--md-ed-chrome', 'md2doc-theme-data']) {
    assert.ok(html.includes(s), 'edit HTML lacks ' + s);
  }
});
check('theme: the early script runs before any stylesheet and only sets dark', async () => {
  const { html } = render(THEME_MD);
  const early = html.indexOf("localStorage.getItem('md2doc-theme')");
  assert.ok(early > -1 && early < html.indexOf('<style'), 'early script precedes the first <style>');
  assert.ok(early > html.indexOf('<head>'), 'inside <head>');
  const script = html.slice(html.lastIndexOf('<script>', early), html.indexOf('</script>', early));
  assert.ok(/==='dark'/.test(script), 'compares the stored value to dark');
  const sets = script.match(/setAttribute\([^)]*\)/g) || [];
  assert.deepStrictEqual(sets, ["setAttribute('data-md2doc-theme','dark')"], 'only ever sets the dark attribute');
  assert.ok(!/removeAttribute|classList|\.style/.test(script), 'does nothing else to the page');
});
check('theme: every reader and editor colour literal is either a token or on the keep list', async () => {
  // The theme block (themeCss) is appended inside this <style>; its literals ARE the
  // token table, so the scan stops at its marker comment (the reader page has no comments:
  // at its :root) and covers only the rewritten CSS.
  // v3.10.0: edit mode is themed too, so the edit page is scanned as well, and in
  // .ed- rules every rgba() must be a var() role or on KEEP_RGBA.
  const scan = (html) => {
    const s = html.indexOf('<style>', html.indexOf('</title>'));
    const comment = html.indexOf('/* v3.9.0 dark mode', s);
    const marker = comment > s ? comment : html.indexOf(':root { --md-bg:', s);
    assert.ok(marker > s, 'theme block marker present');
    const css = html.slice(s, marker);
    let sel = ''; const hex = new Set(); const rgba = new Set();
    for (const line of css.split('\n')) {
      const b = line.indexOf('{'); if (b !== -1) sel = line.slice(0, b);
      if (/^\s*(\/\*|\*)/.test(line) || /(^|[\s,>+~(])\.lightbox/.test(sel)) continue;
      for (const m of line.match(/#[0-9a-fA-F]{3,6}\b/g) || []) hex.add(m.toLowerCase());
      if (/(^|[\s,>+~(])(html\.ed-|\.ed-)/.test(sel)) {
        for (const m of line.match(/rgba?\([^)]*\)/g) || []) rgba.add(m.replace(/\s+/g, ''));
      }
    }
    return { hex, rgba };
  };
  const reader = scan(render(THEME_MD).html);
  const src = path.join(tmpDir, 'edit-allow.md');
  const edit = scan((await renderMarkdown(THEME_MD.join('\n'), src, { editMode: true })).html);
  const extraHex = [...new Set([...reader.hex, ...edit.hex])].filter((l) => !THEME.KEEP_LITERALS.includes(l));
  assert.deepStrictEqual(extraHex, [], 'add these to THEME_TOKENS or KEEP_LITERALS in lib/theme/tokens.js');
  const extraRgba = [...edit.rgba].filter((l) => !THEME.KEEP_RGBA.includes(l));
  assert.deepStrictEqual(extraRgba, [], 'editor rgba must be a var() role or listed in KEEP_RGBA');
  assert.ok(reader.hex.has('#000'), 'guard: the scan sees the TOC mask literal');
  assert.ok(edit.hex.size > 0 || edit.rgba.size > 0, 'guard: the edit scan saw editor CSS');
});
check('theme: print is light even with the dark attribute set', async () => {
  const { htmlPath } = render(THEME_MD);
  const page = await openPage(htmlPath);
  await page.evaluate(() => document.documentElement.setAttribute('data-md2doc-theme', 'dark'));
  const screenBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.emulateMediaType('print');
  const r = await page.evaluate(() => ({ bg: getComputedStyle(document.body).backgroundColor, toggle: getComputedStyle(document.getElementById('md2doc-theme-toggle')).display }));
  await page.close();
  assert.strictEqual(screenBg, 'rgb(27, 27, 29)', 'guard: dark on screen');
  assert.deepStrictEqual(r, { bg: 'rgb(255, 255, 255)', toggle: 'none' });
});
check('theme: mermaid light variables match the init md2doc ships', async () => {
  // v3.21: the reader no longer ships a mermaid init (it is drawn at render
  // time with MERMAID_LIGHT_VARS); the edit page's init hook still does.
  const { html } = await renderMarkdown(THEME_MD.join('\n'), path.join(tmpDir, 'mvars.md'), { editMode: true });
  const m = html.match(/themeVariables: (\{[^}]*\})/);
  assert.ok(m, 'mermaid init present');
  const shipped = Function('return ' + m[1])();
  assert.deepStrictEqual(shipped, THEME.MERMAID_LIGHT_VARS);
  const data = JSON.parse(html.match(/<script id="md2doc-theme-data" type="application\/json">([^<]*)<\/script>/)[1]);
  assert.deepStrictEqual(data, { mermaidLight: THEME.MERMAID_LIGHT_VARS, mermaidDark: THEME.MERMAID_DARK_VARS });
});
check('theme: the inlined runtime cannot close its own script tag', async () => {
  const src = fs.readFileSync(path.join(REPO, 'lib', 'theme', 'runtime.js'), 'utf8');
  assert.ok(!/<\/script/i.test(src));
});

// ── run ──
(async () => {
  const only = process.argv[2];
  browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] });
  let failed = 0;
  let ran = 0;
  try {
    for (const c of checks) {
      if (only && !c.name.includes(only)) continue;
      ran++;
      try {
        await c.fn();
        console.log('ok   ' + c.name);
      } catch (e) {
        failed++;
        console.log('FAIL ' + c.name + '\n     ' + (e && e.message));
      }
    }
  } finally {
    await browser.close();
  }
  if (!ran) { console.error('no check matched ' + JSON.stringify(only)); process.exit(1); }
  if (failed) { console.error(failed + ' of ' + ran + ' check(s) failed'); process.exit(1); }
  console.log('reader-design: ' + ran + ' checks passed');
})();
