'use strict';
// md2doc --check and --syntax (lib/check.js, lib/syntax.md): the line and code of
// every fault, no fault in what the guide and the "/" menu write, exit codes.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { spawnSync } = require('child_process');
const { checkMarkdown } = require('../lib/check.js');
const { makeLazyBrowserRef } = require('../lib/md2doc.js');
const { SLASH_ITEMS } = require('../lib/editor/block-catalog.js');
const { specTemplate } = require('../lib/spec-template.js');
const { makeVsdx } = require('./tools/make-vsdx.js');

const REPO = path.resolve(__dirname, '..');
const BIN = path.join(REPO, 'bin', 'md2doc.js');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-check-'));
fs.mkdirSync(path.join(dir, 'assets'));
fs.writeFileSync(path.join(dir, 'assets', 'block.png'), PNG);
fs.copyFileSync(path.join(__dirname, 'fixtures', 'drawio-two-pages.drawio'), path.join(dir, 'assets', 'arch.drawio'));
fs.writeFileSync(path.join(dir, 'assets', 'my arch.vsdx'), makeVsdx([{ name: 'Top', text: 'ONE' }, { name: 'Clock Tree', text: 'TWO' }]));
fs.writeFileSync(path.join(dir, 'assets', 'broken.vsdx'), 'not a zip');
const run = (args, env) => spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });

