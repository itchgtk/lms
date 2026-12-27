/**
 * @file Валидация ссылок.
 * @module utils/security/validation
 */
'use strict';

const MAX_URL = 1000;
const MAX_HOSTS = new Set(['max.ru', 'www.max.ru']);

/**
 * Разбирает абсолютный http(s)-URL.
 * Схемы javascript:/data:, userinfo в URL и не-http протоколы отклоняются.
 * @returns {URL|null}
 */
function parseHttpUrl(raw, maxLen = MAX_URL) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.length > maxLen) return null;
  if (!/^https?:\/\//i.test(s)) return null;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  // user:pass@host — типичная маскировка фишинговой ссылки.
  if (u.username || u.password) return null;
  if (!u.hostname) return null;
  return u;
}

/** @returns {string|null} нормализованный URL либо null. */
function sanitizeUrlOrNull(raw) {
  const u = parseHttpUrl(raw);
  return u ? u.toString() : null;
}

/** Ссылка на канал MAX: только https и только max.ru. */
function sanitizeMaxUrlOrNull(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  const u = parseHttpUrl(s, 500);
  if (!u) return null;
  if (u.protocol !== 'https:') return null;
  if (!MAX_HOSTS.has(u.hostname.toLowerCase())) return null;
  return u.toString();
}

module.exports = { sanitizeUrlOrNull, sanitizeMaxUrlOrNull };