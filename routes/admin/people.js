/**
 * @file Управление людьми: преподаватели, студенты, заявки.
 * @module routes/admin/people
 */
'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const router = express.Router();
const db = require('../../database');
const config = require('../../config');
const { checkAdmin } = require('../shared/authz');
const {
  handler, renderWith, parseIdOr404, notFound, audit,
  redirectWith, appendQuery,
} = require('../shared/handlers');
const { pickStr, pickInt } = require('../shared/form');
const { normalizeSort, paginate } = require('../shared/lists');
const { composeName } = require('../../utils/data/names');
const { randomNumericPassword, MIN_LENGTH } = require('../../utils/security/password-policy');
const { safeRedirect } = require('../../utils/helpers');
const {
  validateTeacherLogin, normalizeTeacherLogin,
  validateStudentLoginAuto, normalizeStudentLoginAuto,
  validateStudentLoginByType, normalizeStudentLoginByType,
} = require('../../utils/security/login-validation');
const { generateActivationCode } = require('../../utils/security/activation');

const PAGE_SIZE = 100;
const PASSWORD_DIGITS = 8;

/** Загрузка активных групп для селектов. */
async function loadGroups() {
  return (await db.query(
    "SELECT id, name FROM groups WHERE status = 'active' AND deleted_at IS NULL ORDER BY name LIMIT 500"
  )).rows;
}

function defaultLoginType() {
  return config.STUDENT_LOGIN_TYPE === 'email' ? 'email' : 'student_id';
}

function normalizeStatusFilter(v, allowed) {
  return allowed.includes(v) ? v : 'active';
}

/* ═══════════════════════════════════════════════════════════
   ПРЕПОДАВАТЕЛИ
   ═══════════════════════════════════════════════════════════ */
