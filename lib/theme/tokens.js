'use strict';
const fs = require('fs');
const path = require('path');
// v3.9.0 dark mode: the reader's colour table and the CSS that applies it.
// Spec: docs/superpowers/specs/2026-10-02-dark-mode-design.md
//
// applyReaderTheme() (added in Task 2) hands the reader <style> block to
// applyThemeTokens(). Every colour literal that has a role below becomes
// var(--md-<name>), and :root defines each var as that SAME literal, so light
// rendering is exactly what it was. Dark redefines the vars inside
// @media screen only, which is what keeps print light.

const THEME_TOKENS = [
  { name: 'bg', light: ['#ffffff', '#fff'], dark: '#1b1b1d' },
  { name: 'panel', light: ['#f3f5f7'], dark: '#232325' },
  { name: 'surface', light: ['#f6f8fa'], dark: '#2a2a2d' },
  { name: 'surface-2', light: ['#fafbfc'], dark: '#2a2a2d' },
  { name: 'fg', light: ['#24292e'], dark: '#e3e3e3' },
  { name: 'strong', light: ['#1f2328'], dark: '#f5f6f7' },
  { name: 'muted', light: ['#57606a'], dark: '#a3a6ab' },
  { name: 'muted-2', light: ['#59636e'], dark: '#a3a6ab' },
  { name: 'subtle', light: ['#6a737d'], dark: '#a3a6ab' },
  { name: 'rule', light: ['#e1e4e8'], dark: '#38393c' },
  { name: 'rule-2', light: ['#d8dee4'], dark: '#38393c' },
  { name: 'rule-3', light: ['#dfe2e5'], dark: '#38393c' },
  { name: 'rule-strong', light: ['#c9ced4'], dark: '#505257' },
  { name: 'border', light: ['#d0d7de'], dark: '#46484c' },
  { name: 'hover', light: ['#e3e8ee'], dark: '#303134' },
  { name: 'hover-2', light: ['#e8edf2'], dark: '#303134' },
  { name: 'hover-3', light: ['#eef2f6'], dark: '#303134' },
  { name: 'accent', light: ['#0969da'], dark: '#6ea8f5' },
  { name: 'active-fg', light: ['#0550ae'], dark: '#a5c9f8' },
  { name: 'active-fg-2', light: ['#0b57d0'], dark: '#a5c9f8' },
  { name: 'active-bg', light: ['#dbe6f3'], dark: '#24364f' },
  { name: 'hit-bg', light: ['#fff5c2'], dark: '#4d4417' },
  { name: 'mark-bg', light: ['#fde68a'], dark: '#6e5e14' },
  // A search hit inside an inline svg is painted on the svg plate, which is white in both themes,
  // so its halo is the same yellow in both (the dark mark-bg would read worse than no hit at all).
  { name: 'svg-hit', light: ['#fde68a'], dark: '#fde68a', direct: true },
  { name: 'code', light: ['#b93a0c'], dark: '#ff9f70' },
  { name: 'accent-soft', light: ['#93c5fd'], dark: '#6ea8f5' },
  { name: 'error', light: ['#b91c1c'], dark: '#ff8a8a' },
  // v3.28.0 (17A) callouts, the GitHub alert palette. Direct: written as
  // var(--md-callout-*) in the CSS. Several light values equal a reader
  // literal (#0969da is the accent, #1a7f37 / #cf222e / #ffebe9 / #9a6700
  // editor roles), so as literal roles they would claim those literals;
  // direct roles never do (LITERAL_TO_TOKEN below skips them).
  { name: 'callout-note', light: ['#0969da'], dark: '#6ea8f5', direct: true },
  { name: 'callout-note-bg', light: ['#ddf4ff'], dark: '#16273d', direct: true },
  { name: 'callout-tip', light: ['#1a7f37'], dark: '#6fdd8b', direct: true },
  { name: 'callout-tip-bg', light: ['#dafbe1'], dark: '#18301f', direct: true },
  { name: 'callout-important', light: ['#8250df'], dark: '#d2a8ff', direct: true },
  { name: 'callout-important-bg', light: ['#fbefff'], dark: '#2b2040', direct: true },
  { name: 'callout-warning', light: ['#9a6700'], dark: '#e3b341', direct: true },
  { name: 'callout-warning-bg', light: ['#fff8c5'], dark: '#3a3020', direct: true },
  { name: 'callout-caution', light: ['#cf222e'], dark: '#ff8a8a', direct: true },
  { name: 'callout-caution-bg', light: ['#ffebe9'], dark: '#3a2224', direct: true },
  // v3.28.0 (18): the reader's 「已複製」 toast check mark. The reader had no
  // green role (ed-ok is the editor's); same values.
  { name: 'ok', light: ['#1a7f37'], dark: '#6fdd8b', direct: true },
  // v3.10.0 editor chrome. `direct`: referenced only as var(--md-<name>) in
  // the editor CSS, never by literal, so a light value that happens to equal a
  // reader literal ('#ffffff') cannot steal it — see LITERAL_TO_TOKEN below.
  { name: 'ed-chrome', light: ['#ffffff'], dark: '#1b1b1d', direct: true },
  { name: 'ed-surface', light: ['#ffffff'], dark: '#2a2a2d', direct: true },
  { name: 'ed-ring', light: ['rgba(31, 35, 40, 0.12)'], dark: 'rgba(255, 255, 255, 0.10)', direct: true },
  { name: 'ed-shadow', light: ['rgba(31, 35, 40, 0.10)'], dark: 'rgba(0, 0, 0, 0.55)', direct: true },
  { name: 'ed-hover', light: ['#f3f5f7'], dark: '#303134', direct: true },
  { name: 'ed-glyph', light: ['#8c959f'], dark: '#7d8086', direct: true },
  { name: 'ed-field', light: ['#f6f8fa'], dark: '#232325', direct: true },
  // v3.29.0 (1): a 文件資訊 value under the pointer, one step darker than the
  // card (the reader's .doc-meta background).
  { name: 'ed-fm-hover', light: ['#eaeef2'], dark: '#3a3b3f', direct: true },
  { name: 'ed-sel', light: ['rgba(9, 105, 218, 0.10)'], dark: 'rgba(110, 168, 245, 0.16)', direct: true },
  { name: 'ed-range', light: ['rgba(9, 105, 218, 0.14)'], dark: 'rgba(110, 168, 245, 0.20)', direct: true },
  { name: 'ed-err', light: ['#cf222e'], dark: '#ff8a8a', direct: true },
  { name: 'ed-err-bg', light: ['#ffebe9'], dark: '#3a2224', direct: true },
  { name: 'ed-err-ink', light: ['#82071e'], dark: '#ffc9c9', direct: true },
  { name: 'ed-ok', light: ['#1a7f37'], dark: '#6fdd8b', direct: true },
  { name: 'ed-dirty', light: ['#9a6700'], dark: '#e3b341', direct: true },
  // v3.27.0's "/" menu 提示框 icons use the callout-* roles defined above
  // (v3.28.0 merge: one definition, the same values).
  // v3.10.0 fenced-code syntax colour (lib/highlight.js; .hljs-* rules), the
  // GitHub palette. Direct: written as var(--md-syn-*) in the CSS.
  { name: 'syn-keyword', light: ['#cf222e'], dark: '#ff7b72', direct: true },
  { name: 'syn-number', light: ['#0550ae'], dark: '#79c0ff', direct: true },
  { name: 'syn-comment', light: ['#656d76'], dark: '#8b949e', direct: true },
  { name: 'syn-string', light: ['#0a3069'], dark: '#a5d6ff', direct: true },
  { name: 'syn-type', light: ['#953800'], dark: '#ffa657', direct: true },
  { name: 'syn-title', light: ['#8250df'], dark: '#d2a8ff', direct: true },
  // v3.10.0 waveform editor (editModeLayoutCss .ed-wave-*). Literal roles: the
  // wave CSS keeps its literals and applyThemeTokens rewrites them. Every one
  // of these literals is used by no reader rule (measured 2026-10-04).
  { name: 'wave-accent', light: ['#1a73e8'], dark: '#6ea8f5' },
  { name: 'wave-rule', light: ['#e2e2e2'], dark: '#38393c' },
  { name: 'wave-ink', light: ['#111'], dark: '#e3e3e3' },
  { name: 'wave-mut', light: ['#555'], dark: '#a3a6ab' },
  { name: 'wave-edge', light: ['#0041c4'], dark: '#79b0f6' },
  { name: 'wave-strong', light: ['#222'], dark: '#f5f6f7' },
  { name: 'wave-grid', light: ['#ececec'], dark: '#303134' },
  { name: 'wave-faint', light: ['#aaa'], dark: '#7d8086' },
  { name: 'wave-text', light: ['#333'], dark: '#e3e3e3' },
  { name: 'wave-border', light: ['#bbb'], dark: '#505257' },
  { name: 'wave-border-2', light: ['#888'], dark: '#7d8086' },
  { name: 'wave-field', light: ['#f6f6f6'], dark: '#232325' },
  { name: 'wave-warn-ink', light: ['#7a4b00'], dark: '#e3b341' },
  { name: 'wave-panel', light: ['#fafafa'], dark: '#232325' },
  { name: 'wave-control', light: ['#c4c4c4'], dark: '#46484c' },
  { name: 'wave-mut-2', light: ['#666'], dark: '#a3a6ab' },
  { name: 'wave-warn-bg', light: ['#fff6e0'], dark: '#3a3020' },
  { name: 'wave-warn-line', light: ['#e8c987'], dark: '#6e5e14' },
  { name: 'wave-err-ink', light: ['#7a1f00'], dark: '#ffb4a0' },
  { name: 'wave-err-bg', light: ['#ffe9e0'], dark: '#3a2420' },
  { name: 'wave-err-line', light: ['#e8a987'], dark: '#7a3b2a' },
  { name: 'wave-sel-bg', light: ['#eaf2fe'], dark: '#24364f' },
  { name: 'wave-group-line', light: ['#d8d8d8'], dark: '#46484c' },
  { name: 'wave-group-bg', light: ['#f2f2f2'], dark: '#2a2a2d' },
  { name: 'wave-x', light: ['#d9d9d9'], dark: '#505257' },
  { name: 'wave-bus', light: ['#f5e9c8'], dark: '#4a4128' },
  { name: 'wave-bus-3', light: ['#d8ead3'], dark: '#2f4a2b' },
  { name: 'wave-bus-4', light: ['#d6e4f7'], dark: '#26384f' },
  { name: 'wave-bus-5', light: ['#f7d6e4'], dark: '#4a2c3a' },
  { name: 'wave-cursor', light: ['#d93025'], dark: '#ff8a8a' },
  { name: 'wave-status', light: ['#444'], dark: '#a3a6ab' },
  { name: 'wave-caption', light: ['#8a8a8a'], dark: '#a3a6ab' },
  // .ed-wave-parse-message's red (the .ed-conflict banner used it too until
  // v3.10.0 moved the banner onto the direct ed-err-* roles).
  { name: 'wave-err', light: ['#b00020'], dark: '#ff8a8a' },
];

