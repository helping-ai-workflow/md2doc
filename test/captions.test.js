#!/usr/bin/env node
'use strict';

// v3.40.0: lib/captions.js — which paragraphs are captions, which figures and
// tables still need one, and their numbers (owner rule, preview PVSduY6rkHMvQekLpPLLFb v4).

const assert = require('assert');
const { marked } = require('marked');
const path = require('path');
const { planCaptions, captionPrefix, diagramHasTitle, dotHasGraphLabel, PLACEHOLDER_TEXT } = require('../lib/captions.js');
const { renderMarkdown } = require('../lib/md2doc.js');

const checks = [];
function check(name, fn) { checks.push({ name, fn }); }

// The plan, read back as text: each need as 'fig1' / 'tab1' on the block's first
// characters, each caption as 'below:…' / 'above:…'.
function planOf(md) {
  const tokens = marked.lexer(md);
  const p = planCaptions(tokens);
  const needs = [...p.needs].map(([i, n]) => n.kind + n.n + '@' + String(tokens[i].raw).trim().slice(0, 12));
  const caps = [...p.captions].map(([i, side]) => side + ':' + String(tokens[i].text).slice(0, 6));
  return { needs, caps, figures: p.figures, tables: p.tables };
}

check('figures and tables are numbered in document order, captioned or not', () => {
  const md = '# T\n\n![](a.png)\n\n| A |\n|---|\n| 1 |\n\n```mermaid\ngraph TD\n  A-->B\n```\n\n![alt](b.png)\n\n| B |\n|---|\n| 2 |\n';
  assert.deepStrictEqual(planOf(md), {
    needs: ['fig1@![](a.png)', 'tab1@| A |\n|---|\n', 'fig2@```mermaid\ng', 'tab2@| B |\n|---|\n'],
    caps: [], figures: 3, tables: 2,
  });
});
check('an image is captioned by a title, by alt text, or by a 圖 N： paragraph right after it', () => {
  assert.deepStrictEqual(planOf('![](a.png "圖 1：x")\n').needs, []);
  assert.deepStrictEqual(planOf('![a chip](a.png)\n').needs, []);
  assert.deepStrictEqual(planOf('![](a.png)\n\n圖 1：頂層方塊圖\n'), { needs: [], caps: ['below:圖 1：頂層'], figures: 1, tables: 0 });
  assert.deepStrictEqual(planOf('![](a.png)\n\n圖1：緊貼\n').caps, ['below:圖1：緊貼'], '圖N： without a space');
  assert.deepStrictEqual(planOf('![](a.png)\n\nFigure 3: top\n').caps, ['below:Figure'], 'Figure N:');
  assert.deepStrictEqual(planOf('![](a.png)\n\n**圖 1：** 粗體\n').caps, ['below:**圖 1：'], 'a bold lead');
  assert.deepStrictEqual(planOf('![](a.png)\n\n說明在這裡\n').needs, ['fig1@![](a.png)'], 'any other paragraph is not a caption');
  assert.deepStrictEqual(planOf('文字 ![](a.png) 文字\n').figures, 0, 'an image inside text is not a figure');
});
check('v3.51.0: a placeholder begins the way the document numbers, told on the block only where that is not 圖 N：', async () => {
  const t = '\n| A |\n|---|\n| 1 |\n\n';
  const attrs = async (md) => ((await renderMarkdown(md, path.join(__dirname, 'x.md'), { editMode: true })).bodyHtml.match(/ data-cap="[^>]*/g) || []);
  assert.deepStrictEqual(await attrs('# 1. A\n\n表 1-1：a\n' + t + '# 2. B\n\n表 2-1：b\n' + t + 'x\n' + t + '![](a.png)\n'), [
    ' data-cap="tab" data-cap-n="3" data-cap-prefix="表 2-2："', ' data-cap="fig" data-cap-n="1" data-cap-prefix="圖 2-1："']);
  assert.deepStrictEqual(await attrs('Table 1: a\n' + t + 'x\n' + t), [' data-cap="tab" data-cap-n="2" data-cap-prefix="Table 2: "']);
  assert.deepStrictEqual(await attrs('表 1：a\n' + t + 'x\n' + t), [' data-cap="tab" data-cap-n="2"']);
});
check('v3.51.0: a conversion says which reference leads nowhere, with its line; the edit page render does not', async () => {
  const md = '\uFEFF# T\r\n\r\nSee [圖 2](#fig-gone), [T](#t), [x](#here), `[y](#none)` and [n](#fnref-1).\r\n\r\n<a id="here"></a>text\r\n';
  const said = [];
  await renderMarkdown(md, path.join(__dirname, 'x.md'), { report: (r) => said.push([r.code, r.message]) });
  await renderMarkdown(md, path.join(__dirname, 'x.md'), { editMode: true, report: (r) => said.push(r) });
  assert.deepStrictEqual(said.map((x) => x[0]), ['link-dead', 'link-dead']);
  assert.strictEqual(said[0][1], '[WARN] line 3: [圖 2](#fig-gone) leads nowhere: nothing in this file has that id');
});
check('a table is captioned only by a 表 N： / Table N: paragraph right above it', () => {
  const t = '| A |\n|---|\n| 1 |\n';
  assert.deepStrictEqual(planOf('表 1：欄位\n\n' + t), { needs: [], caps: ['above:表 1：欄位'], figures: 0, tables: 1 });
  assert.deepStrictEqual(planOf('Table 2: fields\n\n' + t).caps, ['above:Table '], 'Table N:');
  assert.deepStrictEqual(planOf(t + '\n表 1：在下面\n').needs, ['tab1@| A |\n|---|\n'], 'a 表 line below does not count');
  assert.deepStrictEqual(planOf('圖 1：不是表\n\n' + t).needs, ['tab1@| A |\n|---|\n'], 'a 圖 line above does not count');
});
check('a diagram is captioned by 圖 N： below or by its own title', () => {
  assert.deepStrictEqual(planOf('```dot\ndigraph { a -> b }\n```\n\n圖 2：時脈\n').caps, ['below:圖 2：時脈']);
  assert.deepStrictEqual(planOf('```mermaid\ngraph TD\n  accTitle: 傳送\n  A-->B\n```\n').needs, []);
  assert.deepStrictEqual(planOf('```dot\ndigraph { label="時脈"; a -> b }\n```\n').needs, []);
  assert.deepStrictEqual(planOf('```wavedrom\n{ signal: [{ name: "clk", wave: "p.." }], head: { text: "TX 時序" } }\n```\n').needs, []);
  assert.deepStrictEqual(planOf('```wavedrom\n{ reg: [{ bits: 8, name: "a" }] }\n```\n').needs, ['fig1@```wavedrom\n'], 'a register fence is a figure');
  assert.deepStrictEqual(planOf('```verilog\nmodule m;\n```\n').figures, 0, 'code is not a figure');
});
check('a Graphviz node or edge label is not the graph label', () => {
  assert.strictEqual(dotHasGraphLabel('digraph { a [label="x"]; a -> b [label="y"] }'), false);
  assert.strictEqual(dotHasGraphLabel('digraph { graph [label="t"]; a -> b }'), true);
  assert.strictEqual(dotHasGraphLabel('digraph {\n  label = "t"\n  a -> b\n}'), true);
  assert.strictEqual(dotHasGraphLabel('digraph { // label="c"\n a -> b }'), false, 'a comment is not a label');
  assert.strictEqual(diagramHasTitle('mermaid', 'graph TD\n  A-->B'), false);
  assert.strictEqual(diagramHasTitle('wavedrom', '{ signal: [], head: { text: "" } }'), false, 'an empty head.text');
});
check('the placeholder prefix and text are the preview\'s wording', () => {
  assert.deepStrictEqual([captionPrefix('fig', 2), captionPrefix('tab', 1), PLACEHOLDER_TEXT], ['圖 2：', '表 1：', '請輸入說明']);
});
check('reader and edit renders: caption paragraphs carry the caption class; edit blocks carry the need', async () => {
  const md = '# T\n\n![](a.png)\n\n表 1：欄位\n\n| A |\n|---|\n| 1 |\n\n```mermaid\ngraph TD\n  A-->B\n```\n\n圖 2：狀態機\n\n| B |\n|---|\n| 2 |\n';
  const src = path.join(__dirname, 'captions-fixture.md');
  const reader = await renderMarkdown(md, src, {});
  assert.deepStrictEqual(reader.bodyHtml.match(/<p class="md-caption[^"]*">[^<]*/g),
    ['<p class="md-caption md-caption-above">表 1：欄位', '<p class="md-caption md-caption-below">圖 2：狀態機']);
  // No element of the reader page is marked for a placeholder, and the words
  // never appear (the shared dark-mode CSS names the edit page's selector).
  assert.ok(!/<[^>]+\sdata-cap="/.test(reader.html) && !/請輸入說明|ed-cap-slot"/.test(reader.html.replace(/<style[\s\S]*?<\/style>/g, '')),
    'the reader page carries no placeholder');
  const edit = await renderMarkdown(md, src, { editMode: true, partsOnly: true });
  const caps = edit.parts.map((p) => (p.match(/data-block-type="(\w+)"[^>]*?data-cap="(\w+)" data-cap-n="(\d+)"/) || []).slice(1).join(':')).filter(Boolean);
  assert.deepStrictEqual(caps, ['paragraph:fig:1', 'table:tab:2']);
  assert.ok(edit.parts.some((p) => /<p class="md-caption md-caption-below">圖 2：狀態機/.test(p)), 'the edit page draws the caption the same way');
});

(async () => {
  for (const c of checks) {
    await c.fn();
    console.log('ok   ' + c.name);
  }
  console.log('captions.test.js OK (' + checks.length + ' checks)');
})().catch((e) => { console.error(e); process.exit(1); });