router.get(
  '/admin/teachers',
  checkAdmin,
  handler(async (req, res) => {
    const q = pickStr(req.query.q, 100);
    const status = normalizeStatusFilter(req.query.status, ['active', 'finished', 'all']);
    const hasGroups = ['none', 'yes'].includes(req.query.has_groups) ? req.query.has_groups : '';
    const sort = normalizeSort(req.query.sort, ['name_asc', 'name_desc', 'date_desc', 'date_asc']);
    let where = " WHERE t.role = 'teacher' AND t.deleted_at IS NULL";
    const params = [];
    if (status === 'active') where += " AND t.status = 'active'";
    else if (status === 'finished') where += " AND t.status = 'finished'";
    if (q) {
      const n = params.length + 1;
      where += ` AND (t.full_name ILIKE $${n} OR t.login ILIKE $${n})`;
      params.push(`%${q}%`);
    }
    if (hasGroups === 'none') where += ' AND NOT EXISTS (SELECT 1 FROM teacher_groups WHERE teacher_id = t.id)';
    else if (hasGroups === 'yes') where += ' AND EXISTS (SELECT 1 FROM teacher_groups WHERE teacher_id = t.id)';
    const orderBy = sort === 'name_desc' ? 't.full_name DESC'
      : sort === 'date_desc' ? 't.created_at DESC'
      : sort === 'date_asc' ? 't.created_at ASC'
      : 't.full_name ASC';
    const total = Number((await db.query(`SELECT COUNT(*) AS c FROM users t JOIN teachers tp ON tp.user_id = t.id ${where}`, params)).rows[0].c);
    const pg = paginate(req.query.page, total, PAGE_SIZE);
    const teachers = (await db.query(
      `SELECT t.*, t.full_name AS name, tp.max_url,
              (SELECT COUNT(DISTINCT group_id) FROM teacher_groups WHERE teacher_id = t.id) AS groups_count,
              (SELECT COUNT(*) FROM submissions sub
               WHERE sub.teacher_id = t.id AND sub.deleted_at IS NULL) AS works_count
       FROM users t JOIN teachers tp ON tp.user_id = t.id
       ${where}
       ORDER BY (t.status = 'active') DESC, ${orderBy}
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pg.limit, pg.offset]
    )).rows;
    const c = (await db.query(
      `SELECT COUNT(*) FILTER (WHERE status = 'active') AS active,
              COUNT(*) FILTER (WHERE status = 'finished') AS finished
       FROM users WHERE role = 'teacher' AND deleted_at IS NULL`
    )).rows[0];
    const counts = { active: Number(c.active), finished: Number(c.finished) };
    const createdTeacher = req.session.flashCreatedTeacher || null;
    if (createdTeacher) delete req.session.flashCreatedTeacher;
    return renderWith(res, 'admin/people/teachers', {
      title: 'Преподаватели',
      teachers, q, status, hasGroups, sort, counts,
      minPasswordLen: MIN_LENGTH,
      error: null,
      createdTeacher,
      deletedDone: req.query.deleted === '1',
      page: pg.page, pages: pg.pages, total, PAGE_SIZE,
    });
  })
);

router.post(
  '/admin/teachers',
  checkAdmin,
  handler(async (req, res) => {
    const login = normalizeTeacherLogin(pickStr(req.body.login, 200));
    const last_name = pickStr(req.body.last_name, 100);
    const first_name = pickStr(req.body.first_name, 100);
    const middle_name = pickStr(req.body.middle_name, 100);
    const name = composeName(last_name, first_name, middle_name);
    const loginErr = validateTeacherLogin(login);
    if (loginErr) return res.status(400).render('common/error', { title: 'Ошибка', message: loginErr });
    if (!last_name) return res.status(400).render('common/error', { title: 'Ошибка', message: 'Укажите фамилию.' });
    if (!first_name) return res.status(400).render('common/error', { title: 'Ошибка', message: 'Укажите имя.' });
    if ((await db.query("SELECT id FROM users WHERE lower(login) = lower($1) AND deleted_at IS NULL", [login])).rows[0]) {
      return res.status(400).render('common/error', {
        title: 'Ошибка', message: 'Преподаватель с таким email уже существует.',
      });
    }
    const password = randomNumericPassword(PASSWORD_DIGITS);
    const hash = await bcrypt.hash(password, 10);
    const newId = await db.transaction(async (client) => {
      const created = await client.query(
        `INSERT INTO users (role, login, password_hash, last_name, first_name, middle_name, must_change_password, status)
         VALUES ('teacher', $1, $2, $3, $4, $5, true, 'active') RETURNING id`,
        [login, hash, last_name, first_name, middle_name]
      );
      const userId = Number(created.rows[0].id);
      await client.query('INSERT INTO teachers (user_id) VALUES ($1)', [userId]);
      return userId;
    });
    await audit(req, 'teacher.create', 'teacher', newId, { login, must_change_password: 1 });
    req.session.flashCreatedTeacher = { name, login, password, digits: PASSWORD_DIGITS };
    return req.session.save((err) => {
      if (err) console.error('[admin/teachers] session.save:', err.message);
      return res.redirect('/admin/teachers');
    });
  })
);

router.post(
  '/admin/teachers/:id/change-name',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const last_name = pickStr(req.body.last_name, 100);
    const first_name = pickStr(req.body.first_name, 100);
    const middle_name = pickStr(req.body.middle_name, 100);
    const redirectTo = safeRedirect(req.body.redirect, '/admin/teachers');
    if (!last_name) return res.status(400).render('common/error', { title: 'Ошибка', message: 'Фамилия не может быть пустой.' });
    if (!first_name) return res.status(400).render('common/error', { title: 'Ошибка', message: 'Имя не может быть пустым.' });
    const name = composeName(last_name, first_name, middle_name);
    const result = await db.query(
      `UPDATE users SET last_name = $1, first_name = $2, middle_name = $3
       WHERE id = $4 AND role = 'teacher' AND deleted_at IS NULL`,
      [last_name, first_name, middle_name, id]
    );
    if (result.rowCount === 0) return notFound(res, 'Преподаватель не найден.');
    await audit(req, 'teacher.change_name', 'teacher', id, { name });
    return res.redirect(redirectTo);
  })
);

router.post(
  '/admin/teachers/:id/change-login',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const login = normalizeTeacherLogin(pickStr(req.body.login, 200));
    const redirectTo = safeRedirect(req.body.redirect, '/admin/teachers');
    const loginErr = validateTeacherLogin(login);
    if (loginErr) return res.status(400).render('common/error', { title: 'Ошибка', message: loginErr });
    const other = (await db.query(
      "SELECT id FROM users WHERE lower(login) = lower($1) AND id <> $2 AND role = 'teacher' AND deleted_at IS NULL",
      [login, id]
    )).rows[0];
    if (other) return res.status(400).render('common/error', { title: 'Ошибка', message: 'Этот email уже занят.' });
    await db.query('UPDATE users SET login = $1, session_version = session_version + 1 WHERE id = $2 AND role = \'teacher\' AND deleted_at IS NULL', [login, id]);
    await audit(req, 'teacher.change_login', 'teacher', id, { login });
    return res.redirect(redirectTo);
  })
);

router.post(
  '/admin/teachers/:id/reset-password',
  checkAdmin,
  handler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({ ok: false, error: 'bad_id', message: 'Некорректный id.' });
    }
    const teacher = (await db.query(
      "SELECT id, full_name AS name FROM users WHERE id = $1 AND role = 'teacher' AND deleted_at IS NULL", [id]
    )).rows[0];
    if (!teacher) {
      return res.status(404).json({ ok: false, error: 'not_found', message: 'Преподаватель не найден.' });
    }
    const password = randomNumericPassword(PASSWORD_DIGITS);
    const hash = await bcrypt.hash(password, 10);
    await db.query("UPDATE users SET password_hash = $1, must_change_password = true, session_version = session_version + 1 WHERE id = $2 AND role = 'teacher'", [hash, id]);
    await audit(req, 'teacher.reset_password', 'teacher', id, { by: 'admin' });
    return res.json({ ok: true, userName: teacher.name, password, passwordDigits: PASSWORD_DIGITS });
  })
);

router.post(
  '/admin/teachers/:id/toggle-status',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const t = (await db.query("SELECT status FROM users WHERE id = $1 AND role = 'teacher' AND deleted_at IS NULL", [id])).rows[0];
    if (!t) return res.redirect('/admin/teachers');
    const next = t.status === 'active' ? 'finished' : 'active';
    await db.query('UPDATE users SET status = $1, session_version = session_version + 1 WHERE id = $2 AND role = \'teacher\' AND deleted_at IS NULL', [next, id]);
    await audit(req, next === 'finished' ? 'teacher.archive' : 'teacher.activate',
      'teacher', id, { status: next });
    return res.redirect(safeRedirect(req.body.redirect, '/admin/teachers'));
  })
);

router.post(
  '/admin/teachers/:id/delete',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const redirectTo = safeRedirect(req.body.redirect, '/admin/teachers');
    const teacher = (await db.query(
      "SELECT id, full_name AS name, login FROM users WHERE id = $1 AND role = 'teacher' AND deleted_at IS NULL", [id]
    )).rows[0];
    if (!teacher) return res.redirect(redirectTo);
    await db.query("UPDATE users SET deleted_at = CURRENT_TIMESTAMP, session_version = session_version + 1 WHERE id = $1 AND role = 'teacher' AND deleted_at IS NULL", [id]);
    await audit(req, 'teacher.delete', 'teacher', id, {
      name: teacher.name, login: teacher.login, by: 'admin', mode: 'soft',
    });
    return res.redirect(appendQuery(redirectTo, { deleted: 1 }));
  })
);

/* ═══════════════════════════════════════════════════════════
   СТУДЕНТЫ
   ═══════════════════════════════════════════════════════════ */
router.get(
  '/admin/students',
  checkAdmin,
  handler(async (req, res) => {
    let groupId = null;
    if (req.query.group) {
      const n = pickInt(req.query.group);
      if (!n) return notFound(res, 'Группа не найдена.');
      groupId = n;
    }
    const q = pickStr(req.query.q, 100);
    const status = normalizeStatusFilter(req.query.status, ['active', 'finished', 'pending', 'all']);
    const hasWorks = ['none', 'yes'].includes(req.query.has_works) ? req.query.has_works : '';
    const sort = normalizeSort(req.query.sort, ['name_asc', 'name_desc', 'date_desc', 'date_asc']);
    let where = " WHERE s.role = 'student' AND s.deleted_at IS NULL";
    const params = [];
    if (groupId) { where += ` AND sm.group_id = $${params.length + 1}`; params.push(groupId); }
    if (q) {
      const n = params.length + 1;
      where += ` AND (s.full_name ILIKE $${n} OR s.login ILIKE $${n})`;
      params.push(`%${q}%`);
    }
    if (status === 'active') where += " AND s.status = 'active' AND st.application_status = 'approved'";
    else if (status === 'finished') where += " AND s.status = 'finished'";
    else if (status === 'pending') where += " AND st.application_status IN ('pre_registered', 'pending')";
    if (hasWorks === 'none') {
      where += ' AND NOT EXISTS (SELECT 1 FROM submissions sub WHERE sub.student_id = s.id AND sub.deleted_at IS NULL)';
    } else if (hasWorks === 'yes') {
      where += ' AND EXISTS (SELECT 1 FROM submissions sub WHERE sub.student_id = s.id AND sub.deleted_at IS NULL)';
    }
    const orderBy = sort === 'name_desc' ? 's.full_name DESC'
      : sort === 'date_desc' ? 's.created_at DESC'
      : sort === 'date_asc' ? 's.created_at ASC'
      : 's.full_name ASC';
    const studentFrom = 'FROM users s JOIN students st ON st.user_id = s.id LEFT JOIN groups g ON g.id = s.group_id';
    const total = Number((await db.query(
      `SELECT COUNT(*) AS c ${studentFrom} ${where}`, params
    )).rows[0].c);
    const pg = paginate(req.query.page, total, PAGE_SIZE);
    const students = (await db.query(
      `SELECT s.id, s.login, s.last_name, s.first_name, s.middle_name, s.full_name AS name,
              s.created_at, s.status AS account_status, st.application_status,
              CASE WHEN st.application_status IN ('pre_registered', 'pending') THEN st.application_status ELSE s.status END AS status,
              st.approved_at, st.rejection_reason, s.group_id, g.name AS group_name,
              (SELECT COUNT(*) FROM submissions sub WHERE sub.student_id = s.id AND sub.deleted_at IS NULL) AS works_count
       ${studentFrom}
       ${where}
       ORDER BY g.name, ${orderBy}
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, pg.limit, pg.offset]
    )).rows;
    const c = (await db.query(
      `SELECT COUNT(*) FILTER (WHERE u.status = 'active' AND st.application_status = 'approved') AS active,
              COUNT(*) FILTER (WHERE u.status = 'finished') AS finished,
              COUNT(*) FILTER (WHERE st.application_status IN ('pre_registered', 'pending')) AS pending
       FROM users u JOIN students st ON st.user_id = u.id WHERE u.deleted_at IS NULL`
    )).rows[0];
    const counts = { active: Number(c.active), finished: Number(c.finished), pending: Number(c.pending) };
    const createdStudent = req.session.flashCreatedStudent || null;
    if (createdStudent) delete req.session.flashCreatedStudent;
    return renderWith(res, 'admin/people/students', {
      title: 'Студенты',
      students,
      groups: await loadGroups(),
      selectedGroup: groupId ? String(groupId) : '',
      q, status, hasWorks, sort, counts,
      studentLoginType: config.STUDENT_LOGIN_TYPE,
      error: null,
      createdStudent,
      deletedDone: req.query.deleted === '1',
      page: pg.page, pages: pg.pages, total, PAGE_SIZE,
    });
  })
);

