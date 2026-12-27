/**
 * @file Unit-тесты для middleware/ip-whitelist (блокировка по IP).
 * @module test_unit/ip-whitelist.test
 */
'use strict';

const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');

const ipWhitelist = require('../middleware/ip-whitelist');
const { parseCidr, ipInCidr, checkIpWhitelist, adminIpWhitelist } = ipWhitelist;

// ═══════════════════════════════════════════════════════════
// parseCidr
// ═══════════════════════════════════════════════════════════

describe('parseCidr', () => {
  test('корректный /8', () => {
    const r = parseCidr('10.0.0.0/8');
    assert.ok(r);
    assert.strictEqual(r.network, 0x0A000000);
    assert.strictEqual(r.mask, 0xFF000000);
  });

  test('корректный /24', () => {
    const r = parseCidr('192.168.1.0/24');
    assert.ok(r);
    assert.strictEqual(r.network, 0xC0A80100);
    assert.strictEqual(r.mask, 0xFFFFFF00);
  });

  test('корректный /32', () => {
    const r = parseCidr('10.20.30.40/32');
    assert.ok(r);
    assert.strictEqual(r.network, 0x0A141E28);
    assert.strictEqual(r.mask, 0xFFFFFFFF);
  });

  test('корректный /0', () => {
    const r = parseCidr('0.0.0.0/0');
    assert.ok(r);
    assert.strictEqual(r.network, 0);
    assert.strictEqual(r.mask, 0);
  });

  test('без слеша', () => {
    assert.strictEqual(parseCidr('192.168.1.1'), null);
  });

  test('префикс > 32', () => {
    assert.strictEqual(parseCidr('10.0.0.0/33'), null);
  });

  test('префикс < 0', () => {
    assert.strictEqual(parseCidr('10.0.0.0/-1'), null);
  });

  test('некорректный IP', () => {
    assert.strictEqual(parseCidr('abc.0.0.0/24'), null);
  });

  test('октет > 255', () => {
    assert.strictEqual(parseCidr('256.0.0.0/8'), null);
  });

  test('слишком мало октетов', () => {
    assert.strictEqual(parseCidr('10.0.0/24'), null);
  });

  test('слишком много частей', () => {
    assert.strictEqual(parseCidr('10.0.0.0.0/24'), null);
  });

  test('не числовой префикс', () => {
    assert.strictEqual(parseCidr('10.0.0.0/abc'), null);
  });
});

// ═══════════════════════════════════════════════════════════
// ipInCidr
// ═══════════════════════════════════════════════════════════

describe('ipInCidr', () => {
  const cidr24 = parseCidr('192.168.1.0/24');
  const cidr8 = parseCidr('10.0.0.0/8');
  const cidr32 = parseCidr('172.16.0.1/32');

  test('IP внутри /24', () => {
    assert.strictEqual(ipInCidr('192.168.1.1', cidr24), true);
    assert.strictEqual(ipInCidr('192.168.1.255', cidr24), true);
    assert.strictEqual(ipInCidr('192.168.1.100', cidr24), true);
  });

  test('IP снаружи /24', () => {
    assert.strictEqual(ipInCidr('192.168.2.1', cidr24), false);
    assert.strictEqual(ipInCidr('192.168.0.255', cidr24), false);
    assert.strictEqual(ipInCidr('10.0.0.1', cidr24), false);
  });

  test('IP внутри /8', () => {
    assert.strictEqual(ipInCidr('10.255.255.255', cidr8), true);
    assert.strictEqual(ipInCidr('10.0.0.1', cidr8), true);
  });

  test('IP снаружи /8', () => {
    assert.strictEqual(ipInCidr('11.0.0.1', cidr8), false);
    assert.strictEqual(ipInCidr('9.255.255.255', cidr8), false);
  });

  test('точное совпадение /32', () => {
    assert.strictEqual(ipInCidr('172.16.0.1', cidr32), true);
    assert.strictEqual(ipInCidr('172.16.0.2', cidr32), false);
  });

  test('некорректный IP', () => {
    assert.strictEqual(ipInCidr('not-an-ip', cidr24), false);
    assert.strictEqual(ipInCidr('999.999.999.999', cidr24), false);
  });
});

