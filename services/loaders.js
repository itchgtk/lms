/**
 * @file Загрузчики сущностей.
 * @module services/loaders
 */
'use strict';
const db = require('../database');
const { nowSql } = require('../utils/data/dates');
const attachments = require('../utils/file/attachments');
const { resolvePairMode, topicVisibleForStudent } = require('../routes/files/access');

const SESSION_COOKIE = 'workstud.sid';

function notFound(res, message = 'Объект не найден.') {
  return res.status(404).render('common/error', { title: 'Не найдено', message });
}

function dropSession(req, res, to = '/login') {
  return req.session.destroy((err) => {
    if (err) console.error('[loaders] session.destroy:', err.message);
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    return res.redirect(to);
  });
}

/** Строка студента без секретов — уходит в шаблоны. */
function publicStudent(row) {
  if (!row) return null;
  const { password_hash, activation_code, ...rest } = row;
  return rest;
}

function publicTeacher(row) {
  if (!row) return null;
  const {
    password_hash, yandex_access_token, yandex_refresh_token,
    telemost_oauth_token, telemost_refresh_token,
    ...rest
  } = row;
  return rest;
}

async function loadStudentRow(req, res, next) {
  const row = (await db.query(
    `SELECT u.*,s.application_status,s.approved_at,s.rejection_reason,s.group_id,
            g.name AS group_name, g.status AS group_status, g.deleted_at AS group_deleted_at
      FROM users u JOIN students s ON s.user_id=u.id
      LEFT JOIN groups g ON g.id=s.group_id
      WHERE u.id=$1 AND u.role='student' AND u.deleted_at IS NULL`,
    [req.session.studentId]
  )).rows[0];
  if (!row) return dropSession(req, res);
  req.me = publicStudent(row);
  next();
}

async function loadGroupAsTeacher(req, res, next) {
  const gid = Number(req.params.groupId);
  if (!Number.isSafeInteger(gid) || gid < 1) return notFound(res, 'Группа не найдена.');
  const group = (await db.query(
    'SELECT * FROM groups WHERE id = $1 AND deleted_at IS NULL', [gid]
  )).rows[0];
  if (!group) return notFound(res, 'Группа не найдена.');
  const sub = (await db.query(
    'SELECT 1 FROM teacher_groups WHERE teacher_id=$1 AND group_id=$2',
    [req.session.teacherId, gid]
  )).rows[0];
  req.group = group;
  req.isSubscribed = !!sub;
  next();
}

async function loadSubjectAsTeacher(req, res, next) {
  const sid = Number(req.params.subjectId);
  if (!Number.isSafeInteger(sid) || sid < 1) return notFound(res, 'Предмет не найден.');
  const tid = req.session.teacherId;
  const subject = (await db.query(
    `SELECT s.*,u.full_name AS teacher_name,u.status AS teacher_status
     FROM subjects s JOIN users u ON u.id=$2 AND u.role='teacher'
     WHERE s.id=$1 AND s.deleted_at IS NULL AND u.deleted_at IS NULL
       AND (s.created_by = $2 OR EXISTS(
         SELECT 1 FROM teacher_groups tg WHERE tg.teacher_id=$2
       ))`, [sid, tid]
  )).rows[0];
  if (!subject) return notFound(res, 'Предмет не найден.');
  const teacher = (await db.query(
    `SELECT u.*,t.max_url FROM users u JOIN teachers t ON t.user_id=u.id
     WHERE u.id=$1 AND u.role='teacher' AND u.deleted_at IS NULL`, [req.session.teacherId]
  )).rows[0];
  req.subject = subject;
  req.me = publicTeacher(teacher);
  next();
}

async function loadTopicAsTeacher(req, res, next) {
  const tid = Number(req.params.topicId);
  if (!Number.isSafeInteger(tid) || tid < 1) return notFound(res, 'Тема не найдена.');
  const topic = (await db.query(
    `SELECT t.*,
            (SELECT url FROM topic_links WHERE topic_id=t.id AND link_type='source') AS content_url,
            (SELECT url FROM topic_links WHERE topic_id=t.id AND link_type='homework') AS assignment_url
      FROM topics t JOIN subjects s ON s.id=t.subject_id
      WHERE t.id=$1 AND t.subject_id=$2 AND t.deleted_at IS NULL AND s.deleted_at IS NULL
        AND (s.created_by=$3 OR EXISTS(
          SELECT 1 FROM teacher_groups tg WHERE tg.teacher_id=$3))`,
    [tid, req.subject.id, req.session.teacherId]
  )).rows[0];
  if (!topic) return notFound(res, 'Тема не найдена.');
  topic.attachments = await attachments.listAttachments('topic', topic.id);
  req.topic = topic;
  next();
}

