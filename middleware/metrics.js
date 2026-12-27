/**
 * @file Метрики приложения: response time, error rate, request count.
 * 
 * Собираает метрики в памяти и отдаёт через GET /metrics (JSON).
 * Для production рекомендуется интегрировать с Prometheus/Grafana.
 * 
 * @module middleware/metrics
 */
'use strict';

const MAX_ERRORS_BY_PATH = 200;

const METRICS = {
  requestsTotal: 0,
  errorsTotal: 0,
  responseTimes: [],
  errorsByPath: new Map(),
  errorsByCode: new Map(),
  startTime: Date.now(),
};

const MAX_RESPONSE_TIMES = 1000;

/**
 * Добавляет запись в bounded Map с LRU-эвакцией.
 * @param {Map} map
 * @param {string} key
 * @param {number} value
 */
function setWithEvict(map, key, value) {
  if (map.has(key)) {
    map.set(key, value);
    return;
  }
  if (map.size >= MAX_ERRORS_BY_PATH) {
    // Удаляем первую (самую старую) запись
    const firstKey = map.keys().next().value;
    map.delete(firstKey);
  }
  map.set(key, value);
}

function metricsMiddleware(req, res, next) {
  const start = process.hrtime.bigint();
  const method = req.method;
  const path = req.path;

  res.on('finish', () => {
    const end = process.hrtime.bigint();
    const durationMs = Number(end - start) / 1e6;

    METRICS.requestsTotal++;

    METRICS.responseTimes.push(durationMs);
    if (METRICS.responseTimes.length > MAX_RESPONSE_TIMES) {
      METRICS.responseTimes.shift();
    }

    if (res.statusCode >= 500) {
      METRICS.errorsTotal++;
      
      const key = `${method} ${path}`;
      const current = METRICS.errorsByPath.get(key) || 0;
      setWithEvict(METRICS.errorsByPath, key, current + 1);

      const codeKey = String(res.statusCode);
      const codeCount = METRICS.errorsByCode.get(codeKey) || 0;
      METRICS.errorsByCode.set(codeKey, codeCount + 1);
    }
  });

  next();
}

/**
 * Возвращает текущие метрики в формате JSON.
 * @returns {object}
 */
function getMetrics() {
  const uptimeSeconds = Math.round((Date.now() - METRICS.startTime) / 1000);
  const avgResponseTime = METRICS.responseTimes.length > 0
    ? METRICS.responseTimes.reduce((a, b) => a + b, 0) / METRICS.responseTimes.length
    : 0;
  const p95ResponseTime = METRICS.responseTimes.length > 0
    ? [...METRICS.responseTimes].sort((a, b) => a - b)[Math.floor(METRICS.responseTimes.length * 0.95)]
    : 0;
  const errorRate = METRICS.requestsTotal > 0
    ? (METRICS.errorsTotal / METRICS.requestsTotal * 100).toFixed(2)
    : '0';

  return {
    uptime_seconds: uptimeSeconds,
    requests_total: METRICS.requestsTotal,
    errors_total: METRICS.errorsTotal,
    error_rate_percent: Number(errorRate),
    avg_response_time_ms: Math.round(avgResponseTime * 100) / 100,
    p95_response_time_ms: Math.round(p95ResponseTime * 100) / 100,
    errors_by_path: Object.fromEntries(METRICS.errorsByPath),
    errors_by_code: Object.fromEntries(METRICS.errorsByCode),
  };
}

function resetMetrics() {
  METRICS.requestsTotal = 0;
  METRICS.errorsTotal = 0;
  METRICS.responseTimes.length = 0;
  METRICS.errorsByPath.clear();
  METRICS.errorsByCode.clear();
  METRICS.startTime = Date.now();
}

module.exports = { metricsMiddleware, getMetrics, resetMetrics };
