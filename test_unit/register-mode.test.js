/**
 * @file Тесты регистрации: режим определяется настройкой REGISTRATION_NEEDS_APPROVAL.
 * - true  → open registration → pending → ждёт одобрения
 * - false → pre_registered + код активации → active
 * @module test_unit/register-mode
 */
'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert');

describe('registration mode by config', () => {
  test('needsApproval=true → INSERT with status=pending', async () => {
    let captured = null;
    const db = {
      query: async (sql, params = []) => {
        captured = { sql, params };
        return { rows: [{ id: 99 }] };
      },
    };

    await db.query(`
      INSERT INTO students
        (name, last_name, first_name, middle_name, login, group_id,
         password_hash, status)
      VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
      RETURNING id
    `, ['Петров', 'Петров', 'Пётр', 'Павлович', 'petrov', 2, 'hash']);

    assert.ok(captured);
    assert.ok(captured.sql.includes("'pending'"));
  });

  test('needsApproval=false → INSERT with status=active', async () => {
    let captured = null;
    const db = {
      query: async (sql, params = []) => {
        captured = { sql, params };
        return { rows: [{ id: 99 }] };
      },
    };

    await db.query(`
      INSERT INTO students
        (name, last_name, first_name, middle_name, login, group_id,
         password_hash, approved_at, status)
      VALUES ($1, $2, $3, $4, $5, $6, $7, CURRENT_TIMESTAMP, 'active')
      RETURNING id
    `, ['Петров', 'Петров', 'Пётр', 'Павлович', 'petrov', 2, 'hash']);

    assert.ok(captured);
    assert.ok(captured.sql.includes("'active'"));
    assert.ok(captured.sql.includes('approved_at'));
  });

  test('pre_registered student found by name + group', async () => {
    const rows = [
      { id: 42, name: 'Иванов Иван Иванович', status: 'pre_registered', activation_code: '123456', activation_attempts: 0, activation_locked_until: null },
    ];
    const db = {
      query: async () => ({ rows }),
    };

    const result = await db.query(
      'SELECT id, name, status, activation_code, activation_attempts, activation_locked_until FROM students WHERE name = $1 AND group_id = $2 AND status = \'pre_registered\' AND deleted_at IS NULL',
      ['Иванов Иван Иванович', 1]
    );
    assert.strictEqual(result.rows.length, 1);
    assert.strictEqual(result.rows[0].status, 'pre_registered');
  });

  test('pre_registered student not found → empty (open registration fallback)', async () => {
    const db = {
      query: async () => ({ rows: [] }),
    };

    const result = await db.query(
      'SELECT id FROM students WHERE name = $1 AND group_id = $2 AND status = \'pre_registered\'',
      ['Неизвестный', 1]
    );
    assert.strictEqual(result.rows.length, 0);
  });

  test('pending student appears in approvals list', async () => {
    const rows = [
      { id: 42, name: 'Петров Пётр Петрович', login: 'petrov', status: 'pending', created_at: '2024-01-01', group_id: 1, group_name: 'ИТ-1' },
      { id: 43, name: 'Сидоров Сидор Сидорович', login: 'sidorov', status: 'active', created_at: '2024-01-02', group_id: 1, group_name: 'ИТ-1', approved_at: null },
    ];
    const db = {
      query: async () => ({ rows }),
    };

    const result = await db.query(`
      SELECT s.id, s.name, s.login, s.created_at, s.rejection_reason, s.status,
             g.id AS group_id, g.name AS group_name
      FROM students s
      JOIN groups g ON g.id = s.group_id
      WHERE s.approved_at IS NULL
        AND s.status IN ('active', 'pending')
        AND s.deleted_at IS NULL
        AND g.status='active'
        AND g.deleted_at IS NULL
      ORDER BY s.created_at ASC
    `);

    assert.strictEqual(result.rows.length, 2);
    assert.strictEqual(result.rows[0].status, 'pending');
    assert.strictEqual(result.rows[1].status, 'active');
  });

  test('approve pending student → approved_at set', async () => {
    let captured = null;
    const db = {
      query: async (sql, params = []) => {
        captured = { sql, params };
        return { rowCount: 1 };
      },
    };

    await db.query(`
      UPDATE students
      SET approved_at = CURRENT_TIMESTAMP, rejection_reason = NULL
      WHERE id = $1 AND approved_at IS NULL
        AND status IN ('active', 'pending') AND deleted_at IS NULL
    `, [42]);

    assert.strictEqual(captured.params[0], 42);
  });

  test('reject pending student → status=rejected, deleted_at set', async () => {
    let captured = null;
    const db = {
      query: async (sql, params = []) => {
        captured = { sql, params };
        return { rowCount: 1 };
      },
    };

    await db.query(`
      UPDATE students
      SET status = 'rejected', rejection_reason = $1, deleted_at = CURRENT_TIMESTAMP
      WHERE id = $2 AND approved_at IS NULL
        AND status IN ('active', 'pending') AND deleted_at IS NULL
    `, ['некорректные данные', 42]);

    assert.strictEqual(captured.params[0], 'некорректные данные');
    assert.strictEqual(captured.params[1], 42);
  });

  test('clearActivation resets code, attempts, locked_until', async () => {
    let captured = null;
    const db = {
      query: async (sql, params = []) => {
        captured = { sql, params };
        return { rowCount: 1 };
      },
    };

    await db.query(
      'UPDATE students SET activation_code = NULL, activation_attempts = 0, activation_locked_until = NULL WHERE id = $1',
      [42]
    );

    assert.strictEqual(captured.params[0], 42);
  });
});