router.get(
  '/admin/students/new',
  checkAdmin,
  handler(async (req, res) => {
    return renderWith(res, 'admin/people/student-form', {
      title: 'Новый студент',
      mode: 'create',
      groups: await loadGroups(),
      form: { login: '', last_name: '', first_name: '', middle_name: '', group_id: '' },
      loginType: defaultLoginType(),
      error: null,
      studentLoginType: config.STUDENT_LOGIN_TYPE,
    });
  })
);

router.post(
  '/admin/students',
  checkAdmin,
  handler(async (req, res) => {
    const rawLoginType = pickStr(req.body.login_type, 20);
    const loginType = ['email', 'student_id'].includes(rawLoginType) ? rawLoginType : 'auto';
    // Для 'auto' используем Auto-варианты: ByType принимает только конкретный тип.
    const login = loginType === 'auto'
      ? normalizeStudentLoginAuto(req.body.login)
      : normalizeStudentLoginByType(req.body.login, loginType);
    const last_name = pickStr(req.body.last_name, 100);
    const first_name = pickStr(req.body.first_name, 100);
    const middle_name = pickStr(req.body.middle_name, 100);
    const name = composeName(last_name, first_name, middle_name);
    const groupId = pickInt(req.body.group_id);
    const renderErrForm = async (error) => res.status(400).render('admin/people/student-form', {
      title: 'Новый студент', mode: 'create',
      groups: await loadGroups(),
      form: { login, last_name, first_name, middle_name, group_id: req.body.group_id || '' },
      loginType: loginType === 'auto' ? defaultLoginType() : loginType,
      error,
      studentLoginType: config.STUDENT_LOGIN_TYPE,
    });
    const loginErr = loginType === 'auto'
      ? validateStudentLoginAuto(login)
      : validateStudentLoginByType(login, loginType);
    if (loginErr) return await renderErrForm(loginErr);
    if (!last_name) return await renderErrForm('Укажите фамилию.');
    if (!first_name) return await renderErrForm('Укажите имя.');
    if (!groupId) return await renderErrForm('Выберите группу.');
    const group = (await db.query('SELECT id FROM groups WHERE id = $1 AND deleted_at IS NULL', [groupId])).rows[0];
    if (!group) return await renderErrForm('Группа не найдена.');
    if ((await db.query("SELECT id FROM users WHERE lower(login) = lower($1) AND deleted_at IS NULL", [login])).rows[0]) {
      return await renderErrForm('Этот логин уже занят.');
    }
    if ((await db.query(
      `SELECT u.id FROM users u JOIN students st ON st.user_id = u.id
       WHERE u.full_name = $1 AND st.group_id = $2 AND u.deleted_at IS NULL`,
      [name, groupId]
    )).rows[0]) {
      return await renderErrForm('Студент с таким ФИО уже есть в этой группе.');
    }
    const password = randomNumericPassword(PASSWORD_DIGITS);
    const hash = await bcrypt.hash(password, 10);
    const newId = await db.transaction(async (client) => {
      const created = await client.query(
        `INSERT INTO users (role, login, password_hash, last_name, first_name, middle_name, must_change_password, status)
         VALUES ('student', $1, $2, $3, $4, $5, true, 'active') RETURNING id`,
        [login, hash, last_name, first_name, middle_name]
      );
      const userId = Number(created.rows[0].id);
      await client.query("INSERT INTO students (user_id, application_status, approved_at, group_id) VALUES ($1, 'approved', CURRENT_TIMESTAMP, $2)", [userId, groupId]);
      await client.query('INSERT INTO student_profiles (student_id) VALUES ($1)', [userId]);
      return userId;
    });
    await audit(req, 'student.create', 'student', newId, {
      login, group: groupId, login_type: loginType, must_change_password: 1,
    });
    req.session.flashCreatedStudent = { name, login, password, digits: PASSWORD_DIGITS };
    return req.session.save((err) => {
      if (err) console.error('[admin/students] session.save:', err.message);
      return res.redirect('/admin/students');
    });
  })
);

