'use strict';
// v3.22.1 (batch 1): how md2doc starts headless Chromium (the PDF export, the
// Mermaid bake and the draw.io bake in lib/md2doc.js, draw.io's own bake in
// lib/drawio.js), and what it says when it cannot.
//
// The sandbox. Before this every launch passed --no-sandbox, so a page the
// bake renders (a document's own HTML, a draw.io file someone sent) ran in a
// renderer with nothing between it and the user's account. Now the sandbox
// stays on wherever it works (Windows, macOS, Linux as an ordinary user) and
// is turned off only when:
//   - the process runs as root on Linux (Chromium refuses to start sandboxed
//     as root: "Running as root without --no-sandbox is not supported");
//   - MD2DOC_NO_SANDBOX=1 asks for it;
//   - a sandboxed launch failed on Linux. Ubuntu 23.10+ (and the GitHub
//     runners) restrict unprivileged user namespaces through AppArmor, and
//     many containers have none, so Chromium's sandbox cannot start there
//     ("No usable sandbox!"); the launch is retried once without it. A launch
//     that fails for any other reason fails the same way the second time.
//
// The browser. puppeteer starts only the Chrome version it was released with.
// When that one is not there (npm 12 blocks the install script that downloads
// it; a new md2doc needs a newer one than the last), any Chrome this machine
// has does: one an older md2doc downloaded, then an installed Chrome, Edge or
// Chromium. A PUPPETEER_EXECUTABLE_PATH is the user's own choice and is not
// second-guessed.
//
// The environment. Windows can start a program with __COMPAT_LAYER set (seen:
// DetectorsAppHealth, on the md2doc.exe that Explorer opened a .md with), and
// what it starts inherits it. Edge that finds it starts itself anew without it
// and ends with code 0, which puppeteer reads as a browser that failed to
// start, leaving the new one running. So the browser never sees it.
const fs = require('fs');
const os = require('os');
const path = require('path');
const BASE_ARGS = ['--disable-crash-reporter', '--disable-dev-shm-usage'];
const NO_SANDBOX_ARGS = ['--no-sandbox', '--disable-setuid-sandbox'];

// Closing the browser on Windows, puppeteer runs taskkill through a shell and
// does not ask for no window. The portable app's node has no console (see
// VIEWER_SPAWN_OPTS in lib/editor/open.js), so each document that closed, and
// each one an update started again, flashed a cmd window. `processes` is
// node's child_process: puppeteer calls execSync on that same object.
const KILLS_BROWSER = /^taskkill \/pid \d+ \/T \/F$/;
function hideKillWindow(processes) {
  const { execSync } = processes;
  if (execSync.hidesKillWindow) return;
  processes.execSync = (command, options) =>
    execSync(command, KILLS_BROWSER.test(command) ? Object.assign({ windowsHide: true }, options) : options);
  processes.execSync.hidesKillWindow = true;
}

const NOT_THERE = /^Could not find Chrome/;

function browserEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => name.toUpperCase() !== '__COMPAT_LAYER'));
}

function sandboxOff({ env = process.env, platform = process.platform, uid } = {}) {
  if (env.MD2DOC_NO_SANDBOX === '1') return true;
  const id = uid !== undefined ? uid : (typeof process.getuid === 'function' ? process.getuid() : -1);
  return platform === 'linux' && id === 0;
}

function launchArgs(noSandbox) {
  return (noSandbox ? NO_SANDBOX_ARGS : []).concat(BASE_ARGS);
}

