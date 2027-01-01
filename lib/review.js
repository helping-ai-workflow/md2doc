'use strict';
// Review comments: what is kept in `<name>.comments.json` beside the document, how
// a returned review copy is taken in, and where each comment stands in the text as
// it is now. Pure, node only: no file, no DOM, no clock of its own.
// Notes: docs/claude/review.md. The place itself: review-text.js, review-place.js,
// review-carry.js. 套用: review-apply.js.
const { readDocument, parseFrontMatter, OBJ } = require('./review-text.js');
const places = require('./review-place.js');
const { carrier, alone } = require('./review-carry.js');
const { planOf, linesOfPlan, stretchOf, quoteOf } = require('./review-apply.js');

const VERSION = 1;
const REVIEWS_KEPT = 10;
const LIMITS = { name: 100, text: 100000, quote: 5000, label: 100, comments: 5000, replies: 200 };
const ID = /^[\w-]{1,64}$/;
const isId = (v) => typeof v === 'string' && ID.test(v); // test() alone takes undefined and ['a'] for words

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// ── the file ─────────────────────────────────────────────────────────────────

const newStore = () => ({ version: VERSION, reviews: [], comments: [] });

// parseStore(text) -> { store } or { error }: a file this cannot read whole is an
// error, never a store with something left out (it would be lost at the next write).
function parseStore(text) {
  let v;
  try { v = JSON.parse(String(text).replace(/^\uFEFF/, '')); } catch (e) { return { error: 'json' }; }
  if (!isObject(v)) return { error: 'shape' };
  if (typeof v.version === 'number' && v.version > VERSION) return { error: 'newer' };
  if (v.version !== VERSION || !Array.isArray(v.reviews) || !Array.isArray(v.comments)) return { error: 'shape' };
  const words = (o, keys) => keys.every((k) => o[k] === undefined || typeof o[k] === 'string');
  const reviewOk = (r) => isObject(r) && isId(r.id) && typeof r.source === 'string' && words(r, ['label', 'date']);
  const commentOk = (c) => isObject(c) && isId(c.id) && typeof c.text === 'string' && typeof c.author === 'string' &&
    words(c, ['review', 'by', 'date', 'edited', 'quote', 'suggest', 'status', 'done', 'withdrawn']) &&
    (c.place === null || c.place === undefined || cleanPlace(c.place)) && (c.replies === undefined || (Array.isArray(c.replies) && c.replies.every((r) => isObject(r) && typeof r.text === 'string')));
  if (v.removed !== undefined && !(Array.isArray(v.removed) && v.removed.every((r) => isObject(r) && isId(r.id) && typeof r.by === 'string' && typeof r.date === 'string'))) return { error: 'shape' };
  if (!v.reviews.every(reviewOk) || !v.comments.every(commentOk)) return { error: 'shape' };
  return { store: v };
}

const ORDER = {
  store: ['version', 'reviews', 'comments', 'removed'],
  review: ['id', 'label', 'date', 'source'],
  comment: ['id', 'review', 'by', 'author', 'date', 'edited', 'quote', 'text', 'suggest', 'status', 'done', 'applied', 'withdrawn', 'replies', 'place'],
  reply: ['id', 'from', 'date', 'text'],
  place: ['key', 'before', 'after', 'nth', 'of'],
};
function ordered(o, keys) {
  const out = {};
  for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
  for (const k of Object.keys(o)) if (!keys.includes(k)) out[k] = o[k];
  return out;
}
function stringify(store) {
  const s = ordered(store, ORDER.store);
  s.reviews = store.reviews.map((r) => ordered(r, ORDER.review));
  s.comments = store.comments.map((c) => {
    const o = ordered(c, ORDER.comment);
    if (o.place) o.place = ordered(o.place, ORDER.place);
    if (o.replies) o.replies = o.replies.map((r) => ordered(r, ORDER.reply));
    return o;
  });
  return JSON.stringify(s, null, 2) + '\n';
}

// ── what comes from outside ──────────────────────────────────────────────────

// Plain text: no control characters but line ends and tabs, nothing that turns the
// direction of what follows, no half of a surrogate pair, no longer than `max`.
function plain(v, max) {
  let s = typeof v === 'string' ? v : '';
  if (s.length > max) s = s.slice(0, max - 1) + '…';
  return s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
}
const oneLine = (v, max) => plain(v, max).replace(/\s+/g, ' ').trim();
const date = (v) => (typeof v === 'string' && v.length < 40 && !isNaN(Date.parse(v)) ? new Date(v).toISOString() : undefined);
const index = (v) => (Number.isInteger(v) && v >= 0 && v < 1e7 ? v : -1);

