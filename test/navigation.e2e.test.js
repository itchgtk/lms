// test/navigation.e2e.test.js — E2E тесты навигации и меню
'use strict';

const { test, expect } = require('@playwright/test');
const db = require('../database');

const STUDENT_CRED = { login: 'smirnov@demo.local', password: 'Demo2026!' };
const TEACHER_CRED = { login: 'ivanov@demo.local', password: 'Demo2026!' };
const ADMIN_CRED = { login: 'admin', password: 'admin' };

async function loginStudent(page) {
  await page.goto('/login/student');
  await page.fill('#s-login-login', STUDENT_CRED.login);
  await page.fill('#s-login-pass', STUDENT_CRED.password);
  await page.click('#form-login button[type="submit"]');
  await expect(page).toHaveURL(/.*\/(my-teachers|pending-approval|change-password-required)/, { timeout: 10000 });
}

async function loginTeacher(page) {
  await page.goto('/login/teacher');
  await page.fill('#t-login-login', TEACHER_CRED.login);
  await page.fill('#t-login-pass', TEACHER_CRED.password);
  await page.click('#pane-teacher button[type="submit"]');
  await expect(page).toHaveURL(/.*\/my-groups/, { timeout: 10000 });
}

async function loginAdmin(page) {
  await page.goto('/admin/login');
  await page.fill('#admin-name', ADMIN_CRED.login);
  await page.fill('#admin-password', ADMIN_CRED.password);
  await page.click('form[action="/admin/login"] button[type="submit"]');
  await expect(page).toHaveURL(/.*\/admin/, { timeout: 10000 });
}

// ═══════════════════════════════════════════════════════════
// Навигация — студент
// ═══════════════════════════════════════════════════════════

test.describe('Навигация студента', () => {
  test.beforeEach(async ({ page }) => {
    await loginStudent(page);
  });

  test('Навигация: Мои преподаватели', async ({ page }) => {
    await page.goto('/my-teachers');
    await expect(page.locator('.top-bar-title')).toContainText('Мои преподаватели');
  });

  test('Навигация: Мои предметы', async ({ page }) => {
    await page.goto('/my-subjects');
    await expect(page.locator('.top-bar-title')).toContainText('Мои предметы');
  });

  test('Навигация: Мои задания', async ({ page }) => {
    await page.goto('/my-assignments');
    await expect(page.locator('.top-bar-title')).toContainText('Мои задания');
  });

  test('Навигация: Уведомления', async ({ page }) => {
    await page.goto('/my-inbox');
    await expect(page.locator('.top-bar-title')).toContainText('Уведомления');
  });

  test('Навигация: Групповые чаты', async ({ page }) => {
    await page.goto('/my-chats');
    await expect(page.locator('.top-bar-title')).toContainText('Групповые чаты');
  });

  test('Навигация: Объявления', async ({ page }) => {
    await page.goto('/my-announcements');
    await expect(page.locator('.top-bar-title')).toContainText('Объявления');
  });

  test('Навигация: Встречи', async ({ page }) => {
    await page.goto('/my-meetings');
    await expect(page.locator('.top-bar-title')).toContainText('Видеовстречи');
  });

  test('Навигация: Поддержка', async ({ page }) => {
    await page.goto('/support');
    await expect(page.locator('.top-bar-title')).toContainText('Поддержка');
  });

  test('Навигация: Профиль', async ({ page }) => {
    await page.goto('/my-profile');
    await expect(page.locator('.top-bar-title')).toContainText('Профиль');
  });

  test('Навигация: Помощь', async ({ page }) => {
    await page.goto('/help');
    await expect(page.locator('.top-bar-title')).toContainText('Помощь');
  });

  test('Навигация: Обратная связь', async ({ page }) => {
    await page.goto('/feedback');
    await expect(page.locator('.top-bar-title')).toContainText('Обратная связь');
  });
});

// ═══════════════════════════════════════════════════════════
// Навигация — преподаватель
// ═══════════════════════════════════════════════════════════

