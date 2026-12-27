/**
 * @file Картинки тестов.
 * @module routes/quiz-image
 */
'use strict';
const express = require('express');
const multer = require('multer');
const fs = require('node:fs');
const db = require('../database');
const filesPolicy = require('../config/files');
const { saveQuizImage, getQuizImagePath, STORED_RE } = require('../utils/quiz/quiz-storage');
const { fixFilename } = require('../utils/helpers');
const { isValidImageBuffer } = require('../utils/file/file-signature');
const { nowSql } = require('../utils/data/dates');

const router = express.Router();

/* ═══════════════════════════════════════════════════════════
   Подсистема тестирования — картинки.
   POST /quiz/upload-image
     Multipart, поле image. Только преподаватель (или админ).
     Отвечает JSON: { ok, stored_name, filename, filesize }.
   GET /file/quiz-image/raw/:filename
     Превью для конструктора (до сохранения теста).
     filename = <uuid>.<ext> (без префикса 'quiz/'). Доступ — teacher/admin.
   GET /file/quiz-image/:kind/:id
     Финальный показ. kind ∈ {question, option}.
     Доступ — владелец-преподаватель, админ, либо студент с доступной темой.
   ═══════════════════════════════════════════════════════════ */

function isTeacherOrAdmin(req) {
  return !!(req.session?.teacherId || req.session?.adminId);
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: filesPolicy.QUIZ_IMAGE_MAX_SIZE, files: 1 },
});

/** Inline-ответ картинки: nosniff + sandbox, MIME из центральной таблицы. */
function sendImage(res, abs, name) {
  res.set('Cache-Control', 'private, max-age=300');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Security-Policy', 'sandbox');
  res.set('Content-Type', filesPolicy.getMimeType(name));
  return res.sendFile(abs, (err) => {
    if (!err) return;
    if (res.headersSent) return res.destroy();
    if (err.code === 'ENOENT' || err.code === 'EACCES') return res.status(404).end();
    console.error('[quiz-image] sendFile:', err.code || err.message);
    return res.status(500).end();
  });
}

// ─── POST /quiz/upload-image ───
router.post('/quiz/upload-image', (req, res) => {
  if (!isTeacherOrAdmin(req)) {
    return res.status(401).json({ ok: false, error: 'Требуется вход преподавателя' });
  }
  upload.single('image')(req, res, (err) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          ok: false, error: `Файл больше ${filesPolicy.QUIZ_IMAGE_MAX_MB} МБ`,
        });
      }
      if (!(err instanceof multer.MulterError)) console.error('[quiz-image] multer:', err);
      return res.status(400).json({ ok: false, error: err.message || 'Ошибка загрузки' });
    }
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ ok: false, error: 'Файл не передан' });
    }
    // Расширение — по белому списку, MIME вычисляем на сервере,
    // содержимое сверяем с сигнатурой (mimetype клиента не используем).
    const ext = filesPolicy.extOf(req.file.originalname);
    if (!filesPolicy.QUIZ_IMAGE_EXTENSIONS.includes(ext)) {
      return res.status(400).json({
        ok: false,
        error: 'Разрешены только ' + filesPolicy.formatExtList(filesPolicy.QUIZ_IMAGE_EXTENSIONS),
      });
    }
    const mime = filesPolicy.getMimeType(req.file.originalname);
    if (!isValidImageBuffer(req.file.buffer, mime)) {
      return res.status(400).json({
        ok: false, error: 'Содержимое не соответствует формату изображения',
      });
    }
    const result = saveQuizImage(req.file.buffer, fixFilename(req.file.originalname));
    if (!result.ok) {
      return res.status(400).json({ ok: false, error: result.error });
    }
    return res.json({
      ok: true,
      stored_name: result.stored_name,
      filename: result.filename,
      filesize: result.filesize,
    });
  });
});

// ─── GET /file/quiz-image/raw/:filename ───
router.get('/file/quiz-image/raw/:filename', (req, res) => {
  if (!isTeacherOrAdmin(req)) return res.status(403).end();
  const name = String(req.params.filename || '');
  const storedName = `quiz/${name}`;
  if (!STORED_RE.test(storedName)) return res.status(404).end();
  const abs = getQuizImagePath(storedName);
  if (!abs || !fs.existsSync(abs)) return res.status(404).end();
  return sendImage(res, abs, name);
});

