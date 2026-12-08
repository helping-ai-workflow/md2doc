#!/usr/bin/env node
'use strict';

// md2doc-side contracts the Windows portable app (issue #93) relies on.
//
// 'executablePath env is honoured': the portable zip ships no Chromium
// (built with PUPPETEER_SKIP_DOWNLOAD=1); the launcher points puppeteer at
// the machine's Edge through PUPPETEER_EXECUTABLE_PATH. This pins that the
// draw.io bake really launches what the variable names: with a path that
// does not exist, the render still exits 0, the draw.io box is the visible
// `drawio-failed` placeholder, and the warning names the bogus path.

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const BIN = path.join(REPO, 'bin', 'md2doc.js');

{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-winsupport-'));
    try {
        fs.copyFileSync(path.join(__dirname, 'fixtures', 'single.drawio'), path.join(dir, 'single.drawio'));
        const md = path.join(dir, 'doc.md');
        fs.writeFileSync(md, '# Doc\n\n![d](single.drawio)\n');
        const out = path.join(dir, 'doc.html');
        const bogus = path.join(dir, 'no-such-browser');
        const r = spawnSync(process.execPath, [BIN, md, '--out', out], {
            cwd: dir,
            encoding: 'utf8',
            env: { ...process.env, PUPPETEER_EXECUTABLE_PATH: bogus },
            timeout: 120000,
        });
        assert.strictEqual(r.status, 0, 'render exits 0 with a bogus browser path\n' + r.stderr);
        const html = fs.readFileSync(out, 'utf8');
        assert.ok(html.includes('drawio-failed'), 'the draw.io box is the drawio-failed placeholder');
        const warn = r.stderr.split('\n').find((l) => l.includes('[WARN] drawio render failed:'));
        assert.ok(warn, 'stderr has the drawio warning line\n' + r.stderr);
        assert.ok(warn.includes('no-such-browser'), 'the warning names the PUPPETEER_EXECUTABLE_PATH value: ' + warn);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

// The same contract on the --edit path: renderMarkdown in editMode must
// resolve (the edit page opens) with the drawio-failed placeholder in it,
// not reject because the browser could not be launched.
(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-winsupport-edit-'));
    const saved = process.env.PUPPETEER_EXECUTABLE_PATH;
    try {
        fs.copyFileSync(path.join(__dirname, 'fixtures', 'single.drawio'), path.join(dir, 'single.drawio'));
        process.env.PUPPETEER_EXECUTABLE_PATH = path.join(dir, 'no-such-browser');
        const { renderMarkdown } = require('../lib/md2doc.js');
        let result;
        try {
            result = await renderMarkdown('# Doc\n\n![d](single.drawio)\n', path.join(dir, 'doc.md'), { editMode: true });
        } catch (e) {
            assert.fail('editMode renderMarkdown must resolve with no usable browser, rejected: ' + e.message);
        }
        assert.ok(result.bodyHtml.includes('drawio-failed'), 'editMode bodyHtml carries the drawio-failed placeholder');
    } finally {
        if (saved === undefined) delete process.env.PUPPETEER_EXECUTABLE_PATH;
        else process.env.PUPPETEER_EXECUTABLE_PATH = saved;
        fs.rmSync(dir, { recursive: true, force: true });
    }
    console.log('windows-support.test.js OK');
})().catch((e) => { console.error(e); process.exit(1); });

