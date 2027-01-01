'use strict';
// lib/editor/client.js and the feature files under lib/editor/page/: the
// contract of docs/claude/editor-modules.md, read from the source.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');
const { CLIENT_ONLY, PAGE_PARTS, clientSource } = require('./tools/client-source.js');

// ── client.js only shrinks ────────────────────────────────────────────────
// The line count `wc -l` prints. A batch that moves code out lowers this to
// the new count. It is never raised: new code for the edit page goes in a file
// under lib/editor/page/ (or a pure module beside client.js).
const CLIENT_MAX_LINES = 18761;
{
  const n = CLIENT_ONLY.split('\n').length - 1;
  assert.ok(n <= CLIENT_MAX_LINES, 'client.js has ' + n + ' lines, over the limit of ' + CLIENT_MAX_LINES +
    '. Put the new code in its own file (docs/claude/editor-modules.md); do not raise the limit.');
  assert.ok(n > CLIENT_MAX_LINES - 60, 'client.js shrank to ' + n + ' lines: lower CLIENT_MAX_LINES to it (now ' + CLIENT_MAX_LINES + ')');
}

// ── every file under page/ is listed, and listed once ─────────────────────
{
  const dir = path.join(__dirname, '..', 'lib', 'editor', 'page');
  const onDisk = fs.readdirSync(dir).filter((f) => f !== 'index.js').sort();
  assert.deepStrictEqual(PAGE_PARTS.map((p) => p.name).sort(), onDisk, 'page/index.js FILES is what is in the folder');
  assert.ok(onDisk.length > 0);
}

// ── no name is left behind ────────────────────────────────────────────────
// A function moved to another file and still called by its bare name is a
// ReferenceError only when that line runs. This finds it in the source: esbuild
// replaces an identifier named in `define` only where nothing in the file
// declares it, so with every word of the file defined, the ones that come out
// replaced are the file's free names. They must all be the browser's.
const BROWSER_NAMES = new Set((
  'window document navigator location sessionStorage localStorage self globalThis console module require ' +
  'Array Object String Number Boolean Math JSON Date RegExp Map Set WeakMap WeakSet Symbol Promise Error TypeError ' +
  'Uint8Array Infinity NaN undefined isNaN isFinite parseInt parseFloat encodeURIComponent decodeURIComponent ' +
  'setTimeout clearTimeout addEventListener scrollBy scrollX innerWidth innerHeight getSelection crypto setInterval clearInterval requestAnimationFrame cancelAnimationFrame queueMicrotask ' +
  'getComputedStyle fetch alert confirm URL Blob File FileReader Image DataTransfer ClipboardEvent EventSource AbortController ' +
  'Node NodeFilter Element HTMLElement Range Event InputEvent KeyboardEvent MouseEvent CustomEvent ClipboardItem ' +
  'MutationObserver ResizeObserver IntersectionObserver DOMParser XMLSerializer CSS performance ' +
  'atob scrollY scrollTo TextDecoder Intl ' +
  'marked WaveDrom' // the page's own global scripts
).split(' '));
const RESERVED = new Set((
  'arguments await break case catch class const continue debugger default delete do else enum export extends false ' +
  'finally for function if implements import in instanceof interface let new null package private protected public ' +
  'return static super switch this throw true try typeof var void while with yield undefined eval'
).split(' '));
function freeNames(src) {
  const define = {};
  for (const w of new Set(src.match(/[A-Za-z_$][\w$]*/g))) if (!RESERVED.has(w)) define[w] = 'FREE__' + w;
  const out = esbuild.transformSync(src, { define, loader: 'js', logLevel: 'silent' });
  const found = new Set((out.code.match(/\bFREE__[\w$]+/g) || []).map((x) => x.slice(6)));
  // An assignment to a defined name is left as written, with a warning that names it.
  for (const w of out.warnings) {
    const m = /assign(?:ed|ing)? to "([^"]+)"|"([^"]+)" (?:will|is|has)/.exec(w.text);
    if (m) found.add(m[1] || m[2]);
  }
  return [...found];
}
{
  const probe = "'use strict';\n(function () {\n  const kept = 1;\n  function f(arg) { return arg + kept + moved(o.prop, { short, key: 1 }); }\n  window.x = f;\n  gone = 2;\n})();\n";
  assert.deepStrictEqual(freeNames(probe).sort(), ['gone', 'moved', 'o', 'short', 'window'], 'the finder finds free names, and only those');
  for (const { name, src } of [{ name: 'client.js', src: CLIENT_ONLY }].concat(PAGE_PARTS)) {
    assert.deepStrictEqual(freeNames(src).filter((n) => !BROWSER_NAMES.has(n)), [],
      name + ' uses names that no file hands it (a new browser API goes in BROWSER_NAMES)');
  }
}

