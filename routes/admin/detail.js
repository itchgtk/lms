/**
 * @file Детальные страницы с навигацией по цепочке.
 * @module routes/admin/detail
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const config = require('../../config');
const { checkAdmin } = require('../shared/authz');
const {
  handler, renderWith, parseIdOr404, notFound,
} = require('../shared/handlers');
const { pickStr } = require('../shared/form');
const { normalizeSort, paginate } = require('../shared/lists');

const PAGE_SIZE = 50;

router.get(
  '/admin/groups/:id',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const group = (await db.query(`
      SELECT g.*,
        (SELECT COUNT(*) FROM students st JOIN users u ON u.id = st.user_id
         WHERE st.group_id = g.id AND u.deleted_at IS NULL) AS students_count,
        (SELECT COUNT(DISTINCT tg.teacher_id) FROM teacher_groups tg WHERE tg.group_id = g.id AND tg.deleted_at IS NULL) AS teachers_count,
        (SELECT COUNT(DISTINCT tg.subject_id) FROM teacher_groups tg WHERE tg.group_id = g.id AND tg.deleted_at IS NULL) AS subjects_count,
        (SELECT COUNT(*) FROM submissions sub JOIN assignments a ON a.id = sub.assignment_id
         JOIN subjects s ON s.id = a.subject_id
         WHERE s.created_by = ANY(SELECT t.user_id FROM teacher_groups tg JOIN teachers t ON t.user_id = tg.teacher_id WHERE tg.group_id = g.id)
         AND sub.deleted_at IS NULL) AS works_count,
        (SELECT COUNT(*) FROM announcements a WHERE a.group_id = g.id AND a.deleted_at IS NULL) AS announcements_count
      FROM groups g
      WHERE g.id = $1 AND g.deleted_at IS NULL
    `, [id])).rows[0];
    if (!group) return notFound(res, 'Группа не найдена.');
    const q = pickStr(req.query.q, 100);
    const sort = normalizeSort(req.query.sort, ['name_asc', 'name_desc', 'date_desc', 'date_asc']);
    let where = ' WHERE s.group_id = $1 AND u.deleted_at IS NULL AND u.role = \'student\'';
    const params = [id];
    if (q) {
      const n = params.length + 1;
      where += ` AND (u.full_name ILIKE $${n} OR u.login ILIKE $${n})`;
      params.push(`%${q}%`);
    }
    const orderBy = sort === 'name_desc' ? 'u.full_name DESC'
      : sort === 'date_desc' ? 'u.created_at DESC'
      : sort === 'date_asc' ? 'u.created_at ASC'
      : 'u.full_name ASC';
    const peopleFrom = 'FROM users u JOIN students s ON s.user_id = u.id';
    const total = Number((await db.query(`SELECT COUNT(*) AS c ${peopleFrom} ${where}`, params)).rows[0].c);
    const pg = paginate(req.query.page, total, PAGE_SIZE);
    const students = (await db.query(`
      SELECT u.*, u.full_name AS name, s.group_id, g.name AS group_name,
        (SELECT COUNT(*) FROM submissions sub WHERE sub.student_id = u.id AND sub.deleted_at IS NULL) AS works_count
      ${peopleFrom}
      JOIN groups g ON g.id = s.group_id
      ${where}
      ORDER BY ${orderBy}
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `, [...params, pg.limit, pg.offset])).rows;
    const breadcrumb = [
      { label: 'Админка', href: '/admin' },
      { label: 'Группы', href: '/admin/groups' },
      { label: group.name },
    ];
    const groups = (await db.query("SELECT id, name FROM groups WHERE status = 'active' AND deleted_at IS NULL ORDER BY name LIMIT 500")).rows;
    return renderWith(res, 'admin/detail/detail-group', {
      title: 'Группа: ' + group.name,
      group,
      students,
      groups,
      studentLoginType: config.STUDENT_LOGIN_TYPE,
      q,
      sort,
      breadcrumb,
      page: pg.page,
      pages: pg.pages,
      total,
      PAGE_SIZE,
    });
  })
);

router.get(
  '/admin/teachers/:id',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const teacher = (await db.query(`
      SELECT u.*, u.full_name AS name, t.max_url,
        (SELECT COUNT(DISTINCT tg.group_id) FROM teacher_groups tg WHERE tg.teacher_id = u.id AND tg.deleted_at IS NULL) AS groups_count,
        (SELECT COUNT(DISTINCT s.id) FROM subjects s JOIN teacher_groups tg ON tg.subject_id = s.id
         WHERE tg.teacher_id = u.id AND tg.deleted_at IS NULL AND s.deleted_at IS NULL) AS subjects_count,
        (SELECT COUNT(*) FROM submissions sub JOIN assignments a ON a.id = sub.assignment_id
         WHERE a.created_by = u.id AND sub.deleted_at IS NULL) AS works_count
      FROM users u JOIN teachers t ON t.user_id = u.id
      WHERE u.id = $1 AND u.role = 'teacher' AND u.deleted_at IS NULL
    `, [id])).rows[0];
    if (!teacher) return notFound(res, 'Преподаватель не найден.');
    const tq = pickStr(req.query.q, 100);
    let tw = ' WHERE tg.teacher_id = $1 AND tg.deleted_at IS NULL AND g.deleted_at IS NULL';
    const tparams = [id];
    if (tq) { const n = tparams.length + 1; tw += ` AND g.name ILIKE $${n}`; tparams.push(`%${tq}%`); }
    const tTotal = Number((await db.query(
      `SELECT COUNT(DISTINCT g.id) AS c FROM teacher_groups tg JOIN groups g ON g.id = tg.group_id ${tw}`, tparams
    )).rows[0].c);
    const tPg = paginate(req.query.page, tTotal, PAGE_SIZE);
    const groups = (await db.query(`
      SELECT DISTINCT g.*,
        (SELECT COUNT(*) FROM students st JOIN users u ON u.id = st.user_id
         WHERE st.group_id = g.id AND u.deleted_at IS NULL) AS students_count
      FROM teacher_groups tg JOIN groups g ON g.id = tg.group_id
      ${tw}
      ORDER BY g.name
      LIMIT $${tparams.length + 1} OFFSET $${tparams.length + 2}
    `, [...tparams, tPg.limit, tPg.offset])).rows;
    const sq = pickStr(req.query.q, 100);
    const status = ['active', 'finished'].includes(req.query.status) ? req.query.status : '';
    let sw = ' WHERE EXISTS (SELECT 1 FROM teacher_groups tg WHERE tg.subject_id = s.id AND tg.teacher_id = $1 AND tg.deleted_at IS NULL) AND s.deleted_at IS NULL';
    const sparams = [id];
    if (sq) {
      const n = sparams.length + 1;
      sw += ` AND (s.title ILIKE $${n} OR s.description ILIKE $${n})`;
      sparams.push(`%${sq}%`);
    }
    if (status) { sw += ` AND s.status = $${sparams.length + 1}`; sparams.push(status); }
    const sTotal = Number((await db.query(`SELECT COUNT(*) AS c FROM subjects s ${sw}`, sparams)).rows[0].c);
    const sPg = paginate(req.query.page, sTotal, PAGE_SIZE);
    const subjects = (await db.query(`
      SELECT s.*,
        (SELECT COUNT(*) FROM topics tp WHERE tp.subject_id = s.id AND tp.deleted_at IS NULL) AS topics_count,
          (SELECT COUNT(*) FROM assignments a WHERE a.subject_id = s.id AND a.deleted_at IS NULL) AS assignments_count,
          (SELECT COUNT(DISTINCT tg.group_id) FROM teacher_groups tg WHERE tg.subject_id = s.id AND tg.deleted_at IS NULL) AS groups_count
        FROM subjects s
        ${sw}
      ORDER BY s.title
      LIMIT $${sparams.length + 1} OFFSET $${sparams.length + 2}
    `, [...sparams, sPg.limit, sPg.offset])).rows;
    const breadcrumb = [
      { label: 'Админка', href: '/admin' },
      { label: 'Преподаватели', href: '/admin/teachers' },
      { label: teacher.name },
    ];
    return renderWith(res, 'admin/detail/detail-teacher', {
      title: 'Преподаватель: ' + teacher.name,
      teacher,
      groups,
      tTotal,
      tPage: tPg.page,
      tPages: tPg.pages,
      tQ: tq,
      subjects,
      sTotal,
      sPage: sPg.page,
      sPages: sPg.pages,
      sQ: sq,
      sStatus: status,
      breadcrumb,
      PAGE_SIZE,
    });
  })
);

router.get(
  '/admin/students/:id',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const student = (await db.query(`
      SELECT u.*, u.full_name AS name, s.group_id, g.name AS group_name,
        st.application_status, st.approved_at, st.rejection_reason,
        (SELECT COUNT(*) FROM submissions sub WHERE sub.student_id = u.id AND sub.deleted_at IS NULL) AS works_count
      FROM users u JOIN students st ON st.user_id = u.id
      LEFT JOIN groups g ON g.id = s.group_id
      WHERE u.id = $1 AND u.role = 'student' AND u.deleted_at IS NULL
    `, [id])).rows[0];
    if (!student) return notFound(res, 'Студент не найден.');
    const q = pickStr(req.query.q, 100);
    const status = ['pending', 'accepted', 'rejected'].includes(req.query.status) ? req.query.status : '';
    let where = ' WHERE sm.student_id = $1 AND sub.deleted_at IS NULL';
    const params = [id];
    if (q) {
      const n = params.length + 1;
      where += ` AND (sub.topic ILIKE $${n} OR sub.comment ILIKE $${n})`;
      params.push(`%${q}%`);
    }
    if (status) { where += ` AND sub.status = $${params.length + 1}`; params.push(status); }
    const total = Number((await db.query(`SELECT COUNT(*) AS c FROM submissions sub ${where}`, params)).rows[0].c);
    const pg = paginate(req.query.page, total, PAGE_SIZE);
    const works = (await db.query(`
      SELECT sub.*, s.title AS subject_title, a.title AS assignment_title,
             tu.full_name AS teacher_name, g.name AS group_name
      FROM submissions sub
      JOIN assignments a ON a.id = sub.assignment_id
      LEFT JOIN subjects s ON s.id = a.subject_id
      LEFT JOIN users tu ON tu.id = a.created_by
      LEFT JOIN groups g ON g.id = (SELECT st.group_id FROM students st WHERE st.user_id = sub.student_id LIMIT 1)
      ${where}
      ORDER BY sub.uploaded_at DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}
    `, [...params, pg.limit, pg.offset])).rows;
    const breadcrumb = [
      { label: 'Админка', href: '/admin' },
      { label: 'Студенты', href: '/admin/students' },
      { label: student.name },
    ];
    return renderWith(res, 'admin/detail/detail-student', {
      title: 'Студент: ' + student.name,
      student,
      works,
      q,
      status,
      breadcrumb,
      page: pg.page,
      pages: pg.pages,
      total,
      PAGE_SIZE,
    });
  })
);

router.get(
  '/admin/subjects/:id',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const subject = (await db.query(`
      SELECT s.*, assigned.full_name AS teacher_name, assigned.status AS teacher_status,
        (SELECT COUNT(*) FROM topics tp WHERE tp.subject_id = s.id AND tp.deleted_at IS NULL) AS topics_count,
          (SELECT COUNT(*) FROM assignments a WHERE a.subject_id = s.id AND a.deleted_at IS NULL) AS assignments_count,
          (SELECT COUNT(DISTINCT tg.group_id) FROM teacher_groups tg WHERE tg.subject_id = s.id AND tg.deleted_at IS NULL) AS groups_count
        FROM subjects s
        LEFT JOIN LATERAL (
        SELECT u.full_name, u.status FROM teacher_groups tg JOIN users u ON u.id = tg.teacher_id
        WHERE tg.subject_id = s.id AND tg.deleted_at IS NULL ORDER BY tg.id LIMIT 1
      ) assigned ON true
      WHERE s.id = $1 AND s.deleted_at IS NULL
    `, [id])).rows[0];
    if (!subject) return notFound(res, 'Предмет не найден.');
    // Темы предмета
    const tq = pickStr(req.query.q, 100);
    let tw = ' WHERE t.subject_id = $1 AND t.deleted_at IS NULL';
    const tparams = [id];
    if (tq) { const n = tparams.length + 1; tw += ` AND t.title ILIKE $${n}`; tparams.push(`%${tq}%`); }
    const tTotal = Number((await db.query(`SELECT COUNT(*) AS c FROM topics t ${tw}`, tparams)).rows[0].c);
    const tPg = paginate(req.query.page, tTotal, PAGE_SIZE);
    const topics = (await db.query(`
      SELECT t.*, s.title AS subject_title,
        a.title AS assignment_title
      FROM topics t
      JOIN subjects s ON s.id = t.subject_id
      LEFT JOIN assignments a ON a.id = t.assignment_id
      ${tw}
      ORDER BY t.position, t.id
      LIMIT $${tparams.length + 1} OFFSET $${tparams.length + 2}
    `, [...tparams, tPg.limit, tPg.offset])).rows;
    const groups = (await db.query(`
      SELECT DISTINCT g.*,
        (SELECT COUNT(*) FROM students st JOIN users u ON u.id = st.user_id
         WHERE st.group_id = g.id AND u.deleted_at IS NULL) AS students_count
      FROM teacher_groups tg
      JOIN groups g ON g.id = tg.group_id
      WHERE tg.subject_id = $1 AND tg.deleted_at IS NULL AND g.deleted_at IS NULL
      ORDER BY g.name
    `, [id])).rows;
    const breadcrumb = [
      { label: 'Админка', href: '/admin' },
      { label: 'Предметы', href: '/admin/subjects' },
      { label: subject.title },
    ];
    return renderWith(res, 'admin/detail/detail-subject', {
      title: 'Предмет: ' + subject.title,
      subject,
      topics,
      tTotal,
      tPage: tPg.page,
      tPages: tPg.pages,
      tQ: tq,
      groups,
      breadcrumb,
      PAGE_SIZE,
    });
  })
);

module.exports = router;