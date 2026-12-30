#!/usr/bin/env node
'use strict';

// Smoke test of an unzipped portable folder (issue #93). Windows only:
//
//   node windows/smoke.js <md2doc-folder>
//
// 1. Copies windows/fixtures/ to "%TEMP%\md2doc smoke 測試\" (a space and CJK
//    in the path on purpose).
// 2. Renders smoke.md to HTML with the folder's own runtime\node.exe and
//    app\bin\md2doc.js, PUPPETEER_EXECUTABLE_PATH pointing at Edge as the
//    launcher would, and checks every diagram kind is there, the code is
//    highlighted and the draw.io file was baked (no drawio-failed); then
//    exports the same file to PDF through Edge. Since the node_modules are
//    bundled (windows/bundle.js), this is the run that proves the bundles
//    load on Windows: marked, katex, hljs, wavedrom, graphviz, puppeteer.
// 3. Runs the launcher on smoke.md and on crlf.md with
//    MD2DOC_LAUNCHER_NO_OPEN=1 and MD2DOC_LAUNCHER_NO_DIALOG=1 (no browser
//    window, no dialog), reads the edit URL from the newest log, loads the
//    edit page, saves one edited line through POST /api/save the way the
//    editor page does, and checks the file on disk — crlf.md must still be
//    CRLF afterwards. On the first file it also fetches every engine the
//    edit page loads (/api/lib/*) and a Graphviz preview, which runs in the
//    editor's worker thread (lib/editor/dot-worker.js).
// 4. Stops each editor session it started (the never-opened grace is
//    minutes long; nobody waits for it).
//
// It never registers anything: the registry round trip is a separate step of
// the CI job, against a test root.

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');

// What Windows can set on a program Explorer starts, and Edge starts itself
// anew over (lib/chromium.js): every launch here runs with it.
const COMPAT = { __COMPAT_LAYER: 'DetectorsAppHealth' };
const { copyTree, folderCensus, censusProblems } = require('./package.js');

// ── Pure helpers (unit-tested on every platform by test/windows-package.test.js) ──

// Markers each diagram kind leaves in a rendered HTML page. A missing marker
// is reported by its kind's name; a draw.io box that failed to bake is also
// reported as 'drawio-failed', since that is the Edge path this smoke exists for.
// Since v3.21.0 WaveDrom and Mermaid are drawn at render time (WaveDrom in
// Node, Mermaid in the same browser as draw.io, Edge here), so the markers are
// the baked forms: a page that fell back to drawing them in the reader fails.
const HTML_MARKERS = [
    ['mermaid', '<div class="mermaid" data-processed="true" data-md2doc-baked'],
    ['mermaid-dark', '<template data-md2doc-mermaid-dark'],
    ['graphviz', '<div class="graphviz"><svg'],
    ['wavedrom', '<div id="WaveDrom_Display_0"><svg'],
    ['katex', 'class="katex'],
    ['image', 'src="data:image/png;base64,'],
    ['drawio', '<div class="drawio" data-drawio-pages='],
    ['highlight', '<span class="hljs-keyword">'],
];

// What the edit page loads from /api/lib/ (lib/editor/server.js diagramLibBody).
const EDIT_LIBS = ['mermaid.js', 'wavedrom.js', 'katex.css', 'highlight.js'];


function htmlProblems(html) {
    const problems = HTML_MARKERS.filter(([, marker]) => !html.includes(marker)).map(([kind]) => kind);
    if (html.includes('class="drawio drawio-failed"')) problems.push('drawio-failed');
    return problems;
}

// Launcher logs are md2doc-<YYYYMMDD-HHMMSS>-<pid>.log: by name is by time.
function newestLog(names) {
    const logs = names.filter((n) => /^md2doc-.*\.log$/.test(n)).sort();
    return logs.length ? logs[logs.length - 1] : null;
}

function eolOf(text) {
    const crlf = (text.match(/\r\n/g) || []).length;
    const lf = (text.match(/\n/g) || []).length - crlf;
    if (crlf && !lf) return 'crlf';
    if (lf && !crlf) return 'lf';
    return crlf || lf ? 'mixed' : 'none';
}

// ── Windows run ──

function fail(msg) {
    throw new Error(msg);
}

function findEdge() {
    const rel = path.join('Microsoft', 'Edge', 'Application', 'msedge.exe');
    const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA];
    for (const r of roots) {
        if (r && fs.existsSync(path.join(r, rel))) return path.join(r, rel);
    }
    return null;
}

// v3.22.1: the edit URL md2doc prints carries the session token (`?t=`).
// openEditPage() trades it the way a browser does (302 + Set-Cookie, then the
// clean URL); request() sends that cookie on every later call to the port.
const sessionCookies = new Map(); // port -> 'md2doc-<port>=<token>'
async function openEditPage(url) {
    const ex = await request('GET', url);
    const set = ex.headers && ex.headers['set-cookie'];
    if (ex.status !== 302 || !set) throw new Error(`GET ${url} → ${ex.status}, expected a 302 with the session cookie`);
    sessionCookies.set(String(new URL(url).port), set[0].split(';')[0]);
    return request('GET', new URL(ex.headers.location, url).href);
}

