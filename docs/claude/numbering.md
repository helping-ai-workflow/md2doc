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
  number only when it is new and every other heading of its level has one. `### Figure 3-1: title` is a heading, left alone.
- **Rather none than a guess** (review of 2026-12-31). What is not surely a number is neither changed nor told:
  - *Headings* (`numberedAt(`): a level is numbered when it begins at 0 or 1 and goes on, or, in a part of a book, at any number that
    two headings in a row with a mark (`5.`, `5、`, `第 5 章`) or its own `5.1` bear out; never from 1000 up. With only a space behind the
    number it must be in line with its neighbours. Each row begins at 0 or 1 as it was written (`starts`), `01` keeps its width (`pad`).
  - *A new heading* (`sameHeadings(`) begins with a number only when it is written just like its level (`sig`), and with only a space behind
    it only when it is the number due there or a neighbour's. Else the whole is its title: `## 3. 10 Gb Ethernet`. Every other heading
    is what it was before the step, so one moved to another level takes that level's number, with its references.
  - *A section with no chapter above it* keeps its number (`planHeadings(` answers null), and the notice says so once (`kept`).
  - *Captions*: when most stand on the other side (`placeOf(`), or the numbers missing are on captions of drawings that are no figure here
    (`elsewhere(`), that kind is `quiet(`. 「（續）」 / "(Cont'd)" repeats a number.
  - *References* (`numberIn(`): only the one number behind the word of the target's own kind, with no other number in the text; a number
    alone only when it is the target's. `[text][name]` is followed; `[text][]` and `[text]` are not, since the text is the name.
- **An anchor names** what it stands in front of, or what comes below when it has a line of its own; `name=` counts as `id=`.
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