async function loadAssignmentAsTeacher(req, res, next) {
  const aid = Number(req.params.assignmentId);
  if (!Number.isSafeInteger(aid) || aid < 1) return notFound(res, 'Задание не найдено.');
  const assignment = (await db.query(
    `SELECT a.* FROM assignments a JOIN subjects s ON s.id=a.subject_id
     WHERE a.id=$1 AND a.subject_id=$2 AND a.deleted_at IS NULL AND s.deleted_at IS NULL
       AND (s.created_by=$3 OR EXISTS(
         SELECT 1 FROM teacher_groups tg WHERE tg.teacher_id=$3))`,
    [aid, req.subject.id, req.session.teacherId]
  )).rows[0];
  if (!assignment) return notFound(res, 'Задание не найдено.');
  assignment.attachments = await attachments.listAttachments('assignment', assignment.id);
  req.assignment = assignment;
  next();
}

async function loadSubmissionAsTeacher(req, res, next) {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return notFound(res, 'Работа не найдена.');
  const submission = (await db.query(
    `SELECT s.*, u.full_name AS student_name, u.login AS student_login,
            g.id AS group_id, g.name AS group_name,
            a.title AS assignment_title, a.subject_id AS assignment_subject_id, a.status AS assignment_status,
            sj.id AS subject_id, sj.title AS subject_title, sj.status AS subject_status
      FROM submissions s
      JOIN students st ON st.user_id=s.student_id
      JOIN groups g ON g.id=st.group_id
      JOIN assignments a ON a.id=s.assignment_id
      JOIN subjects sj ON sj.id=a.subject_id
      WHERE s.id=$1 AND s.deleted_at IS NULL
        AND (sj.created_by=$2 OR EXISTS(
          SELECT 1 FROM teacher_groups tg WHERE tg.teacher_id=$2 AND tg.group_id=st.group_id))`,
    [id, req.session.teacherId]
  )).rows[0];
  if (!submission) return notFound(res, 'Работа не найдена.');
  submission.attachments = await attachments.listAttachments('submission', submission.id);
  req.submission = submission;
  next();
}

async function loadSubjectAsStudent(req, res, next) {
  const sid = Number(req.params.subjectId);
  if (!Number.isSafeInteger(sid) || sid < 1) return notFound(res, 'Предмет не найден.');
  const me = req.me;
  if (!me.group_id) {
    return notFound(res, 'У вас нет активной группы. Обратитесь к преподавателю.');
  }
  const subject = (await db.query(
    `SELECT s.*, tg.teacher_id AS teacher_id,
            u.full_name AS teacher_name,u.status AS teacher_status,t.max_url AS teacher_max_url
      FROM subjects s
      JOIN teacher_groups tg ON tg.group_id=$2
      JOIN users u ON u.id=tg.teacher_id
      JOIN teachers t ON t.user_id=u.id
      WHERE s.id=$1 AND s.deleted_at IS NULL AND u.deleted_at IS NULL
      ORDER BY tg.teacher_id DESC LIMIT 1`,
    [sid, me.group_id]
  )).rows[0];
  if (!subject) return notFound(res, 'Предмет не найден.');
  const pairMode = await resolvePairMode(subject.id, me.group_id);
  const hasSubs = !!(await db.query(
    `SELECT 1 FROM submissions s2
     JOIN students st2 ON st2.user_id=s2.student_id
     JOIN assignments a2 ON a2.id=s2.assignment_id
     WHERE a2.subject_id=$1 AND st2.user_id=$2 AND s2.deleted_at IS NULL LIMIT 1`,
    [subject.id, me.id]
  )).rows[0];
  if (pairMode.mode === 'none' && !hasSubs) return notFound(res, 'Предмет не найден.');
  subject.isHistory = pairMode.mode === 'history';
  subject.historyFinishedAt = pairMode.finished_at || null;
  subject.readonly = pairMode.mode !== 'active'
    || subject.status !== 'active'
    || subject.teacher_status !== 'active'
    || me.status !== 'active'
    || me.group_status !== 'active';
  req.subject = subject;
  next();
}

