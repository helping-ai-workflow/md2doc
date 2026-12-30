#!/usr/bin/env node
'use strict';

// lib/diagram-page.js: a diagram on paper, and a diagram that cannot be drawn.
// Notes: docs/claude/diagram-page.md.
//
// 1. The pure parts: where a tall drawing is cut, where a wide waveform is folded.
// 2. The error box: which line it names (each case through the real engine), its
//    look in the reader and the edit page, light and dark, and that a source in it
//    never becomes HTML.
// 3. Paper. The same page is read twice: in the browser with the print layout on
//    (where a cut or a fold is, against the boxes the drawing had before), and as
//    the PDF the CLI prints (which page, and where on it, each word is).
//
// Every word that is looked up in a PDF is ASCII: pdftotext reads glyphs back
// through each font's own map, and CI's CJK font loses some. No position is
// compared with a number that depends on a font's widths.

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const assert = require('assert');
const { spawn, spawnSync } = require('child_process');
const puppeteer = require('puppeteer');

const REPO = path.resolve(__dirname, '..');
const BIN = path.join(REPO, 'bin', 'md2doc.js');
const { renderMarkdown } = require('../lib/md2doc.js');
const { cutsOf, foldsOf } = require('../lib/diagram-page.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-diagram-page-'));
const fence = (lang, src) => '```' + lang + '\n' + src + '\n```\n\n';
const pad2 = (n) => String(n).padStart(2, '0');
const near = (a, b, by, msg) => assert.ok(Math.abs(a - b) <= by, msg + ': ' + a + ' / ' + b);
function greyPng(w, h) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(8);
    out.writeUInt32BE(data.length);
    out.writeUInt32BE(zlib.crc32(body), 4);
    return Buffer.concat([out.subarray(0, 4), body, out.subarray(4)]);
  };
  const head = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 0]);   // 8-bit grey
  head.writeUInt32BE(w);
  head.writeUInt32BE(h, 4);
  const rows = zlib.deflateSync(Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(w, 160)]))));
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', rows), chunk('IEND', Buffer.alloc(0))]);
}
const settle = (ms) => new Promise((r) => setTimeout(r, ms));