router.post(
  '/admin/students/:id/change-name',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const last_name = pickStr(req.body.last_name, 100);
    const first_name = pickStr(req.body.first_name, 100);
    const middle_name = pickStr(req.body.middle_name, 100);
    const redirectTo = safeRedirect(req.body.redirect, '/admin/students');
    if (!last_name) return res.status(400).render('common/error', { title: 'Ошибка', message: 'Фамилия не может быть пустой.' });
    if (!first_name) return res.status(400).render('common/error', { title: 'Ошибка', message: 'Имя не может быть пустым.' });
    const student = (await db.query(
      `SELECT u.id, s.group_id FROM users u JOIN students st ON st.user_id = u.id
       LEFT JOIN groups g ON g.id = s.group_id
       WHERE u.id = $1 AND u.role = 'student' AND u.deleted_at IS NULL`, [id]
    )).rows[0];
    if (!student) return notFound(res, 'Студент не найден.');
    const name = composeName(last_name, first_name, middle_name);
    const exists = (await db.query(
      `SELECT u.id FROM users u JOIN students st ON st.user_id = u.id
       WHERE u.full_name = $1 AND st.group_id = $2 AND u.id <> $3 AND u.deleted_at IS NULL`,
      [name, student.group_id, id]
    )).rows[0];
    if (exists) {
      return res.status(400).render('common/error', {
        title: 'Ошибка', message: 'Студент с таким ФИО уже есть в этой группе.',
      });
    }
    await db.query(
      `UPDATE users SET last_name = $1, first_name = $2, middle_name = $3
       WHERE id = $4 AND role = 'student' AND deleted_at IS NULL`,
      [last_name, first_name, middle_name, id]
    );
    await audit(req, 'student.change_name', 'student', id, { name });
    return res.redirect(redirectTo);
  })
);

