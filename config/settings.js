/**
 * @file Хранение и управление настройками приложения (БД + кэш).
 * Кэш загружается асинхронно в init() до запуска HTTP-сервера;
 * get() после init работает синхронно из кэша.
 * @module config/settings
 */
'use strict';
const DEFAULTS = require('./settings-defaults');

let dbRef = null;
let cache = null;

async function init(db) {
  dbRef = db;
  cache = await loadFromDb();
}

function ensureInit() {
  if (!dbRef || !cache) throw new Error('[settings] init(db) не был вызван');
}

async function loadFromDb() {
  const { rows } = await dbRef.query('SELECT key, value FROM app_settings');
  const out = { ...DEFAULTS };
  for (const row of rows) {
    if (!isKnownKey(row.key)) continue;
    if (typeof row.value === 'string') {
      try { out[row.key] = JSON.parse(row.value); }
      catch { out[row.key] = row.value; }
    } else {
      out[row.key] = row.value;
    }
  }
  return out;
}

function isKnownKey(key) {
  return Object.prototype.hasOwnProperty.call(DEFAULTS, key);
}

function get(key) {
  if (!isKnownKey(key)) throw new Error(`[settings] unknown key: ${key}`);
  if (!dbRef || !cache) return DEFAULTS[key];
  return cache[key];
}

async function set(key, value) {
  if (!isKnownKey(key)) throw new Error(`[settings] unknown key: ${key}`);
  ensureInit();
  await dbRef.query(`
    INSERT INTO app_settings (key, value, updated_at)
    VALUES ($1, $2, CURRENT_TIMESTAMP)
    ON CONFLICT (key) DO UPDATE SET
      value = excluded.value,
      updated_at = CURRENT_TIMESTAMP
  `, [key, JSON.stringify(value)]);
  cache[key] = value;
}

async function setMany(pairs) {
  ensureInit();
  await dbRef.transaction(async (client) => {
    for (const [key, value] of Object.entries(pairs)) {
      if (!isKnownKey(key)) continue;
      await client.query(`
        INSERT INTO app_settings (key, value, updated_at)
        VALUES ($1, $2, CURRENT_TIMESTAMP)
        ON CONFLICT (key) DO UPDATE SET
          value = excluded.value,
          updated_at = CURRENT_TIMESTAMP
      `, [key, JSON.stringify(value)]);
      cache[key] = value;
    }
  });
}

function getAll() {
  ensureInit();
  return { ...cache };
}

async function refresh() {
  ensureInit();
  cache = await loadFromDb();
}

function getAllDefaults() {
  return { ...DEFAULTS };
}

module.exports = {
  init, get, set, setMany, getAll, refresh,
  getAllDefaults, DEFAULTS,
};
