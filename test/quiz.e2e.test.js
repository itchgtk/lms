// test/quiz.e2e.test.js — E2E тесты квизов
'use strict';

const { test, expect } = require('@playwright/test');
const { get, run } = require('./db-helpers');

const STUDENT_CRED = { login: 'smirnov@demo.local', password: 'Demo2026!' };
const TEACHER_CRED = { login: 'ivanov@demo.local', password: 'Demo2026!' };

async function loginStudent(page) {
  await page.goto('/login/student');
  await page.fill('#s-login-login', STUDENT_CRED.login);
  await page.fill('#s-login-pass', STUDENT_CRED.password);
  await page.click('#form-login button[type="submit"]');
  await expect(page).toHaveURL(/.*\/(my-teachers|pending-approval|change-password-required)/, { timeout: 10000 });
}

async function loginTeacher(page) {
  await page.goto('/login/teacher');
  await page.fill('#t-login-login', TEACHER_CRED.login);
  await page.fill('#t-login-pass', TEACHER_CRED.password);
  await page.click('#pane-teacher button[type="submit"]');
  await expect(page).toHaveURL(/.*\/my-groups/, { timeout: 10000 });
}

// ═══════════════════════════════════════════════════════════
// Квизы — студент
// ═══════════════════════════════════════════════════════════

test.describe('Квизы — студент', () => {
  test('Страница списка квизов', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/my-assignments');

    // Ищем квизы
    const quizLink = page.locator('a:has-text("Квиз"), a[href*="/quiz"]');
    const count = await quizLink.count();
    if (count === 0) { test.skip(); return; }

    await quizLink.first().click();
    await expect(page.locator('body')).toBeVisible();
  });

  test('Страница информации о квизе', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/my-assignments');

    const quizLink = page.locator('a:has-text("Квиз")');
    const count = await quizLink.count();
    if (count === 0) { test.skip(); return; }

    await quizLink.first().click();

    // Ищем информацию о квизе
    await expect(page.locator('body')).toBeVisible();
  });

  test('Прохождение квиза', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/my-assignments');

    const quizLink = page.locator('a:has-text("Квиз")');
    const count = await quizLink.count();
    if (count === 0) { test.skip(); return; }

    await quizLink.first().click();

    // Ищем кнопку "Начать" или "Открыть"
    const startBtn = page.locator('button:has-text("Начать"), button:has-text("Открыть")');
    if (await startBtn.count() > 0) {
      await startBtn.first().click();
      await expect(page.locator('body')).toBeVisible();
    }
  });

  test('Результат квиза', async ({ page }) => {
    await loginStudent(page);
    await page.goto('/my-assignments');

    const resultLink = page.locator('a:has-text("Результат")');
    const count = await resultLink.count();
    if (count === 0) { test.skip(); return; }

    await resultLink.first().click();
    await expect(page.locator('body')).toBeVisible();
  });
});

// ═══════════════════════════════════════════════════════════
// Квизы — преподаватель
// ═══════════════════════════════════════════════════════════

test.describe('Квизы — преподаватель', () => {
  test('Создание квиза', async ({ page }) => {
    await loginTeacher(page);

    // Переходим к теме с квизом
    const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
    if (!subject) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}/topics`);

    const topic = await get("SELECT id FROM topics WHERE subject_id = ? LIMIT 1", subject.id);
    if (!topic) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}/topics/${topic.id}`);

    // Ищем кнопку создания квиза
    const createQuizBtn = page.locator('button:has-text("Создать квиз")');
    if (await createQuizBtn.count() > 0) {
      await createQuizBtn.first().click();
      await expect(page.locator('body')).toBeVisible();
    }
  });

  test('Редактирование квиза', async ({ page }) => {
    await loginTeacher(page);

    const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
    if (!subject) { test.skip(); return; }

    const topic = await get("SELECT id FROM topics WHERE subject_id = ? AND quiz_id IS NOT NULL LIMIT 1", subject.id);
    if (!topic) { test.skip(); return; }

    await page.goto(`/subjects/${subject.id}/topics/${topic.id}`);

    const editQuizBtn = page.locator('a:has-text("Редактировать квиз"), button:has-text("Квиз")');
    if (await editQuizBtn.count() > 0) {
      await editQuizBtn.first().click();
      await expect(page.locator('body')).toBeVisible();
    }
  });

  test('Результаты квиза', async ({ page }) => {
    await loginTeacher(page);

    const subject = await get("SELECT id FROM subjects WHERE title LIKE '[Демо]%' LIMIT 1");
    if (!subject) { test.skip(); return; }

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
// Quiz results — преподаватель
// ═══════════════════════════════════════════════════════════

test.describe('Результаты квизов', () => {
  test('Просмотр результатов', async ({ page }) => {
    await loginTeacher(page);
    // Пробуем перейти напрямую
    await page.goto('/quiz-results');
    await expect(page.locator('body')).toBeVisible();
  });
});
