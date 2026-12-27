/**
 * @file Генерация случайных паролей.
 * @module utils/security/random-password
 */
'use strict';
const crypto = require('node:crypto');

const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITS = '23456789';
const SPECIAL = '!@#$%^&*()-_=+';
const ALL = LOWER + UPPER + DIGITS + SPECIAL;

const MIN_LEN = 8;
const MAX_LEN = 128;

function pick(chars) {
  return chars[crypto.randomInt(0, chars.length)];
}

/** Fisher–Yates на crypto.randomInt — без смещения модуля. */
function secureShuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Пароль гарантированно содержит строчную, заглавную, цифру и спецсимвол —
 * иначе случайная строка могла не пройти политику уровня strong.
 * Похожие символы (l/I/1/O/0) исключены: пароль диктуют вслух.
 */
function generateRandomPassword(length = 16) {
  const n = Math.max(MIN_LEN, Math.min(MAX_LEN, Math.trunc(Number(length) || 16)));
  const chars = [pick(LOWER), pick(UPPER), pick(DIGITS), pick(SPECIAL)];
  while (chars.length < n) chars.push(pick(ALL));
  return secureShuffle(chars).join('');
}

module.exports = { generateRandomPassword };