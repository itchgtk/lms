/**
 * @file Сигнатуры файлов — единый источник знания о форматах.
 * @module utils/storage/magic-bytes
 */
'use strict';

const PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

// Форматы-контейнеры ZIP: по сигнатуре неотличимы от обычного архива.
const ZIP_BASED = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

const SIGNATURES = Object.freeze([
  {
    mime: 'image/png',
    min: 16,
    test: (b) => b.subarray(0, 8).equals(PNG) && b.toString('ascii', 12, 16) === 'IHDR',
  },
  {
    mime: 'image/jpeg',
    min: 3,
    test: (b) => b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF,
  },
  {
    mime: 'image/webp',
    min: 12,
    test: (b) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
  },
  {
    mime: 'image/gif',
    min: 6,
    test: (b) => {
      const h = b.toString('ascii', 0, 6);
      return h === 'GIF87a' || h === 'GIF89a';
    },
  },
  {
    mime: 'application/pdf',
    min: 5,
    test: (b) => b.toString('ascii', 0, 5) === '%PDF-',
  },
  {
    mime: 'application/zip',
    min: 4,
    test: (b) => b[0] === 0x50 && b[1] === 0x4B && (b[2] === 0x03 || b[2] === 0x05 || b[2] === 0x07),
  },
]);

/** @returns {string|null} распознанный MIME либо null. */
function detectMime(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  for (const s of SIGNATURES) {
    if (buffer.length >= s.min && s.test(buffer)) return s.mime;
  }
  return null;
}

/**
 * Содержимое соответствует заявленному MIME?
 * Для docx/pptx достаточно ZIP-контейнера; для текста сигнатуры нет —
 * проверяем отсутствие NUL и корректность UTF-8.
 */
function matchesMime(buffer, mime) {
  if (!Buffer.isBuffer(buffer)) return false;
  const type = String(mime || '').split(';')[0].trim().toLowerCase();
  if (type === 'text/plain') return isProbablyText(buffer);
  const detected = detectMime(buffer);
  if (!detected) return false;
  if (detected === type) return true;
  return detected === 'application/zip' && ZIP_BASED.has(type);
}

function isProbablyText(buffer) {
  if (buffer.includes(0)) return false;
  // Round-trip: невалидные байты заменяются на U+FFFD.
  return Buffer.from(buffer.toString('utf8'), 'utf8').equals(buffer);
}

module.exports = { detectMime, matchesMime, isProbablyText };