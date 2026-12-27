/**
 * @file Маршруты управления темами: создание, редактирование, просмотр, удаление.
 * @module routes/teacher/content-topics
 */
'use strict';
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const multer = require('multer');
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
const { safeJoin, fixFilename, flashQuery, safeRedirect } = require('../../utils/helpers');
const { sanitizeUrlOrNull } = require('../../utils/security/validation');
const { lectureUpload } = require('../../utils/storage');
const { parseCsv, pick } = require('../../utils/data/csv');
const { sanitizeHtml, textToHtml } = require('../../utils/system/sanitize');
const attachments = require('../../utils/file/attachments');
const lifecycle = require('../../utils/system/lifecycle');
const { nowSql } = require('../../utils/data/dates');
const {
  normalizeAvailableFrom, toInputDatetime, getSubjectCounts, normalizeTopicMode,
  syncTopicAssignment, resolveDescription, resolveHomeworkText, resolveAssignmentUrl,
  resolveTitle, topicFormLocalsFromBody, topicHeadExtra, MAX_DESCRIPTION_LENGTH,
} = require('./content-form');
const { getQuizForEditor, applyQuizModeOnTopicSave } = require('../../utils/quiz/quiz-repo');
const { validateQuizPayload } = require('../../utils/quiz/quiz');
const { saveTopicLinks } = require('../../utils/topic-links');

const MAX_FILENAME_LEN = 255;
const MAX_IMPORT_ROWS = 2000;
const TOPIC_TYPE_FILTERS = Object.freeze(['all', 'lectures', 'assignments', 'quizzes']);

const csvTopicUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
  fileFilter(req, file, cb) {
    const m = (file.originalname || '').match(/\.[a-zA-Z]{2,5}$/);
    const ext = m ? m[0].toLowerCase() : '';
    if (ext !== '.csv') return cb(new Error('Разрешены только .csv файлы'));
    cb(null, true);
  },
});

function cleanupFiles(files) {
  for (const f of files || []) {
    if (!f.path) continue;
    fs.promises.unlink(f.path).catch((e) => {
      if (e.code !== 'ENOENT') console.error('[topic] cleanup:', e.code || e.message);
    });
  }
}

async function unlinkStored(storedName) {
  try {
    await fs.promises.unlink(safeJoin(config.STORAGE_DIR, storedName));
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[topic] unlink:', e.code || e.message);
  }
}

router.get(
  '/subjects/:subjectId/topics',
  checkTeacher, loadSubjectAsTeacher,
  handler((req, res) => {
    // Redirect to unified subject page with tab=topics
    var url = '/subjects/' + req.params.subjectId;
    var q = req.query;
    var params = [];
    if (q.topics_q) params.push('topics_q=' + encodeURIComponent(q.topics_q));
    if (q.type) params.push('type=' + encodeURIComponent(q.type));
    url += '?tab=topics' + (params.length ? '&' + params.join('&') : '');
    return res.redirect(url);
  })
);

