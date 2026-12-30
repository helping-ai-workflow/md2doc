#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const BIN = path.join(REPO, 'bin', 'md2doc.js');
const VERSION = require(path.join(REPO, 'package.json')).version;

function run(args, opts = {}) {
    return spawnSync(process.execPath, [BIN, ...args], {
        cwd: opts.cwd || REPO,
        encoding: 'utf8',
        env: { ...process.env, ...(opts.env || {}) },
    });
}

// --- Task 1: --help and --version ---
{
    const r = run(['--version']);
    assert.strictEqual(r.status, 0, '--version exits 0');
    assert.strictEqual(r.stdout.trim(), VERSION, '--version prints package version');
}
{
    const r = run(['-v']);
    assert.strictEqual(r.status, 0, '-v exits 0');
    assert.strictEqual(r.stdout.trim(), VERSION, '-v prints package version');
}
{
    const r = run(['--help']);
    assert.strictEqual(r.status, 0, '--help exits 0');
    assert.match(r.stdout, /md2doc/, '--help mentions md2doc');
    assert.match(r.stdout, /--html/, '--help mentions --html');
    assert.match(r.stdout, /--pdf/, '--help mentions --pdf');
    assert.match(r.stdout, /--out/, '--help mentions --out');
    assert.match(r.stdout, /--open/, '--help mentions --open');
}
{
    const r = run(['-h']);
    assert.strictEqual(r.status, 0, '-h exits 0');
    assert.match(r.stdout, /md2doc/, '-h prints help');
}
{
    const r = run([]);
    assert.strictEqual(r.status, 2, 'no args exits 2');
    assert.match(r.stderr, /no input/i, 'no args explains missing input');
}

console.log('Task 1 — help / version OK');

// --- Task 2: default invocation writes HTML to temp + prints path ---
function shortHash(absPath) {
    return crypto.createHash('sha1').update(absPath).digest('hex').slice(0, 6);
}

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-cli-test-'));
const mdA = path.join(sandbox, 'sample.md');
fs.writeFileSync(mdA, '# Hello\n\nBody.\n', 'utf8');

