/**
 * @file Хелперы работ студента.
 * @module routes/student/works/helpers
 */
'use strict';
const db = require('../../../database');

function toArray(v) {
  if (Array.isArray(v)) return v;
  if (v == null || v === '') return [];
  return [v];
}

async function markStatusRead(submissionId, studentId, status) {
  try {
    await db.query(
      `INSERT INTO submission_status_reads (submission_id, user_id, visible_status)
       VALUES ($1, $2, $3) ON CONFLICT (submission_id, user_id) DO UPDATE
       SET visible_status = EXCLUDED.visible_status, read_at = CURRENT_TIMESTAMP`,
      [submissionId, studentId, status]
    );
  } catch (e) {
    console.error('[markStatusRead:student]', e.message);
  }
}

function rejectReadonlySubmission(req, res, next) {
  if (!req.submission || !req.submission.readonly) return next();
  if (!req.submission.assignment_id) {
    return res.status(404).render('common/error', {
      title: 'Работа недоступна',
      message: 'Работа в архиве, задание не найдено.',
    });
  }
  return res.redirect(
    `/t/${req.submission.subject_id}/assignments/${req.submission.assignment_id}/archive`
  );
}

async function markQuizAttemptRead(attemptId, studentId) {
  try {
    await db.query(
      `INSERT INTO quiz_attempt_reads (attempt_id, user_id, is_read)
       VALUES ($1, $2, true) ON CONFLICT (attempt_id, user_id) DO UPDATE
       SET is_read = true, read_at = CURRENT_TIMESTAMP`,
      [attemptId, studentId]
    );
  } catch (e) {
    console.error('[markQuizAttemptRead]', e.message);
  }
}

async function getStudentQuizNotifications(studentId) {
  const rows = (await db.query(
    `SELECT qa.id AS attempt_id, qa.quiz_id, s.group_id, qa.score, qa.max_score,
            qa.passed, qa.finished_at, q.title AS quiz_title,
            topic.id AS topic_id, topic.subject_id, sj.title AS subject_title,
            tg.teacher_id, u.full_name AS teacher_name, g.name AS group_name,
            NOT EXISTS (
              SELECT 1 FROM quiz_attempt_reads r
              WHERE r.attempt_id = qa.id AND r.user_id = $1 AND r.is_read
            ) AS unread
     FROM quiz_attempts qa
     JOIN topics topic ON topic.quiz_id = qa.quiz_id AND topic.deleted_at IS NULL
     JOIN subjects sj ON sj.id = topic.subject_id
       AND sj.status = 'active' AND sj.deleted_at IS NULL
     JOIN teacher_groups tg ON tg.subject_id = sj.id
     JOIN groups g ON g.id = tg.group_id
     JOIN students s ON s.group_id = g.id AND s.user_id = $2
     JOIN quizzes q ON q.id = qa.quiz_id
     JOIN users u ON u.id = tg.teacher_id
     WHERE qa.status <> 'in_progress' AND qa.finished_at IS NOT NULL
     ORDER BY qa.finished_at DESC, qa.id DESC`,
    [studentId, studentId]
  )).rows;
  return rows.map((r) => ({ ...r, unread: !!r.unread }));
}

const STUDENT_UNREAD_SQL = `(
  EXISTS (SELECT 1 FROM conversations c
           JOIN messages m ON m.conversation_id = c.id
           JOIN users author ON author.id = m.author_id
           LEFT JOIN conversation_reads cr ON cr.conversation_id = c.id AND cr.user_id = $1
           WHERE c.kind = 'submission' AND c.submission_id = s.id
             AND author.role = 'teacher' AND m.deleted_at IS NULL
             AND (cr.last_read_at IS NULL OR m.created_at > cr.last_read_at))
  OR (s.status IN ('accepted','rejected') AND NOT EXISTS (
       SELECT 1 FROM submission_status_reads r
       WHERE r.submission_id = s.id AND r.user_id = $1 AND r.visible_status = s.status))
)`;

module.exports = {
  toArray,
  markStatusRead,
  rejectReadonlySubmission,
  STUDENT_UNREAD_SQL,
  markQuizAttemptRead,
  getStudentQuizNotifications,
};