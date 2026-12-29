'use strict';
// v3.33.0: 「有新版本」 for the Windows zip (approved preview
// KkuZwMgiDxKuceVPsEWrh4): the pure core (lib/editor/update-notice.js), its
// settings.json object (lib/editor/settings.js), POST /api/update and the
// page payload (lib/editor/server.js), and the CLI's switch
// (lib/editor/cli.js portableUpdateCheck). The banner itself is clicked in
// test/editor-click.test.js (`v3310` rows); the launcher's reading of the same
// object is windows/launcher/src/update.rs's own tests.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');
const u = require('../lib/editor/update-notice.js');
const settings = require('../lib/editor/settings.js');
const { createEditorServer, sessionCookieFor } = require('../lib/editor/server.js');
const { portableUpdateCheck } = require('../lib/editor/cli.js');
const { installMode, createRound, coordinate } = require('../lib/editor/update-install.js');

const DAY = u.DAY_MS;
const NOW = Date.UTC(2026, 11, 17, 6, 0, 0);
const ZIP = 'https://github.com/helping-ai-workflow/md2doc/releases/download/v3.32.0/md2doc-win-x64-v3.32.0.zip';

// The one request, as the preview promised it.
assert.strictEqual(u.CHECK_URL, 'https://api.github.com/repos/helping-ai-workflow/md2doc/releases/latest');
assert.strictEqual(u.CHANGELOG_URL, 'https://github.com/helping-ai-workflow/md2doc/blob/main/CHANGELOG.md');
assert.strictEqual(u.TIMEOUT_MS, 5000);
// Injected raw into a script element.
assert.strictEqual(fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', 'update-notice.js'), 'utf8').indexOf('</' + 'script'), -1);

// Versions.
assert.strictEqual(u.compareVersions('3.32.0', '3.31.9'), 1);
assert.strictEqual(u.compareVersions('v3.31.0', '3.31.0'), 0);
assert.strictEqual(u.compareVersions('3.9.0', '3.10.0'), -1, 'numbers, not strings');
assert.strictEqual(u.compareVersions('3.32', '3.31.0'), null);
assert.strictEqual(u.compareVersions('3.32.0-rc1', '3.31.0'), null);

// At most once a day; never when off; not during a back-off.
assert.strictEqual(u.shouldCheck({}, NOW), true, 'never checked');
assert.strictEqual(u.shouldCheck({ lastCheck: NOW - DAY + 1 }, NOW), false);
assert.strictEqual(u.shouldCheck({ lastCheck: NOW - DAY }, NOW), true);
assert.strictEqual(u.shouldCheck({ enabled: false }, NOW), false);
assert.strictEqual(u.shouldCheck({ lastCheck: 0, backoffUntil: NOW + 1 }, NOW), false);
assert.strictEqual(u.shouldCheck({ lastCheck: 'x', backoffUntil: 'y' }, NOW), true, 'a hand-edited file never blocks it for good');

// GitHub's answer.
assert.deepStrictEqual(u.readRelease({ tag_name: 'v3.32.0', assets: [{ name: 'md2doc-win-x64-v3.32.0.zip', browser_download_url: ZIP }] }),
  { version: '3.32.0', asset: ZIP });
assert.deepStrictEqual(u.readRelease({ tag_name: 'v3.32.0', assets: [] }), { version: '3.32.0', asset: null }, 'the zip is not attached yet');
assert.deepStrictEqual(u.readRelease({ tag_name: 'v3.32.0', assets: [{ name: 'md2doc-win-x64-v3.31.0.zip', browser_download_url: ZIP }] }).asset, null,
  'a zip of another version is not this one');
assert.strictEqual(u.readRelease({ tag_name: 'v3.32.0', assets: [{ name: 'md2doc-win-x64-v3.32.0.zip', browser_download_url: 'https://evil.example/x.zip' }] }).asset,
  null, 'only a github.com address');
assert.strictEqual(u.readRelease({ message: 'Not Found' }), null);
assert.strictEqual(u.readRelease(null), null);

// After a 200, after a failure.
const ok = u.afterResponse({ skip: '3.30.0', backoffUntil: NOW + 5 }, { tag_name: 'v3.32.0', assets: [] }, NOW);
assert.deepStrictEqual(ok, { skip: '3.30.0', lastCheck: NOW, backoffUntil: 0, latest: '3.32.0', asset: null });
assert.deepStrictEqual(u.afterFailure({ latest: '3.32.0' }, null, NOW), { latest: '3.32.0', lastCheck: NOW, backoffUntil: 0 },
  'offline: the kept result stays, the next try is a day later');
assert.strictEqual(u.afterFailure({}, { status: 403, retryAfter: '120' }, NOW).backoffUntil, NOW + 120000, 'Retry-After');
assert.strictEqual(u.afterFailure({}, { status: 429, rateLimitReset: String((NOW + 3 * DAY) / 1000) }, NOW).backoffUntil, NOW + 3 * DAY,
  'X-RateLimit-Reset');
assert.strictEqual(u.afterFailure({}, { status: 403, retryAfter: String(30 * 86400) }, NOW).backoffUntil, NOW + 7 * DAY, 'capped at a week');
assert.strictEqual(u.afterFailure({}, { status: 500, retryAfter: '120' }, NOW).backoffUntil, 0, 'only the rate limit backs off');

// The banner's offer.
const st = { latest: '3.32.0', asset: ZIP };
assert.deepStrictEqual(u.offerOf(st, '3.31.0', NOW), { version: '3.32.0', download: ZIP });
assert.deepStrictEqual(u.offerOf({ latest: '3.32.0' }, '3.31.0', NOW), { version: '3.32.0', download: u.RELEASE_URL });
assert.strictEqual(u.offerOf(st, '3.32.0', NOW), null, 'same version');
assert.strictEqual(u.offerOf(st, '3.33.0', NOW), null, 'older');
assert.strictEqual(u.offerOf(Object.assign({ skip: '3.32.0' }, st), '3.31.0', NOW), null, '這一版不再提醒');
assert.ok(u.offerOf({ latest: '3.33.0', skip: '3.32.0' }, '3.31.0', NOW), 'a newer one than the skipped version');
assert.strictEqual(u.offerOf(Object.assign({ snoozeUntil: NOW + 1 }, st), '3.31.0', NOW), null, '× until tomorrow');
assert.strictEqual(u.offerOf(Object.assign({ enabled: false }, st), '3.31.0', NOW), null, '不再檢查更新');
const mid = new Date(NOW); mid.setHours(24, 0, 0, 0);
assert.strictEqual(u.nextLocalMidnight(NOW), mid.getTime());
assert.ok(u.nextLocalMidnight(NOW) > NOW && u.nextLocalMidnight(NOW) - NOW <= DAY);

// v3.36.0: the in-place update's banner (bannerOf) and its wording.
{
  const base = { current: '3.35.0', state: { latest: '3.36.0', asset: ZIP }, install: 'install', progress: null };
  const b = (o) => u.bannerOf(Object.assign({}, base, o), NOW);
  assert.deepStrictEqual(b({}), { kind: 'offer', version: '3.36.0', download: ZIP, install: true, unwritable: false });
  assert.deepStrictEqual(b({ install: 'off' }), { kind: 'offer', version: '3.36.0', download: ZIP, install: false, unwritable: false });
  assert.deepStrictEqual(b({ install: 'unwritable' }), { kind: 'offer', version: '3.36.0', download: ZIP, install: false, unwritable: true });
  assert.deepStrictEqual(b({ progress: { phase: 'downloading', version: '3.36.0', received: 3, total: 9 } }),
    { kind: 'downloading', version: '3.36.0', received: 3, total: 9 });
  assert.strictEqual(b({ progress: { phase: 'verifying', version: '3.36.0' } }).kind, 'verifying');
  assert.deepStrictEqual(b({ progress: { phase: 'ready', version: '3.36.0' } }), { kind: 'ready', version: '3.36.0' });
  assert.strictEqual(b({ install: 'off', progress: { phase: 'ready', version: '3.36.0' } }).kind, 'offer', 'switched off since it was staged');
  assert.strictEqual(b({ current: '3.36.0', progress: { phase: 'ready', version: '3.36.0' } }), null, 'already running it');
  assert.deepStrictEqual(b({ progress: { phase: 'error', error: 'disk', version: '3.36.0', from: '3.35.0', need: 9, free: 1 } }),
    { kind: 'error', code: 'disk', version: '3.36.0', from: '3.35.0', detail: '', need: 9, free: 1 });
  assert.strictEqual(b({ progress: { phase: 'canceled', version: '3.36.0' } }).kind, 'offer', 'a cancel is back to the offer');
  const inst = { installed: { version: '3.36.0', from: '3.35.0', at: NOW - 1000 } };
  assert.deepStrictEqual(b({ current: '3.36.0', state: inst }), { kind: 'installed', version: '3.36.0' });
  assert.strictEqual(b({ current: '3.36.0', state: { installed: { version: '3.36.0', at: NOW - 2 * DAY } } }), null, 'a day later');
  const failed = { latest: '3.36.0', skip: '3.36.0', failed: { version: '3.36.0', from: '3.35.0', code: 'new-fails', at: NOW } };
  assert.deepStrictEqual(b({ state: failed }), { kind: 'error', code: 'new-fails', version: '3.36.0', from: '3.35.0', detail: '',
    need: 0, free: 0, note: true });
  assert.strictEqual(u.bannerOf(null, NOW), null);
  // What each failure offers.
  assert.deepStrictEqual(u.failActions('network'), ['retry', 'browser']);
  assert.deepStrictEqual(u.failActions('signature'), ['browser'], 'a refusal is not retried');
  assert.deepStrictEqual(u.failActions('quarantine'), ['help', 'browser']);
  assert.deepStrictEqual(u.failActions('new-fails'), ['report']);
  assert.deepStrictEqual([u.failTone('network'), u.failTone('signature'), u.failTone('new-fails')], ['warn', 'bad', 'bad']);
  assert.strictEqual(u.sizeText(13002342, 32505856), '12.4 / 31.0 MB');
  // The launcher's dialogs say the same: each JS sentence (placeholders as {})
  // is in windows/launcher/src/selfupdate/text.rs.
  const rs = fs.readFileSync(path.join(__dirname, '..', 'windows', 'launcher', 'src', 'selfupdate', 'text.rs'), 'utf8').replace(/\\\\/g, '\\');
  const ph = { version: '{}', from: '{}', detail: '{}', drive: '{}' };
  ['network', 'digest', 'signature', 'not-signed', 'unwritable', 'busy', 'quarantine', 'new-fails', 'interrupted', 'io'].forEach((code) => {
    const t = u.failText(code, ph);
    assert.notStrictEqual(rs.indexOf(t), -1, code + ': ' + t);
  });
  const disk = u.failText('disk', { need: 180 * 1048576, free: 95 * 1048576, drive: 'C:' });
  assert.strictEqual(disk, '硬碟空間不夠：更新需要約 180 MB，C: 只剩 95 MB。');
  assert.notStrictEqual(rs.indexOf(disk), -1, 'the disk sentence');
  assert.strictEqual(u.failText('quarantine', { detail: 'runtime/node.exe' }), '有檔案在解壓後不見了（runtime\\node.exe），可能被防毒軟體隔離。沒有換版。');
}

// What /api/update keeps from a page.
assert.deepStrictEqual(u.cleanPatch({ enabled: true, lastCheck: NOW, latest: 'v3.32.0', asset: ZIP, skip: null, theme: 'dark', snoozeUntil: -1 }),
  { enabled: true, lastCheck: NOW, latest: '3.32.0', asset: ZIP, skip: null });
assert.deepStrictEqual(u.cleanPatch({ enabled: 'yes', asset: 'https://evil.example/x', latest: '<b>' }), {});
assert.deepStrictEqual(u.cleanPatch(null), {});
// v3.36.0: the launcher's notes may only be cleared by the page.
assert.deepStrictEqual(u.cleanPatch({ installed: null, failed: null }), { installed: null, failed: null });
assert.deepStrictEqual(u.cleanPatch({ installed: { version: '9.9.9' }, failed: 'x' }), {});

// settings.json: the update object beside the theme, each kept.
const cfg = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-updn-'));
settings.writeTheme(cfg, 'dark');
assert.deepStrictEqual(settings.readUpdate(cfg), {});
settings.writeUpdate(cfg, { latest: '3.32.0' });
settings.writeUpdate(cfg, { skip: '3.32.0' });
assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(cfg, 'settings.json'), 'utf8')),
  { theme: 'dark', update: { latest: '3.32.0', skip: '3.32.0' } });
