# Unsaved work that survives a crash (drafts)

What is typed on the edit page and not saved is kept by the local server, so a browser crash, a killed md2doc, a power cut or a
tab closed by mistake does not lose it. A bar under the toolbar offers it back the next time
the file is opened. The page's API, for tests: `window.__md2docDrafts`.

| Where | What |
|---|---|
| `lib/editor/draft-store.js` | The files, the leases, the clean-up, and `handleDraftRequest()` for `POST /api/draft/write`, `list`, `read`, `discard` |
| `lib/editor/page/drafts.js` | `textNow()`, what the file would hold if everything were committed now, and when it is written |
| `lib/editor/page/draft-bar.js` | The bar: 還原, 捨棄, ✕, the time when there are several |
| `lib/editor/client.js` | The hooks: `draftSession` in `setDirty()` and `sendSave()`, and its `create()` at the end of the file |
| `lib/editor/server.js` | The routes, and `drafts.hold` / `release` in `registerAliveConnection()` |
| `test/draft-store.test.js` (`npm test`), `test/draft-recovery.test.js` (`npm run test:browser`) | The store and the routes; SIGKILL and everything else in real browsers |

**The files.** `<configDir>/drafts/<hash of the document's path>.<draft id>.json`, folder 0700, file 0600; `configDir` is
`settings.defaultConfigDir()`. A server without it (most tests) has no drafts: the routes answer 404 and the page's half does nothing (`ED.drafts`).
Not beside the document (it would show in people's Git trees), not in localStorage (the origin changes with the port). A draft holds
the whole text, the path, the mtime and SHA-256 it began from, and the time. Written to a temporary file, fsynced, renamed. The
folder is made by the first draft, never by opening a file. Drafts older than 30 days, of any
document, go in the background when a page asks for its drafts (each does as it opens) or writes one, once a day.

**One draft per page load** (its id is the page's `drawioClientId`), so two tabs or two processes never write the same file. A page
that is still open holds a lease (`….open`, renewed every 15 s while its `/api/alive` is open); `list` marks such a draft `inUse`
and the page does not offer it. A lease 45 s old, or of a process that is gone, counts for nothing.

**When it is written.** 0.8 s after the last change, and every 3 s while typing goes on; also when the page is hidden or left
(`keepalive` only takes about 60 KB, so a longer document relies on `beforeunload` and the last timed write). Removed when the
page's text is the saved text again: a save, an undo, typing deleted. A failed write is retried after 5, 15, 60 s and says nothing.
While a write or a removal is out, what the server holds is not known (`STALE`), so a page left then still takes its draft away.

**`textNow()` is a pure read** and gives what the commits write. What the block being typed in writes is planned in one place,
`lib/editor/page/burst-write.js`, which `resolveBurst()` commits and a draft reads: **change a write rule there** and both have it (a new
list paragraph: `list-para-plan.js`). What an engine wraps typed text in is taken off a copy (`settledCopy()` in `engine-marks.js`, which asks
the surface on the page what is bold: a copy has no computed style). Still mirrored by hand: the row of an emptied paragraph,
`resolveTransientBurst()`, `retryPendingStructure()`, and every `activeEditor` through its `snapshot()`.
**When you change one of those, or add an editor that
keeps typing outside `lines`, the draft must follow**: give it a `snapshot()`, or a line in `readState()`, and a row in `SURFACES` of
the browser test, which compares the draft with what Ctrl+S writes, byte for byte. So do its `the draft is the save` checks after each of
a run of random edits from fixed seeds (`MD2DOC_DRAFT_SEEDS=300 MD2DOC_DRAFT_FIRST=1000` tries others). While a commit's render is out the draft waits
(up to 2 s, then `lines` alone).

**A field of the waveform editor still being typed in**: the editor says what its text would be (`typedPatch()` in `wave-ui.js`,
`patchWith(` in `wave-store.js`), and `withWaveTyping(` puts it in the lines. Ctrl+S and closing the editor write it (`settleFields(`).

**A formula held in its field** (LaTeX the file could not read back) is written nowhere by the page, so a kill would lose it. A block one
is read from its field (`mathText`). An inline one is put in its chip while the text is read (`textNow()`), so every serializer writes it
where it stands; the surface's dirty watcher is emptied after, or each read would ask for the next. Restored, it is the text as typed.
A paragraph, a heading and a quote go through `typedAsWritten()`, a table gets the link definitions: a draft has the spelling a save keeps.

**The bar** (`lib/editor/page/draft-bar.js`; owner's choice A, 2026-12-30) draws what `offers()` returns, each time `md2doc-draft-offer`
says it changed. It is a `.ed-update` bar, so screenshot mode, printing and the Markdown views hide it as they hide that one. ✕ is remembered
by the page only. It is **sticky**, unlike 「有新版本」: a page a browser opens again after a crash is at its old scroll position, where a bar
above the text would not be seen. `--ed-draft-h` is its height, for what has to keep clear of it (the outline, a heading jumped to, the pinned note
after an update). Its `role="status"` element is on the page, empty, from the start (a screen reader may not read a region that comes filled);
it is `.ed-update` only while it says something. 捨棄 wants a second press of its own: not a double click, not within 500 ms, not a held
Enter, and anything done elsewhere takes the question back. The focus goes back to where it was, or to `.content`, never to `<body>`. A bar
that comes or goes keeps the text in place by scrolling, except at the very top. A draft that is gone by the time 還原 is pressed only leaves the bar: 「草稿仍保留」 would be false.
A 捨棄 the server refuses says 「無法捨棄：<原因>。」 with the cause the system gave (`discardReason()` in the store; owner decision, 2026-12-30, after nano and
VS Code), never "try again later"; the bar and the draft stay.

**Restoring.** `restore(id)` puts the draft's text on the page as one undo step; it is unsaved work. Never applied by itself. The
restored draft stays on disk until its text is saved (`saved()`) or it is discarded: undone, the page is clean and closes without a
question, so the draft is on offer again (`followRestore()`), and a redo takes it again. Whether it is in the page's text is asked of
the undo stack (`standing()`), never remembered: with two drafts restored one over the other, the newest restore that still
stands decides, and the other draft is on offer. Meanwhile the page's own draft names it (`from`): `list` offers only the later
one, and `removeAll()` removes both.

**The file changed since the draft began** (`changedOnDisk`, by content hash): `read` compares again at the moment of the restore,
since the page itself may have saved with the offer open. The page's `mtimeMs` is not touched. `saving()` works out the base of each
save as it leaves: with such a draft in the text it is the draft's old one, so the server answers 409 and the conflict card asks. That
holds from the moment the text is in `lines`, before it is drawn, and ends with an undo or 仍要覆寫 (`overwrites()`).

**One key per document, worked out once** at the server's start (`keyOf()`). A file that is away for a moment (a branch switch)
cannot be resolved, and through a symbolic link it would look like another document. A mapped Windows drive should gain from the same
rule; not tested.

**Not kept.** A waveform gesture the source cannot express (`waveUnwrittenEdit`); typing in a block holding markup the page cannot
write back (a save drops it too); an empty line an Enter opened; a picture still uploading; a file renamed or moved since. The last
0.8 to 3 s of typing before a kill. A symbolic link pointed at another document while md2doc has it open: the drafts stay under the
document it was started on.

**Measured** (2026-12-29, 4-core cloud container, Chromium, a generated 3,453-block / 692 KB document, 180 keys in rounds of 60,
drafts off and on in turn): key to painted frame, median 25.0 / 24.4 ms and 95th percentile 32.9 / 30.1 ms in a paragraph, 28.1
/ 26.5 and 90.7 / 90.5 ms in a table cell, so no difference beyond noise. Reading the page for one draft took at most 2.0 ms in
the paragraph and 8.2 ms in the table; 180 keys made 5 and 7 writes. A key itself only sets a time.
