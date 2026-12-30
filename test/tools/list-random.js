'use strict';
// Random lists and random edits of them, from a fixed seed. Every item and every
// thing an item holds carries a word of its own, so after each edit the file can
// be asked: is what nobody touched still there, byte for byte, in the item that
// held it? An edit may also be refused, with the notice, and then change nothing.
//   test/editor-click.test.js runs the seeds of the suite;
//   node test/tools/list-random.js [first seed] [how many] [engine] [items | written] runs others.
// `items` are the lists of this file, `written` those of list-written.js (every way of
// writing a list, and the edits that move things); without a word, both.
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

module.exports = { random, makeDoc, itemsOf, wrongWith, run, handOf };
const written = require('./list-written.js');

if (require.main === module) {
  const { open, closeAll } = require('./journeys/lib.js');
  const from = Number(process.argv[2] || 1);
  const jobs = [];
  for (let i = 0; i < Number(process.argv[3] || 40); i++) for (const kind of ['items', 'written']) if (!process.argv[5] || process.argv[5] === kind) jobs.push([kind, from + i]);
  let failed = 0;
  Promise.all(Array.from({ length: Number(process.env.MD2DOC_WORKERS) || 6 }, async () => {
    while (jobs.length) {
      const [kind, seed] = jobs.shift();
      let d;
      try {
        if (kind === 'written') {
          d = await open(written.makeWritten(seed, random), { engine: process.argv[4], drafts: true });
          await d.page.setViewportSize({ width: 1200, height: 2600 }); // every block in sight, for the mouse
          await written.runWritten(handOf(d.page, d), seed, 6, random);
        } else {
          const md = makeDoc(seed);
          d = await open(md, { engine: process.argv[4] });
          await run(handOf(d.page, d), seed, 5);
          await d.save();
          for (let k = 0; k < 80 && d.disk() !== md; k++) { await d.key('Control+z'); await d.save(); }
          if (d.disk() !== md) throw new Error('seed ' + seed + ': undo does not lead back to the file as it was');
        }
        if (d.errors.length) throw new Error(kind + ' seed ' + seed + ': ' + d.errors.join('\n'));
      } catch (e) { failed++; console.log('FAIL ' + e.message + '\n'); }
      if (d) await d.close();
    }
  })).then(closeAll).then(() => { console.log(failed + ' seed(s) failed; ' + (run.count.edits + written.count.edits) + ' edits, ' + (run.count.refused + written.count.refused) + ' refused'); process.exitCode = failed ? 1 : 0; });
}

const boxOf = (w) => {
  const e = [...document.querySelectorAll('.content .ed-block')].find((x) => new RegExp(w + '(?!\\d)').test(x.textContent));
  const b = e.getBoundingClientRect();
  return { x: b.left, y: b.top, width: b.width, height: b.height };
};

function handOf(page, d) {
  let sent = null; // the last draft since the last save
  return {
    items: () => page.evaluate(() => [...document.querySelectorAll('.content .ed-li-text[contenteditable="true"]')].map((x) => (/^item\d+/.exec(x.textContent.trim()) || [])[0]).filter(Boolean)),
    put: async (word, atStart, fromCode) => {
      await page.evaluate(([w, start, code]) => {
        const el = [...document.querySelectorAll('.content .ed-li-text[contenteditable="true"]')].find((x) => x.textContent.match(new RegExp('\\b' + w + '(?!\\d)')));
        if (!el) throw new Error('no item to type in: ' + w + ' in ' + document.querySelector('.content').innerText);
        el.focus(); const s = getSelection(); s.selectAllChildren(el); if (start) s.collapseToStart(); else s.collapseToEnd();
        const from = code && el.querySelector('code');
        if (from) s.setBaseAndExtent(from.firstChild, 0, el.lastChild, el.lastChild.nodeType === 3 ? el.lastChild.data.length : el.lastChild.childNodes.length);
      }, [word, atStart, fromCode]);
      await d.quiet();
    },
    key: d.key, type: d.type, paste: (t) => d.paste(t), save: d.save, notice: d.notice,
    dismiss: () => page.evaluate(() => { const m = document.querySelector('.ed-conflict .ed-msg-text'); if (m) m.textContent = ''; }),
    click: async (w) => { const p = await page.evaluate(boxOf, w); await page.mouse.click(p.x + p.width - 30, p.y + Math.min(12, p.height / 2)); await d.quiet(); },
    // The blocks from the one that holds `a` to the one that holds `b`, by Shift+click.
    select: async (a, b) => {
      for (const w of [null, a, b]) { // first a plain click, which ends the selection there was
        const p = await page.evaluate(boxOf, w || a);
        if (w) await page.keyboard.down('Shift');
        await page.mouse.click(p.x + p.width - 30, p.y + Math.min(12, p.height / 2)); // right of the text: no box there to tick
        if (w) await page.keyboard.up('Shift');
        await d.quiet();
      }
    },
    // ⠿ of the block that holds `a`, dropped on the upper or lower half of the one that holds `b`.
    drag: async (a, b, half) => {
      const from = await page.evaluate(boxOf, a);
      await page.mouse.move(from.x + Math.min(30, from.width / 2), from.y + Math.min(12, from.height / 2)); await d.quiet();
      const h = await page.evaluate((w) => { const e = [...document.querySelectorAll('.content .ed-block')].find((x) => new RegExp(w + '(?!\\d)').test(x.textContent)).querySelector(':scope > .ed-handle').getBoundingClientRect(); return { x: e.left + e.width / 2, y: e.top + e.height / 2 }; }, a);
      const to = await page.evaluate(boxOf, b);
      const y = half === 'top' ? to.y + Math.min(2, to.height / 4) : to.y + to.height - Math.min(2, to.height / 4);
      await page.mouse.move(h.x, h.y); await page.mouse.down();
      await page.mouse.move(h.x + 2, (h.y + y) / 2, { steps: 4 }); await page.mouse.move(h.x + 2, y, { steps: 4 });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      await page.mouse.up(); await d.quiet();
    },
    // What the page would leave behind now, were it to close: the draft it sends, or `file` when it has nothing unsaved.
    draft: async (file) => {
      if (!sent) { sent = { text: null }; page.on('request', (q) => { const p = new URL(q.url()).pathname; if (p === '/api/draft/write') sent.text = JSON.parse(q.postData()).text; else if (p === '/api/draft/discard' || p === '/api/save') sent.text = null; }); }
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide'))); await d.quiet();
      return sent.text === null ? file : sent.text;
    },
    // The blocks the page has, as buildBlockMap() names them.
    page: () => page.evaluate(() => window.__edTestBlocks().map((b) => [b.type, b.startLine, b.endLine].join(' ')).join('\n')),
  };
}
module.exports.handOf = handOf;
