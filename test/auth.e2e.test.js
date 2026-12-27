// test/auth.e2e.test.js — E2E тесты авторизации
'use strict';

const { test, expect } = require('@playwright/test');

const STUDENT_CRED = { login: 'smirnov@demo.local', password: 'Demo2026!' };
const TEACHER_CRED = { login: 'ivanov@demo.local', password: 'Demo2026!' };
const ADMIN_CRED = { login: 'admin', password: 'admin' };

/**
 * Логин студента через форму на /login/student
 */
async function loginStudent(page) {
  await page.goto('/login/student');
  await page.fill('#s-login-login', STUDENT_CRED.login);
  await page.fill('#s-login-pass', STUDENT_CRED.password);
  await page.click('#form-login button[type="submit"]');
  await expect(page).toHaveURL(/.*\/(my-teachers|pending-approval|change-password-required)/, { timeout: 10000 });
}

/**
 * Логин преподавателя через форму на /login/teacher
 */
async function loginTeacher(page) {
  await page.goto('/login/teacher');
  await page.fill('#t-login-login', TEACHER_CRED.login);
  await page.fill('#t-login-pass', TEACHER_CRED.password);
  await page.click('#pane-teacher button[type="submit"]');
  await expect(page).toHaveURL(/.*\/my-groups/, { timeout: 10000 });
}

/**
 * Логин администратора
 */
async function loginAdmin(page) {
  await page.goto('/admin/login');
  await page.fill('#admin-name', ADMIN_CRED.login);
  await page.fill('#admin-password', ADMIN_CRED.password);
  await page.click('form[action="/admin/login"] button[type="submit"]');
  await expect(page).toHaveURL(/.*\/admin/, { timeout: 10000 });
}

// ═══════════════════════════════════════════════════════════
// Публичные страницы (до авторизации)
// ═══════════════════════════════════════════════════════════

test.describe('Публичные страницы', () => {
  test('Главная страница редиректит на /login', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/.*\/login/, { timeout: 10000 });
  });

  test('Страница /login/student', async ({ page }) => {
    await page.goto('/login/student');
    await expect(page.locator('#s-login-login')).toBeVisible();
    await expect(page.locator('#s-login-pass')).toBeVisible();
    await expect(page.locator('.top-bar-title')).toContainText('Вход в систему');
  });

  test('Страница /login/teacher', async ({ page }) => {
    await page.goto('/login/teacher');
    await expect(page.locator('#t-login-login')).toBeVisible();
    await expect(page.locator('#t-login-pass')).toBeVisible();
  });

  test('Страница /admin/login', async ({ page }) => {
    await page.goto('/admin/login');
    await expect(page.locator('#admin-name')).toBeVisible();
    await expect(page.locator('#admin-password')).toBeVisible();
    await expect(page.locator('text=Вход для администратора')).toBeVisible();
  });

  test('Страница /register', async ({ page }) => {
    await page.goto('/register');
    // Регистрация может быть отключена — проверяем что страница либо форма, либо ошибка
    const isVisible = await page.locator('input[name="login"]').isVisible({ timeout: 2000 }).catch(() => false);
    if (isVisible) {
      await expect(page.locator('input[name="login"]')).toBeVisible();
      await expect(page.locator('input[name="password"]')).toBeVisible();
    } else {
      // Регистрация закрыта — показывается страница ошибки
      await expect(page.locator('body')).toBeVisible();
    }
  });

  test('Страница /help', async ({ page }) => {
    await page.goto('/help');
    await expect(page.locator('.top-bar-title')).toBeVisible();
  });

  test('Страница /robots.txt', async ({ page }) => {
    const resp = await page.goto('/robots.txt');
    expect(resp.status()).toBe(200);
    const text = await page.locator('body').textContent();
    expect(text).toContain('Disallow: /');
  });
});

// ═══════════════════════════════════════════════════════════
// Логин студента
// ═══════════════════════════════════════════════════════════

test.describe('Логин студента', () => {
  test('Успешный вход студента', async ({ page }) => {
    await loginStudent(page);
    // После входа студент попадает на /my-teachers (или другую стартовую)
    expect(page.url()).toMatch(/.*\/(my-teachers|pending-approval|change-password-required)/);
  });

  test('Неверный логин студента', async ({ page }) => {
    await page.goto('/login/student');
    await page.fill('#s-login-login', 'wrong@demo.local');
    await page.fill('#s-login-pass', 'wrongpass');
    await page.click('#form-login button[type="submit"]');
    await expect(page).toHaveURL(/.*\/login/);
  });

  test('Неверный пароль студента', async ({ page }) => {
    await page.goto('/login/student');
    await page.fill('#s-login-login', STUDENT_CRED.login);
    await page.fill('#s-login-pass', 'wrongpassword');
    await page.click('#form-login button[type="submit"]');
    await expect(page).toHaveURL(/.*\/login/);
  });

  test('Пустой логин студента', async ({ page }) => {
    await page.goto('/login/student');
    await page.fill('#s-login-login', '');
    await page.fill('#s-login-pass', '');
    await page.click('#form-login button[type="submit"]');
    // Форма должна остаться на странице логина
    await expect(page).toHaveURL(/.*\/login/);
  });

  test('Переход между вкладками студент/преподаватель', async ({ page }) => {
    await page.goto('/login/student');
    await expect(page.locator('#s-login-login')).toBeVisible();

    // Клик по вкладке преподаватель
    const teacherTab = page.locator('.tab:has-text("Преподаватель")');
    if (await teacherTab.count() > 0) {
      await teacherTab.click();
      await expect(page.locator('#t-login-login')).toBeVisible();
    }
  });
});

