'use strict';
// gate-compat.test.js — Phase-2 Task 6: a PERMANENT tripwire fossilizing the
// paperwork gate's line-level table contract against table-md.js's /
// inline-md.js's actual emission. This is deliberately NOT a normal feature
// test: it doesn't exercise any Task 6 (row/col/alignment) behavior — it
// pins down invariants that Tasks 2 (inline-md.js) and 5 (table-md.js)
// already established, so a FUTURE change to either can never silently
// regress what the paperwork consumer's gate assumes about md2doc's own
// table markdown output:
//
//   1. every emitted table row is ONE physical line, and starts with '|'
//   2. no emitted line ends in whitespace
//   3. a table emission contains ONLY '|'-prefixed lines (no orphan cell
//      lines — i.e. no line inside a table emission is anything other than
//      a full '|'-delimited row)
//   4. a literal '|' in a cell's plain text is emitted as '\|' (v3.24.0;
//      '&#124;' until then, md2doc's own choice, not a gate rule: the
//      paperwork checks below count a pipe after a backslash as no cell
//      break); a '|' inside a code span is emitted as '\|' (v3.17.6). The second half is
//      paperwork's own rule, not md2doc's: G-MD-TABLE-PIPE
//      (`scan_table_rows_for_unescaped_pipe_in_backtick`,
//      scripts/gate/shared.py, paperwork 10.4.0) hard-FAILs an unescaped pipe
//      inside a backtick span of a table row, and its fix hint is '\|'; the
//      md_table_shape check (`unescaped_pipe_count`, scripts/_md_table_cell.py)
//      counts cell breaks as pipes NOT preceded by a backslash. Until v3.17.5
//      this line said '\|' was "NOT supported" by the gate — 10.4.0 has no
//      check that says so, and the paperwork-workspace-rtk design-docs use it.
//
// Per the task-6 brief: this file may be GREEN immediately if Tasks 2/5
// were implemented correctly — that's expected and fine, it's a tripwire
// against regression, not a red-first feature test. (It stayed green when
// run against this worktree's Task 2/5 code, unmodified by Task 6.)
const assert = require('assert');
const { marked } = require('marked');
const tableMd = require('../lib/editor/table-md.js');
const inlineMd = require('../lib/editor/inline-md.js');
const listMd = require('../lib/editor/list-md.js');

marked.setOptions({ gfm: true, breaks: false });

// same minimal element stub as test/table-md.test.js / test/inline-md.test.js
function el(name, attrs, ...children) {
  const a = attrs || {};
  const classes = (a.class || '').split(/\s+/).filter(Boolean);
  return {
    nodeType: 1, nodeName: name.toUpperCase(),
    childNodes: children.map((c) => (typeof c === 'string' ? { nodeType: 3, textContent: c } : c)),
    getAttribute: (k) => (a[k] !== undefined ? a[k] : null),
    // S1: serializeBlocks() token-matches state classes via classList.contains
    // (never whole-string equality — at runtime .ed-li-text also carries
    // ed-wys-armed), so the stub has to carry a classList.
    classList: { contains: (c) => classes.indexOf(c) !== -1 },
    get textContent() {
      return this.childNodes.map((c) => c.textContent).join('');
    },
  };
}
function th(attrs, ...children) { return el('th', attrs, ...children); }
function td(attrs, ...children) { return el('td', attrs, ...children); }
function tr(...children) { return el('tr', {}, ...children); }
function table(headerRow, bodyRows) {
  return el('table', {}, el('colgroup', {}), el('thead', {}, headerRow), el('tbody', {}, ...bodyRows));
}
// S1: edit mode emits one FLAT block per list item — no <ul>/<ol>, no <li>.
// Same shape helper as test/list-md.test.js's.
function liBlock({ id = '0', type = 'ul', task = false, checked = null, indent = 0 }, ...inner) {
  const kids = [el('span', { class: 'ed-li-marker' })];
  if (task) kids.push(el('span', { class: 'ed-li-check', 'data-checked': checked ? '1' : '0' }));
  kids.push(el('div', { class: 'ed-li-text' }, ...inner));
  return el('div', {
    class: 'ed-block', 'data-block-id': id, 'data-block-type': 'li',
    'data-list-type': type, 'data-task': task ? '1' : '0', 'data-indent': String(indent),
  }, ...kids);
}

