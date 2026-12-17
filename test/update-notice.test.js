'use strict';
// v3.32.0: 「有新版本」 for the Windows zip (approved preview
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

// What /api/update keeps from a page.
assert.deepStrictEqual(u.cleanPatch({ enabled: true, lastCheck: NOW, latest: 'v3.32.0', asset: ZIP, skip: null, theme: 'dark', snoozeUntil: -1 }),
  { enabled: true, lastCheck: NOW, latest: '3.32.0', asset: ZIP, skip: null });
assert.deepStrictEqual(u.cleanPatch({ enabled: 'yes', asset: 'https://evil.example/x', latest: '<b>' }), {});
assert.deepStrictEqual(u.cleanPatch(null), {});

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
assert.deepStrictEqual(portableUpdateCheck({ MD2DOC_PORTABLE: portable }), { current: version });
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
  assert.strictEqual(p0.body.indexOf('md2docUpdateNotice'), -1, 'the module is not on an npm page');
  assert.strictEqual((await req(plain.port, 'POST', '/api/update', { enabled: false })).status, 404);
  plain.close();
  // With it: the running version and the kept state on the page; the route
  // keeps only the known fields.
  const cfgB = path.join(dir, 'cfg-b');
  settings.writeUpdate(cfgB, { latest: '3.32.0', lastCheck: 5 });
  const zip = await createEditorServer({ files: [md], configDir: cfgB, updateCheck: { current: '3.31.0' } });
  const p1 = await req(zip.port, 'GET', '/edit/0');
  assert.deepStrictEqual(payloadOf(p1.body).update, { current: '3.31.0', state: { latest: '3.32.0', lastCheck: 5 } });
  assert.notStrictEqual(p1.body.indexOf('md2docUpdateNotice'), -1);
  const r = await req(zip.port, 'POST', '/api/update', { skip: '3.32.0', theme: 'light', asset: 'https://evil.example/x' });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(JSON.parse(r.body).state, { latest: '3.32.0', lastCheck: 5, skip: '3.32.0' });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(cfgB, 'settings.json'), 'utf8')),
    { update: { latest: '3.32.0', lastCheck: 5, skip: '3.32.0' } }, 'nothing else written');
  zip.close();
  console.log('update-notice.test.js OK');
})().catch((e) => { console.error(e); process.exit(1); });
