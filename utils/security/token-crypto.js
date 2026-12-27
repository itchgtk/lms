/**
 * @file Шифрование/расшифровка токенов на стороне приложения.
 * @module utils/security/token-crypto
 */
'use strict';

const crypto = require('node:crypto');

const ALGORITHM = 'aes-256-gcm';
const ENCODING = 'base64';

/**
 * Получает ключ шифрования из config.SESSION_SECRET (единый источник).
 * @returns {Buffer}
 */
function getKey() {
  const config = require('../../config');
  const secret = config.SESSION_SECRET || '';
  const hash = crypto.createHash('sha256').update(secret + ':token-crypto-key').digest();
  return hash;
}

/**
 * Шифрует значение (токен) с помощью AES-256-GCM.
 * @param {string} plaintext — исходное значение.
 * @returns {string} строка в формате iv:ciphertext:tag (base64).
 */
function encryptToken(plaintext) {
  if (!plaintext) return '';
  const iv = crypto.randomBytes(16);
  const key = getKey();
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  let encrypted = cipher.update(plaintext, 'utf8', ENCODING);
  encrypted += cipher.final(ENCODING);
  const tag = cipher.getAuthTag();
  return `${iv.toString(ENCODING)}:${encrypted}:${tag.toString(ENCODING)}`;
}

/**
 * Расшифровывает значение, зашифрованное encryptToken.
 * @param {string} ciphertext — строка в формате iv:ciphertext:tag.
 * @returns {string|null} исходное значение или null при ошибке.
 */
function decryptToken(ciphertext) {
  if (!ciphertext) return null;
  try {
    const parts = ciphertext.split(':');
    if (parts.length !== 3) return null;
    const [ivStr, encrypted, tagStr] = parts;
    const iv = Buffer.from(ivStr, ENCODING);
    const key = getKey();
    const tag = Buffer.from(tagStr, ENCODING);
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    let decrypted = decipher.update(encrypted, ENCODING, 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  } catch {
    return null;
  }
}

module.exports = { encryptToken, decryptToken };
