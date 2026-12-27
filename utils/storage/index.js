/**
 * @file Загрузка файлов: multer-инстансы поверх настроек files.*.
 * Инстансы пересобираются после invalidateUploaders() — фасады разрешают
 * актуальный инстанс на каждый запрос, поэтому деструктурированный при
 * импорте объект не «замораживает» старые лимиты.
 * @module utils/storage/index
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const multer = require('multer');
const filesPolicy = require('../../config/files');
const { safeJoin } = require('../helpers');
const { matchesMime } = require('./magic-bytes');
const { STORAGE_DIR, lectureImagesDir, lectureImageRel } = require('./paths');

const HEAD_BYTES = 32;

/* ═══════════════ Кэш инстансов ═══════════════ */
let generation = 0;
const cache = new Map();

function instance(key, build) {
  const hit = cache.get(key);
  if (hit && hit.gen === generation) return hit.value;
  const value = build();
  cache.set(key, { gen: generation, value });
  return value;
}

/** Вызывается после изменения настроек files.* в админке. */
function invalidateUploaders() {
  generation++;
  cache.clear();
}

/* ═══════════════ Хранилище ═══════════════ */

function uploadError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/** Каталог назначения вычисляется на запрос и создаётся заранее. */
function makeStorage(req, subdir, { lectureImages = false } = {}) {
  return multer.diskStorage({
    destination(rq, file, cb) {
      let abs;
      try { abs = safeJoin(STORAGE_DIR, subdir); }
      catch { return cb(uploadError('INVALID_FILE_TYPE', 'Некорректный путь назначения.')); }
      fs.mkdir(abs, { recursive: true }, (err) => cb(err, abs));
    },
    filename(rq, file, cb) {
      // Имя на диске — только UUID + разрешённое расширение (§9).
      const ext = filesPolicy.extOf(file.originalname);
      const name = `${crypto.randomUUID()}${ext}`;
      const rel = path.posix.join(subdir, name);
      rq.storedNames = rq.storedNames || [];
      rq.storedNames.push(rel);
      rq._storageRelativePath = rel;
      if (lectureImages) {
        rq.lectureImageMeta = { filename: name, stored_name: rel };
      }
      cb(null, name);
    },
  });
}

function extFilter(allowed, code) {
  return (req, file, cb) => {
    const ext = filesPolicy.extOf(file.originalname);
    if (!allowed().includes(ext)) {
      return cb(uploadError(code, `Недопустимый формат файла. Разрешены: ${filesPolicy.formatExtList(allowed())}.`));
    }
    cb(null, true);
  };
}

function build(key, subdirFor, allowed, code, maxSize) {
  return multer({
    storage: makeStorageForKey(key, subdirFor),
    fileFilter: extFilter(allowed, code),
    limits: {
      fileSize: maxSize(),
      files: filesPolicy.MAX_FILES_PER_UPLOAD,
    },
  });
}

// storage нужен req, поэтому multer.diskStorage создаётся внутри фабрики.
function makeStorageForKey(key, subdirFor) {
  return multer.diskStorage({
    destination(req, file, cb) {
      const subdir = subdirFor(req);
      let abs;
      try { abs = safeJoin(STORAGE_DIR, subdir); }
      catch { return cb(uploadError('INVALID_FILE_TYPE', 'Некорректный путь назначения.')); }
      fs.mkdir(abs, { recursive: true }, (err) => cb(err, abs));
    },
    filename(req, file, cb) {
      const subdir = subdirFor(req);
      const ext = filesPolicy.extOf(file.originalname);
      const name = `${crypto.randomUUID()}${ext}`;
      const rel = path.posix.join(subdir, name);
      req.storedNames = req.storedNames || [];
      req.storedNames.push(rel);
      req._storageRelativePath = rel;
      if (key === 'lectureImage') {
        req.lectureImageMeta = { filename: name, stored_name: rel };
      }
      cb(null, name);
    },
  });
}

/* ═══════════════ Проверка сигнатур ═══════════════ */

