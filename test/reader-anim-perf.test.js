#!/usr/bin/env node
'use strict';

// Sidebar collapse / expand animation on a LARGE document (desktop, 1440x900).
//
// The desktop toggle (#toc-collapse-toggle, toggleTocCollapsed) animates the
// sidebar's width for 0.24s. If the reading column follows that width frame by
// frame, every frame re-lays out the whole document, and the two ResizeObservers
// on .content (the scroll-anchor hold and applyDiagramScale's) each run a pass
// per frame on top. A README-sized page hides that; a real design spec (18k
// elements, ~900 table rows, a dozen diagrams) drops to 100ms+ frames.
//
// What is asserted, in order of how much it depends on the machine:
//   1. Structure (both engines, machine-independent): during one toggle the
//      column's width changes at most ONCE (it jumps to its final width), and
//      applyDiagramScale runs at most once.
//   2. Cost (Chromium, CDP Performance metrics): the layout time of one animated
//      toggle is bounded by numbers measured on the same machine in the same
//      run — one un-animated toggle of the same page (a single full relayout)
//      and one animated toggle of a README-sized page (the sidebar's own
//      per-frame cost) — never by a hard-coded millisecond figure.
//   3. Smoothness (Chromium), in two parts: (a) the latency from the click to
//      the first frame where the sidebar, the toggle or the column visibly
//      moves (box geometry, not computed styles), and (b)
//      from there to the last moving frame, the longest frame gap and the
//      frame count (see largeLatencyBound / motionGapBound). WebKit headless paces
//      requestAnimationFrame erratically even on the small page (measured gaps
//      of 87-240ms on README.md), so WebKit only prints the latency.
//   4. End state (both engines): collapsed = the 32px rail, expanded = the
//      original width, and the heading at the top of the screen stays there.
//
// The large fixture is generated here (nothing big is committed). The README
// rows are the control group: they run first in each engine, must pass on any
// tree, and provide the baselines the large-page bounds are derived from.
//
// Run:   npm run test:browser          (after: npx playwright install chromium webkit)
// One engine:  MD2DOC_ENGINES=chromium node test/reader-anim-perf.test.js
// A subset:    node test/reader-anim-perf.test.js "large:"

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');
const playwright = require('playwright');

