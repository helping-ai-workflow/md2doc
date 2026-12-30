'use strict';
// The second half of list-random.js: lists written in every way an author writes them
// (set in by tabs, wide markers, `-` `*` `+` `1.` `1)`, numbers that grow a digit, loose
// and tight, code and paragraphs in an item, a fence that is never closed), and edits that
// move things: ⠿ dragged into every gap, Ctrl+Shift+↑/↓, a selection. After each edit:
// - typing changes the line typed in and no other byte;
// - an item nobody touched is on the lines it had, byte for byte, unless its depth, its
//   parent or a number's width above it changed; then its text and its code are the same;
// - code is in the item it was in, with the same lines;
// - the draft of the page says what the save then writes, and the page shows the file;
// - one Ctrl+Z takes it back, and all of them lead to the file as it was.
const { buildBlockMap } = require('../../lib/editor/blockmap.js');

const F = '```';
const sp = (n) => ' '.repeat(n);

// The document of `seed`, and what is in it: { md, words }.
function makeWritten(seed, random) {
  for (let nth = 0; nth < 40; nth++) {
    const doc = write(random(seed * 40 + nth + 1));
    if (!doc) continue;
    const { items } = read(doc.md);
    if (doc.want.every((w) => items[w.word] && items[w.word].length === 1 && items[w.word][0].parent === w.parent &&
      JSON.stringify(items[w.word][0].code) === JSON.stringify(w.code) && JSON.stringify(items[w.word][0].paras) === JSON.stringify(w.paras))) return doc.md;
  }
  throw new Error('list-written: no document for seed ' + seed);
}
function write(r) {
  let n = 0;
  const want = [];
  const out = [];
  const tabs = r.chance(0.35);
  const list = (depth, lead, parent) => {
    const ol = r.chance(0.35);
    let no = ol ? r.pick([1, 1, 1, 3, 8, 9, 9, tabs ? 8 : 98]) : 0;
    const same = ol && r.chance(0.15);
    const mark = ol ? r.pick(['.', '.', ')']) : r.pick(['-', '-', '*', '+']);
    const pad = tabs ? r.pick([' ', ' ', '\t']) : r.pick([' ', ' ', '  ', '   ', '    ']);
    const task = !ol && r.chance(0.12);
    const loose = r.chance(0.2);
    const count = depth ? 1 + r.int(2) : 3 + r.int(2);
    for (let i = 0; i < count; i++) {
      const word = 'item' + (++n);
      const m = ol ? (no + mark) : mark;
      if (!same) no++;
      const col = tabs ? lead + '\t' : lead + sp(m.length + pad.length);
      if (i && loose) out.push('');
      out.push(lead + m + pad + (task ? r.pick(['[ ] ', '[x] ', '[x]  ', '[ ]\t']) : '') + word + r.pick(['', '', ' ~5px', ' `c` d', ' __b__ _i_ e', '\n' + col + 'wrapped']));
      const it = { word, parent, code: [], paras: [] };
      want.push(it);
      if (r.chance(0.35)) {
        const w = 'held' + (++n);
        const open = r.chance(0.18);
        if (r.chance(0.25) && !open) { out.push('', col + sp(4) + w, col + sp(6) + 'in'); it.code.push(w + '\n  in'); it.shut = true; }
        else {
          const lines = [F + r.pick(['', 'js']), w, ...(r.chance(0.4) ? ['', '  deep  '] : []), ...(open ? [] : [F])];
          if (r.chance(0.5)) out.push('');
          out.push(...lines.map((l) => (l ? col + l : '')));
          it.code.push(lines.join('\n'));
          if (open) continue;
        }
      }
      if (r.chance(0.2)) {
        const w = 'para' + (++n);
        out.push(...(it.code.length && !it.shut && r.chance(0.5) ? [] : ['']), col + w);
        it.paras.push(w);
      }
      if (depth < 2 && r.chance(depth ? 0.25 : 0.45)) {
        if (it.paras.length || it.shut) out.push('');
        list(depth + 1, col, word);
      }
      delete it.shut;
    }
  };
  list(0, '', null);
  return { md: '# D\n\nIntro.\n\n' + out.join('\n') + '\n\nOmega.\n', want: want.map(({ word, parent, code, paras }) => ({ word, parent, code, paras })) };
}

