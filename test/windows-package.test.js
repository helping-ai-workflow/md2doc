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
    for (const f of ['package.js', 'smoke.js', 'wsl-smoke.js', 'bundle.js']) {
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

// --- the unzipped folder's ceilings: file count and path length (v3.21.4, lowered in v3.21.5) ---
// v3.21.4 pruned node_modules (pruneNodeModules, its tests here); v3.21.5
// replaced the whole node_modules with windows/bundle.js's, so there is
// nothing left to prune. What the bundle must contain is
// test/windows-bundle.test.js's job.
{
    const { folderCensus, censusProblems, ZIP_LIMITS } = require('../windows/package.js');
    // The ceilings measured in package.js's comment (101 files, 72 characters):
    // modest headroom, never so loose that the v3.21.4 pruned folder (3,503
    // files, a 109-character path) fits.
    assert.strictEqual(ZIP_LIMITS.maxFiles, 130);
    assert.strictEqual(ZIP_LIMITS.maxPathLength, 90);
    assert.ok(ZIP_LIMITS.maxFiles < 3503 && ZIP_LIMITS.maxPathLength < 109, 'the pruned v3.21.4 folder would not pass');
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
        assert.match(over[0], /^14848 files, over the 130 ceiling/);
        assert.match(over[1], /^a 147-character path, over the 90 ceiling/);
        assert.deepStrictEqual(censusProblems({ files: 130, longestPath: 'm'.repeat(90) }), [], 'the ceilings are inclusive');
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
        '<div class="drawio" data-drawio-pages="x">', '<span class="hljs-keyword">module</span>',
    ].join('\n');
    assert.deepStrictEqual(htmlProblems(good), []);
    assert.deepStrictEqual(htmlProblems(''), ['mermaid', 'mermaid-dark', 'graphviz', 'wavedrom', 'katex', 'image', 'drawio', 'highlight']);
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

// --- wsl-smoke (v3.22.0): the WSL version that ran, and the UNC spellings ---
{
    const { wslVersionOf, uncRoots, toUnc } = require('../windows/wsl-smoke.js');
    assert.strictEqual(wslVersionOf('6.6.87.2-microsoft-standard-WSL2'), 2);
    assert.strictEqual(wslVersionOf('5.15.153.1-microsoft-standard-WSL2\n'), 2);
    assert.strictEqual(wslVersionOf('4.4.0-20348-Microsoft'), 1);
    assert.strictEqual(wslVersionOf('6.8.0-1017-azure'), null);
    assert.strictEqual(wslVersionOf(''), null);
    assert.deepStrictEqual(uncRoots('Ubuntu-24.04'),
        { localhost: '\\\\wsl.localhost\\Ubuntu-24.04', dollar: '\\\\wsl$\\Ubuntu-24.04' });
    assert.strictEqual(toUnc('\\\\wsl.localhost\\D', '/root/md2doc wsl 測試/a.md'),
        '\\\\wsl.localhost\\D\\root\\md2doc wsl 測試\\a.md');
}

console.log('windows-package.test.js OK');