test.describe('Навигация преподавателя', () => {
  test.beforeEach(async ({ page }) => {
    await loginTeacher(page);
  });

  test('Навигация: Все группы', async ({ page }) => {
    await page.goto('/my-groups');
    await expect(page.locator('.top-bar-title')).toContainText('Мои группы');
  });

  test('Навигация: Мои предметы', async ({ page }) => {
    await page.goto('/subjects');
    await expect(page.locator('.top-bar-title')).toContainText('Мои предметы');
  });

  test('Навигация: Уведомления', async ({ page }) => {
    await page.goto('/inbox');
    await expect(page.locator('.top-bar-title')).toContainText('Уведомления');
  });

  test('Навигация: Чаты', async ({ page }) => {
    await page.goto('/my-group-chats');
    await expect(page.locator('.top-bar-title')).toContainText('Групповые чаты');
  });

  test('Навигация: Объявления', async ({ page }) => {
    await page.goto('/my-group-announcements');
    await expect(page.locator('.top-bar-title')).toContainText('Объявления');
  });

  test('Навигация: Встречи', async ({ page }) => {
    await page.goto('/meetings');
    await expect(page.locator('.top-bar-title')).toContainText('Видеовстречи');
  });

  test('Навигация: Корзина', async ({ page }) => {
    await page.goto('/trash');
    await expect(page.locator('.top-bar-title')).toContainText('Корзина');
  });

  test('Навигация: Профиль', async ({ page }) => {
    await page.goto('/my-profile');
    await expect(page.locator('.top-bar-title')).toContainText('Профиль');
  });

  test('Навигация: Помощь', async ({ page }) => {
    await page.goto('/help');
    await expect(page.locator('.top-bar-title')).toContainText('Помощь');
  });
});

// ═══════════════════════════════════════════════════════════
// Навигация — администратор
// ═══════════════════════════════════════════════════════════

test.describe('Навигация администратора', () => {
  test.beforeEach(async ({ page }) => {
    await loginAdmin(page);
  });

  test('Навигация: Панель', async ({ page }) => {
    await page.goto('/admin');
    await expect(page.locator('.top-bar-title')).toContainText('Админка');
  });

  test('Навигация: Студенты', async ({ page }) => {
    await page.goto('/admin/students');
    await expect(page.locator('.top-bar-title')).toContainText('Студенты');
  });

  test('Навигация: Преподаватели', async ({ page }) => {
    await page.goto('/admin/teachers');
    await expect(page.locator('.top-bar-title')).toContainText('Преподаватели');
  });

  test('Навигация: Группы', async ({ page }) => {
    await page.goto('/admin/groups');
    await expect(page.locator('.top-bar-title')).toContainText('Группы');
  });

  test('Навигация: Предметы', async ({ page }) => {
    await page.goto('/admin/subjects');
    await expect(page.locator('.top-bar-title')).toContainText('Все предметы');
  });

  test('Навигация: Работы', async ({ page }) => {
    await page.goto('/admin/works');
    await expect(page.locator('.top-bar-title')).toContainText('Все работы');
  });

  test('Навигация: Сообщения', async ({ page }) => {
    await page.goto('/admin/support');
    await expect(page.locator('.top-bar-title')).toContainText('Обращения в поддержку');
  });

  test('Навигация: Поддержка', async ({ page }) => {
    await page.goto('/admin/support');
    await expect(page.locator('.top-bar-title')).toContainText('Обращения в поддержку');
  });

  test('Навигация: Настройки', async ({ page }) => {
    await page.goto('/admin/settings');
    await expect(page.locator('.top-bar-title')).toContainText('Настройки');
  });

  test('Навигация: Сессии', async ({ page }) => {
    await page.goto('/admin/sessions');
    await expect(page.locator('.top-bar-title')).toContainText('Активные сессии');
  });

  test('Навигация: Импорт / Экспорт', async ({ page }) => {
    await page.goto('/admin/import-export');
    await expect(page.locator('.top-bar-title')).toContainText('Импорт и экспорт');
  });

  test('Навигация: Корзина', async ({ page }) => {
    await page.goto('/admin/trash');
    await expect(page.locator('.top-bar-title')).toContainText('Корзина');
  });

  test('Навигация: Профиль', async ({ page }) => {
    await page.goto('/admin/profile');
    await expect(page.locator('.top-bar-title')).toContainText('Профиль');
  });

  test('Навигация: Одобрения', async ({ page }) => {
    await page.goto('/admin/approvals');
    await expect(page.locator('.top-bar-title')).toContainText('Заявки на регистрацию');
  });

  test('Навигация: Slow log', async ({ page }) => {
    await page.goto('/admin/slow-log');
    await expect(page.locator('.top-bar-title')).toContainText('Slow-log');
  });

  test('Навигация: Audit', async ({ page }) => {
    await page.goto('/admin/audit');
    await expect(page.locator('.top-bar-title')).toContainText('Аудит');
  });
});