// ─── GET /file/quiz-image/:kind/:id ───
router.get('/file/quiz-image/:kind/:id', async (req, res, next) => {
  try {
    const kind = String(req.params.kind || '');
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).end();
    if (kind !== 'question' && kind !== 'option') return res.status(400).end();
    const info = kind === 'question'
      ? await loadQuestionImageInfo(id)
      : await loadOptionImageInfo(id);
    if (!info || !info.image_stored_name) return res.status(404).end();
    if (!await canView(req, info)) return res.status(403).end();
    const abs = getQuizImagePath(info.image_stored_name);
    if (!abs || !fs.existsSync(abs)) return res.status(404).end();
    return sendImage(res, abs, info.image_stored_name);
  } catch (e) { return next(e); }
});

// ─── Хелперы ───
async function loadQuestionImageInfo(questionId) {
  return (await db.query(
    `SELECT image.storage_key AS image_stored_name, qq.quiz_id,
            t.id AS topic_id,t.status AS topic_status,t.deleted_at AS topic_deleted_at,
            t.available_from,s.id AS subject_id,s.status AS subject_status,
            s.deleted_at AS subject_deleted_at
     FROM quiz_questions qq
     LEFT JOIN LATERAL (
       SELECT f.storage_key FROM quiz_question_files qf JOIN files f ON f.id=qf.file_id
       WHERE qf.question_id=qq.id ORDER BY qf.position,f.id LIMIT 1
     ) image ON true
     LEFT JOIN topics t ON t.quiz_id=qq.quiz_id AND t.deleted_at IS NULL
     LEFT JOIN subjects s ON s.id=t.subject_id
     WHERE qq.id=$1 ORDER BY t.position,t.id LIMIT 1`, [questionId]
  )).rows[0];
}

async function loadOptionImageInfo(optionId) {
  return (await db.query(
    `SELECT image.storage_key AS image_stored_name,qq.quiz_id,
            t.id AS topic_id,t.status AS topic_status,t.deleted_at AS topic_deleted_at,
            t.available_from,s.id AS subject_id,s.status AS subject_status,
            s.deleted_at AS subject_deleted_at
     FROM quiz_options qo JOIN quiz_questions qq ON qq.id=qo.question_id
     LEFT JOIN LATERAL (
       SELECT f.storage_key FROM quiz_option_files qf JOIN files f ON f.id=qf.file_id
       WHERE qf.option_id=qo.id ORDER BY qf.position,f.id LIMIT 1
     ) image ON true
     LEFT JOIN topics t ON t.quiz_id=qq.quiz_id AND t.deleted_at IS NULL
     LEFT JOIN subjects s ON s.id=t.subject_id
     WHERE qo.id=$1 ORDER BY t.position,t.id LIMIT 1`, [optionId]
  )).rows[0];
}

async function canView(req, info) {
  if (req.session?.adminId) return true;
  if (req.session?.teacherId && info.subject_id) {
    const teachesSubject = (await db.query(
      `SELECT 1 FROM teacher_groups WHERE subject_id=$1 AND teacher_id=$2 LIMIT 1`,
      [info.subject_id, req.session.teacherId]
    )).rows[0];
    if (teachesSubject) return true;
  }
  if (req.session?.studentId) {
    // Неодобренный студент не должен видеть контент квиза.
    const student = (await db.query(
      `SELECT s.application_status,u.status,u.must_change_password
       FROM users u JOIN students s ON s.user_id=u.id
       WHERE u.id=$1 AND u.role='student' AND u.deleted_at IS NULL`,
      [req.session.studentId]
    )).rows[0];
    if (!student) return false;
    if (student.application_status !== 'approved' || student.status !== 'active') return false;
    if (Number(student.must_change_password) === 1) return false;
    if (!info.topic_id || info.topic_deleted_at) return false;
    if (info.subject_deleted_at || info.subject_status !== 'active') return false;
    if (info.topic_status !== 'published' && info.topic_status !== 'finished') return false;
    // available_from — до даты скрыт.
    if (info.available_from && String(info.available_from) > nowSql()) return false;
    const ok = (await db.query(
      `SELECT 1
       FROM students s
       JOIN teacher_groups tg ON tg.group_id = s.group_id AND tg.subject_id = $2
       JOIN groups g ON g.id = s.group_id AND g.deleted_at IS NULL AND g.status = 'active'
       WHERE s.user_id = $1
       LIMIT 1`,
      [req.session.studentId, info.subject_id]
    )).rows[0];
    return !!ok;
  }
  return false;
}

module.exports = router;