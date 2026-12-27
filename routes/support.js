/**
 * @file Личная поддержка.
 * @module routes/support
 */
'use strict';
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const router = express.Router();
const db = require('../database');
const filesPolicy = require('../config/files');
const { fixFilename } = require('../utils/helpers');
const { rateLimitAction, chatRateLimit } = require('../middleware/rateLimit');
const { handler, redirectWith, renderWith } = require('./shared/handlers');
const { pickStr } = require('./shared/form');
const { isAdmin, isTeacher, isStudent } = require('./shared/authz');
const chat = require('../services/chat-core');
const { invalidateSessionCounters } = require('../utils/system/session-counters');
const { SUPPORT_FILES_DIR } = require('../utils/storage/paths');
const { isValidImageBuffer } = require('../utils/file/file-signature');
const {
  supportUpload, saveSupportImage, resolveSupportImage, SUPPORT_FILENAME_RE,
} = require('./support-image');

function checkUser(req, res, next) {
  if (isAdmin(req)) return res.redirect('/admin/support');
  if (isStudent(req) || isTeacher(req)) return next();
  return res.redirect('/login');
}

function checkAnyAuth(req, res, next) {
  if (isAdmin(req) || isStudent(req) || isTeacher(req)) return next();
  return res.status(401).json({
    ok: false, error: 'unauthorized', message: 'Требуется вход в систему.',
  });
}

function senderOf(req) {
  if (req.session?.adminId) {
    return { type: 'admin', id: req.session.adminId, name: req.session.adminName || 'Администратор' };
  }
  if (req.session?.studentId) {
    return { type: 'user', id: req.session.studentId, name: req.session.studentName || 'Студент' };
  }
  if (req.session?.teacherId) {
    return { type: 'user', id: req.session.teacherId, name: req.session.teacherName || 'Преподаватель' };
  }
  return null;
}

/** Удаляем файл вложения; ENOENT — норма, прочее логируем. */
async function removeSupportFile(relPath) {
  if (!relPath) return;
  const abs = path.join(SUPPORT_FILES_DIR, relPath);
  if (!abs.startsWith(SUPPORT_FILES_DIR + path.sep)) return;
  try {
    await fs.promises.unlink(abs);
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[support] unlink:', e.code || e.message);
  }
}

router.get('/support', checkUser, handler(async (req, res) => {
  const userId = req.session.studentId ?? req.session.teacherId;
  const threadId = await chat.getOrCreateSupportThread(userId);
  if (!threadId) return res.redirect('/login');
  await chat.markRead('support', threadId, 'user');
  invalidateSessionCounters(req.session);
  const q = pickStr(req.query.q, 200);
  const messages = await chat.listMessages('support', threadId, { q });
  const role = isStudent(req) ? 'student' : 'teacher';
  const userName = req.session.studentName || req.session.teacherName || 'Пользователь';
  return renderWith(res, 'support/thread', {
    title: 'Поддержка',
    threadId, messages, role, userId, userName, q,
    deletedMsgId: req.query.deleted ? Number(req.query.deleted) : null,
  });
}));

router.get('/support/messages.json', checkUser, handler(async (req, res) => {
  const userId = req.session.studentId ?? req.session.teacherId;
  const threadId = await chat.getOrCreateSupportThread(userId);
  if (!threadId) {
    return res.status(401).json({
      ok: false, error: 'unauthorized', message: 'Требуется вход в систему.',
    });
  }
  await chat.markRead('support', threadId, 'user');
  invalidateSessionCounters(req.session);
  const q = pickStr(req.query.q, 200);
  res.set('Cache-Control', 'no-store');
  return res.json({
    ok: true,
    messages: await chat.listMessages('support', threadId, { q }),
  });
}));

router.post(
  '/support',
  checkUser,
  chatRateLimit('support_msg'),
    handler(async (req, res) => {
    const userId = req.session.studentId ?? req.session.teacherId;
    const threadId = await chat.getOrCreateSupportThread(userId);
    if (!threadId) return res.redirect('/login');
    const text = pickStr(req.body.message, 5000);
    const rawFilePath = pickStr(req.body.file_path, 500);
    const fileName = fixFilename(pickStr(req.body.file_name, 255));
    const filePath = resolveSupportImage(rawFilePath);
    const replyToId = Number(req.body.reply_to_id) || null;
    if (!text && !filePath) return res.redirect('/support');
    const sender = senderOf(req);
    if (!sender) return res.redirect('/login');
    await db.transaction(async (client) => {
      await chat.addMessage('support', threadId, {
        senderId: sender.id,
        senderName: sender.name,
        text,
        filePath,
        fileName: filePath ? (fileName || null) : null,
        replyToId: Number.isSafeInteger(replyToId) && replyToId > 0 ? replyToId : null,
      }, client);
      await chat.touchSupportThread(threadId, client);
    });
    return res.redirect('/support');
  })
);

router.post('/support/messages/:id/delete', checkUser, handler(async (req, res) => {
  const userId = req.session.studentId ?? req.session.teacherId;
  const threadId = await chat.getOrCreateSupportThread(userId);
  if (!threadId) return res.redirect('/login');
  const messageId = Number(req.params.id);
  if (!Number.isSafeInteger(messageId) || messageId < 1) return res.redirect('/support');
  const message = await chat.getMessage('support', threadId, messageId);
  const sender = senderOf(req);
  if (!message || !sender || Number(message.author_id) !== Number(sender.id)) return res.redirect('/support');
  const result = await chat.softDelete('support', messageId, sender.type, sender.id);
  await removeSupportFile(result?.file_path);
  return redirectWith(res, '/support', { deleted: messageId });
}));

