/**
 * @file PostgreSQL-хранилище сессий для express-session (connect-pg-simple).
 * Таблица sessions создаётся в database/schema.js.
 * @module middleware/session-store
 */
'use strict';
const session = require('express-session');
const PgStoreFactory = require('connect-pg-simple');
function buildSessionStore(db) {
  const PgStore = PgStoreFactory(session);
  return new PgStore({
    pool: db,
    tableName: 'sessions',
    createTableIfMissing: false,
    pruneSessionInterval: 15 * 60,
  });
}

function startSessionCleanup(db) {
  async function pruneExpired() {
    try {
      // Одним DELETE: без выборки sid и без гигантского IN-списка параметров.
      const r = await db.query('DELETE FROM sessions WHERE expire < NOW()');
      if (r.rowCount > 0) {
        console.log(`[db] Cleaned up ${r.rowCount} expired sessions`);
      }
    } catch (e) {
      console.error('[db] session cleanup error:', e.message);
    }
  }
  setTimeout(() => {
    pruneExpired();
    setInterval(pruneExpired, 10 * 60 * 1000).unref();
  }, 5 * 60 * 1000).unref();
}
module.exports = { buildSessionStore, startSessionCleanup };