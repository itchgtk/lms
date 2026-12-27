/**
 * @file Личные файлы преподавателя: папки, загрузка, удаление, перемещение, скачивание.
 * @module routes/teacher/my-files
 */
'use strict';
const express = require('express');
const fs = require('node:fs');
const router = express.Router();
const db = require('../../database');
const config = require('../../config');
const filesPolicy = require('../../config/files');
const { checkTeacher } = require('../shared/authz');
const {
  handler, parseIdOr404, notFound, forbid, audit, friendlyFileError,
} = require('../shared/handlers');
const { pickStr } = require('../shared/form');
const { teacherUpload } = require('../../utils/storage');
const { fixFilename, safeJoin, flashQuery } = require('../../utils/helpers');

const DEFAULT_FOLDER_NAME = 'По умолчанию';
const BASE = '/teacher/my-files';

async function myFilesLocals(req, extra = {}) {
  const tid = req.session.teacherId;
  const [folders, files] = await Promise.all([
    db.query('SELECT id, name, is_system, parent_id FROM folders WHERE user_id = $1 ORDER BY is_system DESC, name', [tid]).then((r) => r.rows),
    db.query(`SELECT id, original_name AS filename, size_bytes AS filesize, storage_key AS stored_name,
                     folder_id, mime_type, created_at
              FROM files WHERE user_id = $1 ORDER BY created_at DESC, id DESC`, [tid]).then((r) => r.rows),
  ]);
  return {
    title: 'Мои файлы',
    folders,
    files,
    error: null,
    query: flashQuery(req),
    uploadLimits: {
      maxSizeMb: filesPolicy.MAX_FILE_SIZE_MB,
      maxFiles: filesPolicy.MAX_FILES_PER_UPLOAD,
      extensions: filesPolicy.UPLOAD_EXTENSIONS,
    },
    ...extra,
  };
}

/**
 * Папка назначения: 'default'/пусто → «По умолчанию», иначе — своя папка.
 * Чужой или несуществующий id не принимаем (IDOR).
 * @returns {Promise<number|null>}
 */
async function resolveFolderId(teacherId, raw) {
  const value = String(raw ?? '').trim();
  if (value && value !== 'default') {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id < 1) return null;
    const folder = (await db.query('SELECT id FROM folders WHERE id = $1 AND user_id = $2', [id, teacherId])).rows[0];
    if (!folder) return null;
    return id;
  }
  await db.query(
    `INSERT INTO folders (user_id, name, is_system) SELECT $1, $2, true
     WHERE NOT EXISTS (SELECT 1 FROM folders WHERE user_id = $1 AND name = $2)`,
    [teacherId, DEFAULT_FOLDER_NAME]
  );
  const df = (await db.query(
    'SELECT id FROM folders WHERE user_id = $1 AND name = $2', [teacherId, DEFAULT_FOLDER_NAME]
  )).rows[0];
  return df ? Number(df.id) : null;
}

function ownsAttachment(att, teacherId) {
  return Number(att.user_id) === Number(teacherId);
}

router.get(
  BASE,
  checkTeacher,
  handler(async (req, res) => {
    await db.query(
      `INSERT INTO folders (user_id, name, is_system) SELECT $1, $2, true
       WHERE NOT EXISTS (SELECT 1 FROM folders WHERE user_id = $1 AND name = $2)`,
      [req.session.teacherId, DEFAULT_FOLDER_NAME]
    );
    return res.render('teacher/my-files', await myFilesLocals(req));
  })
);

