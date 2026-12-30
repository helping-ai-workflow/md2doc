'use strict';
const assert = require('assert');
const { marked } = require('marked');
const { serializeList, serializeBlocks, STRUCTURAL_ONLY_UNSUPPORTED } =
  require('../lib/editor/list-md.js');

// minimal element stub — same pattern as test/table-md.test.js / test/inline-md.test.js
function el(name, attrs, ...children) {
  const a = attrs || {};
  const classes = (a.class || '').split(/\s+/).filter(Boolean);
  return {
    nodeType: 1, nodeName: name.toUpperCase(),
    childNodes: children.map(c => typeof c === 'string' ? { nodeType: 3, textContent: c } : c),
    getAttribute: (k) => a[k] !== undefined ? a[k] : null,
    classList: { contains: (c) => classes.indexOf(c) !== -1 },
    get textContent() {
      return this.childNodes.map(c => c.textContent).join('');
    },
  };
}
function text(s) { return { nodeType: 3, textContent: s }; }
function li(...children) { return el('li', {}, ...children); }
function ul(...children) { return el('ul', {}, ...children); }
function ol(...children) { return el('ol', {}, ...children); }

// flat block helpers — the shape lib/md2doc.js will emit in Task 3
function liBlock({ id = '0', type = 'ul', task = false, checked = null, indent = 0, armed = false }, ...inner) {
  const kids = [el('span', { class: 'ed-li-marker' }, '\u2022')];
  if (task) kids.push(el('span', { class: 'ed-li-check', 'data-checked': checked ? '1' : '0' }));
  kids.push(el('div', { class: armed ? 'ed-li-text ed-wys-armed' : 'ed-li-text' }, ...inner));
  return el('div', {
    class: 'ed-block', 'data-block-id': id, 'data-block-type': 'li',
    'data-list-type': type, 'data-task': task ? '1' : '0', 'data-indent': String(indent),
  }, ...kids);
}

marked.setOptions({ gfm: true, breaks: false });

// ── structural round-trip helper ──────────────────────────────────────────
// Extracts a minimal (ordered / item-count / nesting-depth / nesting-type)
// structure tree, once from the hand-built DOM stub (the actual source of
// truth for a test case) and once from marked.lexer()'s re-parse of the
// REAL emitted md — never a hand-authored parallel markdown string (that
// was test 3b's earlier mistake: it re-typed an "expected" markdown string
// instead of round-tripping the md serializeList() actually produced,
// which cannot catch a de-nesting bug in the emitted indent).

function elementChildren(node) {
  const out = [];
  for (let i = 0; i < node.childNodes.length; i++) {
    const c = node.childNodes[i];
    if (c.nodeType === 1) out.push(c);
  }
  return out;
}

function domListStructure(listEl) {
  return {
    ordered: listEl.nodeName === 'OL',
    items: elementChildren(listEl).filter((c) => c.nodeName === 'LI').map((liEl) => {
      const nested = elementChildren(liEl).filter((c) => c.nodeName === 'UL' || c.nodeName === 'OL');
      return { nested: nested.map(domListStructure) };
    }),
  };
}

function lexListStructure(token) {
  return {
    ordered: !!token.ordered,
    items: (token.items || []).map((item) => {
      const nestedTokens = (item.tokens || []).filter((t) => t.type === 'list');
      return { nested: nestedTokens.map(lexListStructure) };
    }),
  };
}

// Serializes listEl, asserts no unsupported flags, then re-lexes the REAL
// emitted md with marked.lexer() and asserts the re-parsed structure
// (ordered/item-count/nesting depth/nesting type — text content excluded
// on purpose, this is a structural check) matches the DOM this test built.
// Returns the emitted md for callers that also want to assert its exact
// text.
function assertRoundTrips(listEl, label) {
  const { md, unsupported } = serializeList(listEl);
  assert.deepStrictEqual(unsupported, [], label + ': expected no unsupported, got ' + JSON.stringify(unsupported) + '\nmd:\n' + md);
  const lexed = marked.lexer(md);
  assert.strictEqual(lexed.length, 1, label + ': expected exactly ONE top-level list token after re-lex (a de-nesting bug splits this), got ' + lexed.length + ' top-level tokens — md:\n' + md);
  assert.strictEqual(lexed[0].type, 'list', label + ': expected the sole top-level token to be a list, got ' + lexed[0].type + ' — md:\n' + md);
  assert.deepStrictEqual(lexListStructure(lexed[0]), domListStructure(listEl),
    label + ': round-trip structure mismatch (ordered/item-count/nesting) — md:\n' + md);
  return md;
}

// 1. flat ul
{
  const md = assertRoundTrips(ul(li('item one'), li('item two'), li('item three')), 'flat ul');
  assert.strictEqual(md, [
    '- item one',
    '- item two',
    '- item three',
  ].join('\n'));
}

// 2. ordered list renumbers 1..n regardless of any DOM `start`
{
  const md = assertRoundTrips(ol(li('three'), li('four'), li('five')), 'renumbered ol');
  assert.strictEqual(md, [
    '1. three',
    '2. four',
    '3. five',
  ].join('\n'));
}

// 3. 3-deep nesting indent — verified against marked's real DOM shape
// (nested <ul>/<ol> is a trailing child of the parent <li>, not a sibling).
// All ancestor markers here are UL's fixed-width '- ' (2 columns), so the
// accumulated-marker-width indent and the old flat-2-space indent happen
// to coincide — this case does not by itself exercise the OL-parent fix,
// see the ol>li>ul / ol>li>ol / 3-deep-mixed / two-digit cases below for
// that.
{
  const list = ul(
    li('item one'),
    li('item two', ul(
      li('nested a'),
      li('nested b', ol(
        li('deep 1'),
        li('deep 2')
      ))
    )),
    li('item three')
  );
  const md = assertRoundTrips(list, '3-deep nesting (ul>li>ul>li>ol)');
  assert.strictEqual(md, [
    '- item one',
    '- item two',
    '  - nested a',
    '  - nested b',
    '    1. deep 1',
    '    2. deep 2',
    '- item three',
  ].join('\n'));
}

// 4. item with <br> and inline marks
{
  const list = ul(li('a ', el('strong', {}, 'bold'), ' ', el('br', {}), 'line two'));
  const { md, unsupported } = serializeList(list);
  assert.deepStrictEqual(unsupported, []);
  assert.strictEqual(md, '- a **bold** <br>line two');
}

// 5. mixed ol-in-ul — nested OL's own markers indent by the UL parent's
// fixed 2-column '- ' width.
{
  const md = assertRoundTrips(ul(li('a', ol(li('b'), li('c')))), 'ol-in-ul');
  assert.strictEqual(md, ['- a', '  1. b', '  2. c'].join('\n'));
}

// 5b. CRITICAL fix — ol>li>ul: a nested UL under an OL item must be
// indented by the OL item's OWN marker width ('1. ' = 3 columns), not a
// flat 2. Under the old flat-2-space scheme this de-nests on re-parse
// (verified directly against marked.lexer(): '1. a\n  - b' re-lexes as
// TWO separate top-level list tokens instead of one nested structure) —
// assertRoundTrips() below is exactly the regression guard for that.
{
  const md = assertRoundTrips(ol(li('a', ul(li('b'), li('c')))), 'ol>li>ul');
  assert.strictEqual(md, ['1. a', '   - b', '   - c'].join('\n'));
}

// 5c. CRITICAL fix — ol>li>ol: same de-nesting risk, nested list is
// itself ordered too.
{
  const md = assertRoundTrips(ol(li('a', ol(li('b'), li('c')))), 'ol>li>ol');
  assert.strictEqual(md, ['1. a', '   1. b', '   2. c'].join('\n'));
}

// 5d. CRITICAL fix — 3-deep mixed ul>li>ol>li>ul: indent must accumulate
// through EVERY ancestor's own marker width, not just the immediate
// parent's (2 for the outer '- ', then +3 for the '1. ' OL item, giving a
// 5-column indent for the innermost UL — not a flat 4).
{
  const list = ul(li('a', ol(li('b', ul(li('c'), li('d'))))));
  const md = assertRoundTrips(list, '3-deep mixed (ul>li>ol>li>ul)');
  assert.strictEqual(md, [
    '- a',
    '  1. b',
    '     - c',
    '     - d',
  ].join('\n'));
}

// 5e. CRITICAL fix — two-digit marker width: item 10's marker is '10. '
// (4 columns, one wider than every single-digit item above it), so ITS
// OWN nested list must indent by 4, not the 3 that would suffice for
// items 1-9.
{
  const items = [];
  for (let i = 1; i <= 9; i++) items.push(li('item' + i));
  items.push(li('item10', ul(li('x'))));
  const md = assertRoundTrips(ol(...items), 'two-digit marker width (10.)');
  const lines = md.split('\n');
  assert.strictEqual(lines[9], '10. item10');
  assert.strictEqual(lines[10], '    - x');
}

// 6. unsupported: checkbox input (task list) — flagged via inline-md.js's
// own default unhandled-element branch, no special-case in list-md.js.
// The dropped <input>'s leading whitespace is trimmed from the item text
// (minor fix), so the emitted line has exactly one space after the
// marker, not two.
{
  const list = ul(li(el('input', { type: 'checkbox', disabled: '' }), ' todo'));
  const { md, unsupported } = serializeList(list);
  assert.ok(unsupported.includes('INPUT'), 'checkbox input must be reported unsupported');
  assert.strictEqual(md, '- todo', 'dropped checkbox must not leave a stray double space');
}

// 6b. unsupported: non-LI child of a UL/OL
{
  const list = ul(el('div', {}, 'stray'));
  const { unsupported } = serializeList(list);
  assert.ok(unsupported.includes('DIV'), 'non-LI child must be reported unsupported');
}

// 6c. IMPORTANT fix — stray NON-whitespace text node directly between two
// <li>s (not marked's own insignificant "\n" artifact) must be flagged,
// not silently dropped.
{
  const list = ul(li('a'), text('stray'), li('b'));
  const { unsupported } = serializeList(list);
  assert.ok(unsupported.includes('TEXT'), 'stray non-blank text node between <li>s must be reported unsupported');
}

// 6d. regression guard: a genuinely blank (whitespace-only, containing a
// newline) text node directly between two <li>s is still silently
// skipped — this is the same marked pretty-print artifact isBlankText()
// already recognizes inside an <li>, just here at the list level.
{
  const list = ul(li('a'), text('\n'), li('b'));
  const { md, unsupported } = serializeList(list);
  assert.deepStrictEqual(unsupported, []);
  assert.strictEqual(md, ['- a', '- b'].join('\n'));
}

// 7. no trailing whitespace on any line, even when item text itself
// carries a trailing space.
{
  const list = ul(li('trailing space '), li('normal'));
  const { md } = serializeList(list);
  md.split('\n').forEach((line) => {
    assert.strictEqual(line, line.replace(/[ \t]+$/, ''),
      'line has trailing whitespace: ' + JSON.stringify(line));
  });
}

// 8. loose list (marked's <p>-wrapped item, per real renderer finding —
// this task's decision: degrade to unsupported 'P', item text still
// best-effort serialized).
{
  // models marked's real loose-list DOM shape:
  // <li><p>item one</p></li>  (trailing insignificant whitespace text
  // node included, mirroring what a real DOM parser produces — see
  // module header)
  const list = ul(
    li(el('p', {}, 'item one'), text('\n')),
    li(el('p', {}, 'item two'), text('\n'), ul(li('nested a')))
  );
  const { md, unsupported } = serializeList(list);
  assert.ok(unsupported.includes('P'), 'loose list item must be reported unsupported');
  assert.strictEqual(md, ['- item one', '- item two', '  - nested a'].join('\n'));
  // no blank line anywhere, and no leaked literal newline from the dropped
  // insignificant whitespace text node
  assert.ok(!md.includes('\n\n'), 'no blank line inside emitted block');
  md.split('\n').forEach((line) => assert.strictEqual(line, line.replace(/[ \t]+$/, '')));
}

// gate-compat: every emitted line matches /^ *(-|\d+\.) / (indent is
// ancestor-marker-width accumulated, not a fixed multiple of 2 — see
// module header's INDENT note).
{
  const list = ul(
    li('a', ul(li('b', ol(li('c'), li('d')))))
  );
  const { md } = serializeList(list);
  md.split('\n').forEach((line) => {
    assert.ok(/^ *(-|\d+\.) /.test(line), 'line fails gate marker regex: ' + JSON.stringify(line));
  });
}

// gate-compat: no blank lines inside the emitted block for a deep mixed list
{
  const list = ul(
    li('a', ul(li('b'), li('c', ol(li('d'), li('e'))))),
    li('f')
  );
  const { md } = serializeList(list);
  assert.ok(!md.includes('\n\n'), 'no blank line inside emitted block');
}

// 9. ed-li-text wrapper is unwrapped, not flagged as unsupported
{
  const liEl = el('LI', { 'data-block-id': '0' }, el('DIV', { class: 'ed-li-text' }, text('hi')));
  const r = serializeList(el('UL', {}, liEl));
  assert.strictEqual(r.md, '- hi');
  assert.deepStrictEqual(r.unsupported, []);
}

// 10. checkbox span is consumed into the task marker, not flagged unsupported
{
  const cli = el('LI', { 'data-block-id': '0' },
    el('SPAN', { class: 'ed-li-check', 'data-checked': '1' }),
    el('DIV', { class: 'ed-li-text' }, text('done'))
  );
  const r10 = serializeList(el('UL', {}, cli));
  assert.strictEqual(r10.md, '- [x] done');
  assert.deepStrictEqual(r10.unsupported, [],
    'the consumed checkbox span must NOT be reported unsupported');
}