const REPO = path.resolve(__dirname, '..');
const LIB = path.join(REPO, 'lib', 'md2doc.js');
const DESKTOP = { width: 1440, height: 900 };
const RAIL_W = 32;
const LIGHTBOX_TARGETS = 'img, .mermaid, .graphviz, .drawio, [id^="WaveDrom_Display_"], .wavedrom-diagram';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Fixtures ────────────────────────────────────────────────────────────────
// Large: shaped like the design spec this was measured on (650KB, 18k
// elements, ~214 headings over four levels, ~900 table rows, 9 WaveDrom, 5 dot,
// 1 mermaid, 5 verilog listings, 6 PNGs), at roughly the same element count.
const F = '\x60\x60\x60';
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
function prose(tag, n) {
  return Array.from({ length: n }, (_, i) =>
    'The ' + tag + ' block ' + i + ' forwards each beat on `axis_tdata` and keeps the **sideband** aligned with the ' +
    '*preemptable* stream while `rg_verify_status` reports the handshake verdict to the host. ' +
    'Retries are bounded by the verify timer on `clk_tx` (see [the timer table](#timers)), and a late response is dropped without touching the express path.').join('\n\n');
}
function largeMd() {
  const md = ['# Synthetic Large Design Spec', '', '**Document Type:** Design spec', '**Version:** 1.0', ''];
  const n = { table: 0, wave: 0, dot: 0, code: 0, img: 0 };
  for (let s = 1; s <= 30; s++) {
    md.push('## ' + s + '. Chapter ' + s, '', prose(s, 4), '');
    for (let k = 1; k <= 4; k++) {
      md.push('### ' + s + '.' + k + ' Section ' + s + '.' + k, '', prose(s + '.' + k, 2), '');
      if (k % 2 === 0) {
        md.push('#### ' + s + '.' + k + '.1 Detail', '', prose(s + '.' + k + '.1', 1), '',
          '- item one with `code`', '- item two', '  - nested item', '- item three', '');
      }
      if (k === 1 && n.table < 18) {
        n.table++;
        md.push('| Signal | Dir | Width | Clock | Reset | Description |', '|---|---|---|---|---|---|');
        for (let r = 0; r < 50; r++) {
          md.push('| `rg_sig_' + n.table + '_' + r + '[7:0]` | Out | 8 | `clk_tx` | `rst_n` | Status bit ' + r + ' reported to the host after every handshake attempt |');
        }
        md.push('');
      }
      if (k === 2 && n.wave < 9) {
        n.wave++;
        md.push(F + 'wavedrom', '{ "signal": [ { "name": "clk", "wave": "p.........." }, { "name": "valid", "wave": "01..0.1..0." }, ' +
          '{ "name": "data", "wave": "x3.4x5.6.x.", "data": ["A", "B", "C", "D"] }, { "name": "ready", "wave": "1.0.1......" } ] }', F, '');
      }
      if (k === 3 && n.dot < 5 && s % 2 === 0) {
        n.dot++;
        md.push(F + 'dot', 'digraph { rankdir=LR; idle -> verify [label="start"]; verify -> active [label="ok"]; ' +
          'verify -> idle [label="fail"]; active -> idle [label="stop"]; }', F, '');
      }
      if (k === 4 && n.code < 5 && s % 3 === 0) {
        n.code++;
        md.push(F + 'verilog');
        for (let l = 0; l < 30; l++) md.push('always @(posedge clk) if (!rst_n) r' + l + ' <= 8\'d0; else r' + l + ' <= {r' + l + '[6:0], d_in[' + (l % 8) + ']};');
        md.push(F, '');
      }
      if (k === 3 && n.img < 6 && s % 4 === 1) { n.img++; md.push('![figure ' + n.img + '](fig' + n.img + '.png)', ''); }
    }
    if (s === 12) md.push(F + 'mermaid', 'graph LR', '  A[Idle] --> B[Verify]', '  B --> C[Active]', '  C --> A', F, '');
  }
  return md.join('\n');
}
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-anim-'));
for (let i = 1; i <= 6; i++) fs.writeFileSync(path.join(tmpDir, 'fig' + i + '.png'), Buffer.from(PNG_1PX, 'base64'));
function render(name, mdText) {
  const mdFile = path.join(tmpDir, name + '.md');
  const htmlFile = path.join(tmpDir, name + '.html');
  fs.writeFileSync(mdFile, mdText, 'utf8');
  const r = spawnSync(process.execPath, [LIB, mdFile, htmlFile], { cwd: REPO, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, name + ' renders: ' + r.stderr);
  return 'file://' + htmlFile;
}
const LARGE_URL = render('large', largeMd());
// Small: the repository's own README, the page the problem does not show on.
const SMALL_URL = render('small', fs.readFileSync(path.join(REPO, 'README.md'), 'utf8'));

// ── Page helpers ────────────────────────────────────────────────────────────
// Every diagram engine finished: the mermaid svg is in, and the WaveDrom
// engine's last scheduled pass (load + 1000ms) is over, so no class mutation
// from a late render lands inside a measurement.
async function settle(page) {
  await page.waitForFunction(() => document.readyState === 'complete' &&
    [...document.querySelectorAll('.mermaid')].every((m) => m.querySelector('svg')), null, { timeout: 30000 });
  await wait(1500);
}
async function census(page) {
  return page.evaluate((sel) => ({
    elements: document.getElementsByTagName('*').length,
    headings: document.querySelectorAll('main.content :is(h1, h2, h3, h4)').length,
    rows: document.querySelectorAll('main.content tr').length,
    diagrams: document.querySelectorAll('.graphviz svg, .mermaid svg, [id^="WaveDrom_Display_"] svg').length,
    lightboxTargets: document.querySelectorAll(sel).length,
  }), LIGHTBOX_TARGETS);
}
// Puts a heading about a third of the way down the document at y=100, the
// position the reader is in when they reach for the toggle.
async function parkOnHeading(page) {
  const id = await page.evaluate(() => {
    const hs = [...document.querySelectorAll('main.content :is(h2, h3)[id]')];
    const h = hs[Math.floor(hs.length / 3)];
    window.scrollBy(0, h.getBoundingClientRect().top - 100);
    return h.id;
  });
  await wait(400);
  return id;
}
const headingTop = (page, id) => page.evaluate((i) => document.getElementById(i).getBoundingClientRect().top, id);
const sidebarW = (page) => page.$eval('.reader-sidebar', (s) => s.getBoundingClientRect().width);
const collapsed = (page) => page.evaluate(() => document.body.hasAttribute('data-toc-collapsed'));

async function metrics(cdp) {
  if (!cdp) return null;
  const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
  return { layouts: m.LayoutCount, layoutMs: m.LayoutDuration * 1000, styles: m.RecalcStyleCount };
}

// One real click on the toggle, recorded from the click to the end of the
// animation (data-toc-anim gone) plus 300ms for anything that trails it:
//   frames   — every requestAnimationFrame gap, with its time after the click
//   widths   — .content widths as its own ResizeObserver reports them (no
//              forced layout: reading getBoundingClientRect every frame would
//              itself add a layout per frame to the thing being measured)
//   diagramPasses — MutationObserver callbacks carrying a class mutation on a
//              lightbox target. applyDiagramScale toggles .diagram-scroll on
//              every target with an svg each time it runs, synchronously in
//              one frame, so one pass = one callback.
//   layouts / layoutMs — CDP LayoutCount / LayoutDuration delta (Chromium).
//   motion   — (opts.motion) a per-frame signature of the geometry the
//              reader SEES move, never computed width / transform / clip-path
//              (a fix may switch to the final width at once and hide that
//              behind a clip and a compensating transform for a frame; those
//              values change while the picture does not):
//                - the sidebar's visible right edge: its box's right minus the
//                  right inset of its clip-path (0 without one; anything but a
//                  px inset throws, printing the value, rather than guessing);
//                - the toggle's left edge;
//                - the left edge of the column's first child on screen (picked
//                  at the click, transforms included).
//              The frame where it first differs from its value at the click is
//              the first motion frame; the last frame where it differs from the
//              frame before is the last. The layout-budget check measures
//              without it (reading boxes each frame forces a layout).
const MOTION_SIG = (probe) => {
  const sb = document.querySelector('.reader-sidebar');
  const clip = getComputedStyle(sb).clipPath;
  let insetR = 0;
  if (clip && clip !== 'none') {
    const m = /^inset\(([^)]*)\)/.exec(clip);
    const parts = m ? m[1].split(/\s+round\s+/)[0].trim().split(/\s+/) : null;
    const r = parts ? parts[parts.length === 1 ? 0 : 1] : null;
    if (!r || !/^-?[\d.]+px$/.test(r) && r !== '0') throw new Error('sidebar clip-path is not a px inset: ' + JSON.stringify(clip));
    insetR = parseFloat(r);
  }
  const edge = sb.getBoundingClientRect().right - insetR;
  const tg = document.getElementById('toc-collapse-toggle').getBoundingClientRect().left;
  const col = probe ? probe.getBoundingClientRect().left : NaN;
  return [edge.toFixed(2), tg.toFixed(2), col.toFixed(2)].join('|');
};
// The column's first child whose box is on screen.
const FIRST_ON_SCREEN = () => {
  for (const k of document.querySelector('main.content').children) {
    const r = k.getBoundingClientRect();
    if (k.getClientRects().length && r.bottom > 0 && r.top < window.innerHeight) return k;
  }
  return null;
};
async function measureToggle(page, cdp, opts) {
  const motion = !!(opts && opts.motion);
  await page.evaluate(([sel, motion, sigSrc, firstSrc]) => {
    const sigFn = motion ? new Function('return (' + sigSrc + ')')() : null;
    const firstOnScreen = motion ? new Function('return (' + firstSrc + ')')() : null;
    let probe = null;
    // A throw inside the frame loop would end it silently: keep the first
    // error and report it from the Node side.
    const sig = motion ? () => { try { return sigFn(probe); } catch (e) { if (!rec.sigError) rec.sigError = e.message; return 'error'; } } : null;
    const content = document.querySelector('main.content');
    const rec = { frames: [], widths: [], diagramPasses: 0, clickT: null, endT: null };
    window.__anim = rec;
    // Capture phase on the toggle itself: runs before the product's own
    // listener, so the signature read here is the at-rest state.
    document.getElementById('toc-collapse-toggle').addEventListener('click', () => {
      rec.clickT = performance.now();
      if (sig) { probe = firstOnScreen(); rec.sig0 = sig(); }
    }, { capture: true, once: true });
    rec.ro = new ResizeObserver((es) => { for (const e of es) rec.widths.push(e.contentRect.width); });
    rec.ro.observe(content);
    rec.mo = new MutationObserver((rs) => { if (rs.some((r) => r.target.matches && r.target.matches(sel))) rec.diagramPasses++; });
    rec.mo.observe(content, { attributes: true, attributeFilter: ['class'], subtree: true });
    let last = null;
    rec.on = true;
    const tick = (t) => {
      if (!rec.on) return;
      if (rec.clickT !== null) {
        if (last !== null && t > rec.clickT) {
          rec.frames.push(sig ? { at: t - rec.clickT, dt: t - Math.max(last, rec.clickT), sig: sig() } : { at: t - rec.clickT, dt: t - Math.max(last, rec.clickT) });
        }
        const anim = document.querySelector('.reader-sidebar').getAttribute('data-toc-anim');
        if (anim === null && rec.endT === null && t - rec.clickT > 32) rec.endT = t - rec.clickT;
      }
      last = t;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, [LIGHTBOX_TARGETS, motion, MOTION_SIG.toString(), FIRST_ON_SCREEN.toString()]);
  await wait(100);
  const m0 = await metrics(cdp);
  await page.click('#toc-collapse-toggle');
  const t0 = Date.now();
  while (Date.now() - t0 < 3000) {
    await wait(50);
    if (await page.evaluate(() => window.__anim.endT !== null)) break;
  }
  await wait(300);
  const m1 = await metrics(cdp);
  const rec = await page.evaluate(() => {
    const r = window.__anim;
    r.on = false; r.ro.disconnect(); r.mo.disconnect();
    return { frames: r.frames, widths: r.widths, diagramPasses: r.diagramPasses, endT: r.endT, sig0: r.sig0, sigError: r.sigError };
  });
  // widths[0] is the observer's own first callback (the starting width).
  let changes = 0;
  for (let i = 1; i < rec.widths.length; i++) if (Math.abs(rec.widths[i] - rec.widths[i - 1]) > 0.01) changes++;
  rec.widthChanges = changes;
  rec.startW = rec.widths[0];
  rec.endW = rec.widths[rec.widths.length - 1];
  // The animation window: frames up to the end of the animation.
  rec.animFrames = rec.frames.filter((f) => rec.endT === null || f.at <= rec.endT + 0.5);
  rec.maxGap = Math.max(0, ...rec.animFrames.map((f) => f.dt));
  if (motion) {
    if (rec.sigError) throw new Error('motion signature: ' + rec.sigError);
    const fr = rec.frames;
    const first = fr.findIndex((f) => f.sig !== rec.sig0);
    let lastI = -1;
    for (let i = Math.max(first, 1); i < fr.length; i++) if (fr[i].sig !== fr[i - 1].sig) lastI = i;
    if (first >= 0 && lastI < first) lastI = first;
    // (a) click -> the first frame that shows motion.
    rec.latency = first >= 0 ? fr[first].at : null;
    // (b) the frames after the first motion frame up to the last one that
    // still moved: each gap ends on a frame the reader sees move.
    rec.motionFrames = first >= 0 ? fr.slice(first + 1, lastI + 1) : [];
    rec.motionCount = first >= 0 ? lastI - first + 1 : 0;
    rec.motionSpan = first >= 0 ? fr[lastI].at - fr[first].at : 0;
    rec.motionMaxGap = Math.max(0, ...rec.motionFrames.map((f) => f.dt));
    for (const f of fr) delete f.sig;
  }
  if (m0 && m1) { rec.layouts = m1.layouts - m0.layouts; rec.layoutMs = m1.layoutMs - m0.layoutMs; }
  return rec;
}
// The un-animated switch, the reduced-motion path of toggleTocCollapsed: the
// column changes width once, which is the cost a correct animated toggle has
// to pay too.
// paintedMs: click -> the switched page painted, by double rAF. The first
// rAF callback runs before the frame that lays out and paints the switch, the
// nested one runs at the start of the frame after it, so its timestamp is
// when that paint was done (prepaint and paint included, which LayoutDuration
// leaves out).
async function measureCalmToggle(page, cdp) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    window.__calm = { painted: null };
    document.getElementById('toc-collapse-toggle').addEventListener('click', () => {
      const t0 = performance.now();
      requestAnimationFrame(() => requestAnimationFrame((t) => { window.__calm.painted = t - t0; }));
    }, { capture: true, once: true });
  });
  const m0 = await metrics(cdp);
  await page.click('#toc-collapse-toggle');
  await wait(500);
  const m1 = await metrics(cdp);
  const paintedMs = await page.evaluate(() => window.__calm.painted);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const r = { paintedMs };
  if (m0 && m1) { r.layouts = m1.layouts - m0.layouts; r.layoutMs = m1.layoutMs - m0.layoutMs; }
  return r;
}
const summary = (r) => ({
  endT: r.endT && Math.round(r.endT), frames: r.animFrames.length, maxGap: +r.maxGap.toFixed(1),
  gaps: r.animFrames.map((f) => Math.round(f.dt)), widthChanges: r.widthChanges,
  widths: r.widths.map((w) => Math.round(w * 10) / 10), diagramPasses: r.diagramPasses,
  layouts: r.layouts, layoutMs: r.layoutMs === undefined ? undefined : +r.layoutMs.toFixed(1),
  latency: r.latency === undefined || r.latency === null ? r.latency : +r.latency.toFixed(1),
  motionFrames: r.motionCount, motionSpan: r.motionSpan === undefined ? undefined : +r.motionSpan.toFixed(1), motionMaxGap: r.motionMaxGap === undefined ? undefined : +r.motionMaxGap.toFixed(1),
});
function report(engine, label, r) { console.log('     [' + engine + '] ' + label + ' ' + JSON.stringify(summary(r))); }
function median(a) { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; }

