'use strict';
// Random lists and random edits of them, from a fixed seed. Every item and every
// thing an item holds carries a word of its own, so after each edit the file can
// be asked: is what nobody touched still there, byte for byte, in the item that
// held it? An edit may also be refused, with the notice, and then change nothing.
//   test/editor-click.test.js runs the seeds of the suite;
//   node test/tools/list-random.js [first seed] [how many] [engine] runs others.
const { marked } = require('marked');
require('../../lib/task-items.js');

const F = '```';
// What an item can hold, by the word that marks it.
const HELD = {
  fence: (w) => [F + 'js', 'let ' + w + ' = 1;', '', '  deep();', F],
  table: (w) => ['| ' + w + ' | b |', '|---|---|', '| 1 | 2 |'],
  quote: (w) => ['> ' + w, '> more ' + w],
  callout: (w) => ['> [!NOTE]', '> ' + w],
  math: (w) => ['$$', '\\text{' + w + '}', '$$'],
  div: (w) => ['<div>' + w + '</div>'],
  details: (w) => ['<details>', '<summary>' + w + '</summary>', 'in ' + w, '</details>'],
  heading: (w) => ['### ' + w],
  rule: (w) => ['***', '<!-- ' + w + ' -->'],
  mermaid: (w) => [F + 'mermaid', 'graph TD', '  ' + w + ' --> b', F],
  def: (w) => ['[' + w + ']: http://x.y/' + w],
  note: (w) => ['[^' + w + ']: note ' + w],
  para: (w) => ['Text ' + w + ' ~5px and *it*.'],
};

function random(seed) {
  let s = (seed * 2654435761) >>> 0 || 1;
  const next = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  const r = { chance: (p) => next() < p, int: (n) => Math.floor(next() * n) };
  r.pick = (list) => list[r.int(list.length)];
  for (let i = 0; i < 8; i++) next();
  return r;
}

function makeDoc(seed) {
  const r = random(seed);
  let n = 0;
  const kinds = Object.keys(HELD);
  const list = (depth, pre) => {
    const out = [];
    const type = r.pick(['- ', '- ', '* ', '1. ', '- [ ] ']);
    const loose = r.chance(0.15);
    const count = depth ? 1 + r.int(2) : 3 + r.int(2);
    for (let i = 0; i < count; i++) {
      const bullet = type === '1. ' ? (i + 1) + '. ' : type.slice(0, 2);
      const box = type === '- [ ] ' ? r.pick(['[ ] ', '[x] ']) : '';
      const col = pre + ' '.repeat(bullet.length);
      const word = 'item' + (++n);
      const put = (lines) => lines.forEach((l) => out.push(l ? col + l : ''));
      if (loose && i) out.push('');
      const shape = box ? 1 : r.int(12);
      if (shape === 0) { out.push(pre + bullet + '    ' + word + ' code', col + '     deeper'); continue; }
      out.push(pre + bullet + box + word + r.pick(['', '', ' `c`', ' `co de` ff', ' **b** ~t', ' H~2~O x^2^ <sub>s</sub>', ' ![p](p.png) q', '  ' + '\n' + col + 'wrapped ' + word]));
      const hold = (kind) => {
        if (/table|para|heading|rule|fence|def|note/.test(kind) || r.chance(0.5)) out.push('');
        put(HELD[kind]('held' + (++n)));
      };
      if (r.chance(0.35)) hold(r.pick(kinds));
      if (depth < 2 && r.chance(depth ? 0.25 : 0.45)) {
        if (/^\s*<|^\s*-->/.test(out[out.length - 1])) out.push('');
        out.push(...list(depth + 1, col));
        // A paragraph there is a block of its own, which follows its item (not
        // the item's place in the list): left out, it is no part of this check.
        if (r.chance(0.3)) { out.push(''); hold(r.pick(kinds.filter((k) => k !== 'para'))); }
      }
      if (/^\s*<|^\s*-->/.test(out[out.length - 1]) && i + 1 < count && r.chance(0.5)) out.push('');
    }
    return out;
  };
  return '# D\n\n' + list(0, '').join('\n') + '\n\nOmega.\n';
}

