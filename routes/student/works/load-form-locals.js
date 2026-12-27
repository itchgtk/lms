/**
 * @file Загрузка данных формы.
 * @module routes/student/works/load-form-locals
 */
'use strict';
const db = require('../../../database');
const { nowSql } = require('../../../utils/data/dates');
const attachments = require('../../../utils/file/attachments');
const { sanitizeHtml } = require('../../../utils/system/sanitize');

async function loadFormLocals(me, subjectId, assignmentId) {
  const assignment = (await db.query(
    `SELECT a.*, s.title AS subject_title, s.id AS subject_id, s.created_by AS teacher_id,
            s.status AS subject_status, u.full_name AS teacher_name, u.status AS teacher_status
     FROM assignments a
     JOIN subjects s ON s.id = a.subject_id
     JOIN users u ON u.id = s.created_by
     WHERE a.id = $1 AND s.id = $2 AND a.deleted_at IS NULL
       AND a.status IN ('active','finished')
       AND s.deleted_at IS NULL AND u.deleted_at IS NULL`,
    [assignmentId, subjectId]
  )).rows[0];
  if (!assignment) return null;

  const access = (await db.query(
    `SELECT
       EXISTS (SELECT 1 FROM teacher_groups
                WHERE subject_id = $1 AND group_id = $2) AS active_pair,
       (SELECT MAX(g.updated_at) FROM teacher_groups tg
         JOIN groups g ON g.id = tg.group_id
         WHERE tg.subject_id = $1 AND tg.group_id = $2) AS history_finished_at,
       EXISTS (SELECT 1 FROM submissions sub
                 WHERE sub.assignment_id = $3 AND sub.student_id = $4 AND sub.deleted_at IS NULL) AS has_subs`,
    [assignment.subject_id, me.group_id, assignmentId, me.id]
  )).rows[0];
  const activePair = !!access.active_pair;
  const historyFinishedAt = access.history_finished_at;
  if (!activePair && !historyFinishedAt && !access.has_subs) return null;

  const topic = (await db.query(
    'SELECT id, available_from, created_at FROM topics WHERE assignment_id = $1 AND deleted_at IS NULL LIMIT 1',
    [assignmentId]
  )).rows[0] || null;
  if (topic) {
    if (historyFinishedAt) {
      if (topic.created_at && topic.created_at > historyFinishedAt) return null;
      if (topic.available_from && topic.available_from > historyFinishedAt) return null;
    } else if (topic.available_from && topic.available_from > nowSql()) {
      return null;
    }
  }

  const [topicFiles, assignmentFiles, works] = await Promise.all([
    topic ? attachments.listAttachments('topic', topic.id) : Promise.resolve([]),
    attachments.listAttachments('assignment', assignmentId),
    db.query(
      `SELECT s.*,
              (SELECT COUNT(*) FROM conversations c
                JOIN messages m ON m.conversation_id = c.id
                JOIN users author ON author.id = m.author_id
                LEFT JOIN conversation_reads cr ON cr.conversation_id = c.id AND cr.user_id = $2
                WHERE c.kind = 'submission' AND c.submission_id = s.id
                  AND author.role = 'teacher' AND m.deleted_at IS NULL
                  AND (cr.last_read_at IS NULL OR m.created_at > cr.last_read_at)) AS unread_count,
              (SELECT COUNT(*) FROM submission_files sf WHERE sf.submission_id = s.id) AS files_count
       FROM submissions s
       WHERE s.assignment_id = $1 AND s.student_id = $2 AND s.deleted_at IS NULL
       ORDER BY s.uploaded_at DESC, s.id DESC`,
      [assignmentId, me.id]
    ).then((r) => r.rows),
  ]);
  if (topic) topic.attachments = topicFiles;
  assignment.attachments = assignmentFiles;

  const existing = works[0] || null;
  const existingFiles = existing
    ? await attachments.listAttachments('submission', existing.id)
    : [];

  const submitBlocked = me.group_status !== 'active'
    || assignment.status !== 'active'
    || assignment.subject_status !== 'active'
    || assignment.teacher_status !== 'active'
    || !activePair;

  let blockReason = null;
  if (submitBlocked) {
    if (assignment.status === 'finished') blockReason = 'assignment_finished';
    else if (assignment.subject_status !== 'active') blockReason = 'subject_finished';
    else if (assignment.teacher_status !== 'active') blockReason = 'teacher_finished';
    else if (me.group_status !== 'active') blockReason = 'group_finished';
    else if (!activePair) blockReason = 'not_in_group';
  }

  return {
    title: assignment.title,
    me,
    assignment: { ...assignment, description: sanitizeHtml(String(assignment.description || '')) },
    topic,
    works,
    existing,
    existingFiles,
    lastStatus: existing ? existing.status : null,
    hasAccepted: works.some((w) => w.status === 'accepted'),
    submitBlocked,
    blockReason,
    justUploaded: false,
    error: null,
    formData: null,
  };
}

module.exports = loadFormLocals;