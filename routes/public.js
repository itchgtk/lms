/**
 * @file Публичные страницы.
 * @module routes/public
 */
'use strict';
const express = require('express');
const router = express.Router();
const db = require('../database');
const settings = require('../config/settings');
const { handler } = require('./shared/handlers');
const { currentRole } = require('./shared/authz');
const { rateLimitAction } = require('../middleware/rateLimit');

router.get('/', (req, res) => {
  if (req.session?.adminId) return res.redirect('/admin');
  if (req.session?.teacherId) return res.redirect('/my-groups');
  if (req.session?.studentId) return res.redirect('/my-teachers');
  return res.redirect('/login');
});

// ─── robots.txt ───
router.get('/robots.txt', (req, res) => {
  res.set('Content-Type', 'text/plain; charset=utf-8');
  return res.send([
    'User-agent: *',
    'Disallow: /',
    'Allow: /$',
    'Allow: /help',
    '',
  ].join('\n'));
});

router.get('/help', (req, res) => {
  const role = currentRole(req);
  return res.render('common/help', { title: 'Помощь', role });
});

router.get('/search', handler(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  const role = currentRole(req);
  const result = { subjects: [], topics: [], assignments: [], works: [], announcements: [] };

  // Все ветки ролей — ВНУТРИ блока (раньше teacher/admin висели на else if
  // внешнего условия и падали на неопределённом like).
  if (q && role !== 'guest') {
    const like = `%${q}%`;

    if (role === 'student') {
      const me = (await db.query(
        `SELECT s.application_status, s.group_id
         FROM students s
         WHERE s.user_id=$1`, [req.session.studentId]
      )).rows[0];
      if (me?.application_status === 'approved' && me.group_id) {
        const params = [me.group_id, like];
        const [subjects, topics, assignments, works, announcements] = await Promise.all([
          db.query(
            `SELECT s.id,s.title,s.description,u.id AS teacher_id,u.full_name AS teacher_name
             FROM subjects s JOIN teacher_groups tg ON tg.subject_id=s.id AND tg.group_id=$1
             JOIN users u ON u.id=tg.teacher_id AND u.role='teacher'
             WHERE s.status='active' AND s.deleted_at IS NULL AND u.status='active' AND u.deleted_at IS NULL
               AND (s.title ILIKE $2 OR s.description ILIKE $2) LIMIT 20`, params
          ).then((r) => r.rows),
          db.query(
            `SELECT t.id,t.title,t.subject_id,s.title AS subject_title
             FROM topics t JOIN subjects s ON s.id=t.subject_id
             JOIN teacher_groups tg ON tg.subject_id=s.id AND tg.group_id=$1
             WHERE t.status IN ('published','finished') AND t.deleted_at IS NULL AND s.status='active' AND s.deleted_at IS NULL
               AND (t.title ILIKE $2 OR t.description ILIKE $2)
               AND (t.available_from IS NULL OR t.available_from<=CURRENT_TIMESTAMP) LIMIT 20`, params
          ).then((r) => r.rows),
          db.query(
            `SELECT a.id,a.title,a.description,a.subject_id,s.title AS subject_title
             FROM assignments a JOIN subjects s ON s.id=a.subject_id
             JOIN teacher_groups tg ON tg.subject_id=s.id AND tg.group_id=$1
             WHERE a.status='active' AND a.deleted_at IS NULL AND s.deleted_at IS NULL
               AND (a.title ILIKE $2 OR a.description ILIKE $2)
               AND EXISTS (SELECT 1 FROM topics t WHERE t.assignment_id=a.id AND t.deleted_at IS NULL
                 AND t.status IN ('published','finished')
                 AND (t.available_from IS NULL OR t.available_from<=CURRENT_TIMESTAMP)) LIMIT 20`, params
          ).then((r) => r.rows),
          db.query(
            `SELECT s.id,s.topic,s.status,s.uploaded_at,s.teacher_id,u.full_name AS teacher_name
             FROM submissions s
             JOIN users u ON u.id=s.teacher_id
             JOIN assignments a ON a.id=s.assignment_id JOIN subjects sj ON sj.id=a.subject_id
             WHERE s.student_id=$1 AND s.deleted_at IS NULL AND sj.deleted_at IS NULL AND s.topic ILIKE $2
             ORDER BY s.uploaded_at DESC,s.id DESC LIMIT 20`, [req.session.studentId, like]
          ).then((r) => r.rows),
          db.query(
            `SELECT a.id,a.title,a.content,a.created_at,u.full_name AS teacher_name,g.name AS group_name
             FROM announcements a LEFT JOIN teacher_groups tg ON tg.subject_id=a.subject_id AND tg.group_id=$1
             LEFT JOIN users u ON u.id=a.author_id LEFT JOIN groups g ON g.id=a.group_id
             WHERE a.deleted_at IS NULL AND (a.group_id=$1 OR tg.id IS NOT NULL)
               AND (a.title ILIKE $2 OR a.content ILIKE $2)
             ORDER BY a.created_at DESC,a.id DESC LIMIT 20`, params
          ).then((r) => r.rows),
        ]);
        Object.assign(result, { subjects, topics, assignments, works, announcements });
      }
    } else if (role === 'teacher') {
      const tid = req.session.teacherId;
      const params = [tid, like];
      const [subjects, topics, works, announcements] = await Promise.all([
        db.query(
          `SELECT DISTINCT s.id,s.title,s.description FROM subjects s
           JOIN teacher_groups tg ON tg.subject_id=s.id AND tg.teacher_id=$1
           WHERE s.status='active' AND s.deleted_at IS NULL AND (s.title ILIKE $2 OR s.description ILIKE $2) LIMIT 20`, params
        ).then((r) => r.rows),
        db.query(
          `SELECT t.id,t.title,t.subject_id,s.title AS subject_title FROM topics t
           JOIN subjects s ON s.id=t.subject_id
           WHERE EXISTS(SELECT 1 FROM teacher_groups tg WHERE tg.subject_id=s.id AND tg.teacher_id=$1)
             AND s.deleted_at IS NULL AND t.deleted_at IS NULL AND (t.title ILIKE $2 OR t.description ILIKE $2) LIMIT 20`, params
        ).then((r) => r.rows),
        db.query(
          `SELECT s.id,s.topic,s.status,s.uploaded_at,s.group_id,s.student_id,
                  u.full_name AS student_name,g.name AS group_name
           FROM submissions s
           JOIN users u ON u.id=s.student_id
           JOIN groups g ON g.id=s.group_id
           JOIN assignments a ON a.id=s.assignment_id JOIN subjects sj ON sj.id=a.subject_id
           WHERE s.teacher_id=$1 AND s.deleted_at IS NULL AND sj.deleted_at IS NULL
             AND (s.topic ILIKE $2 OR u.full_name ILIKE $2)
           ORDER BY s.uploaded_at DESC,s.id DESC LIMIT 20`, params
        ).then((r) => r.rows),
        db.query(
          `SELECT DISTINCT a.id,a.title,a.content,a.created_at,u.full_name AS teacher_name,g.name AS group_name,g.id AS group_id
           FROM announcements a JOIN users u ON u.id=a.author_id LEFT JOIN groups g ON g.id=a.group_id
           WHERE a.deleted_at IS NULL
             AND EXISTS (SELECT 1 FROM teacher_groups tg WHERE tg.teacher_id=$1
               AND (tg.subject_id=a.subject_id OR tg.group_id=a.group_id))
             AND (a.title ILIKE $2 OR a.content ILIKE $2)
           ORDER BY a.created_at DESC,a.id DESC LIMIT 20`, params
        ).then((r) => r.rows),
      ]);
      Object.assign(result, { subjects, topics, works, announcements });
    } else if (role === 'admin') {
      const [subjects, works] = await Promise.all([
        db.query(
          `SELECT s.id,s.title,u.id AS teacher_id,u.full_name AS teacher_name FROM subjects s
           LEFT JOIN LATERAL (SELECT tg.teacher_id FROM teacher_groups tg
             WHERE tg.subject_id=s.id ORDER BY tg.id DESC LIMIT 1) tg ON true
           LEFT JOIN users u ON u.id=tg.teacher_id
           WHERE s.title ILIKE $1 AND s.deleted_at IS NULL LIMIT 20`, [like]
        ).then((r) => r.rows),
        db.query(
          `SELECT s.id,s.topic,s.status,s.uploaded_at,s.group_id,u.full_name AS student_name,g.name AS group_name
           FROM submissions s
           JOIN users u ON u.id=s.student_id JOIN groups g ON g.id=s.group_id
           WHERE s.deleted_at IS NULL AND u.deleted_at IS NULL
             AND (s.topic ILIKE $1 OR u.full_name ILIKE $1)
           ORDER BY s.uploaded_at DESC,s.id DESC LIMIT 20`, [like]
        ).then((r) => r.rows),
      ]);
      Object.assign(result, { subjects, works });
    }
  }

  const total = Object.values(result).reduce((sum, arr) => sum + arr.length, 0);
  return res.render('common/search', { title: 'Поиск', q, role, result, total });
}));

