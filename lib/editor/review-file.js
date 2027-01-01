'use strict';
// The edit server's side of review comments: `<name>.comments.json` beside the
// document, and what POST /api/review does with it. The comments themselves are
// lib/review.js's. Notes: docs/claude/review.md.
//
// The file is read again for every request and written whole, at once, through the
// server's writeDocument(). One that cannot be read is told of and never written over.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const review = require('../review.js');
const { reviewCopy } = require('../review-copy.js');
const { stemOf } = require('./export.js');

const MAX_BYTES = 64 * 1024 * 1024;
const fileOf = (docPath) => path.join(path.dirname(docPath), stemOf(docPath) + '.comments.json');

class Refused extends Error {
  constructor(status, error, message) { super(message || error); this.status = status; this.error = error; }
}

function load(docPath) {
  const file = fileOf(docPath);
  let text;
  try {
    if (fs.statSync(file).size > MAX_BYTES) throw new Refused(422, 'damaged');
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { store: review.newStore(), exists: false };
    throw e instanceof Refused ? e : new Refused(422, 'damaged');
  }
  const r = review.parseStore(text);
  if (r.error) throw new Refused(422, r.error === 'newer' ? 'newer' : 'damaged');
  return { store: r.store, exists: true };
}

function localDay(d) {
  const two = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
}

// answer({ docPath, body, write, runExport, now }) -> what the page is told. Throws
// Refused. `write(file, bytes)`; `runExport(finish)`: the ordinary HTML export of
// body.text, passed through `finish(html)`, resolving to what /api/export answers.
async function answer({ docPath, body, write, runExport, now = () => new Date() }) {
  const { text } = body;
  if (typeof text !== 'string') throw new Refused(400, 'text must be a string');
  const save = (store) => {
    try { write(fileOf(docPath), Buffer.from(review.stringify(store), 'utf8')); } catch (e) {
      throw new Refused(403, 'unwritable', String((e && e.message) || e));
    }
  };
  const shown = (store, more) => Object.assign({ comments: review.view(store, text) }, more);

  if (body.do === 'view') return shown(load(docPath).store);

  if (body.do === 'import') {
    const copy = review.readCopy(typeof body.copy === 'string' ? body.copy : '');
    if (copy.error) throw new Refused(422, copy.error);
    const { store } = load(docPath);
    const r = review.importData(store, copy.data, stemOf(docPath));
    if (r.error) throw new Refused(422, r.error);
    if (r.added || r.changed) save(r.store);
    return shown(r.store, { added: r.added, changed: r.changed, same: r.same, unread: copy.unread });
  }

  if (body.do === 'act') {
    if (!Array.isArray(body.acts) || body.acts.length > review.LIMITS.comments) throw new Refused(400, 'acts must be a list');
    const was = load(docPath).store;
    let store = was;
    let known = 0;
    for (const a of body.acts) {
      if (!a || typeof a !== 'object') throw new Refused(400, 'acts must be a list');
      const next = review.act(store, { id: a.id, act: a.act, applied: a.applied === true, reply: a.reply, text: a.text, at: now().toISOString() });
      if (!next) continue; // the file changed meanwhile: the others still hold
      known += 1;
      store = next;
    }
    if (body.acts.length && !known) throw new Refused(404, 'unknown comment');
    if (store !== was) save(store);
    return shown(store);
  }

  if (body.do === 'plan') {
    const plan = review.applyPlan(load(docPath).store, text, body.id);
    if (!plan) throw new Refused(409, 'cannot apply');
    return { plan };
  }

  if (body.do === 'export') {
    load(docPath); // a damaged file is told of before the document is drawn
    return runExport((html) => {
      const at = now();
      const r = review.newReview(load(docPath).store, text, { id: 'r-' + crypto.randomBytes(8).toString('hex'), date: at.toISOString(), day: localDay(at), name: stemOf(docPath) });
      save(r.store);
      return reviewCopy(html, r.data);
    });
  }
  throw new Refused(400, 'unknown request');
}

module.exports = { answer, fileOf, Refused };
