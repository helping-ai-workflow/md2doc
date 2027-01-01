#!/usr/bin/env node
'use strict';

// Reader click-through checks: every interactive control of the reading view,
// clicked for real in Chromium and WebKit (the engine of iPhone Safari / Files /
// LINE previews) at a desktop (1440x900) and a phone (390x844) viewport.
// Geometry and state come from the DOM, never from screenshots, so fonts and CI
// machines do not move the thresholds. Modelled on tripwork's tests_browser/.
//
// Run:   npm run test:browser          (after: npx playwright install chromium webkit)
// One engine:  MD2DOC_ENGINES=webkit node test/reader-click.test.js
// A subset:    node test/reader-click.test.js "phone:"

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');
const playwright = require('playwright');
const shard = require('./tools/shard.js');

const REPO = path.resolve(__dirname, '..');
const LIB = path.join(REPO, 'lib', 'md2doc.js');
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
// v3.19.0 (issue 92): the desktop TOC marks the active row with a blue left edge and blue text, no fill.
const ACTIVE = { color: 'rgb(9, 105, 218)', bg: 'rgba(0, 0, 0, 0)' };
const HIT_BG = 'rgb(255, 245, 194)';
const RING = 'solid 2px rgb(9, 105, 218)';

// ── Fixture: shaped like a real spec (metadata block, numbered sections with
// children, a long title, a wide table, a diagram, a searchable word) ──────────
function filler(s, n) {
  return Array.from({ length: n }, (_, i) =>
    ('Paragraph ' + i + ' of section ' + s + '. The transmit path forwards each beat and keeps the sideband aligned. ').repeat(3)
  ).join('\n\n');
}
const md = ['# Reader Fixture Spec', '', '**Document Type:** Module spec', '**Version:** 0.1', '**Owner:** QA', ''];
for (let s = 1; s <= 8; s++) {
  md.push('## ' + s + '. Section ' + s, '', filler(s, 4), '');
  if (s === 5 || s === 7) md.push('The zebrafinch handshake is defined here.', '');
  md.push('### ' + s + '.1 Child of ' + s, '', filler(s + '.1', 3), '');
  if (s === 3) md.push('### 3.3 A deliberately long subsection title that overflows the sidebar width by a wide margin', '', filler('3.3', 2), '');
  if (s === 4) {
    md.push('| Signal | Dir | Width | Clock | Description |', '|---|---|---|---|---|');
    for (const sig of ['rg_verify_status[2:0]', 'rcv_v', 'rcv_r', 'rg_preempt_active']) {
      md.push('| `' + sig + '` | Out | 3 | `clk_tx` | Verify state reported to the host after every handshake attempt, including retries and the final verdict |');
    }
    md.push('');
  }
  // The last section needs room to scroll to the top, or a TOC jump to it cannot land there.
  if (s === 8) md.push(filler('8.tail', 14), '');
  if (s === 6) md.push('\x60\x60\x60dot', 'digraph { a -> b [label="go"]; }', '\x60\x60\x60', '');
}
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-click-'));
const mdPath = path.join(tmpDir, 'fixture.md');
const htmlPath = path.join(tmpDir, 'fixture.html');
fs.writeFileSync(mdPath, md.join('\n'), 'utf8');
const run = spawnSync(process.execPath, [LIB, mdPath, htmlPath], { cwd: REPO, encoding: 'utf8' });
assert.strictEqual(run.status, 0, 'fixture renders: ' + run.stderr);
const URL = 'file://' + htmlPath;

// ── Wide fixture (v3.16.1): a coverage report shaped like the one a FireShot
// capture lost columns of — a per-file table a little wider than the reading
// column, one far wider than any screen, and a code line longer than both ────
const wideMd = ['# Coverage Report: tx_test_top', '', '## Per-File Summary', '',
  '| File | Line Total | Line Covered | Line Uncovered | Line % | Toggle Total | Toggle Covered | Toggle Uncovered | Toggle % | Status |',
  '|------|-----------:|-------------:|---------------:|-------:|-------------:|---------------:|-----------------:|---------:|--------|'];
for (let i = 0; i < 40; i++) wideMd.push('| RT_axis_chk_generator_' + i + '.sv | 13 | 5 | 8 | 38.5% | 457 | 216 | 241 | 47.3% | WARN |');
wideMd.push('', filler('w', 2), '', '## Uncovered Lines', '',
  '| ' + Array.from({ length: 14 }, (_, i) => 'Column ' + i).join(' | ') + ' |', '|' + '---|'.repeat(14));
for (let i = 0; i < 6; i++) wideMd.push('| ' + Array.from({ length: 14 }, (_, j) => '`rg_' + i + '_status_word_' + j + '`').join(' | ') + ' |');
wideMd.push('', '\x60\x60\x60', 'assign r = ' + Array.from({ length: 30 }, (_, i) => 'input_data[IDXW-' + i + ']').join(' ^ ') + ';', '\x60\x60\x60', '', filler('w2', 6), '');
const wideMdPath = path.join(tmpDir, 'wide.md');
const wideHtmlPath = path.join(tmpDir, 'wide.html');
fs.writeFileSync(wideMdPath, wideMd.join('\n'), 'utf8');
const wideRun = spawnSync(process.execPath, [LIB, wideMdPath, wideHtmlPath], { cwd: REPO, encoding: 'utf8' });
assert.strictEqual(wideRun.status, 0, 'wide fixture renders: ' + wideRun.stderr);
const WIDE_URL = 'file://' + wideHtmlPath;

// ── Theme fixture (v3.9.0): every diagram kind plus an image ───────────────
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
fs.writeFileSync(path.join(tmpDir, 'dot.png'), Buffer.from(PNG_1PX, 'base64'));
const themeMd = ['# Theme Fixture', '', '## 1. Alpha', '', 'Prose with `inline_code`, a [link](https://example.com) and zebrafinch.', '',
  '![dot](dot.png)', '',
  '\x60\x60\x60mermaid', 'graph LR', '  A[Start] --> B[End]', '\x60\x60\x60', '',
  '\x60\x60\x60dot', 'digraph { node [shape=box, style=filled, fillcolor="#90caf9"]; a -> b [label="go"]; }', '\x60\x60\x60', '',
  '\x60\x60\x60wavedrom', '{ "signal": [ { "name": "clk", "wave": "p...." }, { "name": "d", "wave": "x3.4x", "data": ["A", "B"] } ] }', '\x60\x60\x60', '',
  '## 2. Beta', '', filler(2, 6), ''];
const themeMdPath = path.join(tmpDir, 'theme.md');
const themeHtmlPath = path.join(tmpDir, 'theme.html');
fs.writeFileSync(themeMdPath, themeMd.join('\n'), 'utf8');
const themeRun = spawnSync(process.execPath, [LIB, themeMdPath, themeHtmlPath], { cwd: REPO, encoding: 'utf8' });
assert.strictEqual(themeRun.status, 0, 'theme fixture renders: ' + themeRun.stderr);
const THEME_URL = 'file://' + themeHtmlPath;
// v3.39.0: a figure with a caption, for the dark plate's gap.
const figMdPath = path.join(tmpDir, 'figure.md');
const figHtmlPath = path.join(tmpDir, 'figure.html');
fs.writeFileSync(figMdPath, '# Figure\n\nText.\n\n![dot](dot.png "圖 1：caption under the plate")\n\nMore.\n', 'utf8');
const figRun = spawnSync(process.execPath, [LIB, figMdPath, figHtmlPath], { cwd: REPO, encoding: 'utf8' });
assert.strictEqual(figRun.status, 0, 'figure fixture renders: ' + figRun.stderr);
const FIG_URL = 'file://' + figHtmlPath;
// The same document with Mermaid drawn by the page itself, the path a render
// without Chromium still takes (bakeMermaidHtml falls back to it): the checks
// that spy on the in-page engine run against this one, since a reader drawn at
// render time carries no engine to spy on.
const themeLiveHtmlPath = path.join(tmpDir, 'theme-live.html');
const themeLiveRun = spawnSync(process.execPath, [LIB, themeMdPath, themeLiveHtmlPath], { cwd: REPO, encoding: 'utf8',
  env: Object.assign({}, process.env, { PUPPETEER_EXECUTABLE_PATH: path.join(tmpDir, 'no-such-browser') }) });
assert.strictEqual(themeLiveRun.status, 0, 'live theme fixture renders: ' + themeLiveRun.stderr);
assert.ok(/data-md2doc-diagram-engine="mermaid"/.test(fs.readFileSync(themeLiveHtmlPath, 'utf8')), 'guard: the live theme fixture draws mermaid in the page');
const THEME_LIVE_URL = 'file://' + themeLiveHtmlPath;
const plainMdPath = path.join(tmpDir, 'plain.md');
const plainHtmlPath = path.join(tmpDir, 'plain.html');
fs.writeFileSync(plainMdPath, 'Just a paragraph with no heading and no diagram.\n', 'utf8');
assert.strictEqual(spawnSync(process.execPath, [LIB, plainMdPath, plainHtmlPath], { cwd: REPO, encoding: 'utf8' }).status, 0);
const PLAIN_URL = 'file://' + plainHtmlPath;
// Per-check fixtures live in their own files so the shared theme fixture stays unchanged.
function fixtureUrl(name, mdLines, env) {
  const mdFile = path.join(tmpDir, name + '.md');
  const htmlFile = path.join(tmpDir, name + '.html');
  fs.writeFileSync(mdFile, mdLines.join('\n'), 'utf8');
  const r = spawnSync(process.execPath, [LIB, mdFile, htmlFile], { cwd: REPO, encoding: 'utf8',
    env: env ? Object.assign({}, process.env, env) : process.env });
  assert.strictEqual(r.status, 0, name + ' renders: ' + r.stderr);
  return 'file://' + htmlFile;
}

// ── Follow-up fixture (v3.13.1): the main fixture's shape, plus phrases that
// cross text nodes (a heading's number span, inline code, a soft line break,
// bold) and three short trailing sections ─────────────────────────────────────
const FOLLOWUP_MD = ['# Reader Fixture Spec', ''];
for (let s = 1; s <= 8; s++) {
  FOLLOWUP_MD.push('## ' + s + '. Section ' + s, '', filler(s, 4), '');
  if (s === 5) FOLLOWUP_MD.push('The zebrafinch handshake is defined here.', '');
  FOLLOWUP_MD.push('### ' + s + '.1 Child of ' + s, '', filler(s + '.1', 3), '');
  if (s === 4) {
    FOLLOWUP_MD.push('### 4.2 Assumptions', '', 'The link partner keeps its clock.', '');
    FOLLOWUP_MD.push('A `rcv_v` beat crosses an inline code boundary.', '');
    FOLLOWUP_MD.push('alpha line', 'bravo line wraps by a soft break.', '');
    FOLLOWUP_MD.push('Words **bold kiwi** run on.', '');
  }
}
FOLLOWUP_MD.push('## 9. Short nine', '', 'One line.', '', '## 10. Short ten', '', 'One line.', '', '## 11. Short eleven', '', 'One line.', '');
const FOLLOWUP_URL = fixtureUrl('followup', FOLLOWUP_MD);
// Search across nodes, its own file so FOLLOWUP_MD stays as Tasks 11–13 expect:
// a phrase whose only separator is a whitespace-only text node between two
// inline elements, and one multi-node phrase found in two different sections.
const SEARCH_NODES_URL = fixtureUrl('search-nodes', [
  '# Search Nodes', '',
  '## 1. First', '', filler(1, 2), '',
  'Run **bold** *italic* here.', '',
  'The `tx_ready` flag rises.', '',
  '## 2. Second', '', filler(2, 6), '',
  'Later the `tx_ready` flag falls.', '',
  '## 3. Third', '', filler(3, 6), '',
]);
// T9b: the shapes whose text the results list and the in-text marks used to
// read differently — inline and display math (list: TeX; DOM: MathML + glyphs),
// a fenced code block (never indexed) and a hard break (words fused).
const SECTION_TEXT_URL = fixtureUrl('section-text', [
  '# Section Text', '',
  '## 1. Shapes', '', filler(1, 2), '',
  'Inline math $x^2 + y$ inside sentence.', '',
  '$$', 'E = mc^2', '$$', '',
  '> quoted line inside blockquote.', '',
  '\x60\x60\x60js', 'const codeblock = 42; // code comment words', '\x60\x60\x60', '',
  'Para after code block.', '',
  '\x60\x60\x60math', '\\alpha + \\beta', '\x60\x60\x60', '',
  'hard line one  ', 'hard line two after a br.', '',
  // Fix round 1: a list item's text after its block child (a code block, a
  // nested list) is indexed where it reads, not ahead of the child.
  '- alpha item', '  \x60\x60\x60', '  codeline inside', '  \x60\x60\x60', '  after code tail', '',
  'Between lists.', '',
  '- loose first', '', '  - nested bee', '', '  loose tail words', '',
  '## 2. Next', '', filler(2, 6), '',
]);

// ── Helpers ─────────────────────────────────────────────────────────────────
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Deterministic waits (batch 1) ──
// A check waits for the state its assertion needs, never for a fixed time: a
// fixed sleep is too long on an idle machine and too short on a loaded runner.
// Three helpers cover every wait in this file; a bare `wait(N)` is left only
// where the time itself is under test ("nothing happens within N ms"), and
// says so. None of them throws on its own: each returns once its condition
// holds or its bound has passed, and the assertion after it reads the real
// value, so a wrong expectation prints what the page showed, not "Timeout".
//
// settle(page): the page is still. Read once a frame, inside
// requestAnimationFrame (see sidebarSettled for why never outside one), until
// SETTLE_FRAMES frames in a row in which
//   - no animation or transition anywhere in the document is running or
//     pending (an infinite one is ignored: it never ends),
//   - neither the window nor any element has scrolled (smooth scrolls: a TOC
//     jump's own, the TOC box's ensureTocLinkVisible),
//   - the sidebar carries neither data-toc-hold nor data-toc-anim (the
//     collapse's settle has run and its 220 ms rail-in timer has fired).
// Everything a click, a key, a hover, a resize or a scroll sets off in the
// reader is either synchronous in the event or one of those three. Bounded by
// SETTLE_MS; a page still busy then is noted in the log and the assertion
// after it judges.
const SETTLE_FRAMES = 3;
const SETTLE_MS = 5000;
async function settle(page) {
  const r = await page.evaluate(([frames, ms]) => new Promise((resolve) => {
    const t0 = performance.now();
    const busy = (a) => (a.playState === 'running' || a.pending) &&
      !(a.effect && a.effect.getComputedTiming().endTime === Infinity);
    const sig = () => {
      let s = scrollX + ',' + scrollY;
      const all = document.querySelectorAll('*');
      for (let i = 0; i < all.length; i++) if (all[i].scrollTop || all[i].scrollLeft) s += '|' + i + ':' + all[i].scrollTop + ',' + all[i].scrollLeft;
      return s;
    };
    let last = null;
    let still = 0;
    function poll() {
      const side = document.querySelector('.reader-sidebar');
      const why = document.getAnimations().filter(busy).map((a) => a.transitionProperty || a.animationName || 'animation');
      if (side && side.hasAttribute('data-toc-hold')) why.push('data-toc-hold');
      if (side && side.hasAttribute('data-toc-anim')) why.push('data-toc-anim=' + side.getAttribute('data-toc-anim'));
      const now = sig();
      if (now !== last) why.push('scroll');
      last = now;
      still = why.length ? 0 : still + 1;
      const t = Math.round(performance.now() - t0);
      if (still >= frames) return resolve({ ok: true, t });
      if (t > ms) return resolve({ ok: false, t, why });
      requestAnimationFrame(poll);
    }
    requestAnimationFrame(poll);
  }), [SETTLE_FRAMES, SETTLE_MS]);
  if (!r.ok) console.log('note settle: the page was still busy after ' + r.t + ' ms: ' + r.why.join(', '));
  return r;
}

// until(read, ok): reads `read()` until `ok(value)` holds, or UNTIL_MS has
// passed, and returns the last value read. For state the reader reaches on its
// own clock (a Mermaid redraw on the theme chain, the screenshot toast's 2 s,
// a copy button's reset): the caller asserts on what it gets back, or reads
// again, so a wrong guess fails with the page's actual value.
const UNTIL_MS = 10000;
async function until(read, ok, ms) {
  const t0 = Date.now();
  for (;;) {
    const v = await read();
    if (ok(v) || Date.now() - t0 > (ms || UNTIL_MS)) return v;
    await wait(25); // the poll interval, not a guess at how long the page takes
  }
}

// themeSettled(page): the theme runtime (lib/theme/runtime.js) has finished
// what the last toggle, or the page's load, set off: no diagram still waits
// for its dark recolour (its own test hook, __deferredCount), every Mermaid
// host holds a drawing, and that drawing is the current theme's: in dark the
// dark render (drawDark and the baked swap both mark it data-md2doc-live; a
// source Mermaid cannot draw holds the error box, which has no svg), in
// light none is. Then the page is still (settle).
async function themeSettled(page) {
  const st = await until(() => page.evaluate(() => {
    const dark = document.documentElement.getAttribute('data-md2doc-theme') === 'dark';
    const t = window.md2docTheme;
    const deferred = t && t.__deferredCount ? t.__deferredCount() : 0;
    const wrong = [].filter.call(document.querySelectorAll('.content .mermaid'), (h) => {
      const s = h.querySelector('svg');
      if (!s) return !h.querySelector('.diagram-error');
      if (s.getAttribute('aria-roledescription') === 'error') return false;
      return dark !== s.hasAttribute('data-md2doc-live');
    }).length;
    return { dark, deferred, wrong };
  }), (s) => s.deferred === 0 && s.wrong === 0);
  if (st.deferred || st.wrong) console.log('note themeSettled: still not drawn after ' + UNTIL_MS + ' ms: ' + JSON.stringify(st));
  await settle(page);
}

// toastGone(page): screenshot mode's toast removes itself on its own 2 s
// timer (setCaptureMode, so a capture tool's slices never show it): wait
// for it to go, then for the page to be still.
async function toastGone(page) {
  await until(() => page.evaluate(() => !!document.querySelector('.capture-toast')), (there) => !there);
  await settle(page);
}

// wheelAt(page, dx, dy): a real wheel at the pointer, waited for by the event
// itself: Playwright's mouse.wheel does not wait for the page to handle it, so
// the event is seen by a capture listener on the window first (whatever it
// does to the freeze happens in that dispatch), then the page is let settle
// (the scroll it may start).
async function wheelAt(page, dx, dy) {
  await page.evaluate(() => { window.__wheelSeen = 0; window.addEventListener('wheel', () => { window.__wheelSeen++; }, { capture: true, once: true }); });
  await page.mouse.wheel(dx, dy);
  const seen = await until(() => page.evaluate(() => window.__wheelSeen), (n) => n > 0);
  assert.strictEqual(seen, 1, 'the wheel event reached the page');
  await settle(page);
}

// storedIn(page, key, want): a localStorage write of the page has reached the
// browser, so a reload reads it back. Before, a fixed sleep stood between the
// write and the reload; without one, a loaded Chromium (1 run in 5, 5 busy
// loops) reloaded before the write had left the page and read the dark choice
// back as null. Proven from a second page of the same context and origin,
// which reads the stored value afresh, never from the writer's own copy.
async function storedIn(page, key, want) {
  const probe = await page.context().newPage();
  try {
    await probe.goto(page.url(), { waitUntil: 'domcontentloaded' });
    const v = await until(() => probe.evaluate((k) => { try { return localStorage.getItem(k); } catch (e) { return 'storage error: ' + e.message; } }, key), (got) => got === want);
    assert.strictEqual(v, want, 'localStorage ' + key + ' as another page of the origin reads it');
  } finally {
    await probe.close();
  }
}

// loaded(page): after a goto / reload with waitUntil 'load': the fonts the
// page asked for are in (text widths move until then), a page that still
// carries the WaveDrom engine (a fallback render) has had the last of its own
// scheduled draws (load + 1000 ms: a timer of ours with the same timeout,
// started after it, runs after it), the diagrams are drawn in the theme on
// screen, and the page is still.
async function loaded(page) {
  await page.evaluate(() => Promise.all([
    document.fonts ? document.fonts.ready : null,
    document.querySelector('script[data-md2doc-diagram-engine="wavedrom"]') ? new Promise((r) => setTimeout(r, 1000)) : null,
  ]).then(() => null));
  await themeSettled(page);
}

async function overflowX(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}
async function activeRows(page) {
  return page.$$eval('.toc a.is-active', (as) => as.map((a) => ({
    href: a.getAttribute('href'), color: getComputedStyle(a).color, bg: getComputedStyle(a).backgroundColor,
  })));
}
async function topOf(page, id) {
  return page.evaluate((i) => document.getElementById(i).getBoundingClientRect().top, id);
}
async function onScreen(page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.left >= -0.5 && r.top >= -0.5 &&
      r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5;
  }, selector);
}
// The focused element's outline, and every ancestor that clips it.
async function focusRing(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    const cs = getComputedStyle(el);
    const extent = Math.max(0, parseFloat(cs.outlineWidth) + parseFloat(cs.outlineOffset));
    const r = el.getBoundingClientRect();
    const box = { l: r.left - extent, t: r.top - extent, r: r.right + extent, b: r.bottom + extent };
    const clippers = [];
    // Only ancestors on the containing-block chain clip: an absolutely
    // positioned element escapes every non-positioned ancestor's overflow
    // (v3.19.0's sidebar toggle sits in the TOC header's markup but is
    // positioned against the sidebar, above the TOC box).
    let mode = cs.position;
    for (let a = el.parentElement; a; a = a.parentElement) {
      // The root's border box is the whole scrolled document, not the viewport
      // window that clips, so measuring it reports a false clip once the page
      // has scrolled. The viewport edge is not what this helper is for.
      if (a === document.documentElement) continue;
      const s = getComputedStyle(a);
      if (mode === 'fixed' || (mode === 'absolute' && s.position === 'static')) continue;
      mode = s.position;
      if ([s.overflowX, s.overflowY].some((v) => v !== 'visible')) {
        const ar = a.getBoundingClientRect();
        const bl = parseFloat(s.borderLeftWidth), bt = parseFloat(s.borderTopWidth);
        const inner = { l: ar.left + bl, t: ar.top + bt, r: ar.left + bl + a.clientWidth, b: ar.top + bt + a.clientHeight };
        if (box.l < inner.l - 0.5 || box.t < inner.t - 0.5 || box.r > inner.r + 0.5 || box.b > inner.b + 0.5) {
          clippers.push(a.className || a.tagName);
        }
      }
    }
    return { id: el.id || el.getAttribute('href') || el.tagName, outline: cs.outlineStyle + ' ' + cs.outlineWidth + ' ' + cs.outlineColor, clippers };
  });
}

// What a scroll-and-stitch full-page capture (FireShot and the like) repeats on
// every slice: visible elements whose place on screen does not move when the
// page scrolls by dy. Measured, not read from CSS, so a new floating control is
// reported. It is NOT the whole screenshot-mode contract: a sticky table column
// moves vertically and passes here, yet a capture tool hides every sticky and
// fixed element after its first slice, which blanked that column from the
// second screen down (v3.16.0). captureCensus below checks that.
async function stuckWhileScrolling(page, dy) {
  return page.evaluate(async (dy) => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const pinned = [...document.querySelectorAll('body *')].filter((e) => {
      const p = getComputedStyle(e).position;
      return p === 'fixed' || p === 'sticky';
    });
    const shown = (r) => r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
    const y0 = scrollY;
    const before = pinned.map((e) => e.getBoundingClientRect());
    window.scrollBy(0, dy);
    await frame();
    const moved = scrollY - y0;
    if (moved < dy - 1) throw new Error('the page did not scroll by ' + dy + ' (moved ' + moved + ')');
    return pinned.filter((e, i) => {
      const a = before[i];
      const b = e.getBoundingClientRect();
      return shown(a) && shown(b) && getComputedStyle(e).visibility !== 'hidden' && Math.abs(b.top - a.top) < moved / 2;
    }).map((e) => e.id || String(e.className));
  }, dy);
}

const checks = [];
// opts.engines: run only on these engines. opts.launch: launch options for a
// browser of the check's own (launched and closed around it), e.g. to turn the
// classic scrollbars back on that the default headless launch hides.
// What the drawer looked like, for a failure message. PR #123: on CI's
// runner, Playwright 1.66's WebKit (27.2) reported the drawer's transform
// transition "finished" while its computed transform stayed 2-4% into the
// slide (-325 of -331.5 px), data-sidebar-open set and the media query
// matching. The cause (measured here, see warmUpFrames below): the browser
// drew no frame for about a second while Mesa compiled its GL shaders, and a
// read in that gap sees the last frame's sample.
function drawerFacts(page) {
  return page.evaluate(() => {
    const s = document.querySelector('.reader-sidebar');
    const cs = getComputedStyle(s);
    const attrs = (el) => Array.from(el.attributes).map((a) => a.name + (a.value ? '=' + a.value.slice(0, 40) : '')).join(' ');
    let ls = null;
    try { ls = Object.keys(localStorage).map((k) => k + '=' + String(localStorage.getItem(k)).slice(0, 20)); } catch (e) { ls = 'error ' + e.message; }
    return JSON.stringify({
      transform: cs.transform, transition: cs.transition, display: cs.display, width: cs.width,
      rect: s.getBoundingClientRect().toJSON(), anims: s.getAnimations().map((a) => a.playState + ':' + (a.transitionProperty || a.animationName || '')),
      html: attrs(document.documentElement), body: attrs(document.body), sidebar: attrs(s),
      mq1080: matchMedia('(max-width: 1080px)').matches, inner: [innerWidth, innerHeight, devicePixelRatio],
      ua: navigator.userAgent.slice(-60), localStorage: ls,
    });
  });
}

// The sidebar / phone drawer slides (transform 0.2s). A check that reads its
// geometry, or presses a point measured inside it, waits for the slide to end
// rather than for a fixed time, so a geometry read never races the 0.2 s
// slide. Bounded; a slide still running after 3 s fails here, with that
// message. Read only inside a frame (requestAnimationFrame), never in the
// call itself: while WebKit draws no frame (see warmUpFrames) the animation
// can already read "finished" while the drawer's computed transform is still
// the last frame's, and the first frame after the gap applies the end state
// before its callbacks run.
async function sidebarSettled(page) {
  const done = await page.evaluate(() => new Promise((resolve) => {
    const s = document.querySelector('.reader-sidebar');
    if (!s) return resolve(true);
    const t0 = performance.now();
    function poll() {
      const busy = s.getAnimations().some((a) => a.playState !== 'finished');
      if (!busy || performance.now() - t0 > 3000) return resolve(!busy);
      requestAnimationFrame(poll);
    }
    requestAnimationFrame(poll);
  }));
  assert.ok(done, 'the sidebar slide finished within 3 s');
}

// PR #123 / Playwright 1.66 (WebKit 27.2): the first composited animation in a
// freshly launched WebKit draws no frame for about a second while Mesa
// compiles its GL shaders with an empty shader cache (~/.cache/mesa_shader_cache),
// which every new CI runner has. Measured on the cloud container with that
// folder removed: no requestAnimationFrame at all from 65 ms to 958 ms after
// the click, then the drawer at its end; the same with a 'left' or 'translate'
// transition, with will-change, and without the folder removed (warm) never.
// The drawer's box-shadow blur is what compiles: this warm-up took 240 ms
// cold without it and 737-812 ms with it. Once per browser process: the
// second page of the same browser slid normally. So each browser draws one
// throwaway transition with that shadow first, and whichever check comes
// first in a worker measures the page, not the cache.
// Not a product defect: no state waits for the transition, and the drawer
// lands open when the frames resume.
async function warmUpFrames(browser, engine) {
  const context = await browser.newContext({ viewport: PHONE });
  try {
    const page = await context.newPage();
    await page.setContent('<style>#w{width:200px;height:200px;background:#06c;transform:translateX(-100%);transition:transform .2s ease}.on #w{box-shadow:2px 0 12px rgba(0,0,0,.15)}' +
      '.on #w{transform:none}</style><div id="w"></div>');
    const ms = await page.evaluate(() => new Promise((resolve) => {
      const w = document.getElementById('w');
      const t0 = performance.now();
      requestAnimationFrame(() => {
        document.body.className = 'on';
        (function poll() {
          const done = getComputedStyle(w).transform === 'none' || /^matrix\(1, 0, 0, 1, 0, 0\)$/.test(getComputedStyle(w).transform);
          if (done || performance.now() - t0 > 15000) return resolve(Math.round(performance.now() - t0));
          requestAnimationFrame(poll);
        })();
      });
    }));
    if (ms > 600) console.log('note [' + engine + '] the warm-up transition took ' + ms + ' ms (first frames of this browser)');
  } finally {
    await context.close();
  }
}

function check(name, viewport, fn, ctx, opts) { checks.push({ name, viewport, fn, ctx, opts: opts || {} }); }