// ── gate assertions (the fossilized contract itself) ─────────────────────

function assertNoTrailingWhitespace(text, label) {
  text.split('\n').forEach((line, i) => {
    assert.strictEqual(line, line.replace(/[ \t]+$/, ''),
      label + ': line ' + i + ' ends in whitespace: ' + JSON.stringify(line));
  });
}

// A table emission must consist ENTIRELY of '|'-prefixed physical lines —
// covers both "every row starts with |" and "no orphan cell lines" (a stray
// non-'|' line would mean some cell's content injected a raw line break the
// gate can't parse as a table row).
function assertOnlyPipePrefixedLines(md, label) {
  md.split('\n').forEach((line, i) => {
    assert.ok(line.startsWith('|'),
      label + ': line ' + i + ' of a table emission must start with |: ' + JSON.stringify(line));
  });
}

// paperwork's code-span notion, ported as written (shared.py `_CODE_SPAN_RE`:
// an opening backtick run, content, the same run length closing it) and its
// "unescaped pipe" (`_md_table_cell.UNESCAPED_PIPE_RE`, `(?<!\\)\|`).
const PW_CODE_SPAN_RE = /(`+)([\s\S]+?)\1(?!`)/g;
const PW_UNESCAPED_PIPE_RE = /(?<!\\)\|/g;

// Invariant 4, both halves, per table line.
function assertPipeEscapes(md, label) {
  const lines = md.split('\n');
  const breaks = (line) => (line.match(PW_UNESCAPED_PIPE_RE) || []).length;
  lines.forEach((line, i) => {
    let m;
    PW_CODE_SPAN_RE.lastIndex = 0;
    while ((m = PW_CODE_SPAN_RE.exec(line)) !== null) {
      assert.ok(!/(?<!\\)\|/.test(m[2]),
        label + ': line ' + i + ': an unescaped pipe inside a code span (G-MD-TABLE-PIPE): ' +
        JSON.stringify(line));
    }
    const plain = line.replace(PW_CODE_SPAN_RE, '');
    assert.ok(!/&#124;/.test(plain),
      label + ': line ' + i + ': a plain-text pipe must be emitted as \\|, not &#124; (v3.24.0): ' +
      JSON.stringify(line));
    // md_table_shape: every row declares as many cell breaks as the separator.
    assert.strictEqual(breaks(line), breaks(lines[1] || lines[0]),
      label + ': line ' + i + ' declares a different column count: ' + JSON.stringify(line));
  });
}

function assertGateCompatTable(md, label) {
  assertOnlyPipePrefixedLines(md, label);
  assertNoTrailingWhitespace(md, label);
  assertPipeEscapes(md, label);
}

