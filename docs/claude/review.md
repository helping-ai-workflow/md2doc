# Review comments (v3.54.0)

匯出審閱版 makes an HTML file colleagues comment in; 匯入意見 takes their files back; 處理意見 is the panel beside the
text on the edit page. The comments live in `<name>.comments.json` beside the document.

| Where | What |
|---|---|
| `lib/review-text.js` | `readDocument(md)`: the text a reader sees, without white space, and the source of each character |
| `lib/review-place.js` | `placeAt` / `find`: a place written down and found again in one text. Also inlined in both pages |
| `lib/review-carry.js` | The same place in the text as it is now, from the source that was sent |
| `lib/review-apply.js` | `planOf`: what 套用 writes, or why it is not offered |
| `lib/review.js` | The file, merging a returned copy, `view()`, done marks and replies |
| `lib/review-copy.js`, `review-tool.js` | The review copy: made from the ordinary HTML, and its tools |
| `lib/review-balance.js` | The end tags a document leaves out, put behind it in the review copy |
| `lib/review-ui.js`, `review-css.js` | What both pages share: the text of a page, marks, a card, the look |
| `lib/editor/review-file.js`, `page/review-panel.js` | `POST /api/review`, and the panel |
| `test/review.test.js`, `test/review-file.test.js` (`npm test`); `test/tools/review-copy.js`, `review-edit.js` (reader-click, editor-click) | The rules, then both pages as their users work them |

**The ordinary export is not touched.** The review copy is that HTML with parts put in by `review-copy.js`.

**Finding the place again.** One rule above the others: when it is not certain, the comment says 「原文已修改」 and stays in the
list. A mark on the wrong words is worse than no mark. Three readers of the text have to agree, character for character: the
source (`review-text.js`), the reader page and the edit page (`readPage` in `review-ui.js`). White space counts for nothing;
a picture, diagram or formula is one character (`OBJ`). **New syntax or new chrome inside the content** has to be read the
same by all three: leave chrome out in `CHROME`, and run `the edit page reads the same text as the source`. An edit-page box
that holds the document's words goes into the `:not(…)` of `CHROME` (an allow-list: what is not named there is chrome).
A line that is a whole block and was moved as it is is followed when there is only one of it, before and after.
A diagram whose source changed is 「原文已修改」; a picture is known by its own source, so a change beside it does not matter.

**套用** replaces only the words that differ, so the formatting around them stays. What it would write is read again first, and
offered only when the text then says exactly what was asked and everything else what it said. Otherwise the card offers 複製.
The edit is one `commitRangeEdit`, so one undo step; the panel remembers that step, and the comment is done while
`docState.stack` holds it. The file is told when the document is saved (`reviewSaved()`), so an undo and a save open it again.
What the page remembers of it gives way as soon as somebody else has spoken: 標示完成 / 重新開啟, another window, a colleague's
newer words (`forget()`). Several presses are done one after the other (`apply()` queues). A review copy made before the
save is told what is applied (`untold()`); only that copy, not the file.
Known limit: one applied, not saved, and brought back from a crash draft reads 「原文已修改」.

**The file.** `{ version, reviews: [{ id, label, date, source }], comments, removed }`. `removed` is
optional: `[{ id, by, date }]`, the comments their own writers took back (below). An entry is kept
also when its comment never came in: a later file may still hold it, and the order of import changes nothing. `source` is the whole Markdown that was sent
(the last 10 kept); 比較版本 reads it. Made by the first export or import, never by opening. Written whole through
`writeDocument()`, keys in a fixed order, unknown keys kept. One that cannot be read is told of and never written over. The
same text exported again uses the last entry.

What it would grow beyond 64 MB (`MAX_BYTES`, also the most that is read) costs it the oldest `source` first; then the write is
refused. Too large and damaged are told apart.

**A comment deleted by its writer** after it was sent is named in the copy (`removed: [{ id, by, date }]`; the next person's copy
passes it on). 匯入意見 takes it out when `by` is its writer's and the author has done nothing with it; otherwise it stays and
says 「審閱者已撤回」. The file remembers it, so an older copy does not bring it back. That a copy lacks a comment means nothing.

**套用 is worked out for one row or item**, not the whole table or list (`stretchOf()`): each way of writing it is read again, and
the page asks for every comment after every edit. 600 rows with 100 suggestions: 37 ms after a changed cell. A single paragraph
or code block of hundreds of lines with that many suggestions is still read whole each time.

**What comes back is data.** The edit page takes only the text of `#md2doc-review-data` out of a returned HTML, never runs or
inserts the page; `review.js` checks its shape and `LIMITS`; all of it is shown with `textContent`. Into a page it goes
through `scriptJson()`. A copy of another document (a review this file does not know, and
another name) is refused.

**The file may change under an open page** (a `git pull`, another window). Every request reads it again and changes only the
comment it names, so nothing is written over; one that is gone is told of. 處理意見 in the menu asks as the menu opens.
匯出審閱版 sends what is on the screen, saved or not: the HTML and `source` are made from that one text, and the notice says so.

**No script of the document runs in a review copy** (the ordinary page runs them): its policy lets through only what carries
the nonce `review-copy.js` puts on md2doc's own. The document may hold the template's own words (`<main class="content" …>`,
a second data block), so the column begins at the first and ends at the last, and `review-tool.js` finds its blocks by nonce.
What the document leaves open (`<a name="x">`, a `<table>`, a `<!--`) is closed behind it, or the tools would stand inside it or be
swallowed. When they do not start, the page says so (`toldOfFailure()`).

**One press acts once**: `onePress()` in `review-ui.js` swallows a second press at the same spot within half a second and a
held Enter, because the cards move after the first. A new button that acts belongs in the selector its caller passes.

**The cards may be drawn anew at any time**, so: an answer that says the same draws nothing; a draw waits while a press or an
input method is under way (`held`, `composing`); a reply half written keeps its box whatever the file says, goes along when
the page reloads itself (`keepReply()`), and warns on leaving (`unsent()`). ✕ puts the caret back through `caret-keep.js`.

**Marks** are CSS highlights, so nothing is put into the document (on the edit page a node there would be written to the
`.md`). Pictures get a box laid over them. Nothing of it is printed, or in a screenshot, in either page.

**Measured** (cloud container, 200 comments): review copy, a card chosen 22 / 34 ms (Chromium / WebKit); edit page, a card
chosen 58 / 60 ms, one applied 457 / 461 ms.
