/* What a page does with its diagrams beside drawing them, in one place for Node
   (lib/md2doc.js draws the box at render time) and for the page (inlined into the
   reader and the edit page after the reader runtime):

     errorHtml()        the box a diagram that cannot be drawn is shown as;
     mermaidErrorLine() / dotErrorLine() / waveErrorLine()
                        the line of the SOURCE an engine's error is about;
     installPrint()     before a print or a PDF: a diagram taller than a page is made
                        smaller or cut between its boxes, a wide waveform is folded
                        into rows. Undone after the print.

   Plain browser JS, inlined raw into a script tag: it must never contain a closing
   script tag. docs/claude/diagram-page.md. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docDiagramPage = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ── The box ───────────────────────────────────────────────────────────────

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  // `line`: 1-based, in `source`; 0 when the engine named none.
  function errorHtml(kind, source, line) {
    return '<div class="diagram-error"><p class="diagram-error-title">這張 ' + esc(kind) + ' 圖畫不出來</p>' +
      (line > 0 ? '<p class="diagram-error-line">第 ' + Number(line) + ' 行寫法有誤</p>' : '') +
      '<div class="diagram-error-source">' + esc(String(source).replace(/\r\n?/g, '\n')) + '</div></div>';
  }

  // ── Which line ────────────────────────────────────────────────────────────

  function countNl(s) { return s.split('\n').length - 1; }
  // Line `n` of `lines`, or the last line with text when it is past the end: an
  // engine that ran out of source names the end of the file.
  function clampLine(lines, n) {
    let last = lines.length;
    while (last > 1 && !lines[last - 1].trim()) last--;
    return Math.max(1, Math.min(n, last));
  }

  // Mermaid counts the lines of what is left after it took out the front matter,
  // the directives and the comments (preprocessDiagram in mermaid.core), so the
  // same cuts are made here with the source line of every kept character.
  function mermaidCleaned(source) {
    let text = String(source).replace(/\r\n?/g, '\n');
    let at = [];
    for (let i = 0, n = 1; i < text.length; i++) { at.push(n); if (text[i] === '\n') n++; }
    function cut(re, keep) {
      let out = '';
      const lines = [];
      let from = 0;
      text.replace(re, function (m) {
        const pos = arguments[arguments.length - 2];
        const kept = keep || '';
        out += text.slice(from, pos) + kept;
        for (let i = from; i < pos; i++) lines.push(at[i]);
        for (let i = 0; i < kept.length; i++) lines.push(at[i === 0 ? pos : pos + m.length - 1]);
        from = pos + m.length;
        return m;
      });
      for (let i = from; i < text.length; i++) lines.push(at[i]);
      text = out + text.slice(from);
      at = lines;
    }
    cut(/^\s+/);
    cut(/^-{3}\s*[\n\r]([\s\S]*?)[\n\r]-{3}\s*[\n\r]+/);
    cut(/%{2}{\s*(?:(\w+)\s*:|(\w+))\s*(?:(\w+)|((?:(?!}%{2}).|\r?\n)*))?\s*(?:}%{2})?/gi);
    cut(/^\s*%%(?!{)[^\n]+\n?/gm);
    cut(/^\s+/);
    if (/^(?:flowchart|graph)\b/.test(text)) cut(/}\s*\n/g, '}\n');   // the flowchart parser's own
    return { text: text, at: at };
  }

  // The line (1-based) of the last opener nothing closes, or 0. `step(text)` says what
  // a line opens (1), closes (-1) or neither (0).
  function openLine(lines, step) {
    const open = [];
    lines.forEach(function (l, i) {
      const d = step(l);
      if (d > 0) open.push(i + 1); else if (d < 0) open.pop();
    });
    return open.length ? open[open.length - 1] : 0;
  }
  function mermaidStep(l) {
    if (/^\s*(?:subgraph|loop|alt|opt|par|par_over|critical|break|rect|box)\b/.test(l)) return 1;
    if (/^\s*end\s*;?\s*$/.test(l)) return -1;
    if (/{\s*$/.test(l)) return 1;
    return /^\s*}/.test(l) ? -1 : 0;
  }
  // The same for brackets anywhere in a text (DOT, WaveJSON): the line of the last one
  // left open, strings and comments aside.
  function openBracketLine(src, hashComments) {
    const open = [];
    let line = 1;
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (c === '\n') { line++; continue; }
      if (c === '"' || (c === "'" && !hashComments)) {
        for (i++; i < src.length && src[i] !== c; i++) { if (src[i] === '\\') i++; if (src[i] === '\n') line++; }
      } else if ((c === '/' && src[i + 1] === '/') || (hashComments && c === '#' && (i === 0 || src[i - 1] === '\n'))) {
        while (i + 1 < src.length && src[i + 1] !== '\n') i++;
      } else if (c === '/' && src[i + 1] === '*') {
        for (i += 2; i < src.length && !(src[i] === '*' && src[i + 1] === '/'); i++) if (src[i] === '\n') line++;
        i++;
      } else if (c === '{' || c === '[') open.push(line);
      else if (c === '}' || c === ']') open.pop();
    }
    return open.length ? open[open.length - 1] : 0;
  }

  // `err`: { message, hash } as mermaid.parse() rejects with. 0 when it names no line.
  function mermaidErrorLine(source, err) {
    const c = mermaidCleaned(source);
    const lines = c.text.split('\n');
    const starts = [0];
    for (let i = 0; i < c.text.length; i++) if (c.text[i] === '\n') starts.push(i + 1);
    const hash = err && err.hash;
    let n = 0;
    // At the end of the source with something still open (a subgraph, a loop, a class
    // body): the line that opened it. The last line is not the one to change.
    if (hash && (hash.token === 1 || /^EOF/.test(hash.token)) &&
        (hash.expected || []).some(function (x) { return /^'(?:end|STRUCT_STOP|BLOCK_STOP)'$/.test(x); })) {
      n = openLine(lines, mermaidStep);
      if (!n) return 0;
    } else if (hash && typeof hash.line === 'number') {
      // Where the token it stopped at begins (hash.line is where it ends).
      const got = String(hash.text || '');
      n = hash.line + 1 - countNl(got);
      const loc = hash.loc;
      if (loc && loc.last_line > loc.first_line && starts[loc.first_line - 1] !== undefined) {
        // The token before it runs over several lines: text a bracket on its first
        // line never closed. (White space over a line end is only the line end.)
        const end = starts[loc.last_line - 1];
        const from = starts[loc.first_line - 1] + loc.first_column;
        if (c.text.slice(from, end === undefined ? undefined : end + loc.last_column).trim()) n = loc.first_line;
      }
      if (hash.token === 'STR') {
        // Text inside quotes where none may be: the quote before it closed a text
        // begun on an earlier line.
        let open = 0;
        for (let i = 0, k = 1; i < c.text.length && k <= n; i++) {
          if (c.text[i] === '\n') k++;
          else if (c.text[i] === '"') { if (open && open < n && k === n) { n = open; break; } open = open ? 0 : k; }
        }
      } else if (/^<?[-=.]{2,}/.test(got) && n > 1) {
        // An arrow right after an arrow: the one at the end of the line before has no end.
        let p = n - 1;
        while (p > 1 && !(lines[p - 1] || '').trim()) p--;
        if (/(?:--|==|-\.-?)>?>?\s*$/.test(lines[p - 1] || '')) n = p;
      }
    } else {
      const m = /\bon line (\d+)/i.exec(String((err && err.message) || ''));
      if (!m) return 0;
      n = Number(m[1]);
    }
    n = clampLine(lines, n);
    const start = starts[n - 1];
    const pad = /^\s*/.exec(lines[n - 1])[0].length;
    return c.at[start + (pad < lines[n - 1].length ? pad : 0)] || 0;
  }

  // The line of a quote that is never closed when another one follows: the text then
  // runs over the line end up to the quote that should open the next text. That one is
  // told from a text written over two lines by what stands round it: `=` before it, or
  // a letter right after it.
  function strayQuoteLine(src) {
    let line = 1;
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (c === '\n') line++;
      else if (c === '/' && src[i + 1] === '/') { while (i + 1 < src.length && src[i + 1] !== '\n') i++; }
      else if (c === '/' && src[i + 1] === '*') {
        for (i += 2; i < src.length && !(src[i] === '*' && src[i + 1] === '/'); i++) if (src[i] === '\n') line++;
        i++;
      } else if (c === '#' && (i === 0 || src[i - 1] === '\n')) { while (i + 1 < src.length && src[i + 1] !== '\n') i++; }
      else if (c === '<' && /=\s*$/.test(src.slice(Math.max(0, i - 40), i))) {   // an HTML label: its quotes are its own
        for (let deep = 1; deep && ++i < src.length;) { if (src[i] === '<') deep++; else if (src[i] === '>') deep--; else if (src[i] === '\n') line++; }
      } else if (c === '"') {
        const at = line;
        const from = i + 1;
        for (i++; i < src.length && src[i] !== '"'; i++) { if (src[i] === '\\') i++; if (src[i] === '\n') line++; }
        if (line > at && i < src.length && (/=\s*$/.test(src.slice(from, i)) || /[\w\u0080-\uffff]/.test(src[i + 1] || ''))) return at;
      }
    }
    return 0;
  }

  function dotErrorLine(source, message) {
    const src = String(source).replace(/\r\n?/g, '\n');
    const msg = String(message || '');
    const m = /syntax error in line (\d+)/.exec(msg);
    if (!m) return 0;
    const quote = strayQuoteLine(src);
    if (quote && quote <= Number(m[1])) return quote;
    // No token named: it read to the end, with a bracket still open.
    if (/^[^\n]*syntax error in line \d+\s*$/.test(msg)) return openBracketLine(src, true);
    // A text whose closing quote is missing runs to the end; Graphviz names the end
    // and quotes how the text starts.
    const open = /String starting:("[^\n]*)/.exec(msg);
    const at = open ? src.lastIndexOf(open[1]) : -1;
    return clampLine(src.split('\n'), at >= 0 ? countNl(src.slice(0, at)) + 1 : Number(m[1]));
  }

  function waveErrorLine(source, message) {
    const m = /\(line (\d+), column (\d+)\)/.exec(String(message || ''));
    if (!m) return 0;
    const src = String(source).replace(/\r\n?/g, '\n');
    const lines = src.split('\n');
    const rest = lines.slice(Number(m[1]) - 1).join('\n').slice(Number(m[2]) - 1);
    // It read to the end: the bracket still open, if there is one (an empty source has none).
    if (!rest.trim()) return openBracketLine(src, false);
    return clampLine(lines, Number(m[1]));
  }

  // ── In the page: engines that draw there ──────────────────────────────────

  // The Mermaid hosts among `hosts` that hold mermaid's own error drawing (or
  // nothing) get the box. mermaid.parse() says where; it also answers for a source
  // that reads well but could not be laid out: a box with no line.
  function boxMermaidErrors(mermaid, hosts) {
    return hosts.reduce(function (p, el) {
      return p.then(function () {
        const svg = el.querySelector('svg');
        if (svg && svg.getAttribute('aria-roledescription') !== 'error') return null;
        const src = el.getAttribute('data-md2doc-src') || '';
        return Promise.resolve().then(function () { return mermaid.parse(src); })
          .then(function () { return null; }, function (e) { return e || {}; })
          .then(function (e) {
            const own = src.replace(/^\n/, '').replace(/\n$/, '');
            el.innerHTML = errorHtml('Mermaid', own, e ? mermaidErrorLine(own, e) : 0);
          });
      });
    }, Promise.resolve());
  }

  // The author's source of a WaveDrom script tag. waveScript() in lib/md2doc.js changes
  // what would end the tag and keeps the source as written in an attribute.
  function waveSource(script) {
    const raw = script.getAttribute('data-md2doc-raw');
    return raw !== null ? raw : script.textContent.replace(/^\n/, '').replace(/\n$/, '');
  }
  // One WaveDrom display div whose source could not be read. The first drawing of a
  // page carries the skin the others refer to, so that part stays, at no size.
  function boxWaveError(host, source, line) {
    const svg = host.querySelector('svg');
    const skin = svg && svg.querySelector('defs') ? svg : null;
    if (skin) {
      Array.prototype.slice.call(skin.children).forEach(function (n) { if (n.tagName.toLowerCase() === 'g') skin.removeChild(n); });
      skin.setAttribute('style', 'position:absolute;width:0;height:0');
    }
    host.innerHTML = errorHtml('WaveDrom', source, line);
    if (skin) host.insertBefore(skin, host.firstChild);
  }
  // After WaveDrom.ProcessAll(): its own error lane becomes the box.
  function boxWaveErrors() {
    document.querySelectorAll('script[id^="InputJSON_"]').forEach(function (s) {
      const host = document.getElementById('WaveDrom_Display_' + s.id.slice(10));
      if (!host || !host.querySelector('tspan.error')) return;
      boxWaveError(host, waveSource(s), Number(s.getAttribute('data-md2doc-line')) || 0);
    });
  }

  // ── Print ─────────────────────────────────────────────────────────────────
  // Lengths are CSS px of the printed page (1px = 0.75pt) unless said otherwise;
  // a drawing's own units are its viewBox's.

  const PAGE_W = 658;            // the text column of an A4 page (fitForPrint's PRINT_COL_PX)
  const PAGE_H = 960;            // 257mm between the margins is 971
  const NOTE_H = 28;             // the 「接下頁」 line under a cut
  const MIN_FONT = 8;            // 6pt: smaller than this is not worth one page
  const WAVE_FONT = 8 / 0.75;    // 8pt: a folded waveform's text
  const NEXT_MIN = 0.35;         // a page of a cut drawing is filled at least this far

  // Costs of a cut, by what it would go through. Text is the last thing to cut, then
  // a box; a frame round several boxes (a subgraph, a loop) or a line along the cut
  // is only avoided.
  const COST_TEXT = 100000;
  const COST_BOX = 1000;
  const COST_FRAME = 10;
  const COST_LINE = 5;
  const COST_NEAR = 2;           // right beside a box, where a bar chart's rows leave nothing else
  const COST_TIGHT = 4;          // a gap too narrow to look like one

  let undo = [];
  function later(fn) { undo.push(fn); }
  function restorePrint() {
    const list = undo.reverse();
    undo = [];
    list.forEach(function (fn) { fn(); });
  }
  function setStyle(el, props) {
    const was = el.getAttribute('style');
    later(function () {
      // Read first: Chromium writes inline styles to the attribute lazily.
      if (was === null) { if (el.getAttribute('style') !== null) el.removeAttribute('style'); } else el.setAttribute('style', was);
    });
    Object.keys(props).forEach(function (k) { el.style.setProperty(k, props[k], 'important'); });
  }
  function px(n) { return (Math.round(n * 100) / 100) + 'px'; }

  function viewBoxOf(svg) {
    const v = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    if (v.length === 4 && v[2] > 0 && v[3] > 0) return { x: v[0], y: v[1], w: v[2], h: v[3] };
    return null;
  }
  // The width the drawing asks for: its width attribute, else mermaid's inline
  // max-width, else its own units.
  function askedWidth(svg, vb) {
    const m = /^\s*([\d.]+)(px|pt)?\s*$/.exec(svg.getAttribute('width') || '');
    if (m && Number(m[1]) > 0) return Number(m[1]) * (m[2] === 'pt' ? 4 / 3 : 1);
    return parseFloat(svg.style.maxWidth) > 0 && /px$/.test(svg.style.maxWidth) ? parseFloat(svg.style.maxWidth) : vb.w;
  }
  function hasOwnText(el) {
    for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 && c.nodeValue.trim()) return true;
    return false;
  }
  // The smallest text of a drawing, in its own units.
  function minFont(svg, skip) {
    const root = svg.getScreenCTM();
    const unit = root ? Math.sqrt(Math.abs(root.a * root.d - root.b * root.c)) : 1;
    let min = Infinity;
    svg.querySelectorAll('text, tspan, foreignObject *').forEach(function (el) {
      if (!hasOwnText(el) || (skip && el.closest(skip))) return;
      const size = parseFloat(getComputedStyle(el).fontSize);
      const g = el.closest('text, foreignObject');
      const m = g && g.getScreenCTM ? g.getScreenCTM() : null;
      const k = m && unit ? Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) / unit : 1;
      if (size * k > 0 && size * k < min) min = size * k;
    });
    return min;
  }

  // ── what stands round a drawing ──
  function blockOf(host, main) {
    return host.closest('.ed-block') || host.closest('figure.md-figure') || host.closest('.drawio') || host;
  }
  function sibling(el, dir) {
    let s = el[dir];
    while (s && /^(TEMPLATE|SCRIPT)$/.test(s.tagName)) s = s[dir];
    return s;
  }
  // The caption's element, or null: inside the figure, or the paragraph below.
  function captionOf(host, main) {
    const block = blockOf(host, main);
    const own = block.querySelector('figcaption, .md-figcaption');
    if (own) return own;
    const next = sibling(block, 'nextElementSibling');
    if (!next) return null;
    return next.matches('p.md-caption-below') ? next : next.matches('.ed-block') ? next.querySelector(':scope > p.md-caption-below') : null;
  }
  // The height a line of text takes on paper, wrapped to `avail`.
  function textHeight(el, avail) {
    const cs = getComputedStyle(el);
    const range = document.createRange();
    range.selectNodeContents(el);
    let w = 0;
    let tall = 0;
    Array.prototype.forEach.call(range.getClientRects(), function (r) { w += r.width; tall = Math.max(tall, r.height); });
    const lh = parseFloat(cs.lineHeight) || tall * 1.4;
    const side = ['marginTop', 'marginBottom', 'paddingTop', 'paddingBottom'].reduce(function (s, k) { return s + (parseFloat(cs[k]) || 0); }, 0);
    return Math.max(1, Math.ceil(w / (avail * 0.94))) * lh + side;
  }
  // The headings right above, which stay on the drawing's page.
  function headRoom(host, main, avail) {
    let el = blockOf(host, main);
    while (el.parentElement && el.parentElement !== main && !sibling(el, 'previousElementSibling')) el = el.parentElement;
    let sum = 0;
    for (let p = sibling(el, 'previousElementSibling'); p; p = sibling(p, 'previousElementSibling')) {
      const h = /^H[1-6]$/.test(p.tagName) ? p : p.matches('.ed-block[data-block-type="heading"]') ? p.querySelector('h1, h2, h3, h4, h5, h6') : null;
      if (!h) break;
      sum += textHeight(h, avail);
    }
    return sum;
  }
  function figureNumber(cap) {
    const m = cap && /^\s*(?:圖|Figure)\s*(\d+(?:[.．\-－–]\d+)*)\s*[：:]/i.exec(cap.textContent || '');
    return m ? m[1] : '';
  }

  // ── where a tall drawing may be cut ──
  // Every text line and shape as a span of the drawing's height, with its cost.
  function obstacles(svg, vb, cap) {
    const ctm = svg.getScreenCTM();
    const toUnits = function (r) {
      return { x0: (r.left - ctm.e) / ctm.a, x1: (r.right - ctm.e) / ctm.a, y0: (r.top - ctm.f) / ctm.d, y1: (r.bottom - ctm.f) / ctm.d };
    };
    const inDefs = 'defs, marker, symbol, clipPath, mask, pattern';
    const texts = [];
    const shapes = [];
    const out = [];
    const span = function (y0, y1, cost, pad) { out.push({ y0: y0 - pad, y1: y1 + pad, cost: cost }); };
    svg.querySelectorAll('text, foreignObject').forEach(function (el) {
      if (el.closest(inDefs)) return;
      const range = document.createRange();
      const walk = document.createTreeWalker(el, 4);
      while (walk.nextNode()) {
        if (!walk.currentNode.nodeValue.trim()) continue;
        range.selectNodeContents(walk.currentNode);
        Array.prototype.forEach.call(range.getClientRects(), function (r) {
          if (r.width > 0 && r.height > 0) texts.push(toUnits(r));
        });
      }
    });
    texts.forEach(function (t) { span(t.y0, t.y1, COST_TEXT, 1); });
    svg.querySelectorAll('rect, circle, ellipse, polygon, path, image, use, img').forEach(function (el) {
      if (el.closest(inDefs)) return;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 && r.height <= 0) return;
      const b = toUnits(r);
      const cs = getComputedStyle(el);
      const tag = el.tagName.toLowerCase();
      const filled = cs.fill !== 'none' && cs.fill !== 'transparent' && !/,\s*0\)$/.test(cs.fill) && Number(cs.fillOpacity) !== 0;
      const stroked = cs.stroke !== 'none';
      const picture = tag === 'image' || tag === 'use' || tag === 'img';
      if (!picture && !filled && !stroked) return;
      if (tag === 'path' && !filled && !/z\s*$/i.test(el.getAttribute('d') || '')) { lineSpans(el, b); tipSpans(el, cs); return; }
      if (b.x1 - b.x0 >= 0.95 * vb.w && b.y1 - b.y0 >= 0.95 * vb.h) return;   // the drawing's own ground
      b.picture = picture;
      b.edge = stroked ? (parseFloat(cs.strokeWidth) || 0) * Math.abs((el.getScreenCTM() || ctm).d / ctm.d) / 2 : 0;
      shapes.push(b);
    });
    svg.querySelectorAll('line, polyline').forEach(function (el) {
      if (!el.closest(inDefs)) lineSpans(el, toUnits(el.getBoundingClientRect()));
    });
    // Where an arrowhead, a crow's foot or a class diagram's triangle is, in the
    // drawing's units: it may stand beyond the end of its line as well as on it.
    function tipSpans(el, cs) {
      const m = el.getScreenCTM();
      const len = el.getTotalLength();
      if (!m || !len) return;
      const strokeWidth = parseFloat(cs.strokeWidth) || 1;
      const k = Math.abs(m.d / ctm.d);
      [[cs.markerStart, 0, Math.min(1, len)], [cs.markerEnd, len, Math.max(0, len - 1)]].forEach(function (t, end) {
        const id = /#([^"')]+)/.exec(t[0] || '');
        const marker = id && document.getElementById(id[1]);
        if (!marker || !marker.viewBox) return;
        const p = el.getPointAtLength(t[1]);
        const q = el.getPointAtLength(t[2]);
        // Its x axis runs along the line, from start to end, unless `orient` says otherwise.
        const orient = marker.getAttribute('orient') || '0';
        let turn = end ? Math.atan2(p.y - q.y, p.x - q.x) : Math.atan2(q.y - p.y, q.x - p.x);
        if (orient === 'auto-start-reverse') turn += end ? 0 : Math.PI;
        else if (orient !== 'auto') turn = (parseFloat(orient) || 0) * Math.PI / 180;
        const view = marker.viewBox.baseVal;
        const unit = k * (marker.getAttribute('markerUnits') === 'userSpaceOnUse' ? 1 : strokeWidth) *
          (view && view.width ? marker.markerWidth.baseVal.value / view.width : 1);
        const y = (p.matrixTransform(m).y - ctm.f) / ctm.d;
        let y0 = y;
        let y1 = y;
        Array.prototype.forEach.call(marker.children, function (c) {
          if (typeof c.getBBox !== 'function') return;
          const r = c.getBBox();
          [r.x, r.x + r.width].forEach(function (cx) {
            [r.y, r.y + r.height].forEach(function (cy) {
              const at = y + unit * ((cx - marker.refX.baseVal.value) * Math.sin(turn) + (cy - marker.refY.baseVal.value) * Math.cos(turn));
              y0 = Math.min(y0, at);
              y1 = Math.max(y1, at);
            });
          });
        });
        if (y1 > y0) span(y0, y1, COST_LINE, 1);
      });
    }
    // The parts of a line that run along a possible cut.
    function lineSpans(el, b) {
      if (b.x1 - b.x0 < 2) return;
      if (b.y1 - b.y0 < 2) { span(b.y0, b.y1, COST_LINE, 2); return; }
      if (typeof el.getTotalLength !== 'function') return;
      let len = 0;
      try { len = el.getTotalLength(); } catch (e) { return; }
      const m = el.getScreenCTM();
      if (!len || !m) return;
      const n = Math.min(400, Math.ceil(len / 6));
      let prev = null;
      for (let i = 0; i <= n; i++) {
        const q = el.getPointAtLength(len * i / n).matrixTransform(m);
        const u = { x: (q.x - ctm.e) / ctm.a, y: (q.y - ctm.f) / ctm.d };
        if (prev && Math.abs(u.x - prev.x) > 2 && Math.abs(u.y - prev.y) < 0.4) span(u.y, u.y, COST_LINE, 2);
        prev = u;
      }
    }
    // A shape that holds another shape with text in it is a frame round boxes.
    const inside = function (t, s) {
      const cx = (t.x0 + t.x1) / 2;
      const cy = (t.y0 + t.y1) / 2;
      return cx >= s.x0 && cx <= s.x1 && cy >= s.y0 && cy <= s.y1;
    };
    shapes.forEach(function (s) { s.text = !s.picture && texts.some(function (t) { return inside(t, s); }); });
    const area = function (s) { return (s.x1 - s.x0) * (s.y1 - s.y0); };
    shapes.forEach(function (s) {
      let cost = COST_BOX;
      if (!s.picture) {
        const frame = s.text && shapes.some(function (o) {
          return o !== s && o.text && area(o) < 0.9 * area(s) && o.x0 >= s.x0 - 1 && o.x1 <= s.x1 + 1 && o.y0 >= s.y0 - 1 && o.y1 <= s.y1 + 1;
        });
        // A long bar with no text (an activation in a sequence diagram) spans rows.
        if (frame || (!s.text && s.y1 - s.y0 > 60)) cost = COST_FRAME;
      }
      span(s.y0, s.y1, cost, s.edge || 0);
      span(s.y0, s.y1, COST_NEAR, 3);
    });
    return out;
  }

  // The best cut in [from, to]: the cheapest gap, the lowest one of equals, in its middle.
  function bestCut(spans, from, to) {
    const near = spans.filter(function (s) { return s.y1 > from - 200 && s.y0 < to + 200; });
    const ys = [from - 200, to + 200];
    near.forEach(function (s) { ys.push(s.y0, s.y1); });
    ys.sort(function (a, b) { return a - b; });
    const gaps = [];
    for (let i = 1; i < ys.length; i++) {
      const a = ys[i - 1];
      const b = ys[i];
      if (b - a < 0.01) continue;
      let cost = 0;
      near.forEach(function (s) { if (s.y0 < b - 0.005 && s.y1 > a + 0.005) cost += s.cost; });
      const last = gaps[gaps.length - 1];
      if (last && last.cost === cost && a - last.b < 0.01) last.b = b; else gaps.push({ a: a, b: b, cost: cost });
    }
    let best = null;
    gaps.forEach(function (g) {
      const lo = Math.max(g.a, from);
      const hi = Math.min(g.b, to);
      if (hi - lo < 0.01) return;
      const cost = g.cost + (g.b - g.a < 8 ? COST_TIGHT : 0);
      if (!best || cost <= best.cost) best = { cost: cost, y: Math.max(lo, Math.min(hi, (g.a + g.b) / 2)) };
    });
    return best;
  }
  // Where the pages of a drawing end, in its units. A page is filled as far as a
  // clean gap allows. With no clean gap in the lower part of a page (one box taller
  // than the page), a shorter page is taken; failing that the cut goes through the
  // box, never through a line of text while there is room between two lines.
  // A page holds something of the drawing: no cut below the top of the last text or
  // shape, and white space under the last one is not worth a page (`lastEnd()`).
  function drawnEnd(spans, vb) {
    let y = vb.y;
    let top = vb.y;
    spans.forEach(function (s) {
      if (s.cost < COST_LINE) return;
      y = Math.max(y, s.y1);
      top = Math.max(top, s.y0);
    });
    return y > vb.y ? { y: Math.min(y, vb.y + vb.h), top: top } : { y: vb.y + vb.h, top: vb.y + vb.h };
  }
  function cutsOf(spans, vb, firstCap, cap, lastCap) {
    const cuts = [];
    const drawn = drawnEnd(spans, vb);
    let y = vb.y;
    while (drawn.y - y > (cuts.length ? lastCap : Math.min(lastCap, firstCap)) && cuts.length < 200) {
      const room = Math.min(cuts.length ? cap : firstCap, drawn.y - y - 1);
      const to = drawn.top > y + room * 0.08 ? Math.min(y + room, drawn.top) : y + room;
      let best = bestCut(spans, Math.min(y + room * NEXT_MIN, to - 1), to);
      if (!best || best.cost >= COST_BOX) {
        const wider = bestCut(spans, y + room * 0.08, to);
        if (wider && (!best || wider.cost < best.cost)) best = wider;
      }
      y = best ? best.y : to;
      cuts.push(y);
    }
    return cuts;
  }
  // Where the last piece ends: with the drawing's own margin as far as the page holds it.
  function lastEnd(from, vb, lastCap) { return Math.min(vb.y + vb.h, from + lastCap); }

  // ── a tall drawing ──
  function pieceOf() {
    const div = document.createElement('div');
    div.className = 'print-piece';
    return div;
  }
  // The drawing itself stays in the page at no size: its markers, gradients and the
  // waveform skin are what the copies refer to.
  function standIn(host, svg, pieces) {
    setStyle(svg, { position: 'absolute', width: '0', height: '0', 'min-width': '0', 'min-height': '0', overflow: 'hidden' });
    pieces.forEach(function (p) {
      host.appendChild(p);
      later(function () { if (p.parentNode) p.parentNode.removeChild(p); });
    });
    for (let el = host; el && el.tagName !== 'MAIN'; el = el.parentElement) setStyle(el, { 'break-inside': 'auto' });
  }
  function sizeCopy(copy, w, h) {
    copy.setAttribute('style', 'width:' + px(w) + ' !important;height:' + px(h) + ' !important;min-width:0 !important;min-height:0 !important;' +
      'max-width:none !important;max-height:none !important;overflow:hidden !important;display:block;margin:0 auto');
  }

  function fitTall(host, svg, box, room) {
    const vb = box.vb;
    const h = vb.h * box.scale;
    if (h <= room.whole) return;
    const oneScale = room.whole / vb.h;
    const font = minFont(svg);
    if (font * oneScale >= MIN_FONT || font === Infinity) {
      setStyle(svg, { width: px(vb.w * oneScale), height: px(room.whole), 'min-width': '0', 'min-height': '0', 'max-height': 'none' });
      return;
    }
    if (h <= PAGE_H) return;   // fits a page, only not together with its heading or caption
    const capUnits = (PAGE_H - NOTE_H) / box.scale;
    const spans = obstacles(svg, vb, capUnits);
    const firstCap = capUnits - room.head / box.scale;
    const lastCap = (PAGE_H - room.cap) / box.scale;
    const cuts = cutsOf(spans, vb, firstCap, capUnits, lastCap);
    const texts = Array.prototype.slice.call(svg.querySelectorAll('*'));
    const ctm = svg.getScreenCTM();
    const textAt = [];
    texts.forEach(function (el, i) {
      if (!/^(text|foreignObject)$/.test(el.tagName)) return;
      const r = el.getBoundingClientRect();
      textAt.push({ i: i, y0: (r.top - ctm.f) / ctm.d, y1: (r.bottom - ctm.f) / ctm.d });
    });
    const no = room.number ? '圖 ' + room.number + ' ' : '';
    const edges = [vb.y].concat(cuts, [lastEnd(cuts.length ? cuts[cuts.length - 1] : vb.y, vb, cuts.length ? lastCap : Math.min(lastCap, firstCap))]);
    const pieces = [];
    for (let i = 1; i < edges.length; i++) {
      const y0 = edges[i - 1];
      const y1 = edges[i];
      const copy = svg.cloneNode(true);
      copy.setAttribute('viewBox', vb.x + ' ' + y0 + ' ' + vb.w + ' ' + (y1 - y0));
      copy.setAttribute('preserveAspectRatio', 'xMidYMin meet');
      sizeCopy(copy, vb.w * box.scale, (y1 - y0) * box.scale);
      // The text of the other pages is not in this one (it could be searched and copied).
      const all = copy.querySelectorAll('*');
      const gone = textAt.filter(function (t) { return t.y1 <= y0 || t.y0 >= y1; }).map(function (t) { return all[t.i]; });
      gone.forEach(function (n) { n.parentNode.removeChild(n); });
      const piece = pieceOf();
      if (i > 1) piece.classList.add('print-piece-next');
      piece.appendChild(copy);
      if (i < edges.length - 1) {
        const note = document.createElement('p');
        note.className = 'print-next';
        note.textContent = '（' + no + '接下頁）';
        piece.appendChild(note);
      }
      pieces.push(piece);
    }
    standIn(host, svg, pieces);
  }

  // ── a wide waveform ──
  function shiftX(el) {
    const m = /translate\(\s*(-?[\d.]+)/.exec((el && el.getAttribute('transform')) || '');
    return m ? Number(m[1]) : 0;
  }
  function shiftY(el) {
    const m = /translate\(\s*-?[\d.]+[\s,]+(-?[\d.]+)/.exec((el && el.getAttribute('transform')) || '');
    return m ? Number(m[1]) : 0;
  }
  function svgEl(name, attrs) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', name);
    Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    return el;
  }
  // A signal waveform as the engine drew it, read off its markup: null for a
  // register, a logic diagram, or one drawn without its cycle lines (config.marks
  // false), whose cycle width is written nowhere.
  function readWave(svg, vb) {
    const lanes = svg.querySelector('g[id^="lanes_"]');
    const marks = lanes && lanes.querySelector(':scope > g[id^="gmarks_"]');
    if (!marks || !lanes.querySelector('g[id^="wavelane_draw_"]')) return null;
    const lines = Array.prototype.slice.call(marks.querySelectorAll('line[id^="gmark_"]'));
    if (lines.length < 3) return null;
    const cycle = Number(lines[1].getAttribute('x1')) - Number(lines[0].getAttribute('x1'));
    const left = shiftX(lanes);
    const top = shiftY(lanes);
    const height = Number(lines[0].getAttribute('y2'));
    const BRICK = 20;
    const width = vb.w - Math.floor(left) - BRICK;   // insert-svg-template.js: one brick of margin
    if (!(cycle > 0) || !(width > cycle)) return null;
    const toLanes = lanes.getScreenCTM().inverse();
    const xSpan = function (el) {
      const r = el.getBoundingClientRect();
      return { x0: new DOMPoint(r.left, r.top).matrixTransform(toLanes).x, x1: new DOMPoint(r.right, r.bottom).matrixTransform(toLanes).x };
    };
    // Bus labels, each with the stretch of bus it names.
    const labels = [];
    lanes.querySelectorAll('g[id^="wavelane_draw_"]').forEach(function (draw, lane) {
      const dx = shiftX(draw);
      const bricks = Array.prototype.slice.call(draw.querySelectorAll(':scope > use')).map(function (u) {
        return { x: shiftX(u), name: (u.getAttribute('xlink:href') || u.getAttribute('href') || '').slice(1) };
      });
      Array.prototype.forEach.call(draw.querySelectorAll(':scope > text'), function (el, n) {
        const at = Number(el.getAttribute('x'));
        const w = el.getBBox().width;
        let i = -1;
        bricks.forEach(function (b, k) { if (b.x <= at) i = k; });
        let x0 = at - w / 2;
        let x1 = at + w / 2;
        if (i >= 0 && /v/.test(bricks[i].name)) {
          let a = i;
          while (a > 0 && /^vvv/.test(bricks[a].name)) a--;
          let b = i + 1;
          while (b < bricks.length && /^vvv/.test(bricks[b].name)) b++;
          // 6: half of the slope a bus changes over (the skin's label is set off by it).
          x0 = bricks[a].x + (/^vvv/.test(bricks[a].name) ? 0 : 6);
          x1 = b < bricks.length ? bricks[b].x + 6 : width - dx;
        }
        labels.push({ el: el, lane: lane, n: n, w: w, at: at + dx, dx: dx, x0: x0 + dx, x1: x1 + dx });
      });
    });
    // What may not be cut: an arrow with its text, a point's name, an over / under text.
    const whole = [];
    const arcs = lanes.querySelector(':scope > g[id^="wavearcs_"]');
    if (arcs) Array.prototype.forEach.call(arcs.children, function (el) { whole.push(xSpan(el)); });
    lanes.querySelectorAll(':scope > g[id^="wavelane_"] > g:not([id^="wavelane_draw_"]) text').forEach(function (el) { whole.push(xSpan(el)); });
    return { lanes: lanes, marks: marks, cycle: cycle, left: left, top: top, height: height, width: width, labels: labels, whole: whole, xSpan: xSpan };
  }
  // The x of every fold, both ends included, or null when no set of folds leaves
  // every arrow in one piece. Rows as even as the arrows allow, as few as fit, and a
  // fold rather beside a bus label's stretch than inside it.
  function foldsOf(w, perRow) {
    const n = Math.ceil(w.width / w.cycle - 0.01);
    const even = n / Math.ceil(n / perRow);
    const crossing = [];
    for (let c = 0; c <= n; c++) {
      const x = c * w.cycle;
      let cost = 0;
      if (w.whole.some(function (s) { return s.x0 < x - 1 && s.x1 > x + 1; })) cost = Infinity;
      else w.labels.forEach(function (l) {
        if (l.x0 >= x - 8 || l.x1 <= x + 8) return;
        // 1 for a label written twice, more when a part is too short for it.
        cost += 1 + (x - l.x0 < l.w ? 8 : 0) + (l.x1 - x < l.w ? 8 : 0);
      });
      crossing.push(cost);
    }
    const best = [{ cost: 0, from: -1 }];
    for (let b = 1; b <= n; b++) {
      best[b] = { cost: Infinity, from: -1 };
      const foldCost = b === n ? 0 : crossing[b];
      if (foldCost === Infinity) continue;
      for (let a = Math.max(0, b - perRow); a < b; a++) {
        const off = (b - a - even) / even;
        const cost = best[a].cost + 1000 + 60 * off * off + foldCost;
        if (cost < best[b].cost) best[b] = { cost: cost, from: a };
      }
    }
    if (best[n].cost === Infinity) return null;
    const cuts = [];
    for (let b = n; b >= 0; b = best[b].from) cuts.unshift(Math.min(b * w.cycle, w.width));
    return cuts;
  }
  // As much of a label as `room` holds, with 「…」; '' when not even one character does.
  function shorten(el, room) {
    const dots = parseFloat(getComputedStyle(el).fontSize) || 0;
    const n = el.getNumberOfChars();
    let k = 0;
    while (k < n && el.getSubStringLength(0, k + 1) + dots <= room) k++;
    return k ? el.textContent.slice(0, k).replace(/\s+$/, '') + '…' : '';
  }
  function foldWave(host, svg, box, room) {
    if (minFont(svg, 'g[id^="wavearcs_"]') * box.scale >= MIN_FONT) return false;
    const w = readWave(svg, box.vb);
    if (!w) return false;
    const vb = box.vb;
    const label = svg.querySelector('g[id^="wavelane_"] > text');
    const font = parseFloat(getComputedStyle(label).fontSize);
    const RIGHT = 20;
    // Rows of many lanes: small enough for a page, but never under 6pt.
    const scale = Math.min(WAVE_FONT / font, room.whole / vb.h);
    if (font * scale < MIN_FONT) return false;
    const perRow = Math.floor((box.avail / scale - w.left - RIGHT) / w.cycle);
    if (perRow < 1) return false;
    const folds = foldsOf(w, perRow);
    if (!folds || folds.length < 3) return false;

    const direct = function (sel) { return Array.prototype.slice.call(w.marks.querySelectorAll(sel)); };
    const titles = direct(':scope > text');
    const ticks = direct(':scope > g.muted > text');
    const isHead = function (el) { return Number(el.getAttribute('y')) < 0; };
    const headTicks = ticks.some(isHead);
    const footTicks = ticks.some(function (t) { return !isHead(t); });
    // Every row as wide as the widest, so the names stand in one column.
    let longest = 0;
    for (let r = 1; r < folds.length; r++) longest = Math.max(longest, folds[r] - folds[r - 1]);
    const width = w.left + longest + RIGHT;
    // Where each label a fold cuts is written: in every row that has room for all of it;
    // with room in none, shortened in the widest part. 5: the slope at an end of its
    // stretch and a little air; 2 at a fold.
    w.labels.forEach(function (l) {
      const parts = [];
      for (let r = 1; r < folds.length; r++) {
        const from = Math.max(l.x0, folds[r - 1]);
        const to = Math.min(l.x1, folds[r]);
        if (to <= from) continue;
        const lo = from + (from > l.x0 + 0.01 ? 2 : 5);
        const hi = to - (to < l.x1 - 0.01 ? 2 : 5);
        parts.push({ row: r, mid: (lo + hi) / 2, room: hi - lo });
      }
      l.rows = {};
      if (parts.length < 2) { if (parts[0]) l.rows[parts[0].row] = { whole: true }; return; }
      const fit = parts.filter(function (p) { return p.room >= l.w; });
      if (fit.length) { fit.forEach(function (p) { l.rows[p.row] = { mid: p.mid }; }); return; }
      const widest = parts.reduce(function (p, q) { return q.room > p.room ? q : p; });
      const text = shorten(l.el, widest.room);
      if (text) l.rows[widest.row] = { mid: widest.mid, text: text };
    });
    const rows = [];
    for (let r = 1; r < folds.length; r++) {
      const a = folds[r - 1];
      const b = folds[r];
      const first = r === 1;
      const last = r === folds.length - 1;
      const up = first ? w.top : headTicks ? 22 : 4;
      const down = last ? vb.h - w.top - w.height : footTicks ? 24 : 4;
      const height = up + w.height + down;
      const row = svg.cloneNode(false);
      row.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
      sizeCopy(row, width * scale, height * scale);
      const ground = svg.querySelector('g[id^="waves_"] > rect');
      if (ground) {
        const g = ground.cloneNode(false);
        g.setAttribute('width', width);
        g.setAttribute('height', height);
        row.appendChild(g);
      }
      // The group names and their braces, left of the signal names.
      const all = svgEl('g', { transform: 'translate(0,' + (up - w.top) + ')' });
      const groups = svg.querySelector('g[id^="groups_"]');
      if (groups) all.appendChild(groups.cloneNode(true));
      const lanes = svgEl('g', { transform: 'translate(' + w.left + ',' + w.top + ')' });
      all.appendChild(lanes);
      row.appendChild(all);
      const view = svgEl('svg', { x: 0, y: -4, width: b - a, height: w.height + 8, viewBox: a + ' -4 ' + (b - a) + ' ' + (w.height + 8), overflow: 'hidden' });
      view.setAttribute('style', 'overflow:hidden !important;max-width:none !important;width:' + (b - a) + 'px;height:' + (w.height + 8) + 'px;margin:0');
      lanes.appendChild(view);
      const shows = function (x0, x1) { return x1 > a + 0.01 && x0 < b - 0.01; };

      const grid = w.marks.querySelector(':scope > g:not(.muted)');
      if (grid) {
        const g = grid.cloneNode(false);
        Array.prototype.forEach.call(grid.children, function (l) {
          const x = Number(l.getAttribute('x1'));
          if (x >= a - 0.01 && x <= b + 0.01) g.appendChild(l.cloneNode(false));
        });
        view.appendChild(g);
      }
      let laneNo = 0;
      Array.prototype.forEach.call(w.lanes.children, function (part) {
        if (part === w.marks) return;
        if (!/^wavelane_/.test(part.id || '')) {   // arrows, gaps, piecewise lines
          const g = part.cloneNode(false);
          Array.prototype.forEach.call(part.children, function (el) {
            const s = w.xSpan(el);
            if (/^wavegap_/.test(el.id || '')) {
              const lane = el.cloneNode(false);
              Array.prototype.forEach.call(el.children, function (u) { if (shows(shiftX(u) - 12, shiftX(u) + 12)) lane.appendChild(u.cloneNode(true)); });
              g.appendChild(lane);
            } else if (shows(s.x0, s.x1)) g.appendChild(el.cloneNode(true));
          });
          view.appendChild(g);
          return;
        }
        const names = part.cloneNode(false);
        const waves = part.cloneNode(false);
        Array.prototype.forEach.call(part.children, function (el) {
          if (el.tagName.toLowerCase() === 'text') { names.appendChild(el.cloneNode(true)); return; }
          if (!/^wavelane_draw_/.test(el.id || '')) { waves.appendChild(el.cloneNode(true)); return; }
          const dx = shiftX(el);
          const draw = el.cloneNode(false);
          const lane = laneNo++;
          let n = 0;
          Array.prototype.forEach.call(el.children, function (u) {
            if (u.tagName.toLowerCase() !== 'text') {
              const x = shiftX(u) + dx;
              if (shows(x, x + 20)) draw.appendChild(u.cloneNode(true));
              return;
            }
            const l = w.labels.filter(function (k) { return k.lane === lane && k.n === n; })[0];
            n++;
            const here = l && l.rows[r];
            if (!here) return;
            const t = u.cloneNode(true);
            if (here.text) t.textContent = here.text;
            if (!here.whole) t.setAttribute('x', here.mid - l.dx);
            // Wider than its stretch, as on the screen, and at the edge of the row.
            else if (l.at - l.w / 2 < a || l.at + l.w / 2 > b) t.setAttribute('x', Math.max(a + l.w / 2 + 2, Math.min(b - l.w / 2 - 2, l.at)) - l.dx);
            draw.appendChild(t);
          });
          waves.appendChild(draw);
        });
        view.appendChild(waves);
        lanes.appendChild(names);
      });
      // The rulers go on from row to row; a number on a fold opens the next row.
      const nums = svgEl('g', { 'class': 'muted', 'text-anchor': 'middle' });
      ticks.forEach(function (t) {
        const x = Number(t.getAttribute('x'));
        if (x < a - 0.01 || (last ? x > b + 0.01 : x >= b - 0.01)) return;
        const c = t.cloneNode(true);
        c.setAttribute('x', x - a);
        nums.appendChild(c);
      });
      lanes.appendChild(nums);
      // The title once, over the first row; the foot's once, under the last.
      titles.forEach(function (t) {
        if (isHead(t) ? !first : !last) return;
        const c = t.cloneNode(true);
        const tw = t.getBBox().width;
        const fit = Math.min(1, (width - 8) / tw);
        const x = Math.max(tw * fit / 2 + 4 - w.left, Math.min((b - a) / 2, width - w.left - tw * fit / 2 - 4));
        c.setAttribute('x', 0);
        c.setAttribute('y', 0);
        c.setAttribute('transform', 'translate(' + x + ',' + t.getAttribute('y') + ') scale(' + fit + ')');
        lanes.appendChild(c);
      });
      const piece = pieceOf();
      piece.classList.add('print-wave-row');
      piece.appendChild(row);
      rows.push(piece);
    }
    standIn(host, svg, rows);
    // Only the skin is needed of it: laid out and tagged a second time, a page of
    // waveforms took Chromium twice as long to print.
    svg.querySelectorAll(':scope > g').forEach(function (g) { setStyle(g, { display: 'none' }); });
    return true;
  }

  // The height of a cell beside its drawings: its own when it is the tallest of its
  // row, else what its blocks say (the row stretches the others).
  function cellText(cell, own, rest) {
    const r = document.createRange();
    r.selectNodeContents(cell);
    const h = r.getBoundingClientRect().height;
    const sum = own.reduce(function (s, el) { return s + el.getBoundingClientRect().height; }, 0);
    return Math.min(rest, h - sum) + 16;
  }

  // ── all of them ──
  const HOSTS = '.mermaid, .graphviz, [id^="WaveDrom_Display_"], .wavedrom-diagram, .drawio-page, .inline-svg';
  function preparePrint() {
    restorePrint();
    const main = document.querySelector('main.content');
    if (!main) return;
    const cs = getComputedStyle(main);
    const mainW = main.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const availOf = function (el) {
      let holder = el.parentElement;
      while (holder !== main && holder.clientWidth === 0) holder = holder.parentElement;
      // A figure is as wide as its picture: it says nothing about the column.
      const fig = el.closest('figure.md-figure, .ed-block[data-image]');
      if (fig && fig !== main) holder = fig.parentElement;
      return Math.max(200, PAGE_W - Math.max(0, mainW - (holder === main ? mainW : holder.clientWidth)));
    };
    const roomOf = function (el, avail, label) {
      const cap = captionOf(el, main);
      const lastPart = !sibling(el, 'nextElementSibling') || !el.matches('.drawio-page');
      const firstPart = !sibling(el, 'previousElementSibling') || !el.matches('.drawio-page');
      const capH = cap && lastPart ? textHeight(cap, avail) + 6 : 0;
      const head = (firstPart ? headRoom(el, main, avail) : 0) + label;
      return { cap: capH, head: head, whole: PAGE_H - capH - head, number: figureNumber(cap) };
    };
    // Paper shows every named page of a drawing (the print stylesheet): they are
    // measured shown.
    main.querySelectorAll('.drawio-page[data-page-name][hidden]').forEach(function (p) {
      p.removeAttribute('hidden');
      later(function () { p.setAttribute('hidden', ''); });
    });
    main.querySelectorAll(HOSTS).forEach(function (host) {
      const svg = host.querySelector(':scope > svg');
      const vb = svg && viewBoxOf(svg);
      if (!vb || host.closest('td, th')) return;
      const r = svg.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return;
      try {
        const avail = availOf(host);
        const box = { vb: vb, avail: avail, scale: Math.min(askedWidth(svg, vb), avail) / vb.w };
        const room = roomOf(host, avail, host.hasAttribute('data-page-name') ? 34 : 0);
        if (!foldWave(host, svg, box, room)) fitTall(host, svg, box, room);
      } catch (e) {
        // The drawing prints as it did before this file: a print never fails over one.
        if (window.console) console.error('[md2doc] diagram not fitted for print', e);
      }
    });
    // A table row does not break: one taller than a page is printed over what follows it.
    // Its drawings and pictures share what the page has left.
    main.querySelectorAll('td, th').forEach(function (cell) {
      const own = Array.prototype.filter.call(cell.querySelectorAll('img, svg'), function (el) {
        return el.closest('td, th') === cell && !el.parentElement.closest('svg') && (el.tagName === 'IMG' || el.parentElement.matches(HOSTS)) && el.getBoundingClientRect().height > 40;
      });
      if (!own.length) return;
      const table = cell.closest('table');
      const zoom = parseFloat(table.style.zoom) || 1;
      let sum = 0;
      const sizes = own.map(function (el) { const r = el.getBoundingClientRect(); sum += r.height; return { w: r.width / zoom, h: r.height / zoom }; });
      const head = table.tHead ? table.tHead.getBoundingClientRect().height : 0;
      const rest = cell.getBoundingClientRect().height - sum;
      const ratio = Math.max(PAGE_H * 0.3, PAGE_H * 0.92 - head - Math.max(0, cellText(cell, own, rest))) / sum;
      if (ratio >= 1) return;
      own.forEach(function (el, i) {
        setStyle(el, { width: px(sizes[i].w * ratio), height: px(sizes[i].h * ratio), 'min-width': '0', 'min-height': '0', 'max-height': 'none' });
      });
    });
    // A picture has no parts to cut between: it is made to fit one page.
    main.querySelectorAll('img').forEach(function (img) {
      const r = img.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return;
      const avail = availOf(img);
      const w = Math.min(r.width, avail);
      if (img.closest('td, th')) return;
      const whole = roomOf(img, avail, 0).whole;
      const one = whole * r.width / r.height / w;
      // Under half its size nothing in it can be read: it runs over the pages it needs.
      if (one >= 1 || one < 0.5) return;
      setStyle(img, { width: px(whole * r.width / r.height), height: px(whole) });
    });
  }
  // Registered once the page is read, so after the theme runtime's own listeners:
  // a dark page has its light drawings back by then.
  function installPrint() {
    document.addEventListener('DOMContentLoaded', function () {
      window.addEventListener('beforeprint', preparePrint);
      window.addEventListener('afterprint', restorePrint);
    });
  }

  return {
    errorHtml: errorHtml, mermaidErrorLine: mermaidErrorLine, dotErrorLine: dotErrorLine, waveErrorLine: waveErrorLine,
    boxMermaidErrors: boxMermaidErrors, boxWaveError: boxWaveError, waveSource: waveSource, boxWaveErrors: boxWaveErrors,
    installPrint: installPrint, preparePrint: preparePrint, restorePrint: restorePrint,
    cutsOf: cutsOf, foldsOf: foldsOf,
  };
});
