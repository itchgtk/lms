/**
 * @file Тесты студента.
 * @module routes/student/quiz
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkStudent } = require('../shared/authz');
const { loadStudentRow } = require('../../services/loaders');
const { handler, notFound } = require('../shared/handlers');
const { sanitizeHtml } = require('../../utils/system/sanitize');
const { buildAttempt } = require('../../utils/quiz/quiz');
const { submitAttempt, expireOverdueAttempts } = require('../../utils/quiz/quiz-submit');
const { buildResultLocals } = require('../../utils/quiz/quiz-view');
const { nowSql } = require('../../utils/data/dates');

/* ═══════════════════════════════════════════════════════════
   Тесты на стороне студента.
   Канонические URL (их же генерят шаблоны):
     GET  /my-subjects/:sid/topics/:tid/quiz
     POST /my-subjects/:sid/topics/:tid/quiz/start
     GET  /my-subjects/:sid/topics/:tid/quiz/attempt/:aid
     POST /my-subjects/:sid/topics/:tid/quiz/attempt/:aid/submit
     GET  /my-subjects/:sid/topics/:tid/quiz/attempt/:aid/result
   Плюс перехват клика «Открыть» в списке тем:
     GET  /t/:teacherId/subjects/:sid/topics/:tid  → редирект на тест.
   ═══════════════════════════════════════════════════════════ */
function safeJsonArray(s, fallback = []) {
  if (!s) return fallback;
  if (typeof s === 'object' && !Array.isArray(s)) return s;
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v : fallback;
  } catch { return fallback; }
}

function safeJsonObject(s, fallback = {}) {
  if (!s) return fallback;
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : fallback;
  } catch { return fallback; }
}

function quizUrl(subjectId, topicId) {
  return `/my-subjects/${subjectId}/topics/${topicId}/quiz`;
}

/* ─── Перехват темы-теста в общем списке ─── */
router.get('/t/:teacherId/subjects/:subjectId/topics/:topicId', async (req, res, next) => {
  if (!req.session?.studentId) return next();
  const sid = Number(req.params.subjectId);
  const tid = Number(req.params.topicId);
  if (!Number.isSafeInteger(sid) || !Number.isSafeInteger(tid)) return next();
  const row = (await db.query(
    'SELECT quiz_id FROM topics WHERE id = $1 AND subject_id = $2 AND deleted_at IS NULL',
    [tid, sid]
  )).rows[0];
  if (!row || !row.quiz_id) return next();
  return res.redirect(quizUrl(sid, tid));
});

