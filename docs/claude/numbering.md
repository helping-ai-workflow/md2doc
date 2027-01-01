# Numbers and cross references (v3.51.0)

Owner-approved preview, 2027-01-01 (https://claude.ai/artifact/3i1MQKcxcMu6Sp9f3hQzHh, all three questions A). A reference
is a plain Markdown link, its target an anchor nobody sees: `[圖 2](#fig-fsm)`, `<a id="fig-fsm"></a>圖 2：狀態圖`,
`## <a id="sec-ctl"></a>2. 控制`.

## Where it is

| Part | File |
|---|---|
| The rules, pure (lines in, one-line edits out) | `lib/numbering.js`: `settle(` after a write, `updateAll(` for 更新編號, `look(` / `faults(` to tell, `targets(` for the list of `@` |
| In the same undo step | `lib/editor/doc-state.js` (`numberAlong(`), an op's `also` in `lineops.js` (line edits outside its own range; they never change the line count) |
| On the page | `lib/editor/page/numbers.js`; the list `ref-menu.js`, which is a `slashMenu` with its own `refresh` / `keydown` |
| Blocks kept across the render | `patchmap.js`'s `touch`, `numberPatch(`: a block whose numbers alone moved is changed in place |
| Reader and PDF | `lib/md2doc.js`: the id goes to the figure itself, so a click lands on the figure; `[WARN]` for a dead link |
| `--check` | `lib/check.js`: `number-order`, `reference-number` (warnings), `link-dead` |

Tests: `test/numbering.test.js`, `also` rows in `lineops` / `doc-state` / `patchmap`, `numbers:` and `references:` in
`test/editor-click.test.js`, references in `test/reader-click.test.js`.

## Rules

- **Opening a file changes nothing.** What was wrong before a step stays: that kind is frozen in `settle(`, and the page only
  reminds (「N 處編號需要更新」, 更新編號). Typing another number or title into a caption, find and replace, and the Markdown pane
  (`commit(plan, asIs)`) only remind too: they are the author's words.
- **The style is the document's**: word, separators, colon, bold, 「圖 1」 through or 「圖 3-1」 per chapter. A heading gets a
  number only when it is new and the heading before it (same level, same chapter) has one; the first of its chapter goes by the
  next one, else by the nearest of its level before it. So 「參考資料」 at the end takes no number from the chapters before it, and
  what is put behind it gets none. `### Figure 3-1: title` is a heading, left alone.
- **Rather none than a guess** (review of 2026-12-31). What is not surely a number is neither changed nor told:
  - *Headings* (`numberedAt(`): a level is numbered when it begins at 0 or 1 and goes on, or, in a part of a book, at any number that
    two headings in a row with a mark (`5.`, `5、`, `第 5 章`) or its own `5.1` bear out; never from 1000 up. With only a space behind the
    number (「2 控制」, `countsUp(`) the whole top level has to count up, no two titles may be the same words (a plural s aside) and none an
    amount (`UNIT`, an allow list: a unit that is not in it is a word); `1.0`, `1.1` with no numbered heading above them are versions.
    Below the top each chapter is asked for itself: N.1, N.2 under chapter N are numbers whatever the other chapters do. The only
    `3.2` of a file, out of its place, is none. Each row begins at 0 or 1 as it was written (`starts`), `01` keeps its width (`pad`).
  - *A new heading* (`sameHeadings(`) begins with a number when it is written just like its level (`sig`), or has several parts
    where the level has them and `belongs(`: it is the number due, begins with its chapter's, has its like (7 or 7.2) in the same paste, or was
    just taken out. Not an amount (`3.3 V`, `2.5 GBASE-T`, 「2.0 版」, `802.11`); 「2.2 倍頻器」 (`soft`) is a title where 2.2 is due. A single one with only a space behind it counts when its
    own `7.1` came with it, when the same heading was just taken out of this document (`gone`, kept by page/numbers.js), or when it is the
    very number due there. Else the whole is its title: `## 3 10 Gb Ethernet`. Every other heading
    is what it was before the step, so one moved to another level takes that level's number, with its references;
    where that level has none it keeps the old one, which is told of (`left`) and taken away by 更新編號.
  - *Numbers that hang on a chapter's* and are not counted (`14.6.1` on the level of 14.6, `7.4b`, a 2.3 among plain ones; `trailsOf(`): when the
    chapter moves they stay, are told of, and 更新編號 changes their first parts. The only section of its chapter goes along (`putChapter(`).
  - *One chapter only* with a space behind its number (`## 1 概述`) says nothing: the next one gets no number. `## 1. 概述` does.
  - *A section with no chapter above it* keeps its number (`planHeadings(` answers null), and the notice says so once (`kept`).
  - *Captions*: when most stand on the other side (`placeOf(`), or the numbers missing are on captions of drawings that are no figure here
    (`elsewhere(`), that kind is `quiet(`. A row may begin at any number (`start`: a part of a longer text) and then goes up by one.
    「（續）」 / "(continued)" repeats a number, of a caption and of a heading (`repeats(`).
  - *References* (`numberIn(`): only the one number behind the word of the target's own kind, there once and the target's old one;
    other numbers in the text (「圖 1 的 AXI4 時序」) do not matter then. Not `圖 1a`, a range or list, another work's (`RFC 793 Section 2`). A number
    alone only when it is the target's. HTML links (`<a href="#fig-x">圖 2</a>`) are not followed. `[text][name]` is followed; `[text][]` and `[text]` are not, since the text is the name.
- **An anchor names** what it stands in front of, or what comes below when it has a line of its own; `name=` counts as `id=`.
- **A figure takes its caption along, a table its name** (v3.52.0, owner choice 1A): move, delete, duplicate, copy and cut by the
  figure's ⠿ or as a selected block. `units(` says which lines belong together (this file's own pairing, so a document with its
  captions on the other side works too; an anchor on a line of its own in front goes along), `wholeSpanOf(recs, true)` in
  `page/block-move.js` makes it the span, and `block-units.js` passes the pair whole and drops nothing between the two. The caption's
  own ⠿ acts on the caption alone; MD 原始碼 opens one of them. Tests: `caption together:` in `test/editor-click.test.js`.
