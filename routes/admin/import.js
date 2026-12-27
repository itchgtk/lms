/**
 * @file CSV import for users and groups.
 * @module routes/admin/import
 */
'use strict';
const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const router = express.Router();
const db = require('../../database');
const config = require('../../config');
const { checkAdmin } = require('../shared/authz');
const { audit } = require('../shared/handlers');
const { parseCsv, pick } = require('../../utils/data/csv');
const { randomNumericPassword, validatePassword } = require('../../utils/security/password-policy');
const { normalizeTeacherLogin, validateTeacherLogin, validateStudentLoginByType } = require('../../utils/security/login-validation');
const {
  GENERATED_PASSWORD_LENGTH, VALID_GROUP_MODES, MAX_IMPORT_ROWS,
  parseMode, parseNameParts, parseStatus, renderImportError, tooManyRows,
} = require('./import-helpers');

const csvUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });

function emptyResult(mode, hardDelete, withPasswords = true) {
  const result = { mode, hardDelete, created: 0, updated: 0, deleted: 0, archived: 0, skipped: 0, errors: [] };
  if (withPasswords) result.generatedPasswords = [];
  return result;
}

function rowsFromUpload(req, res, title) {
  if (!req.file || !req.file.buffer) return { response: renderImportError(res, title, 'Файл не загружен.') };
  const { rows } = parseCsv(req.file.buffer.toString('utf8'));
  if (!rows.length) return { response: renderImportError(res, title, 'Файл пустой.') };
  if (rows.length > MAX_IMPORT_ROWS) return { response: tooManyRows(res, title, rows.length) };
  return { rows };
}

async function findUser(login, role) {
  return (await db.query(
    `SELECT id, login, last_name, first_name, middle_name, status
     FROM users WHERE lower(login) = lower($1) AND role = $2 AND deleted_at IS NULL LIMIT 1`,
    [login, role]
  )).rows[0];
}

