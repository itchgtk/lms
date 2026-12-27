/**
 * @file Отправка и закрытие попыток.
 * @module utils/quiz/quiz-submit
 */
'use strict';
const db = require('../../database');
const { gradeAttempt } = require('./quiz');

/** Вопросы с вариантами (включая is_correct) в порядке снимка попытки. */
async function loadForGrading(quizId, questionOrder) {
  const questions = (await db.query(
    'SELECT * FROM quiz_questions WHERE quiz_id = $1 ORDER BY position, id', [quizId]
  )).rows;
  if (questions.length === 0) return [];
  const ids = questions.map((q) => q.id);
  const options = (await db.query(
    'SELECT * FROM quiz_options WHERE question_id = ANY($1::int[]) ORDER BY position, id', [ids]
  )).rows;
  const byQ = new Map();
  for (const o of options) {
    if (!byQ.has(o.question_id)) byQ.set(o.question_id, []);
    byQ.get(o.question_id).push(o);
  }
  const withOpts = questions.map((q) => ({ ...q, options: byQ.get(q.id) || [] }));
  let order = Array.isArray(questionOrder) ? questionOrder : [];
  if (!Array.isArray(questionOrder)) {
    try { order = JSON.parse(questionOrder || '[]'); } catch { order = []; }
  }
  if (!Array.isArray(order) || order.length === 0) return withOpts;
  const byId = new Map(withOpts.map((q) => [q.id, q]));
  const ordered = order.map((id) => byId.get(Number(id))).filter(Boolean);
  return ordered.length === withOpts.length ? ordered : withOpts;
}

function parseAnswers(raw) {
  let parsed;
  try { parsed = JSON.parse(String(raw || '{}')); }
  catch { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const out = {};
  for (const [k, v] of Object.entries(parsed)) {
    const id = Number(k);
    if (!Number.isSafeInteger(id) || id < 1) continue;
    out[id] = Array.isArray(v) ? v : [v];
  }
  return out;
}

/**
 * Закрывает просроченные in_progress-попытки.
 * Без этого кнопка «Начать» не появится, а результат уйдёт в редирект-петлю.
 */
async function expireOverdueAttempts(quizId, studentId) {
  const rows = (await db.query(
    `SELECT qa.id, qa.quiz_id, qa.question_order, qa.max_score
     FROM quiz_attempts qa
     JOIN quizzes qz ON qz.id=qa.quiz_id
     WHERE qa.quiz_id=$1 AND qa.student_id=$2 AND qa.status='in_progress'
       AND qz.time_limit_minutes IS NOT NULL
       AND qa.started_at + make_interval(mins => qz.time_limit_minutes) < CURRENT_TIMESTAMP`,
    [quizId, studentId]
  )).rows;
  for (const att of rows) {
    const questions = await loadForGrading(att.quiz_id, att.question_order);
    // Просроченная попытка оценивается по пустым ответам.
    const graded = gradeAttempt(questions, {});
    await db.transaction(async (client) => {
      const locked = await client.query(
        `UPDATE quiz_attempts
         SET status='expired',finished_at=CURRENT_TIMESTAMP,score=$1,max_score=$2,passed=false
         WHERE id = $3 AND status = 'in_progress'`,
        [graded.score, att.max_score ?? graded.maxScore, att.id]
      );
      if (!locked.rowCount) return;
      for (const p of graded.perQuestion) {
        await client.query(
          `INSERT INTO quiz_answers(attempt_id,question_id,selected_options,score)
           VALUES($1,$2,$3::jsonb,$4) ON CONFLICT(attempt_id,question_id) DO NOTHING`,
          [att.id, p.question_id, JSON.stringify(p.option_ids), p.score]
        );
      }
    });
  }
  return rows.length;
}

/**
 * Отправка ответов.
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
async function submitAttempt({ attemptId, studentId, answersJson }) {
  const att = (await db.query(
    `SELECT qa.*,qz.time_limit_minutes,qz.pass_percent
     FROM quiz_attempts qa JOIN quizzes qz ON qz.id=qa.quiz_id
     WHERE qa.id=$1 AND qa.student_id=$2`,
    [attemptId, studentId]
  )).rows[0];
  if (!att) return { ok: false, error: 'Попытка не найдена.' };
  if (att.status !== 'in_progress') return { ok: false, error: 'Попытка уже завершена.' };

  const answers = parseAnswers(answersJson);
  if (!answers) return { ok: false, error: 'Некорректный формат ответов.' };

  const questions = await loadForGrading(att.quiz_id, att.question_order);
  if (questions.length === 0) return { ok: false, error: 'В тесте нет вопросов.' };

  const expired = att.time_limit_minutes != null && (await db.query(
    'SELECT (started_at + make_interval(mins => $2) < CURRENT_TIMESTAMP) AS expired FROM quiz_attempts WHERE id = $1',
    [attemptId, Number(att.time_limit_minutes)]
  )).rows[0].expired;

  const graded = gradeAttempt(questions, expired ? {} : answers);
  const maxScore = att.max_score ?? graded.maxScore;
  const percent = maxScore > 0 ? Math.round((graded.score / maxScore) * 100) : 0;
  const passed = percent >= Number(att.pass_percent);

  const done = await db.transaction(async (client) => {
    // Защита от двойной отправки: статус меняем только у in_progress.
    const r = await client.query(
      `UPDATE quiz_attempts
       SET status = $1, finished_at = CURRENT_TIMESTAMP, score = $2, max_score = $3, passed = $4
       WHERE id = $5 AND status = 'in_progress'`,
      [expired ? 'expired' : 'finished', graded.score, maxScore, passed, attemptId]
    );
    if (!r.rowCount) return false;
    for (const p of graded.perQuestion) {
      await client.query(
        `INSERT INTO quiz_answers(attempt_id,question_id,selected_options,score)
         VALUES($1,$2,$3::jsonb,$4)
         ON CONFLICT(attempt_id,question_id) DO UPDATE
         SET selected_options=EXCLUDED.selected_options,score=EXCLUDED.score`,
        [attemptId, p.question_id, JSON.stringify(p.option_ids), p.score]
      );
    }
    return true;
  });

  if (!done) return { ok: false, error: 'Попытка уже завершена.' };
  return { ok: true };
}

module.exports = { expireOverdueAttempts, submitAttempt };