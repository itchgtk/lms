/**
 * @file Личные файлы студента: папки, загрузка, удаление, перемещение, скачивание.
 * @module routes/student/my-files
 */
'use strict';
const express = require('express');
const fs = require('node:fs');
const router = express.Router();
const db = require('../../database');
const config = require('../../config');
const filesPolicy = require('../../config/files');
const { checkStudent } = require('../shared/authz');
const {
  handler, renderWith, parseIdOr404, notFound, forbid, audit, friendlyFileError,
} = require('../shared/handlers');
const { pickStr } = require('../shared/form');
const { studentUpload } = require('../../utils/storage');
const { fixFilename, safeJoin, flashQuery } = require('../../utils/helpers');

const DEFAULT_FOLDER_NAME = 'По умолчанию';

/** Единый набор locals для страницы (раньше был скопирован трижды). */
async function myFilesLocals(req, extra = {}) {
  const studentId = req.session.studentId;
  const [folders, files] = await Promise.all([
    db.query('SELECT id, name, is_system, parent_id FROM folders WHERE user_id = $1 ORDER BY is_system DESC, name', [studentId]).then((r) => r.rows),
    db.query(`SELECT id, original_name AS filename, size_bytes AS filesize, storage_key AS stored_name,
                     folder_id, mime_type, created_at
              FROM files WHERE user_id = $1 ORDER BY created_at DESC, id DESC`, [studentId]).then((r) => r.rows),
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
async function resolveFolderId(studentId, raw) {
  const value = String(raw ?? '').trim();
  if (value && value !== 'default') {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id < 1) return null;
    const folder = (await db.query('SELECT id FROM folders WHERE id = $1 AND user_id = $2', [id, studentId])).rows[0];
    if (!folder) return null;
    return id;
  }
  await db.query(
    `INSERT INTO folders (user_id, name, is_system)
     SELECT $1, $2, true WHERE NOT EXISTS
       (SELECT 1 FROM folders WHERE user_id = $1 AND name = $2)`, [studentId, DEFAULT_FOLDER_NAME]
  );
  const df = (await db.query(
    'SELECT id FROM folders WHERE user_id = $1 AND name = $2', [studentId, DEFAULT_FOLDER_NAME]
  )).rows[0];
  return df ? Number(df.id) : null;
}

/** Владелец файла — текущий студент. */
function ownsAttachment(att, studentId) {
  return Number(att.user_id) === Number(studentId);
}

/* ═══════════════════════════════════════════════════════════
   СПИСОК ФАЙЛОВ С ПАПКАМИ
   ═══════════════════════════════════════════════════════════ */
router.get(
  '/my-files',
  checkStudent,
  handler(async (req, res) => {
    await db.query(
      `INSERT INTO folders (user_id, name, is_system) SELECT $1, $2, true
       WHERE NOT EXISTS (SELECT 1 FROM folders WHERE user_id = $1 AND name = $2)`,
      [req.session.studentId, DEFAULT_FOLDER_NAME]
    );
    return renderWith(res, 'student/my-files', await myFilesLocals(req));
  })
);

/* ═══════════════════════════════════════════════════════════
   ЗАГРУЗКА ФАЙЛА (в «Файлы» по умолчанию)
   ═══════════════════════════════════════════════════════════ */
router.post(
  '/my-files',
  checkStudent,
  (req, res, next) => {
    studentUpload.array('files', filesPolicy.MAX_FILES_PER_UPLOAD)(req, res, async (err) => {
      try {
        if (err) {
          return res.status(400).render('student/my-files',
            await myFilesLocals(req, { error: friendlyFileError(err) }));
        }
        if (!req.files || req.files.length === 0) {
          return res.status(400).render('student/my-files',
            await myFilesLocals(req, { error: 'Выберите файлы для загрузки.' }));
        }
        const folderId = await resolveFolderId(req.session.studentId, req.body.folder_id);
        if (!folderId) {
          return res.status(400).render('student/my-files',
            await myFilesLocals(req, { error: 'Папка не найдена или недоступна.' }));
        }
        const uploaded = [];
        for (const file of req.files) {
          // _storageRelativePath один на запрос — для нескольких файлов
          // брать его нельзя, иначе все вложения укажут на один файл.
          const storedName = req.files.length === 1
            ? (req._storageRelativePath || file.filename)
            : file.filename;
          const name = fixFilename(file.originalname);
          await db.query(
            `INSERT INTO files (user_id, folder_id, storage_key, original_name, size_bytes, mime_type, uploaded_by)
             VALUES ($1, $2, $3, $4, $5, $6, $1)`,
            [req.session.studentId, folderId, storedName, name, file.size, file.mimetype || 'application/octet-stream']
          );
          uploaded.push(name);
        }
        await audit(req, 'student.files.upload', 'student', req.session.studentId, {
          count: uploaded.length,
          files: uploaded,
        });
        return res.redirect('/my-files?uploaded=' + uploaded.length);
      } catch (e) {
        return next(e);
      }
    });
  }
);

/* ═══════════════════════════════════════════════════════════
   УДАЛЕНИЕ ФАЙЛА
   ═══════════════════════════════════════════════════════════ */
router.post(
  '/my-files/:fileId/delete',
  checkStudent,
  handler(async (req, res) => {
    const fileId = parseIdOr404(req, res, 'fileId');
    if (!fileId) return;
    const attachment = (await db.query(
      `SELECT id, user_id, original_name AS filename, storage_key AS stored_name, folder_id
       FROM files WHERE id = $1`, [fileId]
    )).rows[0];
    if (!attachment) return notFound(res, 'Файл не найден.');
    if (!ownsAttachment(attachment, req.session.studentId)) {
      return forbid(res, 'Файл не принадлежит вам.');
    }
    await db.query('DELETE FROM files WHERE id = $1 AND user_id = $2', [fileId, req.session.studentId]);
    try { await fs.promises.unlink(safeJoin(config.STORAGE_DIR, attachment.stored_name)); }
    catch (e) { if (e.code !== 'ENOENT') console.error('[my-files] delete:', e.code || e.message); }
    await audit(req, 'student.file.delete', 'student', req.session.studentId, {
      file_id: fileId, filename: attachment.filename,
    });
    return res.redirect('/my-files?deleted=1');
  })
);

/* ═══════════════════════════════════════════════════════════
   СОЗДАНИЕ ПАПКИ
   ═══════════════════════════════════════════════════════════ */
router.post(
  '/my-files/folders',
  checkStudent,
  handler(async (req, res) => {
    const name = pickStr(req.body.name, 100);
    if (!name) {
      return res.redirect('/my-files?error=' + encodeURIComponent('Имя папки не указано'));
    }
    try {
      await db.query('INSERT INTO folders (user_id, name) VALUES ($1, $2)', [req.session.studentId, name]);
      await audit(req, 'student.folder.create', 'student', req.session.studentId, { folder_name: name });
    } catch (e) {
      return res.redirect('/my-files?error=' + encodeURIComponent(e.message));
    }
    return res.redirect('/my-files');
  })
);

/* ═══════════════════════════════════════════════════════════
   УДАЛЕНИЕ ПАПКИ (только папку, файлы остаются)
   ═══════════════════════════════════════════════════════════ */
router.post(
  '/my-files/folders/:folderId/delete',
  checkStudent,
  handler(async (req, res) => {
    const folderId = parseIdOr404(req, res, 'folderId');
    if (!folderId) return;
    const folder = (await db.query(
      'SELECT id, user_id, name, is_system FROM folders WHERE id = $1', [folderId]
    )).rows[0];
    if (!folder) return notFound(res, 'Папка не найдена.');
    if (Number(folder.user_id) !== Number(req.session.studentId)) {
      return forbid(res, 'Папка не принадлежит вам.');
    }
    if (folder.is_system) {
      return res.redirect('/my-files?error=' + encodeURIComponent('Нельзя удалить системную папку'));
    }
    await db.query('DELETE FROM folders WHERE id = $1 AND user_id = $2', [folderId, req.session.studentId]);
    await audit(req, 'student.folder.delete', 'student', req.session.studentId, { folder_id: folderId });
    return res.redirect('/my-files?deleted=1');
  })
);

/* ═══════════════════════════════════════════════════════════
   ПЕРЕМЕЩЕНИЕ ФАЙЛА В ПАПКУ
   ═══════════════════════════════════════════════════════════ */
router.post(
  '/my-files/:fileId/move',
  checkStudent,
  handler(async (req, res) => {
    const fileId = parseIdOr404(req, res, 'fileId');
    if (!fileId) return;
    const attachment = (await db.query(
      `SELECT id, user_id, original_name AS filename, storage_key AS stored_name, folder_id
       FROM files WHERE id = $1`, [fileId]
    )).rows[0];
    if (!attachment) return notFound(res, 'Файл не найден.');
    if (!ownsAttachment(attachment, req.session.studentId)) {
      return forbid(res, 'Файл не принадлежит вам.');
    }
    const folderId = await resolveFolderId(req.session.studentId, req.body.folder_id);
    if (!folderId) return notFound(res, 'Папка не найдена или недоступна.');
    await db.query(
      `UPDATE files SET folder_id = $1 WHERE id = $2 AND user_id = $3`,
      [folderId, fileId, req.session.studentId]
    );
    await audit(req, 'student.file.move', 'student', req.session.studentId, {
      file_id: fileId, folder_id: folderId,
    });
    return res.redirect('/my-files');
  })
);

/* ═══════════════════════════════════════════════════════════
   ПЕРЕИМЕНОВАНИЕ ПАПКИ
   ═══════════════════════════════════════════════════════════ */
router.post(
  '/my-files/folders/:folderId/rename',
  checkStudent,
  handler(async (req, res) => {
    const folderId = parseIdOr404(req, res, 'folderId');
    if (!folderId) return;
    const folder = (await db.query(
      'SELECT id, user_id, name, is_system FROM folders WHERE id = $1', [folderId]
    )).rows[0];
    if (!folder) return notFound(res, 'Папка не найдена.');
    if (Number(folder.user_id) !== Number(req.session.studentId)) {
      return forbid(res, 'Папка не принадлежит вам.');
    }
    const newName = pickStr(req.body.new_name, 100);
    if (!newName) {
      return res.redirect('/my-files?error=' + encodeURIComponent('Имя папки не указано'));
    }
    try {
      await db.query('UPDATE folders SET name = $1 WHERE id = $2 AND user_id = $3',
        [newName, folderId, req.session.studentId]);
      await audit(req, 'student.folder.rename', 'student', req.session.studentId, {
        folder_id: folderId, old_name: folder.name, new_name: newName,
      });
    } catch (e) {
      return res.redirect('/my-files?error=' + encodeURIComponent(e.message));
    }
    return res.redirect('/my-files');
  })
);

/* ═══════════════════════════════════════════════════════════
   СКАЧИВАНИЕ ФАЙЛА
   ═══════════════════════════════════════════════════════════ */
router.get(
  '/my-files/:fileId/download',
  checkStudent,
  handler(async (req, res, next) => {
    const fileId = parseIdOr404(req, res, 'fileId');
    if (!fileId) return;
    const attachment = (await db.query(
      `SELECT id, user_id, original_name AS filename, storage_key AS stored_name, folder_id
       FROM files WHERE id = $1`, [fileId]
    )).rows[0];
    if (!attachment) return notFound(res, 'Файл не найден.');
    if (!ownsAttachment(attachment, req.session.studentId)) {
      return forbid(res, 'Файл не принадлежит вам.');
    }
    let absPath;
    try {
      absPath = safeJoin(config.STORAGE_DIR, attachment.stored_name);
    } catch {
      return notFound(res, 'Файл не найден.');
    }
    return res.download(absPath, attachment.filename, (err) => {
      if (!err) return;
      if (res.headersSent) return res.destroy();
      // Файл мог удалить/переместить внешний антивирус.
      if (err.code === 'ENOENT' || err.code === 'EACCES') {
        console.error('[my-files] download:', err.code);
        return notFound(res, 'Файл не найден на диске.');
      }
      return next(err);
    });
  })
);

module.exports = router;