function runCli(args) {
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, [BIN, ...args, '--no-open'], { cwd: REPO });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.stderr.on('data', (d) => { out += d; });
    c.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error('md2doc ' + args.join(' ') + ' exits ' + code + '\n' + out))));
  });
}
// Every word of a PDF with its box, in pt, a list per page.
function pdfWords(pdf) {
  const r = spawnSync('pdftotext', ['-bbox', pdf, '-'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  assert.strictEqual(r.status, 0, 'pdftotext runs (install poppler-utils): ' + (r.error ? r.error.message : r.stderr));
  return r.stdout.split('<page ').slice(1).map((p) =>
    [...p.matchAll(/<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)">([^<]*)</g)]
      .map((m) => ({ x0: +m[1], y0: +m[2], x1: +m[3], y1: +m[4], t: m[5] })));
}
const find = (pages, t) => pages.flatMap((p, i) => p.filter((w) => w.t === t).map((w) => ({ ...w, page: i + 1 })));

// ── 1. the pure parts ──────────────────────────────────────────────────────
function pureChecks() {
  const vb = { x: 0, y: 0, w: 100, h: 1000 };
  const box = (y0, y1) => ({ y0, y1, cost: 1000 });
  const boxes = [];
  for (let y = 0; y < 1000; y += 100) boxes.push(box(y, y + 60));
  assert.deepStrictEqual(cutsOf(boxes, vb, 400, 400, 400), [380, 780], 'each page is filled to the middle of the last gap it can hold');
  // One box taller than a page: the page before it ends above it, and it is cut where
  // it holds no text.
  const tall = [box(0, 60), box(100, 900), { y0: 440, y1: 480, cost: 100000 }, box(940, 1000)];
  const cuts = cutsOf(tall, vb, 400, 400, 400);
  assert.ok(cuts[0] >= 60 && cuts[0] <= 100, 'the first page ends in the gap above the tall box: ' + cuts);
  assert.ok(cuts.every((c) => c <= 440 || c >= 480), 'the text in the box is whole: ' + cuts);
  let from = 0;
  for (const c of [...cuts, 1000]) { assert.ok(c > from && c - from <= 400, 'a piece fits a page: ' + cuts); from = c; }

  // A page holds a box: no cut under the last one, whatever its height is to the page's
  // and whatever white space the drawing ends with.
  for (let n = 10; n <= 24; n++) for (const margin of [0, 8, 60]) for (let pitch = 80; pitch < 120; pitch += 3) {
    const rows = Array.from({ length: n }, (_, i) => box(8 + i * pitch, 8 + i * pitch + 54));
    const h = 8 + (n - 1) * pitch + 54 + margin;
    for (const last of [936, 960]) {
      const got = cutsOf(rows, { x: 0, y: 0, w: 100, h }, 880, 932, last);
      const at = n + ' boxes every ' + pitch + ', margin ' + margin + ', ' + last + ': ' + got;
      [0, ...got].forEach((y, i, all) => assert.ok(rows.some((r) => r.y0 >= y && r.y1 <= (all[i + 1] || Infinity)), 'every page has a box: ' + at));
      assert.ok(rows[n - 1].y1 - (got.length ? got[got.length - 1] : 0) <= (got.length ? last : 880), 'the last page holds the rest: ' + at);
    }
  }

  const wave = { width: 800, cycle: 40, whole: [], labels: [] };
  const inside = (folds, s) => folds.every((f) => f <= s.x0 + 1 || f >= s.x1 - 1);
  assert.deepStrictEqual(foldsOf(wave, 10), [0, 400, 800], 'even rows');
  const arrow = { x0: 330, x1: 470 };
  const moved = foldsOf({ ...wave, whole: [arrow] }, 10);
  assert.ok(moved.length >= 3 && inside(moved, arrow), 'a fold moves out of an arrow: ' + moved);
  assert.ok(moved.every((f, i) => f % 40 === 0 && (!i || f - moved[i - 1] <= 400)), 'on a cycle, and every row fits: ' + moved);
  assert.strictEqual(foldsOf({ ...wave, whole: [{ x0: 20, x1: 780 }] }, 10), null, 'an arrow longer than a row: no fold');
  const label = { x0: 360, x1: 440, w: 50, at: 400 };
  assert.ok(inside(foldsOf({ ...wave, labels: [label] }, 12), label), 'a fold leaves whole a label its two parts have no room for');
  console.log('diagram-page: cuts take the gaps, folds take the cycles between arrows — OK');
}

// ── 2. the box ─────────────────────────────────────────────────────────────
// [kind, the line to change (null: the engine names none), source]
const BROKEN = [
  ['Mermaid', 2, 'flowchart LR\n  IDLE --> GRANT[grant(ch0)]\n  GRANT --> BUSY'],
  ['Graphviz', 4, 'digraph {\n  arb -> fifo\n  fifo -> sram [label="data"\n}'],
  // Mermaid takes front matter, directives and comments off before it counts.
  ['Mermaid', 5, '---\ntitle: x\n---\nflowchart LR\n  A --> B[x(y)]\n  B --> C'],
  ['Mermaid', 4, '%% one\nflowchart LR\n  %% two\n  A --> B[x(y)]\n  B --> C'],
  ['Mermaid', 5, '%%{init: {\n "theme":"base"\n}}%%\nflowchart LR\n  A --> B[x(y)]\n  B --> C'],
  ['Mermaid', 4, 'flowchart LR\n  A{one}\n  B{two}\n  A --> B[x(y)]\n  B --> C'],
  ['Mermaid', 3, 'flowchart LR\n  A --> B\n  B -->'],
  ['Mermaid', 3, 'sequenceDiagram\n  A->>B: hi\n  A->>B hello\n  B->>A: yo'],
  ['Mermaid', 3, 'classDiagram\n  class A\n  A <|-- \n  class B'],
  ['Mermaid', 3, 'pie\n  "a" : 10\n  "b" : x\n  "c" : 5'],
  ['Graphviz', 4, '// c\ndigraph {\n  /* x */\n  a -> -> b\n}'],
  // The quote that is never closed, not the end of the file where Graphviz stops.
  ['Graphviz', 2, 'digraph {\n  a [label="x]\n  b -> c\n}'],
  ['WaveDrom', 3, '{ signal: [\n  { name: \'a\', wave: \'01\' }\n  { name: \'b\', wave: \'10\' }\n]}'],
  // Other quotes further down: the text runs up to the next one, and Graphviz stops there.
  ['Graphviz', 2, 'digraph {\n  a [label="q]\n  b [label="r"]\n  c [label="s"]\n  d -> a\n}'],
  // A text over two lines is no such quote.
  ['Graphviz', 4, 'digraph {\n  a [label="x\n  y"]\n  b - > c\n}'],
  // Read to the end with something open: the line that opened it.
  ['Mermaid', 4, 'flowchart LR\n  subgraph S\n  A --> B\n  subgraph T\n  C --> D'],
  ['Mermaid', 2, 'flowchart LR\n  subgraph S\n  A --> B\n  subgraph T\n  C --> D\n  end'],
  ['Mermaid', 2, 'sequenceDiagram\n  loop x\n  A->>B: hi\n  B->>A: yo'],
  ['Mermaid', 2, 'classDiagram\n  class A {\n  +int x'],
  ['Graphviz', 1, 'digraph {\n  a -> b'],
  ['WaveDrom', 2, '{ signal: [\n  { name: \'a\', wave: \'01\''],
  ['WaveDrom', null, ''],
  // Its own end tag, any case, and what String.replace would expand.
  ['WaveDrom', 1, '{name:"</script><img src=x onerror=window.__ran=1><!--<script>", wave:"01" $& $1 "\\</SCRIPT>" }'],
  // No line, and a source that would run if it were HTML.
  ['Mermaid', null, 'flowchrt LR\n A["<img src=x onerror=window.__ran=1></div><script>window.__ran=1</script>"]'],
];
const LANG = { Mermaid: 'mermaid', Graphviz: 'dot', WaveDrom: 'wavedrom' };
const BROKEN_MD = '# Broken\n\n' + BROKEN.map(([k, , src], i) => fence(LANG[k], src) + 'Figure ' + (i + 1) + ': broken' + pad2(i + 1) + '\n\n').join('') +
  fence('mermaid', 'flowchart LR\n  A[fine] --> B[drawn]');

const readBoxes = () => [...document.querySelectorAll('.diagram-error')].filter((e) => e.getClientRects().length).map((e) => {
  const cs = getComputedStyle(e);
  const part = (c) => e.querySelector('.diagram-error-' + c);
  const lum = (el, prop) => { const m = getComputedStyle(el)[prop].match(/[\d.]+/g).map(Number); return m; };
  return {
    title: part('title').textContent, line: part('line') ? part('line').textContent : null, source: part('source').textContent,
    children: part('source').children.length, svg: !!e.querySelector('svg'),
    tops: ['title', 'line', 'source'].map(part).filter(Boolean).map((x) => x.getBoundingClientRect().top),
    left: cs.borderLeftWidth, right: cs.borderRightWidth, top: cs.borderTopWidth, radius: parseFloat(cs.borderTopLeftRadius),
    bar: lum(e, 'borderLeftColor'), side: lum(e, 'borderRightColor'), ink: lum(part('title'), 'color'), bold: Number(getComputedStyle(part('title')).fontWeight),
    ground: lum(part('source'), 'backgroundColor'), body: lum(document.body, 'backgroundColor'),
    mono: /mono|courier|consolas/i.test(getComputedStyle(part('source')).fontFamily), space: getComputedStyle(part('source')).whiteSpace,
  };
});
function checkBoxes(boxes, what, dark) {
  assert.strictEqual(boxes.length, BROKEN.length, what + ': a box for each');
  BROKEN.forEach(([kind, line, src], i) => {
    const b = boxes[i];
    const at = what + ' #' + (i + 1);
    assert.strictEqual(b.title, '這張 ' + kind + ' 圖畫不出來', at);
    assert.strictEqual(b.line, line ? '第 ' + line + ' 行寫法有誤' : null, at + ' names the line to change');
    assert.strictEqual(b.source, src, at + ' shows the whole source');
    assert.strictEqual(b.children, 0, at + ': the source is text');
    assert.deepStrictEqual(b.tops, [...b.tops].sort((x, y) => x - y), at + ': title, line, source from the top');
    assert.deepStrictEqual([b.left, b.right, b.top], ['4px', '1px', '1px'], at + ': bar left, thin frame');
    assert.ok(b.radius > 0 && b.bold >= 600 && b.mono && /^pre/.test(b.space), at + ': ' + JSON.stringify(b));
    assert.deepStrictEqual(b.bar, b.ink, at + ': the bar and the title are the same red');
    assert.ok(b.bar[0] > b.bar[1] + 60 && b.bar[0] > b.bar[2] + 60, at + ': red ' + b.bar);
    assert.ok(Math.max(...b.side) - Math.min(...b.side) < 40, at + ': the frame is grey ' + b.side);
    assert.ok(dark ? b.body[0] < 80 && b.ground[0] < 90 : b.body[0] > 200 && b.ground[0] > 230, at + ': ' + (dark ? 'dark' : 'light') + ' ground ' + b.ground);
  });
}
async function boxChecks(browser, dir) {
  const edit = path.join(dir, 'broken-edit.html');
  const live = path.join(dir, 'broken-live.html');
  fs.writeFileSync(edit, (await renderMarkdown(BROKEN_MD, path.join(tmp, 'broken.md'), { editMode: true })).html, 'utf8');
  // A mermaid host of the author's own beside the fences: the page draws Mermaid itself.
  const liveMd = path.join(tmp, 'broken-live.md');
  fs.writeFileSync(liveMd, BROKEN_MD + '\n<div class="mermaid">\ngraph LR\n  C --> D\n</div>\n', 'utf8');
  await runCli([liveMd, '--out', live]);
  assert.ok(fs.readFileSync(live, 'utf8').includes('data-md2doc-diagram-engine="mermaid"'), 'guard: this page draws Mermaid itself');
  for (const [what, file] of [['reader', path.join(dir, 'broken.html')], ['edit page', edit], ['page that draws Mermaid itself', live]]) {
    for (const theme of ['light', 'dark']) {
      const page = await browser.newPage();
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
      await page.evaluateOnNewDocument((t) => { try { localStorage.setItem('md2doc-theme', t); } catch (e) { /* none */ } }, theme);
      await page.goto('file://' + file, { waitUntil: 'load' });
      const deadline = Date.now() + 15000;
      let boxes;
      do { await settle(100); boxes = await page.evaluate(readBoxes); } while (boxes.length < BROKEN.length && Date.now() < deadline);
      await settle(1200);   // the live page's last WaveDrom pass is at 1 s
      boxes = await page.evaluate(readBoxes);
      checkBoxes(boxes, what + ' ' + theme, theme === 'dark');
      const rest = await page.evaluate(() => ({ ran: window.__ran, bomb: document.querySelectorAll('svg[aria-roledescription="error"]').length,
        good: [...document.querySelectorAll('.mermaid')].filter((h) => /fine/.test(h.textContent) && h.querySelector('svg')).length }));
      assert.deepStrictEqual(rest, { bomb: 0, good: 1 }, what + ' ' + theme + ': nothing ran, no engine picture, the good one is drawn');
      await page.close();
    }
  }
  // The one it draws: a name that holds the end tag is shown as written.
  const good = await browser.newPage();
  const tags = ['x</script><img y', 'a<!--<script>b', 'c</SCRIPT >d'];
  const tagMd = '# Tags\n\n' + tags.map((t) => fence('wavedrom', JSON.stringify({ signal: [{ name: t, wave: '01=.', data: [t] }] }))).join('') +
    fence('wavedrom', '{ signal: [{ name: "e\\</script>f", wave: "01" }] }') + 'afterTAGS\n';
  for (const editMode of [false, true]) {
    const r = await renderMarkdown(tagMd, path.join(tmp, 'tags.md'), { editMode });
    const file = path.join(dir, 'tags' + editMode + '.html');
    fs.writeFileSync(file, r.html || r, 'utf8');
    await good.goto('file://' + file, { waitUntil: 'load' });
    await settle(1500);
    const seen = await good.evaluate(() => ({ svgs: [...document.querySelectorAll('[id^="WaveDrom_Display_"], .wavedrom-diagram')].filter((h) => h.querySelector('svg'))
      .map((h) => [...h.querySelectorAll('g[id^="wavelane"] text')].map((t) => t.textContent)), boxes: document.querySelectorAll('.diagram-error').length,
    pics: document.querySelectorAll('main img').length, last: [...document.querySelectorAll('main p')].pop().textContent }));
    assert.deepStrictEqual(seen, { svgs: [...tags.map((t) => [t, t]), ['e</script>f']], boxes: 0, pics: 0, last: 'afterTAGS' }, 'a waveform whose texts hold script tags, edit page ' + editMode);
  }
  await good.close();
  const pages = pdfWords(path.join(dir, 'broken.pdf'));
  BROKEN.forEach((b, i) => {
    const cap = find(pages, 'broken' + pad2(i + 1));
    assert.strictEqual(cap.length, 1, 'PDF: caption ' + (i + 1) + ' once');
  });
  // The first box in the PDF: its source above its caption, on the same page.
  const [src] = find(pages, 'GRANT[grant(ch0)]');
  const [cap] = find(pages, 'broken01');
  assert.ok(src && src.page === cap.page && src.y1 < cap.y0, 'PDF: the source is printed over the caption ' + JSON.stringify([src, cap]));
  // Joined, because the line may wrap.
  assert.ok(pages.flat().map((w) => w.t).join('').includes('&lt;script&gt;window.__ran=1&lt;/script&gt;'), 'PDF: a source with tags is printed as text');
  console.log('diagram-page: one box for a diagram that cannot be drawn, with the line to change — OK');
}

// ── 3. paper ───────────────────────────────────────────────────────────────
const seq = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('');
const TALL = {
  flow: 'flowchart TD\n' + seq(21, (i) => '  s' + (i + 1) + '[step' + pad2(i + 1) + '] -->|edge' + pad2(i + 1) + '| s' + (i + 2) + '[step' + pad2(i + 2) + ']\n'),
  short: 'flowchart TD\n' + seq(9, (i) => '  s' + (i + 1) + '[nine' + pad2(i + 1) + '] --> s' + (i + 2) + '[nine' + pad2(i + 2) + ']\n'),
  // Rows 4 units apart, and crow's feet 35 units long: the gaps that are easy to miss.
  gantt: 'gantt\n  dateFormat YYYY-MM-DD\n' + seq(70, (i) => '  bar' + pad2(i) + ' :t' + i + ', 2026-01-' + pad2(1 + i % 28) + ', 9d\n'),
  er: 'erDiagram\n' + seq(12, (i) => '  T' + i + ' ||--o{ T' + (i + 1) + ' : has' + pad2(i) + '\n'),
};
const DOT = 'digraph {\n' + seq(30, (i) => '  dot' + pad2(i) + ' -> dot' + pad2(i + 1) + ';\n') + '}';
const dots = (s, n) => s + '.'.repeat(n - s.length);
const WIDE = {
  many: { signal: [
    { name: 'clkA', wave: dots('p', 60) },
    ['grpA', { name: 'reqA', wave: seq(9, () => '=......').slice(0, 60).padEnd(60, '.'), data: seq(9, (i) => 'D' + i + ' ').trim().split(' ') },
      { name: 'busA', wave: 'x3' + '.'.repeat(56) + 'x.', data: ['PAYLOAD'] }]],
  head: { text: 'HEADTXT', tick: 0 }, foot: { text: 'FOOTTXT', tock: 100 } },
  arrows: { signal: [{ name: 'clkB', wave: dots('p', 60) }, { name: 'sigB', wave: dots('0.1', 60), node: '..a...............b...........c...........d' }],
    edge: ['a~>b arrONE', 'c~>d arrTWO'] },
  crossed: { signal: [{ name: 'clkC', wave: dots('p', 60) }, { name: 'sigC', wave: dots('0.1', 60), node: 'a' + '.'.repeat(56) + 'd' }], edge: ['a~>d arrALL'] },
  little: { signal: [{ name: 'clkD', wave: 'p.......' }] },
};
const PAPER_MD = '# Paper\n\n## Flow\n\n' + fence('mermaid', TALL.flow) + 'Figure 1: capFLOW\n\nafterFLOW\n\n' +
  '## Nine\n\n' + fence('mermaid', TALL.short) + 'Figure 2: capNINE\n\n' +
  '## Gantt\n\n' + fence('mermaid', TALL.gantt) + '## Er\n\n' + fence('mermaid', TALL.er) + '## Dot\n\n' + fence('dot', DOT) +
  '## Box\n\n![Box](box.svg)\n\n## Picture\n\n![Picture](tall.png)\n\nafterPICTURE\n\n' +
  '## Waves\n\nbeforeWAVE\n\n' + fence('wavedrom', JSON.stringify(WIDE.many)) + 'Figure 3: capMANY\n\n' +
  fence('wavedrom', JSON.stringify(WIDE.arrows)) + 'Figure 4: capARROWS\n\n' +
  fence('wavedrom', JSON.stringify(WIDE.crossed)) + 'Figure 5: capCROSSED\n\n' + fence('wavedrom', JSON.stringify(WIDE.little));

// The document's main, attributes in one order and without empty styles and
// the theme runtime's own mark, which it takes off and puts back in its own time.
const mainOf = () => {
  const walk = (n) => (n.nodeType !== 1 ? n.nodeValue : '<' + n.tagName + [...n.attributes].filter((a) => !(a.name === 'style' && !a.value) && a.name !== 'data-md2doc-recoloured')
    .map((a) => ' ' + a.name + '=' + a.value).sort().join('') + '>' + [...n.childNodes].map(walk).join('') + '</>');
  return walk(document.querySelector('main'));
};
// In the page as shown: each tall diagram's boxes and text lines, in its own units.
const boxesOf = () => [...document.querySelectorAll('main .mermaid, main .graphviz')].filter((h) => h.querySelector('svg')).map((h) => {
  const svg = h.querySelector('svg');
  const m = svg.getScreenCTM();
  const at = (r) => ({ y0: (r.top - m.f) / m.d, y1: (r.bottom - m.f) / m.d });
  const kids = (sel) => [...svg.querySelectorAll(sel)].map((e) => at(e.getBoundingClientRect())).filter((r) => r.y1 > r.y0);
  return { boxes: kids('g.node rect, g.node ellipse, rect.task, g.node > g > path'), texts: kids('text, .edgeLabel foreignObject, .nodeLabel'), scale: m.d,
    name: (h.textContent.match(/step01|nine01|bar01|has01|dot01/) || [''])[0] };
});
const printed = () => {
  const box = (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, r: r.right, b: r.bottom }; };
  const main = box(document.querySelector('main'));
  const host = (h) => ({
    name: (h.textContent.match(/step\d\d|nine\d\d|bar\d\d|has\d\d|dot\d\d|clk[A-D]/) || [''])[0].replace(/\d+$/, ''),
    pieces: [...h.querySelectorAll('.print-piece svg')].map((s) => ({ ...box(s), vb: s.getAttribute('viewBox').split(/[\s,]+/).map(Number), next: s.closest('.print-piece-next') !== null })),
    notes: [...h.querySelectorAll('.print-next')].map((n) => { const range = document.createRange(); range.selectNodeContents(n); const r = range.getBoundingClientRect();
      return { t: n.textContent, mid: (r.left + r.right) / 2, y: r.top, size: parseFloat(getComputedStyle(n).fontSize), ink: getComputedStyle(n).color.match(/\d+/g).map(Number) }; }),
    rows: [...h.querySelectorAll('.print-wave-row > svg')].map((s) => {
      const view = s.querySelector('svg');
      const v = box(view);
      return { ...box(s), scale: s.getScreenCTM().a, from: view.viewBox.baseVal.x, cycles: view.viewBox.baseVal.width / 40, view: v,
        font: parseFloat(getComputedStyle(s.querySelector('g[id^="wavelane_"] > text')).fontSize),
        texts: [...s.querySelectorAll('text')].map((t) => ({ t: t.textContent, ...box(t) })) };
    }),
    svg: h.querySelector('svg') ? box(h.querySelector('svg')) : null,
  });
  return { main, hosts: [...document.querySelectorAll('main .mermaid, main .graphviz, main [id^="WaveDrom_Display_"], main .wavedrom-diagram')].map(host).filter((h) => h.name), imgs: [...document.querySelectorAll('main img')].map((i) => ({ ...box(i), nw: i.naturalWidth, nh: i.naturalHeight })) };
};
const PAGE = 257 / 25.4 * 96;   // A4 between the margins, px

async function paperInPage(browser, file, what) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1300, height: 900 });
  await page.goto('file://' + file, { waitUntil: 'load' });
  await settle(1500);
  assert.strictEqual(await page.evaluate(() => document.querySelectorAll('.print-piece, .print-wave-row, .print-next').length), 0, what + ': nothing of it on the screen');
  const before = await page.evaluate(mainOf);
  const shape = await page.evaluate(boxesOf);
  await page.emulateMediaType('print');
  await page.setViewport({ width: 794, height: 1123 });
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  const p = await page.evaluate(printed);
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await page.emulateMediaType(null);
  await page.setViewport({ width: 1300, height: 900 });
  // The theme runtime recolours the engines' drawings again in idle time.
  let after = await page.evaluate(mainOf);
  for (const t = Date.now() + 5000; after !== before && Date.now() < t;) { await settle(100); after = await page.evaluate(mainOf); }
  let k = 0;
  while (k < before.length && before[k] === after[k]) k++;
  assert.ok(before === after, what + ': after a print the page is as it was; first difference: ' + before.slice(k - 80, k + 80) + ' / ' + after.slice(k - 80, k + 80));
  await page.close();

  const host = (n) => { const h = p.hosts.filter((x) => x.name === n); assert.strictEqual(h.length, 1, what + ': one ' + n); return h[0]; };
  const shapeOf = (n) => shape.filter((s) => s.name.startsWith(n))[0];
  // Cut in the gaps, at the size it has, with a pale centred line under each cut.
  for (const [n, note] of [['step', '（圖 1 接下頁）'], ['bar', '（接下頁）'], ['has', '（接下頁）'], ['dot', '（接下頁）']]) {
    const h = host(n);
    const s = shapeOf(n);
    const at = what + ' ' + n;
    assert.ok(h.pieces.length >= 2, at + ': cut into ' + h.pieces.length);
    assert.ok(s.boxes.length > 5 && s.texts.length > 5, 'guard: ' + at + ' has boxes and text');
    h.pieces.forEach((q, i) => {
      near(q.w / q.vb[2], h.pieces[0].w / h.pieces[0].vb[2], 0.005, at + ': one scale');
      assert.ok(q.h <= PAGE, at + ': piece ' + i + ' fits a page: ' + q.h);
      assert.strictEqual(q.next, i > 0, at + ': piece ' + i + ' starts a page');
      if (!i) return;
      const cut = q.vb[1];
      near(h.pieces[i - 1].vb[1] + h.pieces[i - 1].vb[3], cut, 0.01, at + ': nothing lost or printed twice at the cut');
      for (const b of [...s.boxes, ...s.texts]) assert.ok(cut <= b.y0 + 0.3 || cut >= b.y1 - 0.3, at + ': the cut at ' + cut + ' goes through ' + JSON.stringify(b));
      // The line from the table above ends in a crow's foot with a circle, 35 units long.
      if (n === 'has') { const below = Math.min(...s.boxes.filter((b) => b.y0 >= cut).map((b) => b.y0)); assert.ok(below - cut > 33, at + ': the crow\'s foot is whole: ' + (below - cut)); }
    });
    assert.deepStrictEqual(h.notes.map((x) => x.t), h.pieces.slice(1).map(() => note), at + ': a line under each cut, none under the last piece');
    h.notes.forEach((x, i) => {
      const q = h.pieces[i];
      near(x.mid, p.main.x + p.main.w / 2, 2, at + ': the line is centred');
      assert.ok(x.y >= q.b - 1 && x.y < q.b + 30, at + ': right under the piece ' + x.y + ' / ' + q.b);
      assert.ok(x.size < 14 && Math.min(...x.ink) > 80, at + ': small and pale ' + JSON.stringify(x));
    });
  }
  near(host('step').pieces[0].w / host('step').pieces[0].vb[2], 1, 0.01, what + ': a cut diagram keeps its type size');
  // Ten steps are readable on one page: one drawing, smaller, not under 6pt.
  const nine = host('nine');
  assert.strictEqual(nine.pieces.length, 0, what + ': ten steps are not cut');
  const nineBoxes = shapeOf('nine').boxes;
  const units = Math.max(...nineBoxes.map((b) => b.y1)) - Math.min(...nineBoxes.map((b) => b.y0));
  assert.ok(units > PAGE - 60, 'guard: ten steps are taller than the room: ' + units);
  assert.ok(nine.svg.h < PAGE && nine.svg.h > PAGE * 0.7, what + ': shrunk to the page: ' + nine.svg.h);

  // The folded waveform.
  const many = host('clkA');
  assert.ok(many.rows.length >= 3, what + ': folded into ' + many.rows.length);
  let c = 0;
  many.rows.forEach((r, i) => {
    const at = what + ' row ' + i;
    near(r.from / 40, c, 0.01, at + ' starts where the last one ended');
    near(r.cycles, Math.round(r.cycles), 0.02, at + ' ends on a cycle');
    c += Math.round(r.cycles);
    near(r.font * r.scale * 0.75, 8, 0.1, at + ': 8pt');
    assert.ok(r.r <= p.main.r + 1 && r.x >= p.main.x - 1, at + ' fits the paper');
    assert.ok(!i || r.y >= many.rows[i - 1].b - 1, at + ' is under the one before');
    for (const name of ['clkA', 'reqA', 'busA', 'grpA']) {
      const t = r.texts.filter((x) => x.t === name);
      assert.strictEqual(t.length, 1, at + ' repeats ' + name);
      assert.ok(t[0].r <= r.view.x + 1, at + ': ' + name + ' is left of the wave');
      const first = many.rows[0].texts.filter((x) => x.t === name)[0];
      near(t[0].x, first.x, 0.5, at + ': ' + name + ' in one column');
    }
    const pay = r.texts.filter((x) => x.t === 'PAYLOAD');
    assert.strictEqual(pay.length, 1, at + ': the bus says what it carries');
    assert.ok(pay[0].x >= r.view.x && pay[0].r <= r.view.r, at + ': all of the label shows');
  });
  assert.strictEqual(c, 60, what + ': every cycle is there');
  // Folds go between the arrows; an arrow that no fold can miss keeps the drawing whole.
  const arrows = host('clkB');
  assert.ok(arrows.rows.length >= 3, what + ': the waveform with two arrows is folded');
  for (const s of [[2, 18], [30, 42]]) {
    const row = arrows.rows.filter((r) => r.from / 40 <= s[0] && r.from / 40 + r.cycles >= s[1]);
    assert.strictEqual(row.length, 1, what + ': an arrow from cycle ' + s + ' is in one row: ' + arrows.rows.map((r) => r.from / 40));
  }
  const crossed = host('clkC');
  assert.strictEqual(crossed.rows.length, 0, what + ': not folded through an arrow');
  assert.ok(crossed.svg.w <= p.main.w + 1, what + ': shrunk to the paper as before');
  assert.strictEqual(host('clkD').rows.length, 0, what + ': a waveform that fits is left alone');
  for (const i of p.imgs) near(i.w / i.h, i.nw / i.nh, 0.01, what + ': a picture in its own proportions');
  const [long, tall] = p.imgs;
  near(long.h, 2600, 1, what + ': a picture that would shrink to under half keeps its size');
  assert.ok(tall.h <= PAGE && tall.h > 800, what + ': one that need not is whole on one page: ' + tall.h);
  console.log('diagram-page: ' + what + ' laid out for paper, and put back — OK');
}

