/**
 * @file PostgreSQL: единый pg.Pool, типы дат, транзакции, инициализация.
 * Даты из БД — строки 'YYYY-MM-DD HH:MM:SS' (UTC), формат проекта.
 * @module database
 */
'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const { Pool, types } = require('pg');
const config = require('../config');
const settings = require('../config/settings');
const schema = require('./schema');
const { checkRequiredColumns, REQUIRED } = require('./schema-check');
const { initAdmin } = require('./init-admin');
const { seedDemo } = require('./seed-demo');
const { rotateAudit, rotateSlowLog, initAutoDisableExtendedAudit } = require('./rotations');
const { handleNotifyEvent } = require('../utils/system/counters-notify');

function parseTimestamp(raw) {
  if (raw == null) return null;
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.\d+)?([+-]\d{2}(?::?\d{2})?|Z)?$/.exec(raw);
  if (!m) return raw;
  const [, d, t, tz] = m;
  if (!tz) return `${d} ${t}`;
  const offset = tz === 'Z' ? 'Z' : (tz.length <= 3 ? `${tz}:00` : tz);
  const ms = Date.parse(`${d}T${t}${offset}`);
  if (Number.isNaN(ms)) return `${d} ${t}`;
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}
types.setTypeParser(1114, parseTimestamp);
types.setTypeParser(1184, parseTimestamp);
types.setTypeParser(20, (v) => (v == null ? null : Number(v)));
types.setTypeParser(1700, (v) => (v == null ? null : Number(v)));

const pool = new Pool({
  ...(config.DATABASE_URL
    ? { connectionString: config.DATABASE_URL }
    : {
        host: config.PGHOST, port: config.PGPORT, database: config.PGDATABASE,
        user: config.PGUSER, password: config.PGPASSWORD,
      }),
  ssl: config.PGSSL ? { rejectUnauthorized: config.PGSSL_REJECT_UNAUTHORIZED } : undefined,
  max: 10,
  application_name: 'lms',
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 30000,
  statement_timeout: 15000,
  idle_in_transaction_session_timeout: 10000,
  options: '-c timezone=UTC',
});
pool.on('error', (e) => console.error('[db] pool error:', e.message));

/**
 * Транзакция: выделенный клиент, BEGIN/COMMIT/ROLLBACK, release в finally.
 * @param {(client: import('pg').PoolClient) => Promise<any>} fn
 */
pool.transaction = async function transaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    throw e;
  } finally {
    client.release();
  }
};

/** Инициализация БД. Вызывается из server.js до запуска HTTP-сервера. */
async function init() {
  fs.mkdirSync(config.DATA_DIR, { recursive: true });
  const { rows } = await pool.query(
    "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE') AS initialized"
  );
  if (rows[0].initialized) {
    if (!(await checkRequiredColumns(pool, REQUIRED))) {
      console.error('');
      console.error('[db] СХЕМА НЕ СООТВЕТСТВУЕТ ЭТОЙ ВЕРСИИ.');
      console.error('     Автоматическое обновление схемы отключено. Пересоздайте БД и перезапустите приложение:');
      console.error(`DROP DATABASE ${config.PGDATABASE}; CREATE DATABASE ${config.PGDATABASE};`);
      console.error('');
      process.exit(1);
    }
  } else {
    await pool.query(schema);
    if (!(await checkRequiredColumns(pool, REQUIRED))) {
      throw new Error('[db] Newly initialized database does not match the required schema.');
    }
  }
  const schemaFingerprint = crypto.createHash('sha256').update(schema).digest('hex');
  const { rows: fingerprintRows } = await pool.query(
    "SELECT value FROM app_settings WHERE key = 'schema.fingerprint'"
  );
  if (fingerprintRows.length > 0 && fingerprintRows[0].value !== schemaFingerprint) {
    throw new Error('[db] Schema DDL changed. Recreate the development database; no automatic migration is performed.');
  }
  if (fingerprintRows.length === 0) {
    if (rows[0].initialized) {
      console.log('[db] Восстанавливаю fingerprint схемы...');
    }
    await pool.query(
      "INSERT INTO app_settings(key,value) VALUES('schema.fingerprint',$1::jsonb)",
      [JSON.stringify(schemaFingerprint)]
    );
  }

  await settings.init(pool);
  const defaults = settings.getAllDefaults();
  const keys = Object.keys(defaults);
  await pool.query(
    `INSERT INTO app_settings (key, value)
     SELECT k, v::jsonb FROM unnest($1::text[], $2::text[]) AS t(k, v)
     ON CONFLICT (key) DO NOTHING`,
    [keys, keys.map((k) => JSON.stringify(defaults[k]))]
  );
  await settings.refresh();

  await initAdmin(pool, config.ADMIN_NAME, config.ADMIN_PASSWORD, config.ADMIN_DISPLAY_NAME);

  if (settings.get('demo.enabled') && !config.IS_PRODUCTION) {
    await seedDemo(pool);
  }

  await rotateAudit(pool);
  setInterval(() => {
    rotateAudit(pool).catch((e) => console.error('[audit] rotation:', e.message));
  }, 24 * 60 * 60 * 1000).unref();
  await rotateSlowLog(pool);
  setInterval(() => {
    rotateSlowLog(pool).catch((e) => console.error('[slow-log] rotation:', e.message));
  }, 24 * 60 * 60 * 1000).unref();
  initAutoDisableExtendedAudit();

  initCountersListener(pool);
}

/**
 * LISTEN counters_update. Клиент выделен из пула навсегда, поэтому
 * остановка обязательна до pool.end() — иначе end() не дождётся release.
 */
function initCountersListener(p) {
  let client = null;
  let stopped = false;
  let reconnecting = false;

  function scheduleReconnect() {
    if (stopped || reconnecting) return;
    reconnecting = true;
    setTimeout(() => {
      reconnecting = false;
      connectAndListen().catch((e) => console.error('[db] LISTEN reconnect:', e.message));
    }, 5000).unref();
  }

  async function connectAndListen() {
    if (stopped) return;
    try {
      client = await p.connect();
      await client.query('LISTEN counters_update');
      console.log('[db] LISTEN counters_update — подключён');
      client.on('notification', (msg) => {
        if (!msg.payload) return;
        try { handleNotifyEvent(JSON.parse(msg.payload)); }
        catch (e) { console.error('[db] notification parse error:', e.message); }
      });
      client.on('error', (e) => {
        console.error('[db] listener error:', e.message);
        const lost = client;
        client = null;
        if (lost) { try { lost.release(true); } catch { /* ignore */ } }
        scheduleReconnect();
      });
    } catch (e) {
      console.error('[db] LISTEN connect error:', e.message);
      scheduleReconnect();
    }
  }

  p.stopCountersListener = async function stopCountersListener() {
    stopped = true;
    const c = client;
    client = null;
    if (!c) return;
    try { await c.query('UNLISTEN counters_update'); } catch { /* ignore */ }
    try { c.release(true); } catch { /* ignore */ }
  };

  connectAndListen().catch((e) => console.error('[db] LISTEN init:', e.message));
}

pool.init = init;
module.exports = pool;