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
const BASE_ARGS = ['--disable-crash-reporter', '--disable-dev-shm-usage'];
const NO_SANDBOX_ARGS = ['--no-sandbox', '--disable-setuid-sandbox'];

function sandboxOff({ env = process.env, platform = process.platform, uid } = {}) {
  if (env.MD2DOC_NO_SANDBOX === '1') return true;
  const id = uid !== undefined ? uid : (typeof process.getuid === 'function' ? process.getuid() : -1);
  return platform === 'linux' && id === 0;
}

function launchArgs(noSandbox) {
  return (noSandbox ? NO_SANDBOX_ARGS : []).concat(BASE_ARGS);
}

// `opts.launchOptions`: more puppeteer.launch options (the editor's bake
// browser turns puppeteer's signal handlers off); `args` is always ours.
async function launchChromium(puppeteer, opts = {}) {
  const platform = opts.platform || process.platform;
  const off = sandboxOff(opts);
  const launch = (noSandbox) => puppeteer.launch(Object.assign({ headless: true }, opts.launchOptions || {},
    { args: launchArgs(noSandbox) }));
  try {
    return await launch(off);
  } catch (e) {
    if (off || platform !== 'linux') throw e;
    return await launch(true);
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

module.exports = { launchChromium, sandboxOff, launchArgs, noBrowserMessage, browserRemedy, firstLine };