// What the edit page reads in `md`: for each item, by its word, its lines, its parent, its code, its paragraphs.
function read(md) {
  const lines = md.split('\n');
  const { blocks } = buildBlockMap(md);
  const items = {};
  const open = [];
  const order = [];
  const colOf = (l) => { let c = 0; for (const ch of /^[ \t]*/.exec(l)[0]) c = ch === '\t' ? c + 4 - (c % 4) : c + 1; return c; };
  const dedented = (ls) => {
    const base = colOf(ls[0]);
    return ls.map((l) => (/\S/.test(l) ? sp(Math.max(0, colOf(l) - base)) + l.replace(/^[ \t]*/, '') : '')).join('\n');
  };
  blocks.forEach((b) => {
    const raw = lines.slice(b.startLine - 1, b.endLine);
    if (b.type === 'li') {
      open.length = Math.min(open.length, b.indent);
      const word = (/\b(item\d+|New\w+)/.exec(raw.join('\n').replace(/\u200b/g, '')) || [])[1] || '';
      const it = { word, raw, line: b.startLine, depth: b.indent, parent: open.length ? open[open.length - 1].word : null, code: [], paras: [], no: (/^[ \t]*(\d+)/.exec(raw[0]) || [])[1] || '' };
      open.push(it);
      order.push(it);
      (items[word] = items[word] || []).push(it);
      return;
    }
    if (!b.listPara) { open.length = 0; return; }
    const own = open[b.indent - 1];
    if (!own) return;
    open.length = b.indent;
    if (b.held) own.code.push(dedented(raw)); else own.paras.push(raw.map((l) => l.trim()).join('\n'));
  });
  return { items, order, blocks };
}

const textOf = (it) => it.raw.join('\n').replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/, '').replace(/\n[ \t]+/g, '\n').replace(/\u200b/g, '');
const numberless = (raw) => raw.join('\n').replace(/^([ \t]*)\d+/, '$1#');