assert.strictEqual(settings.readTheme(cfg), 'dark');

// The CLI's switch: only under the launcher, and IT can turn it off.
const portable = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-portable-'));
const version = require('../package.json').version;
assert.strictEqual(portableUpdateCheck({}), null, 'npm installs: off');
// v3.36.0: what 「更新到」 may do there (update-install.js installMode).
assert.deepStrictEqual(portableUpdateCheck({ MD2DOC_PORTABLE: portable }), { current: version, install: 'off', root: portable },
  'no md2doc.exe in the folder: not the zip, never installs');
fs.writeFileSync(path.join(portable, 'md2doc.exe'), 'MZ');
assert.deepStrictEqual(portableUpdateCheck({ MD2DOC_PORTABLE: portable }), { current: version, install: 'install', root: portable });
assert.strictEqual(portableUpdateCheck({ MD2DOC_PORTABLE: portable, MD2DOC_NO_AUTO_INSTALL: '1' }).install, 'off',
  'IT keeps the notice, takes the install away');
fs.writeFileSync(path.join(portable, 'no-auto-install'), '');
assert.strictEqual(portableUpdateCheck({ MD2DOC_PORTABLE: portable }).install, 'off', 'the file beside md2doc.exe');
fs.unlinkSync(path.join(portable, 'no-auto-install'));
// A folder that takes no writes (Program Files, a read-only share). /proc stands
// in: not even root can create a file there.
assert.strictEqual(installMode({}, '/proc', { existsSync: (f) => /md2doc\.exe$/.test(f) }), 'unwritable');
assert.strictEqual(portableUpdateCheck({ MD2DOC_PORTABLE: portable, MD2DOC_NO_UPDATE_CHECK: '1' }), null);
fs.writeFileSync(path.join(portable, 'no-update-check'), '');
assert.strictEqual(portableUpdateCheck({ MD2DOC_PORTABLE: portable }), null, 'the file beside md2doc.exe');

