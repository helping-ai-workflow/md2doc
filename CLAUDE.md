# md2doc — Contributor Notes

## Topic Notes (docs/claude/)

Per-feature implementation notes live in `docs/claude/`, one file per topic. **When you touch a topic, read its file first**; it says where the code is and which rules and tests guard it.

- [`lib/md2doc.js` region map](docs/claude/lib-layout.md): Where each part of `lib/md2doc.js` lives, with a `grep -n` anchor for each region.
- [Render and open-time performance](docs/claude/render-perf.md): Reader diagrams drawn at render time, and the render-time and edit-page render perf rules, each with its test.
- [Edit page features](docs/claude/edit-page.md): Screenshot mode, the outline and keys, TOC chevrons, the document as Markdown (three views), in-place editing (formulas, footnotes, 文件資訊, lists and code in quotes, nested quotes) and the edit-mode list renderer.
- [The edit page's feature files](docs/claude/editor-modules.md): How `lib/editor/client.js` is split into `lib/editor/page/*.js`, how a file gets shared state and functions, and the line limit on `client.js` (it only shrinks: new edit-page code goes in its own file).
- [Windows app, updates and Node floor](docs/claude/windows.md): The Windows portable app, in-place update, code signing (not done), the Node.js 22.12 floor and the zip user journey rule.
- [Edit server and export](docs/claude/editor-server.md): The edit server's session token and CSP, the 匯出 button, and how `/api/preview` differs from `/api/render`.
- [Unsaved work that survives a crash](docs/claude/drafts.md): The drafts the server keeps while the page is edited, how they are read off the page, and what a new kind of editor owes them.
- [Review comments](docs/claude/review.md): The review copy colleagues comment in, `<name>.comments.json`, how a comment's place is found again, 套用, and the panel on the edit page.
- [Diagrams on paper and the error box](docs/claude/diagram-page.md): `lib/diagram-page.js`: tall diagrams cut between boxes, wide waveforms folded into rows (PDF and print only), and the one box for a diagram that cannot be drawn, with the source line to change.
- [Numbers and cross references](docs/claude/numbering.md): `lib/numbering.js`: figure, table and section numbers and the links to them kept right by every edit, the `@` list, dead references.
- [Version comparison](docs/claude/compare.md): `lib/compare*.js` and 比較版本 on the edit page: what counts as a change, 還原, old pictures, the exported page.
- [`--check`, `--syntax` and the writing skill](docs/claude/check.md): The checker, the writing guide agents read, and what a new piece of syntax or a new warning has to add to them.
- [Browser click checks and sharding](docs/claude/browser-tests.md): The reader and editor click-through checks and how test runs are sharded and run in parallel.

## CI Minutes Are Paid (2026-12-16)

The organisation pays for Actions minutes. GitHub bills each job's run time **rounded up to whole
minutes, per job**, and a Windows minute counts twice, so a job's fixed cost (start, checkout,
`npm install`, browser setup: 30–70 s, measured below) plus its rounding (half a minute on average)
is paid once per job. Four rules, each already in the workflows:

- **Concurrency cancel.** `ci.yml`, `browser.yml` and `windows.yml` carry
  `concurrency: { group: <workflow>-<PR number or ref>, cancel-in-progress: true }`: a new push to a
  PR cancels the run still going for the old head. `publish.yml` keeps its own group with
  `cancel-in-progress: false` (a release is never cut in half). The aggregates `test` and `click` stay
  `if: always()`: a superseded run reports them RED on its old commit, never green, and the newest
  commit's run is never cancelled by an older one. Measured before: 16 CI and 20 browser runs since
  2026-12-01 were superseded while still running (`batch4-export` alone: four in a row).
- **Timeouts.** Every job of `ci.yml` and `browser.yml` has `timeout-minutes` (scope / aggregates 5,
  test jobs 20, perf 15; the measured jobs take 6–8 min), `windows.yml` 20 (was 45, billed ×2).
  Without one a hung browser runs to GitHub's 6 h default.
