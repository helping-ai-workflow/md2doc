#!/usr/bin/env node
'use strict';

// The dark / light toggle on a LARGE document (v3.20.x): a real 650 KB spec with
// nine WaveDrom, five Graphviz and one Mermaid diagram froze Chromium for ~260 ms
// per click. Two causes, two fixes in lib/theme/runtime.js, checked here in
// Chromium and WebKit on documents generated below (nothing large is committed):
//
//   1. Batched reads / writes. The recolour read a computed style right after a
//      write, per element, so every read forced a style recalc (and a geometry
//      read a layout): the count grew with the number of diagram elements.
//   2. Viewport first. Only the diagrams within a viewport height of the screen
//      are recoloured before the next frame; the rest wait for idle time, an
//      IntersectionObserver, or a scroll that brings them near — and must never
//      be seen in their light colours.
//
// What is asserted:
//   - structure (Chromium, CDP): from the click to the next frame, LayoutCount
//     and RecalcStyleCount do not grow with the number of diagrams (N vs 3N);
//   - fluency (Chromium): click → next frame on the large document; what the
//     dark toggle costs beyond the light one (the theme flip's own restyle, the
//     floor) is bounded by the README's whole toggle on the same machine;
//   - correctness (both): after a toggle, a jump to the end and a scroll through
//     the whole page, every diagram ever in view was already recoloured, and in
//     the end every svg element's style attribute equals the all-at-once
//     recolour; dark → light restores every style byte for byte; three quick
//     clicks end right; print and screenshot mode see no diagram left waiting.
//
// Run:  node test/theme-toggle-perf.test.js          (part of `npm run test:browser`)
// One engine:  MD2DOC_ENGINES=webkit node test/theme-toggle-perf.test.js

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');
const playwright = require('playwright');

const REPO = path.resolve(__dirname, '..');
const BIN = path.join(REPO, 'bin', 'md2doc.js');
const DESKTOP = { width: 1440, height: 900 };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const RECOLOUR = '.content .graphviz svg, .content [id^="WaveDrom_Display_"] svg, .content .wavedrom-diagram svg, .content .mermaid svg';

