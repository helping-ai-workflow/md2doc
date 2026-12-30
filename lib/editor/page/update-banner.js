'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageUpdateBanner` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageUpdateBanner = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// 「有新版本」 on the Windows zip: the daily check, the banner, 「更新到 X.Y.Z」 with its
// round over every open page, the way back to the same place after it, and the
// 檢查更新 switch the shortcut sheet shows. Its pure core is ../update-notice.js.
//
// Document: blocks, mtimeMs.
// State read: nothing.
// State written: nothing.
// Gives: updateInfo, updateLeaving, handleUpdateEvent, updatePlace, waitForUpdatedServer,
//   buildUpdateSwitch.
function create(page) {
  const {
    docState, ED, icons, contentEl, switchAwayFrom, documentIsDirty, showUnexpectedFailure,
    blockContentEl, commitThenSave, captureCaretForSave, restoreCaretForSave, caretUnitAfterRender,
    placeCaretAtUnit, rememberViewForReload,
  } = page;

  // ── v3.33.0: 「有新版本」 (the Windows zip only) ─────────────────────────
  // Approved preview KkuZwMgiDxKuceVPsEWrh4: option A, the banner under the
  // toolbar, and the 檢查更新 switch at the foot of the shortcut sheet. The
  // server hands `ED.update` ({ current, state }) only to a page of the zip
  // that nobody switched off; anywhere else nothing here runs. At most once a
  // day, a while after the page opened, the page itself asks GitHub (so the
  // browser's proxy settings apply) with ONE GET of CHECK_URL: no cookies, no
  // referrer, nothing about the document or this version. Any failure shows
  // nothing (afterFailure() also honours GitHub's rate-limit hints). The
  // result goes to settings.json through POST /api/update, where the
  // launcher's dialog reads it too.
  const updateLib = window.md2docUpdateNotice || null;
  const updateInfo = updateLib && ED.update && ED.update.current ? ED.update : null;
  let updateState = updateInfo ? Object.assign({}, updateInfo.state) : null;
  let updateBannerEl = null;
  const UPDATE_CHECK_DELAY_MS = 1500;
  function postUpdateState(patch) {
    updateState = Object.assign({}, updateState, patch);
    return fetch('/api/update', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch),
    }).then((r) => (r.ok ? r.json() : null)).then((j) => { if (j && j.state) updateState = j.state; }, () => {});
  }
  function checkForUpdate() {
    if (!updateInfo || !updateLib.shouldCheck(updateState, Date.now())) return Promise.resolve();
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), updateLib.TIMEOUT_MS) : null;
    const failed = (failure) => updateLib.afterFailure(updateState, failure, Date.now());
    return fetch(updateLib.CHECK_URL, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
      signal: ctl ? ctl.signal : undefined })
      .then((res) => {
        if (!res.ok) {
          return failed({ status: res.status, retryAfter: res.headers.get('retry-after'),
            rateLimitReset: res.headers.get('x-ratelimit-reset') });
        }
        return res.json().then((j) => updateLib.afterResponse(updateState, j, Date.now()), () => failed(null));
      }, () => failed(null))
      .then((next) => {
        if (timer) clearTimeout(timer);
        const patch = {};
        ['lastCheck', 'backoffUntil', 'latest', 'asset'].forEach((k) => { if (next[k] !== undefined) patch[k] = next[k]; });
        return postUpdateState(patch);
      })
      .then(showUpdateBanner, () => {});
  }
  function hideUpdateBanner() {
    if (updateBannerEl) { updateBannerEl.remove(); updateBannerEl = null; }
  }
  // ── v3.36.0: 「更新到 X.Y.Z」 installs in place (approved preview
  // Q7zivfCKm1TPshW3ZxDbzX). The launcher downloads, checks and swaps
  // (windows/launcher/src/selfupdate/); this page starts it through
  // POST /api/update/start, follows `_update\progress.json` through
  // /api/update/status, and on 「儲存並更新」 saves, asks /api/update/apply and
  // hands over: the server ends, the launcher swaps and opens this file again
  // in a new tab. updateLib.bannerOf() decides which one banner shows.
  let updateProgress = updateInfo ? (updateInfo.progress || null) : null;
  // A banner decided here rather than by progress.json: the busy answer, a
  // start whose first progress has not been written yet.
  let updateLocal = null;
  let updateStartedAt = 0;
  let updateReadyLater = false;
  let updatePollTimer = null;
  let updateLeaving = false;
  const UPDATE_POLL_MS = 500;
  const UPDATE_START_GRACE_MS = 15000;
  function updateModel() {
    if (updateLocal) return updateLocal;
    const m = updateLib.bannerOf ? updateLib.bannerOf({ current: updateInfo.current, state: updateState,
      install: updateInfo.install, progress: updateProgress }, Date.now()) : null;
    if (m && m.kind === 'ready' && updateReadyLater) return null;
    if (updateStartedAt && (!m || m.kind === 'offer')) {
      // Started, and the launcher has not written its first progress yet.
      if (Date.now() - updateStartedAt < UPDATE_START_GRACE_MS) {
        return { kind: 'downloading', version: (m && m.version) || updateState.latest || '', received: 0, total: 0 };
      }
      updateStartedAt = 0;
      return { kind: 'error', code: 'io', version: updateState.latest || '', from: updateInfo.current, detail: '', need: 0, free: 0 };
    }
    return m;
  }
  function postUpdateApi(what, body) {
    return fetch('/api/update/' + what, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
    }).then((r) => r.json().then((j) => ({ status: r.status, j }), () => ({ status: r.status, j: {} })));
  }
  function pollUpdate() {
    updatePollTimer = null;
    postUpdateApi('status').then(({ j }) => {
      updateProgress = j.progress || null;
      // The launcher's first word on this start ends the wait for it.
      if (updateStartedAt && updateProgress && Number(updateProgress.at) >= updateStartedAt - 2000) updateStartedAt = 0;
      showUpdateBanner();
    }, () => { if (!updateLeaving) schedulePoll(); });
  }
  function schedulePoll() {
    if (!updatePollTimer && !updateLeaving) updatePollTimer = setTimeout(pollUpdate, UPDATE_POLL_MS);
  }
  function startUpdate() {
    updateLocal = null;
    updateReadyLater = false;
    updateStartedAt = Date.now();
    updateProgress = null;
    showUpdateBanner();
    postUpdateApi('start').then(({ status }) => {
      if (status !== 200) updateStartedAt = 0;
      showUpdateBanner();
      schedulePoll();
    }, () => {});
  }
  function openUpdateUrl(url) {
    const w = window.open(url, '_blank', 'noopener,noreferrer');
    if (w) try { w.opener = null; } catch (e) { /* cross-origin */ }
  }
  // 「儲存並更新」: what is open is resolved and saved first (a failed save or a
  // conflict shows its own card and nothing else happens), then the launcher
  // takes over and this server ends.
  async function applyUpdate(version) {
    await commitThenSave();
    if (documentIsDirty()) return;
    // v3.36.0 batch 2: /api/update/apply runs the round (every open md2doc
    // page saves or is asked, then says where it is: this one too, through
    // its own `prepare` event) and answers once it is decided.
    const { status, j } = await postUpdateApi('apply').catch(() => ({ status: 0, j: {} }));
    if (status === 200) return;
    if (status === 409 && ['declined', 'blocked', 'timeout', 'unreachable'].indexOf(j.error) !== -1) {
      updateLocal = { kind: 'error', code: 'round-' + j.error, version, files: j.files || [] };
      showUpdateBanner();
      return;
    }
    updateLocal = null;
    pollUpdate();
  }
  // ── v3.36.0 batch 2: the round, seen from one page (approved preview v2:
  // ④ 先存檔, ⑤ 換版中, ⑥ 回到原頁). The server says `prepare` on the
  // /api/alive stream; the page resolves what is open, saves, or asks when
  // there are unsaved changes; notes where it is (the block at the top of the
  // window by its source line, how far down it sits, the caret by block and
  // place); answers /api/update/prepared; and waits for the same address to
  // answer again, then reloads itself. After the reload restoreUpdatePlace()
  // puts the window and the caret back. ──
  let updateRoundId = null;
  let updateAskEl = null;
  const RESUME_KEY = 'md2doc-update-resume:' + ED.fileId;
  const UPDATE_RESUME_PING_MS = 500;
  const UPDATE_RESUME_GIVE_UP_MS = 90000;
  function handleUpdateEvent(msg) {
    if (!updateInfo || !msg) return;
    if (msg.type === 'prepare') {
      updateRoundId = msg.id;
      prepareForUpdate(msg).catch(showUnexpectedFailure);
    } else if (msg.type === 'abort' && msg.id === updateRoundId) {
      updateRoundId = null;
      if (updateAskEl) { updateAskEl.remove(); updateAskEl = null; }
      const leave = document.querySelector('.ed-update-leave');
      if (leave) leave.remove();
      updateLeaving = false;
      try { sessionStorage.removeItem(RESUME_KEY); } catch (e) { /* none */ }
      pollUpdate();
    }
  }
  // 「有未儲存的變更」: the preview's ④ dialog, inside this page.
  function askToSaveForUpdate(version) {
    return new Promise((resolve) => {
      const scrim = document.createElement('div');
      scrim.className = 'ed-update-leave ed-update-ask';
      scrim.setAttribute('role', 'dialog');
      scrim.setAttribute('aria-modal', 'true');
      const box = document.createElement('div');
      const t = document.createElement('b');
      t.textContent = '「' + String(ED.fileName || '') + '」有未儲存的變更';
      const p = document.createElement('p');
      p.textContent = 'md2doc 要重新啟動才能換成 ' + version + '。先儲存再更新嗎？換好後會回到這一頁的同一個位置。';
      const row = document.createElement('div');
      row.className = 'ed-update-ask-row';
      const finish = (v) => { scrim.remove(); if (updateAskEl === scrim) updateAskEl = null; resolve(v); };
      const no = updateButton('先不要更新', 'ed-update-ask-no', () => finish(false));
      const yes = updateButton('儲存並更新', 'ed-update-go ed-update-ask-yes', () => finish(true));
      row.appendChild(no); row.appendChild(yes);
      box.appendChild(t); box.appendChild(p); box.appendChild(row);
      scrim.appendChild(box);
      scrim.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
      document.body.appendChild(scrim);
      updateAskEl = scrim;
      yes.focus();
    });
  }
  // Where this page is: the block at the top of the window (by its first
  // source line, which survives a render) and how far down the window it
  // starts, and the caret (captureCaretForSave()'s note, by line).
  function updatePlace() {
    const top = (document.querySelector('.ed-toolbar') || { getBoundingClientRect: () => ({ bottom: 0 }) }).getBoundingClientRect().bottom;
    let at = null;
    for (const el of contentEl.querySelectorAll('.ed-block[data-block-id]')) {
      const r = el.getBoundingClientRect();
      if (r.bottom > top) {
        const rec = docState.blocks.find((b) => b.id === Number(el.getAttribute('data-block-id')));
        if (rec) at = { line: rec.startLine, dy: Math.round(r.top) };
        break;
      }
    }
    const c = captureCaretForSave();
    const caret = c && !c.transient && c.startLine ? { line: c.startLine, place: c.place || null, offset: c.offset } : null;
    return { mtimeMs: docState.mtimeMs, top: at, scrollY: Math.round(window.scrollY), caret };
  }
  function showUpdateLeave() {
    updateLeaving = true;
    hideUpdateBanner();
    if (document.querySelector('.ed-update-leave:not(.ed-update-ask)')) return;
    const leave = document.createElement('div');
    leave.className = 'ed-update-leave';
    leave.setAttribute('role', 'status');
    const box = document.createElement('div');
    const t = document.createElement('b');
    t.textContent = '正在更新 md2doc…';
    const p = document.createElement('p');
    p.textContent = '已儲存。換好後這一頁會自動回來，回到你剛才的位置。';
    const p2 = document.createElement('p');
    p2.textContent = '請不要關掉這個分頁。';
    const bar = document.createElement('span');
    bar.className = 'ed-update-prog';
    bar.appendChild(document.createElement('i'));
    box.appendChild(t); box.appendChild(p); box.appendChild(p2); box.appendChild(bar);
    leave.appendChild(box);
    document.body.appendChild(leave);
  }
  async function prepareForUpdate(msg) {
    const id = msg.id;
    if (updateAskEl) return;
    // What is open is resolved first (as a save does: the caret taken before
    // and put back after), then the place is noted, before any question takes
    // the focus; a save leaves the lines where they are, so it stays true.
    const caret0 = captureCaretForSave();
    await switchAwayFrom();
    restoreCaretForSave(caret0);
    let state = 'ready';
    const place = updatePlace();
    if (documentIsDirty()) {
      const caret = captureCaretForSave();
      const yes = await askToSaveForUpdate(msg.version);
      restoreCaretForSave(caret);
      if (updateRoundId !== id) return; // the round ended while the question was open
      if (!yes) state = 'declined';
      else {
        await commitThenSave();
        if (documentIsDirty()) state = 'blocked';
        place.mtimeMs = docState.mtimeMs;
      }
    }
    if (state === 'ready') { try { sessionStorage.setItem(RESUME_KEY, JSON.stringify(place)); } catch (e) { /* the server keeps a copy */ } }
    if (state !== 'ready') { try { sessionStorage.removeItem(RESUME_KEY); } catch (e) { /* none */ } }
    const res = await postUpdateApi('prepared', { id, fileId: ED.fileId, state, resume: state === 'ready' ? place : null }).catch(() => ({ status: 0 }));
    if (state === 'ready' && res.status === 200 && updateRoundId === id) showUpdateLeave();
  }
  // The server is gone (the swap): ask the same address until it answers,
  // then reload; a tab that waited too long says where the file went.
  let updateResumeTimer = null;
  function waitForUpdatedServer() {
    if (updateResumeTimer) return;
    const started = Date.now();
    const tick = () => {
      fetch('/api/ping', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fileId: ED.fileId }) })
        .then((r) => {
          if (r.ok) { rememberViewForReload(); location.reload(); return; }
          throw new Error('not yet');
        })
        .catch(() => {
          // (A test may shorten the wait: window.__md2docResumeGiveUpMs.)
          if (Date.now() - started > (window.__md2docResumeGiveUpMs || UPDATE_RESUME_GIVE_UP_MS)) { updateGaveUp(); return; }
          updateResumeTimer = setTimeout(tick, UPDATE_RESUME_PING_MS);
        });
    };
    updateResumeTimer = setTimeout(tick, UPDATE_RESUME_PING_MS);
  }
  // The preview's 「分頁沒辦法沿用」: the launcher opened the file in a new tab.
  function updateGaveUp() {
    const leave = document.querySelector('.ed-update-leave');
    if (leave) leave.remove();
    const u = updateWrap('gave-up', '', 'download');
    updateText(u.bar, 'md2doc 已更新，這份文件在新分頁開啟了。', '這一頁可以關掉。');
    u.bar.appendChild(updateButton('關閉這頁', 'ed-update-closetab', () => window.close()));
    u.bar.appendChild(updateClose('關閉', () => u.wrap.remove()));
    placeUpdateBanner(u.wrap);
  }
  // After the reload (or in the new tab): the window and the caret back where
  // they were, and the server told so. The caret only when the file is the
  // bytes it was saved as (nobody changed it during the swap).
  let updateResumed = false;
  function restoreUpdatePlace() {
    let place = null;
    try { place = JSON.parse(sessionStorage.getItem(RESUME_KEY) || 'null'); sessionStorage.removeItem(RESUME_KEY); } catch (e) { place = null; }
    if (!place && ED.resume) place = ED.resume;
    if (!place) return;
    updateResumed = true;
    // Drawn again first: the 「已更新」 note now also says the page is back where
    // it was, pinned under the toolbar (owner's choice B) so it is seen at any
    // scroll position, and out of the flow, so the place below is measured
    // without it.
    hideUpdateBanner();
    showUpdateBanner();
    const recAt = (line) => {
      let best = null;
      docState.blocks.forEach((b) => { if (b.startLine <= line && (!best || b.startLine > best.startLine)) best = b; });
      return best ? contentEl.querySelector('.ed-block[data-block-id="' + best.id + '"]') : null;
    };
    if (place.top) {
      const el = recAt(place.top.line);
      if (el) window.scrollBy(0, el.getBoundingClientRect().top - place.top.dy);
    } else if (typeof place.scrollY === 'number') {
      window.scrollTo(0, place.scrollY);
    }
    const c = place.caret;
    if (c && place.mtimeMs === docState.mtimeMs) {
      const rec = docState.blocks.find((b) => b.startLine === c.line);
      const blockEl = rec && contentEl.querySelector('.ed-block[data-block-id="' + rec.id + '"]');
      let surface = blockEl && blockContentEl(blockEl);
      if (surface && c.place && c.place.cell !== null && c.place.cell !== undefined) surface = blockEl.querySelectorAll('.ed-wys-cell')[c.place.cell];
      if (surface) {
        const y = window.scrollY;
        try {
          surface.focus({ preventScroll: true });
          if (c.place) placeCaretAtUnit(surface, caretUnitAfterRender(surface, c.place, true), true, c.place.tail);
        } catch (e) { /* the window is back either way */ }
        window.scrollTo(0, y);
      }
    }
    fetch('/api/resume-ack', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {});
  }
  // The pinned note goes by itself after RESUMED_NOTE_MS, as × does.
  const RESUMED_NOTE_MS = 10000;
  function updateButton(label, cls, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    if (cls) b.className = cls;
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }
  function updateClose(title, onClick) {
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'ed-update-close';
    close.title = title;
    close.setAttribute('aria-label', title);
    close.innerHTML = icons.svg('x', 16);
    close.addEventListener('click', onClick);
    return close;
  }
  function updateWrap(key, tone, icon) {
    const wrap = document.createElement('div');
    wrap.className = 'ed-update';
    wrap.setAttribute('role', 'status');
    wrap.setAttribute('data-version', key);
    const bar = document.createElement('div');
    bar.className = 'ed-update-bar' + (tone ? ' ' + tone : '');
    bar.innerHTML = icons.svg(icon, 16);
    wrap.appendChild(bar);
    // A press on the banner keeps the caret where it was (the toolbar's rule).
    wrap.addEventListener('mousedown', (e) => { if (e.target.closest('a, button')) e.preventDefault(); });
    return { wrap, bar };
  }
  function updateText(bar, bold, rest) {
    const text = document.createElement('span');
    text.className = 'ed-update-text';
    const b = document.createElement('b');
    b.textContent = bold;
    text.appendChild(b);
    if (rest) text.appendChild(document.createTextNode('　' + rest));
    bar.appendChild(text);
    return text;
  }
  function placeUpdateBanner(wrap) {
    const layout = document.querySelector('.page-layout');
    if (!layout) return;
    layout.parentNode.insertBefore(wrap, layout);
    updateBannerEl = wrap;
  }
  function browserDownloadUrl() {
    return (updateState && updateState.asset) || updateLib.RELEASE_URL;
  }
  // Everything but the offer: a download under way, the checks, ready, a
  // failure, the note after an install.
  function buildStatusBanner(m) {
    const key = m.kind + ':' + (m.code || '') + ':' + m.version;
    if (updateBannerEl && updateBannerEl.getAttribute('data-version') === key) {
      // Same banner: only the numbers move (no flicker, focus kept).
      const sz = updateBannerEl.querySelector('.ed-update-size');
      if (sz) sz.textContent = '　' + updateLib.sizeText(m.received, m.total);
      const fill = updateBannerEl.querySelector('.ed-update-prog > i');
      if (fill && m.kind === 'downloading') fill.style.width = (m.total > 0 ? Math.min(100, Math.round(m.received * 100 / m.total)) : 0) + '%';
      return;
    }
    hideUpdateBanner();
    let u;
    if (m.kind === 'downloading' || m.kind === 'verifying' || m.kind === 'applying') {
      u = updateWrap(key, '', m.kind === 'verifying' ? 'shield' : 'download');
      const text = updateText(u.bar, m.kind === 'verifying' ? '正在確認檔案是 md2doc 官方發行的…'
        : m.kind === 'applying' ? '正在換成 md2doc ' + m.version + '…' : '正在下載 md2doc ' + m.version, '');
      if (m.kind === 'downloading') {
        const size = document.createElement('span');
        size.className = 'ed-update-size';
        size.textContent = '　' + updateLib.sizeText(m.received, m.total);
        text.appendChild(size);
      }
      const prog = document.createElement('span');
      prog.className = 'ed-update-prog';
      const fill = document.createElement('i');
      fill.style.width = m.kind === 'downloading' ? (m.total > 0 ? Math.min(100, Math.round(m.received * 100 / m.total)) : 0) + '%' : '100%';
      prog.appendChild(fill);
      u.bar.appendChild(prog);
      if (m.kind === 'downloading') {
        u.bar.appendChild(updateButton('取消', 'ed-update-cancel', () => {
          updateStartedAt = 0;
          postUpdateApi('cancel').then(() => schedulePoll(), () => {});
        }));
      }
    } else if (m.kind === 'ready') {
      u = updateWrap(key, '', 'check');
      updateText(u.bar, 'md2doc ' + m.version + ' 已下載並驗證', '更新時會先存檔，換好後回到這裡，大約 5 秒。');
      u.bar.appendChild(updateButton('儲存並更新', 'ed-update-go ed-update-apply', () => { applyUpdate(m.version).catch(showUnexpectedFailure); }));
      const later = () => { updateReadyLater = true; hideUpdateBanner(); };
      u.bar.appendChild(updateButton('稍後', 'ed-update-later', later));
      u.bar.appendChild(updateClose('稍後', later));
    } else if (m.kind === 'installed') {
      u = updateWrap(key, 'ok', 'check');
      updateText(u.bar, '已更新到 md2doc ' + m.version, updateResumed ? '已回到你剛才的位置。' : '');
      const log = document.createElement('a');
      log.className = 'ed-update-log';
      log.href = updateLib.CHANGELOG_URL;
      log.target = '_blank';
      log.rel = 'noopener noreferrer';
      log.textContent = '看更新內容';
      u.bar.appendChild(log);
      const dismiss = () => {
        if (!u.wrap.isConnected) return;
        hideUpdateBanner();
        postUpdateState({ installed: null });
      };
      u.bar.appendChild(updateClose('關閉', dismiss));
      if (updateResumed) {
        u.wrap.classList.add('ed-update-pinned');
        setTimeout(dismiss, (window.__md2docResumedNoteMs !== undefined) ? window.__md2docResumedNoteMs : RESUMED_NOTE_MS);
      }
    } else {
      // kind 'error'
      // v3.39.0: red and yellow differ in shape too (octagon ✕ for refused or put
      // back, the triangle for a failure that can be retried), not in colour alone.
      const tone = updateLib.failTone(m.code);
      u = updateWrap(key, tone, tone === 'bad' ? 'octagon-x' : 'triangle-alert');
      const info = { version: m.version, from: m.from || updateInfo.current, detail: m.detail, need: m.need, free: m.free,
        drive: updateInfo.drive || '這個磁碟' };
      let msg = updateLib.failText(m.code, info);
      if (m.code === 'busy' && m.files && m.files.length) {
        msg = '還不能換版：還有其他 md2doc 編輯頁開著（' + m.files.join('、') + '）。';
        updateText(u.bar, msg, '關掉它們後再按一次，或下次打開 .md 檔時會自動換成新版。');
      } else if (/^round-/.test(m.code)) {
        // Batch 2: the round stopped; nothing was swapped, the new version stays staged.
        const files = (m.files || []).filter(Boolean).join('、');
        const why = m.code === 'round-declined' ? '（' + files + ' 選了「先不要更新」）'
          : m.code === 'round-blocked' ? '（' + files + ' 沒能存檔）'
          : files ? '（' + files + ' 沒有回應）' : '';
        updateText(u.bar, '這次沒有換版' + why + '。', '新版已保留，之後按一下就能換。');
      } else {
        updateText(u.bar, msg, '');
      }
      updateLib.failActions(m.code).forEach((a) => {
        if (a === 'retry') {
          const again = m.code === 'busy' || /^round-/.test(m.code);
          u.bar.appendChild(updateButton(again ? '再試一次' : m.code === 'digest' ? '重新下載' : '重試', 'ed-update-retry', () => {
            if (again) { updateLocal = null; applyUpdate(m.version).catch(showUnexpectedFailure); }
            else { postUpdateApi('clear').then(startUpdate, startUpdate); }
          }));
        } else if (a === 'browser') {
          u.bar.appendChild(updateButton('改用瀏覽器下載', 'ed-update-browser', () => openUpdateUrl(browserDownloadUrl())));
        } else if (a === 'help') {
          u.bar.appendChild(updateButton('看說明', 'ed-update-help', () => openUpdateUrl(updateLib.HELP_AV_URL)));
        } else if (a === 'report') {
          u.bar.appendChild(updateButton('回報問題', 'ed-update-report', () => openUpdateUrl(updateLib.ISSUES_URL)));
        }
      });
      u.bar.appendChild(updateClose('關閉', () => {
        hideUpdateBanner();
        if (updateLocal) { updateLocal = null; showUpdateBanner(); return; }
        if (m.note) postUpdateState({ failed: null });
        else postUpdateApi('clear').then(({ j }) => { updateProgress = j.progress || null; showUpdateBanner(); }, () => {});
        updateProgress = null;
      }));
    }
    placeUpdateBanner(u.wrap);
  }
  function showUpdateBanner() {
    if (!updateInfo || updateLeaving) return;
    const m = updateModel();
    if (m && (m.kind === 'downloading' || m.kind === 'verifying' || m.kind === 'applying')) schedulePoll();
    if (!m) { hideUpdateBanner(); return; }
    if (m.kind !== 'offer') { buildStatusBanner(m); return; }
    const offer = { version: m.version, download: m.download };
    if (updateBannerEl && updateBannerEl.getAttribute('data-version') === offer.version) return;
    // v3.36.0: m.install → 「更新到 X.Y.Z」 (green) installs in place, the browser
    // download moves to ⋯; m.unwritable → the folder takes no writes: said, and
    // the browser download is the plain link.
    hideUpdateBanner();
    const layout = document.querySelector('.page-layout');
    if (!layout) return;
    const wrap = document.createElement('div');
    wrap.className = 'ed-update';
    wrap.setAttribute('role', 'status');
    wrap.setAttribute('data-version', offer.version);
    const bar = document.createElement('div');
    bar.className = 'ed-update-bar';
    bar.innerHTML = icons.svg('download', 16);
    const text = document.createElement('span');
    text.className = 'ed-update-text';
    const b = document.createElement('b');
    b.textContent = 'md2doc ' + offer.version + ' 已推出';
    text.appendChild(b);
    text.appendChild(document.createTextNode(m.unwritable ? '　' + updateLib.failText('unwritable', {})
      : '　你用的是 ' + updateInfo.current + '。'));
    const dl = document.createElement('a');
    dl.className = 'ed-update-dl';
    dl.href = offer.download;
    dl.target = '_blank';
    dl.rel = 'noopener noreferrer';
    dl.textContent = m.unwritable ? '用瀏覽器下載' : '下載新版';
    if (m.unwritable) dl.className = 'ed-update-dl plain';
    const go = m.install ? updateButton('更新到 ' + offer.version, 'ed-update-go ed-update-install', startUpdate) : null;
    const log = document.createElement('a');
    log.className = 'ed-update-log';
    log.href = updateLib.CHANGELOG_URL;
    log.target = '_blank';
    log.rel = 'noopener noreferrer';
    log.textContent = '看更新內容';
    const menu = document.createElement('span');
    menu.className = 'ed-update-menu';
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'ed-update-more';
    more.setAttribute('aria-label', '更多選項');
    more.setAttribute('aria-haspopup', 'true');
    more.setAttribute('aria-expanded', 'false');
    more.innerHTML = icons.svg('ellipsis', 16);
    const pop = document.createElement('span');
    pop.className = 'ed-update-pop';
    pop.hidden = true;
    const skip = document.createElement('button');
    skip.type = 'button';
    skip.className = 'ed-update-skip';
    skip.textContent = '這一版不再提醒';
    const off = document.createElement('button');
    off.type = 'button';
    off.className = 'ed-update-off';
    off.textContent = '不再檢查更新';
    pop.appendChild(skip);
    pop.appendChild(off);
    if (m.install) {
      const viaBrowser = document.createElement('button');
      viaBrowser.type = 'button';
      viaBrowser.className = 'ed-update-viabrowser';
      viaBrowser.textContent = '改用瀏覽器下載';
      viaBrowser.addEventListener('click', () => { setPop(false); openUpdateUrl(offer.download); steps.hidden = false; });
      pop.appendChild(viaBrowser);
    }
    menu.appendChild(more);
    menu.appendChild(pop);
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'ed-update-close';
    close.title = '稍後再說';
    close.setAttribute('aria-label', '稍後再說');
    close.innerHTML = icons.svg('x', 16);
    (go ? [text, go, log, menu, close] : [text, dl, log, menu, close]).forEach((n) => bar.appendChild(n));
    const steps = document.createElement('div');
    steps.className = 'ed-update-steps';
    steps.hidden = true;
    steps.innerHTML = '<b>下載好了之後：</b><ol>' +
      '<li>把 zip 解壓到<b>新資料夾</b>（例如 <code>下載\\md2doc-' + offer.version.replace(/[^0-9.]/g, '') + '\\</code>）。</li>' +
      '<li>打開新資料夾裡的 <code>md2doc.exe</code>，按 <b>啟用 md2doc</b>。</li>' +
      '<li>關掉所有 md2doc 編輯頁，再刪掉舊資料夾。</li></ol>' +
      '<p>你的 .md 檔和設定（主題等）都不在 md2doc 資料夾裡，換版不會不見。</p>';
    wrap.appendChild(bar);
    wrap.appendChild(steps);
    // A press on the banner keeps the caret where it was (the toolbar's rule).
    wrap.addEventListener('mousedown', (e) => { if (e.target.closest('a, button')) e.preventDefault(); });
    dl.addEventListener('click', () => { steps.hidden = false; });
    const setPop = (open) => { pop.hidden = !open; more.setAttribute('aria-expanded', String(open)); };
    more.addEventListener('click', (e) => { e.stopPropagation(); setPop(pop.hidden); });
    document.addEventListener('click', (e) => { if (!menu.contains(e.target)) setPop(false); }, true);
    close.addEventListener('click', () => {
      hideUpdateBanner();
      postUpdateState({ snoozeUntil: updateLib.nextLocalMidnight(Date.now()) });
    });
    skip.addEventListener('click', () => { hideUpdateBanner(); postUpdateState({ skip: offer.version }); });
    off.addEventListener('click', () => { hideUpdateBanner(); postUpdateState({ enabled: false }); });
    layout.parentNode.insertBefore(wrap, layout);
    updateBannerEl = wrap;
  }
  // The shortcut sheet's foot: this version and the 檢查更新 switch.
  function buildUpdateSwitch() {
    const label = document.createElement('label');
    label.className = 'ed-shortcuts-update';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.id = 'ed-update-switch';
    cb.setAttribute('role', 'switch');
    cb.checked = !(updateState && updateState.enabled === false);
    cb.addEventListener('change', () => {
      if (cb.checked) postUpdateState({ enabled: true, lastCheck: 0, backoffUntil: 0 }).then(checkForUpdate);
      else { hideUpdateBanner(); postUpdateState({ enabled: false }); }
    });
    label.appendChild(document.createTextNode('md2doc ' + updateInfo.current + ' · '));
    label.appendChild(cb);
    label.appendChild(document.createTextNode('檢查更新'));
    return label;
  }
  if (updateInfo) {
    showUpdateBanner();
    setTimeout(() => { checkForUpdate(); }, UPDATE_CHECK_DELAY_MS);
    // v3.36.0 batch 2: once the page has loaded and laid out (after the
    // browser's own scroll restoration on a reload, which would undo ours).
    const restoreSoon = () => setTimeout(() => requestAnimationFrame(() => {
      try { restoreUpdatePlace(); } catch (e) { /* stay where the load put us */ }
    }), 50);
    if (document.readyState === 'complete') restoreSoon();
    else window.addEventListener('load', restoreSoon, { once: true });
  }

  return {
    updateInfo, handleUpdateEvent, updatePlace, waitForUpdatedServer, buildUpdateSwitch,
    get updateLeaving() { return updateLeaving; },
  };
}

return { create };

});
