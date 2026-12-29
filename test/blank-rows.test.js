'use strict';
// v3.43.0: blank rows. A document is modelled as a list of units, text or an
// empty row; every pure commit is run on the file and its result, read back
// through buildBlockMap(), must be the same list with the same change made to
// it. Exhaustive over every document of up to five units, so no shape of
// neighbours (a row above, below, both, the top, the end) is left out.
const assert = require('assert');
const { buildBlockMap } = require('../lib/editor/blockmap.js');
const c = require('../lib/editor/client.js');
const { UndoStack } = require('../lib/editor/lineops.js');

const ROW = '_';
function write(units) {
  const out = [];
  units.forEach((u, i) => {
    out.push(u === ROW ? '' : u);
    if (u !== ROW && i < units.length - 1) out.push('');
  });
  // A trailing row needs the line above it, which the loop wrote as the
  // separator of the text above.
  return out.concat(['']);
}
function read(lines) {
  const map = buildBlockMap(lines.join('\n'));
  return map.blocks.map((b) => (b.blank ? ROW : lines.slice(b.startLine - 1, b.endLine).join('\n')));
}
const stateOf = (units) => {
  const lines = write(units);
  return { lines, blocks: buildBlockMap(lines.join('\n')).blocks, stack: new UndoStack() };
};
const hasText = (u) => u.some((x) => x !== ROW);

const docs = [];
(function grow(u) {
  if (u.length && hasText(u)) docs.push(u);
  if (u.length === 5) return;
  grow(u.concat([ROW]));
  grow(u.concat([u.length % 2 ? '# T' + u.length : 'T' + u.length]));
  // v3.43.2: a paragraph of one full-width or non-breaking space is text.
  if (u.length < 4) grow(u.concat([u.length % 2 ? '\u00a0' : '\u3000']));
})([]);

let checks = 0;
function same(res, want, what, before) {
  checks++;
  assert.deepStrictEqual(read(res.lines), want, what + ' on ' + JSON.stringify(before) +
    ': wrote ' + JSON.stringify(res.lines.join('\n')));
}
for (const u of docs) {
  assert.deepStrictEqual(read(write(u)), u, 'the model reads back: ' + JSON.stringify(u));
  const n = u.length;
  for (let i = 0; i < n; i++) {
    const at = (k) => u.slice(0, k);
    let s = stateOf(u);
    // Enter: a row after the block i.
    same(c.commitRowInsertion(s, s.blocks[i].id, 1), at(i + 1).concat([ROW], u.slice(i + 1)), 'one row after ' + i, u);
    s = stateOf(u);
    const two = c.commitRowInsertion(s, s.blocks[i].id, 2);
    same(two, at(i + 1).concat([ROW, ROW], u.slice(i + 1)), 'two rows after ' + i, u);
    assert.strictEqual(buildBlockMap(two.lines.join('\n')).blocks[i + 1].startLine, two.newStartLine, 'newStartLine names the first new row');
    // Text typed into a block (a row becomes the paragraph).
    s = stateOf(u);
    same(c.commitEdit(s, s.blocks[i].id, 'Xy'), at(i).concat(['Xy'], u.slice(i + 1)), 'text over ' + i, u);
    // An insert below, and what the undo stack gives back.
    s = stateOf(u);
    const ins = c.commitInsertionAt(s, s.blocks[i].id, ['Xy']);
    same(ins, at(i + 1).concat(['Xy'], u.slice(i + 1)), 'insert after ' + i, u);
    assert.strictEqual(ins.lines[ins.newStartLine - 1], 'Xy', 'the insert says where it landed');
    assert.strictEqual(s.stack.undo(ins.lines).lines.join('\n'), write(u).join('\n'), 'undo restores the file');
    // A duplicate of block i.
    s = stateOf(u);
    same(c.commitBlockInsertion(s, s.blocks[i].id, [u[i] === ROW ? '' : u[i]]), at(i + 1).concat([u[i]], u.slice(i + 1)), 'duplicate ' + i, u);
    // Emptied: the block becomes a row, or (Enter in it) two.
    if (u[i] !== ROW) {
      for (const k of [1, 2]) {
        const want = at(i).concat(Array(k).fill(ROW), u.slice(i + 1));
        s = stateOf(u);
        const r = c.commitBlockToRows(s, s.blocks[i].id, k);
        if (hasText(want)) same(r, want, 'to ' + k + ' rows ' + i, u);
      }
    }
    for (let j = i; j < n; j++) {
      // Delete blocks i..j.
      const left = at(i).concat(u.slice(j + 1));
      s = stateOf(u);
      const del = c.commitRangeRemoval(s, s.blocks[i].startLine, s.blocks[j].endLine);
      if (hasText(left)) same(del, left, 'delete ' + i + '..' + j, u);
      // Move blocks i..j before block d, or to the end.
      for (let d = 0; d <= n; d++) {
        s = stateOf(u);
        const mv = c.commitBlockMove(s, { startLine: s.blocks[i].startLine, endLine: s.blocks[j].endLine }, d < n ? s.blocks[d] : null);
        if (d >= i && d <= j + 1) {
          assert.strictEqual(mv.op, null, 'dropped where it stands');
          continue;
        }
        const rest = left.slice();
        rest.splice(d > j ? d - (j - i + 1) : d, 0, ...u.slice(i, j + 1));
        same(mv, rest, 'move ' + i + '..' + j + ' to ' + d, u);
        if (mv.op) {
          assert.deepStrictEqual(read(mv.lines.slice(mv.newRange.startLine - 1, mv.newRange.endLine).concat([''])).filter((x) => x !== ROW),
            u.slice(i, j + 1).filter((x) => x !== ROW), 'newRange names the moved lines');
        }
      }
    }
  }
  const s = stateOf(u);
  same(c.commitRowInsertion(s, null, 1), [ROW].concat(u), 'a row at the top', u);
  const s2 = stateOf(u);
  same(c.commitInsertionAt(s2, null, ['Xy']), ['Xy'].concat(u), 'insert at the top', u);
}

