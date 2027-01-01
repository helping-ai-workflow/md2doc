'use strict';
// The look of comments, for the review copy (lib/review-copy.js) and the edit page's
// 處理意見 (lib/editor/server.js). The colours are lib/theme/tokens.js's, by role;
// they are named again here because the page a reader is handed keeps only the roles
// its own rules use (lib/reader-slim.js). Notes: docs/claude/review.md.
const { THEME_TOKENS } = require('./theme/tokens.js');

const ROLES = { bg: 'ed-surface', fg: 'fg', mut: 'muted', bd: 'border', acc: 'accent', hov: 'ed-hover', mark: 'hit-bg' };
const OWN = { // no role holds these
  page: ['#ffffff', '#1b1b1d'], onacc: ['#ffffff', '#101418'], line: ['#d4a72c', '#b8962e'],
};
function colours() {
  const both = Object.keys(ROLES).map((k) => {
    const t = THEME_TOKENS.find((x) => x.name === ROLES[k]);
    return [k, t.light[0], t.dark];
  }).concat(Object.keys(OWN).map((k) => [k].concat(OWN[k])));
  const set = (n) => both.map((b) => '--rv-' + b[0] + ': ' + b[n] + ';').join(' ');
  return ':root { ' + set(1) + ' }\n@media screen { :root[data-md2doc-theme="dark"] { ' + set(2) + ' } }';
}

// Comment marks are CSS highlights: nothing is put into the document for them. They
// are of the screen: not printed, and not in a screenshot.
const SHARED = `
@media screen {
  body:not([data-capture-mode]) .content::highlight(rv-mark), body:not([data-capture-mode]) .content ::highlight(rv-mark) {
    background-color: var(--rv-mark); text-decoration: underline 2px var(--rv-line); }
  body:not([data-capture-mode]) .content::highlight(rv-on), body:not([data-capture-mode]) .content ::highlight(rv-on) {
    background-color: var(--rv-line); color: #101418; }
}
.rv-cards { box-sizing: border-box; overflow: auto; overscroll-behavior: contain; padding: 14px 10px; background: var(--rv-hov); color: var(--rv-fg); font-size: 14px; line-height: 1.65; }
.rv-cards *, .rv-bar *, .rv-note * { box-sizing: border-box; }
.rv-card { background: var(--rv-bg); box-shadow: 0 0 0 1px var(--rv-bd); border-radius: 8px; padding: 10px 12px; margin: 0 0 10px; cursor: pointer; }
.rv-card.rv-sel { box-shadow: 0 0 0 2px var(--rv-acc); }
.rv-card.rv-done { opacity: .75; }
.rv-card p { margin: 4px 0; overflow-wrap: anywhere; white-space: pre-wrap; max-height: 320px; overflow-y: auto; }
.rv-card b { overflow-wrap: anywhere; }
.rv-card q { display: block; color: var(--rv-mut); font-size: 13px; quotes: "「" "」"; overflow-wrap: anywhere; max-height: 66px; overflow-y: auto; }
.rv-card .rv-sg { background: var(--rv-hov); border-radius: 6px; padding: 6px 8px; }
.rv-mut { color: var(--rv-mut); }
.rv-row { display: flex; flex-wrap: wrap; gap: 4px; margin: 6px 0 0; }
.rv-row button, .rv-note button { font: inherit; cursor: pointer; border: 0; background: none; color: var(--rv-acc); min-height: 36px; padding: 0 10px; border-radius: 6px; }
.rv-row button:hover, .rv-note button:hover { background: var(--rv-hov); }
.rv-row .rv-pri, .rv-row .rv-pri:hover, .rv-float, .rv-float:hover { background: var(--rv-acc); color: var(--rv-onacc); }
.rv-card label { display: block; font-size: 13px; color: var(--rv-mut); margin: 6px 0 0; }
.rv-card input, .rv-card textarea { display: block; width: 100%; border: 1px solid var(--rv-bd); background: var(--rv-page); color: var(--rv-fg); border-radius: 6px; padding: 7px 9px; font: inherit; font-size: 16px; line-height: 1.5; }
.rv-card textarea { min-height: 64px; max-height: 40vh; resize: vertical; field-sizing: content; }
.rv-card textarea.rv-line { min-height: 40px; }
.rv-cards :focus-visible, .rv-bar :focus-visible, .rv-note :focus-visible, .rv-float:focus-visible { outline: 2px solid var(--rv-acc); outline-offset: 2px; }
.rv-float { position: fixed; z-index: 102; border: 0; border-radius: 8px; min-height: 40px; padding: 0 14px; font: inherit; font-size: 14px; cursor: pointer; box-shadow: 0 8px 24px rgba(0, 0, 0, .2); }
.rv-note { position: fixed; z-index: 1000; left: 12px; right: 12px; bottom: 14px; margin: 0 auto; width: fit-content; max-width: calc(100% - 24px); display: flex; align-items: center; gap: 4px; background: var(--rv-bg); color: var(--rv-fg); box-shadow: 0 0 0 1px var(--rv-bd), 0 8px 24px rgba(0, 0, 0, .2); border-radius: 8px; padding: 10px 14px; font-size: 14px; }
.rv-gone { display: block; width: fit-content; }
.rv-bar[hidden], .rv-cards[hidden], .rv-note[hidden], .rv-float[hidden] { display: none; }
@media print { .rv-bar, .rv-cards, .rv-note, .rv-float { display: none !important; } }
body[data-capture-mode] :is(.rv-bar, .rv-cards, .rv-note, .rv-float) { display: none !important; }
`;