// Task-3 (list-md.js) contract: every emitted list line is a marker line
// at SOME indent depth (/^ *(-|\d+\.) /) — indent is the ACCUMULATED
// WIDTH of every ancestor item's own marker (a '- ' contributes 2, a
// '1. ' contributes 3, a '10. ' contributes 4), NOT a fixed multiple of
// 2 (controller ruling: a flat 2-space indent de-nests a sub-list under
// an OL parent on re-parse — see lib/editor/list-md.js's module header
// "INDENT" note and test/list-md.test.js's round-trip cases). The
// emitted block never contains a blank line (list-md.js's loose-list
// decision is to degrade to unsupported rather than emit blank-line-
// separated markdown — see lib/editor/list-md.js's module header).
// T8 item 5, CONTRACT UPDATE. The original rule here was "every emitted line
// is a marker line". That was true when a block owned exactly one source line
// and stopped being true the moment the serializer learned to emit
// CONTINUATION lines for a hard-wrapped item (see case 13 below). Restated:
//
//   * a MARKER line is /^ *(-|\d+\.) / at some accumulated-width indent, as
//     before;
//   * a CONTINUATION line carries no marker and must sit EXACTLY on the
//     content column of the marker line it continues — `indent + marker
//     width`, the same accumulated-width rule §3.4 pins for a child list.
//     Not a range: one column too few and marked lexes it as a sibling item
//     or as a lazy line of the wrong item, four too many and it lexes as an
//     indented code block. Both failures are silent in the markdown and
//     catastrophic in the document.
//   * a continuation line can never come FIRST — there is nothing for it to
//     continue.
//
// `lineMeta` is optional and, when passed, is the serializer's OWN
// line -> block attribution; it is checked for the invariant every caller of
// serializeBlocks() relies on (`lineMeta.length === md.split('\n').length`)
// and cross-checked against the column arithmetic derived from the text, so
// the two independent accounts of "which line is a continuation" have to
// agree.
function assertGateCompatList(md, label, lineMeta) {
  const lines = md.split('\n');
  if (lineMeta) {
    assert.strictEqual(lineMeta.length, lines.length,
      label + ': lineMeta must carry exactly one entry per emitted line, got ' +
      lineMeta.length + ' for ' + lines.length + ' lines');
  }
  let contentCol = -1;
  lines.forEach((line, i) => {
    const m = /^( *)(-|\d+\.) /.exec(line);
    if (m) {
      contentCol = m[1].length + m[2].length + 1;
      if (lineMeta) {
        assert.notStrictEqual(lineMeta[i].marker, '',
          label + ': line ' + i + ' carries a marker but lineMeta calls it a continuation: ' +
          JSON.stringify(line));
      }
      return;
    }
    assert.notStrictEqual(contentCol, -1,
      label + ': line ' + i + ' has no marker and nothing precedes it to continue: ' +
      JSON.stringify(line));
    const lead = /^ */.exec(line)[0].length;
    assert.strictEqual(lead, contentCol,
      label + ': line ' + i + ' is a continuation and must sit on its item\'s content ' +
      'column ' + contentCol + ', got ' + lead + ': ' + JSON.stringify(line));
    if (lineMeta) {
      assert.strictEqual(lineMeta[i].marker, '',
        label + ': line ' + i + ' is a continuation but lineMeta gives it a marker: ' +
        JSON.stringify(line));
      assert.strictEqual(lineMeta[i].blockId, lineMeta[i - 1].blockId,
        label + ': line ' + i + ' continues the previous line, so it must belong to the ' +
        'SAME block — a continuation attributed to a different block is exactly how a ' +
        'caller\'s line index once overwrote another item\'s source');
    }
  });
  assertNoTrailingWhitespace(md, label);
  assert.ok(!md.includes('\n\n'), label + ': emitted block must not contain a blank line, got:\n' + md);
}

// A true structural round-trip: re-lex the REAL emitted md with
// marked.lexer() and assert it comes back as exactly one top-level list
// token (a de-nesting bug — e.g. the flat-2-space indent regression this
// task's controller ruling fixed — splits this into multiple top-level
// tokens instead). Deliberately does not assert exact item text; this is
// a structural (ordered/item-count/nesting-depth) tripwire layered on top
// of assertGateCompatList()'s line-shape checks.
function assertGateCompatListRoundTrips(md, label) {
  const lexed = marked.lexer(md);
  assert.strictEqual(lexed.length, 1,
    label + ': expected exactly ONE top-level list token after re-lex, got ' + lexed.length + ' — md:\n' + md);
  assert.strictEqual(lexed[0].type, 'list',
    label + ': expected the sole top-level token to be a list, got ' + lexed[0].type + ' — md:\n' + md);
}

// ── representative serializeTable() outputs ───────────────────────────────

