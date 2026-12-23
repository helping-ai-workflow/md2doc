'use strict';
const assert = require('assert');
const { resolveViewerCommand } = require('../lib/editor/open.js');

// WSL + URL → url.dll's FileProtocolHandler with the raw URL (explorer.exe opens
// a folder when the URL has a '=', which every edit URL's ?t=<token> does),
// wslpath never consulted
// (live-verified: `wslpath -w '<url>'` exits 0 with a mangled path, it does
// not fail, so the URL case must be detected before any wslpath call).
{
    let wslpathCalled = false;
    const { cmd, args } = resolveViewerCommand('http://127.0.0.1:1234/edit/0?t=0123abcd', {
        platform: 'linux',
        wsl: true,
        wslpathFn: () => { wslpathCalled = true; return { status: 0, stdout: 'garbage' }; },
    });
    assert.strictEqual(cmd, 'rundll32.exe');
    assert.deepStrictEqual(args, ['url.dll,FileProtocolHandler', 'http://127.0.0.1:1234/edit/0?t=0123abcd']);
    assert.strictEqual(wslpathCalled, false, 'wslpath must not be consulted for URL targets');
}

// WSL + https URL → same treatment
{
    const { cmd, args } = resolveViewerCommand('https://example.com/x', {
        platform: 'linux',
        wsl: true,
        wslpathFn: () => { throw new Error('should not be called'); },
    });
    assert.strictEqual(cmd, 'rundll32.exe');
    assert.deepStrictEqual(args, ['url.dll,FileProtocolHandler', 'https://example.com/x']);
}

// WSL + file path → wslpath conversion path, success case
{
    const { cmd, args } = resolveViewerCommand('/tmp/md2doc/foo.html', {
        platform: 'linux',
        wsl: true,
        wslpathFn: (t) => {
            assert.strictEqual(t, '/tmp/md2doc/foo.html');
            return { status: 0, stdout: 'C:\\tmp\\md2doc\\foo.html\n' };
        },
    });
    assert.strictEqual(cmd, 'explorer.exe');
    assert.deepStrictEqual(args, ['C:\\tmp\\md2doc\\foo.html']);
}

// WSL + file path, wslpath failure → falls back to xdg-open
{
    const { cmd, args } = resolveViewerCommand('/tmp/md2doc/foo.html', {
        platform: 'linux',
        wsl: true,
        wslpathFn: () => ({ status: 1, stdout: '' }),
    });
    assert.strictEqual(cmd, 'xdg-open');
    assert.deepStrictEqual(args, ['/tmp/md2doc/foo.html']);
}

// Plain linux (non-WSL) → xdg-open regardless of target shape
{
    const { cmd, args } = resolveViewerCommand('http://127.0.0.1:1234/edit/0', {
        platform: 'linux',
        wsl: false,
        wslpathFn: () => { throw new Error('should not be called'); },
    });
    assert.strictEqual(cmd, 'xdg-open');
    assert.deepStrictEqual(args, ['http://127.0.0.1:1234/edit/0']);
}

// darwin / win32 → unaffected by URL-vs-file, no wsl branch consulted
{
    const mac = resolveViewerCommand('/tmp/foo.html', { platform: 'darwin', wsl: false });
    assert.strictEqual(mac.cmd, 'open');
    assert.deepStrictEqual(mac.args, ['/tmp/foo.html']);

    const win = resolveViewerCommand('http://127.0.0.1:1234/edit/0', { platform: 'win32', wsl: false });
    assert.strictEqual(win.cmd, 'cmd');
    assert.deepStrictEqual(win.args, ['/c', 'start', '""', 'http://127.0.0.1:1234/edit/0']);
}

// The viewer is spawned with a hidden window (issue #93): the Windows
// launcher starts node with CREATE_NO_WINDOW, and without windowsHide a
// `cmd /c start` spawned from a console-less node allocates a console and
// flashes a window on every double-click.
assert.deepStrictEqual(require('../lib/editor/open.js').VIEWER_SPAWN_OPTS, { stdio: 'ignore', windowsHide: true });

console.log('open-viewer.test.js OK');
