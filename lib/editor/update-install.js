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
// `<configDir>/sessions/<pid>.json` ({ pid, root, files }), so 「儲存並更新」
// can say which other documents are still open instead of waiting for them.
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
  function registerSession(files) {
    if (!sessionFile) return;
    try {
      fs.mkdirSync(sessionsDir, { recursive: true });
      fs.writeFileSync(sessionFile, JSON.stringify({ pid: process.pid, root, files }));
    } catch (e) { /* the list is a courtesy: never fatal */ }
  }
  function unregisterSession() {
    if (!sessionFile) return;
    try { fs.unlinkSync(sessionFile); } catch (e) { /* gone */ }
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

  return { status, start, cancel, clear, apply, registerSession, unregisterSession, otherSessions, progressFile };
}

module.exports = { createInstaller, installMode, alive, ACTIVE };
