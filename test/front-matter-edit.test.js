'use strict';
// v3.29.0 (1): lib/editor/front-matter-edit.js, the pure core of 文件資訊
// edited in place.
const assert = require('assert');
const fme = require('../lib/editor/front-matter-edit.js');
const { parseFrontMatter } = require('../lib/spec-syntax.js');

// Fields keep their line positions; nested values and comments are skipped.
{
  const src = ['---', 'title: 封包合併', '# a comment', 'version: v4.2', 'reviewers:', '  - 林', '  - 陳', 'date: "2026-12-16"', '---'];
  const r = fme.fieldsOf(src);
  assert.strictEqual(r.close, 8);
  assert.deepStrictEqual(r.fields.map((f) => [f.key, f.label, f.value, f.nested, f.line, f.last]), [
    ['title', '標題', '封包合併', false, 1, 1],
    ['version', '版本', 'v4.2', false, 3, 3],
    ['reviewers', 'reviewers', '  - 林\n  - 陳', true, 4, 6],
    ['date', '日期', '2026-12-16', false, 7, 7],
  ]);
  // The same values the reader shows (title apart).
  const fm = parseFrontMatter(src.join('\n') + '\n');
  assert.deepStrictEqual(fm.entries.map((e) => e.value), r.fields.filter((f) => f.key !== 'title').map((f) => f.value));
}
// Not front matter: no closing line, a stray line, no key.
assert.strictEqual(fme.fieldsOf(['---', 'a: b']), null);
assert.strictEqual(fme.fieldsOf(['---', 'just text', '---']), null);
assert.strictEqual(fme.fieldsOf(['---', '', '---']), null);
// CRLF lines are read without their \r.
assert.strictEqual(fme.fieldsOf(['---\r', 'a: b\r', '---\r']).fields[0].value, 'b');

// Writing: plain where YAML reads it back as typed, double-quoted otherwise,
// and every written line reads back as the value through spec-syntax.js.
for (const [v, line] of [
  ['v4.3', 'version: v4.3'],
  ['王小明', 'version: 王小明'],
  ['', 'version:'],
  ['a: b', 'version: "a: b"'],
  ['C# rules', 'version: C# rules'],
  ['x #y', 'version: "x #y"'],
  ['- item', 'version: "- item"'],
  ['"quoted"', 'version: "\\"quoted\\""'],
  [' lead', 'version: " lead"'],
  ['back\\slash', 'version: back\\slash'],
  ['tab\there', 'version: "tab\\there"'],
]) {
  assert.strictEqual(fme.fieldLine('version', v), line, 'fieldLine ' + JSON.stringify(v));
  const back = parseFrontMatter('---\n' + line + '\n---\n');
  assert.strictEqual(back.entries[0].value, v, 'reads back ' + JSON.stringify(v));
}

// The key and close patterns are spec-syntax.js's (kept equal by hand).
const specSrc = require('fs').readFileSync(require.resolve('../lib/spec-syntax.js'), 'utf8');
assert.ok(specSrc.indexOf('const FM_KEY_LINE = ' + fme.KEY_LINE.toString() + ';') !== -1, 'KEY_LINE equals spec-syntax.js FM_KEY_LINE');
assert.ok(specSrc.indexOf('const FM_CLOSE = ' + fme.CLOSE_LINE.toString() + ';') !== -1, 'CLOSE_LINE equals spec-syntax.js FM_CLOSE');
// Interpolated raw into a script element by lib/editor/server.js.
assert.ok(require('fs').readFileSync(require.resolve('../lib/editor/front-matter-edit.js'), 'utf8').toLowerCase().indexOf('</' + 'script') === -1);

console.log('front-matter-edit.test.js OK');
