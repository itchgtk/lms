/**
 * @file Конструктор тестов.
 * @module routes/teacher/quiz
 */
'use strict';
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const router = express.Router();
const db = require('../../database');
const config = require('../../config');
const filesPolicy = require('../../config/files');
const { checkTeacher } = require('../shared/authz');
const {
  handler, renderWith, renderErr, audit, uploadWithFallback, friendlyFileError,
} = require('../shared/handlers');
const { pickStr, pickIds } = require('../shared/form');
const { loadSubjectAsTeacher, loadTopicAsTeacher } = require('../../services/loaders');
const { lectureUpload } = require('../../utils/storage');
const { sanitizeHtml, textToHtml } = require('../../utils/system/sanitize');
const { sanitizeUrlOrNull } = require('../../utils/security/validation');
const { safeJoin, fixFilename } = require('../../utils/helpers');
const attachments = require('../../utils/file/attachments');
const lifecycle = require('../../utils/system/lifecycle');
const { nowSql } = require('../../utils/data/dates');
const { validateQuizPayload } = require('../../utils/quiz/quiz');
const quizRepo = require('../../utils/quiz/quiz-repo');
const { saveTopicLinks } = require('../../utils/topic-links');
// Общие хелперы формы — без локальных дублей.
const {
  topicHeadExtra, MAX_DESCRIPTION_LENGTH, MAX_HOMEWORK_TEXT_LENGTH,
  normalizeDeadline, toInputDatetime, normalizeTopicMode,
  syncTopicAssignment, normalizeDescription,
} = require('./content-form');

const MAX_FILENAME_LEN = 255;

function isTeacherReq(req) {
  return !!req.session?.teacherId;
}

function cleanupFiles(files) {
  for (const f of files || []) {
    if (!f.path) continue;
    fs.promises.unlink(f.path).catch((e) => {
      if (e.code !== 'ENOENT') console.error('[teacher/quiz] cleanup:', e.code || e.message);
    });
  }
}

async function unlinkStored(storedName) {
  try {
    await fs.promises.unlink(safeJoin(config.STORAGE_DIR, storedName));
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[teacher/quiz] unlink:', e.code || e.message);
  }
}

async function peekTopic(req) {
  const sid = Number(req.params.subjectId);
  const tid = Number(req.params.topicId);
  if (!Number.isSafeInteger(sid) || sid < 1) return null;
  if (!Number.isSafeInteger(tid) || tid < 1) return null;
  return (await db.query(
    `SELECT t.id, t.quiz_id FROM topics t
     JOIN subjects s ON s.id = t.subject_id
     WHERE t.id = $1 AND t.subject_id = $2 AND s.created_by = $3
       AND t.deleted_at IS NULL AND s.deleted_at IS NULL`,
    [tid, sid, req.session.teacherId]
  )).rows[0] || null;
}

function quizCreateGuard(req, res, next) {
  if (!isTeacherReq(req) || req.query.assignment_mode !== 'quiz') return next('route');
  return next();
}

function quizPostGuard(req, res, next) {
  if (!isTeacherReq(req) || req.query.quiz !== '1') return next('route');
  return next();
}

async function quizTopicGuard(req, res, next) {
  if (!isTeacherReq(req)) return next('route');
  const peek = await peekTopic(req);
  if (!peek || !peek.quiz_id) return next('route');
  return next();
}

function baseLocals(req, mode) {
  return {
    title: mode === 'create' ? 'Новая тема' : 'Редактировать тему',
    subject: req.subject,
    mode,
    topic: {
      title: '', description: '', content_url: '', assignment_url: '',
      assignment_id: null, quiz_id: null, status: 'draft',
      homework_text: null, available_from: null,
    },
    assignment: null,
    assignmentDeadlineInput: '',
    availableFromInput: '',
    initialHtml: '',
    error: null,
    existingFiles: [],
    // Единый набор стилей (Quill + quiz.css + topic-form.css), без локального дубля.
    headExtra: topicHeadExtra('quiz'),
    defaultAssignmentMode: 'quiz',
    quizData: null,
    quizAttemptsCount: 0,
    quizErrors: [],
  };
}

