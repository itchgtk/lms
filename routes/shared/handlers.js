/**
 * @file Обработчики запросов.
 * @module routes/shared/handlers
 */
'use strict';
const { audit: auditFn } = require('../../utils/system/audit');
const filesPolicy = require('../../config/files');

const UPLOAD_ERROR_CODES = new Set([
  'LIMIT_FILE_SIZE',
  'LIMIT_FILE_COUNT',
  'LIMIT_UNEXPECTED_FILE',
  'INVALID_FILE_TYPE',
  'INVALID_IMAGE_TYPE',
]);

const handler = (fn) => (req, res, next) => {
  try {
    const r = fn(req, res, next);
    if (r && typeof r.catch === 'function') return r.catch(next);
    return r;
  } catch (e) { return next(e); }
};

const parseIdOr404 = (req, res, paramName = 'id') => {
  const n = Number(req.params[paramName]);
  if (!Number.isSafeInteger(n) || n < 1) {
    res.status(404).render('common/error', {
      title: 'Не найдено',
      message: 'Объект не найден.',
    });
    return null;
  }
  return n;
};

const notFound = (res, message = 'Объект не найден.') =>
  res.status(404).render('common/error', { title: 'Не найдено', message });

const forbid = (res, message = 'Доступ запрещён.') =>
  res.status(403).render('common/error', { title: 'Доступ запрещён', message });

const readonlyForbid = (res, what = 'Объект') =>
  res.status(403).render('common/error', {
    title: 'Только для чтения',
    message: `${what} завершён. Действие недоступно.`,
  });

const redirectWith = (res, path, query = {}) => {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === '' || v == null) continue;
    params.set(k, String(v));
  }
  const s = params.toString();
  return res.redirect(path + (s ? '?' + s : ''));
};

const appendQuery = (url, extra = {}) => {
  if (!url) return url;
  try {
    const u = new URL(url, 'http://x');
    for (const [k, v] of Object.entries(extra)) {
      if (v === '' || v == null) continue;
      u.searchParams.set(k, String(v));
    }
    const p = u.pathname;
    if (!p.startsWith('/') || p.startsWith('//') || p.startsWith('/\\')) return '/';
    return p + (u.search || '') + (u.hash || '');
  } catch {
    return url;
  }
};

const renderWith = (res, view, locals) =>
  res.render(view, Object.assign({}, locals));

const renderErr = (res, view, locals, error, status) => {
  const s = status || 400;
  const merged = Object.assign({}, locals);
  merged.error = error;
  return res.status(s).render(view, merged);
};

const audit = async (req, action, targetType, targetId, details) =>
  await auditFn(req, action, targetType, targetId, details);

const uploadWithFallback = (uploadMw, onUploadError) => (req, res, next) => {
  uploadMw(req, res, (err) => {
    if (!err) return next();
    if (UPLOAD_ERROR_CODES.has(err.code) && typeof onUploadError === 'function') {
      try { return onUploadError(err, req, res, next); }
      catch (e) { return next(e); }
    }
    return next(err);
  });
};

function friendlyFileError(err) {
  const maxMb = filesPolicy.MAX_FILE_SIZE_MB;
  const extList = filesPolicy.formatExtList(filesPolicy.UPLOAD_EXTENSIONS);
  const imgList = filesPolicy.formatExtList(filesPolicy.IMAGE_EXTENSIONS);
  const tooMany = `Превышено максимальное количество файлов (${filesPolicy.MAX_FILES_PER_UPLOAD}).`;
  const tooBig = `Файл больше допустимого размера. Максимум — ${maxMb} МБ.`;
  if (!err) return 'Не удалось загрузить файл.';
  if (err.code === 'LIMIT_FILE_SIZE') return tooBig;
  if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') return tooMany;
  if (err.code === 'INVALID_IMAGE_TYPE') return `Разрешены только картинки: ${imgList}.`;
  if (err.code === 'INVALID_FILE_TYPE') return `Недопустимый формат файла. Разрешены: ${extList}.`;
  // Fallback: англоязычные сообщения multer без кода.
  const msg = String(err.message || '').toLowerCase();
  if (msg.includes('file too large')) return tooBig;
  if (msg.includes('too many files')) return tooMany;
  return err.message || 'Не удалось загрузить файл.';
}

module.exports = {
  handler, parseIdOr404, notFound, forbid, readonlyForbid,
  redirectWith, appendQuery,
  renderWith, renderErr, audit,
  uploadWithFallback, friendlyFileError,
};