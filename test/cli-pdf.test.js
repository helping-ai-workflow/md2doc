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

// The pre-v3.23.0 print: load, sleep waitMs, page.pdf() with the CLI's options.
async function printOld(browser, htmlPath, pdfPath, waitMs) {
  const page = await browser.newPage();
  try {
    await page.goto('file://' + htmlPath, { waitUntil: 'load' });
    await new Promise((r) => setTimeout(r, waitMs));
    await page.pdf({
      path: pdfPath, format: 'A4', printBackground: true, outline: true, tagged: true,
      margin: { top: '20mm', bottom: '20mm', left: '15mm', right: '15mm' },
    });
  } finally {
    await page.close();
  }
  return fs.readFileSync(pdfPath);
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-cli-pdf-'));
  const puppeteer = require('puppeteer');
  const browser = await puppeteer.launch({
    headless: 'new', args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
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
  } finally {
    await browser.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log('cli-pdf.test.js OK');
})().catch((e) => { console.error(e); process.exit(1); });