// 1. plain table, multiple rows/columns — the common case.
{
  const t = table(
    tr(th({}, 'Name'), th({}, 'Note')),
    [tr(td({}, 'Alice'), td({}, 'hello')), tr(td({}, 'Bob'), td({}, 'world'))]
  );
  const { md } = tableMd.serializeTable(t);
  assertGateCompatTable(md, 'plain table');
}

// 2. every alignment variant (left/right/center/default) in one row.
{
  const t = table(
    tr(
      th({ style: 'text-align:left' }, 'L'),
      th({ style: 'text-align:right' }, 'R'),
      th({ style: 'text-align:center' }, 'C'),
      th({}, 'D')
    ),
    [tr(td({}, '1'), td({}, '2'), td({}, '3'), td({}, '4'))]
  );
  const { md } = tableMd.serializeTable(t);
  assertGateCompatTable(md, 'alignment variants');
}

// 3. a literal '|' in a cell's plain text — emitted as '\|' (v3.24.0).
{
  const t = table(tr(th({}, 'H')), [tr(td({}, 'a|b|c'))]);
  const { md } = tableMd.serializeTable(t);
  assertGateCompatTable(md, 'literal pipe in cell');
  assert.ok(md.includes('| a\\|b\\|c |'), 'literal pipe in cell: must carry the \\| escape, got:\n' + md);
}

// 4. a <br> cell (multi-line content represented as the LITERAL '<br>'
// token, never a raw embedded newline) — the mechanism inline-md.js /
// table-md.js actually use for a line break inside one table cell.
{
  const t = table(tr(th({}, 'H')), [tr(td({}, 'line one', el('br', {}), 'line two'))]);
  const { md } = tableMd.serializeTable(t);
  assertGateCompatTable(md, 'br-split cell');
  assert.ok(md.includes('<br>'), 'br-split cell: must contain the literal <br> token, got:\n' + md);
}

// 5. rich inline content (bold/italic/code/link/citation) inside cells —
// representative of what a real table-editing session (Task 5/6) commits.
{
  const t = table(
    tr(th({}, 'H')),
    [tr(td({}, 'a ', el('strong', {}, 'bold'), ' ', el('em', {}, 'em'), ' ',
      el('code', {}, 'code_id'), ' ', el('a', { href: 'http://x' }, 'link'), ' ',
      el('a', { href: '#ref-1' }, '[ref-1, §2]')))]
  );
  const { md } = tableMd.serializeTable(t);
  assertGateCompatTable(md, 'rich inline content in cell');
}

// 5b. strikethrough (DEL) + underline (U) inside a cell — the FIX-2
// addition. `~~...~~` and the literal `<u>...</u>` inline HTML must both
// stay single-line and gate-compatible exactly like every other mark above.
{
  const t = table(
    tr(th({}, 'H')),
    [tr(td({}, 'a ', el('del', {}, 'struck'), ' ', el('u', {}, 'under'), ' b'))]
  );
  const { md } = tableMd.serializeTable(t);
  assertGateCompatTable(md, 'strikethrough + underline in cell');
  assert.ok(md.includes('~~struck~~'), 'strikethrough in cell: must contain ~~struck~~, got:\n' + md);
  assert.ok(md.includes('<u>under</u>'), 'underline in cell: must contain <u>under</u>, got:\n' + md);
}

// 6. CJK / multi-byte content — trailing-whitespace and pipe-prefix
// invariants must hold regardless of byte width.
{
  const t = table(tr(th({}, '欄位')), [tr(td({}, '中文內容 with mixed text'))]);
  const { md } = tableMd.serializeTable(t);
  assertGateCompatTable(md, 'CJK content');
}

// 7. header-only table (no body rows) — still a valid, gate-compatible emission.
{
  const t = table(tr(th({}, 'Only')), []);
  const { md } = tableMd.serializeTable(t);
  assertGateCompatTable(md, 'header-only table');
}

