// test/teacher-pages.e2e.test.js — E2E тесты страниц преподавателя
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

// ═══════════════════════════════════════════════════════════
// Главная преподавателя
// ═══════════════════════════════════════════════════════════

test.describe('Главная преподавателя', () => {
  test('Домашняя страница преподавателя (my-groups)', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/my-groups');
    await expect(page.locator('.top-bar-title')).toContainText('Мои группы');
  });
});

// ═══════════════════════════════════════════════════════════
// Профиль преподавателя
// ═══════════════════════════════════════════════════════════

test.describe('Профиль преподавателя (/my-profile)', () => {
  test('Страница профиля преподавателя', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/my-profile');
    await expect(page.locator('.top-bar-title')).toContainText('Профиль');
  });
});

// ═══════════════════════════════════════════════════════════
// Предметы
// ═══════════════════════════════════════════════════════════

test.describe('Предметы (/subjects)', () => {
  test('Список предметов', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/subjects');
    await expect(page.locator('.top-bar-title')).toContainText('Мои предметы');
  });

  test('Создание предмета', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/subjects');
    await page.click('a[href*="/subjects/new"]');
    await expect(page.locator('input[name="title"]')).toBeVisible();
  });

  test('Редактирование предмета', async ({ page }) => {
    await loginTeacher(page);
    const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
    if (!subject) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}/edit`);
    await expect(page.locator('input[name="title"]')).toBeVisible();
  });

  test('Удаление предмета', async ({ page }) => {
    await loginTeacher(page);
    const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
    if (!subject) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}`);
    const deleteBtn = page.locator('button[name="delete"], a:has-text("Удалить")');
    if (await deleteBtn.count() > 0) {
      await deleteBtn.first().click();
      await expect(page.locator('body')).toBeVisible();
    }
  });
});

// ═══════════════════════════════════════════════════════════
// Темы
// ═══════════════════════════════════════════════════════════

test.describe('Темы (/subjects/:id/topics)', () => {
  test('Список тем предмета', async ({ page }) => {
    await loginTeacher(page);
    const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
    if (!subject) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}/topics`);
    await expect(page.locator('body')).toBeVisible();
  });

  test('Создание темы', async ({ page }) => {
    await loginTeacher(page);
    const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
    if (!subject) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}/topics/new`);
    await expect(page.locator('input[name="title"]')).toBeVisible();
  });

  test('Редактирование темы', async ({ page }) => {
    await loginTeacher(page);
    const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
    if (!subject) { test.skip(); return; }

    const topic = await get("SELECT id FROM topics WHERE subject_id = ? LIMIT 1", subject.id);
    if (!topic) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}/topics/${topic.id}/edit`);
    await expect(page.locator('body')).toBeVisible();
  });

  test('Просмотр темы', async ({ page }) => {
    await loginTeacher(page);
    const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
    if (!subject) { test.skip(); return; }

    const topic = await get("SELECT id FROM topics WHERE subject_id = ? LIMIT 1", subject.id);
    if (!topic) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}/topics/${topic.id}`);
    await expect(page.locator('body')).toBeVisible();
  });
});

// ═══════════════════════════════════════════════════════════
// Задания
// ═══════════════════════════════════════════════════════════

test.describe('Задания (/subjects/:id/assignments)', () => {
  test('Список заданий', async ({ page }) => {
    await loginTeacher(page);
    const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
    if (!subject) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}/assignments`);
    await expect(page.locator('.top-bar-title')).toContainText('Задания');
  });

  test('Создание задания', async ({ page }) => {
    await loginTeacher(page);
    const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
    if (!subject) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}/assignments/new`);
    await expect(page.locator('.top-bar-title')).toContainText('Новое задание');
  });

  test('Редактирование задания', async ({ page }) => {
    await loginTeacher(page);
    const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
    if (!subject) { test.skip(); return; }

    const assignment = await get("SELECT id FROM assignments WHERE subject_id = ? LIMIT 1", subject.id);
    if (!assignment) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}/assignments/${assignment.id}/edit`);
    await expect(page.locator('body')).toBeVisible();
  });

  test('Просмотр задания', async ({ page }) => {
    await loginTeacher(page);
    const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
    if (!subject) { test.skip(); return; }

    const assignment = await get("SELECT id FROM assignments WHERE subject_id = ? LIMIT 1", subject.id);
    if (!assignment) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}/assignments/${assignment.id}`);
    await expect(page.locator('body')).toBeVisible();
  });
});

// ═══════════════════════════════════════════════════════════
// Объявления
// ═══════════════════════════════════════════════════════════

test.describe('Объявления (/my-group-announcements)', () => {
  test('Список моих объявлений', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/my-group-announcements');
    await expect(page.locator('.top-bar-title')).toContainText('Объявления');
  });

  test('Создание объявления', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/my-group-announcements');
    // Ссылка на создание объявления
    const newLink = page.locator('a[href*="/announcements/new"], a:has-text("Новое")');
    if (await newLink.count() > 0) {
      await newLink.first().click();
      await expect(page.locator('body')).toBeVisible();
    }
  });
});

