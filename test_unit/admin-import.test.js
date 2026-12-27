'use strict';

/**
 * @file Unit-тесты CSV-импорта админки (routes/admin/import.js).
 * Поднимает реальное приложение и ходит в маршруты импорта админом
 * через fetch (multipart). Работает на отдельной БД <PGDATABASE>_test,
 * которая создаётся автоматически; данные dev-БД не затрагиваются.
 *
 * Покрывает:
 *  1) Группы: create / upsert / delete (soft и hard), дубликаты, пустые строки.
 *  2) Преподаватели: create с генерацией пароля, валидация логина/ФИО,
 *     upsert со сменой статуса и bump session_version, delete.
 *  3) Студенты: create с approved_at (регрессия импорта nowSql),
 *     привязка к группе, upsert со сменой группы, delete.
 *  4) Граничные случаи: нет файла, пустой файл, лимит строк, fallback режима.
 *
 * Запуск: npm run test:unit (нужен PGPASSWORD в .env или окружении).
 */

process.env.NODE_ENV = 'test';
process.env.DEMO_MODE = 'true';
process.env.SESSION_SECRET = require('node:crypto').randomBytes(32).toString('hex');
process.env.ADMIN_NAME = process.env.ADMIN_NAME || 'admin';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'unit-import-admin-password';
process.env.PGHOST = process.env.PGHOST || 'localhost';
process.env.PGPORT = process.env.PGPORT || '5432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
// Изоляция от dev-базы: тесты работают в <PGDATABASE>_test.
if (!process.env.DATABASE_URL) {
  process.env.PGDATABASE = `${process.env.PGDATABASE || 'workstud'}_test`;
}

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { Client } = require('pg');

const SKIP = (!process.env.PGPASSWORD && !process.env.DATABASE_URL)
  ? 'нет PGPASSWORD/DATABASE_URL — задайте доступ к PostgreSQL (например, через .env)'
  : false;

const config = require('../config');
const db = require('../database');

const TEACHER_LOGIN = 'unit-import-teacher@unit.local';
const STUDENT_LOGIN = 'unit-import-student@unit.local';
const GROUP_NAME = 'UnitImport Group';
const STUDENT_GROUP = 'UnitImport Students';
const STUDENT_GROUP2 = 'UnitImport Students 2';

let server;
let base;
let cookie;
let app;

async function postCsv(path, csvText, fields = {}) {
  const fd = new FormData();
  if (csvText != null) {
    fd.append('file', new Blob([csvText], { type: 'text/csv' }), 'import.csv');
  }
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return fetch(base + path, {
    method: 'POST',
    redirect: 'manual',
    headers: { origin: base, cookie },
    body: fd,
  });
}

async function postForm(path, fields) {
  return fetch(base + path, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: base,
      cookie,
    },
    body: new URLSearchParams(fields).toString(),
  });
}

async function dbOne(sql, params = []) {
  const { rows } = await db.query(sql, params);
  return rows[0] || null;
}

async function cleanupFixtures() {
  await db.query('DELETE FROM students WHERE login LIKE $1 OR login = \'\'', ['unit-import-%']);
  await db.query('DELETE FROM students WHERE name ILIKE $1', ['Unitova%']);
  await db.query('DELETE FROM students WHERE name ILIKE $1', ['Unitov%']);
  await db.query('DELETE FROM teachers WHERE login LIKE $1', ['unit-import-%']);
  await db.query('DELETE FROM groups WHERE name LIKE $1', ['UnitImport%']);
}