const COPY = `
.rv-fig { outline: 2px solid var(--rv-acc); outline-offset: 2px; border-radius: 4px; }
@media print { .rv-fig { outline: 0; } }
body[data-capture-mode] .rv-fig { outline: 0; }
.rv-hit { cursor: pointer; }
.rv-bar { position: fixed; z-index: 101; top: 0; left: 0; right: 0; height: 44px; display: flex; align-items: center; gap: 8px; padding: 0 14px; background: var(--rv-page); color: var(--rv-fg); border-bottom: 1px solid var(--rv-bd); font-size: 14px; line-height: 1.4; }
.rv-bar > * { white-space: nowrap; }
.rv-bar > b { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.rv-bar .rv-sp { flex: 1; }
.rv-bar button { font: inherit; cursor: pointer; border: 0; border-radius: 6px; min-height: 36px; padding: 0 10px; background: var(--rv-acc); color: var(--rv-onacc); }
.rv-cards { position: fixed; z-index: 98; top: 44px; right: 0; bottom: 0; width: 300px; border-left: 1px solid var(--rv-bd); }
@media screen {
  body:not([data-capture-mode]) .page-layout { padding-right: 320px; max-width: none; }
  body:not([data-capture-mode]) .content [id], body:not([data-capture-mode]) #md2doc-content { scroll-margin-top: 56px; }
  .md2doc-theme-toggle { right: 320px; }
}
@media screen and (min-width: 1081px) {
  body:not([data-capture-mode]) .page-layout { padding-top: 68px; }
  body:not([data-capture-mode]) .reader-sidebar { top: 68px; height: calc(100vh - 92px); }
}
@media screen and (max-width: 1080px) {
  body:not([data-capture-mode]) .page-layout { padding-top: 60px; }
  .mobile-bar ~ .rv-bar { left: 52px; right: 56px; height: 43px; border: 0; padding: 0 4px; }
  .mobile-bar .mobile-bar-title { visibility: hidden; }
}
@media screen and (max-width: 820px) {
  /* data-rv: what the panel holds, so how high it stands (review-tool.js) */
  :root { --rv-low: 250px; }
  :root[data-rv="none"] { --rv-low: 118px; }
  :root[data-rv="form"] { --rv-low: min(60vh, 400px); }
  .rv-cards { top: auto; left: 0; width: auto; height: var(--rv-low); border-left: 0; border-top: 1px solid var(--rv-bd); }
  .rv-note { bottom: calc(var(--rv-low) + 14px); }
  body:not([data-capture-mode]) .page-layout { padding-right: 16px; padding-bottom: calc(var(--rv-low) + 20px); }
  .md2doc-theme-toggle { right: 20px; bottom: calc(var(--rv-low) + 20px); }
}
@media (max-width: 600px) { .rv-bar .rv-label { display: none; } }
`;

// The edit page's own: the panel under the toolbar (page/review-panel.js says where
// that ends, --rv-top), the room it takes, and the boxes round pictures.
const EDIT = `
.rv-panel { position: fixed; z-index: 98; top: var(--rv-top, 44px); right: 0; bottom: 0; width: 300px; padding-top: 0; border-left: 1px solid var(--rv-bd); }
.rv-head { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; gap: 2px; min-height: 48px; margin: 0 -10px 8px; padding: 4px 6px 4px 12px; background: var(--rv-hov); }
.rv-head b { flex: 1; white-space: nowrap; }
.rv-head button { font: inherit; cursor: pointer; border: 0; border-radius: 6px; min-height: 36px; padding: 0 10px; background: none; color: var(--rv-acc); }
.rv-head button:hover { background: var(--rv-bg); }
.rv-head [data-act="close"] { color: var(--rv-mut); min-width: 36px; }
html[data-ed-view] :is(.rv-panel, .rv-layer) { display: none; }
.rv-layer { position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: 3; pointer-events: none; }
.rv-layer > div { position: absolute; box-sizing: border-box; border: 2px solid var(--rv-acc); border-radius: 4px; }
@media print { .rv-layer { display: none; } }
body[data-capture-mode] .rv-layer { display: none; }
@media screen {
  html[data-ed-review]:not([data-ed-view]) body:not([data-capture-mode]) .page-layout { padding-right: 320px; max-width: none; }
  html[data-ed-review]:not([data-ed-view]) .ed-find { right: 316px; }
}
@media screen and (max-width: 820px) {
  .rv-panel { top: auto; left: 0; width: auto; height: 250px; border-left: 0; border-top: 1px solid var(--rv-bd); }
  html[data-ed-review]:not([data-ed-view]) .ed-conflict { bottom: 264px; }
  html[data-ed-review]:not([data-ed-view]) body:not([data-capture-mode]) .page-layout { padding-right: 16px; padding-bottom: 270px; }
  html[data-ed-review]:not([data-ed-view]) .ed-find { right: 16px; }
}
`;

const editCss = () => colours() + SHARED + EDIT;
const copyCss = () => colours() + SHARED + COPY;
module.exports = { editCss, copyCss };
