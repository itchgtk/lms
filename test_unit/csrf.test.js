'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const csrfProtection = require('../middleware/csrf');

// ─── Хелперы для мока req/res ───

function mockReq(opts = {}) {
  const {
    method = 'GET',
    headers = {},
    originalUrl = '/',
    ip = '127.0.0.1',
    protocol = 'http',
    host = 'localhost:3000',
  } = opts;

  return {
    method,
    ip,
    originalUrl,
    protocol,
    get(name) {
      const map = {
        origin: headers.origin,
        referer: headers.referer,
        'sec-fetch-site': headers['sec-fetch-site'],
        host,
      };
      return map[name] || headers[name];
    },
    accepts(types) {
      return types.includes('json') ? 'json' : 'html';
    },
  };
}

function mockRes() {
  const res = {
    headersSent: false,
    _status: 200,
    _body: null,
    _headers: {},
    set(name, value) { this._headers[name] = value; },
    status(code) { this._status = code; return this; },
    json(body) { this._body = body; return this; },
    render(view, locals) { this._body = { view, locals }; return this; },
    getHeader(name) { return this._headers[name]; },
  };
  return res;
}

function next() { return 'NEXT_CALLED'; }

// ─── Тесты SAFE_METHODS ───

describe('SAFE_METHODS (GET/HEAD/OPTIONS)', () => {
  test('GET проходит без проверок', () => {
    const req = mockReq({ method: 'GET' });
    const res = mockRes();
    const result = csrfProtection(req, res, next);
    assert.strictEqual(result, 'NEXT_CALLED');
  });

  test('HEAD проходит без проверок', () => {
    const req = mockReq({ method: 'HEAD' });
    const res = mockRes();
    const result = csrfProtection(req, res, next);
    assert.strictEqual(result, 'NEXT_CALLED');
  });

  test('OPTIONS проходит без проверок', () => {
    const req = mockReq({ method: 'OPTIONS' });
    const res = mockRes();
    const result = csrfProtection(req, res, next);
    assert.strictEqual(result, 'NEXT_CALLED');
  });
});

// ─── Тесты POST/PUT/PATCH/DELETE ───

describe('POST с правильным origin', () => {
  test('origin совпадает с host', () => {
    const req = mockReq({
      method: 'POST',
      headers: { origin: 'http://localhost:3000' },
      host: 'localhost:3000',
      protocol: 'http',
    });
    const res = mockRes();
    const result = csrfProtection(req, res, next);
    assert.strictEqual(result, 'NEXT_CALLED');
  });

  test('referer совпадает с host', () => {
    const req = mockReq({
      method: 'POST',
      headers: { referer: 'http://localhost:3000/some/path' },
      host: 'localhost:3000',
      protocol: 'http',
    });
    const res = mockRes();
    const result = csrfProtection(req, res, next);
    assert.strictEqual(result, 'NEXT_CALLED');
  });

  test('и origin, и referer совпадают', () => {
    const req = mockReq({
      method: 'POST',
      headers: {
        origin: 'http://localhost:3000',
        referer: 'http://localhost:3000/form',
      },
      host: 'localhost:3000',
      protocol: 'http',
    });
    const res = mockRes();
    const result = csrfProtection(req, res, next);
    assert.strictEqual(result, 'NEXT_CALLED');
  });
});

describe('POST с mismatch origin', () => {
  test('origin не совпадает', () => {
    const req = mockReq({
      method: 'POST',
      headers: { origin: 'http://evil.com' },
      host: 'localhost:3000',
    });
    const res = mockRes();
    const result = csrfProtection(req, res, next);
    assert.strictEqual(res._status, 403);
  });

  test('referer не совпадает', () => {
    const req = mockReq({
      method: 'POST',
      headers: { referer: 'http://evil.com/form' },
      host: 'localhost:3000',
    });
    const res = mockRes();
    const result = csrfProtection(req, res, next);
    assert.strictEqual(res._status, 403);
  });

  test('нет origin и referer', () => {
    const req = mockReq({ method: 'POST' });
    const res = mockRes();
    const result = csrfProtection(req, res, next);
    assert.strictEqual(res._status, 403);
  });
});

describe('null origin', () => {
  test('null origin + same-origin fetch → pass', () => {
    const req = mockReq({
      method: 'POST',
      headers: { origin: 'null', 'sec-fetch-site': 'same-origin' },
      host: 'localhost:3000',
    });
    const res = mockRes();
    const result = csrfProtection(req, res, next);
    assert.strictEqual(result, 'NEXT_CALLED');
  });

  test('null origin + cross-origin fetch → reject', () => {
    const req = mockReq({
      method: 'POST',
      headers: { origin: 'null', 'sec-fetch-site': 'cross-site' },
      host: 'localhost:3000',
    });
    const res = mockRes();
    const result = csrfProtection(req, res, next);
    assert.strictEqual(res._status, 403);
  });
});

describe('production mode', () => {
  test('null origin в production → reject', () => {
    const orig = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const req = mockReq({
        method: 'POST',
        headers: { origin: 'null' },
        host: 'localhost:3000',
      });
      const res = mockRes();
      const result = csrfProtection(req, res, next);
      assert.strictEqual(res._status, 403);
    } finally {
      process.env.NODE_ENV = orig;
    }
  });
});

describe('JSON response', () => {
  test('возвращает JSON при accepts: json', () => {
    const req = mockReq({
      method: 'POST',
      headers: { origin: 'http://evil.com' },
      host: 'localhost:3000',
    });
    req.accepts = () => 'json';
    const res = mockRes();
    csrfProtection(req, res, next);
    assert.strictEqual(res._body.error, 'csrf_rejected');
    assert.strictEqual(res._status, 403);
  });
});

describe('Cache-Control header', () => {
  test('устанавливает no-store при reject', () => {
    const req = mockReq({
      method: 'POST',
      headers: { origin: 'http://evil.com' },
      host: 'localhost:3000',
    });
    const res = mockRes();
    csrfProtection(req, res, next);
    assert.strictEqual(res._headers['Cache-Control'], 'no-store');
  });
});

describe('edge cases', () => {
  test('пустой host → reject', () => {
    const req = mockReq({
      method: 'POST',
      host: '',
      headers: { origin: 'http://localhost:3000' },
    });
    const res = mockRes();
    const result = csrfProtection(req, res, next);
    assert.strictEqual(res._status, 403);
  });

  test('HTTPS origin', () => {
    const req = mockReq({
      method: 'POST',
      headers: { origin: 'https://example.com' },
      host: 'example.com',
      protocol: 'https',
    });
    const res = mockRes();
    const result = csrfProtection(req, res, next);
    assert.strictEqual(result, 'NEXT_CALLED');
  });

  test('порт в origin и host совпадают', () => {
    const req = mockReq({
      method: 'POST',
      headers: { origin: 'http://localhost:8080' },
      host: 'localhost:8080',
      protocol: 'http',
    });
    const res = mockRes();
    const result = csrfProtection(req, res, next);
    assert.strictEqual(result, 'NEXT_CALLED');
  });

  test('порт не совпадает → reject', () => {
    const req = mockReq({
      method: 'POST',
      headers: { origin: 'http://localhost:9090' },
      host: 'localhost:3000',
      protocol: 'http',
    });
    const res = mockRes();
    const result = csrfProtection(req, res, next);
    assert.strictEqual(res._status, 403);
  });
});
