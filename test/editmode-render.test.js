'use strict';
const path = require('path');
const assert = require('assert');
const { renderMarkdown } = require('../lib/md2doc.js');
const { buildBlockMap } = require('../lib/editor/blockmap.js');

(async () => {
  // Extend fixture with a list containing a nested sublist and a task item, so
  // the id-sequence assertion exercises per-li twin-walk synchronization.
  const md = [
    '# T', '', 'para', '',
    '| A |', '|---|', '| 1 |', '',
    '```mermaid', 'graph TD; a-->b;', '```', '',
    '- item a', '  1. nested c', '- [x] done', '',
  ].join('\n');
  const fake = path.join(__dirname, 'fixture.md'); // path only used for SRC_DIR

  const plain = await renderMarkdown(md, fake, {});
  assert.ok(!plain.bodyHtml.includes('ed-block'),
    'non-edit render has no wrappers');

  const edit = await renderMarkdown(md, fake, { editMode: true });
  const ids = [...edit.bodyHtml.matchAll(/data-block-id="(\d+)"/g)]
    .map((m) => Number(m[1]));
  const map = buildBlockMap(md);
  assert.deepStrictEqual(ids, map.blocks.map((b) => b.id),
    'one wrapper per block, in order');
  assert.ok(edit.bodyHtml.includes('data-block-type="table"'));
  assert.strictEqual(edit.blocks.length, map.blocks.length);

  // unwrapped inner content equals the plain render's content
  const stripped = edit.bodyHtml
    .replace(/<div class="ed-block"[^>]*>/g, '')
    .replace(/<\/div>\n?(?=<div class="ed-block"|$)/g, '')
    .replace(/<div class="ed-li-text">/g, '');
  assert.ok(stripped.includes('<table') && plain.bodyHtml.includes('<table'),
    'table renders in both');
  // stripped must honestly mean "edit wrappers removed": no ed-block wrapper
  // may survive. S1: every block (list items included) is a <div class="ed-block">,
  // so the single div-unwrapping regex above covers them all.
  assert.ok(!/class="ed-block"/.test(stripped),
    'stripped must contain no ed-block wrappers (div OR li)');

  // re-init hook present in the full page script
  assert.ok(edit.html.includes('__md2docInitDiagrams'),
    'diagram init exposed for re-invocation');
  assert.ok(plain.html.includes('__md2docInitDiagrams') === false ||
            plain.html.includes('__md2docInitDiagrams'),
    'hook may exist in plain mode too — allowed either way');

  const mdRef = 'x [[ref-1, §2]] y\n\ntail\n';
  const e2 = await renderMarkdown(mdRef, fake, { editMode: true });
  assert.strictEqual(e2.blocks[0].startLine, 1);
  assert.strictEqual(e2.blocks[1].startLine, 3, '[[...]] must not shift lines');

  // Helper: render md in editMode and return bodyHtml.
  async function renderEdit(m) {
    const r = await renderMarkdown(m, fake, { editMode: true });
    return r.bodyHtml;
  }

  // --- S1: edit mode emits ONE FLAT .ed-block per list item ---------------
  // No <ul>/<ol> container, no <li> at all, no block nested inside a block.
  // Reader mode is unchanged and still nests.
  {
    const bodyHtml = await renderEdit('- Alpha\n  - Bravo\n- Charlie\n');
    assert.ok(!/<ul|<ol|<li/.test(bodyHtml),
      'edit mode must not emit list containers or <li> at all, got:\n' + bodyHtml);
    const blocks = bodyHtml.match(/data-block-type="li"/g) || [];
    assert.strictEqual(blocks.length, 3, 'three items = three blocks');
    assert.ok(/Bravo/.test(bodyHtml.split('data-indent="1"')[1] || ''),
      'the nested item carries data-indent="1"');
    assert.ok(/class="ed-li-marker"/.test(bodyHtml), 'every item draws its own marker');
  }

  // per-li ed-block attrs, in the canonical order, with the inline content
  // wrapped in .ed-li-text.
  const listHtml = await renderEdit('- **a** x\n- b\n  1. c');
  assert(!/<div class="ed-block" data-block-type="list"/.test(listHtml),
    'no list-container ed-block div');
  assert(/<div class="ed-block" data-block-id="0" data-block-type="li" data-list-type="ul" data-task="0" data-indent="0" data-run-start="1" data-list-start="1" style="--ed-indent:0">/.test(listHtml),
    'first li has correct ed-block attrs, got:\n' + listHtml);
  assert(/<div class="ed-li-text"><strong>a<\/strong> x<\/div>/.test(listHtml),
    'inline wrapped in ed-li-text');
  assert(/data-list-type="ol" data-task="0" data-indent="1"/.test(listHtml),
    'nested ol li attrs');

  // R1: --ed-indent (Task 5's padding hook) and data-run-start (Task 5's
  // ordered-counter reset hook) are emitted by the renderer even though no
  // CSS consumes them yet.
  assert(/data-indent="1" data-run-start="1" data-list-start="1" style="--ed-indent:1"/.test(listHtml),
    'the nested run\'s first item opens its own list token and carries --ed-indent');
  {
    // §3.8 rule (b): a same-depth list-type change opens a NEW run; rule (a):
    // a deeper item never breaks the run it is nested under.
    const h = await renderEdit('- a\n- b\n\n1. c\n1. d\n');
    const starts = (h.match(/data-run-start="1"/g) || []).length;
    assert.strictEqual(starts, 2, 'two runs = two run starts, got:\n' + h);
  }
  {
    const h = await renderEdit('1. a\n   1. x\n2. b\n');
    const starts = (h.match(/data-run-start="1"/g) || []).length;
    assert.strictEqual(starts, 2,
      'the outer run and the nested run each start exactly once, got:\n' + h);
    assert.ok(!/data-indent="0" data-run-start="1"[\s\S]*data-indent="0" data-run-start="1"/.test(h),
      'the second top-level item must NOT restart the run');
  }

  {
    // Rule (d): two ADJACENT top-level list TOKENS of the same type. §3.8's
    // three operational rules cannot separate them once the <ul> containers
    // are gone (both lists are data-indent="0" data-list-type="ul"), so the
    // renderer stamps data-list-start="1" on each token's first block. Without
    // it a run scan merges the two lists and a commit re-markers a list the
    // user never touched.
    const h = await renderEdit('- a\n* c\n');
    assert.strictEqual((h.match(/data-list-start="1"/g) || []).length, 2,
      'each top-level list token stamps its own first block, got:\n' + h);
    assert.strictEqual((h.match(/data-run-start="1"/g) || []).length, 2,
      'a new list token also opens a new run');
  }
  {
    // ...and a single list stamps exactly ONE list start PER LIST TOKEN, at
    // every depth — a nested sublist is its own marked token and therefore its
    // own run.
    const h = await renderEdit('- a\n  - b\n    1. c\n- d\n');
    assert.strictEqual((h.match(/data-list-start="1"/g) || []).length, 3,
      'three list tokens (outer ul, nested ul, nested ol) = three data-list-starts, got:\n' + h);
  }
  {
    // I2: rule (d) is a per-TOKEN boundary, not a per-top-level-token one.
    // '  1. x' and '  1) y' are two nested list tokens (a delimiter change
    // starts a new list), so the second must open its own run — otherwise it is
    // renumbered as a continuation of the first and a commit rewrites '1) y'
    // the user never touched.
    const h = await renderEdit('- a\n  1. x\n  1) y\n- d\n');
    assert.strictEqual((h.match(/data-list-start="1"/g) || []).length, 3,
      'outer ul + two nested ol tokens = three data-list-starts, got:\n' + h);
    const nested = h.split('data-block-type="li"').filter((c) => /data-indent="1"/.test(c));
    assert.strictEqual(nested.length, 2, 'sanity: two nested items');
    nested.forEach((c, i) => {
      assert.ok(/data-list-start="1"/.test(c),
        'nested item ' + i + ' begins its own list token and must be stamped, got:\n' + h);
    });
  }
  {
    // Same for a bullet-char change at depth 1.
    const h = await renderEdit('- a\n  - b\n  * c\n- d\n');
    assert.strictEqual((h.match(/data-list-start="1"/g) || []).length, 3,
      'outer ul + two nested ul tokens = three data-list-starts, got:\n' + h);
  }
  {
    // A nested token must NOT close the runs of the depths ABOVE it: '- d'
    // continues the top-level run that '- a' opened, so it is not a run start.
    const h = await renderEdit('- a\n  1. x\n- d\n');
    const tops = h.split('data-block-type="li"').filter((c) => /data-indent="0"/.test(c));
    assert.strictEqual(tops.length, 2, 'sanity: two top-level items');
    assert.ok(/data-run-start="1"/.test(tops[0]), 'the first top-level item opens the run');
    assert.ok(!/data-run-start="1"/.test(tops[1]),
      'a nested sublist between two top-level items must NOT restart the top-level run, got:\n' + h);
  }

  // task li renders check chrome between the marker and ed-li-text, and
  // carries BOTH axes (data-list-type AND data-task).
  const taskHtml = await renderEdit('- [x] done');
  assert(/<span class="ed-li-marker" aria-hidden="true"><\/span><span class="ed-li-check" data-checked="1" role="checkbox" aria-checked="true" aria-label="done"><\/span><div class="ed-li-text">done<\/div>/.test(taskHtml),
    'task check span sits between the marker and ed-li-text, got:\n' + taskHtml);
  assert(/data-task="1"/.test(taskHtml), 'a task item carries data-task="1"');

  // UNCHECKED task item: data-checked="0" / aria-checked="false" (the checked
  // case above alone leaves the unchecked branch of the check chrome untested)
  const uncheckedHtml = await renderEdit('- [ ] todo');
  assert(/<span class="ed-li-check" data-checked="0" role="checkbox" aria-checked="false" aria-label="todo"><\/span><div class="ed-li-text">todo<\/div>/.test(uncheckedHtml),
    'unchecked task check span carries data-checked="0" / aria-checked="false"');
  // v3.23.0: the checkbox is named by its item's text, markup and entities
  // taken off (taskLabelOf()).
  const labelled = await renderEdit('- [ ] see **the** `a<b` & [link](https://x.y) "q"');
  assert(labelled.includes('aria-label="see the a&lt;b &amp; link &quot;q&quot;"'),
    'the task checkbox is named by its text, got:\n' + labelled);

  // ORDERED task item: both axes at once (RULING F-N).
  const olTaskHtml = await renderEdit('1. [ ] todo\n');
  assert(/data-list-type="ol"/.test(olTaskHtml) && /data-task="1"/.test(olTaskHtml),
    'ordered task items carry BOTH axes');
  assert(/class="ed-li-check"/.test(olTaskHtml), 'task items keep their checkbox span');

  // ORDERED list with a non-1 `start`: spec §3.8 deliberately DISCARDS `start`
  // (the flat model has no <ol> left to carry it), so the only thing that must
  // survive is that the items are ordered li blocks.
  const olStartHtml = await renderEdit('3. third\n4. fourth');
  assert(!/<ol/.test(olStartHtml), 'no <ol> container survives flattening');
  assert(/data-list-type="ol"/.test(olStartHtml),
    'the non-1-start ol items are still per-li ol blocks');

  // loose list: <p> must be preserved inside ed-li-text (RULING F-L)
  const looseHtml = await renderEdit('- a\n\n- b');
  assert(/<div class="ed-li-text"><p>a<\/p>/.test(looseHtml),
    'loose list keeps <p> in ed-li-text');

  // B1: SAME-LINE NESTING must render. '- - a' and friends put a child list
  // token on the parent's OWN first line. When blockmap.js failed to emit a
  // block for such a child, this walk — which consumes blocks[] in lockstep —
  // ran off the end and threw on `b.task`, so /api/render answered HTTP 500 and
  // the whole document became unopenable. The biRef.v === blocks.length guard
  // fires one line too late to help; it would only have changed the message.
  {
    const MARKERS = ['-', '*', '+', '1.', '1)'];
    for (const outer of MARKERS) {
      for (const inner of MARKERS) {
        const src = outer + ' ' + inner + ' a\n';
        let html = null;
        try {
          html = await renderEdit(src);
        } catch (e) {
          assert.fail('edit-mode render threw on ' + JSON.stringify(src) + ': ' + e.message);
        }
        const n = (html.match(/data-block-type="li"/g) || []).length;
        assert.strictEqual(n, 2,
          JSON.stringify(src) + ' must render one block per item, got ' + n + ':\n' + html);
        assert.ok(/data-indent="0"/.test(html) && /data-indent="1"/.test(html),
          JSON.stringify(src) + ' must render the nesting as data-indent 0 and 1:\n' + html);
      }
    }
  }
  {
    // ...and the same family must survive the full page render (the path
    // /api/render actually takes), not just bodyHtml.
    const full = await renderMarkdown('- - a\n', fake, { editMode: true });
    assert.ok(full.html.includes('data-block-type="li"'), 'the full page renders');
    assert.strictEqual(full.blocks.filter((b) => b.type === 'li').length, 2,
      'both items are in the returned block map');
  }

  // reader mode untouched
  {
    const { bodyHtml } = await renderMarkdown('- Alpha\n  - Bravo\n', fake, {});
    assert.ok(/<ul>/.test(bodyHtml) && /<li>/.test(bodyHtml), 'reader mode still nests');
  }

  // ── v3.2.0 final review item 3: the .ed-toolbar-status rule ────────────
  // Two consecutive commits on this branch were fixes to this ONE rule and
  // neither left a test behind:
  //   * `margin-left: auto` on the slot broke .ed-toolbar's
  //     `justify-content: center` and snapped the 22-button row flush left;
  //   * without `pointer-events: none`, the `position: fixed` 7rem box
  //     physically covers real buttons at narrow widths, and hit-testing over
  //     one of them lands on the span. Which buttons moved when F12 changed the
  //     bar's scroll geometry, so the current reading is kept where it can be
  //     re-driven rather than repeated here — see the CSS comment on the rule
  //     in lib/md2doc.js.
  // v3.2.1 final wave, M5: the slot is no longer EMPTY — paintModeStatus()
  // writes 「編輯」/「原始碼」 into it at mount and on every mode switch — so
  // the assertion messages below say "fixed slot", not "empty fixed slot".
  // Nothing about the rule itself changed: the box is the same 7rem
  // `position: fixed` box whether or not it has text in it.
  // v3.10.0: the slot carries the save state instead (paintSaveStatus():
  // 已儲存 / 有未儲存的變更 · Ctrl+S 儲存 / 儲存中… / 無法儲存). It is still
  // min-width 7rem, out of flow and pointer-events: none; the dirty text makes
  // it ~183px wide at 1440px, which is why .ed-toolbar reserves 260px now.
  // Both are invisible to every other assertion in the suite, so they are
  // pinned here, at the source of the stylesheet, rather than through a
  // browser. The CSS comment above the rule in lib/md2doc.js explains what
  // whoever wires two-way sync has to do INSTEAD of just deleting the line.
  {
    const full = await renderMarkdown('# T\n', fake, { editMode: true });
    const m = full.html.match(/\n\s*\.ed-toolbar-status \{[^}]*\}/);
    assert.ok(m, 'edit-mode stylesheet must carry a .ed-toolbar-status rule');
    const rule = m[0];
    assert.ok(/pointer-events:\s*none/.test(rule),
      '.ed-toolbar-status must keep `pointer-events: none` — without it the ' +
      'fixed slot wins the hit test over the buttons it overlaps at narrow ' +
      'widths. Rule was:\n' + rule);
    // F12 migrated this one's REASON, and the assertion is kept because what
    // it is really guarding turned out to be the slot's out-of-flow-ness, not
    // the old centring. Re-driven on this build with the bar at flex-start:
    // adding margin-left: auto to the slot as it ships changes nothing at all
    // — the first button's left edge, the slot's own rect and the bar's
    // scrollWidth all come back identical at 1400px and at 420px, the margin
    // having nothing to absorb on a box that is out of flow. Put the slot
    // back IN flow with that same margin and the damage is different from the
    // v3.2.0 one described above: the button row no longer snaps (the
    // leading-edge layout already had it flush left), but the slot becomes a
    // scrolling flex item — scrollWidth went 975 → 1093 at 420px — and at
    // 1400px its rect moved inboard from [1276, 1388] to [1164, 1276], off
    // the strip .ed-toolbar's padding-right reserves for it.
    assert.ok(!/margin-left:\s*auto/.test(rule),
      '.ed-toolbar-status must NOT use `margin-left: auto` — it is inert ' +
      'where the slot ships, so its presence means someone put the slot back ' +
      'in the flex row, where it scrolls away with the buttons and vacates ' +
      'the room .ed-toolbar reserves for it. Rule was:\n' + rule);
    // F12: the two declarations the assertions above are written against.
    // flex-start rather than center because centring an overflowing row puts
    // part of it off the LEADING end, which no amount of scrolling can bring
    // back — driven at 820 / 640 / 420px, undo alone, then undo/redo/headings,
    // then those plus quote/code/list never entered the viewport at any scroll
    // position. padding-right is what lets every button reach a scroll
    // position clear of the slot's footprint. The browser-side pins for both
    // live in test/editor-journey.test.js's F12 section; these two keep the
    // stylesheet honest in the fast tier.
    assert.ok(/\.ed-toolbar \{[^}]*justify-content:\s*flex-start/.test(full.html),
      '.ed-toolbar must lay its row out from the leading edge');
    assert.ok(/\.ed-toolbar \{[^}]*padding-right:\s*260px/.test(full.html),
      '.ed-toolbar must keep the room its buttons need to clear the status slot ' +
      '(v3.10.0: 124px -> 260px for the save-state text)');
  }

  // v3.17.10 R3/R4: an inline html token the browser cannot keep in the DOM
  // (a stray end tag of an allow-listed phrasing name, a processing
  // instruction, a declaration, CDATA) is rendered in edit mode as a
  // placeholder comment, so the editor can write it back. Reader output is
  // unchanged.
  {
    const ph = (raw) => '<!--md2doc-raw:' + encodeURIComponent(raw) + '-->';
    const src = [
      '# T', '',
      'Alpha x</span> beta <span>s</span> and t</kbd>.', '',
      '## H x</my-tag> y', '',
      '- li x</mark> y', '',
      '| a | b |', '|---|---|', '| t</kbd>wo | <span>k</span> |', '',
      // final review #4: a formatting element's end tag can close one opened
      // in an earlier block (active-formatting list), so b / i / … are off
      '<b>one', '', 'two</b> and x</i>', '',
      // final review #5: `<span/>` opens a span in the browser
      'x <span/>s</span> y', '',
      'p <?pi x?> q <!DOCTYPE z> r <![CDATA[ c ]]> s', '',
      'n </strong> m </a> o </div> p </p> q </content>', '',
      'keep <!-- c --> it', '',
    ].join('\n');
    const reader = await renderMarkdown(src, fake, {});
    assert.ok(reader.bodyHtml.indexOf('md2doc-raw') === -1, 'v31710 R3: the reader never gets a placeholder');
    const ed = (await renderMarkdown(src, fake, { editMode: true })).bodyHtml;
    for (const raw of ['</span>', '</kbd>', '</my-tag>', '</mark>', '<?pi x?>', '<!DOCTYPE z>', '<![CDATA[ c ]]>']) {
      assert.ok(ed.indexOf(ph(raw)) !== -1, 'v31710 R3: edit mode carries ' + raw);
    }
    assert.strictEqual(ed.split(ph('</kbd>')).length - 1, 2, 'v31710 R3: the stray </kbd> in the paragraph and the one in the cell');
    assert.strictEqual(ed.split(ph('</span>')).length - 1, 1, 'v31710 review #5: the </span> after <span/> is not stray');
    // v3.17.11 R4 migrated: a source `<span>…</span>` pair now opens as
    // `<span data-md2doc-span="">` in edit mode.
    assert.ok(ed.indexOf(ph('</span>')) !== -1 && /<span data-md2doc-span="">s<\/span>/.test(ed) && /<span data-md2doc-span="">k<\/span>/.test(ed),
      'v31710 R4: a matched end tag stays a tag');
    // v3.17.11 R2 migrated: only parser-special names stay off the list, and
    // `</b>` after the unclosed `<b>one` (an earlier block) still does.
    for (const raw of ['</div>', '</p>', '</b>']) {
      assert.ok(ed.indexOf(ph(raw)) === -1, 'v31710 R4: ' + raw + ' is not on the allow-list');
    }
    for (const raw of ['</strong>', '</a>', '</content>', '</i>']) {
      assert.ok(ed.indexOf(ph(raw)) !== -1, 'v31711 R2: ' + raw + ' now carries a placeholder');
    }
    assert.ok(ed.indexOf('keep <!-- c --> it') !== -1, 'v31710 R2: an ordinary comment is rendered as itself');
  }

  // v3.17.11 R2: a stray end tag of any non-special name gets the
  // placeholder, unless a markdown mark of that name encloses it, or (a
  // formatting name) a raw start tag of it is still open earlier in the
  // document, where the browser's active-formatting list would let it close
  // one. R4: a source `<span>…</span>` pair is marked so the walk keeps it.
  {
    const ph = (raw) => '<!--md2doc-raw:' + encodeURIComponent(raw) + '-->';
    const count = (h, raw) => h.split(ph(raw)).length - 1;
    const ed = async (src) => (await renderMarkdown(src, fake, { editMode: true })).bodyHtml;
    const one = async (src, raw, n, msg) => assert.strictEqual(count(await ed('# T\n\n' + src + '\n'), raw), n, msg + ': ' + JSON.stringify(src));
    for (const raw of ['</strong>', '</em>', '</a>', '</code>', '</b>', '</i>', '</u>', '</s>', '</del>', '</sub>', '</sup>', '</content>']) {
      await one('Alpha x' + raw + ' beta.', raw, 1, 'v31711 R2: stray ' + raw);
    }
    await one('| a | b |\n|---|---|\n| one x</strong> | two |', '</strong>', 1, 'v31711 R2: in a cell');
    await one('## H x</em> y', '</em>', 1, 'v31711 R2: in a heading');
    await one('- li x</a> y', '</a>', 1, 'v31711 R2: in a list item');
    // (b) a markdown mark of that name encloses it: the reader closes the mark there
    await one('**a </strong> b**', '</strong>', 0, 'v31711 R2b: inside **');
    await one('*a </em> b*', '</em>', 0, 'v31711 R2b: inside *');
    await one('[a </a> b](https://x.test)', '</a>', 0, 'v31711 R2b: inside a link');
    await one('~~a </del> b~~', '</del>', 0, 'v31711 R2b: inside ~~');
    await one('**a </em> b**', '</em>', 1, 'v31711 R2b: another mark encloses it');
    // (c) a formatting name with a raw start tag still open earlier in the document
    await one('<b>one\n\ntwo</b>', '</b>', 0, 'v31711 R2c: <b> open in an earlier block');
    await one('<b>one\n\ntwo</b>\n\nthree</b>', '</b>', 1, 'v31711 R2c: closed by two, so three is stray');
    await one('<strong>one\n\n| a |\n|---|\n| x</strong> |', '</strong>', 0, 'v31711 R2c: into a table cell');
    await one('<div>\n<b>x</b>\n</div>\n\np </b> q', '</b>', 0, 'v31711 R2c: an html block naming <b>');
    await one('<span>one\n\ntwo</span>', '</span>', 1, 'v31711 R2c: a non-formatting name is per container');
    await one('<b>x</b> and y</b>', '</b>', 1, 'v31711 R2c: matched in its own container first');
    // final review I2 (R2d): a table cell (and inline content after a raw
    // object / applet / marquee / template) has a marker on the active-
    // formatting list, so its `</b>` closes nothing outside; it must not use
    // up the count, or `two </b>`, which does close the leaked b, gets one.
    await one('<b>one\n\n| h |\n|---|\n| x </b> |\n\ntwo </b> three\n\nfour', '</b>', 0, 'v31711 R2d: a cell does not close the leaked b');
    await one('<b>one\n\npara <object>x </b></object> y\n\ntwo </b> three\n\nfour', '</b>', 0, 'v31711 R2d: nor does an object');
    await one('| h |\n|---|\n| <b>x |\n\ntwo </b> three', '</b>', 1, 'v31711 R2d: a b left open in a cell ends with the cell');
    // re-review Minor 1 / 2: an object left open in its paragraph stays open
    // (the paragraph cannot close it), and so does one opened by an html
    // block; an end tag inside never closes a b opened before it.
    await one('x <object>y <b>bold\n\nz </b> w\n\nend', '</b>', 0, 'v31711 R2d: a b opened after an unclosed object');
    await one('<b>one\n\n<object>\n\nin </b> obj\n\n</object>\n\ntwo </b> three\n\nfour', '</b>', 0, 'v31711 R2d: an object from an html block');
    await one('<b>one\n\npara <object>x</object> y\n\ntwo </b> three\n\nfive </b> six', '</b>', 1, 'v31711 R2d: a closed object ends its scope');
    // (a) parser-special names stay off
    for (const raw of ['</p>', '</div>', '</li>', '</br>', '</h2>', '</td>', '</table>', '</pre>']) {
      await one('Alpha x' + raw + ' beta.', raw, 0, 'v31711 R2a: special ' + raw);
    }
    // R4: span pairs
    const sp = '<span data-md2doc-span="">';
    const span = async (src) => (await ed('# T\n\n' + src + '\n')).split(sp).length - 1;
    assert.strictEqual(await span('Alpha <span>keep</span> beta.'), 1, 'v31711 R4: a pair');
    assert.strictEqual(await span('a <span>x <span>y</span></span> b'), 2, 'v31711 R4: nested pairs');
    assert.strictEqual(await span('| a |\n|---|\n| one <span>keep</span> |'), 1, 'v31711 R4: in a cell');
    assert.strictEqual(await span('## H <span>k</span>'), 1, 'v31711 R4: in a heading');
    assert.strictEqual(await span('- i <span>k</span>'), 1, 'v31711 R4: in a list item');
    assert.strictEqual(await span('<span>a **b</span> c**'), 0, 'v31711 R4: a pair split by a mark');
    assert.strictEqual(await span('a <span class="x">k</span>'), 0, 'v31711 R4: attributes');
    assert.strictEqual(await span('a <SPAN>k</SPAN> <span >k</span>'), 0, 'v31711 R4: other spellings');
    assert.strictEqual(await span('a <span>k'), 0, 'v31711 R4: unpaired');
    const reader = (await renderMarkdown('# T\n\nAlpha <span>keep</span> x</strong>.\n', fake, {})).bodyHtml;
    assert.ok(reader.indexOf('data-md2doc-span') === -1 && reader.indexOf('md2doc-raw') === -1, 'v31711: the reader is unchanged');
  }

  console.log('editmode-render.test.js OK');
})().catch((e) => { console.error(e); process.exit(1); });
