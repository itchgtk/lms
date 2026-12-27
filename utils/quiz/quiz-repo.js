/**
 * @file Репозиторий тестов.
 * @module utils/quiz/quiz-repo
 */
'use strict';
const db = require('../../database');
const { validateQuizPayload } = require('./quiz');
const { deleteQuizImage } = require('./quiz-storage');

/** Тема своя и не в корзине — иначе null. */
async function ownTopic(topicId, teacherId) {
  return (await db.query(
    `SELECT t.id,t.quiz_id,t.status,t.subject_id FROM topics t JOIN subjects s ON s.id=t.subject_id
     WHERE t.id=$1 AND t.deleted_at IS NULL AND s.deleted_at IS NULL
       AND EXISTS(SELECT 1 FROM teacher_groups tg WHERE tg.subject_id=s.id
                  AND tg.teacher_id=$2)`,
    [topicId, teacherId]
  )).rows[0] || null;
}

/** Любая попытка (в т.ч. начатая) блокирует изменение вопросов. */
async function countAttempts(quizId) {
  return Number((await db.query(
    'SELECT COUNT(*) AS c FROM quiz_attempts WHERE quiz_id = $1', [quizId]
  )).rows[0].c);
}

async function loadQuestions(quizId, { withCorrect = true } = {}) {
  const questions = (await db.query(
    `SELECT q.*,q.question_type AS type,im.storage_key AS image_stored_name,
            im.original_name AS image_filename,im.size_bytes AS image_filesize
     FROM quiz_questions q LEFT JOIN LATERAL (
       SELECT f.storage_key,f.original_name,f.size_bytes FROM quiz_question_files qf
       JOIN files f ON f.id=qf.file_id WHERE qf.question_id=q.id ORDER BY qf.position,f.id LIMIT 1
     ) im ON true WHERE q.quiz_id=$1 ORDER BY q.position,q.id`, [quizId]
  )).rows;
  if (questions.length === 0) return [];
  const ids = questions.map((q) => q.id);
  const cols = withCorrect ? 'o.*' : 'o.id,o.question_id,o.text,o.position';
  const options = (await db.query(
    `SELECT ${cols},im.storage_key AS image_stored_name,im.original_name AS image_filename,
            im.size_bytes AS image_filesize
     FROM quiz_options o LEFT JOIN LATERAL (
       SELECT f.storage_key,f.original_name,f.size_bytes FROM quiz_option_files qf
       JOIN files f ON f.id=qf.file_id WHERE qf.option_id=o.id ORDER BY qf.position,f.id LIMIT 1
     ) im ON true WHERE o.question_id=ANY($1::int[]) ORDER BY o.position,o.id`, [ids]
  )).rows;
  const byQ = new Map();
  for (const o of options) {
    if (!byQ.has(o.question_id)) byQ.set(o.question_id, []);
    byQ.get(o.question_id).push(o);
  }
  return questions.map((q) => ({ ...q, options: byQ.get(q.id) || [] }));
}

async function getQuizForEditor(topicId) {
  const topic = (await db.query(
    'SELECT quiz_id FROM topics WHERE id = $1 AND deleted_at IS NULL', [topicId]
  )).rows[0];
  if (!topic || !topic.quiz_id) return null;
  const quiz = (await db.query('SELECT * FROM quizzes WHERE id = $1', [topic.quiz_id])).rows[0];
  if (!quiz) return null;
  const questions = await loadQuestions(quiz.id);
  return {
    quiz: {
      ...quiz,
      questions: questions.map((q) => ({
        ...q,
        options: q.options.map((o) => ({ ...o, is_correct: !!o.is_correct })),
      })),
    },
    attemptsCount: await countAttempts(quiz.id),
  };
}

