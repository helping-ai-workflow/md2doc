'use strict';
// lib/editor/flight-state.js: what is typed while a write is out, and the named
// actions that are the only way to change it. A surface is any object here.
const assert = require('assert');
const { create } = require('../lib/editor/flight-state.js');
const { freezeState } = require('./tools/frozen-client.js');

const A = { name: 'A' }, B = { name: 'B' };
const tag = (surface, at, more) => Object.assign({ surface, blockId: '1', cellIndex: null, anchor: at, focus: at, logAt: 0 }, more);
const text = (data) => ({ kind: 'text', data });
const key = (name) => ({ kind: 'key', key: name });
const typing = (en) => en.kind === 'text' || en.key === 'Enter';
const shown = (fs) => fs.held.map((en) => (en.data || en.key || en.kind) + (en.pos ? '@' + en.pos.surface.name + en.pos.anchor : ''));

// ── a flight: a write is out, or keys wait ────────────────────────────────
{
  const fs = create();
  assert.deepStrictEqual([fs.commits, fs.held, fs.active, fs.drawnOver, fs.fallback], [0, [], false, null, null]);
  fs.begins(); fs.begins();
  assert.strictEqual(fs.active, true);
  assert.strictEqual(fs.ends(), false, 'one is still out');
  fs.hold(text('a'), () => tag(A, 0));
  assert.strictEqual(fs.ends(), true, 'none is');
  assert.strictEqual(fs.active, true, 'the key still waits');
  assert.strictEqual(fs.replay(() => fs.active), false, 'its own replay is not held again');
  assert.throws(() => fs.replay(() => { throw new Error('x'); }), /x/);
  assert.strictEqual(fs.active, true, 'a replay that threw is over');
  assert.strictEqual(fs.take().data, 'a');
  assert.strictEqual(fs.active, false);
}

// ── a press at work is an entry: what is before it goes first, what is behind it waits ──
{
  const fs = create();
  fs.begins(); fs.hold(text('a'), () => tag(A, 0)); fs.ends();
  const press = fs.opens();
  assert.deepStrictEqual([fs.active, fs.holds, fs.opening, fs.typedAfter(press)], [false, true, true, false]);
  fs.hold(text('b'), () => null); fs.add({ kind: 'save' });
  assert.deepStrictEqual(shown(fs), ['a', 'focus', 'b', 'save']);
  assert.ok(fs.typedAfter(press));
  fs.opened(press, tag(B, 3));
  assert.deepStrictEqual([shown(fs), fs.active, fs.opening], [['a', 'focus@B3', 'b', 'save'], true, true], 'something was before it: it has its place');
  // One made by a replayed key, and one by the focus a place is given.
  fs.take();
  const own = fs.replay(() => { assert.ok(fs.nested && !fs.holds && !fs.opening); return fs.opens(); });
  assert.strictEqual(fs.held[0], own);
  fs.opened(own, tag(A, 1));
  assert.strictEqual(own.pos, null, 'the first goes on where the caret is');
  fs.take();
  const behind = fs.place(() => fs.opens());
  assert.strictEqual(fs.held[1], behind);
  fs.drop(behind);
  assert.strictEqual(fs.nested, false);
}
// Escape and Ctrl+Z take what was typed, not the press that waits, nor its order.
{
  const fs = create();
  const press = fs.opens();
  fs.hold(text('a'), () => null);
  fs.pinFirst(tag(A, 9));
  assert.strictEqual(press.pos, null, 'a press is no run to pin');
  fs.dropTyping(typing);
  assert.deepStrictEqual(shown(fs), ['focus']);
  fs.hold(text('b'), () => null); fs.dropAll();
  assert.deepStrictEqual(shown(fs), ['focus']);
  fs.hold(text('c'), () => null); fs.dropForStaleScreen();
  assert.deepStrictEqual(shown(fs), ['focus']);
  fs.dropRun();
  assert.deepStrictEqual(shown(fs), ['focus'], 'a run ends at a press');
}

// ── the first one's surface is gone ───────────────────────────────────────
{
  const fs = create();
  fs.unpinFirst();
  fs.hold(text('a'), () => tag(A, 1)); fs.pinFirst(tag(A, 1));
  fs.unpinFirst();
  assert.strictEqual(fs.held[0].pos.surface, A, 'found: it keeps its place');
  fs.repoint((pos) => { pos.surface = null; });
  fs.unpinFirst();
  assert.strictEqual(fs.held[0].pos, null, 'it goes on where the caret is');
}

// ── a press that opened nothing: what was typed for it ────────────────────
{
  const fs = create();
  const press = fs.opens();
  assert.strictEqual(fs.dropRunBehindFirst(), false, 'nothing typed');
  fs.hold(text('W'), () => tag(A, 1)); fs.add({ kind: 'save' });
  fs.press(); fs.hold(text('x'), () => tag(B, 2));
  assert.strictEqual(fs.dropRunBehindFirst(), true);
  assert.deepStrictEqual(fs.held.map((en) => en.kind), ['focus', 'save', 'text'], 'the save and what was typed at a press stay');
  assert.strictEqual(fs.held[0], press);
}