// 11 / 11b. MIGRATED (2026-08-29). These two used to assert a 6-column
// ('- [ ] ') and 7-column ('1. [x] ') child indent, i.e. the full marker
// width. That was wrong and shipped: the checkbox is a GFM construct parsed
// from the item's CONTENT, not part of the CommonMark list marker, so the
// child's content column is where the BULLET ends (2 and 3). Emitting 6/7 put
// the child outside marked's acceptance window ('- [ ] ' accepts 2..5,
// '1. [ ] ' 3..6) and the child list was absorbed into the parent item as
// literal text — silent data corruption on one commit.
//
// These cases are the reason the bug survived three reviews: they asserted
// the emitted STRING and never fed it back through marked, so they could only
// ever confirm whatever the serializer already did. The migration therefore
// keeps both shapes, corrects the expectations, and adds the round-trip
// assertion that would have caught it. Spec §3.4 carries the matching errata.
function assertTaskChildNests(listName, pliChecked, expectedMd, label) {
  const pli = el('LI', { 'data-block-id': '0' },
    el('SPAN', { class: 'ed-li-check', 'data-checked': pliChecked }),
    el('DIV', { class: 'ed-li-text' }, text('parent')),
    el('UL', {},
      el('LI', { 'data-block-id': '1' }, el('DIV', { class: 'ed-li-text' }, text('kid')))
    )
  );
  const md = serializeList(el(listName, {}, pli)).md;
  assert.strictEqual(md, expectedMd, label);
  const item = marked.lexer(md)[0].items[0];
  assert.strictEqual((item.tokens || []).filter((t) => t.type === 'list').length, 1,
    label + ' — the child must re-lex as a NESTED list token, got item text:\n' +
    JSON.stringify(item.text));
  assert.ok(!/^ {4}/m.test(item.text || ''),
    label + ' — the child must never come back as an indented code block');
}

// 11. unordered task child indent = the BULLET width (2), not the marker's 6
{
  assertTaskChildNests('UL', '0', '- [ ] parent\n  - kid',
    "a child under '- [ ] ' indents 2, not 6");
}

// 11b. ordered task child indent = the BULLET width (3), not the marker's 7
{
  assertTaskChildNests('OL', '1', '1. [x] parent\n   - kid',
    "a child under '1. [x] ' indents 3, not 7");
}

// 12. per-li attribution: unsupported names carry the li's blockId
{
  const badLi = el('LI', { 'data-block-id': '2' },
    el('DIV', { class: 'ed-li-text' }, el('VIDEO', {}))
  );
  const rb = serializeList(el('UL', {}, badLi));
  assert.deepStrictEqual(rb.unsupportedByLi, [{ blockId: '2', names: ['VIDEO'] }]);
  // the flat `unsupported` list and the emitted md must agree with the per-li
  // attribution: VIDEO dropped, the now-empty li serialized to a bare marker.
  assert.deepStrictEqual(rb.unsupported, ['VIDEO']);
  assert.strictEqual(rb.md, '-',
    'a li whose only content was a dropped VIDEO serializes to a bare marker');
}

// 13. ordered task item round-trips as task: true (RULING F-N — the ordered
// branch must not swallow the checkbox; bullet '1. ' and checkbox '[x] '
// are independent parts, yielding '1. [x] done', not '1. done')
{
  const otli = el('LI', { 'data-block-id': '3' },
    el('SPAN', { class: 'ed-li-check', 'data-checked': '1' }),
    el('DIV', { class: 'ed-li-text' }, text('done'))
  );
  const otr = serializeList(el('OL', {}, otli));
  assert.strictEqual(otr.md, '1. [x] done');
  const lexedOt = marked.lexer(otr.md);
  assert.strictEqual(lexedOt[0].items[0].task, true, 'ordered task item must re-lex as task: true');
}

// 14. loose item via ed-li-text: .ed-li-text containing a single <p> must
// still trigger loose-item detection (the unwrap feeds the SAME contentNodes
// list — RULING F-M serializer-side test)
{
  const looseLi = el('LI', { 'data-block-id': '4' },
    el('DIV', { class: 'ed-li-text' }, el('P', {}, text('paragraph')))
  );
  const looseR = serializeList(el('UL', {}, looseLi));
  assert.ok(looseR.unsupported.includes('P'), 'loose item via ed-li-text must report P unsupported');
}

// ── S1 Task 2: flat-run serializer (serializeBlocks) ─────────────────────
// The tree serializeList() above is untouched; these drive the additive
// linear serializer that Task 3's flat renderer will feed.

// 15. flat serializer: one line per block, indent by accumulated marker widths
{
  const blocks = [
    liBlock({ id: '0', type: 'ol', indent: 0 }, 'nine'),
    liBlock({ id: '1', type: 'ul', indent: 1 }, 'child'),
  ];
  const { md, unsupported } = serializeBlocks(blocks);
  assert.deepStrictEqual(unsupported, []);
  assert.strictEqual(md, '1. nine\n   - child',
    'a child under a `1. ` marker indents by that marker\'s own width (3), not a flat 2');
}

// 16. '10. ' is 4 columns wide — the child must follow it, or marked re-parses
// the child as a separate top-level list.
{
  const blocks = [];
  for (let i = 0; i < 10; i++) blocks.push(liBlock({ id: String(i), type: 'ol', indent: 0 }, 'item' + i));
  blocks.push(liBlock({ id: '10', type: 'ul', indent: 1 }, 'child'));
  const { md } = serializeBlocks(blocks);
  assert.ok(md.endsWith('10. item9\n    - child'),
    'a child under a two-digit ordinal indents 4 columns, got:\n' + md);
}

// 17. ordered x task keeps both parts of the marker (RULING F-N)
{
  const blocks = [liBlock({ id: '0', type: 'ol', task: true, checked: false }, 'todo')];
  assert.strictEqual(serializeBlocks(blocks).md, '1. [ ] todo');
}

// 18. armed surfaces must serialize identically — the class is a token list
{
  const plain = serializeBlocks([liBlock({ id: '0' }, 'hello')]).md;
  const armed = serializeBlocks([liBlock({ id: '0', armed: true }, 'hello')]).md;
  assert.strictEqual(armed, plain, 'ed-wys-armed on .ed-li-text must not change serialization');
}

// 19. chrome is skipped, unknown elements are still flagged
{
  const withChrome = liBlock({ id: '0' }, 'hi');
  withChrome.childNodes.unshift(el('button', { class: 'ed-handle' }, '\u283f'));
  withChrome.childNodes.unshift(el('button', { class: 'ed-insert' }, '\uff0b'));
  assert.deepStrictEqual(serializeBlocks([withChrome]).unsupported, [],
    'gutter chrome must be invisible to the serializer');
  const withAlien = liBlock({ id: '0' }, 'hi');
  withAlien.childNodes.unshift(el('video', {}));
  assert.ok(serializeBlocks([withAlien]).unsupported.indexOf('VIDEO') !== -1,
    'an unknown element must still be flagged, not silently skipped');
}

// 20. run numbering restarts per run: a shallower li breaks the run (spec 3.8)
{
  const blocks = [
    liBlock({ id: '0', type: 'ol', indent: 0 }, 'a'),
    liBlock({ id: '1', type: 'ol', indent: 1 }, 'x'),
    liBlock({ id: '2', type: 'ol', indent: 0 }, 'b'),
    liBlock({ id: '3', type: 'ol', indent: 1 }, 'y'),
  ];
  const { md } = serializeBlocks(blocks);
  assert.strictEqual(md, '1. a\n   1. x\n2. b\n   1. y',
    'each parent starts a fresh nested run at 1, got:\n' + md);
}

// 21. a same-indent list-type change also breaks the run
{
  const blocks = [
    liBlock({ id: '0', type: 'ul', indent: 0 }, 'a'),
    liBlock({ id: '1', type: 'ol', indent: 0 }, 'b'),
    liBlock({ id: '2', type: 'ol', indent: 0 }, 'c'),
  ];
  assert.strictEqual(serializeBlocks(blocks).md, '- a\n1. b\n2. c');
}

// 22. lineMeta carries what 3.4's colDelta needs
{
  const { lineMeta } = serializeBlocks([
    liBlock({ id: '7', type: 'ol', indent: 0 }, 'a'),
    liBlock({ id: '8', type: 'ul', indent: 1 }, 'b'),
  ]);
  assert.deepStrictEqual(lineMeta, [
    { blockId: '7', indentPrefix: '', marker: '1. ' },
    { blockId: '8', indentPrefix: '   ', marker: '- ' },
  ]);
}

// 23. C1 — the task checkbox is GFM CONTENT, not part of the CommonMark list
// marker, so a child's content column is the BULLET's width ('- ' 2, '1. ' 3),
// NOT the full '- [ ] ' 6 / '1. [ ] ' 7. Measured against this repo's marked:
// a '- [ ] ' parent accepts child indents 2..5 and a '1. [ ] ' parent 3..6, so
// emitting 6/7 puts the child OUTSIDE the window — marked then absorbs it into
// the parent item as literal text and the nested list is destroyed on commit.
{
  const nestedCount = (md) => {
    const t = marked.lexer(md);
    if (!t[0] || t[0].type !== 'list') return 'NO-LIST';
    return (t[0].items[0].tokens || []).filter((x) => x.type === 'list').length;
  };

  const ulTask = serializeBlocks([
    liBlock({ id: '0', type: 'ul', task: true, checked: false }, 'todo'),
    liBlock({ id: '1', type: 'ul', indent: 1 }, 'child'),
  ]).md;
  assert.strictEqual(ulTask, '- [ ] todo\n  - child',
    "a child under '- [ ] ' indents by the BULLET width (2), not the marker width (6)");
  assert.strictEqual(nestedCount(ulTask), 1,
    'the child list must survive the round trip as a NESTED token, got:\n' + ulTask);

  const olTask = serializeBlocks([
    liBlock({ id: '0', type: 'ol', task: true, checked: true }, 'todo'),
    liBlock({ id: '1', type: 'ul', indent: 1 }, 'child'),
  ]).md;
  assert.strictEqual(olTask, '1. [x] todo\n   - child',
    "a child under '1. [ ] ' indents by the BULLET width (3), not the marker width (7)");
  assert.strictEqual(nestedCount(olTask), 1,
    'the child list must survive the round trip as a NESTED token, got:\n' + olTask);

  // the checkbox must still be emitted, and still re-lex as a task item
  assert.strictEqual(marked.lexer(olTask)[0].items[0].task, true,
    'narrowing the child indent must not drop the checkbox itself');
}

// 24. C2 — run rule (b) compares against the last block AT THAT DEPTH, not
// against the immediately previous block. A deeper item sitting between two
// same-depth blocks must not hide a list-type change: without this the ordinal
// fails to restart, the md re-lexes as <ol start="3">, 3.8 discards `start`,
// and the next commit renumbers to 1. — the document oscillates forever.
{
  const { md } = serializeBlocks([
    liBlock({ id: '0', type: 'ol', indent: 0 }, 'a'),
    liBlock({ id: '1', type: 'ol', indent: 1 }, 'x'),
    liBlock({ id: '2', type: 'ul', indent: 0 }, 'b'),
    liBlock({ id: '3', type: 'ol', indent: 1 }, 'y'),
    liBlock({ id: '4', type: 'ol', indent: 0 }, 'c'),
  ]);
  assert.strictEqual(md, '1. a\n   1. x\n- b\n  1. y\n1. c',
    'the ul@0 broke the ol run at depth 0, so the next ol@0 restarts at 1, got:\n' + md);
  const lexed = marked.lexer(md);
  const olTail = lexed[lexed.length - 1];
  assert.ok(!olTail.start || olTail.start === 1,
    'the trailing ol must not re-lex with a start offset, got start=' + olTail.start);
}

// 25. C2 one level down — same bug, depth 1 between depth-2 items
{
  const { md } = serializeBlocks([
    liBlock({ id: '0', type: 'ol', indent: 0 }, 'p'),
    liBlock({ id: '1', type: 'ol', indent: 1 }, 'x'),
    liBlock({ id: '2', type: 'ol', indent: 2 }, 'd'),
    liBlock({ id: '3', type: 'ul', indent: 1 }, 'u'),
    liBlock({ id: '4', type: 'ol', indent: 2 }, 'd2'),
    liBlock({ id: '5', type: 'ol', indent: 1 }, 'z'),
  ]);
  assert.ok(md.endsWith('\n   1. z'),
    'the ul@1 broke the ol run at depth 1, so the trailing ol@1 restarts at 1, got:\n' + md);
}

// 26. Minor 2 — 3.8 rule (c): a non-li block is a run terminator, never a
// silent '- <text>' line. Flag it, never swallow it.
{
  const notLi = el('div', {
    class: 'ed-block', 'data-block-id': '9', 'data-block-type': 'p', 'data-indent': '0',
  }, el('div', { class: 'ed-li-text' }, 'para'));
  const r = serializeBlocks([notLi]);
  assert.deepStrictEqual(r.unsupported, ['P'],
    'a non-li block must be flagged by its block type, got: ' + JSON.stringify(r.unsupported));
  assert.strictEqual(r.md, '', 'a non-li block must emit no line, got: ' + JSON.stringify(r.md));
  assert.deepStrictEqual(r.lineMeta, [], 'a non-li block must contribute no lineMeta');
}