const DOWNLOADED = {
  linux: [['chrome-linux64', 'chrome']],
  win32: [['chrome-win64', 'chrome.exe'], ['chrome-win32', 'chrome.exe']],
  darwin: ['chrome-mac-arm64', 'chrome-mac-x64'].map((d) => [d, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing']),
};
const versionOf = (dir) => (dir.split('-').pop() || '').split('.').map(Number);
const newestFirst = (a, b) => {
  const [x, y] = [versionOf(a), versionOf(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0);
  return 0;
};
// The browsers this machine has, best first: paths of files that exist.
function installedBrowsers({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  const found = [];
  const add = (...parts) => {
    const file = path.join(...parts);
    try { if (fs.statSync(file).isFile() && found.indexOf(file) === -1) found.push(file); } catch (_) { /* not there */ }
  };
  const cache = path.join(env.PUPPETEER_CACHE_DIR || path.join(home, '.cache', 'puppeteer'), 'chrome');
  let dirs = [];
  try { dirs = fs.readdirSync(cache).sort(newestFirst); } catch (_) { /* none downloaded */ }
  dirs.forEach((dir) => (DOWNLOADED[platform] || []).forEach((parts) => add(cache, dir, ...parts)));
  if (platform === 'win32') {
    const bases = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
    [['Microsoft', 'Edge', 'Application', 'msedge.exe'], ['Google', 'Chrome', 'Application', 'chrome.exe']]
      .forEach((parts) => bases.forEach((base) => add(base, ...parts)));
  } else if (platform === 'darwin') {
    ['Google Chrome', 'Microsoft Edge', 'Chromium'].forEach((name) =>
      ['/Applications', path.join(home, 'Applications')].forEach((base) => add(base, name + '.app', 'Contents', 'MacOS', name)));
  } else {
    const dirsOnPath = String(env.PATH || '').split(':').filter(Boolean);
    ['google-chrome', 'google-chrome-stable', 'microsoft-edge', 'microsoft-edge-stable', 'chromium', 'chromium-browser']
      .forEach((name) => dirsOnPath.forEach((dir) => add(dir, name)));
  }
  return found;
}

// `opts.launchOptions`: more puppeteer.launch options (the editor's bake
// browser turns puppeteer's signal handlers off); `args` is always ours.
async function launchChromium(puppeteer, opts = {}) {
  const platform = opts.platform || process.platform;
  const off = sandboxOff(opts);
  if (process.platform === 'win32') hideKillWindow(require('child_process'));
  const env = opts.env || process.env;
  const own = platform === 'win32' ? { env: browserEnv(env) } : {};
  const start = async (browser) => {
    const launch = (noSandbox) => puppeteer.launch(Object.assign({ headless: true }, own, opts.launchOptions || {}, browser,
      { args: launchArgs(noSandbox) }));
    try {
      return await launch(off);
    } catch (e) {
      if (off || platform !== 'linux' || NOT_THERE.test(firstLine(e))) throw e;
      return await launch(true);
    }
  };
  try {
    return await start({});
  } catch (e) {
    if (env.PUPPETEER_EXECUTABLE_PATH || !NOT_THERE.test(firstLine(e))) throw e;
    for (const executablePath of (opts.installed || installedBrowsers)(opts)) {
      try { return await start({ executablePath }); } catch (_) { /* the next one */ }
    }
    throw e; // what puppeteer said: it names the version to install
  }
}

// The one line the CLI prints when no browser could be started for a PDF,
// instead of puppeteer's stack. Same voice as the CLI's other [ERROR] lines.
// puppeteer only starts the Chrome version it was released with, and its error
// names it: the install command asks for that one (npx fetches the newest
// puppeteer, which would install another).
function browserRemedy(err, platform = process.platform) {
  const version = (/Could not find Chrome \(ver\. ([\d.]+)\)/.exec(firstLine(err)) || [])[1];
  const install = 'npx puppeteer browsers install chrome' + (version ? '@' + version : '');
  return platform === 'win32'
    ? 'set PUPPETEER_EXECUTABLE_PATH to Microsoft Edge (C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe) or to Google Chrome, or run: ' + install
    : 'run: ' + install + ' — or set PUPPETEER_EXECUTABLE_PATH to a Chrome or Chromium you have';
}
function firstLine(err) {
  return String((err && err.message) || err || '').split('\n')[0].replace(/\s*This can occur if either\s*$/, '').trim();
}
function noBrowserMessage(err, platform = process.platform) {
  const first = firstLine(err);
  return '[ERROR] PDF export needs a browser and none could be started — ' + browserRemedy(err, platform) +
    (first ? ' (' + first + ')' : '');
}

module.exports = { launchChromium, hideKillWindow, installedBrowsers, sandboxOff, launchArgs, noBrowserMessage, browserRemedy, firstLine };
