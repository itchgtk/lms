/**
 * @file Изучение контента студентом.
 * @module routes/student/content-study
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../../database');
const { checkStudent } = require('../shared/authz');
const { handler, renderWith } = require('../shared/handlers');
const {
  loadStudentRow, loadSubjectAsStudent, loadTopicAsStudent,
} = require('../../services/loaders');
const attachments = require('../../utils/file/attachments');
const { sanitizeHtml } = require('../../utils/system/sanitize');
const { flashQuery } = require('../../utils/helpers');

const TOPIC_TYPE_FILTERS = Object.freeze(['all', 'lectures', 'assignments', 'quizzes']);

/** 'YYYY-MM-DD HH:MM[:SS]' (UTC) → мс. Формат дат проекта. */
function sqlUtcMs(value) {
  if (!value) return null;
  const m = String(value).match(/^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}))?/);
  if (!m) return null;
  const [, , y, mo, d, h = '00', mi = '00'] = m;
  return Date.UTC(+y, +mo - 1, +d, +h, +mi);
}

function buildQuizState(stats, { maxAttempts, passPercent }, me) {
  const used = Number(stats?.used || 0);
  const total = Number(maxAttempts) || 0;
  const unlimited = total === 0;
  const attemptsLeft = unlimited ? Infinity : Math.max(0, total - used);
  const bestScore = stats && stats.best_score != null ? Number(stats.best_score) : null;
  const bestMax = stats && stats.max_score != null ? Number(stats.max_score) : null;
  const percent = bestScore != null && bestMax > 0
    ? Math.round((bestScore / bestMax) * 100)
    : null;
  const passed = percent != null ? percent >= Number(passPercent) : null;
  const active = me.status === 'active' && me.group_status === 'active';
  return {
    used, total, unlimited, attemptsLeft, bestScore, bestMax, percent, passed,
    inProgressId: stats?.in_progress_id || null,
    canStart: active && attemptsLeft > 0,
    readonly: !active,
  };
}

