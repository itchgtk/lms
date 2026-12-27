/**
 * @file Управление контентом.
 * @module routes/admin/content
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkAdmin } = require('../shared/authz');
const {
  handler, renderWith, parseIdOr404, notFound, audit,
  redirectWith, appendQuery,
} = require('../shared/handlers');
const { safeRedirect } = require('../../utils/helpers');
const { paginate } = require('../shared/lists');
const lifecycle = require('../../utils/system/lifecycle');
const { sanitizeHtml } = require('../../utils/system/sanitize');

const PAGE_SIZE = 100;

function idFilter(v) {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Фильтры списка предметов — одни и те же для COUNT и выборки.
 * @returns {{where: string, params: Array}}
 */
function subjectFilters(q, status, teacherId) {
  let where = ' WHERE s.deleted_at IS NULL';
  const params = [];
  if (q) {
    const n = params.length + 1;
    where += ` AND (s.title ILIKE $${n} OR s.description ILIKE $${n})`;
    params.push(`%${q}%`);
  }
  if (status) { where += ` AND s.status = $${params.length + 1}`; params.push(status); }
  if (teacherId) {
    where += ` AND EXISTS (SELECT 1 FROM teacher_groups tg WHERE tg.subject_id = s.id AND tg.teacher_id = $${params.length + 1})`;
    params.push(teacherId);
  }
  return { where, params };
}

