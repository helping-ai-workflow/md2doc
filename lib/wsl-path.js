'use strict';

// v3.22.0: a path inside WSL as Windows spells it — \\wsl.localhost\<distro>\…
// or \\wsl$\<distro>\… (either slash), with or without the \\?\UNC\ prefix.
// The Windows app (windows/launcher) opens these with Windows node; two things
// behave differently there and key off this test:
//   - /api/save writes such a file in place (lib/editor/server.js
//     writeDocument), because a replace-rename through the WSL file server
//     gives the file a new inode with the default mode (measured: 640 → 644
//     on WSL 1 and WSL 2), and Windows cannot chmod it back;
//   - a Linux symlink cannot be followed from Windows (lstat EISDIR, read
//     ENOENT, measured on both), so "input not found" says so (bin/md2doc.js).
function isWslUncPath(p) {
  return /^[\\/]{2}(\?[\\/]unc[\\/])?wsl(\.localhost|\$)[\\/]/i.test(String(p === null || p === undefined ? '' : p));
}

// The line bin/md2doc.js prints when an input does not exist.
function inputNotFoundMessage(input) {
  let msg = 'error: input not found: ' + input + '\n';
  if (isWslUncPath(input)) {
    msg += '  (a file inside WSL: if it is a symlink, open the file it points to;' +
      ' Windows cannot follow WSL symlinks)\n';
  }
  return msg;
}

module.exports = { isWslUncPath, inputNotFoundMessage };