async function createUser(role, data) {
  return db.transaction(async (client) => {
    const created = await client.query(
      `INSERT INTO users (role, login, password_hash, last_name, first_name, middle_name, status, must_change_password)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [role, data.login, data.passwordHash, data.last_name, data.first_name, data.middle_name, data.status, data.mustChangePassword]
    );
    const id = Number(created.rows[0].id);
    if (role === 'teacher') {
      await client.query('INSERT INTO teachers (user_id) VALUES ($1)', [id]);
    } else {
      await client.query("INSERT INTO students (user_id, application_status, approved_at) VALUES ($1, 'approved', CURRENT_TIMESTAMP)", [id]);
      await client.query('INSERT INTO student_profiles (student_id) VALUES ($1)', [id]);
      await client.query(
        `INSERT INTO students (user_id, application_status, approved_at, group_id)
         VALUES ($1, 'approved', CURRENT_TIMESTAMP, $2)
         ON CONFLICT (user_id) DO UPDATE SET group_id=$2, application_status='approved', approved_at=COALESCE(students.approved_at,CURRENT_TIMESTAMP), rejection_reason=NULL`,
        [id, data.groupId]
      );
    }
    return id;
  });
}

async function importPeople(req, res, role) {
  const title = 'Импорт и экспорт';
  const mode = parseMode(req.body.mode);
  const hardDelete = req.body.hard_delete === '1';
  const uploaded = rowsFromUpload(req, res, title);
  if (uploaded.response) return uploaded.response;
  const result = emptyResult(mode, hardDelete);
  const roleName = role === 'teacher' ? 'teachers' : 'students';
  const groups = role === 'student'
    ? (await db.query("SELECT id, name FROM groups WHERE status = 'active' AND deleted_at IS NULL ORDER BY name")).rows
    : [];
  const groupByName = new Map(groups.map((g) => [g.name.toLowerCase(), g]));

  for (let i = 0; i < uploaded.rows.length; i++) {
    const line = i + 2;
    const row = uploaded.rows[i];
    const nameParts = parseNameParts(row);
    if (nameParts.error) { result.errors.push({ line, reason: nameParts.error }); continue; }
    const { last_name, first_name, middle_name } = nameParts;
    if (!last_name || !first_name) { result.errors.push({ line, reason: 'Не указаны фамилия или имя.' }); continue; }
    let login = role === 'teacher'
      ? normalizeTeacherLogin(pick(row, ['login', 'email', 'логин', 'почта']))
      : pick(row, ['email', 'login', 'почта', 'логин']).trim();
    const groupName = role === 'student' ? pick(row, ['group', 'группа']) : '';
    const group = role === 'student' ? groupByName.get(groupName.toLowerCase()) : null;
    if (role === 'student' && !group) { result.errors.push({ line, reason: `Группа «${groupName}» не найдена или неактивна.` }); continue; }
    if (role === 'teacher') {
      const error = validateTeacherLogin(login);
      if (error) { result.errors.push({ line, reason: error }); continue; }
    } else if (login) {
      const error = validateStudentLoginByType(login, login.includes('@') ? 'email' : config.STUDENT_LOGIN_TYPE);
      if (error) { result.errors.push({ line, reason: error }); continue; }
    }

    let existing = login ? await findUser(login, role) : null;
    if (role === 'student' && !login) {
      const fullName = [last_name, first_name, middle_name].filter(Boolean).join(' ');
      existing = (await db.query(
        `SELECT u.id, u.login, u.last_name, u.first_name, u.middle_name, u.status, u.deleted_at
         FROM users u JOIN students st ON st.user_id = u.id
         WHERE u.role = 'student' AND u.full_name = $1 AND st.group_id = $2 AND u.deleted_at IS NULL LIMIT 1`,
        [fullName, group.id]
      )).rows[0];
    }

    if (mode === 'delete') {
      if (!existing || existing.deleted_at) { result.skipped++; result.errors.push({ line, reason: 'Не найден.' }); continue; }
      try {
        if (hardDelete) {
          const deleted = await db.query('DELETE FROM users WHERE id = $1 AND role = $2', [existing.id, role]);
          if (deleted.rowCount) result.deleted++; else result.skipped++;
        } else {
          const deleted = await db.query('UPDATE users SET deleted_at = CURRENT_TIMESTAMP, session_version = session_version + 1 WHERE id = $1 AND role = $2 AND deleted_at IS NULL', [existing.id, role]);
          if (deleted.rowCount) result.archived++; else result.skipped++;
        }
      } catch (e) { result.errors.push({ line, reason: `Ошибка удаления: ${e.message}` }); }
      continue;
    }

    const statusInput = parseStatus(row);
    const status = statusInput || 'active';
    const suppliedPassword = pick(row, ['password', 'пароль']);
    if (suppliedPassword) {
      const errors = validatePassword(suppliedPassword, { login });
      if (errors.length) { result.errors.push({ line, reason: `Пароль: ${errors.join(' ')}` }); continue; }
    }
    if (mode === 'create' && existing) {
      result.skipped++; result.errors.push({ line, reason: 'Уже существует.' }); continue;
    }
    if (mode === 'update' && !existing) {
      result.skipped++; result.errors.push({ line, reason: 'Не найден.' }); continue;
    }
    if (!existing) {
      let finalLogin = login;
      if (role === 'student' && !finalLogin) finalLogin = `student-${crypto.randomUUID()}`;
      const password = suppliedPassword || randomNumericPassword(GENERATED_PASSWORD_LENGTH);
      const hash = await bcrypt.hash(password, 10);
      try {
        const id = await createUser(role, {
          login: finalLogin, passwordHash: hash, last_name, first_name, middle_name,
          status, mustChangePassword: !suppliedPassword, groupId: group?.id,
        });
        result.created++;
        if (!suppliedPassword) result.generatedPasswords.push({ login: finalLogin, password });
        if (status === 'finished' && role === 'student') {
          await db.query("UPDATE users SET status = 'finished' WHERE id = $1", [id]);
        }
      } catch (e) {
        result.errors.push({ line, reason: e.code === '23505' ? 'Логин уже занят.' : e.message });
      }
      continue;
    }

    if (mode === 'update' || mode === 'upsert') {
      const updateStatus = statusInput || existing.status;
      const fields = ['last_name = $1', 'first_name = $2', 'middle_name = $3', 'status = $4'];
      const params = [last_name, first_name, middle_name, updateStatus];
      if (suppliedPassword) {
        params.push(await bcrypt.hash(suppliedPassword, 10));
        fields.push(`password_hash = $${params.length}`);
        fields.push('must_change_password = false');
      }
      fields.push('session_version = session_version + 1');
      params.push(existing.id, role);
      await db.query(`UPDATE users SET ${fields.join(', ')} WHERE id = $${params.length - 1} AND role = $${params.length}`, params);
      if (role === 'student') {
        if (updateStatus === 'finished') await db.query("UPDATE students SET application_status = 'approved', approved_at = COALESCE(approved_at, CURRENT_TIMESTAMP), rejection_reason = NULL WHERE user_id = $1", [existing.id]);
        const current = (await db.query('SELECT group_id FROM students WHERE user_id = $1', [existing.id])).rows[0];
        if (current && Number(current.group_id) !== Number(group.id)) {
          await db.query('UPDATE students SET group_id = $1 WHERE user_id = $2', [group.id, existing.id]);
        }
      }
      result.updated++;
    }
  }
  await audit(req, `import.${roleName}`, roleName, null, {
    mode, hardDelete, created: result.created, updated: result.updated,
    deleted: result.deleted, archived: result.archived, errors: result.errors.length,
  });
  return res.render('admin/system/import-result', { title: `Импорт ${role === 'teacher' ? 'преподавателей' : 'студентов'}`, type: roleName, mode, hardDelete, result });
}

router.post('/admin/import-export/import/teachers', checkAdmin, csvUpload.single('file'), async (req, res, next) => {
  try { return await importPeople(req, res, 'teacher'); } catch (e) { return next(e); }
});
router.post('/admin/import-export/import/students', checkAdmin, csvUpload.single('file'), async (req, res, next) => {
  try { return await importPeople(req, res, 'student'); } catch (e) { return next(e); }
});

router.post('/admin/import-export/import/groups', checkAdmin, csvUpload.single('file'), async (req, res, next) => {
  try {
    const mode = parseMode(req.body.mode, VALID_GROUP_MODES);
    const hardDelete = req.body.hard_delete === '1';
    const uploaded = rowsFromUpload(req, res, 'Импорт и экспорт');
    if (uploaded.response) return uploaded.response;
    const result = emptyResult(mode, hardDelete, false);
    for (let i = 0; i < uploaded.rows.length; i++) {
      const line = i + 2;
      const name = pick(uploaded.rows[i], ['name', 'группа', 'название']).trim().slice(0, 50);
      if (!name) { result.errors.push({ line, reason: 'Пустое название.' }); continue; }
      const existing = (await db.query('SELECT id, status, deleted_at FROM groups WHERE lower(trim(name)) = lower(trim($1)) ORDER BY deleted_at NULLS FIRST LIMIT 1', [name])).rows[0];
      if (mode === 'delete') {
        if (!existing || existing.deleted_at) { result.skipped++; continue; }
        try {
          if (hardDelete) {
            const linked = (await db.query(
              `SELECT EXISTS (SELECT 1 FROM students WHERE group_id = $1)
               OR EXISTS (SELECT 1 FROM teacher_groups WHERE group_id = $1) AS busy`, [existing.id]
            )).rows[0].busy;
            if (linked) { result.errors.push({ line, reason: 'Группа используется и не может быть удалена окончательно.' }); continue; }
            await db.query('DELETE FROM groups WHERE id = $1', [existing.id]); result.deleted++;
          } else {
            await db.query('UPDATE groups SET deleted_at = CURRENT_TIMESTAMP WHERE id = $1', [existing.id]); result.archived++;
          }
        } catch (e) { result.errors.push({ line, reason: e.message }); }
        continue;
      }
      const status = parseStatus(uploaded.rows[i]) === 'finished' ? 'finished' : 'active';
      if (!existing) {
        try { await db.query('INSERT INTO groups (name, status) VALUES ($1, $2)', [name, status]); result.created++; }
        catch (e) { result.errors.push({ line, reason: e.code === '23505' ? 'Название уже занято.' : e.message }); }
      } else if (mode === 'upsert' && !existing.deleted_at && existing.status !== status) {
        await db.query('UPDATE groups SET status = $1 WHERE id = $2', [status, existing.id]); result.updated++;
      } else { result.skipped++; }
    }
    await audit(req, 'import.groups', 'groups', null, { mode, hardDelete, created: result.created, updated: result.updated, deleted: result.deleted, archived: result.archived, errors: result.errors.length });
    return res.render('admin/system/import-result', { title: 'Импорт групп', type: 'groups', mode, hardDelete, result });
  } catch (e) { return next(e); }
});

module.exports = router;