// `touched`: the words the edit is about; `gone`: the words it takes away.
function wrongWritten(before, after, { edit, touched, gone, copied }) {
  const was = read(before);
  const is = read(after);
  const loose = /^(?:enter|shift tab|drop|delete)/.test(edit); // a neighbour may get another parent
  for (const it of was.order) {
    if (!it.word) continue; // empty items: which is which is not known
    const now = is.items[it.word] || [];
    if (gone.includes(it.word)) { if (now.length && was.items[it.word].length === 1) return it.word + ' was deleted, and is still there'; continue; }
    const n = was.items[it.word].length;
    if (now.length !== n + copied.filter((w) => w === it.word).length) return it.word + ' is there ' + now.length + ' times';
    if (n > 1) continue; // copied before: which is which is not known
    for (const x of now) {
      if (textOf(x) !== textOf(it)) return 'the text of ' + it.word + ' changed: ' + JSON.stringify(x.raw);
      // Enter at the end of an item takes what it holds to the new one.
      const enter = /^enter/.test(edit) && touched.includes(it.word);
      const heir = enter ? (is.order[is.order.indexOf(x) + 1] || x) : x;
      const code = enter ? x.code.concat(heir === x ? [] : heir.code) : x.code;
      const stray = /tab|enter|delete|drop/.test(edit); // text below an item's child items is of the item above it then
      const lost = it.code.filter((c) => !code.includes(c));
      const more = code.filter((c) => !it.code.includes(c));
      if (copied.includes(it.word) && x !== now[0] && !more.length) continue; // one item copied: what stands below its child items stays
      if (lost.length || more.length) return 'the code of ' + it.word + ' is not what it was: ' + JSON.stringify(it.code) + ' is now ' + JSON.stringify(code);
      if (copied.includes(it.word) && !x.paras.length) continue; // the copy of one item is without its paragraphs
      if ((!stray || (/^tab/.test(edit) && touched.includes(it.word))) && JSON.stringify(x.paras) !== JSON.stringify(it.paras)) return 'the paragraphs of ' + it.word + ' are not what they were';
      if (x.depth === 0 && it.depth !== 0 && /^[ \t]/.test(x.raw[0])) return it.word + ' came out to the top and is still set in';
      if (touched.includes(it.word)) continue;
      const stayed = !loose && !touched.includes(it.parent) && !gone.includes(it.parent);
      if (stayed && x.depth !== it.depth) return it.word + ' is at another depth';
      if (stayed && x.parent !== it.parent) return it.word + ' is in another item';
      if (x.depth !== it.depth || x.parent !== it.parent) continue;
      // Every item around it on the lines it had, but for a number of the same width?
      let moved = false;
      for (let a = it, b = x; a && !moved;) {
        moved = a.no.length !== b.no.length || (a !== it && touched.includes(a.word));
        const pa = a.parent; const pb = b.parent;
        if (pa !== pb || (pa !== null && was.items[pa].length > 1)) moved = true;
        a = pa === null ? null : was.items[pa][0];
        b = pb === null ? null : is.items[pb][0];
        if (!b) break;
      }
      // Below another block than it was, a list at the top cannot stand set in.
      if (it.depth === 0 && (was.order[was.order.indexOf(it) - 1] || {}).word !== (is.order[is.order.indexOf(x) - 1] || {}).word) continue;
      if (!moved && numberless(x.raw) !== numberless(it.raw)) return 'an item nobody touched changed: ' + JSON.stringify(it.raw) + ' is now ' + JSON.stringify(x.raw);
    }
  }
  const paras = (md) => (md.match(/\b(?:para\d+|Intro|Omega)\b/g) || []).sort().join();
  if (!gone.length && !copied.length && paras(before) !== paras(after)) return 'a paragraph is gone, or there twice';
  return null;
}

const EDITS = ['type', 'type', 'enter', 'enter tab', 'tab', 'shift tab', 'up', 'down', 'drag', 'drag', 'drag', 'drop', 'copy', 'delete',
  'tab selection', 'up selection', 'down selection', 'drag selection', 'copy selection', 'delete selection'];
const KEY = { tab: 'Tab', 'shift tab': 'Shift+Tab', up: 'Control+Shift+ArrowUp', down: 'Control+Shift+ArrowDown', copy: 'Control+d', delete: 'Delete' };

