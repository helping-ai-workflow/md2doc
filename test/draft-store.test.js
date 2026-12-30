#!/usr/bin/env node
'use strict';

// Unsaved work that survives a crash, the server half: lib/editor/draft-store.js
// and its routes in lib/editor/server.js. The page half is driven in real
// browsers by test/draft-recovery.test.js (npm run test:browser).

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { createDraftStore, pathKey, fileKey, discardReason, EXPIRE_MS } = require('../lib/editor/draft-store.js');
const { createEditorServer } = require('../lib/editor/server.js');

const POSIX = process.platform !== 'win32';
const A = 'a'.repeat(24);
const B = 'b'.repeat(24);
const C = 'c'.repeat(24);
const made = [];
function temp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-drafts-'));
  made.push(dir);
  const file = path.join(dir, 'doc.md');
  fs.writeFileSync(file, '# Doc\n');
  return { dir, file, cfg: path.join(dir, 'cfg') };
}
const base = (file) => fs.statSync(file).mtimeMs;
const hashOf = (file) => require('crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const draft = (id, text, file, more) => Object.assign({ id, text, baseMtimeMs: base(file), baseHash: hashOf(file) }, more);

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

check('one key per document, however Windows spells its path', () => {
  const w = (p) => pathKey(p, 'win32');
  assert.strictEqual(w('C:\\Users\\Ann\\a.md'), w('c:/users/ANN/A.md'));
  assert.strictEqual(w('\\\\?\\C:\\Users\\Ann\\a.md'), w('C:\\Users\\Ann\\a.md'));
  assert.strictEqual(w('\\\\?\\UNC\\Server\\share\\a.md'), w('\\\\server\\SHARE\\a.md'));
  // A file inside WSL: two names of one share, and a case-sensitive inside.
  assert.strictEqual(w('\\\\wsl$\\Ubuntu\\home\\a.md'), w('\\\\wsl.localhost\\ubuntu\\home\\a.md'));
  assert.strictEqual(w('\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\a.md'), w('\\\\wsl$\\Ubuntu\\home\\a.md'));
  assert.notStrictEqual(w('\\\\wsl$\\Ubuntu\\home\\a.md'), w('\\\\wsl$\\Ubuntu\\home\\A.md'));
  assert.notStrictEqual(pathKey('/tmp/a.md', 'linux'), pathKey('/tmp/A.md', 'linux'));
  assert.ok(/^[0-9a-f]{32}$/.test(fileKey('/tmp/CON:?*.md', 'win32')), 'the file name on disk is legal everywhere');
});

check('nothing on disk until the first draft, then a private one', async () => {
  const t = temp();
  const s = createDraftStore({ configDir: t.cfg });
  s.hold(t.file, A);
  assert.deepStrictEqual(await s.list(t.file, A), []);
  await s.release(A);
  assert.strictEqual(fs.existsSync(t.cfg), false, 'opening, listing and closing made no folder');
  await s.write(t.file, draft(A, '# Doc typed\n', t.file));
  const names = fs.readdirSync(s.dir);
  assert.deepStrictEqual(names, [fileKey(t.file) + '.' + A + '.json'], 'one file, no temporary one left');
  if (POSIX) {
    assert.strictEqual(fs.statSync(s.dir).mode & 0o777, 0o700);
    assert.strictEqual(fs.statSync(path.join(s.dir, names[0])).mode & 0o777, 0o600);
  }
  assert.strictEqual((await s.read(t.file, A)).text, '# Doc typed\n');
  assert.deepStrictEqual(fs.readdirSync(t.dir).sort(), ['cfg', 'doc.md'], 'nothing beside the document');
  await s.close();
});

check('two pages on one document keep two drafts, newest first', async () => {
  const t = temp();
  let clock = Date.now();
  const one = createDraftStore({ configDir: t.cfg, now: () => clock });
  const two = createDraftStore({ configDir: t.cfg, now: () => clock });
  await one.write(t.file, draft(A, 'from one\n', t.file));
  clock += 1000;
  await two.write(t.file, draft(B, 'from two\n', t.file));
  const seen = await one.list(t.file, C);
  assert.deepStrictEqual(seen.map((d) => d.id), [B, A]);
  assert.strictEqual((await two.read(t.file, A)).text, 'from one\n');
  assert.deepStrictEqual((await one.list(t.file, A)).map((d) => d.id), [B], 'its own is not listed');
  const other = path.join(t.dir, 'other.md');
  fs.writeFileSync(other, 'x\n');
  assert.deepStrictEqual(await one.list(other, C), [], 'another document has none');
  if (POSIX) {
    const link = path.join(t.dir, 'link.md');
    fs.symlinkSync(t.file, link);
    assert.strictEqual((await one.list(link, C)).length, 2, 'the same document through a link');
  }
});

check('a draft still being written is in use; a page or a process that ended leaves it free', async () => {
  const t = temp();
  let clock = Date.now();
  const alive = new Set([111]);
  const mk = (pid, host) => createDraftStore({ configDir: t.cfg, now: () => clock, pid, host: host || 'here', pidAlive: (p) => alive.has(p) });
  const one = mk(111);
  const two = mk(222);
  const used = async (s) => (await s.list(t.file, C)).map((d) => d.inUse);
  one.hold(t.file, A);
  await one.write(t.file, draft(A, 'typing\n', t.file));
  assert.deepStrictEqual(await used(one), [true], 'to its own server');
  assert.deepStrictEqual(await used(two), [true], 'to another process');
  alive.delete(111);
  assert.deepStrictEqual(await used(two), [false], 'its process was killed');
  alive.add(111);
  clock += 60 * 1000;
  assert.deepStrictEqual(await used(two), [false], 'nobody renewed the lease');
  clock -= 60 * 1000;
  await one.release(A);
  assert.deepStrictEqual(await used(two), [false], 'its tab was closed');
  assert.strictEqual((await two.list(t.file, C)).length, 1, 'and the draft itself is still there');
  const far = mk(111, 'elsewhere');
  far.hold(t.file, B);
  await far.write(t.file, draft(B, 'other machine\n', t.file));
  alive.delete(111);
  assert.deepStrictEqual((await two.list(t.file, C)).filter((d) => d.id === B).map((d) => d.inUse), [true], 'a process on another machine is not judged by its number');
  await far.close();
});

check('the file changed since: said by content, not by time alone', async () => {
  const t = temp();
  const s = createDraftStore({ configDir: t.cfg });
  await s.write(t.file, draft(A, 'mine\n', t.file));
  const changed = async () => (await s.list(t.file, C)).map((d) => d.changedOnDisk);
  assert.deepStrictEqual(await changed(), [false]);
  const was = fs.statSync(t.file);
  fs.utimesSync(t.file, new Date(), new Date(Date.now() + 5000));
  assert.deepStrictEqual(await changed(), [false], 'only the time moved');
  fs.writeFileSync(t.file, '# Dog\n');
  fs.utimesSync(t.file, was.atime, was.mtime);
  assert.deepStrictEqual(await changed(), [true], 'the bytes moved, the old time put back');
  // No hash (a server that never read those bytes): the time decides.
  await s.write(t.file, draft(A, 'mine\n', t.file, { baseHash: undefined, baseMtimeMs: -1 }));
  assert.deepStrictEqual(await changed(), [true]);
  // What the draft says is what the file says now: nothing is unsaved.
  fs.writeFileSync(t.file, 'mine\n');
  assert.deepStrictEqual(await s.list(t.file, C), []);
  assert.strictEqual(await s.read(t.file, A), null, 'and it is gone');
});

check('requests of one page in the wrong order: the newest text stays', async () => {
  const t = temp();
  const s = createDraftStore({ configDir: t.cfg });
  await Promise.all([s.write(t.file, draft(A, 'second\n', t.file, { seq: 2 })), s.write(t.file, draft(A, 'first\n', t.file, { seq: 1 }))]);
  assert.strictEqual((await s.read(t.file, A)).text, 'second\n');
  await Promise.all([s.write(t.file, draft(A, 'third\n', t.file, { seq: 3 })), s.remove(t.file, A, 4)]);
  assert.strictEqual(await s.read(t.file, A), null, 'a removal asked for after a write is last');
  await s.write(t.file, draft(A, 'late\n', t.file, { seq: 3 }));
  assert.strictEqual(await s.read(t.file, A), null);
});

check('a write that fails half-way leaves the old draft whole', async () => {
  const t = temp();
  let fail = null;
  const fsp = Object.assign({}, fs.promises, {
    open: async (p, flags, mode) => {
      const h = await fs.promises.open(p, flags, mode);
      if (fail && String(p).endsWith('.tmp')) {
        return { writeFile: async (x) => { await h.writeFile(String(x).slice(0, 10)); throw Object.assign(new Error(fail), { code: fail }); }, sync: () => h.sync(), close: () => h.close() };
      }
      return h;
    },
  });
  const s = createDraftStore({ configDir: t.cfg, fsp });
  await s.write(t.file, draft(A, 'good\n', t.file));
  fail = 'ENOSPC';
  await assert.rejects(s.write(t.file, draft(A, 'never\n', t.file)), { code: 'ENOSPC' });
  assert.strictEqual((await s.read(t.file, A)).text, 'good\n');
  assert.deepStrictEqual(fs.readdirSync(s.dir).filter((n) => n.endsWith('.tmp')), []);
});

check('old drafts, orphan leases and left-over temporary files go; a damaged draft is not offered', async () => {
  const t = temp();
  const s = createDraftStore({ configDir: t.cfg });
  await s.write(t.file, draft(A, 'old\n', t.file));
  await s.write(t.file, draft(B, 'new\n', t.file));
  const key = fileKey(t.file);
  const at = (name, ageMs, body) => {
    const p = path.join(s.dir, name);
    if (body !== undefined) fs.writeFileSync(p, body);
    const when = new Date(Date.now() - ageMs);
    fs.utimesSync(p, when, when);
  };
  at(key + '.' + A + '.json', EXPIRE_MS + 1000);
  at(key + '.' + C + '.open', 3600e3, '{}');
  at(key + '.' + C + '.json.1.1.tmp', 48 * 3600e3, 'half');
  at(key + '.' + B + '.json.1.2.tmp', 1000, 'being written now');
  at('notes.txt', EXPIRE_MS * 2, 'not ours');
  await s.sweep();
  assert.deepStrictEqual(fs.readdirSync(s.dir).sort(), [key + '.' + B + '.json', key + '.' + B + '.json.1.2.tmp', 'notes.txt'].sort());
  fs.writeFileSync(path.join(s.dir, key + '.' + A + '.json'), '{"v":1,"text":');
  assert.deepStrictEqual((await s.list(t.file, C)).map((d) => d.id), [B]);
  const late = createDraftStore({ configDir: t.cfg, now: () => Date.now() + EXPIRE_MS + 1000 });
  assert.deepStrictEqual(await late.list(t.file, C), [], 'an expired draft is not offered either');
});

check('expired drafts go when a page lists its own, and nothing is made for it', async () => {
  const t = temp();
  const old = createDraftStore({ configDir: t.cfg });
  await old.write(t.file, draft(A, 'private\n', t.file));
  await old.write(t.file, draft(B, 'still open elsewhere\n', t.file));
  const key = fileKey(t.file);
  const when = new Date(Date.now() - EXPIRE_MS - 1000);
  for (const id of [A, B]) fs.utimesSync(path.join(old.dir, key + '.' + id + '.json'), when, when);
  fs.writeFileSync(path.join(old.dir, key + '.' + B + '.open'), '{}');
  // Another document, only opened.
  const other = path.join(t.dir, 'other.md');
  fs.writeFileSync(other, 'other\n');
  const s = createDraftStore({ configDir: t.cfg });
  await s.list(other, C);
  const left = () => fs.readdirSync(s.dir).sort();
  for (let i = 0; i < 100 && left().length > 2; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepStrictEqual(left(), [key + '.' + B + '.json', key + '.' + B + '.open']);
});

check('a file with a byte order mark: the text it already holds is not offered', async () => {
  const t = temp();
  fs.writeFileSync(t.file, '\uFEFF# Doc\n');
  const s = createDraftStore({ configDir: t.cfg });
  await s.write(t.file, draft(A, '# Doc\n', t.file));
  await s.write(t.file, draft(B, '# Doc more\n', t.file));
  assert.deepStrictEqual((await s.list(t.file, C)).map((d) => d.id), [B]);
});

check('a page that is connected again is in use at once', async () => {
  const t = temp();
  const one = createDraftStore({ configDir: t.cfg, pid: 111, pidAlive: () => true });
  const two = createDraftStore({ configDir: t.cfg, pid: 222, pidAlive: () => true });
  const used = async () => (await two.list(t.file, C)).map((d) => d.inUse);
  one.hold(t.file, A);
  await one.write(t.file, draft(A, 'typing\n', t.file));
  await one.release(A);
  assert.deepStrictEqual(await used(), [false]);
  one.hold(t.file, A);
  await one.settled();
  assert.deepStrictEqual(await used(), [true]);
  await one.close();
});

check('a draft id is never a path', () => {
  const t = temp();
  const s = createDraftStore({ configDir: t.cfg });
  for (const id of ['../../../../etc/passwd', 'A'.repeat(24), 'short', '', null, 'a'.repeat(23) + '/']) {
    assert.throws(() => s.write(t.file, { id, text: 'x', baseMtimeMs: 1 }), { code: 'EDRAFTID' });
    assert.throws(() => s.remove(t.file, id), { code: 'EDRAFTID' });
  }
});

// The file is gone for a moment (a branch switch, a program that saves by
// deleting first): its path can no longer be resolved, and the drafts must
// still be the same document's.
check('a document reached through a link keeps one draft while its file is away', async () => {
  if (!POSIX) return;
  const t = temp();
  fs.mkdirSync(path.join(t.dir, 'real'));
  fs.symlinkSync(path.join(t.dir, 'real'), path.join(t.dir, 'link'));
  const file = path.join(t.dir, 'link', 'doc.md');
  fs.writeFileSync(file, '# Doc\n');
  const srv = await createEditorServer({ files: [file], configDir: t.cfg });
  const kept = () => fs.readdirSync(path.join(t.cfg, 'drafts')).filter((n) => n.endsWith('.json'));
  const write = (seq, text) => call(srv, '/api/draft/write', { fileId: 0, id: A, seq, text, baseMtimeMs: 1 });
  try {
    fs.unlinkSync(file);
    assert.strictEqual((await write(1, 'while away\n')).status, 200);
    fs.writeFileSync(file, '# Doc\n');
    assert.strictEqual((await write(2, 'back\n')).status, 200);
    assert.strictEqual(kept().length, 1, 'one page, one draft');
    fs.unlinkSync(file);
    assert.strictEqual((await call(srv, '/api/draft/discard', { fileId: 0, id: A })).status, 200);
    assert.deepStrictEqual(kept(), [], 'and nothing is left of it');
  } finally { srv.close(); }
});

check('a draft taken over by another is not offered beside it, and goes with it', async () => {
  const t = temp();
  const s = createDraftStore({ configDir: t.cfg });
  await s.write(t.file, draft(A, 'first\n', t.file));
  await s.write(t.file, draft(B, 'first, and more\n', t.file, { from: A }));
  const ids = async () => (await s.list(t.file, C)).map((d) => d.id);
  assert.deepStrictEqual(await ids(), [B]);
  await s.remove(t.file, B);
  assert.deepStrictEqual(await ids(), [A], 'the later one was only undone: the first is offered again');
  await s.write(t.file, draft(B, 'first, and more\n', t.file, { from: A }));
  await s.removeAll(t.file, B);
  assert.deepStrictEqual(fs.readdirSync(s.dir), [], 'saved or discarded: both are gone');
});

// ── the routes ──
function call(srv, pathname, body, more) {
  const o = more || {};
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: srv.port, path: pathname, method: 'POST',
      headers: Object.assign({ 'content-type': 'application/json', cookie: srv.cookie }, o.headers) }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { json = null; }
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', reject);
    req.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
}

check('the routes: token, content type, open files only, and a round trip', async () => {
  const t = temp();
  const srv = await createEditorServer({ files: [t.file], configDir: t.cfg });
  try {
    const page = await (await fetch(srv.pageUrlFor(t.file), { headers: { cookie: srv.cookie } })).text();
    assert.ok(page.includes('"drafts":true') && page.includes('root.md2docPageDrafts'), 'the page is told');
    assert.strictEqual(fs.existsSync(path.join(t.cfg, 'drafts')), false, 'opening the page wrote nothing');
    const w = { fileId: 0, id: A, seq: 1, text: '# Doc\ntyped\n', baseMtimeMs: base(t.file) };
    for (const verb of ['write', 'list', 'read', 'discard']) {
      const p = '/api/draft/' + verb;
      assert.strictEqual((await call(srv, p, w, { headers: { cookie: '' } })).status, 403, verb + ' without the token');
      assert.strictEqual((await call(srv, p, w, { headers: { 'content-type': 'text/plain' } })).status, 415, verb + ' as a simple request');
      assert.strictEqual((await call(srv, p, w, { headers: { host: 'evil.example:' + srv.port } })).status, 403, verb + ' from another host name');
      assert.strictEqual((await call(srv, p, Object.assign({}, w, { fileId: 9 }))).status, 404, verb + ' on a file not open');
      assert.strictEqual((await call(srv, p, Object.assign({}, w, { id: '../x' }))).status, 400, verb + ' with a bad id');
    }
    assert.strictEqual(fs.existsSync(path.join(t.cfg, 'drafts')), false, 'none of those wrote anything');
    assert.strictEqual((await call(srv, '/api/draft/write', Object.assign({}, w, { text: 5 }))).status, 400);
    assert.strictEqual((await call(srv, '/api/draft/write', w)).status, 200);
    const list = await call(srv, '/api/draft/list', { fileId: 0, id: B });
    assert.deepStrictEqual(list.json.drafts.map((d) => [d.id, d.changedOnDisk, d.inUse, 'text' in d]), [[A, false, false, false]]);
    assert.strictEqual((await call(srv, '/api/draft/read', { fileId: 0, id: A })).json.text, w.text);
    assert.strictEqual((await call(srv, '/api/draft/discard', { fileId: 0, id: A })).status, 200);
    assert.strictEqual((await call(srv, '/api/draft/read', { fileId: 0, id: A })).status, 404);
    assert.strictEqual(fs.readFileSync(t.file, 'utf8'), '# Doc\n', 'the document itself was never written');
  } finally { srv.close(); }
});

check('a folder that cannot be written answers 507 and the server goes on', async () => {
  const t = temp();
  fs.writeFileSync(t.cfg, 'a file where the folder should be');
  const srv = await createEditorServer({ files: [t.file], configDir: t.cfg });
  try {
    const r = await call(srv, '/api/draft/write', { fileId: 0, id: A, text: 'x', baseMtimeMs: 1 });
    assert.strictEqual(r.status, 507);
    assert.strictEqual(r.json.error, 'draft-failed');
    assert.deepStrictEqual((await call(srv, '/api/draft/list', { fileId: 0, id: B })).json.drafts, []);
    const saved = await call(srv, '/api/save', { fileId: 0, content: '# Saved\n', baseMtimeMs: base(t.file) });
    assert.strictEqual(saved.status, 200, 'saving is untouched');
  } finally { srv.close(); }
});

check('a draft that cannot be deleted: the answer says why', async () => {
  const dir = path.join(path.sep, 'home', 'u', '.md2doc', 'drafts');
  const shown = '~' + dir.slice(path.join(path.sep, 'home', 'u').length);
  const why = (code, platform) => discardReason({ code }, dir, { platform: platform || 'linux', home: path.join(path.sep, 'home', 'u') });
  assert.strictEqual(why('EACCES'), '沒有權限刪除 ' + shown + ' 裡的檔案');
  assert.strictEqual(why('EPERM', 'win32'), '草稿檔正被其他程式使用，或沒有權限刪除 ' + shown + ' 裡的檔案');
  assert.strictEqual(why('EBUSY'), '草稿檔正被其他程式使用');
  assert.strictEqual(why('EROFS'), shown + ' 所在的磁碟是唯讀的');
  assert.strictEqual(why('EIO'), '刪除 ' + shown + ' 裡的檔案時發生錯誤（EIO）');
  assert.strictEqual(discardReason({ code: 'EROFS' }, dir, { home: path.join(path.sep, 'home', 'other') }), dir + ' 所在的磁碟是唯讀的', 'outside the home folder: the whole path');
  const t = temp();
  const srv = await createEditorServer({ files: [t.file], configDir: t.cfg });
  try {
    assert.strictEqual((await call(srv, '/api/draft/write', { fileId: 0, id: A, text: 'x', baseMtimeMs: 1 })).status, 200);
    // A folder where the draft was: unlink refuses it, for root too.
    const drafts = path.join(t.cfg, 'drafts');
    const name = fs.readdirSync(drafts).find((n) => n.endsWith('.json'));
    fs.unlinkSync(path.join(drafts, name));
    fs.mkdirSync(path.join(drafts, name));
    const r = await call(srv, '/api/draft/discard', { fileId: 0, id: A });
    assert.strictEqual(r.status, 507);
    assert.ok(r.json.reason.includes(drafts), r.json.reason);
  } finally { srv.close(); }
});

check('a server with no settings folder has no drafts', async () => {
  const t = temp();
  const srv = await createEditorServer({ files: [t.file] });
  try {
    const page = await (await fetch(srv.pageUrlFor(t.file), { headers: { cookie: srv.cookie } })).text();
    assert.ok(page.includes('"drafts":false'), 'the page is told there are none');
    assert.strictEqual((await call(srv, '/api/draft/write', { fileId: 0, id: A, text: 'x', baseMtimeMs: 1 })).status, 404);
  } finally { srv.close(); }
});

(async () => {
  for (const [name, fn] of checks) {
    try { await fn(); } catch (e) { console.error('FAIL ' + name); throw e; }
    console.log('OK ' + name);
  }
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
  console.log('draft-store.test.js OK (' + checks.length + ' checks)');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
