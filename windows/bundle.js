#!/usr/bin/env node
'use strict';

// Shrinks the Windows portable app's node_modules from ~15,000 files to a few
// dozen (issue: colleagues found the 3.21.3 zip, 14,917 files, slow to unzip;
// Explorer's extractor and Defender both scale with the file COUNT).
//
// md2doc's own code (bin/, lib/, vendor/) ships exactly as npm packs it. Only
// app/node_modules is rebuilt, from what lib/ and bin/ actually load:
//
//   * every bare `require('<spec>')` in lib/ and bin/ becomes ONE file at the
//     path Node resolves `<spec>` to (node_modules/<pkg>/index.js for a package
//     name, node_modules/<spec> for a deep path): an esbuild bundle of the
//     package and everything it pulls in, or, when the resolved file is
//     already self-contained (no `require(` in it), that file copied verbatim;
//   * every `require.resolve('<spec>')` / `safeResolve('<spec>')` is a file
//     md2doc READS (a browser script, a stylesheet) and is copied verbatim to
//     the same path; katex.min.css also takes the woff2 fonts it names, which
//     buildKatexStyleTag inlines;
//   * no package.json is written under node_modules, so Node resolves a deep
//     path straight to the file (no "exports" map to consult) and a package
//     name to its index.js;
//   * node_modules/THIRD-PARTY-LICENSES.txt carries the licence of every
//     package that went into a bundle or a copied file (esbuild's metafile
//     names them), since their own LICENSE files are not shipped.
//
// Why not bundle md2doc itself: lib/ reads ~35 of its own files at run time
// through __dirname (the editor serves them to the page), bin spawns
// lib/md2doc.js per (input, format), the editor starts lib/editor/dot-worker.js
// as a worker thread. Those are ~45 files and stay byte-for-byte what npm
// ships, so the renderer and the editor run the code the test suites test.
// The third-party code is where the 14,900 files were.

const fs = require('fs');
const path = require('path');

// Specifiers in md2doc's own source: what it requires, what it reads.
const REQUIRE_RE = /\brequire\(\s*['"]([^'".][^'"]*)['"]\s*\)/g;
const RESOLVE_RE = /\b(?:require\.resolve|safeResolve)\(\s*['"]([^'".][^'"]*)['"]\s*\)/g;

const BUILTINS = new Set(require('module').builtinModules);
function isBuiltin(spec) {
    return spec.startsWith('node:') || BUILTINS.has(spec) || BUILTINS.has(spec.split('/')[0]);
}

function listJs(dir) {
    const out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) out.push(...listJs(p));
        else if (ent.name.endsWith('.js')) out.push(p);
    }
    return out;
}

// { required: [spec], read: [spec] } from bin/ and lib/ under appDir, sorted.
// client.js carries a NUL byte (CLAUDE.md): read as a string, never grep'd.
function scanSpecifiers(appDir) {
    const required = new Set();
    const read = new Set();
    for (const sub of ['bin', 'lib']) {
        for (const file of listJs(path.join(appDir, sub))) {
            const src = fs.readFileSync(file, 'utf8');
            for (const m of src.matchAll(REQUIRE_RE)) if (!isBuiltin(m[1])) required.add(m[1]);
            for (const m of src.matchAll(RESOLVE_RE)) if (!isBuiltin(m[1])) read.add(m[1]);
        }
    }
    return { required: [...required].sort(), read: [...read].sort() };
}

// Where Node finds <spec> under a node_modules with no package.json in it:
// <pkg>/index.js for a package name; the deep path itself, with the resolved
// file's extension added when the spec leaves it out (`highlight.js/lib/core`
// is found as core.js, the extension Node tries first).
function targetPath(spec, resolvedFile) {
    const parts = spec.split('/');
    const pkgLen = spec.startsWith('@') ? 2 : 1;
    if (parts.length === pkgLen) return path.join(...parts, 'index.js');
    const ext = path.extname(resolvedFile || '');
    return path.join(...parts) + (ext && !spec.endsWith(ext) ? ext : '');
}

function packageRootOf(file) {
    let dir = path.dirname(file);
    for (;;) {
        const pj = path.join(dir, 'package.json');
        if (fs.existsSync(pj)) {
            const j = JSON.parse(fs.readFileSync(pj, 'utf8'));
            if (j.name) return { dir, json: j };
        }
        const up = path.dirname(dir);
        if (up === dir) return null;
        dir = up;
    }
}