function paperPdf(pdf) {
  const pages = pdfWords(pdf);
  const one = (t) => { const w = find(pages, t); assert.strictEqual(w.length, 1, 'PDF: ' + t + ' once: ' + JSON.stringify(w)); return w[0]; };
  // Everything of the cut diagrams once, in reading order, inside the margins.
  const inOrder = (list) => list.map(one).reduce((a, b) => {
    assert.ok(b.page > a.page || (b.page === a.page && b.y0 > a.y0), 'PDF: ' + b.t + ' after ' + a.t);
    return b;
  });
  const flow = Array.from({ length: 22 }, (_, i) => 'step' + pad2(i + 1));
  const last = inOrder(flow.flatMap((s, i) => (i < 21 ? [s, 'edge' + pad2(i + 1)] : [s])));
  inOrder(Array.from({ length: 31 }, (_, i) => 'dot' + pad2(i)));
  inOrder(Array.from({ length: 70 }, (_, i) => 'bar' + pad2(i)));
  const cap = one('capFLOW');
  assert.ok(cap.page === last.page && cap.y0 > last.y1, 'PDF: the caption is under the last piece');
  const flowPages = [...new Set(flow.map((s) => one(s).page))];
  assert.ok(flowPages.length >= 3, 'PDF: the flow takes pages ' + flowPages);
  for (const n of flowPages.slice(0, -1)) {
    const own = pages[n - 1].filter((w) => /^(step|edge)\d\d$/.test(w.t));
    const low = Math.max(...own.map((w) => w.y1));
    const size = own[0].y1 - own[0].y0;
    const under = pages[n - 1].filter((w) => w.y0 >= low - 1 && w.y1 < 785);   // 785: the footer
    assert.ok(under.length > 0, 'PDF page ' + n + ': a line under the cut');
    near((Math.min(...under.map((w) => w.x0)) + Math.max(...under.map((w) => w.x1))) / 2, 297.6, 6, 'PDF page ' + n + ': centred');
    assert.ok(under.every((w) => w.y1 - w.y0 < size * 1.3 && w.y0 - low < 60), 'PDF page ' + n + ': small, right there ' + JSON.stringify(under));
  }
  const nine = Array.from({ length: 10 }, (_, i) => one('nine' + pad2(i + 1)));
  assert.deepStrictEqual([...new Set([...nine, one('capNINE')].map((w) => w.page))].length, 1, 'PDF: ten steps and their caption on one page');
  one('TALLBOX');

  // The waveform: rows with the text, names in one column, numbers going on.
  const names = find(pages, 'clkA');
  assert.ok(names.length >= 3, 'PDF: ' + names.length + ' rows');
  names.forEach((w) => near(w.x0, names[0].x0, 0.3, 'PDF: names in one column'));
  assert.strictEqual(find(pages, 'PAYLOAD').length, names.length, 'PDF: the bus label in every row');
  const after = (a, b, what) => assert.ok(b.page > a.page || (b.page === a.page && b.y0 >= a.y0 - 0.5), 'PDF: ' + what);
  const [head, foot] = ['HEADTXT', 'FOOTTXT'].map(one);
  after(one('beforeWAVE'), head, 'the head text over the rows');
  after(head, names[0], 'the head text over the first row');
  after(names[names.length - 1], foot, 'the foot text under the last row');
  after(foot, one('capMANY'), 'the caption at the end');
  const zone = (w) => (w.page > head.page || (w.page === head.page && w.y0 >= head.y0 - 1)) && (w.page < one('capMANY').page || (w.page === one('capMANY').page && w.y0 < one('capMANY').y0));
  const nums = pages.flatMap((p, i) => p.map((w) => ({ ...w, page: i + 1 }))).filter((w) => /^\d+$/.test(w.t) && w.y1 < 785 && zone(w)).map((w) => ({ n: Number(w.t), ...w }));
  for (const [from, what] of [[0, 'head'], [100, 'foot']]) {
    const got = nums.filter((w) => (from ? w.n >= 100 : w.n < 100));
    const sorted = [...got].sort((a, b) => a.n - b.n);
    assert.ok(sorted.length >= 60 && sorted[0].n === from, 'PDF: the ' + what + ' numbers start at ' + from);
    sorted.forEach((w, i) => {
      assert.strictEqual(w.n, from + i, 'PDF: the ' + what + ' numbers go on, each once');
      if (!i) return;
      const a = sorted[i - 1];
      assert.ok((Math.abs(w.y0 - a.y0) < 1 && w.x0 > a.x0) || w.page > a.page || w.y0 > a.y1, 'PDF: ' + what + ' number ' + w.n + ' is right of or below the one before');
    });
  }
  ['arrONE', 'arrTWO', 'arrALL'].forEach(one);
  assert.strictEqual(find(pages, 'clkC').length, 1, 'PDF: the waveform an arrow crosses is one drawing');
  for (const w of pages.flat()) assert.ok(w.x0 > 41 && w.x1 < 554.5, 'PDF: inside the margins: ' + JSON.stringify(w));
  console.log('diagram-page: the printed PDF: tall diagrams over pages, wide waveforms in rows — OK');
}

