/**
 * @file Lifecycle operations for normalized users and content entities.
 * @module utils/system/lifecycle
 */
'use strict';
const db = require('../../database');
const cleanup = require('../storage/cleanup');

const KINDS = Object.freeze({
  teachers: { table: 'users', role: 'teacher', unique: 'login' },
  students: { table: 'users', role: 'student', unique: 'login' },
  groups: { table: 'groups', unique: 'name' },
  subjects: { table: 'subjects' },
  assignments: { table: 'assignments' },
  topics: { table: 'topics' },
  submissions: { table: 'submissions' },
  group_announcements: { table: 'announcements' },
});
const STATUS_ALLOWED = Object.freeze({
  teachers: ['active', 'finished'],
  students: ['pre_registered','pending','approved','rejected'],
  groups: ['active', 'finished'],
  subjects: ['active', 'finished'],
  assignments: ['draft', 'active', 'finished'],
  topics: ['draft', 'published', 'finished'],
  submissions: ['pending', 'accepted', 'rejected'],
  group_announcements: ['active', 'finished'],
});
function conf(kind) {
  const value = KINDS[String(kind)];
  if (!value) throw new Error(`Неизвестный тип объекта: ${kind}`);
  return value;
}
function kindWhere(kind, alias = '') {
  const c = conf(kind);
  return c.role ? `${alias ? `${alias}.` : ''}role='${c.role}'` : null;
}
async function getRow(kind, id, client = db) {
  const c = conf(kind);
  const roleFilter = kindWhere(kind);
  return (await client.query(
    `SELECT * FROM ${c.table} WHERE id=$1${roleFilter ? ` AND ${roleFilter}` : ''}`,
    [id]
  )).rows[0] || null;
}
const isDeleted = (row) => !!(row && row.deleted_at);

async function softDelete(kind, id) {
  const c = conf(kind);
  const roleFilter = kindWhere(kind);
  const r = await db.query(
    `UPDATE ${c.table} SET deleted_at=CURRENT_TIMESTAMP
     WHERE id=$1 AND deleted_at IS NULL${roleFilter ? ` AND ${roleFilter}` : ''}`, [id]
  );
  return { changes: r.rowCount };
}

async function restore(kind, id) {
  const c = conf(kind);
  const row = await getRow(kind, id);
  if (!row || !row.deleted_at) return { changes: 0 };
  if (c.unique) {
    const roleFilter = c.unique === 'login' ? null : kindWhere(kind,'other');
    const normalized = c.unique === 'login' ? `lower(other.${c.unique})=lower($1)` : `other.${c.unique}=$1`;
    const clash = (await db.query(
      `SELECT id FROM ${c.table} other WHERE ${normalized} AND id<>$2 AND deleted_at IS NULL${roleFilter ? ` AND ${roleFilter}` : ''} LIMIT 1`,
      [row[c.unique], id]
    )).rows[0];
    if (clash) return { changes: 0, error: 'unique_conflict' };
  }
  if (kind === 'topics' || kind === 'assignments') {
    const parent = (await db.query('SELECT deleted_at FROM subjects WHERE id=$1', [row.subject_id])).rows[0];
    if (!parent || parent.deleted_at) return { changes: 0, error: 'parent_deleted' };
  }
  const roleFilter = kindWhere(kind);
  const r = await db.query(
    `UPDATE ${c.table} SET deleted_at=NULL WHERE id=$1 AND deleted_at IS NOT NULL${roleFilter ? ` AND ${roleFilter}` : ''}`,
    [id]
  );
  return { changes: r.rowCount };
}