// ── Desktop ─────────────────────────────────────────────────────────────────
check('desktop: TOC links jump and light exactly one blue row, path bold', DESKTOP, async (page) => {
  for (const id of ['2-section-2', '3-3-a-deliberately-long-subsection-title-that-overflows-the-sidebar-width-by-a-wide-margin', '5-1-child-of-5', '8-section-8']) {
    // The TOC keeps one path open, so every jump closes the sections expanded for the last one: expand again each time.
    await page.click('#toc-expand-all');
    // Press the row's text, where a reader does, not the box's centre: a long
    // title's box is max-content wide and the sidebar clips it, so its centre
    // can lie past the sidebar (3.3 with Inter installed: box 61..660 in a
    // 300px sidebar, centre over the content column, the click never landed).
    await page.click('.toc-list a[href="#' + id + '"]', { position: { x: 24, y: 10 } });
    await settle(page);
    const top = await topOf(page, id);
    assert.ok(top >= -1 && top <= 130, id + ' lands near the top, top=' + top);
    const rows = await activeRows(page);
    assert.strictEqual(rows.length, 1, id + ': exactly one active row, got ' + JSON.stringify(rows));
    assert.strictEqual(rows[0].href, '#' + id);
    assert.strictEqual(rows[0].color, ACTIVE.color, id + ' active colour');
    assert.strictEqual(rows[0].bg, ACTIVE.bg, id + ' active background');
    if (id === '5-1-child-of-5') {
      // Only the active row's own ancestors are bold, so this is read while 5.1 is active.
      const parentWeight = await page.$eval('.toc-list a[href="#5-section-5"]', (a) => getComputedStyle(a).fontWeight);
      assert.strictEqual(parentWeight, '600', 'parent of the active row is bold');
    }
  }
  assert.ok((await overflowX(page)) <= 0, 'no horizontal page scroll');
});
// v3.38.0: every parent row has its chevron button, on the desktop sidebar
// and in the drawer; a tap on it opens / closes the branch and never follows
// the link, and its target is 40 x 40 in the drawer.
check('phone: tapping a section chevron in the drawer toggles it without navigating (40px target)', PHONE, async (page) => {
  await page.click('#sidebar-toggle'); await settle(page); await sidebarSettled(page);
  const hash = await page.evaluate(() => location.hash);
  const tw = '.toc-list li:has(> .toc-row > a[href="#4-section-4"]) > .toc-row > .toc-twisty';
  const facts = () => page.$eval(tw, (b) => { const r = b.getBoundingClientRect(); const d = b.parentElement.nextElementSibling;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { open: d.open, aria: b.getAttribute('aria-expanded'), w: r.width, h: r.height, x: r.left + r.width / 2, y: r.top + r.height / 2, hit: !!hit && b.contains(hit) }; });
  const before = await facts();
  assert.ok(before.w >= 40 - 0.5 && before.h >= 40 - 0.5, 'chevron target at least 40 x 40, got ' + JSON.stringify(before));
  assert.ok(before.hit, 'the chevron is what a press at its centre hits ' + JSON.stringify(before));
  assert.strictEqual(before.aria, String(before.open), 'aria-expanded matches the branch');
  await page.touchscreen.tap(before.x, before.y);
  await settle(page);
  const after = await facts();
  if (after.open === before.open) assert.fail('chevron tap did not toggle the section; ' + await drawerFacts(page));
  assert.strictEqual(after.aria, String(after.open), 'aria-expanded follows the tap');
  await page.touchscreen.tap(after.x, after.y);
  await settle(page);
  assert.strictEqual((await facts()).open, before.open, 'second tap toggles it back');
  assert.strictEqual(await page.evaluate(() => location.hash), hash, 'chevron tap does not navigate');
  assert.ok(await onScreen(page, tw), 'drawer stays open on the chevron tap');
}, { hasTouch: true, isMobile: true });
check('toc: every parent row shows a chevron and no leaf row does, desktop and drawer', DESKTOP, async (page) => {
  const read = () => page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.toc .toc-item'));
    return rows.map((li) => {
      const tw = li.querySelector(':scope > .toc-row > .toc-twisty');
      const shown = !!tw && getComputedStyle(tw).display !== 'none' && tw.getBoundingClientRect().width >= 14 && getComputedStyle(tw.querySelector('svg')).visibility !== 'hidden';
      return { parent: li.classList.contains('toc-parent'), kids: !!li.querySelector(':scope > details > .toc-list > .toc-item'), shown };
    });
  });
  await page.click('#toc-expand-all');
  for (const vp of [DESKTOP, { width: 900, height: 800 }]) {
    await page.setViewportSize(vp); await settle(page);
    if (vp !== DESKTOP) { await page.click('#sidebar-toggle'); await settle(page); await sidebarSettled(page); }
    const rows = await read();
    assert.ok(rows.length > 8, 'rows read');
    for (const r of rows) assert.strictEqual(r.shown, r.kids, vp.width + 'px: chevron exactly on the rows with children ' + JSON.stringify(r));
  }
});
check('desktop: a chevron opens and closes its branch without following the link, aria-expanded kept', DESKTOP, async (page) => {
  const tw = '.toc-list li:has(> .toc-row > a[href="#6-section-6"]) > .toc-row > .toc-twisty';
  const st = () => page.$eval(tw, (b) => ({ open: b.parentElement.nextElementSibling.open, aria: b.getAttribute('aria-expanded') }));
  const before = await st();
  const y0 = await page.evaluate(() => scrollY);
  assert.deepStrictEqual(before, { open: false, aria: 'false' }, 'section 6 starts closed');
  await page.click(tw);
  await settle(page);
  assert.deepStrictEqual(await st(), { open: true, aria: 'true' }, 'the chevron opens the branch');
  assert.ok(await onScreen(page, '.toc-list a[href="#6-1-child-of-6"]'), 'its child row shows');
  assert.strictEqual(await page.evaluate(() => scrollY), y0, 'the page did not move');
  assert.strictEqual(await page.evaluate(() => location.hash), '', 'no navigation');
  await page.click(tw);
  await settle(page);
  assert.deepStrictEqual(await st(), { open: false, aria: 'false' }, 'a second press closes it');
  await page.click('#toc-expand-all');
  await settle(page);
  assert.strictEqual(await page.$eval(tw, (b) => b.getAttribute('aria-expanded')), 'true', 'Expand all updates aria-expanded');
});
check('desktop: the chevron is a keyboard button (Tab reaches it, Enter and Space toggle, it controls the child list)', DESKTOP, async (page) => {
  const tw = '.toc-list li:has(> .toc-row > a[href="#7-section-7"]) > .toc-row > .toc-twisty';
  const roles = await page.$eval(tw, (b) => { const list = document.getElementById(b.getAttribute('aria-controls'));
    return { tag: b.tagName, type: b.getAttribute('type'), label: b.getAttribute('aria-label'),
      controls: !!list && list.classList.contains('toc-list') && list.parentElement === b.parentElement.nextElementSibling,
      // No other focusable element in the row's own box but its link (nested interactive content, axe).
      stops: Array.from(b.closest('li').querySelectorAll(':scope > .toc-row *, :scope > details > summary')).filter((e) => e.tabIndex >= 0 && e.getClientRects().length).map((e) => e.tagName) }; });
  assert.deepStrictEqual(roles, { tag: 'BUTTON', type: 'button', label: '7. Section 7 的子節', controls: true, stops: ['BUTTON', 'A'] });
  await page.focus(tw);
  const open = () => page.$eval(tw, (b) => [b.parentElement.nextElementSibling.open, b.getAttribute('aria-expanded')]);
  const a = await open();
  await page.keyboard.press('Enter'); await settle(page);
  const b = await open();
  assert.deepStrictEqual(b, [!a[0], String(!a[0])], 'Enter toggles');
  await page.keyboard.press('Space'); await settle(page);
  assert.deepStrictEqual(await open(), a, 'Space toggles back');
  assert.strictEqual(await page.evaluate(() => location.hash), '', 'no navigation');
  // Tab order through a parent row: chevron, then its link, then the next row's chevron.
  await page.keyboard.press('Tab');
  assert.strictEqual(await page.evaluate(() => document.activeElement.getAttribute('href')), '#7-section-7', 'Tab goes from the chevron to its link');
  await page.keyboard.press('Shift+Tab');
  assert.ok(await page.evaluate((sel) => document.activeElement === document.querySelector(sel), tw), 'Shift+Tab goes back to the chevron');
});
check('desktop: Expand all / Collapse all', DESKTOP, async (page) => {
  await page.click('#toc-expand-all');
  const allOpen = await page.$$eval('.toc details', (ds) => ds.every((d) => d.open));
  assert.ok(allOpen, 'every section open');
  await page.click('#toc-collapse-all');
  await settle(page);
  const top = await page.$$eval('.toc > .toc-list > li > .toc-row > a, .toc > .toc-list > li > a',
    (as) => as.filter((a) => a.getBoundingClientRect().height > 0).length);
  assert.strictEqual(top, 8, 'the eight top-level sections stay visible');
});
check('desktop: hide the sidebar and bring it back', DESKTOP, async (page) => {
  const wide = await page.$eval('.reader-sidebar', (s) => s.getBoundingClientRect().width);
  await page.click('#toc-collapse-toggle');
  await settle(page);
  await settle(page); // v3.19.0: the collapse animates, then the state lands
  const rail = await page.$eval('.reader-sidebar', (s) => s.getBoundingClientRect().width);
  assert.ok(Math.abs(rail - 32) <= 1, 'collapsed to the 32px rail, got ' + rail);
  assert.ok(await onScreen(page, '#toc-collapse-toggle'), 'toggle still on screen');
  const hit = await page.evaluate(() => { const r = document.getElementById('toc-collapse-toggle').getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!(e && e.closest('#toc-collapse-toggle')); });
  assert.ok(hit, 'nothing covers the toggle in the rail');
  await page.click('#toc-collapse-toggle');
  await settle(page);
  const back = await page.$eval('.reader-sidebar', (s) => s.getBoundingClientRect().width);
  assert.ok(Math.abs(back - wide) <= 1, 'restored to ' + wide + ', got ' + back);
});
check('desktop: search — Enter, step, pick a result, clear', DESKTOP, async (page) => {
  await page.fill('#doc-search-input', 'zebrafinch');
  await page.press('#doc-search-input', 'Enter');
  await settle(page);
  assert.ok(await onScreen(page, '#search-results'), 'results panel shown');
  const count = () => page.$eval('#search-result-count', (e) => e.textContent.trim());
  const n = Number((await count()).split('/')[1]);
  assert.strictEqual(await count(), '1/' + n);
  assert.ok(n >= 2, 'both sections with the word are found, n=' + n);
  assert.ok(await onScreen(page, 'mark.search-hit.is-selected'), 'first hit scrolled into view');
  await page.click('#search-next');
  await settle(page);
  assert.strictEqual(await count(), '2/' + n);
  assert.ok(await onScreen(page, 'mark.search-hit.is-selected'), 'next hit on screen');
  await page.click('#search-prev');
  await settle(page);
  assert.strictEqual(await count(), '1/' + n);
  await page.click('.search-result-item >> nth=1');
  await settle(page);
  assert.strictEqual(await page.$eval('.search-result-item >> nth=1', (b) => b.classList.contains('is-active')), true);
  const hits = await page.$$eval('.toc a.is-match', (as) => as.map((a) => getComputedStyle(a).backgroundColor));
  assert.ok(hits.length >= 1 && hits.every((c) => c === HIT_BG), 'TOC hits are yellow: ' + JSON.stringify(hits));
  // v3.39.0: and carry a 3px bar at the row's left edge, a cue that is not the yellow.
  const bars = await page.$$eval('.toc a.is-match', (as) => as.map((a) => /inset/.test(getComputedStyle(a).boxShadow) && / 3px 0px 0px 0px/.test(getComputedStyle(a).boxShadow)));
  assert.ok(bars.every(Boolean), 'every TOC hit has the 3px inset bar: ' + JSON.stringify(bars));
  assert.strictEqual(await page.$$eval('.toc a:not(.is-match)', (as) => as.filter((a) => /inset/.test(getComputedStyle(a).boxShadow)).length), 0, 'no bar on the other rows');
  assert.ok(await onScreen(page, '#doc-search-clear'), 'clear button shown while there is text');
  await page.click('#doc-search-clear');
  await settle(page);
  const after = await page.evaluate(() => ({ value: document.getElementById('doc-search-input').value, hidden: document.getElementById('search-results').hidden, matches: document.querySelectorAll('.toc a.is-match').length, marks: document.querySelectorAll('mark.search-hit').length }));
  assert.deepStrictEqual(after, { value: '', hidden: true, matches: 0, marks: 0 });
});
// The first Tab offers 跳到內容; Enter goes past the whole contents list.
for (const [name, viewport] of [['desktop', DESKTOP], ['phone', PHONE]]) {
  check(name + ': the first Tab shows 跳到內容, and Enter puts the next Tab in the text', viewport, async (page) => {
    const at = () => page.evaluate(() => {
      const el = document.querySelector('.skip-link');
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { shown: r.top >= 0 && r.left >= 0 && r.right <= innerWidth && hit === el, focused: document.activeElement === el, gone: r.bottom <= 0 };
    });
    assert.deepStrictEqual(await at(), { shown: false, focused: false, gone: true }, 'nothing to see at rest');
    await page.keyboard.press('Tab');
    await settle(page);
    assert.deepStrictEqual(await at(), { shown: true, focused: true, gone: false }, 'the first Tab');
    assert.strictEqual((await focusRing(page)).outline, RING, 'with the ring');
    await page.keyboard.press('Enter');
    await settle(page);
    // The document's title is on screen, below the phone's bar.
    const title = await page.evaluate(() => {
      const bar = document.querySelector('.mobile-bar').getBoundingClientRect();
      const r = document.querySelector('main h1').getBoundingClientRect();
      return { top: r.top, floor: bar.height ? bar.bottom : 0, inView: r.bottom <= innerHeight };
    });
    assert.ok(title.inView && title.top >= title.floor, 'the title is in full view: ' + JSON.stringify(title));
    await page.keyboard.press('Tab');
    assert.strictEqual(await page.evaluate(() => !!document.activeElement.closest('main.content')), true, 'the next stop is in the text');
    await settle(page);
    assert.strictEqual((await at()).gone, true, 'and the link is gone again');
  });
}
check('desktop: each heading link names its section', DESKTOP, async (page) => {
  const rows = await page.evaluate(() => [...document.querySelectorAll('main .heading-anchor')].map((a) => {
    const h = a.parentElement.cloneNode(true);
    h.querySelectorAll('.heading-anchor, button').forEach((x) => x.remove());
    return [a.getAttribute('aria-label'), '連到「' + h.textContent.trim() + '」'];
  }));
  assert.ok(rows.length > 5, 'guard: the fixture has headings');
  for (const [got, want] of rows) assert.strictEqual(got, want);
});
check('desktop: Tab through the sidebar — every control shows a full blue ring', DESKTOP, async (page) => {
  await page.focus('#doc-search-input');
  let r = await focusRing(page);
  assert.strictEqual(r.outline, RING, 'search box ring');
  assert.deepStrictEqual(r.clippers, [], 'search box ring not clipped');
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    r = await focusRing(page);
    assert.strictEqual(r.outline, RING, 'ring on ' + r.id);
    assert.deepStrictEqual(r.clippers, [], 'ring on ' + r.id + ' clipped by ' + r.clippers.join(', '));
  }
});
check('desktop: heading anchor appears on hover and puts the hash in the URL', DESKTOP, async (page) => {
  await page.hover('[id="5-section-5"]');
  await settle(page);
  assert.strictEqual(await page.$eval('[id="5-section-5"] .heading-anchor', (a) => getComputedStyle(a).opacity), '1');
  await page.click('[id="5-section-5"] .heading-anchor');
  await settle(page);
  assert.strictEqual(await page.evaluate(() => location.hash), '#5-section-5');
  // The clicked anchor keeps focus; it still fades once the pointer leaves the heading.
  const h = await box(page, '[id="5-section-5"]');
  await page.mouse.move(h.l + 5, h.b + 200);
  await settle(page);
  assert.strictEqual(await page.$eval('[id="5-section-5"] .heading-anchor', (a) => getComputedStyle(a).opacity), '0', 'anchor hidden after the pointer leaves');
  const top = await topOf(page, '5-section-5');
  assert.ok(top >= -1 && top <= 130, 'heading near the top, top=' + top);
});
check('desktop: a diagram opens in the lightbox; ✕ and Esc close it', DESKTOP, async (page) => {
  const isOpen = () => page.evaluate(() => { const b = document.querySelector('.lightbox'); return !!b && !b.hidden; });
  await page.click('main.content .graphviz svg');
  await settle(page);
  assert.ok(await isOpen(), 'lightbox opens');
  const close = await page.evaluateHandle(() => [...document.querySelectorAll('.lightbox-bar button')].find((b) => b.textContent.trim() === '✕'));
  const box = await close.boundingBox();
  assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= DESKTOP.width && box.y + box.height <= DESKTOP.height, 'close button inside the screen');
  await close.click();
  await settle(page);
  assert.ok(!(await isOpen()), '✕ closes');
  await page.click('main.content .graphviz svg');
  await settle(page);
  await page.keyboard.press('Escape');
  await settle(page);
  assert.ok(!(await isOpen()), 'Esc closes');
});
// Screenshot mode (v3.16.0): the reader minus everything a scroll-and-stitch
// capture would repeat, the document kept at the width it was read at.
async function readerShape(page) {
  return page.evaluate(() => {
    const vis = (sel) => { const e = document.querySelector(sel); return !!e && e.getClientRects().length > 0; };
    const r = document.querySelector('main.content').getBoundingClientRect();
    const toast = document.querySelector('.capture-toast');
    return {
      w: Math.round(r.width), left: Math.round(r.left), right: Math.round(document.documentElement.clientWidth - r.right),
      y: Math.round(scrollY), sidebar: vis('.reader-sidebar'), splitter: vis('#sidebar-splitter'), bar: vis('#mobile-bar'),
      theme: vis('#md2doc-theme-toggle'), toast: toast && toast.getClientRects().length ? toast.textContent : null,
    };
  });
}
// What a capture tool would lose (v3.16.1), read from computed style, not from
// movement: pinned = every visible sticky/fixed element (the tool hides them
// after its first slice, so their content is on one screen only); clipped =
// every visible box in the document that scrolls sideways (the tool only sees
// the part in view); outside = wide boxes not fully inside the viewport.
async function captureCensus(page) {
  return page.evaluate(() => {
    const vis = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const name = (e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : (typeof e.className === 'string' && e.className ? '.' + e.className.split(' ')[0] : ''));
    const pinned = new Set();
    for (const e of document.querySelectorAll('body *')) {
      const p = getComputedStyle(e).position;
      if ((p === 'sticky' || p === 'fixed') && vis(e)) pinned.add(name(e));
    }
    const col = document.querySelector('main.content');
    const vw = document.documentElement.clientWidth;
    const clipped = [...col.querySelectorAll('*')].filter((e) => getComputedStyle(e).overflowX !== 'visible' && e.scrollWidth > e.clientWidth + 1 && vis(e)).map(name);
    const outside = [...col.querySelectorAll('table, pre, .diagram-scroll')].filter((e) => {
      const r = e.getBoundingClientRect(); return vis(e) && (r.left < -0.5 || r.right > vw + 0.5);
    }).map(name);
    const styled = [...col.querySelectorAll('table, pre, .diagram-scroll')].filter((e) => e.getAttribute('style') || /capture/.test(String(e.className))).map(name);
    return { pinned: [...pinned].sort(), clipped, outside, styled, pageX: document.documentElement.scrollWidth - vw };
  });
}
async function wideTablesInFull(page) {
  await page.goto(WIDE_URL, { waitUntil: 'load' }); await loaded(page);
  const pre = await captureCensus(page);
  const has = (list, tag) => list.filter((n) => n === tag || n.startsWith(tag + '.') || n.startsWith(tag + '#')).length;
  assert.ok(has(pre.clipped, 'table') >= 2 && has(pre.clipped, 'pre') >= 1,
    'the fixture has two sideways-scrolling tables and a code block outside the mode: ' + JSON.stringify(pre.clipped));
  assert.ok(has(pre.pinned, 'td') && has(pre.pinned, 'th'), 'the census sees the sticky first column outside the mode: ' + JSON.stringify(pre.pinned));
  const prose = () => page.$eval('main.content p', (p) => Math.round(p.getBoundingClientRect().width));
  const proseBefore = await prose();
  if (await page.isVisible('#sidebar-toggle')) { await page.click('#sidebar-toggle'); await settle(page); await sidebarSettled(page); } // phone: the button is in the drawer
  await page.click('#capture-mode-toggle'); await toastGone(page);
  const s = await captureCensus(page);
  assert.deepStrictEqual(s.pinned, [], 'no sticky or fixed element left for a capture tool to hide');
  assert.deepStrictEqual(s.clipped, [], 'nothing in the document scrolls sideways');
  assert.deepStrictEqual(s.outside, [], 'every wide box fits the screen');
  assert.ok(s.pageX <= 0, 'the page itself does not scroll sideways, by ' + s.pageX);
  assert.ok(Math.abs((await prose()) - proseBefore) <= 1, 'prose keeps its reading width: ' + proseBefore + ' -> ' + (await prose()));
  const firstCells = await page.$$eval('main.content table', (ts) => ts.map((t) => t.querySelector('tbody td').textContent.trim()));
  assert.deepStrictEqual(firstCells, ['RT_axis_chk_generator_0.sv', 'rg_0_status_word_0'], 'first columns still hold their text');
  const t = await page.$eval('main.content table', (e) => { const r = e.getBoundingClientRect(); return { left: r.left, right: document.documentElement.clientWidth - r.right }; });
  assert.ok(Math.abs(t.left - t.right) <= 1, 'the widened table is centred: ' + JSON.stringify(t));
  await page.keyboard.press('Escape'); await settle(page);
  const back = await captureCensus(page);
  assert.deepStrictEqual(back.clipped, pre.clipped, 'Esc gives the tables their sideways scroll back');
  assert.deepStrictEqual(back.styled, [], 'Esc leaves no inline width or class behind');
  assert.ok(has(back.pinned, 'td'), 'Esc makes the first column sticky again');
}
check('desktop: screenshot mode shows every table and code block in full, first column included', DESKTOP, wideTablesInFull);
check('phone: screenshot mode shows every table and code block in full, first column included', PHONE, wideTablesInFull);
check('desktop: screenshot mode leaves only the document at its reading width; Esc brings the reader back', DESKTOP, async (page) => {
  assert.ok((await stuckWhileScrolling(page, 600)).includes('reader-sidebar'), 'the probe sees the sticky sidebar outside the mode');
  await page.evaluate(() => window.scrollTo(0, 1500)); await settle(page);
  const before = await readerShape(page);
  await page.click('#capture-mode-toggle'); await settle(page);
  const s = await readerShape(page);
  assert.strictEqual(s.sidebar, false, 'sidebar hidden, ' + JSON.stringify(s));
  assert.strictEqual(s.splitter, false, 'splitter hidden, ' + JSON.stringify(s));
  assert.strictEqual(s.theme, false, 'theme bubble hidden, ' + JSON.stringify(s));
  assert.ok(Math.abs(s.w - before.w) <= 1, 'reading width kept: ' + before.w + ' -> ' + s.w);
  assert.ok(Math.abs(s.left - s.right) <= 1, 'centred, ' + JSON.stringify(s));
  assert.ok(Math.abs(s.y - before.y) <= 1, 'reading position kept: ' + before.y + ' -> ' + s.y);
  assert.match(String(s.toast), /Esc/, 'the toast says how to leave');
  await toastGone(page);
  assert.deepStrictEqual(await stuckWhileScrolling(page, 600), [], 'nothing stays put while the page scrolls (toast gone too)');
  const y = (await readerShape(page)).y;
  await page.keyboard.press('Escape'); await settle(page);
  const back = await readerShape(page);
  assert.strictEqual(back.sidebar, true, 'sidebar back, ' + JSON.stringify(back));
  assert.strictEqual(back.theme, true, 'theme bubble back, ' + JSON.stringify(back));
  assert.ok(Math.abs(back.w - before.w) <= 1, 'width back: ' + before.w + ' -> ' + back.w);
  assert.ok(Math.abs(back.y - y) <= 1, 'Esc keeps the reading position: ' + y + ' -> ' + back.y);
});
check('desktop: the screenshot button sits between Collapse all and the sidebar toggle; the rail hides it', DESKTOP, async (page) => {
  const shown = () => page.$$eval('.toc-header-actions button', (bs) => bs.filter((b) => b.getClientRects().length > 0).map((b) => b.id));
  assert.deepStrictEqual(await shown(), ['toc-expand-all', 'toc-collapse-all', 'capture-mode-toggle', 'toc-collapse-toggle']);
  await page.click('#toc-collapse-toggle'); await settle(page);
  assert.deepStrictEqual(await shown(), ['toc-collapse-toggle'], 'the 32px rail keeps only its restore toggle');
});

// ── Sidebar redesign (v3.19.0, issue 92): D1 expanded, I1 collapsed rail ────
// Every number below is read from the page (the sidebar's own edges, the
// pill's own centre), so a font or a sidebar width change moves both halves
// of each comparison together.
const TOOL_IDS = ['toc-expand-all', 'toc-collapse-all', 'capture-mode-toggle'];
const box = (page, sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height, cy: r.top + r.height / 2 }; });
const toolOpacity = (page) => page.evaluate((ids) => ids.map((id) => getComputedStyle(document.getElementById(id)).opacity), TOOL_IDS);
// Records, every animation frame from now on, what `read` returns; a real
// click is then made from outside, so the first frames are not missed.
async function startFrames(page, read) {
  await page.evaluate((src) => {
    const read = new Function('return (' + src + ')()');
    window.__frames = [];
    window.__framesOn = true;
    const tick = () => { if (!window.__framesOn) return; window.__frames.push(read()); requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }, read.toString());
}
async function stopFrames(page) {
  return page.evaluate(() => { window.__framesOn = false; return window.__frames; });
}
const toggleFrame = () => {
  const t = document.getElementById('toc-collapse-toggle').getBoundingClientRect();
  const s = document.querySelector('.reader-sidebar').getBoundingClientRect();
  return { top: t.top, left: t.left, w: s.width };
};
async function collapseRail(page) {
  await page.click('#toc-collapse-toggle');
  await settle(page);
  assert.ok(await page.evaluate(() => document.body.hasAttribute('data-toc-collapsed')), 'collapsed');
}

check('sidebar D1: the toggle shares the pill row, centres equal, aria names the action', DESKTOP, async (page) => {
  const side = await box(page, '.reader-sidebar');
  const pill = await box(page, '#doc-search-input');
  const tog = await box(page, '#toc-collapse-toggle');
  assert.ok(Math.abs(tog.cy - pill.cy) <= 0.5, 'toggle centre ' + tog.cy + ' vs pill centre ' + pill.cy);
  assert.ok(Math.abs(tog.w - 32) <= 0.5 && Math.abs(tog.h - 32) <= 0.5, 'toggle is 32x32, ' + JSON.stringify(tog));
  assert.ok(Math.abs(side.r - 8 - tog.r) <= 0.5, 'toggle 8px inside the right edge: ' + side.r + ' / ' + tog.r);
  assert.ok(Math.abs(pill.r + 8 - tog.l) <= 0.5, 'pill ends 8px before the toggle: ' + pill.r + ' / ' + tog.l);
  assert.ok(Math.abs(pill.l - side.l - 10) <= 0.5, 'pill starts on the 10px left padding: ' + side.l + ' / ' + pill.l);
  assert.ok(Math.abs(pill.h - 32) <= 0.5, 'pill is 32px tall, got ' + pill.h);
  const look = await page.evaluate(() => {
    const i = getComputedStyle(document.getElementById('doc-search-input'));
    return { radius: parseFloat(i.borderTopLeftRadius), pad: i.paddingLeft, panel: getComputedStyle(document.querySelector('.reader-sidebar')).backgroundColor,
      ph: document.getElementById('doc-search-input').placeholder };
  });
  assert.ok(look.radius >= 16, 'pill radius, got ' + look.radius);
  assert.deepStrictEqual({ pad: look.pad, panel: look.panel, ph: look.ph }, { pad: '14px', panel: 'rgba(0, 0, 0, 0)', ph: '搜尋' });
  assert.deepStrictEqual(await page.$eval('#toc-collapse-toggle', (b) => [b.getAttribute('aria-expanded'), b.getAttribute('aria-label')]), ['true', '收合目錄']);
  await collapseRail(page);
  assert.deepStrictEqual(await page.$eval('#toc-collapse-toggle', (b) => [b.getAttribute('aria-expanded'), b.getAttribute('aria-label')]), ['false', '展開目錄']);
});

check('sidebar D1: the toggle keeps its y in every frame of both animations and slides one way', DESKTOP, async (page) => {
  const side = await box(page, '.reader-sidebar');
  const open = await box(page, '#toc-collapse-toggle');
  await startFrames(page, toggleFrame);
  await page.click('#toc-collapse-toggle');
  await settle(page);
  const closing = await stopFrames(page);
  const shut = await box(page, '#toc-collapse-toggle');
  await startFrames(page, toggleFrame);
  await page.click('#toc-collapse-toggle');
  await settle(page);
  const opening = await stopFrames(page);
  const back = await box(page, '#toc-collapse-toggle');
  assert.ok(closing.length >= 3 && opening.length >= 3, 'frames recorded: ' + closing.length + ' / ' + opening.length);
  assert.ok(Math.abs(shut.t - open.t) <= 0.5, 'same top expanded and collapsed: ' + open.t + ' / ' + shut.t);
  assert.ok(Math.abs(shut.l - side.l) <= 0.5, 'collapsed toggle at the rail top-left: ' + shut.l + ' / ' + side.l);
  const tops = closing.concat(opening).map((f) => f.top);
  assert.ok(Math.max(...tops) - Math.min(...tops) <= 0.5, 'top constant in every frame: ' + Math.min(...tops) + '..' + Math.max(...tops));
  for (let i = 1; i < closing.length; i++) assert.ok(closing[i].left <= closing[i - 1].left + 0.5, 'collapse slides left only, frame ' + i + ': ' + JSON.stringify(closing.map((f) => Math.round(f.left))));
  for (let i = 1; i < opening.length; i++) assert.ok(opening[i].left >= opening[i - 1].left - 0.5, 'expand slides right only, frame ' + i + ': ' + JSON.stringify(opening.map((f) => Math.round(f.left))));
  assert.ok(Math.abs(back.l - open.l) <= 0.5 && Math.abs(back.t - open.t) <= 0.5, 'back where it was: ' + JSON.stringify([open, back]));
});

// v3.20.1: the sidebar's layout width jumps to its final value at the click
// (the column is laid out once) and the slide is the clip-path closing onto
// or opening from the rail, so "between the two states" is the PAINTED width:
// the box's width less the clip's right inset (negative while the expanded
// content overflows the 32px box on the way in).
// The sidebar's painted width on every frame from the click until the slide
// has ended (v3.29.0). The slide starts after the click's style recalc and
// layout, which on a loaded runner took ~95ms in WebKit (median of 12 under
// 5 busy loops, measured on this head and on main 183b7d2 alike, max 133ms),
// so a reading at a fixed 100ms after the click was a coin toss: PR #121's CI,
// WebKit 3/4, twice, read the start state (painted 300). Each frame is read
// in the page, so the check proves what it did, an animated slide, wherever
// the runner puts its first frame.
const paintedSidebarFrames = () => {
  window.__frames = null;
  document.getElementById('toc-collapse-toggle').addEventListener('click', () => {
    const s = document.querySelector('.reader-sidebar');
    const t0 = performance.now();
    const frames = [];
    const read = () => {
      const clip = getComputedStyle(s).clipPath;
      const m = /^inset\(\s*(-?[\d.]+)px\s+(-?[\d.]+)px/.exec(clip);
      const w = s.getBoundingClientRect().width;
      frames.push({ t: Math.round(performance.now() - t0), box: w, painted: m ? w - parseFloat(m[2]) : w });
      if (performance.now() - t0 < 1500 && (clip !== 'none' || frames.length < 3)) requestAnimationFrame(read);
      else window.__frames = frames;
    };
    requestAnimationFrame(read);
  }, { once: true });
};
// The first frame painted away from `from` must sit strictly between the two
// states (a jump straight to `to` is no slide), and the last must be at `to`.
function assertSlides(frames, from, to, what) {
  assert.ok(Array.isArray(frames) && frames.length, what + ': frames were read');
  const lo = Math.min(from, to), hi = Math.max(from, to);
  const moved = frames.find((f) => Math.abs(f.painted - from) > 0.5);
  assert.ok(moved && moved.painted > lo + 0.5 && moved.painted < hi - 0.5,
    what + ': the first frame that moved is painted strictly between ' + lo + ' and ' + hi + ', got ' + JSON.stringify(frames.slice(0, 8)));
  assert.ok(Math.abs(frames[frames.length - 1].painted - to) <= 0.5, what + ': ends at ' + to + ', got ' + JSON.stringify(frames.slice(-3)));
}
check('sidebar D1: collapse animates (the first frame that moves is painted between the two states)', DESKTOP, async (page) => {
  const wide = (await box(page, '.reader-sidebar')).w;
  await page.evaluate(paintedSidebarFrames);
  await page.click('#toc-collapse-toggle');
  await page.waitForFunction(() => window.__frames !== null, null, { timeout: 5000 });
  assertSlides(await page.evaluate(() => window.__frames), wide, 32, 'collapse');
  assert.ok(Math.abs((await box(page, '.reader-sidebar')).w - 32) <= 0.5, 'ends on the 32px rail');
  assert.strictEqual(await page.evaluate(() => getComputedStyle(document.querySelector('.reader-sidebar')).clipPath), 'none', 'no clip at rest');
  await page.evaluate(paintedSidebarFrames);
  await page.click('#toc-collapse-toggle');
  await page.waitForFunction(() => window.__frames !== null, null, { timeout: 5000 });
  assertSlides(await page.evaluate(() => window.__frames), 32, wide, 'expand');
  assert.ok(Math.abs((await box(page, '.reader-sidebar')).w - wide) <= 0.5, 'ends at ' + wide);
  assert.strictEqual(await page.evaluate(() => getComputedStyle(document.querySelector('.reader-sidebar')).clipPath), 'none', 'no clip at rest');
});

// v3.20.1: on a large document every frame that changed the column's width
// re-laid out the whole page (17 frames in 600ms, one of 133ms). The column's
// width now moves once per toggle and the sidebar's slide is painted, not laid
// out: a ResizeObserver on .content sees every width the layout produced, so a
// width animated over several frames shows up as several entries however fast
// the machine is. The reader's place (the heading at the top) survives both.
check('sidebar: the column width changes once per toggle and the reading position stays', DESKTOP, async (page) => {
  await page.evaluate(() => document.getElementById('5-section-5').scrollIntoView());
  await settle(page);
  const headTop = () => page.evaluate(() => document.getElementById('5-section-5').getBoundingClientRect().top);
  const top0 = await headTop();
  // Resolves once the observer has delivered its first (initial-size) entry,
  // the one it skips, so the click below is never counted against it.
  const watch = () => page.evaluate(() => new Promise((ready) => {
    window.__colWidths = [];
    const c = document.querySelector('.content');
    let first = true;
    window.__colRO = new ResizeObserver((es) => {
      if (first) { first = false; ready(); return; }
      for (const e of es) window.__colWidths.push(+e.contentRect.width.toFixed(2));
    });
    window.__colRO.observe(c);
  }));
  const stop = () => page.evaluate(() => { window.__colRO.disconnect(); return window.__colWidths; });
  for (const dir of ['collapse', 'expand']) {
    const w0 = (await box(page, '.content')).w;
    await watch();
    await page.click('#toc-collapse-toggle');
    await settle(page);
    const widths = await stop();
    const w1 = (await box(page, '.content')).w;
    assert.ok(Math.abs(w1 - w0) > 100, dir + ': the column changed width, ' + w0 + ' -> ' + w1);
    assert.strictEqual(widths.length, 1, dir + ': one width change for the whole animation, saw ' + JSON.stringify(widths));
    const top = await headTop();
    assert.ok(Math.abs(top - top0) <= 2, dir + ': the heading at the top stays put, ' + top0 + ' -> ' + top);
  }
});

// v3.20.1: the slide moves only the blocks that were on screen at the click,
// so a scroll, a resize or another click during it lands the toggle at once in
// the state it was heading for: no mark, no running animation, final width.
check('sidebar: a scroll, a resize or a second click mid-slide lands the toggle at once', DESKTOP, async (page) => {
  const wide = (await box(page, '.reader-sidebar')).w;
  const settled = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => {
    const s = document.querySelector('.reader-sidebar');
    r({ anim: s.getAttribute('data-toc-anim'), hold: s.hasAttribute('data-toc-hold'), collapsed: document.body.hasAttribute('data-toc-collapsed'),
      w: Math.round(s.getBoundingClientRect().width), clip: getComputedStyle(s).clipPath,
      // A TOC chevron turning (v3.38.0, the accordion following the resized
      // reading line) is not the slide.
      running: document.querySelector('.page-layout').getAnimations({ subtree: true }).filter((a) => (a.playState === 'running' || a.playState === 'paused') &&
        !(a.effect && a.effect.target && a.effect.target.closest('.toc-twisty'))).length });
  })));
  // The first frame in which a slide is running (its pending start resolved,
  // not finished): the scroll and the second click land right there, in the
  // page, with no round trip in between. Not the frame the hold lifts: the
  // slides are still pending there, and a scroll in that frame did not end
  // the slide in either engine (measured; the scroll listener leaves the
  // anchor's own corrections alone, suppressAnchorCapture). v3.28.1: this
  // read the slides three frames after the click and interrupted after a
  // round trip, which raced the 240ms slide: PR #120's CI, WebKit, twice,
  // "the on-screen blocks are sliding, 0" with the mark still "closing" (a
  // long frame can finish the slide while the mark waits for the settle). A
  // resize can only come from outside the page: its event's time stamp is
  // held against the time the running slide ends, so that one is still
  // proven mid-slide.
  const midSlide = (what) => page.evaluate((what) => new Promise((r) => {
    const side = document.querySelector('.reader-sidebar');
    if (what === 'resize') {
      window.__resizeAt = null;
      window.addEventListener('resize', (e) => { window.__resizeAt = e.timeStamp; }, { once: true });
    }
    document.getElementById('toc-collapse-toggle').click();
    const sliding = (a) => a.playState === 'running' && !a.pending;
    const look = () => {
      const kids = [...document.querySelector('.content').children];
      const started = kids.some((e) => e.getAnimations().some(sliding));
      const any = kids.some((e) => e.getAnimations().some((a) => a.playState !== 'finished'));
      if (side.hasAttribute('data-toc-hold') || (!started && any)) { requestAnimationFrame(look); return; }
      const running = [].concat(...kids.map((e) => e.getAnimations().filter(sliding)));
      const mid = { anim: side.getAttribute('data-toc-anim'), slides: kids.filter((e) => e.getAnimations().some(sliding)).length };
      // When the slide ends, on the clock event time stamps use.
      window.__slideEnd = Math.max(...running.map((a) => a.startTime + a.effect.getComputedTiming().endTime));
      if (what === 'scroll') window.scrollBy(0, 300);
      if (what === 'second click') document.getElementById('toc-collapse-toggle').click();
      r(mid);
    };
    requestAnimationFrame(look);
  }), what);
  // The resize comes from Playwright (setViewportSize), a round trip the page
  // cannot time: on a loaded runner it reached the page after the 240 ms
  // slide had ended (run 49880613862: at 3317 ms, the slide ending at 3185
  // ms), so the check failed its own precondition. An attempt whose resize
  // did not arrive mid-slide proves nothing either way, so it is void: the
  // toggle is put back once that slide has settled and the attempt made
  // again, up to RESIZE_TRIES times. Only an attempt whose resize event was
  // dispatched before the running slide would have ended reaches the
  // assertions below; a run in which none did fails, with every attempt's
  // times.
  const RESIZE_TRIES = 6;
  const resizeMidSlide = async (dir) => {
    await page.setViewportSize({ width: DESKTOP.width - 40, height: DESKTOP.height });
    // A resize event is dispatched in the next rendering update.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r())));
    const t = await page.evaluate(() => ({ at: window.__resizeAt, end: window.__slideEnd }));
    return { ok: t.at !== null && t.at < t.end, t };
  };
  const interrupts = ['scroll', 'resize', 'second click'];
  let collapsed = false;
  for (const what of interrupts) {
    for (const dir of ['collapse', 'expand']) {
      const late = [];
      for (;;) {
        await page.setViewportSize(DESKTOP);
        await settle(page);
        const mid = await midSlide(what);
        assert.strictEqual(mid.anim, dir === 'collapse' ? 'closing' : 'opening', what + ' / ' + dir + ': still sliding when interrupted');
        assert.ok(mid.slides > 0, what + ' / ' + dir + ': the on-screen blocks are sliding, ' + mid.slides);
        if (what !== 'resize') break;
        const r = await resizeMidSlide(dir);
        if (r.ok) break;
        late.push(r.t);
        assert.ok(late.length < RESIZE_TRIES, 'resize / ' + dir + ': no resize arrived before the slide would have ended in '
          + RESIZE_TRIES + ' attempts, ' + JSON.stringify(late));
        // Void: let that slide settle on its own, then put the toggle back
        // where this direction starts from.
        await settle(page);
        await page.click('#toc-collapse-toggle');
        await settle(page);
        await sidebarSettled(page);
      }
      if (late.length) console.log('note resize / ' + dir + ': ' + late.length + ' attempt(s) void, the resize arrived after the slide, ' + JSON.stringify(late));
      const s = await settled();
      collapsed = dir === 'collapse';
      assert.deepStrictEqual({ anim: s.anim, hold: s.hold, collapsed: s.collapsed, clip: s.clip, running: s.running },
        { anim: null, hold: false, collapsed, clip: 'none', running: 0 }, what + ' / ' + dir + ': landed at once ' + JSON.stringify(s));
      if (collapsed) assert.strictEqual(s.w, 32, what + ' / ' + dir + ': the 32px rail');
      else assert.ok(Math.abs(s.w - wide) <= 24, what + ' / ' + dir + ': the full panel, ' + s.w);
    }
  }
  assert.strictEqual(collapsed, false, 'ends expanded');
});