before(async () => {
  if (SKIP) return;
  // Создаём тестовую БД, если её ещё нет (подключение к служебной postgres).
  if (!process.env.DATABASE_URL) {
    const maint = new Client({
      host: config.PGHOST,
      port: config.PGPORT,
      user: config.PGUSER,
      password: config.PGPASSWORD,
      database: 'postgres',
    });
    await maint.connect();
    try {
      await maint.query(`CREATE DATABASE ${config.PGDATABASE}`);
    } catch (e) {
      if (e.code !== '42P04') throw e; // duplicate_database — уже есть
    }
    await maint.end();
  }

  await db.init();
  await cleanupFixtures();
  // Группы для студенческих тестов (не зависят от сценариев группового импорта).
  await db.query("INSERT INTO groups (name, status) VALUES ($1, 'active')", [STUDENT_GROUP]);
  await db.query("INSERT INTO groups (name, status) VALUES ($1, 'active')", [STUDENT_GROUP2]);

  app = require('../app');
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${server.address().port}`;

  const login = await fetch(base + '/demo/login-admin', {
    method: 'POST',
    redirect: 'manual',
    headers: { origin: base },
  });
  assert.equal(login.status, 302, 'демо-вход администратора должен вернуть редирект');
  cookie = login.headers.get('set-cookie').split(';')[0];
});

after(async () => {
  if (SKIP) return;
  if (server) {
    server.close();
    server.closeAllConnections();
  }
  await db.end();
});

describe('импорт групп', { skip: SKIP }, () => {
  test('create: новая группа создаётся активной', async () => {
    const res = await postCsv('/admin/import-export/import/groups',
      `name;status\r\n${GROUP_NAME};active\r\n`, { mode: 'create' });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('Результат импорта'), 'страница результата импорта');
    const g = await dbOne('SELECT * FROM groups WHERE name = $1', [GROUP_NAME]);
    assert.ok(g, 'группа в БД');
    assert.equal(g.status, 'active');
    assert.equal(g.deleted_at, null);
  });

  test('create: дубликат пропускается с ошибкой «уже существует»', async () => {
    const res = await postCsv('/admin/import-export/import/groups',
      `name;status\r\n${GROUP_NAME};active\r\n`, { mode: 'create' });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('уже существует'), 'дубликат отмечен как пропуск');
    const cnt = await dbOne('SELECT COUNT(*)::int AS c FROM groups WHERE name = $1', [GROUP_NAME]);
    assert.equal(cnt.c, 1, 'вторая запись не создана');
  });

  test('upsert: статус существующей группы меняется на finished', async () => {
    const res = await postCsv('/admin/import-export/import/groups',
      `name;status\r\n${GROUP_NAME};finished\r\n`, { mode: 'upsert' });
    assert.equal(res.status, 200);
    const g = await dbOne('SELECT status FROM groups WHERE name = $1', [GROUP_NAME]);
    assert.equal(g.status, 'finished');
  });

  test('delete: soft-delete проставляет deleted_at', async () => {
    const res = await postCsv('/admin/import-export/import/groups',
      `name\r\n${GROUP_NAME}\r\n`, { mode: 'delete' });
    assert.equal(res.status, 200);
    const g = await dbOne('SELECT deleted_at FROM groups WHERE name = $1', [GROUP_NAME]);
    assert.ok(g, 'запись ещё в БД');
    assert.ok(g.deleted_at, 'deleted_at проставлен');
  });

  test('delete + hard_delete: неудалённая группа стирается физически', async () => {
    const name = 'UnitImport Hard';
    const create = await postCsv('/admin/import-export/import/groups',
      `name;status\r\n${name};active\r\n`, { mode: 'create' });
    assert.equal(create.status, 200);
    const res = await postCsv('/admin/import-export/import/groups',
      `name\r\n${name}\r\n`, { mode: 'delete', hard_delete: '1' });
    assert.equal(res.status, 200);
    const g = await dbOne('SELECT id FROM groups WHERE name = $1', [name]);
    assert.equal(g, null, 'группы больше нет');
  });

  test('пустое название — ошибка строки, запись не создана', async () => {
    const res = await postCsv('/admin/import-export/import/groups',
      'name;status\r\n;active\r\n', { mode: 'create' });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('пустое название'), 'причина ошибки показана');
  });

  test('неизвестный режим падает обратно в create', async () => {
    const res = await postCsv('/admin/import-export/import/groups',
      'name;status\r\nUnitImport Fallback;active\r\n', { mode: 'banana' });
    assert.equal(res.status, 200);
    const g = await dbOne('SELECT status FROM groups WHERE name = $1', ['UnitImport Fallback']);
    assert.ok(g, 'запись создана (fallback create)');
    assert.equal(g.status, 'active');
  });
});

describe('импорт преподавателей', { skip: SKIP }, () => {
  test('create без пароля: генерация 8-значного пароля и must_change_password=1', async () => {
    const res = await postCsv('/admin/import-export/import/teachers',
      `login;last_name;first_name;status\r\n${TEACHER_LOGIN};Unitov;Unit;active\r\n`,
      { mode: 'create' });
    assert.equal(res.status, 200);
    const html = await res.text();
    const m = html.match(/<code class="user-select-all">(\d{8})<\/code>/);
    assert.ok(m, 'сгенерированный пароль показан в результате');
    const t = await dbOne('SELECT * FROM teachers WHERE login = $1', [TEACHER_LOGIN]);
    assert.ok(t, 'преподаватель в БД');
    assert.equal(t.must_change_password, 1);
    assert.equal(t.name, 'Unitov Unit');
    assert.ok(await bcrypt.compare(m[1], t.password_hash), 'хеш соответствует показанному паролю');
  });

  test('некорректный логин — ошибка строки, запись не создана', async () => {
    const res = await postCsv('/admin/import-export/import/teachers',
      'login;last_name;first_name\r\nnot-an-email;Unitov;Unit\r\n', { mode: 'create' });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('корректный email'), 'причина ошибки показана');
    const t = await dbOne('SELECT id FROM teachers WHERE login = $1', ['not-an-email']);
    assert.equal(t, null);
  });

  test('пустая фамилия — ошибка строки', async () => {
    const res = await postCsv('/admin/import-export/import/teachers',
      'login;last_name;first_name\r\nunit-import-noname@unit.local;;Unit\r\n', { mode: 'create' });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('пустая фамилия'), 'причина ошибки показана');
  });

  test('upsert: смена ФИО и статуса finished повышает session_version', async () => {
    const beforeRow = await dbOne('SELECT session_version FROM teachers WHERE login = $1', [TEACHER_LOGIN]);
    const res = await postCsv('/admin/import-export/import/teachers',
      `login;last_name;first_name;status\r\n${TEACHER_LOGIN};Unitov-Novyi;Unit;finished\r\n`,
      { mode: 'upsert' });
    assert.equal(res.status, 200);
    const t = await dbOne('SELECT * FROM teachers WHERE login = $1', [TEACHER_LOGIN]);
    assert.equal(t.last_name, 'Unitov-Novyi');
    assert.equal(t.status, 'finished');
    assert.ok(t.session_version > beforeRow.session_version, 'session_version повышен');
  });

  test('delete: soft-delete проставляет deleted_at', async () => {
    const soft = await postCsv('/admin/import-export/import/teachers',
      `login\r\n${TEACHER_LOGIN}\r\n`, { mode: 'delete' });
    assert.equal(soft.status, 200);
    const t = await dbOne('SELECT deleted_at FROM teachers WHERE login = $1', [TEACHER_LOGIN]);
    assert.ok(t.deleted_at, 'deleted_at проставлен');
  });

  test('delete + hard_delete: неудалённый преподаватель стирается физически', async () => {
    const login = 'unit-import-hard@unit.local';
    const create = await postCsv('/admin/import-export/import/teachers',
      `login;last_name;first_name\r\n${login};Hardov;Hard\r\n`, { mode: 'create' });
    assert.equal(create.status, 200);
    const hard = await postCsv('/admin/import-export/import/teachers',
      `login\r\n${login}\r\n`, { mode: 'delete', hard_delete: '1' });
    assert.equal(hard.status, 200);
    const gone = await dbOne('SELECT id FROM teachers WHERE login = $1', [login]);
    assert.equal(gone, null, 'запись удалена физически');
  });
});

describe('импорт студентов', { skip: SKIP }, () => {
  test('create: студент создаётся с approved_at (регрессия nowSql) и паролем', async () => {
    const res = await postCsv('/admin/import-export/import/students',
      `login;group;last_name;first_name\r\n${STUDENT_LOGIN};${STUDENT_GROUP};Unitova;Unita\r\n`,
      { mode: 'create' });
    assert.equal(res.status, 200, 'импорт не должен падать с 500 (nowSql импортирован)');
    const html = await res.text();
    assert.ok(html.includes('Результат импорта'));
    const s = await dbOne('SELECT * FROM students WHERE login = $1', [STUDENT_LOGIN]);
    assert.ok(s, 'студент в БД');
    assert.ok(s.approved_at, 'approved_at проставлен (nowSql)');
    assert.equal(s.must_change_password, 1);
    assert.equal(s.status, 'active');
    const g = await dbOne('SELECT id FROM groups WHERE name = $1', [STUDENT_GROUP]);
    assert.equal(s.group_id, g.id, 'привязан к нужной группе');
    assert.ok(html.match(/<code class="user-select-all">\d{8}<\/code>/), 'пароль сгенерирован');
  });

  test('неизвестная группа — ошибка строки, студент не создан', async () => {
    const res = await postCsv('/admin/import-export/import/students',
      'login;group;last_name;first_name\r\nunit-import-nogroup@unit.local;NoSuch Group;Unitova;Unita\r\n',
      { mode: 'create' });
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes('не найдена или не активна'), 'причина ошибки показана');
    const s = await dbOne('SELECT id FROM students WHERE login = $1', ['unit-import-nogroup@unit.local']);
    assert.equal(s, null);
  });

  test('upsert: смена группы переносит студента', async () => {
    const res = await postCsv('/admin/import-export/import/students',
      `login;group\r\n${STUDENT_LOGIN};${STUDENT_GROUP2}\r\n`, { mode: 'upsert' });
    assert.equal(res.status, 200);
    const s = await dbOne('SELECT group_id FROM students WHERE login = $1', [STUDENT_LOGIN]);
    const g2 = await dbOne('SELECT id FROM groups WHERE name = $1', [STUDENT_GROUP2]);
    assert.equal(s.group_id, g2.id, 'группа изменена');
  });

  test('delete: soft-delete проставляет deleted_at', async () => {
    const res = await postCsv('/admin/import-export/import/students',
      `login\r\n${STUDENT_LOGIN}\r\n`, { mode: 'delete' });
    assert.equal(res.status, 200);
    const s = await dbOne('SELECT deleted_at FROM students WHERE login = $1', [STUDENT_LOGIN]);
    assert.ok(s.deleted_at, 'deleted_at проставлен');
  });
});

describe('граничные случаи импорта', { skip: SKIP }, () => {
  test('без файла — 400 «Файл не загружен»', async () => {
    const res = await postCsv('/admin/import-export/import/groups', null, { mode: 'create' });
    assert.equal(res.status, 400);
    const html = await res.text();
    assert.ok(html.includes('Файл не загружен'));
  });

  test('CSV только с заголовком — 400 «Файл пустой»', async () => {
    const res = await postCsv('/admin/import-export/import/groups', 'name;status\r\n', { mode: 'create' });
    assert.equal(res.status, 400);
    const html = await res.text();
    assert.ok(html.includes('Файл пустой'));
  });

  test('больше MAX_IMPORT_ROWS строк — 400 с лимитом', async () => {
    const lines = ['name;status'];
    for (let i = 0; i < 2001; i++) lines.push(`UnitImport Bulk ${i};active`);
    const res = await postCsv('/admin/import-export/import/groups', lines.join('\r\n'), { mode: 'create' });
    assert.equal(res.status, 400);
    const html = await res.text();
    assert.ok(html.includes('Максимум 2000'), 'сообщение о лимите');
    const cnt = await dbOne("SELECT COUNT(*)::int AS c FROM groups WHERE name LIKE 'UnitImport Bulk%'");
    assert.equal(cnt.c, 0, 'ни одна запись не создана');
  });

  test('импорт без сессии админа отклоняется', async () => {
    const fd = new FormData();
    fd.append('file', new Blob(['name;status\r\nUnitImport NoAuth;active\r\n'], { type: 'text/csv' }), 'x.csv');
    fd.append('mode', 'create');
    const res = await fetch(base + '/admin/import-export/import/groups', {
      method: 'POST',
      redirect: 'manual',
      headers: { origin: base },
      body: fd,
    });
    assert.ok([302, 401, 403].includes(res.status), 'редирект на вход или отказ');
    const g = await dbOne('SELECT id FROM groups WHERE name = $1', ['UnitImport NoAuth']);
    assert.equal(g, null);
  });
});