// 8. Finding 1 (post-review): a cell whose TEXT NODE contains a literal
// '\n' — e.g. from a paste path that bypassed client.js's <br>-segmentation
// — must still emit as a SINGLE physical row (no orphan cell line). The
// embedded newline becomes the literal '<br>' token, same mechanism as
// case 4 above.
{
  const t = table(tr(th({}, 'H')), [tr(td({}, 'line one\nline two'))]);
  const { md } = tableMd.serializeTable(t);
  assertGateCompatTable(md, 'raw-newline-in-text-node cell');
  assert.ok(md.includes('<br>'), 'raw-newline-in-text-node cell: must contain the literal <br> token, got:\n' + md);
}

// 8b. v3.17.6: pipes inside code spans, the paperwork-workspace-rtk shape
// (mac-tx-ctrl design-doc). Each code span carries '\|', the plain-text pipe
// next to it too (v3.24.0; '&#124;' before), and the row still declares three
// columns.
{
  const t = table(
    tr(th({}, '判斷'), th({}, '條件'), th({}, '來源')),
    [
      tr(td({}, '送出 PAUSE 的水位判斷'),
        td({}, '以 RX 側 ', el('code', {}, 'rxc_fc_inbw | rxc_flowctrl'), ' 為滿'),
        td({}, '外部')),
      tr(td({}, 'a|b'),
        td({}, el('code', {}, 'cur_pfc[n] = (rg_pfc_req[n] | pfc_req[n]) & rg_pfc_pri_en[n]')),
        td({}, '內部')),
    ]
  );
  const { md, unsupported } = tableMd.serializeTable(t);
  assert.deepStrictEqual(unsupported, [], 'code-pipe cells: must stay WYSIWYG-editable');
  assertGateCompatTable(md, 'code-pipe cells');
  assert.ok(md.includes('`rxc_fc_inbw \\| rxc_flowctrl`') && md.includes('| a\\|b |'),
    'code-pipe cells: each pipe takes its own escape, got:\n' + md);
}

// ── representative serializeInline() outputs (non-table context) ─────────
// serializeInline() output becomes ONE line of the emitted document (a
// paragraph/heading's own line, or — via table-md.js's serializeRow() above
// — one '|'-delimited field of a table row); the trailing-whitespace
// invariant applies here too, independent of the table-row-shape rules
// above (which don't apply outside a table emission).

{
  const p = el('p', {}, 'a ', el('strong', {}, 'b'), ' c ', el('code', {}, 'd'), ' ',
    el('a', { href: 'http://x' }, 'e'));
  const { md } = inlineMd.serializeInline(p);
  assertNoTrailingWhitespace(md, 'paragraph inline content');
}

{
  // citation form — exercises the [[...]] round-trip path.
  const p = el('p', {}, el('a', { href: '#ref-1' }, '[ref-1, §2]'));
  const { md } = inlineMd.serializeInline(p);
  assertNoTrailingWhitespace(md, 'citation inline content');
}

// ── representative serializeBlocks() outputs (Task 3 additions) ──────────
// S1: the DOM these run against is the FLAT block sequence lib/md2doc.js now
// emits (data-indent carries the nesting; there is no container element left).
// The ASSERTIONS and the expected strings are deliberately unchanged — only
// how the input DOM is built and which serializer entry point is called.

// 9. flat ul / renumbered ol — the common case.
{
  const { md } = listMd.serializeBlocks([
    liBlock({ id: '0' }, 'one'), liBlock({ id: '1' }, 'two'), liBlock({ id: '2' }, 'three'),
  ]);
  assertGateCompatList(md, 'flat ul');
  assertGateCompatListRoundTrips(md, 'flat ul');
}
{
  // renumbering matters here regardless of source order/gaps — the gate
  // must always see a clean 1..n sequence, never a stale start value.
  const { md } = listMd.serializeBlocks([
    liBlock({ id: '0', type: 'ol' }, 'a'),
    liBlock({ id: '1', type: 'ol' }, 'b'),
    liBlock({ id: '2', type: 'ol' }, 'c'),
  ]);
  assertGateCompatList(md, 'renumbered ol');
  assertGateCompatListRoundTrips(md, 'renumbered ol');
  assert.ok(md.startsWith('1. '), 'renumbered ol must start at 1: ' + md);
}

