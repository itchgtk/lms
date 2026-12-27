/**
 * @file MIME-типы и превью файлов.
 * Единый источник — config/files; здесь только адаптер имён (getExt).
 * @module utils/file/mime
 */
'use strict';
const filesPolicy = require('../../config/files');

module.exports = {
  MIME_BY_EXT: filesPolicy.MIME_BY_EXT,
  PREVIEW_CATEGORY: filesPolicy.PREVIEW_CATEGORY,
  PREVIEWABLE_EXTENSIONS: filesPolicy.PREVIEWABLE_EXTENSIONS,
  getExt: filesPolicy.extOf,
  getMimeType: filesPolicy.getMimeType,
  getPreviewCategory: filesPolicy.getPreviewCategory,
  canPreview: filesPolicy.canPreview,
};