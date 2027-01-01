#!/usr/bin/env node
'use strict';

// v3.48.1: md2doc shows no console window, tested the way a person uses it
// (windows.yml; CI only, because it ends every Edge on the machine):
//
//   node windows/quiet-smoke.js <md2doc folder> [-- <command> <args>...]
//
// Opens a document with a draw.io picture through md2doc.exe in the real
// browser, closes the browser, twice; then writes a PDF and reads an old version
// from Git. The command after
// `--` (update-smoke.js: the update and the documents it opens again) runs
// under the same watch. window-watch.ps1 lists every window that appears
// meanwhile; one of a console's classes fails the run, with its step.
//
// Every process starts with __COMPAT_LAYER, as from a double-click in Explorer.
// The runner itself has a console, so commands of these scripts open none; a
// `cmd` started on purpose first shows that the watch would see one.

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CONSOLE = /^(ConsoleWindowClass|PseudoConsoleWindow|CASCADIA_HOSTING_WINDOW_CLASS)$/;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function ps(command) {
    const r = spawnSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8' });
    return String(r.stdout || '').trim();
}

async function until(what, fn, ms) {
    const end = Date.now() + ms;
    for (;;) {
        const v = fn();
        if (v) return v;
        if (Date.now() > end) throw new Error('timed out waiting for ' + what);
        await wait(500);
    }
}

async function main(argv) {
    if (process.platform !== 'win32' || !process.env.CI) throw new Error('runs on a Windows CI machine only (it ends every Edge)');
    const cut = argv.indexOf('--');
    const folder = path.resolve(argv[0]);
    const extra = cut === -1 ? [] : argv.slice(cut + 1);
    const exe = path.join(folder, 'md2doc.exe');
    const env = { ...process.env, MD2DOC_LAUNCHER_NO_DIALOG: '1', __COMPAT_LAYER: 'DetectorsAppHealth' };

    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-quiet-'));
    const docs = path.join(work, 'docs');
    fs.cpSync(path.join(__dirname, 'fixtures'), docs, { recursive: true });
    const doc = path.join(docs, 'smoke.md');

    const seen = path.join(work, 'windows.jsonl');
    const stop = path.join(work, 'stop');
    const watch = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
        path.join(__dirname, 'window-watch.ps1'), '-Out', seen, '-Stop', stop], { stdio: 'inherit' });
    const ended = new Promise((r) => watch.on('exit', r));
    const steps = [];
    const step = (name) => { steps.push([Date.now(), name]); process.stdout.write('[quiet] ' + name + '\n'); };
    const problems = [];

    // The edit servers of this folder, and the headless browsers they started.
    const servers = () => ps(`Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '${folder}\\*' } | ForEach-Object Id`)
        .split(/\s+/).filter(Boolean);
    const browsersOf = (pids) => ps(`Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match '--headless' -and @(${pids.join(',')}) -contains $_.ParentProcessId } | ForEach-Object ProcessId`)
        .split(/\s+/).filter(Boolean);

    try {
        await until('the window watch', () => fs.existsSync(seen + '.ready'), 60000);
        step('control');
        ps("Start-Process cmd -ArgumentList '/c','ping -n 2 127.0.0.1'");
        await wait(3000);
        for (const n of [1, 2]) {
            step(`open ${n}`);
            const r = spawnSync(exe, [doc], { env, stdio: 'ignore', timeout: 60000 });
            if (r.status !== 0) throw new Error(`md2doc.exe exited ${r.status}`);
            const pids = await until('the edit server', () => { const p = servers(); return p.length && p; }, 20000);
            // Without a browser of its own there is nothing to close quietly.
            const own = await until('the headless browser that draws draw.io', () => { const b = browsersOf(pids); return b.length && b; }, 40000);
            await wait(2000);
            step(`close ${n}`);
            ps("Get-CimInstance Win32_Process | Where-Object { $_.Name -in 'msedge.exe','chrome.exe','firefox.exe' -and $_.CommandLine -notmatch 'headless|puppeteer' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }");
            await until('the edit server to end after its page closed', () => servers().length === 0, 60000);
            await wait(2000);
            const left = ps(`Get-Process -Id ${own.join(',')} -ErrorAction SilentlyContinue | ForEach-Object Id`);
            if (left) problems.push(`close ${n}: the headless browser ${left} still runs`);
        }
        step('pdf');
        const pdf = path.join(docs, 'smoke.pdf');
        spawnSync(exe, ['--pdf', doc], { env, stdio: 'ignore', timeout: 90000 });
        await until('the PDF', () => fs.existsSync(pdf), 30000);
        await wait(2000);
        // 比較版本 reads the file's history: Git for Windows, run from a server that
        // has no console (`detached`), so that one of Git's own would show.
        step('git');
        const git = (...args) => { const r = spawnSync('git', ['-c', 'user.name=ci', '-c', 'user.email=ci@example.invalid', ...args], { cwd: docs, encoding: 'utf8' }); if (r.status !== 0) throw new Error('git ' + args[0] + ': ' + r.stderr); };
        git('init', '-q'); git('add', 'smoke.md'); git('commit', '-q', '-m', 'first');
        const said = path.join(work, 'git.json');
        const reader = spawn(process.execPath, ['-e', `const V = require(process.argv[1]); const fs = require('fs');
            V.listVersions(process.argv[2]).then(async (l) => { const v = await V.readVersion(process.argv[2], l[0].id); return { names: l.map((x) => x.name), same: v.text.replace(/\\r/g, '') === fs.readFileSync(process.argv[2], 'utf8').replace(/\\r/g, '') }; })
                .catch((e) => ({ error: e.message })).then((r) => fs.writeFileSync(process.argv[3], JSON.stringify(r)));`,
        path.join(__dirname, '..', 'lib', 'editor', 'old-versions.js'), doc, said], { detached: true, stdio: 'ignore' });
        await new Promise((r) => reader.on('exit', r));
        const answer = fs.existsSync(said) ? fs.readFileSync(said, 'utf8') : 'nothing';
        if (answer !== '{"names":["first"],"same":true}') problems.push('the old version in Git was not read: ' + answer);
        await wait(2000);
        if (extra.length) {
            step(path.basename(extra[1] || extra[0]));
            const r = spawnSync(extra[0], extra.slice(1), { env, stdio: 'inherit' });
            if (r.status !== 0) problems.push(`${extra.join(' ')} exited ${r.status}`);
            await wait(2000);
        }
    } catch (e) {
        problems.push(e.message);
    } finally {
        fs.writeFileSync(stop, '');
        await ended;
    }

    const rows = fs.existsSync(seen) ? fs.readFileSync(seen, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    const consoles = rows.filter((w) => CONSOLE.test(w.cls))
        .map((w) => ({ ...w, step: (steps.filter(([t]) => t <= w.t).pop() || [0, 'before'])[1] }));
    if (!consoles.some((w) => w.step === 'control')) problems.push('the watch did not see the control window: this run proves nothing');
    for (const w of consoles.filter((x) => x.step !== 'control')) {
        problems.push(`a console window appeared during "${w.step}" (${((w.t - steps[0][0]) / 1000).toFixed(1)} s, ${w.cls}, ${w.name} ${w.pid}, "${w.title}")`);
    }
    if (problems.length) {
        process.stderr.write('[quiet] FAIL\n' + problems.map((p) => '  ' + p + '\n').join(''));
        return 1;
    }
    process.stdout.write(`[quiet] no console window in ${steps.length - 1} steps (${rows.length} windows seen)\n`);
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
    return 0;
}

main(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
    process.stderr.write(`[quiet] error: ${e.stack || e.message}\n`);
    process.exit(1);
});
