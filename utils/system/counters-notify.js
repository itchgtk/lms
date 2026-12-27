/**
 * @file Resolve normalized counters_update payloads and push refreshed counters.
 * @module utils/system/counters-notify
 */
'use strict';
const { refreshForUser } = require('./counters');
const getDb = () => require('../../database');

const FLUSH_DELAY_MS = 250;
const CONCURRENCY = 4;
const pending = new Set();
let flushTimer = null;
let flushing = false;

function mark(role, userId) {
  const id = Number(userId);
  if (Number.isSafeInteger(id) && id > 0) pending.add(`${role}:${id}`);
}
async function markAdmins() {
  const rows = (await getDb().query(
    "SELECT id FROM users WHERE role='admin' AND deleted_at IS NULL"
  )).rows;
  for (const row of rows) mark('admin', row.id);
}
async function markGroupStudents(groupId) {
  const rows = (await getDb().query(
    `SELECT DISTINCT user_id AS student_id FROM students WHERE group_id=$1`, [groupId]
  )).rows;
  for (const row of rows) mark('student', row.student_id);
}
async function markSubmission(submissionId) {
  const row = (await getDb().query(
    `SELECT s.user_id AS student_id,tg.teacher_id FROM submissions sub
     JOIN students s ON s.user_id=sub.student_id
     JOIN teacher_groups tg ON tg.group_id=s.group_id
     WHERE sub.id=$1`, [submissionId]
  )).rows[0];
  if (row) { mark('student', row.student_id); mark('teacher', row.teacher_id); }
}
async function markGroupConversation(groupId) {
  const db = getDb();
  const students = (await db.query(
    'SELECT DISTINCT user_id FROM students WHERE group_id=$1', [groupId]
  )).rows;
  const teachers = (await db.query(
    'SELECT DISTINCT teacher_id FROM teacher_groups WHERE group_id=$1', [groupId]
  )).rows;
  for (const row of students) mark('student', row.user_id);
  for (const row of teachers) mark('teacher', row.teacher_id);
}
async function resolveTargets(payload) {
  if (!payload || typeof payload !== 'object') return;
  const db = getDb();
  switch (payload.event) {
    case 'message': {
      const conversationId = Number(payload.conversation_id);
      if (!Number.isSafeInteger(conversationId) || conversationId < 1) return;
      const conversation = (await db.query(
        'SELECT kind,submission_id,group_id,user_id FROM conversations WHERE id=$1', [conversationId]
      )).rows[0];
      if (!conversation) return;
      if (conversation.kind === 'submission') await markSubmission(conversation.submission_id);
      else if (conversation.kind === 'group') await markGroupConversation(conversation.group_id);
      else if (conversation.kind === 'support') {
        const owner = (await db.query('SELECT role FROM users WHERE id=$1', [conversation.user_id])).rows[0];
        if (owner?.role === 'student' || owner?.role === 'teacher') mark(owner.role, conversation.user_id);
        await markAdmins();
      }
      return;
    }
    case 'submission':
      await markSubmission(payload.submission_id);
      return;
    case 'quiz_attempt': {
      const row = (await db.query(
        `SELECT qa.student_id FROM quiz_attempts qa WHERE qa.id=$1`, [payload.attempt_id]
      )).rows[0];
      if (row) mark('student', row.student_id);
      return;
    }
    case 'announcement': {
      const row = (await db.query(
        'SELECT group_id,subject_id FROM announcements WHERE id=$1', [payload.announcement_id]
      )).rows[0];
      if (!row) return;
      if (row.group_id != null) await markGroupStudents(row.group_id);
      else {
        const students = (await db.query(
          `SELECT DISTINCT s.user_id FROM students s WHERE s.group_id IN (SELECT tp.group_id FROM teacher_groups tp WHERE tp.subject_id=$1)`, [row.subject_id]
        )).rows;
        for (const student of students) mark('student', student.user_id);
      }
      return;
    }
    case 'pending_student': {
      const row = (await db.query(
        "SELECT u.id FROM users u JOIN students s ON s.user_id=u.id WHERE u.id=$1 AND u.role='student' AND u.deleted_at IS NULL",
        [payload.user_id]
      )).rows[0];
      if (row) await markAdmins();
      return;
    }
    case 'user_refresh': {
      const row = (await db.query(
        'SELECT role FROM users WHERE id=$1 AND deleted_at IS NULL', [payload.user_id]
      )).rows[0];
      if (row && ['admin','teacher','student'].includes(row.role)) mark(row.role,payload.user_id);
      return;
    }
    default:
      return;
  }
}
async function runPool(items, limit, worker) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      try { await worker(item); }
      catch (error) { console.error('[counters-notify] refresh:', error.message); }
    }
  }));
}
function schedule() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flush().catch((error) => console.error('[counters-notify] flush:', error.message));
  }, FLUSH_DELAY_MS);
  flushTimer.unref();
}
async function flush() {
  flushTimer = null;
  if (flushing) { schedule(); return; }
  flushing = true;
  const batch = [...pending];
  pending.clear();
  try {
    await runPool(batch, CONCURRENCY, async (key) => {
      const [role, id] = key.split(':');
      await refreshForUser(role, Number(id));
    });
  } finally {
    flushing = false;
    if (pending.size > 0) schedule();
  }
}
function handleNotifyEvent(payload) {
  if (!payload || typeof payload !== 'object') return;
  resolveTargets(payload).then(schedule)
    .catch((error) => console.error('[counters-notify] resolve:', error.message));
}

module.exports = { handleNotifyEvent, resolveTargets };
