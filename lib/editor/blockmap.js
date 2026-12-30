'use strict';
const { marked } = require('marked');
// v3.15.0 B2 fix round 1 (R56): the empty to-do token rule, shared with the
// reader renderer (lib/task-items.js).
const { endsInStrayCloser } = require('../task-items.js');
// v3.28.0: front matter, footnote definitions and callouts lex as the
// renderer lexes them (lib/spec-syntax.js), so the two agree on blocks.
require('../spec-syntax.js');

// Top-level marked tokens → 1-indexed inclusive line ranges.
// `space` tokens (blank-line runs) advance the cursor but are not blocks.
// A token's `raw` may include trailing newlines (blank lines marked folded
// in); the block's endLine excludes those so ranges never claim blank lines
// that separate blocks.

function trimmedLineCount(raw) {
  const content = raw.replace(/\n+$/, '');
  return content === '' ? 1 : content.split('\n').length;
}

// v3.4.0 (backlog #13, closing the "改動前後相同" observation for real):
// MEASURED on marked 14.1.4, a top-level 'paragraph' token's `raw` can carry
// an internal newline that names NO real blank line in the source. Minimal
// case: 'a\n\tb\n---\n- x\n- y\n\ntail\n' — the paragraph's raw comes back as
// 'a\n\n\tb\n' (3 newlines) for what is 2 real source lines ('a', a TAB- or
// >=4-space-over-indented lazy continuation 'b'); every block from the '---'
// onward then names the line ABOVE its real one. This is not "only literal
// '---'" — a table SEPARATOR row immediately after the same over-indented
// continuation ('|---|', ':---') reproduces it too, and the trigger tracks
// the count of over-indented continuation lines, not any single terminator
// (see runs/task11-item13-scope-hunt*.js: 195+ cases across continuation
// width x repeat-count x fifteen terminators — corruption only where the
// line right after the continuation is dash/equals-shaped, matching
// whatever internal check marked runs to decide a following line MIGHT be a
// setext-heading underline; every other terminator tried — the other hr
// markers, headings, blockquotes, fences, header-led tables, lists, a
// genuine setext '===' — left raw uncorrupted in every case). A 'heading'
// token was TRIED as a second covered type (it goes through the same marked
// code path — setext heading construction IS this ambiguity's positive
// case) and REJECTED: test/blockmap.test.js's own first fixture ('# Title\n\n
// Para one.\n\n…') broke immediately, because ATX headings legitimately FOLD
// a trailing blank-line run into their own raw when nothing else does (raw
// '# Title\n\n' for a heading followed by one blank line, with no separate
// 'space' token) — exactly the behaviour this file's own header comment
// documents ("A token's raw may include trailing newlines … folded in").
// `t.text` for a heading is just its own single line of prose ("Title", 0
// newlines) and has no way to reconstruct how many blank lines got folded
// after it, so text-based counting silently DROPS that fold and lands the
// next block one line early. Paragraphs do not fold trailing blanks this way
// (MEASURED: a blank-line run after a paragraph always comes back as its own
// separate 'space' token, at EOF and mid-document alike — see
// runs/task11-item13-parafold.js), which is exactly why paragraphs are safe
// to cover here and headings are not.
//
// This file's own item-level code already named the general family: a lazy
// continuation's `text`-token raw is SYNTHESISED ("a lazy continuation comes
// back as \"x\n\ncont\n\" (three newlines) for two source lines" — see
// childListStartOffsets()'s header comment), which is why that code never
// trusts a `text` token's raw for cursor advancement. This is the same
// defence at buildBlockMap()'s TOP level, where a top-level 'paragraph' is
// marked's equivalent of an in-item lazy continuation — the top level had no
// corresponding defence because the header comment's own stated basis for
// trusting top-level raws ("at top level the raws are faithful source
// slices") is exactly the assumption this case disproves.
//
// The fix does not detect corruption and fall back conditionally; it simply
// never counts newlines out of a 'paragraph' token's `raw` at all. `t.text`
// — marked's own dedented join of the token's real content lines, e.g.
// "a\nb" for the fixture above — was MEASURED to stay correct in every
// corrupted case found in the sweep: its newline count always equals (real
// source lines consumed - 1), carrying none of the synthetic blank lines
// `raw` picks up. And on every UNCORRUPTED case, `text`-based and
// `raw`-based counting agree exactly — MEASURED via a direct before/after
// diff of buildBlockMap()'s own OUTPUT (not just the raw newline count) over
// every fixture already in test/blockmap.test.js plus a 60000-document
// random line-soup fuzz corpus (see runs/task11-item13-fuzz-oracle.js and
// the report) — so there is no accuracy cost paid on the common path.
//
// Every OTHER top-level token type is left on the original raw-based
// computation, unconditionally: the sweep found no corruption outside
// 'paragraph', and 'space' tokens in particular NEED their raw's FULL,
// untrimmed newline count (to skip a multi-blank-line run) — trimmedLineCount()
// or text-based counting would get that case wrong on purpose, not by
// oversight.
function topLevelLineInfo(t) {
  if (t.type === 'paragraph' && typeof t.text === 'string') {
    const contentNewlines = (t.text.match(/\n/g) || []).length;
    const endsWithNewline = t.raw.charAt(t.raw.length - 1) === '\n';
    return { span: contentNewlines + 1, rawNewlines: contentNewlines + (endsWithNewline ? 1 : 0) };
  }
  return { span: trimmedLineCount(t.raw), rawNewlines: (t.raw.match(/\n/g) || []).length };
}