// ── Fixtures ─────────────────────────────────────────────────────────────────
function para(s, i) {
  return ('Paragraph ' + i + ' of section ' + s + ': the transmit path forwards each beat, keeps the sideband aligned and reports `rg_status_' + i + '` to the host. ').repeat(3);
}
function wave(i) {
  return ['\x60\x60\x60wavedrom', JSON.stringify({
    signal: [
      { name: 'clk', wave: 'p.........' },
      { name: 'valid_' + i, wave: '01.0.1..0.', node: '.a...b....' },
      { name: 'data', wave: 'x3.4.5..x.', data: ['HDR', 'PAY' + i, 'TAIL'] },
      ['grp', { name: 'ready', wave: '1.0.1.....' }, { name: 'state', wave: '2.3.4.5.2.', data: ['IDLE', 'RUN', 'WAIT', 'DONE', 'IDLE'] }],
      { name: 'err', wave: '0......1.0' },
    ],
    edge: ['a~>b lat ' + i],
  }), '\x60\x60\x60'];
}
// Filled nodes, a filled cluster, an HTML-table node with mid-grey cells and
// dark author text: every branch of the text-contrast rule, so geometry is needed.
function dot(i) {
  return ['\x60\x60\x60dot', 'digraph G' + i + ' { rankdir=LR; node [shape=box, style=filled, fillcolor="#90caf9"];',
    '  subgraph cluster_a { label="Block ' + i + '"; style=filled; fillcolor="#eeeeee"; a; b [fillcolor="#ffffff"]; c [fillcolor="#4a90d9", fontcolor="#111111"]; }',
    '  reg [shape=plaintext, style="", label=<<table border="0" cellborder="1" cellspacing="0"><tr><td bgcolor="#888888"><font color="#222222">R0</font></td><td>R1</td></tr><tr><td bgcolor="#e0e0e0">R2</td><td bgcolor="#333333"><font color="#000000">R3</font></td></tr></table>>];',
    '  a -> b [label="go"]; b -> c; c -> reg [color="#c62828", label="err"]; reg -> a; d [fillcolor="#777777", fontcolor="#000000"]; c -> d; }', '\x60\x60\x60'];
}
function mermaid(i) {
  return ['\x60\x60\x60mermaid', 'graph LR', '  A' + i + '[Start ' + i + '] --> B{Check}', '  B -->|yes| C[Run]', '  B -->|no| D[Stop]',
    '  subgraph S [Stage ' + i + ']', '    C --> E[(Store)]', '  end', '  classDef hot fill:#ffcdd2,stroke:#c62828,color:#000', '  class D hot', '\x60\x60\x60'];
}
// Sections of prose and one table each; the diagrams, kinds interleaved, spread
// evenly over the sections so most of them start far below the first screen.
function bigDoc(c) {
  const kinds = [[], [], []];
  for (let i = 0; i < c.wave; i++) kinds[0].push(wave(i));
  for (let i = 0; i < c.dot; i++) kinds[1].push(dot(i));
  for (let i = 0; i < c.mermaid; i++) kinds[2].push(mermaid(i));
  const order = [];
  while (kinds.some((k) => k.length)) kinds.forEach((k) => { if (k.length) order.push(k.shift()); });
  const md = ['# Large Theme Fixture', ''];
  const per = Math.ceil(c.rows / c.sections);
  for (let s = 0; s < c.sections; s++) {
    md.push('## ' + (s + 1) + '. Section ' + (s + 1), '');
    for (let p = 0; p < c.paras; p++) md.push(para(s, p), '');
    const from = Math.floor(s * order.length / c.sections), to = Math.floor((s + 1) * order.length / c.sections);
    for (let d = from; d < to; d++) md.push(...order[d], '');
    md.push('| Signal | Dir | Width | Description |', '|---|---|---|---|');
    for (let r = 0; r < per; r++) md.push('| `sig_' + s + '_' + r + '` | Out | ' + (r % 32 + 1) + ' | Reported after every handshake attempt, including retries |');
    md.push('');
  }
  return md.join('\n');
}
// BIG is shaped like the reported document (its diagram mix, ~900 table rows,
// ~14k elements). N and N3 hold the same prose and tables and differ ONLY in
// the number of diagrams, three times as many in N3.
const SHAPES = {
  big: { wave: 9, dot: 5, mermaid: 1, rows: 900, sections: 30, paras: 40 },
  n: { wave: 3, dot: 2, mermaid: 1, rows: 300, sections: 10, paras: 10 },
  n3: { wave: 9, dot: 6, mermaid: 3, rows: 300, sections: 10, paras: 10 },
};
const diagramsOf = (s) => s.wave + s.dot + s.mermaid;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-theme-perf-'));
function renderFile(name, md) {
  const mdFile = path.join(tmpDir, name + '.md');
  const htmlFile = path.join(tmpDir, name + '.html');
  fs.writeFileSync(mdFile, md, 'utf8');
  const r = spawnSync(process.execPath, [BIN, mdFile, '--out', htmlFile], { cwd: REPO, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, name + ' renders: ' + r.stderr);
  return 'file://' + htmlFile;
}
const URLS = {};
for (const k of Object.keys(SHAPES)) URLS[k] = renderFile(k, bigDoc(SHAPES[k]));
URLS.readme = renderFile('readme', fs.readFileSync(path.join(REPO, 'README.md'), 'utf8'));

// ── Helpers ──────────────────────────────────────────────────────────────────
// Click → next frame: a capture listener (before the runtime's own) stamps the
// click; rAF runs before that frame's style / layout / paint, and a timer it
// queues runs after them — before the runtime's own after-frame work, which is
// queued the same way but later (WebKit runs a message port AFTER such timers, so
// a MessageChannel would count the deferred work as part of the frame there).
function stampFrames() {
  document.addEventListener('click', (e) => {
    if (!e.target.closest || !e.target.closest('#md2doc-theme-toggle')) return;
    const t0 = performance.now();
    requestAnimationFrame(() => {
      setTimeout(() => {
        window.__frameMs = performance.now() - t0;
        // eslint-disable-next-line no-debugger
        if (window.__pauseAtFrame) { debugger; }
      }, 0);
    });
  }, true);
}
// A page settles once WaveDrom's last scheduled redraw (+1000 ms) and mermaid's
// light draw are over; then every diagram kind of the fixture is on the page.
async function open(context, url, opts) {
  const page = await context.newPage();
  await page.addInitScript(stampFrames);
  if (opts && opts.noDefer) await page.addInitScript(() => { delete window.IntersectionObserver; });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => !!document.querySelector('.content .mermaid svg') || !document.querySelector('.content .mermaid'));
  await wait(1500);
  // Read from the middle of the document, a diagram on screen: the toggle then
  // has diagrams to recolour at once AND diagrams above and below to defer.
  await page.evaluate((sel) => {
    const all = document.querySelectorAll(sel);
    if (all.length) all[Math.floor(all.length / 2)].scrollIntoView({ block: 'center' });
  }, RECOLOUR);
  await wait(300);
  return page;
}
async function clickFrame(page) {
  await page.evaluate(() => { window.__frameMs = null; });
  await page.click('#md2doc-theme-toggle');
  await page.waitForFunction(() => window.__frameMs !== null);
  return page.evaluate(() => window.__frameMs);
}
// Until no diagram waits and no mermaid render is still drawing.
async function settle(page) {
  await page.waitForFunction(() => (window.md2docTheme.__deferredCount ? window.md2docTheme.__deferredCount() : 0) === 0, null, { timeout: 15000 });
  await wait(1500);
}
// Every svg element's style attribute, per diagram, plus the svg's own flag.
async function styles(page) {
  return page.evaluate((sel) => [].slice.call(document.querySelectorAll(sel)).map((svg) => ({
    flagged: svg.hasAttribute('data-md2doc-recoloured'),
    styles: [].slice.call(svg.querySelectorAll('*')).map((e) => e.getAttribute('style')),
  })), RECOLOUR);
}
function sameStyles(got, want, msg) {
  assert.strictEqual(got.length, want.length, msg + ': diagram count');
  for (let i = 0; i < want.length; i++) {
    assert.strictEqual(got[i].flagged, want[i].flagged, msg + ': diagram ' + i + ' recoloured flag');
    assert.strictEqual(got[i].styles.length, want[i].styles.length, msg + ': diagram ' + i + ' element count');
    for (let k = 0; k < want[i].styles.length; k++) {
      if (got[i].styles[k] !== want[i].styles[k]) {
        assert.fail(msg + ': diagram ' + i + ' element ' + k + ' style ' + JSON.stringify(got[i].styles[k]) + ' !== ' + JSON.stringify(want[i].styles[k]));
      }
    }
  }
}
// Scrolls the whole page a viewport at a time from where it is; at each stop,
// in the next animation frame (after the scroll steps, before paint), lists the
// diagrams on screen that are not recoloured. Returns every miss.
async function scrollThrough(page, dir) {
  return page.evaluate(async ({ sel, dir }) => {
    const misses = [];
    const h = window.innerHeight;
    const end = document.documentElement.scrollHeight - h;
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    const look = (y) => {
      [].slice.call(document.querySelectorAll(sel)).forEach((svg, i) => {
        const r = svg.getBoundingClientRect();
        if (r.bottom > 0 && r.top < h && (r.width || r.height) && !svg.hasAttribute('data-md2doc-recoloured')) misses.push({ y, i });
      });
    };
    for (let y = window.scrollY; dir > 0 ? y <= end + h : y >= -h; y += dir * h) {
      window.scrollTo(0, Math.max(0, Math.min(end, y)));
      await frame();
      look(window.scrollY);
    }
    return misses;
  }, { sel: RECOLOUR, dir });
}

