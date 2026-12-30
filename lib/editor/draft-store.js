'use strict';
// Unsaved work that survives a crash: the server half. The page half is
// page/drafts.js; the design and its limits are in docs/claude/drafts.md.
//
// Where: `<configDir>/drafts/`, md2doc's own per-user folder (settings.js).
// Not beside the document (it would show up in people's Git trees) and not in
// localStorage (the port, so the origin, changes from run to run).
//
// One draft per page load, `<file key>.<draft id>.json`: two tabs, or two
// md2doc processes, on one document each write their own file and can never
// overwrite each other. `<file key>` is a hash of the document's path
// (pathKey()), so the folder's names say nothing about what was edited and
// are legal on every file system.
//
// Which drafts are still being typed into: the server that owns the page
// keeps a lease, `<file key>.<draft id>.open`, whose mtime it renews while
// the page's /api/alive connection is open. A lease that stopped being
// renewed, or whose process is gone, means the page is gone too, and its
// draft is what a crash left behind.
//
// Nothing here may disturb editing: every method that touches the disk is
// asynchronous, and the folder is only made by the first draft written.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const FORMAT = 1;
const EXPIRE_MS = 30 * 24 * 3600 * 1000;
const TMP_EXPIRE_MS = 24 * 3600 * 1000;
const SWEEP_EVERY_MS = 24 * 3600 * 1000;
const LEASE_RENEW_MS = 15 * 1000;
const LEASE_STALE_MS = 45 * 1000;
const ID_RE = /^[a-z0-9]{16,40}$/;
const NAME_RE = /^([0-9a-f]{32})\.([a-z0-9]{16,40})\.(json|open)$/;

// The page's text never has the byte order mark; a save puts it back (server.js).
const withoutBom = (bytes) => (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF ? bytes.subarray(3) : bytes);
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

// The one spelling of a document's path that every way of opening it shares.
// Windows: the drive and folder names ignore case, `/` is `\`, and `\\?\` is
// only a prefix. A file inside WSL (`\\wsl$\` and `\\wsl.localhost\` are the
// same share) keeps the case of its Linux part: a.md and A.md are two files
// there.
function pathKey(file, platform) {
  if ((platform || process.platform) !== 'win32') return String(file);
  let p = String(file).replace(/\//g, '\\');
  if (/^\\\\\?\\UNC\\/i.test(p)) p = '\\\\' + p.slice(8);
  else if (/^\\\\\?\\/.test(p)) p = p.slice(4);
  const wsl = /^\\\\wsl(?:\$|\.localhost)\\([^\\]+)(.*)$/i.exec(p);
  if (wsl) return '\\\\wsl.localhost\\' + wsl[1].toLowerCase() + wsl[2];
  return p.toLowerCase();
}

function fileKey(file, platform) {
  let real = path.resolve(file);
  // A document opened through a symbolic link is the same document.
  try { real = fs.realpathSync.native(real); } catch (e) { /* gone or unreadable: the path as given */ }
  return sha256(Buffer.from(pathKey(real, platform), 'utf8')).slice(0, 32);
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return !!e && e.code === 'EPERM'; }
}