// 27. TREE serializer (serializeList, NOT serializeBlocks) — same defect as
// case 23, and this is the path that shipped: a task item's nested child must
// indent by the BULLET's width. With the full marker width ('- [ ] ' = 6) the
// child lands outside marked's 2..5 acceptance window, gets absorbed into the
// parent item as literal text, and its now-4-space indent turns it into an
// indented CODE BLOCK — silent data corruption on a single commit.
{
  const taskParent = el('UL', {},
    el('LI', { 'data-block-id': '0' },
      el('SPAN', { class: 'ed-li-check', 'data-checked': '0' }),
      el('DIV', { class: 'ed-li-text' }, text('todo')),
      ul(li('child'))
    )
  );
  const r = serializeList(taskParent);
  assert.deepStrictEqual(r.unsupported, []);
  assert.strictEqual(r.md, '- [ ] todo\n  - child',
    "a nested child under '- [ ] ' indents by the bullet width (2), not 6");

  const lexed = marked.lexer(r.md);
  const item = lexed[0].items[0];
  assert.strictEqual((item.tokens || []).filter((t) => t.type === 'list').length, 1,
    'the child list must survive as a NESTED list token, got item text:\n' +
    JSON.stringify(item.text));
  assert.ok(!/^ {4}/m.test(item.text || ''),
    'the child must never come back as an indented code block, got:\n' +
    JSON.stringify(item.text));
  assert.strictEqual(item.task, true, 'the checkbox must survive the narrower indent');

  // ordered task parent: bullet '1. ' contributes 3
  const olTaskParent = el('OL', {},
    el('LI', { 'data-block-id': '0' },
      el('SPAN', { class: 'ed-li-check', 'data-checked': '1' }),
      el('DIV', { class: 'ed-li-text' }, text('todo')),
      ul(li('child'))
    )
  );
  const ro = serializeList(olTaskParent);
  assert.strictEqual(ro.md, '1. [x] todo\n   - child',
    "a nested child under '1. [ ] ' indents by the bullet width (3), not 7");
  assert.strictEqual(
    (marked.lexer(ro.md)[0].items[0].tokens || []).filter((t) => t.type === 'list').length, 1,
    'ordered task parent must keep its child nested too');
}

// 28. S1 / Task 3 regression: ONE BLOCK == ONE PHYSICAL LINE, even when the
// .ed-li-text surface carries marked's pretty-print whitespace. A LOOSE item is
// server-rendered as `<div class="ed-li-text">\n<p>text</p>\n</div>`, and
// inline-md.js's escapeText() has no reason to treat a text node's "\n"
// specially — so without the isBlankText() filter at the .ed-li-text unwrap ONE
// item emitted THREE physical lines. That breaks the gate's one-line-per-item
// contract AND desynchronises lineMeta from md.split('\n'), which the per-li
// degrade path in client.js indexes by position: the observed symptom was
// editing the item AFTER a loose blank writing a DIFFERENT item's line into it.
{
  const looseBlock = el('div', {
    class: 'ed-block', 'data-block-id': '0', 'data-block-type': 'li',
    'data-list-type': 'ul', 'data-task': '0', 'data-indent': '0',
  },
    el('span', { class: 'ed-li-marker' }, '\u2022'),
    el('div', { class: 'ed-li-text' }, text('\n'), el('p', {}, 'loose text'), text('\n'))
  );
  const r = serializeBlocks([looseBlock, liBlock({ id: '1' }, 'plain')]);
  assert.strictEqual(r.md.split('\n').length, 2,
    'two blocks must emit exactly two physical lines, got:\n' + JSON.stringify(r.md));
  assert.strictEqual(r.lineMeta.length, 2, 'lineMeta stays parallel to the emitted lines');
  r.md.split('\n').forEach((line, i) => {
    assert.ok(/^ *(-|\d+\.) ?/.test(line),
      'line ' + i + ' must still be a marker line: ' + JSON.stringify(line));
  });
  assert.strictEqual(r.md.split('\n')[1], '- plain',
    'the block AFTER the loose one must still own line index 1');
  // v3.11 (batch-2 §6): a loose item with ONE <p> is an ordinary item now —
  // its text is the paragraph's, and it is no longer reported unsupported.
  assert.strictEqual(r.md.split('\n')[0], '- loose text', 'the paragraph is the item text');
  assert.strictEqual(r.unsupported.indexOf('P'), -1,
    'a single-<p> loose item is no longer unsupported (it used to be, T2-B)');
  assert.deepStrictEqual(r.unsupportedByLi, [], 'nor per block');

  // Two <p> (a multi-paragraph item) still reach the inline serializer whole
  // and stay unsupported — out of batch 2's scope.
  const twoP = el('div', {
    class: 'ed-block', 'data-block-id': '0', 'data-block-type': 'li',
    'data-list-type': 'ul', 'data-task': '0', 'data-indent': '0',
  },
    el('span', { class: 'ed-li-marker' }, '•'),
    el('div', { class: 'ed-li-text' }, el('p', {}, 'one'), el('p', {}, 'two'))
  );
  assert.ok(serializeBlocks([twoP]).unsupported.indexOf('P') !== -1,
    'a two-paragraph item is still unsupported');

  // opts.blankBefore: the caller says where a blank line goes; lineMeta keeps
  // an entry for it (blockId null, blank: true) so it stays parallel.
  const seen = [];
  const rb = serializeBlocks([liBlock({ id: '0' }, 'a'), liBlock({ id: '1' }, 'b'), liBlock({ id: '2' }, 'c')], {
    blankBefore: (cur, prev) => { seen.push([cur.getAttribute('data-block-id'), prev && prev.getAttribute('data-block-id')]); return cur.getAttribute('data-block-id') !== '1'; },
  });
  assert.strictEqual(rb.md, '- a\n- b\n\n- c', 'a blank only where the caller asked, never before the first line');
  assert.strictEqual(rb.lineMeta.length, rb.md.split('\n').length, 'lineMeta parallel');
  assert.deepStrictEqual(rb.lineMeta[2], { blockId: null, indentPrefix: '', marker: '', blank: true });
  assert.deepStrictEqual(seen, [['1', '0'], ['2', '1']], 'asked with the item emitted before it');

  // A bare ' ' between inline nodes is NOT the artifact and must survive —
  // this is why isBlankText() (newline-requiring) is the right predicate and
  // isBlankBlockText() is not.
  const spaced = el('div', {
    class: 'ed-block', 'data-block-id': '0', 'data-block-type': 'li',
    'data-list-type': 'ul', 'data-task': '0', 'data-indent': '0',
  },
    el('span', { class: 'ed-li-marker' }, '\u2022'),
    el('div', { class: 'ed-li-text' }, el('strong', {}, 'a'), text(' '), el('em', {}, 'b'))
  );
  assert.strictEqual(serializeBlocks([spaced]).md, '- **a** *b*',
    'meaningful inter-inline spacing must NOT be swallowed by the artifact filter');
}

// 29. The original desync, restated for the RANGE model. A tight item with a
// lazy continuation renders as one text node holding a literal '\n'
// ('- a1' / '    cont' -> `<div class="ed-li-text">a1\ncont</div>`), which
// escapeText() emits verbatim. It legitimately owns TWO physical lines; what
// was broken was that `lineMeta` only had ONE entry for it, so a caller
// indexing md.split('\n') by lineMeta position addressed the continuation and
// overwrote the NEXT item's line. Fixed by making lineMeta per-LINE — not by
// refusing the item (see case 31 and spec §4.1: 文字編輯不受影響).
{
  const multi = el('div', {
    class: 'ed-block', 'data-block-id': '7', 'data-block-type': 'li',
    'data-list-type': 'ul', 'data-task': '0', 'data-indent': '1',
  },
    el('span', { class: 'ed-li-marker' }, '\u2022'),
    el('div', { class: 'ed-li-text' }, text('a1\ncont'))
  );
  const blocks = [
    liBlock({ id: '6', indent: 0 }, 'a'),
    multi,
    liBlock({ id: '8', indent: 1 }, 'a2'),
    liBlock({ id: '9', indent: 0 }, 'b'),
  ];
  const r = serializeBlocks(blocks);
  assert.strictEqual(r.md, '- a\n  - a1\n    cont\n  - a2\n- b',
    'the hard-wrapped item is emitted IN FULL, its continuation at its content ' +
    'column, got:\n' + JSON.stringify(r.md));
  assert.strictEqual(r.lineMeta.length, r.md.split('\n').length,
    'lineMeta must be parallel to the emitted LINES, which is the invariant the ' +
    'desync violated');
  assert.deepStrictEqual(r.lineMeta.map((m) => m.blockId), ['6', '7', '7', '8', '9'],
    'the hard-wrapped block owns two consecutive entries');
  // The trap the desync sprang: block 8's own line, located by its lineMeta
  // range rather than by its position among the blocks.
  const idx8 = [];
  r.lineMeta.forEach((m, k) => { if (m.blockId === '8') idx8.push(k); });
  assert.deepStrictEqual(idx8, [3]);
  assert.strictEqual(r.md.split('\n')[idx8[0]], '  - a2',
    "the sibling AFTER the hard-wrapped item must still resolve to its own line");
  assert.ok(r.unsupported.indexOf('MULTILINE') !== -1,
    'MULTILINE gates structural ops, got: ' + JSON.stringify(r.unsupported));
  assert.deepStrictEqual(r.unsupportedByLi, [],
    'MULTILINE must not be attributed per-li — that channel gates ARMING and the ' +
    'text-edit refusal');
  // superset invariant: every unsupportedByLi name also appears in unsupported
  r.unsupportedByLi.forEach((u) => u.names.forEach((n) => {
    assert.ok(r.unsupported.indexOf(n) !== -1, 'unsupported must stay a superset: ' + n);
  }));
}

// 30. I2: data-list-start restarts the ordinal, so two ADJACENT sibling list
// TOKENS at the same depth ('  1. x' then '  1) y' — a delimiter change starts
// a new list token) are two runs and both start at 1. Without it the second
// list is renumbered as a continuation of the first.
{
  const y = liBlock({ id: '2', type: 'ol', indent: 1 }, 'y');
  y.getAttribute = ((orig) => (k) => (k === 'data-list-start' ? '1' : orig(k)))(y.getAttribute);
  const r = serializeBlocks([
    liBlock({ id: '0', type: 'ul', indent: 0 }, 'a'),
    liBlock({ id: '1', type: 'ol', indent: 1 }, 'x'),
    y,
    liBlock({ id: '3', type: 'ul', indent: 0 }, 'd'),
  ]);
  assert.strictEqual(r.md, '- a\n  1. x\n  1. y\n- d',
    'a data-list-start block restarts its depth\'s ordinal, got:\n' + JSON.stringify(r.md));
}