// ── Checks ───────────────────────────────────────────────────────────────────
const checks = [];
function check(name, fn, opts) { checks.push({ name, fn, opts: opts || {} }); }

// CDP counters from the click to the end of the next frame. The page pauses in a
// debugger statement right after that frame (stampFrames), so the deferred work
// that follows cannot leak into the reading.
async function frameCounters(context, page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  const metrics = async () => {
    const r = await cdp.send('Performance.getMetrics');
    const o = {}; r.metrics.forEach((m) => { o[m.name] = m.value; }); return o;
  };
  const before = await metrics();
  let after = null;
  const paused = new Promise((res) => cdp.once('Debugger.paused', async () => {
    after = await metrics();
    await cdp.send('Debugger.resume');
    res();
  }));
  await cdp.send('Debugger.enable');
  await page.evaluate(() => { window.__frameMs = null; window.__pauseAtFrame = true; });
  await page.click('#md2doc-theme-toggle');
  await paused;
  await page.evaluate(() => { window.__pauseAtFrame = false; });
  await cdp.send('Debugger.disable');
  return { layout: after.LayoutCount - before.LayoutCount, recalc: after.RecalcStyleCount - before.RecalcStyleCount };
}
// The first dark toggle does the most (nothing measured, mermaid not drawn dark
// yet); the second one swaps a cached mermaid render. The worse of the two counts.
async function toggleCounters(browser, url) {
  const context = await browser.newContext({ viewport: DESKTOP });
  try {
    const page = await open(context, url);
    const first = await frameCounters(context, page);
    await settle(page);
    await page.click('#md2doc-theme-toggle'); await settle(page);
    const second = await frameCounters(context, page);
    return { layout: Math.max(first.layout, second.layout), recalc: Math.max(first.recalc, second.recalc), first, second };
  } finally { await context.close(); }
}

