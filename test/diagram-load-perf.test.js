#!/usr/bin/env node
'use strict';

// Opening a large spec must not stall the main thread drawing diagrams.
//
// Until v3.21 the reader drew every WaveDrom and Mermaid diagram in the
// browser after the page opened: a 650 KB spec (9 WaveDrom, 5 Graphviz,
// 1 Mermaid) carried 3.4 MB of engine and spent 500-700 ms of main thread in
// long tasks of up to 280 ms after load. Both are now drawn at render time
// (bakeWaveDromBody in Node, bakeMermaidHtml in the bake Chromium), like
// Graphviz. This test opens a document of that size, generated on the spot by
// test/tools/big-doc.js, in Chromium and WebKit at 1440x900.
//
// How a long task is attributed to drawing (written out because the browser
// does not say who ran a task):
//   - "Long task": Chromium reports them (PerformanceObserver 'longtask',
//     buffered, from the very start of the page). WebKit has no longtask API,
//     so a probe stands in: a MessageChannel ping-pong started before the page
//     parses records every gap of more than 50 ms between two of its turns,
//     i.e. a task that held the main thread that long.
//   - "Drawing": (1) every call into a diagram engine (mermaid.run / init /
//     render / contentLoaded, WaveDrom.ProcessAll / RenderWaveForm), wrapped
//     before the page's own listeners can call them, recorded as a start-end
//     interval; (2) every svg that lands in a diagram host after
//     DOMContentLoaded, recorded at its MutationObserver callback, which runs
//     at the end of the very task that inserted it.
//   - A long task is caused by drawing when it overlaps an interval of (1) or
//     contains a timestamp of (2). None may exceed 50 ms. A page that still
//     ships an engine fails a structural check as well, since an engine's
//     own script evaluation is not a call that can be wrapped.
// Every diagram must also be in the DOM, drawn, at DOMContentLoaded, and keep
// its box when scrolled to (nothing drawn late, so nothing moves the reading
// position); the theme toggle swaps the pre-drawn dark Mermaid in and out.
//
// Run: npm run test:browser (part of it), or alone; MD2DOC_ENGINES=webkit to pick one.

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');
const playwright = require('playwright');
const { writeBigDoc } = require('./tools/big-doc');

const REPO = path.resolve(__dirname, '..');
const LIB = path.join(REPO, 'lib', 'md2doc.js');
const VIEWPORT = { width: 1440, height: 900 };
const LONG_MS = 50;
const DIAGRAMS = '.content .mermaid, .content [id^="WaveDrom_Display_"], .content .graphviz';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-diagram-perf-'));
const mdPath = writeBigDoc(tmpDir);
const htmlPath = path.join(tmpDir, 'big.html');
const t0 = Date.now();
const run = spawnSync(process.execPath, [LIB, mdPath, htmlPath], { cwd: REPO, encoding: 'utf8' });
const renderMs = Date.now() - t0;
assert.strictEqual(run.status, 0, 'big fixture renders: ' + run.stderr);
const html = fs.readFileSync(htmlPath, 'utf8');
const mdBytes = fs.statSync(mdPath).size;
console.log('fixture: ' + Math.round(mdBytes / 1024) + ' KB markdown -> ' + (html.length / 1048576).toFixed(2) +
  ' MB html, rendered in ' + renderMs + ' ms');
assert.ok(mdBytes > 600 * 1024, 'the fixture is at the real spec\'s scale: ' + mdBytes);