/* ─── Доступ к теме-тесту: единая точка для всех маршрутов ─── */
async function loadQuizTopic(req, res, next) {
  const topicId = Number(req.params.topicId);
  const subjectId = Number(req.params.subjectId);
  if (!Number.isSafeInteger(topicId) || topicId < 1
    || !Number.isSafeInteger(subjectId) || subjectId < 1) {
    return notFound(res, 'Тест не найден или недоступен.');
  }
  const me = req.me;
  if (!me) return notFound(res, 'Тест не найден или недоступен.');
  // Тема + связи предмет↔группа одним запросом (было три последовательных).
  const row = (await db.query(
    `SELECT t.id, t.title AS topic_title, t.status, t.available_from, t.created_at,
            t.quiz_id, t.subject_id, t.deleted_at,
            s.title AS subject_title, s.status AS subject_status,
            s.deleted_at AS subject_deleted_at, s.created_by AS teacher_id,
            te.status AS teacher_status, te.deleted_at AS teacher_deleted_at,
            qz.title AS quiz_title, qz.description, qz.pass_percent,
            qz.max_attempts, qz.time_limit_minutes, qz.show_correct,
            EXISTS (SELECT 1 FROM teacher_groups tg
                     WHERE tg.subject_id = t.subject_id AND tg.group_id = $3) AS active_pair,
            (SELECT MAX(g.updated_at) FROM teacher_groups tg
              JOIN groups g ON g.id = tg.group_id
              WHERE tg.subject_id = t.subject_id AND tg.group_id = $3) AS history_finished_at
     FROM topics t
     JOIN subjects s ON s.id = t.subject_id
     JOIN users te ON te.id = s.created_by
     LEFT JOIN quizzes qz ON qz.id = t.quiz_id
     WHERE t.id = $1 AND t.subject_id = $2
     LIMIT 1`,
    [topicId, subjectId, me.group_id]
  )).rows[0];
  if (!row) return notFound(res, 'Тест не найден или недоступен.');
  if (row.deleted_at || row.subject_deleted_at || row.teacher_deleted_at) {
    return notFound(res, 'Тест не найден или недоступен.');
  }
  if (!row.quiz_id) return notFound(res, 'Тест не найден или недоступен.');
  if (row.status !== 'published' && row.status !== 'finished') {
    return notFound(res, 'Тест не найден или недоступен.');
  }
  // Активная пара предмет↔группа либо readonly-история.
  const activePair = !!row.active_pair;
  const finishedAt = row.history_finished_at;
  if (!activePair && !finishedAt) return notFound(res, 'Тест не найден или недоступен.');
  if (activePair) {
    if (row.available_from && String(row.available_from) > nowSql()) {
      return notFound(res, 'Тест ещё не открыт.');
    }
  } else {
    const f = String(finishedAt);
    if (row.created_at && String(row.created_at) > f) {
      return notFound(res, 'Тест не найден или недоступен.');
    }
    if (row.available_from && String(row.available_from) > f) {
      return notFound(res, 'Тест не найден или недоступен.');
    }
  }
  row.readonly = !activePair
    || row.status !== 'published'
    || row.subject_status !== 'active'
    || row.teacher_status !== 'active'
    || me.status !== 'active'
    || me.group_status !== 'active';
  req.quizTopic = row;
  return next();
}

/* ─── Вопросы в порядке снимка попытки ─── */
async function buildAttemptView(att, { withAnswers = false } = {}) {
  const order = safeJsonArray(att.question_order);
  const optionOrders = safeJsonObject(att.option_orders);
  const questionIds = order.length > 0
    ? order
    : (await db.query(
      'SELECT id FROM quiz_questions WHERE quiz_id = $1 ORDER BY position ASC, id ASC',
      [att.quiz_id]
    )).rows.map((r) => r.id);
  if (questionIds.length === 0) return [];
  const ph = questionIds.map((_, i) => `$${i + 1}`).join(',');
  const qRows = (await db.query(
    `SELECT q.*,q.question_type AS type,im.storage_key AS image_stored_name,
            im.original_name AS image_filename,im.size_bytes AS image_filesize
     FROM quiz_questions q LEFT JOIN LATERAL (
       SELECT f.storage_key,f.original_name,f.size_bytes FROM quiz_question_files qf
       JOIN files f ON f.id=qf.file_id WHERE qf.question_id=q.id ORDER BY qf.position,f.id LIMIT 1
     ) im ON true WHERE q.id IN (${ph})`, questionIds
  )).rows;
  const qById = new Map(qRows.map((q) => [q.id, q]));
  // Без is_correct — чтобы не утекло в представление попытки; withAnswers — для разбора.
  const oCols = withAnswers
    ? 'o.*,im.storage_key AS image_stored_name,im.original_name AS image_filename,im.size_bytes AS image_filesize'
    : 'o.id,o.question_id,o.text,o.position,im.storage_key AS image_stored_name,im.original_name AS image_filename,im.size_bytes AS image_filesize';
  const oRows = (await db.query(
    `SELECT ${oCols} FROM quiz_options o LEFT JOIN LATERAL (
      SELECT f.storage_key,f.original_name,f.size_bytes FROM quiz_option_files qf
      JOIN files f ON f.id=qf.file_id WHERE qf.option_id=o.id ORDER BY qf.position,f.id LIMIT 1
    ) im ON true WHERE o.question_id IN (${ph})`, questionIds
  )).rows;
  const oByQ = new Map();
  for (const o of oRows) {
    if (!oByQ.has(o.question_id)) oByQ.set(o.question_id, []);
    oByQ.get(o.question_id).push(o);
  }
  const ansByQ = new Map();
  if (withAnswers) {
    for (const a of (await db.query('SELECT * FROM quiz_answers WHERE attempt_id = $1', [att.id])).rows) {
      ansByQ.set(a.question_id, a);
    }
  }
  const result = [];
  for (const qid of questionIds) {
    const q = qById.get(qid);
    if (!q) continue;
    const all = oByQ.get(q.id) || [];
    let opts = all;
    const snap = optionOrders[q.id];
    if (Array.isArray(snap) && snap.length === all.length) {
      const idx = new Map(all.map((o) => [o.id, o]));
      const ordered = [];
      for (const oid of snap) if (idx.has(oid)) ordered.push(idx.get(oid));
      if (ordered.length === all.length) opts = ordered;
    }
    const item = { ...q, options: opts };
    if (withAnswers) {
      const a = ansByQ.get(q.id);
      item.selected_ids = a ? safeJsonArray(a.selected_options) : [];
      item.got_score = a ? a.score : 0;
    }
    result.push(item);
  }
  return result;
}