router.post(
  BASE,
  checkTeacher,
  handler((req, res, next) => {
    teacherUpload.array('files', filesPolicy.MAX_FILES_PER_UPLOAD)(req, res, async (err) => {
      try {
        if (err) {
          return res.status(400).render('teacher/my-files',
            await myFilesLocals(req, { error: friendlyFileError(err) }));
        }
        if (!req.files || req.files.length === 0) {
          return res.status(400).render('teacher/my-files',
            await myFilesLocals(req, { error: 'Выберите файлы для загрузки.' }));
        }
        const folderId = await resolveFolderId(req.session.teacherId, req.body.folder_id);
        if (!folderId) {
          return res.status(400).render('teacher/my-files',
            await myFilesLocals(req, { error: 'Папка не найдена или недоступна.' }));
        }
        const uploaded = [];
        for (const file of req.files) {
          const storedName = req.files.length === 1
            ? (req._storageRelativePath || file.filename)
            : file.filename;
          const name = fixFilename(file.originalname);
          await db.query(
            `INSERT INTO files (user_id, folder_id, storage_key, original_name, size_bytes, mime_type, uploaded_by)
             VALUES ($1, $2, $3, $4, $5, $6, $1)`,
            [req.session.teacherId, folderId, storedName, name, file.size, file.mimetype || 'application/octet-stream']
          );
          uploaded.push(name);
        }
        await audit(req, 'teacher.files.upload', 'teacher', req.session.teacherId, {
          count: uploaded.length, files: uploaded,
        });
        return res.redirect(`${BASE}?uploaded=${uploaded.length}`);
      } catch (e) { return next(e); }
    });
  })
);

router.post(
  `${BASE}/:fileId/delete`,
  checkTeacher,
  handler(async (req, res) => {
    const fileId = parseIdOr404(req, res, 'fileId');
    if (!fileId) return;
    const attachment = (await db.query(
      `SELECT id, user_id, original_name AS filename, storage_key AS stored_name, folder_id
       FROM files WHERE id = $1`, [fileId]
    )).rows[0];
    if (!attachment) return notFound(res, 'Файл не найден.');
    if (!ownsAttachment(attachment, req.session.teacherId)) {
      return forbid(res, 'Файл не принадлежит вам.');
    }
    await db.query('DELETE FROM files WHERE id = $1 AND user_id = $2', [fileId, req.session.teacherId]);
    try { await fs.promises.unlink(safeJoin(config.STORAGE_DIR, attachment.stored_name)); }
    catch (e) { if (e.code !== 'ENOENT') console.error('[teacher/my-files] delete:', e.code || e.message); }
    await audit(req, 'teacher.file.delete', 'teacher', req.session.teacherId, {
      file_id: fileId, filename: attachment.filename,
    });
    return res.redirect(`${BASE}?deleted=1`);
  })
);

router.post(
  `${BASE}/folders`,
  checkTeacher,
  handler(async (req, res) => {
    const name = pickStr(req.body.name, 100);
    if (!name) return res.redirect(`${BASE}?error=${encodeURIComponent('Имя папки не указано')}`);
    try {
      await db.query('INSERT INTO folders (user_id, name) VALUES ($1, $2)', [req.session.teacherId, name]);
      await audit(req, 'teacher.folder.create', 'teacher', req.session.teacherId, { folder_name: name });
    } catch (e) {
      return res.redirect(`${BASE}?error=${encodeURIComponent(e.message)}`);
    }
    return res.redirect(BASE);
  })
);

router.post(
  `${BASE}/folders/:folderId/delete`,
  checkTeacher,
  handler(async (req, res) => {
    const folderId = parseIdOr404(req, res, 'folderId');
    if (!folderId) return;
    const folder = (await db.query(
      'SELECT id, user_id, name, is_system FROM folders WHERE id = $1', [folderId]
    )).rows[0];
    if (!folder) return notFound(res, 'Папка не найдена.');
    if (Number(folder.user_id) !== Number(req.session.teacherId)) {
      return forbid(res, 'Папка не принадлежит вам.');
    }
    if (folder.is_system) {
      return res.redirect(`${BASE}?error=${encodeURIComponent('Нельзя удалить системную папку')}`);
    }
    await db.query('DELETE FROM folders WHERE id = $1 AND user_id = $2', [folderId, req.session.teacherId]);
    await audit(req, 'teacher.folder.delete', 'teacher', req.session.teacherId, { folder_id: folderId });
    return res.redirect(`${BASE}?deleted=1`);
  })
);