// 10. deep mixed nesting (ul > ol > ul) — every line, at every depth, must
// still satisfy the marker/indent contract and the no-blank-line rule.
{
  const { md } = listMd.serializeBlocks([
    liBlock({ id: '0', type: 'ul', indent: 0 }, 'top'),
    liBlock({ id: '1', type: 'ol', indent: 1 }, 'mid a'),
    liBlock({ id: '2', type: 'ol', indent: 1 }, 'mid b'),
    liBlock({ id: '3', type: 'ul', indent: 2 }, 'deep x'),
    liBlock({ id: '4', type: 'ul', indent: 2 }, 'deep y'),
    liBlock({ id: '5', type: 'ul', indent: 0 }, 'top two'),
  ]);
  assertGateCompatList(md, 'deep mixed nesting');
  assertGateCompatListRoundTrips(md, 'deep mixed nesting');
}

// 11. CRITICAL regression guard — a nested list under an OL item ('1. ' is
// 3 columns wide, wider than the old flat 2-space indent). This is
// exactly the shape the controller ruling's Critical-1 finding covered:
// under the old flat-2-space indent this de-nests on re-parse into
// separate top-level list tokens instead of staying nested.
{
  const { md } = listMd.serializeBlocks([
    liBlock({ id: '0', type: 'ol', indent: 0 }, 'a'),
    liBlock({ id: '1', type: 'ul', indent: 1 }, 'b'),
    liBlock({ id: '2', type: 'ul', indent: 1 }, 'c'),
  ]);
  assertGateCompatList(md, 'ol-parent nested ul');
  assertGateCompatListRoundTrips(md, 'ol-parent nested ul');
}

// 12. task-item DOM shape: line-shape and round-trip invariants must hold for
// the flat blocks the editor actually produces, checkbox chrome included.
// §3.4 errata: the checkbox is NOT part of the marker width — a '- [ ] '
// parent still contributes 2 columns, so its child indents by 2.
{
  const { md } = listMd.serializeBlocks([
    liBlock({ id: '0', task: true, checked: false, indent: 0 }, 'todo item'),
    liBlock({ id: '1', indent: 1 }, 'nested item'),
    liBlock({ id: '2', indent: 0 }, 'plain item'),
  ]);
  assertGateCompatList(md, 'flat task-block shape');
  assertGateCompatListRoundTrips(md, 'flat task-block shape');
  assert.strictEqual(md, '- [ ] todo item\n  - nested item\n- plain item',
    'a task item contributes its BULLET width (2), not the checkbox width');
}

// 13. T8 item 5: a MULTI-LINE list item. The "every emitted line is a marker
// line" half of the contract above was written when a block owned exactly one
// source line. It stopped being true when the serializer learned to emit
// CONTINUATION lines: a hard-wrapped ("lazy continuation") item is 22% of this
// repo's own list items, its .ed-li-text holds a real newline, and
// serializeBlocks() re-indents every line after the first to the item's own
// CONTENT column. The contract is therefore restated, not relaxed — a
// continuation line has a column requirement of its own, and it is the strict
// one: one column too few and it lexes as a sibling item or as a lazy line of
// the WRONG item; four too many and it lexes as an indented code block.
{
  const { md, lineMeta, unsupported } = listMd.serializeBlocks([
    liBlock({ id: '0' }, 'alpha one\ncontinued two'),
    liBlock({ id: '1', type: 'ol', indent: 1 }, 'child'),
    liBlock({ id: '2' }, 'plain'),
  ]);
  assert.strictEqual(md, '- alpha one\n  continued two\n  1. child\n- plain',
    'fixture sanity: the continuation must land on the item\'s content column');
  assertGateCompatList(md, 'multi-line item', lineMeta);
  assertGateCompatListRoundTrips(md, 'multi-line item');
  // The emission is still gate-compatible, and the item is still reported as
  // MULTILINE — that flag is about which STRUCTURAL operations a caller may
  // run, not about whether the markdown is well-formed. Conflating the two is
  // what once made a fifth of every real document read-only.
  assert.ok(unsupported.indexOf('MULTILINE') !== -1,
    'a multi-line item is still reported for structural gating, got: ' + JSON.stringify(unsupported));
}

