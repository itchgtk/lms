/**
 * @file Выход из системы.
 * @module routes/auth/logout
 */
'use strict';
const express = require('express');
const router = express.Router();

// Имя cookie сессии (middleware/session-store + app.js).
const SESSION_COOKIE = 'workstud.sid';

/** Уничтожает сессию, снимает cookie и уводит на страницу входа. */
function destroyAndRedirect(req, res, to) {
  if (!req.session) return res.redirect(to);
  return req.session.destroy((err) => {
    if (err) console.error('[logout] session.destroy:', err.message);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    return res.redirect(to);
  });
}

router.post('/logout', (req, res) => destroyAndRedirect(req, res, '/login'));

router.post('/admin/logout', (req, res) => destroyAndRedirect(req, res, '/admin/login'));

module.exports = router;