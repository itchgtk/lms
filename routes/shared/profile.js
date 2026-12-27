/**
 * @file Общие профили.
 * @module routes/shared/profile
 */
'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const router = express.Router();
const db = require('../../database');
const config = require('../../config');
const { handler, renderWith } = require('./handlers');
const { validatePassword, getPasswordRequirements } = require('../../utils/security/password-policy');
const { bumpSessionVersion } = require('../../utils/system/sessions');
const { sanitizeMaxUrlOrNull } = require('../../utils/security/validation');
const { audit } = require('../../utils/system/audit');
const { normalizeTeacherLogin, validateTeacherLogin } = require('../../utils/security/login-validation');
const { generateRandomPassword } = require('../../utils/security/random-password');
const { decryptToken } = require('../../utils/security/token-crypto');

const PASSWORD_REQUIREMENTS = getPasswordRequirements();

const SESSION_COOKIE = 'workstud.sid';
const TEMP_PASSWORD_LENGTH = 20;

function profileView(role) {
  return role === 'teacher' ? 'teacher/account' : 'student/account';
}

function forcedView(role) {
  return role === 'teacher'
    ? 'teacher/messages/change-password-required'
    : 'student/messages/change-password-required';
}

function tableOf(role) {
  return role === 'teacher' || role === 'student' ? 'users' : null;
}

function publicMe(row) {
  if (!row) return null;
  const {
    password_hash, activation_code,
    yandex_access_token, yandex_refresh_token,
    telemost_oauth_token, telemost_refresh_token,
    yandex_access_token_encrypted, yandex_refresh_token_encrypted,
    telemost_access_token_encrypted, telemost_refresh_token_encrypted,
    ...rest
  } = row;
  return rest;
}

async function loadProfileRow(role, id) {
  switch (role) {
    case 'student':
      return (await db.query(
        `SELECT u.*,s.application_status,s.approved_at,s.approved_by,s.rejection_reason,
                s.group_id,g.name AS group_name,g.status AS group_status
         FROM users u JOIN students s ON s.user_id=u.id
         LEFT JOIN groups g ON g.id=s.group_id
         WHERE u.id=$1 AND u.role='student' AND u.deleted_at IS NULL`, [id]
      )).rows[0];
    case 'teacher': {
      const row = (await db.query(
        `SELECT u.*, t.max_url, tp.yandex_id, tp.yandex_login,
                tp.yandex_access_token_encrypted, tp.yandex_refresh_token_encrypted,
                tp.telemost_access_token_encrypted, tp.telemost_refresh_token_encrypted
         FROM users u JOIN teachers t ON t.user_id=u.id
         LEFT JOIN teacher_profiles tp ON tp.teacher_id=u.id
         WHERE u.id=$1 AND u.role='teacher' AND u.deleted_at IS NULL`, [id]
      )).rows[0];
      if (!row) return null;
      return {
        ...row,
        yandex_access_token: decryptToken(row.yandex_access_token_encrypted),
        yandex_refresh_token: decryptToken(row.yandex_refresh_token_encrypted),
        telemost_oauth_token: decryptToken(row.telemost_access_token_encrypted),
        telemost_refresh_token: decryptToken(row.telemost_refresh_token_encrypted),
      };
    }
    default:
      return null;
  }
}

async function getSessionVersion(role, id) {
  switch (role) {
    case 'teacher':
    case 'student':
      return (await db.query('SELECT session_version FROM users WHERE id=$1', [id])).rows[0];
    default:
      return null;
  }
}

async function updatePassword(role, id, hash) {
  switch (role) {
    case 'teacher':
    case 'student':
      return await db.query(
        'UPDATE users SET password_hash=$1,must_change_password=false WHERE id=$2 AND role=$3 AND deleted_at IS NULL',
        [hash, id, role]
      );
    default:
      throw new Error(`Неизвестная роль: ${role}`);
  }
}

/**
 * Ставит новый пароль и завершает остальные сессии.
 * Бамп версии — один раз, через общий util (он же знает про побочные эффекты).
 * @returns {number|null} новая session_version для текущей сессии
 */
async function applyNewPassword(role, me, hash) {
  await updatePassword(role, me.id, hash);
  await bumpSessionVersion(tableOf(role), me.id);
  const updated = await getSessionVersion(role, me.id);
  me.must_change_password = 0;
  return updated ? updated.session_version : null;
}

function homeOf(role) {
  return role === 'teacher' ? '/my-groups' : '/my-teachers';
}

