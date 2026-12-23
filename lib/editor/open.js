'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function isWSL() {
    if (process.platform !== 'linux') return false;
    if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return true;
    try {
        return fs.existsSync('/proc/sys/fs/binfmt_misc/WSLInterop');
    } catch (_) {
        return false;
    }
}

const URL_RE = /^https?:\/\//i;

function defaultWslpath(target) {
    return spawnSync('wslpath', ['-w', target], { encoding: 'utf8' });
}

// Pure decision helper: given a target (file path or URL) and injectable
// environment probes, returns the { cmd, args } to spawn. No side effects
// beyond the injected wslpathFn (which itself may spawn `wslpath`).
//
// WSL note: `wslpath -w '<a URL>'` does NOT fail — it mangles the string
// into a garbage Windows-flavoured path (e.g. 'http://127.0.0.1:1234/edit/0'
// -> 'http\127.0.0.11234\edit\0') and still exits 0. So a URL target must be
// detected up front; the wslpath conversion path is for real file paths only.
//
// A URL goes to the default browser through url.dll's FileProtocolHandler, not
// explorer.exe: explorer.exe reads a '=' in its argument as its own syntax and
// opens a File Explorer window (Documents) instead. Every edit URL has carried
// one (`?t=<token>`) since v3.22.1, so on WSL --edit opened a folder until
// v3.40.1. Not `cmd /c start` either: cmd splits a URL at '&'.
// windows/wsl-smoke.js opens a real tokened URL this way in CI's WSL.
function resolveViewerCommand(target, { platform = process.platform, wsl = isWSL(), wslpathFn = defaultWslpath } = {}) {
    if (platform === 'darwin') {
        return { cmd: 'open', args: [target] };
    }
    if (platform === 'win32') {
        return { cmd: 'cmd', args: ['/c', 'start', '""', target] };
    }
    if (wsl) {
        if (URL_RE.test(target)) {
            return { cmd: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', target] };
        }
        const r = wslpathFn(target);
        if (r.status === 0 && r.stdout) {
            return { cmd: 'explorer.exe', args: [r.stdout.trim()] };
        }
        return { cmd: 'xdg-open', args: [target] };
    }
    return { cmd: 'xdg-open', args: [target] };
}

// windowsHide: on Windows the portable app's launcher starts node with
// CREATE_NO_WINDOW, so node has no console; a `cmd /c start` spawned from it
// without windowsHide allocates a fresh console and flashes a window on every
// double-click (issue #93). Elsewhere the flag is ignored.
const VIEWER_SPAWN_OPTS = { stdio: 'ignore', windowsHide: true };

function openViewer(filePath) {
    const { cmd, args } = resolveViewerCommand(filePath);
    const r = spawnSync(cmd, args, VIEWER_SPAWN_OPTS);
    if (r.error) {
        process.stderr.write('warning: could not launch viewer for ' + filePath + ': ' + r.error.message + '\n');
    }
}

// v3.26.0: 匯出's 「開啟資料夾」. The folder of `filePath` with the file
// selected where the platform can (Explorer's /select, Finder's -R), else the
// folder itself.
function resolveRevealCommand(filePath, { platform = process.platform, wsl = isWSL(), wslpathFn = defaultWslpath } = {}) {
    if (platform === 'win32') return { cmd: 'explorer.exe', args: ['/select,', filePath] };
    if (platform === 'darwin') return { cmd: 'open', args: ['-R', filePath] };
    if (wsl) {
        const r = wslpathFn(filePath);
        if (r.status === 0 && r.stdout) return { cmd: 'explorer.exe', args: ['/select,', r.stdout.trim()] };
    }
    return { cmd: 'xdg-open', args: [path.dirname(filePath)] };
}

// Explorer answers 1 even when it opened the window, so the status is not read;
// only a command that could not be started at all is reported.
function revealInFolder(filePath) {
    const { cmd, args } = resolveRevealCommand(filePath);
    const r = spawnSync(cmd, args, VIEWER_SPAWN_OPTS);
    if (r.error) {
        process.stderr.write('warning: could not open the folder of ' + filePath + ': ' + r.error.message + '\n');
        return false;
    }
    return true;
}

module.exports = { openViewer, isWSL, resolveViewerCommand, VIEWER_SPAWN_OPTS, resolveRevealCommand, revealInFolder };
