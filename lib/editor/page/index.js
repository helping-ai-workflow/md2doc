'use strict';
// The edit page's feature files, in the order server.js injects them ahead of
// client.js. client.js calls each one's create() with the shared state and the
// functions it needs; see docs/claude/editor-modules.md. A new file is listed
// here and nowhere else: the server, the source checks in test/ and
// test/editor-modules.test.js all read this list.
const fs = require('fs');
const path = require('path');

const FILES = [
  'press-keep.js',
  'as-written.js',
  'typed-space.js',
  'side-scroll.js',
  'captions.js',
  'convert-span.js',
  'block-move.js',
  'find-block.js',
  'caret-land.js',
  'caret-place.js',
  'caret-arrows.js',
  'caret-keep.js',
  'table-grid.js',
  'cell-range.js',
  'table-insert.js',
  'table-edge.js',
  'table-drag.js',
  'diagram-panel.js',
  'image-toolbar.js',
  'sheet-toolbar.js',
  'drawio-refresh.js',
  'server-link.js',
  'export-menu.js',
  'status-slot.js',
  'update-banner.js',
  'capture-mode.js',
  'link-card.js',
  'image-insert.js',
  'text-drag.js',
  'cell-clipboard.js',
  'engine-marks.js',
  'paste.js',
  'link-field.js',
  'front-matter.js',
  'math-edit.js',
  'find-bar.js',
  'shortcut-sheet.js',
  'heading-tools.js',
  'outline.js',
  'typed-marks.js',
  'line-parts.js',
  'mark-range.js',
  'sel-toolbar.js',
  'toolbar-context.js',
  'toolbar.js',
  'toolbar-menu.js',
  'code-chips.js',
  'code-edit-session.js',
  'reenter-hold.js',
  'slash-menu.js',
  'item-landing.js',
  'quote-body.js',
  'quote-keys.js',
  'banners.js',
  'wave-session.js',
  'list-para-plan.js',
  'burst-write.js',
  'held-writes.js',
  'drafts.js',
  'draft-bar.js',
  'diagram-engines.js',
  'render-request.js',
  'render-apply.js',
  'reconcile.js',
];

const PAGE_PARTS = FILES.map((name) => ({ name, src: fs.readFileSync(path.join(__dirname, name), 'utf8') }));

module.exports = { PAGE_PARTS };
