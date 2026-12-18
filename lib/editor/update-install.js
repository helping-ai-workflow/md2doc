'use strict';
// v3.36.0: 「更新到 X.Y.Z」 on the edit page of the Windows zip (approved preview
// Q7zivfCKm1TPshW3ZxDbzX, option A; this batch: download, checks, swap,
// rollback, and the file opened again in a new tab). The work is the
// launcher's (windows/launcher/src/selfupdate/): a program cannot replace the
// files it runs from, so this side only starts md2doc.exe and reads what it
// writes in `<folder>\_update\progress.json`.
//
//   start()   md2doc.exe --update-download           (detached, no window)
//   status()  progress.json, with a stopped updater turned into an error
//   cancel()  `_update\cancel`, which the download checks between chunks
//   apply()   md2doc.exe --update-apply -- <files>   (the server then exits)
//
// sessions: each portable edit server notes itself in
// `<configDir>/sessions/<pid>.json` ({ pid, root, files, port, token }).
//
// v3.36.0 batch 2 (approved preview v2: back to the same tab, same place):
// 「儲存並更新」 starts a ROUND, coordinated by the server whose page pressed it
// (coordinate()): every md2doc server from this folder (itself and each peer
// session, reached on its port with its own cookie) tells its open pages over
// the /api/alive stream to save (asking first when there are unsaved changes)
// and to report where they are; once every page is ready, each server's
// resume note (sessions/resume-<pid>.json: its port, token, files and the
// pages' places) is written, the peers end, the launcher is started with
// `--update-apply --resume-plan <plan>` and this server ends too. The launcher
// starts each session again on its old port with its old token
// (MD2DOC_RESUME, lib/editor/cli.js), so a waiting tab reloads itself.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ACTIVE = ['downloading', 'verifying', 'applying'];

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return null;
  }
}

// Whether the folder takes a new file (Program Files, a read-only share: no).
function writable(dir) {
  const probe = path.join(dir, '.md2doc-write-test-' + process.pid);
  try {
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return true;
  } catch (e) {
    return false;
  }
}

// What the page may offer, from the folder and the IT switches: 'install',
// 'off' (no-auto-install: the notice stays, the browser download only), or
// 'unwritable' (the folder takes no writes: say so, browser download only).
function installMode(env, root, fsImpl) {
  const f = fsImpl || fs;
  if (!root) return 'off';
  if (env.MD2DOC_NO_AUTO_INSTALL === '1') return 'off';
  try {
    if (f.existsSync(path.join(root, 'no-auto-install'))) return 'off';
    if (!f.existsSync(path.join(root, 'md2doc.exe'))) return 'off';
  } catch (e) {
    return 'off';
  }
  return writable(root) ? 'install' : 'unwritable';
}