// ── nothing outside can write it ──────────────────────────────────────────
{
  const fs = create();
  assert.ok(Object.isFrozen(fs));
  for (const name of Object.keys(fs).concat('more')) assert.throws(() => { fs[name] = null; }, TypeError, name + ' has no setter');
  const root = { md2docFlightState: { create } };
  freezeState(root);
  const tested = root.md2docFlightState.create();
  assert.deepStrictEqual(Object.keys(tested), Object.keys(fs), 'every action is there');
  tested.hold(text('a'), () => tag(A, 0));
  assert.throws(() => tested.held.push(1), TypeError);
  assert.throws(() => { tested.held.length = 0; }, TypeError);
  tested.hold(text('b'), () => tag(A, 1)); tested.pinFirst(null); tested.take();
  assert.ok(!Object.isFrozen(A), 'a surface is not touched');
}

// ── keys in order: text runs together, a press gives the next one a place ──
{
  const fs = create();
  for (const c of 'ab') fs.hold(text(c), () => tag(A, 5));
  fs.hold(key('Enter'), () => tag(A, 5));
  fs.hold(text('c'), () => tag(A, 5));
  assert.deepStrictEqual(shown(fs), ['ab', 'Enter', 'c']);
  fs.press();
  fs.hold(text('d'), () => tag(B, 2));
  fs.hold(text('e'), () => tag(B, 2));
  assert.deepStrictEqual(shown(fs), ['ab', 'Enter', 'c', 'de@B2'], 'one press, one place');
  assert.strictEqual(fs.takePress(), false, 'the key took it');
  fs.press();
  assert.deepStrictEqual([fs.takePress(), fs.takePress()], [true, false]);
  fs.add({ kind: 'focus', pos: tag(A, 1) }); fs.add({ kind: 'save' });
  assert.deepStrictEqual(shown(fs).slice(-2), ['focus@A1', 'save']);
  assert.strictEqual(fs.held[5].pos, null);
}

// ── the run that opened the flight is pinned before the caret moves ───────
{
  const fs = create();
  fs.pinFirst(tag(A, 1));
  assert.deepStrictEqual(fs.held, [], 'nothing to pin');
  fs.hold(text('a'), () => tag(A, 5));
  fs.pinFirst(null);
  assert.deepStrictEqual(shown(fs), ['a@A5'], 'where it was typed');
  assert.notStrictEqual(fs.held[0].pos, fs.held[0].hint, 'a tag of its own');
  fs.pinFirst(tag(B, 9));
  assert.deepStrictEqual(shown(fs), ['a@A5'], 'once');
  const other = create();
  other.hold(text('a'), () => null);
  other.pinFirst(null);
  assert.strictEqual(other.held[0].pos, null, 'no place known');
  other.pinFirst(tag(B, 9));
  assert.deepStrictEqual(shown(other), ['a@B9']);
}

// ── a format command works on the selection it was given with ─────────────
{
  const range = () => tag(A, 2, { focus: 6 });
  const bold = { kind: 'format' };
  const fs = create();
  fs.hold(bold, range); fs.placeOnSelection(bold);
  assert.deepStrictEqual([bold.pos.anchor, bold.pos.focus], [2, 6]);
  const caret = { kind: 'format' };
  const bare = create();
  bare.hold(caret, () => tag(A, 2)); bare.placeOnSelection(caret);
  assert.strictEqual(caret.pos, null, 'a caret is no selection');
  const behind = { kind: 'format' };
  const more = create();
  more.hold(text('a'), range); more.hold(behind, range); more.placeOnSelection(behind);
  assert.strictEqual(behind.pos, null, 'behind other keys it is not where they leave the caret');
}

// ── they leave ────────────────────────────────────────────────────────────
{
  const fs = create();
  const box = Object.assign(key('Escape'), { rawBoxOnly: true });
  fs.press(); fs.hold(box, () => tag(A, 3)); fs.hold(text('x'), () => null);
  fs.skip();
  assert.deepStrictEqual(shown(fs), ['x@A3'], 'the place of the one skipped');
  fs.putBack({ kind: 'text', data: 'w' });
  assert.deepStrictEqual(shown(fs), ['w', 'x@A3']);
  fs.dropRun();
  assert.deepStrictEqual(shown(fs), ['x@A3'], 'up to one with a place');
  const enter = key('Enter');
  fs.hold(enter, () => null); fs.hold(text('y'), () => null);
  fs.drop(enter); fs.drop(enter);
  assert.deepStrictEqual(shown(fs), ['x@A3', 'y']);
  fs.press(); fs.dropAll();
  assert.deepStrictEqual([fs.held, fs.takePress()], [[], false]);
}
{ // Ctrl+Z takes the typing back, not the moves and the saves
  const fs = create();
  fs.press(); fs.hold(text('a'), () => tag(A, 1));
  fs.hold(key('ArrowDown'), () => null); fs.add({ kind: 'save' }); fs.hold(key('Enter'), () => null); fs.hold(key('Home'), () => null);
  fs.dropTyping(typing);
  assert.deepStrictEqual(shown(fs), ['ArrowDown@A1', 'save', 'Home'], 'the dropped place goes to the next one kept');
  fs.press(); fs.hold(text('b'), () => tag(B, 1)); fs.press(); fs.hold(key('End'), () => tag(A, 7));
  fs.dropTyping(typing);
  assert.deepStrictEqual(shown(fs), ['ArrowDown@A1', 'save', 'Home', 'End@A7'], 'one with its own keeps it');
}