router.post(
  '/admin/students/:id/change-login',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const redirectTo = safeRedirect(req.body.redirect, '/admin/students');
    const login = normalizeStudentLoginAuto(pickStr(req.body.login, 200));
    const loginErr = validateStudentLoginAuto(login);
    if (loginErr) return res.status(400).render('common/error', { title: 'Ошибка', message: loginErr });
    const other = (await db.query(
      "SELECT id FROM users WHERE lower(login) = lower($1) AND id <> $2 AND role = 'student' AND deleted_at IS NULL", [login, id]
    )).rows[0];
    if (other) return res.status(400).render('common/error', { title: 'Ошибка', message: 'Этот логин уже занят.' });
    await db.query("UPDATE users SET login = $1, session_version = session_version + 1 WHERE id = $2 AND role = 'student' AND deleted_at IS NULL", [login, id]);
    await audit(req, 'student.change_login', 'student', id, { login });
    return res.redirect(redirectTo);
  })
);

router.post(
  '/admin/students/:id/reset-password',
  checkAdmin,
  handler(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
      return res.status(400).json({ ok: false, error: 'bad_id', message: 'Некорректный id.' });
    }
    const student = (await db.query(
      "SELECT id, full_name AS name FROM users WHERE id = $1 AND role = 'student' AND deleted_at IS NULL", [id]
    )).rows[0];
    if (!student) {
      return res.status(404).json({ ok: false, error: 'not_found', message: 'Студент не найден.' });
    }
    const password = randomNumericPassword(PASSWORD_DIGITS);
    const hash = await bcrypt.hash(password, 10);
    await db.query("UPDATE users SET password_hash = $1, must_change_password = true, session_version = session_version + 1 WHERE id = $2 AND role = 'student'", [hash, id]);
    await audit(req, 'student.reset_password', 'student', id, { by: 'admin' });
    return res.json({ ok: true, userName: student.name, password, passwordDigits: PASSWORD_DIGITS });
  })
);

