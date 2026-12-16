'use strict';
// v3.29.0 (1): the pure core of 文件資訊 edited in place (approved preview
// X94XUfMDx519XZ6gWXeLY7, 1). No DOM and no editor state: client.js reads the
// front matter block's own source lines through fieldsOf(), draws one row per
// key, and writes a changed value back as ONE line through fieldLine() (every
// other line of the block, comments and nested values included, stays as it
// is). The rules for what is front matter are lib/spec-syntax.js's
// parseFrontMatter(); this file keeps their line positions, which that one
// does not need.
//
// UMD: window.md2docFrontMatterEdit, injected by lib/editor/server.js the same
// way as block-catalog.js, interpolated raw into a script element (so never a
// closing script tag in it). Tested by test/front-matter-edit.test.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docFrontMatterEdit = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  // The reader's four labels (lib/spec-syntax.js FRONT_MATTER_LABELS) plus
  // the title, which the edit page shows as a row of its own.
  const LABELS = { title: '標題', version: '版本', author: '作者', status: '狀態', date: '日期' };

  // lib/spec-syntax.js's FM_KEY_LINE / FM_CLOSE, kept equal (a unit row
  // compares them).
  const KEY_LINE = /^([A-Za-z_\u00c0-\uffff][\w .\-\u00c0-\uffff]*?)[ \t]*:(?:[ \t]+(.*?))?[ \t]*$/;
  const CLOSE_LINE = /^(?:---|\.\.\.)[ \t]*$/;

  function unquote(v) {
    if (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') {
      return v.slice(1, -1).replace(/\\(["\\nt])/g, (m, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
    }
    if (v.length >= 2 && v[0] === "'" && v[v.length - 1] === "'") return v.slice(1, -1).replace(/''/g, "'");
    return v;
  }

  // The block's source lines (the opening `---` first) → null when it is not
  // front matter, else { fields, close }: one field per key in file order,
  // { key, label, value, nested, line, last } with `line` the key's index in
  // `blockLines` and `last` the index of its last nested line (= line when it
  // has none); `close` is the index of the closing line.
  function fieldsOf(blockLines) {
    const ls = (blockLines || []).map((l) => String(l).replace(/\r$/, ''));
    if (!/^---[ \t]*$/.test(ls[0] || '')) return null;
    let close = -1;
    for (let i = 1; i < ls.length; i++) {
      if (CLOSE_LINE.test(ls[i])) { close = i; break; }
    }
    if (close < 2) return null;
    const fields = [];
    let last = null;
    for (let i = 1; i < close; i++) {
      const line = ls[i];
      if (/^\s*$/.test(line) || /^\s*#/.test(line)) continue;
      if (/^[ \t]/.test(line) || /^-( |$)/.test(line)) {
        if (!last) return null;
        last.nestedLines.push(line);
        last.last = i;
        continue;
      }
      const m = KEY_LINE.exec(line);
      if (!m) return null;
      last = { key: m[1], rawValue: m[2] || '', nestedLines: [], line: i, last: i };
      fields.push(last);
    }
    if (!fields.length) return null;
    return {
      close,
      fields: fields.map((f) => {
        const nested = f.nestedLines.length > 0;
        return {
          key: f.key,
          label: LABELS[f.key.toLowerCase()] || f.key,
          value: nested ? [f.rawValue].concat(f.nestedLines).filter((l, i) => i > 0 || l !== '').join('\n') : unquote(f.rawValue),
          nested, line: f.line, last: f.last,
        };
      }),
    };
  }

  // A value written as a plain scalar unless YAML would read it otherwise:
  // empty, edge whitespace, a leading indicator, `: ` / ` #` inside, or a
  // line break. Quoted values use double quotes, which unquote() reads back.
  function needsQuotes(v) {
    if (v === '') return false;
    if (/^\s|\s$/.test(v)) return true;
    if (/^[-?:,\[\]{}#&*!|>'"%@`]/.test(v)) return true;
    if (/: |:$| #|[\n\t]/.test(v)) return true;
    return false;
  }
  function formatValue(v) {
    const s = String(v);
    if (!needsQuotes(s)) return s;
    return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t') + '"';
  }
  // The line a field is written as: `key: value`, or `key:` when empty.
  function fieldLine(key, value) {
    const v = formatValue(value);
    return v === '' ? key + ':' : key + ': ' + v;
  }

  return { LABELS, KEY_LINE, CLOSE_LINE, fieldsOf, formatValue, fieldLine };
}));
