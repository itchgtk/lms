/**
 * @file Входящие студента.
 * @module routes/student/works/inbox
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../../database');
const { checkStudent } = require('../../shared/authz');
const { handler, renderWith } = require('../../shared/handlers');
const { loadStudentRow } = require('../../../services/loaders');
const { normalizeSort } = require('../../shared/lists');
const { STUDENT_UNREAD_SQL, getStudentQuizNotifications } = require('./helpers');
const { getCountersCached } = require('../../../utils/system/counters');
const { invalidateSessionCounters } = require('../../../utils/system/session-counters');

router.get(
  '/my-inbox',
  checkStudent, loadStudentRow,
  handler(async (req, res) => {
    const me = req.me;
    invalidateSessionCounters(req.session);
    const q = String(req.query.q || '').trim().slice(0, 100);
    const filter = ['unread', 'rejected', 'accepted', 'quizzes'].includes(req.query.filter)
      ? req.query.filter : 'unread';
    const sort = normalizeSort(req.query.sort,
      ['date_desc', 'date_asc', 'name_asc', 'name_desc']);

    let quizRows = [];
    try {
      quizRows = await getStudentQuizNotifications(me.id);
    } catch (e) {
      console.error('[inbox quizzes]', e.message);
    }
    for (const r of quizRows) {
      r.kind = 'quiz';
      r.open_url = `/my-subjects/${r.subject_id}/topics/${r.topic_id}/quiz/attempt/${r.attempt_id}/result`;
    }

    if (filter === 'quizzes') {
      let qr = quizRows;
      if (q) {
        const qlc = q.toLowerCase();
        qr = qr.filter((r) =>
          String(r.quiz_title || '').toLowerCase().includes(qlc)
          || String(r.subject_title || '').toLowerCase().includes(qlc)
          || String(r.teacher_name || '').toLowerCase().includes(qlc));
      }
      const orderByQ = sort === 'date_asc'
        ? (a, b) => String(a.finished_at).localeCompare(String(b.finished_at))
        : sort === 'name_asc' ? (a, b) => String(a.quiz_title).localeCompare(String(b.quiz_title))
        : sort === 'name_desc' ? (a, b) => String(b.quiz_title).localeCompare(String(a.quiz_title))
        : (a, b) => String(b.finished_at).localeCompare(String(a.finished_at));
      qr.sort(orderByQ);
      return renderWith(res, 'student/works/inbox', {
        title: 'Уведомления',
        me, rows: [], counts: { unread: qr.length, rejected: 0, accepted: 0 },
        q, filter, sort, quizRows: qr,
      });
    }

    let where = ' WHERE s.student_id = $1 AND s.deleted_at IS NULL';
    where += " AND a.status = 'active' AND a.deleted_at IS NULL";
    where += " AND sj.status = 'active' AND sj.deleted_at IS NULL";
    where += " AND t.status = 'active' AND t.deleted_at IS NULL";
    where += ' AND g.deleted_at IS NULL';
    where += ` AND ${STUDENT_UNREAD_SQL}`;
    const params = [me.id];
    if (q) {
      const n = params.length + 1;
      where += ` AND (s.topic ILIKE $${n} OR t.full_name ILIKE $${n} OR a.title ILIKE $${n})`;
      params.push(`%${q}%`);
    }
    if (filter !== 'unread') {
      where += ` AND s.status = $${params.length + 1}`;
      params.push(filter);
    }
    const orderBy = sort === 'date_asc' ? 's.uploaded_at ASC, s.id ASC'
      : sort === 'name_asc' ? 't.full_name ASC, s.id ASC'
      : sort === 'name_desc' ? 't.full_name DESC, s.id DESC'
      : 's.uploaded_at DESC, s.id DESC';
    const rows = (await db.query(
      `SELECT s.id, s.topic, s.status, s.uploaded_at, sj.created_by AS teacher_id, g.name AS group_name,
              s.ai_flag, t.full_name AS counterpart_name,
              a.title AS assignment_title, sj.id AS subject_id, FALSE AS ai_flag_unread,
              (SELECT COUNT(*) FROM conversations c
                JOIN messages m ON m.conversation_id = c.id
                JOIN users author ON author.id = m.author_id
                LEFT JOIN conversation_reads cr ON cr.conversation_id = c.id AND cr.user_id = $1
                WHERE c.kind = 'submission' AND c.submission_id = s.id
                  AND author.role = 'teacher' AND m.deleted_at IS NULL
                  AND (cr.last_read_at IS NULL OR m.created_at > cr.last_read_at)) AS unread_count,
              (s.status IN ('accepted','rejected') AND NOT EXISTS (
                SELECT 1 FROM submission_status_reads r
                WHERE r.submission_id = s.id AND r.user_id = $1 AND r.visible_status = s.status
              )) AS unread_status,
              (SELECT m.text FROM conversations c JOIN messages m ON m.conversation_id = c.id
                JOIN users author ON author.id = m.author_id
                WHERE c.kind = 'submission' AND c.submission_id = s.id
                  AND author.role = 'teacher' AND m.deleted_at IS NULL
                ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message,
              (SELECT m.created_at FROM conversations c JOIN messages m ON m.conversation_id = c.id
                JOIN users author ON author.id = m.author_id
                WHERE c.kind = 'submission' AND c.submission_id = s.id
                  AND author.role = 'teacher' AND m.deleted_at IS NULL
                ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message_at
        FROM submissions s
        JOIN groups g ON g.id = (SELECT st.group_id FROM students st WHERE st.user_id = s.student_id LIMIT 1)
        JOIN assignments a ON a.id = s.assignment_id
        JOIN subjects sj ON sj.id = a.subject_id
        JOIN users t ON t.id = sj.created_by
        ${where}
        ORDER BY ${orderBy}`,
      params
    )).rows;
    for (const r of rows) {
      r.unread_status = !!r.unread_status;
      r.ai_flag = !!r.ai_flag;
      r.ai_flag_unread = false;
      r.open_url = `/t/${r.subject_id}/works/${r.id}`;
    }

    if (rows.length > 0) {
      const values = rows.map((r, i) => `($${i * 3 + 1}, $${i * 3 + 2}, $${i * 3 + 3})`).join(', ');
      const readParams = [];
      for (const r of rows) readParams.push(r.id, me.id, r.status);
      await db.query(
        `INSERT INTO submission_status_reads (submission_id, user_id, visible_status)
         VALUES ${values} ON CONFLICT (submission_id, user_id) DO UPDATE
         SET visible_status = EXCLUDED.visible_status, read_at = CURRENT_TIMESTAMP`,
        readParams
      );
      await db.query(
        `INSERT INTO conversation_reads (conversation_id, user_id, last_read_at)
         SELECT c.id, $1, CURRENT_TIMESTAMP FROM conversations c
         WHERE c.kind = 'submission' AND c.submission_id = ANY($2::int[])
         ON CONFLICT (conversation_id, user_id) DO UPDATE
         SET last_read_at = EXCLUDED.last_read_at`,
        [me.id, rows.map((r) => r.id)]
      );
    }

    const unreadQuizzes = quizRows.filter((r) => r.unread);
    if (unreadQuizzes.length > 0) {
      const values = unreadQuizzes.map((r, i) => `($${i * 2 + 1}, $${i * 2 + 2}, true)`).join(', ');
      const quizParams = [];
      for (const r of unreadQuizzes) quizParams.push(r.attempt_id, me.id);
      await db.query(
        `INSERT INTO quiz_attempt_reads (attempt_id, user_id, is_read)
         VALUES ${values} ON CONFLICT (attempt_id, user_id) DO UPDATE
         SET is_read = true, read_at = CURRENT_TIMESTAMP`,
        quizParams
      );
    }


    const counts = { unread: 0, rejected: 0, accepted: 0 };
    try {
      const result = (await db.query(
        `SELECT COUNT(*) FILTER (WHERE ${STUDENT_UNREAD_SQL}) AS unread,
                COUNT(*) FILTER (WHERE ${STUDENT_UNREAD_SQL} AND s.status = 'rejected') AS rejected,
                COUNT(*) FILTER (WHERE ${STUDENT_UNREAD_SQL} AND s.status = 'accepted') AS accepted
         FROM submissions s
         JOIN students st ON st.user_id = s.student_id
         JOIN groups g ON g.id = st.group_id
         JOIN assignments a ON a.id = s.assignment_id
         JOIN subjects sj ON sj.id = a.subject_id
         JOIN users t ON t.id = sj.created_by
         WHERE s.student_id = $1 AND s.deleted_at IS NULL
           AND a.status = 'active' AND a.deleted_at IS NULL
           AND sj.status = 'active' AND sj.deleted_at IS NULL
           AND t.status = 'active' AND t.deleted_at IS NULL AND g.deleted_at IS NULL`,
        [me.id]
      )).rows[0];
      const counters = await getCountersCached(req.session, req.sessionID);
      res.locals.navItems = (res.locals.navItems || []).map((item) => {
        if (!item.badge || item.badge !== 'inboxCount') return item;
        return { ...item, badgeValue: counters.inboxCount || 0 };
      });
      counts.unread = Number(result.unread || 0);
      counts.rejected = Number(result.rejected || 0);
      counts.accepted = Number(result.accepted || 0);
    } catch (e) {
      console.error('[inbox counts]', e.message);
    }

    const quizNotifRows = filter === 'unread' ? quizRows.filter((r) => r.unread) : [];
    if (filter === 'unread') counts.unread += quizNotifRows.length;

    let mergedRows;
    if (filter === 'unread') {
      const nameOf = (r) => String(r.counterpart_name || r.teacher_name || '');
      const dateOf = (r) => String(r.uploaded_at || r.last_message_at || r.finished_at || '');
      mergedRows = [...rows, ...quizNotifRows].sort((a, b) => {
        if (sort === 'name_asc') return nameOf(a).localeCompare(nameOf(b));
        if (sort === 'name_desc') return nameOf(b).localeCompare(nameOf(a));
        if (sort === 'date_asc') return dateOf(a).localeCompare(dateOf(b));
        return dateOf(b).localeCompare(dateOf(a));
      });
    } else {
      mergedRows = rows;
    }

    return renderWith(res, 'student/works/inbox', {
      title: 'Уведомления',
      me, rows: mergedRows, counts, q, filter, sort,
    });
  })
);

module.exports = router;