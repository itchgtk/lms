/**
 * @file Rate limiting для авторизации, чатов и сдачи работ.
 * @module middleware/rateLimit
 */
'use strict';
const db = require('../database');
const config = require('../config');
const settings = require('../config/settings');
const { audit } = require('../utils/system/audit');
const WINDOW_MS = 10 * 60 * 1000;

function getBlockMs(count) {
  if (count >= 15) return 24 * 60 * 60 * 1000;
  if (count >= 10) return 3 * 60 * 60 * 1000;
  if (count >= 5) return 30 * 60 * 1000;
  return 0;
}
function getIp(req) {
  return String(req.ip || req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '');
}
function getKey(routeName, req) { return `${routeName}:${getIp(req)}`; }
function getWho(req) {
  if (req.session?.studentId) return `s:${req.session.studentId}`;
  if (req.session?.teacherId) return `t:${req.session.teacherId}`;
  if (req.session?.adminId) return `a:${req.session.adminId}`;
  return `ip:${getIp(req)}`;
}
async function loadGroups() {
  return (await db.query(`SELECT id, name FROM groups WHERE status = 'active' AND deleted_at IS NULL ORDER BY name`, [])).rows;
}
async function persistLimit(key,count,until,lastAttempt,windowStart=Date.now()) {
  await db.query("INSERT INTO rate_limits(key,counter,window_started_at,last_attempt_at,blocked_until) VALUES($1,$2,to_timestamp($5::double precision/1000),to_timestamp($4::double precision/1000),CASE WHEN $3::double precision<=0 THEN NULL ELSE to_timestamp($3::double precision/1000) END) ON CONFLICT(key) DO UPDATE SET counter=EXCLUDED.counter,window_started_at=EXCLUDED.window_started_at,last_attempt_at=EXCLUDED.last_attempt_at,blocked_until=EXCLUDED.blocked_until",[key,count,until,lastAttempt,windowStart]);
}
async function pruneStale() {
  await db.query("DELETE FROM rate_limits WHERE last_attempt_at < CURRENT_TIMESTAMP - INTERVAL '24 hours'");
}
setInterval(async () => {
  try { await pruneStale(); } catch { /* ignore */ }
}, 10 * 60 * 1000).unref();
// /admin → 'admin', /teacher → 'teacher', иначе 'student'.
function detectTab(req) {
  const path = String(req.path || '');
  if (path.startsWith('/admin')) return 'admin';
  if (path.includes('/teacher')) return 'teacher';
  if (req.body?.tab === 'teacher') return 'teacher';
  return 'student';
}
function rateLimitLogin(templateName, routeName = templateName) {
  return async (req, res, next) => {
    const key = getKey(routeName, req);
    const now = Date.now();
    const row = (await db.query('SELECT counter::integer AS count, extract(epoch from blocked_until)*1000 AS until_ms, extract(epoch from last_attempt_at)*1000 AS last_attempt_ms, extract(epoch from window_started_at)*1000 AS window_started_ms FROM rate_limits WHERE key = $1', [key])).rows[0];
    if (row) {
      if (row.until_ms > now) {
        const wait = Math.ceil((row.until_ms - now) / 1000);
        const isRegister = String(req.path || '').startsWith('/register');
        return res.status(429).render(templateName, {
          error: `Слишком много попыток. Подождите ${wait} сек.`,
          mode: isRegister ? 'register' : 'login',
          tab: detectTab(req),
          groups: req.groups || await loadGroups(),
          form: {
            login: String(req.body?.login || '').slice(0, 200),
            name: String(req.body?.name || '').slice(0, 200),
            group_id: String(req.body?.group_id || ''),
            last_name: String(req.body?.last_name || '').slice(0, 100),
            first_name: String(req.body?.first_name || '').slice(0, 100),
            middle_name: String(req.body?.middle_name || '').slice(0, 100),
          },
          studentLoginType: config.STUDENT_LOGIN_TYPE,
          registrationEnabled: config.REGISTRATION_ENABLED,
        });
      }
      if (row.until_ms <= now && now - row.last_attempt_ms > WINDOW_MS) {
        await db.query('DELETE FROM rate_limits WHERE key = $1', [key]);
      }
    }
    next();
  };
}
function rateLimitAction(actionName, { max = 30, windowMs = 60_000, blockMs = 60_000 } = {}) {
  return async (req, res, next) => {
    const key = `act:${actionName}:${getWho(req)}`;
    const now = Date.now();
    let row = (await db.query('SELECT counter::integer AS count, extract(epoch from blocked_until)*1000 AS until_ms, extract(epoch from last_attempt_at)*1000 AS last_attempt_ms, extract(epoch from window_started_at)*1000 AS window_started_ms FROM rate_limits WHERE key = $1', [key])).rows[0];
    if (row) {
      if (row.until_ms > now) {
        const wait = Math.ceil((row.until_ms - now) / 1000);
        return res.status(429).render('common/error', {
          title: 'Слишком много запросов',
          message: `Слишком много запросов. Подождите ${wait} сек.`,
        });
      }
      if (now - row.last_attempt_ms > windowMs) {
        await db.query('DELETE FROM rate_limits WHERE key = $1', [key]);
        row = null;
      }
    }
    const count = (row?.count || 0) + 1;
    const blocked = count >= max;
    await persistLimit(key, blocked ? 0 : count, blocked ? now + blockMs : 0, now);
    if (blocked) {
      try {
        await audit(req, 'rate_limit.block', 'action', null, {
          action: actionName, max, block_ms: blockMs,
        });
      } catch { /* ignore */ }
      const wait = Math.ceil(blockMs / 1000);
      return res.status(429).render('common/error', {
        title: 'Слишком много запросов',
        message: `Слишком много запросов. Подождите ${wait} сек.`,
      });
    }
    next();
  };
}
const _rateLimitActionCache = new Map();
function cachedRateLimitAction(actionName, opts) {
  const key = `${actionName}|${opts.max}|${opts.windowMs}|${opts.blockMs}`;
  let mw = _rateLimitActionCache.get(key);
  if (!mw) {
    mw = rateLimitAction(actionName, opts);
    if (_rateLimitActionCache.size > 200) _rateLimitActionCache.clear();
    _rateLimitActionCache.set(key, mw);
  }
  return mw;
}
function chatRateLimit(actionName = 'chat_msg') {
  return (req, res, next) => {
    let max = 30;
    let windowMs = 60_000;
    let blockMs = 60_000;
    try {
      const m = Number(settings.get('chat.messageRateLimitMax'));
      const w = Number(settings.get('chat.messageRateLimitWindowMin'));
      const b = Number(settings.get('chat.messageRateLimitBlockMin'));
      if (Number.isFinite(m) && m > 0) max = Math.min(m, 1000);
      if (Number.isFinite(w) && w > 0) windowMs = w * 60_000;
      if (Number.isFinite(b) && b > 0) blockMs = b * 60_000;
    } catch { /* fallback */ }
    return cachedRateLimitAction(actionName, { max, windowMs, blockMs })(req, res, next);
  };
}
function submitRateLimit(actionName = 'submit') {
  return (req, res, next) => {
    let max = 30;
    let windowMs = 60_000;
    let blockMs = 60_000;
    try {
      const m = Number(settings.get('submit.rateLimitMax'));
      const w = Number(settings.get('submit.rateLimitWindowMin'));
      const b = Number(settings.get('submit.rateLimitBlockMin'));
      if (Number.isFinite(m) && m > 0) max = Math.min(m, 1000);
      if (Number.isFinite(w) && w > 0) windowMs = w * 60_000;
      if (Number.isFinite(b) && b > 0) blockMs = b * 60_000;
    } catch { /* fallback */ }
    return cachedRateLimitAction(actionName, { max, windowMs, blockMs })(req, res, next);
  };
}
async function recordFailure(routeName, req) {
  const key = getKey(routeName, req);
  const now = Date.now();
  const row = (await db.query('SELECT counter::integer AS count, extract(epoch from blocked_until)*1000 AS until_ms, extract(epoch from last_attempt_at)*1000 AS last_attempt_ms, extract(epoch from window_started_at)*1000 AS window_started_ms FROM rate_limits WHERE key = $1', [key])).rows[0]
    || { count: 0, until_ms: 0, last_attempt_ms: 0 };
  // Если уже в блоке — не увеличиваем счётчик, но продлеваем блок.
  if (row.until_ms > now) {
    const newUntil = Math.max(row.until_ms, now + getBlockMs(row.count));
    await persistLimit(key, row.count, newUntil, newUntil);
    return;
  }
  const count = row.count + 1;
  const blockMs = getBlockMs(count);
  const until = blockMs > 0 ? now + blockMs : 0;
  // При блокировке last_attempt_ms = until_ms — чтобы WINDOW_MS не стирал эскалацию.
  const lastAttempt = blockMs > 0 ? now + blockMs : now;
  await persistLimit(key, count, until, lastAttempt);
  if (blockMs > 0) {
    try {
      await audit(req, 'auth.brute_force', null, null, {
        route: routeName,
        attempts: count,
        block_ms: blockMs,
        login: String(req.body?.login || req.body?.name || '').slice(0, 200) || null,
      });
    } catch { /* ignore */ }
  }
}
async function recordSuccess(routeName, req) {
  await db.query('DELETE FROM rate_limits WHERE key = $1', [getKey(routeName, req)]);
}