// ── 4. what the review of the first version found ──────────────────────────
const CLASS = [['<|--', 'top'], ['--|>', 'low'], ['*--', 'top'], ['--*', 'low'], ['o--', 'top']];
const NODES = Array.from({ length: 15 }, (_, i) => i + 10);
const LONG = 'A very long label that says a lot of things';
const HUGE = 'words ' + 'and more words '.repeat(16) + 'END';
const LABELS = { signal: [{ name: 'clkL', wave: dots('p', 60) },
  { name: 'busL', wave: dots('x3', 22) + dots('4', 6) + dots('5', 32), data: [LONG, 'mid', HUGE] },
  { name: 'halfL', phase: 0.5, wave: '=....'.repeat(12), data: NODES.slice(0, 12).map((i) => 'VAL_' + i) }] };
const REVIEW_MD = '# Review\n\n' +
  NODES.map((n) => fence('mermaid', 'flowchart TD\n' + seq(n - 1, (i) => ' a' + i + '[w' + n + 'x' + i + '] --> a' + (i + 1) + '[w' + n + 'x' + (i + 1) + ']\n')) + '圖 ' + n + '：capt' + n + '\n\n').join('') +
  CLASS.map(([op], k) => fence('mermaid', 'classDiagram\n' + seq(17, (i) => '  C' + k + 'n' + i + ' ' + op + ' C' + k + 'n' + (i + 1) + '\n'))).join('') +
  fence('wavedrom', JSON.stringify(LABELS)) +
  '<table><tr><th>A</th><th>B</th></tr><tr><td>left</td><td>\n\n' + fence('mermaid', 'flowchart TD\n' + seq(24, (i) => ' a' + i + '[tbl' + i + '] --> a' + (i + 1) + '[tbl' + (i + 1) + ']\n')) +
  '</td></tr></table>\n\n## afterTABLE\n\nparaTABLE\n\n' +
  '| P | Q |\n|---|---|\n| cellP | ![p](tall.png) |\n\n## afterCELL\n';

