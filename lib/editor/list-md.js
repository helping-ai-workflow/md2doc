'use strict';
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./inline-md.js'));
  } else {
    root.md2docListMd = factory(root.md2docInlineMd);
  }
})(typeof self !== 'undefined' ? self : this, function (inlineMd) {

  // list-md.js — list DOM -> minimal-form markdown (Phase-3 Task 3).
  //
  // ── Renderer finding (verified against lib/md2doc.js BEFORE writing
  //    serializeList below — required by the task brief) ─────────────────
  // lib/md2doc.js does NOT override renderer.list — only renderer.listitem,
  // and that override (~line 638) is text-collection-only (appendSectionText)
  // then delegates to marked's own baseListitem. So the actual list HTML
  // shape below is marked's stock output (verified directly against
  // marked.parse() with the same { gfm: true, breaks: false } options
  // md2doc.js sets at ~line 703):
  //
  //   TIGHT (no blank line between source items):
  //     <ul>\n<li>item two<ul>\n<li>nested a</li>\n...</ul>\n</li>\n...</ul>
  //   A nested <ul>/<ol> is a trailing CHILD of the parent <li>, placed
  //   AFTER that <li>'s own text/inline nodes — never a sibling of <li>
  //   inside the outer list, and never wrapped in another <li>.
  //
  //   LOOSE (blank line between source items):
  //     <li><p>item one</p>\n</li>
  //     <li><p>item two</p>\n<ul>\n<li>nested a</li>\n</ul>\n</li>
  //   marked wraps EACH item's own text in a <p>; a nested list (if any)
  //   still comes after that <p>, still inside the same <li>.
  //
  //   TASK LIST: <li><input disabled type="checkbox"> todo</li> — the
  //   checkbox is a plain, unhandled element as far as inline-md.js's
  //   walkChildren() is concerned, so passing it through already reports
  //   'INPUT' via that function's default unsupported-name branch — no
  //   special-case needed here.
  //
  //   Both shapes also carry INSIGNIFICANT whitespace-only text nodes
  //   (bare "\n") between a closing </p> or </ul> tag and the enclosing
  //   closing </li> tag — an artifact of marked's own pretty-printed HTML
  //   once it round-trips through a real DOM parser (innerHTML/DOMParser).
  //   These are dropped before classifying an item's content (see
  //   isBlankText() below) — keeping them would (a) miscount a loose
  //   item's content node as 2 nodes instead of 1 (P + trailing "\n"),
  //   breaking the loose-item detection, and (b) leak a literal "\n" into
  //   the emitted line via inline-md's escapeText(), which does not treat
  //   "\n" specially, splitting one list-item line into two physical
  //   lines — a direct violation of the gate's one-line-per-item
  //   contract. Dropping them loses no real content: they carry no
  //   visible text. A stray NON-blank text node in either position (some
  //   other DOM-construction path, not marked's own output) is a
  //   different case — see "stray text" note below — and is flagged
  //   unsupported rather than silently dropped or silently kept.
  //
  // ── Loose-list decision (task brief requires this be documented) ──────
  // Loose (<p>-wrapped) items are reported UNSUPPORTED ('P') rather than
  // serialized faithfully as blank-line-separated markdown. Reasoning:
  //   1. Faithful round-trip needs a blank line between EVERY item at
  //      the loose list's level, while nested tight sub-lists at deeper
  //      indents must NOT get blank lines — the emission rule ("no blank
  //      lines inside the emitted block UNLESS loose-list support
  //      requires them") already flags this as the risky path.
  //   2. The gate-compat contract (see test/gate-compat.test.js's sibling
  //      table-md.js invariants, and this task's own list gate-compat
  //      cases) is line-based: every list line matches
  //      /^ *(-|\d+\.) / (indent is ancestor-marker-width accumulated, see
  //      "INDENT" note below — not a fixed multiple of 2), and no test
  //      elsewhere in this codebase tolerates a blank line inside a
  //      structural emission.
  //   3. Degrade-never-lose is the established pattern in inline-md.js
  //      (SPAN with attributes, non-single-text-node citation anchors)
  //      and table-md.js (CODE span containing '|'): when a DOM shape
  //      cannot be represented losslessly under the emission contract,
  //      flag it unsupported and let the caller fall back to raw-edit
  //      instead of emitting best-effort-but-corrupting markdown.
  // The item's own text is still serialized (best-effort, for debugging/
  // visibility) even when flagged 'P' — same as table-md.js still returns
  // `md` alongside a non-empty `unsupported` array. Callers must check
  // `unsupported.length === 0` before trusting `md`, exactly as with
  // inline-md.js / table-md.js.
  //
  // ── Emission form ───────────────────────────────────────────────────
  // UL item: '- <inline>'; OL item: '<n>. <inline>' with n renumbered
  // 1..n regardless of any source `start` attribute (a WYSIWYG editor
  // must renumber after item insert/delete/reorder, so preserving a
  // stale `start` would be actively wrong).
  //
  // INDENT (controller ruling, supersedes a fixed "2-space per depth"):
  // a nested list's indent is the ACCUMULATED WIDTH of every ancestor
  // item's own emitted marker, not a flat '  '.repeat(depth). A '- '
  // marker is 2 columns; '1. ' is 3; '10. ' is 4 — CommonMark (and
  // marked's own lexer) only keeps a sub-list attached to its parent
  // list_item when the sub-list's indent is AT LEAST the parent marker's
  // width. Verified directly against marked.lexer(): 2-space indent under
  // an OL item (marker '1. ', 3 columns) de-nests on re-parse — the
  // nested list comes back as a SEPARATE top-level list token, and two
  // sibling OL items whose nested lists both mis-indent this way collapse
  // into one merged list on re-lex. 3-space (or more) indent under that
  // same '1. ' item keeps the nested list correctly attached as a child
  // of item.tokens. See serializeListNode()'s `indentPrefix` parameter
  // below and test/list-md.test.js's round-trip cases (ol>li>ul, ol>li>ol,
  // 3-deep mixed, and the two-digit '10. '-width case).
  //
  // Nested lists are emitted as additional lines AFTER their parent
  // item's own line. No trailing whitespace on any line (each line is
  // explicitly trimmed of trailing space/tab); no leading whitespace
  // either beyond the accumulated indent — a dropped unsupported leading
  // element (e.g. a task-list checkbox <input>, which inline-md.js's
  // walkChildren() already flags via its default unhandled-element
  // branch without emitting anything for it) would otherwise leave a
  // stray double space between the marker and the item's remaining text;
  // itemMd's own leading whitespace is trimmed for exactly this reason.
  //
  // Constrained (same as inline-md.js / table-md.js, and for the same
  // reason — the node test drives this with the hand-rolled element stub
  // from test/inline-md.test.js / test/table-md.test.js) to childNodes /
  // nodeType / nodeName / textContent / getAttribute — NO
  // querySelector/querySelectorAll.

  function allChildNodes(node) {
    const out = [];
    for (let i = 0; i < node.childNodes.length; i++) out.push(node.childNodes[i]);
    return out;
  }

  // Matches ONLY the marked-pretty-print whitespace artifact (a text node
  // that is pure whitespace AND contains a newline) — never a bare space
  // (or run of spaces) with no newline, which is meaningful inline
  // spacing a real contenteditable DOM can legitimately place directly
  // between two inline nodes inside a tight <li> (no <p> wrapper). See
  // header note above: the artifact marked actually emits is always
  // exactly "\n", never a plain " ".
  function isBlankText(node) {
    return node.nodeType === 3 && /\n/.test(node.textContent) && /^\s*$/.test(node.textContent);
  }

  // One of the artifacts above: a line end beside a block, or at either end. Between
  // two inline nodes (`![x](a.png)`, a new line, `![y](a.png)`) it is the author's.
  const BLOCK_NODE = /^(P|UL|OL|DIV|PRE|TABLE|BLOCKQUOTE|H[1-6]|HR|DETAILS|INPUT)$/;
  function dropLineEnds(nodes) {
    const beside = (n) => !!n && (n.nodeType !== 1 || !BLOCK_NODE.test(n.nodeName));
    return nodes.filter((c, i) => !isBlankText(c) || (beside(nodes[i - 1]) && beside(nodes[i + 1])));
  }
  // The lines of an item's text without the indent each has. What a tag or a picture's
  // address goes on with keeps its own: it is part of how that is written.
  const OPEN_PART = /(?:<[a-zA-Z][^<>]*|!\[[^\]]*\]\([^()]*)$/;
  function unindented(text) {
    let above = '';
    return text.split('\n').map((l) => {
      const own = OPEN_PART.test(above) ? l : l.replace(/^[ \t]+/, '');
      above += own + '\n';
      return own;
    });
  }

  function isListNode(node) {
    return node.nodeType === 1 && (node.nodeName === 'UL' || node.nodeName === 'OL');
  }

  // Serializes one UL/OL node (and everything nested under it) at the
  // given accumulated indent prefix (a literal string of spaces — the
  // sum of every ancestor item's own marker width, see header "INDENT"
  // note). Returns an array of already-trimmed, already-indented
  // physical lines. Mutates `unsupported` and `unsupportedByLi` in place
  // (same aggregation pattern as table-md.js's serializeRow).
  function serializeListNode(listEl, indentPrefix, unsupported, unsupportedByLi) {
    const ordered = listEl.nodeName === 'OL';
    const lines = [];
    let n = 1;

    allChildNodes(listEl).forEach((kid) => {
      if (kid.nodeType === 3) {
        // A stray text node directly under UL/OL (i.e. NOT inside an <li>)
        // is either marked's own insignificant "\n" pretty-print artifact
        // (dropped, see header) or genuine stray content from some other
        // DOM-construction path — the latter can't be represented as a
        // list line at all, so it is flagged rather than silently eaten.
        if (!isBlankText(kid)) unsupported.push('TEXT');
        return;
      }
      if (kid.nodeType !== 1) return; // any other exotic node type: ignore
      if (kid.nodeName !== 'LI') {
        unsupported.push(kid.nodeName);
        return;
      }

      let checkAttr = null; // non-null once a .ed-li-check span is seen
      const nestedLists = [];
      const contentNodes = [];

      // classifyLiChild: the per-child classify body, extracted so it can be
      // shared between the direct <li> children loop and the .ed-li-text
      // unwrap below — avoids duplicating isListNode/isBlankText branches.
      const classifyLiChild = (c) => {
        if (isListNode(c)) {
          nestedLists.push(c);
        } else if (isBlankText(c)) {
          // dropped: insignificant whitespace-only artifact, see header
        } else {
          contentNodes.push(c);
        }
      };

      allChildNodes(kid).forEach((c) => {
        if (c.nodeType === 1 && c.nodeName === 'SPAN' && c.getAttribute('class') === 'ed-li-check') {
          // Task 4 DOM shape: checkbox state lives on data-checked; consume
          // the span here so it never reaches inline-md as unsupported content.
          checkAttr = c.getAttribute('data-checked') === '1';
        } else if (c.nodeType === 1 && c.nodeName === 'DIV' && c.getAttribute('class') === 'ed-li-text') {
          // Task 4 DOM shape: inline content is wrapped in a .ed-li-text div.
          // Unwrap by splicing its children into the SAME contentNodes list —
          // NOT a separate variable — so the loose-item detection below
          // (contentNodes.length === 1 && P) still fires correctly for a
          // .ed-li-text that contains a single <p> (RULING F-M).
          allChildNodes(c).forEach(classifyLiChild);
        } else {
          // Pre-Task-4 bare shape (tight/loose marked output, or plain li('text')
          // fixtures) — unchanged behaviour, additive branch only.
          classifyLiChild(c);
        }
      });

      let inlineChildNodes = contentNodes;
      if (contentNodes.length === 1 && contentNodes[0].nodeType === 1 && contentNodes[0].nodeName === 'P') {
        unsupported.push('P'); // loose list item — see header decision
        inlineChildNodes = allChildNodes(contentNodes[0]);
      }

      const { md: rawItemMd, unsupported: innerUnsupported } =
        inlineMd.serializeInline({ childNodes: inlineChildNodes });

      // Per-li attribution: record inline-serializer unsupported names keyed by
      // this li's data-block-id (may be null for provisional lis that have not
      // been assigned a blockId yet).
      if (innerUnsupported.length > 0) {
        unsupportedByLi.push({
          blockId: kid.getAttribute('data-block-id'),
          names: innerUnsupported.slice(),
        });
      }
      innerUnsupported.forEach((u) => unsupported.push(u));

      // strip leading whitespace left behind by a dropped leading element
      // (e.g. a checkbox <input>) — see header note.
      // v3.13.1 T2 (F-1): text that begins with a block marker is escaped,
      // or the item's own text would re-lex as a nested heading/list/quote.
      const itemMd = inlineMd.escapeBlockStarts(rawItemMd.replace(/^[ \t]+/, ''));

      // Two-part marker: bullet (ordered ordinal or plain '- ') and an
      // optional checkbox prefix. The two parts are independent so that
      // an ordered task list ('1. [ ] todo') gets BOTH — the brief's
      // single-expression marker silently deletes checkbox on ordered
      // task lists (RULING F-N).
      const bullet = ordered ? (n + '. ') : '- ';
      const marker = checkAttr === null ? bullet : bullet + (checkAttr ? '[x] ' : '[ ] ');
      n++;
      lines.push((indentPrefix + marker + itemMd).replace(/[ \t]+$/, ''));

      // childIndentPrefix derives from BULLET.length, NOT marker.length. The
      // '[ ] ' checkbox is a GFM construct parsed out of the item's CONTENT,
      // not part of the CommonMark list marker, so a child's content column
      // is where the BULLET ends: a '- [ ] ' item is still a 2-column parent
      // and '1. [ ] ' a 3-column one. Measured against this repo's marked,
      // the child-indent acceptance windows are '- ' 2..5, '1. ' 3..6,
      // '10. ' 4..7, '- [ ] ' 2..5, '1. [ ] ' 3..6 — so the old
      // marker.length (6 under '- [ ] ') fell outside the window and marked
      // absorbed the child into the parent item as literal text, whose
      // remaining 4-space indent then reads as an indented CODE BLOCK. That
      // was silent data corruption on a single commit, not a formatting nit.
      // (An earlier revision of spec §3.4 said '- [ ] ' was 6 columns; it was
      // wrong and now carries an errata table. See test case 27.)
      const childIndentPrefix = indentPrefix + new Array(bullet.length + 1).join(' ');
      nestedLists.forEach((nl) => {
        serializeListNode(nl, childIndentPrefix, unsupported, unsupportedByLi).forEach((l) => lines.push(l));
      });
    });

    return lines;
  }

  function serializeList(listEl) {
    const unsupported = [];
    const unsupportedByLi = [];
    const lines = serializeListNode(listEl, '', unsupported, unsupportedByLi);
    return { md: lines.join('\n'), unsupported, unsupportedByLi };
  }

  // ── S1: flat block serializer ─────────────────────────────────────
  // Additive: serializeList() above is untouched and keeps every one of its
  // callers and tests. serializeBlocks() walks a LINEAR run of
  // `.ed-block[data-block-type="li"]` elements instead of a DOM tree, which
  // is the shape Task 3's flat renderer emits (no nested <ul>/<li> at all).
  //
  // Each blockEl must carry data-block-type="li", data-list-type="ul"|"ol",
  // data-task="0"|"1", data-indent="K" and data-block-id, and contain one
  // .ed-li-text; optionally one .ed-li-check[data-checked] and one
  // .ed-li-marker (plus, from Task 4, .ed-handle / .ed-insert gutter chrome).
  //
  // INDENT: nesting depth is a data attribute now, but the emitted indent
  // must still be the ACCUMULATED WIDTH of every ancestor item's own BULLET
  // ('- ' 2, '1. ' 3, '10. ' 4) — a flat "two spaces per level" de-nests on
  // re-parse. See the module header's INDENT ruling; `open[].reach` below is that
  // stack, rebuilt as the run is walked.
  //
  // The task checkbox is NOT part of that width. '[ ] ' is a GFM construct
  // parsed out of the item's CONTENT, not part of the CommonMark list
  // marker, so a child's content column is where the BULLET ends — a
  // '- [ ] ' parent is still a 2-column parent, and '1. [ ] ' a 3-column
  // one. (An earlier revision of spec §3.4 said '- [ ] ' was 6 columns; that
  // was wrong and the spec now carries an errata table. Measured against
  // this repo's own marked.lexer, the child-indent windows are: '- ' 2..5,
  // '1. ' 3..6, '10. ' 4..7, '- [ ] ' 2..5, '1. [ ] ' 3..6. Emitting 6 under
  // '- [ ] ' lands outside the window: marked absorbs the child into the
  // parent item as literal text and the nested list is DESTROYED on commit.
  // test/list-md.test.js case 23 round-trips both task shapes.)
  //
  // A BLOCK MAY OWN A CONTIGUOUS RANGE OF LINES. `lines` and `lineMeta` are
  // pushed in lockstep — one lineMeta entry per emitted line, so
  // `lineMeta.length === md.split('\n').length` always — and consecutive
  // entries may share a blockId when an item is hard-wrapped. A caller maps a
  // block to the INDEX RANGE of the entries bearing its id; assuming one line
  // per block is what let the per-li degrade path address a different item's
  // line. See the continuation-column note in the emission below.
  //
  // RUN (spec §3.8): the rules and their bookkeeping are planRuns()'s, below
  // (v3.17.3 moved them there so a run's marker style is known before its
  // first item is written).
  //
  // Same DOM-API constraint as the rest of this module, plus
  // `classList.contains` (state classes are token-matched, never compared as
  // whole strings: at runtime .ed-li-text also carries ed-wys-armed).
  const LI_CHROME = ['ed-handle', 'ed-insert', 'ed-li-marker', 'ed-li-check', 'ed-li-text'];

  function hasClass(node, name) {
    return !!(node && node.nodeType === 1 && node.classList && node.classList.contains(name));
  }

  // blockEls may be a real NodeList (browser run scan) or a plain Array
  // (node stubs) — index it manually rather than relying on Array methods.
  function toArray(listLike) {
    const out = [];
    for (let i = 0; i < listLike.length; i++) out.push(listLike[i]);
    return out;
  }

  function firstChildWithClass(el, name) {
    const kids = allChildNodes(el);
    for (let i = 0; i < kids.length; i++) {
      if (hasClass(kids[i], name)) return kids[i];
    }
    return null;
  }

  // Deliberately NOT isBlankText(): that one requires a newline, because a
  // bare ' ' text node BETWEEN INLINE NODES inside a tight <li> is meaningful
  // spacing that serializeList must keep (test 4: '- a **bold** <br>line
  // two'). Here we are looking at the direct children of a flat .ed-block,
  // where the only text nodes are the template's own inter-element
  // whitespace — which may be a single space with no newline. Widening
  // isBlankText itself would regress serializeList, so the widening is
  // scoped to this walk instead.
  function isBlankBlockText(node) {
    return node.nodeType === 3 && /^\s*$/.test(node.textContent || '');
  }

  // ── v3.18.0: a continuation paragraph (design §2–§4, PR-1) ──────────────
  // An item's second and later paragraphs are drawn as their own blocks:
  // `.ed-block[data-block-type="paragraph"][data-list-para="1"]` with
  // data-indent = the parent item's depth + 1. It is recognised by the
  // data-list-para attribute alone, and BEFORE rule (c)'s non-li test below,
  // so it is written inside the list instead of ending it. A depth transient
  // (client.js, no data-block-id yet) carries the same attribute.
  function isHeld(blockEl) { return blockEl.getAttribute('data-held') === '1'; }
  function isListPara(blockEl) {
    return !!blockEl && blockEl.getAttribute('data-list-para') === '1';
  }

  // The continuation's content as paragraphs of lines, NOT yet indented.
  // Its surface is one <p> (a committed continuation) or several (a depth
  // transient one Enter split); each <p> is one markdown paragraph, written
  // with a blank line between them. Inside a <p> every line loses its own
  // leading / trailing whitespace (the column is ours to state, as for an
  // item's continuation lines) and an empty line is dropped: a blank line
  // there would end the paragraph. A U+200B-only surface (a skeleton) is
  // empty. Anything that is not a <p> or gutter chrome is flagged, never
  // swallowed.
  const LIST_PARA_CHROME = ['ed-handle', 'ed-insert'];
  function listParaContent(blockEl) {
    const paras = [];
    const unsupported = [];
    allChildNodes(blockEl).forEach((kid) => {
      if (kid.nodeType === 3) {
        if (!isBlankBlockText(kid)) unsupported.push('TEXT');
        return;
      }
      if (kid.nodeType !== 1) return;
      for (let i = 0; i < LIST_PARA_CHROME.length; i++) {
        if (hasClass(kid, LIST_PARA_CHROME[i])) return;
      }
      if (kid.nodeName !== 'P') { unsupported.push(kid.nodeName); return; }
      const inlineKids = dropLineEnds(allChildNodes(kid));
      const res = inlineMd.serializeInline({ childNodes: inlineKids });
      res.unsupported.forEach((u) => unsupported.push(u));
      let md = res.md;
      if (SETEXT_ESCAPE_RE.test(md)) md = '';
      const trim = (text) => unindented(text).map((l) => l.replace(/[ \t]+$/, ''))
        .filter((l) => l !== '');
      // Trimmed BEFORE the escape too: escapeBlockStarts() only looks past up
      // to three leading spaces, and the line's own lead is dropped anyway.
      const own = trim(inlineMd.escapeBlockStarts(trim(md).join('\n')));
      if (own.length) paras.push(own);
    });
    return { paras: paras, unsupported: unsupported };
  }

  // One source line's leading whitespace + every list marker standing on it,
  // split away from the content that follows. A same-line nest ('- 1. b')
  // carries one marker per level, so the walk repeats until it stops matching;
  // the GFM task checkbox is stepped over as part of its own marker because
  // physically it stands between that marker and the next one.
  //
  // `prefix` is what §3.4's colDelta measures the OLD side against, so it comes
  // back as literal text rather than a count — a caller that finds a TAB in it
  // knows the column arithmetic is not exact and can decline.
  // Five spaces or more after a marker are one, and an indented line of code.
  const SRC_MARKER_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])( (?= {4,}\S)|[ \t]+)(?:\[[ xX]\][ \t]+)?/;
  // `style` is the LAST marker's bullet character or ordinal delimiter ('-',
  // '*', '+', '.', ')') — the item's own, on a same-line nest — or null.
  function splitSourceMarkers(line) {
    const text = typeof line === 'string' ? line : '';
    let at = 0;
    let style = null;
    for (;;) {
      const m = SRC_MARKER_RE.exec(text.slice(at));
      if (!m) break;
      at += m[0].length;
      style = m[2].charAt(m[2].length - 1);
    }
    return { prefix: text.slice(0, at), content: text.slice(at), style: style };
  }

  // ── v3.17.3 A9 (R5): a run is written with ITS OWN marker ───────────────
  // A bullet list may use '-', '*' or '+', an ordered one '.' or ')', and
  // CommonMark starts a NEW list at a change of either. Writing the canonical
  // '- ' / 'n. ' for every item turned `* a\n* b` into `- a\n- bX` on an edit
  // to b — a in the same commit — which rewrote lines nobody touched (README
  // promises only touched lines change).
  //
  // So every run (the RUN rule below: one list at one depth, as marked sees
  // it — `- a` and `* c` side by side are two lists, data-list-start keeps
  // them apart) is written with one style, chosen by its items' SOURCE
  // markers in three tiers, the first tier with any vote deciding (within a
  // tier the majority, ties going to the earliest):
  //   1. the run's own CARRIED items (opts.carryOver: bytes replayed, so the
  //      marker on their first line is the list's own);
  //   2. its re-serialised items, by what opts.sourceMarker(blockEl) answers
  //      (client.js reads it off the file — the edited item, say);
  //   3. items opts.foreign(blockEl) names — moved in from another list by
  //      the gesture (client.js's moveSpanAcrossLists()). Their old marker is
  //      another list's, so it counts only for a run made of nothing else (a
  //      list moved whole keeps its style); otherwise a moved item takes the
  //      run's. Without the tiers a `* moved` dropped into `- alpha` won the
  //      1:1 tie and rewrote the untouched item (review I1, measured).
  // An item with no source at all (one Enter just made) votes for nothing and
  // takes the run's style; a run where no item has one is written
  // canonically. A style the run's type cannot carry (a '*' source on an item
  // converted to ordered) is not a vote.
  const UL_STYLES = '-*+';
  const OL_STYLES = '.)';
  function styleFits(style, listType) {
    return typeof style === 'string' && style.length === 1 &&
      (listType === 'ol' ? OL_STYLES : UL_STYLES).indexOf(style) !== -1;
  }

  // The run bookkeeping, done once ahead of the emission so a run's style is
  // known before its first item is written (that item may be the one being
  // re-serialised, with no source of its own). Returns, per block, null (not
  // a li) or { run, ordinal }. `firstOrdinal` is the number the FIRST run
  // starts at (default 1; client.js's convert passes the number a joined list
  // continues from, v3.17.3 A7) — every later run restarts at 1.
  //
  // RUN (spec §3.8): a run breaks at a shallower li, at a same-depth li whose
  // data-list-type differs, or at a non-li block. Deeper items never break
  // the run they are nested under. Every run's ordinal restarts at 1 — hence
  // `counters`, indexed by depth, with everything deeper than the current
  // depth cleared whenever the walk comes back up.
  //
  // Rule (b) compares against the last block seen AT THAT DEPTH (`types`),
  // NOT against the immediately previous block: with a deeper item sitting
  // between two same-depth blocks, comparing against `prev` makes the
  // list-type change invisible and the ordinal never restarts. The md then
  // re-lexes as <ol start="3">, §3.8 discards `start`, and the next commit
  // renumbers to '1.' — the document oscillates between two states forever.
  //
  // Rule (d) is the fourth reset, and rules (a)-(c) cannot derive it:
  // '  1. x' followed by '  1) y' is TWO nested list tokens (a delimiter
  // change starts a new list) at the SAME depth with the SAME type, so
  // without this the second list is renumbered as a continuation of the
  // first ('2. y') and a commit rewrites a list the user never touched.
  // lib/md2doc.js stamps the attribute; only the renderer still knows
  // where marked's token boundaries were.
  //
  // v3.18.0 (design §4): a CONTINUATION PARAGRAPH at depth k (isListPara()) is
  // a run boundary at depth k and deeper, and transparent to the shallower
  // runs: it is part of its parent item (depth k-1), so the parent's own run
  // goes on after it, while an li after it at depth k opens a new run. An
  // ordered list below it therefore restarts at 1 (PR-5), which is also what
  // marked does with the two list tokens either side of the paragraph.
  // `ghost(i)` (serializeBlocks()'s) names a continuation that writes nothing
  // (an empty one); it is skipped as if absent, so the ordinals match the bytes.
  function olStartOf(blockEl) {
    const v = blockEl.getAttribute('data-ol-start');
    return v !== null && /^\d{1,9}$/.test(v) ? Number(v) : null;
  }
  function planRuns(els, firstOrdinal, ghost) {
    const plan = [];
    const counters = [];
    const types = [];
    const runAt = [];
    let nextRun = 0;
    let prev = null;
    let first = true;
    const given = Number(firstOrdinal) >= 1;
    const startAt = given ? Math.floor(Number(firstOrdinal)) : 1;
    els.forEach((blockEl, i) => {
      if (isListPara(blockEl)) {
        plan.push(null);
        if (ghost && ghost(i)) return;
        const k = Number(blockEl.getAttribute('data-indent')) || 0;
        for (let d = Math.max(counters.length, types.length) - 1; d >= k; d--) {
          counters[d] = 0;
          types[d] = undefined;
        }
        prev = { indent: k };
        // An orphan at the head of a span (k 0) ended the list above it, so
        // the list after it starts at 1, not at firstOrdinal (T2 review M4).
        first = false;
        return;
      }
      if (blockEl.getAttribute('data-block-type') !== 'li') { plan.push(null); return; }
      const indent = Number(blockEl.getAttribute('data-indent')) || 0;
      const listType = blockEl.getAttribute('data-list-type') === 'ol' ? 'ol' : 'ul';
      const isListStart = blockEl.getAttribute('data-list-start') === '1';
      // Going DEEPER opens a brand-new run at that depth (even when the type
      // matches); a list-type change against the last block AT THIS DEPTH
      // closes that run and opens another; coming back UP leaves this depth's
      // run open (deeper items did not break it) but clears every deeper
      // depth so the next descent restarts at 1.
      if (isListStart || !prev || indent > prev.indent || types[indent] !== listType) {
        // v3.18.6 B2: a run that opens on an item carrying its list's own
        // start number (`3. c`, lib/md2doc.js) counts from it, unless the
        // caller gave the number a joined list continues from.
        const own = listType === 'ol' ? olStartOf(blockEl) : null;
        counters[indent] = first && given ? startAt - 1 : own !== null ? own - 1 : first ? startAt - 1 : 0;
        runAt[indent] = nextRun++;
      }
      first = false;
      for (let k = counters.length - 1; k > indent; k--) {
        counters[k] = 0;
        types[k] = undefined;
      }
      types[indent] = listType;
      counters[indent] = (counters[indent] || 0) + 1;
      plan.push({ run: runAt[indent], ordinal: counters[indent] });
      prev = { indent: indent };
    });
    return plan;
  }

  function spaces(n) {
    return n > 0 ? new Array(n + 1).join(' ') : '';
  }

  // ── The setext-underline hazard on an EMPTY bulleted item ───────────────
  // An empty item is emitted as a BARE marker ('-', no trailing space): '- '
  // lexes as a PARAGRAPH, which is why lib/editor/client.js's
  // BLOCK_SKELETONS.list is a bare marker too, and that reasoning is not being
  // undone here. But CommonMark gives that same bare '-' a SECOND reading, and
  // which one wins is decided by the line ABOVE it: an EMPTY list item may not
  // interrupt a paragraph, and a line consisting of nothing but '-' standing
  // at an open paragraph's own content column is a SETEXT H2 UNDERLINE.
  //
  // That is exactly the line an indent produces. `- beta` + Enter + Tab wrote
  //
  //     - alpha
  //     - beta
  //       -
  //
  // and marked (14.1.4) reads it back as `<li><h2>beta</h2></li>`: the new
  // item is gone and the parent's text has been re-typed as a heading. Two
  // ordinary keystrokes, silent content destruction, measured on 2.11.0.
  //
  // The hazard is POSITIONAL, not a property of the marker. It exists only
  // where the previously emitted line is a paragraph at this line's own
  // column, which inside a run means precisely "this item is the FIRST item of
  // a deeper nesting" (`prev.indent < indent`) — the parent's own text (or its
  // lazy continuation) is then the line immediately above, and a child's
  // marker column IS the parent's content column by construction. An empty
  // item that follows a SAME-level sibling is safe (the line above is a marker
  // line, so '-' can only be another marker there), and so is one whose
  // predecessor is deeper.
  //
  // Every other shape is left byte-identical:
  //   * ordered — '1.' is not a run of dashes, so it is not a setext underline;
  //   * task    — a content-free task item never emits a marker line at all
  //               (it becomes `pending`, a same-line prefix), which is what the
  //               `head === indentPrefix + marker` test below detects —
  //               except over its own continuation paragraph (v3.18.0,
  //               `paraBelow`), where it is written `- [ ] ` + U+200B;
  //   * non-empty items, and every empty item at top level but the FIRST one a
  //     call emits when the caller says the line above it may be an open
  //     paragraph (v3.17.12 R5, opts.textAbove) — that first item is escaped
  //     at any depth and of either list type.
  //
  // The escape is a U+200B ZERO WIDTH SPACE: real, non-whitespace content to
  // the block lexer (so the line is a list item, not an underline) and nothing
  // at all to a reader. It is the same trade-off client.js already documents
  // for BLOCK_SKELETONS.paragraph. It never becomes part of the user's text:
  // lib/md2doc.js's edit-mode list renderer renders a U+200B-only item as an
  // EMPTY surface, so the next keystroke lands in an empty item, and the
  // itemMd normalisation above takes the character back off on the way out.
  const SETEXT_ESCAPE = '\u200b';
  const SETEXT_ESCAPE_RE = /^\u200b+$/;
  // v3.17.12 R5: the same hazard one level up. The FIRST item a call emits,
  // when the caller says the source line above it is not blank
  // (opts.textAbove): under a paragraph, a bare `-` is a setext underline
  // (`Text\n-\n- a` made `Text` an H2; measured on 171d432, Enter at the start
  // of `a`), and an empty `1.` cannot interrupt a paragraph at all, so it
  // became the paragraph's text. Ordered items get the escape here too. The
  // caller cannot always tell a paragraph from a heading above, so a heading
  // gets an escape it does not need — harmless, both ends strip it.
  function escapeSetextHazard(firstOwnLine, ctx) {
    if (firstOwnLine !== '') return firstOwnLine;
    // v3.18.0 (T2 review I1): an empty item whose next block is its own
    // continuation paragraph. A bare `-` / `1.` starts the item with a blank
    // line, and such an item ends at the next blank line — the one before P —
    // so P would leave the list (marked: `-\n\n  P` gives <li></li><p>P</p>,
    // and the item's children move up a level). Ordered too. An empty TASK
    // item keeps P inside, but marked's item then has no head token (its
    // tokens start with the blank), so the next load could not split it
    // (design §2.1) — it gets the escape as well (and no `pending` prefix,
    // see the emission). `- ` + U+200B keeps a head; the item serializer
    // strips it on the way back.
    if (ctx.paraBelow || ctx.childBelow) return SETEXT_ESCAPE;
    if (ctx.isTask) return firstOwnLine;
    // Set in past its parent's text (`- a`, four spaces, `-`): marked takes a `-` there,
    // any number of lines below that text, for its underline.
    if (ctx.setIn && ctx.listType === 'ul') return SETEXT_ESCAPE;
    // A `pending` task prefix has already been joined onto `head`, so the line
    // is not a bare run of dashes and needs nothing.
    if (ctx.head !== ctx.indentPrefix + ctx.marker) return firstOwnLine;
    if (!ctx.prev) return ctx.textAbove ? SETEXT_ESCAPE : firstOwnLine;
    // v3.18.0: right after a continuation paragraph at depth k with no blank
    // line between, the line above IS a paragraph, and an empty item at its
    // column or deeper is unsafe: a bare `-` underlines it (`  P\n  -` and
    // `  P\n    -` both make P an H2, marked measured), and an empty `1.` may
    // not interrupt it (CommonMark: "P 1."). marked usually lets `1.` through,
    // but not when a `-` at column 0 follows (`  P\n  1.\n- b` made `1.` P's
    // text, found by the T2 review's fuzzer; review M6), so ordered items are
    // escaped too. A shallower empty item (column 0 under a depth-1 P) starts
    // a new sibling item, in marked and CommonMark alike.
    if (ctx.prev.cont) return !ctx.blankAbove && ctx.indent >= ctx.prev.indent ? SETEXT_ESCAPE : firstOwnLine;
    if (ctx.indent <= ctx.prev.indent) return firstOwnLine;
    // Right below a quote or a table the item above holds, an empty `1.` is more
    // of that (marked reads it as an item below the item's own text).
    if (ctx.listType !== 'ul' && !ctx.prev.holdsMore) return firstOwnLine;
    return SETEXT_ESCAPE;
  }

  // Do an item's lines end in an html block? One runs to the next empty line, so
  // an item written right below, inside this one, would be more of it.
  function endsInHtml(first, rest) {
    const all = [first].concat(rest.map(String));
    let from = all.length;
    while (from > 0 && all[from - 1].trim() !== '') from--;
    return !/^\s*(`{3,}|~{3,})\s*$/.test(all[all.length - 1]) && all.slice(from).some((l) => /^\s*<[a-z/!?]/i.test(l));
  }

  // ── How an item is written in the file: its marker as the author wrote it ──
  // `lead` (what stands before the marker), `mark` (`-`, `10.`), `pad` (the space
  // behind it) and `box` (`[x] `) are kept through every write. Only what a change
  // of level or of a number's width asks for is worked out anew, and what hangs under
  // the item then moves by exactly that much.
  //
  // Columns are counted the way marked does (lib/md2doc.js reads the file with it): a
  // tab is 4, right behind a top-level marker 3; more than 4 are one, and code.
  function widthOf(ws) {
    let w = 0;
    for (const c of ws) w += c === '\t' ? 4 : 1;
    return w;
  }
  function padWidth(pad, top) {
    const own = /^\t*/.exec(pad)[0].length;
    const w = widthOf(pad) - (top ? own : 0);
    return w > 4 || w < 1 ? 1 : w;
  }
  const leadOf = (line) => /^[ \t]*/.exec(line)[0];

  // The marks at the head of a line, outermost first; `levels`: how many items share it.
  function marksOf(line, levels) {
    const marks = [];
    let at = 0;
    while (marks.length < levels) {
      const rest = line.slice(at);
      const m = SRC_MARKER_RE.exec(rest) || /^([ \t]*)([-*+]|\d{1,9}[.)])()$/.exec(rest);
      if (!m) break;
      const box = /\[[ xX]\][ \t]+$/.exec(m[0]);
      marks.push({ lead: m[1], mark: m[2], pad: m[3], box: box ? box[0] : '', end: at + m[0].length });
      at += m[0].length;
    }
    return marks;
  }
  // The item `rec` as the file has it, for serializeBlocks()'s `sourceOf`: its lines, its
  // depth and its parent there, its marker in parts, `head` (all of its first line before its
  // text), `col` (the column its content starts at) and `repeats` (`1.` below `1.`; null for the
  // first item of a list, where `repeatsBelow` says it of the item after it).
  // `lead` is null where another item's marker stands before it on the line. null: no marker.
  function sourceOf(lines, blocks, rec) {
    if (!rec || rec.type !== 'li' || rec.endLine < rec.startLine) return null;
    const at = blocks.indexOf(rec);
    let k = at - 1;
    let levels = 1;
    for (; k >= 0 && blocks[k].startLine === rec.startLine && blocks[k].endLine < rec.startLine; k--) levels++;
    const line = String(lines[rec.startLine - 1]);
    const marks = marksOf(line, levels);
    if (marks.length < levels) return null;
    const own = marks[levels - 1];
    let parent = null;
    let repeats = null;
    for (let i = at - 1; i >= 0 && (rec.indent || repeats === null) && (blocks[i].type === 'li' || blocks[i].listPara); i--) {
      const b = blocks[i];
      if (b.type !== 'li') { if (b.indent <= rec.indent && repeats === null) repeats = false; continue; }
      if (b.indent < rec.indent) { parent = String(b.id); break; }
      if (b.indent === rec.indent && repeats === null) {
        const m = b.endLine >= b.startLine && marksOf(String(lines[b.startLine - 1]), 1)[0];
        repeats = !!m && levels === 1 && m.mark === own.mark && /\d/.test(own.mark);
      }
    }
    // Beside a tab `[ ]` can be text (marked): the record says which it is.
    if (rec.task === false && own.box) { own.end -= own.box.length; own.box = ''; }
    return Object.assign(inParts(lines.slice(rec.startLine - 1, rec.endLine), line, marks, !rec.indent),
      { indent: rec.indent, parent: parent, repeats: repeats, repeatsBelow: repeats === null && numberBelow() === own.mark });
    function numberBelow() {
      let i = at + 1;
      while (i < blocks.length && (blocks[i].listPara || (blocks[i].type === 'li' && blocks[i].indent > rec.indent))) i++;
      const b = blocks[i];
      if (!b || b.type !== 'li' || b.indent !== rec.indent || b.endLine < b.startLine) return null;
      const m = marksOf(String(lines[b.startLine - 1]), 1)[0];
      return m && /\d/.test(m.mark) ? m.mark : null;
    }
  }
  function inParts(own, line, marks, top) {
    const last = marks[marks.length - 1];
    if (!last) return null;
    const text = line.slice(last.end);
    let col = 0;
    marks.forEach((m) => { col += widthOf(m.lead) + m.mark.length + (m === last && !text.trim() ? 1 : padWidth(m.pad, top || marks.length > 1)); });
    return { lines: own, indent: null, parent: null, lead: marks.length > 1 ? null : last.lead, mark: last.mark, pad: last.pad,
      box: last.box, text: text, head: line.slice(0, last.end), col: col, repeats: null };
  }

  // The lines of a list from elsewhere (`pasted`: nothing left of its items but markers), put
  // right below the item `src` (sourceOf()): at its depth, with its marker and the spaces
  // behind it, counted on from its number. A list of the other kind keeps its own markers.
  function writtenBelow(pasted, src) {
    if (!src || pasted.some((l) => /^ *\t/.test(l))) return pasted;
    const top = !src.indent;
    const lead = src.lead === null ? spaces(src.col - src.mark.length - padWidth(src.pad || ' ', false)) : src.lead;
    const isNumber = /\d/.test(src.mark);
    let number = isNumber ? parseInt(src.mark, 10) : 0;
    let grown = 0;
    return pasted.map((line) => {
      if (!line.trim()) return '';
      const m = leadOf(line) ? null : marksOf(line, 1)[0];
      if (!m) return lead + spaces(Math.max(0, leadOf(line).length + grown)) + line.trimStart();
      const alike = /\d/.test(m.mark) === isNumber;
      if (alike && isNumber && !src.repeats && !src.repeatsBelow) number++;
      const mark = !alike ? m.mark : isNumber ? number + src.mark.slice(-1) : src.mark;
      const pad = alike && src.pad ? src.pad : m.pad;
      grown = mark.length + padWidth(pad || ' ', top) - m.mark.length - padWidth(m.pad || ' ', true);
      return (lead + mark + pad + line.slice(m.mark.length + m.pad.length)).trimEnd();
    });
  }

  // A line that hangs under an item, moved along with it: `move` is { lead, col } of the
  // item before and `to` after. What it holds past the item's column is its own (the indent
  // of a line of code, tabs, a line of spaces) and stays as it is.
  function movedLine(raw, move) {
    const to = move.to;
    if (move.lead === to.lead && move.col === to.col) return raw;
    const lead = leadOf(raw);
    if (lead.length === raw.length && widthOf(raw) <= move.col) return '';
    // The marker is as wide as it was: only what stands before it changed.
    if (move.lead !== null && raw.startsWith(move.lead) && to.col - widthOf(to.lead) === move.col - widthOf(move.lead)) {
      return to.lead + raw.slice(move.lead.length);
    }
    let n = 0;
    let w = 0;
    while (n < lead.length && w < move.col) w += lead[n++] === '\t' ? 4 : 1;
    // A tab that reaches past the column keeps what it reaches.
    return spaces(Math.max(0, w + to.col - move.col)) + raw.slice(n);
  }
  // The lines of an item's code where its item now is; null when one stands left of the
  // item's text and so cannot be told from it anywhere else.
  function movedHeld(held, move) {
    if (!held || !held.lines) return null;
    if (move.lead === move.to.lead && move.col === move.to.col) return held.lines;
    if (held.lines.some((l) => /\S/.test(l) && widthOf(leadOf(l)) < move.col)) return null;
    return held.lines.map((l) => movedLine(l, move));
  }

  // `opts.carryOver` (spec §3.4, 多行 li 的旁觀者規則): a map of block id →
  // that block's ORIGINAL source lines. A hard-wrapped item named there is NOT
  // re-serialized; its own bytes are replayed with the column difference of its
  // new marker applied to every line it owns.
  //
  // This is not a fidelity nicety, it is the difference between Tab working on
  // a real document and not working at all. Structural refusal is run-wide
  // (RULING F-R) and MULTILINE feeds it, so before this a single hard-wrapped
  // item anywhere in a run refused the whole run — and 80.6% of this repo's own
  // CHANGELOG.md list items are hard-wrapped. Dropping MULTILINE from the gate
  // is not the fix on its own either: the round trip through the inline
  // serializer is LOSSY for a bystander (measured on CHANGELOG.md at v2.10.2 —
  // '~5px' comes back as '\~5px', because escapeText() escapes a tilde marked
  // never treated as markup). Replaying the source is what keeps an untouched
  // item byte-identical, which is in turn what stops the commit's line-range
  // replace from rewriting lines the user never looked at.
  function serializeBlocks(blockEls, opts) {
    const carryOver = (opts && opts.carryOver) || null;
    // v3.11 (batch-2 §6): `opts.blankBefore(blockEl, prevItemEl)` — true when a
    // blank line separates this item from the item emitted before it. The
    // CALLER decides (client.js reads it off the file: a loose list keeps the
    // blank lines it had, and a new neighbour takes the spacing of the list it
    // joins). The blank line gets a lineMeta entry with blockId null and
    // `blank: true`, so
    // `lineMeta.length === md.split('\n').length` still holds.
    const blankBefore = (opts && typeof opts.blankBefore === 'function') ? opts.blankBefore : null;
    // The empty lines the file has between the two when they are neighbours there
    // ([] for none), else null: written back as they are, however many and
    // whatever spaces they hold.
    const gapBefore = (opts && typeof opts.gapBefore === 'function') ? opts.gapBefore : null;
    // An item's own code (data-held) is never read off the page: { lines, col, gap },
    // its lines in the file, its item's content column there, the empty lines above it.
    const heldOf = (opts && typeof opts.heldOf === 'function') ? opts.heldOf : null;
    // The item as the file has it (sourceOf() above), null for one that is not in it yet.
    const sourceAt = (opts && typeof opts.sourceOf === 'function') ? opts.sourceOf : null;
    // The items stand as they do in the file and only the text of one is another
    // (typing): every marker as it is, a number that does not count up included.
    const asFiled = !!(opts && opts.asFiled);
    const sourceMarker = (opts && typeof opts.sourceMarker === 'function') ? opts.sourceMarker : null;
    const foreign = (opts && typeof opts.foreign === 'function') ? opts.foreign : null;
    // v3.17.12 R5: the source line right above the first item is not blank
    // (see escapeSetextHazard()).
    const textAbove = !!(opts && opts.textAbove);
    // The lines an item ends with and its surface does not show: a closing tag, definitions.
    const unseenOf = (opts && typeof opts.unseenOf === 'function') ? opts.unseenOf : null;
    const ownsLine = (opts && typeof opts.ownsLine === 'function') ? opts.ownsLine : null;
    // v3.18.6 B2: undefined when the caller gave none, so planRuns() can tell
    // a joined list's number from a list's own start (data-ol-start).
    const firstOrdinal = (opts && Number(opts.firstOrdinal) >= 1) ? Math.floor(Number(opts.firstOrdinal)) : undefined;
    const els = toArray(blockEls);
    // v3.18.0: each continuation's re-serialized content, worked out ahead of
    // the run plan, because an EMPTY one that nothing carries writes no line at
    // all (not even its blank) and must not break a run it left no trace in.
    const paraOut = els.map((blockEl) => (!isListPara(blockEl) ? null
      : isHeld(blockEl) ? { paras: [['']], unsupported: [] } : listParaContent(blockEl)));
    const carriedLines = (blockEl) => {
      const id = blockEl.getAttribute('data-block-id');
      const c = carryOver && id !== null && carryOver[id];
      return c && c.length ? c : null;
    };
    const isGhost = (i) => !!paraOut[i] && paraOut[i].paras.length === 0 && !carriedLines(els[i]);
    const plan = planRuns(els, firstOrdinal, isGhost);
    const sources = els.map((blockEl, i) => {
      if (!plan[i]) return null;
      const carried = carriedLines(blockEl);
      return (sourceAt && sourceAt(blockEl)) || (carried && inParts(carried, carried[0], marksOf(carried[0], Infinity), true)) || null;
    });
    // Another list's marker: moved in from there, or brought here from another level.
    const isForeign = (blockEl, i) => (!!foreign && foreign(blockEl)) || (!!sources[i] && typeof sources[i].indent === 'number' &&
      sources[i].indent !== (Number(blockEl.getAttribute('data-indent')) || 0));
    // v3.17.3 A9: each run's style, by the tiered vote described at UL_STYLES.
    // votes[run][tier] = [{ style, n }] in first-seen order.
    const votes = {};
    els.forEach((blockEl, i) => {
      if (!plan[i]) return;
      const id = blockEl.getAttribute('data-block-id');
      const carried = carryOver && id !== null && carryOver[id];
      const style = carried && carried.length ? splitSourceMarkers(carried[0]).style
        : (sourceMarker ? sourceMarker(blockEl) : null);
      const listType = blockEl.getAttribute('data-list-type') === 'ol' ? 'ol' : 'ul';
      if (!styleFits(style, listType)) return;
      const tier = isForeign(blockEl, i) ? 2 : (carried && carried.length ? 0 : 1);
      const byTier = votes[plan[i].run] || (votes[plan[i].run] = [[], [], []]);
      const v = byTier[tier];
      const hit = v.find((x) => x.style === style);
      if (hit) hit.n++;
      else v.push({ style: style, n: 1 });
    });
    const runStyle = {};
    Object.keys(votes).forEach((r) => {
      const v = votes[r].find((t) => t.length > 0);
      let best = null;
      v.forEach((x) => { if (!best || x.n > best.n) best = x; });
      runStyle[r] = best.style;
    });
    // `1.` in front of every item of a list stays so: one of them says it.
    const runRepeats = {};
    els.forEach((blockEl, i) => {
      if (sources[i] && sources[i].repeats !== null && !isForeign(blockEl, i)) {
        const r = plan[i].run;
        runRepeats[r] = sources[i].repeats && runRepeats[r] !== false && sources[i].mark;
      }
    });
    const tabbed = sources.some((src) => src && /^\t+$/.test(src.lead || ''));
    let prevItemEl = null;
    const unsupported = [];
    const unsupportedByLi = [];
    // Where in `unsupported` stand the names of items replayed from their own
    // source lines: nothing of those is written from the DOM (`refusing`).
    const replayedNames = {};
    const nameReplayed = (from) => { for (let n = from; n < unsupported.length; n++) replayedNames[n] = true; };
    const multiLineBlockIds = [];
    const lineMeta = [];
    const lines = [];
    // open[k] = the innermost item at depth k as it is written: { id, lead, mark, pad, col,
    // reach (white space as wide as `col`), src }. styles[k]: the same of the last one seen
    // at that depth, also once it is closed.
    const open = [];
    const styles = [];
    // The move that brought `at` (an entry of `open`) from where the file has it.
    const moveOf = (at) => ({ lead: at.src.lead, col: at.src.col, to: at });
    // An item that is where the file has it: what hangs under it there is read under it as it is.
    const settled = (at) => at.lead === at.src.lead && at.col === at.src.col;
    // The parent of what stands at depth k, when it is that one's parent in the file too.
    const sameParent = (k, id) => (k === 0 ? { src: { lead: '', col: 0 }, lead: '', col: 0 }
      : open[k - 1] && open[k - 1].src && open[k - 1].id === id ? open[k - 1] : null);
    let prev = null; // { indent, listType } — or { indent, cont: true } after a continuation

    // ── Round 6: a CONTENT-FREE TASK item cannot be given a line of its own ──
    // marked only reads '[ ]' / '[x]' as a checkbox when content follows ON THE
    // SAME LINE: '- [ ]\n  - b' lexes as '<li>[ ]<ul>…' — the checkbox becomes
    // literal text and its state stops being machine-readable. Same-line
    // nesting ('- [ ] - b') is exactly that shape: the outer item's own content
    // is empty because its child starts on its line.
    //
    // So such an item does not emit a line; it becomes a PREFIX carried onto
    // the next emitted line, which restores the source's own same-line form.
    // The columns it contributes to that line's indent prefix — its BULLET's
    // width, checkbox excluded, the same rule `open[].reach` uses — are already
    // written by the prefix, so they come off the front of the line it joins.
    //
    // A PLAIN content-free item keeps its own line: '-\n  - b' and '- - b' are
    // the same tree to marked, and the canonical form is preferable because it
    // gives the item a source line of its own (blockmap can then hand it a
    // well-formed range). Only the checkbox forces the same-line form.
    //
    // The prefix is FLUSHED as its own line — `- [ ] `, its checkbox kept by
    // the one space after it (v3.15.0 T3, R44; see flushPending()) — whenever
    // the next block is not deeper, i.e. when the item has no child to attach
    // to. Merging it onto a SIBLING would invent nesting that the document
    // never had.
    // The content column of the item above when its lines end in an html block.
    let openHtmlCol = Infinity;
    let pending = null; // { text, cols, indent, blockId, indentPrefix, marker }

    // v3.15.0 T3 (R44): the flushed line keeps ONE space after its checkbox.
    // `- [ ]` with nothing after it is a plain item whose text is "[ ]"
    // (measured, marked) — the next commit of that item wrote `- \[ \]`, and
    // typing into the empty to-do an Enter had made saved `- x\[ \]`. `- [ ] `
    // is an empty to-do (the D5 skeleton), so that is what is written.
    function flushPending() {
      if (!pending) return;
      lines.push(pending.text.replace(/[ \t]+$/, '') + ' ');
      lineMeta.push({ blockId: pending.blockId, indentPrefix: pending.indentPrefix,
        marker: pending.marker });
      pending = null;
    }

    // Drops up to `n` leading SPACE columns — the ones `pending` has already
    // physically written on this line.
    function stripCols(line, n) {
      let k = 0;
      while (k < n && line.charAt(k) === ' ') k++;
      return line.slice(k);
    }

    function pushGap(gap, atLeastOne) {
      (gap && gap.length ? gap : atLeastOne ? [''] : []).forEach((l) => {
        lines.push(l);
        lineMeta.push({ blockId: null, indentPrefix: '', marker: '', blank: true });
      });
    }

    // The first item after `i` at this depth that the file has, before the list there ends.
    function nextStyle(i, indent) {
      for (let j = i + 1; j < els.length; j++) {
        const d = Number(els[j].getAttribute('data-indent')) || 0;
        if (d < indent) return null;
        if (d === indent && sources[j] && sources[j].text.trim()) return sources[j];
      }
      return null;
    }
    // The number of an item in a list counted `01.`, `02.`.
    function zeros(from, n) {
      const as = from.find((x) => x && /^0\d/.test(x.mark));
      return as ? String(n).padStart(as.mark.length - 1, '0') : String(n);
    }
    // The space behind `mark`, as `from` has it: a wider number takes it out of a wide one,
    // so what hangs under the item stays where it is.
    function padFor(from, mark) {
      if (/\t/.test(from.pad)) return from.pad;
      const n = from.pad.length > 4 || !from.pad ? 1 : from.pad.length;
      return spaces(n > 1 ? Math.max(1, n - Math.max(0, mark.length - from.mark.length)) : 1);
    }
    // What stands before the marker of an item at depth `indent`: what the file has, moved
    // with its parent; what the item above it has; or its parent's content column. It has to
    // be read as a child of `parent` and not as one of `sibling`.
    // The column marked reads an item's lines from. Behind a top-level marker a tab does not count.
    function baseOf(at) {
      const pad = at.top && /^ *\t/.exec(at.pad || '');
      return pad ? widthOf(at.lead) + at.mark.length + pad[0].length - 1 : at.col;
    }
    function leadFor(indent, src, parent, sibling, like) {
      const from = parent ? baseOf(parent) : 0;
      const fits = (lead) => typeof lead === 'string' && widthOf(lead) >= from && widthOf(lead) <= from + 3 &&
        (!sibling || widthOf(lead) < sibling.col);
      if (pending && indent > pending.indent) return parent.reach;
      const home = src && src.lead !== null && src.indent === indent ? sameParent(indent, src.parent) : null;
      if (home) {
        const own = indent ? leadOf(movedLine(src.lead + 'x', moveOf(home))) : src.lead;
        if (fits(own) || (indent && settled(home) && (!sibling || widthOf(own) < sibling.col))) return own;
      }
      if (sibling && fits(sibling.lead)) return sibling.lead;
      const there = like && (typeof like.indent !== 'number' || like.indent === indent); // not one brought here from another level
      if (there && (!parent || like.parent === parent.id) && fits(like.lead)) return like.lead;
      if (parent && tabbed && /^\t*$/.test(parent.lead) && fits(parent.lead + '\t')) return parent.lead + '\t';
      return parent ? parent.reach : '';
    }

    els.forEach((blockEl, blockIdx) => {
      const blockId = blockEl.getAttribute('data-block-id');

      // ── v3.18.0: a continuation paragraph (design §4) ────────────────────
      // Written at its parent item's CONTENT column — its `reach`, the
      // same accumulated-bullet-width rule a child list's marker uses, so
      // `1. ` gives 3 and `10. ` gives 4 — always behind a blank line: without
      // one it is a lazy continuation of the line above (the parent's text,
      // or a child item's).
      if (isListPara(blockEl)) {
        const out = paraOut[blockIdx];
        const namesFrom = unsupported.length;
        out.unsupported.forEach((u) => unsupported.push(u));
        // A ghost (empty, nothing carried) writes nothing and is transparent:
        // it does not even close an open task prefix (T2 review M3).
        if (isGhost(blockIdx)) return;
        // A task prefix still open has no child after it (the run is broken
        // at this depth), as at rule (c).
        flushPending();
        const k = Number(blockEl.getAttribute('data-indent')) || 0;
        // No item at depth k-1 in this span to be the parent of: the column
        // cannot be stated, so the caller refuses.
        if (open.length < k) { unsupported.push('LIST-PARA'); return; }
        const parent = k ? open[k - 1] : null;
        const paraPrefix = parent ? parent.reach : '';
        const body = []; // [text, lineMeta] per line, blank lines included
        const held = isHeld(blockEl) ? (heldOf && heldOf(blockEl)) || {} : null;
        // Code that cannot be moved is said, and written where it stands: never left out.
        const moved = held && movedHeld(held, { lead: held.lead === undefined ? null : held.lead, col: held.col, to: parent || { lead: '', col: 0 } });
        if (held && !moved) unsupported.push('LIST-PARA');
        const heldLines = moved || (held && held.lines);
        if (held && !heldLines) return;
        if (held) heldLines.forEach((l) => body.push([l, { blockId: blockId, indentPrefix: /^[ \t]*/.exec(l)[0], marker: '', listPara: true }]));
        const carried = held ? null : carriedLines(blockEl);
        if (carried) {
          // It moves with its parent, which keeps an odd but valid column such as 3
          // under `- `. Where that would land outside the columns a paragraph of this
          // parent may stand at (its content column to three past it; four is an indented
          // code block, fewer is outside the item), it is put at the content column itself.
          //
          // The replay is DECLINED (P is re-serialized at the column: its text kept, its
          // layout canonical) when a line it moved would stand below the content column:
          // marked has no lazy line for a continuation paragraph, so such a line leaves
          // the item (T2 review I2: `   P line1\n  P line2` shifted by -1).
          const raws = carried.map((line) => (typeof line === 'string' ? line : ''));
          const at = paraPrefix.length ? widthOf(paraPrefix) : 0;
          const lead0 = leadOf(raws[0]);
          const stands = (ls) => {
            const w = widthOf(leadOf(ls[0]));
            return w >= at && w <= at + 3 && ls.every((l, n) => l === raws[n] || !/\S/.test(l) || widthOf(leadOf(l)) >= at);
          };
          const withParent = parent && parent.src ? raws.map((raw) => movedLine(raw, moveOf(parent))) : null;
          let lines1 = withParent;
          // One tab reaches the text of an item with a tab behind its marker, however wide that is.
          const byTab = !!lines1 && settled(parent) && /\t/.test(parent.pad) && /^\t/.test(lead0) && widthOf(lead0) <= at;
          if (!lines1 || !(byTab || stands(lines1))) {
            const to = { lead: paraPrefix, col: at };
            lines1 = raws.map((raw) => movedLine(raw, { lead: lead0, col: widthOf(lead0), to: to }));
            if (!stands(lines1)) lines1 = null;
          }
          if (lines1) {
            nameReplayed(namesFrom);
            lines1.forEach((l) => body.push([l, { blockId: blockId, indentPrefix: leadOf(l), marker: '', listPara: true }]));
          }
        }
        if (!body.length) {
          out.paras.forEach((para, p) => {
            if (p > 0) body.push(['', { blockId: null, indentPrefix: '', marker: '', blank: true }]);
            para.forEach((line) => {
              body.push([paraPrefix + line, { blockId: blockId, indentPrefix: paraPrefix, marker: '', listPara: true }]);
            });
          });
        }
        if (!body.length) return;
        // Text right below a fence, with no empty line between them, stays so.
        const gap = held ? held.gap : gapBefore && gapBefore(blockEl, prevItemEl);
        if (lines.length > 0) pushGap(gap, !held && !(gap && isHeld(prevItemEl)));
        body.forEach(([line, meta]) => { lines.push(line); lineMeta.push(meta); });
        // The next item's blank decision, and the setext escape, see the
        // continuation as its predecessor.
        prevItemEl = blockEl;
        prev = { indent: k, cont: true };
        // A continuation closes every depth from k down (it cannot parent an
        // item, design §5.1): a deeper block right after it has no parent and
        // is refused as LIST-PARA rather than silently taking a stale width
        // (T2 review M5).
        open.length = k;
        return;
      }

      // §3.8 rule (c): a non-li block terminates a run. It has no marker and
      // no .ed-li-text contract, so emitting a '- <text>' line for it would
      // silently invent list structure. Flag it, never swallow it — the same
      // principle the alien-child branch below follows. Names are uppercased
      // to match the element-name convention the rest of `unsupported` uses.
      const blockType = blockEl.getAttribute('data-block-type');
      if (blockType !== 'li') {
        unsupported.push(String(blockType || 'UNKNOWN').toUpperCase());
        // A non-li block ends the run (§3.8 rule c), so a task prefix still
        // open cannot have a child after it — put it back on its own line
        // rather than letting it reach across the break.
        flushPending();
        return;
      }

      const indent = Number(blockEl.getAttribute('data-indent')) || 0;
      // Only a DEEPER block is the pending item's child; anything else means it
      // had none, so its marker goes back onto a line of its own.
      if (pending && indent <= pending.indent) flushPending();
      const listType = blockEl.getAttribute('data-list-type') === 'ol' ? 'ol' : 'ul';
      const isTask = blockEl.getAttribute('data-task') === '1';
      // §3.8's run bookkeeping (rules (a)-(d)) is planRuns()'s, above.
      const slot = plan[blockIdx];

      // T2 review M5: an item deeper than the continuation right before it
      // has no parent (a continuation cannot parent an item).
      if (prev && prev.cont && indent > prev.indent) unsupported.push('LIST-PARA');
      const parent = open[indent - 1] || null;
      // T2 review I1: does this item hold a paragraph or code of its own, right below it
      // or after its child items? Then an empty item must not be a bare marker: read back,
      // it could not be told from what it holds, and would take no typing.
      let paraBelow = false;
      for (let j = blockIdx + 1; j < els.length; j++) {
        if (isGhost(j)) continue;
        const depth = Number(els[j].getAttribute('data-indent')) || 0;
        if (depth <= indent || els[j].getAttribute('data-block-type') !== 'li' && !isListPara(els[j])) break;
        paraBelow = isListPara(els[j]) && depth === indent + 1;
        if (paraBelow) break;
      }

      const namesFrom = unsupported.length;
      const checkEl = firstChildWithClass(blockEl, 'ed-li-check');
      const isChecked = checkEl ? checkEl.getAttribute('data-checked') === '1' : false;
      // The marker is the author's own (sourceOf()); what it does not say, the item
      // above at this depth does, or the next one: a new item is written like them.
      const src = sources[blockIdx];
      const like = styles[indent] || nextStyle(blockIdx, indent);
      const style = runStyle[slot.run];
      let mark = style || '-';
      if (listType === 'ol') {
        const digits = src && /^\d/.test(src.mark) ? src.mark.slice(0, -1) : null;
        mark = (digits !== null && Number(digits) === slot.ordinal ? digits
          : runRepeats[slot.run] ? runRepeats[slot.run].slice(0, -1) : zeros([src, like], slot.ordinal)) + (style || '.');
      }
      if (asFiled && src) mark = src.mark;
      const emptyHere = !!src && !src.text.trim();
      // Something hangs under the item: an empty one's column is one past its marker.
      const under = els.slice(blockIdx + 1).find((el, n) => !isGhost(blockIdx + 1 + n));
      const hangs = !!under && (Number(under.getAttribute('data-indent')) || 0) > indent;
      const from = src && !emptyHere ? src : hangs && emptyHere ? null : like;
      const wide = from ? padFor(from, mark) : ' ';
      // Behind a tab a box is one in a nested item only (marked).
      const boxed = !isTask || asFiled || !wide.includes('\t') || (!!src && !!src.box && (src.indent > 0) === (indent > 0));
      const pad = boxed ? wide : ' ';
      const box = !isTask ? '' : src && src.box && /[xX]/.test(src.box) === isChecked ? src.box : isChecked ? '[x] ' : '[ ] ';
      const sibling = open[indent] || null;
      const indentPrefix = asFiled && src && src.lead !== null ? src.lead : leadFor(indent, src, parent, sibling, like);
      const bullet = mark + pad;
      const marker = bullet + box;
      const textEl = firstChildWithClass(blockEl, 'ed-li-text');
      const innerUnsupported = [];
      let itemMd = '';
      if (textEl) {
        // The surface's own children are filtered through isBlankText() —
        // NOT isBlankBlockText() — before they reach the inline serializer,
        // exactly as serializeListNode() above does for a tree <li>. A LOOSE
        // item's surface is `\n<p>text</p>\n` (marked pretty-prints block-level
        // output), and inline-md.js has no reason to treat a text node's "\n"
        // specially: escapeText() emits it verbatim, so ONE list item turned
        // into THREE physical lines — a direct violation of the gate's
        // one-line-per-item contract, and worse, it desynchronised `lineMeta`
        // from `md.split('\n')` so a caller committing a single item's line by
        // index wrote a DIFFERENT item's line into it (observed: editing the
        // item after a loose blank replaced its source line with '  - ').
        // isBlankText() is the right predicate here and isBlankBlockText() is
        // not: the artifact marked emits always contains a newline, while a
        // bare ' ' BETWEEN INLINE NODES is meaningful spacing the item must
        // keep. (isBlankBlockText() stays as-is for the block's own direct
        // children, where the template's inter-element whitespace can legally
        // be a single space with no newline.)
        let inlineKids = dropLineEnds(allChildNodes(textEl));
        // v3.11 (batch-2 §6): a LOOSE item's surface is one <p> — its content
        // is that paragraph's, and the blank lines that made the list loose
        // are restated between items (opts.blankBefore below), not carried by
        // the <p>. Two or more <p> (a multi-paragraph item) still reach the
        // inline serializer whole and stay unsupported.
        if (inlineKids.length === 1 && inlineKids[0].nodeType === 1 && inlineKids[0].nodeName === 'P') {
          inlineKids = allChildNodes(inlineKids[0]);
        }
        const res = inlineMd.serializeInline({ childNodes: inlineKids });
        itemMd = res.md;
        res.unsupported.forEach((u) => innerUnsupported.push(u));
        // The other half of the SETEXT ESCAPE applied at the emission site
        // below: a U+200B is this serializer's own way of saying "empty item
        // in a position where a bare marker would re-lex as a heading
        // underline", so this serializer is also the one that takes it back
        // off. Without it, an escaped item that later moves somewhere the
        // escape is not needed (Shift+Tab back to the top level) would keep a
        // zero-width character it never asked for, and the item would stop
        // reading as empty to every `itemMd === ''` test in this function.
        if (SETEXT_ESCAPE_RE.test(itemMd)) itemMd = '';
        // v3.13.1 T2 (F-1): an item whose text begins with `## `, `- `, `> `,
        // `1. ` (…) is written escaped, or the next render reads it as a
        // nested block. Only re-serialized items get here; a bystander
        // replayed from its source lines never does.
        itemMd = inlineMd.escapeBlockStarts(itemMd);
      }

      // Anything in the block that is neither chrome nor the text surface is
      // content we cannot represent — flag it, never swallow it.
      allChildNodes(blockEl).forEach((kid) => {
        if (kid.nodeType === 3) {
          if (!isBlankBlockText(kid)) unsupported.push('TEXT');
          return;
        }
        if (kid.nodeType !== 1) return;
        for (let i = 0; i < LI_CHROME.length; i++) {
          if (hasClass(kid, LI_CHROME[i])) return;
        }
        unsupported.push(kid.nodeName);
      });

      // A block may own a contiguous RANGE of lines — and if it does, that is
      // reported for STRUCTURAL operations only.
      //
      // A hard-wrapped ("lazy continuation") item is ordinary markdown: 22.4%
      // of this repo's own 799 list items are one, every CHANGELOG bullet
      // included. Its .ed-li-text holds a literal '\n', which inline-md.js's
      // escapeText() emits verbatim. An earlier revision made such an item
      // UNSUPPORTED outright and truncated it to one line, which kept `lines`
      // and `lineMeta` parallel but turned a fifth of every real document
      // read-only. Spec §4.1 asks for less than that: a multi-line li refuses
      // structural operations as an operation TARGET, and 文字編輯不受影響.
      //
      // So MULTILINE goes to `unsupported` — which is what
      // listRunSupportsStructuralEdit() gates on, and what forces the per-li
      // partial commit path so no other item is re-emitted — and NOT to
      // `unsupportedByLi`, which is the channel canWysiwygForLi() and
      // resolveBurst()'s F-W text-edit refusal read. Same split the tree
      // serializer has always used for loose 'P'. Callers that must ignore it
      // for arming filter on STRUCTURAL_ONLY_UNSUPPORTED rather than
      // hard-coding the name.
      // `multiLineBlockIds` is the same fact with an OWNER attached. The flat
      // `unsupported` array has no attribution, so a caller reading it can only
      // ask "does this run contain a hard-wrapped item", which is exactly the
      // question that made Tab useless on real documents. Spec §4.1 asks a
      // narrower one — "is the block I am about to operate ON hard-wrapped" —
      // and that needs the id.
      // T7 — WHAT THIS FLAG IS AND IS NOT. It answers "does this item's
      // SURFACE TEXT hold a newline", which catches a LAZY continuation and
      // nothing else. It is NOT the answer to "does this block own more than
      // one source line", and the difference is not academic: a markdown HARD
      // BREAK is two trailing SPACES, which marked renders as <br>, so such an
      // item's surface holds no '\n' at all and this flag calls it
      // single-line. Measured: Enter on one used to be accepted and collapsed
      // its two source lines into ONE bearing the literal text '<br>'
      // ('- a  \n  b ~t' -> '- a<br>b \~t'), and as a BYSTANDER of somebody
      // else's Tab it was rewritten the same way.
      //
      // Neither of those is fixable HERE, because this module sees a DOM and
      // the answer lives in the file. Widening the test to '<br>' was tried
      // and is wrong in the other direction: inline-md.js emits '<br>' for a
      // real hard break, for a literal '<br>' the source spelled out by hand,
      // AND for the placeholder <br> Chromium leaves behind when the user
      // deletes an item's last character (until v3.17.12: an emptied surface
      // now writes only its comments, inline-md.js R2) — so it made an EMPTIED item
      // structurally frozen (Enter could no longer remove it).
      // lib/editor/client.js owns both decisions instead, off `blocks`:
      // listRunSupportsStructuralEdit() refuses a target whose range spans
      // several lines, and bystanderCarryOver() replays every untouched
      // block's own bytes. This flag stays as the narrow thing it always was.
      const isMultiLine = /\n/.test(itemMd);
      if (isMultiLine) {
        unsupported.push('MULTILINE');
        multiLineBlockIds.push(blockId);
      }

      // Per-li attribution, keyed by the getAttribute() string block id
      // (compared against String(burst.blockId) by the caller).
      if (innerUnsupported.length > 0) {
        unsupportedByLi.push({ blockId: blockId, names: innerUnsupported.slice() });
      }
      innerUnsupported.forEach((u) => unsupported.push(u));

      // BULLET, not `marker`: the '[ ] ' checkbox is content, not marker
      // width — see the INDENT note above. Using marker.length here puts a
      // task item's child outside marked's acceptance window and destroys it.
      const at = { id: blockId, parent: parent && parent.id, lead: indentPrefix, mark: mark, pad: pad, top: !indent, src: src,
        col: widthOf(indentPrefix) + mark.length + padWidth(pad, !indent) };
      at.reach = indentPrefix + spaces(at.col - widthOf(indentPrefix));
      open[indent] = at;
      open.length = indent + 1;
      styles[indent] = at;

      // Emission. Leading whitespace on the item's own first line is stripped
      // for the same reason as in serializeListNode (a dropped leading element
      // would leave a stray double space); trailing whitespace is never
      // emitted, on any line.
      //
      // CONTINUATION COLUMN: every line after the first is re-indented to the
      // item's CONTENT column — `indentPrefix + bullet width` — which is the
      // same accumulated-width rule §3.4's errata pinned for a CHILD LIST's
      // indent, and for the same reason: that column is where marked resumes
      // the item's own paragraph. The checkbox is excluded from it ('- [ ] ' is
      // a 2-column parent), exactly as `reach` above is. One column too
      // few and the continuation lexes as a sibling or a lazy line of the wrong
      // item; four too many and it lexes as an INDENTED CODE BLOCK. The line's
      // own leading whitespace is dropped first so the column is ours to state,
      // not the DOM's to leak. test/list-md.test.js case 31(d) round-trips this
      // through marked.lexer.
      //
      // lineMeta gets ONE ENTRY PER EMITTED LINE, each naming the block that
      // owns it, so consecutive entries may share a blockId. The invariant is
      // `lineMeta.length === md.split('\n').length`; violating it is precisely
      // what let a caller's line index address a DIFFERENT item's line.
      const ownLines = unindented(itemMd);
      while (ownLines.length > 1 && ownLines[0].trim() === '') ownLines.shift(); // split off at the end of a line
      // A line below the first keeps the indent the file gives it (inside a tag it still has its own).
      const contAt = (k) => {
        const lines0 = src ? src.lines : [];
        const raw = lines0.length === ownLines.length ? lines0[k] : lines0[1];
        return raw === undefined || !raw.trim() || /^[ \t]/.test(ownLines[k]) ? at.reach : leadOf(movedLine(raw, moveOf(at)));
      };
      // Round 6: join an open task prefix (above) to this line, dropping the
      // columns it already wrote; then, if THIS item is itself a content-free
      // task item, become the prefix instead of emitting.
      // A line joined onto an open task prefix is the same physical line, so
      // it never takes a blank in front of it.
      // v3.18.0: after a continuation paragraph the default is a blank line
      // (design §4: `opts.blankBefore(el, contEl)`, defaulting to true).
      const afterPara = !!prev && !!prev.cont;
      const blankHere = !pending && lines.length > 0 &&
        (widthOf(indentPrefix) >= openHtmlCol || (afterPara && prev.indent === 0) || // a paragraph no longer in the list: `text` over `-` is a heading
          (blankBefore ? !!blankBefore(blockEl, prevItemEl) : afterPara));
      const before = prevItemEl;
      prevItemEl = blockEl;
      if (blankHere) pushGap(gapBefore && gapBefore(blockEl, before), true);
      let head = asFiled && src ? src.head.slice(0, src.head.length - src.pad.length - src.box.length) + pad + box : indentPrefix + marker;
      // `indentPrefix` in lineMeta is the text PHYSICALLY standing before this
      // line's own marker. Normally that is the accumulated width; on a line a
      // task prefix has joined, it is that prefix — which is what a caller
      // replaying the line (client.js's per-li commit) and §3.4's colDelta both
      // need, and why this does not want a separate field.
      let metaPrefix = head.slice(0, head.length - marker.length);
      if (pending && asFiled) pending = null; // its marker is in the head
      if (pending) {
        head = pending.text + stripCols(indentPrefix + marker, pending.cols);
        metaPrefix = head.slice(0, head.length - marker.length);
        pending = null;
      }
      // An item with a line of its own whose text could not be written (it holds
      // code, a table, …) is not one: the line stands, for the caller to refuse,
      // to replay or to leave out.
      const standsAlone = !!ownsLine && ownsLine(blockEl);
      const unwritten = unsupported.length > namesFrom && standsAlone;
      // An empty to-do with a line of its own keeps it over a child item.
      const next = els.slice(blockIdx + 1).find((el, n) => !isGhost(blockIdx + 1 + n));
      const unseen = unseenOf ? unseenOf(blockEl) : [];
      const child = !!next && next.getAttribute('data-block-type') === 'li' &&
        !isListPara(next) && (Number(next.getAttribute('data-indent')) || 0) > indent;
      // An empty item ends at an empty line: the child below that line would move out a level.
      const childBelow = unseen.length > 0 || (child && ((isTask && standsAlone) || (!!blankBefore && blankBefore(next, blockEl))));
      if (isTask && ownLines.length === 1 && ownLines[0] === '' && !paraBelow && !childBelow && !unwritten) {
        pending = { text: head, cols: at.col, indent: indent,
          blockId: blockId, indentPrefix: metaPrefix, marker: marker };
        prev = { indent: indent, listType: listType };
        return;
      }
      // ── §3.4 bystander replay ────────────────────────────────────────────
      // The caller named this block's own source lines, so they are emitted
      // instead of the round trip. Only the marker is re-stated (it has to be:
      // an ordinal or an ancestor's width may have moved), and the resulting
      // COLUMN difference is applied to every continuation line — applying it
      // to the marker line alone is what turns a continuation into an indented
      // code block.
      //
      // Declined, falling through to the ordinary path, when the arithmetic
      // would be a guess rather than a measurement: no marker on the first
      // source line (nothing to measure the old prefix against), or a TAB in
      // that prefix (its column count depends on a tab stop this module does
      // not get to choose).
      //
      // Which blocks are named is entirely the CALLER's decision, and it is
      // not the same question as `multiLineBlockIds` above: client.js keys the
      // map on each block's own SOURCE LINE RANGE, which is the only place the
      // truth lives (this module sees a DOM, not a file), and names every
      // block it did not itself mutate — not just the multi-line ones. A
      // single-line bystander needs the replay too: escapeText() escapes a
      // tilde marked never treats as markup, so '~5px' came back '\~5px' in an
      // item the gesture never touched.
      const carried = carryOver && blockId !== null && carryOver[blockId];
      const setIn = !!parent && widthOf(indentPrefix) > baseOf(parent);
      const hazard = { head: head, indentPrefix: indentPrefix, marker: marker,
        listType: listType, isTask: isTask, indent: indent, prev: prev, textAbove: textAbove,
        blankAbove: blankHere, paraBelow: paraBelow, childBelow: childBelow, setIn: setIn };
      // An empty item stands as it is where the file has it; elsewhere it can underline what is above it.
      const inPlace = emptyHere && head.trimEnd() === src.head.trimEnd() && (!before || !gapBefore || !!gapBefore(blockEl, before));
      const underlines = emptyHere && !isTask && ((listType === 'ul' && setIn) || (!inPlace && escapeSetextHazard('', hazard) !== ''));
      if (carried && carried.length && src && !underlines) {
        const text = src.text;
        // No trailing-whitespace trim on a replayed line, unlike the
        // re-serialized path below: these bytes are the file's own, and a
        // markdown hard break IS two trailing spaces. Trimming would edit an
        // item the operation was explicitly told not to touch.
        openHtmlCol = endsInHtml(text, carried.slice(1)) ? at.col : Infinity;
        // An empty item keeps what stood behind its marker.
        lines.push(emptyHere && !src.box && head.trimEnd() === src.head.trimEnd() ? src.lines[0] : text ? head + text : head.replace(/[ \t]+$/, box ? ' ' : ''));
        lineMeta.push({ blockId: blockId, indentPrefix: metaPrefix, marker: marker });
        const rest = carried.slice(1).map((raw) => movedLine(typeof raw === 'string' ? raw : '', moveOf(at)));
        nameReplayed(namesFrom);
        rest.forEach((l) => {
          lines.push(l);
          lineMeta.push({ blockId: blockId, indentPrefix: leadOf(l), marker: '' });
        });
        prev = { indent: indent, listType: listType, holdsMore: carried.length > 1 };
        return;
      }
      openHtmlCol = Infinity;
      lines.push((head + escapeSetextHazard(ownLines[0], hazard)).replace(/[ \t]+$/, ''));
      lineMeta.push({ blockId: blockId, indentPrefix: metaPrefix, marker: marker });
      for (let k = 1; k < ownLines.length; k++) {
        const body = ownLines[k].replace(/[ \t]+$/, '');
        // A blank continuation would emit a blank line, which re-lexes the
        // whole list as LOOSE and changes every item's rendering. Content that
        // genuinely contains a blank line arrives as separate <p> elements
        // instead (the 'P' path), so dropping an empty segment here loses
        // nothing; both `lines` and `lineMeta` skip it together, so they stay
        // parallel.
        if (body === '') continue;
        lines.push(contAt(k) + body);
        lineMeta.push({ blockId: blockId, indentPrefix: contAt(k), marker: '' });
      }
      unseen.forEach((raw) => {
        lines.push(raw);
        lineMeta.push({ blockId: blockId, indentPrefix: /^[ \t]*/.exec(raw)[0], marker: '' });
      });
      prev = { indent: indent, listType: listType };
    });
    // A task prefix still open at the end of the run had no child at all.
    flushPending();

    return {
      md: lines.join('\n'),
      unsupported: unsupported,
      refusing: unsupported.filter((name, n) => !replayedNames[n]),
      unsupportedByLi: unsupportedByLi,
      multiLineBlockIds: multiLineBlockIds,
      lineMeta: lineMeta,
    };
  }

  // Names that appear in `unsupported` to gate STRUCTURAL operations but that
  // must NOT stop a block being armed for text editing. Exported so the client
  // and the serializer cannot drift apart on the distinction.
  const STRUCTURAL_ONLY_UNSUPPORTED = ['MULTILINE'];

  // The column in the file where the text of the item `rec` starts, or null when
  // a tab stands before it.
  function contentColumn(lines, blocks, rec) {
    const line = String(lines[rec.startLine - 1] || '');
    // An item with no line of its own (`- - b`): its marker is on the line of the item in it.
    const own = blocks.find((b) => b.type === 'li' && b.startLine === rec.startLine && b.endLine >= b.startLine);
    const above = own ? own.indent - rec.indent : 0;
    const ends = [];
    for (let at = 0, m; (m = SRC_MARKER_RE.exec(line.slice(at))); at += m[0].length) {
      ends.push(at + m[0].replace(/\[[ xX]\][ \t]+$/, '').length);
    }
    const col = ends[ends.length - 1 - above];
    return col === undefined || line.slice(0, col).indexOf('\t') !== -1 ? null : col;
  }
  // The code `rec` of a list item, as serializeBlocks()'s `heldOf` wants it.
  function itemOf(blocks, rec) {
    let k = blocks.indexOf(rec) - 1;
    while (k >= 0 && !(blocks[k].type === 'li' && blocks[k].indent === rec.indent - 1)) k--;
    return blocks[k] || null;
  }
  // Code whose fence is never closed ends where a line stands left of it: any
  // line at its depth put below it becomes part of it.
  function openFence(lines) {
    const open = /^(?:[ \t]|[-*+][ \t]|\d{1,9}[.)][ \t]|\[[ xX]\][ \t])*(`{3,}|~{3,})/.exec(lines[0] || '');
    const last = lines.length > 1 ? /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(lines[lines.length - 1]) : null;
    return !!open && !(last && last[1][0] === open[1][0] && last[1].length >= open[1].length);
  }
  function heldSource(lines, blocks, rec) {
    const above = itemOf(blocks, rec);
    if (!above) return null;
    let from = rec.startLine;
    while (from > 1 && /^[ \t]*$/.test(lines[from - 2])) from--;
    const item = sourceOf(lines, blocks, above);
    return { lines: lines.slice(rec.startLine - 1, rec.endLine), lead: item ? item.lead : null,
      col: item ? item.col : contentColumn(lines, blocks, above),
      gap: lines.slice(from - 1, rec.startLine - 1) };
  }

  // The same code as it is edited in place: its lines with the item's column off,
  // and that column. null when a line does not start with it.
  function heldBody(lines, blocks, rec) {
    const held = heldSource(lines, blocks, rec);
    const col = held && contentColumn(lines, blocks, itemOf(blocks, rec));
    if (!held || col === null) return null;
    const prefix = spaces(col);
    if (held.lines.some((l) => /\S/.test(l) && l.slice(0, col) !== prefix)) return null;
    return { src: held.lines.map((l) => l.slice(col)), prefix: prefix };
  }
  // Can it go where its item goes? Not with a line left of the item's text, nor
  // code by its indent alone right below text: elsewhere it would be more of that text.
  function heldMoves(lines, blocks, rec) {
    const above = blocks[blocks.indexOf(rec) - 1];
    const first = String(lines[rec.startLine - 1] || '');
    if (above && !above.held && above.endLine === rec.startLine - 1 && !/^[ \t]*(?:`{3}|~{3})/.test(first)) return false;
    const held = heldSource(lines, blocks, rec);
    return !!held && typeof held.col === 'number' && held.lines.every((l) => !/\S/.test(l) || widthOf(leadOf(l)) >= held.col);
  }

  // Does some block own every line of a list that is about to be written anew?
  // `recs` are its items' records, in order. What an item holds after its child
  // items (code, a table, a second paragraph after them) is in no block's range:
  // written from the items alone, those lines would be gone, and the ones past
  // the last item would go to whichever item then stands above them.
  function everyLineOwned(lines, blocks, recs) {
    const own = recs.filter((r) => r.endLine >= r.startLine);
    if (!own.length) return true;
    const from = Math.min.apply(null, own.map((r) => r.startLine));
    const last = Math.max.apply(null, own.map((r) => r.endLine));
    let next = lines.length + 1;
    const owned = {};
    blocks.forEach((b) => {
      for (let n = Math.max(b.startLine, from); n <= b.endLine; n++) owned[n] = true;
      if (b.startLine > last && b.endLine >= b.startLine) next = Math.min(next, b.startLine);
    });
    // Below the last item only what stands at an item's content column (2 at the
    // least: `lines` may be ahead of the records) is theirs.
    const width = (s) => { let w = 0; for (const c of s) w += c === '\t' ? 4 - (w % 4) : 1; return w; };
    const col = Math.max(2, Math.min.apply(null, own.map((r) => width(splitSourceMarkers(lines[r.startLine - 1]).prefix.replace(/\[[ xX]\][ \t]*$/, '')))));
    for (let n = from; n < next; n++) {
      const line = lines[n - 1];
      if (!owned[n] && /\S/.test(line) && (n <= last || width(/^[ \t]*/.exec(line)[0]) >= col)) return false;
    }
    return true;
  }

  // The last line that is the item's `rec` or stands below it and is no block's:
  // what an item holds after its child items, seen from the last of those. A new
  // block after `rec` goes below it, not between it and its item.
  function lastLineUnder(lines, blocks, rec) {
    if (rec.type !== 'li' && !rec.listPara) return rec.endLine;
    const end = blocks.reduce((n, b) => (b.startLine > rec.endLine && b.endLine >= b.startLine ? Math.min(n, b.startLine) : n), lines.length + 1);
    let at = rec.endLine;
    for (let n = at + 1; n < end; n++) {
      if (/^[ \t]+\S/.test(lines[n - 1])) at = n;
      else if (/\S/.test(lines[n - 1])) break;
    }
    return at;
  }

  // The empty top-level item `rec` taken out of a list that cannot be written anew
  // (everyLineOwned()): its own line goes, with one of the two empty lines around
  // it, and the numbers below it count on. Every other line stays as it is.
  // { startLine, endLine, md }, or null when it cannot be done that way.
  function withoutItem(lines, blocks, rec) {
    const line = lines[rec.startLine - 1];
    if (rec.type !== 'li' || rec.indent || rec.endLine !== rec.startLine || rec.closer || rec.unseen || rec.hidden ||
        rec.startLine < 2 || !/^(?:[-*+]|\d{1,9}[.)])(?:\s|$)/.test(line)) return null;
    const blank = (n) => n > lines.length || !lines[n - 1].trim();
    let from = rec.startLine;
    let to = rec.startLine;
    const out = {};
    if (!blank(to + 1)) out[++to] = lines[to - 1];
    else {
      out[--from] = lines[from - 1];
      if (blank(from) && to < lines.length) {
        to++;
        if (from > 1) out[--from] = lines[from - 1]; // not '' alone, which is no text
      }
    }
    let above = line;
    blocks.filter((b) => b.type === 'li' && !b.indent && b.startLine > rec.startLine).every((b) => {
      const at = lines[b.startLine - 1];
      const m = /^(\d+)([.)])/.exec(at);
      const was = /^(\d+)([.)])/.exec(above);
      const now = m && String(Number(m[1]) - 1);
      if (!m || !was || m[2] !== was[2] || Number(now) !== Number(was[1]) || now.length !== m[1].length) return false;
      while (to < b.startLine) out[++to] = lines[to - 1];
      out[b.startLine] = now + at.slice(m[1].length);
      above = at;
      return true;
    });
    return { startLine: from, endLine: to, md: Object.keys(out).map(Number).sort((a, b) => a - b).map((n) => out[n]).join('\n') };
  }

  return { serializeList, serializeBlocks, planRuns, everyLineOwned, lastLineUnder, withoutItem, sourceOf, writtenBelow, heldSource, heldBody, heldMoves, openFence, STRUCTURAL_ONLY_UNSUPPORTED };
});
