/**
 * @file Корзина.
 * @module routes/admin/trash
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
const lifecycle = require('../../utils/system/lifecycle');

const TRASH_KINDS = [
  'teachers', 'students', 'groups', 'subjects',
  'assignments', 'topics', 'announcements', 'submissions',
];

const KIND_LABELS = Object.freeze({
  teachers: 'Преподаватели',
  students: 'Студенты',
  groups: 'Группы',
  subjects: 'Предметы',
  assignments: 'Задания',
  topics: 'Темы',
  announcements: 'Объявления',
  submissions: 'Работы',
});

// Все разделы корзины одним запросом (без 8 отдельных SELECT).
// concat_ws пропускает NULL — подзаголовок не теряется целиком.
const TRASH_SQL = `
  SELECT 'teachers'::text AS kind, u.id, u.full_name AS title, u.login AS subtitle, u.deleted_at
  FROM users u WHERE u.role = 'teacher' AND u.deleted_at IS NOT NULL
  UNION ALL
  SELECT 'students', u.id, u.full_name, concat_ws(' · ', u.login, g.name), u.deleted_at
  FROM users u JOIN students st ON st.user_id = u.id
  LEFT JOIN groups g ON g.id = st.group_id
  WHERE u.role = 'student' AND u.deleted_at IS NOT NULL
  UNION ALL
  SELECT 'groups', id, name, NULL::text, deleted_at
  FROM groups WHERE deleted_at IS NOT NULL
  UNION ALL
  SELECT 'subjects', s.id, s.title, u.full_name, s.deleted_at
  FROM subjects s LEFT JOIN users u ON u.id = s.created_by
  WHERE s.deleted_at IS NOT NULL
  UNION ALL
  SELECT 'assignments', a.id, a.title, s.title, a.deleted_at
  FROM assignments a LEFT JOIN subjects s ON s.id = a.subject_id
  WHERE a.deleted_at IS NOT NULL
  UNION ALL
  SELECT 'topics', t.id, t.title, s.title, t.deleted_at
  FROM topics t LEFT JOIN subjects s ON s.id = t.subject_id
  WHERE t.deleted_at IS NOT NULL
  UNION ALL
  SELECT 'announcements', a.id, a.title, g.name, a.deleted_at
  FROM announcements a LEFT JOIN groups g ON g.id = a.group_id
  WHERE a.deleted_at IS NOT NULL
  UNION ALL
  SELECT 'submissions', s.id, s.topic, concat_ws(' · ', u.full_name, s.status), s.deleted_at
  FROM submissions s
  JOIN users u ON u.id = s.student_id
  WHERE s.deleted_at IS NOT NULL
  ORDER BY deleted_at DESC, id DESC
`;

router.get(
  '/admin/trash',
  checkAdmin,
  handler(async (req, res) => {
    const rows = (await db.query(TRASH_SQL)).rows;
    const byKind = new Map();
    for (const r of rows) {
      if (!byKind.has(r.kind)) byKind.set(r.kind, []);
      byKind.get(r.kind).push(r);
    }
    // Порядок разделов — как в TRASH_KINDS, внутри — по deleted_at DESC из SQL.
    const groups = TRASH_KINDS
      .filter((kind) => byKind.has(kind))
      .map((kind) => ({ kind, label: KIND_LABELS[kind], rows: byKind.get(kind) }));
    return renderWith(res, 'admin/trash', {
      title: 'Корзина',
      groups, total: rows.length, KIND_LABELS,
      restored: req.query.restored === '1',
      purged: req.query.purged === '1',
      purgeErrors: req.query.err ? String(req.query.err).slice(0, 200) : null,
    });
  })
);

router.post(
  '/admin/trash/:kind/:id/restore',
  checkAdmin,
  handler(async (req, res) => {
    const kind = String(req.params.kind || '');
    const id = parseIdOr404(req, res, 'id');
    if (!id) return res.redirect('/admin/trash');
    if (!TRASH_KINDS.includes(kind)) return res.redirect('/admin/trash');
    let r;
    if (kind === 'teachers' || kind === 'students') {
      try {
        const role = kind === 'teachers' ? 'teacher' : 'student';
        const updated = await db.query('UPDATE users SET deleted_at = NULL WHERE id = $1 AND role = $2 AND deleted_at IS NOT NULL', [id, role]);
        r = { changes: updated.rowCount };
      } catch (e) {
        if (e.code === '23505') r = { changes: 0, error: 'unique_conflict' };
        else throw e;
      }
    } else if (kind === 'announcements') {
      const updated = await db.query('UPDATE announcements SET deleted_at = NULL WHERE id = $1 AND deleted_at IS NOT NULL', [id]);
      r = { changes: updated.rowCount };
    } else {
      r = await lifecycle.restore(kind, id);
    }
    if (r.changes) {
      await audit(req, `${kind.replace(/s$/, '')}.restore`, kind, id, { by: 'admin' });
      return redirectWith(res, '/admin/trash', { restored: 1 });
    }
    if (r.error === 'unique_conflict') {
      return redirectWith(res, '/admin/trash', {
        err: 'Нельзя восстановить: логин или название уже заняты активной записью.',
      });
    }
    return redirectWith(res, '/admin/trash', { restored: 1 });
  })
);

router.post(
  '/admin/trash/:kind/:id/hard-delete',
  checkAdmin,
  handler(async (req, res) => {
    const kind = String(req.params.kind || '');
    const id = parseIdOr404(req, res, 'id');
    if (!id) return res.redirect('/admin/trash');
    if (!TRASH_KINDS.includes(kind)) return res.redirect('/admin/trash');
    const row = kind === 'teachers' || kind === 'students'
      ? (await db.query('SELECT id, deleted_at FROM users WHERE id = $1 AND role = $2', [id, kind === 'teachers' ? 'teacher' : 'student'])).rows[0]
      : kind === 'announcements'
        ? (await db.query('SELECT id, deleted_at FROM announcements WHERE id = $1', [id])).rows[0]
        : await lifecycle.getRow(kind, id);
    if (!row) return notFound(res, 'Объект не найден.');
    if (!lifecycle.isDeleted(row)) {
      return res.redirect('/admin/trash');
    }
    let result;
    try {
      if (kind === 'teachers' || kind === 'students') {
        const role = kind === 'teachers' ? 'teacher' : 'student';
        const deleted = await db.query('DELETE FROM users WHERE id = $1 AND role = $2 AND deleted_at IS NOT NULL', [id, role]);
        result = { ok: deleted.rowCount > 0 };
      } else if (kind === 'groups') {
        const busy = (await db.query(
          `SELECT EXISTS (SELECT 1 FROM students WHERE group_id = $1)
           OR EXISTS (SELECT 1 FROM teacher_groups WHERE group_id = $1) AS busy`, [id]
        )).rows[0].busy;
        if (busy) result = { ok: false, reason: 'not_empty' };
        else {
          const deleted = await db.query('DELETE FROM groups WHERE id = $1 AND deleted_at IS NOT NULL', [id]);
          result = { ok: deleted.rowCount > 0 };
        }
      } else if (kind === 'announcements') {
        const deleted = await db.query('DELETE FROM announcements WHERE id = $1 AND deleted_at IS NOT NULL', [id]);
        result = { ok: deleted.rowCount > 0 };
      } else {
        result = await lifecycle.hardDelete(kind, id, { cleanupFiles: true });
      }
    } catch (e) {
      console.error(`[trash] hardDelete ${kind}#${id}:`, e);
      return redirectWith(res, '/admin/trash', {
        err: `${kind}#${id}: ${e.message || 'ошибка'}`,
      });
    }
    if (!result || result.ok === false) {
      const reason = result?.reason === 'not_empty'
        ? 'объект не пуст — hard-delete запрещён'
        : (result?.reason || 'не удалено');
      return redirectWith(res, '/admin/trash', {
        err: `${kind}#${id}: ${reason}`,
      });
    }
    await audit(req, `${kind.replace(/s$/, '')}.hard_delete`, kind, id, { by: 'admin' });
    return redirectWith(res, '/admin/trash', { purged: 1 });
  })
);

module.exports = router;