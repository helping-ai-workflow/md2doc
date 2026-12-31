# Writing Markdown for md2doc {{version}}

This is what this version of md2doc draws, beyond ordinary GitHub Markdown. Write the file, then run
`md2doc --check file.md` and fix what it lists. Every example below is valid as written.

## The rules that matter most

1. Name a diagram fence exactly: `wavedrom`, `mermaid`, `dot` (or `graphviz`), `math`. Lower case, nothing after it.
2. Put a path that has a space in it between `< >`.
3. In a table, write a literal `|` as `\|`, inside `code` too. A row with too many cells loses the last ones.
4. Put signal names and operators in backticks: `~a~` becomes a subscript and `^a^` a superscript in plain text.
5. Put the caption of a figure below it and the caption of a table above it, each as its own paragraph.
6. Paths are relative to the folder of the `.md` file. Save the file as UTF-8.

## Pictures, draw.io and Visio

All of them use the picture syntax. The text in `[ ]` describes the picture for people who cannot see it.

```markdown
![Top level block diagram](assets/block.png)

![Clock tree](assets/arch.drawio)

![Datapath](assets/arch.drawio#Flow)

![Datapath](assets/arch.drawio#2)

![Reset sequence](<assets/my arch.vsdx#Clock Tree>)
```

- `.png` `.jpg` `.gif` `.svg` `.webp`: shown and embedded in the output.
- `.drawio`, `.xml` (saved by draw.io) and `.vsdx` (Visio): drawn when the file is converted; Visio is not needed.
- `#name` or `#number` after a drawing picks one page or sheet: the name first, then the number, counted from 1.
  Without `#`, every page is included.
- An old `.vsd` or a password-protected file cannot be drawn: save it in Visio as a normal `.vsdx`.
- A `.vsdx` written by a program must be opened and saved once in Visio, or lines and labels can be missing.

## Captions

```markdown
![Top level block diagram](assets/block.png)

圖 1：傳送器方塊圖

表 1：介面訊號

| Signal | Direction | Description |
|---|---|---|
| `tx_valid` | in | data is valid |
| `txd` | out | serial output |
```

- Below a figure: `圖 N：text` or `Figure N: text`. Above a table: `表 N：text` or `Table N: text`.
- N may have parts, as in `圖 3-1：` or `Table 3.1:`. Number figures and tables separately, in order.
- A diagram fence is a figure too: its caption goes right below the fence.

## References to figures, tables and sections

A reference is a link. Its target is an `<a id>` in front of the caption or the heading text.

```markdown
## <a id="sec-reset"></a>2. Reset

The order is in [圖 2-1](#fig-reset), the registers are in [表 2-1](#tbl-ctrl), and [第 2 節](#sec-reset) has the rest.

![Reset sequence](assets/block.png)

<a id="fig-reset"></a>圖 2-1：重置順序

<a id="tbl-ctrl"></a>表 2-1：控制暫存器

| Name | Offset |
|---|---|
| `CTRL` | 0x00 |
```

- Start the id with `fig-`, `tbl-` or `sec-`; use each id once. Give an anchor only to what something refers to.
- Only a figure or table with a caption of its own (`圖 N：…` / `表 N：…`) can be referred to by number: write the caption first.
- Below the picture and above the table is where a caption is read; put the other way round, its number is not kept.
- `[圖 2][f]` with `[f]: #fig-x` works too; in `[圖 2][]` and `[圖 2]` alone the text is the name, so its number stays as written.
- Name one target in a link: in `[圖 1 and 2](#fig-x)`, `[圖 1-3](#fig-x)` or `[Section 2 of RFC 793](#sec-x)` no number is moved or checked.
- Write a reference as a Markdown link: the number in an HTML `<a href="#fig-x">圖 2</a>` is not moved.
- Number chapters with a mark (`## 1. Title`). With only a space (`## 1 Title`) a lone chapter, a gap, two equal titles or an amount
  (`## 1 lane`, `## 2 lanes`; `## 3 V supply`) make it a title: no number of that level is kept.