const quizGuards = [checkStudent, loadStudentRow, loadQuizTopic];

/* ═══════════════ Инфо ═══════════════ */
router.get('/my-subjects/:subjectId/topics/:topicId/quiz', ...quizGuards, handler(async (req, res) => {
  const topic = req.quizTopic;
  // просроченные «зависшие» попытки закрываем — иначе кнопка «Начать» не появится
  await expireOverdueAttempts(topic.quiz_id, req.me.id);
  const [attempts, questionsCount] = await Promise.all([
    db.query(
      'SELECT * FROM quiz_attempts WHERE quiz_id = $1 ORDER BY started_at DESC, id DESC',
      [topic.quiz_id]
    ).then((r) => r.rows),
    db.query(
      'SELECT COUNT(*) AS c FROM quiz_questions WHERE quiz_id = $1', [topic.quiz_id]
    ).then((r) => Number(r.rows[0].c)),
  ]);
  const inProgress = attempts.find((a) => a.status === 'in_progress') || null;
  const finished = attempts.filter((a) => a.status !== 'in_progress');
  const best = finished.length > 0
    ? finished.reduce((b, a) => ((a.score || 0) > (b.score || 0) ? a : b), finished[0])
    : null;
  const attemptsUsed = finished.length;
  const attemptsLeft = Number(topic.max_attempts) === 0
    ? Infinity
    : Math.max(0, Number(topic.max_attempts) - attemptsUsed);
  const canStart = !topic.readonly && attemptsLeft > 0 && questionsCount > 0;
  const percent = best && best.max_score
    ? Math.round((best.score / best.max_score) * 100)
    : null;
  return res.render('student/quiz/quiz-info', {
    title: topic.quiz_title || topic.topic_title,
    me: req.me,
    topic: { ...topic, description: sanitizeHtml(String(topic.description || '')) },
    attempts, inProgress, best, percent,
    attemptsUsed, attemptsLeft, canStart, questionsCount,
    readonly: topic.readonly,
    pageTop: { title: topic.quiz_title || topic.topic_title },
  });
}));

