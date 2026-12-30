#!/usr/bin/env node
'use strict';

// Builds the Windows portable folder and its zip (issue #93):
//
//   node windows/package.js --launcher <path-to-md2doc.exe> --out <dir>
//
//   <dir>/md2doc/md2doc.exe          the launcher (copied from --launcher)
//   <dir>/md2doc/runtime/node.exe    official Node.js win-x64, version pinned
//                                    in windows/node-version.txt, SHA-256
//                                    checked against nodejs.org's SHASUMS256.txt
//   <dir>/md2doc/runtime/LICENSE     Node's licence, shipped with its binary
//   <dir>/md2doc/app/                `npm pack` of this repo + production
//                                    node_modules (PUPPETEER_SKIP_DOWNLOAD=1:
//                                    the launcher points puppeteer at Edge),
//                                    the node_modules then rebuilt by
//                                    windows/bundle.js into ~50 files (one
//                                    esbuild bundle per package md2doc
//                                    requires, plus the files it reads)
//   <dir>/md2doc-win-x64-v<version>.zip
//
// logs/ is not created here: the launcher creates it on first launch.
//
// Meant to run on the Windows runner (npm install there resolves the Windows
// builds of every dependency). It also runs on Linux for a dry check; the
// app/ it produces there carries Linux dependency builds and is not shipped.
//
// Reproducibility: the repo tracks no lockfile, so the exact dependency set
// is whatever `npm install` resolves at build time. npm writes it to
// app/package-lock.json, which stays in the zip as the record of what shipped;
// app/node_modules/THIRD-PARTY-LICENSES.txt names each package (and version)
// that went into the bundles.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { bundle, countTree } = require('./bundle.js');

const REPO = path.resolve(__dirname, '..');
const IS_WIN = process.platform === 'win32';

function zipName(version) {
    return `md2doc-win-x64-v${version}.zip`;
}

// SHASUMS256.txt lines are "<hex>  <file name>". Exact name match only.
function shaFromSums(sumsText, fileName) {
    for (const line of sumsText.split(/\r?\n/)) {
        const m = /^([0-9a-fA-F]+)\s+\*?(.+?)\s*$/.exec(line);
        if (m && m[2] === fileName) return m[1].toLowerCase();
    }
    return null;
}

function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--launcher' || a === '--out') {
            if (i + 1 >= argv.length) throw new Error(a + ' needs a value');
            out[a.slice(2)] = argv[++i];
        } else {
            throw new Error('unknown argument: ' + a);
        }
    }
    if (!out.launcher || !out.out) {
        throw new Error('usage: node windows/package.js --launcher <path-to-md2doc.exe> --out <dir>');
    }
    return out;
}

// npm is npm.cmd on Windows, which Node only spawns through a shell; every
// argument here is a path or a fixed flag with no double quote in it.
function run(cmd, args, opts = {}) {
    const useShell = IS_WIN && cmd === 'npm';
    const r = useShell
        ? spawnSync([cmd, ...args.map((a) => `"${a}"`)].join(' '), { ...opts, shell: true, encoding: 'utf8' })
        : spawnSync(cmd, args, { ...opts, encoding: 'utf8' });
    if (r.error) throw new Error(`${cmd} could not start: ${r.error.message}`);
    if (r.status !== 0) {
        throw new Error(`${cmd} ${args.join(' ')} exited ${r.status}\n${r.stdout || ''}${r.stderr || ''}`);
    }
    return r.stdout;
}

// Windows' own tar.exe (bsdtar, System32) by absolute path. windows.yml runs
// this script from Git Bash, whose PATH finds GNU tar first, and GNU tar both
// reads "C:\\..." as host:path ("Cannot connect to C: resolve failed") and
// cannot read or write a zip. Node's env lookup is case-insensitive on
// Windows only, so both spellings are tried for the pure test.
function tarCommand(platform = process.platform, env = process.env) {
    if (platform !== 'win32') return 'tar';
    const root = env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows';
    return path.win32.join(root, 'System32', 'tar.exe');
}
const TAR = tarCommand();

// rename, or copy + remove when the two paths are on different volumes
// (EXDEV): on the GitHub runner os.tmpdir() is on C: and $RUNNER_TEMP on D:.
function moveDir(src, dst, fsImpl = fs) {
    try {
        fsImpl.renameSync(src, dst);
    } catch (e) {
        if (e.code !== 'EXDEV') throw e;
        copyTree(src, dst, fsImpl);
        fsImpl.rmSync(src, { recursive: true, force: true });
    }
}

// A recursive copy from readdir + mkdir + copyFile. Not fs.cpSync: in
// windows.yml's third run, fs.cpSync into "%TEMP%\\md2doc smoke 測試" returned
// without error and the files were not at that path. copyFile and mkdir are
// the calls md2doc's own file handling makes, so the smoke tests those.
function copyTree(src, dst, fsImpl = fs) {
    fsImpl.mkdirSync(dst, { recursive: true });
    for (const ent of fsImpl.readdirSync(src, { withFileTypes: true })) {
        const from = path.join(src, ent.name);
        const to = path.join(dst, ent.name);
        if (ent.isDirectory()) copyTree(from, to, fsImpl);
        else fsImpl.copyFileSync(from, to);
    }
}

