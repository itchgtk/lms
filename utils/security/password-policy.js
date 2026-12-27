/**
 * @file Политика паролей.
 * @module utils/security/password-policy
 */
'use strict';
const crypto = require('node:crypto');

const MIN_LENGTH = 8;
const MAX_LENGTH = 200;

const LEVEL_RULES = Object.freeze({
  basic: {
    minLength: 8,
    requireLetter: true,
    requireDigit: true,
    requireUpper: false,
    requireSpecial: false,
  },
  medium: {
    minLength: 8,
    requireLetter: true,
    requireDigit: true,
    requireUpper: true,
    requireSpecial: false,
  },
  strong: {
    minLength: 10,
    requireLetter: true,
    requireDigit: true,
    requireUpper: true,
    requireSpecial: true,
  },
});

const DEFAULT_LEVEL = 'medium';
const SPECIAL_RE = /[^A-Za-zА-Яа-яЁё0-9]/;

function resolveLevel(level) {
  const raw = String(level || DEFAULT_LEVEL).toLowerCase();
  return Object.prototype.hasOwnProperty.call(LEVEL_RULES, raw) ? raw : DEFAULT_LEVEL;
}

/**
 * @param {string} password
 * @param {object} [opts]
 * @param {string} [opts.login]
 * @param {string} [opts.level]
 * @returns {string[]}
 */
function validatePassword(password, { login, level } = {}) {
  const value = String(password == null ? '' : password);
  const resolved = resolveLevel(level);
  const rules = LEVEL_RULES[resolved];
  const errors = [];

  if (!value) return ['Пароль не может быть пустым.'];
  if (value.length < rules.minLength) {
    errors.push(`Минимум ${rules.minLength} символов.`);
  }
  if (value.length > MAX_LENGTH) errors.push(`Пароль не должен превышать 200 символов.`);
  if (rules.requireLetter && !/[A-Za-zА-Яа-яЁё]/.test(value)) {
    errors.push('Пароль должен содержать буквы.');
  }
  if (rules.requireDigit && !/\d/.test(value)) {
    errors.push('Пароль должен содержать цифры.');
  }
  if (rules.requireUpper && !/[A-ZА-ЯЁ]/.test(value)) {
    errors.push('Пароль должен содержать заглавные буквы.');
  }
  if (rules.requireSpecial && !SPECIAL_RE.test(value)) {
    errors.push('Пароль должен содержать спецсимволы.');
  }
  if (login) {
    const loginLower = String(login).trim().toLowerCase();
    if (loginLower && value.toLowerCase() === loginLower) {
      errors.push('Пароль не должен совпадать с логином.');
    }
  }
  return errors;
}

/**
 * Проверка: валиден ли пароль для заданного уровня.
 */
function isStrongEnough(password, opts) {
  return validatePassword(password, opts).length === 0;
}

/**
 * Требования для UI — возвращает массив объектов с полем key.
 */
function getPasswordRequirements({ level } = {}) {
  const resolved = resolveLevel(level);
  const rules = LEVEL_RULES[resolved];
  const items = [{ key: 'length', text: `Минимум ${rules.minLength} символов.` }];
  if (rules.requireLetter) items.push({ key: 'letter', text: 'Должны быть буквы.' });
  if (rules.requireDigit) items.push({ key: 'digit', text: 'Хотя бы одна цифра.' });
  if (rules.requireUpper) items.push({ key: 'upper', text: 'Хотя бы одна заглавная буква.' });
  if (rules.requireSpecial) items.push({ key: 'special', text: 'Хотя бы один спецсимвол.' });
  return items;
}

/**
 * Разрешение правил: уровень + возможные оверрайды.
 */
function resolveRules({ level, minLength } = {}) {
  const resolved = resolveLevel(level);
  const rules = { ...LEVEL_RULES[resolved] };
  if (minLength != null) rules.minLength = Number(minLength);
  return { level: resolved, rules };
}

/** Временный пароль из цифр — для выдачи преподавателем/админом. */
function randomNumericPassword(length = 8) {
  const n = Math.max(4, Math.min(32, Math.trunc(Number(length) || 8)));
  let out = '';
  for (let i = 0; i < n; i++) out += String(crypto.randomInt(0, 10));
  return out;
}

module.exports = {
  LEVEL_RULES,
  MIN_LENGTH,
  MAX_LENGTH,
  getPasswordRequirements,
  validatePassword,
  isStrongEnough,
  resolveRules,
  randomNumericPassword,
};
