'use strict';
// What the command line says when a file or folder cannot be read or written:
// one plain line that names the path and the next step, never Node's stack.

// `what`: 'read' (an input), 'write' (an output file) or 'mkdir' (the --out
// folder). null for an error that is not about a file: that one is a defect,
// and its stack is worth printing.
function fsErrorMessage(err, what, target) {
  const code = err && err.code;
  if (what === 'read') {
    if (code === 'EISDIR') return folderInputMessage(target);
    if (code === 'EACCES' || code === 'EPERM') return 'error: no permission to read ' + target + '\n';
    if (code === 'ENOENT') return 'error: input not found: ' + target + '\n';
    if (code === 'EBUSY') return 'error: ' + target + ' is in use by another program; close it there and try again\n';
    return null;
  }
  const kind = what === 'mkdir' ? 'cannot create the folder ' : 'cannot write ';
  if (code === 'ENOENT') return 'error: ' + kind + target + ': its folder does not exist; create it first, or check the path given to --out\n';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return 'error: ' + kind + target + ': no permission (a read-only file or folder, or on Windows a file open in another program); ' +
      'close it there or choose another --out\n';
  }
  if (code === 'EBUSY') return 'error: ' + kind + target + ': it is open in another program; close it there and try again\n';
  if (code === 'ENOSPC') return 'error: ' + kind + target + ': the disk is full\n';
  if (code === 'EISDIR') return 'error: ' + kind + target + ': that is a folder\n';
  if (code === 'ENOTDIR' || code === 'EEXIST') return 'error: ' + kind + target + ': part of that path is a file, not a folder\n';
  if (code === 'ENAMETOOLONG') return 'error: ' + kind + target + ': the file name is too long\n';
  return null;
}

function folderInputMessage(dir) {
  const base = String(dir).replace(/[\\/]+$/, '') || dir;
  return 'error: ' + dir + ' is a folder; name the Markdown files in it, for example ' + base + '/*.md\n';
}

module.exports = { fsErrorMessage, folderInputMessage };
