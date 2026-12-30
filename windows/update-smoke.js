#!/usr/bin/env node
'use strict';

// v3.36.0: md2doc updates itself in place, tested on the Windows runner
// (windows.yml), never on a desktop of the owner's:
//
//   node windows/update-smoke.js <pkg dir> <md2doc.exe built with --features test-update>
//
// <pkg dir> is package.js's --out: the md2doc/ folder and its zip. The zip is
// the "new" version: it is signed here with a throw-away key and served by a
// fake GitHub on 127.0.0.1 (its own process: the launcher's requests must be
// answered while this one waits). Each scenario copies md2doc/ into a fresh
// "old" folder whose md2doc.exe is the test-update build (it reads the fake
// address, the throw-away key and MD2DOC_UPDATE_TEST_CURRENT=0.0.1, so the zip
// counts as newer), runs it, and checks the folder afterwards from the files
// themselves:
//
//   ok           download, then apply: the zip's files in place, logs\ and the
//                person's own files untouched, settings.json's `installed`
//   resume       the connection dropped halfway: the next try asks for the rest
//   signature    a .sig made with another key: refused, nothing changed
//   digest       GitHub's digest disagrees: refused, nothing changed
//   quarantine   a file vanishes after unpacking (antivirus): no swap
//   disk         too little free space: refused before downloading
//   unwritable   the folder denies writes (an ACL): refused before downloading
//   no-auto-install  the file beside md2doc.exe: nothing is downloaded
//   busy         a node.exe still runs from the folder: no swap; then it does
//   crash        the swap killed after two moves: the next launch puts it back
//   new-fails    the new version does not start: put back, `skip`ped
//   at-launch    a staged update is swapped in by the next double-click (B)
//   edit-page    the whole chain through the edit server: POST /api/update/start,
//                progress, POST /api/update/apply, the server ends, the
//                launcher swaps and opens the file again with the new version
//
// Every scenario runs even after a failure; the summary lists each one.

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn, spawnSync, fork } = require('child_process');
const key = require('./update-key.js');

const REPO = 'helping-ai-workflow/md2doc';

// ── the fake GitHub (a child process: `--serve <zip> <sig> <pubhex>`) ──
function serve(zipFile, sigText) {
    const zip = fs.readFileSync(zipFile);
    const version = /v(\d+\.\d+\.\d+)\.zip$/.exec(zipFile)[1];
    const name = path.basename(zipFile);
    const sha = crypto.createHash('sha256').update(zip).digest('hex');
    let cfg = {};
    const log = [];
    const srv = http.createServer((req, res) => {
        const u = req.url;
        log.push(req.method + ' ' + u + (req.headers.range ? ' ' + req.headers.range : ''));
        if (u === '/__config' && req.method === 'POST') {
            let b = '';
            req.on('data', (c) => (b += c));
            req.on('end', () => { cfg = JSON.parse(b || '{}'); log.length = 0; res.end('{}'); });
            return;
        }
        if (u === '/__log') return res.end(JSON.stringify(log));
        const base = 'http://127.0.0.1:' + srv.address().port;
        if (u === `/repos/${REPO}/releases/latest`) {
            res.setHeader('content-type', 'application/json');
            return res.end(JSON.stringify({ tag_name: 'v' + version, assets: [
                { name, size: zip.length, digest: 'sha256:' + (cfg.digest || sha), browser_download_url: base + '/dl/zip' },
                { name: name + '.sig', size: 129, browser_download_url: base + '/dl/sig' },
            ] }));
        }
        if (u === '/dl/zip') { res.statusCode = 302; res.setHeader('location', base + '/blob/zip'); return res.end(); }
        if (u === '/dl/sig') return res.end(cfg.sig || sigText);
        if (u === '/blob/zip') {
            const m = /^bytes=(\d+)-$/.exec(req.headers.range || '');
            const from = m ? Number(m[1]) : 0;
            const body = zip.subarray(from);
            res.statusCode = m ? 206 : 200;
            res.setHeader('content-length', body.length);
            if (cfg.dropAt && !m) {
                // Half the file, then the connection goes: the next try resumes.
                res.write(body.subarray(0, cfg.dropAt));
                setTimeout(() => req.socket.destroy(), 50);
                return undefined;
            }
            if (cfg.slowMs) {
                // The dialog screenshot: slow enough to be seen moving.
                let i = 0;
                const step = Math.ceil(body.length / 40);
                const tick = () => {
                    if (i >= body.length) return res.end();
                    res.write(body.subarray(i, i + step));
                    i += step;
                    setTimeout(tick, cfg.slowMs);
                };
                return tick();
            }
            return res.end(body);
        }
        res.statusCode = 404;
        res.end();
    });
    srv.listen(0, '127.0.0.1', () => process.send({ port: srv.address().port }));
}

