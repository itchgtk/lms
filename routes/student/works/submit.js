/**
 * @file Отправка работы.
 * @module routes/student/works/submit
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const router = express.Router();
const db = require('../../../database');
const filesPolicy = require('../../../config/files');
const config = require('../../../config');
const { submitRateLimit } = require('../../../middleware/rateLimit');
const { fixFilename, safeJoin } = require('../../../utils/helpers');
const { workMultiUpload } = require('../../../utils/storage');
const { invalidateSessionCounters } = require('../../../utils/system/session-counters');
const { nowSql } = require('../../../utils/data/dates');
const { checkStudent } = require('../../shared/authz');
const {
  handler, renderErr, uploadWithFallback, readonlyForbid, friendlyFileError,
} = require('../../shared/handlers');
const { loadStudentRow } = require('../../../services/loaders');
const { toArray } = require('./helpers');
const loadFormLocals = require('./load-form-locals');

const MAX_FILENAME_LEN = 255;

/** Удаляем только что загруженные файлы при отказе; ENOENT — норма. */
function cleanupFiles(files) {
  for (const f of files || []) {
    if (!f.path) continue;
    fs.promises.unlink(f.path).catch((e) => {
      if (e.code !== 'ENOENT') console.error('[submit] cleanup:', e.code || e.message);
    });
  }
}

/** Удаляем файл работы из хранилища (после коммита). */
async function unlinkStored(storedName) {
  try {
    await fs.promises.unlink(safeJoin(config.UPLOAD_DIR, storedName));
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[submit] unlink:', e.code || e.message);
  }
}

/**
 * Ошибка валидации с возвратом формы.
 * loadFormLocals может вернуть null (задание стало недоступно) — тогда 404.
 */
async function renderFormError(req, res, teacherId, assignmentId, error, status = 400) {
  const locals = await loadFormLocals(req.me, teacherId, assignmentId);
  if (!locals) {
    return res.status(404).render('common/error', {
      title: 'Не найдено', message: 'Задание не найдено.',
    });
  }
  return renderErr(res, 'student/content/assignment-submit', locals, error, status);
}

/** Ошибка multer: показываем форму с понятным сообщением, файлы уже удалены. */
async function renderSubmitUploadError(req, res, err) {
  cleanupFiles(req.files);
  const teacherId = Number(req.params.teacherId);
  const assignmentId = Number(req.params.assignmentId);
  if (!Number.isSafeInteger(teacherId) || teacherId < 1
    || !Number.isSafeInteger(assignmentId) || assignmentId < 1) {
    return res.status(404).render('common/error', {
      title: 'Не найдено', message: 'Задание не найдено.',
    });
  }
  return renderFormError(req, res, teacherId, assignmentId, friendlyFileError(err));
}

/** Ссылка на работу: только http(s) и разбираемый URL. */
function parseExternalUrl(raw) {
  const s = String(raw || '').trim().slice(0, 1000);
  if (!s) return { url: null };
  if (!/^https?:\/\//i.test(s)) {
    return { error: 'Ссылка должна начинаться с http:// или https://.' };
  }
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return { error: 'Ссылка должна начинаться с http:// или https://.' };
    }
  } catch {
    return { error: 'Некорректная ссылка.' };
  }
  return { url: s };
}