router.post(
  '/admin/students/:id/finish',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const r = await db.transaction(async (client) => {
      const updated = await client.query(
        `UPDATE users u SET status = 'finished', session_version = session_version + 1
         FROM students st WHERE st.user_id = u.id AND u.id = $1 AND u.role = 'student' AND u.deleted_at IS NULL`, [id]
      );
      if (updated.rowCount) await client.query("UPDATE students SET application_status = 'approved', approved_at = COALESCE(approved_at, CURRENT_TIMESTAMP), rejection_reason = NULL WHERE user_id = $1", [id]);
      return updated;
    });
    if (r.rowCount) await audit(req, 'student.finish', 'student', id, { by: 'admin' });
    return res.redirect(safeRedirect(req.body.redirect, '/admin/students'));
  })
);

router.post(
  '/admin/students/:id/activate',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const r = await db.query("UPDATE users SET status = 'active', session_version = session_version + 1 WHERE id = $1 AND role = 'student' AND deleted_at IS NULL", [id]);
    if (r.rowCount) {
      await audit(req, 'student.activate', 'student', id, { by: 'admin' });
    }
    return res.redirect(safeRedirect(req.body.redirect, '/admin/students'));
  })
);

router.post(
  '/admin/students/:id/change-group',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    const newGroupId = pickInt(req.body.group_id);
    const redirectTo = safeRedirect(req.body.redirect, '/admin/students');
    if (!id || !newGroupId) return res.redirect(redirectTo);
    const student = (await db.query(
      `SELECT u.id, s.group_id FROM users u
       JOIN students st ON st.user_id = u.id
       WHERE u.id = $1 AND u.role = 'student' AND u.deleted_at IS NULL`, [id]
    )).rows[0];
    if (!student || Number(student.group_id) === Number(newGroupId)) return res.redirect(redirectTo);
    const newGroup = (await db.query('SELECT id FROM groups WHERE id = $1 AND deleted_at IS NULL', [newGroupId])).rows[0];
    if (!newGroup) return res.redirect(redirectTo);
    const worksKept = Number((await db.query(
      'SELECT COUNT(*) AS c FROM submissions WHERE student_id = $1 AND deleted_at IS NULL', [id]
    )).rows[0].c);
    await db.transaction(async (client) => {
      await client.query(
        'UPDATE students SET group_id = $1, updated_at = CURRENT_TIMESTAMP WHERE user_id = $2',
        [newGroupId, id]
      );
    });
    const worksMoved = 0;
    await audit(req, 'student.change_group', 'student', id, {
      from: student.group_id, to: newGroupId,
      works_moved: worksMoved, works_kept_in_old_group: worksKept,
    });
    return res.redirect(redirectTo);
  })
);