/* ═══════════════════════════════════════════════════════════
   POST /support/upload-image
   ═══════════════════════════════════════════════════════════
   Используется и в личной поддержке (студент/преподаватель),
   и в админской (/admin/support/:id → тот же эндпоинт).
   Админ обязан передать thread_id в теле — по нему определяется
   папка автора треда. Студент/преподаватель thread_id игнорирует,
   папка берётся из сессии.
   ═══════════════════════════════════════════════════════════ */
router.post(
  '/support/upload-image',
  checkAnyAuth,
  rateLimitAction('support_upload', { max: 20, windowMs: 60_000, blockMs: 300_000 }),
  (req, res, next) => {
    supportUpload.single('image')(req, res, (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({
            ok: false, error: 'file_too_large',
            message: `Файл больше ${filesPolicy.SUPPORT_IMAGE_MAX_MB} МБ`,
          });
        }
        return res.status(400).json({
          ok: false, error: 'upload_failed', message: err.message || 'Ошибка загрузки',
        });
      }
      next();
    });
  },
  handler(async (req, res) => {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ ok: false, error: 'no_file', message: 'Файл не передан' });
    }
    // Расширение — по белому списку; MIME считаем сами и сверяем сигнатуру.
    const ext = filesPolicy.extOf(req.file.originalname);
    const mime = filesPolicy.getMimeType(req.file.originalname);
    if (!filesPolicy.IMAGE_EXTENSIONS.includes(ext)
      || !filesPolicy.isAllowedImageMime(mime)
      || !isValidImageBuffer(req.file.buffer, mime)) {
      return res.status(400).json({
        ok: false,
        error: 'invalid_image_type',
        message: 'Недопустимый формат. Разрешены: '
          + filesPolicy.formatExtList(filesPolicy.IMAGE_EXTENSIONS),
      });
    }
    const threadIdRaw = Number(req.body.thread_id);
    const threadId = Number.isSafeInteger(threadIdRaw) && threadIdRaw > 0 ? threadIdRaw : null;
    let saved;
    try {
      saved = await saveSupportImage(req, req.file.buffer, mime, { threadId });
    } catch (e) {
      // Понятная ошибка вместо 500: нет пользователя / тред не найден / админу нужен thread_id.
      const code = e.message === 'support thread not found' ? 'not_found'
        : e.message === 'admin upload requires valid thread_id' ? 'bad_thread'
        : 'upload_failed';
      if (code === 'upload_failed') console.error('[support] saveSupportImage:', e.message);
      return res.status(code === 'not_found' ? 404 : 400).json({
        ok: false, error: code, message: 'Не удалось сохранить файл.',
      });
    }
    return res.json({
      ok: true,
      path: saved.relativePath,
      url: `/support/image/${saved.filename}`,
    });
  })
);

// ─── GET /support/image/<folder>/<filename> ───
router.use(async (req, res, next) => {
  if (req.method !== 'GET' || !req.path.startsWith('/support/image/')) return next();
  if (!req.session?.adminId && !req.session?.studentId && !req.session?.teacherId) {
    return res.status(401).send('Требуется вход в систему.');
  }
  const suffix = req.path.slice('/support/image/'.length);
  if (!suffix) return res.status(404).send('Файл не найден.');
  let relPath;
  try { relPath = decodeURIComponent(suffix); }
  catch { return res.status(404).send('Файл не найден.'); }

  const abs = path.join(SUPPORT_FILES_DIR, relPath);
  if (!abs.startsWith(SUPPORT_FILES_DIR + path.sep)) {
    return res.status(404).send('Файл не найден.');
  }
  const filename = path.basename(relPath);
  if (!SUPPORT_FILENAME_RE.test(filename)) return res.status(404).send('Файл не найден.');

  const relativePath = relPath.replace(/\\/g, '/');
  const row = (await db.query(
    `SELECT f.storage_key AS file_path,c.user_id,u.role
     FROM messages m JOIN conversations c ON c.id=m.conversation_id AND c.kind='support'
     JOIN message_files mf ON mf.message_id=m.id JOIN files f ON f.id=mf.file_id
     JOIN users u ON u.id=c.user_id
     WHERE f.storage_key=$1 AND m.deleted_at IS NULL LIMIT 1`,
    [relativePath]
  )).rows[0];
  if (!row) return res.status(404).send('Файл не найден.');

  const allowed = !!req.session?.adminId
    || (req.session?.studentId && row.role === 'student' && Number(req.session.studentId) === Number(row.user_id))
    || (req.session?.teacherId && row.role === 'teacher' && Number(req.session.teacherId) === Number(row.user_id));
  if (!allowed) return res.status(404).send('Файл не найден.');

  const safe = resolveSupportImage(row.file_path);
  if (!safe) return res.status(404).send('Файл не найден.');

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', 'sandbox');
  // MIME — из центральной таблицы, без локального дубля (и без svg/pdf inline).
  res.setHeader('Content-Type', filesPolicy.getMimeType(safe));
  return res.sendFile(path.join(SUPPORT_FILES_DIR, safe), (err) => {
    if (!err) return;
    if (res.headersSent) return res.destroy();
    if (err.code === 'ENOENT' || err.code === 'EACCES') {
      return res.status(404).send('Файл не найден.');
    }
    return next(err);
  });
});

module.exports = router;