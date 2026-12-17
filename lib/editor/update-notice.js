// v3.32.0: 「有新版本」 for the Windows portable zip, the pure core (approved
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
  const PATCH_FIELDS = { enabled: 'boolean', lastCheck: 'number', backoffUntil: 'number', latest: 'version',
    asset: 'url', skip: 'version', snoozeUntil: 'number' };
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
    });
    return out;
  }

  return { DAY_MS, CHECK_URL, CHANGELOG_URL, RELEASE_URL, TIMEOUT_MS, compareVersions, shouldCheck, readRelease,
    afterResponse, afterFailure, nextLocalMidnight, offerOf, cleanPatch };
}));