/* ═══════════════ Старт / продолжение ═══════════════ */
router.post('/my-subjects/:subjectId/topics/:topicId/quiz/start', ...quizGuards, handler(async (req, res) => {
  const topic = req.quizTopic;
  const back = quizUrl(topic.subject_id, topic.id);
  // просроченные попытки закрываем до поиска «активной» — иначе студент
  // будет вечно редиректиться на мёртвую in_progress-попытку
  await expireOverdueAttempts(topic.quiz_id, req.me.id);
  const inProg = (await db.query(
    `SELECT id FROM quiz_attempts
     WHERE quiz_id = $1 AND status = 'in_progress'
     ORDER BY started_at DESC, id DESC LIMIT 1`,
    [topic.quiz_id]
  )).rows[0];
  if (inProg) return res.redirect(`${back}/attempt/${inProg.id}`);
  if (topic.readonly) return res.redirect(back);
  const [used, questions] = await Promise.all([
    db.query(
      `SELECT COUNT(*) AS c FROM quiz_attempts
       WHERE quiz_id = $1 AND status != 'in_progress'`,
      [topic.quiz_id]
    ).then((r) => Number(r.rows[0].c)),
    db.query(
      'SELECT * FROM quiz_questions WHERE quiz_id = $1 ORDER BY position ASC, id ASC',
      [topic.quiz_id]
    ).then((r) => r.rows),
  ]);
  if (Number(topic.max_attempts) > 0 && used >= Number(topic.max_attempts)) {
    return res.redirect(back);
  }
  if (questions.length === 0) return res.redirect(back);
  const qIds = questions.map((q) => q.id);
  const ph = qIds.map((_, i) => `$${i + 1}`).join(',');
  const options = (await db.query(
    `SELECT * FROM quiz_options WHERE question_id IN (${ph})`, qIds
  )).rows;
  const byQ = new Map();
  for (const o of options) {
    if (!byQ.has(o.question_id)) byQ.set(o.question_id, []);
    byQ.get(o.question_id).push(o);
  }
  const withOpts = questions.map((q) => ({ ...q, options: byQ.get(q.id) || [] }));
  const { order, optionOrders, maxScore } = buildAttempt(withOpts);
  // Защита от двойного клика: повторная проверка внутри транзакции.
  const attemptId = await db.transaction(async (client) => {
    const again = (await client.query(
      `SELECT id FROM quiz_attempts
       WHERE quiz_id = $1 AND status = 'in_progress' LIMIT 1`,
      [topic.quiz_id]
    )).rows[0];
    if (again) return again.id;
    const r = await client.query(
      `INSERT INTO quiz_attempts
         (quiz_id, attempt_number, question_order, option_orders, max_score)
       VALUES ($1,
         (SELECT COALESCE(MAX(attempt_number), 0) + 1 FROM quiz_attempts WHERE quiz_id = $1),
         $2, $3, $4) RETURNING id`,
      [topic.quiz_id,
        JSON.stringify(order), JSON.stringify(optionOrders), maxScore]
    );
    return Number(r.rows[0].id);
  });
  return res.redirect(`${back}/attempt/${attemptId}`);
}));

/* ═══════════════ Прохождение ═══════════════ */
router.get('/my-subjects/:subjectId/topics/:topicId/quiz/attempt/:attemptId', ...quizGuards, handler(async (req, res) => {
  const topic = req.quizTopic;
  const attemptId = Number(req.params.attemptId);
  if (!Number.isSafeInteger(attemptId) || attemptId < 1) {
    return notFound(res, 'Попытка не найдена.');
  }
  const att = (await db.query(
    'SELECT * FROM quiz_attempts WHERE id = $1 AND quiz_id = $2',
    [attemptId, topic.quiz_id]
  )).rows[0];
  if (!att) return notFound(res, 'Попытка не найдена.');
  const back = quizUrl(topic.subject_id, topic.id);
  if (att.status !== 'in_progress') return res.redirect(`${back}/attempt/${attemptId}/result`);
  return res.render('student/quiz/quiz-attempt', {
    title: 'Прохождение теста',
    me: req.me,
    topic,
    attempt: att,
    questions: await buildAttemptView(att, { withAnswers: false }),
    timeLimitMinutes: Number(topic.time_limit_minutes) || 0,
    pageTop: { title: 'Прохождение теста' },
  });
}));