// Collapse then expand, with the reading position checked after each.
async function roundTrip(page, cdp, engine, label) {
  const id = await parkOnHeading(page);
  const top0 = await headingTop(page, id);
  const openW = await sidebarW(page);
  const close = await measureToggle(page, cdp, { motion: true });
  report(engine, label + ' collapse', close);
  const shut = { collapsed: await collapsed(page), w: await sidebarW(page), top: await headingTop(page, id) };
  const open = await measureToggle(page, cdp, { motion: true });
  report(engine, label + ' expand  ', open);
  const back = { collapsed: await collapsed(page), w: await sidebarW(page), top: await headingTop(page, id) };
  return { id, top0, openW, close, shut, open, back };
}
function assertEndState(t) {
  assert.strictEqual(t.shut.collapsed, true, 'collapsed after the first click');
  assert.ok(Math.abs(t.shut.w - RAIL_W) <= 0.5, 'collapsed sidebar is the ' + RAIL_W + 'px rail, got ' + t.shut.w);
  assert.strictEqual(t.back.collapsed, false, 'expanded after the second click');
  assert.ok(Math.abs(t.back.w - t.openW) <= 0.5, 'expanded sidebar back to ' + t.openW + ', got ' + t.back.w);
  // The scroll anchor re-pins the heading after the re-wrap; 2px absorbs
  // sub-pixel rounding of the column width, a lost anchor moves it by a
  // paragraph or more.
  assert.ok(Math.abs(t.shut.top - t.top0) <= 2, 'heading #' + t.id + ' stays put when collapsed: ' + t.top0 + ' -> ' + t.shut.top);
  assert.ok(Math.abs(t.back.top - t.top0) <= 2, 'heading #' + t.id + ' stays put when expanded: ' + t.top0 + ' -> ' + t.back.top);
}

