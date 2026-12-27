/**
 * @file Сборка Express-приложения.
 * @module app
 */
'use strict';
const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const config = require('./config');
const db = require('./database');
const { buildSessionStore } = require('./middleware/session-store');
const csp = require('./middleware/csp');
const csrfProtection = require('./middleware/csrf');
const clientInfo = require('./middleware/clientInfo');
const loadCurrentUser = require('./middleware/load-current-user');
const viewLocals = require('./middleware/view-locals');
const viewHelpers = require('./middleware/view-helpers');
const { metricsMiddleware } = require('./middleware/metrics');
const slowLog = require('./middleware/slow-log');
const { friendlyFileError } = require('./routes/shared/handlers');

const app = express();

/* ═══════════════ app.locals ═══════════════ */
app.locals.college = config.COLLEGE;
app.locals.demoMode = config.DEMO_MODE;
app.locals.demoUsers = config.DEMO_USERS;
app.locals.demoTeacherLogin = config.DEMO_TEACHER?.login || '';
app.locals.demoStudentLogin = config.DEMO_STUDENT?.login || '';
app.locals.registrationEnabled = config.REGISTRATION_ENABLED;
app.locals.yandexOAuthEnabled = config.YANDEX_OAUTH_ENABLED;
app.locals.isProduction = config.IS_PRODUCTION;
app.locals.adminPasswordLevel = config.ADMIN_PASSWORD_LEVEL;

app.disable('x-powered-by');
app.set('trust proxy', config.TRUST_PROXY);
app.set('view engine', 'ejs');
app.set('views', config.VIEWS_DIR);
if (config.IS_PRODUCTION) app.enable('view cache');

app.use(helmet({
  // CSP собирается per-request в middleware/csp.
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}));
app.use(csp);
app.use(metricsMiddleware);
app.use(slowLog({ thresholdMs: 300, cooldownMs: 5000 }));

/* ═══════════════ Статика ═══════════════ */
app.use(express.static(config.PUBLIC_DIR, {
  index: false,
  dotfiles: 'deny',
  redirect: false,
  etag: true,
  lastModified: true,
  maxAge: config.IS_PRODUCTION ? '1h' : 0,
  setHeaders(res, filePath) {
    const ext = path.extname(filePath).toLowerCase();
    // MIME для ESM и WASM: send их не знает (§8).
    if (ext === '.mjs') res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    else if (ext === '.wasm') res.setHeader('Content-Type', 'application/wasm');
    if (config.IS_PRODUCTION && (filePath.includes(`${path.sep}vendor${path.sep}`)
      || filePath.includes(`${path.sep}fonts${path.sep}`))) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
  },
}));

/* ═══════════════ Тело запроса ═══════════════ */
app.use(express.urlencoded({ extended: false, limit: '2mb' }));
app.use(express.json({ limit: '2mb' }));

/* ═══════════════ Сессия ═══════════════ */
app.use(session({
  name: 'workstud.sid',
  secret: config.SESSION_SECRET,
  store: buildSessionStore(db),
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.COOKIE_SECURE,
    maxAge: config.SESSION_MAX_AGE,
  },
}));

app.use(clientInfo);
app.use(loadCurrentUser);
app.use(csrfProtection);
app.use(viewHelpers);
app.use(viewLocals);

/* ═══════════════ Маршруты ═══════════════ */
app.use(require('./routes'));

/* ═══════════════ 404 ═══════════════ */
app.use((req, res) => {
  const message = 'Страница не найдена.';
  if (req.accepts(['json', 'html']) === 'json') {
    return res.status(404).json({ ok: false, error: 'not_found', message });
  }
  return renderError(res, 404, 'Не найдено', message);
});

/* ═══════════════ Ошибки ═══════════════ */
const PG_STATUS = Object.freeze({
  23505: 409, // unique_violation
  23503: 409, // foreign_key_violation
  23514: 400, // check_violation
  23502: 400, // not_null_violation
//  22P02: 400, // invalid_text_representation
  22001: 400, // string_data_right_truncation
});
const UPLOAD_CODES = new Set([
  'LIMIT_FILE_SIZE', 'LIMIT_FILE_COUNT', 'LIMIT_UNEXPECTED_FILE',
  'INVALID_FILE_TYPE', 'INVALID_IMAGE_TYPE',
]);

/** Рендер может упасть, если locals не заполнены — отдаём текст. */
function renderError(res, status, title, message) {
  try {
    return res.status(status).render('common/error', { title, message });
  } catch {
    return res.status(status).type('text/plain').send(message);
  }
}

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (res.headersSent) {
    // Заголовки ушли (SSE, отдача файла) — рвём соединение.
    return res.destroy();
  }
  let status = Number(err.status || err.statusCode) || PG_STATUS[err.code] || 500;
  let message;

  if (UPLOAD_CODES.has(err.code)) {
    status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    message = friendlyFileError(err);
  } else if (status === 404) {
    message = 'Страница не найдена.';
  } else if (status === 403) {
    message = 'Доступ запрещён.';
  } else if (status === 409) {
    message = 'Конфликт данных: запись уже существует или связана с другими.';
  } else if (status === 400) {
    message = 'Некорректные данные запроса.';
  } else if (status === 429) {
    message = 'Слишком много запросов. Попробуйте позже.';
  } else {
    // Сырые сообщения драйвера наружу не отдаём.
    message = 'Внутренняя ошибка сервера.';
  }

  if (status >= 500) {
    console.error('[app]', req.method, req.originalUrl, err);
  }
  if (req.accepts(['json', 'html']) === 'json') {
    return res.status(status).json({ ok: false, error: 'error', message });
  }
  return renderError(res, status, 'Ошибка', message);
});

module.exports = app;