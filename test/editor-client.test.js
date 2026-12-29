'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { transientCommitMd, pasteIsAllListLines, LIST_LINE_RE, extractBlockSource, commitEdit, commitListBlockRemoval, commitBlockInsertion, commitInsertionAt, commitSplit, commitShortcut, growOverBlanks, commitTightInsert, planBlockMove, commitBlockMove, reorderSpanRange, spanMoveRange, spanIndentsAreAnchored, blockMoveSeamRefusal, withHeadingDepth, commitRangeEdit, commitRangeRemoval, rollbackFailedRender, shiftBlocksAfterBodyEdit, waveDiscardIsSafe, waveOfferHolds, waveRedoHolds, commitListParaRemoval } = require('../lib/editor/client.js');
const { UndoStack } = require('../lib/editor/lineops.js');
const { marked } = require('marked');

// -- pure state transition --------------------------------------------------
const lines = ['# T', '', 'para', '', '| A |', '|---|', '| 1 |'];
const blocks = [
  { id: 0, type: 'heading',   startLine: 1, endLine: 1 },
  { id: 1, type: 'paragraph', startLine: 3, endLine: 3 },
  { id: 2, type: 'table',     startLine: 5, endLine: 7 },
];

assert.strictEqual(extractBlockSource(lines, blocks[2]), '| A |\n|---|\n| 1 |');

const stack = new UndoStack();
const st1 = commitEdit({ lines, blocks, stack }, 1, 'para v2\n\nextra para');
assert.deepStrictEqual(st1.lines,
  ['# T', '', 'para v2', '', 'extra para', '', '| A |', '|---|', '| 1 |']);
// table block shifted by +2
assert.strictEqual(st1.blocks.find((b) => b.id === 2).startLine, 7);
// untouched lines byte-identical
assert.strictEqual(st1.lines[0], '# T');
assert.strictEqual(st1.lines.slice(-3).join('\n'), '| A |\n|---|\n| 1 |');
// undo restores exactly
const u = stack.undo(st1.lines);
assert.deepStrictEqual(u.lines, lines);

// no-change commit is a no-op (no undo entry)
const st2 = commitEdit({ lines, blocks, stack: new UndoStack() }, 1, 'para');
assert.strictEqual(st2.op, null, 'identical text → no op pushed');

// -- Task 4 fix (review, Important): commitListBlockRemoval() line math -----
// Reviewer's exact probe shape: heading, blank, a ONE-item list, blank,
// trailer — removing the list must absorb exactly ONE of its two blank
// separators, not leave a doubled (or zero) blank line.
{
  const rLines = ['# Doc', '', '- Only item', '', 'Trailer'];
  const rBlocks = [
    { id: 0, type: 'heading',   startLine: 1, endLine: 1 },
    { id: 1, type: 'list',      startLine: 3, endLine: 3 },
    { id: 2, type: 'paragraph', startLine: 5, endLine: 5 },
  ];
  const rStack = new UndoStack();
  const r1 = commitListBlockRemoval({ lines: rLines, blocks: rBlocks, stack: rStack }, 1);
  assert.deepStrictEqual(r1.lines, ['# Doc', '', 'Trailer'],
    'removing the only item of a one-item list must delete the block AND absorb ' +
    'exactly one blank separator, not leave a stray blank line');
  assert.strictEqual(r1.lines.join('\n'), '# Doc\n\nTrailer',
    'exact byte contract: "# Doc\\n\\n- Only\\n\\nTrailer" -> "# Doc\\n\\nTrailer"');
  // trailing block (id 2) shifts up by 2 lines (one for the removed list
  // line itself, one for the absorbed trailing blank).
  assert.strictEqual(r1.blocks.find((b) => b.id === 2).startLine, 3);
  // undo restores the ORIGINAL file exactly, including both blank lines.
  const rUndo = rStack.undo(r1.lines);
  assert.deepStrictEqual(rUndo.lines, rLines, 'undo must restore the exact original bytes');

  // No blank neighbor on EITHER side (list is the entire file) -> nothing
  // to absorb, just the block's own line(s) removed.
  const soloLines = ['- Only item'];
  const soloBlocks = [{ id: 0, type: 'list', startLine: 1, endLine: 1 }];
  const soloStack = new UndoStack();
  const r2 = commitListBlockRemoval({ lines: soloLines, blocks: soloBlocks, stack: soloStack }, 0);
  assert.deepStrictEqual(r2.lines, [], 'a list with no blank neighbors on either side leaves an empty file');
  assert.deepStrictEqual(soloStack.undo(r2.lines).lines, soloLines, 'undo restores the solo-list file exactly');

  // No TRAILING blank (list is the LAST block, EOF right after) -> falls
  // back to absorbing the LEADING blank instead.
  const eofLines = ['# Doc', '', '- Only item'];
  const eofBlocks = [
    { id: 0, type: 'heading', startLine: 1, endLine: 1 },
    { id: 1, type: 'list',    startLine: 3, endLine: 3 },
  ];
  const eofStack = new UndoStack();
  const r3 = commitListBlockRemoval({ lines: eofLines, blocks: eofBlocks, stack: eofStack }, 1);
  assert.deepStrictEqual(r3.lines, ['# Doc'],
    'no trailing blank to absorb (EOF) must fall back to absorbing the leading blank');
  assert.deepStrictEqual(eofStack.undo(r3.lines).lines, eofLines, 'undo restores the EOF-list file exactly');
}

// -- v3.17.14 R3 (K6): a range glued to the line above (no blank between) ---
// keeps the blank after it. The edit page's run for `- three` ends at an
// empty transient standing between it and `- one`, so ⠿ 刪除 removed it as a
// whole list; absorbing the blank after wrote `- one\nNext.`, and `Next.`
// became the item's lazy continuation line. Measured on 60f4417.
{
  const gLines = ['# Doc', '', '- one', '- three', '', 'Next.'];
  const gBlocks = [
    { id: 0, type: 'heading',   startLine: 1, endLine: 1 },
    { id: 1, type: 'list',      startLine: 3, endLine: 4 },
    { id: 2, type: 'paragraph', startLine: 6, endLine: 6 },
  ];
  const gStack = new UndoStack();
  const g1 = commitRangeRemoval({ lines: gLines, blocks: gBlocks, stack: gStack }, 4, 4);
  assert.strictEqual(g1.lines.join('\n'), '# Doc\n\n- one\n\nNext.',
    'a range glued to the line above keeps the blank after it');
  assert.strictEqual(g1.blocks.find((b) => b.id === 2).startLine, 5, 'the paragraph shifts up by the one removed line');
  assert.deepStrictEqual(gStack.undo(g1.lines).lines, gLines, 'undo restores the exact original bytes');
  // a list that interrupts a paragraph: removing the list must not make the
  // next paragraph a continuation of the first
  const pLines = ['Para', '- a', '', 'Next'];
  const pBlocks = [
    { id: 0, type: 'paragraph', startLine: 1, endLine: 1 },
    { id: 1, type: 'list',      startLine: 2, endLine: 2 },
    { id: 2, type: 'paragraph', startLine: 4, endLine: 4 },
  ];
  const p1 = commitRangeRemoval({ lines: pLines, blocks: pBlocks, stack: new UndoStack() }, 2, 2);
  assert.strictEqual(p1.lines.join('\n'), 'Para\n\nNext', 'a list glued under a paragraph keeps the blank after it');
}

// -- §10-gap fix: commitBlockInsertion() line math ---------------------------
// Mirrors commitListBlockRemoval()'s own three-case coverage above, in
// reverse: mid-doc (reuse the existing trailing blank as the separator to
// whatever follows), EOF (no trailing content to separate from — no trailing
// blank added), and a non-blank neighbor (no blank line to reuse — a fresh
// trailing separator is added so the new block doesn't merge into the next
// one when re-lexed).
{
  // mid-doc: hovered block already has a blank line after it (the normal
  // case) — that existing blank is REUSED as NEWBLOCK's own trailing
  // separator, not doubled up.
  const mLines = ['# Doc', '', 'Para1', '', 'Para2'];
  const mBlocks = [
    { id: 0, type: 'heading',   startLine: 1, endLine: 1 },
    { id: 1, type: 'paragraph', startLine: 3, endLine: 3 },
    { id: 2, type: 'paragraph', startLine: 5, endLine: 5 },
  ];
  const mStack = new UndoStack();
  const m1 = commitBlockInsertion({ lines: mLines, blocks: mBlocks, stack: mStack }, 1, ['NEWBLOCK']);
  assert.deepStrictEqual(m1.lines, ['# Doc', '', 'Para1', '', 'NEWBLOCK', '', 'Para2']);
  assert.strictEqual(m1.lines.join('\n'), '# Doc\n\nPara1\n\nNEWBLOCK\n\nPara2',
    'exact byte contract: one fresh leading blank, existing trailing blank reused');
  assert.strictEqual(m1.newStartLine, 5, 'new block content starts at line 5 (1-indexed)');
  // trailing block (id 2) shifts down by 2 lines (blank + NEWBLOCK).
  assert.strictEqual(m1.blocks.find((b) => b.id === 2).startLine, 7);
  assert.deepStrictEqual(mStack.undo(m1.lines).lines, mLines, 'undo restores the exact original bytes');

  // EOF: hovered block is the LAST block in the file — no trailing blank is
  // added (nothing follows to separate from).
  const eLines = ['# Doc', '', 'Para1'];
  const eBlocks = [
    { id: 0, type: 'heading',   startLine: 1, endLine: 1 },
    { id: 1, type: 'paragraph', startLine: 3, endLine: 3 },
  ];
  const eStack = new UndoStack();
  const m2 = commitBlockInsertion({ lines: eLines, blocks: eBlocks, stack: eStack }, 1, ['NEWBLOCK']);
  assert.deepStrictEqual(m2.lines, ['# Doc', '', 'Para1', '', 'NEWBLOCK']);
  assert.strictEqual(m2.lines.join('\n'), '# Doc\n\nPara1\n\nNEWBLOCK',
    'EOF: no trailing blank line appended after the new block');
  assert.strictEqual(m2.newStartLine, 5);
  assert.deepStrictEqual(eStack.undo(m2.lines).lines, eLines, 'undo restores the exact original (EOF) bytes');

  // non-blank neighbor: the hovered block is immediately followed by
  // another block's content with NO blank line between them (malformed/
  // edge-case input) — a fresh trailing blank is added so NEWBLOCK doesn't
  // merge into what follows when the document is re-lexed.
  const nLines = ['Para1', 'Para2'];
  const nBlocks = [
    { id: 0, type: 'paragraph', startLine: 1, endLine: 1 },
    { id: 1, type: 'paragraph', startLine: 2, endLine: 2 },
  ];
  const nStack = new UndoStack();
  const m3 = commitBlockInsertion({ lines: nLines, blocks: nBlocks, stack: nStack }, 0, ['NEWBLOCK']);
  assert.deepStrictEqual(m3.lines, ['Para1', '', 'NEWBLOCK', '', 'Para2']);
  assert.strictEqual(m3.lines.join('\n'), 'Para1\n\nNEWBLOCK\n\nPara2',
    'no pre-existing blank to reuse: a fresh trailing blank is added too');
  assert.strictEqual(m3.newStartLine, 3);
  assert.deepStrictEqual(nStack.undo(m3.lines).lines, nLines, 'undo restores the exact original bytes');

  // Multi-line new block (e.g. the table skeleton) round-trips too.
  const tLines = ['Para1', '', 'Para2'];
  const tBlocks = [
    { id: 0, type: 'paragraph', startLine: 1, endLine: 1 },
    { id: 1, type: 'paragraph', startLine: 3, endLine: 3 },
  ];
  const tStack = new UndoStack();
  const m4 = commitBlockInsertion({ lines: tLines, blocks: tBlocks, stack: tStack }, 0,
    ['| A | B |', '|---|---|', '|  |  |']);
  assert.strictEqual(m4.lines.join('\n'), 'Para1\n\n| A | B |\n|---|---|\n|  |  |\n\nPara2');
  assert.strictEqual(m4.newStartLine, 3);
  assert.deepStrictEqual(tStack.undo(m4.lines).lines, tLines, 'undo restores exactly, multi-line insert included');
}

// -- v3.4.2: which pastes are list-shaped -----------------------------------
// LIST_LINE_RE decides whether a line opens a list item. Two oracles, because
// one of them is only valid for part of the input:
//
//   * UNINDENTED lines are pinned against the REAL lexer (buildBlockMap). A
//     regex agreeing with list-md.js's sibling regex would prove only that the
//     two were copied from each other; agreeing with marked proves the claim.
//   * INDENTED lines cannot use that oracle. In isolation `    - x` lexes as a
//     code block, and a tab-indented item likewise — but every use of this
//     regex is INSIDE a list run, where exactly those lines are nested items.
//     The first cut of this test asserted the lexer's isolated answer and
//     "failed" on '\t- tabbed' for that reason; the oracle was wrong, not the
//     regex. They are asserted directly instead, with the context named.
{
  const { buildBlockMap } = require('../lib/editor/blockmap.js');
  const lexerSaysLi = (line) => {
    const b = buildBlockMap(line + '\n').blocks;
    return b.length > 0 && b[0].type === 'li';
  };
  const unindented = [
    '- a', '* a', '+ a', '1. a', '9. a', '1) a', '123456789. a',
    '- [ ] task', '- [x] done',
    'plain', '', '-a', '1.a', '1234567890. too many digits',
    '#### heading', '> quote', '|a|b|',
  ];
  for (const line of unindented) {
    assert.strictEqual(LIST_LINE_RE.test(line), lexerSaysLi(line),
      'LIST_LINE_RE must agree with the lexer on ' + JSON.stringify(line) +
      ' (regex says ' + LIST_LINE_RE.test(line) + ', lexer says ' + lexerSaysLi(line) + ')');
  }
  // Indented lines: the claim is about what they mean inside a run.
  for (const line of ['  - indented', '\t- tabbed', '    - deeply nested', '   1. ordered']) {
    assert.strictEqual(LIST_LINE_RE.test(line), true,
      'inside a list run an indented marker is a NESTED item, not a code block: ' +
      JSON.stringify(line));
  }
  for (const line of ['   ', '    plain indented text']) {
    assert.strictEqual(LIST_LINE_RE.test(line), false,
      'indentation alone is not a marker: ' + JSON.stringify(line));
  }

  // pasteIsAllListLines(): "every line belongs to a list", where belonging
  // includes indented continuations and blank lines inside the paste.
  const T = [
    [['- a'], true, 'a single item'],
    [['- a', '- b'], true, 'two items'],
    [['1. a', '   wrapped continuation', '- b'], true, 'an indented continuation belongs'],
    [['- a', '', '- b'], true, 'a blank line INSIDE the paste is fine — looseness is the author’s choice'],
    [['', '- a', ''], true, 'leading and trailing blanks are ignored'],
    [['- a', 'paragraph'], false, 'a list followed by a paragraph is not all-list'],
    [['paragraph', '- a'], false, 'a paragraph first is not all-list either'],
    [['paragraph'], false, 'no list line at all'],
    [[''], false, 'nothing but blanks is not a list'],
    [[], false, 'an empty paste is not a list'],
    [['   indented but no list above'], false,
      'indentation alone does not make a continuation — it has to continue something'],
  ];
  for (const [input, expected, why] of T) {
    assert.strictEqual(pasteIsAllListLines(input), expected,
      'pasteIsAllListLines(' + JSON.stringify(input) + ') — ' + why);
  }
  console.log('editor-client: list-shaped paste detection agrees with the lexer — OK');
}

// -- v3.4.2: commitBlockInsertion({ tight }) ---------------------------------
// The always-on leading blank line is correct for a paragraph and wrong for a
// list item: a blank line between items makes the list LOOSE, every item then
// renders as <p>, serializeBlocks() answers 'P' per item, and the whole run
// degrades read-only WITH NO BANNER. That is what a user sees as "I pasted an
// item next to my list and now Tab does nothing".
//
// `tight` is opt-in and the caller decides. The default must keep the exact
// byte contract measured above, so the first case here is a regression net,
// not a new claim.
{
  const listLines = ['# Doc', '', '- alpha', '  - child', '', 'After.'];
  const listBlocks = () => ([
    { id: 0, type: 'heading', startLine: 1, endLine: 1 },
    { id: 1, type: 'li', startLine: 3, endLine: 3 },
    { id: 2, type: 'li', startLine: 4, endLine: 4 },
    { id: 3, type: 'paragraph', startLine: 6, endLine: 6 },
  ]);

  // (a) default: unchanged, blank line and all.
  const dStack = new UndoStack();
  const d = commitBlockInsertion(
    { lines: listLines.slice(), blocks: listBlocks(), stack: dStack }, 2, ['- pasted']);
  assert.strictEqual(d.lines.join('\n'),
    '# Doc\n\n- alpha\n  - child\n\n- pasted\n\nAfter.',
    'default (no opts) must still write the leading blank — the contract every other caller relies on');

  // (b) tight, next line already blank: no leading blank, and the existing
  //     blank still separates the run from what follows.
  const tStack2 = new UndoStack();
  const t = commitBlockInsertion(
    { lines: listLines.slice(), blocks: listBlocks(), stack: tStack2 }, 2, ['- pasted'],
    { tight: true });
  assert.strictEqual(t.lines.join('\n'),
    '# Doc\n\n- alpha\n  - child\n- pasted\n\nAfter.',
    'tight: the pasted item joins the run with no blank line before it');
  assert.strictEqual(t.newStartLine, 5, 'tight: newStartLine points at the pasted line itself');
  assert.deepStrictEqual(tStack2.undo(t.lines).lines, listLines,
    'tight: undo restores the exact original bytes');

  // (c) tight, next line is another list item: still no blank on either side,
  //     otherwise the item that follows gets divorced from the run instead.
  const midLines = ['- a', '- b'];
  const mStack2 = new UndoStack();
  const m = commitBlockInsertion(
    { lines: midLines.slice(),
      blocks: [{ id: 0, type: 'li', startLine: 1, endLine: 1 },
               { id: 1, type: 'li', startLine: 2, endLine: 2 }],
      stack: mStack2 },
    0, ['- pasted'], { tight: true });
  assert.strictEqual(m.lines.join('\n'), '- a\n- pasted\n- b',
    'tight: a list line following the insert needs no separator either');
  assert.deepStrictEqual(mStack2.undo(m.lines).lines, midLines, 'tight: undo restores exactly');

  // (d) tight, next line is a PARAGRAPH: the trailing blank is still required,
  //     or the paragraph is swallowed into the last list item when re-lexed.
  const pLines = ['- a', 'Paragraph immediately after.'];
  const pStack = new UndoStack();
  const pr = commitBlockInsertion(
    { lines: pLines.slice(),
      blocks: [{ id: 0, type: 'li', startLine: 1, endLine: 1 },
               { id: 1, type: 'paragraph', startLine: 2, endLine: 2 }],
      stack: pStack },
    0, ['- pasted'], { tight: true });
  assert.strictEqual(pr.lines.join('\n'),
    '- a\n- pasted\n\nParagraph immediately after.',
    'tight: a non-list neighbour still gets its separating blank');
  assert.deepStrictEqual(pStack.undo(pr.lines).lines, pLines, 'tight: undo restores exactly');

  // (e) tight at EOF: nothing follows, nothing to separate from.
  const eLines2 = ['- a'];
  const eStack2 = new UndoStack();
  const e2 = commitBlockInsertion(
    { lines: eLines2.slice(),
      blocks: [{ id: 0, type: 'li', startLine: 1, endLine: 1 }],
      stack: eStack2 },
    0, ['- pasted'], { tight: true });
  assert.strictEqual(e2.lines.join('\n'), '- a\n- pasted', 'tight at EOF: no trailing blank');
  assert.deepStrictEqual(eStack2.undo(e2.lines).lines, eLines2, 'tight at EOF: undo restores exactly');

  // (f) multi-item paste, indentation preserved byte for byte. Re-serialising
  //     the run instead would normalise these markers — and that is the trap
  //     duplicateListItems() documents ('~5px' -> '\~5px').
  const multiLines = ['- a', ''];
  const muStack = new UndoStack();
  const mu = commitBlockInsertion(
    { lines: multiLines.slice(),
      blocks: [{ id: 0, type: 'li', startLine: 1, endLine: 1 }],
      stack: muStack },
    0, ['- one', '  - nested ~5px', '- two'], { tight: true });
  assert.strictEqual(mu.lines.join('\n'), '- a\n- one\n  - nested ~5px\n- two\n',
    'tight: a multi-item paste lands verbatim, indentation and escapes untouched');

  console.log('editor-client: commitBlockInsertion({ tight }) — OK');
}

// -- Finding 5: empty heading emits no trailing space ------------------------
// withHeadingDepth(): normal (non-empty) heading text still keeps its single
// space separator, unchanged.
assert.strictEqual(withHeadingDepth('## hello', 3), '### hello');
// An emptied-out heading (all text deleted) must NOT carry a trailing space
// with nothing after it (spec §4 no-trailing-whitespace).
assert.strictEqual(withHeadingDepth('## hello', 2), '## hello');
assert.strictEqual(withHeadingDepth('##', 3), '###');
assert.strictEqual(withHeadingDepth('## ', 4), '####');
for (const line of ['###', '####']) {
  assert.strictEqual(line, line.replace(/\s+$/, ''), `withHeadingDepth output must have no trailing whitespace: ${JSON.stringify(line)}`);
}
// marked must still lex the no-space empty heading as a genuine heading
// token (not silently degrade to a paragraph) — the fix's core assumption.
{
  const tokens = marked.lexer('###');
  assert.strictEqual(tokens[0].type, 'heading');
  assert.strictEqual(tokens[0].depth, 3);
  assert.strictEqual(tokens[0].text, '');
}

// -- page wiring presence ---------------------------------------------------
// client.js and the feature files moved out of it (lib/editor/page/): every check
// below follows a feature to its own file.
const { CLIENT_ONLY, PAGE_PARTS, clientSource } = require('./tools/client-source.js');
const src = clientSource();
for (const needle of ['__ED__', 'Ctrl', 'beforeunload', '/api/save',
                      '/api/render', '/api/ping', '409',
                      '__md2docInitDiagrams', 'ed-raw',
                      'ed-wys-cell', 'ed-tb-insert', 'wireBlockSelection',
                      // S3 Task 2: 'ed-selected' is BACK, and it is a
                      // different feature wearing a recycled name. It used to
                      // be the retired click-select edit bar's single-block
                      // blue OUTLINE (`.ed-block.ed-selected { outline: 2px
                      // solid #3b82f6 }`, commit 4bfafd5) and was on the
                      // must-NOT-reference list below for that reason. Spec
                      // §4.4 names the same class for block MULTI-select's
                      // semi-transparent tint, so the guard had to move sides
                      // rather than be deleted — see the note on that list.
                      'ed-selected', 'md2docSelection']) {
  assert.ok(src.includes(needle), `client.js must reference ${needle}`);
}
// The old hover-gutter DOM wiring must be gone (replaced by the click-bar,
// itself later retired in favor of always-on arming — see Task 5).
assert.ok(!/ed-gutter/.test(src), 'client.js must not reference the removed .ed-gutter');
assert.ok(!/attachGutters/.test(src), 'client.js must not reference the removed attachGutters()');
// Task 5: the click-select edit bar (its last consumer, tables, is retired
// in this task — T2 already retired it for paragraph/heading) must be
// fully gone, not just unused.
// 'ed-selected' was on this list until S3 Task 2 and is now on the
// must-reference list above: the retired bar owned that class name, and the
// block multi-select tint (spec §4.4) now owns it. The retirement guarantee is
// unweakened — it never rested on the CSS class alone. Every piece of the
// bar's actual WIRING is still named here ('selectedBlockEl' held the one
// selected element, 'showBarFor'/'dismissBar'/'updateBarButtons' were its
// whole lifecycle, 'ed-bar' its own root class), so resurrecting the bar
// without tripping this list is not possible.
//
// v3.3.0: the converse is NOT true, and it costs a whole suite run when it
// happens. These are bare substrings, and 'ed-bar' sits inside the ordinary
// English word 'fix' + 'ed-bar' — so a COMMENT in client.js that says
// something about the fixed toolbar trips this assertion with nothing
// resurrected at all. That is exactly how it was tripped: a comment added
// beside updateToolbar()'s signature diff read "no fixed-bar button speaks
// for", and `npm test` came back with 'client.js must NOT reference the
// retired ed-bar'. It was reworded, not excused.
//
// Do NOT loosen these into word-boundary patterns to make that go away. The
// guard's job is to be impossible to slip past, and a \b anchor is exactly
// the kind of loophole a resurrection would come back through
// (`class="edBar"`, `ed-bar-2`, a template that concatenates the name). The
// cost of the collision is one reworded sentence; the cost of a porous guard
// is the retirement itself. If you are here because this assertion just fired,
// read the offending line first — a prose word is the likelier cause than a
// resurrection, and 'ed-bar' / 'dismissBar' / 'showBarFor' /
// 'updateBarButtons' are all substrings that ordinary prose can produce.
for (const needle of ['ed-bar', 'openTableEditor', 'runTableStructureOp',
                      'selectedBlockEl', 'dismissBar', 'showBarFor', 'updateBarButtons']) {
  assert.ok(!src.includes(needle), `client.js must NOT reference the retired ${needle}`);
}

