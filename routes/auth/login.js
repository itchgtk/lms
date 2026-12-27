/**
 * @file Вход в систему.
 * @module routes/auth/login
 */
'use strict';
const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const db = require('../../database');
const { rateLimitLogin, recordFailure, recordSuccess } = require('../../middleware/rateLimit');
const {
  normalizeStudentLogin, normalizeTeacherLogin,
} = require('../../utils/security/login-validation');
const { audit } = require('../../utils/system/audit');
const { cacheAllSessionData } = require('../../utils/system/session-counters');
const {
  loadGroups, renderLogin, regenerateSession, saveSession,
} = require('./index');

/* ═══════════════════════════════════════════════════════════
   POST /login/student
   ═══════════════════════════════════════════════════════════ */
router.post(
  '/login/student',
  async (req, res, next) => { req.groups = await loadGroups(); next(); },
  rateLimitLogin('auth/login', 'student'),
  async (req, res) => {
    const login = normalizeStudentLogin(req.body.login);
    const password = String(req.body.password || '');
    const form = { login };
    if (!login || !password) {
      return renderLogin(res, req, {
        error: 'Заполните все поля.', tab: 'student', form, status: 400,
      });
    }
    const student = (await db.query(
      `SELECT u.id,u.full_name AS name,u.password_hash,u.session_version,u.must_change_password::integer AS must_change_password,u.status AS account_status,
            s.application_status,s.approved_at,s.rejection_reason,g.deleted_at AS group_deleted_at,s.group_id
       FROM users u JOIN students s ON s.user_id=u.id
       LEFT JOIN groups g ON g.id=s.group_id
       WHERE u.role='student' AND lower(u.login)=lower($1) AND u.deleted_at IS NULL`,
      [login]
    )).rows[0];

    if (!student) {
      await recordFailure('student', req);
      await audit(req, 'auth.login.failed', 'student', null, { login, reason: 'not_found' });
      return renderLogin(res, req, {
        error: 'Неверный логин или пароль.', tab: 'student', form, status: 401,
      });
    }
    if (student.application_status === 'rejected') {
      await recordFailure('student', req);
      await audit(req, 'auth.login.failed', 'student', student.id, {
        login, reason: 'rejected', rejection_reason: student.rejection_reason,
      });
      return renderLogin(res, req, {
        error: 'Неверный логин или пароль.', tab: 'student', form, status: 401,
      });
    }
    if (student.account_status !== 'active') {
      await recordFailure('student', req);
      await audit(req, 'auth.login.failed', 'student', student.id, {
        login, reason: 'account_inactive',
      });
      return renderLogin(res, req, {
        error: 'Неверный логин или пароль.', tab: 'student', form, status: 401,
      });
    }
    if (student.group_deleted_at) {
      await recordFailure('student', req);
      await audit(req, 'auth.login.failed', 'student', student.id, { login, reason: 'group_deleted' });
      return renderLogin(res, req, {
        error: 'Неверный логин или пароль.', tab: 'student', form, status: 401,
      });
    }
    const valid = await bcrypt.compare(password, student.password_hash);
    if (!valid) {
      await recordFailure('student', req);
      await audit(req, 'auth.login.failed', 'student', student.id, { login, reason: 'wrong_password' });
      return renderLogin(res, req, {
        error: 'Неверный логин или пароль.', tab: 'student', form, status: 401,
      });
    }

    await recordSuccess('student', req);
    await regenerateSession(req);
    req.session.studentId = student.id;
    req.session.studentName = student.name;
    req.session.sessionVersion = student.session_version;
    req.session.mustChangePassword = student.must_change_password === 1;
    // Кэшируем данные ДО save, чтобы они сохранились в сессию.
    await cacheAllSessionData(req.session);
    await saveSession(req);
    await audit(req, 'auth.login', 'student', student.id, { login });
    if (!student.approved_at) return res.redirect('/pending-approval');
    return res.redirect(
      req.session.mustChangePassword ? '/change-password-required' : '/my-teachers'
    );
  }
);