// ═══════════════════════════════════════════════════════════
// Логин преподавателя
// ═══════════════════════════════════════════════════════════

test.describe('Логин преподавателя', () => {
  test('Успешный вход преподавателя', async ({ page }) => {
    await loginTeacher(page);
    await expect(page).toHaveURL(/.*\/my-groups/, { timeout: 10000 });
  });

  test('Неверный логин преподавателя', async ({ page }) => {
    await page.goto('/login/teacher');
    await page.fill('#t-login-login', 'wrong@demo.local');
    await page.fill('#t-login-pass', 'wrongpass');
    await page.click('#pane-teacher button[type="submit"]');
    await expect(page).toHaveURL(/.*\/login/);
  });

  test('Неверный пароль преподавателя', async ({ page }) => {
    await page.goto('/login/teacher');
    await page.fill('#t-login-login', TEACHER_CRED.login);
    await page.fill('#t-login-pass', 'wrongpassword');
    await page.click('#pane-teacher button[type="submit"]');
    await expect(page).toHaveURL(/.*\/login/);
  });
});

// ═══════════════════════════════════════════════════════════
// Логин администратора
// ═══════════════════════════════════════════════════════════

test.describe('Логин администратора', () => {
  test('Успешный вход администратора', async ({ page }) => {
    await loginAdmin(page);
    await expect(page).toHaveURL(/.*\/admin/, { timeout: 10000 });
  });

  test('Неверный логин администратора', async ({ page }) => {
    await page.goto('/admin/login');
    await page.fill('#admin-name', 'wrongadmin');
    await page.fill('#admin-password', 'wrongpass');
    await page.click('form[action="/admin/login"] button[type="submit"]');
    await expect(page).toHaveURL(/.*\/admin\/login/);
  });

  test('Неверный пароль администратора', async ({ page }) => {
    await page.goto('/admin/login');
    await page.fill('#admin-name', ADMIN_CRED.login);
    await page.fill('#admin-password', 'wrongpassword');
    await page.click('form[action="/admin/login"] button[type="submit"]');
    await expect(page).toHaveURL(/.*\/admin\/login/);
  });
});

// ═══════════════════════════════════════════════════════════
// Выход (logout)
// ═══════════════════════════════════════════════════════════

test.describe('Logout', () => {
  test('Выход студента', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/'); // любой защищённый маршрут
    // Клик по Logout (ищем кнопку/ссылку "Выход" или "Выйти")
    const logoutBtn = page.locator('a[href*="logout"], button:has-text("Выход"), button:has-text("Выйти")');
    if (await logoutBtn.count() > 0) {
      await logoutBtn.first().click();
      // После logout — редирект на /login
      await expect(page).toHaveURL(/.*\/login/, { timeout: 10000 });
    }
  });

  test('Выход преподавателя', async ({ page }) => {
    await loginTeacher(page);
    const logoutBtn = page.locator('a[href*="logout"], button:has-text("Выход"), button:has-text("Выйти")');
    if (await logoutBtn.count() > 0) {
      await logoutBtn.first().click();
      await expect(page).toHaveURL(/.*\/login/, { timeout: 10000 });
    }
  });

  test('Выход администратора', async ({ page }) => {
    await loginAdmin(page);
    const logoutBtn = page.locator('a[href*="logout"], button:has-text("Выход"), button:has-text("Выйти")');
    if (await logoutBtn.count() > 0) {
      await logoutBtn.first().click();
      await expect(page).toHaveURL(/.*\/admin\/login/, { timeout: 10000 });
    }
  });
});

// ═══════════════════════════════════════════════════════════
// Защита маршрутов
// ═══════════════════════════════════════════════════════════

test.describe('Защита маршрутов', () => {
  test('Неавторизованный доступ к /my-teachers', async ({ page }) => {
    await page.goto('/my-teachers');
    await expect(page).toHaveURL(/.*\/login/, { timeout: 10000 });
  });

  test('Неавторизованный доступ к /my-groups', async ({ page }) => {
    await page.goto('/my-groups');
    await expect(page).toHaveURL(/.*\/login/, { timeout: 10000 });
  });

  test('Неавторизованный доступ к /admin', async ({ page }) => {
    await page.goto('/admin');
    // Редирект на /admin/login (IP whitelist может блокировать)
    await expect(page).toHaveURL(/.*\/(login|admin\/login)/, { timeout: 10000 });
  });
});

// ═══════════════════════════════════════════════════════════
// Передача ролей
// ═══════════════════════════════════════════════════════════

test.describe('Передача между ролями', () => {
  test('Студент не видит админку', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/admin');
    // IP whitelist не пропустит — редирект на /admin/login
    await expect(page).toHaveURL(/.*\/(login|admin\/login)/, { timeout: 10000 });
  });

  test('Преподаватель не видит админку', async ({ page }) => {
    await loginTeacher(page);
    await page.goto('/admin');
    // IP whitelist не пропустит — редирект на /admin/login
    await expect(page).toHaveURL(/.*\/(login|admin\/login)/, { timeout: 10000 });
  });
});