// Literals in reader rules that deliberately stay literal. Measured on real
// output (mac-tx-core design doc, 2026-10-02): '#000' is the TOC edge-fade
// mask (alpha only, never painted); '#dbeafe' is the draw.io sheet-bar
// pressed button, which sits inside the white draw.io plate in dark.
const KEEP_LITERALS = ['#000', '#dbeafe'];

// Content links: today they use the browser default, which stays in light.
const LINK_DARK = '#79b0f6';

// Rules whose literals stay literal: the lightbox, which is a dark overlay
// already. v3.10.0: the editor's own UI is themed (it used to be skipped).
const SKIP_SELECTOR = /(^|[\s,>+~(])\.lightbox/;

// rgba() literals the editor CSS keeps on purpose (normalised, no spaces).
// Scrims and shadows are translucent black and work on both grounds; the
// wave selection is a translucent blue. Anything else in an .ed- rule must be
// a var() role — test/reader-design.test.js enforces it.
// v3.28.0: rgba(0,0,0,.18) is the reader toast's drop shadow (.md2doc-toast),
// the same translucent black as the theme toggle's.
const KEEP_RGBA = ['rgba(0,0,0,.35)', 'rgba(0,0,0,.45)', 'rgba(26,115,232,.18)', 'rgba(0,0,0,.18)'];

const MERMAID_LIGHT_VARS = {
  fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Arial, "Microsoft JhengHei", sans-serif',
  primaryColor: '#eaf2fd', primaryBorderColor: '#0969da', primaryTextColor: '#1f2328', lineColor: '#57606a',
  secondaryColor: '#f6f8fa', tertiaryColor: '#ffffff', edgeLabelBackground: '#ffffff',
};
// v3.35.1: mermaid derives some fills from colours the light set never names, so
// the dark set names them too. `background` (the dark page colour): unset, mermaid
// keeps its light default #f4f4f4, and an xychart's plate, a kanban card and the
// arrowheads (invert of the background) were drawn for a light page under light
// text. `rowOdd` / `rowEven`: an ER entity's attribute rows; unset, the base theme
// lightens primaryColor by 75 for the odd rows, so the first row (and every odd
// one) was near-white under #f5f6f7 text, contrast 1.02. The values are what
// mermaid's own darkMode derives (primaryColor darkened by 5 and 10). `packet`:
// its labels, byte numbers and title are black by default whatever the theme.
const MERMAID_DARK_VARS = Object.assign({}, MERMAID_LIGHT_VARS, {
  primaryColor: '#24364f', primaryBorderColor: '#6ea8f5', primaryTextColor: '#f5f6f7', lineColor: '#a3a6ab',
  secondaryColor: '#2a2a2d', tertiaryColor: '#1b1b1d', edgeLabelBackground: '#1b1b1d',
  background: '#1b1b1d', rowOdd: '#1c2a3d', rowEven: '#141e2c',
  packet: { startByteColor: '#f5f6f7', endByteColor: '#f5f6f7', labelColor: '#f5f6f7', titleColor: '#f5f6f7',
    blockStrokeColor: '#a3a6ab', blockFillColor: '#2a2a2d' },
});

const LITERAL_TO_TOKEN = new Map();
for (const t of THEME_TOKENS) if (!t.direct) for (const l of t.light) LITERAL_TO_TOKEN.set(l, t.name);

// Line-based on purpose: the reader CSS is one declaration per line or one
// rule per line, and a line-based pass leaves comment prose (which names
// colours) alone. `selector` is the text before the last '{' seen.
function applyThemeTokens(css) {
  let selector = '';
  return css.split('\n').map((line) => {
    const brace = line.indexOf('{');
    if (brace !== -1) selector = line.slice(0, brace);
    if (/^\s*(\/\*|\*)/.test(line)) return line;
    if (SKIP_SELECTOR.test(selector)) return line;
    return line.replace(/#[0-9a-fA-F]{3,6}\b/g, (m) => {
      const name = LITERAL_TO_TOKEN.get(m.toLowerCase());
      return name ? 'var(--md-' + name + ')' : m;
    });
  }).join('\n');
}

