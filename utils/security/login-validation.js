/**
 * @file Валидация логинов.
 * @module utils/security/login-validation
 */
'use strict';
const config = require('../../config');

const MAX_LOGIN = 200;
// TLD от 2 букв, без пустых меток и без двух точек подряд.
const EMAIL_RE = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;
const STUDENT_ID_RE = /^[a-zA-Z0-9._-]{3,50}$/;

function normalizeEmail(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

function validateEmail(value) {
  const s = normalizeEmail(value);
  if (!s) return 'Укажите email.';
  if (s.length > MAX_LOGIN) return `Email длиннее ${MAX_LOGIN} символов.`;
  if (s.includes('..') || !EMAIL_RE.test(s)) return 'Некорректный email.';
  return null;
}

function validateStudentId(value) {
  const s = String(value == null ? '' : value).trim();
  if (!s) return 'Укажите логин.';
  if (!STUDENT_ID_RE.test(s)) {
    return 'Логин: 3–50 символов, латиница, цифры, точка, дефис, подчёркивание.';
  }
  return null;
}

/* ─── Преподаватель: всегда email ─── */
const normalizeTeacherLogin = normalizeEmail;
const validateTeacherLogin = validateEmail;

/* ─── Студент: тип из настройки ─── */
function normalizeStudentLogin(value) {
  return config.STUDENT_LOGIN_TYPE === 'email'
    ? normalizeEmail(value)
    : String(value == null ? '' : value).trim();
}

function validateStudentLogin(value) {
  return config.STUDENT_LOGIN_TYPE === 'email'
    ? validateEmail(value)
    : validateStudentId(value);
}

/* ─── Студент: тип задан явно (форма создания в админке) ─── */
function normalizeStudentLoginByType(value, type) {
  return type === 'email' ? normalizeEmail(value) : String(value == null ? '' : value).trim();
}

function validateStudentLoginByType(value, type) {
  return type === 'email' ? validateEmail(value) : validateStudentId(value);
}

/* ─── Студент: тип определяется по наличию '@' ─── */
function normalizeStudentLoginAuto(value) {
  const s = String(value == null ? '' : value).trim();
  return s.includes('@') ? s.toLowerCase() : s;
}

function validateStudentLoginAuto(value) {
  const s = String(value == null ? '' : value).trim();
  if (!s) return 'Укажите логин.';
  return s.includes('@') ? validateEmail(s) : validateStudentId(s);
}

module.exports = {
  normalizeEmail,
  validateEmail,
  validateStudentId,
  normalizeTeacherLogin,
  validateTeacherLogin,
  normalizeStudentLogin,
  validateStudentLogin,
  normalizeStudentLoginByType,
  validateStudentLoginByType,
  normalizeStudentLoginAuto,
  validateStudentLoginAuto,
};