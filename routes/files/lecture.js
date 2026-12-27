/**
 * @file Лекционные изображения.
 * @module routes/files/lecture
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const db = require('../../database');
const config = require('../../config');
const { safeJoin, parseId } = require('../../utils/helpers');
const { isAdmin, isTeacher, isStudent, isStudentOfSubject } = require('../shared/authz');

const LECTURE_IMAGE_FILENAME_RE = /^[a-f0-9-]+\.(png|jpg|jpeg|webp)$/i;

/* ─── /uploads/lecture-images/:subjectId/:filename ─── */
async function handleLectureImage(req, res, next) {
  const subjectId = parseId(req.params.subjectId);
  const filename = String(req.params.filename || '');
  if (!subjectId) return res.status(404).send('Файл не найден.');
  if (!LECTURE_IMAGE_FILENAME_RE.test(filename)) {
    return res.status(404).send('Файл не найден.');
  }
  const subject = (await db.query(
    `SELECT s.status,s.deleted_at,
            EXISTS(SELECT 1 FROM teacher_groups tg JOIN users u ON u.id=tg.teacher_id
                   WHERE tg.subject_id=s.id AND tg.teacher_id=$2
                     AND u.deleted_at IS NULL) AS teacher_allowed
     FROM subjects s WHERE s.id=$1`,
    [subjectId, req.session?.teacherId || 0]
  )).rows[0];
  if (!subject || subject.deleted_at) return res.status(404).send('Файл не найден.');
  const allowed = isAdmin(req)
    || (isTeacher(req) && subject.teacher_allowed)
    || (isStudent(req) && await isStudentOfSubject(req, subjectId));
  if (!allowed) return res.status(404).send('Файл не найден.');
  // Студентам — только изображения, реально встроенные в опубликованные темы.
  if (isStudent(req)) {
    const refPath = `/uploads/lecture-images/${subjectId}/${filename}`;
    const ref = (await db.query(
      `SELECT 1 FROM topics
       WHERE subject_id = $1 AND status IN ('published', 'finished') AND deleted_at IS NULL
         AND description ILIKE $2
       LIMIT 1`,
      [subjectId, `%${refPath}%`]
    )).rows[0];
    if (!ref) return res.status(404).send('Файл не найден.');
  }
  const rel = path.posix.join('subjects', String(subjectId), 'lecture-images', filename);
  const abs = safeJoin(config.STORAGE_DIR, rel);
  if (!fs.existsSync(abs)) return res.status(404).send('Файл не найден.');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.sendFile(abs, (err) => {
    if (err && !res.headersSent) {
      if (err.code === 'ENOENT') return res.status(404).send('Файл не найден.');
      return next(err);
    }
  });
}

module.exports = { handleLectureImage };