// Recursively emit one `li` block per list item at every depth.
// Recursion order (mirrored by Task 4's render walk):
//   1. Push the item's own block.
//   2. Recurse into that item's nested child lists, left-to-right.
//   3. Move on to the next sibling item.
// `nextId` is a shared box { v: <int> } so ids stay 0..n-1 in document order.
// 0-based LINE offsets, within an item's own raw, at which each of its CHILD
// LIST tokens begins. Exactly one offset per child list token, always — the
// arrays are built in the same pass so they cannot desynchronise.
//
// Anchored on `item.text`, which is marked's DEDENTED copy of the item's own
// content. It is line-for-line with `item.raw` (dedenting removes columns, never
// lines), and every nested token's `raw` is a genuine substring of it, so a
// child's line offset can be COMPUTED from a character offset instead of being
// guessed. Three earlier mechanisms are ruled out, each by a defect it shipped:
//
//   * `ownSpan = totalSpan - childSpan` assumed an item's own lines all precede
//     its children. False for content that resumes after a sublist, and it
//     handed the child a startLine naming the WRONG line.
//   * Matching the child's raw against the item's trimmed LINE TEXT fails twice
//     over: marked dedents a nested raw and, for SAME-LINE nesting, strips the
//     parent marker too (item '- - a' has a child whose raw '- a' appears
//     nowhere in it), so the child was skipped, blocks[] fell one short of the
//     render walk that consumes it in lockstep, and the document failed to open
//     at all; and identical text elsewhere in the item — '- b' inside a fenced
//     or indented code block — won the search, so typing into the real child
//     landed in the fence or destroyed the code block.
//   * Summing each token's raw NEWLINE COUNT looks like the top-level loop's
//     trick but is not: at top level the raws are faithful source slices, while
//     inside an item a `text` token's raw is SYNTHESISED — a lazy continuation
//     comes back as "x\n\ncont\n" (three newlines) for two source lines, which
//     overshoots every following child by one.
//
// So `text` tokens are skipped rather than trusted, and every other token is
// consumed monotonically to advance the cursor. That ordering is what keeps a
// code block's lookalike content behind us: the `code` token itself claims those
// bytes before the following `list` token is searched for. A child list always
// begins a line, so its match is additionally required to land at a line start —
// which rules out a marker sitting inside an inline code span on a text line.
function lineOffsetAt(content, charOffset) {
  return (content.slice(0, charOffset).match(/\n/g) || []).length;
}

function indexOfAtLineStart(content, needle, from) {
  let at = content.indexOf(needle, from);
  while (at > 0 && content.charAt(at - 1) !== '\n') {
    at = content.indexOf(needle, at + 1);
  }
  return at;
}

// The search above is a byte-for-byte `indexOf`, and marked does not hand back
// bytes that match byte-for-byte: a nested list token's `raw` has the trailing
// spaces stripped off its LAST line while the enclosing `item.text` keeps them.
// MEASURED on this repo's marked, for '# H\n\n- alpha\n  - beta\n  - \n- gamma\n':
//
//   item.text          "alpha\n- beta\n- "      <- trailing space kept
//   child list tk.raw  "- beta\n-\n"            <- trailing space gone, \n added
//
// so `content.indexOf(tk.raw)` was -1, and the guessed offset 0 that followed
// shifted every descendant's startLine UP one line. That is not a corner: the
// markdown the CLIENT serialises mid-session contains the shape:
// '# H\n\n- alpha\n  - beta\n    - \n- gamma\n' was captured coming back from
// client.js during a test/editor-journey.test.js run and mapped to an inverted
// range under the old search. Ordinary authored markdown does it too — an
// everyday flat-plus-nested list corrupts the moment a trailing space lands on
// its nested line. Neither of those two strings is itself a fixture — they came
// out of a capture harness and a mutation sweep that are not in the repo. What
// IS pinned, and what to read instead, is the shape FAMILY — grep 'trailing
// space' in test/blockmap.test.js for the range assertions, and 'eats the item
// above' in test/editor-journey.test.js for the gestures that used to do
// exactly that.
//
// Both sides are put through the same normalisation before the search: trailing
// spaces and tabs are dropped from every line. Two properties are relied on,
// and they are different from each other:
//
//   LINE OFFSETS SURVIVE. The transform only ever removes characters that are
//   not '\n', so it cannot change a line count — a character offset found in
//   the normalised copy names the same LINE offset it would have named in the
//   original, and a line offset is the only thing this function returns.
//
//   SUBSTRINGS SURVIVE. If the needle occurred in the content before, the
//   normalised needle occurs in the normalised content. Every '\n' inside the
//   needle is the same '\n' in the content, so a space run sitting before it is
//   stripped identically on both sides; the two can only disagree at the
//   needle's own END, where the needle may lose a trailing run the content
//   keeps. That only makes the needle SHORTER, and a prefix of a substring is
//   still a substring. (Byte identity of two equal strings under a shared
//   transform is the wrong lemma here — it says nothing about a needle whose
//   surroundings differ from its own end.)
//
// The needle additionally loses its trailing newlines (`\n+$`), because the raw
// of a token that ends the item carries a terminator `item.text` does not have.
// That leaves `pos` on the newline (or newlines) that ended the consumed token
// rather than after them, so both searches below start earlier than they used
// to and a match could in principle land on one of those bytes. One argument
// rules that out for both searches at once, so it is the only one stated here:
// to match at a position occupied by a newline, the NEEDLE would have to begin
// with a newline. MEASURED over the journey capture plus a synthetic sweep of
// nested lists (blank lines, fenced code, blockquotes, tab indents, ordered and
// task markers): no nested list token's `raw` began with '\n'. Labelled
// MEASURED and not invariant — nothing downstream may assume it.
function stripTrailingLineSpace(s) {
  return s.replace(/[ \t]+$/gm, '');
}

