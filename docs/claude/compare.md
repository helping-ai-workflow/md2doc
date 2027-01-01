# Version comparison (比較版本)

版本與審閱 → 比較版本 compares what is on the edit page (saved or not) with an older text and shows one laid-out page with the
differences marked. Owner approved the looks on a preview (2027-01-01).

| Where | What |
|---|---|
| `lib/compare.js` | `compare(old, new, { assets })` → changes, each with its place, text, line ranges and the `edit` that takes it back. Pure: two strings in, no DOM, no files |
| `lib/compare-read.js` | Markdown → the tree of blocks and "atoms" (words) that is compared, and the `key` each has: two things with the same key lay out the same |
| `lib/compare-page.js` | `comparePage()` → the marked page: the reader's own renderer (`opts.compare` in `renderMarkdown`), the bar, the list, the old pictures |
| `lib/compare-view.js`, `lib/compare-view.css` | What that page does and looks like, in the view and in the exported file |
| `lib/editor/old-versions.js` | Which old versions there are (Git, `<name>.comments.json`) and their text and picture bytes |
| `lib/editor/compare-server.js` | `POST /api/compare`, `/api/compare/file`, `/api/compare/export`; `GET /compare/<n>` |
| `lib/editor/page/compare.js`, `page/review-menu.js` | The frame over the edit page, 還原, undo in the view; the toolbar menu (**a new item is one line of `ROWS`**) |
| `test/compare.test.js`, `old-versions.test.js`, `compare-page.test.js`, the `compare:` checks of `editor-click.test.js` | The rules below |

**What counts.** Only what lays out differently. Line wrapping, blank lines, table padding, list markers: same `key`, not listed. A new
kind of block or inline syntax needs a case in `compare-read.js`, or it is compared by its raw text. Numbers that only follow an
insertion (`numbered()`) are one line, 編號跟著調整, at the end of the list, with quiet marks. Blocks are lined up first, then words; Chinese by runs
of characters; blocks with too little in common show as deleted plus inserted, and so does a moved one.

**Taking changes back.** `edit` is `{ start, end, lines }` on the new text. Rule, held by random edits over the repo's documents
(`MD2DOC_COMPARE_SEED`, `MD2DOC_COMPARE_RUNS`): taking every change back, in any order, always ends, at the old text apart from what does not
count. Taking one back takes exactly that line off the list; what can only go back together (`edit.wide`) is one line naming all of it (`absorb()`, `alias`: the ids of the marks that lead to it). A change whose text is the same (an image file with new bytes) has `edit: null` and no button. 還原 is one `docState.commit`. Words and numbers are written `asIs`
(the old version's numbers stand); a block or section that comes or goes lets the numbers after it follow, as in any edit. With numbers following everywhere, an
old text whose own numbers were inconsistent flipped for ever (15 of 900 random runs). In a text with hundreds of changes the put-backs are checked
by every second one at once (`MANY_READS`), not one by one: 69 KB with 302 changes about 0.5 s alone (16 s before).

**Things whose words do not tell.** `[x]: address` lines are one change each (`definition()`), shown at every picture that uses them: a picture by reference is never
「圖檔內容有更新」 for it. Also one written in a quote or an item; gone or new with its
quote it is no line of its own. The number a list starts with is a change of its own; those after it only follow. Whatever gives an item another number goes through `numberedAs()`, which moves the lines under it
when the number is wider or narrower. A line of code goes back in the indent of the fence as it stands.

**The view is a page of its own** in an `<iframe>` of the same origin: nothing of it can touch the edit page's DOM, blocks or drafts, and leaving it gives
the caret and the scroll place back. They talk by `postMessage({ md2docCompare, value })`, checked for origin and source; `ready` is the page's
last statement. Undo in the view stops at the stack depth it was opened at. The view has the keyboard from the press on, before the open edit is written
(`settled`): what is typed meanwhile goes nowhere, and the caret is noted before it. A request from the page belongs to the comparison it was pressed in (`n`): ids are
numbered anew by the next one. A comparison that fails (server, or a page that loads without `window.md2docCompare`) is said once and waits for 重試; the first time the view closes, later
what was shown stays. 更新前儲存 (`.ed-update-leave`) lies over the view and has its own keys. Ctrl+P prints the view; the browser's menu prints the document (`@media print`). Under it the page is `inert`; banners stay above and can be pressed. A clean document changed on
disk reloads the page and the view opens again (`rememberForReload`); with unsaved changes the conflict card shows over it (the poll takes up to about 10 s).

**Everything old is data.** Git's text, the picked file and the JSON go through the renderer like the document: scripts in them get no nonce, and both the
view and the exported file (its own CSP `<meta>`) refuse them. Names are escaped. `nonceOwnScripts(html, nonce, kind)` is told which page it has (`edit`, `reader`): the other
page's column tag, or a second one, can only be the document's. Git is run only in `old-versions.js`, by `execFile` with an argument array, a timeout,
`windowsHide`, no pager, no external diff or textconv, no hooks, no lazy fetch; a name is always behind `--` or in a `<rev>:./path`. Settings that change what is listed are set by hand (`diff.relative`, `log.showRoot`), fields are parted by NUL. Test a new call against the hostile repository of `old-versions.test.js`.

**A version that is not UTF-8** is passed over when one is picked by itself and refused in words (415) when asked for: 還原 would write U+FFFD.

**Old pictures.** Only what the renderer draws (`lib/image-types.js`), ordinary files up to 64 MB (`readPicture()`): a link's definition may name a dump or a pipe. From the same commit; for a sent version, the file itself when it has not been touched since, else what Git had at that date. `picture()` answers bytes, `false`
(known to have changed, the old bytes are not to be had: 找不到舊圖 in its place) or `null` (not known: not said to have changed). Never the new one as the old one.

**The exported file** is `comparePage({ live: false })` handed to the 匯出 child process with `--page` (the input is a finished page, not Markdown). Print shows both
drawings of a changed one, each in its own frame.

Colours are `--cmp-*` in `compare-view.css`, light and dark: the reader page has no `--md-ed-*`. Measured (cloud container): comparing a 300-section document 0.1–0.2 s, opening it 1.4–2.4 s,
one 還原 in it 2.1 s; this README against 30 versions back 0.6 s.
