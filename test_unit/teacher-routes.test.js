'use strict';

/**
 * @file Регрессионные тесты багов преподавательских роутов (аудит 2026-11-26).
 * Поднимает реальное приложение и ходит в маршруты демо-преподавателем
 * через fetch. Работает на отдельной БД <PGDATABASE>_test (создаётся
 * автоматически), демо-данные сеются через seedDemo.
 *
 * Покрывает:
 *  1) routes/teacher/quiz.js — MAX_DESCRIPTION_LENGTH без импорта → 500
 *     вместо повторного показа формы при ошибке валидации.
 *  2) routes/teacher/content-topics.js — сломанный regex экранирования
 *     materialsData: `</script>` в названии темы обрывает JSON-блок.
 *  3) routes/teacher/content.js — пустой список group_ids → IN () → 500
 *     вместо отвязки всех групп.
 *
 * Запуск: npm run test:unit (нужен PGPASSWORD в .env или окружении).
 */

process.env.NODE_ENV = 'test';
process.env.DEMO_MODE = 'true';
process.env.SESSION_SECRET = require('node:crypto').randomBytes(32).toString('hex');
process.env.ADMIN_NAME = process.env.ADMIN_NAME || 'admin';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'unit-teacher-admin-password';
process.env.PGHOST = process.env.PGHOST || 'localhost';
process.env.PGPORT = process.env.PGPORT || '5432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
if (!process.env.DATABASE_URL) {
  process.env.PGDATABASE = `${process.env.PGDATABASE || 'workstud'}_test`;
}

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');

const SKIP = (!process.env.PGPASSWORD && !process.env.DATABASE_URL)
  ? 'нет PGPASSWORD/DATABASE_URL — задайте доступ к PostgreSQL (например, через .env)'
  : false;

const config = require('../config');
const db = require('../database');
const { seedDemo } = require('../database/seed-demo');

let server;
let base;
let cookie;
let subjectId;
let groupId;
let originalBindings = [];
const createdTopicIds = [];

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

before(async () => {
  if (SKIP) return;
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
      if (e.code !== '42P04') throw e;
    }
    await maint.end();
  }

  await db.init();
  await seedDemo(db);

  const app = require('../app');
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${server.address().port}`;

  const login = await fetch(base + '/demo/login-teacher', {
    method: 'POST',
    redirect: 'manual',
    headers: { origin: base },
  });
  assert.equal(login.status, 302, 'демо-вход преподавателя должен вернуть редирект');
  cookie = login.headers.get('set-cookie').split(';')[0];

  const teacher = await dbOne(
    "SELECT id FROM teachers WHERE login = 'ivanov@demo.local'"
  );
  assert.ok(teacher, 'демо-преподаватель существует');
  const subject = await dbOne(
    'SELECT id FROM subjects WHERE teacher_id = $1 AND deleted_at IS NULL ORDER BY id LIMIT 1',
    [teacher.id]
  );
  assert.ok(subject, 'демо-предмет существует');
  subjectId = subject.id;
  const tg = await dbOne(
    'SELECT group_id FROM teacher_groups WHERE teacher_id = $1 LIMIT 1',
    [teacher.id]
  );
  assert.ok(tg, 'демо-группа закреплена за преподавателем');
  groupId = tg.group_id;
  const { rows } = await db.query(
    'SELECT group_id FROM subject_groups WHERE subject_id = $1',
    [subjectId]
  );
  originalBindings = rows.map((r) => r.group_id);
});

after(async () => {
  if (SKIP) return;
  for (const id of createdTopicIds) {
    await db.query('DELETE FROM topics WHERE id = $1', [id]);
  }
  await db.query('DELETE FROM subject_groups WHERE subject_id = $1', [subjectId]);
  for (const gid of originalBindings) {
    await db.query(
      'INSERT INTO subject_groups (subject_id, group_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [subjectId, gid]
    );
  }
  if (server) {
    server.close();
    server.closeAllConnections();
  }
  await db.end();
});

describe('quiz.js: ошибка валидации формы теста', { skip: SKIP }, () => {
  test('повторный показ формы (400), а не 500 (MAX_DESCRIPTION_LENGTH)', async () => {
    const res = await postForm(`/subjects/${subjectId}/topics?quiz=1`, {
      assignment_mode: 'quiz',
      title: '',
      quiz_json: '{}',
    });
    assert.equal(res.status, 400);
    const html = await res.text();
    assert.ok(html.includes('Укажите название темы'), 'форма показывает ошибку валидации');
  });
});

describe('content-topics.js: экранирование materialsData', { skip: SKIP }, () => {
  test('название с </script> не обрывает JSON-блок и не даёт XSS', async () => {
    const evilTitle = '</script><script>alert(1)</script>';
    const create = await postForm(`/subjects/${subjectId}/topics`, {
      title: evilTitle,
      assignment_mode: 'none_no_hw',
      status: 'published',
    });
    assert.equal(create.status, 302, 'тема создана');
    const topic = await dbOne(
      'SELECT id FROM topics WHERE subject_id = $1 AND title = $2',
      [subjectId, evilTitle]
    );
    assert.ok(topic, 'тема с таким названием сохранена');
    createdTopicIds.push(topic.id);

    const page = await fetch(base + `/subjects/${subjectId}/topics`, {
      headers: { cookie },
    });
    assert.equal(page.status, 200);
    const html = await page.text();
    const m = html.match(
      /<script type="application\/json" id="materials-data">([\s\S]*?)<\/script>/
    );
    assert.ok(m, 'JSON-блок materials-data найден');
    assert.ok(!m[1].includes('</script'), 'внутри блока нет литерала </script');
    const data = JSON.parse(m[1]);
    assert.ok(
      data.topics.some((t) => t.title === evilTitle),
      'название темы round-trip через JSON'
    );
  });
});

describe('content.js: привязки групп предмета', { skip: SKIP }, () => {
  test('снятие всех галочек отвязывает группы без 500 (пустой IN)', async () => {
    const bind = await postForm(`/subjects/${subjectId}/groups`, {
      group_ids: String(groupId),
    });
    assert.equal(bind.status, 302, 'привязка сохранена');

    const unbind = await postForm(`/subjects/${subjectId}/groups`, {});
    assert.equal(unbind.status, 302, 'пустой список accepted, не 500');
    const left = await dbOne(
      'SELECT COUNT(*)::int AS c FROM subject_groups WHERE subject_id = $1',
      [subjectId]
    );
    assert.equal(left.c, 0, 'все привязки удалены');
  });
});
