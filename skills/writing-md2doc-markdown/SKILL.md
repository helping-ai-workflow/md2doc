---
name: writing-md2doc-markdown
description: Use when writing or editing a Markdown document that people will read (a spec, a report, design notes), above all one with diagrams, timing waveforms, Visio or draw.io pictures, formulas, tables or cross references.
---

# Writing Markdown that md2doc can show

md2doc turns Markdown into HTML and PDF. The installed version explains its own syntax and checks a file; this
skill holds no copy of the rules.

1. Before writing, read the guide of the installed version:

   ```bash
   md2doc --syntax
   ```

2. Write the document.
3. Check it, fix every `error`, look at every `warning`, and check again until the exit code is 0:

   ```bash
   md2doc --check <file.md>
   ```

   Exit code 1: errors found. 2: the check could not run. 3: no errors, but a drawing was not checked (the line says
   why, in most cases no browser): say so, do not call it a pass. `--json` prints the result for a program.

If `md2doc` is not installed, or its version does not know `--check`, carry on without it: write ordinary GitHub Markdown and tell the user that
the document was not checked. Install it (`npm install -g @helping-ai-workflow/md2doc`) only when the user agrees.

A project's own document rules (chapters, wording, naming) come first; md2doc only judges whether the page shows
what was written.
