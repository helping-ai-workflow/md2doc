'use strict';
/* UMD, same shape as find-md.js: the pure half is `require`-able in node
   (test/md-pane.test.js), and the whole file is injected into the editor page
   as `window.md2docMdPane` (lib/editor/server.js). Interpolated raw into a
   <script> tag, so it must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docMdPane = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// v3.42.0: the whole document as Markdown (approved preview
// J8qhoTT26fwpTaUHhT2Uwg). The toolbar's 'view-mode' button cycles the edit
// page through three views: the page, source beside a live preview, source
// alone. This module is the source pane: a textarea over a coloured copy of
// its text, line numbers, the scroll that follows the preview. It owns no
// document state: lib/editor/client.js hands it the text and commits what is
// typed (commitSourceText()), so save, export, undo and find stay the ones
// the page already has.

const VIEW_MODES = [
  { id: 'page', label: '頁面', icon: 'file-text' },
  { id: 'split', label: '並排預覽', icon: 'columns-2' },
  { id: 'src', label: '純原始碼', icon: 'code' },
];
function modeIndex(mode) { return Math.max(0, VIEW_MODES.findIndex((m) => m.id === mode)); }
function nextMode(mode) { return VIEW_MODES[(modeIndex(mode) + 1) % VIEW_MODES.length].id; }
function modeButton(mode) {
  const at = modeIndex(mode);
  return { icon: VIEW_MODES[at].icon,
    title: '目前：' + VIEW_MODES[at].label + '。按一下換成' + VIEW_MODES[(at + 1) % VIEW_MODES.length].label + ' (Ctrl+Alt+M)' };
}

// The one changed run between two line arrays: lines `from`..`to` (1-based,
// inclusive; to === from - 1 is an insertion) of `a` become `after`.
// null when they are the same.
function changedRun(a, b) {
  let head = 0;
  const max = Math.min(a.length, b.length);
  while (head < max && a[head] === b[head]) head++;
  if (head === a.length && head === b.length) return null;
  let tail = 0;
  while (tail < max - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return { from: head + 1, to: a.length - tail, after: b.slice(head, b.length - tail) };
}

// Where the caret belongs after `before` became `after` under it: past the
// changed text.
function caretAfterChange(before, after) {
  let tail = 0;
  const max = Math.min(before.length, after.length);
  let head = 0;
  while (head < max && before.charCodeAt(head) === after.charCodeAt(head)) head++;
  while (tail < max - head && before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)) tail++;
  return after.length - tail;
}

function esc(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function span(cls, s) { return s ? '<span class="ed-md-' + cls + '">' + esc(s) + '</span>' : ''; }
// Inline code, bold, links and images, table bars. One pass, so a mark
// inside code is not coloured twice.
const INLINE = /(\x60+)(?!\x60)[^\n]*?[^\x60]\1(?!\x60)|\*\*[^*\n]+\*\*|__[^_\n]+__|!?\[[^\]\n]*\]\([^)\n]*\)|\|/g;
function inlineHtml(s) {
  let out = '';
  let at = 0;
  s.replace(INLINE, (m, tick, i) => {
    out += esc(s.slice(at, i));
    out += span(tick ? 'code' : m === '|' ? 'mark' : m.charAt(0) === '!' || m.charAt(0) === '[' ? 'link' : 'strong', m);
    at = i + m.length;
    return m;
  });
  return out + esc(s.slice(at));
}
// Every line's colouring as HTML whose text is exactly the line. Colour only:
// a weight or a size would wrap the copy differently from the textarea.
function highlightLines(lines) {
  let fence = null;
  return lines.map((line, i) => {
    const f = /^ {0,3}(?:> ?)*\s*(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (f && f[1].charAt(0) === fence.charAt(0) && f[1].length >= fence.length && !f[2].trim()) { fence = null; return span('mark', line); }
      return span('fenced', line);
    }
    if (f && !(f[1].charAt(0) === '\x60' && f[2].indexOf('\x60') !== -1)) { fence = f[1]; return span('mark', line); }
    if (i === 0 && line === '---' && lines.indexOf('---', 1) !== -1) return span('mark', line);
    if (/^ {0,3}#{1,6}(\s|$)/.test(line)) return span('head', line);
    const lead = /^(\s*(?:>\s?)*(?:(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)?)(.*)$/.exec(line);
    return span('mark', lead[1]) + inlineHtml(lead[2]);
  });
}

// y in one column for a y in the other. `anchors`: [[source y, preview y], …]
// ascending; between two anchors the place is interpolated.
function mapY(anchors, y, from) {
  const to = 1 - from;
  if (!anchors.length) return y;
  let i = 0;
  while (i < anchors.length - 1 && anchors[i + 1][from] <= y) i++;
  const a = anchors[i];
  const b = anchors[i + 1];
  if (y <= a[from] || !b) return a[to] + (y - a[from]);
  const run = b[from] - a[from];
  return run > 0 ? a[to] + (b[to] - a[to]) * (y - a[from]) / run : a[to];
}

const FLUSH_IDLE_MS = 350;
const FLUSH_MAX_MS = 1500;
const HISTORY_KEY = /^[zZyY]$/;

// deps: flush() -> Promise<bool> commits what is typed; undo() / redo();
// onDirty(); keysTaken() true while the toolbar's keyboard mode has the keys,
// leaveToolbar() ends it;
// insertFiles(files); isFile(file); blockAnchors() ->
// [{ line, top }] of the preview, page coordinates; previewTop() the y the
// preview is read from; stacked() true when the two are one above the other.
function create(deps) {
  let mode = 'page';
  let el = null;
  let ta = null;
  let copy = null;
  let base = '';
  let shown = [];
  let composing = false;
  let idleTimer = 0;
  let firstTyped = 0;
  let driver = 'src';
  let raf = 0;

  function build() {
    el = document.createElement('section');
    el.className = 'ed-md-pane';
    el.setAttribute('aria-label', 'Markdown 原始碼');
    const inner = document.createElement('div');
    inner.className = 'ed-md-inner';
    copy = document.createElement('div');
    copy.className = 'ed-md-copy';
    copy.setAttribute('aria-hidden', 'true');
    ta = document.createElement('textarea');
    ta.className = 'ed-md-ta';
    ta.spellcheck = false;
    ta.setAttribute('autocomplete', 'off');
    ta.setAttribute('autocapitalize', 'off');
    ta.setAttribute('aria-label', 'Markdown 原始碼');
    inner.appendChild(copy);
    inner.appendChild(ta);
    el.appendChild(inner);
    ta.addEventListener('input', onInput);
    ta.addEventListener('compositionstart', () => { composing = true; });
    ta.addEventListener('compositionend', () => { composing = false; setTimeout(() => { if (el) onInput(); }, 0); });
    ta.addEventListener('keydown', onKeydown);
    ta.addEventListener('paste', onPaste);
    ta.addEventListener('pointerdown', () => deps.leaveToolbar());
    ['beforeinput', 'cut', 'copy'].forEach((t) => ta.addEventListener(t, (e) => e.stopPropagation()));
    el.addEventListener('scroll', () => { if (driver === 'src') follow(); }, { passive: true });
    ['wheel', 'pointerdown', 'touchstart', 'keydown'].forEach((t) => el.addEventListener(t, () => { driver = 'src'; }, { passive: true, capture: true }));
    return el;
  }
  function onOutside(e) { if (el && !el.contains(e.target)) driver = 'preview'; }
  function onWindowScroll() { if (driver === 'preview') follow(); }

  function paint() {
    const next = highlightLines(ta.value.split('\n'));
    const run = changedRun(shown, next);
    if (!run) return;
    const frag = document.createDocumentFragment();
    run.after.forEach((html) => {
      const d = document.createElement('div');
      d.className = 'ed-md-line';
      d.innerHTML = html;
      frag.appendChild(d);
    });
    for (let n = run.to - run.from + 1; n > 0; n--) copy.children[run.from - 1].remove();
    copy.insertBefore(frag, copy.children[run.from - 1] || null);
    // The numbers are attributes: a CSS counter restyles every line on each key
    // (measured, 8000 lines: 39 ms of style per key, under 2 with these).
    const last = run.after.length === run.to - run.from + 1 ? run.from - 1 + run.after.length : next.length;
    for (let i = run.from - 1; i < last; i++) copy.children[i].setAttribute('data-n', i + 1);
    shown = next;
  }

  function pending() { return !!el && ta.value !== base; }
  function onInput() {
    paint();
    deps.onDirty();
    if (composing) return;
    const now = Date.now();
    if (!firstTyped) firstTyped = now;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { firstTyped = 0; if (el && !composing) deps.flush(); },
      Math.max(0, Math.min(FLUSH_IDLE_MS, firstTyped + FLUSH_MAX_MS - now)));
  }

  function replaceSelection(text) {
    ta.focus();
    // execCommand keeps the edit one input event like any other typing.
    if (!(document.execCommand && document.execCommand('insertText', false, text))) {
      ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
      onInput();
    }
  }
  // Tab puts in two spaces, or moves the selected lines; Shift+Tab takes them back.
  function indent(back) {
    const v = ta.value;
    const s = ta.selectionStart;
    const e = ta.selectionEnd;
    if (!back && v.slice(s, e).indexOf('\n') === -1) { replaceSelection('  '); return; }
    const from = v.lastIndexOf('\n', s - 1) + 1;
    const stop = v.indexOf('\n', e > s && v.charAt(e - 1) === '\n' ? e - 1 : e);
    const to = stop === -1 ? v.length : stop;
    const old = v.slice(from, to);
    const neu = old.split('\n').map((l) => (back ? l.replace(/^( {1,2}|\t)/, '') : l ? '  ' + l : l)).join('\n');
    if (neu === old) return;
    ta.setSelectionRange(from, to);
    replaceSelection(neu);
    const firstDelta = neu.split('\n')[0].length - old.split('\n')[0].length;
    if (s === e) ta.setSelectionRange(Math.max(from, s + firstDelta), Math.max(from, s + firstDelta));
    else ta.setSelectionRange(from, from + neu.length);
  }
  let escaped = false;
  function onKeydown(e) {
    const mod = e.ctrlKey || e.metaKey;
    // Ctrl+S, Alt+F10 (the toolbar) and Esc's page-wide rungs are the page's.
    if ((mod && !e.altKey && /^[sSpP]$/.test(e.key)) || (e.altKey && e.key === 'F10')) return;
    // The toolbar's cursor is virtual (the focus stays here): its keys are its own.
    if (deps.keysTaken()) return;
    if (e.isComposing) { e.stopPropagation(); return; }
    if (e.key === 'Escape') { escaped = true; return; }
    e.stopPropagation();
    const leaving = escaped;
    escaped = false;
    if (mod && !e.altKey && HISTORY_KEY.test(e.key)) {
      e.preventDefault();
      if (/^[yY]$/.test(e.key) || e.shiftKey) deps.redo(); else deps.undo();
    } else if (e.key === 'Tab' && !mod && !e.altKey && !leaving) {
      // Esc, then Tab leaves the box, so the keyboard is never held in it.
      e.preventDefault();
      indent(e.shiftKey);
    }
  }
  function onPaste(e) {
    e.stopPropagation();
    const files = e.clipboardData ? Array.prototype.slice.call(e.clipboardData.files || []).filter(deps.isFile) : [];
    if (!files.length || (e.clipboardData.getData('text/plain') || '') !== '') return;
    e.preventDefault();
    deps.insertFiles(files);
  }

  // ── places ──
  function lineTop(line) {
    const d = copy.children[Math.max(0, Math.min(copy.children.length, line) - 1)];
    return d ? d.offsetTop : 0;
  }
  function lineAt(y) {
    let lo = 0;
    let hi = copy.children.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (copy.children[mid].offsetTop <= y) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  }
  function anchors() {
    const map = deps.blockAnchors().map((a) => [lineTop(a.line), a.top]);
    map.unshift([0, deps.previewTop()]);
    map.push([el.scrollHeight, document.scrollingElement.scrollHeight]);
    return map;
  }
  // The two columns are read at the same fraction of their height as they are
  // scrolled, so both reach their top and their end together.
  function follow() {
    if (raf || mode !== 'split') return;
    raf = requestAnimationFrame(() => { raf = 0; if (el && mode === 'split') align(); });
  }
  function align() {
    const map = anchors();
    const doc = document.scrollingElement;
    const pTop = deps.previewTop();
    const pH = window.innerHeight - pTop;
    if (driver === 'src') {
      const max = el.scrollHeight - el.clientHeight;
      const t = max > 0 ? el.scrollTop / max : 0;
      window.scrollTo(0, mapY(map, el.scrollTop + t * el.clientHeight, 0) - pTop - t * pH);
    } else {
      const max = doc.scrollHeight - window.innerHeight;
      const t = max > 0 ? window.scrollY / max : 0;
      el.scrollTop = mapY(map, window.scrollY + pTop + t * pH, 1) - t * el.clientHeight;
    }
  }

  return {
    mode() { return mode; },
    isOn() { return !!el; },
    pending,
    text() { return ta ? ta.value : base; },
    // The text handed to the document: what it now holds.
    committed(text) { base = text; },
    // `text` is the document's; the box takes it, unless
    // something typed is still on its way there (its flush writes over it).
    sync(text) {
      if (!el || pending()) return;
      const old = ta.value;
      base = text;
      if (old === text) return;
      const at = caretAfterChange(old, text);
      ta.value = text;
      ta.setSelectionRange(at, at);
      paint();
      this.revealCaret();
    },
    setMode(next, text, at) {
      if (next === 'page') {
        if (!el) { mode = next; return; }
        clearTimeout(idleTimer);
        firstTyped = 0;
        ['wheel', 'pointerdown', 'touchstart', 'keydown'].forEach((t) => window.removeEventListener(t, onOutside, true));
        window.removeEventListener('scroll', onWindowScroll);
        el.remove();
        el = ta = copy = null;
        shown = [];
        composing = false;
        mode = next;
        return;
      }
      const fresh = !el;
      if (fresh) {
        document.body.appendChild(build());
        ['wheel', 'pointerdown', 'touchstart', 'keydown'].forEach((t) => window.addEventListener(t, onOutside, { capture: true, passive: true }));
        window.addEventListener('scroll', onWindowScroll, { passive: true });
        ta.value = base = text;
        paint();
      }
      mode = next;
      driver = 'src';
      if (!fresh) ta.focus({ preventScroll: true });
      if (fresh) {
        const lines = text.split('\n');
        const line = Math.max(1, Math.min(lines.length, at.caret || at.top || 1));
        const off = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
        ta.focus({ preventScroll: true });
        ta.setSelectionRange(off, off);
      }
      el.scrollTop = at.top > 1 ? lineTop(at.top) : 0;
      follow();
    },
    place() {
      if (!el) return null;
      return { top: lineAt(el.scrollTop + 1), caret: ta.value.slice(0, ta.selectionStart).split('\n').length };
    },
    focus() { if (ta) ta.focus({ preventScroll: true }); },
    goTo(line) {
      if (!el) return;
      const off = ta.value.split('\n').slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(off, off);
      this.revealLine(line);
      driver = 'preview';
    },
    select(line, start, end) {
      const off = ta.value.split('\n').slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
      ta.focus({ preventScroll: true });
      ta.setSelectionRange(off + start, off + end);
    },
    revealLine(line) {
      driver = 'src';
      const y = lineTop(line);
      if (y < el.scrollTop || y > el.scrollTop + el.clientHeight - 48) el.scrollTop = Math.max(0, y - el.clientHeight / 3);
    },
    revealCaret() { this.revealLine(this.place().caret); },
    insertText: replaceSelection,
    rendered() { follow(); },
    copyEl() { return copy; },
    scroller() { return el; },
    // A Range over columns [start, end) of a line's coloured copy (find's marks).
    rangeAt(line, start, end) {
      const d = copy && copy.children[line - 1];
      if (!d) return null;
      const r = document.createRange();
      const w = document.createTreeWalker(d, NodeFilter.SHOW_TEXT);
      let at = 0;
      let open = false;
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const len = n.nodeValue.length;
        if (!open && start < at + len) { r.setStart(n, start - at); open = true; }
        if (open && end <= at + len) { r.setEnd(n, end - at); return r; }
        at += len;
      }
      return null;
    },
  };
}

return { VIEW_MODES, nextMode, modeButton, changedRun, caretAfterChange, highlightLines, mapY, create };
});
