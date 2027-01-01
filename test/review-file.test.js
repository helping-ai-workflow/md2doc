'use strict';
// The edit server's side of review comments (lib/editor/review-file.js, POST /api/review).
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const review = require('../lib/review.js');
const { answer } = require('../lib/editor/review-file.js');
const { createEditorServer, sessionCookieFor } = require('../lib/editor/server.js');

const MD = '---\nversion: v1.3\n---\n\n# 傳送器\n\n同步重置，低電位有效。\n';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-review-'));
const md = path.join(dir, 'uart.md');
const json = path.join(dir, 'uart.comments.json');
const copy = path.join(dir, 'uart（審閱版）.html');
fs.writeFileSync(md, MD);
const COMMENT = (o) => Object.assign({ id: 'c-1', review: 'r', by: 'p-1', author: '審閱者甲', date: '2027-01-02T00:00:00.000Z', quote: '同步重置', text: '幾個週期？', suggest: '同步重置（2 個週期）', status: 'open',
  place: { key: '同步重置', before: '傳送器', after: '，低電位有效。', nth: 0, of: 1 } }, o);
const block = (v) => 'id="md2doc-review-data">' + review.scriptJson(v) + '</script>';
const disk = () => JSON.parse(fs.readFileSync(json, 'utf8'));
let passed = 0;
const ok = (name) => { passed++; console.log('ok   ' + name); };

// The limit itself is 64 MB; the same rules with a small one.
async function sizes() {
  const own = path.join(dir, 'big.md');
  const file = path.join(dir, 'big.comments.json');
  const written = [];
  const ask = (body, max) => answer({ docPath: own, body, max, write: (f, bytes) => { fs.writeFileSync(f, bytes); written.push(bytes.length); }, runExport: async (finish) => ({ html: finish(fs.readFileSync(copy, 'utf8')) }) });
  const code = (p) => p.then(() => null, (e) => e.error);
  const text = (i) => '# 第 ' + i + ' 版\n\n' + '內容'.repeat(1000) + '\n';
  for (let i = 1; i <= 6; i++) await ask({ do: 'export', text: text(i) }, 20000);
  const kept = JSON.parse(fs.readFileSync(file, 'utf8')).reviews.map((x) => x.source);
  assert.ok(Math.max(...written) <= 20000 && kept.length > 1 && kept.length < 6, 'kept ' + kept.length);
  assert.deepStrictEqual(kept, [1, 2, 3, 4, 5, 6].map(text).slice(-kept.length), 'the oldest went');
  assert.strictEqual((await ask({ do: 'view', text: '' }, 20000)).comments.length, 0, 'and it is read again');
  const was = fs.readFileSync(file, 'utf8');
  assert.strictEqual(await code(ask({ do: 'export', text: '長'.repeat(20000) }, 20000)), 'full');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), was);
  const gone = [{ id: 'c-9', by: 'p-1', date: '2027-01-05T00:00:00.000Z' }];
  const back = await ask({ do: 'import', text: '', copy: block({ version: 1, name: 'big', review: { id: 'r-z' }, comments: [], removed: gone }) }, 20000);
  assert.deepStrictEqual([back.noted, JSON.parse(fs.readFileSync(file, 'utf8')).removed], [1, gone], 'a deletion is kept though the comment never came');
  assert.strictEqual(await code(ask({ do: 'view', text: '' }, 5000)), 'too large', 'not damaged');
  assert.strictEqual(await code(ask({ do: 'act', text: '', acts: [] }, 5000)), 'too large');
  fs.unlinkSync(file);
  ok('a file about to grow too large loses its oldest texts; one that is too large is told of as that');
}

