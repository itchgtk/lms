'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const {
  generateActivationCode,
  checkActivationCode,
  recordFailedAttempt,
  resetActivationCode,
  clearActivation,
  MAX_ATTEMPTS,
} = require('../utils/security/activation');

const hashCode = (code) => bcrypt.hash(code, 4);

describe('generateActivationCode', () => {
  test('returns six decimal digits', () => {
    const code = generateActivationCode();
    assert.match(code, /^[0-9]{6}$/);
  });
});

describe('checkActivationCode', () => {
  test('accepts users without an activation hash', async () => {
    assert.deepEqual(await checkActivationCode({ application_status: 'approved' }, '123456'), { valid: true });
    assert.deepEqual(await checkActivationCode({ activation_code_hash: null }, '123456'), { valid: true });
  });

  test('compares a supplied code with the bcrypt hash from student_profiles', async () => {
    const student = { activation_code_hash: await hashCode('123456') };
    assert.deepEqual(await checkActivationCode(student, '123456'), { valid: true });
    assert.deepEqual(await checkActivationCode(student, '654321'), { valid: false, error: 'code_incorrect' });
  });

  test('honors activation_locked_until before checking the hash', async () => {
    const student = {
      activation_code_hash: await hashCode('123456'),
      activation_locked_until: new Date(Date.now() + 60_000).toISOString(),
    };
    const result = await checkActivationCode(student, '123456');
    assert.equal(result.valid, false);
    assert.equal(result.locked, true);
    assert.ok(result.remainingMinutes >= 0 && result.remainingMinutes <= 1);
  });

  test('allows a correct code after an expired lock', async () => {
    const student = {
      activation_code_hash: await hashCode('123456'),
      activation_locked_until: new Date(Date.now() - 60_000).toISOString(),
    };
    assert.deepEqual(await checkActivationCode(student, '123456'), { valid: true });
  });
});

describe('student_profiles activation persistence', () => {
  test('failed attempts update student_profiles by student_id', async () => {
    const statements = [];
    let updateCount = 0;
    const mockDb = { query: async (sql, params) => {
      statements.push({ sql, params });
      if (sql.includes('RETURNING activation_attempts')) {
        updateCount++;
        return { rows: [{ activation_attempts: updateCount }] };
      }
      return { rowCount: 1 };
    } };
    const result = await recordFailedAttempt(mockDb, 17);
    assert.equal(result.attempts, 1);
    assert.match(statements[0].sql, /UPDATE student_profiles/);
    assert.match(statements[1].sql, /WHERE student_id=\$1 RETURNING activation_attempts/);
    assert.deepEqual(statements[1].params, [17, MAX_ATTEMPTS, 30]);
  });

  test('reset stores a bcrypt hash, not the plaintext code', async () => {
    let captured;
    const mockDb = { query: async (sql, params) => {
      captured = { sql, params };
      return { rowCount: 1 };
    } };
    const result = await resetActivationCode(mockDb, 23);
    assert.match(captured.sql, /UPDATE student_profiles/);
    assert.match(captured.sql, /activation_code_hash/);
    assert.deepEqual(captured.params.slice(1), [23]);
    assert.notEqual(captured.params[0], result.newCode);
    assert.equal(await bcrypt.compare(result.newCode, captured.params[0]), true);
  });

  test('clear resets the normalized student profile fields', async () => {
    let captured;
    const mockDb = { query: async (sql, params) => {
      captured = { sql, params };
      return { rowCount: 1 };
    } };
    await clearActivation(mockDb, 42);
    assert.match(captured.sql, /UPDATE student_profiles/);
    assert.match(captured.sql, /activation_code_hash=NULL/);
    assert.match(captured.sql, /WHERE student_id=\$1/);
    assert.deepEqual(captured.params, [42]);
  });
});

test('MAX_ATTEMPTS remains three', () => {
  assert.equal(MAX_ATTEMPTS, 3);
});