check('sidebar D1: nothing jumps on expand (Contents and the first row keep their y)', DESKTOP, async (page) => {
  const firstRow = '.toc > .toc-list > .toc-item > a, .toc > .toc-list > .toc-item > .toc-row > a';
  const before = { title: (await box(page, '.toc-title')).t, row: (await box(page, firstRow)).t };
  await collapseRail(page);
  await startFrames(page, () => {
    const title = document.querySelector('.toc-title').getBoundingClientRect();
    const row = document.querySelector('.toc > .toc-list > .toc-item > a, .toc > .toc-list > .toc-item > .toc-row > a').getBoundingClientRect();
    return { title: title.height ? title.top : null, row: row.height ? row.top : null };
  });
  await page.click('#toc-collapse-toggle');
  await settle(page);
  const frames = (await stopFrames(page)).filter((f) => f.title !== null);
  const after = { title: (await box(page, '.toc-title')).t, row: (await box(page, firstRow)).t };
  assert.ok(frames.length >= 3, 'frames recorded: ' + frames.length);
  for (const k of ['title', 'row']) {
    const ys = frames.map((f) => f[k]).concat([after[k]]);
    assert.ok(Math.max(...ys) - Math.min(...ys) <= 0.5, k + ' y constant through the opening and after: ' + JSON.stringify(ys.map((y) => +y.toFixed(1))));
    assert.ok(Math.abs(after[k] - before[k]) <= 0.5, k + ' back where it started: ' + before[k] + ' / ' + after[k]);
  }
});

check('sidebar D1: the TOC tools follow Contents and show on hover or keyboard focus only', DESKTOP, async (page) => {
  const title = await box(page, '.toc-title');
  const first = await box(page, '#toc-expand-all');
  assert.ok(Math.abs(first.l - (title.r + 6)) <= 1, 'first tool 6px after the label: ' + title.r + ' -> ' + first.l);
  const tools = await Promise.all(TOOL_IDS.map((id) => box(page, '#' + id)));
  for (const t of tools) assert.ok(Math.abs(t.w - 24) <= 0.5 && Math.abs(t.h - 24) <= 0.5, 'tool 24x24, ' + JSON.stringify(t));
  for (let i = 1; i < tools.length; i++) assert.ok(Math.abs(tools[i].l - tools[i - 1].r - 2) <= 0.5, 'tools 2px apart');
  // Nothing overhangs: the tools sit inside the sidebar and clear the toggle and the pill.
  const side = await box(page, '.reader-sidebar');
  const tog = await box(page, '#toc-collapse-toggle');
  const pill = await box(page, '#doc-search-input');
  const last = tools[tools.length - 1];
  assert.ok(last.r <= side.r - 8 + 0.5, 'tools end inside the panel: ' + last.r + ' / ' + side.r);
  for (const other of [tog, pill]) assert.ok(first.t >= other.b - 0.5, 'tools below the search row: ' + first.t + ' / ' + other.b);
  await page.mouse.move(side.r + 400, 450);
  await settle(page);
  assert.deepStrictEqual(await toolOpacity(page), ['0', '0', '0'], 'hidden with the pointer outside the sidebar');
  await page.mouse.move(side.l + side.w / 2, 600);
  await settle(page);
  assert.deepStrictEqual(await toolOpacity(page), ['1', '1', '1'], 'shown while the pointer is over the sidebar');
  await page.mouse.move(side.r + 400, 450);
  await settle(page);
  assert.deepStrictEqual(await toolOpacity(page), ['0', '0', '0'], 'hidden again when it leaves');
  // A mouse click leaves focus on the button it pressed; the tools still go
  // when the pointer leaves, without a click anywhere else first.
  for (const id of ['toc-collapse-all', 'toc-expand-all']) {
    await page.click('#' + id);
    await settle(page);
    assert.deepStrictEqual(await toolOpacity(page), ['1', '1', '1'], 'shown under the pointer after clicking ' + id);
    await page.mouse.move(side.r + 400, 450);
    await settle(page);
    assert.deepStrictEqual(await toolOpacity(page), ['0', '0', '0'], 'hidden once the pointer leaves after clicking ' + id);
  }
  await page.focus('#doc-search-input');
  await page.keyboard.press('Tab');
  await settle(page);
  assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'toc-expand-all', 'Tab reaches the first tool');
  assert.deepStrictEqual(await toolOpacity(page), ['1', '1', '1'], 'shown while focus is in the header');
});

// v3.38.0: the track is a parent's .toc-row (its chevron sits between the
// track and the text) and a leaf's link; text 14px further right per level.
check('sidebar D1: the TOC is a left track (chevron on parents, 14px per level, blue active edge)', DESKTOP, async (page) => {
  await page.click('#toc-expand-all');
  const s = await page.evaluate(() => {
    const top = document.querySelector('.toc > .toc-list > .toc-item.toc-parent > .toc-row > a');
    const sub = document.querySelector('.toc-list-level-2 > .toc-item:not(.toc-parent) > a');
    const nested = getComputedStyle(document.querySelector('.toc details > .toc-list'));
    const c = (e) => getComputedStyle(e);
    const textLeft = (a) => { const r = document.createRange(); r.selectNodeContents(a); return r.getBoundingClientRect().left; };
    const sum = top.closest('.toc-row');
    const tw = sum.querySelector(':scope > .toc-twisty');
    return {
      track: c(sum).borderLeftWidth + ' ' + c(sum).borderLeftStyle, linkBorder: c(top).borderLeftWidth,
      leaf: c(sub).borderLeftWidth + ' ' + c(sub).borderLeftStyle, radius: c(sum).borderTopLeftRadius,
      pad: [c(top).paddingTop, c(top).paddingBottom], nested: [nested.borderLeftWidth, nested.marginLeft, nested.paddingLeft],
      x: [sum.getBoundingClientRect().left, sub.getBoundingClientRect().left],
      text: textLeft(sub) - textLeft(top),
      tw: tw && { shown: c(tw).display !== 'none' && tw.getBoundingClientRect().width > 0, l: tw.getBoundingClientRect().left - sum.getBoundingClientRect().left,
        r: tw.getBoundingClientRect().right, t: textLeft(top) },
    };
  });
  assert.deepStrictEqual({ track: s.track, linkBorder: s.linkBorder, leaf: s.leaf, radius: s.radius, pad: s.pad, nested: s.nested },
    { track: '2px solid', linkBorder: '0px', leaf: '2px solid', radius: '0px', pad: ['4px', '4px'], nested: ['0px', '0px', '0px'] });
  assert.ok(Math.abs(s.x[0] - s.x[1]) <= 0.5, 'one track: every level starts on the same edge, ' + s.x);
  assert.ok(Math.abs(s.text - 14) <= 0.5, 'a child row\'s text starts 14px right of its parent\'s, got ' + s.text);
  assert.ok(s.tw && s.tw.shown, 'the parent row shows its chevron');
  assert.ok(s.tw.r <= s.tw.t + 0.5, 'the chevron sits left of the text ' + JSON.stringify(s.tw));
  await page.click('.toc-list a[href="#2-section-2"]', { position: { x: 24, y: 10 } });
  await settle(page);
  const act = await page.$eval('.toc a.is-active', (a) => { const c = getComputedStyle(a); const t = getComputedStyle(a.closest('.toc-row') || a); return [a.getAttribute('href'), c.color, c.backgroundColor, t.borderLeftColor]; });
  assert.deepStrictEqual(act, ['#2-section-2', 'rgb(9, 105, 218)', 'rgba(0, 0, 0, 0)', 'rgb(9, 105, 218)']);
  const row = await box(page, '.toc-list a[href="#3-section-3"]');
  await page.mouse.move(row.l + 30, row.cy);
  await settle(page);
  const hov = await page.$eval('.toc-list a[href="#3-section-3"]', (a) => { const c = getComputedStyle(a); return [c.color, c.backgroundColor, getComputedStyle(a.closest('.toc-row')).borderLeftColor]; });
  assert.deepStrictEqual(hov, ['rgb(31, 35, 40)', 'rgba(0, 0, 0, 0)', 'rgb(201, 206, 212)']);
});

check('sidebar D1: every painted sidebar element is at least 8px from its left edge', DESKTOP, async (page) => {
  await page.click('#toc-expand-all');
  await page.mouse.move(150, 600);
  await settle(page);
  const bad = await page.evaluate(() => {
    const side = document.querySelector('.reader-sidebar');
    const left = side.getBoundingClientRect().left;
    const out = [];
    for (const e of side.querySelectorAll('*')) {
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(e).visibility === 'hidden') continue;
      // Visually hidden (clipped to nothing) is not painted.
      if (r.width <= 1 && r.height <= 1) continue;
      if (r.left - left < 8 - 0.5) out.push((e.id || e.className || e.tagName) + '@' + (r.left - left).toFixed(1));
    }
    return { out, n: side.querySelectorAll('*').length };
  });
  assert.ok(bad.n > 20, 'guard: the scan saw the sidebar');
  assert.deepStrictEqual(bad.out, [], 'elements closer than 8px to the left edge');
});

check('sidebar I1: the rail has a mark per top-level section, a band for the viewport, and marks jump', DESKTOP, async (page) => {
  const sections = await page.$$eval('.toc > .toc-list > .toc-item', (lis) => lis.map((li) => li.querySelector(':scope > a, :scope > .toc-row > a').getAttribute('href').slice(1)));
  await collapseRail(page);
  const rail = await page.evaluate(() => ({ marks: document.querySelectorAll('.toc-rail-mark').length, subs: document.querySelectorAll('.toc-rail-sub').length,
    level2: document.querySelectorAll('.toc > .toc-list > .toc-item > details > .toc-list > .toc-item').length }));
  assert.strictEqual(rail.marks, sections.length, 'one mark per top-level section');
  assert.strictEqual(rail.subs, rail.level2, 'one tick per level-2 section');
  const tog = await box(page, '#toc-collapse-toggle');
  const track = await box(page, '.toc-rail-track');
  assert.ok(Math.abs(track.w - 4) <= 0.5, 'track is 4px wide');
  assert.ok(Math.abs(track.t - (tog.b + 12)) <= 0.5, 'track starts 12px under the toggle: ' + tog.b + ' / ' + track.t);
  assert.ok(Math.abs((track.l + track.r) / 2 - (tog.l + tog.r) / 2) <= 0.5, 'track centred under the toggle');
  const readRail = () => page.evaluate(() => {
    const t = document.querySelector('.toc-rail-track').getBoundingClientRect();
    const b = document.querySelector('.toc-rail-band').getBoundingClientRect();
    const H = document.documentElement.scrollHeight;
    const marks = [...document.querySelectorAll('.toc-rail-mark')];
    return { trackTop: t.top, trackH: t.height, bandTop: b.top - t.top, bandH: b.height, scrollY: scrollY, H, inner: innerHeight,
      on: marks.map((m, i) => m.classList.contains('on') ? i : -1).filter((i) => i >= 0),
      marks: marks.map((m) => { const r = m.getBoundingClientRect(); return r.top + r.height / 2 - t.top; }) };
  });
  for (let i = 0; i < sections.length; i++) {
    await page.click('.toc-rail-mark[data-rail-index="' + i + '"]');
    await settle(page);
    const top = await topOf(page, sections[i]);
    assert.ok(top >= -1 && top <= 130, 'mark ' + i + ' lands section ' + sections[i] + ' near the top, top=' + top);
    const r = await readRail();
    assert.deepStrictEqual(r.on, [i], 'mark ' + i + ' is the one .on mark');
    const docTop = await page.evaluate((id) => document.getElementById(id).getBoundingClientRect().top + scrollY, sections[i]);
    assert.ok(Math.abs(r.marks[i] - docTop / r.H * r.trackH) <= 1.5, 'mark ' + i + ' at its heading fraction: ' + r.marks[i] + ' / ' + (docTop / r.H * r.trackH));
    assert.ok(Math.abs(r.bandTop - r.scrollY / r.H * r.trackH) <= 1, 'band top at the viewport fraction: ' + r.bandTop + ' / ' + (r.scrollY / r.H * r.trackH));
    assert.ok(Math.abs(r.bandH - r.inner / r.H * r.trackH) <= 1, 'band height at the viewport fraction: ' + r.bandH + ' / ' + (r.inner / r.H * r.trackH));
  }
  // The mark follows the reader's own highlight: the top-level row holding .is-active.
  const owner = await page.evaluate(() => {
    const a = document.querySelector('.toc a.is-active');
    const tops = [...document.querySelectorAll('.toc > .toc-list > .toc-item')];
    return tops.findIndex((li) => li.contains(a));
  });
  assert.deepStrictEqual((await readRail()).on, [owner], 'the .on mark is the active row\'s top-level ancestor');
});

check('sidebar I1: hovering the rail shows every label beside the track, the active one bold', DESKTOP, async (page) => {
  await collapseRail(page);
  await page.click('.toc-rail-mark[data-rail-index="2"]');
  await settle(page);
  await page.mouse.move(1000, 450);
  await settle(page);
  const hidden = await page.$$eval('.toc-rail-label', (ls) => ls.map((l) => getComputedStyle(l).opacity));
  assert.ok(hidden.every((o) => o === '0'), 'labels hidden at rest: ' + hidden);
  const track = await box(page, '.toc-rail-track');
  await page.mouse.move(track.l + 2, track.t + track.h * 0.9);
  await settle(page);
  const s = await page.evaluate(() => {
    const t = document.querySelector('.toc-rail-track').getBoundingClientRect();
    return { z: getComputedStyle(document.querySelector('.reader-sidebar')).zIndex,
      labels: [...document.querySelectorAll('.toc-rail-label')].map((l) => { const r = l.getBoundingClientRect(); const c = getComputedStyle(l); return { o: c.opacity, w: c.fontWeight, size: c.fontSize, gap: r.left - t.right, text: l.textContent }; }) };
  });
  assert.ok(Number(s.z) > 0, 'the rail sits above the content, z-index ' + s.z);
  assert.ok(s.labels.every((l) => l.o === '1' && l.size === '12px'), 'every label shown at 12px: ' + JSON.stringify(s.labels));
  assert.ok(s.labels.every((l) => l.gap > 0), 'labels sit right of the track');
  assert.deepStrictEqual(s.labels.map((l) => Number(l.w) >= 600), s.labels.map((_, i) => i === 2), 'only the active label is bold');
  assert.strictEqual(s.labels[2].text, '3. Section 3');
});

// v3.51.0: a click on a reference brings the figure itself to the top of the
// view, not the caption below it; a table, its caption; a section, its heading.
for (const [name, view, top] of [['desktop', DESKTOP, 0], ['phone', PHONE, 52]]) {
  check('reference: a click jumps to the figure, the table caption, the section (' + name + ')', view, async (page) => {
    const fill = filler(1, 14);
    const url = fixtureUrl('refs-' + name, ['# T', '', '[圖 1](#fig-狀態) [圖 2](#fig-w) [圖 3](#fig-p) [表 1](#tbl-a) [第 2 節](#sec-b)', '', fill, '',
      '\x60\x60\x60dot', 'digraph { a -> b }', '\x60\x60\x60', '', '<a id="fig-狀態"></a>圖 1：a', '', fill, '',
      '\x60\x60\x60wavedrom', '{ signal: [{ name: "clk", wave: "p..." }] }', '\x60\x60\x60', '', '<a id="fig-w"></a>圖 2：b', '', fill, '',
      '![dot](dot.png)', '', '<a id="fig-p"></a>圖 3：c', '', fill, '',
      '<a id="tbl-a"></a>表 1：d', '', '| A |', '|---|', '| 1 |', '', fill, '', '## <a id="sec-b"></a>2. B', '', fill, '', fill]);
    await page.goto(url, { waitUntil: 'load' }); await loaded(page);
    const want = { '圖 1': '.graphviz', '圖 2': '[id^="WaveDrom_Display"]', '圖 3': 'p.md-image', '表 1': '.md-caption-above', '第 2 節': 'h2' };
    const got = {};
    for (const [label, css] of Object.entries(want)) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.locator('.content p a', { hasText: label }).click();
      await settle(page);
      got[label] = await page.evaluate((sel) => Math.round(document.querySelector('.content ' + sel).getBoundingClientRect().top), css);
    }
    for (const [label, y] of Object.entries(got)) assert.ok(y >= top - 8 && y <= top + 20, label + ' is at the top of the view: ' + JSON.stringify(got));
  });
}

// v3.39.0: in dark the picture sits on a white plate (box-shadow 0 0 0 10px), and
// the caption used to start 6px under the picture, so the plate covered its top
// ~4px. Measured: the caption's top is at or below the plate's bottom edge, and
// the gap in light is still the 6px it was.
check('figure: in dark the caption clears the white plate under the picture; light keeps its 6px', DESKTOP, async (page) => {
  await page.goto(FIG_URL, { waitUntil: 'load' }); await loaded(page);
  const read = () => page.evaluate(() => {
    const img = document.querySelector('figure.md-figure img'); const cap = document.querySelector('figure.md-figure > figcaption');
    const ir = img.getBoundingClientRect(); const cr = cap.getBoundingClientRect();
    const spread = /0px 0px 0px (\d+(?:\.\d+)?)px/.exec(getComputedStyle(img).boxShadow);
    return { plate: ir.bottom + (spread ? Number(spread[1]) : 0), capTop: cr.top, gap: Math.round((cr.top - ir.bottom) * 10) / 10, spread: spread ? Number(spread[1]) : 0 };
  });
  const light = await read();
  assert.deepStrictEqual([light.spread, light.gap], [0, 6], 'light: no plate, the 6px gap: ' + JSON.stringify(light));
  await page.evaluate(() => document.documentElement.setAttribute('data-md2doc-theme', 'dark'));
  await settle(page);
  const dark = await read();
  assert.strictEqual(dark.spread, 10, 'guard: the dark plate is 10px: ' + JSON.stringify(dark));
  assert.ok(dark.capTop >= dark.plate, 'caption top ' + dark.capTop + ' is at or below the plate bottom ' + dark.plate);
  assert.strictEqual(dark.gap, 16, 'the caption keeps 6px from the plate edge');
});
check('sidebar: dark mode themes the pill, the track, the active row and the rail', DESKTOP, async (page) => {
  await page.evaluate(() => document.documentElement.setAttribute('data-md2doc-theme', 'dark'));
  await page.click('.toc-list a[href="#2-section-2"]', { position: { x: 24, y: 10 } });
  await settle(page);
  const open = await page.evaluate(() => {
    const c = (sel) => getComputedStyle(document.querySelector(sel));
    return { panel: c('.reader-sidebar').backgroundColor, pill: c('#doc-search-input').backgroundColor, pillEdge: c('#doc-search-input').borderTopColor,
      // 3 and 2 are parent rows: their track is the .toc-row (v3.38.0).
      row: c('.toc-list li:has(> .toc-row > a[href="#3-section-3"]) > .toc-row').borderLeftColor,
      active: [c('.toc a.is-active').color, getComputedStyle(document.querySelector('.toc a.is-active').closest('.toc-row')).borderLeftColor] };
  });
  assert.deepStrictEqual(open, { panel: 'rgba(0, 0, 0, 0)', pill: 'rgb(42, 42, 45)', pillEdge: 'rgb(56, 57, 60)', row: 'rgb(56, 57, 60)', active: ['rgb(110, 168, 245)', 'rgb(110, 168, 245)'] });
  await collapseRail(page);
  const shut = await page.evaluate(() => {
    const c = (sel) => getComputedStyle(document.querySelector(sel));
    return { track: c('.toc-rail-track').backgroundColor, on: c('.toc-rail-mark.on').backgroundColor, label: c('.toc-rail-label').backgroundColor };
  });
  assert.deepStrictEqual(shut, { track: 'rgb(56, 57, 60)', on: 'rgb(110, 168, 245)', label: 'rgb(27, 27, 29)' });
});

check('sidebar: with reduced motion the toggle switches at once both ways', DESKTOP, async (page) => {
  const wide = (await box(page, '.reader-sidebar')).w;
  const now = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r({
    w: document.querySelector('.reader-sidebar').getBoundingClientRect().width, collapsed: document.body.hasAttribute('data-toc-collapsed'),
    anim: document.querySelector('.reader-sidebar').getAttribute('data-toc-anim') }))));
  await page.click('#toc-collapse-toggle');
  assert.deepStrictEqual(await now(), { w: 32, collapsed: true, anim: null }, 'collapsed in the next frame');
  await page.click('#toc-collapse-toggle');
  const back = await now();
  assert.deepStrictEqual({ collapsed: back.collapsed, anim: back.anim }, { collapsed: false, anim: null });
  assert.ok(Math.abs(back.w - wide) <= 0.5, 'expanded in the next frame: ' + back.w);
}, { reducedMotion: 'reduce' });

