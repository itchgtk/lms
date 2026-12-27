/**
 * @file Яндекс Телемост API.
 * Создание видеовстреч через access_token преподавателя.
 * @module services/telemost
 */
'use strict';
const https = require('node:https');
const settings = require('../config/settings');
const config = require('../config');
const telemostOauth = require('./telemost-oauth');

const LOG = '[telemost-api]';

/* ──────────────────────────────────────────────────────────────
   HTTP-утилиты
   ────────────────────────────────────────────────────────────── */

function postJson(host, path, body, token) {
  console.log(`${LOG} POST ${host}${path} token=${String(token).slice(0, 8)}... body=${JSON.stringify(body)}`);
  return new Promise((resolve, reject) => {
    const postData = JSON.stringify(body);
    const options = {
      hostname: host, path, method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `OAuth ${token}`,
        'Content-Length': Buffer.byteLength(postData),
      },
      timeout: 20_000,
    };
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          console.log(`${LOG} POST ${host}${path} response: status=${res.statusCode} body=${data.slice(0, 500)}`);
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(`Telemost API: HTTP ${res.statusCode} — ${json.message || json.description || ''}`));
            return;
          }
          resolve(json);
        } catch {
          reject(new Error(`Telemost API: parse error`));
        }
      });
    });
    req.on('error', (e) => {
      console.error(`${LOG} POST ${host}${path} error: ${e.message}`);
      reject(e);
    });
    req.on('timeout', () => {
      console.error(`${LOG} POST ${host}${path} timeout`);
      req.destroy();
      reject(new Error('Telemost API: timeout'));
    });
    req.write(postData);
    req.end();
  });
}

/* ──────────────────────────────────────────────────────────────
   API-функции
   ────────────────────────────────────────────────────────────── */

/**
 * Проверка: есть ли токен у преподавателя.
 */
async function hasTeacherToken(teacherId) {
  return telemostOauth.hasTeacherToken(teacherId);
}

/**
 * Создать встречу.
 * @param {number} teacherId
 * @param {string} title
 * @param {object} [overrides] — { waitingRoomLevel, broadcastEnabled, cohosts }
 */
async function createConference(teacherId, title, overrides = {}) {
  console.log(`${LOG} createConference: teacher_id=${teacherId} title="${title}" broadcast=${!!overrides.broadcastEnabled}`);
  const token = await telemostOauth.getTeacherToken(teacherId);
  const wr = overrides.waitingRoomLevel || settings.get('telemost.waitingRoomLevel') || 'PUBLIC';
  const broadcast = overrides.broadcastEnabled || settings.get('telemost.broadcastEnabled') === true;
  // Кохосты: сначала из overrides (от преподавателя), иначе админские
  const cohosts = (overrides.cohosts && overrides.cohosts.length > 0)
    ? overrides.cohosts
    : (settings.get('telemost.cohosts') || []);

  const body = { waiting_room_level: wr };

  // Автоконспектирование и автозапись (из настроек админа)
  if (settings.get('telemost.isAutoSummarizationEnabled')) {
    body.is_auto_summarization_enabled = true;
  }
  if (settings.get('telemost.isAutoCloudRecordingEnabled')) {
    body.is_auto_cloud_recording_enabled = true;
  }

  // Трансляция — объект live_stream (не broadcast_enabled)
  if (broadcast) {
    body.live_stream = {
      access_level: 'PUBLIC',
      title: title || 'Без названия',
    };
  }

  // Кохосты — email-адреса модераторов
  if (cohosts.length > 0) {
    body.cohosts = cohosts.map((email) => ({ email }));
  }

  try {
    const result = await postJson(
      'cloud-api.yandex.net', '/v1/telemost-api/conferences', body, token
    );
    console.log(`${LOG} createConference success: id=${result.id} join_url=${result.join_url}`);
    return { id: result.id, join_url: result.join_url, live_stream: result.live_stream };
  } catch (e) {
    console.error(`${LOG} createConference FAILED: ${e.message}`);
    throw e;
  }
}

/**
 * Удалить встречу.
 */
async function deleteConference(teacherId, conferenceId) {
  console.log(`${LOG} deleteConference: teacher_id=${teacherId} conference_id=${conferenceId}`);
  const token = await telemostOauth.getTeacherToken(teacherId);

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'cloud-api.yandex.net',
      path: `/v1/telemost-api/conferences/${conferenceId}`,
      method: 'DELETE',
      headers: { 'Authorization': `OAuth ${token}` },
      timeout: 20_000,
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        console.log(`${LOG} DELETE ${conferenceId} response: status=${res.statusCode} body=${data.slice(0, 500)}`);
        if (res.statusCode < 200 || res.statusCode >= 300) {
          reject(new Error(`Telemost API: HTTP ${res.statusCode}`));
          return;
        }
        console.log(`${LOG} deleteConference success: conference_id=${conferenceId}`);
        resolve();
      });
    });
    req.on('error', (e) => {
      console.error(`${LOG} deleteConference error: ${e.message}`);
      reject(e);
    });
    req.on('timeout', () => {
      console.error(`${LOG} deleteConference timeout`);
      req.destroy();
      reject(new Error('Telemost API: timeout'));
    });
    req.end();
  });
}

/**
 * URL авторизации для OAuth-потока преподавателя.
 * Scope соответствует документации Яндекс Телемост.
 */
function getAuthorizeUrl() {
  const clientId = config.YANDEX_OAUTH_CLIENT_ID;
  if (!clientId) throw new Error('Yandex OAuth не настроен: нет Client ID');

  const redirectUri = (config.YANDEX_OAUTH_REDIRECT_URI || 'http://127.0.0.1:3000')
    .replace(/\/auth\/yandex\/callback$/, '/auth/yandex/callback');

  const url = new URL('https://oauth.yandex.ru/authorize');
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', 'telemost-api:conferences.create telemost-api:conferences.read telemost-api:conferences.update');
  console.log(`${LOG} getAuthorizeUrl: ${url.toString()}`);
  return url.toString();
}

module.exports = {
  createConference,
  deleteConference,
  hasTeacherToken,
  getAuthorizeUrl,
};
