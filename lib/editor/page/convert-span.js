'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageConvertSpan` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageConvertSpan = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// 轉換成 over a selection that is not one kind of block: list items with other
// blocks, items of two lists, or a block that cannot be converted among them.
//
// Document: blocks, commit, lines, rollback.
// State read: nothing.
// State written: nothing.
// Gives: convertSpanAcrossLists.
function create(page) {
  const {
    convertMd, docState, listRunOf, runRangeOfBlocks, listRunSupportsStructuralEdit, refuseStructuralListEdit, isListParaEl, refuseListParaBatch,
    allBlockEls, convertWithheldFor, BATCH_CONVERT_WITHHELD_MESSAGES, mutateListRun, applyIndentClamp, spanMinIndent,
    convertedBlockType, bystanderCarryOver, serializeListEls, looseBlankBefore, setBlockIndent, mdBlank, commitRangeEdit,
    endBurstWithoutResolve, declareCollapse, safeRerenderAll, showNotice,
  } = page;

  // v3.11: 轉換成 over a span the single-kind paths cannot take — list items
  // mixed with other blocks, items of two lists, or a table / hr / html block
  // among the members (those three have no content to re-host, so they are
  // kept as they are and a notice says so — Notion skips what it cannot
  // turn). ONE commit over the region from the first touched list's first
  // line to the last touched list's last line: unselected items before the
  // span (first list) and after it (last list) are re-serialized the way
  // convertListItemsAway() does it, orphaned children clamped; every selected
  // block is stripMarker() → emitAs()'d from its own source lines. A list
  // target turns the members into one list, serialized together with the
  // unselected items on either side (listPieces()).
  async function convertSpanAcrossLists(els, recs, kinds, target) {
    const toList = convertMd.targetIsList(target);
    const isLi = (el) => el.getAttribute('data-block-type') === 'li' || isListParaEl(el);
    // What the items hold: their code stays code, their paragraphs are converted as they are.
    if (toList && els.some(isListParaEl)) { refuseListParaBatch(); return; }
    const groups = [];
    for (let i = 0; i < els.length; i++) {
      if (!isLi(els[i])) continue;
      let g = groups.find((x) => x.run.indexOf(els[i]) !== -1);
      if (!g) {
        const run = listRunOf(els[i]);
        if (!run.length) { refuseStructuralListEdit(); return; }
        g = { run: run, targets: [] };
        groups.push(g);
      }
      g.targets.push(els[i]);
    }
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (!listRunSupportsStructuralEdit(g.run, g.targets, { replaysTargets: true })) {
        refuseStructuralListEdit(); return;
      }
      g.range = runRangeOfBlocks(docState, g.run);
      if (!g.range) return;
    }
    let lo = recs[0].startLine;
    let hi = recs[recs.length - 1].endLine;
    groups.forEach((g) => { lo = Math.min(lo, g.range.startLine); hi = Math.max(hi, g.range.endLine); });
    const inRun = (b) => groups.some((g) => b.startLine >= g.range.startLine && b.endLine <= g.range.endLine);
    for (let i = 0; i < docState.blocks.length; i++) {
      const b = docState.blocks[i];
      if (b.endLine < lo || b.startLine > hi) continue;
      const k = recs.indexOf(b);
      if (k !== -1 && !isLi(els[k]) && inRun(b)) { refuseStructuralListEdit(); return; }
      if (k === -1 && !inRun(b) && !b.blank) { refuseStructuralListEdit(); return; }
    }
    const runOf = (el) => (groups.find((g) => g.run.indexOf(el) !== -1) || {}).run || null;
    // Unselected items may only sit BEFORE the span (in its first list) or
    // AFTER it (in its last list) — the span is one contiguous line range.
    const firstEl = els[0];
    const lastEl = els[els.length - 1];
    const allEls = allBlockEls();
    const before = [];
    const after = [];
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      for (let j = 0; j < g.run.length; j++) {
        const el = g.run[j];
        if (g.targets.indexOf(el) !== -1) continue;
        if (allEls.indexOf(el) < allEls.indexOf(firstEl)) before.push(el);
        else if (allEls.indexOf(el) > allEls.indexOf(lastEl)) after.push(el);
        else { refuseStructuralListEdit(); return; }
      }
    }

    // The members, converted. A run of consecutive convertible members is one
    // chunk; a withheld member is its own chunk, kept byte for byte.
    const skipped = [];
    const chunks = [];
    let cur = null;
    for (let i = 0; i < els.length; i++) {
      let src = docState.lines.slice(recs[i].startLine - 1, recs[i].endLine);
      if (recs[i].blank && !toList) { chunks.push({ list: false, row: true, text: '' }); continue; } // v3.43.0: stays a row
      if (isListParaEl(els[i])) {
        const alone = els[i].cloneNode(true);
        setBlockIndent(alone, 0);
        src = serializeListEls([alone], { carryOver: bystanderCarryOver([alone]) }).md.split('\n');
        if (alone.hasAttribute('data-held')) { chunks.push({ list: false, text: src.join('\n') }); continue; }
      }
      if (convertWithheldFor(kinds[i])) {
        if (skipped.indexOf(kinds[i]) === -1) skipped.push(kinds[i]);
        chunks.push({ list: false, text: src.join('\n') });
        cur = null;
        continue;
      }
      const stripped = toList ? convertMd.listItemsOf(src, kinds[i], target) : convertMd.stripMarker(src, kinds[i], target);
      if (!stripped.ok) { refuseStructuralListEdit('此區塊的格式無法轉換'); return; }
      if (!toList) {
        chunks.push({ list: false, text: convertMd.emitAs(stripped.content, target, {}).join('\n') });
        continue;
      }
      if (!cur) { cur = { list: true, members: [] }; chunks.push(cur); }
      const checked = /^\s*(?:[-*+]|\d+[.)])\s+\[[xX]\]/.test(src[0]);
      stripped.items.forEach((it, k) => {
        const done = checked || it.checked;
        cur.members.push({ el: els[i], nth: k, depth: it.depth, lines: convertMd.emitAs(it.lines, target, { checked: done }), checked: done });
      });
    }
    if (skipped.length === chunks.filter((c) => !c.row).length) {
      refuseStructuralListEdit(BATCH_CONVERT_WITHHELD_MESSAGES[skipped[0]]); return;
    }

    // Orphans after the span lose an ancestor that is no longer an item.
    if (!toList && after.length && groups.length) {
      const g = groups[groups.length - 1];
      mutateListRun(() => {
        applyIndentClamp(g.run, g.targets, spanMinIndent(g.targets), { operatedBecomes: { type: convertedBlockType(target) } });
      });
    }
    let pieces;
    let midFrom;
    let midTo;
    let midStart = null;
    let midEnd = null;
    if (toList) {
      pieces = listPieces(before, chunks, after, target, runOf);
      if (!pieces) { refuseStructuralListEdit(); return; }
      midFrom = 0;
      midTo = pieces.length;
    } else {
      const carry = bystanderCarryOver(before.concat(after));
      pieces = [];
      if (before.length) pieces.push({ list: true, text: serializeListEls(before, { carryOver: carry }).md });
      midFrom = pieces.length;
      pieces.push(...chunks);
      midTo = pieces.length;
      if (after.length) pieces.push({ list: true, text: serializeListEls(after, { carryOver: carry }).md });
    }
    const out = [];
    pieces.forEach((p, i) => {
      if (i > 0) {
        if (!(p.list && pieces[i - 1].list) && !pieces[i - 1].row) out.push('');
      }
      if (i === midFrom) midStart = out.length + (p.from || 0);
      if (i === midTo - 1) midEnd = out.length + (p.to === undefined ? p.text.split('\n').length - 1 : p.to);
      out.push(...p.text.split('\n'));
    });
    let lead = 0;
    if (!before.length && lo > 1 && !mdBlank(docState.lines[lo - 2])) { out.unshift(''); lead = 1; }
    if (!after.length && hi < docState.lines.length && !mdBlank(docState.lines[hi]) && !pieces[pieces.length - 1].row) out.push('');

    const result = docState.commit((st) => commitRangeEdit(st, lo, hi, out.join('\n')));
    if (result.op === null) return;
    endBurstWithoutResolve();
    declareCollapse({ startLine: lo + lead + midStart, endLine: lo + lead + midEnd });
    const editRange = result.op
      ? { startLine: Math.min(result.op.startLine, result.op.endLine + 1),
          endLine: Math.max(result.op.startLine - 1, result.op.endLine),
          delta: result.op.after.length - result.op.before.length }
      : undefined;
    if (!(await safeRerenderAll(editRange))) {
      docState.rollback(result);
      return;
    }
    if (skipped.length) {
      showNotice('已略過無法轉換的區塊：' + skipped.map((k) => CONVERT_SKIP_LABELS[k]).join('、'));
    }
  }
  // The whole result as list text and kept blocks, in document order. The
  // members of a chunk become items; the unselected items above join its head
  // and those below its tail in ONE serialization, so each keeps its parent:
  // an item, child or second paragraph under a selected item goes on belonging
  // to it at its new column. (Written on their own, the blocks below had no
  // item above them: a second paragraph was dropped, a child went top level.)
  // A member or a block below lands one level under its parent when that
  // parent is selected too, at the top level otherwise. Copies are laid out,
  // never the page's own blocks, so a refusal or a failed render leaves the
  // screen as it was. null: a block found no item to belong to.
  // `from` / `to`: the members' own lines within a piece.
  function listPieces(before, chunks, after, target, runOf) {
    const attrs = convertMd.listAttrsFor(target);
    const carry = bystanderCarryOver(before.concat(after)) || {};
    const level = new Map(); // a selected or later block → its new depth
    const placed = [];
    const depthOf = (el) => Number(el.getAttribute('data-indent')) || 0;
    const isItem = (el) => el.getAttribute('data-block-type') === 'li';
    const place = (el) => {
      const run = runOf(el);
      let parent = null;
      for (let k = placed.length - 1; run && k >= 0 && !parent; k--) {
        if (isItem(placed[k]) && run.indexOf(placed[k]) !== -1 && depthOf(placed[k]) < depthOf(el)) parent = placed[k];
      }
      level.set(el, parent ? level.get(parent) + 1 : 0);
      placed.push(el);
      return level.get(el);
    };
    const origOf = new Map(); // a laid-out copy → the page's block
    const copyOf = (el, member) => {
      const copy = el.cloneNode(true);
      origOf.set(copy, el);
      // One block can be several items (a quote holding a list).
      setBlockIndent(copy, member && member.nth ? level.get(el) + member.depth : place(el));
      if (!member) return copy;
      if (member.nth) copy.setAttribute('data-block-id', el.getAttribute('data-block-id') + '-' + member.nth);
      copy.textContent = '';
      ['data-list-start', 'data-ol-start', 'data-list-para'].forEach((a) => copy.removeAttribute(a));
      copy.setAttribute('data-block-type', 'li');
      copy.setAttribute('data-list-type', attrs.listType);
      copy.setAttribute('data-task', attrs.task ? '1' : '0');
      if (attrs.task) {
        const box = document.createElement('span');
        box.className = 'ed-li-check';
        box.setAttribute('data-checked', member.checked ? '1' : '0');
        copy.appendChild(box);
      }
      // Its lines are what is written (`carry`); the text only says it has some.
      const text = document.createElement('div');
      text.className = 'ed-li-text';
      text.textContent = member.lines.join('').replace(/^- (?:\[[ x]\] )?/, '');
      copy.appendChild(text);
      carry[copy.getAttribute('data-block-id')] = member.lines;
      return copy;
    };
    const lastList = chunks.length - 1;
    const pieces = [];
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      if (!c.list) { pieces.push(c); continue; }
      const seq = i === 0 ? before.slice() : [];
      const members = c.members.map((m) => copyOf(m.el, m));
      seq.push(...members);
      if (i === lastList) seq.push(...after.map((el) => copyOf(el, null)));
      const orig = (el) => origOf.get(el) || el;
      const res = serializeListEls(seq, {
        carryOver: carry,
        foreign: (el) => members.indexOf(el) !== -1,
        // The blank lines of a list stay its own; the new items join tight.
        blankBefore: (el, prev) => !!prev && !!runOf(orig(el)) && runOf(orig(el)) === runOf(orig(prev)) && looseBlankBefore(orig(el), orig(prev)),
      });
      if (res.unsupported.indexOf('LIST-PARA') !== -1) return null;
      const ids = members.map((el) => el.getAttribute('data-block-id'));
      const own = res.lineMeta.map((m, k) => (ids.indexOf(m.blockId) !== -1 ? k : -1)).filter((k) => k !== -1);
      pieces.push({ list: true, text: res.md, from: own[0], to: own[own.length - 1] });
    }
    return pieces;
  }
  const CONVERT_SKIP_LABELS = { table: '表格', hr: '分隔線', html: 'HTML 區塊', frontMatter: '文件資訊', footnoteDef: '註腳定義' };

  return {
    convertSpanAcrossLists,
  };
}

return { create };
});
