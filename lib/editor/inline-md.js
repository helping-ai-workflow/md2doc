'use strict';
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docInlineMd = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  // Escaping rules (verbatim from task-2 brief, plus review fix 2026-08-25,
  // plus the strikethrough/underline fix below):
  //  - backslash / backtick / asterisk / brackets escaped always
  //  - underscore escaped ONLY at a word boundary (snake_case stays clean)
  //  - literal `<` becomes `&lt;` (HTML-safe, keeps <br> etc. unambiguous)
  //  - tilde escaped UNCONDITIONALLY (every `~`, not just doubled runs) —
  //    since DEL/S now round-trips through GFM `~~...~~` (see walkChildren
  //    below), a literal `~~` typed by the user (no strikethrough intent at
  //    all) would otherwise silently turn into real strikethrough the next
  //    time the source is re-rendered. Escaping every single `~` is the
  //    simplest deterministic rule that can't under-escape a run of any
  //    length; marked un-escapes `\~` back to a literal `~` on parse either
  //    way, so this is lossless for genuinely single tildes too.
  // `]` mirrors `[` (CRITICAL 2 fix): escaping only `[` leaves an unbalanced
  // literal `]` that breaks bracket pairing in the enclosing link/citation
  // syntax — e.g. an <a> whose label is itself "[text]" would otherwise
  // parse as a stray "[[text]](<a...>...)" instead of one working link.
  function isWordChar(ch) {
    return ch !== undefined && /\w/.test(ch);
  }

  const REFERENCE_SHAPE = /^&#?\w+;/;
  // v3.18.3 K28 (R2): `^` and `$` stay literal too. The reader turns `^x^` into
  // a superscript and `$…$` into a formula (lib/md2doc.js's extensions), and
  // a block holding either is one the editor does not edit in place: typed
  // `x^2^` / `$x^2$` used to be written bare, the save drew the superscript or
  // the formula, the block (a whole table) stopped being editable and the keys
  // typed next went nowhere. A single one cannot open anything, so they are
  // escaped only when the surface holds two or more of the same one outside
  // code (`pairedLiterals()`): `$5` and `2^10` are written as they are.
  // `paired` is that answer, a string of the characters to escape.
  function escapeText(s, paired) {
    let out = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (paired && (c === '^' || c === '$') && paired.indexOf(c) !== -1) { out += '\\' + c; continue; }
      if (c === '\\') { out += '\\\\'; continue; }
      if (c === '`') { out += '\\`'; continue; }
      if (c === '*') { out += '\\*'; continue; }
      if (c === '[') { out += '\\['; continue; }
      if (c === ']') { out += '\\]'; continue; }
      if (c === '<') { out += '&lt;'; continue; }
      if (c === '~') { out += '\\~'; continue; }
      // v3.17.8 D3: an `&` that starts something shaped like a character
      // reference (`&amp;`, `&#38;`, `&x_1;`) is written `\&`, or the reader
      // decodes what the person typed (`a &amp; b` showed `a & b`). The shape
      // is marked's own, `&#?\w+;` (its escape() leaves exactly that alone),
      // so it covers every reference a browser could decode. Any other `&`
      // (`AT&T`, `&copy` with no `;`) is shown as typed and stays bare.
      if (c === '&' && REFERENCE_SHAPE.test(s.slice(i, i + 40))) { out += '\\&'; continue; }
      if (c === '_') {
        const prev = s[i - 1];
        const next = s[i + 1];
        out += (isWordChar(prev) && isWordChar(next)) ? '_' : '\\_';
        continue;
      }
      out += c;
    }
    return out;
  }

  // v3.13.1 T2 (F-1): text a person typed at the start of a paragraph or
  // list-item line that a renderer would read as a block marker. Measured
  // before this: typing `## `, `- `, `> ` or `1. ` at a paragraph start saved
  // the line unescaped, and the next render silently turned the paragraph
  // into a heading, list or quote.
  //
  // Input is escapeText() output, possibly several lines (a hard break's
  // backslash-newline, or a lazy continuation). Each line, after up to three
  // spaces of indent, gets the FIRST matching rule below; nothing else is
  // touched. The list is the decision:
  //   ATX heading      `#`..`######` then space/tab/end   -> `\#…`
  //   bullet           `-` or `+` then space/tab/end      -> `\-…` / `\+…`
  //   blockquote       `>` (no space needed)              -> `\>…`
  //   ordered          1-9 digits, `.` or `)`, space/end  -> `1\.` / `1\)`
  //   setext/rule      a run of `=` or of `-`, alone      -> `\===` / `\---`
  //   spaced rule      3+ `-` with spaces between, alone  -> `\-- -`
  //   table row        `|`                                -> `\|…`
  // `*`, `_`, backtick, `~`, `<` and `[` never get here unescaped
  // (escapeText()). A line whose first character is `\` matches nothing,
  // which is what keeps already-escaped text byte-stable. `-5 dBm` and
  // `1.5 V` match nothing either: the marker must be followed by a space, a
  // tab or the end of the line. Indented code (4+ spaces) is out of scope.
  const BLOCK_START_RULES = [
    { re: /^#{1,6}(?=[ \t]|$)/, fix: (rest) => '\\' + rest },
    { re: /^[-+](?=[ \t]|$)/, fix: (rest) => '\\' + rest },
    { re: /^>/, fix: (rest) => '\\' + rest },
    { re: /^(\d{1,9})([.)])(?=[ \t]|$)/, fix: (rest) => rest.replace(/^(\d{1,9})([.)])/, '$1\\$2') },
    { re: /^(=+|-+)[ \t]*$/, fix: (rest) => '\\' + rest },
    // A thematic break may have spaces between its dashes (`-- -`,
    // `----  -`); the run rule above only sees an unbroken one.
    { re: /^-(?:[ \t]*-){2,}[ \t]*$/, fix: (rest) => '\\' + rest },
    { re: /^\|/, fix: (rest) => '\\' + rest },
  ];
  // v3.17.10 R5: now that comments and raw html come back (commentPiece()),
  // a line can start with one. marked reads a line starting `<!--`, `<?`,
  // `<!X` or `<![CDATA[` as an HTML block whatever follows, and a first line
  // holding nothing but a complete tag as one too, and either ends the
  // paragraph there. Such a leading run moves to the end of its line (before
  // a hard break's backslash). A line holding only such tokens goes, its run
  // joining the last line before it that has text (none: the next one); if it
  // also ended in a hard break, the bare `\` stays as that line (final review
  // #3: put back in front of the backslash, the run started the line again).
  // A comment that spans lines is left where it is. Text never starts with
  // `<` here: escapeText() writes it `&lt;`.
  // Each token stops at its own first terminator (final review #1 / #2: a
  // lazy `[\s\S]*?` let a comment run on to a later `-->`, so
  // `<!-- c --> x <!-- d -->` counted as one invisible run, text included,
  // and the backtracking was exponential in the number of comments).
  const INVISIBLE = '(?:<!--(?:(?!-->)[\\s\\S])*-->|<\\/[A-Za-z][A-Za-z0-9-]*\\s*>|<\\?(?:(?!\\?>)[\\s\\S])*\\?>|<![A-Za-z][^>]*>|<!\\[CDATA\\[(?:(?!\\]\\]>)[\\s\\S])*\\]\\]>)';
  const LEAD_RUN = new RegExp('^(?:' + INVISIBLE + '[ \\t]*)+');
  const ONLY_INVISIBLE = new RegExp('^[ \\t]*((?:' + INVISIBLE + '[ \\t]*)+)(\\\\?)$');
  const STARTS_HTML_BLOCK = /^<(?:!--|\?|![A-Za-z]|!\[CDATA\[)/;
  function beforeHardBreak(line, piece) {
    const bs = /\\*$/.exec(line)[0].length;
    return bs % 2 ? line.slice(0, -1) + piece + '\\' : line + piece;
  }
  function moveInvisibleRuns(md) {
    let lines = md.split('\n');
    if (lines.some((l) => !ONLY_INVISIBLE.test(l))) {
      const kept = [];
      let carry = '';
      let lastText = -1;
      for (const line of lines) {
        const m = ONLY_INVISIBLE.exec(line);
        if (m) {
          const run = m[1].trim();
          if (lastText !== -1) kept[lastText] = beforeHardBreak(kept[lastText], run);
          else carry += run;
          if (m[2]) kept.push('\\');
          continue;
        }
        kept.push(carry ? beforeHardBreak(line, carry) : line);
        carry = '';
        lastText = kept.length - 1;
      }
      lines = kept;
    }
    return lines.map((line) => {
      const ind = /^ {0,3}/.exec(line)[0];
      const rest = line.slice(ind.length);
      if (!STARTS_HTML_BLOCK.test(rest)) return line;
      const m = LEAD_RUN.exec(rest);
      if (!m || m[0].length === rest.length) return line;
      const run = m[0].replace(/[ \t]+$/, '');
      return ind + beforeHardBreak(rest.slice(m[0].length), m[0].slice(run.length) + run);
    }).join('\n');
  }
  function escapeBlockStarts(md) {
    return moveInvisibleRuns(String(md)).split('\n').map((line) => {
      const ind = /^ {0,3}/.exec(line)[0];
      const rest = line.slice(ind.length);
      for (let i = 0; i < BLOCK_START_RULES.length; i++) {
        if (BLOCK_START_RULES[i].re.test(rest)) return ind + BLOCK_START_RULES[i].fix(rest);
      }
      return line;
    }).join('\n');
  }

  // Real contenteditable output wraps plain runs in attribute-less <span>s
  // (Chrome/Firefox formatting artifacts). Those are transparent. A <span>
  // carrying any of these attributes is a real style/class/behavior carrier
  // we don't support yet, so it is reported via `unsupported` instead of
  // unwrapped. Widened (review fix 2026-08-25, IMPORTANT 4) past style/class
  // to the realistic contenteditable/extension attribute set: browsers and
  // editing extensions (spellcheck UI, Grammarly, TinyMCE-style paste) stamp
  // these onto spans that carry real, non-plain-text intent.
  const SPAN_ATTR_PROBE = [
    'style', 'class', 'id', 'data-mce-style', 'data-mce-bogus',
    'dir', 'contenteditable', 'spellcheck', 'lang', 'title',
    'data-gramm', 'data-gramm_editor', 'data-enable-grammarly',
  ];

  function spanHasAttributes(node) {
    for (let i = 0; i < SPAN_ATTR_PROBE.length; i++) {
      const v = node.getAttribute(SPAN_ATTR_PROBE[i]);
      // Deliberate: an attribute present but set to '' (e.g. class="") is
      // treated the same as absent — it carries no actual style/behavior
      // intent, so it shouldn't disqualify the span from being transparent.
      if (v !== null && v !== undefined && v !== '') return true;
    }
    return false;
  }

  // CommonMark code-span fence: the fence must be longer than the longest
  // run of consecutive backticks inside the content, or the fence closes
  // early on that run (CRITICAL 1 fix, verified against marked.parseInline:
  // a fixed 2-backtick fence corrupts content containing "``"). Padding is
  // *required* whenever the content touches the fence boundary with a
  // backtick (verified: unpadded "```x``" fails to parse as code at all);
  // for interior-only backtick runs padding is optional but harmless
  // (verified round-trip-identical either way), so we always pad once a
  // fence is needed — simpler, and preserves the original single-backtick
  // test's exact padded form.
  //
  // `opts.codePipe` (v3.17.6, table cells only): what a '|' in the code text
  // is written as. table-md.js passes a placeholder here and turns it into
  // `\|` after its own whole-cell '&#124;' pass, which must not see it. The
  // fence is measured on the real text; the placeholder holds no backtick.
  function serializeCode(node, opts) {
    const raw = node.textContent;
    const runs = raw.match(/`+/g);
    const longestRun = runs ? Math.max.apply(null, runs.map((r) => r.length)) : 0;
    const body = opts && opts.codePipe !== undefined ? raw.split('|').join(opts.codePipe) : raw;
    if (longestRun === 0) return '`' + body + '`';
    const fence = new Array(longestRun + 2).join('`');
    return fence + ' ' + body + ' ' + fence;
  }

  // IMPORTANT 3 (degrade-never-lose): the citation form only round-trips
  // through md2doc's own citation regex ([^\]\n]+) when the anchor's body
  // is a single plain-text run with no embedded `]`. Nested formatting
  // (childNodes isn't exactly one text node) or a body containing `]`
  // between the outer brackets would either silently flatten real content
  // or emit citation syntax md2doc can't re-parse — so those degrade to
  // unsupported instead of emitting best-effort-but-broken markdown.
  function isCitationEligible(node, text) {
    if (node.childNodes.length !== 1 || node.childNodes[0].nodeType !== 3) return false;
    const inner = text.slice(1, -1);
    return inner.indexOf(']') === -1;
  }

  // The test serializeAnchor() uses to write `[[body]]` (v3.17.7: shared
  // with serializeInline()'s read-back check).
  function isCitationNode(node) {
    const href = typeof node.getAttribute === 'function' ? node.getAttribute('href') : null;
    const text = node.textContent;
    return !!href && href.charAt(0) === '#' && /^\[.*\]$/.test(text) && isCitationEligible(node, text);
  }
  // v3.18.7 B4: marked writes a link's destination through encodeURI, so an
  // edit wrote `#安裝時出現-eacces` back as `#%E5%AE%89…`. A run of escaped
  // bytes that are not ASCII is written as the characters they spell (what the
  // source most likely had); an ASCII escape (`%20`, `%29`) is kept, since the
  // character itself could end the destination; bytes that are not UTF-8 stay.
  function readableHref(href) {
    if (!href || href.indexOf('%') === -1) return href;
    return href.replace(/(?:%[89A-Fa-f][0-9A-Fa-f])+/g, (run) => {
      try {
        return decodeURIComponent(run);
      } catch (e) {
        return run;
      }
    });
  }
  function serializeAnchor(node, unsupported, opts) {
    const href = node.getAttribute('href');
    // A raw HTML anchor (`<a id="ref-x"></a>`, NO href attribute) is not a
    // markdown link: emitting '[label]()' for it erased the anchor on the
    // first edit of its block. Unsupported, so the block keeps its source.
    // An empty href ('' — from '[x]()') is still a link.
    if (href === null) {
      unsupported.push('A');
      return '';
    }
    const text = node.textContent;
    // citation: <a href="#slug">[body]</a> -> [[body]]
    if (href && href.charAt(0) === '#' && /^\[.*\]$/.test(text)) {
      if (isCitationEligible(node, text)) {
        return '[[' + text.slice(1, -1) + ']]';
      }
      unsupported.push('A');
      return '';
    }
    const label = walkChildren(node.childNodes, unsupported, opts).md;
    // v3.18.6 B1: the title (`[t](u "ti")`) was dropped by any edit of the
    // block. Written in double quotes, a `"` or `\` inside escaped; an empty
    // destination needs `<>` for a title to follow it.
    const title = node.getAttribute('title');
    const dest = readableHref(href);
    if (title) {
      return '[' + label + '](' + (dest || '<>') + ' "' + title.replace(/[\\"]/g, '\\$&') + '")';
    }
    return '[' + label + '](' + (dest || '') + ')';
  }

  // (What a mark's own edges must look like -- whitespace and punctuation
  // just inside its delimiters -- is a separate rule, v3.17.5, written above
  // `splitEdges` / `appendPiece` further down.)
  //
  // v3.4.0 / backlog 3 (Ruling T6-7, then a fix-round regression): STRONG
  // and EM each emit a fixed, context-blind '*'-based delimiter for their
  // own tag — '**'/'**' or '*'/'*' — with no awareness of what the
  // accumulated sibling output already ends with. CommonMark scans the
  // *raw character stream*, not the DOM/AST, and a "delimiter run" is a
  // maximal span of identical adjacent characters: when one node's closing
  // '*' is directly followed (no separating character) by the next
  // sibling's opening '*', the two independent single-char delimiter
  // EVENTS silently fuse into one length-2+ RUN in the emitted text, which
  // marked's own flanking/pairing algorithm then matches on its own terms
  // — not necessarily the pairing the DOM implied. Measured (task-8
  // report): DOM `<em><code>code</code></em><em>text</em>` serialized to
  // `*`code`**text*` — the merged `**` is grabbed by marked as its own
  // delimiter run, and the FIRST <em> is dropped entirely, reappearing as
  // two literal '*' characters around the code span on reload.
  //
  // The first version of this fix guarded on ANY trailing '*', which
  // regressed a real journey scenario: `<em>it</em>` immediately followed
  // by `<strong><em>al</em> bold</strong>` — EM's closing 1 star touching
  // STRONG's opening 2+1 stars — serializes WITHOUT any guard to
  // `*it****al* bold**`, which marked already parses correctly as-is
  // (`<em>it</em><strong><em>al</em> bold</strong>`); inserting a comment
  // there changed already-correct bytes for no reason, and
  // editor-journey.test.js caught it. A 100-context sweep (reviewer-built:
  // 5 front contexts × 5 back contexts × the 4 direct EM/STRONG pairings)
  // measured the actual split: SAME-tag adjacency (EM-then-EM,
  // STRONG-then-STRONG) breaks 50/50; CROSS-tag adjacency (EM-then-STRONG,
  // STRONG-then-EM) is correct 50/50 — `*a*` immediately followed by
  // `**b**` is exactly 3 touching stars, which CommonMark's own delimiter
  // matching splits correctly without any help.
  //
  // Fix (task-8 report has the re-measured matrix): guard on the TAG of
  // whichever STRONG/EM most recently closed at THIS sibling level, not on
  // the trailing character. `lastMarkTag` (below) tracks it; a STRONG/EM
  // node inserts `<!-- -->` only when `lastMarkTag` equals its OWN tag.
  // `<!-- -->` contains no '*', so when it does fire it always ends the
  // preceding run and starts a fresh one, regardless of what characters
  // sit on either side — unlike switching to `_`/`__`, which was tried and
  // rejected: `_`-based emphasis carries CommonMark's intraword
  // restriction, and a switched closing `_` glued directly to a following
  // word character (no space) fails to close at all (verified:
  // `*`code`*_text_word` leaves `_text_word` unparsed, while the
  // HTML-comment form parses `text` as EM in the same shape). The comment
  // is inert on read-back too: `walkChildren` only handles nodeType 3
  // (text) and 1 (element) and silently skips anything else (comment nodes
  // are nodeType 8), so it never leaks into canWysiwyg's `unsupported`
  // list or into a later re-serialize — a reparsed document with the
  // comment still in the DOM just re-triggers this same guard on the next
  // save, it does not accumulate.
  //
  // `lastMarkTag` also fixes review Minor 1 (a false trigger on a literal,
  // already-escaped asterisk) as a side effect, with no regex needed: a
  // TEXT node resets `lastMarkTag` to null whenever it contributes any
  // characters at all, because escapeText() unconditionally escapes every
  // literal '*' a user types — a text node's own trailing character is
  // therefore NEVER a live, still-open '*' that a following STRONG/EM
  // could collide with, so there is nothing to compare tags against. The
  // text "a*" (typed literally, no italics intent) followed by an EM was a
  // MORE common false trigger than the real bug under the old last-char
  // check: it inserted a needless `<!-- -->` even though "a\*<em>x</em>"
  // already round-trips correctly on its own.
  //
  // Every OTHER node type that contributes real, non-empty output (CODE,
  // A, BR, DEL/S, U) also resets `lastMarkTag` to null: none of them ever
  // end their own output in a live '*' (backtick, ')'/']]', '>', '~~'
  // respectively), so nothing after them can be touching a star run.
  // Nodes that contribute NOTHING to `out` (an empty text node, a
  // `<span>` carrying attributes, an unrecognized tag pushed to
  // `unsupported`) leave `lastMarkTag` untouched — correctly preserving
  // whatever WAS touching before them, since they added no separating
  // character.
  //
  // DIV and transparent (attribute-less) SPAN are genuine passthroughs —
  // browsers wrap plain runs in bare <span>s, and a top-level <div> line
  // splices its children inline rather than nesting — so `EM` immediately
  // followed by `<span><em>x</em></span>` (or wrapped in a <div>) must
  // still be treated as touching, same-tag EM adjacency: this is exactly
  // the "透明節點覆蓋一點都沒少" requirement the coordinator called out.
  // Both branches therefore propagate the RECURSIVE call's own
  // `lastMarkTag` outward whenever that recursive call actually
  // contributed characters (`inner.md.length`); if it contributed nothing,
  // the DIV/SPAN itself contributed nothing either (SPAN) or only its own
  // leading `<br>` (DIV, non-first segment) — a `<br>` is real, `*`-free
  // output, so it resets to null; truly nothing added at all leaves the
  // incoming `lastMarkTag` untouched, same as any other zero-output node.

  // Walk a sibling list. A top-level <div> is a contenteditable line-break
  // artifact (browsers split lines with <div> rather than <br>), so each
  // <div> boundary after the first emits a <br> and its children are
  // spliced inline, never nested further. Returns `{ md, lastMarkTag }` —
  // `lastMarkTag` is this call's OWN trailing-star-boundary state (see
  // above), needed by DIV/SPAN passthrough and by nothing else: a caller
  // that wraps its own delimiter around a recursive call's content (EM,
  // STRONG, DEL/S, U, the citation label) only ever needs `.md`, because
  // its own outer delimiter is a fixed, known tag regardless of what's
  // nested inside.
  // v3.17.5 M1 + R1: a delimiter run only counts when CommonMark's flanking
  // rule accepts it, and STRONG / EM / DEL used to wrap their content blind.
  // Measured on 4d7669f, all three rendered literal asterisks in the reader:
  //   Delete down to a leading space     `alpha ** charlie** delta`
  //   Ctrl+B on 「引號」                  `前面**「引號」**後面`
  //   Ctrl+B on `charlie ` (with space)  `alpha **charlie **delta`
  // The rule, in marked 14's own classes (whitespace = JS `\s`, punctuation =
  // `\p{P}\p{S}`): the character just INSIDE a run may not be whitespace, and
  // when it is punctuation the character just OUTSIDE must be whitespace,
  // punctuation or the edge of the text.
  //
  // Two fixes, one per half of the rule:
  //   * whitespace inside -> moved outside (`splitEdges`), byte for byte, so
  //     ` charlie` in bold becomes ` **charlie**`; a mark holding nothing
  //     else is no mark at all. A hard break (`\` + newline) at an edge
  //     moves out whole: peeling only its newline would leave the backslash
  //     escaping the delimiter.
  //   * punctuation inside, a word character outside -> `<!-- -->` between
  //     them (`appendPiece`). The comment is the same inert separator the
  //     same-tag guard above uses; marked masks an HTML tag as punctuation,
  //     so the run then has punctuation on both sides, which the rule allows.
  //     Only `*` runs need it: marked's `~~` is not punctuation-flanking
  //     (`~~中文。~~後面` parses), and `_` is never emitted.
  // The punctuation check runs where two pieces are joined, on the bytes
  // themselves, because the character outside a run may belong to a sibling,
  // or to a parent's sibling when the run starts or ends a bare SPAN: every
  // level joins its own pieces, so a run at the edge of a nested call is
  // checked again by its parent. A run's inside is found by skipping its bare
  // `*`s: escapeText() escapes every literal `*`, so a `*` at either end of a
  // piece is a delimiter unless an odd run of backslashes precedes it.
  const FLANK_WS = /\s/;
  // v3.18.8: marked 15 (GFM) leaves `~` out of the punctuation its `*` runs
  // flank on (`_punctuationGfmStrongEm`), so `*`x`*~~a~~` no longer closes the
  // em; to this check `~` is a word character, as it is to the reader.
  const FLANK_PUNCT = /(?!~)[\p{P}\p{S}]/u;
  function isWordish(ch) {
    return ch !== undefined && !FLANK_WS.test(ch) && !FLANK_PUNCT.test(ch);
  }
  function lastCodePoint(s, end) {
    if (end <= 0) return undefined;
    const lo = s.charCodeAt(end - 1);
    if (lo >= 0xdc00 && lo <= 0xdfff && end >= 2) {
      const hi = s.charCodeAt(end - 2);
      if (hi >= 0xd800 && hi <= 0xdbff) return s.slice(end - 2, end);
    }
    return s[end - 1];
  }
  function firstCodePoint(s, start) {
    if (start >= s.length) return undefined;
    return String.fromCodePoint(s.codePointAt(start));
  }
  // The character just inside a leading `*` run, or undefined when `s` does
  // not open with one.
  function openingRunInside(s) {
    let i = 0;
    while (s[i] === '*') i++;
    return i ? firstCodePoint(s, i) : undefined;
  }
  // The character just inside a trailing `*` run, or undefined when `s` does
  // not close with one.
  function closingRunInside(s) {
    let k = 0;
    while (k < s.length && s[s.length - 1 - k] === '*') k++;
    if (!k) return undefined;
    let b = 0;
    while (s[s.length - 1 - k - b] === '\\') b++;
    if (b % 2) return k > 1 ? '*' : undefined; // the run's first `*` is an escaped literal
    return lastCodePoint(s, s.length - k);
  }
  // Two v3.17.5 final-review findings shape the outside characters:
  //   * I2 -- marked reads the character before an opening run as ONE UTF-16
  //     unit (`token.raw.slice(-1)`), so an astral symbol there (📌, \p{So})
  //     is a lone surrogate to it, i.e. a word character. Match that.
  //   * I1 -- a closing run touching the next piece's opening run fuses with
  //     it (`**注意：***斜體*`); the character after the fused run is the one
  //     inside the right piece's run, not its `*`. The opening side needs no
  //     such care: once the left run has closed, marked sees a `*`
  //     (punctuation) before the rest, which the rule accepts.
  function needsFlankSeparator(left, right) {
    if (!left || !right) return false;
    const open = openingRunInside(right);
    if (open !== undefined && FLANK_PUNCT.test(open) && isWordish(left[left.length - 1])) return true;
    const close = closingRunInside(left);
    const after = right[0] === '*' ? openingRunInside(right) : firstCodePoint(right, 0);
    return close !== undefined && FLANK_PUNCT.test(close) && isWordish(after);
  }
  // A `!` right in front of a link would make it a picture. (A footnote mark is none.)
  const LINK_START = /^\[(?!\^[^\]\s]+\](?!\())/;
  function appendPiece(out, piece) {
    if (out[out.length - 1] === '!' && LINK_START.test(piece)) out = out.slice(0, -1) + '\\!';
    return out + (needsFlankSeparator(out, piece) ? '<!-- -->' : '') + piece;
  }
  // `md` -> { lead, core, trail }: whitespace (and whole hard breaks) peeled
  // off both ends of a mark's content.
  function splitEdges(md) {
    let start = 0;
    let end = md.length;
    for (;;) {
      if (start < end && FLANK_WS.test(md[start])) { start++; continue; }
      // a leading `\` is always a hard break's: a literal one is `\\`
      if (md[start] === '\\' && md[start + 1] === '\n' && start + 2 <= end) { start += 2; continue; }
      break;
    }
    for (;;) {
      if (end > start && md[end - 1] === '\n') {
        let b = 0;
        while (end - 2 - b >= start && md[end - 2 - b] === '\\') b++;
        end -= b % 2 ? 2 : 1;
        continue;
      }
      if (end > start && FLANK_WS.test(md[end - 1])) { end--; continue; }
      break;
    }
    return { lead: md.slice(0, start), core: md.slice(start, end), trail: md.slice(end) };
  }

  // ── v3.17.10: bytes the DOM holds, or cannot hold ──────────────────────
  //
  // An HTML comment in the source is a comment node in the editor's DOM, and
  // until v3.17.10 the walk skipped it, so editing the block lost it (D9 in a
  // cell; the same in a paragraph, heading or list item). It is written back
  // now as `<!--data-->`, except a whitespace-only one: that is the guard
  // this walk writes itself (`<!-- -->`), which it decides again every time.
  //
  // Some inline html the browser does not keep at all: a stray end tag
  // (`x</span>`, M-a) is dropped, and a processing instruction, declaration
  // or CDATA section becomes a comment with other text. lib/md2doc.js
  // renders those in edit mode as a placeholder comment, `md2doc-raw:` and
  // the token's bytes URI-encoded, and they are written back as those bytes.
  // Only a payload of one of those shapes is: anything else (a comment that
  // merely starts like a placeholder) stays the comment it is, so a comment
  // can never turn into a tag that shows or runs.
  //
  // The end-tag names a placeholder may carry, shared with lib/md2doc.js so
  // the two ends agree (isDomAbsentEndName). v3.17.11 R2: every valid name
  // that is not one of the HTML parser's "special" elements. A stray end tag
  // of a special name changes the DOM (`</p>` makes an empty paragraph,
  // `</br>` a line break, others close blocks), so the edit page could not
  // show what the reader shows; it is left as it is, and stays lost on an
  // edit. Any other name takes the parser's "any other end tag" step, which
  // stops at the paragraph / heading / list text / cell around it (all
  // special), so the tag is ignored unless an element of its name is open
  // inside that container. lib/md2doc.js rules those cases out before it
  // places a placeholder: a start tag earlier in the container, a markdown
  // mark of that name around it, and, for a FORMATTING name
  // (isFormattingName), a start tag still open anywhere earlier in the
  // document, because the active-formatting list carries one across blocks
  // (`<b>one` + blank line + `two</b>` closes a real b, final review #4).
  // strong / em / a / code are formatting elements too.
  const SPECIAL_NAMES = new Set(('address applet area article aside base basefont bgsound blockquote body br button ' +
    'caption center col colgroup dd details dir div dl dt embed fieldset figcaption figure footer form frame frameset ' +
    'h1 h2 h3 h4 h5 h6 head header hgroup hr html iframe img input keygen li link listing main marquee menu meta nav ' +
    'noembed noframes noscript object ol p param plaintext pre script search section select source style summary ' +
    'table tbody td template textarea tfoot th thead title tr track ul wbr xmp ' +
    'mi mo mn ms mtext annotation-xml foreignobject desc').split(' '));
  const FORMATTING_NAMES = new Set('a b big code em font i nobr s small strike strong tt u'.split(' '));
  function isDomAbsentEndName(name) {
    const n = String(name).toLowerCase();
    return /^[a-z][a-z0-9-]*$/.test(n) && !SPECIAL_NAMES.has(n);
  }
  function isFormattingName(name) { return FORMATTING_NAMES.has(String(name).toLowerCase()); }
  const RAW_PREFIX = 'md2doc-raw:';
  const RAW_SHAPE = /^(?:<\?(?:(?!\?>)[\s\S])*\?>|<![A-Za-z][^>]*>|<!\[CDATA\[(?:(?!\]\]>)[\s\S])*\]\]>)$/;
  const RAW_END = /^<\/([A-Za-z][A-Za-z0-9-]*)\s*>$/;
  function rawShapeOk(r) {
    const m = RAW_END.exec(r);
    return m ? isDomAbsentEndName(m[1]) : RAW_SHAPE.test(r);
  }
  function commentPiece(data) {
    const d = String(data == null ? '' : data);
    if (d.trim() === '') return '';
    if (d.startsWith(RAW_PREFIX)) {
      let r = null;
      try { r = decodeURIComponent(d.slice(RAW_PREFIX.length)); } catch (e) { r = null; }
      if (r !== null && rawShapeOk(r)) return r;
    }
    return '<!--' + d + '-->';
  }

  // v3.17.11 R5 (M-empty): what a surface emptied of text still holds that
  // the walk would write: its comments (an ordinary one and a placeholder;
  // never the walk's own whitespace guard), in document order. '' when there
  // is none. An emptied paragraph is not removed with these; they stay as its
  // lines (client.js), each one its own html block, a blank line between.
  // Final review I1 (R5a): only pieces whose html block ends on their own
  // last line are kept (a comment, a processing instruction, a declaration,
  // CDATA: CommonMark html blocks 2-5, and none can hold its own end marker).
  // A stray end tag goes with the paragraph: alone on a line it is a type-7
  // html block, which runs to the next blank line, so `</span>` over
  // `# Next` swallowed the heading.
  function keptPieces(node) {
    const out = [];
    const visit = (n) => {
      const kids = n.childNodes || [];
      for (let i = 0; i < kids.length; i++) {
        const k = kids[i];
        if (k.nodeType === 8) {
          const piece = commentPiece(k.textContent);
          if (piece && !RAW_END.test(piece)) out.push(piece);
        } else if (k.nodeType === 1) {
          visit(k);
        }
      }
    };
    visit(node);
    return out;
  }
  function keptCommentsMd(node) { return keptPieces(node).join('\n\n'); }

  // v3.17.12 R2 (M-empty-br): a surface the user emptied. No text but
  // whitespace (space, tab, line break; an NBSP is text — a source `&nbsp;`
  // or a typed space, final review I1 / R6b — and so is an ideographic space),
  // and no link or code span (each writes bytes with no text: `[](x)`,
  // `` ` ` ``) and no image. What is left is the placeholder <br> a browser
  // keeps in an emptied contenteditable, a Shift+Enter <br>, empty marks and
  // comments. serializeInline() writes such a surface as its kept pieces only;
  // before, the <br> went out as a literal `<br>` (`- <br>`, `## <br>`,
  // `| <br> |`, measured on 171d432). The paragraph rule in client.js
  // (resolveBurst(), R95) asks the same question (v3.17.12 R3).
  const EMPTY_TEXT = /^[ \t\n\r]*$/;
  function surfaceIsEmptied(node) {
    const kids = (node && node.childNodes) || [];
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      if (k.nodeType === 3) {
        if (!EMPTY_TEXT.test(k.textContent || '')) return false;
      } else if (k.nodeType === 1) {
        if (k.nodeName === 'IMG' || k.nodeName === 'A' || k.nodeName === 'CODE') return false;
        if (!surfaceIsEmptied(k)) return false;
      }
    }
    return true;
  }

  // Code is written as its text, so a picture, a formula or a footnote mark in
  // it would be gone.
  function holdsPart(node) {
    return Array.prototype.some.call(node.childNodes, (n) => n.nodeType === 1 && (n.nodeName === 'IMG' ||
      n.getAttribute('data-md2doc-math') !== null || n.getAttribute('data-md2doc-fn') !== null || holdsPart(n)));
  }
  // What lib/md2doc.js's subscript / superscript rules take between their two marks.
  const MARK_RULE = { '~': /^[^~\s]+$/, '^': /^[^^\s]+$/ };
  function hasOnlyMarkAttribute(node) {
    const n = node.attributes ? node.attributes.length : 0;
    return n === 0 || (n === 1 && node.getAttribute('data-md2doc-mark') !== null);
  }

  function markIsSearchHit(node) {
    if (typeof node.getAttribute !== 'function') return false;
    return (' ' + (node.getAttribute('class') || '') + ' ').indexOf(' search-hit ') !== -1;
  }
  // `ctx` (v3.17.7) says how a STRONG / EM nested inside another STRONG / EM
  // is spelled; see serializeInline(). Absent means the plain `*` spelling.
  // `touching` (v3.17.7) is the mark tag that ends right before these
  // nodes, for a transparent wrapper whose first child may need the
  // same-tag guard against it.
  function walkChildren(nodes, unsupported, opts, ctx, touching) {
    const c = ctx || PLAIN;
    let out = '';
    let firstSegment = true;
    let lastMarkTag = touching || null;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.nodeType === 3) {
        const text = escapeText(node.textContent, opts && opts.paired);
        out = appendPiece(out, text);
        if (text.length) lastMarkTag = null;
        firstSegment = false;
        continue;
      }
      if (node.nodeType === 8) {
        // v3.17.10 R2 / R3: a comment is written back (see commentPiece()).
        // It separates two marks the way the guard does, so the next mark
        // needs no guard of its own.
        const piece = commentPiece(node.textContent);
        if (piece) {
          out = appendPiece(out, piece);
          lastMarkTag = null;
          firstSegment = false;
        }
        continue;
      }
      if (node.nodeType !== 1) continue;
      const name = node.nodeName;
      // v3.28.0: a footnote reference (lib/spec-syntax.js draws it as
      // <sup class="fn" data-md2doc-fn="id" contenteditable="false">[n]</sup>
      // in edit mode). Its number is the render's, never source: it is
      // written back as the reference it was, `[^id]`, whatever it shows.
      if (name === 'SUP' && typeof node.getAttribute === 'function' &&
          node.getAttribute('data-md2doc-fn') !== null) {
        out = appendPiece(out, '[^' + node.getAttribute('data-md2doc-fn') + ']');
        lastMarkTag = null;
        firstSegment = false;
        continue;
      }
      // v3.29.0 (3b): an inline formula chip (lib/md2doc.js draws
      // <span class="ed-math" data-md2doc-math="$…$" contenteditable="false">
      // in edit mode). Its source is written back verbatim, delimiters and
      // all; its KaTeX markup is never walked.
      if (name === 'SPAN' && typeof node.getAttribute === 'function' &&
          node.getAttribute('data-md2doc-math') !== null) {
        out = appendPiece(out, mathChipPiece(node, nodes[i - 1], i === nodes.length - 1));
        lastMarkTag = null;
        firstSegment = false;
        continue;
      }
      // A picture in a line of text (lib/md2doc.js puts its source on it in edit
      // mode; the page shows an embedded copy, whose src is not the source's).
      if (name === 'IMG' && typeof node.getAttribute === 'function' && node.getAttribute('data-md2doc-img')) {
        out = appendPiece(out, node.getAttribute('data-md2doc-img'));
        lastMarkTag = null;
        firstSegment = false;
        continue;
      }
      if (name === 'DIV') {
        let added = '';
        if (!firstSegment) added += '<br>';
        const inner = walkChildren(node.childNodes, unsupported, opts, c);
        added += inner.md;
        out = appendPiece(out, added);
        if (added.length) lastMarkTag = inner.md.length ? inner.lastMarkTag : null;
        firstSegment = false;
        continue;
      }
      if (name === 'MARK' && markIsSearchHit(node)) {
        // v3.14.0 T9: the reader's search paints its hits as this element and
        // it is transient, so it serializes as what it wraps.
        const inner = walkChildren(node.childNodes, unsupported, opts, c, lastMarkTag);
        out = appendPiece(out, inner.md);
        if (inner.md.length) lastMarkTag = inner.lastMarkTag;
        firstSegment = false;
        continue;
      }
      if (name === 'SPAN') {
        if (spanHasAttributes(node)) {
          unsupported.push(name);
        } else if (node.getAttribute('data-md2doc-span') !== null) {
          // v3.17.11 R4 (M-span): a `<span>` the source wrote. lib/md2doc.js
          // marks it in edit mode (an exact `<span>` / `</span>` pair), so it
          // is not the bare span contenteditable leaves behind, which the
          // next branch unwraps; it is written back as the tags it was.
          const inner = walkChildren(node.childNodes, unsupported, opts, c);
          out = appendPiece(out, '<span>' + inner.md + '</span>');
          lastMarkTag = null;
        } else {
          const inner = walkChildren(node.childNodes, unsupported, opts, c, lastMarkTag);
          out = appendPiece(out, inner.md);
          if (inner.md.length) lastMarkTag = inner.lastMarkTag;
        }
        firstSegment = false;
        continue;
      }
      if (name === 'STRONG' || name === 'B' || name === 'EM' || name === 'I') {
        const tag = (name === 'STRONG' || name === 'B') ? 'STRONG' : 'EM';
        const e = splitEdges(walkChildren(node.childNodes, unsupported, opts, c.inner).md);
        if (e.core) {
          // a hoisted leading space already separates two same-tag runs
          const guard = !e.lead && lastMarkTag === tag ? '<!-- -->' : '';
          const delim = c.delims[tag];
          out = appendPiece(out, e.lead + guard + c.before + delim + e.core + delim + c.after + e.trail);
          lastMarkTag = e.trail ? null : tag;
        } else if (e.lead || e.trail) {
          out = appendPiece(out, e.lead + e.trail);
          lastMarkTag = null;
        }
        firstSegment = false;
        continue;
      }
      if (name === 'DEL' || name === 'S') {
        // GFM strikethrough — verified marked (gfm: true, the renderer's own
        // setOptions()) round-trips `~~x~~` to `<del>x</del>`; `<s>` is
        // accepted on input (some contenteditable/paste paths produce it)
        // but the toolbar/serializer always speak DEL, matching what marked
        // itself emits.
        //
        // v3.17.7 N2: two strikethroughs side by side get the same guard as
        // two bolds. `~~a~~~~b~~` reads as ONE del holding `a~~~~b` (measured
        // on 71fedaa: strike `two` right after `~~one~~` wrote exactly that).
        const e = splitEdges(walkChildren(node.childNodes, unsupported, opts, c).md);
        const guard = e.core && !e.lead && lastMarkTag === 'DEL' ? '<!-- -->' : '';
        // A `~x~` at an edge would run into the `~~`.
        if (e.core[0] === '~') e.core = GUARD + e.core;
        if (/(?:^|[^\\])(?:\\\\)*~$/.test(e.core)) e.core += GUARD;
        out = appendPiece(out, e.core ? e.lead + guard + '~~' + e.core + '~~' + e.trail : e.lead + e.trail);
        if (e.core) lastMarkTag = e.trail ? null : 'DEL';
        else if (e.lead || e.trail) lastMarkTag = null;
        firstSegment = false;
        continue;
      }
      if ((name === 'SUB' || name === 'SUP') && hasOnlyMarkAttribute(node)) {
        // `~x~` / `^x^` (lib/md2doc.js says so on the element in edit mode) as
        // they were, where the page's own rule reads them back; the html tag it
        // was, or one whose text no longer fits that rule (a space in it), as the tag.
        const own = node.getAttribute('data-md2doc-mark');
        const md = walkChildren(node.childNodes, unsupported, opts, c).md;
        const e = own ? splitEdges(md) : { lead: '', core: md, trail: '' };
        const tag = name.toLowerCase();
        const short = own && MARK_RULE[own] && MARK_RULE[own].test(e.core);
        if (e.core) {
          const guard = short && !e.lead && own === '~' && lastMarkTag === 'DEL' ? GUARD : '';
          out = appendPiece(out, e.lead + guard + (short ? own + e.core + own : '<' + tag + '>' + e.core + '</' + tag + '>') + e.trail);
          lastMarkTag = null;
        } else if (own === 'empty') {
          out = appendPiece(out, '<' + tag + '></' + tag + '>');
          lastMarkTag = null;
        } else if (e.lead || e.trail) {
          out = appendPiece(out, e.lead + e.trail);
          lastMarkTag = null;
        }
        firstSegment = false;
        continue;
      }
      if (name === 'U') {
        // Underline has no Markdown/GFM syntax at all, so this emits literal
        // inline HTML by design — marked passes raw inline `<u>...</u>`
        // straight through untouched (verified), which is exactly what we
        // want: the rendered output shows an underline, and re-opening the
        // WYSIWYG editor sees the same <u> element back (server-rendered
        // HTML round-trips through the DOM parser the same way STRONG/EM/
        // DEL do). No escaping concern the other marks have: unlike `~`/`*`/
        // backtick, literal `<u>` typed as plain text is already escaped by
        // the `<` -> `&lt;` rule above, so it can never collide with a real
        // toolbar-made underline.
        out = appendPiece(out, '<u>' + walkChildren(node.childNodes, unsupported, opts, c).md + '</u>');
        lastMarkTag = null;
        firstSegment = false;
        continue;
      }
      if (name === 'CODE' && holdsPart(node)) {
        unsupported.push('CODE>IMG');
        firstSegment = false;
        continue;
      }
      if (name === 'CODE') {
        // v3.17.7 N3: two code spans side by side are one span to a reader
        // (`` `one``two` `` is the code "one``two"), so they get a guard too.
        // serializeCode() never writes an empty span, so this always fires
        // between two real ones.
        out = appendPiece(out, (lastMarkTag === 'CODE' ? '<!-- -->' : '') + serializeCode(node, opts));
        lastMarkTag = 'CODE';
        firstSegment = false;
        continue;
      }
      if (name === 'A') {
        out = appendPiece(out, serializeAnchor(node, unsupported, opts));
        lastMarkTag = null;
        firstSegment = false;
        continue;
      }
      if (name === 'BR' && typeof node.getAttribute === 'function' &&
          node.getAttribute('data-ed-tail') === '1') {
        // v3.14.0 T8: the editor's tail <br> (insertBrAtCaret() in client.js)
        // only gives a line break at the end of a surface a line to stand on.
        // It is not content: nothing written, and like an empty text node it
        // leaves lastMarkTag / firstSegment as they were.
        continue;
      }
      if (name === 'BR') {
        // Spec §3.12. Two different things arrive here as the same element:
        //   * a <br> the EDIT-MODE renderer marked (lib/md2doc.js's
        //     renderer.br) as having come from a markdown HARD BREAK — it must
        //     go back out as a hard break, or the block loses a source line;
        //   * every other <br> — one Shift+Enter inserted, one the source
        //     spelled out literally, or the placeholder Chromium leaves behind
        //     when the last character of a surface is deleted — which keeps
        //     emitting the literal '<br>' it always did. That is a round-trip
        //     contract with tests pinning it and it does not move — in a
        //     surface that has text. A surface with none (an EMPTIED one,
        //     surfaceIsEmptied()) never gets here since v3.17.12 (R2):
        //     serializeInline() writes only its comments.
        //
        // BACKSLASH, not two trailing spaces, and the choice is forced rather
        // than stylistic: markdown's other hard-break spelling is two trailing
        // spaces, and this module's own output is checked by
        // assertNoTrailingWhitespace() (gate-compat.test.js's fossilized
        // paperwork-gate contract), while list-md.js additionally trims every
        // emitted line unconditionally. The backslash form clears both and
        // re-lexes to the same `br` token (verified: marked.lexer('- a\\\n  b')
        // gives the item a `br`). The cost, stated in §3.12: a user who wrote
        // two trailing spaces gets a backslash back — on a block they were
        // editing, with the same meaning and the same line count. Untouched
        // blocks are replayed byte-for-byte by §3.4's bystander rule and never
        // reach this code.
        const hardBreak = typeof node.getAttribute === 'function' &&
          node.getAttribute('data-hard-break') === '1';
        out = appendPiece(out, hardBreak ? '\\\n' : '<br>');
        lastMarkTag = null;
        firstSegment = false;
        continue;
      }
      unsupported.push(name);
      firstSegment = false;
    }
    return { md: out, lastMarkTag };
  }

  // ── v3.17.7 N1: check the bytes with the reader's own parser ─────────────
  //
  // A STRONG / EM nested inside another STRONG / EM is written `*` / `**`
  // like any other, and most of the time marked reads that back. Not always:
  // marked's emphasis scan (emStrong in marked 14) walks from an opening run
  // to its closer counting the `*` runs in between, and a run with word
  // characters on both sides is a "mid" run it may skip under the rule of 3.
  // Whether a nested mark survives therefore depends on the characters
  // around its runs. Measured on 71fedaa, each from a toolbar gesture:
  //   `*`c`**i**tal*`                -> the em is lost, its stars show
  //   `*~~a**a**~~*`                 -> `~~` is invisible to that scan
  //   `前面「引號<!-- -->*」**粗**後面，中文*。`
  // while `*a**i**tal*` and `***ital* bold**` read fine. The rules are
  // marked's, so marked decides: serializeInline() writes the bytes as
  // before, parses them, and compares the marks on every character with the
  // DOM it was given. Only when they differ does it try other spellings for
  // the nested marks, in this order, keeping the first that reads back:
  //   1. `__` / `_` for every STRONG / EM inside another (those runs are
  //      not `*`, so the outer scan does not count them);
  //   2. the same with `<!-- -->` on both sides of each such mark (a run
  //      next to `<` is no longer flanked by a word character), then each of
  //      those guards dropped again if the bytes still read back without it.
  // If neither reads back the original bytes are kept: what this release
  // wrote before. Bytes that already read back are never touched, so no
  // file written by an earlier release changes by being opened and saved.
  // A fuzz over random strong / em / del / code trees (inline-md.test.js;
  // 7725 of 20000 read back wrong on 71fedaa) needed nothing beyond step 2.
  //
  // A repaired spelling never keeps `<!--` at the start of a line: marked
  // reads a line-start `<!--` as an HTML block and ends the paragraph there
  // (v3.17.5 C1), and parseInline() cannot see that. It does not have to:
  // the only guards step 2 adds sit before an opening run or after a
  // closing one, and after a newline the character before an opening run
  // is whitespace, which already does what the guard's `>` does (no
  // right-flanking, opening allowed). So a step-2 guard at a line start is
  // dropped before anything is parsed, whether or not the drop pass below
  // runs (re-review: with the pass skipped past 16 guards, one survived
  // after a hard break and the reader cut the paragraph there). The walk
  // itself never writes one (needsFlankSeparator() sees `\n` as a non-word
  // character).
  //
  // The parser is a private `new Marked()` with gfm on and nothing else, in
  // node and in the editor page alike (server.js injects marked's UMD build
  // before this file). The reader's own instance carries the md2doc
  // renderer, whose text hook writes into the render's search index, and
  // its sub / sup / KaTeX extensions only see `~` / `^` / `$`, which this
  // comparison is not about. No parser (a page without marked) means no
  // check: the bytes are written as before.
  const GUARD = '<!-- -->';
  const STAR = { STRONG: '**', EM: '*' };
  const UNDERSCORE = { STRONG: '__', EM: '_' };
  // PLAIN.inner is PLAIN: the spelling every release before this one used.
  const PLAIN = { delims: STAR, before: '', after: '', inner: null };
  PLAIN.inner = PLAIN;
  function spelling(before) {
    const nested = { delims: UNDERSCORE, before, after: before, inner: null };
    nested.inner = nested;
    return { delims: STAR, before: '', after: '', inner: nested };
  }
  const NESTED_UNDERSCORE = spelling('');
  // One character stands in for each step-2 guard until it is decided, so
  // only those guards are ever dropped, never one the walk wrote itself. It
  // must be punctuation to needsFlankSeparator(), as the `<` it stands for
  // is: with a word-like stand-in the walk skips a guard the real bytes need
  // (measured: `ital**<!-- -->_…` lost the `<!-- -->` before its `**`).
  // U+2E3B THREE-EM DASH (\p{Pd}); a block whose text holds one skips step 2.
  const PENDING = '\u2E3B';
  const NESTED_GUARDED = spelling(PENDING);

  let inlineParser; // undefined: not looked up yet; null: none available
  function getInlineParser() {
    if (inlineParser !== undefined) return inlineParser;
    inlineParser = null;
    try {
      let lib = null;
      if (typeof module === 'object' && module.exports && typeof require === 'function') lib = require('marked');
      else if (typeof self !== 'undefined' && self.marked) lib = self.marked;
      if (lib && typeof lib.Marked === 'function') {
        const m = new lib.Marked({ gfm: true, breaks: false });
        inlineParser = (s) => m.parseInline(s);
      }
    } catch (e) {
      inlineParser = null;
    }
    return inlineParser;
  }
  // Tests swap the parser: a function, null to switch the check off, or
  // nothing to go back to the lookup above.
  function setInlineParser(fn) {
    inlineParser = typeof fn === 'function' ? fn : (fn === null ? null : undefined);
  }

  // One entry per non-space character: the character and the sorted set of
  // S(trong) / E(m) / D(el) around it. A code span is one entry holding its
  // text without whitespace (a reader strips one space at each end, and
  // spacing is not what this check is about). Whitespace is left out
  // (splitEdges() moves it across a delimiter on purpose), and so are line
  // breaks, link targets and <u>. A citation is written `[[body]]`, which
  // this private parser (no md2doc extension) reads as that literal text,
  // so its DOM side counts the outer brackets too: without them the two
  // sides never agreed and any block holding a citation was never repaired
  // (final review).
  const MARK_LETTER = { STRONG: 'S', B: 'S', EM: 'E', I: 'E', DEL: 'D', S: 'D' };
  const SPACE = /\s/;
  function domMarks(nodes, marks, out) {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.nodeType === 3) {
        for (const ch of node.textContent) if (!SPACE.test(ch)) out.push(ch + '[' + marks + ']');
        continue;
      }
      if (node.nodeType !== 1) continue;
      if (node.nodeName === 'CODE') { out.push('`' + node.textContent.replace(/\s+/g, '') + '[' + marks + ']'); continue; }
      // v3.29.0: a formula chip is its source, which this private parser
      // (no KaTeX extension) reads as literal text.
      if (node.nodeName === 'SPAN' && node.getAttribute('data-md2doc-math') !== null) {
        for (const ch of node.getAttribute('data-md2doc-math') + MATH_CLOSE) if (!SPACE.test(ch)) out.push(ch + '[' + marks + ']');
        continue;
      }
      if (node.nodeName === 'A' && isCitationNode(node)) {
        for (const ch of '[' + node.textContent + ']') if (!SPACE.test(ch)) out.push(ch + '[' + marks + ']');
        continue;
      }
      // The private parser reads `~x~` as struck and `^x^` as text.
      const mark = (node.nodeName === 'SUB' || node.nodeName === 'SUP') && node.getAttribute('data-md2doc-mark');
      if (mark === '^') out.push('^[' + marks + ']');
      const k = mark === '~' ? 'D' : MARK_LETTER[node.nodeName];
      const inner = k && marks.indexOf(k) === -1 ? (marks + k).split('').sort().join('') : marks;
      domMarks(node.childNodes, inner, out);
      if (mark === '^') out.push('^[' + marks + ']');
    }
    return out;
  }
  const HTML_TAG_MARK = { strong: 'S', em: 'E', del: 'D' };
  const HTML_ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
  function htmlMarks(html) {
    const out = [];
    const open = [];
    let code = null;
    const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>|&(amp|lt|gt|quot|#39);|([^<&]+|[<&])/g;
    const current = () => open.slice().sort().filter((k, i, a) => a.indexOf(k) === i).join('');
    let m;
    while ((m = re.exec(html))) {
      if (m[0].startsWith('<!--')) continue;
      if (m[2]) {
        const tag = m[2].toLowerCase();
        if (tag === 'code') {
          if (m[1]) { out.push('`' + (code || '').replace(/\s+/g, '') + '[' + current() + ']'); code = null; } else code = '';
          continue;
        }
        const k = HTML_TAG_MARK[tag];
        if (!k) continue;
        if (m[1]) { const at = open.lastIndexOf(k); if (at !== -1) open.splice(at, 1); } else open.push(k);
        continue;
      }
      const t = m[3] ? HTML_ENTITY[m[3]] : m[4];
      if (code !== null) { code += t; continue; }
      for (const ch of t) if (!SPACE.test(ch)) out.push(ch + '[' + current() + ']');
    }
    return out;
  }

  // `opts` is optional: `codePipe` is described at serializeCode(),
  // `keepEmptied` (v3.17.12 R6) below. Every caller but table-md.js passes
  // nothing.
  // The characters of `^` / `$` that occur twice or more, unescaped, in the
  // markdown the walk wrote, as escapeText()'s `paired`. Counted on the bytes
  // rather than the text: the reader's superscript and KaTeX rules run across
  // a code span or a link destination next to the text (final review I1:
  // `a^b` before `` `x^y` `` drew `a<sup>b`x</sup>y`), so a `^` / `$` there
  // pairs with one in the text. Only the text's are escaped; code and URLs
  // keep theirs, and with the text's escaped nothing opens there.
  // `md` is the walk without `paired`, so no `\^` in it is an escape the walk
  // wrote: it is code or URL content, where a backslash is literal and the
  // superscript rule still takes the `^` (re-review N1), or a typed backslash.
  // Every `^` counts. A `$` after a backslash does not: KaTeX honours `\$`.
  function pairedLiterals(md) {
    const n = { '^': 0, '$': 0 };
    for (let k = 0; k < md.length; k++) {
      const c = md[k];
      if (c === '^') n[c]++;
      else if (c === '\\') { if (md[k + 1] !== '^') k++; }
      else if (c === '$') n[c]++;
    }
    return (n['^'] > 1 ? '^' : '') + (n['$'] > 1 ? '$' : '');
  }

  // v3.29.0 (3b): a formula chip's source sits between these two private-use
  // characters while the walk runs; serializeInline() takes them out. KaTeX's
  // inline rule (marked-katex-extension) reads `$…$` only after a space (or
  // at the start) and before a space, an end or one of its punctuation
  // marks, so a chip typed against a letter (`為$W$是`) would come back as
  // plain text. The writer puts one space on the side that needs it.
  //
  // Before the chip a space is needed only after plain text: the text token
  // swallows a `$` that does not follow a space, while after any other token
  // (a mark, a link, code, a <br>, the start of a mark's own content) the
  // lexer tries KaTeX's tokenizer right at the `$`. After it, the character
  // that follows must be one of KaTeX's, whatever it is, except at the end of
  // a mark's or a link's content, which marked lexes on its own (so that end
  // is the end of the source). MATH_CLOSE marks a chip whose next character is
  // only known once the walk is done.
  const MATH_CLOSE = '\uF8F1';
  // v3.29.0 (3C): md2doc's inline rule (lib/md2doc.js INLINE_MATH_RULE) also
  // takes a CJK character or fullwidth punctuation on either side, so no
  // space is written there: `為$W$是` is kept as typed. Same class as
  // lib/md2doc.js's CJK_MATH_NEIGHBOUR (a unit row compares them).
  const CJK_MATH_NEIGHBOUR = /[\u2E80-\u2FFF\u3000-\u303F\u3040-\u30FF\u3100-\u312F\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]/;
  const MATH_AFTER_OK = /[\s?!.,:？！。，：]/;
  const MATH_OWN_CONTENT = { STRONG: 1, B: 1, EM: 1, I: 1, DEL: 1, S: 1, A: 1 };
  function mathChipPiece(node, prev, isLast) {
    let piece = node.getAttribute('data-md2doc-math');
    const before = prev && prev.nodeType === 3 ? (prev.textContent || '').slice(-1) : '';
    if (before && /\S/.test(before) && !CJK_MATH_NEIGHBOUR.test(before)) piece = ' ' + piece;
    const parent = node.parentNode;
    const endsOwnContent = isLast && parent && MATH_OWN_CONTENT[parent.nodeName] === 1;
    return endsOwnContent ? piece : piece + MATH_CLOSE;
  }
  function settleMathChips(md) {
    if (md.indexOf(MATH_CLOSE) === -1) return md;
    let out = '';
    for (let i = 0; i < md.length; i++) {
      const c = md[i];
      if (c === MATH_CLOSE) {
        let j = i + 1;
        while (md[j] === MATH_CLOSE) j++;
        const next = md[j];
        if (next !== undefined && !MATH_AFTER_OK.test(next) && !CJK_MATH_NEIGHBOUR.test(next)) out += ' ';
        continue;
      }
      out += c;
    }
    return out;
  }
  function serializeInline(rootEl, opts) {
    const r = serializeInlineWalk(rootEl, opts);
    r.md = settleMathChips(r.md);
    // v3.51.0: the anchors in front of the text (lib/md2doc.js liftLeadAnchor()).
    // They go with the text: a caption emptied is a target deleted.
    const lead = typeof rootEl.getAttribute === 'function' && rootEl.getAttribute('data-md2doc-anchor');
    if (lead && r.md) r.md = lead + r.md;
    return r;
  }
  function serializeInlineWalk(rootEl, opts) {
    opts = Object.assign({}, opts, { paired: '' });
    let unsupported = [];
    let md = walkChildren(rootEl.childNodes, unsupported, opts).md;
    const paired = pairedLiterals(md);
    if (paired) {
      opts.paired = paired;
      unsupported = [];
      md = walkChildren(rootEl.childNodes, unsupported, opts).md;
    }
    // v3.17.12 R2: an emptied surface writes its comments, on one line.
    // Content the walk cannot write is never emptied away. `keepEmptied`
    // (table-md.js, R6) asks for the walk's own bytes instead, to compare a
    // cell with its source field.
    if (!unsupported.length && !(opts && opts.keepEmptied) && surfaceIsEmptied(rootEl)) {
      return { md: keptPieces(rootEl).join(' '), unsupported };
    }
    // The spellings below only differ where a STRONG / EM sits inside another
    // one, so a block without that is written as walked, unparsed: no cost
    // on the per-keystroke shortcut check or for callers that only want
    // `unsupported`.
    if (unsupported.length || !hasNestedStar(rootEl.childNodes, false)) return { md, unsupported };
    const parse = getInlineParser();
    if (!parse) return { md, unsupported };
    const want = domMarks(rootEl.childNodes, '', []).join('|');
    // table-md.js writes a code `|` as its placeholder; the cell shows `|`
    // (GFM drops the `\` of `\|` before the cell is parsed inline).
    const pipe = opts && opts.codePipe;
    const readsBack = (s) => {
      try {
        return htmlMarks(parse(pipe ? s.split(pipe).join('|') : s)).join('|') === want;
      } catch (e) {
        return false;
      }
    };
    if (readsBack(md)) return { md, unsupported };
    const one = walkChildren(rootEl.childNodes, [], opts, NESTED_UNDERSCORE).md;
    if (readsBack(one)) return { md: one, unsupported };
    if (domText(rootEl.childNodes).indexOf(PENDING) === -1) {
      const parts = walkChildren(rootEl.childNodes, [], opts, NESTED_GUARDED).md.split(PENDING);
      // guard k sits right after parts[k]; none is kept at a line start
      let before = '';
      const keep = parts.slice(1).map((_, k) => {
        before += parts[k];
        return !/(^|\n)[ \t]*$/.test(before);
      });
      const build = () => parts.reduce((acc, part, i) =>
        (i ? acc + (keep[i - 1] ? GUARD : '') : '') + part, '');
      if (readsBack(build())) {
        // Each drop is one more parse of the whole block. Past a handful of
        // guards keep them all: correct bytes, a few extra `<!-- -->`
        // (final review measured 400 repaired marks at 3.4 s otherwise).
        for (let i = 0; i < keep.length && keep.length <= MAX_GUARDS_TO_DROP; i++) {
          if (!keep[i]) continue;
          keep[i] = false;
          if (!readsBack(build())) keep[i] = true;
        }
        return { md: build(), unsupported };
      }
    }
    return { md, unsupported };
  }
  const MAX_GUARDS_TO_DROP = 16;
  const STAR_TAGS = { STRONG: 1, B: 1, EM: 1, I: 1 };
  // Whether a STRONG / EM sits inside another one, through any wrapper the
  // walk spells with the context it was given (not CODE, not a link label).
  function hasNestedStar(nodes, inStar) {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.nodeType !== 1 || node.nodeName === 'CODE' || node.nodeName === 'A') continue;
      const star = STAR_TAGS[node.nodeName] === 1;
      if (star && inStar) return true;
      if (hasNestedStar(node.childNodes, inStar || star)) return true;
    }
    return false;
  }
  function domText(nodes) {
    let s = '';
    for (let i = 0; i < nodes.length; i++) s += nodes[i].textContent || '';
    return s;
  }

  function canWysiwyg(rootEl) {
    return serializeInline(rootEl).unsupported.length === 0;
  }

  // v3.15.0 T5 (D15): what the URL field writes into an href. serializeAnchor
  // puts the href into `[text](href)` unescaped, so a space or a parenthesis
  // would end the destination early; those and angle brackets are
  // percent-encoded. A bare host gets https://; anything that already names a
  // scheme, an anchor or a path is kept.
  function normalizeHref(raw) {
    let h = String(raw == null ? '' : raw).trim();
    if (h === '') return '';
    if (!/^([a-z][a-z0-9+.-]*:|#|\/|\.\/|\.\.\/)/i.test(h)) h = 'https://' + h;
    return h.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29')
      .replace(/</g, '%3C').replace(/>/g, '%3E');
  }

  // A clipboard text that is exactly one http(s) URL (the address bar adds a
  // trailing newline, some pages surrounding spaces).
  function isPastedUrl(text) {
    return /^https?:\/\/\S+$/.test(String(text == null ? '' : text).trim());
  }

  // ── v3.17.0 T7 (D17): the image paragraph ───────────────────────────────
  // A paragraph that is one `![alt](dest "title")` and nothing else. scanImage
  // finds the three spans a rewrite may touch (the alt between the brackets,
  // the destination, everything else is left byte-for-byte): the title with
  // its quote style and the whitespace around it, the leading and trailing
  // whitespace of the line. A linked image, a reference image (`![a][r]`),
  // text around the image or a second image is not one.
  function scanImage(text) {
    const s = String(text == null ? '' : text);
    const m = /^[ \t]*!\[/.exec(s);
    if (!m) return null;
    let i = m[0].length;
    const altStart = i;
    let depth = 0;
    for (; i < s.length; i++) {
      const c = s[i];
      if (c === '\\') { i++; continue; }
      if (c === '\n') return null;
      if (c === '[') depth++;
      else if (c === ']') { if (depth === 0) break; depth--; }
    }
    if (i >= s.length || s[i] !== ']') return null;
    const altEnd = i;
    i++;
    if (s[i] !== '(') return null;
    i++;
    while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
    const destStart = i;
    let angle = false;
    let destEnd;
    if (s[i] === '<') {
      angle = true;
      i++;
      for (; i < s.length; i++) {
        const c = s[i];
        if (c === '\\') { i++; continue; }
        if (c === '\n' || c === '<') return null;
        if (c === '>') break;
      }
      if (i >= s.length) return null;
      destEnd = i + 1;
      i = destEnd;
    } else {
      let parens = 0;
      for (; i < s.length; i++) {
        const c = s[i];
        if (c === '\\') { i++; continue; }
        if (c === ' ' || c === '\t' || c === '\n') break;
        if (c === '(') parens++;
        else if (c === ')') { if (parens === 0) break; parens--; }
      }
      if (parens !== 0) return null;
      destEnd = i;
    }
    let j = i;
    while (j < s.length && (s[j] === ' ' || s[j] === '\t')) j++;
    let title = null;
    let titleStart = -1;
    let titleEnd = -1;
    if (j > i && j < s.length && (s[j] === '"' || s[j] === "'" || s[j] === '(')) {
      titleStart = j;
      const close = s[j] === '(' ? ')' : s[j];
      let k = j + 1;
      for (; k < s.length; k++) {
        if (s[k] === '\\') { k++; continue; }
        if (s[k] === close) break;
      }
      if (k >= s.length) return null;
      title = s.slice(j, k + 1);
      titleEnd = k + 1;
      j = k + 1;
      while (j < s.length && (s[j] === ' ' || s[j] === '\t')) j++;
    }
    if (s[j] !== ')') return null;
    const tail = s.slice(j + 1);
    if (!/^[ \t]*$/.test(tail)) return null;
    return { s, altStart, altEnd, destStart, destEnd, angle, title, titleStart, titleEnd };
  }

  // v3.17.3 A3: marked keeps a backslash before anything but [ and ] in an
  // image's alt (measured, marked 14: `a\`b` renders alt a\`b, `x\\y` renders
  // x\\y), and an unbalanced backtick in the brackets turns the whole image
  // into a code span. So only [ and ] are backslash-escaped; the backtick,
  // the ampersand and the backslash are written as the character references
  // the browser reads back as the same character. The reader side below
  // undoes those, plus the backslash escapes older files hold.
  // Final review M2 (R25 / R7), widened by v3.17.4 E1 (R10): every character
  // reference the reader decodes — marked passes them into the alt attribute
  // untouched and the browser decodes them — so the field shows what the
  // reader shows. A decimal or hex number needs no table. A name goes through
  // the installed decoder (the client installs one that asks the page itself,
  // so every name the browser knows decodes); with none installed, the six
  // names amp, lt, gt, quot, apos and nbsp. A name the decoder does not know
  // stays as written in the field, and is written so that it renders as that
  // text. An edited alt is written as the decoded character itself.
  const ALT_ESCAPE = { '[': '\\[', ']': '\\]', '&': '&amp;', '`': '&#96;', '\\': '&#92;' };
  const ALT_NAMED_CHAR = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
  const defaultNamedReference = (name) => ALT_NAMED_CHAR[name];
  let namedReference = defaultNamedReference;
  function setNamedReferenceDecoder(fn) { namedReference = typeof fn === 'function' ? fn : defaultNamedReference; }
  const ALT_UNESCAPE = /\\([!-\/:-@\[-`{-~])|&(?:#([0-9]+)|#[xX]([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]*));/g;
  // A number the HTML parser would not give as itself (zero, a surrogate,
  // past U+10FFFF) is U+FFFD there, so it is here too.
  function altCodePoint(n) {
    return n === 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff) ? '\ufffd' : String.fromCodePoint(n);
  }
  function altUnescape(m, c, dec, hex, name) {
    if (c !== undefined) return c;
    if (dec !== undefined) return altCodePoint(parseInt(dec, 10));
    if (hex !== undefined) return altCodePoint(parseInt(hex, 16));
    const r = namedReference(name);
    return typeof r === 'string' ? r : m;
  }

  function parseImageParagraph(text) {
    const f = scanImage(text);
    if (!f) return null;
    const rawAlt = f.s.slice(f.altStart, f.altEnd);
    const rawDest = f.s.slice(f.destStart, f.destEnd);
    return {
      alt: rawAlt.replace(ALT_UNESCAPE, altUnescape),
      dest: f.angle ? rawDest.slice(1, -1) : rawDest,
      title: f.title,
      // v3.27.0 (10A): the title as text (the figure's caption): its quotes
      // off, its backslash escapes undone, '' when there is none.
      caption: f.title === null ? '' : f.title.slice(1, -1).replace(/\\([!-\/:-@[-`{-~])/g, '$1'),
      angle: f.angle,
    };
  }

  // Alt and/or destination replaced, everything else kept. `alt` is plain text
  // (the characters that would end or bend the brackets are escaped, see
  // ALT_ESCAPE); `dest` is written as given, so the caller makes it
  // markdown-ready — an angle-bracketed original loses its brackets.
  function rewriteImage(text, patch) {
    const f = scanImage(text);
    if (!f) return String(text == null ? '' : text);
    const p = patch || {};
    let out = f.s.slice(0, f.altStart);
    out += typeof p.alt === 'string' ? p.alt.replace(/[\\\[\]&`]/g, (c) => ALT_ESCAPE[c]) : f.s.slice(f.altStart, f.altEnd);
    out += f.s.slice(f.altEnd, f.destStart);
    out += typeof p.dest === 'string' ? p.dest : f.s.slice(f.destStart, f.destEnd);
    // v3.27.0 (10A): `title` is plain text too (the caption): '' takes the
    // title away with the space before it, anything else is written in double
    // quotes, a backslash or a quote in it escaped.
    if (typeof p.title === 'string') {
      out += p.title === '' ? '' : ' "' + p.title.replace(/[\\"]/g, '\\$&') + '"';
      out += f.s.slice(f.title === null ? f.destEnd : f.titleEnd);
      return out;
    }
    out += f.s.slice(f.destEnd);
    return out;
  }

  // ── v3.24.0: inline Markdown typed into a surface ─────────────────────
  // The text before the caret (one text node's, so no mark lies inside it),
  // ending in the character just typed. When that character closes one of
  // `**x**`, `*x*`, `~~x~~`, `` `x` ``, `[text](url)` or `![text](path)`, the answer is where
  // the construct starts and what it becomes; the editor swaps those
  // characters for the formatting (page/typed-marks.js, wireInlineShortcuts()).
  //
  // The rules are CommonMark's inner ones: the text inside a `*` or `~` pair
  // neither starts nor ends with whitespace and holds no delimiter of its
  // own; a code span holds no backtick and is not blank; a link's text and
  // destination are not empty and the destination holds no space. A
  // backslash before the opening delimiter keeps it literal, and so does the
  // same delimiter right before it (`***`, a third backtick). A `*` pair is
  // also not a mark with a letter or a digit right before or right after it
  // (`16*1024*8` is a product). CJK text is asked nothing: it runs into its
  // delimiters with no space (`中文**粗體**中文`), and the serializer's own
  // flanking guard (needsFlankSeparator()) writes such a mark so it reads
  // back as typed, punctuation inside included (`**「重要」**後`).
  const TYPED_MARKS = [
    { tag: 'STRONG', re: /(^|[^*\\])(\*\*([^*\s]|[^*\s][^*]*[^*\s])\*\*)$/ },
    { tag: 'DEL', re: /(^|[^~\\])(~~([^~\s]|[^~\s][^~]*[^~\s])~~)$/ },
    { tag: 'EM', re: /(^|[^*\\])(\*([^*\s]|[^*\s][^*]*[^*\s])\*)$/ },
    { tag: 'CODE', re: /(^|[^`\\])(`([^`]*[^`\s][^`]*)`)$/ },
    { tag: 'A', re: /(^|[^!\\\]])(\[([^\[\]]*[^\[\]\s][^\[\]]*)\]\(([^()\s]+)\))$/ },
    { tag: 'IMG', re: /(^|[^\\\[])(!\[([^\[\]]*)\]\(([^()\s]+)\))$/ },
  ];
  const CJK_LETTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;
  // Whether `ch`, right outside a typed `*x*`, keeps it plain text (`16*1024*8`).
  function gluesToStar(ch) { return !!ch && /[\p{L}\p{N}]/u.test(ch) && !CJK_LETTER.test(ch); }
  function typedInlineMark(before, after) {
    const s = String(before == null ? '' : before);
    for (let i = 0; i < TYPED_MARKS.length; i++) {
      const m = TYPED_MARKS[i].re.exec(s);
      if (!m) continue;
      const out = { start: m.index + m[1].length, tag: TYPED_MARKS[i].tag, text: m[3] };
      // A backtick left open before this pair is the one the closing backtick
      // pairs with (`a` typed elsewhere, then ` and `): no code span here.
      if (out.tag === 'CODE' && (s.slice(0, out.start).split('`').length - 1) % 2) return null;
      if (out.tag === 'EM' &&
          (gluesToStar(Array.from(s.slice(0, out.start)).pop()) || gluesToStar(Array.from(String(after || ''))[0]))) return null;
      if (out.tag === 'A' || out.tag === 'IMG') out.href = m[4];
      return out;
    }
    return null;
  }
  // A paste that is one link or one picture, whole, is what typing it would be.
  function pastedInlineMark(words) {
    const m = typedInlineMark(String(words).trim());
    return m && m.start === 0 && (m.tag === 'A' || m.tag === 'IMG') ? m : null;
  }

  // ── v3.28.0: a blockquote / callout edited in place ──────────────────
  // The edit page arms a top-level blockquote's body (`.ed-quote-body`,
  // lib/md2doc.js) when every child is a paragraph. Its text is each
  // paragraph serialized like a paragraph block (line starts escaped),
  // paragraphs joined by a blank line; an empty paragraph (an Enter that
  // left one behind) is not written. A plain quote whose first text is
  // `[!NOTE]` & co. gets that bracket escaped, or it would read back as a
  // callout. quoteBlockText() adds the `> ` column and the callout's own
  // marker line, written as the file had it.
  const QUOTE_CALLOUT_MARK = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/i;
  function quoteParagraphs(bodyEl) {
    const out = [];
    const nodes = bodyEl.childNodes;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.nodeType === 3 && /^[ \t\n\r]*$/.test(n.data)) continue;
      if (n.nodeType === 8) continue;
      out.push(n);
    }
    return out;
  }
  // v3.32.0: a body may also hold lists (tight, items of inline text and
  // one sublist at the end) and fenced code. A list is written in the
  // style the file already uses (`data-ed-list-style` on the body, from
  // quoteListStyleOf() over the quote's own lines: bullet, ordered
  // delimiter, 1. 2. 3. or 1. 1. 1., the sublist indent, whether a list
  // follows a paragraph with no blank line). A code block is an island the
  // body never edits: its fence is written back verbatim from
  // `data-ed-fence` (the in-place code edit writes its own lines). Anything
  // else (a table, raw HTML, a callout inside) is
  // unsupported, so the block keeps MD 原始碼.
  const QUOTE_LIST_STYLE_DEFAULT = { bullet: '-', delim: '.', same: false, nest: 'content', tight: false, taskX: 'x', qtight: false };
  const QUOTE_ITEM_LINE = /^( *)([-*+]|\d{1,9}[.)])(?: |$)/;
  // v3.35.0: `srcLines` may hold a nested quote's lines (`> …` after the
  // outer column): the list style is read with every marker taken off, and
  // `qtight` says the file writes two markers as `>>` (`rawLines`, the quote's
  // own lines with their outer column, when the caller has them).
  function quoteListStyleOf(srcLines, rawLines) {
    const s = Object.assign({}, QUOTE_LIST_STYLE_DEFAULT);
    if ((rawLines || []).some((l) => /^(?: {0,3}> ?)*>>/.test(String(l)))) s.qtight = true;
    srcLines = srcLines.map((l) => String(l).replace(/^(?: {0,3}> ?)+/, ''));
    const items = [];
    srcLines.forEach((l, i) => { const m = QUOTE_ITEM_LINE.exec(l); if (m) items.push({ i, ind: m[1].length, mark: m[2] }); });
    const done = srcLines.map((l) => /^ *(?:[-*+]|\d{1,9}[.)]) \[([xX])\]/.exec(l)).find(Boolean);
    if (done) s.taskX = done[1];
    const b = items.find((it) => /^[-*+]$/.test(it.mark));
    if (b) s.bullet = b.mark;
    const ords = items.filter((it) => /\d/.test(it.mark));
    if (ords.length) s.delim = ords[0].mark.slice(-1);
    if (ords.length >= 2 && ords[0].ind === ords[1].ind && ords[0].mark === ords[1].mark) s.same = true;
    for (let k = 1; k < items.length; k++) {
      const prev = items[k - 1];
      if (items[k].ind > prev.ind) {
        const d = items[k].ind - prev.ind;
        s.nest = d === prev.mark.length + 1 ? 'content' : d;
        break;
      }
    }
    for (let k = 0; k < items.length; k++) {
      const before = srcLines[items[k].i - 1];
      if (items[k].i > 0 && before.trim() !== '' && !QUOTE_ITEM_LINE.test(before) && !/^[ \t]/.test(before) &&
          !/^ {0,3}(`{3,}|~{3,})/.test(before)) { s.tight = true; break; }
    }
    return s;
  }
  function quoteListStyle(bodyEl) {
    let s = null;
    try { s = JSON.parse((bodyEl.getAttribute && bodyEl.getAttribute('data-ed-list-style')) || 'null'); } catch (e) { s = null; }
    return Object.assign({}, QUOTE_LIST_STYLE_DEFAULT, s || {});
  }
  const QUOTE_BLANK = /^[ \t\n\r]*$/;
  const QUOTE_ITEM_BLOCKS = /^(P|DIV|PRE|BLOCKQUOTE|TABLE|INPUT|H[1-6]|HR|UL|OL)$/;
  // v3.34.0: an item's own text, wherever the page keeps it: straight in the
  // <li>, in its one <p> (a loose list), and for a task item after its
  // `.ed-li-check` (the client's checkbox, client.js prepareQuoteBody()) in
  // `span.task-text`. `task` is null, ' ' or 'x'; `loose` says the <p> was there.
  function quoteHasClass(n, c) {
    return n && n.nodeType === 1 && (' ' + ((n.getAttribute && n.getAttribute('class')) || '') + ' ').indexOf(' ' + c + ' ') !== -1;
  }
  function quoteTrim(nodes) {
    let own = nodes;
    while (own.length && own[own.length - 1].nodeType === 3 && QUOTE_BLANK.test(own[own.length - 1].textContent)) own = own.slice(0, -1);
    while (own.length && own[0].nodeType === 3 && QUOTE_BLANK.test(own[0].textContent)) own = own.slice(1);
    return own;
  }
  function quoteItemOwn(li) {
    const kids = Array.prototype.slice.call(li.childNodes);
    const cut = kids.findIndex((k) => k.nodeType === 1 && (k.nodeName === 'UL' || k.nodeName === 'OL'));
    let own = quoteTrim(cut < 0 ? kids : kids.slice(0, cut));
    let loose = false;
    let task = null;
    if (own.length === 1 && own[0].nodeType === 1 && own[0].nodeName === 'P') {
      loose = true;
      own = quoteTrim(Array.prototype.slice.call(own[0].childNodes));
    }
    if (own.length && quoteHasClass(own[0], 'ed-li-check')) {
      task = own[0].getAttribute('data-checked') === '1' ? 'x' : ' ';
      own = quoteTrim(own.slice(1));
      if (own.length === 1 && own[0].nodeType === 1 && own[0].nodeName === 'SPAN' && quoteHasClass(own[0], 'task-text')) {
        own = Array.prototype.slice.call(own[0].childNodes);
      }
    }
    const after = cut < 0 ? [] : kids.slice(cut + 1).filter((k) => k.nodeType !== 8 &&
      !(k.nodeType === 3 && QUOTE_BLANK.test(k.textContent)));
    return { own, sub: cut < 0 ? null : kids[cut], after, task, loose };
  }
  function serializeQuoteList(listEl, indent, style, out, unsupported) {
    const ordered = listEl.nodeName === 'OL';
    const start = ordered ? (parseInt(listEl.getAttribute && listEl.getAttribute('start'), 10) || 1) : 0;
    const items = quoteParagraphs(listEl);
    if (!items.length) { unsupported.push(listEl.nodeName); return; }
    // A loose list (any item kept in a <p>) has a blank line between items.
    const loose = items.some((li) => li.nodeType === 1 && li.nodeName === 'LI' && quoteItemOwn(li).loose);
    items.forEach((li, i) => {
      if (li.nodeType !== 1 || li.nodeName !== 'LI') { unsupported.push(li.nodeType === 1 ? li.nodeName : 'TEXT'); return; }
      const parts = quoteItemOwn(li);
      if (loose && i > 0) out.push('');
      parts.after.forEach((k) => unsupported.push('LI>' + (k.nodeType === 1 ? k.nodeName : 'TEXT')));
      parts.own.forEach((k) => { if (k.nodeType === 1 && QUOTE_ITEM_BLOCKS.test(k.nodeName)) unsupported.push('LI>' + k.nodeName); });
      const proxy = { nodeType: 1, nodeName: 'LI', childNodes: parts.own,
        get textContent() { return parts.own.map((c) => c.textContent).join(''); } };
      const r = serializeInline(proxy);
      r.unsupported.forEach((u) => unsupported.push(u));
      const marker = ordered ? String(style.same ? start : start + i) + style.delim : style.bullet;
      let body = escapeBlockStarts(r.md.replace(/\n+$/, ''));
      // A plain item whose text reads as a task box keeps it as text.
      if (parts.task === null) body = body.replace(/^\[([ xX])\](?=[ \t]|$)/, '\\[$1]');
      const text = body.split('\n');
      const box = parts.task === null ? '' : ' [' + (parts.task === 'x' ? style.taskX : ' ') + ']';
      const cont = ' '.repeat(indent + marker.length + 1);
      out.push(' '.repeat(indent) + marker + box + (text[0] === '' ? '' : ' ' + text[0]));
      text.slice(1).forEach((l) => out.push(l === '' ? '' : cont + l));
      if (parts.sub) {
        serializeQuoteList(parts.sub, style.nest === 'content' ? indent + marker.length + 1 : indent + Number(style.nest),
          style, out, unsupported);
      }
    });
  }
  function serializeQuoteBody(bodyEl, inherited) {
    const unsupported = [];
    const style = inherited || quoteListStyle(bodyEl);
    const parts = [];
    quoteParagraphs(bodyEl).forEach((n) => {
      if (n.nodeType === 1 && n.nodeName === 'P') {
        const r = serializeInline(n);
        r.unsupported.forEach((u) => unsupported.push(u));
        if (r.md !== '') parts.push({ kind: 'p', md: escapeBlockStarts(r.md) });
        return;
      }
      if (n.nodeType === 1 && (n.nodeName === 'UL' || n.nodeName === 'OL')) {
        const out = [];
        serializeQuoteList(n, 0, style, out, unsupported);
        if (out.length) parts.push({ kind: 'list', tag: n.nodeName, md: out.join('\n') });
        return;
      }
      const fence = n.nodeType === 1 && n.getAttribute ? n.getAttribute('data-ed-fence') : null;
      if (fence !== null && fence !== undefined) { parts.push({ kind: 'code', md: fence }); return; }
      // v3.35.0: a nested quote is a body of its own (paragraphs, lists,
      // code, quotes deeper still), written with one more `>` column. One
      // whose every paragraph is empty writes nothing and goes.
      if (n.nodeType === 1 && n.nodeName === 'BLOCKQUOTE' && !quoteHasClass(n, 'callout')) {
        const inner = serializeQuoteBody(n, style);
        inner.unsupported.forEach((u) => unsupported.push('BLOCKQUOTE>' + u));
        if (inner.md !== '') parts.push({ kind: 'quote', md: quoteNestLines(escapeCalloutMark(inner.md), style.qtight) });
        return;
      }
      unsupported.push(n.nodeType === 1 ? n.nodeName : 'TEXT');
    });
    // A list right after a paragraph keeps the file's own spacing; two lists
    // of one kind side by side (an empty paragraph between them went) are
    // one list again, never a loose one.
    let md = '';
    parts.forEach((p, i) => {
      const prev = parts[i - 1];
      if (prev) {
        const join = p.kind === 'list' && ((prev.kind === 'list' && prev.tag === p.tag) || (prev.kind === 'p' && style.tight));
        md += join ? '\n' : '\n\n';
      }
      md += p.md;
    });
    return { md, unsupported };
  }
  // A plain quote whose first text is `[!NOTE]` & co. gets that bracket
  // escaped, or it would read back as a callout.
  function escapeCalloutMark(md) {
    return String(md).replace(/^\[(?=!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|$))/i, '\\[');
  }
  // v3.35.0: one `>` column before every line, a bare `>` on an empty one.
  // `tight` is the file's `>>` spelling (no space between two markers,
  // quoteListStyleOf()'s `qtight`); otherwise `> >`.
  function quoteNestLines(md, tight) {
    return String(md).split('\n').map((l) => (l === '' ? '>' : (tight && l[0] === '>' ? '>' : '> ') + l)).join('\n');
  }
  // `bodyEl` (optional) is the body the text came from: its style says how a
  // nested quote's markers are spelled.
  function quoteBlockText(md, marker, bodyEl) {
    let body = String(md);
    if (!marker) body = escapeCalloutMark(body);
    const lines = body === '' ? [] : quoteNestLines(body, bodyEl ? quoteListStyle(bodyEl).qtight : false).split('\n');
    if (marker) lines.unshift(marker);
    return lines.length ? lines.join('\n') : '>';
  }

  return { typedInlineMark, pastedInlineMark, gluesToStar, serializeInline, isDomAbsentEndName, isFormattingName, keptCommentsMd, surfaceIsEmptied, canWysiwyg, serializeQuoteBody, quoteBlockText, quoteListStyleOf, quoteNestLines, QUOTE_CALLOUT_MARK, escapeText, escapeBlockStarts, normalizeHref, isPastedUrl, parseImageParagraph, rewriteImage, setNamedReferenceDecoder, setInlineParser };
});
