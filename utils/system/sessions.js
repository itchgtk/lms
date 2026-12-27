/**
 * @file Версии сессий: инвалидация остальных сессий пользователя.
 * @module utils/system/sessions
 */
'use strict';
const db = require('../../database');

// Имена таблиц — только из белого списка (§5).
const SESSION_TABLES = Object.freeze({
  admin: 'users',
  admins: 'users',
  teacher: 'users',
  teachers: 'users',
  student: 'users',
  students: 'users',
  user: 'users',
  users: 'users',
});

function tableOf(name) {
  const table = SESSION_TABLES[String(name)];
  if (!table) throw new Error(`Недопустимая таблица сессий: ${name}`);
  return table;
}

/**
 * Увеличивает session_version — все прочие сессии пользователя перестанут
 * проходить проверку в load-current-user.
 * @returns {Promise<number|null>} новая версия (чтобы не делать второй SELECT)
 */
async function bumpSessionVersion(name, id) {
  const table = tableOf(name);
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n < 1) return null;
  const r = await db.query(
    `UPDATE ${table} SET session_version = session_version + 1
     WHERE id = $1 RETURNING session_version`,
    [n]
  );
  return r.rows[0] ? Number(r.rows[0].session_version) : null;
}

/** Пакетный вариант для массовых операций. */
async function bumpSessionVersionMany(name, ids) {
  const table = tableOf(name);
  const list = [...new Set((ids || []).map(Number))]
    .filter((n) => Number.isSafeInteger(n) && n > 0);
  if (list.length === 0) return 0;
  const r = await db.query(
    `UPDATE ${table} SET session_version = session_version + 1
     WHERE id = ANY($1::int[])`,
    [list]
  );
  return r.rowCount;
}

module.exports = { SESSION_TABLES, bumpSessionVersion, bumpSessionVersionMany };