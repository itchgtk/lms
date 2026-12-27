'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  sanitizeHtml, escapeHtml, textToHtml, stripHtml,
} = require('../utils/system/sanitize');

describe('sanitizeHtml — XSS protection', () => {
  test('оставляет разрешённые теги', () => {
    const input = '<p>Hello <strong>world</strong></p>';
    const result = sanitizeHtml(input);
    assert.ok(result.includes('<p>'));
    assert.ok(result.includes('<strong>world</strong>'));
    assert.ok(result.includes('Hello'));
  });

  test('удаляет script теги', () => {
    const input = '<p>Hello <script>alert("XSS")</script> world</p>';
    const result = sanitizeHtml(input);
    assert.ok(!result.includes('<script>'));
    assert.ok(!result.includes('alert'));
  });

  test('удаляет onclick атрибуты', () => {
    const input = '<p onclick="alert(1)">Test</p>';
    const result = sanitizeHtml(input);
    assert.ok(!result.includes('onclick'));
  });

  test('удаляет javascript: протокол в href', () => {
    const input = '<a href="javascript:alert(1)">Link</a>';
    const result = sanitizeHtml(input);
    assert.ok(!result.includes('javascript:'));
  });

  test('разрешает http: и https: в href', () => {
    const input = '<a href="https://example.com">Link</a>';
    const result = sanitizeHtml(input);
    assert.ok(result.includes('https://example.com'));
  });

  test('удаляет img с внешних доменов', () => {
    const input = '<img src="https://evil.com/track.png" alt="image">';
    const result = sanitizeHtml(input);
    assert.ok(!result.includes('evil.com'));
    assert.ok(!result.includes('track.png'));
  });

  test('разрешает img из локального загрузчика', () => {
    const input = '<img src="/uploads/lecture-images/1/abc-def.png" alt="image">';
    const result = sanitizeHtml(input);
    assert.ok(result.includes('/uploads/lecture-images/1/abc-def.png'));
  });

  test('удаляет iframe', () => {
    const input = '<iframe src="https://evil.com"></iframe>';
    const result = sanitizeHtml(input);
    assert.ok(!result.includes('iframe'));
  });

  test('удаляет video', () => {
    const input = '<video src="https://evil.com/stream.mp4"></video>';
    const result = sanitizeHtml(input);
    assert.ok(!result.includes('video'));
  });

  test('санитизирует style атрибуты', () => {
    const input = '<span style="color: red">Test</span>';
    const result = sanitizeHtml(input);
    // sanitize-html оставляет валидные стили
    assert.ok(result.includes('Test'));
  });

  test('возвращает пустую строку для не-строк', () => {
    assert.strictEqual(sanitizeHtml(null), '');
    assert.strictEqual(sanitizeHtml(undefined), '');
    assert.strictEqual(sanitizeHtml(123), '');
    assert.strictEqual(sanitizeHtml({}), '');
  });

  test('добавляет rel="noopener noreferrer" к ссылкам', () => {
    const input = '<a href="https://example.com">Link</a>';
    const result = sanitizeHtml(input);
    assert.ok(result.includes('rel="noopener noreferrer"'));
  });
});

describe('escapeHtml', () => {
  test('экранирует спецсимволы', () => {
    assert.strictEqual(escapeHtml('<script>'), '&lt;script&gt;');
    assert.strictEqual(escapeHtml('"quote"'), '&quot;quote&quot;');
    assert.strictEqual(escapeHtml("'apostrophe'"), '&#39;apostrophe&#39;');
    assert.strictEqual(escapeHtml('&amp;'), '&amp;amp;');
  });

  test('возвращает пустую строку для не-строк', () => {
    assert.strictEqual(escapeHtml(null), '');
    assert.strictEqual(escapeHtml(undefined), '');
  });
});

describe('textToHtml', () => {
  test('преобразует текст в HTML с <p> и <br>', () => {
    const input = 'Line 1\nLine 2\nLine 3';
    const result = textToHtml(input);
    assert.ok(result.startsWith('<p>'));
    assert.ok(result.includes('Line 1<br>'));
    assert.ok(result.includes('Line 2<br>'));
    assert.ok(result.includes('Line 3'));
    assert.ok(result.endsWith('</p>'));
  });

  test('экранирует HTML-символы в тексте', () => {
    const input = '<script>alert(1)</script>';
    const result = textToHtml(input);
    assert.ok(result.includes('&lt;script&gt;'));
    assert.ok(!result.includes('<script>'));
  });
});

describe('stripHtml', () => {
  test('удаляет все HTML-теги', () => {
    const input = '<p>Hello <strong>world</strong></p>';
    assert.strictEqual(stripHtml(input), 'Hello world');
  });

  test('возвращает пустую строку для не-строк', () => {
    assert.strictEqual(stripHtml(null), '');
    assert.strictEqual(stripHtml(undefined), '');
  });
});
