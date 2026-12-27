/**
 * @file Маршруты доступа к файлам.
 * @module routes/files/index
 */
'use strict';
const express = require('express');
const router = express.Router();
const { canAccessProtectedContent } = require('../shared/authz');
const { handleSubmission, handleAttachment, handleChatFile, handleSupportImage } = require('./file-access');
const { handleLectureImage } = require('./lecture');

// Редиректы со старых путей
router.get('/download/:id', (req, res) => {
  const suffix = req.url.includes('inline=1') ? '?inline=1' : '';
  return res.redirect(301, `/file/submission/${req.params.id}${suffix}`);
});

router.get('/download-file/:fileId', (req, res) => {
  const suffix = req.url.includes('inline=1') ? '?inline=1' : '';
  return res.redirect(301, `/file/attachment/${req.params.fileId}${suffix}`);
});

router.get('/chat/download/:filename', (req, res) => {
  const suffix = req.url.includes('inline=1') ? '?inline=1' : '';
  return res.redirect(301,
    `/file/chat-file/${encodeURIComponent(req.params.filename)}${suffix}`);
});

// Основной роут — /file/:kind/:id
router.get('/file/:kind/:id', async (req, res, next) => {
  if (!canAccessProtectedContent(req)) return res.status(404).send('Файл не найден.');
  const { kind } = req.params;
  try {
    switch (kind) {
      case 'submission':     return await handleSubmission(req, res, next);
      case 'attachment':     return await handleAttachment(req, res, next);
      case 'chat-file':      return await handleChatFile(req, res, next);
      case 'support-image':  return await handleSupportImage(req, res, next);
      default:               return res.status(404).send('Файл не найден.');
    }
  } catch (e) { return next(e); }
});

// Лекционные изображения
router.get(
  '/uploads/lecture-images/:subjectId/:filename',
  handleLectureImage
);
router.get(
  '/file/lecture-image/:subjectId/:filename',
  handleLectureImage
);

module.exports = router;
