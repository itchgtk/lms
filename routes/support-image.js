/**
 * @file Работа с изображениями в поддержке (загрузка, хранение, проверка).
 * @module routes/support-image
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const multer = require('multer');
const db = require('../database');
const filesPolicy = require('../config/files');
const { SUPPORT_FILES_DIR } = require('../utils/storage/paths');

const SUPPORT_IMAGE_RE = /^[st]\d+\/sup-[a-f0-9-]+\.(png|jpg|jpeg)$/;
const SUPPORT_FILENAME_RE = /^sup-[a-f0-9-]+\.(png|jpg|jpeg)$/i;
const SUPPORT_URL_RE = /\/support\/image\/(sup-[a-f0-9-]+\.(png|jpg|jpeg))$/i;

const supportUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: filesPolicy.SUPPORT_IMAGE_MAX_MB * filesPolicy.MB, files: 1 },
});

/* ═══════════════════════════════════════════════════════════
   saveSupportImage
   ═══════════════════════════════════════════════════════════
   Студент/преподаватель → папка из сессии: s<studentId> / t<teacherId>.
   Админ → папка определяется тредом: админ отвечает в чужой тред,
   и файл должен лежать в папке автора треда, а не в «админской».
   Поэтому админу нужен opts.threadId (id support_threads).

   mimeType — вычисленный на сервере по расширению, не из req.file.mimetype.
   ═══════════════════════════════════════════════════════════ */
async function saveSupportImage(req, buffer, mimeType, { threadId = null } = {}) {
  const ext = filesPolicy.imageExtFromMime(mimeType);
  if (!ext) throw new Error('unsupported image type');

  let folder = null;
  if (req.session?.adminId) {
    const tid = Number(threadId);
    if (!Number.isSafeInteger(tid) || tid < 1) {
      throw new Error('admin upload requires valid thread_id');
    }
    const thread = (await db.query(
      `SELECT c.user_id,u.role FROM conversations c JOIN users u ON u.id=c.user_id
       WHERE c.id=$1 AND c.kind='support'`, [tid]
    )).rows[0];
    if (!thread) throw new Error('support thread not found');
    if (thread.role === 'student') folder = `s${Number(thread.user_id)}`;
    else if (thread.role === 'teacher') folder = `t${Number(thread.user_id)}`;
    else throw new Error('support thread has no owner');
  } else {
    const studentId = Number(req.session?.studentId);
    const teacherId = Number(req.session?.teacherId);
    if (Number.isSafeInteger(studentId) && studentId > 0) folder = `s${studentId}`;
    else if (Number.isSafeInteger(teacherId) && teacherId > 0) folder = `t${teacherId}`;
    else throw new Error('no user in session');
  }

  const filename = `sup-${crypto.randomUUID()}${ext}`;
  const relativePath = path.posix.join(folder, filename);
  const absDir = path.join(SUPPORT_FILES_DIR, folder);
  const absPath = path.join(absDir, filename);

  // Асинхронный ввод-вывод: до 5 МБ не блокируем event loop.
  try {
    await fs.promises.mkdir(absDir, { recursive: true });
  } catch (e) {
    console.error('[support] mkdir failed:', e.message);
    throw new Error('cannot create directory: ' + e.message);
  }
  try {
    await fs.promises.writeFile(absPath, buffer);
  } catch (e) {
    console.error('[support] write failed:', e.message, 'path:', absPath);
    throw new Error('cannot write file: ' + e.message);
  }
  return { relativePath, filename };
}

/**
 * Проверяет относительный путь вложения поддержки и наличие файла на диске.
 * @returns {string|null}
 */
function resolveSupportImage(relPath) {
  if (typeof relPath !== 'string' || !relPath) return null;
  let rel = relPath;
  // Если это URL — извлекаем имя файла.
  const urlMatch = rel.match(SUPPORT_URL_RE);
  if (urlMatch) rel = urlMatch[1];
  if (!SUPPORT_IMAGE_RE.test(rel)) return null;
  const abs = path.join(SUPPORT_FILES_DIR, rel);
  if (!abs.startsWith(SUPPORT_FILES_DIR + path.sep)) return null;
  if (!fs.existsSync(abs)) return null;
  return rel;
}

module.exports = {
  SUPPORT_IMAGE_RE,
  SUPPORT_FILENAME_RE,
  SUPPORT_URL_RE,
  supportUpload,
  saveSupportImage,
  resolveSupportImage,
};