router.get(
  '/admin/subjects',
  checkAdmin,
  handler(async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 100);
    const status = ['active', 'finished'].includes(req.query.status) ? req.query.status : '';
    const teacherId = idFilter(req.query.teacher);
    const { where, params } = subjectFilters(q, status, teacherId);
    // COUNT один раз; фильтры не дублируются в двух местах.
    const total = Number((await db.query(
      `SELECT COUNT(*) AS c FROM subjects s ${where}`,
      params
    )).rows[0].c);
    const pg = paginate(req.query.page, total, PAGE_SIZE);
    const rows = (await db.query(
      `SELECT s.*, assigned.full_name AS teacher_name, assigned.status AS teacher_status,
              (SELECT COUNT(*) FROM topics tp WHERE tp.subject_id = s.id AND tp.deleted_at IS NULL) AS topics_count,
              (SELECT COUNT(*) FROM assignments a WHERE a.subject_id = s.id AND a.deleted_at IS NULL) AS assignments_count,
              (SELECT COUNT(DISTINCT tg.group_id) FROM teacher_groups tg WHERE tg.subject_id = s.id) AS groups_count
       FROM subjects s
       LEFT JOIN LATERAL (
         SELECT u.full_name, u.status FROM teacher_groups tg
         JOIN users u ON u.id = tg.teacher_id
         WHERE tg.subject_id = s.id ORDER BY tg.id LIMIT 1
       ) assigned ON true
       ${where}
       ORDER BY s.title
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pg.limit, pg.offset]
    )).rows;
    const [teachers, activeTeachers] = await Promise.all([
      db.query("SELECT id, full_name AS name FROM users WHERE role = 'teacher' AND deleted_at IS NULL ORDER BY full_name LIMIT 500").then((r) => r.rows),
      db.query("SELECT id, full_name AS name FROM users WHERE role = 'teacher' AND status = 'active' AND deleted_at IS NULL ORDER BY full_name LIMIT 500").then((r) => r.rows),
    ]);
    return renderWith(res, 'admin/content/subjects', {
      title: 'Все предметы',
      rows: rows.map((r) => {
        const html = sanitizeHtml(String(r.description || ''));
        const plain = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        return { ...r, description: html, description_plain: plain };
      }),
      q, status, teacherId, teachers, activeTeachers,
      deletedDone: req.query.deleted === '1',
      finishedDone: req.query.finished_done === '1',
      teacherChanged: req.query.teacher_changed === '1',
      page: pg.page, pages: pg.pages, total, PAGE_SIZE,
    });
  })
);

router.post(
  '/admin/subjects/:id/toggle-status',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return res.redirect('/admin/subjects');
    const s = (await db.query('SELECT id, status, title FROM subjects WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];
    if (!s) return res.redirect('/admin/subjects');
    const next = s.status === 'active' ? 'finished' : 'active';
    await lifecycle.setStatus('subjects', id, next);
    await audit(req, next === 'finished' ? 'subject.archive' : 'subject.unarchive',
      'subject', id, { title: s.title, by: 'admin' });
    return redirectWith(res, '/admin/subjects', { finished_done: 1 });
  })
);

router.post(
  '/admin/subjects/:id/change-teacher',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return res.redirect('/admin/subjects');
    const redirectTo = safeRedirect(req.body.redirect, '/admin/subjects');
    const subject = (await db.query(`SELECT s.id, s.title,
              (SELECT tg.teacher_id FROM teacher_groups tg WHERE tg.subject_id = s.id ORDER BY tg.id LIMIT 1) AS teacher_id
       FROM subjects s WHERE s.id = $1 AND s.deleted_at IS NULL`, [id])).rows[0];
    if (!subject) return notFound(res, 'Предмет не найден.');
    const newTeacherId = Number(req.body.teacher_id);
    if (!Number.isSafeInteger(newTeacherId) || newTeacherId < 1) {
      return res.redirect(redirectTo);
    }
    const newTeacher = (await db.query("SELECT id, full_name AS name FROM users WHERE id = $1 AND role = 'teacher' AND status = 'active' AND deleted_at IS NULL", [newTeacherId])).rows[0];
    if (!newTeacher) {
      return res.status(400).render('common/error', {
        title: 'Ошибка', message: 'Преподаватель не найден или завершён.',
      });
    }
    const messagesCount = (await db.query(
      `SELECT COUNT(*) AS c FROM messages m
       JOIN conversations c ON c.id = m.conversation_id AND c.kind = 'submission'
       JOIN submissions s ON s.id = c.submission_id
       JOIN assignments a ON a.id = s.assignment_id
       WHERE a.subject_id = $1 AND s.deleted_at IS NULL`,
      [subject.id]
    )).rows[0].c;
    const currentPeriods = (await db.query(
      'SELECT DISTINCT group_id, teacher_id FROM teacher_groups WHERE subject_id = $1', [subject.id]
    )).rows;
    const groupIds = currentPeriods.map((r) => r.group_id);
    const previousTeacherIds = [...new Set(currentPeriods.map((r) => Number(r.teacher_id)))];
    if (previousTeacherIds.length > 0 && previousTeacherIds.every((teacherId) => teacherId === newTeacherId)) {
      return res.redirect(redirectTo);
    }
    const oldTeachers = previousTeacherIds.length
      ? (await db.query('SELECT id, full_name AS name FROM users WHERE id = ANY($1::int[])', [previousTeacherIds])).rows
      : [];
    if (groupIds.length === 0) {
      return res.status(400).render('common/error', {
        title: 'Ошибка', message: 'У предмета нет активных периодов обучения для смены преподавателя.',
      });
    }
    let assignmentsCount = 0;
    let periodsUpdated = 0;
    let statusReadsCleared = 0;
    await db.transaction(async (client) => {
      if (previousTeacherIds.length > 0) {
        const del = await client.query(
          `DELETE FROM submission_status_reads
           WHERE user_id = ANY($1::int[])
             AND submission_id IN (
               SELECT s.id FROM submissions s
               JOIN assignments a ON a.id = s.assignment_id
               WHERE a.subject_id = $2 AND s.deleted_at IS NULL
             )`,
          [previousTeacherIds, subject.id]
        );
        statusReadsCleared = del.rowCount;
      }
      const periods = await client.query(
        `UPDATE teacher_groups SET teacher_id = $1
         WHERE subject_id = $2`,
        [newTeacher.id, subject.id]
      );
      periodsUpdated = periods.rowCount;
      assignmentsCount = Number((await client.query(
        'SELECT COUNT(*) AS c FROM assignments WHERE subject_id = $1 AND deleted_at IS NULL', [subject.id]
      )).rows[0].c);
    });
    await audit(req, 'subject.change_teacher', 'subject', subject.id, {
      title: subject.title,
      from_teacher_ids: previousTeacherIds,
      from_teacher_names: oldTeachers.map((teacher) => teacher.name),
      to_teacher_id: newTeacher.id,
      to_teacher_name: newTeacher.name,
      assignments: assignmentsCount,
      teaching_groups_updated: periodsUpdated,
      messages: messagesCount,
      group_ids: groupIds,
      status_reads_cleared: statusReadsCleared,
    });
    return res.redirect(appendQuery(redirectTo, { teacher_changed: 1 }));
  })
);

router.post(
  '/admin/subjects/:id/delete',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return res.redirect('/admin/subjects');
    const s = (await db.query('SELECT id, title FROM subjects WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];
    if (!s) return res.redirect('/admin/subjects');
    await lifecycle.softDelete('subjects', id);
    await audit(req, 'subject.delete', 'subject', id, {
      title: s.title, by: 'admin', mode: 'soft',
    });
    return redirectWith(res, '/admin/subjects', { deleted: 1 });
  })
);

router.post(
  '/admin/assignments/:id/toggle-status',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    const redirectTo = safeRedirect(req.body.redirect, '/admin/subjects');
    if (!id) return res.redirect(redirectTo);
    const a = (await db.query('SELECT id, title, status FROM assignments WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];
    if (!a) return res.redirect(redirectTo);
    const next = a.status === 'active' ? 'finished' : 'active';
    await lifecycle.setStatus('assignments', id, next);
    await audit(req, next === 'finished' ? 'assignment.archive' : 'assignment.unarchive',
      'assignment', id, { title: a.title, status: next, by: 'admin' });
    return redirectWith(res, redirectTo, { finished_done: 1 });
  })
);

router.get(
  '/admin/topics',
  checkAdmin,
  handler(async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 100);
    const subjectId = idFilter(req.query.subject);
    let where = ' WHERE t.deleted_at IS NULL';
    const params = [];
    if (q) {
      const n = params.length + 1;
      where += ` AND (t.title ILIKE $${n} OR t.description ILIKE $${n})`;
      params.push(`%${q}%`);
    }
    if (subjectId) { where += ` AND t.subject_id = $${params.length + 1}`; params.push(subjectId); }
    const total = Number((await db.query(
      `SELECT COUNT(*) AS c FROM topics t JOIN subjects s ON s.id = t.subject_id ${where}`, params
    )).rows[0].c);
    const pg = paginate(req.query.page, total, PAGE_SIZE);
    const rows = (await db.query(
      `       SELECT t.*, s.title AS subject_title,
              (SELECT tg.teacher_id FROM teacher_groups tg WHERE tg.subject_id = s.id ORDER BY tg.id LIMIT 1) AS teacher_id,
              s.id AS subject_id, a.title AS assignment_title
       FROM topics t
       JOIN subjects s ON s.id = t.subject_id
       LEFT JOIN assignments a ON a.id = t.assignment_id
       ${where}
       ORDER BY t.subject_id, t.position, t.id
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pg.limit, pg.offset]
    )).rows;
    const subjects = (await db.query('SELECT id, title FROM subjects WHERE deleted_at IS NULL ORDER BY title')).rows;
    return renderWith(res, 'admin/content/topics', {
      title: 'Все темы', rows, q, subjectId, subjects,
      deletedDone: req.query.deleted === '1',
      page: pg.page, pages: pg.pages, total, PAGE_SIZE,
    });
  })
);