// Every item of `md` that can be told by its word: what it holds, without its child items.
function itemsOf(md) {
  const found = {};
  const plain = (t) => String(t.raw || '').replace(/\u200b/g, '').split('\n').map((l) => l.trimEnd()).join('\n').trim();
  const walk = (tokens) => (tokens || []).forEach((t) => {
    if (t.type !== 'list') { if (t.type === 'blockquote') walk(t.tokens); return; }
    t.items.forEach((item) => {
      const own = item.tokens.filter((x) => x.type !== 'list' && x.type !== 'space' && x.type !== 'checkbox').map((x) => (x.type === 'text' ? 'paragraph' : x.type) + ':' + plain(x));
      const kids = item.tokens.findIndex((x) => x.type === 'list');
      const below = kids < 0 ? '' : item.tokens.slice(kids).filter((x) => x.type === 'code').map(plain).join('\n');
      const word = /^\w+:(?:\[[ xX]\] )?\W*(item\d+)(?!\d)/.exec(own[0] || '');
      if (word && below) (found.below = found.below || {})[word[1]] = below.match(/held\d+/g) || [];
      if (word) (found[word[1]] = found[word[1]] || []).push((item.task ? (item.checked ? 'x' : 'o') : '') + own.join('\n--\n'));
      walk(item.tokens);
    });
  });
  walk(marked.lexer(md));
  return found;
}
const linesOf = (md) => md.split('\n').map((l) => l.replace(/^(?:[ \t]|(?:[-*]|\d+\.) )*/, '').replace(/^\[[ xX]\] /, '').replace(/\u200b/g, '')).filter((l) => l.trim() && !/^(?:[-*]|\d+\.)\s*$/.test(l));

const EDITS = ['type', 'enter', 'enter before', 'tab', 'shift tab', 'paste', 'backspace', 'empty and backspace', 'empty and enter', 'over code'];

// What is wrong with `after`, one edit of the item `word` away from `before`, or null.
function wrongWith(before, after, word, edit, typed, notice) {
  const was = itemsOf(before);
  const is = itemsOf(after);
  const other = Object.keys(was).filter((w) => w !== word && w !== 'below' && !(/backspace|empty/.test(edit)));
  // A paragraph an item holds, and any code below child items, stays at its depth when the item moves out or goes,
  // and is then the item's above it.
  const held = String(was[word]).match(/held\d+/g) || [];
  const below = [].concat(...Object.values(was.below || {}));
  const kept = (w, of) => String(of[w]).split('\n--\n').filter((x) => !(x.startsWith('paragraph:Text ') && held.includes(x.split(' ')[1])) && !(x.startsWith('code:') && (x.match(/held\d+/g) || []).some((h) => below.includes(h)))).join('\n--\n');
  for (const w of other) if (JSON.stringify(was[w]) !== JSON.stringify(is[w]) && String(was[w]) !== kept(w, is) && kept(w, was) !== kept(w, is)) return 'an item nobody touched changed: ' + JSON.stringify(was[w]) + ' is now ' + JSON.stringify(is[w]);
  const left = linesOf(after);
  for (const l of linesOf(before)) {
    const at = left.indexOf(l);
    if (at >= 0) left.splice(at, 1);
    else if (!l.includes(word) && !/backspace|empty/.test(edit)) return 'a line is gone: ' + JSON.stringify(l);
    else if (/held\d/.test(l)) return 'something an item held is gone: ' + JSON.stringify(l);
  }
  if (typed && !after.includes(typed) && !notice) return 'what was typed (' + typed + ') is not in the file, and nothing said so';
  return null;
}