function step(msg) {
    process.stdout.write(`[package] ${msg}\n`);
}

// curl ships with Windows 10+ and honours the proxy settings of the machine
// it runs on; -f turns an HTTP error into a non-zero exit.
function download(url, dest) {
    run('curl', ['-fsSL', '--retry', '3', '-o', dest, url]);
}

function sha256File(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function fetchNode(nodeVersion, cacheDir, runtimeDir) {
    const base = `https://nodejs.org/dist/${nodeVersion}/`;
    const zipFile = `node-${nodeVersion}-win-x64.zip`;
    const zipPath = path.join(cacheDir, zipFile);
    const sumsPath = path.join(cacheDir, 'SHASUMS256.txt');
    step(`downloading ${base}SHASUMS256.txt`);
    download(base + 'SHASUMS256.txt', sumsPath);
    const want = shaFromSums(fs.readFileSync(sumsPath, 'utf8'), zipFile);
    if (!want) throw new Error(`SHASUMS256.txt for ${nodeVersion} has no entry for ${zipFile}`);
    step(`downloading ${base}${zipFile}`);
    download(base + zipFile, zipPath);
    const got = sha256File(zipPath);
    if (got !== want) {
        throw new Error(`SHA-256 mismatch for ${zipFile}: expected ${want}, got ${got} — refusing to package it`);
    }
    step(`verified ${zipFile} (sha256 ${got})`);

    const inner = `node-${nodeVersion}-win-x64`;
    const extractDir = path.join(cacheDir, 'node-extract');
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.mkdirSync(extractDir, { recursive: true });
    const members = [`${inner}/node.exe`, `${inner}/LICENSE`];
    // Windows' tar.exe (bsdtar) reads zip; GNU tar does not, so unzip there.
    if (IS_WIN) run(TAR, ['-xf', zipPath, '-C', extractDir, ...members]);
    else run('unzip', ['-q', '-o', zipPath, ...members, '-d', extractDir]);
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.copyFileSync(path.join(extractDir, inner, 'node.exe'), path.join(runtimeDir, 'node.exe'));
    fs.copyFileSync(path.join(extractDir, inner, 'LICENSE'), path.join(runtimeDir, 'LICENSE'));
}

// `npm pack` of this repo, unpacked at appDir: exactly the files npm ships.
function packApp(cacheDir, appDir) {
    const packDir = path.join(cacheDir, 'pack');
    fs.rmSync(packDir, { recursive: true, force: true });
    fs.mkdirSync(packDir, { recursive: true });
    step('npm pack');
    const packed = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', packDir], { cwd: REPO }));
    const tarball = path.join(packDir, packed[0].filename);
    run(TAR, ['-xzf', tarball, '-C', packDir]);
    moveDir(path.join(packDir, 'package'), appDir);
}

// Swaps appDir/node_modules for the bundled one (windows/bundle.js).
async function bundleNodeModules(cacheDir, appDir, resolveFrom = appDir) {
    const before = fs.existsSync(path.join(appDir, 'node_modules')) ? countTree(path.join(appDir, 'node_modules')) : null;
    const out = path.join(cacheDir, 'bundled-node_modules');
    fs.rmSync(out, { recursive: true, force: true });
    const r = await bundle({ appDir, resolveFrom, outDir: out });
    for (const w of r.warnings) step(`[esbuild warning] ${w}`);
    for (const x of r.externals) step(`left as a run-time require (not installed): ${x}`);
    fs.rmSync(path.join(appDir, 'node_modules'), { recursive: true, force: true });
    moveDir(out, path.join(appDir, 'node_modules'));
    const after = countTree(path.join(appDir, 'node_modules'));
    step(`node_modules bundled: ${before ? `${before.files} files → ` : ''}${after.files} files, ` +
        `${r.items.filter((i) => i.kind === 'bundle').length} bundles, ${r.packages.length} packages`);
    return r;
}

async function buildApp(cacheDir, appDir) {
    packApp(cacheDir, appDir);
    step('npm install --omit=dev in app/ (PUPPETEER_SKIP_DOWNLOAD=1)');
    run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], {
        cwd: appDir,
        env: { ...process.env, PUPPETEER_SKIP_DOWNLOAD: '1' },
    });
    await bundleNodeModules(cacheDir, appDir);
}

