/* v3.28.0 (18): 「複製此節」, the part the reader page and the edit page share.
   Given the section's elements and its Markdown source it puts BOTH on the
   clipboard: text/html for Word / Outlook (computed styles inlined, every
   diagram or other svg turned into a PNG data URI, images as data URIs) and
   text/plain (the Markdown). UMD: inlined into the reader page by
   lib/md2doc.js and into the edit page by lib/editor/server.js, and
   require()-able in node for its pure helpers. It is interpolated raw into a
   <script>, so it never holds a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docSectionCopy = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // The properties that carry the look into a mail or a document. Layout
  // (position, flex, grid) is left out on purpose: a pasted fragment flows.
  var STYLE_PROPS = [
    'color', 'background-color', 'font-family', 'font-size', 'font-weight', 'font-style',
    'text-decoration-line', 'text-align', 'line-height', 'white-space', 'vertical-align',
    'margin-top', 'margin-bottom', 'margin-left', 'margin-right',
    'padding-top', 'padding-bottom', 'padding-left', 'padding-right',
    'border-top-width', 'border-top-style', 'border-top-color',
    'border-bottom-width', 'border-bottom-style', 'border-bottom-color',
    'border-left-width', 'border-left-style', 'border-left-color',
    'border-right-width', 'border-right-style', 'border-right-color',
    'border-collapse', 'list-style-type'
  ];
  // Chrome that is page UI, never content.
  var CHROME = '.heading-anchor, .sec-copy, .code-copy, button, script, style, template, ' +
    '.ed-handle, .ed-insert, .ed-handle-menu, .ed-sec-tools, .ed-fm-caption, [data-md2doc-chrome]';
  // An svg smaller than this on both sides is an icon (a callout's title
  // glyph): drawn as a PNG like the rest, but not counted as a figure.
  var ICON_MAX = 24;

  // The figures a section holds: its images and its drawn diagrams.
  function countFigures(nodes) {
    var n = 0;
    nodes.forEach(function (node) {
      var all = [node].concat(Array.prototype.slice.call(node.querySelectorAll('img, svg')));
      all.forEach(function (el) {
        var tag = (el.tagName || '').toLowerCase();
        if (tag !== 'img' && tag !== 'svg') return;
        if (tag === 'svg' && el.parentElement && el.parentElement.closest('svg')) return;
        if (el.closest(CHROME)) return;
        var r = el.getBoundingClientRect();
        if (tag === 'svg' && r.width <= ICON_MAX && r.height <= ICON_MAX) return;
        n++;
      });
    });
    return n;
  }

  // Walk the original and its clone side by side (same shape: nothing has
  // been removed from the clone yet) and copy each element's computed style.
  function inlineStyles(orig, copy) {
    if (orig.nodeType !== 1) return;
    var cs = window.getComputedStyle(orig);
    var decl = [];
    for (var i = 0; i < STYLE_PROPS.length; i++) {
      var v = cs.getPropertyValue(STYLE_PROPS[i]);
      if (v !== '') decl.push(STYLE_PROPS[i] + ':' + v);
    }
    copy.setAttribute('style', decl.join(';'));
    var a = orig.children;
    var b = copy.children;
    for (var k = 0; k < a.length && k < b.length; k++) {
      if ((a[k].namespaceURI || '').indexOf('svg') !== -1) continue;
      inlineStyles(a[k], b[k]);
    }
  }

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('image did not load')); };
      img.src = src;
    });
  }

  // An svg element -> a PNG data URI at twice its on-screen size. Its
  // currentColor is pinned to the colour it shows (an icon's stroke).
  function svgToPng(svg) {
    var r = svg.getBoundingClientRect();
    var w = Math.max(1, Math.round(r.width));
    var h = Math.max(1, Math.round(r.height));
    var clone = svg.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(w));
    clone.setAttribute('height', String(h));
    clone.style.color = window.getComputedStyle(svg).color;
    var xml = new XMLSerializer().serializeToString(clone);
    var url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
    return loadImage(url).then(function (img) {
      var c = document.createElement('canvas');
      c.width = w * 2; c.height = h * 2;
      var ctx = c.getContext('2d');
      ctx.scale(2, 2);
      ctx.drawImage(img, 0, 0, w, h);
      return { src: c.toDataURL('image/png'), w: w, h: h };
    });
  }

  // An <img> whose src is not a data URI yet, read through a canvas. A
  // picture the canvas may not read (another origin) keeps its address.
  function imgToData(img) {
    var src = img.getAttribute('src') || '';
    if (/^data:/i.test(src)) return Promise.resolve(null);
    return loadImage(img.currentSrc || img.src).then(function (im) {
      var c = document.createElement('canvas');
      c.width = im.naturalWidth; c.height = im.naturalHeight;
      c.getContext('2d').drawImage(im, 0, 0);
      return c.toDataURL('image/png');
    }).catch(function () { return null; });
  }

  // The section's HTML for the clipboard, as a promise of a string.
  function buildHtml(nodes, finish) {
    var holder = document.createElement('div');
    var jobs = [];
    nodes.forEach(function (node) {
      var copy = node.cloneNode(true);
      inlineStyles(node, copy);
      // Pair every svg / img of the original with the clone's, in document
      // order, before any chrome is taken out of the clone.
      var os = Array.prototype.slice.call(node.querySelectorAll('svg, img'));
      var cs = Array.prototype.slice.call(copy.querySelectorAll('svg, img'));
      if (node.matches && node.matches('svg, img')) { os.unshift(node); cs.unshift(copy); }
      os.forEach(function (o, i) {
        var c = cs[i];
        if (!c || o.closest(CHROME)) return;
        if (o.tagName.toLowerCase() === 'svg') {
          if (o.parentElement && o.parentElement.closest('svg')) return;
          jobs.push(svgToPng(o).then(function (png) {
            var im = document.createElement('img');
            im.setAttribute('src', png.src);
            im.setAttribute('width', String(png.w));
            im.setAttribute('height', String(png.h));
            im.setAttribute('alt', '');
            im.setAttribute('style', 'vertical-align:middle');
            if (c.parentNode) c.parentNode.replaceChild(im, c);
            // A drawing the canvas refuses to export (Chromium taints it for
            // an svg with foreignObject, e.g. Mermaid's html labels) stays
            // an svg: a mail client that cannot show it still has the text.
          }).catch(function () {}));
        } else {
          jobs.push(imgToData(o).then(function (data) { if (data) c.setAttribute('src', data); }));
        }
      });
      holder.appendChild(copy);
    });
    return Promise.all(jobs).then(function () {
      Array.prototype.slice.call(holder.querySelectorAll(CHROME)).forEach(function (el) {
        if (el.parentNode) el.parentNode.removeChild(el);
      });
      Array.prototype.slice.call(holder.querySelectorAll('[contenteditable]')).forEach(function (el) {
        el.removeAttribute('contenteditable');
      });
      if (finish) finish(holder);
      return '<html><head><meta charset="utf-8"></head><body>' + holder.innerHTML + '</body></html>';
    });
  }

  // Puts the section on the clipboard. Resolves with the figure count;
  // rejects when the browser refuses (no clipboard API, or no permission).
  // Must be called from the click itself: the ClipboardItem is created
  // synchronously and the HTML arrives later as its promise.
  function copySection(nodes, markdown, finish) {
    var figures = countFigures(nodes);
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard || !navigator.clipboard.write) {
      return Promise.reject(new Error('clipboard unavailable'));
    }
    var html = buildHtml(nodes, finish).then(function (s) { return new Blob([s], { type: 'text/html' }); });
    var item;
    try {
      item = new ClipboardItem({
        'text/html': html,
        'text/plain': new Blob([markdown], { type: 'text/plain' })
      });
    } catch (e) {
      return Promise.reject(e);
    }
    return navigator.clipboard.write([item]).then(function () { return figures; });
  }

  // 「已複製 標題（含 3 張圖）」, the parenthesis only when there are figures.
  function copiedMessage(title, figures) {
    return '已複製 ' + title + (figures > 0 ? '（含 ' + figures + ' 張圖）' : '');
  }
  var FAILED_MESSAGE = '無法複製（瀏覽器拒絕存取剪貼簿）';

  // The end of a section in a list of headings: the index of the next one
  // at the same depth or shallower, or the list's length.
  function sectionEnd(depths, i) {
    for (var k = i + 1; k < depths.length; k++) if (depths[k] <= depths[i]) return k;
    return depths.length;
  }

  // ── the reader page ────────────────────────────────────────────────────
  var CHECK_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M20 6 9 17l-5-5"/></svg>';
  var ALERT_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="10"/>' +
    '<line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg>';
  var toastTimer = null;
  // The reader's toast: bottom centre, gone after four seconds (a pointer
  // over it holds it), replaced by the next one.
  function showToast(message, isError) {
    var old = document.querySelector('.md2doc-toast');
    if (old) old.parentNode.removeChild(old);
    clearTimeout(toastTimer);
    var el = document.createElement('div');
    el.className = 'md2doc-toast';
    el.setAttribute('role', 'status');
    if (isError) el.setAttribute('data-level', 'error');
    el.innerHTML = isError ? ALERT_SVG : CHECK_SVG;
    var span = document.createElement('span');
    span.textContent = message;
    el.appendChild(span);
    document.body.appendChild(el);
    var arm = function (ms) { toastTimer = setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, ms); };
    el.addEventListener('mouseenter', function () { clearTimeout(toastTimer); });
    el.addEventListener('mouseleave', function () { arm(1500); });
    arm(4000);
    return el;
  }

  // A heading's visible text, without the # and the button.
  function headingTitle(h) {
    var c = h.cloneNode(true);
    Array.prototype.slice.call(c.querySelectorAll(CHROME)).forEach(function (x) { x.parentNode.removeChild(x); });
    return (c.textContent || '').replace(/\s+/g, ' ').trim();
  }

  // The section's elements on the reader page: the heading and its next
  // siblings up to the next heading at its depth or shallower. The notes it
  // cites follow as their own short list, numbered as on the page.
  function readerSectionNodes(h) {
    var depth = Number(h.getAttribute('data-reader-depth'));
    var nodes = [h];
    for (var n = h.nextElementSibling; n; n = n.nextElementSibling) {
      if (n.hasAttribute('data-reader-heading') && Number(n.getAttribute('data-reader-depth')) <= depth) break;
      if (n.hasAttribute('data-footnotes') || n.tagName === 'SCRIPT') break;
      nodes.push(n);
    }
    var cited = {};
    nodes.forEach(function (node) {
      Array.prototype.slice.call(node.querySelectorAll('sup.fn a[href^="#fn-"]')).forEach(function (a) {
        cited[a.getAttribute('href').slice(4)] = true;
      });
    });
    var notes = document.querySelector('[data-footnotes]');
    if (notes && Object.keys(cited).length) {
      // Kept as the page's own element so its styles can be read; the
      // clone that is copied loses the notes the section does not cite.
      nodes.push({ footnotes: notes, cited: cited });
    }
    return nodes;
  }

  function installReader() {
    var dataEl = document.getElementById('md2doc-section-source');
    if (!dataEl) return;
    var data;
    try { data = JSON.parse(dataEl.textContent); } catch (e) { return; }
    document.addEventListener('click', function (event) {
      var btn = event.target && event.target.closest && event.target.closest('.sec-copy');
      if (!btn || btn.hasAttribute('data-edit-sec-copy')) return;
      event.preventDefault();
      var h = btn.closest('[data-reader-heading]');
      var sec = data.sections[Number(btn.getAttribute('data-sec'))];
      if (!h || !sec) return;
      var md = data.text.slice(sec[0], sec[1]).replace(/\n+$/, '');
      sec[2].forEach(function (j) {
        md += '\n\n' + data.text.slice(data.notes[j][0], data.notes[j][1]).replace(/\n+$/, '');
      });
      var picked = readerSectionNodes(h);
      var nodes = [];
      var trim = null;
      picked.forEach(function (p) { if (p.footnotes) trim = p; else nodes.push(p); });
      if (trim) nodes.push(trim.footnotes);
      var title = headingTitle(h);
      copySection(nodes, md, trim ? function (holder) {
        var sec2 = holder.querySelector('[data-footnotes]');
        if (!sec2) return;
        Array.prototype.slice.call(sec2.querySelectorAll('li[id^="fn-"]')).forEach(function (li) {
          var n = li.getAttribute('id').slice(3);
          if (!trim.cited[n]) li.parentNode.removeChild(li);
          else li.setAttribute('value', n);
        });
      } : null).then(function (figures) {
        showToast(copiedMessage(title, figures), false);
      }, function () {
        showToast(FAILED_MESSAGE, true);
      });
    });
  }

  return { copySection: copySection, installReader: installReader, showToast: showToast,
    headingTitle: headingTitle, copiedMessage: copiedMessage, FAILED_MESSAGE: FAILED_MESSAGE,
    sectionEnd: sectionEnd, countFigures: countFigures, buildHtml: buildHtml };
});
