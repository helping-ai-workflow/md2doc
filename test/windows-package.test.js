#!/usr/bin/env node
'use strict';

// Pure parts of the Windows portable-app packaging (issue #93). Runs on any
// platform: windows/package.js's download / pack / zip steps and
// windows/smoke.js's Windows-only run are not exercised here, only the
// helpers they decide with.

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const { zipName, shaFromSums, tarCommand, moveDir, copyTree } = require('../windows/package.js');
const { htmlProblems, newestLog, eolOf } = require('../windows/smoke.js');

// --- zip name follows package.json's version exactly ---
assert.strictEqual(zipName('3.19.0'), 'md2doc-win-x64-v3.19.0.zip');

// --- SHASUMS256.txt lookup: exact file name, null when absent ---
assert.strictEqual(shaFromSums('abc  node-v22.1.0-win-x64.zip\ndef  other.zip\n', 'node-v22.1.0-win-x64.zip'), 'abc');
assert.strictEqual(shaFromSums('def  other.zip\n', 'node-v22.1.0-win-x64.zip'), null);
// a longer name that merely ends with the wanted one is not a match
assert.strictEqual(shaFromSums('abc  win-x64/node-v22.1.0-win-x64.zip.asc\n', 'node-v22.1.0-win-x64.zip'), null);
// CRLF line ends (a sums file saved on Windows) still match
assert.strictEqual(shaFromSums('abc  node-v22.1.0-win-x64.zip\r\n', 'node-v22.1.0-win-x64.zip'), 'abc');

// --- tar on Windows is the system's bsdtar by absolute path, never PATH's ---
// windows.yml runs package.js from Git Bash, whose PATH puts GNU tar first:
// GNU tar reads "C:\\..." as a remote host ("Cannot connect to C: resolve
// failed", windows.yml's first run) and cannot read a zip at all.
assert.strictEqual(tarCommand('win32', { SystemRoot: 'C:\\Windows' }), 'C:\\Windows\\System32\\tar.exe');
assert.strictEqual(tarCommand('win32', { SYSTEMROOT: 'D:\\WIN' }), 'D:\\WIN\\System32\\tar.exe');
assert.strictEqual(tarCommand('win32', {}), 'C:\\Windows\\System32\\tar.exe');
assert.strictEqual(tarCommand('linux', { SystemRoot: 'C:\\Windows' }), 'tar');

// --- moveDir: a rename across volumes (EXDEV) falls back to copy + remove ---
// windows.yml's second run: the npm-pack temp dir is on C:, $RUNNER_TEMP on D:.
{
    const os = require('os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-movedir-'));
    try {
        const src = path.join(tmp, 'src');
        fs.mkdirSync(path.join(src, 'bin'), { recursive: true });
        fs.writeFileSync(path.join(src, 'bin', 'md2doc.js'), 'x');
        const dst = path.join(tmp, 'out', 'app');
        fs.mkdirSync(path.dirname(dst));
        const exdev = Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });
        moveDir(src, dst, { ...fs, renameSync() { throw exdev; }, cpSync() { throw new Error('cpSync used'); } });
        assert.strictEqual(fs.readFileSync(path.join(dst, 'bin', 'md2doc.js'), 'utf8'), 'x', 'copied across the volume boundary');
        assert.ok(!fs.existsSync(src), 'the source is removed after the copy');
        // any other rename error is not swallowed
        const eperm = Object.assign(new Error('EPERM'), { code: 'EPERM' });
        assert.throws(() => moveDir(dst, path.join(tmp, 'x'), { ...fs, renameSync() { throw eperm; } }), /EPERM/);
        // the plain same-volume case still renames
        moveDir(dst, path.join(tmp, 'again'));
        assert.ok(fs.existsSync(path.join(tmp, 'again', 'bin', 'md2doc.js')) && !fs.existsSync(dst));
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