check('sidebar: the collapsed state persists, and a collapsed page load does not animate', DESKTOP, async (page) => {
  await collapseRail(page);
  await storedIn(page, 'md2doc.toc.collapsed', '1');
  await page.addInitScript(() => {
    window.__loadFrames = [];
    const tick = () => {
      const s = document.querySelector('.reader-sidebar');
      const t = document.getElementById('toc-collapse-toggle');
      if (s && t && document.readyState !== 'loading') {
        window.__loadFrames.push({ w: s.getBoundingClientRect().width, left: t.getBoundingClientRect().left, anim: s.getAttribute('data-toc-anim'), collapsed: document.body.hasAttribute('data-toc-collapsed') });
      }
      if (window.__loadFrames.length < 30) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.reload({ waitUntil: 'load' });
  // The recorder's own 30 frames (it stops there), then a still page.
  await until(() => page.evaluate(() => window.__loadFrames.length), (n) => n >= 30);
  await settle(page);
  const frames = await page.evaluate(() => window.__loadFrames);
  const side = await box(page, '.reader-sidebar');
  assert.ok(frames.length >= 5, 'frames recorded from load: ' + frames.length);
  assert.ok(frames.every((f) => f.collapsed && f.anim === null && Math.abs(f.w - 32) <= 0.5 && Math.abs(f.left - side.l) <= 0.5),
    'every frame from load is the settled rail: ' + JSON.stringify(frames.slice(0, 4)));
  assert.strictEqual(await page.evaluate(() => document.querySelector('.reader-sidebar').getAnimations({ subtree: true }).length), 0, 'no running animation');
  assert.deepStrictEqual(await page.$eval('#toc-collapse-toggle', (b) => b.getAttribute('aria-expanded')), 'false');
});

// Edit mode renders the same sidebar without the Screenshot button; the
// D1 row must still line up there (opened as a static page: only the layout
// and the reader runtime are under test, not the editor's server).
check('sidebar D1: the edit-mode sidebar (Screenshot button since v3.21.3) lines up the same way', DESKTOP, async (page) => {
  const { renderMarkdown } = require(LIB);
  const src = path.join(tmpDir, 'editmode.md');
  fs.writeFileSync(src, md.join('\n'), 'utf8');
  const { html } = await renderMarkdown(md.join('\n'), src, { editMode: true });
  const out = path.join(tmpDir, 'editmode.html');
  fs.writeFileSync(out, html, 'utf8');
  await page.goto('file://' + out, { waitUntil: 'load' });
  await settle(page);
  // v3.21.3: the edit page draws the reader's Screenshot button in the same
  // place; its click belongs to lib/editor/client.js, so on this page (the
  // reader runtime alone, no editor) a press must not enter the mode.
  assert.ok(await page.$('#capture-mode-toggle[data-edit-capture]'), 'the Screenshot button, marked for the editor');
  await page.hover('.reader-sidebar');
  await page.click('#capture-mode-toggle'); await settle(page);
  assert.strictEqual(await page.evaluate(() => document.body.hasAttribute('data-capture-mode')), false,
    'the reader runtime leaves the edit page\'s camera alone');
  const side = await box(page, '.reader-sidebar');
  const pill = await box(page, '#doc-search-input');
  const tog = await box(page, '#toc-collapse-toggle');
  const title = await box(page, '.toc-title');
  const tools = await Promise.all(['#toc-expand-all', '#toc-collapse-all', '#capture-mode-toggle'].map((s) => box(page, s)));
  assert.ok(Math.abs(tog.cy - pill.cy) <= 0.5, 'toggle centre ' + tog.cy + ' vs pill centre ' + pill.cy);
  assert.ok(Math.abs(side.r - 8 - tog.r) <= 0.5 && Math.abs(pill.r + 8 - tog.l) <= 0.5, 'toggle on the pill row: ' + JSON.stringify([side, pill, tog]));
  assert.ok(Math.abs(tools[0].l - (title.r + 6)) <= 1, 'first tool 6px after the label');
  for (let i = 1; i < tools.length; i++) assert.ok(Math.abs(tools[i].l - tools[i - 1].r - 2) <= 0.5, 'tools 2px apart');
  assert.ok(tools[tools.length - 1].r <= side.r - 8 + 0.5 && tools[0].t >= tog.b - 0.5, 'tools inside the panel, below the search row');
});

check('phone: a stored collapsed state leaves the drawer as it was (panel, padding, caret, no rail)', PHONE, async (page) => {
  const drawer = () => page.evaluate(() => {
    const s = document.querySelector('.reader-sidebar');
    const r = s.getBoundingClientRect();
    const c = getComputedStyle(s);
    return { w: r.width, top: r.top, bg: c.backgroundColor, pad: c.padding, toggle: getComputedStyle(document.getElementById('toc-collapse-toggle')).display,
      rail: getComputedStyle(document.querySelector('.toc-rail')).display, caret: getComputedStyle(document.querySelector('.toc .toc-twisty')).display,
      pill: getComputedStyle(document.getElementById('doc-search-input')).borderTopLeftRadius, search: getComputedStyle(document.querySelector('.reader-tools')).display };
  });
  await page.click('#sidebar-toggle'); await settle(page); await sidebarSettled(page);
  const plain = await drawer();
  assert.deepStrictEqual({ top: plain.top, bg: plain.bg, pad: plain.pad, toggle: plain.toggle, rail: plain.rail, pill: plain.pill },
    { top: 44, bg: 'rgb(243, 245, 247)', pad: '16px', toggle: 'none', rail: 'none', pill: '6px' });
  assert.notStrictEqual(plain.caret, 'none', 'the drawer keeps its section carets');
  await page.evaluate(() => { try { localStorage.setItem('md2doc.toc.collapsed', '1'); } catch (e) { /* file:// */ } });
  await storedIn(page, 'md2doc.toc.collapsed', '1');
  await page.reload({ waitUntil: 'load' }); await loaded(page);
  await page.click('#sidebar-toggle'); await settle(page); await sidebarSettled(page);
  assert.deepStrictEqual(await drawer(), plain, 'the drawer ignores the desktop collapsed state');
}, { hasTouch: true, isMobile: true });
check('desktop: in screenshot mode Esc closes an open diagram first and stays in the mode', DESKTOP, async (page) => {
  await page.click('#capture-mode-toggle'); await settle(page);
  await page.click('main.content .graphviz svg'); await settle(page);
  await page.keyboard.press('Escape'); await settle(page);
  const s = await page.evaluate(() => ({ lightbox: !document.querySelector('.lightbox').hidden, sidebar: document.querySelector('.reader-sidebar').getClientRects().length > 0 }));
  assert.deepStrictEqual(s, { lightbox: false, sidebar: false }, 'first Esc closes the diagram only');
  await page.keyboard.press('Escape'); await settle(page);
  assert.ok(await page.evaluate(() => document.querySelector('.reader-sidebar').getClientRects().length > 0), 'second Esc leaves the mode');
});

// ── Phone ───────────────────────────────────────────────────────────────────
check('phone: top bar holds the menu and the title; no sideways scroll; no edge shadow', PHONE, async (page) => {
  const bar = await page.$eval('#mobile-bar', (b) => { const r = b.getBoundingClientRect(); return { top: r.top, h: r.height, pos: getComputedStyle(b).position }; });
  assert.deepStrictEqual(bar, { top: 0, h: 44, pos: 'fixed' });
  assert.strictEqual(await page.$eval('#mobile-bar-title', (t) => t.textContent.trim()), 'Reader Fixture Spec');
  assert.ok((await overflowX(page)) <= 0, 'no horizontal page scroll');
  const side = await page.$eval('.reader-sidebar', (s) => ({ shadow: getComputedStyle(s).boxShadow, right: s.getBoundingClientRect().right }));
  assert.strictEqual(side.shadow, 'none', 'closed drawer casts no shadow onto the page edge');
  assert.ok(side.right <= 0, 'closed drawer is fully off screen');
});
check('phone: ☰ opens the drawer below the bar; ☰, the scrim and Esc close it', PHONE, async (page) => {
  const opened = () => page.evaluate(() => document.body.hasAttribute('data-sidebar-open'));
  await page.click('#sidebar-toggle');
  await settle(page);
  assert.ok(await opened(), 'menu opens the drawer');
  await sidebarSettled(page);
  const r = await page.$eval('.reader-sidebar', (s) => { const b = s.getBoundingClientRect(); return { top: b.top, left: b.left }; });
  if (r.top !== 44 || r.left !== 0) assert.fail('drawer at ' + JSON.stringify(r) + ', expected {top:44,left:0}; ' + await drawerFacts(page));
  await page.click('#sidebar-toggle');
  await settle(page);
  assert.ok(!(await opened()), 'menu closes it again');
  await page.click('#sidebar-toggle');
  await settle(page);
  await page.mouse.click(PHONE.width - 10, PHONE.height - 100);
  await settle(page);
  assert.ok(!(await opened()), 'tapping the scrim closes it');
  await page.click('#sidebar-toggle');
  await settle(page);
  await page.keyboard.press('Escape');
  await settle(page);
  assert.ok(!(await opened()), 'Esc closes it');
});
check('phone: screenshot mode from the drawer closes it and hides the bar; Esc brings the bar back', PHONE, async (page) => {
  await page.evaluate(() => window.scrollTo(0, 1200)); await settle(page);
  const before = await readerShape(page);
  await page.click('#sidebar-toggle'); await settle(page); await sidebarSettled(page);
  await page.click('#capture-mode-toggle'); await settle(page);
  const s = await readerShape(page);
  const lock = await page.evaluate(() => document.body.hasAttribute('data-sidebar-open') || document.documentElement.hasAttribute('data-sidebar-open'));
  assert.strictEqual(lock, false, 'the drawer and its scroll lock are released');
  assert.strictEqual(s.bar, false, 'top bar hidden, ' + JSON.stringify(s));
  assert.strictEqual(s.sidebar, false, 'drawer hidden, ' + JSON.stringify(s));
  assert.ok(Math.abs(s.w - before.w) <= 1, 'reading width kept: ' + before.w + ' -> ' + s.w);
  assert.ok(Math.abs(s.y - before.y) <= 1, 'reading position kept: ' + before.y + ' -> ' + s.y);
  assert.ok((await overflowX(page)) <= 0, 'no horizontal page scroll');
  await toastGone(page);
  assert.deepStrictEqual(await stuckWhileScrolling(page, 400), [], 'nothing stays put while the page scrolls');
  await page.keyboard.press('Escape'); await settle(page);
  assert.strictEqual((await readerShape(page)).bar, true, 'Esc brings the bar back');
});
check('phone: a TOC jump closes the drawer, lands below the bar and renames the bar', PHONE, async (page) => {
  await page.click('#sidebar-toggle');
  await settle(page);
  await page.click('.toc-list a[href="#6-section-6"]');
  await settle(page);
  assert.ok(!(await page.evaluate(() => document.body.hasAttribute('data-sidebar-open'))), 'drawer closed');
  const top = await topOf(page, '6-section-6');
  assert.ok(top >= 44 && top <= 200, 'heading below the 44px bar, top=' + top);
  assert.strictEqual(await page.$eval('#mobile-bar-title', (t) => t.textContent.trim()), '6. Section 6');
});
check('phone: the wide table scrolls sideways and keeps the signal column', PHONE, async (page) => {
  await page.$eval('.content table', (t) => t.scrollIntoView({ block: 'center' }));
  await settle(page);
  const s = await page.$eval('.content table', (t) => ({ scrolls: t.scrollWidth > t.clientWidth, prose: t.querySelector('tbody td:last-child').getBoundingClientRect().width }));
  assert.ok(s.scrolls, 'table scrolls inside itself');
  assert.ok(s.prose >= 15 * 13.5 - 1, 'prose column >= 15em, got ' + s.prose);
  const stuck = await page.$eval('.content table', (t) => { t.scrollLeft = 200; const c = t.querySelector('tbody td:first-child').getBoundingClientRect(); return Math.abs(c.left - t.getBoundingClientRect().left); });
  assert.ok(stuck <= 1, 'first column stays at the left edge while scrolled, off by ' + stuck);
  assert.ok((await overflowX(page)) <= 0, 'the page itself does not scroll sideways');
});
check('phone: heading anchors stay hidden', PHONE, async (page) => {
  assert.strictEqual(await page.$eval('[id="5-section-5"] .heading-anchor', (a) => getComputedStyle(a).opacity), '0');
});
check('phone: search from the drawer; picking a result closes it and shows the hit below the bar', PHONE, async (page) => {
  await page.click('#sidebar-toggle');
  await settle(page);
  await page.fill('#doc-search-input', 'zebrafinch');
  await page.press('#doc-search-input', 'Enter');
  await settle(page);
  await page.click('.search-result-item >> nth=0');
  await settle(page);
  assert.ok(!(await page.evaluate(() => document.body.hasAttribute('data-sidebar-open'))), 'drawer closed');
  const hit = await page.$eval('mark.search-hit.is-selected', (m) => { const r = m.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
  assert.ok(hit.top >= 44 && hit.bottom <= PHONE.height, 'hit visible below the bar: ' + JSON.stringify(hit));
});

// ── Search marks across text nodes (R2) ─────────────────────────────────────
// A phrase that crosses a heading's .sec span, inline code, a soft line break or
// bold used to get no mark at all, and the reader fell back to the heading.
// Plain values only: the joined mark text, the mark count, and whether the
// first mark is fully inside the viewport.
async function selectedMarks(page) {
  return page.evaluate(() => {
    const marks = Array.from(document.querySelectorAll('mark.search-hit.is-selected'));
    let onScreen = false;
    if (marks.length) {
      const r = marks[0].getBoundingClientRect();
      onScreen = r.width > 0 && r.height > 0 && r.left >= -0.5 && r.top >= -0.5 &&
        r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5;
    }
    return {
      text: marks.map((m) => m.textContent).join('').replace(/\s+/g, ' ').toLowerCase(),
      count: marks.length,
      onScreen,
      top: marks.length ? Math.round(marks[0].getBoundingClientRect().top) : null,
    };
  });
}
async function searchFor(page, q) {
  await page.fill('#doc-search-input', q);
  await page.press('#doc-search-input', 'Enter');
  await settle(page);
  return selectedMarks(page);
}
// R36 (v3.15.0 T10, R76): a heading inside a blockquote (`> ## B`) does not
// end the section above it, and the section index lists the text after the
// quote under B. The hit is marked: sectionBoundary() walks from the top-level
// block that holds the heading (the blockquote), not from the heading's own
// siblings inside it, so it reaches the paragraph after the quote. The edit
// page pins the same fixture (`edit-search: a hit after a blockquote heading
// is marked`).
const BQ_HEADING_URL = fixtureUrl('bq-heading', ['# D', '', '## A', '', 'text a', '', '> ## B', '', 'match here', '']);
check('search: a hit after a blockquote heading is marked (R36)', DESKTOP, async (page) => {
  await page.goto(BQ_HEADING_URL, { waitUntil: 'load' }); await loaded(page);
  const r = await searchFor(page, 'match');
  assert.deepStrictEqual([r.text, r.count, r.onScreen], ['match', 1, true]);
});
check('search: a phrase across a heading number and its title', DESKTOP, async (page) => {
  await page.goto(FOLLOWUP_URL, { waitUntil: 'load' }); await loaded(page);
  const r = await searchFor(page, '4.2 assumptions');
  assert.strictEqual(r.text, '4.2 assumptions', 'joined mark text, count=' + r.count);
  assert.ok(r.count >= 1, 'at least one mark, count=' + r.count);
  assert.strictEqual(r.onScreen, true, 'first mark on screen, top=' + r.top);
});
check('search: a phrase across inline code, a soft break and bold', DESKTOP, async (page) => {
  await page.goto(FOLLOWUP_URL, { waitUntil: 'load' }); await loaded(page);
  for (const q of ['a rcv_v beat', 'alpha line bravo', 'words bold kiwi']) {
    const r = await searchFor(page, q);
    assert.strictEqual(r.text, q, q + ': joined mark text, count=' + r.count);
    assert.strictEqual(r.onScreen, true, q + ': first mark on screen, top=' + r.top);
  }
});
check('search: multi-node hits clear cleanly after next/prev', DESKTOP, async (page) => {
  await page.goto(FOLLOWUP_URL, { waitUntil: 'load' }); await loaded(page);
  const before = await page.evaluate(() => document.querySelector('main.content').innerHTML);
  const q = 'a rcv_v beat';
  // Marks must exist before the clear, or a clean innerHTML proves nothing.
  const first = await searchFor(page, q);
  assert.strictEqual(first.text, q, 'searched: joined mark text, count=' + first.count);
  assert.ok(first.count > 1, 'the hit spans several marks, count=' + first.count);
  await page.click('#search-next'); await settle(page);
  const next = await selectedMarks(page);
  assert.strictEqual(next.text, q, 'after next: joined mark text, count=' + next.count);
  assert.ok(next.count > 1, 'after next: several marks, count=' + next.count);
  await page.click('#search-prev'); await settle(page);
  const prev = await selectedMarks(page);
  assert.strictEqual(prev.text, q, 'after prev: joined mark text, count=' + prev.count);
  assert.ok(prev.count > 1, 'after prev: several marks, count=' + prev.count);
  await page.click('#doc-search-clear'); await settle(page);
  const after = await page.evaluate(() => ({ html: document.querySelector('main.content').innerHTML, marks: document.querySelectorAll('mark').length }));
  assert.strictEqual(after.marks, 0, 'no mark left');
  assert.strictEqual(after.html === before, true, 'main.content innerHTML restored byte for byte (lengths ' + before.length + ' / ' + after.html.length + ')');
});
check('phone: a multi-node search from the drawer lands on screen', PHONE, async (page) => {
  await page.goto(FOLLOWUP_URL, { waitUntil: 'load' }); await loaded(page);
  await page.click('#sidebar-toggle'); await settle(page); await sidebarSettled(page);
  await searchFor(page, 'a rcv_v beat');
  await page.click('.search-result-item >> nth=0'); await settle(page);
  const r = await selectedMarks(page);
  assert.strictEqual(r.text, 'a rcv_v beat', 'joined mark text, count=' + r.count);
  assert.strictEqual(r.onScreen, true, 'first mark on screen, top=' + r.top);
  assert.ok(r.top >= 44, 'first mark below the bar, top=' + r.top);
});
check('search: a space that is its own text node between inline elements', DESKTOP, async (page) => {
  await page.goto(SEARCH_NODES_URL, { waitUntil: 'load' }); await loaded(page);
  const before = await page.evaluate(() => document.querySelector('main.content').innerHTML);
  const r = await searchFor(page, 'bold italic');
  assert.strictEqual(r.text, 'bold italic', 'joined mark text, count=' + r.count);
  assert.strictEqual(r.onScreen, true, 'first mark on screen, top=' + r.top);
  await page.click('#doc-search-clear'); await settle(page);
  const after = await page.evaluate(() => ({ html: document.querySelector('main.content').innerHTML, marks: document.querySelectorAll('mark').length }));
  assert.strictEqual(after.marks, 0, 'no mark left');
  assert.strictEqual(after.html === before, true, 'main.content innerHTML restored byte for byte (lengths ' + before.length + ' / ' + after.html.length + ')');
});
check('search: next/prev move a multi-node hit between two sections, then clear', DESKTOP, async (page) => {
  await page.goto(SEARCH_NODES_URL, { waitUntil: 'load' }); await loaded(page);
  const before = await page.evaluate(() => document.querySelector('main.content').innerHTML);
  const q = 'the tx_ready flag';
  // Which paragraph holds the selected hit, how many marks the whole page has,
  // and the result counter, as plain values.
  const where = () => page.evaluate(() => {
    const m = document.querySelector('mark.search-hit.is-selected');
    return {
      block: m ? m.closest('p').textContent : null,
      allMarks: document.querySelectorAll('main.content mark').length, // the results list has snippet marks of its own
      status: document.getElementById('search-result-count').textContent.trim(),
    };
  });
  const FIRST = 'The tx_ready flag rises.';
  const SECOND = 'Later the tx_ready flag falls.';
  const first = await searchFor(page, q);
  assert.strictEqual(first.text, q, 'searched: joined mark text, count=' + first.count);
  assert.strictEqual(first.count, 3, 'searched: one mark per node');
  const w1 = await where();
  assert.strictEqual(w1.block, FIRST, 'searched: the hit is in section 1');
  assert.strictEqual(w1.allMarks, 3, 'searched: only this hit is marked');
  const n = Number(w1.status.split('/')[1]);
  assert.strictEqual(w1.status, '1/' + n);
  assert.ok(n >= 2, 'the phrase is found in two sections, n=' + n);
  await page.click('#search-next'); await settle(page);
  const next = await selectedMarks(page);
  const w2 = await where();
  assert.strictEqual(next.text, q, 'after next: joined mark text, count=' + next.count);
  assert.strictEqual(w2.status, '2/' + n);
  assert.strictEqual(w2.block, SECOND, 'after next: the hit moved to section 2');
  assert.strictEqual(w2.allMarks, 3, 'after next: the old hit is unmarked');
  assert.strictEqual(next.onScreen, true, 'after next: first mark on screen, top=' + next.top);
  await page.click('#search-prev'); await settle(page);
  const prev = await selectedMarks(page);
  const w3 = await where();
  assert.strictEqual(prev.text, q, 'after prev: joined mark text, count=' + prev.count);
  assert.strictEqual(w3.status, '1/' + n);
  assert.strictEqual(w3.block, FIRST, 'after prev: the hit is back in section 1');
  assert.strictEqual(w3.allMarks, 3, 'after prev: the old hit is unmarked');
  assert.strictEqual(prev.onScreen, true, 'after prev: first mark on screen, top=' + prev.top);
  await page.click('#doc-search-clear'); await settle(page);
  const after = await page.evaluate(() => ({ html: document.querySelector('main.content').innerHTML, marks: document.querySelectorAll('mark').length }));
  assert.strictEqual(after.marks, 0, 'no mark left');
  assert.strictEqual(after.html === before, true, 'main.content innerHTML restored byte for byte (lengths ' + before.length + ' / ' + after.html.length + ')');
});

// T9b: the selected marks as a reader reads them. A formula reads as its TeX
// source (the rule the results list and the marks now share; its mark wraps the
// whole formula). Two consecutive marks in different blocks, or with a <br>
// between them, read with a space: the space a line or block break stands for
// is in no text node, so no mark can carry it. Plain values only.
async function markReading(page) {
  return page.evaluate(() => {
    const BLOCK = 'p, li, td, th, h1, h2, h3, h4, h5, h6, pre, blockquote, dt, dd, figcaption';
    const blockOf = (m) => m.querySelector('.katex-display') || m.closest(BLOCK);
    const marks = Array.from(document.querySelectorAll('main.content mark.search-hit.is-selected'));
    let reading = '';
    marks.forEach((m, i) => {
      if (i) {
        const gap = document.createRange();
        gap.setStartAfter(marks[i - 1]);
        gap.setEndBefore(m);
        if (gap.cloneContents().querySelector('br') || blockOf(marks[i - 1]) !== blockOf(m)) reading += ' ';
      }
      const tex = m.querySelector('annotation[encoding="application/x-tex"]');
      reading += tex ? tex.textContent : m.textContent;
    });
    let onScreen = false;
    let top = null;
    if (marks.length) {
      const r = marks[0].getBoundingClientRect();
      onScreen = r.width > 0 && r.height > 0 && r.left >= -0.5 && r.top >= -0.5 &&
        r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5;
      top = Math.round(r.top);
    }
    return {
      reading: reading.replace(/\s+/g, ' ').trim().toLowerCase(),
      count: marks.length,
      onScreen,
      top,
      status: document.getElementById('search-result-count').textContent.trim(),
    };
  });
}
check('search: math, a fenced code block and a hard break are marked wherever the list finds them', DESKTOP, async (page) => {
  await page.goto(SECTION_TEXT_URL, { waitUntil: 'load' }); await loaded(page);
  const before = await page.evaluate(() => document.querySelector('main.content').innerHTML);
  // [query, results the list must report]. Collected, not thrown one by one,
  // so a red run names every shape that disagrees.
  const cases = [
    ['math x^2 + y inside', 1], // inline math, read as its TeX
    ['inside sentence. e = mc^2', 1], // into display math
    ['\\alpha + \\beta', 1], // a math fence
    ['const codeblock = 42', 1], // a name that only a code block holds
    ['inside blockquote. const codeblock', 1], // into a code block
    ['code comment words para after', 1], // out of a code block
    ['line one hard', 1], // across a hard break
    ['inside blockquote. para after', 0], // a code block sits between them on both sides
    ['oneh', 0], // a hard break reads as a space, never as nothing
    ['codeline inside after code tail', 1], // a list item's text after its code block
    ['alpha item after code tail', 0], // the code block sits between them on both sides
    ['nested bee loose tail words', 1], // a loose item's paragraph after its nested list
  ];
  const problems = [];
  for (const [q, n] of cases) {
    await searchFor(page, q);
    let r = await markReading(page);
    const results = r.status === '0' ? 0 : Number(r.status.split('/')[1]);
    if (results !== n) problems.push(q + ': ' + results + ' results, want ' + n);
    for (let i = 0; i < results; i++) {
      if (i) { await page.click('#search-next'); await settle(page); r = await markReading(page); }
      if (r.reading !== q) problems.push(q + ' #' + (i + 1) + ': marks read ' + JSON.stringify(r.reading) + ', count=' + r.count);
      else if (!r.onScreen) problems.push(q + ' #' + (i + 1) + ': first mark off screen, top=' + r.top);
    }
    await page.click('#doc-search-clear'); await settle(page);
    const after = await page.evaluate(() => ({ html: document.querySelector('main.content').innerHTML, marks: document.querySelectorAll('main.content mark').length }));
    if (after.marks !== 0 || after.html !== before) {
      problems.push(q + ': after clear ' + after.marks + ' marks, innerHTML ' + (after.html === before ? 'restored' : 'changed (lengths ' + before.length + ' / ' + after.html.length + ')'));
    }
  }
  assert.deepStrictEqual(problems, []);
});
// Fix round 1: a display formula's mark is a direct child of main.content, so
// the zoom/resize anchor could pin the mark itself; clearing the search then
// removed the anchor, and the next resize lost the reading position.
check('search: clearing a display-formula hit keeps the resize anchor', DESKTOP, async (page) => {
  await page.goto(SECTION_TEXT_URL, { waitUntil: 'load' }); await loaded(page);
  const formulaTop = () => page.evaluate(() => {
    const ann = Array.from(document.querySelectorAll('annotation')).find((a) => a.textContent.trim() === 'E = mc^2');
    return ann.closest('.katex').getBoundingClientRect().top;
  });
  await searchFor(page, 'e = mc^2');
  const marked = await page.evaluate(() => {
    const m = document.querySelector('main.content mark.search-hit.is-selected');
    return m ? m.parentElement.tagName + '>' + m.className : null;
  });
  assert.strictEqual(marked, 'MAIN>search-hit is-selected search-hit-math search-hit-block', 'the display formula is marked as a block child of the column');
  // Put the marked formula on the anchor line (80px), let the scroll capture it, then clear.
  await page.evaluate(() => {
    const ann = Array.from(document.querySelectorAll('annotation')).find((a) => a.textContent.trim() === 'E = mc^2');
    window.scrollTo(0, window.scrollY + ann.closest('.katex').getBoundingClientRect().top - 70);
  });
  await settle(page);
  await page.click('#doc-search-clear'); await settle(page);
  const top0 = await formulaTop();
  await page.setViewportSize({ width: 900, height: 900 }); await settle(page);
  const top1 = await formulaTop();
  assert.ok(Math.abs(top1 - top0) <= 1, 'the formula stays put across the resize: ' + top0.toFixed(1) + ' -> ' + top1.toFixed(1));
});
check('phone: a math hit from the drawer lands on screen', PHONE, async (page) => {
  await page.goto(SECTION_TEXT_URL, { waitUntil: 'load' }); await loaded(page);
  await page.click('#sidebar-toggle'); await settle(page); await sidebarSettled(page);
  await searchFor(page, 'math x^2 + y inside');
  await page.click('.search-result-item >> nth=0'); await settle(page);
  const r = await markReading(page);
  assert.strictEqual(r.reading, 'math x^2 + y inside', 'marks read as the query, count=' + r.count);
  assert.strictEqual(r.onScreen, true, 'first mark on screen, top=' + r.top);
  assert.ok(r.top >= 44, 'first mark below the bar, top=' + r.top);
});

// Tab (keyboard modality, so :focus-visible matches) until the focused element
// satisfies `sel`; returns false when it is not reached within `max` presses.
async function tabUntil(page, sel, max) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate((q) => !!document.activeElement.closest(q), sel)) return true;
  }
  return false;
}
check('desktop: a focused search result shows its full ring (not clipped by the list)', DESKTOP, async (page) => {
  await page.fill('#doc-search-input', 'zebrafinch');
  await page.press('#doc-search-input', 'Enter');
  await settle(page);
  assert.ok(await tabUntil(page, '.search-result-item', 14), 'Tab reaches a search result');
  const r = await focusRing(page);
  assert.strictEqual(r.outline.split(' ').slice(0, 2).join(' '), 'solid 2px', 'result ring is drawn');
  assert.deepStrictEqual(r.clippers, [], 'result ring clipped by ' + r.clippers.join(', '));
});
check('desktop: a focused TOC row lifts the edge fade so its ring is whole', DESKTOP, async (page) => {
  const mask = () => page.$eval('.toc > .toc-list', (e) => { const c = getComputedStyle(e); return { m: c.maskImage, w: c.webkitMaskImage }; });
  const rest = await mask();
  assert.ok((rest.m || rest.w) !== 'none', 'guard: the fade exists while nothing is focused ' + JSON.stringify(rest));
  await page.focus('#doc-search-input');
  assert.ok(await tabUntil(page, '.toc-list', 14), 'Tab reaches a TOC row');
  const on = await mask();
  assert.ok(on.m === 'none' || on.m === undefined || on.m === '', 'mask-image lifted: ' + JSON.stringify(on));
  assert.ok(on.w === 'none' || on.w === undefined || on.w === '', 'webkit mask lifted: ' + JSON.stringify(on));
});
check('desktop: the long 3.3 title overflows the TOC list so it can peek sideways', DESKTOP, async (page) => {
  // The 3.3 row sits inside a collapsed section until the tree is expanded.
  await page.click('#toc-expand-all');
  await settle(page);
  const d = await page.$eval('.toc > .toc-list', (e) => ({ sw: e.scrollWidth, cw: e.clientWidth }));
  assert.ok(d.sw > d.cw, 'toc-list scrollWidth ' + d.sw + ' should exceed clientWidth ' + d.cw);
  const link = await page.$$eval('.toc a', (as) => {
    const a = as.find((x) => x.textContent.includes('3.3'));
    return a ? a.getBoundingClientRect().width : 0;
  });
  assert.ok(link > d.cw, 'the 3.3 link is ' + link + 'px wide, which should exceed the list clientWidth ' + d.cw);
});

// Cursors: hover each drag / zoom target for real and read the cursor of the
// element actually under the pointer. The banned set is the ten keywords that
// Chromium on Windows draws from its own bitmaps, ignoring the user's pointer
// size and colour (see the matching scan in reader-design.test.js).
const BITMAP_CURSORS = ['col-resize', 'row-resize', 'grab', 'grabbing', 'zoom-in', 'zoom-out', 'cell', 'alias', 'copy', 'vertical-text'];
async function cursorAt(page, x, y) {
  return page.evaluate(([px, py]) => {
    const el = document.elementFromPoint(px, py);
    return el ? { cursor: getComputedStyle(el).cursor, el: el.className && el.className.baseVal !== undefined ? el.tagName : (el.id || el.className || el.tagName) } : null;
  }, [x, y]);
}
async function centreOf(page, sel) {
  return page.$eval(sel, (e) => { e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
}
check('desktop: drag and zoom targets use cursors that follow the system pointer settings', DESKTOP, async (page) => {
  const seen = {};
  const split = await centreOf(page, '.sidebar-splitter');
  await page.mouse.move(split.x, split.y);
  seen.splitter = await cursorAt(page, split.x, split.y);
  assert.strictEqual(seen.splitter.cursor, 'ew-resize', 'sidebar splitter ' + JSON.stringify(seen.splitter));
  const fig = await centreOf(page, '.content .graphviz');
  await page.mouse.move(fig.x, fig.y);
  seen.diagram = await cursorAt(page, fig.x, fig.y);
  assert.strictEqual(seen.diagram.cursor, 'pointer', 'diagram ' + JSON.stringify(seen.diagram));
  await page.mouse.click(fig.x, fig.y);
  await settle(page);
  const stage = await page.$eval('.lightbox-stage', (s) => { const r = s.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.mouse.move(stage.x, stage.y);
  seen.stage = await cursorAt(page, stage.x, stage.y);
  await page.mouse.down();
  await page.mouse.move(stage.x + 30, stage.y + 20, { steps: 4 });
  seen.panning = await cursorAt(page, stage.x + 30, stage.y + 20);
  const panningAttr = await page.$eval('.lightbox-stage', (s) => s.hasAttribute('data-panning'));
  await page.mouse.up();
  assert.ok(panningAttr, 'guard: the press really started a pan');
  for (const k of ['stage', 'panning']) {
    assert.strictEqual(seen[k].cursor, 'move', 'lightbox ' + k + ' ' + JSON.stringify(seen[k]));
  }
  for (const k of Object.keys(seen)) {
    assert.ok(BITMAP_CURSORS.indexOf(seen[k].cursor) === -1, k + ' uses a browser-bitmap cursor: ' + seen[k].cursor);
  }
});

// ── Theme (v3.9.0) ──────────────────────────────────────────────────────────
async function themeState(page) {
  return page.evaluate(() => {
    const b = document.getElementById('md2doc-theme-toggle');
    return { attr: document.documentElement.getAttribute('data-md2doc-theme'), bg: getComputedStyle(document.body).backgroundColor,
      icon: b.textContent, label: b.getAttribute('aria-label'), cursor: getComputedStyle(b).cursor };
  });
}
async function gotoTheme(page, url) { await page.goto(url || THEME_URL, { waitUntil: 'load' }); await loaded(page); }

check('desktop: theme starts light even when the OS asks for dark', DESKTOP, async (page) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await gotoTheme(page);
  const s = await themeState(page);
  assert.deepStrictEqual([s.attr, s.bg, s.icon], [null, 'rgb(255, 255, 255)', '☀']);
  assert.strictEqual(s.label, '淺色主題（按一下改為深色）');
  assert.strictEqual(s.cursor, 'pointer');
});
check('desktop: the bubble toggles dark and back, bottom-right', DESKTOP, async (page) => {
  await gotoTheme(page);
  const r = await page.$eval('#md2doc-theme-toggle', (b) => { const x = b.getBoundingClientRect(); const d = document.documentElement; return { right: d.clientWidth - x.right, bottom: d.clientHeight - x.bottom, w: x.width }; });
  assert.deepStrictEqual(r, { right: 20, bottom: 20, w: 40 });
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  let s = await themeState(page);
  assert.deepStrictEqual([s.attr, s.bg, s.icon, s.label], ['dark', 'rgb(27, 27, 29)', '☾', '深色主題（按一下改為淺色）']);
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  s = await themeState(page);
  assert.deepStrictEqual([s.attr, s.bg, s.icon], [null, 'rgb(255, 255, 255)', '☀']);
});
check('desktop: the dark choice survives a reload and is set before first paint', DESKTOP, async (page) => {
  await gotoTheme(page);
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  assert.strictEqual((await themeState(page)).attr, 'dark', 'guard: dark before the reload');
  await storedIn(page, 'md2doc-theme', 'dark');
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => { window.__attrAtDcl = document.documentElement.getAttribute('data-md2doc-theme'); });
  });
  await page.reload({ waitUntil: 'load' }); await loaded(page);
  const s = await themeState(page);
  assert.strictEqual(s.attr, 'dark');
  assert.strictEqual(await page.evaluate(() => window.__attrAtDcl), 'dark', 'attribute already set at DOMContentLoaded');
});
check('desktop: blocked storage keeps the page light and the toggle still works', DESKTOP, async (page) => {
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } });
  });
  await gotoTheme(page);
  assert.strictEqual((await themeState(page)).attr, null);
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  assert.strictEqual((await themeState(page)).attr, 'dark');
  assert.deepStrictEqual(errs, []);
});
// ── R8 (v3.13.1): contrast with alpha. The older checks took rgba(0,0,0,0.8) as opaque black.
// Injected as a string so every check shares one definition of "colour as drawn".
const CONTRAST_ALPHA_JS = `(() => {
  function rgba(s) { const n = (s.match(/[\\d.]+/g) || []).map(Number); return [n[0], n[1], n[2], n.length > 3 ? n[3] : 1]; }
  function over(fg, bg) { const a = fg[3]; return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1]; }
  function bgOf(el) {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const c = rgba(getComputedStyle(e).backgroundColor);
      if (c[3] === 0) continue;
      layers.push(c);
      if (c[3] === 1) break;
    }
    let base = [255, 255, 255, 1];
    if (layers.length && layers[layers.length - 1][3] === 1) base = layers.pop();
    while (layers.length) base = over(layers.pop(), base);
    return base;
  }
  function lum(c) { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); }
  function ratio(fgCss, el) {
    const bg = bgOf(el); const fg = over(rgba(fgCss), bg);
    const x = lum(fg), y = lum(bg);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }
  window.__c = { rgba, over, bgOf, ratio };
})();`;
check('desktop: dark text meets WCAG AA where it is actually drawn', DESKTOP, async (page) => {
  await gotoTheme(page);
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  const on = await themeState(page);
  assert.deepStrictEqual([on.attr, on.bg], ['dark', 'rgb(27, 27, 29)'], 'dark is actually on before measuring');
  await page.fill('#doc-search-input', 'zebrafinch'); await page.press('#doc-search-input', 'Enter'); await settle(page);
  await page.addScriptTag({ content: CONTRAST_ALPHA_JS });
  const pairs = await page.evaluate(() => {
    const sel = { body: '.content p', code: '.content :not(pre) > code', link: '.content a', toc: '.toc-list a', active: '.toc a.is-active', mark: 'mark.search-hit.is-selected', snippet: '.search-result-snippet' };
    const out = {};
    for (const k in sel) { const e = document.querySelector(sel[k]); if (e) out[k] = +window.__c.ratio(getComputedStyle(e).color, e).toFixed(2); }
    return out;
  });
  for (const k of ['body', 'code', 'link', 'toc', 'active', 'mark', 'snippet']) {
    assert.ok(typeof pairs[k] === 'number', k + ' was not measured: ' + JSON.stringify(pairs));
    assert.ok(pairs[k] >= 4.5, k + ' ' + pairs[k] + ' ' + JSON.stringify(pairs));
  }
});
check('phone: the toggle sits at the right end of the top bar, not floating', PHONE, async (page) => {
  await gotoTheme(page);
  const r = await page.evaluate(() => {
    const b = document.getElementById('md2doc-theme-toggle'); const bar = document.getElementById('mobile-bar');
    const x = b.getBoundingClientRect(); const y = bar.getBoundingClientRect();
    const cx = x.left + x.width / 2; const cy = x.top + x.height / 2;
    return { inBar: b.parentNode === bar, centreInBar: cx > y.left && cx < y.right && cy > y.top && cy < y.bottom,
      hit: document.elementFromPoint(cx, cy) === b, rightGap: Math.round(y.right - x.right), count: document.querySelectorAll('.md2doc-theme-toggle').length };
  });
  assert.deepStrictEqual(r, { inBar: true, centreInBar: true, hit: true, rightGap: 12, count: 1 });
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  assert.strictEqual((await themeState(page)).attr, 'dark');
});
check('phone: top bar text meets WCAG AA in light and dark, alpha included', PHONE, async (page) => {
  await gotoTheme(page);
  await page.addScriptTag({ content: CONTRAST_ALPHA_JS });
  // Self-test: black at 0.8 alpha over white is #333, ratio 12.63. An alpha-blind helper reads 21.
  const self = await page.evaluate(() => { const d = document.createElement('div'); d.style.background = '#fff'; document.body.appendChild(d); const r = window.__c.ratio('rgba(0, 0, 0, 0.8)', d); d.remove(); return +r.toFixed(2); });
  assert.strictEqual(self, 12.63, 'helper blends alpha');
  const ids = ['sidebar-toggle', 'mobile-bar-title', 'md2doc-theme-toggle'];
  const measure = () => page.evaluate((list) => list.map((id) => { const e = document.getElementById(id); return { id, ratio: +window.__c.ratio(getComputedStyle(e).color, e).toFixed(2) }; }), ids);
  const light = await measure();
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  assert.strictEqual((await themeState(page)).attr, 'dark', 'dark is on before measuring');
  const dark = await measure();
  for (const r of light.concat(dark)) assert.ok(r.ratio >= 4.5, r.id + ' ' + r.ratio + ' ' + JSON.stringify({ light, dark }));
});
check('desktop: resizing across 1080px moves the toggle between bubble and bar', DESKTOP, async (page) => {
  await gotoTheme(page);
  const where = () => page.evaluate(() => document.getElementById('md2doc-theme-toggle').parentNode.id || document.getElementById('md2doc-theme-toggle').parentNode.tagName);
  assert.strictEqual(await where(), 'BODY');
  await page.setViewportSize({ width: 900, height: 900 }); await settle(page);
  assert.strictEqual(await where(), 'mobile-bar');
  await page.setViewportSize({ width: 1440, height: 900 }); await settle(page);
  assert.strictEqual(await where(), 'BODY');
});
check('phone: a heading-less document keeps the toggle floating and raises no error', PHONE, async (page) => {
  const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await gotoTheme(page, PLAIN_URL);
  const r = await page.$eval('#md2doc-theme-toggle', (b) => { const x = b.getBoundingClientRect(); const d = document.documentElement; return { pos: getComputedStyle(b).position, right: d.clientWidth - x.right, bottom: d.clientHeight - x.bottom }; });
  assert.deepStrictEqual(r, { pos: 'fixed', right: 20, bottom: 20 });
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  assert.strictEqual((await themeState(page)).attr, 'dark');
  assert.deepStrictEqual(errs, []);
});

