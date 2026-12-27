/**
 * @file Конфигурация демо-пользователей и групп.
 * @module config/demo-users
 */
'use strict';

// Единый источник демо-пользователей. Используется:
//   • database/seed-demo.js         — что создавать при старте;
//   • config/index.js               — DEMO_TEACHER / DEMO_STUDENT / DEMO_USERS;
//   • views/auth/login.txt          — список кнопок «Демо-вход»;
//   • routes/auth.js                — проверка, что логин входит в справочник.
//
// «Основные» демо-пользователи (config.DEMO_TEACHER / config.DEMO_STUDENT) —
// это первые в списке соответствующей роли:
//   преподаватель ivanov@demo.local
//   студент       smirnov@demo.local
// Пароль у всех — Demo2026!.

const DEMO_GROUPS = [
  '[Демо] ИС-21',
];

const DEMO_USERS = [
  {
    role: 'teacher',
    login: 'ivanov@demo.local',
    password: 'Demo2026!',
    last_name: 'Иванов',
    first_name: 'Иван',
    middle_name: 'Иванович',
    teacher_groups: ['[Демо] ИС-21'],
    subject: { title: '[Демо] Математика', description: 'Алгебра, геометрия, начала математического анализа.' },
    lecture_files: ['test.pdf', 'test.docx'],
    assignment_files: ['test.docx'],
    submission_files: ['test.pdf', 'test.zip'],
  },

  {
    role: 'student',
    login: 'smirnov@demo.local',
    password: 'Demo2026!',
    last_name: 'Смирнов',
    first_name: 'Дмитрий',
    middle_name: 'Андреевич',
    group: '[Демо] ИС-21',
  },
];

function demoUsersByRole(role) {
  return DEMO_USERS.filter((u) => u.role === role);
}

function findDemoUser(role, login) {
  const l = String(login || '').trim();
  if (!l) return null;
  return DEMO_USERS.find((u) => u.role === role && u.login === l) || null;
}

function fullName(u) {
  if (!u) return '';
  return [u.last_name, u.first_name, u.middle_name].filter(Boolean).join(' ');
}

module.exports = {
  DEMO_GROUPS,
  DEMO_USERS,
  demoUsersByRole,
  findDemoUser,
  fullName,
};