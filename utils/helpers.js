/**
 * @file Общие хелперы: пути, id, имена файлов, редиректы, flash-сообщения.
 * @module utils/helpers
 */
'use strict';
const path = require('node:path');

const MAX_FILENAME = 255;
const CONTROL_RE = /[\x00-\x1f\x7f]/g;
// Запрещённые в именах файлов символы (Windows + URL-опасные).
const RESERVED_RE = /[<>:"|?*\\/]/g;

/**
 * Соединяет base и относительный путь, не давая выйти за base.
 * Бросает при абсолютном пути, обходе через '..' или NUL-байте.
 * @returns {string} абсолютный путь внутри base
 */
function safeJoin(base, rel) {
  const raw = String(rel == null ? '' : rel);
  if (!raw) return path.resolve(base);
  if (CONTROL_RE.test(raw)) throw new Error('Некорректный путь файла.');
  CONTROL_RE.lastIndex = 0;
  // Обратные слэши приводим к '/', иначе '..\..' обошёл бы проверку на POSIX.
  const normalized = raw.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-z]:/i.test(normalized)) {
    throw new Error('Некорректный путь.');
  }
  const baseAbs = path.resolve(base);
  const abs = path.resolve(baseAbs, normalized);
  if (abs !== baseAbs && !abs.startsWith(baseAbs + path.sep)) {
    throw new Error('Некорректный путь.');
  }
  return abs;
}

/** Положительный целый id либо null. */
function parseId(value) {
  if (value == null || value === '' || typeof value === 'object') return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Оригинальное имя → безопасное имя для метаданных и Content-Disposition.
 * На диск оно не попадает: там UUID + расширение.
 */
function fixFilename(name) {
  if (name == null || typeof name !== 'string') return '';
  let s = name;
  // Пытаемся декодировать latin1 → utf8 при наличии не-ASCII байтов.
  const hasNonAscii = /[^\x00-\x7f]/.test(s);
  if (hasNonAscii) {
    try {
      const latin1Buf = Buffer.from(s, 'latin1');
      const utf8 = latin1Buf.toString('utf8');
      // Если декодирование дало строку без замены И результат содержит не-ASCII,
      // значит это mojibake (UTF-8, интерпретированный как Latin-1) — используем восстановленную.
      if (!utf8.includes('\ufffd') && /[^\x00-\x7f]/.test(utf8)) {
        s = utf8;
      }
      // Иначе строка уже корректна (или mojibake не обнаружен).
    } catch {
      // Не удалось декодировать — оставляем как есть.
    }
  }
  // Отбрасываем любые каталоги, включая windows-разделители.
  s = s.split(/[\\/]/).pop() || '';
  s = s.replace(CONTROL_RE, '').replace(RESERVED_RE, ' ');
  CONTROL_RE.lastIndex = 0;
  s = s.replace(/\s+/g, ' ').trim();
  // Точки/пробелы по краям проблемны на Windows.
  s = s.replace(/^[.\s]+|[.\s]+$/g, '');
  if (!s) return 'file';
  if (s.length <= MAX_FILENAME) return s;
  // Обрезаем основу, сохраняя расширение.
  const ext = path.extname(s).slice(0, 16);
  return s.slice(0, MAX_FILENAME - ext.length) + ext;
}

/** RFC 5987: значение для filename*=UTF-8''… */
function encodeFilename(name) {
  if (name == null || name === '') return 'download';
  return encodeURIComponent(String(name))
    .replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/**
 * Только локальный путь для редиректа.
 * Отклоняем внешние URL, protocol-relative ('//host'), обратные слэши
 * (браузер нормализует их в '//') и управляющие символы.
 */
function safeRedirect(value, fallback = '/') {
  const s = String(value == null ? '' : value).trim();
  if (!s || !s.startsWith('/')) return fallback;
  if (s.startsWith('//') || s.includes('\\')) return fallback;
  if (CONTROL_RE.test(s)) { CONTROL_RE.lastIndex = 0; return fallback; }
  CONTROL_RE.lastIndex = 0;
  return s;
}

const FLASH_FLAGS = Object.freeze({
  created: ['green', 'Создано.'],
  updated: ['green', 'Изменения сохранены.'],
  saved: ['green', 'Сохранено.'],
  added: ['green', 'Добавлено.'],
  uploaded: ['green', 'Файлы загружены.'],
  replaced: ['green', 'Работа заменена новой версией.'],
  deleted: ['yellow', 'Перемещено в корзину.'],
  deleted_done: ['yellow', 'Перемещено в корзину.'],
  restored: ['green', 'Восстановлено из корзины.'],
  restore_done: ['green', 'Восстановлено из корзины.'],
  purged: ['red', 'Удалено навсегда.'],
  finished_done: ['green', 'Статус изменён.'],
  status_done: ['green', 'Статус работы изменён.'],
  teacher_changed: ['green', 'Преподаватель предмета изменён.'],
  renamed: ['green', 'Переименовано.'],
  cleared: ['yellow', 'Сообщения очищены.'],
  logged_out: ['green', 'Сессии пользователя завершены.'],
  cleaned: ['green', 'Журнал очищен.'],
});

/**
 * Flash-сообщения из query-параметров.
 * Текст ошибки приходит из query — шаблоны выводят его через <%= %>.
 */
function flashQuery(req) {
  const q = req?.query || {};
  const flashes = [];
  for (const [flag, [type, text]] of Object.entries(FLASH_FLAGS)) {
    if (q[flag] === '1') flashes.push({ type, text });
  }
  const err = q.err || q.error;
  if (err) flashes.push({ type: 'red', text: String(err).slice(0, 300) });
  const bulkDone = String(q.bulk_done || '');
  if (bulkDone) {
    const n = Number(q.bulk_deleted ?? q.bulk_approved ?? q.bulk_rejected
      ?? q.bulk_finished ?? q.bulk_activated ?? 0) || 0;
    const failed = Number(q.bulk_failed) || 0;
    flashes.push({
      type: failed ? 'yellow' : 'green',
      text: `Обработано записей: ${n}${failed ? `, с ошибками: ${failed}` : ''}.`,
    });
  }
  if (q.bulk_error) {
    flashes.push({ type: 'red', text: 'Массовая операция не выполнена: проверьте выбор.' });
  }
  return { flashes };
}

module.exports = {
  safeJoin,
  parseId,
  fixFilename,
  encodeFilename,
  safeRedirect,
  flashQuery,
};
