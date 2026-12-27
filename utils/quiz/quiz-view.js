/**
 * @file Локалы страницы результата.
 * @module utils/quiz/quiz-view
 */
'use strict';

/**
 * @param {object} args
 * @param {object} args.attempt попытка с полями квиза
 * @param {Array}  args.questions вопросы с ответами (если show_correct)
 * @param {number} args.percent
 * @param {boolean} args.canRetry
 */
function buildResultLocals({ attempt, questions, percent, canRetry }) {
  const expired = attempt.status === 'expired';
  const passed = Number(attempt.passed) === 1;
  return {
    attempt,
    questions: attempt.show_correct ? questions : [],
    showCorrect: !!attempt.show_correct,
    percent,
    passed,
    expired,
    canRetry: !!canRetry,
    score: Number(attempt.score) || 0,
    maxScore: Number(attempt.max_score) || 0,
    passPercent: Number(attempt.pass_percent) || 0,
    statusText: expired ? 'Время истекло' : (passed ? 'Тест пройден' : 'Тест не пройден'),
  };
}

module.exports = { buildResultLocals };