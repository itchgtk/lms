/**
 * @file Реестр активных сессий.
 * @module routes/admin/sessions
 */
'use strict';
/*
  Реестр активных сессий (рефакторинг system.js).
  Пользователи подгружаются пакетно (без N+1), устаревшие сессии
  удаляются одним запросом.
*/
const db = require('../../database');

const ROLE_TABLE = { admin: 'users', teacher: 'users', student: 'users' };

function parseSess(raw) {
  try {
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}

async function loadSessionItems() {
  const rows = (await db.query(
    'SELECT sid, sess, expire FROM sessions WHERE expire > NOW() ORDER BY expire DESC'
  )).rows;

  const parsed = [];
  const ids = { admin: new Set(), teacher: new Set(), student: new Set() };
  for (const row of rows) {
    const sess = parseSess(row.sess);
    if (!sess) continue;
    let role = null;
    let userId = null;
    if (sess.adminId) { role = 'admin'; userId = Number(sess.adminId); }
    else if (sess.teacherId) { role = 'teacher'; userId = Number(sess.teacherId); }
    else if (sess.studentId) { role = 'student'; userId = Number(sess.studentId); }
    if (!role || !Number.isSafeInteger(userId) || userId < 1) continue;
    ids[role].add(userId);
    parsed.push({ row, sess, role, userId });
  }

  const allIds = [...new Set([...ids.admin, ...ids.teacher, ...ids.student])];
  const userRows = allIds.length
    ? (await db.query(
      `SELECT id, role, full_name AS name, login, status, deleted_at, session_version
       FROM users WHERE id = ANY($1::int[])`, [allIds]
    )).rows
    : [];
  const users = {
    admin: new Map(userRows.filter((u) => u.role === 'admin').map((u) => [u.id, u])),
    teacher: new Map(userRows.filter((u) => u.role === 'teacher').map((u) => [u.id, u])),
    student: new Map(userRows.filter((u) => u.role === 'student').map((u) => [u.id, u])),
  };
  const items = [];
  const staleSids = [];
  for (const { row, sess, role, userId } of parsed) {
    const u = users[role].get(userId);
    let dead = !u;
    if (u && (role === 'teacher' || role === 'student')) dead = !!u.deleted_at || u.status !== 'active';
    if (!dead && Number(sess.sessionVersion) !== Number(u.session_version)) dead = true;
    if (dead) { staleSids.push(row.sid); continue; }
    items.push({
      sid: row.sid,
      sidShort: row.sid.slice(0, 12) + '…',
      expire: row.expire,
      role,
      userId,
      userName: u.name || '—',
      userLogin: role === 'admin' ? (u.name || '') : (u.login || ''),
      sessionVersion: sess.sessionVersion || null,
    });
  }

  if (staleSids.length > 0) {
    await db.query('DELETE FROM sessions WHERE sid = ANY($1::text[])', [staleSids]);
  }
  return items;
}

module.exports = { ROLE_TABLE, loadSessionItems };