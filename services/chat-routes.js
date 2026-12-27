/**
 * @file Фабрики маршрутов чатов.
 * @module services/chat-routes
 */
'use strict';
const express = require('express');
const filesPolicy = require('../config/files');
const { chatRateLimit } = require('../middleware/rateLimit');
const { handler, renderWith } = require('../routes/shared/handlers');
const { pickStr } = require('../routes/shared/form');
const chat = require('./chat-core');
const { invalidateSessionCounters } = require('../utils/system/session-counters');
const { uploadChatAttachment, sendChatMessage } = require('./chat-upload');
const { supportUpload } = require('../routes/support-image');
const { saveChatFile, deleteChatFile } = require('../utils/storage/chat-files');
const { isValidImageBuffer } = require('../utils/file/file-signature');

function jsonForbidden(res, message = 'Доступ запрещён.') {
  return res.status(403).json({ ok: false, error: 'forbidden', message });
}

async function removeChatFile(relPath) {
  if (!relPath) return;
  try {
    await deleteChatFile(relPath);
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[chat] delete file:', e.code || e.message);
  }
}

/** Группа + преподаватель → тред (создаётся при первом открытии). */
async function ensureGroupThread(groupId) {
  const id = await chat.ensureConversation('group', groupId);
  return { id };
}

function imageUploadMw(req, res, next) {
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
}

function validateChatImage(req, res) {
  if (!req.file || !req.file.buffer) {
    res.status(400).json({ ok: false, error: 'no_file', message: 'Файл не передан' });
    return null;
  }
  const ext = filesPolicy.extOf(req.file.originalname);
  const mime = filesPolicy.getMimeType(req.file.originalname);
  if (!filesPolicy.IMAGE_EXTENSIONS.includes(ext)
    || !filesPolicy.isAllowedImageMime(mime)
    || !isValidImageBuffer(req.file.buffer, mime)) {
    res.status(400).json({
      ok: false, error: 'invalid_image_type',
      message: 'Недопустимый формат. Разрешены: '
        + filesPolicy.formatExtList(filesPolicy.IMAGE_EXTENSIONS),
    });
    return null;
  }
  return mime;
}

function makeSubmissionChatRouter(opts) {
  const router = express.Router({ mergeParams: true });
  const basePath = opts.basePath;

  router.get(
    '/messages.json',
    ...opts.loadContext,
    handler(async (req, res) => {
      if (opts.canView && !opts.canView(req)) return jsonForbidden(res);
      const sender = opts.getSender(req);
      await chat.markRead('submission', req.submission.id, sender.type, sender.id);
      invalidateSessionCounters(req.session);
      const q = pickStr(req.query.q, 200);
      res.set('Cache-Control', 'no-store');
      return res.json({
        ok: true,
        messages: await chat.listMessages('submission', req.submission.id, { q }),
      });
    })
  );

  router.post(
    ['/messages', '/'],
    ...opts.loadContext,
    chatRateLimit('chat_msg'),
    (req, res, next) => {
      if (opts.canWrite && !opts.canWrite(req)) {
        return res.status(403).json({
          ok: false, error: 'readonly', message: 'Работа принята. Чат закрыт.',
        });
      }
      next();
    },
    uploadChatAttachment,
    handler(async (req, res) => {
      if (!await sendChatMessage(req, res, 'submission', req.submission.id, opts.getSender(req))) return;
      invalidateSessionCounters(req.session);
      return res.redirect(basePath(req));
    })
  );

  router.post(
    '/messages/:mid/delete',
    ...opts.loadContext,
    handler(async (req, res) => {
      const mid = Number(req.params.mid);
      if (!Number.isSafeInteger(mid) || mid < 1) return res.redirect(basePath(req));
      const m = await chat.getMessage('submission', req.submission.id, mid);
      const sender = opts.getSender(req);
      if (!m || !chat.canDeleteSubmissionMessage(m, sender.type, sender.id)) {
        return res.redirect(basePath(req));
      }
      const result = await chat.softDelete('submission', mid, sender.type, sender.id);
      await removeChatFile(result?.file_path);
      invalidateSessionCounters(req.session);
      return res.redirect(`${basePath(req)}?deleted=${mid}`);
    })
  );

  return router;
}