function adminRateLimit() {
  const max = 60;
  const windowMs = 60_000;
  return async (req, res, next) => {
    // Если уже авторизован — пропускаем (сессия защищает лучше).
    if (req.session?.adminId) return next();
    const key = `admin:${getIp(req)}`;
    const now = Date.now();
    let row = (await db.query('SELECT counter::integer AS count, extract(epoch from blocked_until)*1000 AS until_ms, extract(epoch from last_attempt_at)*1000 AS last_attempt_ms, extract(epoch from window_started_at)*1000 AS window_started_ms FROM rate_limits WHERE key = $1', [key])).rows[0];
    if (row) {
      if (row.until_ms > now) {
        const wait = Math.ceil((row.until_ms - now) / 1000);
        return res.status(429).json({ error: 'Слишком много запросов. Подождите ' + wait + ' сек.' });
      }
      if (now - row.last_attempt_ms > windowMs) {
        await db.query('DELETE FROM rate_limits WHERE key = $1', [key]);
        row = null;
      }
    }
    const count = (row?.count || 0) + 1;
    const blocked = count >= max;
    await persistLimit(key, blocked ? 0 : count, blocked ? now + 60_000 : 0, now);
    if (blocked) {
      try { await audit(req, 'rate_limit.block', 'admin', null, { action: 'admin_unauth', max, block_ms: 60_000 }); } catch { /* ignore */ }
      return res.status(429).json({ error: 'Слишком много запросов. Подождите 60 сек.' });
    }
    next();
  };
}
module.exports = {
  rateLimitLogin,
  rateLimitAction,
  chatRateLimit,
  submitRateLimit,
  recordFailure,
  recordSuccess,
  adminRateLimit,
};