function themeCss() {
  const D = ':root[data-md2doc-theme="dark"]';
  const light = THEME_TOKENS.map((t) => '--md-' + t.name + ': ' + t.light[0] + ';').join(' ');
  const dark = THEME_TOKENS.map((t) => '--md-' + t.name + ': ' + t.dark + ';').join(' ');
  return [
    '  /* v3.9.0 dark mode (lib/theme/tokens.js). Light values are the literals they replace. */',
    '  :root { ' + light + ' }',
    '  @media screen {',
    '    ' + D + ' { ' + dark + ' color-scheme: dark; }',
    '    ' + D + ' .content a:not(.heading-anchor), ' + D + ' .content a:not(.heading-anchor):visited { color: ' + LINK_DARK + '; }',
    '    ' + D + ' .content img { background: #ffffff; border-radius: 4px; box-shadow: 0 0 0 10px #ffffff; }',
    '    ' + D + ' .content .drawio { background: #ffffff; border-radius: 6px; box-shadow: 0 0 0 10px #ffffff; }',
    // v3.39.0: the plate above reaches 10px below the picture, and a figure caption sat
    // 6px below it, so the plate covered the caption's top ~4px. The caption keeps its 6px
    // gap from the plate's edge instead (reader and edit page).
    '    ' + D + ' .content figure.md-figure > figcaption, ' + D + ' .ed-block[data-figure] > .md-figcaption { margin-top: 16px; }',
    // v3.40.0: so does the caption placeholder under a picture (edit page).
    '    ' + D + ' .ed-block[data-cap="fig"][data-block-type="paragraph"] > .ed-cap-slot { margin-top: 16px; }',
    // v3.44.0: and the caption paragraph below a picture or a drawing.
    '    ' + D + ' .content > :is(p.md-image, .drawio) + p.md-caption-below, ' + D + ' .ed-block[data-image]:not([data-figure]) + .ed-block > p.md-caption-below { margin-top: 16px; }',
    // R7 甲: a Markdown-native inline svg (wrapped in .inline-svg by the renderer) gets the
    // same white plate; its ink stays the light text colour because the plate is always white.
    // A task item's svg sits one level down, inside span.task-text (tight li or loose p).
    '    ' + D + ' .content .inline-svg > svg, ' + D + ' .content p[data-svg-plate="1"] > svg, ' + D + ' .content li[data-svg-plate="1"] > svg, ' + D + ' .content li[data-svg-plate="1"] > p > svg, ' + D + ' .content li[data-svg-plate="1"] > .task-text > svg, ' + D + ' .content p[data-svg-plate="1"] > .task-text > svg, ' + D + ' .content .ed-block[data-svg-plate="1"] > svg, ' + D + ' .content .ed-block[data-svg-plate="1"] > p > svg, ' + D + ' .content .ed-block[data-svg-plate="1"] .ed-li-text > svg, ' + D + ' .content .ed-block[data-svg-plate="1"] .ed-li-text > p > svg { background: #ffffff; color: #1f2328; border-radius: 4px; box-shadow: 0 0 0 10px #ffffff; }',
    '    ' + D + ' .lightbox-canvas > svg[data-md2doc-recoloured] { background: var(--md-bg); }',
    // v3.35.1: a C4 diagram draws its relations' lines and labels #444444 whatever the
    // theme (mermaid's c4Renderer, no theme variable): 1.77:1 on the dark page. An
    // author's UpdateRelStyle colour is another value and stays. CSS beats the attribute.
    '    ' + D + ' .mermaid svg[aria-roledescription="c4"] [fill="#444444"], ' + D + ' .lightbox-canvas > svg[aria-roledescription="c4"] [fill="#444444"] { fill: ' + MERMAID_DARK_VARS.lineColor + '; }',
    '    ' + D + ' .mermaid svg[aria-roledescription="c4"] [stroke="#444444"], ' + D + ' .lightbox-canvas > svg[aria-roledescription="c4"] [stroke="#444444"] { stroke: ' + MERMAID_DARK_VARS.lineColor + '; }',
    '  }',
    '  .md2doc-theme-toggle { position: fixed; right: 20px; bottom: 20px; z-index: 60; width: 40px; height: 40px;',
    '    border-radius: 50%; display: grid; place-items: center; padding: 0; font-size: 18px; line-height: 1;',
    '    cursor: pointer; border: 1px solid var(--md-border); background: var(--md-bg); color: var(--md-strong);',
    '    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.18); }',
    '  .md2doc-theme-toggle[hidden] { display: none; }',
    '  .md2doc-theme-toggle:hover { background: var(--md-hover); }',
    '  .md2doc-theme-toggle:focus-visible { outline: 2px solid var(--md-accent); outline-offset: 2px; }',
    '  .mobile-bar .md2doc-theme-toggle { position: static; margin-left: auto; flex: 0 0 auto; width: 36px; height: 36px;',
    '    box-shadow: none; font-size: 17px; }',
    '  @media print { .md2doc-theme-toggle { display: none !important; } }',
  ].join('\n');
}