// -- v3.4.0 batch3 Task 7: the Reload gate, and the arithmetic under the net-zero unwind --
//
// Task 6 MEASURED the hole this closes: with the wave editor open over a real
// paint, `document.title` was 'doc', the file on disk was byte-identical, and
// the conflict banner's Reload — its only way forward — raised no beforeunload
// dialog at all. The reason was structural, not a missing call: the unload
// guard asks documentIsDirty(), documentIsDirty() is about `lines`, and a
// waveform had never been in `lines`.
//
// Two halves close it, and each one has a guard here because each fails
// silently on its own. test/editor-journey.test.js's wave/T7c drives the real
// button through a real browser; these are the cheap structural twins that red
// in one second instead of ten minutes.
{
  // Half one: every wave write-back goes through commitRangeEdit(), so the
  // ordinary `stack.dirtyDepth` term already counts a drawing. A write-back
  // that assigned `lines` from anywhere else would leave the dot, the save
  // button, the unload guard AND undo all blind at once.
  const body = src.slice(src.indexOf('function writeWaveGestureBack'),
                         src.indexOf('function bodyNow'));
  assert.ok(body.length > 0, 'writeWaveGestureBack() must exist');
  assert.ok(body.includes('commitRangeEdit({ lines, blocks, stack }'),
    'the wave write-back must commit through commitRangeEdit() like every other ' +
    'structural gesture — never by assigning `lines` itself');
  const assigns = body.match(/^\s*lines = .*$/gm) || [];
  assert.deepStrictEqual(assigns.map((l) => l.trim()), ['lines = result.lines;'],
    'the only `lines =` in the wave write-back must be commitRangeEdit()\'s own ' +
    'result. Got ' + JSON.stringify(assigns));

  // The one OTHER place in the wave path that writes `lines`, and the pairing
  // that makes it legitimate: it is a restore BY VALUE of the snapshot taken at
  // session open, and it only ever runs alongside the pops that take the same
  // ops off the stack. A `lines =` here without the discardTop() beside it
  // would be a document rewind the history never heard about. (Since wave
  // redesign Task 11 its only caller is the net-zero unwind in
  // writeWaveGestureBack(): a session whose drawing has come back to the bytes
  // it opened over takes its own ops off again. Closing never unwinds.)
  const unwind = src.slice(src.indexOf('function unwindWaveOps'),
                           src.indexOf('function settleWaveBlocks'));
  assert.ok(unwind.length > 0, 'unwindWaveOps() must exist');
  const unwindAssigns = (unwind.match(/^\s*lines = .*$/gm) || []).map((l) => l.trim());
  assert.deepStrictEqual(unwindAssigns, ['lines = seam.baseLines;'],
    'the unwind may only put back the snapshot it took. Got ' +
    JSON.stringify(unwindAssigns));
  assert.ok(unwind.includes('stack.discardTop(lines)'),
    'and it must pop the ops it is reversing');
  assert.ok(unwind.includes('stack.setRedoTail(seam.baseRedoTail)'),
    'and hand back the redo branch its own first commit cleared (F3)');
  // fix 2 / R6: this used to pin the SPELLING of the predicate
  // (`stack.dirtyDepth !== seam.baseDirtyDepth + seam.ops`), and a semantically
  // wrong predicate keeping that spelling passed — which is exactly how
  // MUST-FIX 1 slipped through. What is pinned here now is only that the
  // decision is delegated to one named, exported, PURE function; the function's
  // BEHAVIOUR is driven below against a real UndoStack, including from the
  // negative baseline the old arithmetic could not see.
  assert.ok(unwind.includes('if (!waveDiscardIsSafe(stack, seam)) return false;'),
    'the unwind must ask waveDiscardIsSafe() and nothing else');
  assert.ok(!unwind.includes('dirtyDepth'),
    'and it must not re-derive the answer from a distance that can be negative');

  // fix 1 / F2 — the close render is allowed to fail and the work is allowed to
  // stay, but `blocks` may not be left addressing the pre-session document. The
  // settle has to happen BEFORE the render rather than on its failure branch,
  // so it also covers the window in which the overlay is re-opened while the
  // settling render is still in flight.
  const finishAt = src.indexOf('async function finishWaveSession');
  const finishEnd = src.indexOf('async function undoWaveSession');
  assert.ok(finishAt !== -1 && finishEnd > finishAt,
    'finishWaveSession() must exist, followed by undoWaveSession() (wave redesign Task 11)');
  const finish = src.slice(finishAt, finishEnd);
  const settleAt = finish.indexOf('settleWaveBlocks(seam);');
  const renderAt = finish.indexOf('await safeRerenderAll(');
  assert.notStrictEqual(settleAt, -1,
    'the commit close must settle `blocks` from the session\'s own arithmetic — ' +
    'a failed render leaves nothing else to do it');
  assert.notStrictEqual(renderAt, -1, 'and it must still render');
  assert.ok(settleAt < renderAt,
    'and the settle must come BEFORE the render, not on its failure branch');
  // MIGRATED by wave redesign Task 11 (spec section 4.8): closing ALWAYS keeps.
  // This used to pin the one `lines =` of the Escape branch's revert commit;
  // that branch is gone with the discard it implemented, so the close writes
  // no `lines` at all — everything the session drew is already in the
  // document, gesture by gesture, and the close only renders it.
  const finishAssigns = (finish.match(/^\s*(?:if \(.*\) )?lines = .*$/gm) || [])
    .map((l) => l.trim());
  assert.deepStrictEqual(finishAssigns, [],
    'closing the wave editor must not write `lines` — it keeps what the session wrote. Got ' +
    JSON.stringify(finishAssigns));
  assert.ok(!finish.includes("'escape'"),
    'and it has no Escape branch: Esc, ✕ and 完成 all only close (spec 4.8)');
  // The undo offer (spec 4.8: 關閉後立刻 Ctrl+Z＝整段退回). Made only by a close
  // that wrote something, AFTER the close render (an offer that could be used
  // while the close render is still in flight would race it), and pinned field
  // by field: the opening body (the seam's own copy, never the store's rebased
  // source — Rulings R16/R17), the block by id, and the identity of `lines`
  // plus the stack depth at that moment, which are what make it expire.
  // Fix round 1 / R24: the revert pops the session's `count` entries, so the
  // offer is made only when the stack really is `baseDepth + ops` deep — the
  // session's entries are exactly the top `count` — and it records baseDepth.
  const offerAt = finish.indexOf('waveUndoOffer = {');
  assert.notStrictEqual(offerAt, -1, 'the close must make the whole-session undo offer');
  assert.ok(offerAt > renderAt, 'after the close render');
  const depthGate = finish.indexOf('if (stack.depth === seam.baseDepth + seam.ops) {');
  assert.ok(depthGate !== -1 && depthGate < offerAt,
    'and only when the session\'s entries are exactly the top of the stack (R24)');
  assert.ok(finish.indexOf('if (seam.ops === 0) return;') !== -1 &&
    finish.indexOf('if (seam.ops === 0) return;') < offerAt,
    'and only when the session wrote something (spec: 內容最後回到原樣就不跳提示)');
  const offer = finish.slice(offerAt, finish.indexOf('};', offerAt));
  for (const field of ['blockId: seam.blockId', 'startLine: seam.startLine', 'endLine: seam.endLine',
                       'baseSource: seam.baseSource', 'baseDepth: seam.baseDepth', 'lines: lines',
                       'depth: stack.depth', 'count: seam.ops']) {
    assert.ok(offer.includes(field), 'the offer carries ' + field + '. Got: ' + offer);
  }
  assert.ok(finish.includes("showWaveNotice('波形已更新（' + seam.ops + ' 處修改）· Ctrl+Z 整段復原', '整段復原',"),
    'the close says how many gestures it kept and offers 整段復原, through the notice that never ' +
    'replaces a red card (Ruling R11)');

  // fix 2 / R2 — `switchAwayFrom()` answers false when it could NOT resolve what
  // was open (a commit whose render failed), and an editor then stays live
  // BEHIND the overlay. The session's own Ctrl+S runs commitThenSave()
  // (`switchAwayFrom()`, then `save()` when it answered true), which commits it and pushes a
  // NON-wave op inside the session — whose line delta settleWaveBlocks() would
  // attribute to the wave block, i.e. F2's failure shape through a door F2 did
  // not close. waveDiscardIsSafe()'s depth question catches the discard half of
  // that (driven above); this pins the half that prevents it happening at all.
  // Every other caller of switchAwayFrom() in this file already treats false as
  // "do not proceed".
  const openFn = src.slice(src.indexOf('async function openWaveEditor'),
                           src.indexOf('function writeWaveGestureBack'));
  assert.ok(openFn.length > 0, 'openWaveEditor() must exist');
  // (Through liveForPress(), lib/editor/page/press-keep.js: null
  // when the switch answered false.)
  assert.ok(/await liveForPress\([^;]*;\s*if \(!blockEl\b[^\n]*\) return;/.test(openFn),
    'openWaveEditor() must not open over an editor it could not resolve');
  const pressKeep = fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', 'page', 'press-keep.js'), 'utf8');
  assert.strictEqual(pressKeep.split('await switchAwayFrom()').length - 1,
    pressKeep.split('(await switchAwayFrom())) return null;').length - 1, 'and liveForPress() answers null every time the switch did not');
  assert.ok(!/^\s*await switchAwayFrom\(\);\s*$/m.test(openFn),
    'and must not call it for its side effect alone');

  // The CALL, not the name: the comment right beside the failure branch says
  // 「Deliberately NOT rollbackFailedRender()」, and a bare-substring test here
  // would be tripped by the sentence that explains the decision.
  assert.ok(!finish.includes('rollbackFailedRender({'),
    'the commit close deliberately keeps the work on a failed render (deviation ' +
    '1) — if that ever changes, the settle above stops being what makes it safe');

  // Half two: a REFUSED gesture reaches no `lines` at all by definition, so
  // dirtyDepth cannot see it. documentIsDirty() carries a third term for it.
  const dirtyFn = src.slice(src.indexOf('function documentIsDirty()'));
  const dirtyBody = dirtyFn.slice(0, dirtyFn.indexOf('}') + 1);
  assert.ok(dirtyBody.includes('waveUnwrittenEdit'),
    'documentIsDirty() must count a wave gesture the file could not hold — it is ' +
    'the one kind of unsaved work `stack.dirtyDepth` cannot see. Got: ' + dirtyBody);
}

// The arithmetic the net-zero unwind depends on, driven rather than asserted
// about.
//
// The wave editor commits on every gesture, so a session is N ops deep on the
// document stack. When its drawing comes back to the exact bytes it opened over
// (paint, then the overlay's own undo), writeWaveGestureBack() takes the N ops
// back off. That has to leave BOTH the bytes and the dirty depth exactly where
// the session found them — a revert COMMIT would restore the bytes and leave
// the depth at N+1, i.e. a ● and an unload prompt over a document that is
// byte-identical to what it was. (Until wave redesign Task 11 the Escape
// discard took the same road; closing now always keeps, see below.)
{
  const st = { lines: ['# W', '', '```wavedrom', "{ signal: [{ name: 'a', wave: '01' }] }", '```'],
               blocks: [{ id: 0, type: 'heading', startLine: 1, endLine: 1 },
                        { id: 1, type: 'code', startLine: 3, endLine: 5 }],
               stack: new UndoStack() };
  const baseLines = st.lines;
  const baseDepth = st.stack.dirtyDepth;
  assert.strictEqual(baseDepth, 0, 'fixture: a fresh stack is clean');
  // Three gestures, each one a whole-body rewrite at the fence's body range.
  for (const wave of ['0.1', '0.11', '0.111']) {
    const r = commitRangeEdit(st, 4, 4, "{ signal: [{ name: 'a', wave: '" + wave + "' }] }");
    assert.notStrictEqual(r.op, null, 'fixture: each gesture must really commit');
    st.lines = r.lines;
  }
  assert.strictEqual(st.stack.dirtyDepth, 3, '三個手勢就是三筆 op');
  assert.notDeepStrictEqual(st.lines, baseLines, 'fixture: the document really moved');
  // …and the unwind takes all three back off.
  for (let i = 0; i < 3; i++) st.lines = st.stack.discardTop(st.lines).lines;
  assert.deepStrictEqual(st.lines, baseLines,
    'the unwind must put the bytes back exactly. Got ' + JSON.stringify(st.lines));
  assert.strictEqual(st.stack.dirtyDepth, baseDepth,
    'the unwind must put the DIRTY DEPTH back too — discardTop() leaves no redo entry, ' +
    'which is what separates it from a revert commit');
  assert.strictEqual(st.stack.undo(st.lines), null,
    'and nothing of the session may be left on the stack for a later Ctrl+Z');
  // The half that separates discardTop() from undo(), and the ONLY half that
  // does: undo() also lands the bytes and the depth back at base here, so a
  // test that stopped one line above would pass against an unwind built out of
  // undo() — driven, not reasoned about. What undo() leaves behind is a REDO
  // tail, and a Ctrl+Y over it would replay gestures whose net effect was
  // nothing.
  assert.strictEqual(st.stack.redo(st.lines), null,
    'the unwind must leave nothing to REDO either');
}

// fix 1 / F1 — the case the block above cannot express, and the reason the
// unwind asks waveDiscardIsSafe() before it pops.
//
// Ctrl+S is the ONE gesture the wave modal deliberately does not swallow, and
// `markSaved()` sets `_savedDepth` to an ABSOLUTE index. Popping below that
// index makes `dirtyDepth` negative — which still reads as dirty, so nothing
// looks wrong — and the next few ordinary commits then walk it back up THROUGH
// zero, at which point documentIsDirty() answers false over a document that
// differs from disk and the conflict banner's Reload destroys it without a
// dialog. MEASURED end to end on the real page before this fix (then on the
// Escape discard, which wave redesign Task 11 retired).
//
// Both halves are DRIVEN here: first that the blind pop really does go clean
// (so the guard is guarding something real), then that a revert COMMIT — what
// the whole-session undo after closing is (spec 4.8: 以一般 commit 寫回) — never
// can.
{
  const body = (w) => "{ signal: [{ name: 'a', wave: '" + w + "' }] }";
  const fresh = () => ({
    lines: ['# W', '', '```wavedrom', body('01'), '```'],
    blocks: [{ id: 0, type: 'heading', startLine: 1, endLine: 1 },
             { id: 1, type: 'code', startLine: 3, endLine: 5 }],
    stack: new UndoStack(),
  });
  const paint = (st, w) => {
    const r = commitRangeEdit(st, 4, 4, body(w));
    assert.notStrictEqual(r.op, null, 'fixture: each gesture must really commit');
    st.lines = r.lines;
  };
  const tailEdit = (st, n) => {
    // An ordinary edit somewhere else in the document, one op each.
    const r = commitRangeEdit(st, 1, 1, '# W' + n);
    assert.notStrictEqual(r.op, null, 'fixture: the ordinary edit must commit');
    st.lines = r.lines;
  };

  // The derived predicate the implementation uses to tell the two apart.
  {
    const st = fresh();
    const baseDepth = st.stack.dirtyDepth;
    paint(st, '0.1'); paint(st, '0.11');
    assert.strictEqual(st.stack.dirtyDepth, baseDepth + 2,
      'with no save inside the session, dirtyDepth is exactly base + ops — this ' +
      'equality IS the predicate, not a second copy of the stack kept by hand');
    st.stack.markSaved();
    paint(st, '0.111');
    assert.notStrictEqual(st.stack.dirtyDepth, baseDepth + 3,
      'and a save inside the session breaks it, which is how the session knows');
  }

  // THE TRAP, and what now stops it.
  //
  // MIGRATED by fix 2. This block used to end by asserting that two ordinary
  // edits after a blind pop made `dirtyDepth` read exactly 0 — the measured
  // data-loss path, pinned as the thing the guard existed to avoid. That
  // number is no longer reachable: `UndoStack` now invalidates the save marker
  // the moment a push lands below it, because the branch that produced the
  // saved bytes has been replaced and no undo/redo can get back to it. The
  // sequence is kept, and every step now asserts the invariant itself —
  // `isDirty()` over a document that genuinely differs from disk — instead of
  // the distance that used to pass through zero.
  {
    const st = fresh();
    const baseLines = st.lines;
    paint(st, '0.1'); paint(st, '0.11');
    st.stack.markSaved();                   // disk now holds the 2-gesture state
    paint(st, '0.111');
    for (let i = 0; i < 3; i++) st.lines = st.stack.discardTop(st.lines).lines;
    assert.deepStrictEqual(st.lines, baseLines, 'the bytes did go back');
    assert.strictEqual(st.stack.dirtyDepth, -2,
      'and the depth is NEGATIVE — the pop went below the save point, which is ' +
      'the state the old arithmetic could climb back out of');
    assert.strictEqual(st.stack.isDirty(), true,
      'memory is at the base and disk holds two gestures, so it is dirty');
    for (const tag of ['A', 'B', 'C', 'D']) {
      tailEdit(st, tag);
      assert.strictEqual(st.stack.isDirty(), true,
        'edit ' + tag + ': no number of ordinary edits may make this read clean — ' +
        'disk still holds a waveform memory does not, plus every one of these ' +
        'edits. Before fix 2 the SECOND one landed on exactly 0');
    }
  }

  // A revert COMMIT when a save landed inside the session — the shape of the
  // whole-session undo after closing (spec section 6: session 中按過 Ctrl+S).
  {
    const st = fresh();
    const baseLines = st.lines;
    paint(st, '0.1'); paint(st, '0.11');
    st.stack.markSaved();
    paint(st, '0.111');
    const r = commitRangeEdit(st, 4, 4, baseLines[3]);
    assert.notStrictEqual(r.op, null, 'the revert must be a real op');
    st.lines = r.lines;
    assert.deepStrictEqual(st.lines, baseLines,
      'the bytes go back the same way. Got ' + JSON.stringify(st.lines));
    assert.ok(st.stack.dirtyDepth > 0,
      'and the depth is POSITIVE — disk really does still hold the drawing');
    // The property, not one sample of it: the stack only grows from here, so
    // there is no number of later edits that can walk it back to zero.
    for (let i = 0; i < 6; i++) {
      tailEdit(st, 'E' + i);
      assert.notStrictEqual(st.stack.dirtyDepth, 0,
        'edit ' + i + ' must not be able to make the document read clean');
    }
  }
}

// wave redesign Task 11 (spec section 4.8) — closing keeps, and the first
// Ctrl+Z after closing reverts the whole session as ONE user step.
//
// Fix round 1 / Ruling R24: that step POPS the session's own entries off the
// document stack (stack.undo × count), and Ctrl+Y re-applies them
// (stack.redo × count). The first cut wrote the revert as an ordinary commit
// instead, and that ping-pongs: the second Ctrl+Z popped the revert and the
// whole drawing came back, so reaching an edit made before the session took
// count + 3 presses (6 for three gestures). Popping keeps the stack linear and
// the save marker honest.
//
// The undo offer's contract is "nothing happened to the document since the
// close": `lines` is the SAME array (every edit, undo, redo and reload replaces
// it), the stack is at the same depth, and no burst holds typing `lines` has
// not seen yet — waveOfferHolds(). The Ctrl+Y offer's is "the stack stands
// where the revert left it": the depth is the session's opening depth and the
// top of the redo branch is the very op objects the revert popped, in order —
// waveRedoHolds(). It is a STACK question rather than an identity of `lines`
// on purpose: an ordinary Ctrl+Z / Ctrl+Y pair over an earlier edit (T) moves
// `lines` and comes back to the same stack, and the drawing must still come
// back as one step after it. Both predicates are pure, so they are driven here;
// client.js's waveUndoOfferValid() / waveRedoOfferValid() only feed them.
{
  const closed = ['a', 'b'];
  const offer = { lines: closed, depth: 4 };
  assert.strictEqual(waveOfferHolds(offer, { lines: closed, depth: 4, burstOpen: false }), true,
    'the document as the close left it: the offer stands');
  assert.strictEqual(waveOfferHolds(offer, { lines: closed.slice(), depth: 4, burstOpen: false }), false,
    'the SAME bytes in another array is not the same document — identity is the contract ' +
    '(an edit and its undo land back on equal bytes, and that is still "something happened")');
  assert.strictEqual(waveOfferHolds(offer, { lines: closed, depth: 5, burstOpen: false }), false,
    'a different stack depth: something was pushed or popped');
  assert.strictEqual(waveOfferHolds(offer, { lines: closed, depth: 4, burstOpen: true }), false,
    'typing in a block that has not committed yet is a change too');
  assert.strictEqual(waveOfferHolds(null, { lines: closed, depth: 4, burstOpen: false }), false,
    'no offer, nothing holds');

  const g1 = {}; const g2 = {}; const g3 = {}; const other = {};
  const ro = { baseDepth: 2, ops: [g3, g2, g1] };
  assert.strictEqual(waveRedoHolds(ro, { depth: 2, tail: [other, g3, g2, g1], burstOpen: false }), true,
    'the revert\'s ops on top of the redo branch, at the opening depth: Ctrl+Y re-applies them');
  assert.strictEqual(waveRedoHolds(ro, { depth: 2, tail: [g3, g2, {}], burstOpen: false }), false,
    'equal-looking ops are not the same ops — identity again');
  assert.strictEqual(waveRedoHolds(ro, { depth: 1, tail: [g3, g2, g1, other], burstOpen: false }), false,
    'an ordinary Ctrl+Z after the revert moved the stack: not until it is redone');
  assert.strictEqual(waveRedoHolds(ro, { depth: 2, tail: [], burstOpen: false }), false,
    'a new edit cleared the redo branch: the session can never be re-applied');
  assert.strictEqual(waveRedoHolds(ro, { depth: 2, tail: [g3, g2, g1], burstOpen: true }), false,
    'typing not committed yet');
  assert.strictEqual(waveRedoHolds(null, { depth: 2, tail: [g3, g2, g1], burstOpen: false }), false,
    'no offer, nothing holds');

  // The lifecycle, on a real stack, in the order the click check drives it:
  // T (an edit before the session), three gestures, close, Ctrl+Z (the session),
  // Ctrl+Z (T), Ctrl+S, Ctrl+Y (T), Ctrl+Y (the session).
  const body = (w) => "{ signal: [{ name: 'a', wave: '" + w + "' }] }";
  const st = { lines: ['# W', '', '```wavedrom', body('01'), '```', '', 'Tail.'],
               blocks: [{ id: 0, type: 'heading', startLine: 1, endLine: 1 },
                        { id: 1, type: 'code', startLine: 3, endLine: 5 },
                        { id: 2, type: 'paragraph', startLine: 7, endLine: 7 }],
               stack: new UndoStack() };
  const t = commitRangeEdit(st, 7, 7, 'Tail.X');
  assert.notStrictEqual(t.op, null, 'fixture: T commits');
  st.lines = t.lines;
  const baseSource = st.lines[3];
  const baseDepth = st.stack.depth;
  for (const w of ['0.1', '0.11', '0.111']) {
    const r = commitRangeEdit(st, 4, 4, body(w));
    assert.notStrictEqual(r.op, null, 'fixture: each gesture must really commit');
    st.lines = r.lines;
  }
  const painted = st.lines;
  assert.strictEqual(st.stack.depth, baseDepth + 3, 'the offer is made only when depth === baseDepth + ops');
  // Ctrl+Z: pop the session's three entries as one step.
  const popped = [];
  for (let i = 0; i < 3; i++) { const r = st.stack.undo(st.lines); popped.push(r.op); st.lines = r.lines; }
  assert.strictEqual(st.lines[3], baseSource, 'the block body is the opening body again');
  assert.strictEqual(st.lines[6], 'Tail.X', 'and T is untouched');
  assert.strictEqual(st.stack.depth, baseDepth, 'at the session\'s opening depth');
  const redoOffer = { baseDepth: baseDepth, ops: popped };
  assert.strictEqual(waveRedoHolds(redoOffer, { depth: st.stack.depth, tail: st.stack.redoTail(), burstOpen: false }), true,
    'the Ctrl+Y offer holds right after the revert');
  // Ctrl+Z again: T, not the revert (no ping-pong).
  const u = st.stack.undo(st.lines); st.lines = u.lines;
  assert.strictEqual(st.lines[6], 'Tail.', 'the second Ctrl+Z undoes T');
  assert.strictEqual(st.lines[3], baseSource, 'and the drawing stays reverted');
  st.stack.markSaved();                      // disk: neither T nor the drawing
  assert.strictEqual(st.stack.isDirty(), false, 'fixture: saved');
  // Ctrl+Y: T comes back, and with it the Ctrl+Y offer holds again.
  const y = st.stack.redo(st.lines); st.lines = y.lines;
  assert.strictEqual(st.lines[6], 'Tail.X', 'Ctrl+Y redoes T');
  assert.strictEqual(waveRedoHolds(redoOffer, { depth: st.stack.depth, tail: st.stack.redoTail(), burstOpen: false }), true,
    'an ordinary undo and redo of T leave the session\'s ops where the revert put them');
  // Ctrl+Y: the session, as one step.
  for (let i = 0; i < 3; i++) st.lines = st.stack.redo(st.lines).lines;
  assert.deepStrictEqual(st.lines, painted, 'the whole drawing is back, byte for byte');
  assert.strictEqual(st.stack.isDirty(), true,
    'and the file reads unsaved — disk holds neither T nor the drawing (the first cut\'s ' +
    'setRedoTail left this reading clean)');
  assert.strictEqual(st.stack.redo(st.lines), null, 'nothing left to redo');
}

// fix 3 — a save marks the bytes it SENT.
//
// The behaviour lives in `UndoStack.saveToken()`/`markSaved(token)` and is
// driven in test/lineops.test.js against a real stack, including the
// neighbouring races (undo-then-re-edit, redo, 409, two saves outstanding).
// What can only be pinned here is that `save()` actually takes the receipt on
// the way OUT rather than on the way back — the whole defect was an ordering
// one, and a correct UndoStack used in the wrong order reproduces it exactly.
{
  const save = src.slice(src.indexOf('async function save() {'),
                         src.indexOf('async function commitThenSave'));
  assert.ok(save.length > 0, 'save() must exist');
  const tokenAt = save.indexOf('const token = stack.saveToken();');
  const fetchAt = save.indexOf("fetch('/api/save'");
  const markAt = save.indexOf('stack.markSaved(token);');
  assert.notStrictEqual(tokenAt, -1, 'save() must take a receipt for the bytes it sends');
  assert.notStrictEqual(fetchAt, -1, 'save() must still post');
  assert.notStrictEqual(markAt, -1, 'and mark the receipt, not the moment');
  assert.ok(tokenAt < fetchAt,
    'the receipt must be taken BEFORE the request leaves — taking it after the ' +
    'await is the defect: a Ctrl+Z inside the round trip then gets marked as saved');
  assert.ok(fetchAt < markAt, 'and marked after the reply lands');
  assert.ok(!/stack\.markSaved\(\)/.test(save),
    'save() must never mark "wherever the stack happens to be now"');

  // fix 4: and NO supersede guard. `save()` briefly dropped a reply when a newer
  // request existed, on the premise that the newer request's bytes are what disk
  // ends up holding. The premise is false — the server 409s on any stale
  // `baseMtimeMs` and `mtimeMs` has one writer, so the second request writes
  // nothing — and the guard therefore discarded the one reply that described the
  // file. Two measured failures, both under-warns, both on the ordinary Ctrl+S
  // path.
  //
  // fix 5 / R1: this used to ban the NAME. Measured, re-adding the identical
  // logic as `reqSeq` left every fast suite at EXIT 0 — a guard that stops one
  // spelling of an idea is not a guard. What is pinned instead is the SHAPE:
  // between the reply arriving and the receipt being marked, `save()` may take
  // exactly the two exits it has always had — the network-error catch and the
  // malformed-JSON one. Any third early return in that span is a decision not to
  // believe a reply that did land, whatever it is called, and this refuses it.
  // The behaviour is driven in test/editor-journey.test.js's N5-two-saves row,
  // which holds two real requests and asserts the first 200's effect survives.
  // Comments in this span talk about returns, so they come off first — and the
  // count is of the `return` TOKEN, not of standalone `return;` lines: a guard
  // written as `if (mine !== latest) return;` puts it on the same line as its
  // condition, which is exactly how the one that shipped was written.
  const replyToMark = save.slice(fetchAt, markAt)
    .split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
  const earlyExits = (replyToMark.match(/\breturn\b/g) || []).length;
  assert.strictEqual(earlyExits, 2,
    'between the /api/save request and stack.markSaved(token) there may be ' +
    'exactly two returns — the network-error catch and the malformed-JSON ' +
    'one. A third means a reply that DID land is being discarded on some ' +
    'condition, which is how the supersede guard shipped; renaming it does not ' +
    'change that. Got ' + earlyExits);
}

// fix 2 / MUST-FIX 1 — may a wave session's commits be popped? DRIVEN against a
// real UndoStack, from the baseline the old arithmetic could not see.
//
// The previous answer derived "no save landed" from
// `dirtyDepth === baseDirtyDepth + ops`. That implication only runs the way it
// was used when `baseDirtyDepth >= 0`; it is equally satisfied when
// `baseDirtyDepth === -(ops taken before the save)`, and an ordinary user
// reaches a negative baseline by pressing Ctrl+Z once after a save. The
// scenario below is the measured one, and the FIRST assertion in it is the
// control: the old arithmetic, recomputed here, answers "safe to pop" on
// exactly this stack. Without that control the row would be pinning a `false`
// that any predicate could produce.
{
  const anOp = () => ({ startLine: 1, endLine: 1, before: ['a'], after: ['b'] });

  // 1. an ordinary edit, saved. 2. an ordinary Ctrl+Z past the save point.
  const stack = new UndoStack();
  stack.push(anOp());
  stack.markSaved();
  stack.undo(['b']);
  assert.strictEqual(stack.dirtyDepth, -1,
    'fixture: the baseline really is negative — this is the state the old ' +
    'predicate had no way to distinguish');
  assert.strictEqual(stack.isDirty(), true, 'fixture: and it is genuinely dirty');

  // 3. the wave editor opens here.
  const seam = { baseDepth: stack.depth, baseDirtyDepth: stack.dirtyDepth, ops: 0 };
  // 4. paint. 5. Ctrl+S mid-session — the gesture the modal does not swallow.
  //    6. paint again.
  stack.push(anOp()); seam.ops++;
  stack.markSaved();
  stack.push(anOp()); seam.ops++;

  // 7. The session is asked whether its ops may be popped (the net-zero unwind;
  //    the Escape discard asked the same until wave redesign Task 11).
  //    THE CONTROL FIRST: the arithmetic this replaces says yes.
  assert.strictEqual(stack.dirtyDepth, seam.baseDirtyDepth + seam.ops,
    'control: the OLD predicate reads `1 === -1 + 2` on this stack and answers ' +
    '"no save landed" — a save very much landed. If this control ever stops ' +
    'holding, the fixture has stopped expressing the defect');
  assert.strictEqual(waveDiscardIsSafe(stack, seam), false,
    'a save landed inside the session, so its commits may NOT be popped — ' +
    'popping them destroys the state disk was written from and walks the ' +
    'document back to reading clean over bytes it never held');

  // The positive control: the same shape with no save inside is still poppable,
  // so the guard is not simply refusing everything.
  const clean = new UndoStack();
  clean.push(anOp());
  clean.markSaved();
  clean.undo(['b']);
  const cleanSeam = { baseDepth: clean.depth, ops: 0 };
  clean.push(anOp()); cleanSeam.ops++;
  clean.push(anOp()); cleanSeam.ops++;
  assert.strictEqual(waveDiscardIsSafe(clean, cleanSeam), true,
    'no save inside the session — from the SAME negative baseline — is still ' +
    'safe to pop');

  // …and the other question, which the save-epoch one cannot answer: something
  // that is not this session pushed. Popping `ops` entries would then reverse
  // somebody else's edit (RESIDUE 2's shape).
  const intruded = new UndoStack();
  const intrudedSeam = { baseDepth: intruded.depth, ops: 0 };
  intruded.push(anOp()); intrudedSeam.ops++;
  intruded.push(anOp());                       // not ours
  assert.strictEqual(intruded.savedDepth, 0,
    'control: the save marker is at 0, i.e. not above the baseline, so the ' +
    'save question says yes here');
  assert.strictEqual(waveDiscardIsSafe(intruded, intrudedSeam), false,
    'and the depth question is what catches it — the two are separate on ' +
    'purpose, because neither can see the other’s case');

  // The ordinary session, start to finish: nothing moved, so the pop runs.
  const plain = new UndoStack();
  const plainSeam = { baseDepth: plain.depth, ops: 0 };
  for (let i = 0; i < 3; i++) { plain.push(anOp()); plainSeam.ops++; }
  assert.strictEqual(waveDiscardIsSafe(plain, plainSeam), true,
    'the common case must still be poppable, or the net-zero unwind stops putting the dirty ' +
    'dot out over a byte-identical document');
}

// fix 1 / F2 — the block map after a body edit that changed the line count.
//
// The wave editor defers `blocks` to one render at the end of a session, and a
// render can FAIL. Before this, a failed close render left `blocks` addressing
// the pre-session document while `lines` carried the delta — MEASURED, the next
// ordinary paragraph edit then committed over the blank line after the closing
// fence, eating the separator and duplicating the paragraph, silently.
{
  const lines0 = ['# W', '', '```wavedrom', '{ signal: [', "  { name: 'a', wave: '01' }",
                  '] }', '```', '', 'Tail para two.'];
  const blocks0 = [{ id: 0, type: 'heading',   startLine: 1, endLine: 1 },
                   { id: 1, type: 'code',      startLine: 3, endLine: 7 },
                   { id: 2, type: 'paragraph', startLine: 9, endLine: 9 }];
  const st = { lines: lines0, blocks: blocks0, stack: new UndoStack() };
  // One lane added: the fence BODY (4..6) grows by one line.
  // The body the GUI would really have produced for「＋ one lane」on this
  // block: single-quoted, because v3.4.0 made an inserted member follow the
  // source file's own quote style. Nothing here asserts on the quote — this is
  // an INPUT to commitRangeEdit — but a fixture that depicts an output format
  // the product no longer emits is a trap for the next reader.
  const r = commitRangeEdit(st, 4, 6,
    ['{ signal: [', "  { name: '', wave: 'x' },", "  { name: 'a', wave: '01' }", '] }'].join('\n'));
  assert.notStrictEqual(r.op, null, 'fixture: the body edit must really commit');
  st.lines = r.lines;
  assert.strictEqual(st.lines.length, 10, 'fixture: the document grew by one line');
  assert.strictEqual(st.lines[9], 'Tail para two.',
    'fixture: the tail paragraph is now at line 10. Got ' + JSON.stringify(st.lines));

  // What commitRangeEdit's OWN anchor says — the value deviation 2 is right to
  // refuse, kept here so the difference is driven rather than described.
  const wrong = r.blocks.find((b) => b.id === 1);
  assert.deepStrictEqual({ s: wrong.startLine, e: wrong.endLine }, { s: 4, e: 8 },
    'commitRangeEdit anchors on the block BEFORE the fence, so it moves the ' +
    "fenced block's own startLine, which did not move. Got " + JSON.stringify(wrong));

  const settled = shiftBlocksAfterBodyEdit(blocks0, 1, st.lines.length - lines0.length);
  const code = settled.find((b) => b.id === 1);
  const tail = settled.find((b) => b.id === 2);
  const head = settled.find((b) => b.id === 0);
  assert.deepStrictEqual({ s: code.startLine, e: code.endLine }, { s: 3, e: 8 },
    'the edited block keeps its startLine and absorbs the delta in endLine. Got ' +
    JSON.stringify(code));
  assert.deepStrictEqual({ s: tail.startLine, e: tail.endLine }, { s: 10, e: 10 },
    'everything after it moves by the delta. Got ' + JSON.stringify(tail));
  assert.deepStrictEqual({ s: head.startLine, e: head.endLine }, { s: 1, e: 1 },
    'and everything before it does not move');
  // The property that actually matters: every block still addresses its own
  // text. This is what "no ordinary edit may land against an unconfirmed
  // blocks" reduces to, and it is what the stale map failed.
  assert.strictEqual(st.lines.slice(tail.startLine - 1, tail.endLine).join('\n'),
    'Tail para two.',
    'the settled map must address the paragraph itself — the stale map addressed ' +
    'the blank separator, which is how the separator got eaten');
  assert.strictEqual(st.lines[blocks0[2].startLine - 1], '',
    'control: the STALE map really does point at the blank separator, so this ' +
    'fixture can express the defect');
  assert.deepStrictEqual(shiftBlocksAfterBodyEdit(blocks0, 1, 0), blocks0,
    'a zero delta is the identity, object included');
}

// -- Task 5 review fix: suppressTableFocusout must be exception-safe -------
// The flag is checked at the TOP of the document-level `focusout` listener
// (before any block-type branch), so a bare `suppressTableFocusout = true;
// tableEl.innerHTML = state; suppressTableFocusout = false;` that throws
// mid-assignment would latch the flag true FOREVER — silently disabling
// blur-commits for EVERY block type (not just tables) until reload, not
// just breaking the table burst it was guarding. Every set-to-true site
// must wrap the guarded statement in try/finally so the flag is cleared
// even on a throw. Structural (regex) check, same idiom as
// shortcutOrderChecks below: locate every `= true;` site, then confirm
// each one is immediately followed by a try/finally block that clears it
// back to false in the finally — counts must match exactly (a mismatch
// means some site got the assignment but not the try/finally).
{
  const setTrueSites = src.match(/suppressTableFocusout = true;/g) || [];
  assert.strictEqual(setTrueSites.length, 5,
    'expected exactly 5 suppressTableFocusout = true sites: tableBurstUndo and tableBurstRedo ' +
    '(each guarding `tableEl.innerHTML = state`), performRowDrop\'s rebuildTableSections() ' +
    'call (Task 6 — a row drop is a pure move, so the thead/tbody rebuild detaches the cell that ' +
    'currently holds focus and Chromium fires a synchronous focusout mid-mutation, exactly the ' +
    'quirk the other two guard), performColDrop\'s per-row cell-reorder loop (Task 8 — a ' +
    'column drop appends every row\'s moved cell back via appendChild(), which detaches the ' +
    'currently-focused cell the same way), plus restoreDiscardedBurst\'s table branch (T21 item ' +
    '1 — putting an Escaped table burst back is the same whole-table innerHTML swap tableBurstUndo ' +
    'does, and it was DRIVEN: activeElement went TD.ed-wys-cell -> BODY with a blur and a focusout ' +
    'fired synchronously inside the assignment, with the burst deliberately still live) — if a new ' +
    'site is ever added, update this count deliberately and audit it for the same guard');
  const guardedSites = src.match(
    /suppressTableFocusout = true;\s*try\s*\{[\s\S]*?\}\s*finally\s*\{\s*suppressTableFocusout = false;\s*\}/g
  ) || [];
  assert.strictEqual(guardedSites.length, setTrueSites.length,
    'every `suppressTableFocusout = true` must be immediately wrapped in a try/finally that clears it back to ' +
    'false in the finally block — an unguarded assignment latches the flag true forever if the guarded ' +
    'statement throws, silently disabling blur-commits for every block type until reload');
}

// -- Ctrl+S / Ctrl+Z / Ctrl+Y / Ctrl+Enter: preventDefault() must fire
// BEFORE any async work (save()/undo()/redo()/commit() all kick off a
// fetch()), or the browser's native shortcut (e.g. the save-page dialog on
// Ctrl+S) fires alongside ours. Each regex below pins preventDefault()
// as the FIRST statement in its branch, immediately followed by the call —
// so a future edit that reorders them, or inserts awaited work first,
// breaks this assertion instead of silently regressing.
const shortcutOrderChecks = [
  // Final-review Finding 1: Ctrl+S no longer calls save() directly — it
  // resolves whatever burst/editor is open FIRST (switchAwayFrom()) so
  // `lines` reflects a mid-burst keystroke before save() reads it (a
  // block-comment explaining why sits between preventDefault() and the
  // call now, hence the `[\s\S]*?` — the invariant this check pins is
  // still "preventDefault() is the very FIRST statement in the branch,
  // nothing awaited ahead of it", not "save() is the very next token").
  // v3.17.13 R2 (K2): the call is commitThenSave() now (it keeps the caret
  // in the block across the resolution's render); its own order — capture,
  // resolve, restore, then save only when the resolution held — is pinned
  // right after this list.
  [/\(e\.key === 's' \|\| e\.key === 'S'\)\)\s*\{\s*e\.preventDefault\(\);[\s\S]*?commitThenSave\(\)\.catch\(showUnexpectedFailure\);/,
    'Ctrl+S must preventDefault() before resolving the open burst and saving'],
  [/\(e\.key === 'z' \|\| e\.key === 'Z'\)\)\s*\{\s*e\.preventDefault\(\);\s*undo\(\);/, 'Ctrl+Z must preventDefault() before undo()'],
  [/\(e\.key === 'y' \|\| e\.key === 'Y' \|\| \(e\.shiftKey && \(e\.key === 'z' \|\| e\.key === 'Z'\)\)\)\)\s*\{\s*e\.preventDefault\(\);\s*redo\(\);/,
    'Ctrl+Y / Ctrl+Shift+Z must preventDefault() before redo()'],
  // v3.17.0 T9a (M-f): the raw box's two leave keys go through
  // leaveByKey(), which runs the same commit() / cancelAndMaybeDiscard() and
  // then hands the caret on (pinned after this list).
  [/e\.key === 'Enter' && \(e\.ctrlKey \|\| e\.metaKey\)\)\s*\{\s*e\.preventDefault\(\);\s*leaveByKey\(commit\);/,
    'Ctrl+Enter (raw-editor commit) must preventDefault() before commit()'],
  // §10-gap fix (review): Esc inside the raw editor went through
  // cancelAndMaybeDiscard() (restore() + the pristine-insert auto-remove
  // check). v3.27.0 (4A): Esc applies the box — escLeave() answers commit()
  // for a changed box and cancelAndMaybeDiscard() for an untouched one (pinned
  // after this list); ✕ is the cancel.
  [/e\.key === 'Escape'\)\s*\{(?:\s*\/\/[^\n]*)*\s*e\.preventDefault\(\);\s*leaveByKey\(escLeave\(\)\);/,
    'Esc inside the raw editor must preventDefault() before leaving through escLeave()'],
  [/e\.key === 'Escape'\)\s*\{\s*e\.preventDefault\(\);\s*closeGutterMenu\(\);/,
    'Esc (global, ⠿ menu dismiss) must preventDefault() before closeGutterMenu()'],
];
for (const [re, msg] of shortcutOrderChecks) {
  assert.ok(re.test(src), msg);
}
// v3.27.0 (4A): Esc commits a changed raw box and cancels an untouched one
// (no write; a pristine insert goes away), and ✕ alone cancels.
assert.ok(/function escLeave\(\) \{ return self\.hasChanges\(\) \? commit : cancelAndMaybeDiscard; \}/.test(src),
  'escLeave() must answer commit for a changed box and cancelAndMaybeDiscard for an untouched one');
assert.ok(/cancelBtn\.addEventListener\('click', cancelAndMaybeDiscard\);/.test(src), '✕ must cancel the raw box');
// v3.17.13 R2 (K2): commitThenSave() resolves first and saves second (Finding
// 1), and puts the caret back between the two — before the save is sent, so a
// key typed during the round trip lands in the block. v3.18.9: all of it after
// the structural key still running (trackStructuralKey()).
assert.ok(/async function commitThenSave\(\) \{(?:\s*\/\/[^\n]*)*\s*while \(structuralKeyRun\) await structuralKeyRun;\s*markBurstForSave\(\);\s*const caret = captureCaretForSave\(\);\s*const ok = await switchAwayFrom\(\);\s*restoreCaretForSave\(caret\);\s*reopenBurstAtFocus\(\);[^\n]*\s*if \(ok\) return save\(\);\s*\}/.test(src),
  'commitThenSave() must capture the caret, resolve, restore the caret, then save only when the resolution held');
// v3.17.0 T9a (M-f): leaveByKey() runs the leave it is handed, only a leave
// that resolved (true) hands the caret on, and a throw is reported
// (fix round 1, M1). v3.17.14 R1: it also answers whether the leave landed
// (`return ok;`), for a Ctrl+S the raw box's re-entry held after a held Esc.
assert.ok(/function leaveByKey\(leave\) \{\s*const tail = lines\.length - endLine;\s*return leave\(\)\.then\(\(ok\) => \{ if \(ok\) handCaretOnBelow\(tail\); return ok; \}\)\.catch\(showUnexpectedFailure\);\s*\}/.test(src),
  'the raw box leave keys must run commit() / cancelAndMaybeDiscard(), hand the caret on only when it resolved, and report a throw');

// -- structural guard: these sources get inlined into a `<script>...</script>`
// tag by lib/editor/server.js (see LINEOPS_SRC / INLINE_MD_SRC / TABLE_MD_SRC
// and clientJs in the GET /edit/:id handler). A literal `</script` substring
// anywhere in ANY of these sources — even inside a string literal or comment
// — would prematurely close that tag in the served HTML and break the page.
// Final-review Finding 2: server.js now ALSO inlines inline-md.js and
// table-md.js (Phase-2 Tasks 2/5) — the guard below only covered
// client.js + lineops.js and missed those two.
const lineopsSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', 'lineops.js'), 'utf8');
const inlineMdSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', 'inline-md.js'), 'utf8');
const tableMdSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', 'table-md.js'), 'utf8');
// Phase 3 Task 4: list-md.js is now ALSO inlined by server.js (injected
// after table-md, before history — see test/editor-server.test.js) — same
// literal-</script> exposure as the other sources, so it gets the same
// guard (this was missing from Task 4's own commit — added here as part of
// the review fix pass, same class of gap as table-md/history already had).
const listMdSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', 'list-md.js'), 'utf8');
// Phase 3 Task 1/2: history.js is now ALSO inlined by server.js (injected
// after table-md, before client — see test/editor-server.test.js) — same
// literal-</script> exposure as the other three, so it gets the same guard.
const historySrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', 'history.js'), 'utf8');
assert.ok(!/<\/script/i.test(src), 'client.js must not contain a literal </script sequence');
assert.ok(!/<\/script/i.test(lineopsSrc), 'lineops.js must not contain a literal </script sequence');
assert.ok(!/<\/script/i.test(inlineMdSrc), 'inline-md.js must not contain a literal </script sequence');
assert.ok(!/<\/script/i.test(tableMdSrc), 'table-md.js must not contain a literal </script sequence');
assert.ok(!/<\/script/i.test(listMdSrc), 'list-md.js must not contain a literal </script sequence');
assert.ok(!/<\/script/i.test(historySrc), 'history.js must not contain a literal </script sequence');

// -- commitRangeEdit: explicit range, same op shape -------------------------
// Asserted values (startLine/endLine/before/after and the null no-op) are
// law from the task brief; helper spelling is ours (no mkState helper exists).
{
  const cLines = ['- a', '- b', '- c'];
  const cBlocks = [
    { id: 0, type: 'li', startLine: 1, endLine: 1 },
    { id: 1, type: 'li', startLine: 2, endLine: 2 },
    { id: 2, type: 'li', startLine: 3, endLine: 3 },
  ];
  const cStack = new UndoStack();
  const r = commitRangeEdit({ lines: cLines, blocks: cBlocks, stack: cStack }, 1, 3, '- a\n- B\n- c');
  assert.deepStrictEqual(r.op, {
    startLine: 1, endLine: 3,
    before: ['- a', '- b', '- c'],
    after: ['- a', '- B', '- c'],
  });
  // no-op: committing identical text to an already-updated state returns
  // op===null AND must not push onto the SAME stack that the real edit above
  // used. (A fresh UndoStack here would make the "does not push" claim
  // untestable — the depth would trivially be 0 either way.) UndoStack exposes
  // no `undoOps` array; the real op count lives in `_done` (raw) / `dirtyDepth`.
  const depthBefore = cStack._done.length;
  assert.strictEqual(depthBefore, 1, 'sanity: the real range edit pushed exactly one op');
  const noOp = commitRangeEdit({ lines: r.lines, blocks: r.blocks, stack: cStack }, 1, 3, r.lines.slice(0, 3).join('\n'));
  assert.strictEqual(noOp.op, null, 'committing unchanged text must return op===null');
  assert.strictEqual(cStack._done.length, depthBefore,
    'a no-op commit must NOT push onto the undo stack (depth unchanged)');
}

// -- T7 fix round 1 (LOW-2): insertBlockBelow() must refuse a zero-line block --
// The SOURCE-GREP version of this check lived here and has been REPLACED by a
// runtime scenario in test/editor-client-runtime.test.js ("T8: Enter on an
// emptied item after a same-line nest ..."). It was written on the premise
// that no gesture could reach the branch, so only the guard's spelling could
// be asserted. The premise was wrong: row 3's top-level Enter reaches it
// through convertEmptyTopLevelLiToParagraph() ->
// blockElAtLine(precedingBlock.startLine), which returns the FIRST block
// starting at that line — the zero-line outer item of a same-line nest. A
// grep test cannot tell a guard that works from one that is merely present;
// the runtime one measures the ghost paragraph the unguarded path inserts.
//
// commitBlockInsertion() now refuses an inverted anchor range itself as well
// (see the T8 item 1 block above), so this is guarded twice on purpose: the
// call site because it can show the user a banner, the helper because the next
// call site will not remember to.

// -- T8 item 1: the range helpers refuse an INVERTED range themselves -------
// ROOT CAUSE, five call sites deep. A block that owns no source line has
// endLine === startLine - 1 (blockOwnsNoLine()), and both range helpers were
// written assuming endLine >= startLine. Handed an inverted range they do not
// fail — they do something plausible and WRONG:
//   - commitRangeEdit(): `lines.slice(startLine-1, endLine)` is [], so the
//     "unchanged?" test compares '' against the new text, and
//     ops.replaceLines() splices at startLine-1 without removing anything —
//     an INSERT where the caller asked for a replace.
//   - commitRangeRemoval(): the blank-line absorption reads `lines[el]`,
//     which for an inverted range is the range's OWN first line, and
//     `lines[sl-2]`, which is a line belonging to whatever precedes — so it
//     deletes a separator nobody asked it to touch.
// Both were fixed five times at five call sites (T3 arming, T3 same-line
// child commit, T4 gutter delete, T4 raw edit, T7 insertBlockBelow). The
// helpers now refuse, and the call-site guards stay as the first line of
// defence. Refusal shape = the existing "nothing changed" shape (`op: null`,
// state handed straight back), because every call site already has a correct
// abort path for it; a throw would have to be caught in five async handlers
// that today have none.
{
  // The refusal is meant to be FINDABLE in a real session, so it logs. Capture
  // the log here rather than letting it scroll past: it keeps the suite's
  // output clean AND turns "it logged" into an assertion instead of a hope.
  const logged = [];
  const realError = console.error;
  console.error = (...a) => { logged.push(a.join(' ')); };
  const invLines = ['# Doc', '', '- a', '', '- - b', ''];
  const invBlocks = [
    { id: 0, type: 'heading', startLine: 1, endLine: 1 },
    { id: 1, type: 'li', startLine: 3, endLine: 3 },
    // the same-line nest: the OUTER item owns no line of its own
    { id: 2, type: 'li', startLine: 5, endLine: 4 },
    { id: 3, type: 'li', startLine: 5, endLine: 5 },
  ];
  // --- commitRangeEdit ---
  {
    const st = new UndoStack();
    const state = { lines: invLines.slice(), blocks: invBlocks.slice(), stack: st };
    const before = state.lines.slice();
    const r = commitRangeEdit(state, 5, 4, 'ZZZ');
    assert.strictEqual(r.op, null,
      'an inverted range must be refused with the same op===null shape a no-op commit uses');
    assert.strictEqual(r.refused, 'inverted-range',
      'the refusal must be identifiable, not indistinguishable from "text unchanged"');
    // T8 review LOW-2: `refused` has NO production consumer today, and that is
    // deliberate. Every call site's correct reaction to a refusal is the same
    // as its reaction to "nothing changed" — abort, or (via
    // rollbackFailedRender) decline to roll back — so branching on the tag
    // would add a path with no distinct behaviour behind it. The tag exists so
    // a TEST can tell the two apart, and so console.error has something to
    // name. If a caller ever does need to react differently, this is the hook;
    // until then, do not add a branch just to consume it.
    assert.deepStrictEqual(r.lines, before,
      'MEASURED pre-guard symptom: commitRangeEdit(5, 4, "ZZZ") INSERTED a line — ' +
      "'# Doc\\n\\n- a\\n\\n- - b\\n' + 'ZZZ' -> '# Doc\\n\\n- a\\n\\nZZZ\\n- - b\\n'");
    assert.strictEqual(r.lines, state.lines, 'the caller\'s own array is handed back untouched');
    assert.strictEqual(r.blocks, state.blocks, 'and so is the block array');
    assert.strictEqual(st._done.length, 0, 'a refused range must never push an undo op');
  }
  // --- commitRangeRemoval ---
  {
    const st = new UndoStack();
    const state = { lines: invLines.slice(), blocks: invBlocks.slice(), stack: st };
    const before = state.lines.slice();
    const r = commitRangeRemoval(state, 5, 4);
    assert.strictEqual(r.op, null, 'inverted range: refused, no op');
    assert.strictEqual(r.refused, 'inverted-range', 'and identifiably so');
    assert.deepStrictEqual(r.lines, before,
      'MEASURED pre-guard symptom: commitRangeRemoval(5, 4) absorbed the blank line at ' +
      "index sl-2 — '# Doc\\n\\n- a\\n\\n- - b\\n' -> '# Doc\\n\\n- a\\n- - b\\n', a separator " +
      'belonging to a DIFFERENT block, with nothing visible on screen to show for it');
    assert.strictEqual(st._done.length, 0, 'a refused range must never push an undo op');
  }
  // --- the wrappers inherit the refusal (they are the real call sites) ---
  {
    const st = new UndoStack();
    const state = { lines: invLines.slice(), blocks: invBlocks.slice(), stack: st };
    const before = state.lines.slice();
    const e = commitEdit(state, 2, 'ZZZ');           // block id 2 owns no line
    assert.strictEqual(e.refused, 'inverted-range', 'commitEdit() inherits the refusal');
    assert.deepStrictEqual(e.lines, before, 'and changes nothing');
    const d = commitListBlockRemoval(state, 2);
    assert.strictEqual(d.refused, 'inverted-range', 'commitListBlockRemoval() inherits it too');
    assert.deepStrictEqual(d.lines, before, 'and changes nothing');
    assert.strictEqual(st._done.length, 0, 'neither wrapper pushed an undo op');
  }
  // --- commitBlockInsertion(): SAME root cause, third helper. It inserts at
  //     `block.endLine + 1` and samples `state.lines[block.endLine]` to decide
  //     the trailing blank — for an inverted range both address a line inside
  //     whatever PRECEDES the block, so the new block lands ABOVE the one it
  //     was anchored to. insertBlockBelow() guards this at its call site
  //     (test below), and now the helper refuses it as well. Enumerated by the
  //     same cross-axis pass that produced the two above: it is the only other
  //     helper in this file that reads a block's line range as an interval.
  {
    const st = new UndoStack();
    const state = { lines: invLines.slice(), blocks: invBlocks.slice(), stack: st };
    const before = state.lines.slice();
    const r = commitBlockInsertion(state, 2, ['NEW']);
    assert.strictEqual(r.op, null, 'inverted anchor: refused, no op');
    assert.strictEqual(r.refused, 'inverted-range', 'and identifiably so');
    assert.deepStrictEqual(r.lines, before,
      'MEASURED pre-guard symptom: anchoring an insert to a block that owns no source ' +
      'line put the new block ABOVE it — the paragraph appeared before the list');
    assert.strictEqual(st._done.length, 0, 'a refused insertion must never push an undo op');
    // A well-formed anchor still inserts, so the guard is not a blanket veto.
    const ok = commitBlockInsertion(state, 1, ['NEW']);
    assert.strictEqual(ok.refused, undefined, 'a block that owns its line is a valid anchor');
    assert.deepStrictEqual(ok.lines, ['# Doc', '', '- a', '', 'NEW', '', '- - b', '']);
  }
  // --- a WELL-FORMED range is completely unaffected (the guard must not
  //     also refuse endLine === startLine, the single-line case that is 90%
  //     of every commit in this file) ---
  {
    const st = new UndoStack();
    const state = { lines: invLines.slice(), blocks: invBlocks.slice(), stack: st };
    const r = commitRangeEdit(state, 3, 3, '- A');
    assert.strictEqual(r.refused, undefined, 'a single-line range is not inverted');
    assert.deepStrictEqual(r.lines, ['# Doc', '', '- A', '', '- - b', '']);
    assert.strictEqual(st._done.length, 1);
  }
  console.error = realError;
  // Every refusal announced itself, and nothing else did.
  // 5 = commitRangeEdit + commitRangeRemoval direct, the two wrappers that
  // delegate to them, and commitBlockInsertion. The well-formed calls must
  // contribute nothing, which is what makes this a count and not a >0 check.
  assert.strictEqual(logged.length, 5,
    'each of the 5 refusals above must log exactly once; got ' + logged.length + ':\n' +
    logged.join('\n'));
  assert.ok(logged.every((l) => /refused an inverted line range/.test(l)),
    'the log must name the refusal, got:\n' + logged.join('\n'));
  assert.ok(logged.some((l) => /commitRangeEdit/.test(l)) &&
            logged.some((l) => /commitRangeRemoval/.test(l)) &&
            logged.some((l) => /commitBlockInsertion/.test(l)),
    'all three helpers must identify themselves by name in the log, got:\n' + logged.join('\n'));
}

// -- T8 item 4: mechanical duplicate-function-declaration check ------------
// WHY THIS EXISTS. `grep` classifies lib/editor/client.js as BINARY (it
// carries two literal control bytes, U+0001 and U+0000, as table-fingerprint
// separators — asserted below so the reason stays visible), so a plain
// `grep pattern lib/editor/client.js` prints "Binary file matches" or, with
// the wrong flags, nothing at all. That false negative has already shipped one
// defect on this plan: a reviewer grepped for a helper, saw no match, and
// wrote a SECOND function of the same name into the same closure. JavaScript
// function declarations do not collide loudly the way `const` does — the later
// declaration silently wins — and the result was 46 lines of dead code and a
// banner showing the wrong text. The rule "always grep -a" is a thing a human
// has to remember; this check is not.
//
// SCOPE PROXY: leading indentation. Every file below is ONE IIFE with a
// two-space house style, so "same indent" is "same nesting level" there.
//
// LIMITS — read these before extending the file list (T8 review MEDIUM-2).
//   * It is NOT a scope analysis. Indentation is a proxy, and it is only sound
//     where one indent level really is one scope. It holds for lib/editor/*.js
//     (single IIFE each). It does NOT hold for lib/md2doc.js, which embeds the
//     whole reader runtime inside a template literal: its indent-2 bucket
//     holds 77 declarations from unrelated scopes — isExternalRef() inside
//     renderMarkdown() and openLightbox() inside the template string sit in
//     the same bucket. That file is therefore scanned at INDENT 0 ONLY, which
//     is genuinely one scope (module top level). An earlier revision of this
//     comment claimed the proxy "cannot be fooled" the way a brace counter
//     can; that was wrong in the direction that matters, and the correction is
//     the scoping above.
//   * KNOWN FALSE POSITIVE: two same-named nested helpers in DIFFERENT parent
//     functions at the same indent are reported as a duplicate. There are none
//     in the scanned set today (this file is green), and the failure message
//     names line numbers, so the reader can see in one look whether the two
//     share a parent. If a legitimate pair ever appears, rename one or narrow
//     the scan — do not delete the check.
//   * It only looks at `function name(` / `async function name(` at the START
//     of a line, so a mention inside a comment or a string is not a
//     declaration. Deliberately not extended to `const name = ...`: a
//     duplicate `const` in one scope is a SyntaxError at load, already loud.
function duplicateFunctionDeclarations(source, onlyIndent) {
  const seen = new Map();
  const dups = [];
  source.split('\n').forEach((line, i) => {
    const m = /^(\s*)(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(line);
    if (!m) return;
    if (onlyIndent !== undefined && m[1].length !== onlyIndent) return;
    const key = m[1].length + ':' + m[2];
    if (seen.has(key)) {
      dups.push(m[2] + '() declared at line ' + seen.get(key) + ' and again at line ' +
        (i + 1) + ' (same nesting level) — the second silently replaces the first');
    } else {
      seen.set(key, i + 1);
    }
  });
  return dups;
}
{
  // (a) The detector must FIRE. Two same-name declarations in one closure —
  //     the exact shape of the shipped defect.
  const bad = [
    '(function () {',
    '  function refuse(msg) { return 1; }',
    '  function other() { return 2; }',
    '  function refuse(msg) { return 3; }',
    '})();',
  ].join('\n');
  const hits = duplicateFunctionDeclarations(bad);
  assert.strictEqual(hits.length, 1, 'the detector must find the duplicate, got: ' + hits.join('; '));
  assert.ok(/refuse\(\) declared at line 2 and again at line 4/.test(hits[0]), hits[0]);

  // (b) It must NOT fire on the three shapes that are legitimate and common
  //     in these files, or it would be turned off within a week.
  const good = [
    '(function () {',
    '  function outer() {',
    '    function helper() { return 1; }',
    '  }',
    '  function helper() { return 2; }',
    '  // function helper() {}  <- a comment, not a declaration',
    "  const s = 'function helper(';",
    '})();',
  ].join('\n');
  assert.deepStrictEqual(duplicateFunctionDeclarations(good), [],
    'the detector must not fire on nested / commented / quoted look-alikes');

  // (b2) The KNOWN false positive, asserted rather than described: two nested
  //      helpers of the same name in DIFFERENT parents share an indent and are
  //      reported. Pinning it means the next person to hit it recognises it
  //      from this test instead of rediscovering it from a confusing failure.
  const falsePositive = [
    '(function () {',
    '  function first() {',
    '    function pick() { return 1; }',
    '  }',
    '  function second() {',
    '    function pick() { return 2; }',
    '  }',
    '})();',
  ].join('\n');
  assert.strictEqual(duplicateFunctionDeclarations(falsePositive).length, 1,
    'KNOWN LIMIT: same-named nested helpers under different parents are reported. ' +
    'Indentation is a proxy for scope, not a scope analysis.');

  // (c) The real sources, one file at a time. client.js is already read above; the rest
  //     are the other files server.js inlines into the same page, plus the
  //     renderer, because the hazard is the language's, not this file's.
  const scanned = {
    'client.js': CLIENT_ONLY,
    'lineops.js': lineopsSrc,
    'inline-md.js': inlineMdSrc,
    'table-md.js': tableMdSrc,
    'keep-md.js': fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', 'keep-md.js'), 'utf8'),
    'list-md.js': listMdSrc,
    'history.js': historySrc,
    'blockmap.js': fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', 'blockmap.js'), 'utf8'),
    'indent-clamp.js': fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', 'indent-clamp.js'), 'utf8'),
    'convert-md.js': fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', 'convert-md.js'), 'utf8'),
    'server.js': fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', 'server.js'), 'utf8'),
  };
  PAGE_PARTS.forEach((p) => { scanned['page/' + p.name] = p.src; });
  Object.keys(scanned).forEach((name) => {
    const found = duplicateFunctionDeclarations(scanned[name]);
    assert.deepStrictEqual(found, [],
      name + ' declares the same function twice at the same nesting level:\n  ' +
      found.join('\n  '));
  });
  // lib/md2doc.js at TOP LEVEL ONLY — see the LIMITS note above for why its
  // indented buckets are not one scope and must not be scanned.
  {
    const rendererSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'md2doc.js'), 'utf8');
    const found = duplicateFunctionDeclarations(rendererSrc, 0);
    assert.deepStrictEqual(found, [],
      'md2doc.js declares the same top-level function twice:\n  ' + found.join('\n  '));
    // The scoping is load-bearing, so the fact it rests on is pinned: that file
    // really does mix scopes at indent 2, and an unscoped scan there would be
    // green by luck rather than by construction.
    const allTwo = rendererSrc.split('\n')
      .filter((l) => /^ {2}(?:async )?function [A-Za-z_$]/.test(l)).length;
    assert.ok(allTwo > 40,
      'md2doc.js is expected to hold many indent-2 declarations across UNRELATED ' +
      'scopes (renderMarkdown\'s body and the reader-runtime template literal); found ' +
      allTwo + '. If this collapsed, re-check whether the exclusion is still needed.');
  }

  // Verify that client.js contains the two delimiter escape sequences in
  // tableIdentityOf. They are written as '\\x01' and '\\x00' in the source
  // (not as literal control bytes), which keeps the file as text so grep can
  // search it without needing -a. The runtime value is identical.
  assert.ok(/tableIdentityOf[\s\S]*?'\\x01'[\s\S]*?'\\x00'/.test(src),
    'client.js is expected to contain the escape sequences \\x01 and \\x00 in ' +
    'tableIdentityOf to keep the file text');
}

