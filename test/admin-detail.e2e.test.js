// test/admin-detail.e2e.test.js — E2E тесты detail-страниц админки
'use strict';

const { test, expect } = require('@playwright/test');
const { get } = require('./db-helpers');

const ADMIN = { login: 'admin', password: 'admin' };

async function loginAdmin(page) {
  await page.goto('/admin/login');
  await page.fill('#admin-name', ADMIN.login);
  await page.fill('#admin-password', ADMIN.password);
  await page.click('form[action="/admin/login"] button[type="submit"]');
  await expect(page).toHaveURL(/.*\/admin/, { timeout: 10000 });
}

/**
 * Найти первую запись в таблице и вернуть ID из второй ячейки (ID).
 * Возвращает null если записей нет.
 */
async function findFirstId(page, tableSelector = 'table.data-table') {
  const tbody = page.locator(`${tableSelector} tbody tr`);
  const count = await tbody.count();
  if (count === 0) return null;
  // Вторая ячейка (index 1) — ID (первая — чекбокс)
  const idCell = tbody.first().locator('td').nth(1);
  const text = (await idCell.textContent()).trim();
  return text || null;
}

// ─── Группа → Студенты ──────────────────────────────────────────

test.describe('Detail: Группа → Студенты', () => {
  test.beforeEach(async ({ page }) => {
    await loginAdmin(page);
  });

  test('Открыть страницу группы', async ({ page }) => {
    await page.goto('/admin/groups');
    await expect(page.locator('.top-bar-title')).toContainText('Группы');

    const groupId = await findFirstId(page);
    if (!groupId) { test.skip(); return; }

    await page.goto(`/admin/groups/${groupId}`);
    // URL содержит /admin/groups/:id
    await expect(page.locator('h1.top-bar-title')).toContainText('Группа');
  });

  test('На странице группы видна сводка', async ({ page }) => {
    await page.goto('/admin/groups');
    const groupId = await findFirstId(page);
    if (!groupId) { test.skip(); return; }

    await page.goto(`/admin/groups/${groupId}`);

    // Сводка с плитками
    await expect(page.locator('.stats-grid')).toBeVisible();
    await expect(page.locator('.stat-label')).toContainText(['Студентов', 'Преподавателей', 'Предметов', 'Работ', 'Объявлений']);
  });

  test('Поиск студентов группы', async ({ page }) => {
    await page.goto('/admin/groups');
    const groupId = await findFirstId(page);
    if (!groupId) { test.skip(); return; }

    await page.goto(`/admin/groups/${groupId}`);

    // Форма поиска существует
    await expect(page.locator('input[name="q"]')).toBeVisible();

    // Поиск — форма отправляется, страница загружается
    await page.fill('input[name="q"]', 'test');
    await page.click('button[type="submit"]');
    await expect(page.locator('body')).toBeVisible();
  });

  test('Кнопка "Подробнее" в модалке группы', async ({ page }) => {
    await page.goto('/admin/groups');
    const groupId = await findFirstId(page);
    if (!groupId) { test.skip(); return; }

    // Клик по модалке
    await page.click('button[data-modal-open="group-modal-' + groupId + '"]');
    await expect(page.locator('.modal-dialog')).toBeVisible();

    // Кнопка "Подробнее" ведёт на detail
    const detailLink = page.locator('.modal a:has-text("Подробнее")');
    await expect(detailLink).toBeVisible();
    await expect(detailLink).toHaveAttribute('href', '/admin/groups/' + groupId);
  });
});

// ─── Преподаватель → Группы + Предметы ──────────────────────────

test.describe('Detail: Преподаватель → Группы + Предметы', () => {
  test.beforeEach(async ({ page }) => {
    await loginAdmin(page);
  });

  test('Открыть страницу преподавателя', async ({ page }) => {
    await page.goto('/admin/teachers');
    await expect(page.locator('.top-bar-title')).toContainText('Преподаватели');

    const teacherId = await findFirstId(page);
    if (!teacherId) { test.skip(); return; }

    await page.goto(`/admin/teachers/${teacherId}`);
    await expect(page.locator('h1.top-bar-title')).toContainText('Преподаватель');
  });

  test('На странице преподавателя видны группы и предметы', async ({ page }) => {
    await page.goto('/admin/teachers');
    const teacherId = await findFirstId(page);
    if (!teacherId) { test.skip(); return; }

    await page.goto(`/admin/teachers/${teacherId}`);

    // Секции: Сводка + Группы + Предметы
    await expect(page.locator('section.card')).toHaveCount(3);
  });

  test('Поиск групп преподавателя', async ({ page }) => {
    await page.goto('/admin/teachers');
    const teacherId = await findFirstId(page);
    if (!teacherId) { test.skip(); return; }

    await page.goto(`/admin/teachers/${teacherId}`);
    // Форма поиска групп (первая)
    await expect(page.locator('input[name="q"]').first()).toBeVisible();
    const qInput = page.locator('input[name="q"]').first();
    await qInput.fill('test');
    await page.locator('button[type="submit"]').first().click();
    // Страница загружена
    await expect(page.locator('body')).toBeVisible();
  });
});

