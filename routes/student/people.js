/**
 * @file Рабочее пространство преподавателя.
 * @module routes/student/people
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkStudent } = require('../shared/authz');
const { handler, parseIdOr404, notFound, renderWith } = require('../shared/handlers');
const { parseId } = require('../../utils/helpers');
const { loadStudentRow } = require('../../services/loaders');
const { normalizeSort } = require('../shared/lists');
const { sanitizeHtml } = require('../../utils/system/sanitize');

/** HTML → plain text для превью в списках. */
function toPlain(html) {
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

router.get(
  '/t/:teacherId',
  checkStudent, loadStudentRow,
  handler(async (req, res) => {
    const teacherId = parseIdOr404(req, res, 'teacherId');
    if (!teacherId) return;
    const me = req.me;
    const teacher = (await db.query(
      `SELECT t.user_id AS id, u.full_name AS name, t.max_url, u.status
       FROM teachers t JOIN users u ON u.id = t.user_id
       WHERE t.user_id = $1 AND u.deleted_at IS NULL`,
      [teacherId]
    )).rows[0];
    if (!teacher) return notFound(res, 'Преподаватель не найден.');
    const teachesMyGroup = !!(await db.query(
      'SELECT 1 FROM teacher_groups WHERE teacher_id = $1 AND group_id = $2',
      [teacherId, me.group_id]
    )).rows[0];

    const subjectsQ = String(req.query.subjects_q || '').trim().slice(0, 100);
    // EXISTS вместо JOIN subject_groups: предмет без активной связи, но со
    // сдачами, иначе пропадал из списка (INNER JOIN отсекал строку).
    let subjWhere = `
      WHERE s.created_by = $1 AND s.deleted_at IS NULL
        AND t2.status = 'active' AND t2.deleted_at IS NULL
        AND (
          EXISTS (SELECT 1 FROM teacher_groups tg
                   WHERE tg.subject_id = s.id AND tg.teacher_id = $1
                     AND tg.group_id = $2)
          OR EXISTS (
            SELECT 1 FROM assignments a2
            JOIN submissions s2 ON s2.assignment_id = a2.id
            WHERE a2.subject_id = s.id AND s2.student_id = $3
              AND s2.deleted_at IS NULL
          )
        )`;
    const subjParams = [teacherId, me.group_id, me.id];
    if (subjectsQ) {
      const n = subjParams.length + 1;
      subjWhere += ` AND (s.title ILIKE $${n} OR s.description ILIKE $${n})`;
      subjParams.push(`%${subjectsQ}%`);
    }
    const subjects = (await db.query(
      `SELECT s.*,
              (SELECT COUNT(*) FROM topics tp
                WHERE tp.subject_id = s.id AND tp.status IN ('published','finished')
                  AND tp.deleted_at IS NULL) AS topics_count
       FROM subjects s
       JOIN users t2 ON t2.id = s.created_by
       ${subjWhere}
       ORDER BY s.title`,
      subjParams
    )).rows;

    const assignments = (await db.query(
      `SELECT a.*, s.title AS subject_title, s.id AS subject_id,
              (SELECT COUNT(*) FROM submissions sub
                WHERE sub.assignment_id = a.id AND sub.student_id = $1
                  AND sub.deleted_at IS NULL) AS my_works_count,
              (SELECT sub.status FROM submissions sub
                WHERE sub.assignment_id = a.id AND sub.student_id = $1
                  AND sub.deleted_at IS NULL
                ORDER BY sub.uploaded_at DESC, sub.id DESC LIMIT 1) AS my_last_status
       FROM assignments a
       JOIN subjects s ON s.id = a.subject_id
       JOIN teacher_groups tg ON tg.subject_id = s.id AND tg.group_id = $2
       WHERE s.created_by = $3
         AND a.status IN ('active','finished') AND a.deleted_at IS NULL
         AND s.status IN ('active','finished') AND s.deleted_at IS NULL
       ORDER BY a.deadline IS NULL, a.deadline ASC, a.created_at DESC, a.id DESC`,
      [me.id, me.group_id, teacherId]
    )).rows;

    const q = String(req.query.q || '').trim().slice(0, 100);
    const statusFilter = ['pending', 'accepted', 'rejected'].includes(req.query.status)
      ? req.query.status : null;
    const sort = normalizeSort(req.query.sort,
      ['date_desc', 'date_asc', 'name_asc', 'name_desc', 'status']);

    // Работы: не удалённые, все видимые (включая finished-предмет).
    // Readonly не блокирует отображение, только действия.
    const worksFrom = `
      FROM submissions s
      JOIN students st ON st.user_id = s.student_id
      JOIN groups g ON g.id = st.group_id
      JOIN assignments a ON a.id = s.assignment_id
      JOIN subjects sj ON sj.id = a.subject_id
      JOIN users t ON t.id = sj.created_by`;
    const worksBase = `
      WHERE sj.created_by = $1 AND s.student_id = $2
        AND s.deleted_at IS NULL AND a.deleted_at IS NULL AND sj.deleted_at IS NULL
        AND t.deleted_at IS NULL AND g.deleted_at IS NULL`;
    let where = worksBase;
    const params = [teacherId, me.id];
    if (statusFilter) { where += ` AND s.status = $${params.length + 1}`; params.push(statusFilter); }
    if (q) {
      const n = params.length + 1;
      where += ` AND (s.topic ILIKE $${n} OR a.title ILIKE $${n})`;
      params.push(`%${q}%`);
    }
    const orderBy = sort === 'date_asc' ? 's.uploaded_at ASC, s.id ASC'
      : sort === 'name_asc' ? 's.topic ASC, s.id ASC'
      : sort === 'name_desc' ? 's.topic DESC, s.id DESC'
      : sort === 'status' ? "CASE s.status WHEN 'pending' THEN 0 WHEN 'rejected' THEN 1 ELSE 2 END, s.uploaded_at DESC, s.id DESC"
      : 's.uploaded_at DESC, s.id DESC';
    const works = (await db.query(
      `SELECT s.*, sj.created_by AS teacher_id, g.id AS group_id,
               s.student_id AS student_id, t.full_name AS student_name, a.title AS assignment_title,
               (SELECT COUNT(*) FROM conversations c
                 JOIN messages m ON m.conversation_id = c.id
                 JOIN users author ON author.id = m.author_id
                 LEFT JOIN conversation_reads cr ON cr.conversation_id = c.id AND cr.user_id = $2
                 WHERE c.kind = 'submission' AND c.submission_id = s.id
                   AND author.role = 'teacher' AND m.deleted_at IS NULL
                   AND (cr.last_read_at IS NULL OR m.created_at > cr.last_read_at)) AS unread_count
        ${worksFrom} ${where}
        ORDER BY ${orderBy}`,
      params
    )).rows;
    const counts = (await db.query(
      `SELECT COUNT(*) AS total,
              COUNT(*) FILTER (WHERE s.status = 'pending') AS pending,
              COUNT(*) FILTER (WHERE s.status = 'accepted') AS accepted,
              COUNT(*) FILTER (WHERE s.status = 'rejected') AS rejected
       ${worksFrom} ${worksBase}`,
      [teacherId, me.id]
    )).rows[0];

    return renderWith(res, 'student/people/workspace', {
      title: teacher.name,
      me, teacher,
      teachesMyGroup,
      isRelated: teachesMyGroup || subjects.length > 0,
      subjects: subjects.map((s) => {
        const html = sanitizeHtml(String(s.description || ''));
        return { ...s, description: html, description_plain: toPlain(html) };
      }),
      assignments: assignments.map((a) => {
        const html = sanitizeHtml(String(a.description || ''));
        return { ...a, description: html, description_plain: toPlain(html) };
      }),
      works, counts,
      q, subjectsQ, statusFilter, sort,
      newSubmissionId: req.query.new ? parseId(req.query.new) : null,
    });
  })
);

module.exports = router;