function createDraftStore(options) {
  const opts = options || {};
  const dir = path.join(opts.configDir, 'drafts');
  const now = opts.now || Date.now;
  const fsp = opts.fsp || fs.promises;
  const host = opts.host || os.hostname();
  const pid = opts.pid || process.pid;
  const alive = opts.pidAlive || pidAlive;
  const leases = new Map(); // draft id -> { file, timer }
  const queues = new Map(); // draft id -> the last operation on that draft
  const lastSeq = new Map(); // draft id -> the newest numbered request of its page
  let tmpSeq = 0;
  let sweptAt = -Infinity;

  // A document's key is worked out once, while the file is there: a file that is
  // away for a moment cannot be resolved, and would look like another document.
  const keys = new Map();
  function keyOf(file) {
    if (!keys.has(file)) keys.set(file, fileKey(file, opts.platform));
    return keys.get(file);
  }
  (opts.files || []).forEach(keyOf);
  const nameOf = (file, id, ext) => path.join(dir, keyOf(file) + '.' + id + '.' + ext);
  function checkId(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) throw Object.assign(new Error('bad draft id'), { code: 'EDRAFTID' });
  }
  // Operations on one draft run in the order they were asked for: a removal
  // asked for after a write must not be overtaken by it.
  function inOrder(id, run) {
    const next = (queues.get(id) || Promise.resolve()).then(run, run);
    const kept = next.catch(() => {});
    queues.set(id, kept);
    kept.then(() => { if (queues.get(id) === kept) queues.delete(id); });
    return next;
  }

  // The write of a page that is going away can reach the server ahead of the
  // one sent before it. The page numbers them: an older one changes nothing.
  function overtaken(id, seq) {
    if (typeof seq !== 'number') return false;
    if (seq <= (lastSeq.get(id) || 0)) return true;
    lastSeq.set(id, seq);
    return false;
  }

  async function ensureDir() {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    // An existing folder keeps its mode through mkdir. Best effort: Windows
    // and some shares have no such mode.
    if (process.platform !== 'win32') await fsp.chmod(dir, 0o700).catch(() => {});
  }

  // The old draft or the new one, never half of one, also after a power cut:
  // a temporary file, fsync, rename, then fsync of the folder (POSIX).
  async function writeAtomic(target, text) {
    const tmp = target + '.' + pid + '.' + (++tmpSeq) + '.tmp';
    let handle;
    try {
      handle = await fsp.open(tmp, 'wx', 0o600);
      await handle.writeFile(text, 'utf8');
      await handle.sync().catch((e) => { if (e.code !== 'EINVAL' && e.code !== 'ENOTSUP') throw e; });
      await handle.close();
      handle = null;
      await renameOver(tmp, target);
    } catch (e) {
      if (handle) await handle.close().catch(() => {});
      await fsp.unlink(tmp).catch(() => {});
      throw e;
    }
    if (process.platform === 'win32') return;
    let folder;
    try { folder = await fsp.open(dir, 'r'); await folder.sync(); } catch (e) { /* not every file system allows it */ } finally {
      if (folder) await folder.close().catch(() => {});
    }
  }
  // Windows refuses a rename while a virus scanner holds either file open.
  async function renameOver(from, to) {
    for (let i = 0; ; i++) {
      try { return await fsp.rename(from, to); } catch (e) {
        if (i >= 4 || (e.code !== 'EPERM' && e.code !== 'EACCES' && e.code !== 'EBUSY')) throw e;
        await new Promise((r) => setTimeout(r, 20 * (i + 1)));
      }
    }
  }

  async function readRecord(file) {
    const v = JSON.parse(await fsp.readFile(file, 'utf8'));
    if (!v || v.v !== FORMAT || typeof v.text !== 'string' || typeof v.savedAt !== 'number') throw new Error('not a draft');
    return v;
  }

  // draft: { id, text, baseMtimeMs, baseHash, seq, from }; `from`: the draft that
  // was restored to make this one, still on disk.
  function write(file, draft) {
    checkId(draft.id);
    return inOrder(draft.id, async () => {
      if (overtaken(draft.id, draft.seq)) return { savedAt: null };
      await ensureDir();
      const savedAt = now();
      await writeAtomic(nameOf(file, draft.id, 'json'), JSON.stringify({
        v: FORMAT, id: draft.id, path: path.resolve(file), fileName: path.basename(file),
        baseMtimeMs: draft.baseMtimeMs, baseHash: draft.baseHash || null, savedAt, pid, host, from: draft.from || null, text: draft.text,
      }));
      await renewLease(draft.id);
      sweepSometimes();
      return { savedAt };
    });
  }

  function remove(file, id, seq) {
    checkId(id);
    return inOrder(id, async () => {
      if (overtaken(id, seq)) return;
      for (const ext of ['json', 'open']) {
        await fsp.unlink(nameOf(file, id, ext)).catch((e) => { if (e.code !== 'ENOENT') throw e; });
      }
    });
  }

  // A draft, and those it was restored from: their text is saved, or not wanted.
  async function removeAll(file, id) {
    for (const seen = new Set(); id && !seen.has(id);) {
      seen.add(id);
      const rec = await readRecord(nameOf(file, id, 'json')).catch(() => null);
      await remove(file, id);
      id = rec && ID_RE.test(rec.from || '') ? rec.from : null;
    }
  }

  function read(file, id) {
    checkId(id);
    return inOrder(id, async () => {
      try { return await readRecord(nameOf(file, id, 'json')); } catch (e) {
        if (e.code === 'ENOENT') return null;
        throw e;
      }
    });
  }

  // What the document says now, and whether that is what a draft began from.
  async function onDisk(file) {
    try {
      const bytes = await fsp.readFile(file);
      return { bytes, hash: sha256(bytes), mtimeMs: (await fsp.stat(file)).mtimeMs };
    } catch (e) { return { bytes: null, hash: null, mtimeMs: null }; }
  }
  const differs = (rec, disk) => (rec.baseHash ? rec.baseHash !== disk.hash : rec.baseMtimeMs !== disk.mtimeMs);
  const changedOnDisk = async (file, rec) => differs(rec, await onDisk(file));

  // ── leases ──
  // hold() only remembers the page: the lease file is written beside its first
  // draft, so a document nobody edits leaves no trace.
  function hold(file, id) {
    checkId(id);
    if (leases.has(id)) return;
    const timer = setInterval(() => { inOrder(id, () => renewLease(id)).catch(() => {}); }, opts.leaseRenewMs || LEASE_RENEW_MS);
    if (timer.unref) timer.unref();
    leases.set(id, { file, timer });
    // A page connected again has a draft already: in use from now, not from the next renewal.
    inOrder(id, () => renewLease(id)).catch(() => {});
  }
  async function renewLease(id) {
    const lease = leases.get(id);
    if (!lease) return;
    const has = await fsp.stat(nameOf(lease.file, id, 'json')).then(() => true, () => false);
    if (!has || !leases.has(id)) return;
    await fsp.writeFile(nameOf(lease.file, id, 'open'), JSON.stringify({ pid, host }), { mode: 0o600 }).catch(() => {});
  }
  function release(id) {
    const lease = leases.get(id);
    if (!lease) return Promise.resolve();
    clearInterval(lease.timer);
    leases.delete(id);
    return inOrder(id, () => fsp.unlink(nameOf(lease.file, id, 'open')).catch(() => {}));
  }
  async function inUse(file, id) {
    if (leases.has(id)) return true;
    const p = nameOf(file, id, 'open');
    try {
      const st = await fsp.stat(p);
      if (Math.abs(now() - st.mtimeMs) > (opts.leaseStaleMs || LEASE_STALE_MS)) return false;
      const v = JSON.parse(await fsp.readFile(p, 'utf8'));
      // This process holds no lease on it (above), whatever the file says. A
      // process on another machine (a home folder on a share) cannot be
      // asked: its clock is all there is.
      if (v.host !== host) return true;
      return v.pid !== pid && alive(v.pid);
    } catch (e) {
      return false;
    }
  }

  // The drafts of one document, newest first, without their text. `except` is
  // the asking page's own. A draft that says what the file already says holds
  // no unsaved work: it is not offered, and is removed unless a page still
  // writes it. Neither is one another draft took over (`from`). A file that
  // cannot be read as a draft is left alone.
  async function list(file, except) {
    sweepSometimes();
    const prefix = keyOf(file) + '.';
    let names;
    try { names = await fsp.readdir(dir); } catch (e) { return []; }
    const mine = names.map((n) => NAME_RE.exec(n)).filter((m) => m && m[3] === 'json' && m[0].startsWith(prefix) && m[2] !== except);
    if (!mine.length) return [];
    const disk = await onDisk(file);
    const out = [];
    const takenOver = new Set();
    for (const m of mine) {
      let rec;
      try { rec = await readRecord(path.join(dir, m[0])); } catch (e) { continue; }
      if (now() - rec.savedAt > (opts.expireMs || EXPIRE_MS)) continue;
      const used = await inUse(file, m[2]);
      if (disk.bytes !== null && Buffer.from(rec.text, 'utf8').equals(withoutBom(disk.bytes))) {
        if (!used) await removeAll(file, m[2]).catch(() => {});
        continue;
      }
      if (rec.from) takenOver.add(rec.from);
      out.push({
        id: m[2], savedAt: rec.savedAt, bytes: Buffer.byteLength(rec.text, 'utf8'), baseMtimeMs: rec.baseMtimeMs, inUse: used,
        changedOnDisk: differs(rec, disk),
      });
    }
    return out.filter((d) => !takenOver.has(d.id)).sort((a, b) => b.savedAt - a.savedAt);
  }

  // In the background, when a page asks for its drafts or writes one, once a day: a
  // draft goes after its 30 days also when nothing is edited any more.
  function sweepSometimes() {
    if (now() - sweptAt < SWEEP_EVERY_MS) return;
    sweptAt = now();
    sweep().catch(() => {});
  }
  // Old drafts, leases whose draft is gone, and temporary files a crash left.
  async function sweep() {
    let names;
    try { names = await fsp.readdir(dir); } catch (e) { return; }
    const all = new Set(names);
    // Another process may have the page open.
    const held = (p) => fsp.stat(p.replace(/json$/, 'open')).then((st) => now() - st.mtimeMs < (opts.leaseStaleMs || LEASE_STALE_MS), () => false);
    for (const n of names) {
      const p = path.join(dir, n);
      try {
        const m = NAME_RE.exec(n);
        const age = now() - (await fsp.stat(p)).mtimeMs;
        if (/^[0-9a-f]{32}\.[a-z0-9]{16,40}\.json\..*\.tmp$/.test(n)) {
          if (age > TMP_EXPIRE_MS) await fsp.unlink(p);
        } else if (m && m[3] === 'json') {
          if (age > (opts.expireMs || EXPIRE_MS) && !leases.has(m[2]) && !await held(p)) await fsp.unlink(p);
        } else if (m && !all.has(m[1] + '.' + m[2] + '.json') && age > (opts.leaseStaleMs || LEASE_STALE_MS)) {
          await fsp.unlink(p);
        }
      } catch (e) { /* another process may be sweeping too */ }
    }
  }

  // Every write asked for so far is on disk (the server's shutdown).
  const settled = () => Promise.all([...queues.values()]).then(() => {});
  function close() { return Promise.all([...leases.keys()].map(release)).then(settled); }

  return { dir, write, read, remove, removeAll, changedOnDisk, list, hold, release, inUse, sweep, settled, close };
}