async function mermaidFill(page) {
  return page.$eval('.content .mermaid svg .node rect, .content .mermaid svg .node polygon', (r) => getComputedStyle(r).fill);
}
check('desktop: mermaid redraws dark and swaps back to the same light render', DESKTOP, async (page) => {
  await gotoTheme(page, THEME_LIVE_URL);
  const light = await mermaidFill(page);
  assert.strictEqual(light, 'rgb(234, 242, 253)', 'light primaryColor');
  await page.evaluate(() => { window.__runs = 0; const render = mermaid.render.bind(mermaid); mermaid.render = (a, b) => { window.__runs++; return render(a, b); }; });
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  assert.strictEqual(await mermaidFill(page), 'rgb(36, 54, 79)', 'dark primaryColor');
  assert.strictEqual(await page.$eval('.content .mermaid svg', (s) => s.hasAttribute('data-md2doc-recoloured')), true);
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  assert.strictEqual(await mermaidFill(page), light);
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  assert.strictEqual(await mermaidFill(page), 'rgb(36, 54, 79)');
  assert.strictEqual(await page.evaluate(() => window.__runs), 1, 'dark drawn once, then cached');
});
check('desktop: a saved dark choice draws mermaid dark on load', DESKTOP, async (page) => {
  await page.addInitScript(() => { try { localStorage.setItem('md2doc-theme', 'dark'); } catch (e) {} });
  await gotoTheme(page);
  assert.strictEqual(await mermaidFill(page), 'rgb(36, 54, 79)');
});
check('desktop: two quick toggles while dark is still drawing end light', DESKTOP, async (page) => {
  await gotoTheme(page, THEME_LIVE_URL);
  // __drawn: the delayed dark render has resolved. The light swap queued
  // behind it on the theme chain follows in that promise's continuations.
  await page.evaluate(() => { window.__runs = 0; window.__drawn = 0; const render = mermaid.render.bind(mermaid); mermaid.render = (a, b) => { window.__runs++; return new Promise((r) => setTimeout(r, 600)).then(() => render(a, b)).then((v) => { window.__drawn++; return v; }); }; });
  await page.click('#md2doc-theme-toggle'); await page.click('#md2doc-theme-toggle');
  await until(() => page.evaluate(() => window.__drawn), (n) => n >= 1);
  await themeSettled(page);
  assert.strictEqual((await themeState(page)).attr, null);
  assert.strictEqual(await mermaidFill(page), 'rgb(234, 242, 253)');
  assert.strictEqual(await page.evaluate(() => window.__runs), 1, 'one dark draw, then light from cache');
});
check('desktop: printing while dark shows the light mermaid render, then restores dark', DESKTOP, async (page) => {
  await gotoTheme(page);
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  assert.strictEqual(await mermaidFill(page), 'rgb(234, 242, 253)', 'light while printing');
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  assert.strictEqual(await mermaidFill(page), 'rgb(36, 54, 79)', 'dark again after print');
});

// ── v3.35.1: mermaid in dark, the diagram kinds whose colours or width came out
// for a light page. An ER entity's odd attribute rows (the first one included)
// were near-white under near-white text (1.02:1), an xychart's plate and a
// kanban card mermaid's light #f4f4f4, a packet's numbers black, a C4 relation
// #444444 on the dark page; a gantt was drawn dark at the window's width (1440)
// instead of its column's, so it ran off the right of the column. Measured from
// the page, baked (render time) and live (the page's own engine) alike.
const MERMAID_DARK_MD = ['# Mermaid dark', '',
  '## ER', '', '\x60\x60\x60mermaid', 'erDiagram', '  CUSTOMER ||--o{ ORDER : places',
  '  CUSTOMER {', '    string name', '    string custNumber PK', '    string sector', '  }',
  '  ORDER {', '    int orderNumber PK', '    string deliveryAddress', '  }', '\x60\x60\x60', '',
  '## Gantt', '', '\x60\x60\x60mermaid', 'gantt', '  title A Gantt Diagram', '  dateFormat YYYY-MM-DD',
  '  section Section', '    A task :a1, 2024-01-01, 30d', '    Another task :after a1, 20d',
  '  section Another', '    Task in Another :2024-01-12, 12d', '    another task :24d', '\x60\x60\x60', '',
  '## XY', '', '\x60\x60\x60mermaid', 'xychart-beta', '  title "Sales"', '  x-axis [jan, feb, mar]',
  '  y-axis "Revenue" 4000 --> 11000', '  bar [5000, 6000, 7500]', '\x60\x60\x60', '',
  '## Kanban', '', '\x60\x60\x60mermaid', 'kanban', '  Todo', '    [Write docs]', '  Done', '    [Ship]', '\x60\x60\x60', '',
  '## Packet', '', '\x60\x60\x60mermaid', 'packet-beta', '  0-15: "Source Port"', '  16-31: "Destination Port"', '\x60\x60\x60', '',
  '## C4', '', '\x60\x60\x60mermaid', 'C4Context', '  title System Context', '  Person(customer, "Customer", "A customer")',
  '  System(sys, "Banking", "Allows customers")', '  Rel(customer, sys, "Uses")', '\x60\x60\x60', ''];
const MERMAID_DARK_KINDS = ['er', 'gantt', 'xychart', 'kanban', 'packet', 'c4'];
let mermaidDarkUrl = null; let mermaidDarkLiveUrl = null;
const mermaidDark = () => mermaidDarkUrl || (mermaidDarkUrl = fixtureUrl('mermaid-dark', MERMAID_DARK_MD));
const mermaidDarkLive = () => mermaidDarkLiveUrl || (mermaidDarkLiveUrl = fixtureUrl('mermaid-dark-live', MERMAID_DARK_MD,
  { PUPPETEER_EXECUTABLE_PATH: path.join(tmpDir, 'no-such-browser') }));
// Every label of one diagram, with the colour it is drawn in over what is painted
// under its centre (elementsFromPoint: the shapes a press would reach, the label's
// own elements skipped), each layer's fill alpha x fill-opacity x opacity composited
// over the page. → [{ text, ratio }] for the labels on screen.
const MERMAID_INK_JS = `(() => {
  function rgba(s) { const m = /rgba?\\(([^)]+)\\)/.exec(s || ''); if (!m) return null; const n = m[1].split(/[ ,\\/]+/).filter(Boolean).map(Number); return [n[0], n[1], n[2], n.length > 3 ? n[3] : 1]; }
  function over(t, b) { const a = t[3]; return [t[0] * a + b[0] * (1 - a), t[1] * a + b[1] * (1 - a), t[2] * a + b[2] * (1 - a), 1]; }
  function lum(c) { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); }
  function alphaOf(e) { let a = 1; for (let x = e; x && x.nodeType === 1; x = x.parentElement) a *= +getComputedStyle(x).opacity; return a; }
  function bgAt(x, y, label) {
    const layers = [];
    for (const e of document.elementsFromPoint(x, y)) {
      if (label.contains(e) || e.closest('text')) continue;
      const cs = getComputedStyle(e); let c = null;
      if (e instanceof SVGElement) { if (/^(rect|path|polygon|circle|ellipse)$/.test(e.tagName)) { c = rgba(cs.fill); if (c) c[3] *= +cs.fillOpacity * alphaOf(e); } }
      else c = rgba(cs.backgroundColor);
      if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
    }
    let base = rgba(getComputedStyle(document.body).backgroundColor);
    if (layers.length && layers[layers.length - 1][3] >= 1) base = layers.pop();
    while (layers.length) base = over(layers.pop(), base);
    return base;
  }
  window.__mermaidInk = (svg) => {
    const out = [];
    svg.querySelectorAll('text, tspan, foreignObject p, foreignObject span').forEach((t) => {
      if (t.tagName === 'text' && t.querySelector('tspan')) return;
      if (!(t instanceof SVGElement) && t.querySelector('p, span')) return;
      const s = (t.textContent || '').trim(); if (!s) return;
      const cs = getComputedStyle(t); if (cs.visibility === 'hidden' || cs.display === 'none') return;
      const r = t.getBoundingClientRect(); if (!r.width || r.top < 0 || r.bottom > innerHeight) return;
      const label = t.closest('foreignObject') || t;
      const bg = bgAt(r.left + r.width / 2, r.top + r.height / 2, label);
      const ink = rgba(t instanceof SVGElement ? cs.fill : cs.color); if (!ink) return;
      ink[3] *= alphaOf(t);
      const fg = over(ink, bg); const x = lum(fg), y = lum(bg);
      out.push({ text: s, ratio: +((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)).toFixed(2) });
    });
    return out;
  };
})();`;
async function mermaidInk(page) {
  await page.addScriptTag({ content: MERMAID_INK_JS });
  const out = {};
  for (const kind of MERMAID_DARK_KINDS) {
    out[kind] = await page.evaluate((k) => {
      const svg = document.querySelector('.content .mermaid svg[aria-roledescription="' + k + '"]');
      if (!svg) return null;
      svg.closest('.mermaid').scrollIntoView({ block: 'center' });
      return window.__mermaidInk(svg);
    }, kind);
  }
  return out;
}
function assertMermaidInk(ink, theme) {
  for (const kind of MERMAID_DARK_KINDS) {
    assert.ok(Array.isArray(ink[kind]) && ink[kind].length > 0, theme + ' ' + kind + ' has labels measured: ' + JSON.stringify(ink[kind]));
    for (const l of ink[kind]) assert.ok(l.ratio >= 4.5, theme + ' ' + kind + ' "' + l.text + '" ' + l.ratio + ':1 ' + JSON.stringify(ink[kind]));
  }
  // The reported row by name: the ER's first attribute row (CUSTOMER's "string name").
  const first = ink.er.filter((l) => l.text === 'name');
  assert.strictEqual(first.length, 1, theme + ' the first attribute row is measured: ' + JSON.stringify(ink.er));
}
async function liveDarkDrawn(page) {
  return page.evaluate(() => [].slice.call(document.querySelectorAll('.content .mermaid svg')).filter((s) => s.hasAttribute('data-md2doc-live')).length);
}
for (const [label, url] of [['baked', mermaidDark], ['live', mermaidDarkLive]]) {
  check('desktop: mermaid labels meet 4.5:1 in light and dark (ER attribute rows, xychart, kanban, packet, C4; ' + label + ')', DESKTOP, async (page) => {
    await gotoTheme(page, url());
    assertMermaidInk(await mermaidInk(page), 'light');
    await page.click('#md2doc-theme-toggle'); await themeSettled(page);
    assert.strictEqual((await themeState(page)).attr, 'dark');
    assert.strictEqual(await liveDarkDrawn(page), MERMAID_DARK_KINDS.length, 'every diagram shows its dark render');
    assertMermaidInk(await mermaidInk(page), 'dark');
  });
  check('desktop: a dark gantt is laid out for its column like its light twin and fits it (' + label + ')', DESKTOP, async (page) => {
    await gotoTheme(page, url());
    const geo = () => page.evaluate(() => {
      const svg = document.querySelector('.content .mermaid svg[aria-roledescription="gantt"]'); const host = svg.closest('.mermaid');
      const s = svg.getBoundingClientRect(); const h = host.getBoundingClientRect();
      return { vbWidth: svg.viewBox.baseVal.width, live: svg.hasAttribute('data-md2doc-live'), overRight: +(s.right - h.right).toFixed(1),
        overLeft: +(h.left - s.left).toFixed(1), hostScroll: host.scrollWidth - host.clientWidth, hostWidth: host.clientWidth };
    });
    const light = await geo();
    assert.strictEqual(light.live, false, 'light first');
    await page.click('#md2doc-theme-toggle'); await themeSettled(page);
    const dark = await geo();
    assert.strictEqual(dark.live, true, 'the dark render is shown: ' + JSON.stringify(dark));
    assert.strictEqual(dark.vbWidth, light.vbWidth, "dark drawn at the light one's width: " + JSON.stringify({ light, dark }));
    assert.ok(dark.overRight <= 0.5 && dark.overLeft <= 0.5, 'the svg sits inside its column: ' + JSON.stringify({ light, dark }));
    assert.strictEqual(dark.hostScroll, 0, 'nothing to scroll sideways: ' + JSON.stringify({ light, dark }));
  });
}

async function gvState(page) {
  return page.$eval('.content .graphviz svg', (svg) => {
    const node = svg.querySelector('g.node polygon'); const text = svg.querySelector('g.node text'); const edge = svg.querySelector('g.edge path');
    return { node: getComputedStyle(node).fill, text: getComputedStyle(text).fill, edge: getComputedStyle(edge).stroke, flagged: svg.hasAttribute('data-md2doc-recoloured') };
  });
}
check('desktop: graphviz follows dark and restores its own colours exactly', DESKTOP, async (page) => {
  await gotoTheme(page);
  const light = await gvState(page);
  assert.deepStrictEqual(light, { node: 'rgb(144, 202, 249)', text: 'rgb(0, 0, 0)', edge: 'rgb(0, 0, 0)', flagged: false });
  const before = await page.$$eval('.content .graphviz svg *', (els) => els.map((e) => e.getAttribute('style')));
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  const dark = await gvState(page);
  assert.strictEqual(dark.text, 'rgb(227, 227, 227)', 'black label text becomes #e3e3e3');
  assert.strictEqual(dark.edge, 'rgb(196, 199, 204)', 'black edge becomes ink #c4c7cc');
  assert.notStrictEqual(dark.node, light.node, 'light blue fill is darkened');
  assert.ok(dark.flagged);
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  assert.deepStrictEqual(await gvState(page), light);
  const after = await page.$$eval('.content .graphviz svg *', (els) => els.map((e) => e.getAttribute('style')));
  assert.deepStrictEqual(after, before, 'every style attribute restored');
});
// ── R8 (v3.13.1): print restore for graphviz and WaveDrom, like the mermaid one above.
// GUARD: pins existing behaviour, expected green when written (R3); can-fail evidence is in the task report.
async function printState(page) {
  return page.evaluate(() => {
    const gv = document.querySelector('.content .graphviz svg');
    const wd = document.querySelector('[id^="WaveDrom_Display_"] svg');
    return { gvText: getComputedStyle(gv.querySelector('g.node text')).fill, gvEdge: getComputedStyle(gv.querySelector('g.edge path')).stroke,
      gvFlag: gv.hasAttribute('data-md2doc-recoloured'), wdText: getComputedStyle(wd.querySelector('text')).fill, wdFlag: wd.hasAttribute('data-md2doc-recoloured'),
      styles: [].slice.call(gv.querySelectorAll('*')).concat([].slice.call(wd.querySelectorAll('*'))).map((e) => e.getAttribute('style')) };
  });
}
check('desktop: printing while dark shows light graphviz and WaveDrom, then restores dark', DESKTOP, async (page) => {
  await gotoTheme(page);
  const light = await printState(page);
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  const dark = await printState(page);
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  const printing = await printState(page);
  assert.deepStrictEqual(printing, light, 'light while printing');
  assert.deepStrictEqual({ gvText: light.gvText, gvEdge: light.gvEdge, gvFlag: light.gvFlag, wdText: light.wdText, wdFlag: light.wdFlag }, { gvText: 'rgb(0, 0, 0)', gvEdge: 'rgb(0, 0, 0)', gvFlag: false, wdText: 'rgb(0, 65, 196)', wdFlag: false });
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  const back = await printState(page);
  assert.deepStrictEqual(back, dark, 'dark again after print');
  assert.strictEqual(dark.wdText, 'rgb(160, 186, 238)');
  assert.strictEqual(dark.gvText, 'rgb(227, 227, 227)');
});
// ── R7 (v3.13.1): a text picks between its author colour and the dark rule's
// replacement, whichever reads better on the FINAL dark fill of its own shape.
// One fixture, shared with the inline-svg plate check below (which appends a line).
const D10_MD = ['# D10 fills', '', '## 1. Graphviz', '',
  '\x60\x60\x60dot', 'digraph { node [shape=box, style=filled];',
  '  mid [label="MID888", fillcolor="#888888", fontcolor="#222222"];',
  '  mid2 [label="MID777", fillcolor="#777777", fontcolor="#000000"];',
  '  blue [label="BLUE", fillcolor="#4a90d9", fontcolor="#111111"];',
  '  light [label="LIGHT", fillcolor="#e0e0e0"];',
  '  mid -> light; mid2 -> blue; }', '\x60\x60\x60', '',
  // Fix round 1: a text sits on whatever shape is painted under it, not on its
  // node's first shape — register tables (a polygon per cell), a white node in a
  // filled cluster, saturated author text on a toned fill.
  '\x60\x60\x60dot', 'digraph { node [shape=plaintext];',
  '  reg1 [label=<<table border="0" cellborder="1" cellspacing="0"><tr><td bgcolor="#4a90d9">REGHDR</td></tr><tr><td>BODYDEF</td></tr>' +
    '<tr><td bgcolor="white">BODYWHITE</td></tr><tr><td bgcolor="lightgrey">BODYLG</td></tr></table>>];',
  '  reg2 [label=<<table border="0" cellborder="1" cellspacing="0"><tr><td bgcolor="#888888">HDR888</td></tr><tr><td>BODY2</td></tr></table>>];',
  '  htm [label=<<table bgcolor="#888888"><tr><td><font color="#222222">HTMLT</font></td><td bgcolor="#e0e0e0"><font color="#222222">HTMLC</font></td></tr></table>>];',
  '  amber [shape=box, style=filled, label="AMBERBLUE", fillcolor="#ffd54f", fontcolor="#1565c0"];',
  '  greyblue [shape=box, style=filled, label="GREYBLUE", fillcolor="#c0c0c0", fontcolor="#0000cc"];',
  '  subgraph cluster_x { label="CLUS"; style=filled; fillcolor="#888888"; fontcolor="#222222"; inner [shape=box, style=filled, label="INNER", fillcolor="#ffffff"]; }',
  // Fix round 2: semi-transparent fills (graphviz #RRGGBBAA → fill-opacity) are composited.
  '  alpha [shape=box, style=filled, label="ALPHA", fillcolor="#88888833", fontcolor="#222222"];',
  '  alpha2 [shape=box, style=filled, label="ALPHA2", fillcolor="#4a90d940", fontcolor="#111111"];',
  '  talpha [label=<<table border="0" cellborder="1" cellspacing="0"><tr><td bgcolor="#88888833">TALPHA</td></tr></table>>];',
  '  reg1 -> reg2 -> htm; amber -> greyblue -> inner; alpha -> alpha2 -> talpha; }', '\x60\x60\x60', '',
  '## 2. Mermaid', '',
  '\x60\x60\x60mermaid', 'graph LR', '  A[MIDM] --> B[Plain]', '  C((MCIRC)) --> F[MBOX]', '  style A fill:#888888,color:#222222',
  '  style C fill:#888888,color:#222222', '  style F fill:#ffd54f,color:#1565c0', '\x60\x60\x60', ''];
let d10Url = null;
const d10 = () => d10Url || (d10Url = fixtureUrl('d10', D10_MD));
// Every graphviz and mermaid text, measured the way the browser paints it: the
// filled svg shapes under the text's centre (elementsFromPoint, after scrolling
// it into view), each with its alpha (fill alpha x fill-opacity x opacity),
// composited down to the first opaque one or the body. Plain values only.
function leafContrast(page) {
  return page.evaluate(() => {
    function f(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    function parse(s) { const n = (String(s).match(/[\d.]+/g) || []).map(Number); return n.length < 3 ? null : [n[0], n[1], n[2], n.length > 3 ? n[3] : 1]; }
    function lum(c) { return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); }
    const leaves = [];
    document.querySelectorAll('.content .graphviz svg text, .content .mermaid svg text').forEach((t) => { if (t.textContent.trim()) leaves.push([t, 'fill']); });
    document.querySelectorAll('.content .mermaid svg foreignObject *').forEach((e) => {
      if ([].some.call(e.childNodes, (c) => c.nodeType === 3 && c.textContent.trim())) leaves.push([e, 'color']);
    });
    const out = {};
    for (const [el, prop] of leaves) {
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      const layers = []; let by = 'body';
      for (const s of document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2)) {
        if (s === el || el.contains(s) || s.contains(el)) continue;
        if (s.namespaceURI !== 'http://www.w3.org/2000/svg' || !/^(polygon|ellipse|path|rect|circle)$/i.test(s.tagName)) continue;
        const cs = getComputedStyle(s); const fl = parse(cs.fill);
        if (!fl) continue;
        let a = fl[3] * Number(cs.fillOpacity) * Number(cs.opacity);
        for (let p = s.parentElement; p && p.tagName.toLowerCase() !== 'svg'; p = p.parentElement) a *= Number(getComputedStyle(p).opacity);
        if (a <= 0) continue;
        layers.push([fl, a]); by = (by === 'body' ? '' : by + '<') + s.tagName + (a < 1 ? '@' + a.toFixed(2) : '');
        if (a >= 1) break;
      }
      let under = parse(getComputedStyle(document.body).backgroundColor).slice(0, 3);
      for (let i = layers.length - 1; i >= 0; i--) { const [c, a] = layers[i]; under = under.map((v, j) => c[j] * a + v * (1 - a)); }
      const own = getComputedStyle(el)[prop]; const a = lum(parse(own)); const b = lum(under);
      out[el.textContent.trim()] = { own, under: 'rgb(' + under.map(Math.round).join(', ') + ')', by,
        ratio: Math.round((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) * 100) / 100 };
    }
    return out;
  });
}
// WCAG ratio of each node's text in the FIRST graphviz block against its own
// shape (the body background where the shape is transparent), as plain values.
function pairs(page) {
  return page.evaluate(() => {
    function f(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    function parse(s) { const n = (s.match(/[\d.]+/g) || []).map(Number); return n.length < 3 ? null : [n[0], n[1], n[2], n.length > 3 ? n[3] : 1]; }
    function lum(c) { return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); }
    const out = {};
    document.querySelector('.content .graphviz svg').querySelectorAll('g.node').forEach((g) => {
      const t = g.querySelector('text'); const s = g.querySelector('polygon');
      const text = getComputedStyle(t).fill; const shape = getComputedStyle(s).fill;
      let under = parse(shape);
      if (!under || under[3] === 0) under = parse(getComputedStyle(document.body).backgroundColor);
      const a = lum(parse(text)); const b = lum(under);
      out[t.textContent.trim()] = { text, shape, ratio: Math.round((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) * 100) / 100 };
    });
    return out;
  });
}
function mermaidMid(page) {
  return page.evaluate(() => {
    const n = [].find.call(document.querySelectorAll('.content .mermaid svg g.node'), (g) => /MIDM/.test(g.textContent));
    if (!n) return null;
    const label = [].find.call(n.querySelectorAll('foreignObject *'), (e) => [].some.call(e.childNodes, (c) => c.nodeType === 3 && /MIDM/.test(c.textContent)));
    const shape = [].find.call(n.querySelectorAll('polygon, ellipse, path, rect'), (e) => !e.closest('foreignObject'));
    return { color: label ? getComputedStyle(label).color : null, fill: shape ? getComputedStyle(shape).fill : null,
      live: n.ownerSVGElement.hasAttribute('data-md2doc-live') };
  });
}
for (const [label, vp] of [['desktop', DESKTOP], ['phone', PHONE]]) {
  check(label + ': dark fills: author text on a mid fill keeps its contrast', vp, async (page) => {
    await gotoTheme(page, d10());
    const light = await pairs(page);
    assert.deepStrictEqual(Object.keys(light).sort(), ['BLUE', 'LIGHT', 'MID777', 'MID888'], 'guard: four graphviz nodes ' + JSON.stringify(light));
    const before = await page.$$eval('.content .graphviz svg *', (els) => els.map((e) => e.getAttribute('style')));
    await page.click('#md2doc-theme-toggle'); await themeSettled(page);
    const dark = await pairs(page);
    const pin = { MID888: 'rgb(34, 34, 34)', MID777: 'rgb(0, 0, 0)', BLUE: 'rgb(17, 17, 17)' };
    for (const k of Object.keys(pin)) {
      assert.ok(dark[k].ratio >= Math.min(4.5, light[k].ratio), k + ' dark ' + JSON.stringify(dark[k]) + ' light ' + JSON.stringify(light[k]));
      assert.strictEqual(dark[k].text, pin[k], k + ' keeps its author text colour ' + JSON.stringify(dark[k]));
    }
    // #e0e0e0 (L≈0.745) is toned dark, not made transparent: the author's black loses to #e3e3e3.
    assert.strictEqual(dark.LIGHT.text, 'rgb(227, 227, 227)', 'LIGHT ' + JSON.stringify(dark.LIGHT));
    assert.ok(dark.LIGHT.ratio >= 4.5, 'LIGHT ' + JSON.stringify(dark.LIGHT));
    await page.click('#md2doc-theme-toggle'); await themeSettled(page);
    const after = await page.$$eval('.content .graphviz svg *', (els) => els.map((e) => e.getAttribute('style')));
    assert.deepStrictEqual(after, before, 'every style attribute restored');
  });
  check(label + ': dark fills: a live mermaid label on a mid fill keeps its author colour', vp, async (page) => {
    await gotoTheme(page, d10());
    const light = await mermaidMid(page);
    assert.deepStrictEqual(light && [light.color, light.fill], ['rgb(34, 34, 34)', 'rgb(136, 136, 136)'], 'guard: measured light label/fill ' + JSON.stringify(light));
    await page.click('#md2doc-theme-toggle'); await themeSettled(page);
    const dark = await mermaidMid(page);
    assert.strictEqual(dark && dark.live, true, 'guard: the live dark render is shown ' + JSON.stringify(dark));
    assert.strictEqual(dark.fill, 'rgb(136, 136, 136)', 'guard: the author fill is untouched ' + JSON.stringify(dark));
    assert.strictEqual(dark.color, 'rgb(34, 34, 34)', 'label keeps #222 ' + JSON.stringify(dark));
  });
  check(label + ': dark fills: every diagram text keeps min(4.5, its light contrast) on what is painted under it', vp, async (page) => {
    await gotoTheme(page, d10());
    const light = await leafContrast(page);
    const want = ['MID888', 'MID777', 'BLUE', 'LIGHT', 'REGHDR', 'BODYDEF', 'BODYWHITE', 'BODYLG', 'HDR888', 'BODY2', 'HTMLT', 'HTMLC',
      'AMBERBLUE', 'GREYBLUE', 'CLUS', 'INNER', 'ALPHA', 'ALPHA2', 'TALPHA', 'MIDM', 'Plain', 'MCIRC', 'MBOX'];
    assert.deepStrictEqual(want.filter((k) => !light[k]), [], 'guard: every fixture text is measured ' + JSON.stringify(Object.keys(light)));
    const before = await page.$$eval('.content .graphviz svg *', (els) => els.map((e) => e.getAttribute('style')));
    await page.click('#md2doc-theme-toggle'); await themeSettled(page);
    const dark = await leafContrast(page);
    const short = Object.keys(light).filter((k) => !dark[k] || dark[k].ratio < Math.min(4.5, light[k].ratio))
      .map((k) => k + ' light ' + JSON.stringify(light[k]) + ' dark ' + JSON.stringify(dark[k]));
    assert.deepStrictEqual(short, [], 'texts below min(4.5, light contrast) in dark');
    await page.click('#md2doc-theme-toggle'); await themeSettled(page);
    const after = await page.$$eval('.content .graphviz svg *', (els) => els.map((e) => e.getAttribute('style')));
    assert.deepStrictEqual(after, before, 'every graphviz style attribute restored');
  });
  // Fix round 2: a diagram that has no geometry while the theme flips (display:none)
  // pairs each text with its own node's shape instead of falling back to #e3e3e3.
  check(label + ': dark fills: a diagram hidden while toggling still pairs text with its node', vp, async (page) => {
    await gotoTheme(page, d10());
    const lightAll = await leafContrast(page);
    await page.evaluate(() => { document.querySelectorAll('.content .graphviz').forEach((g) => { g.style.display = 'none'; }); });
    await page.click('#md2doc-theme-toggle'); await themeSettled(page);
    await page.evaluate(() => { document.querySelectorAll('.content .graphviz').forEach((g) => { g.style.display = ''; }); });
    await settle(page);
    const dark = await pairs(page);
    // Fix round 3: a multi-cell table node must not pair every cell's text with its
    // first cell. These rows passed at base (old rule) and must still pass hidden.
    const darkAll = await leafContrast(page);
    const rows = ['BODYDEF', 'BODYWHITE', 'BODYLG', 'BODY2', 'HTMLC'];
    const short = rows.filter((k) => !darkAll[k] || darkAll[k].ratio < Math.min(4.5, lightAll[k].ratio))
      .map((k) => k + ' light ' + JSON.stringify(lightAll[k]) + ' dark ' + JSON.stringify(darkAll[k]));
    assert.deepStrictEqual(short, [], 'hidden table rows below min(4.5, light contrast)');
    assert.strictEqual(dark.MID888.text, 'rgb(34, 34, 34)', 'MID888 keeps #222 on its #888 node ' + JSON.stringify(dark.MID888));
    assert.ok(dark.MID888.ratio >= 4.49, 'MID888 ' + JSON.stringify(dark.MID888));
    assert.strictEqual(dark.LIGHT.text, 'rgb(227, 227, 227)', 'LIGHT ' + JSON.stringify(dark.LIGHT));
  });
  // Fix round 3: the toggle reads its geometry before the theme flips, so no getBBox
  // runs in the click once the dark attribute is set (that read forces a layout of
  // the whole restyled page) — on the first toggle (light-drawn mermaid with an
  // author-styled node) and on a later one (the cached live dark mermaid is swapped in).
  check(label + ': dark fills: the toggle reads no diagram geometry after the theme flips', vp, async (page) => {
    await gotoTheme(page, d10());
    const darkClick = () => page.evaluate(() => {
      const st = { post: 0, pre: 0 };
      const o = SVGGraphicsElement.prototype.getBBox;
      SVGGraphicsElement.prototype.getBBox = function () {
        if (document.documentElement.getAttribute('data-md2doc-theme') === 'dark') st.post++; else st.pre++;
        return o.apply(this, arguments);
      };
      try { document.getElementById('md2doc-theme-toggle').click(); } finally { SVGGraphicsElement.prototype.getBBox = o; }
      return Object.assign(st, { dark: document.documentElement.getAttribute('data-md2doc-theme') === 'dark' });
    });
    const first = await darkClick();
    assert.strictEqual(first.dark, true, 'guard: dark after the first click');
    assert.ok(first.pre > 0, 'guard: geometry was read before the flip ' + JSON.stringify(first));
    assert.strictEqual(first.post, 0, 'first toggle: getBBox after the flip ' + JSON.stringify(first));
    await themeSettled(page);
    assert.strictEqual((await mermaidMid(page)).live, true, 'guard: the live dark mermaid is drawn');
    await page.click('#md2doc-theme-toggle'); await themeSettled(page);
    const second = await darkClick();
    assert.strictEqual(second.dark, true, 'guard: dark after the second click');
    assert.strictEqual(second.post, 0, 'later toggle: getBBox after the flip ' + JSON.stringify(second));
    await themeSettled(page);
    const m = await mermaidMid(page);
    assert.deepStrictEqual([m.live, m.color], [true, 'rgb(34, 34, 34)'], 'the swapped-in live label still keeps #222 ' + JSON.stringify(m));
  });
}
// R7 甲: a Markdown-native inline svg sits on a white plate in dark, inked #1f2328.
const INLINE_SVG = '<svg id="inl" width="200" height="60" xmlns="http://www.w3.org/2000/svg"><rect x="1" y="1" width="198" height="58" fill="none" stroke="#000"/>' +
  '<text id="inltext" x="10" y="35" font-size="16">INLINE SVG</text><circle id="inldot" cx="180" cy="30" r="10" fill="currentColor"/></svg>';