/* ═══════════════════════════════════════════════════════════
   POST /login/teacher
   ═══════════════════════════════════════════════════════════ */
router.post(
  '/login/teacher',
  rateLimitLogin('auth/login', 'teacher'),
  async (req, res) => {
    const login = normalizeTeacherLogin(req.body.login);
    const password = String(req.body.password || '');
    const form = { login };
    if (!login || !password) {
      return renderLogin(res, req, {
        error: 'Заполните все поля.', tab: 'teacher', form, status: 400,
      });
    }
    const teacher = (await db.query(
      `SELECT u.id,u.full_name AS name,u.password_hash,u.session_version,u.must_change_password::integer AS must_change_password
       FROM users u JOIN teachers t ON t.user_id=u.id
       WHERE u.role='teacher' AND lower(u.login)=lower($1) AND u.status='active' AND u.deleted_at IS NULL`,
      [login]
    )).rows[0];
    if (!teacher) {
      await recordFailure('teacher', req);
      await audit(req, 'auth.login.failed', 'teacher', null, { login, reason: 'not_found' });
      return renderLogin(res, req, {
        error: 'Неверный логин или пароль.', tab: 'teacher', form, status: 401,
      });
    }
    const valid = await bcrypt.compare(password, teacher.password_hash);
    if (!valid) {
      await recordFailure('teacher', req);
      await audit(req, 'auth.login.failed', 'teacher', teacher.id, { login, reason: 'wrong_password' });
      return renderLogin(res, req, {
        error: 'Неверный логин или пароль.', tab: 'teacher', form, status: 401,
      });
    }

    await recordSuccess('teacher', req);
    await regenerateSession(req);
    req.session.teacherId = teacher.id;
    req.session.teacherName = teacher.name;
    req.session.sessionVersion = teacher.session_version;
    await cacheAllSessionData(req.session);
    await saveSession(req);
    await audit(req, 'auth.login', 'teacher', teacher.id, { login });
    return res.redirect(teacher.must_change_password ? '/change-password-required' : '/my-groups');
  }
);

/* ═══════════════════════════════════════════════════════════
   POST /admin/login
   ═══════════════════════════════════════════════════════════ */
router.post(
  '/admin/login',
  rateLimitLogin('admin/account/login', 'admin'),
  async (req, res) => {
    const name = String(req.body.name || '').trim().slice(0, 200);
    const password = String(req.body.password || '');
    if (!name || !password) {
      return res.status(400).render('admin/account/login', {
        title: 'Вход для администратора',
        error: 'Заполните все поля.',
        form: { name },
      });
    }
    const admin = (await db.query(
      "SELECT id,login AS name,full_name AS display_name,password_hash,session_version FROM users WHERE role='admin' AND lower(login)=lower($1) AND deleted_at IS NULL",
      [name]
    )).rows[0];
    if (!admin) {
      await recordFailure('admin', req);
      await audit(req, 'auth.login.failed', 'admin', null, { name, reason: 'not_found' });
      return res.status(401).render('admin/account/login', {
        title: 'Вход для администратора',
        error: 'Неверный логин или пароль.',
        form: { name },
      });
    }
    const valid = await bcrypt.compare(password, admin.password_hash);
    if (!valid) {
      await recordFailure('admin', req);
      await audit(req, 'auth.login.failed', 'admin', admin.id, { name, reason: 'wrong_password' });
      return res.status(401).render('admin/account/login', {
        title: 'Вход для администратора',
        error: 'Неверный логин или пароль.',
        form: { name },
      });
    }

    await recordSuccess('admin', req);
    await regenerateSession(req);
    req.session.adminId = admin.id;
    req.session.adminName = admin.display_name || admin.name;
    req.session.sessionVersion = admin.session_version;
    await cacheAllSessionData(req.session);
    await saveSession(req);
    await audit(req, 'auth.login', 'admin', admin.id, { name });
    return res.redirect('/admin');
  }
);

module.exports = router;