#!/usr/bin/env node
'use strict';

// v3.30.0 (perf): the pieces of the faster edit-page render that need no
// browser.
//   - lib/editor/render-delta.js: POST /api/render's delta. decode(base,
//     encode(base, next)) is `next` exactly, over real renders of a corpus of
//     edits, and never shares an object with the base it was built from.
//   - lib/spec-syntax.js footnoteDefLineStart(): the same answer as the regex
//     it replaced, over a generated corpus.
//   - renderMarkdown's partsOnly: the same parts / blocks / toc / drawioRefs
//     as the full render, and no html.
//   - lib/md2doc.js's Graphviz memo: renderDotSvg gives the same bytes every
//     call (what makes the memo sound).
//   - lib/mermaid-bake.js's BAKE_BODY_STYLE: the declarations bakeMermaidHtml
//     reads off the reader page's own body rule.

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const rd = require('../lib/editor/render-delta.js');
const { footnoteDefLineStart } = require('../lib/spec-syntax.js');
const { renderMarkdown, renderDotSvg } = require('../lib/md2doc.js');
const { BAKE_BODY_STYLE } = require('../lib/mermaid-bake.js');

let passed = 0;
function ok(name) { passed++; console.log('render-delta: ' + name + ' — OK'); }

// Deterministic pseudo-random numbers (a failure reproduces).
let seed = 12345;
function rnd(n) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; }

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-render-delta-'));
  const mdPath = path.join(dir, 'doc.md');
  const F = '\x60\x60\x60';

  // ── shiftBlockIds ──
  assert.strictEqual(rd.shiftBlockIds('<div class="ed-block" data-block-id="7" data-block-type="paragraph"><p>x</p></div>', 2),
    '<div class="ed-block" data-block-id="9" data-block-type="paragraph"><p>x</p></div>');
  assert.strictEqual(rd.shiftBlockIds('<p data-block-id="3">a</p><i data-block-id="4"></i>', -1), '<p data-block-id="2">a</p><i data-block-id="3"></i>');
  assert.strictEqual(rd.shiftBlockIds('x', 0), 'x');
  ok('shiftBlockIds moves every data-block-id by the delta');

  // ── the round trip over real renders ──
  const base = [
    '# Spec', '', 'Intro paragraph with **bold** and `code`.', '',
    '## 1. One', '', 'Alpha paragraph.', '', '- a', '- b', '  - c', '',
    '| A | B |', '|---|---|', '| 1 | 2 |', '',
    F + 'verilog', 'assign x = 1;', F, '',
    '> quote', '', '## 2. Two', '', 'Bravo paragraph.', '', 'Charlie paragraph.', '',
    '1. first', '2. second', '', '### 2.1 Deep', '', 'Delta paragraph.', '',
  ];
  const edits = [
    (l) => { const i = l.indexOf('Alpha paragraph.'); l[i] = 'Alpha paragraph, changed.'; },
    (l) => { const i = l.indexOf('Bravo paragraph.'); l.splice(i + 1, 0, '', 'Inserted paragraph.'); },
    (l) => { const i = l.indexOf('Charlie paragraph.'); l.splice(i, 2); },
    (l) => { l.splice(2, 0, '## 0. New heading', ''); },
    (l) => { const i = l.indexOf('- b'); l.splice(i + 1, 0, '- b2'); },
    (l) => { l.push('', 'Tail paragraph.'); },
    (l) => { l.splice(0, 2); },
    (l) => { const i = l.indexOf('| 1 | 2 |'); l.splice(i + 1, 0, '| 3 | 4 |'); },
    (l) => { const i = l.indexOf('Delta paragraph.'); l[i] = 'Delta paragraph.\nSecond line of it.'; },
    (l) => { const i = l.indexOf('Intro paragraph with **bold** and `code`.'); l[i] = 'Intro.\n\nSplit off.'; },
    (l) => { const i = l.indexOf('### 2.1 Deep'); l[i] = '### 2.1 Deeper'; },
  ];
  const render = async (lines) => {
    const md = lines.join('\n');
    fs.writeFileSync(mdPath, md, 'utf8');
    return renderMarkdown(md, mdPath, { editMode: true, partsOnly: true });
  };
  let lines = base.slice();
  let prev = await render(lines);
  let rounds = 0;
  let deltaBytes = 0;
  let fullBytes = 0;
  for (let k = 0; k < 40; k++) {
    const next = lines.slice();
    edits[rnd(edits.length)](next);
    // An edit may no longer apply (its line is gone): any document is fine.
    const nextLines = next.join('\n').split('\n');
    const r = await render(nextLines);
    const b = { parts: prev.parts, blocks: prev.blocks, toc: prev.toc };
    const n = { parts: r.parts, blocks: r.blocks, toc: r.toc };
    const d = rd.encode(b, n);
    assert.ok(d, 'encodes');
    assert.ok(rd.decodesTo(b, d, n), 'decode(base, encode(base, next)) is next, edit round ' + k);
    const got = rd.decode(b, d);
    assert.strictEqual(JSON.stringify(got), JSON.stringify(n), 'the whole render, round ' + k);
    deltaBytes += JSON.stringify(d).length;
    fullBytes += JSON.stringify(n).length;
    // Nothing shared: the page keeps `b` as its next base and hands `got` to
    // code that may change what it is given.
    got.parts.length = 0;
    got.blocks.forEach((x) => { x.id = -1; });
    if (got.toc && got.toc.sections) got.toc.sections.forEach((s) => { s.title = 'changed'; });
    assert.ok(rd.decodesTo(b, d, n), 'the base survives what is done to the decoded render, round ' + k);
    lines = nextLines; prev = r; rounds++;
  }
  // A 30-block document, where an edit at the top or a heading (the TOC's html
  // goes whole) is a large share of it; a spec-sized one is measured in
  // test/editor-render-perf.test.js.
  assert.ok(deltaBytes * 2 < fullBytes, 'a delta is smaller than the render: ' + deltaBytes + ' vs ' + fullBytes);
  ok('decode(base, encode(base, next)) is next over ' + rounds + ' edits (' + deltaBytes + ' vs ' + fullBytes + ' bytes)');

  // ── a delta that does not fit is refused, never misapplied ──
  {
    const a = await render(base);
    const b2 = await render(base.concat(['', 'More.']));
    const d = rd.encode(a, b2);
    assert.strictEqual(rd.decode({ parts: [], blocks: [], toc: a.toc }, d), null, 'a base too short for the kept spans');
    const other = await render(['# Other', '', 'x']);
    assert.strictEqual(rd.decodesTo(other, d, b2), false, 'a different base does not decode to the render');
    assert.strictEqual(rd.encode(null, b2), null);
    assert.strictEqual(rd.encode({ parts: ['a'], blocks: [] }, b2), null, 'parts and blocks must pair up');
  }
  ok('a delta against the wrong base is refused');

  // ── snapshot: an independent copy ──
  {
    const a = await render(base);
    const s = rd.snapshot(a);
    a.parts[0] = 'x'; a.blocks[0].id = 99; a.toc.sections[0].title = 'y';
    assert.notStrictEqual(s.parts[0], 'x');
    assert.notStrictEqual(s.blocks[0].id, 99);
    assert.notStrictEqual(s.toc.sections[0].title, 'y');
  }
  ok('snapshot shares nothing with the render');

  // ── partsOnly is the full render minus the page ──
  {
    const md = base.join('\n') + '\n\n' + F + 'dot\ndigraph { a -> b; }\n' + F + '\n';
    fs.writeFileSync(mdPath, md, 'utf8');
    const full = await renderMarkdown(md, mdPath, { editMode: true });
    const po = await renderMarkdown(md, mdPath, { editMode: true, partsOnly: true });
    assert.strictEqual(po.html, null, 'no page');
    assert.deepStrictEqual(po.parts, full.parts);
    assert.deepStrictEqual(po.blocks, full.blocks);
    assert.deepStrictEqual(po.toc, full.toc);
    assert.deepStrictEqual(po.drawioRefs, full.drawioRefs);
    assert.ok(po.parts.some((p) => p.indexOf('<svg') !== -1), 'the Graphviz part is baked in partsOnly too');
  }
  ok('partsOnly answers the full render\'s parts, blocks, toc and drawioRefs');

  // ── Graphviz: equal source, equal bytes ──
  {
    const src = 'digraph { rankdir=LR; a -> b [label="x"]; b -> c; }';
    const a = await renderDotSvg(src);
    await renderDotSvg('digraph { q -> r -> s; }');
    assert.strictEqual(await renderDotSvg(src), a);
  }
  ok('renderDotSvg is a pure function of the source');

  // ── footnoteDefLineStart = the regex it replaced ──
  {
    const viaRegex = (src) => {
      const i = src.search(/(?:^|\n) {0,3}\[\^[^\]\s^]+\]:/);
      return i < 0 ? -1 : i + (src[i] === '\n' ? 1 : 0);
    };
    const atoms = ['[^a]:', '[^a]', '[^ a]:', '[^]:', '[^^]:', ' ', '  ', '   ', '    ', '\n', 'x', '[', '^', ']', ':', '\t', '[^a b]:', '[^1]: note'];
    let n = 0;
    for (let t = 0; t < 60000; t++) {
      let s = '';
      const len = rnd(9);
      for (let i = 0; i < len; i++) s += atoms[rnd(atoms.length)];
      assert.strictEqual(footnoteDefLineStart(s), viaRegex(s), JSON.stringify(s));
      n++;
    }
    ok('footnoteDefLineStart agrees with the regex on ' + n + ' strings');
  }

  // ── the bake page's body style is the reader's ──
  {
    fs.writeFileSync(mdPath, '# x\n', 'utf8');
    const { html } = await renderMarkdown('# x\n', mdPath, {});
    const bodyRule = /\n  body \{([^}]*)\}/.exec(html);
    const fromPage = bodyRule[1].split(';').map((d) => d.trim()).filter((d) => /^(font-family|font-size|line-height)\s*:/.test(d)).join('; ');
    assert.strictEqual(BAKE_BODY_STYLE, fromPage);
  }
  ok('BAKE_BODY_STYLE is what bakeMermaidHtml reads off the reader page');

  fs.rmSync(dir, { recursive: true, force: true });
  console.log('render-delta.test.js OK (' + passed + ' checks)');
})().catch((e) => { console.error(e); process.exit(1); });