let d10InlineUrl = null;
const d10Inline = () => d10InlineUrl || (d10InlineUrl = fixtureUrl('d10-inline', D10_MD.concat(['## 3. Inline', '', INLINE_SVG, ''])));
function inlineState(page) {
  return page.evaluate(() => {
    function f(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    function lum(s) { const c = s.match(/[\d.]+/g).slice(0, 3).map(Number); return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); }
    const s = document.getElementById('inl'); const cs = getComputedStyle(s);
    const text = getComputedStyle(document.getElementById('inltext')).fill;
    const a = lum(text); const b = lum(cs.backgroundColor);
    return { wrapped: !!s.parentElement && s.parentElement.classList.contains('inline-svg'),
      backgroundColor: cs.backgroundColor, boxShadow: cs.boxShadow, color: cs.color,
      dot: getComputedStyle(document.getElementById('inldot')).fill, text,
      ratio: Math.round((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) * 100) / 100 };
  });
}
for (const [label, vp] of [['desktop', DESKTOP], ['phone', PHONE]]) {
  check(label + ': dark fills: inline svg sits on a white plate in dark only', vp, async (page) => {
    await gotoTheme(page, d10Inline());
    const light = await inlineState(page);
    assert.strictEqual(light.wrapped, true, 'the native svg is wrapped in .inline-svg ' + JSON.stringify(light));
    assert.deepStrictEqual([light.backgroundColor, light.boxShadow], ['rgba(0, 0, 0, 0)', 'none'], 'light: no plate ' + JSON.stringify(light));
    await page.click('#md2doc-theme-toggle'); await themeSettled(page);
    const dark = await inlineState(page);
    assert.strictEqual(dark.backgroundColor, 'rgb(255, 255, 255)', 'dark: white plate ' + JSON.stringify(dark));
    assert.strictEqual(dark.color, 'rgb(31, 35, 40)', 'dark: plate ink #1f2328 ' + JSON.stringify(dark));
    assert.strictEqual(dark.dot, 'rgb(31, 35, 40)', 'dark: currentColor follows the plate ink ' + JSON.stringify(dark));
    assert.ok(dark.ratio >= 4.5, 'dark: the text reads on the plate ' + JSON.stringify(dark));
  });
}
// v3.17.4 E5: every Markdown-native inline svg is plated in dark, not only the svg-only ones.
const E5_SVG = '<svg width="40" height="20" xmlns="http://www.w3.org/2000/svg"><text x="2" y="14">S</text></svg>';
const E5_MD = ['# E5', '', '- ' + E5_SVG, '- plain', '', 'Between.', '', '- a ' + E5_SVG, '- tight text', '', 'Between.', '', '- a ' + E5_SVG, '', '- loose', '', 'Text ' + E5_SVG + ' more.', '',
  '\x60\x60\x60dot', 'digraph { a -> b }', '\x60\x60\x60', ''];
let e5Url = null;
const e5 = () => e5Url || (e5Url = fixtureUrl('e5', E5_MD));
for (const [label, vp] of [['desktop', DESKTOP], ['phone', PHONE]]) {
  check(label + ': v3174 E5: dark plates every inline svg beside text or in a tight item, not a diagram', vp, async (page) => {
    await gotoTheme(page, e5());
    const read = () => page.evaluate(() => {
      const bg = (el) => getComputedStyle(el).backgroundColor;
      const svgs = Array.from(document.querySelectorAll('.content > ul > li svg, .content > p svg')).filter((s) => !s.closest('.graphviz'));
      return { n: svgs.length, bgs: svgs.map(bg), graph: bg(document.querySelector('.content .graphviz svg')) };
    });
    const light = await read();
    assert.deepStrictEqual(light, { n: 4, bgs: ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'], graph: 'rgba(0, 0, 0, 0)' });
    await page.click('#md2doc-theme-toggle'); await themeSettled(page);
    const W = 'rgb(255, 255, 255)';
    assert.deepStrictEqual(await read(), { n: 4, bgs: [W, W, W, W], graph: 'rgba(0, 0, 0, 0)' });
  });
}
// A task item puts its svg inside span.task-text (tight: li > .task-text, loose: li > p > .task-text);
// the edit page plates the same item, so the reader must too (R14).
const E5_TASK_MD = ['# E5 task', '', '- [ ] a ' + E5_SVG, '- [ ] ' + E5_SVG, '- [x] b', '', 'Between.', '',
  '- [ ] c ' + E5_SVG, '', '- [ ] ' + E5_SVG, '', '- [ ] d', ''];
let e5TaskUrl = null;
const e5Task = () => e5TaskUrl || (e5TaskUrl = fixtureUrl('e5-task', E5_TASK_MD));
for (const [label, vp] of [['desktop', DESKTOP], ['phone', PHONE]]) {
  check(label + ': v3174 E5: dark plates an svg in a tight or loose task item, with or without text beside it', vp, async (page) => {
    await gotoTheme(page, e5Task());
    const read = () => page.evaluate(() => Array.from(document.querySelectorAll('.content li.task-item svg')).map((s) =>
      (s.parentElement.classList.contains('task-text') ? (s.closest('p') ? 'loose ' : 'tight ') : 'other ') + getComputedStyle(s).backgroundColor));
    const T = 'rgba(0, 0, 0, 0)'; const W = 'rgb(255, 255, 255)';
    assert.deepStrictEqual(await read(), ['tight ' + T, 'tight ' + T, 'loose ' + T, 'loose ' + T]);
    await page.click('#md2doc-theme-toggle'); await themeSettled(page);
    assert.deepStrictEqual(await read(), ['tight ' + W, 'tight ' + W, 'loose ' + W, 'loose ' + W]);
  });
}
check('desktop: WaveDrom stays recoloured through its later redraw passes', DESKTOP, async (page) => {
  await page.addInitScript(() => { try { localStorage.setItem('md2doc-theme', 'dark'); } catch (e) {} });
  await gotoTheme(page);
  const r = await page.$eval('[id^="WaveDrom_Display_"] svg', (svg) => {
    function f(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    const offenders = [];
    svg.querySelectorAll('text').forEach((t) => {
      const m = /rgba?\(([^)]+)\)/.exec(getComputedStyle(t).fill);
      if (!m) return;
      const c = m[1].split(',').map(parseFloat);
      const L = 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
      if (L < 0.35) offenders.push(t.textContent + ' ' + getComputedStyle(t).fill);
    });
    return { flagged: svg.hasAttribute('data-md2doc-recoloured'), text: getComputedStyle(svg.querySelector('text')).fill, offenders };
  });
  // The first <text> is the lane name, WaveDrom blue #0041c4. Spec D10: a
  // saturated colour (HSL s > 0.25) keeps its hue at L 0.78 -> rgb(160, 186, 238).
  assert.deepStrictEqual(r, { flagged: true, text: 'rgb(160, 186, 238)', offenders: [] });
});
// WaveDrom puts a white <rect> under every edge label (render-label.js: g > rect + text, inside
// wavearcs_N). D10 used to make it transparent like any near-white fill, so in dark the edge and
// the waveform ran straight through the label text. It must take the page colour instead; every
// other near-white fill (the graphviz white node here) still goes transparent.
check('desktop: dark WaveDrom edge labels keep a page-coloured backing, other white fills still go transparent', DESKTOP, async (page) => {
  const url = fixtureUrl('wave-label-bg', ['# Wave labels', '', '## 1. A', '',
    '\x60\x60\x60wavedrom',
    '{ "signal": [ { "name": "a", "wave": "01..0.", "node": ".A" }, { "name": "b", "wave": "0..1.0", "node": "...B" }, { "name": "c", "wave": "0...1.", "node": "....E" } ],',
    '  "edge": ["A~>B frame armed", "E re-arm window"] }',
    '\x60\x60\x60', '',
    '\x60\x60\x60dot', 'digraph { node [shape=box, style=filled, fillcolor=white]; w -> v; }', '\x60\x60\x60', '']);
  await gotoTheme(page, url);
  const read = () => page.evaluate(() => {
    const svg = document.querySelector('.content [id^="WaveDrom_Display_"] svg');
    const backs = [...svg.querySelectorAll('[id^="wavearcs"] rect')].filter((r) => r.nextElementSibling && r.nextElementSibling.tagName === 'text');
    const label = (t) => backs.find((r) => r.nextElementSibling.textContent === t);
    const gvNode = document.querySelector('.content .graphviz svg g.node polygon');
    return { frame: getComputedStyle(label('frame armed')).fill, note: getComputedStyle(label('re-arm window')).fill,
      styles: backs.map((r) => r.getAttribute('style')), gv: getComputedStyle(gvNode).fill };
  });
  const light = await read();
  assert.deepStrictEqual([light.frame, light.note], ['rgb(255, 255, 255)', 'rgb(255, 255, 255)'], JSON.stringify(light));
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  const dark = await read();
  assert.deepStrictEqual([dark.frame, dark.note], ['rgb(27, 27, 29)', 'rgb(27, 27, 29)'], 'label backings take the dark page colour ' + JSON.stringify(dark));
  assert.ok(dark.gv === 'rgba(0, 0, 0, 0)' || dark.gv === 'transparent', 'graphviz white node still goes transparent ' + JSON.stringify(dark));
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  assert.strictEqual((await read()).frame, 'rgb(255, 255, 255)', 'printing while dark shows the white backing');
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  assert.deepStrictEqual((await read()).styles, light.styles, 'every backing style attribute restored exactly');
});
check('desktop: images sit on a white plate in dark only', DESKTOP, async (page) => {
  await gotoTheme(page);
  const bg = () => page.$eval('.content img', (i) => getComputedStyle(i).backgroundColor);
  assert.strictEqual(await bg(), 'rgba(0, 0, 0, 0)');
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  assert.strictEqual(await bg(), 'rgb(255, 255, 255)');
});
check('desktop: the lightbox shows a recoloured diagram on the dark ground and an image on white', DESKTOP, async (page) => {
  await gotoTheme(page);
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  await page.click('.content .graphviz'); await settle(page);
  const svgBg = await page.$eval('.lightbox-canvas > svg', (s) => getComputedStyle(s).backgroundColor);
  await page.keyboard.press('Escape'); await settle(page);
  await page.click('.content img'); await settle(page);
  const imgBg = await page.$eval('.lightbox-canvas > img', (s) => getComputedStyle(s).backgroundColor);
  assert.deepStrictEqual({ svgBg, imgBg }, { svgBg: 'rgb(27, 27, 29)', imgBg: 'rgb(255, 255, 255)' });
});
check('desktop: --bake-svg output recolours its baked mermaid in dark', DESKTOP, async (page) => {
  const baked = path.join(tmpDir, 'theme-baked.html');
  const r = spawnSync(process.execPath, [LIB, themeMdPath, baked, '--bake-svg'], { cwd: REPO, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, 'bake: ' + r.stderr);
  await gotoTheme(page, 'file://' + baked);
  assert.strictEqual(await page.evaluate(() => typeof window.mermaid), 'undefined', 'guard: no mermaid library in baked output');
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  const flagged = await page.$eval('.content .mermaid svg', (s) => s.hasAttribute('data-md2doc-recoloured'));
  assert.strictEqual(flagged, true);
  const m = await mermaidLabelState(page);
  assert.ok(m.labels > 0 && m.shapes > 0, 'guard: labels and shapes were found ' + JSON.stringify(m));
  assert.deepStrictEqual([m.darkLabels, m.lightShapes], [[], []], 'baked mermaid labels readable on dark: ' + JSON.stringify(m));
});

// Mermaid flowchart labels are HTML inside foreignObject (coloured by CSS color),
// not svg text; measure those, plus the node shape fills.
async function mermaidLabelState(page, nodeSel) {
  return page.evaluate((sel) => {
    function f(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    function lum(s) { const c = (s.match(/[\d.]+/g) || []).slice(0, 3).map(Number); return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); }
    const out = { labels: 0, shapes: 0, darkLabels: [], lightShapes: [] };
    document.querySelectorAll('.content .mermaid svg foreignObject *').forEach((e) => {
      if (![].some.call(e.childNodes, (n) => n.nodeType === 3 && n.textContent.trim())) return;
      out.labels++;
      const col = getComputedStyle(e).color;
      if (lum(col) < 0.35) out.darkLabels.push(e.textContent.trim() + ' ' + col);
    });
    document.querySelectorAll('.content .mermaid svg ' + (sel || '.node rect, .node polygon, .node circle, .node path')).forEach((e) => {
      out.shapes++;
      const fill = getComputedStyle(e).fill;
      if (fill === 'none' || fill === 'transparent' || /rgba\([^)]*,\s*0\)/.test(fill)) return;
      if (lum(fill) > 0.30) out.lightShapes.push(fill);
    });
    return out;
  }, nodeSel);
}
check('desktop: a classDef light fill in a live mermaid keeps a readable label in dark', DESKTOP, async (page) => {
  const url = fixtureUrl('classdef', ['# ClassDef', '', '## 1. A', '',
    '\x60\x60\x60mermaid', 'graph LR', '  A[Hot] --> B[Cold]', '  classDef warm fill:#ffd6a5', '  class A warm', '\x60\x60\x60', '']);
  await page.addInitScript(() => { try { localStorage.setItem('md2doc-theme', 'dark'); } catch (e) {} });
  await gotoTheme(page, url);
  const r = await page.evaluate(() => {
    function f(v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
    function lum(s) { const c = s.match(/[\d.]+/g).slice(0, 3).map(Number); return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); }
    const node = [].find.call(document.querySelectorAll('.content .mermaid svg .node'), (n) => /Hot/.test(n.textContent));
    const label = [].find.call(node.querySelectorAll('foreignObject *'), (e) => [].some.call(e.childNodes, (n) => n.nodeType === 3 && /Hot/.test(n.textContent)));
    const shape = node.querySelector('rect, polygon, circle, path');
    const fill = getComputedStyle(shape).fill;
    return { labelLum: lum(getComputedStyle(label).color), fill, fillLum: /^rgba?\(/.test(fill) && !/,\s*0\)$/.test(fill) ? lum(fill) : 0 };
  });
  assert.ok(r.labelLum >= 0.35, 'label luminance ' + JSON.stringify(r));
  assert.ok(r.fillLum <= 0.30, 'shape fill luminance ' + JSON.stringify(r));
});

// Live dark mermaid draws arrowheads, markers and start dots in its own theme colours; D10 must
// leave them alone. Method (timing independent): undo D10 on the SAME elements by restoring each
// one's saved original style, and require the computed fill/stroke to be identical either way, and
// never transparent where the undone value was a colour.
check('desktop: live dark mermaid markers and start dots keep mermaid own colours (D10 leaves them)', DESKTOP, async (page) => {
  const url = fixtureUrl('mermaid-own', ['# Own', '', '## 1. A', '',
    '\x60\x60\x60mermaid', 'graph LR', '  A --> B --> C', '\x60\x60\x60', '',
    '\x60\x60\x60mermaid', 'stateDiagram-v2', '  [*] --> S1', '  S1 --> [*]', '\x60\x60\x60', '',
    '\x60\x60\x60mermaid', 'sequenceDiagram', '  A->>B: sync', '  A-)B: async', '\x60\x60\x60', '']);
  await gotoTheme(page, url);
  await page.click('#md2doc-theme-toggle');
  await page.waitForFunction(() => document.querySelectorAll('.content .mermaid svg[id^="md2doc-mermaid-dark-"]').length === 3, null, { timeout: 20000 });
  await themeSettled(page);
  const r = await page.evaluate(() => {
    const out = { svgs: 0, checked: 0, changed: [], transparent: [], touched: 0 };
    document.querySelectorAll('.content .mermaid svg[id^="md2doc-mermaid-dark-"]').forEach((svg) => {
      out.svgs++;
      const els = [].slice.call(svg.querySelectorAll('marker *, .state-start, .state-start *'));
      const now = els.map((e) => { const c = getComputedStyle(e); return [c.fill, c.stroke]; });
      els.forEach((e) => { if (e.hasAttribute('data-md2doc-style')) out.touched++; });
      const saved = els.map((e) => e.getAttribute('style'));
      els.forEach((e) => { if (e.hasAttribute('data-md2doc-style')) { const o = e.getAttribute('data-md2doc-style'); if (o) e.setAttribute('style', o); else e.removeAttribute('style'); } });
      const undone = els.map((e) => { const c = getComputedStyle(e); return [c.fill, c.stroke]; });
      els.forEach((e, i) => { if (saved[i] === null) e.removeAttribute('style'); else e.setAttribute('style', saved[i]); });
      els.forEach((e, i) => {
        out.checked++;
        if (now[i][0] !== undone[i][0] || now[i][1] !== undone[i][1]) out.changed.push(e.tagName + ' ' + now[i] + ' vs ' + undone[i]);
        const tr = (v) => v === 'transparent' || /rgba\([^)]*,\s*0\)/.test(v);
        if (tr(now[i][0]) && !tr(undone[i][0])) out.transparent.push(e.tagName + ' ' + undone[i][0]);
      });
    });
    return out;
  });
  assert.strictEqual(r.svgs, 3, JSON.stringify(r));
  assert.ok(r.checked >= 6, 'marker elements found ' + JSON.stringify(r));
  assert.deepStrictEqual([r.changed, r.transparent, r.touched], [[], [], 0], JSON.stringify(r));
});

check('desktop: heading anchors keep their own muted colour in dark, links keep the link colour', DESKTOP, async (page) => {
  await gotoTheme(page);
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  const r = await page.evaluate(() => ({
    anchor: getComputedStyle(document.querySelector('.heading-anchor')).color,
    link: getComputedStyle(document.querySelector('.content p a')).color,
  }));
  assert.deepStrictEqual(r, { anchor: 'rgb(163, 166, 171)', link: 'rgb(121, 176, 246)' });
});
const LINKS_URL = fixtureUrl('links', ['# Links', '', '## 1. A', '',
  'See [spec](https://example.com/spec), <https://example.com>, [mail](mailto:a@example.com), [section 1](#1-a) and [`reg_map.h`](https://example.com/reg).', '', filler(1, 3), '']);
check('desktop: a link to a page and one in the document look the same, underlined only under the mouse', DESKTOP, async (page) => {
  await page.goto(LINKS_URL, { waitUntil: 'load' }); await loaded(page);
  const look = () => page.evaluate(() => [...document.querySelectorAll('.content p a')].map((a) => { const s = getComputedStyle(a); return [s.color, s.textDecorationLine].join(' '); }));
  const rest = 'rgb(9, 105, 218) none';
  assert.deepStrictEqual(await look(), [rest, rest, rest, rest, rest]);
  await page.hover('.content p a');
  assert.deepStrictEqual(await look(), ['rgb(9, 105, 218) underline', rest, rest, rest, rest]);
  assert.strictEqual(await page.$eval('.content p a code', (c) => getComputedStyle(c).color), 'rgb(9, 105, 218)', 'code in a link has its colour too');
});
// Images: the dark white plate must not change layout (a ring painted outside the box).
fs.writeFileSync(path.join(tmpDir, 'wide.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="60"><rect width="3000" height="60" fill="#09f"/></svg>');
const IMAGES_URL = fixtureUrl('images', ['# Images', '', '## 1. Pictures', '',
  '![a](dot.png)', '', '![b](dot.png)', '', '![c](dot.png)', '', '![d](wide.svg)', '', '![e](dot.png)', '', '![f](wide.svg)', '',
  '## 2. Target', '', filler(2, 3), '', '## 3. After', '', filler(3, 14), '']);
check('desktop: without JavaScript the toggle is not shown (no dead button)', DESKTOP, async (page) => {
  // No script runs on this page, so nothing changes after 'load' (and an
  // in-page wait such as loaded()'s would never be answered).
  await page.goto(THEME_URL, { waitUntil: 'load' });
  assert.strictEqual(await page.$eval('#md2doc-theme-toggle', (b) => getComputedStyle(b).display), 'none');
}, { javaScriptEnabled: false });
check('desktop: with JavaScript the toggle is shown', DESKTOP, async (page) => {
  await gotoTheme(page);
  assert.deepStrictEqual(await page.$eval('#md2doc-theme-toggle', (b) => [b.hidden, getComputedStyle(b).display]), [false, 'grid']);
});
check('desktop: toggling dark does not move the reading position (images above)', DESKTOP, async (page) => {
  await gotoTheme(page, IMAGES_URL);
  await page.evaluate(() => document.getElementById('2-target').scrollIntoView({ block: 'start' }));
  await settle(page);
  const before = await topOf(page, '2-target');
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  const after = await topOf(page, '2-target');
  assert.ok(Math.abs(after - before) <= 2, 'reading position moved: before ' + before + ' after ' + after);
  assert.strictEqual((await themeState(page)).attr, 'dark');
});
for (const [label, vp] of [['desktop', DESKTOP], ['phone', PHONE]]) {
  check(label + ': dark image plate leaves every image border box unchanged', vp, async (page) => {
    await gotoTheme(page, IMAGES_URL);
    const boxes = () => page.$$eval('.content img', (is) => is.map((i) => { const r = i.getBoundingClientRect(); return [r.left, r.top + scrollY, r.width, r.height].map((v) => Math.round(v * 100) / 100); }));
    const light = await boxes();
    assert.strictEqual(light.length, 6, 'guard: six images');
    await page.click('#md2doc-theme-toggle'); await themeSettled(page);
    assert.strictEqual(await page.$eval('.content img', (i) => getComputedStyle(i).backgroundColor), 'rgb(255, 255, 255)', 'guard: the plate is on');
    assert.deepStrictEqual(await boxes(), light);
  });
}
check('desktop: toggling dark does not move the reading position (mermaid-heavy page)', DESKTOP, async (page) => {
  const lines = ['# Long Mermaid', ''];
  for (let k = 1; k <= 6; k++) {
    lines.push('## ' + k + '. Part ' + k, '', filler(k, 1), '',
      '\x60\x60\x60mermaid', 'graph TD', '  A' + k + '[Start] --> B' + k + '[One]', '  B' + k + ' --> C' + k + '[Two]', '  C' + k + ' --> D' + k + '[Three]',
      '  D' + k + ' --> E' + k + '[Four]', '  E' + k + ' --> F' + k + '[Five]', '  F' + k + ' --> G' + k + '[End]', '\x60\x60\x60', '', filler(k + '.b', 2), '');
  }
  await gotoTheme(page, fixtureUrl('mermaid-long', lines));
  await page.waitForFunction(() => document.querySelectorAll('.content .mermaid svg').length === 6, null, { timeout: 15000 });
  await settle(page);
  await page.evaluate(() => document.getElementById('5-part-5').scrollIntoView({ block: 'start' }));
  await settle(page);
  const before = await topOf(page, '5-part-5');
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  const after = await topOf(page, '5-part-5');
  assert.ok(Math.abs(after - before) <= 2, 'reading position moved: before ' + before + ' after ' + after);
  assert.strictEqual((await themeState(page)).attr, 'dark');
});
check('desktop: one broken mermaid block does not defeat the cache', DESKTOP, async (page) => {
  const url = fixtureUrl('mermaid-broken', ['# Broken', '', '## 1. A', '',
    '\x60\x60\x60mermaid', 'graph LR', '  A[ok] --> B[fine]', '\x60\x60\x60', '',
    '\x60\x60\x60mermaid', 'graph LR; A -->', '\x60\x60\x60', ''],
    // Drawn by the page (the no-Chromium path): this check counts engine calls.
    { PUPPETEER_EXECUTABLE_PATH: path.join(tmpDir, 'no-such-browser') });
  await gotoTheme(page, url);
  await page.evaluate(() => {
    window.__draws = 0;
    const run = mermaid.run.bind(mermaid); mermaid.run = (o) => { window.__draws++; return run(o); };
    const render = mermaid.render.bind(mermaid); mermaid.render = (a, b) => { window.__draws++; return render(a, b); };
  });
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  assert.strictEqual(await page.evaluate(() => window.__draws), 2, 'dark pass: one render per host (2 hosts)');
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  assert.strictEqual(await page.evaluate(() => window.__draws), 2, 'light and the second dark are pure swaps');
  assert.strictEqual((await themeState(page)).attr, 'dark');
});

// ── TOC tracking (v3.9.0): reading line, one open path, centred row ─────────
const TRACK_VIEW = { width: 1280, height: 650 };
// 30 sections so the TOC overflows its box with one path open; otherwise the row cannot be centred and the check measures nothing.
const trackMd = ['# TOC Track', ''];
for (let s = 1; s <= 30; s++) {
  trackMd.push('## ' + s + '. Section ' + s, '');
  for (let m = 1; m <= 4; m++) trackMd.push('### ' + s + '.' + m + ' Sub ' + s + '.' + m, '', filler(s + '.' + m, 3), '');
}
const TRACK_URL = fixtureUrl('toctrack', trackMd);
check('desktop: the TOC follows the reading line, keeps one path open and the row centred', TRACK_VIEW, async (page) => {
  await page.goto(TRACK_URL, { waitUntil: 'load' }); await loaded(page);
  await page.evaluate(() => {
    window.__f = [];
    const sc = document.querySelector('.toc > .toc-list');
    (function t() {
      const a = document.querySelector('.toc-list a.is-active');
      const br = sc.getBoundingClientRect();
      const r = a && a.getBoundingClientRect();
      window.__f.push({ has: !!a, inBox: !r || (r.top >= br.top - 1 && r.bottom <= br.bottom + 1), open: document.querySelectorAll('.toc-list details[open]').length });
      requestAnimationFrame(t);
    })();
  });
  await page.mouse.move(800, 300);
  const atEnd = () => page.evaluate(() => window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1);
  let guard = 0;
  while (!(await atEnd()) && guard++ < 600) { await page.mouse.wheel(0, 400); await wait(25); }
  await settle(page);
  const total = await page.evaluate(() => window.scrollY);
  const stops = Array.from({ length: 8 }, (_, i) => Math.round(total * (7 - i) / 8) + 37);
  const samples = [];
  for (const stop of stops) {
    while ((await page.evaluate(() => window.scrollY)) > stop + 200) { await page.mouse.wheel(0, -400); await wait(25); }
    await settle(page);
    // The reading line, the TOC-listed heading and the scroller geometry all come from the page.
    samples.push(await page.evaluate(() => {
      const a = document.querySelector('.toc-list a.is-active');
      let want = null;
      const heads = [].filter.call(document.querySelectorAll('[data-reader-heading]'), (h) => document.querySelector('.toc a[href="#' + h.id + '"]'));
      heads.forEach((h) => { if (h.getBoundingClientRect().top <= window.innerHeight * 0.35) want = h; });
      if (!want) want = heads[0];
      const sc = document.querySelector('.toc > .toc-list');
      const br = sc.getBoundingClientRect();
      const r = a && a.getBoundingClientRect();
      return { href: a && a.getAttribute('href'), want: '#' + want.id, y: window.scrollY,
        mid: r ? ((r.top + r.bottom) / 2 - br.top) / sc.clientHeight : null,
        atEdge: sc.scrollTop <= 1 || sc.scrollTop >= sc.scrollHeight - sc.clientHeight - 1 };
    }));
  }
  const frames = await page.evaluate(() => window.__f);
  assert.ok(frames.length > 100, 'recorder ran ' + frames.length);
  const noRow = frames.filter((f) => !f.has).length;
  assert.strictEqual(noRow, 0, 'frames without an active row: ' + noRow + ' of ' + frames.length);
  const outBox = frames.filter((f) => !f.inBox).length;
  assert.strictEqual(outBox, 0, 'frames with the active row outside the TOC box: ' + outBox);
  const maxOpen = Math.max.apply(null, frames.map((f) => f.open));
  assert.ok(maxOpen <= 1, 'max open details ' + maxOpen);
  samples.forEach((s) => assert.strictEqual(s.href, s.want, 'upward active row ' + JSON.stringify(s)));
  samples.forEach((s) => { if (!s.atEdge) assert.ok(s.mid >= 0.2 && s.mid <= 0.6, 'row centre at ' + s.mid + ' ' + JSON.stringify(s)); });
  assert.ok(samples.some((s) => !s.atEdge), 'at least one settled sample could be centred ' + JSON.stringify(samples));
});

// ── Final fix wave 2: live dark gate, subgraph / linkStyle, baked arrowheads, reduced motion ──
const F3 = '\x60\x60\x60';
async function darkLive(page, name, lines) {
  const url = fixtureUrl(name, ['# ' + name, '', '## 1. A', ''].concat(lines, ['']));
  await page.addInitScript(() => { try { localStorage.setItem('md2doc-theme', 'dark'); } catch (e) {} });
  await gotoTheme(page, url);
}
// Contrast helpers shared by the checks below (evaluated in the page).
const CONTRAST_JS = 'function f(v){v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4);}' +
  'function parse(s){var n=(s.match(/[\\d.]+/g)||[]).map(Number);return n.length<3?null:{r:n[0],g:n[1],b:n[2],a:n.length>3?n[3]:1};}' +
  'function lumC(c){return 0.2126*f(c.r)+0.7152*f(c.g)+0.0722*f(c.b);}' +
  'var GROUND={r:27,g:27,b:29,a:1};' +
  'function over(c,bg){var a=c.a;return {r:c.r*a+bg.r*(1-a),g:c.g*a+bg.g*(1-a),b:c.b*a+bg.b*(1-a),a:1};}' +
  'function ratio(a,b){var x=lumC(a),y=lumC(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);}';
check('desktop: live dark mermaid restyles only author-styled shapes, subgraphs, linkStyle edges and text', DESKTOP, async (page) => {
  await darkLive(page, 'allowlist', [
    F3 + 'mermaid', 'graph LR', '  A[Hot] --> B[Cold]', '  classDef warm fill:#ffd6a5,stroke:#000', '  class A warm',
    '  subgraph S1[Group]', '    C', '  end', '  style S1 fill:#eeeeee', '  linkStyle 0 stroke:#000', F3, '',
    F3 + 'mermaid', 'stateDiagram-v2', '  [*] --> S1', '  S1 --> S2', '  classDef hot fill:#ffd6a5', '  class S2 hot', F3, '',
    F3 + 'mermaid', 'sequenceDiagram', '  autonumber', '  A->>B: sync', '  B-->>A: reply', '  Note over A,B: note', F3, '',
    F3 + 'mermaid', 'classDiagram', '  Animal <|-- Duck', '  style Duck fill:#ffffff', F3]);
  const r = await page.evaluate(() => {
    const live = [].slice.call(document.querySelectorAll('.content .mermaid svg[data-md2doc-live]'));
    const stamped = [];
    const bad = [];
    live.forEach((svg) => {
      [].slice.call(svg.querySelectorAll('[data-md2doc-style]')).forEach((e) => {
        if (e.namespaceURI === 'http://www.w3.org/1999/xhtml') return;
        stamped.push(e.tagName);
        const own = e.getAttribute('data-md2doc-style') || '';
        const ok = !e.closest('marker') && /(^|;)\s*(fill|stroke)\s*:/.test(own) &&
          (e.closest('g.node, g.cluster') || e.matches('.flowchart-link') || /^(text|tspan)$/i.test(e.tagName));
        if (!ok) bad.push(e.tagName + '.' + (e.getAttribute('class') || '') + ' [' + own + ']');
      });
    });
    return { live: live.length, stamped: stamped.length, bad };
  });
  assert.strictEqual(r.live, 4, 'guard: four live dark svgs ' + JSON.stringify(r));
  assert.ok(r.stamped > 0, 'guard: some author-styled element was touched ' + JSON.stringify(r));
  assert.deepStrictEqual(r.bad, [], 'elements outside the allow-list were restyled');
});
check('desktop: a styled subgraph title stays readable in live dark', DESKTOP, async (page) => {
  await darkLive(page, 'subgraph', [F3 + 'mermaid', 'graph LR', '  subgraph S1[Group]', '    A --> B', '  end', '  style S1 fill:#eeeeee', F3]);
  const r = await page.evaluate((js) => {
    eval(js);
    const svg = document.querySelector('.content .mermaid svg');
    const lab = [].find.call(svg.querySelectorAll('.cluster foreignObject *, .cluster text, .cluster-label *'), (e) => e.textContent.trim() === 'Group' && !e.children.length);
    const rect = svg.querySelector('.cluster rect');
    const xh = lab.namespaceURI === 'http://www.w3.org/1999/xhtml';
    const col = parse(xh ? getComputedStyle(lab).color : getComputedStyle(lab).fill);
    const fillS = getComputedStyle(rect).fill;
    const fc = fillS === 'none' ? null : parse(fillS);
    const bg = fc && fc.a > 0 ? over(fc, GROUND) : GROUND;
    return { ratio: ratio(over(col, bg), bg), fill: fillS, col: getComputedStyle(lab).color };
  }, CONTRAST_JS);
  assert.ok(r.ratio >= 4.5, 'subgraph title contrast ' + JSON.stringify(r));
});
check('desktop: a linkStyle stroke stays visible in live dark', DESKTOP, async (page) => {
  await darkLive(page, 'linkstyle', [F3 + 'mermaid', 'graph LR', '  A --> B', '  B --> C', '  linkStyle 1 stroke:#000', F3]);
  const r = await page.evaluate((js) => {
    eval(js);
    const p = document.querySelectorAll('.content .mermaid svg path.flowchart-link')[1];
    const s = getComputedStyle(p).stroke;
    return { ratio: ratio(over(parse(s), GROUND), GROUND), stroke: s };
  }, CONTRAST_JS);
  assert.ok(r.ratio >= 3, 'linkStyle edge contrast ' + JSON.stringify(r));
});
check('desktop: baked sequence arrowheads stay visible in dark', DESKTOP, async (page) => {
  const md = path.join(tmpDir, 'seqbake.md'); const out = path.join(tmpDir, 'seqbake.html');
  fs.writeFileSync(md, ['# Seq', '', '## 1. A', '', F3 + 'mermaid', 'sequenceDiagram', '  autonumber', '  A->>B: sync', '  A-)B: async', '  B-->>A: reply', '  A-xB: cross', F3, ''].join('\n'));
  const b = spawnSync(process.execPath, [LIB, md, out, '--bake-svg'], { cwd: REPO, encoding: 'utf8' });
  assert.strictEqual(b.status, 0, 'bake: ' + b.stderr);
  await gotoTheme(page, 'file://' + out);
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  const r = await page.evaluate((js) => {
    eval(js);
    const shapes = [].slice.call(document.querySelectorAll('.content .mermaid svg marker *'));
    const seen = []; const bad = [];
    shapes.forEach((e) => {
      const fs_ = getComputedStyle(e).fill;
      if (fs_ === 'none') return;
      const c = parse(fs_); seen.push(fs_);
      if (!c || c.a === 0 || ratio(over(c, GROUND), GROUND) < 3) bad.push((e.closest('marker').id) + ' ' + e.tagName + ' ' + fs_);
    });
    return { seen: seen.length, bad };
  }, CONTRAST_JS);
  assert.ok(r.seen > 0, 'guard: filled marker shapes were found ' + JSON.stringify(r));
  assert.deepStrictEqual(r.bad, [], 'invisible baked arrowheads');
});
// v3.38.0 (owner choice A): a branch the reader opens with its chevron stays
// open while the reading line moves on (the accordion closes only what it
// opened itself); an active-path branch the reader closes stays closed until
// the reading moves into another section; Collapse all forgets both.
check('desktop: the accordion keeps what the reader opened or closed with a chevron', TRACK_VIEW, async (page) => {
  await page.goto(TRACK_URL, { waitUntil: 'load' }); await loaded(page);
  const tw = (n) => '.toc-list li:has(> .toc-row > a[href="#' + n + '-section-' + n + '"]) > .toc-row > .toc-twisty';
  const open = (n) => page.$eval(tw(n), (b) => b.parentElement.nextElementSibling.open);
  const readAt = async (id) => {
    await page.evaluate((h) => { const el = document.getElementById(h); window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 40); }, id);
    await settle(page);
    return page.evaluate(() => (document.querySelector('.toc-list a.is-active') || {}).getAttribute('href'));
  };
  assert.strictEqual(await readAt('2-1-sub-2-1'), '#2-1-sub-2-1', 'reading 2.1');
  assert.deepStrictEqual([await open(2), await open(9)], [true, false], 'guard: the accordion opened 2, 9 is closed');
  await page.click(tw(9)); await settle(page);
  assert.strictEqual(await open(9), true, 'the chevron opened 9');
  assert.strictEqual(await readAt('4-2-sub-4-2'), '#4-2-sub-4-2', 'reading 4.2');
  assert.deepStrictEqual([await open(2), await open(4), await open(9)], [false, true, true], 'the accordion closed 2 (its own) and kept 9 (the reader\'s)');
  // The reader closes the active path's branch: a resize (same section) leaves it closed.
  await page.click(tw(4)); await settle(page);
  assert.strictEqual(await open(4), false, 'the chevron closed 4');
  await page.setViewportSize({ width: TRACK_VIEW.width - 40, height: TRACK_VIEW.height }); await settle(page);
  assert.strictEqual(await page.evaluate(() => (document.querySelector('.toc-list a.is-active') || {}).getAttribute('href')), '#4-2-sub-4-2', 'still reading 4.2');
  assert.strictEqual(await open(4), false, 'a resize does not reopen what the reader closed');
  assert.strictEqual(await readAt('5-1-sub-5-1'), '#5-1-sub-5-1', 'reading 5.1');
  assert.deepStrictEqual([await open(4), await open(5), await open(9)], [false, true, true], 'a new section opens its own path as before');
  await page.click('#toc-collapse-all'); await settle(page);
  assert.strictEqual(await open(9), false, 'Collapse all closes the reader\'s branch too');
  assert.strictEqual(await readAt('6-1-sub-6-1'), '#6-1-sub-6-1', 'reading 6.1');
  assert.deepStrictEqual([await open(5), await open(6), await open(9)], [false, true, false], 'after Collapse all the accordion is plain again');
});
check('desktop: with reduced motion the TOC centres its row at once', TRACK_VIEW, async (page) => {
  await page.goto(TRACK_URL, { waitUntil: 'load' }); await loaded(page);
  const head = (n) => page.evaluate((i) => { window.scrollTo(0, document.getElementById(i).getBoundingClientRect().top + window.scrollY - 40); }, n);
  const ids = await page.evaluate(() => [].map.call(document.querySelectorAll('.content h2[id]'), (h) => h.id));
  await head(ids[11]); await settle(page);
  const before = await page.evaluate(() => document.querySelector('.toc > .toc-list').scrollTop);
  const r = await page.evaluate(async (id) => {
    const sc = document.querySelector('.toc > .toc-list');
    const frame = () => new Promise((res) => requestAnimationFrame(() => res()));
    const start = sc.querySelector('a.is-active').getAttribute('href');
    window.scrollTo(0, document.getElementById(id).getBoundingClientRect().top + window.scrollY - 40);
    let n = 0;
    while (n < 60 && sc.querySelector('a.is-active').getAttribute('href') === start) { await frame(); n++; }
    await frame();
    const a = sc.querySelector('a.is-active');
    const br = sc.getBoundingClientRect(); const lr = a.getBoundingClientRect();
    const target = sc.scrollTop + (lr.top - br.top) - sc.clientHeight * 0.4;
    return { start, now: a.getAttribute('href'), frames: n, off: Math.abs(target - sc.scrollTop), top: sc.scrollTop };
  }, ids[12]);
  assert.notStrictEqual(r.now, r.start, 'guard: the active row changed ' + JSON.stringify(r));
  assert.notStrictEqual(r.top, before, 'guard: the TOC box scrolled ' + JSON.stringify({ r, before }));
  assert.ok(r.off <= 3, 'TOC row is ' + r.off + 'px from its centre target one frame after the change ' + JSON.stringify(r));
}, { reducedMotion: 'reduce' });

// ── Run ─────────────────────────────────────────────────────────────────────
check('desktop: task items have no bullet; a checked one is struck but its child is not', DESKTOP, async (page) => {
  await page.goto(fixtureUrl('tasks', ['# T', '', '- [x] done', '  - [ ] child', '- [ ] open', '']), { waitUntil: 'load' }); await loaded(page);
  const r = await page.evaluate(() => {
    const li = [...document.querySelectorAll('.content li.task-item')];
    return { n: li.length, styles: li.map((x) => getComputedStyle(x).listStyleType),
      done: getComputedStyle(li[0].querySelector('.task-text')).textDecorationLine,
      child: getComputedStyle(li[1].querySelector('.task-text')).textDecorationLine };
  });
  assert.strictEqual(r.n, 3);
  assert.deepStrictEqual(r.styles, ['none', 'none', 'none']);
  assert.strictEqual(r.done, 'line-through'); assert.strictEqual(r.child, 'none');
});

check('desktop: an ordered task item keeps its number', DESKTOP, async (page) => {
  await page.goto(fixtureUrl('otasks', ['# T', '', '1. a', '2. [x] b', '3. c', '']), { waitUntil: 'load' }); await loaded(page);
  const r = await page.evaluate(() => [...document.querySelectorAll('.content ol > li')].map((x) => getComputedStyle(x).listStyleType));
  assert.deepStrictEqual(r, ['decimal', 'decimal', 'decimal']);
});

// ── 複製此節 (v3.28.0, item 18) ─────────────────────────────────────────
// The clipboard is replaced by a recorder (or a refuser) so both engines answer
// the same way; the recorder keeps the ClipboardItem the page built and the
// check reads its two types back.
const SEC_MD = ['# Spec', '', '## 1. Intro', '', 'Intro text[^n].', '', '## 2. Figure', '', 'Before the graph.', '',
  '\x60\x60\x60dot', 'digraph G { a -> b }', '\x60\x60\x60', '', '> [!TIP]', '> A tip.', '',
  '### 2.1 Sub', '', 'Sub text.', '', '## 3. Tail', '', filler('sec', 3), '', '[^n]: The note.', ''];
const secUrl = () => fixtureUrl('seccopy', SEC_MD);
async function stubSectionClipboard(page, refuse) {
  await page.evaluate((no) => {
    window.__secItems = null;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      write: (items) => { if (no) return Promise.reject(new Error('denied')); window.__secItems = items; return Promise.resolve(); },
    } });
  }, !!refuse);
}
async function clipboardTypes(page) {
  return page.evaluate(async () => {
    const it = window.__secItems && window.__secItems[0];
    if (!it) return null;
    const out = {};
    for (const t of ['text/plain', 'text/html']) out[t] = await (await it.getType(t)).text();
    return out;
  });
}
const secState = (page, id) => page.evaluate((hid) => {
  const h = document.getElementById(hid);
  const b = h.querySelector('.sec-copy');
  const a = h.querySelector('.heading-anchor');
  const rb = b.getBoundingClientRect(), ra = a.getBoundingClientRect();
  return { opacity: getComputedStyle(b).opacity, w: Math.round(rb.width), h: Math.round(rb.height),
    afterAnchor: b.previousElementSibling === a && rb.left >= ra.right - 0.5 && rb.left - ra.right < 12,
    label: b.getAttribute('aria-label'), title: b.getAttribute('title') };
}, id);
check('desktop: 複製此節 shows with the #, copies the section as Markdown and HTML, and toasts', DESKTOP, async (page) => {
  await page.goto(secUrl(), { waitUntil: 'load' }); await loaded(page);
  await stubSectionClipboard(page);
  await page.mouse.move(5, 5); await settle(page);
  assert.strictEqual((await secState(page, '2-figure')).opacity, '0', 'hidden at rest');
  await page.hover('[id="2-figure"]'); await settle(page);
  const st = await secState(page, '2-figure');
  assert.deepStrictEqual(st, { opacity: '1', w: 26, h: 26, afterAnchor: true, label: '複製此節', title: '複製此節' });
  await page.click('[id="2-figure"] .sec-copy');
  await page.waitForSelector('.md2doc-toast', { timeout: 5000 });
  const clip = await clipboardTypes(page);
  assert.ok(clip, 'the page handed the clipboard an item');
  assert.strictEqual(clip['text/plain'], SEC_MD.slice(6, 21).join('\n').replace(/\n+$/, ''),
    'text/plain is the section source: the H2 up to the next H2, its H3 included');
  const html = clip['text/html'];
  assert.ok(/<h2[^>]*style="[^"]*font-weight/.test(html), 'styles are inlined');
  assert.ok(/<img[^>]+src="data:image\/png;base64,/.test(html), 'the diagram is a PNG data URI');
  assert.ok(!/<svg/.test(html.replace(/<svg[^>]*>[\s\S]*?<\/svg>/g, (m) => /foreignObject/.test(m) ? '' : m)), 'no svg left (graphviz has no foreignObject)');
  assert.ok(!/sec-copy|heading-anchor|<button/.test(html), 'no page chrome in the copy');
  const htmlText = html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ');
  assert.ok(/2\.1 Sub/.test(htmlText) && !/3\. Tail/.test(htmlText), 'the H3 is in, the next H2 is out: ' + htmlText.slice(0, 300));
  const t = await page.evaluate(() => {
    const el = document.querySelector('.md2doc-toast');
    const r = el.getBoundingClientRect();
    return { text: el.textContent, role: el.getAttribute('role'), bottom: Math.round(innerHeight - r.bottom),
      // Centred within a pixel: CI lays the page out at fractional pixels,
      // where a rounded offset can come back as -0.
      centred: Math.abs(r.left + r.width / 2 - innerWidth / 2) < 1, icon: !!el.querySelector('svg') };
  });
  assert.deepStrictEqual(t, { text: '已複製 2. Figure（含 1 張圖）', role: 'status', bottom: 28, centred: true, icon: true });
});
check('desktop: 複製此節 carries the footnote a section cites, and says when the clipboard is refused', DESKTOP, async (page) => {
  await page.goto(secUrl(), { waitUntil: 'load' }); await loaded(page);
  await stubSectionClipboard(page);
  await page.hover('[id="1-intro"]'); await settle(page);
  await page.click('[id="1-intro"] .sec-copy');
  await page.waitForSelector('.md2doc-toast', { timeout: 5000 });
  const clip = await clipboardTypes(page);
  assert.strictEqual(clip['text/plain'], '## 1. Intro\n\nIntro text[^n].\n\n[^n]: The note.');
  assert.ok(/The note\./.test(clip['text/html']), 'the cited note travels with the HTML');
  assert.strictEqual(await page.$eval('.md2doc-toast', (e) => e.textContent), '已複製 1. Intro', 'no parenthesis without figures');
  await stubSectionClipboard(page, true);
  await page.click('[id="1-intro"] .sec-copy');
  await page.waitForFunction(() => /無法複製/.test((document.querySelector('.md2doc-toast') || {}).textContent || ''), { timeout: 5000 });
  assert.strictEqual(await page.$eval('.md2doc-toast', (e) => e.textContent + '|' + e.getAttribute('data-level')),
    '無法複製（瀏覽器拒絕存取剪貼簿）|error');
});
check('phone: 複製此節 is on every heading and copies by tap', PHONE, async (page) => {
  await page.goto(secUrl(), { waitUntil: 'load' }); await loaded(page);
  await stubSectionClipboard(page);
  assert.strictEqual(await page.$$eval('.content [data-reader-heading] .sec-copy', (b) => b.length), 5);
  // Without hover (a touch screen) it is always shown, like the code copy button.
  if (await page.evaluate(() => matchMedia('(hover: none)').matches)) {
    assert.strictEqual((await secState(page, '3-tail')).opacity, '1', 'no hover on a phone: always shown');
  }
  await page.click('[id="3-tail"] .sec-copy');
  await page.waitForSelector('.md2doc-toast', { timeout: 5000 });
  assert.match(await page.$eval('.md2doc-toast', (e) => e.textContent), /^已複製 3\. Tail$/);
});

