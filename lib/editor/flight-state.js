'use strict';
// What is typed on the edit page while a write is out, in one place: how many writes
// are out, the keys held for them in order, and where each one goes. client.js and
// lib/editor/page/*.js read it from here; the code that holds and replays the keys is
// page/flight.js (docs/claude/editor-modules.md, "What is typed during a write").
// Pure: loads in node, no DOM (test/flight-state.test.js). A surface is a key to it,
// never looked into.
// Injected ahead of client.js as `window.md2docFlightState`; interpolated raw into a
// <script> tag, so it must never contain a closing script tag.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docFlightState = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  // There is no setter: a change is one of the named actions below, and a new kind of
  // change is a new action here with its test. The arrays are handed out as they are,
  // a new one after every change, and nobody may write in one; the tests freeze them
  // (test/tools/frozen-client.js).
  //
  // An entry is one held key, a run of text, a paste, a save: { kind, …, pos, hint }.
  // A tag is a place in a surface: { surface, blockId, cellIndex, anchor, focus, logAt }.
  //   pos    null: it goes on where the replay has got to. A tag: it goes there first.
  //   hint   the tag of where it was typed, should its run need a place after all.
  //   opens  a press that has not done its work yet (a field that opens, a block that is
  //          moved): `waits` until it has. What is behind it is typed where it leaves the
  //          caret, what is before it goes first. An entry like the others, so there is one order.
  //   turn   a press in a text that waits for the keys before it: the focus is not there yet.
  function create() {

    // ── the writes that are out ──
    let commits = 0;
    let replaying = false;    // an entry is being replayed: its own keydown is not held again
    let placing = false;      // the first entry's place is being given the focus

    // ── what is held ──
    let held = [];
    let pressed = false;      // a press moved the caret since: the next entry has a place

    // ── where it goes when the write is drawn ──
    //   drawnOver   the selection right before the latest render replaced the page
    //   fallback    a tag for entries with no place, when the render took the focus
    //               away and nobody put it anywhere
    //   waiting     tags of focus changes that wait for a write
    //   lineMap     the lines of the blocks the next render draws anew, by their ids
    //               before it: { ids, provisional, atLength?, staleBlocks? }
    let drawnOver = null;
    let fallback = null;
    let waiting = [];
    let lineMap = null;

    // ── what the replay did ──
    // surface -> [{ at, delta }], in replay order. An entry's offsets were taken in the
    // text its writer saw, which held none of these yet.
    const edits = new Map();

    function begins() { commits++; }
    // Answers whether none is out any more.
    function ends() { commits--; return commits === 0; }
    function replay(run) {
      replaying = true;
      try { return run(); } finally { replaying = false; }
    }

    function place(run) {
      placing = true;
      try { return run(); } finally { placing = false; }
    }

    // ── a press that has not done its work yet ──
    // One that a replayed key made comes before what was typed after that key; one that the
    // focus of the first entry's place made, right behind it.
    // `field`: it opens one, which has its own Escape.
    function opens(field) {
      const entry = { kind: 'focus', pos: null, hint: null, opens: true, waits: true, field: !!field };
      const at = replaying ? 0 : placing ? 1 : held.length;
      held = held.slice(0, at).concat([entry], held.slice(at));
      return entry;
    }
    // Its work is done. `tag`: where it left the caret, of use when something is still before it.
    function opened(entry, tag) {
      entry.waits = false;
      if (held[0] !== entry) entry.pos = tag;
    }
    const unopened = () => held.some((en) => en.waits);
    // Is what is typed now for a field a press opens, not for a text?
    function forField() {
      const at = held.filter((en) => en.pos || en.opens).pop();
      return !pressed && !!at && !!at.field;
    }
    // Was something typed behind it?
    function typedAfter(entry) {
      const at = held.indexOf(entry);
      return at !== -1 && at < held.length - 1;
    }

    // ── keys are held ──
    // `tagNow` answers the tag of the selection. Text goes on the end of text.
    function hold(entry, tagNow) {
      entry.pos = null;
      entry.hint = tagNow();
      if (pressed) {
        pressed = false;
        entry.pos = tagNow();
      }
      const last = held[held.length - 1];
      if (entry.kind === 'text' && !entry.pos && last && last.kind === 'text') {
        last.data += entry.data;
        return;
      }
      held = held.concat([entry]);
    }
    // One with its place already, or with none: a save, a press with no key after it.
    function add(entry) {
      const made = Object.assign({ pos: null, hint: null }, entry);
      held = held.concat([made]);
      return made;
    }
    // A selection made with nothing held is what `entry`, the only one, works on.
    function placeOnSelection(entry) {
      const h = entry.hint;
      if (!entry.pos && held.length === 1 && held[0] === entry && h && h.anchor !== null && h.anchor !== h.focus) {
        entry.pos = Object.assign({}, h);
      }
    }

    // ── a press ──
    function press() { pressed = true; }
    function takePress() {
      const was = pressed;
      pressed = false;
      return was;
    }
    // The run that opened the flight gets a place, before the selection moves away from
    // it: `tag`, or where its first key was typed.
    function pinFirst(tag) {
      const first = held[0];
      if (first && !first.pos && !first.opens) first.pos = tag || (first.hint ? Object.assign({}, first.hint) : null);
    }

    // The surface it was pinned in is gone and nothing says what became of it: it goes on
    // where the write leaves the caret, as if there had been no press.
    function unpinFirst() { if (held[0] && held[0].pos && !held[0].pos.surface) held[0].pos = null; }

    // ── they leave ──
    function take() {
      const first = held[0];
      held = held.slice(1);
      return first;
    }
    function putBack(entry) { held = [Object.assign({ pos: null, hint: null }, entry)].concat(held); }
    // The first is not replayed: its place passes to the one after it.
    function skip() {
      const first = take();
      if (first.pos && held.length && !held[0].pos) held[0].pos = first.pos;
    }
    // The first and what follows it, up to one with a place of its own.
    function dropRun() {
      let n = 0;
      while (n < held.length && !held[n].pos && !held[n].opens) n++;
      held = held.slice(n);
    }
    // What was typed behind the first, a press at work whose own place did not open. A save stays.
    function dropRunBehindFirst() {
      let n = 1;
      while (n < held.length && !held[n].pos && !held[n].opens && held[n].kind !== 'save') n++;
      const some = n > 1;
      held = held.slice(0, 1).concat(held.slice(n));
      return some;
    }
    function drop(entry) { held = held.filter((en) => en !== entry); forgetPress(); }
    // With nothing held and no write out the caret on the screen is the one meant: a press
    // remembered from before would take it back there at the next render.
    function forgetPress() { if (!held.length && !commits) pressed = false; }
    // Escape: all of it, and a press that waits for its key. Not a press at work: what is
    // typed next still waits for it.
    function dropAll() { held = held.filter((en) => en.waits); pressed = false; }
    // The screen they were typed over is not the document.
    function dropForStaleScreen() { held = held.filter((en) => en.waits); edits.clear(); fallback = null; }
    // Ctrl+Z: what `isTyping` names; the rest and the saves stay, and a dropped entry's
    // place passes to the next one kept of its run.
    function dropTyping(isTyping) {
      let carry = null;
      held = held.filter((en) => {
        if (en.kind === 'save' || en.opens) { carry = null; return true; }
        if (isTyping(en)) {
          if (en.pos) carry = en.pos;
          return false;
        }
        if (!en.pos && carry) en.pos = carry;
        carry = null;
        return true;
      });
    }
    // After a round of the replay: with nothing left, its measurements are of no use.
    function rested() {
      if (held.length) return;
      edits.clear();
      forgetPress();
      if (!commits) fallback = null;
    }

    // ── what the replay did to a surface ──
    function logEdit(surface, at, delta) {
      edits.set(surface, (edits.get(surface) || []).concat([{ at, delta }]));
    }
    function logLength(surface) {
      const log = surface ? edits.get(surface) : null;
      return log ? log.length : 0;
    }
    // The offset `o` of `tag` through the edits its surface had after the tag was taken:
    // each moves an offset at or past its `at` by its `delta`, never back over `at`.
    function mapped(tag, o) {
      if (o === null || o === undefined || !tag || !tag.surface) return o;
      return (edits.get(tag.surface) || []).slice(tag.logAt || 0)
        .reduce((at, m) => (at < m.at ? at : Math.max(m.at, at + m.delta)), o);
    }

    // ── a render ──
    function noteDrawnOver(sel) { drawnOver = sel; }
    function fallBackTo(tag) { fallback = tag; }
    function waitAt(tag) { waiting = waiting.concat([tag]); }
    function waited(tag) { waiting = waiting.filter((t) => t !== tag); }
    // Its surface was replaced: `point` gives each tag its new one, in the tag itself.
    function repoint(point) {
      held.forEach((en) => { if (en.pos) point(en.pos); if (en.hint) point(en.hint); });
      if (fallback) point(fallback);
      waiting.forEach(point);
    }

    function setLineMap(map) { lineMap = map; }
    // A write's own map beside one still waiting for its render, which is kept only while
    // the document has the number of lines it was made at. This write's entries win.
    function addLineMap(map, lineCount) {
      const prev = lineMap;
      if (!prev || prev.atLength === undefined || prev.atLength !== lineCount) { lineMap = map; return; }
      lineMap = { ids: Object.assign({}, prev.ids, map.ids),
        provisional: prev.provisional !== null && prev.provisional !== undefined ? prev.provisional : map.provisional };
    }
    // null: none, or one made before another write changed the number of lines.
    function takeLineMap(lineCount) {
      const map = lineMap;
      lineMap = null;
      return map && map.atLength !== undefined && map.atLength !== lineCount ? null : map;
    }

    return Object.freeze({
      get commits() { return commits; },
      get held() { return held; },
      // What is typed now waits: a write is out, or earlier keys are not replayed yet.
      // Not while a press is at work and no write is out: it has the page to itself then.
      get active() { return !replaying && (commits > 0 || (held.length > 0 && !unopened())); },
      // The same, and a press at work: what is typed is kept.
      get holds() { return !replaying && (commits > 0 || held.length > 0); },
      // What is typed now is kept for a press, wherever the focus is.
      get opening() { return !replaying && held.some((en) => en.opens || en.turn); },
      // Made by the replay itself.
      get nested() { return replaying || placing; },
      get forField() { return forField(); },
      get drawnOver() { return drawnOver; },
      get fallback() { return fallback; },
      begins, ends, replay, place, opens, opened, typedAfter,
      hold, add, placeOnSelection, press, takePress, pinFirst, unpinFirst,
      take, putBack, skip, dropRun, dropRunBehindFirst, drop, dropAll, dropForStaleScreen, dropTyping, rested,
      logEdit, logLength, mapped,
      noteDrawnOver, fallBackTo, waitAt, waited, repoint, setLineMap, addLineMap, takeLineMap,
    });
  }

  return { create };
});