async function reviewInPage(browser, file) {
  const page = await browser.newPage();
  await page.setViewport({ width: 794, height: 1123 });
  await page.goto('file://' + file, { waitUntil: 'load' });
  await settle(1500);
  const shape = await page.evaluate(() => [...document.querySelectorAll('main > .mermaid, main .diagram-scroll')].filter((h) => h.querySelector('svg') && !h.closest('table')).map((h) => {
    const svg = h.querySelector('svg');
    const m = svg.getScreenCTM();
    return { name: (/w\d+x|C\dn/.exec(h.textContent) || [''])[0], boxes: [...svg.querySelectorAll('g.node')].map((e) => e.getBoundingClientRect()).map((r) => ({ y0: (r.top - m.f) / m.d, y1: (r.bottom - m.f) / m.d })) };
  }).filter((s) => s.name));
  await page.emulateMediaType('print');
  const cuts = await page.evaluate(() => {
    window.dispatchEvent(new Event('beforeprint'));
    return [...document.querySelectorAll('main .mermaid, main .diagram-scroll')].map((h) => ({ name: (/w\d+x|C\dn/.exec(h.textContent) || [''])[0],
      at: [...h.querySelectorAll('.print-piece > svg')].slice(1).map((s) => s.viewBox.baseVal.y) }));
  });
  const rows = await page.evaluate(() => [...document.querySelectorAll('.print-wave-row > svg')].map((s) => {
    const v = s.querySelector('svg');
    const m = v.getScreenCTM();
    const lane = [...v.querySelectorAll('g[id^="wavelane_draw_"]')];
    return { from: v.viewBox.baseVal.x / 40, to: (v.viewBox.baseVal.x + v.viewBox.baseVal.width) / 40,
      texts: lane.map((g) => [...g.querySelectorAll('text')].map((t) => { const r = t.getBoundingClientRect(); return { t: t.textContent, x0: (r.left - m.e) / m.a / 40, x1: (r.right - m.e) / m.a / 40 }; })) };
  }));
  await page.close();
  for (const n of NODES) {
    const boxes = shape.filter((s) => s.name === 'w' + n + 'x')[0].boxes;
    const { at } = cuts.filter((c) => c.name === 'w' + n + 'x')[0];
    assert.strictEqual(boxes.length, n, 'guard: ' + n + ' boxes');
    for (const y of at) assert.ok(boxes.some((b) => b.y0 > y), n + ' nodes: nothing is left under the cut at ' + y);
  }
  // A class diagram's triangle or diamond stands 18 units off its box, beyond the end of the line.
  CLASS.forEach(([op, side], k) => {
    const boxes = shape.filter((s) => s.name === 'C' + k + 'n')[0].boxes;
    const { at } = cuts.filter((c) => c.name === 'C' + k + 'n')[0];
    assert.ok(at.length >= 1, 'guard: ' + op + ' is cut');
    for (const y of at) {
      const gap = side === 'top' ? y - Math.max(...boxes.filter((b) => b.y1 <= y).map((b) => b.y1)) : Math.min(...boxes.filter((b) => b.y0 >= y).map((b) => b.y0)) - y;
      assert.ok(gap > 16, op + ': the head at its ' + side + ' box is whole: ' + gap);
    }
  });
  // Every label inside its own stretch of bus, and of the row.
  assert.ok(rows.length >= 3, 'guard: the waveform is folded');
  const stretch = { [LONG]: [1, 22], mid: [22, 28], [HUGE]: [28, 60] };
  const seen = {};
  rows.forEach((r, i) => {
    r.texts[1].forEach((t) => {
      const name = Object.keys(stretch).filter((k) => k === t.t || (t.t.endsWith('…') && k.startsWith(t.t.slice(0, -1))))[0];
      assert.ok(name, 'a label of the author\'s: ' + t.t);
      const [x0, x1] = stretch[name];
      assert.ok(t.x0 >= Math.max(x0, r.from) && t.x1 <= Math.min(x1, r.to) + 0.15, 'row ' + i + ': 「' + t.t + '」 ' + t.x0 + '–' + t.x1 + ' stays in ' + [x0, x1] + ' of row ' + [r.from, r.to]);
      (seen[name] = seen[name] || []).push(t.t);
    });
    r.texts[2].forEach((t, k, all) => { assert.ok(!k || t.x0 > all[k - 1].x1, 'row ' + i + ': values side by side'); });
  });
  assert.ok(seen[LONG].includes(LONG), 'a label is whole where it has room');
  assert.ok(seen[HUGE].length === 1 && seen[HUGE][0].length > 20 && seen[HUGE][0].endsWith('…'), 'one that fits no row is shortened, once: ' + seen[HUGE]);
  for (const v of LABELS.signal[2].data) assert.strictEqual(rows.flatMap((r) => r.texts[2]).filter((t) => t.t === v).length, 1, v + ' once');
  console.log('diagram-page: no empty last page, whole class arrows, labels in their stretch — OK');
}
function reviewPdf(pdf) {
  const pages = pdfWords(pdf);
  for (const n of NODES) {
    const [cap] = pages.flatMap((p, i) => p.filter((w) => w.t.endsWith('capt' + n)).map((w) => ({ ...w, page: i + 1 })));   // 「圖 N：」 may be in the same word
    assert.ok(cap, 'PDF: caption ' + n);
    const last = find(pages, 'w' + n + 'x' + (n - 1));
    assert.strictEqual(last.length, 1, 'PDF: the last box of ' + n + ' once');
    assert.ok(last[0].page === cap.page && last[0].y1 < cap.y0, 'PDF: ' + n + ' nodes: the last box is over the caption, on its page');
  }
  const cells = Array.from({ length: 25 }, (_, i) => find(pages, 'tbl' + i));
  assert.ok(cells.every((c) => c.length === 1 && c[0].page === cells[0][0].page), 'PDF: a tall diagram in a table is whole, on one page');
  const [head] = find(pages, 'afterTABLE');
  const low = cells[24][0];
  assert.ok(head.page > low.page || head.y0 > low.y1, 'PDF: what follows the table is below it');
  const [p] = find(pages, 'cellP');
  const [next] = find(pages, 'afterCELL');
  assert.ok(next.page === p.page + 1 || (next.page === p.page && next.y0 - p.y0 > 400), 'PDF: a tall picture in a table keeps its place: ' + JSON.stringify([p, next]));
  console.log('diagram-page: the review\'s documents, printed — OK');
}
// The script is for pages that print a drawing or a picture, not for the svg of a
// heading's button or a callout's icon.
async function weightChecks() {
  const has = async (md) => { const r = await renderMarkdown(md, path.join(tmp, 'x.md'), {}); return /<script data-md2doc-diagram-page/.test(r.html || r); };
  for (const md of ['# T\n\n## S\n\ntext\n', '# T\n\n> [!NOTE]\n> n\n\n> [!WARNING]\n> w\n', '# T\n\n`<img src=x>` and\n\n```html\n<svg><img class="mermaid"></svg>\n```\n']) {
    assert.strictEqual(await has(md), false, 'no print script for ' + JSON.stringify(md));
  }
  const small = { mermaid: 'flowchart LR\n A-->B', dot: 'digraph { a -> b }', wavedrom: '{ signal: [{ name: "a", wave: "01" }] }' };
  for (const md of [...Object.keys(small).map((k) => fence(k, small[k])), '![p](tall.png)\n', '<svg width="9" height="9"><rect width="9" height="9"/></svg>\n']) {
    assert.strictEqual(await has('# T\n\n' + md), true, 'the print script for ' + JSON.stringify(md));
  }
  console.log('diagram-page: only a page with a drawing carries the print script — OK');
}

