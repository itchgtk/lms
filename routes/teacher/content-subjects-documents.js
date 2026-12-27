/**
 * @file Учебные материалы предмета: папки, загрузка, удаление, скачивание.
 * @module routes/teacher/content-subjects-documents
 */
'use strict';
const express = require('express');
const router = express.Router();
const filesPolicy = require('../../config/files');
const config = require('../../config');
const { checkTeacher } = require('../shared/authz');
const {
  handler, renderWith, parseIdOr404, notFound, forbid, audit, friendlyFileError,
} = require('../shared/handlers');
const { pickStr } = require('../shared/form');
const { loadSubjectAsTeacher } = require('../../services/loaders');
const attachments = require('../../utils/file/attachments');
const { subjectUpload } = require('../../utils/storage');
const { safeJoin, fixFilename, flashQuery } = require('../../utils/helpers');
const { getSubjectCounts } = require('./content-form');

const DEFAULT_FOLDER_NAME = 'По умолчанию';

async function documentsLocals(req, extra = {}) {
  const [folders, files, counts] = await Promise.all([
    attachments.listSubjectFolders(req.subject.id),
    attachments.listAttachments('subject', req.subject.id),
    getSubjectCounts(req.subject.id),
  ]);
  return {
    title: req.subject.title,
    subject: req.subject,
    folders,
    files,
    error: null,
    query: flashQuery(req),
    uploadLimits: {
      maxSizeMb: filesPolicy.MAX_FILE_SIZE_MB,
      maxFiles: filesPolicy.MAX_FILES_PER_UPLOAD,
      extensions: filesPolicy.UPLOAD_EXTENSIONS,
    },
    counts,
    ...extra,
  };
}

/**
 * Папка назначения: 'default'/пусто → «По умолчанию», иначе — папка ЭТОГО предмета.
 * @returns {Promise<number|null>}
 */
async function resolveFolderId(subjectId, raw) {
  const value = String(raw ?? '').trim();
  if (value && value !== 'default') {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id < 1) return null;
    const folder = await attachments.getSubjectFolder(id);
    if (!folder || Number(folder.subject_id) !== Number(subjectId)) return null;
    return id;
  }
  await attachments.ensureDefaultSubjectFolder(subjectId);
  const df = await attachments.getSubjectFolderByName
    ? await attachments.getSubjectFolderByName(subjectId, DEFAULT_FOLDER_NAME)
    : null;
  if (df) return Number(df.id);
  const folders = await attachments.listSubjectFolders(subjectId);
  const def = folders.find((f) => f.name === DEFAULT_FOLDER_NAME);
  return def ? Number(def.id) : null;
}

function ownsAttachment(att, subjectId) {
  return att.owner_kind === 'subject' && Number(att.owner_id) === Number(subjectId);
}

router.get(
  '/subjects/:subjectId/documents',
  checkTeacher, loadSubjectAsTeacher,
  handler(async (req, res) => {
    await attachments.ensureDefaultSubjectFolder(req.subject.id);
    return renderWith(res, 'teacher/content/subject-documents', await documentsLocals(req));
  })
);

router.post(
  '/subjects/:subjectId/documents',
  checkTeacher, loadSubjectAsTeacher,
  handler((req, res, next) => {
    subjectUpload.array('files', filesPolicy.MAX_FILES_PER_UPLOAD)(req, res, async (err) => {
      try {
        if (err) {
          return res.status(400).render('teacher/content/subject-documents',
            await documentsLocals(req, { error: friendlyFileError(err) }));
        }
        if (!req.files || req.files.length === 0) {
          return res.status(400).render('teacher/content/subject-documents',
            await documentsLocals(req, { error: 'Выберите файлы для загрузки.' }));
        }
        const folderId = await resolveFolderId(req.subject.id, req.body.folder_id);
        if (!folderId) {
          return res.status(400).render('teacher/content/subject-documents',
            await documentsLocals(req, { error: 'Папка не найдена или недоступна.' }));
        }
        const uploaded = [];
        for (const file of req.files) {
          // _storageRelativePath один на запрос — для нескольких файлов не годится.
          const storedName = req.files.length === 1
            ? (req._storageRelativePath || file.filename)
            : file.filename;
          const name = fixFilename(file.originalname);
          await attachments.addAttachment('subject', req.subject.id, {
            stored_name: storedName,
            filename: name,
            filesize: file.size,
            mime_type: file.mimetype || 'application/octet-stream',
            folder_id: folderId,
          });
          uploaded.push(name);
        }
        await audit(req, 'subject.documents.upload', 'subject', req.subject.id, {
          count: uploaded.length, files: uploaded,
        });
        return res.redirect(`/subjects/${req.subject.id}/documents?uploaded=${uploaded.length}`);
      } catch (e) { return next(e); }
    });
  })
);

router.post(
  '/subjects/:subjectId/documents/:fileId/delete',
  checkTeacher, loadSubjectAsTeacher,
  handler(async (req, res) => {
    const fileId = parseIdOr404(req, res, 'fileId');
    if (!fileId) return;
    const attachment = await attachments.getAttachment(fileId);
    if (!attachment) return notFound(res, 'Файл не найден.');
    if (!ownsAttachment(attachment, req.subject.id)) {
      return forbid(res, 'Файл не принадлежит этому предмету.');
    }
    await attachments.removeAttachment(fileId);
    await audit(req, 'subject.document.delete', 'subject', req.subject.id, {
      file_id: fileId, filename: attachment.filename,
    });
    return res.redirect(`/subjects/${req.subject.id}/documents?deleted=1`);
  })
);