function createInstaller({ root, configDir, hooks = {} }) {
  const dir = path.join(root, '_update');
  const progressFile = path.join(dir, 'progress.json');
  const exe = path.join(root, 'md2doc.exe');
  const isAlive = hooks.alive || alive;
  const run = hooks.spawn || ((cmd, args) => {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  });

  function status() {
    const p = readJsonFile(progressFile);
    if (!p || typeof p !== 'object') return null;
    if (ACTIVE.indexOf(p.phase) !== -1 && !isAlive(p.pid)) {
      // The updater stopped without a word (killed, a crash). An apply that
      // stopped is put back by the next launch; a download is tried again.
      return Object.assign({}, p, { phase: 'error', error: p.phase === 'applying' ? 'interrupted' : 'network',
        detail: 'the updater stopped' });
    }
    return p;
  }

  function start() {
    try { fs.unlinkSync(path.join(dir, 'cancel')); } catch (e) { /* none */ }
    run(exe, ['--update-download']);
  }

  function cancel() {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'cancel'), '');
  }

  // Dismissing a finished or failed attempt (its banner's ×).
  function clear() {
    const p = readJsonFile(progressFile);
    if (p && ACTIVE.indexOf(p.phase) !== -1 && isAlive(p.pid)) return;
    if (p && p.phase === 'ready') return;
    try { fs.unlinkSync(progressFile); } catch (e) { /* none */ }
  }

  function apply(files) {
    run(exe, ['--update-apply', '--'].concat(files));
  }

  const sessionsDir = configDir ? path.join(configDir, 'sessions') : null;
  const sessionFile = sessionsDir ? path.join(sessionsDir, process.pid + '.json') : null;
  function registerSession(files, port, token) {
    if (!sessionFile) return;
    try {
      fs.mkdirSync(sessionsDir, { recursive: true });
      // The token lets the coordinating server reach this one; the folder is
      // the person's own (settings.json's), the file theirs alone.
      fs.writeFileSync(sessionFile, JSON.stringify({ pid: process.pid, root, files, port, token }), { mode: 0o600 });
    } catch (e) { /* the list is a courtesy: never fatal */ }
  }
  function unregisterSession() {
    if (!sessionFile) return;
    try { fs.unlinkSync(sessionFile); } catch (e) { /* gone */ }
  }
  // The other md2doc servers from this folder, as their notes say.
  function peers() {
    if (!sessionsDir) return [];
    let names = [];
    try { names = fs.readdirSync(sessionsDir); } catch (e) { return []; }
    const out = [];
    names.forEach((n) => {
      const m = /^(\d+)\.json$/.exec(n);
      if (!m || Number(m[1]) === process.pid) return;
      if (!isAlive(Number(m[1]))) {
        try { fs.unlinkSync(path.join(sessionsDir, n)); } catch (e) { /* gone */ }
        return;
      }
      const s = readJsonFile(path.join(sessionsDir, n));
      if (!s || path.resolve(String(s.root || '')).toLowerCase() !== path.resolve(root).toLowerCase()) return;
      if (!Number.isInteger(s.port) || typeof s.token !== 'string') return;
      out.push({ pid: Number(m[1]), port: s.port, token: s.token, files: Array.isArray(s.files) ? s.files.map(String) : [] });
    });
    return out;
  }

  // Writes one session's resume note and returns its path.
  function writeResume(pid, note) {
    const file = path.join(sessionsDir, 'resume-' + pid + '.json');
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(note), { mode: 0o600 });
    return file;
  }

  function writePlan(id, files) {
    const file = path.join(sessionsDir, 'update-plan-' + id + '.json');
    fs.writeFileSync(file, JSON.stringify({ sessions: files }), { mode: 0o600 });
    return file;
  }

  // 儲存並更新 with a plan: the launcher opens each session again from it.
  function applyWithPlan(plan) {
    run(exe, ['--update-apply', '--resume-plan', plan]);
  }

  // The documents other md2doc servers from this folder have open.
  function otherSessions() {
    if (!sessionsDir) return [];
    let names = [];
    try { names = fs.readdirSync(sessionsDir); } catch (e) { return []; }
    const out = [];
    names.forEach((n) => {
      const m = /^(\d+)\.json$/.exec(n);
      if (!m || Number(m[1]) === process.pid) return;
      const s = readJsonFile(path.join(sessionsDir, n));
      if (!isAlive(Number(m[1]))) {
        try { fs.unlinkSync(path.join(sessionsDir, n)); } catch (e) { /* gone */ }
        return;
      }
      if (!s || path.resolve(String(s.root || '')).toLowerCase() !== path.resolve(root).toLowerCase()) return;
      (Array.isArray(s.files) ? s.files : []).forEach((f) => out.push(String(f)));
    });
    return out;
  }

  return { status, start, cancel, clear, apply, applyWithPlan, registerSession, unregisterSession, otherSessions, peers,
    writeResume, writePlan, progressFile };
}

// ── A round's bookkeeping on ONE server: which of its files have a page open
// (an /api/alive stream at prepare time) and what each page answered. ──
function createRound(id, openFileIds) {
  const expected = new Set(openFileIds);
  const reports = new Map();
  return {
    id,
    report(fileId, state, resume) {
      if (!expected.has(fileId)) expected.add(fileId);
      reports.set(fileId, { state: String(state), resume: resume && typeof resume === 'object' ? resume : null });
    },
    // A page that went away (its stream closed) is no longer waited for.
    gone(fileId) { if (!reports.has(fileId)) expected.delete(fileId); },
    view() {
      const states = [...expected].map((f) => ({ fileId: f, state: reports.has(f) ? reports.get(f).state : 'pending' }));
      const resume = {};
      reports.forEach((v, f) => { if (v.state === 'ready' && v.resume) resume[f] = v.resume; });
      return { id, done: states.every((x) => x.state !== 'pending'), states, resume };
    },
  };
}