(async () => {
  const srv = await createEditorServer({ files: [md], clientJs: '' });
  const at = new URL(srv.urlFor(md));
  const post = (body, headers) => new Promise((resolve, reject) => {
    const req = http.request({ host: at.hostname, port: at.port, path: '/api/review', method: 'POST',
      headers: Object.assign({ 'content-type': 'application/json', cookie: cookie() }, headers) }, (res) => {
      let s = '';
      res.on('data', (c) => { s += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: s ? JSON.parse(s) : null }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(Object.assign({ fileId: 0, text: MD }, body)));
  });
  const cookie = () => String(sessionCookieFor(Number(at.port)));

  assert.deepStrictEqual((await post({ do: 'view' })).body, { comments: [] });
  assert.ok(!fs.existsSync(json), 'looking makes no file');
  ok('looking at a document with no comments makes no file');

  assert.ok((await post({ do: 'view' }, { cookie: '' })).status >= 400);
  assert.strictEqual((await post({ do: 'view' }, { 'content-type': 'text/plain' })).status, 415);
  assert.strictEqual((await post({ do: 'view', fileId: 7 })).status, 400);
  assert.strictEqual((await post({ do: 'else' })).status, 400);
  ok('the session, the type of the request and the document are asked for');

  let r = await post({ do: 'export' });
  assert.deepStrictEqual([r.status, r.body.name], [200, 'uart（審閱版）.html'], JSON.stringify(r.body));
  assert.deepStrictEqual(disk().reviews.map((x) => [x.label, x.source]), [['v1.3', MD]]);
  const html = fs.readFileSync(copy, 'utf8');
  for (const secret of [dir, os.hostname(), os.userInfo().username + '@']) assert.ok(!html.includes(secret), 'nothing of this computer is in it: ' + secret);
  const sent = review.readCopy(html).data;
  assert.deepStrictEqual([sent.name, sent.review.label, sent.comments], ['uart', 'v1.3', []]);
  ok('匯出審閱版 writes the copy and the file of comments beside the document');
  await sizes();

  const back = { version: 1, name: 'uart', review: sent.review, comments: [COMMENT({ review: sent.review.id })] };
  r = await post({ do: 'import', copy: block(back) });
  assert.deepStrictEqual([r.body.added, r.body.changed, r.body.same], [1, 0, 0]);
  assert.deepStrictEqual(r.body.comments.map((c) => [c.author, c.canApply, c.line]), [['審閱者甲', true, 6]]);
  assert.ok(!JSON.stringify(r.body).includes('version: v1.3'), 'the sent text stays on the server');
  const once = fs.readFileSync(json, 'utf8');
  r = await post({ do: 'import', copy: block(back) });
  assert.deepStrictEqual([r.body.added, r.body.changed, r.body.same, r.body.comments.length], [0, 0, 1, 1]);
  assert.strictEqual(fs.readFileSync(json, 'utf8'), once, 'the same copy again changes no byte');
  ok('匯入意見 takes each comment once');

  for (const [c, error] of [['', 'none'], ['<html>', 'none'], ['id="md2doc-review-data">{</script>', 'broken'], [block({ version: 9 }), 'newer'],
    [block(Object.assign({}, back, { name: 'other', review: { id: 'r-x', label: '' } })), 'other']]) {
    r = await post({ do: 'import', copy: c });
    assert.deepStrictEqual([r.status, r.body.error], [422, error]);
  }
  assert.strictEqual(fs.readFileSync(json, 'utf8'), once);
  ok('a file that is no review copy of this document is refused and changes nothing');

  r = await post({ do: 'plan', id: 'c-1' });
  assert.deepStrictEqual(r.body.plan.after, ['同步重置（2 個週期），低電位有效。']);
  assert.strictEqual((await post({ do: 'plan', id: 'c-1', text: '# 別的\n' })).status, 409);
  r = await post({ do: 'act', acts: [{ id: 'c-1', act: 'reply', reply: 'a-1', text: '兩個' }, { id: 'c-1', act: 'done', applied: true }] });
  assert.deepStrictEqual(disk().comments.map((c) => [c.status, c.applied, c.replies.map((x) => x.text)]), [['done', true, ['兩個']]]);
  assert.strictEqual((await post({ do: 'act', acts: [{ id: 'nobody', act: 'done' }] })).status, 404);
  ok('a plan, a reply and a done mark');

  await post({ do: 'export', text: MD + '\n新的一段\n' });
  assert.deepStrictEqual(review.readCopy(fs.readFileSync(copy, 'utf8')).data.comments.map((c) => [c.status, c.replies[0].text]), [['done', '兩個']]);
  assert.strictEqual(disk().reviews.length, 2);
  ok('the next copy carries replies and done marks out');

  const good = fs.readFileSync(json, 'utf8');
  const was = fs.readFileSync(copy, 'utf8');
  for (const [bad, error] of [['{"version":1,"rev', 'damaged'], ['[]', 'damaged'], ['{"version":2,"reviews":[],"comments":[]}', 'newer']]) {
    fs.writeFileSync(json, bad);
    for (const body of [{ do: 'view' }, { do: 'import', copy: block(back) }, { do: 'act', acts: [{ id: 'c-1', act: 'open' }] }, { do: 'export' }]) {
      r = await post(body);
      assert.deepStrictEqual([r.status, r.body.error, r.body.name], [422, error, 'uart.comments.json'], body.do);
    }
    assert.strictEqual(fs.readFileSync(json, 'utf8'), bad, 'not one byte of it is changed');
  }
  assert.strictEqual(fs.readFileSync(copy, 'utf8'), was);
  fs.writeFileSync(json, good);
  ok('a damaged file, or a newer one, is told of and never written over');

  fs.chmodSync(json, 0o444);
  r = await post({ do: 'act', acts: [{ id: 'c-1', act: 'open' }] });
  assert.deepStrictEqual([r.status, r.body.error], [403, 'unwritable']);
  fs.chmodSync(json, 0o644);
  assert.strictEqual(fs.readFileSync(json, 'utf8'), good);
  ok('a file that cannot be written is told of');

  assert.strictEqual(fs.readFileSync(md, 'utf8'), MD, 'the document was not touched by any of it');
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['uart.comments.json', 'uart.md', 'uart（審閱版）.html']);
  ok('the document has the bytes it had, and nothing else lies beside it');
  await srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('review-file: ' + passed + ' tests passed');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