// Returns { offsets, unlocatable }. `offsets` keeps its old contract exactly:
// one entry per child list token, always, in order. `unlocatable` is true when
// at least one of those entries is a GUESS rather than a found position —
// see pushListItemBlocks(), which is what acts on it.
function childListStartOffsets(item) {
  const content = stripTrailingLineSpace(
    typeof item.text === 'string' ? item.text : ''
  );
  const offsets = [];
  let unlocatable = false;
  let pos = 0;
  for (const tk of item.tokens || []) {
    const needle = stripTrailingLineSpace(typeof tk.raw === 'string' ? tk.raw : '')
      .replace(/\n+$/, '');
    if (tk.type === 'list') {
      // An empty needle would make `indexOf` answer `pos` for any content, i.e.
      // report a find that was never made. Treated as not-found instead.
      let at = needle === '' ? -1 : indexOfAtLineStart(content, needle, pos);
      if (at < 0 && needle !== '') at = content.indexOf(needle, pos);
      // Unlocatable (a shape this walk does not model): fall back to the line
      // the cursor is already on. Never skip — a missing block desynchronises
      // the render walk and takes the whole document down.
      if (at < 0) unlocatable = true;
      offsets.push(at < 0 ? lineOffsetAt(content, pos) : lineOffsetAt(content, at));
      if (at >= 0) pos = at + needle.length;
      continue;
    }
    // `text` raws are synthesised; everything else is a faithful slice and is
    // consumed so later searches start beyond it.
    if (tk.type === 'text') continue;
    // BEHAVIOUR CHANGE, small and deliberate: before the trailing-newline trim
    // above, a `space` token (a blank-line run inside the item) had a needle of
    // pure newlines and this branch consumed it, advancing `pos` past the blank
    // run. Trimmed, that needle is '' — and `''.indexOf` answers `pos` for any
    // content, i.e. a find that was never made — so the token is skipped and
    // `pos` stays where it was, which means every later search starts earlier
    // than it used to.
    //
    // What establishes that this is harmless is an ABLATION, not an argument: a
    // copy of this function that still advances `pos` past an empty needle
    // (using the untrimmed raw) produced block maps identical to these on every
    // document of the journey capture, of its trailing-space mutations, and of a
    // synthetic nested-list sweep. The same sweeps also show `space` was the
    // only token type whose needle ever collapsed to '' — which is the only type
    // that CAN, its raw being whitespace by construction.
    if (needle === '') continue;
    const at = content.indexOf(needle, pos);
    if (at >= 0) pos = at + needle.length;
  }
  return { offsets, unlocatable };
}