/** Вопросы в форме payload — для валидации при наличии попыток. */
async function questionsPayloadFromDb(quizId) {
  const questions = await loadQuestions(quizId);
  return questions.map((q) => ({
    text: q.text,
    type: q.type,
    points: q.points,
    image_stored_name: q.image_stored_name,
    image_filename: q.image_filename,
    image_filesize: q.image_filesize,
    options: q.options.map((o) => ({
      text: o.text,
      is_correct: !!o.is_correct,
      image_stored_name: o.image_stored_name,
      image_filename: o.image_filename,
      image_filesize: o.image_filesize,
    })),
  }));
}

function imagesOf(questions) {
  const out = [];
  for (const q of questions) {
    if (q.image_stored_name) out.push(q.image_stored_name);
    for (const o of q.options || []) {
      if (o.image_stored_name) out.push(o.image_stored_name);
    }
  }
  return out;
}

async function addQuizImage(client, subjectId, uploaderId, table, ownerColumn, ownerId, data) {
  if (!data.image_stored_name) return;
  const file = (await client.query(
    `INSERT INTO files(subject_id,storage_key,original_name,size_bytes,mime_type,uploaded_by)
     VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
    [subjectId, data.image_stored_name, String(data.image_filename || 'image').slice(0,255),
      Number(data.image_filesize) || 0, data.mime_type || 'application/octet-stream', uploaderId]
  )).rows[0];
  await client.query(
    `INSERT INTO ${table}(${ownerColumn},file_id,position) VALUES($1,$2,0)`, [ownerId, file.id]
  );
}
async function insertOptions(client, questionId, options, subjectId, teacherId) {
  for (let i=0;i<options.length;i++) {
    const option=options[i];
    const row=(await client.query(
      `INSERT INTO quiz_options(question_id,text,is_correct,position)
       VALUES($1,$2,$3,$4) RETURNING id`,
      [questionId,String(option.text || '').slice(0,2000),!!option.is_correct,i+1]
    )).rows[0];
    await addQuizImage(client,subjectId,teacherId,'quiz_option_files','option_id',row.id,option);
  }
}

async function saveQuizForTopic({ topicId, teacherId, payload, forPublish }) {
  const topic = await ownTopic(topicId, teacherId);
  if (!topic) return { ok: false, error: 'Тема не найдена.', errors: [] };

  const hasAttempts = topic.quiz_id ? (await countAttempts(topic.quiz_id)) > 0 : false;
  // Есть попытки — вопросы менять нельзя, валидируем снимок из БД.
  const effective = hasAttempts
    ? { ...payload, questions: await questionsPayloadFromDb(topic.quiz_id) }
    : payload;
  const v = validateQuizPayload(effective, { forPublish });
  if (!v.ok) {
    return { ok: false, error: 'Проверьте настройки теста и вопросы.', errors: v.errors };
  }

  const questions = Array.isArray(effective.questions) ? effective.questions : [];
  const keptImages = new Set(imagesOf(questions));
  let removedImages = [];

  const quizId = await db.transaction(async (client) => {
    let id = topic.quiz_id;
    const fields = [
      String(effective.title || '').trim().slice(0,200),
      effective.description ? String(effective.description).slice(0,2000) : null,
      Number(effective.pass_percent),Number(effective.max_attempts),
      effective.time_limit_minutes ? Number(effective.time_limit_minutes) : null,!!effective.show_correct,
    ];
    if (id) {
      await client.query(
        `UPDATE quizzes
         SET title = $1, description = $2, pass_percent = $3,
             max_attempts = $4, time_limit_minutes = $5, show_correct = $6
         WHERE id = $7`,
        [...fields, id]
      );
    } else {
      const r = await client.query(
        `INSERT INTO quizzes(subject_id,title,description,pass_percent,max_attempts,time_limit_minutes,show_correct)
         VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [topic.subject_id,...fields]
      );
      id = Number(r.rows[0].id);
    }

    if (!hasAttempts) {
      const old = await loadQuestions(id);
      removedImages=imagesOf(old).filter((name)=>!keptImages.has(name));
      await client.query('DELETE FROM quiz_questions WHERE quiz_id=$1',[id]);
      for(let i=0;i<questions.length;i++){
        const q=questions[i];
        const qr=await client.query(
          `INSERT INTO quiz_questions(quiz_id,text,question_type,points,position)
           VALUES($1,$2,$3,$4,$5) RETURNING id`,
          [id,String(q.text || '').slice(0,5000),q.type,Number(q.points)||1,i+1]
        );
        const questionId=Number(qr.rows[0].id);
        await addQuizImage(client,topic.subject_id,teacherId,'quiz_question_files','question_id',questionId,q);
        await insertOptions(client,questionId,Array.isArray(q.options)?q.options:[],topic.subject_id,teacherId);
      }
      if(removedImages.length) await client.query('DELETE FROM files WHERE storage_key=ANY($1::text[])',[removedImages]);
    }

    await client.query('UPDATE topics SET quiz_id = $1 WHERE id = $2', [id, topicId]);
    return id;
  });

  // Файлы удаляем только после успешного коммита.
  for (const name of removedImages) await deleteQuizImage(name);

  return { ok: true, quizId, hasAttempts, locked: hasAttempts, errors: [] };
}