router.get(
  '/subjects/:subjectId/topics-real',
  checkTeacher, loadSubjectAsTeacher,
  handler(async (req, res) => {
    const topicsQ = String(req.query.topics_q || '').trim().slice(0, 100);
    const typeFilter = TOPIC_TYPE_FILTERS.includes(req.query.type) ? req.query.type : 'all';
    const availSql = ' AND (available_from IS NULL OR available_from <= CURRENT_TIMESTAMP)';
    const countsRaw = (await db.query(
      `SELECT COUNT(*) AS total,
              COUNT(*) FILTER (WHERE assignment_id IS NULL AND quiz_id IS NULL) AS lectures,
              COUNT(*) FILTER (WHERE assignment_id IS NOT NULL) AS assignments,
              COUNT(*) FILTER (WHERE quiz_id IS NOT NULL) AS quizzes
       FROM topics t
       WHERE t.subject_id = $1 AND t.deleted_at IS NULL
         ${availSql}`,
      [req.subject.id]
    )).rows[0];
    const topicCounts = {
      all: Number(countsRaw.total || 0),
      lectures: Number(countsRaw.lectures || 0),
      assignments: Number(countsRaw.assignments || 0),
      quizzes: Number(countsRaw.quizzes || 0),
    };
    let where = `WHERE t.subject_id = $1 AND t.deleted_at IS NULL`;
    const params = [req.subject.id];
    if (typeFilter === 'lectures') where += ' AND t.assignment_id IS NULL AND t.quiz_id IS NULL';
    else if (typeFilter === 'assignments') where += ' AND t.assignment_id IS NOT NULL';
    else if (typeFilter === 'quizzes') where += ' AND t.quiz_id IS NOT NULL';
    if (topicsQ) {
      const n = params.length + 1;
      where += ` AND (t.title ILIKE $${n} OR t.description ILIKE $${n})`;
      params.push(`%${topicsQ}%`);
    }
    const topics = (await db.query(
      `SELECT t.*,
              (SELECT url FROM topic_links WHERE topic_id=t.id AND link_type='source') AS content_url,
              (SELECT url FROM topic_links WHERE topic_id=t.id AND link_type='homework') AS assignment_url,
              a.title AS assignment_title, a.status AS assignment_status,
              qz.title AS quiz_title, qz.pass_percent AS quiz_pass_percent,
              qz.max_attempts AS quiz_max_attempts, qz.time_limit_minutes AS quiz_time_limit_minutes,
              (SELECT COUNT(*) FROM submissions s
                WHERE s.assignment_id = t.assignment_id AND s.deleted_at IS NULL) AS assignment_works_count
       FROM topics t
       LEFT JOIN assignments a ON a.id = t.assignment_id
       LEFT JOIN quizzes qz ON qz.id = t.quiz_id
       ${where}
       ORDER BY t.position ASC, t.id ASC`,
      params
    )).rows;
    // Вложения — одним пакетным запросом вместо N.
    const attachmentsMap = topics.length > 0
      ? await attachments.listAttachmentsBatch('topic', topics.map((t) => t.id))
      : new Map();
    for (const t of topics) t.attachments = attachmentsMap.get(t.id) || [];

    const subjectCounts = await getSubjectCounts(req.subject.id);
    // JSON для <%- %>: экранируем '<', чтобы нельзя было закрыть </script>.
    const materialsData = JSON.stringify({
      previewableExts: filesPolicy.PREVIEWABLE_EXTENSIONS.map((e) => e.slice(1)),
      topics: topics.map((t) => ({
        id: t.id,
        title: t.title,
        files: (t.attachments || []).map((f) => ({
          id: f.id,
          name: f.filename,
          size: Number(f.filesize) || 0,
          url: '/file/attachment/' + f.id,
          inlineUrl: '/file/attachment/' + f.id + '?inline=1',
        })),
        contentUrl: t.content_url || null,
      })),
    }).replace(/["'&<>\\/]/g, (c) => ({ '"': '\\u0022', "'": '\\u0027', '&': '\\u0026', '<': '\\u003c', '>': '\\u003e', '/': '\\u002f' }[c]));

    return renderWith(res, 'teacher/content/subject-topics', {
      title: req.subject.title,
      me: req.me,
      subject: req.subject,
      topics, topicCounts, typeFilter,
      totalAll: topicCounts.all, topicsQ,
      counts: {
        topics: topicCounts.all,
        groups: subjectCounts.groups,
        assignments: subjectCounts.assignments,
      },
      query: flashQuery(req),
      materialsData,
    });
  })
);

router.get(
  '/subjects/:subjectId/topics/new',
  checkTeacher, loadSubjectAsTeacher,
  handler((req, res) => {
    const rawMode = req.query.assignment_mode;
    const defaultAssignmentMode = rawMode === 'internal' ? 'internal'
      : (rawMode === 'quiz' ? 'quiz' : 'none_with_hw');
    const quizInitial = defaultAssignmentMode === 'quiz' ? { quiz: null, attemptsCount: 0 } : null;
    const newFlash = req.session?.formFlash;
    if (newFlash) delete req.session.formFlash;
    return renderWith(res, 'teacher/content/topic-form', {
      title: 'Новая тема',
      subject: req.subject, mode: 'create',
      topic: {
        title: '', description: '', content_url: '',
        assignment_url: '', assignment_id: null, status: 'draft',
        homework_text: null, available_from: null,
      },
      availableFromInput: '',
      assignment: null,
      assignmentDeadlineInput: '',
      initialHtml: '',
      error: null,
      defaultAssignmentMode,
      existingFiles: [],
      headExtra: topicHeadExtra(defaultAssignmentMode),
      quizInitial,
      flashes: newFlash ? [{ type: 'red', text: newFlash }] : undefined,
      query: flashQuery(req),
    });
  })
);

router.post(
  '/subjects/:subjectId/topics',
  checkTeacher, loadSubjectAsTeacher,
  uploadWithFallback(
    lectureUpload.array('files', filesPolicy.MAX_FILES_PER_UPLOAD),
    (err, req, res) => {
      const locals = topicFormLocalsFromBody(req, 'create', []);
      return renderErr(res, 'teacher/content/topic-form', locals, friendlyFileError(err));
    }
  ),
  handler(async (req, res) => {
    const files = req.files || [];
    const title = resolveTitle(req);
    const description = resolveDescription(req.body);
    const homework_text = resolveHomeworkText(req.body);
    const rawContent = pickStr(req.body.content_url, 1000);
    const rawAssign = resolveAssignmentUrl(req.body);
    const content_url = rawContent ? sanitizeUrlOrNull(rawContent) : null;
    const assignment_url = rawAssign ? sanitizeUrlOrNull(rawAssign) : null;
    const available_from = normalizeAvailableFrom(pickStr(req.body.available_from, 30));
    const status = ['draft', 'published'].includes(req.body.status) ? req.body.status : 'draft';
    const bodyMode = normalizeTopicMode(req.body.assignment_mode);

    const renderError = (msg) => {
      cleanupFiles(files);
      if (req.session) req.session.formFlash = sanitizeHtml(msg);
      return res.redirect(safeRedirect(req.headers.referer, `/subjects/${req.subject.id}/topics`));
    };
    if (!title) return renderError('Укажите название темы или задания.');
    if (rawContent && !content_url) return renderError('Ссылка на источник должна начинаться с http:// или https://.');
    if (rawAssign && !assignment_url) return renderError('Ссылка на ДЗ должна начинаться с http:// или https://.');

    if (bodyMode === 'quiz') {
      let payload;
      try { payload = JSON.parse(String(req.body.quiz_json || '{}')); }
      catch { return renderError('Некорректный JSON теста.'); }
      const v = validateQuizPayload(payload, { forPublish: status === 'published' });
      if (!v.ok) return renderError(v.errors.join('; '));
    }

    const tempTopic = { title, subject_id: req.subject.id, assignment_id: null };
    const assignmentId = bodyMode === 'quiz' ? null : await syncTopicAssignment({
      teacherId: req.session.teacherId, topic: tempTopic, body: req.body, topicStatus: status,
    });
    const publishedAt = status === 'published' ? nowSql() : null;

    let newTopicId;
    try {
      newTopicId = await db.transaction(async (client) => {
        const r = await client.query(
          `INSERT INTO topics
             (subject_id, title, description, assignment_id, homework_text, position,
              status, published_at, available_from)
           VALUES ($1, $2, $3, $4, $5,
                   (SELECT COALESCE(MAX(position), 0) + 1 FROM topics WHERE subject_id = $1),
                   $6, $7, $8)
           RETURNING id`,
          [req.subject.id, title, description || null, assignmentId, homework_text,
            status, publishedAt, available_from]
        );
        const topicId = Number(r.rows[0].id);
        await saveTopicLinks(client, topicId, { contentUrl: content_url, assignmentUrl: assignment_url });
        for (let i = 0; i < files.length; i++) {
          await attachments.addAttachment('topic', topicId, {
            stored_name: req.storedNames[i],
            filename: path.basename(fixFilename(files[i].originalname)).slice(0, MAX_FILENAME_LEN),
            filesize: files[i].size,
          }, client);
        }
        return topicId;
      });
    } catch (e) {
      cleanupFiles(files);
      throw e;
    }

    if (bodyMode === 'quiz') {
      const qr = await applyQuizModeOnTopicSave({
        topicId: newTopicId,
        teacherId: req.session.teacherId,
        mode: bodyMode,
        quizJson: String(req.body.quiz_json || '{}'),
      });
      if (!qr.ok) {
        await lifecycle.softDeleteTopic(newTopicId);
        return renderError(qr.error || 'Не удалось сохранить тест.');
      }
    }
    await audit(req, 'topic.create', 'topic', newTopicId, {
      title, subject_id: req.subject.id,
      assignment_id: assignmentId || null, status, available_from, mode: bodyMode,
    });
    const action = pickStr(req.body._action, 20) || 'open';
    if (action === 'again') {
      return res.redirect(`/subjects/${req.subject.id}/topics/new?assignment_mode=${bodyMode}&added=1`);
    }
    if (assignmentId) {
      return res.redirect(`/subjects/${req.subject.id}/assignments/${assignmentId}?created=1`);
    }
    return res.redirect(`/subjects/${req.subject.id}/topics/${newTopicId}?created=1`);
  })
);

router.get(
  '/subjects/:subjectId/topics/import',
  checkTeacher, loadSubjectAsTeacher,
  handler((req, res) => {
    return renderWith(res, 'teacher/content/topics-import', {
      title: 'Импорт тем', subject: req.subject, result: null, error: null,
    });
  })
);

router.get(
  '/subjects/:subjectId/topics/import/template',
  checkTeacher, loadSubjectAsTeacher,
  handler((req, res) => {
    const csv = '\uFEFF' + [
      'title;description;content_url;assignment_url;available_from;status',
      'Название темы;Краткое описание темы;https://example.com/material;https://example.com/submit;2026-01-15T08:00;published',
      'Вторая тема;Описание второй темы;;;;draft',
    ].join('\r\n') + '\r\n';
    const filename = `template-topics-${req.subject.id}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    return res.send(csv);
  })
);

router.post(
  '/subjects/:subjectId/topics/import',
  checkTeacher, loadSubjectAsTeacher,
  csvTopicUpload.single('file'),
  handler(async (req, res) => {
    const locals = { title: 'Импорт тем', subject: req.subject, result: null };
    if (!req.file || !req.file.buffer) {
      return renderErr(res, 'teacher/content/topics-import', locals, 'Файл не загружен.');
    }
    const text = req.file.buffer.toString('utf8').replace(/^\uFEFF/, '');
    const { rows } = parseCsv(text);
    if (rows.length === 0) {
      return renderErr(res, 'teacher/content/topics-import', locals, 'Файл пустой.');
    }
    if (rows.length > MAX_IMPORT_ROWS) {
      return renderErr(res, 'teacher/content/topics-import', locals,
        `Файл содержит ${rows.length} строк. Максимум ${MAX_IMPORT_ROWS} за один импорт.`);
    }
    const result = { created: 0, errors: [] };
    await db.transaction(async (client) => {
      for (let i = 0; i < rows.length; i++) {
        const lineNum = i + 2;
        const row = rows[i];
        const title = pick(row, ['title', 'тема', 'название']).slice(0, 200);
        const rawDescription = pick(row, ['description', 'описание']);
        let description = null;
        if (rawDescription) {
          description = rawDescription.includes('<')
            ? sanitizeHtml(rawDescription).slice(0, MAX_DESCRIPTION_LENGTH)
            : textToHtml(rawDescription).slice(0, MAX_DESCRIPTION_LENGTH);
        }
        const rawContent = pick(row, ['content_url', 'url', 'ссылка', 'материал']).slice(0, 1000);
        const rawAssign = pick(row, ['assignment_url', 'assignment', 'задание', 'сдача']).slice(0, 1000);
        const content_url = rawContent ? sanitizeUrlOrNull(rawContent) : null;
        const assignment_url = rawAssign ? sanitizeUrlOrNull(rawAssign) : null;
        const rawAvailable = pick(row, ['available_from', 'доступно_с']).slice(0, 30);
        const available_from = normalizeAvailableFrom(rawAvailable);
        const statusRaw = pick(row, ['status', 'статус']).toLowerCase();
        const status = (statusRaw === 'draft' || statusRaw === 'черновик') ? 'draft' : 'published';

        if (!title) { result.errors.push({ line: lineNum, reason: 'пустое название' }); continue; }
        if (rawContent && !content_url) {
          result.errors.push({ line: lineNum, reason: 'некорректный content_url' }); continue;
        }
        if (rawAssign && !assignment_url) {
          result.errors.push({ line: lineNum, reason: 'некорректный assignment_url' }); continue;
        }
        if (rawAvailable && !available_from) {
          result.errors.push({ line: lineNum, reason: 'некорректный available_from (ожидается YYYY-MM-DDTHH:MM)' });
          continue;
        }
        const inserted = await client.query(
          `INSERT INTO topics
             (subject_id, title, description, assignment_id, homework_text, position,
              status, published_at, available_from)
           VALUES ($1, $2, $3, NULL, NULL,
                   (SELECT COALESCE(MAX(position), 0) + 1 FROM topics WHERE subject_id = $1),
                   $4, $5, $6)
           RETURNING id`,
          [req.subject.id, title, description,
            status, status === 'published' ? nowSql() : null, available_from]
        );
        await saveTopicLinks(client, inserted.rows[0].id, { contentUrl: content_url, assignmentUrl: assignment_url });
        result.created++;
      }
    });
    if (result.created > 0) {
      await audit(req, 'topic.import', 'subject', req.subject.id, {
        created: result.created, errors: result.errors.length,
      });
    }
    return renderWith(res, 'teacher/content/topics-import', {
      title: 'Импорт тем', subject: req.subject, result, error: null,
    });
  })
);

router.get(
  '/subjects/:subjectId/topics/:topicId/edit',
  checkTeacher, loadSubjectAsTeacher, loadTopicAsTeacher,
  handler(async (req, res) => {
    const assignment = req.topic.assignment_id
      ? (await db.query(
        'SELECT * FROM assignments WHERE id = $1 AND deleted_at IS NULL', [req.topic.assignment_id]
      )).rows[0]
      : null;
    const rawDesc = req.topic.description || '';
    const initialHtml = rawDesc.includes('<') ? rawDesc : (rawDesc ? textToHtml(rawDesc) : '');
    let defaultAssignmentMode;
    if (req.topic.quiz_id) defaultAssignmentMode = 'quiz';
    else if (req.topic.assignment_id) defaultAssignmentMode = 'internal';
    else if (!req.topic.homework_text && !req.topic.assignment_url) defaultAssignmentMode = 'none_no_hw';
    else defaultAssignmentMode = 'none_with_hw';

    const quizInitial = defaultAssignmentMode === 'quiz'
      ? (await getQuizForEditor(req.topic.id) || { quiz: null, attemptsCount: 0 })
      : null;
    const editFlash = req.session?.formFlash;
    if (editFlash) delete req.session.formFlash;
    return renderWith(res, 'teacher/content/topic-form', {
      title: 'Редактировать тему',
      subject: req.subject, mode: 'edit',
      topic: req.topic, assignment,
      availableFromInput: toInputDatetime(req.topic.available_from),
      assignmentDeadlineInput: assignment && assignment.deadline ? toInputDatetime(assignment.deadline) : '',
      initialHtml,
      error: null,
      defaultAssignmentMode,
      existingFiles: req.topic.attachments,
      headExtra: topicHeadExtra(defaultAssignmentMode),
      quizInitial,
      flashes: editFlash ? [{ type: 'red', text: editFlash }] : undefined,
      query: flashQuery(req),
    });
  })
);

router.get(
  '/subjects/:subjectId/topics/:topicId',
  checkTeacher, loadSubjectAsTeacher, loadTopicAsTeacher,
  handler((req, res) => {
    if (req.topic.assignment_id) {
      return res.redirect(`/subjects/${req.subject.id}/assignments/${req.topic.assignment_id}`);
    }
    return renderWith(res, 'teacher/content/topic-view', {
      title: req.topic.title, subject: req.subject,
      topic: { ...req.topic, description: sanitizeHtml(String(req.topic.description || '')) },
      query: flashQuery(req),
    });
  })
);

router.post(
  '/subjects/:subjectId/topics/:topicId',
  checkTeacher, loadSubjectAsTeacher, loadTopicAsTeacher,
  uploadWithFallback(
    lectureUpload.array('files', filesPolicy.MAX_FILES_PER_UPLOAD),
    async (err, req, res, next) => {
      try {
        const existingFiles = await attachments.listAttachments('topic', req.topic.id);
        const locals = topicFormLocalsFromBody(req, 'edit', existingFiles);
        return renderErr(res, 'teacher/content/topic-form', locals, friendlyFileError(err));
      } catch (e) { return next(e); }
    }
  ),
  handler(async (req, res) => {
    const files = req.files || [];
    const title = resolveTitle(req);
    const description = resolveDescription(req.body);
    const homework_text = resolveHomeworkText(req.body);
    const rawContent = pickStr(req.body.content_url, 1000);
    const rawAssign = resolveAssignmentUrl(req.body);
    const content_url = rawContent ? sanitizeUrlOrNull(rawContent) : null;
    const assignment_url = rawAssign ? sanitizeUrlOrNull(rawAssign) : null;
    const available_from = normalizeAvailableFrom(pickStr(req.body.available_from, 30));
    const status = req.topic.status === 'finished' ? 'finished'
      : (['draft', 'published'].includes(req.body.status) ? req.body.status : 'published');
    const bodyMode = normalizeTopicMode(req.body.assignment_mode);
    const existingFiles = await attachments.listAttachments('topic', req.topic.id);
    const editUrl = `/subjects/${req.subject.id}/topics/${req.topic.id}/edit`;

    const renderError = (msg) => {
      cleanupFiles(files);
      if (req.session) req.session.formFlash = sanitizeHtml(msg);
      return res.redirect(safeRedirect(req.headers.referer, editUrl));
    };
    if (!title) return renderError('Укажите название темы или задания.');
    if (rawContent && !content_url) return renderError('Ссылка на источник должна начинаться с http:// или https://.');
    if (rawAssign && !assignment_url) return renderError('Ссылка на ДЗ должна начинаться с http:// или https://.');

    if (bodyMode === 'quiz') {
      let payload;
      try { payload = JSON.parse(String(req.body.quiz_json || '{}')); }
      catch { return renderError('Некорректный JSON теста.'); }
      const v = validateQuizPayload(payload, { forPublish: status === 'published' });
      if (!v.ok) return renderError(v.errors.join('; '));
    }

    const prevMode = req.topic.quiz_id ? 'quiz' : (req.topic.assignment_id ? 'internal' : 'none');
    if (prevMode === 'quiz' && bodyMode !== 'quiz') {
      const detach = await applyQuizModeOnTopicSave({
        topicId: req.topic.id, teacherId: req.session.teacherId, mode: bodyMode, quizJson: '{}',
      });
      if (!detach.ok) {
        cleanupFiles(files);
        const locals = topicFormLocalsFromBody(req, 'edit', existingFiles);
        return renderErr(res, 'teacher/content/topic-form', locals,
          detach.error || 'Нельзя изменить тип темы.');
      }
    }

    const assignmentId = bodyMode === 'quiz' ? null : await syncTopicAssignment({
      teacherId: req.session.teacherId, topic: req.topic, body: req.body, topicStatus: status,
    });
    const publishedAt = status === 'published'
      ? (req.topic.published_at || nowSql())
      : (req.topic.published_at || null);
    const removeIds = pickIds(req.body.remove_file_ids);
    const removedStored = [];
    try {
      await db.transaction(async (client) => {
        await client.query(
          `UPDATE topics SET title = $1, description = $2, assignment_id = $3,
                  homework_text = $4, status = $5, published_at = $6, available_from = $7
           WHERE id = $8`,
          [title, description || null, assignmentId, homework_text,
            status, publishedAt, available_from, req.topic.id]
        );
        await saveTopicLinks(client, req.topic.id, { contentUrl: content_url, assignmentUrl: assignment_url });
        for (const id of removeIds) {
          const a = await attachments.getAttachment(id);
          if (a && a.owner_kind === 'topic' && Number(a.owner_id) === Number(req.topic.id)) {
            removedStored.push(a.stored_name);
            await attachments.removeAttachment(id, client);
          }
        }
        for (let i = 0; i < files.length; i++) {
          await attachments.addAttachment('topic', req.topic.id, {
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

    if (bodyMode === 'quiz') {
      const qr = await applyQuizModeOnTopicSave({
        topicId: req.topic.id, teacherId: req.session.teacherId,
        mode: bodyMode, quizJson: String(req.body.quiz_json || '{}'),
      });
      if (!qr.ok) {
        cleanupFiles(files);
        const locals = topicFormLocalsFromBody(req, 'edit', existingFiles);
        return renderErr(res, 'teacher/content/topic-form', locals, qr.error || 'Не удалось сохранить тест.');
      }
    }
    for (const sn of removedStored) await unlinkStored(sn);

    await audit(req, 'topic.update', 'topic', req.topic.id, {
      title, subject_id: req.subject.id,
      assignment_id: assignmentId || null, status, available_from, mode: bodyMode,
    });
    const action = pickStr(req.body._action, 20) || 'open';
    if (action === 'again') {
      return res.redirect(`/subjects/${req.subject.id}/topics/new?assignment_mode=${bodyMode}&added=1`);
    }
    if (assignmentId) {
      return res.redirect(`/subjects/${req.subject.id}/assignments/${assignmentId}?updated=1`);
    }
    return res.redirect(`/subjects/${req.subject.id}/topics/${req.topic.id}?updated=1`);
  })
);

router.post(
  '/subjects/:subjectId/topics/:topicId/publish',
  checkTeacher, loadSubjectAsTeacher, loadTopicAsTeacher,
  handler(async (req, res) => {
    if (req.topic.status === 'finished') {
      return res.redirect(`/subjects/${req.subject.id}/topics`);
    }
    const publishedAt = nowSql();
    await db.query(
      `UPDATE topics SET status = 'published', published_at = $1 WHERE id = $2`,
      [publishedAt, req.topic.id]
    );
    await audit(req, 'topic.publish', 'topic', req.topic.id, {
      title: req.topic.title, subject_id: req.subject.id,
    });
    return res.redirect(`/subjects/${req.subject.id}/topics?published=1`);
  })
);

router.post(
  '/subjects/:subjectId/topics/:topicId/delete',
  checkTeacher, loadSubjectAsTeacher, loadTopicAsTeacher,
  handler(async (req, res) => {
    const result = await lifecycle.softDeleteTopic(req.topic.id);
    await audit(req, 'topic.delete', 'topic', req.topic.id, {
      title: req.topic.title, subject_id: req.subject.id,
      assignment_id: req.topic.assignment_id || null,
      assignment_action: result.assignmentAction || null,
      mode: 'soft', by: 'teacher',
    });
    return res.redirect(`/subjects/${req.subject.id}/topics?deleted=1`);
  })
);

module.exports = router;