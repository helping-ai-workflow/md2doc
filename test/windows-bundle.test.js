#!/usr/bin/env node
'use strict';

// The Windows zip's bundled node_modules (windows/bundle.js). Builds the app
// folder the way windows/package.js does — `npm pack` of this repo, then the
// bundler — except that the packages come from this checkout's node_modules
// (no npm install, no download), into a temp folder OUTSIDE the repo, so Node
// cannot fall back on the repo's node_modules by walking up. Then:
//
//   1. every specifier md2doc requires or reads (scanned from lib/ and bin/,
//      plus highlight.js's languages, which browserBundle reads by a computed
//      name) resolves INSIDE the packaged folder, and each required one loads;
//      a runtime-read asset left out of the bundle fails here;
//   2. each verbatim copy is byte-identical to its source;
//   3. the packaged bin renders windows/fixtures/smoke.md to the same bytes as
//      this checkout's bin (mermaid, wavedrom, katex, graphviz, draw.io,
//      highlighted code), HTML and PDF (the PDF's dates aside);
//   4. the packaged editor serves the edit page, every /api/lib/* engine with
//      the same bytes as this checkout's, and a Graphviz preview through its
//      worker thread (lib/editor/dot-worker.js);
//   5. the folder stays small: the file-count budget the bundling is for.

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');
const { spawn, spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const { packApp, bundleNodeModules, ZIP_LIMITS } = require('../windows/package.js');
const { scanSpecifiers, targetPath, katexFonts, countTree } = require('../windows/bundle.js');
const { LANGS } = require('../lib/highlight.js');

// The budget: package.js's ZIP_LIMITS for the whole folder, less the three
// files outside app/ (md2doc.exe, runtime/node.exe, runtime/LICENSE) and the
// app/package-lock.json that package.js adds and packApp() here does not
// (missed until v3.44.1: this test passed at 131 files over a 130 ceiling). 3.21.3's
// app/ was ~14,900 files; bundled it is ~130. node_modules on its own: 48 when
// measured, so crossing 80 means the bundling stopped applying to something.
const APP_FILE_BUDGET = ZIP_LIMITS.maxFiles - 4;
const NODE_MODULES_FILE_BUDGET = 80;

// --- pure helpers ---
assert.strictEqual(targetPath('marked', '/x/marked/lib/marked.cjs'), path.join('marked', 'index.js'));
assert.strictEqual(targetPath('@hpcc-js/wasm-graphviz', '/x/dist/index.js'), path.join('@hpcc-js', 'wasm-graphviz', 'index.js'));
assert.strictEqual(targetPath('highlight.js/lib/core', '/x/lib/core.js'), path.join('highlight.js', 'lib', 'core.js'));
assert.strictEqual(targetPath('katex/dist/katex.min.css', '/x/katex.min.css'), path.join('katex', 'dist', 'katex.min.css'));
assert.deepStrictEqual(
    katexFonts('a{src:url(fonts/KaTeX_Main-Bold.woff2) format("woff2"),url(fonts/KaTeX_Main-Bold.woff) format("woff")}' +
        'b{src:url(fonts/KaTeX_AMS-Regular.woff2)}c{src:url(fonts/KaTeX_Main-Bold.woff2)}'),
    ['KaTeX_AMS-Regular.woff2', 'KaTeX_Main-Bold.woff2']);

// --- the scan finds what lib/ and bin/ load (pinned: a scan that silently
// found nothing would make every check below vacuous) ---
const scanned = scanSpecifiers(REPO);
for (const s of ['marked', 'puppeteer', 'katex', '@hpcc-js/wasm-graphviz', 'turndown', 'highlight.js/lib/core']) {
    assert.ok(scanned.required.includes(s), `scan finds require('${s}')`);
}
for (const s of ['mermaid/dist/mermaid.min.js', 'wavedrom/wavedrom.min.js', 'katex/dist/katex.min.css', 'marked/marked.min.js']) {
    assert.ok(scanned.read.includes(s), `scan finds the read of ${s}`);
}

// v3.22.1: the printed URL carries the session token (`?t=`); these calls
// send the cookie a browser would get for it (md2doc-<port>=<token>).
let sessionCookie = null;
function httpRequest(method, url, body) {
    return new Promise((resolve, reject) => {
        const data = body ? JSON.stringify(body) : null;
        const headers = data ? { 'content-type': 'application/json' } : {};
        if (sessionCookie) headers.cookie = sessionCookie;
        const r = http.request(url, { method, headers }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
        });
        r.on('error', reject);
        if (data) r.write(data);
        r.end();
    });
}