- **Which ids exist** is `deadRefs(`'s to say, for the page, a conversion and `--check` alike: headings in quotes and lists, footnotes too.
- **Never touched**: plain 「見圖 2」, code, formulas, html blocks, `*Figure 3-2 …*`, `§3.5 Figure 3-2`,
  and in a quote or a callout its captions and headings. A link to a place in the file is followed there too, and `@` opens there.
- **An anchor is written with the text of its first reference** (`idFor(` promises it, `settle(` writes it), and is not taken
  away with the last one. A copy loses its anchor; the one that was there keeps it.
- **An anchor in front of a text is not text**: `liftLeadAnchor(` (`lib/md2doc.js`) takes it off the edit page's paragraph or
  heading and puts it in `data-md2doc-anchor`; `serializeInline(` writes it back. Without that, every caption referred to could
  only be edited as source. Emptying the text drops it.
- **No class or title on the text's own elements** for the flash and the red: the serializer would read an edit. They are
  `CSS.highlights` (`md2doc-number`, `md2doc-ref-dead`); the words over a reference are the block's title.
- **`@`** opens after anything but a letter, digit, `_`, `.` or `@`, never in a heading, code, a link, an open `` ` `` or `$`.
  Esc closes it for that `@`. While an input method composes, the list stands still.

Measured (2026-12-31, cloud container): 300 figures, the first deleted: 894 numbers in 0.31-0.41 s with the render, 909 of 911
blocks kept; `settle(` alone about 20 ms for 600 numbers; `@` in that document 53 ms, then 7-17 ms a character.