// ── Checks ──────────────────────────────────────────────────────────────────
// Each check gets a fresh page; `base` carries the README numbers of the
// current engine to the large-page checks after it (checks run in order).
const checks = [];
function check(name, url, fn, opts) { checks.push({ name, url, fn, opts: opts || {} }); }
const base = {};

check('small: README-scale round trip lands in the same end state (control group)', SMALL_URL, async (page, cdp, engine) => {
  const t = await roundTrip(page, cdp, engine, 'small');
  assertEndState(t);
  // The observer saw the column move at all (today it follows the sidebar,
  // about 15 steps; after a fix it may jump once, so >= 1 is the only claim
  // that holds on both trees). 0 would mean the measurement is blind.
  assert.ok(t.close.widthChanges >= 1 && t.open.widthChanges >= 1, 'the column width changed: ' + t.close.widthChanges + ' / ' + t.open.widthChanges);
  base[engine] = { close: t.close, open: t.open };
});

// The smoothness bounds, split in two (a fix may pay the unavoidable full
// relayout of a large page in the click's own frame and only then start the
// motion; one long frame there costs latency, one in the middle eats a chunk
// of the motion — they are asserted separately):
//   (a) click -> first motion frame. README scale: derived the same way as
//       the large page, without the 1.5x headroom: calm painted + 3 x median
//       frame, capped at 250ms. A fixed 34ms (two 60Hz frames) passed here and
//       failed on the CI runner at 44.8ms, whose calm painted alone was 29.4ms
//       (PR 96): the README page's floor is a relayout and paint too, just a
//       small one, and that cost belongs to the machine. Large page: derived,
//       not fixed. A fix that switches
//       the width at once pays, before anything can move, one full relayout
//       (with that frame's prepaint and paint), the frame the held animation
//       is released on, and the frame play() waits to start on. So the
//       latency's floor follows the relayout cost of this machine, and a fixed
//       number flakes on a slower runner. The bound is
//         1.5 x calm painted + 3 x README median frame,  capped at 250ms
//       where calm painted is click -> painted (double rAF) of the reduced-
//       motion toggle of the SAME page in the SAME direction (exactly that
//       relayout and paint), 1.5x its headroom, and the 3 frames are the
//       release, the play() start and one of slack. The 250ms cap keeps the
//       bound meaningful: past it the reader sees a stall, whatever the cause.
//       Asserted in Chromium; WebKit prints it.
//   (b) first motion frame -> last motion frame: longest gap <= MOTION_GAP_MS,
//       the two at least 200ms apart and at least 12 motion frames. A 0.24s
//       transition shows 13-14 frames that move (the frame a held animation
//       is released on paints progress 0, so it does not count), so 12 and
//       200ms leave a frame of margin while main's 6-7 frames still fail.
//       Chromium only: WebKit headless paces requestAnimationFrame
//       erratically even on README.md.
// MOTION_GAP_MS is 25ms — under two display frames at 60Hz, so a single
// dropped frame fails — or 1.5x the README page's median frame in the same
// run if that is larger: a runner whose compositor paces slower than 60Hz
// raises both together, and a page doing a relayout per frame still lands
// far above it (50-83ms gaps on main).
const LATENCY_CAP_MS = 250;
function smallLatencyBound(engine) { return Math.min(LATENCY_CAP_MS, base[engine].calm.paintedMs + 3 * base[engine].frameMs); }
function largeLatencyBound(engine, calm) { return Math.min(LATENCY_CAP_MS, 1.5 * calm.paintedMs + 3 * base[engine].frameMs); }
const MIN_MOTION_FRAMES = 12;
const MIN_MOTION_SPAN_MS = 200;
function motionGapBound(engine) { return Math.max(25, 1.5 * base[engine].frameMs); }
function smoothProblems(latencyBound, dir, r, engine) {
  const out = [];
  if (r.latency === null) { out.push(dir + ': no frame showed the sidebar or toggle moving'); return out; }
  if (r.latency > latencyBound) out.push(dir + ': click -> first motion frame ' + r.latency.toFixed(1) + 'ms > ' + latencyBound.toFixed(1) + 'ms');
  const gap = motionGapBound(engine);
  if (r.motionMaxGap > gap) out.push(dir + ': longest gap while moving ' + r.motionMaxGap.toFixed(1) + 'ms > ' + gap.toFixed(1) + 'ms ' + JSON.stringify(r.motionFrames.map((f) => Math.round(f.dt))));
  if (r.motionCount < MIN_MOTION_FRAMES) out.push(dir + ': ' + r.motionCount + ' motion frames < ' + MIN_MOTION_FRAMES);
  if (r.motionSpan < MIN_MOTION_SPAN_MS) out.push(dir + ': first -> last motion frame ' + r.motionSpan.toFixed(1) + 'ms < ' + MIN_MOTION_SPAN_MS + 'ms');
  return out;
}

