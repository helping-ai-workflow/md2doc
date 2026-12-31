'use strict';
/* UMD: require()d by the renderer, and injected into the edit page as
   `window.md2docCaptions` for lib/numbering.js. Interpolated raw into a
   <script> tag, so it must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docCaptions = factory();
})(typeof self !== 'undefined' ? self : this, function () {
// v3.40.0: figure and table captions (owner-approved preview PVSduY6rkHMvQekLpPLLFb, v4).
//
// One pure pass over marked's top-level tokens, shared by the reader page, the
// PDF and the edit page, so the three agree on:
//   * which paragraphs ARE captions, drawn in the image caption's style (small,
//     centred, muted): 「圖 N：…」 directly below a figure, 「表 N：…」 directly
//     above a table;
//   * which figures and tables still NEED one (the edit page draws its
//     「圖 N：請輸入說明」 / 「表 N：請輸入說明」 placeholder there), and their N.
//
// A figure is a paragraph that is one image and nothing else, or a Mermaid /
// Graphviz / WaveDrom fence (a register `reg` fence is a WaveDrom fence). It
// counts as captioned when it has (owner rule, 2026-12-20):
//   image   — a title (the image caption) or alt text;
//   diagram — a 「圖 N：」 paragraph right after it, or its own title in the source
//             (Mermaid `accTitle:`, a Graphviz graph `label`, WaveDrom `head.text`);
//   either  — a 「圖 N：」 / 「圖N：」 / "Figure N:" paragraph right after it.
// A table counts as captioned with a 「表 N：」 / "Table N:" paragraph right above.
// "Right after / above" is the next / previous block: blank lines between are
// marked's `space` tokens and are skipped. N counts every figure (or table) in
// document order, captioned or not, so a placeholder names the number the
// reader would give it.

// A link target may stand first: `<a id="fig-x"></a>圖 1：…`.
const LEAD = '^\\s*(?:<a\\s+(?:id|name)\\s*=\\s*["\'][^"\'<>]*["\']\\s*>\\s*</a>\\s*)?(?:[*_]{1,3}\\s*)?';
const NUM = '\\d+(?:[.．\\-－–]\\d+)*';
const FIG_CAPTION_RE = new RegExp(LEAD + '(?:圖\\s*' + NUM + '\\s*[：:]|Figure\\s+' + NUM + '\\s*:)', 'i');
const TABLE_CAPTION_RE = new RegExp(LEAD + '(?:表\\s*' + NUM + '\\s*[：:]|Table\\s+' + NUM + '\\s*:)', 'i');

const DIAGRAM_LANGS = new Set(['mermaid', 'dot', 'graphviz', 'wavedrom']);

function isParagraph(t) { return !!t && t.type === 'paragraph'; }

// The image of a paragraph that is one image and nothing else (the same test as
// lib/md2doc.js's figureCaptionOf()), else null.
function soleImageOf(t) {
  if (!isParagraph(t)) return null;
  const solid = (t.tokens || []).filter((x) => !(x.type === 'text' && !String(x.raw || '').trim()));
  return solid.length === 1 && solid[0].type === 'image' ? solid[0] : null;
}

function diagramLangOf(t) {
  if (!t || t.type !== 'code') return null;
  const lang = String(t.lang || '').trim().split(/\s+/)[0].toLowerCase();
  return DIAGRAM_LANGS.has(lang) ? lang : null;
}

// Graphviz: a `label` set on the graph itself — `label = "…"` as a statement,
// or inside `graph [ … ]` — not a node's or an edge's `[label=…]`.
function dotHasGraphLabel(src) {
  const s = String(src || '').replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|^\s*#[^\n]*/gm, '');
  const graphAttrs = s.match(/\bgraph\s*\[([^\]]*)\]/gi) || [];
  if (graphAttrs.some((g) => /\blabel\s*=\s*("[^"]+"|<[\s\S]+>|[^\s,;\]"]+)/i.test(g))) return true;
  const outside = s.replace(/\[[^\]]*\]/g, ' ');
  return /(^|[{;\s])label\s*=\s*("[^"]+"|<[\s\S]+>|[^\s,;}"]+)/i.test(outside);
}

function diagramHasTitle(lang, src) {
  const s = String(src || '');
  if (lang === 'mermaid') return /^\s*accTitle\s*:\s*\S/m.test(s);
  if (lang === 'dot' || lang === 'graphviz') return dotHasGraphLabel(s);
  if (lang === 'wavedrom') return /\bhead\s*:\s*\{[\s\S]*?\btext\s*:\s*(?:"[^"\s][^"]*"|'[^'\s][^']*'|\[)/.test(s);
  return false;
}

// tokens: marked's top-level token list. Returns, by index into `tokens`:
//   captions: Map<index, 'below' | 'above'>  — paragraphs drawn as captions;
//   needs:    Map<index, { kind: 'fig' | 'tab', n }> — figures / tables with no caption;
//   figures, tables: the counts.
function planCaptions(tokens) {
  const list = tokens || [];
  const captions = new Map();
  const needs = new Map();
  // Indexes of the blocks, blank-line `space` tokens left out.
  const idx = [];
  for (let i = 0; i < list.length; i++) if (list[i] && list[i].type !== 'space') idx.push(i);
  let fig = 0;
  let tab = 0;
  // Every figure and table in document order, with the index of its caption
  // paragraph (null without one): what lib/numbering.js numbers.
  const all = [];
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k];
    const t = list[i];
    const next = k + 1 < idx.length ? list[idx[k + 1]] : null;
    const prev = k > 0 ? list[idx[k - 1]] : null;
    const img = soleImageOf(t);
    const lang = img ? null : diagramLangOf(t);
    if (img || lang) {
      fig++;
      const below = isParagraph(next) && !soleImageOf(next) && FIG_CAPTION_RE.test(next.text || '');
      if (below) captions.set(idx[k + 1], 'below');
      all.push({ kind: 'fig', index: i, caption: below ? idx[k + 1] : null, n: fig, img });
      const own = img
        ? !!(String(img.title || '').trim() || String(img.text || '').trim())
        : diagramHasTitle(lang, t.text);
      if (!below && !own) needs.set(i, { kind: 'fig', n: fig });
      continue;
    }
    if (t.type === 'table') {
      tab++;
      const above = isParagraph(prev) && !soleImageOf(prev) && TABLE_CAPTION_RE.test(prev.text || '');
      all.push({ kind: 'tab', index: i, caption: above ? idx[k - 1] : null, n: tab, img: null });
      if (above) captions.set(idx[k - 1], 'above');
      else needs.set(i, { kind: 'tab', n: tab });
    }
  }
  return { captions, needs, all, figures: fig, tables: tab };
}

// The placeholder's prefix and the text it shows (edit page only).
function captionPrefix(kind, n) { return (kind === 'tab' ? '表 ' : '圖 ') + n + '：'; }
const PLACEHOLDER_TEXT = '請輸入說明';

return {
  planCaptions, captionPrefix, PLACEHOLDER_TEXT,
  FIG_CAPTION_RE, TABLE_CAPTION_RE, diagramHasTitle, dotHasGraphLabel, soleImageOf,
};
});
