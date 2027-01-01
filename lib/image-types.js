'use strict';
// The files the renderer draws in a document: pictures by their ending, and the
// drawings draw.io turns into one (loadDrawio in lib/md2doc.js).
const IMAGE_MIME_BY_EXT = {
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.jfif': 'image/jpeg',
  '.gif':  'image/gif',
  '.svg':  'image/svg+xml',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp':  'image/bmp',
  '.ico':  'image/x-icon',
  '.apng': 'image/apng',
  '.tif':  'image/tiff',
  '.tiff': 'image/tiff',
};
const DRAWING_EXTS = ['.drawio', '.xml', '.vsdx'];

module.exports = { IMAGE_MIME_BY_EXT, DRAWING_EXTS };
