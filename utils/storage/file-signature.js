/**
 * @file Проверка сигнатур файлов.
 * Единый источник — utils/storage/magic-bytes.
 * @module utils/file/file-signature
 */
'use strict';
const { matchesMime } = require('../storage/magic-bytes');

/**
 * @param {Buffer} buf
 * @param {string} mime
 * @returns {boolean}
 */
function isValidImageBuffer(buf, mime) {
  if (!String(mime || '').startsWith('image/')) return false;
  return matchesMime(buf, mime);
}

module.exports = { isValidImageBuffer };