// -- T8 review MEDIUM-1: a REFUSED commit must not roll back somebody else --
// The refusal added above returns `op: null` and pushes nothing. Two of the
// five call sites — insertBlockBelow() and deleteBlockViaGutter() — never
// inspected `result.op`; they assigned `lines = result.lines` (harmless, it is
// the same array back) and, on a render failure, ran `stack.undo(lines)`.
// UndoStack.undo() pops `_done` UNCONDITIONALLY (lib/editor/lineops.js), and
// before the refusal existed an op was always pushed, so that rollback was
// correct. After it, a refusal followed by a failed render pops and reverses
// the user's PREVIOUS, UNRELATED edit. Latent today only because the
// blockOwnsNoLine() guard returns before the commit at both sites; S2 gives li
// blocks a ＋ and it goes live.
//
// The fix is one shared helper rather than two `if (result.op === null) return;`
// lines, because the "optimistically assign, roll back if the render failed"
// idiom is copy-pasted at six sites and the next one added will not remember
// either. It lives in the pure core (above the node module.exports) precisely
// so it can be tested here: the branch is unreachable through a gesture today,
// which is exactly the situation that produced a source-grep test last round.
{
  const mkState = () => {
    const st = new UndoStack();
    // the user's previous, unrelated edit — already committed and on the stack
    const prevOp = { startLine: 1, endLine: 1, before: ['a'], after: ['A'] };
    const ln = ['A', 'b', 'c'];
    st.push(prevOp);
    return { lines: ln, stack: st };
  };
  // (a) THE HAZARD, stated as a fact about UndoStack rather than as prose:
  //     undo() pops whatever is on top, and does not care that the thing that
  //     just "failed" never pushed anything.
  {
    const s0 = mkState();
    const popped = s0.stack.undo(s0.lines);
    assert.deepStrictEqual(popped.lines, ['a', 'b', 'c'],
      "UndoStack.undo() pops unconditionally — this is the user's earlier edit being " +
      'reversed by a rollback that had nothing of its own to reverse');
    assert.strictEqual(s0.stack._done.length, 0);
  }
  // (b) The helper declines to roll back a commit that pushed nothing.
  {
    const s1 = mkState();
    const prevLines = s1.lines;
    const refused = { lines: s1.lines, blocks: [], op: null, refused: 'inverted-range' };
    const out = rollbackFailedRender(s1, refused, prevLines);
    assert.deepStrictEqual(out, ['A', 'b', 'c'],
      "a refused commit's failed render must leave the user's earlier edit standing");
    assert.strictEqual(s1.stack._done.length, 1,
      'and must leave the undo stack exactly as it found it');
  }
  // (c) …and still rolls back a commit that DID push, or it would be a
  //     regression in the other direction — the optimistic `lines` would keep
  //     an edit the server never rendered.
  {
    const s2 = mkState();
    const prevLines = s2.lines;
    const real = commitRangeEdit(
      { lines: s2.lines, blocks: [{ id: 0, startLine: 2, endLine: 2 }], stack: s2.stack },
      2, 2, 'B');
    assert.notStrictEqual(real.op, null, 'sanity: this commit really did push');
    s2.lines = real.lines;
    assert.strictEqual(s2.stack._done.length, 2);
    const out = rollbackFailedRender(s2, real, prevLines);
    assert.deepStrictEqual(out, ['A', 'b', 'c'], 'the failed render is reversed');
    assert.strictEqual(s2.stack._done.length, 1,
      "and only the failed op is popped — the user's earlier edit stays on the stack");
  }
  // (d) An exhausted stack falls back to the caller's snapshot, same contract
  //     the inlined idiom had (`rollback ? rollback.lines : prevLines`).
  {
    const s3 = { lines: ['x'], stack: new UndoStack() };
    assert.deepStrictEqual(
      rollbackFailedRender(s3, { op: { startLine: 1, endLine: 1 } }, ['snapshot']),
      ['snapshot'], 'nothing left to undo -> the caller\'s prevLines');
  }
  // (e) v3.15.0 T9 (D21): the failed op is not on top of the stack — a later
  //     commit landed over it, or it was undone already — so the rollback
  //     leaves both `lines` and the stack exactly as they are.
  {
    const s4 = mkState();
    const before = s4.lines;
    const failed = { op: { startLine: 2, endLine: 2, before: ['b'], after: ['B'] } };
    const out = rollbackFailedRender(s4, failed, ['snapshot']);
    assert.strictEqual(out, before, 'a different op on top: `lines` stays the array it was');
    assert.strictEqual(s4.stack._done.length, 1, 'the stack keeps the op on top');
    assert.deepStrictEqual(s4.stack.redoTail(), [], 'and nothing moved to the redo side');
  }
  // (f) …and with the failed op on top it undoes exactly that op: the one
  //     below it stays, and the failed one is what moves to the redo side.
  {
    const s5 = mkState();
    const real = commitRangeEdit(
      { lines: s5.lines, blocks: [{ id: 0, startLine: 3, endLine: 3 }], stack: s5.stack },
      3, 3, 'C');
    s5.lines = real.lines;
    assert.deepStrictEqual(s5.lines, ['A', 'b', 'C'], 'sanity: the commit pushed');
    const out = rollbackFailedRender(s5, real, ['snapshot']);
    assert.deepStrictEqual(out, ['A', 'b', 'c'], 'exactly the failed op is undone');
    assert.strictEqual(s5.stack._done.length, 1, 'the earlier op stays on the stack');
    assert.deepStrictEqual(s5.stack.redoTail(), [real.op], 'the failed op is the one undone');
  }
}
// R54 (v3.15.0 T10): transientCommitMd() trims before it escapes: a trailing
// NBSP (U+00A0, what a browser types for a trailing space) no longer hides a
// block marker from the escape.
{
  const esc = require('../lib/editor/inline-md.js').escapeBlockStarts;
  assert.strictEqual(transientCommitMd('#\u00a0', esc), '\\#', '# + NBSP -> the escaped literal');
  assert.strictEqual(transientCommitMd('1.\u00a0', esc), '1\\.', '1. + NBSP -> the escaped literal');
  assert.strictEqual(transientCommitMd('# ', esc), '\\#', '# + space -> the escaped literal');
  assert.strictEqual(transientCommitMd('Alpha.\u00a0 ', esc), 'Alpha.', 'trailing whitespace goes');
  assert.strictEqual(transientCommitMd('a\u00a0b', esc), 'a\u00a0b', 'an inner NBSP stays');
}