// 31. Round 2: a block may own a contiguous RANGE of lines.
//
// Round 1 amputated multi-line items (truncate + mark unsupported), which made
// 22.4% of this repo's own list items read-only. Spec §4.1 only ever asked for
// a multi-line item to refuse STRUCTURAL operations — "文字編輯不受影響". So the
// item is emitted in full: its marker line plus one continuation line per extra
// physical line, each indented to the item's CONTENT COLUMN
// (indentPrefix + bullet width — the §3.4 errata width, checkbox excluded).
//
// The invariant that the original desync bug violated is now stated directly:
// lineMeta has ONE ENTRY PER EMITTED LINE, so several consecutive entries may
// share a blockId and a consumer maps a block to an INDEX RANGE.
{
  function multiBlock(opts, textWithNewlines) {
    const kids = [el('span', { class: 'ed-li-marker' }, '\u2022')];
    if (opts.task) kids.push(el('span', { class: 'ed-li-check', 'data-checked': '0' }));
    kids.push(el('div', { class: 'ed-li-text' }, text(textWithNewlines)));
    return el('div', {
      class: 'ed-block', 'data-block-id': opts.id, 'data-block-type': 'li',
      'data-list-type': opts.type || 'ul', 'data-task': opts.task ? '1' : '0',
      'data-indent': String(opts.indent || 0),
    }, ...kids);
  }

  // (a) top-level hard-wrapped item: continuation sits at the content column.
  {
    const r = serializeBlocks([
      multiBlock({ id: '0' }, 'alpha\ncont'),
      liBlock({ id: '1' }, 'bravo'),
    ]);
    assert.strictEqual(r.md, '- alpha\n  cont\n- bravo',
      'a hard-wrapped item keeps its continuation, indented to its content column, got:\n' +
      JSON.stringify(r.md));
    assert.strictEqual(r.lineMeta.length, r.md.split('\n').length,
      'lineMeta must carry one entry per EMITTED LINE');
    assert.deepStrictEqual(r.lineMeta.map((m) => m.blockId), ['0', '0', '1'],
      'the two lines of block 0 both bear its blockId');
    assert.strictEqual(r.lineMeta[0].marker, '- ', "the item's first line keeps its marker");
    assert.strictEqual(r.lineMeta[1].marker, '', 'a continuation line has no marker');
    assert.strictEqual(r.lineMeta[1].indentPrefix, '  ',
      'a continuation entry carries the CONTINUATION prefix');
  }

  // (b) nested under a bullet parent, and under an ordered parent — the
  //     continuation column follows the same accumulated-width rule as a child
  //     list's indent, and the checkbox is excluded from it (§3.4 errata).
  {
    assert.strictEqual(serializeBlocks([
      liBlock({ id: '0', indent: 0 }, 'a'),
      multiBlock({ id: '1', indent: 1 }, 'a1\ncont'),
    ]).md, '- a\n  - a1\n    cont');
    assert.strictEqual(serializeBlocks([
      liBlock({ id: '0', type: 'ol', indent: 0 }, 'a'),
      multiBlock({ id: '1', type: 'ol', indent: 1 }, 'x\ncont'),
    ]).md, '1. a\n   1. x\n      cont');
    assert.strictEqual(serializeBlocks([
      multiBlock({ id: '0', task: true }, 'todo\ncont'),
    ]).md, '- [ ] todo\n  cont',
      "the checkbox is content, not marker width — a task item's continuation " +
      'column is still the BULLET width');
  }

  // (c) MULTILINE is reported for the STRUCTURAL gate only. It must reach
  //     `unsupported` (which drives listRunSupportsStructuralEdit() and the
  //     per-li partial commit path) but NOT `unsupportedByLi`, which is what
  //     the arm check and the F-W text-edit refusal read — text editing a
  //     hard-wrapped item is explicitly unaffected (spec §4.1).
  {
    const r = serializeBlocks([
      multiBlock({ id: '0' }, 'alpha\ncont'),
      liBlock({ id: '1' }, 'bravo'),
    ]);
    assert.ok(r.unsupported.indexOf('MULTILINE') !== -1,
      'MULTILINE must be reported so structural ops refuse, got: ' + JSON.stringify(r.unsupported));
    assert.deepStrictEqual(r.unsupportedByLi, [],
      'MULTILINE must NOT be attributed per-li: that channel gates ARMING and the ' +
      'text-edit refusal, and text editing a hard-wrapped item is unaffected');
    assert.ok(STRUCTURAL_ONLY_UNSUPPORTED.indexOf('MULTILINE') !== -1,
      'the structural-only name list is exported so the client and the serializer cannot drift');
  }

  // (d) the emitted continuation must round-trip through marked as part of its
  //     OWN item — never an indented code block, never a sibling. (Content
  //     column exactly; content column + 4 would lex as code.)
  {
    const shapes = [
      ['- alpha\ncont', {}],
      ['a\ncont', { nest: true }],
    ];
    const r = serializeBlocks([
      liBlock({ id: '0', indent: 0 }, 'a'),
      multiBlock({ id: '1', indent: 1 }, 'x\ncont'),
      liBlock({ id: '2', indent: 1 }, 'y'),
    ]);
    const lexed = marked.lexer(r.md);
    assert.strictEqual(lexed.length, 1, 'one top-level list token, got ' + lexed.length + ':\n' + r.md);
    const sub = (lexed[0].items[0].tokens || []).filter((t) => t.type === 'list');
    assert.strictEqual(sub.length, 1, 'the sublist survives');
    assert.strictEqual(sub[0].items.length, 2, 'the continuation must NOT become a third item');
    assert.ok(/cont/.test(sub[0].items[0].text),
      "the continuation belongs to its own item's text, got: " + JSON.stringify(sub[0].items[0].text));
    assert.ok(!/^ {4}/m.test(sub[0].items[0].text || ''),
      'the continuation must never come back as an indented code block, got:\n' +
      JSON.stringify(sub[0].items[0].text));
    void shapes;
  }

  // (e) lineMeta.length === md.split('\n').length over every shape this task's
  //     reports discussed — single-line, nested, loose, task, ordered,
  //     hard-wrapped, and hard-wrapped-next-to-loose.
  {
    const shapes = [
      [liBlock({ id: '0' }, 'one'), liBlock({ id: '1' }, 'two')],
      [liBlock({ id: '0', type: 'ol' }, 'a'), liBlock({ id: '1', type: 'ol', indent: 1 }, 'x')],
      [liBlock({ id: '0', task: true, checked: true }, 'todo'), liBlock({ id: '1', indent: 1 }, 'kid')],
      [multiBlock({ id: '0' }, 'alpha\ncont')],
      [multiBlock({ id: '0' }, 'a\nb\nc'), liBlock({ id: '1' }, 'z')],
      [liBlock({ id: '0' }, 'a'), multiBlock({ id: '1', indent: 1 }, 'a1\ncont'),
       liBlock({ id: '2', indent: 1 }, 'a2'), liBlock({ id: '3' }, 'b')],
      [el('div', {
        class: 'ed-block', 'data-block-id': '0', 'data-block-type': 'li',
        'data-list-type': 'ul', 'data-task': '0', 'data-indent': '0',
      }, el('span', { class: 'ed-li-marker' }, '\u2022'),
         el('div', { class: 'ed-li-text' }, text('\n'), el('p', {}, 'loose'), text('\n'))),
       multiBlock({ id: '1' }, 'alpha\ncont')],
    ];
    shapes.forEach((blocks, i) => {
      const r = serializeBlocks(blocks);
      assert.strictEqual(r.lineMeta.length, r.md.split('\n').length,
        'shape ' + i + ': lineMeta must be parallel to the emitted lines, got ' +
        r.lineMeta.length + ' vs ' + r.md.split('\n').length + ':\n' + JSON.stringify(r.md));
      // and every entry must name a block that is actually in the span
      const ids = blocks.map((b) => b.getAttribute('data-block-id'));
      r.lineMeta.forEach((m) => assert.ok(ids.indexOf(m.blockId) !== -1,
        'shape ' + i + ': lineMeta entry names an unknown block ' + JSON.stringify(m.blockId)));
    });
  }

  // (f) a SIBLING's own commit range is still exact when a multi-line item sits
  //     before it — the index RANGE of entries bearing that blockId.
  {
    const r = serializeBlocks([
      liBlock({ id: '0', indent: 0 }, 'a'),
      multiBlock({ id: '1', indent: 1 }, 'a1\ncont'),
      liBlock({ id: '2', indent: 1 }, 'a2'),
      liBlock({ id: '3', indent: 0 }, 'b'),
    ]);
    const lines = r.md.split('\n');
    const rangeOf = (id) => {
      const idx = [];
      r.lineMeta.forEach((m, k) => { if (m.blockId === id) idx.push(k); });
      return idx;
    };
    assert.deepStrictEqual(rangeOf('1'), [1, 2], 'the multi-line item owns two consecutive lines');
    assert.deepStrictEqual(rangeOf('2'), [3], 'its sibling owns exactly one');
    assert.strictEqual(lines[3], '  - a2',
      "the sibling's own line is still addressable by its range, got:\n" + JSON.stringify(r.md));
  }
}

// 32. Round 6 — a CONTENT-FREE TASK item cannot take a line of its own.
// marked reads '[ ]' / '[x]' as a checkbox only when content follows ON THE
// SAME LINE, so the canonical '- [ ]\n  - b' form (which is right for a plain
// content-free item) downgrades the checkbox to the literal text '[ ]' and the
// state stops being machine-readable. Such an item is therefore carried as a
// PREFIX onto its child's line, restoring the source's own same-line form.
{
  // (a) task ancestor + child: one emitted line, carrying both markers. The
  // line belongs to the CHILD (the only one of the two that can be edited),
  // and its lineMeta indentPrefix is what physically precedes its marker.
  {
    const r = serializeBlocks([
      liBlock({ id: '0', task: true, checked: false, indent: 0 }),
      liBlock({ id: '1', indent: 1 }, 'b'),
    ]);
    assert.deepStrictEqual(r.unsupported, [], 'nothing unsupported here');
    assert.strictEqual(r.md, '- [ ] - b',
      'a content-free task item must prefix its child rather than take a line, got:\n' +
      JSON.stringify(r.md));
    assert.strictEqual(r.lineMeta.length, r.md.split('\n').length,
      'lineMeta must stay parallel to the emitted lines');
    assert.deepStrictEqual(r.lineMeta, [
      { blockId: '1', indentPrefix: '- [ ] ', marker: '- ' },
    ]);
    const lexed = marked.lexer(r.md);
    assert.strictEqual(lexed[0].items[0].task, true, 'the outer item is still a TASK item');
    assert.strictEqual(lexed[0].items[0].checked, false, 'unchecked state preserved');
    assert.strictEqual(
      (lexed[0].items[0].tokens || []).filter((t) => t.type === 'list').length, 1,
      'and the child is still nested inside it');
  }

  // (b) checked state and an ORDERED task parent (3-column bullet, checkbox
  // excluded from the width — spec §3.4 errata).
  {
    const r = serializeBlocks([
      liBlock({ id: '0', type: 'ol', task: true, checked: true, indent: 0 }),
      liBlock({ id: '1', indent: 1 }, 'b'),
    ]);
    assert.strictEqual(r.md, '1. [x] - b', 'ordered task parent keeps its checkbox, got:\n' + r.md);
    const lexed = marked.lexer(r.md);
    assert.strictEqual(lexed[0].items[0].checked, true, 'checked state preserved');
  }

  // (c) a task ancestor ABOVE a plain one: the plain item takes its own line,
  // with the task prefix standing in front of it, and the child follows at the
  // serializer's own column. marked reads the same tree as the source form.
  {
    const r = serializeBlocks([
      liBlock({ id: '0', task: true, checked: false, indent: 0 }),
      liBlock({ id: '1', indent: 1 }),
      liBlock({ id: '2', indent: 2 }, 'b'),
    ]);
    assert.strictEqual(r.md, '- [ ] -\n    - b',
      'mixed chain: task prefixes, plain takes a line, got:\n' + JSON.stringify(r.md));
    assert.strictEqual(r.lineMeta.length, r.md.split('\n').length,
      'lineMeta parallel across a merged line');
    assert.strictEqual(r.lineMeta[0].indentPrefix, '- [ ] ',
      "the merged line's indentPrefix is what physically precedes its marker");
    assert.strictEqual(marked.parse(r.md), marked.parse('- [ ] - - b'),
      'the mixed chain must be the same tree as the source same-line form');
  }

  // (d) NO child to attach to: the prefix is flushed onto a line of its own
  // rather than merged into a SIBLING, which would invent nesting.
  // MIGRATED by v3.15.0 T3 (R44): '- [ ]\n- b' -> '- [ ] \n- b'. The flushed
  // line keeps the one space after its checkbox: without it marked reads the
  // item as a plain one whose text is "[ ]" (measured), the next commit of it
  // writes `- \[ \]`, and an Enter at the end of a to-do item followed by
  // typing saved `- x\[ \]`.
  {
    const r = serializeBlocks([
      liBlock({ id: '0', task: true, checked: false, indent: 0 }),
      liBlock({ id: '1', indent: 0 }, 'b'),
    ]);
    assert.strictEqual(r.md, '- [ ] \n- b',
      'an empty task item with no child must not swallow its sibling, got:\n' +
      JSON.stringify(r.md));
    assert.strictEqual(r.lineMeta.length, 2, 'both items still own a line');
    assert.deepStrictEqual(r.lineMeta.map((m) => m.blockId), ['0', '1']);
    const items = marked.lexer(r.md)[0].items;
    assert.deepStrictEqual(items.map((i) => [i.task, i.text]), [[true, ''], [false, 'b']],
      'the empty item still reads back as a task, and the sibling stays a sibling');
  }

  // (e) trailing flush: an empty task item as the LAST block of the run.
  // MIGRATED by v3.15.0 T3 (R44): '- a\n- [x]' -> '- a\n- [x] ', same reason.
  {
    const r = serializeBlocks([
      liBlock({ id: '0', indent: 0 }, 'a'),
      liBlock({ id: '1', task: true, checked: true, indent: 0 }),
    ]);
    assert.strictEqual(r.md, '- a\n- [x] ', 'a trailing empty task item still emits, got:\n' + JSON.stringify(r.md));
    assert.strictEqual(r.lineMeta.length, r.md.split('\n').length, 'parallel');
    const items = marked.lexer(r.md)[0].items;
    assert.deepStrictEqual(items.map((i) => [i.task, i.checked]), [[false, undefined], [true, true]],
      'the empty item reads back as a checked task');
  }

  // (e2) v3.15.0 T3 (R44): the shape an Enter at the end of a to-do item
  // commits — its new, empty sibling — round-trips as a task.
  {
    const r = serializeBlocks([
      liBlock({ id: '0', task: true, checked: false, indent: 0 }, 'alpha'),
      liBlock({ id: '1', task: true, checked: false, indent: 0 }),
    ]);
    assert.strictEqual(r.md, '- [ ] alpha\n- [ ] ', 'got:\n' + JSON.stringify(r.md));
    assert.deepStrictEqual(marked.lexer(r.md)[0].items.map((i) => i.task), [true, true]);
  }

  // (f) a PLAIN content-free item is unchanged by all of the above — it still
  // takes the canonical line of its own (round 5).
  {
    const r = serializeBlocks([
      liBlock({ id: '0', indent: 0 }),
      liBlock({ id: '1', indent: 1 }, 'b'),
    ]);
    assert.strictEqual(r.md, '-\n  - b', 'plain content-free item keeps its own line, got:\n' + r.md);
  }
}

