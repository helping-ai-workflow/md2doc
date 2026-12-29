#!/usr/bin/env node
'use strict';

// slimReaderPage (lib/theme/tokens.js): the file a reader is handed carries no edit-page rule and no
// developer comment, and is otherwise the page it was: the same programs, the same
// rules for every element, the same pixels.

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const esbuild = require('esbuild');
const puppeteer = require('puppeteer');

// lib/md2doc.js takes slimReaderPage when it loads: keep what it is given.
const slim = require('../lib/theme/tokens');
const real = slim.slimReaderPage;
let raw = null;
let calls = 0;
slim.slimReaderPage = (html) => { raw = html; calls++; return real(html); };
const { renderMarkdown } = require('../lib/md2doc');

const DOC = [
  '# Slim', '', '<!-- Reader runtime -->', '', 'Text with `code`, a [link](https://example.com) and a note[^1].', '',
  '> [!NOTE]', '> callout', '', '- [ ] task', '- item', '  - nested', '', '1. one', '2. two', '',
  '| Clock Domain | v |', '|---|---|', '| `clk_a` | 1 |', '',
  '```css', '/* kept: the document\'s own comment */', '.ed-kept { color: red; }', '```', '',
  '```js', '// kept too', 'const a = 1;', '```', '', '## Second', '', '[^1]: the note', '',
].join('\n');

