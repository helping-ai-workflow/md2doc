/* The page of 比較版本 (lib/compare-page.js), in the edit page's view and in the
   exported file: the list, the stepping, 舊圖 / 新圖. Everything that changes the
   document or leaves the view is asked of the edit page (data.live), which is the
   window this one is in: lib/editor/page/compare.js. Interpolated raw into a
   script tag, so it must never contain a closing one. */
(function () {
  'use strict';
  var data = JSON.parse(document.getElementById('md2doc-compare-data').textContent);
  var list = data.changes;
  var $ = function (sel) { return document.querySelector(sel); };
  var all = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };
  var bar = $('.cmp-bar');
  var content = $('.content');
  var cur = null;       // the change picked, one of `list`
  var back = null;      // where the keyboard was when it went into the pop
  var pop = null;
  var tell = function (what, value) {
    if (data.live && window.parent !== window) window.parent.postMessage({ md2docCompare: what, value: value }, location.origin);
  };

  function marksOf(c) { return c.type === 'num' ? all('.content .cmp-num') : all('.content [data-c="' + c.id + '"]'); }
  function at(id) { return list.filter(function (c) { return String(c.id) === String(id); })[0] || null; }
  function shown(el) { return el.getClientRects().length > 0; }

  function show(fig, side) {
    fig.setAttribute('data-show', side);
    Array.prototype.forEach.call(fig.querySelectorAll('.cmp-sw button'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-f') === side)); });
  }

  function paint() {
    all('.content .cmp-on').forEach(function (el) { el.classList.remove('cmp-on', 'cmp-on-word', 'cmp-on-first', 'cmp-on-last'); });
    all('.cmp-list button').forEach(function (b) {
      var on = !!cur && b.getAttribute('data-g') === String(cur.id);
      if (on) { b.setAttribute('data-on', ''); b.setAttribute('aria-current', 'true'); b.scrollIntoView({ block: 'nearest' }); }
      else { b.removeAttribute('data-on'); b.removeAttribute('aria-current'); }
    });
    if (cur) frame(marksOf(cur));
    var count = $('.cmp-count');
    count.textContent = data.none ? '' : !list.length ? '沒有差異' : cur ? (list.indexOf(cur) + 1) + ' / ' + list.length : '共 ' + list.length + ' 處';
    if (cur) ['第 ', ' 處'].forEach(function (w, i) {
      var s = document.createElement('span');
      s.className = 'cmp-w'; // what a phone's bar has no room for
      s.textContent = w;
      count.insertBefore(s, i ? null : count.firstChild);
    });
    drawPop();
  }
  function drawPop() {
    if (pop) { pop.remove(); pop = null; }
    if (!cur || !data.live) return;
    pop = document.createElement('div');
    pop.className = 'cmp-pop';
    var t = document.createElement('span');
    t.textContent = cur.text;
    pop.appendChild(t);
    if (cur.back) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = '還原成舊版';
      // Once: the page is compared again, and the next change has its number then.
      b.addEventListener('click', function () {
        if (b.getAttribute('aria-disabled')) return;
        b.setAttribute('aria-disabled', 'true');
        tell('restore', cur.id);
      });
      pop.appendChild(b);
    }
    bar.after(pop);
    placePop();
  }
  function placePop() {
    if (!pop) return;
    var el = marksOf(cur).filter(shown)[0];
    var r = el ? el.getClientRects()[0] : null;
    var width = document.documentElement.clientWidth;
    // What holds the last of the lines a mark covers, for a mark of one piece.
    var low = el ? el.getBoundingClientRect().bottom : bar.getBoundingClientRect().bottom + 8;
    pop.style.top = (low + window.scrollY + 8) + 'px';
    pop.style.left = Math.max(8, Math.min(r ? r.left : 8, width - pop.offsetWidth - 8)) + 'px';
  }

  // The frame of the change picked. Words gone and come side by side have one
  // frame around both: two of them would lie over the letters where they meet.
  function frame(marks) {
    var prev = null;
    marks.forEach(function (el) {
      el.classList.add('cmp-on');
      if (getComputedStyle(el).display !== 'inline') { prev = null; return; }
      el.classList.add('cmp-on-word', 'cmp-on-first', 'cmp-on-last');
      if (prev && beside(prev, el)) { prev.classList.remove('cmp-on-last'); el.classList.remove('cmp-on-first'); }
      prev = el;
    });
  }
  function beside(a, b) {
    var home = function (el) { return el.closest('p, li, td, th, h1, h2, h3, h4, h5, h6, dd, dt, figcaption, div'); };
    if (home(a) !== home(b)) return false;
    var between = document.createRange();
    between.setStartAfter(a);
    between.setEndBefore(b);
    return !between.collapsed ? !between.toString() && !between.cloneContents().querySelector('img, svg, br') : true;
  }

  function pick(c, go) {
    cur = c;
    if (c && go) {
      var marks = marksOf(c);
      marks.forEach(function (m) {
        for (var d = m.parentElement; d; d = d.parentElement) if (d.tagName === 'DETAILS') d.open = true;
        var f = m.closest('.cmp-fig');
        if (f) show(f, 'new');
      });
      var el = marks.filter(shown)[0];
      if (el) {
        window.scrollTo(0, Math.max(0, el.getBoundingClientRect().top + window.scrollY - bar.offsetHeight - 110));
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
    paint();
  }
  function step(by) {
    if (!list.length) return;
    var i = cur ? list.indexOf(cur) : -1;
    pick(list[by > 0 ? (i + 1) % list.length : i < 1 ? list.length - 1 : i - 1], true);
  }

  // ── the menus of the bar ──
  var menu = null;
  function closeMenu(focus) {
    if (!menu) return false;
    var b = menu.opener;
    menu.el.remove();
    menu = null;
    b.setAttribute('aria-expanded', 'false');
    if (focus) b.focus();
    return true;
  }
  function openMenu(opener, title, rows, cls) {
    if (menu) { var same = menu.opener === opener; closeMenu(false); if (same) return; }
    var el = document.createElement('div');
    el.className = 'cmp-pick' + (cls ? ' ' + cls : '');
    el.setAttribute('role', 'menu');
    el.setAttribute('aria-label', title);
    var head = document.createElement('div');
    head.textContent = title;
    if (!cls) el.appendChild(head);
    rows.forEach(function (row) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', row.on === undefined ? 'menuitem' : 'menuitemradio');
      if (row.on !== undefined) b.setAttribute('aria-checked', String(!!row.on));
      if (row.on) b.setAttribute('data-on', '');
      b.textContent = row.name;
      if (row.note) { var s = document.createElement('span'); s.textContent = row.note; b.appendChild(s); }
      b.addEventListener('click', function () { closeMenu(true); row.run(); });
      el.appendChild(b);
    });
    opener.after(el);
    opener.setAttribute('aria-expanded', 'true');
    el.style.top = (bar.getBoundingClientRect().bottom) + 'px';
    menu = { el: el, opener: opener };
    var first = el.querySelector('[data-on]') || el.querySelector('button');
    first.focus();
    first.scrollIntoView({ block: 'nearest' });
  }
  var versions = [];
  function openPicker() {
    openMenu($('.cmp-old'), '和哪個舊版比較？', versions.map(function (v) {
      return { name: v.name, note: v.note, on: !!v.on, run: function () { if (!v.on) tell('pick', v.id); } };
    }).concat([{ name: '選擇另一個 .md 檔…', run: chooseFile }]));
  }

  // The file is chosen in this window: the press belongs to it.
  function chooseFile() {
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = '.md,.markdown,.mdown,.mkd,text/markdown';
    input.className = 'cmp-file';
    input.hidden = true;
    input.addEventListener('change', function () {
      var f = input.files[0];
      input.remove();
      if (f) f.arrayBuffer().then(function (bytes) { tell('file', { name: f.name, bytes: bytes }); });
    });
    all('.cmp-file').forEach(function (el) { el.remove(); });
    document.body.appendChild(input);
    input.click();
  }

  if (data.live) {
    ['dragover', 'drop'].forEach(function (t) { document.addEventListener(t, function (e) { e.preventDefault(); }); });
    $('.cmp-old').addEventListener('click', openPicker);
    $('.cmp-undo').addEventListener('click', function () { tell('undo'); });
    $('.cmp-close').addEventListener('click', function () { tell('close'); });
    $('.cmp-export').addEventListener('click', function () {
      openMenu($('.cmp-export'), '匯出', [
        { name: '匯出 PDF', run: function () { tell('export', 'pdf'); } },
        { name: '匯出 HTML（單一檔案）', run: function () { tell('export', 'html'); } },
      ], 'cmp-menu');
    });
  }
  $('.cmp-prev').addEventListener('click', function () { step(-1); });
  $('.cmp-next').addEventListener('click', function () { step(1); });
  var listEl = $('.cmp-list');
  if (listEl) {
    listEl.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-g]');
      if (!b) return;
      pick(at(b.getAttribute('data-g')), true);
      // By the keyboard: on to what can be done about it, and Esc comes back.
      var act = e.detail === 0 && pop && pop.querySelector('button');
      if (act) { back = b; act.focus({ preventScroll: true }); }
    });
    listEl.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      var b = document.activeElement;
      var to = b && (e.key === 'ArrowDown' ? b.nextElementSibling : b.previousElementSibling);
      e.preventDefault();
      if (!to || to.tagName !== 'BUTTON') return;
      to.focus();
      pick(at(to.getAttribute('data-g')), true);
    });
  }

  // ── the document ──
  // First in line: a picture that changed is picked by the first press, and the
  // reader's own press on it (the enlarged view) is the next one.
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (menu && !menu.el.contains(t) && !menu.opener.contains(t)) closeMenu(false);
    if (!content.contains(t)) return;
    var sw = t.closest('.cmp-sw button');
    if (sw) { show(sw.closest('.cmp-fig'), sw.getAttribute('data-f')); e.stopPropagation(); if (cur) { cur = null; paint(); } return; }
    var mark = t.closest('[data-c], .cmp-num');
    var c = mark ? (mark.classList.contains('cmp-num') ? list.filter(function (x) { return x.type === 'num'; })[0] : at(mark.getAttribute('data-c'))) : null;
    if (c && c !== cur) { e.preventDefault(); e.stopPropagation(); pick(c, false); return; }
    var link = t.closest('a[href]');
    if (link && data.live && !e.defaultPrevented && link.getAttribute('href')[0] !== '#') { e.preventDefault(); if (/^https?:|^mailto:/i.test(link.href)) window.open(link.href, '_blank', 'noopener'); return; }
    if (!c && cur && !String(window.getSelection())) { cur = null; paint(); }
  }, true);
  document.addEventListener('submit', function (e) { e.preventDefault(); }, true);

  document.addEventListener('keydown', function (e) {
    var key = e.key.toLowerCase();
    if (e.key === 'Escape') {
      if ($('.lightbox:not([hidden])') && shown($('.lightbox:not([hidden])'))) return;
      e.preventDefault();
      if (closeMenu(true)) return;
      if (cur) { cur = null; paint(); if (back) { back.focus(); back = null; } return; }
      tell('close');
      return;
    }
    if (menu && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      var rows = Array.prototype.slice.call(menu.el.querySelectorAll('button'));
      var i = rows.indexOf(document.activeElement);
      e.preventDefault();
      rows[(i + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length].focus();
      return;
    }
    if (menu && e.key === 'Tab') { closeMenu(true); return; }
    if (!data.live || !(e.ctrlKey || e.metaKey) || e.altKey) return;
    if (key === 'z' && !e.shiftKey) { e.preventDefault(); tell('undo'); }
    else if (key === 'y' || (key === 'z' && e.shiftKey)) { e.preventDefault(); tell('redo'); }
    else if (key === 's') { e.preventDefault(); tell('save'); }
    else if (key === 'p') { e.preventDefault(); window.print(); } // this page, not the one it is in
  });
  window.addEventListener('resize', placePop);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(placePop);

  var noteTimer = 0;
  // What the edit page calls once the page is up.
  window.md2docCompare = {
    versions: function (rows) { versions = rows; },
    openPicker: openPicker,
    released: function () { var b = pop && pop.querySelector('button'); if (b) b.removeAttribute('aria-disabled'); }, // 還原 could not be done
    canUndo: function (yes) { var b = $('.cmp-undo'); if (b) b.hidden = !yes; },
    place: function () { return { y: window.scrollY }; },
    // After a change was taken back: the same place, the keyboard on the bar.
    resume: function (place, focus) { if (place) window.scrollTo(0, place.y); if (focus) ($('.cmp-next:not(:disabled)') || $('.cmp-old')).focus({ preventScroll: true }); },
    // `stays`: until the next one; an empty one takes it away.
    note: function (text, stays) {
      var n = $('.cmp-note');
      if (!n) { n = document.createElement('div'); n.className = 'cmp-note'; n.setAttribute('role', 'status'); document.body.appendChild(n); }
      n.textContent = text;
      n.hidden = !text;
      clearTimeout(noteTimer);
      if (!stays) noteTimer = setTimeout(function () { n.hidden = true; }, 6000);
    },
  };
  tell('ready');
})();