if (process.argv[2] === '--serve') {
    serve(process.argv[3], fs.readFileSync(process.argv[4], 'utf8'));
    return;
}

// `--dialog-env <pkg dir> <test exe> <out.json> [bad-signature]`: for
// windows/update-dialog-shot.ps1. Prepares an "old" folder, a settings.json
// that offers the zip's version, and a slow fake GitHub (the progress dialog
// is seen moving), writes the environment the launcher needs to <out.json>,
// and keeps serving until it is killed.
if (process.argv[2] === '--dialog-env') {
    (async () => {
        const [pkgDir, testExe, outJson, mode] = process.argv.slice(3);
        const version = require('../package.json').version;
        const zipFile = path.join(path.resolve(pkgDir), `md2doc-win-x64-v${version}.zip`);
        const work = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-dlg-'));
        const root = path.join(work, 'md2doc');
        copyApp(path.join(path.resolve(pkgDir), 'md2doc'), root);
        fs.copyFileSync(testExe, path.join(root, 'md2doc.exe'));
        const cfg = path.join(work, 'cfg');
        fs.mkdirSync(cfg);
        fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify({ update: { latest: version, lastCheck: Date.now(),
            asset: `https://github.com/${REPO}/releases/download/v${version}/md2doc-win-x64-v${version}.zip` } }));
        const sk = crypto.generateKeyPairSync('ed25519').privateKey;
        const signer = mode === 'bad-signature' ? crypto.generateKeyPairSync('ed25519').privateKey : sk;
        const sigFile = path.join(work, 'sig.txt');
        fs.writeFileSync(sigFile, key.signHex(signer, version, sha(zipFile)) + '\n');
        const server = fork(__filename, ['--serve', zipFile, sigFile], { stdio: 'inherit' });
        const port = await new Promise((r) => server.once('message', (m) => r(m.port)));
        await request(port, 'POST', '/__config', { body: { slowMs: 120 } });
        fs.writeFileSync(outJson, JSON.stringify({ exe: path.join(root, 'md2doc.exe'), version, env: {
            MD2DOC_UPDATE_API: 'http://127.0.0.1:' + port, MD2DOC_UPDATE_TEST_PUBKEY: key.publicHexOf(sk),
            MD2DOC_UPDATE_TEST_CURRENT: '0.0.1', MD2DOC_CONFIG_DIR: cfg } }));
        process.on('SIGTERM', () => { server.kill(); process.exit(0); });
    })().catch((e) => { process.stderr.write(e.stack + '\n'); process.exit(1); });
    return;
}

// ── helpers ──
function copyApp(src, dst) {
    for (const item of ['app', 'runtime', 'md2doc.exe']) {
        fs.cpSync(path.join(src, item), path.join(dst, item), { recursive: true });
    }
}

function sha(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function treeSha(root) {
    return ['md2doc.exe', 'app/bin/md2doc.js', 'app/package.json', 'runtime/node.exe']
        .map((r) => sha(path.join(root, ...r.split('/')))).join(',');
}

function readJson(f) {
    try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; }
}

function run(exe, args, env, timeoutMs = 300000) {
    return new Promise((resolve) => {
        // stdio ignored, as Explorer starts it: with pipes, the wait would
        // also wait for the detached node.exe that inherits them.
        const child = spawn(exe, args, { env, stdio: 'ignore', windowsHide: true });
        const t = setTimeout(() => { child.kill(); resolve({ code: 'timeout' }); }, timeoutMs);
        child.on('exit', (code) => { clearTimeout(t); resolve({ code }); });
        child.on('error', (e) => { clearTimeout(t); resolve({ code: 'error ' + e.message }); });
    });
}