check('structure: layouts and style recalcs from click to frame do not grow with the number of diagrams', async (browser) => {
  const n = await toggleCounters(browser, URLS.n);
  const n3 = await toggleCounters(browser, URLS.n3);
  const big = await toggleCounters(browser, URLS.big);
  console.log('     N (' + diagramsOf(SHAPES.n) + ' diagrams) ' + JSON.stringify(n) + '\n     3N (' + diagramsOf(SHAPES.n3) + ' diagrams) ' + JSON.stringify(n3) + '\n     big ' + JSON.stringify(big));
  // Bound: any per-diagram cost adds at least ONE recalc (or layout) for each
  // extra diagram, i.e. a delta of at least `extra`. MEASURED before the fix
  // (main, first dark toggle, this fixture): layouts 30 → 88 and recalcs 746 →
  // 1022 from N to 3N. After it the deltas were 0 and 2-3 (which diagrams land in
  // the first screen differs). Half the per-diagram floor separates the two by a
  // wide margin either way.
  const extra = diagramsOf(SHAPES.n3) - diagramsOf(SHAPES.n);
  assert.ok(n3.layout - n.layout < extra / 2, 'layouts grow with diagrams: N ' + n.layout + ', 3N ' + n3.layout + ' (' + extra + ' extra diagrams)');
  assert.ok(n3.recalc - n.recalc < extra / 2, 'style recalcs grow with diagrams: N ' + n.recalc + ', 3N ' + n3.recalc + ' (' + extra + ' extra diagrams)');
  // The target the report set: a single-digit layout count on the large document.
  assert.ok(big.layout <= 9, 'layouts on the large document: ' + big.layout);
}, { engines: ['chromium'] });

// The floor: a toggle to LIGHT does no diagram work worth the name (restores
// only, no reads), so on the large document it costs what the theme flip itself
// costs, the restyle of every element of the page; nothing in the runtime can
// go below it. MEASURED on the development container (Chromium, 1440x900):
// README toggle 13 ms; large document, light 51-57 ms, dark before the fix
// 79-166 ms, after it 53-60 ms. So the check bounds the runtime's OWN share on
// the large document, dark minus light (paired toggles, medians), by one README
// toggle on the same machine: before the fix that share was 30-115 ms.
async function pairedMedians(browser, url, rounds) {
  const context = await browser.newContext({ viewport: DESKTOP });
  try {
    const page = await open(context, url);
    const dark = [], light = [];
    for (let k = 0; k < rounds * 2; k++) {
      const ms = await clickFrame(page);
      (k % 2 === 0 ? dark : light).push(ms);
      await settle(page);
    }
    const med = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
    return { dark: med(dark), light: med(light), all: dark };
  } finally { await context.close(); }
}
check('fluency: on the large document the dark toggle costs at most one README toggle more than the light one', async (browser, engine) => {
  const readme = await pairedMedians(browser, URLS.readme, 5);
  const big = await pairedMedians(browser, URLS.big, 7);
  const share = big.dark - big.light;
  console.log('     [' + engine + '] README dark median ' + readme.dark.toFixed(1) + ' ms; large: dark median ' + big.dark.toFixed(1) +
    ' ms (' + big.all.map((x) => x.toFixed(0)).join(', ') + '), light median ' + big.light.toFixed(1) + ' ms; runtime share ' + share.toFixed(1) + ' ms');
  assert.ok(share <= readme.dark, 'dark costs ' + share.toFixed(1) + ' ms more than light on the large document (limit: one README toggle, ' + readme.dark.toFixed(1) + ' ms)');
}, { engines: ['chromium'] });