(async () => {
  const browserRef = makeLazyBrowserRef();
  const check = async (md) => (await checkMarkdown(md, path.join(dir, 'doc.md'), { browserRef }))
    .map((f) => `${f.line} ${f.level} ${f.code}`);
  try {
    // Each fault where it is. The marker line `!! <level> <code>` names the line below it.
    const BAD = [
      ['image-missing', '![x](assets/none.png)'],
      ['image-missing', '![x](assets/none.vsdx#TX)'],
      ['visio-unreadable', '![x](assets/broken.vsdx)'],
      ['page-missing', '![x](<assets/my arch.vsdx#Nope>)'],
      ['page-missing', '![x](assets/arch.drawio#Nope)'],
      ['path-space', '![x](assets/my pic.png)'],
      ['path-space', '![x](assets/my arch.vsdx#Clock Tree)'],
      ['image-missing', '- item\n\n  text ![x](assets/none2.png)', 2],
      ['image-missing', '<p>\n<img src="assets/none3.png">\n</p>', 1],
      ['mermaid-syntax', '```mermaid\nflowchart LR\n  A --> [\n```', 2],
      ['mermaid-syntax', '- item\n  ```mermaid\n  flowchart LR\n    B --> [\n  ```', 3],
      ['graphviz-syntax', '```dot\ndigraph {\n a -> }\n```', 2],
      ['wavedrom-syntax', '```wavedrom\n{ signal: [ { name: "a" \n```'],
      ['wavedrom-syntax', '```wavedrom\n{ sginal: [] }\n```'],
      ['fence-name', '```wavdrom\n{}\n```'],
      ['fence-name', '```Mermaid\ngraph TD\n```'],
      ['fence-name warning', '```plantuml\n@startuml\n```'],
      ['math-syntax', 'the $\\frac{a$ here'],
      ['math-syntax', '$$\n\\badmacro{a\n$$'],
      ['table-cells', '| a | b |\n|---|---|\n| 1 | 2 |\n| `x|y` | 2 |', 3],
      ['table-shape', '| a | b | c |\n|---|---|\n| 1 | 2 | 3 |', 1],
      ['link-target', 'first line\nsee [x](#nowhere)', 1],
      ['link-target', '<a href="#nowhere2">x</a>'],
      ['link-target warning', 'see [x](#選項--edit)'],
      ['wavedrom-live warning', "```wavedrom\n({ signal: [{ name: 'a', wave: '01'+'.' }] })\n```"],
      ['table-cells', '| a | b |\n|---|---|\n| `x\\\\|y` | KEEP |', 2],
      ['path-space', '| a |\n|---|\n| 1 |\n| ![x](my pic.vsdx) |', 3],
      ['footnote-missing warning', '| a |\n|---|\n| text[^8] |', 2],
      ['path-space', 'first `![x](my pic.png)`\nthen ![x](my pic.png)', 1],
      ['image-missing', '<img src="a&amp;b.png">'],
      ['image-missing', '![x](x.png) and [y](assets/block.png)'],
      ['math-text warning', 'Rate is\n($x$) here', 1],
      ['math-text warning', 'Rate is\n$$\nx\n$$', 1],
      ['fence-open warning', '> ```js\n> y'],
      ['callout-name warning', '> [!NOTE] Title\n> text'],
      ['link-target warning', '[x](#選項--edit-1)\n\n## 選項（`--edit`）'],
      ['link-file warning', 'see [x](./none.md)'],
      ['footnote-missing warning', 'text[^9] here'],
      ['callout-name warning', '> [!INFO]\n> text'],
    ];
    let md = '# T\n\n## 選項（`--edit`）\n\n';
    const want = [];
    for (const [code, block, down] of BAD) {
      const [name, level] = code.split(' ');
      want.push(`${md.split('\n').length + (down || 0)} ${level || 'error'} ${name}`);
      md += block + '\n\n';
    }
    assert.deepStrictEqual(await check(md), want);
    assert.deepStrictEqual(await check(md.replace(/\n/g, '\r\n')), want, 'CRLF: the same lines');
    const said = await checkMarkdown('![x](https://e.com/a b.png) $x\\_y c.png', path.join(dir, 'doc.md'), { browserRef });
    assert.ok(said.some((f) => f.message.includes('write (<https://e.com/a b.png>)')), JSON.stringify(said));
    assert.deepStrictEqual(await check('# T\n\n```js\nlet a;\n'), ['3 error fence-open']);
    assert.deepStrictEqual(await check('---\ntitle: a\n**bold** words\n---\n\n# T\n'), ['1 warning front-matter']);

    // v3.51.0: numbers and references. One finding per series, on its first wrong line.
    const pic = '![x](assets/block.png)\n\n';
    const NUM = '## <a id="sec-a"></a>1. A\n\n[圖 1](#fig-b) [圖 2](#fig-b) [第 1 節](#sec-a) [圖 9](#fig-gone)\n\n' + pic + '圖 1：a\n\n' + pic + '<a id="fig-b"></a>圖 3：b\n\n' + pic + '圖 4：c\n\n## 3. B\n';
    assert.deepStrictEqual(await check(NUM), ['3 error link-target', '3 warning reference-number', '3 warning reference-number', '11 warning number-order', '17 warning number-order']);
    const told = await checkMarkdown(NUM, path.join(dir, 'doc.md'), { browserRef });
    assert.deepStrictEqual(told.filter((f) => f.line > 3).map((f) => f.message), [
      'figure 3 should be 2 going by the figures before it; 1 more after it are off', 'section 3 should be 2 going by the sections before it']);
    assert.strictEqual(told[1].message, '[圖 1](#fig-b) names 1, but its target is 3');
    assert.deepStrictEqual(await check('> `[圖 1](#fig-b)`\n\n' + pic + '圖 1：a\n\n' + pic + '<a id="fig-b"></a>圖 2：b\n'), [], 'code is left alone');
    assert.deepStrictEqual(await check('> [圖 1](#fig-b)\n\n' + pic + '圖 1：a\n\n' + pic + '<a id="fig-b"></a>圖 2：b\n'), ['1 warning reference-number'], 'a link in a quote is one');

    // Written right, or not a fault: nothing said.
    assert.deepStrictEqual(await check([
      '# T', '`![x](a b.png)` `[^1]` `$\\frac{$` always @(posedge clk) [[ieee-802, §4]]',
      '```systemverilog\nassign a = ~b;\n```', '```\n| a | b |\n|---|\n```', '    ![x](none.png)',
      '| a | b |\n|---|---|\n| `x\\|y` | 2 |\n| 1 |', '[a](#t) [b](#) [c](https://example.com/x#y) <a id="z"></a>[d](#z)', '<!-- <a href="#gone">x</a> -->',
      '[pic](assets/block.png)', '````markdown\n```mermaid\nbad [\n```\n````', '> [!note]\n> ok',
      '| a | b |\n|---|---|\n| 1 | 2 ||\n| 1 | 2 |  |', '<a name="n1" id="n2"></a>[x](#n1) [y](#n2)', '<!-- <img src="gone.png"> -->',
      '`class="mermaid"` $5 and $6, `$HOME`/$USER', '```html\n<div class="mermaid">\n```', '```text mermaid\nA-->[\n```', '```mermaid\ngraph TD\n  A --> B\n```',
    ].join('\n\n')), []);

    // The same words elsewhere are not the fault: a longer file name, a comment, another kind of block.
    fs.writeFileSync(path.join(dir, 'max.png'), PNG);
    assert.deepStrictEqual(await check('<img src="max.png">\n<!-- <img src="x.png"> -->\n\n![x](x.png)\n\n```text\nA-->[\n```\n\n```mermaid\nA-->[\n```\n'),
      ['4 error image-missing', '10 error mermaid-syntax']);
    fs.rmSync(path.join(dir, 'max.png'));

    // What the guide, the "/" menu and the template write has no fault, and the guide is not stale.
    const guide = fs.readFileSync(path.join(REPO, 'lib', 'syntax.md'), 'utf8');
    const examples = [...guide.matchAll(/^(`{3,})markdown\n([\s\S]*?)\n\1$/gm)].map((m) => m[2]);
    assert.ok(examples.length >= 9, 'the guide has its examples: ' + examples.length);
    for (const ex of examples) assert.deepStrictEqual(await check(ex), [], ex);
    for (const it of SLASH_ITEMS) if (it.lines) assert.deepStrictEqual(await check(it.lines.join('\n') + '\n'), [], it.id);
    assert.deepStrictEqual(await check(specTemplate()), [], 'the --new template');

    // CLI
    fs.writeFileSync(path.join(dir, 'good.md'), '# T\n\n```mermaid\ngraph TD\n  A --> B\n```\n');
    fs.writeFileSync(path.join(dir, 'bad.md'), '# T\n\n![x](none.png)\n');
    let r = run(['--check', 'good.md']);
    assert.deepStrictEqual([r.status, r.stdout, r.stderr], [0, 'md2doc --check: 1 file, 0 errors, 0 warnings\n', '']);
    r = run(['--check', 'good.md', 'bad.md', '--quiet']);
    assert.strictEqual(r.status, 1);
    assert.match(r.stdout, /^bad\.md:3: error image-missing: image not found: none\.png \(looked in [^\n]*\)\n$/);
    r = run(['--check', '--json', 'bad.md']);
    const j = JSON.parse(r.stdout);
    assert.deepStrictEqual([r.status, j.errors, j.warnings, j.unchecked, j.files[0].file, j.files[0].findings[0].line, j.files[0].findings[0].code],
      [1, 1, 0, 0, 'bad.md', 3, 'image-missing']);
    // No browser: said, and not a pass.
    r = run(['--check', 'good.md'], { PUPPETEER_EXECUTABLE_PATH: path.join(dir, 'no-such-browser') });
    assert.strictEqual(r.status, 3, r.stdout + r.stderr);
    assert.match(r.stdout, /^good\.md:3: unchecked no-browser: /);
    for (const [args, why] of [[['--check'], /no input/], [['--check', 'none.md'], /none\.md/], [['--json', 'good.md'], /only valid with --check/],
      [['--check', 'good.md', '--pdf'], /cannot be combined/], [['--check', '*.nope'], /no file matches/]]) {
      r = run(args);
      assert.strictEqual(r.status, 2, args.join(' '));
      assert.match(r.stderr, why);
    }
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['assets', 'bad.md', 'good.md'], 'a check writes nothing');
    r = run(['--syntax']);
    assert.strictEqual(r.status, 0);
    assert.ok(r.stdout.startsWith('# Writing Markdown for md2doc ' + require('../package.json').version + '\n'));

    // The skill names only commands that exist.
    const skill = fs.readFileSync(path.join(REPO, 'skills', 'writing-md2doc-markdown', 'SKILL.md'), 'utf8');
    const help = run(['--help']).stdout;
    for (const m of skill.matchAll(/md2doc (--[a-z]+)/g)) assert.ok(help.includes(m[1]), m[1]);
    console.log('check: faults, guide examples, CLI OK');
  } finally {
    await browserRef.closeIfOpen();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
