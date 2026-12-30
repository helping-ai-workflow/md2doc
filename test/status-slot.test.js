'use strict';
// The pure half of lib/editor/page/status-slot.js: a file name or a caption written into markup.
const assert = require('assert');
const { escapeAttrText } = require('../lib/editor/page/status-slot.js');

for (const [name, src, want] of [
  ['plain text is itself', 'spec 1.0（草稿）.md', 'spec 1.0（草稿）.md'],
  ['the four signs, every one of them', '<a href="x">&</a> <b>"', '&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt; &lt;b&gt;&quot;'],
  ['an entity already there is text, not an entity', '&lt;', '&amp;lt;'],
  ['a single quote stands: the attribute is in double ones', "it's", "it's"],
  ['a Windows path', 'C:\\a&b\\c.md', 'C:\\a&amp;b\\c.md'],
  ['not a string', 12, '12'],
]) assert.strictEqual(escapeAttrText(src), want, name);

console.log('status slot OK');
