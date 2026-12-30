'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageServerLink` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageServerLink = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The page's line to its server: a ping every 10 seconds and one open connection. From them the
// page knows that the file, or a drawing it shows, changed on disk, and that the server is gone.
// create() starts both, and puts the reading position back after a reload it asked for.
//
// State read: activeEditor, saveGen, savesInFlight.
// State written: serverStoppedCard.
// Document: mtimeMs.
// Gives: conflictShownFor, serverAlive.
function create(page) {
  const {
    pageState, ED, docState, documentIsDirty, dismissBannerEl, showNotice, showConflictBanner,
    showServerStoppedCard, handleUpdateEvent, waitForUpdatedServer, updateIsLeaving,
    rememberViewForReload, drawioRefresh, flushDrawioNotice, refreshStaleDrawio, waveEditorIsModal,
  } = page;

  // v3.10.0: an edit made outside the browser. Clean page: reload it and land
  // on the same heading. Unsaved work here: say so now, once per outside
  // version, instead of waiting for the save to bounce with a 409.
  // documentIsDirty() already counts an uncommitted burst, so typing that has
  // not been committed yet takes the conflict branch (Review Focus 4).
  let conflictShownFor = 0;
  function onDiskMtime(disk) {
    if (disk === docState.mtimeMs || waveEditorIsModal()) return;
    // An open MD 原始碼 box with typed-but-uncommitted text is unsaved work
    // too, and documentIsDirty() cannot see it (a textarea's value touches no
    // block's innerHTML). A reload would silently throw it away.
    const rawPending = !!(pageState.activeEditor && pageState.activeEditor.hasChanges());
    if (!documentIsDirty() && !rawPending) {
      try { sessionStorage.setItem('md2doc-reload-anchor', JSON.stringify(readingAnchor())); } catch (e) { /* private mode */ }
      rememberViewForReload();
      location.reload();
      return;
    }
    if (conflictShownFor === disk) return;
    conflictShownFor = disk;
    showConflictBanner(disk);
  }
  function readingAnchor() {
    const hs = [].slice.call(document.querySelectorAll('.content h1[id], .content h2[id], .content h3[id], .content h4[id]'));
    let best = null;
    for (const h of hs) { if (h.getBoundingClientRect().top <= 80) best = h; else break; }
    return best ? { id: best.id, off: Math.round(best.getBoundingClientRect().top) } : { y: Math.round(scrollY) };
  }
  (function restoreReloadAnchor() {
    let a = null;
    try { a = JSON.parse(sessionStorage.getItem('md2doc-reload-anchor') || 'null'); sessionStorage.removeItem('md2doc-reload-anchor'); } catch (e) { a = null; }
    if (!a) return;
    requestAnimationFrame(() => {
      const h = a.id && document.getElementById(a.id);
      if (h) scrollTo(0, scrollY + h.getBoundingClientRect().top - a.off);
      else if (typeof a.y === 'number') scrollTo(0, a.y);
      showNotice('檔案在別處被修改，已重新載入。');
    });
  })();

  setInterval(() => {
    // A notice this refresh could not show earlier because the slot was
    // taken (see noteDrawioNotice) gets its next chance here, on the same
    // clock — or is dropped if it has gone stale.
    flushDrawioNotice();
    // /api/ping requires content-type: application/json like the other
    // state-changing POST routes (415 otherwise) — see server.js's CORS
    // defense. A body is included so the header is meaningful, not just
    // present on an otherwise-empty request.
    //
    // v3.4.0 batch2 Task 6 (Ruling B2-2): `fileId` + this tab's own
    // `drawioClientId` let server.js answer whether any `.drawio`/`.xml`
    // this document references changed on disk since the bytes THIS TAB is
    // showing — see its own comment on /api/ping. A 204 (no body) means
    // "nothing stale", the same outcome this heartbeat always had; a 200
    // with `{stale:true, token}` is new and triggers a background refresh.
    // `drawioAck` carries back the token of the last refresh that actually
    // landed, and is the ONLY thing that advances this tab's baseline.
    // Every failure mode (network error, non-200/204 status, malformed
    // JSON) is swallowed exactly like the old bare ping already swallowed
    // everything — a missed signal just waits for the next 10s tick, which
    // is the accepted worst-case latency for this whole feature.
    const ack = drawioRefresh.drawioAckPending;
    drawioRefresh.drawioAckPending = null;
    const pingSaveGen = pageState.saveGen;
    const pingSavesInFlight = pageState.savesInFlight;
    fetch('/api/ping', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileId: ED.fileId, drawioClientId: ED.drawioClientId, drawioAck: ack }),
    }).then((res) => {
      setServerAlive(res.ok);
      // v3.10.0: X-Md2doc-Mtime is the file's mtime as the server saw it. Only
      // comparable when no save started or ran during this round trip.
      const disk = Number(res.headers.get('x-md2doc-mtime'));
      if (isFinite(disk) && disk > 0 && pageState.saveGen === pingSaveGen &&
          pingSavesInFlight === 0 && pageState.savesInFlight === 0) onDiskMtime(disk);
      if (res.status !== 200) return null;
      return res.json().catch(() => null);
    }, () => {
      setServerAlive(false);
      return null;
    }).then((j) => {
      if (j && j.stale) refreshStaleDrawio(j.token).catch(() => {});
    }).catch(() => {});
  }, 10000);

  // v3.22.1 (batch 1): whether the edit server still answers this page; see
  // the /api/alive stream below for what feeds it.
  let serverAlive = true;
  function setServerAlive(v) {
    if (serverAlive === v) return;
    serverAlive = v;
    // v3.22.1 (#i22): the card, and gone again if the server answers again.
    // v3.36.0: not while md2doc closes for 「儲存並更新」 (everything was saved;
    // the page's own notice says what happens next).
    if (!v && updateIsLeaving()) { waitForUpdatedServer(); return; }
    if (!v) showServerStoppedCard();
    else if (pageState.serverStoppedCard) { dismissBannerEl(pageState.serverStoppedCard); pageState.serverStoppedCard = null; }
    try {
      window.dispatchEvent(new CustomEvent('md2doc-server-state', { detail: { alive: v } }));
    } catch (e) { /* an old engine without CustomEvent: the getter still answers */ }
  }
  window.__md2docServerAlive = () => serverAlive;
  let serverProbe = null;
  function probeServerAlive() {
    if (serverProbe) return serverProbe;
    serverProbe = fetch('/api/ping', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileId: ED.fileId }),
    }).then((res) => setServerAlive(res.ok), () => setServerAlive(false))
      .then(() => { serverProbe = null; });
    return serverProbe;
  }

  // v3.6.0: session liveness no longer rides this 10s ping. Browsers throttle
  // a backgrounded (merely unfocused, tab still open) tab's timers — MEASURED
  // on this branch, Chrome's real background-timer throttling (not
  // puppeteer's automation defaults, which disable it) clamps this very
  // setInterval to roughly once per minute once the tab has been hidden a
  // while, well past the server's old 30s idle deadline. A connection is not
  // a timer, so it does not get throttled the same way: this stream stays
  // open for exactly as long as the tab does, and server.js (see GET
  // /api/alive's own comment) treats the stream closing — after a short
  // grace, to absorb an F5 reload's own close-then-reopen — as the tab
  // actually closing. No onmessage/onerror wiring is needed: server.js never
  // sends this tab anything meaningful to react to, the connection's mere
  // existence is the whole signal, and EventSource's own built-in reconnect
  // already covers a transient network blip without any code here.
  //
  // Opened IMMEDIATELY, deliberately — liveness protection starts at the
  // first possible moment, not after an arbitrary delay. An earlier version
  // of this delayed the open by 1500ms to dodge a test-harness interaction
  // (Puppeteer's `waitUntil: 'networkidle0'` never resolves once a
  // permanently-open connection exists — this whole document is ONE inlined
  // HTML response, so a fresh page normally goes network-idle well under a
  // second). That delay was the wrong fix: MEASURED on the very machine that
  // needed it, ordinary page loads went idle at 1027-1290ms, leaving only a
  // 210-473ms margin against the delay — one slow tick during page load and
  // the wait hangs for its full 30s timeout anyway, in up to 286 call sites
  // across the suite. The product should not contort its own liveness
  // window around a test harness's definition of idle; the suite's affected
  // `page.goto()`/`page.reload()` calls now wait on `networkidle2` instead
  // (tolerates the one permanent connection this page is SUPPOSED to hold —
  // see each touched test file for specifics), which is not a timing bet at
  // all.
  //
  // v3.22.1 (batch 1): the same stream now also tells THIS page when the
  // server is gone (killed, crashed, its terminal closed): before, nothing
  // noticed until the next Ctrl+S failed. An `error` on the stream (it fires
  // within moments of the socket dropping, and again on each of
  // EventSource's own reconnect attempts) is checked with one ping; a ping
  // that gets no answer, or an answer that is not this session's (a 403
  // from another server on the port), marks the server down, and any later
  // good answer marks it up again. The 10s heartbeat above feeds the same
  // state. Exposed as `window.__md2docServerAlive()` and a
  // `md2doc-server-state` event ({ detail: { alive } }) on window, fired on
  // each change. Nothing is drawn yet: the notice and its download button
  // wait for the owner's preview.
  if (typeof EventSource === 'function') {
    try {
      const alive = new EventSource('/api/alive?fileId=' + encodeURIComponent(ED.fileId) +
        '&clientId=' + encodeURIComponent(ED.drawioClientId));
      alive.addEventListener('open', () => setServerAlive(true));
      // v3.36.0 batch 2: an update round's `prepare` / `abort`.
      alive.addEventListener('md2doc-update', (e) => {
        let msg = null;
        try { msg = JSON.parse(e.data); } catch (err) { msg = null; }
        handleUpdateEvent(msg);
      });
      alive.addEventListener('error', () => probeServerAlive());
    } catch (e) { /* degrade to no liveness signal rather than throw */ }
  }

  return {
    get conflictShownFor() { return conflictShownFor; },
    set conflictShownFor(v) { conflictShownFor = v; },
    get serverAlive() { return serverAlive; },
  };
}

return { create };

});