// v3.18.0 (B12 / A10, design §2.1): an item's CONTINUATION paragraphs (an
// own `text` / `paragraph` token after its first paragraph) become blocks of
// their own. This one function decides whether an item splits and where each
// piece lies; pushListItemBlocks() below and lib/md2doc.js's edit-mode render
// walk both call it, so the two walks consume blocks[] in lockstep by
// construction.
//
// Returns null (no split: today's shape and today's ranges) unless ALL hold:
//   * the item's first own token is a `text` / `paragraph` (the head), and
//     every other own token is a `text`, `paragraph`, `space` or `list` (an
//     ALLOW-LIST: an item holding a blockquote, heading, table, html block or
//     hr keeps its raw-only shape) or, since v3.47.1, a `code`;
//   * at least one `text` / `paragraph` / `code` follows the head;
//   * the head starts on the marker line (item.text's first line is not blank);
//   * childListStartOffsets() found every child list (not unlocatable);
//   * every continuation is LOCATED: the first line found for it, trimmed,
//     equals its token's first text line, trimmed. A link definition between
//     the paragraphs leaves no token, so the next paragraph's search lands on
//     the definition line and the check turns that into "no split" instead of
//     a wrong range;
//   * the split is COMPLETE: every non-blank line of the item lies in the
//     head, a continuation or a child list (a definition after the last
//     paragraph, before a child list or after the last child list would
//     otherwise be owned by no block).
// The caller handles an inherited degraded subtree (it never asks).
//
// Lines are found by segmenting item.text (dedented, line-for-line with
// item.raw), never by counting a token's raw newlines: a continuation's `text`
// raw is synthesised ('P line1\n\nP line2' for two source lines), the same trap
// childListStartOffsets() documents.
//
//   { headSpan, segs: [ {kind:'para'|'held', token, offset, span} | {kind:'list', token, offset} ] }
//
// Offsets are 0-based lines within the item; segs are in source order.
// Where the item's own code blocks stand: [{ offset, span }], or null when one is
// not found. A code token's raw is a faithful slice of item.text.
function codeSpans(item, lines) {
  const content = lines.join('\n');
  const out = [];
  let pos = 0;
  for (const tk of item.tokens) {
    if (tk.type === 'text' || tk.type === 'space') continue;
    const needle = stripTrailingLineSpace(typeof tk.raw === 'string' ? tk.raw : '').replace(/^\n+|\n+$/g, '');
    const at = needle === '' ? -1 : indexOfAtLineStart(content, needle, pos);
    if (at < 0) { if (tk.type === 'code') return null; continue; }
    if (tk.type === 'code') out.push({ offset: lineOffsetAt(content, at), span: needle.split('\n').length });
    pos = at + needle.length;
  }
  return out;
}
const CONT_TYPES = { text: true, paragraph: true };
function firstTextLine(s) {
  return String(s || '').split('\n')[0].trim();
}
function continuationPlan(item) {
  const tokens = (item && item.tokens) || [];
  if (!tokens.length || !CONT_TYPES[tokens[0].type]) return null;
  let conts = 0;
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i].type;
    if (CONT_TYPES[t] || t === 'code') conts++;
    else if (t !== 'space' && t !== 'list') return null;
  }
  if (!conts) return null;
  const lines = stripTrailingLineSpace(typeof item.text === 'string' ? item.text : '').split('\n');
  if (lines[0].trim() === '') return null;
  const located = childListStartOffsets(item);
  if (located.unlocatable) return null;
  const offsets = located.offsets;
  const blank = (i) => lines[i].trim() === '';
  // The head: up to the first blank line or the first child list.
  let headSpan = 1;
  const codes = codeSpans(item, lines);
  if (!codes) return null;
  const firstCode = codes.length ? codes[0].offset : -1;
  while (headSpan < lines.length && !blank(headSpan) && headSpan !== offsets[0] && headSpan !== firstCode) headSpan++;
  const segs = [];
  let at = headSpan;
  let listIdx = 0;
  // Lines a segment claims (see COMPLETE below the loop).
  const owned = lines.map((l, i) => i < headSpan);
  const claim = (from, to) => { for (let i = from; i < to && i < lines.length; i++) owned[i] = true; };
  for (let i = 1; i < tokens.length; i++) {
    const tk = tokens[i];
    if (tk.type === 'space') continue;
    if (tk.type === 'list') {
      const offset = offsets[listIdx++];
      if (offset < at) return null;
      segs.push({ kind: 'list', token: tk, offset });
      const needle = stripTrailingLineSpace(typeof tk.raw === 'string' ? tk.raw : '').replace(/\n+$/, '');
      at = offset + needle.split('\n').length;
      claim(offset, at);
      continue;
    }
    if (tk.type === 'code') {
      // Its lines are the file's own: never typed in as text, always written back as they are.
      const c = codes.shift();
      if (c.offset < at) return null;
      segs.push({ kind: 'held', token: tk, offset: c.offset, span: c.span });
      at = c.offset + c.span;
      claim(c.offset, at);
      continue;
    }
    let start = at;
    while (start < lines.length && blank(start)) start++;
    if (start >= lines.length) return null;
    const nextList = listIdx < offsets.length ? offsets[listIdx] : Infinity;
    if (start >= nextList) return null;
    if (lines[start].trim() !== firstTextLine(tk.text)) return null;
    let end = start + 1;
    while (end < lines.length && !blank(end) && end !== nextList && !(codes.length && end === codes[0].offset)) end++;
    segs.push({ kind: 'para', token: tk, offset: start, span: end - start });
    claim(start, end);
    at = end;
  }
  // COMPLETE: every non-blank line of the item lies in the head, a paragraph
  // or a child list. A link / footnote definition leaves no token, so one
  // after the last paragraph, before a child list or after the last child list
  // would otherwise be a line no block owns, and a write rebuilt from the
  // blocks would drop it (T1 review I1). Such an item keeps its unsplit shape.
  if (lines.some((l, i) => !owned[i] && !blank(i))) return null;
  return { headSpan, segs };
}