// --- copyTree: readdir + mkdir + copyFile, never fs.cpSync ---
// windows.yml's third run: fs.cpSync(fixtures, "%TEMP%\\md2doc smoke 測試")
// returned without error, yet crlf.md was not at that path (ENOENT). The
// packaging scripts copy with copyTree, whose calls are the ones md2doc's own
// file handling uses.
{
    const os = require('os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-copytree-'));
    try {
        const src = path.join(tmp, 'src');
        fs.mkdirSync(path.join(src, 'sub dir 子'), { recursive: true });
        fs.writeFileSync(path.join(src, 'crlf.md'), 'a\r\nb\r\n');
        fs.writeFileSync(path.join(src, 'sub dir 子', 'x.bin'), Buffer.from([0, 1, 2]));
        const dst = path.join(tmp, 'md2doc smoke 測試');
        copyTree(src, dst);
        assert.strictEqual(fs.readFileSync(path.join(dst, 'crlf.md'), 'utf8'), 'a\r\nb\r\n', 'bytes kept');
        assert.deepStrictEqual([...fs.readFileSync(path.join(dst, 'sub dir 子', 'x.bin'))], [0, 1, 2]);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
    for (const f of ['package.js', 'smoke.js']) {
        const code = fs.readFileSync(path.join(REPO, 'windows', f), 'utf8').replace(/^\s*\/\/.*$/gm, '');
        assert.ok(!/\bcpSync\b/.test(code), `windows/${f} copies with copyTree, not fs.cpSync`);
    }
}

// --- the pinned Node version is a plain vX.Y.Z ---
assert.match(fs.readFileSync(path.join(REPO, 'windows', 'node-version.txt'), 'utf8').trim(), /^v\d+\.\d+\.\d+$/);

// --- the npm package does not ship the launcher sources or the packaging scripts ---
{
    const r = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
        cwd: REPO, encoding: 'utf8', shell: process.platform === 'win32',
    });
    assert.strictEqual(r.status, 0, 'npm pack --dry-run exits 0\n' + r.stderr);
    const files = JSON.parse(r.stdout)[0].files.map((f) => f.path.replace(/\\/g, '/'));
    assert.ok(files.length > 0, 'npm pack --dry-run lists files');
    const leaked = files.filter((f) => f.startsWith('windows/'));
    assert.deepStrictEqual(leaked, [], 'no path under windows/ in the npm package');
}

