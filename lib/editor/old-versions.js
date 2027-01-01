'use strict';
// Where 比較版本 gets an old version from (docs/claude/compare.md): the file's Git
// history, or what was sent for review (`<name>.comments.json` beside the .md).
// A third one, another .md, is picked in the page and comes with its text.
//
// Git only ever reads here. It is run with an argument array, never a shell; by
// the path it was found at, so that no `git` lying beside the document is run;
// with a time limit; and with everything off that a repository's own settings
// could start: pager, external diff, textconv, signature check, fsmonitor, the
// network. Without Git, or outside a repository, there is simply nothing to list.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isUtf8Bytes } = require('../utf8.js');

const TIMEOUT_MS = 15000;
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_COMMITS = 300;

// The absolute path of git, or null. Only PATH entries that are absolute count:
// Windows would look in the working folder first.
function findGit({ env = process.env, platform = process.platform, exists = fs.existsSync } = {}) {
  const win = platform === 'win32';
  const P = win ? path.win32 : path.posix;
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  const dirs = String((key && env[key]) || '').split(win ? ';' : ':').map((d) => d.replace(/^"|"$/g, '')).filter((d) => P.isAbsolute(d));
  if (win) for (const k of ['ProgramFiles', 'ProgramW6432', 'LOCALAPPDATA']) if (env[k]) dirs.push(P.join(env[k], ...(k === 'LOCALAPPDATA' ? ['Programs'] : []), 'Git', 'cmd'));
  for (const d of dirs) {
    const file = P.join(d, win ? 'git.exe' : 'git');
    if (exists(file)) return file;
  }
  return null;
}

function gitEnv() {
  const env = {};
  for (const k of Object.keys(process.env)) if (!/^GIT_/i.test(k)) env[k] = process.env[k];
  return Object.assign(env, {
    GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none',
    GIT_PAGER: 'cat', GIT_LITERAL_PATHSPECS: '1', GIT_NO_REPLACE_OBJECTS: '1', LC_ALL: 'C.UTF-8',
  });
}
const SAFE = ['--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false', '-c', 'log.showSignature=false', '-c', 'diff.external=', '-c', 'diff.relative=false', '-c', 'log.showRoot=true', '-c', 'credential.helper='];

// Runs git on the repository `dir` is in; resolves to a Buffer, or null when it fails.
function runGit(git, dir, args) {
  if (!git) return Promise.resolve(null);
  // Git for Windows takes a folder inside WSL for somebody else's.
  const wsl = /^\\\\wsl(?:\.localhost|\$)\\/i.test(dir) ? ['-c', 'safe.directory=*'] : [];
  return new Promise((resolve) => {
    execFile(git, [...SAFE, ...wsl, '-C', dir, ...args], {
      cwd: os.tmpdir(), encoding: 'buffer', timeout: TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: MAX_BYTES, windowsHide: true, env: gitEnv(), shell: false,
    }, (err, stdout) => resolve(err ? null : stdout));
  });
}

// The commits that changed the file, the newest first: [{ id, subject, date, author, path }],
// `path` the file's name in the repository at that commit.
async function gitVersions(git, docPath) {
  const dir = path.dirname(docPath);
  const out = await runGit(git, dir, ['log', '--follow', '-M', '-n', String(MAX_COMMITS), '--no-ext-diff', '--no-textconv', '--no-show-signature', '--no-color',
    '--encoding=UTF-8', '--format=%H%x00%cI%x00%an%x00%s', '--name-status', '-z', '--', path.basename(docPath)]);
  if (!out) return [];
  const list = [];
  // Four fields, then a status and its one or two names; NUL is in none of them.
  const f = out.toString('utf8').split('\u0000');
  for (let i = 0; i + 3 < f.length;) {
    const [id, date, author, subject] = [f[i].trim(), f[i + 1], f[i + 2], f[i + 3]];
    if (!/^[0-9a-f]{40,64}$/.test(id)) { i++; continue; }
    i += 4;
    for (let m; (m = /^\n?([A-Z])\d*$/.exec(f[i] || '')); ) {
      const two = m[1] === 'R' || m[1] === 'C';
      const name = f[i + (two ? 2 : 1)];
      i += two ? 3 : 2;
      if (name && m[1] !== 'D') list.push({ id, date, author, subject, path: name });
    }
  }
  return list;
}

const LFS = /^version https:\/\/git-lfs\.github\.com\/spec\//;
async function gitFile(git, docPath, id, name) {
  if (!/^[0-9a-f]{40,64}$/.test(id)) return null;
  const bytes = await runGit(git, path.dirname(docPath), ['cat-file', 'blob', id + ':' + name]);
  // A file kept by Git LFS: the repository only has a note of where it is.
  return bytes && !LFS.test(bytes.subarray(0, 60).toString('latin1')) ? bytes : null;
}

