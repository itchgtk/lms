/**
 * @file Управление студентами в группе.
 * @module routes/teacher/people
 */
'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const router = express.Router();
const db = require('../../database');
const { checkTeacher } = require('../shared/authz');
const {
  handler, renderWith, parseIdOr404, audit, redirectWith,
} = require('../shared/handlers');
const { pickStr } = require('../shared/form');
const { loadGroupAsTeacher } = require('../../services/loaders');
const { normalizeSort } = require('../shared/lists');
const { randomNumericPassword } = require('../../utils/security/password-policy');
const { sanitizeHtml } = require('../../utils/system/sanitize');
const { generateActivationCode } = require('../../utils/security/activation');

const PASSWORD_DIGITS = 8;

function forbidGroupHtml(res) {
  return res.status(403).render('common/error', {
    title: 'Доступ запрещён', message: 'Вы не ведёте эту группу.',
  });
}

function forbidGroupJson(res) {
  return res.status(403).json({
    ok: false, error: 'forbidden', message: 'Вы не ведёте эту группу.',
  });
}

/** HTML → plain text для превью в списках. */
function toPlain(html) {
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

router.get(
  '/g/:groupId',
  checkTeacher, loadGroupAsTeacher,
  handler(async (req, res) => {
    const tid = req.session.teacherId;
    const tab = req.query.tab === 'students' ? 'students' : 'subjects';
    const q = pickStr(req.query.q, 100);
    const subjectsQ = pickStr(req.query.subjects_q, 100);
    if (tab === 'students' && !req.isSubscribed) {
      return res.status(403).render('common/error', {
        title: 'Доступ запрещён',
        message: 'Вы не ведёте эту группу. Список студентов доступен только '
          + 'преподавателям, отметившим её как «Моя группа».',
        backUrl: '/groups',
        backLabel: '← К группам',
      });
    }

    let subjectsWhere = `
      WHERE s.created_by = $1
        AND tg.group_id = $2 AND tg.teacher_id = $1
        AND s.status = 'active'
        AND s.deleted_at IS NULL
    `;
    const subjectsParams = [tid, req.group.id];
    if (subjectsQ) {
      const n = subjectsParams.length + 1;
      subjectsWhere += ` AND (s.title ILIKE $${n} OR s.description ILIKE $${n})`;
      subjectsParams.push(`%${subjectsQ}%`);
    }
    const subjects = (await db.query(
      `SELECT s.*,
              (SELECT COUNT(*) FROM topics t
                WHERE t.subject_id = s.id AND t.status = 'published' AND t.deleted_at IS NULL) AS topics_count,
              (SELECT COUNT(*) FROM topics t
                WHERE t.subject_id = s.id AND t.deleted_at IS NULL) AS topics_total
       FROM subjects s
       JOIN teacher_groups tg ON tg.subject_id = s.id AND tg.teacher_id = $1
       ${subjectsWhere}
       ORDER BY s.title`,
      subjectsParams
    )).rows;
    const subjectsCount = Number((await db.query(
      `SELECT COUNT(*) AS c FROM subjects s
       JOIN teacher_groups tg ON tg.subject_id = s.id
       WHERE s.created_by = $1 AND tg.group_id = $2 AND tg.teacher_id = $1
         AND s.status = 'active' AND s.deleted_at IS NULL`,
      [tid, req.group.id]
    )).rows[0].c);

    const hasWorks = ['none', 'yes'].includes(req.query.has_works) ? req.query.has_works : '';
    const studentsParams = [req.group.id];
    let studentsWhere = ' WHERE st.group_id = $1 AND u.deleted_at IS NULL';
    if (q) {
      const n = studentsParams.length + 1;
      studentsWhere += ` AND (u.full_name ILIKE $${n} OR u.login ILIKE $${n})`;
      studentsParams.push(`%${q}%`);
    }
    if (hasWorks === 'none') {
      const n1 = studentsParams.length + 1;
      const n2 = studentsParams.length + 2;
      studentsWhere += ` AND NOT EXISTS (SELECT 1 FROM submissions sub JOIN students st2 ON st2.user_id = sub.student_id JOIN assignments a ON a.id = sub.assignment_id JOIN subjects sj ON sj.id = a.subject_id WHERE st2.group_id = $${n1} AND sj.created_by = $${n2} AND sub.deleted_at IS NULL)`;
      studentsParams.push(req.group.id, tid);
    } else if (hasWorks === 'yes') {
      const n1 = studentsParams.length + 1;
      const n2 = studentsParams.length + 2;
      studentsWhere += ` AND EXISTS (SELECT 1 FROM submissions sub JOIN students st2 ON st2.user_id = sub.student_id JOIN assignments a ON a.id = sub.assignment_id JOIN subjects sj ON sj.id = a.subject_id WHERE st2.group_id = $${n1} AND sj.created_by = $${n2} AND sub.deleted_at IS NULL)`;
      studentsParams.push(req.group.id, tid);
    }
    const sSort = normalizeSort(req.query.sort, ['name_asc', 'name_desc', 'date_desc', 'date_asc']);
    const sOrderBy = sSort === 'name_desc' ? 'u.full_name DESC, u.id DESC'
      : sSort === 'date_desc' ? 'u.created_at DESC, u.id DESC'
      : sSort === 'date_asc' ? 'u.created_at ASC, u.id ASC'
      : 'u.full_name ASC, u.id ASC';
    const students = req.isSubscribed
      ? (await db.query(
        `SELECT u.id, u.full_name AS name, u.login, u.created_at, u.must_change_password,
                 st.approved_at, st.rejection_reason, st.application_status AS status, NULL::text AS activation_code,
                  (SELECT COUNT(*) FROM submissions sub
                    JOIN students st2 ON st2.user_id = sub.student_id
                    WHERE st2.group_id = $1 AND sub.student_id = u.id
                      AND sub.deleted_at IS NULL) AS my_works_count
          FROM users u
          JOIN students st ON st.user_id = u.id
          ${studentsWhere}
          ORDER BY ${sOrderBy}`,
        studentsParams
      )).rows
      : [];

    const allMySubjects = (await db.query(
      `SELECT s.id, s.title
       FROM subjects s
       WHERE s.created_by = $1 AND s.status = 'active' AND s.deleted_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM teacher_groups tg WHERE tg.subject_id = s.id AND tg.group_id = $2 AND tg.teacher_id = $1
         )
       ORDER BY s.title`,
      [tid, req.group.id]
    )).rows;

    return renderWith(res, 'teacher/people/workspace', {
      title: req.group.name,
      group: req.group,
      isSubscribed: req.isSubscribed,
      subjects: subjects.map((s) => {
        const html = sanitizeHtml(String(s.description || ''));
        return { ...s, description: html, description_plain: toPlain(html) };
      }),
      subjectsCount, allMySubjects,
      students,
      hasWorks, q, subjectsQ, sort: sSort, tab,
    });
  })
);

router.post(
  '/g/:groupId/students/:studentId/approve',
  checkTeacher, loadGroupAsTeacher,
  handler(async (req, res) => {
    if (!req.isSubscribed) return forbidGroupHtml(res);
    const sid = parseIdOr404(req, res, 'studentId');
    if (!sid) return;
    const r = await db.query(
      `UPDATE students st
       SET application_status = 'approved', approved_at = CURRENT_TIMESTAMP, rejection_reason = NULL, approved_by = $1
       WHERE st.user_id = $2 AND st.group_id = $3
         AND st.approved_at IS NULL AND u.deleted_at IS NULL
         AND u.status = 'active' AND st.application_status IN ('pre_registered', 'pending')`,
      [req.session.teacherId, sid, req.group.id]
    );
    if (r.rowCount) await audit(req, 'student.approve', 'student', sid, { group: req.group.id });
    return redirectWith(res, `/g/${req.group.id}`, { tab: 'students' });
  })
);

router.post(
  '/g/:groupId/students/:studentId/reject',
  checkTeacher, loadGroupAsTeacher,
  handler(async (req, res) => {
    if (!req.isSubscribed) return forbidGroupHtml(res);
    const sid = parseIdOr404(req, res, 'studentId');
    if (!sid) return;
    const reason = pickStr(req.body.reason, 500) || 'без указания причины';
    const student = (await db.query(
      `SELECT u.id, st.approved_at FROM users u JOIN students st ON st.user_id = u.id
       WHERE u.id = $1 AND st.group_id = $2 AND u.deleted_at IS NULL`,
      [sid, req.group.id]
    )).rows[0];
    if (!student || student.approved_at) {
      // Уже подтверждён — отклонять нечего.
      return redirectWith(res, `/g/${req.group.id}`, { tab: 'students' });
    }
    try {
      await db.query("UPDATE students SET application_status = 'rejected', approved_at = NULL, approved_by = NULL, rejection_reason = $2 WHERE user_id = $1", [sid, reason]);
      await audit(req, 'student.reject', 'student', sid, { group: req.group.id, reason });
    } catch (e) {
      console.error('[teacher/people/reject]', e.message);
    }
    return redirectWith(res, `/g/${req.group.id}`, { tab: 'students' });
  })
);

router.post(
  '/g/:groupId/students/:studentId/reject-pending',
  checkTeacher, loadGroupAsTeacher,
  handler(async (req, res) => {
    if (!req.isSubscribed) return forbidGroupHtml(res);
    const sid = parseIdOr404(req, res, 'studentId');
    if (!sid) return;
    const reason = pickStr(req.body.reason, 500) || 'без указания причины';
    const r = await db.query(
      `UPDATE students st SET application_status = 'rejected', approved_at = NULL,
         approved_by = NULL, rejection_reason = $1
       WHERE st.user_id = $2 AND st.group_id = $3
         AND st.application_status IN ('pre_registered', 'pending')
         AND u.status = 'active' AND u.deleted_at IS NULL` ,
      [reason, sid, req.group.id]
    );
    if (r.rowCount) {
      await audit(req, 'student.reject_pending', 'student', sid, { group: req.group.id, reason });
    }
    return redirectWith(res, `/g/${req.group.id}`, { tab: 'students' });
  })
);

router.post(
  '/g/:groupId/students/:studentId/reset-password',
  checkTeacher, loadGroupAsTeacher,
  handler(async (req, res) => {
    if (!req.isSubscribed) return forbidGroupJson(res);
    const studentId = Number(req.params.studentId);
    if (!Number.isSafeInteger(studentId) || studentId < 1) {
      return res.status(400).json({ ok: false, error: 'bad_id', message: 'Некорректный студент.' });
    }
    const student = (await db.query(
      `SELECT u.id, u.full_name AS name FROM users u JOIN students st ON st.user_id = u.id
       WHERE u.id = $1 AND st.group_id = $2 AND u.deleted_at IS NULL`,
      [studentId, req.group.id]
    )).rows[0];
    if (!student) {
      return res.status(404).json({ ok: false, error: 'not_found', message: 'Студент не найден.' });
    }
    const newPassword = randomNumericPassword(PASSWORD_DIGITS);
    const hash = await bcrypt.hash(newPassword, 10);
    await db.query(
      "UPDATE users SET password_hash = $1, must_change_password = true WHERE id = $2 AND role = 'student'",
      [hash, studentId]
    );
    await db.query('UPDATE users SET session_version = session_version + 1 WHERE id = $1', [studentId]);
    await audit(req, 'student.reset_password', 'student', studentId, { by: 'teacher' });
    return res.json({
      ok: true, userName: student.name,
      password: newPassword, passwordDigits: PASSWORD_DIGITS,
    });
  })
);

router.post(
  '/g/:groupId/students/:studentId/reset-activation-code',
  checkTeacher, loadGroupAsTeacher,
  handler(async (req, res) => {
    if (!req.isSubscribed) return forbidGroupJson(res);
    const studentId = Number(req.params.studentId);
    if (!Number.isSafeInteger(studentId) || studentId < 1) {
      return res.status(400).json({ ok: false, error: 'bad_id', message: 'Некорректный студент.' });
    }
    const student = (await db.query(
      `SELECT u.id, u.full_name AS name FROM users u JOIN students st ON st.user_id = u.id
       WHERE u.id = $1 AND st.group_id = $2 AND u.deleted_at IS NULL`,
      [studentId, req.group.id]
    )).rows[0];
    if (!student) {
      return res.status(404).json({ ok: false, error: 'not_found', message: 'Студент не найден.' });
    }
    const newCode = generateActivationCode();
    const activationHash = await bcrypt.hash(newCode, 10);
    await db.query(
      `UPDATE student_profiles SET activation_code_hash = $1, activation_attempts = 0,
         activation_locked_until = NULL WHERE student_id = $2`, [activationHash, studentId]
    );
    // Код активации — одноразовый секрет: в журнал аудита не пишем.
    await audit(req, 'student.reset_activation_code', 'student', studentId, { by: 'teacher' });
    return res.json({ ok: true, newCode });
  })
);

module.exports = router;