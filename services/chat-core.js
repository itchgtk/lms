/**
 * @file Shared conversations and messages.
 * @module services/chat-core
 */
'use strict';
const db = require('../database');
const {
  getSupportThreadId,
  getOrCreateSupportThread,
  touchSupportThread,
} = require('./support-thread');
const {
  canDeleteSubmissionMessage,
  canDeleteGroupMessage,
  canDeleteSupportMessage,
} = require('../utils/security/chat-permissions');

const CONVERSATIONS = Object.freeze({
  submission: { column: 'submission_id', kind: 'submission' },
  group: { column: 'group_id', kind: 'group' },
  support: { column: 'user_id', kind: 'support' },
});
function kindConf(kind) {
  const conf = CONVERSATIONS[kind];
  if (!conf) throw new Error(`Unknown conversation kind: ${kind}`);
  return conf;
}

async function getConversationId(kind, ownerId, client = db) {
  const conf = kindConf(kind);
  const row = kind === 'support'
    ? (await client.query("SELECT id FROM conversations WHERE id=$1 AND kind='support'", [ownerId])).rows[0]
    : (await client.query(
      `SELECT id FROM conversations WHERE kind=$1 AND ${conf.column}=$2`, [conf.kind, ownerId]
    )).rows[0];
  return row ? Number(row.id) : null;
}

async function ensureConversation(kind, ownerId, client = db) {
  const conf = kindConf(kind);
  let id = await getConversationId(kind, ownerId, client);
  if (id) return id;
  await client.query(
    `INSERT INTO conversations(kind,${conf.column}) VALUES($1,$2) ON CONFLICT DO NOTHING`,
    [conf.kind, ownerId]
  );
  id = await getConversationId(kind, ownerId, client);
  if (!id) throw new Error('Не удалось создать беседу.');
  return id;
}

function mapMessage(row) {
  return {
    ...row,
    sender_type: row.conversation_kind === 'support'
      ? (row.author_role === 'admin' ? 'admin' : 'user') : row.author_role,
    sender_id: Number(row.author_id),
    sender_name: row.author_name_snapshot,
    message: row.text,
    file_path: row.storage_key || null,
    file_name: row.original_name || null,
  };
}

async function listMessages(kind, ownerId, { q = '' } = {}) {
  const conversationId = await getConversationId(kind, ownerId);
  if (!conversationId) return [];
  const params = [conversationId];
  let search = '';
  if (q) {
    search = ' AND (m.text ILIKE $2 OR f.original_name ILIKE $2)';
    params.push(`%${q}%`);
  }
  return (await db.query(
    `SELECT m.*,u.role AS author_role,c.kind AS conversation_kind,f.storage_key,f.original_name
     FROM messages m JOIN users u ON u.id=m.author_id JOIN conversations c ON c.id=m.conversation_id
     LEFT JOIN LATERAL (
       SELECT fi.storage_key,fi.original_name FROM message_files mf
       JOIN files fi ON fi.id=mf.file_id WHERE mf.message_id=m.id
       ORDER BY mf.position,fi.id LIMIT 1
     ) f ON true
     WHERE m.conversation_id=$1 AND m.deleted_at IS NULL${search}
     ORDER BY m.created_at,m.id`, params
  )).rows.map(mapMessage);
}

async function addMessage(kind, ownerId, data, client = db) {
  const conversationId = await ensureConversation(kind, ownerId, client);
  const authorId = Number(data.senderId ?? data.sender_id);
  if (!Number.isSafeInteger(authorId) || authorId < 1) throw new Error('Автор сообщения не указан.');
  const message = String(data.message ?? data.text ?? '').trim();
  let replyToId = data.reply_to_id ?? data.replyToId ?? null;
  if (replyToId != null) {
    const reply = (await client.query(
      'SELECT id FROM messages WHERE id=$1 AND conversation_id=$2', [replyToId, conversationId]
    )).rows[0];
    if (!reply) replyToId = null;
  }
  const row = (await client.query(
    `INSERT INTO messages(conversation_id,author_id,author_name_snapshot,text,reply_to_id)
     VALUES($1,$2,$3,$4,$5) RETURNING id`,
    [conversationId, authorId, String(data.senderName || data.sender_name || 'Аноним'), message || null, replyToId]
  )).rows[0];
  const storageKey = data.file_path || data.filePath || null;
  if (storageKey) {
    const name = String(data.file_name || data.fileName || 'attachment').slice(0,255);
    const file = (await client.query(
      `INSERT INTO files(user_id,storage_key,original_name,size_bytes,mime_type,uploaded_by)
       VALUES($1,$2,$3,$4,$5,$1) RETURNING id`,
      [authorId, storageKey, name, data.file_size ?? 0, data.file_mime || 'application/octet-stream']
    )).rows[0];
    await client.query(
      'INSERT INTO message_files(message_id,file_id,position) VALUES($1,$2,0)', [row.id, file.id]
    );
  }
  return Number(row.id);
}

