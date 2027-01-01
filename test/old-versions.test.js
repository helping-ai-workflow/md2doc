'use strict';
// lib/editor/old-versions.js against real repositories: names that look like an
// option or hold quotes, spaces and Chinese, a rename, a repository whose own
// settings try to run something, no Git at all, and the review file.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const V = require('../lib/editor/old-versions.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-old-'));
// An empty file: Git for Windows does not open the null device by its Node name.
const noConfig = path.join(root, 'no-config');
fs.writeFileSync(noConfig, '');
const env = Object.assign({}, process.env, { GIT_CONFIG_GLOBAL: noConfig, GIT_CONFIG_NOSYSTEM: '1' });
let clock = Date.parse('2026-12-01T00:00:00Z');
function repo(name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  const git = (...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q');
  git('config', 'user.name', '審閱者甲');
  git('config', 'user.email', 'a@example.com');
  git('config', 'commit.gpgsign', 'false');
  const commit = (subject) => {
    clock += 86400000;
    const when = new Date(clock).toISOString();
    git('add', '-A');
    execFileSync('git', ['commit', '-q', '-m', subject], { cwd: dir, env: Object.assign({}, env, { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when }) });
  };
  return { dir, git, commit, write: (f, s) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), s); }, at: (f) => path.join(dir, f) };
}