router.get(
  '/t/:teacherId/subjects/:subjectId',
  checkStudent, loadStudentRow, loadSubjectAsStudent,
  handler(async (req, res) => {
    const topicsQ = String(req.query.topics_q || '').trim().slice(0, 100);
    const typeFilter = TOPIC_TYPE_FILTERS.includes(req.query.type) ? req.query.type : 'all';
    const isHistory = !!req.subject.isHistory;
    const finishedAt = req.subject.historyFinishedAt;
    const availFor = (n) => isHistory && finishedAt
      ? `AND created_at <= $${n} AND (available_from IS NULL OR available_from <= $${n})`
      : 'AND (available_from IS NULL OR available_from <= CURRENT_TIMESTAMP)';
    const countsParams = isHistory && finishedAt
      ? [req.subject.id, finishedAt]
      : [req.subject.id];
    const countsRaw = (await db.query(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN assignment_id IS NULL AND quiz_id IS NULL THEN 1 ELSE 0 END) AS lectures,
              SUM(CASE WHEN assignment_id IS NOT NULL THEN 1 ELSE 0 END) AS assignments,
              SUM(CASE WHEN quiz_id IS NOT NULL THEN 1 ELSE 0 END) AS quizzes
       FROM topics
       WHERE subject_id = $1 AND status IN ('published','finished') AND deleted_at IS NULL
         ${availFor(2)}`,
      countsParams
    )).rows[0];
    const topicCounts = {
      all: Number(countsRaw.total || 0),
      lectures: Number(countsRaw.lectures || 0),
      assignments: Number(countsRaw.assignments || 0),
      quizzes: Number(countsRaw.quizzes || 0),
    };
    let where = `WHERE t.subject_id = $2 AND t.status IN ('published','finished') AND t.deleted_at IS NULL
      ${availFor(3).replace(/\b(created_at|available_from)\b/g, 't.$1')}`;
    const params = isHistory && finishedAt
      ? [req.session.studentId, req.subject.id, finishedAt]
      : [req.session.studentId, req.subject.id];
    if (typeFilter === 'lectures') {
      where += ' AND t.assignment_id IS NULL AND t.quiz_id IS NULL';
    } else if (typeFilter === 'assignments') {
      where += ' AND t.assignment_id IS NOT NULL';
    } else if (typeFilter === 'quizzes') {
      where += ' AND t.quiz_id IS NOT NULL';
    }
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
                WHERE s.assignment_id = t.assignment_id
                  AND s.student_id = $1
                  AND s.deleted_at IS NULL) AS my_works_count,
              (SELECT s.status FROM submissions s
                WHERE s.assignment_id = t.assignment_id
                  AND s.student_id = $1
                  AND s.deleted_at IS NULL
                ORDER BY s.uploaded_at DESC LIMIT 1) AS my_last_status
       FROM topics t
       LEFT JOIN assignments a ON a.id = t.assignment_id
       LEFT JOIN quizzes qz ON qz.id = t.quiz_id
       ${where}
       ORDER BY t.position ASC, t.id ASC`,
      params
    )).rows;

    // ═══ Пакетная загрузка: вложения + quiz stats (2 запроса вместо N) ═══
    if (topics.length > 0) {
      const topicIds = topics.map((t) => t.id);
      const attachmentsMap = await attachments.listAttachmentsBatch('topic', topicIds);
      const quizIds = [...new Set(topics.filter((t) => t.quiz_id).map((t) => t.quiz_id))];
      const quizStatsMap = new Map();
      if (quizIds.length > 0) {
        const statsRows = (await db.query(
          `SELECT quiz_id,
                   COUNT(CASE WHEN status <> 'in_progress' THEN 1 END) AS used,
                   MAX(CASE WHEN status <> 'in_progress' THEN score END) AS best_score,
                   MAX(max_score) AS max_score,
                   (SELECT id FROM quiz_attempts
                     WHERE quiz_id = qa.quiz_id AND student_id = $2
                       AND status = 'in_progress'
                     ORDER BY started_at DESC, id DESC LIMIT 1) AS in_progress_id
            FROM quiz_attempts qa
            WHERE quiz_id = ANY($1::int[])
              AND student_id = $2
            GROUP BY quiz_id`,
          [quizIds, req.session.studentId]
        )).rows;
        for (const sr of statsRows) quizStatsMap.set(Number(sr.quiz_id), sr);
      }
      for (const t of topics) {
        t.attachments = attachmentsMap.get(t.id) || [];
        if (t.quiz_id) {
          const stats = quizStatsMap.get(t.quiz_id)
            || { used: 0, best_score: null, max_score: null, in_progress_id: null };
          t.quiz = buildQuizState(stats, {
            maxAttempts: t.quiz_max_attempts,
            passPercent: t.quiz_pass_percent,
          }, req.me);
          if (t.status !== 'published' || req.subject.readonly) {
            t.quiz.canStart = false;
            t.quiz.readonly = true;
          }
          t.quiz.url = `/my-subjects/${req.subject.id}/topics/${t.id}/quiz`;
        } else {
          t.quiz = null;
        }
      }
    }
    return renderWith(res, 'student/content/subject', {
      title: req.subject.title,
      me: req.me,
      subject: { ...req.subject, description: sanitizeHtml(String(req.subject.description || '')) },
      topics, topicCounts, typeFilter,
      totalAll: topicCounts.all, topicsQ,
    });
  })
);

/* ═══════════════ ОДНА ТЕМА ═══════════════ */
router.get(
  '/t/:teacherId/subjects/:subjectId/topics/:topicId',
  checkStudent, loadStudentRow, loadSubjectAsStudent, loadTopicAsStudent,
  handler((req, res) => {
    // Страховка: обычно тему-тест перехватывает routes/student/quiz.js.
    if (req.topic.quiz_id) {
      return res.redirect(`/my-subjects/${req.subject.id}/topics/${req.topic.id}/quiz`);
    }
    return renderWith(res, 'student/content/topic', {
      title: req.topic.title,
      me: req.me,
      subject: req.subject,
      topic: { ...req.topic, description: sanitizeHtml(String(req.topic.description || '')) },
      assignment: req.assignment || null,
      works: req.topicWorks || [],
      query: flashQuery(req),
    });
  })
);

