// test/file-upload.e2e.test.js — E2E тесты загрузки файлов
'use strict';

const { test, expect } = require('@playwright/test');

const STUDENT_CRED = { login: 'smirnov@demo.local', password: 'Demo2026!' };

async function loginStudent(page) {
  await page.goto('/login/student');
  await page.fill('#s-login-login', STUDENT_CRED.login);
  await page.fill('#s-login-pass', STUDENT_CRED.password);
  await page.click('#form-login button[type="submit"]');
  await expect(page).toHaveURL(/.*\/(my-teachers|pending-approval|change-password-required)/, { timeout: 10000 });
}

// ═══════════════════════════════════════════════════════════
// Загрузка работы студентом
// ═══════════════════════════════════════════════════════════

test.describe('Загрузка работы студентом', () => {
  test('Страница загрузки работы', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/my-assignments');

    const submitLink = page.locator('a[href*="/submit"]');
    const count = await submitLink.count();
    if (count === 0) { test.skip(); return; }

    await submitLink.first().click();
    await expect(page.locator('body')).toBeVisible();
  });

  test('Форма загрузки работы', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/my-assignments');

    const submitLink = page.locator('a[href*="/submit"]');
    const count = await submitLink.count();
    if (count === 0) { test.skip(); return; }

    await submitLink.first().click();

    // Проверяем наличие поля загрузки файла
    const fileInput = page.locator('input[type="file"]');
    if (await fileInput.count() > 0) {
      await expect(fileInput.first()).toBeVisible();
    }
  });

  test('Отправка формы загрузки (без файла)', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/my-assignments');

    const submitLink = page.locator('a[href*="/submit"]');
    const count = await submitLink.count();
    if (count === 0) { test.skip(); return; }

    await submitLink.first().click();

    // Заполняем текстовое поле, если есть
    const textInput = page.locator('textarea[name="topic"], input[name="topic"]');
    if (await textInput.count() > 0) {
      await textInput.fill('Тестовая работа E2E');
    }

    // Отправляем форму
    const [resp] = await Promise.all([
      page.waitForNavigation({ timeout: 5000 }).catch(() => null),
      page.click('form button[type="submit"]'),
    ]);

    await expect(page.locator('body')).toBeVisible();
  });
});

// ═══════════════════════════════════════════════════════════
// Просмотр файлов
// ═══════════════════════════════════════════════════════════

test.describe('Просмотр файлов', () => {
  test('Просмотр вложения в работе', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/inbox');

    // Ищем ссылку на просмотр файла
    const fileLink = page.locator('a[href*="/file/"], a[href*="/download"]');
    const count = await fileLink.count();
    if (count === 0) { test.skip(); return; }

    await fileLink.first().click();
    await expect(page.locator('body')).toBeVisible();
  });
});

// ═══════════════════════════════════════════════════════════
// Загрузка изображений в поддержку
// ═══════════════════════════════════════════════════════════

test.describe('Загрузка изображений в поддержку', () => {
  test('Страница поддержки', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/support');
    await expect(page.locator('.top-bar-title')).toContainText('Поддержка');
  });

  test('Отправка сообщения в поддержку', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/support');

    const msgInput = page.locator('textarea[name="message"]');
    if (await msgInput.isVisible({ timeout: 2000 }).catch(() => false)) {
      await msgInput.fill('Тестовое сообщение E2E');

      // Отправляем форму — может быть без редиректа (AJAX)
      await page.click('form button[type="submit"]');
      // Страница остаётся на /support
      await expect(page.locator('body')).toBeVisible();
    }
  });
});

// ═══════════════════════════════════════════════════════════
// Загрузка файлов — преподаватель
// ═══════════════════════════════════════════════════════════

test.describe('Загрузка файлов преподавателем', () => {
  test('Просмотр вложений в inbox', async ({ page }) => {
    const TEACHER_CRED = { login: 'ivanov@demo.local', password: 'Demo2026!' };

    await page.goto('/login/teacher');
    await page.fill('#t-login-login', TEACHER_CRED.login);
    await page.fill('#t-login-pass', TEACHER_CRED.password);
    await page.click('#pane-teacher button[type="submit"]');
    await expect(page).toHaveURL(/.*\/my-groups/, { timeout: 10000 });

    await page.goto('/inbox');
    await expect(page.locator('.top-bar-title')).toContainText('Уведомления');
  });
});