(async () => {
  pureChecks();
  fs.writeFileSync(path.join(tmp, 'box.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="2600" viewBox="0 0 300 2600">' +
    '<rect x="1" y="1" width="298" height="2598" fill="none" stroke="#000"/><text x="150" y="960" font-size="12" text-anchor="middle">TALLBOX</text></svg>');
  fs.writeFileSync(path.join(tmp, 'tall.png'), greyPng(200, 1600));
  const outDir = path.join(tmp, 'out') + path.sep;
  fs.mkdirSync(outDir);
  fs.writeFileSync(path.join(tmp, 'broken.md'), BROKEN_MD, 'utf8');
  fs.writeFileSync(path.join(tmp, 'paper.md'), PAPER_MD, 'utf8');
  fs.writeFileSync(path.join(tmp, 'review.md'), REVIEW_MD, 'utf8');
  await weightChecks();
  const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] });
  try {
    await Promise.all(['broken', 'paper', 'review'].map((n) => runCli([path.join(tmp, n + '.md'), '--html', '--pdf', '--out', outDir])));
    await boxChecks(browser, outDir);
    await paperInPage(browser, path.join(outDir, 'paper.html'), 'reader');
    const edit = path.join(outDir, 'paper-edit.html');
    fs.writeFileSync(edit, (await renderMarkdown(PAPER_MD, path.join(tmp, 'paper.md'), { editMode: true })).html, 'utf8');
    await paperInPage(browser, edit, 'edit page');
    paperPdf(path.join(outDir, 'paper.pdf'));
    await reviewInPage(browser, path.join(outDir, 'review.html'));
    reviewPdf(path.join(outDir, 'review.pdf'));
  } finally {
    await browser.close();
    if (!process.env.MD2DOC_KEEP) fs.rmSync(tmp, { recursive: true, force: true }); else console.log(tmp);
  }
  console.log('diagram-page.test.js OK');
})().catch((e) => { console.error(e); process.exit(1); });
