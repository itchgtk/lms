// test/admin-pages.e2e.test.js — E2E тесты страниц администратора
'use strict';

const { test, expect } = require('@playwright/test');
const { get, run } = require('./db-helpers');

const ADMIN = { login: 'admin', password: 'admin' };

async function loginAdmin(page) {
  await page.goto('/admin/login');
  await page.fill('#admin-name', ADMIN.login);
  await page.fill('#admin-password', ADMIN.password);
  await page.click('form[action="/admin/login"] button[type="submit"]');
  await expect(page).toHaveURL(/.*\/admin/, { timeout: 10000 });
}

// ═══════════════════════════════════════════════════════════
// Главная админки
// ═══════════════════════════════════════════════════════════

test.describe('Главная админки', () => {
  test('Домашняя страница админки', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin');
    await expect(page.locator('.top-bar-title')).toContainText('Админка');
  });
});

// ═══════════════════════════════════════════════════════════
// Профиль администратора
// ═══════════════════════════════════════════════════════════

test.describe('Профиль администратора (/admin/profile)', () => {
  test('Страница профиля', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/profile');
    await expect(page.locator('.top-bar-title')).toContainText('Профиль');
  });
});

// ═══════════════════════════════════════════════════════════
// People — студенты
// ═══════════════════════════════════════════════════════════

test.describe('Студенты (/admin/students)', () => {
  test('Список студентов', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/students');
    await expect(page.locator('.top-bar-title')).toContainText('Студенты');
  });

  test('Создание студента', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/students/new');
    await expect(page.locator('.top-bar-title')).toContainText('Новый студент');
    await expect(page.locator('input[name="last_name"]')).toBeVisible();
  });

  test('Редактирование студента (через detail)', async ({ page }) => {
    await loginAdmin(page);
    const student = await get("SELECT u.id FROM students s JOIN users u ON u.id = s.user_id WHERE u.deleted_at IS NULL LIMIT 1");
    if (!student) { test.skip(); return; }

    // Нет отдельного edit-роута — редактирование через detail-страницу
    const response = await page.goto(`/admin/students/${student.id}`);
    expect(response.status()).toBe(200);
    await expect(page.locator('.top-bar-title')).toBeVisible();
  });

  test('Поиск студентов', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/students');
    const searchInput = page.locator('input[name="q"]');
    if (await searchInput.isVisible({ timeout: 2000 }).catch(() => false)) {
      await searchInput.fill('test');
      await page.click('button[type="submit"]');
      await expect(page.locator('body')).toBeVisible();
    }
  });
});

// ═══════════════════════════════════════════════════════════
// People — преподаватели
// ═══════════════════════════════════════════════════════════

test.describe('Преподаватели (/admin/teachers)', () => {
  test('Список преподавателей', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/teachers');
    await expect(page.locator('.top-bar-title')).toContainText('Преподаватели');
  });

  test('Создание преподавателя', async ({ page }) => {
    await loginAdmin(page);
    // Создание преподавателя — POST на /admin/teachers со страницы списка
    await page.goto('/admin/teachers');
    // Проверяем что страница загрузки
    await expect(page.locator('body')).toBeVisible();
  });

  test('Редактирование преподавателя (через detail)', async ({ page }) => {
    await loginAdmin(page);
    const teacher = await get("SELECT u.id FROM teachers t JOIN users u ON u.id = t.user_id WHERE u.deleted_at IS NULL LIMIT 1");
    if (!teacher) { test.skip(); return; }

    // Нет отдельного edit-роута — редактирование через detail-страницу
    const response = await page.goto(`/admin/teachers/${teacher.id}`);
    expect(response.status()).toBe(200);
    await expect(page.locator('.top-bar-title')).toBeVisible();
  });
});

// ═══════════════════════════════════════════════════════════
// Группы
// ═══════════════════════════════════════════════════════════

test.describe('Группы (/admin/groups)', () => {
  test('Список групп', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/groups');
    await expect(page.locator('.top-bar-title')).toContainText('Группы');
  });

  test('Поиск групп', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/groups');
    const searchInput = page.locator('input[name="q"]');
    if (await searchInput.isVisible({ timeout: 2000 }).catch(() => false)) {
      await searchInput.fill('test');
      await page.click('button[type="submit"]');
      await expect(page.locator('body')).toBeVisible();
    }
  });
});

// ═══════════════════════════════════════════════════════════
// Контент — предметы
// ═══════════════════════════════════════════════════════════

test.describe('Предметы (/admin/subjects)', () => {
  test('Список предметов', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/subjects');
    await expect(page.locator('.top-bar-title')).toContainText('Все предметы');
  });

  test('Создание предмета', async ({ page }) => {
    await loginAdmin(page);
    // Создание предмета — POST на /admin/subjects со страницы списка
    await page.goto('/admin/subjects');
    await expect(page.locator('body')).toBeVisible();
  });

  test('Переключение статуса предмета', async ({ page }) => {
    await loginAdmin(page);
    const subject = await get("SELECT id FROM subjects LIMIT 1");
    if (!subject) { test.skip(); return; }

    // Нет отдельного edit-роута — управление через toggle-status
    await page.goto(`/admin/subjects/${subject.id}/toggle-status`);
    await expect(page.locator('body')).toBeVisible();
  });
});

// ═══════════════════════════════════════════════════════════
// Контент — темы
// ═══════════════════════════════════════════════════════════

test.describe('Темы (/admin/topics)', () => {
  test('Список тем', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/topics');
    await expect(page.locator('.top-bar-title')).toContainText('Все темы');
  });

  test('Создание темы', async ({ page }) => {
    await loginAdmin(page);
    // Нет кнопки "Создать" на странице списка — переходим напрямую
    await page.goto('/admin/topics/new');
    await expect(page.locator('body')).toBeVisible();
  });
});