async function readHead(abs) {
  const fh = await fs.promises.open(abs, 'r');
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

async function removeQuietly(abs) {
  try { await fs.promises.unlink(abs); }
  catch (e) { if (e.code !== 'ENOENT') console.error('[storage] unlink:', e.code || e.message); }
}

/**
 * После записи сверяем содержимое с расширением — для форматов с сигнатурой.
 * Текст и ZIP-контейнеры здесь не проверяем: по первым байтам их не отличить.
 */
function verifySignatures(req, res, next) {
  const files = req.files || (req.file ? [req.file] : []);
  (async () => {
    for (const f of files) {
      const mime = filesPolicy.getMimeType(f.originalname);
      if (!mime.startsWith('image/')) continue;
      const head = await readHead(f.path);
      if (matchesMime(head, mime)) continue;
      for (const x of files) if (x.path) await removeQuietly(x.path);
      throw uploadError('INVALID_FILE_TYPE', 'Содержимое не соответствует формату изображения.');
    }
  })().then(() => next(), next);
}

/* ═══════════════ Фасады ═══════════════
   .array()/.single() вызываются при регистрации маршрута, поэтому фасад
   возвращает middleware, который берёт актуальный инстанс на каждый запрос. */

function facade(key, subdirFor, allowed, code, maxSize) {
  const run = (method, args) => (req, res, next) => {
    const mw = instance(key, () => build(key, subdirFor, allowed, code, maxSize))[method](...args);
    return mw(req, res, (err) => (err ? next(err) : verifySignatures(req, res, next)));
  };
  return {
    single: (field) => run('single', [field]),
    array: (field, maxCount) => run('array', [field, maxCount]),
    fields: (fields) => run('fields', [fields]),
    any: () => run('any', []),
    none: () => run('none', []),
  };
}

const idOf = (req, name) => {
  const n = Number(req.params?.[name] ?? req.body?.[name]);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};

const uploadExts = () => filesPolicy.UPLOAD_EXTENSIONS;
const imageExts = () => filesPolicy.IMAGE_EXTENSIONS;
const maxBytes = () => filesPolicy.MAX_FILE_SIZE;

const studentUpload = facade('student',
  (req) => path.posix.join('students', String(req.session?.studentId || 0)),
  uploadExts, 'INVALID_FILE_TYPE', maxBytes);

const teacherUpload = facade('teacher',
  (req) => path.posix.join('teachers', String(req.session?.teacherId || 0)),
  uploadExts, 'INVALID_FILE_TYPE', maxBytes);

const subjectUpload = facade('subject',
  (req) => path.posix.join('subjects', String(idOf(req, 'subjectId')), 'documents'),
  uploadExts, 'INVALID_FILE_TYPE', maxBytes);

const workMultiUpload = facade('work',
  () => 'works', uploadExts, 'INVALID_FILE_TYPE', maxBytes);

const chatUpload = facade('chat',
  () => 'chats', uploadExts, 'INVALID_FILE_TYPE', maxBytes);

const assignmentUpload = facade('assignment',
  (req) => path.posix.join('subjects', String(idOf(req, 'subjectId')), 'assignments'),
  uploadExts, 'INVALID_FILE_TYPE', maxBytes);

const lectureUpload = facade('lecture',
  (req) => path.posix.join('subjects', String(idOf(req, 'subjectId')), 'topics'),
  uploadExts, 'INVALID_FILE_TYPE', maxBytes);

const lectureImageUpload = facade('lectureImage',
  (req) => path.posix.join('subjects', String(idOf(req, 'subjectId')), 'lecture-images'),
  imageExts, 'INVALID_IMAGE_TYPE',
  () => filesPolicy.LECTURE_IMAGE_MAX_MB * filesPolicy.MB);

/* ═══════════════ Ограничение скорости ═══════════════ */

/**
 * @deprecated uploadThrottle не работает с multer memoryStorage (multer
 * читает через req.on('data'), а не через pipe). Удалён как нерабочий.
 * Для ограничения скорости загрузки используйте nginx/обратный прокси.
 */

module.exports = {
  studentUpload,
  teacherUpload,
  subjectUpload,
  workMultiUpload,
  chatUpload,
  assignmentUpload,
  lectureUpload,
  lectureImageUpload,
  invalidateUploaders,
};