// v3.18.0 PR-4, as revised by ruling R14: `data-list-loose` for a list token
// that holds a planned item, recomputed the way marked computes `loose` but
// IGNORING the blank lines INSIDE an item that belong to a continuation (the
// one before it, and the one between it and more content of the same item),
// so a new neighbour gets the list's real spacing and removing the
// continuation gives a tight list back. `plans[i]` is items[i]'s plan (or
// null). An item counts as loose when
//   (a) it is not the last item and its raw ends in a blank line (marked's own
//       test). That blank line separates two ITEMS, whatever the item's last
//       content is, a continuation included: it counts, as in the reader; or
//   (b) it has an own `space` token of 2+ newlines whose neighbours are not
//       continuations (a missing neighbour is ambiguous: counts, i.e. marked's
//       answer).
// A token with no planned item keeps marked's `loose`, unchanged.
function listLooseIgnoringContinuations(listToken, plans) {
  if (!plans.some(Boolean)) return !!listToken.loose;
  const items = listToken.items;
  return items.some((item, i) => {
    const plan = plans[i];
    const contSet = new Set(plan ? plan.segs.filter((s) => s.kind !== 'list').map((s) => s.token) : []);
    const toks = item.tokens || [];
    if (i < items.length - 1 && /\n[ \t]*\n[ \t]*$/.test(item.raw)) return true;
    return toks.some((t, k) => {
      if (t.type !== 'space' || !/\n.*\n/.test(t.raw)) return false;
      const prev = toks[k - 1];
      const next = toks[k + 1];
      if (!prev || !next) return true;
      return !contSet.has(prev) && !contSet.has(next);
    });
  });
}

// `inheritedUnlocatable` is how an item degrades its whole subtree: see the
// `degraded` note below the block literal.
// A link or a footnote definition inside an item or a quote leaves nothing on the
// page. `unseen`: how many of the block's last lines hold only those (the blank
// lines around them included), which an edit writes back as they are. `hidden`:
// one stands somewhere else, so the block is not typed in on the page.
const DEFINITION = /^(?:[ \t>]|(?:[-*+]|\d{1,9}[.)])[ \t])*\[[^\]]+\]:/;
const SHOWS_NOTHING = { space: true, def: true, footnoteDef: true };
function markUnseen(block, own, tokens) {
  if (!own.some((l) => DEFINITION.test(l))) return;
  const shown = tokens.filter((t) => t.type !== 'list' && !SHOWS_NOTHING[t.type]);
  if (shown.length > 1 || (shown.length && !CONT_TYPES[shown[0].type])) return; // not typed in as it is
  const text = shown.length ? stripTrailingLineSpace(shown[0].text).trim() : '';
  if (shown.length ? !own[0].trim().endsWith(firstTextLine(text)) : DEFINITION.test(own[0])) { block.hidden = true; return; }
  const from = text.split('\n').length;
  if (own.slice(from).some((l) => l.trim())) block.unseen = own.length - from;
}
function markUnseenInQuote(block, token) {
  const text = token.text.trimEnd();
  if (!text.split('\n').some((l) => DEFINITION.test(l))) return;
  const shown = token.tokens.filter((t) => !SHOWS_NOTHING[t.type]);
  const solid = (s) => s.replace(/\s+/g, '');
  const last = shown.length ? shown[shown.length - 1].raw.trim() : '';
  const at = text.lastIndexOf(last) + last.length;
  const whole = solid(text.slice(0, at).replace(/^\s*\[![^\]\n]*\]/, (m) => (token.callout ? '' : m)));
  if (!shown.length || whole !== solid(shown.map((t) => t.raw).join('')) ||
      shown.some((t) => /^(?:list|blockquote)$/.test(t.type) && t.raw.split('\n').some((l) => DEFINITION.test(l)))) {
    block.hidden = true;
  } else if (text.slice(at).trim()) block.unseen = text.split('\n').length - text.slice(0, at).split('\n').length;
}