async function bodyLocals(req, mode, existingFiles, error, quizErrors) {
  const rawDescription = pickStr(req.body.description, MAX_DESCRIPTION_LENGTH);
  const modeVal = normalizeTopicMode(req.body.assignment_mode);
  const status = (mode === 'edit' && req.topic && req.topic.status === 'finished')
    ? 'finished'
    : (['draft', 'published'].includes(req.body.status) ? req.body.status : 'draft');
  let quizPayload = null;
  try { quizPayload = JSON.parse(req.body.quiz_json || 'null'); } catch { /* ignore */ }
  return {
    ...baseLocals(req, mode),
    topic: {
      ...(mode === 'edit' ? req.topic : {}),
      title: pickStr(req.body.title, 200) || pickStr(req.body.assignment_title, 200),
      description: rawDescription,
      content_url: pickStr(req.body.content_url, 1000),
      assignment_url: pickStr(req.body.assignment_url, 1000),
      homework_text: pickStr(req.body.homework_text, MAX_HOMEWORK_TEXT_LENGTH),
      status,
      available_from: normalizeDeadline(pickStr(req.body.available_from, 30)),
    },
    assignment: modeVal === 'internal'
      ? {
        title: pickStr(req.body.assignment_title, 200),
        description: pickStr(req.body.assignment_description, 2000),
      }
      : null,
    assignmentDeadlineInput: pickStr(req.body.assignment_deadline, 30),
    availableFromInput: pickStr(req.body.available_from, 30),
    initialHtml: rawDescription.includes('<')
      ? rawDescription
      : (rawDescription ? textToHtml(rawDescription) : ''),
    defaultAssignmentMode: modeVal,
    existingFiles: existingFiles || [],
    error,
    quizData: quizPayload,
    quizAttemptsCount: (mode === 'edit' && req.topic?.quiz_id)
      ? await quizRepo.countAttempts(req.topic.quiz_id)
      : 0,
    quizErrors: Array.isArray(quizErrors) ? quizErrors : [],
  };
}

router.get(
  '/subjects/:subjectId/topics/new',
  quizCreateGuard, checkTeacher, loadSubjectAsTeacher,
  handler((req, res) => {
    const locals = baseLocals(req, 'create');
    locals.defaultAssignmentMode = 'quiz';
    return renderWith(res, 'teacher/content/topic-form', locals);
  })
);

router.get(
  '/subjects/:subjectId/topics/:topicId/edit',
  quizTopicGuard, checkTeacher, loadSubjectAsTeacher, loadTopicAsTeacher,
  handler(async (req, res) => {
    const data = await quizRepo.getQuizForEditor(req.topic.id);
    const rawDesc = req.topic.description || '';
    return renderWith(res, 'teacher/content/topic-form', {
      ...baseLocals(req, 'edit'),
      topic: req.topic,
      availableFromInput: toInputDatetime(req.topic.available_from),
      initialHtml: rawDesc.includes('<') ? rawDesc : (rawDesc ? textToHtml(rawDesc) : ''),
      existingFiles: req.topic.attachments,
      defaultAssignmentMode: 'quiz',
      quizData: data ? data.quiz : null,
      quizAttemptsCount: data ? data.attemptsCount : 0,
      query: req.query,
    });
  })
);

router.get(
  '/subjects/:subjectId/topics/:topicId',
  quizTopicGuard, checkTeacher,
  handler(async (req, res) => {
    const peek = await peekTopic(req);
    return res.redirect(`/teacher/quiz/${peek.id}/results`);
  })
);