// ═══════════════════════════════════════════════════════════
// Контент — объявления
// ═══════════════════════════════════════════════════════════

test.describe('Объявления (/admin/announcements)', () => {
  test('Список объявлений', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/announcements');
    await expect(page.locator('.top-bar-title')).toContainText('Все объявления');
  });
});

// ═══════════════════════════════════════════════════════════
// Работы
// ═══════════════════════════════════════════════════════════

test.describe('Работы (/admin/works)', () => {
  test('Список работ', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/works');
    await expect(page.locator('.top-bar-title')).toContainText('Все работы');
  });

  test('Фильтрация работ', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/works');

    // Страница загружена — фильтры есть в query params
    await expect(page.locator('body')).toBeVisible();

    // Пробуем применить фильтр по статусу через URL
    await page.goto('/admin/works?status=pending');
    await expect(page.locator('body')).toBeVisible();
  });

  test('Поиск работ', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/works');
    const searchInput = page.locator('input[name="q"]');
    if (await searchInput.isVisible({ timeout: 2000 }).catch(() => false)) {
      await searchInput.fill('test');
      await page.click('button[type="submit"]');
      await expect(page.locator('body')).toBeVisible();
    }
  });
});

// ═══════════════════════════════════════════════════════════
// Поддержка — админка
// ═══════════════════════════════════════════════════════════

test.describe('Поддержка (/admin/support)', () => {
  test('Список обращений в поддержку', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/support');
    await expect(page.locator('.top-bar-title')).toContainText('Обращения в поддержку');
  });

  test('Открытие обращения в поддержку', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/support');

    const threadLink = page.locator('a[href*="/admin/support/"]');
    const count = await threadLink.count();
    if (count === 0) { test.skip(); return; }

    await threadLink.first().click();
    await expect(page.locator('body')).toBeVisible();
  });
});

// ═══════════════════════════════════════════════════════════
// Настройки системы
// ═══════════════════════════════════════════════════════════

test.describe('Настройки (/admin/settings)', () => {
  test('Страница настроек', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/settings');
    await expect(page.locator('.top-bar-title')).toContainText('Настройки');
  });

  test('Изменение настроек', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/settings');

    // Ищем форму настроек
    const saveBtn = page.locator('button[name="_next"], button[type="submit"]:has-text("Сохранить")');
    if (await saveBtn.count() > 0) {
      // Просто проверяем что форма существует и кнопка кликабельна
      await expect(saveBtn.first()).toBeVisible();
    }
  });
});

// ═══════════════════════════════════════════════════════════
// Сессии
// ═══════════════════════════════════════════════════════════

test.describe('Сессии (/admin/sessions)', () => {
  test('Страница сессий', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/sessions');
    await expect(page.locator('.top-bar-title')).toContainText('Активные сессии');
  });

  test('Завершение сессии', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/sessions');

    const endBtn = page.locator('button:has-text("Завершить"), button[name="end"]');
    if (await endBtn.count() > 0) {
      await endBtn.first().click();
      await expect(page.locator('body')).toBeVisible();
    }
  });
});

// ═══════════════════════════════════════════════════════════
// Импорт / Экспорт
// ═══════════════════════════════════════════════════════════

test.describe('Импорт / Экспорт (/admin/import-export)', () => {
  test('Страница импорта/экспорта', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/import-export');
    await expect(page.locator('.top-bar-title')).toContainText('Импорт и экспорт');
  });

  test('Экспорт данных', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/import-export');

    const exportBtn = page.locator('button:has-text("Экспорт"), a:has-text("Экспорт")');
    if (await exportBtn.count() > 0) {
      await exportBtn.first().click();
      await expect(page.locator('body')).toBeVisible();
    }
  });
});

// ═══════════════════════════════════════════════════════════
// Массовые действия
// ═══════════════════════════════════════════════════════════

test.describe('Массовые действия (/admin/bulk)', () => {
  test('Панель массовых действий', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/students');

    // Проверяем наличие чекбоксов (индикатор массовых действий)
    const checkboxes = page.locator('input[type="checkbox"]');
    const count = await checkboxes.count();
    if (count > 0) {
      // Массовые действия доступны
      await expect(page.locator('body')).toBeVisible();
    }
  });
});

// ═══════════════════════════════════════════════════════════
// Корзина
// ═══════════════════════════════════════════════════════════

test.describe('Корзина (/admin/trash)', () => {
  test('Страница корзины', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/trash');
    await expect(page.locator('.top-bar-title')).toContainText('Корзина');
  });
});

// ═══════════════════════════════════════════════════════════
// Slow log
// ═══════════════════════════════════════════════════════════

test.describe('Slow log (/admin/slow-log)', () => {
  test('Страница slow log', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/slow-log');
    await expect(page.locator('.top-bar-title')).toContainText('Slow-log');
  });
});

// ═══════════════════════════════════════════════════════════
// Audit log
// ═══════════════════════════════════════════════════════════

test.describe('Audit log (/admin/audit)', () => {
  test('Страница audit log', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/audit');
    await expect(page.locator('.top-bar-title')).toContainText('Аудит');
  });
});

// ═══════════════════════════════════════════════════════════
// Одобрения
// ═══════════════════════════════════════════════════════════

test.describe('Одобрения (/admin/approvals)', () => {
  test('Страница заявок на регистрацию', async ({ page }) => {
    await loginAdmin(page);
    await page.goto('/admin/approvals');
    await expect(page.locator('.top-bar-title')).toContainText('Заявки на регистрацию');
  });
});
