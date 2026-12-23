#!/usr/bin/env node
'use strict';

// WSL smoke test of an unzipped portable folder (v3.22.0). Windows only, with
// a WSL distro installed:
//
//   node windows/wsl-smoke.js <md2doc-folder> <distro>
//
// The Windows app opens a .md that lives INSIDE the distro, the way Explorer
// hands it over: a \\wsl.localhost\<distro>\… (or \\wsl$\<distro>\…) path to
// Windows node. Everything below is done from Windows through that path, and
// every result is checked from inside the distro (wsl.exe), never through the
// same path it was written by:
//
//   - render HTML (relative image, every diagram kind, draw.io through Edge)
//     and export PDF into the distro, through both the wsl.localhost and the
//     wsl$ spelling;
//   - the launcher (MD2DOC_LAUNCHER_NO_OPEN / _NO_DIALOG) on the file, plain
//     and in its \\?\UNC\ form; the edit page; a save (the bytes, LF, the
//     Linux mode, owner and inode: written in place); a second save straight
//     after on the returned mtime (no false conflict);
//   - an edit made inside the distro, then a save from the stale page: 409;
//     the same with the mtime put back (`touch -r`): still 409;
//   - an image pasted through /api/asset lands in the distro's assets/, and
//     DELETE takes it back; a Graphviz preview in the worker; a draw.io file
//     edited inside the distro is reported stale on the next /api/ping;
//   - symlinks inside the distro (relative and absolute): Windows cannot
//     follow them, so md2doc must answer "input not found" with the WSL hint
//     (lib/wsl-path.js), never a crash, and the launcher's log must say why;
//   - the npm md2doc run INSIDE the distro hands its edit URL to Windows
//     (lib/editor/open.js): the command it picks, run from the distro, makes
//     the default browser ask for that URL, `?t=` and all;
//   - a stopped distro (wsl --terminate): the launcher still gets its URL.
//
// Every check runs even when an earlier one failed, so one CI run reports
// all of them; a JSON block of measured facts (the WSL version that really
// ran, mtimes, modes, timings) is printed at the end. Exit 1 if any check
// failed. An infrastructure failure (no distro, wsl.exe missing, the distro's
// files not reachable through \\wsl…) is a FAIL with its own message, never a
// skip.

const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');
const { htmlProblems, newestLog, eolOf } = require('./smoke.js');
const { resolveViewerCommand } = require('../lib/editor/open.js');

// ── Pure helpers (unit-tested on every platform by test/windows-package.test.js) ──

// `uname -r` inside the distro → the WSL version that actually ran. WSL 2
// kernels are Microsoft's own build ("…-microsoft-standard-WSL2"); WSL 1 has
// no Linux kernel and reports the emulated "4.4.0-…-Microsoft".
function wslVersionOf(kernel) {
    const k = String(kernel || '');
    if (/microsoft-standard/i.test(k) || /WSL2/i.test(k)) return 2;
    if (/Microsoft/.test(k)) return 1;
    return null;
}

// The two Explorer spellings of a distro's root.
function uncRoots(distro) {
    return { localhost: `\\\\wsl.localhost\\${distro}`, dollar: `\\\\wsl$\\${distro}` };
}

// A Linux absolute path under a UNC root: '/root/a b/x.md' → '\\wsl.localhost\D\root\a b\x.md'.
function toUnc(root, linuxPath) {
    return root + linuxPath.split('/').join('\\');
}

// ── Windows run ──

const results = [];
const facts = {};

async function check(name, fn) {
    const t0 = Date.now();
    try {
        const detail = await fn();
        results.push({ name, ok: true });
        process.stdout.write(`[wsl-smoke] ok   ${name}${detail ? ' — ' + detail : ''} (${Date.now() - t0} ms)\n`);
    } catch (e) {
        results.push({ name, ok: false, error: e.message });
        process.stdout.write(`[wsl-smoke] FAIL ${name} — ${e.message} (${Date.now() - t0} ms)\n`);
    }
}

function fail(msg) {
    throw new Error(msg);
}

let DISTRO = null;

