'use strict';
// v3.26.0: the edit page's 匯出 (POST /api/export in lib/editor/server.js).
//
// The text on screen (saved or not; the page posts it, as it does for
// /api/render) is rendered and printed by a CHILD process running
// lib/md2doc.js with --stdin, the same render and the same printPdf() the
// CLI uses (bin/md2doc.js spawns the same file). A PDF of a long spec takes
// seconds of Markdown, diagram and layout work; in a child none of it runs on
// the editor server's event loop, so saving, rendering and the heartbeat keep
// answering while it prints. The child writes into a private temporary folder
// and this module copies the result to its place, so every error about the
// destination (a PDF reader holding the file open, a folder that cannot be
// written) is a plain fs error here, with its code, instead of a line in a
// child's stderr.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const MD2DOC_JS = path.join(__dirname, '..', 'md2doc.js');
// lib/md2doc.js's EXIT_NO_BROWSER, repeated so this module does not load the
// renderer (the editor server already has; a test of this module need not).
const EXIT_NO_BROWSER = 3;
const FORMATS = Object.freeze({ pdf: '.pdf', html: '.html' });

// "spec.md" -> "spec"; "notes.markdown" -> "notes"; "README" -> "README".
function stemOf(docPath) {
  return path.basename(docPath).replace(/\.(md|markdown|mdown|mkd)$/i, '');
}

// Where an export of `docPath` goes: beside it (the default, the same folder
// for a file inside WSL opened through \\wsl.localhost), or in the temporary
// folder when the user asked for it after 無法寫入這個資料夾.
// `suffix` tells a file of another kind from the document's own export.
function exportTarget(docPath, format, { temp = false, tempRoot = os.tmpdir(), suffix = '' } = {}) {
  const ext = FORMATS[format];
  if (!ext) throw new Error('unknown export format: ' + format);
  const dir = temp ? path.join(tempRoot, 'md2doc-export') : path.dirname(docPath);
  const name = stemOf(docPath) + suffix + ext;
  return { dir, name, path: path.join(dir, name), temp: !!temp };
}

// What an fs error on the destination means to the user.
//   'busy'       the file is open in another program (a PDF reader on
//                Windows holds it: EBUSY, or EPERM / EACCES on a file that
//                exists)
//   'unwritable' the folder cannot be written (no permission, read-only
//                media, a folder that went away)
//   null         anything else (reported as a plain failure)
function classifyWriteError(err, { platform = process.platform, dstExists = false } = {}) {
  const code = err && err.code;
  if (code === 'EBUSY') return 'busy';
  if (platform === 'win32' && dstExists && (code === 'EPERM' || code === 'EACCES')) return 'busy';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS' || code === 'ENOENT' || code === 'ENOTDIR') return 'unwritable';
  return null;
}

function dirWritable(dir) {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return fs.statSync(dir).isDirectory();
  } catch (e) {
    return false;
  }
}

function exportError(code, message, extra) {
  const e = new Error(message);
  e.exportCode = code;
  Object.assign(e, extra || {});
  return e;
}

// Renders `text` (whose path is `docPath`; with `page`, a page already drawn)
// to `format` in a child process and
// writes it to `target.path`. Resolves to the path written; rejects with an
// Error whose `exportCode` is 'no-browser', 'busy', 'unwritable' or 'failed'.
// `hooks` exist for the tests: `copyFile(src, dst)` (default fs.copyFileSync),
// `platform`, `spawnChild(args, opts)`.
// `finish(html)`: what is written in place of the HTML that was made (審閱版).
async function runExport({ docPath, text, format, target, page = false, finish, hooks = {} }) {
  const platform = hooks.platform || process.platform;
  const copyFile = hooks.copyFile || ((a, b) => fs.copyFileSync(a, b));
  if (target.temp) fs.mkdirSync(target.dir, { recursive: true });
  if (!dirWritable(target.dir)) throw exportError('unwritable', target.dir + ' cannot be written');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-out-'));
  const out = path.join(work, target.name);
  try {
    const result = await runChild([MD2DOC_JS, docPath, out, '--stdin'].concat(page ? ['--page'] : []), text, hooks);
    if (result.code === EXIT_NO_BROWSER) throw exportError('no-browser', firstErrorLine(result.stderr) || 'no browser');
    if (result.code !== 0 || !fs.existsSync(out)) {
      throw exportError('failed', firstErrorLine(result.stderr) || ('exit ' + result.code));
    }
    if (finish) fs.writeFileSync(out, finish(fs.readFileSync(out, 'utf8')));
    const dstExists = fs.existsSync(target.path);
    try {
      copyFile(out, target.path);
    } catch (e) {
      const kind = classifyWriteError(e, { platform, dstExists });
      throw exportError(kind || 'failed', String((e && e.message) || e), { fsCode: e && e.code });
    }
    return target.path;
  } finally {
    try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) { /* a temp folder left behind is harmless */ }
  }
}

function firstErrorLine(stderr) {
  const lines = String(stderr || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const err = lines.find((l) => /^(\[ERROR\]|error:)/.test(l));
  return (err || lines[0] || '').slice(0, 500);
}

function runChild(args, input, hooks) {
  return new Promise((resolve) => {
    const child = (hooks.spawnChild || ((a, o) => spawn(process.execPath, a, o)))(args, {
      stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true, env: process.env,
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c) => { if (stderr.length < 64 * 1024) stderr += c; });
    child.on('error', (e) => resolve({ code: -1, stderr: String((e && e.message) || e) }));
    child.on('close', (code) => resolve({ code, stderr }));
    child.stdin.on('error', () => {});   // a child that died early: 'close' reports it
    child.stdin.end(input, 'utf8');
  });
}

module.exports = { exportTarget, classifyWriteError, runExport, stemOf, EXIT_NO_BROWSER, MD2DOC_JS };
