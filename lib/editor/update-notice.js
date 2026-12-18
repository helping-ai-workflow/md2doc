// v3.33.0: 「有新版本」 for the Windows portable zip, the pure core (approved
// preview KkuZwMgiDxKuceVPsEWrh4, option A + B-lite). No DOM and no network:
// client.js asks shouldCheck(), makes the one request (CHECK_URL, no cookies,
// no referrer, nothing about the document or the version in it), hands the
// answer to afterResponse() / afterFailure(), and draws the banner when
// offerOf() returns one. The state is settings.json's `update` object
// (lib/editor/settings.js), so the launcher's dialog reads the same result
// without a request of its own.
//
// UMD: window.md2docUpdateNotice, injected by lib/editor/server.js; it is
// interpolated raw into a script element, so it never holds a closing script
// tag.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docUpdateNotice = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DAY_MS = 24 * 60 * 60 * 1000;
  const REPO = 'helping-ai-workflow/md2doc';
  const CHECK_URL = 'https://api.github.com/repos/' + REPO + '/releases/latest';
  const CHANGELOG_URL = 'https://github.com/' + REPO + '/blob/main/CHANGELOG.md';
  const RELEASE_URL = 'https://github.com/' + REPO + '/releases/latest';
  const TIMEOUT_MS = 5000;
  // The zip publish.yml attaches: md2doc-win-x64-vX.Y.Z.zip.
  const ZIP_NAME = /^md2doc-win-x64-v(\d+\.\d+\.\d+)\.zip$/;

  function parseVersion(v) {
    const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '').trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  }
  // 1 when a is newer than b, -1 when older, 0 when equal; null when either
  // is not x.y.z.
  function compareVersions(a, b) {
    const x = parseVersion(a);
    const y = parseVersion(b);
    if (!x || !y) return null;
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
    return 0;
  }

  function num(v) { return typeof v === 'number' && isFinite(v) ? v : 0; }

  // At most once a day, never while switched off or backing off.
  function shouldCheck(state, now) {
    const s = state || {};
    if (s.enabled === false) return false;
    if (now < num(s.backoffUntil)) return false;
    return now - num(s.lastCheck) >= DAY_MS;
  }

  // GitHub's answer: the version and the zip's download address (null when
  // the release has no zip yet: publish.yml attaches it after the npm publish).
  function readRelease(json) {
    if (!json || typeof json !== 'object') return null;
    const v = parseVersion(json.tag_name);
    if (!v) return null;
    const version = v.join('.');
    let asset = null;
    (Array.isArray(json.assets) ? json.assets : []).forEach((a) => {
      const m = a && ZIP_NAME.exec(String(a.name || ''));
      if (m && m[1] === version && /^https:\/\/github\.com\//.test(String(a.browser_download_url || ''))) {
        asset = a.browser_download_url;
      }
    });
    return { version, asset };
  }

  // The state after a 200: the result kept for the banner and the dialog.
  function afterResponse(state, json, now) {
    const s = Object.assign({}, state, { lastCheck: now, backoffUntil: 0 });
    const r = readRelease(json);
    if (r) { s.latest = r.version; s.asset = r.asset; }
    return s;
  }
  // The state after anything else: offline, a timeout, blocked, a 5xx, or
  // GitHub's rate limit (60 an hour per address without a login; a company
  // behind one address can meet it). Nothing is shown; the next try is a day
  // later, or later still when GitHub says so (Retry-After in seconds, or
  // X-RateLimit-Reset as epoch seconds), capped at a week.
  function afterFailure(state, failure, now) {
    const f = failure || {};
    let until = 0;
    if (f.status === 403 || f.status === 429) {
      const ra = Number(f.retryAfter);
      const reset = Number(f.rateLimitReset);
      if (isFinite(ra) && ra > 0) until = now + ra * 1000;
      else if (isFinite(reset) && reset > 0) until = reset * 1000;
      until = Math.min(until, now + 7 * DAY_MS);
    }
    return Object.assign({}, state, { lastCheck: now, backoffUntil: until > now ? until : 0 });
  }

  // The local midnight after `now`: × means 「明天再提醒」.
  function nextLocalMidnight(now) {
    const d = new Date(now);
    d.setHours(24, 0, 0, 0);
    return d.getTime();
  }

  // What the banner offers, or null: a version newer than the running one,
  // not the one the person said 這一版不再提醒 to, not snoozed by ×.
  function offerOf(state, current, now) {
    const s = state || {};
    if (s.enabled === false || !s.latest) return null;
    if (compareVersions(s.latest, current) !== 1) return null;
    if (s.skip && compareVersions(s.latest, s.skip) !== 1) return null;
    if (now < num(s.snoozeUntil)) return null;
    return { version: s.latest, download: s.asset || RELEASE_URL };
  }

  // The fields /api/update accepts from the page, each with its type.
  // v3.36.0: `installed` / `failed` are the launcher's notes (an install, one
  // put back); the page may only clear them (its banner's ×).
  const PATCH_FIELDS = { enabled: 'boolean', lastCheck: 'number', backoffUntil: 'number', latest: 'version',
    asset: 'url', skip: 'version', snoozeUntil: 'number', installed: 'clear', failed: 'clear' };
  function cleanPatch(patch) {
    const out = {};
    if (!patch || typeof patch !== 'object') return out;
    Object.keys(PATCH_FIELDS).forEach((k) => {
      if (!Object.prototype.hasOwnProperty.call(patch, k)) return;
      const v = patch[k];
      const t = PATCH_FIELDS[k];
      if (t === 'boolean' && typeof v === 'boolean') out[k] = v;
      else if (t === 'number' && typeof v === 'number' && isFinite(v) && v >= 0) out[k] = v;
      else if (t === 'version' && (v === null || parseVersion(v))) out[k] = v === null ? null : parseVersion(v).join('.');
      else if (t === 'url' && (v === null || /^https:\/\/github\.com\/[\w./-]+$/.test(String(v)))) out[k] = v;
      else if (t === 'clear' && v === null) out[k] = null;
    });
    return out;
  }

  // ── v3.36.0: 「更新到 X.Y.Z」 (approved preview Q7zivfCKm1TPshW3ZxDbzX) ──
  // The launcher does the work and writes `_update\progress.json`; the server
  // hands it to the page (ED.update.progress, POST /api/update/status). The
  // wording below is the launcher's too (windows/launcher/src/selfupdate/text.rs,
  // fail_text): test/update-notice.test.js checks the two agree.
  const ISSUES_URL = 'https://github.com/' + REPO + '/issues/new';
  const HELP_AV_URL = 'https://github.com/' + REPO + '#防毒軟體隔離了更新的檔案';

  function mb(bytes) { return Math.ceil(num(bytes) / 1048576); }

  // The headline for a failed attempt; the old version keeps working after each.
  function failText(code, i) {
    const x = i || {};
    switch (code) {
      case 'network': return '連不到 GitHub，沒辦法下載 ' + x.version + '。可能是網路斷了，或公司網路擋住 GitHub。';
      case 'digest':
      case 'signature': return '下載的檔案驗證不符，已刪除，沒有安裝。可能是下載不完整，或檔案在傳輸中被改過。';
      case 'not-signed': return 'md2doc ' + x.version + ' 還不能自動更新（發行檔還沒準備好）。可以改用瀏覽器下載。';
      case 'unwritable': return '這個資料夾不能寫入（例如在 Program Files 或唯讀的網路磁碟），沒辦法自動更新。';
      case 'disk': return '硬碟空間不夠：更新需要約 ' + mb(x.need) + ' MB，' + x.drive + ' 只剩 ' + mb(x.free) + ' MB。';
      case 'busy': return '還有 md2doc 在執行，還不能換版。';
      case 'quarantine': return '有檔案在解壓後不見了（' + String(x.detail || '').replace(/\//g, '\\') + '），可能被防毒軟體隔離。沒有換版。';
      case 'new-fails': return 'md2doc ' + x.version + ' 開不起來，已自動換回 ' + x.from + '。';
      case 'interrupted': return 'md2doc 上次沒有更新完，已自動換回 ' + x.from + '。';
      default: return '更新沒有完成，舊版照常能用。詳細資訊在 md2doc 資料夾的 _update\\update.log。';
    }
  }

  // What each failure offers: retry (not for a refusal a retry would meet
  // again), the browser download, the antivirus help, a bug report.
  function failActions(code) {
    if (code === 'signature' || code === 'not-signed' || code === 'unwritable') return ['browser'];
    if (code === 'quarantine') return ['help', 'browser'];
    if (code === 'new-fails') return ['report'];
    if (code === 'interrupted') return [];
    if (code === 'busy' || /^round-/.test(String(code))) return ['retry'];
    return ['retry', 'browser'];
  }

  // The colour of a failure's banner: red when something was refused or put back.
  function failTone(code) {
    return ['digest', 'signature', 'quarantine', 'new-fails', 'bad-zip', 'io'].indexOf(code) !== -1 ? 'bad' : 'warn';
  }

  function sizeText(received, total) {
    const r = (num(received) / 1048576).toFixed(1);
    return num(total) > 0 ? r + ' / ' + (num(total) / 1048576).toFixed(1) + ' MB' : r + ' MB';
  }

  // The one banner the page shows, or null. `u` is ED.update with the latest
  // progress: { current, state, install, progress }.
  function bannerOf(u, now) {
    if (!u) return null;
    const s = u.state || {};
    const p = u.progress || null;
    const current = u.current;
    const install = u.install === 'install';
    if (p && (p.phase === 'downloading' || p.phase === 'verifying' || p.phase === 'applying')) {
      return { kind: p.phase, version: p.version || '', received: num(p.received), total: num(p.total) };
    }
    if (p && p.phase === 'error' && p.error) {
      return { kind: 'error', code: p.error, version: p.version || (s.latest || ''), from: p.from || current,
        detail: p.detail || '', need: num(p.need), free: num(p.free) };
    }
    if (p && p.phase === 'ready' && install && compareVersions(p.version, current) === 1) {
      return { kind: 'ready', version: p.version };
    }
    const inst = s.installed;
    if (inst && inst.version === current && now - num(inst.at) < DAY_MS) return { kind: 'installed', version: current };
    const f = s.failed;
    if (f && f.code === 'new-fails' && f.from === current && now - num(f.at) < 7 * DAY_MS) {
      return { kind: 'error', code: 'new-fails', version: f.version, from: f.from, detail: '', need: 0, free: 0, note: true };
    }
    const offer = offerOf(s, current, now);
    if (!offer) return null;
    return { kind: 'offer', version: offer.version, download: offer.download, install, unwritable: u.install === 'unwritable' };
  }

  return { DAY_MS, CHECK_URL, CHANGELOG_URL, RELEASE_URL, ISSUES_URL, HELP_AV_URL, TIMEOUT_MS, compareVersions, shouldCheck,
    readRelease, afterResponse, afterFailure, nextLocalMidnight, offerOf, cleanPatch, failText, failActions, failTone, sizeText,
    bannerOf };
}));
