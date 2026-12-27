/**
 * @file Регистрация студента.
 * Режим определяется настройкой REGISTRATION_NEEDS_APPROVAL:
 *   true  → открытая регистрация (заявка → pending → одобрение преподавателем)
 *   false → только по коду активации (pre_registered → активация → active)
 * @module routes/auth/register
 */
'use strict';
const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const db = require('../../database');
const { rateLimitLogin, recordFailure, recordSuccess } = require('../../middleware/rateLimit');
const { normalizeStudentLogin, validateStudentLogin } = require('../../utils/security/login-validation');
const { composeName } = require('../../utils/data/names');
const { validatePassword } = require('../../utils/security/password-policy');
const {
  loadGroups, renderLogin, regenerateSession, saveSession,
} = require('./index');
const config = require('../../config');
const { cacheAllSessionData } = require('../../utils/system/session-counters');

/* ═══════════════════════════════════════════════════════════
   POST /register/student
   ═══════════════════════════════════════════════════════════ */
router.post(
  '/register/student',
  async (req, res, next) => { req.groups = await loadGroups(); next(); },
  (req, res, next) => {
    if (!config.REGISTRATION_ENABLED) {
      return res.status(403).render('common/error', {
        title: 'Регистрация закрыта',
        message: 'Регистрация закрыта. Обратитесь к администратору.',
      });
    }
    next();
  },
  rateLimitLogin('auth/login', 'register_student'),
  async (req, res) => {
    const login = normalizeStudentLogin(req.body.login);
    const last_name = String(req.body.last_name || '').trim().slice(0, 100);
    const first_name = String(req.body.first_name || '').trim().slice(0, 100);
    const middle_name = String(req.body.middle_name || '').trim().slice(0, 100);
    const name = composeName(last_name, first_name, middle_name);
    const rawGroupId = Number(req.body.group_id);
    const groupId = Number.isSafeInteger(rawGroupId) && rawGroupId > 0 ? rawGroupId : null;
    const password = String(req.body.password || '');
    const activationCode = String(req.body.activation_code || '').trim();
    const form = {
      login, last_name, first_name, middle_name,
      group_id: req.body.group_id, activation_code: req.body.activation_code,
    };
    const fail = async (error, status = 400) => {
      await recordFailure('register_student', req);
      return renderLogin(res, req, { error, mode: 'register', tab: 'student', form, status });
    };

    const loginErr = validateStudentLogin(login);
    if (loginErr) return fail(loginErr);
    if (!last_name || !first_name || !password || !groupId) {
      return fail('Заполните обязательные поля.');
    }
    const policyErrors = validatePassword(password, { login });
    if (policyErrors.length > 0) return fail(policyErrors.join(' '));

    const group = (await db.query(
      "SELECT id FROM groups WHERE id = $1 AND status = 'active' AND deleted_at IS NULL",
      [groupId]
    )).rows[0];
    if (!group) return fail('Выберите группу.');

    if ((await db.query(
      "SELECT id FROM users WHERE lower(login) = lower($1) AND deleted_at IS NULL", [login]
    )).rows[0]) {
      return fail('Этот логин уже занят. Укажите другой.');
    }

    // Поиск pre-registered студента по ФИО + группа
    const preReg = (await db.query(
      `SELECT u.id, u.full_name AS name, s.application_status, sp.activation_code_hash,
              sp.activation_attempts, sp.activation_locked_until
       FROM users u
       JOIN students s ON s.user_id = u.id
       JOIN student_profiles sp ON sp.student_id = s.user_id
       WHERE u.full_name = $1 AND s.group_id = $2
         AND s.application_status = 'pre_registered' AND u.deleted_at IS NULL
       ORDER BY s.created_at DESC LIMIT 1`,
      [name, groupId]
    )).rows[0];

    let studentId;
    const needsApproval = config.REGISTRATION_NEEDS_APPROVAL;

    if (needsApproval) {
      // ── Открытая регистрация → pending → ждёт одобрения ──
      const hash = await bcrypt.hash(password, 10);
      try {
        studentId = await db.transaction(async (client) => {
          const user = await client.query(
            `INSERT INTO users (role, login, password_hash, last_name, first_name, middle_name, status)
             VALUES ('student', $1, $2, $3, $4, $5, 'active') RETURNING id`,
            [login, hash, last_name, first_name, middle_name]
          );
          const id = Number(user.rows[0].id);
          await client.query(
            "INSERT INTO students (user_id, application_status, group_id) VALUES ($1, 'pending', $2)", [id, groupId]
          );
          return id;
        });
      } catch (e) {
        if (e.code === '23505') return fail('Этот логин уже занят. Укажите другой.');
        throw e;
      }
      await recordSuccess('register_student', req);
      return renderLogin(res, req, {
        mode: 'register', tab: 'student', form,
        success: 'Заявка отправлена. После одобрения преподавателем вы сможете войти.',
      });
    }

    // ── Регистрация по коду активации (pre_registered) ──
    if (!preReg) {
      return fail('Указанные данные не совпадают с записями в базе. Проверьте правильность ФИО и группы, либо обратитесь к преподавателю за кодом активации.');
    }
    const lockedUntil = preReg.activation_locked_until
      ? new Date(preReg.activation_locked_until).getTime() : 0;
    if (lockedUntil > Date.now()) {
      return fail('Account locked. Contact your teacher.', 403);
    }
    if (!preReg.activation_code_hash) {
      return fail('Код активации не установлен. Обратитесь к преподавателю.');
    }
    const validCode = await bcrypt.compare(activationCode, preReg.activation_code_hash);
    if (!validCode) {
      await recordFailure('register_student', req);
      const attempt = await db.query(
        `UPDATE student_profiles SET activation_attempts = activation_attempts + 1,
             activation_locked_until = CASE WHEN activation_attempts + 1 >= 3
               THEN CURRENT_TIMESTAMP + INTERVAL '30 minutes' ELSE NULL END
         WHERE student_id = $1 RETURNING activation_attempts`, [preReg.id]
      );
      const left = Math.max(0, 3 - Number(attempt.rows[0]?.activation_attempts || 0));
      return renderLogin(res, req, {
        error: left ? `Incorrect activation code. Attempts remaining: ${left}.`
          : 'Too many attempts. The account is locked for 30 minutes.',
        mode: 'register', tab: 'student', form, status: 400,
      });
    }

    const hash = await bcrypt.hash(password, 10);
    try {
      await db.transaction(async (client) => {
        await client.query(
          `UPDATE users SET login = $1, password_hash = $2, status = 'active'
           WHERE id = $3 AND role = 'student'`, [login, hash, preReg.id]
        );
        await client.query(
          `UPDATE students SET application_status = 'approved', approved_at = CURRENT_TIMESTAMP,
             rejection_reason = NULL WHERE user_id = $1`, [preReg.id]
        );
        await client.query(
          `UPDATE student_profiles SET activation_code_hash = NULL, activation_attempts = 0,
             activation_locked_until = NULL WHERE student_id = $1`, [preReg.id]
        );
      });
    } catch (e) {
      if (e.code === '23505') return fail('This login is already taken. Choose another.');
      throw e;
    }
    studentId = preReg.id;
    await db.query('UPDATE users SET session_version = session_version + 1 WHERE id = $1', [studentId]);

    const created = (await db.query(
      'SELECT session_version FROM users WHERE id = $1', [studentId]
    )).rows[0];

    await recordSuccess('register_student', req);
    await regenerateSession(req);
    req.session.studentId = studentId;
    req.session.studentName = name;
    req.session.sessionVersion = created?.session_version ?? 1;
    req.session.mustChangePassword = false;
    await cacheAllSessionData(req.session);
    await saveSession(req);
    return res.redirect('/');
  }
);

module.exports = router;