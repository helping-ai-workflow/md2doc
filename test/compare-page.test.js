'use strict';
// 比較版本 past the pure comparison: the marked page (lib/compare-page.js), the
// server's routes (lib/editor/compare-server.js) and `--page`, the way that page
// becomes a file. No browser: what the page does is in test/editor-click.test.js.
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { comparePage } = require('../lib/compare-page.js');
const { renderMarkdown } = require('../lib/md2doc.js');
const { createEditorServer } = require('../lib/editor/server.js');
const { nonceOwnScripts } = require('../lib/page-nonce.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-cmp-page-'));
const svg = (color) => '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="' + color + '"/></svg>';
const b64 = (s) => Buffer.from(s).toString('base64');
const article = (html) => html.slice(html.indexOf('<main'), html.indexOf('</main>'));
const page = (old, now, o) => comparePage(Object.assign({ old: Object.assign({ name: '舊版', text: old, picture: async () => null }, (o || {}).old), newText: now, docPath: path.join(root, 'x.md') }, (o || {}).opts));

(async () => {
  {
    const { html, changes } = await page('# T\n\n舊的一句話。\n\n| a | b |\n|---|---|\n| 1 | 2 |\n', '# T\n\n新的一句話。\n\n| a | b |\n|---|---|\n| 1 | 3 |\n| 4 | 5 |\n');
    assert.deepStrictEqual(changes.map((c) => c.text), ['舊 → 新', '2 → 3', '新增一列 4']);
    const body = article(html);
    for (const c of changes) assert.ok(body.includes('data-c="' + c.id + '"'), 'the mark of ' + c.text);
    assert.ok(/<del[^>]*>舊<\/del>/.test(body) && /<ins[^>]*>新<\/ins>/.test(body), body);
    console.log('  marks OK');
  }
  {
    // The same version: the page is the reader's own, with nothing on it.
    const md = fs.readFileSync(path.join(__dirname, '..', 'docs', 'readme', 'demo.md'), 'utf8').replace(/```mermaid[\s\S]*?```/g, '');
    const at = path.join(__dirname, '..', 'docs', 'readme', 'demo.md');
    const { html, changes } = await comparePage({ old: { name: 'v', text: md, picture: async () => null }, newText: md, docPath: at });
    assert.deepStrictEqual(changes, []);
    const said = /<p class="cmp-print">[^<]*<\/p>\n/;
    assert.ok(said.exec(html)[0].includes('沒有差異'));
    // Without the reader's copy button; diagram ids are counted over the process.
    const steady = (s) => s.replace(/<button class="sec-copy"[\s\S]*?<\/button>/g, '').replace(/(?:dot|graph|wave|mermaid|svg)[\w-]*\d+/gi, '#');
    assert.strictEqual(steady(article(html).replace(said, '')), steady(article((await renderMarkdown(md, at)).html)), 'laid out as the reader lays it out');
    console.log('  the same version OK');
  }
  {
    // A name and a text that try to be html.
    const evil = '<img src=x onerror=alert(1)></script><script>alert(2)</script>';
    const { html } = await page('# T\n\n<script>window.bad = 1</script>\n\nold\n', '# T\n\nnew\n', { old: { name: evil } });
    assert.ok(!html.includes(evil) && html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'the name is text');
    const nonce = /script-src 'nonce-([^']+)' 'strict-dynamic'; object-src 'none'; base-uri 'none'/.exec(html);
    assert.ok(nonce, 'the file carries its policy');
    const tags = [...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1]).filter((a) => !/application\/json/.test(a));
    assert.ok(tags.filter((a) => a.includes(nonce[1])).length >= 2, 'the page\'s own scripts run');
    const inBody = [...article(html).matchAll(/<script\b([^>]*)>/g)].map((m) => m[1]);
    assert.ok(inBody.every((a) => !a.includes('nonce')), 'the old version\'s do not: ' + inBody);
    console.log('  html in the old version OK');
  }
  {
    fs.writeFileSync(path.join(root, 'p.svg'), svg('green'));
    const md = '# T\n\n![圖](p.svg)\n\n<p align="center">\n<img src="p.svg">\n</p>\n';
    const was = await page(md, md, { old: { picture: async () => Buffer.from(svg('red')) } });
    assert.deepStrictEqual(was.changes.map((c) => [c.text, !!c.edit]), [['圖檔內容有更新', false], ['圖檔內容有更新', false]], 'new bytes under the same name, nothing in the text to take back');
    assert.strictEqual(article(was.html).split(b64(svg('red'))).length - 1, 2, 'the old drawing, twice');
    const gone = await page(md, md, { old: { picture: async () => false } });
    assert.strictEqual(gone.changes.length, 2);
    const drawn = [...article(gone.html).matchAll(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/g)].map((m) => Buffer.from(m[1], 'base64').toString());
    assert.deepStrictEqual(drawn.map((s) => (s.includes('找不到舊圖') ? 'gone' : s.includes('green') ? 'new' : '?')).sort(), ['gone', 'new', 'new'], 'never the new one as the old one');
    assert.ok(article(gone.html).includes('<span class="cmp-gone">找不到舊圖</span>'), 'said in the place of the Markdown one');
    assert.deepStrictEqual((await page(md, md)).changes, [], 'not known to have changed: not said to');
    console.log('  old pictures OK');
  }

  {
    // The words this page, or the edit page, opens its column with, written in a document: its
    // scripts stay its own. Both spellings, in the old text and in the new one, here and in the file.
    for (const open of ['<main class="content">', '<main class="content" id="md2doc-content">']) {
      const bad = '# T\n\nhi there <script src="//evil/x.js">x</script> friend\n\n<div>\n' + open + '\n</main></div>\n\nend\n';
      for (const [a, b] of [[bad, '# T\n\nend\n'], ['# T\n\nend\n', bad], [bad, bad + '\nmore\n']]) {
        for (const live of [true, false]) {
          const made = await page(a, b, { opts: { live } });
          const html = live ? nonceOwnScripts(made.html, 'N', 'reader') : made.html;
          const tags = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
          const evil = tags.filter((t) => t.includes('evil'));
          assert.ok(evil.length && evil.every((t) => !t.includes('nonce')), open + (live ? ' live: ' : ' file: ') + evil);
          assert.ok(tags.filter((t) => t.includes('nonce=')).length >= 2, 'the page\'s own still run');
        }
      }
      for (const [kind, o] of [['edit', { editMode: true }], ['reader', {}]]) {
        const html = nonceOwnScripts((await renderMarkdown(bad, path.join(root, 'x.md'), o)).html, 'N', kind);
        const evil = [...html.matchAll(/<script\b[^>]*evil[^>]*>/g)].map((m) => m[0]);
        assert.ok(evil.length && evil.every((t) => !t.includes('nonce')), open + ' ' + kind + ': ' + evil);
        assert.ok(html.includes('<script nonce="N"'), kind);
      }
    }
    console.log('  the words of a page\'s column in the document OK');
  }
  {
    // A link's definition names a file that is no picture: it is not read.
    const read = [];
    const was = fs.readFileSync;
    fs.writeFileSync(path.join(root, 'dump.vcd'), 'x');
    fs.writeFileSync(path.join(root, 'by.SVG'), svg('green'));
    const asked = [];
    fs.readFileSync = function (f) { if (String(f).startsWith(root)) read.push(path.basename(String(f))); return was.apply(fs, arguments); };
    try { await page('see [dump] ![p][s]\n\n[dump]: dump.vcd\n[s]: by.SVG\n', 'see [dump] now ![p][s]\n\n[dump]: dump.vcd\n[s]: by.SVG\n', { old: { picture: async (h) => { asked.push(h); return null; } } }); } finally { fs.readFileSync = was; }
    assert.ok(read.includes('by.SVG') && !read.includes('dump.vcd'), String(read));
    assert.deepStrictEqual(asked, ['by.SVG']);
    console.log('  only pictures are read OK');
  }

  // ── the server ──
  const dir = path.join(root, 'repo');
  fs.mkdirSync(dir);
  const env = Object.assign({}, process.env, { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' });
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const doc = path.join(dir, 'spec.md');
  git('init', '-q');
  for (const [k, v] of [['user.name', '審閱者甲'], ['user.email', 'a@example.com'], ['commit.gpgsign', 'false']]) git('config', k, v);
  const V1 = '# 規格\n\n第一版的內容寫在這裡。\n';
  const V2 = '# 規格\n\n第二版的內容寫在這裡。\n';
  for (const [t, m] of [[V1, '第一版'], [V2, '第二版']]) { fs.writeFileSync(doc, t); git('add', '-A'); git('commit', '-q', '-m', m); }
  const srv = await createEditorServer({ files: [doc], clientJs: '' });
  const call = (method, route, body, headers) => new Promise((done, no) => {
    const r = http.request({ host: '127.0.0.1', port: srv.port, method, path: route, headers: Object.assign({ cookie: srv.cookie, 'content-type': 'application/json' }, headers) }, (res) => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { s += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(s); } catch (e) { /* a page */ } done({ status: res.statusCode, headers: res.headers, text: s, json }); });
    });
    r.on('error', no);
    r.end(body === undefined ? undefined : JSON.stringify(body));
  });
  try {
    const a = await call('POST', '/api/compare', { fileId: 0, text: V2 });
    assert.strictEqual(a.status, 200, a.text);
    assert.deepStrictEqual(a.json.versions.map((v) => v.name), ['第二版', '第一版']);
    assert.strictEqual(a.json.version, a.json.versions[1].id, 'the newest that differs');
    assert.ok(/^Git，\d+ 月 \d+ 日，審閱者甲$/.test(a.json.versions[0].note), a.json.versions[0].note);
    const shown = await call('GET', a.json.page);
    assert.strictEqual(shown.status, 200);
    const csp = shown.headers['content-security-policy'];
    assert.ok(/script-src[^;]*'nonce-/.test(csp) && /frame-ancestors 'self'/.test(csp), csp);
    assert.ok([401, 403].includes((await call('GET', a.json.page, undefined, { cookie: '' })).status), 'the page needs the session');
    assert.ok([401, 403].includes((await call('POST', '/api/compare', { fileId: 0, text: V2 }, { cookie: '' })).status), 'so does the route');
    assert.strictEqual((await call('GET', '/compare/999')).status, 404);
    const c = a.json.changes[0];
    assert.strictEqual(c.asIs, true);
    assert.deepStrictEqual(c.edit.lines, ['第一版的內容寫在這裡。']);
    for (const bad of [{ fileId: 0 }, { fileId: 7, text: '' }, { text: '' }]) assert.strictEqual((await call('POST', '/api/compare', bad)).status, 400, JSON.stringify(bad));
    for (const v of ['git:--output=x', 'git:../../etc/passwd', 'file:99', 'nothing', '']) assert.strictEqual((await call('POST', '/api/compare', { fileId: 0, text: V2, version: v })).status, 404, v);
    console.log('  /api/compare OK');

    const f = await call('POST', '/api/compare/file', { fileId: 0, name: '別的.md', text: V2 });
    const b = await call('POST', '/api/compare', { fileId: 0, text: V2, version: f.json.id });
    assert.deepStrictEqual([b.json.changes, b.json.version, b.json.versions[2].name], [[], f.json.id, '別的.md']);
    console.log('  another .md OK');

    // A version in another encoding is passed over, and refused in words when asked for.
    {
      const two = path.join(dir, 'big5.md');
      for (const [t, m] of [['# 中文\n\n最早。\n', '最早'], [Buffer.from([0x23, 0x20, 0xa4, 0xa4, 0xa4, 0xe5, 0x0a]), '轉存過'], ['# 中文\n\n現在。\n', '現在']]) { fs.writeFileSync(two, t); git('add', '-A'); git('commit', '-q', '-m', m); }
      const s2 = await createEditorServer({ files: [two], clientJs: '' });
      const ask = (body) => fetch('http://127.0.0.1:' + s2.port + '/api/compare', { method: 'POST', headers: { cookie: s2.cookie, 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({ fileId: 0, text: '# 中文\n\n現在。\n' }, body)) }).then(async (r) => [r.status, await r.json()]);
      try {
        const [, first] = await ask({});
        assert.deepStrictEqual([first.versions.map((v) => v.name), first.version], [['現在', '轉存過', '最早'], first.versions[2].id]);
        const [status, said] = await ask({ version: first.versions[1].id });
        assert.deepStrictEqual([status, said.message], [415, '「轉存過」不是 UTF-8 文字檔，無法比較。']);
      } finally { await s2.close(); }
      console.log('  a version that is not UTF-8 OK');
    }

    const x = await call('POST', '/api/compare/export', { fileId: 0, n: a.json.n, format: 'html' });
    assert.strictEqual(x.status, 200, x.text);
    const out = path.join(dir, 'spec（版本比較）.html');
    const html = fs.readFileSync(out, 'utf8');
    assert.ok(html.includes('和舊版「第一版」比較，共 1 處修改') && html.includes('http-equiv="Content-Security-Policy"'));
    assert.ok(!/cmp-undo|cmp-close/.test(html.slice(html.indexOf('<body'), html.indexOf('<main'))), 'nothing that needs md2doc');
    assert.strictEqual((await call('POST', '/api/compare/export', { fileId: 0, n: 999, format: 'html' })).status, 404);
    assert.strictEqual((await call('POST', '/api/compare/export', { fileId: 0, n: a.json.n, format: 'exe' })).status, 400);
    assert.strictEqual(fs.readFileSync(doc, 'utf8'), V2, 'the document is never written');
    console.log('  /api/compare/export OK');
  } finally { await srv.close(); }
  fs.rmSync(root, { recursive: true, force: true });
  console.log('compare-page.test.js OK');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
