/**
 * @file Предметы и учёба студента.
 * @module routes/student/content
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkStudent } = require('../shared/authz');
const { handler, renderWith } = require('../shared/handlers');
const { loadStudentRow } = require('../../services/loaders');
const { sanitizeHtml } = require('../../utils/system/sanitize');

// ── Загрузки предметов (прямые запросы к PostgreSQL) ──

/**
 * Предметы группы студента.
 * @param {number} groupId
 * @param {number} studentId
 * @param {string} [q]
 * @returns {Promise<Array>}
 */
async function loadMySubjects(groupId, studentId, q) {
  let where = `WHERE tg.group_id = $1
                AND s.status = 'active' AND s.deleted_at IS NULL
                AND u.status = 'active' AND u.deleted_at IS NULL`;
  const params = [groupId];
  if (q) {
    const n = params.length + 1;
    where += ` AND (s.title ILIKE $${n} OR s.description ILIKE $${n} OR u.full_name ILIKE $${n})`;
    params.push(`%${q}%`);
  }
  return (await db.query(
    `SELECT DISTINCT s.*, u.full_name AS teacher_name, t.user_id AS teacher_id,
            (SELECT COUNT(*) FROM topics topic
              WHERE topic.subject_id = s.id AND topic.status = 'published' AND topic.deleted_at IS NULL
                AND (topic.available_from IS NULL OR topic.available_from <= CURRENT_TIMESTAMP)
            ) AS topics_count
     FROM subjects s
     JOIN teachers t ON t.user_id = s.created_by
     JOIN users u ON u.id = t.user_id
     JOIN teacher_groups tg ON tg.subject_id = s.id
     ${where}
     ORDER BY u.full_name, s.title`,
    params
  )).rows;
}

router.get(
  '/my-subjects',
  checkStudent, loadStudentRow,
  handler(async (req, res) => {
    const me = req.me;
    const q = String(req.query.q || '').trim().slice(0, 100);
    const subjects = await loadMySubjects(me.group_id, me.id, q);
    const grouped = [];
    const byTeacher = new Map();
    for (const s of subjects) {
      if (!byTeacher.has(s.teacher_id)) {
        byTeacher.set(s.teacher_id, {
          teacher_id: s.teacher_id,
          teacher_name: s.teacher_name,
          subjects: [],
        });
        grouped.push(byTeacher.get(s.teacher_id));
      }
      byTeacher.get(s.teacher_id).subjects.push(s);
    }
    const finishedCount = Number((await db.query(
      `SELECT COUNT(DISTINCT s.id) AS c
       FROM subjects s
       JOIN teachers t ON t.user_id = s.created_by
       JOIN users u ON u.id = t.user_id
       WHERE s.deleted_at IS NULL AND u.deleted_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM teacher_groups tg
           WHERE tg.subject_id = s.id AND tg.group_id = $1
         )
         AND (
           EXISTS (SELECT 1 FROM teacher_groups tg
                    WHERE tg.subject_id = s.id AND tg.group_id = $1)
           OR EXISTS (SELECT 1 FROM submissions sub
                        JOIN assignments a ON a.id = sub.assignment_id
                        WHERE a.subject_id = s.id
                          AND sub.student_id = $2 AND sub.deleted_at IS NULL)
         )`,
      [me.group_id, me.id]
    )).rows[0].c);
    return renderWith(res, 'student/content/my-subjects', {
      title: 'Мои предметы',
      me,
      groups: grouped.map((g) => ({
        ...g,
        subjects: g.subjects.map((s) => {
          const html = sanitizeHtml(String(s.description || ''));
          const plain = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
          return { ...s, description: html, description_plain: plain };
        }),
      })),
      total: subjects.length, q, finishedCount,
    });
  })
);

/* ═══════════════ ПОДМОДУЛИ ═══════════════ */
router.use(require('./content-study'));

module.exports = router;