function cleanPlace(p) {
  if (!isObject(p) || typeof p.key !== 'string' || !p.key || p.key.length > places.KEY_MAX) return null;
  if (typeof p.before !== 'string' || typeof p.after !== 'string') return null;
  if (index(p.nth) < 0 || index(p.of) < 0) return null;
  return { key: p.key, before: p.before.slice(-places.AROUND), after: p.after.slice(0, places.AROUND), nth: p.nth, of: p.of };
}
function cleanReply(r) {
  if (!isObject(r) || !isId(r.id)) return null;
  const text = plain(r.text, LIMITS.text).trim();
  return text ? { id: r.id, from: 'author', date: date(r.date), text } : null;
}
function cleanComment(c) {
  if (!isObject(c) || !isId(c.id)) return null;
  const text = plain(c.text, LIMITS.text).trim();
  const suggest = plain(c.suggest, LIMITS.text).trim();
  if (!text && !suggest) return null;
  const out = { id: c.id, review: isId(c.review) ? c.review : '', by: isId(c.by) ? c.by : '', author: oneLine(c.author, LIMITS.name) || '未署名', date: date(c.date) };
  if (date(c.edited)) out.edited = date(c.edited);
  out.quote = oneLine(c.quote, LIMITS.quote);
  out.text = text;
  if (suggest) out.suggest = suggest;
  out.status = c.status === 'done' ? 'done' : 'open';
  if (out.status === 'done' && date(c.done)) out.done = date(c.done);
  const replies = (Array.isArray(c.replies) ? c.replies.slice(0, LIMITS.replies) : []).map(cleanReply).filter(Boolean);
  if (replies.length) out.replies = replies;
  out.place = cleanPlace(c.place);
  return out;
}

// Comments their own writers deleted after they were sent: [{ id, by, date }].
function cleanRemoved(list) {
  return (Array.isArray(list) ? list.slice(0, LIMITS.comments) : []).filter((r) => isObject(r) && isId(r.id) && isId(r.by) && date(r.date)).map((r) => ({ id: r.id, by: r.by, date: date(r.date) }));
}

// The data block of a review copy. Found in the text of the file; the file itself
// is never run, parsed as a page or kept.
const DATA_ID = 'md2doc-review-data';
function readCopy(html) {
  const s = String(html);
  const open = 'id="' + DATA_ID + '">';
  const from = s.lastIndexOf(open);
  const to = from < 0 ? -1 : s.indexOf('</script>', from);
  if (to < 0) return { error: 'none' };
  let v;
  try { v = JSON.parse(s.slice(from + open.length, to)); } catch (e) { return { error: 'broken' }; }
  return readData(v);
}
function readData(v) {
  if (!isObject(v)) return { error: 'broken' };
  if (typeof v.version === 'number' && v.version > VERSION) return { error: 'newer' };
  if (v.version !== VERSION || !isObject(v.review) || !isId(v.review.id) || !Array.isArray(v.comments)) return { error: 'broken' };
  if (v.comments.length > LIMITS.comments) return { error: 'many' };
  const comments = v.comments.map(cleanComment);
  return { data: { name: oneLine(v.name, 300), review: { id: v.review.id, label: oneLine(v.review.label, LIMITS.label) }, comments: comments.filter(Boolean), removed: cleanRemoved(v.removed) }, unread: comments.filter((c) => !c).length };
}
const scriptJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

// ── taking a copy in ─────────────────────────────────────────────────────────