check('small: README-scale animation is smooth in Chromium (control group, baseline for the large page)', SMALL_URL, async (page, cdp, engine) => {
  const t = await roundTrip(page, cdp, engine, 'small');
  base[engine] = Object.assign(base[engine] || {}, {
    frameMs: median(t.close.motionFrames.concat(t.open.motionFrames).map((f) => f.dt)),
  });
  // The layout baseline is taken without the per-frame motion sampling, whose
  // computed-width reads force a layout each frame.
  const close = await measureToggle(page, cdp);
  const open = await measureToggle(page, cdp);
  report(engine, 'small collapse (no sampling)', close);
  report(engine, 'small expand   (no sampling)', open);
  base[engine].close = close;
  base[engine].open = open;
  base[engine].calm = await measureCalmToggle(page, cdp);
  // The latency bound needs this run's calm relayout, so it is checked after it.
  const smallBound = smallLatencyBound(engine);
  const problems = smoothProblems(smallBound, 'collapse', t.close, engine).concat(smoothProblems(smallBound, 'expand', t.open, engine));
  for (const [dir, r] of [['collapse', t.close], ['expand', t.open]]) {
    console.log('     [' + engine + '] small ' + dir + ': latency ' + r.latency.toFixed(1) + 'ms (bound ' + smallBound.toFixed(1) + ' = min(' + LATENCY_CAP_MS + ', calm painted ' + base[engine].calm.paintedMs.toFixed(1) + ' + 3x frame ' + base[engine].frameMs.toFixed(1) + ')), motion ' + r.motionCount +
      ' frames (min ' + MIN_MOTION_FRAMES + ') over ' + r.motionSpan.toFixed(1) + 'ms (min ' + MIN_MOTION_SPAN_MS + '), longest gap ' + r.motionMaxGap.toFixed(1) + 'ms');
  }
  console.log('     [' + engine + '] small calm ' + JSON.stringify(base[engine].calm) + ', median frame ' + base[engine].frameMs.toFixed(1) + 'ms, motion gap bound ' + motionGapBound(engine).toFixed(1) + 'ms');
  assert.ok(!problems.length, problems.join('\n     '));
}, { engines: ['chromium'] });