async function markRead(kind, ownerId, readerType, readerId = null, client = db) {
  const conversationId = await getConversationId(kind, ownerId, client);
  if (!conversationId) return;
  let userId = Number(readerId);
  if (!Number.isSafeInteger(userId) || userId < 1) {
    if (kind !== 'support' || readerType !== 'user') return;
    const row = (await client.query('SELECT user_id FROM conversations WHERE id=$1', [conversationId])).rows[0];
    userId = Number(row?.user_id);
  }
  if (!Number.isSafeInteger(userId) || userId < 1) return;
  await client.query(
    `INSERT INTO conversation_reads(conversation_id,user_id,last_read_at)
     VALUES($1,$2,CURRENT_TIMESTAMP) ON CONFLICT(conversation_id,user_id)
     DO UPDATE SET last_read_at=EXCLUDED.last_read_at`, [conversationId, userId]
  );
}

async function getMessage(kind, ownerId, messageId) {
  const conversationId = await getConversationId(kind, ownerId);
  if (!conversationId) return null;
  const row = (await db.query(
    `SELECT m.*,u.role AS author_role,c.kind AS conversation_kind,f.storage_key
     FROM messages m JOIN users u ON u.id=m.author_id JOIN conversations c ON c.id=m.conversation_id
     LEFT JOIN LATERAL (SELECT fi.storage_key FROM message_files mf JOIN files fi ON fi.id=mf.file_id
       WHERE mf.message_id=m.id ORDER BY mf.position,fi.id LIMIT 1) f ON true
     WHERE m.id=$1 AND m.conversation_id=$2`, [messageId, conversationId]
  )).rows[0];
  return row ? mapMessage(row) : null;
}

async function softDelete(kind,messageId,actorType,actorId,client=db) {
  const conf=kindConf(kind);
  const result=await client.query(
    `UPDATE messages SET deleted_at=CURRENT_TIMESTAMP,deleted_by=$1
     WHERE id=$2 AND deleted_at IS NULL AND EXISTS(
       SELECT 1 FROM conversations c WHERE c.id=messages.conversation_id AND c.kind=$3)
     RETURNING id`,[actorId,messageId,conf.kind]
  );
  if (!result.rowCount) return null;
  const file = (await client.query(
    `SELECT f.storage_key AS file_path FROM message_files mf JOIN files f ON f.id=mf.file_id
     WHERE mf.message_id=$1 ORDER BY mf.position,f.id LIMIT 1`, [messageId]
  )).rows[0];
  return file || null;
}

async function clearMessages(kind, ownerId, actorType, actorId, client = db) {
  const conversationId = await getConversationId(kind, ownerId, client);
  if (!conversationId) return { count: 0, files: [] };
  const files = (await client.query(
    `SELECT f.storage_key AS file_path FROM messages m JOIN message_files mf ON mf.message_id=m.id
     JOIN files f ON f.id=mf.file_id WHERE m.conversation_id=$1 AND m.deleted_at IS NULL`, [conversationId]
  )).rows.map((row) => row.file_path).filter(Boolean);
  const result = await client.query(
    `UPDATE messages SET deleted_at=CURRENT_TIMESTAMP,deleted_by=$1
     WHERE conversation_id=$2 AND deleted_at IS NULL`, [actorId, conversationId]
  );
  return { count: result.rowCount, files };
}

module.exports = {
  getConversationId, ensureConversation, getMessage, listMessages, addMessage, markRead,
  softDelete, clearMessages,
  canDeleteSubmissionMessage, canDeleteGroupMessage, canDeleteSupportMessage,
  getSupportThreadId, getOrCreateSupportThread, touchSupportThread,
};