// -- T8 review MEDIUM-1 (mechanical): every rollback goes through the helper --
// The helper only helps if it is the only route. `stack.undo(lines)` is
// legitimate in exactly two places — undo() itself, and redo()'s reversal of a
// failed redo — and nowhere else. A third occurrence means somebody re-inlined
// the idiom and re-created the hazard above.
// `codeLines()` drops comment-only lines before any source-level count. A
// mechanical check that counts its OWN explanatory comment is a check whose
// failure message asserts a defect that is not there — which is precisely the
// misdirection this round's review flagged in indent-clamp.test.js. It is not
// a full lexer (a `//` inside a string literal on an otherwise-code line still
// counts, as it should — that IS code), just the one distinction that matters.
function codeLines(source) {
  return source.split('\n').filter((l) => {
    const t = l.trim();
    return t !== '' && t.indexOf('//') !== 0 && t.indexOf('*') !== 0 && t.indexOf('/*') !== 0;
  });
}
function countInCode(source, needle) {
  return codeLines(source).filter((l) => l.indexOf(needle) !== -1).length;
}
// WHAT THE TWO COUNTS BELOW PROVE, AND WHAT THEY DO NOT. Both are
// SOURCE-TEXT PRESENCE checks over client.js, never REACHABILITY checks:
// they prove the helper is still WRITTEN at N places, not that any of those
// places is still on a live path. MEASURED 2026-08-30 - delete the
// `await convertListItemAway(liveBlockEl, liRun, rec, target);` dispatch
// inside convertBlockViaMenu() and that function, together with the
// rollbackFailedRender() site it owns, is unreachable; this block still
// counts 12 and passes. The runtime scenarios in
// test/editor-client-runtime.test.js are what catch that, because they drive
// the real gesture. Read these two numbers as "nobody re-inlined the idiom
// or grew an unreviewed commit site", and nothing more.
{
  const undoCalls = countInCode(src, 'stack.undo(lines)');
  // MIGRATED by wave redesign Task 11 (2 -> 3), then by its fix round 1 /
  // Ruling R24 (3 -> 4), with the reasons. Neither new line rolls back a
  // COMMIT; both are the whole-session undo after closing the wave editor,
  // which is an UNDO (pop) rather than a commit since R24:
  //   * undoWaveSession() — the gesture itself: it pops the session's
  //     `count` entries, as undo() pops one. Its failure path re-applies them
  //     with stack.redo(), the mirror of undo()'s.
  //   * redoWaveSession() — its failure path, reversing the `count` redos it
  //     made, the mirror of redo()'s.
  // Rollbacks of a COMMIT still go through rollbackFailedRender() only.
  assert.strictEqual(undoCalls, 4,
    'stack.undo(lines) may appear on exactly four CODE lines in client.js — inside ' +
    'undo() (the gesture itself), inside redo()\'s failure path (reversing a ' +
    'redo), inside undoWaveSession() (the whole-session undo popping the session) and ' +
    'inside redoWaveSession()\'s failure path (reversing its redos). Every OTHER ' +
    'rollback must go through rollbackFailedRender(), which declines when the ' +
    'commit pushed nothing; found ' + undoCalls);
  const helperCalls = countInCode(src, 'rollbackFailedRender(');
  // S2 Task 2 added the seventh commit-then-render site (convertBlockViaMenu),
  // S2 Task 4 the eighth (convertListItemAway, which commits its own spliced
  // range instead of going through commitListStructure), S2 Task 5 the ninth
  // (convertBlockIntoList, which commits the block's own range widened over
  // the §4.3 rule 2 separator) and S2 Task 6 the tenth
  // (duplicateBlockViaMenu's NON-li path, which commits through
  // commitBlockInsertion() — the li path goes through commitListStructure()
  // and reuses ITS site, so 建立副本 adds exactly one). The expected total is
  // therefore DECLARED once + EXPORTED once + 10 uses = 12.
  //
  // S2 Task 7 (li ＋) adds NONE, and that was checked rather than assumed:
  // its 清單 path splices the new item into the run and commits through
  // commitListStructure() — the same site 建立副本's li path already reuses —
  // and every other kind goes down insertBlockBelow()'s existing
  // commitBlockInsertion() tail, which was already one of the ten. If a
  // future task grows an eleventh, migrate this number WITH the reason;
  // never relax the assertion.
  //
  // MIGRATED by S3 Task 7 (12 -> 13), with the reason: §3.5's batch Tab over a
  // span of NON-list blocks (changeHeadingDepthsInSpan()) is a genuinely NEW
  // commit-then-render site — it rewrites the heading lines inside the span's
  // own range with commitRangeEdit() and renders, which is neither
  // commitListStructure()'s site nor commitBlockInsertion()'s. S3 Tasks 1-6
  // added NONE, and that was checked rather than assumed: Task 6 generalized
  // every batch operation IN PLACE (Task 6 carry 12), and Task 7's LIST half
  // reuses commitListStructure()'s existing site the way every other list
  // structural edit does. The expected total is therefore DECLARED once +
  // EXPORTED once + 11 uses = 13.
  //
  // MIGRATED by S4 Task 3 (13 -> 14), with the reason: performBlockDrop() —
  // the ⠿ drag's drop — is a genuinely NEW commit-then-render site. It commits
  // ONE relocated line range through commitBlockMove()/commitRangeEdit() and
  // renders, which is neither commitListStructure()'s site nor
  // commitBlockInsertion()'s nor changeHeadingDepthsInSpan()'s. S4 Tasks 1, 2
  // and 2b added NONE and that was checked rather than assumed: Task 1 is
  // geometry, and Tasks 2/2b are chrome that deliberately write no bytes at
  // all. The expected total is therefore DECLARED once + EXPORTED once +
  // 12 uses = 14.
  //
  // ⚠ THE ACCOUNTING SENTENCE ABOVE WAS WRONG FOR SEVERAL VERSIONS, and is
  // corrected here rather than carried forward again. The probe is
  // countInCode(src, 'rollbackFailedRender(') — WITH the open paren — so the
  // `module.exports = { …, rollbackFailedRender, … }` line CANNOT match it:
  // that name appears there bare. The real breakdown has always been
  // 1 DECLARATION + N CALL SITES, never "declared + exported + N". Every
  // "+ EXPORTED once" in the migration notes above is off by one in the
  // narrative only; the numbers themselves were, and are, correct.
  //
  // MIGRATED by v3.1.0 Task E (14 -> 16). TWO genuinely new
  // commit-then-render sites, both of which own their range outright and so
  // cannot borrow another site's rollback:
  //   * leaveSourceMode() — 追加 4's whole-document source escape hatch.
  //     Replaces the ENTIRE document through one commitRangeEdit(1,
  //     lines.length, …). Its rollback matters more than most: the range is
  //     the whole file, so a failed render that left `lines` holding the new
  //     text while the server still had the old would desynchronise every
  //     later edit.
  //   * insertParagraphAtTop() — the toolbar's ⬆ on the document's FIRST
  //     block, which has no predecessor to insert below. It splices
  //     [skeleton, '', line] over that block's own first line with
  //     commitRangeEdit(), so it is neither commitBlockInsertion()'s site nor
  //     any of the others.
  // The rest of v3.1.0 adds NONE, and that was checked rather than assumed:
  // indentCaretLi() commits through commitListStructure()'s existing site,
  // the toolbar's convert/heading buttons call functions that already owned
  // theirs, and the image/paste paths go through insertBlockBelow()'s.
  // MIGRATED by v3.4.0 batch3 Task 7 (16 -> 17). ONE genuinely new
  // commit-then-render site:
  //   * restoreDiscardedWaveEdit() — the Ctrl+Z that puts an Escaped wave
  //     session back. It commits the stashed drawing over the block's body
  //     range with its own commitRangeEdit(), so it owns that range outright
  //     and cannot borrow another site's rollback.
  // The REST of Task 7 adds none, and that was checked rather than assumed:
  // writeWaveGestureBack() commits per gesture but deliberately does not
  // render at all (the overlay covers `.content`; see its own comment), and
  // finishWaveSession()'s commit-close render deliberately does NOT roll back
  // — a failed /api/render there would throw away a whole drawing session
  // rather than one keystroke, so the work stays in `lines` and the banner is
  // corrected instead. That exception is recorded at the call site.
  // The expected total is therefore 1 declaration + 16 call sites = 17.
  // MIGRATED by v3.10.0 (17 -> 16): leaveSourceMode() is gone with the
  // whole-document source mode, so 1 declaration + 15 call sites = 16.
  // MIGRATED by v3.11.0 (16 -> 21). FIVE genuinely new commit-then-render
  // sites, one per gesture that used to refuse a span crossing a list
  // boundary. Each rewrites a region it computes itself (from the first
  // touched list's first line to the last one's last line) with ONE
  // commitRangeEdit(), so each owns that range and its rollback outright:
  //   * deleteSpanAcrossLists()    — 刪除 / Delete over part of a list
  //   * duplicateSpanAcrossLists() — 建立副本 over a mixed / two-list span
  //   * convertSpanAcrossLists()   — 轉換成 over a mixed / two-list span, or
  //                                  one holding a table / hr / html block
  //   * tabSpanAcrossLists()       — Tab / Shift+Tab over the same shapes
  //   * moveSpanAcrossLists()      — the ⠿ drops the seam gates refused
  // 1 declaration + 20 call sites = 21.
  // MIGRATED by wave redesign Task 11 (21 -> 21), and checked rather than
  // assumed, because the total hides a swap: restoreDiscardedWaveEdit() is
  // gone with the Escape discard it reversed (-1), and undoWaveSession() — the
  // first Ctrl+Z after closing the wave editor, which commits the opening body
  // over the block's CURRENT range and renders — is a genuinely new
  // commit-then-render site that owns that range and its rollback outright
  // (+1). redoWaveSession() adds none: it commits nothing (it takes that
  // commit back off with stack.undo(), counted above). 1 declaration + 20
  // call sites = 21.
  // MIGRATED by Task 11 fix round 1 / Ruling R24 (21 -> 20): undoWaveSession()
  // no longer commits — it pops the session's own entries with stack.undo()
  // (counted above) and re-applies them with stack.redo() if its render
  // fails — so it is not a commit-then-render site any more (-1). Nothing else
  // changed. 1 declaration + 19 call sites = 20.
  // MIGRATED by v3.14.0 T1 (20 -> 20), checked rather than assumed, because
  // the total hides a swap: insertParagraphAtTop() is gone with the ZWSP
  // paragraph skeleton (-1), and commitLinesAtTransient() — the commit of a
  // transient paragraph, one commitInsertionAt() over a range it computes
  // itself — is a genuinely new commit-then-render site that owns its
  // rollback (+1). 1 declaration + 19 call sites = 20.
  // MIGRATED by v3.14.0 T2 (20 -> 23). Two genuinely new commit-then-render
  // sites, one of which rolls back two ops:
  //   * splitBlockAtCaret() — Enter mid-paragraph / mid-heading commits the
  //     pending typing over the unsplit block (D4) and then commitSplit(),
  //     and renders once. A failed render rolls back BOTH, newest first: two
  //     lines (+2).
  //   * retryPendingStructure() — re-commits a structure whose render failed
  //     (D7) over the range it records, so it owns that rollback (+1).
  // 1 declaration + 22 call sites = 23.
  // MIGRATED by v3.14.0 T3 (23 -> 25). ONE genuinely new
  // commit-then-render site that rolls back two ops: commitEdgeStructure(),
  // the shared tail of every Backspace / Delete join, the heading ->
  // paragraph conversion and the empty-block removal — the pending typing of
  // the block (D4) and the structure, rolled back newest first (+2).
  // 1 declaration + 24 call sites = 25.
  // MIGRATED by v3.14.0 T2+T3 fix round 1 (25 -> 23): splitBlockAtCaret()
  // no longer owns a rollback — the Enter split commits through
  // commitTypingThenStructure() (the old commitEdgeStructure(), renamed),
  // which was already counted (-2). 1 declaration + 22 call sites = 23.
  // MIGRATED by v3.15.0 T1 (23 -> 24). ONE genuinely new commit-then-render
  // site: replaceParagraphWithItem() — a "/" menu item chosen in a real
  // paragraph that holds nothing but the "/query" becomes that item through
  // one commitRangeEdit() over the paragraph's own lines, and owns its
  // rollback (+1). The menu's other insertion paths go through
  // commitLinesAtTransient(), already counted. 1 declaration + 23 call sites = 24.
  // MIGRATED by v3.15.0 B1 fix round 1 (24 -> 25), checked rather than
  // assumed: replaceParagraphWithItem()'s site moved into
  // replaceParagraphWithLines() (shared with the 圖片 replacement; 0), and
  // insertTaskSiblingAfter() — 待辦清單 written tight under a bullet item —
  // is a genuinely new commit-then-render site that owns its rollback (+1).
  // (B1 fix round 2 renamed it insertListLineAfter(), which also writes R47's
  // nested cross-type item; still one site.)
  // 1 declaration + 24 call sites = 25.
  // MIGRATED by v3.15.0 T3 (25 -> 27). ONE genuinely new commit-then-render
  // site that rolls back two ops: commitShortcutAt() — a Markdown shortcut
  // writes the literal and the conversion (commitShortcut(), D1) and renders
  // once; a failed render rolls back both, op 2 first (R35): two lines (+2).
  // 1 declaration + 26 call sites = 27.
  // MIGRATED by v3.15.0 B2 fix round 1 (27 -> 28). ONE genuinely new
  // commit-then-render site: insertJoinedAtTransient() — a "/" list item on a
  // transient next to a list of its own family joins it tight (R58) through
  // one commitTightInsert() and owns its rollback (+1). The shortcut's join
  // goes through commitShortcutAt() and the real-paragraph one through
  // replaceParagraphWithLines(), both already counted.
  // 1 declaration + 27 call sites = 28.
  // MIGRATED by v3.15.0 T10 (28 -> 29). No new commit-then-render site:
  // retryPendingStructure() now writes a failed commit's typing and its
  // structure as two ops again (M3), so its rollback undoes both, newest
  // first (R32): one more line at an existing site (+1).
  // 1 declaration + 28 call lines = 29.
  // MIGRATED by v3.15.0 B5 fix round 1 (29 -> 30, R77). No new commit site:
  // settleAfterFailedRender() rolls back, through the helper, the ops whose
  // superseded render failed once the newer render failed too (+1).
  // 1 declaration + 29 call lines = 30.
  // MIGRATED by the v3.15.0 final fix wave (30 -> 31, R95). ONE genuinely new
  // commit-then-render site: removeEmptiedParagraph() — a real paragraph left
  // with no text and no image is removed by one commitRangeRemoval() and owns
  // its rollback (+1). 1 declaration + 30 call lines = 31.
  // MIGRATED by v3.17.0 T2 (31 -> 32, R30). ONE genuinely new
  // commit-then-render site: commitCodeEditBody() — the in-place code edit
  // commits the whole fenced block through one commitRangeEdit() and renders,
  // and a failed render rolls that op back with the helper while the edit
  // stays open on its text (R27 (3)) (+1). Its language pick
  // (commitCodeEditWithLang()) goes through the same body, not a site of its
  // own. 1 declaration + 31 call lines = 32.
  // v3.17.0 T5 (R27): no new site, the count stays 32. That rollback line
  // moved out of commitCodeEditBody() into commitFencedRangeAndRender(), the
  // commit-and-render helper the in-place code edit and the diagram panel
  // (commitDiagramPanelBody()) now share. The panel adds no line of its own.
  // MIGRATED by v3.18.0 T4 (32 -> 33). ONE genuinely new commit-then-render
  // site: commitTransientAsListPara() — a depth transient (a continuation
  // paragraph) commits by one commitRangeEdit() over its item's list span and
  // owns its rollback (+1). 1 declaration + 32 call lines = 33.
  // MIGRATED by v3.27.0 (33 -> 34). ONE genuinely new commit-then-render
  // site: findReplace() — 取代 / 全部取代 write every replaced block through
  // one commitRangeEdit() over the lines from the first to the last and own
  // its rollback (+1). 1 declaration + 33 call lines = 34.
  // MIGRATED by v3.42.0 (34 -> 35). ONE genuinely new commit-then-render
  // site: commitMdText() — what is typed in the Markdown pane is written by one
  // commitSourceText() and owns its rollback (+1). 1 declaration + 34 = 35.
  // MIGRATED by v3.43.0 (35 -> 36). ONE genuinely new commit-then-render
  // site: landRowCommit() — every commit that writes blank rows goes through
  // it and it owns their rollback (+1). 1 declaration + 35 = 36.
  assert.strictEqual(helperCalls, 36,
    'the helper must be DECLARED once and used on all thirty-five ' +
    'commit-then-render call lines; found ' + helperCalls + ' code lines mentioning it');
}