// ── Case 32: §3.4's bystander rule — a hard-wrapped li is REPLAYED, not
//    re-serialized, when the caller hands over its source lines. ───────────
{
  // (a) attribution: MULTILINE now names its owner, so a caller can ask the
  //     narrow §4.1 question ("is my TARGET hard-wrapped") instead of the
  //     run-wide one that made Tab unusable on real documents.
  {
    const r = serializeBlocks([
      liBlock({ id: '0', indent: 0 }, text('single')),
      liBlock({ id: '1', indent: 0 }, text('wrapped\ntail')),
    ]);
    assert.deepStrictEqual(r.multiLineBlockIds, ['1'],
      'only the hard-wrapped block is named');
    assert.ok(r.unsupported.indexOf('MULTILINE') !== -1,
      'the flat channel is unchanged — existing callers keep working');
  }

  // (b) the replay is byte-for-byte when nothing about the marker moved.
  //     Deliberately uses content the inline round trip would MANGLE: a
  //     bare '~' comes back escaped, which is the concrete defect measured
  //     on this repo's own CHANGELOG.md.
  {
    const src = ['- bit ~5px into the cell', '  and a **second** line'];
    const r = serializeBlocks([
      liBlock({ id: '0', indent: 0 }, text('bit ~5px into the cell\nand a second line')),
      liBlock({ id: '1', indent: 0 }, text('other')),
    ], { carryOver: { 0: src } });
    assert.strictEqual(r.md, src.join('\n') + '\n- other',
      'the replayed item keeps its own bytes, got:\n' + JSON.stringify(r.md));
    assert.strictEqual(r.lineMeta.length, r.md.split('\n').length,
      'lineMeta stays one entry per emitted line');
    assert.deepStrictEqual(r.lineMeta.map((m) => m.blockId), ['0', '0', '1']);
  }

  // (c) colDelta: an ordinal that widens from 3 columns to 4 must move the
  //     continuation line with it, or the continuation falls out of the item.
  //     (spec §3.4, "重編號造成的 marker 寬度變化本身就是必須套用的欄位差")
  {
    const blocks = [];
    for (let i = 0; i < 9; i++) {
      blocks.push(liBlock({ id: String(i), type: 'ol', indent: 0 }, text('x' + i)));
    }
    blocks.push(liBlock({ id: '9', type: 'ol', indent: 0 }, text('ten\ncont')));
    const r = serializeBlocks(blocks, { carryOver: { 9: ['9. ten', '   cont'] } });
    const out = r.md.split('\n');
    assert.strictEqual(out[9], '10. ten', 'the marker is re-stated, got: ' + out[9]);
    assert.strictEqual(out[10], '    cont',
      'the continuation moves by the same one column, got: ' + JSON.stringify(out[10]));
  }

  // (d) a nested bystander picks up its ancestor's indent prefix.
  {
    const r = serializeBlocks([
      liBlock({ id: '0', indent: 0 }, text('parent')),
      liBlock({ id: '1', indent: 1 }, text('kid\ncont')),
    ], { carryOver: { 1: ['- kid', '  cont'] } });
    assert.strictEqual(r.md, '- parent\n  - kid\n    cont',
      'colDelta +2 shifts both of the replayed lines, got:\n' + JSON.stringify(r.md));
  }

  // (e) declined when the arithmetic would be a guess: no marker on the
  //     source's first line means there is no old prefix to measure.
  {
    const r = serializeBlocks([
      liBlock({ id: '0', indent: 0 }, text('a\nb')),
    ], { carryOver: { 0: ['a', 'b'] } });
    assert.strictEqual(r.md, '- a\n  b',
      'falls back to the ordinary path rather than doubling the marker, got:\n' + r.md);
  }

  // (f) a block NOT named in carryOver is untouched by the feature.
  {
    const r = serializeBlocks([
      liBlock({ id: '0', indent: 0 }, text('a\nb')),
    ], { carryOver: { 7: ['- z'] } });
    assert.strictEqual(r.md, '- a\n  b');
  }
}

// ── v2.11.1: an EMPTY item that is the first child of a deeper nesting ────
// `- beta` + Enter + Tab produced `- beta\n  -`, and CommonMark does not read
// that `  -` as an empty list item at all: an EMPTY list item may not
// interrupt a paragraph, and a line of nothing but dashes standing at the
// parent's own CONTENT column is a SETEXT H2 UNDERLINE. marked (14.1.4)
// therefore returns `<li><h2>beta</h2></li>` — the new item is gone and the
// parent's text has been re-typed as a heading. Two ordinary keystrokes,
// silent content destruction.
//
// The bare '-' marker itself is not the bug and must stay: '- ' (with the
// trailing space) lexes as a PARAGRAPH, which is why BLOCK_SKELETONS.list is
// a bare marker in the first place. The hazard is positional — it exists only
// where the previous emitted line is the parent's own paragraph text at this
// line's column, i.e. exactly when this item is the FIRST item of a deeper
// nesting. There the marker gets a U+200B (zero-width space) body, which is
// content as far as the block lexer is concerned and invisible as far as the
// reader is concerned; everywhere else the bytes are unchanged.
{
  const ZWSP = '​';
  // (a) the reported shape.
  {
    const r = serializeBlocks([
      liBlock({ id: '0', indent: 0 }, 'alpha'),
      liBlock({ id: '1', indent: 0 }, 'beta'),
      liBlock({ id: '2', indent: 1 }),
    ]);
    assert.strictEqual(r.md, '- alpha\n- beta\n  - ' + ZWSP,
      'an empty first-child item must not serialise as a bare `  -`, got ' +
      JSON.stringify(r.md));
    const toks = marked.lexer(r.md + '\n');
    assert.deepStrictEqual(toks.map((t) => t.type), ['list'],
      're-lexing must give ONE list and no heading — a `heading` token here is `beta` ' +
      'swallowed by a setext underline. Got ' + JSON.stringify(toks.map((t) => t.type)));
    const items = toks[0].items;
    assert.strictEqual(items.length, 2, 'two top-level items, got ' + items.length);
    const nested = (items[1].tokens || []).filter((t) => t.type === 'list');
    assert.strictEqual(nested.length, 1,
      '`beta` must own exactly one nested list, got ' + nested.length +
      ' from ' + JSON.stringify(r.md));
    assert.strictEqual(nested[0].items.length, 1, 'the nested list holds the one empty item');
    assert.strictEqual(nested[0].items[0].text.replace(/​/g, ''), '',
      'and that item reads as empty once the escape is removed, got ' +
      JSON.stringify(nested[0].items[0].text));
  }
  // (b) an empty item at the SAME level as its predecessor is safe as a bare
  //     marker (the previous line is a list marker line, not a paragraph at
  //     this column) and must keep its existing bytes.
  {
    const r = serializeBlocks([
      liBlock({ id: '0', indent: 0 }, 'beta'),
      liBlock({ id: '1', indent: 1 }, 'x'),
      liBlock({ id: '2', indent: 1 }),
    ]);
    assert.strictEqual(r.md, '- beta\n  - x\n  -',
      'a sibling-position empty item keeps the bare marker, got ' + JSON.stringify(r.md));
    assert.strictEqual(marked.lexer(r.md + '\n').filter((t) => t.type === 'heading').length, 0,
      'and it still is not a setext underline');
  }
  // (c) top level, previous item at the same indent — unchanged.
  {
    const r = serializeBlocks([
      liBlock({ id: '0', indent: 0 }, 'alpha'),
      liBlock({ id: '1', indent: 0 }),
    ]);
    assert.strictEqual(r.md, '- alpha\n-',
      'a top-level empty item keeps the bare marker, got ' + JSON.stringify(r.md));
  }
  // (d) ORDERED: `1.` is not a run of dashes, so it was never ambiguous and
  //     must not grow an escape.
  {
    const r = serializeBlocks([
      liBlock({ id: '0', type: 'ol', indent: 0 }, 'beta'),
      liBlock({ id: '1', type: 'ol', indent: 1 }),
    ]);
    assert.strictEqual(r.md, '1. beta\n   1.',
      'an ordered empty first child needs no escape, got ' + JSON.stringify(r.md));
    assert.strictEqual(marked.lexer(r.md + '\n').filter((t) => t.type === 'heading').length, 0,
      'and it is not a setext underline either');
  }
  // (e) a TASK item's empty first child is already carried as a same-line
  //     prefix (it never emits a bare marker line), so it is untouched.
  {
    const r = serializeBlocks([
      liBlock({ id: '0', indent: 0 }, 'beta'),
      liBlock({ id: '1', task: true, indent: 1 }),
      liBlock({ id: '2', indent: 2 }, 'kid'),
    ]);
    assert.strictEqual(r.md, '- beta\n  - [ ] - kid',
      'the content-free task item stays a same-line prefix, got ' + JSON.stringify(r.md));
  }
  // (f) the escape is the serializer's own, so the serializer also removes it:
  //     an item whose surface holds nothing but U+200B is EMPTY, and must not
  //     come back as a top-level `- <U+200B>`.
  {
    const r = serializeBlocks([
      liBlock({ id: '0', indent: 0 }, 'alpha'),
      liBlock({ id: '1', indent: 0 }, ZWSP),
    ]);
    assert.strictEqual(r.md, '- alpha\n-',
      'a U+200B-only item is empty, got ' + JSON.stringify(r.md));
  }
  // (g) a NON-empty first child is untouched — the escape must not attach
  //     itself to real content.
  {
    const r = serializeBlocks([
      liBlock({ id: '0', indent: 0 }, 'beta'),
      liBlock({ id: '1', indent: 1 }, 'kid'),
    ]);
    assert.strictEqual(r.md, '- beta\n  - kid');
  }
}

// ── v3.13.1 T2 (F-1): an item whose text begins with a block marker is
//    written escaped; a bystander replayed from source is untouched. ────────
{
  const r = serializeBlocks([
    liBlock({ id: '0', indent: 0 }, text('## x')),
    liBlock({ id: '1', indent: 0 }, text('-5 dBm')),
  ], { carryOver: { 1: ['- -5 dBm'] } });
  assert.strictEqual(r.md, '- \\## x\n- -5 dBm', 'got:\n' + JSON.stringify(r.md));
  // The tree serializer (serializeList) escapes the same way.
  assert.strictEqual(serializeList(ul(li('> q'), li('1. x'))).md, '- \\> q\n- 1\\. x');
  // A spaced-dash thematic break as an item's text, and one behind a bullet.
  assert.strictEqual(serializeBlocks([
    liBlock({ id: '0', indent: 0 }, text('-- -')),
    liBlock({ id: '1', indent: 0 }, text('- -- -')),
  ]).md, '- \\-- -\n- \\- -- -');
}

// ── v3.17.3 A9 (R5): a run keeps the markers its own source lines use ──────
// Re-serialising after an edit to item 2: items 1 and 3 are bystanders
// (carried), item 2 is the edited one (re-serialised). Every item keeps the
// list's own bullet character / ordinal delimiter, and every result still
// re-lexes as ONE list.
{
  const run = (type, src) => serializeBlocks([
    liBlock({ id: '0', type }, 'a'),
    liBlock({ id: '1', type }, 'B'),
    liBlock({ id: '2', type }, 'c'),
  ], { carryOver: { 0: [src[0]], 2: [src[2]] } }).md;
  assert.strictEqual(run('ul', ['* a', '* b', '* c']), '* a\n* B\n* c');
  assert.strictEqual(run('ul', ['+ a', '+ b', '+ c']), '+ a\n+ B\n+ c');
  assert.strictEqual(run('ol', ['1) a', '2) b', '3) c']), '1) a\n2) B\n3) c');
  assert.strictEqual(serializeBlocks([
    liBlock({ id: '0', type: 'ol' }, 'a'),
    liBlock({ id: '1', type: 'ol' }, 'B'),
  ], { carryOver: { 0: ['1) a'] } }).md, '1) a\n2) B');
  assert.strictEqual(marked.lexer('* a\n* B\n* c\n').filter((t) => t.type === 'list').length, 1);
  assert.strictEqual(marked.lexer('1) a\n2) B\n3) c\n').filter((t) => t.type === 'list').length, 1);
  // A nested `*` under a `-` parent keeps both markers — editing the parent
  // (the child is carried) and editing the child (its own source line is
  // what opts.sourceMarker hands back, the way client.js answers it).
  const srcMarker = (el) => ({ 0: '-', 1: '*' })[el.getAttribute('data-block-id')];
  assert.strictEqual(serializeBlocks([
    liBlock({ id: '0', indent: 0 }, 'P'),
    liBlock({ id: '1', indent: 1 }, 'q'),
  ], { carryOver: { 1: ['  * q'] }, sourceMarker: srcMarker }).md, '- P\n  * q');
  assert.strictEqual(serializeBlocks([
    liBlock({ id: '0', indent: 0 }, 'p'),
    liBlock({ id: '1', indent: 1 }, 'Q'),
  ], { carryOver: { 0: ['- p'] }, sourceMarker: srcMarker }).md, '- p\n  * Q');
  // A new item (no source line at all) takes its run's marker; a run below a
  // different-marker run at the same depth keeps its own (two lists).
  assert.strictEqual(serializeBlocks([
    liBlock({ id: '0' }, 'a'),
    liBlock({ id: null }, 'new'),
    liBlock({ id: '1' }, 'b'),
  ], { carryOver: { 0: ['* a'], 1: ['* b'] } }).md, '* a\n* new\n* b');
  const two = [liBlock({ id: '0' }, 'a'), el('div', {
    class: 'ed-block', 'data-block-id': '1', 'data-block-type': 'li', 'data-list-type': 'ul',
    'data-task': '0', 'data-indent': '0', 'data-list-start': '1',
  }, el('div', { class: 'ed-li-text' }, 'c'))];
  assert.strictEqual(serializeBlocks(two, { carryOver: { 0: ['- a'], 1: ['* c'] } }).md, '- a\n* c');
  // A style the run's type cannot carry (a `*` source on an item that is now
  // ordered) is ignored, and no source at all is the canonical marker.
  assert.strictEqual(serializeBlocks([liBlock({ id: '0', type: 'ol' }, 'a')],
    { sourceMarker: () => '*' }).md, '1. a');
  assert.strictEqual(serializeBlocks([liBlock({ id: '0' }, 'a')]).md, '- a');
  // A task item keeps its bullet character in front of the checkbox.
  assert.strictEqual(serializeBlocks([
    liBlock({ id: '0', task: true }, 'a'),
    liBlock({ id: '1', task: true, checked: true }, 'B'),
  ], { carryOver: { 0: ['* [ ] a'] } }).md, '* [ ] a\n* [x] B');
}