// ═══════════════════════════════════════════════════════════
// checkIpWhitelist + adminIpWhitelist (с моком settings)
// ═══════════════════════════════════════════════════════════

describe('checkIpWhitelist + adminIpWhitelist (mocked settings)', () => {
  // Удаляем из кэша, чтобы получить свежий мокированный модуль
  delete require.cache[require.resolve('../config/settings')];
  delete require.cache[require.resolve('../middleware/ip-whitelist')];

  const mockStore = new Map();

  const settingsMock = {
    get(key) {
      if (key === 'security.adminIpWhitelistEnabled') return !!mockStore.get(key);
      if (key === 'security.adminIpWhitelist') {
        const v = mockStore.get(key);
        return Array.isArray(v) ? v : [];
      }
      return null;
    },
    set(key, value) {
      mockStore.set(key, value);
    },
  };

  // Подменяем модуль settings в require cache
  require.cache[require.resolve('../config/settings')] = {
    id: require.resolve('../config/settings'),
    filename: require.resolve('../config/settings'),
    loaded: true,
    exports: settingsMock,
    parent: null,
    children: [],
    path: require.resolve('../config/settings'),
  };

  const ipWhitelistMock = require('../middleware/ip-whitelist');
  const { checkIpWhitelist: checkWl, adminIpWhitelist: adminWl } = ipWhitelistMock;

  // Очистка между тестами
  after(() => {
    mockStore.clear();
  });

  function mockReq() {
    return {
      clientIp: '192.168.1.50',
      ip: '::ffff:192.168.1.50',
      originalUrl: '/admin/settings',
      get: (header) => header === 'user-agent' ? 'TestBot/1.0' : undefined,
    };
  }

  function mockRes() {
    const res = {
      _statusCode: null,
      _view: null,
      _locals: null,
      status(code) {
        this._statusCode = code;
        return res;
      },
      render(view, locals) {
        this._view = view;
        this._locals = locals;
        return res;
      },
      end() {
        return res;
      },
    };
    return res;
  }

  // ─── checkIpWhitelist ───

  test('отключён whitelist - доступ всем', () => {
    settingsMock.set('security.adminIpWhitelistEnabled', false);
    settingsMock.set('security.adminIpWhitelist', []);
    assert.strictEqual(checkWl('1.2.3.4'), true);
    assert.strictEqual(checkWl('10.0.0.1'), true);
  });

  test('включён whitelist, пустой список - доступ всем', () => {
    settingsMock.set('security.adminIpWhitelistEnabled', true);
    settingsMock.set('security.adminIpWhitelist', []);
    assert.strictEqual(checkWl('1.2.3.4'), true);
  });

  test('включён, IP в списке - доступ разрешён', () => {
    settingsMock.set('security.adminIpWhitelistEnabled', true);
    settingsMock.set('security.adminIpWhitelist', ['192.168.1.100']);
    assert.strictEqual(checkWl('192.168.1.100'), true);
  });

  test('включён, IP не в списке - доступ запрещён', () => {
    settingsMock.set('security.adminIpWhitelistEnabled', true);
    settingsMock.set('security.adminIpWhitelist', ['192.168.1.100']);
    assert.strictEqual(checkWl('10.0.0.1'), false);
  });

  test('CIDR-диапазон /8', () => {
    settingsMock.set('security.adminIpWhitelistEnabled', true);
    settingsMock.set('security.adminIpWhitelist', ['10.0.0.0/8']);
    assert.strictEqual(checkWl('10.255.255.255'), true);
    assert.strictEqual(checkWl('10.1.2.3'), true);
    assert.strictEqual(checkWl('11.0.0.1'), false);
  });

  test('CIDR-диапазон /24', () => {
    settingsMock.set('security.adminIpWhitelistEnabled', true);
    settingsMock.set('security.adminIpWhitelist', ['192.168.1.0/24']);
    assert.strictEqual(checkWl('192.168.1.1'), true);
    assert.strictEqual(checkWl('192.168.1.255'), true);
    assert.strictEqual(checkWl('192.168.2.1'), false);
  });

  test('CIDR-диапазон /16', () => {
    settingsMock.set('security.adminIpWhitelistEnabled', true);
    settingsMock.set('security.adminIpWhitelist', ['172.16.0.0/16']);
    assert.strictEqual(checkWl('172.16.0.1'), true);
    assert.strictEqual(checkWl('172.16.255.255'), true);
    assert.strictEqual(checkWl('172.17.0.1'), false);
  });

  test('несколько записей', () => {
    settingsMock.set('security.adminIpWhitelistEnabled', true);
    settingsMock.set('security.adminIpWhitelist', [
      '192.168.1.100',
      '10.0.0.0/8',
      '172.16.0.1',
    ]);
    assert.strictEqual(checkWl('192.168.1.100'), true);
    assert.strictEqual(checkWl('10.5.5.5'), true);
    assert.strictEqual(checkWl('172.16.0.1'), true);
    assert.strictEqual(checkWl('8.8.8.8'), false);
  });

  test('пустой IP', () => {
    settingsMock.set('security.adminIpWhitelistEnabled', true);
    settingsMock.set('security.adminIpWhitelist', ['10.0.0.1']);
    assert.strictEqual(checkWl(''), false);
    assert.strictEqual(checkWl(null), false);
    assert.strictEqual(checkWl(undefined), false);
  });

  test('пустые строки в списке игнорируются', () => {
    settingsMock.set('security.adminIpWhitelistEnabled', true);
    settingsMock.set('security.adminIpWhitelist', ['', '  ', '10.0.0.1']);
    assert.strictEqual(checkWl('10.0.0.1'), true);
    assert.strictEqual(checkWl('10.0.0.2'), false);
  });

  test('некорректные записи не ломают проверку', () => {
    settingsMock.set('security.adminIpWhitelistEnabled', true);
    settingsMock.set('security.adminIpWhitelist', ['not-an-ip', '10.0.0.1']);
    assert.strictEqual(checkWl('10.0.0.1'), true);
    assert.strictEqual(checkWl('8.8.8.8'), false);
  });

  // ─── adminIpWhitelist (middleware) ───

  test('белый список выключен - next вызывается', async () => {
    settingsMock.set('security.adminIpWhitelistEnabled', false);
    settingsMock.set('security.adminIpWhitelist', []);

    let nextCalled = false;
    await adminWl(mockReq(), mockRes(), () => { nextCalled = true; });
    assert.strictEqual(nextCalled, true);
  });

  test('IP в whitelist - next вызывается', async () => {
    settingsMock.set('security.adminIpWhitelistEnabled', true);
    settingsMock.set('security.adminIpWhitelist', ['192.168.1.50']);

    let nextCalled = false;
    await adminWl(mockReq(), mockRes(), () => { nextCalled = true; });
    assert.strictEqual(nextCalled, true);
  });

  test('IP не в whitelist - 404', async () => {
    settingsMock.set('security.adminIpWhitelistEnabled', true);
    settingsMock.set('security.adminIpWhitelist', ['10.0.0.1']);

    let nextCalled = false;
    const res = mockRes();
    await adminWl(mockReq(), res, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res._statusCode, 404);
  });

  test('CIDR - IP в подсети пропускает', async () => {
    settingsMock.set('security.adminIpWhitelistEnabled', true);
    settingsMock.set('security.adminIpWhitelist', ['192.168.1.0/24']);

    let nextCalled = false;
    await adminWl(mockReq(), mockRes(), () => { nextCalled = true; });
    assert.strictEqual(nextCalled, true);
  });

  test('fallback на req.ip если нет clientIp', async () => {
    settingsMock.set('security.adminIpWhitelistEnabled', true);
    settingsMock.set('security.adminIpWhitelist', ['192.168.1.50']);

    let nextCalled = false;
    const req = { ip: '192.168.1.50', originalUrl: '/admin/home', get: () => undefined };
    await adminWl(req, mockRes(), () => { nextCalled = true; });
    assert.strictEqual(nextCalled, true);
  });

  test('unknown IP блокируется', async () => {
    settingsMock.set('security.adminIpWhitelistEnabled', true);
    settingsMock.set('security.adminIpWhitelist', ['10.0.0.1']);

    let nextCalled = false;
    const res = mockRes();
    await adminWl({ clientIp: null, ip: null, originalUrl: '/admin', get: () => undefined }, res, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(res._statusCode, 404);
  });
});

