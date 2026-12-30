# Browser click checks and sharding

Split out of `CLAUDE.md` (its former Repo Layout section) on 2026-12-19, text unchanged. Read this file before touching the reader and editor click-through checks, sharded and parallel test runs, timing budgets.

**Reader click-through checks** — `npm run test:browser` (`test/reader-click.test.js`)
clicks every reader control for real in Chromium and WebKit at 1440×900 and 390×844 and
asserts from DOM geometry, never screenshots. One check is the exception: the drawer TOC
jump runs in Chromium only, at 900×800 with classic (space-taking) scrollbars, in its own
browser (`opts.engines` + `opts.launch`). It is not part of `npm test`; CI runs it in
`.github/workflows/browser.yml`, which has no path filter: its `click` job is a required check and
runs on every pull request (since the test-speed change it is an aggregate job, see **Sharded and
parallel test runs** below). `test:browser` also runs `test/reader-anim-perf.test.js` (v3.20.1): the
sidebar toggle's animation on a README-scale page and on a generated document the size of a real
spec, asserting that the column width changes once per toggle, the layout budget, the latency from
the click to the first moving frame, and no skipped frame while it moves (the timing bounds in
Chromium only; WebKit prints its numbers). Any change to the reading
view (sidebar, TOC, search, mobile bar, tables, focus, lightbox) adds or updates a click
check in the same change and runs this suite before it is called done — the user should
never be the one who finds a reader UI bug. One-time setup: `npx playwright install chromium webkit`.