// Review I1: the vote is tiered — the run's own carried items decide, then
// its re-serialised items; an item opts.foreign() names (moved in by the
// gesture) only when nobody else in its run has a source.
{
  const moved = (el) => el.getAttribute('data-block-id') === '0';
  assert.strictEqual(serializeBlocks([
    liBlock({ id: '0' }, 'moved'),
    liBlock({ id: '1' }, 'alpha'),
  ], { carryOver: { 0: ['* moved'], 1: ['- alpha'] }, foreign: moved }).md, '- moved\n- alpha');
  assert.strictEqual(serializeBlocks([
    liBlock({ id: '0' }, 'm1'), liBlock({ id: '3' }, 'm2'),
    liBlock({ id: '1' }, 'alpha'),
  ], { carryOver: { 0: ['* m1'], 3: ['* m2'], 1: ['- alpha'] },
    foreign: (el) => el.getAttribute('data-block-id') !== '1' }).md, '- m1\n- m2\n- alpha');
  // Carried beats re-serialised: an edited item whose source says `*` does not
  // outvote the carried `-` items of its run on a tie.
  assert.strictEqual(serializeBlocks([
    liBlock({ id: '0' }, 'X'),
    liBlock({ id: '1' }, 'alpha'),
  ], { carryOver: { 1: ['- alpha'] }, sourceMarker: () => '*' }).md, '- X\n- alpha');
  // A run of moved items only keeps their own style.
  assert.strictEqual(serializeBlocks([
    liBlock({ id: '0' }, 'a'), liBlock({ id: '1' }, 'b'),
  ], { carryOver: { 0: ['* a'], 1: ['* b'] }, foreign: () => true }).md, '* a\n* b');
}

// ── v3.17.3 A7 (R6): `firstOrdinal` starts the first run at that number ────
{
  const r = serializeBlocks([
    liBlock({ id: '0', type: 'ol' }, 'a'),
    liBlock({ id: '1', type: 'ol', indent: 1 }, 'k'),
    liBlock({ id: '2', type: 'ol' }, 'b'),
  ], { carryOver: { 0: ['1. a'], 1: ['   1. k'], 2: ['2. b'] }, firstOrdinal: 9 });
  assert.strictEqual(r.md, '9. a\n   1. k\n10. b');
  // Review M2: crossing 9 -> 10 moves the marker width from 3 to 4 columns, so
  // a carried child and a carried hard-wrapped continuation both shift by one
  // column (§3.4 colDelta) and the result is still ONE list with a, b at the
  // top and k nested under a.
  const w = serializeBlocks([
    liBlock({ id: '0', type: 'ol' }, 'a'),
    liBlock({ id: '1', type: 'ol', indent: 1 }, 'k'),
    liBlock({ id: '2', type: 'ol' }, 'b'),
  ], { carryOver: { 0: ['1. a', '   wrapped'], 1: ['   1. k'], 2: ['2. b'] }, firstOrdinal: 10 });
  assert.strictEqual(w.md, '10. a\n    wrapped\n    1. k\n11. b');
  const wl = marked.lexer(w.md + '\n').filter((t) => t.type === 'list');
  assert.strictEqual(wl.length, 1, 'one list');
  assert.deepStrictEqual(wl[0].items.map((it) => it.tokens.filter((t) => t.type !== 'list').map((t) => t.text).join('|')),
    ['a\nwrapped', 'b']);
  assert.deepStrictEqual(wl[0].items[0].tokens.filter((t) => t.type === 'list').map((l) => l.items.map((it) => it.text)),
    [['k']]);
  assert.strictEqual(wl[0].start, 10);
}

// ── v3.17.12: M-empty-br + R5 ──────────────────────────────────────────────
// Measured on 171d432: an item emptied by the keyboard (Chromium's placeholder
// <br>) was written `- <br>`, with a comment `- <br><!-- k -->`. R2: it writes
// a bare marker, or its comments. R5: the first item of the call, emptied,
// under a line that is not blank (opts.textAbove) — `Text\n-` is a setext H2
// underline, and an empty `1.` cannot interrupt a paragraph — gets U+200B.
{
  const cm = (d) => ({ nodeType: 8, nodeName: '#comment', textContent: d });
  const br = () => el('br', {});
  const ser = (blocks, opts) => serializeBlocks(blocks, opts).md;
  assert.strictEqual(ser([liBlock({ id: '0' }, 'one'), liBlock({ id: '1' }, br()), liBlock({ id: '2' }, 'three')]),
    '- one\n-\n- three', 'v31712 R2: an emptied item is a bare marker');
  assert.strictEqual(ser([liBlock({ id: '0' }, 'one'), liBlock({ id: '1' }, br(), cm(' k ')), liBlock({ id: '2' }, 'three')]),
    '- one\n- <!-- k -->\n- three', 'v31712 R2: its comment stays');
  assert.strictEqual(ser([liBlock({ id: '0', type: 'ol' }, 'one'), liBlock({ id: '1', type: 'ol' }, br())]),
    '1. one\n2.', 'v31712 R2: ordered');
  assert.strictEqual(ser([liBlock({ id: '0', task: true }, br(), cm(' k '))]), '- [ ] <!-- k -->', 'v31712 R2: task');
  for (const [type, want] of [['ul', '- ​\n- b'], ['ol', '1. ​\n2. b']]) {
    const md = ser([liBlock({ id: '0', type }, br()), liBlock({ id: '1', type }, 'b')], { textAbove: true });
    assert.strictEqual(md, want, 'v31712 R5: ' + type + ' first item escaped under text');
    const toks = marked.lexer('Text\n' + md + '\n').filter((t) => t.type !== 'space');
    assert.deepStrictEqual(toks.map((t) => t.type), ['paragraph', 'list'], 'v31712 R5: ' + type + ' stays a list under the paragraph');
    assert.strictEqual(toks[0].text, 'Text', 'v31712 R5: the paragraph is untouched');
    assert.strictEqual(toks[1].items.length, 2, 'v31712 R5: both items');
  }
  assert.strictEqual(ser([liBlock({ id: '0' }, br()), liBlock({ id: '1' }, 'b')]), '-\n- b', 'v31712 R5: no text above, no escape');
  assert.strictEqual(ser([liBlock({ id: '0' }, 'a'), liBlock({ id: '1' }, br())], { textAbove: true }), '- a\n-',
    'v31712 R5: only the first item');
  assert.strictEqual(ser([liBlock({ id: '0' }, br(), cm(' k '))], { textAbove: true }), '- <!-- k -->',
    'v31712 R5: a comment is content (the item may interrupt the paragraph)');
  assert.strictEqual(ser([liBlock({ id: '0', task: true }, br())], { textAbove: true }), '- [ ] ', 'v31712 R5: a task item needs none (its existing empty form, flushPending)');
}