function pushListItemBlocks(listToken, cursor, indent, blocks, nextId, inheritedUnlocatable) {
  for (const item of listToken.items) {
    const childListTokens = item.tokens.filter((t) => t.type === 'list');
    const totalSpan = trimmedLineCount(item.raw);
    const located = childListStartOffsets(item);
    const childLineOffsets = located.offsets;
    const degraded = !!inheritedUnlocatable || located.unlocatable;

    // The item's OWN block covers its contiguous leading lines only — up to its
    // first child.
    //
    // `ownSpan = totalSpan - childSpan` (the original) assumed an item's own
    // lines all come BEFORE its children. That is true of most markdown and
    // false of this, which CommonMark allows:
    //
    //     - a
    //       - b
    //
    //       more text
    //     - c
    //
    // There, `a` owns line 1 AND line 4 with its child in between, so the old
    // arithmetic put the child's cursor at line 4 — `b.startLine` named
    // "  more text" instead of "  - b". In the flat block model startLine is
    // the ADDRESS every gutter action and every focusBlockAtLine() lookup uses,
    // so a wrong one silently targets somebody else's line.
    //
    // Own content that resumes AFTER a child is genuinely discontiguous and a
    // {startLine, endLine} pair cannot represent it. Until v3.18.0 it stayed
    // OUT of the range (owned by no block) and the item was never armed. Since
    // v3.18.0, when that content is paragraphs (continuationPlan() above), each
    // paragraph is a block of its own at indent + 1 and the item keeps only its
    // head, so every content line has an owner; code (a fence or indented) is
    // such a block too, marked `held`, also right below the text. Anything else after a child
    // (a quote, a table...) keeps the old shape: no split, the trailing
    // lines owned by no block, the item unsupported to the serializer (it
    // renders as two <p>s, see list-md.js's 'P' reporting), never armed.
    //
    // SAME-LINE nesting ('- - a') gives ownSpan 0, so the outer item's endLine
    // sits one BEFORE its startLine. That is not a quirk to be smoothed over:
    // the item's own content really is empty, because the child begins on the
    // very first line, and an EMPTY range is the only honest way to say so.
    // Preserved as-is — it is the shape this file has always produced for that
    // markdown.
    //
    // It is the one place a block's range is not a well-formed interval, and
    // that is dangerous rather than merely odd: lineops.js's replaceLines()
    // computes `slice(0, start-1).concat(new, slice(end))`, whose two slices
    // OVERLAP when end < start, so a commit against such a range INSERTS a line
    // and leaves the original standing. The guarantee that no commit ever
    // reaches one is enforced in lib/editor/client.js, at the single arming
    // boundary — canWysiwygForLi() refuses a block whose range is empty, so it
    // is never editable and no commit path can start on it. If you add a
    // consumer that walks block ranges, either honour that emptiness or check
    // for it; do not assume `startLine <= endLine`.
    //
    // DEGRADED SUBTREE. When childListStartOffsets() could not FIND a child
    // list and had to guess its line, every line number computed from that
    // guess is fiction, and the fiction does not stop at the parent: the guess
    // is the offset each descendant's cursor is built from, so an entire nested
    // run gets addresses belonging to the lines ABOVE it. That is not an
    // abstract risk — it is the shape a user is in between typing a nested
    // marker and typing its first character, and the observed result was that
    // client.js's bystanderCarryOver() replayed the WRONG source line over a
    // sibling: '- alpha\n  - beta\n  - \n' committed back as
    // '- alpha\n  - alpha\n-\n', with beta gone from the file.
    //
    // So the whole subtree — this item and, via `inheritedUnlocatable`, every
    // item below it — is given an EMPTY range (endLine === startLine - 1)
    // rather than a wrong one. Empty is a shape this codebase already defines
    // and already defends: client.js's blockOwnsNoLine() is `endLine <
    // startLine`, and the functions that call it directly are
    // canWysiwygForLi() (arming), openRawEditor() (the raw textarea),
    // insertBlockBelow() (the ＋ paths, twice — anchor and subtree tail),
    // resolveGutterOperands() (twice — where the ⠿ menu's 刪除 and every other
    // grip operation resolves its targets, reached from deleteBlockViaGutter()
    // through deleteBlockViaGutterBody()) and bystanderCarryOver() (the replay
    // of untouched siblings). So an empty range refuses at every arming and
    // commit boundary instead of writing somebody else's line.
    //
    // Every block is still PUSHED. lib/md2doc.js's edit-mode render walk
    // consumes blocks[] in lockstep and throws on `biRef.v !== blocks.length`,
    // so a skipped block takes the whole document down; an empty range costs
    // that check nothing, and server.js's assertBlockRangesFit() only rejects
    // `endLine > lines.length`, which a shortened range can never trip.
    //
    // `unlocatable` marks these records so the client can say WHY it refused.
    // Same-line nesting ('- - a') produces an empty range too, and it is a
    // legitimate, fully-modelled shape — it does not get the flag, and it
    // keeps its own existing wording.
    //
    // ACCEPTED RESIDUAL: the degraded subtree's source lines end up owned by no
    // block at all. lib/editor/selection.js's `ownsALine()` is
    // `b.endLine >= b.startLine`, and membersOf() filters on it, so those lines
    // fall out of every block selection — a drag across them selects the blocks
    // either side and nothing in between. That is the price of emptying the
    // subtree instead of corrupting it, and it is the right trade: a wrong
    // range writes over somebody else's line, an absent one only cannot be
    // selected. Unreachable as this is written (no markdown found so far makes
    // the search fail); recorded here so whoever first reaches it meets this
    // in the code rather than in the field.
    // v3.18.0: an item with continuation paragraphs (continuationPlan above)
    // owns only its head; each continuation and each child list follows in
    // source order. Never planned inside a degraded subtree (its lines are
    // fiction there), the same answer lib/md2doc.js's render walk gives.
    const plan = degraded ? null : continuationPlan(item);
    let ownSpan = plan ? plan.headSpan : childLineOffsets.length ? childLineOffsets[0] : totalSpan;
    // The blank lines between it and what follows are no item's (list-md.js's
    // `gapBefore` writes them back): counted, they made it an item of two lines.
    const rawLines = item.raw.split('\n');
    while (ownSpan > 1 && isBlankLine(rawLines[ownSpan - 1])) ownSpan--;
    const code = item.tokens.filter((t) => t.type !== 'list' && t.type !== 'space').pop();
    const ownLines = item.raw.split('\n').slice(0, ownSpan);
    const block = {
      id: nextId.v++,
      type: 'li',
      startLine: cursor,
      endLine: degraded ? cursor - 1 : cursor + ownSpan - 1,
      // Two independent axes (RULING F-N): GFM allows `1. [ ] a`, so
      // ordered-ness and task-ness cannot share one field. `listType` is the
      // LIST's type; `task` is the ITEM's.
      listType: listToken.ordered ? 'ol' : 'ul',
      task: !!item.task,
      indent,
    };
    if (item.task) block.checked = !!item.checked;
    if (degraded) block.unlocatable = true;
    // Its last line is a closing tag the page does not show: written back as it is.
    else if (!(code && code.type === 'code') && endsInStrayCloser(ownLines)) {
      block.closer = true;
      block.unseen = 1;
      while (block.unseen < ownLines.length - 1 && !ownLines[ownLines.length - 1 - block.unseen].trim()) block.unseen++;
      if (ownLines.some((l) => DEFINITION.test(l))) block.hidden = true;
    }
    if (!degraded && !plan && !block.closer) markUnseen(block, ownLines, item.tokens);
    blocks.push(block);
    // Every child is emitted, unconditionally: blocks[] is consumed in lockstep
    // by lib/md2doc.js's render walk, so a skipped child desynchronises the two
    // and the render runs off the end of the array.
    if (plan) {
      plan.segs.forEach((seg) => {
        if (seg.kind === 'list') {
          pushListItemBlocks(seg.token, cursor + seg.offset, indent + 1, blocks, nextId, false);
          return;
        }
        const cont = {
          id: nextId.v++,
          type: 'paragraph',
          listPara: true,
          indent: indent + 1,
          startLine: cursor + seg.offset,
          endLine: cursor + seg.offset + seg.span - 1,
        };
        if (seg.kind === 'held') cont.held = true;
        blocks.push(cont);
      });
    } else {
      childListTokens.forEach((ct, k) => {
        pushListItemBlocks(ct, cursor + childLineOffsets[k], indent + 1, blocks, nextId, degraded);
      });
    }
    // advance cursor by full item raw newlines; fall back to totalSpan if raw
    // has no trailing newline (EOF item).
    cursor += (item.raw.match(/\n/g) || []).length || totalSpan;
  }
}