// --- pruneNodeModules (v3.21.4): what the zip leaves out of app/node_modules ---
{
    const { pruneVerdict, pruneNodeModules, textOnlyDependencies, RUNTIME_FILES, RUNTIME_DIRS, TEXT_ONLY_PACKAGES } =
        require('../windows/package.js');
    const { PRUNE_RULES } = require('../windows/package.js');
    const ruleOf = (rel) => { const r = pruneVerdict(rel); return r ? r.name : null; };
    // The rules themselves, without the RUNTIME_FILES guard pruneVerdict adds:
    // a runtime path must not depend on the guard to survive.
    const rawRule = (rel) => (PRUNE_RULES.find((r) => r.test(rel)) || { name: null }).name;
    const relOf = (abs) => abs.replace(/\\/g, '/').split('/node_modules/').pop();

    // Every path md2doc reads from node_modules, derived from lib/ and bin/: each
    // non-relative, non-builtin string literal given to require / require.resolve /
    // safeResolve. Each one resolves (from the file that names it) to a file no
    // rule removes, and a subpath one is listed in RUNTIME_FILES / RUNTIME_DIRS
    // (which pruneNodeModules checks after pruning).
    const builtin = new Set(require('module').builtinModules);
    const sources = [];
    const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) walk(p);
            else if (e.name.endsWith('.js')) sources.push(p);
        }
    };
    walk(path.join(REPO, 'lib'));
    walk(path.join(REPO, 'bin'));
    const named = [];
    for (const file of sources) {
        const text = fs.readFileSync(file, 'utf8');
        const re = /\b(?:require|require\.resolve|safeResolve)\(\s*'([^'.\/][^']*)'\s*\)/g;
        let m;
        while ((m = re.exec(text))) {
            if (!builtin.has(m[1]) && !m[1].startsWith('node:')) named.push({ file, spec: m[1] });
        }
    }
    const specs = new Set(named.map((n) => n.spec));
    for (const s of ['katex/dist/katex.min.css', 'mermaid/dist/mermaid.min.js', 'wavedrom/wavedrom.min.js',
        'marked/marked.min.js', 'turndown/lib/turndown.browser.umd.js', 'puppeteer', '@hpcc-js/wasm-graphviz']) {
        assert.ok(specs.has(s), `the lib/ scan finds ${s} (the scan's regex still matches how lib/ names paths)`);
    }
    // Mermaid is read as text, never required: TEXT_ONLY_PACKAGES depends on it.
    for (const pkg of Object.keys(TEXT_ONLY_PACKAGES)) {
        for (const n of named.filter((x) => x.spec.split('/')[0] === pkg)) {
            assert.ok(RUNTIME_FILES.includes(n.spec), `${n.spec} (${path.relative(REPO, n.file)}) is a RUNTIME_FILES path`);
        }
        const req = new RegExp(`\\brequire\\(\\s*'${pkg}(/[^']*)?'\\s*\\)`);
        for (const file of sources) {
            assert.ok(!req.test(fs.readFileSync(file, 'utf8')), `${path.relative(REPO, file)} never require()s ${pkg}`);
        }
    }
    for (const { file, spec } of named) {
        const rel = relOf(require.resolve(spec, { paths: [path.dirname(file)] }));
        assert.strictEqual(ruleOf(rel), null, `${spec} (${path.relative(REPO, file)}) → ${rel} is never pruned`);
        assert.strictEqual(rawRule(rel), null, `no prune rule matches ${rel}`);
        const sub = spec.split('/').slice(spec.startsWith('@') ? 2 : 1).join('/');
        if (sub) {
            assert.ok(RUNTIME_FILES.includes(rel) || RUNTIME_DIRS.some((d) => rel.startsWith(d)),
                `${rel} (named in ${path.relative(REPO, file)}) is in RUNTIME_FILES or under a RUNTIME_DIRS entry`);
        }
    }
    // The listed files exist in a real install, and so does every file under the listed dirs; none is pruned.
    const nm = path.join(REPO, 'node_modules');
    for (const f of RUNTIME_FILES) {
        assert.ok(fs.existsSync(path.join(nm, f)), `${f} exists in node_modules`);
        assert.strictEqual(ruleOf(f), null, `${f} is never pruned`);
        assert.strictEqual(rawRule(f), null, `no prune rule matches ${f}`);
    }
    for (const d of RUNTIME_DIRS) {
        const files = fs.readdirSync(path.join(nm, d));
        assert.ok(files.length > 0, `${d} has files`);
        for (const f of files) {
            assert.strictEqual(ruleOf(d + f), null, `${d + f} is never pruned`);
            assert.strictEqual(rawRule(d + f), null, `no prune rule matches ${d + f}`);
        }
    }
    for (const n of require('../lib/highlight.js').LANGS) {
        assert.strictEqual(ruleOf(relOf(require.resolve('highlight.js/lib/languages/' + n))), null, `highlight.js ${n} kept`);
    }

    // What each rule takes, and what no rule takes.
    assert.strictEqual(ruleOf('mermaid/dist/mermaid.min.js.map'), 'source map');
    assert.strictEqual(ruleOf('puppeteer-core/lib/cjs/puppeteer/api/Page.js.map'), 'source map');
    assert.strictEqual(ruleOf('zod/v4/core/core.d.ts'), 'TypeScript');
    assert.strictEqual(ruleOf('zod/index.d.cts'), 'TypeScript');
    assert.strictEqual(ruleOf('zod/index.d.mts'), 'TypeScript');
    assert.strictEqual(ruleOf('zod/src/v4/classic/schemas.ts'), 'TypeScript');
    assert.strictEqual(ruleOf('ws/README.md'), 'Markdown docs');
    assert.strictEqual(ruleOf('semver/CHANGELOG.md'), 'Markdown docs');
    assert.strictEqual(ruleOf('cytoscape/.github/workflows/ci.yml'), '.github folder');
    assert.strictEqual(ruleOf('@types/node/package.json'), '@types package');
    assert.strictEqual(ruleOf('mermaid/dist/mermaid.core.mjs'), 'text-only package');
    assert.strictEqual(ruleOf('mermaid/dist/mermaid.js'), 'text-only package');
    assert.strictEqual(ruleOf('mermaid/README.md'), 'Markdown docs');
    for (const keep of [
        'ms/license.md', 'marked/LICENSE.md', 'katex/LICENSE', 'mermaid/LICENSE', 'foo/NOTICE.md', 'foo/COPYING',
        'foo/LICENSE-MIT.txt', 'foo/THIRD-PARTY-NOTICES.md',            // licence files, whatever the extension
        'mermaid/package.json', 'mermaid/dist/mermaid.min.js',          // the text-only package's kept files
        '@iconify/utils/lib/emoji/test/parse.js',                       // runtime code in a folder named test
        'puppeteer-core/lib/cjs/puppeteer/index.js', 'foo/x.mjs', 'foo/x.cjs', 'foo/package.json',
        'foo/x.wasm', 'foo/x.node', 'foo/x.css', 'katex/dist/fonts/KaTeX_Main-Regular.woff2',
        'foo/types.json', 'foo/x.tsx.js', 'foo/x.ts.js', 'foo/mapping.js', 'foo/docs.js',
    ]) {
        assert.strictEqual(ruleOf(keep), null, `${keep} is kept`);
    }

    // textOnlyDependencies: packages reachable only through mermaid, with node's
    // nested lookup; a package mermaid shares with md2doc's other dependencies stays.
    const lock = { packages: {
        '': { dependencies: { a: '1', mermaid: '1' } },
        'node_modules/a': { dependencies: { shared: '1' } },
        'node_modules/mermaid': { dependencies: { d3: '1', shared: '1', marked: '1' } },
        'node_modules/mermaid/node_modules/marked': {},
        'node_modules/marked': {},
        'node_modules/shared': {},
        'node_modules/d3': { dependencies: { internmap: '1' }, optionalDependencies: { opt: '1' } },
        'node_modules/d3/node_modules/internmap': {},
        'node_modules/internmap': {},
        'node_modules/opt': {},
        'node_modules/linked': { link: true },
    } };
    lock.packages[''].dependencies.marked = '1';
    assert.deepStrictEqual(textOnlyDependencies(lock).sort(), [
        'node_modules/d3', 'node_modules/d3/node_modules/internmap', 'node_modules/internmap',
        'node_modules/mermaid/node_modules/marked', 'node_modules/opt',
    ]);

    // pruneNodeModules on a small tree: removes what the rules name and the
    // text-only dependencies, removes the folders left empty, keeps the rest,
    // and refuses (throws) when a RUNTIME_FILES path is gone afterwards.
    const os = require('os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-prune-'));
    try {
        const app = path.join(tmp, 'app');
        const put = (rel, body = 'x') => {
            const p = path.join(app, 'node_modules', ...rel.split('/'));
            fs.mkdirSync(path.dirname(p), { recursive: true });
            fs.writeFileSync(p, body);
        };
        for (const f of RUNTIME_FILES) put(f);
        put('katex/dist/fonts/KaTeX_Main-Regular.woff2');
        put('a/index.js'); put('a/index.js.map'); put('a/index.d.ts'); put('a/README.md'); put('a/LICENSE.md');
        put('a/types/only.d.ts'); put('a/.github/workflows/ci.yml');
        put('@types/node/index.d.ts'); put('@types/node/package.json');
        put('mermaid/package.json'); put('mermaid/LICENSE'); put('mermaid/dist/mermaid.core.mjs');
        put('mermaid/dist/chunks/x.mjs'); put('mermaid/node_modules/marked/lib/marked.cjs');
        put('d3/index.js'); put('d3/node_modules/internmap/index.js');
        fs.writeFileSync(path.join(app, 'package-lock.json'), JSON.stringify(lock));
        const stats = pruneNodeModules(app);
        const left = [];
        const list = (d, rel) => {
            for (const e of fs.readdirSync(d, { withFileTypes: true })) {
                const r = rel ? rel + '/' + e.name : e.name;
                if (e.isDirectory()) list(path.join(d, e.name), r); else left.push(r);
            }
        };
        list(path.join(app, 'node_modules'), '');
        assert.deepStrictEqual(left.sort(), [
            ...RUNTIME_FILES, 'katex/dist/fonts/KaTeX_Main-Regular.woff2',
            'a/index.js', 'a/LICENSE.md', 'mermaid/package.json', 'mermaid/LICENSE',
        ].sort());
        for (const gone of ['a/types', 'a/.github', '@types', 'mermaid/node_modules', 'mermaid/dist/chunks', 'd3']) {
            assert.ok(!fs.existsSync(path.join(app, 'node_modules', gone)), `${gone} is removed`);
        }
        // d3/node_modules/internmap went with d3, so it is not counted on its own
        assert.strictEqual(stats.packages, 2, 'd3 and mermaid/node_modules/marked');
        assert.deepStrictEqual(stats.byRule, {
            'source map': 1, TypeScript: 3, 'Markdown docs': 1, '.github folder': 1,
            '@types package': 1, 'text-only package': 2,
        });
        fs.rmSync(path.join(app, 'node_modules', 'onml'), { recursive: true });
        assert.throws(() => pruneNodeModules(app), /pruning removed files md2doc reads: onml\/stringify\.js/);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

// --- the unzipped folder's ceilings: file count and path length (v3.21.4) ---
{
    const { folderCensus, censusProblems, ZIP_LIMITS } = require('../windows/package.js');
    // The ceilings measured in package.js's comment (3,503 files, 109 characters):
    // modest headroom, never so loose that the v3.21.3 folder (14,848 files) fits.
    assert.strictEqual(ZIP_LIMITS.maxFiles, 4000);
    assert.strictEqual(ZIP_LIMITS.maxPathLength, 140);
    assert.ok(ZIP_LIMITS.maxPathLength + 120 <= 260, 'a 120-character extract prefix still fits in MAX_PATH');
    const os = require('os');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-census-'));
    try {
        const root = path.join(tmp, 'md2doc');
        fs.mkdirSync(path.join(root, 'app', 'lib'), { recursive: true });
        fs.writeFileSync(path.join(root, 'md2doc.exe'), 'abc');
        fs.writeFileSync(path.join(root, 'app', 'lib', 'x.js'), 'abcde');
        const c = folderCensus(root);
        assert.deepStrictEqual(c, { files: 2, dirs: 2, bytes: 8, longestPath: 'md2doc/app/lib/x.js' });
        assert.deepStrictEqual(censusProblems(c), []);
        const over = censusProblems({ files: 14848, longestPath: 'md2doc/' + 'a'.repeat(140) });
        assert.strictEqual(over.length, 2);
        assert.match(over[0], /^14848 files, over the 4000 ceiling/);
        assert.match(over[1], /^a 147-character path, over the 140 ceiling/);
        assert.deepStrictEqual(censusProblems({ files: 4000, longestPath: 'm'.repeat(140) }), [], 'the ceilings are inclusive');
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}

// --- smoke: what a rendered fixture must contain ---
{
    const good = [
        '<div class="mermaid" data-processed="true" data-md2doc-baked="">', '<template data-md2doc-mermaid-dark="">',
        '<div class="graphviz"><svg>', '<div id="WaveDrom_Display_0"><svg>',
        '<span class="katex">', '<img src="data:image/png;base64,AAAA">',
        '<div class="drawio" data-drawio-pages="x">',
    ].join('\n');
    assert.deepStrictEqual(htmlProblems(good), []);
    assert.deepStrictEqual(htmlProblems(''), ['mermaid', 'mermaid-dark', 'graphviz', 'wavedrom', 'katex', 'image', 'drawio']);
    // a page that fell back to drawing in the reader (no baked svg) is a problem since v3.21.0
    const live = good.replace('<div id="WaveDrom_Display_0"><svg>', '<script type="WaveDrom">')
        .replace('<div class="mermaid" data-processed="true" data-md2doc-baked="">', '<div class="mermaid">')
        .replace('<template data-md2doc-mermaid-dark="">', '');
    assert.deepStrictEqual(htmlProblems(live), ['mermaid', 'mermaid-dark', 'wavedrom']);
    // a draw.io box that failed to bake is a problem even though the baked marker is absent anyway
    const failed = good.replace('<div class="drawio" data-drawio-pages="x">',
        '<div class="drawio drawio-failed"><p>drawio 圖無法渲染：x</p></div>');
    assert.deepStrictEqual(htmlProblems(failed), ['drawio', 'drawio-failed']);
}

// --- smoke: the newest launcher log is the last md2doc-*.log by name ---
assert.strictEqual(newestLog(['notes.txt', 'md2doc-20261208-090503-12.log', 'md2doc-20261208-100000-7.log']),
    'md2doc-20261208-100000-7.log');
assert.strictEqual(newestLog(['notes.txt']), null);

// --- smoke: line-ending census (the CRLF fixture must stay CRLF after a save) ---
assert.strictEqual(eolOf('a\r\nb\r\n'), 'crlf');
assert.strictEqual(eolOf('a\nb\n'), 'lf');
assert.strictEqual(eolOf('a\r\nb\n'), 'mixed');

console.log('windows-package.test.js OK');
