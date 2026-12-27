/**
 * @file Чаты преподавателя.
 * @module routes/teacher/messages
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkTeacher } = require('../shared/authz');
const {
  handler, renderWith, parseIdOr404, forbid, audit, redirectWith,
} = require('../shared/handlers');
const { pickStr, pickBool } = require('../shared/form');
const { loadGroupAsTeacher } = require('../../services/loaders');
const chat = require('../../services/chat-core');
const { ensureGroupThread } = require('../../services/chat-routes');
const { invalidateSessionCounters } = require('../../utils/system/session-counters');
const { uploadChatAttachment, sendChatMessage } = require('../../services/chat-upload');
const { deleteChatFile, saveChatFile } = require('../../utils/storage/chat-files');
const { chatRateLimit } = require('../../middleware/rateLimit');
const { supportUpload } = require('../support-image');
const { isValidImageBuffer } = require('../../utils/file/file-signature');
const filesPolicy = require('../../config/files');

function forbidGroup(res) {
  return res.status(403).render('common/error', {
    title: 'Доступ запрещён',
    message: 'Вы не ведёте эту группу. Чтобы получить доступ, отметьте '
      + 'её как «Моя группа» в разделе «Группы».',
    backUrl: '/groups',
    backLabel: '← К группам',
  });
}

function jsonForbidden(res, message = 'Доступ запрещён.') {
  return res.status(403).json({ ok: false, error: 'forbidden', message });
}

function imageUploadMw(req, res, next) {
  supportUpload.single('image')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          ok: false, error: 'file_too_large',
          message: `Файл больше ${filesPolicy.SUPPORT_IMAGE_MAX_MB} МБ`,
        });
      }
      return res.status(400).json({
        ok: false, error: 'upload_failed', message: err.message || 'Ошибка загрузки',
      });
    }
    next();
  });
}

function validateChatImage(req, res) {
  if (!req.file || !req.file.buffer) {
    res.status(400).json({ ok: false, error: 'no_file', message: 'Файл не передан' });
    return null;
  }
  const ext = filesPolicy.extOf(req.file.originalname);
  const mime = filesPolicy.getMimeType(req.file.originalname);
  if (!filesPolicy.IMAGE_EXTENSIONS.includes(ext)
    || !filesPolicy.isAllowedImageMime(mime)
    || !isValidImageBuffer(req.file.buffer, mime)) {
    res.status(400).json({
      ok: false, error: 'invalid_image_type',
      message: 'Недопустимый формат. Разрешены: '
        + filesPolicy.formatExtList(filesPolicy.IMAGE_EXTENSIONS),
    });
    return null;
  }
  return mime;
}

async function removeChatFile(relPath) {
  if (relPath) await deleteChatFile(relPath);
}

async function loadOwnAnnouncement(req, res, next) {
  if (!req.isSubscribed) return forbidGroup(res);
  const id = parseIdOr404(req, res, 'id');
  if (!id) return;
  const a = (await db.query(
    'SELECT * FROM announcements WHERE id = $1 AND group_id = $2 AND deleted_at IS NULL',
    [id, req.group.id]
  )).rows[0];
  if (!a) return res.redirect(`/g/${req.group.id}/announcements`);
  if (Number(a.author_id) !== Number(req.session.teacherId)) {
    return forbid(res, 'Изменять объявление может только его автор или администратор.');
  }
  req.announcement = a;
  next();
}

router.get(
  '/my-group-chats',
  checkTeacher,
  handler(async (req, res) => {
    const tid = req.session.teacherId;
    const q = pickStr(req.query.q, 100);
    let where = ' WHERE tg.teacher_id = $1 AND g.deleted_at IS NULL';
    const params = [tid];
    if (q) {
      const n = params.length + 1;
      where += ` AND g.name ILIKE $${n}`;
      params.push(`%${q}%`);
    }
    const rows = (await db.query(
      `SELECT DISTINCT g.id AS group_id, g.name AS group_name, g.status AS group_status,
              c.id AS thread_id, latest.created_at AS last_message_at,
              (SELECT COUNT(*) FROM students st
                WHERE st.group_id = g.id) AS students_count,
              (SELECT COUNT(*) FROM messages gm
                WHERE gm.conversation_id = c.id AND gm.deleted_at IS NULL) AS messages_count,
              latest.text AS last_message,
              CASE WHEN latest.author_id = $1 THEN 'teacher' ELSE 'student' END AS last_sender_type,
              latest.author_name_snapshot AS last_sender_name,
              (SELECT COUNT(*) FROM messages gm
                LEFT JOIN conversation_reads cr
                  ON cr.conversation_id = gm.conversation_id AND cr.user_id = $1
                WHERE gm.conversation_id = c.id AND gm.deleted_at IS NULL
                  AND gm.author_id <> $1
                  AND (cr.last_read_at IS NULL OR gm.created_at > cr.last_read_at)
              ) AS unread_count
       FROM teacher_groups tg
       JOIN groups g ON g.id = tg.group_id
       LEFT JOIN conversations c ON c.group_id = tg.group_id AND c.kind = 'group'
       LEFT JOIN LATERAL (
         SELECT m.created_at, m.text, m.author_id, m.author_name_snapshot
         FROM messages m WHERE m.conversation_id = c.id AND m.deleted_at IS NULL
         ORDER BY m.created_at DESC, m.id DESC LIMIT 1
       ) latest ON true
               ${where}
             ORDER BY last_message_at DESC NULLS LAST, group_name`,
            params
    )).rows;
    const totalUnread = rows.reduce((sum, r) => sum + Number(r.unread_count || 0), 0);
    return renderWith(res, 'teacher/messages/chats', {
      title: 'Групповые чаты', chats: rows, q, totalUnread,
    });
  })
);

router.get(
  '/g/:groupId/chat',
  checkTeacher,
  handler(async (req, res) => {
    const gid = Number(req.params.groupId);
    if (!Number.isSafeInteger(gid) || gid < 1) return res.status(404).render('common/error', { title: 'Не найдено', message: 'Группа не найдена.' });
    const group = (await db.query(
      'SELECT * FROM groups WHERE id = $1 AND deleted_at IS NULL', [gid]
    )).rows[0];
    if (!group) return res.status(404).render('common/error', { title: 'Не найдено', message: 'Группа не найдена.' });
    const sub = (await db.query(
      'SELECT 1 FROM teacher_groups WHERE teacher_id = $1 AND group_id = $2',
      [req.session.teacherId, gid]
    )).rows[0];
    if (!sub) return forbidGroup(res);
    req.group = group;
    req.isSubscribed = true;
    await ensureGroupThread(gid, req.session.teacherId);
    const messages = await chat.listMessages('group', gid);
    return renderWith(res, 'teacher/messages/group-chat', {
      title: 'Групповой чат: ' + group.name,
      group,
      messages,
      q: '',
      deletedMsgId: null,
      cleared: false,
      basePath: `/g/${group.id}/chat`,
    });
  })
);

router.get(
  '/g/:groupId/chat/messages.json',
  checkTeacher,
  handler(async (req, res) => {
    const gid = Number(req.params.groupId);
    if (!Number.isSafeInteger(gid) || gid < 1) return jsonForbidden(res, 'Группа не найдена.');
    const group = (await db.query(
      'SELECT * FROM groups WHERE id = $1 AND deleted_at IS NULL', [gid]
    )).rows[0];
    if (!group) return jsonForbidden(res, 'Группа не найдена.');
    const sub = (await db.query(
      'SELECT 1 FROM teacher_groups WHERE teacher_id = $1 AND group_id = $2',
      [req.session.teacherId, gid]
    )).rows[0];
    if (!sub) return jsonForbidden(res);
    await ensureGroupThread(gid, req.session.teacherId);
    await chat.markRead('group', gid, 'teacher', req.session.teacherId);
    invalidateSessionCounters(req.session);
    const q = pickStr(req.query.q, 200);
    res.set('Cache-Control', 'no-store');
    return res.json({ ok: true, messages: await chat.listMessages('group', gid, { q }) });
  })
);

router.post(
  ['/g/:groupId/chat/messages', '/g/:groupId/chat'],
  checkTeacher, loadGroupAsTeacher,
  (req, res, next) => req.isSubscribed ? next() : forbidGroup(res),
  chatRateLimit('chat_msg'),
  uploadChatAttachment,
  handler(async (req, res) => {
    const sender = { id: req.session.teacherId, name: req.session.teacherName || 'Преподаватель' };
    if (!await sendChatMessage(req, res, 'group', req.group.id, sender)) return;
    invalidateSessionCounters(req.session);
    return res.redirect('/g/' + req.group.id + '/chat');
  })
);

router.post(
  '/g/:groupId/chat/messages/:mid/delete',
  checkTeacher,
  handler(async (req, res) => {
    const gid = Number(req.params.groupId);
    if (!Number.isSafeInteger(gid) || gid < 1) return res.redirect('/g/' + gid + '/chat');
    const group = (await db.query(
      'SELECT * FROM groups WHERE id = $1 AND deleted_at IS NULL', [gid]
    )).rows[0];
    if (!group) return res.redirect('/g/' + gid + '/chat');
    const sub = (await db.query(
      'SELECT 1 FROM teacher_groups WHERE teacher_id = $1 AND group_id = $2',
      [req.session.teacherId, gid]
    )).rows[0];
    if (!sub) return res.redirect('/g/' + gid + '/chat');
    const thread = await ensureGroupThread(gid, req.session.teacherId);
    const mid = Number(req.params.mid);
    if (!Number.isSafeInteger(mid) || mid < 1) return res.redirect('/g/' + gid + '/chat');
    const m = (await db.query(
      `SELECT m.*, u.role AS sender_type, m.author_id AS sender_id
       FROM messages m JOIN users u ON u.id = m.author_id
       WHERE m.id = $1 AND m.conversation_id = $2`,
      [mid, thread.id]
    )).rows[0];
    if (!m || !chat.canDeleteGroupMessage(m, 'teacher', req.session.teacherId)) {
      return res.redirect('/g/' + gid + '/chat');
    }
    const result = await chat.softDelete('group', mid, 'teacher', req.session.teacherId);
    await removeChatFile(result?.file_path);
    invalidateSessionCounters(req.session);
    return res.redirect('/g/' + gid + '/chat?deleted=' + mid);
  })
);

router.post(
  '/g/:groupId/chat/clear',
  checkTeacher,
  handler(async (req, res) => {
    const gid = Number(req.params.groupId);
    if (!Number.isSafeInteger(gid) || gid < 1) return res.redirect('/g/' + gid + '/chat');
    const group = (await db.query(
      'SELECT * FROM groups WHERE id = $1 AND deleted_at IS NULL', [gid]
    )).rows[0];
    if (!group) return res.redirect('/g/' + gid + '/chat');
    const sub = (await db.query(
      'SELECT 1 FROM teacher_groups WHERE teacher_id = $1 AND group_id = $2',
      [req.session.teacherId, gid]
    )).rows[0];
    if (!sub) return res.redirect('/g/' + gid + '/chat');
    await ensureGroupThread(gid, req.session.teacherId);
    const sender = { type: 'teacher', id: req.session.teacherId, name: req.session.teacherName || 'Преподаватель' };
    const result = await chat.clearMessages('group', gid, sender.type, sender.id);
    for (const f of result.files) await removeChatFile(f);
    invalidateSessionCounters(req.session);
    return res.redirect('/g/' + gid + '/chat?cleared=1');
  })
);

router.post(
  '/g/:groupId/chat/upload-image',
  checkTeacher,
  chatRateLimit('chat_upload'),
  imageUploadMw,
  handler(async (req, res) => {
    const gid = Number(req.params.groupId);
    if (!Number.isSafeInteger(gid) || gid < 1) return res.status(400).json({ ok: false, error: 'bad_id' });
    const group = (await db.query(
      'SELECT * FROM groups WHERE id = $1 AND deleted_at IS NULL', [gid]
    )).rows[0];
    if (!group) return res.status(404).json({ ok: false, error: 'not_found' });
    const sub = (await db.query(
      'SELECT 1 FROM teacher_groups WHERE teacher_id = $1 AND group_id = $2',
      [req.session.teacherId, gid]
    )).rows[0];
    if (!sub) return jsonForbidden(res);
    const mime = validateChatImage(req, res);
    if (!mime) return;
    const thread = await ensureGroupThread(gid, req.session.teacherId);
    const saved = await saveChatFile(req, req.file.buffer, mime, {
      kind: 'group', ownerId: thread.id,
    });
    return res.json({
      ok: true, path: saved.relativePath, url: `/file/chat-file/${saved.filename}`,
    });
  })
);

router.get(
  '/my-group-announcements',
  checkTeacher,
  handler(async (req, res) => {
    const tid = req.session.teacherId;
    const groups = (await db.query(
      `SELECT DISTINCT g.id, g.name,
              (SELECT COUNT(*) FROM announcements a
                WHERE a.group_id = g.id AND a.author_id = $1 AND a.deleted_at IS NULL) AS announcements_count,
              (SELECT COUNT(*) FROM students st
                WHERE st.group_id = g.id) AS students_count
       FROM groups g
       JOIN teacher_groups tg ON tg.group_id = g.id AND tg.teacher_id = $1
       WHERE g.deleted_at IS NULL ORDER BY g.name`,
      [tid]
    )).rows;
    return renderWith(res, 'teacher/messages/my-announcements', {
      title: 'Объявления', groups,
    });
  })
);

router.get(
  '/g/:groupId/announcements',
  checkTeacher, loadGroupAsTeacher,
  handler(async (req, res) => {
    if (!req.isSubscribed) return forbidGroup(res);
    const rows = (await db.query(
      `SELECT a.*, u.full_name AS teacher_name,
              (SELECT COUNT(*) FROM announcement_reads r
                WHERE r.announcement_id = a.id) AS read_count,
              (SELECT COUNT(*) FROM students st
                WHERE st.group_id = a.group_id) AS total_students
       FROM announcements a
       JOIN users u ON u.id = a.author_id
       WHERE a.group_id = $1 AND a.author_id = $2 AND a.deleted_at IS NULL
       ORDER BY a.pinned DESC, a.created_at DESC, a.id DESC`,
      [req.group.id, req.session.teacherId]
    )).rows;
    return renderWith(res, 'teacher/messages/announcements', {
      title: 'Объявления: ' + req.group.name,
      group: req.group,
      isSubscribed: req.isSubscribed,
      announcements: rows,
      deleted: req.query.deleted === '1',
      created: req.query.created === '1',
      updated: req.query.updated === '1',
    });
  })
);

router.get(
  '/g/:groupId/announcements/new',
  checkTeacher, loadGroupAsTeacher,
  handler((req, res) => {
    if (!req.isSubscribed) return forbidGroup(res);
    return renderWith(res, 'teacher/messages/announcement-form', {
      title: 'Новое объявление',
      group: req.group, mode: 'create',
      announcement: { title: '', content: '', pinned: 0 },
      error: null,
    });
  })
);

router.post(
  '/g/:groupId/announcements',
  checkTeacher, loadGroupAsTeacher,
  handler(async (req, res) => {
    if (!req.isSubscribed) return forbidGroup(res);
    const title = pickStr(req.body.title, 200);
    const content = pickStr(req.body.content, 5000);
    const pinned = pickBool(req.body.pinned) ? 1 : 0;
    if (!title) {
      return res.status(400).render('teacher/messages/announcement-form', {
        title: 'Новое объявление',
        group: req.group, mode: 'create',
        announcement: { title, content, pinned },
        error: 'Укажите заголовок.',
      });
    }
    const r = await db.query(
      `INSERT INTO announcements (group_id, author_id, title, content, pinned, status)
       VALUES ($1, $2, $3, $4, $5, 'active') RETURNING id`,
      [req.group.id, req.session.teacherId, title, content || null, pinned]
    );
    await audit(req, 'announcement.create', 'group_announcement', Number(r.rows[0].id), {
      group_id: req.group.id,
    });
    return redirectWith(res, `/g/${req.group.id}/announcements`, { created: 1 });
  })
);

router.get(
  '/g/:groupId/announcements/:id/edit',
  checkTeacher, loadGroupAsTeacher, loadOwnAnnouncement,
  handler((req, res) => {
    return renderWith(res, 'teacher/messages/announcement-form', {
      title: 'Редактировать объявление',
      group: req.group, mode: 'edit',
      announcement: req.announcement, error: null,
    });
  })
);

router.post(
  '/g/:groupId/announcements/:id',
  checkTeacher, loadGroupAsTeacher, loadOwnAnnouncement,
  handler(async (req, res) => {
    const a = req.announcement;
    const title = pickStr(req.body.title, 200);
    const content = pickStr(req.body.content, 5000);
    const pinned = pickBool(req.body.pinned) ? 1 : 0;
    if (!title) {
      return res.status(400).render('teacher/messages/announcement-form', {
        title: 'Редактировать объявление',
        group: req.group, mode: 'edit',
        announcement: { ...a, title, content, pinned },
        error: 'Укажите заголовок.',
      });
    }
    await db.query(
      'UPDATE announcements SET title = $1, content = $2, pinned = $3 WHERE id = $4',
      [title, content || null, pinned, a.id]
    );
    await audit(req, 'announcement.update', 'group_announcement', a.id, { group_id: req.group.id });
    return redirectWith(res, `/g/${req.group.id}/announcements`, { updated: 1 });
  })
);

router.post(
  '/g/:groupId/announcements/:id/delete',
  checkTeacher, loadGroupAsTeacher, loadOwnAnnouncement,
  handler(async (req, res) => {
    const a = req.announcement;
    await db.query('UPDATE announcements SET deleted_at = CURRENT_TIMESTAMP WHERE id = $1', [a.id]);
    await audit(req, 'announcement.delete', 'group_announcement', a.id, {
      group_id: req.group.id, mode: 'soft',
    });
    return redirectWith(res, `/g/${req.group.id}/announcements`, { deleted: 1 });
  })
);

router.post(
  '/g/:groupId/announcements/:id/pin',
  checkTeacher, loadGroupAsTeacher, loadOwnAnnouncement,
  handler(async (req, res) => {
    const a = req.announcement;
    const newPinned = a.pinned ? 0 : 1;
    await db.query('UPDATE announcements SET pinned = $1 WHERE id = $2', [newPinned, a.id]);
    await audit(req, newPinned ? 'announcement.pin' : 'announcement.unpin',
      'group_announcement', a.id, { group_id: req.group.id });
    return res.redirect(`/g/${req.group.id}/announcements`);
  })
);

module.exports = router;