/* ═══════════════ Отправка ответов ═══════════════ */
router.post('/my-subjects/:subjectId/topics/:topicId/quiz/attempt/:attemptId/submit', ...quizGuards, handler(async (req, res) => {
  const topic = req.quizTopic;
  const attemptId = Number(req.params.attemptId);
  if (!Number.isSafeInteger(attemptId) || attemptId < 1) {
    return notFound(res, 'Попытка не найдена.');
  }
  const back = quizUrl(topic.subject_id, topic.id);
  // Завершить уже начатую попытку можно и в readonly — иначе ответы теряются.
  const result = await submitAttempt({
    attemptId,
    studentId: req.me.id,
    answersJson: req.body.answers_json,
  });
  // AJAX (клиент public/js/quiz-attempt.js) ждёт JSON, а не HTML-редирект.
  const wantsJson = req.accepts(['json', 'html']) === 'json';
  if (!result.ok) {
    if (wantsJson) {
      return res.status(400).json({
        ok: false, error: result.error || 'Проверьте ответы и попробуйте ещё раз.',
      });
    }
    return res.status(400).render('common/error', {
      title: 'Не удалось отправить ответы',
      message: result.error || 'Проверьте ответы и попробуйте ещё раз.',
      backUrl: `${back}/attempt/${attemptId}`,
      backLabel: '← Вернуться к тесту',
    });
  }
  const redirectUrl = `${back}/attempt/${attemptId}/result`;
  if (wantsJson) return res.json({ ok: true, redirectUrl });
  return res.redirect(redirectUrl);
}));

/* ═══════════════ Результат ═══════════════ */
router.get('/my-subjects/:subjectId/topics/:topicId/quiz/attempt/:attemptId/result', ...quizGuards, handler(async (req, res) => {
  const topic = req.quizTopic;
  const attemptId = Number(req.params.attemptId);
  if (!Number.isSafeInteger(attemptId) || attemptId < 1) {
    return notFound(res, 'Попытка не найдена.');
  }
  // Просроченные незавершённые попытки закрываем до расчёта —
  // иначе страница результата зависнет на редирект-петле in_progress.
  await expireOverdueAttempts(topic.quiz_id, req.me.id);
  const att = (await db.query(
    'SELECT * FROM quiz_attempts WHERE id = $1 AND quiz_id = $2',
    [attemptId, topic.quiz_id]
  )).rows[0];
  if (!att) return notFound(res, 'Попытка не найдена.');
  const back = quizUrl(topic.subject_id, topic.id);
  if (att.status === 'in_progress') return res.redirect(`${back}/attempt/${attemptId}`);
  // Уведомление о результате теста считается прочитанным при открытии страницы.
  const { markQuizAttemptRead } = require('./works/helpers');
  const { invalidateSessionCounters } = require('../../utils/system/session-counters');
  // read_passed — NOT NULL: у expired-попытки passed может быть NULL.
  await markQuizAttemptRead(att.id, req.me.id);
  invalidateSessionCounters(req.session);
  const questions = topic.show_correct
    ? await buildAttemptView(att, { withAnswers: true })
    : [];
  const percent = att.max_score ? Math.round((att.score / att.max_score) * 100) : 0;
  const used = Number((await db.query(
    `SELECT COUNT(*) AS c FROM quiz_attempts
     WHERE quiz_id = $1 AND status != 'in_progress'`,
    [topic.quiz_id]
  )).rows[0].c);
  const canRetry = !topic.readonly
    && (Number(topic.max_attempts) === 0 || used < Number(topic.max_attempts));
  const enrichedAttempt = {
    ...att,
    quiz_title: topic.quiz_title || topic.topic_title,
    show_correct: topic.show_correct,
    pass_percent: topic.pass_percent,
  };
  return res.render('student/quiz/quiz-result', {
    title: 'Результат теста',
    me: req.me,
    topic,
    pageTop: { title: 'Результат теста' },
    ...buildResultLocals({ attempt: enrichedAttempt, questions, percent, canRetry }),
  });
}));

module.exports = router;