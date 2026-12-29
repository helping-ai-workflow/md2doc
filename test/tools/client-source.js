'use strict';
// The edit page's own runtime as source text: lib/editor/client.js and the
// feature files moved out of it (lib/editor/page/, docs/claude/editor-modules.md).
// A test that checks what the source says reads clientSource(), so the check
// follows a feature to its own file; one that counts lines or looks at one file
// at a time uses CLIENT_ONLY / PAGE_PARTS.
const fs = require('fs');
const path = require('path');
const { PAGE_PARTS } = require('../../lib/editor/page/index.js');

const CLIENT_ONLY = fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'editor', 'client.js'), 'utf8');
function clientSource() {
  return [CLIENT_ONLY].concat(PAGE_PARTS.map((p) => p.src)).join('\n');
}

module.exports = { CLIENT_ONLY, PAGE_PARTS, clientSource };