// Why a draft could not be deleted, for the bar's 「無法捨棄：…」: the cause the
// system gave, as nano and VS Code show it, never "try again later".
function discardReason(e, dir, { platform = process.platform, home = os.homedir() } = {}) {
  const code = e && e.code;
  const inHome = home && dir.startsWith(home + path.sep);
  const where = inHome ? '~' + dir.slice(home.length) : dir;
  if (code === 'EROFS') return where + ' 所在的磁碟是唯讀的';
  if (code === 'EBUSY') return '草稿檔正被其他程式使用';
  if (code === 'EACCES' || code === 'EPERM') {
    // Windows gives the same code for a file another program holds open.
    return (platform === 'win32' ? '草稿檔正被其他程式使用，或' : '') + '沒有權限刪除 ' + where + ' 裡的檔案';
  }
  return '刪除 ' + where + ' 裡的檔案時發生錯誤（' + (code || (e && e.message) || '原因不明') + '）';
}

// The page's draft calls, POST /api/draft/<verb>. `ctx` is what server.js
// lends: { store, absFiles, readJson, send, baseHashOf(fileId, mtimeMs) }.
// A page reaches only the drafts of a document this server has open.
const ROUTES = ['/api/draft/write', '/api/draft/list', '/api/draft/read', '/api/draft/discard'];