// -- S4 Task 3: planBlockMove() / commitBlockMove() --------------------------
// The pure half of the ⠿ drag's drop. The RUNTIME scenarios in
// test/editor-client-runtime.test.js drive the gesture and pin the saved
// bytes; what lives here is the one property a gesture scenario CANNOT
// discriminate, plus the byte table those scenarios' expectations were
// measured from.
//
// WHY THE HOME-POSITION GUARD NEEDS ITS OWN TEST — measured, and it is the
// vacuity shape this plan's own constraints name ("an assertion that holds
// under a refusal"): narrowing the guard from `ins >= ds && ins <= de + 1` to
// `ins === ds` left EVERY runtime scenario green, the "released where it
// started" ones included. The narrowed guard lets the `de + 1` seam through,
// the branch arithmetic then produces an INVERTED range, and
// refuseInvertedRange() catches it and writes nothing — so the file is
// byte-identical for the wrong reason and no gesture-level assertion can see
// the difference. This one can: it reads the plan, not the file.
{
  const mv = (md, srcIdx, destIdx) => {
    const l = md.split('\n');
    const bm = require('../lib/editor/blockmap.js').buildBlockMap(md).blocks;
    const plan = planBlockMove(l, bm, bm[srcIdx], destIdx === null ? null : bm[destIdx]);
    if (!plan) return null;
    return l.slice(0, plan.startLine - 1).concat(plan.after, l.slice(plan.endLine)).join('\n');
  };
  const DOC = '# Doc\n\nalpha\n\nbravo\n\ncharlie\n\ndelta\n';

  // ── the two home positions ────────────────────────────────────────────
  assert.strictEqual(mv(DOC, 1, 1), null,
    'a block released on its OWN top edge (before-block = itself) is a no-op');
  assert.strictEqual(mv(DOC, 1, 2), null,
    'a block released on the seam immediately BELOW itself is the SAME position on '
    + 'screen and must also be a no-op. This is the assertion a gesture scenario cannot '
    + 'make: with this case let through, the range comes out INVERTED, '
    + 'refuseInvertedRange() swallows it, and the file is unchanged for the wrong reason');
  assert.strictEqual(mv(DOC, 4, null), null,
    'the LAST block released on the append target is already there');

  // ── the partner: the very next seam in each direction IS a move ───────
  // Without these, "it returned null" is satisfied by a function that always
  // returns null.
  assert.strictEqual(mv(DOC, 1, 3), '# Doc\n\nbravo\n\nalpha\n\ncharlie\n\ndelta\n',
    'ONE seam further down is a real move — the partner proving the no-ops above are '
    + 'about the POSITION and not about the function');
  assert.strictEqual(mv(DOC, 1, 0), 'alpha\n\n# Doc\n\nbravo\n\ncharlie\n\ndelta\n',
    'one seam further UP is a real move too');

  // ── the byte table (every entry verified against marked.lexer and
  //    blockmap.buildBlockMap before it was pinned) ────────────────────────
  assert.strictEqual(mv(DOC, 1, 4), '# Doc\n\nbravo\n\ncharlie\n\nalpha\n\ndelta\n',
    'down past two blocks');
  assert.strictEqual(mv(DOC, 3, 0), 'charlie\n\n# Doc\n\nalpha\n\nbravo\n\ndelta\n',
    'up to the very top: no leading blank is invented, there is no neighbour above');
  assert.strictEqual(mv(DOC, 1, null), '# Doc\n\nbravo\n\ncharlie\n\ndelta\n\nalpha\n',
    'appended: the separator lands ABOVE the block, and the file keeps its trailing '
    + 'newline rather than absorbing it as a blank');
  assert.strictEqual(
    mv('# Doc\n\nalpha\n\n```js\nconst a = 1;\n\nconst b = 2;\n```\n\nbravo\n', 2, 0),
    '```js\nconst a = 1;\n\nconst b = 2;\n```\n\n# Doc\n\nalpha\n\nbravo\n',
    'a fenced block moves whole — the blank INSIDE the fence is part of the block\'s '
    + 'line range and is never mistaken for a separator');
  assert.strictEqual(mv('# A\n# B\n# C\n', 0, 2), '# B\n\n# A\n\n# C\n',
    'the ONE documented case where the blank count moves: the landing seam had none to '
    + 'carry, so rule 3 emits the ones it needs');

  // ── every move above is a PERMUTATION of the file's lines ─────────────
  // The rule's headline property, asserted rather than asserted-in-prose.
  [[DOC, 1, 4], [DOC, 3, 0], [DOC, 1, null]].forEach(([md, a, b]) => {
    const out = mv(md, a, b);
    assert.deepStrictEqual(out.split('\n').slice().sort(), md.split('\n').slice().sort(),
      'a move in a normally-separated document is a PERMUTATION of its lines — same '
      + 'lines, same count, same separators. Got:\n' + JSON.stringify(out));
  });

  // ── ONE op on the stack, and undo restores the file ──────────────────
  // §3.4: one gesture, one undo. commitBlockMove() is the only thing between
  // the gesture and the stack, so this is where "exactly one op" is provable
  // by COUNTING rather than by pressing Ctrl+Z once and hoping.
  {
    const l = DOC.split('\n');
    const bm = require('../lib/editor/blockmap.js').buildBlockMap(DOC).blocks;
    const st = new UndoStack();
    const r = commitBlockMove({ lines: l, blocks: bm, stack: st }, bm[1], bm[4]);
    assert.ok(r.op, 'PRECONDITION: this fixture must actually move — a stack with zero '
      + 'ops also satisfies "not more than one"');
    assert.strictEqual(r.lines.join('\n'), '# Doc\n\nbravo\n\ncharlie\n\nalpha\n\ndelta\n',
      'PRECONDITION: ...and move to the right place');
    const back = st.undo(r.lines);
    assert.strictEqual(back.lines.join('\n'), DOC,
      'ONE undo op restores the file: the move is a single contiguous range edit, never '
      + 'a removal plus an insertion');
    assert.strictEqual(st.undo(back.lines), null,
      'and there is no SECOND op behind it — that is the whole reason the move is '
      + 'written as one commitRangeEdit over min(source, destination)..max(...)');
  }
}

// -- S4 Task 4/6: reorderSpanRange() / spanMoveRange() / spanIndentsAreAnchored()
// The pure half of a LIST ITEM's ⠿ drop. The runtime scenarios drive the
// gesture and pin the saved bytes; these two answer the questions a gesture
// scenario cannot discriminate.
//
// reorderSpanRange() is the arithmetic that turns "the `count` members at `from` go
// before the item at `insertAt`" into the span array serializeBlocks() emits
// in. It is not the obvious `splice(from,1); splice(insertAt,0,…)`: `insertAt`
// names a slot in the array BEFORE the removal, so a downward move has to be
// decremented — off by one there moves the item to the wrong side of its
// destination, which on a two-item run is invisible (there is only one other
// slot) and on a three-item run is a wrong document.
//
// spanIndentsAreAnchored() is §4.5's INDENT SEAM, and the reason Task 4 has
// one at all: `serializeBlocks()` rebuilds its width stack per span, so a span
// whose first block claims `data-indent="1"` emits it at column 0 — the DOM
// and the file then disagree about the nesting, which is the "looks right on
// screen, cannot be saved" class indent-clamp.js exists for. Task 7 replaces
// the refusal this predicate drives with `applyIndentClamp()`; until then the
// predicate is what stops the move from writing a document the user did not
// ask for. Its bound is deliberately the SAME one indent-clamp.js's own
// `boundAt()` computes (previous li's indent + 1, and 0 when there is no
// previous li or the previous block is not a li), so the two cannot drift.
{
  const li = (n) => ({ type: 'li', indent: n });
  const other = () => ({ type: 'paragraph', indent: 0 });

  // ── reorderSpanRange ────────────────────────────────────
  // MIGRATED by S4 Task 6 from `reorderSpanIndices(length, from, insertAt)`,
  // which could only express a ONE-member move. §4.5's 「grip 在選取集合內
  // → 整批搬」 needs N, and two implementations of the same off-by-one would be
  // the 「不得另寫一條」 shape this plan has already refused twice. Every
  // assertion below is the ORIGINAL one with `count` pinned to 1, so the
  // single-item arithmetic is still covered by exactly the cases that covered
  // it before; the count > 1 rows underneath are new.
  assert.strictEqual(reorderSpanRange(3, 0, 1, 0), null,
    'MIGRATED (was reorderSpanIndices(3, 0, 0)): inserting before yourself is the home '
    + 'position, not a move');
  assert.strictEqual(reorderSpanRange(3, 0, 1, 1), null,
    'MIGRATED (was reorderSpanIndices(3, 0, 1)): inserting before the block immediately '
    + 'BELOW you is the same place on screen — the byte no-op the drag\'s '
    + 'release-where-you-started case depends on');
  // The partner: without it, "it returned null" is satisfied by a function
  // that always returns null.
  assert.deepStrictEqual(reorderSpanRange(3, 0, 1, 2), [1, 0, 2],
    'MIGRATED: one slot further down IS a move, and the moved item lands AFTER the block '
    + 'whose slot was named — the decrement that a downward move needs');
  assert.deepStrictEqual(reorderSpanRange(3, 0, 1, 3), [1, 2, 0],
    'MIGRATED: insertAt === length is "at the very end of the run"');
  assert.deepStrictEqual(reorderSpanRange(3, 2, 1, 0), [2, 0, 1],
    'MIGRATED: an UPWARD move is not decremented — the same insertAt means a different '
    + 'slot depending on the direction, which is the whole reason this is a named function');
  assert.deepStrictEqual(reorderSpanRange(4, 3, 1, 1), [0, 3, 1, 2],
    'MIGRATED: up past two blocks');
  assert.deepStrictEqual(reorderSpanRange(4, 1, 1, 4), [0, 2, 3, 1],
    'MIGRATED: down to the end past two blocks');
  assert.strictEqual(reorderSpanRange(3, 3, 1, 0), null,
    'MIGRATED: a `from` outside the span is refused');
  assert.strictEqual(reorderSpanRange(3, 0, 1, 4), null,
    'MIGRATED: an `insertAt` past the end is refused');

  // ── count > 1: the whole point of Task 6 ────────────────────
  // THE MUTATION THIS BLOCK EXISTS TO KILL is "the operand set one short":
  // `count - 1` here leaves the set's LAST member standing where it was while
  // the rest travel, which on a gesture-level assertion looks like an ordinary
  // wrong-order document and on a two-member set is invisible (moving one of
  // two members past the other produces the same array as moving both, in the
  // one direction). The rows below are all >= 2 members in a >= 4 slot span
  // for exactly that reason.
  assert.deepStrictEqual(reorderSpanRange(4, 0, 2, 4), [2, 3, 0, 1],
    'a two-member set moved to the end keeps the members\' OWN order — the set travels '
    + 'as a block, it is not reversed and it is not interleaved');
  assert.deepStrictEqual(reorderSpanRange(4, 2, 2, 0), [2, 3, 0, 1],
    'and the same set moved UP to the head, from the other side');
  assert.deepStrictEqual(reorderSpanRange(5, 1, 3, 5), [0, 4, 1, 2, 3],
    'THREE members down past the tail: `insertAt` names a slot in the array BEFORE the '
    + 'removal, so a downward move is decremented by the WHOLE count and not by one — '
    + 'decrementing by 1 here answers [0,4,1,2,3] for insertAt 5 and 4 alike, i.e. two '
    + 'different gestures collapse onto one document');
  assert.deepStrictEqual(reorderSpanRange(5, 1, 3, 0), [1, 2, 3, 0, 4],
    'three members up to the head');
  // The home positions, for a SET. `insertAt` anywhere from `from` to
  // `from + count` inclusive is the set's own footprint: the same place on
  // screen, and the byte no-op a release-where-you-started gesture depends on.
  [0, 1, 2].forEach((a) => {
    assert.strictEqual(reorderSpanRange(4, 0, 2, a), null,
      'insertAt=' + a + ' is inside (or on either edge of) a 2-member set starting at 0 '
      + '— every one of those is the set\'s own position and must be a byte no-op, not '
      + 'a reorder that shuffles members WITHIN the set');
  });
  assert.deepStrictEqual(reorderSpanRange(4, 0, 2, 3), [2, 0, 1, 3],
    'and the partner one slot further on IS a move — without it the three nulls above '
    + 'are satisfied by a function that refuses every set');
  assert.strictEqual(reorderSpanRange(4, 3, 2, 0), null,
    'a set that runs off the end of the span is refused');
  assert.strictEqual(reorderSpanRange(4, 0, 0, 2), null,
    'an EMPTY set names no move');
  // Every answer is a PERMUTATION of the span — nothing may be dropped or
  // duplicated. Asserted, because a splice off by one silently can do both.
  [[3, 0, 1, 2], [3, 0, 1, 3], [3, 2, 1, 0], [4, 3, 1, 1], [4, 1, 1, 4],
    [4, 0, 2, 4], [4, 2, 2, 0], [5, 1, 3, 5], [5, 1, 3, 0], [4, 0, 2, 3]].forEach(([n, f, c, a]) => {
    const got = reorderSpanRange(n, f, c, a);
    assert.deepStrictEqual(got.slice().sort((x, y) => x - y),
      Array.from({ length: n }, (_, i) => i),
      'a reorder is a PERMUTATION of the span: same members, same count. Got '
      + JSON.stringify(got));
    // ...and the moved members stay CONSECUTIVE and in their own order. A
    // `count`-off-by-one shows up here as a member left behind in place.
    const moved = Array.from({ length: c }, (_, i) => f + i);
    const at = got.indexOf(moved[0]);
    assert.deepStrictEqual(got.slice(at, at + c), moved,
      'the operand set travels WHOLE and in order — got ' + JSON.stringify(got)
      + ' for (length ' + n + ', from ' + f + ', count ' + c + ', insertAt ' + a + ')');
  });

  // ── spanMoveRange ───────────────────────────────────
  // The non-li half of "the operand set one short", and the reason it is a
  // named function rather than an object literal at the call site: the set is
  // the ONLY thing that reaches planBlockMove(), so an endLine taken from any
  // member but the LAST silently relocates a prefix of the set and leaves the
  // rest behind — which writes the set's own text into the file twice over
  // once the blank runs are re-emitted. `recs[0].endLine` is the mutation that
  // looks most like a typo and it is caught here in milliseconds.
  {
    const r = (a, b) => ({ startLine: a, endLine: b });
    assert.deepStrictEqual(spanMoveRange([r(3, 3)]), { startLine: 3, endLine: 3 },
      'one block: the block\'s own range');
    assert.deepStrictEqual(spanMoveRange([r(3, 3), r(5, 5), r(7, 7)]),
      { startLine: 3, endLine: 7 },
      'THREE blocks: first member\'s startLine to the LAST member\'s endLine. The '
      + 'separators between them are inside that range and travel verbatim, which is '
      + 'what makes a batch move the same single commitRangeEdit a one-block move is');
    assert.deepStrictEqual(spanMoveRange([r(3, 3), r(5, 9)]), { startLine: 3, endLine: 9 },
      'the last member\'s endLine, not its startLine — a fence or a table owns several '
      + 'lines and a set that ends in one must carry all of them');
    assert.strictEqual(spanMoveRange([]), null, 'an empty operand set names no range');
    assert.strictEqual(spanMoveRange(null), null, 'and neither does a missing one');
  }

  // ── spanIndentsAreAnchored ────────────────────────────────────────────
  assert.strictEqual(spanIndentsAreAnchored([li(0), li(0), li(0)]), true,
    'a flat run is anchored');
  assert.strictEqual(spanIndentsAreAnchored([li(0), li(1), li(0)]), true,
    'a child directly under its parent is anchored');
  assert.strictEqual(spanIndentsAreAnchored([li(1), li(0)]), false,
    'a span that OPENS at indent 1 has nothing to hang that column off — this is the '
    + 'case a move creates by lifting a parent out from above its own child, and it is '
    + 'exactly what serializeBlocks() would silently emit at column 0');
  assert.strictEqual(spanIndentsAreAnchored([li(0), li(2)]), false,
    'a jump of two columns has no anchor for the second one either');
  assert.strictEqual(spanIndentsAreAnchored([li(0), li(1), li(2), li(1), li(0)]), true,
    'coming back UP is always anchored — only going deeper needs a parent');
  assert.strictEqual(spanIndentsAreAnchored([li(0), other(), li(1)]), false,
    'a NON-li block breaks the chain: indent-clamp.js\'s anchorBefore() stops at the '
    + 'first non-li and answers null, so the block after it may sit at 0 and no deeper');
  assert.strictEqual(spanIndentsAreAnchored([li(0), other(), li(0)]), true,
    'and the partner — the same shape at a legal indent is anchored, so the assertion '
    + 'above is about the INDENT and not about the paragraph');
  assert.strictEqual(spanIndentsAreAnchored([]), true, 'an empty span is vacuously anchored');
  // v3.18.0 T3: a continuation paragraph ({type:'cont'}) anchors like the item
  // at k − 1 that owns it, the same answer indent-clamp.js's boundAt() gives.
  const cont = (indent) => ({ type: 'cont', indent });
  assert.strictEqual(spanIndentsAreAnchored([li(0), li(0), cont(1), li(1), li(1)]), true,
    'v3180: B12 after a drag of four above one — P at 1 under one, two at 1 beside P');
  assert.strictEqual(spanIndentsAreAnchored([li(0), cont(1), li(2)]), false,
    'v3180: an item one level under a continuation has no parent (a continuation parents nothing)');
  assert.strictEqual(spanIndentsAreAnchored([cont(1), li(1)]), false,
    'v3180: a span opening with a continuation at 1 has no item for it');
  assert.strictEqual(spanIndentsAreAnchored([cont(0), li(0), li(1)]), true,
    'v3180: an orphan continuation at 0 (a top-level paragraph) and a list after it');
}