// `hand`: { items(): the words of the items that can be typed in, put(word, atStart, fromCode: selects from the item's code to its end), key(k), type(t), paste(text), save(): the file, notice(), dismiss() it }
async function run(hand, seed, steps) {
  const r = random(seed + 7919);
  let now = makeDoc(seed);
  const log = [];
  for (let i = 0; i < steps; i++) {
    const words = await hand.items();
    if (!words.length) break;
    const word = r.pick(words);
    const edit = r.pick(EDITS);
    const typed = 'New' + seed + 'x' + i;
    log.push(edit + ' at ' + word);
    run.count.edits++;
    await hand.dismiss();
    await hand.put(word, /before|^backspace/.test(edit), edit === 'over code');
    if (/^enter/.test(edit)) await hand.key('Enter');
    else if (edit === 'tab') await hand.key('Tab');
    else if (edit === 'shift tab') await hand.key('Shift+Tab');
    else if (edit === 'paste') await hand.paste('one' + typed + '\n\ntwo' + typed + '\n\nthree' + typed);
    else if (edit === 'backspace') await hand.key('Backspace');
    else if (!/^(?:type|over code)$/.test(edit)) { await hand.key('Control+a'); await hand.key('Backspace'); await hand.key(/enter/.test(edit) ? 'Enter' : 'Backspace'); }
    const notice = await hand.notice();
    if (notice) run.count.refused++; else await hand.type(typed);
    const after = await hand.save();
    const said = notice || await hand.notice();
    const bad = (notice && edit !== 'paste' && !/^empty/.test(edit) && after !== now ? 'refused, and the file changed all the same' : null) || wrongWith(now, after, word, edit, typed, said);
    if (bad) throw new Error('seed ' + seed + ', ' + log.join(', then ') + ': ' + bad + '\n--- before\n' + now + '\n--- after\n' + after);
    now = after;
  }
  return log;
}

run.count = { edits: 0, refused: 0 };

module.exports = { random, makeDoc, itemsOf, wrongWith, run };

if (require.main === module) {
  const { open, closeAll } = require('./journeys/lib.js');
  const from = Number(process.argv[2] || 1);
  const seeds = Array.from({ length: Number(process.argv[3] || 40) }, (_, i) => from + i);
  let failed = 0;
  Promise.all(Array.from({ length: 6 }, async () => {
    while (seeds.length) {
      const seed = seeds.shift();
      const md = makeDoc(seed);
      let d;
      try {
        d = await open(md, { engine: process.argv[4] });
        await run(handOf(d.page, d), seed, 5);
        await d.save();
        for (let k = 0; k < 80 && d.disk() !== md; k++) { await d.key('Control+z'); await d.save(); }
        if (d.disk() !== md) throw new Error('seed ' + seed + ': undo does not lead back to the file as it was');
      } catch (e) { failed++; console.log('FAIL ' + e.message + '\n'); }
      if (d) await d.close();
    }
  })).then(closeAll).then(() => { console.log(failed + ' seed(s) failed; ' + run.count.edits + ' edits, ' + run.count.refused + ' refused'); process.exitCode = failed ? 1 : 0; });
}

function handOf(page, d) {
  return {
    items: () => page.evaluate(() => [...document.querySelectorAll('.content .ed-li-text[contenteditable="true"]')].map((x) => (/^item\d+/.exec(x.textContent.trim()) || [])[0]).filter(Boolean)),
    put: async (word, atStart, fromCode) => {
      await page.evaluate(([w, start, code]) => {
        const el = [...document.querySelectorAll('.content .ed-li-text[contenteditable="true"]')].find((x) => (/^item\d+/.exec(x.textContent.trim()) || [])[0] === w);
        el.focus(); const s = getSelection(); s.selectAllChildren(el); if (start) s.collapseToStart(); else s.collapseToEnd();
        const from = code && el.querySelector('code');
        if (from) s.setBaseAndExtent(from.firstChild, 0, el.lastChild, el.lastChild.nodeType === 3 ? el.lastChild.data.length : el.lastChild.childNodes.length);
      }, [word, atStart, fromCode]);
      await d.quiet();
    },
    key: d.key, type: d.type, paste: (t) => d.paste(t), save: d.save, notice: d.notice,
    dismiss: () => page.evaluate(() => { const m = document.querySelector('.ed-conflict .ed-msg-text'); if (m) m.textContent = ''; }),
  };
}
module.exports.handOf = handOf;
