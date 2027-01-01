#!/usr/bin/env node
'use strict';

// v3.23.0 (perf): the PDF and multi-format paths of the CLI.
//
// 1. A PDF is printed as soon as the page has loaded when every diagram was
//    drawn at render time (until v3.23.0 every PDF slept 2.5 s after load for
//    in-browser WaveDrom / Mermaid that no longer run). The proof is the PDF
//    the old pipeline prints: the same HTML loaded, 2.5 s of sleep, the same
//    page.pdf() options. Chromium's PDFs are the same bytes run to run apart
//    from the dates, the /ID and the tagged structure's DOM node numbers
//    (`(node00000747)`: they count the nodes the renderer process has made,
//    so they move with whatever else ran in that browser), so the two must be
//    equal with those blanked.
// 2. When the HTML still embeds an engine (here Mermaid, which the bake left
//    to the page), the wait is still paid (the run takes at least the 2.5 s)
//    and the PDF equals the one printed after the sleep. (Not asserted: that
//    a print at load would differ. Mermaid draws these two small diagrams
//    before the load event on this machine, so that guard would be a race.)
// 3. `--html --pdf` renders once and prints both, and they are the outputs
//    of two separate runs (`--out x.html`, `--out x.pdf`).

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const BIN = path.join(REPO, 'bin', 'md2doc.js');
const OLD_WAIT_MS = 2500;   // DIAGRAM_RENDER_WAIT_MS in lib/md2doc.js

function run(args, env) {
  const r = spawnSync(process.execPath, [BIN, ...args, '--no-open'],
    { cwd: REPO, encoding: 'utf8', env: { ...process.env, ...(env || {}) } });
  assert.strictEqual(r.status, 0, 'md2doc ' + args.join(' ') + ' exits 0\n' + r.stdout + r.stderr);
  return r;
}

// test/windows-bundle.test.js's normalisation, plus the DOM node numbers.
function pdfStable(buf) {
  return buf.toString('latin1')
    .replace(/\/(CreationDate|ModDate) \(D:[^)]*\)/g, '/$1 ()')
    .replace(/\/ID \[<[0-9a-fA-F]+> ?<[0-9a-fA-F]+>\]/g, '/ID []')
    .replace(/\(node\d+\)/g, '(node)');
}

// The pre-v3.23.0 print: load, sleep waitMs, page.pdf() with the CLI's options
// (since v3.26.0 those include the contents page printPdf() inserts and the
// footer, so the comparison is still about the wait alone).
async function printOld(browser, htmlPath, pdfPath, waitMs) {
  const { PRINT_EXTRAS_FN, pdfFooterTemplate, withPdfAuthor } = require('../lib/md2doc.js');
  const page = await browser.newPage();
  try {
    await page.goto('file://' + htmlPath, { waitUntil: 'load' });
    const extras = await page.evaluate(PRINT_EXTRAS_FN);
    await new Promise((r) => setTimeout(r, waitMs));
    const pdf = await page.pdf({
      format: 'A4', printBackground: true, outline: true, tagged: true,
      margin: { top: '20mm', bottom: '20mm', left: '15mm', right: '15mm' },
      displayHeaderFooter: true, headerTemplate: '<span></span>',
      footerTemplate: pdfFooterTemplate(extras.title, extras.version),
    });
    fs.writeFileSync(pdfPath, withPdfAuthor(pdf, extras.author));
  } finally {
    await page.close();
  }
  return fs.readFileSync(pdfPath);
}

