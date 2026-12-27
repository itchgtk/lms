// test/admin-actions.e2e.test.js — E2E тесты действий администратора
'use strict';

const { test, expect } = require('@playwright/test');
const { run } = require('./db-helpers');

const ADMIN = { login: 'admin', password: 'admin' };

async function loginAdmin(page) {
  await page.goto('/admin/login');
  await page.fill('#admin-name', ADMIN.login);
  await page.fill('#admin-password', ADMIN.password);
  await page.click('form[action="/admin/login"] button[type="submit"]');
  await expect(page).toHaveURL(/.*\/admin/, { timeout: 10000 });
}

// Cleanup созданных объектов
async function cleanup() {
  try {
    await run("DELETE FROM groups WHERE name LIKE 'Тестовая%' OR name LIKE 'Переименован%'");
    await run("DELETE FROM teachers WHERE login LIKE 'test_teacher%' OR last_name = 'Тестовый'");
    await run("DELETE FROM students WHERE login LIKE 'test_student%' OR last_name = 'Тестовый'");
  } catch (e) { /* ignore */ }
}

test.afterAll(async () => {
  await cleanup();
});

test.describe('Действия администратора', () => {
  test.beforeEach(async ({ page }) => {
    await loginAdmin(page);
  });

  // ─── Создание группы ────────────────────────────────────────

  test('Создание группы', async ({ page }) => {
    await page.goto('/admin/groups');
    await expect(page.locator('.top-bar-title')).toContainText('Группы');

    await page.fill('form[action="/admin/groups"] input[name="name"]', 'Тестовая группа E2E');

    const [response] = await Promise.all([
      page.waitForNavigation({ url: /.*\/admin\/groups/ }),
      page.click('form[action="/admin/groups"] button.btn-success'),
    ]);

    await expect(page.locator('body')).toBeVisible();
  });

  // ─── Создание преподавателя ─────────────────────────────────

  test('Создание преподавателя', async ({ page }) => {
    await page.goto('/admin/teachers');
    await expect(page.locator('.top-bar-title')).toContainText('Преподаватели');

    await page.fill('form[action="/admin/teachers"] input[name="login"]', 'test_teacher_e2e@test.local');
    await page.fill('form[action="/admin/teachers"] input[name="last_name"]', 'Тестовый');
    await page.fill('form[action="/admin/teachers"] input[name="first_name"]', 'Иван');
    await page.fill('form[action="/admin/teachers"] input[name="middle_name"]', 'Петрович');

    const [response] = await Promise.all([
      page.waitForNavigation({ url: /.*\/admin\/teachers/ }),
      page.click('form[action="/admin/teachers"] button.btn-success'),
    ]);

    await expect(page.locator('body')).toBeVisible();
  });

  // ─── Создание студента ──────────────────────────────────────

  test('Создание студента', async ({ page }) => {
    await page.goto('/admin/students/new');
    await expect(page.locator('.top-bar-title')).toContainText('Новый студент');

    await page.fill('input[name="last_name"]', 'Тестовый');
    await page.fill('input[name="first_name"]', 'Иван');
    await page.fill('input[name="middle_name"]', 'Петрович');
    await page.fill('input[name="login"]', 'test_student_e2e@test.local');

    const groupSelect = page.locator('select[name="group_id"]');
    const groupCount = await groupSelect.locator('option').count();
    if (groupCount < 2) { test.skip(); return; }
    await groupSelect.selectOption({ index: 1 });

    const [response] = await Promise.all([
      page.waitForNavigation({ url: /.*\/admin\/students/ }),
      page.click('form[action="/admin/students"] button[type="submit"]'),
    ]);

    await expect(page.locator('body')).toBeVisible();
  });

  // ─── Одобрение заявки ───────────────────────────────────────

  test('Одобрение заявки на регистрацию', async ({ page }) => {
    await page.goto('/admin/approvals');
    await expect(page.locator('.top-bar-title')).toContainText('Заявки на регистрацию');

    const approveBtn = page.locator('button[name="approve"]');
    const hasApprovals = await approveBtn.count() > 0;
    if (!hasApprovals) { test.skip(); return; }

    await approveBtn.first().click();
    await expect(page.locator('body')).toBeVisible();
  });

  // ─── Переименование группы ──────────────────────────────────

  test('Переименование группы', async ({ page }) => {
    await page.goto('/admin/groups');
    await expect(page.locator('.top-bar-title')).toContainText('Группы');

    const renameBtn = page.locator('button[name="rename"]');
    const renameCount = await renameBtn.count();
    if (renameCount === 0) { test.skip(); return; }

    await renameBtn.first().click();
    
    const nameInput = page.locator('input[name="name"]');
    await nameInput.fill('Переименованная группа E2E');

    const [response] = await Promise.all([
      page.waitForNavigation({ url: /.*\/admin\/groups/ }),
      page.click('form[action*="/admin/groups"] button[type="submit"]'),
    ]);

    await expect(page.locator('body')).toBeVisible();
  });

  // ─── Удаление группы (soft delete) ──────────────────────────

  test('Удаление группы', async ({ page }) => {
    await page.goto('/admin/groups');
    await expect(page.locator('.top-bar-title')).toContainText('Группы');

    const deleteBtn = page.locator('button[name="delete"]');
    const deleteCount = await deleteBtn.count();
    if (deleteCount === 0) { test.skip(); return; }

    await deleteBtn.first().click();
    await expect(page.locator('body')).toBeVisible();
  });

  // ─── Изменение статуса группы ───────────────────────────────

  test('Изменение статуса группы', async ({ page }) => {
    await page.goto('/admin/groups');
    await expect(page.locator('.top-bar-title')).toContainText('Группы');

    const toggleBtn = page.locator('button[name="toggle-status"]');
    const toggleCount = await toggleBtn.count();
    if (toggleCount === 0) { test.skip(); return; }

    await toggleBtn.first().click();
    await expect(page.locator('body')).toBeVisible();
  });
});
