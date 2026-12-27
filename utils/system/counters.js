/**
 * @file Счётчики пользователя: кэш, реестр сессий, push в SSE.
 * @module utils/system/counters
 */
'use strict';
const { createCache } = require('./cache');

// database/index.js требует counters-notify → counters, поэтому require
// базы на верхнем уровне получил бы ещё не заполненный module.exports.
const getDb = () => require('../../database');

const TTL_MS = 5000;
const SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 5000;

const cache = createCache('counters', { ttlMs: TTL_MS, max: 5000 });
const sessions = new Map();
let sseStreams = null;

function setSseStreams(map) { sseStreams = map; }

const ZERO = Object.freeze({
  inboxCount: 0, supportUnreadCount: 0, groupChatUnread: 0,
  announcementsUnread: 0, pendingApprovals: 0,
});

function roleOf(session) {
  if (session?.adminId) return { role: 'admin', userId: Number(session.adminId) };
  if (session?.teacherId) return { role: 'teacher', userId: Number(session.teacherId) };
  if (session?.studentId) return { role: 'student', userId: Number(session.studentId) };
  return null;
}

const keyOf = (role, userId) => `${role}:${userId}`;

function pruneSessions() {
  const now = Date.now();
  for (const [sid, e] of sessions) {
    if (now - e.seen > SESSION_TTL_MS) sessions.delete(sid);
  }
  while (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
}
setInterval(pruneSessions, 5 * 60 * 1000).unref();

function mapRow(row) {
  if (!row) return { ...ZERO };
  return {
    inboxCount: Number(row.inbox_count || 0),
    supportUnreadCount: Number(row.support_unread_count || 0),
    groupChatUnread: Number(row.group_chat_unread || 0),
    announcementsUnread: Number(row.announcements_unread || 0),
    pendingApprovals: Number(row.pending_approvals || 0),
  };
}

async function computeCounters(role, userId) {
  const row = (await getDb().query('SELECT * FROM get_user_counters($1, $2)', [userId, role])).rows[0];
  return mapRow(row);
}

function primeCounters(role, userId, counters) {
  cache.set(keyOf(role, userId), counters);
}

function push(sessionId, counters) {
  const res = sseStreams?.get(sessionId);
  if (!res || res.writableEnded) return;
  try { res.write(`data: ${JSON.stringify({ ok: true, ...counters })}\n\n`); }
  catch { /* поток закрыт */ }
}

async function getCountersCached(session, sessionId) {
  const who = roleOf(session);
  if (!who) return { ...ZERO };
  if (sessionId) sessions.set(sessionId, { session, ...who, seen: Date.now() });
  const key = keyOf(who.role, who.userId);
  const hit = cache.get(key);
  if (hit) { session._counters = hit; return hit; }
  const counters = await computeCounters(who.role, who.userId);
  cache.set(key, counters);
  session._counters = counters;
  push(sessionId, counters);
  return counters;
}

function invalidateCounters(role, userId) { cache.delete(keyOf(role, userId)); }

/** Один пересчёт на пользователя → рассылка во все его сессии. */
async function refreshForUser(role, userId) {
  const targets = [...sessions.entries()]
    .filter(([, e]) => e.role === role && Number(e.userId) === Number(userId));
  if (targets.length === 0) { invalidateCounters(role, userId); return; }
  const counters = await computeCounters(role, userId);
  cache.set(keyOf(role, userId), counters);
  for (const [sid, e] of targets) {
    e.session._counters = counters;
    push(sid, counters);
  }
}

module.exports = {
  setSseStreams, getCountersCached, computeCounters, primeCounters,
  invalidateCounters, refreshForUser, roleOf, keyOf,
};