// v3.26.0: pdftotext (poppler-utils; ci.yml installs it for this job) reads
// each page's text, pages separated by form feeds.
function pdfPages(pdfPath) {
  const r = spawnSync('pdftotext', ['-layout', pdfPath, '-'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, 'pdftotext runs (install poppler-utils): ' + (r.error ? r.error.message : r.stderr));
  return r.stdout.split('\f').filter((p, i, a) => i < a.length - 1 || p.trim())
    .map((p) => p.split('\n').map((l) => l.trim()).filter(Boolean));
}
function pdfInfo(pdfPath) {
  const r = spawnSync('pdfinfo', [pdfPath], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, 'pdfinfo runs: ' + r.stderr);
  const out = {};
  for (const l of r.stdout.split('\n')) { const m = /^([^:]+):\s*(.*)$/.exec(l); if (m) out[m[1]] = m[2]; }
  return out;
}

// v3.26.0 (12A / 13A / 14): the printed contents page, the footer, the
// document Title, and no page that ends with a heading.
async function pdfLayoutChecks(tmp) {
  // A spec long enough for many page breaks: sections whose bodies vary in
  // length so headings fall at every height of a page.
  const secs = [];
  const headingTexts = new Set();
  for (let i = 1; i <= 36; i++) {
    const h = 'Section ' + i + ' title';
    headingTexts.add(h);
    let body = '';
    const n = (i * 7) % 11 + 1;
    for (let k = 0; k < n; k++) body += 'Paragraph ' + i + '.' + k + ' ' + 'lorem ipsum dolor sit amet '.repeat(6) + '\n\n';
    secs.push('## ' + h + '\n\n' + body + (i % 4 === 0 ? '### Sub ' + i + ' detail\n\n' + body : ''));
    if (i % 4 === 0) headingTexts.add('Sub ' + i + ' detail');
  }
  const md = path.join(tmp, 'layout.md');
  // The title is ASCII on purpose: pdftotext reads glyphs back through each
  // font's own Unicode map, and the CI runner's CJK font gave 「Layout 格書」 for
  // 「Layout 規格書」 (the glyph drawn, 規 not extracted). CJK is checked below
  // where it does not go through glyph extraction (metadata, the template).
  fs.writeFileSync(md, '# Layout Spec\n\n**版本:** 2.1\n**作者:** Test\n\n' + secs.join('\n'), 'utf8');
  const pdf = path.join(tmp, 'layout.pdf');
  run([md, '--out', pdf]);
  const pages = pdfPages(pdf);
  const info = pdfInfo(pdf);
  assert.strictEqual(info.Title, 'Layout Spec', 'PDF Title metadata is the first H1');
  assert.ok(pages.length >= 8, 'guard: the fixture spans many pages, got ' + pages.length);
  const N = pages.length;
  // Footer: the last line of every page, "<title> · v<version>   n / N".
  pages.forEach((lines, i) => {
    const foot = lines[lines.length - 1];
    assert.ok(/^Layout Spec · v2\.1\s+(\d+)\s*\/\s*(\d+)$/.test(foot), 'page ' + (i + 1) + ' footer: ' + JSON.stringify(foot));
    const m = /(\d+)\s*\/\s*(\d+)$/.exec(foot);
    assert.deepStrictEqual([Number(m[1]), Number(m[2])], [i + 1, N], 'page ' + (i + 1) + ' numbering');
  });
  // Contents page: page 1 holds the title, the info block and 目錄 with every
  // H2 / H3 in order and no "#"; page 2 starts the body.
  // The contents rows start at the first 'Section 1 title' of page 1 (found by
  // its ASCII text, not by the 目錄 heading's glyphs; see the title note above).
  const p1 = pages[0];
  assert.ok(p1.indexOf('Section 1 title') > p1.indexOf('Layout Spec'), 'page 1 lists the contents after the title: ' + JSON.stringify(p1.slice(0, 8)));
  const tocLines = p1.slice(p1.indexOf('Section 1 title'), -1);
  const want = [];
  for (let i = 1; i <= 36; i++) { want.push('Section ' + i + ' title'); if (i % 4 === 0) want.push('Sub ' + i + ' detail'); }
  // A long contents list continues on the next page(s) before the body.
  let toc = tocLines.slice();
  let pi = 1;
  while (toc.length < want.length && pi < pages.length) { toc = toc.concat(pages[pi].slice(0, -1)); pi++; }
  assert.deepStrictEqual(toc.slice(0, want.length), want, 'contents rows: every heading, in order, without its # anchor');
  assert.ok(!toc.slice(0, want.length).some((l) => /#\s*$/.test(l)), 'no trailing # anchor text');
  assert.strictEqual(pages[pi][0], 'Section 1 title', 'the body starts on a new page after the contents');
  // Every contents link is a named destination the PDF defines.
  const raw = fs.readFileSync(pdf).toString('latin1');
  const dests = Array.from(raw.matchAll(/\/Subtype \/Link[\s\S]*?\/Dest (\/[^\s>\/]+)/g)).map((m) => m[1]);
  assert.ok(dests.length >= want.length, 'one link per contents row, got ' + dests.length);
  const destsObj = /\/Dests (\d+) 0 R/.exec(raw);
  assert.ok(destsObj, 'the PDF has a /Dests dictionary');
  const objAt = raw.indexOf('\n' + destsObj[1] + ' 0 obj');
  const destsBody = raw.slice(objAt, raw.indexOf('endobj', objAt));
  for (const d of dests) assert.ok(destsBody.includes(d + ' '), 'link destination ' + d + ' is defined');
  console.log('cli-pdf: contents page, ' + dests.length + ' links resolve, footer on ' + N + ' pages, Title — OK');
  // 12A: no page (the contents pages aside) ends with a heading.
  const orphans = [];
  pages.forEach((lines, i) => {
    if (i < pi) return;
    const last = lines[lines.length - 2];
    if (headingTexts.has(last)) orphans.push((i + 1) + ': ' + last);
  });
  assert.deepStrictEqual(orphans, [], 'no page ends with a heading');
  console.log('cli-pdf: no page ends with a heading (' + N + ' pages) — OK');

  // Fewer than 3 headings: no contents page; no version: the title alone.
  const small = path.join(tmp, 'small.md');
  fs.writeFileSync(small, '# Small\n\n## One\n\nText.\n\n## Two\n\nText.\n', 'utf8');
  const smallPdf = path.join(tmp, 'small.pdf');
  run([small, '--out', smallPdf]);
  const sp = pdfPages(smallPdf);
  assert.strictEqual(sp.length, 1, 'no contents page under 3 headings: one page');
  assert.strictEqual(sp[0].filter((l) => l === 'One').length, 1, 'no contents row: the heading appears once');
  assert.ok(/^Small\s+1\s*\/\s*1$/.test(sp[0][sp[0].length - 1]), 'footer without a version: ' + JSON.stringify(sp[0][sp[0].length - 1]));
  // No H1: the title is the file name.
  const noH1 = path.join(tmp, 'no-h1.md');
  fs.writeFileSync(noH1, 'Just text.\n', 'utf8');
  const noH1Pdf = path.join(tmp, 'no-h1.pdf');
  run([noH1, '--out', noH1Pdf]);
  assert.strictEqual(pdfInfo(noH1Pdf).Title, 'no-h1', 'no H1: Title is the file stem');
  // CJK: the Title metadata (no glyph extraction), and the footer template
  // itself (its CJK-capable font stack, the text escaped).
  const cjk = path.join(tmp, 'cjk.md');
  fs.writeFileSync(cjk, '# 規格書 <測試> & 1\n\n**版本:** v0.3\n\nText.\n', 'utf8');
  const cjkPdf = path.join(tmp, 'cjk.pdf');
  run([cjk, '--out', cjkPdf]);
  assert.strictEqual(pdfInfo(cjkPdf).Title, '規格書 <測試> & 1', 'CJK Title metadata, escaped into <title> and back (<測試> is not a tag name, so it stays text)');
  const { pdfFooterTemplate } = require('../lib/md2doc.js');
  const tpl = pdfFooterTemplate('規格書 <a> & "b"', 'v0.3');
  assert.ok(tpl.includes('規格書 &lt;a&gt; &amp; &quot;b&quot; · v0.3'), 'title escaped, one v: ' + tpl);
  assert.ok(/Microsoft JhengHei/.test(tpl) && /PingFang TC/.test(tpl) && /Noto Sans CJK TC/.test(tpl), 'CJK font stack');
  assert.ok(/color:#57606a/.test(tpl) && /font-size:8px/.test(tpl) && /class="pageNumber"/.test(tpl) && /class="totalPages"/.test(tpl));
  assert.ok(!pdfFooterTemplate('T', '').includes(' · v'), 'no version: no " · v"');
  console.log('cli-pdf: no contents under 3 headings, footer without version, stem title, CJK title and footer template — OK');

  // v3.28.0: a document whose 文件資訊 is YAML front matter. The footer's
  // version is the front matter's `version`; the contents page goes after the
  // grid (and after a bold-key grid under the same H1), never between them;
  // a front matter `title` names the PDF only when there is no H1.
  const fm = path.join(tmp, 'fm.md');
  fs.writeFileSync(fm, '---\nversion: 4.2\nauthor: FM Author\n---\n# FM Spec\n\n**Owner:** Bold Row\n**Team:** T\n\n' +
    '## Alpha\n\nA.\n\n## Bravo\n\nB.\n\n## Charlie\n\nC.\n', 'utf8');
  const fmPdf = path.join(tmp, 'fm.pdf');
  run([fm, '--out', fmPdf]);
  const fp = pdfPages(fmPdf);
  assert.ok(/^FM Spec · v4\.2\s+1\s*\/\s*\d+$/.test(fp[0][fp[0].length - 1]), 'front matter version in the footer: ' + JSON.stringify(fp[0][fp[0].length - 1]));
  const at = (t) => fp[0].findIndex((l) => l.indexOf(t) !== -1);
  assert.ok(at('FM Author') > at('FM Spec') && at('Bold Row') > at('FM Author') && at('Alpha') > at('Bold Row'),
    'title, front matter grid, bold-key grid, then the contents: ' + JSON.stringify(fp[0].slice(0, 12)));
  assert.ok(!fp[0].some((l) => /version: 4\.2|^---$/.test(l)), 'no raw front matter on the page');
  assert.strictEqual(pdfInfo(fmPdf).Author, 'FM Author', 'the Author property is the front matter\'s');
  const fmNoH1 = path.join(tmp, 'fm-no-h1.md');
  fs.writeFileSync(fmNoH1, '---\ntitle: FM Named\nversion: 1\n---\nText.\n', 'utf8');
  const fmNoH1Pdf = path.join(tmp, 'fm-no-h1.pdf');
  run([fmNoH1, '--out', fmNoH1Pdf]);
  assert.strictEqual(pdfInfo(fmNoH1Pdf).Title, 'FM Named', 'no H1: the front matter title names the PDF');
  assert.ok(!('Author' in pdfInfo(fmNoH1Pdf)), 'no author in the document: no Author property');
  // Chinese and two names; the --new template's placeholder is nobody's name.
  for (const [name, head, want] of [
    ['au-list', '---\nversion: 1\nauthor:\n  - 王小明\n  - Lee (RTL)\n---\n# T\n', '王小明, Lee (RTL)'],
    ['au-bold', '# T\n\n**版本:** 1\n**作者:** 陳\\\n**狀態:** 草稿\n', '陳'],
    ['au-flow', '---\nversion: 1\nauthor: [王, "Lee, J", null]\n---\n# T\n', '王, Lee, J'],
    ['au-null', '---\nversion: 1\nauthor: null\n---\n# T\n', undefined],
    ['au-tilde', '---\nversion: 1\nauthor: ~\n---\n# T\n', undefined],
    ['au-block', '---\nversion: 1\nauthor: |\n  王\n  李\n---\n# T\n', '王, 李'],
    ['au-fold', '---\nversion: 1\nauthor: >-\n  Lee\n  Junior\n---\n# T\n', 'Lee Junior'],
    ['au-br', '# T\n\n**版本:** 1\n**作者:** 王<br>李\n', '王, 李'],
    ['au-tpl', '# T\n\n**版本:** 1\n**作者:** <姓名>\n', undefined],
  ]) {
    fs.writeFileSync(path.join(tmp, name + '.md'), head + '\nText.\n', 'utf8');
    run([path.join(tmp, name + '.md'), '--out', path.join(tmp, name + '.pdf')]);
    const got = pdfInfo(path.join(tmp, name + '.pdf'));
    assert.deepStrictEqual([got.Title, got.Author, got.Pages, got.Tagged], ['T', want, '1', 'yes'], name);
  }
  console.log('cli-pdf: front matter version in the footer, contents after both info grids, front matter title — OK');
}

// The PDF's document outline (bookmarks), read straight from the file:
// Chromium (Skia) writes the outline items as plain, uncompressed objects,
// `<</Title (…) /Dest […] /Parent n 0 R /First … /Next …>>`. A title is a
// literal string, or `<FEFF…>` UTF-16BE hex when it holds non-Latin-1
// characters. Returns [{ title, level }] in document order (level 1 = top).
function pdfOutline(pdfPath) {
  const src = fs.readFileSync(pdfPath).toString('latin1');
  const objs = new Map();
  const re = /(\d+) 0 obj\s*<<([\s\S]*?)>>\s*endobj/g;
  let m;
  while ((m = re.exec(src))) objs.set(Number(m[1]), m[2]);
  const ref = (body, key) => { const r = new RegExp('/' + key + ' (\\d+) 0 R').exec(body); return r ? Number(r[1]) : null; };
  const str = (body) => {
    let r = /\/Title <([0-9A-Fa-f]*)>/.exec(body);
    if (r) {
      const hex = r[1].replace(/^FEFF/i, '');
      let out = '';
      for (let i = 0; i + 4 <= hex.length; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
      return out;
    }
    r = /\/Title \(((?:\\.|[^\\)])*)\)/.exec(body);
    if (!r) return null;
    return r[1].replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (x, c) =>
      /^[0-7]/.test(c) ? String.fromCharCode(parseInt(c, 8)) : ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[c] || c));
  };
  const root = [...objs.values()].find((b) => /\/Type \/Outlines\b/.test(b));
  assert.ok(root, 'the PDF has a document outline (/Type /Outlines)');
  const items = [];
  const walk = (id, level) => {
    for (let n = id, guard = 0; n != null && guard < 10000; n = ref(objs.get(n), 'Next'), guard++) {
      const body = objs.get(n);
      items.push({ title: str(body), level });
      const first = ref(body, 'First');
      if (first != null) walk(first, level + 1);
    }
  };
  walk(ref(root, 'First'), 1);
  return items;
}

// What a tagged PDF says about itself: pdfinfo's Tagged line, and the
// structure elements `pdfinfo -struct` lists (one per line, indented).
function pdfStructTypes(pdfPath) {
  const r = spawnSync('pdfinfo', ['-struct', pdfPath], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, 'pdfinfo -struct runs: ' + r.stderr);
  return r.stdout.split('\n').map((l) => l.trim().split(/[\s:]/)[0]).filter(Boolean);
}

// v3.51.0: a reference is a link in the PDF too, and it leads to the figure
// itself, not to the caption under it (a viewer puts the target at its top
// edge). The words of a caption are 13px, a picture above it more than 40pt.
function pdfReferenceChecks(tmp) {
  const md = path.join(tmp, 'refs.md');
  const pic = '```dot\ndigraph { a -> b }\n```\n\n';
  fs.writeFileSync(md, '# T\n\n[圖 1](#fig-狀態) [圖 2](#fig-b) [表 1](#tbl-a) [x](#fig-gone)\n\n' + pic + '<a id="fig-狀態"></a>圖 1：Alpha\n\n' +
    '```wavedrom\n{ signal: [{ name: "clk", wave: "p..." }] }\n```\n\n<a id="fig-b"></a>圖 2：Bravo\n\n<a id="tbl-a"></a>表 1：Charlie\n\n| A |\n|---|\n| 1 |\n', 'utf8');
  const pdf = path.join(tmp, 'refs.pdf');
  const said = run([md, '--out', pdf]).stderr.split('\n').filter((l) => /^\[WARN\]/.test(l));
  assert.deepStrictEqual(said, ['[WARN] line 3: [x](#fig-gone) leads nowhere: nothing in this file has that id']);
  const r = spawnSync('pdfinfo', ['-dests', pdf], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, 'pdfinfo -dests runs: ' + r.stderr);
  // Chromium counts a target's place without the page's top margin (20mm).
  const y = {};
  for (const m of r.stdout.matchAll(/XYZ\s+\S+\s+(\d+)\s+\S+\s*\]\s+"([^"]+)"/g)) y[decodeURIComponent(m[2])] = Number(m[1]) - 57;
  const bbox = spawnSync('pdftotext', ['-bbox', pdf, '-'], { encoding: 'utf8' }).stdout;
  const page = Number(/<page [^>]*height="([\d.]+)"/.exec(bbox)[1]);
  const words = [...bbox.matchAll(/yMin="([\d.]+)"[^>]*>([^<]*)</g)].map((m) => ({ y: page - Number(m[1]), t: m[2] }));
  const topOf = (t) => words.filter((w) => w.t.includes(t)).pop().y;
  assert.ok(y['fig-狀態'] > topOf('Alpha') + 40 && y['fig-b'] > topOf('Bravo') + 15, 'above the pictures: ' + JSON.stringify([y, topOf('Alpha'), topOf('Bravo')]));
  assert.ok(Math.abs(y['tbl-a'] - topOf('Charlie')) < 12, 'at the table\'s caption: ' + JSON.stringify([y, topOf('Charlie')]));
}

// DS-930-style AI / assistive readability: every PDF md2doc prints is tagged
// (a structure tree, so text is read in order with its headings, lists and
// tables) and carries a document outline whose bookmarks are the headings,
// nested by level, without the "#" anchor the reader page adds.
function pdfStructureChecks(tmp) {
  const md = path.join(tmp, 'struct.md');
  fs.writeFileSync(md, '# 規格書 Struct\n\n**版本:** 1.0\n\n## 第一章 Intro\n\nText.\n\n' +
    '### 1.1 Sub `code` & (x)\n\n- item a\n- item b\n\n#### 1.1.1 Deep\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n' +
    '## Second (two)\n\nText.\n', 'utf8');
  const pdf = path.join(tmp, 'struct.pdf');
  run([md, '--out', pdf]);
  assert.strictEqual(pdfInfo(pdf).Tagged, 'yes', 'the PDF is tagged');
  const types = pdfStructTypes(pdf);
  for (const t of ['Document', 'H1', 'H2', 'H3', 'H4', 'P', 'L', 'LI', 'Table', 'TR', 'TH', 'TD']) {
    assert.ok(types.includes(t), 'structure tree has ' + t + ': ' + JSON.stringify([...new Set(types)]));
  }
  // The printed contents page (nav.ptoc, ≥ 3 H2–H4) is a heading of its own,
  // so it is a bookmark too, right after the title.
  assert.deepStrictEqual(pdfOutline(pdf), [
    { title: '規格書 Struct', level: 1 },
    { title: '目錄', level: 2 },
    { title: '第一章 Intro', level: 2 },
    { title: '1.1 Sub code & (x)', level: 3 },
    { title: '1.1.1 Deep', level: 4 },
    { title: 'Second (two)', level: 2 },
  ], 'outline = the headings, nested by level, no "#" anchor');
  console.log('cli-pdf: tagged PDF with a structure tree, outline = H1–H4 nested by level — OK');
}

// v3.40.0: a caption stays on its figure's or table's page. One document whose
// sections vary in length so the figures and tables fall at every height of a
// page: each "Figure i:" under a Graphviz diagram must share a page with that
// diagram's node label, each "Table i:" with its table's first row. ASCII text:
// pdftotext reads CJK glyphs back unreliably on the CI runner (see above).
function pdfCaptionChecks(tmp) {
  const parts = ['# Captions', ''];
  for (let i = 1; i <= 14; i++) {
    const n = (i * 5) % 9 + 1;
    for (let k = 0; k < n; k++) parts.push('Body ' + i + '.' + k + ' ' + 'lorem ipsum dolor sit amet '.repeat(5), '');
    parts.push('```dot', 'digraph { node [shape=box]; NODE' + i + 'A -> NODE' + i + 'B -> NODE' + i + 'C }', '```', '', 'Figure ' + i + ': diagram ' + i, '');
    for (let k = 0; k < (i % 4) + 1; k++) parts.push('More ' + i + '.' + k + ' ' + 'consectetur adipiscing '.repeat(6), '');
    parts.push('Table ' + i + ': fields ' + i, '', '| Bit | Name |', '|---|---|', '| 0 | ROW' + i + 'X |', '| 1 | ROW' + i + 'Y |', '');
  }
  const md = path.join(tmp, 'captions.md');
  fs.writeFileSync(md, parts.join('\n'), 'utf8');
  const pdf = path.join(tmp, 'captions.pdf');
  run([md, '--out', pdf]);
  const pages = pdfPages(pdf);
  const pageOf = (re) => pages.findIndex((lines) => lines.some((l) => re.test(l)));
  const split = [];
  for (let i = 1; i <= 14; i++) {
    const fig = pageOf(new RegExp('^Figure ' + i + ': diagram ' + i + '$'));
    const node = pageOf(new RegExp('NODE' + i + 'C\\b'));
    const tab = pageOf(new RegExp('^Table ' + i + ': fields ' + i + '$'));
    const row = pageOf(new RegExp('ROW' + i + 'X\\b'));
    assert.ok(fig >= 0 && node >= 0 && tab >= 0 && row >= 0, 'guard: section ' + i + ' found: ' + [fig, node, tab, row]);
    if (fig !== node) split.push('Figure ' + i + ' p' + (fig + 1) + ' vs its diagram p' + (node + 1));
    if (tab !== row) split.push('Table ' + i + ' p' + (tab + 1) + ' vs its first row p' + (row + 1));
  }
  assert.ok(pages.length >= 6, 'guard: the fixture spans pages, got ' + pages.length);
  assert.deepStrictEqual(split, [], 'every caption on its figure\'s / table\'s page');
  console.log('cli-pdf: 14 figure and 14 table captions each on their figure\'s / table\'s page (' + pages.length + ' pages) — OK');
}

// Nothing the page scrolls to on screen may be cut off on paper: long code
// lines, a table of long unspaced Chinese cells, a table of too many columns, a
// long display formula. Each ends in a marker that must be on the PDF page,
// inside its right margin. And a print leaves the page as it found it.
async function pdfNothingCutOff(tmp, browser) {
  const cell = (m) => '接收端準備好時拉高否則一直保持低電位直到下一次' + m;
  const cols = Array.from({ length: 16 }, (_, i) => i);
  const md = path.join(tmp, 'cut.md');
  fs.writeFileSync(md, ['# Cut', '', '```c', 'int a = ' + 'signal_name + '.repeat(20) + 'CODEEND;', '```', '',
    '| A | B | C | D |', '|---|---|---|---|', '| tx | ' + ['CELLA', 'CELLB', 'CELLC'].map(cell).join(' | ') + ' |', '',
    '|' + cols.map((i) => 'column' + i).join('|') + '|', '|' + '---|'.repeat(16), '|' + cols.map((i) => '`W' + i + 'E`').join('|') + '|', '',
    '| short | table |', '|---|---|', '| 1 | 2 |', '',
    '$$ ' + Array.from({ length: 40 }, (_, i) => 'x_{' + i + '}').join(' + ') + ' + \\text{ZEND} $$', '',
    '> | A | B | C |', '> |---|---|---|', '> | ' + ['NESTA', 'NESTB', 'NESTC'].map(cell).join(' | ') + ' |', '',
    'note[^n]', '', '[^n]: text', ''].join('\n'), 'utf8');
  const out = path.join(tmp, 'cut') + path.sep;
  run([md, '--html', '--pdf', '--out', out]);
  const r = spawnSync('pdftotext', ['-bbox', path.join(out, 'cut.pdf'), '-'], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  const words = [...r.stdout.matchAll(/<word xMin="[\d.]+" yMin="([\d.]+)" xMax="([\d.]+)"[^>]*>([^<]*)</g)]
    .map((m) => ({ top: Number(m[1]), right: Number(m[2]), text: m[3] }))
    // The footer is not the document: its page number is flush with the margin,
    // and rounds past it by a hair in some fonts (CI's, 0.005 pt).
    .filter((w) => w.top < 841.89 - 15 * 72 / 25.4);
  const right = 595.28 - 15 * 72 / 25.4 + 1;   // A4's right margin, in points
  const all = words.map((w) => w.text).join('');
  for (const mark of ['CODEEND', 'CELLA', 'CELLB', 'CELLC', 'NESTA', 'NESTB', 'NESTC', 'ZEND', ...cols.map((i) => 'W' + i + 'E')]) {
    assert.ok(all.includes(mark), mark + ' is in the PDF');
  }
  assert.deepStrictEqual(words.filter((w) => w.right > right).map((w) => w.text), [], 'no word past the right margin');

  const page = await browser.newPage();
  try {
    await page.goto('file://' + path.join(out, 'cut.html'), { waitUntil: 'load' });
    const seen = await page.evaluate(() => {
      const main = document.querySelector('main.content');
      const before = main.innerHTML;
      window.dispatchEvent(new Event('beforeprint'));
      const during = Array.from(main.querySelectorAll('table')).map((t) => t.className);
      window.dispatchEvent(new Event('beforeprint'));   // twice: no afterprint between
      window.dispatchEvent(new Event('afterprint'));
      return { same: main.innerHTML === before, during };
    });
    assert.deepStrictEqual(seen.during, ['print-fit', 'print-fit print-break', '', 'print-fit'], 'only a table that does not fit is touched');
    assert.ok(seen.same, 'after a print the page is as it was');
  } finally {
    await page.close();
  }
  console.log('cli-pdf: long code, wide tables and long formulas are whole on the page — OK');
}

// On screen the sheet bar switches a multi-page drawing's pages; paper has none.
// No page named: every page, in file order, each under its name. A named page:
// that one alone, with no name over it.
function pdfDrawioPages(tmp) {
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'drawio-two-pages.drawio'), path.join(tmp, 'two.drawio'));
  fs.writeFileSync(path.join(tmp, 'sheets.vsdx'), require('./tools/make-vsdx.js').makeVsdx([
    { name: 'VisioOne', text: 'VONE_BOX' }, { name: 'VisioTwo', text: 'VTWO_BOX' }]));
  const words = (name, body) => {
    fs.writeFileSync(path.join(tmp, name + '.md'), '# Sheets\n\n' + body + '\n', 'utf8');
    run([path.join(tmp, name + '.md'), '--out', path.join(tmp, name + '.pdf')]);
    return pdfPages(path.join(tmp, name + '.pdf')).flat()
      .filter((l) => /^(Architecture|Flow|ARCH_BOX|FLOW_BOX|VisioOne|VisioTwo|VONE_BOX|VTWO_BOX)$/.test(l));
  };
  assert.deepStrictEqual(words('all-pages', '![d](two.drawio)'), ['Architecture', 'ARCH_BOX', 'Flow', 'FLOW_BOX']);
  assert.deepStrictEqual(words('one-page', '![d](two.drawio#Flow)'), ['FLOW_BOX']);
  assert.deepStrictEqual(words('visio-pages', '![d](sheets.vsdx)'), ['VisioOne', 'VONE_BOX', 'VisioTwo', 'VTWO_BOX']);
  assert.deepStrictEqual(words('visio-one', '![d](sheets.vsdx#VisioTwo)'), ['VTWO_BOX']);

  // Drawings larger than the paper: a name and its whole picture share one sheet, and
  // the right edge of a wide one is there. A word in the first and last corner of each.
  const cell = (id, text, x, y) => '<mxCell id="' + id + '" value="' + text + '" style="rounded=0;" vertex="1" parent="1">' +
    '<mxGeometry x="' + x + '" y="' + y + '" width="100" height="40" as="geometry"/></mxCell>';
  const sheets = (file, list) => {
    fs.writeFileSync(path.join(tmp, file + '.drawio'), '<mxfile>' + list.map(([n, w, h]) =>
      '<diagram id="' + n + '" name="' + n + '"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
      cell('a', n + '_TOP', 0, 0) + cell('b', n + '_END', w - 100, h - 40) + '</root></mxGraphModel></diagram>').join('') + '</mxfile>');
    fs.writeFileSync(path.join(tmp, file + '.md'), '# Sheets\n\n## Two headings\n\n![d](' + file + '.drawio)\n', 'utf8');
    run([path.join(tmp, file + '.md'), '--out', path.join(tmp, file + '.pdf')]);
    return pdfPages(path.join(tmp, file + '.pdf')).map((lines) => lines.join(' ').match(/\bS[a-z](_TOP|_END)?\b/g) || []).filter((w) => w.length);
  };
  const whole = (n) => [n, n + '_TOP', n + '_END'];
  // Sb is 1300 px tall: over a page, and its type is still over 6pt when it is shrunk to one.
  for (const [file, list] of [['sheets-tall', [['Sa', 300, 700], ['Sb', 300, 1300], ['Sc', 300, 500]]], ['sheets-portrait', [['Sd', 600, 1000], ['Se', 600, 1000]]]]) {
    const got = sheets(file, list);
    for (const [n] of list) {
      const on = got.filter((w) => w.some((x) => x.startsWith(n)));
      assert.strictEqual(on.length, 1, file + ': ' + n + ' and its picture are on one sheet: ' + JSON.stringify(got));
      assert.deepStrictEqual(on[0].filter((x) => x.startsWith(n)), whole(n), file + ': ' + n + ' is whole');
    }
  }
  // Si would be under 6pt on one page, so it keeps its size and is cut in the gap between its
  // two boxes: the name stays with the first piece, and nothing is printed twice or lost.
  assert.deepStrictEqual(sheets('sheets-long', [['Si', 300, 2600], ['Sj', 300, 500]]).map((w) => w.filter((x) => x.startsWith('Si'))).filter((w) => w.length),
    [['Si', 'Si_TOP'], ['Si_END']], 'a very long sheet is cut, its name over the first piece');
  assert.deepStrictEqual(sheets('sheets-wide', [['Sf', 1600, 300], ['Sg', 300, 300]]).flat().sort(), [...whole('Sf'), ...whole('Sg')].sort(), 'a wide sheet keeps its right edge');
  assert.deepStrictEqual(sheets('sheet-wide', [['Sh', 1600, 300]]), [['Sh_TOP', 'Sh_END']], 'so does a drawing of one sheet');
  console.log('cli-pdf: every page of a draw.io / Visio drawing is printed under its name, a named page alone — OK');
}

