/**
 * @file Преподаватели студента.
 * @module routes/student/home
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkStudent } = require('../shared/authz');
const { handler, renderWith } = require('../shared/handlers');
const { loadStudentRow } = require('../../services/loaders');

router.get(
  '/my-teachers',
  checkStudent, loadStudentRow,
  handler(async (req, res) => {
    const me = req.me;
    const q = String(req.query.q || '').trim().slice(0, 100);
    let where = ` WHERE tu.status = 'active' AND tu.deleted_at IS NULL
                  AND tg.group_id = $1 `;
    const params = [me.group_id, me.id];
    if (q) {
      where += ' AND tu.full_name ILIKE $3';
      params.push(`%${q}%`);
    }
    const teachers = (await db.query(`
      SELECT t.user_id AS id, tu.full_name AS name, t.max_url,
        (SELECT COUNT(DISTINCT s.id) FROM subjects s
          JOIN teacher_groups tg ON tg.subject_id = s.id
          WHERE tg.teacher_id = t.user_id AND tg.group_id = $1 AND s.status = 'active' AND s.deleted_at IS NULL) AS subjects_count,
        (SELECT COUNT(*) FROM submissions sub
          JOIN assignments a ON a.id = sub.assignment_id
          JOIN subjects sj ON sj.id = a.subject_id
          WHERE sj.created_by = t.user_id AND sub.student_id = $2
            AND sub.deleted_at IS NULL AND sj.status = 'active' AND sj.deleted_at IS NULL) AS my_works_count,
        (SELECT COUNT(*) FROM submissions sub
          JOIN assignments a ON a.id = sub.assignment_id
          JOIN subjects sj ON sj.id = a.subject_id
          WHERE sj.created_by = t.user_id AND sub.student_id = $2
            AND sub.status = 'pending' AND sub.deleted_at IS NULL
            AND sj.status = 'active' AND sj.deleted_at IS NULL) AS my_pending_count,
        (SELECT COUNT(*) FROM messages m
          JOIN conversations c ON c.id = m.conversation_id AND c.kind = 'submission'
          JOIN submissions sub ON sub.id = c.submission_id
          LEFT JOIN conversation_reads cr ON cr.conversation_id = c.id AND cr.user_id = $2
          WHERE sub.student_id = $2 AND m.author_id <> $2
            AND m.deleted_at IS NULL
            AND (cr.last_read_at IS NULL OR m.created_at > cr.last_read_at)) AS unread_count
      FROM teachers t
      JOIN users tu ON tu.id = t.user_id AND tu.role = 'teacher'
      JOIN teacher_groups tg ON tg.teacher_id = t.user_id AND tg.group_id = $1
      ${where}
      GROUP BY t.user_id, tu.full_name, t.max_url
      ORDER BY unread_count DESC, my_pending_count DESC, tu.full_name
    `, params)).rows;
    return renderWith(res, 'student/people/my-teachers', {
      title: 'Мои преподаватели',
      me, teachers, q,
    });
  })
);

module.exports = router;