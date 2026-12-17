'use strict';
// v3.21.1: the editor's remembered settings (today only the reader theme), kept
// in one JSON file on the server side.
//
// Why not localStorage, which the reader page (file://) keeps using: the edit
// server listens on a random port unless --port pins one, so every `md2doc
// --edit` is a new origin (http://127.0.0.1:<port>) with an empty
// localStorage, and a dark choice was forgotten on the next open. A fixed port
// would fix that and break two documents open at once, so the choice lives here
// instead and the server writes it into the page it serves.
//
// Where: `MD2DOC_CONFIG_DIR` when set, otherwise `~/.md2doc`. The home folder,
// not the Windows portable folder, because the choice belongs to the user, the
// home folder is always writable, and the portable folder is replaced whole by
// the next version's zip (a setting kept in it would be lost on every update).
// The variable is what tests use so they never touch the real home.
const fs = require('fs');
const os = require('os');
const path = require('path');

const FILE = 'settings.json';
const THEMES = ['light', 'dark'];

function defaultConfigDir(env) {
  const e = env || process.env;
  if (e.MD2DOC_CONFIG_DIR) return path.resolve(e.MD2DOC_CONFIG_DIR);
  return path.join(os.homedir(), '.md2doc');
}

function readSettings(dir) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (e) {
    return {};
  }
}

// 'light' for anything but a stored 'dark': a missing, unreadable or
// hand-edited file never breaks the page.
function readTheme(dir) {
  return readSettings(dir).theme === 'dark' ? 'dark' : 'light';
}

// Keeps any other key in the file. Written to a temporary file and renamed, so
// a second editor session reading at the same moment sees the old file or the
// new one, never half of one.
function writeTheme(dir, theme) {
  if (THEMES.indexOf(theme) === -1) throw new Error('theme must be light or dark');
  writeSettings(dir, Object.assign(readSettings(dir), { theme }));
}

function writeSettings(dir, next) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, FILE);
  const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

// v3.33.0: the Windows zip's 「有新版本」 state (lib/editor/update-notice.js):
// when it last checked, what it found, what the person snoozed, skipped or
// switched off. The launcher's dialog reads the same object (dialog.rs), so
// its field names are part of that contract.
function readUpdate(dir) {
  const u = readSettings(dir).update;
  return u && typeof u === 'object' && !Array.isArray(u) ? u : {};
}
function writeUpdate(dir, patch) {
  const all = readSettings(dir);
  const next = Object.assign({}, all.update && typeof all.update === 'object' && !Array.isArray(all.update) ? all.update : {}, patch);
  writeSettings(dir, Object.assign(all, { update: next }));
  return next;
}

module.exports = { defaultConfigDir, readTheme, writeTheme, readUpdate, writeUpdate, THEMES };