// importData(store, data, name, held) -> { store, added, changed, same, withdrawn, noted } or { error: 'other' }.
// A comment is told by its id. Of one that is here already only the writer's own
// words are taken, when they are newer; what the author did with it stays. One that
// was dealt with and then written anew is open again. One its writer deleted goes,
// unless the author has dealt with it (or is about to: `held`, ids): then it stays and
// says so. `removed` in the file keeps an older copy from bringing it back, also one
// that comes in later (`noted`: such a one was not here yet). That a
// copy has it no more means nothing by itself.
function importData(store, data, name, held = new Set()) {
  const known = store.reviews.some((r) => r.id === data.review.id);
  if (!known && data.name !== name) return { error: 'other' };
  let comments = store.comments.slice();
  const at = new Map(comments.map((c, i) => [c.id, i]));
  let added = 0;
  let changed = 0;
  let same = 0;
  let withdrawn = 0;
  let noted = 0;
  const keyOf = (id, by) => id + ' ' + by;
  const removed = new Map((store.removed || []).map((r) => [keyOf(r.id, r.by), r]));
  const last = (c) => String(c.edited || c.date || '');
  const isGone = (c, r) => !!r && r.by === c.by && last(c) <= r.date;
  for (const c of data.comments) {
    if (!at.has(c.id) && isGone(c, removed.get(keyOf(c.id, c.by)))) { same++; continue; }
    if (!at.has(c.id)) {
      at.set(c.id, comments.length);
      comments.push(c);
      removed.delete(keyOf(c.id, c.by)); // written anew after it was deleted
      added++;
      continue;
    }
    const was = comments[at.get(c.id)];
    const differs = c.text !== was.text || (c.suggest || '') !== (was.suggest || '') || c.author !== was.author;
    if (!differs || !(String(c.edited || '') > String(was.edited || ''))) { same++; continue; }
    const now = Object.assign({}, was, { author: c.author, text: c.text, edited: c.edited });
    delete now.withdrawn;
    if (c.suggest) now.suggest = c.suggest; else delete now.suggest;
    if (c.text !== was.text || (c.suggest || '') !== (was.suggest || '')) reopen(now);
    comments[at.get(c.id)] = now;
    changed++;
  }
  const sent = new Set(data.comments.map((c) => c.id));
  for (const r of data.removed || []) {
    const i = at.has(r.id) ? at.get(r.id) : -1;
    const c = comments[i];
    if (sent.has(r.id)) continue;
    if (!c) {
      const was = removed.get(keyOf(r.id, r.by));
      if (!was || was.date < r.date) { removed.set(keyOf(r.id, r.by), r); noted++; }
      continue;
    }
    if (c.withdrawn || !isGone(c, r)) continue;
    withdrawn++;
    if (c.status === 'done' || c.applied || (c.replies || []).length || held.has(c.id)) comments[i] = Object.assign({}, c, { withdrawn: r.date });
    else { comments[i] = null; removed.set(keyOf(r.id, r.by), r); }
  }
  comments = comments.filter(Boolean);
  const out = Object.assign({}, store, { comments });
  if (removed.size) out.removed = [...removed.values()].slice(-LIMITS.comments); else delete out.removed;
  return { store: out, added, changed, same, withdrawn, noted };
}
function reopen(c) { c.status = 'open'; delete c.done; delete c.applied; }

// ── what the author does ─────────────────────────────────────────────────────

// act(store, { id, act, at, … }) -> store, or null when there is no such comment.
//   done (applied: true when the suggestion was put in), open, reply ({ reply, text })
function act(store, a) {
  const i = store.comments.findIndex((c) => c.id === a.id);
  if (i < 0) return null;
  const c = Object.assign({}, store.comments[i]);
  if (a.act === 'done') {
    c.status = 'done';
    c.done = a.at;
    if (a.applied) c.applied = true; else delete c.applied;
  } else if (a.act === 'open') reopen(c);
  else if (a.act === 'reply') {
    const r = cleanReply({ id: a.reply, text: a.text, date: a.at });
    if (!r) return null;
    if ((c.replies || []).some((x) => x.id === r.id)) return store;
    c.replies = (c.replies || []).concat(r);
  } else return null;
  const comments = store.comments.slice();
  comments[i] = c;
  return Object.assign({}, store, { comments });
}

// ── where they stand ─────────────────────────────────────────────────────────

// The last few texts read, by their text: the same sent source is asked for at
// every look at the document.
const read = new Map();
function docOf(text) {
  let d = read.get(text);
  if (d) read.delete(text); else d = readDocument(text);
  read.set(text, d);
  if (read.size > REVIEWS_KEPT + 2) read.delete(read.keys().next().value);
  return d;
}

// locate(store, text) -> [{ id, index, length, place, line }], in the order of
// store.comments; index -1 and place null for 「原文已修改」. `line`: 0-based, in
// the source, where the words begin.
function locate(store, text) {
  const now = docOf(text);
  const carriers = new Map();
  const sentOf = (id) => {
    if (!carriers.has(id)) {
      const r = store.reviews.find((x) => x.id === id);
      const doc = r ? docOf(r.source) : null;
      carriers.set(id, doc ? { doc, carry: carrier(doc, now) } : null);
    }
    return carriers.get(id);
  };
  const lineOf = lineFinder(now.src);
  return store.comments.map((c) => {
    const lost = { id: c.id, index: -1, length: 0, place: null, line: -1 };
    if (!c.place) return lost;
    const sent = sentOf(c.review);
    const [from, length] = sent ? places.inSource(sent.doc.text, c.place) : [-1, c.place.key.length];
    const at = sent ? sent.carry(from, length) : alone(now, c.place);
    if (at < 0) return lost;
    return { id: c.id, index: at, length, place: places.placeAt(now.text, at, length), line: now.units[at].at < 0 ? -1 : lineOf(now.units[at].at) };
  });
}
function lineFinder(src) {
  const starts = [0];
  for (let i = src.indexOf('\n'); i >= 0; i = src.indexOf('\n', i + 1)) starts.push(i + 1);
  return (at) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= at) lo = mid; else hi = mid - 1; }
    return lo;
  };
}

