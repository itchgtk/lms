/**
 * @file Уведомления о работах.
 * @module routes/teacher/works
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkTeacher } = require('../shared/authz');
const { handler, renderWith, audit } = require('../shared/handlers');
const { loadSubmissionAsTeacher } = require('../../services/loaders');
const { normalizeSort } = require('../shared/lists');
const { makeSubmissionChatRouter } = require('../../services/chat-routes');
const { getCountersCached } = require('../../utils/system/counters');
const { invalidateSessionCounters } = require('../../utils/system/session-counters');
const chat = require('../../services/chat-core');

const TEACHER_ALLOWED_STATUSES = new Set(['accepted', 'rejected']);
const AI_REJECTION_TEXT = [
  'Здравствуйте!',
  '',
  'Работа отклонена: по результатам проверки видно, что она выполнена с помощью искусственного интеллекта.',
  'Пожалуйста, выполните задание самостоятельно и отправьте новую версию.',
  'Если считаете, что это ошибка — напишите в этот чат.',
].join('\n');

async function markStatusRead(submissionId, teacherId, status) {
  try {
    await db.query(
      `INSERT INTO submission_status_reads (submission_id, user_id, visible_status)
       VALUES ($1, $2, $3) ON CONFLICT (submission_id, user_id) DO UPDATE
       SET visible_status = EXCLUDED.visible_status, read_at = CURRENT_TIMESTAMP`,
      [submissionId, teacherId, status]
    );
  } catch (e) {
    console.error('[markStatusRead:teacher]', e.message);
  }
}

const TEACHER_UNREAD_SQL = `(
  EXISTS (SELECT 1 FROM conversations c
           JOIN messages m ON m.conversation_id = c.id
           JOIN users author ON author.id = m.author_id
           LEFT JOIN conversation_reads cr ON cr.conversation_id = c.id AND cr.user_id = $1
           WHERE c.kind = 'submission' AND c.submission_id = s.id
             AND author.role = 'student' AND m.deleted_at IS NULL
             AND (cr.last_read_at IS NULL OR m.created_at > cr.last_read_at))
  OR (s.status = 'pending' AND NOT EXISTS (
      SELECT 1 FROM submission_status_reads r
      WHERE r.submission_id = s.id AND r.user_id = $1 AND r.visible_status = 'pending'))
)`;

function submissionLocals(req, messages, q) {
  return {
    title: req.submission.topic,
    submission: req.submission,
    messages, q,
  };
}

router.get(
  '/inbox',
  checkTeacher,
  handler(async (req, res) => {
    const tid = req.session.teacherId;
    const q = String(req.query.q || '').trim().slice(0, 100);
    const sort = normalizeSort(req.query.sort,
      ['date_desc', 'date_asc', 'name_asc', 'name_desc']);
    let where = ` WHERE s.deleted_at IS NULL
      AND EXISTS (SELECT 1 FROM submissions s2
                  JOIN students st2 ON st2.user_id = s2.student_id
                  JOIN teacher_groups tg ON tg.group_id = st2.group_id
                  WHERE s2.id = s.id AND tg.teacher_id = $1)`;
    where += " AND sj.status = 'active' AND sj.deleted_at IS NULL";
    where += ' AND g.deleted_at IS NULL';
    where += ` AND ${TEACHER_UNREAD_SQL}`;
    const params = [tid];
    if (q) {
      const n = params.length + 1;
      where += ` AND (s.topic ILIKE $${n} OR st.full_name ILIKE $${n} OR g.name ILIKE $${n} OR a.title ILIKE $${n})`;
      params.push(`%${q}%`);
    }
    const orderBy = sort === 'date_asc' ? 's.uploaded_at ASC, s.id ASC'
      : sort === 'name_asc' ? 'st.full_name ASC, s.id ASC'
      : sort === 'name_desc' ? 'st.full_name DESC, s.id DESC'
      : 's.uploaded_at DESC, s.id DESC';
    const rows = (await db.query(
      `SELECT s.id, s.topic, s.status, s.uploaded_at, s.ai_flag,
              st.full_name AS counterpart_name, g.name AS group_name, g.id AS group_id_raw, a.title AS assignment_title,
              FALSE AS ai_flag_unread,
              (SELECT COUNT(*) FROM conversations c
                JOIN messages m ON m.conversation_id = c.id
                JOIN users author ON author.id = m.author_id
                LEFT JOIN conversation_reads cr ON cr.conversation_id = c.id AND cr.user_id = $1
                WHERE c.kind = 'submission' AND c.submission_id = s.id
                  AND author.role = 'student' AND m.deleted_at IS NULL
                  AND (cr.last_read_at IS NULL OR m.created_at > cr.last_read_at)) AS unread_count,
              (s.status = 'pending' AND NOT EXISTS (
                SELECT 1 FROM submission_status_reads r
                WHERE r.submission_id = s.id AND r.user_id = $1 AND visible_status = 'pending'
              )) AS unread_status,
              (SELECT m.text FROM conversations c JOIN messages m ON m.conversation_id = c.id
                JOIN users author ON author.id = m.author_id
                WHERE c.kind = 'submission' AND c.submission_id = s.id
                  AND author.role = 'student' AND m.deleted_at IS NULL
                ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message,
              (SELECT m.created_at FROM conversations c JOIN messages m ON m.conversation_id = c.id
                JOIN users author ON author.id = m.author_id
                WHERE c.kind = 'submission' AND c.submission_id = s.id
                  AND author.role = 'student' AND m.deleted_at IS NULL
                ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_at
        FROM submissions s
        JOIN users st ON st.id = s.student_id
        JOIN students st2 ON st2.user_id = s.student_id
        JOIN groups g ON g.id = st2.group_id
        JOIN assignments a ON a.id = s.assignment_id
        JOIN subjects sj ON sj.id = a.subject_id
        ${where}
        ORDER BY ${orderBy}`,
      params
    )).rows;
    for (const r of rows) {
      r.unread_status = !!r.unread_status;
      r.ai_flag = !!r.ai_flag;
      r.open_url = `/g/${r.group_id_raw}/works/${r.id}`;
    }
    return renderWith(res, 'teacher/works/inbox', {
      title: 'Уведомления',
      rows, q, sort, unreadCount: rows.length,
    });
  })
);

router.get(
  '/g/:groupId/works/:id',
  checkTeacher, loadSubmissionAsTeacher,
  handler(async (req, res) => {
    await chat.markRead('submission', req.submission.id, 'teacher');
    await markStatusRead(req.submission.id, req.session.teacherId, req.submission.status);
    invalidateSessionCounters(req.session);
    try {
      const c = await getCountersCached(req.session, req.sessionID);
      res.locals.inboxCount = c.inboxCount;
    } catch (e) {
      console.error('[teacher/works counters]', e.message);
    }
    const q = String(req.query.q || '').trim().slice(0, 200);
    const messages = await chat.listMessages('submission', req.submission.id, { q });
    return renderWith(res, 'teacher/works/submission', submissionLocals(req, messages, q));
  })
);

router.post(
  '/g/:groupId/works/:id/status',
  checkTeacher, loadSubmissionAsTeacher,
  handler(async (req, res) => {
    const newStatus = String(req.body.status || '');
    const base = `/g/${req.submission.group_id}/works/${req.submission.id}`;
    if (!TEACHER_ALLOWED_STATUSES.has(newStatus)) return res.redirect(base);
    const prevStatus = req.submission.status;
    if (prevStatus === newStatus) return res.redirect(base);
    await db.transaction(async (client) => {
      if (newStatus === 'accepted') {
        // ai_flag / ai_flag_read_by_student — INTEGER.
        await client.query(
          `UPDATE submissions SET status = 'accepted', ai_flag = false WHERE id = $1`,
          [req.submission.id]
        );
      } else {
        await client.query('UPDATE submissions SET status = $1 WHERE id = $2',
          [newStatus, req.submission.id]);
      }
      await client.query('DELETE FROM submission_status_reads WHERE submission_id = $1',
        [req.submission.id]);
    });
    await audit(req, 'submission.status', 'submission', req.submission.id, {
      from: prevStatus, to: newStatus,
      student_id: req.submission.student_id, group_id: req.submission.group_id,
    });
    invalidateSessionCounters(req.session);
    return res.redirect(base);
  })
);

router.post(
  '/g/:groupId/works/:id/reject-ai',
  checkTeacher, loadSubmissionAsTeacher,
  handler(async (req, res) => {
    const base = `/g/${req.submission.group_id}/works/${req.submission.id}`;
    const prevStatus = req.submission.status;
    await db.transaction(async (client) => {
      // Флаги — INTEGER: только 0/1.
      await client.query(
        `UPDATE submissions SET status = 'rejected', ai_flag = true WHERE id = $1`,
        [req.submission.id]
      );
      await client.query('DELETE FROM submission_status_reads WHERE submission_id = $1',
        [req.submission.id]);
      let conversation = (await client.query(
        `SELECT id FROM conversations WHERE kind = 'submission' AND submission_id = $1`,
        [req.submission.id]
      )).rows[0];
      if (!conversation) {
        conversation = (await client.query(
          `INSERT INTO conversations (kind, submission_id) VALUES ('submission', $1) RETURNING id`,
          [req.submission.id]
        )).rows[0];
      }
      await client.query(
        `INSERT INTO messages (conversation_id, author_id, author_name_snapshot, text)
         VALUES ($1, $2, $3, $4)`,
        [conversation.id, req.session.teacherId, req.session.teacherName || '?????????????', AI_REJECTION_TEXT]
      );
    });
    await audit(req, 'submission.reject_ai', 'submission', req.submission.id, {
      from: prevStatus, to: 'rejected',
      student_id: req.submission.student_id, group_id: req.submission.group_id,
    });
    invalidateSessionCounters(req.session);
    return res.redirect(base);
  })
);

router.use(
  '/g/:groupId/works/:id',
  makeSubmissionChatRouter({
    basePath: (req) => `/g/${req.submission.group_id}/works/${req.submission.id}`,
    loadContext: [checkTeacher, loadSubmissionAsTeacher],
    canView: () => true,
    canWrite: (req) => req.submission.status !== 'accepted',
    getSender: (req) => ({
      type: 'teacher',
      id: req.session.teacherId,
      name: req.session.teacherName || 'Преподаватель',
    }),
    getViewLocals: (req) => ({
      view: 'teacher/works/submission',
      locals: (messages, q) => submissionLocals(req, messages, q),
    }),
  })
);

module.exports = router;