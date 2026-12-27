// test/teacher-actions.e2e.test.js — E2E тесты действий преподавателя
'use strict';

const { test, expect } = require('@playwright/test');
const { get, run } = require('./db-helpers');

const DEMO = { login: 'ivanov@demo.local', password: 'Demo2026!' };

async function loginTeacher(page) {
  await page.goto('/login/teacher');
  await page.fill('#t-login-login', DEMO.login);
  await page.fill('#t-login-pass', DEMO.password);
  await page.click('#pane-teacher button[type="submit"]');
  await expect(page).toHaveURL(/.*\/my-groups/, { timeout: 10000 });
}

// Cleanup созданных объектов
async function cleanup() {
  try {
    await run("DELETE FROM subjects WHERE title LIKE 'Тестовый%'");
    await run("DELETE FROM topics WHERE title LIKE 'Тестовая%'");
    await run("DELETE FROM assignments WHERE title LIKE 'Тестовое%'");
    await run("DELETE FROM group_announcements WHERE title LIKE 'Тестовое%'");
  } catch (e) { /* ignore */ }
}

test.afterAll(async () => {
  await cleanup();
});

test.describe('Действия преподавателя', () => {
  test.beforeEach(async ({ page }) => {
    await loginTeacher(page);
  });

  // ─── Создание предмета ─────────────────────────────────────

  test('Создание предмета', async ({ page }) => {
    await page.goto('/subjects');
    await expect(page.locator('.top-bar-title')).toContainText('Мои предметы');

    await page.click('a[href*="/subjects/new"]');
    await expect(page.locator('input[name="title"]')).toBeVisible();

    await page.fill('input[name="title"]', 'Тестовый предмет E2E');
    await page.fill('textarea[name="description"]', 'Описание предмета');
    
    const [response] = await Promise.all([
      page.waitForNavigation({ url: /.*\/subjects\/\d+\/topics/ }),
      page.click('button[name="_next"][value="topics"]'),
    ]);
    
    await expect(page).toHaveURL(/.*\/subjects\/\d+\/topics/);
  });

  // ─── Создание темы ──────────────────────────────────────────

  test('Создание темы', async ({ page }) => {
    const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
    if (!subject) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}/topics/new`);
    await expect(page.locator('body')).toBeVisible();
    await expect(page.locator('input[name="title"]')).toBeVisible();

    await page.fill('input[name="title"]', 'Тестовая тема E2E');

    const [response] = await Promise.all([
      page.waitForNavigation({ url: /.*\/subjects\/\d+\/topics/ }),
      page.click('button[name="_action"][value="open"]'),
    ]);
    
    await expect(page).toHaveURL(/.*\/subjects\/\d+\/topics/);
  });

  // ─── Создание задания ───────────────────────────────────────

  test('Создание задания', async ({ page }) => {
    const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
    if (!subject) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}/assignments/new`);
    await expect(page.locator('.top-bar-title')).toContainText('Новое задание');
    await expect(page.locator('input[name="title"]')).toBeVisible();

    await page.fill('input[name="title"]', 'Тестовое задание E2E');
    await page.fill('textarea[name="description"]', 'Описание задания');
    await page.fill('input[name="external_url"]', 'https://example.com/material');
    const [rejected] = await Promise.all([
      page.waitForNavigation(),
      page.click('button[name="_action"][value="open"]'),
    ]);
    expect(rejected.status()).toBe(400);
    await expect(page.locator('.info-box-red')).toContainText('Ссылка на материалы пока не поддерживается');
    await expect(page.locator('input[name="title"]')).toHaveValue('Тестовое задание E2E');
    await page.fill('input[name="external_url"]', '');

    const [response] = await Promise.all([
      page.waitForNavigation({ url: /.*\/subjects\/\d+\/assignments/ }),
      page.click('button[name="_action"][value="open"]'),
    ]);

    expect(response.status()).toBe(200);
    await expect(page).toHaveURL(/\/subjects\/\d+\/assignments\/\d+\?created=1$/);
    await expect(page.locator('.top-bar-title')).toContainText('Тестовое задание E2E');

    const assignmentPath = new URL(page.url()).pathname;
    await page.goto(`${assignmentPath}/edit`);
    await page.fill('input[name="title"]', 'Тестовое задание E2E изменено');
    const [updated] = await Promise.all([
      page.waitForNavigation(),
      page.click('button[name="_action"][value="open"]'),
    ]);
    expect(updated.status()).toBe(200);
    await expect(page.locator('.top-bar-title')).toContainText('Тестовое задание E2E изменено');
  });

  // ─── Создание объявления ───────────────────────────────────

  test('Создание объявления', async ({ page }) => {
    const group = await get("SELECT id FROM groups WHERE name LIKE '[Демо]%' LIMIT 1");
    if (!group) { test.skip(); return; }

    await page.goto(`/g/${group.id}/announcements/new`);
    await expect(page.locator('body')).toBeVisible();
    await expect(page.locator('#ann-title')).toBeVisible();

    await page.fill('#ann-title', 'Тестовое объявление E2E');
    await page.fill('textarea[name="content"]', 'Содержание объявления');

    // Заполняем форму и кликаем submit
    const [response] = await Promise.all([
      page.waitForNavigation({ url: /.*\/announcements/ }),
      page.click('form[action*="/announcements"] button[type="submit"]'),
    ]);
    
    await expect(page).toHaveURL(/.*\/announcements.*created=1/);
  });

  // ─── Корзина ────────────────────────────────────────────────

  test('Корзина', async ({ page }) => {
    await page.goto('/trash');
    await expect(page.locator('.top-bar-title')).toContainText('Корзина');
  });

  // ─── Управление группой ────────────────────────────────────

  test('Управление группой', async ({ page }) => {
    await page.goto('/groups');
    await expect(page.locator('.top-bar-title')).toContainText('Все группы');

    const group = await get("SELECT id FROM groups WHERE name LIKE '[Демо]%' LIMIT 1");
    if (!group) { test.skip(); return; }

    await page.goto(`/g/${group.id}`);
    await expect(page.locator('body')).toBeVisible();
  });

  // ─── Проверка работы студента ──────────────────────────────

  test('Проверка работы студента', async ({ page }) => {
    await page.goto('/inbox');
    await expect(page.locator('.top-bar-title')).toContainText('Уведомления');
  });
});