// 套用 for one comment: { startLine, endLine, before, after } in lines of `text`, or null.
function applyPlan(store, text, id) {
  const c = store.comments.find((x) => x.id === id);
  if (!c || !c.suggest) return null;
  const w = locate(Object.assign({}, store, { comments: [c] }), text)[0];
  return w.index < 0 ? null : planAt(docOf(text), w, c.suggest);
}
function planAt(doc, where, suggest) {
  // longer than what is marked: how it went on is not known
  if (where.length >= places.KEY_MAX) return null;
  const edits = planOf(doc, where.index, where.length, suggest);
  return edits && linesOfPlan(doc, edits);
}

// Whether 套用 is possible, kept for as long as what it stands in reads as it does: the page
// asks for every comment after every edit.
const possible = new Map();
function canApply(doc, where, suggest) {
  const s = stretchOf(doc, where.index, where.length);
  if (!s) return false;
  const key = [where.index - s.from, where.length, suggest, s.lead, doc.src.slice(s.at, s.end)].join('\u0000');
  if (!possible.has(key)) {
    if (possible.size > 2000) possible.clear();
    possible.set(key, !!planAt(doc, where, suggest));
  }
  return possible.get(key);
}

// Everything the edit page shows: each comment with its place and whether 套用 is
// possible. The reviews' sources stay on the server.
function view(store, text) {
  const doc = docOf(text);
  const where = locate(store, text);
  return store.comments.map((c, i) => {
    const w = where[i];
    const out = { id: c.id, author: c.author, date: c.date, edited: c.edited, quote: c.quote, text: c.text, suggest: c.suggest, status: c.status, done: c.done, applied: c.applied, withdrawn: c.withdrawn, replies: c.replies, place: w.place, index: w.index, line: w.line };
    if (c.suggest && w.index >= 0) out.canApply = canApply(doc, w, c.suggest);
    return out;
  });
}

// ── sending it out ───────────────────────────────────────────────────────────

// The label of a review: the version 文件資訊 gives, else the day.
function labelOf(text, day) {
  const fm = parseFrontMatter(String(text).replace(/\r\n?/g, '\n'));
  const e = fm && fm.entries.find((x) => x.label === '版本');
  const v = e ? oneLine(e.value, LIMITS.label) : '';
  return v || '送審版 ' + day;
}

// newReview(store, text, { id, date, day, name }) -> { store, data }: the store with
// this text as its newest review, and what goes into the copy. Each comment whose
// words are still there is placed in the new text; the others go as they are.
// The same text sent again is the same review.
function newReview(store, text, o) {
  const label = labelOf(text, o.day);
  const last = store.reviews[store.reviews.length - 1];
  const again = last && last.source === text && last.label === label;
  const review = again ? last : { id: o.id, label, date: o.date, source: text };
  const where = locate(store, text);
  const comments = store.comments.map((c, i) => (where[i].place ? Object.assign({}, c, { review: review.id, place: where[i].place }) : c));
  const reviews = again ? store.reviews : store.reviews.concat(review).slice(-REVIEWS_KEPT);
  const sent = comments.map((c, i) => {
    const out = cleanComment(c); // null: nothing is written in it, which only a hand could make
    return out && Object.assign(out, where[i].place ? {} : { place: null }, c.withdrawn ? { withdrawn: c.withdrawn } : {});
  }).filter(Boolean);
  return {
    store: Object.assign({}, store, { reviews, comments }),
    data: { version: VERSION, name: o.name, review: { id: review.id, label: review.label, date: review.date }, comments: sent },
  };
}

module.exports = {
  VERSION, REVIEWS_KEPT, LIMITS, DATA_ID, OBJ, newStore, parseStore, stringify, readCopy, readData, scriptJson, importData, act,
  locate, applyPlan, view, labelOf, newReview, quoteOf,
};