// ─── Студент → Работы ───────────────────────────────────────────

test.describe('Detail: Студент → Работы', () => {
  test.beforeEach(async ({ page }) => {
    await loginAdmin(page);
  });

  test('Открыть страницу студента', async ({ page }) => {
    await page.goto('/admin/students');
    await expect(page.locator('.top-bar-title')).toContainText('Студенты');

    const studentId = await findFirstId(page);
    if (!studentId) { test.skip(); return; }

    await page.goto(`/admin/students/${studentId}`);
    await expect(page.locator('h1.top-bar-title')).toContainText('Студент');
  });

  test('На странице студента видна сводка', async ({ page }) => {
    await page.goto('/admin/students');
    const studentId = await findFirstId(page);
    if (!studentId) { test.skip(); return; }

    await page.goto(`/admin/students/${studentId}`);

    await expect(page.locator('.info-list')).toBeVisible();
    // В сводке есть ссылка на группу
    const groupLink = page.locator('.info-list a.link-button');
    await expect(groupLink).toBeVisible();
  });
});

// ─── Предмет → Темы + Группы ────────────────────────────────────

test.describe('Detail: Предмет → Темы + Группы', () => {
  test.beforeEach(async ({ page }) => {
    await loginAdmin(page);
  });

  test('Открыть страницу предмета', async ({ page }) => {
    await page.goto('/admin/subjects');
    await expect(page.locator('.top-bar-title')).toContainText('Все предметы');

    const subjectId = await findFirstId(page);
    if (!subjectId) { test.skip(); return; }

    await page.goto(`/admin/subjects/${subjectId}`);
    await expect(page.locator('h1.top-bar-title')).toContainText('Предмет');
  });

  test('На странице предмета видны темы и группы', async ({ page }) => {
    await page.goto('/admin/subjects');
    const subjectId = await findFirstId(page);
    if (!subjectId) { test.skip(); return; }

    await page.goto(`/admin/subjects/${subjectId}`);

    // Секции: Сводка + Темы + Группы
    await expect(page.locator('section.card')).toHaveCount(3);
  });
});

// ─── Работа → Детальная страница ─────────────────────────────────

test.describe('Detail: Работа', () => {
  test.beforeEach(async ({ page }) => {
    await loginAdmin(page);
  });

  test('Открыть страницу работы', async ({ page }) => {
    await page.goto('/admin/works');
    await expect(page.locator('.top-bar-title')).toContainText('Все работы');

    const workId = await findFirstId(page);
    if (!workId) { test.skip(); return; }

    // Клик по модалке
    await page.click('button[data-modal-open="work-modal-' + workId + '"]');
    await expect(page.locator('.modal-dialog')).toBeVisible();

    // Кнопка "Подробнее"
    const detailLink = page.locator('.modal a:has-text("Подробнее")');
    await expect(detailLink).toBeVisible();
    await expect(detailLink).toHaveAttribute('href', '/admin/works/' + workId);

    await detailLink.click();
    await expect(page.locator('h1.top-bar-title')).toBeVisible();
  });

  test('На странице работы видна информация', async ({ page }) => {
    await page.goto('/admin/works');
    const workId = await findFirstId(page);
    if (!workId) { test.skip(); return; }

    await page.goto(`/admin/works/${workId}`);

    await expect(page.locator('.info-list')).toBeVisible();
    // В сводке есть ссылки на студента, группу, преподавателя
    await expect(page.locator('.info-list a.link-button')).toHaveCount(3);
  });
});

// ─── Breadcrumb навигация ───────────────────────────────────────

test.describe('Breadcrumb навигация', () => {
  test.beforeEach(async ({ page }) => {
    await loginAdmin(page);
  });

  test('Breadcrumb: Группа', async ({ page }) => {
    await page.goto('/admin/groups');
    const groupId = await findFirstId(page);
    if (!groupId) { test.skip(); return; }

    await page.goto(`/admin/groups/${groupId}`);

    // Кнопка "← Назад к группам"
    const backLink = page.locator('.top-bar-actions a:has-text("Назад")');
    await expect(backLink).toBeVisible();
    await expect(backLink).toHaveAttribute('href', '/admin/groups');
  });

  test('Breadcrumb: Преподаватель', async ({ page }) => {
    await page.goto('/admin/teachers');
    const teacherId = await findFirstId(page);
    if (!teacherId) { test.skip(); return; }

    await page.goto(`/admin/teachers/${teacherId}`);

    const backLink = page.locator('.top-bar-actions a:has-text("Назад")');
    await expect(backLink).toBeVisible();
    await expect(backLink).toHaveAttribute('href', '/admin/teachers');
  });
});
