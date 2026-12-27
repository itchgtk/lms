'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeStatus, statusWhere, deletedWhere,
  normalizeSort, normalizePeriod, periodWhere,
  paginate,
} = require('../routes/shared/lists');

describe('normalizeStatus', () => {
  test('возвращает валидные статусы', () => {
    assert.strictEqual(normalizeStatus('active'), 'active');
    assert.strictEqual(normalizeStatus('finished'), 'finished');
    assert.strictEqual(normalizeStatus('all'), 'all');
  });

  test('возвращает active для невалидных', () => {
    assert.strictEqual(normalizeStatus(''), 'active');
    assert.strictEqual(normalizeStatus('invalid'), 'active');
    assert.strictEqual(normalizeStatus(null), 'active');
    assert.strictEqual(normalizeStatus(undefined), 'active');
  });
});

describe('statusWhere', () => {
  test('возвращает SQL-фрагмент для active', () => {
    assert.strictEqual(statusWhere('s.status', 'active'), " AND s.status = 'active'");
  });

  test('возвращает SQL-фрагмент для finished', () => {
    assert.strictEqual(statusWhere('s.status', 'finished'), " AND s.status = 'finished'");
  });

  test('возвращает пустую строку для all', () => {
    assert.strictEqual(statusWhere('s.status', 'all'), '');
  });

  test('использует переданную колонку', () => {
    assert.strictEqual(statusWhere('t.status', 'active'), " AND t.status = 'active'");
  });
});

describe('deletedWhere', () => {
  test('возвращает IS NULL для no', () => {
    assert.strictEqual(deletedWhere('s.deleted_at', 'no'), ' AND s.deleted_at IS NULL');
  });

  test('возвращает IS NOT NULL для yes', () => {
    assert.strictEqual(deletedWhere('s.deleted_at', 'yes'), ' AND s.deleted_at IS NOT NULL');
  });

  test('возвращает пустую строку для all', () => {
    assert.strictEqual(deletedWhere('s.deleted_at', 'all'), '');
  });
});

describe('normalizeSort', () => {
  test('возвращает валидный sort', () => {
    assert.strictEqual(normalizeSort('date_desc'), 'date_desc');
    assert.strictEqual(normalizeSort('name_asc'), 'name_asc');
    assert.strictEqual(normalizeSort('status'), 'status');
  });

  test('возвращает первый из allowed для невалидного', () => {
    assert.strictEqual(normalizeSort('invalid'), 'date_desc');
    assert.strictEqual(normalizeSort(''), 'date_desc');
  });

  test('использует кастомный дефолт', () => {
    assert.strictEqual(normalizeSort('invalid', ['a', 'b'], 'b'), 'b');
  });

  test('фильтрует по allowed списку', () => {
    assert.strictEqual(normalizeSort('date_desc', ['name_asc']), 'name_asc');
    assert.strictEqual(normalizeSort('name_asc', ['name_asc']), 'name_asc');
  });
});

describe('paginate', () => {
  test('корректно считает страницы', () => {
    const pg = paginate(1, 100, 50);
    assert.strictEqual(pg.page, 1);
    assert.strictEqual(pg.pages, 2);
    assert.strictEqual(pg.offset, 0);
    assert.strictEqual(pg.limit, 50);
  });

  test('ограничивает страницу', () => {
    const pg = paginate(999, 100, 50);
    assert.strictEqual(pg.page, 2); // max page
    assert.strictEqual(pg.offset, 50);
  });

  test('обработает страницу 0 и отрицательные', () => {
    const pg = paginate(0, 100, 50);
    assert.strictEqual(pg.page, 1);
    assert.strictEqual(pg.offset, 0);
  });

  test('обработает null/undefined page', () => {
    const pg = paginate(null, 100, 50);
    assert.strictEqual(pg.page, 1);
    assert.strictEqual(pg.offset, 0);
  });

  test('ограничит offset если total маленький', () => {
    const pg = paginate(1, 10, 50);
    assert.strictEqual(pg.pages, 1);
    assert.strictEqual(pg.offset, 0);
    assert.strictEqual(pg.limit, 50);
  });

  test('дефолтный pageSize 50', () => {
    const pg = paginate(1, 75);
    assert.strictEqual(pg.pages, 2);
    assert.strictEqual(pg.limit, 50);
    assert.strictEqual(pg.offset, 0);
  });
});

describe('normalizePeriod', () => {
  test('возвращает валидные периоды', () => {
    assert.strictEqual(normalizePeriod('all'), 'all');
    assert.strictEqual(normalizePeriod('week'), 'week');
    assert.strictEqual(normalizePeriod('month'), 'month');
    assert.strictEqual(normalizePeriod('today'), 'today');
  });

  test('возвращает all для невалидных', () => {
    assert.strictEqual(normalizePeriod(''), 'all');
    assert.strictEqual(normalizePeriod('invalid'), 'all');
  });
});

describe('periodWhere', () => {
  test('возвращает SQL для today', () => {
    const result = periodWhere('created_at', 'today');
    assert.ok(result.includes("date_trunc('day', NOW())"));
  });

  test('возвращает SQL для week', () => {
    const result = periodWhere('created_at', 'week');
    assert.ok(result.includes("NOW() - INTERVAL '7 days'"));
  });

  test('возвращает SQL для month', () => {
    const result = periodWhere('created_at', 'month');
    assert.ok(result.includes("NOW() - INTERVAL '30 days'"));
  });

  test('возвращает пустую строку для all', () => {
    assert.strictEqual(periodWhere('created_at', 'all'), '');
  });
});
