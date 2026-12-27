/**
 * @file Коды активации.
 * @module utils/security/activation
 */
'use strict';
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { sqlToMs } = require('../data/dates');

const MAX_ATTEMPTS = 3;
const LOCK_MINUTES = 30;
const CODE_LENGTH = 6;

/** Генерация числового кода из CODE_LENGTH цифр. */
function generateActivationCode() {
  const digits = Array.from({ length: CODE_LENGTH }, () =>
    crypto.randomInt(0, 10).toString()
  ).join('');
  return digits;
}

/**
 * @param {object} student строка с activation_code_hash / activation_locked_until
 * @param {string} code
 * @returns {{valid: boolean, locked?: boolean, remainingMinutes?: number, error?: string}}
 */
async function checkActivationCode(student, code) {
  if (!student || !student.activation_code_hash) return { valid: false, error: 'no_code_set' };
  const lockedUntil = sqlToMs(student.activation_locked_until);
  if (lockedUntil != null && lockedUntil > Date.now()) {
    return {
      valid: false, locked: true,
      remainingMinutes: Math.max(0, Math.ceil((lockedUntil - Date.now()) / 60000)),
    };
  }
  const given = String(code || '').trim().toUpperCase();
  if (!given || !(await bcrypt.compare(given, student.activation_code_hash))) {
    return { valid: false, error: 'code_incorrect' };
  }
  return { valid: true };
}

/**
 * Неудачная попытка. Счётчик увеличивается атомарно в SQL —
 * параллельные запросы не теряют инкременты.
 */
async function recordFailedAttempt(db, studentId) {
  // Истёкшая блокировка обнуляет счётчик, иначе первая же попытка запирала бы снова.
  await db.query(
    `UPDATE student_profiles SET activation_attempts=0,activation_locked_until=NULL
     WHERE student_id=$1 AND activation_locked_until IS NOT NULL
       AND activation_locked_until<CURRENT_TIMESTAMP`,
    [studentId]
  );
  const r = await db.query(
    `UPDATE student_profiles
     SET activation_attempts=activation_attempts+1,
         activation_locked_until=CASE WHEN activation_attempts+1 >= $2
           THEN CURRENT_TIMESTAMP+make_interval(mins=>$3) ELSE NULL END
     WHERE student_id=$1 RETURNING activation_attempts`,
    [studentId, MAX_ATTEMPTS, LOCK_MINUTES]
  );
  const attempts = Number(r.rows[0]?.activation_attempts || 0);
  if (attempts >= MAX_ATTEMPTS) {
    return {
      attempts,
      locked: true,
      message: `Слишком много попыток. Аккаунт заблокирован на ${LOCK_MINUTES} минут.`,
    };
  }
  return {
    attempts,
    locked: false,
    message: `Неверный код активации. Осталось попыток: ${MAX_ATTEMPTS - attempts}.`,
  };
}

async function resetActivationCode(db, studentId) {
  const newCode = generateActivationCode();
  const hash = await bcrypt.hash(newCode, 12);
  await db.query(
    `UPDATE student_profiles SET activation_code_hash=$1,activation_attempts=0,
       activation_locked_until=NULL WHERE student_id=$2`, [hash, studentId]
  );
  return { newCode };
}

async function clearActivation(db, studentId) {
  await db.query(
    `UPDATE student_profiles SET activation_code_hash=NULL,activation_attempts=0,
       activation_locked_until=NULL WHERE student_id=$1`,
    [studentId]
  );
}

module.exports = {
  generateActivationCode,
  checkActivationCode,
  recordFailedAttempt,
  resetActivationCode,
  clearActivation,
  MAX_ATTEMPTS,
  LOCK_MINUTES,
};
