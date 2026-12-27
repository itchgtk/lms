/**
 * @file Кэш данных сессии: счётчики, встречи, доступность Телемоста.
 * Заполняется при входе, чтобы middleware не делал SQL на каждый запрос.
 * @module utils/system/session-counters
 */
'use strict';
const db = require('../../database');
const settings = require('../../config/settings');
const {
  roleOf, computeCounters, primeCounters, invalidateCounters,
} = require('./counters');

/** Сколько видеовстреч видно пользователю. */
async function countMeetings(role, userId, session) {
  if (role === 'teacher') {
    return Number((await db.query(
      `SELECT COUNT(DISTINCT c.id) AS c FROM conferences c
       JOIN teacher_groups tg ON tg.group_id=c.group_id
       WHERE tg.teacher_id=$1 AND c.deleted_at IS NULL AND c.status IN ('scheduled','active')`,
      [userId]
    )).rows[0].c);
  }
  if (role === 'student') {
    return Number((await db.query(
      `SELECT COUNT(DISTINCT c.id) AS c FROM conferences c
       JOIN students s ON s.group_id=c.group_id AND s.user_id=$1
       WHERE c.deleted_at IS NULL AND c.status IN ('scheduled','active')`,
      [userId]
    )).rows[0].c);
  }
  return 0;
}

/**
 * Пересчёт и запись в сессию. Вызывается при входе и после действий,
 * меняющих счётчики.
 */
async function cacheAllSessionData(session) {
  const who = roleOf(session);
  if (!who) return null;
  const [counters, meetings] = await Promise.all([
    computeCounters(who.role, who.userId),
    countMeetings(who.role, who.userId, session),
  ]);
  session._counters = counters;
  session._meetingsCount = meetings;
  session._telemostVisible = !!settings.get('telemost.enabled');
  primeCounters(who.role, who.userId, counters);
  return counters;
}

/**
 * Только счётчики: пересчёт, запись в сессию и в общий кэш.
 * Используется SSE-маршрутом при отсутствии данных в сессии.
 */
async function cacheAndPushCounters(session) {
  const who = roleOf(session);
  if (!who) return null;
  const counters = await computeCounters(who.role, who.userId);
  session._counters = counters;
  primeCounters(who.role, who.userId, counters);
  return counters;
}

/** Сброс: следующий запрос пересчитает счётчики. */
function invalidateSessionCounters(session) {
  const who = roleOf(session);
  if (session) delete session._counters;
  if (who) invalidateCounters(who.role, who.userId);
}

module.exports = {
  cacheAllSessionData,
  cacheAndPushCounters,
  invalidateSessionCounters,
};