function makeGroupChatRouter(opts) {
  const router = express.Router({ mergeParams: true });
  const basePath = opts.basePath;
  const senderOf = (req) => ({
    type: 'teacher',
    id: req.session.teacherId,
    name: req.session.teacherName || 'Преподаватель',
  });

  router.get(
    '/',
    ...opts.loadContext,
    handler(async (req, res) => {
      if (opts.canView && !opts.canView(req)) return jsonForbidden(res);
      const thread = await ensureGroupThread(req.group.id, req.session.teacherId);
      const messages = await chat.listMessages('group', req.group.id);
      const q = '';
      if (opts.getViewLocals) {
        const viewLocals = opts.getViewLocals(req);
        return renderWith(res, viewLocals.view, viewLocals.locals(messages, q));
      }
      return res.status(500).send('getViewLocals not configured');
    })
  );

  router.get(
    '/messages.json',
    ...opts.loadContext,
    handler(async (req, res) => {
      if (opts.canView && !opts.canView(req)) return jsonForbidden(res);
      const thread = await ensureGroupThread(req.group.id, req.session.teacherId);
      await chat.markRead('group', req.group.id, 'teacher', req.session.teacherId);
      invalidateSessionCounters(req.session);
      const q = pickStr(req.query.q, 200);
      res.set('Cache-Control', 'no-store');
      return res.json({ ok: true, messages: await chat.listMessages('group', req.group.id, { q }) });
    })
  );

  router.post(
    ['/messages', '/'],
    ...opts.loadContext,
    chatRateLimit('chat_msg'),
    (req, res, next) => {
      if (opts.canView && !opts.canView(req)) return jsonForbidden(res);
      next();
    },
    uploadChatAttachment,
    handler(async (req, res) => {
      if (!await sendChatMessage(req, res, 'group', req.group.id, senderOf(req))) return;
      invalidateSessionCounters(req.session);
      return res.redirect(basePath(req));
    })
  );

  router.post(
    '/messages/:mid/delete',
    ...opts.loadContext,
    handler(async (req, res) => {
      if (opts.canView && !opts.canView(req)) return jsonForbidden(res);
      const thread = await ensureGroupThread(req.group.id, req.session.teacherId);
      const mid = Number(req.params.mid);
      if (!Number.isSafeInteger(mid) || mid < 1) return res.redirect(basePath(req));
      const m = await chat.getMessage('group', req.group.id, mid);
      const sender = senderOf(req);
      if (!m || !chat.canDeleteGroupMessage(m, sender.type, sender.id)) {
        return res.redirect(basePath(req));
      }
      const result = await chat.softDelete('group', mid, sender.type, sender.id);
      await removeChatFile(result?.file_path);
      invalidateSessionCounters(req.session);
      return res.redirect(`${basePath(req)}?deleted=${mid}`);
    })
  );

  if (opts.canClear) {
    router.post(
      '/clear',
      ...opts.loadContext,
      handler(async (req, res) => {
        if (opts.canView && !opts.canView(req)) return jsonForbidden(res);
        const thread = await ensureGroupThread(req.group.id, req.session.teacherId);
        const sender = senderOf(req);
        const result = await chat.clearMessages('group', req.group.id, sender.type, sender.id);
        for (const f of result.files) await removeChatFile(f);
        invalidateSessionCounters(req.session);
        return res.redirect(`${basePath(req)}?cleared=1`);
      })
    );
  }

  return router;
}

function makeStudentGroupChatRouter(opts) {
  const router = express.Router({ mergeParams: true });
  const basePath = opts.basePath;
  const senderOf = (req) => ({
    type: 'student',
    id: req.session.studentId,
    name: req.session.studentName || 'Студент',
  });

  router.get(
    '/',
    ...opts.loadContext,
    handler(async (req, res) => {
      const thread = await ensureGroupThread(req.group.id, req.teacher.id);
      const messages = await chat.listMessages('group', req.group.id);
      const q = '';
      if (opts.getViewLocals) {
        const viewLocals = opts.getViewLocals(req);
        return renderWith(res, viewLocals.view, viewLocals.locals(messages, q));
      }
      return res.status(500).send('getViewLocals not configured');
    })
  );

  router.get(
    '/messages.json',
    ...opts.loadContext,
    handler(async (req, res) => {
      const thread = await ensureGroupThread(req.group.id, req.teacher.id);
      await chat.markRead('group', req.group.id, 'student', req.session.studentId);
      invalidateSessionCounters(req.session);
      const q = pickStr(req.query.q, 200);
      res.set('Cache-Control', 'no-store');
      return res.json({ ok: true, messages: await chat.listMessages('group', req.group.id, { q }) });
    })
  );

  router.post(
    ['/messages', '/'],
    ...opts.loadContext,
    chatRateLimit('chat_msg'),
    uploadChatAttachment,
    handler(async (req, res) => {
      if (!await sendChatMessage(req, res, 'group', req.group.id, senderOf(req))) return;
      invalidateSessionCounters(req.session);
      return res.redirect(basePath(req));
    })
  );

  router.post(
    '/messages/:mid/delete',
    ...opts.loadContext,
    handler(async (req, res) => {
      const thread = await ensureGroupThread(req.group.id, req.teacher.id);
      const mid = Number(req.params.mid);
      if (!Number.isSafeInteger(mid) || mid < 1) return res.redirect(basePath(req));
      const m = await chat.getMessage('group', req.group.id, mid);
      const sender = senderOf(req);
      if (!m || !chat.canDeleteGroupMessage(m, sender.type, sender.id)) {
        return res.redirect(basePath(req));
      }
      const result = await chat.softDelete('group', mid, sender.type, sender.id);
      await removeChatFile(result?.file_path);
      invalidateSessionCounters(req.session);
      return res.redirect(`${basePath(req)}?deleted=${mid}`);
    })
  );

  return router;
}

module.exports = {
  ensureGroupThread,
  makeSubmissionChatRouter,
  makeGroupChatRouter,
  makeStudentGroupChatRouter,
};