// What was sent for review, the newest first: [{ id, label, date, source }]. A
// missing or damaged file is an empty list.
function commentsFile(docPath) {
  return path.join(path.dirname(docPath), path.basename(docPath).replace(/\.(md|markdown|mdown|mkd)$/i, '') + '.comments.json');
}
function sentVersions(docPath) {
  let data;
  try {
    const file = commentsFile(docPath);
    if (fs.statSync(file).size > MAX_BYTES) return [];
    data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\ufeff/, ''));
  } catch (e) { return []; }
  const reviews = data && Array.isArray(data.reviews) ? data.reviews : [];
  return reviews.map((r, i) => ({ r, i })).filter(({ r }) => r && typeof r === 'object' && typeof r.source === 'string')
    .map(({ r, i }) => ({ id: String(r.id === undefined ? i : r.id), label: String(r.label || '').slice(0, 200), date: String(r.date || ''), source: r.source, i }))
    .sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0) || b.i - a.i);
}

// What the page's picker lists: [{ id, name, date, author? }], the last one sent first.
async function listVersions(docPath, { git = findGit() } = {}) {
  const sent = sentVersions(docPath).map((s) => ({ id: 'sent:' + s.id, kind: 'sent', name: s.label, date: s.date }));
  const commits = (await gitVersions(git, docPath)).map((c) => ({ id: 'git:' + c.id, kind: 'git', name: c.subject, date: c.date, author: c.author }));
  return sent.slice(0, 1).concat(commits, sent.slice(1));
}

// One of them by its id: { id, kind, name, date, text, picture(href) } or null.
// `unreadable` in place of the text: it is not UTF-8, and would be written back as other characters.
// `picture` resolves to the bytes a picture of that version had; null where they
// are not to be had, false where the picture is known to be another one by now.
async function readVersion(docPath, id, { git = findGit() } = {}) {
  const m = /^(sent|git):([\s\S]+)$/.exec(String(id));
  if (!m) return null;
  const dir = path.dirname(docPath);
  if (m[1] === 'sent') {
    const s = sentVersions(docPath).find((x) => x.id === m[2]);
    if (!s) return null;
    const when = Date.parse(s.date);
    return { id, kind: 'sent', name: s.label, date: s.date, text: s.source, picture: (href) => sentPicture(git, dir, href, when) };
  }
  const c = (await gitVersions(git, docPath)).find((x) => x.id === m[2]);
  const bytes = c && await gitFile(git, docPath, c.id, c.path);
  if (!bytes) return null;
  if (!isUtf8Bytes(bytes)) return { id, kind: 'git', name: c.subject, unreadable: true };
  return { id, kind: 'git', name: c.subject, date: c.date, author: c.author, text: bytes.toString('utf8'), picture: async (href) => {
    const rel = hrefPath(href);
    if (rel === null || path.isAbsolute(rel) || /^[a-z]:/i.test(rel)) return null;
    const name = path.posix.join(path.posix.dirname(c.path), rel.replace(/\\/g, '/'));
    return name.startsWith('../') ? null : gitFile(git, docPath, c.id, name);
  } };
}

// The file a picture's address names, or null for one that is not a file here.
function hrefPath(href) {
  const h = String(href || '').replace(/[?#].*$/, '');
  if (!h || /^(?:[a-z][a-z0-9+.-]+:|\/\/)/i.test(h)) return null;
  try { return decodeURIComponent(h); } catch (e) { return h; }
}
function localPath(dir, href) {
  const rel = hrefPath(href);
  return rel === null ? null : path.resolve(dir, rel);
}
// The bytes of a picture's file, or null: not there, no ordinary file (a pipe
// would be waited for, a device read for ever), or larger than any picture is.
const MAX_PICTURE = 64 * 1024 * 1024;
function readPicture(file) {
  try {
    const at = fs.statSync(file);
    return at.isFile() && at.size <= MAX_PICTURE ? fs.readFileSync(file) : null;
  } catch (e) { return null; }
}
// A sent version has no pictures of its own: a file nobody has touched since is
// still the one it showed, and one that was has its old bytes in Git, if anywhere.
// `false`: it was touched, and the old bytes are not to be had.
async function sentPicture(git, dir, href, when) {
  const file = localPath(dir, href);
  if (!file || !Number.isFinite(when)) return null;
  let at;
  try { at = fs.statSync(file).mtimeMs; } catch (e) { at = null; }
  if (at !== null && at <= when) return readPicture(file);
  const home = path.dirname(file);
  const name = path.basename(file);
  const out = await runGit(git, home, ['log', '-1', '--before=' + new Date(when).toISOString(), '--format=%H', '--no-show-signature', '--no-ext-diff', '--no-textconv', '--', name]);
  const id = out ? out.toString('latin1').trim() : '';
  const bytes = id && await gitFile(git, file, id, './' + name);
  return bytes || (at === null ? null : false);
}

module.exports = { findGit, listVersions, readVersion, sentVersions, commentsFile, hrefPath, localPath, readPicture, runGit };
