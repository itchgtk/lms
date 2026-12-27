/**
 * @file Хранение и обработка файлов чатов.
 * @module utils/storage/chat-files
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('../../config');
const { CHAT_UPLOAD_DIR } = require('../../utils/storage/paths');

/**
 * Сохраняет файл чата.
 * @param {object} req — Express request.
 * @param {Buffer} buffer — содержимое файла.
 * @param {string} mime — MIME-тип.
 * @param {object} opts — опции.
 * @param {string} opts.kind — 'submission' | 'group' | 'support'.
 * @param {number} opts.ownerId — ID владельца (submission_id / thread_id).
 * @returns {{ relativePath: string, filename: string }}
 */
function saveChatFile(req, buffer, mime, opts) {
  const ext = getExtensionFromMime(mime);
  const filename = crypto.randomBytes(16).toString('hex') + ext;
  const relPath = path.posix.join(kindFolder(opts.kind), String(opts.ownerId), filename);
  const fullPath = path.join(CHAT_UPLOAD_DIR, relPath);

  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, buffer);

  const relativePath = path.posix.join('chats', relPath);
  return { relativePath, filename };
}

/**
 * Разрешает относительный путь в абсолютный для отдачи файла.
 * @param {string} relativePath — путь из БД.
 * @returns {string} абсолютный путь.
 */
function resolveChatFile(relativePath) {
  if (!relativePath) return null;
  const fullPath = path.resolve(config.STORAGE_DIR, relativePath);
  if (!fullPath.startsWith(CHAT_UPLOAD_DIR + path.sep)) throw new Error('Некорректный путь файла чата.');
  return fullPath;
}

/**
 * Удаляет файл чата.
 * @param {string} relativePath — путь из БД.
 * @returns {Promise<void>}
 */
async function deleteChatFile(relativePath) {
  if (!relativePath) return;
  const fullPath = resolveChatFile(relativePath);
  try {
    await fs.promises.unlink(fullPath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

/**
 * Возвращает подкаталог по типу чата.
 * @param {string} kind
 * @returns {string}
 */
function kindFolder(kind) {
  switch (kind) {
    case 'submission': return 'submission';
    case 'group': return 'group';
    case 'support': return 'support';
    default: return 'default';
  }
}

/**
 * Получает расширение файла по MIME-типу.
 * @param {string} mime
 * @returns {string}
 */
function getExtensionFromMime(mime) {
  const map = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/gif': '.gif',
    'image/webp': '.webp',
    'image/svg+xml': '.svg',
    'application/pdf': '.pdf',
    'text/plain': '.txt',
    'application/msword': '.doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
    'application/vnd.ms-excel': '.xls',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  };
  return map[mime] || '.bin';
}

module.exports = {
  saveChatFile,
  resolveChatFile,
  deleteChatFile,
};