function dropSession(req, res, to) {
  return req.session.destroy((err) => {
    if (err) console.error('[profile] session.destroy:', err.message);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    return res.redirect(to);
  });
}

function profileLocals(req, overrides = {}) {
  const merged = {
    title: 'Профиль',
    role: req._profileRole,
    error: null,
    success: null,
    maxError: null,
    maxSuccess: null,
    studentLoginType: config.STUDENT_LOGIN_TYPE,
    tempPassword: null,
    passwordRequirements: getPasswordRequirements(),
    ...overrides,
  };
  merged.me = publicMe(overrides.me || req.me);
  return merged;
}

function forcedLocals(overrides = {}) {
  return { title: 'Смена пароля', error: null, ...overrides };
}

async function loadProfileUser(req, res, next) {
  if (req.session?.adminId) return res.redirect('/admin/profile');
  let role = null;
  let id = null;
  if (req.session?.teacherId) { role = 'teacher'; id = req.session.teacherId; }
  else if (req.session?.studentId) { role = 'student'; id = req.session.studentId; }
  if (!role) return res.redirect('/login');
  const row = await loadProfileRow(role, id);
  if (!row) return dropSession(req, res, '/login');
  if (Number(row.must_change_password) === 1) {
    return res.redirect('/change-password-required');
  }
  if (role === 'student' && !row.approved_at) {
    return res.redirect('/pending-approval');
  }
  req._profileRole = role;
  req.me = row;
  next();
}

async function loadForcedChangeUser(req, res, next) {
  if (req.session?.adminId) return res.redirect('/admin/profile');
  let role = null;
  let id = null;
  if (req.session?.teacherId) { role = 'teacher'; id = req.session.teacherId; }
  else if (req.session?.studentId) { role = 'student'; id = req.session.studentId; }
  if (!role) return res.redirect('/login');
  const row = await loadProfileRow(role, id);
  if (!row) return dropSession(req, res, '/login');
  if (Number(row.must_change_password) !== 1) {
    return res.redirect(homeOf(role));
  }
  req._profileRole = role;
  req.me = row;
  next();
}

function requireTeacherProfile(req, res, next) {
  if (req.session?.adminId) return res.redirect('/admin/profile');
  if (req.session?.studentId) return res.redirect('/my-profile');
  if (!req.session?.teacherId) return res.redirect('/login');
  next();
}

router.get('/my-profile', loadProfileUser, (req, res) => {
  return renderWith(res, profileView(req._profileRole), profileLocals(req));
});

router.post('/my-profile/change-password', loadProfileUser, handler(async (req, res) => {
  const me = req.me;
  const role = req._profileRole;
  const view = profileView(role);
  const oldPassword = String(req.body.old_password || '');
  const newPassword = String(req.body.new_password || '');
  const renderErr = (err) => res.status(400).render(view, profileLocals(req, { error: err }));
  if (!oldPassword || !newPassword) return renderErr('Заполните все поля.');
  if (oldPassword === newPassword) return renderErr('Новый пароль должен отличаться от текущего.');
  const valid = await bcrypt.compare(oldPassword, me.password_hash);
  if (!valid) return renderErr('Неверный текущий пароль.');
  const policyErrors = validatePassword(newPassword, { login: me.login });
  if (policyErrors.length > 0) return renderErr(policyErrors.join(' '));
  const hash = await bcrypt.hash(newPassword, 10);
  const version = await applyNewPassword(role, me, hash);
  if (version != null) req.session.sessionVersion = version;
  await audit(req, `${role}.change_password`, role, me.id, { by: 'self' });
  return renderWith(res, view, profileLocals(req, {
    success: 'Пароль изменён. Остальные сессии завершены.',
  }));
}));

router.post('/my-profile/update-login', loadProfileUser, handler(async (req, res) => {
  if (req._profileRole !== 'teacher') {
    return res.status(403).render('teacher/account', profileLocals(req, {
      error: 'Доступ запрещён.',
    }));
  }
  const me = req.me;
  const view = profileView(req._profileRole);
  const renderErr = (err) => res.status(400).render(view, profileLocals(req, { error: err }));
  const newLogin = normalizeTeacherLogin(req.body.login);
  const loginErr = validateTeacherLogin(newLogin);
  if (loginErr) return renderErr(loginErr);
  const existing = (await db.query(
    'SELECT id FROM users WHERE lower(login)=lower($1) AND id<>$2 AND deleted_at IS NULL',
    [newLogin, me.id]
  )).rows[0];
  if (existing) return renderErr('Этот email уже занят другим преподавателем.');
  await db.query(
    "UPDATE users SET login=$1 WHERE id=$2 AND role='teacher' AND deleted_at IS NULL",
    [newLogin, me.id]
  );
  await audit(req, 'teacher.update_login', 'teacher', me.id, { login: newLogin });
  return renderWith(res, view, profileLocals(req, {
    me: { ...me, login: newLogin },
    success: 'Email обновлён.',
  }));
}));

