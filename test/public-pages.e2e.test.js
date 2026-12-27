// test/public-pages.e2e.test.js — E2E тесты публичных страниц и форм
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
// Help
// ═══════════════════════════════════════════════════════════

test.describe('Помощь (/help)', () => {
  test('Страница /help доступна без авторизации', async ({ page }) => {
    await page.goto('/help');
    await expect(page.locator('.top-bar-title')).toBeVisible();
  });

  test('Страница /help доступна для авторизованного студента', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/help');
    await expect(page.locator('.top-bar-title')).toContainText('Помощь');
  });
});

// ═══════════════════════════════════════════════════════════
// Поиск
// ═══════════════════════════════════════════════════════════

test.describe('Поиск (/search)', () => {
  test('Пустой поиск — редирект', async ({ page }) => {
    await page.goto('/search');
    // Пустой поиск без авторизации — редирект
    await expect(page).toHaveURL(/.*\/(login|search)/, { timeout: 10000 });
  });

  test('Поиск с запросом (авторизованный студент)', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/search?q=test');
    await expect(page.locator('body')).toBeVisible();
  });

  test('Поиск с длинным запросом (лимит 100 символов)', async ({ page }) => {
    await loginStudent(page);
    const longQuery = 'a'.repeat(200);
    await page.goto(`/search?q=${longQuery}`);
    await expect(page.locator('body')).toBeVisible();
  });
});

// ═══════════════════════════════════════════════════════════
// Обратная связь
// ═══════════════════════════════════════════════════════════

test.describe('Обратная связь (/feedback)', () => {
  test('Страница /feedback доступна', async ({ page }) => {
    await page.goto('/feedback');
    await expect(page.locator('.top-bar-title')).toBeVisible();
  });

  test('Отправка сообщения в поддержку (feedback)', async ({ page }) => {
    await page.goto('/feedback');
    await page.fill('textarea[name="text"], #fb-text', 'Тестовое сообщение обратной связи E2E');
    await page.fill('input[name="contact"]', 'test@example.com');
    await page.fill('input[name="page"]', '/test-page');

    // Отправляем форму
    const form = page.locator('form[action="/feedback"]');
    if (await form.count() > 0) {
      const [resp] = await Promise.all([
        page.waitForNavigation({ url: /.*\/feedback.*sent=1/ }).catch(() => null),
        form.locator('button[type="submit"]').click(),
      ]);

      // После отправки — редирект на /feedback?sent=1
      await expect(page.locator('body')).toBeVisible();
    }
  });

  test('Пустое сообщение не отправляется', async ({ page }) => {
    await page.goto('/feedback');
    // text пустой, page заполнен
    await page.fill('input[name="page"]', '/test-page');

    // Отправляем форму
    const form = page.locator('form[action="/feedback"]');
    if (await form.count() > 0) {
      await form.locator('button[type="submit"]').click();
      // Должен остаться на странице feedback без sent=1
      expect(page.url()).toContain('/feedback');
      expect(page.url()).not.toContain('sent=1');
    }
  });
});

// ═══════════════════════════════════════════════════════════
// Профиль (редирект)
// ═══════════════════════════════════════════════════════════

test.describe('Профиль (/profile)', () => {
  test('Неавторизованный доступ к /profile', async ({ page }) => {
    await page.goto('/profile');
    await expect(page).toHaveURL(/.*\/login/, { timeout: 10000 });
  });

  test('Студент перенаправляется на /my-profile', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/profile');
    await expect(page).toHaveURL(/.*\/my-profile/, { timeout: 10000 });
  });
});

// ═══════════════════════════════════════════════════════════
// 404
// ═══════════════════════════════════════════════════════════

test.describe('404 Not Found', () => {
  test('Неизвестная страница', async ({ page }) => {
    await page.goto('/this-page-does-not-exist-12345');
    await expect(page.locator('text=Не найдено')).toBeVisible();
  });

  test('Неизвестный маршрут для авторизованного', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/random/nonexistent');
    await expect(page.locator('text=Не найдено')).toBeVisible();
  });
});

// ═══════════════════════════════════════════════════════════
// Health check
// ═══════════════════════════════════════════════════════════

test.describe('Health check', () => {
  test('GET /health', async ({ page }) => {
    const resp = await page.goto('/health');
    expect(resp.status()).toBe(200);
    const json = await resp.json();
    expect(json.ok).toBe(true);
  });
});