check('large: fixture is the size of the real spec', LARGE_URL, async (page) => {
  const c = await census(page);
  console.log('     ' + JSON.stringify(c));
  assert.ok(c.elements >= 18000, 'elements ' + c.elements);
  assert.ok(c.headings >= 200, 'headings ' + c.headings);
  assert.ok(c.rows >= 900, 'table rows ' + c.rows);
  assert.ok(c.diagrams >= 15, 'rendered diagrams ' + c.diagrams);
}, { engines: ['chromium'] });

check('large: the column width changes at most once per toggle, applyDiagramScale runs at most once', LARGE_URL, async (page, cdp, engine) => {
  const t = await roundTrip(page, cdp, engine, 'large');
  const problems = [];
  for (const [dir, r] of [['collapse', t.close], ['expand', t.open]]) {
    // Jumping straight to the final width is ONE change; following the
    // sidebar is one per frame. The end width must differ from the start, or
    // the observer saw nothing and "at most once" would be vacuous.
    if (!(Math.abs(r.endW - r.startW) > 1)) problems.push(dir + ': column width never changed (' + r.startW + ' -> ' + r.endW + '), measurement broken');
    if (r.widthChanges > 1) problems.push(dir + ': .content width changed ' + r.widthChanges + ' times during the animation ' + JSON.stringify(summary(r).widths));
    // One pass after the single width change is the correct behaviour; one per
    // frame is the defect.
    if (r.diagramPasses > 1) problems.push(dir + ': applyDiagramScale ran ' + r.diagramPasses + ' times during the animation');
  }
  assert.ok(!problems.length, problems.join('\n     '));
});