async function setStatus(kind, id, status, { rejectionReason = null } = {}) {
  const c = conf(kind);
  if (!(STATUS_ALLOWED[String(kind)] || []).includes(status)) {
    throw new Error(`Недопустимый статус ${status} для ${kind}`);
  }
  if (kind === 'students') {
    const reason=status==='rejected'
      ? String(rejectionReason || 'без указания причины').slice(0,500) : null;
    const changed=await db.query(
      `UPDATE students SET application_status=$1,
         approved_at=CASE WHEN $1='approved' THEN COALESCE(approved_at,CURRENT_TIMESTAMP) ELSE NULL END,
         rejection_reason=CASE WHEN $1='rejected' THEN $3 ELSE NULL END
       WHERE user_id=$2 AND EXISTS(
         SELECT 1 FROM users WHERE id=$2 AND role='student' AND deleted_at IS NULL)`,
      [status,id,reason]
    );
    return { changes: changed.rowCount };
  }
  const roleFilter = kindWhere(kind);
  const r = await db.query(
    `UPDATE ${c.table} SET status=$1 WHERE id=$2 AND deleted_at IS NULL${roleFilter ? ` AND ${roleFilter}` : ''}`,
    [status, id]
  );
  return { changes: r.rowCount };
}

async function isEmptyForHardDelete(kind, id) {
  if (kind !== 'groups') return true;
  const row = (await db.query(
    `SELECT EXISTS(SELECT 1 FROM students WHERE group_id=$1)
       OR EXISTS(SELECT 1 FROM teacher_groups WHERE group_id=$1) AS busy`, [id]
  )).rows[0];
  return !row.busy;
}
const CLEANUP = {
  students: cleanup.cleanupStudentFiles,
  teachers: cleanup.cleanupTeacherFiles,
  subjects: cleanup.cleanupSubjectFiles,
  assignments: cleanup.cleanupAssignmentFiles,
  topics: cleanup.cleanupTopicFiles,
  submissions: cleanup.cleanupSubmissionFiles,
};
async function hardDelete(kind, id, { cleanupFiles = false } = {}) {
  const c = conf(kind);
  const row = await getRow(kind, id);
  if (!row) return { ok: false, reason: 'not_found' };
  if (!(await isEmptyForHardDelete(kind, id))) return { ok: false, reason: 'not_empty' };
  let refs = [];
  if (cleanupFiles && CLEANUP[kind]) {
    const cascade = require('../storage/cascade');
    const collect = {
      students: cascade.collectStudentFiles,
      teachers: cascade.collectTeacherFiles,
      subjects: cascade.collectSubjectFiles,
      assignments: cascade.collectAssignmentFiles,
      topics: cascade.collectTopicFiles,
      submissions: cascade.collectSubmissionFiles,
    }[kind];
    refs = await collect(db, id);
  }
  const roleFilter = kindWhere(kind);
  await db.query(
    `DELETE FROM ${c.table} WHERE id=$1${roleFilter ? ` AND ${roleFilter}` : ''}`, [id]
  );
  if (refs.length > 0) await cleanup.unlinkRefs(refs);
  if (cleanupFiles && kind === 'topics') await cleanup.cleanupTopicImages(db, id);
  return { ok: true };
}

async function softDeleteTopic(id) {
  const topic = await getRow('topics', id);
  if (!topic || topic.deleted_at) return { changes: 0, assignmentAction: null };
  let assignmentAction = null;
  await db.transaction(async (client) => {
    await client.query('UPDATE topics SET deleted_at=CURRENT_TIMESTAMP WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!topic.assignment_id) return;
    const other = (await client.query(
      'SELECT 1 FROM topics WHERE assignment_id=$1 AND id<>$2 AND deleted_at IS NULL LIMIT 1',
      [topic.assignment_id, id]
    )).rows[0];
    if (other) return;
    const subs = (await client.query(
      'SELECT 1 FROM submissions WHERE assignment_id=$1 AND deleted_at IS NULL LIMIT 1', [topic.assignment_id]
    )).rows[0];
    if (subs) {
      await client.query("UPDATE assignments SET status='finished' WHERE id=$1", [topic.assignment_id]);
      assignmentAction = 'finished';
    } else {
      await client.query('UPDATE assignments SET deleted_at=CURRENT_TIMESTAMP WHERE id=$1 AND deleted_at IS NULL', [topic.assignment_id]);
      assignmentAction = 'deleted';
    }
  });
  return { changes: 1, assignmentAction };
}
module.exports = {
  KINDS, getRow, isDeleted, softDelete, softDeleteTopic, restore, setStatus, hardDelete,
};