// 13b. The restated contract must still BITE. A gate assertion that accepts
// everything is worse than none — it reads as coverage. Each shape below is
// one of the three ways a continuation line goes wrong, and each must be
// rejected; the correct one must be accepted.
{
  const rejects = (md, why) => {
    assert.throws(() => assertGateCompatList(md, 'negative'), /content column|nothing precedes/,
      'assertGateCompatList must reject ' + why + ': ' + JSON.stringify(md));
  };
  // one column short: marked lexes this as a LAZY line of the wrong item
  rejects('- alpha\n continued\n- plain', 'a continuation one column short');
  // four columns long: marked lexes this as an INDENTED CODE BLOCK
  rejects('- alpha\n      continued\n- plain', 'a continuation four columns too far');
  // no marker line yet
  rejects('  orphan\n- alpha', 'a continuation with nothing before it');
  // and the correct shape is accepted, including under a 3-column '1. ' parent
  assertGateCompatList('1. alpha\n   continued\n2. plain', 'positive control');
  // lineMeta disagreement is caught even when the columns happen to be right
  assert.throws(
    () => assertGateCompatList('- alpha\n  continued', 'meta mismatch',
      [{ blockId: '0', marker: '- ' }, { blockId: '1', marker: '' }]),
    /SAME block/,
    'a continuation attributed to a DIFFERENT block must be rejected');
}

// 14. spec §3.12: a HARD BREAK must clear the gate in both emission contexts.
// This is the assertion that decided the backslash form. The two-space form is
// markdown's other hard-break spelling and it FAILS here — trailing whitespace
// is the one thing this fossilized contract has never allowed, and the contract
// covers serializeInline()'s output as well as list emissions, so the paragraph
// case is bound by it too. Both halves are pinned: the form that is used, and
// the form that cannot be.
{
  const hardBr = () => el('br', { 'data-hard-break': '1' });
  // (a) paragraph context
  const para = inlineMd.serializeInline(el('p', {}, 'one', hardBr(), 'two')).md;
  assert.strictEqual(para, 'one\\\ntwo');
  assertNoTrailingWhitespace(para, 'hard break in a paragraph');
  // (b) list context — line shape, continuation column and re-lex all hold
  const { md, lineMeta } = listMd.serializeBlocks([
    liBlock({ id: '0' }, 'one', hardBr(), 'two'),
    liBlock({ id: '1' }, 'plain'),
  ]);
  assert.strictEqual(md, '- one\\\n  two\n- plain',
    'the continuation lands on the item\'s content column, exactly as a lazy one does');
  assertGateCompatList(md, 'hard break in a list item', lineMeta);
  assertGateCompatListRoundTrips(md, 'hard break in a list item');
  // (c) and it is still a hard break after the round trip, not a literal
  //     backslash and not a literal '<br>'
  const item = marked.lexer(md)[0].items[0];
  assert.ok(item.tokens[0].tokens.some((t) => t.type === 'br'),
    'the re-lexed item must contain a `br` token, got: ' +
    JSON.stringify(item.tokens[0].tokens.map((t) => t.type)));
  assert.ok(md.indexOf('<br>') === -1, 'no literal <br> may be emitted for a hard break');
  // (d) THE CONTROL: the two-space spelling is rejected by this very contract.
  //     Without this, "we chose backslash" reads as a preference rather than
  //     the forced move it is.
  assert.throws(() => assertNoTrailingWhitespace('one  \ntwo', 'two-space form'),
    /ends in whitespace/,
    'the two trailing spaces form is gate-illegal — that is why §3.12 mandates backslash');
}

console.log('gate-compat.test.js OK');