- The words of the link are yours: `[as 圖 2-1 shows](#fig-reset)`. The number in them is the target's number.
- In the edit page `@` inserts a reference and its anchor, and the numbers of captions, headings and references move
  along when a figure, a table or a section is added, moved or deleted. Written by hand, they are yours to keep
  right: `--check` warns about a number out of order and about a reference whose number is not its target's, and a
  reference to nothing is an error.

## Timing diagrams

````markdown
```wavedrom
{ signal: [
  { name: "clk",   wave: "p......" },
  { name: "valid", wave: "01..0.." },
  { name: "data",  wave: "x=.=x..", data: ["A0", "A1"] },
  { name: "ready", wave: "0.1.0.." }
], config: { hscale: 2 } }
```
````

- `.` repeats the state before it. Keep every `wave` the same length.
- Raise `config.hscale` when `--check` says that a label is wider than its segment.

A register is drawn from its lowest bit up:

````markdown
```wavedrom
{ reg: [
  { bits: 8, name: "DATA" },
  { bits: 4, name: "MODE" },
  { bits: 1, name: "EN" },
  { bits: 19 }
] }
```
````

## Flow, state and block diagrams

````markdown
```mermaid
stateDiagram-v2
  [*] --> IDLE
  IDLE --> BUSY: start
  BUSY --> IDLE: done
```

```dot
digraph G {
  rankdir=LR; node [shape=box];
  cpu -> bus -> uart;
}
```
````

Mermaid for state machines, flows and sequences; `dot` for block diagrams and graphs. PlantUML, D2 and other
languages are not drawn.

## Formulas

```markdown
The baud rate is $f_{baud} = \frac{f_{clk}}{16(div + 1)}$ in this mode.

$$
f_{baud} = \frac{f_{clk}}{16(div + 1)}
$$
```

Before the first `$`: a space, the start of the line, or a Chinese, Japanese or Korean character. After the last `$`: a
space, the end of the line, one of `. , : ? !`, or such a character. So `($x$)` is shown as text: write `( $x$ )`. Put a
blank line before a `$$` block. Write a dollar sign as `\$`.

## Document information

The first lines of the file, before the title. Plain `key: value` lines only.

```markdown
---
title: UART Specification
version: 0.3
author: IP Team
status: Draft
date: 2027-01-01
---

# UART Specification
```

The version is printed in the PDF footer.

## Notes, folds and footnotes

```markdown
> [!WARNING]
> Change the divider only while the transmitter is idle.

<details>
<summary>Full register list</summary>

Hidden until it is opened; always open in the PDF.

</details>

The limit is 921600 baud[^1].

[^1]: Measured at 100 MHz.
```

The five kinds are `NOTE`, `TIP`, `IMPORTANT`, `WARNING` and `CAUTION`.

## Links inside the document

```markdown
## <a id="sec-reset"></a>Reset behaviour

See [Reset behaviour](#sec-reset) and [the divider](#divider).

## Divider
```

- A heading can be linked by its name: lower case, everything but English letters, digits and
  Chinese characters becomes `-`. For a heading in another script use an `<a id>`.
- For a heading whose name may change, put `<a id="..."></a>` before its text and link to that. It works on GitHub as well.

## Checking

```bash
md2doc --check spec.md
md2doc --check --json spec.md docs/*.md
```

One line per fault: `file:line: level code: message`.

| Level | Meaning |
|---|---|
| `error` | something is missing, not drawn or shown as raw text: fix it |
| `warning` | it renders, but probably not as meant: look at it |
| `unchecked` | a drawing could not be judged here, in most cases because no browser could be started |

Exit code: 0 no errors, 1 errors found, 2 the check could not run, 3 no errors but something was not checked.

`--check` judges only whether md2doc shows what you wrote. Document rules (which chapters, which wording) belong to
your own project. To see the result, run `md2doc spec.md --out spec.html`.
