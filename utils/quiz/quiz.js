/**
 * @file Логика тестов: валидация, перемешивание, подсчёт.
 * @module utils/quiz/quiz
 */
'use strict';
const crypto = require('node:crypto');

const QUESTION_TYPES = Object.freeze(['single', 'multiple', 'ordering']);
const MAX_QUESTIONS = 200;
const MAX_OPTIONS = 50;
const MAX_TITLE = 200;
const MAX_POINTS = 1000;

/** Fisher–Yates на crypto.randomInt — без смещения модуля. */
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Снимок попытки: порядок вопросов и порядок вариантов.
 * Для ordering перемешанный порядок — то, что студент должен восстановить.
 */
function buildAttempt(questions) {
  const order = shuffle(questions.map((q) => q.id));
  const optionOrders = {};
  let maxScore = 0;
  for (const q of questions) {
    maxScore += Number(q.points) || 0;
    optionOrders[q.id] = shuffle((q.options || []).map((o) => o.id));
  }
  return { order, optionOrders, maxScore };
}

function validateQuizPayload(payload, { forPublish = false } = {}) {
  if (!payload || typeof payload !== 'object') {
    return { ok: false, errors: ['Некорректные данные теста.'] };
  }
  const errors = [];
  const title = String(payload.title || '').trim();
  if (!title) errors.push('Укажите название теста.');
  else if (title.length > MAX_TITLE) errors.push(`Название длиннее ${MAX_TITLE} символов.`);

  const passPercent = Number(payload.pass_percent);
  if (!Number.isInteger(passPercent) || passPercent < 0 || passPercent > 100) {
    errors.push('Проходной балл должен быть целым от 0 до 100.');
  }
  const maxAttempts = Number(payload.max_attempts);
  if (!Number.isInteger(maxAttempts) || maxAttempts < 0) {
    errors.push('Число попыток должно быть целым ≥ 0 (0 — без ограничения).');
  }
  const timeLimit = payload.time_limit_minutes;
  if (timeLimit !== null && timeLimit !== undefined && timeLimit !== '') {
    const t = Number(timeLimit);
    if (!Number.isInteger(t) || t <= 0) errors.push('Ограничение времени должно быть целым > 0.');
  }

  const questions = Array.isArray(payload.questions) ? payload.questions : [];
  if (questions.length > MAX_QUESTIONS) errors.push(`Вопросов больше ${MAX_QUESTIONS}.`);
  if (forPublish && questions.length === 0) errors.push('Добавьте хотя бы один вопрос.');

  questions.forEach((q, i) => {
    const n = i + 1;
    if (!String(q.text || '').trim() && !q.image_stored_name) {
      errors.push(`Вопрос ${n}: укажите текст или картинку.`);
    }
    if (!QUESTION_TYPES.includes(q.type)) {
      errors.push(`Вопрос ${n}: неизвестный тип.`);
      return;
    }
    const points = Number(q.points);
    if (!Number.isInteger(points) || points < 1 || points > MAX_POINTS) {
      errors.push(`Вопрос ${n}: баллы — целое от 1 до ${MAX_POINTS}.`);
    }
    const opts = Array.isArray(q.options) ? q.options : [];
    if (opts.length > MAX_OPTIONS) errors.push(`Вопрос ${n}: вариантов больше ${MAX_OPTIONS}.`);
    if (opts.length < 2) {
      errors.push(`Вопрос ${n}: нужно минимум 2 варианта.`);
    }
    if (q.type !== 'ordering') {
      const correct = opts.filter((o) => o.is_correct);
      if (forPublish && correct.length === 0) errors.push(`Вопрос ${n}: отметьте правильный ответ.`);
      if (q.type === 'single' && correct.length > 1) {
        errors.push(`Вопрос ${n}: для одиночного выбора только один правильный.`);
      }
    }
    opts.forEach((o, j) => {
      if (!String(o.text || '').trim() && !o.image_stored_name) {
        errors.push(`Вопрос ${n}, вариант ${j + 1}: укажите текст или картинку.`);
      }
    });
  });

  return { ok: errors.length === 0, errors };
}

/**
 * Подсчёт баллов. Ответы фильтруются по вариантам своего вопроса —
 * чужие id не дают ни баллов, ни мусора в quiz_answers.
 */
function gradeAttempt(questions, answers) {
  let score = 0;
  let maxScore = 0;
  const perQuestion = [];
  for (const q of questions) {
    const points = Number(q.points) || 0;
    maxScore += points;
    const options = q.options || [];
    const validIds = new Set(options.map((o) => Number(o.id)));
    const raw = Array.isArray(answers[q.id]) ? answers[q.id] : [];
    const given = raw.map(Number).filter((n) => Number.isSafeInteger(n) && validIds.has(n));
    const correctIds = options.filter((o) => o.is_correct).map((o) => Number(o.id))
      .sort((a, b) => a - b);
    let got = 0;
    if (q.type === 'ordering') {
      const correctOrder = options.slice()
        .sort((a, b) => Number(a.position) - Number(b.position))
        .map((o) => Number(o.id));
      const ok = correctOrder.length === given.length
        && correctOrder.every((id, i) => id === given[i]);
      got = ok ? points : 0;
    } else if (q.type === 'single') {
      const ok = given.length === 1 && correctIds.length === 1 && given[0] === correctIds[0];
      got = ok ? points : 0;
    } else {
      const uniq = [...new Set(given)].sort((a, b) => a - b);
      const ok = uniq.length === correctIds.length && uniq.every((id, i) => id === correctIds[i]);
      got = ok ? points : 0;
    }
    score += got;
    perQuestion.push({ question_id: q.id, option_ids: given, score: got });
  }
  return { score, maxScore, perQuestion };
}

module.exports = {
  QUESTION_TYPES,
  shuffle,
  buildAttempt,
  validateQuizPayload,
  gradeAttempt,
};