async function detachQuizFromTopic(topicId) {
  const topic = (await db.query(
    'SELECT id, quiz_id FROM topics WHERE id = $1 AND deleted_at IS NULL', [topicId]
  )).rows[0];
  if (!topic || !topic.quiz_id) return { ok: true, errors: [] };
  if ((await countAttempts(topic.quiz_id)) > 0) {
    return {
      ok: false,
      error: 'Нельзя удалить тест: по нему уже есть попытки студентов.',
      errors: [],
    };
  }
  const images=imagesOf(await loadQuestions(topic.quiz_id));
  await db.transaction(async (client)=>{
    await client.query('UPDATE topics SET quiz_id=NULL WHERE id=$1',[topicId]);
    if(images.length) await client.query('DELETE FROM files WHERE storage_key=ANY($1::text[])',[images]);
    await client.query('DELETE FROM quizzes WHERE id=$1',[topic.quiz_id]);
  });
  for (const name of images) await deleteQuizImage(name);
  return { ok: true, errors: [] };
}

async function applyQuizModeOnTopicSave({ topicId, teacherId, mode, quizJson }) {
  if (mode === 'quiz') {
    let payload;
    try { payload = JSON.parse(String(quizJson || '{}')); }
    catch { return { ok: false, error: 'Некорректный JSON теста.' }; }
    const topic = await ownTopic(topicId, teacherId);
    if (!topic) return { ok: false, error: 'Тема не найдена.' };
    const r = await saveQuizForTopic({
      topicId, teacherId, payload, forPublish: topic.status === 'published',
    });
    return r.ok ? { ok: true } : { ok: false, error: r.error, errors: r.errors };
  }
  const d = await detachQuizFromTopic(topicId);
  return d.ok ? { ok: true } : { ok: false, error: d.error, errors: d.errors };
}

/* ═══════════════ Результаты ═══════════════ */