check('desktop: a footnote number jumps to its note and ↩ comes back; a callout has its title row', DESKTOP, async (page) => {
  await page.goto(secUrl(), { waitUntil: 'load' }); await loaded(page);
  await page.click('sup.fn a'); await settle(page);
  assert.strictEqual(await page.evaluate(() => location.hash), '#fn-1');
  assert.strictEqual(await page.$eval('[data-footnotes] li', (li) => li.textContent.replace('↩', '').trim()), 'The note.');
  await page.click('[data-footnotes] .fn-back'); await settle(page);
  assert.strictEqual(await page.evaluate(() => location.hash), '#fnref-1');
  const c = await page.$eval('blockquote.callout.co-tip', (q) => {
    const t = q.querySelector('.t');
    const cs = getComputedStyle(q);
    return { title: t.textContent, flex: getComputedStyle(t).display, border: cs.borderLeftWidth + ' ' + cs.borderLeftStyle,
      bg: cs.backgroundColor, icon: Math.round(t.querySelector('svg').getBoundingClientRect().width) };
  });
  assert.deepStrictEqual(c, { title: '提示', flex: 'flex', border: '4px solid', bg: 'rgb(218, 251, 225)', icon: 16 });
});

// ── Code copy button (v3.12.0) ─────────────────────────────────────────────
// One fixture for every copy check: a highlighted block whose first line is far
// wider than the column (so <pre> scrolls sideways) and holds characters the
// HTML escapes, so "what landed on the clipboard" is a real comparison.
const COPY_SRC = ["const wide = '<tag> & ' + 'x'.repeat(40) + '" + 'y'.repeat(160) + "';", 'if (a < b) { return "ok"; }'];
const copyUrl = () => fixtureUrl('copy', ['# Copy', '', '## 1. Code', '', 'Intro paragraph.', '',
  '\x60\x60\x60js', ...COPY_SRC, '\x60\x60\x60', '', '## 2. Tail', '', filler('copy', 4), '']);
// Replace the clipboard with a recorder (or a refuser). Both engines, file:// or
// not, then answer the same way, and the assertion reads what was handed over.
async function stubClipboard(page, refuse) {
  await page.evaluate((no) => {
    window.__copied = null;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: (t) => { if (no) return Promise.reject(new Error('denied')); window.__copied = t; return Promise.resolve(); },
    } });
    if (no) document.execCommand = () => false;
  }, !!refuse);
}
const copyState = (page) => page.evaluate(() => {
  const b = document.querySelector('.content .code-block .code-copy');
  return { opacity: getComputedStyle(b).opacity, label: b.getAttribute('aria-label'), copied: window.__copied,
    done: !!b.closest('.code-block.is-copied'), text: b.textContent.trim() };
});

check('desktop: the copy button hides at rest, shows on hover, copies the exact code and reverts', DESKTOP, async (page) => {
  await page.goto(copyUrl(), { waitUntil: 'load' }); await loaded(page);
  await stubClipboard(page);
  await page.mouse.move(5, 5); await settle(page);
  assert.strictEqual((await copyState(page)).opacity, '0', 'hidden while the pointer is elsewhere');
  await page.hover('.content .code-block pre'); await settle(page);
  assert.strictEqual((await copyState(page)).opacity, '1', 'shown while the pointer is over the block');
  await page.click('.content .code-block .code-copy'); await settle(page);
  const s = await copyState(page);
  assert.strictEqual(s.copied, COPY_SRC.join('\n'), 'clipboard holds the source text, unescaped');
  assert.strictEqual(s.label, '已複製'); assert.strictEqual(s.done, true); assert.strictEqual(s.text, '已複製');
  await page.mouse.move(5, 5); await settle(page);
  assert.strictEqual((await copyState(page)).opacity, '1', 'the confirmation stays visible after the pointer leaves');
  // The button's own 2 s timer: wait for its label to come back, then for the fade.
  await until(() => copyState(page), (v) => !v.done);
  await settle(page);
  const back = await copyState(page);
  assert.deepStrictEqual([back.label, back.done, back.text, back.opacity], ['複製程式碼', false, '', '0'], 'reverts after two seconds');
});

check('desktop: Tab reaches the copy button and shows it', DESKTOP, async (page) => {
  await page.goto(copyUrl(), { waitUntil: 'load' }); await loaded(page);
  // A bound derived from the page, not a number: every tabbable element once.
  const cap = await page.evaluate(() => document.querySelectorAll('a[href], button, input, [tabindex]').length + 2);
  let on = false;
  for (let i = 0; i < cap && !on; i++) {
    await page.keyboard.press('Tab');
    on = await page.evaluate(() => !!document.activeElement && document.activeElement.classList.contains('code-copy'));
  }
  assert.strictEqual(on, true, 'Tab reached .code-copy within ' + cap + ' presses');
  await settle(page);
  assert.strictEqual((await copyState(page)).opacity, '1', 'keyboard focus shows the button');
});

check('desktop: a block scrolled sideways keeps its copy button in the top-right corner', DESKTOP, async (page) => {
  await page.goto(copyUrl(), { waitUntil: 'load' }); await loaded(page);
  const at = () => page.evaluate(() => {
    const w = document.querySelector('.content .code-block'), b = w.querySelector('.code-copy');
    const wr = w.getBoundingClientRect(), br = b.getBoundingClientRect();
    return { right: Math.round(wr.right - br.right), top: Math.round(br.top - wr.top) };
  });
  const before = await at();
  const scrolled = await page.evaluate(() => { const p = document.querySelector('.content .code-block pre'); p.scrollLeft = p.scrollWidth; return p.scrollLeft; });
  assert.ok(scrolled > 100, 'guard: the block really scrolls sideways (' + scrolled + ')');
  assert.deepStrictEqual(await at(), before, 'button did not move with the code');
  assert.deepStrictEqual(before, { right: 8, top: 8 }, 'inset 8px from the corner');
  // And it is what a press there actually hits.
  const hit = await page.evaluate(() => {
    const r = document.querySelector('.content .code-block .code-copy').getBoundingClientRect();
    const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!el && !!el.closest('.code-copy');
  });
  assert.strictEqual(hit, true, 'elementFromPoint at the button centre is the button');
});

check('desktop: when the clipboard is refused the code is selected for Ctrl+C', DESKTOP, async (page) => {
  await page.goto(copyUrl(), { waitUntil: 'load' }); await loaded(page);
  await stubClipboard(page, true);
  await page.hover('.content .code-block pre'); await settle(page);
  await page.click('.content .code-block .code-copy'); await settle(page);
  const r = await page.evaluate(() => ({ sel: String(window.getSelection()), label: document.querySelector('.content .code-copy').getAttribute('aria-label') }));
  assert.strictEqual(r.sel.replace(/\n$/, ''), COPY_SRC.join('\n'), 'the whole code is selected');
  assert.strictEqual(r.label, '請按 Ctrl+C');
});

check('desktop: the copy button follows dark mode', DESKTOP, async (page) => {
  await page.goto(copyUrl(), { waitUntil: 'load' }); await loaded(page);
  await page.evaluate(() => document.documentElement.setAttribute('data-md2doc-theme', 'dark'));
  await page.hover('.content .code-block pre'); await settle(page);
  const r = await page.evaluate(() => {
    const b = document.querySelector('.content .code-copy');
    return { bg: getComputedStyle(b).backgroundColor, page: getComputedStyle(document.body).backgroundColor };
  });
  assert.notStrictEqual(r.bg, 'rgb(255, 255, 255)', 'not a white chip on a dark page');
  assert.strictEqual(r.bg, r.page, 'the chip uses the page ground, as in light mode');
});

check('phone: the copy button is always shown on touch and a tap copies', PHONE, async (page) => {
  await page.goto(copyUrl(), { waitUntil: 'load' }); await loaded(page);
  await stubClipboard(page);
  await page.evaluate(() => document.querySelector('.content .code-block').scrollIntoView({ block: 'center' })); await settle(page);
  assert.strictEqual((await copyState(page)).opacity, '1', 'visible with no hover');
  assert.ok(await onScreen(page, '.content .code-copy'), 'on screen');
  await page.tap('.content .code-block .code-copy'); await settle(page);
  assert.strictEqual((await copyState(page)).copied, COPY_SRC.join('\n'));
  assert.ok((await overflowX(page)) <= 0, 'no sideways page scroll');
}, { hasTouch: true, isMobile: true });

