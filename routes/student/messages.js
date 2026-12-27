/**
 * @file Чаты и объявления студента.
 * @module routes/student/messages
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkStudent } = require('../shared/authz');
const { handler, renderWith, notFound, forbid } = require('../shared/handlers');
const { loadStudentRow } = require('../../services/loaders');
const { makeStudentGroupChatRouter } = require('../../services/chat-routes');

router.get(
  '/my-chats',
  checkStudent, loadStudentRow,
  handler(async (req, res) => {
    const me = req.me;
    const q = String(req.query.q || '').trim().slice(0, 100);
    if (!me.group_id) {
      return renderWith(res, 'student/messages/my-chats', {
        title: 'Групповые чаты',
        me, hasGroup: false, group: null, threads: [], q,
      });
    }
    const group = (await db.query(
      'SELECT id, name FROM groups WHERE id = $1 AND deleted_at IS NULL',
      [me.group_id]
    )).rows[0];
    if (!group) {
      return renderWith(res, 'student/messages/my-chats', {
        title: 'Групповые чаты',
        me, hasGroup: false, group: null, threads: [], q,
      });
    }
    let where = " WHERE tg.group_id = $2 AND tu.status = 'active' AND tu.deleted_at IS NULL";
    const params = [me.id, group.id];
    if (q) {
      const n = params.length + 1;
      where += ` AND tu.full_name ILIKE $${n}`;
      params.push(`%${q}%`);
    }
    const teachers = (await db.query(
      `SELECT t.user_id AS teacher_id, tu.full_name AS teacher_name,
              c.id AS thread_id, latest.created_at AS last_message_at,
              latest.text AS last_message,
              CASE WHEN latest.author_id = $1 THEN 'student' ELSE 'teacher' END AS last_sender_type,
              latest.author_name_snapshot AS last_sender_name,
              (SELECT COUNT(*) FROM messages msg
                LEFT JOIN conversation_reads cr ON cr.conversation_id = c.id AND cr.user_id = $1
                WHERE msg.conversation_id = c.id AND msg.deleted_at IS NULL
                  AND msg.author_id <> $1
                  AND (cr.last_read_at IS NULL OR msg.created_at > cr.last_read_at)) AS unread_count
       FROM teacher_groups tg
       JOIN teachers t ON t.user_id = tg.teacher_id
       JOIN users tu ON tu.id = t.user_id
       LEFT JOIN conversations c ON c.group_id = tg.group_id AND c.kind = 'group'
       LEFT JOIN LATERAL (
         SELECT m.created_at, m.text, m.author_id, m.author_name_snapshot
         FROM messages m WHERE m.conversation_id = c.id AND m.deleted_at IS NULL
         ORDER BY m.created_at DESC, m.id DESC LIMIT 1
       ) latest ON true
       ${where}
       GROUP BY t.user_id, tu.full_name, c.id, latest.created_at, latest.text,
                latest.author_id, latest.author_name_snapshot
       ORDER BY (latest.created_at IS NOT NULL) DESC, latest.created_at DESC, tu.full_name`,
      params
    )).rows;
    return renderWith(res, 'student/messages/my-chats', {
      title: 'Групповые чаты',
      me, hasGroup: true, group, threads: teachers, q,
    });
  })
);

async function loadMyThread(req, res, next) {
  const me = req.me;
  const gid = Number(req.params.groupId);
  const tid = Number(req.params.teacherId);
  if (!Number.isSafeInteger(gid) || gid < 1 || !Number.isSafeInteger(tid) || tid < 1) {
    return notFound(res, 'Чат не найден.');
  }
  if (!me.group_id || Number(me.group_id) !== gid) return forbid(res);
  const group = (await db.query(
    'SELECT id, name FROM groups WHERE id = $1 AND deleted_at IS NULL', [gid]
  )).rows[0];
  if (!group) return notFound(res, 'Группа не найдена.');
  const teacher = (await db.query(
    `SELECT t.user_id AS id, u.full_name AS name FROM teachers t
     JOIN users u ON u.id = t.user_id
     JOIN teacher_groups tg ON tg.teacher_id = t.user_id
     WHERE t.user_id = $1 AND tg.group_id = $2
       AND u.status = 'active' AND u.deleted_at IS NULL`,
    [tid, gid]
  )).rows[0];
  if (!teacher) return notFound(res, 'Преподаватель не ведёт эту группу.');
  req.group = group;
  req.teacher = teacher;
  next();
}

router.use(
  '/my-chats/:groupId/t/:teacherId',
  makeStudentGroupChatRouter({
    basePath: (req) => `/my-chats/${req.group.id}/t/${req.teacher.id}`,
    loadContext: [checkStudent, loadStudentRow, loadMyThread],
    getViewLocals: (req) => ({
      view: 'student/messages/group-chat',
      locals: (messages, q) => ({
        title: 'Чат с ' + req.teacher.name,
        me: req.me,
        group: req.group,
        teacher: req.teacher,
        messages, q,
        deletedMsgId: req.query.deleted ? Number(req.query.deleted) : null,
        basePath: `/my-chats/${req.group.id}/t/${req.teacher.id}`,
      }),
    }),
  })
);

router.get(
  '/my-announcements',
  checkStudent, loadStudentRow,
  handler(async (req, res) => {
    const me = req.me;
    const rows = (await db.query(
      `SELECT a.*, u.full_name AS teacher_name,
              CASE WHEN r.announcement_id IS NULL THEN 0 ELSE 1 END AS is_read
       FROM announcements a
       JOIN users u ON u.id = a.author_id
       LEFT JOIN announcement_reads r
         ON r.announcement_id = a.id AND r.user_id = $1
       WHERE a.group_id = $2 AND a.deleted_at IS NULL
       ORDER BY a.pinned DESC, a.created_at DESC, a.id DESC`,
      [me.id, me.group_id]
    )).rows;
    await db.query(
      `INSERT INTO announcement_reads (announcement_id, user_id)
       SELECT a.id, $2 FROM announcements a
       WHERE a.group_id = $1 AND a.deleted_at IS NULL
       ON CONFLICT DO NOTHING`,
      [me.group_id, me.id]
    );
    return renderWith(res, 'student/messages/announcements', {
      title: 'Объявления',
      me, announcements: rows,
    });
  })
);

module.exports = router;