router.post(
  '/admin/topics/:id/delete',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return res.redirect('/admin/topics');
    const t = (await db.query('SELECT id, title FROM topics WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];
    if (!t) return res.redirect('/admin/topics');
    const result = await lifecycle.softDeleteTopic(id);
    await audit(req, 'topic.delete', 'topic', id, {
      title: t.title, by: 'admin', mode: 'soft',
      assignment: result.assignmentAction || null,
    });
    return redirectWith(res, '/admin/topics', { deleted: 1 });
  })
);

router.get(
  '/admin/announcements',
  checkAdmin,
  handler(async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 100);
    const groupId = idFilter(req.query.group);
    let where = ' WHERE a.deleted_at IS NULL';
    const params = [];
    if (q) {
      const n = params.length + 1;
      where += ` AND (a.title ILIKE $${n} OR a.content ILIKE $${n})`;
      params.push(`%${q}%`);
    }
    if (groupId) { where += ` AND a.group_id = $${params.length + 1}`; params.push(groupId); }
    const total = Number((await db.query(
      `SELECT COUNT(*) AS c FROM announcements a ${where}`, params
    )).rows[0].c);
    const pg = paginate(req.query.page, total, PAGE_SIZE);
    const rows = (await db.query(
      `SELECT a.*, g.name AS group_name, u.full_name AS teacher_name
       FROM announcements a
       LEFT JOIN groups g ON g.id = a.group_id
       JOIN users u ON u.id = a.author_id
       ${where}
       ORDER BY a.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pg.limit, pg.offset]
    )).rows;
    const groups = (await db.query('SELECT id, name FROM groups WHERE deleted_at IS NULL ORDER BY name LIMIT 500')).rows;
    return renderWith(res, 'admin/content/announcements', {
      title: 'Все объявления', rows, q, groupId, groups,
      deletedDone: req.query.deleted === '1',
      page: pg.page, pages: pg.pages, total, PAGE_SIZE,
    });
  })
);

router.post(
  '/admin/announcements/:id/delete',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return res.redirect('/admin/announcements');
    const a = (await db.query('SELECT id, title FROM announcements WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];
    if (!a) return res.redirect('/admin/announcements');
    await db.query('UPDATE announcements SET deleted_at = CURRENT_TIMESTAMP WHERE id = $1 AND deleted_at IS NULL', [id]);
    await audit(req, 'announcement.delete', 'group_announcement', id, {
      title: a.title, by: 'admin', mode: 'soft',
    });
    return redirectWith(res, '/admin/announcements', { deleted: 1 });
  })
);

module.exports = router;