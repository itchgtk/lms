/**
 * @file Реестр маршрутов авторизации.
 * @module routes/auth/index
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const config = require('../../config');

/* ═══════════════════════════════════════════════════════════
   loadGroups — только активные, неудалённые группы.
   ═══════════════════════════════════════════════════════════ */
async function loadGroups() {
  return (await db.query(
    "SELECT id, name FROM groups WHERE status = 'active' AND deleted_at IS NULL ORDER BY name"
  )).rows;
}

async function renderLogin(res, req, opts = {}) {
  const {
    error = null, mode = 'login', tab = 'student', form = {}, status = 200, success = null,
  } = opts;
  return res.status(status).render('auth/login', {
    title: 'Вход',
    error, mode, tab, form, success,
    // Группы могли быть загружены middleware для rate-limit — не запрашиваем повторно.
    groups: req.groups || await loadGroups(),
    studentLoginType: config.STUDENT_LOGIN_TYPE,
    registrationEnabled: config.REGISTRATION_ENABLED,
    registrationNeedsApproval: config.REGISTRATION_NEEDS_APPROVAL,
    yandexOAuthEnabled: config.YANDEX_OAUTH_ENABLED,
  });
}

async function redirectIfAuthed(req, res) {
  if (req.session?.adminId) return res.redirect('/admin');
  if (req.session?.studentId) {
    return res.redirect(req.session.mustChangePassword ? '/change-password-required' : '/my-teachers');
  }
  if (req.session?.teacherId) {
    // currentTeacher уже загружен middleware — берём флаг оттуда, иначе один запрос.
    const mustChange = req.currentTeacher?.must_change_password
      ?? (await db.query(
        "SELECT must_change_password::integer AS must_change_password FROM users WHERE id=$1 AND role='teacher' AND deleted_at IS NULL",
        [req.session.teacherId]
      )).rows[0]?.must_change_password;
    return res.redirect(mustChange ? '/change-password-required' : '/my-groups');
  }
  return null;
}

/* ═══════════════════════════════════════════════════════════
   express-session работает на колбэках и НЕ возвращает Promise.
   Без обёртки `await req.session.save()` не ждёт записи в стор.
   ═══════════════════════════════════════════════════════════ */
function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => (err ? reject(err) : resolve()));
  });
}

function saveSession(req) {
  return new Promise((resolve, reject) => {
    req.session.save((err) => (err ? reject(err) : resolve()));
  });
}

/* ═══════════════════════════════════════════════════════════
   GET роуты
   ═══════════════════════════════════════════════════════════ */
router.get('/login', async (req, res) => {
  if (await redirectIfAuthed(req, res)) return;
  return await renderLogin(res, req);
});

router.get('/login/student', async (req, res) => {
  if (await redirectIfAuthed(req, res)) return;
  return await renderLogin(res, req, { tab: 'student', mode: 'login' });
});

router.get('/login/teacher', async (req, res) => {
  if (await redirectIfAuthed(req, res)) return;
  return await renderLogin(res, req, { tab: 'teacher', mode: 'login' });
});

router.get('/register', async (req, res) => {
  if (await redirectIfAuthed(req, res)) return;
  if (!config.REGISTRATION_ENABLED) {
    return res.status(403).render('common/error', {
      title: 'Регистрация закрыта',
      message: 'Регистрация закрыта. Обратитесь к администратору.',
    });
  }
  return await renderLogin(res, req, { tab: 'student', mode: 'register' });
});

router.get('/admin/login', (req, res) => {
  if (req.session?.adminId) return res.redirect('/admin');
  return res.render('admin/account/login', {
    title: 'Вход для администратора', error: null, form: {},
  });
});

/* ═══════════════════════════════════════════════════════════
   Экспортируем функции ДО подключения подмодулей (циклический import)
   ═══════════════════════════════════════════════════════════ */
module.exports = router;
module.exports.loadGroups = loadGroups;
module.exports.renderLogin = renderLogin;
module.exports.redirectIfAuthed = redirectIfAuthed;
module.exports.regenerateSession = regenerateSession;
module.exports.saveSession = saveSession;

/* ═══════════════════════════════════════════════════════════
   Подключение подмодулей
   ═══════════════════════════════════════════════════════════ */
router.use(require('./login'));
router.use(require('./register'));
router.use(require('./yandex'));
router.use(require('./demo'));
router.use(require('./logout'));