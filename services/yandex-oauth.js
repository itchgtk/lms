/**
 * @file Yandex OAuth 2.0.
 * @module services/yandex-oauth
 */
'use strict';
const config = require('../config');
const { postForm, getJson } = require('../utils/net/http');

const OAUTH_HOST = 'oauth.yandex.ru';
const LOGIN_HOST = 'login.yandex.ru';
const DEFAULT_SCOPE = 'login:email login:info telemost-api:conferences.read telemost-api:conferences.create telemost-api:conferences.delete directory:read_organization';

function getAuthorizeUrl({ clientId, redirectUri, scope }) {
  if (!clientId) throw new Error('Yandex OAuth: не указан Client ID');
  if (!redirectUri) throw new Error('Yandex OAuth: не указан redirect URI');
  const url = new URL('https://oauth.yandex.ru/authorize');
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', scope || DEFAULT_SCOPE);
  return url.toString();
}

async function exchangeCode({ clientId, clientSecret, redirectUri }, code) {
  // RFC 6749 §4.1.3: redirect_uri обязателен, если он был в authorize-запросе.
  const uri = String(redirectUri || config.YANDEX_OAUTH_REDIRECT_URI || '').trim();
  const form = {
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
    client_secret: clientSecret,
  };
  if (uri) form.redirect_uri = uri;
  const data = await postForm(OAUTH_HOST, '/token', form);
  if (!data.access_token) throw new Error('Yandex не вернул access_token');
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token || '',
    expires_in: Number(data.expires_in) || 0,
  };
}

async function refreshAccessToken({ clientId, clientSecret }, refreshToken) {
  const data = await postForm(OAUTH_HOST, '/token', {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: clientId,
    client_secret: clientSecret,
  });
  if (!data.access_token) throw new Error('Yandex не вернул access_token при обновлении');
  return {
    access_token: data.access_token,
    // Яндекс не всегда ротирует refresh_token — сохраняем прежний.
    refresh_token: data.refresh_token || refreshToken,
    expires_in: Number(data.expires_in) || 0,
  };
}

async function getUserInfo(accessToken) {
  const raw = await getJson(LOGIN_HOST, '/info?format=json', accessToken);
  // Без id нельзя привязывать аккаунт: пустой yandex_id совпадёт у всех таких входов.
  if (!raw || !raw.id) throw new Error('Яндекс не вернул идентификатор пользователя');
  return raw;
}

function normalizeUser(raw) {
  const emails = (Array.isArray(raw.emails) ? raw.emails : [])
    .map((e) => String(e || '').trim())
    .filter(Boolean);
  const email = String(raw.default_email || '').trim() || emails[0] || '';
  return {
    yandexId: String(raw.id || ''),
    email: email.toLowerCase(),
    lastName: String(raw.last_name || ''),
    firstName: String(raw.first_name || ''),
    middleName: String(raw.middle_name || ''),
    displayName: String(raw.display_name || ''),
    realName: String(raw.real_name || ''),
    authHost: raw.auth_host || null,
  };
}

/**
 * Проверка принадлежности пользователя к организации Yandex 360.
 * @param {string} accessToken — OAuth токен
 * @param {string} orgId — ID организации Yandex 360
 * @returns {Promise<boolean>} — true если пользователь состоит в организации
 */
async function checkOrganization(accessToken, orgId) {
  if (!orgId) return true; // orgId не настроен — пропускаем
  try {
    const raw = await getJson('api360.yandex.net', `/directory/v1/org`, accessToken);
    const orgs = raw && raw.organizations ? raw.organizations : [];
    const isInOrg = orgs.some(o => String(o.id) === String(orgId));
    return isInOrg;
  } catch (e) {
    console.error('[yandex-oauth] Ошибка проверки организации:', e.message);
    return false;
  }
}

/**
 * Проверка настроек OAuth.
 * Проверяет формат значений и собирает authorize URL; секрет не отправляется
 * наружу — реальная проверка учётных данных происходит при первом входе.
 */
async function checkConfig(clientId, clientSecret, redirectUri) {
  const id = String(clientId || '').trim();
  const secret = String(clientSecret || '').trim();
  if (!id || !secret) {
    return { ok: false, error: 'Заполните Client ID и Client Secret.' };
  }
  if (/\s/.test(id) || /\s/.test(secret)) {
    return { ok: false, error: 'Client ID и Client Secret не должны содержать пробелов.' };
  }
  const uri = String(redirectUri || '').trim();
  if (uri) {
    let parsed;
    try { parsed = new URL(uri); }
    catch { return { ok: false, error: 'Redirect URI должен быть абсолютным URL.' }; }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { ok: false, error: 'Redirect URI должен использовать http или https.' };
    }
  }
  const url = new URL('https://oauth.yandex.ru/authorize');
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', id);
  if (uri) url.searchParams.set('redirect_uri', uri);
  return { ok: true, authorizeUrl: url.toString() };
}

module.exports = {
  getAuthorizeUrl,
  exchangeCode,
  refreshAccessToken,
  getUserInfo,
  normalizeUser,
  checkOrganization,
  checkConfig,
};