/**
 * @file Валидация текущей сессии и загрузка данных пользователя.
 * @module middleware/load-current-user
 */
'use strict';
const db = require('../database');

function destroyAndRedirect(req, res, to) {
  req.session.adminId = undefined;
  req.session.teacherId = undefined;
  req.session.yandexAuthId = undefined;
  req.session.studentId = undefined;
  return res.redirect(to);
}

module.exports = async function loadCurrentUser(req, res, next) {
  if (req.session?.adminId) {
    const a = (await db.query("SELECT id, full_name AS display_name, session_version FROM users WHERE id=$1 AND role='admin' AND deleted_at IS NULL", [req.session.adminId])).rows[0];
    if (!a || a.session_version !== req.session.sessionVersion) {
      return destroyAndRedirect(req, res, '/admin/login');
    }
    req.session.adminName = a.display_name || 'Администратор';
    req.session.touch();
    return next();
  }

  if (req.session?.teacherId) {
    const t = (await db.query("SELECT u.id,u.status,u.deleted_at,u.session_version,u.must_change_password::integer AS must_change_password FROM users u JOIN teachers t ON t.user_id=u.id WHERE u.id=$1 AND u.role='teacher'", [req.session.teacherId])).rows[0];
    if (!t
        || t.deleted_at
        || t.status !== 'active'
        || t.session_version !== req.session.sessionVersion) {
      return destroyAndRedirect(req, res, '/login');
    }
    req.currentTeacher = t;
    req.session.touch();
    return next();
  }

  if (req.session?.studentId) {
    const s = (await db.query(`
      SELECT u.id,u.status AS account_status,u.deleted_at,s.application_status,s.approved_at,s.rejection_reason,u.session_version,u.must_change_password::integer AS must_change_password,s.group_id,g.status AS group_status,g.deleted_at AS group_deleted_at
      FROM users u JOIN students s ON s.user_id=u.id
      LEFT JOIN groups g ON g.id=s.group_id
      WHERE u.id=$1 AND u.role='student'
    `, [req.session.studentId])).rows[0];

    const shouldDrop = !s
      || s.deleted_at
      || s.account_status !== 'active'
      || s.application_status === 'rejected'
      || s.group_deleted_at
      || s.session_version !== req.session.sessionVersion;

    if (shouldDrop) {
      return destroyAndRedirect(req, res, '/login');
    }
    req.currentStudent = s;
    req.session.touch();
    return next();
  }

  return next();
};