router.get('/feedback', (req, res) => {
  return res.render('common/feedback', {
    title: 'Обратная связь',
    referer: req.query.from || '',
    sent: req.query.sent === '1',
  });
});

// rate limit читает настройки из БД на каждом запросе
function feedbackRateLimit(req, res, next) {
  const max = Math.max(1, Number(settings.get('feedback.rateLimitMax')) || 5);
  const windowMs = Math.max(1, Number(settings.get('feedback.rateLimitWindowMin')) || 60) * 60_000;
  return rateLimitAction('feedback', { max, windowMs, blockMs: windowMs })(req, res, next);
}

router.post('/feedback', feedbackRateLimit, handler(async (req, res) => {
  const text = String(req.body.text || '').trim().slice(0, 5000);
  const contact = String(req.body.contact || '').trim().slice(0, 200);
  const page = String(req.body.page || '').trim().slice(0, 500);
  if (!text) return res.redirect('/feedback?from=' + encodeURIComponent(page));
  await db.query(
    'INSERT INTO feedback (text, contact, page, ip, user_agent) VALUES ($1, $2, $3, $4, $5)',
    [text, contact || null, page || null, req.clientIp || null,
      String(req.get('user-agent') || '').slice(0, 500)]
  );
  return res.redirect('/feedback?sent=1');
}));

router.get('/profile', (req, res) => {
  if (req.session?.adminId) return res.redirect('/admin/profile');
  if (req.session?.studentId) return res.redirect('/my-profile');
  if (req.session?.teacherId) return res.redirect('/my-profile');
  return res.redirect('/login');
});

// ─── Health check ───
router.get('/health', (req, res) => {
  return res.json({ ok: true });
});

module.exports = router;