async function handleSave(req, res, mode) {
  const files = req.files || [];
  const existingFiles = mode === 'edit'
    ? await attachments.listAttachments('topic', req.topic.id)
    : [];
  const fail = async (msg, quizErrors) => {
    cleanupFiles(files);
    return renderErr(
      res,
      'teacher/content/topic-form',
      await bodyLocals(req, mode, existingFiles, msg, quizErrors),
      msg
    );
  };

  const modeVal = normalizeTopicMode(req.body.assignment_mode);
  const title = pickStr(req.body.title, 200) || pickStr(req.body.assignment_title, 200);
  if (!title) return fail('Укажите название темы.');

  const rawContent = pickStr(req.body.content_url, 1000);
  const rawAssign = pickStr(req.body.assignment_url, 1000);
  const contentUrl = rawContent ? sanitizeUrlOrNull(rawContent) : null;
  const assignUrl = rawAssign ? sanitizeUrlOrNull(rawAssign) : null;
  if (modeVal === 'none_with_hw' || modeVal === 'none_no_hw') {
    if (rawContent && !contentUrl) {
      return fail('Ссылка на источник должна начинаться с http:// или https://.');
    }
    if (modeVal === 'none_with_hw' && rawAssign && !assignUrl) {
      return fail('Ссылка на ДЗ должна начинаться с http:// или https://.');
    }
  }

  const availableFrom = normalizeDeadline(pickStr(req.body.available_from, 30));
  const status = (mode === 'edit' && req.topic.status === 'finished')
    ? 'finished'
    : (['draft', 'published'].includes(req.body.status) ? req.body.status : 'draft');

  let quizPayload = null;
  if (modeVal === 'quiz') {
    try { quizPayload = JSON.parse(req.body.quiz_json || '{}'); }
    catch { return fail('Некорректный JSON теста.'); }
    const hasAtt = (mode === 'edit' && req.topic.quiz_id)
      ? (await quizRepo.countAttempts(req.topic.quiz_id)) > 0
      : false;
    // Есть попытки — вопросы менять нельзя, валидируем снимок из БД.
    const effective = hasAtt
      ? { ...quizPayload, questions: await quizRepo.questionsPayloadFromDb(req.topic.quiz_id) }
      : quizPayload;
    const v = validateQuizPayload(effective, { forPublish: status === 'published' });
    if (!v.ok) {
      return fail(
        status === 'published'
          ? 'Тест не готов к публикации. Исправьте замечания или сохраните как черновик.'
          : 'Проверьте настройки теста и вопросы.',
        v.errors
      );
    }
  }

  const description = (modeVal === 'quiz' || modeVal === 'internal')
    ? null
    : normalizeDescription(req.body.description);
  const homeworkText = modeVal === 'none_with_hw'
    ? (pickStr(req.body.homework_text, MAX_HOMEWORK_TEXT_LENGTH) || null)
    : null;

  const topicForSync = mode === 'edit'
    ? req.topic
    : { title, subject_id: req.subject.id, assignment_id: null };
  const assignmentId = await syncTopicAssignment({
    teacherId: req.session.teacherId,
    topic: topicForSync,
    body: req.body,
    topicStatus: status,
  });

  let topicId;
  const removeIds = mode === 'edit' ? pickIds(req.body.remove_file_ids) : [];
  const removedStored = [];

  if (mode === 'create') {
    try {
      topicId = await db.transaction(async (client) => {
        // position считаем в INSERT — без гонки между MAX и вставкой.
        const r = await client.query(
          `INSERT INTO topics
             (subject_id, title, description, assignment_id, homework_text,
              position, status, published_at, available_from)
           VALUES ($1, $2, $3, $4, $5,
                   (SELECT COALESCE(MAX(position), 0) + 1 FROM topics WHERE subject_id = $1),
                   $6, $7, $8)
           RETURNING id`,
          [req.subject.id, title, description, assignmentId, homeworkText, status,
            status === 'published' ? nowSql() : null, availableFrom]
        );
        const id = Number(r.rows[0].id);
        await saveTopicLinks(client, id, {
          contentUrl: modeVal === 'none_with_hw' || modeVal === 'none_no_hw' ? contentUrl : null,
          assignmentUrl: modeVal === 'none_with_hw' ? assignUrl : null,
        });
        for (let i = 0; i < files.length; i++) {
          await attachments.addAttachment('topic', id, {
            stored_name: req.storedNames[i],
            filename: path.basename(fixFilename(files[i].originalname)).slice(0, MAX_FILENAME_LEN),
            filesize: files[i].size,
          }, client);
        }
        return id;
      });
    } catch (e) {
      cleanupFiles(files);
      throw e;
    }
  } else {
    topicId = req.topic.id;
    const publishedAt = status === 'published'
      ? (req.topic.published_at || nowSql())
      : (req.topic.published_at || null);
    try {
      await db.transaction(async (client) => {
        await client.query(
          `UPDATE topics
           SET title = $1, description = $2, assignment_id = $3, homework_text = $4,
               status = $5, published_at = $6, available_from = $7
           WHERE id = $8`,
            [title, description, assignmentId, homeworkText, status, publishedAt, availableFrom, topicId]
          );
          await saveTopicLinks(client, topicId, {
            contentUrl: modeVal === 'none_with_hw' || modeVal === 'none_no_hw' ? contentUrl : null,
            assignmentUrl: modeVal === 'none_with_hw' ? assignUrl : null,
          });
          for (const id of removeIds) {
          const a = await attachments.getAttachment(id);
          if (a && a.owner_kind === 'topic' && Number(a.owner_id) === Number(topicId)) {
            removedStored.push(a.stored_name);
            await attachments.removeAttachment(id, client);
          }
        }
        for (let i = 0; i < files.length; i++) {
          await attachments.addAttachment('topic', topicId, {
            stored_name: req.storedNames[i],
            filename: path.basename(fixFilename(files[i].originalname)).slice(0, MAX_FILENAME_LEN),
            filesize: files[i].size,
          }, client);
        }
      });
    } catch (e) {
      cleanupFiles(files);
      throw e;
    }
    for (const sn of removedStored) await unlinkStored(sn);
  }

  let quizLocked = false;
  if (modeVal === 'quiz') {
    const r = await quizRepo.saveQuizForTopic({
      topicId,
      teacherId: req.session.teacherId,
      payload: quizPayload,
      forPublish: status === 'published',
    });
    if (!r.ok) {
      if (mode === 'create') await lifecycle.softDeleteTopic(topicId);
      cleanupFiles(files);
      return renderErr(
        res,
        'teacher/content/topic-form',
        await bodyLocals(req, mode, existingFiles, r.error, r.errors),
        r.error
      );
    }
    quizLocked = !!r.locked;
  } else if (mode === 'edit' && req.topic.quiz_id) {
    const d = await quizRepo.detachQuizFromTopic(topicId);
    if (!d.ok) {
      return renderErr(
        res,
        'teacher/content/topic-form',
        await bodyLocals(req, mode, existingFiles, d.error, d.errors),
        d.error
      );
    }
  }

  await audit(req, mode === 'create' ? 'topic.create' : 'topic.update', 'topic', topicId, {
    title,
    subject_id: req.subject.id,
    assignment_id: assignmentId || null,
    status,
    available_from: availableFrom,
    mode: modeVal,
    quiz_locked: quizLocked,
  });

  const action = pickStr(req.body._action, 20) || 'open';
  if (action === 'again') {
    return res.redirect(`/subjects/${req.subject.id}/topics/new?assignment_mode=${modeVal}&added=1`);
  }
  if (modeVal === 'quiz') {
    return res.redirect(
      `/subjects/${req.subject.id}/topics/${topicId}/edit?saved=1${quizLocked ? '&locked=1' : ''}`
    );
  }
  if (assignmentId) {
    return res.redirect(`/subjects/${req.subject.id}/assignments/${assignmentId}?updated=1`);
  }
  return res.redirect(`/subjects/${req.subject.id}/topics/${topicId}?updated=1`);
}

async function uploadErrorHandler(err, req, res, next) {
  try {
    const mode = req.topic ? 'edit' : 'create';
    const existingFiles = req.topic
      ? await attachments.listAttachments('topic', req.topic.id)
      : [];
    cleanupFiles(req.files);
    const msg = friendlyFileError(err);
    return renderErr(
      res,
      'teacher/content/topic-form',
      await bodyLocals(req, mode, existingFiles, msg, []),
      msg
    );
  } catch (e) { return next(e); }
}

router.post(
  '/subjects/:subjectId/topics',
  quizPostGuard, checkTeacher, loadSubjectAsTeacher,
  uploadWithFallback(
    lectureUpload.array('files', filesPolicy.MAX_FILES_PER_UPLOAD),
    uploadErrorHandler
  ),
  handler((req, res) => handleSave(req, res, 'create'))
);

router.post(
  '/subjects/:subjectId/topics/:topicId',
  quizPostGuard, checkTeacher, loadSubjectAsTeacher, loadTopicAsTeacher,
  uploadWithFallback(
    lectureUpload.array('files', filesPolicy.MAX_FILES_PER_UPLOAD),
    uploadErrorHandler
  ),
  handler((req, res) => handleSave(req, res, 'edit'))
);

module.exports = router;