async function loadTopicAsStudent(req, res, next) {
  const tid = Number(req.params.topicId);
  if (!Number.isSafeInteger(tid) || tid < 1) return notFound(res, 'Тема не найдена.');
  const me = req.me;
  const topic = (await db.query(
    `SELECT t.*, a.title AS assignment_title, a.status AS assignment_status,
            a.deadline AS assignment_deadline, qz.title AS quiz_title,
            (SELECT url FROM topic_links WHERE topic_id=t.id AND link_type='source') AS content_url,
            (SELECT url FROM topic_links WHERE topic_id=t.id AND link_type='homework') AS assignment_url
     FROM topics t
     LEFT JOIN assignments a ON a.id = t.assignment_id
     LEFT JOIN quizzes qz ON qz.id = t.quiz_id
     WHERE t.id = $1 AND t.subject_id = $2 AND t.deleted_at IS NULL`,
    [tid, req.subject.id]
  )).rows[0];
  if (!topic) return notFound(res, 'Тема не найдена.');
  if (topic.status === 'draft') return notFound(res, 'Тема не найдена.');
  const pairMode = await resolvePairMode(req.subject.id, me.group_id);
  if (!topicVisibleForStudent(
    { created_at: topic.created_at, available_from: topic.available_from }, pairMode
  )) {
    return notFound(res, 'Тема не найдена.');
  }
  topic.attachments = await attachments.listAttachments('topic', topic.id);
  req.topic = topic;
  req.assignment = topic.assignment_id
    ? (await db.query(
      'SELECT * FROM assignments WHERE id = $1 AND deleted_at IS NULL', [topic.assignment_id]
    )).rows[0] || null
    : null;
  req.topicWorks = topic.assignment_id
    ? (await db.query(
      `SELECT s.* FROM submissions s
       JOIN students st ON st.user_id=s.student_id
       WHERE s.assignment_id=$1 AND st.user_id=$2 AND s.deleted_at IS NULL
       ORDER BY s.uploaded_at DESC,s.id DESC`,
      [topic.assignment_id, me.id]
    )).rows
    : [];
  next();
}

async function loadSubmissionAsStudent(req, res, next) {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return notFound(res, 'Работа не найдена.');
  const me = req.me;
  const submission = (await db.query(
    `SELECT s.*,u.id AS teacher_id,u.full_name AS teacher_name,g.name AS group_name,
            a.title AS assignment_title,a.status AS assignment_status,a.subject_id,
            sj.title AS subject_title,sj.status AS subject_status,u.status AS teacher_status
      FROM submissions s
      JOIN students st ON st.user_id=s.student_id
      JOIN groups g ON g.id=st.group_id
      JOIN assignments a ON a.id=s.assignment_id
      JOIN subjects sj ON sj.id=a.subject_id
      JOIN users u ON u.id=sj.created_by
      WHERE s.id=$1 AND st.user_id=$2 AND s.deleted_at IS NULL`,
    [id, me.id]
  )).rows[0];
  if (!submission) return notFound(res, 'Работа не найдена.');
  const pairMode = await resolvePairMode(submission.subject_id, me.group_id);
  submission.readonly = pairMode.mode !== 'active'
    || submission.assignment_status !== 'active'
    || submission.subject_status !== 'active'
    || submission.teacher_status !== 'active'
    || me.group_status !== 'active';
  submission.attachments = await attachments.listAttachments('submission', submission.id);
  req.submission = submission;
  next();
}

module.exports = {
  loadStudentRow,
  loadGroupAsTeacher,
  loadSubjectAsTeacher,
  loadTopicAsTeacher,
  loadAssignmentAsTeacher,
  loadSubmissionAsTeacher,
  loadSubjectAsStudent,
  loadTopicAsStudent,
  loadSubmissionAsStudent,
};