router.post(
  '/t/:subjectId/assignments/:assignmentId/submit',
  checkStudent, loadStudentRow,
  submitRateLimit('submit'),
  uploadWithFallback(
    workMultiUpload.array('work', filesPolicy.MAX_FILES_PER_UPLOAD),
    (err, req, res, next) => {
      renderSubmitUploadError(req, res, err).catch(next);
    }
  ),
  handler(async (req, res) => {
    const files = req.files || [];
    const cleanup = () => cleanupFiles(files);
    const subjectId = Number(req.params.subjectId);
    const assignmentId = Number(req.params.assignmentId);
    if (!Number.isSafeInteger(subjectId) || subjectId < 1
      || !Number.isSafeInteger(assignmentId) || assignmentId < 1) {
      cleanup();
      return res.status(404).render('common/error', {
        title: 'Не найдено', message: 'Задание не найдено.',
      });
    }
    const me = req.me;
    const fail = async (error, status = 400) => {
      cleanup();
      return renderFormError(req, res, teacherId, assignmentId, error, status);
    };

    const assignment = (await db.query(
      `SELECT a.*, s.status AS subject_status, u.status AS teacher_status
       FROM assignments a
       JOIN subjects s ON s.id = a.subject_id
       JOIN users u ON u.id = s.created_by
       WHERE a.id = $1 AND s.id = $2 AND a.deleted_at IS NULL
         AND s.deleted_at IS NULL AND u.deleted_at IS NULL`,
      [assignmentId, subjectId]
    )).rows[0];
    if (!assignment) {
      cleanup();
      return res.status(404).render('common/error', {
        title: 'Не найдено', message: 'Задание не найдено.',
      });
    }

    // Студент должен быть в активной паре teacher_groups.
    const context = (await db.query(
      `SELECT s.group_id
       FROM students s
       WHERE s.user_id = $1
         AND s.group_id = (
           SELECT tg.group_id FROM teacher_groups tg
           WHERE tg.subject_id = $2
           ORDER BY tg.id DESC LIMIT 1
         )`, [me.id, assignment.subject_id]
    )).rows[0];
    const activePair = !!context;
    if (!activePair) {
      cleanup();
      return readonlyForbid(res, 'Задание');
    }

    // Тема-обёртка: available_from должен уже наступить.
    const topicGate = (await db.query(
      'SELECT available_from FROM topics WHERE assignment_id = $1 AND deleted_at IS NULL LIMIT 1',
      [assignmentId]
    )).rows[0];
    if (topicGate && topicGate.available_from && topicGate.available_from > nowSql()) {
      cleanup();
      return readonlyForbid(res, 'Задание');
    }

    if (me.group_status !== 'active'
      || assignment.status !== 'active'
      || assignment.subject_status !== 'active'
      || assignment.teacher_status !== 'active') {
      cleanup();
      return readonlyForbid(res, 'Задание');
    }

    const parsedUrl = parseExternalUrl(req.body.external_url);
    if (parsedUrl.error) return fail(parsedUrl.error);
    const externalUrl = parsedUrl.url;
    const hasFiles = files.length > 0;
    const hasUrl = !!externalUrl;
    const comment = String(req.body.comment || '').trim().slice(0, 2000);
    const removeFileIds = toArray(req.body.remove_file_ids)
      .map(Number)
      .filter((n) => Number.isSafeInteger(n) && n > 0);

    const existing = (await db.query(
      `SELECT * FROM submissions
       WHERE assignment_id = $1 AND student_id = $2 AND deleted_at IS NULL
       ORDER BY uploaded_at DESC, id DESC LIMIT 1`,
      [assignmentId, me.id]
    )).rows[0];

    if (existing) {
      if (existing.status === 'accepted') {
        return fail('Работа по этому заданию уже принята. Сдача новой версии невозможна.', 409);
      }
      const oldFiles = (await db.query(
        `SELECT f.id, f.storage_key AS stored_name, f.original_name AS filename, f.size_bytes AS filesize
         FROM submission_files sf JOIN files f ON f.id = sf.file_id WHERE sf.submission_id = $1`,
        [existing.id]
      )).rows;
      const filesToRemove = oldFiles.filter((f) => removeFileIds.includes(f.id));
      const filesToKeep = oldFiles.filter((f) => !removeFileIds.includes(f.id));
      const filesAfterCount = filesToKeep.length + files.length;
      if (filesAfterCount === 0 && !hasUrl) {
        return fail('Нечего сохранять: должен остаться хотя бы один файл или ссылка.');
      }
      // Лимит считается по итоговому набору, а не только по новой загрузке.
      if (filesAfterCount > filesPolicy.MAX_FILES_PER_UPLOAD) {
        return fail(`Превышено максимальное количество файлов (${filesPolicy.MAX_FILES_PER_UPLOAD}).`);
      }

      const removedStored = [];
      try {
        await db.transaction(async (client) => {
          for (const f of filesToRemove) {
            removedStored.push(f.stored_name);
            await client.query('DELETE FROM submission_files WHERE submission_id = $1 AND file_id = $2', [existing.id, f.id]);
            await client.query('DELETE FROM files WHERE id = $1 AND user_id = $2', [f.id, me.id]);
          }
          for (let i = 0; i < files.length; i++) {
            const fileRow = await client.query(
              `INSERT INTO files (user_id, storage_key, original_name, size_bytes, mime_type, uploaded_by)
               VALUES ($1, $2, $3, $4, $5, $1) RETURNING id`,
              [me.id, req.storedNames[i], path.basename(fixFilename(files[i].originalname)).slice(0, MAX_FILENAME_LEN),
                files[i].size, files[i].mimetype || 'application/octet-stream']
            );
            await client.query('INSERT INTO submission_files (submission_id, file_id) VALUES ($1, $2)',
              [existing.id, fileRow.rows[0].id]);
          }
          // ai_flag / ai_flag_read_by_student — INTEGER: только 0/1.
          await client.query(
            `UPDATE submissions
             SET topic = $1, external_url = $2, comment = $3, status = 'pending',
                 uploaded_at = CURRENT_TIMESTAMP, ai_flag = false
             WHERE id = $4`,
            [assignment.title, externalUrl, comment || null, existing.id]
          );
          await client.query('DELETE FROM submission_status_reads WHERE submission_id = $1', [existing.id]);

          const parts = ['Загружена новая версия работы.'];
          if (hasFiles) parts.push(`Добавлено файлов: ${files.length}.`);
          if (filesToRemove.length > 0) parts.push(`Удалено файлов: ${filesToRemove.length}.`);
          if (hasUrl) parts.push(`Ссылка: ${externalUrl}.`);
          else if (existing.external_url) parts.push('Ссылка удалена.');
          let msg = parts.join(' ');
          if (comment) msg += `\n\n${comment}`;
          let conversation = (await client.query(
            `SELECT id FROM conversations WHERE kind = 'submission' AND submission_id = $1`, [existing.id]
          )).rows[0];
          if (!conversation) {
            conversation = (await client.query(
              `INSERT INTO conversations (kind, submission_id) VALUES ('submission', $1) RETURNING id`,
              [existing.id]
            )).rows[0];
          }
          await client.query(
            `INSERT INTO messages (conversation_id, author_id, author_name_snapshot, text)
             VALUES ($1, $2, $3, $4)`,
            [conversation.id, req.session.studentId, req.session.studentName || '???????', msg]
          );
        });
      } catch (e) {
        cleanup();
        throw e;
      }
      // Файлы удаляем с диска только после успешного коммита.
      for (const name of removedStored) await unlinkStored(name);
      invalidateSessionCounters(req.session);
      return res.redirect(`/t/${subjectId}/works/${existing.id}?replaced=1`);
    }

    if (!hasFiles && !hasUrl) {
      return fail('Приложите файл или укажите ссылку.');
    }

    let submissionId;
    try {
      submissionId = await db.transaction(async (client) => {
        const r = await client.query(
          `INSERT INTO submissions
             (assignment_id, student_id, attempt_number, topic, comment, external_url)
           VALUES ($1, $2,
             (SELECT COALESCE(MAX(attempt_number), 0) + 1 FROM submissions
              WHERE assignment_id = $1 AND student_id = $2), $3, $4, $5)
           RETURNING id`,
          [assignmentId, me.id, assignment.title,
            comment || null, externalUrl]
        );
        const sid = Number(r.rows[0].id);
        for (let i = 0; i < files.length; i++) {
          const fileRow = await client.query(
            `INSERT INTO files (user_id, storage_key, original_name, size_bytes, mime_type, uploaded_by)
             VALUES ($1, $2, $3, $4, $5, $1) RETURNING id`,
            [me.id, req.storedNames[i], path.basename(fixFilename(files[i].originalname)).slice(0, MAX_FILENAME_LEN),
              files[i].size, files[i].mimetype || 'application/octet-stream']
          );
          await client.query('INSERT INTO submission_files (submission_id, file_id) VALUES ($1, $2)',
            [sid, fileRow.rows[0].id]);
        }
        return sid;
      });
    } catch (txErr) {
      cleanup();
      throw txErr;
    }
    invalidateSessionCounters(req.session);
    return res.redirect(`/t/${subjectId}/assignments/${assignmentId}?uploaded=1`);
  })
);

module.exports = router;