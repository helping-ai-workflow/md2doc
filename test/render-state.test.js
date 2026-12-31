'use strict';
// lib/editor/render-state.js: what the edit page knows about its own drawing,
// and the named actions that are the only way to change it.
const assert = require('assert');
const { create } = require('../lib/editor/render-state.js');
const { freezeState } = require('./tools/frozen-client.js');

const opened = () => ({ lines: ['# T', '', 'one'], parts: ['<h1>', '<p>'], unclosed: false });
const text = 'T0';
// A render asked for and put on the page, as client.js does it.
const draw = (rs, content, depth) => {
  const seq = rs.request();
  rs.answered();
  rs.drawParts([content]);
  rs.landed({ lines: [content], unclosed: false, depth: depth || 0 });
  rs.shown(content, seq);
  return seq;
};

// ── the page as it was opened counts as a render ──────────────────────────
{
  const sent = opened();
  const rs = create(sent);
  assert.strictEqual(rs.drawnParts, sent.parts);
  assert.strictEqual(rs.partsAreSeeded, true, 'read back from the page: not for patchmap()');
  assert.strictEqual(rs.drawnLines, sent.lines);
  assert.strictEqual(rs.drawnContent, '# T\n\none');
  assert.strictEqual(rs.drawnUnclosed, false);
  assert.strictEqual(create(Object.assign(opened(), { unclosed: true })).drawnUnclosed, true);
  assert.deepStrictEqual([rs.askedSeq, rs.inFlight, rs.base], [0, 0, null]);
  assert.deepStrictEqual([rs.reconciling, rs.reconcilePromise, rs.reconcileOwed, rs.reconcileEpoch, rs.carry], [false, null, false, 0, null]);
  assert.strictEqual(rs.blocksCommits, false);
  assert.strictEqual(rs.mayDiffer('# T\n\none'), false);
  assert.strictEqual(rs.mayDiffer('# T\n\ntwo'), true);
}

// ── nothing outside can write it ──────────────────────────────────────────
{
  const rs = create(opened());
  assert.ok(Object.isFrozen(rs));
  for (const name of Object.keys(rs).concat('more')) {
    assert.throws(() => { rs[name] = null; }, TypeError, name + ' has no setter');
  }
}

// ── the arrays as the browser tests get them: frozen (test/tools/frozen-client.js) ──
{
  const root = { md2docRenderState: { create } };
  freezeState(root);
  const rs = root.md2docRenderState.create(opened());
  assert.deepStrictEqual(Object.keys(rs), Object.keys(create(opened())), 'every action is there');
  const everyWrite = (what) => {
    assert.throws(() => { rs.drawnParts[0] = 'x'; }, TypeError, 'a part set, ' + what);
    assert.throws(() => { const { drawnParts: p } = rs; p.push('x'); }, TypeError, 'a part pushed, ' + what);
    assert.throws(() => { rs.drawnLines.length = 0; }, TypeError, 'the lines cut, ' + what);
  };
  everyWrite('at the open');
  rs.drawParts(['a', 'b']);
  rs.landed({ lines: ['a'], unclosed: false, depth: 0 });
  everyWrite('after a render');
  rs.setPart(0, 'c');
  assert.deepStrictEqual(rs.drawnParts, ['c', 'b'], 'the action still works');
  everyWrite('after setPart()');
  rs.adoptBase(1, () => ({ parts: ['a'], blocks: [{ id: 0 }] }));
  assert.throws(() => { rs.base.r.blocks[0].id = 1; }, TypeError);
  const typing = { surface: {} };
  rs.keepCarry(typing);
  rs.captureAtDraw(typing);
  assert.ok(!Object.isFrozen(rs.carry) && !Object.isFrozen(rs.takeCapture()), 'what holds nodes of the page is not');
}

// ── requests: numbered, and counted until answered ────────────────────────
{
  const rs = create(opened());
  assert.strictEqual(rs.request(), 1);
  assert.strictEqual(rs.request(), 2);
  assert.deepStrictEqual([rs.askedSeq, rs.inFlight], [2, 2]);
  rs.answered();
  assert.deepStrictEqual([rs.askedSeq, rs.inFlight], [2, 1], 'an answer takes no number back');
  rs.answered();
  assert.strictEqual(rs.inFlight, 0);
}

