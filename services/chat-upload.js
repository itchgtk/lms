'use strict';

const fs = require('node:fs/promises');
const db = require('../database');
const filesPolicy = require('../config/files');
const { chatUpload } = require('../utils/storage');
const { fixFilename } = require('../utils/helpers');
const { friendlyFileError, uploadWithFallback } = require('../routes/shared/handlers');
const { pickStr } = require('../routes/shared/form');
const chat = require('./chat-core');

const uploadChatAttachment = uploadWithFallback(chatUpload.single('file'), (err, req, res) => {
  return res.status(400).render('common/error', {
    title: 'Не удалось отправить сообщение', message: friendlyFileError(err),
  });
});

async function sendChatMessage(req, res, kind, ownerId, sender) {
  const text = pickStr(req.body?.message, 5000);
  if (!text && !req.file) {
    res.status(400).render('common/error', {
      title: 'Не удалось отправить сообщение', message: 'Введите сообщение или прикрепите файл.',
    });
    return false;
  }
  const replyToId = Number(req.body?.reply_to_id);
  try {
    await db.transaction(async (client) => {
      await chat.addMessage(kind, ownerId, {
        senderId: sender.id,
        senderName: sender.name,
        message: text,
        file_path: req.file ? req._storageRelativePath : null,
        file_name: req.file ? fixFilename(req.file.originalname) : null,
        file_size: req.file ? req.file.size : null,
        file_mime: req.file ? filesPolicy.getMimeType(req.file.originalname) : null,
        reply_to_id: Number.isSafeInteger(replyToId) && replyToId > 0 ? replyToId : null,
      }, client);
    });
  } catch (error) {
    if (req.file) {
      try {
        await fs.unlink(req.file.path);
      } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') console.error('[chat] upload cleanup:', cleanupError);
      }
    }
    throw error;
  }
  return true;
}

module.exports = { uploadChatAttachment, sendChatMessage };
