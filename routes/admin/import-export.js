/**
 * @file Импорт и экспорт.
 * @module routes/admin/import-export
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const config = require('../../config');
const { checkAdmin } = require('../shared/authz');
const { audit } = require('../shared/handlers');
const { toCsv } = require('../../utils/data/csv');

const TEMPLATES = Object.freeze({
  teachers:
    '\uFEFFlogin;last_name;first_name;middle_name;password;status\r\n'
    + 'ivanov@chgtk.ru;Иванов;Иван;Иванович;;active\r\n'
    + 'petrov@chgtk.ru;Петров;Пётр;Петрович;MyPass2025;active\r\n'
    + 'sidorov@chgtk.ru;;;;finished\r\n',
  students:
    '\uFEFFlast_name;first_name;middle_name;group;email;status\r\n'
    + 'Иванов;Иван;Иванович;ИС-25;;active\r\n'
    + 'Петров;Пётр;Петрович;ИС-25;petrov@example.com;\r\n'
    + 'Сидоров;Сидор;Сидорович;ИС-25;;finished\r\n',
  groups:
    '\uFEFFname;status\r\n'
    + 'ИС-25;active\r\n'
    + 'ОПИ-26;active\r\n'
    + 'ТЭЭМ-23;finished\r\n',
});

function sendCsv(res, filename, csv) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition',
    `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
  return res.send(csv);
}

router.get('/admin/import-export', checkAdmin, (req, res) => {
  res.render('admin/system/import-export', {
    title: 'Импорт и экспорт',
    studentLoginType: config.STUDENT_LOGIN_TYPE,
    error: null,
  });
});

router.get('/admin/import-export/template/:type', checkAdmin, (req, res) => {
  const type = req.params.type;
  if (!Object.prototype.hasOwnProperty.call(TEMPLATES, type)) {
    return res.status(404).send('Шаблон не найден.');
  }
  return sendCsv(res, `template-${type}.csv`, TEMPLATES[type]);
});

router.get('/admin/import-export/export/teachers', checkAdmin, async (req, res) => {
  const teachers = (await db.query(
    `SELECT u.login, u.last_name, u.first_name, u.middle_name, u.status
         FROM users u JOIN teachers t ON t.user_id = u.id
         WHERE u.deleted_at IS NULL ORDER BY u.last_name, u.first_name`
  )).rows;
  const rows = teachers.map((t) => ({
    login: t.login || '', last_name: t.last_name || '',
    first_name: t.first_name || '', middle_name: t.middle_name || '',
    status: t.status,
  }));
  const csv = toCsv(rows, ['login', 'last_name', 'first_name', 'middle_name', 'status']);
  await audit(req, 'export.teachers', 'teachers', null, { count: rows.length });
  return sendCsv(res, `teachers_${new Date().toISOString().slice(0, 10)}.csv`, csv);
});

router.get('/admin/import-export/export/students', checkAdmin, async (req, res) => {
  const students = (await db.query(
    `SELECT u.last_name, u.first_name, u.middle_name, g.name AS group_name, u.status, u.login
     FROM users u
     JOIN students st ON st.user_id = u.id
     LEFT JOIN groups g ON g.id = st.group_id
     WHERE u.deleted_at IS NULL ORDER BY g.name, u.last_name, u.first_name`
  )).rows;
  const rows = students.map((s) => ({
    last_name: s.last_name || '', first_name: s.first_name || '',
    middle_name: s.middle_name || '',
    group: s.group_name, email: s.login || '', status: s.status,
  }));
  const csv = toCsv(rows, ['last_name', 'first_name', 'middle_name', 'group', 'email', 'status']);
  await audit(req, 'export.students', 'students', null, { count: rows.length });
  return sendCsv(res, `students_${new Date().toISOString().slice(0, 10)}.csv`, csv);
});

router.get('/admin/import-export/export/groups', checkAdmin, async (req, res) => {
  const groups = (await db.query('SELECT name, status FROM groups WHERE deleted_at IS NULL ORDER BY name')).rows;
  const rows = groups.map((g) => ({ name: g.name, status: g.status }));
  const csv = toCsv(rows, ['name', 'status']);
  await audit(req, 'export.groups', 'groups', null, { count: rows.length });
  return sendCsv(res, `groups_${new Date().toISOString().slice(0, 10)}.csv`, csv);
});

module.exports = router;