// ── the base of the next request: the newest answer, whatever order they land in ──
{
  const rs = create(opened());
  let copies = 0;
  const copy = (name) => () => { copies++; return name; };
  rs.adoptBase(5, copy('five'));
  assert.deepStrictEqual(rs.base, { render: 5, r: 'five' });
  const five = rs.base;
  rs.adoptBase(4, copy('four'));
  rs.adoptBase(5, copy('five again'));
  assert.strictEqual(rs.base, five, 'an older answer, or the same, does not replace it');
  assert.strictEqual(copies, 1, 'and is not copied');
  rs.adoptBase(6, copy('six'));
  assert.strictEqual(rs.base.r, 'six');
  rs.forgetBase();
  assert.strictEqual(rs.base, null);
  rs.adoptBase(2, copy('two'));
  assert.strictEqual(rs.base.render, 2, 'after forgetBase() any answer will do');
}

// ── the parts: drawn, put back when drawing them threw, one replaced ──────
{
  const rs = create(opened());
  const seeded = rs.drawnParts;
  const next = ['<h1>a', '<p>b', '<p>c'];
  const before = rs.drawParts(next);
  assert.strictEqual(rs.drawnParts, next);
  assert.strictEqual(rs.partsAreSeeded, false, 'the server\'s own strings now');
  rs.undrawParts(before);
  assert.strictEqual(rs.drawnParts, seeded);
  assert.strictEqual(rs.partsAreSeeded, true, 'what the parts are goes back with them');

  rs.setPart(1, '<p>new');
  assert.deepStrictEqual(rs.drawnParts, ['<h1>', '<p>new']);
  assert.strictEqual(rs.partsAreSeeded, true, 'one part from the server does not make the others so');
  assert.deepStrictEqual(seeded, ['<h1>', '<p>'], 'a new array: the one handed out before is as it was');
  rs.drawParts(next);
  rs.setPart(0, 'x');
  assert.strictEqual(rs.partsAreSeeded, false);
  assert.strictEqual(next[0], '<h1>a');
}

// ── landed() and shown() are two moments ──────────────────────────────────
{
  const rs = create(opened());
  const old = rs.request();
  const seq = rs.request();
  rs.dropped(old, 'x', true);
  rs.landed({ lines: ['b'], unclosed: true, depth: 3 });
  assert.deepStrictEqual(rs.drawnLines, ['b']);
  assert.strictEqual(rs.drawnUnclosed, true);
  assert.strictEqual(rs.drawnContent, '# T\n\none', 'until shown(), the text on the screen is the one before');
  assert.strictEqual(rs.isStale(old), false);
  rs.shown('b', seq);
  assert.strictEqual(rs.drawnContent, 'b');
  assert.strictEqual(rs.isStale(old), true);
  assert.strictEqual(rs.isStale(seq), false, 'the render on the screen is not older than itself');
  assert.strictEqual(rs.mayDiffer('b'), false, 'what was dropped before it is owed nothing');
}

// ── a dropped answer ──────────────────────────────────────────────────────
{
  const rs = create(opened());
  draw(rs, text);
  const seq = rs.request();
  rs.answered();
  rs.dropped(seq, 'T1', false);
  assert.strictEqual(rs.mayDiffer(text), true, 'its gesture may have changed the page itself');
  assert.strictEqual(rs.mayRollBack('T1', 9), false, 'it was no failure: nothing to take back');
  draw(rs, text);
  assert.strictEqual(rs.mayDiffer(text), false, 'the next landing settles it');
}
// One that comes back after a newer render landed changed nothing on the screen.
{
  const rs = create(opened());
  const slow = rs.request();
  draw(rs, text);
  rs.answered();
  assert.strictEqual(rs.isStale(slow), true);
  rs.dropped(slow, 'T-late', true);
  assert.strictEqual(rs.mayDiffer(text), false);
  assert.strictEqual(rs.mayRollBack('T-late', 9), false);
}
// The render on the screen itself, asked about again.
{
  const rs = create(opened());
  const seq = draw(rs, text);
  rs.dropped(seq, text, true);
  assert.strictEqual(rs.mayDiffer(text), false);
}