function request(method, url, body) {
    return new Promise((resolve, reject) => {
        const data = body ? JSON.stringify(body) : null;
        const headers = data ? { 'content-type': 'application/json' } : {};
        const cookie = sessionCookies.get(String(new URL(url).port));
        if (cookie) headers.cookie = cookie;
        const r = http.request(url, { method, headers }, (res) => {
            let buf = '';
            res.setEncoding('utf8');
            res.on('data', (c) => (buf += c));
            res.on('end', () => resolve({ status: res.statusCode, body: buf, headers: res.headers }));
        });
        r.on('error', reject);
        if (data) r.write(data);
        r.end();
    });
}

function stopSession(port) {
    // The launcher detaches node; find it by the port it listens on.
    spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | ` +
        'ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }'],
    { stdio: 'inherit' });
}

async function checkEditLibs(url, fileId) {
    for (const name of EDIT_LIBS) {
        const r = await request('GET', new URL('/api/lib/' + name, url).href);
        if (r.status !== 200 || r.body.length < 1000) fail(`GET /api/lib/${name} → ${r.status}, ${r.body.length} chars`);
    }
    const p = await request('POST', new URL('/api/preview', url).href,
        { fileId, lang: 'dot', source: 'digraph G { a -> b }' });
    if (p.status !== 200) fail(`POST /api/preview → ${p.status} ${p.body}`);
    if (!/^<svg[\s\S]*<\/svg>$/.test(JSON.parse(p.body).svg)) fail('the Graphviz preview is not an svg');
    process.stdout.write(`[smoke] edit page engines served (${EDIT_LIBS.join(', ')}) and a Graphviz preview drawn in the worker\n`);
}

// v3.26.0: the edit page's 匯出 through the launcher's session (Edge is the
// browser the launcher hands node): a PDF and a single-file HTML of the page's
// text, written beside the .md, then the 開啟資料夾 route answering.
async function checkExport(url, fileId, file, text) {
    const stem = path.join(path.dirname(file), path.basename(file, '.md'));
    for (const format of ['pdf', 'html']) {
        const out = stem + '.' + format;
        fs.rmSync(out, { force: true });
        const r = await request('POST', new URL('/api/export', url).href, { fileId, format, text });
        if (r.status !== 200) fail(`POST /api/export ${format} → ${r.status} ${r.body}`);
        const j = JSON.parse(r.body);
        if (path.resolve(j.path) !== path.resolve(out)) fail(`export ${format} wrote ${j.path}, expected ${out}`);
        const buf = fs.readFileSync(out);
        // HTML: the same markers the CLI render is held to (htmlProblems: every
        // diagram baked, no failed draw.io host). A bare /drawio-failed/ test
        // matched the page's own CSS rule for that class.
        const problems = format === 'pdf' ? [] : htmlProblems(buf.toString('utf8'));
        const ok = format === 'pdf' ? buf.subarray(0, 5).toString('latin1') === '%PDF-' && buf.length > 10000
            : /^<!DOCTYPE html>/i.test(buf.toString('utf8')) && problems.length === 0;
        if (!ok) fail(`the exported ${out} is not a ${format} (${buf.length} bytes${problems.length ? ': ' + problems.join(', ') : ''})`);
        process.stdout.write(`[smoke] exported ${out} through the editor (${buf.length} bytes)\n`);
    }
}

async function launchAndSave(folder, file, expectEol, opts = {}) {
    const logsDir = path.join(folder, 'logs');
    // stdio 'ignore', as Explorer starts it: with pipes, spawnSync also waits
    // for the detached node that inherits them (wsl-smoke.js measured that).
    const r = spawnSync(path.join(folder, 'md2doc.exe'), [file], {
        env: { ...process.env, ...COMPAT, MD2DOC_LAUNCHER_NO_OPEN: '1', MD2DOC_LAUNCHER_NO_DIALOG: '1' },
        stdio: 'ignore',
        timeout: 60000,
    });
    const logName = fs.existsSync(logsDir) ? newestLog(fs.readdirSync(logsDir)) : null;
    const logText = logName ? fs.readFileSync(path.join(logsDir, logName), 'utf8') : '(no log)';
    if (r.status !== 0) fail(`launcher exited ${r.status} on ${file}\n${logText}`);
    const m = /^(http:\/\/127\.0\.0\.1:(\d+)\/edit\/\S+)/m.exec(logText);
    if (!m) fail(`no edit URL in ${logName}\n${logText}`);
    const [, url, port] = m;
    try {
        const page = await openEditPage(url);
        if (page.status !== 200) fail(`GET ${url} → ${page.status}`);
        const ed = /window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(page.body);
        if (!ed) fail(`the edit page for ${file} has no window.__ED__`);
        const state = JSON.parse(ed[1].replace(/\\u003c/g, '<'));
        if (state.eol !== expectEol) fail(`${file}: page eol ${JSON.stringify(state.eol)}, expected ${JSON.stringify(expectEol)}`);
        if (opts.libs) await checkEditLibs(url, state.fileId);
        if (opts.exports) await checkExport(url, state.fileId, file, state.lines.join(state.eol));
        const lines = state.lines.slice();
        lines[0] = lines[0] + ' (smoke edit)';
        const content = lines.join(state.eol);
        const save = await request('POST', new URL('/api/save', url).href,
            { fileId: state.fileId, content, baseMtimeMs: state.mtimeMs });
        if (save.status !== 200) fail(`save ${file} → ${save.status} ${save.body}`);
        const onDisk = fs.readFileSync(file, 'utf8');
        if (onDisk !== content) fail(`${file} on disk differs from the saved content`);
        process.stdout.write(`[smoke] saved through the editor: ${path.basename(file)} (${eolOf(onDisk)})\n`);
        return onDisk;
    } finally {
        stopSession(port);
    }
}

async function main(argv) {
    if (process.platform !== 'win32') fail('windows/smoke.js runs on Windows only');
    if (!argv[0]) fail('usage: node windows/smoke.js <md2doc-folder>');
    const folder = path.resolve(argv[0]);
    const node = path.join(folder, 'runtime', 'node.exe');
    const script = path.join(folder, 'app', 'bin', 'md2doc.js');
    for (const p of [node, script, path.join(folder, 'md2doc.exe')]) {
        if (!fs.existsSync(p)) fail('missing from the folder: ' + p);
    }
    // The unzipped folder against package.js's ZIP_LIMITS (before any launch
    // writes logs\ into it).
    const c = folderCensus(folder);
    process.stdout.write(`[smoke] folder: ${c.files} files, ${c.dirs} dirs, ${(c.bytes / 1e6).toFixed(1)} MB, ` +
        `longest path ${c.longestPath.length} characters\n`);
    const over = censusProblems(c);
    if (over.length) fail('the unzipped folder is over its ceilings: ' + over.join('; '));

    const work = path.join(os.tmpdir(), 'md2doc smoke 測試');
    fs.rmSync(work, { recursive: true, force: true });
    copyTree(path.join(__dirname, 'fixtures'), work);
    const crlfFile = path.join(work, 'crlf.md');
    if (eolOf(fs.readFileSync(crlfFile, 'utf8')) !== 'crlf') {
        fail('windows/fixtures/crlf.md is not CRLF any more (check .gitattributes)');
    }

    const edge = findEdge();
    if (!edge) fail('Microsoft Edge not found; the draw.io bake check needs it');
    const md = path.join(work, 'smoke.md');
    const out = path.join(work, 'smoke.html');
    const r = spawnSync(node, [script, md, '--out', out], {
        env: { ...process.env, ...COMPAT, PUPPETEER_EXECUTABLE_PATH: edge },
        encoding: 'utf8',
        timeout: 180000,
    });
    if (r.status !== 0) fail(`render exited ${r.status}\n${r.stdout}${r.stderr}`);
    const problems = htmlProblems(fs.readFileSync(out, 'utf8'));
    if (problems.length) fail(`rendered HTML is missing or failed: ${problems.join(', ')}\n${r.stderr}`);
    process.stdout.write(`[smoke] rendered ${out} with every diagram kind (draw.io through ${edge})\n`);

    const pdf = path.join(work, 'smoke.pdf');
    const rp = spawnSync(node, [script, md, '--pdf', '--out', pdf], {
        env: { ...process.env, ...COMPAT, PUPPETEER_EXECUTABLE_PATH: edge },
        encoding: 'utf8',
        timeout: 180000,
    });
    if (rp.status !== 0) fail(`PDF export exited ${rp.status}\n${rp.stdout}${rp.stderr}`);
    const head = fs.readFileSync(pdf).subarray(0, 5).toString('latin1');
    const size = fs.statSync(pdf).size;
    if (head !== '%PDF-' || size < 10000) fail(`smoke.pdf is not a PDF (${JSON.stringify(head)}, ${size} bytes)`);
    process.stdout.write(`[smoke] exported ${pdf} (${size} bytes) through ${edge}\n`);

    await launchAndSave(folder, md, '\n', { libs: true, exports: true });
    const crlfAfter = await launchAndSave(folder, crlfFile, '\r\n');
    if (eolOf(crlfAfter) !== 'crlf') fail(`crlf.md is ${eolOf(crlfAfter)} after the save, expected crlf`);
    process.stdout.write('[smoke] OK\n');
}

if (require.main === module) {
    main(process.argv.slice(2)).catch((e) => {
        process.stderr.write(`[smoke] FAIL: ${e.message}\n`);
        process.exit(1);
    });
}

module.exports = { htmlProblems, newestLog, eolOf, checkEditLibs, checkExport };
