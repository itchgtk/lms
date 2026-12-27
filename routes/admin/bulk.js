/**
 * @file Массовые операции.
 * @module routes/admin/bulk
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkAdmin } = require('../shared/authz');
const { handler, audit } = require('../shared/handlers');
const lifecycle = require('../../utils/system/lifecycle');

const MAX_BULK = 200;

function normalizeIds(raw) {
  const arr = Array.isArray(raw) ? raw : (raw == null || raw === '' ? [] : [raw]);
  const out = [];
  const seen = new Set();
  for (const v of arr) {
    const n = Number(v);
    if (!Number.isSafeInteger(n) || n < 1) continue;
    if (seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

function backTo(req, params = {}) {
  const ref = String(req.get('referer') || '');
  let base = '/admin';
  let search = '';
  try {
    const u = new URL(ref, 'http://x');
    base = u.pathname || '/admin';
    search = u.search || '';
  } catch { /* ignore */ }
  if (!base.startsWith('/') || base.startsWith('//') || base.startsWith('/\\')) base = '/admin';
  const sp = new URLSearchParams(search);
  for (const [k, v] of Object.entries(params)) {
    if (v == null) continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return base + (s ? '?' + s : '');
}

function validateBulk(req) {
  const ids = normalizeIds(req.body.ids);
  if (ids.length === 0) return { error: backTo(req, { bulk_error: 'no_ids' }) };
  if (ids.length > MAX_BULK) {
    return { error: backTo(req, { bulk_error: 'too_many', bulk_limit: MAX_BULK }) };
  }
  return { ids };
}

async function softDeleteEntity(kind, id) {
  if (kind === 'teachers' || kind === 'students') {
    const role = kind === 'teachers' ? 'teacher' : 'student';
    const r = await db.query(
      'UPDATE users SET deleted_at = CURRENT_TIMESTAMP, session_version = session_version + 1 WHERE id = $1 AND role = $2 AND deleted_at IS NULL',
      [id, role]
    );
    return { changes: r.rowCount };
  }
  if (kind === 'announcements') {
    const r = await db.query('UPDATE announcements SET deleted_at = CURRENT_TIMESTAMP WHERE id = $1 AND deleted_at IS NULL', [id]);
    return { changes: r.rowCount };
  }
  return kind === 'topics' ? lifecycle.softDeleteTopic(id) : lifecycle.softDelete(kind, id);
}

async function setEntityStatus(entity, id, status, { rejectionReason = null } = {}) {
  if (entity === 'teachers' || entity === 'students') {
    const role = entity === 'teachers' ? 'teacher' : 'student';
    if (entity === 'students' && status === 'finished') {
      return db.transaction(async (client) => {
        const r = await client.query(
          `UPDATE users u SET status = 'finished'
           FROM students s WHERE u.id = s.user_id AND u.id = $1 AND u.role = $2 AND u.deleted_at IS NULL`, [id, role]
        );
        if (r.rowCount) await client.query("UPDATE students SET application_status = 'approved', approved_at = COALESCE(approved_at, CURRENT_TIMESTAMP), rejection_reason = NULL WHERE user_id = $1", [id]);
        return { changes: r.rowCount };
      });
    }
    if (entity === 'students' && status === 'rejected') {
      const r = await db.query(
        `UPDATE students st SET application_status = 'rejected', approved_at = NULL, rejection_reason = $3
         FROM users u WHERE u.id = st.user_id AND u.id = $1 AND u.role = $2 AND u.deleted_at IS NULL`,
        [id, role, String(rejectionReason || 'без указания причины').slice(0, 500)]
      );
      if (r.rowCount) await db.query("UPDATE users SET session_version = session_version + 1 WHERE id = $1 AND role = 'student'", [id]);
      return { changes: r.rowCount };
    }
    const r = await db.query('UPDATE users SET status = $1, session_version = session_version + 1 WHERE id = $2 AND role = $3 AND deleted_at IS NULL', [status, id, role]);
    return { changes: r.rowCount };
  }
  return lifecycle.setStatus(entity, id, status);
}

const BULK_ENTITY_TO_KIND = {
  teachers: 'teachers',
  students: 'students',
  groups: 'groups',
  subjects: 'subjects',
  topics: 'topics',
  works: 'submissions',
  announcements: 'announcements',
};