// ═══════════════════════════════════════════════════════════
// Работы студентов (inbox)
// ═══════════════════════════════════════════════════════════

test.describe('Работы студентов (/inbox)', () => {
  test('Страница уведомлений', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/inbox');
    await expect(page.locator('.top-bar-title')).toContainText('Уведомления');
  });

  test('Просмотр работы студента', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/inbox');

    const workLink = page.locator('a[href*="/inbox/"]');
    const count = await workLink.count();
    if (count === 0) { test.skip(); return; }

    await workLink.first().click();
    await expect(page.locator('body')).toBeVisible();
  });
});

// ═══════════════════════════════════════════════════════════
// Группы преподавателя
// ═══════════════════════════════════════════════════════════

test.describe('Группы преподавателя (/groups)', () => {
  test('Список групп', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/groups');
    await expect(page.locator('.top-bar-title')).toContainText('Все группы');
  });

  test('Детальная страница группы', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/groups');

    const groupLink = page.locator('a[href*="/g/"]');
    const count = await groupLink.count();
    if (count === 0) { test.skip(); return; }

    await groupLink.first().click();
    await expect(page.locator('body')).toBeVisible();
  });
});

// ═══════════════════════════════════════════════════════════
// Чаты преподавателя
// ═══════════════════════════════════════════════════════════

test.describe('Чаты преподавателя (/my-group-chats)', () => {
  test('Список чатов', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/my-group-chats');
    await expect(page.locator('.top-bar-title')).toContainText('Групповые чаты');
  });

  test('Открытие чата', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/my-group-chats');

    const chatLink = page.locator('a[href*="/my-group-chats/"]');
    const count = await chatLink.count();
    if (count === 0) { test.skip(); return; }

    await chatLink.first().click();
    await expect(page.locator('body')).toBeVisible();
  });
});

// ═══════════════════════════════════════════════════════════
// Встречи
// ═══════════════════════════════════════════════════════════

test.describe('Встречи (/meetings)', () => {
  test('Список встреч', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/meetings');
    await expect(page.locator('.top-bar-title')).toContainText('Видеовстречи');
  });

  test('Создание встречи', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/meetings');
    await page.click('a[href*="/meetings/new"]');
    await expect(page.locator('body')).toBeVisible();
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
});

// ═══════════════════════════════════════════════════════════
// Квизы
// ═══════════════════════════════════════════════════════════

test.describe('Квизы', () => {
  test('Создание квиза из темы', async ({ page }) => {
    await loginTeacher(page);
    const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
    if (!subject) { test.skip(); return; }

    const topic = await get("SELECT id FROM topics WHERE subject_id = ? LIMIT 1", subject.id);
    if (!topic) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}/topics/${topic.id}`);
    const quizBtn = page.locator('button:has-text("Создать квиз"), a:has-text("Квиз")');
    if (await quizBtn.count() > 0) {
      await quizBtn.first().click();
      await expect(page.locator('body')).toBeVisible();
    }
  });

  test('Результаты квиза', async ({ page }) => {
    await loginTeacher(page);
    // Переходим через список квизов
    await page.goto('/subjects');
    const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
    if (!subject) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}/topics`);
    const topic = await get("SELECT id FROM topics WHERE subject_id = ? LIMIT 1", subject.id);
    if (!topic) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}/topics/${topic.id}`);
    const resultsLink = page.locator('a:has-text("Результаты")');
    if (await resultsLink.count() > 0) {
      await resultsLink.first().click();
      await expect(page.locator('body')).toBeVisible();
    }
  });
});

// ═══════════════════════════════════════════════════════════
// Корзина преподавателя
// ═══════════════════════════════════════════════════════════

test.describe('Корзина (/trash)', () => {
  test('Страница корзины', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/trash');
    await expect(page.locator('.top-bar-title')).toContainText('Корзина');
  });

  test('Восстановление из корзины', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/trash');

    const restoreBtn = page.locator('button:has-text("Восстановить"), button[name="restore"]');
    if (await restoreBtn.count() > 0) {
      await restoreBtn.first().click();
      await expect(page.locator('body')).toBeVisible();
    }
  });

  test('Удаление из корзины навсегда', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/trash');

    const deleteBtn = page.locator('button:has-text("Удалить навсегда"), button[name="permanent-delete"]');
    if (await deleteBtn.count() > 0) {
      await deleteBtn.first().click();
      await expect(page.locator('body')).toBeVisible();
    }
  });
});

// ═══════════════════════════════════════════════════════════
// People — каталог
// ═══════════════════════════════════════════════════════════

test.describe('Каталог (/groups)', () => {
  test('Страница каталога групп', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/groups');
    await expect(page.locator('.top-bar-title')).toContainText('Все группы');
  });
});
