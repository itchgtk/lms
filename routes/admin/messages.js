/**
 * @file Admin support conversation routes.
 * @module routes/admin/messages
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkAdmin } = require('../shared/authz');
const { chatRateLimit } = require('../../middleware/rateLimit');
const { handler, renderWith, parseIdOr404, notFound, audit } = require('../shared/handlers');
const fs = require('node:fs/promises');
const path = require('node:path');
const config = require('../../config');
const filesPolicy = require('../../config/files');
const { fixFilename } = require('../../utils/helpers');
const { resolveSupportImage } = require('../support-image');

async function getSupportMessages(conversationId, q = '') {
  const params = [conversationId];
  let search = '';
  if (q) {
    search = ' AND (m.text ILIKE $2 OR author.full_name ILIKE $2 OR attachment.original_name ILIKE $2)';
    params.push(`%${q}%`);
  }
  return (await db.query(
    `SELECT m.id, m.conversation_id AS thread_id, m.author_id,
            author.role AS author_role, m.author_name_snapshot,
            m.text, attachment.storage_key, attachment.original_name,
            m.reply_to_id, reply_author.full_name AS reply_sender, reply.text AS reply_text,
            m.deleted_at, m.created_at
     FROM messages m JOIN users author ON author.id = m.author_id
     LEFT JOIN messages reply ON reply.id = m.reply_to_id AND reply.conversation_id = m.conversation_id
     LEFT JOIN users reply_author ON reply_author.id = reply.author_id
     LEFT JOIN LATERAL (
       SELECT f.storage_key, f.original_name FROM message_files mf
       JOIN files f ON f.id = mf.file_id WHERE mf.message_id = m.id
       ORDER BY mf.position, f.id LIMIT 1
     ) attachment ON true
     WHERE m.conversation_id = $1 AND m.deleted_at IS NULL${search}
     ORDER BY m.created_at, m.id`, params
  )).rows;
}

async function markSupportRead(conversationId, adminId) {
  await db.query(
    `INSERT INTO conversation_reads (conversation_id, user_id, last_read_at)
     VALUES ($1, $2, CURRENT_TIMESTAMP)
     ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_at = CURRENT_TIMESTAMP`,
    [conversationId, adminId]
  );
}

router.get('/admin/support', checkAdmin, handler(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  const filter = ['all', 'unread'].includes(req.query.filter) ? req.query.filter : 'all';
  const params = [req.session.adminId];
  let where = '';
  if (q) {
    params.push(`%${q}%`);
    where += ` AND (u.full_name ILIKE $${params.length} OR u.login ILIKE $${params.length})`;
  }
  if (filter === 'unread') {
    where += ` AND EXISTS (SELECT 1 FROM messages m JOIN users author ON author.id = m.author_id
      LEFT JOIN conversation_reads cr ON cr.conversation_id = m.conversation_id AND cr.user_id = $1
      WHERE m.conversation_id = c.id AND author.role <> 'admin' AND m.deleted_at IS NULL
        AND (cr.last_read_at IS NULL OR m.created_at > cr.last_read_at))`;
  }
  const threads = (await db.query(
    `SELECT c.id, CASE WHEN u.role = 'student' THEN c.user_id END AS student_id,
            CASE WHEN u.role = 'teacher' THEN c.user_id END AS teacher_id,
            COALESCE((SELECT MIN(m.created_at) FROM messages m WHERE m.conversation_id = c.id), CURRENT_TIMESTAMP) AS created_at,
            (SELECT MAX(m.created_at) FROM messages m WHERE m.conversation_id = c.id) AS last_message_at,
            u.role AS user_role, u.full_name AS student_name, u.full_name AS teacher_name,
            (SELECT COUNT(*) FROM messages m JOIN users author ON author.id = m.author_id
             LEFT JOIN conversation_reads cr ON cr.conversation_id = c.id AND cr.user_id = $1
             WHERE m.conversation_id = c.id AND author.role <> 'admin' AND m.deleted_at IS NULL
               AND (cr.last_read_at IS NULL OR m.created_at > cr.last_read_at)) AS unread_count,
            (SELECT m.text FROM messages m WHERE m.conversation_id = c.id AND m.deleted_at IS NULL
             ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_message,
            (SELECT author.role FROM messages m JOIN users author ON author.id = m.author_id
             WHERE m.conversation_id = c.id AND m.deleted_at IS NULL
             ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_sender
     FROM conversations c JOIN users u ON u.id = c.user_id
     WHERE c.kind = 'support'${where}
     ORDER BY unread_count DESC, last_message_at DESC NULLS LAST`, params
  )).rows;
  const countsRow = (await db.query(
    `SELECT COUNT(*) AS total,
            COUNT(*) FILTER (WHERE EXISTS (
              SELECT 1 FROM messages m JOIN users author ON author.id = m.author_id
              LEFT JOIN conversation_reads cr ON cr.conversation_id = c.id AND cr.user_id = $1
              WHERE m.conversation_id = c.id AND author.role <> 'admin' AND m.deleted_at IS NULL
                AND (cr.last_read_at IS NULL OR m.created_at > cr.last_read_at))) AS unread
     FROM conversations c WHERE c.kind = 'support'`, [req.session.adminId]
  )).rows[0];
  return renderWith(res, 'admin/messages/list', {
    title: 'Обращения', threads,
    counts: { total: Number(countsRow.total || 0), unread: Number(countsRow.unread || 0) }, q, filter,
  });
}));

router.get('/admin/support/:id', checkAdmin, handler(async (req, res) => {
  const id = parseIdOr404(req, res, 'id');
  if (!id) return;
  const thread = (await db.query(
    `SELECT c.id, c.kind, c.user_id,
            COALESCE((SELECT MIN(m.created_at) FROM messages m WHERE m.conversation_id = c.id), CURRENT_TIMESTAMP) AS created_at,
            u.full_name AS student_name, u.full_name AS teacher_name,
            CASE WHEN u.role = 'student' THEN c.user_id END AS student_id,
            CASE WHEN u.role = 'teacher' THEN c.user_id END AS teacher_id,
            u.role AS user_role, u.login AS user_login
     FROM conversations c JOIN users u ON u.id = c.user_id
     WHERE c.id = $1 AND c.kind = 'support'`, [id]
  )).rows[0];
  if (!thread) return notFound(res, 'Обращение не найдено.');
  await markSupportRead(thread.id, req.session.adminId);
  const q = String(req.query.q || '').trim().slice(0, 200);
  return renderWith(res, 'admin/messages/thread', {
    title: 'Обращение', thread, messages: await getSupportMessages(thread.id, q), q,
    deletedMsgId: req.query.deleted ? Number(req.query.deleted) : null,
    cleared: req.query.cleared === '1',
  });
}));

router.get('/admin/support/:id/messages.json', checkAdmin, handler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) {
    return res.status(400).json({ ok: false, error: 'bad_id', message: 'Некорректный id.' });
  }
  const thread = (await db.query("SELECT id FROM conversations WHERE id = $1 AND kind = 'support'", [id])).rows[0];
  if (!thread) return res.status(404).json({ ok: false, error: 'not_found', message: 'Обращение не найдено.' });
  await markSupportRead(thread.id, req.session.adminId);
  res.set('Cache-Control', 'no-store');
  return res.json({ ok: true, messages: await getSupportMessages(thread.id, String(req.query.q || '').trim().slice(0, 200)) });
}));

router.post('/admin/support/:id', checkAdmin, chatRateLimit('support_msg'), handler(async (req, res) => {
  const id = parseIdOr404(req, res, 'id');
  if (!id) return;
  const thread = (await db.query("SELECT id, user_id FROM conversations WHERE id = $1 AND kind = 'support'", [id])).rows[0];
  if (!thread) return res.redirect('/admin/support');
  const text = String(req.body.message || '').trim().slice(0, 5000);
  const replyToId = Number(req.body.reply_to_id) || null;
  const rawFilePath = String(req.body.file_path || '').trim();
  const filePath = rawFilePath ? resolveSupportImage(rawFilePath) : null;
  if (rawFilePath && !filePath) return res.redirect(`/admin/support/${id}`);
  if (!text && !filePath) return res.redirect(`/admin/support/${id}`);
  let attachment = null;
  if (filePath) {
    const stat = await fs.stat(path.join(config.SUPPORT_FILES_DIR, filePath));
    const requestedName = fixFilename(String(req.body.file_name || ''));
    attachment = {
      storageKey: filePath,
      originalName: (requestedName || path.basename(filePath)).slice(0, 255),
      sizeBytes: stat.size,
      mimeType: filesPolicy.getMimeType(filePath),
    };
  }
  await db.transaction(async (client) => {
    const admin = (await client.query("SELECT full_name FROM users WHERE id = $1 AND role = 'admin'", [req.session.adminId])).rows[0];
    const message = (await client.query(
      `INSERT INTO messages (conversation_id, author_id, author_name_snapshot, text, reply_to_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [id, req.session.adminId, admin?.full_name || req.session.adminName || 'Администратор', text || null,
        Number.isSafeInteger(replyToId) && replyToId > 0 ? replyToId : null]
    )).rows[0];
    if (attachment) {
      const file = (await client.query(
        `INSERT INTO files (user_id, storage_key, original_name, size_bytes, mime_type, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [thread.user_id, attachment.storageKey, attachment.originalName, attachment.sizeBytes,
          attachment.mimeType, req.session.adminId]
      )).rows[0];
      await client.query(
        'INSERT INTO message_files (message_id, file_id, position) VALUES ($1, $2, 0)',
        [message.id, file.id]
      );
    }
  });
  return res.redirect(`/admin/support/${id}`);
}));

router.post('/admin/support/:id/messages/:mid/delete', checkAdmin, handler(async (req, res) => {
  const id = parseIdOr404(req, res, 'id');
  const mid = parseIdOr404(req, res, 'mid');
  if (!id || !mid) return;
  const deleted = await db.query(
    `UPDATE messages SET deleted_at = CURRENT_TIMESTAMP, deleted_by = $1
     WHERE id = $2 AND conversation_id = $3 AND author_id = $1 AND deleted_at IS NULL`, [req.session.adminId, mid, id]
  );
  if (deleted.rowCount) await audit(req, 'support_message.delete', 'message', mid, { conversation_id: id });
  return res.redirect(`/admin/support/${id}?deleted=${mid}`);
}));

router.post('/admin/support/:id/clear', checkAdmin, handler(async (req, res) => {
  const id = parseIdOr404(req, res, 'id');
  if (!id) return;
  const result = await db.query(
    `UPDATE messages SET deleted_at = CURRENT_TIMESTAMP, deleted_by = $1
     WHERE conversation_id = $2 AND deleted_at IS NULL`, [req.session.adminId, id]
  );
  await audit(req, 'support_thread.clear', 'conversation', id, { count: result.rowCount });
  return res.redirect(`/admin/support/${id}?cleared=1`);
}));

module.exports = router;
