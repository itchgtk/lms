/** @module services/support-thread */
'use strict';
const db = require('../database');

async function getSupportThreadId(userId, client = db) {
  const row = (await client.query(
    "SELECT id FROM conversations WHERE kind='support' AND user_id=$1", [userId]
  )).rows[0];
  return row ? Number(row.id) : null;
}

async function getOrCreateSupportThread(userId, client = db) {
  let id = await getSupportThreadId(userId, client);
  if (id) return id;
  await client.query(
    "INSERT INTO conversations(kind,user_id) VALUES('support',$1) ON CONFLICT DO NOTHING", [userId]
  );
  id = await getSupportThreadId(userId, client);
  if (!id) throw new Error('Не удалось создать обращение.');
  return id;
}

async function touchSupportThread(threadId, client = db) {
  return threadId && client ? true : false;
}

module.exports = { getSupportThreadId, getOrCreateSupportThread, touchSupportThread };
