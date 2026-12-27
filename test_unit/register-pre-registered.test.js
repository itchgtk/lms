'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const {
  checkActivationCode,
  recordFailedAttempt,
  clearActivation,
} = require('../utils/security/activation');

describe('register pre-registered flow', () => {
  test('valid hashed activation code allows registration', async () => {
    const student = {
      application_status: 'pre_registered',
      activation_code_hash: await bcrypt.hash('123456', 4),
    };
    assert.deepEqual(await checkActivationCode(student, '123456'), { valid: true });
  });

  test('invalid activation code is rejected', async () => {
    const student = {
      application_status: 'pre_registered',
      activation_code_hash: await bcrypt.hash('123456', 4),
    };
    assert.deepEqual(await checkActivationCode(student, '654321'), {
      valid: false, error: 'code_incorrect',
    });
  });

  test('failed activation attempts update normalized student_profiles', async () => {
    const statements = [];
    const mockDb = { query: async (sql, params) => {
      statements.push({ sql, params });
      if (sql.includes('RETURNING activation_attempts')) return { rows: [{ activation_attempts: 1 }] };
      return { rowCount: 1 };
    } };
    const result = await recordFailedAttempt(mockDb, 9);
    assert.equal(result.locked, false);
    assert.ok(statements.every(({ sql }) => sql.includes('student_profiles')));
    assert.ok(statements.every(({ params }) => params[0] === 9));
  });

  test('registration cleanup clears the student profile activation hash', async () => {
    let captured;
    const mockDb = { query: async (sql, params) => {
      captured = { sql, params };
      return { rowCount: 1 };
    } };
    await clearActivation(mockDb, 42);
    assert.match(captured.sql, /UPDATE student_profiles/);
    assert.match(captured.sql, /activation_code_hash=NULL/);
    assert.deepEqual(captured.params, [42]);
  });
});