const scripts = (html) => [...html.matchAll(/<script(?: type="text\/javascript")?>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const style = (html) => html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>'));
const minify = (js) => esbuild.transformSync(js, { minify: true, legalComments: 'none' }).code;

(async () => {
  const empty = (await renderMarkdown('x\n', path.join(__dirname, 'slim.md'))).html;
  assert.ok(Buffer.byteLength(empty) < 200 * 1024, 'an empty document is under 200 KB: ' + Buffer.byteLength(empty));

  const out = (await renderMarkdown(DOC, path.join(__dirname, 'slim.md'))).html;
  const before = raw;
  assert.ok(!style(out).includes('/*'), 'no comment in the stylesheet');
  assert.ok(!/\.ed-|\[data-ed-/.test(style(out).replace(/:not\([^)]*\)/g, '')), 'no edit-page rule in the stylesheet');
  const defined = new Set([...style(out).matchAll(/(--md-[\w-]+):/g)].map((m) => m[1]));
  for (const m of out.matchAll(/var\((--md-[\w-]+)\)/g)) assert.ok(defined.has(m[1]), m[1] + ' is used and still defined');
  console.log('reader-slim: no edit-page rule or comment, empty document ' + Buffer.byteLength(empty) + ' bytes OK');

  const was = scripts(before);
  const now = scripts(out);
  assert.strictEqual(now.length, was.length, 'the same number of scripts');
  was.forEach((js, i) => assert.ok(minify(now[i]) === minify(js), 'script ' + i + ' is the same program without its comments'));
  assert.ok(now.join('').length < was.join('').length * 0.8, 'the scripts lost their comments');
  assert.ok(out.includes('kept: the document') && out.includes('.ed-kept') && out.includes('// kept too'), 'the document\'s own text is whole');
  console.log('reader-slim: scripts are the same programs OK');

  assert.ok(slim.editorOnly('.content .ed-block > p') && slim.editorOnly(':is(.ed-a, .ed-b) p'));
  assert.ok(!slim.editorOnly('.content p:not(.ed-x)') && !slim.editorOnly(':is(.ed-a, .b) p') && !slim.editorOnly('.content .shaded-x'));
  assert.strictEqual(slim.slimCss('a, .ed-b { x: "/* ; } */" } @media print { .ed-c { y: 1 } } @import "z";').trim().replace(/\s+/g, ' '),
    'a { x: "/* ; } */" } @import "z";');

  calls = 0;
  const edit = (await renderMarkdown(DOC, path.join(__dirname, 'slim.md'), { editMode: true })).html;
  assert.ok(calls === 0 && /\.ed-block/.test(style(edit)) && style(edit).includes('/*'), 'the edit page is not touched');
  console.log('reader-slim: selectors, and the edit page untouched OK');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-slim-'));
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
  try {
    const files = { before, after: out };
    for (const k of Object.keys(files)) fs.writeFileSync(path.join(dir, k + '.html'), files[k]);
    const open = async (k, view) => {
      const page = await browser.newPage();
      await page.setViewport(view.size);
      await page.evaluateOnNewDocument((t) => { try { localStorage.setItem('md2doc-theme', t); } catch (_) { /* none */ } }, view.theme);
      await page.goto('file://' + path.join(dir, k + '.html'));
      if (view.print) await page.emulateMediaType('print');
      return page;
    };
    // Every rule the reader page had is there, in its order, but for those that
    // match nothing without an element of the edit page.
    const rulesOf = async (k) => {
      const page = await open(k, { size: { width: 1280, height: 900 }, theme: 'light' });
      const list = await page.evaluate(() => {
        const all = [];
        const walk = (rules, at) => { for (const r of rules) { if (r.cssRules && !r.selectorText && !/^@(-webkit-)?keyframes/.test(r.cssText)) walk(r.cssRules, at + r.conditionText + ' | '); else all.push([at, r.selectorText || '', r.selectorText ? r.style.cssText : r.cssText]); } };
        walk(document.querySelector('style').sheet.cssRules, '');
        return all;
      });
      await page.close();
      return list;
    };
    const branches = (sel) => { const p = []; let d = 0; let s = ''; for (const c of sel) { if (c === '(') d++; if (c === ')') d--; if (c === ',' && !d) { p.push(s.trim()); s = ''; } else s += c; } return p.concat(s.trim()); };
    const colours = (css) => css.replace(/--md-(?:ed|wave)-[\w-]+: ?[^;]*; ?/g, '').trim();
    const flat = (list) => list.map(([at, sel, css]) => {
      const kept = branches(sel).filter((s) => !/\.ed-|\[data-ed-/.test(s.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '')));
      return !kept.length || /^@(-webkit-)?keyframes ed-/.test(css) ? null : at + kept.join(', ') + ' {' + colours(css) + '}';
    }).filter(Boolean);
    const a = flat(await rulesOf('before'));
    const b = flat(await rulesOf('after'));
    assert.ok(a.length > 200, 'guard: the stylesheet was read (' + a.length + ')');
    assert.deepStrictEqual(b, a, 'every reader rule is kept, in order');
    console.log('reader-slim: ' + a.length + ' reader rules kept in order OK');

    const desk = { width: 1280, height: 900 };
    const phone = { width: 390, height: 844, isMobile: true, hasTouch: true };
    const views = [
      { name: 'light', size: desk, theme: 'light' }, { name: 'dark', size: desk, theme: 'dark' },
      { name: 'phone', size: phone, theme: 'light' }, { name: 'print', size: desk, theme: 'light', print: true },
    ];
    for (const view of views) {
      // One page can paint its left edge two ways from one shot to the next
      // (measured: the untouched page against itself), so a few shots may be needed.
      const seen = { before: new Set(), after: new Set() };
      let same = false;
      for (let n = 0; n < 4 && !same; n++) {
        for (const k of ['before', 'after']) {
          const page = await open(k, view);
          await page.evaluate(() => document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 400))));
          seen[k].add(Buffer.from(await page.screenshot({ fullPage: true })).toString('base64'));
          await page.close();
        }
        same = [...seen.before].some((s) => seen.after.has(s));
      }
      assert.ok(same, view.name + ': the page is the same pixel for pixel');
    }
    console.log('reader-slim: light, dark, phone and print are the same pixels OK');
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('md2doc reader-slim test passed');
})().catch((err) => { console.error(err); process.exit(1); });