// Runs before any stylesheet, so a saved dark choice never flashes light.
const EARLY_SCRIPT = "<script>try{if(localStorage.getItem('md2doc-theme')==='dark')document.documentElement.setAttribute('data-md2doc-theme','dark');}catch(e){}</script>";
const TOGGLE_HTML = '<button type="button" class="md2doc-theme-toggle" hidden id="md2doc-theme-toggle" aria-label="淺色主題（按一下改為深色）" title="淺色主題（按一下改為深色）">☀</button>';
const RUNTIME_JS = fs.readFileSync(path.join(__dirname, 'runtime.js'), 'utf8');

// The reader <style> is the first one after </title>; KaTeX's own <style>
// comes after it, so "last </style> before </head>" is the wrong anchor here.
function applyReaderTheme(html) {
  const titleEnd = html.indexOf('</title>');
  const start = titleEnd < 0 ? -1 : html.indexOf('<style>', titleEnd);
  const end = start < 0 ? -1 : html.indexOf('</style>', start);
  if (end < 0) throw new Error('applyReaderTheme: reader <style> block not found');
  let out = html.slice(0, start) + applyThemeTokens(html.slice(start, end)) + '\n' + themeCss() + '\n' + html.slice(end);
  const head = out.indexOf('<head>\n');
  if (head < 0) throw new Error('applyReaderTheme: <head> not found');
  out = out.slice(0, head + 7) + EARLY_SCRIPT + '\n' + out.slice(head + 7);
  // lastIndexOf: inlined diagram libraries carry '</body>' inside strings.
  const bodyEnd = out.lastIndexOf('</body>');
  if (bodyEnd < 0) throw new Error('applyReaderTheme: </body> not found');
  const data = JSON.stringify({ mermaidLight: MERMAID_LIGHT_VARS, mermaidDark: MERMAID_DARK_VARS });
  return out.slice(0, bodyEnd) + TOGGLE_HTML + '\n<script id="md2doc-theme-data" type="application/json">' + data +
    '</script>\n<script>\n' + RUNTIME_JS + '\n</script>\n' + out.slice(bodyEnd);
}