// ── offsets through what the replay did ───────────────────────────────────
{
  const fs = create();
  fs.logEdit(A, 5, 1);
  const t = tag(A, 10, { logAt: fs.logLength(A) });
  fs.logEdit(A, 5, 3); fs.logEdit(A, 12, -4);
  assert.strictEqual(fs.mapped(t, 10), 12, 'only what came after the tag; a deletion never goes back over its place');
  assert.strictEqual(fs.mapped(tag(A, 0), 3), 3, 'in front of all of them');
  assert.strictEqual(fs.mapped(tag(B, 0), 3), 3);
  assert.deepStrictEqual([fs.mapped(t, null), fs.mapped(null, 4), fs.logLength(null), fs.logLength(B)], [null, 4, 0, 0]);
  fs.fallBackTo(tag(A, 0)); fs.begins(); fs.add({ kind: 'save' }); fs.rested();
  assert.strictEqual(fs.logLength(A), 3, 'something waits still');
  fs.take(); fs.rested();
  assert.deepStrictEqual([fs.logLength(A), fs.fallback === null], [0, false], 'a write is out: its render may need the fallback');
  fs.ends(); fs.rested();
  assert.strictEqual(fs.fallback, null);
  fs.logEdit(A, 0, 1); fs.fallBackTo(tag(A, 0)); fs.add({ kind: 'save' }); fs.dropForStaleScreen();
  assert.deepStrictEqual([fs.held, fs.logLength(A), fs.fallback], [[], 0, null]);
}

// ── a render replaced the surfaces ────────────────────────────────────────
{
  const fs = create();
  fs.press(); fs.hold(text('a'), () => tag(A, 1));
  fs.fallBackTo(tag(A, 2));
  const w = tag(A, 3), gone = tag(A, 4);
  fs.waitAt(gone); fs.waitAt(w); fs.waited(gone);
  const seen = [];
  fs.repoint((t) => { seen.push(t.anchor); t.surface = B; });
  assert.deepStrictEqual(seen, [1, 1, 2, 3], 'place, hint, fallback, waiting');
  assert.deepStrictEqual([shown(fs)[0], fs.fallback.surface, w.surface, gone.surface], ['a@B1', B, B, A]);
  const sel = { surface: A };
  fs.noteDrawnOver(sel);
  assert.strictEqual(fs.drawnOver, sel);
}

// ── the lines the next render draws anew ──────────────────────────────────
{
  const fs = create();
  assert.strictEqual(fs.takeLineMap(9), null);
  const m = { ids: { 1: 4 }, provisional: null };
  fs.setLineMap(m);
  assert.deepStrictEqual([fs.takeLineMap(9), fs.takeLineMap(9)], [m, null], 'once');
  fs.setLineMap({ ids: { 1: 4, 2: 5 }, provisional: 6, atLength: 9 });
  fs.addLineMap({ ids: { 2: 7 }, provisional: 8 }, 9);
  assert.deepStrictEqual(fs.takeLineMap(9), { ids: { 1: 4, 2: 7 }, provisional: 6 }, 'the newer entry wins, the waiting provisional stays');
  fs.setLineMap({ ids: { 1: 4 }, provisional: 6, atLength: 9 });
  fs.addLineMap(m, 10);
  assert.strictEqual(fs.takeLineMap(10), m, 'made at another length: replaced');
  fs.setLineMap({ ids: {}, provisional: 6, atLength: 9 });
  assert.strictEqual(fs.takeLineMap(10), null, 'and not trusted');
}

// ── whose the next key is, and a press nobody typed after ─────────────────
{
  const fs = create();
  const A = { id: 'A' };
  const f = fs.opens(true);
  assert.deepStrictEqual([fs.forField, fs.opening], [true, true], 'a field opens');
  fs.press();
  assert.strictEqual(fs.forField, false, 'a text was pressed since');
  fs.drop(f);
  assert.strictEqual(fs.takePress(), false, 'nothing held, nothing out: no press is remembered');
  fs.begins(); fs.press(); fs.rested();
  assert.strictEqual(fs.takePress(), true, 'a write is out: it is');
  fs.press(); fs.ends(); fs.rested();
  assert.strictEqual(fs.takePress(), false);
  fs.opens();
  assert.strictEqual(fs.forField, false, 'an action on a block');
  fs.dropRun(); fs.take();
  fs.add({ kind: 'focus', turn: true, pos: { surface: A } });
  assert.deepStrictEqual([fs.opening, fs.forField], [true, false], 'a text that waits for its turn');
}

console.log('flight-state.test.js OK');