// Starts `<bin> --edit <md> --no-open`; resolves { url, child } on the URL line.
function startEditor(bin, md, env) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [bin, '--edit', md, '--no-open'], { cwd: path.dirname(md), env });
        let out = '';
        let err = '';
        const timer = setTimeout(() => { child.kill(); reject(new Error(`editor did not print its URL\n${out}${err}`)); }, 60000);
        child.stderr.on('data', (c) => { err += c; });
        child.stdout.on('data', (c) => {
            out += c;
            const m = /^(http:\/\/127\.0\.0\.1:\d+\/edit\/\d+\?t=[0-9a-f]+)/m.exec(out);
            if (m) { clearTimeout(timer); resolve({ url: m[1], child }); }
        });
        child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`editor exited ${code}\n${out}${err}`)); });
    });
}

async function editorBodies(bin, md, env) {
    const { url, child } = await startEditor(bin, md, env);
    try {
        const u = new URL(url);
        sessionCookie = 'md2doc-' + u.port + '=' + u.searchParams.get('t');
        const page = await httpRequest('GET', u.origin + u.pathname);
        assert.strictEqual(page.status, 200, `${bin}: GET ${url}`);
        const ed = /window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(page.body);
        assert.ok(ed, `${bin}: the edit page carries window.__ED__`);
        const fileId = JSON.parse(ed[1].replace(/\\u003c/g, '<')).fileId;
        const libs = {};
        for (const name of ['mermaid.js', 'wavedrom.js', 'katex.css', 'highlight.js']) {
            const r = await httpRequest('GET', new URL('/api/lib/' + name, url).href);
            assert.strictEqual(r.status, 200, `${bin}: GET /api/lib/${name}`);
            assert.ok(r.body.length > 1000, `${bin}: /api/lib/${name} has a body (${r.body.length} chars)`);
            libs[name] = r.body;
        }
        const preview = await httpRequest('POST', new URL('/api/preview', url).href,
            { fileId, lang: 'dot', source: 'digraph G { a -> b }' });
        assert.strictEqual(preview.status, 200, `${bin}: POST /api/preview → ${preview.status} ${preview.body}`);
        const svg = JSON.parse(preview.body).svg;
        assert.ok(/^<svg[\s\S]*<\/svg>$/.test(svg), `${bin}: the preview is an svg`);
        return { libs, svg };
    } finally {
        child.kill();
    }
}

// PDF bytes with the per-run fields (dates, document ID) blanked.
function pdfStable(buf) {
    return buf.toString('latin1')
        .replace(/\/(CreationDate|ModDate) \(D:[^)]*\)/g, '/$1 ()')
        .replace(/\/ID \[<[0-9a-fA-F]+> ?<[0-9a-fA-F]+>\]/g, '/ID []');
}