// ── Scroll anchoring vs a newer scroll (R1, R9) ─────────────────────────────
// The zoom/resize anchor is captured in the frame after a scroll. A column
// change whose reflow is held in the same task as a scroll (or before that
// scroll's event has dispatched) used to restore the OLD anchor and pull the
// page back over the newer scroll.
check('anchor: a scroll issued in the same task as a column change survives', DESKTOP, async (page) => {
  const t = await page.evaluate(() => {
    document.body.toggleAttribute('data-toc-collapsed');
    const y = document.getElementById('6-section-6').getBoundingClientRect().top + scrollY;
    window.scrollTo(0, y);
    return Math.round(scrollY);
  });
  assert.ok(t > 1000, 'the scroll target is far down the page, t=' + t);
  await settle(page);
  const y = await page.evaluate(() => Math.round(scrollY));
  assert.ok(Math.abs(y - t) <= 2, 'scrollY stays at the target ' + t + ', got ' + y);
});
// <=1080 px opens the TOC as a drawer; with classic (non-overlay) scrollbars the
// drawer hides the page scrollbar, so closing it on a TOC click narrows the
// column by 15 px in the same task as the jump.
check('anchor: a TOC jump from the drawer survives classic scrollbars', { width: 900, height: 800 }, async (page) => {
  for (const id of ['6-section-6', '3-1-child-of-3', '7-1-child-of-7']) {
    await page.goto(URL, { waitUntil: 'load' });
    await settle(page);
    const sb = await page.evaluate(() => innerWidth - document.documentElement.clientWidth);
    assert.strictEqual(sb, 15, 'classic 15 px page scrollbar present');
    await page.click('#sidebar-toggle');
    await settle(page);
    await page.click('#toc-expand-all');
    await page.click('.toc-list a[href="#' + id + '"]');
    await settle(page);
    const r = await page.evaluate((i) => ({ top: Math.round(document.getElementById(i).getBoundingClientRect().top), y: Math.round(scrollY) }), id);
    assert.ok(r.top >= 44 && r.top <= 130, id + ' heading lands below the bar, top=' + r.top + ' scrollY=' + r.y);
  }
}, undefined, { engines: ['chromium'], launch: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

// ── The sidebar at the very bottom of the page (owner report, v3.23.1) ──────
// The sticky sidebar ends 24px above the viewport bottom, its containing block
// (.page-layout) 48px above the page bottom, so the last 24px of scroll used to
// push it up 24px, flush against the top of the window. Each check reads the
// sidebar where it sits at the top of the page, scrolls to the very bottom, and
// asks the browser what is painted just inside and just outside the box it read
// first (elementFromPoint, never a rectangle comparison alone).
async function sidebarBox(page) {
  return page.evaluate(() => {
    const r = document.querySelector('.reader-sidebar').getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, x: r.left + Math.min(16, r.width / 2) };
  });
}
async function assertSidebarHeld(page, at0, how) {
  const now = await page.evaluate(() => ({ y: scrollY, max: document.documentElement.scrollHeight - innerHeight }));
  assert.ok(Math.abs(now.y - now.max) <= 1, how + ': reached the very bottom, scrollY=' + now.y + ' of ' + now.max);
  const b = await sidebarBox(page);
  assert.ok(Math.abs(b.top - at0.top) <= 0.5 && Math.abs(b.bottom - at0.bottom) <= 0.5,
    how + ': the sidebar stays at ' + at0.top + '..' + at0.bottom + ', got ' + b.top + '..' + b.bottom);
  const hits = await page.evaluate((a) => {
    const inSb = (y) => { const e = document.elementFromPoint(a.x, y); return !!(e && e.closest('.reader-sidebar')); };
    return { aboveTop: inSb(a.top - 4), insideTop: inSb(a.top + 4), insideBottom: inSb(a.bottom - 4), belowBottom: inSb(a.bottom + 4) };
  }, at0);
  assert.deepStrictEqual(hits, { aboveTop: false, insideTop: true, insideBottom: true, belowBottom: false },
    how + ': what is painted at the sidebar\'s top-of-page edges');
}
async function toTopOfPage(page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await settle(page);
}
async function scrollToBottomBy(page, how) {
  if (how === 'End') await page.keyboard.press('End');
  else if (how === 'wheel') {
    await page.mouse.move(Math.round((await page.viewportSize()).width * 0.6), 300);
    for (let i = 0; i < 60; i++) {
      await page.mouse.wheel(0, 600);
      if (await page.evaluate(() => scrollY >= document.documentElement.scrollHeight - innerHeight - 1)) break;
    }
  } else await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await settle(page);
}
for (const vp of [DESKTOP, { width: 1280, height: 720 }, { width: 1920, height: 1080 }, { width: 1280, height: 600 }]) {
  check('sidebar: stays put at the very bottom of the page, open and as the rail, ' + vp.width + 'x' + vp.height, vp, async (page) => {
    for (const rail of [false, true]) {
      if (rail) { await page.click('#toc-collapse-toggle'); await settle(page); }
      const at0 = await sidebarBox(page);
      for (const how of ['End', 'wheel', 'scrollTo']) {
        await toTopOfPage(page);
        await scrollToBottomBy(page, how);
        await assertSidebarHeld(page, at0, (rail ? 'rail' : 'open') + ', ' + how);
      }
    }
  });
}
check('sidebar: stays put at the bottom after a TOC jump to the last section and a theme toggle', DESKTOP, async (page) => {
  const at0 = await sidebarBox(page);
  await page.click('#toc-expand-all');
  await page.click('.toc-list a[href="#8-1-child-of-8"]', { position: { x: 24, y: 10 } });
  await settle(page);
  await scrollToBottomBy(page, 'End');
  await assertSidebarHeld(page, at0, 'TOC jump then End');
  await page.click('.md2doc-theme-toggle');
  await themeSettled(page);
  await scrollToBottomBy(page, 'wheel');
  await assertSidebarHeld(page, at0, 'after a theme toggle');
  await page.setViewportSize({ width: 1280, height: 720 });
  await settle(page);
  await toTopOfPage(page);
  const at1 = await sidebarBox(page);
  await scrollToBottomBy(page, 'End');
  await assertSidebarHeld(page, at1, 'after a resize');
});
check('sidebar: a document shorter than the window does not scroll and its sidebar stays put', DESKTOP, async (page) => {
  await page.goto(fixtureUrl('short-sidebar', ['# Short', '', '## A', '', 'Text.', '', '## B', '', 'More text.', '']), { waitUntil: 'load' });
  await settle(page);
  const at0 = await sidebarBox(page);
  const max = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  assert.strictEqual(max, 0, 'nothing to scroll');
  await scrollToBottomBy(page, 'wheel');
  await assertSidebarHeld(page, at0, 'short document, wheel');
});
check('sidebar: stays put at the very bottom with classic scrollbars', DESKTOP, async (page) => {
  const sb = await page.evaluate(() => innerWidth - document.documentElement.clientWidth);
  assert.strictEqual(sb, 15, 'classic 15 px page scrollbar present');
  const at0 = await sidebarBox(page);
  for (const how of ['End', 'wheel']) {
    await toTopOfPage(page);
    await scrollToBottomBy(page, how);
    await assertSidebarHeld(page, at0, 'classic scrollbars, ' + how);
  }
}, undefined, { engines: ['chromium'], launch: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

// ── Chapters of a multi-H1 TOC (R3, user decision B) ───────────────────────
// Two or more H1s that the TOC keeps as its top level are chapters: a rule and
// a gap set each one apart from the one above. Font weight does not change.
const CHAPTERS_MD = [];
for (let c = 1; c <= 3; c++) {
  CHAPTERS_MD.push('# ' + c + ' Chapter ' + c, '', filler('c' + c, 1), '');
  for (let s = 1; s <= 3; s++) CHAPTERS_MD.push('## ' + c + '.' + s + ' Section ' + c + '.' + s, '', filler(c + '.' + s, 1), '');
}
const CHAPTERS_URL = fixtureUrl('chapters', CHAPTERS_MD);
async function chapterRows(page) {
  return page.evaluate(() => {
    const lis = [...document.querySelectorAll('nav.toc > .toc-list-level-1 > .toc-item')];
    return { n: lis.length, gap: Math.round(lis[1].querySelector('a').getBoundingClientRect().top - lis[0].getBoundingClientRect().bottom),
      border: getComputedStyle(lis[1]).borderTopWidth + ' ' + getComputedStyle(lis[1]).borderTopColor,
      firstBorder: getComputedStyle(lis[0]).borderTopWidth,
      weight: getComputedStyle(lis[2].querySelector('a')).fontWeight };
  });
}
check('desktop: multi-H1 chapters are separated, weight unchanged', DESKTOP, async (page) => {
  await page.goto(CHAPTERS_URL, { waitUntil: 'load' }); await loaded(page);
  // Read before anything scrolls to chapter 3: an active row's ancestors are bold by design.
  const r = await chapterRows(page);
  assert.strictEqual(r.n, 3, 'three chapter rows');
  assert.ok(r.gap >= 16, 'gap between chapter 1 and chapter 2 >= 16 px, got ' + r.gap);
  assert.strictEqual(r.border, '1px rgb(216, 222, 228)', 'rule above chapter 2');
  assert.strictEqual(r.firstBorder, '0px', 'no rule above the first chapter');
  assert.strictEqual(r.weight, '400', 'chapter rows keep their weight');
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  const d = await chapterRows(page);
  assert.strictEqual(d.border, '1px rgb(56, 57, 60)', 'dark: the rule follows token rule-2');
});
check('phone: multi-H1 chapters are separated in the drawer, weight unchanged', PHONE, async (page) => {
  await page.goto(CHAPTERS_URL, { waitUntil: 'load' }); await loaded(page);
  await page.click('#sidebar-toggle'); await settle(page); await sidebarSettled(page);
  const r = await chapterRows(page);
  assert.strictEqual(r.n, 3, 'three chapter rows');
  assert.ok(r.gap >= 16, 'gap between chapter 1 and chapter 2 >= 16 px, got ' + r.gap);
  assert.strictEqual(r.border, '1px rgb(216, 222, 228)', 'rule above chapter 2');
  assert.strictEqual(r.firstBorder, '0px', 'no rule above the first chapter');
  assert.strictEqual(r.weight, '400', 'chapter rows keep their weight');
}, { hasTouch: true, isMobile: true });
// Guard (green by design): a flattened single-H1 TOC is untouched.
check('desktop: a single-H1 TOC has no chapter separators', DESKTOP, async (page) => {
  const r = await page.evaluate(() => ({
    marked: document.querySelector('nav.toc').hasAttribute('data-toc-chapters'),
    rows: [...document.querySelectorAll('nav.toc > .toc-list-level-1 > .toc-item')].map((li) => getComputedStyle(li).borderTopWidth + ' ' + getComputedStyle(li).marginTop),
  }));
  assert.strictEqual(r.marked, false, 'no data-toc-chapters');
  assert.ok(r.rows.length > 1, 'several top-level rows, got ' + r.rows.length);
  assert.deepStrictEqual(r.rows.filter((v) => v !== '0px 0px'), [], 'every top-level row: no rule, no margin');
});

// ── The reading line on resizes (R4) ──────────────────────────────────────
// The rule the runtime follows, minus the click pin: the last heading with a
// TOC row whose top is at or above 35% of the viewport, else the first one.
async function readingLine(page) {
  return page.evaluate(() => {
    const line = window.innerHeight * 0.35;
    const rows = new Set([...document.querySelectorAll('.toc a[href^="#"]')].map((a) => a.getAttribute('href').slice(1)));
    let first = null;
    let expected = null;
    for (const h of document.querySelectorAll('[data-reader-heading]')) {
      if (!rows.has(h.id)) continue;
      if (!first) first = h.id;
      if (h.getBoundingClientRect().top <= line) expected = h.id; else break;
    }
    return { expected: expected || first, active: window.__readerState.activeSectionId };
  });
}
async function scrollHeadingTo(page, id, top) {
  await page.evaluate(([i, t]) => window.scrollBy(0, document.getElementById(i).getBoundingClientRect().top - t), [id, top]);
}
check('reading line: a height-only resize moves the highlight', DESKTOP, async (page) => {
  await page.goto(FOLLOWUP_URL, { waitUntil: 'load' }); await loaded(page);
  await scrollHeadingTo(page, '6-1-child-of-6', 270); await settle(page);
  await page.setViewportSize({ width: 1440, height: 500 }); await settle(page);
  const r = await readingLine(page);
  assert.strictEqual(r.expected, '6-section-6', 'the shorter viewport puts the line above 6.1, ' + JSON.stringify(r));
  assert.strictEqual(r.active, r.expected, 'the highlight follows the line, ' + JSON.stringify(r));
});
// A column change with no window resize and no scroll: at 1250 px the
// collapse widens the column enough to rewrap section 1's paragraphs, so 1.1
// moves up (621 -> 522 px when measured) while scrollY stays 0 and no scroll
// event fires. The viewport height puts the reading line 12 px above 1.1
// before the click, so only a pass run from the column ResizeObserver moves
// the highlight onto 1.1.
check('reading line: collapsing the sidebar recomputes the highlight', DESKTOP, async (page) => {
  await page.setViewportSize({ width: 1250, height: 900 });
  await page.goto(FOLLOWUP_URL, { waitUntil: 'load' }); await loaded(page);
  const t = await topOf(page, '1-1-child-of-1');
  await page.setViewportSize({ width: 1250, height: Math.floor((t - 12) / 0.35) });
  await page.goto(FOLLOWUP_URL, { waitUntil: 'load' }); await loaded(page);
  const before = await readingLine(page);
  const t0 = await topOf(page, '1-1-child-of-1');
  assert.notStrictEqual(before.expected, '1-1-child-of-1', 'the line starts above 1.1, top=' + t0 + ' ' + JSON.stringify(before));
  await page.click('#toc-collapse-toggle'); await settle(page);
  const r = await readingLine(page);
  const t1 = await topOf(page, '1-1-child-of-1');
  const y = await page.evaluate(() => Math.round(scrollY));
  assert.strictEqual(y, 0, 'no scroll happened');
  assert.ok(t1 < t0 - 20, 'the wider column pulled 1.1 up, ' + Math.round(t0) + ' -> ' + Math.round(t1));
  assert.strictEqual(r.expected, '1-1-child-of-1', 'the line now sits below 1.1, ' + JSON.stringify(r));
  assert.strictEqual(r.active, r.expected, 'the highlight follows the line, ' + JSON.stringify(r));
});

// ── Short tail sections keep a clicked row lit (R5) ───────────────────────
// The last sections are too short to reach the reading line even at the
// bottom of the page, so a click on one of them used to light 8.1 instead.
const SHORT_TAIL = ['9-short-nine', '10-short-ten', '11-short-eleven'];
for (const [label, viewport, ctx] of [['desktop', DESKTOP, undefined], ['phone', PHONE, { hasTouch: true, isMobile: true }]]) {
  check('short tail: ' + label + ' click on each of the last short sections lights its row', viewport, async (page) => {
    for (const id of SHORT_TAIL) {
      await page.goto(FOLLOWUP_URL, { waitUntil: 'load' }); await loaded(page);
      if (label === 'phone') { await page.click('#sidebar-toggle'); await settle(page); await sidebarSettled(page); }
      await page.click('#toc-expand-all');
      await page.click('.toc-list a[href="#' + id + '"]'); await settle(page);
      const rows = await activeRows(page);
      assert.deepStrictEqual(rows.map((r) => r.href), ['#' + id], id + ': the clicked row is the one lit, got ' + JSON.stringify(rows.map((r) => r.href)));
    }
  }, ctx);
}
// Guard (green by design): only a click pins; a plain scroll to the bottom
// leaves the highlight on the reading line, not on the last row.
check('short tail: a plain scroll to the bottom does not light the last row', DESKTOP, async (page) => {
  await page.goto(FOLLOWUP_URL, { waitUntil: 'load' }); await loaded(page);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await settle(page);
  const r = await readingLine(page);
  assert.notStrictEqual(r.expected, '11-short-eleven', 'the line is not on the last row, ' + JSON.stringify(r));
  assert.strictEqual(r.active, r.expected, 'the highlight follows the line, ' + JSON.stringify(r));
});

// ── The search freeze ends on a TOC click or a user scroll (R6, R6b) ──────
// Selecting a search result freezes the highlight on the hit's section so the
// jump does not move it. A TOC click, or a wheel / touch scroll in the content,
// is the reader moving on; a wheel over the sidebar (the results list) is not,
// and neither is a programmatic scroll.
async function frozenOnZebrafinch(page) {
  await page.goto(FOLLOWUP_URL, { waitUntil: 'load' }); await loaded(page);
  await page.fill('#doc-search-input', 'zebrafinch');
  await page.press('#doc-search-input', 'Enter'); await settle(page);
  return page.evaluate(() => window.__readerState.activeSectionId);
}
check('frozen: a TOC click moves the highlight', DESKTOP, async (page) => {
  const frozenAt = await frozenOnZebrafinch(page);
  assert.notStrictEqual(frozenAt, '2-section-2', 'the search froze somewhere else, frozenAt=' + frozenAt);
  await page.click('#toc-expand-all');
  await page.click('.toc-list a[href="#2-section-2"]'); await settle(page);
  const rows = await activeRows(page);
  assert.deepStrictEqual(rows.map((r) => r.href), ['#2-section-2'], 'the clicked row is lit, got ' + JSON.stringify(rows.map((r) => r.href)));
});
check('frozen: a wheel in the content follows the reading line again', DESKTOP, async (page) => {
  const frozenAt = await frozenOnZebrafinch(page);
  // The visible middle of the content column (its box is far taller than the viewport).
  const pt = await page.evaluate(() => {
    const r = document.querySelector('main.content').getBoundingClientRect();
    return { x: Math.round((r.left + r.right) / 2), y: Math.round((Math.max(r.top, 0) + Math.min(r.bottom, innerHeight)) / 2) };
  });
  const hit = await page.evaluate(({ x, y }) => !!(document.elementFromPoint(x, y) || document.body).closest('main.content'), pt);
  assert.strictEqual(hit, true, 'the wheel point is over the content, ' + JSON.stringify(pt));
  await page.mouse.move(pt.x, pt.y);
  await wheelAt(page, 0, 1500);
  const r = await readingLine(page);
  assert.notStrictEqual(r.expected, frozenAt, 'the wheel moved the line off the frozen section, ' + JSON.stringify(r));
  assert.strictEqual(r.active, r.expected, 'the highlight follows the line, frozenAt=' + frozenAt + ' ' + JSON.stringify(r));
});
// Guard (green by design): a wheel over the results list, then a programmatic
// scroll, leaves the highlight frozen.
check('frozen: a wheel over the results list keeps it frozen', DESKTOP, async (page) => {
  const frozenAt = await frozenOnZebrafinch(page);
  const pt = await page.$eval('#search-results-list', (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(r.height, 40) / 2) }; });
  const hit = await page.evaluate(({ x, y }) => !!(document.elementFromPoint(x, y) || document.body).closest('#search-results-list'), pt);
  assert.strictEqual(hit, true, 'the wheel point is over the results list, ' + JSON.stringify(pt));
  await page.mouse.move(pt.x, pt.y);
  await wheelAt(page, 0, 300);
  await page.evaluate(() => window.scrollBy(0, 1500)); await settle(page);
  const r = await readingLine(page);
  assert.notStrictEqual(r.expected, frozenAt, 'the scroll moved the line off the frozen section, ' + JSON.stringify(r));
  assert.strictEqual(r.active, frozenAt, 'still frozen, ' + JSON.stringify(r));
});
check('frozen: a touchmove in the content unfreezes', DESKTOP, async (page) => {
  const frozenAt = await frozenOnZebrafinch(page);
  await page.evaluate(() => document.querySelector('main.content p').dispatchEvent(new Event('touchmove', { bubbles: true })));
  await page.evaluate(() => window.scrollBy(0, 1500)); await settle(page);
  const r = await readingLine(page);
  assert.notStrictEqual(r.expected, frozenAt, 'the scroll moved the line off the frozen section, ' + JSON.stringify(r));
  assert.strictEqual(r.active, r.expected, 'the highlight follows the line, frozenAt=' + frozenAt + ' ' + JSON.stringify(r));
});

// Keyboard scrolling is scrolling (R17): with focus on the page, a scroll key
// ends the freeze like a wheel does. Inside the sidebar or an editable field
// the same keys are the reader working that control, and keep it.
for (const [key, times] of [['PageDown', 3], ['Space', 3], ['End', 1], ['ArrowDown', 20]]) {
  check('frozen: ' + (/^[AEIOU]/.test(key) ? 'an ' : 'a ') + key + ' in the content follows the reading line', DESKTOP, async (page) => {
    const frozenAt = await frozenOnZebrafinch(page);
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    const focus = await page.evaluate(() => document.activeElement.tagName);
    assert.strictEqual(focus, 'BODY', 'focus is on the page');
    for (let i = 0; i < times; i++) { await page.keyboard.press(key); await settle(page); }
    await settle(page);
    const r = await readingLine(page);
    assert.notStrictEqual(r.expected, frozenAt, key + ' moved the line off the frozen section, ' + JSON.stringify(r));
    assert.strictEqual(r.active, r.expected, key + ': the highlight follows the line, frozenAt=' + frozenAt + ' ' + JSON.stringify(r));
  });
}
// Guard (green by design): the same keys typed into the search box are not a page scroll.
check('frozen: scroll keys inside the search box keep it frozen', DESKTOP, async (page) => {
  const frozenAt = await frozenOnZebrafinch(page);
  const focus = await page.evaluate(() => document.activeElement.id);
  assert.strictEqual(focus, 'doc-search-input', 'focus stays in the search box');
  for (const key of ['PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Space']) { await page.keyboard.press(key); await settle(page); }
  await page.evaluate(() => window.scrollBy(0, 1500)); await settle(page);
  const r = await readingLine(page);
  assert.notStrictEqual(r.expected, frozenAt, 'the scroll moved the line off the frozen section, ' + JSON.stringify(r));
  assert.strictEqual(r.active, frozenAt, 'still frozen, ' + JSON.stringify(r));
});
// A sideways wheel (a wide table's swipe) and ctrl+wheel (zoom) do not scroll
// the page, so they keep the freeze.
check('frozen: a sideways wheel or a ctrl+wheel keeps it frozen', DESKTOP, async (page) => {
  const frozenAt = await frozenOnZebrafinch(page);
  const pt = await page.evaluate(() => {
    const r = document.querySelector('main.content').getBoundingClientRect();
    return { x: Math.round((r.left + r.right) / 2), y: Math.round((Math.max(r.top, 0) + Math.min(r.bottom, innerHeight)) / 2) };
  });
  await page.mouse.move(pt.x, pt.y);
  await wheelAt(page, 120, 0);
  await page.evaluate(() => document.querySelector('main.content p').dispatchEvent(new WheelEvent('wheel', { deltaY: 120, ctrlKey: true, bubbles: true })));
  await page.evaluate(() => window.scrollBy(0, 1500)); await settle(page);
  const r = await readingLine(page);
  assert.notStrictEqual(r.expected, frozenAt, 'the scroll moved the line off the frozen section, ' + JSON.stringify(r));
  assert.strictEqual(r.active, frozenAt, 'still frozen, ' + JSON.stringify(r));
});
// The lightbox is a layer of its own: a wheel there zooms the picture.
check('frozen: a wheel in the lightbox keeps it frozen', DESKTOP, async (page) => {
  await page.click('main.content .graphviz svg'); await settle(page);
  const open = await page.evaluate(() => { const b = document.querySelector('.lightbox'); return !!b && !b.hidden; });
  assert.strictEqual(open, true, 'lightbox open');
  await page.fill('#doc-search-input', 'zebrafinch');
  await page.press('#doc-search-input', 'Enter'); await settle(page);
  const frozenAt = await page.evaluate(() => window.__readerState.activeSectionId);
  const pt = await page.$eval('.lightbox-stage', (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; });
  const hit = await page.evaluate(({ x, y }) => !!(document.elementFromPoint(x, y) || document.body).closest('.lightbox'), pt);
  assert.strictEqual(hit, true, 'the wheel point is in the lightbox, ' + JSON.stringify(pt));
  await page.mouse.move(pt.x, pt.y);
  await wheelAt(page, 0, 120);
  await page.keyboard.press('Escape'); await settle(page);
  // That Esc closed the picture; the search under it is still there.
  assert.deepStrictEqual(await page.evaluate(() => [document.querySelector('.lightbox').hidden, document.querySelectorAll('.search-result-item').length > 0]),
    [true, true], 'Esc closes the lightbox and keeps the search');
  await page.evaluate(() => window.scrollBy(0, 1500)); await settle(page);
  const r = await readingLine(page);
  assert.notStrictEqual(r.expected, frozenAt, 'the scroll moved the line off the frozen section, ' + JSON.stringify(r));
  assert.strictEqual(r.active, frozenAt, 'still frozen, ' + JSON.stringify(r));
});
// The freeze also stopped the TOC from opening the hit's path. When the reader
// scrolls away but stays in the hit's (nested) section, the active id does not
// change, so the row must still be revealed and centred on the way out.
check('frozen: after a small wheel inside a nested hit the row is revealed and centred', TRACK_VIEW, async (page) => {
  await page.goto(TRACK_URL, { waitUntil: 'load' }); await loaded(page);
  // Paragraph 2, so the centred hit leaves 20.3's heading well above the line:
  // the line is in the hit's section before the wheel as well as after it.
  await page.fill('#doc-search-input', 'paragraph 2 of section 20.3');
  await page.press('#doc-search-input', 'Enter'); await settle(page);
  const frozenAt = await page.evaluate(() => window.__readerState.activeSectionId);
  assert.strictEqual(frozenAt, '20-3-sub-20-3', 'frozen on the nested hit');
  const r0 = await readingLine(page);
  assert.strictEqual(r0.expected, frozenAt, 'the line is in the hit section before the wheel, ' + JSON.stringify(r0));
  const pt = await page.evaluate(() => {
    const r = document.querySelector('main.content').getBoundingClientRect();
    return { x: Math.round((r.left + r.right) / 2), y: Math.round((Math.max(r.top, 0) + Math.min(r.bottom, innerHeight)) / 2) };
  });
  await page.mouse.move(pt.x, pt.y);
  await wheelAt(page, 0, 40);
  const r = await readingLine(page);
  assert.strictEqual(r.expected, frozenAt, 'still in the hit section, ' + JSON.stringify(r));
  assert.strictEqual(r.active, frozenAt, 'active row unchanged, ' + JSON.stringify(r));
  const row = await page.evaluate(() => {
    const a = document.querySelector('.toc a.is-active');
    const sc = document.querySelector('.toc > .toc-list');
    const br = sc.getBoundingClientRect();
    const rr = a.getBoundingClientRect();
    const closed = a.closest('details:not([open])');
    return { href: a.getAttribute('href'), underClosed: !!closed, h: Math.round(rr.height),
      inBox: rr.top >= br.top - 1 && rr.bottom <= br.bottom + 1,
      mid: +(((rr.top + rr.bottom) / 2 - br.top) / sc.clientHeight).toFixed(2),
      atEdge: sc.scrollTop <= 1 || sc.scrollTop >= sc.scrollHeight - sc.clientHeight - 1 };
  });
  assert.strictEqual(row.underClosed, false, 'the row is not inside a closed section, ' + JSON.stringify(row));
  assert.strictEqual(row.inBox, true, 'the row is inside the TOC box, ' + JSON.stringify(row));
  assert.strictEqual(row.atEdge, false, 'the TOC can centre this row, ' + JSON.stringify(row));
  assert.ok(row.mid >= 0.2 && row.mid <= 0.6, 'the row is centred, ' + JSON.stringify(row));
});

// ── v3173 Task 9 (C11): search finds text inside a native inline svg ──
const C11_MD = ['# C11 doc', '', '## Head one', '',
  '<svg id="c11" width="200" height="40" xmlns="http://www.w3.org/2000/svg"><text id="c11t" x="4" y="24">Zeta label</text></svg>', '',
  filler('c11', 3), ''];
let c11Url = null;
const c11 = () => c11Url || (c11Url = fixtureUrl('c11', C11_MD));
for (const [label, vp] of [['desktop', DESKTOP], ['phone', PHONE]]) {
  check('v3173 C11: search for text inside an inline svg highlights it (' + label + ')', vp, async (page) => {
    await gotoTheme(page, c11());
    await page.fill('#doc-search-input', 'Zeta label');
    await page.press('#doc-search-input', 'Enter');
    await settle(page);
    const st = await page.evaluate(() => {
      const hit = document.querySelector('svg .svg-hit, svg text.svg-hit');
      const r = hit ? hit.getBoundingClientRect() : null;
      const cs = hit ? getComputedStyle(hit) : null;
      return { hits: document.querySelectorAll('svg .svg-hit').length, inView: !!r && r.top >= 0 && r.bottom <= innerHeight && r.right <= innerWidth,
        stroke: cs ? cs.stroke : null, text: hit ? hit.textContent : null };
    });
    assert.strictEqual(st.hits, 1, 'one svg hit ' + JSON.stringify(st));
    assert.strictEqual(st.inView, true, 'the hit is in the viewport ' + JSON.stringify(st));
    assert.strictEqual(st.stroke, 'rgb(253, 230, 138)', 'the hit halo is the light yellow (light) ' + JSON.stringify(st));
    // On a phone the search box lives in the closed drawer, so clear it from the page.
    await page.evaluate(() => document.getElementById('doc-search-clear').click());
    await settle(page);
    const after = await page.evaluate(() => ({ hits: document.querySelectorAll('.svg-hit').length, text: document.getElementById('c11t').textContent, kids: document.getElementById('c11t').childNodes.length }));
    assert.deepStrictEqual(after, { hits: 0, text: 'Zeta label', kids: 1 }, 'cleared');
  });
}
// Fix round 1 (I2): the halo is painted on the svg plate, white in both themes.
check('v3173 C11: the halo keeps its yellow in dark (the plate is white)', DESKTOP, async (page) => {
  await gotoTheme(page, c11());
  await page.click('#md2doc-theme-toggle'); await themeSettled(page);
  await page.fill('#doc-search-input', 'Zeta label');
  await page.press('#doc-search-input', 'Enter');
  await settle(page);
  const st = await page.evaluate(() => { const h = document.querySelector('svg .svg-hit'); return h ? getComputedStyle(h).stroke : null; });
  assert.strictEqual(st, 'rgb(253, 230, 138)');
});
// Fix round 1 (I1): a hit across two text nodes under one parent is flagged once
// and cleared once; clearing used to unwrap the whole text element.
const C11B_MD = ['# C11 b', '', '## Head one', '',
  '<svg width="300" height="40" xmlns="http://www.w3.org/2000/svg"><text id="t1" x="4" y="24">Zeta <tspan font-weight="bold">bold</tspan> label</text></svg>', '',
  '<svg width="300" height="40" xmlns="http://www.w3.org/2000/svg"><text id="t2" x="4" y="24">Omega<!-- c --> label</text></svg>', '',
  filler('c11b', 3), ''];
let c11bUrl = null;
const c11b = () => c11bUrl || (c11bUrl = fixtureUrl('c11b', C11B_MD));
// t1 flags the text and its tspan (two elements); t2 flags the one text element.
for (const [id, q, want, flags] of [['t1', 'Zeta bold label', 'Zeta bold label', 2], ['t2', 'Omega label', 'Omega label', 1]]) {
  check('v3173 C11: a hit across two text nodes of one svg text survives clearing (' + id + ')', DESKTOP, async (page) => {
    await gotoTheme(page, c11b());
    await page.fill('#doc-search-input', q);
    await page.press('#doc-search-input', 'Enter');
    await settle(page);
    const hit = await page.evaluate((i) => ({ flagged: document.getElementById(i).classList.contains('svg-hit'), n: document.querySelectorAll('.svg-hit').length }), id);
    assert.deepStrictEqual(hit, { flagged: true, n: flags });
    await page.click('#search-next'); await settle(page);
    await page.evaluate(() => document.getElementById('doc-search-clear').click()); await settle(page);
    const after = await page.evaluate((i) => { const e = document.getElementById(i); return { there: !!e, text: e ? e.textContent : null, hits: document.querySelectorAll('.svg-hit').length }; }, id);
    assert.deepStrictEqual(after, { there: true, text: want, hits: 0 });
  });
}

// ── v3.24.0: accessibility of the reader page ──
// The README demo document (task lists, tables, diagrams), rendered by the
// lib: every task checkbox is named by its item's text, and one axe-core scan
// (a pinned devDependency) finds no serious or critical violation.
const AXE_SRC = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
check('desktop: v3240 a11y: task checkboxes are named and axe finds no serious or critical issue', DESKTOP, async (page) => {
  const demo = fs.readFileSync(path.join(REPO, 'docs', 'readme', 'demo.md'), 'utf8');
  await page.goto(fixtureUrl('a11y-demo', demo.split('\n')), { waitUntil: 'load' }); await loaded(page);
  const boxes = await page.evaluate(() => Array.from(document.querySelectorAll('.content input[type="checkbox"]'))
    .map((b) => ({ name: b.getAttribute('aria-label'), text: b.parentElement.querySelector('.task-text').textContent.replace(/\s+/g, ' ').trim() })));
  assert.ok(boxes.length >= 2, 'the demo has task items: ' + boxes.length);
  boxes.forEach((b) => assert.ok(b.name && b.name === b.text, 'named by its text: ' + JSON.stringify(b)));
  await page.addScriptTag({ content: AXE_SRC });
  const bad = await page.evaluate(async () => {
    const res = await window.axe.run(document, { resultTypes: ['violations'] });
    return res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => v.impact + ' ' + v.id + ': ' + v.nodes.slice(0, 5).map((n) => n.target.join(' ')).join(', '));
  });
  assert.deepStrictEqual(bad, []);
});

// The parent of a formula in bold or in a link has no box of its own: it was
// taken for a column 0 px wide, and the formula printed at half size.
check('desktop: printing leaves a formula that fits at its size, inside bold and a link too', DESKTOP, async (page) => {
  const f = '$$x_1 + x_2 + x_3 + x_4 + x_5 + x_6 + x_7 + x_8 = y$$';
  await page.goto(fixtureUrl('print-formula', ['# P', '', f, '', '**bold: ' + f + '**', '', '- [link ' + f + '](https://example.com)']), { waitUntil: 'load' });
  await loaded(page);
  const zooms = await page.evaluate(() => {
    window.dispatchEvent(new Event('beforeprint'));
    const z = Array.from(document.querySelectorAll('main.content .katex-display')).map((e) => e.style.zoom);
    window.dispatchEvent(new Event('afterprint'));
    return z;
  });
  assert.deepStrictEqual(zooms, ['', '', '']);
});

// A printout has no scrollbar: a wide table is fitted for the time of the print
// (test/cli-pdf.test.js reads the PDF itself; page.pdf() is Chromium only).
for (const [label, view] of [['desktop', DESKTOP], ['phone', { width: 390, height: 844 }]]) {
  check(label + ': printing fits a wide table and leaves the page as it was', view, async (page) => {
    const cell = '接收端準備好時拉高否則一直保持低電位直到下一次';
    await page.goto(fixtureUrl('print-fit', ['# P', '', '| A | B | C | D |', '|---|---|---|---|', '| tx | ' + [cell, cell, cell].join(' | ') + ' |', '',
      '| a | b |', '|---|---|', '| 1 | 2 |']), { waitUntil: 'load' });
    await loaded(page);
    const r = await page.evaluate(() => {
      const main = document.querySelector('main.content');
      const tables = Array.from(main.querySelectorAll('table'));
      const before = main.innerHTML;
      window.dispatchEvent(new Event('beforeprint'));
      const during = tables.map((t) => t.classList.contains('print-fit'));
      tables[0].style.width = '658px';
      const need = tables[0].scrollWidth;
      tables[0].style.width = '';
      window.dispatchEvent(new Event('afterprint'));
      return { during, need, same: main.innerHTML === before };
    });
    assert.deepStrictEqual(r.during, [true, false], 'only the table wider than the page');
    assert.ok(r.need <= 660, 'it fits the page: ' + r.need);
    assert.ok(r.same, 'the page is as it was');
  });
}

// The HTML a colleague comments in (lib/review-copy.js).
require('./tools/review-copy.js')(check, { fixtureUrl, loaded, settle, until, tmpDir, DESKTOP, PHONE });

(async () => {
  const engines = (process.env.MD2DOC_ENGINES || 'chromium,webkit').split(',').map((s) => s.trim()).filter(Boolean);
  const only = process.argv[2];
  // Checks registered below this function are only in `checks` once the
  // module body has finished, so nothing here may read `checks` before the
  // first await (the browser launch used to be it).
  await new Promise((r) => setImmediate(r));
  // Sharding and parallel workers: test/tools/shard.js.
  if (shard.LISTING) return shard.listAndExit(checks, engines, only);
  const forked = await shard.forkWorkers(__filename, 'reader-click');
  if (forked) {
    if (!forked.ran && !forked.code) { console.error('no check matched ' + JSON.stringify(only)); process.exit(1); }
    if (forked.code) { console.error(forked.failed + ' of ' + forked.ran + ' click check(s) failed'); process.exit(1); }
    console.log('reader-click: ' + forked.ran + ' checks passed');
    process.exit(0);
  }
  let failed = 0;
  let ran = 0;
  for (const engine of engines) {
    const browser = await playwright[engine].launch();
    try {
      await warmUpFrames(browser, engine);
      for (const { c } of shard.selected(checks, engine, only)) {
        ran++;
        const own = c.opts.launch ? await playwright[engine].launch(c.opts.launch) : null;
        if (own) await warmUpFrames(own, engine);
        const context = await (own || browser).newContext(Object.assign({ viewport: c.viewport }, c.ctx));
        const page = await context.newPage();
        try {
          await page.goto(URL, { waitUntil: 'load' });
          if (!(c.ctx && c.ctx.javaScriptEnabled === false)) await loaded(page);
          await c.fn(page);
          console.log('ok   [' + engine + '] ' + c.name);
        } catch (e) {
          failed++;
          console.log('FAIL [' + engine + '] ' + c.name + '\n     ' + (e && e.message));
        } finally {
          await context.close();
          if (own) await own.close();
        }
      }
    } finally {
      await browser.close();
    }
  }
  if (shard.SHARD) shard.printTally(ran, failed);
  if (!ran && !shard.CHILD) { console.error('no check matched ' + JSON.stringify(only)); process.exit(1); }
  if (failed) { console.error(failed + ' of ' + ran + ' click check(s) failed'); process.exit(1); }
  console.log('reader-click: ' + ran + ' checks passed' + (shard.SHARD ? ' (shard ' + shard.SHARD.index + '/' + shard.SHARD.total + ')' : ''));
})();