// v3.17.3 N2 (R36): LINK REFERENCE DEFINITIONS LEAVE NO TOKEN. marked's lexer
// consumes '[r]: http://u' (its trailing blank lines included: the rule ends in
// `\n+`) into `tokens.links` and pushes nothing, so the cursor never advanced
// over those lines and every later block named a line above its own. Typing X
// at the end of 'P.' in '# D\n\nA.\n\n[r]: http://u\n\nP.\n' wrote
// '# D\n\nA.\n\nP.X\n\nP.\n': the definition was replaced and the old 'P.'
// left behind.
//
// So at every top-level boundary that sits at a line start, marked's own
// definition rule is asked whether a definition begins there, and each one it
// matches is stepped over (several in a row, a title on its own line). That is
// the lexer's decision, not a lookalike: at a boundary the lexer reaches `def`
// only after space, indented code, fences, heading, hr, blockquote, list and
// html have all declined, and none of those can start on a line whose first
// character after at most three spaces is '['. Where the rule matches, the
// lexer took a definition. A boundary inside a line (after a paragraph whose
// raw ends without its newline) is never tested: the source there starts with
// '\n', which no definition matches, and testing from the line start would
// re-read the paragraph's own last line. A definition inside a list item or a
// blockquote needs nothing here: those raws are faithful slices that already
// contain its lines.
const DEF_RULES = marked.Lexer.rules.block;
function definitionRule() {
  const o = marked.defaults;
  return (o.pedantic ? DEF_RULES.pedantic : o.gfm ? DEF_RULES.gfm : DEF_RULES.normal).def;
}
// The dropped definitions that start at line `line`: how many lines they take
// (their trailing blank lines included) and which of those lines hold text.
const FOOTNOTE_DEF_START = /^ {0,3}\[\^[^\]\s^]+\]:/;
function droppedDefinitions(text, lineStarts, line, rule) {
  let skipped = 0;
  const textLines = [];
  while (line + skipped <= lineStarts.length) {
    const rest = text.slice(lineStarts[line + skipped - 1]);
    // v3.28.0: `[^id]: text` is a footnote definition (lib/spec-syntax.js),
    // a token of its own, which the lexer reached before its link rule.
    if (FOOTNOTE_DEF_START.test(rest)) break;
    const m = rule.exec(rest);
    if (!m) break;
    const parts = m[0].split('\n');
    if (parts.length === 1) break; // a definition at EOF: no block follows it
    parts.slice(0, -1).forEach((l, k) => { if (l.trim() !== '') textLines.push(line + skipped + k); });
    skipped += parts.length - 1;
  }
  return { skipped, textLines };
}