/* ═══════════════ МОИ ЗАДАНИЯ + ТЕСТЫ ═══════════════ */
router.get(
  '/my-assignments',
  checkStudent, loadStudentRow,
  handler(async (req, res) => {
    const me = req.me;
    const q = String(req.query.q || '').trim().slice(0, 100);
    const teacherFilter = req.query.teacher ? Number(req.query.teacher) || null : null;
    const filter = ['all', 'todo', 'pending', 'accepted', 'rejected', 'overdue']
      .includes(req.query.filter) ? req.query.filter : 'all';
    const sort = ['deadline', 'teacher', 'subject', 'created'].includes(req.query.sort)
      ? req.query.sort : 'deadline';
    let where = `
      WHERE a.status = 'active'
        AND a.deleted_at IS NULL
        AND s.status = 'active'
        AND s.deleted_at IS NULL
        AND (
          EXISTS (SELECT 1 FROM teacher_groups tg
                  WHERE tg.subject_id = s.id AND tg.group_id = $2 AND tg.deleted_at IS NULL)
          OR EXISTS (SELECT 1 FROM submissions sub0
                     WHERE sub0.assignment_id = a.id AND sub0.student_id = $1
                       AND sub0.deleted_at IS NULL)
        )
        AND (
          NOT EXISTS (SELECT 1 FROM topics tp
                      WHERE tp.assignment_id = a.id AND tp.deleted_at IS NULL)
          OR EXISTS (SELECT 1 FROM topics tp
                     WHERE tp.assignment_id = a.id AND tp.deleted_at IS NULL
                       AND (tp.available_from IS NULL OR tp.available_from <= CURRENT_TIMESTAMP))
        )
    `;
    const params = [me.id, me.group_id];
    if (teacherFilter) { where += ` AND t.id = $${params.length + 1}`; params.push(teacherFilter); }
    if (q) {
      const n = params.length + 1;
      where += ` AND (a.title ILIKE $${n} OR s.title ILIKE $${n} OR t.full_name ILIKE $${n})`;
      params.push(`%${q}%`);
    }
    const assignments = (await db.query(
     `SELECT a.*,
               s.title AS subject_title, s.id AS subject_id,
               t.id AS teacher_id, t.full_name AS teacher_name,
               (SELECT COUNT(*) FROM submissions sub
                 WHERE sub.assignment_id = a.id
                   AND sub.student_id = $1
                   AND sub.deleted_at IS NULL) AS works_count,
               (SELECT sub.status FROM submissions sub
                 WHERE sub.assignment_id = a.id
                   AND sub.student_id = $1
                   AND sub.deleted_at IS NULL
                 ORDER BY sub.uploaded_at DESC LIMIT 1) AS last_status
         FROM assignments a
         JOIN subjects s ON s.id = a.subject_id
         JOIN teacher_groups tg ON tg.subject_id = s.id AND tg.group_id = $2 AND tg.deleted_at IS NULL
         JOIN users t ON t.id = tg.teacher_id
         ${where}
         ORDER BY a.deadline IS NULL, a.deadline ASC, a.created_at DESC`,
      params
    )).rows;

    // Список на одного студента невелик — статус/фильтр/сортировка в Node
    // проще, чем тащить CASE-логику в SQL ради формального DB-first.
    const now = Date.now();
    for (const a of assignments) {
      let computed;
      if (a.last_status === 'accepted') computed = 'accepted';
      else if (a.last_status === 'rejected') computed = 'rejected';
      else if (a.last_status === 'pending') computed = 'pending';
      else if (a.deadline) {
        const dl = sqlUtcMs(a.deadline);
        computed = (dl != null && dl < now) ? 'overdue' : 'todo';
      } else computed = 'todo';
      a.computed_status = computed;
    }
    const filtered = filter === 'all'
      ? assignments
      : assignments.filter((a) => a.computed_status === filter);
    const sorted = [...filtered];
    if (sort === 'deadline') {
      sorted.sort((a, b) => {
        if (!a.deadline && !b.deadline) return 0;
        if (!a.deadline) return 1;
        if (!b.deadline) return -1;
        return a.deadline.localeCompare(b.deadline);
      });
    } else if (sort === 'teacher') {
      sorted.sort((a, b) => a.teacher_name.localeCompare(b.teacher_name));
    } else if (sort === 'subject') {
      sorted.sort((a, b) => a.subject_title.localeCompare(b.subject_title));
    } else if (sort === 'created') {
      sorted.sort((a, b) => b.created_at.localeCompare(a.created_at));
    }
    const counts = {
      all: assignments.length,
      todo: assignments.filter((a) => a.computed_status === 'todo').length,
      pending: assignments.filter((a) => a.computed_status === 'pending').length,
      accepted: assignments.filter((a) => a.computed_status === 'accepted').length,
      rejected: assignments.filter((a) => a.computed_status === 'rejected').length,
      overdue: assignments.filter((a) => a.computed_status === 'overdue').length,
    };

    /* ── Блок «Тесты» ──
       Только активные пары и опубликованные темы. Чипы фильтрации
       относятся к заданиям, поэтому при выбранном фильтре блок скрыт.
       Readonly-история тестов — через «Всю учёбу» → предмет → тема. */
    let quizzes = [];
    if (filter === 'all') {
      const qp = [me.group_id];
      let qw = `
        WHERE t.quiz_id IS NOT NULL
          AND t.deleted_at IS NULL
          AND t.status = 'published'
          AND s.status = 'active' AND s.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM teacher_groups tg
                      WHERE tg.subject_id = s.id AND tg.group_id = $1 AND tg.deleted_at IS NULL)
          AND (t.available_from IS NULL OR t.available_from <= CURRENT_TIMESTAMP)
      `;
      if (teacherFilter) { qw += ` AND tp.teacher_id = $${qp.length + 1}`; qp.push(teacherFilter); }
      if (q) {
        const n = qp.length + 1;
        qw += ` AND (qz.title ILIKE $${n} OR t.title ILIKE $${n} OR s.title ILIKE $${n} OR tch.full_name ILIKE $${n})`;
        qp.push(`%${q}%`);
      }
      quizzes = (await db.query(
        `SELECT t.id AS topic_id, t.title AS topic_title,
                s.id AS subject_id, s.title AS subject_title,
                tch.id AS teacher_id, tch.full_name AS teacher_name,
                qz.id AS quiz_id, qz.title AS quiz_title,
                qz.pass_percent, qz.max_attempts, qz.time_limit_minutes
          FROM topics t
          JOIN subjects s        ON s.id = t.subject_id
          JOIN teacher_groups tg ON tg.subject_id = s.id AND tg.group_id = $1 AND tg.deleted_at IS NULL
          JOIN users tch         ON tch.id = tg.teacher_id
          JOIN quizzes qz        ON qz.id = t.quiz_id
          ${qw}
          ORDER BY s.title, t.position, t.id`,
        qp
      )).rows;
      if (quizzes.length > 0) {
        const quizIds = quizzes.map((item) => item.quiz_id);
        const statsRows = (await db.query(
          `SELECT quiz_id,
                   COUNT(CASE WHEN status <> 'in_progress' THEN 1 END) AS used,
                   MAX(CASE WHEN status <> 'in_progress' THEN score END) AS best_score,
                   MAX(max_score) AS max_score,
                   (SELECT id FROM quiz_attempts
                     WHERE quiz_id = qa.quiz_id AND student_id = $2
                       AND status = 'in_progress'
                     ORDER BY started_at DESC, id DESC LIMIT 1) AS in_progress_id
            FROM quiz_attempts qa
            WHERE quiz_id = ANY($1::int[])
              AND student_id = $2
            GROUP BY quiz_id`,
          [quizIds, me.id]
        )).rows;
        const quizStatsMap = new Map();
        for (const sr of statsRows) quizStatsMap.set(Number(sr.quiz_id), sr);
        for (const item of quizzes) {
          const stats = quizStatsMap.get(item.quiz_id)
            || { used: 0, best_score: null, max_score: null, in_progress_id: null };
          item.state = buildQuizState(stats, {
            maxAttempts: item.max_attempts,
            passPercent: item.pass_percent,
          }, me);
          item.url = `/my-subjects/${item.subject_id}/topics/${item.topic_id}/quiz`;
        }
      }
    }
    const teacher = teacherFilter
      ? (await db.query(
        `SELECT t.user_id AS id, u.full_name AS name FROM teachers t
         JOIN users u ON u.id = t.user_id WHERE t.user_id = $1 AND u.deleted_at IS NULL`,
        [teacherFilter]
      )).rows[0]
      : null;
    return renderWith(res, 'student/content/my-assignments', {
      title: 'Мои задания',
      me,
      assignments: sorted.map((a) => {
        const html = sanitizeHtml(String(a.description || ''));
        const plain = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        return { ...a, description: html, description_plain: plain };
      }),
      counts, q, filter, sort,
      teacherFilter, teacher,
      quizzes,
    });
  })
);

module.exports = router;