// ── v3.18.0 T2: a continuation paragraph inside a list (design §4) ──────────
// lib/md2doc.js draws an item's further paragraphs as their own blocks:
// data-block-type="paragraph" + data-list-para="1" + data-indent=k, k being
// the parent item's depth + 1. serializeBlocks() writes one at the parent's
// content column, always behind a blank line (without it the paragraph is a
// lazy line of the line above), and planRuns() treats it as a run boundary at
// depth k (an ordered list below it restarts at 1, PR-5). Every output is
// re-lexed with marked: the item must come back as <li><p>…</p><p>…</p>.
{
  const L = 'v3180 list-para: ';
  const { planRuns } = require('../lib/editor/list-md.js');
  function paraBlock({ id = null, indent = 1 }, ...paras) {
    const attrs = { class: 'ed-block', 'data-block-type': 'paragraph', 'data-list-para': '1',
      'data-indent': String(indent) };
    if (id !== null) attrs['data-block-id'] = id;
    return el('div', attrs, ...paras.map((p) => (typeof p === 'string' || p.nodeType === 3)
      ? el('p', { class: 'ed-wys-armed' }, p) : p));
  }
  const olBlock = (o, ...inner) => liBlock(Object.assign({ type: 'ol' }, o), ...inner);
  const flat = (html) => html.replace(/\n/g, '');
  // M1 (T2 review): every output the caller would write (nothing
  // unsupported) is re-lexed; the group's last row checks none was missed.
  const unrelexed = new Map();
  const ZW = '\u200b';
  function ser(blocks, opts, label) {
    const r = serializeBlocks(blocks, opts);
    assert.strictEqual(r.lineMeta.length, r.md === '' ? 0 : r.md.split('\n').length, label + ': lineMeta parallel to lines');
    if (r.unsupported.length === 0) unrelexed.set(r.md, label);
    return r;
  }
  function relex(md, wantHtml, label) {
    assert.strictEqual(flat(marked.parse(md + '\n')), wantHtml, label + ': marked re-lex\nmd:\n' + md);
    unrelexed.delete(md);
  }

  // (1) B12 after the insert, nothing carried.
  {
    const r = ser([
      liBlock({ id: '0' }, 'one'), paraBlock({ id: '1', indent: 1 }, 'P'),
      liBlock({ id: '2', indent: 1 }, 'two'), liBlock({ id: '3', indent: 1 }, 'three'),
      liBlock({ id: '4' }, 'four'),
    ], undefined, L + 'B12');
    assert.deepStrictEqual(r.unsupported, [], L + 'B12: nothing unsupported');
    assert.strictEqual(r.md, '- one\n\n  P\n\n  - two\n  - three\n- four', L + 'B12 bytes');
    assert.deepStrictEqual(r.lineMeta[1], { blockId: null, indentPrefix: '', marker: '', blank: true }, L + 'B12: blank before P');
    assert.deepStrictEqual(r.lineMeta[2], { blockId: '1', indentPrefix: '  ', marker: '', listPara: true }, L + 'B12: P\'s lineMeta');
    assert.strictEqual(r.lineMeta[3].blank, true, L + 'B12: blank after P');
    relex(r.md, '<ul><li><p>one</p><p>P</p><ul><li>two</li><li>three</li></ul></li><li><p>four</p></li></ul>', L + 'B12');
  }

  // (2) An ordered parent: the content column is 3.
  {
    const r = ser([olBlock({ id: '0' }, 'one'), paraBlock({ id: '1' }, 'P'), liBlock({ id: '2', indent: 1 }, 'two')],
      undefined, L + 'ordered parent');
    assert.strictEqual(r.md, '1. one\n\n   P\n\n   - two', L + 'ordered parent bytes');
    relex(r.md, '<ol><li><p>one</p><p>P</p><ul><li>two</li></ul></li></ol>', L + 'ordered parent');
  }

  // (3) A10 with an ordered child list: the list below P restarts at 1 (PR-5),
  // and `after` continues the outer run.
  {
    const r = ser([
      liBlock({ id: '0' }, 'parent'), olBlock({ id: '1', indent: 1 }, 'c1'), paraBlock({ id: '2' }, 'P'),
      olBlock({ id: '3', indent: 1 }, 'c2'), liBlock({ id: '4' }, 'after'),
    ], undefined, L + 'A10 ordered');
    assert.deepStrictEqual(r.unsupported, [], L + 'A10 ordered: nothing unsupported');
    assert.strictEqual(r.md, '- parent\n  1. c1\n\n  P\n\n  1. c2\n- after', L + 'A10 ordered: c2 restarts at 1');
    relex(r.md, '<ul><li><p>parent</p><ol><li>c1</li></ol><p>P</p><ol><li>c2</li></ol></li><li><p>after</p></li></ul>',
      L + 'A10 ordered');
  }

  // (4) Every block carried: byte-identical to the source, the file's own
  // blank lines kept (blankBefore answers from the file), including a
  // continuation at an odd column (3 under `- `, still a paragraph of `one`).
  {
    const src = ['- one', '', '   P', '', '  - two', '  - three', '- four'];
    const blocks = [
      liBlock({ id: '0' }, 'one'), paraBlock({ id: '1' }, 'P'), liBlock({ id: '2', indent: 1 }, 'two'),
      liBlock({ id: '3', indent: 1 }, 'three'), liBlock({ id: '4' }, 'four'),
    ];
    const r = ser(blocks, {
      carryOver: { 0: [src[0]], 1: [src[2]], 2: [src[4]], 3: [src[5]], 4: [src[6]] },
      blankBefore: (cur, prev) => !!prev && prev.getAttribute('data-list-para') === '1',
    }, L + 'carried odd lead');
    assert.strictEqual(r.md, src.join('\n'), L + 'carried: byte-identical, odd lead kept');
    relex(r.md, '<ul><li><p>one</p><p> P</p><ul><li>two</li><li>three</li></ul></li><li><p>four</p></li></ul>', L + 'carried odd lead');
    // A two-line continuation (its second line at the column, an ordinary line).
    const a10 = ['- parent', '  - c1', '', '  P', '  P2', '', '  - c2', '- after'];
    const r2 = ser([
      liBlock({ id: '0' }, 'parent'), liBlock({ id: '1', indent: 1 }, 'c1'), paraBlock({ id: '2' }, 'P\nP2'),
      liBlock({ id: '3', indent: 1 }, 'c2'), liBlock({ id: '4' }, 'after'),
    ], {
      carryOver: { 0: [a10[0]], 1: [a10[1]], 2: [a10[3], a10[4]], 3: [a10[6]], 4: [a10[7]] },
      blankBefore: (cur, prev) => !!prev && prev.getAttribute('data-list-para') === '1',
    }, L + 'carried A10');
    assert.strictEqual(r2.md, a10.join('\n'), L + 'carried A10: byte-identical');
    relex(r2.md, '<ul><li><p>parent</p><ul><li>c1</li></ul><p>PP2</p><ul><li>c2</li></ul></li><li><p>after</p></li></ul>',
      L + 'carried A10');
  }

  // (5) The parent moves one level deeper (Tab-like): its replay shifts by +2
  // and so does its continuation, by the parent's own delta.
  {
    const r = ser([
      liBlock({ id: '0' }, 'zero'), liBlock({ id: '1', indent: 1 }, 'one'), paraBlock({ id: '2', indent: 2 }, 'P'),
      liBlock({ id: '3', indent: 2 }, 'two'),
    ], { carryOver: { 0: ['- zero'], 1: ['- one'], 2: ['  P', '  P2'], 3: ['  - two'] } }, L + 'parent +1');
    assert.strictEqual(r.md, '- zero\n  - one\n\n    P\n    P2\n\n    - two', L + 'parent +1: P shifts by +2');
    relex(r.md, '<ul><li>zero<ul><li><p>one</p><p>PP2</p><ul><li>two</li></ul></li></ul></li></ul>', L + 'parent +1');
    // A carried column the new parent cannot hold (P was under `- x`, its
    // parent is now `1. x`, content column 3): written at the parent's column.
    const r2 = ser([olBlock({ id: '0' }, 'x'), paraBlock({ id: '1' }, 'P')],
      { carryOver: { 0: ['1. x'], 1: ['  P'] } }, L + 'window');
    assert.strictEqual(r2.md, '1. x\n\n   P', L + 'window: P moved to the parent\'s content column');
    relex(r2.md, '<ol><li><p>x</p><p>P</p></li></ol>', L + 'window');
    // M2: a tab in the carried lead replays byte-identical when the parent did
    // not move (delta 0); when the column must be stated (the parent was
    // re-serialized) it declines and P is re-serialized.
    const r3 = ser([liBlock({ id: '0' }, 'x'), paraBlock({ id: '1' }, 'P~')],
      { carryOver: { 0: ['- x'], 1: ['\tP~'] } }, L + 'tab kept');
    assert.strictEqual(r3.md, '- x\n\n\tP~', L + 'tab: replayed at delta 0');
    relex(r3.md, '<ul><li><p>x</p><p>  P~</p></li></ul>', L + 'tab kept');
    const r4 = ser([liBlock({ id: '0' }, 'x!'), paraBlock({ id: '1' }, 'P')],
      { carryOver: { 1: ['\tP'] } }, L + 'tab declined');
    assert.strictEqual(r4.md, '- x!\n\n  P', L + 'tab: re-serialized when the parent was');
    relex(r4.md, '<ul><li><p>x!</p><p>P</p></li></ul>', L + 'tab declined');
    // I2: the fallback never puts a line below the content column (marked has
    // no lazy line for a continuation paragraph: it would leave the item). The
    // parent was re-serialized and P was carried at an odd lead 3 then 2;
    // shifting both by -1 would put line 2 at column 1, so P is re-serialized
    // at the column instead (text kept, layout canonical).
    const r5 = ser([liBlock({ id: '0' }, 'one!'), paraBlock({ id: '1' }, 'P line1\nP line2'), liBlock({ id: '2' }, 'four')],
      { carryOver: { 1: ['   P line1', '  P line2'], 2: ['- four'] } }, L + 'fallback floor');
    assert.strictEqual(r5.md, '- one!\n\n  P line1\n  P line2\n\n- four', L + 'fallback: no line below the column');
    relex(r5.md, '<ul><li><p>one!</p><p>P line1P line2</p></li><li><p>four</p></li></ul>', L + 'fallback floor');
  }

  // (6) A two-line continuation (hard-wrapped) is written at the column on
  // both lines and is not MULTILINE (it is never a structural target).
  {
    const r = ser([liBlock({ id: '0' }, 'one'), paraBlock({ id: '1' }, 'P line1\nP line2'), liBlock({ id: '2', indent: 1 }, 'two')],
      undefined, L + 'two lines');
    assert.strictEqual(r.md, '- one\n\n  P line1\n  P line2\n\n  - two', L + 'two lines bytes');
    assert.deepStrictEqual(r.unsupported, [], L + 'two lines: not MULTILINE');
    assert.deepStrictEqual(r.lineMeta.slice(2, 4).map((m) => m.blockId), ['1', '1'], L + 'two lines: both owned by P');
    relex(r.md, '<ul><li><p>one</p><p>P line1P line2</p><ul><li>two</li></ul></li></ul>', L + 'two lines');
  }

  // (7) Text that would start a block is escaped, as in any re-serialized item.
  {
    const r = ser([liBlock({ id: '0' }, 'one'), paraBlock({ id: '1' }, '- x')], undefined, L + 'escape');
    assert.strictEqual(r.md, '- one\n\n  \\- x', L + 'escape bytes');
    relex(r.md, '<ul><li><p>one</p><p>- x</p></li></ul>', L + 'escape');
  }

  // (8) An EMPTY bulleted item right after P with no blank line between them
  // would be a setext underline (`  P\n  -` makes P an H2): U+200B. Not under a
  // blank line, and not for an item shallower than P (`-` at column 0 there is
  // a new sibling item).
  {
    const br = () => el('br', {});
    const blocks = () => [liBlock({ id: '0' }, 'one'), paraBlock({ id: '1' }, 'P'), liBlock({ id: '2', indent: 1 }, br())];
    const r = ser(blocks(), { blankBefore: () => false }, L + 'setext');
    assert.strictEqual(r.md, '- one\n\n  P\n  - ' + ZW, L + 'setext: escaped');
    relex(r.md, '<ul><li><p>one</p><p>P</p><ul><li>' + ZW + '</li></ul></li></ul>', L + 'setext');
    const b = ser(blocks(), undefined, L + 'setext blank').md;
    assert.strictEqual(b, '- one\n\n  P\n\n  -', L + 'setext: a blank line needs none');
    relex(b, '<ul><li><p>one</p><p>P</p><ul><li></li></ul></li></ul>', L + 'setext blank');
    const sh = ser([liBlock({ id: '0' }, 'one'), paraBlock({ id: '1' }, 'P'), liBlock({ id: '2' }, br())],
      { blankBefore: () => false }, L + 'setext shallower').md;
    assert.strictEqual(sh, '- one\n\n  P\n-', L + 'setext: a shallower item needs none');
    relex(sh, '<ul><li><p>one</p><p>P</p></li><li></li></ul>', L + 'setext shallower');
    // An empty `1.` there too: marked lets it interrupt `  P` on its own, but
    // not when a `-` at column 0 follows (`  P\n  1.\n- b` makes `1.` P's
    // text, measured), and CommonMark never does. Escaped like the bullet.
    const oe = ser([liBlock({ id: '0' }, 'a'), paraBlock({ id: '1' }, 'P'), olBlock({ id: '2', indent: 1 }, br()),
      liBlock({ id: '3' }, 'b')], { blankBefore: () => false }, L + 'setext ordered');
    assert.strictEqual(oe.md, '- a\n\n  P\n  1. ' + ZW + '\n- b', L + 'setext: an empty ordered item is escaped too');
    relex(oe.md, '<ul><li><p>a</p><p>P</p><ol><li>' + ZW + '</li></ol></li><li><p>b</p></li></ul>', L + 'setext ordered');
  }

  // (9) No parent in the span: LIST-PARA (the caller refuses).
  {
    assert.ok(ser([paraBlock({ id: '1' }, 'P')], undefined, L + 'orphan span').unsupported.indexOf('LIST-PARA') !== -1,
      L + 'no parent: LIST-PARA');
    const r = ser([liBlock({ id: '0' }, 'a'), liBlock({ id: '1', indent: 1 }, 'b'), liBlock({ id: '2' }, 'c'),
      paraBlock({ id: '3', indent: 2 }, 'P')], undefined, L + 'no parent depth 2');
    assert.ok(r.unsupported.indexOf('LIST-PARA') !== -1, L + 'no parent at depth 1: LIST-PARA');
    // PR-7: a continuation clamped to depth 0 is a top-level paragraph.
    const r2 = ser([paraBlock({ id: '1', indent: 0 }, 'P'), liBlock({ id: '2' }, 'two')],
      { carryOver: { 1: ['  P'], 2: ['  - two'] } }, L + 'orphan 0');
    assert.deepStrictEqual(r2.unsupported, [], L + 'orphan 0: supported');
    assert.strictEqual(r2.md, 'P\n\n- two', L + 'orphan 0: column 0');
    relex(r2.md, '<p>P</p><ul><li>two</li></ul>', L + 'orphan 0');
    // M4: that orphan ended the list above it, so the list after it starts at
    // 1 (PR-5's restart), not at opts.firstOrdinal.
    const r3 = ser([paraBlock({ id: '1', indent: 0 }, 'P'), olBlock({ id: '2' }, 'x')], { firstOrdinal: 3 }, L + 'orphan ordinal');
    assert.strictEqual(r3.md, 'P\n\n1. x', L + 'orphan 0: the list after it starts at 1');
    relex(r3.md, '<p>P</p><ol><li>x</li></ol>', L + 'orphan ordinal');
    // M5: a continuation closes the depths below it, so a block right after it
    // that is deeper has no parent: LIST-PARA, never a silent re-parent.
    const r4 = ser([liBlock({ id: '0' }, 'a'), liBlock({ id: '1', indent: 1 }, 'b'), paraBlock({ id: '2' }, 'Pa'),
      paraBlock({ id: '3', indent: 2 }, 'Pb')], undefined, L + 'P under P');
    assert.ok(r4.unsupported.indexOf('LIST-PARA') !== -1, L + 'a deeper P right after a P: LIST-PARA');
    const r5 = ser([liBlock({ id: '0' }, 'one'), paraBlock({ id: '1' }, 'P'), liBlock({ id: '2', indent: 2 }, 'deep')],
      undefined, L + 'li under P');
    assert.ok(r5.unsupported.indexOf('LIST-PARA') !== -1, L + 'a deeper li right after a P: LIST-PARA');
  }

  // (10) planRuns: P at depth 1 splits the c1 / c2 runs; `four` continues
  // the outer run (its ordinal is 2).
  {
    const plan = planRuns([
      olBlock({ id: '0' }, 'parent'), olBlock({ id: '1', indent: 1 }, 'c1'), paraBlock({ id: '2' }, 'P'),
      olBlock({ id: '3', indent: 1 }, 'c2'), olBlock({ id: '4' }, 'four'),
    ], 1);
    assert.deepStrictEqual(plan, [
      { run: 0, ordinal: 1 }, { run: 1, ordinal: 1 }, null, { run: 2, ordinal: 1 }, { run: 0, ordinal: 2 },
    ], L + 'planRuns');
    const r = ser([
      olBlock({ id: '0' }, 'parent'), olBlock({ id: '1', indent: 1 }, 'c1'), paraBlock({ id: '2' }, 'P'),
      olBlock({ id: '3', indent: 1 }, 'c2'), olBlock({ id: '4' }, 'four'),
    ], undefined, L + 'planRuns md');
    assert.strictEqual(r.md, '1. parent\n   1. c1\n\n   P\n\n   1. c2\n2. four', L + 'planRuns bytes');
    relex(r.md, '<ol><li><p>parent</p><ol><li>c1</li></ol><p>P</p><ol><li>c2</li></ol></li><li><p>four</p></li></ol>',
      L + 'planRuns');
  }

  // (11) Shapes a depth transient may take (T4): no id, two paragraphs (one
  // Enter split it), an empty one (writes nothing), alien content (flagged).
  {
    const r = ser([liBlock({ id: '0' }, 'one'), paraBlock({}, 'P1', 'P2'), liBlock({ id: '2', indent: 1 }, 'two')],
      undefined, L + 'two paras');
    assert.strictEqual(r.md, '- one\n\n  P1\n\n  P2\n\n  - two', L + 'two paras bytes');
    assert.deepStrictEqual(r.lineMeta.map((m) => m.blank ? 'blank' : m.blockId),
      ['0', 'blank', null, 'blank', null, 'blank', '2'], L + 'two paras lineMeta');
    relex(r.md, '<ul><li><p>one</p><p>P1</p><p>P2</p><ul><li>two</li></ul></li></ul>', L + 'two paras');
    const e = ser([liBlock({ id: '0' }, 'one'), paraBlock({}, el('p', { class: 'ed-wys-armed' }, el('br', {}))), liBlock({ id: '2' }, 'two')],
      undefined, L + 'empty');
    assert.deepStrictEqual(e.unsupported, [], L + 'empty: supported');
    assert.strictEqual(e.md, '- one\n- two', L + 'empty: writes nothing');
    relex(e.md, '<ul><li>one</li><li>two</li></ul>', L + 'empty');
    const z = ser([liBlock({ id: '0' }, 'one'), paraBlock({}, ZW)], undefined, L + 'zwsp');
    assert.strictEqual(z.md, '- one', L + 'a U+200B-only skeleton is empty');
    relex(z.md, '<ul><li>one</li></ul>', L + 'zwsp');
    // M3: a ghost does not flush an open task prefix either (`- [ ] - b` as
    // without it).
    const emptyP = () => paraBlock({}, el('p', { class: 'ed-wys-armed' }, el('br', {})));
    const g = ser([liBlock({ id: '0', task: true }, el('br', {})), emptyP(), liBlock({ id: '2', indent: 1 }, 'b')],
      undefined, L + 'ghost pending');
    assert.strictEqual(g.md, '- [ ] - b', L + 'ghost: the task prefix still joins its child');
    relex(g.md, '<ul><li><input disabled="" type="checkbox"> <ul><li>b</li></ul></li></ul>', L + 'ghost pending');
    const a = ser([liBlock({ id: '0' }, 'one'), paraBlock({ id: '1' }, el('ul', {}, el('li', {}, 'x')))],
      undefined, L + 'alien');
    assert.ok(a.unsupported.indexOf('UL') !== -1, L + 'alien child flagged');
  }

  // (13) I1 (T2 review): an EMPTY parent whose next block is its own
  // continuation. A bare `-` / `1.` starts the item with a blank line, so the
  // item ends at the blank before P and P leaves the list (marked: <li></li>
  // then <p>P</p>). The parent is written `- ` + U+200B instead; the item
  // serializer takes it back off. The same when a child list comes first:
  // `-\n  - c\n\n  P` stays inside, but the item has no head to be split
  // from P by, and took no typing.
  {
    const br = () => el('br', {});
    const r = ser([liBlock({ id: '0' }, br()), paraBlock({ id: '1' }, 'P'), liBlock({ id: '2', indent: 1 }, 'two'),
      liBlock({ id: '3', indent: 1 }, 'three'), liBlock({ id: '4' }, 'four')], undefined, L + 'empty parent');
    assert.strictEqual(r.md, '- ' + ZW + '\n\n  P\n\n  - two\n  - three\n- four', L + 'empty parent: escaped');
    relex(r.md, '<ul><li><p>' + ZW + '</p><p>P</p><ul><li>two</li><li>three</li></ul></li><li><p>four</p></li></ul>',
      L + 'empty parent');
    const o = ser([olBlock({ id: '0' }, br()), paraBlock({ id: '1' }, 'P'), olBlock({ id: '2', indent: 1 }, 'two')],
      undefined, L + 'empty ordered parent');
    assert.strictEqual(o.md, '1. ' + ZW + '\n\n   P\n\n   1. two', L + 'empty ordered parent: escaped');
    relex(o.md, '<ol><li><p>' + ZW + '</p><p>P</p><ol><li>two</li></ol></li></ol>', L + 'empty ordered parent');
    const c = ser([liBlock({ id: '0' }, br()), liBlock({ id: '1', indent: 1 }, 'c'), paraBlock({ id: '2' }, 'P')],
      undefined, L + 'empty parent, child first');
    assert.strictEqual(c.md, '- \u200b\n  - c\n\n  P', L + 'empty parent, a child list and then P: it keeps a head, or it takes no typing');
    relex(c.md, '<ul><li><p>' + ZW + '</p><ul><li>c</li></ul><p>P</p></li></ul>', L + 'empty parent, child first');
    // An empty TASK parent: `- [ ] \n\n  x` renders inside, but marked's item
    // then has no head token (its tokens start with the blank), so the next
    // load cannot split it (design §2.1: the head must start on the marker
    // line). `- [ ] ` + U+200B keeps a head; ordered task too.
    const t = ser([liBlock({ id: '0', task: true }, br()), paraBlock({ id: '1' }, 'x')], undefined, L + 'empty task parent');
    assert.strictEqual(t.md, '- [ ] ' + ZW + '\n\n  x', L + 'empty task parent: escaped');
    relex(t.md, '<ul><li><p><input disabled="" type="checkbox"> ' + ZW + '</p><p>x</p></li></ul>', L + 'empty task parent');
    assert.deepStrictEqual(marked.lexer(t.md + '\n')[0].items[0].tokens.map((tk) => tk.type), ['text', 'space', 'text'],
      L + 'empty task parent: marked sees a head, then P');
    const ot = ser([olBlock({ id: '0', task: true, checked: true }, br()), paraBlock({ id: '1' }, 'x')], undefined,
      L + 'empty ordered task parent');
    assert.strictEqual(ot.md, '1. [x] ' + ZW + '\n\n   x', L + 'empty ordered task parent: escaped');
    relex(ot.md, '<ol><li><p><input checked="" disabled="" type="checkbox"> ' + ZW + '</p><p>x</p></li></ol>',
      L + 'empty ordered task parent');
    // A ghost between the empty parent and its P does not hide P.
    const gp = ser([liBlock({ id: '0' }, br()), paraBlock({}, el('p', {}, br())), paraBlock({ id: '2' }, 'P')],
      undefined, L + 'empty parent, ghost between');
    assert.strictEqual(gp.md, '- ' + ZW + '\n\n  P', L + 'empty parent: a ghost in between is skipped');
    relex(gp.md, '<ul><li><p>' + ZW + '</p><p>P</p></li></ul>', L + 'empty parent, ghost between');
  }

  // M1: no supported output in this group went un-re-lexed.
  assert.deepStrictEqual(Array.from(unrelexed.values()), [], L + 'every supported output is re-lexed');

  // (12) A plain paragraph block (no data-list-para) is still rule (c).
  {
    const p = el('div', { class: 'ed-block', 'data-block-id': '1', 'data-block-type': 'paragraph', 'data-indent': '0' },
      el('p', {}, 'x'));
    assert.deepStrictEqual(serializeBlocks([liBlock({ id: '0' }, 'a'), p]).unsupported, ['PARAGRAPH'],
      L + 'a top-level paragraph still ends the run');
  }
}