- **Few, full jobs.** Pack work onto a runner's 4 cores rather than spreading it over more runners:
  `main` is one process that mostly waits (measured on the 4-core container: alone ~300 s, beside
  journey x4 322 s with journey's own 306 s unchanged), so it shares a runner with a long suite.
  The wsl legs of `windows.yml` test the zip the `windows` job built (artifact `md2doc-win-zip`,
  one-day retention) instead of each running `npm install` + cargo + `package.js` again (~85 s a leg,
  billed ×2). Before adding a job or a matrix leg, count its fixed cost.
- **No duplicate runs.** Each workflow runs on `pull_request` (and by hand); nothing on `push` to
  `main` re-runs a suite (`publish.yml` has no `npm test`). Push once, after the green local gate
  (next section): every push to a PR is a full paid run of all three workflows.

**Re-run only the jobs that failed, and only once.** When one shard of a run goes red, re-run the
failed jobs (`gh api -X POST repos/helping-ai-workflow/md2doc/actions/runs/<run_id>/rerun-failed-jobs`,
or "Re-run failed jobs" on the run's page), never the whole workflow: a full `browser` re-run repeats
all eleven jobs, about 65 billed minutes, to retry one 8-minute shard. Read the failing check's log
first. **If the same shard fails twice, do not re-run it again**: it is a real failure (or a check
that judges by fixed time and needs the deterministic rewrite), so find the cause. Measured
2026-11-19 to 2026-12-19: seven full `browser` re-runs, each because one shard was red, about 450
minutes; two of them failed again on the same shard.

Measured before (run 49824370694 / 49824370698 / 49811432041, PR #116 / #115, billed = each job's
duration rounded up; jobs API; wall = run start to last update): `CI` 7 jobs **28** min, 6.3 min
wall (test steps: main 307 s, runtime 235 / 256 s, journey 216 / 156 s; setup per job 25–45 s,
poppler 23 s of it in `main`), `browser` 15 jobs **94** min, 10.5 min wall (editor-click 37–71 s
browser setup + 330–412 s test step each, the WebKit `install-deps` alone 41 s), `windows` 3 jobs
11 min = **22** billed, 3.8 min wall: about **144 billed minutes per push** to a code PR (windows
only when its paths change). PR #119's first run (49852233403 / 49852233073 / 49852233251): `CI`
**17** billed, 7.4 min wall (`main + journey x4` 427 s, `runtime x4` 401 s); `browser` the seven
click-checks jobs that ran their tests 418–552 s each, 64 billed with perf; `windows` 22 billed
(wsl legs 150 s each, 6 + 6 instead of 8 + 8, but the windows job's cargo was cold: 276 s).

**Caches are per branch.** A pull request reads its own branch's caches and `main`'s, nothing
else, and these three workflows run on pull requests only, so `main` held no cache and the FIRST run
of every new PR branch started cold: npm, the Playwright browsers (PR #119: no WebKit cache, then a
slow apt mirror held one job in `playwright install` until its 20 min timeout cancelled it) and
cargo. `cache-warm.yml` fills them on `main` (when the browsers action or the Cargo files change, weekly,
and by hand: do that after a Playwright upgrade) and does nothing on a hit. A new cache key read by a PR workflow
belongs in it. `npm install` uses `setup-node`'s npm cache keyed on `package.json`
(`package-lock.json` is gitignored: versions still resolve fresh, only tarballs come from the cache).

**More workers is not free for timing checks.** reader-click runs 3 workers, not 4: with 4 on the
4-core runner WebKit missed the sidebar's first animation frames (`sidebar D1`, PR #119's first
run). editor-click runs 4. The repository is public, and GitHub's standard hosted runners are free
for public repositories: if the bill does not move, check what is billed before cutting further.

## Push Once, After a Green Local Gate

**Do not push a fix to see whether CI likes it.** On a feature branch, commit
locally and keep going; push only after the full local gate is green on a clean
tree (`git status` empty). The two commands run one after the other, never at the
same time (each already uses every core it should, and the timing suites inside
`test:browser` run only after the click workers have exited):

```bash
npm run test:parallel     # everything CI's test jobs run: npm test's main group beside 3 shards of each long suite (~8 min here)
npm run test:browser      # Chromium + WebKit click checks with parallel workers, then the timing suites (~50 min here)
```

`rtk proxy npm test` (sequential, about 40 min) and `npm run test:browser:chromium` /
`test:browser:webkit` / `test:browser:perf` still work; each piece is well under a cloud
session's 2-hour limit for one background command.

CI is the final confirmation and should run once per batch, not once per fix.
It is still worth that one run: the runner lays the page out at fractional
pixels this machine does not, and v3.10.0's ⠿ / row-grip contact only showed
up there (CI #66). Learned the hard way on PR #44: pushing after every fix let
CI find the next leftover each time, roughly fifteen 40-minute runs in a day.

Before a long run, sweep every test for every way a changed contract is read
(a button count AND the counts derived from it, a selector AND its sibling
spellings, a message AND its fragments). The long suites stop at the first
throw, so each site the sweep misses costs one whole run.

The exception is a handoff push (the branch has to move to another machine):
push, and say in the PR that it is unverified.

## Release Flow

Tests run **once per release, on the pull request**. `main` is protected: merging
needs a PR whose `test` (CI) and `click` (browser) checks are green on a branch that
is up to date with `main`, and nobody pushes to `main` directly. So a merge lands
exactly the tree that was tested, and nothing re-runs the suites afterwards: the
push to `main` runs only `publish.yml`, which does not run `npm test`
(before this, v3.12.1 ran `npm test` four times — PR, merge, release commit, tag —
about 145 runner-minutes and 40 minutes between merge and npm).

The version is bumped **inside the PR**; the merge releases it (since v3.18.6):

```bash
# on the feature branch, before merging:
npm version <major|minor|patch> --no-git-tag-version   # package.json only (package-lock.json is gitignored)
# CHANGELOG.md top heading: ## vX.Y.Z — YYYY-MM-DD
git commit -am "chore: release vX.Y.Z"
# push → PR → wait for `test` and `click` → merge (keep every commit):
gh api -X PUT repos/helping-ai-workflow/md2doc/pulls/<N>/merge -f merge_method=merge
```

The push to `main` triggers `.github/workflows/publish.yml`. When `package.json`'s
version has no tag yet, that one job runs `scripts/release-check.js` (tag =
`package.json` version = top CHANGELOG heading, commit on `origin/main`) → a smoke
render → creates the annotated tag `vX.Y.Z` on the merge commit (with its
`GITHUB_TOKEN`) → `npm publish`. A merge that leaves the version alone (docs-only)
finds the tag already there and stops after its first step. The registry updates
within a couple of minutes. Nobody pushes a tag by hand any more — a cloud session
cannot (its proxy refuses tag pushes) — but a hand-pushed `vX.Y.Z` still works:
the same file runs the same checks without the tagging step, and a version already
on npm is never published twice.

The tag and the publish are one job on purpose: a tag pushed with `GITHUB_TOKEN`
starts no other workflow, so a separate tag-triggered job would never run.

Check the release: `gh api 'repos/helping-ai-workflow/md2doc/actions/workflows/publish.yml/runs?per_page=1' --jq '.workflow_runs[0] | .head_branch + " " + .status + " " + (.conclusion // "")'`
(`main completed success`) and `npm view @helping-ai-workflow/md2doc version`.

**Do NOT run `npm publish` manually.** The auto-publish handles it. Manual publish risks racing the GitHub Action or publishing an out-of-sync build.

**Verify locally** with `npm install -g @helping-ai-workflow/md2doc@latest && md2doc --version`.

Feature branches that aren't ready to ship: just push the branch (no version bump).

### README Moves With the Change

**A user-visible change (a new feature, a change in behaviour, a change in the interface) updates
`README.md` in the same PR. When the interface visibly changes, re-shoot the affected screenshots
with `node docs/readme/shots.js`** (it renders `docs/readme/demo.md` and writes
`docs/images/readme/*.jpg`; update the script when the UI it drives has moved, and the captions
under each image in `README.md`). Owner decision, 2026-12-11, after the README fell behind
v3.15–v3.21.2 (the bake-at-render-time diagrams, the sidebar rail, both screenshot modes).
The owner watches the repo's size: keep the shots JPEG, no larger in pixels than before, and each
file at or under the one it replaces (`QUALITY` in `shots.js`). For Mermaid to be baked the way a
user sees it, run the script with a Chromium puppeteer can launch (in a cloud session:
`PUPPETEER_EXECUTABLE_PATH` set to the `chrome` under `/opt/pw-browsers/chromium-*/chrome-linux64/`).

### UI Changes Are Previewed First (owner rule, 2026-12-16)

Any user-visible change (controls, menus, banners, dialog and message text, layout, PDF look) is
shown to the owner as a clickable artifact preview and approved **before** it is implemented. Until
then, build only the plumbing that nothing draws (a server route, a client state or event), and give
any text the user could meet a plain placeholder marked as pending the preview. After implementing,
screenshot the real page and compare it with the approved preview before the PR merges. A bug fix
that restores the expected behaviour without new chrome is not gated.

### Edit In Place, Notion-Like (owner rule, 2026-12-16)

Text content on the edit page is edited directly where it is shown, with the caret in place, never
through a separate source box. Raw / MD 原始碼 editing is acceptable only as an explicit secondary
option (⠿ → MD 原始碼) or for diagram sources. Any block that can only be edited through a source
box is a gap to report to the owner, not a finished feature. v3.28.0 moved blockquotes and callouts
to in-place editing because of this rule (before, a click on a quote opened the raw box, and the
first draft of callouts did the same; the owner rejected it). Still source-only today, and reported:
footnote definitions with continuation lines, and a quote holding a table, a diagram, an item of two paragraphs, a quote inside a list item,
a callout inside a quote, or a lazy (`>`-less) continuation line.

### Reader and Edit Page Stay Consistent

A control that exists on the reader page and is brought to the edit page (or the reverse) keeps the
same position, icon and behaviour unless the owner asks otherwise. v3.21.1 put the edit page's
screenshot button in the editor toolbar instead of the reader's TOC header (`#capture-mode-toggle`),
nobody compared the two pages, and the owner found it (fixed in v3.21.3). Before calling such a change
done, screenshot the reader and the edit page side by side at the same viewport and compare where the
control sits.

### Docs-Only Pull Requests

A PR that changes nothing but `README.md`, `CLAUDE.md` and `docs/**` skips the
whole gate: no local `npm test` / `test:browser`, no version bump, no tag. Both
workflows still run, but their `scope` job (`.github/docs-only.sh`) skips every
test job, so `test` and `click` go green in about a minute and the PR can merge.
GitHub shows the new README at merge; the npm page keeps the old one until the
next release that ships code. Ask the user before turning a docs-only change
into a release. (v3.14.1 shipped a README rewrite through the full flow: about
1.5 hours, and the user called it too long.)

`CHANGELOG.md` is not on the list: `test/editor-client-runtime.test.js` edits
the real `CHANGELOG.md` as a fixture, so a change to it runs the suites. Adding
a path to the list in `docs-only.sh` means first grepping `test/` for every
read of it.

If the repository ever becomes private, the free plan loses branch protection and
the "tested once on the PR" guarantee with it — restore the `push: main` trigger in
`ci.yml` and `browser.yml` and the `npm test` step in `publish.yml` first (since
v3.18.6 a push to `main` publishes a new version straight away).

## When Touching `renderer.table`

The custom table renderer emits `<colgroup>` + per-cell `class="cell-narrow|cell-prose"` based on a content heuristic (`classifyColumns` in `lib/md2doc.js`). Two non-obvious rules:

1. `unbreakableRun` regex omits `_` — snake_case identifiers like `pmac_tx_tvalidchk` would otherwise be classified as one 17-char unbreakable token and never reach the ≤ 12 narrow threshold. `_` is treated as a break point for classification only; CSS `white-space: nowrap` on `<td><code>` still keeps the rendered token whole.
2. The heuristic uses **data rows only** for `hasWhitespace` / `maxTokenLen` / `avgCellLen`. Headers like "Clock Domain" contain whitespace but are not representative of cell content. Header is used as fallback only when the column has no data rows.

If you change either rule, re-run `npm test` and visually re-check `mac_merge_tx_spec.md` rendered output — that's the realistic stress test for the heuristic.

## Lightbox Zoom — Do NOT Use `transform: scale()`

`.lightbox-canvas` is resized in px (`width = naturalWidth * zoom`) and its child is
`width: 100%; height: auto`. That is deliberate: a CSS transform scales the painted
pixels but leaves the scroll extent at the pre-zoom size, so the enlarged edges become
unreachable — which defeats the whole point of the overlay. `test/lightbox.test.js`
asserts `stage.scrollWidth > stage.clientWidth` after zooming, and a transform-based
rewrite fails it.

`.lightbox-stage` needs `position: relative`: it must be the canvas's `offsetParent`
for the cursor-anchored zoom maths.

## CSS Cascade — Read Before Editing

`.content { min-width: 0; flex: 1 1 auto; }` is the flex base for the content column; **do not** add `overflow-wrap` / `word-break` here — those are prose-only and live on `.content p, .content li, .content blockquote`. There's a test guard asserting this; if you regress it the suite will fail.

Sticky first column uses `position: sticky; left: 0; background: #ffffff` on `tbody td:first-child` + `thead th:first-child`. v3.8.0 removed zebra striping and the grey header (horizontal rules only); the first column keeps its opaque white so horizontally scrolled cells don't show through it.

## Dark Mode — Colours Go Through `lib/theme/tokens.js`

The reader's colours are themed by a post-pass (`applyReaderTheme`, called at the
end of `renderMarkdown`), not by editing the HTML template literal. Every colour
literal in the reader `<style>` block that has a role in `THEME_TOKENS` is
rewritten to `var(--md-<name>)`, and `:root` defines it from
`THEME_TOKENS[].light[0]` in `lib/theme/tokens.js`. To change a light colour, change
the literal in `lib/md2doc.js` AND its `light` entry in `THEME_TOKENS` (and set its
`dark` value); an edited literal that is no longer in the table is neither rewritten
nor themed, and the allow-list check fails if the two disagree.

**Adding a new colour literal to reader CSS:** give it a role in `THEME_TOKENS`
(light literal + dark value) or, if it must stay fixed, add it to `KEEP_LITERALS`
with the reason. `test/reader-design.test.js` fails on any literal that is in
neither — that is the allow-list doing its job. Rules whose selector contains `.lightbox`
are skipped (already dark). Since v3.10.0 the editor is themed: its chrome uses `direct`
roles (`ed-*`, `syn-*`) written as `var(--md-…)` in the CSS — a direct role's light value
never claims a reader literal — and the waveform editor keeps literals mapped by `wave-*`
roles. In `.ed-` rules every `rgba()` must be a role or listed in `KEEP_RGBA`.

The browser side is `lib/theme/runtime.js`, plain JS inlined into the page — it is
NOT inside the template literal, so backslashes and regexes are fine there, but it
must never contain a closing script tag (a test guards that). The theme attribute
is `data-md2doc-theme`, never `data-theme` (hosts such as the artifact viewer write
their own `data-theme`). `renderMarkdown(…, { noTheme: true })` skips the post-pass;
only the light-lock test uses it.

## Editor Client — Guarded Retired-Name Substrings

`test/editor-client.test.js` asserts `lib/editor/client.js` contains none of a list of bare substrings naming retired editor-bar internals (`ed-bar`, `attachGutters`, `dismissBar`, etc., matched with plain `includes`, not word boundaries) — ordinary prose can trip it (a comment mentioning "fixed-bar" once reddened the whole suite via `ed-bar`), so grep that guarded list before committing a new comment into `client.js`.

**Never write a literal NUL byte in a source file; write `'\u0000'`.** `client.js` carried one until
`DRAWIO_FP_SEP` moved to `lib/editor/page/drawio-refresh.js`. GNU grep (3.11, measured) classified the file
as binary and *printed `binary file matches` instead of the matches*, in silence when piped: `grep -o
waveEditBtn lib/editor/client.js | wc -l` reported **0**, the same answer as "not present", while
`grep -ao …| wc -l` and node's `String.indexOf` both reported **16**. Git, too, shows no diff for a file with
a NUL near its start.

For any count or absence check over `lib/editor/`, use `String.indexOf` in node over `clientSource()`
(`client.js` and the feature files, what the guard test itself uses) or `grep -a`: a count that fails reads
as a clean guard, which is exactly the direction that lets a retired name ship.

## Counting With Shell Tools — Three Ways The Number Lied

The `grep -o` trap above is one instance of a wider problem: a shell tool
answers the question it was asked, which is often not the question you meant.
v3.6.0 lost review time to all three of these.

**1. `git diff | grep` can return nothing, silently.** Observed twice on this
branch — once by the controller, once independently by a reviewer — a piped
`git diff` produced no output at all while the same diff redirected to a file
produced the expected lines. The environment's RTK wrapper summarises large
diffs, and a summary contains none of the `+`/`-` lines a filter is looking
for. **The conditions were never pinned down**: the same command on other
ranges reproduced fine, so this is recorded as observed-not-characterised
rather than as a rule about which diffs are affected.

What makes it expensive is the direction of the failure. A deletion audit —
"did this change remove any assertion?" — reads an empty result as **no
deletions**, which is the answer that lets a weakened test ship. Same shape as
`grep -o` on `client.js`: the silent failure and the clean bill of health are
the same output.

So: when the answer matters, **redirect `git diff` to a file and read the
file**, or go through `rtk proxy`. Never pipe it.

**2. Counting lines that contain a word is not counting statements.** A fix
round reported "6 assertions removed, 16 added" from
`grep -c '^+.*assert'`. The real numbers were 5 and 10: seven of the extra
hits were comment prose — `// So the assertions are:`, `// It is asserted
present rather than`, and four more. The word appears in writing about the
code as often as in the code.

**3. Say which range and which method, or three people get three numbers.**
The same deletion audit produced 50, 52 and 57 from three parties. All three
were arrived at honestly: 50 was correct for `b915295..aec8c5d`, 57 is correct
for `b915295..5d719b1`, and 52 does not reproduce at any commit on the branch.
The same happened with the backtick count (352 vs 348, both correct, different
definitions — see the template-literal section above). A number quoted without
its range and its method is not a measurement; it is a rumour that outlives the
commit it came from.

## The Two Long Puppeteer Suites — No Per-Scenario `try`/`catch`

`test/editor-client-runtime.test.js` and `test/editor-journey.test.js` run every
scenario in one unguarded sequence. **The first throw ends the run**, so every
scenario after it is silently not executed — the log just stops. Two consequences
that cost this repo 20 minutes a pop, twice in one batch:

1. **A `TimeoutError` returns zero information.** Never use a bare
   `waitForFunction` to wait for a value you can predict. Use
   `act → settle → grace → read the actual value → assert.strictEqual(...)`, so a
   wrong guess prints the real value instead of `Timeout 30000ms exceeded`.
2. **"The test exists" is not "the test ran."** A v3.4.0 data-correctness bug
   (a table row drag re-pointing the caret at the wrong cell, so every subsequent
   keystroke lands in the wrong cell) sat undetected because scenario 1 always
   threw first and scenario 2 was never reached. When you add a scenario, confirm
   it actually appears in the `OK` output — an unreached scenario reads exactly
   like a passing one.

**Split into shards since test-speed-2 (`test/tools/segments.js`).** Each top-level scenario is
`if (seg.scenario('name')) { … }` in the suite's own function, numbered in the order that function
reaches the gates; a shard runs its bin of a split by measured seconds (`test/tools/shard-costs/`,
see `docs/claude/browser-tests.md`), in source order, and its first throw ends that shard only
(a worker that dies without its tally line fails the parent). What that asks of a scenario:

- **A new scenario gets a gate** at the top level of the function, never inside a loop or a
  branch (the index must not depend on run-time values). A further statement of the same scenario
  (a trailing `console.log('… OK')`, a second block) is `if (seg.also())`. A scenario left without
  a gate would run in every shard; `MD2DOC_LIST=1` (run by `shard-partition.test.js`) fails on
  anything printed outside a gate, and that test also checks the gate count against the listing.
- **No scenario may lean on another's leftovers**: a shard runs a different subset before it.
  Two blocks that share state are one scenario (`seg.also()`): wave T9b compares against the
  bytes T9a saved (`mouseCreatedDisk`). editor-client-runtime's scenarios that drive `setup()`'s
  document each take a fresh copy, `const { url, mdPath } = await sharedDoc();` (they used to share
  one server and one file). Declarations between scenarios (helpers, fixture text) run in every
  shard, so they stay pure.
- **"The test ran"** now also has a count: each shard ends with
  `<suite>: k of n scenarios ran (shard i/N)`, and reaching that line means every one of its k
  scenarios finished. The `OK` lines of all shards together are the unsplit run's, as a multiset
  (checked when the split went in: journey 199, runtime 378, none missing or extra).
- One scenario on its own: `MD2DOC_ONLY='<part of its name>' node test/editor-journey.test.js`
  (`MD2DOC_LIST=1` prints the names).

Reading a red run: a failure carrying **0 `AssertionError`** plus
`TargetCloseError` / `Navigating frame was detached` / `Protocol error` is
infrastructure (the browser was reaped), not a product defect — rerun. A
`TimeoutError` landing on a **newly written fixture** is usually real; one landing
on a **pre-existing helper the diff never touched** is usually flake. Either way,
rerun until green — never interpret a red run you have not reproduced.

**A third category the two rules above will misclassify: the run that read a
tree nobody ever committed.** `npm test` opens each suite's files when that
suite starts, ~20 suites in, so a long run that overlaps an agent writing to the
same working tree executes a mixture of revisions. That red carries real
`AssertionError`s — so the rule above calls it a product defect — and it is not
one; it is unattributable, and chasing it costs a full run plus the diagnosis.
It happened once here (v3.4.0 batch 3): the failure message quoted a string that
`git grep` finds **zero** times at the revision the run started from, zero at the
revision that landed mid-run, and zero at HEAD. It only ever existed on disk,
uncommitted.

So: **never start a long suite while anything else is editing the same tree**, and
before believing any long-run failure, `git grep` a distinctive string from its
message against the revision the run started from. Zero hits means the run is
void — rerun on a clean tree (`git status` empty) and do not attribute it. A
separate worktree is the way to run and edit at once.

## Font Metrics Differ Between This Machine and CI

The reader and editor font stack starts `-apple-system, BlinkMacSystemFont,
"Segoe UI", "Helvetica Neue", Arial, …`. On a machine with Inter installed
(the cloud container has it), fontconfig resolves "Segoe UI" and
"Helvetica Neue" to Inter; the CI runner has no Inter and lands on other
fonts. Text widths differ, so a check that hard-codes where a width lands
passes in CI and fails here, or the other way round, with the product right
both times. Six checks did exactly that after v3.18.8, all test-side:

- `scroll-anchor` required a 60px column change to cross a line-count step;
- two `ArrowDown out of a just-edited paragraph` rows expected the caret
  after a space that, in Inter, is the farther boundary;
- the TOC jump clicked a long title's box centre, which a 300px sidebar
  clips (the box is `max-content`).

So: derive a position from the page (nearest boundary, measured edge), press
where a reader presses (the row's text, not its box centre), and size a
reflow so it crosses a step in any font. To check a fix in the CI-like fonts,
hide Inter with a `FONTCONFIG_FILE` whose `<rejectfont>` globs
`/usr/share/fonts/opentype/inter/*`; to go back, UNSET the variable
(`env -u FONTCONFIG_FILE`). `FONTCONFIG_FILE=""` is not unset: it loads a
different configuration and produced failures of its own during this
investigation.

## WebKit's First Frames on a Cold Shader Cache (Playwright 1.66)

Playwright 1.66's WebKit (27.2) on Linux draws NO frame for about a second the first time a browser
process composites a blurred `box-shadow` (the phone drawer's), while Mesa compiles its GL shaders
into an empty `~/.cache/mesa_shader_cache`, which every new CI runner has. Measured on the cloud
container with that folder removed: no `requestAnimationFrame` from 65 ms to 958 ms after ☰, then the
drawer at its end; a read in the gap sees the last frame's sample (computed transform 2-4 % into the
slide) while `getAnimations()` may already say `finished`. A `left` / `translate` transition or
`will-change` changes nothing; a warm cache, or the second page of the same browser, never shows it.
So it is the environment, not the product (no state waits for the transition, and Safari on iOS /
macOS draws through Core Animation / Metal, not Mesa). reader-click answers it twice:
`warmUpFrames(` draws one throwaway transition with that shadow in each browser it launches, and
`sidebarSettled(` reads only inside a frame. To reproduce: `rm -rf ~/.cache/mesa_shader_cache`
before a WebKit run. PR #123 kept Playwright 1.63 for this; `test: Playwright 1.66 …` moved it on.

## Never Infer a Hit From `getBoundingClientRect()`

The browser dispatches a press through `elementFromPoint` / `elementsFromPoint`, which
account for stroke width, `pointer-events`, paint order and transparency. A rectangle
comparison knows none of that, and it **lies in both directions**:

- **False red.** v3.5.0 had a guard asserting a selection rect covered a label before
  pressing it. The boxes said no; `elementFromPoint` at that exact pixel said the rect
  really was on top. The guard was measuring the wrong thing, not reporting a real
  change.
- **False green.** Two boxes overlapping proves nothing when the top one carries
  `pointer-events: none` — it never intercepts at all.

Related, and measured here: **SVG paint order is document order.** In v3.5–v3.12 the
editor's own `renderCanvas` drew every lane before it drew the edges, so an invisible
10px `.ed-wave-edge-hit` stroke sat on top of every bus label underneath it — no matter
which `if` the hit-testing code happened to run first. A fix that only reorders the
checks does nothing. Since v3.13.0 the same rule decides it one level up: the WaveDrom
engine draws the waveform, names and labels (`lib/editor/wave-canvas.js`) and the
editor's interaction layer (`createLayer` in `wave-draw.js`) sits over the whole engine
svg, so `elementFromPoint` on an engine-drawn label or name always returns the layer.
Those two are hit geometrically instead (`labelHitAt` / `nameHitAt` in `wave-ui.js`,
from `canvas.labelBoxes()` and the measured lane tops) — the one sanctioned exception to
the rule above; everything the layer draws itself (dots, ⠿, edge hits, handles) is still
hit through `elementFromPoint`.

And: **a zero-length path has no hit area at all** (butt cap, no `stroke-linecap`).
A self-loop edge degenerates to exactly that, which is why it needs its handle to stay
hittable rather than relying on its line.

## One Concept, Two Definitions, and a Layer That Assumes They Agree

Three separate defects in v3.5.0 had the same shape — the same idea defined differently
at two ends of the system, with the code in between assuming one answer:

- `node` string indices are **cells**, while the drawing thinks in **cycles**; `.` and
  `|` occupy a cell but are not their own cycle.
- `getBoundingClientRect` boxes versus `elementFromPoint` hits (above).
- An empty string means "unset" to the engine's `captext` (a truthy test) and
  "set, draw the default ruler" to its `ticktock` (an `=== undefined` test) — so
  clearing a field had to DELETE the key, not write `''`.

When you touch a value that crosses a boundary, check what the far side does with it
rather than what your side means by it. Measure both ends.

## Changing a Count, a Roster, or a Pinned Measurement

Before you change any "number of X" — button counts, enabled-button tallies,
`scrollWidth` values in comments — grep the whole repo for that literal first.
Adding one toolbar button in v3.4.0 hit four test files, and one of the hits was
not the literal at all but a completeness assertion over the button-id set
(`TB_ROWS` in `editor-journey.test.js`).

Two rules that fall out of it:

- **Present-tense descriptions migrate; historical measurement narratives do
  not.** A comment saying "owns the 22-button roster" is a claim about today and
  must become 23. A comment saying "v3.2.1 measured 7/22 disabled" is a record of
  a measurement — editing the number fabricates data that was never measured.
- **Re-measure, don't recompute.** When a change invalidates a `MEASURED` comment,
  take the measurement again. A v3.4.0 gap tweak looked like it only moved one
  pinned number from 555 to 522; re-measuring showed the *other* number in the
  same sentence was already wrong (75, actually 42). This repo makes real
  decisions from `MEASURED` comments, so a stale one is expensive.

## A Traversal Bound Is Not a Count — Deriving Beats Grepping

The rule above says grep for a literal before changing a count. v3.5.0 followed it and
still went red: growing the wave editor's brush roster from 11 to 22 broke a scenario
whose Tab walk was capped at `60`. That `60` is not a count of anything — it is a
**traversal bound that merely has to be big enough for a count kept somewhere else**,
so grepping for `11`, `22` or `brush` finds nothing.

The general form: **changing a roster can break a constant that only has to be large
enough for that roster.** Those constants are invisible to the grep the rule above
prescribes.

So: a bound over a collection should be DERIVED from that collection at the point of
use, not written as a number. `test/editor-journey.test.js` now computes its Tab caps
from the dialog's actual focusable count (`modalFocusableCap`), using the same selector
and the same filters as `wave-ui.js`'s own `focusables()` — a copy of the product's
rule, not a second opinion about it. Each site says in a comment why it is derived, or
someone will simplify it back to a number.

## `lib/md2doc.js`'s CSS Lives Inside a JS Template Literal

The `<style>` block is built inside a template literal, so **a backtick anywhere in a
comment you add there breaks the whole file** — and the break is a syntax error far from
where you typed it. This bit v3.5.0 twice, in two different tasks.

**`node --check` does NOT catch it.** A stray backtick usually closes the literal early
and leaves something that still PARSES — the file is valid JavaScript that means a
different thing, and the damage only appears when the renderer runs. v3.6.0's Task 10 shipped
exactly that: `node --check` clean, then `renderMarkdown` died at runtime with
`wave is not defined`.

So the check is not a syntax check. Either render a real document
(`node bin/md2doc.js some.md --out some.html` and confirm it exits 0 and writes the HTML —
always pass `--out`: without it the CLI opens the platform viewer, which on WSL is a Windows
browser on the user's desktop), or count the
backticks in the file and confirm the total is unchanged from the previous commit — a
correct edit to a CSS comment never changes that count.

**Say which count you took.** There are two, they differ, and both are correct — which is
how v3.6.0 spent a review round on two agents reporting 352 and 348 and each thinking the
other had miscounted. Measured at v3.5.0 (`be5cea1`) and again at v3.6.0, identical at
both, this branch moved neither:

- **352** — every backtick byte in the file.
- **4** of those are `` \` `` escapes, all on ONE line (4474 when measured at v3.5.0 and v3.6.0, inside a nested template
  literal: ``// refresh re-bakes a \`.drawio\`/\`.xml\` source that changed on disk``). In the lib of the commit that adds this sentence
  that line is 4760; the count is unchanged.
- **348** — structural backticks, i.e. the ones that actually open or close a literal.

**Measured at v3.10.0** (`9d19f50`, after `renderer.code` gained one template literal for
syntax colour): **354** every backtick byte, **4** `` \` `` escapes (still all on one line, 4856
in that lib), **350** structural. The 352 / 348 above stay as the v3.5.0–v3.9 record.

**Measured at v3.12.0** (after `renderer.code` split its fenced-code output into a `pre`
literal plus a wrapper literal for the copy button): **356** every backtick byte, **4** `` \` ``
escapes (one line, 4913 in that lib), **352** structural.

**Measured at v3.13.0** (`lib/md2doc.js` as last changed in `642d1a5`, unchanged at the
release commit; Task 3 of the wave redesign added one template literal for the CLI's
overflow warning): **358** every backtick byte, **4** `` \` `` escapes (one line, 4782 in
that lib), **354** structural. Counted with node, a backslash directly before the backtick
counting as an escape.

**Measured at v3.15.0** (`lib/md2doc.js` as last changed in `ec0b386`, unchanged at the
release commit; this release's edits to it — editor CSS, the reader's search fix — added
no backtick, and v3.14.1 measured the same): **358** every backtick
byte, **4** `` \` `` escapes (one line, 5283 in that lib, a 6822-line file), **354** structural —
unchanged from v3.13.0. Counted with node over the file's characters, a backslash directly
before the backtick counting as an escape.

**Measured at v3.17.0** (`lib/md2doc.js` as last changed in `b469ef5`, the image toolbar's
CSS, which added no backtick): **360** every backtick byte, **4** `` \` `` escapes (one line,
5555 in that lib, a 7118-line file), **356** structural. The +2 over v3.15.0 came in with
v3.16.0's screenshot mode (`bedc1b1` 358, `effb475` 360); nothing in this release's editor work
(all in `lib/editor/*.js`, `lib/theme/runtime.js` and CSS without backticks) moved it. The one
change to the lib's JavaScript, `loadGraphviz` / `renderDotSvg` (the Graphviz bake split out so
`/api/preview` can share it, `247579e`), is string concatenation and moved it neither. Counted with
node over the file's characters, a backslash directly before the backtick counting as an escape.

**Measured at v3.17.9** (the `[[...]]` citation moved from a text pre-pass inside `renderMarkdown`
to a require-time `citation` inline extension plus a `link` tokenizer override for citations inside a
link label; the +46 are comment prose and the extension's renderer literal, all outside the HTML
template): **406** every backtick byte, **4** `` \` `` escapes (one line), **402** structural, in a
7268-line file. Counted with node over the file's characters, a backslash
directly before the backtick counting as an escape.

**Measured at v3.18.0** (`lib/md2doc.js` as last changed in `d7eb9a3`; T1 added the continuation
block's renderer and its CSS rule, whose markup is template literals outside the HTML template, and
comment prose): **436** every backtick byte, **4** `` \` `` escapes (one line), **432** structural, in a
7486-line file. Counted with node over the file's characters, a backslash directly before the
backtick counting as an escape.

**Measured at v3.31.0** (maint batch 7, after merging v3.30.0, which measured 488; this release added
the `file:` URL image path and the `safeResolve` comment, all outside the HTML template): **492** every
backtick byte, **4** `` \` `` escapes (one line, 7594 in that lib), **488** structural, in a 9653-line
file. Counted with node over the file's characters, a backslash directly before the backtick counting
as an escape.

Both totals are even, which is the property the check is really after; an odd one either
way means a literal is unbalanced. Quote the number AND its definition, or the next reader
re-litigates it.

Related and separate: **a backslash collapses the same way a backtick does.** Earlier in
the v3.6.0 batch a `\s` inside the literal became a bare `s` and silently disabled half a
feature. Nothing in the file is collapsing today.

That `<style>` block is also where every `.ed-wave-*` rule lives: visual properties
(stroke, fill, opacity, dashes) belong there as CSS classes, not as inline SVG attributes
— a renderer with two styling mechanisms means the next person changing colours edits one
and silently misses the other.

## A False Sentence Next to Correct Code Costs a Fix Round

v3.6.0 found four of these, none of which reddened a single test:

- `test/wave-geometry.test.js` asserted `'斜坡終點即錨點'`. The number was right and the
  reason was wrong — the engine's anchor is the ramp's **midpoint**, the 50% crossing. The
  claim had been derived from `0m0`, which is a same-level blip, not a transition.
- `isLineBrick` was a **deny-list**, so its comment described what it excluded while the
  code silently included `zzz`/`uuu`/`ddd`, whose geometry nobody had measured.
- `edgeHitAt`'s comment said "`SIZES.nameColWidth` is 0 in this file" three lines from the
  commit that changed it to 120.
- `renderUnmodelled`'s neighbour claimed "zero occurrences of `hscale`, `period` or
  `phase`" a task after all three were modelled.

Each one would have sent the next reader to a wrong conclusion, and one of them (the first)
had already misled this project's own design notes for three tasks. When you change a
value, grep the file for prose that names it. A comment is an assertion with no test.

## Prefer an Allow-List Wherever a Rule Selects Cases

`isLineBrick` excluded bus, `xxx` and clock, and therefore silently admitted every brick
nobody had thought about. Rewritten as `isRampPair` — both sides must be `000` or `111` —
the next brush someone adds defaults to the OLD behaviour instead of to unverified new
behaviour.

The same shape appeared in `editor-journey.test.js`: T6b excluded decorations by class
name, so every new decoration had to be added to the list. Bounding the collection to the
grid's own measured extent excludes the whole name column at once, permanently. Keep a
deny-list only for things that genuinely fall INSIDE the allowed region.

Watch the escape hatch: the allow-list must test the same thing the exclusion does.
`uuu` maps to the level `'1'`, so a check written against level characters would have let
it straight back through a list built on brick names.

## Counting Is the Weakest Assertion

Two defects in one task survived a count and died to a position:

- `every` filters on `(index + base)`, not the bare index, so `head:{tick:3, every:2}`
  keeps labels **4 and 6**. The brief's assertion counted labels, and both behaviours give
  the same count for its fixture.
- Under `config.hscale: 2` the ruler's tick COUNT was already right and only its PITCH was
  wrong, so a count-only check passed on a ruler drawn at half the correct spacing.

Pin label text and x positions. Counting proves a loop ran, not that it ran over the right
things.

## A Test That Measures the Product Still Needs the Product to Draw in the Right Place

T6b buckets shapes into lane rows by measuring the painted grid rather than reading the
canvas's published attributes, deliberately: *"An editor that draws nothing is
indistinguishable from a correct one when both halves of the comparison come from the same
source."* That property is worth keeping — but when Task 6 moved the canvas origin and the
grid lines were still drawn from `y1='0'`, the measurement anchored on the wrong place and
the failure stopped naming its cause. A measurement-based test does not stop being useful
when the drawing is wrong; it stops being diagnostic.

## Three Ways a Puppeteer Press Lands Somewhere Else

v3.6.0's name column and ruler band broke every press helper in `editor-journey.test.js`,
three times, three different ways:

1. **Derived coordinates.** `cellPoint` computed a cell from `svg.height / laneCount` and
   `svg.width / cycleCount`. Both divisions are wrong the moment the SVG contains anything
   that is not lanes and cycles.
2. **Coordinates captured before a scroll.** `dragBetween(a, b)` resolved `b` before
   pressing `a`, and pressing `a` can scroll. The stale drop point produced "nothing
   happened" — which is exactly what a no-op-refusal assertion wants to see.
3. **Coordinates measured but clipped.** `getBoundingClientRect()` returns viewport
   coordinates even for content a scroll container has clipped, so a press on an element
   6px past the edge silently hit whatever was painted there instead.

All three now go through one `pointInCanvas(page, locate, msg)`: scroll, re-read, assert
visibility as a POST-condition. Resolve a point at the last possible moment, never before
a call that can scroll, and never reimplement the scroll arithmetic beside it.

## A Probe Fixture Shaped Like the Real One Is Not the Real One

A Task 8 self-check reported five dropped shapes where the suite's actual fixture drops
six, because its probe document omitted a lane and a `{}` spacer. The count never shipped,
but the evidence audited a document nobody runs. Use the literal fixture.

## Copying a Linked Worktree Does Not Detach It

A linked worktree's `.git` is a pointer file holding an absolute gitdir path. `cp -r` it to
`/tmp` and the copy's git commands operate on the ORIGINAL worktree's index — during
v3.6.0 that briefly staged a stale blob into the tree being reviewed. Probe in place, or
create a real worktree with `git worktree add`.

## The Transient Paragraph (v3.14.0)

**Since v3.43.0 an empty line can also be a real block, a blank row**: read `docs/claude/edit-page.md` "Blank rows" first.
A row has a `data-block-id` and `data-ed-blank`; a transient is only the empty paragraph not written yet. The ones the
writer asked for (Enter; since v3.43.2 also ＋, 在上方／下方插入 and 文字 in the "/" menu) carry `keepRow` and are written as a
row when left empty or saved; those of a click below the text or an inserted diagram are dropped when left empty, as described here.

Markdown cannot hold an empty block: a blank line is a separator, so an empty paragraph has no bytes to live in. The editor therefore keeps an empty paragraph as a **transient**: a DOM-only `.ed-block` marked `data-ed-transient` with **no `data-block-id`**, which owns no line until it has text. Every render drops it (`applyFullRender` clears the state), and it is discarded when left empty.

Gestures that create one — every caller of `createTransient(` in `lib/editor/client.js`, which is the list to trust over this sentence: Enter at the end or start of a block, Enter in an emptied paragraph or heading, Enter on an empty list item, Backspace on an empty top-level item or an empty heading, ＋ (Alt+＋ above) and the toolbar's 在上方／在下方插入 — which since v3.15.0 also open the "/" menu on the new transient (`openInsertMenuAt`) —, a "/" item picked in a paragraph that has other text (the paragraph commits and the item goes into a transient below it), 分隔線 on a transient, a divider or a diagram (Mermaid / Graphviz / WaveDrom / math) landed by "/", or a divider by the `---` shortcut (a focused transient below it), a real paragraph emptied and committed while focus stays inside it, e.g. Ctrl+S (`removeEmptiedParagraph`), a click below the last block, and a blank file or the deletion of the last block (`ensureEmptyDocTransient` after every render; the only block there, never removed).

Since v3.18.0 a transient can have a **depth** (`createTransient(after, { depth })`, `setTransientDepth`): made relative to a nested item or to a continuation paragraph, it carries `data-list-para="1"` and `data-indent` and commits as that item's continuation (`commitTransientAsListPara`, which re-serializes the list span). The callers that pass a depth: `insertTransientBelow` (＋, 在下方插入 and `insertBlockBelow('paragraph')`), `insertTransientAbove` (Alt+＋ and 在上方插入; a depth transient goes directly before the item), `openEdgeParagraph` (Enter at the start or end of a continuation), `insertSlashItem` (any "/" item picked in a continuation that has other text: the continuation commits and the depth transient goes below it; a non-text item then reaches `insertAtTransient`, which refuses it with the PR-8 notice), `replaceEmptiedBlockWithTransient` and `removeEmptiedParagraph` (the follow-up paragraph of an emptied continuation, where it was). The first four are creation gestures and ask `depthTransientRefused` first, so a list that cannot take the commit refuses up front with 「此清單含不支援的格式，無法調整結構」 and nothing is created. The two emptied-paragraph follow-ups do NOT ask it and never refuse: they make a depth transient only where `listParaSpanOf(listParaParentFrom(anchor, depth))` finds a span that can take the commit, and otherwise the pre-v3.18.0 depth-0 paragraph after the subtree (the removal has already been written; the user's next text is kept either way). A depth transient's "/" menu offers 文字 only, plus 項目符號列表 / 編號列表 / 待辦清單 when it was made from a nested item (＋ / 在下方插入 on it, or 在上方插入 with an item of its depth right above it; `depthTransientListAnchor`), and only the kinds `listContinuationOf` can write there (`depthTransientListKinds`, v3.18.1): those make a sibling item at that depth through `continueListAtTransient`, as before v3.18.0. Everything else still makes a depth-0 transient.

Walker rule: any new code that walks `.ed-block` must decide to skip or include a transient, and any reader of `data-block-id` must survive `null` (`Number(null) === 0` silently binds to block 0, which is how a failed split render could once overwrite line 1).

## Do NOT Stage

- `docs/superpowers/specs/`, `docs/superpowers/plans/` — local working state from brainstorming / writing-plans skills. Not for the repo (already in `.gitignore`? — if not, the rule still stands).
- `*.html` files generated by `md2doc foo.md` for testing — output, not source.
- `node_modules/`, `.cache/puppeteer/`, etc. (covered by `.gitignore`).