// ── The zip a colleague unzips: file count and path length ceilings ──
//
// Explorer's "Extract all" and Defender cost per file, and Windows paths stop
// at 260 characters unless long paths are enabled. v3.21.4 (pruned
// node_modules) measured 3,503 files and a 109-character path on Linux.
// v3.21.5 bundles node_modules (windows/bundle.js) and measured 101 files in
// 29 folders and a longest path of 72 characters
// (md2doc/app/node_modules/katex/dist/fonts/KaTeX_Caligraphic-Regular.woff2),
// the same 101 files on the GitHub Windows runner. After v3.44.0, with
// lib/editor/client.js being split into files, measured on the GitHub Windows
// runner (v3.44.1): 131 files in 29 folders, longest path unchanged, and
// the file ceiling went from 130 to 160. With the split at 33 feature files and
// the drafts of unsaved work (commit 4d4f382, on Linux): 162 files, 158 of them
// in app/ as packApp() makes it, 72 characters. So 200 (2026-12-30): this
// ceiling is against a return to thousands of files, not against the split, and
// 200 is still far under v3.21.4's 3,503. With the split at 48 feature files
// (this whole script run on Linux): 179 files in 29 folders, 72 characters; ten
// of them came with that one batch, and client.js is still 24,900 lines. So 260
// (2026-12-31): room for the rest of the split, about 1,000 lines
// a file, without a new ceiling every batch.
// What catches bundling that stopped working is the node_modules budget of
// test/windows-bundle.test.js. An installed md2doc can still update itself to
// such a zip: its unzip.rs takes 1,000 entries (MAX_ENTRIES, since v3.36.0).
// 90 characters, so a folder extracted under a 120-character prefix such
// as C:\Users\<name>\Downloads\md2doc-win-x64-v<version>\ stays well under 260.
// Raise one only with a new measurement and a reason, written here.
const ZIP_LIMITS = { maxFiles: 260, maxPathLength: 90 };

// Files, folders, bytes and the longest relative path (with the folder's own
// name, '/'-separated) of the folder that goes into the zip.
function folderCensus(root, fsImpl = fs) {
    const out = { files: 0, dirs: 0, bytes: 0, longestPath: '' };
    const walk = (dir, rel) => {
        for (const ent of fsImpl.readdirSync(dir, { withFileTypes: true })) {
            const r = rel + '/' + ent.name;
            if (r.length > out.longestPath.length) out.longestPath = r;
            if (ent.isDirectory()) { out.dirs++; walk(path.join(dir, ent.name), r); }
            else { out.files++; out.bytes += fsImpl.lstatSync(path.join(dir, ent.name)).size; }
        }
    };
    walk(root, path.basename(root));
    return out;
}

// The problems that make a folder census unshippable (empty when none).
function censusProblems(census, limits = ZIP_LIMITS) {
    const problems = [];
    if (census.files > limits.maxFiles) {
        problems.push(`${census.files} files, over the ${limits.maxFiles} ceiling (Explorer's Extract all is slow per file)`);
    }
    if (census.longestPath.length > limits.maxPathLength) {
        problems.push(`a ${census.longestPath.length}-character path, over the ${limits.maxPathLength} ceiling: ${census.longestPath}`);
    }
    return problems;
}

function makeZip(outDir, folderName, zipPath) {
    fs.rmSync(zipPath, { force: true });
    step(`zipping ${path.basename(zipPath)}`);
    // Windows' tar.exe writes a zip with -a and a .zip name.
    if (IS_WIN) run(TAR, ['-a', '-c', '-f', zipPath, '-C', outDir, folderName]);
    else run('zip', ['-q', '-r', zipPath, folderName], { cwd: outDir });
}

async function main(argv) {
    const args = parseArgs(argv);
    const version = require(path.join(REPO, 'package.json')).version;
    const nodeVersion = fs.readFileSync(path.join(__dirname, 'node-version.txt'), 'utf8').trim();
    if (!/^v\d+\.\d+\.\d+$/.test(nodeVersion)) throw new Error('windows/node-version.txt is not vX.Y.Z: ' + nodeVersion);
    const launcher = path.resolve(args.launcher);
    if (!fs.statSync(launcher).isFile()) throw new Error('--launcher is not a file: ' + launcher);

    const outDir = path.resolve(args.out);
    const root = path.join(outDir, 'md2doc');
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-winpkg-'));
    try {
        fs.rmSync(root, { recursive: true, force: true });
        fs.mkdirSync(root, { recursive: true });
        fetchNode(nodeVersion, cacheDir, path.join(root, 'runtime'));
        await buildApp(cacheDir, path.join(root, 'app'));
        fs.copyFileSync(launcher, path.join(root, 'md2doc.exe'));
        const zipPath = path.join(outDir, zipName(version));
        const census = folderCensus(root);
        step(`md2doc/ holds ${census.files} files in ${census.dirs} folders, ${(census.bytes / 1048576).toFixed(1)} MB; ` +
            `longest path ${census.longestPath.length} characters: ${census.longestPath}`);
        const problems = censusProblems(census);
        if (problems.length) throw new Error('the zip would be too slow or too deep to unzip: ' + problems.join('; '));
        makeZip(outDir, 'md2doc', zipPath);
        step(`zip: ${fs.statSync(zipPath).size} bytes`);
        step(`done: ${zipPath}`);
        return zipPath;
    } finally {
        fs.rmSync(cacheDir, { recursive: true, force: true });
    }
}

if (require.main === module) {
    main(process.argv.slice(2)).catch((e) => {
        process.stderr.write(`[package] error: ${e.message}\n`);
        process.exit(1);
    });
}

module.exports = {
    zipName, shaFromSums, tarCommand, moveDir, copyTree, packApp, bundleNodeModules,
    folderCensus, censusProblems, ZIP_LIMITS,
};