// ── a failure that was dropped: which steps may be taken back ─────────────
{
  const rs = create(opened());
  draw(rs, text, 2);
  const failed = rs.request();
  rs.answered();
  rs.dropped(failed, 'T3', true);
  assert.strictEqual(rs.mayRollBack('T3', 3), true);
  assert.strictEqual(rs.mayRollBack('T3', 2), false, 'no step below the one that landed');
  assert.strictEqual(rs.mayRollBack('T4', 4), false, 'not a text that failed');
  rs.landed({ lines: [], unclosed: false, depth: 3 });
  assert.strictEqual(rs.mayRollBack('T3', 4), false, 'a landing decides for what failed before it');
}

// ── the redraw: out, landed ───────────────────────────────────────────────
{
  const rs = create(opened());
  assert.strictEqual(rs.takeReconcileMark(), false, 'an ordinary request');
  rs.reconcileStarts();
  assert.strictEqual(rs.reconciling, true, 'before there is a promise');
  assert.strictEqual(rs.reconcilePromise, null);
  assert.strictEqual(rs.blocksCommits, false);
  assert.strictEqual(rs.takeReconcileMark(), true, 'its request, asked for in that stretch');
  assert.strictEqual(rs.takeReconcileMark(), false, 'and only that one');
  const p = Promise.resolve(true);
  assert.strictEqual(rs.reconcileRuns(p), p);
  assert.strictEqual(rs.reconcilePromise, p);
  assert.strictEqual(rs.blocksCommits, true);
  const cap = { raw: 1 };
  rs.captureAtDraw(cap);
  rs.reconcileSettled();
  assert.deepStrictEqual([rs.reconciling, rs.reconcilePromise, rs.blocksCommits], [false, null, false]);
  assert.strictEqual(rs.reconcileEpoch, 0, 'an answer is not a landing');
  assert.strictEqual(rs.takeCapture(), cap);
  assert.strictEqual(rs.takeCapture(), null, 'taken once');
  rs.reconcileDrew();
  assert.strictEqual(rs.reconcileEpoch, 1);
}
// Failed: owed, and what was typed waits for the one that lands.
{
  const rs = create(opened());
  const typing = { html: 'x' };
  rs.reconcileStarts();
  rs.reconcileRuns(Promise.resolve(false));
  rs.reconcileSettled();
  rs.reconcileFailed();
  rs.keepCarry(typing);
  assert.deepStrictEqual([rs.reconcileOwed, rs.blocksCommits, rs.reconcileEpoch], [true, true, 0]);
  draw(rs, text);
  assert.strictEqual(rs.reconcileOwed, true, 'only a redraw pays for it');
  rs.reconcileStarts();
  assert.strictEqual(rs.reconcileOwed, true, 'still owed while the next one is out');
  rs.reconcileRuns(Promise.resolve(true));
  rs.reconcileSettled();
  assert.strictEqual(rs.blocksCommits, true, 'and until it is known to have drawn');
  rs.reconcileDrew();
  assert.deepStrictEqual([rs.reconcileOwed, rs.blocksCommits, rs.reconcileEpoch], [false, false, 1]);
  assert.strictEqual(rs.carry, typing);
  rs.dropCarry();
  assert.strictEqual(rs.carry, null);
}
// Dropped for a newer render: neither, so nothing is owed and nothing landed.
{
  const rs = create(opened());
  rs.reconcileStarts();
  rs.takeReconcileMark();
  rs.reconcileRuns(Promise.resolve('superseded'));
  rs.reconcileSettled();
  assert.deepStrictEqual([rs.reconciling, rs.blocksCommits, rs.reconcileEpoch], [false, false, 0]);
}

console.log('render state OK');