check('large: end state and reading position match the README-scale page', LARGE_URL, async (page, cdp, engine) => {
  assertEndState(await roundTrip(page, cdp, engine, 'large'));
});

check('large: layout time of an animated toggle stays within one relayout plus the sidebar\'s own cost (Chromium)', LARGE_URL, async (page, cdp, engine) => {
  assert.ok(base[engine] && base[engine].calm, 'the README baseline ran first');
  // calm  = one un-animated toggle of THIS page in the same direction (the
  //         reduced-motion path): exactly one full relayout of the document,
  //         the unavoidable cost of the column changing width once.
  // small = one animated toggle of the README page in the same direction: the
  //         sidebar's own per-frame cost with a document too small to matter.
  // A correct toggle costs about calm + small. The bound is 1.5x calm + 2x
  // small + 5ms (headroom for frame pacing, GC and the rail's relayout at the
  // end). All of it is measured on this machine in this run, so a slower CI
  // runner scales the bound with the cost. Following the sidebar costs a full
  // relayout PER FRAME: 3.5-5x calm when this was written.
  //
  // LAYOUT_ROUNDS rounds, each a fresh calm pair and then the animated pair;
  // per direction the MEDIAN of the rounds' layout times is held against the
  // median of their bounds (each round's bound from its own calm toggle, the
  // formula unchanged), and every round is printed. A median, not a minimum:
  // one slow sample (PR #137's CI: expand 39.0ms against 38.6, where the other
  // runs measured 21-23ms) no longer decides the row, and a defect that costs a
  // relayout per frame (3.5-5x calm) still moves the median over the bound.
  await parkOnHeading(page);
  const LAYOUT_ROUNDS = 3;
  const rounds = { collapse: [], expand: [] };
  for (let round = 1; round <= LAYOUT_ROUNDS; round++) {
    const calm = { collapse: await measureCalmToggle(page, cdp), expand: await measureCalmToggle(page, cdp) };
    for (const [dir, small] of [['collapse', base[engine].close], ['expand', base[engine].open]]) {
      const r = await measureToggle(page, cdp);
      report(engine, 'large ' + dir, r);
      const bound = 1.5 * calm[dir].layoutMs + 2 * small.layoutMs + 5;
      rounds[dir].push({ layoutMs: r.layoutMs, bound });
      console.log('     [' + engine + '] large ' + dir + ' (round ' + round + '): layout ' + r.layoutMs.toFixed(1) + 'ms in ' + r.layouts +
        ' layouts, bound ' + bound.toFixed(1) + 'ms = 1.5x calm ' + calm[dir].layoutMs.toFixed(1) + ' + 2x small ' + small.layoutMs.toFixed(1) +
        ' + 5 (small: ' + small.layouts + ' layouts)');
    }
  }
  const median = (xs) => xs.slice().sort((x, y) => x - y)[Math.floor(xs.length / 2)];
  const problems = [];
  for (const dir of ['collapse', 'expand']) {
    const m = median(rounds[dir].map((x) => x.layoutMs));
    const mb = median(rounds[dir].map((x) => x.bound));
    const line = dir + ': median layout ' + m.toFixed(1) + 'ms of ' + LAYOUT_ROUNDS + ' rounds, median bound ' + mb.toFixed(1) + 'ms ' +
      JSON.stringify(rounds[dir].map((x) => [+x.layoutMs.toFixed(1), +x.bound.toFixed(1)]));
    console.log('     [' + engine + '] large ' + line);
    if (m > mb) problems.push(line);
  }
  assert.ok(!problems.length, problems.join('\n     '));
}, { engines: ['chromium'] });