// A PDF handed to a customer says nothing about the author's folders: a link to
// a file is plain text, a web, mail or in-document link stays one, and neither
// the PDF nor the HTML holds the folder's name anywhere, error boxes included.
async function noAuthorPaths(tmp, browser) {
  const dir = path.join(tmp, 'JOEACCOUNT');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'broken.vsdx'), 'x');
  const md = path.join(dir, 'links.md');
  fs.writeFileSync(md, ['# Links', '',
    '[rel](./other.md) [up](../x.pdf) [relsec](./other.md#two) [web](https://example.com/web) [mail](mailto:a@example.com)' +
    ' [inside](#two) [nosuch](#nosuch) [empty](#) [abs](/JOEACCOUNT/x) [top](#top) [tel](tel:+886212345678)' +
    ' <a href="//JOEACCOUNT/x">unc</a> <a href="FILE:///JOEACCOUNT/x">f</a> <a href="C:/JOEACCOUNT/x">drive</a> <a class="k" href="raw.html" title="t">raw</a>', '',
    '![v](broken.vsdx)', '', '![p](none.png)', '', '## Two', '', '```dot',
    'digraph { a [URL="./node.html"]; b [URL="https://example.com/node"]; a -> b [URL="../edge.md"] }', '```', ''].join('\n'), 'utf8');
  const out = path.join(dir, 'out') + path.sep;
  run([md, '--html', '--pdf', '--out', out]);
  const pdf = fs.readFileSync(path.join(out, 'links.pdf')).toString('latin1');
  assert.deepStrictEqual([...pdf.matchAll(/\/URI \(([^)]*)\)/g)].map((m) => m[1]).sort(),
    ['https://example.com/node', 'https://example.com/web', 'mailto:a@example.com', 'tel:+886212345678'], 'the only addresses in the PDF');
  assert.strictEqual((pdf.match(/\/Subtype \/Link/g) || []).length, 6, 'those four and the links to #two and #top');
  assert.ok(/\/Dest \/top\b/.test(pdf), '#top goes to the top');
  assert.ok(!/JOEACCOUNT|file:|_tmp\.html/i.test(pdf), 'no path in the PDF');
  const html = fs.readFileSync(path.join(out, 'links.html'), 'utf8').split('/JOEACCOUNT/x').join('');
  assert.deepStrictEqual(html.match(/.{0,80}JOEACCOUNT.{0,40}/g), null, 'no path in the HTML but the one the author typed');
  // No browser: puppeteer's own message names the path it tried.
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'single.drawio'), path.join(dir, 'one.drawio'));
  fs.writeFileSync(path.join(dir, 'nb.md'), '![d](one.drawio)\n', 'utf8');
  run([path.join(dir, 'nb.md'), '--out', path.join(out, 'nb.html')], { PUPPETEER_EXECUTABLE_PATH: '/JOEACCOUNT/chrome' });
  const nb = fs.readFileSync(path.join(out, 'nb.html'), 'utf8');
  assert.ok(nb.includes('<div class="drawio drawio-failed">') && !nb.includes('JOEACCOUNT'), 'the box names no path');

  // A file held by Visio, or without permission: Node's message names it in full.
  const { readFileSync } = fs;
  const { error } = console;
  const denied = path.join(dir, 'broken.vsdx');
  try {
    console.error = () => {};
    fs.readFileSync = (p, ...a) => {
      if (p !== denied) return readFileSync(p, ...a);
      throw Object.assign(new Error("EACCES: permission denied, open '" + p + "'"), { code: 'EACCES', path: p });
    };
    const held = await require('../lib/md2doc.js').renderMarkdown('![v](broken.vsdx)\n', md);
    assert.ok(held.html.includes('Visio 圖無法渲染：EACCES: permission denied<') && !held.html.includes('JOEACCOUNT'), 'nor does this one');
  } finally {
    fs.readFileSync = readFileSync;
    console.error = error;
  }

  const page = await browser.newPage();
  try {
    await page.goto('file://' + path.join(out, 'links.html'), { waitUntil: 'load' });
    const seen = await page.evaluate(() => {
      const main = document.querySelector('main.content');
      const before = main.innerHTML;
      window.dispatchEvent(new Event('beforeprint'));
      const during = main.querySelectorAll('a[data-print-text]').length;
      window.dispatchEvent(new Event('beforeprint'));
      window.dispatchEvent(new Event('afterprint'));
      return { during, same: main.innerHTML === before };
    });
    assert.deepStrictEqual(seen, { during: 12, same: true }, 'after a print every link is back as it was');
  } finally {
    await page.close();
  }
  console.log('cli-pdf: file links are plain text in a PDF, and no output holds the author\'s folders — OK');
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-cli-pdf-'));
  const puppeteer = require('puppeteer');
  const browser = await puppeteer.launch({
    headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    // 1 + 3: docs/readme/demo.md (Graphviz, Mermaid, WaveDrom, code, tables).
    const demo = path.join(REPO, 'docs', 'readme', 'demo.md');
    const both = path.join(tmp, 'both') + path.sep;
    const r = run([demo, '--html', '--pdf', '--out', both]);
    // stdout as it read when each format had a child of its own: each
    // output's line, then its path.
    assert.deepStrictEqual(r.stdout.trim().split('\n'), [
      '[HTML] ' + demo + ' → ' + path.join(both, 'demo.html'), path.join(both, 'demo.html'),
      '[PDF]  ' + demo + ' → ' + path.join(both, 'demo.pdf'), path.join(both, 'demo.pdf'),
    ], 'both outputs listed in the old order');
    const html = fs.readFileSync(path.join(both, 'demo.html'));
    const pdf = fs.readFileSync(path.join(both, 'demo.pdf'));
    assert.ok(!html.includes('data-md2doc-diagram-engine'), 'guard: every diagram of demo.md is drawn at render time');
    assert.ok(html.includes('data-md2doc-baked') && html.includes('WaveDrom_Display_0') && html.includes('class="graphviz"'),
      'guard: demo.md carries baked Mermaid, WaveDrom and Graphviz');
    const old = await printOld(browser, path.join(both, 'demo.html'), path.join(tmp, 'old.pdf'), OLD_WAIT_MS);
    assert.strictEqual(pdfStable(pdf), pdfStable(old),
      'the PDF printed at load must be the PDF printed after the old 2.5 s wait (dates aside)');
    console.log('cli-pdf: demo.md PDF without the wait equals the PDF after it — OK');

    const sepHtml = path.join(tmp, 'sep.html');
    const sepPdf = path.join(tmp, 'sep.pdf');
    run([demo, '--out', sepHtml]);
    run([demo, '--out', sepPdf]);
    assert.ok(fs.readFileSync(sepHtml).equals(html), '--html --pdf writes the HTML a separate --out x.html writes');
    assert.strictEqual(pdfStable(fs.readFileSync(sepPdf)), pdfStable(pdf),
      '--html --pdf writes the PDF a separate --out x.pdf writes (dates aside)');
    console.log('cli-pdf: --html --pdf outputs equal two separate runs — OK');

    // 2: the fallback. A raw-HTML mermaid host beside a ```mermaid fence
    // makes bakeMermaidHtml step aside (its host count no longer matches the
    // fences), so Mermaid is drawn in the page, after load (startOnLoad).
    const fbMd = path.join(tmp, 'fallback.md');
    fs.writeFileSync(fbMd, '# Fallback\n\n```mermaid\ngraph TD\n  A[Fence start] --> B[Fence end]\n```\n\n' +
      '<div class="mermaid">\ngraph LR\n  C[Raw start] --> D[Raw end]\n</div>\n', 'utf8');
    const fbOut = path.join(tmp, 'fb') + path.sep;
    const t0 = Date.now();
    run([fbMd, '--html', '--pdf', '--out', fbOut]);
    const fbMs = Date.now() - t0;
    // A lower bound, so it cannot flake: the sleep is in it or it is not.
    assert.ok(fbMs >= OLD_WAIT_MS, 'a page that draws in the browser is still given the wait: ' + fbMs + ' ms');
    const fbHtml = path.join(fbOut, 'fallback.html');
    assert.ok(fs.readFileSync(fbHtml, 'utf8').includes('data-md2doc-diagram-engine="mermaid"'),
      'guard: the page draws Mermaid itself');
    const fbPdf = fs.readFileSync(path.join(fbOut, 'fallback.pdf'));
    const fbOld = await printOld(browser, fbHtml, path.join(tmp, 'fb-old.pdf'), OLD_WAIT_MS);
    assert.strictEqual(pdfStable(fbPdf), pdfStable(fbOld),
      'with an engine in the page the PDF still waits for it: same PDF as after the old wait');
    console.log('cli-pdf: a page that still draws Mermaid itself is printed after the wait — OK');

    await pdfLayoutChecks(tmp);
    pdfReferenceChecks(tmp);
    pdfStructureChecks(tmp);
    pdfCaptionChecks(tmp);
    await pdfNothingCutOff(tmp, browser);
    pdfDrawioPages(tmp);
    await noAuthorPaths(tmp, browser);
  } finally {
    await browser.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('cli-pdf.test.js OK');
})().catch((e) => { console.error(e); process.exit(1); });
