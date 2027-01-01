#!/usr/bin/env node
/**
 * md2doc.js — Markdown → HTML / PDF
 *
 * Handles:
 *   - WaveDrom timing diagrams  (```wavedrom blocks)
 *   - Mermaid diagrams          (```mermaid blocks)
 *   - GFM tables, code blocks, blockquotes
 *
 * Dependencies:
 *   npm install marked           # markdown parser
 *   npm install puppeteer        # PDF only — downloads Chromium (~170MB)
 *
 * Usage:
 *   node md2doc.js <input.md> <output.html>
 *   node md2doc.js <input.md> <output.pdf>
 */

'use strict';

const fs            = require('fs');
const path          = require('path');
const { fileURLToPath } = require('url');
const drawio        = require('./drawio.js');
const vsdx          = require('./vsdx.js');
const mermaidBake   = require('./mermaid-bake.js');
const { applyReaderTheme } = require('./theme/tokens');
const { slimReaderPage } = require('./reader-slim');
const { highlightCode } = require('./highlight');
const waveCodec    = require('./editor/wave-codec.js');
const waveOverflow = require('./wave-overflow.js');
const captions     = require('./captions.js');
const numbering    = require('./numbering.js');

// How long to let client-side WaveDrom / Mermaid scripts render before we
// snapshot the DOM (PDF print, or --bake-svg inert-SVG bake).
const DIAGRAM_RENDER_WAIT_MS = 2500;
// v3.26.0: the CLI's exit status when a PDF was asked for and no browser could
// be started (lib/editor/server.js's /api/export reads it).
const EXIT_NO_BROWSER = 3;
// ... and when a file cannot be read or written; it has printed the whole
// message, and bin/md2doc.js exits 1 without adding a line.
const EXIT_FILE = 4;

// v3.4.0 batch2 final review R9 — the deferred-diagram placeholders.
//
// A placeholder is written by the synchronous marked() pass and read back by
// an async post-pass roughly four thousand lines away in this same file
// (bakeDrawio / bakeGraphviz). The two sites used to agree only by
// character-for-character attribute ordering, and nothing failed if they
// drifted: a matcher that no longer matches collects zero jobs, the post-pass
// returns the string untouched, and the placeholder — which carries the
// base64 of the WHOLE source .drawio file or dot block — ships inside an
// empty div. Silent, and invisible to every test that only asserts on the
// baked shape.
//
// So the emitter and the matcher are both generated from one ordered field
// list. Adding, renaming or reordering an attribute changes both at once;
// there is no edit that can move one without the other.
//
// Two rules the field list relies on:
//   - every value must already be safe inside a double-quoted attribute —
//     base64 for anything free-form (the source, the alt text), digits for
//     the page index;
//   - a field is never omitted. A field with nothing to say carries the empty
//     string, so the matcher's arity is fixed and "this one had no alt text"
//     cannot degrade into a no-match.
function makePlaceholderShape(className, fields) {
  const open = `<div class="${className}" `;
  const quoteRe = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, (c) => '\\' + c);
  return {
    // `probe` is the cheap "is there anything to do at all?" test the bake
    // passes run before doing any work. Derived from the first field rather
    // than spelled out again, for the same no-drift reason as `re`.
    probe: new RegExp(quoteRe(fields[0][0]) + '='),
    html(values) {
      return open + fields.map((f, i) => `${f[0]}="${values[i]}"`).join(' ') + '></div>';
    },
    re: new RegExp(
      quoteRe(open) + fields.map((f) => quoteRe(f[0]) + '="' + f[1] + '"').join(' ') + '><\\/div>',
      'g'),
  };
}

const DRAWIO_PLACEHOLDER = makePlaceholderShape('drawio', [
  ['data-drawio-src',  '([^"]*)'],
  ['data-drawio-page', '(\\d+)'],
  // 'drawio' (XML text) or 'vsdx' (the file's bytes), both base64 in -src.
  ['data-drawio-kind', '(drawio|vsdx)'],
  // 1 when the reference names a page: only that page goes into the output.
  // 2: it names one the file has not, and page 1 stands in for it.
  ['data-drawio-only', '([012])'],
  // v3.4.0 batch2 final review R5 — the markdown author's alt text, base64 of
  // the already-HTML-escaped string marked hands us, so it survives the trip
  // to bakeDrawio() and becomes the baked box's accessible name.
  ['data-drawio-alt',  '([^"]*)'],
]);

const GRAPHVIZ_PLACEHOLDER = makePlaceholderShape('graphviz', [
  ['data-graphviz-src', '([^"]*)'],
]);

function firstExistingPath(candidates) {
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch (_) {
      // Ignore invalid candidates and continue probing fallbacks.
    }
  }
  return null;
}

// A file of an installed package by its path. require.resolve first; when the
// package's `exports` map does not list that path (wavedrom 3.6+ lists only
// ".", "./package.json" and "./skins/*", so `wavedrom/wavedrom.min.js` is
// ERR_PACKAGE_PATH_NOT_EXPORTED), the file itself inside the package folder
// Node would load the package from. The Windows zip's node_modules has no
// package.json (windows/bundle.js), so there the first try finds it; the
// bundle's scanner resolves these literals with the same fallback.
function safeResolve(modulePath) {
  try {
    return require.resolve(modulePath);
  } catch (_) {
    return packageFileOutsideExports(modulePath);
  }
}
function packageFileOutsideExports(modulePath) {
  const m = /^((?:@[^/]+\/)?[^/@.][^/]*)\/(.+)$/.exec(modulePath);
  if (!m) return null;
  for (const dir of require.resolve.paths(m[1]) || []) {
    const root = path.join(dir, m[1]);
    if (!fs.existsSync(path.join(root, 'package.json'))) continue;
    const file = path.join(root, m[2]);
    return fs.existsSync(file) ? file : null;
  }
  return null;
}

function inlineScriptTag(sourcePath, engine) {
  if (!sourcePath) {
    return null;
  }
  const marker = engine ? ` data-md2doc-diagram-engine="${engine}"` : '';
  return `<script type="text/javascript"${marker}>\n${fs.readFileSync(sourcePath, 'utf8')}\n</script>`;
}

// wavedrom 3.6.1+ has an `exports` map that does not list
// `wavedrom/wavedrom.min.js` (the browser engine): safeResolve() finds it in
// the package folder (above). The hard guard further down still exits 1 when
// either file is really missing.
const localWaveDromSkin = firstExistingPath([
  process.env.WAVEDROM_SKIN_JS,
  safeResolve('wavedrom/skins/default.js'),
]);

const localWaveDromJs = firstExistingPath([
  process.env.WAVEDROM_JS,
  safeResolve('wavedrom/wavedrom.min.js'),
]);

const localMermaidJs = firstExistingPath([
  process.env.MERMAID_JS,
  safeResolve('mermaid/dist/mermaid.min.js'),
]);

if (!localMermaidJs || !localWaveDromJs || !localWaveDromSkin) {
  console.error('[ERROR] bundled diagram runtime missing — reinstall dependencies with `npm install`');
  process.exit(1);
}

const waveDromSkinTag = inlineScriptTag(localWaveDromSkin, 'wavedrom');
const waveDromTag     = inlineScriptTag(localWaveDromJs, 'wavedrom');
const mermaidScriptTag = inlineScriptTag(localMermaidJs, 'mermaid');

// v3.8.0 (design review item 5): mermaid in md2doc's link blue on a light
// tint, the body font, white edge labels. Shared by the reader init below and
// the edit-mode init hook so both modes draw the same diagram.
const MERMAID_CONFIG_JS = "theme: 'base', themeVariables: { fontFamily: '-apple-system, BlinkMacSystemFont, \"Segoe UI\", Arial, \"Microsoft JhengHei\", sans-serif', primaryColor: '#eaf2fd', primaryBorderColor: '#0969da', primaryTextColor: '#1f2328', lineColor: '#57606a', secondaryColor: '#f6f8fa', tertiaryColor: '#ffffff', edgeLabelBackground: '#ffffff' }";

const mermaidInitTag = `<script type="text/javascript" data-md2doc-diagram-engine="mermaid">
  if (typeof mermaid !== 'undefined') {
    mermaid.initialize({ startOnLoad: true, ${MERMAID_CONFIG_JS} });
  }
</script>`;

// ── Markdown → HTML body ─────────────────────────────────────────────────────
// Use a custom renderer to intercept fenced code blocks before marked escapes
// their content. This is the correct approach — pre-processing the raw markdown
// string causes marked to re-parse the injected HTML and mangle indented lines.
// Self-contained KaTeX stylesheet: inline katex.min.css with each woff2 @font-face
// rewritten to a base64 data: URI and the woff/ttf alternates stripped, so a
// math-bearing HTML prints offline (and in puppeteer PDF) with no font fetch.
// Built lazily — only when a document actually contains math.
function buildKatexStyleTag() {
  const cssPath = require.resolve('katex/dist/katex.min.css');
  const fontDir = path.join(path.dirname(cssPath), 'fonts');
  let css = fs.readFileSync(cssPath, 'utf8');
  css = css.replace(/url\(fonts\/(KaTeX_[\w-]+)\.woff2\)/g, (_, name) => {
    const b64 = fs.readFileSync(path.join(fontDir, `${name}.woff2`)).toString('base64');
    return `url(data:font/woff2;base64,${b64})`;
  });
  // Drop the now-redundant woff/ttf src alternates (woff2 is universal in modern
  // browsers + puppeteer Chromium), so nothing references the on-disk font files.
  css = css.replace(/,url\(fonts\/[\w-]+\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g, '');
  return `<style data-md2doc-math>${css}</style>`;
}

// ── marked setup (installed once at require time) ───────────────────────────
// marked.use() has no de-dup: it unshifts a fresh copy of these tokenizers
// into marked's shared/global extension registry on every call. These two
// extensions don't depend on any per-document state (mdText/srcPath), so they
// are installed exactly once here rather than inside renderMarkdown() — doing
// it per-call would grow the registry unboundedly in a long-lived process
// (the editor server calls renderMarkdown() once per edit).
let marked, Renderer, specSyntax;
// v3.29.0 (3C): md2doc's inline `$…$` / `$$…$$` rule. marked-katex-extension's
// own (lib/index.cjs inlineRule) reads a `$` only after a space (or the start
// of the text) and closes it only before a space, the end, or one of
// `?!.,:？！。，：`. Chinese is written without spaces, so a CJK character or
// any fullwidth punctuation counts on both sides too. Currency stays text:
// `$5 和 $6 元` and `價格$5和$6元` close before a digit, which neither rule
// accepts. lib/editor/inline-md.js's settleMathChips() writes against this
// same rule (CJK_MATH_NEIGHBOUR there; a unit row keeps the two equal).
const CJK_MATH_NEIGHBOUR = /[\u2E80-\u2FFF\u3000-\u303F\u3040-\u30FF\u3100-\u312F\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]/;
const INLINE_MATH_RULE = new RegExp('^(\\${1,2})(?!\\$)((?:\\\\.|[^\\\\\\n])*?(?:\\\\.|[^\\\\\\n\\$]))\\1(?=[\\s?!\\.,:？！。，：]|' +
  CJK_MATH_NEIGHBOUR.source + '|$)');
function inlineMathExtension() {
  return {
    name: 'inlineKatex',
    level: 'inline',
    start(src) {
      let from = 0;
      for (;;) {
        const i = src.indexOf('$', from);
        if (i === -1) return undefined;
        const prev = i === 0 ? '' : src.charAt(i - 1);
        if ((i === 0 || prev === ' ' || CJK_MATH_NEIGHBOUR.test(prev)) && INLINE_MATH_RULE.test(src.slice(i))) return i;
        from = i + 1;
        while (src.charAt(from) === '$') from++;
      }
    },
    tokenizer(src) {
      const m = INLINE_MATH_RULE.exec(src);
      if (!m) return undefined;
      return { type: 'inlineKatex', raw: m[0], text: m[2].trim(), displayMode: m[1].length === 2 };
    },
    renderer(token) {
      return require('katex').renderToString(token.text, { throwOnError: false, displayMode: token.displayMode });
    },
  };
}
// v3.13.1 (T9b): set by renderMarkdown() around its synchronous parse — see the
// blockKatex renderer below. Null at every other time.
let blockMathText = null;
// v3.29.0 (3b): true while renderMarkdown() draws the edit page (see the
// inlineKatex renderer below).
let inlineMathChips = false;
// On the edit page `~x~` and `^x^` say how they were written, so that they are
// written back that way and an html <sub> / <sup> as the tag it was
// (lib/editor/inline-md.js).
const markSpelling = (c) => (inlineMathChips ? ' data-md2doc-mark="' + c + '"' : '');
try {
  ({ marked, Renderer } = require('marked'));
  // v3.15.0 B2 fix round 1 (R56): the empty to-do token rule, shared with the
  // editor's block map — see lib/task-items.js.
  require('./task-items.js');
  // v3.28.0: front matter, footnotes and callouts, shared with the editor's
  // block map the same way (lib/spec-syntax.js).
  specSyntax = require('./spec-syntax.js');

  // Code-aware subscript / superscript as marked inline extensions.
  // The old raw-text pre-pass (mdPre.replace(/~([^~]+)~/...)) ran BEFORE marked
  // tokenised, so it rewrote ~NOT / ^XOR operators inside fenced, indented and
  // inline code into <sub>/<sup> (96 such mangles in one RTL spec). As inline
  // extensions marked tokenises code first, so these never fire inside code.
  // The tokenizer also requires a single whitespace-free token (~x~ / ^x^), so
  // spaced operator expressions (~a & ~b, a ^ b) and lone operators (2^24, ~rst)
  // stay literal even in prose — only a genuine subscript/superscript converts.
  marked.use({
    extensions: [
      {
        name: 'subscript',
        level: 'inline',
        start(src) { const i = src.indexOf('~'); return i < 0 ? undefined : i; },
        tokenizer(src) {
          const m = /^~(?=\S)([^~\s\n]+)~/.exec(src);
          if (m) {
            return { type: 'subscript', raw: m[0], text: m[1],
                     tokens: this.lexer.inlineTokens(m[1]) };
          }
        },
        renderer(token) { return '<sub' + markSpelling('~') + '>' + this.parser.parseInline(token.tokens) + '</sub>'; },
      },
      {
        name: 'superscript',
        level: 'inline',
        start(src) { const i = src.indexOf('^'); return i < 0 ? undefined : i; },
        tokenizer(src) {
          const m = /^\^(?=\S)([^^\s\n]+)\^/.exec(src);
          if (m) {
            return { type: 'superscript', raw: m[0], text: m[1],
                     tokens: this.lexer.inlineTokens(m[1]) };
          }
        },
        renderer(token) { return '<sup' + markSpelling('^') + '>' + this.parser.parseInline(token.tokens) + '</sup>'; },
      },
    ],
  });

  // v3.17.9 D8: `[[ref-id, §sub]]` → a clickable citation, as an inline
  // extension for the same reason as sub / sup above. It was a raw-text
  // pre-pass over the whole file (mdPre), which rewrote it inside code spans,
  // fenced code, HTML comments and tag attributes too: the code then showed
  // the anchor's HTML as text, and the editor wrote that HTML back into the
  // file on the first edit of the block. `text` is the anchor's visible text,
  // escaped as the old html + text tokens were, so heading ids and the
  // search index read the same strings as before. The body is literal: no
  // bold / code / escapes inside a citation any more (the pre-pass left them
  // to marked), which is what the editor writes back (isCitationEligible).
  const escCiteAttr = (s) => String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  marked.use({
    extensions: [{
      name: 'citation',
      level: 'inline',
      // No start(): marked's inline text rule already stops before every
      // `[`, and this tokenizer is tried there. A start() that searched the
      // rest of the paragraph for `[[` ran once per text token (re-review
      // round 3 C3: quadratic, a 32000-character paragraph of `[a] ` took 0.2 s).
      tokenizer(src) {
        const m = /^\[\[([^\]\n]+)\]\]/.exec(src);
        if (!m) return undefined;
        const body = m[1].trim();
        return { type: 'citation', raw: m[0], body, slug: body.split(',', 1)[0].trim(),
                 text: '[' + escCiteAttr(body) + ']' };
      },
      renderer(token) { return `<a href="#${escCiteAttr(token.slug)}">${token.text}</a>`; },
    }],
  });
  // A citation inside a link label or an image alt: marked's label allows one
  // nested bracket level and `[[...]]` is two, so `[see [[ref]]](#sec)` fell
  // apart into text (the old pre-pass had removed one level first). Each
  // citation in the label is masked as `\u0000[body]\u0000` (same length, one
  // level), marked's own link tokenizer reads the masked text, and the link's
  // raw / label come back from the real source: a link's label is re-lexed, so
  // its citations render; an image's alt is the citations' visible text.
  // A `[[` after an odd backslash run is escaped text, not a citation (the
  // inline lexer reads `\[` as a literal bracket), so it is left unmasked.
  // The mask is the regex /(\\*)\[\[([^\]\n]+)\]\]/g scanned by hand, in
  // one pass (re-review round 3 C3): the tokenizer runs at every `[` of a
  // paragraph, and the regex let each unclosed `[[` scan to the end of its
  // line, so one 8000-character line of `[[a ` took 10 s. `stop` is the
  // first `]` or newline at or after a body's start; it only moves forward.
  const maskCitations = (s) => {
    let out = '';
    let from = 0;
    let stop = -1;
    for (let p = s.indexOf('[['); p !== -1; p = s.indexOf('[[', p)) {
      if (stop < p + 2) {
        stop = p + 2;
        while (stop < s.length && s[stop] !== ']' && s[stop] !== '\n') stop++;
      }
      if (stop === p + 2 || s[stop] !== ']' || s[stop + 1] !== ']') { p++; continue; }
      let bs = 0;
      while (p - bs - 1 >= from && s[p - bs - 1] === '\\') bs++;
      out += bs % 2 ? s.slice(from, stop + 2) : s.slice(from, p) + '\u0000[' + s.slice(p + 2, stop) + ']\u0000';
      from = p = stop + 2;
    }
    return from ? out + s.slice(from) : s;
  };
  // Where the label of a link (or alt of an image) starting at `src` ends:
  // the index of its closing `]`, or -1. marked's label allows escapes, code
  // spans (at its own level only: inside a nested bracket a backtick is a
  // plain character, re-review round 4) and one nested bracket level, and a
  // masked citation is one level,
  // so deeper than three raw levels is no label of marked's. Bounded so that
  // a call costs about the distance to the next brackets: the tokenizer runs
  // at the start of every token of a paragraph (re-review round 3 C3).
  const labelEnd = (src) => {
    const start = src[0] === '!' ? 1 : 0;
    if (src[start] !== '[') return -1;
    let depth = 0;
    for (let i = start; i < src.length; i++) {
      const ch = src[i];
      if (ch === '\\') i++;
      else if (ch === '`' && depth === 1) { const k = src.indexOf('`', i + 1); if (k !== -1) i = k; }
      else if (ch === '[') { if (++depth > 3) return -1; }
      else if (ch === ']') { if (--depth === 0) return i; }
    }
    return -1;
  };
  const defaultLink = marked.Tokenizer.prototype.link;
  marked.use({ tokenizer: { link(src) {
    // only an inline link or image whose label holds a `[[` is read here; a
    // citation in its href or title stays literal (unmasked), as it is in a
    // link whose label cites nothing (re-review round 3 C4)
    const e = labelEnd(src);
    if (e === -1 || src[e + 1] !== '(' || src.lastIndexOf('[[', e) === -1) return false;
    const masked = maskCitations(src.slice(0, e + 1)) + src.slice(e + 1);
    const tok = defaultLink.call(this, masked);
    if (!tok || tok.raw.indexOf('\u0000') === -1) return false;
    // a mask byte past the label means the scan disagreed with marked's
    // label; leave the link to marked rather than leak the byte
    if ((tok.href && tok.href.indexOf('\u0000') !== -1) || (tok.title && tok.title.indexOf('\u0000') !== -1)) return false;
    tok.raw = src.slice(0, tok.raw.length);
    if (tok.type === 'image') { tok.text = tok.text.replace(/\u0000/g, ''); return tok; }
    // The label is lexed with its escapes in place (marked unescapes `\[`
    // first, which would turn an escaped `\[[x]]` back into a citation).
    const cap = this.rules.inline.link.exec(masked);
    const label = src.substr(1, cap[1].length);
    this.lexer.state.inLink = true;
    tok.text = label.replace(/\\([\[\]])/g, '$1');
    tok.tokens = this.lexer.inlineTokens(label);
    this.lexer.state.inLink = false;
    return tok;
  } } });

  // $$…$$ (display) and $…$ (inline) math via KaTeX. marked tokenizes code
  // spans/fences first, so $ inside code stays literal; the extension's
  // default no-space-adjacency rules keep prose currency ($5 to $10) unrendered.
  const markedKatex = require('marked-katex-extension');
  // v3.29.0 (3C, owner decision 2026-12-16): the inline rule is md2doc's own,
  // the extension's (inlineMathRule()) plus CJK characters and fullwidth
  // punctuation as neighbours of the `$` delimiters, so `寬度$W$為` is a
  // formula in the reader, the PDF and the edit page alike. The block rule
  // stays the extension's.
  const katexExt = markedKatex({ throwOnError: false });
  katexExt.extensions = katexExt.extensions.filter((x) => x.name !== 'inlineKatex');
  marked.use(katexExt);
  marked.use({ extensions: [inlineMathExtension()] });
  // v3.13.1 (T9b): a $$ block renders through the extension's own renderer,
  // which the per-call renderer overrides never reach, so the search index
  // would miss it. This one hands its TeX to the render in progress, then
  // returns false so the extension's renderer still draws the formula.
  marked.use({ extensions: [{ name: 'blockKatex', renderer(token) {
    if (blockMathText) blockMathText(token.text);
    return false;
  } }] });
  // v3.29.0 (3b): on the edit page an inline formula is one atomic chip, so
  // the paragraph around it stays editable in place. The chip carries its
  // own source bytes (`$…$` as written); lib/editor/inline-md.js writes them
  // back verbatim, and the client's popover rewrites them. Reader: untouched
  // (false hands the token to the extension's own renderer).
  marked.use({ extensions: [{ name: 'inlineKatex', renderer(token) {
    if (!inlineMathChips) return false;
    const katex = require('katex');
    return '<span class="ed-math" data-md2doc-math="' + escText(token.raw) + '" contenteditable="false">' +
      katex.renderToString(token.text, { throwOnError: false, displayMode: token.displayMode }) + '</span>';
  } }] });
} catch (e) {
  console.error('[ERROR] marked not found — install with: npm install marked');
  console.error(e.message);
  process.exit(1);
}

// S1: render one list token into a FLAT sequence of per-li ed-block HTML.
// There is NO <ul>/<ol> container and no <li> — every list item, at every
// depth, is a top-level `<div class="ed-block" data-block-type="li">` sibling
// of every other block, and nesting is carried by `data-indent` alone.
//
// `biRef` is a shared box that advances through blocks[] in the same DFS order
// as blockmap.js pushListItemBlocks:
//   1. Push the item's own block.
//   2. Recurse into that item's nested child lists, left-to-right.
//   3. Move on to the next sibling item.
// The ONLY change from the pre-S1 nested renderer is WHERE the child HTML
// lands — as a sibling in the same output array, never inside the parent's
// element.
//
// RULING F-L is unchanged: use marked.Parser.parseInline ONLY when the item is
// tight (!item.loose) AND its own non-list tokens are exactly one 'text' token.
// In every other case emit marked.parser(ownTokens) so that loose items keep
// their <p> wrapper — list-md.js detects loose items by the <p> and flags them
// unsupported per-li (spec §8). Stripping the <p> would be silent data-shape
// corruption on the first edit.
//
// The marker's TEXT is deliberately NOT written into the HTML: a `.ed-li-marker`
// span is emitted empty and CSS draws the bullet / ordinal / checkbox, so
// renumbering a run never has to redraw the DOM. Two hooks exist purely for
// that CSS (they have no consumer inside this function, and none in this
// task — see the S1 plan's controller note R1):
//   * `style="--ed-indent:<indent>"` — the indent custom property.
//   * `data-run-start="1"` on the FIRST block of every run — where an ordered
//     list's CSS counter must reset.
// `data-run-start` uses spec §3.8's run rule, and it is the SAME rule
// lib/editor/list-md.js's serializeBlocks() applies when it restarts an
// ordinal: a run starts when the previous block is not an li, OR is shallower,
// OR is at the same depth with a different data-list-type. Deeper items never
// break the run they are nested under, which is why `types` (the last list
// type seen AT EACH DEPTH) is consulted rather than the immediately previous
// block — a nested item sitting between two same-depth items must not make a
// list-type change invisible. If this and serializeBlocks() ever disagree, the
// symptom is wrong ordinals or a wrong commit range.
//
// THIRD hook, and a spec gap this task had to close: `data-list-start="1"` on
// the first block of EVERY marked list token, at every depth. Spec §3.8's three
// operational rules cannot separate two ADJACENT lists of the same type —
// `marked.lexer('- a\n* c\n')` returns TWO list tokens (a bullet-char change
// starts a new list, blank line or not) whose blocks are all
// data-indent="0" data-list-type="ul", i.e. indistinguishable to rules (a),
// (b) and (c). Before flattening, the two <ul> roots carried that distinction;
// afterwards nothing did, and a run scan merged them — re-markering and
// re-flowing a list the user never touched. The renderer is the only place
// that still knows where marked's token boundaries were, so it stamps them,
// and the client's run scan treats the attribute as rule (d): a run never
// crosses a data-list-start AT ITS OWN DEPTH.
//
// "Every token", not "every TOP-LEVEL token": the same delimiter-change shape
// nests. `- a / (2sp)1. x / (2sp)1) y / - d` is an outer ul plus TWO nested ol
// tokens, and stamping only the outer one renumbered `1) y` to `2. y`.
// listRunOf() spans the outermost run PLUS its subtrees, so a nested token
// boundary is always inside a span serializeBlocks() is handed — the earlier
// claim that a cross-list span could never reach it was wrong.
function liRunStartsHere(runState, b) {
  const prev = runState.prevLi;
  const isStart = !prev || b.indent > prev.indent || runState.types[b.indent] !== b.listType;
  for (let k = runState.types.length - 1; k > b.indent; k--) runState.types[k] = undefined;
  runState.types[b.indent] = b.listType;
  runState.prevLi = b;
  return isStart;
}

// A new list TOKEN closes every run open at its own depth or deeper, and
// leaves the shallower ones alone — the depths ABOVE a nested sublist are
// still inside the same enclosing list, so `- a / (2sp)1. x / - d` must not
// treat `- d` as opening a new top-level run.
function resetLiRunStateAtDepth(runState, indent) {
  runState.types.length = Math.min(runState.types.length, indent);
}

// Rule (c): any non-li block terminates every open run, at every depth.
function resetLiRunState(runState) {
  runState.prevLi = null;
  runState.types = [];
}

// v3.18.0 (design §2.2): a continuation paragraph's block. A `text` token is
// reshaped into a paragraph token first, so renderer.paragraph indexes it once
// for search and emits the <p>, exactly as for a top-level paragraph.
function asParagraphToken(tk) {
  if (tk.type === 'paragraph') return tk;
  const text = typeof tk.text === 'string' ? tk.text : '';
  return { type: 'paragraph', raw: tk.raw, text, tokens: tk.tokens || marked.Lexer.lexInline(text) };
}

function renderContinuationBlock(seg, b, biRef, parts) {
  // The item's code: drawn where it stands, never typed in as text.
  if (seg.kind === 'held') {
    parts.push('<div class="ed-block" data-block-id="' + b.id + '" data-block-type="paragraph" data-list-para="1" data-held="1"' +
      ' data-indent="' + b.indent + '" style="--ed-indent:' + b.indent + '">' + marked.parser([seg.token]).trim() + '</div>');
    return;
  }
  const tk = asParagraphToken(seg.token);
  const inner = biRef.parsePara ? biRef.parsePara(tk) : marked.parser([tk]);
  // The same svg-plate test as a top-level paragraph (biRef.paraSvgPlate is
  // set by renderMarkdown, where that test lives).
  const plate = biRef.paraSvgPlate ? biRef.paraSvgPlate(tk) : /<svg[\s>]/i.test(String(tk.raw || ''));
  parts.push(
    `<div class="ed-block" data-block-id="${b.id}" data-block-type="paragraph" data-list-para="1"` +
    ` data-indent="${b.indent}" style="--ed-indent:${b.indent}"` + (plate ? ' data-svg-plate="1"' : '') + '>' +
    inner + '</div>'
  );
}

// `inheritedDegraded` mirrors blockmap.js's `inheritedUnlocatable`: inside a
// degraded subtree no item is split, in either walk.
// v3.24.0: a task item's checkbox is named by the item's own text, so a screen
// reader says what is being checked. `html` is the item's rendered text; the
// answer is its plain text, whitespace collapsed, escaped for an attribute
// value. The edit page's client.js builds the same string for a new item from
// the surface's textContent (liCheckLabel()).
function taskLabelOf(html) {
  const text = String(html || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, '\u00a0')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderEditModeList(listToken, blocks, biRef, out, inheritedDegraded) {
  const parts = out || [];
  // EVERY list token begins a new list, at whatever depth it sits: close the
  // runs open at that depth and below (never the shallower ones — see
  // resetLiRunStateAtDepth) so this token's first block is stamped, then stamp
  // it. The token's depth is its first item's block indent; the render walk and
  // blockmap.js consume blocks[] in lockstep, so blocks[biRef.v] is that block.
  let listStart = true;
  const firstBlock = blocks[biRef.v];
  resetLiRunStateAtDepth(biRef, firstBlock ? firstBlock.indent : 0);
  // v3.18.0: the same continuationPlan() blockmap.js's pushListItemBlocks()
  // calls, so both walks split the same items in the same order.
  const { continuationPlan, listLooseIgnoringContinuations } = require('./editor/blockmap.js');
  const { endsInStrayCloser } = require('./task-items.js');
  const plans = listToken.items.map((item) => (inheritedDegraded ? null : continuationPlan(item)));
  // v3.11 (batch-2 §6): marked's own looseness for this list token, read
  // by the lexer off the source (a blank line between items). The editor
  // gives a NEW neighbour in this list the same spacing. v3.18.0 PR-4 (as
  // revised by R14): the blank lines inside an item that belong to a
  // continuation do not count, the one separating two items does (see
  // listLooseIgnoringContinuations()); a token with no planned item keeps
  // marked's answer.
  const looseAttr = listLooseIgnoringContinuations(listToken, plans) ? ' data-list-loose="1"' : '';
  listToken.items.forEach((item, itemIdx) => {
    const b = blocks[biRef.v++];
    // Lockstep, loud on ORDER as well as count (the count guard sits at the
    // end of renderMarkdown's walk): an item must meet an li record, a
    // continuation a listPara record.
    if (!b || b.type !== 'li') {
      throw new Error('edit-mode render expected an li block at ' + (biRef.v - 1) + ', the block map has ' + (b ? b.type : 'none'));
    }
    const plan = plans[itemIdx];
    // A planned item's own block holds its head only (the first own token);
    // its continuations are blocks of their own below.
    const ownTokens = plan ? [item.tokens[0]] : item.tokens.filter((tk) => tk.type !== 'list');
    let inner;
    if (!item.loose && ownTokens.length === 1 && ownTokens[0].type === 'text') {
      // Tight item with a single text token: use static parseInline to get
      // clean inline HTML without a <p> wrapper. parseInline never reaches the
      // block renderers, so the item's text is indexed for search here
      // (v3.13.1 T9b; biRef.indexInline is set by renderMarkdown).
      if (biRef.indexInline) biRef.indexInline(ownTokens[0].tokens);
      inner = marked.Parser.parseInline(ownTokens[0].tokens);
    } else {
      // Loose item or non-standard own-token shape: use marked.parser, which
      // emits block-level HTML (including <p> for loose items). The <p>
      // presence is load-bearing for list-md.js's loose-item detection.
      // Trimmed because the surface is `white-space: pre-line` (see the CSS):
      // marked pretty-prints a trailing "\n" after the closing tag, which is
      // insignificant to every serializer (list-md.js drops it via isBlankText)
      // but would render as a phantom blank line inside the item.
      // biRef.parseItem (renderMarkdown) is marked.parser with the search
      // index told that a text run here is wrapped in a made-up paragraph,
      // as in a loose item, so each item is indexed once (v3.13.1 T9b).
      inner = (biRef.parseItem ? biRef.parseItem(ownTokens) : marked.parser(ownTokens)).trim();
    }
    // The receiving half of list-md.js's SETEXT ESCAPE (see
    // escapeSetextHazard() there): an empty list item that is the first child
    // of a deeper nesting is written to disk as `- <U+200B>`, because a bare
    // `-` on that line is a setext H2 underline for the parent's own text and
    // destroys both blocks. The zero-width space is the serializer's, not the
    // user's, so it is taken back off here — the surface renders EMPTY, which
    // is what keeps the next keystroke from landing next to an invisible
    // character and writing it back out inside the user's own text.
    // v3.18.0 T3: the same device marks an empty item followed by its own
    // continuation paragraph (list-md.js, ruling R15); that item is loose, so
    // its head arrives as one paragraph holding only the escape.
    if (/^(?:<p>)?\u200b+(?:<\/p>)?$/.test(inner)) inner = '';
    // A closing tag the item's lines end with shows nothing, and the break in front
    // of it would: the browser took that break along with a selected item.
    // So does one below the item's child list, which no block holds.
    const closerBelow = !plan && ownTokens.length > 1 && ownTokens[ownTokens.length - 1].type === 'html' &&
      endsInStrayCloser(ownTokens.map((tk) => tk.raw).join('\n').trimEnd().split('\n'));
    if (b.closer || closerBelow) inner = inner.replace(/\s*<\/[a-z]+[ \t]*>\s*$/i, '');
    // v3.24.0: the checkbox is named by its item's text (aria-label, last, so
    // client.js's buildLiCheckbox() writes the same bytes for a new item).
    const check = b.task
      ? `<span class="ed-li-check" data-checked="${b.checked ? 1 : 0}" role="checkbox" aria-checked="${!!b.checked}" aria-label="${taskLabelOf(inner)}"></span>`
      : '';
    // v3.17.3 C10: an svg in the item's own text gets the same white plate
    // in dark as a top-level svg block (the attribute is read by the dark CSS).
    const svgPlate = ownTokens.some((tk) => /<svg[\s>]/i.test(String(tk.raw || ''))) ? ' data-svg-plate="1"' : '';
    const runStart = liRunStartsHere(biRef, b) ? ' data-run-start="1"' : '';
    const listStartAttr = listStart ? ' data-list-start="1"' : '';
    // v3.18.6 B2: an ordered list that does not start at 1 ("3. c") keeps its
    // number: its first item carries it, the editor's counter starts there and
    // list-md.js's planRuns() writes from it. Edited, it was written from 1.
    const olStart = listStart && listToken.ordered && typeof listToken.start === 'number' && listToken.start !== 1
      ? listToken.start : null;
    const olStartAttr = olStart === null ? '' : ' data-ol-start="' + olStart + '"';
    const olStartStyle = olStart === null ? '' : ';counter-reset:ed-ol-' + b.indent + ' ' + (olStart - 1);
    listStart = false;
    parts.push(
      `<div class="ed-block" data-block-id="${b.id}" data-block-type="li"` +
      ` data-list-type="${b.listType}" data-task="${b.task ? 1 : 0}" data-indent="${b.indent}"` +
      runStart + listStartAttr + olStartAttr + looseAttr + svgPlate + ` style="--ed-indent:${b.indent}${olStartStyle}">` +
      `<span class="ed-li-marker" aria-hidden="true"></span>` + check +
      `<div class="ed-li-text">${inner}</div>` +
      `</div>`
    );
    // Recurse into nested child lists AFTER this item's block (matches
    // pushListItemBlocks order: own block -> nested lists -> next sibling).
    // The child HTML is pushed into the SAME array, as a SIBLING.
    if (plan) {
      // v3.18.0: continuations and child lists in source order. A
      // continuation closes the runs at its depth and deeper (the list below
      // it starts a new run) and leaves the shallower ones open; it does not
      // touch prevLi.
      plan.segs.forEach((seg) => {
        if (seg.kind === 'list') {
          renderEditModeList(seg.token, blocks, biRef, parts, false);
          return;
        }
        const cb = blocks[biRef.v++];
        if (!cb || !cb.listPara) {
          throw new Error('edit-mode render expected a continuation block at ' + (biRef.v - 1) + ', the block map has ' + (cb ? cb.type : 'none'));
        }
        resetLiRunStateAtDepth(biRef, cb.indent);
        renderContinuationBlock(seg, cb, biRef, parts);
      });
      return;
    }
    item.tokens.filter((tk) => tk.type === 'list')
      .forEach((ct) => renderEditModeList(ct, blocks, biRef, parts, !!b.unlocatable));
  });
  return parts;
}

// <html lang> for a rendered document (v3.8.0, design review item 2).
// Tagged zh-Hant when Han characters are at least 10% of (CJK characters +
// Latin words), counted outside code; when kana is at least 20% of
// (Han + kana) it is ja, and when Hangul is at least 20% of (Han + Hangul)
// it is ko (both still need CJK to be 10% of the prose). Measured 2026-10-01: English docs
// (README, CLAUDE.md) <= 0.013, mixed zh/en specs in mac_top/docs >= 0.237,
// so 0.10 leaves a wide margin on both sides. Traditional vs Simplified is
// not detected: every Chinese document this tool renders today is zh-Hant.
const LANG_TAG_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
function detectDocLang(mdText) {
  const prose = String(mdText)
    // Fences are anchored to line starts (up to 3 spaces of indent) and the
    // closing fence must be at least as long as the opening one, so an inline
    // mention of the marker, or a shorter marker line inside a longer fence,
    // cannot swallow the prose around it. Backticks are written as x60 escapes.
    .replace(/^ {0,3}(\x60{3,})[^\n\x60]*\n[\s\S]*?^ {0,3}\1\x60*[ \t\r]*$/gm, '')
    .replace(/^ {0,3}(~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1~*[ \t\r]*$/gm, '')
    .replace(/\x60[^\x60\n]*\x60/g, '');
  const han = (prose.match(/[\u3400-\u9fff]/g) || []).length;
  const kana = (prose.match(/[\u3040-\u30ff]/g) || []).length;
  const hangul = (prose.match(/[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/g) || []).length;
  const words = (prose.match(/[A-Za-z]+/g) || []).length;
  // Kana or Hangul only count as Japanese or Korean when CJK text is the bulk
  // of the document at all (same 10% floor as zh-Hant); one stray の in an
  // English or Chinese document must not flip its language.
  const cjk = han + kana + hangul;
  if (cjk + words === 0) return 'en';
  if (cjk / (cjk + words) >= 0.10) {
    if (kana / (han + kana) >= 0.2) return 'ja';
    if (hangul / (han + hangul) >= 0.2) return 'ko';
  }
  return (han + kana) / (han + kana + words) >= 0.10 ? 'zh-Hant' : 'en';
}

// v3.21.1 / v3.26.0: what screenshot mode hides, written ONCE. The reader's
// own chrome (its capture rule hides it on the reader page and on the edit
// page) and the editor's chrome (edit page only). Since v3.26.0 the edit page's
// @media print block hides the same two lists (printing the edit page with
// Ctrl+P printed the toolbar on every page), so the selectors live here and
// both rules are generated from them: a control added to one list is hidden
// in both places.
const CAPTURE_HIDE_READER = Object.freeze(['.reader-sidebar', '.sidebar-splitter', '.sidebar-scrim', '.mobile-bar', '.md2doc-theme-toggle', '.skip-link']);
const CAPTURE_HIDE_EDITOR = Object.freeze([
  '.ed-toolbar', '.ed-toolbar-menu', '.ed-handle', '.ed-insert', '.ed-handle-menu', '.ed-handle-submenu',
  '.ed-seltb', '.ed-slash-menu', '.ed-te-grip', '.ed-te-menu', '.ed-tb-insert', '.ed-imgtb', '.ed-linkbar', '.ed-mathpop',
  '.ed-linkcard', '.ed-code-chips', '.ed-code-langmenu', '.ed-diagram-edit-btn', '.ed-wave-edit-btn',
  '.ed-block-drop-indicator', '.ed-te-drop-indicator', '.ed-find', '.ed-find-layer', '.ed-shortcuts',
  '.ed-shortcuts-scrim', '.ed-conflict', '.ed-update', '.ed-update-leave',
  '.ed-cap-slot', '.ed-cap-list',
]);
function captureHideRule(list, prefix = 'body[data-capture-mode] ') {
  return list.map((sel) => prefix + sel).join(',\n  ');
}

// v3.26.0: the text of the first <h1> of rendered body HTML, still
// HTML-escaped (it goes back into markup: <title>, the PDF footer), with the
// heading's own "#" anchor and every tag dropped and whitespace folded. '' when
// the body has no H1 or the H1 holds no text.
function escapeTitleText(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function firstH1Text(bodyHtml) {
  const m = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(String(bodyHtml || ''));
  if (!m) return '';
  return m[1].replace(/<a class="heading-anchor"[\s\S]*?<\/a>/g, '')
    .replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

// v3.8.0 (design review item 12): the paragraph immediately after the
// document's FIRST </h1>, when EVERY line of it is "<strong>Key:</strong>
// value", is the spec's metadata block — rendered as a two-column <dl>.
// Allow-list rule: one non-matching line and the paragraph is left alone.
function renderDocMetaBlock(bodyHtml) {
  const at = bodyHtml.indexOf('</h1>');
  if (at < 0) return bodyHtml;
  const head = bodyHtml.slice(0, at + 5);
  const tail = bodyHtml.slice(at + 5);
  // (v3.43.0: blank rows may stand between the two.)
  const m = tail.match(/^((?:\s*<div class="md-blank"><\/div>)*\s*)<p(?: class="cmp-[a-z]+")?>([\s\S]*?)<\/p>/);
  if (!m) return bodyHtml;
  // A line may end in a hard break (the --new template's do); one inside a value stays in it.
  const lines = m[2].split(/<br>(?=\s*<strong>[^<]+:<\/strong>)|\n/).filter((l) => l.trim());
  const rows = lines.map((l) => l.match(/^\s*<strong>([^<]+):<\/strong>\s*([\s\S]*)$/));
  if (rows.length < 2 || rows.some((r) => !r)) return bodyHtml;
  const items = rows.map((r) => '<dt>' + r[1] + '</dt><dd>' + r[2] + '</dd>').join('');
  return head + m[1] + '<dl class="doc-meta">' + items + '</dl>' + tail.slice(m[0].length);
}

// v3.28.0 (issue: spec features 15 / 17A): the 「文件資訊」 block a file's
// YAML front matter becomes (lib/spec-syntax.js parses it), in the same
// .doc-meta grid as the bold-key paragraph above. A nested value is shown
// as its own lines, verbatim (.doc-meta-raw keeps them).
function escText(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function frontMatterDl(fm) {
  const rows = fm.entries.map((e) => '<dt>' + escText(e.label) + '</dt><dd>' +
    (e.nested ? '<span class="doc-meta-raw">' + escText(e.value) + '</span>' : escText(e.value)) + '</dd>');
  return '<dl class="doc-meta" data-front-matter>' + rows.join('') + '</dl>';
}
// Right after the first </h1>, or at the top when the document has none.
function insertFrontMatterBlock(bodyHtml, fm) {
  if (!fm || !fm.entries.length) return bodyHtml;
  const dl = fm.html || frontMatterDl(fm);
  const at = bodyHtml.indexOf('</h1>');
  if (at < 0) return dl + '\n' + bodyHtml;
  return bodyHtml.slice(0, at + 5) + '\n' + dl + bodyHtml.slice(at + 5);
}
// The edit page's front matter block: a caption, then the reader's <dl>.
// The block is edited only through its source (a click opens MD 原始碼).
function frontMatterEditHtml(fm) {
  return '<div class="ed-front-matter"><div class="ed-fm-caption">文件資訊</div>' +
    (fm.entries.length ? frontMatterDl(fm) : '<dl class="doc-meta" data-front-matter></dl>') + '</div>';
}
// v3.43.0: a blank line the writer kept (lib/editor/blockmap.js, BLANK ROWS):
// on the edit page a paragraph block of its own, empty and editable, with the
// same ＋ / ⠿ as any other; in the reader and the PDF an empty line of the
// same height. Rows after the last block hold nothing below them, so the
// reader leaves them out.
const BLANK_ROW_HTML = '<div class="md-blank"></div>\n';
function blankRowParts(blocks, from, count) {
  return blocks.slice(from, from + count).map((b) =>
    '<div class="ed-block" data-block-id="' + b.id + '" data-block-type="paragraph" data-ed-blank="1"><p></p></div>');
}
// The reader's tokens with its blank rows in place, as raw HTML tokens. Two
// adjacent blank lines, or one at the top, are the only way to have any.
function withBlankRows(tokens, md) {
  if (!/\n[ \t]*\r?\n[ \t]*\r?\n|^[ \t]*\r?\n/.test(md)) return tokens;
  const { rowsBefore } = require('./editor/blockmap.js').buildBlockMap(md);
  if (rowsBefore.length !== tokens.length) return tokens;
  const out = [];
  // Inside a raw HTML table cut up by blank lines a <div> would be moved out,
  // above the table: no rows there.
  let openTables = 0;
  tokens.forEach((t, i) => {
    for (let k = 0; k < rowsBefore[i] && openTables <= 0; k++) {
      out.push({ type: 'html', block: true, pre: false, raw: '', text: BLANK_ROW_HTML });
    }
    if (t.type === 'html') {
      const src = t.raw.replace(/<!--[\s\S]*?-->/g, '');
      openTables = Math.max(0, openTables + (src.match(/<table\b/gi) || []).length - (src.match(/<\/table\s*>/gi) || []).length);
    }
    out.push(t);
  });
  out.links = tokens.links;
  return out;
}
// v3.28.0 (18): where each top-level heading's section sits in the source,
// for 複製此節's text/plain. Offsets are into `md` with CRLF read as LF (what
// the lexer saw). A token is found by searching for its raw from where the
// last one ended, not by summing raws: a link reference definition leaves no
// token at all, and a paragraph's raw can carry a newline the file does not
// have (lib/editor/blockmap.js), so a sum would drift. A section runs to the
// next heading at its depth or shallower. Footnote definitions it cites that
// sit outside it are listed (`defs`, indexes into `notes`) so the copy can
// carry them.
function sectionSourceMap(tokens, md) {
  const text = String(md).replace(/\r\n|\r/g, '\n');
  const heads = [];
  const notes = [];
  let cursor = 0;
  for (const t of tokens) {
    if (!t.raw) continue;
    const at = text.indexOf(t.raw, cursor);
    if (at < 0) continue;
    cursor = at + t.raw.length;
    if (t.type === 'heading') heads.push({ token: t, start: at, depth: t.depth });
    else if (t.type === 'footnoteDef') notes.push({ label: t.label, start: at, end: cursor });
  }
  const byToken = new Map();
  const list = heads.map((h, i) => {
    let end = text.length;
    for (let k = i + 1; k < heads.length; k++) if (heads[k].depth <= h.depth) { end = heads[k].start; break; }
    const body = text.slice(h.start, end);
    const cited = new Set();
    body.replace(/\[\^([^\]\s^]+)\]/g, (m, label) => { cited.add(label); return m; });
    const defs = [];
    notes.forEach((n, j) => { if (cited.has(n.label) && (n.start < h.start || n.start >= end)) defs.push(j); });
    byToken.set(h.token, i);
    return [h.start, end, defs];
  });
  return { text, byToken, list, notes: notes.map((n) => [n.start, n.end]) };
}

// 複製此節's icon: Lucide copy at 15 px.
const SECTION_COPY_JS = fs.readFileSync(path.join(__dirname, 'section-copy.js'), 'utf8');
// The box of a diagram that cannot be drawn, and the print step (docs/claude/diagram-page.md).
const diagramPage = require('./diagram-page.js');
const DIAGRAM_PAGE_JS = fs.readFileSync(path.join(__dirname, 'diagram-page.js'), 'utf8');
const SEC_COPY_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';
// Callout title icons (Lucide v0.469.0, ISC), 16 px like the reader's other icons.
const CALLOUT_ICONS = {
  note: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  tip: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
  important: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v2"/><path d="M12 13h.01"/>',
  warning: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  caution: '<path d="M12 16h.01"/><path d="M12 8v4"/><path d="M15.312 2a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586l-4.688-4.688A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2z"/>',
};
// The reader's footnotes: every referenced definition, in the order of first
// reference, after the document. `defHtml(label)` renders a definition's text.
function footnotesSectionHtml(state, defHtml) {
  // An index loop, not map(): a reference inside a definition numbers a new
  // note while this runs, and that note is listed too.
  const items = [];
  for (let i = 0; i < state.order.length; i++) {
    const label = state.order[i];
    if (!state.defs.has(label)) continue;
    const n = state.number.get(label);
    items.push('<li id="fn-' + n + '">' + defHtml(label) + ' <a href="#fnref-' + n + '" class="fn-back" aria-label="回到引用處">↩</a></li>');
  }
  if (!items.length) return '';
  return '<section class="footnotes" data-footnotes><b>註腳</b><ol>' + items.join('') + '</ol></section>';
}

// v3.8.0 sidebar icons. Path data from Lucide (ISC licence, see
// THIRD-PARTY-NOTICES.md), inlined so the single-file output works offline.
const ICON_SVG_OPEN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">';
const READER_ICONS = {
  unfold: ICON_SVG_OPEN + '<path d="M12 22v-6"/><path d="M12 8V2"/><path d="M4 12H2"/><path d="M10 12H8"/><path d="M16 12h-2"/><path d="M22 12h-2"/><path d="m15 19-3 3-3-3"/><path d="m15 5-3-3-3 3"/></svg>',
  fold: ICON_SVG_OPEN + '<path d="M12 22v-6"/><path d="M12 8V2"/><path d="M4 12H2"/><path d="M10 12H8"/><path d="M16 12h-2"/><path d="M22 12h-2"/><path d="m15 19-3-3-3 3"/><path d="m15 5-3 3-3-3"/></svg>',
  panel: ICON_SVG_OPEN + '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/><path d="m16 15-3-3 3-3"/></svg>',
  up: ICON_SVG_OPEN + '<path d="m18 15-6-6-6 6"/></svg>',
  down: ICON_SVG_OPEN + '<path d="m6 9 6 6 6-6"/></svg>',
  x: ICON_SVG_OPEN + '<path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
  copy: ICON_SVG_OPEN + '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>',
  check: ICON_SVG_OPEN + '<path d="M20 6 9 17l-5-5"/></svg>',
  chevron: ICON_SVG_OPEN + '<path d="m9 18 6-6-6-6"/></svg>',
  camera: ICON_SVG_OPEN + '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>',
};

// v3.17.10 R3 / R4: the inline html tokens of an edit-mode render that the
// browser drops or turns into something else, so the editor's DOM has no
// trace of them and editing the block lost them (M-a): a processing
// instruction, a declaration or a CDATA section (the parser makes each a
// comment with other text), and a STRAY end tag (`x</span>`), one with no
// inline html start tag of its name earlier in the same paragraph, heading,
// list text or cell. Start tags are counted as table-md.js's
// dropStrayEndTags() counts them, `<x/>` included (final review #5: the
// browser ignores the slash on a non-void element, so `<b/>` opens a b).
// Each one found is flagged `md2docRaw` for renderer.html.
//
// v3.17.11 R2 (M-a2): which stray end tags. The name must pass inline-md.js's
// isDomAbsentEndName() (not one of the parser's special elements; one rule
// for both ends), and the browser must ignore the tag in the reader too:
//  (b) no markdown mark of that name encloses it (`**a </strong> b**` ends
//      the bold there: strong em del link=a sub sup). Under a token of a type
//      not in MARK_ELEMENT nothing is flagged, though start tags are counted;
//  (c) a formatting name (isFormattingName: a b code em strong u …) has no
//      start tag still open earlier ANYWHERE in the document: the active-
//      formatting list carries an unclosed one into later blocks, where this
//      end tag would close it. An end tag (matched or not) closes one; an
//      html block naming the start tag counts as open for the rest of the
//      document. Final review I2 (R2d): a table cell, and inline content
//      after a raw applet / marquee / object / template start tag, put a
//      marker on that list, so an end tag there closes nothing outside and a
//      start tag there ends with it: they read the count (still the safe
//      side) but never change it (the scopes in markDomAbsentHtml()).
// v3.17.11 R4 (M-span): a `<span>` whose `</span>` is a later inline html
// token of the SAME token list (so no mark sits between them), both spelled
// exactly so, is flagged `md2docSpan`: the edit page opens it with a marker
// attribute, and the editor writes it back instead of unwrapping it as a
// contenteditable leftover.
const { isDomAbsentEndName, isFormattingName } = require('./editor/inline-md.js');
const { extraCellsOf } = require('./editor/table-md.js');
const MARK_ELEMENT = { strong: 'strong', em: 'em', del: 'del', link: 'a', subscript: 'sub', superscript: 'sup', text: null };
const MARKER_ELEMENTS = new Set(['applet', 'marquee', 'object', 'template']);
function markDomAbsentHtml(blockTokens) {
  // The open formatting start tags, per scope (R2d): the document is the
  // first scope; a table cell and everything after a marker element's start
  // tag are scopes over it. A read adds every scope up (the safe side); an end
  // tag only uses up a start tag of its own scope, since the marker stands
  // between it and the ones outside. Re-review Minor 1 / 2: a marker scope
  // ends at the marker's end tag (inline or in an html block) or with its
  // cell, never with a paragraph, which cannot close an object.
  let scope = { up: null, own: Object.create(null) };
  const openCount = (n) => { let c = 0; for (let x = scope; x; x = x.up) c += x.own[n] || 0; return c; };
  const markerScopes = [];
  const openMarker = () => { markerScopes.push(scope); scope = { up: scope, own: Object.create(null) }; };
  const closeMarker = () => { if (markerScopes.length) scope = markerScopes.pop(); };
  const sticky = new Set();
  const pairSpans = (list) => {
    const stack = [];
    for (const tk of list || []) {
      if (!tk || tk.type !== 'html' || tk.block) continue;
      const r = String(tk.raw || '');
      if (/^<span(?=[\s/>])/i.test(r)) stack.push(r === '<span>' ? tk : null);
      else if (/^<\/span\s*>$/i.test(r) && stack.length) {
        const open = stack.pop();
        if (open && r === '</span>') open.md2docSpan = true;
      }
    }
  };
  // `marks`: element names of the marks around these tokens; null = under a
  // token of an unknown type (count only, flag nothing).
  const inline = (list, open, marks) => {
    pairSpans(list);
    for (const tk of list || []) {
      if (!tk) continue;
      if (tk.type === 'html' && !tk.block) {
        const r = String(tk.raw || '');
        if (/^<(?:\?|![A-Za-z]|!\[CDATA\[)/.test(r)) { if (marks) tk.md2docRaw = true; continue; }
        const m = /^<(\/?)([A-Za-z][A-Za-z0-9-]*)/.exec(r);
        if (!m) continue;
        const name = m[2].toLowerCase();
        const fmt = isFormattingName(name);
        if (MARKER_ELEMENTS.has(name)) { if (!m[1]) openMarker(); else closeMarker(); }
        if (!m[1]) {
          open[name] = (open[name] || 0) + 1;
          if (fmt) scope.own[name] = (scope.own[name] || 0) + 1;
          continue;
        }
        const leaked = fmt && (openCount(name) > 0 || sticky.has(name));
        if (fmt && scope.own[name] > 0) scope.own[name] -= 1;
        if (open[name]) {
          open[name] -= 1;
        } else if (marks && !leaked && marks.indexOf(name) === -1 && isDomAbsentEndName(name) &&
            /^<\/[A-Za-z][A-Za-z0-9-]*\s*>$/.test(r)) {
          tk.md2docRaw = true;
        }
        continue;
      }
      if (Array.isArray(tk.tokens)) {
        const known = Object.prototype.hasOwnProperty.call(MARK_ELEMENT, tk.type);
        const el = known ? MARK_ELEMENT[tk.type] : null;
        inline(tk.tokens, open, marks && known ? (el ? marks.concat(el) : marks) : null);
      }
    }
  };
  // One inline container (paragraph, heading, list text, cell). A cell is a
  // scope of its own, and a marker opened in it ends with it.
  const container = (tokens, cell) => {
    if (!cell) { inline(tokens, {}, []); return; }
    const outer = scope;
    const depth = markerScopes.length;
    scope = { up: scope, own: Object.create(null) };
    inline(tokens, {}, []);
    scope = outer;
    markerScopes.length = depth;
  };
  const block = (list) => {
    for (const t of list || []) {
      if (!t) continue;
      if (t.type === 'table') {
        [t.header].concat(t.rows || []).forEach((row) => (row || []).forEach((c) => container(c && c.tokens, true)));
      } else if (t.type === 'list') {
        (t.items || []).forEach((it) => block(it.tokens));
      } else if (t.type === 'blockquote') {
        block(t.tokens);
      } else if (t.type === 'paragraph' || t.type === 'heading' || t.type === 'text') {
        container(t.tokens, false);
      } else if (t.type === 'html') {
        const re = /<(\/?)([A-Za-z][A-Za-z0-9-]*)/g;
        for (let m = re.exec(String(t.raw || '')); m; m = re.exec(String(t.raw || ''))) {
          const name = m[2].toLowerCase();
          if (MARKER_ELEMENTS.has(name)) { if (!m[1]) openMarker(); else closeMarker(); }
          else if (!m[1] && isFormattingName(name)) sticky.add(name);
        }
      }
    }
  };
  block(blockTokens);
}

// v3.40.0: lib/captions.js's plan applied to marked's top-level tokens: each
// caption paragraph gets `mdCaption` ('below' / 'above', read by
// renderer.paragraph); returns the figures and tables that need a caption, by
// token index.
function markCaptionTokens(tokens) {
  const plan = captions.planCaptions(tokens);
  for (const [i, side] of plan.captions) tokens[i].mdCaption = side;
  return plan.needs;
}

const splitLines = (md) => String(md).split(/\r\n?|\n/);

// v3.51.0: a figure's anchor stands in its caption, below it, so a jump there
// (in the page and in a PDF viewer) would leave the figure above the top edge.
// The page gives the id to the figure itself once everything is drawn.
const FIGURE_ID_JS = '(function () {\n' +
  "  document.querySelectorAll('.content > p.md-caption-below > a:first-child').forEach(function (a) {\n" +
  '    var fig = a.parentElement.previousElementSibling;\n' +
  "    while (fig && (fig.tagName === 'TEMPLATE' || fig.classList.contains('md-blank'))) fig = fig.previousElementSibling;\n" +
  '    if (!fig || a.textContent || !(a.id || a.name) || a.hasAttribute("href")) return;\n' +
  '    if (fig.id) { fig.insertBefore(a, fig.firstChild); return; }\n' +
  '    fig.id = a.id || a.name;\n' +
  "    a.removeAttribute('id'); a.removeAttribute('name');\n" +
  '  });\n' +
  '})();';

// One warning of a render: a line on stderr, or, for `md2doc --check`
// (lib/check.js, opts.report), the same thing as data.
function say(report, message, data) {
  if (report) report(Object.assign({ message }, data));
  else console.error(message);
}

// v3.51.0: the anchors in front of a heading's or a paragraph's text (what a
// reference leads to: lib/numbering.js writes them) are not text to edit. The
// edit page has them on the element instead, and lib/editor/inline-md.js writes
// them back in front of whatever the text has become.
function liftLeadAnchor(html) {
  return html.replace(/^(<(p|h[1-6])\b[^>]*)>((?:<a\s+(?:id|name)=(?:"[^"<>]*"|'[^'<>]*')\s*><\/a>[ \t\n]*)+)(?!\s|<\/p>|<a class="heading-anchor")/, (m, open, tag, lead) => {
    const id = tag === 'p' ? ' id="' + /=["']([^"']*)/.exec(lead)[1] + '"' : ''; // a heading has its own
    return open + id + ' data-md2doc-anchor="' + lead.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;') + '">';
  });
}

async function renderMarkdown(mdText, srcPath, opts = {}) {
  // A UTF-8 byte order mark (Windows Notepad, PowerShell) is not text: left in,
  // it hid the first line's `# ` or `---` from the parser. The edit page's
  // client holds the same text and maps blocks onto it, so it is not touched here.
  const md = opts.editMode ? mdText : String(mdText).replace(/^\uFEFF/, '');
  // Two versions on one page (lib/compare-page.js): its tokens are drawn, not the text's.
  const cmp = opts.compare || null;
  // v3.28.0: the file's YAML front matter (null when it has none).
  const frontMatter = cmp && cmp.frontMatter ? cmp.frontMatter : specSyntax.parseFrontMatter(md);
  const src = srcPath;
  const docLang = (typeof opts.lang === 'string' && LANG_TAG_RE.test(opts.lang))
    ? opts.lang
    : detectDocLang(md);
  let usesMermaid = false;
  // v3.30.0: true when an edit-mode render drew every mermaid host itself
  // (bakeEditMermaidParts), so the edit page needs no engine at open.
  let editMermaidBaked = false;
  // ... and the sources of the hosts not drawn YET (their bake runs in the
  // background): the editor server renders afresh rather than serve a
  // prerender once the memo holds them all.
  let editMermaidPending = [];
  let usesWaveDrom = false;
  // Every ```wavedrom source in document order, for bakeWaveDromBody (reader only).
  const waveSources = [];
  // Every ```mermaid fence: its source and the exact host markup renderer.code
  // emitted for it, for bakeMermaidHtml (reader only).
  const mermaidJobs = [];
  let usesDrawio = false;
  // Set only when some drawio reference actually resolves to 2+ pages — the
  // sheet bar (CSS + runtime) is gated on this, not on usesDrawio alone, so a
  // single-page .drawio file never pays for multi-page UI.
  let usesDrawioMultiPage = false;
  // v3.4.0 batch2 Task 6: every `.drawio`/`.xml` source path this render
  // actually resolved and read, so a caller (lib/editor/server.js) can stat
  // them later to notice an external edit — resolveAssetPath()'s result was
  // previously a pure local inside drawioPlaceholderFor(), never surviving
  // past the base64 it gets embedded as (see the investigation note this
  // task shipped with). A Map, not an array, so the same referenced file
  // linked from two different images is only stat'd once.
  //
  // Fix round 1 (review F4): the VALUE is the file's stamp taken here, at
  // read time, not later by the caller. bakeDrawio() launches headless
  // Chromium and bakes every page after this function returns — seconds, not
  // microseconds, on first use — so a stamp taken by the caller AFTER the
  // bake records bytes that were never baked, and every later comparison
  // then answers "up to date" about a revision nobody ever rendered. Taken
  // BEFORE the readFileSync below for the same reason in miniature: a stamp
  // that is older than the bytes we baked costs one redundant re-render,
  // while one that is newer loses the change permanently.
  const drawioRefs = new Map();
  // v3.23.0 (perf): each distinct .drawio text is drawn once per render (a
  // caller's own memo, the editor server's session one, outlives the render;
  // see createSvgMemo in lib/drawio.js), and a caller's browserRef (the
  // editor server's, the CLI's PDF step's) is used instead of a browser of
  // this render's own, and left open.
  const drawioMemo = opts.drawioMemo || drawio.createSvgMemo();
  const callerBrowser = opts.browserRef || null;
  let usesMath = false;
  let blocks = null;
  // ── Local image assets ───────────────────────────────────────────────────────
  // Image srcs in the markdown are relative to the SOURCE markdown, but the HTML
  // is normally written somewhere else entirely (the OS temp dir by default), so
  // a relative src resolves against the wrong directory and the image silently
  // never loads. Resolve every local reference against the markdown's own
  // directory and inline it as a data: URI — the same self-contained principle
  // the embedded CSS / KaTeX fonts already follow, and the only form that also
  // survives the puppeteer PDF path (which renders from its own temp HTML).
  const SRC_DIR = path.dirname(path.resolve(src));
  const LARGE_ASSET_WARN_BYTES = 4 * 1024 * 1024;

  // Doubles as the allowlist: a reference whose extension is not an image is left
  // alone. Without that gate, `![x](../../../.ssh/id_rsa)` would happily base64
  // the file into a document meant to be shared.
  const IMAGE_MIME_BY_EXT = {
    '.png':  'image/png',
    '.jpg':  'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.jfif': 'image/jpeg',
    '.gif':  'image/gif',
    '.svg':  'image/svg+xml',
    '.webp': 'image/webp',
    '.avif': 'image/avif',
    '.bmp':  'image/bmp',
    '.ico':  'image/x-icon',
    '.apng': 'image/apng',
    '.tif':  'image/tiff',
    '.tiff': 'image/tiff',
  };

  const inlinedAssetCache = new Map();
  const skippedAssetWarned = new Set();

  // Only a scheme we actually know is treated as remote — a bare `letter+colon`
  // test would misread both a Windows drive (`C:/img.png`) and a filename that
  // merely contains a colon. `//host/x.png` is protocol-relative.
  const EXTERNAL_REF_RE = /^(?:(?:https?|data|file|blob|ftps?|mailto|tel|about|chrome|chrome-extension|moz-extension):|\/\/)/i;

  function isExternalRef(href) {
    return EXTERNAL_REF_RE.test(String(href).trim());
  }

  function warnOnce(href, message, code) {
    if (skippedAssetWarned.has(href)) return;
    skippedAssetWarned.add(href);
    say(opts.report, message, { code, href });
  }

  // Splits `assets/pic.svg?v=2#gear` into its path and its fragment. The query is
  // dropped (it is cache-busting for a fetch that no longer happens); the
  // fragment is kept and re-attached to the data URI, since it selects a view /
  // symbol inside an SVG rather than addressing the file.
  function splitAssetRef(href) {
    const raw = String(href).trim();
    const hash = raw.indexOf('#');
    const withoutHash = hash === -1 ? raw : raw.slice(0, hash);
    const fragment = hash === -1 ? '' : raw.slice(hash);
    return { filePart: withoutHash.replace(/\?.*$/, ''), fragment };
  }

  function resolveAssetPath(filePart) {
    if (!filePart) return null;
    let decoded = filePart;
    try {
      decoded = decodeURIComponent(filePart);
    } catch (_) {
      // Malformed percent-escapes: probe the raw form only.
    }
    const candidates = [];
    for (const c of [decoded, filePart]) {
      candidates.push(path.isAbsolute(c) ? c : path.resolve(SRC_DIR, c));
    }
    return firstExistingPath(candidates);
  }

  // A `file:` URL names a file on this machine, the same as an absolute path.
  // Left as written, it showed on the reader page (opened from file://) and in
  // the PDF but never on the edit page, which is served from http://127.0.0.1
  // and may not load a file: URL; so it is inlined like any other local image.
  // Returns the local path, or null when the URL names none (another host on
  // POSIX, a malformed URL): the reference is then left as written.
  const FILE_URL_RE = /^file:/i;
  function fileUrlPath(filePart) {
    try { return fileURLToPath(filePart); } catch (_) { return null; }
  }

  // What the old version of a compared document showed is not this folder's file of today.
  function shownHref(href) { return cmp ? cmp.pictureOf(href) : href; }

  // Returns a data: URI, or null when the reference must be left untouched
  // (remote URL, already a data: URI, non-image extension, or no such file).
  function inlineImageSrc(href) {
    if (!href) return null;
    const isFileUrl = FILE_URL_RE.test(String(href).trim());
    if (!isFileUrl && isExternalRef(href)) return null;
    const { filePart, fragment } = splitAssetRef(href);
    if (!filePart) return null;
    const localPath = isFileUrl ? fileUrlPath(filePart) : filePart;
    if (!localPath) return null;

    const mime = IMAGE_MIME_BY_EXT[path.extname(localPath).toLowerCase()];
    if (!mime) {
      warnOnce(href, `[WARN] not a known image extension, left as-is: ${href}`, 'image-type');
      return null;
    }

    const abs = isFileUrl ? firstExistingPath([localPath]) : resolveAssetPath(filePart);
    if (!abs) {
      warnOnce(href, `[WARN] image not found, left as-is: ${href} (resolved against ${SRC_DIR})`, 'image-missing');
      return null;
    }

    let uri = inlinedAssetCache.get(abs);
    if (uri === undefined) {
      uri = null;
      try {
        const stat = fs.statSync(abs);
        if (!stat.isFile()) throw new Error('not a regular file');
        if (stat.size > LARGE_ASSET_WARN_BYTES) {
          say(opts.report, `[WARN] inlining large image (${(stat.size / 1048576).toFixed(1)} MB): ${href}`, { code: 'image-large', href });
        }
        uri = `data:${mime};base64,${fs.readFileSync(abs).toString('base64')}`;
      } catch (e) {
        say(opts.report, `[WARN] could not inline image ${href}: ${e.message}`, { code: 'image-unreadable', href });
        uri = null;
      }
      inlinedAssetCache.set(abs, uri);
    }
    return uri ? uri + fragment : null;
  }

  // v3.4.0 §4. drawio (.drawio / .xml) goes down the graphviz-style path — a
  // placeholder carrying the source, baked to inline SVG by an async post-pass
  // — instead of image inlining. Returns the placeholder markup, or null to
  // mean "not a drawio reference, fall through to the normal image path"
  // (missing file, non-drawio content, or an extension we don't touch at all).
  // A Visio .vsdx goes the same way: draw.io's importer reads it in the bake.
  // Must run BEFORE inlineImageSrc(): that function warnOnce()s "not a known
  // image extension" for anything outside IMAGE_MIME_BY_EXT, and .drawio/.xml
  // are not image extensions — by the time control reached inlineImageSrc it
  // would already be too late.
  function drawioPlaceholderFor(href, altText) {
    if (!href || isExternalRef(href)) return null;
    const { filePart, fragment } = splitAssetRef(href);
    if (!filePart) return null;
    const ext = path.extname(filePart).toLowerCase();
    if (ext === '.vsd') {
      warnOnce(href, `[WARN] an old Visio .vsd cannot be drawn, save it in Visio as .vsdx: ${href}`, 'visio-old-format');
      return null;
    }
    if (ext !== '.drawio' && ext !== '.xml' && ext !== '.vsdx') return null;

    const abs = resolveAssetPath(filePart);
    if (!abs) {
      if (ext === '.xml') return null;   // The ordinary image path warns.
      warnOnce(href, `[WARN] diagram file not found, left as-is: ${href} (resolved against ${SRC_DIR})`, 'image-missing');
      return null;
    }

    // Stamp BEFORE the read — see the drawioRefs comment above.
    const stamp = drawio.drawioStampOf(abs);
    let bytes;
    try { bytes = fs.readFileSync(abs); }
    catch (e) {
      if (ext !== '.vsdx') return null;
      bytes = e;   // Held by Visio, or no permission: reported below.
    }
    const xml = ext === '.vsdx' ? '' : bytes.toString('utf8');
    let pages;   // each a name, or { name, nameU } for a .vsdx

    if (ext === '.vsdx') {
      try {
        if (bytes instanceof Error) throw bytes;
        pages = vsdx.pagesOf(vsdx.readZip(bytes)).filter((p) => !p.background);
      } catch (e) {
        // The visible failure box, and the file still watched: an edit page
        // that caught Visio halfway through a save draws it at the next tick.
        warnOnce(href, `[WARN] Visio file cannot be read: ${href}: ${e.message}`, 'visio-unreadable');
        usesDrawio = true;
        drawioRefs.set(abs, stamp);
        // A file error's message ends with the file's full path; the box, which
        // is in the file that is handed on, says what went wrong without it.
        return '\n' + drawioFailedHtml('Visio', e.code && e.path ? String(e.message).split(',')[0] : e.message) + '\n';
      }
    } else if (!drawio.isDrawioXml(xml)) {
      // Extension matched but the content didn't — worth a warning for
      // .drawio (that extension promises mxfile/mxGraphModel content), but
      // not for .xml (most .xml files are not diagrams, so silently falling
      // through to the normal image/HTML path is the right default).
      if (ext === '.drawio') {
        warnOnce(href, `[WARN] .drawio file is not mxfile/mxGraphModel, left as-is: ${href}`, 'drawio-unreadable');
      }
      return null;
    }

    usesDrawio = true;
    drawioRefs.set(abs, stamp);
    if (!pages) pages = drawio.pageNamesOf(xml);
    // splitAssetRef() keeps the leading '#' (it's re-appended verbatim to a
    // data: URI elsewhere), but resolvePageIndex() expects the bare page
    // name/number — strip it here rather than teach resolvePageIndex two
    // input shapes.
    const pageFragment = fragment ? fragment.slice(1) : '';
    const { index: pageIndex, found } = drawio.findPage(pages, pageFragment);
    if (!found) {
      const list = pages.map((p, i) => `${i + 1} ${p.name || p}`.trim()).join(', ');
      warnOnce(href, `[WARN] no page "${pageFragment}" in ${filePart}, showing page 1. Its pages: ${list}`, 'page-missing');
    }
    // A reference that names a page gets that page alone: no sheet bar, and
    // the other pages' content is not in the file that is handed on.
    const only = pageFragment ? (found ? 1 : 2) : 0;
    if (pages.length >= 2 && !only) usesDrawioMultiPage = true;
    const unsaved = (only ? [pages[pageIndex]] : pages).filter((p) => p.unsaved).map((p) => p.name);
    if (unsaved.length) {
      warnOnce(filePart, `[WARN] ${filePart} was written by a program and not saved by Visio since (${unsaved.join(', ')}): lines or labels may be missing or misplaced. Open it in Visio and save it once`, 'visio-unsaved');
    }
    const kind = ext === '.vsdx' ? 'vsdx' : 'drawio';
    const b64 = (kind === 'vsdx' ? bytes : Buffer.from(xml, 'utf8')).toString('base64');
    if (opts.report) opts.report({ code: 'drawing', href, b64 });   // which reference a failed drawing is
    // v3.4.0 batch2 final review R5 — carry the author's alt text through to
    // bakeDrawio(), which turns it into the baked box's accessible name. It
    // travels base64-encoded for the same reason the source does: the shared
    // placeholder shape's contract is that every value is already safe inside
    // a double-quoted attribute, and an alt text can contain anything.
    //
    // `altText` is marked's `token.text`, which is ALREADY HTML-escaped
    // (MEASURED on marked 14: `![A "q" & <b>](x)` arrives as
    // `A &quot;q&quot; &amp; &lt;b&gt;`) — the same string the ordinary
    // `<img alt="${text}">` path below interpolates raw. So it must not be
    // escaped again here or on the way out.
    const altB64 = Buffer.from(String(altText || ''), 'utf8').toString('base64');
    return '\n' + DRAWIO_PLACEHOLDER.html([b64, pageIndex, kind, only, altB64]) + '\n';
  }

  // `![](arch.drawio#Clock Tree)` is not an image: Markdown allows a space in a
  // destination only inside < >, so the line comes out as plain text. Say how
  // to write it, since the result gives no hint.
  const SPACED_DIAGRAM_RE = /!\[[^\]]*\]\(([^()<>"]*\.(?:drawio|vsdx)(?:#[^()<>"]*)?)\)/gi;
  function warnSpacedDiagramRef(raw) {
    for (const m of String(raw || '').matchAll(SPACED_DIAGRAM_RE)) {
      if (/\s/.test(m[1])) warnOnce(m[1], `[WARN] a path with a space needs < > around it, shown as text: write (<${m[1]}>)`, 'path-space');
    }
  }

  // A srcset value is a comma-separated list of `<url> <descriptor>` candidates.
  function inlineSrcsetValue(value) {
    const parts = String(value).split(',');
    let changed = false;
    const rebuilt = parts.map((part) => {
      const m = part.match(/^(\s*)(\S+)(\s*.*)$/);
      if (!m) return part;
      const uri = inlineImageSrc(m[2]);
      if (!uri) return part;
      changed = true;
      return m[1] + uri + m[3];
    });
    return changed ? rebuilt.join(',') : null;
  }

  // Author-written <img> / <source> tags (specs use them for width= and for
  // <picture>) need the same rewrite. Scoped to markdown-authored HTML chunks
  // only — never run over the whole page, whose bundled mermaid / katex JS also
  // contains '<img' literals.
  // The tag matcher is attribute-aware: a quoted value may legally contain '>',
  // and a plain [^>]* would truncate the tag and miss a src that sits after it.
  const ASSET_TAG_RE = /<(?:img|source)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
  const SRC_ATTR_RE   = /(\s(?:src|srcset)\s*=\s*)(?:(["'])([^"']*)\2|([^\s"'=<>`]+))/gi;

  function inlineImagesInTag(tag) {
    return tag.replace(SRC_ATTR_RE, (match, lead, quote, quoted, bare) => {
      const raw = (quoted !== undefined ? quoted : bare) || '';
      const isSrcset = /srcset\s*=\s*$/i.test(lead);
      if (cmp && cmp.oldSide && isSrcset) return '';
      const named = raw.replace(/&amp;/g, '&');
      const decoded = shownHref(named);
      const value = isSrcset ? inlineSrcsetValue(decoded) : inlineImageSrc(decoded) || (decoded === named ? null : decoded);
      return value ? `${lead}"${value}"` : match;
    });
  }

  function inlineImagesInHtmlChunk(chunk) {
    if (!chunk || !/<(?:img|source)\b/i.test(chunk)) return chunk;
    // Step over comments untouched — a commented-out <img> is not displayed, so
    // inlining it would only bloat the output (or smuggle a file into it).
    let out = '';
    let last = 0;
    HTML_COMMENT_RE.lastIndex = 0;
    let m;
    while ((m = HTML_COMMENT_RE.exec(chunk)) !== null) {
      out += chunk.slice(last, m.index).replace(ASSET_TAG_RE, inlineImagesInTag) + m[0];
      last = m.index + m[0].length;
    }
    return out + chunk.slice(last).replace(ASSET_TAG_RE, inlineImagesInTag);
  }

  let bodyHtml;
  // v3.28.0 (18): the reader's heading → section source map (null in edit mode).
  let secSource = null;
  // v3.2.0: the per-block edit-mode parts (1:1 with `blocks`), already baked.
  // Stays null outside editMode — the reader/PDF path has no per-block DOM to
  // patch, only the whole-document `bodyHtml`.
  let parts = null;
  let tocHtml = '';
  let serializedSections = '[]';
  // Edit mode's live outline: the TOC list and the search sections of this
  // render, handed to the page by /api/render so the sidebar follows the
  // headings as they are typed (the reader runtime's __md2docRefreshToc).
  let liveToc = { html: '', chapters: false, sections: [] };
  // NOTE: intentionally no try/catch here. A throw from marked/katex parsing
  // (pathological markdown, a malformed extension token, etc.) must propagate
  // to the caller: the CLI's outer `(async () => {...})().catch(...)` exits 1,
  // and the long-lived editor server's route wraps renderMarkdown in its own
  // try/catch to return a 500 and keep serving. Swallowing it here with
  // process.exit(1) (the old behavior) used to kill the whole editor server on
  // any render-time throw — see lib/editor/server.js's /api/render handler.
  // The *module-level* require('marked') failure above (~line 172) still has
  // its own catch, since that one really is unrecoverable at load time.
  {
    const katex = require('katex');

    const renderer = new Renderer();
    const tocItems = [];
    const slugCounts = new Map();
    const sections = [];
    let currentSection = null;

    // The search index: one string per section, built from the text the
    // reader sees, the way the in-text marks read it (highlightFirstOccurrence
    // in the reader runtime). Both sides must agree, or the results list finds
    // a phrase the reader cannot mark.
    function startSection({ id, depth, text, search }) {
      currentSection = {
        id,
        depth,
        title: text,
        searchTextParts: [search === undefined ? text : search.replace(/\s+/g, ' ').trim()],
      };
      sections.push(currentSection);
    }

    // Takes plain text (sectionInlineText, code, TeX): no tag stripping here,
    // so code such as "if (a<b && c>d)" is indexed as written.
    function appendSectionText(value) {
      if (!currentSection || !value) {
        return;
      }
      const clean = String(value).replace(/\s+/g, ' ').trim();
      if (clean) {
        currentSection.searchTextParts.push(clean);
      }
    }

    function collectCellText(cells) {
      if (!Array.isArray(cells)) {
        return;
      }
      for (const cell of cells) {
        if (cell && Array.isArray(cell.tokens)) {
          appendSectionText(sectionInlineText(cell.tokens));
        } else if (cell && typeof cell.text === 'string') {
          appendSectionText(stripHtmlTags(cell.text));
        }
      }
    }

    // v3.13.1 (T9b): inline tokens as the reader sees them, for the search
    // index. Inline math is its TeX source (the reader runtime reads a formula
    // from its TeX annotation); a hard break or a literal <br> is a space (the
    // runtime reads a br element as one); other inline html carries no text;
    // an image's alt text is not on the page. A text token's text is escaped
    // by marked, so a tag in it is real markup (the checkbox a loose task item
    // gets) and is stripped before the entities are decoded.
    function sectionInlineText(tokens) {
      if (!Array.isArray(tokens)) {
        return '';
      }
      return tokens
        .map((item) => {
          if (item.type === 'br') return ' ';
          if (item.type === 'html') return /^<br\b/i.test(item.text || '') ? ' ' : '';
          if (item.type === 'image') return '';
          if (item.type === 'inlineKatex') return item.text || '';
          if (item.type === 'codespan') return unescapeHtml(tokenText14(item));
          if (item.tokens) return sectionInlineText(item.tokens);
          return unescapeHtml(stripHtmlTags(tokenText14(item).replace(/<br\b[^>]*>/gi, ' ')));
        })
        .join('');
    }

    function buildTocTree(items) {
      const root = [];
      const stack = [{ depth: 0, children: root }];

      for (const item of items) {
        const node = { ...item, children: [] };
        while (stack.length > 1 && item.depth <= stack[stack.length - 1].depth) {
          stack.pop();
        }
        stack[stack.length - 1].children.push(node);
        stack.push(node);
      }

      return root;
    }

    // v3.8.0 (design review item 7+8): when the document's only H1 is its
    // title and it has sections, list those sections at the TOC's top level —
    // the title row indented every entry one level and carried no information.
    // Several H1s are chapters and are kept as they are.
    function flattenSingleRoot(tree) {
      return tree.length === 1 && tree[0].depth === 1 && tree[0].children.length
        ? tree[0].children
        : tree;
    }

    function renderTocNodes(nodes, level = 1, listId = '') {
      if (!nodes.length) {
        return '';
      }

      const itemsHtml = nodes
        .map((node) => {
          const linkHtml = `<a href="#${node.id}" title="${escapeHtml(node.text)}">${escapeHtml(node.text)}</a>`;
          const hasChildren = node.children && node.children.length > 0;

          if (!hasChildren) {
            return `<li class="toc-item toc-level-${level}">${linkHtml}</li>`;
          }

          // v3.38.0: the row (chevron + link) sits outside the <details>,
          // which only holds the open state and the child list: a link or a
          // button inside a <summary> is nested interactive content (axe,
          // serious). The chevron is the disclosure button.
          return `<li class="toc-item toc-level-${level} toc-parent">
  <div class="toc-row"><button type="button" class="toc-twisty" aria-expanded="false" aria-controls="toc-sub-${node.id}" aria-label="${escapeHtml(node.text)} 的子節" title="展開／收合">${READER_ICONS.chevron}</button>${linkHtml}</div>
  <details>
    <summary hidden></summary>
    ${renderTocNodes(node.children, level + 1, 'toc-sub-' + node.id)}
  </details>
</li>`;
        })
        .join('\n');

      return `<ul class="toc-list toc-list-level-${level}"${listId ? ` id="${listId}"` : ''}>
${itemsHtml}
</ul>`;
    }

    // 契約：一律回傳純文字，永遠不帶 HTML 實體。呼叫端（TOC 標籤、
    // slugifyHeading、startSection）三者都假設這一點。
    function flattenTokenText(tokens) {
      if (!Array.isArray(tokens)) {
        return '';
      }
      return tokens
        .map((item) => {
          if (item.cmpMark) return '';
          if (item.type === 'link' || item.type === 'em' || item.type === 'strong' || item.type === 'del') {
            return flattenTokenText(item.tokens);
          }
          if (item.type === 'codespan') {
            return unescapeHtml(tokenText14(item));
          }
          // v3.18.8: marked 15 gives an image token child tokens of its alt;
          // its alt text is what this read before.
          if (item.type === 'image') {
            return unescapeHtml(tokenText14(item));
          }
          // v3.18.0 Q9 (user): a citation's visible text, as for a link, so
          // classifyColumns() measures what the reader sees. v3.17.9 D8 kept
          // the old pre-pass's anchor markup here (a patch release did not
          // re-lay-out tables), which made every citation column read as
          // prose and get the 15em floor at <=1080px. Heading ids are
          // unchanged: stripHtmlTags() used to strip that markup to this.
          if (item.type === 'citation') {
            return '[' + item.body + ']';
          }
          if (item.tokens) {
            return flattenTokenText(item.tokens);
          }
          return unescapeHtml(tokenText14(item));
        })
        .join('');
    }

    // v3.18.8: marked 15 moved HTML escaping out of its tokenizer into its
    // renderers, so a text, escape, codespan or image token's text arrives
    // unescaped. The readers above (heading ids, the TOC, the search index,
    // table classification) and renderer.image below were written against the
    // escaped form; this gives them that form back, byte for byte as marked 14
    // made it (escape(), with encode for a code span), so nothing they derive
    // changes with the upgrade.
    const ESC14 = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    function escape14(value, encode) {
      const str = String(value == null ? '' : value);
      if (encode) return str.replace(/[&<>"']/g, (c) => ESC14[c]);
      return str.replace(/[<>"']|&(?!(#\d{1,7}|#[Xx][a-fA-F0-9]{1,6}|\w+);)/g, (c) => ESC14[c]);
    }
    function tokenText14(item) {
      const text = item && item.text != null ? String(item.text) : '';
      if (!item) return '';
      if (item.type === 'codespan') return escape14(text, true);
      if ((item.type === 'text' || item.type === 'escape') && !item.escaped) return escape14(text, false);
      if (item.type === 'image') return escape14(text, false);
      return text;
    }

    function unbreakableRun(s) {
      // Treat `_` as a break point — identifiers like `pmac_tx_*` are unbreakable in CSS but breakable for classification.
      const matches = String(s || '').match(/[A-Za-z0-9\-./@:]+/g);
      if (!matches) return 0;
      let max = 0;
      for (const m of matches) if (m.length > max) max = m.length;
      return max;
    }

    function cellRawText(cell) {
      if (!cell) return '';
      if (Array.isArray(cell.tokens)) return flattenTokenText(cell.tokens);
      return String(cell.text || '');
    }

    const NARROW_MAX_CHARS = 60;
    function classifyColumns(token) {
      const colCount = (token.header || []).length;
      const classes = [];
      for (let i = 0; i < colCount; i++) {
        const allCells = [];
        if (token.header && token.header[i]) allCells.push(token.header[i]);
        const dataCells = [];
        if (Array.isArray(token.rows)) {
          for (const row of token.rows) {
            if (row && row[i]) {
              allCells.push(row[i]);
              dataCells.push(row[i]);
            }
          }
        }
        const allTexts = allCells.map(cellRawText);
        const dataTexts = dataCells.map(cellRawText);
        // Header labels (e.g. "Clock Domain") often contain whitespace not representative of cell content; use data rows for the heuristic and fall back to header only when the column has no data.
        const heuristicTexts = dataTexts.length > 0 ? dataTexts : allTexts;
        let maxTokenLen = 0;
        let totalLen = 0;
        let hasWhitespace = false;
        let hasSentence = false;
        let maxCellLen = 0;
        for (const t of heuristicTexts) {
          const r = unbreakableRun(t);
          if (r > maxTokenLen) maxTokenLen = r;
          totalLen += t.length;
          if (t.length > maxCellLen) maxCellLen = t.length;
          if (/\s/.test(t)) hasWhitespace = true;
          if (/。|\. /.test(t)) hasSentence = true;
        }
        const avgCellLen = heuristicTexts.length ? (totalLen / heuristicTexts.length) : 0;

        // Narrow takes precedence over prose (tie-break: prefer narrow / conservative).
        // Chinese has no spaces, so a whole paragraph of it passed the two tests
        // above and stayed on one line thousands of pixels long.
        if (maxTokenLen <= 12 && !hasWhitespace && maxCellLen <= NARROW_MAX_CHARS) {
          classes.push('col-narrow');
        } else if (avgCellLen > 40 || hasSentence) {
          classes.push('col-prose');
        } else {
          classes.push('col-default');
        }
      }
      return classes;
    }

    // Real HTML tags always have a letter (optionally after a `/`) immediately
    // after `<` — `<x>`, `</div>`, `<br/>`. This deliberately does NOT match
    // `<[^>]*>` generically: once flattenTokenText() started handing back
    // unescaped plain text (v3.4.0 §1), literal author text like "C < D > E"
    // would otherwise look like a tag and get silently eaten here.
    //
    // HTML comments (`<!-- ... -->`) don't start with a letter either, so they
    // need their own alternative — without it a heading like
    // "## Section <!-- note --> Title" leaks "note" into the slug
    // (v3.4.0 Task 1 fix round 1). Known gap, deliberately left open: this
    // does NOT special-case `<!DOCTYPE ...>` or `<? ... ?>` (processing
    // instructions) — same non-letter-after-`<` shape, but neither has shown
    // up in a real heading/prose fixture. Add an alternative here if one does.
    function stripHtmlTags(value) {
      return String(value || '').replace(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^<>]*>/g, '');
    }

    function slugifyHeading(value) {
      const base = stripHtmlTags(value)
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
        .replace(/^-+|-+$/g, '')
        || 'section';
      const count = slugCounts.get(base) || 0;
      slugCounts.set(base, count + 1);
      return count === 0 ? base : `${base}-${count + 1}`;
    }

    function escapeHtml(value) {
      return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    // escapeHtml() 的精確逆函式。marked 的 inline lexer 會把 text / codespan
    // token 的 `text` 欄位跳脫過再交出來，而 heading token 自己的 `text` 是
    // 原始的 —— flattenTokenText() 用這一支把兩邊拉回同一個狀態。
    // &amp; 必須最後解：先解它會讓 `&amp;lt;` 變成 `<` 而不是 `&lt;`。
    function unescapeHtml(value) {
      return String(value || '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, '&');
    }

    // marked's tokenizer already escapes alt / title (its default image renderer
    // interpolates both raw), so this must NOT escape them again. Only the src is
    // ours; everything else — including cleanUrl() on a src we leave alone — stays
    // marked's job, so non-inlined images render exactly as before.
    // The edit page shows a picture's file as an embedded copy, so a picture in a
    // line of text carries its source on the element, for lib/editor/inline-md.js
    // to write back. A top-level paragraph that is one picture has none: it is a
    // block to select, with a toolbar of its own, not a text to type in.
    let pictureBlock = null;
    const withSource = (html, token) => (opts.editMode && token && !token.block && token !== pictureBlock && /^<img\b[^>]*>$/i.test(html))
      ? '<img data-md2doc-img="' + escText(token.raw) + '"' + html.slice(4) : html;
    renderer.image = function(token) {
      return withSource(imageHtml.apply(this, arguments), token);
    };
    const imageHtml = function(token) {
      const isObj = (token !== null && typeof token === 'object');
      const href  = shownHref(isObj ? (token.href  || '') : (token || ''));
      // v3.18.8: escaped here as marked 14's tokenizer did (see tokenText14()).
      const title = escape14(isObj ? (token.title || '') : (arguments[1] || ''), false);
      const text  = escape14(isObj ? (token.text  || '') : (arguments[2] || ''), false);

      // v3.4.0 §4: drawio 走 graphviz 那條路（建置時烤成內嵌 SVG），不走圖片
      // 內嵌。判別看的是檔案的根元素而不是副檔名 —— ![](foo.xml) 只有在內容
      // 真的是 mxfile / mxGraphModel 時才是圖，否則原樣落到下面既有的路徑。
      const drawioOut = drawioPlaceholderFor(href, text);
      if (drawioOut) return drawioOut;

      const uri = inlineImageSrc(href);
      if (!uri) {
        // v3.18.8: marked 15's own image renderer builds the alt from the
        // alt's tokens (a citation there came out as "see  [r] "); this is
        // marked 14's, on the text escaped as above.
        let src;
        try { src = encodeURI(href).replace(/%25/g, '%'); } catch (e) { return text; }
        let img = '<img src="' + src + '" alt="' + text + '"';
        if (title) img += ' title="' + title + '"';
        return img + '>';
      }
      // A data: URI is base64 (or an already-encoded payload): no quote, no '<'.
      let out = `<img src="${uri}" alt="${text}"`;
      if (title) out += ` title="${title}"`;
      return out + '>';
    };

    // R7 甲 (v3.13.1): a block that is nothing but one or more native <svg>
    // elements gets the class inline-svg, so dark mode can put it on a white
    // plate like images and draw.io. Decided on the block's own source, not
    // its tokens: marked lexes '<svg><text>x</text></svg>' on one line as a
    // paragraph of html,html,text,html,html tokens, and '<svg ...>' alone on
    // its first line as one block html token. Outside the svg elements only
    // whitespace may appear, so an svg inside prose is never wrapped. Reader
    // output only: edit mode keeps its block DOM exactly as it was.
    // Not covered: an svg in a tight list item or a table cell reaches the
    // renderer as inline tokens with no block of its own, so it gets no plate.
    // HTML comments are dropped before any <svg> is looked at: '<!-- <svg> -->'
    // opens nothing.
    function noComments(src) { return String(src || '').replace(/<!--[\s\S]*?-->/g, ''); }
    function isSvgOnly(src) {
      const s = noComments(src).trim();
      if (!/^<svg[\s>]/i.test(s) || !/<\/svg>$/i.test(s)) return false;
      const tag = /<(\/?)svg\b[^>]*?(\/?)>/gi;
      let depth = 0, last = 0, m;
      while ((m = tag.exec(s)) !== null) {
        if (depth === 0 && s.slice(last, m.index).trim()) return false;
        if (m[1]) depth--; else if (!m[2]) depth++;
        if (depth < 0) return false;
        last = tag.lastIndex;
      }
      return depth === 0 && !s.slice(last).trim();
    }
    // An outer <svg> that a blank line split into several html blocks is still
    // open while its later blocks render; a <div> there would close it early, so
    // no html block is wrapped until it closes. Only raw html blocks can keep an
    // svg open: a paragraph's <p> and </p> end any open svg in the browser's
    // parser (measured in Chromium and WebKit), so a paragraph always resets the
    // count, and text in a code span or an svg left unclosed inside a paragraph
    // never holds later blocks hostage. Counted per block, in document order.
    let openSvg = 0;
    function svgNet(src) {
      const tag = /<(\/?)svg\b[^>]*?(\/?)>/gi;
      let n = 0, m;
      const s = noComments(src);
      while ((m = tag.exec(s)) !== null) { if (m[1]) n--; else if (!m[2]) n++; }
      return n;
    }
    function wrapsSvg(src) {
      const wrap = openSvg === 0 && isSvgOnly(src);
      openSvg = Math.max(0, openSvg + svgNet(src));
      return wrap;
    }
    function wrapsSvgParagraph(src) {
      openSvg = 0;
      return isSvgOnly(src);
    }
    // v3.17.4 E5: an svg that is real inline html among a block's own inline
    // tokens (a code span naming it is not one). The reader marks the block
    // with data-svg-plate so dark mode plates it, whatever text sits beside it.
    function hasInlineSvg(toks) {
      return Array.isArray(toks) && toks.some((tk) => tk && ((tk.type === 'html' && /<svg[\s>]/i.test(String(tk.raw || ''))) ||
        (tk.type === 'text' && hasInlineSvg(tk.tokens))));
    }

    const baseHtml = renderer.html.bind(renderer);
    renderer.html = function(token) {
      // v3.17.10 R3: an inline html token the browser would not keep in the
      // DOM (marked by markDomAbsentHtml() below) reaches the edit page as a
      // placeholder comment, which lib/editor/inline-md.js writes back as
      // these bytes. Edit mode only; the reader gets the token as before.
      if (opts.editMode && token && token.md2docRaw) {
        return '<!--md2doc-raw:' + encodeURIComponent(String(token.raw)) + '-->';
      }
      // v3.17.11 R4: a source `<span>` the editor must write back (above).
      if (opts.editMode && token && token.md2docSpan) return '<span data-md2doc-span="">';
      const out = withSource(inlineImagesInHtmlChunk(baseHtml.apply(this, arguments)), token);
      if (!opts.editMode && token && token.block && wrapsSvg(token.text)) {
        return '<div class="inline-svg">' + out.trim() + '</div>\n';
      }
      return out;
    };

    // Spec §3.12 — a markdown HARD BREAK and a literal '<br>' the source spelled
    // out by hand both reach the DOM as an identical <br> element, and
    // lib/editor/inline-md.js sees only the DOM. So editing ANY block holding a
    // hard break degraded it to a literal '<br>' and cost the file a line
    // (measured, list AND paragraph: '- a··' / '  b ~t' -> '- a<br>b \~t').
    //
    // THIS LAYER is the only place the two are still distinguishable: marked
    // lexes a hard break as a `br` token, which arrives here, and a literal
    // '<br>' as an inline `html` token, which goes to renderer.html above
    // (verified: marked.lexer('x  \ny')[0].tokens -> ['text','br','text'] while
    // marked.lexer('x<br>y')[0].tokens -> ['text','html','text']). That
    // separation holds because `breaks: false` is pinned in the setOptions()
    // call below — under breaks:true every single newline would arrive here too
    // and the marker would stop meaning "hard break".
    //
    // Edit mode only: reader and PDF output must stay byte-identical, and the
    // attribute has no reader-side meaning. The Shift+Enter literal-'<br>'
    // round-trip contract is untouched by construction — such a <br> never
    // passes through this function.
    if (opts.editMode) {
      renderer.br = function() { return '<br data-hard-break="1">'; };
    }

    let waveBlockCount = 0;
    renderer.code = function(token) {
      // token is either a string (old API) or {text, lang} object (new API)
      const lang = (typeof token === 'object') ? (token.lang || '') : (arguments[1] || '');
      const code = (typeof token === 'object') ? token.text : token;

      if (lang === 'wavedrom') {
        usesWaveDrom = true;
        waveBlockCount++;
        waveSources.push(code);
        // CLI-only: the CLI passes its source path as opts.warnWaveOverflow;
        // library and --edit renders leave it unset and stay silent.
        // One line per diagram, never one per label (final review M1): the
        // per-label lines of one diagram each named their own scale, and
        // following the first ("set to 2") left the next one ("to 4") still
        // overflowing. The line names the count, the label that needs the
        // most, and the one scale that fits them all (suggestScale).
        if (opts.warnWaveOverflow) {
          try {
            const parsed = waveCodec.parseSource(code);
            if (!parsed.ok) {
              say(opts.report, `[WARN] WaveDrom diagram ${waveBlockCount} not drawn at render time (${String(parsed.message).split('\n')[0]}): the page draws it on open, or shows an error if the source is wrong`,
                { code: 'wavedrom-syntax', src: code, reason: String(parsed.message).split('\n')[0] });
            }
            const list = parsed.ok ? waveOverflow.overflowOf(parsed.doc) : [];
            if (list.length > 0) {
              let worst = list[0];
              for (const o of list) if (o.needScale > worst.needScale) worst = o;
              const named = '"' + worst.label + '" in ' + worst.name;
              const what = list.length === 1
                ? '1 data label is wider than its segment (' + named + ')'
                : list.length + ' data labels are wider than their segments (worst: ' + named + ')';
              say(opts.report, `md2doc: ${opts.warnWaveOverflow}: wavedrom #${waveBlockCount}: ${what}; set config.hscale to ${waveOverflow.suggestScale(list)} (estimated)`,
                { code: 'wavedrom-label', src: code, reason: `${what}; set config.hscale to ${waveOverflow.suggestScale(list)} (estimated)` });
            }
          } catch (e) { /* a warning must never break a render */ }
        }
        return waveScript(code);
      }
      if (lang === 'mermaid') {
        usesMermaid = true;
        // Escape so the browser delivers the literal source to mermaid. Raw
        // injection lets the HTML parser consume entities and tags first —
        // an author's &lt;IP&gt; became an <IP> element mermaid sanitized
        // away — diverging from GitHub's escaped-code-block semantics.
        const mermaidHost = `\n<div class="mermaid">\n${escapeHtml(code)}\n</div>\n`;
        mermaidJobs.push({ src: code, emitted: mermaidHost });
        return mermaidHost;
      }
      if (lang === 'math') {
        // Indexed as its TeX, like inline and $$ math (T9b).
        appendSectionText(code);
        // KaTeX renders synchronously to static HTML (class="katex"); no client
        // runtime, no async post-pass. throwOnError:false degrades a bad formula
        // to red error text instead of crashing the whole render.
        try {
          return `\n${katex.renderToString(code, { displayMode: true, throwOnError: false })}\n`;
        } catch (e) {
          const esc = code.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
          return `<pre><code class="language-math">${esc}</code></pre>\n`;
        }
      }
      if (lang === 'dot' || lang === 'graphviz') {
        // Defer rendering to the async bakeGraphviz() post-pass so the
        // synchronous marked() pass stays sync. The dot source is carried as
        // base64 in a data attribute — safe for arbitrary dot syntax (quotes,
        // angle brackets, newlines) inside an HTML attribute.
        const b64 = Buffer.from(code, 'utf8').toString('base64');
        return '\n' + GRAPHVIZ_PLACEHOLDER.html([b64]) + '\n';
      }
      // Default: fenced code. v3.10.0 colours registered languages here, at
      // render time (lib/highlight.js); an unknown or missing language stays
      // plain escaped text. v3.13.1 (T9b): indexed for search as written, so a
      // name that only a code block holds is found and marked.
      appendSectionText(code);
      const coloured = highlightCode(code, lang);
      // The info string goes into an attribute: escape it (an info string such
      // as x" onmouseover=… must stay text). Ordinary language names are unchanged.
      const langAttr = escapeHtml(lang);
      const pre = coloured !== null
        ? `<pre><code class="language-${langAttr} hljs">${coloured}</code></pre>`
        : `<pre><code class="language-${langAttr}">${code.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}</code></pre>`;
      // v3.12.0: the reader's copy button. It sits on a wrapper beside the
      // <pre>, not inside it — <pre> scrolls sideways and would carry the
      // button off with the code. Icon only: a text label would be picked up
      // by search and by select-all. Never in edit mode, where it would land
      // inside the editable surface.
      if (opts.editMode) return pre + '\n';
      return `<div class="code-block">${pre}<button class="code-copy" type="button" aria-label="複製程式碼" title="複製程式碼">${READER_ICONS.copy}</button></div>\n`;
    };

    renderer.heading = function(token) {
      const depth = Number(token.depth || 1);
      const headingText = token.mdHeading !== undefined ? token.mdHeading : stripHtmlTags(flattenTokenText(token.tokens) || token.text || '');
      const headingId = slugifyHeading(headingText);
      const inlineHtml = this.parser.parseInline(token.tokens);
      // v3.8.0 (design review item 4): a leading section number ("4.1 ",
      // "12. ") gets its own span so CSS can widen the gap after it. The
      // space stays in the markup, so textContent is unchanged. Read mode
      // only — the editor turns heading DOM back into Markdown.
      const headingHtml = opts.editMode
        ? inlineHtml
        : (cmp ? cmp.sectionNumber(inlineHtml) : inlineHtml).replace(/^(\d+(?:\.\d+)*\.?)(\s)/, '<span class="sec">$1</span>$2');

      tocItems.push({
        depth,
        id: headingId,
        text: headingText,
      });
      startSection({ depth, id: headingId, text: headingText, search: sectionInlineText(token.tokens) });

      // v3.28.0 (18): 複製此節, right after the #, on every top-level heading
      // of the reader (a heading inside a list or a quote has no section).
      // The edit page draws its own beside the heading's editable surface
      // (lib/editor/client.js), never inside it.
      const secIdx = secSource ? secSource.byToken.get(token) : undefined;
      const secCopy = secIdx === undefined ? ''
        : `<button class="sec-copy" type="button" data-sec="${secIdx}" title="複製此節" aria-label="複製此節">${SEC_COPY_ICON}</button>`;
      return `<h${depth} id="${headingId}" class="heading-with-anchor" data-reader-heading data-reader-depth="${depth}">${headingHtml}<a class="heading-anchor" href="#${headingId}" aria-label="連到「${escapeHtml(headingText.trim())}」">#</a>${secCopy}</h${depth}>\n`;
    };

    // A list item's text is indexed as it renders, in reading order with its
    // block children: marked's parser hands each of the item's block-level
    // text tokens (the only text tokens that carry inline .tokens) to
    // renderer.text. In a loose item the parser then wraps that run of text in
    // a paragraph it makes up from the HTML it just rendered (a formula as
    // KaTeX markup); renderer.text arms a one-shot skip for that paragraph.
    // Real paragraph tokens (in a loose item, those after a nested list) are
    // indexed by renderer.paragraph as usual.
    let looseItemText = false;
    let skipMadeUpParagraph = false;
    const baseText = renderer.text.bind(renderer);
    renderer.text = function(token) {
      if (token && Array.isArray(token.tokens)) {
        appendSectionText(sectionInlineText(token.tokens));
        if (looseItemText) skipMadeUpParagraph = true;
      } else if (token) {
        warnSpacedDiagramRef(token.raw);
      }
      return baseText(token);
    };
    const baseParagraph = renderer.paragraph.bind(renderer);
    // v3.27.0 (10A): the caption a paragraph carries, or null — the title of
    // its one image, when the paragraph is that image and nothing else.
    function loneImageOf(token) {
      const toks = (token && token.tokens) || [];
      const solid = toks.filter((t) => !(t.type === 'text' && !String(t.raw || '').trim()));
      return solid.length === 1 && solid[0].type === 'image' ? solid[0] : null;
    }
    function figureCaptionOf(token) {
      const image = loneImageOf(token);
      const title = String((image && image.title) || '').trim();
      return title ? title : null;
    }
    renderer.paragraph = function(token) {
      // A loose item's text paragraph is made up by marked from the already
      // rendered body, so its svg is real html there (a code span is escaped).
      const madeUp = skipMadeUpParagraph;
      if (skipMadeUpParagraph) {
        skipMadeUpParagraph = false;
      } else {
        appendSectionText(sectionInlineText(token.tokens));
      }
      // v3.27.0 (10A): a paragraph that is one image with a title is a figure,
      // the title its caption under the image (13px, muted, centred on the
      // image's own width). Edit mode keeps the paragraph the editor arms and
      // puts the caption beside it, the block marked data-figure (the
      // edit-mode wrapper below) so the two lay out as the reader's figure.
      const caption = figureCaptionOf(token);
      if (caption !== null) {
        const capHtml = escape14(caption, false);
        if (opts.editMode) return baseParagraph(token) + '<div class="md-figcaption">' + capHtml + '</div>\n';
        return '<figure class="md-figure">' + this.parser.parseInline(token.tokens) +
          '<figcaption>' + capHtml + '</figcaption></figure>\n';
      }
      // R7 甲: see isSvgOnly above renderer.html.
      if (!opts.editMode && wrapsSvgParagraph(token.raw)) {
        return baseParagraph(token).replace(/^<p>/, '<p class="inline-svg">');
      }
      if (!opts.editMode && (hasInlineSvg(token.tokens) || (madeUp && /<svg[\s>]/i.test(String(token.text || ''))))) {
        return baseParagraph(token).replace(/^<p>/, '<p data-svg-plate="1">');
      }
      // v3.40.0: a 「圖 N：」 paragraph right below a figure, or a 「表 N：」 one
      // right above a table (lib/captions.js decides, on the top-level tokens),
      // is drawn as a caption: the image caption's size, colour and centring.
      if (token.mdCaption) {
        return baseParagraph(token).replace(/^<p>/, '<p class="md-caption md-caption-' + token.mdCaption + '">');
      }
      // v3.43.2: a paragraph that is one picture is centred, as a diagram is.
      // (A drawing's paragraph goes: DRAWIO_ONLY_PARAGRAPH matches a bare one.)
      if (!opts.editMode && loneImageOf(token)) {
        return baseParagraph(token).replace(/^<p>(?=\s*<img[\s>])/, '<p class="md-image">');
      }
      return baseParagraph(token);
    };

    const baseListitem = renderer.listitem.bind(renderer);
    renderer.listitem = function(token) {
      // Indexes nothing itself: see renderer.text above.
      const outerLoose = looseItemText;
      looseItemText = !!token.loose;
      let html;
      try {
        html = baseListitem(token);
      } finally {
        looseItemText = outerLoose;
      }
      // v3.17.4 E5: a tight item's own text sits straight in the li (no p). Marked
      // last, because the task wrapping below anchors on a bare li tag.
      const plateTight = (h) => (!opts.editMode && !token.loose && hasInlineSvg(token.tokens))
        ? h.replace(/^<li( class="[^"]*")?/, '$& data-svg-plate="1"') : h;
      if (!token.task) return plateTight(html);
      // v3.10.0: a task item drops its bullet and keeps its own text in a span,
      // so a checked item's strike-through stops at its own words — CSS
      // text-decoration cannot be undone on a nested child list. Shapes: tight
      // (text then an optional block child — a nested list, blockquote, code,
      // table…), loose (inside a <p>), leaf. The span ends at whichever comes
      // first: a block child's opening tag, the loose item's </p>, or </li>.
      const cls = token.checked ? 'task-item is-checked' : 'task-item';
      const m = html.match(/^<li>([\s\S]*?<input[^>]*>)([\s\S]*?)(<(?:ul|ol|blockquote|pre|table|div|p|h[1-6])[\s>][\s\S]*|<\/p>[\s\S]*|<\/li>\s*)$/);
      if (!m) return plateTight(html.replace(/^<li>/, '<li class="' + cls + '">'));
      // v3.24.0: the checkbox is named by the item's text (taskLabelOf()).
      const box = m[1].replace(/<input([^>]*)>$/, '<input$1 aria-label="' + taskLabelOf(m[2]) + '">');
      return plateTight('<li class="' + cls + '">' + box + ' <span class="task-text">' + m[2].trim() + '</span>' + m[3]);
    };

    const baseBlockquote = renderer.blockquote.bind(renderer);
    // The top-level token the edit loop is rendering, when it is a blockquote.
    let editQuoteTop = null;
    renderer.blockquote = function(token) {
      // Its paragraphs index themselves (indexing them here too doubled them).
      const outerLoose = looseItemText;
      looseItemText = false;
      try {
        // v3.28.0 (17A): a `> [!NOTE]` … blockquote (lib/spec-syntax.js took
        // its marker line off) is a callout: a title row, then its body.
        // v3.28.0: a TOP-LEVEL blockquote on the edit page wraps its body in
        // .ed-quote-body, the surface client.js arms for in-place editing
        // (the callout's title row stays outside it, so it is never typed in).
        const editTop = opts.editMode && token === editQuoteTop;
        if (token.callout || editTop) {
          const kind = token.callout;
          const title = kind ? '<div class="t">' + ICON_SVG_OPEN +
            CALLOUT_ICONS[kind] + '</svg>' + specSyntax.CALLOUT_LABELS[kind] + '</div>\n' : '';
          const body = this.parser.parse(token.tokens);
          return '<blockquote' + (kind ? ' class="callout co-' + kind + '"' : '') + '>' + (kind ? '' : '\n') + title +
            (editTop ? '<div class="ed-quote-body">' + body + '</div>' : body) + '</blockquote>\n';
        }
        return baseBlockquote(token);
      } finally {
        looseItemText = outerLoose;
      }
    };

    renderer.table = function(token) {
      collectCellText(token.header);
      if (Array.isArray(token.rows)) {
        for (const row of token.rows) {
          collectCellText(row);
        }
      }

      const classes = classifyColumns(token);
      const colHtml = classes
        .map((c) => (c === 'col-default' ? '<col>' : `<col class="${c}">`))
        .join('');
      const cellClassAttr = (i, mark) => {
        const own = { 'col-narrow': 'cell-narrow', 'col-prose': 'cell-prose' }[classes[i]] || '';
        if (cmp && mark) return cmp.attrs(mark, own);
        return own ? ' class="' + own + '"' : '';
      };
      const rowMark = (r) => (cmp && token.cmpRows && token.cmpRows[r] ? cmp.attrs(token.cmpRows[r]) : '');
      const alignStyle = (cell) => (cell && cell.align)
        ? ` style="text-align:${cell.align}"`
        : '';

      const headerCells = (token.header || []).map((cell, i) => {
        const inner = cell && Array.isArray(cell.tokens)
          ? this.parser.parseInline(cell.tokens)
          : '';
        return `<th${cellClassAttr(i, cell && cell.cmpCell)}${alignStyle(cell)}>${inner}</th>`;
      }).join('');
      const headerHtml = `<thead><tr${rowMark(0)}>${headerCells}</tr></thead>`;

      // The edit page keeps a row's cells past the header's columns (GFM draws
      // none of them) on the row, for table-md.js to write back.
      const extraAttr = (r) => {
        const line = opts.editMode && token.raw ? token.raw.split('\n')[r + 2] : undefined;
        const extra = line === undefined ? null : extraCellsOf(line, token.header.length);
        return extra === null ? '' : ' data-md2doc-extra="' + escText(extra) + '"';
      };
      const bodyRows = Array.isArray(token.rows) ? token.rows.map((row, r) => {
        const cells = (row || []).map((cell, i) => {
          const inner = cell && Array.isArray(cell.tokens)
            ? this.parser.parseInline(cell.tokens)
            : '';
          return `<td${cellClassAttr(i, cell && cell.cmpCell)}${alignStyle(cell)}>${inner}</td>`;
        }).join('');
        return `<tr${extraAttr(r)}${rowMark(r + 1)}>${cells}</tr>`;
      }).join('') : '';
      const bodyHtmlPart = `<tbody>${bodyRows}</tbody>`;

      return `<table>\n<colgroup>${colHtml}</colgroup>\n${headerHtml}\n${bodyHtmlPart}\n</table>\n`;
    };

    // subscript/superscript and $…$/$$…$$ KaTeX extensions are installed once
    // at module-require time (see the top-level marked setup above) — marked's
    // global extension registry is shared, and marked.use() has no de-dup.
    // setOptions() through the marked.parse()/parser()/lexer() calls below
    // must stay synchronous: marked keeps its renderer/options as shared
    // global state, so an await between setOptions and parse would let a
    // concurrent renderMarkdown() call for a DIFFERENT request overwrite
    // this renderer mid-render (the editor server handles requests
    // concurrently, unlike the one-shot CLI).
    if (cmp) cmp.install(renderer, { escapeHtml, icons: READER_ICONS });
    marked.setOptions({ gfm: true, breaks: false, renderer });

    // `[[ref-id, §sub]]` citations are the `citation` inline extension
    // installed at require time (v3.17.9 D8); there is no text pre-pass, so
    // marked reads the file's own bytes and the block map's lines are the
    // file's lines.

    // A $$ block's TeX reaches the index through the blockKatex hook at the
    // top of the file, set only while this render's synchronous parse runs.
    if (opts.editMode) {
      // Ranges are computed on the file's own text (no pre-pass since
      // v3.17.9), so they are the lines the client holds (still guarded by
      // the '[[...]] must not shift lines' test).
      const { buildBlockMap } = require('./editor/blockmap.js');
      const map = buildBlockMap(md);
      blocks = map.blocks;
      // marked.lexer() inline-lexes as part of block lexing (verified against
      // marked 14.1.4: a paragraph token's `.tokens` already holds resolved
      // inline tokens such as `strong`/`link`, not raw text) — so
      // marked.parser([t]) on one already-lexed top-level token reproduces
      // exactly what the whole-document parse would emit for that token,
      // using the same renderer/options set above.
      const tokens = marked.lexer(md);
      markDomAbsentHtml(tokens);
      // v3.40.0: caption paragraphs drawn as captions, and the figures / tables
      // that still need one (the placeholder client.js draws in the block).
      const capNeeds = markCaptionTokens(tokens);
      // v3.51.0: what a caption typed there begins with, the way this document
      // numbers (「圖 3-2：」). Told only where it is not the plain 「圖 N：」.
      const capPrefix = capNeeds.size ? numbering.prefixes(splitLines(md)) : null;
      parts = [];
      // `v` is the block cursor; `prevLi`/`types` are the §3.8 run state the
      // flat list renderer above threads through its own recursion (see
      // liRunStartsHere()).
      const biRef = { v: 0, prevLi: null, types: [] };
      // The edit page searches this index too: renderEditModeList indexes each
      // item through these two, once, in the edit DOM's order (an item's own
      // block, then its nested lists).
      biRef.indexInline = (inlineTokens) => appendSectionText(sectionInlineText(inlineTokens));
      // v3.18.0: a continuation paragraph renders and is plated as a
      // top-level paragraph is (renderContinuationBlock()).
      biRef.parsePara = (tk) => marked.parser([tk]);
      biRef.paraSvgPlate = (tk) => wrapsSvgParagraph(tk.raw) || hasInlineSvg(tk.tokens);
      biRef.parseItem = (ownTokens) => {
        const outerLoose = looseItemText;
        looseItemText = true;
        try {
          return marked.parser(ownTokens);
        } finally {
          looseItemText = outerLoose;
        }
      };
      try {
        blockMathText = appendSectionText;
        inlineMathChips = true;
        specSyntax.beginFootnotes({ editMode: true, tokens });
        for (let ti = 0; ti < tokens.length; ti++) {
          const t = tokens[ti];
          if (t.type === 'space') continue;
          if (map.rowsBefore[ti]) {
            resetLiRunState(biRef);
            parts.push(...blankRowParts(blocks, biRef.v, map.rowsBefore[ti]));
            biRef.v += map.rowsBefore[ti];
          }
          if (t.type === 'list') {
            parts.push(...renderEditModeList(t, blocks, biRef));
            continue;
          }
          resetLiRunState(biRef); // §3.8 rule (c): a non-li block ends every run
          const b = blocks[biRef.v++];
          // v3.28.0: the front matter and a footnote definition are drawn
          // where they stand (the reader moves them). v3.29.0: both are
          // edited in place (client.js); MD 原始碼 stays on the ⠿ menu.
          if (t.type === 'frontMatter' || t.type === 'footnoteDef') {
            let own;
            if (t.type === 'frontMatter') {
              own = frontMatterEditHtml(t.frontMatter);
            } else {
              const n = specSyntax.footnoteNumberOf(t.label);
              // v3.29.0 (2A): the text is its own surface (.fn-def-t, armed by
              // client.js when the definition is one line); the number is
              // chrome the caret never enters.
              own = '<div class="fn-def" data-fn-label="' + escText(t.label) + '">' +
                '<sup class="fn-def-n" contenteditable="false">[' + (n === null ? escText(t.label) : n) + ']</sup> ' +
                '<span class="fn-def-t">' + marked.Parser.parseInline(t.tokens, marked.defaults) + '</span></div>';
            }
            parts.push(`<div class="ed-block" data-block-id="${b.id}" data-block-type="${b.type}">` + own + '</div>');
            continue;
          }
          editQuoteTop = t.type === 'blockquote' ? t : null;
          pictureBlock = t.type === 'paragraph' ? loneImageOf(t) : null;
          let inner;
          try {
            inner = liftLeadAnchor(marked.parser([t]));
          } finally {
            editQuoteTop = null;
            pictureBlock = null;
          }
          // v3.14.0 T10: the reader wraps an svg-only block in .inline-svg for the
          // dark white plate; edit mode keeps its DOM, so it marks the wrapper.
          const svgPlate = ((t.type === 'html' && t.block && wrapsSvg(t.text)) ||
            (t.type === 'paragraph' && (wrapsSvgParagraph(t.raw) || hasInlineSvg(t.tokens)))) ? ' data-svg-plate="1"' : '';
          // v3.27.0 (10A): a captioned image (renderer.paragraph above).
          const figure = t.type !== 'paragraph' || !loneImageOf(t) ? ''
            : ' data-image="1"' + (figureCaptionOf(t) !== null ? ' data-figure="1"' : '');
          // v3.40.0: a figure or table with no caption: its kind and number.
          const need = capNeeds.get(ti);
          const prefix = need && capPrefix[need.kind][need.n - 1] ? capPrefix[need.kind][need.n - 1].prefix : null;
          const capAttr = need ? ' data-cap="' + need.kind + '" data-cap-n="' + need.n + '"' +
            (prefix && prefix !== captions.captionPrefix(need.kind, need.n) ? ' data-cap-prefix="' + escText(prefix) + '"' : '') : '';
          parts.push(
            `<div class="ed-block" data-block-id="${b.id}" data-block-type="${b.type}"${svgPlate}${figure}${capAttr}>` +
            inner + '</div>'
          );
        }
        parts.push(...blankRowParts(blocks, biRef.v, map.rowsEnd));
        biRef.v += map.rowsEnd;
      } finally {
        blockMathText = null;
        inlineMathChips = false;
        specSyntax.endFootnotes();
      }
      // Development-time alignment guard: the render walk and blockmap.js's
      // pushListItemBlocks must consume blocks[] in lockstep. A mismatch means
      // the two DFS orders have drifted apart, which silently mis-attributes
      // every subsequent block id — far better to fail loudly here.
      if (biRef.v !== blocks.length) {
        throw new Error('edit-mode render consumed ' + biRef.v +
          ' blocks but the block map has ' + blocks.length);
      }
      // A tag pair with nothing in it is kept: the editor drops one that a deletion
      // or a split left behind, and tells the two apart by this.
      parts = parts.map((p) => p.replace(/<(su[bp])><\/\1>/g, '<$1 data-md2doc-mark="empty"></$1>'));
      // v3.2.0: bake EACH part, then join — not join-then-bake. The patch path
      // inserts parts[i] straight into the DOM and the client has no graphviz
      // renderer (__md2docInitDiagrams handles only mermaid and WaveDrom), so
      // an unbaked part lands as an empty <div class="graphviz">. bakeGraphviz
      // short-circuits on parts with no data-graphviz-src, and each placeholder
      // falls entirely inside one part, so this is byte-identical to baking the
      // joined string.
      parts = await Promise.all(parts.map((p) => bakeGraphviz(p)));
      // v3.4.0 §4: 與 graphviz 同一個理由 —— 逐 part 烤，不是 join 之後才烤。
      // patch 路徑會把 parts[i] 直接插進 DOM，而用戶端沒有 drawio 渲染器
      // （__md2docInitDiagrams 只處理 mermaid 與 WaveDrom），沒烤的 part 會
      // 變成一個空的 <div class="drawio">。與 bakeGraphviz 不同的是 drawio
      // 需要一顆 headless Chromium，所以逐 part 依序（而非並行）烤，讓所有
      // part 共用同一顆延遲啟動的 browser，一份文件最多開一次。
      const drawioBrowser = callerBrowser || makeLazyBrowserRef();
      try {
        for (let i = 0; i < parts.length; i++) {
          parts[i] = await bakeDrawio(parts[i], drawioBrowser, drawioMemo, true);
        }
        // v3.30.0 (perf): Mermaid drawn here too, light and dark, when the
        // caller keeps a memo for it (the editor server does,
        // lib/mermaid-bake.js); with every host baked the page ships no engine.
        if (opts.mermaidMemo && mermaidJobs.length > 0 && localMermaidJs) {
          // A commit's render (partsOnly) waits for its new diagrams once the
          // bake page is up (one diagram: tens of ms, less than the page
          // loading the engine to draw it); the open never waits for a launch.
          const mb = await bakeEditMermaidParts(parts, mermaidJobs, drawioBrowser, opts.mermaidMemo,
            !!(opts.partsOnly && opts.mermaidMemo.warm));
          editMermaidBaked = mb.all;
          editMermaidPending = mb.pending;
        }
      } finally {
        if (!callerBrowser) await drawioBrowser.closeIfOpen();
      }
      bodyHtml = parts.join('\n');
    } else {
      let fnState = null;
      try {
        blockMathText = appendSectionText;
        fnState = specSyntax.beginFootnotes({ editMode: false, tokens: cmp ? cmp.newTokens : null });
        // v3.28.0 (18): lexed here rather than inside marked.parse() so each
        // top-level heading's source offset is known to renderer.heading
        // (複製此節 copies the section's Markdown). Same steps as
        // marked.parse: lex, walkTokens, parse (no hooks are installed).
        const readerTokens = cmp ? cmp.tokens : marked.lexer(md);
        if (!cmp && marked.defaults.walkTokens) marked.walkTokens(readerTokens, marked.defaults.walkTokens);
        if (!cmp) { markCaptionTokens(readerTokens); secSource = sectionSourceMap(readerTokens, md); }
        bodyHtml = marked.parser(cmp ? readerTokens : withBlankRows(readerTokens, md));
        // v3.28.0: the referenced definitions, after the document, rendered
        // while the numbering is still live (a reference inside a note).
        bodyHtml += footnotesSectionHtml(fnState, (label) =>
          marked.Parser.parseInline(fnState.defs.get(label).tokens, marked.defaults));
      } finally {
        blockMathText = null;
        specSyntax.endFootnotes();
      }
    }
    // Both the ```math fence and the $/$$ extension emit class="katex" — a single
    // post-parse scan is the source of truth for conditional CSS injection.
    if (!opts.editMode) bodyHtml = insertFrontMatterBlock(renderDocMetaBlock(bodyHtml), frontMatter);
    // Draw every WaveDrom diagram now, in Node, the way WaveDrom.ProcessAll()
    // would in the browser, so the reader page carries static SVG and no
    // engine (a 9-diagram spec spent ~130ms of main thread drawing them at
    // open). null means "leave it to the browser": the engine stays embedded.
    if (!opts.editMode && usesWaveDrom) {
      const bakedWave = bakeWaveDromBody(bodyHtml, waveSources);
      if (bakedWave !== null) { bodyHtml = bakedWave; usesWaveDrom = false; }
    }
    // A comparison is drawn again after every change taken back: each diagram once.
    if (cmp && mermaidJobs.length > 0 && localMermaidJs) {
      const body = [bodyHtml];
      await bakeEditMermaidParts(body, mermaidJobs, callerBrowser, cmp.mermaidMemo, true, diagramPage.errorHtml);
      bodyHtml = body[0];
      usesMermaid = mermaidJobs.some((j) => cmp.mermaidMemo.get(j.src) === undefined);
      mermaidJobs.length = 0;
    }
    usesMath = /class="katex/.test(bodyHtml);
    const sectionData = sections.map((section) => ({
      id: section.id,
      depth: section.depth,
      title: section.title,
      searchText: section.searchTextParts.join(' '),
    }));
    serializedSections = JSON.stringify(sectionData).replace(/</g, '\\u003c');
    liveToc = { html: '', chapters: false, sections: sectionData };
    // The edit page gets the sidebar without one too, not shown (data-toc-empty),
    // so a first heading typed there has an outline to go into.
    if (cmp) tocHtml = cmp.listHtml(bodyHtml);
    else if (tocItems.length > 0 || opts.editMode) {
      const tocTree = buildTocTree(tocItems);
      // v3.13.1 (R3): two or more H1s kept as the TOC's top level are
      // chapters; the marker lets CSS set each chapter apart with a rule and
      // a gap. A flattened single-H1 TOC (its H2s on top) never carries it.
      const tocRoots = flattenSingleRoot(tocTree);
      const tocChapters = tocRoots === tocTree && tocTree.filter((n) => n.depth === 1).length >= 2;
      liveToc = { html: renderTocNodes(tocRoots), chapters: tocChapters, sections: liveToc.sections };
      tocHtml = `<aside class="reader-sidebar" data-reader-sidebar>
  <section class="reader-tools">
    <label class="reader-search-label" for="doc-search-input">搜尋</label>
    <div class="reader-search-row">
      <input type="search" id="doc-search-input" placeholder="搜尋">
      <button id="doc-search-submit" type="button" tabindex="-1">搜尋</button>
      <button id="doc-search-clear" type="button" aria-label="清除搜尋" title="清除搜尋">${READER_ICONS.x}</button>
    </div>
  </section>
  <section class="search-results" id="search-results" hidden>
    <div class="search-results-header">
      <span class="search-results-title">搜尋結果</span>
      <span id="search-result-count" class="reader-status">0</span>
      <button id="search-prev" type="button" disabled aria-label="上一個結果" title="上一個結果">${READER_ICONS.up}</button>
      <button id="search-next" type="button" disabled aria-label="下一個結果" title="下一個結果">${READER_ICONS.down}</button>
    </div>
    <div id="search-results-list"></div>
  </section>
  <nav class="toc" aria-label="目錄" data-reader-toc${tocChapters ? ' data-toc-chapters' : ''}>
    <div class="toc-header">
      <span class="toc-title">目錄</span>
      <div class="toc-header-actions">
        <button id="toc-expand-all" type="button" aria-label="全部展開" title="全部展開">${READER_ICONS.unfold}</button>
        <button id="toc-collapse-all" type="button" aria-label="全部收合" title="全部收合">${READER_ICONS.fold}</button>
        <button id="capture-mode-toggle" type="button"${opts.editMode ? ' data-edit-capture' : ''} aria-label="截圖模式" title="截圖模式（Esc 離開）">${READER_ICONS.camera}</button>
        <button id="toc-collapse-toggle" type="button" aria-expanded="true" aria-label="收合目錄" title="收合／展開側欄">${READER_ICONS.panel}</button>
      </div>
      <div class="toc-breadcrumb" data-toc-breadcrumb aria-label="目前位置"></div>
    </div>
    ${liveToc.html}
  </nav>
  <nav class="toc-rail" aria-label="章節總覽" data-toc-rail><div class="toc-rail-track"><div class="toc-rail-band"></div></div></nav>
</aside>
<div class="sidebar-splitter" id="sidebar-splitter" role="separator" aria-orientation="vertical"></div>`;
    }
  }

  // v3.30.0 (perf): POST /api/render reads parts, blocks, drawioRefs and toc,
  // never `html`. Building the page around them (a 4.7 MB string on a spec,
  // scanned by both bakes and themed) was a third of that route's time. Every
  // part is baked above (Graphviz and draw.io, so drawioRefs is complete) and
  // nothing below this line touches parts, blocks, drawioRefs or liveToc.
  if (opts.editMode && opts.partsOnly) {
    return {
      html: null, bodyHtml, parts, blocks,
      drawioRefs: Array.from(drawioRefs, ([p, stamp]) => ({ path: p, stamp })),
      toc: liveToc, mermaidPending: editMermaidPending,
    };
  }

  // The page's half of lib/diagram-page.js: only where there is a drawing or a
  // picture to print, not for the svg of a button or a callout's icon (the edit page can be given one later).
  const diagramPageTag = opts.editMode || usesWaveDrom || usesMermaid || usesDrawio ||
    GRAPHVIZ_PLACEHOLDER.probe.test(bodyHtml) || /<img[\s>]|<(?:div|p)\s(?:[^<>]*\s)?(?:class="(?:mermaid|graphviz|drawio|inline-svg)\b|id="WaveDrom_Display_)/i.test(bodyHtml)
    ? '<script data-md2doc-diagram-page>\n' + DIAGRAM_PAGE_JS + '\nmd2docDiagramPage.installPrint();\n</script>\n\n'
    : '';

  // ── HTML template ────────────────────────────────────────────────────────────
  // v3.28.0 (18): the reader's 複製此節 — the source its text/plain is cut
  // from, and lib/section-copy.js. `<` is escaped so no string in the file
  // can close the data tag.
  const secSourceTags = secSource && secSource.list.length
    ? '<script id="md2doc-section-source" type="application/json">' +
      JSON.stringify({ text: secSource.text, sections: secSource.list, notes: secSource.notes }).replace(/</g, '\\u003c') +
      '</script>\n<script>\n' + SECTION_COPY_JS + '\nmd2docSectionCopy.installReader();\n</script>\n'
    : '';
  const figureIdTag = !opts.editMode && /<p class="md-caption md-caption-below"><a\s+(?:id|name)/.test(bodyHtml)
    ? '<script>\n' + FIGURE_ID_JS + '\n</script>\n' : '';
  // v3.51.0: a link whose target is gone, with its line. lib/check.js looks at
  // every link itself and leaves this one out.
  if (!opts.editMode && !cmp) {
    for (const ref of numbering.deadRefs(splitLines(md))) {
      if (!new RegExp(' (?:id|name)="' + escText(ref.id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"').test(bodyHtml)) {
        say(opts.report, '[WARN] line ' + (ref.line + 1) + ': [' + ref.text.replace(/\s+/g, ' ') + '](#' + ref.id + ') leads nowhere: nothing in this file has that id', { code: 'link-dead' });
      }
    }
  }
  // v3.26.0 (13A): the page title (and so the PDF's Title metadata, which
  // Chromium takes from it) is the document's first H1; a document without
  // one keeps the file name without .md, escaped (it never was before).
  // v3.28.0: between the two, a front matter `title` names the page when the
  // document has no H1 of its own (and is ignored when it does).
  const title = firstH1Text(bodyHtml) ||
    (frontMatter && frontMatter.title ? escText(frontMatter.title) : escapeTitleText(path.basename(src, '.md')));

  // Edit-mode only: the reader runtime's diagram init becomes a re-invokable,
  // idempotent hook (needed by a later task so re-rendered blocks can trigger
  // diagram init again after a DOM swap, without a full page reload).
  // Mermaid is explicitly initialized with startOnLoad:false here and driven
  // entirely through this hook — running it alongside the non-edit path's
  // `startOnLoad:true` auto-scan would race the same DOMContentLoaded event
  // and risk mermaid processing (or erroring on) the same node twice.
  // WaveDrom is driven entirely through this hook too (the non-edit path's
  // own 4x-retry `renderWaveDrom` script is dropped in edit mode below) —
  // WaveDrom.ProcessAll() (node_modules/wavedrom/lib/process-all.js) always
  // rescans `document.querySelectorAll('*')` for elements whose `.type` is
  // (case-insensitively) 'wavedrom' and unconditionally inserts a fresh
  // WaveDrom_Display_* node for every match; it never marks a source node
  // processed. Calling it more than once therefore re-renders (and
  // duplicates the DOM nodes for) every diagram already rendered, not just
  // new ones — confirmed empirically via puppeteer: 3 consecutive
  // ProcessAll() calls produced WaveDrom_Display_* counts 1 -> 2 -> 3. Worse,
  // ProcessAll() numbers whatever it finds THIS call starting at index 0
  // (WaveDrom_Display_0, WaveDrom_Display_1, ...), and internally resolves
  // both the source JSON (`eva('InputJSON_' + i)`) and the render target
  // (`renderWaveForm` -> `getElementById('WaveDrom_Display_' + i)`) via
  // getElementById — so on a second call, an id reused from an EARLIER call
  // that's still sitting on an old, already-rendered node collides with the
  // new call's id 0, and getElementById resolves to whichever element is
  // FIRST in document order: a stale id can make a brand-new diagram get
  // rendered from an old diagram's source JSON, or into an old diagram's
  // display div (silently overwriting it), leaving the true new div empty —
  // confirmed empirically the same way (adding a fresh unprocessed wavedrom
  // script and re-invoking left the new WaveDrom_Display_* node with no
  // <svg> while the original diagram's div picked up the new content
  // instead). `type="WaveDrom"` / `id="InputJSON_*"` / `id="WaveDrom_Display_*"`
  // are the only signals ProcessAll and its helpers use, so the fix is to
  // reclaim all of those off every already-processed node before each call,
  // so the call's fresh 0-based numbering can never collide with anything
  // still resolvable via getElementById.
  //
  // v3.22.1 (batch 1): the edit page runs under a CSP without 'unsafe-eval'
  // (lib/editor/server.js editPageCsp), and ProcessAll() reads every source
  // with eval (wavedrom/lib/eva.js), so a wavedrom fence in a document was
  // JavaScript run with the editor's rights. When the editor's codec is on the
  // page (window.__md2docWave, injected by the server), md2docWaveNoEval below
  // does what ProcessAll does (same ids, same 0-based index, same
  // notFirstSignal, through the engine's own RenderWaveForm) with the sources
  // parsed by waveCodec.parseSource, never eval'd, and eva.js's checks and
  // error lane for a source it cannot draw. Not carried over: ProcessAll's
  // right-click "save as" menu. Without the codec (a page rendered with
  // editMode outside the edit server) ProcessAll runs as before.
  const diagramInitHookScript = `<script type="text/javascript" data-md2doc-diagram-engine="init-hook">
  var __md2docWavedromSeq = 0;
  // Marked, so the caller draws the page's error box instead of this lane.
  function md2docWaveError(message) {
    var msg = ['tspan', ['tspan', { 'class': 'error h5' }, 'Error: '], message];
    msg.textWidth = 1000;
    return { signal: [{ name: msg }], md2docError: message };
  }
  function md2docWaveSource(codec, text) {
    var r = codec.parseSource(text);
    if (!r.ok) return md2docWaveError(r.message);
    var src = r.doc;
    if (Object.prototype.toString.call(src) !== '[object Object]') {
      return md2docWaveError('[Semantic]: The root has to be an Object: "{signal:[...]}"');
    }
    if (src.signal) {
      if (!Array.isArray(src.signal)) return md2docWaveError('[Semantic]: "signal" object has to be an Array "signal:[]"');
    } else if (src.assign) {
      if (!Array.isArray(src.assign)) return md2docWaveError('[Semantic]: "assign" object hasto be an Array "assign:[]"');
    } else if (!src.reg) {
      return md2docWaveError('[Semantic]: "signal:[...]" or "assign:[...]" property is missing inside the root Object');
    }
    return src;
  }
  function md2docWaveNoEval(codec) {
    var all = document.querySelectorAll('script');
    var nodes = [];
    for (var i = 0; i < all.length; i++) {
      if (String(all[i].type || '').toLowerCase() === 'wavedrom') nodes.push(all[i]);
    }
    for (var k = 0; k < nodes.length; k++) {
      nodes[k].setAttribute('id', 'InputJSON_' + k);
      var shown = document.createElement('div');
      shown.id = 'WaveDrom_Display_' + k;
      nodes[k].parentNode.insertBefore(shown, nodes[k]);
    }
    // ProcessAll's two flags (wavedrom 3.6+): signal before assign; a reg shares nothing.
    var notFirstSignal = false;
    var notFirstAssign = false;
    for (var n = 0; n < nodes.length; n++) {
      // The source as the document has it, without the line breaks around it.
      var raw = nodes[n].getAttribute('data-md2doc-raw');   // waveScript() in lib/md2doc.js
      var text = raw !== null ? raw : nodes[n].textContent.replace(/^\\n/, '').replace(/\\n$/, '');
      var obj = md2docWaveSource(codec, text);
      if (obj.md2docError && window.md2docDiagramPage) {
        window.md2docDiagramPage.boxWaveError(document.getElementById('WaveDrom_Display_' + n), text,
          window.md2docDiagramPage.waveErrorLine(text, obj.md2docError));
        continue;
      }
      WaveDrom.RenderWaveForm(n, obj, 'WaveDrom_Display_', notFirstSignal, notFirstAssign);
      if (obj && obj.signal) notFirstSignal = true;
      else if (obj && obj.assign) notFirstAssign = true;
    }
  }
  window.__md2docInitDiagrams = function (rootEl) {
    rootEl = rootEl || document;
    // v3.10.0: with the theme runtime on the page (lib/theme/runtime.js), new
    // mermaid hosts are drawn through it, in the theme on screen, so a block
    // rebuilt after an edit does not come back light (or recoloured) in dark.
    // v3.30.0: asked first, engine or not: a baked host (lib/mermaid-bake.js)
    // is adopted without one.
    if (!(window.__md2docThemeMermaid && window.__md2docThemeMermaid()) && typeof mermaid !== 'undefined') {
      mermaid.initialize({ startOnLoad: false, ${MERMAID_CONFIG_JS} });
      var mermaidNodes = rootEl.querySelectorAll ? rootEl.querySelectorAll('.mermaid') : [];
      var pending = [];
      for (var i = 0; i < mermaidNodes.length; i++) {
        if (mermaidNodes[i].getAttribute('data-processed') !== 'true') {
          pending.push(mermaidNodes[i]);
        }
      }
      if (pending.length) {
        mermaid.init(undefined, pending);
      }
    }
    if (typeof WaveDrom !== 'undefined') {
      // WaveDrom has no per-root scoping API — ProcessAll() always scans the
      // whole document, so this branch is intentionally NOT scoped to
      // rootEl (known limitation of this hook's "scoped to rootEl" contract
      // for WaveDrom specifically). Only call it when there is at least one
      // still-unprocessed script(type=WaveDrom) source node anywhere in the
      // document; a node is "unprocessed" as long as its type attribute
      // still literally reads "WaveDrom" (case as emitted by the code
      // renderer above).
      var wavePending = document.querySelectorAll('script[type="WaveDrom"]');
      if (wavePending.length) {
        // Reclaim every id ProcessAll's getElementById lookups could
        // otherwise re-resolve to a stale, already-rendered node from an
        // earlier call (see the comment above this script for why).
        var stale = document.querySelectorAll(
          '[id^="WaveDrom_Display_"], script[id^="InputJSON_"]'
        );
        for (var s = 0; s < stale.length; s++) {
          stale[s].id = 'md2doc-wavedrom-done-' + (__md2docWavedromSeq++);
        }
        var waveCodec = window.__md2docWave && window.__md2docWave['wave-codec.js'];
        if (waveCodec && typeof waveCodec.parseSource === 'function' &&
            typeof WaveDrom.RenderWaveForm === 'function') {
          md2docWaveNoEval(waveCodec);
        } else {
          WaveDrom.ProcessAll();
          if (window.md2docDiagramPage) window.md2docDiagramPage.boxWaveErrors();
        }
        for (var j = 0; j < wavePending.length; j++) {
          // ProcessAll() just inserted the display div as the immediately
          // preceding sibling of its source script node (see process-all.js:
          // parentNode.insertBefore(node0, points.item(i))). Tag it with a
          // stable class BEFORE the id reclaim above can ever rename it away
          // (on a later call) — the CSS cursor rule and the lightbox click
          // target selector both key off this class (in addition to the
          // WaveDrom_Display_ id prefix, which non-edit pages rely on and
          // never rename), so a diagram stays clickable and shows its click cursor
          // for its whole lifetime, independent of id reclaiming.
          var displayDiv = wavePending[j].previousElementSibling;
          if (displayDiv) {
            displayDiv.classList.add('wavedrom-diagram');
          }
          wavePending[j].setAttribute('type', 'WaveDrom-done');
        }
      }
    }
  };
  window.addEventListener('DOMContentLoaded', function () {
    window.__md2docInitDiagrams(document);
  });
</script>`;

  // Edit-mode-only layout: give the block gutter (⠿ / ＋) its own room.
  //
  // The stylesheet above is SHARED by reader HTML, PDF export and edit mode,
  // so a bare `.content { padding-left }` there would shift every rendered
  // document — not wanted. This chunk is emitted ONLY when opts.editMode is
  // set, and it is a ruleset of its OWN (never merged into the existing
  // `.content { min-width: 0; flex: 1 1 auto; }` block, which
  // test/md2doc.test.js matches verbatim).
  //
  // Why it exists: the gutter buttons hang OUTSIDE the content box. 56px of
  // content padding plus moving the gutter buttons out puts the pair at
  // [contentLeft-40, contentLeft-4] (v2.11.1; it was
  // [contentLeft-54, contentLeft-18] until spec §4.2's own numbers were
  // restored), clear of .sidebar-splitter — see the .content rule below.
  //
  // GEOMETRY, AS MEASURED (v2.12.0/S4 T1; the previous version of this
  // comment claimed "an 8px gap" between the gutter and the table row grip, a
  // number left over from the v2.11.0 pair position that v2.11.1
  // invalidated — the real gap was MINUS 6px, i.e. an overlap):
  //   ⠿          [contentLeft-22, contentLeft-4]   (--ed-gutter-btn wide)
  //   row grip   [contentLeft-10,  contentLeft+10]  (--ed-te-grip-row-w wide,
  //              centred on the table's left border)
  // The grip straddling the table's left border overlapped the ⠿'s right 6px
  // and — being position: fixed, z-index 7, on document.body — won the hit
  // test there. v2.12.0/S4 T1's fix moved the grip entirely inside the table
  // instead (its left edge on the border), which fixed the overlap but
  // broke the row/column symmetry the user expected (the column grip still
  // straddles the table's TOP border) — reported as a v3.0.1 regression.
  // v3.0.1 fixes it at the source instead: the ⠿/＋ pair itself moves
  // further LEFT by --ed-gutter-shift below, which removes the overlap
  // without moving the grip at all, so the grip can straddle the border
  // again (see updateTableEdgeGrips() in lib/editor/client.js). The
  // clearance that remains is exactly --ed-gutter-gap, because the ⠿'s right
  // edge and the grip's left edge are both derived from it. The grip's
  // straddling half (10px) sits well inside the first cell's default 14px
  // left padding, so no extra edit-mode padding is needed any more — the
  // v2.10.1-era --ed-te-cell-pad-left token this comment used to describe is
  // gone.
  // (The padding was 48px until §4.2's hit-test conflict 1 was fixed; see the
  // .content rule in editModeLayoutCss below for why it is 56px now.)
  // S1 Task 5: the ordered-list ordinal is drawn by a CSS counter, and the
  // flat DOM took away the one thing a real <ol> gave for free — a counter
  // SCOPE per nesting level. Every li is a sibling of every other li now, so a
  // single shared counter has no way to leave the outer run's value alone
  // while a nested run counts: `1. / (nested) 1. / 2. / 2.` would render its
  // last item as "3.", because the nested run's reset landed in the same
  // scope. One counter PER DEPTH fixes it — the nested run resets ed-ol-1 and
  // never touches ed-ol-0 — and `data-indent` is the right key because it is
  // the attribute client.js keeps in step with the model (setBlockIndent()).
  //
  // Reset happens on `data-run-start`, which the renderer stamps per spec
  // §3.8 and client.js re-derives after a structural key (refreshRunStarts()).
  // `counter-reset: n 0` then `counter-increment: n` on the same element is
  // resolved reset-then-increment, so a run's first item is 1.
  //
  // Depths beyond MAX get no counter of their own and no fallback rule — there
  // is no depth-agnostic ordered rule below this loop — so their ::before
  // computes to `none` and the marker renders BLANK (measured at indent 10 and
  // 11). A missing ordinal beats a wrong one, and real markdown does not nest
  // that far; raise ED_OL_MAX_DEPTH if it ever does.
  const ED_OL_MAX_DEPTH = 9;
  let edOlCounterCss = '';
  for (let d = 0; d <= ED_OL_MAX_DEPTH; d++) {
    const sel = '.ed-block[data-block-type="li"][data-indent="' + d + '"]';
    edOlCounterCss +=
      '\n  ' + sel + ' { counter-increment: ed-ol-' + d + '; }' +
      '\n  ' + sel + '[data-run-start="1"] { counter-reset: ed-ol-' + d + ' 0;' +
      ' counter-increment: ed-ol-' + d + '; }' +
      '\n  .ed-block[data-list-type="ol"][data-indent="' + d + '"] > .ed-li-marker::before' +
      ' { content: counter(ed-ol-' + d + ') "."; }';
  }
  // v3.10.0: bullets change by depth like the reader's disc / circle / square,
  // cycling every three levels. Task items keep their own content:none rule
  // (same specificity, later in the sheet, so it still wins).
  const ED_UL_GLYPHS = ['\\2022', '\\25E6', '\\25AA'];
  // Depth-agnostic fallback first (deeper than ED_OL_MAX_DEPTH keeps a •
  // rather than going blank); the per-depth rules outrank it.
  let edUlMarkerCss = '\n  .ed-block[data-list-type="ul"] > .ed-li-marker::before { content: "' + ED_UL_GLYPHS[0] + '"; }';
  for (let d = 0; d <= ED_OL_MAX_DEPTH; d++) {
    edUlMarkerCss += '\n  .ed-block[data-list-type="ul"][data-indent="' + d + '"] > .ed-li-marker::before' +
      ' { content: "' + ED_UL_GLYPHS[d % 3] + '"; }';
  }

  const editModeLayoutCss = `
  /* v3.36.0: the in-place update's banner states, its closing notice and the
     round's question, here for the same reason (edit page only; the reader
     page never shows the update banner). */
  /* v3.36.0: the in-place update's states (approved preview Q7zivfCKm1TPshW3ZxDbzX):
     a download's bar, the warn / bad / ok tones of the callouts, and the
     page's own notice while md2doc closes for the swap. */
  .ed-update-bar.warn { background: var(--md-callout-warning-bg); border-bottom-color: var(--md-callout-warning); }
  .ed-update-bar.warn > svg { color: var(--md-callout-warning); }
  .ed-update-bar.bad { background: var(--md-callout-caution-bg); border-bottom-color: var(--md-callout-caution); }
  .ed-update-bar.bad > svg { color: var(--md-callout-caution); }
  .ed-update-bar.ok { background: var(--md-callout-tip-bg); border-bottom-color: var(--md-callout-tip); }
  .ed-update-bar.ok > svg { color: var(--md-callout-tip); }
  .ed-update-bar a.ed-update-go, .ed-update-bar button.ed-update-go { background: var(--md-ed-ok); border-color: var(--md-ed-ok); color: var(--md-ed-surface); }
  .ed-update-bar a.ed-update-dl.plain { background: var(--md-ed-surface); border-color: var(--md-border); color: var(--md-strong); }
  .ed-update-prog { flex: 1 1 160px; max-width: 240px; height: 6px; border-radius: 3px; overflow: hidden;
    background: var(--md-ed-surface); border: 1px solid var(--md-callout-note); }
  .ed-update-prog > i { display: block; height: 100%; width: 0; background: var(--md-callout-note); }
  .ed-update-leave { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center;
    padding: 16px; background: var(--md-ed-shadow); }
  .ed-update-leave > div { max-width: 420px; padding: 18px 22px; border-radius: 10px; text-align: center;
    background: var(--md-ed-surface); border: 1px solid var(--md-border); color: var(--md-strong); font-size: 14px; }
  .ed-update-leave b { display: block; font-size: 16px; margin-bottom: 6px; }
  .ed-update-leave p { margin: 0 0 12px; color: var(--md-muted); font-size: 13px; }
  .ed-update-leave .ed-update-prog { display: block; max-width: none; margin: 0 auto; }
  .ed-update-leave .ed-update-prog > i { width: 100%; }
  /* v3.36.0 batch 2: the round's 「有未儲存的變更」 question, in the same box. */
  .ed-update-ask > div { text-align: left; }
  .ed-update-ask-row { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; }
  .ed-update-ask-row button { font: inherit; font-size: 13px; line-height: 20px; padding: 4px 12px; border-radius: 6px; cursor: pointer;
    border: 1px solid var(--md-border); background: var(--md-ed-surface); color: var(--md-strong); }
  .ed-update-ask-row button.ed-update-go { background: var(--md-ed-ok); border-color: var(--md-ed-ok); color: var(--md-ed-surface); }
  .ed-update-ask-row button:focus-visible { outline: 2px solid var(--md-accent); outline-offset: 1px; }
  /* v3.29.0: the in-place formula, footnote and 文件資訊 rules live here, on the
     edit page only: the reader page never uses them, and shipping them there
     cost every reader style recalc (measured: the sidebar toggle's recalc
     15.4ms against 12.6ms without them, Chromium, median of 12 under load). */
  /* v3.29.0 (3b): an inline formula is one chip inside an editable surface;
     a press opens .ed-mathpop under it (LaTeX field, live KaTeX, red error,
     the last good drawing kept). Same surface, ring and shadow roles as the
     URL field above. */
  .ed-wys-armed .ed-math, .ed-wys-cell .ed-math { cursor: pointer; border-radius: 4px; padding: 0 2px; }
  .ed-wys-armed .ed-math:hover, .ed-wys-cell .ed-math:hover { background: var(--md-ed-sel); }
  .ed-math[data-ed-open] { background: var(--md-ed-sel); outline: 2px solid var(--md-accent); outline-offset: 1px; }
  .ed-mathpop {
    position: fixed; z-index: 16; box-sizing: border-box;
    width: 340px; max-width: calc(100vw - 8px); padding: 10px; border-radius: 8px;
    background: var(--md-ed-surface); color: var(--md-strong);
    box-shadow: 0 0 0 1px var(--md-ed-ring), 0 8px 24px var(--md-ed-shadow);
  }
  .ed-mathpop-input {
    display: block; width: 100%; box-sizing: border-box; padding: 6px 10px;
    border: 1px solid var(--md-border); border-radius: 6px;
    background: var(--md-ed-surface); color: var(--md-strong);
    font-family: "Cascadia Mono", Consolas, ui-monospace, monospace; font-size: 13px; line-height: 1.5;
  }
  .ed-mathpop-input:focus { outline: 2px solid var(--md-accent); outline-offset: 0; }
  .ed-math-err { min-height: 18px; margin-top: 6px; font-size: 12.5px; color: var(--md-ed-err); }
  .ed-math-hint { display: block; margin-top: 4px; font-size: 11.5px; color: var(--md-muted); }
  /* v3.29.0 (1): 文件資訊's values, edited in place in the card. */
  .ed-block[data-ed-fm] .doc-meta { align-items: center; }
  .ed-block[data-ed-fm] .doc-meta dt { cursor: text; }
  .ed-block[data-ed-fm] .doc-meta dd { min-height: 24px; margin-left: -6px; padding: 1px 6px; border-radius: 4px; box-sizing: border-box; }
  .ed-block[data-ed-fm] .doc-meta { grid-template-columns: max-content 1fr auto; }
  .ed-fm-row { display: contents; }
  .ed-fm-field, .ed-fm-newval { cursor: text; }
  .ed-fm-field:hover, .ed-fm-newval:hover { background: var(--md-ed-fm-hover); }
  .ed-fm-field:focus, .ed-fm-newval:focus, .ed-fm-name:focus {
    outline: 2px solid var(--md-accent); outline-offset: 2px; background: var(--md-ed-surface); caret-color: var(--md-accent);
  }
  .ed-fm-name { color: var(--md-strong); border-radius: 4px; padding: 1px 4px; margin-left: -4px; min-width: 4em; cursor: text; }
  .ed-fm-name:empty::before { content: attr(data-placeholder); color: var(--md-ed-glyph); }
  /* v3.29.0 (2B / 1A): the row's × (on hover) and the card's ＋ 新增欄位. */
  .ed-fm-del {
    width: 28px; height: 28px; padding: 0; border: 0; border-radius: 6px; background: none;
    color: var(--md-muted); font: inherit; font-size: 16px; line-height: 1; cursor: pointer; opacity: 0;
  }
  .ed-fm-row:hover .ed-fm-del, .ed-fm-del:focus-visible { opacity: 1; }
  .ed-fm-del:hover { background: var(--md-ed-fm-hover); color: var(--md-ed-err); }
  .ed-fm-add {
    grid-column: 1 / -1; justify-self: start; min-height: 32px; padding: 4px 0; border: 0; background: none;
    color: var(--md-muted); font: inherit; font-size: 13px; cursor: pointer;
  }
  .ed-fm-add:hover { color: var(--md-accent); }
  .ed-fm-lock {
    cursor: pointer; white-space: pre-wrap; color: var(--md-muted);
    font-family: "Cascadia Mono", Consolas, ui-monospace, monospace; font-size: 12.5px;
  }
  .ed-fm-lock::after { content: "  原始碼"; font-family: inherit; font-size: 11px; color: var(--md-accent); }
  .ed-fm-lock:hover { background: var(--md-ed-fm-hover); }
  /* v3.29.0 (2A): a footnote's text, edited in place after its number. */
  .fn-def > .fn-def-t.ed-wys-armed { border-radius: 4px; padding: 0 4px; margin-left: -4px; }
  .fn-def > .fn-def-t.ed-wys-armed:hover { background: var(--md-ed-field); }
  /* v3.29.0 (3a): a display formula edited in place, the LaTeX under it. */
  .ed-block[data-block-type="blockKatex"] { border-radius: 6px; cursor: pointer; }
  .ed-block[data-block-type="blockKatex"]:hover { background: var(--md-ed-field); }
  .ed-block[data-ed-math-edit] {
    cursor: default; background: var(--md-ed-field);
    outline: 2px solid var(--md-accent); outline-offset: 2px;
  }
  .ed-mathblock-src {
    display: block; width: 100%; box-sizing: border-box; margin-top: 8px; padding: 8px 10px;
    border: 1px solid var(--md-border); border-radius: 6px; resize: vertical;
    background: var(--md-ed-surface); color: var(--md-strong);
    font-family: "Cascadia Mono", Consolas, ui-monospace, monospace; font-size: 13px; line-height: 1.5;
  }
  .ed-mathblock-src:focus { outline: 2px solid var(--md-accent); outline-offset: 0; }
  .ed-mathblock-legend {
    display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px;
    margin-top: 4px; font-size: 12px; color: var(--md-muted);
  }
  /* 56px, not 48px — spec §4.2's hit-test conflict 1 (gutter vs
     .sidebar-splitter), which was the one of its three that never got a
     guard. .sidebar-splitter's right edge IS .content's border-box left edge
     (they are adjacent flex items), so the gutter pair at
     [contentLeft-54, contentLeft-18] hung 6px back over the splitter's own
     drag zone at 48px of padding. Measured at 1400x900: splitter [324, 356],
     .ed-insert [350, 368], elementFromPoint(354, ＋'s own y) === button
     .ed-insert, and a real pointer drag started at x=352 or x=354 left the
     sidebar at 300px instead of resizing it to 420 — while x=336 and x=348
     both worked. Worse, .ed-insert is only 20px tall and li rows carried none
     at all before S2, so the dead zone was striped both vertically and within
     a row: the same x resized the sidebar or silently opened an insert menu
     depending on which pixel row the user grabbed.

     8 more pixels of padding move the pair to [contentLeft-54,
     contentLeft-18] = [splitterRight+2, splitterRight+20], i.e. entirely
     inside the content column with 2px of clearance. (v2.11.1 pulled the pair
     further in, to spec §4.2's own [contentLeft-40, contentLeft-4] — the
     clearance is 16px at this padding rather than 2px. The padding stays at
     56px: nothing asks for the text column to move, and this measurement is
     the one the §4.2 conflict-1 guard is written against.) v3.0.1 shifts the
     pair a further --ed-gutter-shift (10px) left, to [contentLeft-50,
     contentLeft-14], so the table row grip can straddle the table's own left
     border again instead of sitting inside it — see the --ed-gutter-shift
     comment above .ed-handle below. That still leaves 6px of clearance from
     splitterRight (contentLeft-56), so the conflict-1 guard still holds.
     Guarded by the elementFromPoint(splitter.right - 2, y) assertion §4.2
     asks for, in test/editor-client-runtime.test.js.

     v3.10.0: 62px. The B look makes the buttons 24px; with --ed-gutter-gap
     2px and the 10px shift the pair spans [contentLeft-60, contentLeft-12],
     and at 56px of padding the ＋ hung back over the splitter again (the
     spec's gap 0 already did: measured 1400x900, splitter [324, 356], ＋
     [354, 378], elementFromPoint(355, ＋'s y) === .ed-insert). 62px restores
     2px of clearance: re-measured ＋ [358, 382], ⠿ [382, 406], row grip
     [408, 428], contentLeft 418. */
  .content { padding-left: 62px; }

  /* S1: every block is one full-width row, whatever its type or depth. The
     indent is a property of the item's own MARKER, never of its box, so all
     the hover outlines match and — the load-bearing part — the absolutely
     positioned .ed-handle / .ed-insert keep one origin and therefore one
     vertical axis. Putting the indent on the .ed-block itself (padding or
     margin) drags that origin along with it and breaks exactly the promise
     this layout exists to make.

     flex, not grid: the child count varies (marker, optional .ed-li-check,
     text), and a fixed grid track list would push a plain item's text into
     the column a task item's checkbox occupies. */
  .ed-block[data-block-type="li"] {
    display: flex; align-items: baseline; column-gap: 6px;
  }
  /* width, NOT min-width: the marker box is FIXED, so "10." and up overflow
     into the gutter instead of widening the column and pushing their own row's
     text 2-3px right of items 1-9. That is what a real <ol> does, and it is
     what keeps every item's text on one left edge.

     "display: flex; justify-content: flex-end" is what makes that overflow go
     LEFT, and it is not interchangeable with "text-align: right". Once the
     content is wider than the box, text-align has nothing left to distribute:
     the line box is already full, so the glyphs grow from the box's LEFT edge
     rightward, across the 6px column-gap and onto the item's own text.
     Measured with the old rule at 15px on a 120-item list: the marker box is
     [72, 90] and .ed-li-text starts at 96, while marker.scrollWidth reports 21
     at item 10 and 29 at item 100 — i.e. ink out to x=101, five pixels INTO
     the text, which a screenshot reads back as "100item 100". Font-dependent
     in degree only (under DejaVu Sans it collides at two digits, a 10-item
     list), never in direction.

     A flex container overflows toward its START side when justified to the
     end — the same "overflow goes the other way" property that safe/unsafe
     alignment exists to talk about — so the ink now grows leftward into the
     gutter, which is where the space is. The guard is
     "marker.scrollWidth === marker.clientWidth" (scrollWidth counts END-side
     overflow only, so left overflow is invisible to it by construction) in
     test/editor-client-runtime.test.js; asserting .ed-li-text's left edge does
     NOT catch this, because the box is fixed and that edge never moves. */
  .ed-block[data-block-type="li"] > .ed-li-marker {
    flex: 0 0 auto;
    margin-left: calc(var(--ed-indent, 0) * 1.6em);
    width: 1.2em;
    display: flex; justify-content: flex-end;
    color: var(--md-muted); -webkit-user-select: none; user-select: none;
  }
  /* min-width: 0 so an unbreakable token inside an item cannot widen the row
     past its siblings — that would break the equal-width guarantee above. */
  .ed-block[data-block-type="li"] > .ed-li-text { flex: 1 1 auto; min-width: 0; }
  /* The MD 原始碼 raw editor replaces the item's children with one .ed-editing
     wrap, which is then this flex row's only child. Without a grow it shrank
     to the textarea's intrinsic size and .ed-raw's width: 100% resolved
     against that: 189px at every viewport width (measured), where every other
     block's raw editor spans the column. The marker, and with it the indent,
     is gone while the textarea is open, so it spans the full column at every
     depth; the source line's own leading spaces show the nesting. */
  .ed-block[data-block-type="li"] > .ed-editing { flex: 1 1 auto; min-width: 0; }
  /* column-gap already provides the marker/checkbox separation. */
  /* The row puts the box's bottom edge on the text's baseline; a line's middle
     is 0.36em above that baseline, so the 16px box moves down to it. */
  .ed-block[data-block-type="li"] > .ed-li-check { flex: 0 0 auto; margin-right: 0; position: relative; top: calc(8px - 0.36em); }
  /* v3.18.0: a list item's continuation paragraph (data-list-para, a block of
     its own at the item's depth + 1) starts on its parent item's text column:
     the parent's marker margin, (depth - 1) x 1.6em, plus the marker's 1.2em
     box and the 6px column-gap above. Like the li rows, the indent lives on
     the content, never on the block, so the gutter keeps its one axis. The
     other margins are the top-level paragraph's own. Not matched: a parent
     that is a bulleted TASK item (a 0-width marker, then the 16px checkbox
     and a second gap), whose text sits a few px right of this column. */
  .ed-block[data-list-para="1"] > p, .ed-block[data-held] > :not(.ed-editing) { margin-left: calc((var(--ed-indent, 1) - 1) * 1.6em + 1.2em + 6px); }
${edUlMarkerCss}${edOlCounterCss}
  /* A BULLETED task item's checkbox IS its marker, so the • is suppressed and
     the marker box collapses (the indent lives on its margin and survives).
     An ORDERED task item keeps its number — that is what GFM renders — and
     the counter rules above outrank this one on specificity for ol, so
     scoping this to ul is what keeps the two cases apart. */
  .ed-block[data-list-type="ul"][data-task="1"] > .ed-li-marker { width: 0; }
  .ed-block[data-list-type="ul"][data-task="1"] > .ed-li-marker::before { content: none; }

  /* D6: ＋ immediately left of ⠿, on the same row, no gap — replacing the
     stacked layout the shared stylesheet still declares (see .ed-insert
     there, and why it had to stack before the gutter existed). The 48px of
     content padding above is what buys the room: the pair occupies
     [contentLeft-54, contentLeft-18], which with 56px of padding sits wholly
     inside the content column (2px clear of .sidebar-splitter's right edge —
     see the padding rule's own comment for the measurement), so ＋ never
     reaches a negative viewport x and never covers the splitter. As of
     v3.0.1 the table row grip straddles the table's left border again
     (centred on it, [tableLeft-10, tableLeft+10] — see updateTableEdgeGrips()
     in lib/editor/client.js), and the pair itself has moved left by
     --ed-gutter-shift below so the clearance from the ⠿'s right edge is
     still exactly --ed-gutter-gap and cannot drift: both edges are derived
     from it. */
  /* Stated ONCE, as tokens, because §4.2's three numbers are not independent:
     the gutter is exactly two buttons wide plus the deliberate right-hand
     breathing gap, and the hover zone below is exactly the gutter plus
     whatever --ed-gutter-shift moved the pair by. Writing any of them as a
     second literal is how the corridor comes back. */
  :root {
    --ed-gutter-btn: 24px;
    --ed-gutter-gap: 2px;
    --ed-gutter-w: calc(var(--ed-gutter-btn) * 2 + var(--ed-gutter-gap));
  }
  /* v3.0.1: the pair moves LEFT by --ed-gutter-shift so the table row grip
     can straddle the table's left border again (see updateTableEdgeGrips()
     in lib/editor/client.js) while still keeping --ed-gutter-gap between the
     ⠿'s right edge and the grip's left edge. Written as a token because the
     two rules below and the acceptance test all derive from it. Measured at
     1400x900 (README.md, first table): pre-shift ⠿=[390,408] ＋=[372,390]
     tableLeft=412; a 10px shift lands ⠿=[380,398] ＋=[362,380], grip
     (straddling, 20px wide, centred on tableLeft) = [402,422], leaving
     exactly --ed-gutter-gap (4px) between the ⠿'s right edge (398) and the
     grip's left edge (402), and ＋'s left edge (362) stays well clear of 0.
     v3.10.0 re-measured (same page, 24px buttons, --ed-gutter-gap 2px, 62px
     content padding): ⠿=[382,406] ＋=[358,382] tableLeft=418, grip=[408,428].
     The spec asked for gap 0; that left the ⠿ abutting the grip, and on CI's
     fractional layout the grip took the ⠿'s last half-pixel column (§4.2
     conflict 2, editor-client-runtime: x 73.5 in a [50, 74] box answered
     ROW-GRIP). 2px is the clearance that survives sub-pixel snapping. */
  :root { --ed-gutter-shift: 10px; }
  .ed-handle {
    left: calc(-1 * (var(--ed-gutter-btn) + var(--ed-gutter-gap) + var(--ed-gutter-shift)));
    top: var(--ed-pair-top, 0px);
    width: var(--ed-gutter-btn);
  }
  .ed-insert {
    left: calc(-1 * (var(--ed-gutter-w) + var(--ed-gutter-shift))); top: var(--ed-pair-top, 0px);
    width: var(--ed-gutter-btn);
  }
  /* v2.11.1: the gutter's HOVER ZONE, and it is the reason the pair could move
     back to spec §4.2's own numbers at all.

     Both buttons are revealed by .ed-block:hover, and :hover is true only
     over the block's border box or over one of the buttons themselves. At
     -36/-54 that left the band [blockLeft-18, blockLeft) belonging to neither:
     measured at 1400x900, elementFromPoint() returned main.content for
     x 394..411, and a real pointer walking out of the text at 100 px/s held
     the ⠿ at opacity 0 for 16 consecutive frames (~270 ms) — the cursor is
     between the text and the ⠿ and the ⠿ is not there. Conforming to §4.2
     ([contentLeft-40, contentLeft-4], the ＋ and ⠿ flush, 4px of breathing
     room on the right) narrows that band to the 4px gap but does not close it:
     with the pair moved and this rule taken back out, a 2px-per-frame walk
     across the same row measured 0.06 / 0.49 / 0.53 at three of its 23 stops —
     a flicker instead of a disappearance, but still the ⠿ dimming under the
     cursor that is travelling to it. Geometry alone cannot close it, because §4.2's 4px gap is
     deliberate (5.3 item 3a's elementFromPoint must land ON the ⠿).

     Two more holes have the same shape and the same cure: the buttons are 20px
     tall at top:0 while an li row is 24.75px, so the bottom ~4.75px of EVERY
     row is an empty gutter; and a 61.5px heading's vertical centre is 20px
     below the bottom of its own ⠿, so moving left from the middle of a heading
     never reached anything at all.

     One absolutely-positioned pseudo-element spanning the whole gutter for the
     block's whole height makes :hover continuously true from the text out
     past the ＋, at every Y. Its span is derived from the SAME two tokens the
     pair's own offsets are: --ed-gutter-w (the pair's own width, the gutter
     proper) plus --ed-gutter-shift (how far v3.0.1 moved the pair left to
     clear the straddling table row grip). Both edges therefore track the
     pair automatically — the zone's left edge is exactly the ＋'s left edge
     and its right edge is the block's, with no literal repeated anywhere —
     so the two cannot drift apart. If they ever do, the corridor comes
     straight back: v3.0.1 shifted the pair to [blockLeft-50, blockLeft-14]
     while this rule still read the un-shifted --ed-gutter-w alone, leaving
     it spanning [blockLeft-40, blockLeft] — 10px short on the left of the
     very buttons it exists to keep reachable.
     .ed-block is already position:relative, and position: absolute keeps
     this out of the li row's flex flow. It is deliberately NOT
     pointer-events: none: that would stop it being hit-tested, which is the
     entire mechanism. It therefore also changes what a click in the band
     hits (main.content -> the block), which wireBlockSelection() in
     lib/editor/client.js compensates for explicitly — see the
     clientX-vs-block-rect guard just above its "clicked outside any block"
     branch. (No backticks in this comment: it lives inside a JS template
     literal.) */
  .ed-block::before {
    content: ""; position: absolute;
    left: calc(-1 * (var(--ed-gutter-w) + var(--ed-gutter-shift))); top: 0;
    width: calc(var(--ed-gutter-w) + var(--ed-gutter-shift)); height: 100%;
  }
  /* v3.1.0 §4: room for the fixed toolbar (.ed-toolbar, further up this
     stylesheet). The bar is position:fixed — NOT sticky — because
     lib/editor/client.js mounts it on document.body: rerenderAll() replaces
     .content's innerHTML wholesale, so a toolbar living inside the content
     column would be destroyed by the first commit with nothing to rebuild
     it. Fixed chrome takes no layout space, so the page has to make its
     own: this is the only place that offset is written. The mobile rule at
     max-width:1080px above already reserves 60px for .sidebar-toggle; the
     bar sits above it. That 60px is NOT re-reserved here: T11-2 hides
     .sidebar-toggle in edit mode (the rule further down this stylesheet), so
     in edit mode there is no button under the bar to clear, and adding the
     two offsets left a band of empty page nothing was ever painted into.
     Measured on the build that did add them, at 1080/1000/800 wide:
     .page-layout's computed padding-top was 104px against a 44px toolbar —
     60px of dead space, and a 105px gap between the toolbar's bottom edge
     and the first block against 45px at 1200 wide, where the desktop rule
     applies. The @media block below therefore still has to carry an explicit
     value, identical to the desktop one: the READER stylesheet's own
     'max-width: 1080px' rule sets padding-top: 60px for the drawer toggle it
     still shows, and deleting this override would hand the edit page that
     60px straight back.
     .reader-sidebar is sticky at top: 24px in the base stylesheet — pushed
     down by the same amount here so the outline does not slide under the
     bar, with its height reduced to match so it still ends at the viewport
     bottom. */
  .page-layout { padding-top: var(--ed-toolbar-h); }
  .reader-sidebar {
    top: calc(24px + var(--ed-toolbar-h));
    height: calc(100vh - 48px - var(--ed-toolbar-h));
  }
  /* The padding-top above is the bar alone, 24px less than the sticky top, so
     the sidebar only reached its place by sticking: a document too short to
     scroll left it flush under the bar. The margin puts its own position where
     it sticks (the reader's 24px padding-top does the same there). */
  @media (min-width: 1081px) {
    .reader-sidebar { margin-top: 24px; }
  }
  @media (max-width: 1080px) {
    .page-layout { padding-top: var(--ed-toolbar-h); }
    .reader-sidebar { top: 0; height: 100vh; padding-top: calc(16px + var(--ed-toolbar-h)); }
  }
  /* v3.21.1: screenshot mode on the edit page (the toolbar's camera,
     enterCaptureMode in lib/editor/page/capture-mode.js). The reader's rules hide the
     sidebar and the theme toggle; these hide the editor's own chrome, give the
     toolbar's room back, and take the pointer off the document, so no hover
     lights a block and no press lands in one. */
  /* v3.40.0: the caption placeholder (client.js, drawCaptionSlots()), in the
     caption's own place and look: 「圖 N：請輸入說明」 under a figure, 「表 N：
     請輸入說明」 over a table, muted; prefix and words are CSS, not text. */
  .ed-cap-slot { font-size: 13px; line-height: 1.5; color: var(--md-muted); text-align: center;
    margin-top: 6px; cursor: text; position: relative; }
  .ed-cap-slot:not([data-editing]) { opacity: 0.55; }
  .ed-cap-slot:not([data-editing]):hover { opacity: 0.8; }
  .ed-cap-slot::before { content: attr(data-prefix); }
  /* v3.43.2: no caret was drawn in an empty inline box; an empty inline-block
     has a line for it, and the hint follows the caret. */
  .ed-cap-text { outline: none; white-space: pre-wrap; caret-color: var(--md-accent); }
  .ed-cap-slot[data-editing] .ed-cap-text:empty { display: inline-block; text-align: left; }
  .ed-cap-text:empty::after { content: attr(data-ph); }
  .ed-cap-slot[data-editing] .ed-cap-text:empty::after { opacity: 0.55; }
  .ed-cap-slot[data-editing]::after { content: "Enter 確定　Esc 取消"; position: absolute; left: 50%;
    transform: translateX(-50%); white-space: nowrap; top: 100%; font-size: 11.5px; line-height: 1.5; pointer-events: none; }
  /* A table's placeholder is the block's last child (blockContentEl() reads its
     first), drawn in the room the block keeps above the table. */
  .ed-block[data-cap="tab"] { padding-top: 26px; }
  .ed-block[data-cap="tab"] > .ed-cap-slot { position: absolute; top: 0; left: 0; right: 0; margin: 0; text-align: left; }
  .ed-block[data-cap="tab"] > .ed-cap-slot[data-editing]::after { top: auto; bottom: 100%; left: 0; transform: none; }
  /* v3.43.1: the key hint floats outside the placeholder, so nothing may be
     drawn there while it shows: beside a list, which has no margin of its own,
     the block keeps a paragraph's distance. */
  .ed-block[data-cap="fig"]:has(> .ed-cap-slot[data-editing]) { margin-bottom: 15px; }
  .ed-block[data-cap="tab"]:has(> .ed-cap-slot[data-editing]) { margin-top: 15px; }
  /* v3.43.1: the reader's 30px between a figure's caption and a table's, for
     each of the two as a caption or as a placeholder (where the hint fits). */
  .ed-block:is([data-cap="fig"], [data-figure], :has(> p.md-caption-below)) + .ed-block:is([data-cap="tab"], :has(> p.md-caption-above)) { margin-top: 30px; }
  /* The toolbar's 「N 項圖表未附說明」 and its list. */
  .ed-cap-status { pointer-events: auto; display: inline-flex; align-items: center; gap: 5px; border: 0; background: transparent;
    color: inherit; font: inherit; padding: 2px 4px; border-radius: 6px; cursor: pointer; white-space: nowrap; }
  .ed-cap-status:hover, .ed-cap-status[aria-expanded="true"] { background: var(--md-ed-hover); color: var(--md-strong); }
  .ed-cap-status .ed-ico { width: 14px; height: 14px; flex: 0 0 auto; }
  .ed-cap-status-n { display: none; }
  .ed-cap-status-sep { width: 1px; height: 16px; background: var(--md-border); margin: 0 2px; }
  .ed-cap-list { position: fixed; z-index: 104; width: 330px; max-width: calc(100vw - 8px); box-sizing: border-box;
    max-height: calc(100vh - 60px); overflow-y: auto; padding: 8px; border-radius: 8px;
    background: var(--md-ed-surface); color: var(--md-strong);
    box-shadow: 0 0 0 1px var(--md-ed-ring), 0 8px 24px var(--md-ed-shadow); font-size: 13.5px; line-height: 1.45; }
  .ed-cap-list-title { font-weight: 600; padding: 2px 6px 6px; }
  .ed-cap-row { display: flex; align-items: center; gap: 10px; padding: 6px; border-radius: 6px; }
  .ed-cap-row:hover { background: var(--md-ed-hover); }
  .ed-cap-row-ico { width: 28px; height: 22px; border: 1px solid var(--md-border); border-radius: 4px; display: grid;
    place-items: center; color: var(--md-muted); flex: none; }
  .ed-cap-row-ico .ed-ico { width: 14px; height: 14px; margin: 0; }
  .ed-cap-row-k { flex: 1 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ed-cap-row-k > span { display: block; overflow: hidden; text-overflow: ellipsis; }
  .ed-cap-row-k small { display: block; color: var(--md-muted); font-size: 11.5px; line-height: 1.3; }
  .ed-cap-go { flex: none; border: 0; background: transparent; color: var(--md-accent); font: inherit; font-size: 12.5px;
    cursor: pointer; padding: 2px 4px; border-radius: 4px; }
  .ed-cap-go:hover { background: var(--md-ed-hover); }
  @media (max-width: 600px) {
    .ed-cap-status-text { display: none; }
    .ed-cap-status-n { display: inline; }
  }
  /* v3.42.0: 「N 項圖表未附說明」 with no room for its words beside the
     toolbar's last button (fitFileName(), lib/editor/client.js). */
  .ed-toolbar-status[data-ed-cap-fit="short"] .ed-cap-status-text { display: none; }
  .ed-toolbar-status[data-ed-cap-fit="short"] .ed-cap-status-n { display: inline; }
  /* v3.42.0: the document as Markdown (lib/editor/md-pane.js; approved preview
     J8qhoTT26fwpTaUHhT2Uwg). data-ed-view on <html>: "split" is the source
     beside the page, which is then its live preview; "src" is the source
     alone. The coloured copy and the textarea over it must break their lines
     at the same places: same font, size, padding and wrapping, and nothing in
     the copy but colour. */
  .ed-toolbar-btn[data-ed-tb="view-mode"] { color: var(--md-accent); background: var(--md-ed-hover); }
  .ed-md-pane { position: fixed; z-index: 97; top: var(--ed-toolbar-h); left: 0; right: 0; bottom: 0;
    overflow-x: hidden; overflow-y: scroll; overscroll-behavior: contain; contain: strict; background: var(--md-ed-surface); color: var(--md-strong); }
  .ed-md-inner { position: relative; min-height: 100%; }
  .ed-md-copy, .ed-md-ta { box-sizing: border-box; width: 100%; margin: 0; border: 0; padding: 12px 20px 40vh 64px;
    font-family: "Cascadia Mono", Consolas, ui-monospace, Menlo, "Noto Sans TC", monospace; font-size: 14px; line-height: 22px;
    font-weight: 400; font-style: normal; letter-spacing: 0; tab-size: 4; text-align: left;
    white-space: pre-wrap; word-break: normal; overflow-wrap: anywhere; font-variant-ligatures: none; }
  .ed-md-copy { pointer-events: none; }
  .ed-md-line { position: relative; min-height: 22px; }
  .ed-md-line::before { content: attr(data-n); position: absolute; left: -64px; width: 48px;
    text-align: right; color: var(--md-muted); font-size: 12px; user-select: none; -webkit-user-select: none; }
  .ed-md-ta { position: absolute; inset: 0; height: 100%; resize: none; overflow: hidden; outline: none;
    background: transparent; color: transparent; caret-color: var(--md-strong); }
  .ed-md-ta::selection { background: var(--md-ed-sel); color: transparent; }
  .ed-md-head { color: var(--md-accent); }
  .ed-md-mark { color: var(--md-syn-keyword); }
  .ed-md-strong { color: var(--md-syn-title); }
  .ed-md-code, .ed-md-fenced { color: var(--md-syn-type); }
  .ed-md-link { color: var(--md-syn-string); }
  html[data-ed-view] .reader-sidebar, html[data-ed-view] .sidebar-splitter, html[data-ed-view] .sidebar-scrim,
  html[data-ed-view] .ed-update, html[data-ed-view] .ed-handle-menu { display: none; }
  html[data-ed-view="src"] { overflow: hidden; }
  /* 前往 puts the caret on the page, which is not up. */
  html[data-ed-view] .ed-cap-status, html[data-ed-view] .ed-cap-status-sep { display: none; }
  html[data-ed-view="split"] .ed-md-pane { right: 50%; border-right: 1px solid var(--md-border); }
  html[data-ed-view="split"] .page-layout { margin-left: 50%; }
  @media screen and (max-width: 760px) {
    html[data-ed-view="split"] .ed-md-pane { right: 0; bottom: auto; height: calc((100vh - var(--ed-toolbar-h)) / 2);
      border-right: 0; border-bottom: 1px solid var(--md-border); }
    html[data-ed-view="split"] .page-layout { margin-left: 0; padding-top: calc(var(--ed-toolbar-h) + (100vh - var(--ed-toolbar-h)) / 2 + 8px); }
    .ed-md-copy, .ed-md-ta { padding-left: 48px; padding-right: 12px; }
    .ed-md-line::before { left: -48px; width: 36px; }
  }
  @media print {
    .ed-md-pane { display: none; }
    html[data-ed-view="src"] { overflow: visible; }
    html[data-ed-view="split"] .page-layout { margin-left: 0; }
  }
  body[data-capture-mode] { --ed-toolbar-h: 0px; }
  ${captureHideRule(CAPTURE_HIDE_EDITOR)} {
    display: none !important;
  }
  body[data-capture-mode] .page-layout { pointer-events: none; }
  /* v3.40.0: with its placeholder hidden, a table gives its room back. */
  body[data-capture-mode] .ed-block[data-cap="tab"] { padding-top: 0; }
  /* v3.26.0: Ctrl+P on the edit page prints what screenshot mode shows: the
     same two lists (CAPTURE_HIDE_READER / CAPTURE_HIDE_EDITOR, written once
     at the top of the file), the toolbar's room given back, and the column
     back at the reader's left edge (edit mode pads it for the gutter). */
  @media print {
    body { --ed-toolbar-h: 0px; }
    ${captureHideRule(CAPTURE_HIDE_READER.concat(CAPTURE_HIDE_EDITOR), '')} {
      display: none !important;
    }
    .page-layout { padding-top: 0; }
    .content { padding-left: 0; }
    .ed-block[data-cap="tab"] { padding-top: 0; }
    /* the focused block's edit ring is not part of the document */
    .ed-block, .ed-block * { outline: none !important; }
  }
  /* The 大綱 button's DESKTOP half, on an attribute of its OWN.
     ⚠ It deliberately does NOT reuse body[data-sidebar-open], and the reason
     was measured rather than reasoned: the rule
     'body[data-sidebar-open] .sidebar-scrim { display: block; }' sits at BASE scope in this
     stylesheet, not inside the max-width:1080px drawer block. Giving that
     same attribute a second, desktop meaning therefore also paints
     .sidebar-scrim (position:fixed; inset:0; z-index:98; rgba(0,0,0,.35))
     across the whole viewport — the desktop page went grey and
     click-through-dead, and the scrim's own click handler (which calls
     setSidebarOpen(false)) meant the next click anywhere silently undid it.
     A private attribute, written by toggleOutlineSidebar() in
     lib/editor/client.js, leaves data-sidebar-open to the mobile drawer
     alone and lets #sidebar-toggle's aria-expanded stay truthful.
     The attribute names the non-default state ("hidden") because on desktop
     the outline is a sticky column that is SHOWN by default; the mobile
     drawer keeps its own "open" attribute for the same reason in reverse. */
  body[data-toc-empty] .reader-sidebar,
  body[data-toc-empty] .sidebar-splitter { display: none; }
  @media (min-width: 1081px) {
    body[data-ed-outline-hidden] .reader-sidebar,
    body[data-ed-outline-hidden] .sidebar-splitter { display: none; }
  }
  /* T11-2 step 3: this button sits at z-index 100 (base stylesheet, above)
     directly under .ed-toolbar's z-index 101. Measured at 1080x900 and
     800x900: document.elementFromPoint() at the button's own rect centre
     returns the toolbar, not the button, at both widths — a real pointer
     click never lands on it there, only a synthetic .click() does. The
     toolbar's own left/right are both 0, spanning the full viewport width,
     so nothing about that occlusion is a function of width; the two
     measured points are a sample of a band the toolbar covers edge to
     edge, not two lucky ones. It is safe to remove in edit mode because
     lib/editor/client.js's toolbar carries its own outline button
     (runToolbarAction()'s 'outline' case, which calls toggleOutlineSidebar(),
     the same function this button calls) which opens the identical drawer,
     and Task 8 gave that toolbar a keyboard cursor (Alt+F10) — the outline
     button is not among the ids Task 8 measured as stranding the caret on
     BODY after activation. This rule is edit-mode-only (editModeLayoutCss);
     reader-mode output never includes it, so the mobile drawer toggle there
     is unaffected. */
  .sidebar-toggle { display: none; }
  .mobile-bar { display: none; }
  /* The reader bar is gone in edit mode, so its 52px anchor offset goes too;
     the fixed edit toolbar takes its place. A TOC jump landed the heading
     under the toolbar (scroll-margin-top 0). Screenshot mode sets
     --ed-toolbar-h to 0, so there the heading lands 12px from the top. */
  .content [id] { scroll-margin-top: calc(var(--ed-toolbar-h) + 12px); }

  /* ── v3.4.0 batch3 Task 6: the wavedrom editing surface ───────────────
     Both of these are mounted on document.body by lib/editor/client.js, and
     that is not a styling choice: .content's children are what the client
     reads back as its own render and what the WYSIWYG path serialises into
     the user's markdown, so a panel or a button parked in there ends up in
     their file. Everything below is therefore positioned against the
     viewport rather than against .content.

     z-index 998 sits UNDER .ed-conflict (999) on purpose — a save conflict
     has to stay reachable even while the wave editor is open — and over the
     toolbar's own band, because the editor is modal over the document. */
  .ed-wave-edit-btn {
    position: fixed; z-index: 12; padding: 3px 10px; font-size: 12px;
    border: 1px solid var(--md-border); border-radius: 4px; background: var(--md-ed-surface);
    color: var(--md-strong); cursor: pointer; box-shadow: 0 1px 3px var(--md-ed-shadow);
  }
  .ed-wave-edit-btn:hover { background: var(--md-ed-surface); border-color: var(--md-border); }
  .ed-diagram-edit-btn {
    position: fixed; z-index: 12; padding: 3px 10px; font-size: 12px;
    display: inline-flex; align-items: center; gap: 4px;
    border: 1px solid var(--md-border); border-radius: 4px; background: var(--md-ed-surface);
    color: var(--md-strong); cursor: pointer; box-shadow: 0 1px 3px var(--md-ed-shadow);
  }
  .ed-diagram-edit-btn[hidden] { display: none; }
  .ed-diagram-edit-btn:hover { background: var(--md-ed-surface); border-color: var(--md-border); }
  .ed-diagram-edit-btn svg { flex: 0 0 auto; width: 14px; height: 14px; margin: 0; }
  /* v3.17.0 T5: the diagram panel (openDiagramPanel() in the client runtime).
     It replaces the block's content in place, inside the block, like the raw
     box: a 2px accent frame, the header (language, the muted hint, the done
     button), the source (monospace on the field colour, 50vh at most, then it
     scrolls), the preview (60vh at most, scrolls both ways) and one message
     line. A preview kept after an error, or after an answer with nothing to
     draw, is dimmed (.is-stale). No backticks in this comment: it lives
     inside a JS template literal. */
  .ed-diagram-panel {
    border: 2px solid var(--md-accent); border-radius: 6px; padding: 8px;
    background: var(--md-ed-surface); color: var(--md-strong);
  }
  .ed-diagram-head { display: flex; align-items: center; gap: 8px; margin: 0 0 6px; font-size: 13px; }
  .ed-diagram-lang { font-weight: 600; }
  .ed-diagram-hint { flex: 1 1 auto; min-width: 0; color: var(--md-muted); font-size: 12px; }
  .ed-diagram-done {
    flex: 0 0 auto; font: inherit; font-size: 13px; padding: 2px 12px; cursor: pointer;
    border: 1px solid var(--md-border); border-radius: 6px;
    background: var(--md-ed-surface); color: var(--md-strong);
  }
  .ed-diagram-done:hover { background: var(--md-ed-hover); }
  .ed-diagram-src {
    display: block; width: 100%; box-sizing: border-box; min-height: 3em; max-height: 50vh; overflow-y: auto;
    padding: 6px; resize: vertical; tab-size: 2;
    font-family: "Cascadia Mono", Consolas, ui-monospace, monospace; font-size: 13px;
    border: 1px solid var(--md-border); border-radius: 6px;
    background: var(--md-ed-field); color: var(--md-strong);
  }
  .ed-diagram-preview { margin-top: 8px; max-height: 60vh; overflow: auto; outline: none; }
  .ed-diagram-preview svg { display: block; max-width: none; }
  .ed-diagram-preview.is-stale { opacity: 0.35; }
  .ed-diagram-error { margin-top: 6px; font-size: 12px; color: var(--md-ed-err); }
  .ed-diagram-error[data-kind="empty"] { color: var(--md-muted); }
  .ed-wave-overlay {
    position: fixed; inset: 0; z-index: 998; background: rgba(0,0,0,.45);
    display: flex; align-items: center; justify-content: center;
  }
  /* Wave redesign Task 6b (spec section 4.1): one column, top to bottom:
     title bar, toolbar, the notice card, the stage, the hint bar. The side
     rail is gone and the stage takes the whole width. The width cap of
     1920px is v3.6.0 Task 13's: below it, 94vw governs at every measured
     screen size. position: relative because the toolbar's popovers are
     placed against the panel. */
  .ed-wave-panel {
    position: relative; background: #fff; border-radius: 6px; width: min(1920px, 94vw);
    height: min(760px, 90vh); display: flex; flex-direction: column;
    box-shadow: 0 6px 28px rgba(0,0,0,.35); overflow: hidden;
  }
  .ed-wave-head {
    display: flex; align-items: center; gap: 12px;
    padding: 8px 12px; border-bottom: 1px solid #e2e2e2;
  }
  .ed-wave-title { font-weight: bold; }
  /* The FILE's save state (spec section 4.8), the same two states and
     colours as the edit toolbar's own status slot. */
  .ed-wave-save { margin-left: auto; font-size: 12px; color: var(--md-ed-ok); }
  .ed-wave-save[data-dirty="1"] { color: var(--md-ed-dirty); }
  .ed-wave-close {
    border: 0; border-radius: 4px; background: transparent; color: #555;
    width: 28px; height: 28px; font-size: 15px; line-height: 1; cursor: pointer;
  }
  .ed-wave-close:hover { background: var(--md-ed-hover); }
  /* Spec section 4.2: one row; groups are divided by a thin rule and 完成
     sits on the right. Buttons are quiet until hovered or switched on. */
  .ed-wave-toolbar {
    display: flex; flex-wrap: wrap; gap: 4px; align-items: center;
    padding: 6px 12px; border-bottom: 1px solid #e2e2e2; background: #fafafa;
  }
  .ed-wave-toolbar button {
    border: 1px solid transparent; border-radius: 4px; background: transparent;
    color: #333; padding: 4px 8px; font-size: 13px; min-height: 32px; cursor: pointer;
  }
  .ed-wave-toolbar button:hover { background: var(--md-ed-hover); }
  .ed-wave-toolbar button:disabled { opacity: .45; cursor: default; background: transparent; }
  .ed-wave-sep { width: 1px; align-self: stretch; margin: 4px 4px; background: #e2e2e2; }
  .ed-wave-toolbar .ed-wave-done {
    margin-left: auto; background: #1a73e8; color: #fff; border-color: #1a73e8; padding: 4px 14px;
  }
  .ed-wave-toolbar .ed-wave-done:hover { background: #1a73e8; }
  /* A brush: the level's glyph with its keyboard character in the lower
     right corner (spec section 4.2). The glyph is wave-draw.js levelIcon,
     built from the same brick helpers that model the engine's bricks. The
     selector names the button type so it outranks the generic toolbar
     button rule above. */
  button.ed-wave-brush {
    position: relative; width: 38px; height: 34px; padding: 2px; box-sizing: border-box;
    border: 1px solid #c4c4c4; border-radius: 4px; background: #fff; font-family: monospace;
    display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
  }
  .ed-wave-brush-char {
    position: absolute; right: 2px; bottom: 1px; font-size: 9px; line-height: 1; color: #555;
  }
  .ed-wave-toolbar button.ed-wave-brush.is-on, .ed-wave-pop button.ed-wave-brush.is-on,
  .ed-wave-toolbar .ed-wave-brush-more.is-on, .ed-wave-toolbar .ed-wave-edge-arm.is-on {
    background: #1a73e8; color: #fff; border-color: #1a73e8;
  }
  .ed-wave-brush.is-on .ed-wave-brush-char { color: #fff; }
  .ed-wave-level-icon { display: block; overflow: visible; }
  /* The glyph's shapes: the plain-level backbone follows the button's text
     colour (so a picked brush turns white with its caption); bus, x, clock
     and gap glyphs carry their own canvas colours. */
  .ed-wave-line { stroke: #111; stroke-width: 2; fill: none; }
  .ed-wave-level-icon-path { stroke: currentColor; }
  .ed-wave-weak { stroke-dasharray: 4 3; }
  .ed-wave-clock-arrow { fill: #111; stroke: none; }
  .ed-wave-x { fill: #d9d9d9; stroke: #111; stroke-width: 2; }
  .ed-wave-bus { fill: #f5e9c8; stroke: #111; stroke-width: 2; }
  .ed-wave-bus-3 { fill: #d8ead3; }
  .ed-wave-bus-4 { fill: #d6e4f7; }
  .ed-wave-bus-5 { fill: #f7d6e4; }
  .ed-wave-gap { stroke: #111; stroke-width: 2; fill: none; }
  /* The one popover the toolbar has open at a time (wave-ui.js places it
     under its button): 更多's grouped brush grid, the 訊號 and 匯出 menus. */
  .ed-wave-pop {
    position: absolute; z-index: 4; background: #fff; border: 1px solid #e2e2e2;
    border-radius: 6px; box-shadow: 0 4px 16px var(--md-ed-shadow); padding: 6px;
  }
  .ed-wave-menu { display: flex; flex-direction: column; min-width: 140px; }
  .ed-wave-menu-item {
    border: 0; background: transparent; color: #333; text-align: left;
    padding: 6px 10px; font-size: 13px; border-radius: 4px; cursor: pointer;
  }
  .ed-wave-menu-item:hover, .ed-wave-menu-item:focus { background: var(--md-ed-hover); }
  /* Task 8: a menu item says the key its action also has (the grip menu's
     F2, Ctrl+D, Alt+arrows, Del) on its right; 刪除 is red. */
  .ed-wave-menu-item { display: flex; align-items: center; gap: 16px; }
  .ed-wave-menu-label { flex: 1 1 auto; }
  .ed-wave-menu-key { flex: 0 0 auto; font-size: 11px; color: #8a8a8a; }
  .ed-wave-menu-item.is-danger { color: var(--md-ed-err); }
  /* Task 8: the grip menu's 週期與相位 panel, period and phase of one lane. */
  .ed-wave-period-pop { display: flex; flex-direction: column; gap: 6px; }
  .ed-wave-period-row { display: flex; align-items: center; gap: 8px; font-size: 12px; color: #333; }
  .ed-wave-period-cap { flex: 0 0 84px; }
  .ed-wave-period-input {
    width: 72px; box-sizing: border-box; padding: 3px 6px; font-size: 12px;
    border: 1px solid #e2e2e2; border-radius: 4px; background: #fff; color: #222;
  }
  /* Task 10 (spec section 4.6): the settings popover, the whole diagram.
     Title and cycle width on top, the overflow card under them, the rulers
     and the foot title folded under the advanced toggle. */
  .ed-wave-settings-pop { display: flex; flex-direction: column; gap: 6px; width: 260px; }
  .ed-wave-set-cap { font-size: 11px; color: #8a8a8a; margin-top: 2px; }
  .ed-wave-set-row { display: flex; align-items: center; gap: 8px; font-size: 12px; color: #333; }
  .ed-wave-set-label { flex: 0 0 44px; }
  .ed-wave-set-input {
    flex: 1 1 auto; min-width: 0; box-sizing: border-box; padding: 3px 6px; font-size: 12px;
    font-family: inherit; border: 1px solid #e2e2e2; border-radius: 4px; background: #fff; color: #222;
  }
  textarea.ed-wave-set-input { resize: vertical; }
  .ed-wave-set-scales { display: flex; gap: 4px; }
  .ed-wave-set-scales button, .ed-wave-set-advanced, .ed-wave-set-fix {
    border: 1px solid #e2e2e2; border-radius: 4px; background: #fff; color: #333;
    padding: 3px 10px; font-size: 12px; cursor: pointer;
  }
  .ed-wave-set-scales button:hover, .ed-wave-set-advanced:hover, .ed-wave-set-fix:hover { background: var(--md-ed-hover); }
  .ed-wave-set-scales button[aria-pressed="true"] { background: #1a73e8; color: #fff; border-color: #1a73e8; }
  .ed-wave-set-advanced { align-self: flex-start; }
  .ed-wave-set-advanced::after { content: " ⌄"; }
  .ed-wave-set-advanced[aria-expanded="true"]::after { content: " ⌃"; }
  .ed-wave-set-adv { display: flex; flex-direction: column; gap: 6px; }
  .ed-wave-set-adv[hidden] { display: none; }
  .ed-wave-set-overflow {
    display: flex; flex-direction: column; align-items: flex-start; gap: 6px; padding: 6px 8px;
    border: 1px dashed var(--md-ed-dirty); border-radius: 4px; font-size: 12px; color: #333;
  }
  .ed-wave-set-overflow[hidden] { display: none; }
  .ed-wave-set-fix { color: var(--md-ed-dirty); border-color: var(--md-ed-dirty); }
  /* The export menu's last line: what every export looks like. */
  .ed-wave-export-note {
    border-top: 1px solid #e2e2e2; margin-top: 4px; padding: 6px 10px 2px; font-size: 11px; color: #8a8a8a;
  }
  /* The chip beside a label wider than its segment; one press widens the
     cycles. Above the layer, so a press on it never paints. */
  .ed-wave-overflow-chip {
    position: absolute; z-index: 2; white-space: nowrap; padding: 1px 6px; font-size: 11px;
    line-height: 14px; border: 1px solid var(--md-ed-dirty); border-radius: 8px;
    background: var(--md-ed-surface); color: var(--md-ed-dirty); cursor: pointer;
  }
  .ed-wave-overflow-chip[hidden] { display: none; }
  .ed-wave-brush-grid { display: flex; flex-direction: column; gap: 6px; }
  .ed-wave-brush-group { display: flex; align-items: center; gap: 8px; }
  .ed-wave-brush-group-title { flex: 0 0 32px; font-size: 11px; color: #8a8a8a; }
  .ed-wave-brushes { display: flex; flex-wrap: wrap; gap: 4px; }
  /* Spec section 4.9: what the editor cannot place, right under the
     toolbar, in neutral colours, and it can be folded away. */
  .ed-wave-notice {
    display: flex; align-items: flex-start; gap: 8px; padding: 6px 12px;
    border-bottom: 1px solid #e2e2e2; background: #fafafa; color: #555; font-size: 12px;
  }
  .ed-wave-notice[hidden] { display: none; }
  .ed-wave-notice-text { flex: 1 1 auto; }
  .ed-wave-notice[data-folded] .ed-wave-notice-text {
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .ed-wave-notice-fold {
    flex: 0 0 auto; border: 0; background: transparent; color: #1a73e8;
    font-size: 12px; cursor: pointer; padding: 0 4px;
  }
  /* The stage: the canvas's scroll container, the dialog's whole width.
     position: relative so the data-label field (wave-ui.js openDataEdit)
     is placed in its scrolled content box. */
  .ed-wave-stage {
    flex: 1 1 auto; min-height: 0; overflow: auto; padding: 8px; position: relative;
  }
  /* The engine's svg and the interaction layer share this box. The top
     padding is the room for the layer's cycle ruler, which sits above the
     engine's drawing (wave-ui.js RULER_GAP is the baseline's distance). */
  .ed-wave-canvas-host { position: relative; display: inline-block; padding-top: 20px; }
  .ed-wave-canvas-error { color: #b00020; padding: 8px; }
  .ed-wave-canvas { display: block; }
  /* The drawing is in the Tab cycle, so it has to say when it holds the
     keyboard. */
  .ed-wave-canvas:focus { outline: 2px solid #1a73e8; outline-offset: 2px; }
  /* The interaction layer's marks (wave-draw.js createLayer). None of them
     takes a press: the layer svg itself does, and the pointer is resolved
     to a cell by geometry. The exceptions are a transition dot, which takes
     it through its wider transparent ring, and the edges' hit twins below. */
  .ed-wave-ruler-num, .ed-wave-ruler-plus, .ed-wave-row-hover, .ed-wave-hover-col,
  .ed-wave-selection, .ed-wave-cursor, .ed-wave-dot-mark, .ed-wave-pending,
  .ed-wave-edge-sel, .ed-wave-edge-end, .ed-wave-overflow, .ed-wave-drop-line { pointer-events: none; }
  /* Task 8: where a lane dragged by its grip will land. */
  .ed-wave-drop-line { stroke: #1a73e8; stroke-width: 2; }
  .ed-wave-ruler-num { font-size: 11px; fill: #aaa; }
  .ed-wave-ruler-num.is-on { fill: #1a73e8; font-weight: bold; }
  .ed-wave-ruler-plus-glyph { font-size: 14px; font-weight: bold; fill: #1a73e8; }
  /* Task 7: the ruler's plus inserts a cycle where it stands, so its ring
     (wave-draw.js createLayer) is the one ruler mark that takes a press. */
  .ed-wave-ruler-plus-hit { pointer-events: all; cursor: pointer; }
  .ed-wave-row-hover, .ed-wave-hover-col { fill: var(--md-ed-sel); }
  .ed-wave-selection { fill: rgba(26,115,232,.18); stroke: #1a73e8; stroke-width: 1; }
  /* The keyboard's own cell, deliberately not the selection's mark: the
     selection is the range an operation acts on, the cursor the one cell
     the next keystroke paints, and both can be on screen at once. */
  .ed-wave-cursor { fill: none; stroke: #d93025; stroke-width: 2; }
  .ed-wave-dot { cursor: crosshair; }
  .ed-wave-dot-hit { pointer-events: all; }
  .ed-wave-dot-mark { fill: #fff; stroke: #1a73e8; stroke-width: 1.5; }
  .ed-wave-dot.is-hot .ed-wave-dot-mark { fill: #1a73e8; stroke: #0041c4; }
  .ed-wave-pending { stroke: #1a73e8; stroke-width: 2; stroke-dasharray: 5 4; fill: none; }
  .ed-wave-edge-sel { stroke: #1a73e8; stroke-width: 2; fill: none; }
  .ed-wave-edge-end { fill: #1a73e8; stroke: #fff; stroke-width: 1.5; }
  .ed-wave-overflow { fill: none; stroke: var(--md-ed-dirty); stroke-width: 1.5; stroke-dasharray: 3 2; }
  /* The bus data-label field, placed over its cell by openDataEdit; only
     the skin lives here. */
  .ed-wave-data-input {
    position: absolute; z-index: 1; box-sizing: border-box; text-align: center;
    font-size: 11px; padding: 0 2px; border: 1px solid #1a73e8; border-radius: 2px;
    background: #fff; color: #222;
  }
  /* Task 8 (spec section 4.4): the name column. Each row and each group
     title has a grip, laid over the column by wave-ui.js (the box sits on
     the canvas host padding box, above the layer). A grip shows for the row
     the pointer is over, while it has the keyboard and while its menu is
     open; otherwise it is invisible and takes no press, so the column under
     it stays the name the pointer means. */
  .ed-wave-grips { position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: 2; }
  .ed-wave-grip {
    position: absolute; width: 16px; height: 22px; padding: 0; margin: 0;
    display: flex; align-items: center; justify-content: center;
    border: 0; border-radius: 4px; background: var(--md-ed-surface); color: var(--md-ed-glyph);
    font-size: 13px; line-height: 1; cursor: pointer; opacity: 0; pointer-events: none;
  }
  .ed-wave-grip.is-on, .ed-wave-grip:focus, .ed-wave-grip[aria-expanded="true"] {
    opacity: 1; pointer-events: auto;
  }
  .ed-wave-grip:hover, .ed-wave-grip[aria-expanded="true"] { background: var(--md-ed-hover); color: #333; }
  .ed-wave-grip:focus { outline: 2px solid #1a73e8; outline-offset: 0; }
  /* The in-place name field over a signal name (right-aligned, like the
     name the engine draws) or a group title. */
  .ed-wave-rename {
    position: absolute; z-index: 3; box-sizing: border-box; text-align: right;
    font-size: 14px; padding: 0 6px; border: 1px solid #1a73e8; border-radius: 3px;
    background: #fff; color: #222;
  }
  .ed-wave-rename.is-group { text-align: left; }
  /* The add-a-signal row under the last lane. */
  .ed-wave-add-lane {
    display: block; margin: 4px 0 0; border: 0; border-radius: 4px; background: transparent;
    color: #1a73e8; font-size: 12px; padding: 4px 8px; cursor: pointer;
  }
  .ed-wave-add-lane:hover, .ed-wave-add-lane:focus { background: var(--md-ed-hover); }
  /* Spec section 4.3: the floating toolbar over a selected run of cycles,
     placed against the panel by wave-ui.js (above the run, or below it when
     there is no room). Under the popovers (z-index 4), so 電位's grid opens
     over it. */
  .ed-wave-range {
    position: absolute; z-index: 3; display: flex; align-items: center; gap: 2px;
    padding: 3px; background: #fff; border: 1px solid #e2e2e2; border-radius: 6px;
    box-shadow: 0 4px 16px var(--md-ed-shadow); white-space: nowrap;
  }
  .ed-wave-range button {
    border: 0; border-radius: 4px; background: transparent; color: #333;
    padding: 4px 8px; font-size: 12px; cursor: pointer;
  }
  .ed-wave-range button:hover, .ed-wave-range button:focus { background: var(--md-ed-hover); }
  /* Task 9 (spec section 4.5): the edges. The engine draws them under the
     layer, so the layer carries a transparent twin of each for a press to
     land on: the line (hit on its wide stroke only), the label box and an
     unlabelled self-loop ring (hit on their area). A selected edge has a
     ring at each end that takes a press, under its visible mark. The
     selection is drawn with the engine path and its matrix, so its width
     must not scale with it. */
  .ed-wave-edge-hit { pointer-events: stroke; cursor: pointer; }
  .ed-wave-edge-label-hit, .ed-wave-edge-loop-hit { pointer-events: all; }
  .ed-wave-edge-end-hit { pointer-events: all; cursor: move; }
  .ed-wave-edge-sel { vector-effect: non-scaling-stroke; }
  .ed-wave-note-sel { fill: none; stroke: #1a73e8; stroke-width: 1.5; pointer-events: none; }
  /* The toolbar beside a selected edge or note (right of its label),
     placed against the panel like the range toolbar; 更多 lists its shapes
     on a second row. */
  .ed-wave-edge-bar {
    position: absolute; z-index: 3; display: flex; flex-wrap: wrap; align-items: center; gap: 2px;
    max-width: 360px; padding: 3px; background: #fff; border: 1px solid #e2e2e2; border-radius: 6px;
    box-shadow: 0 4px 16px var(--md-ed-shadow); white-space: nowrap;
  }
  .ed-wave-edge-group { display: flex; gap: 1px; padding-right: 3px; margin-right: 1px; border-right: 1px solid #e2e2e2; }
  .ed-wave-edge-bar button {
    border: 0; border-radius: 4px; background: transparent; color: #333;
    padding: 4px 8px; font-size: 12px; cursor: pointer;
  }
  .ed-wave-edge-bar button:hover, .ed-wave-edge-bar button:focus { background: var(--md-ed-hover); }
  .ed-wave-edge-bar button[aria-pressed="true"] { background: #1a73e8; color: #fff; }
  .ed-wave-edge-bar button.is-danger { color: var(--md-ed-err); }
  .ed-wave-edge-more-list { display: flex; flex-wrap: wrap; gap: 1px; flex-basis: 100%; }
  .ed-wave-edge-more-list[hidden] { display: none; }
  .ed-wave-edge-more-list button { font-family: monospace; }
  /* The one-line field over an edge's label or a point note. */
  .ed-wave-edge-input {
    position: absolute; z-index: 3; box-sizing: border-box; text-align: center;
    font-size: 12px; padding: 0 4px; border: 1px solid #1a73e8; border-radius: 3px;
    background: #fff; color: #222;
  }
  /* Spec section 4.8: the bottom line says what can be done next, never
     what just happened (results go to the toast). Task 11: the sentence
     follows the state, and 「? 全部快捷鍵」 sits fixed at its right end. */
  .ed-wave-hint {
    display: flex; align-items: center; gap: 12px;
    border-top: 1px solid #e2e2e2; padding: 3px 8px 3px 12px; font-size: 12px; color: #444; min-height: 24px;
  }
  .ed-wave-hint-text { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ed-wave-hint-help {
    flex: 0 0 auto; border: 0; border-radius: 4px; background: transparent; color: #1a73e8;
    font-size: 12px; padding: 3px 8px; cursor: pointer;
  }
  .ed-wave-hint-help:hover, .ed-wave-hint-help[aria-expanded="true"] { background: var(--md-ed-hover); }
  /* Task 11: the shortcut card, in the middle of the editor (wave-ui.js
     centres it), above every other popover and floating toolbar. */
  .ed-wave-shortcuts {
    z-index: 5; box-sizing: border-box; width: min(600px, calc(100% - 16px));
    max-height: calc(100% - 16px); overflow: auto; padding: 10px 14px 14px;
  }
  .ed-wave-shortcuts:focus { outline: none; }
  .ed-wave-shortcuts-head { display: flex; align-items: center; margin-bottom: 4px; }
  .ed-wave-shortcuts-title { flex: 1 1 auto; font-weight: bold; font-size: 14px; color: #222; }
  .ed-wave-shortcuts-close {
    border: 0; border-radius: 4px; background: transparent; color: #555;
    width: 26px; height: 26px; font-size: 13px; cursor: pointer;
  }
  .ed-wave-shortcuts-close:hover { background: var(--md-ed-hover); }
  .ed-wave-shortcuts-body { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 24px; }
  .ed-wave-shortcut-title { font-weight: bold; font-size: 12px; color: #444; margin: 6px 0 4px; }
  .ed-wave-shortcut-row { display: flex; align-items: baseline; gap: 10px; font-size: 12px; color: #333; padding: 2px 0; }
  .ed-wave-shortcut-keys { flex: 0 0 92px; display: flex; flex-wrap: wrap; gap: 3px; }
  .ed-wave-shortcut-keys kbd {
    font-family: inherit; font-size: 11px; line-height: 16px; padding: 0 4px;
    border: 1px solid #e2e2e2; border-radius: 3px; background: #fff; color: #222; white-space: nowrap;
  }
  /* The cursor narration: for a screen reader only, so visually hidden but
     never display: none (a live region that is not rendered is not read). */
  .ed-wave-live {
    position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
    overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
  }
  .ed-wave-parse-error { padding: 16px; }
  .ed-wave-parse-message { color: #b00020; font-weight: bold; }
  .ed-wave-parse-excerpt {
    background: #f6f6f6; border: 1px solid #e2e2e2; padding: 6px;
    overflow-x: auto; font-family: monospace; font-size: 12px;
  }`;

  // The phone bar only exists when there is a TOC for its button to open: a
// document with no headings has no sidebar, and an empty bar would carry a
// button that opens an empty drawer.
const mobileBarHtml = tocHtml && liveToc.html
  ? '<header class="mobile-bar" id="mobile-bar">\n' +
    '<button class="sidebar-toggle" id="sidebar-toggle" type="button" aria-label="開關側欄" aria-expanded="false">☰</button>\n' +
    '<span class="mobile-bar-title" id="mobile-bar-title"></span>\n' +
    '</header>\n'
  : '';
const html = `<!DOCTYPE html>
<html lang="${docLang}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, "PingFang TC", "Microsoft JhengHei", "Noto Sans CJK TC", "Noto Sans TC", sans-serif;
    margin: 0;
    padding: 0;
    line-height: 1.65;
    color: #24292e;
    font-size: 15px;
    background: #ffffff;
  }
  html { scroll-behavior: auto; }
  html, body { overflow-x: clip; }
  .page-layout {
    display: flex;
    align-items: flex-start;
    /* Sidebar/content spacing is carried by .sidebar-splitter (32px), not gap,
       so the drag handle can live inside the visual gutter. */
    gap: 0;
    margin: 0;
    padding: 24px 24px 48px;
    max-width: 100%;
    box-sizing: border-box;
  }
  .reader-sidebar {
    position: sticky;
    top: 24px;
    flex: 0 0 auto;
    width: var(--md2doc-sidebar-w, clamp(220px, 22vw, 300px));
    min-width: 0;
    height: calc(100vh - 48px);
    /* A sticky box never leaves its containing block's content box, and
       .page-layout's is 48px short of the page bottom (its padding-bottom)
       while this box ends 24px above the viewport bottom. Without this the
       last 24px of scroll pushed the sidebar up 24px, flush against the top
       of the window (and a page too short to scroll got 24px of scroll just
       for that). The -24px lets the margin box end where the padding starts,
       so the sidebar stays put all the way down. The phone drawer is fixed
       and resets margin to 0. */
    margin-bottom: -24px;
    overflow: hidden;
    padding: 12px 8px 12px 12px;
    background: #f3f5f7;
    border-radius: 10px;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .sidebar-splitter {
    flex: 0 0 32px;
    align-self: stretch;
    cursor: ew-resize;
    display: flex;
    justify-content: flex-start;
    touch-action: none;
    user-select: none;
  }
  .sidebar-splitter::before {
    content: '';
    width: 3px;
    border-radius: 2px;
    background: transparent;
    transition: background 0.15s ease;
    margin-left: 4px;
  }
  .sidebar-splitter:hover::before,
  .sidebar-splitter.is-dragging::before {
    background: #93c5fd;
  }
  body[data-toc-collapsed] .sidebar-splitter {
    cursor: default;
  }
  body[data-toc-collapsed] .sidebar-splitter::before {
    display: none;
  }
  @media (max-width: 1080px) {
    #toc-collapse-toggle { display: none; }
  }
  .reader-tools { flex: 0 0 auto; }
  .mobile-bar { display: none; }
  .sidebar-toggle {
    display: none;
    position: fixed;
    top: 12px;
    left: 12px;
    z-index: 100;
    background: #ffffff;
    border: 1px solid #d0d7de;
    border-radius: 8px;
    padding: 6px 10px;
    font-size: 1.1em;
    line-height: 1;
    cursor: pointer;
    box-shadow: 0 2px 6px rgba(0,0,0,0.08);
  }
  .sidebar-scrim {
    display: none;
    position: fixed;
    inset: 0;
    background: rgba(0,0,0,0.35);
    z-index: 98;
  }
  body[data-sidebar-open] .sidebar-scrim { display: block; }
  /* The scroll LOCK for this same attribute lives inside the
     '@media (max-width: 1080px)' block below, next to
     'body[data-sidebar-open] .reader-sidebar { transform: translateX(0); }'
     — deliberately NOT here at base scope, unlike the rule immediately
     above. Reason (Ruling I1, review round 2): the mobile-drawer meaning of
     data-sidebar-open, including .sidebar-scrim's own display:block rule
     just above, already leaks past its breakpoint by design (see the
     ⚠ comment above '@media (min-width: 1081px) { body[data-ed-outline-hidden]
     … }' for why the desktop 大綱 toggle needed its OWN attribute instead of
     reusing this one — reusing it once already painted the whole desktop
     viewport grey and click-dead). Nothing here clears data-sidebar-open on
     resize (grep this file's two resize listeners — scroll anchor and
     lightbox fit — neither touches it), so a lock at base scope would ALSO
     survive: open the drawer narrow, widen the window, and the desktop page
     would go unscrollable on top of the pre-existing grey scrim. The grey
     scrim is that already-accepted gap; an unscrollable desktop page is not
     — it is new, and scoping the lock to the same breakpoint the drawer
     itself is scoped to is what keeps it from outliving the drawer. */
  .reader-tools,
  .search-results,
  .toc {
    border: none;
    background: transparent;
    padding: 2px 0;
  }
  .reader-search-label,
  #doc-search-submit {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
  .reader-search-row {
    position: relative;
    display: flex;
    margin-bottom: 4px;
  }
  .reader-search-row input[type="search"] {
    flex: 1 1 auto;
    min-width: 0;
    padding: 7px 30px 7px 10px;
    border: 1px solid #d0d7de;
    border-radius: 6px;
    background: #ffffff;
    font: inherit;
  }
  .reader-search-row input[type="search"]::-webkit-search-cancel-button {
    -webkit-appearance: none;
    appearance: none;
    display: none;
  }
  #doc-search-clear {
    position: absolute;
    right: 4px;
    top: 50%;
    transform: translateY(-50%);
    display: inline-grid;
    place-items: center;
    padding: 4px;
    line-height: 0;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: #59636e;
    cursor: pointer;
  }
  #doc-search-clear:hover {
    background: #e3e8ee;
    color: #1f2328;
  }
  #doc-search-input:placeholder-shown ~ #doc-search-clear {
    display: none;
  }
  .search-results-header,
  .toc-header {
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: 6px;
    margin-bottom: 8px;
  }
  .toc-header {
    justify-content: space-between;
    border-bottom: 1px solid #d8dee4;
    padding-bottom: 6px;
  }
  .toc-header-actions {
    flex: 0 0 auto;
    display: flex;
    gap: 2px;
    justify-content: flex-end;
  }
  /* Breadcrumb: kept in the DOM (the runtime and editor-reader-rebind read it)
     but hidden since v3.8.0 — the TOC highlights the whole active path instead. */
  .toc-breadcrumb {
    flex: 1 1 auto;
    min-width: 0;
    display: none;
    flex-direction: column;
    gap: 1px;
  }
  .toc-breadcrumb a {
    display: block;
    max-width: 100%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    color: #57606a;
    text-decoration: none;
    font-size: 0.82em;
    line-height: 1.55;
    box-sizing: border-box;
  }
  .toc-breadcrumb a:hover {
    color: #0969da;
  }
  .toc-breadcrumb a.breadcrumb-current {
    color: #0b57d0;
    font-weight: 700;
  }
  .search-results-title,
  .toc-title {
    font-size: 0.86rem;
    font-weight: 600;
    color: #1f2328;
    flex: 0 0 auto;
  }
  .reader-status {
    flex: 1 1 auto;
    font-size: 0.82em;
    color: #57606a;
  }
  .search-results-header button,
  .toc-header button {
    display: inline-grid;
    place-items: center;
    padding: 4px;
    font: inherit;
    line-height: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: #59636e;
    cursor: pointer;
  }
  .search-results-header button:hover,
  .toc-header button:hover {
    background: #e3e8ee;
    color: #1f2328;
  }
  .search-results-header button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .toc-header .toc-title,
  .search-results-header .search-results-title {
    margin-right: auto;
  }
  .search-results[hidden] {
    display: none;
  }
  .search-results:not([hidden]) {
    display: flex;
    flex-direction: column;
    flex: 0 0 auto;
    max-height: 50%;
    min-height: 0;
  }
  .search-results-header { flex: 0 0 auto; }
  #search-results-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
  }
  .search-result-item {
    width: 100%;
    text-align: left;
    border: 1px solid transparent;
    border-radius: 8px;
    background: #ffffff;
    padding: 8px 10px;
    cursor: pointer;
    display: flex;
    flex-direction: column;
    gap: 2px;
    font: inherit;
  }
  .search-result-item:hover {
    background: #eef2f6;
  }
  .search-result-item.is-active {
    background: #dbe6f3;
    box-shadow: none;
  }
  .search-result-title {
    font-weight: 600;
    font-size: 0.92em;
    color: #24292e;
  }
  .search-result-snippet {
    font-size: 0.82em;
    color: #57606a;
    line-height: 1.35;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .search-result-snippet mark {
    background: #fde68a;
    color: inherit;
    padding: 0 1px;
    border-radius: 2px;
  }
  .search-empty {
    margin: 0;
    font-size: 0.85em;
    color: #6a737d;
  }
  mark.search-hit.is-selected {
    background: #fde68a;
    color: inherit;
    padding: 0 2px;
    border-radius: 3px;
  }
  mark.search-hit-block { display: block; }
  svg .svg-hit { stroke: var(--md-svg-hit); stroke-width: 6px; stroke-linejoin: round; paint-order: stroke; }
  .toc {
    display: flex;
    flex-direction: column;
    flex: 1 1 0;
    min-height: 0;
    overflow: hidden;
  }
  .toc-header { flex: 0 0 auto; }
  .toc > .toc-list {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    /* Horizontal peek: thin native scrollbar (drag/track-click/touchpad) plus
       the shift+wheel handler; appears only when a title actually overflows. */
    overflow-x: auto;
    scrollbar-width: thin;
    -webkit-mask-image: linear-gradient(90deg, #000 calc(100% - 26px), transparent);
    mask-image: linear-gradient(90deg, #000 calc(100% - 26px), transparent);
  }
  .toc ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .toc li {
    margin: 0;
    padding: 0;
  }
  .toc-list + .toc-list {
    margin-top: 2px;
  }
  .toc-item {
    margin: 0;
  }
  .toc a {
    display: block;
    /* Full natural width (no ellipsis) so shift+wheel can peek clipped tails;
       min-width keeps hover/match backgrounds covering the whole row. */
    width: max-content;
    min-width: 100%;
    color: #57606a;
    text-decoration: none;
    padding: 2px 8px;
    line-height: 1.4;
    white-space: nowrap;
    box-sizing: border-box;
    border-radius: 4px;
  }
  .toc-row > a {
    flex: 1 0 auto;
    min-width: 0;
  }
  .toc-row {
    min-width: 0;
  }
  .toc li {
    min-width: 0;
  }
  .toc a:hover {
    color: #0969da;
    background: #e8edf2;
  }
  .toc a.is-active {
    color: #0550ae;
    font-weight: 600;
    background: #dbe6f3;
  }
  .toc a.is-match {
    color: inherit;
    background: #fff5c2;
    /* v3.39.0: a bar at the row's left edge marks a search hit without the
       yellow (owner-approved preview CZDuUt47oySzCVGMLVrqPo, item 4). */
    box-shadow: inset 3px 0 0 var(--md-callout-warning);
  }
  .toc li:has(a.is-active) > .toc-row > a:not(.is-active) {
    color: #1f2328;
    font-weight: 600;
  }
  /* The first Tab of the page: past the search box and the whole contents list
     to the text. Off the page until it holds the focus. */
  .skip-link {
    position: fixed; left: 12px; top: 12px; z-index: 150; padding: 8px 14px;
    background: #ffffff; color: #0969da; border: 1px solid #d0d7de; border-radius: 6px;
  }
  .skip-link:not(:focus) { transform: translateY(-200px); }
  .skip-link:focus { outline: 2px solid #0969da; outline-offset: 2px; }
  .reader-sidebar :is(a, button, input, summary):focus-visible,
  .mobile-bar button:focus-visible,
  .content a:focus-visible {
    outline: 2px solid #0969da;
    outline-offset: 2px;
    border-radius: 4px;
  }
  .toc :is(a, summary, .toc-twisty):focus-visible {
    outline-offset: -2px;
  }
  /* The list's right-edge fade is a mask, and a mask clips the ring of a
     focused row along with the text. Lift it while a row holds focus. */
  .toc > .toc-list:has(:focus-visible) {
    -webkit-mask-image: none;
    mask-image: none;
  }
  .toc-header button:focus-visible,
  .search-results-header button:focus-visible,
  .reader-sidebar .search-result-item:focus-visible {
    outline-offset: -2px;
  }
  .toc details {
    margin: 0;
  }
  .toc-row {
    display: flex;
    align-items: stretch;
  }
  .toc details > summary {
    display: none;
  }
  /* v3.38.0: every parent row carries its chevron, on the desktop sidebar and
     in the drawer alike (before, the drawer had a small text caret and the
     desktop none). It is a button of its own: it opens and closes the branch
     and never follows the link, which still fills the rest of the row.
     Drawer (here): rows at least 40px tall and a 40px-wide button, so the
     target is 40 x 40 on a phone; it lies over the link's 8px left padding,
     and a leaf's text starts where a parent's does. */
  .toc-twisty {
    -webkit-appearance: none;
    appearance: none;
    position: relative;
    z-index: 1;
    flex: 0 0 auto;
    width: 40px;
    margin: 0 -8px 0 0;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: #57606a;
    font: inherit;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .toc-twisty svg {
    width: 14px;
    height: 14px;
    stroke-width: 2.2;
    transition: transform 0.16s ease;
  }
  .toc-twisty[aria-expanded="true"] svg {
    transform: rotate(90deg);
  }
  .toc-twisty:hover {
    color: #1f2328;
  }
  @media (prefers-reduced-motion: reduce) {
    .toc-twisty svg { transition: none; }
  }
  .toc a {
    padding-top: max(2px, calc(20px - 0.7em));
    padding-bottom: max(2px, calc(20px - 0.7em));
  }
  .toc details > .toc-list {
    margin-left: 19px;
    padding-left: 0;
    border-left: 1px solid #d8dee4;
  }
  .toc-item:not(.toc-parent) > a {
    padding-left: 40px;
  }
  .toc-list-level-1 > .toc-item > a,
  .toc-list-level-1 > .toc-item > .toc-row > a {
    font-size: 0.95em;
  }
  /* v3.13.1 (R3): chapters of a multi-H1 TOC, set apart by a rule and a gap; weight unchanged. */
  .toc[data-toc-chapters] > .toc-list-level-1 > .toc-item + .toc-item {
    margin-top: 10px;
    padding-top: 6px;
    border-top: 1px solid #d8dee4;
  }
  .toc-list-level-2 > .toc-item > a,
  .toc-list-level-2 > .toc-item > .toc-row > a {
    font-size: 0.9em;
  }
  .toc-list-level-3 > .toc-item > a,
  .toc-list-level-3 > .toc-item > .toc-row > a,
  .toc-list-level-4 > .toc-item > a,
  .toc-list-level-4 > .toc-item > .toc-row > a,
  .toc-list-level-5 > .toc-item > a,
  .toc-list-level-5 > .toc-item > .toc-row > a,
  .toc-list-level-6 > .toc-item > a,
  .toc-list-level-6 > .toc-item > .toc-row > a {
    font-size: 0.9em;
  }
  /* Desktop sidebar (v3.19.0, issue 92). Above 1080px only: the drawer below
     that keeps the rules above unchanged, so every rule of this design lives
     in this one block instead of being restated for the drawer.
     Expanded ("D1"): no grey panel, a pill search box, the TOC drawn as a
     left track, and the collapse toggle pinned to the panel's top-right
     corner on the search row. The three TOC tools follow the Contents label
     and show only while the pointer is over the sidebar or focus is in the
     header. Collapsed ("I1"): a transparent 32px rail, the same toggle at
     its top (same y: the toggle is absolutely positioned against the
     sidebar and only its right offset changes), and under it a 4px track
     with a mark per top-level section, a tick per level-2 section and a
     band for the viewport (.toc-rail, built and kept current by the runtime).
     Animation: the runtime marks the sidebar data-toc-anim="closing" or
     "opening" around a click. Only those marks carry an animation, so a
     splitter drag, a resize and a page that loads collapsed never animate.
     The sidebar's layout width goes to its final value the moment a mark
     is set, so the reading column is laid out once per toggle (v3.20.1:
     animating width re-laid out the whole document every frame, 17 frames
     in 600ms on a large spec, one of them 133ms). What slides is painted
     only: the sidebar's clip-path, the toggle's transform, the content's
     opacity, and a transform the runtime puts on the column's blocks that are
     on screen (slideColumn: the column itself would be one layer as tall as
     the document, and Chromium paints an animated layer whole). The width
     moves at the click, and the slide starts one frame later (data-toc-hold),
     so the reflow is felt as the click's latency, never as a skipped frame
     inside the slide. It moves at the start rather than at the end because
     the column then slides
     from where it was to where it lands, so nothing jumps; moving it at the
     end would hold the column still and then throw it the panel's width
     sideways in one frame. --sb-w is the expanded width and every distance
     below is derived from it and the 32px rail.
     flex-basis stays auto in both states and padding is never animated. While
     a mark is set the content keeps the expanded inner width, so nothing in
     the sidebar re-wraps, and no row whose box changes during it has vertical
     padding (the TOC jumped 6px when the animation ended). */
  @media (min-width: 1081px) {
    .reader-sidebar {
      --sb-pad-top: 8px;
      background: transparent;
      padding: var(--sb-pad-top) 8px 12px 10px;
      gap: 10px;
    }
    .page-layout {
      --sb-w: var(--md2doc-sidebar-w, clamp(220px, 22vw, 300px));
    }
    /* Closing: the box is already the 32px rail, so the expanded content
       overflows it and the clip, which starts as wide as the panel was,
       closes onto the rail. Opening: the box is already full width and the
       clip opens from the rail. The negative top, bottom and left insets
       keep focus rings unclipped. */
    .reader-sidebar[data-toc-anim="closing"] {
      overflow: visible;
      animation: md2doc-toc-clip-close 0.24s cubic-bezier(.2, .7, .2, 1) both;
    }
    .reader-sidebar[data-toc-anim="opening"] {
      animation: md2doc-toc-clip-open 0.24s cubic-bezier(.2, .7, .2, 1) both;
    }
    /* data-toc-hold: set with the mark, lifted one frame later. The click's
       frame carries the one column reflow, which on a large document takes
       longer than a frame; held at their first keyframe until it has been
       drawn, the animations start after it and play every frame instead of
       losing a third of their run to it. !important because each animation
       is set by an animation shorthand, which resets the play state, under
       selectors more specific than this one (the toggle's has an id). */
    .reader-sidebar[data-toc-hold],
    .reader-sidebar[data-toc-hold] * {
      animation-play-state: paused !important;
    }
    body[data-toc-collapsed] .reader-sidebar,
    .reader-sidebar[data-toc-anim="closing"] {
      width: 32px;
      min-width: 32px;
    }
    /* At rest the rail lets its hover labels out over the page, above it. */
    body[data-toc-collapsed] .reader-sidebar {
      padding: var(--sb-pad-top) 0 10px;
      overflow: visible;
      z-index: 20;
    }
    body[data-toc-collapsed] .reader-tools,
    body[data-toc-collapsed] .search-results,
    body[data-toc-collapsed] .toc > .toc-list,
    body[data-toc-collapsed] .toc-breadcrumb,
    body[data-toc-collapsed] .toc-title,
    body[data-toc-collapsed] .toc-header-actions > :is(#toc-expand-all, #toc-collapse-all, #capture-mode-toggle) {
      display: none;
    }
    /* Right padding: the toggle (32px) and an 8px gap share the search row. */
    .reader-tools {
      padding: 2px 40px 2px 0;
    }
    .reader-search-row input[type="search"] {
      height: 32px;
      box-sizing: border-box;
      padding: 0 30px 0 14px;
      border-radius: 999px;
      background: #f6f8fa;
      border-color: #e1e4e8;
    }
    #doc-search-clear {
      right: 6px;
      border-radius: 999px;
    }
    /* The pill's top is the sidebar's padding plus the 2px top padding of
       .reader-tools, so the toggle's top is derived from the same two values
       and its centre meets the pill's. */
    #toc-collapse-toggle {
      position: absolute;
      top: calc(var(--sb-pad-top) + 2px);
      right: 8px;
      z-index: 3;
      width: 32px;
      height: 32px;
      padding: 0;
      border-radius: 8px;
    }
    /* The toggle jumps to its final right offset with the box and slides
       there by transform: 8px in from the panel's edge expanded, flush with
       the rail's collapsed, so the distance is the panel width less 40px. */
    .reader-sidebar[data-toc-anim="closing"] #toc-collapse-toggle {
      animation: md2doc-toc-toggle-close 0.24s cubic-bezier(.2, .7, .2, 1) both;
    }
    .reader-sidebar[data-toc-anim="opening"] #toc-collapse-toggle {
      animation: md2doc-toc-toggle-open 0.24s cubic-bezier(.2, .7, .2, 1) both;
    }
    body[data-toc-collapsed] #toc-collapse-toggle,
    .reader-sidebar[data-toc-anim="closing"] #toc-collapse-toggle {
      right: 0;
    }
    body[data-toc-collapsed] #toc-collapse-toggle svg {
      transform: scaleX(-1);
    }
    .toc-header {
      justify-content: flex-start;
      gap: 6px;
      min-height: 32px;
      padding-bottom: 0;
      border-bottom: 0;
    }
    .toc-header .toc-title {
      flex: none;
      margin-right: 0;
    }
    .toc-header-actions {
      flex: none;
      margin-left: 0;
    }
    .toc-header-actions > :is(#toc-expand-all, #toc-collapse-all, #capture-mode-toggle) {
      width: 24px;
      height: 24px;
      padding: 0;
      opacity: 0;
      transition: opacity 0.15s ease;
    }
    /* Keyboard focus keeps the tools shown; a mouse click does not: a
       clicked button keeps focus, and :focus-within held the tools up after
       the pointer had left until the reader clicked elsewhere. */
    .reader-sidebar:hover .toc-header-actions > :is(#toc-expand-all, #toc-collapse-all, #capture-mode-toggle),
    .toc-header-actions:has(:focus-visible) > :is(#toc-expand-all, #toc-collapse-all, #capture-mode-toggle) {
      opacity: 1;
    }
    .toc details > .toc-list {
      margin-left: 0;
      padding-left: 0;
      border-left: 0;
    }
    /* The left track: on a leaf's link, on a parent's row (its chevron
       sits between the track and the text). A level's text starts 14px
       right of the level above, a leaf's where a parent's does. */
    .toc a,
    .toc .toc-row {
      border-left: 2px solid #e1e4e8;
      border-radius: 0;
    }
    .toc a {
      padding-top: 4px;
      padding-bottom: 4px;
    }
    .toc .toc-row > a {
      border-left: 0;
      padding-left: 0;
    }
    .toc-twisty {
      width: 18px;
      margin: 0 2px 0 0;
    }
    .toc-list-level-1 > .toc-item > a { padding-left: 28px; }
    .toc-list-level-1 > .toc-item > .toc-row { padding-left: 8px; }
    .toc-list-level-2 > .toc-item > a { padding-left: 42px; }
    .toc-list-level-2 > .toc-item > .toc-row { padding-left: 22px; }
    .toc-list-level-3 > .toc-item > a { padding-left: 56px; }
    .toc-list-level-3 > .toc-item > .toc-row { padding-left: 36px; }
    .toc-list-level-4 > .toc-item > a { padding-left: 70px; }
    .toc-list-level-4 > .toc-item > .toc-row { padding-left: 50px; }
    .toc-list-level-5 > .toc-item > a,
    .toc-list-level-6 > .toc-item > a { padding-left: 84px; }
    .toc-list-level-5 > .toc-item > .toc-row,
    .toc-list-level-6 > .toc-item > .toc-row { padding-left: 64px; }
    .toc a:hover {
      background: transparent;
      border-left-color: #c9ced4;
      color: #1f2328;
    }
    .toc .toc-row:hover {
      border-left-color: #c9ced4;
    }
    .toc .toc-row:hover > a {
      color: #1f2328;
    }
    .toc a.is-active {
      background: transparent;
      border-left-color: #0969da;
      color: #0969da;
    }
    .toc .toc-row:has(> a.is-active) {
      border-left-color: #0969da;
    }
    /* A search hit keeps the base look, the active one too (blue on the
       hit yellow fails contrast in dark). */
    .toc a.is-match {
      color: inherit;
      background: #fff5c2;
    }
    /* Both animation marks: the content keeps the expanded inner width (the
       sidebar's width minus its 10px + 8px side padding). */
    .reader-sidebar[data-toc-anim="closing"] > :is(.reader-tools, .search-results, .toc),
    .reader-sidebar[data-toc-anim="opening"] > :is(.reader-tools, .search-results, .toc) {
      box-sizing: border-box;
      width: calc(var(--md2doc-sidebar-w, clamp(220px, 22vw, 300px)) - 18px);
      min-width: calc(var(--md2doc-sidebar-w, clamp(220px, 22vw, 300px)) - 18px);
    }
    /* The closing fade runs as long as the slide and fades over its first
       14/24 (0.14s), so it ends in the slide's last frame: an animation that
       ends mid-slide costs the main thread a style and paint pass over the
       whole TOC in that frame, which on a large document was a skipped frame.
       Paused with the rest under data-toc-hold. */
    .reader-sidebar[data-toc-anim="closing"] > :is(.reader-tools, .search-results),
    .reader-sidebar[data-toc-anim="closing"] .toc > .toc-list,
    .reader-sidebar[data-toc-anim="closing"] .toc-title,
    .reader-sidebar[data-toc-anim="closing"] .toc-header-actions > :is(#toc-expand-all, #toc-collapse-all, #capture-mode-toggle) {
      animation: md2doc-toc-fade-out 0.24s ease both;
    }
    .reader-sidebar[data-toc-anim="opening"] > :is(.reader-tools, .search-results),
    .reader-sidebar[data-toc-anim="opening"] .toc > .toc-list,
    .reader-sidebar[data-toc-anim="opening"] .toc-title,
    .reader-sidebar[data-toc-anim="opening"] .toc-header-actions > :is(#toc-expand-all, #toc-collapse-all, #capture-mode-toggle) {
      animation: md2doc-toc-fade 0.2s 0.07s ease both;
    }
    /* The rail: 12px below the toggle down to the bottom padding. */
    body[data-toc-collapsed] .toc-rail {
      display: block;
      position: absolute;
      left: 0;
      width: 32px;
      top: calc(var(--sb-pad-top) + 2px + 32px + 12px);
      bottom: 10px;
    }
    .reader-sidebar[data-toc-anim="railin"] .toc-rail {
      animation: md2doc-toc-fade 0.2s ease both;
    }
    .toc-rail-track {
      position: absolute;
      left: 14px;
      top: 0;
      bottom: 0;
      width: 4px;
      border-radius: 2px;
      background: #e1e4e8;
    }
    .toc-rail-band {
      position: absolute;
      left: -4px;
      right: -4px;
      border-radius: 4px;
      background: color-mix(in srgb, #0969da 14%, transparent);
      box-shadow: inset 0 0 0 1px color-mix(in srgb, #0969da 45%, transparent);
      pointer-events: none;
    }
    .toc-rail-sub {
      position: absolute;
      left: 50%;
      width: 6px;
      height: 1px;
      transform: translateX(-50%);
      background: #c9ced4;
      pointer-events: none;
    }
    .toc-rail-sub.on {
      width: 10px;
      height: 2px;
      background: #0969da;
    }
    .toc-rail-mark {
      position: absolute;
      left: 50%;
      width: 14px;
      height: 2px;
      margin: 0;
      padding: 0;
      border: 0;
      border-radius: 1px;
      transform: translate(-50%, -1px);
      background: #57606a;
      cursor: pointer;
    }
    .toc-rail-mark::before {
      content: '';
      position: absolute;
      inset: -6px -4px;
    }
    .toc-rail-mark.vis {
      background: #1f2328;
    }
    .toc-rail-mark.on {
      width: 18px;
      height: 3px;
      background: #0969da;
    }
    .toc-rail-label {
      position: absolute;
      left: 22px;
      top: 50%;
      transform: translateY(-50%);
      white-space: nowrap;
      font-size: 12px;
      line-height: 1.5;
      padding: 1px 8px;
      border-radius: 6px;
      background: #ffffff;
      border: 1px solid #e1e4e8;
      color: #24292e;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.15s ease;
    }
    .toc-rail:hover .toc-rail-label,
    .toc-rail:has(:focus-visible) .toc-rail-label {
      opacity: 1;
    }
    .toc-rail-mark.on .toc-rail-label {
      border-color: #93c5fd;
      color: #0550ae;
      font-weight: 600;
    }
  }
  /* A touch laptop above 1080px has no hover to reveal the TOC tools. */
  @media (min-width: 1081px) and (hover: none) {
    .toc-header-actions > :is(#toc-expand-all, #toc-collapse-all, #capture-mode-toggle) {
      opacity: 1;
    }
  }
  @media (min-width: 1081px) and (prefers-reduced-motion: reduce) {
    .reader-sidebar[data-toc-anim],
    .reader-sidebar[data-toc-anim] .toc-rail,
    .reader-sidebar[data-toc-anim] * {
      animation: none;
    }
  }
  @keyframes md2doc-toc-fade {
    from { opacity: 0; }
    to { opacity: 1; }
  }
  @keyframes md2doc-toc-fade-out {
    from { opacity: 1; }
    58.3% { opacity: 0; }
    to { opacity: 0; }
  }
  @keyframes md2doc-toc-clip-close {
    from { clip-path: inset(-40px calc(32px - var(--sb-w)) -40px -40px); }
    to { clip-path: inset(-40px 0px -40px -40px); }
  }
  @keyframes md2doc-toc-clip-open {
    from { clip-path: inset(-40px calc(var(--sb-w) - 32px) -40px -40px); }
    to { clip-path: inset(-40px 0px -40px -40px); }
  }
  @keyframes md2doc-toc-toggle-close {
    from { transform: translateX(calc(var(--sb-w) - 40px)); }
    to { transform: translateX(0px); }
  }
  @keyframes md2doc-toc-toggle-open {
    from { transform: translateX(calc(40px - var(--sb-w))); }
    to { transform: translateX(0px); }
  }
  .toc-rail {
    display: none;
  }
  .content {
    min-width: 0;
    flex: 1 1 auto;
  }
  /* Screenshot mode (v3.16.0). A scroll-and-stitch full-page capture
     (FireShot and the like) glues one slice per screen, so whatever stays put
     while the page scrolls lands on every slice: hide all of it, and keep the
     column at the width it was read at (--md2doc-capture-w, measured on
     entry), centred, so its lines break as they did. */
  ${captureHideRule(CAPTURE_HIDE_READER)} {
    display: none;
  }
  body[data-capture-mode] .page-layout {
    display: block;
  }
  body[data-capture-mode] main.content {
    box-sizing: border-box;
    width: var(--md2doc-capture-w, auto);
    max-width: 100%;
    margin: 0 auto;
  }
  /* v3.16.1: a capture tool hides every sticky element after its first slice,
     so a sticky first column came out blank from the second screen down. The
     runtime also widens each box that scrolls sideways (fitWideBoxes); the
     rules below are its last resort, for a box still wider than the screen. */
  body[data-capture-mode] .content table tbody td:first-child,
  body[data-capture-mode] .content table thead th:first-child {
    position: static;
  }
  body[data-capture-mode] .content table.capture-wrap th:not(.cell-narrow),
  body[data-capture-mode] .content table.capture-wrap td:not(.cell-narrow),
  body[data-capture-mode] .content table.capture-wrap td:not(.cell-narrow) code {
    white-space: normal;
    overflow-wrap: break-word;
    min-width: 0;
  }
  body[data-capture-mode] .content table.capture-wrap th,
  body[data-capture-mode] .content table.capture-wrap td {
    padding: 0.4em 0.6em;
  }
  body[data-capture-mode] .content pre.capture-wrap,
  body[data-capture-mode] .content pre.capture-wrap code {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  body[data-capture-mode] .content .diagram-scroll.capture-wrap > svg {
    max-width: 100% !important;
    height: auto;
  }
  .capture-toast {
    position: fixed;
    top: 16px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 300;
    padding: 8px 16px;
    border-radius: 999px;
    background: #24292e;
    color: #ffffff;
    font-size: 14px;
    line-height: 1.4;
    box-shadow: 0 4px 14px rgba(0,0,0,0.18);
    pointer-events: none;
  }
  /* v3.43.0: a blank line the writer kept: as high as an empty paragraph is
     on the edit page (.ed-block[data-ed-blank]). */
  .content .md-blank { min-height: 1lh; margin: 1em 0; }
  .content p,
  .content li,
  .content blockquote,
  .content h1,
  .content h2,
  .content h3,
  .content h4,
  .content h5,
  .content h6,
  .content dt,
  .content dd {
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  /* v3.10.0: task items. The checkbox is the marker, so no bullet; a checked
     item's OWN text is struck — child selectors only, because a descendant
     rule would strike the nested child items too (text-decoration cannot be
     undone further down). */
  .content ul > li.task-item { list-style: none; }
  .content li.task-item > input[type="checkbox"],
  .content li.task-item > p > input[type="checkbox"] {
    appearance: none; -webkit-appearance: none; width: 16px; height: 16px; margin: 0 6px 0 0;
    vertical-align: -3px; border: 1.5px solid var(--md-muted); border-radius: 4px; background: transparent; }
  /* In a bulleted list the checkbox takes the bullet's place; an ORDERED task
     item keeps its number (what GFM renders, and what the editor does). */
  .content ul > li.task-item > input[type="checkbox"],
  .content ul > li.task-item > p > input[type="checkbox"] { margin-left: -22px; }
  .content li.task-item.is-checked > input[type="checkbox"],
  .content li.task-item.is-checked > p > input[type="checkbox"] {
    border-color: var(--md-accent); background: var(--md-accent) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M20 6 9 17l-5-5'/%3E%3C/svg%3E") center / 12px no-repeat; }
  .content li.task-item.is-checked > .task-text,
  .content li.task-item.is-checked > p > .task-text { color: var(--md-muted); text-decoration: line-through; }
  .content > * { max-width: 100%; }
  .content iframe, .content video, .content canvas { max-width: 100%; height: auto; }
  .doc-meta {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 4px 20px;
    background: #f6f8fa;
    border-radius: 6px;
    padding: 12px 16px;
    margin: 16px 0 28px;
    font-size: 0.92em;
    line-height: 1.55;
  }
  .doc-meta dt { color: #57606a; }
  .doc-meta dd { margin: 0; }
  .doc-meta-raw { white-space: pre-wrap; }
  /* v3.28.0 (17A): callouts. Each kind sets its two colours; the GitHub
     palette, as direct roles in lib/theme/tokens.js. */
  .content blockquote.callout {
    border-left: 4px solid var(--c); background: var(--b); border-radius: 0 6px 6px 0;
    padding: 8px 14px; margin: 12px 0; color: #24292e;
  }
  .callout.co-note { --c: var(--md-callout-note); --b: var(--md-callout-note-bg); }
  .callout.co-tip { --c: var(--md-callout-tip); --b: var(--md-callout-tip-bg); }
  .callout.co-important { --c: var(--md-callout-important); --b: var(--md-callout-important-bg); }
  .callout.co-warning { --c: var(--md-callout-warning); --b: var(--md-callout-warning-bg); }
  .callout.co-caution { --c: var(--md-callout-caution); --b: var(--md-callout-caution-bg); }
  .callout .t {
    display: flex; align-items: center; gap: 6px; font-weight: 600; font-size: .95em;
    color: var(--c); margin-bottom: 2px;
  }
  .content .callout .t svg { display: block; flex: none; margin: 0; }
  .content .callout p { margin: 0; }
  /* v3.28.0 (17A): footnotes. */
  sup.fn { font-size: .8em; line-height: 0; }
  .content sup.fn a { color: #0969da; text-decoration: none; }
  .footnotes {
    margin-top: 28px; border-top: 1px solid #e1e4e8; padding-top: 8px;
    font-size: .88em; color: #57606a;
  }
  .footnotes ol { padding-left: 1.4em; margin: 6px 0 0; }
  .content .footnotes a { color: #0969da; }
  .fn-back { text-decoration: none; }
  /* v3.51.0: a link to a place in this document (圖 2, 第 2.1 節); every link since v3.52.0. */
  .content a:where([href]:not([class])) { color: #0969da; text-decoration: none; }
  .content a:where([href]:not([class])):hover { text-decoration: underline; }
  /* Code in a link is told from other code by the link's colour alone. */
  .content a[href]:not([class]) code { color: inherit; }
  .heading-with-anchor {
    position: relative;
  }
  .heading-anchor {
    margin-left: 0.45em;
    color: #57606a;
    text-decoration: none;
    opacity: 0;
    transition: opacity 0.15s ease, color 0.15s ease;
    font-weight: 500;
  }
  .heading-with-anchor:hover .heading-anchor,
  .heading-with-anchor:has(:focus-visible) .heading-anchor {
    opacity: 1;
  }
  .heading-anchor:hover,
  .heading-anchor:focus {
    color: #0969da;
  }
  /* v3.28.0 (18): 複製此節, right after the # and shown with it. */
  .sec-copy {
    width: 26px; height: 26px; border-radius: 6px; border: 0; padding: 0;
    background: #e3e8ee; color: #57606a; margin-left: .3em;
    vertical-align: middle; display: inline-grid; place-items: center; cursor: pointer;
    opacity: 0; transition: opacity 0.15s ease;
  }
  .content .sec-copy svg { display: block; margin: 0; }
  .heading-with-anchor:hover .sec-copy,
  .heading-with-anchor:focus-within .sec-copy,
  .sec-copy:focus-visible { opacity: 1; }
  .sec-copy:hover { color: #1f2328; }
  .sec-copy:focus-visible { outline: 2px solid #0969da; outline-offset: 2px; }
  @media (hover: none) { .sec-copy { opacity: 1; } }
  .md2doc-toast {
    position: fixed; left: 16px; right: 16px; bottom: 28px; margin: 0 auto; width: fit-content;
    max-width: 760px; box-sizing: border-box; z-index: 1000;
    display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: 8px;
    background: #f6f8fa; color: #1f2328; font-size: 14px; line-height: 1.5;
    box-shadow: 0 0 0 1px #d0d7de, 0 8px 24px rgba(0,0,0,.18);
  }
  .md2doc-toast svg { display: block; flex: none; margin: 0; color: var(--md-ok); }
  .md2doc-toast[data-level="error"] svg { color: #b91c1c; }
  h1 { font-size: 2em;   border-bottom: 2px solid #e1e4e8; padding-bottom: 10px; margin-top: 1.5em; }
  h2 { font-size: 1.5em; border-bottom: 1px solid #e1e4e8; padding-bottom: 6px;  margin-top: 2.2em; margin-bottom: 0.7em; }
  h3 { font-size: 1.3em; margin-top: 2em; margin-bottom: 0.5em; }
  h4 { font-size: 1.1em; margin-top: 1.8em; margin-bottom: 0.4em; }
  .sec { margin-right: 0.4em; font-variant-numeric: tabular-nums; }
  code {
    background: #f6f8fa;
    padding: 2px 5px;
    border-radius: 3px;
    font-family: "Cascadia Mono", Consolas, "SFMono-Regular", "Liberation Mono", Menlo, "Microsoft JhengHei", monospace;
    font-size: 0.875em;
  }
  pre {
    background: #f6f8fa;
    padding: 16px;
    border-radius: 6px;
    overflow-x: auto;
    line-height: 1.45;
  }
  pre code { background: none; padding: 0; font-size: 0.875em; }
  /* v3.12.0: the copy button renderer.code puts beside each fenced block.
     The wrapper takes over the margin the pre used to have, so the spacing
     around a block does not move. The button hides at rest and shows on
     hover, on keyboard focus and after a press; a touch screen has no hover,
     so there it always shows. Colours are existing reader literals, so the
     theme post-pass carries them into dark mode. */
  .code-block { position: relative; margin: 1em 0; }
  .code-block > pre { margin: 0; }
  .code-copy {
    position: absolute; top: 8px; right: 8px;
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    height: 30px; min-width: 30px; padding: 0 7px;
    border: 1px solid #d0d7de; border-radius: 6px;
    background: #ffffff; color: #57606a;
    font: inherit; font-size: 12px; line-height: 1; cursor: pointer;
    opacity: 0; transition: opacity 0.12s;
  }
  .code-block:hover .code-copy,
  .code-copy:focus-visible,
  .code-block.is-copied .code-copy,
  .code-block.is-manual .code-copy { opacity: 1; }
  .code-copy:hover { background: #eef2f6; color: #24292e; }
  .code-copy:focus-visible { outline: 2px solid #0969da; outline-offset: 2px; }
  .code-block.is-copied .code-copy { color: #0969da; }
  @media (hover: none) { .code-copy { opacity: 1; } }
  @media (prefers-reduced-motion: reduce) { .code-copy { transition: none; } }
  /* v3.10.0: fenced-code syntax colour, written at render time by
     lib/highlight.js (no script on the page). Colours are the syn-* roles. */
  .hljs-keyword, .hljs-selector-tag, .hljs-literal { color: var(--md-syn-keyword); }
  .hljs-number, .hljs-attr, .hljs-attribute { color: var(--md-syn-number); }
  .hljs-comment, .hljs-quote { color: var(--md-syn-comment); font-style: italic; }
  .hljs-string, .hljs-regexp { color: var(--md-syn-string); }
  .hljs-type, .hljs-built_in, .hljs-meta { color: var(--md-syn-type); }
  .hljs-title, .hljs-variable, .hljs-params, .hljs-section { color: var(--md-syn-title); }
  .hljs-addition { color: var(--md-syn-string); }
  .hljs-deletion { color: var(--md-syn-keyword); }
  .content :not(pre) > code {
    background: none;
    padding: 0;
    border-radius: 0;
    color: #b93a0c;
    font-size: 0.92em;
  }
  table {
    display: block;
    border-collapse: collapse;
    width: 100%;
    max-width: 100%;
    margin: 16px 0;
    font-size: 0.9em;
    overflow-x: auto;
  }
  th, td { border: none; border-bottom: 1px solid #e1e4e8; padding: 7px 14px; text-align: left; vertical-align: top; }
  th { font-weight: 600; border-bottom: 2px solid #c9ced4; }
  .content table th,
  .content table td {
    overflow-wrap: normal;
    word-break: normal;
  }
  .content table th {
    white-space: nowrap;
  }
  .content table td code,
  .content table th code {
    white-space: nowrap;
  }
  .content table { table-layout: auto; font-variant-numeric: tabular-nums; }
  .content table col.col-narrow { width: 1%; }
  .content table col.col-prose { width: auto; }
  .content table th.cell-narrow,
  .content table td.cell-narrow { white-space: nowrap; }
  /* Set by fitForPrint() between beforeprint and afterprint, on a table wider
     than the page: first the long cells wrap, and only if that is not enough
     (print-break) may a word break anywhere. */
  .content table.print-fit col.col-narrow { width: auto; }
  .content table.print-fit th.print-long,
  .content table.print-fit td.print-long,
  .content table.print-fit .print-long code { white-space: normal; overflow-wrap: break-word; min-width: 0; }
  .content table.print-fit.print-break th,
  .content table.print-fit.print-break td,
  .content table.print-fit.print-break :is(th, td) code { white-space: normal; overflow-wrap: anywhere; min-width: 0; }
  .content table tbody td:first-child,
  .content table thead th:first-child {
    position: sticky;
    left: 0;
    z-index: 1;
    background: #ffffff;
  }
  .content table thead th:first-child {
    background: #ffffff;
  }
  blockquote {
    border-left: 4px solid #dfe2e5;
    padding: 0 16px;
    color: #6a737d;
    margin: 0 0 16px 0;
  }
  hr { border: none; border-top: 1px solid #e1e4e8; margin: 24px 0; }
  .mermaid { text-align: center; margin: 20px 0; }
  .graphviz { text-align: center; margin: 20px 0; }
${usesDrawio || opts.editMode ? `  /* v3.4.0 §4: a document with no drawio reference must not pay for this —
     conditional injection, same pattern as usesWaveDrom / usesMath below.
     .drawio needs position: relative because the (conditionally injected,
     see below) sheet bar is its absolute child — same relationship as
     .lightbox-stage / .lightbox-canvas, see CLAUDE.md. */
  .drawio { text-align: center; margin: 20px 0; position: relative; }
  .drawio svg { max-width: 100%; height: auto; }
  /* v3.44.0: its caption, a title or the paragraph below, as close as a picture's. */
  .content > .drawio:has(+ p.md-caption-below) { margin-bottom: 0; }
  .content figure.md-figure > .drawio { margin: 0; }
  .content > .drawio:has(+ p.md-caption-below) svg,
  .content figure.md-figure > .drawio svg,
  .ed-block[data-image]:has(+ .ed-block > p.md-caption-below) .drawio svg { vertical-align: bottom; }
  /* v3.42.0: draw.io writes light-dark() colours, and in dark mode the drawing
     stands on a white plate: its light colours, or its lines are white on white. */
  .drawio svg, .lightbox-canvas svg { color-scheme: light; }
  .drawio-page[hidden] { display: none !important; }
  .drawio-failed { color: #b91c1c; }
` : ''}${usesDrawioMultiPage || opts.editMode ? `  /* Sheet bar: only when a document actually has a multi-page drawio
     diagram — a single-page file must not pay for it either. */
  .drawio-sheetbar {
    position: absolute; left: 50%; transform: translateX(-50%); bottom: 4px;
    display: none; gap: 4px; padding: 4px 6px; border-radius: 6px;
    background: rgba(255,255,255,.92); box-shadow: 0 1px 4px rgba(0,0,0,.18);
  }
  .drawio:hover .drawio-sheetbar { display: flex; }
  .drawio-sheetbar button {
    border: 0; background: transparent; cursor: pointer;
    font: inherit; padding: 2px 8px; border-radius: 4px;
  }
  .drawio-sheetbar button[aria-pressed="true"] { background: #dbeafe; }
` : ''}  .content img {
    max-width: 100%;
    height: auto;
  }
  /* v3.27.0 (10A): a captioned image. The figure is as wide as its image
     (fit-content), and the caption takes no width of its own (width 0,
     min-width 100%), so a long caption wraps inside the image's width instead
     of widening it. v3.43.2: a picture on a line of its own is centred,
     captioned or not, as a diagram is. Edit mode draws the same from the block
     itself (data-image): it keeps the page's width, so its ⠿ and ＋ stay in
     the margin, and its one column is as wide as the picture. */
  .content figure.md-figure { width: fit-content; max-width: 100%; margin: 1em 0; }
  /* Not one inside a quote or a list: it stays with that text, on both pages. */
  .content > figure.md-figure { margin: 1em auto; }
  .content > p.md-image { text-align: center; }
  .ed-block[data-image] { display: grid; grid-template-columns: fit-content(100%); justify-content: center; margin: 1em 0; }
  .ed-block[data-image] > p,
  .ed-block[data-image] > .drawio { margin: 0; }
  /* The image sits on its line box's bottom, so the caption's 6px is the gap. */
  .content figure.md-figure img,
  .ed-block[data-figure] > p img { vertical-align: bottom; }
  .content figure.md-figure > figcaption,
  .ed-block[data-figure] > .md-figcaption {
    width: 0; min-width: 100%; margin-top: 6px;
    font-size: 13px; line-height: 1.5; color: var(--md-muted); text-align: center;
  }
  /* v3.40.0 (owner choice A): a 「表 N：」 paragraph right above a table and a
     「圖 N：」 one right below a figure or diagram (lib/captions.js) take the
     image caption's look: 13px, muted; 6px from what they name. v3.43.1 (owner
     choice A): a figure's is centred under it, a table's starts at the table's
     left edge, and one right after the other keeps 30px between them. */
  .content p.md-caption { font-size: 13px; line-height: 1.5; color: var(--md-muted); text-align: center; }
  .content p.md-caption-below { margin-top: 6px; }
  /* v3.44.0: below a picture, as close as the caption a title draws. */
  .content > p.md-image:has(+ p.md-caption-below),
  .ed-block[data-image]:has(+ .ed-block > p.md-caption-below) { margin-bottom: 0; }
  .content > p.md-image:has(+ p.md-caption-below) img,
  .ed-block[data-image]:has(+ .ed-block > p.md-caption-below) img,
  .ed-block[data-cap="fig"] > p img,
  .ed-block[data-cap="fig"] > .drawio svg { vertical-align: bottom; }
  /* And below a diagram: the caption's own 6px, not the diagram's margin. (A
     baked Mermaid has a template after it.) */
  .content > :is(.mermaid, .graphviz, .wavedrom-diagram):has(+ p.md-caption-below, + template + p.md-caption-below),
  .ed-block:has(+ .ed-block > p.md-caption-below) > :is(.mermaid, .graphviz, .wavedrom-diagram),
  .ed-block[data-cap="fig"] > :is(.mermaid, .graphviz, .wavedrom-diagram) { margin-bottom: 0; }
  .content p.md-caption-above { margin-bottom: 6px; text-align: left; }
  .content figure.md-figure + p.md-caption-above,
  .content p.md-caption-below + p.md-caption-above { margin-top: 30px; }
  .content svg,
  .mermaid svg,
  .graphviz svg {
    display: block;
    max-width: 100%;
    height: auto;
    margin: 0 auto;
  }
  /* A diagram wide enough that fitting it makes its own labels unreadable is
     drawn at natural size in a scroll box instead. The verdict is never "is
     this a waveform" -- it is "how small does fitting make the smallest
     glyph", because the damage is proportional to the aspect ratio. MEASURED,
     918px column: an 8-node flowchart fits at 0.71 and still draws 11.4px
     labels, while a 60-cycle waveform fits at 0.37 and draws 5.4px ones.
     applyDiagramScale() in the reader runtime below measures that and is the
     only thing that adds this class. The margin override is there because the
     ".content svg" rule centres with auto margins, which has nothing to
     centre once the svg is wider than the box.
     Source order is load-bearing: ".diagram-scroll > svg" and the
     ".content svg" rule above are both (0,1,1), so this wins only by coming
     after it. The child combinator matches the JS, which looks for the host's
     own ":scope > svg" -- one rule, stated twice, deliberately identically.
     One thing this rule does that it does not say: setting ONE axis to
     something other than visible promotes the OTHER axis to auto as well, per
     the CSS overflow spec, so every host here is a clipping block formatting
     context in BOTH directions. MEASURED on the three-engine fixture: all
     three scrolling hosts report a computed overflow-y of "auto" although only
     overflow-x is written, and all three have scrollHeight === clientHeight,
     so nothing is being clipped today. Recorded because a diagram that one day
     overflows VERTICALLY inside its host would be silently cut rather than
     overhanging, and neither this rule nor the tests would say why.
     (No backticks in this comment: it lives inside a JS template literal.) */
  .diagram-scroll { overflow-x: auto; }
  .diagram-scroll > svg { max-width: none; margin: 0; }
  /* Anything the reader can pop out. The click handler uses the same
     selectors, so this cursor and that behaviour cannot drift apart. */
  .content img,
  .content .mermaid,
  .content .graphviz,
  .content .drawio,
  .content [id^="WaveDrom_Display_"],
  .content .wavedrom-diagram { cursor: pointer; }
  .content a img { cursor: pointer; }
  /* A diagram that cannot be drawn: what it is, which line, and its source
     (lib/diagram-page.js; owner-approved preview C1, 2026-12-30). */
  .diagram-error {
    text-align: left; cursor: auto; box-sizing: border-box;
    border: 1px solid #d0d7de; border-left: 4px solid #b91c1c; border-radius: 6px;
    padding: 12px 16px; margin: 0;
  }
  .content .diagram-error p { margin: 0; font-size: 14px; line-height: 1.6; }
  .content .diagram-error .diagram-error-title { color: #b91c1c; font-weight: 600; }
  .content .diagram-error .diagram-error-line { color: #57606a; font-size: 13px; }
  .diagram-error-source {
    margin-top: 8px; padding: 10px 12px; border-radius: 4px; background: #f6f8fa; color: #24292e;
    font-family: "SF Mono", Consolas, "Liberation Mono", Menlo, monospace; font-size: 13px; line-height: 1.5;
    white-space: pre; overflow-x: auto; tab-size: 4;
  }

  .lightbox {
    position: fixed;
    inset: 0;
    z-index: 200;
    display: flex;
    flex-direction: column;
    background: rgba(16, 18, 21, 0.92);
  }
  .lightbox[hidden] { display: none; }
  .lightbox-bar {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    padding: 8px 12px;
    background: rgba(0, 0, 0, 0.35);
    color: #e6edf3;
    font-size: 13px;
  }
  .lightbox-bar button {
    min-width: 32px;
    height: 28px;
    padding: 0 10px;
    border: 1px solid rgba(255, 255, 255, 0.25);
    border-radius: 6px;
    background: rgba(255, 255, 255, 0.08);
    color: inherit;
    font: inherit;
    line-height: 1;
    cursor: pointer;
    /* v3.25.0: the zh-TW labels (符合, 清除) are two characters each, and a
       shrinking flex item broke them onto two lines. */
    white-space: nowrap;
    flex: 0 0 auto;
  }
  .lightbox-bar button:hover { background: rgba(255, 255, 255, 0.18); }
  .lightbox-bar button.is-active {
    background: rgba(147, 197, 253, 0.35);
    box-shadow: inset 0 0 0 1px #93c5fd;
  }
  .lightbox-swatch {
    width: 16px;
    height: 16px;
    min-width: 16px;
    padding: 0;
    border-radius: 50%;
    border: 2px solid rgba(255, 255, 255, 0.4);
    cursor: pointer;
    align-self: center;
  }
  .lightbox-swatch.is-active {
    border-color: #ffffff;
    box-shadow: 0 0 0 2px #93c5fd;
  }
  /* Inline annotation overlay left behind after closing the lightbox:
     same-viewBox svg over the source figure, in-memory only. */
  .anno-inline-wrap {
    position: relative;
    display: inline-block;
    max-width: 100%;
  }
  .anno-inline {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }
  .lightbox-sep {
    width: 1px;
    align-self: stretch;
    margin: 4px 2px;
    background: rgba(255, 255, 255, 0.25);
  }
  /* Annotation overlay: absolute twin of the artwork, same viewBox, so shapes
     live in image coordinates and ride every zoom for free. Must undo the
     .lightbox-canvas > * block/white-background defaults. */
  .lightbox-canvas > .lightbox-anno {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    background: transparent;
    pointer-events: none;
  }
  .lightbox-stage[data-anno-cursor="draw"],
  .lightbox-stage[data-anno-cursor="draw"] .lightbox-anno { cursor: crosshair; }
  .lightbox-anno g[data-anno-id] { cursor: move; }
  .lightbox-anno [data-anno-handle] { cursor: nwse-resize; }
  .lightbox-zoom-value {
    min-width: 56px;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .lightbox-hint {
    margin-right: auto;
    opacity: 0.7;
    font-size: 12px;
  }
  /* position: relative makes the stage the canvas's offsetParent, which the
     cursor-anchored zoom maths depends on. */
  .lightbox-stage {
    position: relative;
    flex: 1 1 auto;
    overflow: auto;
    cursor: move;
    overscroll-behavior: contain;
  }
  .lightbox-stage[data-panning] { cursor: move; }
  .lightbox-canvas { margin: 0 auto; position: relative; }
  /* Sized in px by the runtime; the child follows, so the scroll extent grows
     with the zoom. A CSS transform would scale the pixels and leave the scroll
     area at the original size, stranding the edges out of reach. */
  .lightbox-canvas > * {
    display: block;
    width: 100%;
    height: auto;
    max-width: none;
    max-height: none;
    margin: 0;
    background: #ffffff;
  }
  body[data-lightbox-open] { overflow: hidden; }
  /* The 'html, body { overflow-x: clip }' rule above keeps documentElement's
     own overflow-x at clip, not visible, so overflow does not propagate from
     body to the viewport per the CSS spec's root-propagation rule; the
     scrolling element stays documentElement, and its overflow-y sits at the
     visible default. That is the gap the body rule above does not close --
     measured in test/lightbox.test.js and test/editor-journey.test.js: a
     wheel over .lightbox-bar, PageDown and End all reach documentElement
     while it is open. Locking documentElement's own overflow here closes
     it; JS mirrors the data-lightbox-open attribute onto the html element
     in openLightbox/closeLightbox below. */
  html[data-lightbox-open] { overflow: hidden; }
  @media print { .lightbox { display: none !important; } }
  @media (max-width: 1080px) {
    .content table td.cell-prose,
    .content table th.cell-prose { min-width: 15em; }
    .sidebar-toggle { display: inline-flex; align-items: center; }
    .mobile-bar {
      display: flex;
      align-items: center;
      gap: 10px;
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      height: 44px;
      padding: 0 12px;
      box-sizing: border-box;
      background: #ffffff;
      border-bottom: 1px solid #d8dee4;
      z-index: 100;
    }
    .mobile-bar .sidebar-toggle {
      position: static;
      box-shadow: none;
    }
    .mobile-bar-title {
      min-width: 0;
      flex: 1 1 auto;
      font-size: 14px;
      font-weight: 600;
      color: #24292e;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .content [id], #md2doc-content { scroll-margin-top: 52px; }
    /* The 60px clears the fixed bar, so it only applies when the bar exists
       (a document with no headings has none). :where() keeps the selector at
       the specificity of a bare class, so the edit-mode override still wins. */
    .page-layout:where(.mobile-bar ~ *) {
      padding-top: 60px;
    }
    .page-layout {
      display: block;
      max-width: 100%;
    }
    .reader-sidebar {
      position: fixed;
      top: 44px;
      left: 0;
      bottom: 0;
      width: 85%;
      max-width: 360px;
      height: calc(100vh - 44px);
      background: #f3f5f7;
      border-radius: 0;
      z-index: 99;
      transform: translateX(-100%);
      transition: transform 0.2s ease;
      margin: 0;
      padding: 16px;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      gap: 12px;
      flex: initial;
    }
    body[data-sidebar-open] .reader-sidebar { transform: translateX(0); box-shadow: 2px 0 12px rgba(0,0,0,0.15); }
    /* Scroll lock for the drawer, same two-rule shape the lightbox uses a
       few lines above (body[data-lightbox-open] / html[data-lightbox-open])
       and for the identical reason: 'html, body { overflow-x: clip }' keeps
       documentElement's own overflow-y at the visible default, so it stays
       the scrolling element regardless of what 'body' says — a body-only
       rule leaves the page scrollable behind the scrim. Was missing
       entirely before this task (a missing lock, not a defeated one). Scoped
       to THIS breakpoint on purpose — see the comment above
       '.sidebar-scrim { display: none; … }' near the top of this stylesheet
       for why base scope would leak an unscrollable desktop page past a
       resize, since nothing clears data-sidebar-open on one. JS mirrors
       data-sidebar-open onto documentElement in setSidebarOpen(), matching
       openLightbox/closeLightbox. */
    body[data-sidebar-open] { overflow: hidden; }
    html[data-sidebar-open] { overflow: hidden; }
    .sidebar-splitter { display: none; }
  }
  @media print {
    body { font-size: 11pt; }
    /* No scrollbars in a PDF, so an unscaled diagram there is not a
       scrollable one -- it is a clipped one, and half a waveform is worse
       than a small one. Hand it back to shrink-to-fit. Same (0,1,1) tie as
       the base rule, won the same way: source order.
       The !important is not decoration and was MEASURED: mermaid writes its
       own style="max-width: <natural>px" onto the svg element, and an inline
       declaration beats any rule in here regardless of specificity, so the
       plain version of this line clamped nothing and the first PDF built from
       it came out with a 16-stage flowchart cut off after Stage 3.
       applyDiagramScale's inline width is clamped by the same declaration --
       a max-width always beats a width -- so the runtime needs no print
       branch of its own. */
    .diagram-scroll { overflow-x: visible; }
    .diagram-scroll > svg { max-width: 100% !important; height: auto; }
    /* A drawing's svg carries an inline size too, and its natural size as an
       inline min-width, which beats max-width: a wide drawing lost its right side. */
    .drawio svg { max-width: 100% !important; height: auto !important; min-width: 0 !important; min-height: 0 !important; }
${usesDrawioMultiPage || opts.editMode ? `    /* Paper has no sheet bar either: every page the drawing carries is printed,
       under its own name (a reference that names a page carries that one only). */
    .drawio-page[data-page-name] { display: block !important; break-inside: avoid; }
    /* Name and picture share one sheet: break-inside cannot hold a box taller than
       the 257mm of an A4 page, so a taller picture shrinks to leave room for the name. */
    .drawio-page[data-page-name] svg { max-height: 235mm !important; }
    /* The first one also stays with the heading right above it: a title and a
       section heading take 57mm (measured), 10mm more when one of them wraps. */
    :is(h1, h2, h3, h4) + :is(.drawio, figure) .drawio-page[data-page-name]:first-child svg { max-height: 180mm !important; }
    .drawio-page + .drawio-page[data-page-name] { margin-top: 16px; }
    .drawio-page[data-page-name]::before {
      content: attr(data-page-name); display: block; margin-bottom: 6px; font-weight: 600; break-after: avoid;
    }
    .drawio-sheetbar { display: none !important; }
` : ''}    /* Paper has no scrollbar: a long code line wraps instead of ending at the
       edge. Tables and formulas are fitted by fitForPrint() in the runtime. */
    .content pre, .content pre code { white-space: pre-wrap; overflow-wrap: anywhere; }
    .page-layout {
      display: block;
      max-width: 100%;
      margin: 0;
      padding: 0 10px;
    }
    .reader-sidebar,
    .mobile-bar,
    .sidebar-toggle,
    .sidebar-splitter,
    .skip-link,
    .sidebar-scrim { display: none !important; }
    .content { max-width: 100%; }
    /* A4 lays out at about 680px, inside the max-width: 1080px block above,
       so its 15em prose floor applied to print; the table scrolls
       horizontally on screen and a PDF clips what overflows. Drop the floor.
       The sticky first column goes static so its bottom border prints. */
    .content table td.cell-prose,
    .content table th.cell-prose { min-width: 0; }
    .content table tbody td:first-child,
    .content table thead th:first-child { position: static; }
    .heading-anchor { display: none; }
    .code-copy { display: none; }
    .sec-copy, .md2doc-toast { display: none !important; }
    .callout { break-inside: avoid; }
    pre  { font-size: 9pt; }
    a[href]:after { content: none; }
    .content a[data-print-text] { color: inherit; text-decoration: none; }
    /* v3.26.0 (12A): a heading never ends a page on its own; it keeps its
       first block with it. No chapter break: md2doc's H1 is the document
       title, and the owner chose no per-chapter page break. A table row and
       a diagram are not split across pages either. */
    h1, h2, h3, h4 { break-after: avoid; page-break-after: avoid; }
    h1 + *, h2 + *, h3 + *, h4 + * { break-before: avoid; }
    .content table tr { break-inside: avoid; }
    .diagram-scroll { break-inside: avoid; }
    .diagram-error { break-inside: avoid; }
    .diagram-error-source { white-space: pre-wrap; overflow-wrap: anywhere; }
    /* Set up by lib/diagram-page.js before a print: one page of a tall diagram
       with its 「接下頁」 line, one row of a wide waveform. */
    .print-piece { break-inside: avoid; }
    .print-piece-next { break-before: page; }
    .print-wave-row + .print-wave-row { margin-top: 10px; }
    .content p.print-next { margin: 6px 0 0; font-size: 12px; line-height: 1.5; text-align: center; color: #6a737d; }
    /* 「註腳」 is a label, not a heading: it stays with its first note. */
    .footnotes > b { display: block; break-after: avoid; page-break-after: avoid; }
    /* v3.40.0: a caption stays on its figure's or table's page: no break
       between a figure and the 「圖 N：」 under it, nor between a 「表 N：」 and
       the table under it; a captioned image is never split. */
    .content p.md-caption-below { break-before: avoid; page-break-before: avoid; }
    .content p.md-caption-above { break-after: avoid; page-break-after: avoid; }
    .content figure.md-figure { break-inside: avoid; }
    /* v3.26.0 (14): the printed contents page. printPdf() inserts nav.ptoc
       into the page it prints (a PDF only: the HTML output never carries it,
       and the screen rule after this block hides it anyway). */
    .ptoc { display: block; break-after: page; page-break-after: always; margin-top: 24px; }
    .ptoc h2 { border-bottom: 0; margin: 0 0 8px; padding-bottom: 0; }
    .ptoc ol { list-style: none; padding: 0; margin: 0; }
    .ptoc li { margin: 0; padding: 2px 0; }
    .ptoc a { color: inherit; text-decoration: none; }
    .ptoc li.l2 { padding-left: 0; }
    .ptoc li.l3 { padding-left: 1.6em; font-size: .95em; }
    .ptoc li.l4 { padding-left: 3.2em; font-size: .9em; color: #57606a; }
  }
  @media screen { .ptoc { display: none; } }
  /* Editor runtime (browser --edit mode). These selectors only ever appear
     in edit-mode renders (.ed-block wrappers are only emitted when
     opts.editMode is set — see the marked.lexer()/marked.parser() loop
     above), so shipping this unconditionally is inert on normal HTML
     output, same precedent as the lightbox selectors above. */
  .ed-block { position: relative; cursor: pointer; }
  /* S3: the block-level multi-select tint (spec §3.6). rgba, never opaque —
     §3.6 says the text underneath stays readable. Since v3.10.0 the tint is
     the --md-ed-sel role, the reader accent at low alpha, shared with
     .ed-te-hl (focus rings and the checked box use --md-accent itself).

     The descendant rules and their !important are not decoration, they are
     the whole problem: <pre> (#f6f8fa) and the sticky first column (#ffffff)
     carry OPAQUE backgrounds, and the sticky column additionally paints at
     z-index: 1 over anything drawn beneath it. Until v3.8.0 the grey <th>
     (#f6f8fa) and the zebra stripe tr:nth-child(even) (#fafbfc, whose sticky
     override .content table tbody tr:nth-child(even) td:first-child was
     (0,3,4) against this rule's (0,3,2)) did too; v3.8.0 removed both, and
     the th / tr:nth-child(even) selectors below stay so a later restyle
     cannot quietly reopen the hole. Without !important the tint is invisible
     on exactly the blocks a user is most likely to select. .ed-te-hl needed
     the identical treatment for the identical reason. This ADDS rules rather
     than reordering the sticky-column rules, which win by source order.
     (No backticks in this comment: it lives inside a JS template literal.)

     :focus outline is suppressed because the roving tabindex below focuses a
     .ed-block for real (spec §4.4 wants a real focus holder, not <body>) and
     the tint — not a second ring — is the selection's affordance. */
  .ed-block.ed-selected { background: var(--md-ed-sel); }
  .ed-block.ed-selected pre,
  .ed-block.ed-selected th,
  .ed-block.ed-selected tr:nth-child(even),
  .ed-block.ed-selected tbody td:first-child,
  .ed-block.ed-selected thead th:first-child { background: var(--md-ed-sel) !important; }
  .ed-block.ed-selected:focus { outline: none; }
  /* white-space: pre-line is LOAD-BEARING, not styling — do not relax it.
     A hard-wrapped ("lazy continuation") list item's own content contains a
     real newline, and its .ed-li-text is an editing host. Under the default
     white-space:normal Chromium NORMALISES that newline to a space on the
     FIRST keystroke (measured: "alpha\ncont" -> "alphaZ cont"), so the item's
     source wrapping is destroyed by any edit and cannot be round-tripped —
     which is what forced an earlier revision to refuse such items outright and
     make ~22% of real list items read-only. pre-line (not pre-wrap) is the
     narrowest fix: newlines become significant, while runs of spaces still
     collapse exactly as before, so nothing about a single-line item changes.
     (No backticks in this comment: it lives inside a JS template literal.) */
  .ed-li-text { display: block; min-height: 1em; white-space: pre-line; }
  /* S1: a list item is a flat <div class="ed-block" data-block-type="li">,
     never an <li> — the selector follows the DOM. The marker's own glyph /
     ordinal, the --ed-indent indent and the run-scoped ordered counter are
     Task 5's and live in editModeLayoutCss (edit-mode only), fed by the hooks
     renderEditModeList() emits here. */
  .ed-block[data-block-type="li"] { cursor: text; }
  .ed-li-check { display: inline-block; width: 16px; height: 16px; margin-right: 6px; box-sizing: border-box;
    border: 1.5px solid var(--md-ed-glyph); border-radius: 4px; vertical-align: middle; cursor: pointer; }
  .ed-li-check[data-checked="1"] { border-color: var(--md-accent); background: var(--md-accent) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M20 6 9 17l-5-5'/%3E%3C/svg%3E") center / 12px no-repeat; }
  .ed-block[data-task="1"]:has(> .ed-li-check[data-checked="1"]) > .ed-li-text { color: var(--md-muted); text-decoration: line-through; }
  /* Phase 3 Task 2: always-on paragraph/heading/list editing. Every eligible
     block's content element is contenteditable from the moment it renders
     (armEditables() in the client runtime) — no persistent outline (that
     would outline the whole document at once); the blue "editing" outline
     only appears while the surface is actually focused, via :focus, so it
     naturally shows/hides itself in lockstep with the burst lifecycle
     (focusin starts a burst, focusout ends it) without any JS-driven class
     toggling. */
  .ed-wys-armed { cursor: text; }
  .ed-wys-armed:focus {
    outline: 2px solid var(--md-accent); outline-offset: 2px;
    caret-color: var(--md-accent);
  }
  /* v3.28.0: a quote or callout typed in place (owner rule: edit in place).
     Its body is the surface; the 1px ring goes round the whole box, and a
     callout's title row is not text to type in. */
  .ed-quote-body.ed-wys-armed:focus { outline: none; }
  /* v3.34.0: a task item inside a quote: the editor's checkbox where the
     reader draws its box, and a done item's text muted and struck through,
     as outside a quote. */
  .ed-quote-body ul > li.task-item > .ed-li-check,
  .ed-quote-body ul > li.task-item > p > .ed-li-check { margin-left: -22px; margin-right: 10px; vertical-align: -2px; cursor: pointer; }
  .ed-quote-body li.task-item:has(> .ed-li-check[data-checked="1"]) > .task-text,
  .ed-quote-body li.task-item:has(> p > .ed-li-check[data-checked="1"]) > p > .task-text { color: var(--md-muted); text-decoration: line-through; }
  .ed-block > blockquote:has(> .ed-quote-body.ed-wys-armed:focus) {
    outline: 1px solid var(--md-accent); outline-offset: 2px;
  }
  .ed-block > blockquote.callout > .t { cursor: default; user-select: none; -webkit-user-select: none; }
  /* v3.17.0 T2: a fenced code block edited in place. The pre itself is the
     editing host (editCodeInPlace() in the client runtime) and takes the
     same ring as an armed surface, drawn outside its own padding. Code never
     wraps, also where an engine's contenteditable default would wrap it, and
     an empty body keeps one line of height to click and type into. */
  pre[data-ed-code-edit] {
    white-space: pre; overflow-wrap: normal; word-wrap: normal; line-break: auto;
    cursor: text; caret-color: var(--md-accent);
  }
  pre[data-ed-code-edit]:focus { outline: 2px solid var(--md-accent); outline-offset: 2px; }
  pre[data-ed-code-edit] > code { display: block; min-height: 1lh; }
  /* v3.14.0 T4: the empty-paragraph hint. syncEmptyMark() in the client sets
     data-ed-empty on a paragraph surface with no text; a real paragraph shows
     the hint while focused, the transient (an empty document's, or one Enter
     left behind) shows it even unfocused so a blank line is never a blank
     page. An empty transient also gets a line of height of its own. */
  .ed-block[data-block-type="paragraph"] > .ed-wys-armed[data-ed-empty]:focus::before,
  .ed-block[data-ed-transient] > .ed-wys-armed[data-ed-empty]::before {
    content: attr(data-placeholder); color: var(--md-muted-2); pointer-events: none;
  }
  .ed-block[data-ed-transient] > .ed-wys-armed { min-height: 1.6em; }
  .ed-block[data-ed-blank] > p { min-height: 1lh; }
  /* Task 5: table cells armed PERMANENTLY (one edit surface per CELL, not
     per table root — see armEditables()'s 'table' branch in the client
     runtime) — same "no persistent outline, blue on :focus" language as
     .ed-wys-armed above, but INSET (negative offset), not outset: the
     enclosing table element has overflow-x: auto (see the table ruleset
     below), which would clip an outset outline on any cell near the
     table's horizontal edges. */
  .ed-wys-cell { cursor: text; }
  .ed-wys-cell:focus {
    outline: 2px solid var(--md-accent); outline-offset: -2px;
    caret-color: var(--md-accent);
  }
  /* Phase 3 Task 2: the ⠿ block-actions handle — one real per-block node
     (not a floating, JS-repositioned element like .ed-seltb/.ed-tb-insert),
     sat in the block's left gutter and revealed on hover. Only ever a
     visibility toggle (opacity), never display or pointer-events, so a
     script-driven click still reaches it even without a real hover. */
  .ed-handle {
    position: absolute; left: -22px; top: 0; width: 24px; height: 24px;
    display: flex; align-items: center; justify-content: center;
    padding: 0; margin: 0; border: none; border-radius: 4px;
    background: transparent; color: var(--md-ed-glyph); font-size: 13px; line-height: 1;
    cursor: pointer; opacity: 0; transition: opacity .12s ease, background .12s ease;
  }
  .ed-block:hover .ed-handle,
  .ed-handle:focus { opacity: 1; }
  /* v3.0.2: a table's row grip is a document.body child at z-index 7 that
     straddles the table's left border, and a table block's ⠿ sits at the
     header row's own Y — so a pointer travelling left toward the ⠿ crosses
     the grip, elementFromPoint stops returning the block, and :hover above
     goes false mid-approach. The grip cannot move (it must be a body child
     to stay put while the table scrolls), so lib/editor/client.js holds the
     gutter lit with this class for the duration instead. It does NOT
     restore :hover, so .ed-block:hover's own outline still blinks there —
     a recorded, unfixed residue. */
  .ed-block.ed-keep-lit .ed-handle,
  .ed-block.ed-keep-lit .ed-insert { opacity: 1; }
  .ed-handle:hover { background-color: var(--md-ed-hover); color: var(--md-strong); }
  /* v3.44.0 (owner choice 1A): the block's ⠿ and a table's row and column
     grips are one drawing: 3px dots 5px apart (.ed-grip-dots) on a 20x24
     plate, the column's on its side. The ⠿ keeps its 24px press width: the
     2px on each side are a border its background does not reach. */
  .ed-handle { border: 0 solid transparent; border-width: 0 2px; border-radius: 6px / 4px; background-clip: padding-box; }
  .ed-grip-dots { display: grid; grid-template: repeat(3, 3px) / repeat(2, 3px); gap: 2px; pointer-events: none; }
  .ed-te-grip-col .ed-grip-dots { grid-template: repeat(2, 3px) / repeat(3, 3px); }
  .ed-grip-dots > span { width: 3px; height: 3px; border-radius: 50%; background: currentColor; }
  /* The ⠿ handle's menu: 轉換成 › / 建立副本 / 刪除 / MD 原始碼 (spec §3.7),
     each led by a 16px currentColor icon (v2.12.0; drawn in
     lib/editor/client.js's MENU_ICON_PATHS).
     Dark translucent panel, bordered rows — same visual language as
     .ed-seltb below.

     S2: flex-direction is COLUMN, and that is behaviour rather than styling.
     The panel now carries word labels instead of the old ±/✕ glyphs, and a
     row of four CJK labels is wider than the content column on a narrow
     window — the last item scrolls out of reach. A stacked panel is also what
     lets 轉換成 grow a submenu beside its OWN row rather than below the whole
     bar. test/editor-client-runtime.test.js asserts the computed
     flex-direction and that every button shares one left edge. */
  /* v3.28.0 (15 / 17A / 16 / 18): the edit page's front matter block (a
     caption over the reader's grid), a footnote definition drawn in place,
     the heading ⠿ menu's separator, the two-button notices, and the
     heading's 複製此節 (placed by lib/editor/client.js right after the text). */
  .ed-fm-caption { font-size: 12px; font-weight: 600; color: var(--md-muted); margin: 16px 0 -10px; }
  .ed-front-matter .doc-meta { margin-bottom: 20px; }
  .fn-def { font-size: .88em; color: var(--md-muted); margin: 6px 0; }
  .fn-def-n { color: var(--md-accent); margin-right: .3em; }
  .ed-sec-tools {
    position: absolute; display: none; align-items: center; white-space: nowrap;
    font-weight: 500; color: var(--md-muted); pointer-events: none;
  }
  .ed-sec-tools::before { content: '#'; margin-left: 0.45em; }
  .ed-sec-tools .sec-copy { opacity: 1; pointer-events: auto; }
  .ed-block[data-block-type="heading"]:hover > .ed-sec-tools,
  .ed-block[data-block-type="heading"]:focus-within > .ed-sec-tools { display: flex; }
  body[data-capture-mode] .ed-sec-tools { display: none !important; }
  .ed-conflict.ed-choice button:not(.ed-msg-x) { background: var(--md-accent); color: var(--md-ed-surface); }
  .ed-conflict.ed-choice button.alt {
    background: var(--md-ed-surface); color: var(--md-accent); box-shadow: inset 0 0 0 1px var(--md-border);
  }
  /* v3.40.0: 13, above the hover chrome it opens among (a table's ＋ bars at
     6, its grips at 7–9, the diagram / code chips at 12): with a table moved
     down by its caption placeholder, the 新增一列 bar covered MD 原始碼. An
     open menu is the top layer of its block, as the toolbar's are (104). */
  .ed-handle-menu {
    position: absolute; top: -4px; left: -4px; z-index: 13;
    display: flex; flex-direction: column; align-items: stretch; gap: 2px;
    padding: 4px; border-radius: 8px;
    background: var(--md-ed-surface); color: var(--md-strong);
    box-shadow: 0 0 0 1px var(--md-ed-ring), 0 8px 24px var(--md-ed-shadow);
  }
  .ed-handle-menu-btn {
    /* v3.0.1: the icon sits FLUSH LEFT and the label sits one space-width
       after it (user request: 「符號靠左對齊，文字跟符號間距一個空格」).
       The right padding is untouched — it is what keeps the 轉換成 row's
       chevron off the panel edge. */
    min-width: 132px; height: 26px; padding: 0 10px 0 6px;
    border: 1px solid transparent; border-radius: 6px;
    background: transparent; color: inherit;
    font: inherit; font-size: 12px; line-height: 1;
    text-align: left; white-space: nowrap; cursor: pointer;
    /* v2.12.0: a flex ROW so the icon and the label share a baseline-free
       centre line and a fixed gap. The row is still one flex item of the
       column above, and align-items: stretch there keeps every row the same
       width, so S2's one-left-edge / monotonic-top invariants are untouched.
       The submenu's own buttons carry this class and no icon; a lone text node
       is an anonymous flex item at flex-start, i.e. exactly where text-align
       put it.
       v3.0.1: gap dropped from 8px to 4px — one space-width at this 12px
       font size — now that every row (both menu levels) carries an icon. */
    display: flex; align-items: center; gap: 4px;
  }
  /* Notion's own sizing. The stroke colour is NOT set here on purpose: the
     markup carries stroke="currentColor" (lib/editor/client.js), so the icon
     is whatever colour .ed-handle-menu's own color property is, and follows a
     retheme for free. A hex here would break that silently. (No backticks in
     this comment: it lives inside a JS template literal.)
     flex: 0 0 auto because a 16px-wide flex item next to a nowrap label
     would otherwise be the thing that shrinks.
     v3.0.1: the selector is ".ed-handle-menu-btn .ed-menu-icon", not the
     bare class — the gutter menu is appended INTO a ".ed-block"
     (lib/editor/client.js's blockEl.appendChild(gutterMenu)), which is a
     descendant of <main class="content">, and ".content svg" above
     carries "margin: 0 auto" at specificity (0,1,1) (one class, one
     type). The bare ".ed-menu-icon" is only (0,1,0) and LOSES that fight
     regardless of source order, so every icon picked up centering
     auto-margins instead of sitting flush left — measured on this branch
     as an icon offset that swung with label length (11px-40px) instead
     of a constant one. Scoping under ".ed-handle-menu-btn" raises this
     to (0,2,0), which wins on class count alone. (No backticks in this
     comment: it lives inside a JS template literal.) */
  .ed-handle-menu-btn .ed-menu-icon { flex: 0 0 auto; width: 16px; height: 16px; margin: 0; }
  /* The 轉換成 submenu carries BOTH classes, so it inherits every rule above
     and only overrides the horizontal offset. It is a CHILD of the menu, and
     the menu is itself position:absolute, so the menu's own padding box is
     this element's containing block and left:100% lands it flush against
     the menu's right edge. Source order matters: equal specificity with
     .ed-handle-menu's own left:-4px, so this rule must stay AFTER it. */
  /* Viewport-clamp backstop: openConvertSubmenu() (lib/editor/client.js)
     shifts the panel's top up so its bottom clears the viewport when there
     is room to do so — that shift is the clamp. This rule covers what the
     shift cannot: a viewport shorter than the panel, where the viewport's
     own top edge still leaves the panel's bottom edge off-screen. What
     happens under max-height, in the order it happens: CONVERT_TARGETS's
     buttons (lib/editor/convert-md.js), each carrying .ed-handle-menu-btn's
     own height (26px), first shrink via flex as the cap tightens (measured
     on this branch: 26px at a cap around 342px, stepping down to 18px
     around a 250px cap) — no scrolling yet, the list still fits end to
     end, just shorter per row. overflow-y: auto only starts moving content
     once the rows have already reached that floor and the cap is still
     tighter than the list at 18px per row. (No backticks in this comment:
     it lives inside a JS template literal.) */
  .ed-handle-submenu { left: 100%; margin-left: 4px; max-height: calc(100vh - 8px); overflow-y: auto; }
  .ed-handle-menu-btn:hover { background: var(--md-ed-hover); }
  .ed-handle-menu-btn[hidden] { display: none; }
  /* v3.27.0 (8): an item's key, from data-hint (never a text node: menu
     helpers find an item by its exact textContent). */
  .ed-handle-menu-btn[data-hint]::after {
    content: attr(data-hint); margin-left: auto; padding-left: 16px;
    font-size: 11px; color: var(--md-muted);
  }
  .ed-handle-menu-btn:disabled { opacity: 0.38; cursor: default; }
  .ed-handle-menu-sep { height: 1px; margin: 4px 6px; background: var(--md-rule); }
  .ed-handle-menu-sep[hidden] { display: none; }
  /* v3.15.0 T1: the "/" block menu (decision D9, layout M1). Fixed, placed
     4px under the caret by the client runtime (above it when there is no
     room below) and closed on scroll. 280px wide, its list scrolls on its
     own under a 360px cap; group titles, 32px rows of a 16px icon, the label
     and a muted monospace hint on the right; a key-help footer. The row the
     keyboard cursor is on carries data-ed-slash-cursor. Same surface, ring
     and shadow roles as the other editor menus, so it follows the theme.
     (No backticks in this comment: it lives inside a JS template literal.) */
  /* v3.27.0 (7): the 提示框 icons carry their callout's colour. */
  .ed-slash-item[data-ed-slash-id="note"] .ed-ico { color: var(--md-callout-note); }
  .ed-slash-item[data-ed-slash-id="tip"] .ed-ico { color: var(--md-callout-tip); }
  .ed-slash-item[data-ed-slash-id="important"] .ed-ico { color: var(--md-callout-important); }
  .ed-slash-item[data-ed-slash-id="warning"] .ed-ico { color: var(--md-callout-warning); }
  .ed-slash-item[data-ed-slash-id="caution"] .ed-ico { color: var(--md-callout-caution); }
  .ed-slash-menu {
    position: fixed; z-index: 100; width: 280px; max-height: 360px;
    display: flex; flex-direction: column; box-sizing: border-box; overflow: hidden;
    border-radius: 8px; background: var(--md-ed-surface); color: var(--md-strong);
    box-shadow: 0 0 0 1px var(--md-ed-ring), 0 8px 24px var(--md-ed-shadow);
    font-size: 13px; line-height: 1.3;
  }
  .ed-slash-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 4px; }
  .ed-slash-group { padding: 8px 8px 4px; font-size: 11px; font-weight: 600; color: var(--md-muted); }
  .ed-slash-item {
    display: flex; align-items: center; gap: 8px; width: 100%; height: 32px;
    padding: 0 8px; box-sizing: border-box; margin: 0;
    border: 0; border-radius: 6px; background: transparent; color: inherit;
    font: inherit; text-align: left; cursor: pointer;
  }
  .ed-slash-item:hover, .ed-slash-item[data-ed-slash-cursor] { background: var(--md-ed-hover); }
  /* v3.39.0: the keyboard's row is outlined, as the toolbar menus' is
     ([data-ed-tb-menu-cursor]); the hover grey alone was nearly invisible. */
  .ed-slash-item[data-ed-slash-cursor] { outline: 2px solid var(--md-accent); outline-offset: -2px; }
  .ed-slash-item svg { flex: 0 0 auto; width: 16px; height: 16px; margin: 0; }
  .ed-slash-label { flex: 1 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ed-slash-hint {
    flex: 0 0 auto; color: var(--md-muted); font-size: 12px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  }
  /* The list of "@" (lib/editor/page/ref-menu.js): the same box, a name and its title a row. */
  .ed-ref-menu { display: block; width: 300px; max-width: calc(100vw - 24px); max-height: 330px; overflow-y: auto; padding: 4px; font-size: 14px; }
  .ed-ref-menu .ed-slash-group { font-size: 13px; font-weight: 500; }
  .ed-ref-item { height: 36px; }
  .ed-ref-item b { flex: 0 0 auto; max-width: 100%; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ed-ref-item span { flex: 1 1 auto; min-width: 0; color: var(--md-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ed-slash-empty { padding: 8px; color: var(--md-muted); }
  .ed-slash-foot {
    flex: 0 0 auto; padding: 6px 10px; font-size: 11px; color: var(--md-muted);
    border-top: 1px solid var(--md-ed-ring);
  }
  /* v3.17.0 T3: the language chip and the copy chip of a fenced code block.
     Both live in one singleton on document.body (not inside .content: the
     client reads .content back as its own render), fixed at the top-right of
     the block the pointer is over or that is being edited. 24px tall, the
     editor surface with a 1px ring and a 6px radius; the copy chip shows the
     same check and Copied feedback as the reader button. The language menu
     is the slash menu look: 220px wide, 320px tall at most, its list scrolls
     on its own. No backticks in this comment: it lives inside a JS template
     literal. */
  .ed-code-chips {
    position: fixed; z-index: 12; display: flex; align-items: center; gap: 4px;
  }
  .ed-code-chips[hidden] { display: none; }
  .ed-code-chip {
    display: inline-flex; align-items: center; justify-content: center; gap: 4px;
    height: 24px; min-width: 24px; padding: 0 6px; margin: 0; box-sizing: border-box;
    border: 0; border-radius: 6px; background: var(--md-ed-surface); color: var(--md-muted);
    box-shadow: 0 0 0 1px var(--md-ed-ring);
    font: inherit; font-size: 12px; line-height: 1; cursor: pointer;
  }
  .ed-code-chip:hover, .ed-code-chip[aria-expanded="true"] { background: var(--md-ed-hover); color: var(--md-strong); }
  .ed-code-chip svg { flex: 0 0 auto; width: 14px; height: 14px; margin: 0; }
  .ed-code-copy.is-copied { color: var(--md-accent); }
  .ed-code-langmenu {
    position: fixed; z-index: 100; width: 220px; max-height: 320px;
    display: flex; flex-direction: column; box-sizing: border-box; overflow: hidden;
    border-radius: 8px; background: var(--md-ed-surface); color: var(--md-strong);
    box-shadow: 0 0 0 1px var(--md-ed-ring), 0 8px 24px var(--md-ed-shadow);
    font-size: 13px; line-height: 1.3;
  }
  .ed-code-langfilter {
    flex: 0 0 auto; margin: 4px 4px 0; padding: 0 8px; height: 28px; box-sizing: border-box;
    border: 0; border-radius: 6px; background: var(--md-ed-hover); color: inherit;
    font: inherit; outline: none;
  }
  .ed-code-langfilter::placeholder { color: var(--md-muted); }
  .ed-code-langlist { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 4px; }
  .ed-code-langitem {
    display: flex; align-items: center; gap: 8px; width: 100%; height: 32px;
    padding: 0 8px; box-sizing: border-box; margin: 0;
    border: 0; border-radius: 6px; background: transparent; color: inherit;
    font: inherit; text-align: left; cursor: pointer;
  }
  .ed-code-langitem:hover, .ed-code-langitem[data-ed-lang-cursor] { background: var(--md-ed-hover); }
  .ed-code-langitem[data-ed-lang-cursor] { outline: 2px solid var(--md-accent); outline-offset: -2px; }
  .ed-code-langitem span { flex: 1 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ed-code-langitem svg { flex: 0 0 auto; width: 14px; height: 14px; margin: 0; }
  .ed-code-langempty { padding: 8px; color: var(--md-muted); }
  /* §10-gap fix: block-level INSERT — the ＋ button sits NEXT TO the ⠿
     handle in the left gutter, same node/visibility-toggle shape as
     .ed-handle above (real per-block node, opacity-only reveal on hover).
     STACKED ABOVE the handle (same left:-22px column, top shifted up)
     rather than beside it horizontally: .page-layout's own left padding is
     only 24px, and .ed-handle at left:-22px already consumes nearly all of
     it (its absolute viewport x lands at roughly 2px in a real edit-page
     layout — measured directly). A second 18px-wide button placed FURTHER
     left (e.g. left:-44px) would land at a NEGATIVE viewport x and be
     unreachable/unclickable outside the visible page. The brief's own
     wording allows this ("left gutter, above or beside it").

     S1 Task 5 (D6): edit mode now overrides BOTH buttons to sit side by side
     (v2.11.1, spec §4.2's own numbers: ＋ at left:-40px, ⠿ at left:-22px,
     both top:0, plus a .ed-block::before hover zone spanning the pair) — see
     editModeLayoutCss.
     That became possible only once .content gained 48px of edit-mode padding;
     the stacked geometry declared here is what any NON-edit render would use,
     and those never emit .ed-block at all, so it is inert there. Kept rather
     than deleted because it is the correct fallback if the gutter padding is
     ever conditioned differently. */
  .ed-insert {
    position: absolute; left: -22px; width: 24px; height: 24px;
    display: flex; align-items: center; justify-content: center;
    padding: 0; margin: 0; border: none; border-radius: 4px;
    background: transparent; color: var(--md-ed-glyph); font-size: 13px; line-height: 1;
    cursor: pointer; opacity: 0; transition: opacity .12s ease, background .12s ease;
  }
  .ed-block:hover .ed-insert,
  .ed-insert:focus { opacity: 1; }
  .ed-insert:hover { background: var(--md-ed-hover); color: var(--md-strong); }
  /* v3.15.0 T2: the ＋ button opens the "/" block menu (.ed-slash-menu
     above) on a new empty paragraph; its own small pill menu is gone. */
  /* Task 5: hover-edge column/row insert bubbles — a SINGLETON pair of "＋"
     buttons (client runtime repositions them via getBoundingClientRect(),
     never creates more than these two). Visual language deliberately
     matches .ed-handle above (small, low-contrast, no persistent chrome)
     rather than .ed-seltb/.ed-handle-menu's dark pill — this is a single
     small affordance shown only within TB_EDGE_PX of a boundary, not a
     toolbar. position: fixed matches the viewport-relative coordinates the
     client runtime computes via getBoundingClientRect(). */
  .ed-tb-insert {
    position: fixed; z-index: 8;
    width: 18px; height: 18px; padding: 0; margin: 0;
    display: flex; align-items: center; justify-content: center;
    border: 1px solid var(--md-accent); border-radius: 50%;
    background: var(--md-ed-surface); color: var(--md-accent); font-size: 13px; line-height: 1;
    cursor: pointer; box-shadow: 0 0 0 1px var(--md-ed-ring), 0 2px 6px var(--md-ed-shadow);
  }
  .ed-tb-insert:hover { background: var(--md-accent); color: var(--md-ed-surface); }
  .ed-tb-insert[hidden] { display: none; }
  /* v3.15.0 T8 (D20): the trailing add bars, a SINGLETON pair placed by the
     client runtime along the grid of the hovered table: .ed-tb-addrow under
     the last row (the grid's width; 22px tall, which the client lowers to
     the gap above the block under the table, R97), .ed-tb-addcol right of the
     last column (22px wide, the grid's height), each a centred plus on the
     hover tint. z-index 6 sits under the grips (7) and the bubbles (8), so a
     press where they overlap goes to those. Two rules, one per bar, because
     each is its own fixed overlay. */
  .ed-tb-addrow {
    position: fixed; z-index: 6;
    height: 22px; padding: 0; margin: 0; box-sizing: border-box;
    display: flex; align-items: center; justify-content: center;
    border: 0; border-radius: 4px;
    background: var(--md-ed-hover); color: var(--md-muted);
    font: inherit; font-size: 14px; line-height: 1; cursor: pointer;
  }
  .ed-tb-addcol {
    position: fixed; z-index: 6;
    width: 22px; padding: 0; margin: 0; box-sizing: border-box;
    display: flex; align-items: center; justify-content: center;
    border: 0; border-radius: 4px;
    background: var(--md-ed-hover); color: var(--md-muted);
    font: inherit; font-size: 14px; line-height: 1; cursor: pointer;
  }
  .ed-tb-addrow:hover, .ed-tb-addcol:hover { color: var(--md-accent); }
  .ed-tb-addrow[hidden], .ed-tb-addcol[hidden] { display: none; }
  /* Task 6: table edge-click menus (delete/align) + row drag-reorder.
     '.ed-te-hl' marks the currently-selected column's or row's CELLS
     (th+td) — never the <tr>, which paints nothing the user can see once a
     th/td above it carries its own opaque background (S3). !important
     because the sticky-first-column rules below (tbody td:first-child /
     thead th:first-child) carry higher specificity (0,1,2 vs this class's
     0,1,0) and would otherwise win over a first-column/first-row highlight
     despite this rule appearing later in source order; the plain
     th-background rule above needs it too. '.ed-te-menu' is a SINGLETON
     floating menu (position: fixed, same viewport-relative idiom as .ed-seltb/.ed-tb-insert above),
     relabeled/repositioned per click rather than rebuilt. '.ed-te-drop-
     indicator' is the singleton line shown while dragging a row.
     '.ed-te-row-dragging' dims the row actually being dragged. */
  .ed-te-hl { background: var(--md-ed-sel) !important; }
  /* Table cell-range selection: the painted rectangle, and the table that
     holds one (its caret and native selection are hidden while it stands). */
  .ed-cell-range { background: var(--md-ed-range) !important; }
  .ed-cell-range-active { caret-color: transparent; }
  .ed-cell-range-active ::selection { background: transparent; }
  /* v3.15.0 T7 (D18/D19): the edge menu is a vertical list in the look of
     the block menu above (.ed-handle-menu): 30px rows of a 16px icon and a
     label, an alignment row of three icon buttons (aria-pressed marks the
     current one), a separator, and the delete row in the error colour. The
     row the keyboard cursor is on carries data-ed-te-cursor. Placed by the
     client runtime under the column grip or beside the row grip, clamped to
     the table and the viewport. */
  .ed-te-menu {
    position: fixed; z-index: 12;
    display: flex; flex-direction: column; align-items: stretch; gap: 2px;
    padding: 4px; border-radius: 8px;
    background: var(--md-ed-surface); color: var(--md-strong);
    box-shadow: 0 0 0 1px var(--md-ed-ring), 0 8px 24px var(--md-ed-shadow);
  }
  .ed-te-menu[hidden] { display: none; }
  .ed-te-menu-btn {
    min-width: 132px; height: 30px; padding: 0 10px 0 8px;
    display: flex; align-items: center; gap: 8px;
    border: 1px solid transparent; border-radius: 6px;
    background: transparent; color: inherit;
    font: inherit; font-size: 13px; line-height: 1;
    text-align: left; white-space: nowrap; cursor: pointer;
  }
  .ed-te-menu-btn .ed-menu-icon { flex: 0 0 auto; width: 16px; height: 16px; margin: 0; }
  .ed-te-menu-btn:hover { background: var(--md-ed-hover); }
  .ed-te-menu-btn[hidden] { display: none; }
  .ed-te-menu-btn[data-ed-te-cursor] { background: var(--md-ed-hover); box-shadow: inset 0 0 0 1px var(--md-ed-ring); }
  .ed-te-menu-align { display: flex; gap: 2px; }
  .ed-te-menu-align[hidden] { display: none; }
  .ed-te-menu-align .ed-te-menu-btn { flex: 1 1 0; min-width: 0; padding: 0; justify-content: center; }
  .ed-te-menu-align .ed-te-menu-btn[aria-pressed="true"] { color: var(--md-accent); background: var(--md-ed-hover); }
  .ed-te-menu-sep { height: 1px; margin: 2px 4px; background: var(--md-border); }
  .ed-te-menu-delete { color: var(--md-ed-err); }
  .ed-te-drop-indicator {
    position: fixed; z-index: 8; height: 3px; border-radius: 2px;
    background: var(--md-accent); pointer-events: none;
  }
  .ed-te-drop-indicator[hidden] { display: none; }
  .ed-te-row-dragging { opacity: 0.4; }
  /* S4 Task 2 (spec §4.5): the block drag's own singleton drop indicator,
     shown while a block is being dragged by its ⠿. Same 3px blue rule as the
     table's, on a SEPARATE node rather than sharing '.ed-te-drop-indicator':
     that one is shared by the row and column axes and each of them has to
     rewrite the OTHER axis's dimension on every move or a stale value leaks
     in — a third writer multiplies that coupling. It is still ONE node for the
     whole document (the Global Constraint is "never one per boundary"), and
     the separate class is what lets a test assert that a block drag raised
     the BLOCK line rather than table chrome that happened to be on screen. */
  .ed-block-drop-indicator {
    position: fixed; z-index: 8; height: 3px; border-radius: 2px;
    background: var(--md-accent); pointer-events: none;
  }
  .ed-block-drop-indicator[hidden] { display: none; }
  /* S4 Task 2b (user request, 2026-09-01): the drag's feedback on the SOURCE
     side. lib/editor/client.js puts '.ed-block-dragging' on <html> the moment
     a ⠿ drag engages and takes it off in teardownBlockDrag(), which every one
     of the five abort paths funnels through. On <html> rather than on the
     dragged block because the plan forbids mutating anything inside
     '.content' during a drag — that invariant is the only reason Escape /
     pointercancel / window blur can all clean up with nothing to revert.
     The universal selector plus !important is what the rule needs to be worth
     having: '.ed-handle' (the button the gesture starts on), '.ed-handle-menu-btn'
     and every table grip carry their own 'cursor: pointer', and a plain
     inherited cursor loses to all of them. */
  html.ed-block-dragging, html.ed-block-dragging * { cursor: move !important; }
  /* Notion-style grip handles: replace the original invisible TE_EDGE_PX=8
     proximity zone (user-acceptance feedback: unusably small, no visible
     affordance) with two real, adequately-sized (>=18x24px) click/drag
     targets. '.ed-te-grip-row' is a vertical 6-dot handle shown at the LEFT
     EDGE of the hovered row -- every row, the HEADER included (spec 3.10:
     the header is draggable too), STRADDLING the table's left border,
     centred on it (spec 4.2 hit-test conflict 2). v2.12.0/S4 T1 tried moving
     it entirely inside the table instead (left edge on the border) to stop it
     winning the hit test against the block's own ⠿ — MEASURED at 1400x900,
     the straddling grip occupied [tableLeft-10, tableLeft+10] while
     '.ed-handle' occupied [blockLeft-22, blockLeft-4] with tableLeft ==
     blockLeft, so the grip (position: fixed, z-index 7, on document.body)
     won the hit test for the RIGHT 6px of every ⠿ whose Y band it reached —
     but that broke the row/column symmetry the user expected ('.ed-te-grip-col'
     still straddles the table's TOP border, because nothing of the page's
     own chrome lives up there), and was reported as a regression. v3.0.1
     restores the straddle and instead moves the ⠿/＋ pair itself further left
     by --ed-gutter-shift, which removes the overlap at its source (see the
     edit-mode-only layout chunk near the end of this stylesheet); the row
     grip's straddling half sits well inside the first cell's default 14px
     padding, so no extra padding token is needed either.
     '.ed-te-grip-col' is a horizontal 6-dot
     handle shown just ABOVE the hovered column (every column). Dots are drawn by gripDotsHtml() (.ed-grip-dots) and centred with
     place-content: center, so the dot cluster stays compact/centered
     regardless of the button's own (larger, hit-target-sized) box — no
     images, no background gradients. '.ed-te-grip-dragging' is EITHER
     grip's own "active drag handle" visual (move cursor) while a row OR
     column drag is in flight (Task 8: columns became draggable too, same
     as rows) — see cancelTeDrag()/the pointermove listener in the client
     runtime. */
  .ed-te-grip {
    position: fixed; z-index: 9; padding: 0; margin: 0; border: none;
    border-radius: 4px; background: transparent; color: var(--md-ed-glyph);
    display: grid; place-content: center;
    transition: background .12s ease;
  }
  .ed-te-grip[hidden] { display: none; }
  .ed-te-grip:hover { background: var(--md-ed-hover); color: var(--md-strong); }
  /* spec §4.2 hit-test conflict 2: the row grip's width is a TOKEN because
     lib/editor/client.js's updateTableEdgeGrips() reads it (via
     gripRowWidthPx()) to CENTRE the grip on the table's left border —
     tableRect.left - gw / 2. Written once here, read once there, so the CSS
     width and the JS position can never drift apart the way they did when
     the position was a hard-coded literal 20. */
  :root { --ed-te-grip-row-w: 20px; }
  .ed-te-grip-row {
    width: var(--ed-te-grip-row-w); height: 24px; cursor: move; z-index: 7;
  }
  .ed-te-grip-row.ed-te-grip-dragging { cursor: move; }
  .ed-te-grip-col {
    width: 24px; height: 20px; cursor: move; z-index: 7;
  }
  .ed-te-grip-col.ed-te-grip-dragging { cursor: move; }
  /* Task 4: floating selection toolbar (bold/italic/strikethrough/underline/
     code/link), shown over a
     non-collapsed selection inside an active WYSIWYG session. position:
     fixed matches the viewport-relative coordinates the client runtime
     computes via Range.getBoundingClientRect(). z-index sits below
     .ed-conflict (999). */
  .ed-seltb {
    position: fixed; z-index: 15;
    display: flex; align-items: center; gap: 4px;
    padding: 4px 6px; border-radius: 8px;
    background: var(--md-ed-surface); color: var(--md-strong);
    box-shadow: 0 0 0 1px var(--md-ed-ring), 0 8px 24px var(--md-ed-shadow);
  }
  .ed-seltb-btn {
    min-width: 28px; height: 26px; padding: 0 8px;
    border: 1px solid transparent; border-radius: 6px;
    background: transparent; color: inherit;
    font: inherit; font-size: 13px; line-height: 1;
    white-space: nowrap; cursor: pointer;
  }
  .ed-seltb-btn:hover:not([aria-disabled="true"]) { background: var(--md-ed-hover); }
  /* v3.3.0 (F2): the four states these buttons report about the selection.
     'true' (the selection is entirely inside a mark of this type) is the
     filled treatment the fixed toolbar already uses. 'mixed' (the selection
     overlaps marks of this type without lying inside one) is deliberately NOT
     the filled one — pressing it removes marks rather than adding any — so it
     gets a dashed edge and a half-strength ground instead. 'false' keeps the
     rule above. INERT is aria-disabled, never the disabled DOM property; see
     paintSelToolbarMarks() in lib/editor/client.js for why. */
  /* v3.39.0: a 2px bar under the glyph says "on" without the fill's colour
     (owner-approved preview CZDuUt47oySzCVGMLVrqPo, item 2). */
  .ed-seltb-btn[aria-pressed="true"] {
    background: linear-gradient(var(--md-active-fg), var(--md-active-fg)) center bottom 3px / calc(100% - 14px) 2px no-repeat, var(--md-active-bg); color: var(--md-active-fg); border-color: transparent;
  }
  .ed-seltb-btn[aria-pressed="mixed"] {
    background: transparent;
    border-style: dashed; border-color: var(--md-border);
  }
  .ed-seltb-btn[aria-disabled="true"] { opacity: 0.38; cursor: default; }
  .ed-seltb { padding: 3px; gap: 2px; }
  .ed-seltb-btn { width: 30px; height: 30px; min-width: 0; padding: 0; display: inline-grid; place-items: center; color: var(--md-muted); }
  .ed-seltb-btn:hover:not([aria-disabled="true"]) { color: var(--md-strong); }
  .ed-seltb-sep { width: 1px; height: 18px; margin: 0 3px; background: var(--md-rule); align-self: center; }
  .ed-ico { display: block; flex: none; }
  /* v3.15.0 T5: the URL field. A separate fixed element laid over the
     selection toolbar (which is hidden while it is up), never a child of it.
     Same surface, ring and shadow roles as the toolbar so it follows the
     theme; the input uses the field role. z-index 16 keeps it over the
     toolbar (15) and under the banner (999). */
  .ed-linkbar {
    position: fixed; z-index: 16;
    display: flex; align-items: center; gap: 6px; box-sizing: border-box;
    width: 300px; max-width: calc(100vw - 8px); padding: 4px 4px 4px 8px; border-radius: 8px;
    background: var(--md-ed-surface); color: var(--md-strong);
    box-shadow: 0 0 0 1px var(--md-ed-ring), 0 8px 24px var(--md-ed-shadow);
  }
  .ed-linkbar-icon { flex: none; display: inline-grid; place-items: center; color: var(--md-muted); }
  .ed-linkbar-input {
    flex: 1 1 auto; min-width: 0; height: 28px; box-sizing: border-box; padding: 0 8px;
    border: 1px solid var(--md-ed-ring); border-radius: 6px;
    background: var(--md-ed-field); color: inherit; font: inherit; font-size: 13px;
  }
  .ed-linkbar-input:focus { outline: none; border-color: var(--md-muted); }
  .ed-linkbar-apply {
    flex: none; height: 28px; padding: 0 10px; border: 0; border-radius: 6px;
    background: transparent; color: inherit; font: inherit; font-size: 13px; cursor: pointer;
  }
  .ed-linkbar-apply:hover { background: var(--md-ed-hover); }
  /* v3.15.0 T6: the link card, 6px under a link that holds the caret. Same
     surface, ring and shadow roles; the href is cut by an ellipsis. */
  .ed-linkcard {
    position: fixed; z-index: 15;
    display: flex; align-items: center; gap: 2px; box-sizing: border-box;
    max-width: calc(100vw - 8px); padding: 4px 4px 4px 10px; border-radius: 8px;
    background: var(--md-ed-surface); color: var(--md-strong); font-size: 13px;
    box-shadow: 0 0 0 1px var(--md-ed-ring), 0 8px 24px var(--md-ed-shadow);
  }
  .ed-linkcard-href {
    flex: 0 1 auto; min-width: 0; max-width: 320px; margin-right: 6px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--md-muted);
  }
  .ed-linkcard-btn {
    flex: none; height: 26px; padding: 0 8px; border: 0; border-radius: 6px;
    background: transparent; color: inherit; font: inherit; font-size: 13px; cursor: pointer;
  }
  .ed-linkcard-btn:hover { background: var(--md-ed-hover); }
  /* v3.17.0 T7: the image toolbar, 8px inside the top-left of the image the
     pointer is over (a fixed singleton on body, like the link card; the same
     surface, ring and shadow roles). 刪除 is the error colour. In its alt-text
     mode the buttons give way to one input. */
  .ed-imgtb {
    position: fixed; z-index: 15;
    display: flex; align-items: center; gap: 2px; box-sizing: border-box;
    max-width: calc(100vw - 8px); padding: 3px; border-radius: 8px;
    background: var(--md-ed-surface); color: var(--md-strong); font-size: 13px;
    box-shadow: 0 0 0 1px var(--md-ed-ring), 0 8px 24px var(--md-ed-shadow);
  }
  .ed-imgtb[hidden] { display: none; }
  .ed-imgtb-btns { display: flex; align-items: center; gap: 2px; }
  .ed-imgtb-btns[hidden], .ed-imgtb-input[hidden] { display: none; }
  .ed-imgtb-btn {
    flex: none; height: 26px; padding: 0 8px; border: 0; border-radius: 6px;
    background: transparent; color: inherit; font: inherit; font-size: 13px; cursor: pointer;
  }
  .ed-imgtb-btn:hover { background: var(--md-ed-hover); }
  .ed-imgtb-delete { color: var(--md-ed-err); }
  .ed-imgtb-input {
    flex: 1 1 auto; width: 260px; max-width: calc(100vw - 24px); min-width: 0; height: 28px;
    box-sizing: border-box; padding: 0 8px; border: 1px solid var(--md-ed-ring); border-radius: 6px;
    background: var(--md-ed-field); color: inherit; font: inherit; font-size: 13px;
  }
  .ed-imgtb-input:focus { outline: none; border-color: var(--md-muted); }
  /* v3.42.0: 「分頁」 on a draw.io / Visio drawing (approved preview
     EfZP87M4r3Y42XKexGWVqV): the image toolbar's look and place, one button
     and its menu. */
  .ed-sheettb .ed-imgtb-btn { display: flex; align-items: center; gap: 4px; max-width: min(340px, calc(100vw - 24px)); }
  .ed-sheettb .ed-imgtb-btn > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ed-sheettb .ed-imgtb-btn[aria-expanded="true"] { background: var(--md-ed-hover); }
  .ed-sheettb .ed-imgtb-btn[data-missing] { color: var(--md-ed-err); }
  .ed-sheettb-menu {
    position: absolute; left: 0; top: calc(100% + 6px); width: 232px; max-width: calc(100vw - 8px);
    box-sizing: border-box; padding: 4px; border-radius: 8px; overflow-y: auto; overscroll-behavior: contain;
    background: var(--md-ed-surface); box-shadow: 0 0 0 1px var(--md-ed-ring), 0 8px 24px var(--md-ed-shadow);
  }
  .ed-sheettb-menu[hidden] { display: none; }
  .ed-sheettb-item {
    display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 8px; border: 0; border-radius: 6px;
    background: transparent; color: inherit; font: inherit; font-size: 13px; text-align: left; cursor: pointer;
  }
  .ed-sheettb-item > span { min-width: 0; overflow-wrap: anywhere; }
  .ed-sheettb-item .ed-ico { flex: none; margin-left: auto; }
  .ed-sheettb-item:hover { background: var(--md-ed-hover); }
  .ed-sheettb-item:focus-visible { outline: 2px solid var(--md-accent); outline-offset: -2px; }
  .ed-sheettb-item[aria-checked="true"] { color: var(--md-accent); }
  .ed-sheettb-menu hr { height: 0; margin: 4px; border: 0; border-top: 1px solid var(--md-border); }
  /* v3.1.0 §4: the always-visible editing toolbar. Its numeric language is
     .lightbox-bar's (8px/12px padding, 6px gap, 13px type) over .ed-seltb's
     dark pill, so the two floating surfaces read as one family.
     position:fixed, NOT sticky: lib/editor/client.js mounts this on
     document.body because rerenderAll() replaces .content's innerHTML
     wholesale and would silently destroy a toolbar mounted inside it.
     Deliberately does NOT read any --ed-gutter-* token — those describe the
     ⠿/＋ pair's geometry and this is a new, unrelated scale (the height is
     its own token because the edit-mode layout chunk at the end of this
     stylesheet has to reserve exactly that much room for it).
     z-index sits above the mobile drawer (99) and .sidebar-toggle (100) but
     below .ed-conflict (999): a save conflict must always be reachable. */
  :root { --ed-toolbar-h: 44px; }
  /* v3.24.0: the toolbar's landmark (a header element around it, so axe's
     region rule finds every control inside a landmark). It draws nothing. */
  .ed-toolbar-landmark { display: contents; }
  .ed-toolbar {
    position: fixed; top: 0; left: 0; right: 0; z-index: 101;
    box-sizing: border-box; height: var(--ed-toolbar-h);
    display: flex; align-items: center; justify-content: flex-start;
    flex-wrap: nowrap; overflow-x: auto; overflow-y: hidden;
    /* v3.4.0 §3: gap was 6px until the save button (id 'save', file group)
       landed at the FRONT of the row. Ruling T11-2 (below) requires the
       outline (☰) button's own centre point to hit-test successfully at
       800/1080px WITHOUT any scrolling — it is the only way to open the
       sidebar drawer in edit mode, and that test deliberately does not
       scroll first. A leading addition shifts every button after it right
       by its own width; MEASURED at 800px wide before this change: 22
       buttons put outline's centre at x=795 (row content 975px, overflow
       175px) — already only a 5px margin inside the 800px viewport. Adding
       save (23 buttons, row content 1026px, overflow 226px) pushed it to
       x=846, entirely off screen (elementFromPoint at that point returns
       null — off-screen, not occluded by another element; contrast the
       .ed-toolbar-status overlap a few lines down, which returns the
       covered BUTTON because that slot has pointer-events: none, an
       entirely different failure shape). This gap value was chosen
       empirically (a one-off puppeteer script, not a formula — flex gap
       plus intrinsic button/separator widths do not sum cleanly by hand):
       re-measured at 800px, outline's centre lands at x=765, a 35px margin
       — comfortably more headroom than the original 5px, not just barely
       restored. Also re-verified against the F12 "narrow viewport,
       scrolling allowed" sweep just below (420/640/820px): every button,
       save included, still reaches an empty unreachable list and an empty
       neverClear list at all three — this change does not trade the T11-2
       no-scroll guarantee for the F12 with-scroll one.
       v3.26.0: 匯出 (23 buttons, row 1086px) put outline's right
       edge at x=826 at 800px, off screen again, with the gap already 0. The
       approved preview's spacing is kept for now and T11-2 scrolls the bar to
       outline before its hit test; the narrow-window toolbar is a separate,
       owner-reviewed change. Until then, at 800-830px wide, outline needs the
       bar scrolled. */
    /* v3.10.0 B 外觀: buttons grew to 32x32 (+~4px each) and separators to
       6px margins, so the gap went 3px -> 0 to keep outline (hamburger) inside 800px. */
    gap: 0; padding: 8px 12px;
    /* F12, both halves measured on this build at 900px viewport height.
       justify-content was center. Centering an overflowing flex row splits
       the overflow across BOTH ends, and the leading end of a scroll
       container's content is not reachable by scrolling: driven at 820 /
       640 / 420 px wide, sweeping scrollLeft from 0 to its maximum in 8px
       steps and reading every button's rect, the buttons that never once sat
       inside the viewport were [undo] / [undo, redo, headings] /
       [undo, redo, headings, quote, code, list]. On this build — leading-edge
       layout plus the padding-right below, driven together, not one at a time
       — the same sweep leaves that set empty at all three widths.

       padding-right buys the buttons room to clear .ed-toolbar-status, whose
       fixed box occupies the viewport's right 124px (right: 12px plus
       min-width: 7rem at this font size). The claim it supports is narrow:
       SOME scroll position exists at which a given button is clear of the
       slot. It is NOT "a button can never sit under the slot" — driven at
       scrollLeft 0 after this change, [outline, preview] still overlap the
       slot at a 900px viewport and [check, bold, italic, strike] do at 420px.
       What makes that harmless is the slot's own pointer-events: none, in
       the rule further down — the load-bearing line, not this one.
       v3.10.0: 260px. The slot now carries the save state, and its longest
       text (the dirty one, "有未儲存的變更 · Ctrl+S 儲存" after a dot) is far
       wider than the old 7rem mode name. */
    padding-right: 260px;
    background: var(--md-ed-chrome); color: var(--md-muted);
    border-bottom: 1px solid var(--md-rule);
    /* F12, second half: before this the bar scrolled but nothing on screen
       said so, so a button parked outside the viewport looked absent rather
       than off to one side. Two edge gradients, painted only on the side
       that still has content hidden behind it; the client runtime writes
       data-ed-tb-overflow from scrollLeft against the scroll maximum.

       Deliberately a background layer on the bar itself rather than a new
       overlay node. An overlay would have to be taken out of flow to avoid
       becoming a flex item in this row, and an out-of-flow child of this bar
       anchors to the scrolled content box and drifts with it (the
       .ed-toolbar-status note below records that measurement) — while
       anchoring it to the viewport instead would add a floating layer to the
       set test/editor-journey.test.js enumerates and demands a scroll answer
       for. A background layer needs neither: background-attachment defaults
       to scroll, which pins the gradient to this element's padding box while
       its contents move underneath.

       These gradients sit behind the buttons, because that is where the
       painting order puts a background layer: above the background colour,
       below the element's content. That is the reason they are dark rather
       than light — darkening the ground a translucent button sits on is what
       reads as content passing under an edge, where a light wash behind the
       same button would not. */
    --ed-tb-edge-l: transparent;
    --ed-tb-edge-r: transparent;
    background-image:
      linear-gradient(to right, var(--ed-tb-edge-l), transparent),
      linear-gradient(to left, var(--ed-tb-edge-r), transparent);
    background-repeat: no-repeat;
    background-position: left center, right center;
    background-size: 26px 100%, 26px 100%;
    font-size: 13px;
    box-shadow: none;
  }
  .ed-toolbar[data-ed-tb-overflow~="left"] { --ed-tb-edge-l: var(--md-ed-shadow); }
  .ed-toolbar[data-ed-tb-overflow~="right"] { --ed-tb-edge-r: var(--md-ed-shadow); }
  .ed-toolbar-sep {
    flex: 0 0 auto; width: 1px; height: 20px; margin: 0 6px;
    background: var(--md-rule);
  }
  .ed-toolbar-btn {
    flex: 0 0 auto;
    min-width: 32px; height: 32px; padding: 0;
    display: inline-grid; place-items: center; color: var(--md-muted);
    border: 0 solid transparent; border-radius: 6px;
    background: transparent;
    font: inherit; font-size: 13px; line-height: 1;
    white-space: nowrap; cursor: pointer;
  }
  .ed-toolbar-btn:hover:not(:disabled) { background: var(--md-ed-hover); color: var(--md-strong); }
  .ed-toolbar-btn .ed-ico { width: 18px; height: 18px; }
  /* F12: where the toolbar's keyboard cursor is. An outline rather than a
     background so it stays legible on a button that is already pressed-in
     (aria-pressed paints that one nearly white). Claim no more for it than a
     keyboard route: the buttons keep their tabindex="-1" and the caret stays
     in the document, so no focus move happens for assistive technology to
     follow, and what this cue does for a screen reader has not been measured
     here. What it does do is let the row be walked without a mouse. */
  .ed-toolbar-btn[data-ed-tb-cursor] {
    outline: 2px solid var(--md-accent); outline-offset: 1px;
  }
  .ed-toolbar-btn:disabled { opacity: 0.38; cursor: default; }
  .ed-toolbar-btn[aria-pressed="true"] {
    background: linear-gradient(var(--md-active-fg), var(--md-active-fg)) center bottom 3px / calc(100% - 14px) 2px no-repeat, var(--md-active-bg); color: var(--md-active-fg); border-color: transparent;
  }
  /* v3.3.0 (F2): the middle state, matching .ed-seltb-btn[aria-pressed="mixed"]
     above so the two bars answer the same question the same way. */
  .ed-toolbar-btn[aria-pressed="mixed"] {
    background: transparent;
    border-width: 1px; border-style: dashed; border-color: var(--md-border);
  }
  /* H1 fix — and its reason has since moved, so both readings are kept here
     rather than one silently standing in for the other. The brief's literal
     margin-left: auto (a flex-flow item) was measured on v3.2.0 to break
     .ed-toolbar's justify-content: center — an auto margin on any flex item
     absorbs ALL positive free space before justify-content sees any, so the
     ~22-button group snapped flush left on every viewport wide enough not to
     overflow. F12 replaced that declaration with justify-content: flex-start
     (the .ed-toolbar rule above), so flush left IS the shipped layout now and
     that particular failure mode no longer exists. What the rule guards today
     is the slot's out-of-flow-ness, and the assertion beside it in
     test/editmode-render.test.js carries the re-driven numbers: against the
     slot as it ships the margin changes nothing at all, while putting the slot
     back in flow with it turns the slot into a scrolling flex item
     (scrollWidth 975 -> 1093 at 420px) and moves its rect off the strip
     .ed-toolbar's padding-right reserves for it ([1276, 1388] -> [1164, 1276]
     at 1400px). position: fixed removes
     the slot from the flex layout entirely (buttons measured byte-identical
     to a build with the slot absent, at both a 1400px and a 420px viewport),
     and — unlike position: absolute against .ed-toolbar's own
     position: fixed box — it anchors to the browser viewport, not to
     .ed-toolbar's scrolled content, so it does not drift as the button
     row's overflow-x: auto scrolls (measured identical rect at scrollLeft
     0 / mid / max, where the absolute alternative moved by the exact scroll
     delta). References no gutter-alignment custom property.
     H2 fix: pointer-events: none below is LOAD-BEARING, not decorative.
     v3.2.1 filled this slot with the current mode's name ('編輯' / '原始碼'),
     so it no longer ships empty — but that content is inert TEXT, never a
     control, which is exactly what keeps the rule below sufficient. The
     overlap it keeps harmless is real and still present after F12 moved this
     bar's scroll geometry: at scrollLeft 0, this box's footprint covers
     outline and preview at a 900px-wide viewport, and check / bold / italic /
     strike at 420px. Re-driven on this build, hit-testing the middle of each
     of those overlaps: with the rule as it ships,
     document.elementFromPoint() answers the BUTTON at every one of them; flip
     this span's pointer-events to auto and leave everything else alone, and
     every one of them answers this span instead. That reading is the same hit
     test a press resolves through, and the rule below is what stands between
     the two readings — not the span's emptiness. WHOEVER PUTS A CONTROL HERE (or
     wires up two-way sync, §3) MUST remove or scope this
     rule AND independently solve the overlap (e.g. reflow the slot in-flow
     at narrow widths, or shrink/hide it below some width) — simply
     deleting this line without doing that reopens the swallowed-click
     regression, this time on content someone can actually see and try to
     click. */
  .ed-toolbar-status { position: fixed; top: 0; right: 12px;
    height: var(--ed-toolbar-h); display: flex; align-items: center; gap: 6px;
    min-width: 7rem; justify-content: flex-end; font-size: 13px; color: var(--md-muted);
    pointer-events: none; }
  .ed-toolbar-status[data-state="clean"] .ed-ico { color: var(--md-ed-ok); }
  .ed-toolbar-status[data-state="failed"] { color: var(--md-ed-err); }
  .ed-status-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--md-ed-dirty); display: inline-block; }
  /* v3.27.0 (2): the file name ahead of the save state, its whole path in
     the tooltip. The ONE part of the slot that takes pointer events (the
     tooltip needs a hover); the H2 overlap above stays solved because
     fitFileName() (lib/editor/client.js) narrows it to the room between the
     row's last button and the state, and hides it (data-ed-fname-fit="none")
     when that room is short or the row scrolls; under 1080px it is gone. */
  .ed-fname {
    color: var(--md-strong); max-width: 220px; min-width: 0;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    pointer-events: auto;
  }
  .ed-fname-sep { color: var(--md-muted); }
  .ed-toolbar-status[data-ed-fname-fit="none"] .ed-fname,
  .ed-toolbar-status[data-ed-fname-fit="none"] .ed-fname-sep { display: none; }
  @media (max-width: 1079.98px) {
    .ed-fname, .ed-fname-sep { display: none; }
  }
  /* v3.27.0 (9): at any width the buttons that do not fit the row leave it
     (layoutToolbar() marks them; 大綱 always stays) and ⋯ lists them, so the
     bar never needs a sideways scroll. At 600px and under the slot shows only
     its icon or dot, its words in its title / aria-label. */
  .ed-toolbar-more {
    flex: 0 0 auto;
    min-width: 32px; height: 32px; padding: 0;
    display: inline-grid; place-items: center; color: var(--md-muted);
    border: 0; border-radius: 6px; background: transparent; cursor: pointer;
  }
  .ed-toolbar-more[hidden],
  .ed-toolbar-btn[data-ed-tb-overflowed],
  .ed-toolbar-sep[data-ed-tb-overflowed] { display: none; }
  .ed-toolbar-more:hover { background: var(--md-ed-hover); color: var(--md-strong); }
  .ed-toolbar-more .ed-ico { width: 18px; height: 18px; }
  .ed-toolbar-more[aria-pressed="true"] { background: var(--md-active-bg); color: var(--md-active-fg); }
  .ed-toolbar-more[data-ed-tb-cursor] { outline: 2px solid var(--md-accent); outline-offset: 1px; }
  .ed-toolbar-menu.ed-toolbar-more-menu { width: 200px; box-sizing: border-box; max-height: 304px; overflow-y: auto; }
  .ed-toolbar-more-menu .ed-toolbar-menu-btn {
    display: flex; align-items: center; gap: 8px; min-width: 0;
    flex: 0 0 auto; /* rows keep their height and the menu scrolls (WebKit shrank them) */
  }
  .ed-toolbar-more-menu .ed-toolbar-menu-btn .ed-ico { flex: 0 0 auto; width: 16px; height: 16px; }
  .ed-toolbar-more-menu .ed-toolbar-menu-btn:disabled { opacity: 0.38; cursor: default; }
  /* v3.39.0: an on toggle is a menuitemcheckbox, aria-checked, with a check at the row's end. */
  .ed-toolbar-more-menu .ed-toolbar-menu-btn[aria-checked="true"] { color: var(--md-accent); }
  .ed-toolbar-more-menu .ed-toolbar-menu-btn .ed-more-check { margin-left: auto; }
  /* v3.27.0 (5): the find bar, top right under the toolbar. */
  .ed-find {
    position: fixed; top: calc(var(--ed-toolbar-h) + 8px); right: 16px; z-index: 103;
    width: 380px; max-width: calc(100vw - 32px); box-sizing: border-box;
    display: flex; flex-direction: column; gap: 6px; padding: 6px;
    background: var(--md-ed-surface); color: var(--md-strong); border-radius: 8px;
    box-shadow: 0 0 0 1px var(--md-ed-ring), 0 8px 24px var(--md-ed-shadow);
    font-size: 13px;
  }
  .ed-find-row { display: flex; align-items: center; gap: 2px; }
  .ed-find-input, .ed-find-replace {
    flex: 1 1 auto; min-width: 0; height: 28px; box-sizing: border-box; padding: 0 8px;
    border: 1px solid var(--md-border); border-radius: 6px;
    background: var(--md-ed-field); color: var(--md-strong); font: inherit; font-size: 13px;
  }
  .ed-find-input:focus, .ed-find-replace:focus { outline: 2px solid var(--md-accent); outline-offset: -1px; }
  .ed-find-count { flex: 0 0 auto; font-size: 12px; color: var(--md-muted); padding: 0 6px; white-space: nowrap; }
  .ed-find-count[data-none] { color: var(--md-ed-err); }
  .ed-find-btn {
    flex: 0 0 auto; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 6px;
    display: inline-grid; place-items: center; background: transparent; color: var(--md-muted); cursor: pointer;
  }
  .ed-find-btn:hover:not(:disabled) { background: var(--md-ed-hover); color: var(--md-strong); }
  .ed-find-btn[aria-pressed="true"] { background: var(--md-active-bg); color: var(--md-accent); }
  .ed-find-btn:disabled, .ed-find-text-btn:disabled { opacity: 0.38; cursor: default; }
  .ed-find-text-btn {
    flex: 0 0 auto; height: 28px; padding: 0 10px; margin-left: 4px; border: 0; border-radius: 6px;
    background: transparent; color: var(--md-strong); box-shadow: inset 0 0 0 1px var(--md-ed-ring);
    font: inherit; font-size: 12.5px; cursor: pointer; white-space: nowrap;
  }
  .ed-find-text-btn:hover:not(:disabled) { background: var(--md-ed-hover); }
  ::highlight(md2doc-number) { background-color: var(--md-mark-bg); }
  ::highlight(md2doc-ref-dead) { color: var(--md-ed-err); background-color: var(--md-ed-err-bg); text-decoration: underline wavy; }
  ::highlight(md2doc-find) { background-color: var(--md-mark-bg); }
  ::highlight(md2doc-find-current) { background-color: var(--md-hit-bg); }
  .ed-find-layer { position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: 3; pointer-events: none; }
  .ed-find-layer > div { position: absolute; pointer-events: none; box-sizing: border-box; }
  .ed-find-cur { outline: 2px solid var(--md-accent); border-radius: 2px; }
  .ed-find-mark, .ed-find-block { background: var(--md-mark-bg); opacity: 0.45; }
  .ed-find-mark-cur { background: var(--md-hit-bg); }
  /* v3.27.0 (3): the keyboard shortcut sheet. */
  .ed-shortcuts-scrim { position: fixed; inset: 0; z-index: 1000; background: var(--md-ed-shadow); }
  .ed-shortcuts {
    position: fixed; top: 70px; left: 50%; transform: translateX(-50%); z-index: 1001;
    width: 560px; max-width: calc(100vw - 32px); box-sizing: border-box;
    max-height: calc(100vh - 90px); overflow-y: auto;
    padding: 16px 20px 14px; border-radius: 10px;
    background: var(--md-ed-surface); color: var(--md-strong); font-size: 13px;
    box-shadow: 0 0 0 1px var(--md-ed-ring), 0 16px 40px var(--md-ed-shadow);
  }
  .ed-shortcuts-head { display: flex; align-items: center; gap: 8px; font-size: 15px; font-weight: 600; }
  .ed-shortcuts-head .ed-ico { flex: 0 0 auto; }
  .ed-shortcuts-close {
    margin-left: auto; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 6px;
    display: inline-grid; place-items: center; background: transparent; color: var(--md-muted); cursor: pointer;
  }
  .ed-shortcuts-close:hover { background: var(--md-ed-hover); color: var(--md-strong); }
  .ed-shortcuts-body { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 24px; }
  .ed-shortcuts-group { grid-column: 1 / -1; font-size: 11px; font-weight: 600; color: var(--md-muted); margin: 10px 0 2px; }
  .ed-shortcuts-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 26px; }
  .ed-shortcuts-keys { display: inline-flex; align-items: center; gap: 4px; flex: 0 0 auto; white-space: nowrap; }
  .ed-shortcuts-keys kbd {
    font: 12px "Cascadia Mono", Consolas, ui-monospace, monospace; padding: 1px 6px; border-radius: 4px;
    border: 1px solid var(--md-border); border-bottom-width: 2px; background: var(--md-surface-2); color: var(--md-strong);
  }
  .ed-shortcuts-foot { margin-top: 12px; font-size: 12px; color: var(--md-muted);
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 16px; }
  /* v3.33.0: the version and the 檢查更新 switch (the Windows zip only). */
  .ed-shortcuts-update { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; }
  .ed-shortcuts-update input { margin: 0; width: 14px; height: 14px; accent-color: var(--md-accent); cursor: pointer; }
  /* v3.33.0: 「有新版本」 under the toolbar, in the page's flow (it scrolls away
     with the page and moves nothing fixed); the layout's own toolbar gap is
     its margin instead. Approved preview KkuZwMgiDxKuceVPsEWrh4, option A. */
  .ed-update { margin-top: var(--ed-toolbar-h); font-size: 13px; color: var(--md-strong); }
  .ed-update + .page-layout { padding-top: 0; }
  /* v3.37.0: the note after a resumed update, pinned under the toolbar until its
     close or 10 s (owner's choice B), out of the flow: the layout keeps its own
     toolbar gap, so nothing moves when it goes. */
  .ed-update.ed-update-pinned { position: fixed; top: var(--ed-toolbar-h); left: 0; right: 0; margin-top: 0; z-index: 100; }
  .ed-update-pinned + .page-layout { padding-top: var(--ed-toolbar-h); }
  .ed-update-bar {
    display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; padding: 8px 14px;
    background: var(--md-callout-note-bg); border-bottom: 1px solid var(--md-callout-note);
  }
  .ed-update-bar > svg { flex: none; color: var(--md-callout-note); }
  .ed-update-text { flex: 1 1 260px; }
  .ed-update-bar a, .ed-update-bar button {
    font: inherit; font-size: 13px; line-height: 20px; padding: 4px 12px; border-radius: 6px; cursor: pointer;
    border: 1px solid var(--md-border); background: var(--md-ed-surface); color: var(--md-strong); text-decoration: none;
  }
  .ed-update-bar a.ed-update-dl { background: var(--md-ed-ok); border-color: var(--md-ed-ok); color: var(--md-ed-surface); }
  .ed-update-bar .ed-update-close { border: 0; background: none; padding: 4px 6px; color: var(--md-muted); display: inline-flex; }
  .ed-update-bar a:focus-visible, .ed-update-bar button:focus-visible { outline: 2px solid var(--md-accent); outline-offset: 1px; }
  .ed-update-menu { position: relative; display: inline-flex; }
  .ed-update-pop {
    position: absolute; right: 0; top: calc(100% + 4px); z-index: 50; padding: 4px; white-space: nowrap;
    background: var(--md-ed-surface); border: 1px solid var(--md-border); border-radius: 6px;
  }
  .ed-update-bar .ed-update-pop button { display: block; width: 100%; text-align: left; border: 0; background: none; }
  .ed-update-bar .ed-update-pop button:hover { background: var(--md-ed-hover); }
  .ed-update-steps { padding: 10px 16px 12px 40px; border-bottom: 1px solid var(--md-border); background: var(--md-ed-surface); }
  .ed-update-steps ol { margin: 4px 0 6px; padding-left: 20px; }
  .ed-update-steps p { margin: 0; color: var(--md-muted); }
  /* The bar that offers unsaved text back (page/draft-bar.js; owner's choice A,
     2026-12-30): the same bar, right under the toolbar. It stays there while the
     page is scrolled: a page a browser opens again after a crash is at its old
     scroll position, where a bar above the text is not seen. 「有新版本」 goes
     below it, and so does the pinned note after an update, in the flow (it
     would lie over this one). --ed-draft-h is the bar's height (draft-bar.js):
     the outline and a heading jumped to keep clear of it. */
  .ed-draft.ed-update { position: sticky; top: var(--ed-toolbar-h); z-index: 100; }
  .ed-draft.ed-update + .ed-update { margin-top: 0; }
  .ed-draft.ed-update + .ed-update.ed-update-pinned { position: sticky; top: calc(var(--ed-toolbar-h) + var(--ed-draft-h, 0px)); z-index: 99; }
  body:not([data-capture-mode]) .ed-draft.ed-update ~ .page-layout .content [id] { scroll-margin-top: calc(var(--ed-toolbar-h) + var(--ed-draft-h, 0px) + 12px); }
  @media (min-width: 1081px) {
    .ed-draft.ed-update ~ .page-layout .reader-sidebar { top: calc(24px + var(--ed-toolbar-h) + var(--ed-draft-h, 0px));
      height: calc(100vh - 48px - var(--ed-toolbar-h) - var(--ed-draft-h, 0px)); }
  }
  .ed-draft.ed-update + .ed-update-pinned + .page-layout { padding-top: 0; }
  /* Holds the focus for a moment when the bar that had it goes (draft-bar.js). */
  .content:focus { outline: none; }
  .ed-draft-note { display: block; font-size: 12px; color: var(--md-muted); }
  .ed-draft-note[hidden] { display: none; }
  .ed-draft-acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .ed-draft-acts button { white-space: nowrap; }
  .ed-draft-acts button:disabled { opacity: .6; cursor: default; }
  .ed-draft-pick { font: inherit; font-size: 13px; line-height: 20px; padding: 4px 6px; border-radius: 6px;
    border: 1px solid var(--md-border); background: var(--md-ed-surface); color: var(--md-strong); }
  .ed-draft-pick:focus-visible { outline: 2px solid var(--md-accent); outline-offset: 1px; }
  @media (max-width: 600px) {
    .ed-shortcuts-body { grid-template-columns: 1fr; }
  }
  /* v3.27.0: 1080px and under the buttons are 28px wide and the separators
     narrower, so more of the roster (24 buttons since 尋找與取代 and 鍵盤快捷鍵
     came) stays on the row before ⋯ takes the rest. Measured on this build:
     the whole row fits at 1000 and 1080px; at 800px eight buttons go to ⋯. */
  @media (max-width: 1080px) {
    .ed-toolbar-btn, .ed-toolbar-more { min-width: 28px; }
    .ed-toolbar-sep { margin: 0 4px; }
  }
  @media (max-width: 600px) {
    .ed-toolbar { padding-right: 40px; }
    .ed-toolbar-status { min-width: 0; }
    .ed-toolbar-status .ed-status-text { display: none; }
  }
  .ed-toolbar-btn[data-ed-tb="save"][aria-pressed="true"] { color: var(--md-accent); background: var(--md-active-bg); }
  /* The H▾ dropdown: same singleton-panel idiom as the ⠿ menu, but
     anchored to a fixed bar rather than moved into a block, so it is
     positioned in viewport coordinates by the client runtime.
     max-height/overflow-y: same backstop role as .ed-handle-submenu above
     (Task 9 fix round 1, Ruling T9-5) — toggleToolbarHeadingMenu()
     (lib/editor/client.js) does the shift-to-fit; this covers a viewport
     shorter than the panel, where the shift alone cannot bring the whole
     list on-screen. */
  /* v3.39.0: 104, above the find bar (.ed-find, 103): at 600px the find bar
     spans the window and covered the top rows of an open ⋯ menu. A menu is
     opened on purpose and closes on the next press, so it is the top layer
     below the lightbox and the banners (1000+). */
  .ed-toolbar-menu {
    position: fixed; z-index: 104;
    display: flex; flex-direction: column; gap: 2px;
    padding: 4px; border-radius: 8px;
    background: var(--md-ed-surface); color: var(--md-strong);
    box-shadow: 0 0 0 1px var(--md-ed-ring), 0 8px 24px var(--md-ed-shadow);
    max-height: calc(100vh - 8px); overflow-y: auto;
  }
  .ed-toolbar-menu[hidden] { display: none; }
  .ed-toolbar-menu-btn {
    min-width: 120px; padding: 4px 10px; text-align: left;
    border: none; border-radius: 4px; background: transparent; color: inherit;
    font: inherit; font-size: 13px; line-height: 1.4; cursor: pointer;
  }
  .ed-toolbar-menu-btn:hover { background: var(--md-ed-hover); }
  /* backlog #7 (Task 9 review, M1): the panel's OWN keyboard cursor
     (lib/editor/client.js's toolbarMenuIndex / data-ed-tb-menu-cursor) had
     no matching rule at all — the fix made the six items operable by
     keyboard but left the cursor invisible, the exact backlog #10 class of
     defect ("can act, but cannot see where"). Same outline idiom as
     .ed-toolbar-btn[data-ed-tb-cursor] above, for the same reason (legible
     over :hover's own background, and over nothing at all when neither
     applies). */
  .ed-toolbar-menu-btn[data-ed-tb-menu-cursor] {
    outline: 2px solid var(--md-accent); outline-offset: -2px;
    background: var(--md-ed-hover);
  }
  /* v3.26.0: the 匯出 menu (toggleToolbarExportMenu in lib/editor/client.js):
     264px, rows of icon, label and a muted hint on the right, a footer under
     a rule. The button looks pressed while its menu is open, and spins while
     an export runs (still under prefers-reduced-motion). */
  .ed-toolbar-menu[data-menu="export"] { width: 264px; box-sizing: border-box; }
  .ed-toolbar-menu:is([data-menu="export"], [data-menu="review"]) .ed-toolbar-menu-btn {
    display: flex; align-items: center; gap: 8px; padding: 6px 10px; min-width: 0;
  }
  .ed-tb-menu-ico { display: grid; flex: 0 0 auto; color: var(--md-muted); }
  .ed-tb-menu-label { white-space: nowrap; }
  .ed-tb-menu-hint { margin-left: auto; font-size: 12px; color: var(--md-muted); white-space: nowrap;
    overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .ed-tb-menu-foot { border-top: 1px solid var(--md-ed-ring); margin-top: 2px; padding: 6px 10px 4px;
    font-size: 11.5px; line-height: 1.45; color: var(--md-muted); text-wrap: balance; }
  .ed-toolbar-btn:is([data-ed-tb="export"], [data-ed-tb="review"])[data-ed-menu-open] { color: var(--md-accent); background: var(--md-active-bg); }
  /* v3.53.0: 比較版本 (lib/editor/page/compare.js), a page of its own over this
     one: over the toolbar and its menus, under the banners (999). The numbers'
     notices are about the page under it. */
  .ed-compare { position: fixed; inset: 0; z-index: 990; background: var(--md-bg); outline: 0; }
  .ed-compare-frame { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }
  .ed-compare-wait { margin: 30vh 0 0; text-align: center; color: var(--md-muted); }
  .ed-compare-close { position: absolute; top: 3px; right: 14px; display: inline-flex; align-items: center; justify-content: center; width: 40px; height: 44px; padding: 0; border: 0; border-radius: 6px; background: none; color: var(--md-fg); cursor: pointer; }
  .ed-compare-close:hover { background: var(--md-ed-hover); }
  @media (max-width: 600px) { .ed-compare-close { right: 8px; width: 36px; } }
  @media screen { html[data-ed-compare] { overflow: hidden; } }
  /* The browser's own print command reaches this page only: it prints the document. */
  @media print { .ed-compare { display: none; } }
  html[data-ed-compare] .ed-conflict[data-level="notice"]:not([data-export-banner]) { display: none; }
  .ed-spin { animation: ed-spin 1s linear infinite; transform-origin: 50% 50%; }
  @keyframes ed-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .ed-spin { animation: none; } }
  .ed-toolbar-status[data-state="exporting"] .ed-ico { color: var(--md-ed-ok); }
  .ed-editing { position: relative; }
  /* v3.43.0: a picture's column is as wide as its picture (data-image above);
     its MD source box is as wide as the page, as every other block's. */
  .ed-block[data-image]:has(> .ed-editing) { display: block; }
  .ed-raw {
    display: block; width: 100%; font-family: "Cascadia Mono", Consolas, ui-monospace, monospace; font-size: 13px;
    min-height: 3em; box-sizing: border-box; padding: 6px;
    border: 1px solid var(--md-border); border-radius: 6px;
    background: var(--md-ed-field); color: var(--md-strong); resize: vertical;
  }
  .ed-controls { display: flex; gap: 6px; margin-top: 4px; }
  .ed-controls button {
    font-size: 13px; padding: 2px 10px; cursor: pointer;
    border: 1px solid var(--md-border); border-radius: 6px;
    background: var(--md-ed-surface); color: var(--md-strong);
  }
  .ed-commit { color: var(--md-ed-ok); }
  .ed-cancel { color: var(--md-ed-err); }
  /* v3.27.0 (4A): which keys apply the box, after its two buttons. */
  .ed-raw-hint { font-size: 12px; color: var(--md-muted); align-self: center; margin-left: 6px; }
  /* backlog #8: 'top: 0' used to put this banner directly OVER .ed-toolbar
     (same top-of-viewport band, and z-index 999 against the bar's 101 wins
     the paint) — MEASURED (task-10-toolbar-probe.js): all 23 toolbar
     buttons' own centre points hit-tested to the banner, not the button,
     for every .ed-conflict banner showBanner() raises (conflict /
     render-failed / save-failed / dropped-gesture / structural-refusal /
     swallow all share this one class — there is exactly one producer, see
     showBanner() in lib/editor/page/banners.js). Floors at the SAME
     --ed-toolbar-h token placeTeMenuAboveCell()'s .ed-te-menu already
     clamps to (if top < topInset, top = r.bottom + …, both in
     lib/editor/client.js) — rather than inventing a new offset.
     Final-review I1 correction: an earlier draft of this comment also named
     positionSelToolbar()'s .ed-seltb here, as if it clamped to this same
     token. Retracted — MEASURED: positionSelToolbar() reads --ed-toolbar-h
     only to decide whether a selection scrolled fully out of view should
     hide the bar entirely (rect.bottom <= topInset); the vertical floor it
     actually clamps 'top' to is a bare margin = 4 local, independent
     of the toolbar's height. Swept 66 scroll positions: at 17 of them
     .ed-seltb's own top measures as low as 14.75px — inside this banner's
     band — with no --ed-toolbar-h involved (task10-seltb-check-probe.js).
     Not reproduced with a LIVE banner open at the same time (two attempts:
     a burst's bold toggle never hits /api/render, and Ctrl+S's
     switchAwayFrom() tears the bar down before a banner could show) — left
     as a geometry note in CHANGELOG.md's Known issues rather than a
     behaviour change.
     Deliberately NOT a z-index change: the toolbar comment above
     ("z-index sits ... below .ed-conflict (999): a save conflict must
     always be reachable") still holds — the banner stays the topmost
     thing, it just no longer shares the toolbar's own band to be on top
     OF. showBanner() additionally closes .ed-te-grip / .ed-tb-insert /
     .ed-te-menu / .ed-toolbar-menu — four dynamic fixed overlays that can
     each land in that band, though (per the correction above) only
     .ed-te-menu's own code floors there via --ed-toolbar-h; the others
     land nearby as a side effect of their own trigger's position, not a
     shared clamp — see showBanner()'s parallel comment in
     lib/editor/client.js. Closed regardless, so a banner can never land on
     top of one of those instead.
     v3.10.0 (two message levels): only the ERROR card floors at the token
     now — its top is --ed-toolbar-h plus 10px, a centred card rather than a
     full-width band — and a NOTICE sits at the bottom of the viewport, so it
     never reaches the toolbar's band at all. */
  /* Centred with left/right + auto margins and a fit-content width, NOT
     left: 50% + translateX(-50%): a fixed box anchored at left: 50% may only
     grow into the right half of the viewport, so the 760px cap never applied
     and a long message wrapped into a card half the viewport wide and several
     times as tall (measured 800x600: 400px wide, y 54-284, covering the
     waveform editor's group buttons). */
  .ed-conflict {
    position: fixed; left: 16px; right: 16px; margin: 0 auto; width: fit-content; z-index: 999;
    display: flex; align-items: center; gap: 10px;
    max-width: 760px; box-sizing: border-box;
    padding: 10px 10px 10px 14px; border-radius: 8px; font-size: 14px; line-height: 1.5;
  }
  .ed-conflict[data-level="error"] {
    top: calc(var(--ed-toolbar-h) + 10px);
    background: var(--md-ed-err-bg); color: var(--md-ed-err-ink);
    box-shadow: inset 3px 0 0 var(--md-ed-err), 0 0 0 1px var(--md-ed-ring), 0 8px 24px var(--md-ed-shadow);
  }
  .ed-conflict[data-level="notice"] {
    bottom: 28px; background: var(--md-ed-surface); color: var(--md-strong);
    box-shadow: 0 0 0 1px var(--md-ed-ring), 0 8px 24px var(--md-ed-shadow);
  }
  .ed-msg-ico { display: grid; color: var(--md-muted); }
  .ed-conflict[data-level="error"] .ed-msg-ico { color: var(--md-ed-err); }
  .ed-msg-text { flex: 1 1 auto; }
  .ed-conflict button { font: inherit; font-size: 13px; font-weight: 600; border: 0; border-radius: 6px;
    padding: 4px 12px; cursor: pointer; background: var(--md-ed-err); color: var(--md-ed-surface); }
  .ed-conflict button.ed-msg-x { background: transparent; color: inherit; padding: 4px; display: grid; }
  /* v3.22.1 (batch 1, owner-approved preview #i6 / #i21 / #i22, 2026-12-16):
     a card can carry a primary button and quieter .alt ones; the conflict
     card (#i6 6A) lays its text, its buttons and a note out as a column. */
  .ed-conflict button { white-space: nowrap; }
  .ed-conflict[data-level="notice"] button { background: var(--md-accent); color: var(--md-ed-surface); }
  .ed-conflict button.alt { background: transparent; color: var(--md-accent); box-shadow: inset 0 0 0 1px var(--md-ed-ring); }
  .ed-conflict[data-level="error"] button.alt { color: var(--md-ed-err-ink); box-shadow: inset 0 0 0 1px var(--md-ed-err); }
  .ed-conflict-col { display: flex; flex-direction: column; gap: 8px; }
  .ed-conflict-actions { display: flex; gap: 8px; flex-wrap: wrap; }
  .ed-conflict-note { font-size: 12px; opacity: .8; }
  .ed-conflict-note[hidden] { display: none; }
  /* v3.26.0: and a card's own buttons never shrink, so the message wraps
     instead (匯出 HTML beside the long no-browser message broke in two). */
  .ed-conflict > button { flex: 0 0 auto; }
${opts.editMode ? editModeLayoutCss : ''}
</style>
${usesMath ? buildKatexStyleTag() : ''}
</head>
<body${opts.editMode && !liveToc.html ? ' data-toc-empty' : ''}>
${opts.editMode ? '' : '<a class="skip-link" href="#md2doc-content">跳到內容</a>\n'}${mobileBarHtml}<div class="sidebar-scrim" id="sidebar-scrim"></div>
<div class="page-layout">
${tocHtml}
<main class="content"${opts.editMode ? '' : ' id="md2doc-content"'}>
${bodyHtml}
</main>
</div>

<!-- WaveDrom -->
${usesWaveDrom
    ? (opts.editMode
        // Edit mode: WaveDrom init is driven entirely by diagramInitHookScript
        // (emitted from the Mermaid section below, unconditionally whenever
        // opts.editMode is true) — NOT by this block's own retry script.
        // Running both here would race: this script's own DOMContentLoaded
        // listener calls the un-deduped WaveDrom.ProcessAll() directly, so if
        // it fires before the hook gets a chance to mark the source node
        // processed, the very first page load already double-renders the
        // diagram. Only embedding the library here (no init script) removes
        // that race and leaves the hook as the single authority.
        ? `${waveDromSkinTag}
${waveDromTag}`
        : `${waveDromSkinTag}
${waveDromTag}
<script type="text/javascript" data-md2doc-diagram-engine="wavedrom">
  function renderWaveDrom() {
    if (typeof WaveDrom !== 'undefined') {
      WaveDrom.ProcessAll();
      if (window.md2docDiagramPage) window.md2docDiagramPage.boxWaveErrors();
    }
  }
  window.addEventListener('DOMContentLoaded', renderWaveDrom);
  window.addEventListener('load', renderWaveDrom);
  setTimeout(renderWaveDrom, 250);
  setTimeout(renderWaveDrom, 1000);
</script>`)
    : ''}

<!-- Mermaid -->
${usesMermaid && !editMermaidBaked
    ? (opts.editMode
        ? `${mermaidScriptTag}
${diagramInitHookScript}`
        : `${mermaidScriptTag}
${mermaidInitTag}`)
    : (opts.editMode ? diagramInitHookScript : '')}

${diagramPageTag}<!-- Reader runtime -->
<script id="reader-section-data" type="application/json">${serializedSections}</script>
<script type="text/javascript">
(function () {
  'use strict';
  // v3.27.0: a folded <details> prints open (printPdf() does the same for the
  // PDF), so a printout keeps the text it folds away.
  window.addEventListener('beforeprint', function () {
    document.querySelectorAll('details:not([open])').forEach(function (d) {
      d.setAttribute('open', '');
      d.setAttribute('data-md2doc-print-opened', '');
    });
    fitForPrint();
    plainFileLinks();
  });
  // A table or a display formula wider than the page was cut off at its right
  // edge (on screen it scrolls). Before a print each one is measured at the
  // width and type size of an A4 page (print CSS is not applied yet here):
  // one that fits is left alone; a table that does not wraps its long cells,
  // then shrinks (zoom, not below PRINT_MIN_ZOOM), then breaks words; a
  // formula shrinks. printPdf() goes through here too: page.pdf() fires
  // beforeprint. Writes and reads are batched, one layout per step.
  const PRINT_COL_PX = 658;
  const PRINT_FONT_PX = 14.667;
  const PRINT_MIN_ZOOM = 0.6;
  let printFitted = [];
  function fitForPrint() {
    undoPrintFit();
    const main = document.querySelector('main.content');
    if (!main) return;
    const box = getComputedStyle(main);
    const mainW = main.clientWidth - parseFloat(box.paddingLeft) - parseFloat(box.paddingRight);
    let items = Array.from(main.querySelectorAll('table, .katex-display')).filter(function (el) {
      return el.clientWidth > 0 && !el.parentElement.closest('table');
    }).map(function (el) {
      // Inside a list or a quote the column is narrower by the same indent.
      // The nearest box: an inline parent (bold, a link, the edit page's formula
      // chip) has clientWidth 0.
      let holder = el.parentElement;
      while (holder !== main && holder.clientWidth === 0) holder = holder.parentElement;
      const outer = holder === main ? mainW : holder.clientWidth;
      return { el: el, table: el.tagName === 'TABLE', style: el.getAttribute('style'),
        avail: Math.max(200, PRINT_COL_PX - Math.max(0, mainW - outer)) };
    });
    printFitted = items;
    items.forEach(function (it) {
      it.el.style.width = it.avail + 'px';
      it.el.style.maxWidth = 'none';
      it.el.style.fontSize = (it.table ? PRINT_FONT_PX * 0.9 : PRINT_FONT_PX) + 'px';
      if (!it.table) it.el.style.overflowX = 'auto';
    });
    const over = function (it) { it.need = it.el.scrollWidth; return it.need > it.avail + 1; };
    items = items.filter(over);
    items.forEach(function (it) {
      if (!it.table) return;
      it.el.classList.add('print-fit');
      it.el.querySelectorAll('th, td').forEach(function (c) {
        if (c.textContent.trim().length > 8) c.classList.add('print-long');
      });
    });
    items = items.filter(over);
    const small = items.filter(function (it) { return it.table && it.avail / it.need < PRINT_MIN_ZOOM; });
    small.forEach(function (it) {
      it.el.classList.add('print-break');
      it.el.style.width = it.avail / PRINT_MIN_ZOOM + 'px';
    });
    small.forEach(function (it) { it.need = Math.max(it.avail / PRINT_MIN_ZOOM, it.el.scrollWidth); });
    items.forEach(function (it) { it.zoom = it.avail / it.need; });
    printFitted.forEach(function (it) {
      restoreStyle(it);
      if (it.zoom) it.el.style.zoom = String(Math.floor(it.zoom * 1000) / 1000);
    });
  }
  function restoreStyle(it) {
    // The read matters: Chromium writes inline styles back to the attribute
    // lazily, and removing one not written yet leaves an empty style="".
    if (it.style === null) { if (it.el.getAttribute('style') !== null) it.el.removeAttribute('style'); }
    else it.el.setAttribute('style', it.style);
  }
  function undoPrintFit() {
    printFitted.forEach(function (it) {
      restoreStyle(it);
      it.el.classList.remove('print-fit', 'print-break');
      if (!it.el.className) it.el.removeAttribute('class');
      it.el.querySelectorAll('.print-long').forEach(function (c) {
        c.classList.remove('print-long');
        if (!c.className) c.removeAttribute('class');
      });
    });
    printFitted = [];
  }
  window.addEventListener('afterprint', undoPrintFit);
  // A link to a file beside the document has no address on paper: a PDF would
  // write it out in full, with the folders and the account name of whoever
  // printed it. While printing, a relative, // , file: or drive (C:) link is
  // plain text; every other address and the places in this document stay
  // links. The attributes go back in their order.
  let printPlain = [];
  function linkSurvivesPrint(href) {
    if (href.charAt(0) !== '#') {
      // The base only marks what had no scheme of its own; a one-letter scheme is a drive.
      let scheme = '';
      try { scheme = new URL(href, 'none://x/').protocol; } catch (e) { return false; }
      return scheme !== 'none:' && scheme !== 'file:' && scheme.length > 2;
    }
    if (href.length < 2) return false;
    let id = href.slice(1);
    if (id.toLowerCase() === 'top') return true;   // the browser's own, no id needed
    if (document.getElementById(id)) return true;
    try { id = decodeURIComponent(id); } catch (e) { return false; }
    return !!document.getElementById(id) || document.getElementsByName(id).length > 0;
  }
  function plainFileLinks() {
    restoreFileLinks();
    document.querySelectorAll('a, area').forEach(function (a) {
      const href = a.hasAttribute('href') ? a.getAttribute('href') : a.getAttribute('xlink:href');
      if (href === null || linkSurvivesPrint(href.trim())) return;
      printPlain.push({ el: a, attrs: Array.from(a.attributes) });
      a.removeAttribute('href');
      a.removeAttribute('xlink:href');
      a.setAttribute('data-print-text', '');
    });
  }
  function restoreFileLinks() {
    printPlain.forEach(function (it) {
      Array.from(it.el.attributes).forEach(function (n) { it.el.removeAttributeNode(n); });
      it.attrs.forEach(function (n) { it.el.setAttributeNodeNS(n); });
    });
    printPlain = [];
  }
  window.addEventListener('afterprint', restoreFileLinks);
  window.addEventListener('afterprint', function () {
    document.querySelectorAll('details[data-md2doc-print-opened]').forEach(function (d) {
      d.removeAttribute('open');
      d.removeAttribute('data-md2doc-print-opened');
    });
  });
  const readerState = {
    activeSectionId: null,
    query: '',
    results: [],
    selectedResultIndex: -1,
    activeHighlight: null,
    activeHighlights: [],
  };
  window.__readerState = readerState;

  const rawData = document.getElementById('reader-section-data');
  const sections = rawData ? JSON.parse(rawData.textContent || '[]') : [];
  // let, not const: edit mode's rerenderAll() swaps .content's innerHTML
  // wholesale after a commit (see lib/editor/client.js), which detaches every
  // node this was captured from. window.__md2docRebindReader() below
  // re-queries and reassigns this same binding so every closure in this IIFE
  // that reads headingNodes (readingLineHeading, …) sees the live nodes without
  // needing its own re-init call — they all close over this one variable, not a
  // copy of it. (The zoom/resize anchoring, captureScrollAnchor, does not read
  // it: it walks contentEl.children.)
  let headingNodes = Array.from(document.querySelectorAll('[data-reader-heading]'));
  const tocLinks = new Map(
    Array.from(document.querySelectorAll('.toc a[href^="#"]')).map((link) => [link.getAttribute('href').slice(1), link])
  );

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizeText(value) {
    return String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  }

  const breadcrumbEl = document.querySelector('[data-toc-breadcrumb]');
  const mobileBarTitle = document.getElementById('mobile-bar-title');
  if (mobileBarTitle && sections.length) mobileBarTitle.textContent = sections[0].title;
  const sectionIndexById = new Map(sections.map((section, i) => [section.id, i]));

  // Sticky breadcrumb: the ancestor chain (shallow→deep) of the active section.
  // For each decreasing depth, take the nearest preceding section, then append
  // the active section itself. The rows are still written into the breadcrumb
  // element, but CSS hides it (the TOC highlights the path); the useful output
  // today is the last link's title, which names the mobile bar.
  let breadcrumbId = null;
  function renderBreadcrumb(sectionId) {
    breadcrumbId = sectionId;
    if (!breadcrumbEl) return;
    if (!sectionIndexById.has(sectionId)) {
      breadcrumbEl.innerHTML = '';
      return;
    }
    const idx = sectionIndexById.get(sectionId);
    const chain = [];
    let need = sections[idx].depth;
    for (let i = idx; i >= 0 && need >= 1; i--) {
      if (sections[i].depth <= need) {
        chain.unshift(sections[i]);
        need = sections[i].depth - 1;
      }
    }
    if (!chain.length) {
      breadcrumbEl.innerHTML = '';
      return;
    }
    const minDepth = chain[0].depth;
    if (mobileBarTitle) mobileBarTitle.textContent = chain[chain.length - 1].title;
    breadcrumbEl.innerHTML = chain
      .map((section, i) => {
        const indent = (section.depth - minDepth) * 10;
        const cls = i === chain.length - 1 ? ' class="breadcrumb-current" aria-current="location"' : '';
        const title = escapeHtml(section.title);
        return '<a href="#' + section.id + '"' + cls + ' title="' + title +
          '" style="padding-left:' + indent + 'px">' + title + '</a>';
      })
      .join('');
  }

  // v3.38.0: what the reader opened or closed with a row's chevron, by the
  // href of the row's link (so it survives the edit page's outline refresh,
  // which replaces the list). The accordion below never closes a branch the
  // reader opened (nor the branches holding it), and never reopens an
  // active-path branch the reader closed until the reading moves into
  // another section. Collapse all forgets both.
  const tocManualOpen = new Set();
  const tocManualClosed = new Set();
  // A parent row (.toc-row: chevron + link) sits just before its <details>.
  const tocRowOf = (details) => {
    const row = details && details.previousElementSibling;
    return row && row.classList.contains('toc-row') ? row : null;
  };
  const tocKey = (details) => {
    const row = tocRowOf(details);
    const a = row && row.querySelector(':scope > a[href]');
    return a ? a.getAttribute('href') : '';
  };
  // The branch a TOC link opens: its own when it heads one, else the one
  // holding it.
  const tocBranchOf = (link) => {
    const row = link && link.parentElement;
    const own = row && row.classList.contains('toc-row') ? row.nextElementSibling : null;
    return own && own.tagName === 'DETAILS' ? own : (link ? link.closest('details') : null);
  };

  function expandTocAncestors(link) {
    let node = tocBranchOf(link);
    while (node) {
      if (!tocManualClosed.has(tocKey(node))) node.open = true;
      node = node.parentElement && node.parentElement.closest('details');
    }
  }

  function ensureTocLinkVisible(link) {
    if (!link) return;
    const scroller = document.querySelector('.toc > .toc-list');
    if (!scroller) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const linkRect = link.getBoundingClientRect();
    // Keep the active row at about 40% of the TOC box instead of nudging it
    // back to an edge: the highlight stays mid-box, never at 0% or 95%.
    const target = scroller.scrollTop + (linkRect.top - scrollerRect.top) - scroller.clientHeight * 0.4;
    if (Math.abs(target - scroller.scrollTop) <= 2) return;
    const out = linkRect.bottom < scrollerRect.top || linkRect.top > scrollerRect.bottom;
    const calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    scroller.scrollTo({ top: target, behavior: out || calm ? 'auto' : 'smooth' });
  }

  // Accordion: only the active row's ancestor path stays open.
  function collapseOtherTocDetails(link) {
    const keep = new Set();
    for (let node = tocBranchOf(link); node; node = node.parentElement && node.parentElement.closest('details')) {
      keep.add(node);
    }
    Array.from(document.querySelectorAll('.toc-list details[open]')).forEach((node) => {
      if (!tocManualOpen.has(tocKey(node))) return;
      for (let up = node; up; up = up.parentElement && up.parentElement.closest('details')) keep.add(up);
    });
    Array.from(document.querySelectorAll('.toc-list details[open]')).forEach((node) => {
      if (!keep.has(node)) node.open = false;
    });
  }

  let observerFrozen = false;

  function syncActiveHeading(sectionId, options) {
    if (!sectionId || readerState.activeSectionId === sectionId) {
      return;
    }
    const freezeSidebar = options && options.freezeSidebar === true;
    const previous = tocLinks.get(readerState.activeSectionId);
    if (previous) {
      previous.classList.remove('is-active');
      previous.removeAttribute('aria-current');
    }
    readerState.activeSectionId = sectionId;
    renderBreadcrumb(sectionId);
    const next = tocLinks.get(sectionId);
    if (next) {
      next.classList.add('is-active');
      // v3.38.1: the row's colour, weight and background say "you are here";
      // aria-current says it to a screen reader or an AI agent reading the DOM.
      next.setAttribute('aria-current', 'location');
      if (!freezeSidebar) {
        tocManualClosed.clear();
        expandTocAncestors(next);
        collapseOtherTocDetails(next);
        ensureTocLinkVisible(next);
      }
    }
  }

  // The reading line: the last heading that has a TOC row and sits at or
  // above 35% of the viewport height (the first such heading when none has
  // reached the line yet). Headings without a TOC row (a lone H1 is flattened
  // away) are skipped, so the highlight never lands on a row that is not there.
  // A TOC click lands the clicked heading at the top of the page; when its
  // section is shorter than the gap down to the line, the next heading is
  // already above the line and would steal the highlight from the row that was
  // just clicked. The clicked heading stays the answer for as long as it is
  // still between the page top and the line, and the first scroll that moves
  // it out of that band hands tracking back to the line. The last sections of
  // a document can be too short to ever reach the line: at the bottom of the
  // page a clicked heading anywhere on screen keeps its row lit. Only a click
  // pins, so a plain scroll to the bottom still follows the line.
  let pinnedHeadingId = null;
  function readingLineHeading() {
    const line = window.innerHeight * 0.35;
    if (pinnedHeadingId) {
      const pinned = document.getElementById(pinnedHeadingId);
      const top = pinned ? pinned.getBoundingClientRect().top : Infinity;
      const atBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
      if (pinned && tocLinks.has(pinned.id) && top >= -40 && (top <= line || (atBottom && top < window.innerHeight))) return pinned;
      pinnedHeadingId = null;
    }
    let first = null;
    let candidate = null;
    for (const node of headingNodes) {
      if (!tocLinks.has(node.id)) continue;
      if (!first) first = node;
      if (node.getBoundingClientRect().top <= line) {
        candidate = node;
      } else {
        break;
      }
    }
    return candidate || first;
  }

  // One scroll listener, installed once, throttled to one pass per animation
  // frame. bindHeadingObserver keeps its name because
  // window.__md2docRebindReader calls it after an edit-mode re-render; it only
  // runs a pass now, since headingNodes is read live on every pass.
  // A lone H1 has no TOC row, so the highlight skips it; the bar still names
  // the document while that H1 is on screen, as it always has, and names the
  // active section once the H1 has scrolled off.
  function syncReadingTitle(node) {
    const first = sections[0] ? document.getElementById(sections[0].id) : null;
    const onScreen = first && first !== node && !tocLinks.has(first.id) && first.getBoundingClientRect().top >= 0;
    const titleId = onScreen ? first.id : node.id;
    if (titleId !== breadcrumbId) renderBreadcrumb(titleId);
  }
  let readingLinePending = false;
  function readingLinePass() {
    readingLinePending = false;
    if (observerFrozen) return;
    const node = readingLineHeading();
    if (!node) return;
    syncActiveHeading(node.id);
    syncReadingTitle(node);
    scheduleTocRail();
  }
  // Scrolls are not the only thing that moves a heading across the line: a
  // height-only window resize moves the line itself (and reflows nothing, so
  // no scroll follows), and a column resize reflows the text under it.
  function scheduleReadingLinePass() {
    if (readingLinePending) return;
    readingLinePending = true;
    requestAnimationFrame(readingLinePass);
  }
  window.addEventListener('scroll', scheduleReadingLinePass, { passive: true });
  window.addEventListener('resize', scheduleReadingLinePass);
  // Ends the freeze a selected search result put on the highlight. The freeze
  // also kept the TOC from opening the hit's path, and the next pass may find
  // the same section (the reader is still inside the hit's section), which
  // syncActiveHeading skips as no change: so the next frame re-syncs the row
  // itself, opening its path and centring it.
  function endSearchFreeze() {
    observerFrozen = false;
    requestAnimationFrame(resyncTocToScroll);
  }
  // A TOC click is the reader leaving a search hit: it also ends the freeze,
  // so the clicked row lights.
  document.addEventListener('click', (event) => {
    const link = event.target && event.target.closest && event.target.closest('.toc a[href^="#"]');
    if (!link) return;
    pinnedHeadingId = link.getAttribute('href').slice(1);
    endSearchFreeze();
  });
  // So does a scroll of the page by hand (R6b, R17): a wheel, a touch drag or
  // a scroll key. Inside the sidebar (the results list, the TOC) or the
  // lightbox the same gestures work that control, and keep the freeze; so do
  // a sideways wheel (a wide table's swipe), ctrl+wheel (zoom) and a key typed
  // into a field. A programmatic scroll (the result jump itself) fires none of
  // these events.
  const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' ', 'Spacebar']);
  const unfreezeOnUserScroll = (event) => {
    if (!observerFrozen) return;
    const target = event.target;
    if (event.type === 'wheel' && (event.deltaY === 0 || event.ctrlKey)) return;
    if (event.type === 'keydown') {
      if (!SCROLL_KEYS.has(event.key) || lightboxIsOpen()) return;
      if (target instanceof Element && (target.closest('input, textarea, select') || target.isContentEditable)) return;
    }
    if (target instanceof Element && target.closest('.reader-sidebar, .lightbox')) return;
    endSearchFreeze();
  };
  window.addEventListener('wheel', unfreezeOnUserScroll, { passive: true });
  window.addEventListener('touchmove', unfreezeOnUserScroll, { passive: true });
  window.addEventListener('keydown', unfreezeOnUserScroll);
  function bindHeadingObserver() {
    readingLinePass();
  }

  // ── Collapsed rail (v3.19.0, issue 92) ───────────────────────────────────
  // One mark per top-level TOC row, a tick per level-2 row and a band for the
  // viewport, placed at the heading's document top over scrollHeight. The
  // active section is the reader's own: the top-level row that holds
  // .toc a.is-active, which readingLineHeading() and a click's pin already
  // decided. Computing a second answer here showed a clicked section's
  // successor as active when several headings share one screen. A mark
  // clicks its TOC row, so the reader's pin applies to it too.
  const tocRailEl = document.querySelector('[data-toc-rail]');
  const tocRailTrack = tocRailEl && tocRailEl.querySelector('.toc-rail-track');
  const tocRailBand = tocRailEl && tocRailEl.querySelector('.toc-rail-band');
  const railSecs = [];
  const railSubs = [];
  function railLinkOf(li) {
    return li.querySelector(':scope > a[href^="#"], :scope > .toc-row > a[href^="#"]');
  }
  // A function since the edit page's live outline (__md2docRefreshToc below)
  // rebuilds the rail from a new TOC; the reader page runs it once.
  function buildTocRail() {
    if (!tocRailTrack) return;
    railSecs.length = 0;
    railSubs.length = 0;
    Array.from(tocRailTrack.querySelectorAll('.toc-rail-mark, .toc-rail-sub')).forEach((el) => el.remove());
    Array.from(document.querySelectorAll('.toc > .toc-list > .toc-item')).forEach((li) => {
      const a = railLinkOf(li);
      if (!a) return;
      railSecs.push({ li: li, a: a, id: a.getAttribute('href').slice(1) });
      Array.from(li.querySelectorAll(':scope > details > .toc-list > .toc-item')).forEach((subLi) => {
        const subA = railLinkOf(subLi);
        if (subA) railSubs.push({ li: subLi, a: subA, id: subA.getAttribute('href').slice(1) });
      });
    });
    railSubs.forEach((sub) => {
      sub.el = document.createElement('span');
      sub.el.className = 'toc-rail-sub';
      tocRailTrack.appendChild(sub.el);
    });
    railSecs.forEach((sec, i) => {
      const mark = document.createElement('button');
      mark.type = 'button';
      mark.className = 'toc-rail-mark';
      mark.setAttribute('data-rail-index', String(i));
      const title = (sec.a.textContent || '').trim();
      mark.setAttribute('aria-label', title);
      const label = document.createElement('span');
      label.className = 'toc-rail-label';
      label.textContent = title;
      mark.appendChild(label);
      mark.addEventListener('click', () => { sec.a.click(); });
      tocRailTrack.appendChild(mark);
      sec.mark = mark;
    });
  }
  buildTocRail();
  function railFraction(id, height) {
    const node = document.getElementById(id);
    if (!node) return 0;
    return Math.min(1, Math.max(0, (node.getBoundingClientRect().top + window.scrollY) / height));
  }
  let tocRailPending = false;
  function updateTocRail() {
    tocRailPending = false;
    if (!railSecs.length || !document.body.hasAttribute('data-toc-collapsed')) return;
    const height = document.documentElement.scrollHeight || 1;
    const viewTop = window.scrollY / height;
    const viewBottom = Math.min(1, (window.scrollY + window.innerHeight) / height);
    const active = document.querySelector('.toc a.is-active');
    const holds = (entry) => !!active && (entry.a === active || entry.li.contains(active));
    // Every heading is read before any mark is written (v3.20.1): a write
    // between two reads made each read lay the page out again, which on a
    // large document cost 229ms in the frame the rail appeared, and the same
    // again on every scroll while collapsed.
    const secF = railSecs.map((sec) => railFraction(sec.id, height));
    const subF = railSubs.map((sub) => railFraction(sub.id, height));
    railSecs.forEach((sec, i) => {
      const f = secF[i];
      const on = holds(sec);
      sec.mark.style.top = (f * 100).toFixed(3) + '%';
      sec.mark.classList.toggle('on', on);
      sec.mark.classList.toggle('vis', !on && f >= viewTop && f <= viewBottom);
    });
    railSubs.forEach((sub, i) => {
      sub.el.style.top = (subF[i] * 100).toFixed(3) + '%';
      sub.el.classList.toggle('on', holds(sub));
    });
    if (tocRailBand) {
      tocRailBand.style.top = (viewTop * 100).toFixed(3) + '%';
      tocRailBand.style.height = (Math.max(0, viewBottom - viewTop) * 100).toFixed(3) + '%';
    }
  }
  function scheduleTocRail() {
    if (tocRailPending || !railSecs.length) return;
    tocRailPending = true;
    requestAnimationFrame(updateTocRail);
  }
  window.addEventListener('scroll', scheduleTocRail, { passive: true });
  window.addEventListener('resize', scheduleTocRail);

  // Paint the breadcrumb immediately so the header is populated before the
  // first reading-line pass runs, then run that pass once on load.
  if (sections[0]) {
    renderBreadcrumb(sections[0].id);
  }
  bindHeadingObserver();

  // Edit mode only: re-init hook, sibling to window.__md2docInitDiagrams
  // (defined in diagramInitHookScript above for edit-mode pages), called
  // from lib/editor/client.js's rerenderAll() right after it swaps
  // .content's innerHTML on a commit. Re-queries the heading nodes that
  // just got replaced and runs one reading-line pass over them, so
  // TOC highlighting / breadcrumb tracking / the zoom-resize scroll anchor
  // (all of which read the headingNodes binding above) keep working
  // against live nodes instead of silently going dead after the first edit.
  // Defined unconditionally (this script runs on every page, not just edit
  // mode) but never invoked outside the edit-mode client — non-edit pages'
  // on-load behavior is unchanged since nothing here calls it automatically.
  window.__md2docRebindReader = function () {
    // Always re-queries the whole document, matching the initial-load query
    // above — heading nodes only ever live inside .content, but scoping this
    // to a passed-in root would just be an equivalent, more fragile way of
    // saying the same thing.
    headingNodes = Array.from(document.querySelectorAll('[data-reader-heading]'));
    bindHeadingObserver();
  };

  // Edit mode only: the live outline. lib/editor/client.js calls this after a
  // render lands, with the TOC list and the search sections that render made
  // (renderMarkdown's toc). The list is swapped in place: the rows that were
  // open stay open, the list keeps its scroll, and the active row, the search
  // index, the breadcrumb and the collapsed rail are rebuilt from it. The
  // listeners above are delegated or read tocLinks / sections live, so none
  // needs binding again. Never called on the reader page.
  window.__md2docRefreshToc = function (data) {
    if (!data || !Array.isArray(data.sections)) return;
    sections.length = 0;
    data.sections.forEach((section) => sections.push(section));
    sectionIndexById.clear();
    sections.forEach((section, i) => sectionIndexById.set(section.id, i));
    const nav = document.querySelector('.toc[data-reader-toc]');
    if (nav) {
      const oldList = nav.querySelector(':scope > .toc-list');
      const listScroll = oldList ? oldList.scrollTop : 0;
      const openByHref = new Map();
      if (oldList) {
        Array.from(oldList.querySelectorAll('details')).forEach((node) => {
          const key = tocKey(node);
          if (key) openByHref.set(key, node.open);
        });
      }
      const holder = document.createElement('div');
      holder.innerHTML = data.html || '';
      const newList = holder.querySelector('.toc-list');
      if (oldList) oldList.remove();
      if (newList) {
        Array.from(newList.querySelectorAll('details')).forEach((node) => {
          const key = tocKey(node);
          if (key && openByHref.has(key)) node.open = openByHref.get(key);
        });
        nav.appendChild(newList);
        newList.scrollTop = listScroll;
        syncTocTwisties();
      }
      nav.toggleAttribute('data-toc-chapters', !!data.chapters);
      // No heading, no sidebar, as the page opens (editModeLayoutCss).
      document.body.toggleAttribute('data-toc-empty', !newList);
    }
    tocLinks.clear();
    Array.from(document.querySelectorAll('.toc a[href^="#"]')).forEach((link) => {
      tocLinks.set(link.getAttribute('href').slice(1), link);
    });
    if (pinnedHeadingId && !tocLinks.has(pinnedHeadingId)) pinnedHeadingId = null;
    buildTocRail();
    headingNodes = Array.from(document.querySelectorAll('[data-reader-heading]'));
    const wasActive = readerState.activeSectionId;
    readerState.activeSectionId = null;
    breadcrumbId = null;
    if (wasActive && tocLinks.has(wasActive)) syncActiveHeading(wasActive, { freezeSidebar: true });
    readingLinePass();
    if (!readerState.activeSectionId && sections[0]) renderBreadcrumb(sections[0].id);
    scheduleTocRail();
  };

  // v3.38.0: a parent row's chevron (.toc-twisty) opens and closes its
  // branch without following the link; its aria-expanded follows the
  // <details> whatever opened it (this button, Expand / Collapse all, the
  // accordion, an outline refresh on the edit page). 'toggle' does not
  // bubble, hence the capture listener; syncTocTwisties covers a list put
  // in place with its state already set.
  function syncTocTwisty(details) {
    const row = tocRowOf(details);
    const btn = row && row.querySelector(':scope > .toc-twisty');
    if (btn) btn.setAttribute('aria-expanded', details.open ? 'true' : 'false');
  }
  function syncTocTwisties() {
    Array.from(document.querySelectorAll('.toc details')).forEach(syncTocTwisty);
  }
  document.addEventListener('toggle', (e) => {
    const d = e.target;
    if (d && d.tagName === 'DETAILS' && d.closest && d.closest('.toc')) syncTocTwisty(d);
  }, true);
  document.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('.toc-twisty') : null;
    if (!btn) return;
    e.preventDefault();
    const d = btn.parentElement && btn.parentElement.nextElementSibling;
    if (!d || d.tagName !== 'DETAILS') return;
    d.open = !d.open;
    const key = tocKey(d);
    if (d.open) { tocManualOpen.add(key); tocManualClosed.delete(key); }
    else {
      tocManualOpen.delete(key);
      const active = tocLinks.get(readerState.activeSectionId);
      if (active && d.parentElement.contains(active)) tocManualClosed.add(key);
    }
    syncTocTwisty(d);
  });
  syncTocTwisties();

  const allTocDetails = () => Array.from(document.querySelectorAll('.toc details'));
  const expandAllBtn = document.getElementById('toc-expand-all');
  if (expandAllBtn) {
    expandAllBtn.addEventListener('click', () => {
      allTocDetails().forEach((node) => { node.open = true; });
    });
  }
  const collapseAllBtn = document.getElementById('toc-collapse-all');
  if (collapseAllBtn) {
    collapseAllBtn.addEventListener('click', () => {
      tocManualOpen.clear();
      tocManualClosed.clear();
      allTocDetails().forEach((node) => { node.open = false; });
      const activeLink = tocLinks.get(readerState.activeSectionId);
      expandTocAncestors(activeLink);
    });
  }

  function readTocCollapsed() {
    try { return localStorage.getItem('md2doc.toc.collapsed') === '1'; }
    catch (_) { return false; }
  }
  function writeTocCollapsed(v) {
    try { localStorage.setItem('md2doc.toc.collapsed', v ? '1' : '0'); }
    catch (_) { /* private mode / quota — ignore */ }
  }
  // The sidebar toggle animates both ways (v3.19.0, issue 92). Collapse: the
  // "closing" mark narrows the panel and fades its content, then the
  // collapsed state lands and the rail fades in ("railin"). Expand: the
  // collapsed state goes at once under the "opening" mark, which widens the
  // panel and fades the content in. Only these marks carry animations (see
  // the desktop sidebar CSS), so a page that loads collapsed, a splitter drag
  // and reduced motion all switch at once. Since v3.20.1 either mark moves
  // the layout to its final width at once and the slide is painted (clip-path
  // and transform), so the reading column is laid out once per toggle.
  const tocCollapseBtn = document.getElementById('toc-collapse-toggle');
  const tocSidebarEl = document.querySelector('.reader-sidebar');
  function setTocCollapsed(collapsed) {
    document.body.toggleAttribute('data-toc-collapsed', collapsed);
    if (tocCollapseBtn) {
      tocCollapseBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      tocCollapseBtn.setAttribute('aria-label', collapsed ? '展開目錄' : '收合目錄');
    }
    scheduleTocRail();
  }
  if (readTocCollapsed()) {
    setTocCollapsed(true);
  }
  let tocAnimTimer = 0;
  // While "closing" or "opening" is set, the column observers further down
  // keep only what has to land in the frame of the one reflow (the scroll
  // anchor) and leave the rest (the rail, the reading line, the diagram
  // readability floor) here, run once when the mark ends: work started from
  // those observers mid-slide would be one more layout inside the animation.
  let tocSettleJobs = [];
  function tocAnimating() {
    const anim = tocSidebarEl ? tocSidebarEl.getAttribute('data-toc-anim') : null;
    return anim === 'closing' || anim === 'opening';
  }
  function afterTocAnim(fn) {
    if (tocSettleJobs.indexOf(fn) < 0) tocSettleJobs.push(fn);
  }
  function settleTocAnim() {
    const jobs = tocSettleJobs;
    tocSettleJobs = [];
    jobs.forEach((fn) => { fn(); });
  }
  // The toggle's one column reflow (v3.20.1). The mark has just moved the
  // layout to its final width; this lays it out once, holds the reading
  // position (before anything is picked, because holding it scrolls), and
  // then slides the blocks now on screen from where the column was, in step
  // with the sidebar's clip. Only those blocks move: off screen nothing is
  // seen, and an animated transform on the whole column would make Chromium
  // paint all of it (measured: +50-100ms in that frame on a large spec).
  let tocSlides = [];
  function dropTocSlides(cancel) {
    tocSlides.forEach((slide) => {
      if (cancel) slide.cancel();
      if (slide.effect && slide.effect.target) slide.effect.target.style.willChange = '';
    });
    tocSlides = [];
  }
  function slideColumn(oldLeft) {
    if (!contentEl) return;
    lastAnchorColW = anchorColWidth();
    holdScrollAnchor();
    afterTocAnim(scheduleReadingLinePass);
    afterTocAnim(scheduleTocRail);
    const dx = oldLeft - contentEl.getBoundingClientRect().left;
    if (Math.abs(dx) < 0.5 || typeof contentEl.animate !== 'function') return;
    const kids = contentEl.children;
    const view = window.innerHeight;
    const rendered = (el) => el.getClientRects().length > 0;
    // Block bottoms are monotonic in document order: find the first block
    // whose bottom is below the viewport top, skipping box-less children
    // (a WaveDrom fence's script) as the scroll anchor's search does.
    let lo = 0;
    let hi = kids.length - 1;
    let first = kids.length;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      let probe = mid;
      while (probe <= hi && !rendered(kids[probe])) probe++;
      if (probe > hi) {
        hi = mid - 1;
      } else if (kids[probe].getBoundingClientRect().bottom > 0) {
        first = probe;
        hi = mid - 1;
      } else {
        lo = probe + 1;
      }
    }
    for (let i = first; i < kids.length; i++) {
      const el = kids[i];
      if (!rendered(el)) continue;
      if (el.getBoundingClientRect().top >= view) break;
      // Created paused at their first keyframe: they start with the
      // sidebar's own animations when the hold lifts (releaseTocAnim).
      const slide = el.animate([{ transform: 'translateX(' + dx + 'px)' }, { transform: 'translateX(0px)' }],
        { duration: 240, easing: 'cubic-bezier(.2, .7, .2, 1)' });
      slide.pause();
      // Its layer is made now, in the frame that already pays for the
      // reflow, rather than in the frame the slide starts (measured on a
      // 22k-element page: the first moving frame came one frame sooner).
      el.style.willChange = 'transform';
      tocSlides.push(slide);
    }
  }
  // The hold lifts in the first frame after the click's: the reflow has been
  // drawn, so the slide's clock starts here, and the marks end when its
  // animations have stopped running (see the settle below).
  let tocHoldFrame = 0;
  let tocAnimSeq = 0;
  function releaseTocAnim(collapse) {
    tocHoldFrame = 0;
    tocSidebarEl.removeAttribute('data-toc-hold');
    // Started together by play(), the sidebar's CSS animations and the
    // column's slides share one pending start, which the browser resolves
    // when their first frame is actually drawn. Left to the play-state
    // change alone, the toggle's started a frame ahead of the rest; a start
    // time set here by hand counted a slow first frame against the slide.
    const anims = tocSlides.concat(typeof tocSidebarEl.getAnimations === 'function'
      ? tocSidebarEl.getAnimations({ subtree: true }) : []);
    anims.forEach((a) => { a.play(); });
    const seq = ++tocAnimSeq;
    const settle = () => {
      if (seq !== tocAnimSeq) return;
      tocAnimSeq++;
      clearTimeout(tocAnimTimer);
      dropTocSlides(false);
      if (collapse) {
        setTocCollapsed(true);
        writeTocCollapsed(true);
        tocSidebarEl.setAttribute('data-toc-anim', 'railin');
        settleTocAnim();
        tocAnimTimer = setTimeout(() => { tocSidebarEl.removeAttribute('data-toc-anim'); }, 220);
      } else {
        tocSidebarEl.removeAttribute('data-toc-anim');
        settleTocAnim();
      }
    };
    // The settle (the collapsed state, the rail, the deferred jobs: a style
    // recalc and a forced layout of the whole document) waits until no
    // animation of the slide is running any more, checked once a frame, and
    // runs after that frame is drawn. A fixed timer from here could fire
    // before the slide's last frame, because the slide starts a frame after
    // this call, and a frame that long is a skipped frame in the middle of the
    // motion. The list is read again each frame (WebKit can replace a CSS
    // animation object once it is played), and the timer stays as a fallback.
    if (!anims.length) {
      tocAnimTimer = setTimeout(settle, collapse ? 250 : 320);
      return;
    }
    tocAnimTimer = setTimeout(settle, 1000);
    const running = (a) => a.playState === 'running' || a.playState === 'pending' || a.pending;
    const watch = () => {
      if (seq !== tocAnimSeq) return;
      if (tocSlides.some(running) || tocSidebarEl.getAnimations({ subtree: true }).some(running)) {
        requestAnimationFrame(watch);
      } else {
        setTimeout(settle, 0);
      }
    };
    requestAnimationFrame(watch);
  }
  // A click, a scroll or a resize during the slide lands the toggle at once
  // in the state it was heading for: the slid blocks are the ones that were
  // on screen at the click, so a scroll would bring unslid ones in beside
  // them, and a resize moves the place they are sliding to.
  function finishTocAnim() {
    const anim = tocSidebarEl ? tocSidebarEl.getAttribute('data-toc-anim') : null;
    if (anim !== 'closing' && anim !== 'opening') return;
    clearTimeout(tocAnimTimer);
    cancelAnimationFrame(tocHoldFrame);
    tocHoldFrame = 0;
    tocAnimSeq++;
    dropTocSlides(true);
    tocSidebarEl.removeAttribute('data-toc-hold');
    tocSidebarEl.removeAttribute('data-toc-anim');
    if (anim === 'closing') {
      setTocCollapsed(true);
      writeTocCollapsed(true);
    }
    settleTocAnim();
  }
  let tocAnimScrollY = 0;
  window.addEventListener('scroll', () => {
    if (!tocAnimating()) return;
    // The anchor's own corrections (suppressAnchorCapture is up while they
    // run) are not the reader scrolling.
    if (suppressAnchorCapture) { tocAnimScrollY = window.scrollY; return; }
    if (Math.abs(window.scrollY - tocAnimScrollY) > 1) finishTocAnim();
  }, { passive: true });
  window.addEventListener('resize', () => { if (tocAnimating()) finishTocAnim(); });
  function toggleTocCollapsed() {
    const anim = tocSidebarEl ? tocSidebarEl.getAttribute('data-toc-anim') : null;
    if (anim === 'closing' || anim === 'opening') {
      finishTocAnim();
      return;
    }
    clearTimeout(tocAnimTimer);
    const collapse = !document.body.hasAttribute('data-toc-collapsed');
    const calm = !tocSidebarEl || window.innerWidth <= 1080 ||
      (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (tocSidebarEl) tocSidebarEl.removeAttribute('data-toc-anim');
    if (calm) {
      setTocCollapsed(collapse);
      writeTocCollapsed(collapse);
      return;
    }
    const colLeft = contentEl ? contentEl.getBoundingClientRect().left : 0;
    dropTocSlides(true);
    tocSidebarEl.setAttribute('data-toc-hold', '');
    if (collapse) {
      tocSidebarEl.setAttribute('data-toc-anim', 'closing');
    } else {
      tocSidebarEl.setAttribute('data-toc-anim', 'opening');
      setTocCollapsed(false);
      writeTocCollapsed(false);
    }
    slideColumn(colLeft);
    tocAnimScrollY = window.scrollY;
    tocHoldFrame = requestAnimationFrame(() => { releaseTocAnim(collapse); });
  }
  if (tocCollapseBtn) {
    tocCollapseBtn.addEventListener('click', toggleTocCollapsed);
  }

  const SKIP_SELECTOR = 'svg, .mermaid, .graphviz, script, style';
  // v3.17.3 C11: a Markdown-native inline svg is read (its text is in the
  // search index); a diagram's own svg (mermaid, graphviz, draw.io, WaveDrom,
  // a formula) is not. Inside a native svg every text node is walked, the
  // ones in its title and desc elements too: the index holds those as well
  // (the paragraph's text tokens between the html tags), so a query that
  // finds the section can find them here.
  function isNativeSvg(el) {
    return el.matches('svg') && !el.closest('.mermaid, .graphviz, .drawio, .katex, .code-block, [class*="wave"], [id^="WaveDrom"]');
  }

  function buildSnippet(section, query) {
    const haystack = section.searchText || section.title || '';
    const lower = haystack.toLowerCase();
    const index = lower.indexOf(query);
    if (index === -1) {
      return { text: haystack.slice(0, 80), matchStart: -1, matchLength: 0 };
    }
    const start = Math.max(0, index - 25);
    const end = Math.min(haystack.length, index + query.length + 45);
    let text = haystack.slice(start, end);
    let matchStart = index - start;
    if (start > 0) { text = '…' + text; matchStart += 1; }
    if (end < haystack.length) text += '…';
    return { text, matchStart, matchLength: query.length };
  }

  function renderSnippetHtml(snippet) {
    if (!snippet) return '';
    if (snippet.matchStart < 0) return escapeHtml(snippet.text);
    const before = snippet.text.slice(0, snippet.matchStart);
    const hit = snippet.text.slice(snippet.matchStart, snippet.matchStart + snippet.matchLength);
    const after = snippet.text.slice(snippet.matchStart + snippet.matchLength);
    return escapeHtml(before) + '<mark>' + escapeHtml(hit) + '</mark>' + escapeHtml(after);
  }

  function clearMatchedTocState() {
    tocLinks.forEach((link) => link.classList.remove('is-match'));
  }

  function applyMatchedTocState() {
    const matched = new Set(readerState.results.map((result) => result.id));
    tocLinks.forEach((link, id) => {
      link.classList.toggle('is-match', matched.has(id));
    });
  }

  // A hit that crosses inline markup is several marks (see
  // highlightFirstOccurrence); each is unwrapped and its own parent normalised,
  // which rejoins the text it was cut from, so main.content is byte-identical.
  // A math mark wraps a whole formula and cut nothing, so it is only unwrapped.
  function clearSelectedHighlight() {
    const marks = readerState.activeHighlights.length
      ? readerState.activeHighlights
      : (readerState.activeHighlight ? [readerState.activeHighlight] : []);
    marks.forEach((mark) => {
      if (mark.namespaceURI === 'http://www.w3.org/2000/svg') { mark.classList.remove('svg-hit'); if (!mark.getAttribute('class')) mark.removeAttribute('class'); return; }
      const parent = mark.parentNode;
      if (!parent) return;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      if (!mark.classList.contains('search-hit-math')) parent.normalize();
    });
    readerState.activeHighlights = [];
    readerState.activeHighlight = null;
  }

  function updateSearchStatus() {
    const status = document.getElementById('search-result-count');
    const prevBtn = document.getElementById('search-prev');
    const nextBtn = document.getElementById('search-next');
    if (status) {
      if (!readerState.query) {
        status.textContent = '';
      } else if (!readerState.results.length) {
        status.textContent = '0';
      } else {
        status.textContent = readerState.selectedResultIndex >= 0
          ? (readerState.selectedResultIndex + 1) + '/' + readerState.results.length
          : String(readerState.results.length);
      }
    }
    const hasResults = readerState.results.length > 0;
    if (prevBtn) prevBtn.disabled = !hasResults;
    if (nextBtn) nextBtn.disabled = !hasResults;
  }

  function renderSearchResults() {
    const panel = document.getElementById('search-results');
    const list = document.getElementById('search-results-list');
    if (!panel || !list) return;
    if (!readerState.query) {
      panel.hidden = true;
      list.innerHTML = '';
      return;
    }
    if (!readerState.results.length) {
      panel.hidden = false;
      list.innerHTML = '<p class="search-empty">沒有符合的章節。</p>';
      return;
    }
    panel.hidden = false;
    list.innerHTML = readerState.results.map((result, index) => (
      '<button class="search-result-item' + (index === readerState.selectedResultIndex ? ' is-active" aria-current="true' : '') + '" data-result-index="' + index + '" type="button">'
      + '<span class="search-result-title">' + escapeHtml(result.title) + '</span>'
      + '<span class="search-result-snippet">' + renderSnippetHtml(result.snippet) + '</span>'
      + '</button>'
    )).join('');
  }

  // On the edit page every block sits in a .ed-block wrapper, so the heading's
  // siblings are wrappers: the section ends at the next wrapper that is, or
  // directly holds, a heading of the same or a shallower depth. In the reader
  // the unit is the heading itself and the walk is the one it always was.
  // v3.15.0 R76: except for a heading nested in another block (a blockquote's
  // heading in the reader): the section index lists the text after that
  // block under the heading, so the unit is the top-level block that holds
  // it, and the walk (whose container is that block's parent) reaches the
  // text after the quote. Headings are still found only as top-level
  // siblings in the reader, so a quoted heading still ends no section.
  function topLevelBlockOf(node) {
    const root = node.closest('.content');
    if (!root) return node;
    let n = node;
    while (n.parentElement && n.parentElement !== root) n = n.parentElement;
    return n.parentElement === root ? n : node;
  }
  function sectionBoundary(sectionId) {
    const start = document.getElementById(sectionId);
    if (!start) return null;
    const startDepth = Number(start.getAttribute('data-reader-depth') || '1');
    const wrapper = start.closest('.ed-block');
    const unit = wrapper || topLevelBlockOf(start);
    let end = null;
    let node = unit.nextElementSibling;
    while (node) {
      let heading = null;
      if (node.matches && node.matches('[data-reader-heading]')) heading = node;
      else if (wrapper && node.querySelector) heading = node.querySelector(':scope > [data-reader-heading]');
      if (heading) {
        const depth = Number(heading.getAttribute('data-reader-depth') || '1');
        if (depth <= startDepth) {
          end = heading;
          break;
        }
      }
      node = node.nextElementSibling;
    }
    return { start, end, container: unit.parentNode };
  }

  // A whitespace-only text node is the real space between words when it sits in
  // an inline element or between two inline siblings ("**bold** *italic*").
  // Between blocks (and inside list / table structure) it is markup layout:
  // block boundaries get a virtual space instead, and a mark must never land
  // there (a mark as a direct child of a ul or tr).
  const INLINE_SELECTOR = 'a, abbr, b, bdi, bdo, cite, code, data, del, dfn, em, i, img, ins, kbd, mark, q, s, samp, small, span, strong, sub, sup, time, u, var';
  function isInlineSibling(node) {
    if (!node) return false;
    if (node.nodeType === Node.TEXT_NODE) return !!node.nodeValue.trim();
    return node.nodeType === Node.ELEMENT_NODE && node.matches(INLINE_SELECTOR);
  }
  function isInlineSpace(node) {
    const parent = node.parentElement;
    if (!parent) return false;
    if (parent.matches(INLINE_SELECTOR)) return true;
    return isInlineSibling(node.previousSibling) && isInlineSibling(node.nextSibling);
  }

  // The section's text as one string, read the way the search index reads it
  // (renderer side, sectionInlineText): whitespace runs fold to one space and
  // letters to lower case, as normalizeText folds the query; a br element is a
  // space; a formula (.katex) is its TeX source, taken from its annotation, and
  // its MathML and glyph markup are never walked; two blocks are joined by a
  // space. Every flat position maps back to its (node, offset), so a phrase can
  // cross a heading's .sec number, inline code, bold, a soft or hard line break
  // or a formula. Spaces that stand for a br or a block boundary map to no node
  // and are never wrapped. The walk stops at the first node that completes a
  // hit, so a long section is not read past its first occurrence.
  function highlightFirstOccurrence(sectionId, query) {
    const bounds = sectionBoundary(sectionId);
    if (!bounds) return null;
    const { start, end, container } = bounds;
    if (!container) return null;
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          if (node.matches(SKIP_SELECTOR) && !isNativeSvg(node)) return NodeFilter.FILTER_REJECT;
          if (node.matches('.reader-sidebar, .heading-anchor, button')) return NodeFilter.FILTER_REJECT;
          return node.matches('br, .katex') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        }
        if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
        if (!node.nodeValue.trim() && !isInlineSpace(node)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    // Nothing before the heading is in range, so the walk starts at it.
    walker.currentNode = start;
    const BLOCK = 'p, li, .ed-li-text, td, th, h1, h2, h3, h4, h5, h6, pre, blockquote, dt, dd, figcaption, .katex-display';
    const nodes = [];
    let flat = '';
    const at = [];
    let space = true;
    let lastBlock = null;
    let idx = -1;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (end) {
        const pos = end.compareDocumentPosition(node);
        if (end === node || end.contains(node) || (pos & Node.DOCUMENT_POSITION_FOLLOWING)) {
          break;
        }
      }
      if (node.nodeName === 'BR') {
        if (!space) {
          flat += ' ';
          at.push(null);
          space = true;
        }
        continue;
      }
      const isMath = node.nodeType === Node.ELEMENT_NODE;
      let text = node.nodeValue;
      if (isMath) {
        const tex = node.querySelector('annotation[encoding="application/x-tex"]');
        text = tex ? tex.textContent : '';
        // Resume the walk after the formula's last descendant.
        let last = node;
        while (last.lastChild) last = last.lastChild;
        walker.currentNode = last;
      }
      const ni = nodes.length;
      nodes.push(node);
      const prevLen = flat.length;
      const block = (node.parentElement && node.parentElement.closest(BLOCK)) || (isMath ? node : null);
      if (ni && block !== lastBlock && !space) {
        flat += ' ';
        at.push(null);
        space = true;
      }
      lastBlock = block;
      for (let i = 0; i < text.length; i++) {
        if (/\\s/.test(text[i])) {
          if (space) continue;
          flat += ' ';
          at.push([ni, i]);
          space = true;
        } else {
          // A few characters lower-case to two code units; map each to i.
          const lower = text[i].toLowerCase();
          flat += lower;
          for (let u = 0; u < lower.length; u++) at.push([ni, i]);
          space = false;
        }
      }
      // Only a hit that ends in this node's text can be new.
      idx = flat.indexOf(query, Math.max(0, prevLen - query.length + 1));
      if (idx !== -1) break;
    }
    if (idx === -1) return null;
    // node index -> [first offset, last offset] of the hit inside that node
    const spans = new Map();
    for (let k = idx; k < idx + query.length; k++) {
      const p = at[k];
      if (!p) continue;
      const span = spans.get(p[0]) || [p[1], p[1]];
      span[1] = p[1];
      spans.set(p[0], span);
    }
    // One mark per node, wrapping only that node's slice, so the .sec / code /
    // bold wrappers stay whole siblings and clearing restores the markup
    // exactly. Last node first; each node is split only once anyway. A formula
    // is marked whole from outside, so KaTeX's own markup is never cut; a
    // display formula's mark goes around its .katex-display (KaTeX styles
    // .katex-display > .katex) and is a block, so its background shows.
    const marks = [];
    Array.from(spans.keys()).sort((a, b) => b - a).forEach((ni) => {
      const node = nodes[ni];
      // v3.17.3 C11: svg cannot hold a mark element; the text node's parent
      // (text or tspan) is flagged instead and painted by .svg-hit.
      if (node.nodeType === Node.TEXT_NODE && node.parentElement && node.parentElement.closest('svg')) {
        // Two text nodes can share one parent (a tspan or a comment splits it).
        node.parentElement.classList.add('svg-hit');
        if (marks.indexOf(node.parentElement) === -1) marks.unshift(node.parentElement);
        return;
      }
      const mark = document.createElement('mark');
      mark.className = 'search-hit is-selected';
      if (node.nodeType === Node.ELEMENT_NODE) {
        const display = node.parentElement && node.parentElement.classList.contains('katex-display') ? node.parentElement : null;
        const target = display || node;
        mark.classList.add('search-hit-math');
        if (display) mark.classList.add('search-hit-block');
        target.parentNode.insertBefore(mark, target);
        mark.appendChild(target);
      } else {
        const span = spans.get(ni);
        const range = document.createRange();
        range.setStart(node, span[0]);
        range.setEnd(node, span[1] + 1);
        range.surroundContents(mark);
      }
      marks.unshift(mark);
    });
    readerState.activeHighlights = marks;
    return marks[0] || null;
  }

  function jumpToAndHighlight(result) {
    clearSelectedHighlight();
    const query = normalizeText(readerState.query);
    if (!query) return;
    const mark = highlightFirstOccurrence(result.id, query);
    if (mark) {
      readerState.activeHighlight = mark;
      mark.scrollIntoView({ behavior: 'instant', block: 'center' });
    } else {
      const heading = document.getElementById(result.id);
      if (heading) heading.scrollIntoView({ behavior: 'instant', block: 'start' });
    }
  }

  function resyncTocToScroll() {
    const node = readingLineHeading();
    if (!node) return;
    if (readerState.activeSectionId === node.id) {
      const link = tocLinks.get(node.id);
      if (link) {
        expandTocAncestors(link);
        ensureTocLinkVisible(link);
      }
      syncReadingTitle(node);
      return;
    }
    syncActiveHeading(node.id);
    syncReadingTitle(node);
  }

  function ensureActiveResultVisible() {
    const list = document.getElementById('search-results-list');
    if (!list) return;
    const active = list.querySelector('.search-result-item.is-active');
    if (active) {
      active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function selectResult(index) {
    if (!readerState.results.length) return;
    const size = readerState.results.length;
    const wrapped = ((index % size) + size) % size;
    const result = readerState.results[wrapped];
    if (!result) return;
    readerState.selectedResultIndex = wrapped;
    observerFrozen = true;
    renderSearchResults();
    ensureActiveResultVisible();
    syncActiveHeading(result.id, { freezeSidebar: true });
    jumpToAndHighlight(result);
    updateSearchStatus();
  }

  function clearSearchState() {
    const input = document.getElementById('doc-search-input');
    if (input) input.value = '';
    readerState.query = '';
    readerState.results = [];
    readerState.selectedResultIndex = -1;
    observerFrozen = false;
    clearSelectedHighlight();
    clearMatchedTocState();
    renderSearchResults();
    updateSearchStatus();
    resyncTocToScroll();
  }

  function performSearch() {
    const input = document.getElementById('doc-search-input');
    const rawQuery = input ? input.value.trim() : '';
    const query = normalizeText(rawQuery);
    readerState.query = rawQuery;
    clearSelectedHighlight();
    clearMatchedTocState();

    if (!query) {
      readerState.results = [];
      readerState.selectedResultIndex = -1;
      renderSearchResults();
      updateSearchStatus();
      return;
    }

    readerState.results = sections
      .filter((section) => normalizeText(section.searchText).includes(query))
      .map((section) => ({
        id: section.id,
        title: section.title,
        snippet: buildSnippet(section, query),
      }));
    readerState.selectedResultIndex = -1;
    renderSearchResults();
    updateSearchStatus();
    applyMatchedTocState();
    if (readerState.results.length) {
      selectResult(0);
    }
  }

  const searchInput = document.getElementById('doc-search-input');
  if (searchInput) {
    searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        performSearch();
      }
    });
  }
  // Esc anywhere in the search (the box, the result list, the arrows) clears it,
  // as the ✕ does: the browser's own Esc empties the box at most and leaves the
  // results and the marks. The event stops here, so on a phone the first Esc
  // clears and the next one, with nothing left to clear, closes the drawer.
  function clearSearchOnEscape(event) {
    if (event.key !== 'Escape' || event.isComposing) return;
    if (lightboxIsOpen()) return;   // that Esc closes the picture and nothing else
    if (!readerState.query && !(searchInput && searchInput.value)) return;
    event.preventDefault();
    event.stopPropagation();
    clearSearchState();
    if (searchInput && event.currentTarget !== searchInput) searchInput.focus();
  }
  [searchInput, document.getElementById('search-results')].forEach((el) => {
    if (el) el.addEventListener('keydown', clearSearchOnEscape);
  });
  const submitBtn = document.getElementById('doc-search-submit');
  if (submitBtn) submitBtn.addEventListener('click', performSearch);
  const clearBtn = document.getElementById('doc-search-clear');
  if (clearBtn) clearBtn.addEventListener('click', clearSearchState);
  const prevBtn = document.getElementById('search-prev');
  if (prevBtn) prevBtn.addEventListener('click', () => selectResult(readerState.selectedResultIndex - 1));
  const nextBtn = document.getElementById('search-next');
  if (nextBtn) nextBtn.addEventListener('click', () => selectResult(readerState.selectedResultIndex + 1));
  const resultsList = document.getElementById('search-results-list');
  if (resultsList) {
    resultsList.addEventListener('click', (event) => {
      const button = event.target.closest('[data-result-index]');
      if (button) {
        selectResult(Number(button.getAttribute('data-result-index')));
      }
    });
  }

  const contentRoot = document.querySelector('main.content');
  if (contentRoot) {
    contentRoot.addEventListener('click', () => {
      observerFrozen = false;
      resyncTocToScroll();
    });
  }

  updateSearchStatus();

  const sidebarToggle = document.getElementById('sidebar-toggle');
  const sidebarScrim = document.getElementById('sidebar-scrim');
  function setSidebarOpen(open) {
    if (open) {
      document.body.setAttribute('data-sidebar-open', '');
      document.documentElement.setAttribute('data-sidebar-open', '');
    } else {
      document.body.removeAttribute('data-sidebar-open');
      document.documentElement.removeAttribute('data-sidebar-open');
    }
    if (sidebarToggle) sidebarToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  if (sidebarToggle) {
    sidebarToggle.addEventListener('click', () => {
      setSidebarOpen(!document.body.hasAttribute('data-sidebar-open'));
    });
  }
  if (sidebarScrim) {
    sidebarScrim.addEventListener('click', () => setSidebarOpen(false));
  }
  document.addEventListener('keydown', (event) => {
    if (lightboxIsOpen()) return;
    if (event.key === 'Escape' && document.body.hasAttribute('data-sidebar-open')) {
      setSidebarOpen(false);
    }
  });

  // ── Screenshot mode (v3.16.0): only the document, for a full-page capture ──
  // The CSS beside '.capture-toast' hides everything that stays put while the
  // page scrolls. The column keeps the width measured here, so nothing reflows
  // and the reading position holds. Esc leaves; a reload never comes back in it.
  const captureBtn = document.getElementById('capture-mode-toggle');
  let captureToastTimer = 0;
  // A capture tool only sees the part of a sideways-scrolling box that is in
  // view, so each one (a wide table, a long code line, a wide diagram) is
  // widened to its full width, centred on the screen, at most the screen less
  // a 16px gutter each side; the prose keeps its reading width. One still too
  // wide wraps (.capture-wrap), and a table still too wide after that gets
  // smaller type. Each box's own style attribute is kept and put back on exit.
  let captureFitted = [];
  function fitWideBoxes() {
    const vw = document.documentElement.clientWidth;
    const boxes = document.querySelectorAll('main.content table, main.content pre, main.content .diagram-scroll');
    for (const el of boxes) {
      if (el.scrollWidth <= el.clientWidth + 1) continue;
      captureFitted.push({ el: el, style: el.getAttribute('style') });
      const w = Math.min(el.scrollWidth, vw - 32);
      el.style.boxSizing = 'border-box';
      el.style.width = w + 'px';
      el.style.maxWidth = 'none';
      const margin = parseFloat(getComputedStyle(el).marginLeft) || 0;
      el.style.marginLeft = (margin + (vw - w) / 2 - el.getBoundingClientRect().left) + 'px';
      if (el.scrollWidth > el.clientWidth + 1) el.classList.add('capture-wrap');
      // Many columns on a narrow screen can stay too wide even wrapped: shrink
      // the table's type (the wrap rule's cell padding is in em) until it fits.
      let size = parseFloat(getComputedStyle(el).fontSize);
      for (let i = 0; i < 8 && el.tagName === 'TABLE' && el.scrollWidth > el.clientWidth + 1; i++) {
        size = size * el.clientWidth / el.scrollWidth * 0.98;
        el.style.fontSize = size + 'px';
      }
    }
  }
  function unfitWideBoxes() {
    for (const f of captureFitted) {
      f.el.classList.remove('capture-wrap');
      if (f.style === null) f.el.removeAttribute('style');
      else f.el.setAttribute('style', f.style);
    }
    captureFitted = [];
  }
  function setCaptureMode(on) {
    clearTimeout(captureToastTimer);
    const oldToast = document.querySelector('.capture-toast');
    if (oldToast) oldToast.remove();
    if (!on) {
      unfitWideBoxes();
      document.body.removeAttribute('data-capture-mode');
      document.body.style.removeProperty('--md2doc-capture-w');
      return;
    }
    setSidebarOpen(false);
    const w = document.querySelector('main.content').getBoundingClientRect().width;
    document.body.style.setProperty('--md2doc-capture-w', w + 'px');
    document.body.setAttribute('data-capture-mode', '');
    unfitWideBoxes();
    fitWideBoxes();
    const toast = document.createElement('div');
    toast.className = 'capture-toast';
    toast.setAttribute('role', 'status');
    toast.textContent = '截圖模式：按 Esc 或重新整理即可離開';
    document.body.appendChild(toast);
    // Gone before the capture tool scrolls, or it would be on every slice too.
    captureToastTimer = setTimeout(() => toast.remove(), 2000);
  }
  // On the edit page (data-edit-capture) the same button belongs to
  // lib/editor/page/capture-mode.js (enterCaptureMode, v3.21.3), which resolves the open
  // block first and hides the editor's own chrome; it calls setCaptureMode
  // itself, so this listener stays off there: one path per page.
  if (captureBtn && !captureBtn.hasAttribute('data-edit-capture')) {
    captureBtn.addEventListener('click', () => setCaptureMode(true));
  }
  window.__md2docSetCaptureMode = setCaptureMode;
  // Registered ahead of the lightbox's own Esc handler, which closes the
  // diagram: while one is open, its Esc is the lightbox's and the mode stays.
  document.addEventListener('keydown', (event) => {
    if (lightboxIsOpen()) return;
    if (event.key === 'Escape' && document.body.hasAttribute('data-capture-mode')) {
      setCaptureMode(false);
    }
  });
  document.addEventListener('click', (event) => {
    if (!document.body.hasAttribute('data-sidebar-open')) return;
    if (!event.target || !event.target.closest) return;
    if (event.target.closest('.toc a[href^="#"]') || event.target.closest('.search-result-item')) {
      setSidebarOpen(false);
    }
  });

  // ── Sidebar splitter: drag to resize, persisted; double-click resets ─────
  const sidebarEl = document.querySelector('.reader-sidebar');
  const splitterEl = document.getElementById('sidebar-splitter');
  const SIDEBAR_WIDTH_KEY = 'md2doc.sidebar.width';
  function clampSidebarWidth(px) {
    return Math.min(Math.max(px, 180), Math.round(window.innerWidth * 0.5));
  }
  function applySidebarWidth(px) {
    document.documentElement.style.setProperty('--md2doc-sidebar-w', px + 'px');
  }
  try {
    const storedWidth = parseInt(localStorage.getItem(SIDEBAR_WIDTH_KEY), 10);
    if (Number.isFinite(storedWidth)) applySidebarWidth(clampSidebarWidth(storedWidth));
  } catch (e) { /* storage unavailable */ }
  if (splitterEl && sidebarEl) {
    let dragging = false;
    let dragMoved = false;
    let dragStartX = 0;
    let dragStartWidth = 0;
    splitterEl.addEventListener('pointerdown', (event) => {
      if (document.body.hasAttribute('data-toc-collapsed')) return;
      dragging = true;
      dragMoved = false;
      dragStartX = event.clientX;
      dragStartWidth = sidebarEl.offsetWidth;
      splitterEl.classList.add('is-dragging');
      if (splitterEl.setPointerCapture) splitterEl.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    splitterEl.addEventListener('pointermove', (event) => {
      if (!dragging) return;
      const delta = event.clientX - dragStartX;
      if (Math.abs(delta) >= 3) dragMoved = true;
      if (dragMoved) applySidebarWidth(clampSidebarWidth(dragStartWidth + delta));
    });
    function endSidebarDrag() {
      if (!dragging) return;
      dragging = false;
      splitterEl.classList.remove('is-dragging');
      if (!dragMoved) return;
      try { localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarEl.offsetWidth)); }
      catch (e) { /* storage unavailable */ }
    }
    splitterEl.addEventListener('pointerup', endSidebarDrag);
    splitterEl.addEventListener('pointercancel', endSidebarDrag);
    splitterEl.addEventListener('dblclick', () => {
      document.documentElement.style.removeProperty('--md2doc-sidebar-w');
      try { localStorage.removeItem(SIDEBAR_WIDTH_KEY); }
      catch (e) { /* storage unavailable */ }
    });
  }

  // ── TOC horizontal peek: shift+wheel scrolls a hidden-overflow x-axis ─────
  const tocScrollEl = document.querySelector('.toc > .toc-list');
  if (tocScrollEl) {
    tocScrollEl.addEventListener('wheel', (event) => {
      if (!event.shiftKey) return;
      const delta = event.deltaX !== 0 ? event.deltaX : event.deltaY;
      if (!delta) return;
      event.preventDefault();
      tocScrollEl.scrollLeft += delta;
    }, { passive: false });
  }

  // ── Zoom / resize scroll anchoring ────────────────────────────────────────
  // Browser zoom (and any window resize) reflows the column but leaves the
  // pixel scroll offset untouched, so the passage being read slides out of
  // view. Remember what sat at the top of the reading column and put it back.
  var ANCHOR_LINE = 80;
  var contentEl = document.querySelector('main.content');
  var anchorNode = null;
  var anchorTop = 0;
  var anchorFrame = 0;
  var suppressAnchorCapture = false;
  // Set by any scroll that is not our own restore, cleared by a capture: the
  // anchor then describes a position the page has already left (R1, R9).
  var anchorStale = false;
  // scrollY when the anchor was captured or last restored by us.
  var anchorScrollY = 0;
  // Column width the anchor was last captured/held at; -1 until the column
  // ResizeObserver below is installed. See captureScrollAnchor's first guard.
  var lastAnchorColW = -1;
  // The column's exact width. clientWidth rounds to whole pixels, and the
  // animated sidebar toggle (v3.19.0) moves the column through fractional
  // widths: a step inside one rounded pixel still re-wraps a paragraph
  // (measured: 24px of drift at 1087.6 -> 1087.9, clientWidth 1088 both times).
  function anchorColWidth() {
    return contentEl.getBoundingClientRect().width;
  }
  var lastLayoutWidth = document.documentElement.clientWidth;
  var lastPixelRatio = window.devicePixelRatio;

  function captureScrollAnchor() {
    if (suppressAnchorCapture || !contentEl) return;
    // A column reflow the ResizeObserver has not delivered yet: during a
    // splitter drag the next pointermove lands before holdScrollAnchor's
    // trailing capture frame, so capturing now would pin a post-reflow node
    // and the observer's restore would then find nothing to correct.
    if (lastAnchorColW >= 0 && anchorColWidth() !== lastAnchorColW) return;
    var rect = contentEl.getBoundingClientRect();
    var hit = document.elementFromPoint(rect.left + rect.width / 2, ANCHOR_LINE);
    var node = (hit && hit.closest) ? hit.closest('main.content > *') : null;
    if (!node) {
      // Over a gap (a heading's top margin, the space between blocks): pin the
      // first block that starts below the anchor line, which is what the reader
      // sees next to it. Falling back to the last heading ABOVE the line would
      // pin something up to a whole section away. Block tops are monotonic in
      // document order, so this is a binary search over the column's children.
      var kids = contentEl.children;
      var lo = 0;
      var hi = kids.length - 1;
      while (lo <= hi) {
        var mid = (lo + hi) >> 1;
        // A child with no layout boxes (every WaveDrom fence leaves a script
        // element) reports an all-zero rect, which would break the
        // monotonic order the search depends on. Compare the nearest
        // following child that is rendered; none left before hi means the
        // answer is in the lower half.
        var probe = mid;
        while (probe <= hi && !kids[probe].getClientRects().length) probe++;
        if (probe > hi) {
          hi = mid - 1;
        } else if (kids[probe].getBoundingClientRect().top > ANCHOR_LINE) {
          node = kids[probe];
          hi = mid - 1;
        } else {
          lo = probe + 1;
        }
      }
    }
    if (!node) return;
    // A display formula's search mark is itself a child of the column, and
    // clearing the search removes it: pin the formula inside it instead.
    if (node.matches('mark.search-hit') && node.firstElementChild) node = node.firstElementChild;
    anchorNode = node;
    anchorTop = node.getBoundingClientRect().top;
    anchorScrollY = window.scrollY;
    anchorStale = false;
  }

  function restoreScrollAnchor() {
    if (!anchorNode || !anchorNode.isConnected) return;
    var delta = anchorNode.getBoundingClientRect().top - anchorTop;
    if (!delta) return;
    window.scrollTo(window.scrollX, window.scrollY + delta);
    // Our own correction is not a newer scroll: without this, the next frame
    // of a splitter drag reads it as one and drops the anchor.
    anchorScrollY = window.scrollY;
  }

  window.addEventListener('scroll', function () {
    if (!suppressAnchorCapture) anchorStale = true;
    if (anchorFrame) return;
    anchorFrame = window.requestAnimationFrame(function () {
      anchorFrame = 0;
      captureScrollAnchor();
    });
  }, { passive: true });

  function holdScrollAnchor() {
    // A scroll issued before this reflow's frame may not have dispatched its
    // event yet (resize runs before scroll in a frame): compare offsets too.
    // A shorter document clamping the offset is not somebody else's scroll.
    var maxY = document.documentElement.scrollHeight - window.innerHeight;
    var moved = Math.abs(window.scrollY - anchorScrollY) > 1;
    var clamped = window.scrollY < anchorScrollY && window.scrollY >= maxY - 1;
    if (anchorStale || (moved && !clamped)) anchorNode = null;
    // Hold the anchor across the whole reflow: the scrollTo below fires scroll
    // events that would otherwise re-capture a mid-reflow position.
    suppressAnchorCapture = true;
    restoreScrollAnchor();
    window.requestAnimationFrame(function () {
      restoreScrollAnchor();
      window.requestAnimationFrame(function () {
        suppressAnchorCapture = false;
        captureScrollAnchor();
      });
    });
  }

  window.addEventListener('resize', function () {
    var width = document.documentElement.clientWidth;
    var ratio = window.devicePixelRatio;
    // A height-only change (a mobile browser hiding its toolbar, a devtools
    // dock) reflows nothing, so correcting the scroll would only jerk the page.
    if (width === lastLayoutWidth && ratio === lastPixelRatio) return;
    lastLayoutWidth = width;
    lastPixelRatio = ratio;
    holdScrollAnchor();
  });

  // The column also narrows and widens with no window resize at all: a
  // sidebar-splitter drag, its double-click reset and the TOC collapse toggle
  // only move --md2doc-sidebar-w / data-toc-collapsed, so the 'resize' listener
  // above never hears about them and the reflow slid the page by thousands of
  // px. Watch the column itself. Width only: its height changes whenever an
  // image or diagram finishes loading, which reflows nothing above the anchor.
  // The first callback (fired by observe()) sees the starting width and does
  // nothing, so a load that lands on a #hash is never pulled back.
  if (contentEl && typeof ResizeObserver === 'function') {
    lastAnchorColW = anchorColWidth();
    new ResizeObserver(function () {
      var w = anchorColWidth();
      // While the sidebar toggle animates, the rail and the reading line wait
      // for the mark to end (afterTocAnim); the anchor is held at once, in the
      // frame of the toggle's one reflow, or the page would sit displaced
      // until the slide ends and then jump.
      var sliding = tocAnimating();
      // The rail places its marks over the document height, which a late
      // image or diagram changes without a scroll.
      if (sliding) afterTocAnim(scheduleTocRail);
      else scheduleTocRail();
      if (w === lastAnchorColW) return;
      lastAnchorColW = w;
      holdScrollAnchor();
      if (sliding) afterTocAnim(scheduleReadingLinePass);
      else scheduleReadingLinePass();
    }).observe(contentEl);
  }

  captureScrollAnchor();

  // ── drawio sheet bar ─────────────────────────────────────────────────────
  // v3.4.0 §4: switching pages is a pure hidden-attribute toggle. Every page was
  // rendered to inert SVG at build time (lib/drawio.js's bake pass), so there
  // is no engine, no diagrams.net script, and no network request here — this
  // works exactly the same with the network unplugged. Only injected when
  // usesDrawioMultiPage: a single-page .drawio file must not pay for this UI
  // at all (matching CSS gate is in the <style> block above).
${usesDrawioMultiPage || opts.editMode ? `  // v3.4.0 batch2 Task 6: wired through a NAMED, reusable hook instead of a
  // bare one-shot forEach, so the edit-mode client runtime can re-invoke it
  // — scoped to just one freshly swapped-in block — after a background
  // refresh re-bakes a \`.drawio\`/\`.xml\` source that changed on disk (see
  // lib/editor/client.js's stale-drawio handler). Still gated on
  // usesDrawioMultiPage (and always there on the edit page, where a drawing
  // can be inserted later): a single-page document must never
  // pay for (or even mention) this UI at all — a guard test asserts the
  // whole feature's class name is absent byte-for-byte from that output, so
  // nothing below this line may ever run, or exist as source text, outside
  // this branch.
  window.__md2docInitDrawioSheetBar = function (rootEl) {
    var scope = rootEl || document;
    scope.querySelectorAll('.drawio[data-drawio-pages]').forEach(function (box) {
      if (box.querySelector('.drawio-sheetbar')) return;   // already wired
      var names;
      // UTF-8 bytes: atob() alone garbles a page name in Chinese.
      try { names = JSON.parse(decodeURIComponent(escape(atob(box.getAttribute('data-drawio-pages') || '')))); }
      catch (e) { return; }
      if (!Array.isArray(names)) return;
      if (names.length < 2) return;
      var pages = box.querySelectorAll('.drawio-page');
      var bar = document.createElement('div');
      bar.className = 'drawio-sheetbar';
      names.forEach(function (name, i) {
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = name || String(i + 1);
        b.setAttribute('aria-pressed', pages[i] && !pages[i].hidden ? 'true' : 'false');
        b.addEventListener('click', function (event) {
          // The bar lives inside .drawio, which is also a lightbox click
          // target below (LIGHTBOX_TARGETS) — without stopPropagation a page
          // switch would also bubble up and pop the lightbox open.
          event.stopPropagation();
          for (var j = 0; j < pages.length; j++) pages[j].hidden = j !== i;
          bar.querySelectorAll('button').forEach(function (x, j) {
            x.setAttribute('aria-pressed', j === i ? 'true' : 'false');
          });
        });
        bar.appendChild(b);
      });
      box.appendChild(bar);
    });
  };
  window.__md2docInitDrawioSheetBar(document);
` : ''}
  // ── Diagram / image lightbox ──────────────────────────────────────────────
  // Specs are read at 100% but their block diagrams and waveforms are drawn far
  // wider than the column, so the inline copy is shrunk to fit. Clicking one
  // pops it into a modal stage that zooms and scrolls. Past a point shrinking
  // stops being an acceptable inline copy at all -- that floor, and what the
  // inline copy does instead below it, is the block right after this one, and
  // the two share LIGHTBOX_TARGETS so they can never disagree about what
  // counts as a diagram.
  var LIGHTBOX_TARGETS = 'img, .mermaid, .graphviz, .drawio, [id^="WaveDrom_Display_"], .wavedrom-diagram';

  // ── Readability floor ─────────────────────────────────────────────────────
  //
  // The lightbox above is the escape hatch for a diagram drawn wider than the
  // column. This is the other half: the inline copy has to be worth reading in
  // the first place. ".content svg { max-width: 100% }" shrinks to fit and
  // never looks at how small it is making the text, and the damage grows with
  // the aspect ratio, so past some width the reader is handed a picture of a
  // waveform rather than a waveform.
  //
  // MEASURED on this branch, 1280x900 viewport, .content clientWidth 918, the
  // waveform skin's own labels at 11pt = 14.667px: a 60-cycle waveform is
  // 2480px natural, fits at scale 0.370, and its labels land at 5.43px, where
  // "clk" and "data" are smudges. The identical expression leaves an 8-node
  // flowchart alone (1287px natural, fits at 0.714, labels at 11.41px), which
  // is the whole point -- the trigger is the measured glyph size, not which
  // engine drew the diagram.
  //
  // This block ships in EVERY document, including diagram-free ones, and
  // test/md2doc.test.js asserts that such a document carries no diagram-engine
  // runtime. So engines may be named here in prose only, never by the global,
  // skin or probe identifiers the engines themselves define -- that guard
  // greps for those, and it cannot tell a comment from code.
  //
  // The floor was measured, not estimated. Eight widths were rendered and
  // screenshotted one per row at deviceScaleFactor 1 and read: 9.35px was the
  // last comfortable row, 8.86px was where lowercase labels start breaking up.
  // The full table lives in test/reader-panels.test.js section 5, beside the
  // assertions that bracket this number from both sides.
  var DIAGRAM_FONT_FLOOR = 9;

  // The width the diagram was drawn at, in the SAME units diagramMinFontPx
  // reports -- the svg's own user units. The pairing is the whole point: the
  // rendered size of a glyph is its computed font-size times (rendered width /
  // this), so the two must not be measured in different coordinate systems.
  //
  // That is why the viewBox comes first and the width attribute is only the
  // fallback for an svg that has none (where user units are CSS px anyway).
  // MEASURED, three engines, three different width attributes for the same
  // idea: the waveform engine writes width="2480" (equal to its viewBox, so
  // the order does not matter), mermaid writes width="100%" and keeps the real
  // number in the viewBox ("0 0 6838.25 70" for a 40-node flowchart), and the
  // graph engine writes width="4069pt" against a 4069-unit viewBox. Reading
  // the attribute first gives 100 for every mermaid diagram -- which reads as
  // "already fits", so the floor silently never applies to any of them -- and
  // mixes points into a ratio of pixels for the graph one.
  function diagramNaturalWidth(svg) {
    var viewBox = svg.getAttribute('viewBox');
    if (viewBox) {
      // The doubled backslashes are not a typo and node --check will not miss
      // them for you: this whole runtime is emitted from a JS template
      // literal, where "\\s" is an unrecognised escape that collapses to a
      // bare "s". This split really did ship as /[s,]+/ once, which parsed
      // "0 0 6838.25 70" as a single token, returned 0, and turned the
      // non-waveform half of this feature into a silent no-op. Precedent: the
      // normaliseText helper above spells the same thing /\\s+/g.
      var vw = parseFloat(viewBox.split(/[\\s,]+/)[2]);
      if (vw > 0) return vw;
    }
    var attr = svg.getAttribute('width');
    if (attr && /^\\s*[0-9.]+(px)?\\s*$/.test(attr)) {
      var px = parseFloat(attr);
      if (px > 0) return px;
    }
    return 0;
  }

  // The smallest glyph the diagram draws, in those same user units -- an svg's
  // computed font-size does not move when its viewBox is scaled, so the size
  // on screen is this times the fit scale.
  //
  // Also MEASURED rather than assumed: mermaid's default label is not an svg
  // <text> at all, it is an html <span> inside a <foreignObject> (79 of them
  // in the flowchart above, and zero <text> nodes), so a text-only query
  // returns Infinity for a mermaid diagram and hands it the same free pass.
  // Only a node that really carries a text node is counted; the font-size of
  // an empty wrapper is a number nobody can see.
  function diagramMinFontPx(svg) {
    var min = Infinity;
    var nodes = svg.querySelectorAll('text, tspan, foreignObject *');
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      var carriesText = false;
      for (var child = node.firstChild; child; child = child.nextSibling) {
        // .trim() rather than a /\\S/ test: one less escape to get wrong in a
        // template literal, and it says the same thing.
        if (child.nodeType === 3 && child.nodeValue.trim()) { carriesText = true; break; }
      }
      if (!carriesText) continue;
      var size = parseFloat(window.getComputedStyle(node).fontSize);
      if (isFinite(size) && size > 0 && size < min) min = size;
    }
    return min;
  }

  function applyDiagramScale() {
    var nodes = document.querySelectorAll(LIGHTBOX_TARGETS);
    for (var i = 0; i < nodes.length; i++) {
      var host = nodes[i];
      // ":scope > svg" is the same relationship ".diagram-scroll > svg" in the
      // stylesheet asks for -- one rule, written twice, deliberately
      // identically. An <img> target has no svg and no text to measure, and
      // neither do the empty duplicate display divs the waveform engine's
      // repeated render passes leave behind.
      var svg = host.querySelector ? host.querySelector(':scope > svg') : null;
      if (!svg) continue;
      var natural = diagramNaturalWidth(svg);
      if (!natural) continue;
      // Always measure the FITTED geometry, never geometry a previous pass
      // produced. Clearing the inline width is half of that and matters on its
      // own: a mermaid svg is width="100%", so lifting max-width would leave it
      // exactly as wide as the column it is supposed to be escaping.
      host.classList.remove('diagram-scroll');
      svg.style.width = '';
      var avail = host.clientWidth;
      if (!avail) continue;
      var scale = avail / natural;
      if (scale >= 1) continue;
      var minFont = diagramMinFontPx(svg);
      if (!isFinite(minFont)) continue;
      if (minFont * scale >= DIAGRAM_FONT_FLOOR) continue;
      host.classList.add('diagram-scroll');
      // max-width alone is enough for a diagram that states its width in px
      // and not enough for one that states it in percent, so both get the
      // number explicitly. @media print is unaffected: a max-width always
      // beats a width, which is what lets the print rule hand these back to
      // shrink-to-fit without this line having to know about it.
      svg.style.width = natural + 'px';
    }
  }

  // When to re-run. Two inputs move after this script executes: whether the
  // diagram exists yet, and how wide the column is.
  //
  // The waveform engine's own render pass is scheduled four times
  // (DOMContentLoaded, load, +250ms, +1000ms) and mermaid renders on its own
  // clock, so an svg can appear long after this line. The MutationObserver is
  // deliberately not a copy of those timings -- a copy goes stale the first
  // time either engine changes its schedule, and silently: a pass that runs
  // before the svg exists looks exactly like a pass that decided to do
  // nothing. It only wakes for an
  // insertion that actually brought an svg, so edit-mode typing does not pay
  // for it, and it cannot self-trigger because adding the class is an
  // attribute mutation, not a childList one.
  //
  // The column width moves on a window resize, on crossing the 1080px drawer
  // breakpoint and on a sidebar-splitter drag. A ResizeObserver on .content
  // sees all three; a window resize listener sees only the first, which is why
  // there is no hand-placed call at the end of the sidebar handlers. Toggling
  // the class changes the host's HEIGHT (a scrollbar appears) and that feeds
  // back into the same observer, so a pass only runs when the width moved.
  var diagramScaleFrame = 0;
  function scheduleDiagramScale() {
    if (diagramScaleFrame) return;
    diagramScaleFrame = window.requestAnimationFrame(function () {
      diagramScaleFrame = 0;
      applyDiagramScale();
    });
  }
  applyDiagramScale();
  window.addEventListener('DOMContentLoaded', scheduleDiagramScale);
  window.addEventListener('load', scheduleDiagramScale);
  if (contentEl && typeof MutationObserver === 'function') {
    new MutationObserver(function (records) {
      for (var r = 0; r < records.length; r++) {
        var added = records[r].addedNodes;
        for (var a = 0; a < added.length; a++) {
          var node = added[a];
          if (!node || node.nodeType !== 1) continue;
          if (node.tagName.toLowerCase() === 'svg' ||
              (node.querySelector && node.querySelector('svg'))) {
            scheduleDiagramScale();
            return;
          }
        }
      }
    }).observe(contentEl, { childList: true, subtree: true });
  }
  if (contentEl && typeof ResizeObserver === 'function') {
    // KNOWN RISK, and honestly not measurable in this environment.
    //
    // On a platform with CLASSIC (space-taking) scrollbars rather than overlay
    // ones, adding the class makes the page taller -- the svg goes to natural
    // size and keeps height: auto -- and a page that gains a vertical
    // scrollbar loses about 15px of column width to it. That re-runs the
    // verdict at a narrower width, which can flip a diagram sitting close to
    // the floor back the other way, which makes the page shorter again. The
    // guard below is "the width changed", and the width is exactly what moves
    // in that loop, so the guard does not damp it.
    //
    // Not reproducible here: this environment only ever produces overlay
    // scrollbars (clientHeight === offsetHeight on a scrolling host, and
    // launching with the overlay-scrollbar features disabled changes nothing),
    // so neither the oscillation nor a fix for it can be observed -- and an
    // unmeasurable fix is how a worse bug gets shipped. Left alone on purpose.
    // The worst case is a busy loop rather than a hang, because
    // scheduleDiagramScale coalesces onto one animation frame. If it is ever
    // reproduced, the damping to reach for is hysteresis on the decision (two
    // thresholds instead of one), not a looser equality test on the width.
    var lastDiagramColW = -1;
    // During the sidebar toggle's slide the pass waits for the mark to end
    // (afterTocAnim), then runs at once and holds the reading position: a
    // diagram it flips changes the page's height above the reader.
    var settleDiagramScale = function () {
      applyDiagramScale();
      holdScrollAnchor();
    };
    new ResizeObserver(function () {
      var w = contentEl.clientWidth;
      if (w === lastDiagramColW) return;
      lastDiagramColW = w;
      if (tocAnimating()) afterTocAnim(settleDiagramScale);
      else scheduleDiagramScale();
    }).observe(contentEl);
  } else {
    window.addEventListener('resize', scheduleDiagramScale);
  }

  var LIGHTBOX_MIN_ZOOM = 0.05;
  var LIGHTBOX_MAX_ZOOM = 8;
  var LIGHTBOX_STEP = 1.25;
  var lightboxEl = null;
  var lightboxStage = null;
  var lightboxCanvas = null;
  var lightboxZoomValue = null;
  var lightboxZoom = 1;
  var lightboxFitZoom = 1;
  var lightboxNaturalW = 1;
  var lightboxNaturalH = 1;
  var lightboxReturnScroll = 0;

  // Annotation layer state. Shapes are keyed per source node in memory only:
  // close/reopen keeps them, reload starts clean (they are reading-session
  // scratch, and localStorage keys would go stale when the doc regenerates).
  var ANNO_NS = 'http://www.w3.org/2000/svg';
  var ANNO_COLORS = ['#ef4444', '#3b82f6', '#22c55e', '#f59e0b', '#111827'];
  // Office-like absolute stroke widths: rendered px at fit zoom (S/M/L).
  var ANNO_WIDTHS = [1, 2, 4];
  var annoStore = (typeof WeakMap === 'function') ? new WeakMap() : null;
  var annoShapes = [];
  var annoSvg = null;
  var annoMode = null;        // null | 'f' | 'e' | 'r' | 'l' | 'a' | 'm'
  var annoSelected = null;
  var annoDraft = null;
  var annoUndoStack = [];
  var annoRedoStack = [];
  var annoStrokeW = 3;
  var annoColor = ANNO_COLORS[0];
  var annoWidth = ANNO_WIDTHS[1];
  var annoToolButtons = {};
  var annoStyleButtons = [];
  var annoSourceNode = null;
  var annoCloneEl = null;
  var annoBaseSrc = null;

  function lightboxIsOpen() {
    return !!lightboxEl && !lightboxEl.hidden;
  }

  function lightboxButton(label, title, onClick) {
    var button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('click', onClick);
    return button;
  }

  function computeLightboxFit(isVector) {
    var pad = 24;
    var byWidth = (lightboxStage.clientWidth - pad) / lightboxNaturalW;
    var byHeight = (lightboxStage.clientHeight - pad) / lightboxNaturalH;
    var fit = Math.min(byWidth, byHeight);
    if (!isFinite(fit) || fit <= 0) return 1;
    // Vector art fills the window — a waveform authored at 480px wide is the
    // whole reason for popping it out. A raster image stops at actual size,
    // where enlarging past 100% only buys blur.
    return isVector ? fit : Math.min(fit, 1);
  }

  function setLightboxZoom(next, anchorX, anchorY) {
    if (!lightboxCanvas) return;
    var clamped = Math.min(LIGHTBOX_MAX_ZOOM, Math.max(LIGHTBOX_MIN_ZOOM, next));
    var stage = lightboxStage;
    var ax = (typeof anchorX === 'number') ? anchorX : stage.clientWidth / 2;
    var ay = (typeof anchorY === 'number') ? anchorY : stage.clientHeight / 2;
    // Keep whatever sits under the anchor point pinned across the zoom.
    var contentX = stage.scrollLeft + ax - lightboxCanvas.offsetLeft;
    var contentY = stage.scrollTop + ay - lightboxCanvas.offsetTop;
    var ratio = clamped / lightboxZoom;
    lightboxZoom = clamped;
    // Width in px, not a transform: the scroll extent has to grow with the
    // zoom, or the enlarged edges can never be scrolled into view.
    lightboxCanvas.style.width = Math.max(1, Math.round(lightboxNaturalW * clamped)) + 'px';
    if (lightboxZoomValue) {
      lightboxZoomValue.textContent = Math.round(clamped * 100) + '%';
    }
    stage.scrollLeft = contentX * ratio - ax + lightboxCanvas.offsetLeft;
    stage.scrollTop = contentY * ratio - ay + lightboxCanvas.offsetTop;
  }

  function zoomLightboxBy(factor, anchorX, anchorY) {
    setLightboxZoom(lightboxZoom * factor, anchorX, anchorY);
  }

  // ── Lightbox annotation layer ─────────────────────────────────────────────
  function annoGeomOf(shape) {
    if (shape.type === 'path') return { pts: shape.pts.map(function (p) { return [p[0], p[1]]; }) };
    var geom = {};
    Object.keys(shape).forEach(function (k) { if (k !== 'type') geom[k] = shape[k]; });
    return geom;
  }

  function annoSetGeom(shape, geom) {
    if (shape.type === 'path') shape.pts = geom.pts.map(function (p) { return [p[0], p[1]]; });
    else Object.keys(geom).forEach(function (k) { shape[k] = geom[k]; });
  }

  function annoBBox(shape) {
    if (shape.type === 'rect') return { x: shape.x, y: shape.y, w: shape.w, h: shape.h };
    if (shape.type === 'ellipse') return { x: shape.cx - shape.rx, y: shape.cy - shape.ry, w: shape.rx * 2, h: shape.ry * 2 };
    if (shape.type === 'line' || shape.type === 'arrow') {
      return {
        x: Math.min(shape.x1, shape.x2), y: Math.min(shape.y1, shape.y2),
        w: Math.abs(shape.x2 - shape.x1), h: Math.abs(shape.y2 - shape.y1),
      };
    }
    var xs = shape.pts.map(function (p) { return p[0]; });
    var ys = shape.pts.map(function (p) { return p[1]; });
    var x = Math.min.apply(null, xs);
    var y = Math.min.apply(null, ys);
    return { x: x, y: y, w: Math.max.apply(null, xs) - x, h: Math.max.apply(null, ys) - y };
  }

  function annoApplyBBox(shape, from, to) {
    var sx = from.w > 0.01 ? to.w / from.w : 1;
    var sy = from.h > 0.01 ? to.h / from.h : 1;
    if (shape.type === 'rect') {
      shape.x = to.x; shape.y = to.y; shape.w = to.w; shape.h = to.h;
    } else if (shape.type === 'ellipse') {
      shape.cx = to.x + to.w / 2; shape.cy = to.y + to.h / 2;
      shape.rx = to.w / 2; shape.ry = to.h / 2;
    } else if (shape.type === 'line' || shape.type === 'arrow') {
      var x1 = to.x + (shape.x1 - from.x) * sx;
      var y1 = to.y + (shape.y1 - from.y) * sy;
      var x2 = to.x + (shape.x2 - from.x) * sx;
      var y2 = to.y + (shape.y2 - from.y) * sy;
      shape.x1 = x1; shape.y1 = y1; shape.x2 = x2; shape.y2 = y2;
    } else {
      shape.pts = shape.pts.map(function (p) {
        return [to.x + (p[0] - from.x) * sx, to.y + (p[1] - from.y) * sy];
      });
    }
  }

  function annoPathD(pts) {
    return pts.map(function (p, i) {
      return (i === 0 ? 'M' : 'L') + p[0].toFixed(1) + ' ' + p[1].toFixed(1);
    }).join(' ');
  }

  function annoShapeEl(shape) {
    var tag = (shape.type === 'line' || shape.type === 'arrow') ? 'line' : shape.type;
    var el = document.createElementNS(ANNO_NS, tag);
    var color = shape.color || ANNO_COLORS[0];
    if (shape.type === 'line' || shape.type === 'arrow') {
      el.setAttribute('x1', shape.x1.toFixed(1)); el.setAttribute('y1', shape.y1.toFixed(1));
      el.setAttribute('x2', shape.x2.toFixed(1)); el.setAttribute('y2', shape.y2.toFixed(1));
      el.setAttribute('stroke-linecap', 'round');
      if (shape.type === 'arrow') el.setAttribute('marker-end', 'url(#anno-arrow-' + color.slice(1) + ')');
    } else if (shape.type === 'rect') {
      el.setAttribute('x', shape.x.toFixed(1)); el.setAttribute('y', shape.y.toFixed(1));
      el.setAttribute('width', Math.max(0.1, shape.w).toFixed(1));
      el.setAttribute('height', Math.max(0.1, shape.h).toFixed(1));
      el.setAttribute('fill', 'transparent');
    } else if (shape.type === 'ellipse') {
      el.setAttribute('cx', shape.cx.toFixed(1)); el.setAttribute('cy', shape.cy.toFixed(1));
      el.setAttribute('rx', Math.max(0.1, shape.rx).toFixed(1));
      el.setAttribute('ry', Math.max(0.1, shape.ry).toFixed(1));
      el.setAttribute('fill', 'transparent');
    } else {
      el.setAttribute('d', annoPathD(shape.pts));
      el.setAttribute('fill', 'none');
      el.setAttribute('stroke-linejoin', 'round');
      el.setAttribute('stroke-linecap', 'round');
    }
    el.setAttribute('stroke', color);
    el.setAttribute('stroke-width', (shape.sw || annoStrokeW).toFixed(2));
    return el;
  }

  function annoEnsureDefs(svg) {
    var defs = document.createElementNS(ANNO_NS, 'defs');
    ANNO_COLORS.forEach(function (color) {
      var marker = document.createElementNS(ANNO_NS, 'marker');
      // Same id + content in every overlay svg, so document-wide url(#) lookups
      // always resolve to an identical marker.
      marker.setAttribute('id', 'anno-arrow-' + color.slice(1));
      marker.setAttribute('markerWidth', '8');
      marker.setAttribute('markerHeight', '8');
      marker.setAttribute('refX', '6.4');
      marker.setAttribute('refY', '3');
      marker.setAttribute('orient', 'auto');
      var tip = document.createElementNS(ANNO_NS, 'path');
      tip.setAttribute('d', 'M0 0 L7 3 L0 6 Z');
      tip.setAttribute('fill', color);
      marker.appendChild(tip);
      defs.appendChild(marker);
    });
    svg.appendChild(defs);
  }

  function annoRedraw() {
    if (!annoSvg) return;
    while (annoSvg.firstChild) annoSvg.removeChild(annoSvg.firstChild);
    annoEnsureDefs(annoSvg);
    annoShapes.forEach(function (shape, index) {
      var g = document.createElementNS(ANNO_NS, 'g');
      g.setAttribute('data-anno-id', String(index));
      g.appendChild(annoShapeEl(shape));
      if (shape.type === 'path' || shape.type === 'line' || shape.type === 'arrow') {
        // A 3px stroke is an unclickable target — give strokes a fat invisible twin.
        var hit = document.createElementNS(ANNO_NS, shape.type === 'path' ? 'path' : 'line');
        if (shape.type === 'path') {
          hit.setAttribute('d', annoPathD(shape.pts));
        } else {
          hit.setAttribute('x1', shape.x1); hit.setAttribute('y1', shape.y1);
          hit.setAttribute('x2', shape.x2); hit.setAttribute('y2', shape.y2);
        }
        hit.setAttribute('fill', 'none');
        hit.setAttribute('stroke', 'transparent');
        hit.setAttribute('stroke-width', String(Math.max((shape.sw || annoStrokeW) * 5, 10 / (lightboxFitZoom || 1))));
        hit.setAttribute('data-anno-hit', '');
        g.appendChild(hit);
      }
      annoSvg.appendChild(g);
    });
    if (annoSelected && annoShapes.indexOf(annoSelected) !== -1) {
      var u = 1.5 / (lightboxFitZoom || 1); // ~1.5px at fit zoom
      var box = annoBBox(annoSelected);
      var ui = document.createElementNS(ANNO_NS, 'rect');
      ui.setAttribute('data-anno-ui', '');
      ui.setAttribute('x', box.x); ui.setAttribute('y', box.y);
      ui.setAttribute('width', Math.max(0.1, box.w)); ui.setAttribute('height', Math.max(0.1, box.h));
      ui.setAttribute('fill', 'none');
      ui.setAttribute('stroke', '#3b82f6');
      ui.setAttribute('stroke-width', String(u));
      ui.setAttribute('stroke-dasharray', (u * 4) + ' ' + (u * 2));
      annoSvg.appendChild(ui);
      var hs = u * 6;
      [[box.x, box.y], [box.x + box.w, box.y], [box.x, box.y + box.h], [box.x + box.w, box.y + box.h]]
        .forEach(function (corner, i) {
          var h = document.createElementNS(ANNO_NS, 'rect');
          h.setAttribute('data-anno-ui', '');
          h.setAttribute('data-anno-handle', String(i));
          h.setAttribute('x', corner[0] - hs / 2); h.setAttribute('y', corner[1] - hs / 2);
          h.setAttribute('width', hs); h.setAttribute('height', hs);
          h.setAttribute('fill', '#3b82f6');
          annoSvg.appendChild(h);
        });
    }
  }

  function annoPushOp(op) {
    annoUndoStack.push(op);
    annoRedoStack.length = 0;
    annoBake();
  }

  function annoApplyOp(op, reverse) {
    if (op.kind === 'add') {
      if (reverse) annoShapes.splice(annoShapes.indexOf(op.shape), 1);
      else annoShapes.splice(Math.min(op.index, annoShapes.length), 0, op.shape);
    } else if (op.kind === 'del') {
      if (reverse) annoShapes.splice(Math.min(op.index, annoShapes.length), 0, op.shape);
      else annoShapes.splice(annoShapes.indexOf(op.shape), 1);
    } else if (op.kind === 'geom') {
      annoSetGeom(op.shape, reverse ? op.before : op.after);
    } else if (op.kind === 'style') {
      var style = reverse ? op.before : op.after;
      op.shape.color = style.color;
      op.shape.sw = style.sw;
    } else if (op.kind === 'clear') {
      if (reverse) op.shapes.forEach(function (s) { annoShapes.push(s); });
      else annoShapes.length = 0;
    }
  }

  function annoUndo() {
    var op = annoUndoStack.pop();
    if (!op) return;
    annoApplyOp(op, true);
    annoRedoStack.push(op);
    annoSelected = null;
    annoRedraw();
    annoBake();
  }

  function annoRedo() {
    var op = annoRedoStack.pop();
    if (!op) return;
    annoApplyOp(op, false);
    annoUndoStack.push(op);
    annoSelected = null;
    annoRedraw();
    annoBake();
  }

  function annoClearAll() {
    if (!annoShapes.length) return;
    annoPushOp({ kind: 'clear', shapes: annoShapes.slice() });
    annoShapes.length = 0;
    annoSelected = null;
    annoRedraw();
  }

  function annoDeleteSelected() {
    if (!annoSelected) return;
    var index = annoShapes.indexOf(annoSelected);
    if (index === -1) return;
    annoPushOp({ kind: 'del', shape: annoSelected, index: index });
    annoShapes.splice(index, 1);
    annoSelected = null;
    annoRedraw();
  }

  function setAnnoStyle(patch) {
    if (patch.color) annoColor = patch.color;
    if (patch.w) annoWidth = patch.w;
    annoStyleButtons.forEach(function (entry) {
      var on = entry.kind === 'color' ? entry.value === annoColor : entry.value === annoWidth;
      entry.button.classList.toggle('is-active', on);
      entry.button.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    // With a selection, the pickers restyle it (undoably); otherwise they only
    // set the style for the next shape.
    if (annoSelected) {
      var beforeStyle = { color: annoSelected.color, sw: annoSelected.sw };
      annoSelected.color = patch.color || annoSelected.color;
      if (patch.w) annoSelected.sw = patch.w / (lightboxFitZoom || 1);
      annoPushOp({
        kind: 'style', shape: annoSelected,
        before: beforeStyle,
        after: { color: annoSelected.color, sw: annoSelected.sw },
      });
      annoRedraw();
    }
  }

  // Re-bake the shown raster clone (image + shapes composited to a PNG data
  // URI) so a native right-click "Copy image" carries the annotations.
  function annoShapesSvgMarkup() {
    var svg = document.createElementNS(ANNO_NS, 'svg');
    svg.setAttribute('xmlns', ANNO_NS);
    svg.setAttribute('viewBox', '0 0 ' + lightboxNaturalW + ' ' + lightboxNaturalH);
    svg.setAttribute('width', lightboxNaturalW);
    svg.setAttribute('height', lightboxNaturalH);
    annoEnsureDefs(svg);
    annoShapes.forEach(function (shape) { svg.appendChild(annoShapeEl(shape)); });
    return new XMLSerializer().serializeToString(svg);
  }

  function annoComposite(drawBase, scale, done) {
    var canvas = document.createElement('canvas');
    canvas.width = lightboxNaturalW * scale;
    canvas.height = lightboxNaturalH * scale;
    var ctx = canvas.getContext('2d');
    drawBase(ctx, canvas, function () {
      if (!annoShapes.length) { done(canvas); return; }
      var overlay = new Image();
      overlay.onload = function () {
        ctx.drawImage(overlay, 0, 0, canvas.width, canvas.height);
        done(canvas);
      };
      overlay.onerror = function () { done(canvas); };
      overlay.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(annoShapesSvgMarkup());
    });
  }

  function annoBake() {
    if (!annoCloneEl || annoCloneEl.tagName !== 'IMG' || !annoBaseSrc) return;
    var expected = annoCloneEl;
    annoComposite(function (ctx, canvas, next) {
      var base = new Image();
      base.onload = function () { ctx.drawImage(base, 0, 0, canvas.width, canvas.height); next(); };
      base.onerror = function () { next(); };
      base.src = annoBaseSrc;
    }, 1, function (canvas) {
      if (annoCloneEl !== expected) return; // lightbox moved on to another image
      try { annoCloneEl.src = canvas.toDataURL('image/png'); }
      catch (e) { /* tainted canvas — keep the plain image */ }
    });
  }

  function annoCopyImage() {
    var clone = annoCloneEl;
    if (!clone) return;
    var isImg = clone.tagName === 'IMG';
    annoComposite(function (ctx, canvas, next) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      var base = new Image();
      base.onload = function () { ctx.drawImage(base, 0, 0, canvas.width, canvas.height); next(); };
      base.onerror = function () { next(); };
      base.src = isImg ? (annoBaseSrc || clone.src)
        : 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(clone));
    }, isImg ? 1 : 2, function (canvas) {
      try {
        canvas.toBlob(function (blob) {
          if (!blob || typeof ClipboardItem === 'undefined' || !navigator.clipboard || !navigator.clipboard.write) return;
          navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).catch(function () {});
        }, 'image/png');
      } catch (e) { /* clipboard unavailable */ }
    });
  }

  // After Esc the drawings stay visible on the inline figure: a same-viewBox
  // overlay svg over the source element. In-memory only — gone on reload.
  function annoSyncInline() {
    var node = annoSourceNode;
    if (!node) return;
    var visual = lightboxSourceOf(node);
    if (!visual || !visual.parentNode) return;
    var wrap = visual.closest ? visual.closest('.anno-inline-wrap') : null;
    var shapes = annoShapes;
    if (!shapes.length) {
      if (wrap) {
        var old = wrap.querySelector('svg.anno-inline');
        if (old) wrap.removeChild(old);
      }
      return;
    }
    if (!wrap) {
      wrap = document.createElement('span');
      wrap.className = 'anno-inline-wrap';
      visual.parentNode.insertBefore(wrap, visual);
      wrap.appendChild(visual);
    }
    var overlay = wrap.querySelector('svg.anno-inline');
    if (!overlay) {
      overlay = document.createElementNS(ANNO_NS, 'svg');
      overlay.setAttribute('class', 'anno-inline');
      wrap.appendChild(overlay);
    }
    overlay.setAttribute('viewBox', '0 0 ' + lightboxNaturalW + ' ' + lightboxNaturalH);
    while (overlay.firstChild) overlay.removeChild(overlay.firstChild);
    annoEnsureDefs(overlay);
    shapes.forEach(function (shape) { overlay.appendChild(annoShapeEl(shape)); });
  }

  function setAnnoMode(mode) {
    annoMode = (annoMode === mode) ? null : mode;
    if (annoMode !== 'm') annoSelected = null;
    Object.keys(annoToolButtons).forEach(function (key) {
      annoToolButtons[key].classList.toggle('is-active', key === annoMode);
      annoToolButtons[key].setAttribute('aria-pressed', key === annoMode ? 'true' : 'false');
    });
    if (annoSvg) annoSvg.style.pointerEvents = annoMode ? 'auto' : 'none';
    if (lightboxStage) {
      if (annoMode === 'f' || annoMode === 'e' || annoMode === 'r') {
        lightboxStage.setAttribute('data-anno-cursor', 'draw');
      } else {
        lightboxStage.removeAttribute('data-anno-cursor');
      }
    }
    annoRedraw();
  }

  function annoPoint(event) {
    var rect = annoSvg.getBoundingClientRect();
    var scale = rect.width > 0 ? lightboxNaturalW / rect.width : 1;
    return { x: (event.clientX - rect.left) * scale, y: (event.clientY - rect.top) * scale };
  }

  function annoCancelDraft() {
    if (!annoDraft) return;
    if (annoDraft.el && annoDraft.el.parentNode) annoDraft.el.parentNode.removeChild(annoDraft.el);
    annoDraft = null;
  }

  function annoPointerDown(event) {
    if (!annoMode || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (annoSvg.setPointerCapture) {
      try { annoSvg.setPointerCapture(event.pointerId); } catch (e) { /* detached */ }
    }
    var pt = annoPoint(event);
    if (annoMode === 'm') {
      var handle = event.target.closest ? event.target.closest('[data-anno-handle]') : null;
      var group = event.target.closest ? event.target.closest('g[data-anno-id]') : null;
      if (handle && annoSelected) {
        var corner = Number(handle.getAttribute('data-anno-handle'));
        var box = annoBBox(annoSelected);
        annoDraft = {
          kind: 'resize', shape: annoSelected, corner: corner,
          startBox: box, before: annoGeomOf(annoSelected), moved: false,
          anchor: {
            x: (corner === 0 || corner === 2) ? box.x + box.w : box.x,
            y: (corner === 0 || corner === 1) ? box.y + box.h : box.y,
          },
        };
      } else if (group) {
        annoSelected = annoShapes[Number(group.getAttribute('data-anno-id'))] || null;
        annoDraft = annoSelected ? {
          kind: 'move', shape: annoSelected, start: pt,
          startBox: annoBBox(annoSelected), before: annoGeomOf(annoSelected), moved: false,
        } : null;
        annoRedraw();
      } else {
        annoSelected = null;
        annoRedraw();
      }
      // The baked clone still shows the shape at its old spot — revert to the
      // base image for the gesture; the overlay alone renders the live shapes.
      if (annoDraft && annoCloneEl && annoCloneEl.tagName === 'IMG' && annoBaseSrc) {
        annoCloneEl.src = annoBaseSrc;
      }
      return;
    }
    var shape;
    if (annoMode === 'f') shape = { type: 'path', pts: [[pt.x, pt.y]] };
    else if (annoMode === 'e') shape = { type: 'ellipse', cx: pt.x, cy: pt.y, rx: 0, ry: 0 };
    else if (annoMode === 'l') shape = { type: 'line', x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
    else if (annoMode === 'a') shape = { type: 'arrow', x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
    else shape = { type: 'rect', x: pt.x, y: pt.y, w: 0, h: 0 };
    shape.color = annoColor;
    shape.sw = annoWidth / (lightboxFitZoom || 1);
    annoDraft = { kind: 'draw', shape: shape, start: pt, el: annoShapeEl(shape), clientDist: 0, lastClient: [event.clientX, event.clientY] };
    annoSvg.appendChild(annoDraft.el);
  }

  function annoUpdateDraftEl() {
    var d = annoDraft;
    var fresh = annoShapeEl(d.shape);
    d.el.parentNode.replaceChild(fresh, d.el);
    d.el = fresh;
  }

  function annoPointerMove(event) {
    if (!annoDraft) return;
    var pt = annoPoint(event);
    var d = annoDraft;
    if (d.kind === 'draw') {
      d.clientDist += Math.abs(event.clientX - d.lastClient[0]) + Math.abs(event.clientY - d.lastClient[1]);
      d.lastClient = [event.clientX, event.clientY];
      if (d.shape.type === 'path') {
        d.shape.pts.push([pt.x, pt.y]);
      } else if (d.shape.type === 'line' || d.shape.type === 'arrow') {
        d.shape.x2 = pt.x; d.shape.y2 = pt.y;
      } else if (d.shape.type === 'ellipse') {
        d.shape.cx = (d.start.x + pt.x) / 2; d.shape.cy = (d.start.y + pt.y) / 2;
        d.shape.rx = Math.abs(pt.x - d.start.x) / 2; d.shape.ry = Math.abs(pt.y - d.start.y) / 2;
      } else {
        d.shape.x = Math.min(d.start.x, pt.x); d.shape.y = Math.min(d.start.y, pt.y);
        d.shape.w = Math.abs(pt.x - d.start.x); d.shape.h = Math.abs(pt.y - d.start.y);
      }
      annoUpdateDraftEl();
      return;
    }
    d.moved = true;
    if (d.kind === 'move') {
      var box = d.startBox;
      annoApplyBBox(d.shape, annoBBox(d.shape), {
        x: box.x + (pt.x - d.start.x), y: box.y + (pt.y - d.start.y), w: box.w, h: box.h,
      });
    } else {
      var ax = d.anchor.x;
      var ay = d.anchor.y;
      annoApplyBBox(d.shape, annoBBox(d.shape), {
        x: Math.min(ax, pt.x), y: Math.min(ay, pt.y),
        w: Math.max(1, Math.abs(pt.x - ax)), h: Math.max(1, Math.abs(pt.y - ay)),
      });
    }
    annoRedraw();
  }

  function annoPointerUp() {
    if (!annoDraft) return;
    var d = annoDraft;
    annoDraft = null;
    if (d.kind === 'draw') {
      if (d.el.parentNode) d.el.parentNode.removeChild(d.el);
      var tooSmall = d.clientDist < 4 ||
        (d.shape.type === 'path' && d.shape.pts.length < 2);
      if (!tooSmall) {
        annoPushOp({ kind: 'add', shape: d.shape, index: annoShapes.length });
        annoShapes.push(d.shape);
      }
      annoRedraw();
      return;
    }
    if (d.moved) {
      annoPushOp({ kind: 'geom', shape: d.shape, before: d.before, after: annoGeomOf(d.shape) });
    } else {
      annoBake(); // gesture reverted the clone to the base image — restore it
    }
    annoRedraw();
  }

  function annoSetup(sourceNode) {
    annoSourceNode = sourceNode;
    annoCloneEl = lightboxCanvas.firstElementChild;
    annoBaseSrc = (annoCloneEl && annoCloneEl.tagName === 'IMG') ? annoCloneEl.src : null;
    annoShapes = [];
    if (annoStore) {
      annoShapes = annoStore.get(sourceNode);
      if (!annoShapes) { annoShapes = []; annoStore.set(sourceNode, annoShapes); }
    }
    annoUndoStack = [];
    annoRedoStack = [];
    annoSelected = null;
    annoCancelDraft();
    annoStrokeW = Math.max(3, Math.round(Math.max(lightboxNaturalW, lightboxNaturalH) / 300));
    annoSvg = document.createElementNS(ANNO_NS, 'svg');
    annoSvg.setAttribute('class', 'lightbox-anno');
    annoSvg.setAttribute('viewBox', '0 0 ' + lightboxNaturalW + ' ' + lightboxNaturalH);
    annoSvg.addEventListener('pointerdown', annoPointerDown);
    annoSvg.addEventListener('pointermove', annoPointerMove);
    annoSvg.addEventListener('pointerup', annoPointerUp);
    annoSvg.addEventListener('pointercancel', annoPointerUp);
    lightboxCanvas.appendChild(annoSvg);
    annoMode = null;
    setAnnoMode(null);
    if (annoShapes.length) annoBake();
  }

  function buildLightbox() {
    if (lightboxEl) return;
    lightboxEl = document.createElement('div');
    lightboxEl.className = 'lightbox';
    lightboxEl.hidden = true;
    lightboxEl.setAttribute('role', 'dialog');
    lightboxEl.setAttribute('aria-modal', 'true');

    var bar = document.createElement('div');
    bar.className = 'lightbox-bar';
    var hint = document.createElement('span');
    hint.className = 'lightbox-hint';
    hint.textContent = 'Ctrl+滾輪 縮放 · 拖曳 平移 · f/e/r/l/a 繪圖 · m 選取 · Del 刪除 · Ctrl+Z 復原 · Esc 關閉';
    lightboxZoomValue = document.createElement('span');
    lightboxZoomValue.className = 'lightbox-zoom-value';
    lightboxZoomValue.setAttribute('data-lightbox-zoom-value', '');
    bar.appendChild(hint);
    bar.appendChild(lightboxButton('−', '縮小', function () { zoomLightboxBy(1 / LIGHTBOX_STEP); }));
    bar.appendChild(lightboxZoomValue);
    bar.appendChild(lightboxButton('+', '放大', function () { zoomLightboxBy(LIGHTBOX_STEP); }));
    bar.appendChild(lightboxButton('符合', '符合視窗大小', function () { setLightboxZoom(lightboxFitZoom); }));
    bar.appendChild(lightboxButton('1:1', '實際大小', function () { setLightboxZoom(1); }));
    var sep = document.createElement('span');
    sep.className = 'lightbox-sep';
    bar.appendChild(sep);
    [
      ['f', '✎', '手繪 (f)'],
      ['e', '○', '橢圓 (e)'],
      ['r', '▭', '矩形 (r)'],
      ['l', '╱', '直線 (l)'],
      ['a', '↗', '箭頭 (a)'],
      ['m', '✥', '選取／移動 (m)'],
    ].forEach(function (tool) {
      var button = lightboxButton(tool[1], tool[2], function () { setAnnoMode(tool[0]); });
      button.setAttribute('data-anno-tool', tool[0]);
      button.setAttribute('aria-pressed', 'false');
      annoToolButtons[tool[0]] = button;
      bar.appendChild(button);
    });
    ANNO_COLORS.forEach(function (color) {
      var swatch = lightboxButton('', '筆畫顏色 ' + color, function () { setAnnoStyle({ color: color }); });
      swatch.className = 'lightbox-swatch';
      swatch.style.background = color;
      swatch.setAttribute('data-anno-color', color);
      if (color === annoColor) swatch.classList.add('is-active');
      swatch.setAttribute('aria-pressed', color === annoColor ? 'true' : 'false');
      annoStyleButtons.push({ kind: 'color', value: color, button: swatch });
      bar.appendChild(swatch);
    });
    [['細', ANNO_WIDTHS[0]], ['中', ANNO_WIDTHS[1]], ['粗', ANNO_WIDTHS[2]]].forEach(function (width) {
      var button = lightboxButton(width[0], '筆畫粗細 ' + width[1] + 'px', function () { setAnnoStyle({ w: width[1] }); });
      button.setAttribute('data-anno-width', String(width[1]));
      if (width[1] === annoWidth) button.classList.add('is-active');
      button.setAttribute('aria-pressed', width[1] === annoWidth ? 'true' : 'false');
      annoStyleButtons.push({ kind: 'width', value: width[1], button: button });
      bar.appendChild(button);
    });
    var copyButton = lightboxButton('⧉', '複製含標註的圖片', annoCopyImage);
    copyButton.setAttribute('data-anno-copy', '');
    bar.appendChild(copyButton);
    var clearButton = lightboxButton('清除', '清除所有標註', annoClearAll);
    clearButton.setAttribute('data-anno-clear', '');
    bar.appendChild(clearButton);
    bar.appendChild(lightboxButton('✕', '關閉', closeLightbox));

    lightboxStage = document.createElement('div');
    lightboxStage.className = 'lightbox-stage';
    lightboxCanvas = document.createElement('div');
    lightboxCanvas.className = 'lightbox-canvas';
    lightboxStage.appendChild(lightboxCanvas);
    lightboxEl.appendChild(bar);
    lightboxEl.appendChild(lightboxStage);
    document.body.appendChild(lightboxEl);

    var panning = false;
    var panX = 0;
    var panY = 0;
    var panDistance = 0;

    lightboxStage.addEventListener('wheel', function (event) {
      // Plain and shift+wheel stay native scrolling — that is the pan.
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      var rect = lightboxStage.getBoundingClientRect();
      zoomLightboxBy(
        event.deltaY < 0 ? LIGHTBOX_STEP : 1 / LIGHTBOX_STEP,
        event.clientX - rect.left,
        event.clientY - rect.top
      );
    }, { passive: false });

    lightboxStage.addEventListener('mousedown', function (event) {
      if (event.button !== 0) return;
      // With a tool armed the overlay owns pointer events over the artwork.
      if (annoMode && event.target && event.target.closest && event.target.closest('.lightbox-anno')) return;
      panning = true;
      panDistance = 0;
      panX = event.clientX;
      panY = event.clientY;
      lightboxStage.setAttribute('data-panning', '');
      event.preventDefault();
    });
    document.addEventListener('mousemove', function (event) {
      if (!panning) return;
      var dx = event.clientX - panX;
      var dy = event.clientY - panY;
      panX = event.clientX;
      panY = event.clientY;
      panDistance += Math.abs(dx) + Math.abs(dy);
      lightboxStage.scrollLeft -= dx;
      lightboxStage.scrollTop -= dy;
    });
    document.addEventListener('mouseup', function () {
      if (!panning) return;
      panning = false;
      lightboxStage.removeAttribute('data-panning');
    });

    lightboxStage.addEventListener('click', function (event) {
      if (panDistance > 4) return;
      // Only the empty backdrop closes; a click on the artwork must not.
      if (event.target === lightboxStage) closeLightbox();
    });
    lightboxStage.addEventListener('dblclick', function (event) {
      event.preventDefault();
      if (annoMode && event.target && event.target.closest && event.target.closest('.lightbox-anno')) return;
      setLightboxZoom(Math.abs(lightboxZoom - 1) < 0.001 ? lightboxFitZoom : 1);
    });
  }

  function lightboxSourceOf(node) {
    if (node.tagName === 'IMG') return node;
    // A multi-page .drawio bakes every page's <svg> into the DOM (hidden
    // ones included, so page switching needs no engine) — a plain
    // querySelector('svg') returns the FIRST one in document order, which is
    // wrong whenever page 1 isn't the one currently shown. Pick the visible
    // page's svg instead.
    if (node.classList && node.classList.contains('drawio')) {
      var visiblePage = node.querySelector('.drawio-page:not([hidden])');
      if (visiblePage) return visiblePage.querySelector('svg') || node;
    }
    return node.querySelector('svg') || node;
  }

  function lightboxNaturalSize(source) {
    if (source.tagName === 'IMG') {
      return { w: source.naturalWidth || source.clientWidth || 1, h: source.naturalHeight || source.clientHeight || 1 };
    }
    var box = source.viewBox ? source.viewBox.baseVal : null;
    if (box && box.width) return { w: box.width, h: box.height };
    var rect = source.getBoundingClientRect();
    return { w: rect.width || 1, h: rect.height || 1 };
  }

  function openLightbox(node) {
    buildLightbox();
    var source = lightboxSourceOf(node);
    var size = lightboxNaturalSize(source);
    lightboxNaturalW = Math.max(1, Math.round(size.w));
    lightboxNaturalH = Math.max(1, Math.round(size.h));

    var isVector = !!(source.tagName && source.tagName.toLowerCase() === 'svg');
    var clone = source.cloneNode(true);
    // Mermaid scopes its embedded <style> to the svg's #id — dropping the id
    // kills the theme. Rename it instead (avoids a duplicate id) and rewrite
    // the scoped selectors to the new name.
    if (isVector && source.id) {
      var lightboxCloneId = 'lightbox-' + source.id;
      clone.setAttribute('id', lightboxCloneId);
      Array.prototype.forEach.call(clone.querySelectorAll('style'), function (styleEl) {
        styleEl.textContent = styleEl.textContent.split('#' + source.id).join('#' + lightboxCloneId);
      });
    } else {
      clone.removeAttribute('id');
    }
    clone.removeAttribute('class');
    clone.removeAttribute('style');
    clone.removeAttribute('width');
    clone.removeAttribute('height');
    if (isVector && !clone.getAttribute('viewBox')) {
      clone.setAttribute('viewBox', '0 0 ' + lightboxNaturalW + ' ' + lightboxNaturalH);
    }
    while (lightboxCanvas.firstChild) {
      lightboxCanvas.removeChild(lightboxCanvas.firstChild);
    }
    lightboxCanvas.appendChild(clone);
    annoSetup(node);

    lightboxReturnScroll = window.scrollY;
    suppressAnchorCapture = true;
    document.body.setAttribute('data-lightbox-open', '');
    document.documentElement.setAttribute('data-lightbox-open', '');
    lightboxEl.hidden = false;
    lightboxStage.scrollTop = 0;
    lightboxStage.scrollLeft = 0;
    lightboxZoom = 1;
    lightboxFitZoom = computeLightboxFit(isVector);
    setLightboxZoom(lightboxFitZoom);
  }

  function closeLightbox() {
    if (!lightboxIsOpen()) return;
    lightboxEl.hidden = true;
    document.body.removeAttribute('data-lightbox-open');
    document.documentElement.removeAttribute('data-lightbox-open');
    annoCancelDraft();
    annoSyncInline();
    annoSourceNode = null;
    annoCloneEl = null;
    annoBaseSrc = null;
    annoSvg = null;
    annoMode = null;
    setAnnoMode(null);
    while (lightboxCanvas.firstChild) {
      lightboxCanvas.removeChild(lightboxCanvas.firstChild);
    }
    window.scrollTo(window.scrollX, lightboxReturnScroll);
    window.requestAnimationFrame(function () {
      suppressAnchorCapture = false;
      captureScrollAnchor();
    });
  }

  if (contentEl) {
    contentEl.addEventListener('click', function (event) {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      var target = (event.target && event.target.closest) ? event.target.closest(LIGHTBOX_TARGETS) : null;
      // The box of a diagram that could not be drawn holds text, not a picture.
      if (!target || target.querySelector('.diagram-error')) return;
      // A linked image is a link first.
      if (target.closest('a[href]')) return;
      event.preventDefault();
      openLightbox(target);
    });
  }

  document.addEventListener('keydown', function (event) {
    if (!lightboxIsOpen()) return;
    var key = event.key.toLowerCase();
    if ((event.ctrlKey || event.metaKey) && key === 'z' && !event.shiftKey) {
      event.preventDefault(); annoUndo(); return;
    }
    if ((event.ctrlKey || event.metaKey) && (key === 'y' || (key === 'z' && event.shiftKey))) {
      event.preventDefault(); annoRedo(); return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      // Layered: cancel an in-progress draw, then drop the selection, then close.
      if (annoDraft) { annoCancelDraft(); annoRedraw(); return; }
      if (annoSelected) { annoSelected = null; annoRedraw(); return; }
      closeLightbox();
      return;
    }
    if (key === 'f' || key === 'e' || key === 'r' || key === 'l' || key === 'a' || key === 'm') {
      event.preventDefault(); setAnnoMode(key); return;
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault(); annoDeleteSelected(); return;
    }
    if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomLightboxBy(LIGHTBOX_STEP); return; }
    if (event.key === '-' || event.key === '_') { event.preventDefault(); zoomLightboxBy(1 / LIGHTBOX_STEP); return; }
    if (event.key === '0') { event.preventDefault(); setLightboxZoom(lightboxFitZoom); return; }
    if (event.key === '1') { event.preventDefault(); setLightboxZoom(1); }
  });

  window.addEventListener('resize', function () {
    if (!lightboxIsOpen()) return;
    var shown = lightboxCanvas.firstElementChild;
    lightboxFitZoom = computeLightboxFit(!!(shown && shown.tagName.toLowerCase() === 'svg'));
  });

  // v3.12.0: copy button on fenced code (renderer.code emits it; edit mode
  // does not). Delegated from document, so the edit page's wholesale
  // re-render of .content needs no rebind. The clipboard API first; then
  // execCommand over a selection of the code; and when both are refused the
  // code stays selected and the button says which keys to press.
  var CODE_COPY_RESET_MS = 2000;
  var CODE_COPY_DONE = '${READER_ICONS.check}<span>已複製</span>';
  var CODE_COPY_KEYS = /Mac|iPhone|iPad/.test(navigator.platform || '') ? '請按 Cmd+C' : '請按 Ctrl+C';
  function showCodeCopyResult(btn, wrap, ok) {
    if (btn.__md2docIcon === undefined) btn.__md2docIcon = btn.innerHTML;
    clearTimeout(btn.__md2docReset);
    wrap.classList.toggle('is-copied', ok);
    wrap.classList.toggle('is-manual', !ok);
    btn.innerHTML = ok ? CODE_COPY_DONE : '<span>' + CODE_COPY_KEYS + '</span>';
    btn.setAttribute('aria-label', ok ? '已複製' : CODE_COPY_KEYS);
    btn.__md2docReset = setTimeout(function () {
      wrap.classList.remove('is-copied', 'is-manual');
      btn.innerHTML = btn.__md2docIcon;
      btn.setAttribute('aria-label', '複製程式碼');
    }, CODE_COPY_RESET_MS);
  }
  function copyCodeBlock(btn) {
    var wrap = btn.closest('.code-block');
    var code = wrap && wrap.querySelector('pre > code');
    if (!code) return;
    function bySelection() {
      var range = document.createRange();
      range.selectNodeContents(code);
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      if (ok) sel.removeAllRanges();
      showCodeCopyResult(btn, wrap, ok);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code.textContent).then(function () {
        showCodeCopyResult(btn, wrap, true);
      }, bySelection);
    } else {
      bySelection();
    }
  }
  document.addEventListener('click', function (event) {
    var btn = event.target.closest && event.target.closest('.code-block > .code-copy');
    if (btn) copyCodeBlock(btn);
  });
})();
</script>
${secSourceTags}${figureIdTag}</body>
</html>`;

  const gvHtml = await bakeGraphviz(html, false, opts.report);
  // editMode's bodyHtml is already baked per-part above; re-baking here is a
  // short-circuit no-op (bakeGraphviz bails out when there's no
  // data-graphviz-src left). Non-editMode bodyHtml is baked here as before.
  // The same diagrams a second time: their warnings are already printed.
  const gvBody = await bakeGraphviz(bodyHtml, true);
  // v3.4.0 §4: same short-circuit story for drawio. editMode already baked
  // every part above, so both calls below are no-ops there (no browser is
  // opened) — this is only load-bearing for the non-editMode
  // `bodyHtml = marked.parse(md)` path, which never went through the
  // per-part loop. `html` and `bodyHtml` share the same placeholders (html
  // embeds bodyHtml), so both bakes share one lazily-opened browser instead
  // of paying for two. v3.23.0: and both share drawioMemo, so the second
  // bake draws nothing: every diagram in bodyHtml was drawn for html.
  const drawioBrowser = callerBrowser || makeLazyBrowserRef();
  let bakedHtml, bakedBody;
  try {
    bakedHtml = await bakeDrawio(gvHtml, drawioBrowser, drawioMemo, false, false, opts.report);
    bakedBody = await bakeDrawio(gvBody, drawioBrowser, drawioMemo, false, true);
    // Mermaid drawn now, light and dark, in the same lazily opened browser.
    // Not in edit mode: the editor redraws live and keeps the engine for its
    // preview. Under noTheme (the light-lock test) the dark template simply
    // goes unused, so both renders keep the same DOM.
    if (!opts.editMode && mermaidJobs.length > 0) {
      const m = await bakeMermaidHtml(bakedHtml, bakedBody, mermaidJobs, drawioBrowser, opts.report);
      if (m) { bakedHtml = m.html; bakedBody = m.body; }
    }
  } finally {
    if (!callerBrowser) await drawioBrowser.closeIfOpen();
  }
  // v3.9.0 dark mode: a post-pass over the finished reader HTML (lib/theme/).
  // v3.10.0: edit mode is themed too. noTheme is an internal switch for the light-lock test.
  if (!opts.noTheme) bakedHtml = applyReaderTheme(bakedHtml);
  // The file a reader is handed leaves out what only the edit page or a developer uses.
  if (!opts.editMode) bakedHtml = slimReaderPage(bakedHtml);
  return {
    html: bakedHtml, bodyHtml: bakedBody, parts, blocks,
    // v3.4.0 batch2 Task 6: an added field, not a shape change to the four
    // existing ones — every call site destructures the specific keys it
    // wants (checked across lib/editor/server.js and test/*.js), none reads
    // the object as a whole, so an addition here is backward compatible.
    drawioRefs: Array.from(drawioRefs, ([p, stamp]) => ({ path: p, stamp })),
    // Edit mode's live outline (see liveToc above); /api/render passes it on.
    toc: liveToc,
    // v3.30.0: an edit-mode mermaid host still being baked in the background.
    mermaidPending: editMermaidPending,
  };
}
// v3.15.0 B2 fix round 1 (R61): the resolved engine paths, so the editor
// server's on-demand GET /api/lib/<name> serves exactly what this file inlines
// instead of resolving them a second time.
const diagramEnginePaths = { mermaid: localMermaidJs, wavedrom: localWaveDromJs, wavedromSkin: localWaveDromSkin };
module.exports = {
  renderMarkdown, buildKatexStyleTag, diagramEnginePaths, renderDotSvg, createBakeBrowser,
  makeLazyBrowserRef, waveDocIsDrawable, bakeStats: () => ({ browserLaunches }),
  EXIT_NO_BROWSER, pdfFooterTemplate, firstH1Text, PRINT_EXTRAS_FN, withPdfAuthor,
};

// Index of the first "{" in dot source that opens the graph body: not inside a
// double-quoted string, a // or /* */ comment, a line starting with # (dot
// treats it as preprocessor output), or an HTML-like <...> id. -1 if none.
function firstDotBrace(src) {
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '"') {
      i++;
      while (i < n && src[i] !== '"') i += src[i] === '\\' ? 2 : 1;
      i++;
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++;
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? n : end + 2;
    } else if (c === '#' && (i === 0 || src[i - 1] === '\n')) {
      while (i < n && src[i] !== '\n') i++;
    } else if (c === '<') {
      let depth = 0;
      while (i < n) {
        if (src[i] === '<') depth++;
        else if (src[i] === '>' && --depth === 0) break;
        i++;
      }
      i++;
    } else if (c === '{') {
      return i;
    } else {
      i++;
    }
  }
  return -1;
}

// One dot path for the bake and the editor preview. Ask the library each time:
// it keeps its instance and drops it after an error, and an instance kept here
// drew nothing right after a crash (v3.50.1).
function loadGraphviz() {
  const { Graphviz } = require('@hpcc-js/wasm-graphviz');
  // A failed load must not poison the cache: the next call tries again.
  return Graphviz.load().catch((e) => { Graphviz.unload(); throw e; });
}
// The engine broke down, which says nothing about the author's syntax.
const GRAPHVIZ_CRASH = /\bunreachable\b|Aborted|out of bounds|signature mismatch|call stack/i;
// Graphviz 16.1.2 breaks down on some graphs with splines=ortho (opposite edges
// with an xlabel, for one). Only a fresh engine says so: one that has drawn such
// lines before draws them with an edge missing or an arrow to nowhere. So each
// is laid out by a fresh engine (about 30 ms), and one that breaks it is drawn
// with polyline edges instead, every edge in place; `onRedrawn` is told.
const dropGraphviz = () => { require('@hpcc-js/wasm-graphviz').Graphviz.unload(); drewOrtho = false; };
let drewOrtho = false;
async function layDot(src, onRedrawn) {
  const ortho = /ortho/i.test(src);
  let gv = await loadGraphviz();
  // Asked again after every wait: the edit page lays several diagrams out at once.
  while (ortho && drewOrtho) { dropGraphviz(); gv = await loadGraphviz(); }
  if (ortho) drewOrtho = true;
  try {
    return gv.dot(src);
  } catch (e) {
    // After a crash the library's own clean-up fails before it gets this far.
    dropGraphviz();
    const end = src.lastIndexOf('}');
    if (!GRAPHVIZ_CRASH.test(e.message) || !ortho || end < 0) throw e;
    let svg;
    try { svg = (await loadGraphviz()).dot(src.slice(0, end) + '\nsplines=polyline;' + src.slice(end)); } catch (_) { dropGraphviz(); throw e; }
    if (onRedrawn) onRedrawn();
    return svg;
  }
}
async function renderDotSvg(dotSrc, onRedrawn) {
  // Graphviz measures label widths with the font it lays out in, and with
  // no fontname that is Times, whose metrics are narrower than the sans
  // the SVG is drawn in -- so labels overflowed their boxes. Declare
  // Helvetica BEFORE layout, right after the first brace; a fontname the
  // author writes later in the source still wins. Exactly "Helvetica":
  // a "Helvetica,sans-Serif" family list falls back to Times widths.
  const at = firstDotBrace(dotSrc);
  const laidOut = at < 0 ? dotSrc : dotSrc.slice(0, at + 1) +
    ' graph [fontname="Helvetica"]; node [fontname="Helvetica"]; edge [fontname="Helvetica"]; ' + dotSrc.slice(at + 1);
  let laid;
  try {
    laid = await layDot(laidOut, onRedrawn);
  } catch (injectErr) {
    // Injection must never turn a valid graph into an error: lay the
    // original source out as the author wrote it.
    if (laidOut === dotSrc) throw injectErr;
    laid = await layDot(dotSrc, onRedrawn);
  }
  return laid
    .replace(/<\?xml[^>]*\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/g, '')
    // drop graphviz's "Generated by graphviz" banner comment so the div and <svg> are adjacent
    .replace(/<!--[\s\S]*?-->/g, '')
    // v3.8.0: graphviz falls back to Times when no fontname is set. The
    // injection above makes Helvetica the layout font, so this rewrite
    // now only touches an author's explicit Times-Roman, or a figure
    // whose injection fell back to the original source; other explicit
    // fontnames are untouched.
    .replace(/font-family="Times,serif"/g, 'font-family="Helvetica,sans-Serif"')
    .trim();
}

// Render every deferred dot/graphviz placeholder to inline SVG using the
// in-process WASM engine. Loads the WASM module only when at least one dot
// block exists, so text-only docs pay nothing.
// v3.30.0 (perf): each distinct dot source is laid out once per process.
// renderDotSvg is a pure function of the source (the same bytes every call,
// a unit row checks it), and the editor re-rendered every diagram of the
// document on every commit. Oldest entry dropped past the bound; a failed
// layout is not kept (it warns again, as before).
const DOT_SVG_MEMO_MAX = 256;
const dotSvgMemo = new Map();
async function bakeGraphviz(htmlStr, quiet, report) {
  if (!GRAPHVIZ_PLACEHOLDER.probe.test(htmlStr)) return htmlStr;
  try {
    require('@hpcc-js/wasm-graphviz');
  } catch (e) {
    console.error('[ERROR] @hpcc-js/wasm-graphviz not installed — run `npm install`:', e.message);
    return htmlStr;
  }
  // A WASM load failure throws, as it always did; only a per-block render
  // failure turns that block into the error box.
  await loadGraphviz();
  const jobs = [];
  htmlStr.replace(GRAPHVIZ_PLACEHOLDER.re, (m, b64) => {
    jobs.push(Buffer.from(b64, 'base64').toString('utf8'));
    return m;
  });
  const out = [];
  for (const dotSrc of jobs) {
    try {
      let drawn = dotSvgMemo.get(dotSrc);
      if (drawn === undefined) {
        drawn = { redrawn: false };
        drawn.svg = await renderDotSvg(dotSrc, () => { drawn.redrawn = true; });
        if (dotSvgMemo.size >= DOT_SVG_MEMO_MAX) dotSvgMemo.delete(dotSvgMemo.keys().next().value);
        dotSvgMemo.set(dotSrc, drawn);
      }
      if (drawn.redrawn && !quiet) {
        say(report, '[WARN] Graphviz diagram ' + (out.length + 1) + ' is drawn without right-angle lines: the drawing engine crashes on splines=ortho here',
          { code: 'graphviz-lines', src: dotSrc });
      }
      out.push(`<div class="graphviz">${drawn.svg}</div>`);
    } catch (err) {
      const crashed = GRAPHVIZ_CRASH.test(err.message);
      const e = crashed ? new Error('the drawing engine crashed on this diagram; its syntax may be right') : err;
      if (!quiet) {
        say(report, '[WARN] Graphviz diagram ' + (out.length + 1) + ' not drawn (' + String(e.message).trim() +
          '): its source is shown instead', { code: crashed ? 'graphviz-crash' : 'graphviz-syntax', src: dotSrc, reason: String(e.message).trim(),
          line: diagramPage.dotErrorLine(dotSrc, e.message) });
      }
      out.push('<div class="graphviz">' +
        diagramPage.errorHtml('Graphviz', dotSrc, diagramPage.dotErrorLine(dotSrc, e.message)) + '</div>');
    }
  }
  let i = 0;
  return htmlStr.replace(GRAPHVIZ_PLACEHOLDER.re, () => out[i++]);
}

let browserLaunches = 0;   // read by the tests through bakeStats()
// v3.22.1: the sandbox stays on where it works; see lib/chromium.js.
function launchBrowser(puppeteer, extra) {
  browserLaunches++;
  return require('./chromium.js').launchChromium(puppeteer, { launchOptions: extra });
}

// v3.4.0 §4. A document with no drawio reference must not pay for opening
// Chromium. `get()` launches on its first call only (and every later caller
// awaits the same promise, so a document with several drawio placeholders
// still opens exactly one browser); `closeIfOpen()` closes it only if `get()`
// was ever actually called.
function makeLazyBrowserRef() {
  let browserPromise = null;
  return {
    get() {
      if (!browserPromise) {
        const puppeteer = require('puppeteer');
        browserPromise = launchBrowser(puppeteer);
      }
      return browserPromise;
    },
    async closeIfOpen() {
      if (!browserPromise) return;
      // A launch that failed (no Chromium, or a PUPPETEER_EXECUTABLE_PATH
      // naming nothing) leaves nothing to close. Every bake that asked for
      // the browser has already caught that rejection and drawn its
      // drawio-failed placeholder; rethrowing it here would fail the whole
      // render, the edit page included (issue #93).
      let browser;
      try {
        browser = await browserPromise;
      } catch (_) {
        return;
      }
      await browser.close();
    },
  };
}

// v3.23.0 (perf): the editor server's bake browser, the same get() contract
// as makeLazyBrowserRef() but kept open between renders (a commit on a spec
// with draw.io references paid a Chromium launch and a viewer page for every
// /api/render) until close(). A browser that goes away (crash, killed) is
// forgotten on 'disconnected', and the next get() launches a new one, the
// way lib/editor/dot-preview.js recreates its worker. A failed launch is not
// kept either: the next render tries again, as each render did before.
// closeIfOpen() is a no-op, so a render that is handed this ref never closes
// it; close() is the server's.
//
// Signals. puppeteer's own handlers (on by default) would change what a
// signal does to the editor process for as long as this browser lives, i.e.
// the whole session: its SIGTERM / SIGHUP handler closes the browser and
// does NOT exit (measured: `kill <pid>` left the edit server running until
// its never-opened timeout), and its SIGINT handler exits 130 ahead of
// cli.js's own Ctrl+C path. So they are off, and SESSION_SIGNALS below does
// the one thing still needed: when nothing else listens for the signal, kill
// Chromium and re-raise it, so the process ends by the signal's default
// action exactly as it did before (a process killed by a signal runs no
// 'exit' handler, and Chromium would outlive it). When something else
// listens (cli.js's SIGINT), that listener decides; puppeteer's 'exit' hook
// kills Chromium when the process does exit.
const SESSION_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
function createBakeBrowser() {
  let browserPromise = null;
  let closed = false;
  return {
    get() {
      if (closed) return Promise.reject(new Error('the bake browser is closed'));
      if (!browserPromise) {
        const p = launchBrowser(require('puppeteer'),
          { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
        browserPromise = p;
        p.then((browser) => {
          const onSignal = (sig) => {
            if (process.listenerCount(sig) > 1) return;
            const proc = browser.process();
            if (proc) { try { proc.kill('SIGKILL'); } catch (_) { /* already gone */ } }
            unhook();
            process.kill(process.pid, sig);
          };
          const unhook = () => SESSION_SIGNALS.forEach((sig) => process.removeListener(sig, onSignal));
          SESSION_SIGNALS.forEach((sig) => process.on(sig, onSignal));
          browser.on('disconnected', () => {
            unhook();
            if (browserPromise === p) browserPromise = null;
          });
        }, () => { if (browserPromise === p) browserPromise = null; });
      }
      return browserPromise;
    },
    async closeIfOpen() {},
    async close() {
      closed = true;
      const p = browserPromise;
      browserPromise = null;
      if (!p) return;
      try { await (await p).close(); } catch (_) { /* never launched, or already gone */ }
    },
  };
}

// Render every deferred drawio placeholder to inline SVG using a headless
// Chromium running the vendored drawio viewer (lib/drawio.js). A reference
// without a fragment carries every page, so switching pages client-side is a pure `hidden`-attribute toggle with no
// engine involved — see lib/drawio.js's own comment on why a Node-side XML
// parser can't substitute for the real layout engine.
function drawioFailedHtml(kind, reason) {
  const msg = (kind + ' 圖無法渲染：' + reason)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<div class="drawio drawio-failed"><p>${msg}</p></div>`;
}

// A paragraph that holds nothing but drawings loses its <p>. A <p> cannot hold
// a <div>, so the browser closed it early and left an empty paragraph above the
// drawing (and one below): on the edit page that empty line took the text caret
// and the block handle instead of the drawing.
const DRAWIO_ONLY_PARAGRAPH = new RegExp(
  '<p>((?:\\s*' + DRAWIO_PLACEHOLDER.re.source.replace(/\((?!\?)/g, '(?:') + ')+)\\s*</p>', 'g');

// `edit`: the box also says which pages the file has (data-ed-sheets), for the
// edit page's 分頁 menu: { names, refs, at }, `at` the page asked for, -1 for all
// of them, -2 for one that is not there.
async function bakeDrawio(htmlStr, browserRef, memo, edit, quiet, report) {
  if (!DRAWIO_PLACEHOLDER.probe.test(htmlStr)) return htmlStr;
  htmlStr = htmlStr.replace(DRAWIO_ONLY_PARAGRAPH, (m, boxes) => boxes);

  // replace()'s callback can't be async, so collect the jobs first and apply
  // them (each with its own possible browser-page await) afterwards.
  const jobs = [];
  htmlStr.replace(DRAWIO_PLACEHOLDER.re, (m, b64, pageIdx, kind, only, altB64) => {
    jobs.push({
      m,
      b64,
      kind,
      only: only !== '0',
      missing: only === '2',
      pageIdx: Number(pageIdx),
      alt: Buffer.from(altB64, 'base64').toString('utf8'),
    });
    return m;
  });

  for (const job of jobs) {
    const bytes = Buffer.from(job.b64, 'base64');
    const isVsdx = job.kind === 'vsdx';
    const xml = isVsdx ? '' : bytes.toString('utf8');
    const memoKey = isVsdx ? 'vsdx:' + job.b64 : xml;
    let svgs = memo ? memo.get(memoKey) : undefined;
    let browserUp = false;
    if (!svgs) try {
      // One document shares one browser: browserRef.get() only really opens
      // Chromium on its first call.
      const bakeOpts = { browser: await browserRef.get() };
      browserUp = true;
      svgs = isVsdx ? await drawio.bakeVsdxSvg(bytes, bakeOpts) : await drawio.bakeDrawioSvg(xml, bakeOpts);
      if (memo) memo.set(memoKey, svgs);
    } catch (e) {
      // page.evaluate() can reject with a plain string rather than an Error
      // (observed: puppeteer surfacing a serialization failure as "buffer
      // error") — e.message would silently read as "undefined" then.
      const reason = require('./chromium.js').firstLine(e);
      if (!quiet) {
        say(report, `[WARN] ${isVsdx ? 'visio' : 'drawio'} render failed: ${reason}` +
          (browserUp ? '' : ' — drawing it needs a browser; ' + require('./chromium.js').browserRemedy(e)),
        { code: browserUp ? 'drawing-failed' : 'no-browser', b64: job.b64, reason });
      }
      // A silent blank is the most expensive failure this project has learned
      // from (v3.3.0) — leave a visible placeholder naming the error instead.
      // Without the browser's own message: it names a path on this machine.
      const failed = drawioFailedHtml(isVsdx ? 'Visio' : 'drawio', browserUp ? reason : 'no browser could be started');
      // The callback form, NOT a replacement string: `failed` is generated
      // content (a renderer error message), and String.replace() interprets
      // $$ / $& / $` / $' inside a replacement STRING even when the pattern
      // is a plain string. A callback's return value is never re-scanned.
      // See the same note on the success path below.
      htmlStr = htmlStr.replace(job.m,
        () => failed);
      continue;
    }
    const pages = isVsdx
      ? vsdx.pagesOf(vsdx.readZip(bytes)).filter((p) => !p.background)
      : drawio.pageNamesOf(xml);
    let names = isVsdx ? pages.map((p) => p.name) : pages;
    let shown = job.pageIdx;
    const sheets = edit ? ' data-ed-sheets="' + Buffer.from(JSON.stringify({ names, refs: drawio.pageRefsOf(pages),
      at: job.missing ? -2 : job.only ? shown : -1 }), 'utf8').toString('base64') + '"' : '';
    if (job.only) {
      names = [names[shown]];
      svgs = [svgs[shown]];
      shown = 0;
    }
    const inner = svgs.map((svg, i) =>
      `<div class="drawio-page"${i === shown ? '' : ' hidden'}` +
      (names.length >= 2 ? ` data-page-name="${escapeAttrValue(names[i] || String(i + 1))}"` : '') + `>${svg}</div>`).join('');
    // Page names may contain any character (commas and quotes included), so
    // they travel as base64-encoded JSON rather than a delimited string — a
    // delimiter breaks on both "two names glued together" and "a name that
    // happens to contain the delimiter", and a literal control character
    // living in the document is invisible to boot.
    const attr = Buffer.from(JSON.stringify(names), 'utf8').toString('base64');
    // v3.4.0 batch2 final review R5 — the author already wrote a name in
    // `![Architecture overview](arch.drawio)`; give the baked box that name.
    // The role differs by page count on purpose: a multi-page box has the
    // sheet bar's <button>s appended INSIDE it at runtime, and role="img"
    // would take them off the accessibility tree entirely, so those boxes get
    // role="group" — also nameable, children still exposed. No alt text means
    // no attributes at all: an empty accessible name is worse than none.
    const named = job.alt
      ? ` role="${names.length >= 2 ? 'group' : 'img'}" aria-label="${job.alt}"`
      : '';
    // v3.4.0 batch2 final review B2 — the callback form is load-bearing.
    // `inner` is the baked SVG, i.e. arbitrary diagram text, and a
    // replacement STRING has $$ / $& / $` / $' interpreted in it even when
    // the pattern is a plain string: a `$$` label silently collapsed to a
    // single `$`, and a `$&` label (the byte sequence any label with `$`
    // before `&` produces once the SVG escapes the `&`) spliced this very
    // placeholder — the whole .drawio file's base64 — into the middle of a
    // <text> element. bakeGraphviz() above was always a callback; this is the
    // same rule. Keep it a callback.
    htmlStr = htmlStr.replace(job.m,
      () => `<div class="drawio" data-drawio-pages="${attr}"${sheets}${named}>${inner}</div>`);
  }
  return htmlStr;
}

// ── Open-time diagram drawing moved to render time (reader only) ────────────
// A large spec spent 500-700ms of main thread after load drawing its WaveDrom
// and Mermaid diagrams in the browser, and carried 3.4MB of engine for it.
// Both are now drawn here and the reader ships static SVG, like Graphviz.

// WaveDrom, in Node. renderAny / onml are the very functions the browser's
// WaveDrom.ProcessAll() runs (process-all.js -> render-wave-element.js ->
// create-element.js), with the same index and the same notFirstSignal, and
// text widths come from the engine's own char-width table, so the svg is the
// one the browser would have drawn. The sources are parsed by the editor's
// codec, never eval'd: the browser evals them in the reader's sandbox, but
// here eval would run an author's JavaScript on the converting machine.
// Returns null to leave the whole document to the browser (ProcessAll numbers
// every diagram of the page, so it is all or nothing): a source the codec
// cannot read, one ProcessAll would answer with its own error text, a
// wavedrom engine overridden by WAVEDROM_JS / WAVEDROM_SKIN_JS, or a body
// holding a type="wavedrom" element that is not one of ours.
let waveNodeEngine;
function loadWaveNodeEngine() {
  if (waveNodeEngine === undefined) {
    waveNodeEngine = null;
    if (!process.env.WAVEDROM_JS && !process.env.WAVEDROM_SKIN_JS) {
      try {
        waveNodeEngine = {
          // The package's own entry (wavedrom 3.6+ exports no deep lib/ path).
          renderAny: require('wavedrom').renderAny,
          stringify: require('onml/stringify.js'),
          skin: require('wavedrom/skins/default.js'),
        };
      } catch (_) { waveNodeEngine = null; }
    }
  }
  return waveNodeEngine;
}
function waveDocIsDrawable(doc) {
  // eva.js's semantic checks: anything it would turn into an error lane stays live.
  if (Object.prototype.toString.call(doc) !== '[object Object]') return false;
  if (doc.signal) return Array.isArray(doc.signal);
  if (doc.assign) return Array.isArray(doc.assign);
  return !!doc.reg;
}
// The tag a wavedrom fence becomes. A script tag ends at the first closing tag whatever
// stands round it, so a source holding one (or a comment opener, which hides the real
// end) would put the rest of itself on the page as HTML: those `<` are written \u003c,
// the same character to every reader of a WaveJSON string, and the source as the author
// wrote it goes into data-md2doc-raw for the error box (waveSource() in diagram-page.js).
// A source the codec cannot read is left to the engine in the page, which names no
// line: the line travels with it.
function waveScript(code) {
  // A backslash of the author's own right before it (\<, the same `<`) goes with it.
  const safe = code.replace(/(\\*)<(?=\/?script|!--)/gi, (m, b) => (b.length % 2 ? b.slice(1) : b) + '\\u003c');
  const read = waveCodec.parseSource(code);
  const line = read.ok ? 0 : diagramPage.waveErrorLine(code, read.message);
  return '\n<script type="WaveDrom"' + (line ? ' data-md2doc-line="' + line + '"' : '') +
    (safe === code ? '' : ' data-md2doc-raw="' + escapeAttrValue(code).replace(/\n/g, '&#10;') + '"') + '>\n' + safe + '\n</script>\n';
}
function bakeWaveDromBody(body, sources) {
  const engine = loadWaveNodeEngine();
  if (!engine || sources.length === 0) return null;
  const typed = body.match(/type\s*=\s*["']?wavedrom\b/gi) || [];
  if (typed.length !== sources.length) return null;
  const docs = [];
  for (const src of sources) {
    const parsed = waveCodec.parseSource(src);
    if (!parsed.ok || !waveDocIsDrawable(parsed.doc)) return null;
    docs.push(parsed.doc);
  }
  let out = '';
  let from = 0;
  // ProcessAll's two flags (wavedrom 3.6+): signal before assign; a reg shares nothing.
  let notFirstSignal = false;
  let notFirstAssign = false;
  for (let i = 0; i < sources.length; i++) {
    // The exact string renderer.code emitted for this fence, found in order.
    const emitted = waveScript(sources[i]);
    const at = body.indexOf(emitted, from);
    if (at < 0) return null;
    let svg;
    try {
      const tree = engine.renderAny(i, docs[i], engine.skin, notFirstSignal, notFirstAssign);
      // create-element.js sets these two, then parses the string as XML:
      // an XML parser lists namespace declarations before the other
      // attributes, so that is the order the browser's svg carries them in.
      const attrs = tree[1];
      attrs.xmlns = 'http://www.w3.org/2000/svg';
      attrs['xmlns:xlink'] = 'http://www.w3.org/1999/xlink';
      const ns = {};
      const rest = {};
      for (const k of Object.keys(attrs)) (k === 'xmlns' || k.indexOf('xmlns:') === 0 ? ns : rest)[k] = attrs[k];
      tree[1] = Object.assign(ns, rest);
      svg = engine.stringify(tree);
    } catch (e) {
      return null;
    }
    if (docs[i].signal) notFirstSignal = true;
    else if (docs[i].assign) notFirstAssign = true;
    out += body.slice(from, at) + '\n<div id="WaveDrom_Display_' + i + '">' + svg + '</div>\n';
    from = at + emitted.length;
  }
  return out + body.slice(from);
}

// Mermaid needs a DOM to measure its labels, so it is drawn in the headless
// Chromium that bakeDrawio uses (one lazily opened browser per document).
// Both themes are drawn exactly as lib/theme/runtime.js draws them live:
// light with mermaid.run over the hosts (so a broken diagram keeps mermaid's
// own error box), dark with mermaid.render per diagram, its svg marked
// data-md2doc-live like drawDark marks it. The light render fills the host;
// the dark one waits in a <template data-md2doc-mermaid-dark> right after it,
// and the runtime swaps the two as markup (no engine on the page). A diagram
// whose dark render failed has no template: the runtime shows its light render
// recoloured, as drawDark does. Returns null, leaving the engine embedded and
// the drawing to the browser, when the page holds a mermaid host that is not
// one of ours, or Chromium cannot be had (no puppeteer, no browser binary).
function escapeAttrValue(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
async function renderMermaidSvgs(sources, browserRef, bodyStyle) {
  const { MERMAID_LIGHT_VARS, MERMAID_DARK_VARS } = require('./theme/tokens');
  const browser = await browserRef.get();
  const page = await browser.newPage();
  try {
    // The reader body's font, size and line height: mermaid measures labels
    // (a sequence diagram's height above all) in a scratch node under <body>,
    // so a bare page draws a different diagram than the reader did.
    // Width-driven diagrams (gantt) take the width of what they are drawn in:
    // light ones the host's, dark ones the scratch column mermaid.render is
    // handed (#md2doc-bake-dark, as wide as the hosts' column; v3.35.1: it used
    // to be the body, 1440px, so a dark gantt was laid out 380px wider than its
    // light twin and ran off the reader's column). The reference is the reader
    // at a 1440x900 window with the sidebar open, a 1060px column; a baked
    // diagram keeps that width and shrinks to fit a narrower column instead of
    // re-laying out.
    await page.setViewport({ width: 1440, height: 900 });
    await page.setContent('<!DOCTYPE html><html><head><meta charset="utf-8"><style>body { margin: 0; ' +
      (bodyStyle || '') + ' } #md2doc-bake-col, #md2doc-bake-dark { width: 1060px; }</style></head><body><div id="md2doc-bake-col"></div><div id="md2doc-bake-dark"></div></body></html>');
    await page.addScriptTag({ path: localMermaidJs });
    return await page.evaluate(async (srcs, lightVars, darkVars) => {
      /* global mermaid */
      const cfg = (v) => ({ startOnLoad: false, theme: 'base', themeVariables: v, deterministicIds: true });
      // textContent as the reader's host has it: the source between two newlines.
      const hosts = srcs.map((src) => {
        const d = document.createElement('div');
        d.className = 'mermaid';
        d.textContent = '\n' + src + '\n';
        document.getElementById('md2doc-bake-col').appendChild(d);
        return d;
      });
      mermaid.initialize(cfg(lightVars));
      try { await mermaid.run({ nodes: hosts }); } catch (e) { /* each host holds its error box */ }
      const light = hosts.map((h) => h.innerHTML);
      // Why a source could not be drawn (its host holds mermaid's error box):
      // null, or what mermaid.parse() says ({} when the source reads well).
      const errors = [];
      for (let i = 0; i < srcs.length; i++) {
        const src = srcs[i];
        const svg = hosts[i].querySelector('svg');
        if (svg && svg.getAttribute('aria-roledescription') !== 'error') { errors.push(null); continue; }
        try { await mermaid.parse('\n' + src + '\n'); errors.push({ message: '' }); }
        catch (e) {
          const h = e && e.hash;
          errors.push({ message: String((e && e.message) || e),
            hash: h ? { text: String(h.text || ''), token: h.token, line: h.line, loc: h.loc,
              // An opener left open to the end of the source is told by its closer being expected.
              expected: (h.expected || []).map(String) } : null });
        }
      }
      mermaid.initialize(cfg(darkVars));
      const dark = [];
      for (let i = 0; i < srcs.length; i++) {
        try {
          const res = await mermaid.render('md2doc-mermaid-dark-' + i, '\n' + srcs[i] + '\n', document.getElementById('md2doc-bake-dark'));
          const box = document.createElement('div');
          box.innerHTML = res.svg;
          const svg = box.querySelector('svg');
          if (svg) { svg.setAttribute('data-md2doc-recoloured', ''); svg.setAttribute('data-md2doc-live', ''); }
          dark.push(box.innerHTML);
        } catch (e) {
          const stray = document.getElementById('dmd2doc-mermaid-dark-' + i);
          if (stray && stray.parentNode) stray.parentNode.removeChild(stray);
          dark.push(null);
        }
      }
      return { light, dark, errors };
    }, sources, MERMAID_LIGHT_VARS, MERMAID_DARK_VARS);
  } finally {
    await page.close();
  }
}
// v3.30.0 (perf): the edit page's mermaid hosts, drawn at render time (see
// lib/mermaid-bake.js). Each host the bake drew becomes the reader's baked
// markup (bakeMermaidHtml's hostOf): its light svg in the host, its dark one
// in the <template data-md2doc-mermaid-dark> after it, the source in
// data-md2doc-src. lib/theme/runtime.js swaps the two and adopts a rebuilt
// block's host without an engine. A host the bake did not draw stays the
// source-text host it was. In place over `parts`, the jobs in order (exact
// strings by slicing, as swapHosts does). → true when every host was drawn.
async function bakeEditMermaidParts(parts, jobs, browserRef, memo, wait, errorHtml) {
  const { MERMAID_LIGHT_VARS, MERMAID_DARK_VARS } = require('./theme/tokens');
  const { drawn, pending } = await mermaidBake.bakeMermaidSources(jobs.map((j) => j.src), browserRef, memo,
    { enginePath: localMermaidJs, lightVars: MERMAID_LIGHT_VARS, darkVars: MERMAID_DARK_VARS, wait: !!(wait || memo.waitForBake) });
  let ji = 0;
  let all = true;
  for (let i = 0; i < parts.length && ji < jobs.length; i++) {
    const part = parts[i];
    let out = '';
    let from = 0;
    while (ji < jobs.length) {
      const at = part.indexOf(jobs[ji].emitted, from);
      if (at < 0) break;
      const d = drawn[ji];
      if (!d) all = false;
      out += part.slice(from, at) + (d
        ? '\n<div class="mermaid" data-processed="true" data-md2doc-baked="" data-md2doc-src="' +
          escapeAttrValue('\n' + jobs[ji].src + '\n') + '">' + d.light + '</div>' +
          (typeof d.dark === 'string' ? '<template data-md2doc-mermaid-dark="">' + d.dark + '</template>' : '') + '\n'
        : errorHtml && memo.get(jobs[ji].src) === null ? errorHtml('Mermaid', jobs[ji].src, null) : jobs[ji].emitted);
      from = at + jobs[ji].emitted.length;
      ji++;
    }
    if (from > 0) parts[i] = out + part.slice(from);
  }
  return { all: all && ji === jobs.length, pending };
}

async function bakeMermaidHtml(html, body, jobs, browserRef, report) {
  // The reader template puts the engine right after its <!-- Mermaid --> marker.
  const engineBlock = '\n<!-- Mermaid -->\n' + mermaidScriptTag + '\n' + mermaidInitTag + '\n';
  const engineAt = html.lastIndexOf(engineBlock);
  // Elements of the class `mermaid`; not a code block, whatever its info string, nor text that shows such a tag.
  const TAG_RE = /<(?!code\b)[a-z](?:[^<>"']|"[^"]*"|'[^']*')*>/gi;
  const HOST_RE = /\sclass\s*=\s*(?:"(?:[^"]*\s)?mermaid(?:\s[^"]*)?"|'(?:[^']*\s)?mermaid(?:\s[^']*)?'|mermaid(?=[\s>]))/i;
  const hosts = (str) => (str.match(TAG_RE) || []).filter((tag) => HOST_RE.test(tag)).length;
  if (engineAt < 0 || !localMermaidJs || hosts(html.slice(0, engineAt)) !== jobs.length || hosts(body) !== jobs.length) {
    if (report) report({ code: 'mermaid-live', srcs: jobs.map((j) => j.src), reason: 'this file has its own HTML class="mermaid", so the page draws them on open' });
    return null;
  }
  let drawn;
  try {
    const bodyRule = /\n  body \{([^}]*)\}/.exec(html);
    const bodyStyle = bodyRule
      ? bodyRule[1].split(';').map((d) => d.trim()).filter((d) => /^(font-family|font-size|line-height)\s*:/.test(d)).join('; ')
      : '';
    drawn = await renderMermaidSvgs(jobs.map((j) => j.src), browserRef, bodyStyle);
  } catch (e) {
    const reason = (e && e.message) ? e.message.split('\n')[0] : String(e);
    say(report, '[WARN] mermaid not pre-rendered (' + reason + '); the page draws it on open instead', { code: 'no-browser', srcs: jobs.map((j) => j.src), reason });
    return null;
  }
  drawn.errors.forEach((err, i) => {
    if (!err) return;
    const why = err.message.split('\n')[0].replace(/[:.\s]+$/, '') || 'mermaid could not lay it out';
    say(report, '[WARN] Mermaid diagram ' + (i + 1) + ' not drawn (' + why + '): the page shows an error in its place',
      { code: 'mermaid-syntax', src: jobs[i].src, reason: why, line: diagramPage.mermaidErrorLine(jobs[i].src, err) });
    // One box for both themes (its colours are the page's), so no dark twin.
    drawn.light[i] = diagramPage.errorHtml('Mermaid', jobs[i].src, diagramPage.mermaidErrorLine(jobs[i].src, err));
    drawn.dark[i] = null;
  });
  const hostOf = (j, i) => '\n<div class="mermaid" data-processed="true" data-md2doc-baked="" data-md2doc-src="' +
    escapeAttrValue('\n' + j.src + '\n') + '">' + drawn.light[i] + '</div>' +
    (typeof drawn.dark[i] === 'string' ? '<template data-md2doc-mermaid-dark="">' + drawn.dark[i] + '</template>' : '') + '\n';
  // Exact strings, in order, by slicing: the svg is diagram text and must never
  // go through a replacement string's $-patterns.
  function swapHosts(str, limit) {
    let out = '';
    let from = 0;
    for (let i = 0; i < jobs.length; i++) {
      const at = str.indexOf(jobs[i].emitted, from);
      if (at < 0 || at >= limit) return null;
      out += str.slice(from, at) + hostOf(jobs[i], i);
      from = at + jobs[i].emitted.length;
    }
    return out + str.slice(from);
  }
  const newBody = swapHosts(body, body.length);
  const head = swapHosts(html.slice(0, engineAt), engineAt);
  if (newBody === null || head === null) return null;
  return { html: head + '\n<!-- Mermaid -->\n' + html.slice(engineAt + engineBlock.length), body: newBody };
}

// --bake-svg: diagrams are normally drawn at render time (bakeWaveDromBody /
// bakeMermaidHtml), so this only has work when one fell back to in-browser
// drawing (an engine is still embedded). Draw those in headless Chromium, then strip
// the diagram-engine runtime scripts so the output HTML carries no diagram JS.
async function bakeDiagrams(htmlStr, dstPath) {
  if (!/data-md2doc-diagram-engine/.test(htmlStr)) return htmlStr;
  let puppeteer;
  try {
    puppeteer = require('puppeteer');
  } catch (e) {
    console.error('[ERROR] --bake-svg requires puppeteer/Chromium — install it, or drop --bake-svg:', e.message);
    process.exit(1);
  }
  const tmp = dstPath.replace(/\.html$/i, '._bake.html');
  try { fs.writeFileSync(tmp, htmlStr, 'utf8'); } catch (e) { throw fileError(e, 'write', dstPath); }
  let browser;
  try {
    browser = await launchBrowser(puppeteer);
  } catch (e) {
    fs.unlinkSync(tmp);
    console.error('[ERROR] --bake-svg requires Chromium but it failed to launch — drop --bake-svg or install Chromium:', e.message);
    process.exit(1);
  }
  try {
    const page = await browser.newPage();
    await page.goto('file://' + path.resolve(tmp), { waitUntil: 'load' });
    await new Promise(r => setTimeout(r, DIAGRAM_RENDER_WAIT_MS));
    await page.evaluate(() => {
      document.querySelectorAll('script[data-md2doc-diagram-engine]').forEach((s) => s.remove());
    });
    return await page.content();
  } finally {
    await browser.close();
    fs.unlinkSync(tmp);
  }
}

// ── CLI ──────────────────────────────────────────────────────────────────────
// v3.23.0 (perf): `node md2doc.js <input.md> <out> [<out> ...] [flags]`. Every
// output of one input comes from ONE render (bin/md2doc.js passes the .html
// and the .pdf of `--html --pdf` together; before, each format was rendered
// in a child of its own), and the PDF is printed in the browser the render
// baked its diagrams in (opened only if neither needed it before).
if (require.main === module) {
  const args = process.argv.slice(2);
  const [src, ...dsts] = args.filter((a) => !a.startsWith('--'));
  const flags = args.filter((a) => a.startsWith('--'));
  const BAKE_SVG = flags.includes('--bake-svg');
  const LANG_ARG = (flags.find((a) => a.startsWith('--lang=')) || '').slice('--lang='.length) || undefined;
  // bin/md2doc.js lists each output path on stdout; with several outputs in
  // one child it asks the child to, right after that output's own line, so
  // stdout keeps the order it had when each format had a child of its own.
  const LIST_OUTPUTS = flags.includes('--list-outputs');
  const STDIN = flags.includes('--stdin');
  if (!src || !dsts.length) {
    console.error('Usage: node md2doc.js <input.md> <output.html|pdf> [<output.html|pdf> ...]');
    process.exit(1);
  }
  for (const dst of dsts) {
    const ext = path.extname(dst).toLowerCase();
    if (ext !== '.html' && ext !== '.pdf') {
      console.error('[ERROR] Output extension must be .html or .pdf');
      process.exit(1);
    }
  }

  (async () => {
    // v3.26.0: --stdin reads the Markdown from stdin and uses <input.md> only
    // as its path (relative images, the title fallback). The edit page's 匯出
    // (POST /api/export) prints what is on screen, saved or not, this way; the
    // page's text is UTF-8 by construction.
    let mdText;
    if (STDIN) {
      mdText = await readStdin();
    } else {
      let mdBytes;
      try { mdBytes = fs.readFileSync(src); } catch (e) { throw fileError(e, 'read', src); }
      // v3.22.1: a source that is not UTF-8 (Big5, …) renders with a
      // replacement mark wherever its bytes do not decode. One render per
      // input, so one line per input.
      if (!require('./utf8.js').isUtf8Bytes(mdBytes)) {
        console.error('[WARN] ' + src + ' is not UTF-8 text (Big5 or another encoding?): characters it cannot decode come out as replacement marks; save it as UTF-8');
      }
      mdText = mdBytes.toString('utf8');
    }
    const browserRef = makeLazyBrowserRef();
    try {
      // --page: what comes in is a page already (the edit page's 比較版本), only to be written or printed.
      const { html } = flags.includes('--page') ? { html: mdText } : await renderMarkdown(mdText, path.resolve(src), {
        lang: LANG_ARG, warnWaveOverflow: src, browserRef,
      });
      for (const dst of dsts) {
        if (path.extname(dst).toLowerCase() === '.html') {
          let finalHtml = html;
          if (BAKE_SVG) finalHtml = await bakeDiagrams(finalHtml, dst);
          try { fs.writeFileSync(dst, finalHtml, 'utf8'); } catch (e) { throw fileError(e, 'write', dst); }
          console.log(`[HTML] ${src} → ${dst}`);
          if (LIST_OUTPUTS) console.log(dst);
        } else {
          if (BAKE_SVG) console.log('[INFO] --bake-svg is redundant for PDF output (already static); ignoring');
          await printPdf(html, dst, browserRef);
          console.log(`[PDF]  ${src} → ${dst}`);
          if (LIST_OUTPUTS) console.log(dst);
        }
      }
    } finally {
      await browserRef.closeIfOpen();
    }
  })().catch((e) => {
    if (e && e.code === 'ENOBROWSER') {
      console.error(e.message);   // already the one [ERROR] line (chromium.js)
      process.exit(EXIT_NO_BROWSER);
    }
    if (e && e.fileMessage) {
      process.stderr.write(e.fileMessage);
      process.exit(EXIT_FILE);
    }
    console.error('[ERROR]', (e && e.stack) || e);
    process.exit(1);
  });
}

// An input or output that cannot be read or written: the same error, carrying
// the line the command line prints for it (lib/cli-errors.js).
function fileError(err, what, target) {
  const line = require('./cli-errors.js').fsErrorMessage(err, what, target);
  if (line) err.fileMessage = line;
  return err;
}

function readStdin() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', reject);
  });
}

// v3.26.0 (13A): the PDF footer, "<title> · v<version>" on the left, "n / N"
// on the right. Chromium renders the template in a page of its own, which
// reads no stylesheet and no CSS variable: hence the inline style, the
// literal colour (the reader's muted grey, #57606a) and an explicit font
// stack that can draw CJK on Windows, macOS and Linux.
const PDF_FOOTER_FONTS = '-apple-system, "Segoe UI", "Microsoft JhengHei", "PingFang TC", "Noto Sans CJK TC", "Noto Sans TC", sans-serif';
function escapeFooterText(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function pdfFooterTemplate(title, version) {
  const left = escapeFooterText(title || '') + (version ? ' · v' + escapeFooterText(String(version).replace(/^v/i, '')) : '');
  return '<div style="font-size:8px;width:100%;padding:0 15mm;display:flex;color:#57606a;font-family:' +
    PDF_FOOTER_FONTS.replace(/"/g, "'") + '"><span>' + left + '</span>' +
    '<span style="margin-left:auto"><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>';
}

// v3.26.0: run in the page printPdf() prints (page.evaluate, so it is plain
// browser code, serialized). (14) Inserts the printed contents page,
// nav.ptoc: one row per H2 / H3 / H4 of the content column, each a link to
// the heading (Chromium keeps it clickable in the PDF), the heading's "#"
// anchor left out, no page numbers; right after the document-info block,
// else after the H1, else at the top. Only for a document with at least 3
// such headings. (13A) Returns the footer's title (the page title, i.e. the
// first H1) and version (the 版本 / version row of the document-info block),
// and the author (its 作者 / author row, unless it is still a `<…>` placeholder).
function PRINT_EXTRAS_FN() {
  const main = document.querySelector('main.content');
  const textOf = (el) => {
    const c = el.cloneNode(true);
    c.querySelectorAll('.heading-anchor').forEach((a) => a.remove());
    return (c.textContent || '').replace(/\s+/g, ' ').trim();
  };
  // The names in an author row, as the document writes them: one, a <br> between
  // two, or YAML's lists ([a, b] or one "- a" a line) and block text (| or >).
  // No name: null, ~ and a <...> placeholder.
  const namesOf = (dd) => {
    const c = dd.cloneNode(true);
    c.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
    let lines = c.textContent.trim().split('\n').map((l) => l.trim());
    const block = /^([|>])[-+\d]*$/.exec(lines[0]);
    if (block) lines = block[1] === '>' ? [lines.slice(1).join(' ')] : lines.slice(1);
    const flow = /^\[(.*)\]$/.exec(lines.join(' '));
    if (flow) lines = flow[1].match(/\s*(?:"[^"]*"|'[^']*'|[^,]+)/g) || [];
    return lines.map((l) => l.trim().replace(/^-(\s+|$)/, '').replace(/^(["'])(.*)\1$/, '$2').trim())
      .filter((l) => l && !/^(?:null|~|<.*>)$/i.test(l)).join(', ');
  };
  let version = '';
  let author = '';
  document.querySelectorAll('.doc-meta dt').forEach((dt) => {
    const key = (dt.textContent || '').replace(/[:：]\s*$/, '').trim().toLowerCase();
    const dd = dt.nextElementSibling;
    const value = dd ? (dd.textContent || '').trim() : '';
    if (!version && (key === '版本' || key === 'version')) version = value;
    if (!author && dd && (key === '作者' || key === 'author')) author = namesOf(dd);
  });
  if (main) {
    const heads = Array.prototype.filter.call(main.querySelectorAll('h2[id], h3[id], h4[id]'),
      (h) => !h.closest('.ptoc'));
    if (heads.length >= 3) {
      const nav = document.createElement('nav');
      nav.className = 'ptoc';
      const h = document.createElement('h2');
      h.textContent = '目錄';
      nav.appendChild(h);
      const ol = document.createElement('ol');
      heads.forEach((el) => {
        const li = document.createElement('li');
        li.className = 'l' + el.tagName.charAt(1);
        const a = document.createElement('a');
        a.href = '#' + el.id;
        a.textContent = textOf(el);
        li.appendChild(a);
        ol.appendChild(li);
      });
      nav.appendChild(ol);
      // v3.28.0: the last top-level grid, so a front matter block and a
      // bold-key block under the same H1 both stay above the contents page.
      const metas = main.querySelectorAll(':scope > .doc-meta');
      const meta = metas.length ? metas[metas.length - 1] : main.querySelector('.doc-meta');
      const h1 = main.querySelector('h1');
      const after = meta || h1;
      if (after) after.insertAdjacentElement('afterend', nav);
      else main.insertBefore(nav, main.firstChild);
    }
  }
  return { title: document.title || '', version, author };
}

// Chromium writes a PDF's Title from the page and has no way to give it an
// Author, so the author is added the way the format provides for a change to a
// finished file: a new copy of the information object after the end, with a
// table and trailer that point back to the first ones. A file whose trailer is
// not the plain one Chromium writes is returned as it is.
function withPdfAuthor(pdf, author) {
  const buf = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength);
  if (!author) return buf;
  const tail = buf.subarray(Math.max(0, buf.length - 1024)).toString('latin1');
  const t = /trailer\s*<<([\s\S]*?)>>\s*startxref\s+(\d+)\s+%%EOF\s*$/.exec(tail);
  const info = t && /\/Info (\d+) 0 R/.exec(t[1]);
  if (!info || /\/Prev /.test(t[1])) return buf;
  const at = buf.indexOf('\n' + info[1] + ' 0 obj\n<<');
  const end = at < 0 ? -1 : buf.indexOf('>>\nendobj', at);
  if (end < 0) return buf;
  const hex = Buffer.from('\ufeff' + author, 'utf16le').swap16().toString('hex').toUpperCase();
  const lead = buf[buf.length - 1] === 10 ? '' : '\n';
  const obj = buf.subarray(at + 1, end).toString('latin1') + '\n/Author <' + hex + '>>>\nendobj\n';
  const start = buf.length + lead.length;
  return Buffer.concat([buf, Buffer.from(lead + obj + 'xref\n0 1\n0000000000 65535 f \n' + info[1] + ' 1\n' + String(start).padStart(10, '0') + ' 00000 n \n' +
    'trailer\n<<' + t[1].trim() + '\n/Prev ' + t[2] + '>>\nstartxref\n' + (start + obj.length) + '\n%%EOF\n', 'latin1')]);
}

// The reader page printed to A4. Diagrams are drawn at render time, so the
// page is final at its load event: the fixed DIAGRAM_RENDER_WAIT_MS sleep
// (2.5 s on every PDF until v3.23.0) is only paid when the HTML still embeds
// an in-browser diagram engine (a fallback: WAVEDROM_JS set, Mermaid not
// baked), which draws after load. Otherwise the page waits for its fonts and
// two frames, so whatever the reader runtime does at load has landed.
async function printPdf(html, dst, browserRef) {
  try {
    require('puppeteer');
  } catch (e) {
    console.error('[ERROR] puppeteer not found — install with: npm install puppeteer');
    process.exit(1);
  }
  // Write temporary HTML, load it in headless Chromium, export PDF.
  // Case-insensitive: an uppercase .PDF dst must not make tmp === dst, or the
  // unlinkSync below deletes the freshly written PDF.
  const tmp = dst.replace(/\.pdf$/i, '._tmp.html');
  try { fs.writeFileSync(tmp, html, 'utf8'); } catch (e) { throw fileError(e, 'write', dst); }
  let browser;
  try {
    browser = await browserRef.get();
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) { /* nothing to remove */ }
    // v3.22.1: one line with the remedy, not puppeteer's stack. v3.26.0: thrown
    // with its own code, so the CLI exits EXIT_NO_BROWSER and the edit page's
    // 匯出 shows its own card for it.
    const err = new Error(require('./chromium.js').noBrowserMessage(e));
    err.code = 'ENOBROWSER';
    throw err;
  }
  const page = await browser.newPage();
  try {
    await page.goto('file://' + path.resolve(tmp), { waitUntil: 'load' });
    // v3.27.0: a folded <details> (the editor's 折疊區塊) prints open, so the
    // PDF keeps the text it folds away; the reader page does the same on print.
    await page.evaluate(() => { document.querySelectorAll('details:not([open])').forEach((d) => { d.open = true; }); });
    // v3.26.0 (14): the printed contents page goes in before anything is
    // measured; the footer's title and version are read off the same page.
    const extras = await page.evaluate(PRINT_EXTRAS_FN);
    if (/data-md2doc-diagram-engine/.test(html)) {
      // WaveDrom / Mermaid scripts still draw in the page: give them time.
      await new Promise(r => setTimeout(r, DIAGRAM_RENDER_WAIT_MS));
    } else {
      await page.evaluate(() => document.fonts.ready.then(() => new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(r)))));
    }
    const pdf = await page.pdf({
      format:          'A4',
      printBackground: true,
      outline:         true,
      tagged:          true,
      margin: { top: '20mm', bottom: '20mm', left: '15mm', right: '15mm' },
      // v3.26.0 (13A): a footer, no header (the empty span is what turns
      // Chromium's default date / title header off).
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: pdfFooterTemplate(extras.title, extras.version),
    });
    try { fs.writeFileSync(dst, withPdfAuthor(pdf, extras.author)); } catch (e) { throw fileError(e, 'write', dst); }
  } finally {
    await page.close();
    fs.unlinkSync(tmp);
  }
}