router.post('/my-profile/reset-password', loadProfileUser, handler(async (req, res) => {
  const me = req.me;
  const role = req._profileRole;
  const view = profileView(role);
  const renderErr = (err) => res.status(400).render(view, profileLocals(req, { error: err }));
  if (role !== 'teacher' || !me.yandex_id) {
    return res.status(403).render(view, profileLocals(req, {
      error: 'Сброс без текущего пароля доступен только для входа через Яндекс. '
        + 'Используйте смену пароля с указанием текущего.',
    }));
  }
  const newPassword = String(req.body.new_password || '');
  if (newPassword) {
    const policyErrors = validatePassword(newPassword, { login: me.login });
    if (policyErrors.length > 0) return renderErr(policyErrors.join(' '));
    const hash = await bcrypt.hash(newPassword, 10);
    const version = await applyNewPassword(role, me, hash);
    if (version != null) req.session.sessionVersion = version;
    await audit(req, 'teacher.change_password', role, me.id, { by: 'self', oauth: true });
    return renderWith(res, view, profileLocals(req, {
      success: 'Пароль изменён.',
    }));
  }
  const randomPassword = generateRandomPassword(TEMP_PASSWORD_LENGTH);
  const hash = await bcrypt.hash(randomPassword, 10);
  const version = await applyNewPassword(role, me, hash);
  if (version != null) req.session.sessionVersion = version;
  await audit(req, `${role}.reset_password`, role, me.id, { by: 'self', oauth: true });
  return renderWith(res, view, profileLocals(req, {
    success: 'Пароль сброшен. Используйте новый пароль для входа.',
    tempPassword: randomPassword,
  }));
}));

router.post(
  '/my-profile/update-max',
  requireTeacherProfile,
  loadProfileUser,
  handler(async (req, res) => {
    const me = req.me;
    const raw = String(req.body.max_url || '').trim().slice(0, 500);
    const maxUrl = sanitizeMaxUrlOrNull(raw);
    if (raw && !maxUrl) {
      return res.status(400).render('teacher/account', profileLocals(req, {
        me: { ...me, max_url: raw },
        maxError: 'Ссылка должна быть вида https://max.ru/...',
      }));
    }
    await db.query(
      'UPDATE teachers SET max_url=$1 WHERE user_id=$2', [maxUrl, me.id]
    );
    await audit(req, 'teacher.update_max', 'teacher', me.id, { max_url: maxUrl });
    const msg = maxUrl ? 'Ссылка на канал MAX сохранена.' : 'Ссылка на канал MAX удалена.';
    return renderWith(res, 'teacher/account', profileLocals(req, {
      me: { ...me, max_url: maxUrl },
      maxSuccess: msg,
    }));
  })
);

router.get('/change-password-required', loadForcedChangeUser, (req, res) => {
  return renderWith(res, forcedView(req._profileRole), forcedLocals());
});

router.post('/change-password-required', loadForcedChangeUser, handler(async (req, res) => {
  const me = req.me;
  const role = req._profileRole;
  const view = forcedView(role);
  const newPassword = String(req.body.new_password || '');
  const confirmPassword = String(req.body.confirm_password || '');
  const renderErr = (err) => res.status(400).render(view, forcedLocals({ error: err }));
  if (!newPassword || !confirmPassword) return renderErr('Заполните оба поля.');
  if (newPassword !== confirmPassword) return renderErr('Пароли не совпадают.');
  const policyErrors = validatePassword(newPassword, { login: me.login });
  if (policyErrors.length > 0) return renderErr(policyErrors.join(' '));
  const same = await bcrypt.compare(newPassword, me.password_hash);
  if (same) return renderErr('Новый пароль должен отличаться от текущего.');
  const hash = await bcrypt.hash(newPassword, 10);
  const version = await applyNewPassword(role, me, hash);
  if (version != null) req.session.sessionVersion = version;
  req.session.mustChangePassword = false;
  await audit(req, `${role}.change_password`, role, me.id, { by: 'self', forced: true });
  return res.redirect(homeOf(role));
}));

module.exports = router;