const INIT = `(() => {
  const rec = window.__perf = { lt: [], gaps: [], calls: [], late: [], dcl: null, ltSupported: false };
  try {
    rec.ltSupported = (PerformanceObserver.supportedEntryTypes || []).indexOf('longtask') !== -1;
    if (rec.ltSupported) {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) rec.lt.push({ s: e.startTime, e: e.startTime + e.duration });
      }).observe({ type: 'longtask', buffered: true });
    }
  } catch (e) { rec.ltSupported = false; }
  if (!rec.ltSupported) {
    const ch = new MessageChannel();
    let last = performance.now();
    rec.probeOn = true;
    ch.port1.onmessage = () => {
      const now = performance.now();
      if (now - last > ${LONG_MS}) rec.gaps.push({ s: last, e: now });
      last = now;
      if (rec.probeOn) ch.port2.postMessage(0);
    };
    ch.port2.postMessage(0);
  }
  const HOSTS = ${JSON.stringify(DIAGRAMS)};
  function wrap(obj, name, label) {
    if (!obj || typeof obj[name] !== 'function' || obj[name].__perfWrapped) return;
    const fn = obj[name];
    const w = function () {
      const call = { what: label, s: performance.now(), e: null };
      rec.calls.push(call);
      let out;
      try { out = fn.apply(this, arguments); } finally { call.e = performance.now(); }
      if (out && typeof out.then === 'function') {
        out.then(() => { call.e = performance.now(); }, () => { call.e = performance.now(); });
      }
      return out;
    };
    w.__perfWrapped = true;
    obj[name] = w;
  }
  document.addEventListener('DOMContentLoaded', () => {
    rec.dcl = performance.now();
    rec.hostsAtDcl = [].slice.call(document.querySelectorAll(HOSTS)).filter((h) => h.querySelector('svg')).length;
    ['run', 'init', 'render', 'contentLoaded'].forEach((n) => wrap(window.mermaid, n, 'mermaid.' + n));
    ['ProcessAll', 'RenderWaveForm', 'renderWaveForm'].forEach((n) => wrap(window.WaveDrom, n, 'WaveDrom.' + n));
    new MutationObserver((records) => {
      const t = performance.now();
      for (const r of records) for (const n of r.addedNodes) {
        if (n.nodeType !== 1) continue;
        const svg = n.matches('svg') ? n : n.querySelector && n.querySelector('svg');
        if (svg && svg.closest(HOSTS) && !svg.closest('template')) { rec.late.push(t); return; }
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
})();`;

function overlaps(task, iv) { return iv.s < task.e && (iv.e === null ? Infinity : iv.e) > task.s; }

