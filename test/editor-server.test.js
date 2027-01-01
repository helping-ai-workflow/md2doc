'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');
const {
  createEditorServer, assertBlockRangesFit, writeDocument, writeConflictCopy, conflictCopyName,
  nonceOwnScripts, sessionCookieFor,
} = require('../lib/editor/server.js');
const { isWslUncPath, inputNotFoundMessage } = require('../lib/wsl-path.js');

// v3.22.1: sends the server's session cookie (every route needs it) unless
// `opts.cookie` says otherwise (null: none at all).
function req(port, method, p, body, opts = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const headers = Object.assign(data ? { 'content-type': 'application/json' } : {}, opts.headers || {});
    const cookie = opts.cookie === undefined ? sessionCookieFor(port) : opts.cookie;
    if (cookie) headers.cookie = cookie;
    const r = http.request(
      { host: '127.0.0.1', port, method, path: p, headers },
      (res) => {
        let buf = '';
        res.setEncoding('utf8'); // a character cut in two by a chunk's end stays whole
        res.on('data', (c) => (buf += c));
        res.on('end', () => resolve({ status: res.statusCode, body: buf, headers: res.headers }));
      });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

// v3.4.0 batch2 Task 6 fix round 1 (review F3): every tab gets its own
// staleness baseline, minted by GET /edit/:id and handed to the page inside
// window.__ED__. A ping that does not carry it has no baseline to interpret
// and is answered with the old bare 204, so every staleness assertion below
// has to speak as a real tab does.
function clientIdOf(pageBody) {
  const m = /window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(pageBody);
  assert.ok(m, 'the edit page must embed window.__ED__');
  const ed = JSON.parse(m[1].replace(/\\u003c/g, '<'));
  assert.ok(typeof ed.drawioClientId === 'string' && ed.drawioClientId.length > 0,
    'GET /edit/:id must mint this tab its own drawio staleness client id, got ' +
    JSON.stringify(ed.drawioClientId));
  return ed.drawioClientId;
}

// Opens a real long-lived HTTP connection to GET /api/alive, mirroring what
// a browser's EventSource does on the wire (a GET, headers arrive, the body
// never ends). Resolves once the response headers land; `.close()` aborts
// the underlying socket, which is what a closed/navigated-away tab does —
// the server sees this as the response's own 'close' event, exactly the
// event a real dropped EventSource produces.
function openAlive(port, fileId, clientId) {
  return new Promise((resolve, reject) => {
    const r = http.request(
      { host: '127.0.0.1', port, method: 'GET',
        path: '/api/alive?fileId=' + fileId + '&clientId=' + encodeURIComponent(clientId),
        headers: { cookie: sessionCookieFor(port) } },
      (res) => {
        res.on('data', () => {}); // drain keepalive comments; never 'end's on its own
        resolve({ status: res.statusCode, headers: res.headers, close: () => req.destroy() });
      });
    r.on('error', reject);
    const req = r;
    r.end();
  });
}

// Waits for server.js's 'md2doc-auto-close' event (the same signal cli.js
// listens on to print its exit line) or times out with a rejection that
// names what was waited for — never a silent hang.
function waitForAutoClose(server, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout waiting for: ' + label)), timeoutMs);
    server.once('md2doc-auto-close', (reason) => { clearTimeout(t); resolve(reason); });
  });
}

