/**
 * @file Управление предметами преподавателя.
 * @module routes/teacher/content
 */
'use strict';
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const router = express.Router();
const db = require('../../database');
const filesPolicy = require('../../config/files');
const { checkTeacher } = require('../shared/authz');
const { rateLimitAction } = require('../../middleware/rateLimit');
const { handler, renderWith, renderErr, audit } = require('../shared/handlers');
const { flashQuery } = require('../../utils/helpers');
const { pickStr, pickInt, pickIds } = require('../shared/form');
const { loadSubjectAsTeacher } = require('../../services/loaders');
const { isValidImageBuffer } = require('../../utils/file/file-signature');
const { sanitizeHtml } = require('../../utils/system/sanitize');
const lifecycle = require('../../utils/system/lifecycle');
const { lectureImageUpload } = require('../../utils/storage');
const { getSubjectCounts } = require('./content-form');
const attachments = require('../../utils/file/attachments');

/** HTML → plain text для превью в списках. */
function toPlain(html) {
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Список предметов преподавателя.
 * @param {number} tid
 * @param {string} [q]
 * @param {number} [groupFilter]
 * @returns {Promise<Array>}
 */
async function loadMySubjects(tid, q, groupFilter) {
  let where = ' WHERE s.created_by = $1 AND s.deleted_at IS NULL';
  const params = [tid];
  if (q) {
    const n = params.length + 1;
    where += ` AND (s.title ILIKE $${n} OR s.description ILIKE $${n})`;
    params.push(`%${q}%`);
  }
  if (groupFilter) {
    where += ` AND EXISTS (SELECT 1 FROM teacher_groups tg
                             WHERE tg.subject_id = s.id AND tg.group_id = $${params.length + 1}
                               AND tg.teacher_id = $1)`;
    params.push(groupFilter);
  }
  return (await db.query(
    `SELECT s.*,
            (SELECT COUNT(*) FROM topics t
              WHERE t.subject_id = s.id AND t.status = 'published' AND t.deleted_at IS NULL) AS topics_count,
            (SELECT COUNT(*) FROM topics t
              WHERE t.subject_id = s.id AND t.deleted_at IS NULL) AS topics_total,
            (SELECT COUNT(DISTINCT tg.group_id) FROM teacher_groups tg
              WHERE tg.subject_id = s.id) AS groups_count,
            (SELECT COUNT(*) FROM assignments a
              WHERE a.subject_id = s.id AND a.status = 'active' AND a.deleted_at IS NULL) AS assignments_count,
            (SELECT string_agg(g.name, ', ') FROM teacher_groups tg
              JOIN groups g ON g.id = tg.group_id
              WHERE tg.subject_id = s.id) AS groups_list
     FROM subjects s ${where} ORDER BY s.title`, params
  )).rows;
}

router.get(
  '/subjects',
  checkTeacher,
  handler(async (req, res) => {
    const tid = req.session.teacherId;
    const q = pickStr(req.query.q, 100);
    let groupFilter = null;
    if (req.query.group) {
      const n = pickInt(req.query.group);
      if (!n) {
        return res.status(404).render('common/error', {
          title: 'Не найдено', message: 'Группа не найдена.',
        });
      }
      groupFilter = n;
    }
    const subjects = await loadMySubjects(tid, q, groupFilter);
    const myGroups = (await db.query(
      `SELECT DISTINCT g.id, g.name FROM teacher_groups tg
       JOIN groups g ON g.id = tg.group_id
       WHERE tg.teacher_id = $1 AND g.deleted_at IS NULL ORDER BY g.name`,
      [tid]
    )).rows;
    const trashCount = Number((await db.query(
      `SELECT (SELECT COUNT(*) FROM subjects WHERE created_by = $1 AND deleted_at IS NOT NULL)
             + (SELECT COUNT(*) FROM assignments a JOIN subjects s ON s.id = a.subject_id
                 WHERE s.created_by = $1 AND a.deleted_at IS NOT NULL)
             + (SELECT COUNT(*) FROM topics t JOIN subjects s ON s.id = t.subject_id
                 WHERE s.created_by = $1 AND t.deleted_at IS NOT NULL) AS c`,
      [tid]
    )).rows[0].c);
    return renderWith(res, 'teacher/content/subjects', {
      title: 'Мои предметы',
      subjects: subjects.map((s) => {
        const html = sanitizeHtml(String(s.description || ''));
        return { ...s, description: html, description_plain: toPlain(html) };
      }),
      q, myGroups, trashCount,
      selectedGroup: groupFilter ? String(groupFilter) : '',
    });
  })
);

router.get('/subjects/new', checkTeacher, handler((req, res) => {
  return renderWith(res, 'teacher/content/subject-form', {
    title: 'Новый предмет',
    mode: 'create',
    subject: { title: '', description: '' },
    attachGroupId: pickInt(req.query.attach),
    error: null,
  });
}));

router.post('/subjects', checkTeacher, handler(async (req, res) => {
  const title = pickStr(req.body.title, 200);
  const description = pickStr(req.body.description, 2000);
  const attachGroupId = pickInt(req.body.attach_group_id);
  if (!title) {
    return renderErr(res, 'teacher/content/subject-form', {
      title: 'Новый предмет', mode: 'create',
      subject: { title, description },
      attachGroupId,
    }, 'Укажите название предмета.');
  }
  const subjectId = await db.transaction(async (client) => {
    const r = await client.query(
      "INSERT INTO subjects (created_by, title, description, status) VALUES ($1, $2, $3, 'active') RETURNING id",
      [req.session.teacherId, title, description || null]
    );
    const sid = Number(r.rows[0].id);
    if (attachGroupId) {
      const isMyGroup = (await client.query(
        `SELECT 1 FROM groups g WHERE g.id = $2 AND g.deleted_at IS NULL`,
        [req.session.teacherId, attachGroupId]
      )).rows[0];
      if (isMyGroup) {
        await client.query(
          `INSERT INTO teacher_groups (subject_id, group_id, teacher_id)
           VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [sid, attachGroupId, req.session.teacherId]
        );
      }
    }
    return sid;
  });
  await audit(req, 'subject.create', 'subject', subjectId, {
    title, attach_group_id: attachGroupId || null,
  });
  const nextUrl = pickStr(req.body._next, 20) || 'topics';
  if (nextUrl === 'groups') return res.redirect(`/subjects/${subjectId}/groups?created=1`);
  return res.redirect(`/subjects/${subjectId}/topics?created=1`);
}));

router.get(
  '/subjects/:subjectId',
  checkTeacher, loadSubjectAsTeacher,
  handler(async (req, res) => {
    const tab = ['topics', 'groups', 'assignments', 'documents'].includes(req.query.tab)
      ? req.query.tab
      : 'topics';
    const subjectId = req.subject.id;
    const tid = req.session.teacherId;

    const topicsQ = pickStr(req.query.topics_q, 100);
    const typeFilter = ['lectures', 'quizzes', 'assignments'].includes(req.query.type)
      ? req.query.type : 'all';
    const wfilter = ['pending', 'accepted'].includes(req.query.wfilter)
      ? req.query.wfilter : 'all';

    const [
      topicsResult,
      groupsResult,
      assignmentsResult,
      documentsData,
    ] = await Promise.all([
      // Topics: без фильтра available_from — отложенные темы шаблон показывает с бейджем
      db.query(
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
         WHERE t.subject_id = $1 AND t.deleted_at IS NULL
         ORDER BY t.position ASC, t.id ASC`,
        [subjectId]
      ),
      // Groups
      db.query(
        `SELECT g.id, g.name,
                (SELECT COUNT(*) FROM students st
                  WHERE st.group_id = g.id) AS students_count,
                (SELECT COUNT(*) FROM submissions sub
                  JOIN assignments a ON a.id = sub.assignment_id
                  JOIN subjects sj ON sj.id = a.subject_id
                  WHERE sj.id = $1 AND sj.created_by = $2 AND sub.deleted_at IS NULL) AS works_count,
                (SELECT COUNT(*) FROM submissions sub
                  JOIN assignments a ON a.id = sub.assignment_id
                  JOIN subjects sj ON sj.id = a.subject_id
                  WHERE sj.id = $1 AND sj.created_by = $2
                    AND sub.status = 'pending' AND sub.deleted_at IS NULL) AS pending_count,
                EXISTS (SELECT 1 FROM teacher_groups tg
                        WHERE tg.subject_id = $1 AND tg.group_id = g.id
                          AND tg.teacher_id = $2)::int AS attached,
                1 AS subscribed
         FROM groups g
         WHERE g.deleted_at IS NULL
         ORDER BY g.name`,
        [subjectId, tid]
      ),
      // Assignments
      db.query(
        `SELECT a.*,
                (SELECT COUNT(*) FROM submissions sub
                  WHERE sub.assignment_id = a.id AND sub.deleted_at IS NULL) AS works_count,
                (SELECT COUNT(*) FROM submissions sub
                  WHERE sub.assignment_id = a.id AND sub.status = 'pending' AND sub.deleted_at IS NULL) AS pending_count,
                (SELECT COUNT(*) FROM submissions sub
                  WHERE sub.assignment_id = a.id AND sub.status = 'accepted' AND sub.deleted_at IS NULL) AS accepted_count,
                (SELECT COUNT(*) FROM submissions sub
                  WHERE sub.assignment_id = a.id AND sub.status = 'rejected' AND sub.deleted_at IS NULL) AS rejected_count,
                (SELECT COUNT(DISTINCT sub.student_id) FROM submissions sub
                  WHERE sub.assignment_id = a.id AND sub.deleted_at IS NULL) AS submitted_students
         FROM assignments a
         WHERE a.subject_id = $1 AND a.deleted_at IS NULL
         ORDER BY (a.status = 'active') DESC, a.created_at DESC, a.id DESC`,
        [subjectId]
      ),
      // Documents (folders + files)
      Promise.all([
        attachments.listSubjectFolders(subjectId),
        attachments.listAttachments('subject', subjectId),
        getSubjectCounts(subjectId),
      ]),
    ]);

    const allTopics = topicsResult.rows;
    const allGroups = groupsResult.rows;
    const [folders, files, counts] = documentsData;
    const attachedCount = allGroups.filter((g) => g.attached).length;

    // Темы: тип, отложенность, вложения + данные для модалки материалов
    const now = Date.now();
    const topicType = (t) => t.quiz_id ? 'quizzes'
      : (t.assignment_id || t.homework_text || t.assignment_url) ? 'assignments'
      : 'lectures';
    const topicFiles = await Promise.all(
      allTopics.map((t) => attachments.listAttachments('topic', t.id))
    );
    const materialsMap = {};
    allTopics.forEach((t, i) => {
      t.is_future = !!(t.available_from && new Date(t.available_from).getTime() > now);
      t.type = topicType(t);
      t.attachments = topicFiles[i] || [];
      const links = [];
      if (t.content_url) links.push({ title: 'Материал темы', url: t.content_url });
      if (t.assignment_url) links.push({ title: 'Домашнее задание', url: t.assignment_url });
      materialsMap[t.id] = { title: t.title, files: t.attachments, links };
    });

    const topicCounts = {
      all: allTopics.length,
      lectures: allTopics.filter((t) => t.type === 'lectures').length,
      quizzes: allTopics.filter((t) => t.type === 'quizzes').length,
      assignments: allTopics.filter((t) => t.type === 'assignments').length,
    };
    const qLower = topicsQ.toLowerCase();
    const topics = allTopics.filter((t) =>
      (typeFilter === 'all' || t.type === typeFilter) &&
      (!qLower || (t.title + ' ' + toPlain(String(t.description || ''))).toLowerCase().includes(qLower))
    );

    // Задания: превью описания + фильтр чипов
    const assignments = assignmentsResult.rows.map((a) => ({
      ...a,
      description_plain: toPlain(sanitizeHtml(String(a.description || ''))),
    }));
    const workCounts = {
      all: assignments.length,
      pending: assignments.filter((a) => a.pending_count > 0).length,
      accepted: assignments.filter((a) => a.accepted_count > 0).length,
    };
    const visibleAssignments = wfilter === 'all'
      ? assignments
      : assignments.filter((a) => a[`${wfilter}_count`] > 0);

    // Студенты только привязанных групп
    const totalStudents = allGroups
      .filter((g) => g.attached)
      .reduce((sum, g) => sum + Number(g.students_count || 0), 0);

    return res.render('teacher/content/subject-topics', {
      title: req.subject.title,
      subject: req.subject,
      tab,
      topics, topicCounts, topicsQ, typeFilter,
      allGroups, attachedCount,
      assignments: visibleAssignments, workCounts, totalStudents,
      folders, files, counts,
      materialsData: JSON.stringify(materialsMap).replace(/</g, '\\u003c'),
      query: { ...flashQuery(req), wfilter },
      MAX_FILE_SIZE_MB: filesPolicy.MAX_FILE_SIZE_MB,
      MAX_FILES_PER_UPLOAD: filesPolicy.MAX_FILES_PER_UPLOAD,
      UPLOAD_EXTENSIONS: filesPolicy.UPLOAD_EXTENSIONS,
    });
  })
);

router.get(
  '/subjects/:subjectId/edit',
  checkTeacher, loadSubjectAsTeacher,
  handler((req, res) => {
    return renderWith(res, 'teacher/content/subject-form', {
      title: 'Редактировать предмет',
      mode: 'edit',
      subject: req.subject,
      attachGroupId: null,
      error: null,
    });
  })
);

router.post(
  '/subjects/:subjectId',
  checkTeacher, loadSubjectAsTeacher,
  handler(async (req, res) => {
    const title = pickStr(req.body.title, 200);
    const description = pickStr(req.body.description, 2000);
    if (!title) {
      return renderErr(res, 'teacher/content/subject-form', {
        title: 'Редактировать предмет', mode: 'edit',
        subject: { ...req.subject, title, description },
        attachGroupId: null,
      }, 'Укажите название предмета.');
    }
    await db.query(
      'UPDATE subjects SET title = $1, description = $2 WHERE id = $3 AND deleted_at IS NULL',
      [title, description || null, req.subject.id]
    );
    await audit(req, 'subject.update', 'subject', req.subject.id, {
      title, prev_title: req.subject.title,
    });
    return res.redirect(`/subjects/${req.subject.id}/topics?updated=1`);
  })
);

router.post(
  '/subjects/:subjectId/delete',
  checkTeacher, loadSubjectAsTeacher,
  handler(async (req, res) => {
    await lifecycle.softDelete('subjects', req.subject.id);
    await audit(req, 'subject.delete', 'subject', req.subject.id, {
      title: req.subject.title, mode: 'soft', by: 'teacher',
    });
    return res.redirect('/subjects?deleted=1');
  })
);

router.post(
  '/subjects/:subjectId/images',
  checkTeacher, loadSubjectAsTeacher,
  rateLimitAction('lecture_image', { max: 30, windowMs: 60_000, blockMs: 60_000 }),
  handler((req, res, next) => {
    lectureImageUpload.single('image')(req, res, async (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({
            ok: false, error: 'file_too_large',
            message: `Файл больше ${filesPolicy.MAX_FILE_SIZE_MB} МБ`,
          });
        }
        if (err.code === 'INVALID_IMAGE_TYPE') {
          return res.status(400).json({
            ok: false, error: 'invalid_image_type',
            message: 'Только ' + filesPolicy.formatExtList(filesPolicy.IMAGE_EXTENSIONS),
          });
        }
        return res.status(400).json({
          ok: false, error: 'upload_failed',
          message: err.message || 'Ошибка загрузки',
        });
      }
      try {
        if (!req.file) {
          return res.status(400).json({ ok: false, error: 'no_file', message: 'Файл не передан' });
        }
        const meta = req.lectureImageMeta;
        if (!meta || !meta.filename) {
          await fs.promises.unlink(req.file.path).catch(() => {});
          return res.status(500).json({
            ok: false, error: 'save_failed', message: 'Не удалось сохранить файл',
          });
        }
        const imageBytes = await fs.promises.readFile(req.file.path);
        // MIME — из центральной таблицы config/files, без локального дубля.
        const expectedMime = filesPolicy.getMimeType(req.file.filename);
        if (!expectedMime.startsWith('image/') || !isValidImageBuffer(imageBytes, expectedMime)) {
          await fs.promises.unlink(req.file.path).catch(() => {});
          return res.status(400).json({
            ok: false, error: 'invalid_signature',
            message: 'Содержимое не соответствует формату изображения',
          });
        }
        return res.json({
          ok: true,
          url: `/uploads/lecture-images/${req.subject.id}/${meta.filename}`,
        });
      } catch (e) {
        if (req.file?.path) await fs.promises.unlink(req.file.path).catch(() => {});
        return next(e);
      }
    });
  })
);

// Старые маршруты → редирект на unified с ?tab=
router.get(
  '/subjects/:subjectId/groups',
  checkTeacher, loadSubjectAsTeacher,
  handler((req, res) => res.redirect(`/subjects/${req.subject.id}?tab=groups`))
);

router.get(
  '/subjects/:subjectId/assignments',
  checkTeacher, loadSubjectAsTeacher,
  handler((req, res) => {
    const qs = new URLSearchParams({ tab: 'assignments' });
    const wf = pickStr(req.query.wfilter, 20);
    if (wf) qs.set('wfilter', wf);
    return res.redirect(`/subjects/${req.subject.id}?${qs.toString()}`);
  })
);

router.get(
  '/subjects/:subjectId/documents',
  checkTeacher, loadSubjectAsTeacher,
  handler((req, res) => res.redirect(`/subjects/${req.subject.id}?tab=documents`))
);

router.get(
  '/subjects/:subjectId/groups-real',
  checkTeacher, loadSubjectAsTeacher,
  handler(async (req, res) => {
    const allGroups = (await db.query(
      `SELECT g.id, g.name,
              (SELECT COUNT(*) FROM students st
                WHERE st.group_id = g.id) AS students_count,
              (SELECT COUNT(*) FROM submissions sub
                JOIN assignments a ON a.id = sub.assignment_id
                JOIN subjects sj ON sj.id = a.subject_id
                WHERE sj.id = $1 AND sj.created_by = $2 AND sub.deleted_at IS NULL) AS works_count,
              (SELECT COUNT(*) FROM submissions sub
                JOIN assignments a ON a.id = sub.assignment_id
                JOIN subjects sj ON sj.id = a.subject_id
                WHERE sj.id = $1 AND sj.created_by = $2
                  AND sub.status = 'pending' AND sub.deleted_at IS NULL) AS pending_count,
              EXISTS (SELECT 1 FROM teacher_groups tg
                      WHERE tg.subject_id = $1 AND tg.group_id = g.id
                        AND tg.teacher_id = $2)::int AS attached,
              1 AS subscribed
       FROM groups g
       WHERE g.deleted_at IS NULL
       ORDER BY g.name`,
      [req.subject.id, req.session.teacherId]
    )).rows;
    const attachedCount = allGroups.filter((g) => g.attached).length;
    return renderWith(res, 'teacher/content/subject-groups', {
      title: req.subject.title,
      subject: { ...req.subject, description: sanitizeHtml(String(req.subject.description || '')) },
      allGroups,
      attachedCount,
      notSubscribed: 0,
      counts: await getSubjectCounts(req.subject.id),
      query: flashQuery(req),
    });
  })
);

router.post(
  '/subjects/:subjectId/groups-real',
  checkTeacher, loadSubjectAsTeacher,
  handler(async (req, res) => {
    const groupIds = [...new Set(pickIds(req.body.group_ids))];
    const validGroups = groupIds.length > 0
      ? (await db.query('SELECT id AS group_id FROM groups WHERE id = ANY($1::int[]) AND deleted_at IS NULL', [groupIds])).rows
      : [];
    const validIds = new Set(validGroups.map((g) => Number(g.group_id)));
    const invalid = groupIds.filter((gid) => !validIds.has(gid));
    if (invalid.length > 0) {
      return res.redirect(`/subjects/${req.subject.id}?tab=groups&error=${encodeURIComponent('Choose valid groups for this subject.')}`);
    }
    await db.transaction(async (client) => {
      await client.query(
        `DELETE FROM teacher_groups
         WHERE subject_id = $1 AND teacher_id = $2`,
        [req.subject.id, req.session.teacherId]
      );
      if (groupIds.length > 0) {
        await client.query(
          `INSERT INTO teacher_groups (subject_id, group_id, teacher_id)
           SELECT $1, group_id, $3 FROM unnest($2::int[]) AS group_id`,
          [req.subject.id, groupIds, req.session.teacherId]
        );
      }
    });
    await audit(req, 'subject_teacher_groups.update', 'subject', req.subject.id, { group_ids: groupIds });
    return res.redirect(`/subjects/${req.subject.id}?tab=groups&saved=1`);
  })
);

router.post(
  '/subjects/:subjectId/subscribe/:groupId',
  checkTeacher, loadSubjectAsTeacher,
  handler(async (req, res) => {
    const groupId = pickInt(req.params.groupId);
    if (!groupId) return res.status(400).send('Некорректный ID группы');
    const isMyGroup = (await db.query(
      `SELECT 1 FROM groups g WHERE g.id = $1 AND g.deleted_at IS NULL`,
      [groupId]
    )).rows[0];
    if (!isMyGroup) return res.status(403).send('Группа не принадлежит преподавателю');
    await db.query(
      `INSERT INTO teacher_groups (subject_id, group_id, teacher_id)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [req.subject.id, groupId, req.session.teacherId]
    );
    await audit(req, 'teacher.subscribe_group', 'group', groupId, { subject_id: req.subject.id });
    return res.redirect(`/subjects/${req.subject.id}?tab=groups`);
  })
);

router.use(require('./content-subjects-documents'));
router.use(require('./content-topics'));
router.use(require('./content-assignments'));

module.exports = router;