function req(port, method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = { cookie: sessionCookieFor(port) };
    if (data) headers['content-type'] = 'application/json';
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      let buf = '';
      res.on('data', (c) => (buf += c));
      res.on('end', () => resolve({ status: res.statusCode, body: buf }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const payloadOf = (html) => JSON.parse(/window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(html)[1].replace(/\\u003c/g, '<'));

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-upds-'));
  const md = path.join(dir, 'doc.md');
  fs.writeFileSync(md, '# Doc\n');
  // Without updateCheck (npm, tests): no state on the page, no script, 404.
  const plain = await createEditorServer({ files: [md], configDir: path.join(dir, 'cfg-a') });
  const p0 = await req(plain.port, 'GET', '/edit/0');
  assert.strictEqual(p0.status, 200);
  assert.strictEqual(payloadOf(p0.body).update, null);
  assert.strictEqual(p0.body.indexOf('root.md2docUpdateNotice = factory()'), -1, 'the module is not on an npm page');
  assert.strictEqual((await req(plain.port, 'POST', '/api/update', { enabled: false })).status, 404);
  plain.close();
  // With it: the running version and the kept state on the page; the route
  // keeps only the known fields.
  const cfgB = path.join(dir, 'cfg-b');
  settings.writeUpdate(cfgB, { latest: '3.32.0', lastCheck: 5 });
  const zip = await createEditorServer({ files: [md], configDir: cfgB, updateCheck: { current: '3.31.0' } });
  const p1 = await req(zip.port, 'GET', '/edit/0');
  assert.deepStrictEqual(payloadOf(p1.body).update, { current: '3.31.0', state: { latest: '3.32.0', lastCheck: 5 },
    install: 'off', progress: null, drive: '這個磁碟' }, 'no root: the v3.33.0 banner, nothing installs');
  assert.strictEqual((await req(zip.port, 'POST', '/api/update/start', {})).status, 404, 'no in-place update without a root');
  assert.notStrictEqual(p1.body.indexOf('root.md2docUpdateNotice = factory()'), -1);
  const r = await req(zip.port, 'POST', '/api/update', { skip: '3.32.0', theme: 'light', asset: 'https://evil.example/x' });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(JSON.parse(r.body).state, { latest: '3.32.0', lastCheck: 5, skip: '3.32.0' });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(cfgB, 'settings.json'), 'utf8')),
    { update: { latest: '3.32.0', lastCheck: 5, skip: '3.32.0' } }, 'nothing else written');
  zip.close();

  // v3.36.0: the in-place update's routes, the launcher faked (updateHooks).
  const root = path.join(dir, 'md2doc');
  fs.mkdirSync(path.join(root, '_update'), { recursive: true });
  fs.writeFileSync(path.join(root, 'md2doc.exe'), 'MZ');
  const cfgC = path.join(dir, 'cfg-c');
  const spawned = [];
  const liveOthers = new Set();
  const hooks = { spawn: (cmd, args) => spawned.push([path.relative(root, cmd), args]), alive: (pid) => pid === process.pid || liveOthers.has(pid) };
  const progressFile = path.join(root, '_update', 'progress.json');
  const writeProgress = (o) => fs.writeFileSync(progressFile, JSON.stringify(Object.assign({ version: '3.36.0', from: '3.35.0', pid: process.pid, at: Date.now() }, o)));
  const inst = await createEditorServer({ files: [md], configDir: cfgC, updateHooks: hooks,
    updateCheck: { current: '3.35.0', install: 'install', root } });
  const p2 = payloadOf((await req(inst.port, 'GET', '/edit/0')).body).update;
  assert.deepStrictEqual([p2.install, p2.progress, p2.drive], ['install', null, '這個磁碟']);
  // The session note other servers read.
  const sessions = path.join(cfgC, 'sessions');
  const note = JSON.parse(fs.readFileSync(path.join(sessions, process.pid + '.json'), 'utf8'));
  assert.deepStrictEqual([note.pid, note.root, note.files, note.port], [process.pid, root, [path.resolve(md)], inst.port]);
  assert.ok(/^[0-9a-f]{48}$/.test(note.token) && inst.cookie.endsWith('=' + note.token), 'the token a peer reaches it with');
  // start: md2doc.exe --update-download, nothing else.
  assert.strictEqual((await req(inst.port, 'POST', '/api/update/start', {})).status, 200);
  assert.deepStrictEqual(spawned, [['md2doc.exe', ['--update-download']]]);
  // status: what the launcher wrote; a stopped updater reads as an error.
  writeProgress({ phase: 'downloading', received: 5, total: 10 });
  const st1 = JSON.parse((await req(inst.port, 'POST', '/api/update/status', {})).body).progress;
  assert.deepStrictEqual([st1.phase, st1.received, st1.total], ['downloading', 5, 10]);
  writeProgress({ phase: 'downloading', pid: 999999991 });
  const st2 = JSON.parse((await req(inst.port, 'POST', '/api/update/status', {})).body).progress;
  assert.deepStrictEqual([st2.phase, st2.error], ['error', 'network'], 'a download that died');
  writeProgress({ phase: 'applying', pid: 999999991 });
  assert.strictEqual(JSON.parse((await req(inst.port, 'POST', '/api/update/status', {})).body).progress.error, 'interrupted');
  // cancel: the file the download checks between chunks.
  assert.strictEqual((await req(inst.port, 'POST', '/api/update/cancel', {})).status, 200);
  assert.ok(fs.existsSync(path.join(root, '_update', 'cancel')));
  // apply: refused until something is staged.
  writeProgress({ phase: 'downloading' });
  assert.strictEqual((await req(inst.port, 'POST', '/api/update/apply', {})).status, 409, 'not ready');
  writeProgress({ phase: 'ready' });
  // Notes that are not this folder's live servers are left out (and a dead one dropped).
  fs.writeFileSync(path.join(sessions, '999999993.json'), JSON.stringify({ pid: 999999993, root, files: ['gone.md'], port: 1, token: 'x' }));
  fs.writeFileSync(path.join(sessions, '999999994.json'), JSON.stringify({ pid: 999999994, root: path.join(dir, 'other'), files: ['x.md'], port: 1, token: 'x' }));
  liveOthers.add(999999994);
  // clear: a failed attempt's banner ×; a staged update is never cleared by it.
  assert.strictEqual(JSON.parse((await req(inst.port, 'POST', '/api/update/clear', {})).body).progress.phase, 'ready');
  // Batch 2: a peer server from the same folder (another document), reached
  // over HTTP with its own cookie. Neither has a page open, so the round is
  // decided at once: every server's resume note and the plan are written, the
  // peer ends, the launcher gets the plan, this server ends.
  const md2 = path.join(dir, 'timing.md');
  fs.writeFileSync(md2, '# Timing\n');
  liveOthers.add(process.pid);
  const peer = await createEditorServer({ files: [md2], configDir: cfgC, updateHooks: hooks, updateCheck: { current: '3.35.0', install: 'install', root } });
  spawned.length = 0;
  const closed = new Promise((resolve) => inst.server.on('close', resolve));
  const peerClosed = new Promise((resolve) => peer.server.on('close', resolve));
  const reasons = [];
  inst.server.on('md2doc-auto-close', (why) => reasons.push('self ' + why));
  peer.server.on('md2doc-auto-close', (why) => reasons.push('peer ' + why));
  // Both servers run in this one process (one pid, one note file): the peer
  // is listed under a pid of its own, as it would be in its own process.
  fs.writeFileSync(path.join(sessions, '999999995.json'), JSON.stringify({ pid: 999999995, root, files: [md2], port: peer.port,
    token: peer.cookie.split('=')[1] }));
  liveOthers.add(999999995);
  const applied = await req(inst.port, 'POST', '/api/update/apply', {});
  assert.strictEqual(applied.status, 200, applied.body);
  assert.strictEqual(spawned.length, 1);
  const [cmd, args] = spawned[0];
  assert.deepStrictEqual([cmd, args[0], args[1]], ['md2doc.exe', '--update-apply', '--resume-plan']);
  const plan = JSON.parse(fs.readFileSync(args[2], 'utf8')).sessions.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
  assert.deepStrictEqual(plan.map((n) => [n.port, n.files.map((f) => path.basename(f))]).sort(),
    [[inst.port, ['doc.md']], [peer.port, ['timing.md']]].sort(), 'one resume note per server, on its own port');
  assert.ok(plan.every((n) => /^[0-9a-f]{48}$/.test(n.token)), 'each with its token');
  await Promise.all([closed, peerClosed]);
  assert.deepStrictEqual(reasons.sort(), ['peer update', 'self update'], 'both end so the launcher can swap');
  assert.ok(!fs.existsSync(path.join(sessions, '999999993.json')), 'a dead session note is dropped');
  // A folder where 「更新到」 is off: the routes that change things refuse.
  const off = await createEditorServer({ files: [md], configDir: cfgC, updateHooks: hooks, updateCheck: { current: '3.35.0', install: 'off', root } });
  assert.strictEqual((await req(off.port, 'POST', '/api/update/start', {})).status, 409);
  assert.strictEqual((await req(off.port, 'POST', '/api/update/apply', {})).status, 409);
  assert.strictEqual((await req(off.port, 'POST', '/api/update/status', {})).status, 200, 'status still answers');
  off.close();

  // ── Batch 2: a round (createRound) and the coordinator (coordinate). ──
  const round = createRound('r1', [0, 1]);
  assert.strictEqual(round.view().done, false);
  round.report(0, 'ready', { top: { line: 3, dy: 40 } });
  round.gone(1);
  assert.deepStrictEqual(round.view(), { id: 'r1', done: true, states: [{ fileId: 0, state: 'ready' }], resume: { 0: { top: { line: 3, dy: 40 } } } },
    'a page that went away is not waited for');
  const side = (script) => {
    let n = 0;
    const calls = [];
    return { calls, info: script.info, prepare: (id) => { calls.push('prepare ' + id); if (script.fail) throw new Error('down'); },
      round: () => script.views[Math.min(n++, script.views.length - 1)], abort: (id) => { calls.push('abort ' + id); },
      shutdown: (id) => { calls.push('shutdown ' + id); } };
  };
  const view = (states, resume) => ({ done: states.every((x) => x.state !== 'pending'), states, resume: resume || {} });
  const nap = () => Promise.resolve();
  {
    const self = side({ info: { pid: 1, port: 10, token: 't1', files: ['C:/d/a.md'] },
      views: [view([{ fileId: 0, state: 'pending' }]), view([{ fileId: 0, state: 'ready' }], { 0: { top: { line: 7, dy: 0 } } })] });
    const p = side({ info: { pid: 2, port: 20, token: 't2', files: ['C:/d/b.md'] }, views: [view([{ fileId: 0, state: 'ready' }], { 0: { caret: null } })] });
    const out = await coordinate({ id: 'x', version: '3.37.0', self, peers: [p.info], remote: () => p, sleep: nap });
    assert.strictEqual(out.ok, true);
    assert.deepStrictEqual(out.notes, [
      { pid: 1, port: 10, token: 't1', files: ['C:/d/a.md'], resume: { 'C:/d/a.md': { top: { line: 7, dy: 0 } } } },
      { pid: 2, port: 20, token: 't2', files: ['C:/d/b.md'], resume: { 'C:/d/b.md': { caret: null } } }]);
    assert.deepStrictEqual([self.calls, p.calls], [['prepare x'], ['prepare x']]);
  }
  {
    const self = side({ info: { pid: 1, port: 10, token: 't1', files: ['a.md'] }, views: [view([{ fileId: 0, state: 'ready' }])] });
    const p = side({ info: { pid: 2, port: 20, token: 't2', files: ['C:/d/timing.md'] }, views: [view([{ fileId: 0, state: 'declined' }])] });
    const out = await coordinate({ id: 'y', version: '3.37.0', self, peers: [p.info], remote: () => p, sleep: nap });
    assert.deepStrictEqual(out, { ok: false, error: 'declined', files: ['timing.md'] });
    assert.deepStrictEqual([self.calls, p.calls], [['prepare y', 'abort y'], ['prepare y', 'abort y']], 'everyone is told it is off');
  }
  {
    let t = 0;
    const self = side({ info: { pid: 1, port: 10, token: 't1', files: ['C:/d/a.md'] }, views: [view([{ fileId: 0, state: 'pending' }])] });
    const out = await coordinate({ id: 'z', version: '3.37.0', self, peers: [], remote: null, sleep: nap, timeoutMs: 5, now: () => (t += 3) });
    assert.deepStrictEqual(out, { ok: false, error: 'timeout', files: ['a.md'] });
  }
  {
    // A peer that does not answer has ended on its own: left out, not waited for.
    const self = side({ info: { pid: 1, port: 10, token: 't1', files: ['a.md'] }, views: [view([])] });
    const p = side({ info: { pid: 2, port: 20, token: 't2', files: ['b.md'] }, fail: true, views: [] });
    const out = await coordinate({ id: 'w', version: '3.37.0', self, peers: [p.info], remote: () => p, sleep: nap });
    assert.deepStrictEqual([out.ok, out.notes.length], [true, 1]);
  }

  // ── Batch 2: a session started again from its note (bin → cli.js), as the
  // launcher's --resume-session starts it: the old port and token, the note gone. ──
  const { spawn } = require('child_process');
  const bin = path.join(__dirname, '..', 'bin', 'md2doc.js');
  const startResumed = (notePath, port) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, '--edit', md, '--port', String(port), '--no-open'],
      { env: Object.assign({}, process.env, { MD2DOC_RESUME: notePath, MD2DOC_LAUNCHER_NO_OPEN: '1' }), stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (c) => {
      out += c;
      const m = /http:\/\/127\.0\.0\.1:(\d+)\/edit\/0\?t=([0-9a-f]+)/.exec(out);
      if (m) resolve({ child, port: Number(m[1]), token: m[2], out: () => out });
    });
    child.on('exit', (code) => reject(new Error('exited ' + code + ': ' + out)));
  });
  const getFree = () => new Promise((resolve) => { const s = require('net').createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
  const token = 'ab'.repeat(24);
  const freePort = await getFree();
  const notePath = path.join(dir, 'resume-note.json');
  fs.writeFileSync(notePath, JSON.stringify({ port: freePort, token, files: [md], resume: { [path.resolve(md)]: { top: { line: 3, dy: 50 } } } }));
  const s1 = await startResumed(notePath, freePort);
  assert.deepStrictEqual([s1.port, s1.token], [freePort, token], 'the old port and the old token: the waiting tab\'s cookie opens it');
  assert.ok(!fs.existsSync(notePath), 'the note (it holds the token) is removed once read');
  const page1 = await new Promise((resolve) => http.get({ host: '127.0.0.1', port: freePort, path: '/edit/0', headers: { cookie: 'md2doc-' + freePort + '=' + token } },
    (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: b })); }));
  assert.strictEqual(page1.status, 200, 'the old cookie still works');
  assert.deepStrictEqual(payloadOf(page1.body).resume, { top: { line: 3, dy: 50 } }, 'the page gets its place');
  // The port taken during the swap: any port, a new token, and a new tab (not opened here: MD2DOC_LAUNCHER_NO_OPEN).
  fs.writeFileSync(notePath, JSON.stringify({ port: freePort, token, files: [md], resume: {} }));
  const s2 = await startResumed(notePath, freePort);
  assert.notStrictEqual(s2.port, freePort);
  assert.notStrictEqual(s2.token, token);
  assert.match(s2.out(), new RegExp('port ' + freePort + ' is taken'));
  s1.child.kill(); s2.child.kill();
  console.log('update-notice.test.js OK');
})().catch((e) => { console.error(e); process.exit(1); });
