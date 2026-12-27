// test/student-actions.e2e.test.js — E2E тесты действий студента
'use strict';

const { test, expect } = require('@playwright/test');

const DEMO = { login: 'smirnov@demo.local', password: 'Demo2026!' };

async function loginStudent(page) {
  await page.goto('/login/student');
  await page.fill('#s-login-login', DEMO.login);
  await page.fill('#s-login-pass', DEMO.password);
  await page.click('#form-login button[type="submit"]');
  await expect(page).toHaveURL(/.*\/(my-teachers|pending-approval|change-password-required)/, { timeout: 10000 });
}

test.describe('Действия студента', () => {
  test.beforeEach(async ({ page }) => {
    await loginStudent(page);
  });

  // ─── Отправка сообщения в поддержку ─────────────────────────

  test('Отправка сообщения в поддержку', async ({ page }) => {
    await page.goto('/support');
    await expect(page.locator('.top-bar-title')).toContainText('Поддержка');

    await page.fill('#support-msg', 'Тестовое сообщение E2E от студента.');

    const [response] = await Promise.all([
      page.waitForNavigation({ url: /.*\/support/ }),
      page.click('#supportForm button.btn-success'),
    ]);

    await expect(page.locator('.top-bar-title')).toContainText('Поддержка');
  });

  // ─── Чат с преподавателем ────────────────────────────────────

  test('Чат с преподавателем', async ({ page }) => {
    await page.goto('/my-chats');
    await expect(page.locator('.top-bar-title')).toContainText('Групповые чаты');

    const firstChat = page.locator('a[href*="/my-chats/"]');
    const chatCount = await firstChat.count();
    if (chatCount === 0) { test.skip(); return; }

    await firstChat.first().click();
    await expect(page.locator('body')).toBeVisible();
  });

  // ─── Отправка сообщения в чат ───────────────────────────────

  test('Отправка сообщения в чат', async ({ page }) => {
    await page.goto('/my-chats');
    await expect(page.locator('.top-bar-title')).toContainText('Групповые чаты');

    const firstChat = page.locator('a[href*="/my-chats/"]');
    const chatCount = await firstChat.count();
    if (chatCount === 0) { test.skip(); return; }

    await firstChat.first().click();
    const messageInput = page.locator('textarea[name="message"]');
    await expect(messageInput).toBeVisible();
    const text = `Тестовое сообщение E2E ${Date.now()}`;
    await messageInput.fill(text);
    const form = messageInput.locator('xpath=ancestor::form');
    const [response] = await Promise.all([
      page.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith('/messages')),
      form.locator('button[type="submit"]').click(),
    ]);
    expect(response.status()).toBe(302);
    await expect(page.locator('.message-text').filter({ hasText: text })).toBeVisible();
  });

  // ─── Просмотр объявления ────────────────────────────────────

  test('Просмотр объявлений', async ({ page }) => {
    await page.goto('/my-announcements');
    await expect(page.locator('.top-bar-title')).toContainText('Объявления');
  });

  // ─── Просмотр всех заданий ──────────────────────────────────

  test('Просмотр моих заданий', async ({ page }) => {
    await page.goto('/my-assignments');
    await expect(page.locator('.top-bar-title')).toContainText('Мои задания');
  });

  // ─── Просмотр предметов ─────────────────────────────────────

  test('Просмотр предметов', async ({ page }) => {
    await page.goto('/my-subjects');
    await expect(page.locator('.top-bar-title')).toContainText('Мои предметы');
  });
});
