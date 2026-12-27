/**
 * @file Хранение картинок тестов.
 * @module utils/quiz/quiz-storage
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('../../config');
const filesPolicy = require('../../config/files');
const { safeJoin, fixFilename } = require('../helpers');

const QUIZ_DIR = 'quiz';
const STORED_RE = /^quiz\/[a-f0-9-]+\.(png|jpg|jpeg|webp)$/;

/**
 * Кладёт картинку в storage/quiz/<uuid>.<ext>.
 * Тип определяется по расширению из белого списка, не по mimetype клиента.
 */
function saveQuizImage(buffer, originalName) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { ok: false, error: 'Пустой файл.' };
  }
  if (buffer.length > filesPolicy.QUIZ_IMAGE_MAX_SIZE) {
    return { ok: false, error: `Файл больше ${filesPolicy.QUIZ_IMAGE_MAX_MB} МБ.` };
  }
  const ext = filesPolicy.extOf(originalName);
  if (!filesPolicy.QUIZ_IMAGE_EXTENSIONS.includes(ext)) {
    return {
      ok: false,
      error: 'Разрешены только ' + filesPolicy.formatExtList(filesPolicy.QUIZ_IMAGE_EXTENSIONS),
    };
  }
  const filename = `${crypto.randomUUID()}${ext}`;
  const storedName = path.posix.join(QUIZ_DIR, filename);
  let abs;
  try { abs = safeJoin(config.STORAGE_DIR, storedName); }
  catch { return { ok: false, error: 'Некорректное имя файла.' }; }
  try {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, buffer);
  } catch (e) {
    console.error('[quiz-storage] write:', e.code || e.message);
    return { ok: false, error: 'Не удалось сохранить файл.' };
  }
  return {
    ok: true,
    stored_name: storedName,
    filename: fixFilename(String(originalName || filename)),
    filesize: buffer.length,
  };
}

/** @returns {string|null} абсолютный путь либо null при неверном имени. */
function getQuizImagePath(storedName) {
  if (!STORED_RE.test(String(storedName || ''))) return null;
  try { return safeJoin(config.STORAGE_DIR, storedName); }
  catch { return null; }
}

/** Удаляет картинку; ENOENT — норма. */
async function deleteQuizImage(storedName) {
  const abs = getQuizImagePath(storedName);
  if (!abs) return;
  try {
    await fs.promises.unlink(abs);
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[quiz-storage] unlink:', e.code || e.message);
  }
}

module.exports = { STORED_RE, saveQuizImage, getQuizImagePath, deleteQuizImage };