router.post(
  '/admin/bulk-delete',
  checkAdmin,
  handler(async (req, res) => {
    const entity = String(req.body.entity || '').trim();
    const kind = BULK_ENTITY_TO_KIND[entity];
    if (!kind) return res.redirect(backTo(req, { bulk_error: 'bad_entity' }));
    const v = validateBulk(req);
    if (v.error) return res.redirect(v.error);
    const { ids } = v;
    let deleted = 0;
    let failed = 0;
    for (const id of ids) {
      try {
        const r = await softDeleteEntity(kind, id);
        if (r.changes) {
          deleted++;
        } else {
          failed++;
        }
      } catch (e) {
        console.error(`[bulk:${entity}]`, id, e.message);
        failed++;
      }
    }
    await audit(req, `${kind.replace(/s$/, '')}.bulk_delete`, kind, null, {
      ids, deleted, failed, mode: 'soft',
    });
    return res.redirect(backTo(req, {
      bulk_done: 'delete',
      bulk_deleted: deleted,
      bulk_failed: failed || null,
    }));
  })
);

const FINISHABLE = new Set(['teachers', 'students', 'groups', 'subjects']);

router.post(
  '/admin/bulk-finish',
  checkAdmin,
  handler(async (req, res) => {
    const entity = String(req.body.entity || '').trim();
    if (!FINISHABLE.has(entity)) {
      return res.redirect(backTo(req, { bulk_error: 'bad_entity' }));
    }
    const v = validateBulk(req);
    if (v.error) return res.redirect(v.error);
    const { ids } = v;
    let updated = 0;
    for (const id of ids) {
      try {
        const r = await setEntityStatus(entity, id, 'finished');
        if (r.changes) updated++;
      } catch (e) {
        console.error(`[bulk-finish:${entity}]`, id, e.message);
      }
    }
    await audit(req, `${entity.replace(/s$/, '')}.bulk_finish`, entity, null, {
      ids, finished: updated,
    });
    return res.redirect(backTo(req, {
      bulk_done: 'finish',
      bulk_finished: updated,
    }));
  })
);

router.post(
  '/admin/bulk-activate',
  checkAdmin,
  handler(async (req, res) => {
    const entity = String(req.body.entity || '').trim();
    if (!FINISHABLE.has(entity)) {
      return res.redirect(backTo(req, { bulk_error: 'bad_entity' }));
    }
    const v = validateBulk(req);
    if (v.error) return res.redirect(v.error);
    const { ids } = v;
    let updated = 0;
    for (const id of ids) {
      try {
        const r = await setEntityStatus(entity, id, 'active');
        if (r.changes) updated++;
      } catch (e) {
        console.error(`[bulk-activate:${entity}]`, id, e.message);
      }
    }
    await audit(req, `${entity.replace(/s$/, '')}.bulk_activate`, entity, null, {
      ids, activated: updated,
    });
    return res.redirect(backTo(req, {
      bulk_done: 'activate',
      bulk_activated: updated,
    }));
  })
);

router.post(
  '/admin/bulk-approve',
  checkAdmin,
  handler(async (req, res) => {
    const v = validateBulk(req);
    if (v.error) return res.redirect(v.error);
    const { ids } = v;
    let ok = 0;
    let failed = 0;
    for (const id of ids) {
      try {
        const r = await db.query(
          `UPDATE students s SET application_status = 'approved', approved_at = CURRENT_TIMESTAMP, rejection_reason = NULL
           FROM users u WHERE s.user_id = u.id AND u.id = $1
             AND s.application_status IN ('pre_registered', 'pending') AND u.role = 'student' AND u.deleted_at IS NULL`
          [id]
        );
        if (r.rowCount) ok++; else failed++;
      } catch { failed++; }
    }
    await audit(req, 'student.bulk_approve', 'students', null, { ids, approved: ok, failed });
    return res.redirect(backTo(req, {
      bulk_done: 'approve',
      bulk_approved: ok,
      bulk_failed: failed || null,
    }));
  })
);

router.post(
  '/admin/bulk-reject',
  checkAdmin,
  handler(async (req, res) => {
    const v = validateBulk(req);
    if (v.error) return res.redirect(v.error);
    const { ids } = v;
    const reason = String(req.body.reason || '').trim().slice(0, 500) || 'без указания причины';
    let ok = 0;
    let failed = 0;
    for (const id of ids) {
      try {
        const r = await setEntityStatus('students', id, 'rejected', { rejectionReason: reason });
        if (r.changes) ok++; else failed++;
      } catch { failed++; }
    }
    await audit(req, 'student.bulk_reject', 'students', null, { ids, rejected: ok, failed, reason });
    return res.redirect(backTo(req, {
      bulk_done: 'reject',
      bulk_rejected: ok,
      bulk_failed: failed || null,
    }));
  })
);

module.exports = router;