async function getAttemptsForQuiz(quizId, teacherId) {
  // EXISTS вместо JOIN topics: тест может быть привязан к нескольким темам,
  // JOIN размножил бы строки попыток.
  const rows = (await db.query(
    `SELECT qa.*,s.user_id AS student_id,u.full_name AS student_name,u.login AS student_login,
            g.id AS group_id,g.name AS group_name
     FROM quiz_attempts qa
     JOIN quizzes qz ON qz.id=qa.quiz_id
     JOIN students s ON s.user_id=qa.student_id
     LEFT JOIN groups g ON g.id=s.group_id
     JOIN teacher_groups tg ON tg.group_id=s.group_id
     WHERE qa.quiz_id=$1 AND tg.teacher_id=$2
       AND EXISTS (SELECT 1 FROM topics t WHERE t.quiz_id=qa.quiz_id
                   AND t.subject_id=qz.subject_id AND t.deleted_at IS NULL)
      ORDER BY u.full_name,qa.started_at DESC,qa.id DESC`,
    [quizId, teacherId]
  )).rows;

  const byStudent = new Map();
  for (const r of rows) {
    if (!byStudent.has(r.student_id)) {
      byStudent.set(r.student_id, {
        student: {
          id: r.student_id, name: r.student_name, login: r.student_login,
          group_id: r.group_id, group_name: r.group_name,
        },
        attempts: [],
        best: null,
      });
    }
    const entry = byStudent.get(r.student_id);
    entry.attempts.push(r);
    if (r.status !== 'in_progress') {
      if (!entry.best || Number(r.score || 0) > Number(entry.best.score || 0)) entry.best = r;
    }
  }
  return [...byStudent.values()];
}

function groupResultsByGroup(entries) {
  const map = new Map();
  for (const e of entries) {
    const key = e.student.group_id == null ? 'none' : String(e.student.group_id);
    if (!map.has(key)) {
      map.set(key, {
        group_id: e.student.group_id,
        group_name: e.student.group_name || 'Без группы',
        entries: [],
      });
    }
    map.get(key).entries.push(e);
  }
  return [...map.values()].sort((a, b) => a.group_name.localeCompare(b.group_name));
}

async function getAttemptForReview(attemptId, teacherId) {
  const attempt = (await db.query(
    `SELECT qa.*,qz.title AS quiz_title,qz.pass_percent,qz.show_correct,
            u.full_name AS student_name,g.name AS group_name
     FROM quiz_attempts qa
     JOIN quizzes qz ON qz.id=qa.quiz_id
     JOIN students s ON s.user_id=qa.student_id
     JOIN users u ON u.id=s.user_id
     LEFT JOIN groups g ON g.id=s.group_id
     JOIN teacher_groups tg ON tg.group_id=s.group_id
     WHERE qa.id=$1 AND tg.teacher_id=$2
       AND EXISTS (SELECT 1 FROM topics t WHERE t.quiz_id=qa.quiz_id
                   AND t.subject_id=qz.subject_id AND t.deleted_at IS NULL)`,
    [attemptId, teacherId]
  )).rows[0];
  if (!attempt) return null;

  const questions = await loadQuestions(attempt.quiz_id);
  const answers = (await db.query(
    'SELECT * FROM quiz_answers WHERE attempt_id = $1', [attemptId]
  )).rows;
  const ansByQ = new Map(answers.map((a) => [a.question_id, a]));

  let order = Array.isArray(attempt.question_order) ? attempt.question_order : [];
  if (!Array.isArray(attempt.question_order)) {
    try { order = JSON.parse(attempt.question_order || '[]'); } catch { order = []; }
  }
  const byId = new Map(questions.map((q) => [q.id, q]));
  const ordered = order.length > 0
    ? order.map((id) => byId.get(Number(id))).filter(Boolean)
    : questions;

  return {
    attempt,
    questions: ordered.map((q) => {
      const a = ansByQ.get(q.id);
      let selected = [];
      try {
        selected = Array.isArray(a?.selected_options)
          ? a.selected_options : JSON.parse(a?.selected_options || '[]');
      } catch { selected = []; }
      return {
        ...q,
        options: q.options.map((o) => ({ ...o, is_correct: !!o.is_correct })),
        selected_ids: selected.map(Number),
        got_score: a ? Number(a.score) : 0,
      };
    }),
  };
}

module.exports = {
  getQuizForEditor,
  countAttempts,
  questionsPayloadFromDb,
  saveQuizForTopic,
  detachQuizFromTopic,
  applyQuizModeOnTopicSave,
  getAttemptsForQuiz,
  groupResultsByGroup,
  getAttemptForReview,
};