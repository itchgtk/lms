/**
 * @file Маршруты управления заданиями.
 * @module routes/teacher/content-assignments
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
const { pickStr, pickInt, pickIds } = require('../shared/form');
const { loadSubjectAsTeacher, loadAssignmentAsTeacher } = require('../../services/loaders');
const { safeJoin, fixFilename, flashQuery } = require('../../utils/helpers');
const { sanitizeHtml } = require('../../utils/system/sanitize');
const { assignmentUpload } = require('../../utils/storage');
const attachments = require('../../utils/file/attachments');
const lifecycle = require('../../utils/system/lifecycle');
const {
  toInputDatetime, getSubjectCounts, normalizeDeadline,
  assignmentFormLocalsFromBody,
} = require('./content-form');

const MAX_FILENAME_LEN = 255;

function toPlain(html) {
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function cleanupFiles(files) {
  for (const f of files || []) {
    if (!f.path) continue;
    fs.promises.unlink(f.path).catch((e) => {
      if (e.code !== 'ENOENT') console.error('[assignment] cleanup:', e.code || e.message);
    });
  }
}

async function unlinkStored(storedName) {
  try {
    await fs.promises.unlink(safeJoin(config.STORAGE_DIR, storedName));
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[assignment] unlink:', e.code || e.message);
  }
}

router.get(
  '/assignments',
  checkTeacher,
  handler(async (req, res) => {
    const tid = req.session.teacherId;
    const q = pickStr(req.query.q, 100);
    const subjectFilter = pickInt(req.query.subject);
    const afilter = ['all', 'pending', 'draft'].includes(req.query.afilter) ? req.query.afilter : 'all';

    let where = `WHERE s.created_by = $1 AND s.status = 'active' AND s.deleted_at IS NULL
                  AND t.assignment_id IS NOT NULL AND t.deleted_at IS NULL`;
    const params = [tid];
    if (subjectFilter) { where += ` AND s.id = $${params.length + 1}`; params.push(subjectFilter); }
    if (afilter === 'draft') { where += ' AND t.status = \'draft\''; }
    if (q) {
      const n = params.length + 1;
      where += ` AND (t.title ILIKE $${n} OR t.description ILIKE $${n} OR s.title ILIKE $${n})`;
      params.push(`%${q}%`);
    }
    const topics = (await db.query(
      `SELECT t.*, s.id AS subject_id, s.title AS subject_title,
              a.title AS assignment_title, a.deadline AS assignment_deadline, a.status AS assignment_status,
              (SELECT COUNT(*) FROM submissions sub
                WHERE sub.assignment_id = t.assignment_id AND sub.deleted_at IS NULL) AS works_count,
              (SELECT COUNT(*) FROM submissions sub
                WHERE sub.assignment_id = t.assignment_id AND sub.status = 'pending'
                  AND sub.deleted_at IS NULL) AS pending_count
       FROM topics t
       JOIN subjects s ON s.id = t.subject_id
       LEFT JOIN assignments a ON a.id = t.assignment_id
       ${where}
       ORDER BY s.title, t.position, t.id`,
      params
    )).rows;
    const filtered = afilter === 'pending' ? topics.filter((t) => t.pending_count > 0) : topics;

    let countWhere = `WHERE s.created_by = $1 AND s.status = 'active' AND s.deleted_at IS NULL
                       AND t.assignment_id IS NOT NULL AND t.deleted_at IS NULL`;
    const countParams = [tid];
    if (subjectFilter) { countWhere += ' AND s.id = $2'; countParams.push(subjectFilter); }
    const c = (await db.query(
      `SELECT COUNT(*) AS total,
              COUNT(*) FILTER (WHERE t.status = 'draft') AS draft,
              COUNT(*) FILTER (WHERE EXISTS (
                SELECT 1 FROM submissions sub
                WHERE sub.assignment_id = t.assignment_id AND sub.status = 'pending'
                  AND sub.deleted_at IS NULL)) AS pending
       FROM topics t JOIN subjects s ON s.id = t.subject_id ${countWhere}`,
      countParams
    )).rows[0];
    const counts = { all: Number(c.total), pending: Number(c.pending), draft: Number(c.draft) };

    const allSubjects = (await db.query(
      "SELECT id, title FROM subjects WHERE created_by = $1 AND status = 'active' AND deleted_at IS NULL ORDER BY title",
      [tid]
    )).rows;
    return renderWith(res, 'teacher/content/topics-list', {
      title: 'Задания',
      topics: filtered, subjects: allSubjects, counts,
      subjectsCount: allSubjects.length,
      singleSubjectId: allSubjects.length === 1 ? allSubjects[0].id : null,
      q, subjectFilter, afilter,
    });
  })
);

router.get(
  '/subjects/:subjectId/assignments',
  checkTeacher, loadSubjectAsTeacher,
  handler(async (req, res) => {
    const q = pickStr(req.query.q, 100);
    const wfilter = ['pending', 'accepted', 'all'].includes(req.query.wfilter) ? req.query.wfilter : 'all';
    let where = ' WHERE a.subject_id = $1 AND a.deleted_at IS NULL';
    const params = [req.subject.id];
    if (q) {
      const n = params.length + 1;
      where += ` AND (a.title ILIKE $${n} OR a.description ILIKE $${n})`;
      params.push(`%${q}%`);
    }
    const allAssignments = (await db.query(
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
         FROM assignments a ${where}
         ORDER BY (a.status = 'active') DESC, a.created_at DESC, a.id DESC`,
      params
    )).rows;
    let assignments = allAssignments;
    if (wfilter === 'pending') assignments = allAssignments.filter((a) => a.pending_count > 0);
    else if (wfilter === 'accepted') assignments = allAssignments.filter((a) => a.accepted_count > 0);

    const groups = (await db.query(
      `SELECT g.id, g.name,
              (SELECT COUNT(*) FROM students st
                WHERE st.group_id = g.id) AS students_count
       FROM teacher_groups tg JOIN groups g ON g.id = tg.group_id
       WHERE tg.subject_id = $1
       ORDER BY g.name`, [req.subject.id]
    )).rows;
    const totalStudents = groups.reduce((sum, g) => sum + Number(g.students_count), 0);
    return renderWith(res, 'teacher/content/assignments-list', {
      title: req.subject.title,
      subject: req.subject,
      assignments: assignments.map((a) => {
        const html = sanitizeHtml(String(a.description || ''));
        return { ...a, description: html, description_plain: toPlain(html) };
      }),
      groups, totalStudents,
      counts: await getSubjectCounts(req.subject.id),
      workCounts: {
        all: allAssignments.length,
        pending: allAssignments.filter((a) => a.pending_count > 0).length,
        accepted: allAssignments.filter((a) => a.accepted_count > 0).length,
      },
      q, wfilter,
      query: flashQuery(req),
    });
  })
);

router.get(
  '/subjects/:subjectId/assignments/new',
  checkTeacher, loadSubjectAsTeacher,
  handler(async (req, res) => {
    return renderWith(res, 'teacher/content/assignment-form', {
      title: 'Новое задание',
      subject: req.subject, mode: 'create',
      assignment: { title: '', description: '', deadline: '' },
      deadlineInput: '', error: null,
      existingFiles: [],
      counts: await getSubjectCounts(req.subject.id),
      query: flashQuery(req),
    });
  })
);

router.post(
  '/subjects/:subjectId/assignments',
  checkTeacher, loadSubjectAsTeacher,
  uploadWithFallback(
    assignmentUpload.array('files', filesPolicy.MAX_FILES_PER_UPLOAD),
    async (err, req, res, next) => {
      try {
        const locals = await assignmentFormLocalsFromBody(req, 'create', []);
        return renderErr(res, 'teacher/content/assignment-form', locals, friendlyFileError(err));
      } catch (e) { return next(e); }
    }
  ),
  handler(async (req, res) => {
    const files = req.files || [];
    const title = pickStr(req.body.title, 200);
    const description = sanitizeHtml(pickStr(req.body.description, 2000));
    const deadline = normalizeDeadline(req.body.deadline);
    const renderError = async (msg) => {
      cleanupFiles(files);
      const locals = await assignmentFormLocalsFromBody(req, 'create', []);
      return renderErr(res, 'teacher/content/assignment-form', locals, msg);
    };
    if (pickStr(req.body.external_url, 1000)) return renderError('Ссылка на материалы пока не поддерживается. Добавьте её в описание задания.');
    if (!title) return renderError('Укажите название задания.');

    let newId;
    try {
      newId = await db.transaction(async (client) => {
        const rawStatus = ['draft', 'active', 'finished'].includes(req.body.status)
          ? req.body.status
          : 'draft';
        const r = await client.query(
          `INSERT INTO assignments (subject_id, created_by, title, description, deadline, status)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [req.subject.id, req.session.teacherId, title, description || null, deadline, rawStatus]
        );
        const aid = Number(r.rows[0].id);
        for (let i = 0; i < files.length; i++) {
          await attachments.addAttachment('assignment', aid, {
            stored_name: req.storedNames[i],
            filename: path.basename(fixFilename(files[i].originalname)).slice(0, MAX_FILENAME_LEN),
            filesize: files[i].size,
          }, client);
        }
        return aid;
      });
    } catch (e) {
      cleanupFiles(files);
      throw e;
    }
    await audit(req, 'assignment.create', 'assignment', newId, {
      title, subject_id: req.subject.id,
    });
    const action = pickStr(req.body._action, 20) || 'open';
    if (action === 'again') return res.redirect(`/subjects/${req.subject.id}/assignments/new?added=1`);
    return res.redirect(`/subjects/${req.subject.id}/assignments/${newId}?created=1`);
  })
);

router.get(
  '/subjects/:subjectId/assignments/:assignmentId',
  checkTeacher, loadSubjectAsTeacher, loadAssignmentAsTeacher,
  handler(async (req, res) => {
    const groupFilter = pickInt(req.query.group);
    const topic = (await db.query(
      'SELECT * FROM topics WHERE assignment_id = $1 AND deleted_at IS NULL LIMIT 1',
      [req.assignment.id]
    )).rows[0] || null;
    if (topic) topic.attachments = await attachments.listAttachments('topic', topic.id);
    const attachedGroups = (await db.query(
      `SELECT DISTINCT g.id, g.name FROM teacher_groups tg JOIN groups g ON g.id = tg.group_id
       WHERE tg.subject_id = $1 AND g.deleted_at IS NULL ORDER BY g.name`,
      [req.subject.id]
    )).rows;
    let where = ' WHERE s.assignment_id = $1 AND s.deleted_at IS NULL';
    const params = [req.assignment.id];
    if (groupFilter) { where += ` AND g.id = $${params.length + 1}`; params.push(groupFilter); }
    const works = (await db.query(
      `SELECT s.*, u.full_name AS student_name, u.login AS student_login, g.name AS group_name,
              tg.teacher_id, tg.group_id,
              (SELECT COUNT(*) FROM conversations c
                JOIN messages m ON m.conversation_id = c.id
                LEFT JOIN conversation_reads cr ON cr.conversation_id = c.id AND cr.user_id = tg.teacher_id
                WHERE c.kind = 'submission' AND c.submission_id = s.id
                  AND m.author_id <> tg.teacher_id AND m.deleted_at IS NULL
                  AND (cr.last_read_at IS NULL OR m.created_at > cr.last_read_at)) AS unread_count,
              (SELECT COUNT(*) FROM submission_files sf WHERE sf.submission_id = s.id) AS files_count
        FROM submissions s
        JOIN users u ON u.id = s.student_id
        JOIN students st ON st.user_id = s.student_id
        JOIN groups g ON g.id = st.group_id
        LEFT JOIN teacher_groups tg ON tg.group_id = st.group_id AND tg.subject_id = $1
        ${where}
        ORDER BY s.uploaded_at DESC, s.id DESC`, [req.assignment.id, ...params]
    )).rows;
    const students = (await db.query(
      `SELECT u.id, u.full_name AS name, u.login, s.group_id, g.name AS group_name
       FROM students s JOIN users u ON u.id = s.user_id
       JOIN groups g ON g.id = s.group_id
       WHERE s.group_id IN (SELECT group_id FROM teacher_groups WHERE subject_id = $1)
         AND u.deleted_at IS NULL
       ORDER BY g.name, u.full_name`,
      [req.subject.id]
    )).rows;
    return renderWith(res, 'teacher/content/assignment', {
      title: req.assignment.title,
      subject: req.subject,
      assignment: { ...req.assignment, description: sanitizeHtml(String(req.assignment.description || '')) },
      topic: topic ? { ...topic, description: sanitizeHtml(String(topic.description || '')) } : null,
      works, students, attachedGroups,
      selectedGroup: groupFilter || null,
      deadlineInput: toInputDatetime(req.assignment.deadline),
      query: flashQuery(req),
    });
  })
);

router.get(
  '/subjects/:subjectId/assignments/:assignmentId/edit',
  checkTeacher, loadSubjectAsTeacher, loadAssignmentAsTeacher,
  handler(async (req, res) => {
    return renderWith(res, 'teacher/content/assignment-form', {
      title: 'Редактировать задание',
      subject: req.subject, mode: 'edit',
      assignment: { ...req.assignment, status: req.assignment.status || 'draft' },
      deadlineInput: toInputDatetime(req.assignment.deadline),
      error: null,
      existingFiles: req.assignment.attachments,
      counts: await getSubjectCounts(req.subject.id),
      query: flashQuery(req),
    });
  })
);

router.post(
  '/subjects/:subjectId/assignments/:assignmentId',
  checkTeacher, loadSubjectAsTeacher, loadAssignmentAsTeacher,
  uploadWithFallback(
    assignmentUpload.array('files', filesPolicy.MAX_FILES_PER_UPLOAD),
    async (err, req, res, next) => {
      try {
        const existingFiles = await attachments.listAttachments('assignment', req.assignment.id);
        const locals = await assignmentFormLocalsFromBody(req, 'edit', existingFiles);
        return renderErr(res, 'teacher/content/assignment-form', locals, friendlyFileError(err));
      } catch (e) { return next(e); }
    }
  ),
  handler(async (req, res) => {
    const files = req.files || [];
    const title = pickStr(req.body.title, 200);
    const description = sanitizeHtml(pickStr(req.body.description, 2000));
    const deadline = normalizeDeadline(req.body.deadline);
    const existingFiles = await attachments.listAttachments('assignment', req.assignment.id);
    const renderError = async (msg) => {
      cleanupFiles(files);
      const locals = await assignmentFormLocalsFromBody(req, 'edit', existingFiles);
      return renderErr(res, 'teacher/content/assignment-form', locals, msg);
    };
    if (pickStr(req.body.external_url, 1000)) return renderError('Ссылка на материалы пока не поддерживается. Добавьте её в описание задания.');
    if (!title) return renderError('Укажите название задания.');

    const removeIds = pickIds(req.body.remove_file_ids);
    const removedStored = [];
    try {
      await db.transaction(async (client) => {
        await client.query(
          `UPDATE assignments SET title = $1, description = $2, deadline = $3
           WHERE id = $4 AND deleted_at IS NULL`,
          [title, description || null, deadline, req.assignment.id]
        );
        for (const id of removeIds) {
          const a = await attachments.getAttachment(id);
          if (a && a.owner_kind === 'assignment' && Number(a.owner_id) === Number(req.assignment.id)) {
            removedStored.push(a.stored_name);
            await attachments.removeAttachment(id, client);
          }
        }
        for (let i = 0; i < files.length; i++) {
          await attachments.addAttachment('assignment', req.assignment.id, {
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
    // Файлы с диска — только после успешного коммита.
    for (const sn of removedStored) await unlinkStored(sn);

    await audit(req, 'assignment.update', 'assignment', req.assignment.id, {
      title, subject_id: req.subject.id,
    });
    const action = pickStr(req.body._action, 20) || 'open';
    if (action === 'again') return res.redirect(`/subjects/${req.subject.id}/assignments/new?added=1`);
    return res.redirect(`/subjects/${req.subject.id}/assignments/${req.assignment.id}?updated=1`);
  })
);

router.post(
  '/subjects/:subjectId/assignments/:assignmentId/publish',
  checkTeacher, loadSubjectAsTeacher, loadAssignmentAsTeacher,
  handler(async (req, res) => {
    if (req.assignment.status === 'finished') {
      return res.redirect(`/subjects/${req.subject.id}/assignments`);
    }
    await db.query(
      `UPDATE assignments SET status = 'active' WHERE id = $1`,
      [req.assignment.id]
    );
    await audit(req, 'assignment.publish', 'assignment', req.assignment.id, {
      title: req.assignment.title, subject_id: req.subject.id,
    });
    return res.redirect(`/subjects/${req.subject.id}/assignments?published=1`);
  })
);

router.post(
  '/subjects/:subjectId/assignments/:assignmentId/delete',
  checkTeacher, loadSubjectAsTeacher, loadAssignmentAsTeacher,
  handler(async (req, res) => {
    await lifecycle.softDelete('assignments', req.assignment.id);
    await audit(req, 'assignment.delete', 'assignment', req.assignment.id, {
      title: req.assignment.title, subject_id: req.subject.id,
      mode: 'soft', by: 'teacher',
    });
    return res.redirect(`/subjects/${req.subject.id}/assignments?deleted=1`);
  })
);

module.exports = router;