// sh -c <script> inside the distro, positional arguments as $1…; stdin optional.
function lx(script, args = [], input) {
    const r = spawnSync('wsl.exe', ['-d', DISTRO, '--exec', 'sh', '-c', script, 'sh', ...args], {
        env: { ...process.env, WSL_UTF8: '1' },
        input,
        encoding: input === undefined ? 'utf8' : undefined,
        timeout: 120000,
        maxBuffer: 64 * 1024 * 1024,
    });
    if (r.error) fail(`wsl.exe: ${r.error.message}`);
    const out = Buffer.isBuffer(r.stdout) ? r.stdout.toString('utf8') : r.stdout;
    const err = Buffer.isBuffer(r.stderr) ? r.stderr.toString('utf8') : r.stderr;
    if (r.status !== 0) fail(`in ${DISTRO}: \`${script}\` exited ${r.status}: ${err || out}`);
    return out;
}

// The file's bytes as the distro sees them (base64 through stdout, so CR/LF survive).
function lxBytes(linuxPath) {
    return Buffer.from(lx('base64 -w0 "$1"', [linuxPath]).trim(), 'base64');
}

function lxStat(linuxPath) {
    // mode, uid, gid, inode, links, type, mtime (s.ns)
    const [mode, uid, gid, ino, links, ...rest] = lx('stat -c "%a %u %g %i %h %F|%y" "$1"', [linuxPath]).trim().split(' ');
    const [type, mtime] = rest.join(' ').split('|');
    return { mode, uid, gid, ino, links, type, mtime };
}

function findEdge() {
    const rel = path.join('Microsoft', 'Edge', 'Application', 'msedge.exe');
    for (const r of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]) {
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
    spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
        `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | ` +
        'ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }'],
    { stdio: 'inherit' });
}

const sessions = [];

// The launcher on `file`, as Explorer would start it. Returns { url, port, ms, log }.
// stdio 'ignore': the launcher hands its own handles on to the detached node
// it starts, so with pipes spawnSync would wait for that node (the first run
// of this script measured every launch at its 120 s timeout that way).
// Explorer gives the launcher no stdio at all, which 'ignore' matches.
function launch(folder, file, expectExit = 0) {
    const logsDir = path.join(folder, 'logs');
    const before = fs.existsSync(logsDir) ? new Set(fs.readdirSync(logsDir)) : new Set();
    const t0 = Date.now();
    const r = spawnSync(path.join(folder, 'md2doc.exe'), [file], {
        env: { ...process.env, MD2DOC_LAUNCHER_NO_OPEN: '1', MD2DOC_LAUNCHER_NO_DIALOG: '1' },
        stdio: 'ignore',
        timeout: 120000,
    });
    const ms = Date.now() - t0;
    const fresh = fs.existsSync(logsDir) ? fs.readdirSync(logsDir).filter((n) => !before.has(n)) : [];
    const logName = newestLog(fresh);
    const log = logName ? fs.readFileSync(path.join(logsDir, logName), 'utf8') : '(no log)';
    if (r.status !== expectExit) fail(`launcher exited ${r.status} (expected ${expectExit}) after ${ms} ms on ${file}\n${log}`);
    if (expectExit !== 0) return { ms, log };
    const m = /^(http:\/\/127\.0\.0\.1:(\d+)\/edit\/\S+)/m.exec(log);
    if (!m) fail(`no edit URL in ${logName}\n${log}`);
    sessions.push(m[2]);
    return { url: m[1], port: m[2], ms, log };
}

async function editState(url) {
    const page = await openEditPage(url);
    if (page.status !== 200) fail(`GET ${url} → ${page.status} ${page.body.slice(0, 300)}`);
    const ed = /window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(page.body);
    if (!ed) fail(`the edit page has no window.__ED__`);
    return { state: JSON.parse(ed[1].replace(/\\u003c/g, '<')), html: page.body };
}