// -- S4 Task 7: THE SWEEP the clamp decision rests on -------------------------
// Not a feature test — a MEASUREMENT PIN, and it is labelled as one because it
// was green before Task 7 wrote a line of production code. It re-runs, on every
// `npm test`, the exhaustive sweep that decided between "extend the clamp" and
// "keep Task 4's refusal and narrow it", so that a future change to
// clampIndents() or reorderSpanRange() cannot quietly invalidate the decision
// without a test saying so.
//
// The model is performListItemDrop()'s own gates, re-expressed on indent
// arrays: `run` is a legal indent array (each entry at most one deeper than the
// one above); the operand set is `count` CONSECUTIVE slots starting at `from`;
// the legal destinations are the slots of the FIRST member's §3.8 sibling group
// plus the slot past the last sibling's whole subtree (§4.5's 2026-09-01
// ruling); `reorderSpanRange()` answers the span order and `null` for a home
// position. The clamp under test is the one performListItemDrop() performs:
// clampIndents(run in DOCUMENT order, the set's indices, the set's SMALLEST old
// indent, { removed: true }) — the removal half of the move, at the OLD index.
//
// Three numbers come out, and all three are load-bearing:
//   * 0 drops leave the MOVED set's own first member illegal at its
//     destination, which is why §4.5's 「落點使其非法時夾到合法值」 has no
//     reachable case while the destination gate stands;
//   * every remaining unanchored span is a `count > 1` set whose break is the
//     block immediately AFTER the landed set — the DESTINATION side, which no
//     removal-clamp reaches. That family is what BLOCK_MOVE_ORPHAN_MESSAGE
//     still refuses;
//   * and the refusal it replaced fired on 1425 of the 4067, i.e. the gate was
//     over-wide by 1411 drops. If that number ever collapses toward zero the
//     clamp has stopped being called and the sweep has gone vacuous.
{
  const { clampIndents } = require('../lib/editor/indent-clamp.js');
  const li = (n) => ({ type: 'li', indent: n });
  const legalShapes = (n) => {
    const out = [];
    (function rec(a) {
      if (a.length === n) { out.push(a.slice()); return; }
      for (let d = 0; d <= Math.min(3, a[a.length - 1] + 1); d++) rec(a.concat(d));
    })([0]);
    return out;
  };
  // The §3.8 sibling group of slot `i`: the same-depth members reachable
  // without stepping outside the subtree that contains it.
  const sibsOf = (ds, i) => {
    const d = ds[i]; const out = [];
    for (let j = i; j >= 0; j--) { if (ds[j] < d) break; if (ds[j] === d) out.unshift(j); }
    for (let j = i + 1; j < ds.length; j++) { if (ds[j] < d) break; if (ds[j] === d) out.push(j); }
    return out;
  };
  const subtreeEnd = (ds, j) => {
    let k = j; while (k + 1 < ds.length && ds[k + 1] > ds[j]) k++; return k;
  };
  const firstBreak = (arr) => {
    let prev = null;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] > (prev === null ? 0 : prev + 1)) return i;
      prev = arr[i];
    }
    return -1;
  };
  let total = 0, refusedByThePredicate = 0, movedIllegal = 0;
  const residual = [];
  for (let n = 2; n <= 6; n++) {
    legalShapes(n).forEach((ds) => {
      for (let from = 0; from < n; from++) {
        for (let count = 1; from + count <= n; count++) {
          const sibs = sibsOf(ds, from);
          const dests = sibs.concat([subtreeEnd(ds, sibs[sibs.length - 1]) + 1]);
          dests.forEach((insertAt) => {
            const order = reorderSpanRange(n, from, count, insertAt);
            if (!order) return; // a home position: no reorder, no bytes
            total++;
            if (!spanIndentsAreAnchored(order.map((k) => li(ds[k])))) refusedByThePredicate++;
            const idxs = [];
            for (let k = from; k < from + count; k++) idxs.push(k);
            const opOld = Math.min.apply(null, idxs.map((k) => ds[k]));
            const after = ds.slice();
            clampIndents(ds.map((d, k) => ({ id: k, type: 'li', indent: d })),
              idxs, opOld, { removed: true }).forEach((r) => { after[r.blockId] = r.indent; });
            const span = order.map((k) => after[k]);
            const setPos = order.indexOf(from);
            const bound = setPos === 0 ? 0 : span[setPos - 1] + 1;
            if (after[from] > bound) movedIllegal++;
            const br = firstBreak(span);
            if (br >= 0) residual.push({ ds: ds.join(''), from, count, insertAt, br,
              afterSet: br === setPos + count });
          });
        }
      }
    });
  }
  assert.strictEqual(total, 4067,
    'ANTI-VACUITY: the sweep must be enumerating the whole space it claims to. 4067 '
    + 'legal drops over every legal indent array of length 2..6 and depth 0..3, every '
    + 'operand-set size, every legal destination. Got ' + total);
  assert.ok(refusedByThePredicate > 1000,
    'ANTI-VACUITY: Task 4\'s predicate must still be firing on a large fraction of the '
    + 'space — that is what makes "the clamp answers almost all of it" a claim worth '
    + 'pinning. Got ' + refusedByThePredicate);
  assert.strictEqual(movedIllegal, 0,
    'THE MOVED BLOCK IS NEVER ILLEGAL AT ITS DESTINATION. §4.5 says it is clamped when '
    + 'the destination makes it so, and the 2026-09-01 destination ruling means that '
    + 'cannot happen: the only legal slots are among its own same-depth siblings, whose '
    + 'predecessor can always parent it. If this ever fires, the destination gate has '
    + 'been widened and performListItemDrop() now owes a clamp for the moved block '
    + 'itself. Got ' + movedIllegal + ' counterexamples');
  assert.ok(residual.every((r) => r.count > 1),
    'every span the removal-clamp cannot anchor comes from a MULTI-BLOCK set — a single '
    + 'item\'s move is fully answered by { removed: true } at its old index. Got '
    + JSON.stringify(residual.filter((r) => r.count === 1).slice(0, 3)));
  assert.ok(residual.every((r) => r.afterSet),
    'and in every one of them the break is the block immediately AFTER the landed set, '
    + 'i.e. the INSERTION half — which no removal-clamp reaches and for which §3.4 has '
    + 'no rule. That is exactly the family BLOCK_MOVE_ORPHAN_MESSAGE still refuses. Got '
    + JSON.stringify(residual.filter((r) => !r.afterSet).slice(0, 3)));
  assert.strictEqual(residual.length, 14,
    'and it is 14 of the 4067 — the number the narrowing was decided on. A DIFFERENT '
    + 'number is not a failing test on its own, but it means clampIndents() or '
    + 'reorderSpanRange() changed answer and Task 7\'s ruling has to be re-measured '
    + 'before it is re-pinned. Got ' + residual.length);
}

// -- S4 review round: WHY writeIndentClamp()'s WRITE needs a BATCH fixture ---
// The review measured that `writeIndentClamp(clamp);` could be deleted from
// performListItemDrop() with all 39 S4 scenarios still green — the four T7 ones
// named after the clamp included — and concluded the write might be inert.
//
// It is not. This re-runs the sweep above with the REAL serializeBlocks() on
// both sides, once with the clamp's answer written back into `data-indent` and
// once without, and counts the drops whose emitted BYTES differ. Two numbers
// come out and both are load-bearing:
//
//   * `count === 1` never differs, on either list type. serializeBlocks()
//     rebuilds its width stack as it walks (`widths.length = indent + 1` after
//     every block), so an over-deep `data-indent` is emitted at its anchor's
//     own column anyway — which is the column the clamp would have written.
//     THAT is why every single-item T7 fixture stayed green, and why any test
//     for the write has to be a BATCH one.
//   * `count > 1` differs on 53 `ul` drops and 123 `ol` ones. If either falls
//     to zero the write really has become inert and RV2 has gone vacuous —
//     re-measure before deleting anything.
{
  const { serializeBlocks } = require('../lib/editor/list-md.js');
  const { clampIndents } = require('../lib/editor/indent-clamp.js');
  const stub = (name, attrs, kids) => ({
    nodeType: 1, nodeName: name.toUpperCase(), childNodes: kids || [],
    getAttribute: (k) => (attrs[k] !== undefined ? attrs[k] : null),
    classList: { contains: (c) => (attrs.class || '').split(/\s+/).indexOf(c) !== -1 },
    get textContent() { return this.childNodes.map((c) => c.textContent).join(''); },
  });
  const liStub = (id, listType, indent, listStart) => stub('div', {
    class: 'ed-block', 'data-block-id': String(id), 'data-block-type': 'li',
    'data-list-type': listType, 'data-task': '0', 'data-indent': String(indent),
    'data-list-start': listStart ? '1' : null,
  }, [
    stub('span', { class: 'ed-li-marker' }, [{ nodeType: 3, textContent: '\u2022' }]),
    stub('div', { class: 'ed-li-text' }, [{ nodeType: 3, textContent: 'x' + id }]),
  ]);
  const legalShapes = (n) => {
    const out = [];
    (function rec(a) {
      if (a.length === n) { out.push(a.slice()); return; }
      for (let d = 0; d <= Math.min(3, a[a.length - 1] + 1); d++) rec(a.concat(d));
    })([0]);
    return out;
  };
  const sibsOf = (ds, i) => {
    const d = ds[i]; const out = [];
    for (let j = i; j >= 0; j--) { if (ds[j] < d) break; if (ds[j] === d) out.unshift(j); }
    for (let j = i + 1; j < ds.length; j++) { if (ds[j] < d) break; if (ds[j] === d) out.push(j); }
    return out;
  };
  const subtreeEnd = (ds, j) => { let k = j; while (k + 1 < ds.length && ds[k + 1] > ds[j]) k++; return k; };
  const counts = {};
  ['ul', 'ol'].forEach((listType) => {
    let single = 0, batch = 0, admitted = 0;
    for (let n = 2; n <= 6; n++) {
      legalShapes(n).forEach((ds) => {
        for (let from = 0; from < n; from++) {
          for (let count = 1; from + count <= n; count++) {
            const sibs = sibsOf(ds, from);
            const dests = sibs.concat([subtreeEnd(ds, sibs[sibs.length - 1]) + 1]);
            dests.forEach((insertAt) => {
              const order = reorderSpanRange(n, from, count, insertAt);
              if (!order) return;
              const idxs = [];
              for (let k = from; k < from + count; k++) idxs.push(k);
              const opOld = Math.min.apply(null, idxs.map((k) => ds[k]));
              const after = ds.slice();
              clampIndents(ds.map((d, k) => ({ id: k, type: 'li', indent: d })),
                idxs, opOld, { removed: true }).forEach((r) => { after[r.blockId] = r.indent; });
              // performListItemDrop() asks its predicate on the CLAMPED span,
              // so a drop it refuses never reaches the write at all.
              if (!spanIndentsAreAnchored(order.map((k) => ({ type: 'li', indent: after[k] })))) return;
              admitted++;
              // `data-list-start` follows the run's first SIBLING across the
              // reorder — the transfer performListItemDrop() performs.
              const head = order.filter((k) => sibs.indexOf(k) !== -1)[0];
              const emit = (ind) => serializeBlocks(
                order.map((k) => liStub(k, listType, ind[k], k === head)), {}).md;
              if (emit(after) === emit(ds)) return;
              if (count === 1) single++; else batch++;
            });
          }
        }
      });
    }
    counts[listType] = { admitted, single, batch };
  });
  assert.strictEqual(counts.ul.admitted, 4053,
    'ANTI-VACUITY: the same space the sweep above enumerates, minus the 14 the orphan '
    + 'predicate refuses. Got ' + counts.ul.admitted);
  assert.strictEqual(counts.ul.single, 0,
    'a SINGLE-item move never needs the write — serializeBlocks() bounds the emitted '
    + 'column at the anchor\'s own depth whatever data-indent says. This is why the T7 '
    + 'fixtures could not see the write, and why RV2 is a batch. Got ' + counts.ul.single);
  assert.strictEqual(counts.ol.single, 0, 'and the same on an ordered list. Got ' + counts.ol.single);
  assert.strictEqual(counts.ul.batch, 53,
    'THE WRITE IS LOAD-BEARING: 53 batch drops on a `ul` emit different bytes without it '
    + '(the smallest is indents 0,0,1,2,1 moving {1,2} — the orphan that kept its depth '
    + 'gets ADOPTED by a block the user never touched). If this reaches 0 the write has '
    + 'become inert and RV2 has gone vacuous. Got ' + counts.ul.batch);
  assert.strictEqual(counts.ol.batch, 123,
    'and 123 on an `ol`, where the ordinal moves too. Got ' + counts.ol.batch);
}

// -- S4 Task 5: blockMoveSeamRefusal() ---------------------------------------
// The cross-boundary enumeration's whole ruling, as one pure predicate. Every
// row below is a MEASURED marked.lexer answer, not a reasoned one — the
// measurement script's outputs are quoted in each assertion message, because
// this is the function that decides whether a list gets corrupted and a
// corrupted list is not undoable.
//
// TWO SEAMS, and they get DIFFERENT rules. That asymmetry is the finding:
//
//   * the DESTINATION seam is where the block LANDS. An insertion can only
//     ever SPLIT — it cannot merge two lists — so two adjacent li that are
//     already in DIFFERENT runs stay two lists whatever is put between them.
//     MEASURED: '# Doc\n\n- a\n\n1. b\n\ntail\n' with a paragraph spliced at
//     the seam is heading | ul(1,tight) | paragraph | ol(1,tight) |
//     paragraph. So the destination narrows to SAME RUN.
//
//   * the SOURCE seam is where the block LEAVES, and a removal MERGES. It
//     cannot be narrowed at all with what the block model carries:
//       - '- a' / para / '- b'      -> '- a\n\n- b\n'     = ONE list, loose
//       - '1. a' / para / '2. b'    -> '1. a\n\n2. b\n'   = ONE list, loose
//       - '- [ ] a' / para / '- [x] b'                    = ONE list, loose
//       - '- a' / para / '  1. a1'  -> '- a\n\n  1. a1\n' = ONE list, loose
//         — and THAT one is the killer: blockmap reports BOTH items at
//         indent 0 with listType 'ul' and 'ol', i.e. different runs AND
//         different types, so every discriminator the model exposes says
//         "safe" while the file says loose === true. The 2-space prefix that
//         decides it is a RAW BYTE the block model does not carry, and the
//         client has no lexer to ask.
//     Narrowing the source seam therefore needs the run/non-run blank-line
//     rule §4.5 defers to 3.1.0. It stays wide: two li neighbours = refused.
{
  const li = (runKey) => ({ runKey: runKey });
  const none = null;
  const seam = (prev, next) => ({ prev: prev, next: next });

  // ── the source seam: WIDE, and every narrowing is refused with it ──────
  assert.strictEqual(blockMoveSeamRefusal(seam(li('r1'), li('r1')), seam(none, none)), 'source',
    'a block whose removal leaves two members of ONE run adjacent is refused');
  assert.strictEqual(blockMoveSeamRefusal(seam(li('r1'), li('r2')), seam(none, none)), 'source',
    'DIFFERENT runs at the SOURCE seam are refused TOO, and this is the assertion the '
    + 'obvious narrowing fails: measured, "- a" / para / "- b" is two runs in the model '
    + 'and ONE loose list in the file the moment the paragraph leaves');
  // The partner, on the same predicate: a source seam with only ONE li
  // neighbour is NOT refused. Without it "it returned 'source'" is satisfied
  // by a predicate that refuses everything.
  assert.strictEqual(blockMoveSeamRefusal(seam(li('r1'), none), seam(none, none)), null,
    'one li neighbour cannot merge with anything — a block at the end of the document, '
    + 'or with a paragraph on its other side, moves freely');
  assert.strictEqual(blockMoveSeamRefusal(seam(none, li('r1')), seam(none, none)), null,
    'and the mirror image');
  assert.strictEqual(blockMoveSeamRefusal(seam(none, none), seam(none, none)), null,
    'no li neighbour at either seam is the ordinary move Task 3 ships');

  // ── the destination seam: NARROWED to same-run ────────────────────────
  assert.strictEqual(blockMoveSeamRefusal(seam(none, none), seam(li('r1'), li('r1'))), 'destination',
    'splicing a foreign block between two members of ONE run turns it into two runs '
    + 'with §4.3\'s looseness trap either side of the intruder');
  assert.strictEqual(blockMoveSeamRefusal(seam(none, none), seam(li('r1'), li('r2'))), null,
    'THE NARROWING: two adjacent li of DIFFERENT runs are already two lists, and an '
    + 'insertion cannot merge them. Measured on "# Doc\\n\\n- a\\n\\n1. b\\n\\ntail\\n" '
    + '— every list tight before and after. Task 3 refused this case on purpose and '
    + 'said so; this is where it is paid back');
  assert.strictEqual(blockMoveSeamRefusal(seam(none, none), seam(li(null), li('r2'))), 'destination',
    'a runKey the DOM could not answer is treated as "same run" — an unknown seam '
    + 'refuses rather than guesses, because the guess that goes wrong is not undoable');
  assert.strictEqual(blockMoveSeamRefusal(seam(none, none), seam(li('r1'), li(null))), 'destination',
    'and the mirror image');
  assert.strictEqual(blockMoveSeamRefusal(seam(none, none), seam(li('r1'), none)), null,
    'a destination at the HEAD or the TAIL of a run has one li neighbour only — the '
    + 'block lands beside the run, not inside it');

  // ── both seams at once: the SOURCE answer wins ────────────────────────
  // The block cannot leave AT ALL, so telling the user about the destination
  // would send them to move it somewhere else — which fails the same way.
  assert.strictEqual(blockMoveSeamRefusal(seam(li('r1'), li('r2')), seam(li('r3'), li('r3'))), 'source',
    'when both seams object, the SOURCE one is reported: it is the objection that '
    + 'holds wherever the user aims next');

  // Shape tolerance — the call site builds these from possibly-absent DOM
  // neighbours, and an undefined seam must not throw on a drag.
  assert.strictEqual(blockMoveSeamRefusal(null, null), null, 'a missing seam pair is not a refusal');
  assert.strictEqual(blockMoveSeamRefusal(undefined, seam(li('r1'), li('r1'))), 'destination',
    'and a missing SOURCE seam still lets the destination be judged');
}

