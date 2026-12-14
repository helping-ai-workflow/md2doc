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
//                                    the launcher points puppeteer at Edge)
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
// app/package-lock.json, which stays in the zip as the record of what npm
// resolved; pruneNodeModules (below) then removes the files and packages the
// runtime never reads, and the build log names how many.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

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

function buildApp(cacheDir, appDir) {
    const packDir = path.join(cacheDir, 'pack');
    fs.rmSync(packDir, { recursive: true, force: true });
    fs.mkdirSync(packDir, { recursive: true });
    step('npm pack');
    const packed = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', packDir], { cwd: REPO }));
    const tarball = path.join(packDir, packed[0].filename);
    run(TAR, ['-xzf', tarball, '-C', packDir]);
    moveDir(path.join(packDir, 'package'), appDir);
    step('npm install --omit=dev in app/ (PUPPETEER_SKIP_DOWNLOAD=1)');
    run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], {
        cwd: appDir,
        env: { ...process.env, PUPPETEER_SKIP_DOWNLOAD: '1' },
    });
    const pruned = pruneNodeModules(appDir);
    step(`pruned node_modules: ${pruned.packages} text-only dependencies and ${pruned.files} more files ` +
        `(${(pruned.bytes / 1048576).toFixed(1)} MB in all) ${JSON.stringify(pruned.byRule)}`);
}

// ── pruneNodeModules: drop what the runtime provably never reads (v3.21.4) ──
//
// Explorer's "Extract all" and Defender's scan both cost per FILE, and the
// v3.21.3 zip held 14,917 of them, nearly all under app/node_modules. Each
// rule below names one kind of file, why nothing md2doc runs reads it, and is
// an allow-list of what goes (never "everything except ..."): a file no rule
// names stays. Two guards sit over every rule:
//   - LEGAL_FILE: licence / notice files are never removed, whatever their
//     extension (LICENSE.md is still a licence);
//   - RUNTIME_FILES: every path md2doc itself resolves or reads inside
//     node_modules; test/windows-package.test.js proves no rule matches one,
//     and pruneNodeModules checks each still exists after pruning.
// Paths are relative to app/node_modules, '/'-separated on every platform.

const LEGAL_FILE = /^(licen[cs]e|notice|copying|copyright|authors|patents|third[-_.]?party)/i;

// Every file md2doc reads from node_modules at run time, as written in lib/
// (require.resolve / safeResolve / require of a subpath). A unit row derives
// the literals from lib/ and fails when one is missing here.
const RUNTIME_FILES = [
    'marked/marked.min.js',                          // lib/editor/server.js MARKED_SRC
    'turndown/lib/turndown.browser.umd.js',          // lib/editor/server.js TURNDOWN_SRC
    'katex/dist/katex.min.css',                      // lib/md2doc.js buildKatexStyleTag
    'wavedrom/skins/default.js',                     // lib/md2doc.js localWaveDromSkin, bake
    'wavedrom/wavedrom.min.js',                      // lib/md2doc.js localWaveDromJs
    'mermaid/dist/mermaid.min.js',                   // lib/md2doc.js localMermaidJs
    'wavedrom/lib/render-any.js',                    // lib/md2doc.js bakeWaveDromBody
    'onml/stringify.js',                             // lib/md2doc.js bakeWaveDromBody
    'highlight.js/lib/core.js',                      // lib/highlight.js browserBundle
];
// Directories whose every file is read (katex's woff2 fonts, inlined as data:
// URIs; highlight.js's registered languages). No rule may match inside them.
const RUNTIME_DIRS = ['katex/dist/fonts/', 'highlight.js/lib/languages/'];

// A package md2doc keeps but never require()s: its own dependencies exist only
// for code md2doc never loads. Mermaid is read as text (dist/mermaid.min.js, a
// self-contained browser bundle inlined into the page and the bake browser);
// its npm dependencies (d3, cytoscape, es-toolkit, lodash-es, dayjs, langium,
// ...) serve its ESM build, which nothing runs.
const TEXT_ONLY_PACKAGES = { mermaid: ['package.json', 'LICENSE', 'dist/mermaid.min.js'] };

const PRUNE_RULES = [
    {
        name: 'source map',
        why: 'read only by a debugger, or by node with --enable-source-maps, which the launcher never passes',
        test: (rel) => /\.map$/i.test(rel),
    },
    {
        name: 'TypeScript',
        why: 'declarations are for type checkers; node 22 refuses to run .ts under node_modules (type stripping stops there)',
        test: (rel) => /\.(d\.)?[mc]?ts$/i.test(rel),
    },
    {
        name: 'Markdown docs',
        why: 'README / CHANGELOG / API docs; no package reads its own docs (licence files are kept by LEGAL_FILE)',
        test: (rel) => /\.(md|markdown)$/i.test(rel),
    },
    {
        name: '.github folder',
        why: "a package's CI and issue templates on GitHub",
        test: (rel) => /(^|\/)\.github\//.test(rel),
    },
    {
        name: '@types package',
        why: 'type declarations only (@types/* hold no runnable code)',
        test: (rel) => /^@types\//.test(rel),
    },
    {
        name: 'text-only package',
        why: 'a package md2doc reads as text keeps only the files listed in TEXT_ONLY_PACKAGES',
        test: (rel) => {
            const top = rel.split('/')[0];
            const keep = TEXT_ONLY_PACKAGES[top];
            return !!keep && !keep.includes(rel.slice(top.length + 1));
        },
    },
];

