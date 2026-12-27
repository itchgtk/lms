'use strict';

const path = require('node:path');
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { safeRedirect, safeJoin, parseId, fixFilename, encodeFilename } = require('../utils/helpers');

describe('safeRedirect', () => {
  test('возвращает путь начинающийся с /', () => {
    assert.strictEqual(safeRedirect('/dashboard'), '/dashboard');
    assert.strictEqual(safeRedirect('/admin/teachers'), '/admin/teachers');
    assert.strictEqual(safeRedirect('/my-subjects/1/topics/5'), '/my-subjects/1/topics/5');
  });

  test('возвращает fallback для путей с //', () => {
    assert.strictEqual(safeRedirect('//evil.com'), '/');
    assert.strictEqual(safeRedirect('//evil.com/path'), '/');
    // /path//evil.com начинается с /, а не с // — проходит (это валидный путь)
    assert.strictEqual(safeRedirect('/path//evil.com'), '/path//evil.com');
  });

  test('возвращает fallback для javascript: протокола', () => {
    assert.strictEqual(safeRedirect('javascript:alert(1)'), '/');
    assert.strictEqual(safeRedirect('JavaScript:void(0)'), '/');
    assert.strictEqual(safeRedirect('javascript:document.cookie'), '/');
  });

  test('возвращает fallback для CRLF инъекций', () => {
    assert.strictEqual(safeRedirect('/path\r\nLocation: //evil'), '/');
    assert.strictEqual(safeRedirect('/path\nLocation: //evil'), '/');
    assert.strictEqual(safeRedirect('/path\rLocation: //evil'), '/');
  });

  test('возвращает fallback для абсолютных URL', () => {
    assert.strictEqual(safeRedirect('https://evil.com'), '/');
    assert.strictEqual(safeRedirect('http://evil.com'), '/');
  });

  test('возвращает fallback для пустых/некорректных значений', () => {
    assert.strictEqual(safeRedirect(''), '/');
    assert.strictEqual(safeRedirect(null), '/');
    assert.strictEqual(safeRedirect(undefined), '/');
    assert.strictEqual(safeRedirect(42), '/');
    assert.strictEqual(safeRedirect({}), '/');
  });

  test('поддерживает кастомный fallback', () => {
    assert.strictEqual(safeRedirect('evil', '/login'), '/login');
    assert.strictEqual(safeRedirect('evil', '/home'), '/home');
  });
});

describe('safeJoin', () => {
  // S16: используем платформенно-нейтральные пути — на Windows
  // path.resolve('/var/data', ...) даёт 'C:\\var\\data'.
  const base = path.resolve('safeJoin-test-root');

  test('возвращает полный путь для безопасного относительного пути', () => {
    const result = safeJoin(base, 'files/doc.pdf');
    assert.ok(result.startsWith(base));
    assert.ok(result.includes('files') && result.endsWith('doc.pdf'));
  });

  test('выбрасывает ошибку для абсолютного относительного пути', () => {
    // path.resolve treats second arg as absolute if it starts with /
    assert.throws(() => safeJoin(base, '/etc/passwd'), /Некорректный путь/);
  });

  test('возвращает тот же путь если он равен корню', () => {
    const result = safeJoin(base, '');
    assert.strictEqual(result, base);
  });

  test('выбрасывает ошибку для path traversal', () => {
    assert.throws(() => safeJoin(base, '../etc/passwd'), /Некорректный путь/);
    assert.throws(() => safeJoin(base, '..'), /Некорректный путь/);
    assert.throws(() => safeJoin(base, 'files/../../etc/passwd'), /Некорректный путь/);
  });
});

describe('parseId', () => {
  test('возвращает положительное целое для валидных id', () => {
    assert.strictEqual(parseId(1), 1);
    assert.strictEqual(parseId('42'), 42);
    assert.strictEqual(parseId(999999), 999999);
  });

  test('возвращает null для невалидных id', () => {
    assert.strictEqual(parseId(0), null);
    assert.strictEqual(parseId(-1), null);
    assert.strictEqual(parseId(''), null);
    assert.strictEqual(parseId(null), null);
    assert.strictEqual(parseId(undefined), null);
    assert.strictEqual(parseId('abc'), null);
    assert.strictEqual(parseId(3.14), null);
  });

  test('возвращает null для чисел вне safe integer range', () => {
    assert.strictEqual(parseId(Number.MAX_SAFE_INTEGER + 1), null);
  });
});

describe('fixFilename', () => {
  test('возвращает строку без изменений если нет не-ASCII', () => {
    assert.strictEqual(fixFilename('document.pdf'), 'document.pdf');
    assert.strictEqual(fixFilename('file_name (1).txt'), 'file_name (1).txt');
  });

  test('возвращает пустую строку для не-строк', () => {
    assert.strictEqual(fixFilename(null), '');
    assert.strictEqual(fixFilename(undefined), '');
    assert.strictEqual(fixFilename(123), '');
    assert.strictEqual(fixFilename({}), '');
  });

  test('декодирует latin1 → utf8 при наличии не-ASCII байтов', () => {
    // Имитация строки, закодированной как latin1, но содержащей utf8 данные
    const latin1Str = Buffer.from('документ.pdf', 'utf8').toString('latin1');
    assert.strictEqual(fixFilename(latin1Str), 'документ.pdf');
  });
});

describe('encodeFilename', () => {
  test('кодирует filename для URL', () => {
    assert.strictEqual(encodeFilename('документ.pdf'), '%D0%B4%D0%BE%D0%BA%D1%83%D0%BC%D0%B5%D0%BD%D1%82.pdf');
    assert.strictEqual(encodeFilename('file name.pdf'), 'file%20name.pdf');
  });

  test('возвращает "download" для пустых значений', () => {
    assert.strictEqual(encodeFilename(''), 'download');
    assert.strictEqual(encodeFilename(null), 'download');
    assert.strictEqual(encodeFilename(undefined), 'download');
  });
});
