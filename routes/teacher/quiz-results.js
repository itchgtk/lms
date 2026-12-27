/**
 * @file Результаты тестов.
 * @module routes/teacher/quiz-results
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkTeacher } = require('../shared/authz');
const { handler, renderWith, notFound } = require('../shared/handlers');
const quizRepo = require('../../utils/quiz/quiz-repo');

async function loadOwnTopic(topicId, teacherId) {
  return (await db.query(
    `SELECT t.id, t.title AS topic_title, t.subject_id, t.quiz_id, t.status,
            s.title AS subject_title, s.created_by AS teacher_id
     FROM topics t
     JOIN subjects s ON s.id = t.subject_id
     WHERE t.id = $1 AND t.deleted_at IS NULL AND s.deleted_at IS NULL
       AND s.created_by = $2`,
    [topicId, teacherId]
  )).rows[0] || null;
}

router.post('/teacher/quiz/:topicId/save', checkTeacher, handler(async (req, res) => {
  const topicId = Number(req.params.topicId);
  if (!Number.isSafeInteger(topicId) || topicId < 1) {
    return res.status(400).json({ ok: false, error: 'Неверный ID темы' });
  }
  let payload;
  try { payload = JSON.parse(req.body.quiz_json || '{}'); }
  catch { return res.status(400).json({ ok: false, error: 'Некорректный JSON теста' }); }
  const topic = await loadOwnTopic(topicId, req.session.teacherId);
  if (!topic) return res.status(404).json({ ok: false, error: 'Тема не найдена' });
  const result = await quizRepo.saveQuizForTopic({
    topicId,
    teacherId: req.session.teacherId,
    payload,
    forPublish: topic.status === 'published',
  });
  if (!result.ok) return res.status(400).json(result);
  return res.json({ ok: true, quizId: result.quizId, hasAttempts: result.hasAttempts });
}));

router.get('/teacher/quiz/:topicId/results', checkTeacher, handler(async (req, res) => {
  const topicId = Number(req.params.topicId);
  if (!Number.isSafeInteger(topicId) || topicId < 1) {
    return notFound(res, 'Тема не найдена.');
  }
  const topic = await loadOwnTopic(topicId, req.session.teacherId);
  if (!topic) return notFound(res, 'Тема не найдена.');

  const quiz = topic.quiz_id
    ? (await db.query('SELECT * FROM quizzes WHERE id = $1', [topic.quiz_id])).rows[0]
    : null;
  const entries = quiz
    ? (await quizRepo.getAttemptsForQuiz(quiz.id, req.session.teacherId) || [])
    : [];

  const rawGroup = Number(req.query.group);
  const groupFilter = Number.isSafeInteger(rawGroup) && rawGroup > 0 ? rawGroup : null;
  const visibleEntries = groupFilter
    ? entries.filter((e) => Number(e.student.group_id) === groupFilter)
    : entries;

  const groupsList = quiz
    ? (await db.query(
      `SELECT DISTINCT g.id, g.name
       FROM quiz_attempts qa
       JOIN topics topic ON topic.quiz_id = qa.quiz_id AND topic.deleted_at IS NULL
       JOIN subjects sj ON sj.id = topic.subject_id
       JOIN teacher_groups tg ON tg.subject_id = sj.id
       JOIN groups g ON g.id = tg.group_id
       WHERE qa.quiz_id = $1 AND tg.teacher_id = $2
       ORDER BY g.name`,
      [quiz.id, req.session.teacherId]
    )).rows
    : [];

  return renderWith(res, 'teacher/quiz/quiz-results', {
    title: 'Результаты теста',
    topic, quiz,
    groups: visibleEntries,
    resultsGroups: quizRepo.groupResultsByGroup(visibleEntries),
    groupsList,
    selectedGroup: groupFilter,
    passedCount: entries.filter((e) => e.best && e.best.passed).length,
    pageTop: { title: 'Результаты теста' },
  });
}));

router.get('/teacher/quiz/:topicId/attempt/:attemptId', checkTeacher, handler(async (req, res) => {
  const attemptId = Number(req.params.attemptId);
  if (!Number.isSafeInteger(attemptId) || attemptId < 1) {
    return notFound(res, 'Попытка не найдена.');
  }
  const data = await quizRepo.getAttemptForReview(attemptId, req.session.teacherId);
  if (!data) return notFound(res, 'Попытка не найдена.');
  return renderWith(res, 'teacher/quiz/quiz-attempt-review', {
    title: 'Разбор попытки',
    attempt: data.attempt,
    questions: data.questions,
    pageTop: { title: 'Разбор попытки' },
  });
}));

module.exports = router;