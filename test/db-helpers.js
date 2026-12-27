/**
 * @file Утилита для PostgreSQL-запросов в E2E-тестах.
 * Заменяет SQLite-style db.prepare() на PostgreSQL db.query().
 * @module test/db-helpers
 */
'use strict';
const db = require('../database');

/**
 * Выполняет запрос и возвращает первую строку.
 * Поддерживает ? плейсхолдеры (преобразует в $1, $2, ...).
 * @param {string} sql
 * @param {...*} params
 * @returns {Promise<object|null>}
 */
async function get(sql, ...params) {
  // Преобразуем ? в $1, $2, ... для PostgreSQL
  let i = 0;
  const pgSql = sql.replace(/\?/g, () => `$${++i}`);
  const { rows } = await db.query(pgSql, params);
  return rows[0] || null;
}

/**
 * Выполняет запрос без возврата данных (INSERT/UPDATE/DELETE).
 * @param {string} sql
 * @param {...*} params
 * @returns {Promise<void>}
 */
async function run(sql, ...params) {
  await db.query(sql, params);
}

module.exports = { get, run };