function save(url, state, content, baseMtimeMs) {
    return request('POST', new URL('/api/save', url).href,
        { fileId: state.fileId, content, baseMtimeMs: baseMtimeMs === undefined ? state.mtimeMs : baseMtimeMs });
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

// The same file's mtimeMs from Windows, read `n` times `gapMs` apart.
async function mtimes(file, n, gapMs) {
    const out = [];
    for (let i = 0; i < n; i++) {
        out.push(fs.statSync(file).mtimeMs);
        if (i < n - 1) await sleep(gapMs);
    }
    return out;
}

async function main(argv) {
    if (process.platform !== 'win32') fail('windows/wsl-smoke.js runs on Windows only');
    const [folderArg, distro] = argv;
    if (!folderArg || !distro) fail('usage: node windows/wsl-smoke.js <md2doc-folder> <distro>');
    DISTRO = distro;
    const folder = path.resolve(folderArg);
    const node = path.join(folder, 'runtime', 'node.exe');
    const script = path.join(folder, 'app', 'bin', 'md2doc.js');
    for (const p of [node, script, path.join(folder, 'md2doc.exe')]) {
        if (!fs.existsSync(p)) fail('missing from the folder: ' + p);
    }
    const edge = findEdge();
    if (!edge) fail('Microsoft Edge not found; the draw.io / PDF checks need it');

    // ── Infrastructure: any failure here is fatal, with a message that says so ──
    let home, roots, ROOT;
    try {
        const kernel = lx('uname -r').trim();
        facts.kernel = kernel;
        facts.wslVersion = wslVersionOf(kernel);
        const l = spawnSync('wsl.exe', ['-l', '-v'], { env: { ...process.env, WSL_UTF8: '1' }, encoding: 'utf8' });
        facts.wslList = String(l.stdout || '').replace(/\0/g, '').trim();
        const v = spawnSync('wsl.exe', ['--version'], { env: { ...process.env, WSL_UTF8: '1' }, encoding: 'utf8' });
        facts.wslVersionOutput = String(v.stdout || '').replace(/\0/g, '').trim().split(/\r?\n/).slice(0, 3).join(' | ');
        facts.osRelease = lx('. /etc/os-release && printf %s "$PRETTY_NAME"');
        facts.user = lx('id -un').trim();
        home = lx('printf %s "$HOME"');
        roots = uncRoots(distro);
        facts.reachable = {};
        // A directory, not /etc/os-release: that one is a symlink in Ubuntu
        // (../usr/lib/os-release), and how Windows sees a Linux symlink is one
        // of the things measured below, not a precondition.
        for (const [k, r] of Object.entries(roots)) facts.reachable[k] = fs.existsSync(r + '\\etc');
        try { facts.osReleaseSymlinkFromWindows = fs.readFileSync(roots.localhost + '\\etc\\os-release', 'utf8').length + ' bytes'; } catch (e) { facts.osReleaseSymlinkFromWindows = 'error: ' + e.code; }
        if (!facts.reachable.localhost && !facts.reachable.dollar) fail(`neither ${roots.localhost} nor ${roots.dollar} is reachable`);
        ROOT = facts.reachable.localhost ? roots.localhost : roots.dollar;
    } catch (e) {
        fail(`WSL infrastructure is not usable (this is the runner's WSL, not md2doc): ${e.message}`);
    }
    process.stdout.write(`[wsl-smoke] WSL ${facts.wslVersion} (${facts.kernel}), ${facts.osRelease}, user ${facts.user}, through ${ROOT}\n`);

    // The work folder inside the distro: a space and CJK in it on purpose.
    const dir = `${home}/md2doc wsl 測試`;
    lx('rm -rf "$1" && mkdir -p "$1"', [dir]);
    const fixtures = path.join(__dirname, 'fixtures');
    for (const name of ['smoke.md', 'dot.png', 'single.drawio']) {
        lx('cat > "$1"', [`${dir}/${name}`], fs.readFileSync(path.join(fixtures, name)));
    }
    // A Linux mode the default umask would never give, so a reset is visible.
    lx('chmod 0640 "$1/smoke.md" && cp "$1/smoke.md" "$1/edit.md" && chmod 0640 "$1/edit.md"', [dir]);
    lx('ln -s smoke.md "$1/rel-link.md" && ln -s "$1/smoke.md" "$1/abs-link.md"', [dir]);
    const md = toUnc(ROOT, `${dir}/smoke.md`);
    const editMd = toUnc(ROOT, `${dir}/edit.md`);
    const winDir = toUnc(ROOT, dir);

    await check('the distro file is readable through its UNC path', () => {
        const a = fs.readFileSync(md);
        const b = lxBytes(`${dir}/smoke.md`);
        if (!a.equals(b)) fail('the bytes Windows reads differ from the bytes the distro has');
        facts.realpath = {};
        for (const [k, fn] of [['js', fs.realpathSync], ['native', fs.realpathSync.native]]) {
            try { facts.realpath[k] = fn(winDir); } catch (e) { facts.realpath[k] = 'error: ' + e.code; }
        }
        return `${a.length} bytes`;
    });

    await check('render HTML into the distro (relative image, every diagram kind, draw.io through Edge)', () => {
        const out = toUnc(ROOT, `${dir}/smoke.html`);
        const r = spawnSync(node, [script, md, '--out', out], {
            env: { ...process.env, PUPPETEER_EXECUTABLE_PATH: edge }, encoding: 'utf8', timeout: 240000,
        });
        if (r.status !== 0) fail(`render exited ${r.status}\n${r.stdout}${r.stderr}`);
        const html = lxBytes(`${dir}/smoke.html`).toString('utf8');
        const problems = htmlProblems(html);
        if (problems.length) fail(`missing or failed: ${problems.join(', ')}\n${r.stderr}`);
        return `${html.length} chars`;
    });

    await check('render HTML through the \\\\wsl$ spelling', () => {
        if (!facts.reachable.dollar) fail(`${roots.dollar} is not reachable`);
        const out = toUnc(roots.dollar, `${dir}/dollar.html`);
        const r = spawnSync(node, [script, toUnc(roots.dollar, `${dir}/smoke.md`), '--out', out], {
            env: { ...process.env, PUPPETEER_EXECUTABLE_PATH: edge }, encoding: 'utf8', timeout: 240000,
        });
        if (r.status !== 0) fail(`render exited ${r.status}\n${r.stdout}${r.stderr}`);
        const html = lxBytes(`${dir}/dollar.html`).toString('utf8');
        if (!html.includes('src="data:image/png;base64,')) fail('the relative image was not inlined');
    });

    await check('export PDF into the distro', () => {
        const out = toUnc(ROOT, `${dir}/smoke.pdf`);
        const r = spawnSync(node, [script, md, '--pdf', '--out', out], {
            env: { ...process.env, PUPPETEER_EXECUTABLE_PATH: edge }, encoding: 'utf8', timeout: 240000,
        });
        if (r.status !== 0) fail(`PDF export exited ${r.status}\n${r.stdout}${r.stderr}`);
        const head = lx('head -c 5 "$1"', [`${dir}/smoke.pdf`]);
        const size = Number(lx('stat -c %s "$1"', [`${dir}/smoke.pdf`]).trim());
        if (head !== '%PDF-' || size < 10000) fail(`not a PDF (${JSON.stringify(head)}, ${size} bytes)`);
        return `${size} bytes`;
    });

    let sess = null;
    let state = null;
    await check('the launcher opens the WSL file (no refusal) and the edit page loads', async () => {
        sess = launch(folder, editMd);
        if (!/file is inside WSL/.test(sess.log)) fail('the launcher log has no WSL line');
        const { state: s, html } = await editState(sess.url);
        state = s;
        if (state.eol !== '\n') fail(`page eol ${JSON.stringify(state.eol)}`);
        if (!html.includes('src="data:image/png;base64,')) fail('the edit page did not inline the relative image');
        facts.launchMs = sess.ms;
        return `URL in ${sess.ms} ms`;
    });

    await check('mtime is stable across repeated stats', async () => {
        const m = await mtimes(editMd, 6, 300);
        facts.mtimeRepeat = m;
        if (new Set(m).size !== 1) fail(`mtimes moved without an edit: ${m.join(', ')}`);
        if (state && m[0] !== state.mtimeMs) fail(`stat ${m[0]} vs page ${state.mtimeMs}`);
    });

    let saved = null;
    await check('save: the distro has the exact bytes, LF only, and the file keeps its mode', async () => {
        if (!state) fail('no edit page');
        const before = lxStat(`${dir}/edit.md`);
        const lines = state.lines.slice();
        lines[0] = lines[0] + ' (wsl edit)';
        const content = lines.join('\n');
        const r = await save(sess.url, state, content);
        if (r.status !== 200) fail(`save → ${r.status} ${r.body}`);
        saved = { content, mtimeMs: JSON.parse(r.body).mtimeMs };
        const bytes = lxBytes(`${dir}/edit.md`);
        if (!bytes.equals(Buffer.from(content, 'utf8'))) fail('the distro has different bytes');
        if (bytes.includes(13)) fail('a CR reached the distro');
        const after = lxStat(`${dir}/edit.md`);
        facts.saveStat = { before, after };
        facts.mtimeAfterSave = { returned: saved.mtimeMs, now: await mtimes(editMd, 3, 1000) };
        const litter = lx('ls -a "$1"', [dir]).split('\n').filter((n) => n.includes('md2doc-tmp'));
        if (litter.length) fail('tmp litter: ' + litter.join(', '));
        if (after.mode !== before.mode || after.uid !== before.uid || after.gid !== before.gid) {
            fail(`mode/owner changed by the save: ${before.mode} ${before.uid}:${before.gid} → ${after.mode} ${after.uid}:${after.gid}`);
        }
        // Written in place (lib/editor/server.js writeDocument): the same file,
        // so hard links and the owner survive too.
        if (after.ino !== before.ino) fail(`the save replaced the file (inode ${before.ino} → ${after.ino})`);
        return `${eolOf(bytes.toString('utf8'))}, mode ${before.mode} → ${after.mode}, inode ${before.ino} → ${after.ino}`;
    });

    await check('a second save straight after, on the returned mtime, is not a conflict', async () => {
        if (!saved) fail('no first save');
        const content = saved.content + 'second save\n';
        const r = await save(sess.url, state, content, saved.mtimeMs);
        if (r.status !== 200) fail(`second save → ${r.status} ${r.body}`);
        saved = { content, mtimeMs: JSON.parse(r.body).mtimeMs };
        if (!lxBytes(`${dir}/edit.md`).equals(Buffer.from(content, 'utf8'))) fail('the distro has different bytes');
    });

    await check('an edit made inside the distro makes the stale save a 409', async () => {
        if (!saved) fail('no save');
        lx('printf "edited inside WSL\\n" >> "$1"', [`${dir}/edit.md`]);
        const r = await save(sess.url, state, '# stale clobber\n', saved.mtimeMs);
        facts.windowsMtimeAfterWslEdit = await mtimes(editMd, 4, 500);
        if (r.status !== 409) fail(`stale save → ${r.status} ${r.body}`);
        if (!lxBytes(`${dir}/edit.md`).toString('utf8').endsWith('edited inside WSL\n')) fail('the WSL edit was overwritten');
    });

    await check('the same with the mtime put back (touch -r): still a 409', async () => {
        if (!sess) fail('no session');
        const { state: s } = await editState(sess.url);
        lx('cp -p "$1" "$1.ref" && printf "sneaky\\n" >> "$1" && touch -r "$1.ref" "$1" && rm "$1.ref"', [`${dir}/edit.md`]);
        const m = fs.statSync(editMd).mtimeMs;
        facts.touchR = { page: s.mtimeMs, windowsAfter: m };
        const r = await save(sess.url, s, '# stale clobber\n', s.mtimeMs);
        if (r.status !== 409) fail(`save → ${r.status} ${r.body} (page mtime ${s.mtimeMs}, now ${m})`);
        if (!lxBytes(`${dir}/edit.md`).toString('utf8').endsWith('sneaky\n')) fail('the WSL edit was overwritten');
    });

    await check('a pasted image lands in the distro\'s assets/ and DELETE takes it back', async () => {
        if (!sess) fail('no session');
        const png = fs.readFileSync(path.join(fixtures, 'dot.png')).toString('base64');
        const r = await request('POST', new URL('/api/asset', sess.url).href,
            { fileId: state.fileId, mime: 'image/png', name: 'pasted.png', data: png });
        if (r.status !== 200) fail(`POST /api/asset → ${r.status} ${r.body}`);
        const j = JSON.parse(r.body);
        if (j.path !== 'assets/pasted.png') fail(`asset path ${j.path}`);
        lx('test -f "$1"', [`${dir}/assets/pasted.png`]);
        const d = await request('DELETE', new URL('/api/asset?fileId=' + state.fileId + '&path=' + encodeURIComponent(j.path), sess.url).href, {});
        if (d.status !== 204) fail(`DELETE /api/asset → ${d.status} ${d.body}`);
        if (lx('test -e "$1" && echo there || echo gone', [`${dir}/assets/pasted.png`]).trim() !== 'gone') fail('still there');
    });

    // v3.26.0: the edit page's 匯出 writes beside the .md, i.e. into the
    // distro through \\wsl.localhost; checked from inside the distro.
    await check('匯出 writes a PDF and an HTML into the distro beside the .md', async () => {
        if (!sess) fail('no session');
        const { state: s } = await editState(sess.url);
        const text = '# WSL export\n\n## One\n\na\n\n## Two\n\nb\n\n## Three\n\nc\n';
        for (const format of ['pdf', 'html']) {
            const r = await request('POST', new URL('/api/export', sess.url).href, { fileId: s.fileId, format, text });
            if (r.status !== 200) fail(`POST /api/export ${format} → ${r.status} ${r.body}`);
            const j = JSON.parse(r.body);
            if (j.name !== 'edit.' + format) fail(`export name ${j.name}`);
            const bytes = lxBytes(`${dir}/edit.${format}`);
            const ok = format === 'pdf' ? bytes.subarray(0, 5).toString('latin1') === '%PDF-'
                : bytes.toString('utf8').includes('<title>WSL export</title>');
            if (!ok) fail(`edit.${format} in the distro is not the export (${bytes.length} bytes)`);
            facts['export_' + format] = { bytes: bytes.length, stat: lxStat(`${dir}/edit.${format}`) };
        }
    });

    await check('a Graphviz preview is drawn in the worker', async () => {
        if (!sess) fail('no session');
        const p = await request('POST', new URL('/api/preview', sess.url).href,
            { fileId: state.fileId, lang: 'dot', source: 'digraph G { a -> b }' });
        if (p.status !== 200 || !/^<svg[\s\S]*<\/svg>$/.test(JSON.parse(p.body).svg)) fail(`preview → ${p.status}`);
    });

    await check('a draw.io file edited inside the distro is reported stale on the next ping', async () => {
        const s2 = launch(folder, md);
        const { state: s } = await editState(s2.url);
        const ping = () => request('POST', new URL('/api/ping', s2.url).href, { fileId: s.fileId, drawioClientId: s.drawioClientId });
        const p0 = await ping();
        if (p0.status !== 204) fail(`first ping → ${p0.status} ${p0.body}`);
        if (Number(p0.headers['x-md2doc-mtime']) !== s.mtimeMs) fail(`ping mtime ${p0.headers['x-md2doc-mtime']} vs page ${s.mtimeMs}`);
        await sleep(1100);
        lx('sed -i "s/SINGLE_BOX/SINGLE_BOX_EDITED/" "$1" && touch "$1"', [`${dir}/single.drawio`]);
        let p1 = null;
        for (let i = 0; i < 10; i++) {
            p1 = await ping();
            if (p1.status === 200) break;
            await sleep(1000);
        }
        facts.drawioStalePings = p1.status;
        if (p1.status !== 200 || !JSON.parse(p1.body).stale) fail(`ping after the edit → ${p1.status} ${p1.body}`);
    });

    // Windows node cannot follow a Linux symlink through \\wsl (measured on
    // WSL 1 and WSL 2: lstat EISDIR, read ENOENT, relative and absolute
    // alike). md2doc must say so and exit, never crash.
    await check('symlinks inside the distro: "input not found" with the WSL hint, no crash', async () => {
        facts.symlinks = {};
        for (const name of ['rel-link.md', 'abs-link.md']) {
            const p = toUnc(ROOT, `${dir}/${name}`);
            const f = {};
            try { f.lstat = fs.lstatSync(p).isSymbolicLink() ? 'symlink' : 'not a symlink'; } catch (e) { f.lstat = 'error: ' + e.code; }
            try { f.read = fs.readFileSync(p).length + ' bytes'; } catch (e) { f.read = 'error: ' + e.code; }
            const out = toUnc(ROOT, `${dir}/${name}.html`);
            const r = spawnSync(node, [script, p, '--out', out], { encoding: 'utf8', timeout: 240000 });
            f.render = r.status === 0 ? 'ok' : `exit ${r.status}`;
            facts.symlinks[name] = f;
            if (r.status === 0) continue; // followed after all: fine, and recorded
            if (/\n\s+at /.test(r.stderr || '')) fail(`${name}: a stack trace\n${r.stderr}`);
            if (!/Windows cannot follow WSL symlinks/.test(r.stderr || '')) fail(`${name}: exit ${r.status} without the hint\n${r.stderr}`);
        }
        return JSON.stringify(facts.symlinks);
    });

    await check('the launcher on a WSL symlink reports it, and its log says why', async () => {
        const { log } = launch(folder, toUnc(ROOT, `${dir}/rel-link.md`), 3);
        if (!/Windows cannot follow WSL symlinks/.test(log)) fail('no hint in the log\n' + log);
    });

    await check('the \\\\?\\UNC\\ form opens too', async () => {
        const s4 = launch(folder, '\\\\?\\UNC\\' + editMd.slice(2));
        const { state: s } = await editState(s4.url);
        if (!s.lines.length) fail('no lines');
        return `URL in ${s4.ms} ms`;
    });

    for (const port of sessions.splice(0)) stopSession(port);

    // v3.40.1: `md2doc --edit` inside WSL opened File Explorer, not the
    // browser: explorer.exe takes the '=' of `?t=<token>` as its own syntax.
    // Judged by the request reaching a server, never by the exit code. What
    // explorer.exe does with the same URL is recorded, not asserted (measured on
    // WSL 1 and 2: it opened the Documents folder, no request).
    await check('md2doc inside WSL: the tokened edit URL reaches the default browser', async () => {
        const seen = [];
        const server = http.createServer((req, res) => { seen.push(req.url); res.end('ok'); });
        await new Promise((r) => server.listen(0, '127.0.0.1', r));
        const reached = async (p, cmd, args, ms) => {
            // Through sh, which looks cmd up in the distro's full PATH as node
            // does there: `--exec` itself searches without the Windows part
            // ("execvpe(rundll32.exe) failed", measured on WSL 1 and 2).
            const r = spawnSync('wsl.exe', ['-d', DISTRO, '--exec', 'sh', '-c', 'exec "$@"', 'sh', cmd, ...args], { stdio: 'ignore', timeout: 60000 });
            const t0 = Date.now();
            while (!seen.includes(p) && Date.now() - t0 < ms) await sleep(100);
            return { reached: seen.includes(p), ms: Date.now() - t0, status: r.status, error: r.error && r.error.message };
        };
        try {
            const base = `http://127.0.0.1:${server.address().port}`;
            const p = '/edit/0?t=' + 'ab12'.repeat(12);
            const { cmd, args } = resolveViewerCommand(base + p, { platform: 'linux', wsl: true });
            const got = await reached(p, cmd, args, 30000);
            const old = '/edit/1?t=' + 'ab12'.repeat(12);
            facts.openUrl = { [cmd]: got, 'explorer.exe': await reached(old, 'explorer.exe', [base + old], 5000) };
            if (!got.reached) fail(`${cmd} ${args.join(' ')}: no request in 30 s (${JSON.stringify(got)}; seen ${JSON.stringify(seen)})`);
            return JSON.stringify(facts.openUrl);
        } finally {
            server.closeAllConnections();
            server.close();
        }
    });

    await check('a stopped distro: the launcher still gets its URL', async () => {
        const t = spawnSync('wsl.exe', ['--terminate', distro], { encoding: 'utf8' });
        if (t.status !== 0) fail(`wsl --terminate exited ${t.status}`);
        await sleep(3000);
        const s5 = launch(folder, editMd);
        facts.coldLaunchMs = s5.ms;
        const { state: s } = await editState(s5.url);
        if (!s.lines.length) fail('no lines');
        return `URL in ${s5.ms} ms`;
    });

    for (const port of sessions.splice(0)) stopSession(port);

    process.stdout.write('[wsl-smoke] facts ' + JSON.stringify(facts, null, 2) + '\n');
    const failed = results.filter((r) => !r.ok);
    process.stdout.write(`[wsl-smoke] ${results.length - failed.length} of ${results.length} checks passed on WSL ${facts.wslVersion}\n`);
    if (failed.length) fail(failed.map((r) => r.name).join('; '));
    process.stdout.write('[wsl-smoke] OK\n');
}

if (require.main === module) {
    main(process.argv.slice(2)).catch((e) => {
        for (const port of sessions) stopSession(port);
        if (Object.keys(facts).length) process.stdout.write('[wsl-smoke] facts ' + JSON.stringify(facts, null, 2) + '\n');
        process.stderr.write(`[wsl-smoke] FAIL: ${e.message}\n`);
        process.exit(1);
    });
}

module.exports = { wslVersionOf, uncRoots, toUnc };