check('large: motion starts promptly and never skips frames (Chromium; WebKit prints the latency)', LARGE_URL, async (page, cdp, engine) => {
  await parkOnHeading(page);
  // Same page, same scroll position, each direction once: collapse, expand.
  const calm = { collapse: await measureCalmToggle(page, cdp), expand: await measureCalmToggle(page, cdp) };
  const t = await roundTrip(page, cdp, engine, 'large');
  if (engine !== 'chromium') {
    console.log('     [' + engine + '] large latency collapse ' + t.close.latency + 'ms (calm painted ' + calm.collapse.paintedMs.toFixed(1) +
      '), expand ' + t.open.latency + 'ms (calm painted ' + calm.expand.paintedMs.toFixed(1) + ') (not asserted)');
    return;
  }
  assert.ok(base[engine] && base[engine].frameMs, 'the README baseline ran first');
  const bound = { collapse: largeLatencyBound(engine, calm.collapse), expand: largeLatencyBound(engine, calm.expand) };
  for (const dir of ['collapse', 'expand']) {
    const r = dir === 'collapse' ? t.close : t.open;
    console.log('     [' + engine + '] large ' + dir + ': latency ' + r.latency.toFixed(1) + 'ms, bound ' + bound[dir].toFixed(1) +
      'ms = min(' + LATENCY_CAP_MS + ', 1.5x calm painted ' + calm[dir].paintedMs.toFixed(1) + ' + 3x README frame ' + base[engine].frameMs.toFixed(1) +
      '); motion ' + r.motionCount + ' frames over ' + r.motionSpan.toFixed(1) + 'ms, longest gap ' + r.motionMaxGap.toFixed(1) + 'ms (bound ' + motionGapBound(engine).toFixed(1) + ')');
  }
  const problems = smoothProblems(bound.collapse, 'collapse', t.close, engine).concat(smoothProblems(bound.expand, 'expand', t.open, engine));
  assert.ok(!problems.length, problems.join('\n     '));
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
        if (only && !c.name.includes(only) && !c.name.startsWith('small:')) continue;
        if (c.opts.engines && !c.opts.engines.includes(engine)) continue;
        ran++;
        const context = await browser.newContext({ viewport: DESKTOP });
        const page = await context.newPage();
        try {
          let cdp = null;
          if (engine === 'chromium') { cdp = await context.newCDPSession(page); await cdp.send('Performance.enable'); }
          await page.goto(c.url, { waitUntil: 'load' });
          await settle(page);
          await c.fn(page, cdp, engine);
          console.log('ok   [' + engine + '] ' + c.name);
        } catch (e) {
          failed++;
          console.log('FAIL [' + engine + '] ' + c.name + '\n     ' + (e && e.message));
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
    }
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (!ran) { console.error('no check matched ' + JSON.stringify(only)); process.exit(1); }
  if (failed) { console.error(failed + ' of ' + ran + ' animation check(s) failed'); process.exit(1); }
  console.log('reader-anim-perf: ' + ran + ' checks passed');
})();
