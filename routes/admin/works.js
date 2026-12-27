/**
 * @file Работы.
 * @module routes/admin/works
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
const { paginate } = require('../shared/lists');
const { WORK_STATUSES } = require('../../utils/data/statuses');
const { safeRedirect } = require('../../utils/helpers');
const lifecycle = require('../../utils/system/lifecycle');

const PAGE_SIZE = 50;
const STATUS_SET = new Set(Object.keys(WORK_STATUSES));

/** Целочисленный id из query-фильтра либо null. */
function idFilter(v) {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// ─── Детальная страница работы ────────────────────────────────
router.get(
  '/admin/works/:id',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const sub = (await db.query(`
      SELECT s.*, s.student_id AS student_id,
        su.full_name AS student_name, su.login AS student_login,
        tu.full_name AS teacher_name,
        g.name AS group_name,
        sub2.title AS assignment_title,
        sub3.title AS subject_title,
        (SELECT COUNT(*) FROM submission_files sf WHERE sf.submission_id = s.id) AS files_count
      FROM submissions s
      JOIN users su ON su.id = s.student_id
      JOIN students st ON st.user_id = su.id
      JOIN assignments sub2 ON sub2.id = s.assignment_id
      JOIN subjects sub3 ON sub3.id = sub2.subject_id
      JOIN users tu ON tu.id = sub3.created_by
      JOIN groups g ON g.id = st.group_id
      WHERE s.id = $1
    `, [id])).rows[0];
    if (!sub) return notFound(res, 'Работа не найдена.');
    const breadcrumb = [
      { label: 'Админка', href: '/admin' },
      { label: 'Работы', href: '/admin/works' },
      { label: sub.topic || 'Работа #' + sub.id },
    ];
    return renderWith(res, 'admin/detail/detail-work', {
      title: 'Работа #' + sub.id,
      sub,
      breadcrumb,
    });
  })
);

// ─── Список работ ─────────────────────────────────────────────
router.get(
  '/admin/works',
  checkAdmin,
  handler(async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 100);
    const status = STATUS_SET.has(req.query.status) ? req.query.status : '';
    const deleted = req.query.deleted === 'yes' ? 'yes'
      : (req.query.deleted === 'all' ? 'all' : 'no');
    const groupId = idFilter(req.query.group);
    const teacherId = idFilter(req.query.teacher);
    let where = ' WHERE 1=1';
    const params = [];
    if (q) {
      const n = params.length + 1;
      where += ` AND (s.topic ILIKE $${n} OR su.full_name ILIKE $${n} OR tu.full_name ILIKE $${n} OR g.name ILIKE $${n})`;
      params.push(`%${q}%`);
    }
    if (status) { where += ` AND s.status = $${params.length + 1}`; params.push(status); }
    if (deleted === 'no') where += ' AND s.deleted_at IS NULL';
    else if (deleted === 'yes') where += ' AND s.deleted_at IS NOT NULL';
    where += ' AND g.deleted_at IS NULL';
    if (groupId) { where += ` AND st.group_id = $${params.length + 1}`; params.push(groupId); }
    if (teacherId) { where += ` AND sub.created_by = $${params.length + 1}`; params.push(teacherId); }
    const from = `FROM submissions s
      JOIN users su ON su.id = s.student_id
      JOIN students st ON st.user_id = su.id
      JOIN assignments a ON a.id = s.assignment_id
      JOIN subjects sub ON sub.id = a.subject_id
      JOIN users tu ON tu.id = sub.created_by
      JOIN groups g ON g.id = st.group_id`;
    const total = Number((await db.query(`SELECT COUNT(*) AS c ${from} ${where}`, params)).rows[0].c);
    const pg = paginate(req.query.page, total, PAGE_SIZE);
    const rows = (await db.query(
      `SELECT s.*, su.full_name AS student_name, su.login AS student_login,
              tu.full_name AS teacher_name, g.name AS group_name,
              (SELECT COUNT(*) FROM submission_files sf WHERE sf.submission_id = s.id) AS files_count
       ${from} ${where}
       ORDER BY s.uploaded_at DESC, s.id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pg.limit, pg.offset]
    )).rows;
    const [groups, teachers] = await Promise.all([
      db.query('SELECT id, name FROM groups WHERE deleted_at IS NULL ORDER BY name LIMIT 500').then((r) => r.rows),
      db.query("SELECT u.id, u.full_name AS name FROM users u WHERE u.role = 'teacher' AND u.deleted_at IS NULL ORDER BY u.full_name LIMIT 500").then((r) => r.rows),
    ]);
    return renderWith(res, 'admin/works/list', {
      title: 'Все работы',
      rows, total, page: pg.page, pages: pg.pages, PAGE_SIZE,
      q, status, deleted, groupId, teacherId,
      groups, teachers, WORK_STATUSES,
      deletedDone: req.query.deleted_done === '1',
      statusDone: req.query.status_done === '1',
      restoreDone: req.query.restore_done === '1',
    });
  })
);

router.post(
  '/admin/works/:id/toggle-deleted',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    const redirectTo = safeRedirect(req.body.redirect, '/admin/works');
    if (!id) return res.redirect(redirectTo);
    const sub = (await db.query('SELECT id, deleted_at FROM submissions WHERE id = $1', [id])).rows[0];
    if (!sub) return res.redirect(redirectTo);
    if (sub.deleted_at) {
      await lifecycle.restore('submissions', id);
      await audit(req, 'submission.unarchive', 'submission', id, { by: 'admin' });
      return res.redirect(appendQuery(redirectTo, { restore_done: 1 }));
    }
    await lifecycle.softDelete('submissions', id);
    await audit(req, 'submission.archive', 'submission', id, { by: 'admin' });
    return res.redirect(appendQuery(redirectTo, { deleted_done: 1 }));
  })
);

router.post(
  '/admin/works/:id/delete',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    const redirectTo = safeRedirect(req.body.redirect, '/admin/works');
    if (!id) return res.redirect(redirectTo);
    const sub = (await db.query(
      'SELECT id, topic, membership_id FROM submissions WHERE id = $1 AND deleted_at IS NULL', [id]
    )).rows[0];
    if (!sub) return res.redirect(redirectTo);
    await lifecycle.softDelete('submissions', id);
    await audit(req, 'submission.delete', 'submission', id, {
      topic: sub.topic, student_id: sub.student_id, by: 'admin', mode: 'soft',
    });
    return res.redirect(appendQuery(redirectTo, { deleted_done: 1 }));
  })
);

router.post(
  '/admin/works/:id/status',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    const status = String(req.body.status || '');
    const redirectTo = safeRedirect(req.body.redirect, '/admin/works');
    if (!id || !STATUS_SET.has(status)) {
      return res.redirect(redirectTo);
    }
    const sub = (await db.query(
      'SELECT id, status FROM submissions WHERE id = $1 AND deleted_at IS NULL', [id]
    )).rows[0];
    if (!sub) return res.redirect(redirectTo);
    await db.transaction(async (client) => {
      if (status === 'accepted') {
        await client.query(
          `UPDATE submissions SET status = 'accepted', ai_flag = false
           WHERE id = $1`,
          [id]
        );
      } else {
        await client.query('UPDATE submissions SET status = $1 WHERE id = $2', [status, id]);
      }
      await client.query('DELETE FROM submission_status_reads WHERE submission_id = $1', [id]);
    });
    await audit(req, 'submission.status', 'submission', id, {
      from: sub.status, to: status, by: 'admin',
    });
    return res.redirect(appendQuery(redirectTo, { status_done: 1 }));
  })
);

module.exports = router;