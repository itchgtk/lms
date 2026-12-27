/**
 * @file Управление группами.
 * @module routes/admin/groups
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkAdmin } = require('../shared/authz');
const {
  handler, renderWith, parseIdOr404, notFound, audit,
  redirectWith,
} = require('../shared/handlers');
const { pickStr } = require('../shared/form');
const { normalizeSort, paginate } = require('../shared/lists');
const { safeRedirect } = require('../../utils/helpers');
const lifecycle = require('../../utils/system/lifecycle');

const PAGE_SIZE = 100;

function normalizeStatusFilter(v) {
  return ['active', 'finished', 'all'].includes(v) ? v : 'active';
}

router.get(
  '/admin/groups',
  checkAdmin,
  handler(async (req, res) => {
    const q = pickStr(req.query.q, 100);
    const status = normalizeStatusFilter(req.query.status);
    const sort = normalizeSort(req.query.sort, ['name_asc', 'name_desc', 'date_desc', 'date_asc']);
    let where = ' WHERE g.deleted_at IS NULL';
    const params = [];
    if (status === 'active') where += " AND g.status = 'active'";
    else if (status === 'finished') where += " AND g.status = 'finished'";
    if (q) { where += ` AND g.name ILIKE $${params.length + 1}`; params.push(`%${q}%`); }
    const orderBy = sort === 'name_desc' ? 'g.name DESC'
      : sort === 'date_desc' ? 'g.created_at DESC'
      : sort === 'date_asc' ? 'g.created_at ASC'
      : 'g.name ASC';
    const total = Number((await db.query(`SELECT COUNT(*) AS c FROM groups g ${where}`, params)).rows[0].c);
    const pg = paginate(req.query.page, total, PAGE_SIZE);
    const groups = (await db.query(
      `SELECT g.*,
              (SELECT COUNT(*) FROM students st
               WHERE st.group_id = g.id) AS students_count,
              (SELECT COUNT(DISTINCT tg.teacher_id) FROM teacher_groups tg
               WHERE tg.group_id = g.id) AS teachers_count,
              (SELECT COUNT(DISTINCT tg.subject_id) FROM teacher_groups tg
               WHERE tg.group_id = g.id) AS subjects_count,
              (SELECT COUNT(*) FROM submissions sub
               WHERE sub.group_id = g.id AND sub.deleted_at IS NULL) AS works_count,
              (SELECT COUNT(*) FROM announcements a WHERE a.group_id = g.id AND a.deleted_at IS NULL) AS announcements_count,
              (SELECT COUNT(*) FROM conversations c WHERE c.kind = 'group' AND c.group_id = g.id) AS threads_count
       FROM groups g
       ${where}
       ORDER BY ${orderBy}
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pg.limit, pg.offset]
    )).rows;
    const c = (await db.query(`
      SELECT COUNT(*) FILTER (WHERE status = 'active') AS active,
             COUNT(*) FILTER (WHERE status = 'finished') AS finished,
             COUNT(*) AS total
      FROM groups WHERE deleted_at IS NULL
    `)).rows[0];
    const counts = { active: Number(c.active), finished: Number(c.finished), all: Number(c.total) };
    return renderWith(res, 'admin/people/groups', {
      title: 'Группы',
      groups, q, status, sort, counts,
      created: req.query.created === '1',
      renamed: req.query.renamed === '1',
      finishedDone: req.query.finished_done === '1',
      deletedDone: req.query.deleted === '1',
      page: pg.page, pages: pg.pages, total, PAGE_SIZE,
    });
  })
);

router.post(
  '/admin/groups',
  checkAdmin,
  handler(async (req, res) => {
    const name = pickStr(req.body.name, 50);
    if (!name) {
      return res.status(400).render('common/error', {
        title: 'Ошибка', message: 'Укажите название группы.',
      });
    }
    if ((await db.query('SELECT id FROM groups WHERE name = $1 AND deleted_at IS NULL', [name])).rows[0]) {
      return res.status(400).render('common/error', {
        title: 'Ошибка', message: 'Группа с таким названием уже существует.',
      });
    }
    const r = await db.query("INSERT INTO groups (name, status) VALUES ($1, 'active') RETURNING id", [name]);
    await audit(req, 'group.create', 'group', Number(r.rows[0].id), { name });
    return redirectWith(res, '/admin/groups', { created: 1 });
  })
);

router.post(
  '/admin/groups/:id/rename',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const name = pickStr(req.body.name, 50);
    if (!name) {
      return res.status(400).render('common/error', {
        title: 'Ошибка', message: 'Название не может быть пустым.',
      });
    }
    const existing = (await db.query('SELECT id FROM groups WHERE name = $1 AND id <> $2 AND deleted_at IS NULL', [name, id])).rows[0];
    if (existing) {
      return res.status(400).render('common/error', {
        title: 'Ошибка', message: 'Группа с таким названием уже существует.',
      });
    }
    const group = (await db.query('SELECT id, name FROM groups WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];
    if (!group) return notFound(res, 'Группа не найдена.');
    if (group.name === name) {
      return res.redirect(safeRedirect(req.body.redirect, '/admin/groups'));
    }
    await db.query('UPDATE groups SET name = $1 WHERE id = $2', [name, id]);
    await audit(req, 'group.rename', 'group', id, { from: group.name, to: name });
    return res.redirect(safeRedirect(req.body.redirect, '/admin/groups?renamed=1'));
  })
);

router.post(
  '/admin/groups/:id/toggle-status',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const g = (await db.query('SELECT id, name, status FROM groups WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];
    if (!g) return notFound(res, 'Группа не найдена.');
    const next = g.status === 'active' ? 'finished' : 'active';
    await lifecycle.setStatus('groups', id, next);
    await audit(req, next === 'finished' ? 'group.archive' : 'group.unarchive',
      'group', id, { name: g.name, status: next });
    return redirectWith(res, '/admin/groups', { finished_done: 1 });
  })
);

router.post(
  '/admin/groups/:id/delete',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const g = (await db.query('SELECT id, name FROM groups WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];
    if (!g) return notFound(res, 'Группа не найдена.');
    await lifecycle.softDelete('groups', id);
    await audit(req, 'group.delete', 'group', id, { name: g.name, by: 'admin', mode: 'soft' });
    return redirectWith(res, '/admin/groups', { deleted: 1 });
  })
);

module.exports = router;