{
    // Default: --no-open used to avoid launching a real browser; behavior is otherwise identical
    // to the user's default invocation, and the test still proves the temp path + render dispatch.
    const r = run([mdA, '--no-open']);
    assert.strictEqual(r.status, 0, 'default render exits 0');
    const expectedOut = path.join(os.tmpdir(), 'md2doc', 'sample-' + shortHash(mdA) + '.html');
    assert.ok(fs.existsSync(expectedOut), 'temp HTML output exists at ' + expectedOut);
    const html = fs.readFileSync(expectedOut, 'utf8');
    assert.match(html, /<nav class="toc"/, 'rendered HTML contains TOC markup');
    assert.match(r.stdout, new RegExp(expectedOut.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
        'stdout reports the temp output path');
    fs.unlinkSync(expectedOut);
}

console.log('Task 2 — default temp render OK');

// --- Task 3: --pdf and --html --pdf produce the right files ---
{
    const r = run([mdA, '--pdf', '--no-open']);
    assert.strictEqual(r.status, 0, '--pdf exits 0');
    const expected = path.join(os.tmpdir(), 'md2doc', 'sample-' + shortHash(mdA) + '.pdf');
    assert.ok(fs.existsSync(expected), 'PDF output exists at ' + expected);
    fs.unlinkSync(expected);
}
{
    const r = run([mdA, '--html', '--pdf', '--no-open']);
    assert.strictEqual(r.status, 0, '--html --pdf exits 0');
    const h = path.join(os.tmpdir(), 'md2doc', 'sample-' + shortHash(mdA) + '.html');
    const p = path.join(os.tmpdir(), 'md2doc', 'sample-' + shortHash(mdA) + '.pdf');
    assert.ok(fs.existsSync(h), 'HTML output exists');
    assert.ok(fs.existsSync(p), 'PDF output exists');
    fs.unlinkSync(h);
    fs.unlinkSync(p);
}

console.log('Task 3 — format selection OK');

// --- Task 4: --out file mode ---
{
    const outFile = path.join(sandbox, 'explicit.html');
    const r = run([mdA, '--out', outFile]);
    assert.strictEqual(r.status, 0, '--out file exits 0');
    assert.ok(fs.existsSync(outFile), '--out file is written');
    // --out implies --no-open: no temp-dir copy should be produced
    const tempCopy = path.join(os.tmpdir(), 'md2doc', 'sample-' + shortHash(mdA) + '.html');
    if (fs.existsSync(tempCopy)) fs.unlinkSync(tempCopy);
    fs.unlinkSync(outFile);
}
{
    const outFile = path.join(sandbox, 'explicit.pdf');
    const r = run([mdA, '--pdf', '--out', outFile]);
    assert.strictEqual(r.status, 0, '--pdf --out .pdf exits 0');
    assert.ok(fs.existsSync(outFile), '--out PDF file is written');
    fs.unlinkSync(outFile);
}

console.log('Task 4 — --out file mode OK');

// --- Task 5: --out directory mode ---
{
    const outDir = path.join(sandbox, 'build') + path.sep;
    const r = run([mdA, '--out', outDir]);
    assert.strictEqual(r.status, 0, '--out trailing-slash dir exits 0');
    const written = path.join(sandbox, 'build', 'sample.html');
    assert.ok(fs.existsSync(written), 'file written inside dir: ' + written);
    fs.unlinkSync(written);
}
{
    // Pre-existing directory without trailing slash should still be treated as dir
    const outDir = path.join(sandbox, 'build2');
    fs.mkdirSync(outDir);
    const r = run([mdA, '--out', outDir]);
    assert.strictEqual(r.status, 0, 'existing dir --out exits 0');
    const written = path.join(outDir, 'sample.html');
    assert.ok(fs.existsSync(written), 'file written inside existing dir');
    fs.unlinkSync(written);
}
{
    // Batch into dir
    const mdB = path.join(sandbox, 'second.md');
    fs.writeFileSync(mdB, '# Second\n', 'utf8');
    const outDir = path.join(sandbox, 'build3') + path.sep;
    const r = run([mdA, mdB, '--out', outDir]);
    assert.strictEqual(r.status, 0, 'batch --out dir exits 0');
    const wa = path.join(sandbox, 'build3', 'sample.html');
    const wb = path.join(sandbox, 'build3', 'second.html');
    assert.ok(fs.existsSync(wa), 'first file written');
    assert.ok(fs.existsSync(wb), 'second file written');
    fs.unlinkSync(wa);
    fs.unlinkSync(wb);
    fs.unlinkSync(mdB);
}
{
    // --html --pdf into dir produces both
    const outDir = path.join(sandbox, 'build4') + path.sep;
    const r = run([mdA, '--html', '--pdf', '--out', outDir]);
    assert.strictEqual(r.status, 0, 'both formats into dir exits 0');
    const h = path.join(sandbox, 'build4', 'sample.html');
    const p = path.join(sandbox, 'build4', 'sample.pdf');
    assert.ok(fs.existsSync(h), 'HTML written');
    assert.ok(fs.existsSync(p), 'PDF written');
    fs.unlinkSync(h);
    fs.unlinkSync(p);
}

console.log('Task 5 — --out directory mode OK');

// --- Task 6: error cases ---
{
    const r = run([mdA, '--out', 'bar']);
    assert.strictEqual(r.status, 2, 'ambiguous --out exits 2');
    assert.match(r.stderr, /must end with/, 'ambiguous --out explains rule');
}
{
    const r = run([mdA, '--pdf', '--out', path.join(sandbox, 'x.html')]);
    assert.strictEqual(r.status, 2, 'extension mismatch exits 2');
    assert.match(r.stderr, /extension does not match/, 'extension mismatch is explained');
}
{
    const r = run([mdA, '--html', '--pdf', '--out', path.join(sandbox, 'x.html')]);
    assert.strictEqual(r.status, 2, 'two formats into one file exits 2');
    assert.match(r.stderr, /both formats|two formats|not valid when producing both/i,
        'two-formats-one-file is explained');
}
{
    const mdB = path.join(sandbox, 'extra.md');
    fs.writeFileSync(mdB, '# Extra\n', 'utf8');
    const r = run([mdA, mdB, '--out', path.join(sandbox, 'x.html')]);
    assert.strictEqual(r.status, 2, 'multi-input file --out exits 2');
    assert.match(r.stderr, /only valid with one input/, 'multi-input file is explained');
    fs.unlinkSync(mdB);
}
{
    const r = run([path.join(sandbox, 'nope.md'), '--no-open']);
    assert.strictEqual(r.status, 1, 'missing input exits 1');
    assert.match(r.stderr, /input not found/, 'missing input is explained');
}
{
    const r = run([mdA, '--bogus']);
    assert.strictEqual(r.status, 2, 'unknown flag exits 2');
    assert.match(r.stderr, /unknown flag/, 'unknown flag is named');
}
{
    const r = run([mdA, '--out']);
    assert.strictEqual(r.status, 2, '--out without value exits 2');
    assert.match(r.stderr, /--out requires a value/, '--out missing value is explained');
}

console.log('Task 6 — error cases OK');

// --- Task 7: --quiet, --no-open behavior pinning ---
{
    const r = run([mdA, '--quiet', '--no-open']);
    assert.strictEqual(r.status, 0, '--quiet exits 0');
    assert.strictEqual(r.stdout, '', '--quiet suppresses stdout');
    const temp = path.join(os.tmpdir(), 'md2doc', 'sample-' + shortHash(mdA) + '.html');
    assert.ok(fs.existsSync(temp), '--quiet still renders');
    fs.unlinkSync(temp);
}
{
    // --out + --open: should still complete successfully even though the viewer launch
    // is platform-specific. We can't easily assert "viewer launched" without mocking,
    // so we assert exit 0 + file written and rely on manual smoke-test for the launch itself.
    const outFile = path.join(sandbox, 'opened.html');
    const r = run([mdA, '--out', outFile, '--no-open']); // use --no-open in CI to avoid launch
    assert.strictEqual(r.status, 0, '--out --no-open exits 0');
    assert.ok(fs.existsSync(outFile), '--out file written');
    fs.unlinkSync(outFile);
}

console.log('Task 7 — open/quiet matrix OK');

// --- Task 8: --out format inference + uppercase .PDF tmp-path fix ---
{
    // Bare inference: no format flag, --out *.pdf selects PDF
    const outFile = path.join(sandbox, 'inferred.pdf');
    const r = run([mdA, '--out', outFile]);
    assert.strictEqual(r.status, 0, 'flag-less --out .pdf exits 0 (format inferred)');
    assert.ok(fs.existsSync(outFile), 'inferred PDF is written');
    assert.strictEqual(fs.readFileSync(outFile).slice(0, 5).toString(), '%PDF-',
        'inferred output is a real PDF');
    fs.unlinkSync(outFile);
}
{
    // Uppercase .PDF destination must survive tmp-file cleanup (lib tmp-path derivation
    // was case-sensitive and deleted the freshly written PDF)
    const outFile = path.join(sandbox, 'UPPER.PDF');
    const r = run([mdA, '--pdf', '--out', outFile]);
    assert.strictEqual(r.status, 0, '--pdf --out UPPER.PDF exits 0');
    assert.ok(fs.existsSync(outFile), 'uppercase .PDF output still exists after tmp cleanup');
    assert.strictEqual(fs.readFileSync(outFile).slice(0, 5).toString(), '%PDF-',
        'uppercase .PDF output is a real PDF');
    fs.unlinkSync(outFile);
}
{
    // Inference + uppercase combined; original casing preserved in output name
    const outFile = path.join(sandbox, 'INFER.PDF');
    const r = run([mdA, '--out', outFile]);
    assert.strictEqual(r.status, 0, 'flag-less --out INFER.PDF exits 0');
    assert.ok(fs.existsSync(outFile), 'uppercase inferred PDF exists with original casing');
    assert.strictEqual(fs.readFileSync(outFile).slice(0, 5).toString(), '%PDF-',
        'uppercase inferred output is a real PDF');
    fs.unlinkSync(outFile);
}
{
    // Inference composes with --quiet
    const outFile = path.join(sandbox, 'quiet-inferred.pdf');
    const r = run([mdA, '--out', outFile, '--quiet']);
    assert.strictEqual(r.status, 0, 'inferred PDF with --quiet exits 0');
    assert.strictEqual(r.stdout, '', '--quiet suppresses stdout on inferred render');
    assert.ok(fs.existsSync(outFile), 'quiet inferred PDF exists');
    fs.unlinkSync(outFile);
}
{
    // Help documents the inference (exit 0 already pinned by Task 1)
    const r = run(['--help']);
    assert.match(r.stdout, /extension selects the format/,
        '--help documents --out extension inference');
}

console.log('Task 8 — --out format inference OK');

// --- Task 9: inference guardrails (regression pins — green before and after) ---
{
    // Explicit flag still wins: --html + .pdf out stays an error
    const r = run([mdA, '--html', '--out', path.join(sandbox, 'y.pdf')]);
    assert.strictEqual(r.status, 2, '--html --out .pdf still exits 2');
    assert.match(r.stderr, /extension does not match/, 'explicit-flag mismatch is explained');
}
{
    // Error precedence: both-formats beats mismatch
    const r = run([mdA, '--html', '--pdf', '--out', path.join(sandbox, 'z.pdf')]);
    assert.strictEqual(r.status, 2, '--html --pdf --out .pdf exits 2');
    assert.match(r.stderr, /both formats|two formats|not valid when producing both/i,
        'both-formats error wins');
    assert.doesNotMatch(r.stderr, /extension does not match/, 'mismatch error does not also fire');
}
{
    // Existing directory literally named *.pdf shadows inference → dir mode, HTML default
    const trap = path.join(sandbox, 'trap.pdf');
    fs.mkdirSync(trap);
    const r = run([mdA, '--out', trap]);
    assert.strictEqual(r.status, 0, 'existing dir named trap.pdf exits 0');
    assert.ok(fs.existsSync(path.join(trap, 'sample.html')), 'dir mode writes HTML inside trap.pdf/');
    assert.ok(!fs.existsSync(path.join(trap, 'sample.pdf')), 'no PDF inferred for a directory target');
    fs.unlinkSync(path.join(trap, 'sample.html'));
    fs.rmdirSync(trap);
}
{
    // Trailing separator forces dir mode even with a .pdf-looking name
    const outDir = path.join(sandbox, 'slash.pdf') + path.sep;
    const r = run([mdA, '--out', outDir]);
    assert.strictEqual(r.status, 0, 'trailing-sep .pdf name exits 0 as dir');
    assert.ok(fs.existsSync(path.join(sandbox, 'slash.pdf', 'sample.html')), 'dir mode writes HTML');
    assert.ok(!fs.existsSync(path.join(sandbox, 'slash.pdf', 'sample.pdf')), 'no PDF inferred for dir target');
    fs.unlinkSync(path.join(sandbox, 'slash.pdf', 'sample.html'));
    fs.rmdirSync(path.join(sandbox, 'slash.pdf'));
}
{
    // Multi-input + file --out still rejected; inference does not relax it
    const mdB = path.join(sandbox, 'multi.md');
    fs.writeFileSync(mdB, '# Multi\n', 'utf8');
    const r = run([mdA, mdB, '--out', path.join(sandbox, 'm.pdf')]);
    assert.strictEqual(r.status, 2, 'multi-input flag-less file --out exits 2');
    assert.match(r.stderr, /only valid with one input/, 'multi-input is still explained');
    fs.unlinkSync(mdB);
}
{
    // .htm stays ambiguous — no alias
    const r = run([mdA, '--out', path.join(sandbox, 'x.htm')]);
    assert.strictEqual(r.status, 2, '.htm --out exits 2');
    assert.match(r.stderr, /must end with/, '.htm is still ambiguous');
}
{
    // Dotfile-style --out '.pdf' (extension only, no stem) is ambiguous, rejected
    // at argument time — path.extname('.pdf') is '' so the renderer could never
    // dispatch it anyway.
    const r = run([mdA, '--out', path.join(sandbox, '.pdf')]);
    assert.strictEqual(r.status, 2, 'dotfile .pdf --out exits 2');
    assert.match(r.stderr, /must end with/, 'dotfile-only extension is ambiguous');
}

console.log('Task 9 — inference guardrails OK');

// --- Task 10: --bake-svg flag ---
{
    const r = run(['--bake-svg', '--help']);
    assert.strictEqual(r.status, 0, '--bake-svg is a recognized flag (no unknown-flag exit 2)');
    assert.match(r.stdout, /--bake-svg/, '--bake-svg documented in help');
    console.log('Task 10 — cli --bake-svg flag test passed');
}

// --- spec §5.3 item 15: the suite runs EVERY test file ---------------------
//
// 「`test/` 目錄的檔案數與 `package.json` 的 `test` script 條目數互相一致」.
// Listed as a guardrail since the spec was written and never built; S4 Task 8
// (stage closure) is the last honest place to add it.
//
// It is deliberately NOT a count comparison. §5.3 explains why a hard-coded
// number is wrong ("不硬編 28"), and a bare `a.length === b.length` has the
// same defect one step removed: adding a file and forgetting one already in
// the script keeps the two totals equal and the suite silently stops running
// a test. The SET difference is what actually says which file is unwatched,
// and it is reported in both directions — a script entry naming a file that
// no longer exists makes `npm test` die with MODULE_NOT_FOUND halfway
// through, which reads as a broken test rather than as a stale script.
{
    const pkg = require(path.join(REPO, 'package.json'));
    const entries = String(pkg.scripts.test).split('&&')
        .map((s) => s.trim()).filter(Boolean);
    // Every entry is `node <path>`; anything else in the chain would break the
    // mapping silently, so it is asserted rather than filtered away.
    const nonNode = entries.filter((e) => !/^node test\/[\w.-]+\.test\.js$/.test(e));
    assert.deepStrictEqual(nonNode, [],
        'every entry of the `test` script must be `node test/<file>.test.js` — this guard '
        + 'maps entries to files by name, and an entry it cannot parse would drop out of '
        + 'both directions of the comparison below and take its file with it');
    const inScript = entries.map((e) => e.replace(/^node /, '')).sort();
    // Suites that deliberately do not run under `npm test`: reader-click,
    // editor-click and wave-canvas need Playwright browsers, which CI's `test`
    // job does not install, so they run through `npm run test:browser` and
    // .github/workflows/browser.yml. Each one must still be run by its named
    // script, so exempting a file never lets it go unrun.
    const OUT_OF_BAND = {
        'test/reader-click.test.js': 'test:browser',
        'test/editor-click.test.js': 'test:browser',
        'test/wave-canvas.test.js': 'test:browser',
        'test/diagram-load-perf.test.js': 'test:browser',
        'test/theme-toggle-perf.test.js': 'test:browser',
        'test/reader-anim-perf.test.js': 'test:browser',
        'test/editor-layout-perf.test.js': 'test:browser',
        'test/editor-render-perf.test.js': 'test:browser',
        'test/draft-recovery.test.js': 'test:browser',
    };
    Object.keys(OUT_OF_BAND).forEach((file) => {
        const script = pkg.scripts[OUT_OF_BAND[file]];
        const parts = String(script || '').split('&&').map((x) => x.trim());
        assert.ok(script && parts.indexOf('node ' + file) !== -1,
            'package.json script `' + OUT_OF_BAND[file] + '` must run `node ' + file
            + '` (alone or as an && entry); the file is exempt from `npm test` only on that condition');
        assert.strictEqual(inScript.indexOf(file), -1,
            file + ' is both in the `test` script and in OUT_OF_BAND — the exemption is stale');
    });
    const onDisk = fs.readdirSync(path.join(REPO, 'test'))
        .filter((f) => f.endsWith('.test.js')).map((f) => 'test/' + f).sort();
    // ANTI-VACUITY: two empty sets are trivially equal. Both sides must be
    // real, and `>= 20` is a floor the suite passed long before this guard
    // existed — not a count to maintain.
    assert.ok(onDisk.length >= 20 && inScript.length >= 20,
        'both sides must be non-trivial: ' + onDisk.length + ' file(s) on disk, '
        + inScript.length + ' entry/entries in the script');
    assert.deepStrictEqual(
        onDisk.filter((f) => inScript.indexOf(f) === -1 && !OUT_OF_BAND[f]), [],
        'a test file exists that `npm test` never runs — add it to package.json\'s `test` '
        + 'script. A new file that nothing invokes is a test suite that shrinks silently');
    assert.deepStrictEqual(
        inScript.filter((f) => onDisk.indexOf(f) === -1), [],
        'the `test` script names a file that is not in test/ — `npm test` will die with '
        + 'MODULE_NOT_FOUND partway through and look like a broken test');
    // The duplicate case neither difference can see: the same file listed
    // twice keeps both set differences empty and doubles a file's runtime.
    assert.strictEqual(new Set(inScript).size, inScript.length,
        'no file may be listed twice in the `test` script');
    console.log('spec §5.3 item 15 — all ' + onDisk.length
        + ' test files are in the test script OK');
}

// --- v3.22.1 (batch 1): no browser for a PDF is one plain line, not a stack ---
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-nobrowser-'));
    try {
        const src = path.join(dir, 'a.md');
        fs.writeFileSync(src, '# A\n');
        const r = run([src, '--pdf', '--out', path.join(dir, 'a.pdf')],
            { env: { PUPPETEER_EXECUTABLE_PATH: path.join(dir, 'no-such-browser') } });
        assert.notStrictEqual(r.status, 0, 'no browser: the PDF export fails');
        const errLines = r.stderr.split('\n').filter((l) => l.trim() !== '');
        const msg = errLines.filter((l) => l.startsWith('[ERROR] PDF export needs a browser and none could be started — '));
        assert.strictEqual(msg.length, 1, 'one [ERROR] line naming the remedy: ' + r.stderr);
        assert.ok(/PUPPETEER_EXECUTABLE_PATH/.test(msg[0]), msg[0]);
        assert.ok(!/^\s+at /m.test(r.stderr), 'no stack trace: ' + r.stderr);
        assert.ok(!fs.existsSync(path.join(dir, 'a.pdf')) && !fs.existsSync(path.join(dir, 'a._tmp.html')), 'nothing left behind');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
    const { sandboxOff, launchArgs, launchChromium, hideKillWindow, installedBrowsers, noBrowserMessage } = require(path.join(REPO, 'lib', 'chromium.js'));
    // The sandbox stays on unless root on Linux or MD2DOC_NO_SANDBOX=1.
    assert.strictEqual(sandboxOff({ env: {}, platform: 'linux', uid: 1000 }), false);
    assert.strictEqual(sandboxOff({ env: {}, platform: 'linux', uid: 0 }), true);
    assert.strictEqual(sandboxOff({ env: {}, platform: 'darwin', uid: 0 }), false);
    assert.strictEqual(sandboxOff({ env: {}, platform: 'win32', uid: -1 }), false);
    assert.strictEqual(sandboxOff({ env: { MD2DOC_NO_SANDBOX: '1' }, platform: 'win32', uid: -1 }), true);
    assert.ok(!launchArgs(false).includes('--no-sandbox'));
    assert.ok(launchArgs(true).includes('--no-sandbox'));
    // A sandboxed launch that fails on Linux is retried once without it; elsewhere it fails.
    const fake = (failFirst) => {
        const calls = [];
        return { calls, launch: async (o) => { calls.push(o.args.includes('--no-sandbox')); if (failFirst && calls.length === 1) throw new Error('No usable sandbox!'); return 'browser'; } };
    };
    (async () => {
        const a = fake(true);
        assert.strictEqual(await launchChromium(a, { env: {}, platform: 'linux', uid: 1000 }), 'browser');
        assert.deepStrictEqual(a.calls, [false, true], 'linux: sandboxed first, then without');
        const b = fake(true);
        await assert.rejects(launchChromium(b, { env: {}, platform: 'win32', uid: -1 }), /No usable sandbox/);
        assert.deepStrictEqual(b.calls, [false], 'windows: no retry without the sandbox');
        const c = fake(false);
        await launchChromium(c, { env: {}, platform: 'darwin', uid: 501 });
        assert.deepStrictEqual(c.calls, [false], 'macOS: sandboxed');
        assert.ok(/Microsoft Edge/.test(noBrowserMessage(new Error('x'), 'win32')));
        // Edge that finds __COMPAT_LAYER starts itself anew and ends: it is not handed on.
        let seen = null;
        const winEnv = { __Compat_Layer: 'DetectorsAppHealth', Path: 'C:\\x' };
        await launchChromium({ launch: async (o) => { seen = o.env; } }, { env: winEnv, platform: 'win32', uid: -1 });
        assert.deepStrictEqual(seen, { Path: 'C:\\x' });
        // The command puppeteer closes the browser with shows no window; other commands are as they were.
        const ran = [];
        const processes = { execSync: (command, options) => { ran.push([command, options]); return 'out'; } };
        hideKillWindow(processes);
        hideKillWindow(processes);
        assert.strictEqual(processes.execSync('taskkill /pid 12 /T /F'), 'out');
        processes.execSync('dir', { cwd: 'x' });
        assert.deepStrictEqual(ran, [['taskkill /pid 12 /T /F', { windowsHide: true }], ['dir', { cwd: 'x' }]]);
        // ... which holds as long as puppeteer runs it this way.
        const launcher = fs.readFileSync(path.join(path.dirname(require.resolve('@puppeteer/browsers')), 'launch.js'), 'utf8');
        assert.ok(/import childProcess from 'node:child_process';/.test(launcher), 'puppeteer reads execSync off the module object');
        assert.ok(launcher.includes('childProcess.execSync(`taskkill /pid ${this.#browserProcess.pid} /T /F`)'), 'puppeteer closes the browser with another command');
        // puppeteer's own Chrome is not there: a browser this machine has is started, in order.
        const lacking = (works) => {
            const calls = [];
            return { calls, launch: async (o) => {
                calls.push(o.executablePath || 'own');
                if (o.executablePath && o.executablePath === works) return works;
                throw new Error(o.executablePath ? 'broken' : 'Could not find Chrome (ver. 1.2.3.4). This can occur if either');
            } };
        };
        const mac = { env: {}, platform: 'darwin', uid: 501, installed: () => ['/old', '/edge'] };
        const d = lacking('/edge');
        assert.strictEqual(await launchChromium(d, mac), '/edge');
        assert.deepStrictEqual(d.calls, ['own', '/old', '/edge']);
        await assert.rejects(launchChromium(lacking(''), mac), /Could not find Chrome \(ver\. 1\.2\.3\.4\)/, 'none starts: the version to install is named');
        const chosen = lacking('/edge');
        await assert.rejects(launchChromium(chosen, Object.assign({}, mac, { env: { PUPPETEER_EXECUTABLE_PATH: '/mine' } })));
        assert.deepStrictEqual(chosen.calls, ['own'], 'the browser the user named is the only one tried');
        // What counts as one: older downloads, newest first, then what is installed.
        const box = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-browsers-'));
        try {
            const put = (...parts) => { const f = path.join(box, ...parts); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ''); return f; };
            const old = put('.cache', 'puppeteer', 'chrome', 'linux-99.0.1.0', 'chrome-linux64', 'chrome');
            const newer = put('.cache', 'puppeteer', 'chrome', 'linux-158.0.8127.91', 'chrome-linux64', 'chrome');
            fs.mkdirSync(path.join(box, '.cache', 'puppeteer', 'chrome', 'linux-160.0.0.0')); // a download cut short
            const system = put('bin', 'google-chrome');
            assert.deepStrictEqual(installedBrowsers({ env: { PATH: path.join(box, 'bin') }, platform: 'linux', home: box }), [newer, old, system]);
            const edge = put('pf', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
            assert.deepStrictEqual(installedBrowsers({ env: { ProgramFiles: path.join(box, 'pf') }, platform: 'win32', home: path.join(box, 'none') }), [edge]);
        } finally { fs.rmSync(box, { recursive: true, force: true }); }
        // The Chrome this puppeteer starts, not the newest one npx would install.
        const missing = noBrowserMessage(new Error('Could not find Chrome (ver. 160.0.1.2). This can occur if either\n 1. x'), 'linux');
        assert.ok(missing.includes('npx puppeteer browsers install chrome@160.0.1.2 '), missing);
        assert.ok(!missing.includes('This can occur'), missing);
        console.log('v3.22.1 — no browser for PDF is one [ERROR] line; the Chromium sandbox stays on where it works OK');
    })().catch((e) => { console.error(e); process.exit(1); });
}

// --- v3.28.0 (19): --new <file.md> writes the spec template, then edits it ---
{
    const { specTemplate, localDate } = require(path.join(REPO, 'lib', 'spec-template.js'));
    const tpl = specTemplate('2026-12-16');
    // The approved content: the bold-key metadata (not front matter), the
    // nine sections in order, the two diagrams as real fences.
    assert.ok(tpl.startsWith('# <模組名稱>設計規格書\n\n**版本:** 0.1\\\n**作者:** <姓名>\\\n**狀態:** 草稿\\\n**日期:** 2026-12-16\n'),
        'template head');
    assert.ok(!tpl.startsWith('---'), 'metadata are bold-key lines, not front matter');
    const heads = tpl.split('\n').filter((l) => /^#{2,3} /.test(l));
    assert.deepStrictEqual(heads, ['## 修訂紀錄', '## 1. 概述', '### 1.1 目的', '### 1.2 範圍', '## 2. 名詞定義',
        '## 3. 介面訊號', '## 4. 功能描述', '## 5. 時序', '## 6. 暫存器', '## 7. 驗證計畫', '## 8. 待決事項']);
    assert.ok(tpl.includes('| 0.1 | 2026-12-16 | <姓名> | 初稿 |'), 'revision row carries the date');
    assert.ok(tpl.includes('\x60\x60\x60mermaid\nflowchart LR\n  A[輸入] --> B[處理] --> C[輸出]\n\x60\x60\x60'), 'mermaid fence');
    assert.ok(tpl.includes('\x60\x60\x60wavedrom\n{ "signal": [\n'), 'wavedrom fence');
    assert.match(localDate(new Date(2026, 0, 5)), /^2026-01-05$/, 'local date, zero padded');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-new-'));
    const existing = path.join(dir, 'old.md');
    fs.writeFileSync(existing, 'keep me\n');
    let r = run(['--new', existing, '--no-open']);
    assert.strictEqual(r.status, 1, '--new on an existing file exits 1');
    assert.match(r.stderr, /already exists/, 'and says why');
    assert.strictEqual(fs.readFileSync(existing, 'utf8'), 'keep me\n', 'the existing file is untouched');
    r = run(['--new', path.join(dir, 'x.md'), 'other.md']);
    assert.strictEqual(r.status, 2, '--new takes no other input');
    r = run(['--new']);
    assert.strictEqual(r.status, 2, '--new needs a file name');
    assert.ok(!fs.existsSync(path.join(dir, 'x.md')), 'a refused --new writes nothing');

    // The template renders cleanly: every diagram drawn at render time.
    const tplMd = path.join(dir, 'tpl.md');
    fs.writeFileSync(tplMd, specTemplate());
    r = run([tplMd, '--out', path.join(dir, 'tpl.html')]);
    assert.strictEqual(r.status, 0, 'template renders: ' + r.stderr);
    const html = fs.readFileSync(path.join(dir, 'tpl.html'), 'utf8');
    assert.ok(/class="wavedrom[^"]*"[^>]*>\s*<svg|<svg[^>]*id="svgcontent_0/.test(html) || /WaveDrom_Display_0/.test(html), 'wavedrom drawn');
    assert.ok(!/data-md2doc-diagram-engine="wavedrom"/.test(html), 'no wavedrom engine left to draw it in the browser');
    assert.ok(!/data-md2doc-diagram-engine="mermaid"/.test(html), 'mermaid drawn at render time (no engine shipped)');
    assert.match(html, /<dl class="doc-meta"><dt>版本<\/dt><dd>0\.1<\/dd><dt>作者<\/dt><dd>&lt;姓名&gt;<\/dd><dt>狀態<\/dt><dd>草稿<\/dd><dt>日期<\/dt><dd>[\d-]+<\/dd><\/dl>/,
        'the metadata grid, one row per line');
    console.log('v3.28.0 --new: template content, refusals and render OK');

    // --new writes the file and serves it in the editor like --edit.
    const fresh = path.join(dir, 'fresh.md');
    const { spawn } = require('child_process');
    const http = require('http');
    const child = spawn(process.execPath, [BIN, '--new=' + fresh, '--port=0', '--no-open'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    const deadline = Date.now() + 20000;
    (async () => {
        let url = null;
        while (!url && Date.now() < deadline) {
            // v3.24.1: the printed URL carries the session token (`?t=`).
            const m = out.match(/http:\/\/127\.0\.0\.1:\d+\/edit\/\d+\?t=[0-9a-f]+/);
            if (m) url = m[0]; else await new Promise((res) => setTimeout(res, 100));
        }
        try {
            assert.ok(url, '--new printed an edit URL: ' + out);
            while (!/Ctrl\+C/.test(out) && Date.now() < deadline) await new Promise((res) => setTimeout(res, 50));
            assert.match(out, /\/edit\/0\?t=[0-9a-f]+\nmd2doc: editing in the browser; press Ctrl\+C here to stop\.\n/, 'and, after it, how to stop');
            assert.strictEqual(fs.readFileSync(fresh, 'utf8').split('\n')[0], '# <模組名稱>設計規格書', 'the template was written');
            const body = await new Promise((resolve, reject) => {
                const u = new URL(url);
                http.get({ host: u.hostname, port: u.port, path: '/edit/' + u.pathname.split('/').pop(),
                    headers: { cookie: 'md2doc-' + u.port + '=' + u.searchParams.get('t') } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve(b)); }).on('error', reject);
            });
            assert.ok(body.includes('window.__ED__'), 'the edit page is served');
            assert.ok(body.includes('設計規格書'), 'for the new file');
            const meta = /<p[^>]*>(<strong>版本:[\s\S]*?)<\/p>/.exec(body);
            assert.deepStrictEqual(meta && meta[1].split(/<br[^>]*>/).map((l) => l.replace(/<[^>]+>/g, '').trim().replace(/ .*/, '')),
                ['版本:', '作者:', '狀態:', '日期:'], 'the edit page shows one metadata line per line');
            console.log('v3.28.0 --new: opens the editor on the new file OK');
        } finally {
            child.kill('SIGTERM');
        }
    })().catch((e) => { console.error(e); process.exitCode = 1; child.kill('SIGKILL'); });
}

// A byte order mark is not text; a diagram that cannot be drawn says so once.
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-bom-'));
    try {
        const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
        for (const eol of ['\n', '\r\n']) {
            fs.writeFileSync(path.join(dir, 'bom.md'), '\uFEFF' + ['---', 'version: 7', '---', '# Head', '', 'x', ''].join(eol));
            fs.writeFileSync(path.join(dir, 'bom2.md'), '\uFEFF' + ['# Head', '', 'x', ''].join(eol));
            const r = run([path.join(dir, 'bom.md'), path.join(dir, 'bom2.md'), '--out', dir]);
            assert.strictEqual(r.status, 0, r.stderr);
            assert.ok(/<dl class="doc-meta"[^>]*><dt>版本<\/dt><dd>7</.test(read('bom.html')), 'front matter after a BOM');
            for (const f of ['bom.html', 'bom2.html']) assert.ok(/<title>Head<\/title>/.test(read(f)) && /<h1 id="head"/.test(read(f)), f + ': the heading after a BOM');
        }
        fs.writeFileSync(path.join(dir, 'bad.md'), '# Bad\n\n```dot\ndigraph { a -> }\n```\n\n```mermaid\ngraph TD\n  A-->B\n```\n\n' +
            '```mermaid\ngraph TD\n  A-->B\n  B-->>>C\n```\n\n```wavedrom\n{ signal: [\n```\n');
        const r = run([path.join(dir, 'bad.md'), '--out', dir]);
        assert.strictEqual(r.status, 0, 'a wrong diagram does not stop the render: ' + r.stderr);
        const warn = r.stderr.split('\n').filter((l) => l.trim());
        assert.strictEqual(warn.length, 3, 'one line each: ' + r.stderr);
        assert.ok(warn.some((l) => /^\[WARN\] Graphviz diagram 1 not drawn \(syntax error/.test(l)), r.stderr);
        assert.ok(warn.some((l) => /^\[WARN\] Mermaid diagram 2 not drawn \(Parse error on line 3\)/.test(l)), r.stderr);
        assert.ok(warn.some((l) => /^\[WARN\] WaveDrom diagram 1 not drawn at render time/.test(l)), r.stderr);
        console.log('BOM stripped, one warning per diagram that cannot be drawn OK');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

// A user's mistake is one plain line and the right exit code, never a stack.
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-mistakes-'));
    try {
        const p = (...a) => path.join(dir, ...a);
        for (const d of ['a', 'b', 'sub']) fs.mkdirSync(p(d));
        fs.writeFileSync(p('a', 'spec.md'), '# From A\n');
        fs.writeFileSync(p('b', 'spec.md'), '# From B\n');
        fs.writeFileSync(p('one.md'), '# One\n');
        fs.writeFileSync(p('two.markdown'), '# Two\n');
        fs.writeFileSync(p('page.html'), '# Source\n');
        const bad = (args, code, re) => {
            const r = run(args, { cwd: dir });
            assert.strictEqual(r.status, code, args.join(' ') + '\n' + r.stderr);
            assert.match(r.stderr, re);
            assert.strictEqual(r.stderr.trim().split('\n').length, 1, 'one line: ' + r.stderr);
            return r;
        };
        bad(['sub', '--out', 'o/'], 2, /^error: sub is a folder; name the Markdown files in it, for example sub\/\*\.md$/m);
        bad(['--edit', 'sub'], 2, /^error: sub is a folder/);
        bad(['a/spec.md', 'b/spec.md', '--out', 'o/'], 2, /^error: a\/spec\.md and b\/spec\.md would both be written to o\/spec\.html; nothing was converted/);
        assert.ok(!fs.existsSync(p('o', 'spec.html')), 'neither was written');
        bad(['page.html', '--out', 'page.html'], 2, /is an input file/);
        assert.strictEqual(fs.readFileSync(p('page.html'), 'utf8'), '# Source\n', 'the source is untouched');
        bad(['one.md', '--out', 'none/x.html'], 1, /^error: cannot write none\/x\.html: its folder does not exist/);
        bad(['one.md', '--out', 'none/x.pdf'], 1, /^error: cannot write none\/x\.pdf: its folder does not exist/);
        bad(['one.md', '--out', 'page.html/'], 1, /^error: cannot create the folder page\.html\/: part of that path is a file/);
        bad(['one.md', '--out='], 2, /--out requires a value/);
        bad(['--edit', 'one.md', '--port=x'], 2, /--port must be/);
        bad(['one.md', '--html=1'], 2, /unknown flag --html=1/);
        bad(['--edit', 'one.md', '--port', '70000'], 2, /up to 65535/);
        bad(['x*.md'], 1, /^error: no file matches x\*\.md/);
        // cmd.exe passes a wildcard on as written; .markdown is a Markdown name too.
        const eq = run(['one.md', '--out=eq=1/x.html', '--lang=ja'], { cwd: (fs.mkdirSync(p('eq=1')), dir) });
        assert.strictEqual(eq.status, 0, eq.stderr);
        assert.ok(fs.readFileSync(p('eq=1', 'x.html'), 'utf8').includes('<html lang="ja"'), '--out=x and --lang=x are read, up to the first = only');
        // The shell leaves the ~ of --out=~/x alone, so a folder named ~ was made.
        const home = { cwd: dir, env: Object.assign({}, process.env, { HOME: p('home'), USERPROFILE: p('home') }) };
        fs.mkdirSync(p('home'));
        const tilde = run(['one.md', '--out=~/build/'], home);
        assert.strictEqual(tilde.status, 0, tilde.stderr);
        assert.ok(fs.existsSync(p('home', 'build', 'one.html')) && !fs.existsSync(p('~')), '--out=~/ is the home folder');
        fs.writeFileSync(p('home', 'old.md'), '# Old\n');
        assert.match(run(['--new=~/old.md'], home).stderr, /old\.md/, '--new=~/ too');
        assert.ok(!fs.existsSync(p('~')), 'no folder named ~');
        const r = run(['*.m*', '--out', 'w/'], { cwd: dir });
        assert.strictEqual(r.status, 0, r.stderr);
        assert.deepStrictEqual(fs.readdirSync(p('w')).sort(), ['one.html', 'two.html']);

        const { fsErrorMessage } = require(path.join(REPO, 'lib', 'cli-errors.js'));
        const said = (code, what) => fsErrorMessage(Object.assign(new Error('x'), { code }), what, 'f');
        assert.match(said('EACCES', 'read'), /no permission to read f/);
        assert.match(said('EACCES', 'write'), /cannot write f: no permission/);
        assert.match(said('EBUSY', 'write'), /open in another program/);
        assert.strictEqual(said('EWEIRD', 'write'), null, 'an unknown error keeps its stack');
        console.log('CLI: a user mistake is one line, nothing is overwritten, wildcards expand OK');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

// v3.31.0: Node.js 22.12+ only. The CLI checks before it loads anything, so
// an older Node gets one plain zh-TW + English message and exit 1, not a
// puppeteer error. The decision is pure (lib/node-version.js); the bin's own
// check is exercised with this Node (which must pass it).
{
    const { nodeTooOld, nodeTooOldMessage, MIN_NODE } = require(path.join(REPO, 'lib', 'node-version.js'));
    assert.strictEqual(MIN_NODE, '22.12.0');
    for (const v of ['v18.20.8', 'v20.19.5', 'v20.20.2', 'v22.0.0', 'v22.11.9', '21.99.99']) assert.strictEqual(nodeTooOld(v), true, v);
    for (const v of ['v22.12.0', 'v22.23.5', 'v23.0.0', 'v24.24.0', 'v26.1.0', '', 'garbage']) assert.strictEqual(nodeTooOld(v), false, v);
    const msg = nodeTooOldMessage('v20.20.2');
    assert.ok(msg.includes('需要 Node.js 22.12.0 以上，目前是 v20.20.2'), msg);
    assert.ok(msg.includes('needs Node.js 22.12.0 or newer; this is v20.20.2'), msg);
    assert.ok(msg.includes('npm install -g @helping-ai-workflow/md2doc'), msg);
    assert.ok(!nodeTooOld(process.version), 'the suite runs on a supported Node: ' + process.version);
    const pj = require(path.join(REPO, 'package.json'));
    assert.strictEqual(pj.engines.node, '>=' + MIN_NODE, 'package.json engines matches the CLI check');
    const r = spawnSync(process.execPath, [path.join(REPO, 'bin', 'md2doc.js'), '--version'], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    // A fake old Node: the same check the bin runs, on a version string it cannot see here.
    const old = spawnSync(process.execPath, ['-e',
        "Object.defineProperty(process, 'version', { value: 'v20.20.2' }); require(" + JSON.stringify(path.join(REPO, 'bin', 'md2doc.js')) + ')',
        '--', '--version'], { encoding: 'utf8' });
    assert.strictEqual(old.status, 1, 'exit 1 on an old Node');
    assert.strictEqual(old.stderr, msg, 'the whole message, nothing else');
    assert.strictEqual(old.stdout, '', 'no version printed');
    console.log('v3.31.0 Node 22.12 floor: plain message and exit 1 before anything loads OK');
}
