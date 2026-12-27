'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { getMetrics, resetMetrics } = require('../middleware/metrics');

describe('getMetrics', () => {
  test('возвращает объект с метриками', () => {
    resetMetrics();
    const metrics = getMetrics();
    
    assert.ok('uptime_seconds' in metrics);
    assert.ok('requests_total' in metrics);
    assert.ok('errors_total' in metrics);
    assert.ok('error_rate_percent' in metrics);
    assert.ok('avg_response_time_ms' in metrics);
    assert.ok('p95_response_time_ms' in metrics);
    assert.ok('errors_by_path' in metrics);
    assert.ok('errors_by_code' in metrics);
  });

  test('uptime_seconds — число', () => {
    resetMetrics();
    const metrics = getMetrics();
    assert.strictEqual(typeof metrics.uptime_seconds, 'number');
  });

  test('error_rate_percent — число', () => {
    resetMetrics();
    const metrics = getMetrics();
    assert.strictEqual(typeof metrics.error_rate_percent, 'number');
  });

  test('errors_by_path — объект', () => {
    resetMetrics();
    const metrics = getMetrics();
    assert.strictEqual(typeof metrics.errors_by_path, 'object');
  });

  test('errors_by_code — объект', () => {
    resetMetrics();
    const metrics = getMetrics();
    assert.strictEqual(typeof metrics.errors_by_code, 'object');
  });
});

describe('resetMetrics', () => {
  test('сбрасывает все метрики', () => {
    resetMetrics();
    const metrics = getMetrics();
    assert.strictEqual(metrics.requests_total, 0);
    assert.strictEqual(metrics.errors_total, 0);
  });
});
