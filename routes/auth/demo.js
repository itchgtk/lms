/**
 * @file Демо-вход (только для DEMO_MODE).
 * @module routes/auth/demo
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const config = require('../../config');
const { audit } = require('../../utils/system/audit');
const { findDemoUser } = require('../../config/demo-users');
const { cacheAllSessionData } = require('../../utils/system/session-counters');
const { regenerateSession, saveSession } = require('./index');

/* ═══════════════════════════════════════════════════════════
   ДЕМО-ВХОД
   Работает только при config.DEMO_MODE (в production выключен).
   ═══════════════════════════════════════════════════════════ */
function requireDemoMode(fallback = '/login') {
  return (req, res, next) => (config.DEMO_MODE ? next() : res.redirect(fallback));
}

async function demoLoginStudent(req, res, login) {
  // Логин обязан быть в справочнике демо-пользователей.
  if (!findDemoUser('student', login)) return res.redirect('/login');
  const student = (await db.query(
    `SELECT u.id,u.full_name AS name,u.session_version,u.must_change_password::integer AS must_change_password,
            s.application_status,g.deleted_at AS group_deleted_at,s.group_id
     FROM users u JOIN students s ON s.user_id=u.id
     LEFT JOIN groups g ON g.id=s.group_id
     WHERE u.role='student' AND lower(u.login)=lower($1) AND u.deleted_at IS NULL
       AND u.status='active' AND s.application_status='approved'`,
    [login]
  )).rows[0];
  if (!student || student.group_deleted_at) return res.redirect('/login');

  await regenerateSession(req);
  req.session.studentId = student.id;
  req.session.studentName = student.name;
  req.session.sessionVersion = student.session_version;
  // Флаг берём из БД: демо-вход не должен обходить принудительную смену пароля.
  req.session.mustChangePassword = student.must_change_password === 1;
  await cacheAllSessionData(req.session);
  await saveSession(req);
  await audit(req, 'auth.login', 'student', student.id, { login, demo: true });
  return res.redirect(
    req.session.mustChangePassword ? '/change-password-required' : '/my-teachers'
  );
}

async function demoLoginTeacher(req, res, login) {
  if (!findDemoUser('teacher', login)) return res.redirect('/login');
  const teacher = (await db.query(
    `SELECT u.id,u.full_name AS name,u.session_version,u.must_change_password::integer AS must_change_password
     FROM users u JOIN teachers t ON t.user_id=u.id
     WHERE u.role='teacher' AND lower(u.login)=lower($1) AND u.status='active' AND u.deleted_at IS NULL`,
    [login]
  )).rows[0];
  if (!teacher) return res.redirect('/login');

  await regenerateSession(req);
  req.session.teacherId = teacher.id;
  req.session.teacherName = teacher.name;
  req.session.sessionVersion = teacher.session_version;
  await cacheAllSessionData(req.session);
  await saveSession(req);
  await audit(req, 'auth.login', 'teacher', teacher.id, { login, demo: true });
  return res.redirect(teacher.must_change_password ? '/change-password-required' : '/my-groups');
}

router.post(
  '/demo/login/teacher/:login',
  requireDemoMode(),
  async (req, res) => demoLoginTeacher(req, res, String(req.params.login || '').trim())
);

router.post(
  '/demo/login/student/:login',
  requireDemoMode(),
  async (req, res) => demoLoginStudent(req, res, String(req.params.login || '').trim())
);

router.post(
  '/demo/login-student',
  requireDemoMode(),
  async (req, res) => demoLoginStudent(req, res, config.DEMO_STUDENT.login)
);

router.post(
  '/demo/login-teacher',
  requireDemoMode(),
  async (req, res) => demoLoginTeacher(req, res, config.DEMO_TEACHER.login)
);

router.post(
  '/demo/login-admin',
  requireDemoMode('/admin/login'),
  async (req, res) => {
    const admin = (await db.query(
      "SELECT id,login AS name,full_name AS display_name,session_version FROM users WHERE role='admin' AND deleted_at IS NULL ORDER BY id LIMIT 1"
    )).rows[0];
    if (!admin) return res.redirect('/admin/login');

    await regenerateSession(req);
    req.session.adminId = admin.id;
    req.session.adminName = admin.display_name || admin.name;
    req.session.sessionVersion = admin.session_version;
    await cacheAllSessionData(req.session);
    await saveSession(req);
    await audit(req, 'auth.login', 'admin', admin.id, { demo: true });
    return res.redirect('/admin');
  }
);

module.exports = router;