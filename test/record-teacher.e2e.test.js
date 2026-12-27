// test/record-teacher.e2e.test.js — Сценарий для записи видеоинструкций преподавателя
'use strict';

const { test, expect } = require('@playwright/test');
const { get } = require('./db-helpers');

const DEMO = { login: 'ivanov@demo.local', password: 'Demo2026!' };

/**
 * Логин преподавателя — не показывается в видео.
 */
async function loginTeacher(page) {
  await page.goto('/login/teacher');
  await page.fill('#t-login-login', DEMO.login);
  await page.fill('#t-login-pass', DEMO.password);
  await page.click('#pane-teacher button[type="submit"]');
  await expect(page).toHaveURL(/.*\/my-groups/, { timeout: 10000 });
}

/**
 * Пауза для ориентации.
 */
async function pause(page, ms = 2500) {
  await page.waitForTimeout(ms);
}

/**
 * Клик с паузой перед действием.
 */
async function clickWithPause(page, selector, ms = 2000) {
  await page.locator(selector).scrollIntoViewIfNeeded();
  await pause(page, ms);
  await page.locator(selector).click();
  await pause(page, 1500);
}

// ═══════════════════════════════════════════════════════════
// 1. Главная страница преподавателя
// ═══════════════════════════════════════════════════════════

test('1 — Главная: Мои группы', async ({ page }) => {
  await loginTeacher(page);
  await pause(page, 3000);
  // На главной уже "Мои группы" — просто показываем страницу
  await expect(page.locator('.top-bar-title')).toContainText('Мои группы');
  await pause(page, 3000);
});

// ═══════════════════════════════════════════════════════════
// 2. Каталог групп
// ═══════════════════════════════════════════════════════════

test('2 — Каталог групп', async ({ page }) => {
  await loginTeacher(page);
  await pause(page, 3000);
  await clickWithPause(page, 'a[href="/groups"]');
});

// ═══════════════════════════════════════════════════════════
// 3. Предметы
// ═══════════════════════════════════════════════════════════

test('3 — Мои предметы', async ({ page }) => {
  await loginTeacher(page);
  await pause(page, 3000);
  await clickWithPause(page, 'a[href="/subjects"]');
});

test('4 — Создание предмета', async ({ page }) => {
  await loginTeacher(page);
  await pause(page, 3000);
  await clickWithPause(page, 'a[href="/subjects"]');
  await pause(page, 2500);
  await clickWithPause(page, 'a[href*="/subjects/new"]');
  await pause(page, 3000);
});

// ═══════════════════════════════════════════════════════════
// 5. Темы
// ═══════════════════════════════════════════════════════════

test('5 — Темы предмета', async ({ page }) => {
  await loginTeacher(page);
  await pause(page, 3000);
  await clickWithPause(page, 'a[href="/subjects"]');
  await pause(page, 2500);
  const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
  if (!subject) { test.skip(); return; }

  await clickWithPause(page, `a[href="/subjects/${subject.id}/topics"]`);
});