// A file with no text: one empty line until it holds two.
for (const [text, rows] of [['', 0], ['\n', 0], ['\n\n', 2], ['\n\n\n', 3]]) {
  assert.strictEqual(buildBlockMap(text).blocks.length, rows, JSON.stringify(text));
}
for (const text of ['', '\n', ' \n']) {
  const s = { lines: text.split('\n'), blocks: [], stack: new UndoStack() };
  const r = c.commitRowInsertion(s, null, 2);
  assert.strictEqual(r.lines.join('\n'), '\n\n', 'Enter in an empty file: two empty lines');
  assert.strictEqual(r.newStartLine, 1);
}

// Where a blank line is not a row.
const rowsOf = (t) => buildBlockMap(t).blocks.filter((b) => b.blank).map((b) => b.startLine);
assert.deepStrictEqual(rowsOf('- a\n\n\n- b\n'), [], 'inside a list');
assert.deepStrictEqual(rowsOf('- a\n\n\nP\n'), [3], 'after a list');
assert.deepStrictEqual(rowsOf('```\na\n\n\nb\n```\n'), [], 'inside a fence');
assert.deepStrictEqual(rowsOf('```\na\n\n\n'), [], 'below a fence left open');
assert.deepStrictEqual(rowsOf('<!-- a\n\n\n'), [], 'below a comment left open');
assert.deepStrictEqual(rowsOf('A\n\n\n[r]: http://u\n\n\nB [r]\n'), [3, 6], 'either side of a link definition');
assert.deepStrictEqual(rowsOf('A\r\n\r\n\r\nB\r\n'), [3], 'CRLF');
// A full-width or non-breaking space is text to Markdown: the line below it is
// that paragraph's separator, not a row (typed text would join the paragraph).
assert.deepStrictEqual(rowsOf('A\n\n\u3000\n\nB\n'), [], 'below a full-width space');
assert.deepStrictEqual(rowsOf('A\n\n\u00a0\n\n\nB\n'), [5], 'a row below a non-breaking space');
// A list item typed in the row right above a list of its kind joins it.
{
  const lines = 'P\n\n\n- b\n'.split('\n');
  const s = { lines, blocks: buildBlockMap(lines.join('\n')).blocks, stack: new UndoStack() };
  assert.strictEqual(c.commitEdit(s, s.blocks[1].id, '- a').lines.join('\n'), 'P\n\n- a\n- b\n');
}

(async () => {
  const { renderMarkdown } = require('../lib/md2doc.js');
  const md = '\n# T\n\n\n**A:** 1\n**B:** 2\n\n\n\nP\n\n- a\n\n\n- b\n\n\n';
  const reader = (await renderMarkdown(md, require('path').join(__dirname, 'blank.md'), {})).html;
  const main = reader.slice(reader.indexOf('<main'), reader.indexOf('</main>'));
  assert.strictEqual(main.split('class="md-blank"').length - 1, 4, 'the reader draws the rows above the last text, and only those');
  assert.ok(/<dl class="doc-meta">/.test(main), 'a row under the title leaves the metadata block a metadata block');
  const tbl = (await renderMarkdown('A\n\n\n<table>\n\n\n<tr><td>1</td></tr>\n\n\n</table>\n\n\nB\n', require('path').join(__dirname, 'blank.md'), {})).html;
  const cut = tbl.slice(tbl.indexOf('<main'), tbl.indexOf('</main>'));
  assert.strictEqual(cut.split('class="md-blank"').length - 1, 2, 'none inside a raw HTML table, one on each side');
  assert.ok(!/md-blank/.test(cut.slice(cut.indexOf('<table>'), cut.indexOf('</table>'))));
  console.log('blank-rows: ' + docs.length + ' documents, ' + checks + ' commits read back OK');
})().catch((e) => { console.error(e); process.exit(1); });