// `hand` is handOf() of list-random.js.
async function runWritten(hand, seed, steps, random) {
  const r = random(seed + 104729);
  const first = makeWritten(seed, random);
  let now = first;
  const log = [];
  await hand.draft(now);
  const fail = (what, after) => { throw new Error('written seed ' + seed + ', ' + log.join(', then ') + ': ' + what + '\n--- before\n' + now + '\n--- after\n' + after); };
  for (let i = 0; i < steps; i++) {
    const { order, blocks } = read(now);
    const words = order.map((x) => x.word).filter((w, k, all) => /^item/.test(w) && all.indexOf(w) === k && all.lastIndexOf(w) === k);
    if (words.length < 2 || order.length > 16) break;
    const word = r.pick(words);
    let edit = r.pick(EDITS);
    const at = words.indexOf(word);
    const to = words[Math.min(words.length - 1, at + 1 + r.int(2))];
    if (to === word) edit = edit.replace(' selection', '');
    if (edit === 'delete') edit = 'copy';
    const typed = 'New' + seed + 'x' + i;
    let touched = [word];
    let picked = [word];
    await hand.dismiss();
    let place = '';
    const kids = (w) => order.slice(order.findIndex((x) => x.word === w) + 1);
    const under = (w) => { const d = order.find((x) => x.word === w).depth; const out = [w]; for (const x of kids(w)) { if (x.depth <= d) break; out.push(x.word); } return out; };
    if (/selection$/.test(edit)) {
      const a = order.findIndex((x) => x.word === word);
      const b = order.findIndex((x) => x.word === to);
      // Now and then the code or the paragraph the last one holds is the end of it.
      const end = r.chance(0.5) ? r.pick([].concat(order[b].code, order[b].paras).map((c) => /(?:held|para)\d+/.exec(c)[0]).concat(to)) : to;
      place = ' to ' + end;
      // (Below its child items, what it holds takes them into the selection.)
      const till = now.split('\n').findIndex((l) => new RegExp('\\b' + end + '(?!\\d)').test(l)) + 1;
      touched = order.slice(a).filter((x) => x.line <= till).map((x) => x.word);
      picked = touched;
      await hand.select(word, end);
    } else if (edit !== 'drop') { await hand.click(word); await hand.put(word); }
    const kind = edit.replace(' selection', '');
    if (/^(?:drag|drop)$/.test(kind)) {
      const from = edit === 'drop' ? r.pick(['Omega', 'Intro']) : word;
      if (edit === 'drop') touched = [from];
      const marks = blocks.map((b) => (/\b(?:item|held|para|Omega|Intro)\d*/.exec(now.split('\n').slice(b.startLine - 1, b.endLine).join('\n')) || [])[0]).filter((w) => w && !touched.includes(w));
      if (!marks.length) continue;
      const dest = r.pick(marks);
      const half = r.pick(['top', 'bottom']);
      place += ' of ' + from + ' to the ' + half + ' of ' + dest;
      log.push(edit + place);
      await hand.drag(from, dest, half);
    } else {
      log.push(edit + ' at ' + word + place);
      if (kind === 'enter') { await hand.key('Enter'); if (!(await hand.notice())) await hand.type(typed); } else if (kind === 'enter tab') { await hand.key('Enter'); await hand.key('Tab'); } else if (kind === 'type') await hand.type(typed);
      else await hand.key(KEY[kind]);
    }
    run.count.edits++;
    if (!/^(?:type|drop|enter)/.test(kind)) touched = [...new Set([].concat(...touched.map(under)))];
    const said = await hand.notice();
    if (said) run.count.refused++;
    const draft = await hand.draft(now);
    const after = await hand.save();
    if (draft !== after) fail('the draft is not what the save wrote:\n' + draft, after);
    if (said && after !== now) fail('refused (' + said + '), and the file changed all the same', after);
    if (after !== now) {
      if (kind === 'type') {
        const it = order.find((x) => x.word === word);
        const lines = now.split('\n');
        const last = now.split('\n').findIndex((l) => l === it.raw[0]) + it.raw.length - 1;
        lines[last] += typed;
        if (lines.join('\n') !== after) fail('typing changed more than the line typed in', after);
      } else {
        const gone = kind === 'delete' ? picked : [];
        const copied = kind === 'copy' ? picked : [];
        const bad = wrongWritten(now, after, { edit, touched, gone, copied });
        if (bad) fail(bad, after);
        if (kind === 'enter' && !after.includes(typed)) fail('what was typed is not in the file', after);
      }
      const page = await hand.page();
      const file = buildBlockMap(after).blocks.map((b) => [b.type, b.startLine, b.endLine].join(' ')).join('\n');
      if (page !== file) fail('the page and the file are not the same blocks:\n' + page + '\n--- file\n' + file, after);
      if (!/^enter/.test(kind)) {
        await hand.key('Control+z');
        const undone = await hand.save();
        if (undone !== now) fail('one Ctrl+Z does not take it back', undone);
        await hand.key('Control+y');
        const again = await hand.save();
        if (again !== after) fail('Ctrl+Y does not bring it again:\n' + after, again);
      }
    } else if (!said && /^(?:copy|delete|enter|type)$/.test(kind)) fail('nothing happened, and nothing said so', after);
    now = after;
  }
  for (let k = 0; k < 40 && now !== first; k++) { await hand.key('Control+z'); now = await hand.save(); }
  if (now !== first) fail('undo does not lead back to the file as it was:\n' + first, now);
}
const run = { count: { edits: 0, refused: 0 } };

module.exports = { makeWritten, runWritten, read, wrongWritten, count: run.count };
