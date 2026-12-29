'use strict';

// Visio .vsdx references: pages by name / universal name / number, one page or
// all of them, background pages, embedded pictures, and what a reader sees when
// a file cannot be drawn. The files are built from text (test/tools/make-vsdx.js).

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const V = require('../lib/vsdx.js');
const D = require('../lib/drawio.js');
const { renderMarkdown } = require('../lib/md2doc.js');
const { makeVsdx, zip } = require('./tools/make-vsdx.js');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8Dwn4EIAAAy9wH/vGzsjQAAAABJRU5ErkJggg==', 'base64');

// The smallest EMF with a picture in it: header, one rectangle, end.
function tinyEmf() {
  const h = Buffer.alloc(88);
  h.writeUInt32LE(1, 0); h.writeUInt32LE(88, 4);
  [0, 0, 100, 100].forEach((v, i) => h.writeInt32LE(v, 8 + i * 4));
  [0, 0, 2540, 2540].forEach((v, i) => h.writeInt32LE(v, 24 + i * 4));
  h.writeUInt32LE(0x464d4520, 40); h.writeUInt32LE(0x10000, 44);
  h.writeUInt32LE(132, 48); h.writeUInt32LE(3, 52); h.writeUInt16LE(1, 56);
  h.writeUInt32LE(1000, 72); h.writeUInt32LE(1000, 76); h.writeUInt32LE(300, 80); h.writeUInt32LE(300, 84);
  const r = Buffer.alloc(24);
  r.writeUInt32LE(43, 0); r.writeUInt32LE(24, 4);
  [10, 10, 90, 90].forEach((v, i) => r.writeInt32LE(v, 8 + i * 4));
  const e = Buffer.alloc(20);
  e.writeUInt32LE(14, 0); e.writeUInt32LE(20, 4); e.writeUInt32LE(16, 12); e.writeUInt32LE(20, 16);
  return Buffer.concat([h, r, e]);
}

const PAGES = [
  { name: '頁-1', nameU: 'Page-1', text: 'ONE_BOX', backPage: 9 },
  { name: 'frame', text: 'BACK_BOX', background: true, id: 9 },
  { name: 'arch a', text: 'TWO_BOX' },
  { name: 'A & B', text: 'THREE_BOX', media: 'image1.emf', mediaBytes: tinyEmf() },
  { name: '1', text: 'FOUR_BOX', media: 'image2.png', mediaBytes: PNG },
];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-vsdx-'));
fs.mkdirSync(path.join(dir, 'assets', 'test x'), { recursive: true });
const file = path.join(dir, 'assets', 'test x', 'test.vsdx');
fs.writeFileSync(file, makeVsdx(PAGES));

// Renders `md`; { html, warnings, boxes: [{ shown, texts, names }] }.
async function render(md, opts) {
  const warnings = [];
  const orig = console.error;
  console.error = (...a) => warnings.push(a.join(' '));
  let out;
  try { out = await renderMarkdown(md, path.join(dir, 'doc.md'), opts || {}); } finally { console.error = orig; }
  const boxes = out.html.split('<div class="drawio" data-drawio-pages="').slice(1).map((b) => {
    const pages = b.split('<div class="drawio-page"').slice(1);
    return {
      names: JSON.parse(Buffer.from(b.slice(0, b.indexOf('"')), 'base64').toString('utf8')),
      shown: pages.findIndex((p) => !/^[^>]* hidden/.test(p)),
      texts: pages.map((p) => (p.match(/\b(?:ONE|BACK|TWO|THREE|FOUR)_BOX\b/g) || []).filter((t, i, a) => a.indexOf(t) === i)),
      raw: b,
    };
  });
  return { html: out.html, warnings, boxes, drawioRefs: out.drawioRefs };
}
const ref = (frag) => `![d](<assets/test x/test.vsdx${frag}>)\n\n`;

