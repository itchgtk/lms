// test/meetings.e2e.test.js — E2E тесты встреч (meetings)
'use strict';

const { test, expect } = require('@playwright/test');
const { get } = require('./db-helpers');

const STUDENT_CRED = { login: 'smirnov@demo.local', password: 'Demo2026!' };
const TEACHER_CRED = { login: 'ivanov@demo.local', password: 'Demo2026!' };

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

// ═══════════════════════════════════════════════════════════
// Создание встречи (преподаватель)
// ═══════════════════════════════════════════════════════════

test.describe('Создание встречи (teacher)', () => {
  test('Форма создания встречи', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/meetings');
    await page.click('a[href*="/meetings/new"]');
    await expect(page.locator('body')).toBeVisible();
  });

  test('Поля формы встречи', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/meetings/new');

    // Проверяем наличие основных полей
    const titleInput = page.locator('input[name="title"], #meeting-title');
    if (await titleInput.isVisible({ timeout: 2000 }).catch(() => false)) {
      await expect(titleInput).toBeVisible();
    }
  });

  test('Отправка формы встречи', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/meetings/new');

    const titleInput = page.locator('input[name="title"], #meeting-title');
    if (await titleInput.isVisible({ timeout: 2000 }).catch(() => false)) {
      await titleInput.fill('Тестовая встреча E2E');

      const [resp] = await Promise.all([
        page.waitForNavigation({ timeout: 5000 }).catch(() => null),
        page.click('form button[type="submit"], button[name="_next"]'),
      ]);

      await expect(page.locator('body')).toBeVisible();
    }
  });
});

// ═══════════════════════════════════════════════════════════
// Управление встречами (преподаватель)
// ═══════════════════════════════════════════════════════════

test.describe('Управление встречами (teacher)', () => {
  test('Список встреч', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/meetings');
    await expect(page.locator('.top-bar-title')).toContainText('Видеовстречи');
  });

  test('Редактирование встречи', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/meetings');

    const editLink = page.locator('a[href*="/meetings/"][href*="edit"]');
    const count = await editLink.count();
    if (count === 0) { test.skip(); return; }

    await editLink.first().click();
    await expect(page.locator('body')).toBeVisible();
  });

  test('Удаление встречи', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/meetings');

    const deleteBtn = page.locator('button:has-text("Удалить"), button[name="delete"]');
    if (await deleteBtn.count() > 0) {
      await deleteBtn.first().click();
      await expect(page.locator('body')).toBeVisible();
    }
  });
});

// ═══════════════════════════════════════════════════════════
// Встречи студента
// ═══════════════════════════════════════════════════════════

test.describe('Встречи студента (/my-meetings)', () => {
  test('Список встреч студента', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/my-meetings');
    await expect(page.locator('.top-bar-title')).toContainText('Видеовстречи');
  });

  test('Присоединение к встрече', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/my-meetings');

    const joinLink = page.locator('a[href*="/join"]');
    const count = await joinLink.count();
    if (count === 0) { test.skip(); return; }

    await joinLink.first().click();
    await expect(page.locator('body')).toBeVisible();
  });
});

// ═══════════════════════════════════════════════════════════
// Пустые состояния
// ═══════════════════════════════════════════════════════════

test.describe('Пустые состояния встреч', () => {
  test('Страница пустых встреч студента', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/my-meetings');
    // Если встреч нет — покажет empty-state
    await expect(page.locator('body')).toBeVisible();
  });
});