// ── The coordinator. `self` is this server's own side, `remote` reaches a
// peer: both answer prepare(id, version) / round(id) / abort(id) / shutdown(id).
// Resolves { ok: true, notes } once every page is ready (notes: one per
// server: { pid, port, token, files, resume }), or { ok: false, error, files }
// after aborting everywhere: 'declined' (a page said 先不要更新), 'blocked'
// (its save failed), 'timeout', 'unreachable' (a peer did not answer). ──
async function coordinate({ id, version, self, peers, remote, timeoutMs = 120000, tickMs = 300, now = Date.now, sleep }) {
  const nap = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const sides = [{ side: self, info: self.info }].concat(peers.map((p) => ({ side: remote(p), info: p })));
  const abortAll = async () => { await Promise.all(sides.map(({ side }) => Promise.resolve(side.abort(id)).catch(() => {}))); };
  for (const { side, info } of sides) {
    try { await side.prepare(id, version); } catch (e) {
      // A peer that does not answer may have just ended on its own: it is
      // no longer running anything from the folder, so it is left out.
      if (side !== self) { info.gone = true; continue; }
      await abortAll();
      return { ok: false, error: 'unreachable', files: info.files || [] };
    }
  }
  const live = sides.filter((s) => !s.info.gone);
  const start = now();
  for (;;) {
    const views = [];
    for (const s of live) {
      try { views.push({ s, v: await s.side.round(id) }); } catch (e) { views.push({ s, v: null }); }
    }
    const fileName = (s, fileId) => path.basename(String((s.info.files || [])[fileId] || ''));
    const bad = [];
    let pending = false;
    views.forEach(({ s, v }) => {
      if (!v) { pending = true; return; }
      v.states.forEach((x) => {
        if (x.state === 'declined' || x.state === 'blocked') bad.push({ state: x.state, file: fileName(s, x.fileId) });
        else if (x.state === 'pending') pending = true;
      });
    });
    if (bad.length) {
      await abortAll();
      return { ok: false, error: bad.some((b) => b.state === 'blocked') ? 'blocked' : 'declined', files: bad.map((b) => b.file) };
    }
    if (!pending) {
      const notes = views.map(({ s, v }) => ({ pid: s.info.pid, port: s.info.port, token: s.info.token, files: s.info.files,
        resume: Object.keys(v.resume).reduce((o, f) => { o[(s.info.files || [])[f]] = v.resume[f]; return o; }, {}) }));
      return { ok: true, notes, peers: live.filter((s) => s.side !== self) };
    }
    if (now() - start > timeoutMs) {
      const waiting = [];
      views.forEach(({ s, v }) => (v ? v.states : []).forEach((x) => { if (x.state === 'pending') waiting.push(fileName(s, x.fileId)); }));
      await abortAll();
      return { ok: false, error: 'timeout', files: waiting };
    }
    await nap(tickMs);
  }
}

// A peer reached over HTTP on 127.0.0.1 with its own session cookie.
function httpPeer(p, request) {
  const call = (what, body) => request(p.port, '/api/update/' + what, 'md2doc-' + p.port + '=' + p.token, body);
  return {
    prepare: (id, version) => call('prepare', { id, version }).then(okJson),
    round: (id) => call('round', { id }).then(okJson),
    abort: (id) => call('abort', { id }).then(okJson),
    shutdown: (id) => call('shutdown', { id }).then(okJson),
  };
}
function okJson(r) {
  if (r.status !== 200) throw new Error('HTTP ' + r.status);
  return r.json;
}

function httpRequest(port, p, cookie, body) {
  const http = require('http');
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body || {});
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: p, timeout: 5000,
      headers: { cookie, 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { /* not JSON */ } resolve({ status: res.statusCode, json: j }); });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(data);
  });
}

module.exports = { createInstaller, installMode, alive, ACTIVE, createRound, coordinate, httpPeer, httpRequest };