router.post(
  '/admin/students/:id/reset-activation-code',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const student = (await db.query("SELECT id, full_name AS name FROM users WHERE id = $1 AND role = 'student' AND deleted_at IS NULL", [id])).rows[0];
    if (!student) {
      return res.status(404).json({ ok: false, error: 'not_found', message: 'Студент не найден.' });
    }
    const newCode = generateActivationCode();
    await db.query(
      `UPDATE student_profiles SET activation_code_hash = $1, activation_attempts = 0, activation_locked_until = NULL
       WHERE student_id = $2`,
      [await bcrypt.hash(newCode, 10), id]
    );
    // Код активации — одноразовый секрет: в журнал аудита не пишем.
    await audit(req, 'student.reset_activation_code', 'student', id, { by: 'admin' });
    return res.json({ ok: true, newCode });
  })
);

// Одобрение pending-студента (open registration)
router.post(
  '/admin/students/:id/approve',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const r = await db.query(
      `UPDATE students st SET application_status = 'approved', approved_at = CURRENT_TIMESTAMP, rejection_reason = NULL
       FROM users u WHERE st.user_id = u.id AND u.id = $1 AND st.application_status IN ('pre_registered', 'pending')
         AND u.role = 'student' AND u.deleted_at IS NULL`,
      [id]
    );
    if (r.rowCount) await audit(req, 'student.approve', 'student', id, { by: 'admin' });
    return res.redirect(safeRedirect(req.body.redirect, '/admin/students'));
  })
);

// Отклонение pending-студента (open registration)
router.post(
  '/admin/students/:id/reject-pending',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const reason = pickStr(req.body.reason, 500) || 'без указания причины';
    const r = await db.query(
      `UPDATE students st SET application_status = 'rejected', rejection_reason = $1, approved_at = NULL
       FROM users u WHERE st.user_id = u.id AND u.id = $2 AND st.application_status IN ('pre_registered', 'pending')
         AND u.role = 'student' AND u.deleted_at IS NULL`,
      [reason, id]
    );
    if (r.rowCount) {
      await db.query('UPDATE users SET session_version = session_version + 1 WHERE id = $1 AND role = \'student\'', [id]);
      await audit(req, 'student.reject_pending', 'student', id, { reason, by: 'admin' });
    }
    return res.redirect(safeRedirect(req.body.redirect, '/admin/students'));
  })
);