// Asserts NO 'md2doc-auto-close' fires within `ms` — the negative-space
// assertion the "must stay alive" scenarios need. Resolves with nothing;
// throws (via the caller's own assert) only if a caller checks a captured
// flag, so every call site here pairs it with an explicit reason to fail on.
function assertNoAutoCloseFor(server, ms) {
  return new Promise((resolve, reject) => {
    const onClose = (reason) => reject(new Error('md2doc-auto-close fired unexpectedly, reason=' + reason));
    server.once('md2doc-auto-close', onClose);
    setTimeout(() => { server.removeListener('md2doc-auto-close', onClose); resolve(); }, ms);
  });
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-srv-'));
  const mdPath = path.join(dir, 'doc.md');
  const original = '# H\n\n| A |\n|---|\n| 1 |\n';
  fs.writeFileSync(mdPath, original, 'utf8');

  const srv = await createEditorServer({ files: [mdPath], clientJs: '/*client*/' });
  try {
    // page
    const page = await req(srv.port, 'GET', '/edit/0');
    assert.strictEqual(page.status, 200);
    assert.ok(page.body.includes('window.__ED__'));
    assert.ok(page.body.includes('"lines"'));
    assert.ok(page.body.includes('ed-block'));
    assert.ok(page.body.includes('md2docInlineMd'), 'Task 3: inline-md runtime inlined');
    assert.ok(page.body.includes('md2docTableMd'), 'Task 5: table-md runtime inlined');
    assert.ok(page.body.indexOf('md2docInlineMd') < page.body.indexOf('md2docTableMd'),
      'inline-md must be injected before table-md (table-md require()s it in node / reads it off window in the browser)');
    assert.ok(page.body.includes('md2docListMd'), 'Task 4: list-md runtime inlined');
    assert.ok(page.body.indexOf('md2docInlineMd') < page.body.indexOf('md2docListMd'),
      'inline-md must be injected before list-md (list-md reads window.md2docInlineMd in the browser)');
    assert.ok(page.body.includes('md2docHistory'), 'Phase 3 Task 1/2: burst-history runtime inlined');
    assert.ok(page.body.indexOf('md2docTableMd') < page.body.indexOf('md2docHistory'),
      'table-md must be injected before history.js (per the Phase 3 injection order: lineops, inline-md, table-md, list-md, history, client)');
    assert.ok(page.body.indexOf('md2docListMd') < page.body.indexOf('md2docHistory'),
      'list-md must be injected before history.js (same injection-order rule)');
    assert.ok(page.body.indexOf('md2docHistory') < page.body.indexOf('/*client*/'),
      'history.js must be injected before the client runtime (client depends on window.md2docHistory)');
    assert.ok(page.body.indexOf('md2docTableMd') < page.body.indexOf('/*client*/'),
      'table-md must be injected before the client runtime (client depends on window.md2docTableMd)');
    assert.ok(page.body.indexOf('md2docListMd') < page.body.indexOf('/*client*/'),
      'list-md must be injected before the client runtime (client depends on window.md2docListMd)');
    assert.ok(page.body.includes('/*client*/'), 'client runtime inlined');
    // v3.15.0 T1 (R43 M7): the "/" menu's catalogue, ahead of the client.
    assert.ok(page.body.includes('root.md2docBlockCatalog = factory()'), 'block-catalog runtime inlined');
    assert.ok(page.body.indexOf('root.md2docBlockCatalog = factory()') < page.body.indexOf('/*client*/'),
      'block-catalog must be injected before the client runtime (client reads window.md2docBlockCatalog)');
    // lib/editor/page/: client.js's own features, each ahead of the client.
    for (const part of require('../lib/editor/page/index.js').PAGE_PARTS) {
      const at = page.body.indexOf(part.src);
      assert.ok(at !== -1 && at < page.body.indexOf('/*client*/'), 'page/' + part.name + ' must be injected before the client runtime');
    }
    assert.strictEqual(page.headers['cache-control'], 'no-store',
      'edit page must never be cached — it embeds a code+mtime snapshot');

    // injection must land at the DOCUMENT's closing </body>, not the first
    // literal "</body>" in the page — a mermaid-bearing doc inlines the
    // mermaid bundle whose DOMPurify source contains "</body>" inside a JS
    // string; replacing the first occurrence splices __ED__ into the middle
    // of that bundle and kills every script on the page.
    {
      const mermaidMd = path.join(dir, 'mermaid-doc.md');
      fs.writeFileSync(mermaidMd,
        '# M\n\n```mermaid\ngraph TD; a-->b;\n```\n\ntail paragraph\n', 'utf8');
      const srv2 = await createEditorServer({ files: [mermaidMd], clientJs: '/*client*/' });
      try {
        const p2 = await req(srv2.port, 'GET', '/edit/0');
        assert.strictEqual(p2.status, 200);
        const edAt = p2.body.indexOf('window.__ED__');
        assert.ok(edAt !== -1, 'payload injected');
        const lastEngine = p2.body.lastIndexOf('data-md2doc-diagram-engine=');
        assert.ok(edAt > lastEngine,
          '__ED__ must be injected after the last inlined diagram bundle, ' +
          'not spliced into it (first-"</body>"-occurrence bug)');
        // and the real closing tag still follows the injection
        assert.ok(p2.body.lastIndexOf('</body>') > edAt, 'real </body> after inject');
      } finally {
        srv2.close();
      }
    }

    // whitelist
    assert.strictEqual((await req(srv.port, 'GET', '/edit/1')).status, 404);
    assert.strictEqual((await req(srv.port, 'GET', '/edit/../etc')).status, 404);

    // render
    const rr = await req(srv.port, 'POST', '/api/render',
      { fileId: 0, content: 'just text\n' });
    assert.strictEqual(rr.status, 200);
    const rj = JSON.parse(rr.body);
    // v3.2.0: bodyHtml is gone from the wire — reconstitute it the same way
    // the client does (parts.join('\n')) to keep this assertion's coverage.
    assert.ok(rj.parts.join('\n').includes('data-block-id="0"'));
    assert.strictEqual(rj.blocks.length, 1);

    // v3.2.0: /api/render 回 { parts, blocks }，不再回 bodyHtml
    {
      const res = await req(srv.port, 'POST', '/api/render', { fileId: 0, content: '# H\n\n- a\n- b\n' });
      assert.strictEqual(res.status, 200, '/api/render 應為 200');
      const body = JSON.parse(res.body);
      assert.strictEqual(Array.isArray(body.parts), true, '/api/render 必須回 parts');
      assert.strictEqual(body.parts.length, body.blocks.length,
        '/api/render 的 parts 與 blocks 必須 1:1');
      assert.strictEqual('bodyHtml' in body, false,
        '/api/render 不再回 bodyHtml——client 端以 parts.join(\'\\n\') 還原');
    }

    // v3.30.0: `render` numbers each answer; naming one the server still
    // keeps as `base` gets { render, base, delta }, which decodes against that
    // answer to exactly the full render of the new text; an unknown base gets
    // the full render.
    {
      const rdl = require('../lib/editor/render-delta.js');
      const text0 = '# H\n\nAlpha.\n\n- a\n- b\n\nOmega.\n';
      const text1 = '# H\n\nAlpha, changed.\n\nNew.\n\n- a\n- b\n\nOmega.\n';
      const a = JSON.parse((await req(srv.port, 'POST', '/api/render', { fileId: 0, content: text0 })).body);
      assert.ok(Number.isInteger(a.render) && Array.isArray(a.parts), 'a full answer carries its number: ' + Object.keys(a));
      const stats0 = srv.renderDeltaStats();
      const d = JSON.parse((await req(srv.port, 'POST', '/api/render', { fileId: 0, content: text1, base: a.render })).body);
      assert.deepStrictEqual(Object.keys(d).sort(), ['base', 'delta', 'render'], 'a delta answer: ' + Object.keys(d));
      assert.strictEqual(d.base, a.render);
      assert.ok(d.render > a.render);
      const full = JSON.parse((await req(srv.port, 'POST', '/api/render', { fileId: 0, content: text1 })).body);
      const got = rdl.decode({ parts: a.parts, blocks: a.blocks, toc: a.toc }, d.delta);
      assert.deepStrictEqual(got, { parts: full.parts, blocks: full.blocks, toc: full.toc }, 'decodes to the full render');
      assert.ok(JSON.stringify(d).length < JSON.stringify(full).length, 'smaller');
      const unknown = JSON.parse((await req(srv.port, 'POST', '/api/render', { fileId: 0, content: text1, base: 987654 })).body);
      assert.ok(Array.isArray(unknown.parts) && !('delta' in unknown), 'an unknown base: the full render');
      const stats1 = srv.renderDeltaStats();
      assert.strictEqual(stats1.delta - stats0.delta, 1, 'one delta: ' + JSON.stringify([stats0, stats1]));
      assert.strictEqual(stats1.full - stats0.full, 2, 'two full answers');
      // Only the last few renders are kept: an old base is answered in full.
      for (let k = 0; k < 9; k++) await req(srv.port, 'POST', '/api/render', { fileId: 0, content: text0 + k });
      const old = JSON.parse((await req(srv.port, 'POST', '/api/render', { fileId: 0, content: text1, base: a.render })).body);
      assert.ok(Array.isArray(old.parts) && !('delta' in old), 'an evicted base: the full render');
      console.log('server: /api/render answers a delta against a base it keeps, the full render otherwise — OK');
    }

    // save happy path — byte identity
    const mtime0 = fs.statSync(mdPath).mtimeMs;
    const edited = original.replace('# H', '# H2');
    const sr = await req(srv.port, 'POST', '/api/save',
      { fileId: 0, content: edited, baseMtimeMs: mtime0 });
    assert.strictEqual(sr.status, 200);
    assert.strictEqual(fs.readFileSync(mdPath, 'utf8'), edited);
    const mtime1 = JSON.parse(sr.body).mtimeMs;

    // save conflict — external touch
    fs.writeFileSync(mdPath, edited + '\n<!-- vim was here -->\n');
    const cr = await req(srv.port, 'POST', '/api/save',
      { fileId: 0, content: '# clobber\n', baseMtimeMs: mtime1 });
    assert.strictEqual(cr.status, 409);
    assert.ok(fs.readFileSync(mdPath, 'utf8').includes('vim was here'),
      'conflicting save must not touch the file');

    // v3.22.0: an outside edit that leaves the mtime where it was (`touch -r`,
    // `cp -p`; windows/wsl-smoke.js does it inside WSL) is still a conflict:
    // the bytes on disk are not the bytes the tab's baseline was minted from.
    // Whole seconds, so utimes puts back exactly the mtimeMs the page was handed.
    {
      const t = Math.floor(Date.now() / 1000) - 60;
      fs.utimesSync(mdPath, t, t);
      const page = await req(srv.port, 'GET', '/edit/0');
      assert.strictEqual(page.status, 200);
      const ed = JSON.parse(/window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(page.body)[1].replace(/\\u003c/g, '<'));
      assert.strictEqual(ed.mtimeMs, t * 1000, 'the page must be handed the mtime utimes set');
      const before = fs.readFileSync(mdPath, 'utf8');
      fs.writeFileSync(mdPath, before + 'edited outside, mtime put back\n');
      fs.utimesSync(mdPath, t, t);
      assert.strictEqual(fs.statSync(mdPath).mtimeMs, t * 1000);
      const same = await req(srv.port, 'POST', '/api/save',
        { fileId: 0, content: '# clobber\n', baseMtimeMs: ed.mtimeMs });
      assert.strictEqual(same.status, 409, 'same mtime, different bytes: ' + same.status + ' ' + same.body);
      assert.strictEqual(JSON.parse(same.body).error, 'mtime-conflict');
      assert.ok(fs.readFileSync(mdPath, 'utf8').endsWith('mtime put back\n'),
        'the refused save must not touch the file');
      // A fresh page of the same bytes saves, and so does the save after it,
      // against the baseline the first reply handed back.
      const page2 = await req(srv.port, 'GET', '/edit/0');
      const ed2 = JSON.parse(/window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(page2.body)[1].replace(/\\u003c/g, '<'));
      const s1 = await req(srv.port, 'POST', '/api/save',
        { fileId: 0, content: edited + 'one\n', baseMtimeMs: ed2.mtimeMs });
      assert.strictEqual(s1.status, 200, s1.body);
      const s2 = await req(srv.port, 'POST', '/api/save',
        { fileId: 0, content: edited, baseMtimeMs: JSON.parse(s1.body).mtimeMs });
      assert.strictEqual(s2.status, 200, s2.body);
      assert.strictEqual(fs.readFileSync(mdPath, 'utf8'), edited);
    }

    // no tmp litter
    assert.ok(!fs.readdirSync(dir).some((f) => f.includes('md2doc-tmp')));

    // ping (needs a body so the `req` helper sends content-type — see
    // Finding 3: /api/ping now requires application/json like the other
    // state-changing POST routes)
    assert.strictEqual((await req(srv.port, 'POST', '/api/ping', {})).status, 204);

    // v3.10.0: ping reports the file's mtime in a header; the 204 stays bodiless.
    {
      const r = await req(srv.port, 'POST', '/api/ping', { fileId: 0 });
      assert.strictEqual(r.status, 204);
      assert.strictEqual(r.body, '');
      const ms = Number(r.headers['x-md2doc-mtime']);
      assert.strictEqual(ms, fs.statSync(mdPath).mtimeMs, 'mtime header');
      const bad = await req(srv.port, 'POST', '/api/ping', { fileId: 99 });
      assert.strictEqual(bad.headers['x-md2doc-mtime'], undefined, 'no header for an unknown file');
    }

    // Finding 3(a): missing/wrong content-type on a state-changing POST → 415
    for (const p of ['/api/render', '/api/save', '/api/ping', '/api/preview']) {
      const bare = await new Promise((resolve, reject) => {
        const r = http.request(
          { host: '127.0.0.1', port: srv.port, method: 'POST', path: p, headers: { cookie: srv.cookie } },
          (res) => {
            let buf = '';
            res.on('data', (c) => (buf += c));
            res.on('end', () => resolve({ status: res.statusCode, body: buf, headers: res.headers }));
          });
        r.on('error', reject);
        r.end();
      });
      assert.strictEqual(bare.status, 415, p + ' without content-type must 415');
    }
    const wrongCt = await new Promise((resolve, reject) => {
      const r = http.request(
        { host: '127.0.0.1', port: srv.port, method: 'POST', path: '/api/render',
          headers: { 'content-type': 'text/plain', cookie: srv.cookie } },
        (res) => {
          let buf = '';
          res.on('data', (c) => (buf += c));
          res.on('end', () => resolve({ status: res.statusCode, body: buf, headers: res.headers }));
        });
      r.on('error', reject);
      r.write(JSON.stringify({ fileId: 0, content: 'x' }));
      r.end();
    });
    assert.strictEqual(wrongCt.status, 415, 'wrong content-type must also 415');

    // Multi-chunk UTF-8 integrity: a large CJK payload arrives split across
    // many TCP chunks; per-chunk `buf += chunk` decoding corrupts any
    // multi-byte character that straddles a chunk boundary into U+FFFD.
    // Regression for the real-world zero-edit save that mangled 9 CJK chars
    // in a 6.5MB design-doc. Payload must be big enough to span chunks.
    {
      const cjkLine = '全 IP 唯一的 CRC-32 datapath，訊號取樣於單一 `clk_tx` 時脈域。終點落在 IP 邊界（統計事件、safety 匯流排）。';
      const bigCjk = ('# 大檔\n\n' + (cjkLine + '\n').repeat(20000));
      const mtimeBig = fs.statSync(mdPath).mtimeMs;
      const okBig = await req(srv.port, 'POST', '/api/save',
        { fileId: 0, content: bigCjk, baseMtimeMs: mtimeBig });
      assert.strictEqual(okBig.status, 200, 'large CJK save must succeed');
      const written = fs.readFileSync(mdPath, 'utf8');
      assert.ok(!written.includes('�'),
        'multi-chunk CJK payload must not contain U+FFFD replacement chars');
      assert.strictEqual(written, bigCjk,
        'large CJK payload must be written byte-identical');
      // restore the small doc for the following cases
      fs.writeFileSync(mdPath, fs.readFileSync(mdPath, 'utf8').slice(0, 0) + edited + '\n<!-- vim was here -->\n', 'utf8');
    }

    // Finding 3(b): /api/save without baseMtimeMs → 400, file left untouched
    const beforeMissing = fs.readFileSync(mdPath, 'utf8');
    const missingBase = await req(srv.port, 'POST', '/api/save',
      { fileId: 0, content: '# should not land\n' });
    assert.strictEqual(missingBase.status, 400, 'save without baseMtimeMs must 400');
    assert.strictEqual(fs.readFileSync(mdPath, 'utf8'), beforeMissing,
      'save without baseMtimeMs must not touch the file');
  } finally {
    srv.close();
  }

  // EOL preservation: CRLF file
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-eol-'));
    const mdPath = path.join(dir, 'crlf.md');
    fs.writeFileSync(mdPath, '# H\r\n\r\npara\r\n', 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '' });
    try {
      const html = await (await fetch(srv.pageUrlFor(mdPath), { headers: { cookie: srv.cookie } })).text();
      const m = /window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(html);
      assert.ok(m, '__ED__ payload must be present');
      const ed = JSON.parse(m[1].replace(/\\u003c/g, '<'));
      assert.strictEqual(ed.eol, '\r\n', 'a CRLF file must report eol === CRLF');
      assert.ok(ed.lines.every((l) => l.indexOf('\r') === -1),
        'lines must never carry a trailing \\r, got: ' + JSON.stringify(ed.lines));
      assert.deepStrictEqual(ed.lines, ['# H', '', 'para', '']);
    } finally { srv.close(); }
    console.log('server: CRLF file splits without \\r and reports eol — OK');
  }
  // EOL preservation: LF file
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-eol-lf-'));
    const mdPath = path.join(dir, 'lf.md');
    fs.writeFileSync(mdPath, '# H\n\npara\n', 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '' });
    try {
      const html = await (await fetch(srv.pageUrlFor(mdPath), { headers: { cookie: srv.cookie } })).text();
      const ed = JSON.parse(/window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(html)[1].replace(/\\u003c/g, '<'));
      assert.strictEqual(ed.eol, '\n');
    } finally { srv.close(); }
    console.log('server: LF file reports eol === LF — OK');
  }
  // EOL preservation: MIXED file — the PRIMARY eol wins (final review I3).
  // The detector used to be `indexOf('\r\n') !== -1 ? '\r\n' : '\n'`, i.e.
  // "any CRLF anywhere wins": one stray CRLF line in a 10,000-line LF file
  // rewrote all 10,000 lines to CRLF on the first save, contradicting spec
  // §3.11 item 4 ("lines outside the commit range keep their bytes"). A
  // majority vote confines the damage to the minority lines instead.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-eol-mixed-'));
    const mdPath = path.join(dir, 'mixed.md');
    // 5 LF terminators vs 1 CRLF terminator -> LF must win.
    fs.writeFileSync(mdPath, '# H\n\npara one\r\npara two\npara three\n', 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '' });
    try {
      const ed = JSON.parse(
        /window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(
          await (await fetch(srv.pageUrlFor(mdPath), { headers: { cookie: srv.cookie } })).text())[1].replace(/\\u003c/g, '<'));
      assert.strictEqual(ed.eol, '\n',
        'a mixed file whose MAJORITY terminator is LF must report eol === LF, got: ' +
        JSON.stringify(ed.eol));
      assert.ok(ed.lines.every((l) => l.indexOf('\r') === -1),
        'lines must never carry a trailing \\r even in a mixed file, got: ' + JSON.stringify(ed.lines));
    } finally { srv.close(); }
    console.log('server: mixed-EOL file reports the MAJORITY eol — OK');
  }
  // ...and the mirror case: a CRLF-majority file with one stray LF line.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-eol-mixed-crlf-'));
    const mdPath = path.join(dir, 'mixed-crlf.md');
    fs.writeFileSync(mdPath, '# H\r\n\r\npara one\npara two\r\npara three\r\n', 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '' });
    try {
      const ed = JSON.parse(
        /window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(
          await (await fetch(srv.pageUrlFor(mdPath), { headers: { cookie: srv.cookie } })).text())[1].replace(/\\u003c/g, '<'));
      assert.strictEqual(ed.eol, '\r\n',
        'a mixed file whose MAJORITY terminator is CRLF must report eol === CRLF, got: ' +
        JSON.stringify(ed.eol));
    } finally { srv.close(); }
    console.log('server: mixed-EOL file with a CRLF majority reports CRLF — OK');
  }

  // T7: BARE CR (classic-Mac terminator). marked's preprocess normalises a
  // lone \r to \n, so blockmap.js hands back one block per logical line —
  // while /\r\n|\n/ does not split it and `lines` stays a single element.
  // The two halves of the payload then disagree about what line 2 is, and
  // the first commit against line 1 splices past the end of `lines`,
  // deleting the rest of the file. Measured on '# H\rpara\r': blocks say
  // heading@1 + paragraph@2, lines said ['# H\rpara\r'].
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-eol-cr-'));
    const mdPath = path.join(dir, 'cr.md');
    fs.writeFileSync(mdPath, '# H\rpara\r', 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '' });
    try {
      const html = await (await fetch(srv.pageUrlFor(mdPath), { headers: { cookie: srv.cookie } })).text();
      const m = /window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(html);
      assert.ok(m, '__ED__ payload must be present for a bare-CR file');
      const ed = JSON.parse(m[1].replace(/\\u003c/g, '<'));
      assert.deepStrictEqual(ed.lines, ['# H', 'para', ''],
        'a bare \\r must split a line, exactly as marked treats it, got: ' +
        JSON.stringify(ed.lines));
      assert.ok(ed.lines.every((l) => l.indexOf('\r') === -1),
        'lines must never carry a \\r, got: ' + JSON.stringify(ed.lines));
      const maxEnd = ed.blocks.reduce((n, b) => (b.endLine > n ? b.endLine : n), 0);
      assert.ok(maxEnd <= ed.lines.length,
        'no block may address a line beyond `lines` — got endLine ' + maxEnd +
        ' for ' + ed.lines.length + ' lines: ' + JSON.stringify(ed.blocks));
      // And the whole point: the paragraph's own line is addressable.
      const para = ed.blocks.find((b) => b.type === 'paragraph');
      assert.strictEqual(ed.lines[para.startLine - 1], 'para',
        'the paragraph block must address the line that actually holds it');
      // A file whose MAJORITY terminator is a bare CR keeps CR on save —
      // same §3.11(4) reasoning the CRLF/LF majority vote above exists for:
      // now that \r splits, an LF default would rewrite every line of a
      // classic-Mac file on the first save.
      assert.strictEqual(ed.eol, '\r',
        'a CR-majority file must report eol === CR, got: ' + JSON.stringify(ed.eol));
    } finally { srv.close(); }
    console.log('server: bare-CR file splits like marked does and keeps its blocks in range — OK');
  }

  // The invariant itself, addressed directly: the two halves of the payload
  // are built by different machinery (marked's tokeniser vs a regex split),
  // so a future divergence must be loud rather than silent.
  {
    assert.strictEqual(
      assertBlockRangesFit([{ startLine: 1, endLine: 2 }], ['a', 'b']), undefined,
      'an in-range block map must pass silently');
    assert.throws(
      () => assertBlockRangesFit([{ startLine: 1, endLine: 3 }], ['a', 'b']),
      /out of range/,
      'a block addressing a line past the end of `lines` must throw, not ship');
    console.log('server: block-map/lines range invariant is enforced — OK');
  }

  // T7 fix round 1 (LOW-3): a CR/CRLF TIE goes to LF. The majority-vote
  // comment promises "平手時取 LF"; `crlfCount >= bareCr` handed the tie to
  // CRLF and contradicted it. Nothing else moves — a pure-CRLF file has
  // bareCr === 0, so the strict comparison is still true there.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-eol-tie-'));
    const mdPath = path.join(dir, 'tie.md');
    // 2 CRLF, 2 bare CR, 0 bare LF.
    fs.writeFileSync(mdPath, '# H\r\n\rpara\r\n\rx', 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '' });
    try {
      const ed = JSON.parse(
        /window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(
          await (await fetch(srv.pageUrlFor(mdPath), { headers: { cookie: srv.cookie } })).text())[1].replace(/\\u003c/g, '<'));
      assert.strictEqual(ed.eol, '\n',
        'a CR/CRLF tie must fall through to LF, as the majority-vote comment says, got: ' +
        JSON.stringify(ed.eol));
    } finally { srv.close(); }
    console.log('server: a CR/CRLF terminator tie falls through to LF — OK');
  }

  // Finding 2: createEditorServer with a listenPort already occupied by
  // another server must REJECT the returned promise (a catchable rejection,
  // the same shape bin's --edit `.catch` handles), not crash the process
  // with an uncaught 'error' event.
  {
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-srv2-'));
    const mdPath2 = path.join(dir2, 'doc2.md');
    fs.writeFileSync(mdPath2, '# pinned\n', 'utf8');

    const srvA = await createEditorServer({ files: [mdPath2], clientJs: '' });
    try {
      let rejected = null;
      try {
        await createEditorServer({ files: [mdPath2], clientJs: '', listenPort: srvA.port });
      } catch (e) {
        rejected = e;
      }
      assert.ok(rejected, 'listenPort collision must reject, not throw uncaught');
      assert.strictEqual(rejected.code, 'EADDRINUSE');
      // server A must still be alive/serving — the collision must not have
      // taken down the process or the first server.
      const stillAlive = await req(srvA.port, 'GET', '/edit/0');
      assert.strictEqual(stillAlive.status, 200);
    } finally {
      srvA.close();
    }
  }

  // v3.4.0 batch2 Task 6 (Ruling B2-2): the /api/ping heartbeat doubles as a
  // staleness check for every `.drawio`/`.xml` file the currently open
  // document references — see server.js's own comment on why this rides the
  // existing heartbeat instead of a new transport.

  // (a) A document with NO drawio references must not pay anything extra:
  // (v3.10.0: apart from the one non-blocking fs.promises.stat of the
  // markdown file itself that every ping now makes for the X-Md2doc-Mtime
  // header — the outside-edit check the user asked for in E10)
  // the ping fast path must issue ZERO fs.statSync calls (not just "be fast"
  // — a direct, mechanical proof of the "(a) 沒有 drawio 的文件，心跳不得變
  // 重" requirement), and must still answer plain 204 exactly as before.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-drawio-none-'));
    const mdPath = path.join(dir, 'plain.md');
    fs.writeFileSync(mdPath, '# No drawio here\n\nJust a paragraph.\n', 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '' });
    try {
      const page = await req(srv.port, 'GET', '/edit/0');
      assert.strictEqual(page.status, 200);
      const cid = clientIdOf(page.body);

      const origStatSync = fs.statSync;
      let statCalls = 0;
      fs.statSync = function (...args) { statCalls++; return origStatSync.apply(fs, args); };
      let t0, t1;
      try {
        t0 = process.hrtime.bigint();
        for (let i = 0; i < 20; i++) {
          const r = await req(srv.port, 'POST', '/api/ping', { fileId: 0, drawioClientId: cid });
          assert.strictEqual(r.status, 204, 'a drawio-free doc must still get a bare 204');
          assert.strictEqual(r.body, '', '204 must carry no body');
        }
        t1 = process.hrtime.bigint();
      } finally {
        fs.statSync = origStatSync;
      }
      assert.strictEqual(statCalls, 0,
        '(a): a document with no drawio refs must trigger ZERO fs.statSync calls ' +
        'from the ping handler — got ' + statCalls + ' over 20 pings');
      const avgMs = Number(t1 - t0) / 1e6 / 20;
      console.log('server: (a) no-drawio ping — statSync calls=0, avg ' +
        avgMs.toFixed(3) + 'ms/ping over 20 pings — OK');
    } finally {
      srv.close();
    }
  }

  // (main path) A referenced .drawio file changing on disk is picked up: the
  // heartbeat reports {stale:true} once the mtime moves, and a re-render of
  // the SAME markdown content (the existing /api/render path — no new
  // endpoint) reflects the new file contents.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-drawio-live-'));
    const mdPath = path.join(dir, 'diagram.md');
    const drawioPath = path.join(dir, 'single.drawio');
    const v1 = fs.readFileSync(path.join(__dirname, 'fixtures', 'single.drawio'), 'utf8');
    const v2 = v1.replace('SINGLE_BOX', 'CHANGED_BOX');
    assert.notStrictEqual(v1, v2, 'fixture must actually contain the string being replaced');
    fs.writeFileSync(drawioPath, v1, 'utf8');
    const mdSrc = '# Diagram\n\n![d](single.drawio)\n';
    fs.writeFileSync(mdPath, mdSrc, 'utf8');

    const srv = await createEditorServer({ files: [mdPath], clientJs: '' });
    try {
      const page = await req(srv.port, 'GET', '/edit/0');
      assert.strictEqual(page.status, 200);
      assert.ok(page.body.includes('class="drawio'),
        'initial page must have baked the referenced .drawio file');
      const cid = clientIdOf(page.body);

      // Nothing changed yet — must stay a bare 204.
      const p0 = await req(srv.port, 'POST', '/api/ping', { fileId: 0, drawioClientId: cid });
      assert.strictEqual(p0.status, 204, 'unchanged drawio file must not report stale');

      const r0 = await req(srv.port, 'POST', '/api/render', { fileId: 0, content: mdSrc });
      assert.strictEqual(r0.status, 200);
      const parts0 = JSON.parse(r0.body).parts.join('\n');
      assert.ok(parts0.includes('class="drawio'), 'baseline render must contain the baked drawio block');

      // External edit — a real editor writing over the file, not through
      // this server. The (mtime, size) stamp is what checkDrawioStale()
      // compares against; writeFileSync always gives a fresh mtime.
      fs.writeFileSync(drawioPath, v2, 'utf8');

      const p1 = await req(srv.port, 'POST', '/api/ping', { fileId: 0, drawioClientId: cid });
      assert.strictEqual(p1.status, 200, 'a changed drawio file must be reported, not 204');
      const j1 = JSON.parse(p1.body);
      // Fix round 2 (re-review G9): the EXACT response shape is pinned again.
      // Round 1 replaced `deepStrictEqual(body, {stale:true})` with two field
      // assertions, which accept any number of extra fields — stronger on the
      // token's content, weaker on the shape, and the fix report claimed
      // otherwise. Both halves are asserted now.
      assert.deepStrictEqual(Object.keys(j1).sort(), ['stale', 'token'],
        'the stale response must carry exactly {stale, token}, got ' + p1.body);
      assert.strictEqual(j1.stale, true, 'the stale signal must still say stale, got ' + p1.body);
      assert.ok(typeof j1.token === 'string' && j1.token.length > 0,
        'fix round 1 (F2): the stale signal must carry the token the client acks with, got ' + p1.body);

      // The re-bake is available through the EXISTING /api/render path
      // (Ruling B2-2: no new endpoint) — same content in, different bytes
      // out, because renderMarkdown() always re-reads referenced files.
      const r1 = await req(srv.port, 'POST', '/api/render', { fileId: 0, content: mdSrc });
      assert.strictEqual(r1.status, 200);
      const parts1 = JSON.parse(r1.body).parts.join('\n');
      assert.notStrictEqual(parts1, parts0,
        're-rendering after the external edit must produce different baked output');

      // ── Fix round 1, review F2: the retry sequence ──────────────────────
      // This assertion USED TO read "a ping right after that render sees the
      // baseline the render just advanced — 204". That encoded exactly the
      // defect F2 names: /api/render runs BEFORE the client has decided
      // whether it can apply the result, and the client has several bail
      // paths that fire AFTER the response arrives (its DOM moved
      // mid-gesture, the user's focus is inside the block). Advancing on the
      // render meant one external change was silently dropped for the rest
      // of the session. The baseline now advances on the client's ack and on
      // nothing else.
      const p2 = await req(srv.port, 'POST', '/api/ping', { fileId: 0, drawioClientId: cid });
      assert.strictEqual(p2.status, 200,
        'F2: a render the client never confirmed applying must NOT advance the baseline');
      const j2 = JSON.parse(p2.body);
      assert.deepStrictEqual(Object.keys(j2).sort(), ['stale', 'token'],
        'G9: every stale response carries exactly {stale, token}, got ' + p2.body);
      assert.strictEqual(j2.stale, true, 'F2: the second heartbeat must report the same staleness again');
      assert.strictEqual(j2.token, j1.token,
        'F2: the token identifies a CONTENT VERSION, not a ping — a refresh slower than one ' +
        'beat would otherwise always ack a token the server had already superseded, got ' +
        JSON.stringify({ first: j1.token, second: j2.token }));

      // A wrong/stale ack must not advance anything either.
      const p3 = await req(srv.port, 'POST', '/api/ping',
        { fileId: 0, drawioClientId: cid, drawioAck: 'not-the-token' });
      assert.strictEqual(p3.status, 200, 'F2: an ack that does not match the pending token must not advance the baseline');

      // Second attempt succeeds: the client applied it and says so.
      const p4 = await req(srv.port, 'POST', '/api/ping',
        { fileId: 0, drawioClientId: cid, drawioAck: j1.token });
      assert.strictEqual(p4.status, 204,
        'F2: once the client confirms the DOM carries that version, the signal stops repeating');

      // ── Fix round 1, review F3: per-tab baselines ───────────────────────
      // A second tab on the SAME file opens now, with the file already at
      // v2, so it is NOT stale for that tab...
      const page2 = await req(srv.port, 'GET', '/edit/0');
      const cid2 = clientIdOf(page2.body);
      assert.notStrictEqual(cid2, cid, 'F3: each tab must get its own client id');
      const q0 = await req(srv.port, 'POST', '/api/ping', { fileId: 0, drawioClientId: cid2 });
      assert.strictEqual(q0.status, 204, 'F3: a tab painted from the current bytes is not stale');

      // ...and when the file changes again, BOTH tabs are told, not just
      // whichever one happened to ping first.
      const v3 = v2.replace('CHANGED_BOX', 'THIRD_BOX');
      assert.notStrictEqual(v3, v2, 'fixture must actually contain the string being replaced');
      fs.writeFileSync(drawioPath, v3, 'utf8');
      const a1 = await req(srv.port, 'POST', '/api/ping', { fileId: 0, drawioClientId: cid });
      assert.strictEqual(a1.status, 200, 'F3: tab A must be told about the change');
      const b1 = await req(srv.port, 'POST', '/api/ping', { fileId: 0, drawioClientId: cid2 });
      assert.strictEqual(b1.status, 200,
        'F3: tab B must be told too — the first tab to ping used to eat the one signal, ' +
        'leaving the second on a stale diagram that looked perfectly healthy');

      // ── Fix round 2, re-review G5: a live tab that was swept re-registers ──
      // The eviction path itself is not directly drivable here (it needs a
      // >10-minute gap), but the state it produces IS: a well-formed clientId
      // with no server-side entry. Round 1 answered that with a bare 204
      // forever — a tab that looked perfectly healthy and silently never
      // re-baked again for the life of the session, recoverable only by
      // reload, with nothing telling the user to reload.
      const ghost = 'ffffffffffffffffffffffff';
      const g1 = await req(srv.port, 'POST', '/api/ping', { fileId: 0, drawioClientId: ghost });
      assert.strictEqual(g1.status, 200,
        'G5: a client that is still talking to us is alive by definition — it must get a ' +
        'baseline back (seeded empty, so it re-syncs once) rather than be permanently deaf');
      const gj = JSON.parse(g1.body);
      assert.deepStrictEqual(Object.keys(gj).sort(), ['stale', 'token'],
        'G5/G9: the re-registered client gets the ordinary stale shape, got ' + g1.body);
      const g2 = await req(srv.port, 'POST', '/api/ping',
        { fileId: 0, drawioClientId: ghost, drawioAck: gj.token });
      assert.strictEqual(g2.status, 204,
        'G5: and once it acks, it converges like any other tab — one redundant re-render, ' +
        'not an endless one');

      // ── Fix round 3, re-review2 H4: bounded, and it bounds by EVICTING ──
      // Round 2 capped by REFUSING, which meant that once the map filled a
      // genuinely live tab could never re-register and went silently deaf for
      // the session — G5's own guard rail reproducing G5's symptom. The bound
      // is now least-recently-seen eviction, so the map stays bounded AND no
      // live tab is ever turned away.
      //
      // `ghost` has just acked, so it answers 204 while its entry survives.
      // That makes it a probe: if minting more ids than the cap evicts it,
      // its next ping re-registers with an empty baseline and answers 200
      // again. 204 would mean the map grew instead of evicting.
      for (let n = 0; n < 80; n++) {
        const id = ('c' + n).padEnd(24, '0');
        const r = await req(srv.port, 'POST', '/api/ping', { fileId: 0, drawioClientId: id });
        assert.strictEqual(r.status, 200,
          'H4: a well-formed client must never be turned away — refusing past a cap is ' +
          'what made a swept live tab permanently deaf, got ' + r.status + ' at n=' + n);
      }
      const evicted = await req(srv.port, 'POST', '/api/ping', { fileId: 0, drawioClientId: ghost });
      assert.strictEqual(evicted.status, 200,
        'H4: the least-recently-seen entry must actually be evicted, so the map cannot grow ' +
        'without bound — a 204 here would mean the oldest entry survived 80 new ones');

      // ── Fix round 1, review F8: the ping body is capped ─────────────────
      // readJson() refuses an over-limit body by destroying the socket, so
      // the client sees a connection reset rather than a status. Without the
      // cap this 64 KB body is simply accepted and answered 204 — which is
      // what makes "not 204" the assertion that can actually go red here.
      let bigStatus;
      try {
        bigStatus = (await req(srv.port, 'POST', '/api/ping',
          { fileId: 0, drawioClientId: cid, pad: 'x'.repeat(64 * 1024) })).status;
      } catch (e) {
        bigStatus = 'connection-reset: ' + String((e && e.code) || e);
      }
      assert.notStrictEqual(bigStatus, 204,
        'F8: the route that fires every 10s from every open tab must not also be the ' +
        'most permissive body limit in the server, got ' + bigStatus);

      // ── Fix round 1, review F3: an unknown client degrades to the old
      // bare 204 rather than to a signal it has no baseline to interpret.
      const nocid = await req(srv.port, 'POST', '/api/ping', { fileId: 0 });
      assert.strictEqual(nocid.status, 204,
        'a ping carrying no client id must still get the old bare 204');
    } finally {
      srv.close();
    }
    console.log('server: external .drawio edit is detected via /api/ping and re-baked via /api/render — OK');
  }

  // v3.23.0 (perf): the session's draw.io memo and bake browser. A second
  // /api/render of a document whose .drawio files did not change launches no
  // browser and bakes nothing, and answers the same bytes; an edited .drawio
  // file is re-baked (new SVG) in the browser that is still open.
  {
    const drawioLib = require('../lib/drawio.js');
    const { bakeStats } = require('../lib/md2doc.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-drawio-memo-'));
    const mdPath = path.join(dir, 'diagram.md');
    const drawioPath = path.join(dir, 'single.drawio');
    const v1 = fs.readFileSync(path.join(__dirname, 'fixtures', 'single.drawio'), 'utf8');
    fs.writeFileSync(drawioPath, v1, 'utf8');
    const mdSrc = '# Diagram\n\n![d](single.drawio)\n\ntext\n\n![again](single.drawio)\n';
    fs.writeFileSync(mdPath, mdSrc, 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '' });
    try {
      const r0 = await req(srv.port, 'POST', '/api/render', { fileId: 0, content: mdSrc });
      assert.strictEqual(r0.status, 200);
      const launches0 = bakeStats().browserLaunches;
      const bakes0 = drawioLib.stats().bakes;
      const r1 = await req(srv.port, 'POST', '/api/render', { fileId: 0, content: mdSrc });
      assert.strictEqual(r1.status, 200);
      assert.strictEqual(bakeStats().browserLaunches - launches0, 0,
        'a second /api/render must launch no browser');
      assert.strictEqual(drawioLib.stats().bakes - bakes0, 0,
        'a second /api/render of unchanged .drawio files must bake nothing');
      // v3.30.0: each answer carries its own `render` number; the render is the rest.
      const sansNo = (b) => { const o = JSON.parse(b); delete o.render; return JSON.stringify(o); };
      assert.strictEqual(sansNo(r1.body), sansNo(r0.body), 'the memoised render must be byte-identical');
      assert.ok(r1.body.includes('SINGLE_BOX'));
      // The GET path shares the memo too.
      const page = await req(srv.port, 'GET', '/edit/0');
      assert.strictEqual(drawioLib.stats().bakes - bakes0, 0, 'GET /edit/0 must reuse the memo');
      assert.ok(page.body.includes('SINGLE_BOX'));
      fs.writeFileSync(drawioPath, v1.replace('SINGLE_BOX', 'MEMO_CHANGED_BOX'), 'utf8');
      const r2 = await req(srv.port, 'POST', '/api/render', { fileId: 0, content: mdSrc });
      assert.ok(r2.body.includes('MEMO_CHANGED_BOX') && !r2.body.includes('SINGLE_BOX'),
        'an edited .drawio file must be re-baked');
      assert.strictEqual(drawioLib.stats().bakes - bakes0, 1, 'the edited file is baked once for both references');
      assert.strictEqual(bakeStats().browserLaunches - launches0, 0, 'in the browser that stayed open');
    } finally {
      srv.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
    console.log('server: /api/render reuses the session draw.io memo and bake browser; an edited .drawio re-bakes — OK');
  }

  // v3.23.0 (perf): the bake browser recovers from a crash, the way
  // dot-preview.js recreates its worker, and is closed with close().
  {
    const { createBakeBrowser, bakeStats } = require('../lib/md2doc.js');
    const ref = createBakeBrowser();
    const b1 = await ref.get();
    assert.strictEqual(await ref.get(), b1, 'get() keeps one browser');
    const gone = new Promise((resolve) => b1.once('disconnected', resolve));
    b1.process().kill('SIGKILL');
    await gone;
    const launches = bakeStats().browserLaunches;
    const b2 = await ref.get();
    assert.notStrictEqual(b2, b1, 'a crashed browser is replaced');
    assert.strictEqual(bakeStats().browserLaunches - launches, 1);
    const svgs = await require('../lib/drawio.js').bakeDrawioSvg(
      fs.readFileSync(path.join(__dirname, 'fixtures', 'single.drawio'), 'utf8'), { browser: b2 });
    assert.ok(svgs[0].includes('SINGLE_BOX'), 'the replacement draws');
    await ref.close();
    assert.strictEqual(b2.connected, false, 'close() closes the browser');
    await assert.rejects(ref.get(), /closed/, 'a closed bake browser launches nothing more');
    console.log('server: the bake browser is replaced after a crash and closed by close() — OK');
  }

  // v3.23.0 (perf): prerender. The first GET is served the render made at
  // start when the file is unchanged, and it is the same page a fresh render
  // gives; a file (or a referenced .drawio file) changed between start and
  // the GET is rendered afresh.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-prerender-'));
    const mdPath = path.join(dir, 'doc.md');
    const drawioPath = path.join(dir, 'single.drawio');
    const v1 = fs.readFileSync(path.join(__dirname, 'fixtures', 'single.drawio'), 'utf8');
    fs.writeFileSync(drawioPath, v1, 'utf8');
    const md1 = '# Pre\n\nPRE_V1_TEXT\n\n![d](single.drawio)\n\n```dot\ndigraph { a -> b }\n```\n';
    fs.writeFileSync(mdPath, md1, 'utf8');
    // v3.22.1: each page also carries its own CSP nonce.
    const stripId = (b) => b.replace(/"drawioClientId":"[0-9a-f]+"/, '"drawioClientId":""')
      .replace(/ nonce="[A-Za-z0-9+/=]+"/g, ' nonce=""');
    // Bytes, decoded once: req() above appends each chunk as a string, which
    // splits a multi-byte character across chunks differently run to run.
    const getPage = (port) => new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/edit/0', headers: { cookie: sessionCookieFor(port) } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      }).on('error', reject);
    });
    const open = async (opts) => {
      const srv = await createEditorServer(Object.assign({ files: [mdPath], clientJs: '' }, opts));
      await srv.whenPrerendered();
      return srv;
    };
    const plain = await open({});
    const fresh = await getPage(plain.port);
    plain.close();
    try {
      // Unchanged: served from the prerender, same bytes.
      let srv = await open({ prerender: true });
      try {
        const page = await getPage(srv.port);
        assert.strictEqual(page.status, 200);
        assert.strictEqual(srv.prerenderStats().served, 1, 'the first GET must use the prerender');
        assert.strictEqual(stripId(page.body), stripId(fresh.body),
          'the prerendered page must be the page a fresh render gives');
        clientIdOf(page.body);
        const again = await getPage(srv.port);
        assert.strictEqual(srv.prerenderStats().served, 1, 'a reload renders afresh');
        assert.strictEqual(stripId(again.body), stripId(fresh.body));
      } finally { srv.close(); }

      // The markdown changed between start and GET: rendered afresh.
      srv = await open({ prerender: true });
      try {
        fs.writeFileSync(mdPath, md1.replace('PRE_V1_TEXT', 'PRE_V2_TEXT'), 'utf8');
        const page = await getPage(srv.port);
        assert.strictEqual(srv.prerenderStats().served, 0, 'a changed file must not be served the prerender');
        assert.ok(page.body.includes('PRE_V2_TEXT') && !page.body.includes('PRE_V1_TEXT'));
      } finally { srv.close(); fs.writeFileSync(mdPath, md1, 'utf8'); }

      // Same mtime, different bytes (touch -r): the hash refuses it too.
      // A whole second, so the put-back mtime compares equal to the
      // millisecond (a Date round trip drops the sub-millisecond part).
      fs.utimesSync(mdPath, 1700000000, 1700000000);
      srv = await open({ prerender: true });
      try {
        const st = fs.statSync(mdPath);
        fs.writeFileSync(mdPath, md1.replace('PRE_V1_TEXT', 'PRE_V3_TEXT'), 'utf8');
        fs.utimesSync(mdPath, 1700000000, 1700000000);
        assert.strictEqual(fs.statSync(mdPath).mtimeMs, st.mtimeMs, 'the mtime is put back');
        const page = await getPage(srv.port);
        assert.strictEqual(srv.prerenderStats().served, 0, 'same mtime, other bytes: no prerender');
        assert.ok(page.body.includes('PRE_V3_TEXT'));
      } finally { srv.close(); fs.writeFileSync(mdPath, md1, 'utf8'); }

      // A referenced .drawio file changed: rendered afresh with the new SVG.
      srv = await open({ prerender: true });
      try {
        fs.writeFileSync(drawioPath, v1.replace('SINGLE_BOX', 'PRERENDER_CHANGED_BOX'), 'utf8');
        const page = await getPage(srv.port);
        assert.strictEqual(srv.prerenderStats().served, 0, 'a changed .drawio file must not be served the prerender');
        assert.ok(page.body.includes('PRERENDER_CHANGED_BOX') && !page.body.includes('SINGLE_BOX'));
      } finally { srv.close(); }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    console.log('server: prerender serves the first GET when unchanged, renders afresh when the file or a .drawio changed — OK');
  }

  // (b) Safe degrade: the referenced .drawio file disappears out from under
  // an open session (deleted or renamed outside the editor). Must not throw
  // anywhere in the request path, and the disappearance itself still counts
  // as "changed" for staleness purposes.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-drawio-gone-'));
    const mdPath = path.join(dir, 'diagram.md');
    const drawioPath = path.join(dir, 'single.drawio');
    fs.copyFileSync(path.join(__dirname, 'fixtures', 'single.drawio'), drawioPath);
    const mdSrc = '# Diagram\n\n![d](single.drawio)\n';
    fs.writeFileSync(mdPath, mdSrc, 'utf8');

    const srv = await createEditorServer({ files: [mdPath], clientJs: '' });
    try {
      const page = await req(srv.port, 'GET', '/edit/0');
      assert.strictEqual(page.status, 200);
      const cid = clientIdOf(page.body);

      fs.unlinkSync(drawioPath);

      const p1 = await req(srv.port, 'POST', '/api/ping', { fileId: 0, drawioClientId: cid });
      assert.strictEqual(p1.status, 200,
        '(b): a deleted drawio file must be reported as changed, not silently ignored');
      const j1 = JSON.parse(p1.body);
      assert.deepStrictEqual(Object.keys(j1).sort(), ['stale', 'token'],
        '(b) G9: the stale response must carry exactly {stale, token}, got ' + p1.body);
      assert.strictEqual(j1.stale, true, '(b): got ' + p1.body);
      assert.ok(typeof j1.token === 'string' && j1.token.length > 0, '(b): got ' + p1.body);

      // Must not 500 — resolveAssetPath()/drawioPlaceholderFor() already
      // degrade to "not a drawio reference" when the file cannot be found;
      // this just asserts the whole request path survives that unharmed.
      const r1 = await req(srv.port, 'POST', '/api/render', { fileId: 0, content: mdSrc });
      assert.strictEqual(r1.status, 200,
        '(b): re-rendering after the referenced file vanished must not 500');
      const parts1 = JSON.parse(r1.body).parts.join('\n');
      assert.ok(!parts1.includes('class="drawio'),
        '(b): a vanished reference must fall back to the ordinary (broken) image path, not a stale drawio block');

      // Second ping after the degraded re-render must not keep reporting
      // stale for a file that is consistently gone (stamp null -> null).
      // Fix round 1 (F2): the ack, not the render, is what closes it out —
      // the degraded render is exactly a case the client can still fail to
      // apply, and losing the "your diagram is gone" update permanently is
      // no better than losing a re-bake.
      const p2 = await req(srv.port, 'POST', '/api/ping',
        { fileId: 0, drawioClientId: cid, drawioAck: j1.token });
      assert.strictEqual(p2.status, 204,
        '(b): a consistently-missing file must not repeat the stale signal forever');
    } finally {
      srv.close();
    }
    console.log('server: a vanished .drawio reference degrades safely (no throw, no crash) — OK');
  }

  // Backward compatibility: a ping with no fileId at all (old client shape,
  // and the very first assertion earlier in this file) must still work —
  // no tracked state for `undefined` means the fast "no drawio" path.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-drawio-nofileid-'));
    const mdPath = path.join(dir, 'plain.md');
    fs.writeFileSync(mdPath, '# X\n', 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '' });
    try {
      await req(srv.port, 'GET', '/edit/0');
      const r = await req(srv.port, 'POST', '/api/ping', {});
      assert.strictEqual(r.status, 204, 'a ping with no fileId must still bare-204');
    } finally {
      srv.close();
    }
  }

  // ==========================================================================
  // /api/asset — the .drawio / .xml insert path (v3.4.1).
  //
  // v3.4.0 taught the renderer to embed `.drawio`/`.xml`, but the INSERT path
  // was never widened: `extFor(mime)` is the only gate, and a browser reports
  // `file.type === ''` for a .drawio, so every upload died at
  // `400 unsupported image type`. Reopening it is not "widen the MIME
  // whitelist" — `image/svg+xml` stays out for the reason asset.js documents.
  // It is a SECOND gate with its own rule: the extension picks the candidate,
  // the CONTENT decides whether anything is written. Renaming a payload to
  // .xml must not be enough to put it on disk.
  // ==========================================================================
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-asset-drawio-'));
    const mdPath = path.join(dir, 'doc.md');
    fs.writeFileSync(mdPath, '# D\n', 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '' });
    const assetsDir = path.join(dir, 'assets');
    const b64 = (t) => Buffer.from(t, 'utf8').toString('base64');
    const MXFILE = '<mxfile host="app.diagrams.net">' +
      '<diagram name="Page-1"><mxGraphModel><root/></mxGraphModel></diagram></mxfile>';
    const MXMODEL = '<mxGraphModel dx="1" dy="1"><root/></mxGraphModel>';
    const post = (body) => req(srv.port, 'POST', '/api/asset', body);
    try {
      // 1. A real .drawio lands, keeping its extension — that extension is
      //    what `drawioPlaceholderFor()` keys on downstream, so a silent
      //    rewrite to .png would render as a broken image.
      const a = await post({ fileId: 0, mime: '', name: 'flow.drawio', data: b64(MXFILE) });
      assert.strictEqual(a.status, 200, 'a real .drawio must upload: ' + a.body);
      const aPath = JSON.parse(a.body).path;
      assert.ok(/\.drawio$/.test(aPath), 'uploaded .drawio must keep its extension, got ' + aPath);
      assert.strictEqual(fs.readFileSync(path.join(assetsDir, path.basename(aPath)), 'utf8'),
        MXFILE, 'the bytes on disk must be the bytes that were sent');

      // 2. A bare <mxGraphModel> under .xml — the other root drawio writes.
      const b = await post({ fileId: 0, mime: '', name: 'model.xml', data: b64(MXMODEL) });
      assert.strictEqual(b.status, 200, 'an .xml holding <mxGraphModel> must upload: ' + b.body);
      assert.ok(/\.xml$/.test(JSON.parse(b.body).path), '.xml must keep its extension');

      // 3. Content decides. An .xml that is not drawio is refused — otherwise
      //    it lands on disk and only fails later, at render time, as a broken
      //    image beside an orphan file in the user's git tree.
      const c = await post({ fileId: 0, mime: '', name: 'notes.xml',
        data: b64('<notes><item>hello</item></notes>') });
      assert.strictEqual(c.status, 400, 'a non-drawio .xml must be refused');

      // 4. The rename attack: HTML wearing a .xml extension.
      const dres = await post({ fileId: 0, mime: '', name: 'evil.xml',
        data: b64('<html><script>alert(1)</script></html>') });
      assert.strictEqual(dres.status, 400, 'renaming HTML to .xml must not put it on disk');

      // 5. The extension is a whitelist of two literals, not "whatever the
      //    name ends with". A name the content check would pass must still be
      //    refused when its extension is one we do not serve.
      const e = await post({ fileId: 0, mime: '', name: 'x.svg', data: b64(MXFILE) });
      assert.strictEqual(e.status, 400, '.svg must stay refused even carrying drawio content');
      const f = await post({ fileId: 0, mime: '', name: 'x.html', data: b64(MXFILE) });
      assert.strictEqual(f.status, 400, '.html must stay refused even carrying drawio content');

      // 6. image/svg+xml is still refused — this change adds a second gate,
      //    it does not widen the first one.
      const g = await post({ fileId: 0, mime: 'image/svg+xml', name: 'x.svg',
        data: b64('<svg xmlns="http://www.w3.org/2000/svg"/>') });
      assert.strictEqual(g.status, 400, 'image/svg+xml must stay refused');

      // 7. Empty payload, on the new path too.
      const h = await post({ fileId: 0, mime: '', name: 'empty.drawio', data: '' });
      assert.strictEqual(h.status, 400, 'an empty .drawio payload must be refused');

      // 8. The raster path is untouched.
      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64');
      const i = await post({ fileId: 0, mime: 'image/png', name: 'dot.png',
        data: png.toString('base64') });
      assert.strictEqual(i.status, 200, 'a png must still upload: ' + i.body);
      assert.ok(/\.png$/.test(JSON.parse(i.body).path), 'png keeps its extension');

      // 8b. v3.41.0: a Visio .vsdx, by content as well (Windows names a media
      //     type for it, which extFor() does not know either).
      const vsdx = require('./tools/make-vsdx.js').makeVsdx([{ name: 'p', text: 'x' }]);
      const v = await post({ fileId: 0, mime: 'application/vnd.ms-visio.drawing', name: 'arch.vsdx',
        data: vsdx.toString('base64') });
      assert.strictEqual(v.status, 200, 'a .vsdx must upload: ' + v.body);
      assert.ok(fs.readFileSync(path.join(assetsDir, 'arch.vsdx')).equals(vsdx), 'byte for byte');
      const w = await post({ fileId: 0, mime: '', name: 'fake.vsdx', data: b64(MXFILE) });
      assert.strictEqual(w.status, 400, 'a .vsdx that is not a Visio file must be refused');

      // 9. Nothing refused above may have left anything behind.
      const landed = fs.readdirSync(assetsDir).sort();
      assert.deepStrictEqual(landed, ['arch.vsdx', 'dot.png', 'flow.drawio', 'model.xml'],
        'only the four accepted uploads may exist, got ' + JSON.stringify(landed));
    } finally {
      srv.close();
    }
    console.log('server: /api/asset accepts drawio .drawio/.xml and Visio .vsdx by content, refuses the rest — OK');
  }

  // v3.43.0: bytes that already lie under the document's folder are answered
  // with that file's own path; nothing is written, and DELETE cannot take it.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-asset-same-'));
    const mdPath = path.join(dir, 'doc.md');
    fs.writeFileSync(mdPath, '# D\n', 'utf8');
    const X = '<mxfile><diagram name="Page-1"><mxGraphModel><root/></mxGraphModel></diagram></mxfile>';
    const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
    put('fig/deep/arch.drawio', X);
    put('.hidden/h.drawio', X + '<!--h-->');
    put('node_modules/n.drawio', X + '<!--n-->');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '' });
    const post = async (name, text, extra) => {
      const r = await req(srv.port, 'POST', '/api/asset', Object.assign({ fileId: 0, mime: '', name, data: Buffer.from(text).toString('base64') }, extra));
      assert.strictEqual(r.status, 200, r.body);
      const j = JSON.parse(r.body);
      return [j.path, j.reused === true];
    };
    try {
      assert.deepStrictEqual(await post('arch.drawio', X), ['fig/deep/arch.drawio', true], 'below the folder, wherever');
      assert.ok(!fs.existsSync(path.join(dir, 'assets')), 'nothing written, no assets/ made');
      // The same bytes under another name are another file, except in assets/.
      put('fig/other.drawio', X + '<!--o-->');
      assert.deepStrictEqual(await post('mine.drawio', X + '<!--o-->'), ['assets/mine.drawio', false], 'another name elsewhere is not the picked file');
      assert.deepStrictEqual(await post('again.drawio', X + '<!--o-->'), ['assets/mine.drawio', true], 'an earlier copy in assets/ is');
      put('fig/other.drawio', X);
      assert.deepStrictEqual(await post('arch.drawio', X), ['fig/deep/arch.drawio', true], 'the picked name wins over a nearer copy');
      assert.deepStrictEqual(await post('arch.drawio', X + '\n'), ['assets/arch.drawio', false], 'same name, other bytes: a new file');
      assert.deepStrictEqual(await post('arch.xml', X), ['assets/arch.xml', false], 'another format is another file');
      assert.deepStrictEqual(await post('h.drawio', X + '<!--h-->'), ['assets/h.drawio', false], 'hidden folders are not entered');
      assert.deepStrictEqual(await post('n.drawio', X + '<!--n-->'), ['assets/n.drawio', false], 'nor node_modules');
      assert.deepStrictEqual(await post('arch.drawio', X, { fresh: true }), ['assets/arch-2.drawio', false], 'a new diagram is a file of its own');
      // Uploaded here, then referenced a second time: no longer an orphan.
      assert.deepStrictEqual(await post('h.drawio', X + '<!--h-->'), ['assets/h.drawio', true]);
      const del = await req(srv.port, 'DELETE', '/api/asset?path=' + encodeURIComponent('assets/h.drawio'), null, { headers: { 'content-type': 'application/json' } });
      assert.strictEqual(del.status, 404, 'a file two places point at is not taken back');
      assert.ok(fs.existsSync(path.join(dir, 'assets', 'h.drawio')));
      const { findSameFile } = require('../lib/editor/find-asset.js');
      assert.strictEqual(findSameFile(dir, Buffer.from(X), 'arch.drawio', '.drawio', { maxEntries: 1 }), null, 'past its bound it gives up');
    } finally {
      srv.close();
    }
    console.log('server: /api/asset references a file already in the folder instead of copying it — OK');
  }

  // ==========================================================================
  // Liveness via a real connection (GET /api/alive), replacing the idle
  // timer as the signal that a browser tab is still open. A backgrounded
  // (merely unfocused) tab's setInterval ping is throttled by the browser —
  // measured on this branch at roughly once per minute once Chrome's real
  // throttling is allowed to engage (see LIVENESS-REPORT.md) — which is
  // slower than the old 30s idle deadline, so a tab the user only alt-tabbed
  // away from used to look exactly like a closed one. A held-open connection
  // is not a timer and is not subject to that clamp.
  // ==========================================================================

  // (1) A tab that stops pinging entirely but holds its /api/alive connection
  // open must NOT be closed — this is the defect itself, reproduced directly:
  // no /api/ping calls at all, for well past any old idle deadline, and the
  // session must still be alive because the connection never dropped.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-alive-noping-'));
    const mdPath = path.join(dir, 'doc.md');
    fs.writeFileSync(mdPath, '# Alive\n', 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '', connectionGraceMs: 150 });
    try {
      const page = await req(srv.port, 'GET', '/edit/0');
      const cid = clientIdOf(page.body);
      const conn = await openAlive(srv.port, 0, cid);
      assert.strictEqual(conn.status, 200, '/api/alive must accept the connection');
      assert.strictEqual(conn.headers['content-type'], 'text/event-stream; charset=utf-8',
        '/api/alive must serve an SSE content-type, got ' + conn.headers['content-type']);

      // No /api/ping at all — wait comfortably past connectionGraceMs, the
      // old default idleTimeoutMs (30000, no longer relevant), and a margin.
      await assertNoAutoCloseFor(srv.server, 600);

      // And the server is provably still serving.
      const still = await req(srv.port, 'GET', '/edit/0');
      assert.strictEqual(still.status, 200,
        '(1): a tab holding its connection open with zero pings must not be closed');
      conn.close();
    } finally {
      srv.close();
    }
    console.log('server: (1) a held-open /api/alive connection with no pings keeps the session alive — OK');
  }

  // (2) Closing the ONLY connection closes the session, after the grace
  // period — the other half of the trade: the server must still clean itself
  // up once the tab genuinely closes, not just refrain from ever closing.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-alive-close-'));
    const mdPath = path.join(dir, 'doc.md');
    fs.writeFileSync(mdPath, '# Alive\n', 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '', connectionGraceMs: 150 });
    try {
      const page = await req(srv.port, 'GET', '/edit/0');
      const cid = clientIdOf(page.body);
      const conn = await openAlive(srv.port, 0, cid);
      assert.strictEqual(conn.status, 200);

      const closeWait = waitForAutoClose(srv.server, 5000, 'auto-close after last connection drops');
      conn.close();
      const reason = await closeWait;
      assert.strictEqual(reason, 'idle',
        '(2): the last-connection-drops close must use the same reason cli.js already prints a line for');

      // The server must actually be gone, not merely have emitted the event.
      let refused = false;
      try {
        await req(srv.port, 'GET', '/edit/0');
      } catch (e) {
        refused = true;
      }
      assert.ok(refused, '(2): after auto-close the server must actually stop accepting connections');
    } finally {
      srv.close();
    }
    console.log('server: (2) closing the only connection closes the session after the grace period — OK');
  }

  // (3) Closing ONE of TWO connections must NOT close the session — the
  // multi-tab (and by extension multi-file, since the count is global across
  // the whole server process) requirement.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-alive-two-'));
    const mdPath = path.join(dir, 'doc.md');
    fs.writeFileSync(mdPath, '# Alive\n', 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '', connectionGraceMs: 150 });
    try {
      const pageA = await req(srv.port, 'GET', '/edit/0');
      const cidA = clientIdOf(pageA.body);
      const pageB = await req(srv.port, 'GET', '/edit/0');
      const cidB = clientIdOf(pageB.body);
      assert.notStrictEqual(cidA, cidB, 'two tab loads must mint two distinct client ids');

      const connA = await openAlive(srv.port, 0, cidA);
      const connB = await openAlive(srv.port, 0, cidB);
      assert.strictEqual(connA.status, 200);
      assert.strictEqual(connB.status, 200);

      const guard = assertNoAutoCloseFor(srv.server, 600);
      connA.close();
      await guard;

      const still = await req(srv.port, 'GET', '/edit/0');
      assert.strictEqual(still.status, 200,
        '(3): closing one of two open tabs must not close the server while the other is still open');
      connB.close();
    } finally {
      srv.close();
    }
    console.log('server: (3) closing one of two connections does not close the session — OK');
  }

  // (3b) The same, but the second connection belongs to a DIFFERENT file —
  // `md2doc --edit a.md b.md` serves both from one server/session, so the
  // closing decision must be global across files, not per-file.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-alive-multifile-'));
    const mdA = path.join(dir, 'a.md');
    const mdB = path.join(dir, 'b.md');
    fs.writeFileSync(mdA, '# A\n', 'utf8');
    fs.writeFileSync(mdB, '# B\n', 'utf8');
    const srv = await createEditorServer({ files: [mdA, mdB], clientJs: '', connectionGraceMs: 150 });
    try {
      const pageA = await req(srv.port, 'GET', '/edit/0');
      const cidA = clientIdOf(pageA.body);
      const pageB = await req(srv.port, 'GET', '/edit/1');
      const cidB = clientIdOf(pageB.body);

      const connA = await openAlive(srv.port, 0, cidA);
      const connB = await openAlive(srv.port, 1, cidB);

      const guard = assertNoAutoCloseFor(srv.server, 600);
      connA.close();
      await guard;

      const still = await req(srv.port, 'GET', '/edit/1');
      assert.strictEqual(still.status, 200,
        '(3b): closing the tab for a.md must not close the server while b.md\'s tab is still open');
      connB.close();
    } finally {
      srv.close();
    }
    console.log('server: (3b) multi-file — closing one file\'s tab does not close the session — OK');
  }

  // (4) A disconnect immediately followed by a reconnect (an F5 reload) must
  // NOT close the session — this is the trap named in the design: without a
  // grace window, every refresh would kill the session, because the old
  // connection's close and the new connection's open are two separate events
  // with a real (if small) gap between them.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-alive-reload-'));
    const mdPath = path.join(dir, 'doc.md');
    fs.writeFileSync(mdPath, '# Alive\n', 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '', connectionGraceMs: 400 });
    try {
      const page1 = await req(srv.port, 'GET', '/edit/0');
      const cid1 = clientIdOf(page1.body);
      const conn1 = await openAlive(srv.port, 0, cid1);
      assert.strictEqual(conn1.status, 200);

      const guard = assertNoAutoCloseFor(srv.server, 700); // > connectionGraceMs
      conn1.close();
      // Reconnect quickly, well inside connectionGraceMs — a fresh page load
      // mints a fresh client id, exactly like a real reload does.
      await new Promise((r) => setTimeout(r, 30));
      const page2 = await req(srv.port, 'GET', '/edit/0');
      const cid2 = clientIdOf(page2.body);
      const conn2 = await openAlive(srv.port, 0, cid2);
      assert.strictEqual(conn2.status, 200);
      await guard;

      const still = await req(srv.port, 'GET', '/edit/0');
      assert.strictEqual(still.status, 200,
        '(4): a reload (disconnect immediately followed by reconnect) must not close the session');
      conn2.close();
    } finally {
      srv.close();
    }
    console.log('server: (4) a disconnect immediately followed by a reconnect (reload) does not close — OK');
  }

  // (5) Sanity: /api/ping alone (no /api/alive connection ever made) must
  // NOT keep a session alive forever by itself once neverOpenedGraceMs has
  // elapsed and no connection ever showed up — pinging is no longer the
  // liveness mechanism. This is the mirror image of (1): (1) proves ping is
  // not NECESSARY for liveness, this proves it is not SUFFICIENT either.
  // Uses the never-opened path (unchanged, see its own comment in server.js)
  // since that is the one remaining timer-based deadline in this file.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-alive-pingonly-'));
    const mdPath = path.join(dir, 'doc.md');
    fs.writeFileSync(mdPath, '# Alive\n', 'utf8');
    const srv = await createEditorServer({
      files: [mdPath], clientJs: '', neverOpenedGraceMs: 300, connectionGraceMs: 60000,
    });
    try {
      // The page is fetched (marks started=true, disarming neverOpenedTimer
      // in the OLD design) — but under the new design `started` no longer
      // means "safe forever"; only an actual connection does. Pings keep
      // firing, no /api/alive connection is ever opened.
      await req(srv.port, 'GET', '/edit/0');
      const closeWait = waitForAutoClose(srv.server, 5000, 'auto-close with pings but no connection');
      const pingInterval = setInterval(() => {
        req(srv.port, 'POST', '/api/ping', {}).catch(() => {});
      }, 80);
      const reason = await closeWait;
      clearInterval(pingInterval);
      assert.ok(reason === 'idle' || reason === 'never-opened',
        '(5): a session with pings but no /api/alive connection must eventually close, got reason=' + reason);
    } finally {
      srv.close();
    }
    console.log('server: (5) pinging alone (no connection) does not keep a session alive forever — OK');
  }

  // v3.15.0 T4 (D12, R9): the diagram engines an edit page loads on demand —
  // GET only, three names, everything else 404.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-lib-'));
    const mdPath = path.join(dir, 'doc.md');
    fs.writeFileSync(mdPath, '# Lib\n', 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '' });
    try {
      const m = await req(srv.port, 'GET', '/api/lib/mermaid.js');
      assert.strictEqual(m.status, 200, 'mermaid.js is served');
      assert.ok(/^application\/javascript/.test(m.headers['content-type']), 'content-type ' + m.headers['content-type']);
      assert.ok(m.body.length > 1000000, 'the whole library, got ' + m.body.length + ' chars');
      const hj = await req(srv.port, 'GET', '/api/lib/highlight.js');
      assert.strictEqual(hj.status, 200, 'highlight.js is served');
      assert.ok(/^application\/javascript/.test(hj.headers['content-type']), 'content-type ' + hj.headers['content-type']);
      assert.ok(hj.body.indexOf('md2docHljs') !== -1, 'the browser build of the highlighter');
      const pg = await req(srv.port, 'GET', '/edit/0');
      assert.ok(pg.body.includes('md2docCodeEdit'), 'v3.17.0 T1: code-edit runtime inlined');
      assert.ok(pg.body.indexOf('md2docBlockCatalog') < pg.body.indexOf('md2docCodeEdit'), 'code-edit follows block-catalog');
      const w = await req(srv.port, 'GET', '/api/lib/wavedrom.js');
      assert.strictEqual(w.status, 200, 'wavedrom.js is served');
      assert.ok(/^application\/javascript/.test(w.headers['content-type']), 'content-type ' + w.headers['content-type']);
      const skin = fs.readFileSync(require.resolve('wavedrom/skins/default.js'), 'utf8');
      const lib = fs.readFileSync(path.join(path.dirname(require.resolve('wavedrom/package.json')), 'wavedrom.min.js'), 'utf8');
      assert.ok(w.body.indexOf(skin) === 0 && w.body.indexOf(lib) > skin.length - 1, 'the skin, then the library, in one body');
      const k = await req(srv.port, 'GET', '/api/lib/katex.css');
      assert.strictEqual(k.status, 200, 'katex.css is served');
      assert.ok(/^text\/css/.test(k.headers['content-type']), 'content-type ' + k.headers['content-type']);
      assert.ok(k.body.indexOf('.katex') !== -1, 'the KaTeX stylesheet');
      assert.ok(k.body.indexOf('<style') === -1 && k.body.indexOf('</style>') === -1, 'the CSS text, not the tag');
      assert.ok(k.body.indexOf('url(fonts/') === -1, 'fonts inlined, nothing fetched from disk paths');
      assert.strictEqual((await req(srv.port, 'GET', '/api/lib/nope.js')).status, 404, 'any other name is a 404');
      assert.strictEqual((await req(srv.port, 'GET', '/api/lib/../server.js')).status, 404, 'no path walking');
      assert.strictEqual((await req(srv.port, 'POST', '/api/lib/mermaid.js', {})).status, 404, 'GET only');
    } finally {
      srv.close();
    }
    console.log('server: /api/lib serves mermaid.js, wavedrom.js and katex.css on demand, 404 otherwise — OK');
  }

  // v3.17.0 T4 (D11, R31): POST /api/preview is the stateless Graphviz preview.
  // R31 status codes (a later ruling than the brief's 404): an unknown or
  // non-integer fileId is 400 (the /api/asset rule), a bad Host 403, a
  // non-dot lang 400, a dot syntax error 422 with the first engine line.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-preview-'));
    const mdPath = path.join(dir, 'p.md');
    const drawioPath = path.join(dir, 'x.drawio');
    fs.writeFileSync(drawioPath, fs.readFileSync(path.join(__dirname, 'fixtures', 'single.drawio'), 'utf8'), 'utf8');
    fs.writeFileSync(mdPath, '# P\n\n![d](x.drawio)\n', 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '' });
    try {
      const ok = await req(srv.port, 'POST', '/api/preview', { fileId: 0, lang: 'dot', source: 'digraph { a -> b }' });
      assert.strictEqual(ok.status, 200, 'dot preview: ' + ok.body);
      const svg = JSON.parse(ok.body).svg;
      assert.ok(svg.startsWith('<svg'), 'bare svg, got ' + svg.slice(0, 40));
      assert.ok(svg.includes('>a<') && svg.includes('>b<'), 'node labels in the svg');
      const bad = await req(srv.port, 'POST', '/api/preview', { fileId: 0, lang: 'dot', source: 'digraph {' });
      assert.strictEqual(bad.status, 422, 'syntax error is 422, got ' + bad.status + ' ' + bad.body);
      const err = JSON.parse(bad.body).error;
      assert.ok(/syntax error/.test(err), 'error names the syntax error, got ' + err);
      assert.ok(err.indexOf('\n') === -1, 'only the first line of the engine message');
      assert.strictEqual((await req(srv.port, 'POST', '/api/preview', { fileId: 0, lang: 'mermaid', source: 'graph TD' })).status, 400, 'lang must be dot');
      assert.strictEqual((await req(srv.port, 'POST', '/api/preview', { fileId: 0, lang: 'dot', source: 5 })).status, 400, 'source must be a string');
      for (const fid of [99, 'length', null, -1, 1.5]) {
        const r = await req(srv.port, 'POST', '/api/preview', { fileId: fid, lang: 'dot', source: 'digraph { a }' });
        assert.strictEqual(r.status, 400, 'fileId ' + JSON.stringify(fid) + ' must be 400, got ' + r.status);
      }
      // Over the 1 MB limit readJson rejects and destroys the request: the
      // connection closes without a 200 (a lost limit would answer 200 or 400).
      const big = await req(srv.port, 'POST', '/api/preview', { fileId: 0, lang: 'dot', source: 'a'.repeat(1024 * 1024 + 10) })
        .then((r) => ({ closed: false, status: r.status }), (e) => ({ closed: true, code: e.code }));
      assert.ok(big.closed || big.status === 500, 'a source over 1 MB is refused, got ' + JSON.stringify(big));
      // Host check runs first.
      const badHost = await new Promise((resolve, reject) => {
        const r = http.request({ host: '127.0.0.1', port: srv.port, method: 'POST', path: '/api/preview',
          headers: { host: 'evil.example:' + srv.port, 'content-type': 'application/json' } },
          (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
        r.on('error', reject);
        r.write(JSON.stringify({ fileId: 0, lang: 'dot', source: 'digraph { a }' }));
        r.end();
      });
      assert.strictEqual(badHost.status, 403, 'bad Host is 403 before anything else');

      // Source pin: the handler neither tracks drawio refs nor renders markdown.
      const code = fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', 'server.js'), 'utf8');
      const at = code.indexOf("url.pathname === '/api/preview'");
      assert.ok(at > 0, 'the /api/preview route exists');
      const start = code.lastIndexOf('if (', at);
      const end = code.indexOf("\n      if (req.method", at);
      const handler = code.slice(start, end);
      assert.ok(handler.length > 50 && handler.length < 3000, 'handler slice sane, ' + handler.length);
      assert.ok(handler.indexOf('trackDrawioRefs') === -1, 'the preview handler must not call trackDrawioRefs');
      assert.ok(handler.indexOf('renderMarkdown') === -1, 'the preview handler must not call renderMarkdown');
    } finally {
      srv.close();
    }

    // No tracking: previewing must leave drawio staleness exactly as it was.
    // A positive control proves the probe can see tracking at all: a render
    // whose content has no drawio ref empties the tracked set, and then the
    // same touch reports nothing.
    for (const mode of ['preview', 'render-without-drawio']) {
      const srv2 = await createEditorServer({ files: [mdPath], clientJs: '' });
      try {
        const page = await req(srv2.port, 'GET', '/edit/0');
        const cid = clientIdOf(page.body);
        if (mode === 'preview') {
          const r = await req(srv2.port, 'POST', '/api/preview', { fileId: 0, lang: 'dot', source: 'digraph { a -> b }' });
          assert.strictEqual(r.status, 200);
        } else {
          const r = await req(srv2.port, 'POST', '/api/render', { fileId: 0, content: '# no drawio\n' });
          assert.strictEqual(r.status, 200);
        }
        const t = new Date(Date.now() + 5000);
        fs.utimesSync(drawioPath, t, t);
        const ping = await req(srv2.port, 'POST', '/api/ping', { fileId: 0, drawioClientId: cid });
        if (mode === 'preview') {
          assert.strictEqual(ping.status, 200, 'after a preview the touched drawio is still reported stale, got ' + ping.status);
          assert.strictEqual(JSON.parse(ping.body).stale, true);
        } else {
          assert.strictEqual(ping.status, 204, 'positive control: a render without drawio stops the staleness report, got ' + ping.status);
        }
      } finally {
        srv2.close();
      }
    }
    console.log('server: POST /api/preview — 200/422/400/403/415 and no drawio tracking — OK');
  }

  // v3.17.3 A4: DELETE /api/asset removes only a file this server instance
  // wrote through POST /api/asset in this process (the orphan a refused
  // replace leaves behind). Anything else is 404, including a file that exists.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-asset-del-'));
    const mdPath = path.join(dir, 'doc.md');
    fs.writeFileSync(mdPath, '# D\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'x'), 'keep', 'utf8');
    fs.mkdirSync(path.join(dir, 'assets'));
    fs.writeFileSync(path.join(dir, 'assets', 'old.png'), 'old', 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '' });
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const del = (p, headers) => new Promise((resolve, reject) => {
      const r = http.request({ host: '127.0.0.1', port: srv.port, method: 'DELETE', path: p,
        headers: Object.assign({ 'content-type': 'application/json', cookie: srv.cookie }, headers || {}) }, (res) => {
        let buf = '';
        res.on('data', (c) => (buf += c));
        res.on('end', () => resolve({ status: res.statusCode, body: buf }));
      });
      r.on('error', reject);
      r.end();
    });
    try {
      const up = await req(srv.port, 'POST', '/api/asset', { fileId: 0, mime: 'image/png', name: 'dot.png', data: png.toString('base64') });
      assert.strictEqual(up.status, 200, up.body);
      const rel = JSON.parse(up.body).path;
      assert.strictEqual(rel, 'assets/dot.png');
      // Host guard first.
      const bad = await del('/api/asset?path=' + encodeURIComponent(rel), { host: 'evil.example:' + srv.port });
      assert.strictEqual(bad.status, 403, 'a bad Host is 403, got ' + bad.status);
      assert.strictEqual(fs.existsSync(path.join(dir, rel)), true, 'a refused delete leaves the file');
      // Content-type guard.
      const noct = await del('/api/asset?path=' + encodeURIComponent(rel), { 'content-type': 'text/plain' });
      assert.strictEqual(noct.status, 415, 'a non-json content-type is 415, got ' + noct.status);
      assert.strictEqual(fs.existsSync(path.join(dir, rel)), true);
      // Not written by this process: 404 and untouched, even though it exists.
      const doc = await del('/api/asset?path=doc.md');
      assert.strictEqual(doc.status, 404, 'doc.md is not an uploaded asset, got ' + doc.status);
      assert.strictEqual(fs.readFileSync(mdPath, 'utf8'), '# D\n', 'doc.md is unchanged');
      const up2 = await del('/api/asset?path=' + encodeURIComponent('../x'));
      assert.strictEqual(up2.status, 404, '../x is 404, got ' + up2.status);
      assert.strictEqual(fs.readFileSync(path.join(dir, 'x'), 'utf8'), 'keep');
      const old = await del('/api/asset?path=' + encodeURIComponent('assets/old.png'));
      assert.strictEqual(old.status, 404, 'a pre-existing asset is 404, got ' + old.status);
      assert.strictEqual(fs.readFileSync(path.join(dir, 'assets', 'old.png'), 'utf8'), 'old');
      const none = await del('/api/asset');
      assert.strictEqual(none.status, 404, 'no path is 404, got ' + none.status);
      // The one it wrote: 204 and gone; a second delete is 404.
      const ok = await del('/api/asset?path=' + encodeURIComponent(rel));
      assert.strictEqual(ok.status, 204, 'the uploaded file is deleted, got ' + ok.status + ' ' + ok.body);
      assert.strictEqual(fs.existsSync(path.join(dir, rel)), false, 'the file is gone');
      assert.strictEqual((await del('/api/asset?path=' + encodeURIComponent(rel))).status, 404, 'a second delete is 404');
    } finally {
      srv.close();
    }
    console.log('server: DELETE /api/asset removes only what this process uploaded — OK');
  }

  // v3.17.3 (graphviz worker, R21): the Graphviz preview lays out in a worker
  // thread, so a slow layout does not stall the server's event loop. Before,
  // POST /api/ping waited out the whole layout. The source stays within the
  // route's 1 MB body limit; a few thousand edges already take seconds.
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-gvworker-'));
    const mdPath = path.join(dir, 'g.md');
    fs.writeFileSync(mdPath, '# G\n', 'utf8');
    const srv = await createEditorServer({ files: [mdPath], clientJs: '' });
    try {
      let heavy = 'digraph{';
      for (let i = 0; i < 4000; i++) heavy += 'n' + i + ' -> n' + ((i * 7 + 1) % 4000) + ';';
      heavy += '}';
      // Warm the worker so the timing below is about blocking, not start-up.
      assert.strictEqual((await req(srv.port, 'POST', '/api/preview', { fileId: 0, lang: 'dot', source: 'digraph{a->b}' })).status, 200);
      // The server shares this process with the client, so a blocked server
      // blocks the timers here too: send both together and compare when each
      // one came back. A blocked loop answers the ping only after the layout.
      const t0 = Date.now();
      let slowAt = 0;
      let pingAt = 0;
      const slow = req(srv.port, 'POST', '/api/preview', { fileId: 0, lang: 'dot', source: heavy })
        .then((r) => { slowAt = Date.now() - t0; return r; });
      const ping = await req(srv.port, 'POST', '/api/ping', { fileId: 0 });
      pingAt = Date.now() - t0;
      assert.strictEqual(ping.status, 204);
      const done = await slow;
      assert.strictEqual(done.status, 200, 'the heavy preview still answers');
      assert.ok(slowAt > 500, 'guard: the heavy layout takes a while, took ' + slowAt);
      assert.ok(pingAt < 200 && pingAt < slowAt, 'graphviz worker: /api/ping answers in <200 ms while a heavy preview lays out; ping ' + pingAt + ' ms, preview ' + slowAt + ' ms');
      // An engine error is still 422 with the first line, and the worker survives it.
      const bad = await req(srv.port, 'POST', '/api/preview', { fileId: 0, lang: 'dot', source: 'digraph {' });
      assert.strictEqual(bad.status, 422);
      assert.strictEqual((await req(srv.port, 'POST', '/api/preview', { fileId: 0, lang: 'dot', source: 'digraph{x->y}' })).status, 200);
    } finally {
      srv.close();
    }
    // A worker that goes away mid-request fails that request as a crash, and the next one starts a fresh worker.
    const { createDotPreview } = require('../lib/editor/dot-preview.js');
    const dp = createDotPreview();
    try {
      assert.ok((await dp.render('digraph{a->b}')).startsWith('<svg'));
      const inflight = dp.render(heavy2());
      await new Promise((r) => setTimeout(r, 100));
      dp.close();
      await assert.rejects(inflight, (e) => e.crashed === true);
      assert.ok((await dp.render('digraph{c->d}')).startsWith('<svg'), 'a new worker answers after the old one died');
    } finally {
      dp.close();
    }
    function heavy2() {
      let h = 'digraph{';
      for (let i = 0; i < 4000; i++) h += 'n' + i + ' -> n' + ((i * 7 + 1) % 4000) + ';';
      return h + '}';
    }
    console.log('server: graphviz worker keeps /api/ping responsive and recovers from a dead worker — OK');
  }

  // v3.21.1: the theme choice lives in the settings folder, not in the
  // page's localStorage (whose origin changes with the random port).
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-srv-theme-'));
    const md = path.join(dir, 'doc.md');
    fs.writeFileSync(md, '# T\n\nhello\n');
    const cfg = path.join(dir, 'cfg');
    const plain = await createEditorServer({ files: [md] });
    try {
      const page = (await req(plain.port, 'GET', '/edit/0')).body;
      assert.ok(page.includes("localStorage.getItem('md2doc-theme')"), 'no settings folder: the localStorage boot script stays');
      assert.ok(!page.includes("window.__md2docThemeStore='server'"), 'no settings folder: nothing posts the theme');
      assert.strictEqual((await req(plain.port, 'POST', '/api/theme', { theme: 'dark' })).status, 404);
    } finally { plain.close(); }
    const a = await createEditorServer({ files: [md], configDir: cfg });
    let portA;
    try {
      portA = a.port;
      const light = (await req(a.port, 'GET', '/edit/0')).body;
      assert.ok(/<html lang=/.test(light), 'nothing stored: the page opens light');
      assert.ok(light.includes("window.__md2docThemeStore='server'"), 'the page posts its choice back');
      assert.ok(!light.includes("localStorage.getItem('md2doc-theme')"), 'a stale localStorage value cannot override the stored one');
      assert.strictEqual((await req(a.port, 'POST', '/api/theme', { theme: 'purple' })).status, 400);
      const bare = await new Promise((resolve, reject) => {
        const r = http.request({ host: '127.0.0.1', port: a.port, method: 'POST', path: '/api/theme',
          headers: { 'content-type': 'text/plain', cookie: a.cookie } }, (res) => { res.resume(); resolve(res.statusCode); });
        r.on('error', reject); r.end('{"theme":"dark"}');
      });
      assert.strictEqual(bare, 415, 'a cross-site simple POST cannot set the theme');
      assert.ok(!fs.existsSync(path.join(cfg, 'settings.json')), 'refused writes leave no file');
      assert.strictEqual((await req(a.port, 'POST', '/api/theme', { theme: 'dark' })).status, 200);
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(cfg, 'settings.json'), 'utf8')), { theme: 'dark' });
    } catch (e) { a.close(); throw e; }
    fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify({ theme: 'dark', other: 1 }));
    // Opened while the first one still listens, so the two ports differ.
    const b = await createEditorServer({ files: [md], configDir: cfg });
    a.close();
    try {
      assert.notStrictEqual(b.port, portA, 'a second session listens on another port');
      const dark = (await req(b.port, 'GET', '/edit/0')).body;
      assert.ok(/^<!DOCTYPE html>\n<html data-md2doc-theme="dark" lang=/.test(dark), 'the stored dark is on <html> itself: ' + dark.slice(0, 80));
      assert.strictEqual((await req(b.port, 'POST', '/api/theme', { theme: 'light' })).status, 200);
      assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(cfg, 'settings.json'), 'utf8')), { theme: 'light', other: 1 },
        'other keys in the file are kept');
      assert.ok(/<html lang=/.test((await req(b.port, 'GET', '/edit/0')).body), 'light again');
    } finally { b.close(); }
    fs.writeFileSync(path.join(cfg, 'settings.json'), '{not json');
    const c = await createEditorServer({ files: [md], configDir: cfg });
    try {
      assert.ok(/<html lang=/.test((await req(c.port, 'GET', '/edit/0')).body), 'an unreadable file opens light');
    } finally { c.close(); }
    const settings = require('../lib/editor/settings.js');
    assert.strictEqual(settings.defaultConfigDir({ MD2DOC_CONFIG_DIR: dir }), path.resolve(dir));
    assert.strictEqual(settings.defaultConfigDir({}), path.join(os.homedir(), '.md2doc'));
    console.log('server: the theme choice is stored in the settings folder and written into the page — OK');
  }

  // v3.22.0: how a save lands on disk (writeDocument), and which paths are
  // inside WSL. The in-place way is what /api/save uses for a \\wsl path;
  // here it runs on a local file, which is the same system calls.
  {
    for (const p of ['\\\\wsl.localhost\\Ubuntu\\home\\a.md', '\\\\WSL$\\Ubuntu\\a.md', '//wsl.localhost/Ubuntu/a.md',
      '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\a.md', '\\\\?\\unc\\wsl$\\U\\a.md']) {
      assert.ok(isWslUncPath(p), p);
    }
    for (const p of ['C:\\a.md', '\\\\fileserver\\share\\a.md', 'D:\\wsl.localhost\\a.md', '\\\\wsl.localhostX\\a.md',
      '/home/u/wsl$/a.md', '', null]) {
      assert.ok(!isWslUncPath(p), String(p));
    }
    assert.ok(/Windows cannot follow WSL symlinks/.test(inputNotFoundMessage('\\\\wsl.localhost\\U\\l.md')));
    assert.strictEqual(inputNotFoundMessage('/x/a.md'), 'error: input not found: /x/a.md\n');

    const wdir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-write-'));
    try {
      const f = path.join(wdir, 'note.md');
      fs.writeFileSync(f, 'a long first version of the note\n');
      fs.chmodSync(f, 0o640);
      const ino = fs.statSync(f).ino;
      writeDocument(f, Buffer.from('short\n'), { inPlace: true });
      assert.strictEqual(fs.readFileSync(f, 'utf8'), 'short\n', 'in place: shorter text truncates');
      writeDocument(f, Buffer.from('a longer second version, 中文\n'), { inPlace: true });
      assert.strictEqual(fs.readFileSync(f, 'utf8'), 'a longer second version, 中文\n');
      assert.strictEqual(fs.statSync(f).ino, ino, 'in place: same inode');
      assert.strictEqual(fs.statSync(f).mode & 0o777, 0o640, 'in place: mode kept');
      assert.deepStrictEqual(fs.readdirSync(wdir), ['note.md'], 'in place: the safety copy is removed');
      if (process.platform !== 'win32') {
        writeDocument(f, Buffer.from('renamed\n'));
        assert.strictEqual(fs.readFileSync(f, 'utf8'), 'renamed\n');
        assert.strictEqual(fs.statSync(f).mode & 0o777, 0o640, 'rename: the old mode is copied over (was 0644 before v3.22.0)');
        assert.deepStrictEqual(fs.readdirSync(wdir), ['note.md']);
      }
      // A failed in-place write keeps the safety copy and names it.
      const gone = path.join(wdir, 'missing.md');
      assert.throws(() => writeDocument(gone, Buffer.from('kept\n'), { inPlace: true }),
        (e) => e.message.includes(gone + '.md2doc-tmp'));
      assert.strictEqual(fs.readFileSync(gone + '.md2doc-tmp', 'utf8'), 'kept\n');
    } finally {
      fs.rmSync(wdir, { recursive: true, force: true });
    }
    console.log('server: writeDocument keeps mode (in place and by rename) and isWslUncPath — OK');
  }


  // v3.22.1 (batch 1): a file that is not UTF-8 (Big5 here) is never opened
  // for editing and never written: before, GET decoded it with U+FFFD for every
  // CJK character and the first save wrote those back.
  {
    const bdir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-big5-'));
    const big5 = path.join(bdir, 'big5.md');
    // 「# 中文」 + a paragraph, in Big5: 中 = A4 A4, 文 = A4 E5.
    const bytes = Buffer.concat([Buffer.from('# '), Buffer.from([0xa4, 0xa4, 0xa4, 0xe5]), Buffer.from('\n\ntext\n')]);
    fs.writeFileSync(big5, bytes);
    const utf = path.join(bdir, 'utf.md');
    fs.writeFileSync(utf, '# ok\n');
    const srv = await createEditorServer({ files: [big5, utf], clientJs: '' });
    try {
      const page = await req(srv.port, 'GET', '/edit/0');
      assert.strictEqual(page.status, 422, 'a Big5 file is refused, not opened');
      assert.ok(!page.body.includes('window.__ED__'), 'no editor on the refusal page');
      // #i20 (20B): the owner-approved card.
      assert.ok(page.body.includes('無法編輯 big5.md'), 'the title names the file: ' + page.body.slice(0, 400));
      assert.ok(page.body.includes('這個檔案不是 UTF-8 編碼（可能是 Big5），直接編輯會損毀中文。'), 'the body says why');
      assert.ok(page.body.includes('轉成 UTF-8 並開啟（原檔另存 .bak）') && page.body.includes('>關閉</button>'), 'both buttons');
      const pageNonce = /script-src 'nonce-([^']+)'/.exec(page.headers['content-security-policy'])[1];
      assert.strictEqual((page.body.match(/<script\b/g) || []).length, (page.body.match(new RegExp('<script nonce="' + pageNonce.replace(/[+/=]/g, (c) => '\\' + c) + '"', 'g')) || []).length,
        'every script on the page carries its nonce');
      const mtimeMs = fs.statSync(big5).mtimeMs;
      const save = await req(srv.port, 'POST', '/api/save', { fileId: 0, content: '# 中文\n\ntext\n', baseMtimeMs: mtimeMs });
      assert.strictEqual(save.status, 422, 'a save over a Big5 file is refused: ' + save.body);
      assert.strictEqual(JSON.parse(save.body).error, 'not-utf8');
      assert.ok(fs.readFileSync(big5).equals(bytes), 'the Big5 bytes are unchanged');
      assert.deepStrictEqual(fs.readdirSync(bdir).sort(), ['big5.md', 'utf.md'], 'nothing else was written');
      // A file that turns into Big5 after its page opened it is refused too.
      const u = await req(srv.port, 'GET', '/edit/1');
      assert.strictEqual(u.status, 200);
      fs.writeFileSync(utf, bytes);
      const late = await req(srv.port, 'POST', '/api/save', { fileId: 1, content: '# ok\n', baseMtimeMs: fs.statSync(utf).mtimeMs });
      assert.strictEqual(late.status, 422, 'refused before the mtime compare: ' + late.body);
      assert.ok(fs.readFileSync(utf).equals(bytes));
    } finally {
      srv.close();
      fs.rmSync(bdir, { recursive: true, force: true });
    }
    // The CLI render warns once, on stderr, and still writes the HTML.
    const cdir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-big5cli-'));
    try {
      const src = path.join(cdir, 'b.md');
      fs.writeFileSync(src, bytes);
      const r = require('child_process').spawnSync(process.execPath,
        [path.join(__dirname, '..', 'lib', 'md2doc.js'), src, path.join(cdir, 'b.html')], { encoding: 'utf8' });
      assert.strictEqual(r.status, 0, r.stderr);
      const warns = r.stderr.split('\n').filter((l) => /^\[WARN\] .* is not UTF-8 text/.test(l));
      assert.strictEqual(warns.length, 1, 'one [WARN] line: ' + r.stderr);
    } finally {
      fs.rmSync(cdir, { recursive: true, force: true });
    }
    // #i20 (20B): the conversion. The original goes byte for byte to .bak, the
    // file becomes its UTF-8 text, and the editor then opens it.
    const kdir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-big5conv-'));
    try {
      const f = path.join(kdir, 'spec.md');
      fs.writeFileSync(f, bytes);
      fs.writeFileSync(f + '.bak', 'an older backup\n');
      const other = path.join(kdir, 'other.md');
      const otherBytes = Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x80, 0x0a]); // not UTF-8, not Big5
      fs.writeFileSync(other, otherBytes);
      const srv = await createEditorServer({ files: [f, other], clientJs: '' });
      try {
        const declined = await req(srv.port, 'GET', '/edit/0');
        assert.strictEqual(declined.status, 422);
        assert.ok(fs.readFileSync(f).equals(bytes), 'opening the page writes nothing');
        // Not Big5: no convert button, and the route refuses.
        const op = await req(srv.port, 'GET', '/edit/1');
        assert.ok(op.body.includes('這個檔案不是 UTF-8 編碼，直接編輯會損毀中文。') && !op.body.includes('可能是 Big5'), op.body.slice(0, 600));
        assert.ok(!op.body.includes('轉成 UTF-8'), 'no convert button for a file that is not Big5');
        const no = await req(srv.port, 'POST', '/api/convert-utf8', { fileId: 1 });
        assert.strictEqual(no.status, 422);
        assert.ok(fs.readFileSync(other).equals(otherBytes) && !fs.existsSync(other + '.bak'), 'nothing written for it');
        assert.strictEqual((await req(srv.port, 'POST', '/api/convert-utf8', { fileId: 0 }, { cookie: null })).status, 403, 'token-protected');
        const conv = await req(srv.port, 'POST', '/api/convert-utf8', { fileId: 0 });
        assert.strictEqual(conv.status, 200, conv.body);
        assert.strictEqual(JSON.parse(conv.body).bak, 'spec.md.bak2', 'an existing .bak is never overwritten');
        assert.strictEqual(fs.readFileSync(f + '.bak', 'utf8'), 'an older backup\n');
        assert.ok(fs.readFileSync(f + '.bak2').equals(bytes), 'the .bak2 holds the original bytes');
        assert.strictEqual(fs.readFileSync(f, 'utf8'), '# 中文\n\ntext\n', 'the file is the Big5 text in UTF-8');
        assert.strictEqual((await req(srv.port, 'POST', '/api/convert-utf8', { fileId: 0 })).status, 409, 'already UTF-8');
        const opened = await req(srv.port, 'GET', '/edit/0');
        assert.strictEqual(opened.status, 200);
        assert.ok(opened.body.includes('window.__ED__') && opened.body.includes('"fileName":"spec.md"'), 'the editor opens it');
      } finally { srv.close(); }
      // 「關閉」: nothing written, and the session ends when no tab of it is open.
      fs.writeFileSync(f, bytes);
      const before = fs.readdirSync(kdir).sort();
      const one = await createEditorServer({ files: [f], clientJs: '' });
      const ended = new Promise((resolve) => one.server.once('md2doc-auto-close', resolve));
      const c = await req(one.port, 'POST', '/api/close-session', {});
      assert.deepStrictEqual(JSON.parse(c.body), { closing: true });
      assert.strictEqual(await ended, 'closed');
      assert.ok(fs.readFileSync(f).equals(bytes));
      assert.deepStrictEqual(fs.readdirSync(kdir).sort(), before, 'nothing written when declined');
    } finally {
      fs.rmSync(kdir, { recursive: true, force: true });
    }
    console.log('server: a non-UTF-8 (Big5) file is refused on open and on save, bytes unchanged; the CLI warns; 20B converts with a .bak — OK');
  }

  // v3.22.1 (batch 1): the session token. Any local process could find the
  // port; now nothing answers without the cookie the launched URL hands out.
  {
    const tdir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-token-'));
    const md = path.join(tdir, 'doc.md');
    fs.writeFileSync(md, '# T\n\nbody\n');
    const srv = await createEditorServer({ files: [md], clientJs: '' });
    const other = await createEditorServer({ files: [md], clientJs: '' });
    try {
      const launched = new URL(srv.urlFor(md));
      assert.strictEqual(launched.pathname, '/edit/0');
      const token = launched.searchParams.get('t');
      assert.ok(/^[0-9a-f]{48}$/.test(token), 'the launched URL carries the token: ' + launched.href);
      assert.strictEqual(srv.pageUrlFor(md), 'http://127.0.0.1:' + srv.port + '/edit/0');
      // No cookie: every route is 403, and nothing leaks.
      const mtimeMs = fs.statSync(md).mtimeMs;
      const none = { cookie: null };
      const page = await req(srv.port, 'GET', '/edit/0', null, none);
      assert.strictEqual(page.status, 403);
      assert.ok(page.body.includes('這個編輯頁需要用 md2doc 開啟時的連結。請從 md2doc 重新開啟檔案。'), 'the 403 page: ' + page.body.slice(-300));
      assert.ok(!page.body.includes('window.__ED__') && !page.body.includes(String(mtimeMs)), 'no page, no mtime');
      for (const [m, p, b] of [['POST', '/api/save', { fileId: 0, content: 'pwned\n', baseMtimeMs: 1 }],
        ['POST', '/api/save', { fileId: 0, content: 'pwned\n', baseMtimeMs: mtimeMs }],
        ['POST', '/api/render', { fileId: 0, content: 'x' }], ['POST', '/api/ping', { fileId: 0 }],
        ['POST', '/api/asset', { fileId: 0, data: 'AA==', mime: 'image/png' }], ['POST', '/api/save-conflict', { fileId: 0, content: 'x' }],
        ['POST', '/api/preview', { fileId: 0, lang: 'dot', source: 'digraph{a}' }], ['GET', '/api/lib/mermaid.js'],
        ['GET', '/api/alive?fileId=0&clientId=x'], ['DELETE', '/api/asset?path=a.png'], ['GET', '/nothing']]) {
        const r = await req(srv.port, m, p, b, none);
        assert.strictEqual(r.status, 403, m + ' ' + p + ' without the cookie: ' + r.status);
        assert.ok(!r.body.includes(String(mtimeMs)) && r.headers['x-md2doc-mtime'] === undefined, m + ' ' + p + ' leaks no mtime');
      }
      assert.strictEqual(fs.readFileSync(md, 'utf8'), '# T\n\nbody\n', 'nothing was saved');
      // A wrong cookie, and the right token under another server's cookie name.
      assert.strictEqual((await req(srv.port, 'GET', '/edit/0', null, { cookie: 'md2doc-' + srv.port + '=' + 'f'.repeat(48) })).status, 403);
      assert.strictEqual((await req(srv.port, 'GET', '/edit/0', null, { cookie: other.cookie })).status, 403, "another session's cookie");
      assert.strictEqual((await req(srv.port, 'GET', '/edit/0', null, { cookie: 'md2doc-' + other.port + '=' + token })).status, 403);
      // The exchange: ?t= → 302 to the clean URL with the cookie.
      const bad = await req(srv.port, 'GET', '/edit/0?t=' + 'f'.repeat(48), null, none);
      assert.strictEqual(bad.status, 403);
      assert.strictEqual(bad.headers['set-cookie'], undefined, 'a wrong token gets no cookie');
      const ex = await req(srv.port, 'GET', launched.pathname + launched.search, null, none);
      assert.strictEqual(ex.status, 302);
      assert.strictEqual(ex.headers.location, '/edit/0', 'redirect to the clean URL');
      const setCookie = ex.headers['set-cookie'][0];
      assert.ok(/^md2doc-\d+=[0-9a-f]{48}; HttpOnly; SameSite=Strict; Path=\/$/.test(setCookie), setCookie);
      const cookie = setCookie.split(';')[0];
      assert.strictEqual(cookie, srv.cookie);
      const ok = await req(srv.port, 'GET', '/edit/0', null, { cookie });
      assert.strictEqual(ok.status, 200);
      const ed = JSON.parse(/window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(ok.body)[1].replace(/\\u003c/g, '<'));
      // With the cookie (a 409 still hands back the mtime to its own page).
      const stale = await req(srv.port, 'POST', '/api/save', { fileId: 0, content: 'x\n', baseMtimeMs: 1 }, { cookie });
      assert.strictEqual(stale.status, 409);
      const saved = await req(srv.port, 'POST', '/api/save', { fileId: 0, content: '# T\n\nnew\n', baseMtimeMs: ed.mtimeMs }, { cookie });
      assert.strictEqual(saved.status, 200, saved.body);
      assert.strictEqual(fs.readFileSync(md, 'utf8'), '# T\n\nnew\n');
      // The other headers a non-browser client might try.
      assert.strictEqual((await req(srv.port, 'GET', '/edit/0', null, { cookie: 'x=1; ' + cookie + '; y=2' })).status, 200, 'among other cookies');
    } finally {
      srv.close();
      other.close();
      fs.rmSync(tdir, { recursive: true, force: true });
    }
    console.log('server: every route needs the session token (403 without, 302 + HttpOnly SameSite=Strict cookie, 200 with) — OK');
  }

  // v3.22.1 (batch 1): the edit page's CSP. Only md2doc's own scripts carry the
  // nonce; the document's raw HTML (a <script>, an onerror) never does.
  {
    const cdir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-csp-'));
    const md = path.join(cdir, 'evil.md');
    fs.writeFileSync(md, '# Evil </main>\n\n<img src="x" onerror="fetch(\'/api/save\')">\n\n<script>window.pwned = 1</script>\n\n' +
      'text `<script>` and </main>\n\n</main>\n</div>\n\n<!-- WaveDrom -->\n<script>window.pwned2 = 1</script>\n\n```wavedrom\n{signal:[{name:"a",wave:"01"}]}\n```\n\n```mermaid\ngraph TD; a-->b;\n```\n');
    const srv = await createEditorServer({ files: [md], clientJs: '/*client*/', configDir: cdir });
    try {
      const page = await req(srv.port, 'GET', '/edit/0');
      assert.strictEqual(page.status, 200);
      const csp = page.headers['content-security-policy'];
      const m = /^script-src 'nonce-([A-Za-z0-9+/=]+)' 'strict-dynamic'; img-src data: blob: https: http:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'$/.exec(csp || '');
      assert.ok(m, 'CSP: ' + csp);
      assert.ok(!/unsafe-inline|unsafe-eval/.test(csp));
      const nonce = m[1];
      const body = page.body;
      const open = body.indexOf('\n<main class="content">\n');
      const close = body.lastIndexOf('</main>\n</div>\n\n<!-- WaveDrom -->');
      assert.ok(open > 0 && close > open);
      // Tags as the browser's tokenizer sees them (script and style bodies skipped).
      const tags = [];
      const lower = body.toLowerCase();
      for (let i = 0; ;) {
        const lt = lower.indexOf('<script', i);
        if (lt === -1) break;
        const gt = lower.indexOf('>', lt);
        tags.push({ at: lt, tag: body.slice(lt, gt + 1) });
        i = lower.indexOf('</script', gt);
        if (i === -1) break;
      }
      const inside = tags.filter((t) => t.at > open && t.at < close);
      const outside = tags.filter((t) => t.at < open || t.at > close);
      assert.ok(outside.length >= 30, 'md2doc puts its own scripts on the page: ' + outside.length);
      for (const t of outside) assert.ok(t.tag.startsWith('<script nonce="' + nonce + '"'), 'own script nonced: ' + t.tag);
      assert.strictEqual(inside.filter((t) => t.tag === '<script>').length, 2, "the document's raw <script>s are there (one after a fake end of content), without a nonce");
      for (const t of inside) assert.ok(!/nonce/.test(t.tag), 'document script never nonced: ' + t.tag);
      assert.strictEqual(body.split('nonce="').length - 1, outside.length, 'no nonce anywhere else (an engine body is untouched)');
      // A second load gets a fresh nonce.
      const again = await req(srv.port, 'GET', '/edit/0');
      assert.notStrictEqual(/'nonce-([^']+)'/.exec(again.headers['content-security-policy'])[1], nonce);
      // The theme the settings folder stores keeps working (its script is nonced too).
      assert.ok(body.includes('<script nonce="' + nonce + '">window.__md2docThemeStore=\'server\';</script>'));
      // v3.31.0: an image fetch (a document's <img> aimed at this server) is
      // 404 before any route, with the session cookie; a script fetch is not.
      const asImage = await req(srv.port, 'GET', '/api/lib/katex.js', null, { headers: { 'sec-fetch-dest': 'image' } });
      assert.strictEqual(asImage.status, 404, 'image fetch refused');
      const asScript = await req(srv.port, 'GET', '/api/lib/katex.js', null, { headers: { 'sec-fetch-dest': 'script' } });
      assert.strictEqual(asScript.status, 200, 'script fetch served');
      const pageAsImage = await req(srv.port, 'GET', '/edit/0', null, { headers: { 'sec-fetch-dest': 'image' } });
      assert.strictEqual(pageAsImage.status, 404, 'the page itself is no image either');
    } finally {
      srv.close();
      fs.rmSync(cdir, { recursive: true, force: true });
    }
    // Fails closed: without the anchors nothing is nonced.
    assert.strictEqual(nonceOwnScripts('<script>a</script>', 'N', 'edit'), '<script>a</script>');
    const own = nonceOwnScripts('<head><script>var s = "<script>";</script><style>/* <script> */</style><!-- <script> --></head>' +
      '\n<main class="content">\n<script>doc</script></main>\n</div>\n\n<!-- WaveDrom -->\n<script type="x">y</script>', 'N', 'edit');
    assert.strictEqual(own, '<head><script nonce="N">var s = "<script>";</script><style>/* <script> */</style><!-- <script> --></head>' +
      '\n<main class="content">\n<script>doc</script></main>\n</div>\n\n<!-- WaveDrom -->\n<script nonce="N" type="x">y</script>');
    console.log("server: the edit page's CSP nonces md2doc's scripts only, never the document's — OK");
  }

  // v3.22.1 (batch 1): writeDocument writes through a symlink, refuses a
  // read-only file, keeps hard links joined, and fsyncs the copy and the folder.
  {
    const wdir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-write2-'));
    try {
      if (process.platform !== 'win32') {
        // Symlink: the link stays a link, the target gets the text.
        fs.mkdirSync(path.join(wdir, 'real'));
        const real = path.join(wdir, 'real', 'note.md');
        fs.writeFileSync(real, 'old\n');
        const link = path.join(wdir, 'link.md');
        fs.symlinkSync(real, link);
        const wrote = writeDocument(link, Buffer.from('new through the link\n'));
        assert.strictEqual(wrote, fs.realpathSync(real));
        assert.ok(fs.lstatSync(link).isSymbolicLink(), 'the link is still a link');
        assert.strictEqual(fs.readFileSync(real, 'utf8'), 'new through the link\n', 'the target has the new text');
        assert.deepStrictEqual(fs.readdirSync(wdir).sort(), ['link.md', 'real']);
        assert.deepStrictEqual(fs.readdirSync(path.join(wdir, 'real')), ['note.md'], 'the copy went beside the target and is gone');
        // The same through the server.
        const srv = await createEditorServer({ files: [link], clientJs: '' });
        try {
          const page = await req(srv.port, 'GET', '/edit/0');
          const ed = JSON.parse(/window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(page.body)[1].replace(/\\u003c/g, '<'));
          const r = await req(srv.port, 'POST', '/api/save', { fileId: 0, content: 'saved via server\n', baseMtimeMs: ed.mtimeMs });
          assert.strictEqual(r.status, 200, r.body);
          assert.ok(fs.lstatSync(link).isSymbolicLink());
          assert.strictEqual(fs.readFileSync(real, 'utf8'), 'saved via server\n');
        } finally { srv.close(); }

        // Hard link: both names keep showing the same text.
        const h1 = path.join(wdir, 'h1.md');
        const h2 = path.join(wdir, 'h2.md');
        fs.writeFileSync(h1, 'one\n');
        fs.linkSync(h1, h2);
        writeDocument(h1, Buffer.from('two, shorter? no, longer\n'));
        assert.strictEqual(fs.readFileSync(h2, 'utf8'), 'two, shorter? no, longer\n', 'the other name sees the save');
        assert.strictEqual(fs.statSync(h1).ino, fs.statSync(h2).ino);
        assert.strictEqual(fs.statSync(h1).nlink, 2);
        assert.ok(!fs.existsSync(h1 + '.md2doc-tmp'));
      }

      // Read-only: refused, nothing written.
      const ro = path.join(wdir, 'ro.md');
      fs.writeFileSync(ro, 'keep me\n');
      fs.chmodSync(ro, 0o444);
      assert.throws(() => writeDocument(ro, Buffer.from('overwritten\n')), (e) => e.code === 'EREADONLY');
      assert.strictEqual(fs.readFileSync(ro, 'utf8'), 'keep me\n');
      assert.ok(!fs.existsSync(ro + '.md2doc-tmp'), 'no copy left for a refused save');
      const srv = await createEditorServer({ files: [ro], clientJs: '' });
      try {
        const page = await req(srv.port, 'GET', '/edit/0');
        const ed = JSON.parse(/window\.__ED__ = (\{[\s\S]*?\})<\/script>/.exec(page.body)[1].replace(/\\u003c/g, '<'));
        const r = await req(srv.port, 'POST', '/api/save', { fileId: 0, content: 'overwritten\n', baseMtimeMs: ed.mtimeMs });
        assert.strictEqual(r.status, 403, r.body);
        assert.strictEqual(JSON.parse(r.body).error, 'read-only');
        assert.strictEqual(fs.readFileSync(ro, 'utf8'), 'keep me\n');
      } finally { srv.close(); }
      fs.chmodSync(ro, 0o644);

      // fsync: the copy before the rename, and (POSIX) the folder after it.
      const f = path.join(wdir, 'sync.md');
      fs.writeFileSync(f, 'a\n');
      const realFsync = fs.fsyncSync;
      const synced = [];
      fs.fsyncSync = function (fd) {
        synced.push(fs.fstatSync(fd).isDirectory() ? 'dir' : 'file');
        return realFsync.apply(this, arguments);
      };
      try {
        writeDocument(f, Buffer.from('b\n'));
      } finally {
        fs.fsyncSync = realFsync;
      }
      assert.deepStrictEqual(synced, process.platform === 'win32' ? ['file'] : ['file', 'dir'], 'fsync calls: ' + synced);
      assert.strictEqual(fs.readFileSync(f, 'utf8'), 'b\n');
    } finally {
      fs.rmSync(wdir, { recursive: true, force: true });
    }
    console.log('server: writeDocument follows a symlink, refuses read-only (403), keeps hard links, fsyncs — OK');
  }

  // v3.22.1 (batch 1): "keep my version" after a conflict, as a file beside the
  // document. The page's control waits for the owner's preview; the route is here.
  {
    const when = new Date(2026, 11, 16, 9, 5);
    assert.strictEqual(conflictCopyName('/d/notes.md', when, () => false), 'notes.conflict-20261216-0905.md');
    assert.strictEqual(conflictCopyName('/d/README.markdown', when, () => false), 'README.conflict-20261216-0905.md');
    assert.strictEqual(conflictCopyName('/d/a.md', when, (n) => n === 'a.conflict-20261216-0905.md'), 'a.conflict-20261216-0905-2.md');
    const kdir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-conflict-'));
    try {
      const md = path.join(kdir, 'doc.md');
      fs.writeFileSync(md, 'disk version\n');
      assert.strictEqual(writeConflictCopy(md, Buffer.from('x'), when), 'doc.conflict-20261216-0905.md');
      assert.strictEqual(writeConflictCopy(md, Buffer.from('y'), when), 'doc.conflict-20261216-0905-2.md', 'never overwrites');
      const srv = await createEditorServer({ files: [md], clientJs: '' });
      try {
        const r = await req(srv.port, 'POST', '/api/save-conflict', { fileId: 0, content: 'my version, 中文\n' });
        assert.strictEqual(r.status, 200, r.body);
        const name = JSON.parse(r.body).name;
        assert.ok(/^doc\.conflict-\d{8}-\d{4}(-\d+)?\.md$/.test(name), name);
        assert.strictEqual(fs.readFileSync(path.join(kdir, name), 'utf8'), 'my version, 中文\n');
        assert.strictEqual(fs.readFileSync(md, 'utf8'), 'disk version\n', 'the document is untouched');
        assert.strictEqual((await req(srv.port, 'POST', '/api/save-conflict', { fileId: 'length', content: 'x' })).status, 400);
        // A document that starts with a byte order mark: its conflict copy does too.
        const was = fs.readFileSync(md);
        fs.writeFileSync(md, '\uFEFF# D\n', 'utf8');
        const marked = await req(srv.port, 'POST', '/api/save-conflict', { fileId: 0, content: '# D2\n' });
        assert.strictEqual(fs.readFileSync(path.join(kdir, JSON.parse(marked.body).name), 'utf8'), '\uFEFF# D2\n');
        fs.writeFileSync(md, was);
        assert.strictEqual((await req(srv.port, 'POST', '/api/save-conflict', { fileId: 0 })).status, 400);
        assert.strictEqual((await req(srv.port, 'POST', '/api/save-conflict', { fileId: 0, content: 'x' }, { cookie: null })).status, 403);
        const before = fs.readdirSync(kdir).length;
        const bare = await new Promise((resolve, reject) => {
          const q = http.request({ host: '127.0.0.1', port: srv.port, method: 'POST', path: '/api/save-conflict',
            headers: { 'content-type': 'text/plain', cookie: srv.cookie } }, (res) => { res.resume(); resolve(res.statusCode); });
          q.on('error', reject); q.end('{"fileId":0,"content":"x"}');
        });
        assert.strictEqual(bare, 415, 'a cross-site simple POST cannot write one');
        assert.strictEqual(fs.readdirSync(kdir).length, before);
      } finally { srv.close(); }
    } finally {
      fs.rmSync(kdir, { recursive: true, force: true });
    }
    console.log('server: POST /api/save-conflict writes <name>.conflict-<stamp>.md beside the document only — OK');
  }

  // v3.26.0: POST /api/export (the edit page's 匯出) and /api/export-open.
  {
    const { spawnSync } = require('child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-srv-export-'));
    const md = path.join(dir, 'spec.md');
    fs.writeFileSync(md, '# Saved Title\n\nsaved text\n');
    // Not the saved text: an export prints what the page posts.
    const text = '# 匯出規格\n\n**版本:** 1.4\n\n## One\n\nalpha\n\n## Two\n\nbeta\n\n## Three\n\ngamma\n';
    const opened = [];
    let copyMode = 'ok';
    const hooks = {
      copyFile: (a, b) => {
        if (copyMode === 'busy') { const e = new Error('EBUSY: resource busy or locked, copyfile'); e.code = 'EBUSY'; throw e; }
        if (copyMode === 'eacces') { const e = new Error('EACCES: permission denied, copyfile'); e.code = 'EACCES'; throw e; }
        fs.copyFileSync(a, b);
      },
      tempRoot: path.join(dir, 'tmproot'),
      openFile: (f) => opened.push(['file', f]),
      reveal: (f) => opened.push(['folder', f]),
    };
    const srv = await createEditorServer({ files: [md], clientJs: '', exportHooks: hooks });
    try {
      // PDF: a real PDF beside the .md, with as many pages as pdfinfo says.
      const t0 = Date.now();
      const pending = req(srv.port, 'POST', '/api/export', { fileId: 0, format: 'pdf', text });
      // The child process does the work: the server keeps answering.
      const pingStart = Date.now();
      const ping = await req(srv.port, 'POST', '/api/ping', {});
      const pingMs = Date.now() - pingStart;
      const r = await pending;
      assert.strictEqual(r.status, 200, 'export pdf: 200, got ' + r.status + ' ' + r.body);
      const j = JSON.parse(r.body);
      assert.deepStrictEqual({ name: j.name, path: j.path, temp: j.temp },
        { name: 'spec.pdf', path: path.join(dir, 'spec.pdf'), temp: false }, 'export pdf: answers the file beside the .md');
      const pdf = fs.readFileSync(path.join(dir, 'spec.pdf'));
      assert.strictEqual(pdf.slice(0, 5).toString('latin1'), '%PDF-', 'export pdf: a PDF');
      const info = spawnSync('pdfinfo', [path.join(dir, 'spec.pdf')], { encoding: 'utf8' });
      assert.strictEqual(info.status, 0, 'pdfinfo runs (poppler-utils): ' + info.stderr);
      assert.ok(/^Pages:\s+2$/m.test(info.stdout), 'export pdf: 2 pages (contents + body): ' + info.stdout);
      assert.ok(/^Title:\s+匯出規格$/m.test(info.stdout), 'export pdf: the posted text, not the saved one: ' + info.stdout);
      // The CLI's printPdf(): tagged, with a document outline (test/cli-pdf.test.js reads both in full).
      assert.ok(/^Tagged:\s+yes$/m.test(info.stdout), 'export pdf: a tagged PDF: ' + info.stdout);
      assert.ok(/\/Type \/Outlines\b/.test(pdf.toString('latin1')) && pdf.toString('latin1').includes('/StructTreeRoot'),
        'export pdf: a document outline and a structure tree');
      assert.ok(ping.status < 300 && pingMs < Date.now() - t0, 'the server answers while the PDF prints (ping ' + pingMs + ' ms)');
      assert.strictEqual(fs.readFileSync(md, 'utf8'), '# Saved Title\n\nsaved text\n', 'an export never saves');
      // HTML: the very bytes the CLI writes for the same text.
      const h = await req(srv.port, 'POST', '/api/export', { fileId: 0, format: 'html', text });
      assert.strictEqual(h.status, 200, 'export html: 200 ' + h.body);
      const cliDir = path.join(dir, 'cli');
      fs.mkdirSync(cliDir);
      fs.writeFileSync(path.join(cliDir, 'spec.md'), text);
      const cli = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'md2doc.js'), path.join(cliDir, 'spec.md'),
        '--out', path.join(cliDir, 'spec.html'), '--no-open'], { encoding: 'utf8' });
      assert.strictEqual(cli.status, 0, cli.stderr);
      // The page's own file path is not in the HTML, so the two are equal
      // byte for byte although the sources sit in different folders.
      assert.ok(fs.readFileSync(path.join(dir, 'spec.html')).equals(fs.readFileSync(path.join(cliDir, 'spec.html'))),
        'export html: the same file the CLI writes for the same text');
      // 開啟 / 開啟資料夾: only an id this server answered.
      assert.strictEqual((await req(srv.port, 'POST', '/api/export-open', { id: j.id, what: 'file' })).status, 200);
      assert.strictEqual((await req(srv.port, 'POST', '/api/export-open', { id: j.id, what: 'folder' })).status, 200);
      assert.deepStrictEqual(opened, [['file', path.join(dir, 'spec.pdf')], ['folder', path.join(dir, 'spec.pdf')]], 'open file, reveal folder');
      assert.strictEqual((await req(srv.port, 'POST', '/api/export-open', { id: 'x999', what: 'file' })).status, 404, 'unknown id: 404');
      assert.strictEqual((await req(srv.port, 'POST', '/api/export-open', { id: j.id, what: 'run' })).status, 400, 'bad what: 400');
      assert.strictEqual(opened.length, 2, 'nothing else was opened');
      // A cross-site simple POST (no JSON content type) never reaches either route.
      for (const p of ['/api/export', '/api/export-open']) {
        const bad = await new Promise((resolve, reject) => {
          const rq = http.request({ host: '127.0.0.1', port: srv.port, method: 'POST', path: p,
            headers: { 'content-type': 'text/plain', cookie: sessionCookieFor(srv.port) } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
          rq.on('error', reject); rq.end(JSON.stringify({ fileId: 0, format: 'html', text: 'x', id: j.id, what: 'file' }));
        });
        assert.strictEqual(bad, 415, p + ': a non-JSON POST is refused');
      }
      assert.strictEqual(opened.length, 2, 'the refused open opened nothing');
      // Without the session cookie (batch 1's token), neither route does anything.
      for (const [p, body] of [['/api/export', { fileId: 0, format: 'html', text: '# no token\n' }], ['/api/export-open', { id: j.id, what: 'file' }]]) {
        const before = fs.readFileSync(path.join(dir, 'spec.html'));
        const r403 = await req(srv.port, 'POST', p, body, { cookie: null });
        assert.strictEqual(r403.status, 403, p + ' without the session cookie: 403, got ' + r403.status);
        const wrong = await req(srv.port, 'POST', p, body, { cookie: 'md2doc-' + srv.port + '=' + '0'.repeat(48) });
        assert.strictEqual(wrong.status, 403, p + ' with a wrong token: 403');
        assert.ok(fs.readFileSync(path.join(dir, 'spec.html')).equals(before), p + ': nothing written');
      }
      assert.strictEqual(opened.length, 2, 'the refused opens opened nothing');
      // Bad input.
      assert.strictEqual((await req(srv.port, 'POST', '/api/export', { fileId: 0, format: 'docx', text })).status, 400);
      assert.strictEqual((await req(srv.port, 'POST', '/api/export', { fileId: 5, format: 'pdf', text })).status, 400);
      assert.strictEqual((await req(srv.port, 'POST', '/api/export', { fileId: 0, format: 'pdf' })).status, 400);
      // The file is open in a PDF reader (EBUSY): 409 busy, the old file kept.
      const before = fs.readFileSync(path.join(dir, 'spec.html'));
      copyMode = 'busy';
      const busy = await req(srv.port, 'POST', '/api/export', { fileId: 0, format: 'html', text: '# changed\n' });
      assert.strictEqual(busy.status, 409, 'busy: 409 ' + busy.body);
      assert.deepStrictEqual(JSON.parse(busy.body).error, 'busy');
      assert.strictEqual(JSON.parse(busy.body).name, 'spec.html');
      assert.ok(fs.readFileSync(path.join(dir, 'spec.html')).equals(before), 'busy: the file on disk is untouched');
      // A folder that cannot be written: 403 unwritable; then temp: true.
      copyMode = 'eacces';
      const ro = await req(srv.port, 'POST', '/api/export', { fileId: 0, format: 'html', text: '# changed\n' });
      assert.strictEqual(ro.status, 403, 'unwritable: 403 ' + ro.body);
      assert.strictEqual(JSON.parse(ro.body).error, 'unwritable');
      copyMode = 'ok';
      const tmp = await req(srv.port, 'POST', '/api/export', { fileId: 0, format: 'html', text: '# changed\n', temp: true });
      assert.strictEqual(tmp.status, 200, 'temp: 200 ' + tmp.body);
      const tj = JSON.parse(tmp.body);
      assert.deepStrictEqual({ temp: tj.temp, path: tj.path }, { temp: true, path: path.join(dir, 'tmproot', 'md2doc-export', 'spec.html') });
      assert.ok(fs.readFileSync(tj.path, 'utf8').includes('<title>changed</title>'), 'temp: the export is there');
    } finally {
      srv.close();
    }
    // No browser for the PDF: 503 no-browser, nothing written.
    const nob = await createEditorServer({ files: [md], clientJs: '', exportHooks: {
      spawnChild: (args, o) => require('child_process').spawn(process.execPath, args,
        Object.assign({}, o, { env: Object.assign({}, process.env, { PUPPETEER_EXECUTABLE_PATH: path.join(dir, 'no-such-browser') }) })),
    } });
    try {
      fs.rmSync(path.join(dir, 'spec.pdf'));
      const r = await req(nob.port, 'POST', '/api/export', { fileId: 0, format: 'pdf', text });
      assert.strictEqual(r.status, 503, 'no browser: 503 ' + r.body);
      assert.strictEqual(JSON.parse(r.body).error, 'no-browser');
      assert.ok(!fs.existsSync(path.join(dir, 'spec.pdf')), 'no browser: no PDF written');
    } finally {
      nob.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
    // The classification itself, both platforms.
    const { classifyWriteError, exportTarget, stemOf } = require('../lib/editor/export.js');
    const e = (code) => Object.assign(new Error(code), { code });
    assert.strictEqual(classifyWriteError(e('EBUSY')), 'busy');
    assert.strictEqual(classifyWriteError(e('EPERM'), { platform: 'win32', dstExists: true }), 'busy', 'Windows: EPERM on an existing file is a reader holding it');
    assert.strictEqual(classifyWriteError(e('EACCES'), { platform: 'win32', dstExists: true }), 'busy');
    assert.strictEqual(classifyWriteError(e('EPERM'), { platform: 'win32', dstExists: false }), 'unwritable');
    assert.strictEqual(classifyWriteError(e('EACCES'), { platform: 'linux', dstExists: true }), 'unwritable');
    assert.strictEqual(classifyWriteError(e('EROFS')), 'unwritable');
    assert.strictEqual(classifyWriteError(e('EIO')), null);
    assert.strictEqual(stemOf('/a/My Spec.MD'), 'My Spec');
    assert.strictEqual(stemOf('/a/notes.markdown'), 'notes');
    assert.strictEqual(exportTarget(path.join('/a', 'b.md'), 'pdf').path, path.join('/a', 'b.pdf'));
    console.log('server: /api/export writes PDF / HTML beside the .md off the event loop, busy / unwritable / no-browser, temp, export-open — OK');
  }

  console.log('editor-server.test.js OK');
})().catch((e) => { console.error(e); process.exit(1); });
