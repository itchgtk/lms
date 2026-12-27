/**
 * @file Корзина преподавателя.
 * @module routes/teacher/trash
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkTeacher } = require('../shared/authz');
const {
  handler, renderWith, parseIdOr404, audit, redirectWith,
} = require('../shared/handlers');
const lifecycle = require('../../utils/system/lifecycle');

const TRASH_KINDS = ['subjects', 'assignments', 'topics'];
const KIND_LABELS = Object.freeze({
  subjects: 'Предметы',
  assignments: 'Задания',
  topics: 'Темы',
});

const TRASH_SQL = `
  SELECT 'subjects'::text AS kind, id, title, NULL::text AS subtitle, deleted_at
  FROM subjects
  WHERE created_by = $1 AND deleted_at IS NOT NULL
  UNION ALL
  SELECT 'assignments', a.id, a.title, s.title, a.deleted_at
  FROM assignments a
  JOIN subjects s ON s.id = a.subject_id
  WHERE s.created_by = $1 AND a.deleted_at IS NOT NULL
  UNION ALL
  SELECT 'topics', t.id, t.title, s.title, t.deleted_at
  FROM topics t
  JOIN subjects s ON s.id = t.subject_id
  WHERE s.created_by = $1 AND t.deleted_at IS NOT NULL
  ORDER BY deleted_at DESC, id DESC
`;

router.get(
  '/trash',
  checkTeacher,
  handler(async (req, res) => {
    const rows = (await db.query(TRASH_SQL, [req.session.teacherId])).rows;
    const byKind = new Map();
    for (const r of rows) {
      if (!byKind.has(r.kind)) byKind.set(r.kind, []);
      byKind.get(r.kind).push(r);
    }
    // Порядок разделов — как в TRASH_KINDS, внутри — по deleted_at DESC из SQL.
    const groups = TRASH_KINDS
      .filter((kind) => byKind.has(kind))
      .map((kind) => ({ kind, label: KIND_LABELS[kind], rows: byKind.get(kind) }));
    return renderWith(res, 'teacher/trash', {
      title: 'Корзина',
      groups, total: rows.length, KIND_LABELS,
      restored: req.query.restored === '1',
      restoreErr: req.query.err ? String(req.query.err).slice(0, 200) : null,
    });
  })
);

router.post(
  '/trash/:kind/:id/restore',
  checkTeacher,
  handler(async (req, res) => {
    const kind = String(req.params.kind || '');
    const id = parseIdOr404(req, res, 'id');
    if (!id) return res.redirect('/trash');
    if (!TRASH_KINDS.includes(kind)) return res.redirect('/trash');
    const tid = req.session.teacherId;
    let row = null;
    if (kind === 'subjects') {
      row = (await db.query(
        'SELECT id FROM subjects WHERE id = $1 AND created_by = $2 AND deleted_at IS NOT NULL',
        [id, tid]
      )).rows[0];
    } else if (kind === 'assignments') {
      row = (await db.query(
        `SELECT a.id FROM assignments a JOIN subjects s ON s.id = a.subject_id
         WHERE a.id = $1 AND s.created_by = $2 AND a.deleted_at IS NOT NULL`,
        [id, tid]
      )).rows[0];
    } else if (kind === 'topics') {
      row = (await db.query(
        `SELECT t.id FROM topics t
         JOIN subjects s ON s.id = t.subject_id
         WHERE t.id = $1 AND s.created_by = $2 AND t.deleted_at IS NOT NULL`,
        [id, tid]
      )).rows[0];
    }
    if (!row) return res.redirect('/trash');
    const r = await lifecycle.restore(kind, id);
    if (r.changes) {
      await audit(req, `${kind.replace(/s$/, '')}.restore`, kind, id, { by: 'teacher' });
      return redirectWith(res, '/trash', { restored: 1 });
    }
    if (r.error === 'unique_conflict') {
      return redirectWith(res, '/trash', { err: 'Нельзя восстановить: название уже занято.' });
    }
    return redirectWith(res, '/trash', { restored: 1 });
  })
);

module.exports = router;