// ── a replayed item: what of it refuses, and where its lines go ───────────
{
  const code = (id) => liBlock({ id: id }, el('pre', {}, 'x'));
  const olBlock = (o, ...inner) => liBlock(Object.assign({ type: 'ol' }, o), ...inner);
  const run = (src) => serializeBlocks([olBlock({ id: '0' }, 'new'), olBlock({ id: '1' }, el('pre', {}, 'x'))],
    { carryOver: src && { 1: src.split('\n') }, blankBefore: () => false });
  // From `9. ` to `2. `, no column moves; the names stand, and none refuses.
  const same = run('9. two\n\n   ```\n   \tx  \n     \n   ```');
  assert.strictEqual(same.md, '1. new\n2. two\n\n   ```\n   \tx  \n     \n   ```');
  assert.deepStrictEqual([same.unsupported, same.refusing], [['PRE'], []]);
  // From `10. ` to `2. `, one column out: tabs and spaces of the code stay.
  assert.strictEqual(run('10. two\n\n    ```\n    \tx\n      \n      y\n    ```').md, '1. new\n2. two\n\n   ```\n   \tx\n     \n     y\n   ```');
  assert.deepStrictEqual(run('9. two\n\n\t```\n\tx\n\t```').refusing, [], 'a tab in the item\'s own indent moves too');
  assert.deepStrictEqual(run(null).refusing, ['PRE'], 'nothing replayed: everything refuses');
  assert.deepStrictEqual(serializeBlocks([code('0'), liBlock({ id: '1' }, 'b')], { carryOver: { 1: ['- b'] } }).refusing, ['PRE'],
    'another item\'s replay does not clear it');
}

// Code below an item's children is owned by no item: what goes under that item
// goes below the code, and an emptied item beside it leaves on its own line.
{
  const { lastLineUnder, withoutItem } = require('../lib/editor/list-md.js');
  const lines = ['# D', '', '1. one', '2. two', '   - kid', '', '   ```', '   x', '   ```', '3. three', '', 'End.'];
  const at = (id, n, indent) => ({ id, type: 'li', startLine: n, endLine: n, indent });
  const blocks = [at(0, 3, 0), at(1, 4, 0), at(2, 5, 1), at(3, 10, 0), { id: 4, type: 'paragraph', startLine: 12, endLine: 12 }];
  assert.strictEqual(lastLineUnder(lines, blocks, blocks[2]), 9);
  assert.strictEqual(lastLineUnder(lines, blocks, blocks[0]), 3);
  assert.strictEqual(lastLineUnder(lines, blocks, blocks[4]), 12);
  const left = withoutItem(lines, blocks, blocks[0]);
  const out = lines.slice(0, left.startLine - 1).concat(left.md.split('\n'), lines.slice(left.endLine));
  assert.ok(out.includes('1. two') && out.includes('2. three') && !out.includes('1. one'), JSON.stringify(out));
  assert.deepStrictEqual(out.filter((l) => /^ /.test(l)), lines.filter((l) => /^ /.test(l)), 'the rest as it was');
}

// An item's code in a block of its own (data-held) is written from the file, at the
// item's column now; empty lines between neighbours are written as they stand.
{
  const { heldSource, heldBody } = require('../lib/editor/list-md.js');
  const held = (indent) => el('DIV', { 'data-block-id': '9', 'data-block-type': 'paragraph', 'data-list-para': '1', 'data-held': '1', 'data-indent': String(indent) });
  const src = ['1. one', '   ', '   ```', '     x', '', '   \ty ', '   ```', '10. ten', '    ```', '  z', '    ```', '-\tt', '\t```', '\t```'];
  const blocks = [{ id: 0, type: 'li', indent: 0, startLine: 1, endLine: 1 }, { id: 9, listPara: true, held: true, indent: 1, startLine: 3, endLine: 7 },
    { id: 2, type: 'li', indent: 0, startLine: 8, endLine: 8 }, { id: 3, listPara: true, held: true, indent: 1, startLine: 9, endLine: 11 },
    { id: 4, type: 'li', indent: 0, startLine: 12, endLine: 12 }, { id: 5, listPara: true, held: true, indent: 1, startLine: 13, endLine: 14 }];
  const at = (n) => heldSource(src, blocks, blocks[n]);
  assert.deepStrictEqual(at(1), { lines: src.slice(2, 7), lead: '', col: 3, gap: ['   '] });
  assert.deepStrictEqual(heldBody(src, blocks, blocks[1]), { src: ['```', '  x', '', '\ty ', '```'], prefix: '   ' });
  assert.strictEqual(heldBody(src, blocks, blocks[3]), null, 'a line left of the item text: edited as source');
  assert.strictEqual(at(5).col, 4, 'a tab before the text');
  assert.strictEqual(heldBody(src, blocks, blocks[5]), null, 'and edited as source there');
  const write = (n, item) => serializeBlocks([item, held(1)], { heldOf: () => at(n) });
  assert.strictEqual(write(1, liBlock({ id: '0', type: 'ol' }, 'oneX')).md, ['1. oneX'].concat(src.slice(1, 7)).join('\n'));
  assert.strictEqual(write(1, liBlock({ id: '0' }, 'one')).md, '- one\n   \n  ```\n    x\n\n  \ty \n  ```', 'one column out');
  assert.deepStrictEqual(write(3, liBlock({ id: '0' }, 'one')).refusing, ['LIST-PARA'], 'cannot be moved: said');
  assert.strictEqual(write(3, liBlock({ id: '0' }, 'one')).md, '- one\n' + src.slice(8, 11).join('\n'), 'and written where it stands, never left out');
  assert.deepStrictEqual(serializeBlocks([liBlock({ id: '0' }, 'one'), held(1)]).refusing, ['LIST-PARA'], 'no source: refused, never dropped');
  assert.strictEqual(serializeBlocks([liBlock({ id: '0' }, 'a'), liBlock({ id: '1' }, 'b')], { blankBefore: () => true, gapBefore: () => ['', '  '] }).md, '- a\n\n  \n- b');
}

{
  const { buildBlockMap } = require('../lib/editor/blockmap.js');
  const { sourceOf, openFence } = require('../lib/editor/list-md.js');
  const at = (md, i) => { const { blocks } = buildBlockMap(md); const s = sourceOf(md.split('\n'), blocks, blocks[i]); return [s.lead, s.mark, s.pad, s.box, s.text, s.col]; };
  assert.deepStrictEqual(at('- a\n\t-   b\n', 1), ['\t', '-', '   ', '', 'b', 8], 'set in by a tab');
  assert.deepStrictEqual(at('-\ta\n', 0), ['', '-', '\t', '', 'a', 4], 'a tab behind a top-level marker is three columns');
  assert.deepStrictEqual(at('9)  a\n10) [x]  b\n', 1), ['', '10)', ' ', '[x]  ', 'b', 4], 'a numbered to-do');
  assert.deepStrictEqual(at('-\t[x] a\n', 0), ['', '-', '\t', '', '[x] a', 4], 'a box behind a tab is text');
  assert.deepStrictEqual(at('- z\n\t-\t[x] a\n', 1).slice(1, 5), ['-', '\t', '[x] ', 'a'], 'and a box in a nested item');
  // Written with one changed: every other line as it is, and the changed one in its own way.
  const md = '*   a\n*   b\n\t+  c\n*   d';
  const { blocks } = buildBlockMap(md);
  const lines = md.split('\n');
  const els = blocks.map((b, i) => liBlock({ id: String(i), indent: b.indent }, 'abcd'[i] + (i === 1 ? 'N' : '')));
  const carryOver = { 0: [lines[0]], 2: [lines[2]], 3: [lines[3]] };
  assert.strictEqual(serializeBlocks(els, { carryOver, sourceOf: (el) => sourceOf(lines, blocks, blocks[Number(el.getAttribute('data-block-id'))]) }).md, md.replace('b', 'bN'));
  [[['```', 'x'], true], [['```', 'x', '```'], false], [['  ~~~js', '```'], true], [['````', '```'], true], [['    x', 'y'], false], [['```', 'x', '  ```  '], false]]
    .forEach(([ls, want]) => assert.strictEqual(openFence(ls), want, JSON.stringify(ls)));
}

console.log('list-md.test.js OK');
