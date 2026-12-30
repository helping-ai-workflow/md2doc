# Windows app, updates and Node floor

Split out of `CLAUDE.md` (its former Repo Layout section) on 2026-12-19, text unchanged. Read this file before touching the Windows portable app, in-place update, code signing, the Node.js floor, the zip user journey.

**Windows portable app (v3.20.0, issue #93).** `windows/` is code, not docs (the docs-only rule
does not cover it), and the npm package never ships it (`package.json` `files` whitelist, `.npmignore`):

| Path | Purpose | Anchor |
|---|---|---|
| `windows/launcher/` | Rust GUI-subsystem launcher `md2doc.exe`: HKCU-only registration (`--register` / `--unregister` / `--status-json`, self-heal when the folder moved). Since v3.20.2 (issue #97) Register = `register_app` (the Open-with app) + `claim_default` (class default `Software\Classes\<ext>` = `md2doc.markdown`; until v3.42.1 it also deleted `FileExts\<ext>\UserChoice` / `UserChoiceLatest`, see "The default app is the user's choice" below); Unregister also clears that class default and `UserChoice` / `UserChoiceLatest`, since v3.42.1 only where they point at md2doc; self-heal runs `register_app` only and never claims the default. `RegRoot.file_exts` puts the `FileExts` keys under the test root too; launching `runtime\node.exe app\bin\md2doc.js --edit <file>` with no console and output to `logs\`, the no-argument status dialog. Since v3.22.0 a file inside WSL (`is_wsl_path(`: `\\wsl.localhost\…`, `\\wsl$\…`, their `\\?\UNC\` forms) is opened like any other (v1 refused it with a dialog, issue #93's v1 rule, superseded): `normalize_file_arg(` turns `\\?\UNC\x` into `\\x` (and `\\?\C:\` into `C:\`) before node sees it, the URL wait is `URL_TIMEOUT_WSL` (60 s, the first access may start the distro) instead of 20 s, and the log says `file is inside WSL`. Since v3.25.0 the status dialog is zh-TW with stacked command links (order = `BUTTONS`; since v3.42.1 啟用 / 停用 md2doc, see below), every dialog / MessageBox string is zh-TW while log lines stay English, `register_app` also writes the right-click verbs `md2doc.open` / `md2doc.pdf` under `Software\Classes\SystemFileAssociations\<ext>\shell` (not on the ProgID: one copy covers md2doc-as-default too, a second would list each verb twice; `owned_keys` deletes them; `needs_heal(` also fires when the PDF verb is missing, so an older registration gains them on the next launch), and `--pdf <file>` (`Mode::Pdf` in `launch.rs`) runs `md2doc.js --pdf <file> --out <same folder>\<stem>.pdf` (`pdf_path(`), waits for the child, no dialog on success. Pure decisions are unit-tested on Linux (`cargo test`); `#[cfg(windows)]` code is checked by cross-compiling (`--target x86_64-pc-windows-gnu`) and run only on the GitHub Windows runner | `fn plan(` |
| `windows/icon/` | The owner's icons (v3.21.2, redrawn in v3.21.3) as SVG source, the only form committed: `app.svg` / `file.svg` for 32 px and up, `app-small.svg` / `file-small.svg` (fewer details) for 24 px and under. The app icon is a white M on a blue gradient letter plate (left), with an italic # of four rounded bars woven over and under each other behind it, showing above, right of and below the plate; `app.svg` adds a soft `feDropShadow` under the plate (resvg 0.51 renders it; `src/icon.rs` checks the shadow pixels) and a faint white inner stroke, `app-small.svg` has neither and thicker bars. The file icon is a light page with a grey outline and folded corner, blue text lines on its right half, and a blue M letter plate overlapping its left edge. **No `.ico` or `.png` is ever committed**: they are generated at build time | `viewBox="0 0 64 64"` |
| `windows/launcher/build.rs` (icons) | Rasterizes each SVG with `resvg` at 16 / 20 / 24 / 32 / 40 / 48 / 64 / 256 px (`ICON_SIZES`; BMP entries below 256, PNG at 256), packs `OUT_DIR/app.ico` and `OUT_DIR/file.ico` with `ico`, and on Windows targets embeds them as icon resources 1 and 2, i.e. **index 0 = the app, index 1 = the `.md` file icon**: GNU in the same windres `.rc` as the manifest, MSVC through `embed-resource` (rc.exe; the manifest stays with the linker). The ProgID's `DefaultIcon` is `"<exe>",1` (`default_icon(` in `registry.rs`, part of `register_app`, so self-heal rewrites it and Unregister's ProgID delete removes it); the status dialog sends the app icon with `WM_SETICON` (`set_window_icon(` in `dialog.rs`). `src/icon.rs`'s tests read the generated `.ico` files (sizes, nothing blank, blue at 256 px); `windows.yml` checks the exe's two icons and the registered `DefaultIcon` | `fn build_ico(` |
| `windows/package.js`, `windows/smoke.js` | Build `md2doc-win-x64-v<version>.zip` (official `node.exe`, SHA-256 checked; `npm pack` of this repo installed with `PUPPETEER_SKIP_DOWNLOAD=1`, its node_modules then replaced by `windows/bundle.js`'s; the launcher) and smoke-test the unzipped folder on Windows (HTML with every diagram kind and highlighted code, PDF, the edit page's `/api/lib/*` engines and a Graphviz preview through the worker, save, CRLF, the folder against `ZIP_LIMITS`). Before the zip is written, `folderCensus(` / `censusProblems(` check the folder against `ZIP_LIMITS` (see the journey rule below). v3.21.4 pruned node_modules instead (`pruneNodeModules(`, an allow-list of file kinds: 14,848 → 3,503 files); v3.21.5's bundle superseded it and the prune code and its tests were removed | `function zipName(` |
| `windows/dialog-shot.ps1` (v3.25.0) | Run by `windows.yml` (Windows PowerShell 5.1; the file carries a UTF-8 BOM, or 5.1 reads its CJK as ANSI): opens the real status dialog under the registry test root, checks through UI Automation (they are panes of class `CCCommandLink` there, not buttons) that the command links exist with their zh-TW labels, stack vertically at one left edge and width, and are enabled as the state says (`next-step` also presses 啟用 / 停用 and checks that nothing in the window moves), screenshots it with `PrintWindow`, and closes it with `WM_CLOSE`. The PNGs are the `md2doc-dialog-screenshots` artifact. The Explorer menu itself is not captured: the verbs live under the test root, which Explorer does not read; the job runs the registered PDF verb's command line instead | `$want = @(` |
| `windows/wsl-smoke.js` (v3.22.0) | The `wsl` job of `windows.yml` (matrix WSL 1 / WSL 2, Ubuntu 24.04 through `Vampire/setup-wsl` pinned by commit): from the unzipped folder it opens a `.md` inside the distro through `\\wsl.localhost` (and `\\wsl$`), renders HTML / PDF into the distro, drives the launcher and the editor API (save, a second save on the returned mtime, an edit made inside WSL → 409, the same with `touch -r` → 409, asset paste / DELETE, Graphviz preview, draw.io staleness, `\\?\UNC\` form, a cold start after `wsl --terminate`), and checks every result from inside the distro (`wsl.exe … stat` / `base64`), never through the path it wrote by. Every check runs even after a failure; a JSON block of measured facts (the WSL version that really ran, mtimes, modes, inodes, timings) ends the log. An unusable WSL is a loud `INFRASTRUCTURE` failure, never a skip. Launch the launcher with `stdio: 'ignore'` (as Explorer does): with pipes, spawnSync waits for the detached node that inherits them | `function wslVersionOf(` |
| `windows/bundle.js` (v3.21.5) | Rebuilds the zip's `app/node_modules` (3.21.3: ~14,800 files; now ~49, the whole folder ~130). `bin/`, `lib/`, `vendor/` ship untouched (they read their own files through `__dirname`, spawn `lib/md2doc.js`, start `dot-worker.js`). The specifiers are **scanned** from `lib/` and `bin/`, never listed by hand: each bare `require('<spec>')` becomes one file at the path Node resolves it to (an esbuild bundle, or the file copied verbatim when it has no `require(` in it, e.g. highlight.js's core and languages, which `browserBundle` also reads raw); each `require.resolve` / `safeResolve` literal is copied verbatim (one an `exports` map does not list, e.g. `wavedrom/wavedrom.min.js` since wavedrom 3.6, is found in the package folder by `resolveSpec(`, as `safeResolve(` does at run time) (plus the woff2 fonts `katex.min.css` names). No `package.json` under node_modules; a package that is not installed (optional peers: `typescript`, `bufferutil`, …) stays a run-time require. One `THIRD-PARTY-LICENSES.txt` from esbuild's metafile. esbuild is a pinned devDependency, so every job that runs `package.js` runs `npm install` first. `test/windows-bundle.test.js` (in `npm test`) packs and bundles from this checkout into a temp folder outside the repo, then checks every specifier resolves inside it, the render (HTML and PDF) and the editor's engines and preview are the same bytes as this checkout's, and a file budget derived from `ZIP_LIMITS`. A new `require.resolve` of a computed name (like `browserBundle`'s) is invisible to the scan: add it to that test's list | `function scanSpecifiers(` |

**The default app is the user's choice (v3.42.1).** A successful registry write does not make md2doc the default.
Measured on the owner's Windows 11 25H2 (26200.10251), `.md` = VS Code, `--register`: the class default was written,
`UserChoice` was deleted and was still gone 35 s later (so UCPD neither blocked nor restored it), and
`AssocQueryStringW` still answered `VSCode.md`; `.markdown` answered nothing (Windows asks). Over every extension of that
machine without a `UserChoice`, the class default was generally used where no other program was a candidate in
`OpenWithProgids`, and generally not where one was; which program wins then (`.md`: the last used, `OpenWithList`'s MRU) is
inferred, not documented. So:
- `src/assoc.rs` asks Windows (`read_defaults(`, per extension) for the dialog and `--status-json` (`isDefault` = `.md`,
  `defaults` = both). Never judge the default from md2doc's own keys; `registry::test_handler(` does that for the test root only.
- The dialog (approved preview md2doc-9dbb v4) is one heading, one line, 啟用 and 停用; ✕ closes it. `dialog.rs`'s `view(` is
  every state. The text stays exactly two lines and changes through `TDM_UPDATE_ELEMENT_TEXT`; `TDM_SET_ELEMENT_TEXT` lays the
  whole dialog out again, which is the flicker the owner rejected. Longer text (a failure) goes to a message box.
- 啟用 registers, then always opens Settings at md2doc's page (`SETTINGS_URI_MD2DOC`; checked on that machine, it lists both
  extensions), or the general page where the link is not supported (`settings_page(`). It is disabled once `.md` opens in md2doc; `.markdown` is
  registered but never waited for (owner, 2026-12-24: hardly anyone uses it).
  The dialog re-reads the answer every second (`TDN_TIMER`, `REFRESH_MS`). `--register` opens nothing.
- Register does not delete `UserChoice` (it did not help, and lost the user's choice), and Unregister deletes it only when it is
  md2doc's. Never write `UserChoice` or its hash, never touch UCPD, never ask for administrator rights, never edit the MRU list to win.
- Under `MD2DOC_REG_ROOT` neither the real Windows is asked nor Settings opened; `dialog-shot.ps1 -State next-step` presses the
  buttons there and checks the text and that Settings stayed closed.

**In-place update (v3.36.0, approved preview Q7zivfCKm1TPshW3ZxDbzX, option A; batch 1).** The banner's
「更新到 X.Y.Z」 and the status dialog's install the newest release into the folder the zip was unpacked to. The work
is the launcher's, `windows/launcher/src/selfupdate/` (a program cannot replace the files it runs from):
`release.rs` (GitHub's answer, the host allow-list: https to api.github.com / github.com /
objects.githubusercontent.com / release-assets.githubusercontent.com only, every redirect followed by
`flow::fetch(` and checked; the ed25519 check over `md2doc-win-x64\n<version>\n<sha256>\n`), `unzip.rs` (its own
reader: names checked before anything is written, the unpacked folder compared with the central directory after
unpacking AND again before the swap, `check_tree(`), `swap.rs` (items move into `_old\` and in from
`_update\stage\md2doc\` by renames, md2doc.exe out LAST and in FIRST so a cut-short swap always leaves one to
double-click, each move journalled in `_update\journal.json`; `recover(` at every launch puts a cut-short swap
back), `flow.rs` (`download(` / `apply(` over the `Net` trait: the whole sequence runs in the Linux unit tests with
a fake network), `state.rs` (`progress.json`, the codes the page and the dialog word: `Fail`), `text.rs` (the
dialogs' zh-TW, the same sentences as `update-notice.js`'s `failText(`; a unit row compares them), `win.rs`
(WinHTTP with AUTOMATIC_PROXY and the logged-on user's credentials for a 407, the node.exe processes whose image is
`<root>\runtime\node.exe`, free space, the exclusive `_update\lock`, the new version's `--version`), `run.rs`
(`--update-download`, `--update-apply [--] <files>`, `at_launch(`: a staged update is swapped by the next
double-click when nothing runs from the folder). `src/update_dialog.rs` is the dialog's progress and result. The
release key's public half is `windows/update-key.pub` (build.rs embeds it; while it holds no key line nothing is
ever installed); the private half is ONLY the repository secret `MD2DOC_UPDATE_SIGNING_KEY`
(`windows/update-key.js`: `generate` for the owner, `check` before tagging in publish.yml, `sign` / `verify` in its
windows-zip job, which uploads `<zip>.sig` with the zip). A `test-update` build (cargo feature) reads a fake GitHub,
a throw-away key and forced failures from the environment (`run.rs`); `windows/update-smoke.js` runs every scenario
against it on the Windows runner and `windows/update-dialog-shot.ps1` presses the dialog for real. Batch 2
(v3.37.0) reuses the same tab at the same position: `POST /api/update/apply` runs a ROUND (`coordinate(` in
`update-install.js`) over this server and every peer session of the folder (their notes in
`<configDir>/sessions/<pid>.json` carry port and token; a peer is reached over HTTP with its own cookie). Each
server tells its pages `prepare` as an `md2doc-update` event on /api/alive (`roundPrepare(`); a page resolves what is
open, asks 「有未儲存的變更」 when dirty (`askToSaveForUpdate(`), notes its place (`updatePlace(`: the top block by
source line + its offset, the caret as captureCaretForSave() gives it, mtime) in sessionStorage AND
`POST /api/update/prepared`, and waits (`.ed-update-leave`). All ready → each server's resume note
(`sessions/resume-<pid>.json`), a plan, the peers end, `md2doc.exe --update-apply --resume-plan <plan>`; the
launcher swaps and runs `md2doc.exe --resume-session <note>` per session (the folder's exe: new or put back), which
starts node on the old port with MD2DOC_RESUME (cli.js `readResumeNote(`: old token, places; the note is deleted).
The waiting tab pings /api/ping until the address answers, reloads, and `restoreUpdatePlace(` (`lib/editor/page/update-banner.js`) scrolls and puts the
caret back (after `load`: the browser's own scroll restoration would undo it), then `POST /api/resume-ack`; the 「已更新」 note is then pinned under the toolbar (`.ed-update-pinned`, out of the flow, drawn before the place is measured) until × or `RESUMED_NOTE_MS` (10 s; owner choice B). No ack in
60 s, or the port taken: a new tab (`RESUME_WAIT_MS`); the old tab gives up after 90 s (`updateGaveUp(`). A
declined / blocked / timed-out round is `abort`ed everywhere and nothing is swapped.

**Code signing: not done (owner decision 2026-12-17); revisit before wide external distribution.**
`md2doc.exe` is unsigned, so a downloaded zip meets SmartScreen's 「Windows 已保護您的電腦」 on first run;
README's 「第一次執行的 SmartScreen 警告」 says what to press and how 解除封鎖 on the zip avoids it.

**Node.js floor: 22.12 (v3.31.0, owner decision 2026-12-17).** puppeteer 25+ is ES-module only and
declares `engines.node >=22.12.0`; `package.json` says the same, every workflow's `setup-node` is 22,
and `bin/md2doc.js` checks first (`lib/node-version.js`, `nodeTooOld(`) and prints one zh-TW + English
line instead of puppeteer's error. The Windows zip ships its own `node.exe` (`windows/node-version.txt`).

`.github/workflows/windows.yml` runs all of it on `windows-latest` and is **not a required check**:
it is path-filtered, and a path-filtered required check never reports on a PR that does not touch
those paths, which would block every other merge (see `.github/docs-only.sh`). md2doc-core bugs it
finds on native Windows are filed as issues, not fixed in the PR that found them. Development never
touches the owner's real HKCU and never opens a window on the owner's desktop: registry writes go
under `HKCU\Software\md2doc-test\<MD2DOC_REG_ROOT>` on the runner only. The release attaches the zip
from a `windows-zip` job in `publish.yml` that runs after the npm publish and never blocks it; a failed
zip is rebuilt with that workflow's *Run workflow* and the version. **Only the newest GitHub Release is
kept** (owner decision 2026-12-10): the same job then deletes every older release and its zip with
`gh release delete` (never `--cleanup-tag`: the git tags stay, `publish.yml` reads them to know what
is released, and each version's notes stay in `CHANGELOG.md`). No binary is ever committed to git.

**Think Through the User's Whole Journey With the Zip (owner rule, v3.21.4).** Anything shipped to
Windows users is checked along the whole path a colleague takes: download (zip size), unzip with
Explorer's "Extract all" (file count, path length: the 14,917 files of v3.20–v3.21.3 made it slow
and nobody measured it until users complained), first run (SmartScreen / Mark-of-the-Web prompts,
registering as the `.md` app), upgrading into a new folder (the old folder stays registered until the
new `md2doc.exe` is opened and 啟用 md2doc pressed; README says so), and removal. A
release that changes packaging reports the zip's file count, unpacked size and longest path (the
build log prints all three). Guard: `ZIP_LIMITS` in `windows/package.js` (260 files, 90-character
paths; 130 files from v3.21.5's measured 101 / 72 characters until the split of `client.js` reached 131, 160 until it reached 162, 200 until it reached 179; v3.21.4's were
4,000 / 140 over a pruned 3,503 / 109) fails the build via `censusProblems(`, `windows/smoke.js`
checks the unzipped folder against the same limits on Windows, and `test/windows-package.test.js`
pins both numbers.

## No console window (v3.48.1)

The portable app's node has no console (the launcher starts it with `CREATE_NO_WINDOW`), so every
process it starts without `windowsHide` opens a cmd window that flashes. That includes what a library
starts: puppeteer closes the browser with `execSync('taskkill …')`, which `hideKillWindow` in
`lib/chromium.js` hides (its test in `test/cli.test.js` fails when puppeteer changes that command).
Any new `spawn` / `exec` reachable on Windows passes `windowsHide`.

`windows/quiet-smoke.js` (windows.yml) watches every window while a document is opened and closed in
the real browser, a PDF is written and the update runs, and fails on a console window. It starts
everything with `__COMPAT_LAYER`, as Explorer does on a double-click, and a control window proves the
watch works. Seen red on the v3.48.0 code: both closes, the PDF and the update. A change to starting,
closing or updating on Windows is checked there, not on the owner's PC.