// ── The reader page without what it never uses ──
// What the reader page never uses, left out of the file a reader is handed: the
// comments of lib/md2doc.js's <style> and scripts, and the rules of the edit page
// (.ed-…), which share that stylesheet. The edit page itself is not touched.
//
// Only md2doc's own blocks are read, each found by its place in the template;
// nothing the document holds is. test/reader-slim.test.js proves the scripts are
// the same programs, and that no kept element loses a rule that matched it.

const EDITOR_NAME = /[.#]ed-|\[data-ed-/;

// The index just past the string, comment or bracket pair that starts at `i`.
function skip(css, i) {
  const c = css[i];
  if (c === '/' && css[i + 1] === '*') {
    const end = css.indexOf('*/', i + 2);
    return end < 0 ? css.length : end + 2;
  }
  if (c === '"' || c === "'") {
    for (let j = i + 1; j < css.length; j++) {
      if (css[j] === '\\') j++;
      else if (css[j] === c) return j + 1;
    }
    return css.length;
  }
  if (c === '(' || c === '[' || c === '{') {
    const close = { '(': ')', '[': ']', '{': '}' }[c];
    let j = i + 1;
    while (j < css.length && css[j] !== close) j = skip(css, j);
    return j + 1;
  }
  return i + 1;
}

function withoutComments(css) {
  let out = '';
  for (let i = 0; i < css.length;) {
    if (css[i] === '/' && css[i + 1] === '*') { i = skip(css, i); continue; }
    const quoted = css[i] === '"' || css[i] === "'";
    const next = quoted ? skip(css, i) : i + 1;
    out += css.slice(i, next);
    i = next;
  }
  return out;
}

// Commas inside brackets and strings do not separate.
function splitList(text) {
  const parts = [];
  let from = 0;
  for (let i = 0; i < text.length;) {
    if (text[i] === ',') { parts.push(text.slice(from, i)); from = ++i; } else i = skip(text, i);
  }
  return parts.concat(text.slice(from));
}

// Whether a selector can only match on the edit page. Inside :not() an editor
// name proves nothing; inside :is(), :where() and :has() every branch must be one.
function editorOnly(selector) {
  let own = '';
  for (let i = 0; i < selector.length;) {
    const next = skip(selector, i);
    if (selector[i] !== '(') { own += selector.slice(i, next); i = next; continue; }
    if (/:(?:is|where|has)$/.test(own) && splitList(selector.slice(i + 1, next - 1)).every(editorOnly)) return true;
    own += '()';
    i = next;
  }
  return EDITOR_NAME.test(own);
}

function readerRules(css) {
  let out = '';
  for (let i = 0; i < css.length;) {
    let j = i;
    while (j < css.length && css[j] !== '{' && css[j] !== ';') j = skip(css, j);
    if (css[j] !== '{') { out += css.slice(i, j + 1); i = j + 1; continue; }
    const head = css.slice(i, j);
    const end = skip(css, j);
    const body = css.slice(j + 1, end - 1);
    const at = /^\s*@([\w-]+)\s*([\w-]*)/.exec(head);
    if (at && /^(?:media|supports|container|layer)$/.test(at[1])) {
      const inner = readerRules(body);
      if (inner.trim()) out += head + '{' + inner + '}';
    } else if (at) {
      if (!(/keyframes$/.test(at[1]) && /^ed-/.test(at[2]))) out += css.slice(i, end);
    } else {
      const all = splitList(head);
      const kept = all.filter((s) => !editorOnly(s));
      if (kept.length === all.length) out += css.slice(i, end);
      else if (kept.length) out += /^\s*/.exec(head)[0] + kept.join(',').trim() + ' {' + body + '}';
    }
    i = end;
  }
  return out;
}

function slimCss(css) {
  const rules = readerRules(withoutComments(css));
  // The theme's colours for the edit page and the waveform editor, once no kept rule reads them.
  return rules.replace(/--md-(?:ed|wave)-[\w-]+: [^;{}]*; ?/g, (def) =>
    (rules.includes('var(' + def.slice(0, def.indexOf(':')) + ')') ? def : ''))
    .replace(/[ \t]+$/gm, '').replace(/\n{2,}/g, '\n');
}

// Whole-line comments only: finding one that follows code would need a parser.
function slimJs(js) {
  const out = [];
  let inBlock = false;
  for (const line of js.split('\n')) {
    const t = line.trim();
    if (inBlock) { inBlock = !t.endsWith('*/'); continue; }
    if (t === '' || t.startsWith('//')) continue;
    if (t.startsWith('/*') && (t.indexOf('*/') < 0 || t.indexOf('*/') === t.length - 2)) { inBlock = !t.endsWith('*/'); continue; }
    out.push(line);
  }
  return out.join('\n');
}

const memo = new Map();   // the same few blocks for every document
function once(fn, text) {
  let r = memo.get(text);
  if (r === undefined) {
    r = fn(text);
    if (memo.size >= 16) memo.clear();
    memo.set(text, r);
  }
  return r;
}

function replaceBlock(html, from, open, close, fn) {
  const start = from < 0 ? -1 : html.indexOf(open, from);
  const end = start < 0 ? -1 : html.indexOf(close, start);
  if (end < 0) throw new Error('slimReaderPage: ' + open + ' block not found');
  const at = start + open.length;
  return html.slice(0, at) + once(fn, html.slice(at, end)) + html.slice(end);
}

// A finished reader page. lastIndexOf: the document's text comes before all of them.
function slimReaderPage(html) {
  let out = replaceBlock(html, html.indexOf('</title>'), '<style>', '</style>', slimCss);
  const runtime = out.lastIndexOf('<!-- Reader runtime -->');
  out = replaceBlock(out, runtime, '<script type="text/javascript">', '</script>', slimJs);
  // Each of these data tags is followed by its script; a page may have neither.
  for (const data of ['<script id="md2doc-section-source"', '<script id="md2doc-theme-data"']) {
    const at = out.lastIndexOf(data);
    if (at > runtime) out = replaceBlock(out, at, '<script>', '</script>', slimJs);
  }
  return out;
}

module.exports = {
  THEME_TOKENS, KEEP_LITERALS, KEEP_RGBA, LINK_DARK, MERMAID_LIGHT_VARS, MERMAID_DARK_VARS,
  applyThemeTokens, themeCss, applyReaderTheme, EARLY_SCRIPT,
  slimReaderPage, slimCss, editorOnly,
};