router.post(
  '/admin/students/:id/delete',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return;
    const redirectTo = safeRedirect(req.body.redirect, '/admin/students');
    const student = (await db.query(
      "SELECT id, full_name AS name, login FROM users WHERE id = $1 AND role = 'student' AND deleted_at IS NULL", [id]
    )).rows[0];
    if (!student) return res.redirect(redirectTo);
    await db.query("UPDATE users SET deleted_at = CURRENT_TIMESTAMP, session_version = session_version + 1 WHERE id = $1 AND role = 'student' AND deleted_at IS NULL", [id]);
    await audit(req, 'student.delete', 'student', id, {
      name: student.name, login: student.login, by: 'admin', mode: 'soft',
    });
    return res.redirect(appendQuery(redirectTo, { deleted: 1 }));
  })
);

/* ═══════════════════════════════════════════════════════════
   ЗАЯВКИ НА РЕГИСТРАЦИЮ
   ═══════════════════════════════════════════════════════════ */
const APPROVALS_WHERE = `
  WHERE st.application_status IN ('pre_registered', 'pending')
    AND u.role = 'student' AND u.deleted_at IS NULL AND g.status = 'active' AND g.deleted_at IS NULL`;

router.get(
  '/admin/approvals',
  checkAdmin,
  handler(async (req, res) => {
    const total = Number((await db.query(
      `SELECT COUNT(*) AS c FROM users u JOIN students st ON st.user_id = u.id
       JOIN groups g ON g.id = st.group_id ${APPROVALS_WHERE}`
    )).rows[0].c);
    const pg = paginate(req.query.page, total, PAGE_SIZE);
    const rows = (await db.query(
      `SELECT u.id, u.full_name AS name, u.login, u.created_at, st.rejection_reason,
              st.application_status AS status, u.status AS account_status,
              g.id AS group_id, g.name AS group_name
       FROM users u JOIN students st ON st.user_id = u.id
       JOIN groups g ON g.id = st.group_id
       ${APPROVALS_WHERE}
       ORDER BY u.created_at ASC
       LIMIT $1 OFFSET $2`,
      [pg.limit, pg.offset]
    )).rows;
    return renderWith(res, 'admin/people/approvals', {
      title: 'Заявки на регистрацию', rows,
      page: pg.page, pages: pg.pages, total, PAGE_SIZE,
    });
  })
);

router.post(
  '/admin/approvals/:id/approve',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return res.redirect('/admin/approvals');
    const r = await db.query(
      `UPDATE students st SET application_status = 'approved', approved_at = CURRENT_TIMESTAMP, rejection_reason = NULL
       FROM users u WHERE st.user_id = u.id AND u.id = $1 AND st.application_status IN ('pre_registered', 'pending')
         AND u.role = 'student' AND u.deleted_at IS NULL`,
      [id]
    );
    if (r.rowCount) await audit(req, 'student.approve', 'student', id, { by: 'admin' });
    return res.redirect('/admin/approvals');
  })
);

router.post(
  '/admin/approvals/:id/reject',
  checkAdmin,
  handler(async (req, res) => {
    const id = parseIdOr404(req, res, 'id');
    if (!id) return res.redirect('/admin/approvals');
    const reason = pickStr(req.body.reason, 500) || 'без указания причины';
    const r = await db.query(
      `UPDATE students st SET application_status = 'rejected', rejection_reason = $1, approved_at = NULL
       FROM users u WHERE st.user_id = u.id AND u.id = $2 AND st.application_status IN ('pre_registered', 'pending')
         AND u.role = 'student' AND u.deleted_at IS NULL`,
      [reason, id]
    );
    if (r.rowCount) {
      await db.query("UPDATE users SET session_version = session_version + 1 WHERE id = $1 AND role = 'student'", [id]);
      await audit(req, 'student.reject', 'student', id, { reason, by: 'admin' });
    }
    return res.redirect('/admin/approvals');
  })
);

module.exports = router;