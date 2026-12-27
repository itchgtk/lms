/**
 * @file Проверка сигнатур файлов.
 * @module utils/file/file-signature
 */
'use strict';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

/**
 * Содержимое буфера соответствует заявленному MIME?
 * Минимальная длина проверяется по формату, а не одна на все типы.
 * @param {Buffer} buf
 * @param {string} mime
 * @returns {boolean}
 */
function isValidImageBuffer(buf, mime) {
  if (!Buffer.isBuffer(buf)) return false;
  switch (mime) {
    case 'image/png':
      // Сигнатура + первый чанк IHDR.
      return buf.length >= 16
        && buf.subarray(0, 8).equals(PNG_SIGNATURE)
        && buf.toString('ascii', 12, 16) === 'IHDR';
    case 'image/jpeg':
      return buf.length >= 3
        && buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF;
    case 'image/webp':
      return buf.length >= 12
        && buf.toString('ascii', 0, 4) === 'RIFF'
        && buf.toString('ascii', 8, 12) === 'WEBP';
    default:
      // Неизвестный формат — отказ (fail closed).
      return false;
  }
}

module.exports = { isValidImageBuffer };