// The reference: the same page with nothing deferred (no IntersectionObserver),
// i.e. every diagram recoloured at once by the toggle.
async function reference(browser) {
  const context = await browser.newContext({ viewport: DESKTOP });
  try {
    const page = await open(context, URLS.big, { noDefer: true });
    await page.click('#md2doc-theme-toggle');
    assert.strictEqual(await page.evaluate(() => (window.md2docTheme.__deferredCount ? window.md2docTheme.__deferredCount() : 0)), 0, 'guard: the reference defers nothing');
    await settle(page);
    return await styles(page);
  } finally { await context.close(); }
}
const refs = {};
async function refFor(browser, engine) { if (!refs[engine]) refs[engine] = await reference(browser); return refs[engine]; }

check('correctness: a jump to the last diagram and a scroll back never show a waiting diagram; the end state equals the all-at-once recolour', async (browser, engine) => {
  const want = await refFor(browser, engine);
  const context = await browser.newContext({ viewport: DESKTOP });
  try {
    const page = await open(context, URLS.big);
    const light = await styles(page);
    // The click, the jump and the look happen in one task and its next frame, so
    // the idle pass cannot have run yet: the scroll path alone must cover the jump.
    const jump = await page.evaluate(async (sel) => {
      document.getElementById('md2doc-theme-toggle').click();
      const waiting = (window.md2docTheme.__deferredCount ? window.md2docTheme.__deferredCount() : 0);
      // To the last diagram, as a TOC link or a search hit would jump there.
      const all = document.querySelectorAll(sel);
      all[all.length - 1].scrollIntoView({ block: 'center' });
      await new Promise((r) => requestAnimationFrame(r));
      const h = window.innerHeight;
      const stale = [].slice.call(document.querySelectorAll(sel)).filter((svg) => {
        const r = svg.getBoundingClientRect();
        return r.bottom > 0 && r.top < h && !svg.hasAttribute('data-md2doc-recoloured');
      }).length;
      const shown = [].slice.call(document.querySelectorAll(sel)).filter((svg) => { const r = svg.getBoundingClientRect(); return r.bottom > 0 && r.top < h; }).length;
      return { waiting, stale, shown };
    }, RECOLOUR);
    assert.ok(jump.waiting > 0, 'guard: the toggle deferred some diagrams (' + jump.waiting + ')');
    assert.ok(jump.shown > 0, 'guard: the jump lands on a diagram');
    assert.strictEqual(jump.stale, 0, 'a diagram on screen after the jump is still light');
    const misses = await scrollThrough(page, -1);
    assert.deepStrictEqual(misses, [], 'diagrams on screen while scrolling back up are all recoloured');
    await settle(page);
    sameStyles(await styles(page), want, 'dark after the scroll');
    // And back: every style byte as it was before the first toggle.
    await page.click('#md2doc-theme-toggle');
    await settle(page);
    sameStyles(await styles(page), light, 'light again');
  } finally { await context.close(); }
});

check('correctness: three quick clicks end dark and equal the all-at-once recolour; three more end light byte for byte', async (browser, engine) => {
  const want = await refFor(browser, engine);
  const context = await browser.newContext({ viewport: DESKTOP });
  try {
    const page = await open(context, URLS.big);
    const light = await styles(page);
    await page.click('#md2doc-theme-toggle'); await page.click('#md2doc-theme-toggle'); await page.click('#md2doc-theme-toggle');
    assert.strictEqual(await page.evaluate(() => document.documentElement.getAttribute('data-md2doc-theme')), 'dark');
    assert.deepStrictEqual(await scrollThrough(page, 1), [], 'every diagram on screen is recoloured');
    await settle(page);
    sameStyles(await styles(page), want, 'three clicks');
    await page.click('#md2doc-theme-toggle'); await page.click('#md2doc-theme-toggle'); await page.click('#md2doc-theme-toggle');
    assert.strictEqual(await page.evaluate(() => document.documentElement.getAttribute('data-md2doc-theme')), null);
    await settle(page);
    sameStyles(await styles(page), light, 'three more clicks (light)');
  } finally { await context.close(); }
});