(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-winbundle-'));
    try {
        // A temp dir under the repo would let the packaged app resolve the
        // repo's node_modules and pass for the wrong reason.
        { const rel = path.relative(REPO, tmp); assert.ok(rel.startsWith('..') || path.isAbsolute(rel), 'the temp folder is outside the repo'); }
        const appDir = path.join(tmp, 'app');
        packApp(tmp, appDir);
        assert.ok(!fs.existsSync(path.join(appDir, 'node_modules')), 'npm pack ships no node_modules');
        const r = await bundleNodeModules(tmp, appDir, REPO);
        const nm = path.join(appDir, 'node_modules');

        // 5. the budget
        const appCount = countTree(appDir);
        const nmCount = countTree(nm);
        console.log(`  packaged app/: ${appCount.files} files, ${appCount.dirs} dirs; node_modules ${nmCount.files} files`);
        assert.ok(appCount.files <= APP_FILE_BUDGET, `app/ has ${appCount.files} files, budget ${APP_FILE_BUDGET}`);
        assert.ok(nmCount.files <= NODE_MODULES_FILE_BUDGET, `node_modules has ${nmCount.files} files, budget ${NODE_MODULES_FILE_BUDGET}`);
        assert.deepStrictEqual(r.warnings, [], 'esbuild reports no warning');

        // no package.json under node_modules: deep paths resolve straight to files
        const pjs = [];
        (function walk(d) {
            for (const e of fs.readdirSync(d, { withFileTypes: true })) {
                if (e.isDirectory()) walk(path.join(d, e.name));
                else if (e.name === 'package.json') pjs.push(path.join(d, e.name));
            }
        })(nm);
        assert.deepStrictEqual(pjs, [], 'no package.json under the bundled node_modules');

        // licences: one file naming every package that went in
        const lic = fs.readFileSync(path.join(nm, 'THIRD-PARTY-LICENSES.txt'), 'utf8');
        for (const p of r.packages) assert.ok(lic.includes(`\n${p} (`), `THIRD-PARTY-LICENSES.txt names ${p}`);
        for (const p of ['puppeteer-core@', 'marked@', 'katex@', 'mermaid@', 'wavedrom@', 'highlight.js@', '@hpcc-js/wasm-graphviz@']) {
            assert.ok(r.packages.some((x) => x.startsWith(p)), `the licences cover ${p}`);
        }

        // 2. verbatim copies are the source bytes
        for (const item of r.items.filter((i) => i.kind === 'copy')) {
            assert.ok(fs.readFileSync(path.join(nm, item.to)).equals(fs.readFileSync(item.from)), `${item.to} is a byte copy`);
        }

        // 1. every specifier resolves inside the packaged folder and loads
        const packedScan = scanSpecifiers(appDir);
        assert.deepStrictEqual(packedScan, scanned, 'the packed lib/ and bin/ load the same specifiers as the checkout');
        const resolveSpecs = [...new Set([...scanned.read, ...scanned.required,
            ...LANGS.map((n) => 'highlight.js/lib/languages/' + n), 'highlight.js/lib/core'])].sort();
        const probe = spawnSync(process.execPath, ['-e', `
            const out = {};
            for (const s of ${JSON.stringify(resolveSpecs)}) {
                try { out[s] = { file: require.resolve(s) }; } catch (e) { out[s] = { error: e.message.split('\\n')[0] }; }
            }
            for (const s of ${JSON.stringify(scanned.required)}) {
                try { require(s); } catch (e) { out[s].loadError = e.message.split('\\n')[0]; }
            }
            process.stdout.write(JSON.stringify(out));
        `], { cwd: path.join(appDir, 'lib'), encoding: 'utf8', env: { ...process.env, NODE_PATH: '' } });
        assert.strictEqual(probe.status, 0, 'resolve probe exits 0\n' + probe.stderr);
        const resolved = JSON.parse(probe.stdout);
        for (const s of resolveSpecs) {
            const got = resolved[s];
            assert.ok(!got.error, `${s} resolves in the packaged app: ${got.error}`);
            assert.ok(got.file.startsWith(nm + path.sep), `${s} resolves inside the packaged node_modules: ${got.file}`);
            assert.ok(!got.loadError, `${s} loads in the packaged app: ${got.loadError}`);
        }

        // 3. render: packaged bin vs this checkout's bin, same bytes
        const work = path.join(tmp, 'work');
        fs.mkdirSync(work);
        for (const f of fs.readdirSync(path.join(REPO, 'windows', 'fixtures'))) {
            fs.copyFileSync(path.join(REPO, 'windows', 'fixtures', f), path.join(work, f));
        }
        const env = { ...process.env, NODE_PATH: '', MD2DOC_CONFIG_DIR: path.join(tmp, 'config') };
        const render = (bin, args) => {
            const p = spawnSync(process.execPath, [bin, 'smoke.md', ...args], { cwd: work, env, encoding: 'utf8', timeout: 180000 });
            assert.strictEqual(p.status, 0, `${bin} ${args.join(' ')} exits 0\n${p.stdout}${p.stderr}`);
            return p.stderr;
        };
        const refBin = path.join(REPO, 'bin', 'md2doc.js');
        const appBin = path.join(appDir, 'bin', 'md2doc.js');
        const refErr = render(refBin, ['--out', 'ref.html']);
        const appErr = render(appBin, ['--out', 'app.html']);
        assert.strictEqual(appErr, refErr, 'the packaged render prints the same warnings');
        const refHtml = fs.readFileSync(path.join(work, 'ref.html'));
        const appHtml = fs.readFileSync(path.join(work, 'app.html'));
        assert.ok(appHtml.equals(refHtml), 'the packaged app renders smoke.md to the same HTML bytes');
        for (const marker of ['<div class="graphviz"><svg', '<div id="WaveDrom_Display_0"><svg', 'class="katex',
            '<span class="hljs-keyword">', '<div class="drawio']) {
            assert.ok(appHtml.includes(marker), `the packaged render has ${marker}`);
        }
        render(refBin, ['--pdf', '--out', 'ref.pdf']);
        render(appBin, ['--pdf', '--out', 'app.pdf']);
        const refPdf = fs.readFileSync(path.join(work, 'ref.pdf'));
        const appPdf = fs.readFileSync(path.join(work, 'app.pdf'));
        assert.ok(appPdf.subarray(0, 5).toString() === '%PDF-', 'the packaged app writes a PDF');
        assert.strictEqual(pdfStable(appPdf), pdfStable(refPdf), 'the packaged PDF matches, dates aside');

        // 4. the editor: page, engines, worker-thread preview
        const md = path.join(work, 'smoke.md');
        const ref = await editorBodies(refBin, md, env);
        const app = await editorBodies(appBin, md, env);
        for (const name of Object.keys(ref.libs)) {
            assert.strictEqual(app.libs[name], ref.libs[name], `/api/lib/${name} is the same bytes from the packaged app`);
        }
        assert.strictEqual(app.svg, ref.svg, 'the Graphviz preview (dot-worker.js) draws the same svg');

        console.log('windows-bundle.test.js OK');
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
})().catch((e) => { console.error(e); process.exit(1); });
