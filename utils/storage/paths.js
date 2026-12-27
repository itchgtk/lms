/**
 * @file Каталоги хранилища.
 * @module utils/storage/paths
 */
'use strict';
const path = require('node:path');
const config = require('../../config');

const STORAGE_DIR = config.STORAGE_DIR;
const CHAT_UPLOAD_DIR = config.CHAT_UPLOAD_DIR;
const SUPPORT_FILES_DIR = config.SUPPORT_FILES_DIR;
const QUIZ_UPLOAD_DIR = path.join(STORAGE_DIR, 'quiz');

/** Каталог картинок лекций предмета. */
function lectureImagesDir(subjectId) {
  return path.join(STORAGE_DIR, 'subjects', String(subjectId), 'lecture-images');
}

/** Относительный путь картинки лекции (в формате stored_name). */
function lectureImageRel(subjectId, filename) {
  return path.posix.join('subjects', String(subjectId), 'lecture-images', filename);
}

/**
 * Базовый каталог для относительного пути вложения.
 * Поддержка живёт отдельно от остальных файлов.
 */
function baseDirFor(kind) {
  return kind === 'support' ? SUPPORT_FILES_DIR : STORAGE_DIR;
}

module.exports = {
  STORAGE_DIR,
  CHAT_UPLOAD_DIR,
  SUPPORT_FILES_DIR,
  QUIZ_UPLOAD_DIR,
  lectureImagesDir,
  lectureImageRel,
  baseDirFor,
};