function isRuntimePath(rel) {
    return RUNTIME_FILES.includes(rel) || RUNTIME_DIRS.some((d) => rel.startsWith(d));
}

// The rule that removes this file, or null when it stays.
function pruneVerdict(rel) {
    if (LEGAL_FILE.test(rel.split('/').pop())) return null;
    if (isRuntimePath(rel)) return null;
    return PRUNE_RULES.find((r) => r.test(rel)) || null;
}

// The installed packages that are reachable from app/ only through a
// TEXT_ONLY_PACKAGES package, from npm's lockfile (v2/v3 "packages" map, keys
// like "node_modules/a/node_modules/b"). Node's lookup: a dependency of the
// package at dir D is D/node_modules/<name>, else the same in each parent.
function textOnlyDependencies(lock) {
    const pkgs = lock.packages || {};
    const resolve = (from, name) => {
        let dir = from;
        for (;;) {
            const cand = (dir ? dir + '/' : '') + 'node_modules/' + name;
            if (pkgs[cand]) return cand;
            if (!dir) return null;
            const i = dir.lastIndexOf('/node_modules/');
            dir = i < 0 ? '' : dir.slice(0, i);
        }
    };
    const reached = new Set(['']);
    const queue = [''];
    while (queue.length) {
        const at = queue.shift();
        const meta = pkgs[at] || {};
        const top = at.replace(/^.*node_modules\//, '');
        if (at && TEXT_ONLY_PACKAGES[top]) continue;   // a text-only package: its deps are not followed
        const names = Object.keys({ ...meta.dependencies, ...meta.optionalDependencies, ...meta.peerDependencies });
        for (const n of names) {
            const p = resolve(at, n);
            if (p && !reached.has(p)) { reached.add(p); queue.push(p); }
        }
    }
    return Object.keys(pkgs).filter((k) => k && !reached.has(k) && !pkgs[k].link);
}

function treeBytes(dir, fsImpl = fs) {
    let n = 0;
    for (const ent of fsImpl.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        n += ent.isDirectory() ? treeBytes(p, fsImpl) : fsImpl.lstatSync(p).size;
    }
    return n;
}

// Removes from appDir/node_modules every file a rule names and every package
// only a text-only package depends on, then the folders left empty. Returns
// the counts, and throws when a RUNTIME_FILES path is missing afterwards.
function pruneNodeModules(appDir, fsImpl = fs) {
    const nm = path.join(appDir, 'node_modules');
    const stats = { files: 0, bytes: 0, packages: 0, byRule: {} };
    const lockPath = path.join(appDir, 'package-lock.json');
    const lock = JSON.parse(fsImpl.readFileSync(lockPath, 'utf8'));
    for (const key of textOnlyDependencies(lock)) {
        const dir = path.join(appDir, ...key.split('/'));
        if (!fsImpl.existsSync(dir)) continue;
        stats.bytes += treeBytes(dir, fsImpl);
        fsImpl.rmSync(dir, { recursive: true, force: true });
        stats.packages++;
    }
    const walk = (dir, rel) => {
        let left = 0;
        for (const ent of fsImpl.readdirSync(dir, { withFileTypes: true })) {
            const abs = path.join(dir, ent.name);
            const r = rel ? rel + '/' + ent.name : ent.name;
            if (ent.isDirectory()) {
                if (walk(abs, r) === 0) fsImpl.rmdirSync(abs);
                else left++;
                continue;
            }
            const rule = pruneVerdict(r);
            if (!rule) { left++; continue; }
            stats.bytes += fsImpl.lstatSync(abs).size;
            fsImpl.unlinkSync(abs);
            stats.files++;
            stats.byRule[rule.name] = (stats.byRule[rule.name] || 0) + 1;
        }
        return left;
    };
    walk(nm, '');
    const missing = RUNTIME_FILES.filter((f) => !fsImpl.existsSync(path.join(nm, ...f.split('/'))));
    if (missing.length) throw new Error('pruning removed files md2doc reads: ' + missing.join(', '));
    return stats;
}

// ── The zip a colleague unzips: file count and path length ceilings (v3.21.4) ──
//
// Explorer's "Extract all" and Defender cost per file, and Windows paths stop
// at 260 characters unless long paths are enabled. v3.21.4 measured, on Linux
// with the same build, 3,503 files (3,525 entries counting the 22 .bin
// symlinks npm makes on Linux) and a longest path of 109 characters
// relative to the extracted folder's parent (md2doc/app/node_modules/...);
// the native Windows install of v3.21.3 held 69 more files than the Linux
// one. The ceilings leave modest headroom over that: 4,000 files (+14%), and
// 140 characters, so a folder extracted under a 120-character prefix such as
// C:\Users\<name>\Downloads\md2doc-win-x64-v<version>\ stays under 260.
// Raise one only with a new measurement and a reason in CHANGELOG.md.
const ZIP_LIMITS = { maxFiles: 4000, maxPathLength: 140 };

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

function main(argv) {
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
        buildApp(cacheDir, path.join(root, 'app'));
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
    try {
        main(process.argv.slice(2));
    } catch (e) {
        process.stderr.write(`[package] error: ${e.message}\n`);
        process.exit(1);
    }
}

module.exports = {
    zipName, shaFromSums, tarCommand, moveDir, copyTree,
    pruneNodeModules, pruneVerdict, folderCensus, censusProblems, ZIP_LIMITS, textOnlyDependencies, PRUNE_RULES, RUNTIME_FILES, RUNTIME_DIRS, TEXT_ONLY_PACKAGES,
};