// -- S4 Task 6: NO SILENT RETURN IN THE DRAG PATH (spec §3.6) ---------------
// 「靜默不動作是缺陷」. Task 8 Step 0 verifies by gesture that every drag ends
// in a move or a banner; this is the guard that makes a REGRESSION of that
// invariant fail immediately instead of waiting for someone to think of the
// gesture. It is a source-presence check, and that is a weaker thing than a
// reachability proof — but the failure mode it catches is precisely a future
// task adding `if (…) return;` to one of these two functions, which is how all
// three of the silent shapes this task closed got there in the first place.
//
// EVERY silent exit must be on this list, with the reason it is allowed to be
// silent. Adding one and not listing it fails the test; changing a listed one
// into a banner fails it too and the entry is simply deleted.
{
  const src = clientSource();
  const lines = src.split('\n');
  const from = lines.findIndex((l) => l.indexOf('async function performBlockDrop(st)') !== -1);
  const to = lines.findIndex((l) => l.indexOf('function movedLiRangeAfterReorder(') !== -1);
  assert.ok(from > 0 && to > from,
    'PRECONDITION: both drag-path functions must be locatable by content — line numbers '
    + 'have drifted every stage, so nothing here may be pinned to one');
  // v3.10.0: callers raise a message through showError() / showNotice().
  const BANNER_RE = /showBanner\(|showError\(|showNotice\(|refuseStructuralListEdit\(/;
  const RETURN_RE = /(^|[^\w.])return\s*;/;
  const isCommentLine = (l) => l.trim().indexOf('//') === 0;
  // Does the banner belong to THIS exit? On the return's own line
  // (`{ refuse…; return; }`), or anywhere between it and the `{` that opens
  // the statement it stands in (the three-line block form) — with no OTHER
  // `return;` in between, because a banner above a different exit belongs to
  // that one.
  //
  // MEASURED BLIND SPOT (S4 review round, 2026-09-01). This used to scan a
  // FIXED WINDOW — the return's own line plus the two above it — so a silent
  // `return;` two lines BELOW a bannered exit read as bannered. Proved by
  // planting `const rvProbe = 1;` / `if (rvProbe > 99) return;` immediately
  // under the `if (si < 0 || sj < 0 || di < 0) { showBanner(…); return; }`
  // line: this whole file stayed green. Widening the fixed window does not
  // fix it — the same trick one line lower defeats any width — so the window
  // is the ENCLOSING STATEMENT instead, which has no width to outrun.
  //
  // Comment lines are skipped rather than scanned: they carry both braces and
  // the names of banner helpers, and either would be read as code.
  const raises = (i) => {
    if (BANNER_RE.test(lines[i])) return true;
    let depth = 0;
    for (let k = i - 1; k >= from; k--) {
      const l = lines[k];
      if (isCommentLine(l)) continue;
      depth += (l.match(/\}/g) || []).length - (l.match(/\{/g) || []).length;
      // depth < 0 means THIS line opened the block the return stands in.
      // Reading past it would start attributing somebody else's banner.
      if (depth < 0) return BANNER_RE.test(l);
      if (RETURN_RE.test(l)) return false;
      if (BANNER_RE.test(l)) return true;
    }
    return false;
  };
  const silent = [];
  for (let i = from; i < to; i++) {
    const l = lines[i];
    if (l.trim().indexOf('//') === 0) continue;
    if (!/(^|[^\w.])return\s*;/.test(l)) continue;
    if (/await performListItemDrop\(/.test(lines[i - 1] || '')) continue; // delegation, not an exit
    // v3.11: so is handing the drop to moveSpanAcrossLists(), whose OWN
    // exits are inside this window and audited below like everyone else's.
    if (/await moveSpanAcrossLists\(/.test(l) || /await moveSpanAcrossLists\(/.test(lines[i - 1] || '')) continue;
    if (/if \(!operands\) return;/.test(l)) continue;                     // the preamble bannered already
    if (raises(i)) continue;
    silent.push(l.trim().replace(/\s+/g, ' '));
  }
  assert.deepStrictEqual(silent, [
    // Defensive only — nearestBlockDropTarget() has no null answer and
    // updateBlockDropIndicator() assigns dropTarget unconditionally, so no
    // gesture reaches this.
    'if (!target) return; // engaged but never moved onto a target — nothing to do',
    // §4.5 / Task 3's ruling: a drop where the block already is is a BYTE
    // NO-OP, not a refusal. The first home position (the destination is a
    // member of the set) …
    'if (liveDestEl && opEls.indexOf(liveDestEl) !== -1) return;',
    // … and the second (the seam immediately below the set).
    'if (!planBlockMove(lines, blocks, srcRec, destRec)) return;',
    // MEASURED reachable, and correct: two identical adjacent blocks make a
    // real move produce byte-identical text. The document after the gesture
    // IS the document before it, so a banner would report a failure the user
    // can see did not happen.
    'if (!result.op) return;',
    // v3.11, moveSpanAcrossLists(): its two home positions — the target is
    // part of what moves (a member's subtree included), or the drop lands
    // where the span already is …
    'if (destEl && moving.indexOf(destEl) !== -1) return;',
    'if (di === firstIdx) return; // dropped where it already is',
    // … and the same byte-identical commit as `!result.op` above.
    'if (result.op === null) return;',
    // The li path's own second home position …
    'if (destEl ? destEl === afterSrcEl : all[all.length - 1] === lastLiEl) return;',
    // … and reorderSpanRange()'s order-is-unchanged answer, which the two
    // home positions reach by another road.
    'if (!order) return;',
  ], 'NINE silent exits, every one of them a documented BYTE NO-OP or an '
    + 'unreachable defensive guard. Anything else in this list is §3.6\'s '
    + '「靜默不動作是缺陷」 — a drag that neither moved nor said why. Got:\n'
    + silent.map((x) => '  ' + x).join('\n'));
  // ANTI-VACUITY: the scan must actually be finding returns, or an empty
  // `silent` would pass a list that had been emptied by a broken regex.
  const allReturns = lines.slice(from, to)
    .filter((l) => /(^|[^\w.])return\s*;/.test(l) && l.trim().indexOf('//') !== 0).length;
  assert.ok(allReturns >= 20,
    'the scan must be reading the real functions: expected 20+ `return;` sites across '
    + 'performBlockDrop() and performListItemDrop(), found ' + allReturns);
  assert.ok(allReturns - silent.length >= 14,
    'and most of them must be BANNERED exits — ' + (allReturns - silent.length)
    + ' found. If this drops, the classifier above has stopped recognising banners and '
    + 'the whole guard has gone vacuous');
}

// ── v3.4.0 batch2 Task 6 fix round 1 (review F6): page identity ────────────
// The old code was `newNames.indexOf(keepName)`, and page names are not
// identities: lib/drawio.js's pageNamesOf() returns '' for any <diagram>
// without a name attribute and nothing de-duplicates the list.
{
  const { resolveDrawioLanding } = require('../lib/editor/client.js');

  // Unique, non-empty names: the name IS the identity, so a reorder resolves
  // exactly and no notice is owed.
  assert.deepStrictEqual(
    resolveDrawioLanding(['Arch', 'Flow', 'Timing'], 1, ['Timing', 'Arch', 'Flow']),
    { landOn: 2, gone: false }, 'F6: a reordered, uniquely named page follows its name');
  assert.deepStrictEqual(
    resolveDrawioLanding(['Arch', 'Flow'], 1, ['Arch', 'Flow']),
    { landOn: 1, gone: false }, 'F6: an unchanged page stays put');

  // Unique name, now absent: this is the ONE case a deletion/rename can
  // actually be established, and the only one allowed to raise the notice.
  assert.deepStrictEqual(
    resolveDrawioLanding(['Arch', 'Flow'], 1, ['Arch', 'Timing']),
    { landOn: 0, gone: true }, 'F6: a once-unique name that is now absent IS a deletion');

  // ALL-UNNAMED file (normal in hand-written / tool-exported .drawio). The old
  // code resolved indexOf('') to 0 and silently moved the reader back to page
  // 1 with no banner — a jump indistinguishable on screen from the correct
  // outcome, which Ruling B2-P1 forbids. Position is the only sound identity.
  assert.deepStrictEqual(
    resolveDrawioLanding(['', ''], 1, ['', '']),
    { landOn: 1, gone: false }, 'F6: an all-unnamed file keeps the reader on their page');
  assert.deepStrictEqual(
    resolveDrawioLanding(['', '', ''], 2, ['', '']),
    { landOn: 0, gone: true }, 'F6: a position the document no longer reaches IS a deletion');

  // Duplicate names behave like unnamed ones: the name stopped being an
  // identity, so position carries it and no deletion may be claimed.
  assert.deepStrictEqual(
    resolveDrawioLanding(['Page', 'Page'], 1, ['Page', 'Page']),
    { landOn: 1, gone: false }, 'F6: duplicate names fall back to position');

  // Nothing identifiable was open (no visible .drawio-page at all). The old
  // code computed indexOf(null) === -1 and raised a banner claiming a
  // deletion that never happened — a false banner is what teaches a user to
  // ignore the true one.
  assert.deepStrictEqual(
    resolveDrawioLanding(['Arch', 'Flow'], -1, ['Arch', 'Flow']),
    { landOn: 0, gone: false }, 'F6: an unidentifiable page must NOT claim a deletion');

  // A name that became ambiguous between the two bakes: land on the first
  // bearer, claim nothing.
  assert.deepStrictEqual(
    resolveDrawioLanding(['Arch', 'Flow'], 0, ['Flow', 'Arch', 'Arch']),
    { landOn: 1, gone: false }, 'F6: a newly ambiguous name must not claim a deletion');

  // Degenerate input must never produce an out-of-range landing.
  assert.deepStrictEqual(resolveDrawioLanding(['Arch'], 0, []), { landOn: 0, gone: false });
  assert.deepStrictEqual(resolveDrawioLanding(null, 0, null), { landOn: 0, gone: false });
  console.log('editor-client: F6 drawio page identity (name only where it IS one) — OK');
}

// ============================================================================
// v3.4.1 — the .drawio / .xml insert path, asserted on the source text.
//
// Counting is done with String.indexOf, never `grep -o`: client.js carries a
// literal NUL (`DRAWIO_FP_SEP`), so GNU grep classifies it as binary and a
// piped `grep -o ... | wc -l` answers 0 -- the same answer as "absent", which
// is exactly the direction that lets a guard rot unnoticed. See CLAUDE.md.
// ============================================================================
{
  const src = clientSource();
  const count = (needle) => {
    let n = 0, i = 0;
    while ((i = src.indexOf(needle, i)) !== -1) { n += 1; i += 1; }
    return n;
  };

  // The dialog's filter must name the three diagram extensions. A MIME-only
  // accept list greys them out in the OS file picker -- the reported symptom.
  assert.strictEqual(count("input.accept = 'image/png,image/jpeg,image/gif,image/webp,.drawio,.xml,.vsdx'"), 1,
    'the file dialog must accept .drawio, .xml and .vsdx alongside the raster MIME types');

  // "Is this file insertable" must exist ONCE and be asked at every gate. The
  // first cut of v3.4.1 widened the dialog and the uploader but left the
  // `drop` filter MIME-only, and that filter runs BEFORE insertImages(): a
  // dropped .drawio was discarded with no banner, no request and no failure —
  // which looks exactly like the feature not existing. Three call sites,
  // one predicate, one regex.
  assert.strictEqual(count('function insertableFile(f) {'), 1,
    'the insertable-file rule must be defined exactly once');
  assert.strictEqual(count('const DRAWIO_NAME_RE = /\\.(drawio|xml|vsdx)$/i;'), 1,
    'the accepted diagram extensions must be written down exactly once on this side');
  // v3.42.0: + the Markdown pane's paste.
  assert.strictEqual(count('insertableFile('), 5,
    'the predicate must be defined once and asked at all four gates ' +
    '(the drop filter, clipboardItemsOf, uploadImageBlob and the Markdown pane)');
  assert.strictEqual(count('files.filter(insertableFile)'), 1,
    'the drop filter must use the shared predicate, not a MIME-only test of its own');
  assert.strictEqual(count('if (!insertableFile(blob)) {'), 1,
    'the uploader must use the shared predicate too');

  // A refusal from /api/asset must reach the user as its own reason. Picking
  // an .xml that is not a diagram is an ordinary mistake, and the content gate
  // makes it reachable; "伺服器回應格式不正確" would be a second wrong answer.
  assert.strictEqual(
    count("const why = (j && typeof j.error === 'string' && j.error) ? j.error : ('HTTP ' + res.status);"), 1,
    'a non-2xx upload response must carry the server\'s reason, falling back to the status');
  assert.strictEqual(count("showError('檔案上傳失敗 — ' + why, null, null)"), 1,
    "the server's own refusal text must be what the user sees");

  console.log('editor-client: the .drawio/.xml insert path is wired on the client — OK');
}

// ── wave redesign Task 6b: the right-hand side rail is retired ────────────
// The rail (its five sections, its collapse toggle), the 保留並關閉 / 放棄
// pair, the Esc-discards caption, and the rail's preview and source panels
// were all removed together. Bare substrings with String.prototype.includes,
// the same way the client.js guard above works: prose in a comment trips it
// too, on purpose, so a name cannot come back as a stale sentence either.
{
  const fs = require('fs');
  const path = require('path');
  const RETIRED = ['ed-wave-side', 'ed-wave-section', 'ed-wave-file-close', 'ed-wave-file-discard',
    'ed-wave-escape-hint', 'renderPreview', 'renderSource', 'expandSide',
    // wave redesign Task 11 (spec 4.8): closing always keeps, so the Escape
    // reason, the discard stash and its restore are gone (spec section 8 names
    // discardedWaveEdit for this guard).
    'discardedWaveEdit', 'DiscardedWaveEdit', "'escape'"];
  // wave-canvas.js joined in the final review's fix pass (M6): its comment
  // still sent readers to the deleted preview panel's renderPreview.
  for (const rel of ['wave-ui.js', 'wave-panels.js', 'wave-canvas.js']) {
    const text = fs.readFileSync(path.join(__dirname, '..', 'lib', 'editor', rel), 'utf8');
    assert.ok(text.length > 1000, 'guard: read ' + rel);
    for (const needle of RETIRED) {
      assert.ok(!text.includes(needle), 'lib/editor/' + rel + ' must NOT reference the retired ' + needle);
    }
  }
  console.log('editor-client: the wave side rail stays retired — OK');
}

// wave redesign Task 11 (spec 4.8): client.js keeps none of the Escape discard
// either — its stash, the stash's two helpers, or the Escape close reason. Same
// bare-substring rule as above, so a comment that names them trips it too.
{
  for (const needle of ['discardedWaveEdit', 'DiscardedWaveEdit', "'escape'"]) {
    assert.ok(!src.includes(needle), 'client.js must NOT reference the retired ' + needle);
  }
  // The wave editor reports exactly one close reason.
  const ui = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'editor', 'wave-ui.js'), 'utf8');
  assert.ok(ui.includes("opts.onClose('commit');"), 'wave-ui.js closes with \'commit\' on every route');
  // undo(): the offer is asked before the document stack is touched, after the
  // two discard stashes (each of those is newer than any close) AND after
  // switchAwayFrom() has committed whatever editor is open — Ruling R25: that
  // commit replaces `lines`, so typing still sitting in a raw editor expires
  // the offer instead of being outranked by it. It is spent whether or not it
  // held. redo(): the matching Ctrl+Y offer, same order.
  const undoFn = src.slice(src.indexOf('async function undo() {'), src.indexOf('async function redo() {'));
  const offerAt = undoFn.indexOf('waveUndoOfferValid()');
  const switchAt = undoFn.indexOf('if (!(await switchAwayFrom())) return;');
  assert.ok(offerAt !== -1, 'undo() asks the whole-session offer');
  assert.ok(undoFn.indexOf('restoreDiscardedRawEdit()') < offerAt, 'after the raw-editor stash');
  assert.ok(switchAt !== -1 && switchAt < offerAt, 'after switchAwayFrom() has committed any open editor (R25)');
  assert.ok(offerAt < undoFn.indexOf('const r = stack.undo(lines);'), 'before it undoes a single op');
  assert.ok(undoFn.includes('waveUndoOffer = null;'), 'and the offer is spent by the Ctrl+Z that asks it');
  assert.ok(undoFn.includes("if (done !== 'missing') return;"),
    'a block that can no longer be found falls through to an ordinary undo');
  const redoAt = src.indexOf('async function redo() {');
  const redoFn = src.slice(redoAt, src.indexOf('\n  }\n', redoAt));
  const redoOfferAt = redoFn.indexOf('waveRedoOfferValid()');
  const redoSwitchAt = redoFn.indexOf('if (!(await switchAwayFrom())) return;');
  assert.ok(redoOfferAt !== -1 && redoOfferAt < redoFn.indexOf('const r = stack.redo(lines);'),
    'redo() asks the Ctrl+Y offer before it redoes a single op');
  assert.ok(redoSwitchAt !== -1 && redoSwitchAt < redoOfferAt, 'and after switchAwayFrom() (R25)');
  // R24: the pop model never rewrites the redo branch (the first cut's
  // setRedoTail() left the file reading clean over an unsaved drawing), and a
  // missing block says so rather than spending the Ctrl+Z silently.
  const sessFns = src.slice(src.indexOf('async function undoWaveSession'), src.indexOf('// Test-only seam, the same shape'));
  assert.ok(sessFns.length > 0 && !sessFns.includes('setRedoTail'), 'the whole-session undo / redo never call setRedoTail()');
  const missing = sessFns.slice(sessFns.indexOf('if (!b) {'), sessFns.indexOf("return 'missing';"));
  assert.ok(missing.includes('showNotice('), 'a block that is gone is said, not swallowed');
  const rvalid = src.slice(src.indexOf('function waveRedoOfferValid()'));
  assert.ok(rvalid.slice(0, rvalid.indexOf('\n  }\n')).includes(
    'waveRedoHolds(waveRedoOffer, { depth: stack.depth, tail: stack.redoTail(), burstOpen: burstHasUncommittedEdit() })'),
    'waveRedoOfferValid() feeds the pure predicate the live depth, redo branch and burst state');
  const valid = src.slice(src.indexOf('function waveUndoOfferValid()'));
  assert.ok(valid.slice(0, valid.indexOf('\n  }\n')).includes(
    'waveOfferHolds(waveUndoOffer, { lines: lines, depth: stack.depth, burstOpen: burstHasUncommittedEdit() })'),
    'waveUndoOfferValid() feeds the pure predicate the live lines, depth and burst state');
  // A new session takes over: neither offer survives an open.
  const openFn = src.slice(src.indexOf('async function openWaveEditor'), src.indexOf('function writeWaveGestureBack'));
  assert.ok(openFn.includes('waveUndoOffer = null;') && openFn.includes('waveRedoOffer = null;'),
    'opening the wave editor drops both offers');
  console.log('editor-client: closing the wave editor keeps, and Ctrl+Z reverts the session — OK');
}

// v3.14.0 T1: commitInsertionAt — top, zero blocks, and the anchored case.
{
  const B = (id, s, e) => ({ id, type: 'paragraph', startLine: s, endLine: e });
  const st = { lines: ['# Doc', '', 'Para1', ''], blocks: [B(0, 1, 1), B(1, 3, 3)], stack: new UndoStack() };
  const r = commitInsertionAt(st, null, ['NEW']);
  assert.deepStrictEqual(r.lines, ['NEW', '', '# Doc', '', 'Para1', '']);
  assert.strictEqual(r.newStartLine, 1);
  assert.deepStrictEqual(r.blocks.map((b) => [b.startLine, b.endLine]), [[3, 3], [5, 5]], 'every block shifts');
  assert.deepStrictEqual(st.stack.undo(r.lines).lines, st.lines, 'undo is byte-identical');
  for (const empty of [[''], ['', '', '']]) {
    const z = commitInsertionAt({ lines: empty, blocks: [], stack: new UndoStack() }, null, ['Hello']);
    assert.deepStrictEqual(z.lines, ['Hello', ''], JSON.stringify(empty));
    assert.strictEqual(z.newStartLine, 1);
  }
  const m = commitInsertionAt({ lines: ['# Doc', '', 'Para1', '', 'Para2'], blocks: [B(0, 1, 1), B(1, 3, 3), B(2, 5, 5)], stack: new UndoStack() }, 1, ['a', '', 'b']);
  assert.deepStrictEqual(m.lines, ['# Doc', '', 'Para1', '', 'a', '', 'b', '', 'Para2']);
  assert.strictEqual(m.newStartLine, 5);
}

// -- v3.14.0 T2: commitSplit() — Enter mid-paragraph, one op --------------
{
  const st = { lines: ['# D', '', 'Bravo paragraph text.', '', 'Omega.'], blocks: [
    { id: 0, type: 'heading', startLine: 1, endLine: 1 }, { id: 1, type: 'paragraph', startLine: 3, endLine: 3 },
    { id: 2, type: 'paragraph', startLine: 5, endLine: 5 }], stack: new UndoStack() };
  const r = commitSplit(st, 1, 'Bra', 'vo paragraph text.');
  assert.deepStrictEqual(r.lines, ['# D', '', 'Bra', '', 'vo paragraph text.', '', 'Omega.']);
  assert.strictEqual(r.rightStartLine, 5);
  assert.strictEqual(r.blocks.find((b) => b.id === 2).startLine, 7);
  assert.deepStrictEqual(st.stack.undo(r.lines).lines, st.lines);
  const h = commitSplit({ lines: ['a\\', 'b'], blocks: [{ id: 0, type: 'paragraph', startLine: 1, endLine: 2 }], stack: new UndoStack() }, 0, 'a\\\nb', 'c');
  assert.strictEqual(h.rightStartLine, 4, 'a two-line left half');
}

// -- v3.15.0 T3: commitShortcut() — a Markdown shortcut is two ops ---------
// D1 / R1: op 1 writes the literal the user typed (escaped), op 2 the
// conversion, over the same range. One undo shows the literal, a second the
// paragraph as it was. On a transient, op 1 inserts the literal where the
// transient's commit would land (commitInsertionAt()).
{
  const B = (id, s, e) => ({ id, type: 'paragraph', startLine: s, endLine: e });
  const st = { lines: ['# D', '', 'Alpha.', '', 'Omega.'], blocks: [B(0, 1, 1), B(1, 3, 3), B(2, 5, 5)], stack: new UndoStack() };
  const r = commitShortcut(st, { blockId: 1 }, ['\\## Alpha.'], ['## Alpha.']);
  assert.deepStrictEqual(r.lines, ['# D', '', '## Alpha.', '', 'Omega.']);
  assert.strictEqual(r.ops.length, 2);
  assert.strictEqual(r.newStartLine, 3);
  const u1 = st.stack.undo(r.lines).lines;
  assert.deepStrictEqual(u1, ['# D', '', '\\## Alpha.', '', 'Omega.'], 'one undo → the literal');
  assert.deepStrictEqual(st.stack.undo(u1).lines, st.lines, 'two undos → the original');
  const t = { lines: ['# D', '', 'Alpha.', '', 'Omega.'], blocks: [B(0, 1, 1), B(1, 3, 3), B(2, 5, 5)], stack: new UndoStack() };
  const tr = commitShortcut(t, { anchorBlockId: 1 }, ['\\-'], ['-']);
  assert.deepStrictEqual(tr.lines, ['# D', '', 'Alpha.', '', '-', '', 'Omega.']);
  assert.strictEqual(tr.newStartLine, 5);
  assert.deepStrictEqual(t.stack.undo(tr.lines).lines, ['# D', '', 'Alpha.', '', '\\-', '', 'Omega.']);
  // A skeleton longer than the literal shifts the blocks below it.
  const c = { lines: ['# D', '', 'Alpha.', '', 'Omega.'], blocks: [B(0, 1, 1), B(1, 3, 3), B(2, 5, 5)], stack: new UndoStack() };
  const cr = commitShortcut(c, { anchorBlockId: 1 }, ['\\`\\`\\`'], ['\x60\x60\x60', '', '\x60\x60\x60']);
  assert.deepStrictEqual(cr.lines, ['# D', '', 'Alpha.', '', '\x60\x60\x60', '', '\x60\x60\x60', '', 'Omega.']);
  assert.strictEqual(cr.blocks.find((b) => b.id === 2).startLine, 9, 'Omega moved down by the literal and the skeleton');
  // A transient that opens the document (no anchor).
  const n = { lines: ['# D', '', 'Alpha.'], blocks: [B(0, 1, 1), B(1, 3, 3)], stack: new UndoStack() };
  const nr = commitShortcut(n, { anchorBlockId: null }, ['\\##'], ['##']);
  assert.deepStrictEqual(nr.lines, ['##', '', '# D', '', 'Alpha.']);
  assert.strictEqual(nr.newStartLine, 1);
  // The literal equals what the file already holds: op 1 is null, op 2 alone.
  const same = { lines: ['# D', '', '\\## Alpha.'], blocks: [B(0, 1, 1), B(1, 3, 3)], stack: new UndoStack() };
  const sr = commitShortcut(same, { blockId: 1 }, ['\\## Alpha.'], ['## Alpha.']);
  assert.deepStrictEqual(sr.ops.map((o) => o !== null), [false, true]);
  assert.deepStrictEqual(same.stack.undo(sr.lines).lines, ['# D', '', '\\## Alpha.']);
  // v3.17.3 N4 (R41): `tail` — the ordered list below, renumbered — is written
  // by op 2 over its own lines, so one undo takes the conversion and the new
  // numbers back together (to the literal over the old numbers).
  const L = (id, s) => ({ id, type: 'li', startLine: s, endLine: s });
  const o = { lines: ['Intro', '', '1. a', '2. b'], blocks: [B(0, 1, 1), L(1, 3), L(2, 4)], stack: new UndoStack() };
  const or = commitShortcut(o, { blockId: 0 }, ['1\\. Intro'], ['1. Intro'], 'below',
    { range: { startLine: 3, endLine: 4 }, md: '2. a\n3. b' });
  assert.deepStrictEqual(or.lines, ['1. Intro', '2. a', '3. b']);
  assert.strictEqual(or.tailEnd, 4);
  const o1 = o.stack.undo(or.lines).lines;
  assert.deepStrictEqual(o1, ['1\\. Intro', '', '1. a', '2. b'], 'one undo → the literal, old numbers');
  assert.deepStrictEqual(o.stack.undo(o1).lines, o.lines, 'two undos → the original');
  // A tail whose lines no longer follow op 2's range is not written.
  const q = { lines: ['Intro', '', '1. a', '2. b'], blocks: [B(0, 1, 1), L(1, 3), L(2, 4)], stack: new UndoStack() };
  const qr = commitShortcut(q, { blockId: 0 }, ['1\\. Intro'], ['1. Intro'], null,
    { range: { startLine: 3, endLine: 4 }, md: '2. a\n3. b' });
  assert.deepStrictEqual(qr.lines, ['1. Intro', '', '1. a', '2. b']);
  assert.strictEqual(qr.tailEnd, null);
}

// -- v3.15.0 B2 fix round 1 (R58): a list item joining an adjacent list ----
{
  const B = (id, t, s, e) => ({ id, type: t, startLine: s, endLine: e });
  // Final review I1: the blocks are passed, and a blank run is taken only when
  // it reaches a block (the four rows above the I1 rows were lines-only).
  const gb = [B(0, 'li', 1, 1), B(1, 'paragraph', 4, 4), B(2, 'li', 6, 6)];
  assert.deepStrictEqual(growOverBlanks(['- a', '', '', 'P', '', '- b'], 4, 4, 'above', gb), [2, 4]);
  assert.deepStrictEqual(growOverBlanks(['- a', '', '', 'P', '', '- b'], 4, 4, 'below', gb), [4, 5]);
  assert.deepStrictEqual(growOverBlanks(['P'], 1, 1, 'above', [B(0, 'paragraph', 1, 1)]), [1, 1]);
  assert.deepStrictEqual(growOverBlanks(['- a', '', '', 'P', '', '- b'], 4, 4, 'both', gb), [2, 5], 'R62: both separators');
  assert.deepStrictEqual(growOverBlanks(['- a', '', 'P'], 3, 3, null, [B(0, 'li', 1, 1), B(1, 'paragraph', 3, 3)]), [3, 3]);
  // Final review I1 (R54): a run that stops at a line no block owns (a
  // definition) is not taken: the join would make that line the item's text.
  const gd = ['- a', '', '[r]: http://u', '', 'P', '', '- b'];
  const gdb = [B(0, 'li', 1, 1), B(1, 'paragraph', 5, 5), B(2, 'li', 7, 7)];
  assert.deepStrictEqual(growOverBlanks(gd, 5, 5, 'above', gdb), [5, 5], 'v3173 I1: a definition above stops the join');
  assert.deepStrictEqual(growOverBlanks(gd, 5, 5, 'both', gdb), [5, 6], 'v3173 I1: only the side that reaches its list');
  assert.deepStrictEqual(growOverBlanks(['P', '', '[r]: http://u', '', '- a'], 1, 1, 'below', [B(0, 'paragraph', 1, 1), B(1, 'li', 5, 5)]), [1, 1],
    'v3173 I1: a definition below stops the join');
  {
    const sd = { lines: ['# D', '', 'Intro', '', '[r]: http://u', '', '- a', '- b'],
      blocks: [B(0, 'heading', 1, 1), B(1, 'paragraph', 3, 3), B(2, 'li', 7, 7), B(3, 'li', 8, 8)], stack: new UndoStack() };
    const rd = commitShortcut(sd, { blockId: 1 }, ['\\- Intro'], ['- Intro'], 'below');
    assert.deepStrictEqual(rd.lines, ['# D', '', '- Intro', '', '[r]: http://u', '', '- a', '- b'], 'v3173 I1: the shortcut keeps the blank line above a definition');
  }
  // A real paragraph below a list: op 1 the literal, op 2 the item over the
  // separator too, so the list stays tight; one undo gives the literal back
  // where it was.
  const st = { lines: ['- a', '- b', '', 'Omega.'], blocks: [B(0, 'li', 1, 1), B(1, 'li', 2, 2), B(2, 'paragraph', 4, 4)], stack: new UndoStack() };
  const r = commitShortcut(st, { blockId: 2 }, ['\\- Omega.'], ['- Omega.'], 'above');
  assert.deepStrictEqual(r.lines, ['- a', '- b', '- Omega.']);
  assert.strictEqual(r.newStartLine, 3);
  assert.strictEqual(r.literalStartLine, 4);
  const u = st.stack.undo(r.lines).lines;
  assert.deepStrictEqual(u, ['- a', '- b', '', '\\- Omega.']);
  // A transient above a list: the item becomes its first item.
  const t = { lines: ['# D', '', '- a', '- b'], blocks: [B(0, 'heading', 1, 1), B(1, 'li', 3, 3), B(2, 'li', 4, 4)], stack: new UndoStack() };
  const tr = commitShortcut(t, { anchorBlockId: 0 }, ['\\- x'], ['- x'], 'below');
  assert.deepStrictEqual(tr.lines, ['# D', '', '- x', '- a', '- b']);
  assert.strictEqual(tr.newStartLine, 3);
  // The "/" menu's transient half: one tight line after / before a line.
  const i = { lines: ['- a', '- b', '', 'Omega.'], blocks: [B(0, 'li', 1, 1), B(1, 'li', 2, 2), B(2, 'paragraph', 4, 4)], stack: new UndoStack() };
  const ir = commitTightInsert(i, 2, ['-'], false);
  assert.deepStrictEqual(ir.lines, ['- a', '- b', '-', '', 'Omega.']);
  assert.strictEqual(ir.newStartLine, 3);
  const jr = commitTightInsert({ lines: ['P', '', '- a'], blocks: [B(0, 'paragraph', 1, 1), B(1, 'li', 3, 3)], stack: new UndoStack() }, 3, ['- [ ] '], true);
  assert.deepStrictEqual(jr.lines, ['P', '', '- [ ] ', '- a']);
  assert.strictEqual(jr.newStartLine, 3);
}

// -- v3.17.2 A3 (R65): an emptied paragraph between two lists of one kind --
{
  const { sameListKind, commitTightRemoval } = require('../lib/editor/client.js');
  const B = (id, t, s, e) => ({ id, type: t, startLine: s, endLine: e });
  assert.strictEqual(sameListKind('- a', '- [ ] b'), true, 'a task item is the same bullet list');
  assert.strictEqual(sameListKind('- a', '* b'), false, 'another bullet character is another list');
  assert.strictEqual(sameListKind('1. a', '7. b'), true, 'ordered, same delimiter');
  assert.strictEqual(sameListKind('1. a', '1) b'), false, 'ordered, other delimiter');
  assert.strictEqual(sameListKind('1. a', '- b'), false);
  assert.strictEqual(sameListKind('-', '- b'), true, 'an empty item still opens one');
  assert.strictEqual(sameListKind('Mid.', '- b'), false);
  assert.strictEqual(sameListKind('    - a', '- b'), false, 'four spaces is code, not a list');
  // The paragraph and every blank on both sides go, one op; the block after
  // it shifts by the whole delta.
  const st = new UndoStack();
  const state = { lines: ['# D', '', '- a', '', '', 'Mid.', '', '- b', ''],
    blocks: [B(0, 'heading', 1, 1), B(1, 'li', 3, 3), B(2, 'paragraph', 6, 6), B(3, 'li', 8, 8)], stack: st };
  const r = commitTightRemoval(state, 6, 6);
  assert.deepStrictEqual(r.lines, ['# D', '', '- a', '- b', '']);
  assert.deepStrictEqual(r.op, { startLine: 4, endLine: 7, before: ['', '', 'Mid.', ''], after: [] });
  assert.strictEqual(r.blocks.find((b) => b.id === 3).startLine, 4, 'the list below moved up four lines');
  assert.strictEqual(st._done.length, 1, 'one undo op');
  assert.strictEqual(commitTightRemoval({ lines: ['- a'], blocks: [B(0, 'li', 1, 1)], stack: new UndoStack() }, 2, 1).refused,
    'inverted-range', 'an inverted range is refused like commitRangeRemoval()');
}

// -- v3.17.0 T10: carry-over source pins --------------------------------------
{
  // N6: the emptied-paragraph removal is decided by the burst's own surface.
  // transientSurfaceEmpty() answers true when it finds no surface at all.
  const call = src.indexOf('return await removeEmptiedParagraph(burst);');
  assert.ok(call > 0, 'the removeEmptiedParagraph call site exists');
  const guard = src.slice(src.lastIndexOf("if (burst.blockType === 'paragraph'", call), call);
  assert.ok(guard.indexOf("burst.editEl &&") !== -1 &&
    guard.indexOf("burst.editEl.textContent === ''") !== -1 &&
    guard.indexOf("!burst.editEl.querySelector('img')") !== -1,
    'N6: the call site tests burst.editEl');
  assert.strictEqual(guard.indexOf('transientSurfaceEmpty'), -1, 'N6: and not transientSurfaceEmpty(burst.blockEl)');
  // T5 minor: the dirty-state read has no side effect; the dispose is the
  // render tails' reapDiagramPanel().
  const pure = src.slice(src.indexOf('function diagramPanelHasUncommittedText()'), src.indexOf('function reapDiagramPanel()'));
  assert.ok(pure.length > 0 && pure.indexOf('liveDiagramPanel') === -1, 'diagramPanelHasUncommittedText() is a pure read');
  assert.strictEqual(src.split('reapDiagramPanel();').length - 1, 2, 'both render tails reap before setDirty()');
  // M1: one gutter-band predicate, declared once, read by the router and the release path.
  assert.strictEqual(src.split('pressInGutterBand(').length - 1, 3, 'M1: declaration + router + mouseup');
  // M2: the release path's flag is cleared after its task.
  assert.ok(src.indexOf('setTimeout(() => { degradedReleaseOpened = false; }, 0);') !== -1, 'M2: cleared with setTimeout(0)');
}

// v3173 N2b (R54): the range helpers keep the link reference definition lines
// of the range (blockmap.js's defLinesAbove) — a merge writes them after the
// merged block, a span removal leaves them where the span was, a caller that
// already carries them is not given a second copy, and one op is pushed.
{
  const { buildBlockMap } = require('../lib/editor/blockmap.js');
  const md = '# D\n\nA.\n\n[r]: http://u\n\nP.\n';
  const st = () => ({ lines: md.split('\n'), blocks: buildBlockMap(md).blocks, stack: [] });
  const run = (f) => { const x = st(); const r = f(x); return { md: r.lines.join('\n'), ops: x.stack.length }; };
  assert.deepStrictEqual(run((x) => commitRangeEdit(x, 3, 7, 'A.P.')), { md: '# D\n\nA.P.\n\n[r]: http://u\n', ops: 1 }, 'v3173 N2b: merge');
  assert.deepStrictEqual(run((x) => commitRangeRemoval(x, 3, 7)), { md: '# D\n\n[r]: http://u\n', ops: 1 }, 'v3173 N2b: span removal');
  assert.deepStrictEqual(run((x) => commitRangeEdit(x, 3, 7, 'A.\n\n[r]: http://u\n\nQ.', { carriesGap: true })), { md: '# D\n\nA.\n\n[r]: http://u\n\nQ.\n', ops: 1 }, 'v3173 N2b: a caller that carries the gap verbatim is not doubled');
  assert.deepStrictEqual(run((x) => commitRangeRemoval(x, 7, 7)), { md: '# D\n\nA.\n\n[r]: http://u\n', ops: 1 }, 'v3173 N2b: a range that does not span it is unchanged');
  const two = 'A.\n\n[r]: http://u\n"t"\n\n[s]: http://v\n\nP.\n\nZ.\n';
  const s2 = { lines: two.split('\n'), blocks: buildBlockMap(two).blocks, stack: [] };
  assert.strictEqual(commitRangeEdit(s2, 1, 8, 'A.P.').lines.join('\n'), 'A.P.\n\n[r]: http://u\n"t"\n\n[s]: http://v\n\nZ.\n', 'v3173 N2b: a two-line definition and a second one, in order');
  const only = '[r]: http://u\n';
  assert.strictEqual(commitInsertionAt({ lines: only.split('\n'), blocks: [], stack: [] }, null, ['X']).lines.join('\n'), 'X\n\n[r]: http://u\n', 'v3173 N2b: a definition-only file');
  assert.strictEqual(commitInsertionAt({ lines: ['', '', ''], blocks: [], stack: [] }, null, ['X']).lines.join('\n'), 'X\n', 'v3173 N2b: a blank file is unchanged');
}

// v3173 N2b fix round 1: text the user wrote replaces its range verbatim (I1);
// a definition-shaped line inside a fence is not the definition (M2); a kept
// indented definition is written at column 0 (M3); a rewrite that changes
// nothing but the definitions' absence is no op (M4).
{
  const { buildBlockMap } = require('../lib/editor/blockmap.js');
  const mk = (src) => ({ lines: src.split('\n'), blocks: buildBlockMap(src).blocks, stack: [] });
  const md = '# D\n\nA.\n\n[r]: http://u\n\nP.\n';
  const out = (r) => (r.op === null ? null : r.lines.join('\n'));
  assert.strictEqual(out(commitRangeEdit(mk(md), 3, 7, 'A.\n\nP.', { verbatim: true })), '# D\n\nA.\n\nP.\n', 'v3173 N2b: I1 deleted in the raw box');
  assert.strictEqual(out(commitRangeEdit(mk(md), 3, 7, 'A.\n\n[r]: http://v\n\nP.', { verbatim: true })), '# D\n\nA.\n\n[r]: http://v\n\nP.\n', 'v3173 N2b: I1 edited in the raw box, one copy');
  assert.strictEqual(out(commitRangeEdit(mk(md), 1, 5, '\x60\x60\x60\n[r]: http://u\n\x60\x60\x60')), '\x60\x60\x60\n[r]: http://u\n\x60\x60\x60\n\n[r]: http://u\n\nP.\n', 'v3173 N2b: M2 a fenced copy is code');
  assert.strictEqual(out(commitRangeEdit(mk(md), 3, 7, 'A.\n[r]: http://u\nP.')), '# D\n\nA.\n[r]: http://u\nP.\n\n[r]: http://u\n', 'v3173 N2b: M2 a copy inside a paragraph is text');
  const ind = '# D\n\nA.\n\n  [r]: http://u\n\nP.\n';
  assert.strictEqual(out(commitRangeEdit(mk(ind), 3, 7, '- A.\n- P.')), '# D\n\n- A.\n- P.\n\n[r]: http://u\n', 'v3173 N2b: M3 column 0 after a list');
  assert.strictEqual(out(commitRangeRemoval(mk(ind), 3, 7)), '# D\n\n[r]: http://u\n', 'v3173 N2b: M3 removal');
  const x = mk(md);
  assert.strictEqual(commitRangeEdit(x, 3, 7, 'A.\n\nP.').op, null, 'v3173 N2b: M4 nothing changed');
  assert.strictEqual(x.stack.length, 0, 'v3173 N2b: M4 no op pushed');
}

// v3174 D5 (R8): a gesture that replays some gap lines verbatim names them
// (replayedLines, 1-indexed source lines); a definition group whose every line
// is named is not appended again, every other group still is.
{
  const { buildBlockMap } = require('../lib/editor/blockmap.js');
  const mk = (src) => ({ lines: src.split('\n'), blocks: buildBlockMap(src).blocks, stack: [] });
  const out = (r) => (r.op === null ? null : r.lines.join('\n'));
  const md = '# D\n\n- a\n- b\n\n[r]: http://u\n\n- c\n- d\n';
  assert.strictEqual(out(commitRangeEdit(mk(md), 3, 9, '- b\n\n[r]: http://u\n\n- c\n- d\n- a', { replayedLines: new Set([5, 6, 7]) })),
    '# D\n\n- b\n\n[r]: http://u\n\n- c\n- d\n- a\n', 'v3174 D5: a replayed definition is not appended again');
  assert.strictEqual(out(commitRangeEdit(mk(md), 3, 9, '- b\n- c\n- d\n- a', { replayedLines: new Set() })),
    '# D\n\n- b\n- c\n- d\n- a\n\n[r]: http://u\n', 'v3174 D5: a definition not replayed is still appended');
  // Two groups, only the first replayed: the second is appended once, the first is not.
  const two = '# D\n\n- a\n- b\n\n[r]: http://u\n\n- c\n\n[s]: http://v\n\n- d\n';
  assert.strictEqual(out(commitRangeEdit(mk(two), 3, 12, '- b\n\n[r]: http://u\n\n- c\n- d\n- a', { replayedLines: new Set([5, 6, 7]) })),
    '# D\n\n- b\n\n[r]: http://u\n\n- c\n- d\n- a\n\n[s]: http://v\n', 'v3174 D5: only the replayed group is skipped');
  // A group counts as replayed only when EVERY one of its lines is named.
  const multi = '# D\n\n- a\n\n[r]: http://u\n"t"\n\n- c\n';
  assert.strictEqual(out(commitRangeEdit(mk(multi), 3, 8, '- c\n- a', { replayedLines: new Set([5]) })),
    '# D\n\n- c\n- a\n\n[r]: http://u\n"t"\n', 'v3174 D5: a group with a line not named is appended');
}

// v3173 N2b fix rounds 2–3 (R56): no scan of the new text decides whether a
// definition is already in it. A caller whose text replays every gap line
// verbatim says so (carriesGap) and is not doubled; every other caller has the
// definitions appended, whatever its text looks like ('<!--', '$$' and fences
// included). One row per flagged caller's shape, and a census of the flagged
// callers: a new one has to be added here, with its reason in client.js.
{
  const { buildBlockMap } = require('../lib/editor/blockmap.js');
  const mk = (src) => ({ lines: src.split('\n'), blocks: buildBlockMap(src).blocks, stack: [] });
  const out = (r) => (r.op === null ? null : r.lines.join('\n'));
  const recOf = (st, text) => st.blocks.find((b) => st.lines[b.startLine - 1] === text);
  // commitBlockMove(): P. dragged above A., past a definition under a heading / a break.
  for (const [src, mid] of [['# D\n\nA.\n\n# H\n[r]: http://u\n\nP.\n', '# H'], ['# D\n\nA.\n\n---\n[r]: http://u\n\nP.\n', '---']]) {
    const st = mk(src);
    assert.strictEqual(out(commitBlockMove(st, recOf(st, 'P.'), recOf(st, 'A.'))), '# D\n\nP.\n\nA.\n\n' + mid + '\n[r]: http://u\n',
      'v3173 N2b: a block move after ' + mid + ' leaves one copy');
  }
  // pullListItemUp() with survivors: head + the gap sliced from lines + the re-serialized list.
  assert.strictEqual(out(commitRangeEdit(mk('# D\n\nA.\n\n[r]: http://u\n\n- x\n- y\n'), 3, 8, 'A.x\n\n[r]: http://u\n\n- y', { carriesGap: true })),
    '# D\n\nA.x\n\n[r]: http://u\n\n- y\n', 'v3173 N2b: the pull-up shape leaves one copy');
  // tabSpanAcrossLists(): segments with the lines between them sliced verbatim.
  assert.strictEqual(out(commitRangeEdit(mk('# D\n\n## A\n\n[r]: http://u\n\n- x\n'), 3, 7, '### A\n\n[r]: http://u\n\n  - x', { carriesGap: true })),
    '# D\n\n### A\n\n[r]: http://u\n\n  - x\n', 'v3173 N2b: the Tab-span shape leaves one copy');
  // changeHeadingDepthsInSpan(): the range sliced, heading lines rewritten.
  assert.strictEqual(out(commitRangeEdit(mk('# D\n\n## A\n\n[r]: http://u\n\n## P\n'), 3, 7, '### A\n\n[r]: http://u\n\n### P', { carriesGap: true })),
    '# D\n\n### A\n\n[r]: http://u\n\n### P\n', 'v3173 N2b: the heading-depth shape leaves one copy');
  // Unflagged text keeps the definition, whatever looks like a copy of it.
  const md = 'A.\n\n[r]: http://u\n\nP.\n';
  assert.strictEqual(out(commitRangeEdit(mk(md), 1, 5, '<!--\n\n[r]: http://u\n-->\n\nA.P.')), '<!--\n\n[r]: http://u\n-->\n\nA.P.\n\n[r]: http://u\n', 'v3173 N2b: a copy in an html comment is not the definition');
  assert.strictEqual(out(commitRangeEdit(mk(md), 1, 5, '$$\n\n[r]: http://u\n$$\n\nA.P.')), '$$\n\n[r]: http://u\n$$\n\nA.P.\n\n[r]: http://u\n', 'v3173 N2b: a copy in a $$ block is not the definition');
  assert.strictEqual(out(commitRangeEdit(mk('# D\n\nA.\n\n# H\n[r]: http://u\n\nP.\n'), 3, 8, 'P.\n\nA.\nx\n[r]: http://u')),
    '# D\n\nP.\n\nA.\nx\n[r]: http://u\n\n[r]: http://u\n', 'v3173 N2b: unflagged text has the definition appended');
  // The census: every `carriesGap:` in client.js, by enclosing function.
  const src = clientSource();
  // Final review I3: every site counts — `carriesGap:` with any spacing and a
  // shorthand `carriesGap,` / `carriesGap }` — and the count is pinned per
  // function, so a second site in an allowed function needs its row too.
  const sites = {};
  for (const hit of src.matchAll(/carriesGap\s*:|\bcarriesGap\s*[,}]/g)) {
    const head = src.slice(0, hit.index);
    const m = [...head.matchAll(/\n {2}(?:async )?function ([A-Za-z0-9_]+)\(/g)].pop();
    const fn = m ? m[1] : '?';
    sites[fn] = (sites[fn] || 0) + 1;
  }
  assert.deepStrictEqual(sites, {
    changeHeadingDepthsInSpan: 1, commitBlockMove: 1, commitRangeRemoval: 1, commitTypingThenStructure: 1,
    // serialize()'s two-end text (the lines between the ends sliced verbatim) and its commit
    moveDroppedText: 2,
    pullListItemUp: 2, retryPendingStructure: 1, tabSpanAcrossLists: 1,
  }, 'v3173 N2b: the callers allowed to say their text carries the gap (a new one needs its reason and a row here)');
  // v3174 D5 (R8): the same census for `replayedLines`, the per-line form of the
  // flag. Its one caller names the gaps it slices from `lines`; the other hits
  // are keepDefinitionLines()'s parameter and commitRangeEdit()'s pass-through.
  const replayed = {};
  for (const hit of src.matchAll(/replayedLines\s*:|\breplayedLines\s*[,}]/g)) {
    const head = src.slice(0, hit.index);
    const m = [...head.matchAll(/\n {2}(?:async )?function ([A-Za-z0-9_]+)\(/g)].pop();
    const fn = m ? m[1] : '?';
    replayed[fn] = (replayed[fn] || 0) + 1;
  }
  assert.deepStrictEqual(replayed, { moveSpanAcrossLists: 1 },
    'v3174 D5: the callers allowed to name the lines they replay (a new one needs its reason and a row here)');
  assert.strictEqual(src.split('opts && opts.replayedLines').length - 1, 1, 'v3174 D5: commitRangeEdit() hands the set to keepDefinitionLines() once');
}

// v3.18.0 T4 (design §5.3, PR-3): a list item's continuation paragraph is
// written with its own column, and the pure core refuses any write that would
// lose it. commitListParaRemoval() removes an emptied one: its lines and the
// blank run above, plus the blank run below only when it stood between an
// item and that item's deeper child (the exact inverse of the insert).
{
  const { buildBlockMap } = require('../lib/editor/blockmap.js');
  const mk = (src) => ({ lines: src.split('\n'), blocks: buildBlockMap(src).blocks, stack: new UndoStack() });
  const out = (r) => (r.op === null ? null : r.lines.join('\n'));
  const para = (st, text) => st.blocks.find((b) => b.listPara && st.lines[b.startLine - 1].trim() === text);
  const remove = (src, text) => {
    const st = mk(src);
    const rec = para(st, text);
    const i = st.blocks.indexOf(rec);
    return out(commitListParaRemoval(st, rec, st.blocks[i - 1] || null, st.blocks[i + 1] || null));
  };
  assert.strictEqual(remove('- one\n\n  P\n\n  - two\n  - three\n- four\n', 'P'), '- one\n  - two\n  - three\n- four\n',
    'v3180 T4: removing B12\'s P gives back the tight list it was inserted into');
  assert.strictEqual(remove('- parent\n  - c1\n\n  P\n\n  - c2\n- after\n', 'P'), '- parent\n  - c1\n  - c2\n- after\n',
    'v3180 T4: removing A10\'s P joins c1 and c2 into one list again');
  assert.strictEqual(remove('- a\n  - b\n\n  more\n- c\n', 'more'), '- a\n  - b\n- c\n',
    'v3180 T4: a trailing continuation goes with the blank line above it');
  assert.strictEqual(remove('- x\n\n- a\n\n  more\n\n- c\n', 'more'), '- x\n\n- a\n\n- c\n',
    'v3180 T4: in a loose list the item separator below stays');
  assert.strictEqual(remove('- one\n\n  P1\n\n  P2\n\n  - two\n', 'P2'), '- one\n\n  P1\n\n  - two\n',
    'v3180 T4: after another continuation, the blank run above goes and the one below stays');
  assert.strictEqual(remove('- one\n\n  P\n', 'P'), '- one\n', 'v3180 T4: at the end of the file');
  {
    const st = mk('- one\n\n  P\n\n  - two\n- four\n');
    const rec = para(st, 'P');
    const r = commitListParaRemoval(st, rec, st.blocks[0], st.blocks[2]);
    assert.deepStrictEqual([r.op.startLine, r.op.endLine, r.op.after], [2, 4, []], 'v3180 T4: one op over the blank lines and P');
    assert.deepStrictEqual(r.blocks.map((b) => [b.id, b.startLine]), [[0, 1], [1, 3], [2, 2], [3, 3]],
      'v3180 T4: the blocks after P move up by the lines removed');
    assert.strictEqual(st.stack.top(), r.op, 'v3180 T4: the op is on the stack');
  }
  // The write-layer guard (design §5.3): a write to a continuation whose
  // non-blank lines do not all start with its column writes nothing.
  {
    const src = '- one\n\n  P\n\n  - two\n';
    const errs = [];
    const orig = console.error;
    console.error = (m) => errs.push(String(m));
    try {
      const st = mk(src);
      const rec = para(st, 'P');
      const bad = commitEdit(st, rec.id, 'PZ');
      assert.deepStrictEqual([bad.op, bad.refused, bad.lines.join('\n')], [null, 'list-para-indent', src],
        'v3180 T4: commitEdit refuses an unindented write to a continuation');
      const split = commitSplit(st, rec.id, '  P1', 'P2');
      assert.deepStrictEqual([split.op, split.refused], [null, 'list-para-indent'], 'v3180 T4: commitSplit refuses a half without the column');
      assert.strictEqual(errs.length, 2, 'v3180 T4: each refusal is reported on the console');
      assert.strictEqual(st.stack.top(), null, 'v3180 T4: nothing was pushed');
      const good = commitEdit(st, rec.id, '  PZ');
      assert.strictEqual(out(good), '- one\n\n  PZ\n\n  - two\n', 'v3180 T4: a write at the column goes through');
      const two = commitSplit(mk(src), rec.id, '  P1', '  P2');
      assert.strictEqual(out(two), '- one\n\n  P1\n\n  P2\n\n  - two\n', 'v3180 T4: a split at the column goes through');
      // A top-level paragraph is not affected.
      const top = mk('A.\n\nB.\n');
      assert.strictEqual(out(commitEdit(top, 1, 'B2.')), 'A.\n\nB2.\n', 'v3180 T4: a plain paragraph has no column to keep');
    } finally {
      console.error = orig;
    }
  }
  // v3.18.0 T5 (controller addition 3): a range write that STARTS at a
  // continuation (every merge into one: Backspace / Delete joins, a typed
  // transient pulled up) is under the same guard — commitRangeEdit() itself
  // asks it, so a merge path that loses the column writes nothing. A range
  // that starts at an item (a list span re-serialized by list-md.js) is not
  // a write to the continuation's own text and is not asked.
  {
    const src = '- one\n\n  P1\n\n  P2\n\n  - two\n';
    const errs = [];
    const orig = console.error;
    console.error = (m) => errs.push(String(m));
    try {
      const st = mk(src);
      const p1 = para(st, 'P1');
      const p2 = para(st, 'P2');
      const bad = commitRangeEdit(st, p1.startLine, p2.endLine, 'P1P2');
      assert.deepStrictEqual([bad.op, bad.refused, bad.lines.join('\n')], [null, 'list-para-indent', src],
        'v3180 T5: commitRangeEdit refuses a merge into a continuation that loses its column');
      assert.strictEqual(errs.length, 1, 'v3180 T5: the refusal is reported on the console');
      assert.ok(/commitRangeEdit/.test(errs[0]), 'v3180 T5: the report names commitRangeEdit');
      assert.strictEqual(st.stack.top(), null, 'v3180 T5: nothing was pushed');
      const good = commitRangeEdit(mk(src), p1.startLine, p2.endLine, '  P1P2');
      assert.strictEqual(out(good), '- one\n\n  P1P2\n\n  - two\n', 'v3180 T5: a merge at the column goes through');
      const span = commitRangeEdit(mk(src), 1, 7, '- oneP1\n\n  P2\n\n  - two');
      assert.strictEqual(out(span), '- oneP1\n\n  P2\n\n  - two\n', 'v3180 T5: a list span from its first item is not asked');
      const line = commitRangeEdit(mk(src), p2.startLine, p2.startLine, '  P2\n- [ ] ');
      assert.strictEqual(out(line), '- one\n\n  P1\n\n  P2\n- [ ] \n\n  - two\n',
        'v3180 T5: only the first line is asked — P kept verbatim with an item line under it goes through (insertListLineAfter())');
    } finally {
      console.error = orig;
    }
  }
  // The census: a paragraph burst's text goes through burstCommitText(), the
  // one place that writes a continuation's column; no other call hands
  // surfaceCommitText() the burst's own block type.
  const src = clientSource();
  const sites = {};
  for (const hit of src.matchAll(/surfaceCommitText\([^)\n]*burst\.blockType/g)) {
    const head = src.slice(0, hit.index);
    const m = [...head.matchAll(/\n {2}(?:async )?function ([A-Za-z0-9_]+)\(/g)].pop();
    const fn = m ? m[1] : '?';
    sites[fn] = (sites[fn] || 0) + 1;
  }
  assert.deepStrictEqual(sites, { burstCommitText: 1 },
    'v3180 T4: only burstCommitText() hands surfaceCommitText() a burst\'s block type');
}

console.log('editor-client.test.js OK');