router.post(
  `${BASE}/:fileId/move`,
  checkTeacher,
  handler(async (req, res) => {
    const fileId = parseIdOr404(req, res, 'fileId');
    if (!fileId) return;
    const attachment = (await db.query(
      `SELECT id, user_id, original_name AS filename, storage_key AS stored_name, folder_id
       FROM files WHERE id = $1`, [fileId]
    )).rows[0];
    if (!attachment) return notFound(res, 'Файл не найден.');
    if (!ownsAttachment(attachment, req.session.teacherId)) {
      return forbid(res, 'Файл не принадлежит вам.');
    }
    const folderId = await resolveFolderId(req.session.teacherId, req.body.folder_id);
    if (!folderId) return notFound(res, 'Папка не найдена или недоступна.');
    await db.query('UPDATE files SET folder_id = $1 WHERE id = $2 AND user_id = $3',
      [folderId, fileId, req.session.teacherId]);
    await audit(req, 'teacher.file.move', 'teacher', req.session.teacherId, {
      file_id: fileId, folder_id: folderId,
    });
    return res.redirect(BASE);
  })
);

router.post(
  `${BASE}/folders/:folderId/rename`,
  checkTeacher,
  handler(async (req, res) => {
    const folderId = parseIdOr404(req, res, 'folderId');
    if (!folderId) return;
    const folder = (await db.query(
      'SELECT id, user_id, name, is_system FROM folders WHERE id = $1', [folderId]
    )).rows[0];
    if (!folder) return notFound(res, 'Папка не найдена.');
    if (Number(folder.user_id) !== Number(req.session.teacherId)) {
      return forbid(res, 'Папка не принадлежит вам.');
    }
    if (folder.is_system) {
      return res.redirect(`${BASE}?error=${encodeURIComponent('Нельзя переименовать системную папку')}`);
    }
    const newName = pickStr(req.body.new_name, 100);
    if (!newName) return res.redirect(`${BASE}?error=${encodeURIComponent('Имя папки не указано')}`);
    try {
      await db.query('UPDATE folders SET name = $1 WHERE id = $2 AND user_id = $3',
        [newName, folderId, req.session.teacherId]);
      await audit(req, 'teacher.folder.rename', 'teacher', req.session.teacherId, {
        folder_id: folderId, old_name: folder.name, new_name: newName,
      });
    } catch (e) {
      return res.redirect(`${BASE}?error=${encodeURIComponent(e.message)}`);
    }
    return res.redirect(BASE);
  })
);

router.get(
  `${BASE}/:fileId/download`,
  checkTeacher,
  handler(async (req, res, next) => {
    const fileId = parseIdOr404(req, res, 'fileId');
    if (!fileId) return;
    const attachment = (await db.query(
      `SELECT id, user_id, original_name AS filename, storage_key AS stored_name, folder_id
       FROM files WHERE id = $1`, [fileId]
    )).rows[0];
    if (!attachment) return notFound(res, 'Файл не найден.');
    if (!ownsAttachment(attachment, req.session.teacherId)) {
      return forbid(res, 'Файл не принадлежит вам.');
    }
    let absPath;
    try { absPath = safeJoin(config.STORAGE_DIR, attachment.stored_name); }
    catch { return notFound(res, 'Файл не найден.'); }
    return res.download(absPath, attachment.filename, (err) => {
      if (!err) return;
      if (res.headersSent) return res.destroy();
      // Файл мог удалить/переместить внешний антивирус.
      if (err.code === 'ENOENT' || err.code === 'EACCES') {
        console.error('[teacher/my-files] download:', err.code);
        return notFound(res, 'Файл не найден на диске.');
      }
      return next(err);
    });
  })
);

module.exports = router;