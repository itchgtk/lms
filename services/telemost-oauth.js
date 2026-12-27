/**
 * @file OAuth Яндекс для Телемост — токены преподавателей.
 * @module services/telemost-oauth
 */
'use strict';
const db = require('../database');
const config = require('../config');
const { postForm } = require('../utils/net/http');
const { encryptToken, decryptToken } = require('../utils/security/token-crypto');

const TOKEN_HOST = 'oauth.yandex.ru';
const TOKEN_PATH = '/token';
const LOG = '[telemost-oauth]';

/**
 * Получает access_token преподавателя из teacher_profiles.
 * @param {number} teacherId
 * @returns {string}
 */
async function getTeacherToken(teacherId) {
  console.log(`${LOG} getTeacherToken: teacher_id=${teacherId}`);
  const row = (await db.query(
    'SELECT yandex_access_token_encrypted, yandex_refresh_token_encrypted FROM teacher_profiles WHERE teacher_id = $1',
    [teacherId]
  )).rows[0];

  if (!row || !row.yandex_access_token_encrypted) {
    console.warn(`${LOG} getTeacherToken: нет токена у teacher_id=${teacherId}`);
    throw new Error('Преподаватель не авторизован через Яндекс');
  }

  const token = decryptToken(row.yandex_access_token_encrypted);
  console.log(`${LOG} getTeacherToken: token=${token ? token.slice(0, 8) + '...' : 'N/A'}`);
  return token;
}

/**
 * Проверка: есть ли токен у преподавателя.
 */
async function hasTeacherToken(teacherId) {
  const row = (await db.query(
    'SELECT yandex_access_token_encrypted FROM teacher_profiles WHERE teacher_id = $1',
    [teacherId]
  )).rows[0];
  const has = !!(row && row.yandex_access_token_encrypted);
  console.log(`${LOG} hasTeacherToken: teacher_id=${teacherId} has=${has}`);
  return has;
}

/**
 * Обновляет access-токен преподавателя по refresh-токену.
 */
async function refreshTeacherToken(teacherId) {
  console.log(`${LOG} refreshTeacherToken: teacher_id=${teacherId}`);
  const row = (await db.query(
    'SELECT yandex_refresh_token_encrypted FROM teacher_profiles WHERE teacher_id = $1',
    [teacherId]
  )).rows[0];

  if (!row || !row.yandex_refresh_token_encrypted) {
    console.warn(`${LOG} refreshTeacherToken: нет refresh_token у teacher_id=${teacherId}`);
    throw new Error('Нет refresh-токена — выполните повторную авторизацию');
  }

  const clientId = config.YANDEX_OAUTH_CLIENT_ID;
  const clientSecret = config.YANDEX_OAUTH_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    throw new Error('Не заданы YANDEX_OAUTH_CLIENT_ID или YANDEX_OAUTH_CLIENT_SECRET');
  }

  const refreshToken = decryptToken(row.yandex_refresh_token_encrypted);
  console.log(`${LOG} refreshTeacherToken: отправляем refresh на oauth.yandex.ru/token`);
  const result = await postForm(TOKEN_HOST, TOKEN_PATH, {
    grant_type: 'refresh_token',
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
  });

  if (result.error) {
    console.error(`${LOG} refreshTeacherToken FAILED: ${result.error} - ${result.error_description || ''}`);
    throw new Error(
      `Telemost OAuth: refresh токен невалиден — ${result.error}: ${result.error_description || ''}`
    );
  }

  console.log(`${LOG} refreshTeacherToken: success access_token=${!!result.access_token}`);

  // Обновляем токены в teacher_profiles
  await db.query(
    'UPDATE teacher_profiles SET yandex_access_token_encrypted = $1, yandex_refresh_token_encrypted = $2 WHERE teacher_id = $3',
    [encryptToken(result.access_token), encryptToken(result.refresh_token || ''), teacherId]
  );

  return result.access_token;
}

module.exports = {
  getTeacherToken,
  hasTeacherToken,
  refreshTeacherToken,
};