// v3.43.0: BLANK ROWS (owner decision: Notion-like empty lines). Markdown
// gives a blank line no meaning beyond "the block ends here", so between two
// top-level blocks ONE blank line is the separator and every further one is a
// row of its own: a run of n blank lines holds n - 1 rows, the LAST n - 1
// lines of the run. At the top of the file nothing needs separating, so all n
// are rows. After the last block the first blank line is a separator nobody
// needs, and the rest are rows. A file with no text at all shows its one
// empty paragraph (the client's transient) until it holds two lines or more;
// then every line is a row. Blank lines INSIDE a list, a quote or a fence
// belong to that block and are never rows.
//
// `rowsBefore[i]` is how many rows stand before the i-th token and `rowsEnd`
// how many follow the last one: the edit render and the reader draw from the
// same two numbers, so the page, the HTML and the block ids agree.
// Markdown's own blank: spaces and tabs. A line holding a full-width or a
// non-breaking space is a paragraph (trim() would strip both).
function isBlankLine(l) { return l === undefined || /^[ \t]*$/.test(l); }
// The row lines in from..to (1-indexed), the lines between two blocks: the
// one above `from` is a block's, never blank.
function blankRowLines(lines, from, to) {
  const out = [];
  for (let n = from; n <= to; n++) {
    if (!isBlankLine(lines[n - 1])) continue;
    if (n === 1 || (n > from && isBlankLine(lines[n - 2]))) out.push(n);
  }
  return out;
}
// Would a paragraph written after `t`, one blank line apart, be a paragraph
// of its own? Not after a fence, a comment or a formula left open.
function closesItself(t) {
  if (t.type === 'paragraph' || t.type === 'heading' || t.type === 'list') return true;
  const after = marked.lexer(t.raw.replace(/\n+$/, '') + '\n\nX');
  const last = after[after.length - 1];
  return !!last && last.type === 'paragraph' && last.text === 'X';
}

function buildBlockMap(mdText) {
  const tokens = marked.lexer(mdText);
  const blocks = [];
  const rowsBefore = tokens.map(() => 0);
  let rowsEnd = 0;
  let prevEnd = 0; // last line of the block above, 0 before the first
  let lastToken = null;
  const pushRows = (rows) => rows.forEach((n) => {
    blocks.push({ id: nextId.v++, type: 'paragraph', blank: true, startLine: n, endLine: n });
  });
  let cursor = 1; // current line number of the token's first character
  const nextId = { v: 0 };
  // The lexer reads '\r\n' as '\n'; so does the definition rule. Same line count.
  const text = mdText.replace(/\r\n/g, '\n');
  const lineStarts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lineStarts.push(i + 1);
  const defRule = definitionRule();
  const srcLines = text.split('\n');
  let atLineStart = true;
  // v3.17.3 N2b (R54): the text lines of the definitions dropped since the
  // last block, handed to the next block as `defLinesAbove` (distances above
  // its startLine, nearest last). No block owns them, and the client's range
  // helpers keep them when a gesture rewrites a range that spans them.
  let pendingDefLines = [];
  for (let ti = 0; ti < tokens.length; ti++) {
    const t = tokens[ti];
    if (atLineStart) {
      const d = droppedDefinitions(text, lineStarts, cursor, defRule);
      cursor += d.skipped;
      pendingDefLines = pendingDefLines.concat(d.textLines);
    }
    atLineStart = t.raw.charAt(t.raw.length - 1) === '\n';
    const info = topLevelLineInfo(t);
    if (t.type !== 'space') {
      const rows = blankRowLines(srcLines, prevEnd + 1, cursor - 1);
      rowsBefore[ti] = rows.length;
      pushRows(rows);
      prevEnd = cursor + info.span - 1;
      lastToken = t;
    }
    const firstNew = blocks.length;
    if (t.type === 'list') {
      pushListItemBlocks(t, cursor, 0, blocks, nextId);
    } else if (t.type !== 'space') {
      blocks.push({
        id: nextId.v++,
        type: t.type,
        startLine: cursor,
        endLine: cursor + info.span - 1,
      });
      if (t.type === 'blockquote') markUnseenInQuote(blocks[blocks.length - 1], t);
    }
    // advance by full raw (including folded trailing blank lines) for every
    // type except 'paragraph'/'heading', which use topLevelLineInfo()'s
    // text-based count instead — see its own comment for why.
    // If raw has no trailing newline (EOF), the next token doesn't exist,
    // so the off-by-one is unobservable.
    if (pendingDefLines.length && blocks.length > firstNew) {
      const b = blocks[firstNew];
      b.defLinesAbove = pendingDefLines.map((l) => b.startLine - l);
      pendingDefLines = [];
    }
    cursor += info.rawNewlines;
  }
  // The text after the last newline is the file's end, not a line.
  const contentLen = srcLines.length - (srcLines[srcLines.length - 1] === '' ? 1 : 0);
  if (lastToken || srcLines.some((l) => l.trim() !== '')) {
    const rows = blankRowLines(srcLines, prevEnd + 1, contentLen);
    if (rows.length && (!lastToken || closesItself(lastToken))) {
      rowsEnd = rows.length;
      pushRows(rows);
    }
  } else if (contentLen >= 2) {
    rowsEnd = contentLen;
    pushRows(blankRowLines(srcLines, 1, contentLen));
  }
  return { blocks, lineCount: mdText.split('\n').length, rowsBefore, rowsEnd };
}

module.exports = { buildBlockMap, continuationPlan, listLooseIgnoringContinuations };
