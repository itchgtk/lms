/**
 * @file Профиль администратора.
 * @module routes/admin/account
 */
'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const router = express.Router();
const db = require('../../database');
const config = require('../../config');
const { checkAdmin } = require('../shared/authz');
const { handler, renderWith } = require('../shared/handlers');
const { validatePassword } = require('../../utils/security/password-policy');

const PROFILE_FIELDS = 'id, login AS name, full_name AS display_name, created_at';

router.get(
  '/admin/profile',
  checkAdmin,
  handler(async (req, res) => {
    const me = (await db.query(`SELECT ${PROFILE_FIELDS} FROM users WHERE id = $1 AND role = 'admin'`, [req.session.adminId])).rows[0];
    return renderWith(res, 'admin/account/profile', {
      title: 'Профиль администратора',
      me, error: null, success: null,
    });
  })
);

router.post(
  '/admin/profile/change-display-name',
  checkAdmin,
  handler(async (req, res) => {
    const me = (await db.query(`SELECT ${PROFILE_FIELDS} FROM users WHERE id = $1 AND role = 'admin'`, [req.session.adminId])).rows[0];
    const newDisplayName = String(req.body.display_name || '').trim().slice(0, 200);
    if (!newDisplayName) {
      return res.status(400).render('admin/account/profile', {
        title: 'Профиль администратора', me,
        error: 'Отображаемое имя не может быть пустым.', success: null,
      });
    }
    await db.query('UPDATE users SET first_name = $1 WHERE id = $2 AND role = \'admin\'', [newDisplayName, me.id]);
    req.session.adminName = newDisplayName;
    return renderWith(res, 'admin/account/profile', {
      title: 'Профиль администратора',
      me: { ...me, display_name: newDisplayName },
      error: null, success: 'Отображаемое имя изменено.',
    });
  })
);

router.post(
  '/admin/profile/change-name',
  checkAdmin,
  handler(async (req, res) => {
    const me = (await db.query(`SELECT ${PROFILE_FIELDS} FROM users WHERE id = $1 AND role = 'admin'`, [req.session.adminId])).rows[0];
    const newName = String(req.body.name || '').trim().slice(0, 200);
    if (!newName) {
      return res.status(400).render('admin/account/profile', {
        title: 'Профиль администратора', me,
        error: 'Логин не может быть пустым.', success: null,
      });
    }
    const exists = (await db.query('SELECT id FROM users WHERE lower(login) = lower($1) AND id <> $2 AND deleted_at IS NULL', [newName, me.id])).rows[0];
    if (exists) {
      return res.status(400).render('admin/account/profile', {
        title: 'Профиль администратора', me,
        error: 'Этот логин уже занят.', success: null,
      });
    }
    await db.query('UPDATE users SET login = $1 WHERE id = $2 AND role = \'admin\'', [newName, me.id]);
    req.session.adminName = me.display_name || newName;
    return renderWith(res, 'admin/account/profile', {
      title: 'Профиль администратора',
      me: { ...me, name: newName },
      error: null, success: 'Логин изменён.',
    });
  })
);

router.post(
  '/admin/profile/change-password',
  checkAdmin,
  handler(async (req, res) => {
    const row = (await db.query(`SELECT ${PROFILE_FIELDS}, password_hash FROM users WHERE id = $1 AND role = 'admin'`, [req.session.adminId])).rows[0];
    const { password_hash: passwordHash, ...me } = row;
    const oldPassword = String(req.body.old_password || '');
    const newPassword = String(req.body.new_password || '');
    if (!oldPassword || !newPassword) {
      return res.status(400).render('admin/account/profile', {
        title: 'Профиль администратора', me,
        error: 'Заполните все поля.', success: null,
      });
    }
    const policyErrors = validatePassword(newPassword, {
      level: config.ADMIN_PASSWORD_LEVEL,
      login: me.name,
    });
    if (policyErrors.length > 0) {
      return res.status(400).render('admin/account/profile', {
        title: 'Профиль администратора', me,
        error: policyErrors.join(' '), success: null,
      });
    }
    const valid = await bcrypt.compare(oldPassword, passwordHash);
    if (!valid) {
      return res.status(400).render('admin/account/profile', {
        title: 'Профиль администратора', me,
        error: 'Неверный текущий пароль.', success: null,
      });
    }
    const hash = await bcrypt.hash(newPassword, 10);
    const updated = (await db.query(
      'UPDATE users SET password_hash = $1, session_version = session_version + 1 WHERE id = $2 AND role = \'admin\' RETURNING session_version',
      [hash, me.id]
    )).rows[0];
    if (updated) req.session.sessionVersion = updated.session_version;
    return renderWith(res, 'admin/account/profile', {
      title: 'Профиль администратора', me,
      error: null, success: 'Пароль изменён. Остальные сессии завершены.',
    });
  })
);

module.exports = router;