async function checkEngine(engine) {
  const browser = await playwright[engine].launch();
  try {
    const page = await browser.newPage({ viewport: VIEWPORT });
    await page.addInitScript(INIT);
    await page.goto('file://' + htmlPath, { waitUntil: 'load' });
    // Past every schedule the old reader drew on (load, +250 ms, +1000 ms, mermaid's own).
    await page.waitForTimeout(2500);
    const rec = await page.evaluate(() => {
      window.__perf.probeOn = false;
      const nav = performance.getEntriesByType('navigation')[0];
      return Object.assign({}, window.__perf, { navDcl: nav.domContentLoadedEventEnd, navLoad: nav.loadEventEnd });
    });
    const tasks = rec.ltSupported ? rec.lt : rec.gaps;
    const drawing = tasks.filter((t) => t.e - t.s > LONG_MS &&
      (rec.calls.some((c) => overlaps(t, c)) || rec.late.some((ts) => ts >= t.s && ts <= t.e)));
    const after = tasks.filter((t) => t.s >= rec.navDcl);
    console.log('  ' + engine + ': DCL ' + Math.round(rec.navDcl) + ' ms, load ' + Math.round(rec.navLoad) + ' ms; ' +
      (rec.ltSupported ? 'longtasks' : 'main-thread gaps') + ' after DCL: [' +
      after.map((t) => Math.round(t.e - t.s)).join(', ') + '] (all: [' + tasks.map((t) => Math.round(t.e - t.s)).join(', ') +
      ']); engine calls ' + rec.calls.length + ', late svgs ' + rec.late.length);
    // Timing is asserted where the browser measures it (Chromium's longtask
    // entries); WebKit's probe numbers are printed only, they are too coarse
    // to hold a line against (its parser starves the probe for the whole parse).
    if (rec.ltSupported) {
      assert.deepStrictEqual(drawing.map((t) => ({ start: Math.round(t.s), ms: Math.round(t.e - t.s) })), [],
        engine + ': no long task (> ' + LONG_MS + ' ms) is spent drawing a diagram. Engine calls: ' +
        JSON.stringify(rec.calls.map((c) => c.what)));
    } else {
      console.log('  ' + engine + ': drawing-attributed gaps (printed, not asserted): ' +
        JSON.stringify(drawing.map((t) => Math.round(t.e - t.s))));
    }
    assert.deepStrictEqual(rec.calls.map((c) => c.what), [], engine + ': no diagram engine is called on open');
    assert.strictEqual(rec.late.length, 0, engine + ': no diagram svg arrives after DOMContentLoaded');

    const total = await page.$$eval(DIAGRAMS, (els) => els.length);
    assert.strictEqual(total, 9 + 5 + 1, engine + ': 9 WaveDrom + 5 Graphviz + 1 Mermaid hosts');
    assert.strictEqual(rec.hostsAtDcl, total, engine + ': every diagram is drawn by DOMContentLoaded');

    // Scroll to each one: drawn, sized like its own viewBox, inside its column
    // (unless the readability floor gave it a scroller), and still in place a
    // moment later (nothing drawn late, so the reading position cannot move).
    for (let i = 0; i < total; i++) {
      const before = await page.evaluate(([sel, k]) => {
        const host = document.querySelectorAll(sel)[k];
        host.scrollIntoView({ block: 'center' });
        return { y: window.scrollY, top: host.getBoundingClientRect().top };
      }, [DIAGRAMS, i]);
      await page.waitForTimeout(150);
      const g = await page.evaluate(([sel, k]) => {
        const host = document.querySelectorAll(sel)[k];
        const svg = host.querySelector(':scope > svg');
        if (!svg) return { kind: host.className || host.id, missing: true };
        const r = svg.getBoundingClientRect();
        const vb = (svg.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
        return {
          kind: (host.id || host.className).replace(/_\d+$/, ''),
          w: r.width, h: r.height, vbw: vb[2], vbh: vb[3],
          hostW: host.clientWidth, scroller: host.classList.contains('diagram-scroll'),
          y: window.scrollY, top: host.getBoundingClientRect().top,
        };
      }, [DIAGRAMS, i]);
      const what = engine + ' diagram #' + i + ' (' + g.kind + ')';
      assert.ok(!g.missing, what + ': has its svg');
      assert.ok(g.w > 20 && g.h > 10, what + ': drawn with a real box ' + g.w + 'x' + g.h);
      assert.ok(g.vbw > 0 && g.vbh > 0, what + ': carries a viewBox');
      assert.ok(Math.abs(g.h / g.w - g.vbh / g.vbw) < 0.02 * (g.vbh / g.vbw) + 1 / g.w,
        what + ': aspect ' + (g.h / g.w).toFixed(4) + ' matches its viewBox ' + (g.vbh / g.vbw).toFixed(4));
      if (!g.scroller) assert.ok(g.w <= g.hostW + 1, what + ': fits its column ' + g.w + ' <= ' + g.hostW);
      assert.strictEqual(g.y, before.y, what + ': the page did not scroll by itself');
      assert.ok(Math.abs(g.top - before.top) < 1, what + ': the diagram did not move (' + before.top + ' -> ' + g.top + ')');
    }

    // Theme toggle: the dark Mermaid is pre-drawn, swapped in and out as markup.
    const themed = async () => page.$eval('.content .mermaid', (h) => {
      const svg = h.querySelector(':scope > svg');
      const r = svg.getBoundingClientRect();
      return { live: svg.hasAttribute('data-md2doc-live'), id: svg.id, w: r.width, h: r.height,
        theme: document.documentElement.getAttribute('data-md2doc-theme') };
    });
    const light = await themed();
    assert.strictEqual(light.live, false, engine + ': light mermaid render shown first');
    await page.click('#md2doc-theme-toggle');
    await page.waitForTimeout(200);
    const dark = await themed();
    assert.deepStrictEqual([dark.theme, dark.live, dark.id], ['dark', true, 'md2doc-mermaid-dark-0'],
      engine + ': dark mermaid render swapped in');
    assert.ok(Math.abs(dark.w - light.w) < 2 && Math.abs(dark.h - light.h) < 2,
      engine + ': same box in both themes ' + JSON.stringify([light, dark]));
    await page.click('#md2doc-theme-toggle');
    await page.waitForTimeout(200);
    const back = await themed();
    assert.deepStrictEqual([back.live, back.id], [false, light.id], engine + ': light render swapped back');
    const calls = await page.evaluate(() => window.__perf.calls.map((c) => c.what));
    assert.deepStrictEqual(calls, [], engine + ': toggling the theme draws nothing');
    console.log('  ' + engine + ': ' + total + ' diagrams drawn at open, sized, steady; theme swap OK');
  } finally {
    await browser.close();
  }
}

// ── Parity with the drawing the browser used to do ─────────────────────────
// The same fixtures rendered twice: drawn at render time (the default), and
// drawn live in the page as before v3.21 (WAVEDROM_JS names the very engine
// file, which keeps WaveDrom in the browser; a PUPPETEER_EXECUTABLE_PATH that
// names nothing keeps Mermaid there). WaveDrom must come out byte-identical
// as the browser serialises it; Mermaid pixel-identical, light and dark (its
// markup carries ids that differ by construction). Class diagrams are left
// out on purpose: mermaid draws their outlines with a random seed, so two live
// loads of the same page already differ.
const WAVE_PARITY = [
  '# Wave parity', '',
  '```wavedrom', '{ signal: [ { name: "clk", wave: "p......" }, { name: "bus", wave: "x.34.5x", data: ["head", "body", "tail"] }, { name: "wire", wave: "0.1..0." } ] }', '```', '',
  '```wavedrom', '{ signal: [ { name: "a", wave: "01.0", node: ".a.b" }, { name: "b", wave: "0.1.", node: "..c." } ], edge: ["a~>c edge", "b-|>c"], head: { text: "Head", tick: 0 }, foot: { text: "Foot", tock: 1 }, config: { hscale: 2 } }', '```', '',
  '```wavedrom', '{ reg: [ { bits: 8, name: "data" }, { bits: 4, name: "op", attr: "RW" }, { bits: 4 } ] }', '```', '',
  '```wavedrom', '{ signal: [ ["grp", { name: "x", wave: "=.=", data: ["a & b", "<c>"] }], {}, { name: "y", wave: "hlhl", period: 2, phase: 0.5 } ] }', '```', '',
].join('\n');
const MERMAID_PARITY = [
  '# Mermaid parity', '',
  '```mermaid', 'flowchart LR', '  A[make IP=&lt;IP&gt;] -->|go| B(x<br/>y)', '```', '',
  '```mermaid', 'flowchart LR', '  A[broken --> ', '```', '',
  '```mermaid', 'sequenceDiagram', '  Host->>MAC: cfg', '  MAC-->>Host: ack', '```', '',
  '```mermaid', 'gantt', '  dateFormat YYYY-MM-DD', '  section A', '  Spec :a1, 2026-01-01, 10d', '  RTL :after a1, 20d', '```', '',
  '```mermaid', 'stateDiagram-v2', '  [*] --> Idle', '  Idle --> Run: start', '  Run --> [*]', '```', '',
].join('\n');
function renderPair(name, md) {
  const src = path.join(tmpDir, name + '.md');
  fs.writeFileSync(src, md, 'utf8');
  const out = { baked: path.join(tmpDir, name + '-baked.html'), live: path.join(tmpDir, name + '-live.html') };
  const b = spawnSync(process.execPath, [LIB, src, out.baked], { cwd: REPO, encoding: 'utf8' });
  assert.strictEqual(b.status, 0, name + ' renders: ' + b.stderr);
  const env = Object.assign({}, process.env, {
    WAVEDROM_JS: path.join(path.dirname(require.resolve('wavedrom/package.json')), 'wavedrom.min.js'),
    PUPPETEER_EXECUTABLE_PATH: path.join(tmpDir, 'no-such-browser'),
  });
  const l = spawnSync(process.execPath, [LIB, src, out.live], { cwd: REPO, encoding: 'utf8', env });
  assert.strictEqual(l.status, 0, name + ' renders live: ' + l.stderr);
  return out;
}
async function checkParity(engine) {
  const wave = renderPair('wave-parity', WAVE_PARITY);
  const merm = renderPair('mermaid-parity', MERMAID_PARITY);
  assert.ok(!/data-md2doc-diagram-engine/.test(fs.readFileSync(wave.baked, 'utf8') + fs.readFileSync(merm.baked, 'utf8')), 'parity: baked pages carry no engine');
  assert.ok(/WaveDrom\.ProcessAll/.test(fs.readFileSync(wave.live, 'utf8')), 'parity guard: the live page draws WaveDrom itself');
  assert.ok(/data-md2doc-diagram-engine="mermaid"/.test(fs.readFileSync(merm.live, 'utf8')), 'parity guard: the live page draws Mermaid itself');
  const browser = await playwright[engine].launch();
  try {
    async function grab(file, sel, dark) {
      const page = await browser.newPage({ viewport: VIEWPORT });
      if (dark) await page.addInitScript(() => { try { localStorage.setItem('md2doc-theme', 'dark'); } catch (e) { /* none */ } });
      await page.goto('file://' + file, { waitUntil: 'load' });
      await page.waitForTimeout(1500);
      const out = [];
      // The live page's WaveDrom leaves empty duplicate display divs behind its
      // repeated passes: only a host that holds an svg or the error box is a diagram.
      for (const h of await page.$$(sel)) {
        if (!(await h.$('svg, .diagram-error'))) continue;
        await h.scrollIntoViewIfNeeded();
        const r = await h.evaluate((e) => { const b = e.getBoundingClientRect(); return { html: e.innerHTML, w: b.width, h: b.height }; });
        out.push({ html: r.html, w: r.w, h: r.h, png: (await h.screenshot()).toString('base64') });
      }
      await page.close();
      return out;
    }
    const wl = await grab(wave.live, '.content [id^="WaveDrom_Display_"]');
    const wb = await grab(wave.baked, '.content [id^="WaveDrom_Display_"]');
    assert.strictEqual(wb.length, 4, engine + ': 4 WaveDrom parity diagrams');
    assert.strictEqual(wl.length, wb.length, engine + ': live and baked draw the same WaveDrom count');
    wb.forEach((d, i) => assert.ok(d.html === wl[i].html,
      engine + ': WaveDrom #' + i + ' is byte-identical to the live drawing (first difference at ' +
      [...d.html].findIndex((c, k) => c !== wl[i].html[k]) + ')'));
    for (const dark of [false, true]) {
      const ml = await grab(merm.live, '.content .mermaid', dark);
      const mb = await grab(merm.baked, '.content .mermaid', dark);
      assert.strictEqual(mb.length, 5, engine + ': 5 Mermaid parity diagrams');
      assert.strictEqual(ml.length, mb.length, engine + ': live and baked draw the same Mermaid count');
      // Mermaid is baked in Chromium, so its text is measured by Chromium's
      // fonts. In Chromium the baked drawing must be pixel-identical to the
      // live one. In WebKit the live drawing is measured by WebKit's own fonts,
      // which on the CI runner (no Inter) lay a label out a few px apart from
      // Chromium's: PR 99's click job saw the sequence diagram differ there
      // while this machine (Inter in both) matched. That is the documented
      // trade-off of baking (labels measured on the render machine, as for
      // Graphviz), not a defect, so WebKit prints the comparison and asserts
      // only that every baked diagram is drawn with a box.
      mb.forEach((d, i) => {
        const same = d.png === ml[i].png;
        const what = engine + ': Mermaid #' + i + ' looks the same as the live drawing (' + (dark ? 'dark' : 'light') + ')';
        if (engine === 'chromium') assert.ok(same, what);
        else {
          assert.ok(d.w > 0 && d.h > 0, engine + ': Mermaid #' + i + ' baked drawing has a box ' + JSON.stringify([d.w, d.h]));
          if (!same) console.log('  ' + what + ': differs (' + JSON.stringify([d.w, d.h]) + ' vs live ' + JSON.stringify([ml[i].w, ml[i].h]) + '), not asserted outside Chromium');
        }
      });
    }
    console.log('  ' + engine + ': parity OK (WaveDrom byte-identical x4, Mermaid x5 light + dark, error box included; ' +
      (engine === 'chromium' ? 'pixel-identical' : 'drawn, pixels compared in Chromium') + ')');
  } finally {
    await browser.close();
  }
}

(async () => {
  const engines = (process.env.MD2DOC_ENGINES || 'chromium,webkit').split(',').map((s) => s.trim()).filter(Boolean);
  for (const engine of engines) await checkEngine(engine);
  for (const engine of engines) await checkParity(engine);
  // Structural, after the browsers so a red run shows the timing first: no
  // engine ships, so none can be evaluated or run on open.
  assert.deepStrictEqual(html.match(/<script[^>]*data-md2doc-diagram-engine="[^"]*"/g) || [], [],
    'the reader page embeds no diagram engine (it would be parsed and run on open)');
  assert.strictEqual((html.match(/<script type="WaveDrom">/g) || []).length, 0, 'no WaveDrom source is left for the browser to draw');
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log('diagram-load-perf: OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