(async () => {
  // ── The zip and the page list, no browser ──
  for (const deflate of [true, false]) {
    const pages = V.pagesOf(V.readZip(makeVsdx(PAGES, { deflate })));
    assert.deepStrictEqual(pages.map((p) => p.name), ['頁-1', 'frame', 'arch a', 'A & B', '1']);
    assert.deepStrictEqual(pages.map((p) => p.background), [false, true, false, false, false]);
    assert.strictEqual(pages[0].nameU, 'Page-1');
  }
  // Visio writes single-quoted attributes when saved through COM.
  assert.deepStrictEqual(
    V.pagesOf(V.readZip(zip([['visio/document.xml', '<a/>'], ['visio/pages/pages.xml',
      "<Pages><Page ID='0' NameU='a' Name='It&#39;s &gt; &quot;x&quot;'/></Pages>"]]))).map((p) => p.name),
    ['It\'s > "x"']);
  assert.throws(() => V.readZip(Buffer.from('not a zip')), /not a \.vsdx/);
  assert.throws(() => V.readZip(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0])), /old \.vsd or a protected file/);
  assert.throws(() => V.readZip(fs.readFileSync(file).subarray(0, 400)), /not a \.vsdx/);
  assert.throws(() => V.pagesOf(V.readZip(zip([['word/document.xml', '<a/>']]))), /not a Visio drawing/);

  // ── findPage: name, then universal name, then number; raw, then decoded ──
  const list = V.pagesOf(V.readZip(fs.readFileSync(file))).filter((p) => !p.background);
  const at = (f) => { const r = D.findPage(list, f); return r.found ? r.index : null; };
  assert.deepStrictEqual(['', '頁-1', 'Page-1', 'arch a', 'arch%20a', 'A & B', 'A &amp; B', '%E9%A0%81-1', '2'].map(at),
    [0, 0, 0, 1, 1, 2, 2, 0, 1]);
  assert.strictEqual(at('1'), 3, 'a page called "1" wins over the first page');
  assert.deepStrictEqual(['frame', '5', '0', 'Arch A', '100%'].map(at), [null, null, null, null, null]);
  assert.deepStrictEqual(D.findPage(['100%25', '100%'], '100%25'), { index: 0, found: true }, 'as written first');
  assert.deepStrictEqual(D.pageNamesOf('<mxfile><diagram name="A &amp; B" id="x"/></mxfile>'), ['A & B']);

  // ── Every page: background page drawn under its user, never on its own ──
  const all = await render(ref(''));
  assert.deepStrictEqual(all.warnings, []);
  assert.deepStrictEqual(all.boxes[0].names, ['頁-1', 'arch a', 'A & B', '1']);
  assert.deepStrictEqual(all.boxes[0].texts, [['BACK_BOX', 'ONE_BOX'], ['TWO_BOX'], ['THREE_BOX'], ['FOUR_BOX']]);
  assert.strictEqual(all.boxes[0].shown, 0);
  assert.ok(all.html.includes('__md2docInitDrawioSheetBar'), 'several pages: the sheet bar');
  assert.deepStrictEqual(all.drawioRefs.map((r) => r.path), [fs.existsSync(file) && file], 'watched by the edit page');
  // The embedded pictures: the EMF turned into an SVG, not draw.io's
  // "no picture" icon (an Inkscape file), and the PNG as it is.
  const three = all.boxes[0].raw.split('<div class="drawio-page"')[3];
  const emf = Buffer.from(/xlink:href="data:image\/svg\+xml[^,]*,([^"]*)"/.exec(three)[1], 'base64').toString('utf8');
  assert.ok(/^<svg/.test(emf) && !/inkscape/i.test(emf), 'the EMF is drawn, got ' + emf.slice(0, 80));
  assert.ok(all.boxes[0].raw.includes('data:image/png;base64,' + PNG.toString('base64').slice(0, 40)));
  assert.ok(!/(?:href|src)="https?:/.test(all.boxes[0].raw), 'nothing in the drawing is loaded from the network');

  // ── One page: that page alone is in the output ──
  const one = await render(ref('#arch a') + ref('#2') + '![d](assets/test%20x/test.vsdx#arch%20a)\n');
  assert.deepStrictEqual(one.warnings, []);
  assert.deepStrictEqual(one.boxes.map((b) => [b.names, b.texts]), [1, 2, 3].map(() => [['arch a'], [['TWO_BOX']]]));
  assert.ok(!one.html.includes('ONE_BOX') && !one.html.includes('drawio-sheetbar'), 'no other page, no sheet bar');

  // ── No such page: page 1, and the pages there are ──
  const none = await render(ref('#Nope'));
  assert.deepStrictEqual(none.boxes[0].texts, [['BACK_BOX', 'ONE_BOX']]);
  assert.deepStrictEqual(none.warnings,
    ['[WARN] no page "Nope" in assets/test x/test.vsdx, showing page 1. Its pages: 1 頁-1, 2 arch a, 3 A & B, 4 1']);

  // ── A space without < > is not an image; the terminal says how to write it ──
  const bare = await render('![d](assets/test x/test.vsdx#arch a) and `![d](a b.vsdx)`\n');
  assert.strictEqual(bare.boxes.length, 0);
  assert.deepStrictEqual(bare.warnings,
    ['[WARN] a path with a space needs < > around it, shown as text: write (<assets/test x/test.vsdx#arch a>)']);

  // ── A file a program wrote and Visio has not saved: its field text is drawn
  // (draw.io's importer knows a field's row by IX only), and the terminal says
  // what to do. Only a page that is shown counts. ──
  fs.writeFileSync(path.join(dir, 'made.vsdx'), makeVsdx([
    { name: 'n', text: 'ONE_BOX', field: 'N' }, { name: 'ix', text: 'TWO_BOX', field: 'IX' },
    { name: 'loose', text: 'THREE_BOX', loose: 0 }, { name: 'placed', text: 'FOUR_BOX', loose: 3 },
  ]));
  const madeWarning = (names) => '[WARN] made.vsdx was written by a program and not saved by Visio since (' + names +
    '): lines or labels may be missing or misplaced. Open it in Visio and save it once';
  const made = await render('![d](made.vsdx)\n');
  assert.deepStrictEqual(made.boxes[0].texts, [['ONE_BOX'], ['TWO_BOX'], ['THREE_BOX'], ['FOUR_BOX']]);
  assert.deepStrictEqual(made.warnings, [madeWarning('n, loose')]);
  assert.deepStrictEqual((await render('![d](made.vsdx#ix)\n\n![d](made.vsdx#placed)\n')).warnings, []);

  // ── Files that cannot be drawn: a visible box, still watched ──
  fs.writeFileSync(path.join(dir, 'half.vsdx'), fs.readFileSync(file).subarray(0, 600));
  const half = await render('![d](half.vsdx)\n');
  assert.ok(half.html.includes('<div class="drawio drawio-failed"><p>Visio 圖無法渲染：'));
  assert.strictEqual(half.drawioRefs.length, 1, 'a half-saved file is watched, so it is drawn once it is whole');
  fs.writeFileSync(path.join(dir, 'old.vsd'), 'x');
  const old = await render('![d](old.vsd)\n\n![d](gone.vsdx)\n');
  assert.ok(/old Visio \.vsd cannot be drawn/.test(old.warnings[0]), old.warnings[0]);
  assert.ok(/diagram file not found/.test(old.warnings[1]), old.warnings[1]);

  // ── A bake reaches for nothing on the network ──
  {
    const browser = await require('../lib/chromium.js').launchChromium(require('puppeteer'));
    const loaded = [];
    const newPage = browser.newPage.bind(browser);
    browser.newPage = async () => {
      const page = await newPage();
      page.on('response', (r) => { if (/^https?:/.test(r.url())) loaded.push(r.url()); });
      return page;
    };
    try {
      const before = D.stats().viewerPageOpens;
      const a = await D.bakeVsdxSvg(fs.readFileSync(file), { browser });
      const b = await D.bakeVsdxSvg(fs.readFileSync(file), { browser });
      assert.deepStrictEqual(b, a, 'a reused importer page gives the same bytes');
      assert.strictEqual(D.stats().viewerPageOpens - before, 2, 'one importer page and one viewer page per browser');
    } finally { await browser.close(); }
    assert.deepStrictEqual(loaded, []);
  }

  // What the edit page's 分頁 menu writes leads back to the page it was picked for.
  for (const names of [['A', 'Clock Tree', 'A', ''], ['2', 'x'], ['P', 'P', '2'], ['2', ''], ['', '01', '1'], ['50% load', 'a > b', 'c\\d', ' lead', 'A &amp; B', '總覽', 'p#q']]) {
    const refs = D.pageRefsOf(names);
    refs.forEach((r, i) => {
      const f = D.findPage(names, r);
      assert.deepStrictEqual([f.found, f.index], [true, i], JSON.stringify([names[i], r]));
      assert.ok(!/[<>\\\n]/.test(r), r);
    });
  }
  assert.deepStrictEqual(D.pageRefsOf(['A', 'Clock Tree', 'A', '']), ['A', 'Clock Tree', '3', '4']);
  assert.deepStrictEqual(D.pageRefsOf(['P', 'P', '2']), ['P', '02', '2']);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('vsdx.test.js OK');
})().catch((e) => { console.error(e); process.exit(1); });