check('print and screenshot mode: nothing is left waiting', async (browser, engine) => {
  const want = await refFor(browser, engine);
  const context = await browser.newContext({ viewport: DESKTOP });
  try {
    const page = await open(context, URLS.big);
    const light = await styles(page);
    // Print while diagrams still wait: every one is light, byte for byte, at once.
    const printed = await page.evaluate((sel) => {
      document.getElementById('md2doc-theme-toggle').click();
      const waiting = (window.md2docTheme.__deferredCount ? window.md2docTheme.__deferredCount() : 0);
      window.dispatchEvent(new Event('beforeprint'));
      const snap = [].slice.call(document.querySelectorAll(sel)).map((svg) => ({
        flagged: svg.hasAttribute('data-md2doc-recoloured'),
        styles: [].slice.call(svg.querySelectorAll('*')).map((e) => e.getAttribute('style')),
      }));
      return { waiting, snap, after: (window.md2docTheme.__deferredCount ? window.md2docTheme.__deferredCount() : 0) };
    }, RECOLOUR);
    assert.ok(printed.waiting > 0, 'guard: the toggle deferred some diagrams');
    assert.strictEqual(printed.after, 0, 'printing leaves nothing waiting');
    sameStyles(printed.snap, light, 'while printing');
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await settle(page);
    sameStyles(await styles(page), want, 'after printing');
    // Screenshot mode, entered while diagrams wait: all of them recoloured at once.
    await page.click('#md2doc-theme-toggle'); await settle(page);
    const shot = await page.evaluate((sel) => {
      document.getElementById('md2doc-theme-toggle').click();
      const waiting = (window.md2docTheme.__deferredCount ? window.md2docTheme.__deferredCount() : 0);
      document.getElementById('capture-mode-toggle').click();
      return { waiting, after: (window.md2docTheme.__deferredCount ? window.md2docTheme.__deferredCount() : 0), capture: document.body.hasAttribute('data-capture-mode') };
    }, RECOLOUR);
    // The attribute observer runs as a microtask after that task: read it again.
    const left = await page.evaluate((sel) => [].slice.call(document.querySelectorAll(sel)).filter((s) => !s.hasAttribute('data-md2doc-recoloured')).length, RECOLOUR);
    assert.ok(shot.waiting > 0 && shot.capture, 'guard: screenshot mode entered while diagrams waited');
    assert.strictEqual(left, 0, 'screenshot mode leaves no diagram light');
    assert.strictEqual(await page.evaluate(() => (window.md2docTheme.__deferredCount ? window.md2docTheme.__deferredCount() : 0)), 0);
  } finally { await context.close(); }
});

(async () => {
  const engines = (process.env.MD2DOC_ENGINES || 'chromium,webkit').split(',').map((s) => s.trim()).filter(Boolean);
  const only = process.argv[2];
  let failed = 0;
  let ran = 0;
  for (const engine of engines) {
    const browser = await playwright[engine].launch();
    try {
      for (const c of checks) {
        if (only && !c.name.includes(only)) continue;
        if (c.opts.engines && !c.opts.engines.includes(engine)) continue;
        ran++;
        try {
          await c.fn(browser, engine);
          console.log('ok   [' + engine + '] ' + c.name);
        } catch (e) {
          failed++;
          console.log('FAIL [' + engine + '] ' + c.name + '\n     ' + (e && e.message));
        }
      }
    } finally {
      await browser.close();
    }
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (!ran) { console.error('no check matched ' + JSON.stringify(only)); process.exit(1); }
  if (failed) { console.error(failed + ' of ' + ran + ' theme-toggle check(s) failed'); process.exit(1); }
  console.log('theme-toggle-perf: ' + ran + ' checks passed');
})();