**Draft recovery** — `test/draft-recovery.test.js` (part of `test:browser`; in CI a step of each engine's first `click-checks` shard)
kills the browser and md2doc mid-typing and gets the text back; see [drafts.md](drafts.md). It is not sharded: four checks run side by side.

**Wait for the state, not for a time (deterministic waits, PR #136 and batches 2-3).** A fixed sleep
before an assertion is too long on an idle machine and too short on a loaded runner, and a wrong
guess hidden behind it fails as a timeout. `test/reader-click.test.js` has none left: `settle(page)`
(no running animation or transition, no scroll of the window or any element for 3 frames, no
`data-toc-hold` / `data-toc-anim` on the sidebar, all read inside `requestAnimationFrame`),
`themeSettled(page)` (`md2docTheme.__deferredCount() === 0` and every Mermaid host drawn in the
current theme), `loaded(page)` (after a goto / reload), `until(read, ok)` (returns the value it read,
never throws: assert on it), `toastGone`, `wheelAt` (the wheel event seen by the page) and `storedIn`
(a localStorage write has reached the browser before a reload; without it a loaded Chromium reloaded
first). `test/editor-click.test.js` has `settle`, `until` and `quiet(page)` (no `/api/render` and no
other action request out, then `settle`, repeated while a new request started) beside `renderIdle`,
`holdRenders` / `duringRender`, `saveStateUntil` and `diskUntil`; its remaining sleeps are converted
in batches by risk (the plan is in PR #136's description and comments). A new check uses these; a
bare `wait(N)` is only for a check whose subject is time itself, with a comment saying so. Verify a
conversion under load (5 busy loops, 5 runs, both engines) and once in WebKit with an empty
`~/.cache/mesa_shader_cache`.

**A check has a time limit** (`CHECK_LIMIT_MS`, or `opts.limit`) in editor-click: a page that hangs fails that check, with a new browser
for the next one. `held order:` is the check of keys, presses and pastes made while a write is out (`test/tools/held-order.js`: `ORDER`, one
line a case, with the file wanted when drawn and in an outage). Its presses are verified at the press (`guard(`): a render can
move the page between the measurement and the click.

**Sharded and parallel test runs.** `test/tools/shard.js` splits `reader-click` and
`editor-click` by check index, round-robin: `MD2DOC_SHARD=i/N` runs checks `i-1, i-1+N, …`;
`MD2DOC_WORKERS=K` makes the file fork K such shards of itself and print their output in shard
order (default one per core, at most 4); `MD2DOC_LIST=1` prints the checks without a browser.
With both set, the K workers split shard i/N again (worker s runs `(i + N*(s-1))/(N*K)`), which is
how a CI job uses its runner's cores. Checks stay independent (each has its own server, context and
page; each worker its own browser), and the runners carry on past a failure, so every shard
reports every failing check. `test/shard-partition.test.js` (in `npm test`) reads the shard counts
from `browser.yml`'s matrix (`# shards: <suite>=N`) and `ci.yml`'s, and proves the shards are
disjoint and add up to the unsharded run, and that nested workers cover exactly their shard.
`test/tools/run-suites.js` splits `npm test` into groups derived from the `test` script: `runtime`
(editor-client-runtime), `journey` (editor-journey) and `main` (every other file, script order).
The two long suites are split again into **scenario shards** by `test/tools/segments.js` (the same
`MD2DOC_SHARD` / `MD2DOC_WORKERS` / `MD2DOC_LIST`, plus `MD2DOC_ONLY=<text>` to run the scenarios
whose name contains it and `MD2DOC_TIMES=1` for each scenario's seconds): every top-level scenario
sits behind a `seg.scenario('name')` gate, numbered in source order. Inside a shard a suite still
stops at its first throw; see "The Two Long Puppeteer Suites" in `CLAUDE.md` for what a new scenario owes
the gate. `run-suites.js --parallel` runs `main` beside 3 shards of each long suite
(`PARALLEL_WORKERS`); `main` never sees the split variables.

**Scenario shards by measured cost (runtime shard balance, 2026-12-21).** A long suite with a cost
table, `test/tools/shard-costs/<suite>.json` (both have one: `editor-client-runtime` since #150,
`editor-journey` since the journey shard balance, 2026-12-22), is not dealt out
by index: `segments.js` splits it greedily into N bins of about equal measured seconds (the measured
scenarios heaviest first, ties by name, each into the bin with the least seconds so far), and
`MD2DOC_SHARD=i/N` runs bin i. Round-robin by index had put runtime's two heaviest scenarios (the S2
T8 conversion matrix, 158 s, and the S3 T8 sweep, 151 s, measured under `test:parallel`) in the same
shard of 3: 545–566 s against 273–295 s for the other two, which set the gate's wall time. The
table's split is 370 / 369 / 370 s for N = 3 and 277 / 277 / 278 / 277 s for N = 4. Journey's
round-robin was 356–367 / 516–527 / 414–422 s for N = 3 under `test:parallel` (then the gate's wall
time) and 267 / 303 / 324 / 357 s for N = 4 alone; its table's split is 429 / 430 / 429 s and
322 / 322 / 321 / 323 s (its heaviest: the V2 toolbar matrix 63 s, the V2 gutter-menu matrix 55 s,
the V4 mark property 54 s). Only the
selection changes: inside a shard the scenarios still run in source order, `MD2DOC_LIST` still
prints the source index, `MD2DOC_ONLY` still filters by name. The split depends only on the table, N
and the scenario names, so every process computes the same bins and every scenario runs in exactly
one shard of any N; `shard-partition.test.js` checks that for N = 2, 3 and CI's N, fails on a table
name that is no longer a scenario, and prints each shard's measured seconds. A suite without a table
(none today) keeps the round-robin by index.

- **A new scenario** needs no table entry to run: a name the table does not have weighs the table's
  median (its default weight) and goes, in source order after the measured ones, into the bin with
  the least seconds at that point. That is fine for a light scenario. A heavy one (a matrix, a sweep,
  anything over ~20 s) should be measured and added in the same change, or one shard runs long.
- **A renamed or removed scenario** fails `shard-partition.test.js` until its key is renamed or
  dropped.
- **Re-measure** under the gate's load and write the table:
  `MD2DOC_TIMES=1 npm run test:parallel > run1.log 2>&1` (twice is better), then
  `node test/tools/shard-costs.js editor-client-runtime run1.log run2.log` (and the same with
  `editor-journey`: one pair of logs serves both). The proportions matter,
  not the absolute seconds, so a slower or faster machine gives about the same split.
- **No worker split of a shard** on a suite with a table: `childShard`'s `(i + N*(s-1))/(N*K)` is a
  bin of the N*K split, not a part of bin i/N, so `shard-partition.test.js` fails if `ci.yml` asks
  for `runtime i/N xK` or `journey i/N xK`. Run more shards instead (`runtime x4` and `journey x4` are
  four bins of 4, which is fine).
- Another long suite gets the same by adding its table; nothing else changes.

CI: `browser.yml` runs a `scope` job (docs-only.sh), then `click-checks` per engine × 4 shards
(each runs shard i/4 of `reader-click` and then of `editor-click`, `MD2DOC_WORKERS: 4` inside the
job), and `perf` (the four timing suites plus the edit page's layout count and, since v3.30.0, its render timing (`editor-render-perf`), alone on a runner), then
the required `click`, green only when every job was. `ci.yml` runs `scope`, then two jobs, one
`- { run: '<part> + <part>' }` matrix line each (`run-suites.js --run`, which the partition test
parses with the runner's own `parseRun`): `test (main + journey x4)` and `test (runtime x4)`, then the
required `test`. Until 2026-12-16 it was `reader-click` per engine plus `editor-click` per engine × 5
shards (3 workers each) and five `ci.yml` jobs: 18 jobs at once, under the free
plan's 20 concurrent runners. Measured before (v3.21.2, run 48716948358 / 48716948307, from the
job logs): the click step 2 h 53 min (editor-click 2 h 37 min of it), `npm test` 38 min 35 s
(runtime 15 min 48 s, journey 18 min 40 s). After PR #105 (runs 48873257830 / 48873257965, wall
clock of the workflow run): `click` 18 min 25 s (editor-click test steps 870–1010 s), `test`
19 min 18 s (test steps: main 275 s, runtime 950 s, journey 1118 s). After the scenario shards and
the in-job workers (PR #106, runs 49217830996 / 49217830896, same method): `test` 5 min 11 s (test
steps: main 274 s, runtime 228 / 247 s, journey 166 / 174 s, so `main` is now the long pole),
`click` 7 min 43 s (editor-click test steps 306–383 s, reader-click 141 / 154 s, perf 237 s; each
browser job also spends 33–71 s on its browser setup step).

Measured on the 4-core cloud container, 2026-12-11, wall clock of each command: editor-click
Chromium in one process (main at 9151188, 1741 checks) 4654 s; with `MD2DOC_WORKERS=2` 2360 s, with
4 1242 s (1742 checks); WebKit with 4 1348 s (1727 checks); `npm run test:browser` click part
(reader-click 273 checks 215 s + editor-click 3469 checks 2605 s, both engines, 4 workers);
`npm run test:parallel` 1141 s (main 305 s, runtime 990 s, journey 1141 s). Every one of those runs
green. After the scenario shards (2026-12-14, same container, each run green): the two long suites
unsplit, side by side, journey 1122 s and runtime 966 s (17a1f6c); `npm run test:parallel` 485 s
(main 294 s, runtime 485 s and journey 460 s with 3 workers each). The slowest scenarios, measured
with `MD2DOC_TIMES=1` under that load: runtime's S3 T8 sweep 148 s and S2 T8 conversion matrix
99 s (both land in runtime's shard 2 of 3, hence its 484 s against 261 s for the other two),
journey's V2 toolbar matrix 53 s and V4 mark property 52 s. `npm run test:browser` at the same
commit: reader-click 273 checks 207 s and editor-click 3469 checks 2509 s (4 workers, green), then
wave-canvas's WebKit redraw budget red again (medians 25 / 24 / 26 ms against 24 ms), the
known-red above; diagram-load-perf and theme-toggle-perf, run by hand after it, green. **`wave-canvas`'s redraw budget fails on this container with or without the change**: on
main at 9151188, idle machine, Chromium medians 15–23 ms against 16 ms (2 of 3 runs red) and WebKit
26–48 ms against 24 ms (every run red). Do not loosen it from here; CI uses its own CI budgets on
the `perf` runner.

**`page.route()` mid-check is not live at once.** On a busy page the next request can still go straight to the server, and
Playwright then reports no request for it at all, so `renderIdle` counts nothing and a check that means to fail a render gets a real
one (CI Chromium, PR #158; 14 of 40 runs at 12x CPU throttling). A check whose very next gesture depends on the route first asks
through it until it answers (`blank rows: a failed render writes nothing and keeps the caret`) and asserts the hit.

**The check before a release: `npm run test:journeys`** (`test/tools/journeys/`, about 3 min, Chromium; not in `npm test`, not in
CI). The edit page worked the way a writer works it, on real files: `defects.js` (one check per defect found by hand, `D01`…),
`block-actions.js` (every block type × drag, 上移 / 下移, 建立副本, 刪除, each undone, redone and reopened, the exact file
asserted), `first-press-after-typing.js` (every control pressed with and without unsaved typing before it) and
`spec-from-template.js` (the `--new` template filled in). `npm run test:journeys -- defects` runs one of them;
`node test/tools/journeys/defects.js "D24"` one check. A defect found by hand gets its check there first (red), and a row in
`editor-click` with the fix. `lib.js` aims every press where `elementFromPoint` says the target is, so a miss is an error of the
script (`script: …`), never reported as a defect.