(async () => {
  {
    const names = process.platform === 'win32' ? ['-rf.md', '規格 書.md', "it's.md"] : ['-rf.md', '--output=x.md', '規格 書.md', 'a"b\'c.md', '*.md', ':(top)x.md', '$(touch pwned).md'];
    const r = repo('names');
    for (const n of names) r.write(n, 'one ' + n + '\n');
    r.commit('第一版「引號」');
    for (const n of names) r.write(n, 'two ' + n + '\n');
    r.commit('second');
    for (const n of names) {
      const list = await V.listVersions(r.at(n));
      assert.deepStrictEqual(list.map((x) => [x.name, x.author]), [['second', '審閱者甲'], ['第一版「引號」', '審閱者甲']], n);
      assert.strictEqual((await V.readVersion(r.at(n), list[1].id)).text, 'one ' + n + '\n', n);
    }
    assert.ok(!fs.existsSync(r.at('pwned')));
    console.log('  file names OK');
  }
  {
    const r = repo('rename');
    r.write('docs/old name.md', '# A\n\nfirst\n\n' + 'same line\n'.repeat(20) + '![p](img/p.png)\n');
    r.write('docs/img/p.png', 'OLD');
    r.commit('before');
    r.write('docs/img/p.png', 'NEW');
    r.git('mv', 'docs/old name.md', 'docs/spec.md');
    r.commit('renamed');
    fs.appendFileSync(r.at('docs/spec.md'), 'more\n');
    r.commit('after');
    const doc = r.at('docs/spec.md');
    const list = await V.listVersions(doc);
    assert.deepStrictEqual(list.map((x) => x.name), ['after', 'renamed', 'before']);
    const v = await V.readVersion(doc, list[2].id);
    assert.ok(v.text.includes('first') && !v.text.includes('more'));
    assert.strictEqual(String(await v.picture('img/p.png')), 'OLD', 'the picture of that commit');
    assert.strictEqual(await v.picture('img/none.png'), null);
    assert.strictEqual(await v.picture('../../outside.png'), null);
    assert.strictEqual(await v.picture('https://example.com/a.png'), null);
    console.log('  a renamed file and its pictures OK');
  }
  {
    // Settings of the repository that change what Git lists, and a subject with the separators in it.
    const r = repo('settings');
    r.write('docs/a.md', 'one\n');
    r.commit('first');
    r.write('docs/a.md', 'two\n');
    r.commit('odd \u001e sub\u001fject \u001e');
    r.write('docs/a.md', 'three\n');
    r.commit('third');
    for (const [k, v] of [['diff.relative', 'true'], ['log.showRoot', 'false']]) r.git('config', k, v);
    const doc = r.at('docs/a.md');
    const list = await V.listVersions(doc);
    assert.deepStrictEqual(list.map((x) => [x.name, x.author]), [['third', '審閱者甲'], ['odd \u001e sub\u001fject \u001e', '審閱者甲'], ['first', '審閱者甲']]);
    for (const [i, text] of ['three\n', 'two\n', 'one\n'].entries()) assert.strictEqual(((await V.readVersion(doc, list[i].id)) || {}).text, text, list[i].name);
    console.log('  diff.relative, log.showRoot and a subject with separators OK');
  }
  {
    const r = repo('big5');
    r.write('a.md', Buffer.from([0x23, 0x20, 0xa4, 0xa4, 0xa4, 0xe5, 0x0a]));
    r.commit('Big5');
    r.write('a.md', '# 中文\n');
    r.commit('UTF-8');
    const list = await V.listVersions(r.at('a.md'));
    const old = await V.readVersion(r.at('a.md'), list[1].id);
    assert.deepStrictEqual([old.unreadable, old.text, old.name], [true, undefined, 'Big5'], 'no text with other characters in it');
    assert.strictEqual((await V.readVersion(r.at('a.md'), list[0].id)).text, '# 中文\n');
    console.log('  a version that is not UTF-8 OK');
  }
  {
    // Only an ordinary file of a sensible size is read as a picture.
    const dir = path.join(root, 'pictures');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'p.png'), 'P');
    fs.closeSync(fs.openSync(path.join(dir, 'huge.png'), 'w'));
    fs.truncateSync(path.join(dir, 'huge.png'), 3e9);
    const names = ['huge.png', 'none.png', '.'];
    if (process.platform !== 'win32') { execFileSync('mkfifo', [path.join(dir, 'pipe.png')]); names.push('pipe.png'); }
    // In a process of its own: waiting for a pipe never ends.
    const out = execFileSync(process.execPath, ['-e', 'const V=require(process.argv[1]);console.log(JSON.stringify(process.argv.slice(2).map((f)=>{const b=V.readPicture(f);return b&&String(b)})))',
      require.resolve('../lib/editor/old-versions.js'), path.join(dir, 'p.png'), ...names.map((n) => path.join(dir, n))], { timeout: 20000, encoding: 'utf8' });
    assert.deepStrictEqual(JSON.parse(out), ['P', ...names.map(() => null)]);
    console.log('  what is read as a picture OK');
  }
  if (process.platform !== 'win32') {
    // Everything a repository can name as a command writes a file when it runs.
    const r = repo('hostile');
    const mark = path.join(root, 'ran');
    const tool = path.join(root, 'tool.sh');
    fs.writeFileSync(tool, '#!/bin/sh\necho "$0 $@" >> ' + mark + '\ncat\n', { mode: 0o755 });
    r.write('.gitattributes', '*.md diff=evil filter=evil\n');
    r.write('a.md', 'one\n');
    r.commit('one');
    r.write('a.md', 'two\n');
    r.commit('two');
    for (const [k, v] of [['core.pager', tool], ['pager.log', tool], ['diff.external', tool], ['diff.evil.textconv', tool], ['diff.evil.command', tool], ['core.fsmonitor', tool],
      ['gpg.program', tool], ['log.showSignature', 'true'], ['filter.evil.smudge', tool], ['filter.evil.process', tool], ['core.sshCommand', tool], ['credential.helper', tool], ['core.editor', tool]]) r.git('config', k, v);
    r.git('config', 'remote.origin.url', 'ssh://nobody@localhost/x');
    r.git('config', 'remote.origin.promisor', 'true');
    for (const h of ['post-checkout', 'pre-auto-gc', 'reference-transaction']) fs.writeFileSync(r.at('.git/hooks/' + h), '#!/bin/sh\necho hook >> ' + mark + '\n', { mode: 0o755 });
    fs.rmSync(mark, { force: true });
    const list = await V.listVersions(r.at('a.md'));
    assert.strictEqual(list.length, 2);
    assert.strictEqual((await V.readVersion(r.at('a.md'), list[1].id)).text, 'one\n');
    // An object that is missing would be fetched from the promisor.
    await V.runGit(V.findGit(), r.dir, ['cat-file', 'blob', '0123456789012345678901234567890123456789']);
    assert.ok(!fs.existsSync(mark), 'nothing of the repository ran: ' + (fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8') : ''));
    console.log('  a repository with commands of its own OK');
  }
  {
    const dir = path.join(root, 'plain');
    fs.mkdirSync(dir);
    const doc = path.join(dir, 'a.md');
    fs.writeFileSync(doc, 'x\n');
    assert.deepStrictEqual(await V.listVersions(doc), [], 'outside a repository');
    assert.deepStrictEqual(await V.listVersions(doc, { git: null }), [], 'no Git');
    assert.strictEqual(await V.readVersion(doc, 'git:--help'), null);
    assert.strictEqual(await V.readVersion(doc, 'nothing'), null);
    for (const bad of ['', '{', '[]', 'null', '{"reviews":7}', '{"reviews":[null,{"id":1},7]}']) {
      fs.writeFileSync(path.join(dir, 'a.comments.json'), bad);
      assert.deepStrictEqual(await V.listVersions(doc), [], 'a damaged review file: ' + bad);
    }
    fs.writeFileSync(path.join(dir, 'p.png'), 'P');
    fs.utimesSync(path.join(dir, 'p.png'), new Date('2026-12-10'), new Date('2026-12-10'));
    fs.writeFileSync(path.join(dir, 'a.comments.json'), JSON.stringify({ version: 1, comments: [], reviews: [
      { id: 'r1', label: 'v1.1', date: '2026-12-01T00:00:00Z', source: 'first\n' }, { id: 'r2', label: 'v1.2', date: '2026-12-18T00:00:00Z', source: 'second\n' }] }));
    const list = await V.listVersions(doc);
    assert.deepStrictEqual(list.map((x) => [x.id, x.name]), [['sent:r2', 'v1.2'], ['sent:r1', 'v1.1']], 'the last one sent comes first');
    const v2 = await V.readVersion(doc, 'sent:r2');
    assert.strictEqual(v2.text, 'second\n');
    assert.strictEqual(String(await v2.picture('p.png')), 'P', 'a picture untouched since');
    assert.strictEqual(await (await V.readVersion(doc, 'sent:r1')).picture('p.png'), false, 'one written later is not the old one');
    assert.strictEqual(await v2.picture('never.png'), null, 'one that is not there');
    console.log('  without Git, and what was sent for review OK');
  }
  {
    const has = (list) => (f) => list.includes(f);
    assert.strictEqual(V.findGit({ platform: 'linux', env: { PATH: '.:bin:/opt/x:/usr/bin' }, exists: has(['git', 'bin/git', '/usr/bin/git']) }), '/usr/bin/git');
    assert.strictEqual(V.findGit({ platform: 'win32', env: { Path: '.;C:\\G\\cmd' }, exists: has(['git.exe', 'C:\\G\\cmd\\git.exe']) }), 'C:\\G\\cmd\\git.exe');
    assert.strictEqual(V.findGit({ platform: 'win32', env: { Path: '', ProgramFiles: 'C:\\Program Files' }, exists: has(['C:\\Program Files\\Git\\cmd\\git.exe']) }), 'C:\\Program Files\\Git\\cmd\\git.exe');
    assert.strictEqual(V.findGit({ platform: 'linux', env: {}, exists: () => true }), null);
    console.log('  where git is OK');
  }
  console.log('old-versions.test.js OK');
})().finally(() => fs.rmSync(root, { recursive: true, force: true })).catch((e) => { console.error(e); process.exit(1); });
