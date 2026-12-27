'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

// Тестирование buildSessionStore без реального подключения к БД
describe('session-store', () => {
  test('buildSessionStore возвращает экземпляр PgStore', () => {
    // Mock pool
    const mockPool = {
      connect: async () => ({
        query: async () => ({ rows: [] }),
        release: () => {},
      }),
      on: () => {},
      end: async () => {},
    };

    const { buildSessionStore } = require('../middleware/session-store');
    const store = buildSessionStore(mockPool);

    assert.ok(store);
    assert.ok(typeof store.checkSession === 'function' || typeof store.destroy === 'function');
  });
});

describe('startSessionCleanup', () => {
  test('экспортируется как функция', () => {
    const { startSessionCleanup } = require('../middleware/session-store');
    assert.strictEqual(typeof startSessionCleanup, 'function');
  });
});
