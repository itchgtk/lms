/**
 * @file Группы преподавателя.
 * @module routes/teacher/home
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkTeacher } = require('../shared/authz');
const { handler, renderWith } = require('../shared/handlers');


/**
 * Каталог групп: все неудалённые группы + признак «моя».
 * @param {number} tid
 * @param {string} [q]
 * @returns {Promise<Array>}
 */
async function loadGroupsCatalog(tid, q) {
  const params = [tid];
  let search = '';
  if (q) { search = ` AND g.name ILIKE $${params.length + 1}`; params.push(`%${q}%`); }
  return (await db.query(
    `SELECT g.*,
            (SELECT COUNT(*) FROM students st
              WHERE st.group_id = g.id) AS students_count,
            EXISTS (SELECT 1 FROM teacher_groups tg
                     WHERE tg.group_id = g.id AND tg.teacher_id = $1)::int AS is_subscribed,
            (SELECT COUNT(*) FROM submissions sub
              JOIN assignments a ON a.id = sub.assignment_id
              JOIN subjects sj ON sj.id = a.subject_id
              JOIN students st ON st.user_id = sub.student_id
              WHERE st.group_id = g.id AND sj.created_by = $1 AND sub.deleted_at IS NULL
                AND sj.status = 'active' AND sj.deleted_at IS NULL) AS my_works_count,
            (SELECT COUNT(*) FROM submissions sub
              JOIN assignments a ON a.id = sub.assignment_id
              JOIN subjects sj ON sj.id = a.subject_id
              JOIN students st ON st.user_id = sub.student_id
              WHERE st.group_id = g.id AND sj.created_by = $1 AND sub.deleted_at IS NULL
                AND sub.status = 'pending' AND sj.status = 'active' AND sj.deleted_at IS NULL) AS my_pending_count
      FROM groups g
      WHERE g.deleted_at IS NULL${search}
      ORDER BY g.name`, params
  )).rows;
}

async function loadMyGroups(tid, q) {
  const params = [tid];
  let search = '';
  if (q) { search = ` AND g.name ILIKE $${params.length + 1}`; params.push(`%${q}%`); }
  return (await db.query(
    `SELECT g.*,
            (SELECT COUNT(*) FROM students st
              WHERE st.group_id = g.id) AS students_count,
            (SELECT COUNT(*) FROM submissions sub
              JOIN assignments a ON a.id = sub.assignment_id
              JOIN subjects sj ON sj.id = a.subject_id
              JOIN students st ON st.user_id = sub.student_id
              WHERE st.group_id = g.id AND sj.created_by = $1 AND sub.deleted_at IS NULL
                AND sj.status = 'active' AND sj.deleted_at IS NULL) AS my_works_count,
            (SELECT COUNT(*) FROM submissions sub
              JOIN assignments a ON a.id = sub.assignment_id
              JOIN subjects sj ON sj.id = a.subject_id
              JOIN students st ON st.user_id = sub.student_id
              WHERE st.group_id = g.id AND sj.created_by = $1 AND sub.deleted_at IS NULL
                AND sub.status = 'pending' AND sj.status = 'active' AND sj.deleted_at IS NULL) AS my_pending_count,
            (SELECT COUNT(*) FROM messages m
              JOIN conversations c ON c.id = m.conversation_id AND c.kind = 'group'
              LEFT JOIN conversation_reads cr ON cr.conversation_id = c.id AND cr.user_id = $1
              WHERE c.group_id = g.id AND m.deleted_at IS NULL AND m.author_id <> $1
                AND (cr.last_read_at IS NULL OR m.created_at > cr.last_read_at)) AS unread_count
      FROM groups g
      JOIN teacher_groups period ON period.group_id = g.id AND period.teacher_id = $1
      WHERE g.deleted_at IS NULL${search}
      GROUP BY g.id
      ORDER BY unread_count DESC, my_pending_count DESC, g.name`, params
  )).rows;
}

router.get(
  '/groups',
  checkTeacher,
  handler(async (req, res) => {
    const tid = req.session.teacherId;
    const q = String(req.query.q || '').trim().slice(0, 100);
    const groups = await loadGroupsCatalog(tid, q);
    const myCount = groups.filter((g) => g.is_subscribed).length;
    const savedTotal = Number(req.query.saved) || 0;
    const savedAdded = Number(req.query.added) || 0;
    const savedRemoved = Number(req.query.removed) || 0;
    const savedInfo = savedTotal > 0
      ? { total: savedTotal, added: savedAdded, removed: savedRemoved }
      : null;
    return renderWith(res, 'teacher/people/catalog', {
      title: 'Группы', groups, myCount, q, savedInfo,
    });
  })
);

router.get(
  '/my-groups',
  checkTeacher,
  handler(async (req, res) => {
    const tid = req.session.teacherId;
    const q = String(req.query.q || '').trim().slice(0, 100);
    const groups = await loadMyGroups(tid, q);
    return renderWith(res, 'teacher/people/my-groups', {
      title: 'Мои группы', groups, q,
    });
  })
);

module.exports = router;