router.post(
  '/subjects/:subjectId/documents/:fileId/move',
  checkTeacher, loadSubjectAsTeacher,
  handler(async (req, res) => {
    const fileId = parseIdOr404(req, res, 'fileId');
    if (!fileId) return;
    const attachment = await attachments.getAttachment(fileId);
    if (!attachment) return notFound(res, 'Файл не найден.');
    if (!ownsAttachment(attachment, req.subject.id)) {
      return forbid(res, 'Файл не принадлежит этому предмету.');
    }
    const folderId = await resolveFolderId(req.subject.id, req.body.folder_id);
    if (!folderId) return notFound(res, 'Папка не найдена или недоступна.');
    await attachments.moveAttachmentToFolder(fileId, folderId);
    await audit(req, 'subject.document.move', 'subject', req.subject.id, {
      file_id: fileId, folder_id: folderId,
    });
    return res.redirect(`/subjects/${req.subject.id}/documents`);
  })
);

router.post(
  '/subjects/:subjectId/documents/folders',
  checkTeacher, loadSubjectAsTeacher,
  handler(async (req, res) => {
    const name = pickStr(req.body.name, 100);
    const base = `/subjects/${req.subject.id}/documents`;
    if (!name) return res.redirect(`${base}?error=${encodeURIComponent('Имя папки не указано')}`);
    try {
      await attachments.createSubjectFolder(req.subject.id, name);
      await audit(req, 'subject.folder.create', 'subject', req.subject.id, { folder_name: name });
    } catch (e) {
      return res.redirect(`${base}?error=${encodeURIComponent(e.message)}`);
    }
    return res.redirect(base);
  })
);

router.post(
  '/subjects/:subjectId/documents/folders/:folderId/delete',
  checkTeacher, loadSubjectAsTeacher,
  handler(async (req, res) => {
    const folderId = parseIdOr404(req, res, 'folderId');
    if (!folderId) return;
    const folder = await attachments.getSubjectFolder(folderId);
    if (!folder) return notFound(res, 'Папка не найдена.');
    if (Number(folder.subject_id) !== Number(req.subject.id)) {
      return forbid(res, 'Папка не принадлежит этому предмету.');
    }
    const base = `/subjects/${req.subject.id}/documents`;
    if (folder.is_system) {
      return res.redirect(`${base}?error=${encodeURIComponent('Нельзя удалить системную папку')}`);
    }
    await attachments.deleteSubjectFolder(folderId);
    await audit(req, 'subject.folder.delete', 'subject', req.subject.id, { folder_id: folderId });
    return res.redirect(`${base}?deleted=1`);
  })
);

router.post(
  '/subjects/:subjectId/documents/folders/:folderId/rename',
  checkTeacher, loadSubjectAsTeacher,
  handler(async (req, res) => {
    const folderId = parseIdOr404(req, res, 'folderId');
    if (!folderId) return;
    const folder = await attachments.getSubjectFolder(folderId);
    if (!folder) return notFound(res, 'Папка не найдена.');
    if (Number(folder.subject_id) !== Number(req.subject.id)) {
      return forbid(res, 'Папка не принадлежит этому предмету.');
    }
    const base = `/subjects/${req.subject.id}/documents`;
    if (folder.is_system) {
      return res.redirect(`${base}?error=${encodeURIComponent('Нельзя переименовать системную папку')}`);
    }
    const newName = pickStr(req.body.new_name, 100);
    if (!newName) return res.redirect(`${base}?error=${encodeURIComponent('Имя папки не указано')}`);
    try {
      await attachments.renameSubjectFolder(folderId, newName);
      await audit(req, 'subject.folder.rename', 'subject', req.subject.id, {
        folder_id: folderId, old_name: folder.name, new_name: newName,
      });
    } catch (e) {
      return res.redirect(`${base}?error=${encodeURIComponent(e.message)}`);
    }
    return res.redirect(base);
  })
);

router.get(
  '/subjects/:subjectId/documents/:fileId/download',
  checkTeacher, loadSubjectAsTeacher,
  handler(async (req, res, next) => {
    const fileId = parseIdOr404(req, res, 'fileId');
    if (!fileId) return;
    const attachment = await attachments.getAttachment(fileId);
    if (!attachment) return notFound(res, 'Файл не найден.');
    if (!ownsAttachment(attachment, req.subject.id)) {
      return forbid(res, 'Файл не принадлежит этому предмету.');
    }
    let absPath;
    try { absPath = safeJoin(config.STORAGE_DIR, attachment.stored_name); }
    catch { return notFound(res, 'Файл не найден.'); }
    return res.download(absPath, attachment.filename, (err) => {
      if (!err) return;
      if (res.headersSent) return res.destroy();
      if (err.code === 'ENOENT' || err.code === 'EACCES') {
        console.error('[subject-documents] download:', err.code);
        return notFound(res, 'Файл не найден на диске.');
      }
      return next(err);
    });
  })
);

module.exports = router;