// Stops every node.exe started from <root>\runtime (an edit server the
// launcher opened); the runner's own node is not touched.
function killFrom(root) {
    const node = path.join(root, 'runtime', 'node.exe').replace(/'/g, "''");
    spawnSync('powershell', ['-NoProfile', '-Command',
        `Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${node}' } | Stop-Process -Force`], { stdio: 'ignore' });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(what, fn, ms) {
    const end = Date.now() + ms;
    for (;;) {
        const v = fn();
        if (v) return v;
        if (Date.now() > end) throw new Error('timed out waiting for ' + what);
        await wait(250);
    }
}

function request(port, method, p, { cookie, body } = {}) {
    return new Promise((resolve, reject) => {
        const data = body === undefined ? null : JSON.stringify(body);
        const headers = {};
        if (cookie) headers.cookie = cookie;
        if (data) headers['content-type'] = 'application/json';
        const r = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
            let b = '';
            res.on('data', (c) => (b += c));
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
        });
        r.on('error', reject);
        if (data) r.write(data);
        r.end();
    });
}

async function main([pkgDir, testExe]) {
    if (process.platform !== 'win32') throw new Error('Windows only');
    const version = require('../package.json').version;
    const zipFile = path.join(path.resolve(pkgDir), `md2doc-win-x64-v${version}.zip`);
    const src = path.join(path.resolve(pkgDir), 'md2doc');
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-update-'));
    const sk = crypto.generateKeyPairSync('ed25519').privateKey;
    const pub = key.publicHexOf(sk);
    const sigFile = path.join(work, 'sig.txt');
    fs.writeFileSync(sigFile, key.signHex(sk, version, sha(zipFile)) + '\n');
    const other = crypto.generateKeyPairSync('ed25519').privateKey;
    const badSig = key.signHex(other, version, sha(zipFile)) + '\n';
    const newSha = treeSha(src);

    const server = fork(__filename, ['--serve', zipFile, sigFile], { stdio: 'inherit' });
    const port = await new Promise((r) => server.once('message', (m) => r(m.port)));
    const config = (c) => request(port, 'POST', '/__config', { body: c || {} });
    // What the launcher asked (the harness's own /__ requests left out).
    const serverLog = async () => JSON.parse((await request(port, 'GET', '/__log')).body).filter((l) => !/ \/__/.test(l));

    const results = [];
    const facts = {};
    async function scenario(name, fn) {
        const dir = path.join(work, name);
        const root = path.join(dir, 'md2doc');
        const cfg = path.join(dir, 'cfg');
        fs.mkdirSync(cfg, { recursive: true });
        copyApp(src, root);
        fs.copyFileSync(testExe, path.join(root, 'md2doc.exe'));
        fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
        fs.writeFileSync(path.join(root, 'logs', 'keep.log'), 'keep');
        fs.writeFileSync(path.join(root, 'my notes.md'), '# mine\n');
        const doc = path.join(dir, 'doc.md');
        fs.writeFileSync(doc, '# Doc\n\nAlpha.\n');
        const oldSha = treeSha(root);
        const env = Object.assign({}, process.env, {
            MD2DOC_UPDATE_API: 'http://127.0.0.1:' + port,
            MD2DOC_UPDATE_TEST_PUBKEY: pub,
            MD2DOC_UPDATE_TEST_CURRENT: '0.0.1',
            MD2DOC_CONFIG_DIR: cfg,
            MD2DOC_LAUNCHER_NO_DIALOG: '1',
            MD2DOC_LAUNCHER_NO_OPEN: '1',
        });
        const exe = path.join(root, 'md2doc.exe');
        const progress = () => readJson(path.join(root, '_update', 'progress.json')) || {};
        const settings = () => (readJson(path.join(cfg, 'settings.json')) || {}).update || {};
        const untouched = () => {
            if (fs.readFileSync(path.join(root, 'logs', 'keep.log'), 'utf8') !== 'keep') throw new Error('logs\\keep.log changed');
            if (fs.readFileSync(path.join(root, 'my notes.md'), 'utf8') !== '# mine\n') throw new Error('my notes.md changed');
        };
        const t = { dir, root, cfg, doc, env, exe, progress, settings, untouched, oldSha, newSha,
            isOld: () => treeSha(root) === oldSha, isNew: () => treeSha(root) === newSha };
        const start = Date.now();
        await config({});
        try {
            await fn(t);
            results.push([name, 'ok', Date.now() - start]);
        } catch (e) {
            results.push([name, 'FAIL ' + e.message, Date.now() - start]);
            const log = path.join(root, '_update', 'update.log');
            if (fs.existsSync(log)) process.stdout.write(`--- ${name}: update.log ---\n${fs.readFileSync(log, 'utf8')}\n`);
        } finally {
            killFrom(root);
        }
    }
    const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
    const expectCode = (r, want, what) => expect(r.code === want, `${what} exited ${r.code}, expected ${want}`);

    await scenario('ok', async (t) => {
        expectCode(await run(t.exe, ['--update-download'], t.env), 0, '--update-download');
        expect(t.progress().phase === 'ready', 'progress ' + JSON.stringify(t.progress()));
        expect(t.isOld(), 'a download changed the running version');
        const log = await serverLog();
        expect(log.includes('GET /dl/zip') && log.includes('GET /blob/zip'), 'the redirect was followed: ' + log.join(' | '));
        const a = Date.now();
        expectCode(await run(t.exe, ['--update-apply'], t.env), 0, '--update-apply');
        facts.applyMs = Date.now() - a;
        expect(t.isNew(), 'the zip\'s files are not in place');
        t.untouched();
        expect(!fs.existsSync(path.join(t.root, '_update', 'stage')), 'the stage is left');
        const old = path.join(t.root, '_old');
        expect(!fs.existsSync(old) || fs.readdirSync(old).every((n) => n === 'md2doc.exe'), '_old holds more than the old exe');
        expect(t.settings().installed && t.settings().installed.version === version, 'installed: ' + JSON.stringify(t.settings()));
        const status = path.join(t.dir, 'status.json');
        expectCode(await run(t.exe, ['--status-json', status], t.env), 0, 'the new --status-json');
        expect(readJson(status).version === version, 'the new exe says ' + JSON.stringify(readJson(status)));
    });

    await scenario('resume', async (t) => {
        await config({ dropAt: Math.floor(fs.statSync(zipFile).size / 2) });
        expectCode(await run(t.exe, ['--update-download'], t.env), 1, 'the cut download');
        expect(t.progress().error === 'network', 'error ' + t.progress().error);
        const part = path.join(t.root, '_update', 'download.part');
        expect(fs.existsSync(part) && fs.statSync(part).size > 0, 'no part kept');
        facts.resumeFrom = fs.statSync(part).size;
        await config({});
        expectCode(await run(t.exe, ['--update-download'], t.env), 0, 'the resumed download');
        expect((await serverLog()).some((l) => l === `GET /blob/zip bytes=${facts.resumeFrom}-`), 'no Range request: ' + (await serverLog()).join(' | '));
        expect(t.progress().phase === 'ready', 'not ready');
    });

    for (const [name, cfgOver, code] of [['signature', { sig: badSig }, 'signature'], ['digest', { digest: 'a'.repeat(64) }, 'digest']]) {
        await scenario(name, async (t) => {
            await config(cfgOver);
            expectCode(await run(t.exe, ['--update-download'], t.env), 1, '--update-download');
            expect(t.progress().error === code, 'error ' + t.progress().error);
            expect(!fs.existsSync(path.join(t.root, '_update', 'ready.json')), 'staged anyway');
            expect(!fs.existsSync(path.join(t.root, '_update', 'download.part')), 'the refused download is kept');
            expect(t.isOld(), 'changed');
            t.untouched();
        });
    }

    await scenario('quarantine', async (t) => {
        const env = Object.assign({}, t.env, { MD2DOC_UPDATE_TEST_DROP: 'runtime/node.exe' });
        expectCode(await run(t.exe, ['--update-download'], env), 1, '--update-download');
        expect(t.progress().error === 'quarantine' && t.progress().detail === 'runtime/node.exe', JSON.stringify(t.progress()));
        expect(t.isOld(), 'changed');
    });

    await scenario('disk', async (t) => {
        const env = Object.assign({}, t.env, { MD2DOC_UPDATE_TEST_FREE: '1000' });
        expectCode(await run(t.exe, ['--update-download'], env), 1, '--update-download');
        expect(t.progress().error === 'disk' && t.progress().free === 1000 && t.progress().need > 1000, JSON.stringify(t.progress()));
        expect(!(await serverLog()).some((l) => l.includes('/blob/zip')), 'downloaded anyway');
    });

    await scenario('unwritable', async (t) => {
        const user = process.env.USERNAME;
        const icacls = (args) => spawnSync('icacls', [t.root].concat(args), { encoding: 'utf8' });
        const deny = icacls(['/deny', `${user}:(WD,AD)`]);
        expect(deny.status === 0, 'icacls /deny: ' + deny.stdout + deny.stderr);
        try {
            expectCode(await run(t.exe, ['--update-download'], t.env), 1, '--update-download');
            expect(!(await serverLog()).some((l) => l.includes('/blob/zip')), 'downloaded anyway');
        } finally {
            icacls(['/remove:d', user]);
        }
        expect(t.isOld(), 'changed');
    });

    await scenario('no-auto-install', async (t) => {
        fs.writeFileSync(path.join(t.root, 'no-auto-install'), '');
        expectCode(await run(t.exe, ['--update-download'], t.env), 1, '--update-download');
        expect((await serverLog()).length === 0, 'asked GitHub anyway');
    });

    await scenario('busy', async (t) => {
        expectCode(await run(t.exe, ['--update-download'], t.env), 0, '--update-download');
        const held = spawn(path.join(t.root, 'runtime', 'node.exe'), ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });
        await wait(500);
        try {
            const env = Object.assign({}, t.env, { MD2DOC_UPDATE_TEST_BUSY_MS: '2000' });
            expectCode(await run(t.exe, ['--update-apply'], env), 1, 'apply while busy');
            expect(t.progress().error === 'busy', 'error ' + t.progress().error);
            expect(t.isOld(), 'swapped while node ran from the folder');
        } finally {
            held.kill();
        }
        await wait(1000);
        expectCode(await run(t.exe, ['--update-apply'], t.env), 0, 'apply once it ended');
        expect(t.isNew(), 'not swapped after');
    });

    await scenario('crash', async (t) => {
        expectCode(await run(t.exe, ['--update-download'], t.env), 0, '--update-download');
        const env = Object.assign({}, t.env, { MD2DOC_UPDATE_TEST_CRASH_AFTER: '2' });
        expectCode(await run(t.exe, ['--update-apply'], env), 9, 'the killed swap');
        expect(fs.existsSync(path.join(t.root, '_update', 'journal.json')), 'no journal');
        expect(fs.existsSync(t.exe), 'no md2doc.exe left to double-click');
        // The next double-click: puts it back, then opens the file as usual.
        expectCode(await run(t.exe, ['--', t.doc], t.env), 0, 'the next launch');
        expect(!fs.existsSync(path.join(t.root, '_update', 'journal.json')), 'the journal is left');
        expect(t.isOld(), 'not put back');
        t.untouched();
        expect(t.settings().failed && t.settings().failed.code === 'interrupted', JSON.stringify(t.settings()));
        expect(fs.existsSync(path.join(t.root, '_update', 'ready.json')), 'the stage was not kept for another try');
    });

    await scenario('new-fails', async (t) => {
        expectCode(await run(t.exe, ['--update-download'], t.env), 0, '--update-download');
        const env = Object.assign({}, t.env, { MD2DOC_UPDATE_TEST_NEW_FAILS: '1' });
        expectCode(await run(t.exe, ['--update-apply'], env), 1, '--update-apply');
        expect(t.isOld(), 'not put back');
        t.untouched();
        const s = t.settings();
        expect(s.failed && s.failed.code === 'new-fails' && s.skip === version, JSON.stringify(s));
    });

    await scenario('at-launch', async (t) => {
        expectCode(await run(t.exe, ['--update-download'], t.env), 0, '--update-download');
        expectCode(await run(t.exe, ['--', t.doc], t.env), 0, 'the double-click');
        expect(t.isNew(), 'the staged update was not swapped in');
        expect(t.settings().installed && t.settings().installed.version === version, JSON.stringify(t.settings()));
        // The new md2doc.exe opened the file: its log has the edit URL.
        await until('the new version\'s edit URL', () => fs.readdirSync(path.join(t.root, 'logs'))
            .some((n) => /http:\/\/127\.0\.0\.1:\d+\/edit\//.test(fs.readFileSync(path.join(t.root, 'logs', n), 'utf8'))), 60000);
    });

    await scenario('edit-page', async (t) => {
        // Opened by md2doc.exe, with a draw.io picture: ending the session for
        // the update also closes the headless browser that drew it, without a
        // window (windows/quiet-smoke.js watches, v3.48.1).
        fs.copyFileSync(path.join(__dirname, 'fixtures', 'single.drawio'), path.join(path.dirname(t.doc), 'single.drawio'));
        fs.appendFileSync(t.doc, '\n![diagram](single.drawio)\n');
        const logs = () => fs.readdirSync(path.join(t.root, 'logs')).map((n) => fs.readFileSync(path.join(t.root, 'logs', n), 'utf8')).join('\n');
        expectCode(await run(t.exe, [t.doc], t.env), 0, 'opening the document');
        const url = await until('the edit URL', () => (/http:\/\/127\.0\.0\.1:(\d+)\/edit\/0\?t=\S+/.exec(logs()) || [])[0], 60000);
        const pid = Number(/child pid: (\d+)/.exec(logs())[1]);
        const alive = () => { try { process.kill(pid, 0); return true; } catch (e) { return false; } };
        const sport = Number(/:(\d+)\//.exec(url)[1]);
        const first = await request(sport, 'GET', url.slice(url.indexOf('/edit')));
        const cookie = String(first.headers['set-cookie'] || '').split(';')[0];
        expect(first.status === 302 && cookie, 'no session cookie');
        const page = await request(sport, 'GET', '/edit/0', { cookie });
        const ed = JSON.parse(/window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(page.body)[1].replace(/\\u003c/g, '<'));
        expect(ed.update && ed.update.install === 'install', 'the page cannot install: ' + JSON.stringify(ed.update));
        expect((await request(sport, 'POST', '/api/update/start', { cookie, body: {} })).status === 200, 'start');
        await until('ready', () => t.progress().phase === 'ready' || t.progress().phase === 'error', 120000);
        expect(t.progress().phase === 'ready', JSON.stringify(t.progress()));
        const drew = spawnSync('powershell', ['-NoProfile', '-Command',
            `(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}' | Where-Object { $_.CommandLine -match '--headless' }).ProcessId`], { encoding: 'utf8' });
        expect(/\d/.test(drew.stdout), 'no headless browser drew the draw.io picture');
        expect((await request(sport, 'POST', '/api/update/apply', { cookie, body: {} })).status === 200, 'apply');
        await until('the edit server to end', () => !alive(), 15000);
        await until('the swap', () => t.isNew() && t.settings().installed, 120000);
        expect(logs().includes('closing this editor session for the update'), 'its closing line: ' + logs());
        // v3.36.0 batch 2: the launcher started the session again from its
        // resume note, with the new version, on the SAME port and token: the
        // waiting tab's cookie opens it, and the page gets its place.
        let back = null;
        for (let i = 0; i < 240 && !back; i++) {
            const r = await request(sport, 'GET', '/edit/0', { cookie }).catch(() => null);
            if (r && r.status === 200) back = r;
            else await wait(500);
        }
        expect(back, 'the session did not come back on port ' + sport);
        const ed2 = JSON.parse(/window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(back.body)[1].replace(/\\u003c/g, '<'));
        expect(ed2.update && ed2.update.current === version, 'the page is the new version: ' + JSON.stringify(ed2.update && ed2.update.current));
        const sessions = path.join(t.cfg, 'sessions');
        expect(!fs.readdirSync(sessions).some((n) => /^resume-|^update-plan-/.test(n)), 'the resume notes (they hold the token) are gone: ' + fs.readdirSync(sessions));
    });

    server.kill();
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5 });
    process.stdout.write('\nupdate-smoke summary:\n');
    for (const [name, res, ms] of results) process.stdout.write(`  ${res === 'ok' ? 'ok  ' : 'FAIL'} ${name} (${(ms / 1000).toFixed(1)} s)${res === 'ok' ? '' : ': ' + res.slice(5)}\n`);
    process.stdout.write('facts: ' + JSON.stringify(Object.assign({ version, zipBytes: fs.statSync(zipFile).size }, facts)) + '\n');
    return results.every((r) => r[1] === 'ok') ? 0 : 1;
}

main(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
    process.stderr.write(`[update-smoke] error: ${e.stack || e.message}\n`);
    process.exit(1);
});