// ── what a file asks for is what client.js hands it, and what it says ─────
const names = (s) => (s || '').replace(/\/\/[^\n]*/g, '').split(',').map((x) => x.trim()).filter(Boolean);
const said = (head, label) => {
  const m = new RegExp('^// ' + label + ': ([\\s\\S]*?)\\.$', 'm').exec(head);
  assert.ok(m, 'the header has a line "' + label + ': …."');
  const list = m[1].replace(/\n\/\/\s*/g, ' ');
  return list === 'nothing' ? [] : list.split(',').map((x) => x.trim()).sort();
};
const stateBlock = /\n  const pageState = \{\n([\s\S]*?)\n  \};\n/.exec(CLIENT_ONLY)[1];
const getters = [...stateBlock.matchAll(/^    get (\w+)\(\) \{ return (\w+); \},$/gm)].map((m) => { assert.strictEqual(m[1], m[2]); return m[1]; });
const setters = [...stateBlock.matchAll(/^    set (\w+)\(v\) \{ (\w+) = v; \},$/gm)].map((m) => { assert.strictEqual(m[1], m[2]); return m[1]; });
assert.strictEqual(stateBlock.split('\n').length, getters.length + setters.length, 'pageState holds plain accessors only');
const usedState = new Set(), writtenState = new Set();
for (const { name, src } of PAGE_PARTS) {
  assert.ok(src.startsWith("'use strict';\n"), name + ': the strict prologue is what makes a write to read-only state throw');
  assert.ok(!/<\/script/i.test(src), name + ' is inlined into a script tag');
  const global = /else root\.(md2docPage\w+) = factory\(\);/.exec(src)[1];
  const at = src.indexOf('\nfunction create(page) {\n');
  assert.ok(at > 0, name + ' has create(page)');
  const head = src.slice(0, at);
  const body = src.slice(at);
  const needs = names(/\n  const \{([\s\S]*?)\} = page;\n/.exec(body)[1]);
  const call = new RegExp('window\\.' + global + '\\.create\\(\\{([\\s\\S]*?)\\}\\);').exec(CLIENT_ONLY);
  assert.ok(call, 'client.js creates ' + name);
  assert.deepStrictEqual(names(call[1]).sort(), needs.slice().sort(), name + ': client.js hands it exactly what it asks for');
  for (const n of needs) {
    assert.ok(new RegExp('\\b' + n.replace(/\$/g, '\\$') + '\\b').test(body.slice(body.indexOf('} = page;'))), name + ' asks for ' + n + ' and never uses it');
  }
  const code = body.replace(/^\s*\/\/.*$/gm, '');
  for (const [held, label] of [['docState', 'Document'], ['renderState', 'Render state'], ['flightState', 'Flight state']]) {
    const uses = [...new Set([...code.matchAll(new RegExp('\\b' + held + '\\.(\\w+)', 'g'))].map((m) => m[1]))].sort();
    assert.deepStrictEqual(uses.length ? said(head, label) : [], uses, name + ': "' + label + ':" in its header, what it uses of ' + held);
    assert.ok(uses.length || !new RegExp('^// ' + label + ':', 'm').test(head), name + ' says it uses ' + held + ' and does not');
  }
  const state = [...new Set([...code.matchAll(/\bpageState\.(\w+)/g)].map((m) => m[1]))].sort();
  const writes = [...new Set([...code.matchAll(/\bpageState\.(\w+)\s*(?:=(?!=)|\+\+|--|[-+|&]=)/g)].map((m) => m[1]))].sort();
  assert.deepStrictEqual(said(head, 'State written'), writes, name + ': "State written:" in its header');
  assert.deepStrictEqual(said(head, 'State read'), state.filter((s) => !writes.includes(s)), name + ': "State read:" in its header');
  for (const s of state) { assert.ok(getters.includes(s), name + ' reads pageState.' + s + ', which client.js does not have'); usedState.add(s); }
  for (const s of writes) { assert.ok(setters.includes(s), name + ' writes pageState.' + s + ', which has no setter'); writtenState.add(s); }
  const ret = src.slice(src.lastIndexOf('\n  return {\n') + '\n  return {\n'.length, src.lastIndexOf('\n  };\n}\n'));
  const gives = new Set();
  for (const line of ret.split('\n')) {
    const acc = /^    (?:get|set) (\w+)\(/.exec(line);
    if (acc) gives.add(acc[1]); else names(line).forEach((n) => gives.add(n));
  }
  assert.deepStrictEqual(said(head, 'Gives'), [...gives].sort(), name + ': "Gives:" in its header');
}
assert.deepStrictEqual(getters.slice().sort(), [...usedState].sort(), 'pageState holds only what a page file reads');
assert.deepStrictEqual(setters.slice().sort(), [...writtenState].sort(), 'pageState has a setter only where a page file writes');

// ── the document changes only inside lib/editor/doc-state.js, and what is on
//    the screen only inside lib/editor/render-state.js, and what is typed during a
//    write only inside lib/editor/flight-state.js ──────────────────────────
// docState, renderState and flightState are frozen, so an assignment throws when its line runs; this finds it
// before that, and a second undo stack, and a question the stack does not answer.
// Of the ways to write in one of its arrays it finds the plain spellings only: a
// record found in the map and changed, or an array taken out by destructuring,
// goes past it. Those throw in the browser suites, which serve them
// frozen (test/tools/frozen-client.js), when a scenario runs the line.
const { create: createDocState } = require('../lib/editor/doc-state.js');
const { create: createRenderState } = require('../lib/editor/render-state.js');
const { create: createFlightState } = require('../lib/editor/flight-state.js');
const STATE = '(?:docState|renderState|flightState)', ARRAYS = '(?:lines|blocks|drawnParts|drawnLines|base|held)';
const MUTATES = '(?:push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin)\\(|length\\s*=(?!=)';
const WRITES = '(?:=(?!=|>)|\\+\\+|--|(?:[-+*/%&|^]|\\*\\*|&&|\\|\\||\\?\\?|<<|>>>?)=)';
function stateWrites(src) {
  const code = src.replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, '');
  const found = [];
  const look = (re) => { for (const m of code.matchAll(re)) found.push(m[0].trim()); };
  look(new RegExp('\\b' + STATE + '(?:\\.\\w+|\\[[^\\]\\n]*\\])+\\s*' + WRITES, 'g'));
  look(new RegExp('(?:\\+\\+|--)\\s*' + STATE + '\\b[^\\n]*', 'g'));
  look(new RegExp('\\b' + STATE + '\\s*\\.\\s*' + ARRAYS + '(?:\\[[^\\]\\n]*\\])?\\s*\\.\\s*(?:' + MUTATES + ')', 'g'));
  look(/\bnew [\w.]*UndoStack\b|\bObject\.assign\((?:docState|renderState|flightState)\b/g);
  // The same through a name given to one of its arrays, in the function that names it.
  for (const m of code.matchAll(new RegExp('^( *)(?:const|let) (\\w+) = ' + STATE + '\\.' + ARRAYS + ';', 'gm'))) {
    const rest = code.slice(m.index + m[0].length);
    const end = rest.search(new RegExp('^ {0,' + Math.max(m[1].length - 1, 0) + '}\\S', 'm'));
    const scope = end === -1 ? rest : rest.slice(0, end);
    for (const w of scope.matchAll(new RegExp('(?<![.\\w])' + m[2] + '(?:\\[[^\\]\\n]*\\])?(?:\\.(?:' + MUTATES + ')|(?<=\\])\\s*' + WRITES + ')', 'g'))) found.push(m[2] + ' is the module\'s own array: ' + w[0]);
  }
  const answers = Object.keys(createDocState({ lines: [], blocks: [], mtimeMs: 0 }).stack);
  for (const m of code.matchAll(/\bdocState\.stack\.(\w+)/g)) if (!answers.includes(m[1])) found.push(m[0]);
  const screen = Object.keys(createRenderState({ lines: [], parts: [], unclosed: false }));
  for (const m of code.matchAll(/\brenderState\.(\w+)/g)) if (!screen.includes(m[1])) found.push(m[0]);
  const typed = Object.keys(createFlightState());
  for (const m of code.matchAll(/\bflightState\.(\w+)/g)) if (!typed.includes(m[1])) found.push(m[0]);
  return found;
}
{
  // Each of these must be found, or the check below checks nothing.
  for (const bad of ['docState.lines = x;', 'docState.blocks=x;', 'docState.mtimeMs += 1;', 'docState.lines[3] = "";', 'docState.lines.push("");', 'docState.lines\n    .push("");',
    'docState.blocks[0].startLine = 4;', 'docState.blocks[i].startLine++;', 'docState.lines.length = 0;', 'docState.stack.push(op);', 'docState.stack.undo(l);',
    'const s = new ops.UndoStack();', '  const all = docState.lines;\n  all.splice(1, 1);', '  const all = docState.blocks;\n  if (x) {\n    all[2] = null;\n  }',
    'renderState.drawnParts = p;', 'renderState.inFlight++;', '--renderState.inFlight;', 'renderState.drawnParts[i] = html;', 'renderState.drawnLines.push("");',
    'renderState.base.r = x;', '  const p = renderState.drawnParts;\n  p[2] = "";', 'renderState.lastParts',
    'flightState.commits--;', 'flightState.held.shift();', 'flightState.held.length = 0;', 'flightState.buffer']) {
    assert.notDeepStrictEqual(stateWrites(bad), [], 'the check must find: ' + bad);
  }
  for (const good of ['if (docState.lines === x) y();', 'const f = docState.lines.length === n;', '// docState.lines = x', 'x = docState.lines.slice(); x.push(1);',
    'docState.commit((st) => commitEdit(st, 1, t));', 'const n = docState.blocks.map((b) => b.id).sort();', '  const all = docState.lines;\n  if (all[1] === "") b();\n}\nfunction g(all) {\n  all.push(1);\n}',
    'if (docState.lines.length >= n || docState.stack.depth <= d) y();',
    'if (renderState.inFlight === 0 && renderState.drawnParts[i] === html) renderState.setPart(i, html);']) {
    assert.deepStrictEqual(stateWrites(good), [], 'the check must let through: ' + good);
  }
  for (const { name, src } of [{ name: 'client.js', src: CLIENT_ONLY }].concat(PAGE_PARTS)) {
    assert.deepStrictEqual(stateWrites(src), [], name + ' changes the document, the drawing state or the held keys from outside. Give the change a name in doc-state.js, render-state.js or flight-state.js, with its test');
  }
  assert.strictEqual(CLIENT_ONLY.split('md2docDocState').length - 1, 1, 'one document on the page');
  assert.strictEqual(CLIENT_ONLY.split('md2docRenderState').length - 1, 1, 'one drawing state on the page');
  assert.strictEqual(CLIENT_ONLY.split('md2docFlightState').length - 1, 1, 'one list of held keys on the page');
  assert.ok(PAGE_PARTS.every((p) => !/md2docDocState|md2docRenderState|md2docFlightState/.test(p.src)), 'a feature file is handed them');
  assert.strictEqual(clientSource().split('cutForTest').length - 1, 1, 'cutForTest() is called by window.__edTestTruncateTo and nothing else');
}
// Every test that serves the page serves it frozen; a timing suite serves what ships.
{
  const UNFROZEN = ['editor-layout-perf.test.js', 'editor-render-perf.test.js', 'wave-canvas.test.js'];
  const served = fs.readdirSync(__dirname, { recursive: true }).filter((f) => f.endsWith('.js'))
    .map((f) => ({ f, src: fs.readFileSync(path.join(__dirname, f), 'utf8') })).filter(({ src }) => /clientJs: CLIENT_SRC\b/.test(src) && !src.includes('const UNFROZEN ='));
  const frozen = served.filter(({ src }) => /const \{ CLIENT_SRC \} = require\('\.{1,2}\/(?:tools\/)?frozen-client\.js'\);/.test(src)).map(({ f }) => f);
  assert.ok(frozen.length >= 9, 'found the suites: ' + frozen.join(', '));
  assert.deepStrictEqual(served.map(({ f }) => f).filter((f) => !frozen.includes(f)).sort(), UNFROZEN, 'serve CLIENT_SRC from test/tools/frozen-client.js');
}

console.log('editor modules OK (' + PAGE_PARTS.length + ' files; client.js ' + (CLIENT_ONLY.split('\n').length - 1) + ' lines)');