async function handleDraftRequest(req, res, pathname, ctx) {
  const { store, send } = ctx;
  if (!store) return send(res, 404, { error: 'no settings folder' });
  const body = (await ctx.readJson(req)) || {};
  const file = Number.isInteger(body.fileId) ? ctx.absFiles[body.fileId] : undefined;
  if (!file) return send(res, 404, { error: 'unknown file' });
  if (typeof body.id !== 'string' || !ID_RE.test(body.id)) return send(res, 400, { error: 'bad draft id' });
  try {
    if (pathname === '/api/draft/list') return send(res, 200, { drafts: await store.list(file, body.id) });
    if (pathname === '/api/draft/read') {
      const rec = await store.read(file, body.id);
      if (!rec) return send(res, 404, { error: 'no such draft' });
      return send(res, 200, { text: rec.text, savedAt: rec.savedAt, baseMtimeMs: rec.baseMtimeMs, changedOnDisk: await store.changedOnDisk(file, rec) });
    }
    if (pathname === '/api/draft/discard') {
      await (body.all === true ? store.removeAll(file, body.id) : store.remove(file, body.id, body.seq));
      return send(res, 200, { ok: true });
    }
    if (typeof body.text !== 'string') return send(res, 400, { error: 'text must be a string' });
    if (typeof body.baseMtimeMs !== 'number') return send(res, 400, { error: 'baseMtimeMs must be a number' });
    return send(res, 200, await store.write(file, {
      id: body.id, seq: body.seq, from: typeof body.from === 'string' && ID_RE.test(body.from) ? body.from : null, text: body.text, baseMtimeMs: body.baseMtimeMs, baseHash: ctx.baseHashOf(body.fileId, body.baseMtimeMs),
    }));
  } catch (e) {
    // A full disk or a read-only home: the page keeps editing and tries again.
    const answer = { error: 'draft-failed', code: (e && e.code) || null };
    if (pathname === '/api/draft/discard') answer.reason = discardReason(e, store.dir);
    return send(res, 507, answer);
  }
}

module.exports = { createDraftStore, handleDraftRequest, discardReason, pathKey, fileKey, ROUTES, ID_RE, EXPIRE_MS, LEASE_RENEW_MS, LEASE_STALE_MS };
