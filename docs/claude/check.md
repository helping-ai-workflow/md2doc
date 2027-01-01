# `--check`, `--syntax` and the writing skill

Owner request, 2027-01-01: agents and plugin workflows (paperwork, chipwork) first learn how md2doc wants a
document written, then let md2doc itself verify it. md2doc is an extra tool for them: their flow still works
where it is not installed.

- **`lib/syntax.md`** is the one writing guide (`md2doc --syntax` prints it, `{{version}}` filled in). Nobody
  copies its rules: a plugin runs the command and gets the installed version's.
  **New syntax in the renderer goes into this file in the same PR**, with an example. `test/check.test.js` checks
  every ```` ```markdown ```` example of it, every "/" menu skeleton and the `--new` template: none may have a finding.
- **`lib/check.js`** renders the document for real with `opts.report` and turns what the render says into
  `line / level / code / message`. A warning in `lib/md2doc.js` goes through `say(report, message, { code, … })`,
  never `console.error` alone, or `--check` stays silent about it. `src` / `href` / `b64` in that data is how
  check.js finds the line. Faults a render says nothing about (a link target, a lost table cell, an unclosed
  fence, a misspelt fence name) are looked for in check.js, on marked's own tokens.
- **Levels.** `error`: something written is missing, not drawn or shown as raw text. `warning`: it renders, but
  probably not as meant; anything that could be deliberate is a warning, because plugin gates fail on errors.
  `unchecked`: no browser to judge it with; exit code 3, so that a gate never takes it for a pass.
- **Graphviz crashes** (v3.50.1, `layDot` in lib/md2doc.js). Graphviz 16.1.2 breaks down on some `splines=ortho`
  graphs, and only a fresh engine says so; one that drew such lines before loses an edge without a word. Each such
  graph gets a fresh engine, and one that breaks it is drawn with polyline edges (`graphviz-lines`, a warning). When
  a new version no longer crashes, `test/md2doc.test.js` says so and the detour can go.
- **Other tools read it** (since 2027-01-01): the paperwork and chipwork plugins run `--version`, `--syntax` and
  `--check --json`. The JSON's fields (`version`, `errors`, `warnings`, `unchecked`, `files[].findings[]` with `line`,
  `level`, `code`, `message`) and the exit codes 0-3 are an interface: tell those plugins' owner before changing one.
- **What it does not judge**: chapters, wording, caption style, `[[ref-id]]` lists. Those are the project's rules.
- **`skills/writing-md2doc-markdown/`** with `.claude-plugin/` is the Claude Code plugin. It names the two
  commands and holds no syntax rule. No `version` in `plugin.json` on purpose: nothing to bump at a release.

- **Numbers and references** (v3.51.0): `number-order` (a caption or heading out of order) and `reference-number` (a link that says
  another number than its target) are warnings from `faults(` in `lib/numbering.js`; `link-dead` is a reference whose target is gone,
  said by a conversion too. See `numbering.md`.

Measured on the 630 `.md` files of paperwork and chipwork (v3.50.0, before `[[…]]` was left out): 12 s in one
process; the table-cell errors looked at were real (`axis_(s|m)` unescaped in a cell).