// A .js file Node would load as CommonJS once it sits under a package.json-less
// node_modules: refuse to copy an ES module verbatim (it would stop loading).
function isEsmFile(file) {
    if (file.endsWith('.mjs')) return true;
    if (!file.endsWith('.js')) return false;
    const root = packageRootOf(file);
    return !!(root && root.json.type === 'module');
}

function selfContained(file) {
    return !/\brequire\s*\(/.test(fs.readFileSync(file, 'utf8')) && !isEsmFile(file);
}

// The woff2 fonts katex.min.css names (buildKatexStyleTag inlines each one).
function katexFonts(cssText) {
    return [...new Set([...cssText.matchAll(/url\(fonts\/(KaTeX_[\w-]+\.woff2)\)/g)].map((m) => m[1]))].sort();
}

// require.resolve, or, for a file the package's `exports` map does not list
// (wavedrom 3.6+: `wavedrom/wavedrom.min.js`), that file in the package folder
// Node would load the package from: lib/md2doc.js's safeResolve() does the
// same at run time. The zip's node_modules has no package.json, so there the
// copied file is found by its path.
function resolveSpec(spec, resolveFrom) {
    try {
        return require.resolve(spec, { paths: [resolveFrom] });
    } catch (e) {
        if (e.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw e;
        const name = pkgNameOf(spec);
        for (let d = resolveFrom; ; d = path.dirname(d)) {
            const root = path.join(d, 'node_modules', name);
            if (fs.existsSync(path.join(root, 'package.json'))) {
                const file = path.join(root, spec.slice(name.length + 1));
                if (!fs.existsSync(file)) throw e;
                return file;
            }
            if (path.dirname(d) === d) throw e;
        }
    }
}

// The plan: [{ spec, kind: 'bundle'|'copy', from, to }] (to relative to the
// output node_modules). `resolveFrom` is a directory whose require.resolve
// finds the installed packages (the app dir after npm install).
function plan(appDir, resolveFrom) {
    const { required, read } = scanSpecifiers(appDir);
    const resolve = (spec) => resolveSpec(spec, resolveFrom);
    const items = new Map();
    for (const spec of read) {
        items.set(spec, { spec, kind: 'copy', from: resolve(spec), to: targetPath(spec, resolve(spec)) });
    }
    for (const spec of required) {
        const from = resolve(spec);
        const kind = selfContained(from) ? 'copy' : 'bundle';
        const prev = items.get(spec);
        if (prev && kind === 'bundle') {
            throw new Error(`${spec} is both read as a file and required as a module that is not self-contained`);
        }
        if (!prev) items.set(spec, { spec, kind, from, to: targetPath(spec, from) });
    }
    const out = [...items.values()];
    const css = out.find((i) => i.spec === 'katex/dist/katex.min.css');
    if (css) {
        const fontDir = path.join(path.dirname(css.from), 'fonts');
        for (const font of katexFonts(fs.readFileSync(css.from, 'utf8'))) {
            out.push({
                spec: 'katex/dist/fonts/' + font, kind: 'copy',
                from: path.join(fontDir, font), to: path.join('katex', 'dist', 'fonts', font),
            });
        }
    }
    // Two specs must never land on one path (e.g. `x` and `x/index.js`).
    const seen = new Map();
    for (const i of out) {
        if (seen.has(i.to)) throw new Error(`${i.spec} and ${seen.get(i.to)} both map to ${i.to}`);
        seen.set(i.to, i.spec);
    }
    return out.sort((a, b) => a.to.localeCompare(b.to));
}

function pkgNameOf(spec) {
    const parts = spec.split('/');
    return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

// Is package <name> installed anywhere Node would look from <dir>?
function packageInstalled(name, dir) {
    for (let d = dir; ; d = path.dirname(d)) {
        if (fs.existsSync(path.join(d, 'node_modules', name, 'package.json'))) return true;
        if (path.dirname(d) === d) return false;
    }
}

// An import of a package that is not installed (an optional peer such as
// cosmiconfig's `typescript`) stays a run-time require: it fails at run time
// exactly as it does in the unbundled app, and only on the path that needs it.
function missingPeersExternal(externals) {
    return {
        name: 'md2doc-missing-peers',
        setup(build) {
            build.onResolve({ filter: /^[^./]/ }, (args) => {
                if (isBuiltin(args.path)) return undefined;
                const name = pkgNameOf(args.path);
                if (packageInstalled(name, args.resolveDir)) return undefined;
                externals.add(`${args.path} (imported by ${path.relative(args.resolveDir, args.importer) || args.importer})`);
                return { path: args.path, external: true };
            });
        },
    };
}

function licenceText(root) {
    const names = fs.readdirSync(root.dir).filter((n) => /^(licen[cs]e|copying|notice)(\.|-|$)/i.test(n)).sort();
    const texts = names.map((n) => fs.readFileSync(path.join(root.dir, n), 'utf8').trim());
    if (texts.length) return texts.join('\n\n');
    return `(no licence file in the package; package.json says: ${JSON.stringify(root.json.license || null)})`;
}

function licencesFile(packageRoots) {
    const rows = [...packageRoots.values()].sort((a, b) =>
        (a.json.name + '@' + a.json.version).localeCompare(b.json.name + '@' + b.json.version));
    const head = 'Third-party software bundled into this folder\'s node_modules by windows/bundle.js.\n' +
        'Each package below is included, in whole or in part, in the files under node_modules.\n';
    return head + rows.map((r) =>
        `\n${'='.repeat(78)}\n${r.json.name}@${r.json.version} (${r.json.license || 'see below'})\n${'='.repeat(78)}\n\n${licenceText(r)}\n`,
    ).join('');
}

// Writes the plan into outDir (created; must not exist). Returns
// { items, warnings, packages } for the caller's report.
async function bundle({ appDir, resolveFrom = appDir, outDir, esbuild = require('esbuild') }) {
    if (fs.existsSync(outDir)) throw new Error('bundle output already exists: ' + outDir);
    const items = plan(appDir, resolveFrom);
    const roots = new Map();
    const addRoot = (file) => {
        const r = packageRootOf(file);
        if (r) roots.set(r.dir, r);
    };
    const warnings = [];
    const externals = new Set();
    for (const item of items) {
        const dest = path.join(outDir, item.to);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        if (item.kind === 'copy') {
            fs.copyFileSync(item.from, dest);
            addRoot(item.from);
            continue;
        }
        // A stub entry, so the package is resolved the way Node's require()
        // resolves it ("require" / "default" export conditions, not "import").
        const r = await esbuild.build({
            stdin: {
                contents: `module.exports = require(${JSON.stringify(item.spec)});`,
                resolveDir: resolveFrom,
                sourcefile: `md2doc-bundle:${item.spec}`,
                loader: 'js',
            },
            bundle: true,
            platform: 'node',
            format: 'cjs',
            target: 'node18',
            outfile: dest,
            absWorkingDir: resolveFrom,
            metafile: true,
            logLevel: 'silent',
            legalComments: 'none',
            write: true,
            plugins: [missingPeersExternal(externals)],
        });
        for (const w of r.warnings) warnings.push(`${item.spec}: ${w.text}${w.location ? ` (${w.location.file}:${w.location.line})` : ''}`);
        for (const input of Object.keys(r.metafile.inputs)) {
            if (input.startsWith('md2doc-bundle:')) continue;
            addRoot(path.resolve(resolveFrom, input.replace(/^[a-z-]+:/, '')));
        }
    }
    fs.writeFileSync(path.join(outDir, 'THIRD-PARTY-LICENSES.txt'), licencesFile(roots));
    return { items, warnings, externals: [...externals].sort(), packages: [...roots.values()].map((r) => `${r.json.name}@${r.json.version}`).sort() };
}

function countTree(dir) {
    let files = 0;
    let dirs = 0;
    let bytes = 0;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) {
            dirs++;
            const c = countTree(p);
            files += c.files; dirs += c.dirs; bytes += c.bytes;
        } else {
            files++;
            bytes += fs.statSync(p).size;
        }
    }
    return { files, dirs, bytes };
}

if (require.main === module) {
    // node windows/bundle.js <appDir> <outDir>: bundle an installed app dir's
    // node_modules into outDir and print the plan.
    const [appDir, outDir] = process.argv.slice(2);
    bundle({ appDir: path.resolve(appDir), outDir: path.resolve(outDir) }).then((r) => {
        for (const i of r.items) process.stdout.write(`${i.kind.padEnd(6)} ${i.to}\n`);
        for (const w of r.warnings) process.stdout.write(`[warn] ${w}\n`);
        for (const x of r.externals) process.stdout.write(`[external, not installed] ${x}\n`);
        const c = countTree(path.resolve(outDir));
        process.stdout.write(`${c.files} files, ${c.dirs} dirs, ${c.bytes} bytes, ${r.packages.length} packages\n`);
    }, (e) => {
        process.stderr.write(`[bundle] error: ${e.stack}\n`);
        process.exit(1);
    });
}

module.exports = { scanSpecifiers, targetPath, katexFonts, selfContained, plan, bundle, countTree, licencesFile };
